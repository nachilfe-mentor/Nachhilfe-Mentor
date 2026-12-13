/*
 * Binary property list ("bplist00") writer, write side only.
 *
 * Replaces Python's plistlib.dumps(fmt=FMT_BINARY) used by gnnote/notability/archivebuilder.py
 * (gnnote is Copyright (c) 2026 Jakub Fabrici, MIT License; see LICENSE-gnnote.txt).
 *
 * Value model (JS has no int/float distinction, so reals are wrapped):
 *   null/undefined -> 0x00 (null)      boolean -> bool          number (integer) / bigint -> int
 *   Real           -> float64          string -> ASCII or UTF-16BE string
 *   Uint8Array     -> data             Array -> array           UID -> uid
 *   plain object   -> dict (keys sorted by code unit, like plistlib's sort_keys=True)
 * Equal strings, ints, reals and bools are stored once (as plistlib does).
 */
import { concat } from './util.js';

export class UID {
  constructor(n) {
    this.n = n;
  }
}

export class Real {
  constructor(v) {
    this.v = Number(v);
  }
}

function sizeBytes(n) {
  if (n < 0x100) return 1;
  if (n < 0x10000) return 2;
  if (n < 0x100000000) return 4;
  return 8;
}

function writeUint(dv, pos, size, value) {
  // big-endian unsigned of `size` bytes
  for (let i = size - 1; i >= 0; i--) {
    dv.setUint8(pos + i, Number(value % 256));
    value = value / 256;
    value = Math.floor(value);
  }
}

class Writer {
  constructor() {
    this.chunks = [];
    this.length = 0;
    this.offsets = [];
    this.table = new Map(); // dedup key -> index
    this.objects = []; // flattened, in write order
  }

  keyOf(value) {
    if (typeof value === 'string') return 's:' + value;
    if (typeof value === 'number') return 'i:' + value;
    if (typeof value === 'bigint') return 'i:' + value.toString();
    if (typeof value === 'boolean') return 'b:' + value;
    if (value instanceof Real) return 'r:' + (Object.is(value.v, -0) ? '-0' : String(value.v));
    return null;
  }

  flatten(value) {
    if (value === undefined) value = null;
    const k = this.keyOf(value);
    if (k !== null) {
      if (this.table.has(k)) return this.table.get(k);
    }
    const idx = this.objects.length;
    this.objects.push(null);
    if (k !== null) this.table.set(k, idx);
    let entry;
    if (Array.isArray(value)) {
      const refs = [];
      entry = { type: 'array', refs, value };
      this.objects[idx] = entry;
      for (const v of value) refs.push(this.flatten(v));
    } else if (value && typeof value === 'object' && !(value instanceof Uint8Array) && !(value instanceof UID) && !(value instanceof Real)) {
      const keys = Object.keys(value).sort();
      const krefs = [];
      const vrefs = [];
      entry = { type: 'dict', krefs, vrefs };
      this.objects[idx] = entry;
      for (const key of keys) krefs.push(this.flatten(key));
      for (const key of keys) vrefs.push(this.flatten(value[key]));
    } else {
      this.objects[idx] = { type: 'leaf', value };
    }
    return idx;
  }

  header(tag, size) {
    if (size < 15) return Uint8Array.of(tag | size);
    const sb = sizeBytes(size);
    const exp = { 1: 0, 2: 1, 4: 2, 8: 3 }[sb];
    const out = new Uint8Array(2 + sb);
    out[0] = tag | 0x0f;
    out[1] = 0x10 | exp;
    writeUint(new DataView(out.buffer), 2, sb, size);
    return out;
  }

  encodeLeaf(v, refSize) {
    if (v === null) return Uint8Array.of(0x00);
    if (typeof v === 'boolean') return Uint8Array.of(v ? 0x09 : 0x08);
    if (typeof v === 'number' || typeof v === 'bigint') {
      const big = typeof v === 'bigint' ? v : BigInt(v);
      if (typeof v === 'number' && !Number.isInteger(v)) throw new Error('bplist: non-integer number, wrap in Real');
      if (big < 0n) {
        const out = new Uint8Array(9);
        out[0] = 0x13;
        new DataView(out.buffer).setBigInt64(1, big, false);
        return out;
      }
      let size;
      if (big < 0x100n) size = 1;
      else if (big < 0x10000n) size = 2;
      else if (big < 0x100000000n) size = 4;
      else if (big < 1n << 63n) size = 8;
      else throw new Error('bplist: integer too large');
      const out = new Uint8Array(1 + size);
      out[0] = 0x10 | { 1: 0, 2: 1, 4: 2, 8: 3 }[size];
      const dv = new DataView(out.buffer);
      if (size === 1) dv.setUint8(1, Number(big));
      else if (size === 2) dv.setUint16(1, Number(big), false);
      else if (size === 4) dv.setUint32(1, Number(big), false);
      else dv.setBigUint64(1, big, false);
      return out;
    }
    if (v instanceof Real) {
      const out = new Uint8Array(9);
      out[0] = 0x23;
      new DataView(out.buffer).setFloat64(1, v.v, false);
      return out;
    }
    if (typeof v === 'string') {
      let ascii = true;
      for (let i = 0; i < v.length; i++) {
        if (v.charCodeAt(i) > 0x7f) {
          ascii = false;
          break;
        }
      }
      if (ascii) {
        const head = this.header(0x50, v.length);
        const out = new Uint8Array(head.length + v.length);
        out.set(head, 0);
        for (let i = 0; i < v.length; i++) out[head.length + i] = v.charCodeAt(i);
        return out;
      }
      const head = this.header(0x60, v.length);
      const out = new Uint8Array(head.length + v.length * 2);
      out.set(head, 0);
      const dv = new DataView(out.buffer);
      for (let i = 0; i < v.length; i++) dv.setUint16(head.length + i * 2, v.charCodeAt(i), false);
      return out;
    }
    if (v instanceof Uint8Array) {
      return concat([this.header(0x40, v.length), v]);
    }
    if (v instanceof UID) {
      const size = sizeBytes(v.n);
      const out = new Uint8Array(1 + size);
      out[0] = 0x80 | (size - 1);
      writeUint(new DataView(out.buffer), 1, size, v.n);
      return out;
    }
    throw new Error('bplist: unsupported value type');
  }

  dump(root) {
    const rootIdx = this.flatten(root);
    const refSize = sizeBytes(this.objects.length);
    const parts = [new TextEncoder().encode('bplist00')];
    let pos = 8;
    const offsets = [];
    const putRefs = (refs) => {
      const out = new Uint8Array(refs.length * refSize);
      const dv = new DataView(out.buffer);
      refs.forEach((r, i) => writeUint(dv, i * refSize, refSize, r));
      return out;
    };
    for (const o of this.objects) {
      offsets.push(pos);
      let bytes;
      if (o.type === 'array') bytes = concat([this.header(0xa0, o.refs.length), putRefs(o.refs)]);
      else if (o.type === 'dict') bytes = concat([this.header(0xd0, o.krefs.length), putRefs(o.krefs), putRefs(o.vrefs)]);
      else bytes = this.encodeLeaf(o.value, refSize);
      parts.push(bytes);
      pos += bytes.length;
    }
    const offsetSize = sizeBytes(pos);
    const table = new Uint8Array(offsets.length * offsetSize);
    const tv = new DataView(table.buffer);
    offsets.forEach((off, i) => writeUint(tv, i * offsetSize, offsetSize, off));
    parts.push(table);
    const trailer = new Uint8Array(32);
    const trv = new DataView(trailer.buffer);
    trv.setUint8(6, offsetSize);
    trv.setUint8(7, refSize);
    trv.setBigUint64(8, BigInt(this.objects.length), false);
    trv.setBigUint64(16, BigInt(rootIdx), false);
    trv.setBigUint64(24, BigInt(pos), false);
    parts.push(trailer);
    return concat(parts);
  }
}

/** Serialise `root` as a binary plist. */
export function dumpBinaryPlist(root) {
  return new Writer().dump(root);
}
