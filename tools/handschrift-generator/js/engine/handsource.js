// Glyph source for a personal handwriting ("Hand" format, see SPEC.md section 2).
// Units: x-height = 100, baseline y = 0, y down.

import { bbox, mapStrokes, translate, strokeLength, reverse, chaikin, cubic, simplify } from './geom.js';
import { hashString } from './random.js';

const LOWER = 'abcdefghijklmnopqrstuvwxyzäöüß';
const isLower = (c) => LOWER.includes(c);
const isLetter = (c) => /\p{L}/u.test(c);
const ALIASES = { '„': '"', '“': '"', '”': '"', '‚': "'", '‘': "'", '’': "'", '—': '–', '−': '-', '«': '"', '»': '"' };
const UMLAUT = { 'ä': 'a', 'ö': 'o', 'ü': 'u', 'Ä': 'A', 'Ö': 'O', 'Ü': 'U' };

export class HandSource {
  constructor(hand, { fallback = null } = {}) {
    this.hand = hand;
    this.kind = 'hand';
    this.style = hand.style || 'print';
    this.fallback = fallback;
    this.xh = 100;
    this.glyphs = {};
    for (const [ch, vars] of Object.entries(hand.glyphs || {})) {
      const ok = (vars || []).filter((v) => v && Array.isArray(v.strokes) && v.strokes.some((s) => s.length >= 2));
      if (ok.length) this.glyphs[ch] = ok;
    }
    // word space scales with the writer's letter width (wide hands need wider gaps)
    const ws = [];
    for (const c of 'acemnorsuvxz') for (const v of this.glyphs[c] || []) ws.push(bbox(v.strokes).w);
    ws.sort((a, b) => a - b);
    const med = ws.length ? ws[Math.floor(ws.length / 2)] : 70;
    this.space = Math.max(55, Math.min(120, med * 0.85));
  }

  has(ch) { return !!this.glyphs[ch]; }

  // Returns strokes for one character (variant, normalized so the ink starts at x=0) or null.
  raw(ch, r, last) {
    let vars = this.glyphs[ch];
    if (!vars && ALIASES[ch]) vars = this.glyphs[ALIASES[ch]];
    if (!vars && UMLAUT[ch] && this.glyphs[UMLAUT[ch]]) return this._umlaut(ch, r, last);
    if (!vars && ch === 'ß' && this.glyphs.s) return null; // handled as "ss" by caller
    if (!vars && ch.toLowerCase() !== ch && this.glyphs[ch.toLowerCase()]) vars = this.glyphs[ch.toLowerCase()];
    if (!vars) return null;
    let i = Math.floor(r.next() * vars.length);
    if (vars.length > 1 && last[ch] === i) i = (i + 1) % vars.length;
    last[ch] = i;
    const v = vars[i];
    const b = bbox(v.strokes);
    return { strokes: translate(v.strokes, -b.x0, 0), w: b.w, adv: v.adv };
  }

  _umlaut(ch, r, last) {
    const base = this.raw(UMLAUT[ch], r, last);
    if (!base) return null;
    const b = bbox(base.strokes);
    const top = Math.min(b.y0, -100) - 28;
    const cx = b.w / 2;
    const dot = (x) => [x, top, x + 2.5, top + 1.5];
    return { strokes: [...base.strokes, dot(cx - b.w * 0.2), dot(cx + b.w * 0.2)], w: b.w, adv: base.adv };
  }

  // Lays out one word. ctx: {r, nat (0..1), mode: 'print'|'mixed'|'cursive', last}
  word(text, ctx) {
    const { r, nat = 0.4, last = {} } = ctx;
    const mode = ctx.mode || this.style;
    const chars = [...text.replace(/ß/g, this.has('ß') || this.fallback ? 'ß' : 'ss')];
    const placed = [];
    let x = 0;
    for (let k = 0; k < chars.length; k++) {
      const ch = chars[k];
      let g = this.raw(ch, r, last);
      let scale = 1;
      if (!g && this.fallback) { g = this.fallback.glyphRaw?.(ch); scale = 1; }
      if (!g) { x += 45; continue; }
      let strokes = this._jitter(g.strokes, r, nat);
      if (scale !== 1) strokes = mapStrokes(strokes, (a, b) => [a * scale, b * scale]);
      const b = bbox(strokes);
      const punct = /[.,:;!?)]/.test(ch);
      const prev = placed[placed.length - 1];
      let gap = (prev ? 15 : 0) + (punct ? -3 : 0) + (prev && /[A-ZÄÖÜ]/.test(prev.ch) ? 4 : 0);
      if (prev && ch === 'l' && /[oö]/.test(prev.ch)) gap += 8;
      const dx = x + (prev ? gap : 0) - b.x0;
      strokes = translate(strokes, dx, 0);
      const item = { ch, strokes, x0: b.x0 + dx, x1: b.x1 + dx };
      placed.push(item);
      x = item.x1 + r.gauss(0, 1.5 * nat);
    }
    if (mode === 'cursive' || mode === 'mixed') this._connect(placed, mode, r);
    const strokes = placed.flatMap((p) => p.strokes);
    const end = placed.length ? Math.max(...placed.map((p) => p.x1)) : x;
    return { strokes, adv: Math.max(end, 0) };
  }

  _jitter(strokes, r, nat) {
    const b = bbox(strokes);
    const cx = (b.x0 + b.x1) / 2;
    const sx = r.gauss(1, 0.03 * nat), sy = r.gauss(1, 0.04 * nat);
    const sh = r.gauss(0, 0.035 * nat), th = r.gauss(0, 0.02 * nat), hop = r.gauss(0, 2.5 * nat);
    const c = Math.cos(th), s = Math.sin(th);
    return mapStrokes(strokes, (x, y) => {
      const u = (x - cx) * sx - y * sh, v = y * sy;
      return [cx + c * u - s * v, s * u + c * v + hop];
    });
  }

  // Cursive joins: a smooth connector from the exit of a letter to the nearest ink on the
  // left side of the next letter (like a hand-written join stroke), appended to the exit stroke.
  _connect(placed, mode, r) {
    for (let k = 0; k + 1 < placed.length; k++) {
      const A = placed[k], B = placed[k + 1];
      if (!isLetter(A.ch) || !isLetter(B.ch) || !isLower(B.ch)) continue;
      if (!isLower(A.ch) && mode !== 'cursive') continue;
      const ex = exitOf(A.strokes, /[ovwbr]/.test(A.ch));
      if (!ex) continue;
      const E = ex.pt;
      if (mode === 'mixed' && (E[1] < -60 || hashString(A.ch + B.ch) % 10 < 4)) continue;
      // room for the join: entry ink should start ~12 units right of the exit, never move left
      const shift = Math.min(Math.max(E[0] + 12 - B.x0, 0), 26);
      if (shift > 0.5) for (let j = k + 1; j < placed.length; j++) {
        placed[j].strokes = translate(placed[j].strokes, shift, 0);
        placed[j].x0 += shift; placed[j].x1 += shift;
      }
      const T = joinTarget(B.strokes, E);
      if (!T) continue;
      const dx = Math.max(6, T[0] - E[0]), dy = T[1] - E[1];
      const tE = norm(ex.dir, [1, -0.3]);
      const out = [Math.max(tE[0], 0.35), tE[1]];
      const c1 = [E[0] + out[0] * dx * 0.45, E[1] + out[1] * dx * 0.45 + Math.min(dy, 0) * 0.15];
      const c2 = [T[0] - dx * 0.4, T[1] + (dy < -20 ? Math.min(25, -dy * 0.35) : 0)];
      const bridge = cubic(E, c1, c2, T, 8);
      const aS = A.strokes[ex.idx];
      const base = ex.atStart ? reverse(aS) : aS;
      A.strokes = A.strokes.map((s, i) => (i === ex.idx ? base.concat(bridge) : s));
    }
  }

  // Raw glyph for use as fallback by other sources (bullet markers etc.)
  glyphRaw(ch) {
    const r = { next: () => 0.37 };
    return this.raw(ch, r, {});
  }
}

function norm(v, dflt) {
  if (!v) return dflt;
  const L = Math.hypot(v[0], v[1]);
  if (L < 1e-6) return dflt;
  let x = v[0] / L, y = v[1] / L;
  return [x, y];
}

function mainStrokes(strokes) {
  const lens = strokes.map(strokeLength);
  const maxL = Math.max(...lens, 1);
  return strokes.map((s, i) => ({ s, i, L: lens[i] })).filter((o) => o.L >= maxL * 0.3 && o.s.length >= 4);
}

function dirAt(s, atStart) {
  if (atStart) {
    const j = Math.min(s.length - 2, 6);
    return [s[0] - s[j], s[1] - s[j + 1]]; // pointing out of the stroke at its start
  }
  const n = s.length, j = Math.max(0, n - 8);
  return [s[n - 2] - s[j], s[n - 1] - s[j + 1]];
}

// Exit: right-most low endpoint of a main stroke.
function exitOf(strokes, highExit = false) {
  const b = bbox(strokes);
  let best = null;
  for (const { s, i } of mainStrokes(strokes)) {
    for (const atStart of [false, true]) {
      const x = atStart ? s[0] : s[s.length - 2], y = atStart ? s[1] : s[s.length - 1];
      if (x < b.x0 + b.w * 0.45) continue;
      if (!highExit && y < -55) continue; // crossbars (t, f) and tops are no exits
      const score = x - b.x0 + (y > -45 ? 40 : 0) + (y > 25 ? -60 : 0) + (atStart ? -8 : 0);
      if (!best || score > best.score) best = { score, idx: i, atStart, pt: [x, y], dir: dirAt(s, atStart) };
    }
  }
  return best;
}

// Entry: start of the first main stroke if it is on the left, else the left-most endpoint.
function entryOf(strokes) {
  const b = bbox(strokes);
  const mains = mainStrokes(strokes);
  if (!mains.length) return null;
  const first = mains[0];
  if (first.s[0] <= b.x0 + b.w * 0.55) {
    const s = first.s;
    return { idx: first.i, atEnd: false, pt: [s[0], s[1]], dir: [-(s[0] - s[Math.min(6, s.length - 2)]), -(s[1] - s[Math.min(7, s.length - 1)])] };
  }
  let best = null;
  for (const { s, i } of mains) for (const atEnd of [false, true]) {
    const x = atEnd ? s[s.length - 2] : s[0], y = atEnd ? s[s.length - 1] : s[1];
    if (!best || x < best.pt[0]) {
      const d = atEnd ? dirAt(s, false) : dirAt(s, true);
      best = { idx: i, atEnd, pt: [x, y], dir: [-d[0], -d[1]] };
    }
  }
  return best;
}

// Nearest ink point on the left part of the next glyph, aiming at half x-height
// (or at the exit height when the previous letter exits high, as after o, v, w).
function joinTarget(strokes, E) {
  const b = bbox(strokes);
  const ty = E[1] < -55 ? Math.max(E[1], -100) : -55;
  let best = null, bestC = Infinity;
  for (const { s } of mainStrokes(strokes)) {
    for (let i = 0; i < s.length; i += 2) {
      const x = s[i], y = s[i + 1];
      if (x > b.x0 + b.w * 0.45 || y < (E[1] < -55 ? -110 : -85) || y > 5) continue;
      const c = (x - b.x0) * 1.2 + Math.abs(y - ty) * 0.6;
      if (c < bestC) { bestC = c; best = [x, y]; }
    }
  }
  return best;
}

// ---------- Verschönern ----------
// strength 0..1: smoothing, size/baseline normalization, slant evening, outlier variant removal.
export function beautify(hand, strength = 0.7) {
  if (strength <= 0) return hand;
  const out = { ...hand, glyphs: {} };
  const slants = [];
  for (const c of 'lhkbdtfL') for (const v of hand.glyphs[c] || []) { const a = stemSlant(v.strokes); if (a !== null) slants.push(a); }
  const slant = slants.length ? median(slants) : 0;
  const targetSlant = slant * (1 - 0.6 * strength);
  for (const [ch, vars] of Object.entries(hand.glyphs)) {
    let vs = vars;
    if (vs.length >= 3 && strength > 0.3) vs = dropOutliers(vs);
    out.glyphs[ch] = vs.map((v) => {
      let strokes = v.strokes.map((s) => (s.length >= 8 ? chaikin(simplify(s, 0.6 * strength), Math.round(1 + strength)) : s));
      const b = bbox(strokes);
      // slant correction: shear around baseline
      const k = (targetSlant - slant) * strength;
      if (Math.abs(k) > 1e-4) strokes = mapStrokes(strokes, (x, y) => [x - y * k, y]);
      if (isLower(ch) && !/[bdfhklt]/.test(ch) && !/[gjpqyß]/.test(ch) && b.h > 20) {
        // x-height letters: blend toward "bottom on the baseline, 100 high"
        const a = 0.6 * strength, f = 100 / Math.max(b.h, 1);
        strokes = mapStrokes(strokes, (x, y) => {
          const nx = b.x0 + (x - b.x0) * f, ny = (y - b.y1) * f;
          return [x + a * (nx - x), y + a * (ny - y)];
        });
      }
      const nb = bbox(strokes);
      return { ...v, strokes, adv: (v.adv || b.w) * (nb.w / Math.max(b.w, 1)) };
    });
  }
  out.name = hand.name;
  out.beautified = strength;
  return out;
}

function stemSlant(strokes) {
  // slant of the longest stroke as dx/dy (positive = leaning right)
  let best = null, bestL = 0;
  for (const s of strokes) {
    const b = bbox([s]);
    if (b.h > bestL) { bestL = b.h; best = s; }
  }
  if (!best || bestL < 60) return null;
  let top = 0, bot = 0;
  for (let i = 0; i < best.length; i += 2) {
    if (best[i + 1] < best[top + 1]) top = i;
    if (best[i + 1] > best[bot + 1]) bot = i;
  }
  const dy = best[bot + 1] - best[top + 1];
  if (dy < 40) return null;
  return (best[top] - best[bot]) / dy;
}

function median(a) { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; }

function resample(strokes, n = 32) {
  const pts = [];
  for (const s of strokes) for (let i = 0; i < s.length; i += 2) pts.push([s[i], s[i + 1]]);
  if (pts.length < 2) return Array(n).fill([0, 0]);
  const d = [0];
  for (let i = 1; i < pts.length; i++) d.push(d[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const L = d[d.length - 1] || 1, out = [];
  let j = 0;
  for (let i = 0; i < n; i++) {
    const t = (L * i) / (n - 1);
    while (j < d.length - 2 && d[j + 1] < t) j++;
    const u = (t - d[j]) / ((d[j + 1] - d[j]) || 1);
    out.push([pts[j][0] + (pts[j + 1][0] - pts[j][0]) * u, pts[j][1] + (pts[j + 1][1] - pts[j][1]) * u]);
  }
  const cx = out.reduce((s, p) => s + p[0], 0) / n, cy = out.reduce((s, p) => s + p[1], 0) / n;
  return out.map((p) => [p[0] - cx, p[1] - cy]);
}

function dropOutliers(vars) {
  const R = vars.map((v) => resample(v.strokes));
  const dist = R.map((a, i) => R.reduce((s, b, j) => (i === j ? s : s + a.reduce((t, p, k) => t + Math.hypot(p[0] - b[k][0], p[1] - b[k][1]), 0)), 0));
  const med = median(dist);
  const keep = vars.filter((_, i) => dist[i] <= med * 1.35);
  return keep.length ? keep : vars;
}
