// Page layout: Markdown blocks -> pages of pen strokes (pt, A4, y down).
// Port of the Python engine (Handschrift app) with smooth deformations that keep cursive joins intact.

import { parse } from './markdown.js';
import { rng, smoothNoise } from './random.js';
import { bbox } from './geom.js';

export const PAPERS = {
  blank: { name: 'Blanko', pitch: null },
  lined: { name: 'Liniert', pitch: 25.5, top: 76, left: 56 },   // ~9 mm Lineatur
  grid: { name: 'Kariert', pitch: 14.17, top: 56.7, left: 42.5 }, // 5 mm Karos
};

const STY = { 1: [1.45, 1.1, true], 2: [1.2, 0.95, true], 3: [1.06, 0.7, false] };

/**
 * opts: { size=1, nat=0.35 (0 ordentlich .. 1 natürlich), seed=1, mode, paper='blank',
 *         page=[595,842], margins=[L,R,T,B] }
 */
export function layout(text, source, opts = {}) {
  const size = opts.size ?? 1;
  const nat = opts.nat ?? 0.35;
  const r = rng(opts.seed ?? 1);
  const last = {};
  const [PW, PH] = opts.page || [595, 842];
  const paper = PAPERS[opts.paper] || PAPERS.blank;
  let [L, R, T, B] = opts.margins || [50, 36, 58, 44];
  let p = 26 * size;
  if (paper.pitch) {
    // write on the lines: line pitch = ruling (or two grid squares)
    p = paper === PAPERS.grid ? paper.pitch * 2 : paper.pitch;
    T = paper.top; L = Math.max(L, paper.left + 8);
  }
  const S = (8.2 * size) / 100;              // pt per glyph unit
  const xh = 8.2 * size;                      // x-height in pt
  const width = PW - L - R;
  const ctx = { r, nat, last, mode: opts.mode };
  const spaceU = source.space ?? 34;

  const lineOf = (text, sc, x0, hang) => {
    const lines = [];
    let cur = [], x = x0, xend = x0;
    const ends = [];
    for (const w of text.split(/\s+/).filter(Boolean)) {
      const g = source.word(w, ctx);
      const advPt = g.adv * sc;
      if (cur.length && x + advPt > width) { lines.push({ strokes: cur, xend }); cur = []; x = hang; }
      for (const s of g.strokes) { const o = new Array(s.length); for (let i = 0; i < s.length; i += 2) { o[i] = x + s[i] * sc; o[i + 1] = s[i + 1] * sc; } cur.push(o); }
      xend = x + advPt;
      if (!lines.length) ends.push(xend);
      x = xend + spaceU * sc * r.uniform(0.85, 1.15) * (1 + 0.15 * nat * r.gauss(0, 1));
    }
    lines.push({ strokes: cur, xend });
    lines.ends = ends;
    return lines;
  };

  const underline = (x0, x1, y) => {
    const slope = r.gauss(0, 0.003 + 0.006 * nat), ph = r.uniform(0, 6.3);
    const n = Math.max(8, Math.floor((x1 - x0) / 6));
    const o = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      o.push(x0 + (x1 - x0) * t, y + slope * (x1 - x0) * t + 0.35 * Math.sin(ph + i * 0.7) * (0.4 + nat));
    }
    return o;
  };

  const items = [];
  let prev = null;
  for (const b of parse(text)) {
    const kind = b[0];
    if (kind === 'gap') { prev = prev === null || prev === 'h' ? prev : 'gap'; continue; }
    if (kind === 'rule') {
      items.push({ strokes: [[underline(0, width, -0.3 * p), 'heading']], adv: p * 0.8, before: 0.3 * p, keep: false });
      prev = 'rule'; continue;
    }
    if (kind === 'h') {
      const lvl = Math.min(b[1], 3), [k, bef, ul] = STY[lvl];
      const lines = lineOf(b[2], S * k, 0, 0);
      lines.forEach((ln, j) => {
        const strokes = ln.strokes.map((s) => [s, 'heading']);
        if (ul) {
          strokes.push([underline(-1, ln.xend + 2, xh * k * 0.55 + 1.5), 'heading']);
          if (lvl === 1) strokes.push([underline(-1, ln.xend + 2, xh * k * 0.55 + 4.2), 'heading']);
        }
        items.push({ strokes, adv: p * (paper.pitch ? Math.max(1, Math.round(k)) : k), before: j === 0 && prev !== null ? bef * p : 0, keep: true, head: true });
      });
      prev = 'h'; continue;
    }
    if (kind === 'label') {
      lineOf(b[1], S, 0, 0).forEach((ln, j) => {
        const strokes = ln.strokes.map((s) => [s, 'text']);
        strokes.push([underline(-1, ln.xend + 1, xh * 0.55 + 1.2), 'text']);
        items.push({ strokes, adv: p, before: j || prev === null ? 0 : (prev === 'h' ? 0.3 : 0.55) * p, keep: true });
      });
      prev = 'label'; continue;
    }
    if (kind === 'li') {
      const [, lvl, marker, body] = b;
      const ind = lvl * 18;
      const mk = source.word(marker === '-' ? '-' : marker, ctx);
      const mb = bbox(mk.strokes);
      const mStrokes = mk.strokes.map((s) => s.map((v, i) => (i % 2 ? v * S : ind + (v - mb.x0) * S)));
      const hang = ind + Math.max(mb.w * S, marker === '-' ? 7.5 : 10) + (marker === '-' ? 5.5 : 4);
      lineOf(body, S, hang, hang).forEach((ln, j) => {
        let strokes = ln.strokes.map((s) => [s, 'text']);
        let bef = 0;
        if (j === 0) {
          strokes = mStrokes.map((s) => [s, 'text']).concat(strokes);
          bef = prev === null ? 0 : (prev === 'li' ? 0.08 : prev === 'h' || prev === 'label' ? 0.3 : 0.45) * p;
        }
        items.push({ strokes, adv: p, before: bef, keep: false });
      });
      prev = 'li'; continue;
    }
    if (kind === 'p') {
      const lines = lineOf(b[1], S, 0, 0);
      const pre = /^([^:]{1,32}):\s/.exec(b[1]);
      lines.forEach((ln, j) => {
        const strokes = ln.strokes.map((s) => [s, 'text']);
        if (j === 0 && !b[2] && pre && pre[1].split(/\s+/).length <= 3) {
          const n = pre[1].split(/\s+/).length;
          strokes.push([underline(-1, lines.ends[n - 1] + 1, xh * 0.55 + 1.2), 'text']);
        }
        const bef = j || prev === null || b[2] ? 0 : (prev === 'h' || prev === 'label' ? 0.3 : 0.55) * p;
        items.push({ strokes, adv: p, before: bef, keep: false });
      });
      prev = 'p'; continue;
    }
  }

  // ruled paper: spacing snaps to whole lines
  if (paper.pitch) for (const it of items) { it.before = Math.round(it.before / p) * p; it.adv = Math.max(p, Math.round(it.adv / p) * p); }

  const pages = [{ strokes: [] }];
  let y = T, top = true;
  const amp = 1.25 + 0.9 * nat;
  let walk = r.gauss(0, 1.5) * amp;
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    let bef = top ? 0 : it.before;
    let need = bef + it.adv;
    for (let j = i; items[j].keep && j + 1 < items.length; ) { j++; need += items[j].before + items[j].adv; }
    if (!top && y + need > PH - B) { pages.push({ strokes: [] }); y = T; bef = 0; top = true; }
    y += bef;
    const base = paper.pitch ? y + it.adv : y + it.adv * 0.74;
    if (top) walk = r.gauss(0, 1.5) * amp;
    walk = Math.max(-4.5 * amp, Math.min(4.5 * amp, 0.8 * walk + r.gauss(0, 1.25) * amp));
    let dx = walk + r.gauss(0, 0.9) * amp + ((y - T) / (PH - T)) * 2.5 * amp;
    if (it.head) dx += r.gauss(1, 2.2) * amp;
    // smooth per-line deformation (continuous, so joined strokes stay joined)
    const wav = smoothNoise(r, 260, 3), slantN = smoothNoise(r, 520, 2);
    const drift = r.gauss(0, 0.0012 * nat + 0.0004);
    const ampY = (0.35 + 1.1 * nat) * size, ampS = 0.035 * nat;
    for (const [pts, role] of it.strokes) {
      const o = new Array(pts.length);
      for (let k = 0; k < pts.length; k += 2) {
        const x = pts[k], yy = pts[k + 1];
        const X = L + dx + x - yy * ampS * slantN(x);
        o[k] = X;
        o[k + 1] = base + yy + ampY * wav(x) + x * drift;
      }
      pages[pages.length - 1].strokes.push({ pts: o, role });
    }
    y += it.adv; top = false;
  }
  return { pages, paper: opts.paper || 'blank', size: [PW, PH] };
}
