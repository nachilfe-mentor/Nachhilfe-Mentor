/*
 * Xournal++ (.xopp) writer for pen strokes.
 *
 * Port of gnnote/xournalpp/writer.py (Python), Copyright (c) 2026 Jakub Fabrici, MIT License;
 * see LICENSE-gnnote.txt in this folder. gnnote's Xournal++ output follows inkterop's xopp
 * writer (MIT, Copyright (c) 2026 Caleb / cable729); see NOTICE-gnnote.txt.
 *
 * Output: gzip-compressed XML, file version 4 (what every released Xournal++ writes).
 * One layer per page with <stroke tool="pen" color="#rrggbbaa" width="w" capStyle="round">
 * x y x y ...</stroke>; a single-point stroke becomes two identical points (Xournal++ ignores
 * one-point strokes). A plain white solid background per page.
 *
 * gzip needs CompressionStream('gzip'). A plain-XML file with the .xopp extension is not a valid
 * .xopp, so without CompressionStream an Error is thrown.
 */
import { canCompress, compressWith, utf8 } from './util.js';

const FILE_VERSION = 4;
const DEFAULT_PAGE_SIZE = [595.27559, 841.88976];
const MAX_PAGE_SIDE = 1e6;
// eslint-disable-next-line no-control-regex
const INVALID_XML = /[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\ud800-\udfff]/gu; // u flag: only LONE surrogates match

function fmt(v) {
  let s = Number(v).toFixed(4);
  if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  return s === '' || s === '-0' ? '0' : s;
}

function toByte(value) {
  const v = Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;
  return Math.floor(v * 255 + 0.5);
}

function hex(color) {
  const c = Array.isArray(color) ? color : [0, 0, 0, 1];
  const comps = [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, c[3] ?? 1];
  return '#' + comps.map((v) => toByte(Number(v)).toString(16).padStart(2, '0')).join('');
}

function escapeText(value) {
  return String(value)
    .replace(INVALID_XML, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\r/g, '&#13;');
}

/** Build the content XML (string). Exposed for tests. */
export function buildXoppXml(doc) {
  let pages = (doc && doc.pages) || [];
  if (pages.length === 0) pages = [{ width: DEFAULT_PAGE_SIZE[0], height: DEFAULT_PAGE_SIZE[1], strokes: [] }];
  const title = String((doc && doc.title) || 'Untitled');
  const out = [
    '<?xml version="1.0" standalone="no"?>',
    `<xournal creator="handschrift-generator" fileversion="${FILE_VERSION}">`,
    `<title>${escapeText(title)}</title>`,
  ];
  for (const page of pages) {
    let w = Number(page.width);
    let h = Number(page.height);
    if (!(Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0 && w <= MAX_PAGE_SIDE && h <= MAX_PAGE_SIDE)) {
      [w, h] = DEFAULT_PAGE_SIZE;
    }
    out.push(`<page width="${fmt(w)}" height="${fmt(h)}">`);
    out.push('<background type="solid" color="#ffffffff" style="plain"/>');
    const body = [];
    for (const stroke of page.strokes || []) {
      const pts = (stroke.points || []).filter((p) => Number.isFinite(p[0]) && Number.isFinite(p[1]));
      if (pts.length === 0) continue;
      if (pts.length === 1) pts.push([pts[0][0], pts[0][1]]);
      const width = stroke.width > 0 && Number.isFinite(stroke.width) ? Number(stroke.width) : 1;
      const coords = pts.map((p) => `${fmt(p[0])} ${fmt(p[1])}`).join(' ');
      body.push(
        `<stroke tool="pen" color="${hex(stroke.color)}" width="${fmt(width)}" capStyle="round">${coords}</stroke>`,
      );
    }
    if (body.length) {
      out.push('<layer>', ...body, '</layer>');
    } else {
      out.push('<layer/>');
    }
    out.push('</page>');
  }
  out.push('</xournal>');
  return out.join('\n') + '\n';
}

/**
 * @param {{title?:string, pages:Array<{width:number,height:number,strokes:Array}>}} doc
 * @returns {Promise<Uint8Array>} gzip-compressed XML (.xopp)
 */
export async function writeXopp(doc) {
  if (!canCompress('gzip')) {
    throw new Error(
      'Xournal++ export needs CompressionStream("gzip"), which this browser does not provide. ' +
        'Please use a current Safari, Chrome, Edge or Firefox.',
    );
  }
  return compressWith('gzip', utf8(buildXoppXml(doc)));
}
