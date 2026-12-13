/*
 * Minimal ZIP writer (no ZIP64, no encryption, no data descriptors).
 *
 * Written for the note-app exporters ported from gnnote (Python), Copyright (c) 2026
 * Jakub Fabrici, MIT License; see LICENSE-gnnote.txt in this folder.
 *
 * Members are written in the order given. Each member is deflated with
 * CompressionStream('deflate-raw') when the browser has it (and the result is smaller),
 * otherwise stored. Entries mimic what Python's zipfile writes for gnnote output:
 * "version made by" = Unix (3), version needed 20, external attributes 0100644 / 040755,
 * UTF-8 flag for non-ASCII names, DOS timestamp.
 */
import { crc32, canCompress, compressWith, utf8 } from './util.js';

const U32_MAX = 0xffffffff;

function dosDateTime(date) {
  let y = date.getFullYear();
  if (y < 1980) y = 1980;
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((y - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return [time & 0xffff, day & 0xffff];
}

function isAscii(str) {
  for (let i = 0; i < str.length; i++) if (str.charCodeAt(i) > 0x7e || str.charCodeAt(i) < 0x20) return false;
  return true;
}

/**
 * @param {Array<{name:string, data?:Uint8Array, dir?:boolean, store?:boolean}>} members
 *        `dir: true` writes a directory entry (name should end with "/").
 *        `store: true` forces method 0 for that member.
 * @param {{compress?:boolean, date?:Date}} [options]  compress=false forces stored everywhere.
 * @returns {Promise<Uint8Array>}
 */
export async function createZip(members, options = {}) {
  const useDeflate = options.compress !== false && canCompress('deflate-raw');
  const [dosTime, dosDate] = dosDateTime(options.date || new Date());
  const locals = [];
  const centrals = [];
  let offset = 0;

  for (const m of members) {
    const isDir = !!m.dir;
    const data = isDir ? new Uint8Array(0) : m.data || new Uint8Array(0);
    const nameBytes = utf8(m.name);
    const flags = isAscii(m.name) ? 0 : 0x0800;
    const crc = crc32(data);
    let method = 0;
    let body = data;
    if (useDeflate && !isDir && !m.store && data.length > 0) {
      let packed = null;
      try {
        packed = await compressWith('deflate-raw', data);
      } catch (e) {
        packed = null;
      }
      if (packed && packed.length < data.length) {
        method = 8;
        body = packed;
      }
    }
    if (body.length > U32_MAX || data.length > U32_MAX || offset > U32_MAX) {
      throw new Error('ZIP: member or archive larger than 4 GiB is not supported');
    }
    if (members.length > 0xffff) throw new Error('ZIP: too many members');

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint16(10, dosTime, true);
    lv.setUint16(12, dosDate, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, (3 << 8) | 20, true); // made by Unix, spec 2.0
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint16(12, dosTime, true);
    cv.setUint16(14, dosDate, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true); // extra
    cv.setUint16(32, 0, true); // comment
    cv.setUint16(34, 0, true); // disk
    cv.setUint16(36, 0, true); // internal attrs
    const ext = isDir ? ((0o40755 << 16) | 0x10) >>> 0 : (0o100644 << 16) >>> 0;
    cv.setUint32(38, ext, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    locals.push(local, body);
    centrals.push(central);
    offset += local.length + body.length;
  }

  let centralSize = 0;
  for (const c of centrals) centralSize += c.length;
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, members.length, true);
  ev.setUint16(10, members.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const parts = locals.concat(centrals, [end]);
  let total = 0;
  for (const p of parts) total += p.length;
  if (total > U32_MAX) throw new Error('ZIP: archive larger than 4 GiB is not supported');
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}
