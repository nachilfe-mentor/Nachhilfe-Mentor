// Foto-/Scan-Import: Vorlage (template.js) fotografiert -> Hand.
//   importPhoto(fileOrBlob, opts?) -> { hand, report }
//   importPhotos([files], opts?)   -> { hand, report }  (mehrere Seiten, zusammengefuehrt)
//
// Ablauf: laden (EXIF) -> auf ~2000 px verkleinern -> Eckmarker finden -> Homographie -> kanonische
// Seite entzerren -> Seitencode lesen -> Licht normalisieren -> Zellen ausschneiden -> Hilfslinien
// (hellgrau) per Schwelle entfernen -> Skelett -> Hand-Koordinaten.

import { templateLayout } from './template.js';
import {
  normalizeIllumination, blockBackground, otsuFromHistogram, labelComponents, extractStrokes, strokesToGlyph,
} from './skeleton.js';

const MAX_SIDE = 2000;
const CANON_MAX = 7.5;   // maximale px/mm der entzerrten Seite
const CELL_INSET_MM = 1.0;
const INK_MIN = 100, INK_MAX = 150, INK_DEFAULT = 128;   // Tinten-Schwelle auf normalisiertem Bild (0..255)

export class ImportError extends Error {}

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

// ------------------------------------------------------------------ Bild laden

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

async function decodeBlob(blob) {
  if (typeof createImageBitmap === 'function') {
    try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch (e) { /* weiter */ }
    try { return await createImageBitmap(blob); } catch (e) { /* weiter */ }
  }
  if (typeof Image === 'undefined') throw new ImportError('Das Bild konnte nicht gelesen werden.');
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } catch (e) {
    throw new ImportError('Das Bild konnte nicht gelesen werden. Bitte als JPG oder PNG speichern.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Liefert {gray:Uint8Array, w, h, origW, origH}. Quelle: Blob/File, ImageBitmap, Canvas, ImageData. */
export async function loadGray(src, maxSide = MAX_SIDE) {
  let drawable = src, ow, oh, imageData = null;
  if (typeof Blob !== 'undefined' && src instanceof Blob) {
    if (src.type === 'application/pdf') {
      throw new ImportError('PDF-Dateien kann dieser Import nicht direkt lesen. Bitte die Seite als Bild (JPG/PNG) scannen oder exportieren.');
    }
    drawable = await decodeBlob(src);
  }
  if (typeof ImageData !== 'undefined' && src instanceof ImageData) { imageData = src; ow = src.width; oh = src.height; }
  else { ow = drawable.naturalWidth || drawable.videoWidth || drawable.width; oh = drawable.naturalHeight || drawable.videoHeight || drawable.height; }
  if (!ow || !oh) throw new ImportError('Das Bild ist leer oder konnte nicht gelesen werden.');
  const scale = Math.min(1, maxSide / Math.max(ow, oh));
  const w = Math.max(1, Math.round(ow * scale)), h = Math.max(1, Math.round(oh * scale));
  const cv = makeCanvas(w, h);
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  if (imageData) {
    const tmp = makeCanvas(ow, oh);
    tmp.getContext('2d').putImageData(imageData, 0, 0);
    ctx.drawImage(tmp, 0, 0, w, h);
  } else {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(drawable, 0, 0, w, h);
  }
  if (drawable && typeof drawable.close === 'function' && drawable !== src) drawable.close();
  const toGray = (c, cw, ch) => {
    const rgba = c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, cw, ch).data;
    const g = new Uint8Array(cw * ch);
    if (LITTLE_ENDIAN) {
      const u32 = new Uint32Array(rgba.buffer, rgba.byteOffset, g.length);
      for (let i = 0; i < g.length; i++) { const v = u32[i]; g[i] = ((v & 255) * 77 + ((v >> 8) & 255) * 150 + ((v >> 16) & 255) * 29) >> 8; }
    } else {
      for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
    }
    return g;
  };
  const gray = toGray(cv, w, h);
  // verkleinerte Fassung (~700 px) fuer die Markersuche: das Skalieren erledigt der Browser nativ
  const cache = new Map();
  // verkleinerte Fassung fuer die Markersuche: das Skalieren erledigt der Browser nativ
  const getSmall = (target) => {
    const f = Math.max(1, Math.round(Math.max(w, h) / target));
    if (cache.has(f)) return cache.get(f);
    let small = { gray, w, h, f: 1, fx: 1, fy: 1 };
    if (f > 1) {
      const sw = Math.floor(w / f), sh = Math.floor(h / f);
      const sc = makeCanvas(sw, sh);
      const sctx = sc.getContext('2d', { willReadFrequently: true });
      sctx.imageSmoothingEnabled = true; sctx.imageSmoothingQuality = 'high';
      sctx.drawImage(cv, 0, 0, sw, sh);
      small = { gray: toGray(sc, sw, sh), w: sw, h: sh, f, fx: w / sw, fy: h / sh };
    }
    cache.set(f, small);
    return small;
  };
  return { gray, w, h, origW: ow, origH: oh, getSmall };
}

// ------------------------------------------------------------------ Geometrie

/** Homographie, die 4 Punkte src -> dst abbildet. Rueckgabe: [h0..h7] (h8 = 1) oder null. */
export function solveHomography(src, dst) {
  const A = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u]);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y, v]);
  }
  for (let c = 0; c < 8; c++) {
    let p = c;
    for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (Math.abs(A[p][c]) < 1e-12) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (f === 0) continue;
      for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
    }
  }
  return A.map((row, i) => row[8] / row[i]);
}

function applyH(H, x, y) {
  const w = H[6] * x + H[7] * y + 1;
  return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w];
}

function sampleBilinear(img, w, h, x, y) {
  if (x < 0) x = 0; else if (x > w - 1.001) x = w - 1.001;
  if (y < 0) y = 0; else if (y > h - 1.001) y = h - 1.001;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0;
  const i = y0 * w + x0;
  return (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + w] * (1 - fx) + img[i + w + 1] * fx) * fy;
}

// ------------------------------------------------------------------ Marker

/** Sub-Pixel-Mittelpunkt eines schwarzen Quadrats in Vollaufloesung (Dunkelheits-Schwerpunkt im Fenster). */
function refineMarker(gray, w, h, cx, cy, size) {
  const R = Math.max(4, Math.ceil(size * 0.85));
  for (let it = 0; it < 2; it++) {
    const x0 = Math.max(0, Math.floor(cx - R)), x1 = Math.min(w - 1, Math.ceil(cx + R));
    const y0 = Math.max(0, Math.floor(cy - R)), y1 = Math.min(h - 1, Math.ceil(cy + R));
    const hist = new Uint32Array(256);
    let n = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) { hist[gray[y * w + x]]++; n++; }
    const pct = (q) => { let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= q * n) return v; } return 255; };
    const black = pct(0.04), paper = pct(0.9);
    if (paper - black < 40) return [cx, cy];
    let sx = 0, sy = 0, sw = 0;
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
      if ((x - cx) * (x - cx) + (y - cy) * (y - cy) > R * R) continue;
      let wgt = (paper - gray[y * w + x]) / (paper - black);
      if (wgt <= 0) continue; if (wgt > 1) wgt = 1;
      sx += x * wgt; sy += y * wgt; sw += wgt;
    }
    if (sw < 4) return [cx, cy];
    cx = sx / sw; cy = sy / sw;
  }
  return [cx, cy];
}

/**
 * Sucht die vier Eck-Marker. Rueckgabe: {pts:[[x,y]x4 im Uhrzeigersinn (Bildraum)], norm} oder null.
 * norm: beleuchtungs-normalisiertes Graubild (Papier = 255).
 */
export function findMarkers(grayFull, wFull, hFull, layout, small) {
  // Erkennung auf reduzierter Aufloesung (Faktor f ~ 3 bei 2000 px), danach Verfeinerung in Vollaufloesung
  const sm = small || { gray: grayFull, w: wFull, h: hFull, f: 1, fx: 1, fy: 1 };
  const gray = sm.gray, w = sm.w, h = sm.h, f = sm.f, fx = sm.fx, fy = sm.fy;
  const L = Math.max(w, h);
  const block = Math.max(16, Math.round(L / 22));
  const norm = normalizeIllumination(gray, w, h, block);
  const mask = new Uint8Array(w * h);
  for (let i = 0; i < mask.length; i++) mask[i] = norm[i] < 100 ? 1 : 0;
  const cc = labelComponents(mask, w, h);
  const minSide = 0.007 * L, maxSide = 0.1 * L;
  const cands = [];
  for (let l = 1; l <= cc.count; l++) {
    const a = cc.area[l];
    if (a < minSide * minSide * 0.5) continue;
    const bw = cc.x1[l] - cc.x0[l] + 1, bh = cc.y1[l] - cc.y0[l] + 1;
    if (bw < minSide * 0.8 || bh < minSide * 0.8 || bw > maxSide * 1.5 || bh > maxSide * 1.5) continue;
    const asp = bw / bh;
    if (asp < 0.45 || asp > 2.2) continue;
    if (a / (bw * bh) < 0.4) continue;
    const cx = cc.sx[l] / a, cy = cc.sy[l] / a;
    const sxx = cc.sxx[l] / a - cx * cx, syy = cc.syy[l] / a - cy * cy, sxy = cc.sxy[l] / a - cx * cy;
    const tr = sxx + syy, det = sxx * syy - sxy * sxy;
    const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
    const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
    if (l2 <= 0 || l2 / l1 < 0.55) continue;           // quadratisch/kompakt
    const rectArea = 12 * Math.sqrt(l1 * l2);
    if (a / rectArea < 0.8 || a / rectArea > 1.25) continue;   // gefuellt (keine Buchstaben)
    cands.push({ x: cx * fx + (fx - 1) / 2, y: cy * fy + (fy - 1) / 2, area: a * f * f, size: Math.sqrt(a) * f });
  }
  cands.sort((p, q) => q.area - p.area);
  const top = cands.slice(0, 10);
  const mc = layout.markers.centers;
  const R = (mc[2][1] - mc[0][1]) / (mc[1][0] - mc[0][0]);      // Hoehe/Breite der Markerfigur
  let best = null;
  const n = top.length;
  for (let a = 0; a < n; a++) for (let b = a + 1; b < n; b++) for (let c = b + 1; c < n; c++) for (let d = c + 1; d < n; d++) {
    const q = [top[a], top[b], top[c], top[d]];
    let amax = 0, amin = Infinity;
    for (let i = 0; i < 4; i++) { const ar = q[i].area; if (ar > amax) amax = ar; if (ar < amin) amin = ar; }
    if (amax / amin > 2.4) continue;
    const cx = (q[0].x + q[1].x + q[2].x + q[3].x) / 4, cy = (q[0].y + q[1].y + q[2].y + q[3].y) / 4;
    q.sort((p1, p2) => Math.atan2(p1.y - cy, p1.x - cx) - Math.atan2(p2.y - cy, p2.x - cx));
    // konvex und Winkel
    let ok = true, sign = 0;
    for (let i = 0; i < 4 && ok; i++) {
      const p0 = q[i], p1 = q[(i + 1) % 4], p2 = q[(i + 2) % 4];
      const v1x = p1.x - p0.x, v1y = p1.y - p0.y, v2x = p2.x - p1.x, v2y = p2.y - p1.y;
      const cr = v1x * v2y - v1y * v2x;
      if (sign === 0) sign = Math.sign(cr); else if (Math.sign(cr) !== sign) ok = false;
      const cosA = (v1x * v2x + v1y * v2y) / (Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y) || 1);
      if (Math.abs(cosA) > 0.6) ok = false;        // Aussenwinkel zwischen ~53 und ~127 Grad
    }
    if (!ok) continue;
    const s = [0, 1, 2, 3].map(i => Math.hypot(q[(i + 1) % 4].x - q[i].x, q[(i + 1) % 4].y - q[i].y));
    if (s[0] / s[2] > 1.8 || s[2] / s[0] > 1.8 || s[1] / s[3] > 1.8 || s[3] / s[1] > 1.8) continue;
    const sa = (s[0] + s[2]) / 2, sb = (s[1] + s[3]) / 2;
    const ratio = Math.max(sa, sb) / Math.min(sa, sb);
    if (ratio < R / 1.4 || ratio > R * 1.4) continue;
    let area = 0;
    for (let i = 0; i < 4; i++) { const j = (i + 1) % 4; area += q[i].x * q[j].y - q[j].x * q[i].y; }
    area = Math.abs(area) / 2;
    const score = area * (amin / amax) * (1 - Math.abs(Math.log(ratio / R)) * 0.5);
    if (!best || score > best.score) best = { score, pts: q.map(p => refineMarker(grayFull, wFull, hFull, p.x, p.y, p.size)), area };
  }
  if (!best) return { pts: null, norm, f, fx, fy, nw: w, nh: h, candidates: cands.length };
  return { pts: best.pts, norm, f, fx, fy, nw: w, nh: h, candidates: cands.length, area: best.area };
}

function readPageCode(norm, w, h, fx, fy, H, layout) {
  const bits = [], vals = [];
  const r = 0.55;
  for (const sq of layout.code.squares) {
    let sum = 0, n = 0;
    for (const dy of [-r, 0, r]) for (const dx of [-r, 0, r]) {
      const [xf, yf] = applyH(H, sq.x + dx, sq.y + dy);
      const x = (xf - (fx - 1) / 2) / fx, y = (yf - (fy - 1) / 2) / fy;
      if (x < 0 || y < 0 || x > w - 2 || y > h - 2) continue;
      sum += sampleBilinear(norm, w, h, x, y); n++;
    }
    const v = n ? sum / n : 255;
    vals.push(v);
    bits.push(v < 140 ? 1 : 0);
  }
  if (bits[0] !== 1 || bits[1] !== 0 || bits[2] !== 1) return null;
  if (bits.reduce((a, b) => a + b, 0) % 2 !== 0) return null;
  const page = bits[3] * 4 + bits[4] * 2 + bits[5];
  // Kontrast: hellster "gefuellter" Wert gegen dunkelsten "leeren" Wert
  let maxFilled = 0, minEmpty = 255;
  for (let i = 0; i < bits.length; i++) { if (bits[i]) maxFilled = Math.max(maxFilled, vals[i]); else minEmpty = Math.min(minEmpty, vals[i]); }
  return { page, margin: minEmpty - maxFilled };
}

function warpToCanonical(gray, w, h, H, cw, ch, s, ox, oy) {
  const out = new Uint8Array(cw * ch);
  for (let v = 0; v < ch; v++) {
    const my = oy + (v + 0.5) / s;
    for (let u = 0; u < cw; u++) {
      const mx = ox + (u + 0.5) / s;
      const d = H[6] * mx + H[7] * my + 1;
      const x = (H[0] * mx + H[1] * my + H[2]) / d, y = (H[3] * mx + H[4] * my + H[5]) / d;
      out[v * cw + u] = sampleBilinear(gray, w, h, x, y);
    }
  }
  return out;
}


// ------------------------------------------------------------------ Strichextraktion

function runJobsSync(jobs, prof) {
  const out = new Map();
  for (const j of jobs) {
    const r = extractStrokes(j.mask, j.w, j.h, { ...j.opts, prof });
    out.set(j.id, r);
  }
  return out;
}

// (Versuch mit Web-Workern: im Test 3-4x langsamer als der Hauptthread, da jeder Worker kalt startet. Daher bewusst nicht genutzt.)
async function runJobs(jobs, useWorkers, prof) {
  return runJobsSync(jobs, prof);
}

// ------------------------------------------------------------------ Hauptfunktion

export function emptyHand(name = 'Meine Schrift', source = 'photo') {
  return { format: 'nm-handschrift', version: 1, name, source, style: 'print', glyphs: {} };
}

function cellLabel(c) { return c.variant ? `${c.char} (2)` : c.char; }

/**
 * Importiert ein Foto/Scan einer ausgefuellten Vorlage.
 * opts: name, hand (bestehende Hand, in die diese Seite eingefuegt wird), debug (liefert Zwischenbilder)
 */
export async function importPhoto(fileOrBlob, opts = {}) {
  const t0 = (typeof performance !== 'undefined' ? performance : Date).now();
  const now = () => (typeof performance !== 'undefined' ? performance : Date).now();
  const layout = templateLayout();
  const report = {
    markersFound: false, page: null, rotation: null, cellsTotal: 0, cellsFound: 0, percent: 0,
    found: [], missing: [], warnings: [], ms: {},
  };
  const hand = opts.hand ? opts.hand : emptyHand(opts.name || 'Meine Schrift', 'photo');
  if (opts.name && opts.hand) hand.name = opts.name;

  const img = await loadGray(fileOrBlob, opts.maxSide || MAX_SIDE);
  const { gray, w, h } = img;
  report.image = { w, h, origW: img.origW, origH: img.origH };
  report.ms.load = now() - t0;

  const tM = now();
  // erst grob (~520 px, schnell), bei Misserfolg feiner (~1000 px)
  let mk = findMarkers(gray, w, h, layout, img.getSmall(520));
  if (!mk.pts) mk = findMarkers(gray, w, h, layout, img.getSmall(1000));
  report.ms.markers = now() - tM;
  if (!mk.pts) {
    report.warnings.push('Die vier schwarzen Eckmarken wurden nicht gefunden. Bitte die ganze Seite flach, gut beleuchtet und komplett im Bild fotografieren (alle vier Ecken sichtbar).');
    return { hand, report };
  }
  report.markersFound = true;

  // Orientierung und Seite ueber den Seitencode bestimmen
  const mc = layout.markers.centers;
  let chosen = null;
  for (let r = 0; r < 4; r++) {
    const dst = [0, 1, 2, 3].map(i => mk.pts[(i + r) % 4]);
    const H = solveHomography(mc, dst);
    if (!H) continue;
    const code = readPageCode(mk.norm, mk.nw, mk.nh, mk.fx, mk.fy, H, layout);
    if (code && code.page < layout.pages.length && (!chosen || code.margin > chosen.margin)) chosen = { r, H, page: code.page, margin: code.margin };
  }
  if (!chosen) {
    report.warnings.push('Die Seitenkennung (kleine Quadrate oben rechts) ist nicht lesbar. Bitte so fotografieren, dass die ganze Seite scharf und ohne Spiegelung zu sehen ist.');
    return { hand, report };
  }
  report.page = chosen.page + 1;
  report.rotation = chosen.r * 90;
  const page = layout.pages[chosen.page];
  report.cellsTotal = page.cells.length;

  // Entzerren
  const tW = now();
  const [p0, p1, p3] = [mk.pts[chosen.r % 4], mk.pts[(chosen.r + 1) % 4], mk.pts[(chosen.r + 3) % 4]];
  const pxPerMmX = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) / (mc[1][0] - mc[0][0]);
  const pxPerMmY = Math.hypot(p3[0] - p0[0], p3[1] - p0[1]) / (mc[3][1] - mc[0][1]);
  const srcScale = (pxPerMmX + pxPerMmY) / 2;
  const s = Math.max(4.5, Math.min(CANON_MAX, srcScale));
  // Nur den Rasterbereich entzerren (+3 mm Rand): spart ~30 % Rechenzeit
  const gr = layout.grid;
  const ox = gr.x - 3, oy = gr.y - 3;
  const cw = Math.ceil((gr.cols * gr.cellW + 6) * s), ch = Math.ceil((gr.rows * gr.cellH + 6) * s);
  const canon = warpToCanonical(gray, w, h, chosen.H, cw, ch, s, ox, oy);
  const nblock = Math.round(6.5 * s);
  const bgGrid = blockBackground(canon, cw, ch, nblock);
  // 255 / Papierhelligkeit je Block: ink <=> gray * scale < tInk
  const blockScale = new Float32Array(bgGrid.bw * bgGrid.bh);
  for (let i = 0; i < blockScale.length; i++) blockScale[i] = 255 / Math.max(8, bgGrid.grid[i]);
  report.ms.warp = now() - tW;
  report.scale = { srcPxPerMm: srcScale, canonPxPerMm: s };
  if (srcScale < 3.2) report.warnings.push('Die Aufloesung ist niedrig (' + srcScale.toFixed(1) + ' px/mm). Naeher heran oder mit hoeherer Aufloesung fotografieren fuer bessere Linien.');

  // Tintenschwelle aus den Zelleninnenflaechen: Otsu zwischen Tinte und Mitteltoenen (Hilfslinien liegen darueber)
  const tC = now();
  const hist = new Uint32Array(256);
  const inset = CELL_INSET_MM;
  const rectPx = (c) => ({
    x0: Math.round((c.x + inset - ox) * s), x1: Math.round((c.x + c.w - inset - ox) * s),
    y0: Math.round((c.y + inset - oy) * s), y1: Math.round((c.y + c.h - inset - oy) * s),
  });
  for (const c of page.cells) {
    const r = rectPx(c);
    for (let y = r.y0; y < r.y1; y += 3) {
      const row = y * cw, brow = ((y / nblock) | 0) * bgGrid.bw;
      for (let x = r.x0; x < r.x1; x += 3) {
        const v = canon[row + x] * blockScale[brow + ((x / nblock) | 0)];
        hist[v > 255 ? 255 : v | 0]++;
      }
    }
  }
  let dark = 0;
  for (let i = 0; i < 180; i++) dark += hist[i];
  let tInk = INK_DEFAULT;
  if (dark > 150) tInk = Math.max(INK_MIN, Math.min(INK_MAX, otsuFromHistogram(hist, 0, 180)));
  report.inkThreshold = tInk;

  // Zellen verarbeiten: Phase 1 Masken schneiden, Phase 2 Striche, Phase 3 Glyphen
  const xhPx = (page.cells[0].baselineY - page.cells[0].xHeightY) * s;
  const speck = Math.max(5, Math.round(0.14 * s * s));
  const byChar = new Map();
  const prof = {};
  const jobs = [];
  for (const c of page.cells) {
    const r = rectPx(c);
    const cwid = r.x1 - r.x0, chei = r.y1 - r.y0;
    // Maske + Bounding Box in einem Durchlauf; Tinte <=> gray * (255/Papier) < tInk
    const mask = new Uint8Array(cwid * chei);
    let ink = 0, bx0 = cwid, bx1 = -1, by0 = chei, by1 = -1;
    const thrCol = new Float32Array(cwid);
    for (let y = 0; y < chei; y++) {
      const gy = r.y0 + y, brow = ((gy / nblock) | 0) * bgGrid.bw, srow = gy * cw + r.x0, drow = y * cwid;
      for (let x = 0; x < cwid; x++) thrCol[x] = tInk / blockScale[brow + (((r.x0 + x) / nblock) | 0)];
      for (let x = 0; x < cwid; x++) {
        if (canon[srow + x] < thrCol[x]) {
          mask[drow + x] = 1; ink++;
          if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y;
        }
      }
    }
    if (ink < speck) { report.missing.push(cellLabel(c)); continue; }
    if (ink > 0.35 * cwid * chei) { report.missing.push(cellLabel(c)); report.warnings.push(`Feld "${cellLabel(c)}" ist fast komplett dunkel (Schatten?) und wurde uebersprungen.`); continue; }
    bx0 = Math.max(0, bx0 - 2); by0 = Math.max(0, by0 - 2); bx1 = Math.min(cwid - 1, bx1 + 2); by1 = Math.min(chei - 1, by1 + 2);
    const sw2 = bx1 - bx0 + 1, sh2 = by1 - by0 + 1;
    const sub = new Uint8Array(sw2 * sh2);
    for (let y = 0; y < sh2; y++) { const so = (y + by0) * cwid + bx0, d = y * sw2; for (let x = 0; x < sw2; x++) sub[d + x] = mask[so + x]; }
    // gedruckte Beschriftung (Ecke oben links) ignorieren, falls sie dunkel genug wurde (Zellkoordinaten -> Ausschnitt)
    const lab = [(c.x + 0.8 - ox) * s - r.x0 - bx0, (c.y + 0.8 - oy) * s - r.y0 - by0, (c.x + 10.5 - ox) * s - r.x0 - bx0, (c.y + 4.9 - oy) * s - r.y0 - by0];
    jobs.push({ id: jobs.length, cell: c, bx0, by0, r, mask: sub, w: sw2, h: sh2,
      opts: { xhPx, speck, epsilon: Math.max(0.7, 0.014 * xhPx), ignoreRect: lab } });
  }
  report.ms.masks = now() - tC;
  const results = await runJobs(jobs, opts.workers !== false, prof);
  for (const j of jobs) {
    const c = j.cell;
    const res = results.get(j.id);
    if (!res || !res.strokes || !res.strokes.length) { report.missing.push(cellLabel(c)); continue; }
    // zurueck in Zellkoordinaten
    for (const st of res.strokes) for (let i = 0; i < st.length; i += 2) { st[i] += j.bx0; st[i + 1] += j.by0; }
    const baselinePx = (c.baselineY - oy) * s - j.r.y0;
    const g = strokesToGlyph(res.strokes, baselinePx, xhPx);
    if (!g) { report.missing.push(cellLabel(c)); continue; }
    report.cellsFound++;
    report.found.push(cellLabel(c));
    let arr = byChar.get(c.char);
    if (!arr) { arr = []; byChar.set(c.char, arr); }
    arr[c.variant] = g;
  }
  report.ms.cells = now() - tC;
  for (const k of Object.keys(prof)) report.ms['cell_' + k] = prof[k];
  for (const [ch2, arr] of byChar) hand.glyphs[ch2] = arr.filter(Boolean);
  report.percent = Math.round((1000 * report.cellsFound) / report.cellsTotal) / 10;
  if (report.cellsFound === 0) report.warnings.push('In dieser Seite wurde keine Schrift erkannt. Mit dunklem Stift in die Felder schreiben.');
  else if (report.percent < 80) report.warnings.push(`Nur ${report.percent} % der Felder enthalten Schrift. Fehlende Zeichen werden vom Generator ersetzt.`);
  report.ms.total = now() - t0;
  if (opts.debug) report.debug = { canon, cw, ch, s, tInk };
  return { hand, report };
}

/** Mehrere Fotos/Scans (z. B. Seite 1 und 2) in eine Hand zusammenfuehren. */
export async function importPhotos(files, opts = {}) {
  let hand = opts.hand || emptyHand(opts.name || 'Meine Schrift', 'photo');
  const reports = [];
  for (const f of files) {
    const res = await importPhoto(f, { ...opts, hand });
    hand = res.hand;
    reports.push(res.report);
  }
  const report = {
    markersFound: reports.every(r => r.markersFound),
    pages: reports.map(r => r.page),
    found: reports.flatMap(r => r.found), missing: reports.flatMap(r => r.missing),
    warnings: reports.flatMap(r => r.warnings), reports,
  };
  return { hand, report };
}
