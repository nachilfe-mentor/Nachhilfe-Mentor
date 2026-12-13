/*
 * Shared helpers for the note-app writers (random ids, byte buffers, compression).
 *
 * Port of ideas from gnnote (Python), Copyright (c) 2026 Jakub Fabrici, MIT License.
 * See LICENSE-gnnote.txt and NOTICE-gnnote.txt in this folder.
 *
 * Browser-safe: only Uint8Array, DataView, TextEncoder, crypto.getRandomValues
 * (with a Math.random fallback) and CompressionStream when available.
 */

const encoder = new TextEncoder();

export function utf8(str) {
  return encoder.encode(str);
}

export function concat(parts) {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  return out;
}

export function hexToBytes(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.substr(i * 2, 2), 16);
  return out;
}

// ------------------------------------------------------------------ randomness

export function randomBytes(n) {
  const out = new Uint8Array(n);
  const c = globalThis.crypto;
  if (c && typeof c.getRandomValues === 'function') {
    // getRandomValues is limited to 65536 bytes per call; we never ask for more.
    c.getRandomValues(out);
  } else {
    for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
  }
  return out;
}

export function randomUint32() {
  const b = randomBytes(4);
  return ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
}

/** Random 63-bit positive integer as BigInt (never 0). */
export function randomUint63() {
  const b = randomBytes(8);
  b[0] &= 0x7f;
  let v = 0n;
  for (let i = 0; i < 8; i++) v = (v << 8n) | BigInt(b[i]);
  return v === 0n ? 1n : v;
}

const HEX = '0123456789ABCDEF';

/** Uppercase UUID4 string, built from getRandomValues (also works outside secure contexts). */
export function uuid4Upper() {
  const b = randomBytes(16);
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  let s = '';
  for (let i = 0; i < 16; i++) {
    if (i === 4 || i === 6 || i === 8 || i === 10) s += '-';
    s += HEX[b[i] >> 4] + HEX[b[i] & 15];
  }
  return s;
}

// ------------------------------------------------------------------ CRC32

let crcTable = null;
export function crc32(data) {
  if (!crcTable) {
    crcTable = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c;
    }
  }
  let crc = -1;
  for (let i = 0; i < data.length; i++) crc = crcTable[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ -1) >>> 0;
}

export function adler32(data) {
  let a = 1;
  let b = 0;
  const MOD = 65521;
  let i = 0;
  while (i < data.length) {
    const end = Math.min(i + 3800, data.length);
    for (; i < end; i++) {
      a += data[i];
      b += a;
    }
    a %= MOD;
    b %= MOD;
  }
  return ((b << 16) | a) >>> 0;
}

// ------------------------------------------------------------------ compression

/** True when CompressionStream supports `format` ('deflate-raw' | 'deflate' | 'gzip') here. */
export function canCompress(format) {
  if (typeof CompressionStream === 'undefined') return false;
  try {
    // eslint-disable-next-line no-new
    new CompressionStream(format);
    return true;
  } catch (e) {
    return false;
  }
}

/** Run `data` through a CompressionStream of `format`; returns a Uint8Array. */
export async function compressWith(format, data) {
  const cs = new CompressionStream(format);
  const writer = cs.writable.getWriter();
  const reader = cs.readable.getReader();
  const chunks = [];
  const pump = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
    }
  })();
  const feed = (async () => {
    await writer.write(data);
    await writer.close();
  })();
  await Promise.all([feed, pump]);
  return concat(chunks);
}

/** zlib container (RFC 1950) with stored blocks only: the no-CompressionStream fallback. */
export function zlibStored(data) {
  const blocks = [];
  blocks.push(new Uint8Array([0x78, 0x01]));
  let pos = 0;
  if (data.length === 0) blocks.push(new Uint8Array([1, 0, 0, 0xff, 0xff]));
  while (pos < data.length) {
    const n = Math.min(65535, data.length - pos);
    const last = pos + n >= data.length ? 1 : 0;
    const h = new Uint8Array(5);
    h[0] = last;
    h[1] = n & 0xff;
    h[2] = n >> 8;
    h[3] = ~n & 0xff;
    h[4] = (~n >> 8) & 0xff;
    blocks.push(h, data.subarray(pos, pos + n));
    pos += n;
  }
  const ad = adler32(data);
  blocks.push(new Uint8Array([ad >>> 24, (ad >>> 16) & 255, (ad >>> 8) & 255, ad & 255]));
  return concat(blocks);
}

/** zlib-compress (RFC 1950): CompressionStream('deflate') when present, else stored blocks. */
export async function zlibCompress(data) {
  if (canCompress('deflate')) {
    try {
      return await compressWith('deflate', data);
    } catch (e) {
      /* fall through to stored */
    }
  }
  return zlibStored(data);
}
