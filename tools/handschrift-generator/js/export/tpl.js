/*
 * "tpl" images (Troy Hanson tpl) as used for GoodNotes ink strokes: flat (constant width)
 * stroke encoder.
 *
 * Port of gnnote/tpl.py (FlatStroke, encode_flat, from_polyline), Copyright (c) 2026
 * Jakub Fabrici, MIT License; see LICENSE-gnnote.txt in this folder.
 *
 * Layout: "tpl\0", u32 total length, format string "vuA(v)A(S(uu))A(S(uuuu))vA(f)\0", then
 * little-endian values: u16 version(2), u32 bits(width), u32 count + u16 flags (0 then 1 per
 * quad), u32 count(1) + start (x, y) as float32 bits, u32 N + N quads (cx, cy, ex, ey) as
 * float32 bits, u16 trailer(1), u32 0 (empty dash array).
 */
const FORMAT = 'vuA(v)A(S(uu))A(S(uuuu))vA(f)';
const FORMAT_BYTES = (() => {
  const b = new Uint8Array(FORMAT.length + 1);
  for (let i = 0; i < FORMAT.length; i++) b[i] = FORMAT.charCodeAt(i);
  return b;
})();

/**
 * A single polyline segment chain -> flat stroke: every segment p_i -> p_i+1 becomes one
 * straight quad whose control is the segment midpoint; one point becomes a `minSegment`
 * long dash. Returns { width, start: [x,y], quads: [[cx,cy,ex,ey],...] }.
 */
export function flatFromPolyline(points, width, minSegment = 0.3) {
  const pts = points.map((p) => [Number(p[0]), Number(p[1])]);
  if (pts.length === 0) throw new Error('a stroke needs at least one point');
  if (pts.length === 1) pts.push([pts[0][0] + minSegment, pts[0][1]]);
  const quads = [];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    quads.push([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, q[0], q[1]]);
  }
  return { width: Number(width), start: pts[0], quads };
}

/** Serialise a flat stroke exactly as GoodNotes does. */
export function encodeFlat(stroke) {
  const n = stroke.quads.length;
  if (n === 0) throw new Error('flat stroke needs at least one segment');
  const bodyLen = 2 + 4 + 4 + 2 * (n + 1) + 4 + 8 + 4 + 16 * n + 2 + 4;
  const total = 8 + FORMAT_BYTES.length + bodyLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out[0] = 0x74; // t
  out[1] = 0x70; // p
  out[2] = 0x6c; // l
  out[3] = 0;
  dv.setUint32(4, total, true);
  out.set(FORMAT_BYTES, 8);
  let pos = 8 + FORMAT_BYTES.length;
  const f32 = (v) => {
    if (!Number.isFinite(v)) throw new Error('flat stroke values must be finite');
    dv.setFloat32(pos, v, true);
    pos += 4;
  };
  dv.setUint16(pos, 2, true);
  pos += 2;
  f32(stroke.width);
  dv.setUint32(pos, n + 1, true);
  pos += 4;
  dv.setUint16(pos, 0, true);
  pos += 2;
  for (let i = 0; i < n; i++) {
    dv.setUint16(pos, 1, true);
    pos += 2;
  }
  dv.setUint32(pos, 1, true);
  pos += 4;
  f32(stroke.start[0]);
  f32(stroke.start[1]);
  dv.setUint32(pos, n, true);
  pos += 4;
  for (const q of stroke.quads) {
    f32(q[0]);
    f32(q[1]);
    f32(q[2]);
    f32(q[3]);
  }
  dv.setUint16(pos, 1, true);
  pos += 2;
  dv.setUint32(pos, 0, true);
  pos += 4;
  return out;
}
