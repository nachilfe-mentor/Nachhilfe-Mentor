// Glyph source for the built-in OFL fonts: text is shaped with HarfBuzz (contextual
// alternates give correct cursive joins), each glyph id maps to precomputed centerline strokes.

import { bbox, mapStrokes, mergeTouching } from './geom.js';

let hbPromise = null;

export function loadHarfBuzz(base) {
  if (!hbPromise) hbPromise = import(base + 'vendor/harfbuzz/index.mjs');
  return hbPromise;
}

export class ShapedSource {
  static async load(base, id) {
    const dir = `${base}data/fonts/${id}/`;
    const [hb, meta, fontBuf] = await Promise.all([
      loadHarfBuzz(base),
      fetch(dir + 'strokes.json').then((r) => { if (!r.ok) throw new Error('Schriftdaten fehlen'); return r.json(); }),
      fetch(dir + 'font.ttf').then((r) => r.arrayBuffer()),
    ]);
    return new ShapedSource(hb, meta, fontBuf);
  }

  constructor(hb, meta, fontBuf) {
    this.kind = 'shaped';
    this.meta = meta;
    this.style = meta.style;
    this.id = meta.id;
    this.hb = hb;
    this.face = new hb.Face(new hb.Blob(fontBuf));
    this.font = new hb.Font(this.face);
    this.scale = 100 / (meta.xHeight || meta.upem * 0.4);
    this.cache = new Map();
    this.space = Math.max(40, this.shape(' ').adv * 1.05);
  }

  shape(text) {
    let res = this.cache.get(text);
    if (res) return res;
    const buf = new this.hb.Buffer();
    buf.addText(text);
    buf.guessSegmentProperties();
    this.hb.shape(this.font, buf);
    const infos = buf.getGlyphInfos(), pos = buf.getGlyphPositions();
    buf.destroy?.();
    const s = this.scale;
    let pen = 0;
    const parts = [];
    for (let i = 0; i < infos.length; i++) {
      const data = this.meta.glyphs[infos[i].codepoint];
      const ox = pen + (pos[i].xOffset || 0), oy = pos[i].yOffset || 0;
      if (data && data.strokes && data.strokes.length) {
        parts.push({ cl: infos[i].cluster, strokes: mapStrokes(data.strokes, (x, y) => [(x + ox) * s, -(y + oy) * s]) });
      }
      pen += pos[i].xAdvance || 0;
    }
    res = { parts, adv: pen * s };
    if (this.cache.size > 4000) this.cache.clear();
    this.cache.set(text, res);
    return res;
  }

  // ctx: {r, nat}
  word(text, ctx) {
    const { r, nat = 0.4 } = ctx;
    const { parts, adv } = this.shape(text);
    const cursive = this.style === 'cursive';
    let strokes = [];
    for (const p of parts) {
      if (cursive) { strokes.push(...p.strokes); continue; }
      // print fonts: small per-glyph variation so repeated letters are not identical
      const b = bbox(p.strokes);
      const cx = (b.x0 + b.x1) / 2;
      const sy = r.gauss(1, 0.035 * nat), sh = r.gauss(0, 0.04 * nat), hop = r.gauss(0, 2.2 * nat);
      strokes.push(...mapStrokes(p.strokes, (x, y) => [cx + (x - cx) - y * sh, y * sy + hop]));
    }
    if (cursive) strokes = mergeTouching(strokes, 2.5);
    return { strokes, adv };
  }

  glyphRaw(ch) {
    const { parts } = this.shape(ch);
    const strokes = parts.flatMap((p) => p.strokes);
    if (!strokes.length) return null;
    const b = bbox(strokes);
    return { strokes: strokes.map((s) => s.map((v, i) => (i % 2 ? v : v - b.x0))), w: b.w };
  }
}
