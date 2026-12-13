/*
 * Notability (.note) writer for pen strokes.
 *
 * Port of gnnote/notability/writer.py, archivebuilder.py and geometry.polyline_to_bezier
 * (Python), Copyright (c) 2026 Jakub Fabrici, MIT License; see LICENSE-gnnote.txt in this
 * folder. Mirrors a note saved by Notability 10.4 (sessionFormatVersion 5).
 *
 * Scope: pen strokes (colour, width) only; no images, text boxes or highlighters.
 *
 * ZIP container: <Name>/Session.plist (GLKeyedArchiver, root NoteTakingSession),
 * <Name>/metadata.plist (NSKeyedArchiver SessionInfo), <Name>/Recordings/library.plist (XML
 * plist), thumb.png / thumb2x / thumb3x / thumb6x (white RGB PNGs), empty directory entries
 * Assets/ Images/ PDFs/ HandwritingIndex/ Recordings/, and <Name>/PDFs/<UUID>.pdf in "pdf" mode.
 *
 * Document coordinates: one vertical strip of pages, page width W = 574 document points,
 * y down. A plain page occupies H = 1.3125 W. Model points (pt, origin top left) map with
 * x_doc = x0 + x_off + x * s, y_doc = y_off + y * s where s = W / page_width and
 * x0 = -W * 20 / 768 (Notability's paper starts left of document x = 0). Plain pages taller
 * than 1.3125 W (A4: 1.414) are scaled uniformly to fit and centred horizontally.
 *
 * options.paper:
 *   "plain" (default): Notability's plain paper; the path gnnote's author proved on an iPad.
 *   "pdf": every page is backed by a generated white PDF page of the page's own size, which
 *          keeps the A4 aspect ratio (this path is untested on a real device, see gnnote docs).
 *
 * Ink (richText['Handwriting Overlay'].SpatialHash, class InkedSpatialHash), little-endian
 * arrays: curvesnumpoints int32 (n_i = 1 + 3 k_i), curvespoints float32 x,y (anchor, then
 * c1,c2,anchor per segment), curvesfractionalwidths float32 per anchor, curveswidth float32 per
 * curve, curvescolors RGBA bytes, curvesstyles (3 = pen), eventTokens int32 (-1).
 */
import { createZip } from './zip.js';
import { makePaperPdf } from './paperpdf.js';
import { ArchiveBuilder, INT64_MAX } from './archive.js';
import { Real } from './bplist.js';
import { concat, crc32, uuid4Upper, utf8, zlibCompress } from './util.js';

const LEGACY_ASPECT = 1.3125;
const DEFAULT_PAGE_WIDTH = 574.0;
const BUNDLE_VERSION = '10.4';
const APP_BUILD = '4631';
const STYLE_PEN = 3;
const THUMB_SIZES = [
  ['thumb.png', 48, 63],
  ['thumb2x.png', 96, 126],
  ['thumb3x.png', 144, 189],
  ['thumb6x.png', 288, 378],
];
const MAX_NAME_BYTES = 200;
const X_INSET_FRACTION = 20 / 768;
const A4 = [595.2756, 841.8898];

const xInset = (w) => -Number(w) * X_INSET_FRACTION;

/** Python-style round(): halves go to the even neighbour. */
function roundHalfEven(x) {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}

// ----------------------------------------------------------------------- geometry

function dedupe(points, eps = 1e-3) {
  const out = [];
  for (const p of points) {
    const l = out[out.length - 1];
    if (!l || Math.abs(p[0] - l[0]) > eps || Math.abs(p[1] - l[1]) > eps) out.push(p);
  }
  return out;
}

function clampHandle(hx, hy, limit) {
  const len = Math.hypot(hx, hy);
  if (len > limit && len > 0) {
    const f = limit / len;
    return [hx * f, hy * f];
  }
  return [hx, hy];
}

/**
 * Chord-length Catmull-Rom fit (gnnote geometry.polyline_to_bezier): anchors pass through every
 * input point; handles are clamped to a third of their segment's chord. Returns
 * { anchors: [[x,y],...], controls: [[c1x,c1y,c2x,c2y],...] } with controls.length = anchors.length - 1.
 */
export function polylineToBezier(points) {
  let pts = points.slice();
  if (pts.length === 1) pts = [pts[0], [pts[0][0] + 0.5, pts[0][1] + 0.5]];
  const n = pts.length;
  const seg = [];
  for (let i = 0; i < n - 1; i++) seg.push(Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]));
  const controls = [];
  for (let i = 0; i < n - 1; i++) {
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const d1 = seg[i];
    const limit = d1 / 3;
    let hx;
    let hy;
    if (i > 0 && seg[i - 1] + d1 > 0) {
      const p0 = pts[i - 1];
      const k = d1 / (3 * (seg[i - 1] + d1));
      hx = (p2[0] - p0[0]) * k;
      hy = (p2[1] - p0[1]) * k;
    } else {
      hx = (p2[0] - p1[0]) / 3;
      hy = (p2[1] - p1[1]) / 3;
    }
    [hx, hy] = clampHandle(hx, hy, limit);
    const c1 = [p1[0] + hx, p1[1] + hy];
    if (i + 2 < n && d1 + seg[i + 1] > 0) {
      const p3 = pts[i + 2];
      const k = d1 / (3 * (d1 + seg[i + 1]));
      hx = (p3[0] - p1[0]) * k;
      hy = (p3[1] - p1[1]) * k;
    } else {
      hx = (p2[0] - p1[0]) / 3;
      hy = (p2[1] - p1[1]) / 3;
    }
    [hx, hy] = clampHandle(hx, hy, limit);
    controls.push([c1[0], c1[1], p2[0] - hx, p2[1] - hy]);
  }
  return { anchors: pts, controls };
}

// ----------------------------------------------------------------------- layout

function layout(doc, paper, width) {
  const plainH = LEGACY_ASPECT * width;
  const slots = [];
  const pdfFiles = new Map(); // id -> Promise<Uint8Array> resolved later
  const generated = new Map();
  let y = 0;
  const x0 = xInset(width);
  for (const page of doc.pages) {
    const pageW = page.width > 0 ? Number(page.width) : 612;
    const pageH = page.height > 0 ? Number(page.height) : pageW * LEGACY_ASPECT;
    let slot = null;
    if (paper === 'pdf') {
      const key = `${Math.round(pageW * 1000) / 1000}x${Math.round(pageH * 1000) / 1000}`;
      let pdfId = generated.get(key);
      if (!pdfId) {
        pdfId = `paper-${generated.size + 1}`;
        generated.set(key, pdfId);
        pdfFiles.set(pdfId, [pageW, pageH]);
      }
      const scale = width / pageW;
      const occupied = Math.ceil(pageH * scale);
      slot = { page, kind: 'pdf', yOffset: y + (occupied - pageH * scale), height: occupied, scale, xOffset: 0, pdfKey: pdfId, pdfPage: 1 };
    } else {
      let scale = width / pageW;
      let xOff = 0;
      if (pageH * scale > plainH + 1e-6) {
        scale = plainH / pageH;
        xOff = (width - pageW * scale) / 2;
      }
      slot = { page, kind: 'plain', yOffset: y, height: plainH, scale, xOffset: xOff };
    }
    slot.x0 = x0;
    slots.push(slot);
    y += slot.height;
  }
  return { slots, pdfFiles };
}

// ----------------------------------------------------------------------- ink

function buildInk(slots) {
  const points = [];
  const numpoints = [];
  const widths = [];
  const fractions = [];
  const colors = [];
  const styles = [];
  const tokens = [];
  for (const slot of slots) {
    const s = slot.scale;
    const toDoc = (p) => [slot.x0 + slot.xOffset + p[0] * s, slot.yOffset + p[1] * s];
    for (const stroke of slot.page.strokes || []) {
      const pts = (stroke.points || []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length === 0) continue;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const p of pts) {
        if (p[0] < x0) x0 = p[0];
        if (p[0] > x1) x1 = p[0];
        if (p[1] < y0) y0 = p[1];
        if (p[1] > y1) y1 = p[1];
      }
      let geom;
      if (x1 - x0 <= 1e-9 && y1 - y0 <= 1e-9) {
        geom = polylineToBezier([toDoc(pts[0])]); // a dot: tiny segment
      } else {
        geom = polylineToBezier(dedupe(pts).map(toDoc));
      }
      const { anchors, controls } = geom;
      if (anchors.length < 2 || controls.length !== anchors.length - 1) continue;
      let base = (stroke.width > 0 ? Number(stroke.width) : 0) * s;
      if (!(base > 1e-6)) base = 0.3;
      const flat = [anchors[0][0], anchors[0][1]];
      for (let i = 0; i < controls.length; i++) {
        const c = controls[i];
        const a = anchors[i + 1];
        flat.push(c[0], c[1], c[2], c[3], a[0], a[1]);
      }
      const col = Array.isArray(stroke.color) ? stroke.color : [0, 0, 0, 1];
      const rgba = [0, 1, 2, 3].map((i) => {
        const c = i === 3 && col[3] === undefined ? 1 : Number(col[i] ?? 0);
        return Math.max(0, Math.min(255, roundHalfEven(c * 255)));
      });
      for (const v of flat) points.push(v);
      numpoints.push(flat.length / 2);
      widths.push(base);
      for (let i = 0; i < anchors.length; i++) fractions.push(1);
      colors.push(...rgba);
      styles.push(STYLE_PEN);
      tokens.push(-1);
    }
  }
  const f32 = (arr) => {
    const out = new Uint8Array(arr.length * 4);
    const dv = new DataView(out.buffer);
    arr.forEach((v, i) => dv.setFloat32(i * 4, v, true));
    return out;
  };
  const i32 = (arr) => {
    const out = new Uint8Array(arr.length * 4);
    const dv = new DataView(out.buffer);
    arr.forEach((v, i) => dv.setInt32(i * 4, v, true));
    return out;
  };
  return {
    curvespoints: f32(points),
    curvesnumpoints: i32(numpoints),
    curveswidth: f32(widths),
    curvesfractionalwidths: f32(fractions),
    curvescolors: Uint8Array.from(colors),
    curvesstyles: Uint8Array.from(styles),
    eventTokens: i32(tokens),
    numcurves: numpoints.length,
    numpoints: points.length / 2,
    numfractionalwidths: fractions.length,
  };
}

// ----------------------------------------------------------------------- PNG thumbnails

function pngChunk(tag, payload) {
  const t = utf8(tag);
  const body = concat([t, payload]);
  const out = new Uint8Array(12 + payload.length);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, payload.length, false);
  out.set(body, 4);
  dv.setUint32(8 + payload.length, crc32(body), false);
  return out;
}

/** 8-bit RGB PNG filled with white. */
async function whitePng(width, height) {
  const row = new Uint8Array(1 + 3 * width).fill(0xff);
  row[0] = 0;
  const raw = new Uint8Array(row.length * height);
  for (let y = 0; y < height; y++) raw.set(row, y * row.length);
  const ihdr = new Uint8Array(13);
  const dv = new DataView(ihdr.buffer);
  dv.setUint32(0, width, false);
  dv.setUint32(4, height, false);
  ihdr.set([8, 2, 0, 0, 0], 8);
  return concat([
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', await zlibCompress(raw)),
    pngChunk('IEND', new Uint8Array(0)),
  ]);
}

// ----------------------------------------------------------------------- Session.plist

class SessionBuilder {
  constructor(width) {
    this.width = width;
    this.b = new ArchiveBuilder('GLKeyedArchiver', '$0');
    this.emptyArray = null;
    this.pdfNames = new Map();
  }

  sharedEmpty() {
    if (!this.emptyArray) this.emptyArray = this.b.array([]);
    return this.emptyArray;
  }

  attributed(subranges, stringUid) {
    return this.b.dictionary([
      ['stringKey', stringUid],
      ['subRangesKey', this.b.array(subranges, true)],
    ]);
  }

  spatialHash(a) {
    const b = this.b;
    const fields = {
      numcurves: b.add(a.numcurves),
      numfractionalwidths: b.add(a.numfractionalwidths),
      groupsArrays: b.array([], true),
      curvespoints: a.curvespoints,
      curvescolors: a.curvescolors,
      eventTokens: a.eventTokens,
      curvesnumpoints: a.curvesnumpoints,
      curvesfractionalwidths: a.curvesfractionalwidths,
      curveswidth: a.curveswidth,
      curvesstyles: a.curvesstyles,
      bezierPathsDataDictionary: b.dictionary([]),
      numpoints: b.add(a.numpoints),
    };
    return b.object('InkedSpatialHash', fields);
  }

  /** FormattedString with the template's key set (text is "" for ink-only notes). */
  formattedString(hashUid, reflow, text, layoutUid, pdfFilesUid, media) {
    const b = this.b;
    const backing = b.object('NBAttributedString', {
      NBAttributedBackingStringCodingKey: this.attributed([], b.mutableString(text)),
      NBAttributedLayoutStringCodingKey: this.attributed([], b.mutableString(text)),
    });
    return b.object('FormattedString', {
      formatVersion: 4,
      pageLayoutArray: layoutUid,
      formattedStringTextAlignmentKey: 0,
      attributedString: this.attributed([], b.string(text)),
      NBAttributedBackingString: backing,
      'Handwriting Overlay': b.object('HandwritingObject', { SpatialHash: hashUid }),
      reflowState: reflow,
      didBecomeReflowable: true,
      pdfFiles: pdfFilesUid,
      mediaObjects: media,
      'Handwriting Objects': b.array([], true),
      recordingTimestampString: this.attributed([], b.mutableString(text)),
    });
  }

  pageLayout(slots, pdfFiles) {
    const b = this.b;
    if (!slots.some((s) => s.kind === 'pdf') && (slots.length <= 1 || slotHasContent(slots[slots.length - 1]))) {
      return [this.sharedEmpty(), this.sharedEmpty()];
    }
    const fileUids = new Map();
    for (const key of pdfFiles.keys()) {
      const name = uuid4Upper() + '.pdf';
      this.pdfNames.set(key, name);
      fileUids.set(
        key,
        b.object('PDFFile', {
          pageNumbers: b.NULL,
          pdfFileName: b.string(name),
          version_4_1_OrLater: true,
          version: 2,
          contentBoxVersion: 1,
          highlights: this.sharedEmpty(),
        }),
      );
    }
    const entries = slots.map((slot) => {
      if (slot.kind === 'pdf' && fileUids.has(slot.pdfKey)) {
        return b.dictionary(
          [
            ['kPageLayoutPDFIsOriginalPageKey', true],
            ['kPageLayoutPDFPageNumberKey', slot.pdfPage],
            ['kPageLayoutPDFFileKey', fileUids.get(slot.pdfKey)],
          ],
          false,
        );
      }
      return b.dictionary([['kPageLayoutPDFPageNumberKey', INT64_MAX]], false);
    });
    return [b.array(entries), b.array(Array.from(fileUids.values()))];
  }

  build(slots, pdfFiles, name, subject, created) {
    const b = this.b;
    const root = b.reserve();
    const [layoutUid, pdfArray] = this.pageLayout(slots, pdfFiles);
    const ink = this.spatialHash(buildInk(slots));
    const media = this.sharedEmpty();
    const reflow = b.object('NBReflowStateLocked', {
      pageWidthInDocumentCoordsKey: new Real(this.width),
      nativeLayoutDeviceStringKey: b.string('iPad'),
    });
    const rich = this.formattedString(ink, reflow, '', layoutUid, pdfArray, media);
    const nameUid = b.mutableString(name);
    b.object(
      'NoteTakingSession',
      {
        subject: b.string(subject),
        NBNoteTakingSessionBundleVersionNumberKey: b.string(BUNDLE_VERSION),
        NBNoteTakingSessionHandwritingLanguageKey: b.string('en_US'),
        contentPlaybackEventManager: b.object('NBCPEventManager', {
          NBCPTimeManagerSOATimestampsKey: new Uint8Array(0),
          NBCPTimeManagerSOANumEventsKey: 0,
          NBCPTimeManagerSOARecordingIDsKey: new Uint8Array(0),
          NBCPTimeManagerSOADurationsKey: new Uint8Array(0),
          NBCPTimeManagerSOAEventIDsKey: new Uint8Array(0),
        }),
        NBPaperMinorVersionNumber: 1,
        paperLineStyle: 0,
        NBNoteTakingSessionMinorVersionNumberKey: 5,
        packagePath: nameUid,
        tags: b.string(''),
        NBNoteTakingSessionIsHighlighterBehindTextKey: true,
        sessionFormatVersion: 5,
        paperIndex: 12,
        NBNoteTakingSessionAllowHighlighterConversionKey: false,
        NBPaperMajorVersionNumber: 1,
        richText: rich,
        isReadOnly: false,
        creationDate: b.date(created),
        name: nameUid,
      },
      root,
    );
    b.setRoot(root);
    return b.dumps();
  }
}

function slotHasContent(slot) {
  return !!(slot.page.strokes && slot.page.strokes.length);
}

function metadataPlist(name, subject, created, noteUuid) {
  const b = new ArchiveBuilder('NSKeyedArchiver', 'root');
  const root = b.reserve();
  const nameUid = b.mutableString(name, false);
  const creation = b.date(created);
  const modified = b.date(created);
  const perType = b.dictionary([
    [8, creation],
    [2, modified],
    [16, creation],
    [1, creation],
    [4, creation],
  ]);
  b.object(
    'SessionInfo',
    {
      notePackagePath: nameUid,
      noteLastChangeDatePerTypeKey: perType,
      noteCreationDateKey: creation,
      associatedProductsKey: b.array([]),
      uuidKey: b.string(noteUuid),
      noteSubject: b.string(subject),
      noteHasRecordingKey: false,
      noteName: nameUid,
      noteTags: b.string(''),
      noteModifiedDateKey: modified,
    },
    root,
  );
  b.setRoot(root);
  return b.dumps();
}

function libraryPlist() {
  return utf8(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0">\n<dict>\n' +
      `\t<key>application version</key>\n\t<string>${APP_BUILD}</string>\n` +
      '\t<key>library-format-version</key>\n\t<string>1.0</string>\n' +
      '\t<key>recordings</key>\n\t<dict/>\n' +
      '</dict>\n</plist>\n',
  );
}

/** Replace unpaired UTF-16 surrogates with U+FFFD (no regex lookbehind: Safari < 16.4). */
function replaceLoneSurrogates(text) {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const d = i + 1 < text.length ? text.charCodeAt(i + 1) : 0;
      if (d >= 0xdc00 && d <= 0xdfff) {
        out += text[i] + text[i + 1];
        i++;
      } else out += '\ufffd';
    } else if (c >= 0xdc00 && c <= 0xdfff) out += '\ufffd';
    else out += text[i];
  }
  return out;
}

function noteName(doc) {
  let title = String((doc && doc.title) || 'Untitled');
  // lone surrogates are not encodable
  title = replaceLoneSurrogates(title);
  title = title.normalize('NFC');
  let cleaned = '';
  for (const ch of title) {
    if ('/\\:'.includes(ch) || ch.codePointAt(0) < 32) continue;
    cleaned += ch;
  }
  cleaned = cleaned.replace(/^[ .]+|[ .]+$/g, '');
  const bytes = utf8(cleaned);
  if (bytes.length > MAX_NAME_BYTES) {
    let cut = MAX_NAME_BYTES;
    while (cut > 0 && (bytes[cut] & 0xc0) === 0x80) cut--; // do not split a UTF-8 sequence
    cleaned = new TextDecoder().decode(bytes.subarray(0, cut)).replace(/[ .]+$/g, '');
  }
  return cleaned || 'Untitled';
}

// ----------------------------------------------------------------------- public API

/**
 * @param {{title?:string, pages:Array<{width:number,height:number,strokes:Array}>}} doc
 * @param {{paper?: 'plain'|'pdf', pageWidth?: number}} [options]
 * @returns {Promise<Uint8Array>} the .note file
 */
export async function writeNotability(doc, options = {}) {
  const width = options.pageWidth > 0 ? Number(options.pageWidth) : DEFAULT_PAGE_WIDTH;
  const paper = options.paper === 'pdf' ? 'pdf' : 'plain';
  let pages = (doc && doc.pages) || [];
  if (pages.length === 0) pages = [{ width: A4[0], height: A4[1], strokes: [] }];
  const work = { title: doc && doc.title, pages };

  const { slots, pdfFiles } = layout(work, paper, width);
  const name = noteName(work);
  const subject = String(options.subject || 'Handschrift Generator');
  const created = Date.now() / 1000;
  const noteUuid = uuid4Upper();

  const session = new SessionBuilder(width);
  const sessionBytes = session.build(slots, pdfFiles, name, subject, created);
  const metadata = metadataPlist(name, subject, created, noteUuid);

  const date = new Date(created * 1000);
  const members = [];
  for (const d of ['Assets/', 'Images/', 'PDFs/', 'HandwritingIndex/', 'Recordings/']) {
    members.push({ name: `${name}/${d}`, dir: true });
  }
  members.push({ name: `${name}/Session.plist`, data: sessionBytes });
  members.push({ name: `${name}/metadata.plist`, data: metadata });
  members.push({ name: `${name}/Recordings/library.plist`, data: libraryPlist() });
  for (const [fname, w, h] of THUMB_SIZES) {
    members.push({ name: `${name}/${fname}`, data: await whitePng(w, h) });
  }
  for (const [key, size] of pdfFiles) {
    const pdfName = session.pdfNames.get(key);
    if (pdfName) members.push({ name: `${name}/PDFs/${pdfName}`, data: await makePaperPdf(size[0], size[1]) });
  }
  return createZip(members, { date });
}
