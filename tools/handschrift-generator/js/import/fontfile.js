// Schriftdatei-Import: TTF/OTF/WOFF/WOFF2 (z. B. eine Handschrift-Schrift aus Calligraphr) -> Hand.
//   importFontFile(arrayBuffer, opts?) -> Hand
// Jedes Zeichen wird per fillText auf ein Canvas gerendert, dann skelettiert (skeleton.js).
// Grundlinie und x-Hoehe kommen aus measureText der Referenzbuchstaben (x, z, v, w, u).

import { templateLayout } from './template.js';
import { extractStrokes, strokesToGlyph } from './skeleton.js';

const FS = 160;                 // Render-Schriftgroesse in px
const REF_CHARS = ['x', 'z', 'v', 'w', 'u'];

export class FontImportError extends Error {}

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

function allChars() {
  const set = new Set();
  for (const p of templateLayout().pages) for (const c of p.cells) set.add(c.char);
  return [...set];
}

function median(a) { const b = a.slice().sort((x, y) => x - y); return b[b.length >> 1]; }

export async function importFontFile(arrayBuffer, opts = {}) {
  if (!(arrayBuffer instanceof ArrayBuffer) && !ArrayBuffer.isView(arrayBuffer)) {
    throw new FontImportError('Keine gueltige Schriftdatei uebergeben.');
  }
  const FontFaceCtor = typeof FontFace !== 'undefined' ? FontFace : null;
  if (!FontFaceCtor) throw new FontImportError('Dieser Browser kann Schriftdateien nicht laden (FontFace fehlt).');
  const family = 'nmimp' + Math.random().toString(36).slice(2, 10);
  const face = new FontFaceCtor(family, arrayBuffer instanceof ArrayBuffer ? arrayBuffer.slice(0) : arrayBuffer);
  try { await face.load(); } catch (e) {
    throw new FontImportError('Die Schriftdatei konnte nicht gelesen werden. Unterstuetzt: TTF, OTF, WOFF, WOFF2.');
  }
  const fontSet = (typeof document !== 'undefined' && document.fonts) ? document.fonts : (self.fonts || null);
  if (fontSet) fontSet.add(face);
  try {
    return await render(family, opts);
  } finally {
    if (fontSet) fontSet.delete(face);
  }
}

async function render(family, opts) {
  const PAD = Math.round(FS * 0.5), CH = Math.round(FS * 2.3), BASE = Math.round(FS * 1.45);
  const canvas = makeCanvas(Math.round(FS * 2.2), CH);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const stackOwn = `${FS}px "${family}", serif`;
  const stackSerif = stackOwn;
  const stackMono = `${FS}px "${family}", monospace`;
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = '#000';

  // x-Hoehe aus Referenzbuchstaben
  ctx.font = stackOwn;
  const asc = [];
  for (const c of REF_CHARS) { const m = ctx.measureText(c); if (m.actualBoundingBoxAscent > 0) asc.push(m.actualBoundingBoxAscent); }
  let xh = asc.length ? median(asc) : 0;
  if (!(xh > FS * 0.15)) xh = FS * 0.5;         // Notfall: Schrift ohne brauchbares 'x'

  const draw = (stack, ch) => {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.font = stack;
    ctx.fillText(ch, PAD, BASE);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
  };

  const hand = {
    format: 'nm-handschrift', version: 1, name: opts.name || 'Importierte Schrift', source: 'font',
    style: opts.style || 'print', glyphs: {},
  };
  const k = 100 / xh;
  for (const ch of allChars()) {
    // Zeichen im Font vorhanden? Fehlt es, zeichnet der Browser eine Ersatzschrift: mit "serif" und "monospace"
    // als Ersatz ergeben sich dann verschiedene Breiten. Gleiche Breite = Zeichen stammt aus der Schrift.
    ctx.font = stackSerif;
    const wSerif = ctx.measureText(ch).width;
    ctx.font = stackMono;
    const wMono = ctx.measureText(ch).width;
    if (Math.abs(wSerif - wMono) > 0.5) continue;
    const advPx = wSerif;
    if (advPx + 2 * PAD > canvas.width) continue;      // unplausibel breit
    const a = draw(stackOwn, ch);
    // Bounding Box der Tinte
    const W = a.width, H = a.height, d = a.data;
    let x0 = W, x1 = -1, y0 = H, y1 = -1;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (d[(y * W + x) * 4 + 3] > 127) {
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    if (x1 < 0) continue;
    x0 = Math.max(0, x0 - 3); y0 = Math.max(0, y0 - 3); x1 = Math.min(W - 1, x1 + 3); y1 = Math.min(H - 1, y1 + 3);
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const mask = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mask[y * w + x] = d[((y + y0) * W + (x + x0)) * 4 + 3] > 127 ? 1 : 0;
    const res = extractStrokes(mask, w, h, { xhPx: xh, speck: 6, epsilon: Math.max(0.8, 0.012 * xh), spurK: 0.25, spurC: 1, spurMin: 2.5, contractK: 1.6 });
    if (!res.strokes.length) continue;
    // Grundlinie / Ursprung in kontinuierlichen Pixeln relativ zum Ausschnitt
    const g = strokesToGlyph(res.strokes, BASE - y0, xh, {
      keepOrigin: true, originX: PAD - x0, adv: Math.round(advPx * k * 10) / 10,
    });
    if (g) hand.glyphs[ch] = [g];
  }
  if (!Object.keys(hand.glyphs).length) {
    throw new FontImportError('In dieser Schrift wurden keine nutzbaren Zeichen gefunden.');
  }
  return hand;
}
