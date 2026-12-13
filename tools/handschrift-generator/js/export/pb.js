/*
 * Protocol-buffer wire encoding and length-prefixed record streams (write side only).
 *
 * Port of gnnote/protobuf.py (Python), Copyright (c) 2026 Jakub Fabrici, MIT License;
 * see LICENSE-gnnote.txt in this folder.
 *
 * Wire types used: 0 varint, 1 fixed64, 2 length-delimited, 5 fixed32.
 * `n` arguments of varint helpers may be a Number (up to 2^53) or a BigInt.
 */
import { concat, utf8 } from './util.js';

export function varint(n) {
  if (typeof n === 'bigint') {
    if (n < 0n) n = BigInt.asUintN(64, n);
    const out = [];
    for (;;) {
      const byte = Number(n & 0x7fn);
      n >>= 7n;
      if (n) out.push(byte | 0x80);
      else {
        out.push(byte);
        return Uint8Array.from(out);
      }
    }
  }
  if (n < 0) return varint(BigInt.asUintN(64, BigInt(n)));
  const out = [];
  while (n >= 128) {
    out.push((n % 128) | 0x80);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return Uint8Array.from(out);
}

function key(number, wireType) {
  if (number < 1) throw new Error('field number must be >= 1');
  return varint((number << 3) | wireType);
}

export function fieldVarint(number, n) {
  return concat([key(number, 0), varint(n)]);
}

/** Length-delimited field; a string is UTF-8 encoded. */
export function fieldBytes(number, b) {
  const payload = typeof b === 'string' ? utf8(b) : b;
  return concat([key(number, 2), varint(payload.length), payload]);
}

export const fieldMessage = fieldBytes;

/** fixed32 field holding an IEEE-754 float32. */
export function fieldFixed32(number, f) {
  const out = new Uint8Array(key(number, 5).length + 4);
  const k = key(number, 5);
  out.set(k, 0);
  new DataView(out.buffer).setFloat32(k.length, f, true);
  return out;
}

/** fixed64 field holding an IEEE-754 float64. */
export function fieldFixed64Float(number, x) {
  const k = key(number, 1);
  const out = new Uint8Array(k.length + 8);
  out.set(k, 0);
  new DataView(out.buffer).setFloat64(k.length, x, true);
  return out;
}

/** Concatenate records, each prefixed by its varint length. */
export function encodeRecords(records) {
  const parts = [];
  for (const r of records) {
    parts.push(varint(r.length), r);
  }
  return concat(parts);
}
