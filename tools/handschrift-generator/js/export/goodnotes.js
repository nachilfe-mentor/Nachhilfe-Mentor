/*
 * GoodNotes (.goodnotes) writer for pen strokes on blank paper.
 *
 * Port of gnnote/goodnotes/writer.py and goodnotes/constants.py (Python),
 * Copyright (c) 2026 Jakub Fabrici, MIT License; see LICENSE-gnnote.txt in this folder.
 * gnnote's container synthesis (event ordering, record shapes) is itself adapted from
 * inkterop (MIT, Copyright (c) 2026 Caleb / cable729); see NOTICE-gnnote.txt.
 *
 * Scope: pages with pen strokes (colour, width) on generated white paper, plus the title.
 * No images, text boxes, highlighters or fills.
 *
 * ZIP members, in this order (as gnnote writes them):
 *   index.search.pb (empty), index.notes.pb, notes/<N> per page, index.events.pb, thumbnail.jpg,
 *   index.attachments.pb, attachments/<A> (the paper PDFs), schema.pb ({#1 24}).
 *
 * Ids: every UUID is an uppercase UUID4. A page has two: the page entity P (last hex digit
 * 0-E) and its notes layer N = P with last digit + 1. One random 63-bit device id is shared
 * by every event and element; the event sequence is seeded with the current time in ms.
 * Canvas units are PDF points x 132/72; flat stroke width W = 2 x width in pt.
 */
import { createZip } from './zip.js';
import { makePaperPdf } from './paperpdf.js';
import { compress as lz4Compress } from './applelz4.js';
import { encodeFlat, flatFromPolyline } from './tpl.js';
import {
  encodeRecords, fieldBytes, fieldFixed32, fieldFixed64Float, fieldMessage, fieldVarint,
} from './pb.js';
import {
  concat, hexToBytes, randomUint32, randomUint63, randomBytes, uuid4Upper,
} from './util.js';

// ----------------------------------------------------------------------- constants

const SCHEMA_VERSION = 24;
const SCHEMA_PB = Uint8Array.from([0x08, 0x18]);
const CANVAS_PER_POINT = 132 / 72;
const WIDTH_PER_POINT = 2;
const ELEMENT_MAGIC = 5381;
const ELEMENT_CLOCK_VERSION = 2;
const EVENT_CLOCK_VERSION = 1;
const DOCUMENT_CONSTANT_UUID = '5A53E89E-F4C2-4548-8DD3-E9DF9FB4592E';
const ORIENTATION_PORTRAIT = 'P';
const RECOGNITION_LANGUAGE = 'auto';
const PAGING_PREFIX = 'PagingViewServiceUpdater:';
const EVENT_DOCUMENT_CREATED = 30;
const EVENT_ATTACHMENT_ADDED = 6;
const EVENT_TEMPLATE_CREATED = 2;
const EVENT_PAGE_CREATED = 54;
const EVENT_SEARCH_UPDATED = 105;
const EVENT_CURRENT_PAGE = 10;
const EVENT_NOTES_WRITTEN = 102;
const CONTENT_STROKE = 7;
const ORDER_KEY_PREFIX = '43';
const BASE36 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const PAPER_NAME_SUFFIX = ' - White';
const A4_SIZE = [595.28, 841.89];
const DASH_LENGTH = 0.3;
const DEFAULT_PAGE_SIZE = [455.04, 588.45];
const MAX_PAGE_SIDE_PT = 1e6;

// #54.#17.#1: light grey + white RGBA colour block, including its own tag (0a 2e)
const PAGE_COLOUR_BLOCK = hexToBytes(
  '0a2e122c0a140ddedd5d3f15dedd5d3f1ddedd5d3f250000803f12140d0000803f150000803f1d0000803f250000803f',
);

// 24x31 white baseline JPEG, byte-identical to gnnote's THUMBNAIL_JPEG
const THUMBNAIL_JPEG = hexToBytes(
  'ffd8ffe000104a46494600010100000100010000ffdb00430001010101010101' +
    '0101010101010101010101010101010101010101010101010101010101010101' +
    '01010101010101010101010101010101010101010101010101ffc0001108001f' +
    '001803011100021100031100ffc4001f00000105010101010101000000000000' +
    '00000102030405060708090a0bffc400b5100002010303020403050504040000' +
    '017d01020300041105122131410613516107227114328191a1082342b1c11552' +
    'd1f02433627282090a161718191a25262728292a3435363738393a4344454647' +
    '48494a535455565758595a636465666768696a737475767778797a8384858687' +
    '88898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9bac2c3' +
    'c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6' +
    'f7f8f9faffda000c03010002000300003f00fefe28a28a28a28a28a28a28a28a' +
    '28a28a28a28a28a28a28a28a28a28affd9',
);

// ----------------------------------------------------------------------- ids and clocks

class Ids {
  constructor() {
    this.deviceId = randomUint63();
    this.nowMs = Math.floor(Date.now());
    this.seq = this.nowMs;
    this.elementCounter = 0;
  }

  uuid() {
    return uuid4Upper();
  }

  /** [P, N]: P ends in 0-E, N = P with the last hex digit + 1. */
  pageUuids() {
    const p0 = this.uuid();
    const last = randomBytes(1)[0] % 15; // 0..14, never 'F'
    const p = p0.slice(0, -1) + last.toString(16).toUpperCase();
    const n = p0.slice(0, -1) + (last + 1).toString(16).toUpperCase();
    return [p, n];
  }

  nonce() {
    return randomUint32();
  }

  clock(version) {
    return concat([fieldVarint(1, version), fieldVarint(2, this.nonce())]);
  }

  nextSeq() {
    this.seq += 1;
    return this.seq;
  }

  nextElement() {
    this.elementCounter += 1;
    return this.elementCounter;
  }
}

// ----------------------------------------------------------------------- helpers

function pointMsg(x, y) {
  return concat([fieldFixed32(1, x), fieldFixed32(2, y)]);
}

/** {#1..#4 fixed32 RGBA}, components equal to 0.0 omitted. */
function colourMsg(colour) {
  const parts = [];
  for (let i = 0; i < 4; i++) {
    const v = Math.min(1, Math.max(0, Number(colour[i])));
    if (v !== 0) parts.push(fieldFixed32(i + 1, v));
  }
  return concat(parts);
}

function base36(n) {
  if (n === 0) return '0';
  let s = '';
  while (n) {
    s = BASE36[n % 36] + s;
    n = Math.floor(n / 36);
  }
  return s;
}

export function orderKey(index) {
  return ORDER_KEY_PREFIX + base36(index + 1).padStart(4, '0');
}

function paperName(templateUuid, width, height) {
  const size = Math.abs(width - A4_SIZE[0]) < 1 && Math.abs(height - A4_SIZE[1]) < 1 ? 'a4' : 'standard';
  return `${templateUuid}_${size}_1_1${PAPER_NAME_SUFFIX}`;
}

// ----------------------------------------------------------------------- strokes

function strokeToFlat(points, sx, sy, width) {
  const pts = [];
  for (const p of points) {
    const x = Number(p[0]);
    const y = Number(p[1]);
    if (Number.isFinite(x) && Number.isFinite(y)) pts.push([x * sx, y * sy]);
  }
  if (pts.length === 0) throw new Error('a stroke needs at least one finite point');
  const deduped = [];
  for (const p of pts) {
    const last = deduped[deduped.length - 1];
    if (!last || p[0] !== last[0] || p[1] !== last[1]) deduped.push(p);
  }
  let flat = flatFromPolyline(deduped, width, DASH_LENGTH);
  // a stroke whose geometry collapses to one point is invisible: write the dash instead
  const [x0, y0] = flat.start;
  const collapsed = flat.quads.every(
    ([cx, cy, ex, ey]) =>
      Math.abs(cx - x0) < 1e-6 && Math.abs(cy - y0) < 1e-6 && Math.abs(ex - x0) < 1e-6 && Math.abs(ey - y0) < 1e-6,
  );
  if (collapsed) flat = flatFromPolyline([[x0, y0]], width, DASH_LENGTH);
  return flat;
}

function normaliseColour(color) {
  const c = Array.isArray(color) ? color : [0, 0, 0, 1];
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 1].map(Number);
}

function metadataRecord(ids, element, clock) {
  return concat([
    fieldBytes(1, element),
    fieldMessage(2, clock),
    fieldVarint(8, ids.deviceId),
    fieldVarint(9, ids.nextElement()),
    fieldVarint(14, ELEMENT_MAGIC),
    fieldVarint(16, SCHEMA_VERSION),
  ]);
}

function strokeRecords(ids, stroke, sx, sy, drawIndex) {
  const widthPt = stroke.width > 0 && Number.isFinite(stroke.width) ? Number(stroke.width) : 1;
  const flat = strokeToFlat(stroke.points || [], sx, sy, widthPt * WIDTH_PER_POINT);
  const frame = lz4Compress(encodeFlat(flat));
  const element = ids.uuid();
  const clock = ids.clock(ELEMENT_CLOCK_VERSION);
  const body = concat([
    fieldBytes(1, element),
    fieldBytes(2, frame),
    fieldMessage(4, colourMsg(normaliseColour(stroke.color))),
    fieldBytes(6, new Uint8Array(0)),
    fieldMessage(7, fieldMessage(1, concat([fieldVarint(1, drawIndex), fieldVarint(2, ids.nonce())]))),
    fieldBytes(9, new Uint8Array(0)),
    fieldMessage(15, clock),
    fieldBytes(20, new Uint8Array(0)),
    fieldVarint(21, SCHEMA_VERSION),
  ]);
  return [metadataRecord(ids, element, clock), fieldMessage(CONTENT_STROKE, body)];
}

function pageContent(ids, out) {
  const { page, template } = out;
  const sx = CANVAS_PER_POINT * (page.width > 0 ? template.pageW / page.width : 1);
  const sy = CANVAS_PER_POINT * (page.height > 0 ? template.pageH / page.height : 1);
  const records = [];
  let drawIndex = 0;
  for (const stroke of page.strokes || []) {
    if (!stroke.points || stroke.points.length === 0) continue;
    drawIndex += 1;
    try {
      records.push(...strokeRecords(ids, stroke, sx, sy, drawIndex));
    } catch (e) {
      drawIndex -= 1; // an unusable stroke is skipped
    }
  }
  return encodeRecords(records);
}

// ----------------------------------------------------------------------- paper templates

async function generatedTemplate(ctx, page) {
  const w = page.width > 0 && page.width <= MAX_PAGE_SIDE_PT ? Number(page.width) : DEFAULT_PAGE_SIZE[0];
  const h = page.height > 0 && page.height <= MAX_PAGE_SIDE_PT ? Number(page.height) : DEFAULT_PAGE_SIZE[1];
  const key = `${Math.round(w * 1000) / 1000}x${Math.round(h * 1000) / 1000}`;
  let tmpl = ctx.templateCache.get(key);
  if (!tmpl) {
    const pdf = await makePaperPdf(w, h);
    const att = { uuid: ctx.ids.uuid(), data: pdf, isPdf: true };
    ctx.attachments.push(att);
    const tUuid = ctx.ids.uuid();
    tmpl = {
      uuid: tUuid,
      attachment: att,
      pdfPage: 1,
      canvasW: w * CANVAS_PER_POINT,
      canvasH: h * CANVAS_PER_POINT,
      name: paperName(tUuid, w, h),
      pageW: w,
      pageH: h,
    };
    ctx.templates.push(tmpl);
    ctx.templateCache.set(key, tmpl);
  }
  return tmpl;
}

// ----------------------------------------------------------------------- event log

function event(entity, number, body) {
  return concat([fieldBytes(1, entity), fieldMessage(number, body)]);
}

function stamp(ids) {
  return concat([fieldFixed64Float(10, ids.nowMs), fieldBytes(11, ids.uuid())]);
}

function trio(ids, first) {
  return concat([
    fieldVarint(first, ids.deviceId),
    fieldVarint(first + 1, ids.nextSeq()),
    fieldVarint(first + 2, SCHEMA_VERSION),
  ]);
}

function register(ids, value) {
  return concat([value, fieldMessage(2, ids.clock(EVENT_CLOCK_VERSION))]);
}

function buildEvents(ctx, docUuid, title, pages) {
  const { ids } = ctx;
  const records = [];
  // #30 document created
  records.push(
    event(
      docUuid,
      EVENT_DOCUMENT_CREATED,
      concat([
        fieldBytes(1, docUuid),
        fieldMessage(2, register(ids, fieldBytes(1, title))),
        fieldMessage(3, register(ids, fieldBytes(1, DOCUMENT_CONSTANT_UUID))),
        fieldMessage(6, register(ids, fieldBytes(1, ORIENTATION_PORTRAIT))),
        fieldMessage(7, register(ids, fieldBytes(1, DOCUMENT_CONSTANT_UUID))),
        fieldBytes(9, RECOGNITION_LANGUAGE),
        stamp(ids),
        fieldVarint(13, ids.deviceId),
        fieldVarint(14, ids.nextSeq()),
        fieldBytes(17, new Uint8Array(0)),
        fieldBytes(18, new Uint8Array(0)),
        fieldMessage(19, fieldMessage(2, ids.clock(EVENT_CLOCK_VERSION))),
        fieldVarint(20, SCHEMA_VERSION),
      ]),
    ),
  );

  const attachmentEvent = (att) => {
    const kind = att.isPdf
      ? fieldMessage(12, concat([fieldVarint(1, 1), fieldVarint(2, 1)]))
      : fieldBytes(12, new Uint8Array(0));
    return event(
      att.uuid,
      EVENT_ATTACHMENT_ADDED,
      concat([
        fieldBytes(1, att.uuid),
        fieldBytes(2, att.uuid),
        fieldVarint(5, att.data.length),
        fieldBytes(6, docUuid),
        stamp(ids),
        kind,
        trio(ids, 14),
      ]),
    );
  };
  const templateEvent = (t) =>
    event(
      t.uuid,
      EVENT_TEMPLATE_CREATED,
      concat([
        fieldBytes(1, docUuid),
        fieldBytes(2, t.uuid),
        fieldBytes(4, t.attachment.uuid),
        fieldVarint(5, t.pdfPage),
        fieldVarint(6, 1),
        fieldMessage(8, pointMsg(t.canvasW, t.canvasH)),
        fieldBytes(9, t.name),
        stamp(ids),
        fieldMessage(12, fieldMessage(2, ids.clock(EVENT_CLOCK_VERSION))),
        fieldMessage(13, fieldMessage(2, ids.clock(EVENT_CLOCK_VERSION))),
        fieldVarint(15, ids.deviceId),
        fieldVarint(16, ids.nextSeq()),
        fieldMessage(17, register(ids, fieldVarint(1, 1))),
        fieldMessage(19, fieldMessage(2, ids.clock(EVENT_CLOCK_VERSION))),
        fieldVarint(21, SCHEMA_VERSION),
      ]),
    );

  // #6 / #2: PDFs first, each followed by its templates
  const emitted = new Set();
  for (const att of ctx.attachments) {
    if (!att.isPdf) continue;
    records.push(attachmentEvent(att));
    for (const t of ctx.templates) {
      if (t.attachment === att && !emitted.has(t.uuid)) {
        emitted.add(t.uuid);
        records.push(templateEvent(t));
      }
    }
  }
  for (const att of ctx.attachments) if (!att.isPdf) records.push(attachmentEvent(att));

  // #54 per page
  for (const out of pages) {
    records.push(
      event(
        out.entity,
        EVENT_PAGE_CREATED,
        concat([
          fieldBytes(1, docUuid),
          fieldBytes(2, out.entity),
          fieldMessage(3, register(ids, fieldBytes(1, out.template.uuid))),
          fieldMessage(4, register(ids, fieldBytes(1, orderKey(out.index)))),
          stamp(ids),
          trio(ids, 13),
          fieldMessage(17, register(ids, PAGE_COLOUR_BLOCK)),
        ]),
      ),
    );
  }
  // #105 per page
  for (const out of pages) {
    records.push(
      event(
        out.notes,
        EVENT_SEARCH_UPDATED,
        concat([
          fieldVarint(1, 1),
          fieldBytes(2, docUuid),
          fieldBytes(4, out.notes),
          fieldBytes(6, RECOGNITION_LANGUAGE),
          stamp(ids),
          trio(ids, 13),
        ]),
      ),
    );
  }
  // #10 current page
  records.push(
    event(
      docUuid,
      EVENT_CURRENT_PAGE,
      concat([
        fieldBytes(1, docUuid),
        fieldBytes(2, pages[0].entity),
        fieldBytes(3, PAGING_PREFIX + ids.uuid()),
        stamp(ids),
        trio(ids, 13),
      ]),
    ),
  );
  // #102 per non-empty page
  for (const out of pages) {
    if (out.content.length > 0) {
      records.push(
        event(
          out.notes,
          EVENT_NOTES_WRITTEN,
          concat([fieldBytes(1, out.notes), stamp(ids), trio(ids, 13), fieldBytes(16, docUuid)]),
        ),
      );
    }
  }
  return encodeRecords(records);
}

// ----------------------------------------------------------------------- public API

/**
 * Build the ZIP members [{name, data}] in GoodNotes' member order (exposed for tests).
 * @param {{title?:string, pages:Array}} doc
 */
export async function buildGoodnotesMembers(doc) {
  const ids = new Ids();
  const ctx = { ids, attachments: [], templates: [], templateCache: new Map() };
  const title = String((doc && doc.title) || 'Untitled Notebook');
  let pages = (doc && doc.pages) || [];
  if (pages.length === 0) pages = [{ width: DEFAULT_PAGE_SIZE[0], height: DEFAULT_PAGE_SIZE[1], strokes: [] }];

  const outs = [];
  for (let index = 0; index < pages.length; index++) {
    const page = pages[index];
    const template = await generatedTemplate(ctx, page);
    const [entity, notes] = ids.pageUuids();
    outs.push({ index, page, entity, notes, template, content: new Uint8Array(0) });
  }
  for (const out of outs) out.content = pageContent(ids, out);

  const docUuid = ids.uuid();
  const members = [{ name: 'index.search.pb', data: new Uint8Array(0) }];
  members.push({
    name: 'index.notes.pb',
    data: encodeRecords(outs.map((o) => concat([fieldBytes(1, o.notes), fieldBytes(2, 'notes/' + o.notes)]))),
  });
  for (const out of outs) members.push({ name: 'notes/' + out.notes, data: out.content });
  members.push({ name: 'index.events.pb', data: buildEvents(ctx, docUuid, title, outs) });
  members.push({ name: 'thumbnail.jpg', data: THUMBNAIL_JPEG });
  members.push({
    name: 'index.attachments.pb',
    data: encodeRecords(
      ctx.attachments.map((a) => concat([fieldBytes(1, a.uuid), fieldBytes(2, 'attachments/' + a.uuid)])),
    ),
  });
  for (const att of ctx.attachments) members.push({ name: 'attachments/' + att.uuid, data: att.data });
  members.push({ name: 'schema.pb', data: SCHEMA_PB });
  return members;
}

/**
 * @param {{title?:string, pages:Array<{width:number,height:number,strokes:Array}>}} doc
 * @returns {Promise<Uint8Array>} the .goodnotes file
 */
export async function writeGoodnotes(doc) {
  const members = await buildGoodnotesMembers(doc);
  return createZip(members);
}
