/*
 * Apple framed LZ4 ("bv41" ... "bv4$"), write side, level 0 only.
 *
 * Port of gnnote/applelz4.py (Python), Copyright (c) 2026 Jakub Fabrici, MIT License;
 * see LICENSE-gnnote.txt in this folder.
 *
 *   stream := block* 'bv4$'
 *   block  := 'bv41' u32 decoded_size u32 encoded_size <LZ4 block>      (little endian)
 *
 * Like gnnote's compress(level=0): the data is cut into 32 KiB chunks and every chunk becomes
 * one 'bv41' block holding a single all-literal LZ4 sequence (token 0xF0 + length extension
 * bytes + the chunk, or n << 4 + chunk for n < 15). That is plain standard LZ4 which every
 * known reader decodes; the ZIP deflate layer removes the redundancy again.
 */
import { concat } from './util.js';

const BLOCK_SIZE = 32768;
const MAGIC_COMPRESSED = [0x62, 0x76, 0x34, 0x31]; // "bv41"
const MAGIC_END = [0x62, 0x76, 0x34, 0x24]; // "bv4$"

function literalBlock(chunk) {
  const n = chunk.length;
  const head = [];
  if (n < 15) head.push(n << 4);
  else {
    head.push(0xf0);
    let rest = n - 15;
    while (rest >= 255) {
      head.push(255);
      rest -= 255;
    }
    head.push(rest);
  }
  return concat([Uint8Array.from(head), chunk]);
}

export function compress(data) {
  const parts = [];
  for (let start = 0; start < data.length; start += BLOCK_SIZE) {
    const chunk = data.subarray(start, Math.min(start + BLOCK_SIZE, data.length));
    const block = literalBlock(chunk);
    const header = new Uint8Array(12);
    header.set(MAGIC_COMPRESSED, 0);
    const dv = new DataView(header.buffer);
    dv.setUint32(4, chunk.length, true);
    dv.setUint32(8, block.length, true);
    parts.push(header, block);
  }
  parts.push(Uint8Array.from(MAGIC_END));
  return concat(parts);
}
