// Gemeinsame Rasterisierung -> Skelett -> Striche fuer Foto- und Schriftdatei-Import.
// Reines ES-Modul, keine Browser-/Node-APIs ausser Typed Arrays.
//
// Konvention: Masken sind Uint8Array (w*h), 1 = Tinte. Koordinaten der Ergebnis-Striche liegen im
// Pixel-Indexraum (Pixelmitte = ganzzahlig); wer in "kontinuierliche" Koordinaten umrechnet, addiert 0.5.

// ------------------------------------------------------------------ Binarisierung

/** Otsu-Schwelle auf einem 256er-Histogramm im Bereich [lo, hi). Rueckgabe: Schwelle t, Klasse 0 = Werte <= t. */
export function otsuFromHistogram(hist, lo = 0, hi = hist.length) {
  let total = 0, sumAll = 0;
  for (let i = lo; i < hi; i++) { total += hist[i]; sumAll += i * hist[i]; }
  if (total === 0) return (lo + hi) >> 1;
  let wB = 0, sumB = 0, best = -1, bestT = lo;
  for (let t = lo; t < hi; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sumAll - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; bestT = t; }
  }
  return bestT;
}

/** Otsu auf einem Graubild (Uint8Array). Pixel <= Schwelle gelten als dunkel. */
export function otsu(gray) {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  return otsuFromHistogram(hist);
}

/** Globale Binarisierung: 1 wo gray <= t. */
export function threshold(gray, t) {
  const m = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) m[i] = gray[i] <= t ? 1 : 0;
  return m;
}

/**
 * Sauvola-Binarisierung (adaptiv, gut fuer ungleichmaessiges Licht). 1 = dunkel (Tinte).
 * opts: win (ungerade, Standard 25), k (0.2), R (128).
 */
export function sauvola(gray, w, h, opts = {}) {
  const win = opts.win || 25, k = opts.k == null ? 0.2 : opts.k, R = opts.R || 128;
  const r = win >> 1;
  const W1 = w + 1;
  const sum = new Float64Array(W1 * (h + 1));
  const sq = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0, rq = 0;
    for (let x = 0; x < w; x++) {
      const v = gray[y * w + x];
      rs += v; rq += v * v;
      sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + rs;
      sq[(y + 1) * W1 + x + 1] = sq[y * W1 + x + 1] + rq;
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const n = (x1 - x0) * (y1 - y0);
      const s = sum[y1 * W1 + x1] - sum[y0 * W1 + x1] - sum[y1 * W1 + x0] + sum[y0 * W1 + x0];
      const q = sq[y1 * W1 + x1] - sq[y0 * W1 + x1] - sq[y1 * W1 + x0] + sq[y0 * W1 + x0];
      const mean = s / n;
      const sd = Math.sqrt(Math.max(0, q / n - mean * mean));
      const t = mean * (1 + k * (sd / R - 1));
      out[y * w + x] = gray[y * w + x] < t ? 1 : 0;
    }
  }
  return out;
}

/**
 * Hintergrund-/Beleuchtungsschaetzung per Blockmaximum (Papier = hell, Tinte duenn).
 * Rueckgabe: Float32Array (w*h) mit der geschaetzten Papierhelligkeit je Pixel.
 */
export function blockBackground(gray, w, h, block) {
  const bw = Math.ceil(w / block), bh = Math.ceil(h / block);
  const mx = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) {
    const y0 = by * block, y1 = Math.min(h, y0 + block);
    for (let bx = 0; bx < bw; bx++) {
      const x0 = bx * block, x1 = Math.min(w, x0 + block);
      let m = 0;
      // jedes zweite Pixel in x und y genuegt (Tinte ist duenn, Papier dominiert den Block)
      for (let y = y0; y < y1; y += 2) {
        const row = y * w;
        for (let x = x0; x < x1; x += 2) { const v = gray[row + x]; if (v > m) m = v; }
      }
      mx[by * bw + bx] = m;
    }
  }
  // 3x3-Maximum (Tinte/Marker, die einen Block fuellen, verlieren Einfluss), dann zweimal 3x3-Mittel
  const dil = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    let m = 0;
    for (let dy = -1; dy <= 1; dy++) {
      const yy = by + dy; if (yy < 0 || yy >= bh) continue;
      for (let dx = -1; dx <= 1; dx++) {
        const xx = bx + dx; if (xx < 0 || xx >= bw) continue;
        const v = mx[yy * bw + xx]; if (v > m) m = v;
      }
    }
    dil[by * bw + bx] = m;
  }
  let a = dil, b = new Float32Array(bw * bh);
  for (let it = 0; it < 2; it++) {
    for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
      let s = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = by + dy; if (yy < 0 || yy >= bh) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = bx + dx; if (xx < 0 || xx >= bw) continue;
          s += a[yy * bw + xx]; n++;
        }
      }
      b[by * bw + bx] = s / n;
    }
    const t = a; a = b; b = t;
  }
  return { grid: a, bw, bh };
}

/** Wie blockBackground, aber bilinear auf Pixelaufloesung hochgerechnet (Float32Array w*h). */
export function estimateBackground(gray, w, h, block) {
  block = Math.max(4, block | 0);
  const { grid: a, bw, bh } = blockBackground(gray, w, h, block);
  // bilinear hochskalieren
  const bg = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    let fy = (y + 0.5) / block - 0.5; if (fy < 0) fy = 0; if (fy > bh - 1) fy = bh - 1;
    const y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      let fx = (x + 0.5) / block - 0.5; if (fx < 0) fx = 0; if (fx > bw - 1) fx = bw - 1;
      const x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
      const v00 = a[y0 * bw + x0], v10 = a[y0 * bw + x1], v01 = a[y1 * bw + x0], v11 = a[y1 * bw + x1];
      bg[y * w + x] = (v00 * (1 - tx) + v10 * tx) * (1 - ty) + (v01 * (1 - tx) + v11 * tx) * ty;
    }
  }
  return bg;
}

/**
 * Flachfeld-Normalisierung: Papier -> 255, Tinte dunkel, unabhaengig von Licht/Schatten. Uint8Array.
 * Der Hintergrund wird blockweise (geglaettetes Blockmaximum) geschaetzt und pro Block konstant angewandt:
 * der Beleuchtungsverlauf ist glatt, die Stufen zwischen Bloecken liegen im Prozentbereich.
 */
export function normalizeIllumination(gray, w, h, block) {
  block = Math.max(4, block | 0);
  const g = blockBackground(gray, w, h, block);
  const bw = g.bw, bh = g.bh, a = g.grid;
  const out = new Uint8Array(w * h);
  const scale = new Float32Array(bw);
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) scale[bx] = 255 / Math.max(8, a[by * bw + bx]);
    const y0 = by * block, y1 = Math.min(h, y0 + block);
    for (let y = y0; y < y1; y++) {
      const row = y * w;
      for (let bx = 0; bx < bw; bx++) {
        const x0 = bx * block, x1 = Math.min(w, x0 + block), sc = scale[bx];
        for (let x = x0; x < x1; x++) { const v = gray[row + x] * sc; out[row + x] = v > 255 ? 255 : v; }
      }
    }
  }
  return out;
}

// ------------------------------------------------------------------ Komponenten

/**
 * Zusammenhangskomponenten (8er-Nachbarschaft). Rueckgabe: {labels:Int32Array, count, area, x0,x1,y0,y1, sx,sy,sxx,syy,sxy}
 * Labels 1..count, 0 = Hintergrund. Statistiken sind pro Label (Index 1..count) abgelegt.
 */
export function labelComponents(mask, w, h) {
  const labels = new Int32Array(w * h);
  const cap = (w * h >> 1) + 2;
  const parent = new Int32Array(cap);
  let next = 1;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!mask[i]) continue;
      let l = 0;
      let a;
      if (x > 0 && (a = labels[i - 1])) l = a;
      if (y > 0) {
        if (x > 0 && (a = labels[i - w - 1])) { if (!l) l = a; else if (a !== l) { const ra = find(a), rl = find(l); if (ra !== rl) parent[ra < rl ? rl : ra] = ra < rl ? ra : rl; } }
        if ((a = labels[i - w])) { if (!l) l = a; else if (a !== l) { const ra = find(a), rl = find(l); if (ra !== rl) parent[ra < rl ? rl : ra] = ra < rl ? ra : rl; } }
        if (x < w - 1 && (a = labels[i - w + 1])) { if (!l) l = a; else if (a !== l) { const ra = find(a), rl = find(l); if (ra !== rl) parent[ra < rl ? rl : ra] = ra < rl ? ra : rl; } }
      }
      if (!l) { l = next++; parent[l] = l; }
      labels[i] = l;
    }
  }
  // Wurzeln -> fortlaufende Labels
  const remap = new Int32Array(next);
  let count = 0;
  for (let l = 1; l < next; l++) { const r = find(l); if (r === l) remap[l] = ++count; }
  for (let l = 1; l < next; l++) remap[l] = remap[find(l)];
  const n1 = count + 1;
  const area = new Int32Array(n1), x0 = new Int32Array(n1).fill(1 << 30), x1 = new Int32Array(n1).fill(-1);
  const y0 = new Int32Array(n1).fill(1 << 30), y1 = new Int32Array(n1).fill(-1);
  const sx = new Float64Array(n1), sy = new Float64Array(n1), sxx = new Float64Array(n1), syy = new Float64Array(n1), sxy = new Float64Array(n1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      const l0 = labels[i];
      if (!l0) continue;
      const l = remap[l0];
      labels[i] = l;
      area[l]++;
      if (x < x0[l]) x0[l] = x; if (x > x1[l]) x1[l] = x;
      if (y < y0[l]) y0[l] = y; if (y > y1[l]) y1[l] = y;
      sx[l] += x; sy[l] += y; sxx[l] += x * x; syy[l] += y * y; sxy[l] += x * y;
    }
  }
  return { labels, count, area, x0, x1, y0, y1, sx, sy, sxx, syy, sxy };
}

/** Entfernt Komponenten mit Flaeche < minArea (in place). Rueckgabe: Anzahl entfernter Pixel. */
export function removeSmallBlobs(mask, w, h, minArea) {
  const cc = labelComponents(mask, w, h);
  let removed = 0;
  for (let i = 0; i < mask.length; i++) {
    const l = cc.labels[i];
    if (l && cc.area[l] < minArea) { mask[i] = 0; removed++; }
  }
  return removed;
}

/** Fuellt kleine Loecher (Hintergrund-Komponenten, 4er-Nachbarschaft, nicht am Rand) bis maxArea. Rueckgabe: gefuellte Pixel. */
export function fillSmallHoles(mask, w, h, maxArea) {
  const n = w * h;
  const seen = new Uint8Array(n);
  const stack = new Int32Array(n);
  let filled = 0;
  for (let s = 0; s < n; s++) {
    if (mask[s] || seen[s]) continue;
    // Flutfuellung der Hintergrundkomponente
    let sp = 0, cnt = 0, touches = false;
    stack[sp++] = s; seen[s] = 1;
    const members = [];
    while (sp) {
      const i = stack[--sp];
      cnt++;
      if (cnt <= maxArea) members.push(i);
      const x = i % w, y = (i - x) / w;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touches = true;
      if (x > 0 && !mask[i - 1] && !seen[i - 1]) { seen[i - 1] = 1; stack[sp++] = i - 1; }
      if (x < w - 1 && !mask[i + 1] && !seen[i + 1]) { seen[i + 1] = 1; stack[sp++] = i + 1; }
      if (y > 0 && !mask[i - w] && !seen[i - w]) { seen[i - w] = 1; stack[sp++] = i - w; }
      if (y < h - 1 && !mask[i + w] && !seen[i + w]) { seen[i + w] = 1; stack[sp++] = i + w; }
    }
    if (!touches && cnt <= maxArea) {
      for (let k = 0; k < members.length; k++) mask[members[k]] = 1;
      filled += cnt;
    }
  }
  return filled;
}

// ------------------------------------------------------------------ Verduennung (Zhang-Suen)

/**
 * Zhang-Suen-Verduennung. Liefert ein NEUES, mit 1 Pixel Rand gepolstertes Bild {img, W, H}
 * (W = w+2, H = h+2). Pixel (x,y) liegt bei (y+1)*W + (x+1).
 */
export function thinPadded(mask, w, h) {
  const W = w + 2, H = h + 2;
  const img = new Uint8Array(W * H);
  let n0 = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w, orow = (y + 1) * W + 1;
    for (let x = 0; x < w; x++) if (mask[row + x]) { img[orow + x] = 1; n0++; }
  }
  // Nur Tintenpixel durchlaufen (Liste), nicht das ganze Bild: Kosten ~ Tintenmenge statt Flaeche
  let list = new Int32Array(n0), n = 0;
  for (let y = 1; y <= h; y++) { const row = y * W; for (let x = 1; x <= w; x++) if (img[row + x]) list[n++] = row + x; }
  const del = new Int32Array(Math.max(1, n0));
  let changed = true, guard = 0;
  while (changed && guard++ < 200) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      let nd = 0;
      for (let k = 0; k < n; k++) {
        const i = list[k];
        const p2 = img[i - W], p3 = img[i - W + 1], p4 = img[i + 1], p5 = img[i + W + 1];
        const p6 = img[i + W], p7 = img[i + W - 1], p8 = img[i - 1], p9 = img[i - W - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const A = (!p2 && p3 ? 1 : 0) + (!p3 && p4 ? 1 : 0) + (!p4 && p5 ? 1 : 0) + (!p5 && p6 ? 1 : 0)
          + (!p6 && p7 ? 1 : 0) + (!p7 && p8 ? 1 : 0) + (!p8 && p9 ? 1 : 0) + (!p9 && p2 ? 1 : 0);
        if (A !== 1) continue;
        if (pass === 0) { if ((p2 & p4 & p6) || (p4 & p6 & p8)) continue; }
        else { if ((p2 & p4 & p8) || (p2 & p6 & p8)) continue; }
        del[nd++] = i;
      }
      if (nd) {
        for (let k = 0; k < nd; k++) img[del[k]] = 0;
        let m = 0;
        for (let k = 0; k < n; k++) { const i = list[k]; if (img[i]) list[m++] = i; }
        n = m; changed = true;
      }
    }
  }
  simplifyCorners(img, W, H, list, n);
  return { img, W, H, list, n };
}

// Entfernt redundante Pixel (>=3 Nachbarn, Nachbarn bilden genau eine zusammenhaengende Gruppe):
// macht Zhang-Suen-Skelette "minimal 8-zusammenhaengend", damit Verzweigungen sauber erkannt werden.
function simplifyCorners(img, W, H, list, n) {
  const off = [-W, -W + 1, 1, W + 1, W, W - 1, -1, -W - 1];
  const nb = new Uint8Array(8);
  for (let pass = 0; pass < 2; pass++) {
    let any = false;
    for (let k = 0; k < n; k++) {
      const i = list[k];
      if (!img[i]) continue;
      let deg = 0;
      for (let q = 0; q < 8; q++) { nb[q] = img[i + off[q]]; deg += nb[q]; }
      if (deg < 3) continue;
      let groups = 0;
      for (let q = 0; q < 8; q++) if (nb[q] && !nb[(q + 7) & 7]) groups++;
      if (groups === 0) groups = 1; // voller Ring
      if (groups === 1) { img[i] = 0; any = true; }
    }
    if (!any) break;
  }
}

/** Zhang-Suen in place auf einer w*h-Maske (Komfortfunktion). */
export function zhangSuen(mask, w, h) {
  const { img, W } = thinPadded(mask, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) mask[y * w + x] = img[(y + 1) * W + x + 1];
  return mask;
}

// Chamfer-Distanztransformation (3-4), Rueckgabe Uint16 in 1/3 Pixel.
function distanceTransform(mask, w, h) {
  const INF = 65000;
  const d = new Uint16Array(w * h);
  for (let i = 0; i < d.length; i++) d[i] = mask[i] ? INF : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    let v = d[i]; if (!v) continue;
    if (x === 0 || y === 0) v = Math.min(v, 3); // Bildrand zaehlt als Hintergrund
    if (x > 0) v = Math.min(v, d[i - 1] + 3);
    if (y > 0) { v = Math.min(v, d[i - w] + 3); if (x > 0) v = Math.min(v, d[i - w - 1] + 4); if (x < w - 1) v = Math.min(v, d[i - w + 1] + 4); }
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    let v = d[i]; if (!v) continue;
    if (x === w - 1 || y === h - 1) v = Math.min(v, 3);
    if (x < w - 1) v = Math.min(v, d[i + 1] + 3);
    if (y < h - 1) { v = Math.min(v, d[i + w] + 3); if (x < w - 1) v = Math.min(v, d[i + w + 1] + 4); if (x > 0) v = Math.min(v, d[i + w - 1] + 4); }
    d[i] = v;
  }
  return d;
}

/** Mittlere Strichbreite in Pixeln: Tintenflaeche / Skelettlaenge (diagonale Schritte werden mit ~1.2 gewichtet). */
function estimateStrokeWidth(mask, skel, w, h, W) {
  let area = 0;
  for (let i = 0; i < mask.length; i++) area += mask[i];
  let len = 0;
  const N = skel.length;
  for (let i = W + 1; i < N - W - 1; i++) {
    if (!skel[i]) continue;
    const orth = skel[i - 1] + skel[i + 1] + skel[i - W] + skel[i + W];
    len += orth >= 1 ? 1 : 1.3;
  }
  if (!len) return Math.max(1, Math.sqrt(area));
  return Math.max(1, area / len);
}

// ------------------------------------------------------------------ Skelett -> Graph -> Polylinien

function buildGraph(img, W, H, dropMask, list, n) {
  const N = W * H;
  const off8 = [-W, -W + 1, 1, W + 1, W, W - 1, -1, -W - 1];
  const deg = new Uint8Array(N);
  // Alle Schleifen laufen nur ueber die Skelettpixel-Liste (statt ueber das ganze Bild)
  if (dropMask) for (let q = 0; q < n; q++) { const i = list[q]; if (img[i] && dropMask[i]) img[i] = 0; }
  for (let q = 0; q < n; q++) {
    const i = list[q];
    if (!img[i]) continue;
    let d = 0;
    for (let k = 0; k < 8; k++) d += img[i + off8[k]];
    deg[i] = d;
  }
  const nodeOf = new Int32Array(N).fill(-1);
  const nodes = [];
  const toXY = (i) => { const x = i % W; return [x - 1, (i - x) / W - 1]; };
  // Verzweigungs-Cluster (zusammenhaengende Pixel mit deg >= 3)
  for (let q = 0; q < n; q++) {
    const i = list[q];
    if (!img[i] || deg[i] < 3 || nodeOf[i] >= 0) continue;
    const id = nodes.length;
    const px = [i]; nodeOf[i] = id;
    for (let q = 0; q < px.length; q++) {
      const p = px[q];
      for (let k = 0; k < 8; k++) { const r = p + off8[k]; if (img[r] && deg[r] >= 3 && nodeOf[r] < 0) { nodeOf[r] = id; px.push(r); } }
    }
    let sx = 0, sy = 0;
    for (const p of px) { const [x, y] = toXY(p); sx += x; sy += y; }
    nodes.push({ id, x: sx / px.length, y: sy / px.length, px, leaf: false });
  }
  // Endpunkte
  for (let q = 0; q < n; q++) {
    const i = list[q];
    if (img[i] && deg[i] === 1) {
      const id = nodes.length; nodeOf[i] = id;
      const [x, y] = toXY(i);
      nodes.push({ id, x, y, px: [i], leaf: true });
    }
  }
  const edges = [];
  const visited = new Uint8Array(N);
  const direct = new Set();
  const nNodes = nodes.length;
  for (let ni = 0; ni < nNodes; ni++) {
    const nd = nodes[ni];
    for (const p of nd.px) {
      for (let k = 0; k < 8; k++) {
        const q = p + off8[k];
        if (!img[q]) continue;
        if (nodeOf[q] >= 0) {
          if (nodeOf[q] !== nd.id) {
            const a = Math.min(nd.id, nodeOf[q]), b = Math.max(nd.id, nodeOf[q]);
            const key = a * 100000 + b;
            if (!direct.has(key)) { direct.add(key); edges.push({ a: nd.id, b: nodeOf[q], pts: [], dead: false }); }
          }
          continue;
        }
        if (visited[q]) continue;
        const pts = [];
        let prev = p, cur = q, endNode = -1;
        for (;;) {
          visited[cur] = 1;
          const [cx, cy] = toXY(cur);
          pts.push(cx, cy);
          let nxt = -1;
          for (let kk = 0; kk < 8; kk++) {
            const r = cur + off8[kk];
            if (!img[r] || r === prev) continue;
            if (nodeOf[r] >= 0) { endNode = nodeOf[r]; nxt = -2; break; }
            if (visited[r]) continue;
            nxt = r; break;
          }
          if (nxt === -2 || nxt === -1) break;
          prev = cur; cur = nxt;
        }
        if (endNode < 0) {
          // Sackgasse ohne Knoten: neuen Endpunkt anlegen
          const id = nodes.length;
          nodes.push({ id, x: pts[pts.length - 2], y: pts[pts.length - 1], px: [], leaf: true });
          pts.length -= 2;
          endNode = id;
        }
        if (endNode === nd.id && pts.length <= 4) continue; // Artefakt
        edges.push({ a: nd.id, b: endNode, pts, dead: false });
      }
    }
  }
  // geschlossene Schleifen ohne Knoten
  const loops = [];
  for (let q = 0; q < n; q++) {
    const i = list[q];
    if (!img[i] || visited[i] || nodeOf[i] >= 0 || deg[i] === 0) continue;
    const pts = [];
    let cur = i;
    for (;;) {
      visited[cur] = 1;
      const [cx, cy] = toXY(cur);
      pts.push(cx, cy);
      let nxt = -1;
      for (let kk = 0; kk < 8; kk++) { const r = cur + off8[kk]; if (img[r] && !visited[r] && nodeOf[r] < 0) { nxt = r; break; } }
      if (nxt < 0) break;
      cur = nxt;
    }
    if (pts.length >= 6) loops.push(pts);
  }
  // isolierte Pixel
  const isolated = [];
  for (let q = 0; q < n; q++) { const i = list[q]; if (img[i] && deg[i] === 0) isolated.push(toXY(i)); }
  for (const e of edges) e.len = polyLen(fullPoints(e, nodes));
  return { nodes, edges, loops, isolated };
}

function polyLen(pts) {
  let L = 0;
  for (let i = 2; i < pts.length; i += 2) L += Math.hypot(pts[i] - pts[i - 2], pts[i + 1] - pts[i - 1]);
  return L;
}

// Polylinie einer Kante inkl. Knotenpositionen an den Enden
function fullPoints(edge, nodes) {
  const A = nodes[edge.a], B = nodes[edge.b];
  const p = [A.x, A.y];
  for (let i = 0; i < edge.pts.length; i++) p.push(edge.pts[i]);
  p.push(B.x, B.y);
  return p;
}

function nodeDegrees(nodes, edges) {
  const deg = new Int32Array(nodes.length);
  for (const e of edges) { if (e.dead) continue; deg[e.a]++; deg[e.b]++; }
  return deg;
}

function pruneSpurs(nodes, edges, spurLen) {
  let changed = true, guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    const deg = nodeDegrees(nodes, edges);
    for (const e of edges) {
      if (e.dead || e.a === e.b) continue;
      const aLeaf = deg[e.a] === 1, bLeaf = deg[e.b] === 1;
      if (aLeaf === bLeaf) continue;
      if (e.len >= spurLen) continue;
      e.dead = true; changed = true;
      deg[e.a]--; deg[e.b]--;
    }
  }
}

// Zwei dicht beieinander liegende Verzweigungen (typisch bei Kreuzungen) zu einer verschmelzen.
function contractJunctions(nodes, edges, maxLen) {
  let changed = true, guard = 0;
  while (changed && guard++ < 20) {
    changed = false;
    const deg = nodeDegrees(nodes, edges);
    for (const e of edges) {
      if (e.dead || e.a === e.b) continue;
      if (deg[e.a] < 3 || deg[e.b] < 3) continue;
      if (e.len > maxLen) continue;
      const A = nodes[e.a], B = nodes[e.b];
      A.x = (A.x + B.x) / 2; A.y = (A.y + B.y) / 2;
      for (const f of edges) { if (f.dead || f === e) continue; if (f.a === B.id) f.a = A.id; if (f.b === B.id) f.b = A.id; }
      e.dead = true; changed = true;
      break;
    }
  }
}

// Verbindet Kanten an Knoten zu durchgehenden Strichen (geradeste Fortsetzung bevorzugt).
function chainEdges(nodes, edges, dRef, minCos) {
  const alive = edges.filter(e => !e.dead);
  const ends = nodes.map(() => []);   // je Knoten: Liste von Endschluesseln (edgeIndex*2 + endIndex)
  alive.forEach((e, idx) => { ends[e.a].push(idx * 2); ends[e.b].push(idx * 2 + 1); });
  const pts = alive.map(e => fullPoints(e, nodes));
  const dirOf = (key) => {
    const e = alive[key >> 1], p = pts[key >> 1], fromA = (key & 1) === 0;
    const n = p.length >> 1;
    const x0 = fromA ? p[0] : p[p.length - 2], y0 = fromA ? p[1] : p[p.length - 1];
    let acc = 0, px = x0, py = y0;
    for (let k = 1; k < n; k++) {
      const idx = fromA ? k : n - 1 - k;
      const x = p[idx * 2], y = p[idx * 2 + 1];
      acc += Math.hypot(x - px, y - py); px = x; py = y;
      if (acc >= dRef) break;
    }
    const dx = px - x0, dy = py - y0, L = Math.hypot(dx, dy) || 1;
    return [dx / L, dy / L, e];
  };
  const partner = new Map();
  for (let ni = 0; ni < nodes.length; ni++) {
    const list = ends[ni];
    if (list.length < 2) continue;
    const dirs = list.map(dirOf);
    const cand = [];
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
      // Enden derselben Kante nur verbinden, wenn nichts anderes uebrig ist (geschlossene Schleife)
      const same = (list[i] >> 1) === (list[j] >> 1);
      const cos = dirs[i][0] * dirs[j][0] + dirs[i][1] * dirs[j][1];
      cand.push({ i, j, cos, same });
    }
    cand.sort((p, q) => (p.cos + (p.same ? 0.5 : 0)) - (q.cos + (q.same ? 0.5 : 0)));
    const used = new Set();
    for (const c of cand) {
      if (used.has(c.i) || used.has(c.j)) continue;
      if (list.length > 2 && c.cos > minCos) continue;
      if (c.same && list.length > 2) continue;
      used.add(c.i); used.add(c.j);
      partner.set(list[c.i], list[c.j]); partner.set(list[c.j], list[c.i]);
    }
  }
  const done = new Uint8Array(alive.length);
  const strokes = [];
  const deg = nodeDegrees(nodes, alive);
  for (let ei = 0; ei < alive.length; ei++) {
    if (done[ei]) continue;
    // Anfang der Kette suchen
    let s = ei * 2, guard = 0, closed = false;
    for (;;) {
      const p = partner.get(s);
      if (p === undefined) break;
      const prevStart = p ^ 1;
      if ((prevStart >> 1) === ei && guard > 0) { closed = true; break; }
      s = prevStart;
      if (++guard > alive.length + 2) { closed = true; break; }
    }
    // vorwaerts laufen
    const out = [];
    let cur = s, startLeaf = false, endLeaf = false;
    let first = true;
    for (let it = 0; it <= alive.length; it++) {
      const e = cur >> 1;
      if (done[e]) break;
      done[e] = 1;
      const p = pts[e];
      const fromA = (cur & 1) === 0;
      const n = p.length >> 1;
      if (first) {
        startLeaf = deg[fromA ? alive[e].a : alive[e].b] === 1;
        first = false;
      }
      for (let k = 0; k < n; k++) {
        const idx = fromA ? k : n - 1 - k;
        if (out.length && k === 0) continue; // Knotenpunkt nicht doppeln
        out.push(p[idx * 2], p[idx * 2 + 1]);
      }
      const t = cur ^ 1;
      endLeaf = deg[(t & 1) === 0 ? alive[e].a : alive[e].b] === 1;
      const nx = partner.get(t);
      if (nx === undefined) break;
      cur = nx;
    }
    if (out.length >= 4) strokes.push({ pts: out, startLeaf: startLeaf && !closed, endLeaf: endLeaf && !closed, closed });
  }
  return strokes;
}

// ------------------------------------------------------------------ Glaetten / Vereinfachen

/** Gleitender Mittelwert ueber +-r Punkte, Enden bleiben stehen. closed: zyklisch. */
export function smoothPolyline(p, r, closed) {
  const n = p.length >> 1;
  if (r < 1 || n < 3) return p.slice();
  const out = new Array(p.length);
  for (let i = 0; i < n; i++) {
    let sx = 0, sy = 0, c = 0;
    let rr = r;
    if (!closed) rr = Math.min(r, i, n - 1 - i);
    for (let k = -rr; k <= rr; k++) {
      let j = i + k;
      if (closed) j = ((j % n) + n) % n;
      sx += p[j * 2]; sy += p[j * 2 + 1]; c++;
    }
    out[i * 2] = sx / c; out[i * 2 + 1] = sy / c;
  }
  return out;
}

/** Ramer-Douglas-Peucker auf flachem [x,y,...]-Array. */
export function rdp(p, eps) {
  const n = p.length >> 1;
  if (n < 3) return p.slice();
  const keep = new Uint8Array(n);
  keep[0] = 1; keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  const e2 = eps * eps;
  while (stack.length) {
    const [a, b] = stack.pop();
    const ax = p[a * 2], ay = p[a * 2 + 1], bx = p[b * 2], by = p[b * 2 + 1];
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    let best = -1, bi = -1;
    for (let i = a + 1; i < b; i++) {
      const x = p[i * 2], y = p[i * 2 + 1];
      let d2;
      if (L2 === 0) d2 = (x - ax) * (x - ax) + (y - ay) * (y - ay);
      else { const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / L2)); const qx = ax + t * dx, qy = ay + t * dy; d2 = (x - qx) * (x - qx) + (y - qy) * (y - qy); }
      if (d2 > best) { best = d2; bi = i; }
    }
    if (best > e2) { keep[bi] = 1; stack.push([a, bi], [bi, b]); }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(p[i * 2], p[i * 2 + 1]);
  return out;
}

function signedArea(p) {
  let a = 0; const n = p.length >> 1;
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; a += p[i * 2] * p[j * 2 + 1] - p[j * 2] * p[i * 2 + 1]; }
  return a / 2;
}

function orientStroke(s) {
  const p = s.pts, n = p.length >> 1;
  if (s.closed) {
    // Start oben (kleinstes y, bei Gleichstand rechts), Richtung gegen den Uhrzeigersinn (sichtbar)
    let bi = 0;
    for (let i = 1; i < n; i++) if (p[i * 2 + 1] < p[bi * 2 + 1] - 1e-6 || (Math.abs(p[i * 2 + 1] - p[bi * 2 + 1]) < 1e-6 && p[i * 2] > p[bi * 2])) bi = i;
    const rot = [];
    for (let k = 0; k < n; k++) { const j = (bi + k) % n; rot.push(p[j * 2], p[j * 2 + 1]); }
    // y nach unten: positive Flaeche = im Uhrzeigersinn sichtbar -> umkehren
    if (signedArea(rot) > 0) {
      const rev = [rot[0], rot[1]];
      for (let k = n - 1; k >= 1; k--) rev.push(rot[k * 2], rot[k * 2 + 1]);
      return rev;
    }
    return rot;
  }
  const dx = p[p.length - 2] - p[0], dy = p[p.length - 1] - p[1];
  let reverse;
  if (Math.abs(dy) > Math.abs(dx)) reverse = dy < 0; else reverse = dx < 0;
  if (!reverse) return p;
  const rev = [];
  for (let k = n - 1; k >= 0; k--) rev.push(p[k * 2], p[k * 2 + 1]);
  return rev;
}

function extendEnd(p, atStart, amount) {
  const n = p.length >> 1;
  if (n < 2 || amount <= 0) return;
  // Tangente aus den ersten Punkten bis ~amount*1.5 Entfernung
  const i0 = atStart ? 0 : n - 1;
  const x0 = p[i0 * 2], y0 = p[i0 * 2 + 1];
  let j = i0, acc = 0, x = x0, y = y0;
  for (let k = 1; k < n; k++) {
    j = atStart ? k : n - 1 - k;
    x = p[j * 2]; y = p[j * 2 + 1];
    acc = Math.hypot(x - x0, y - y0);
    if (acc >= amount * 1.5) break;
  }
  if (acc < 1e-6) return;
  const ux = (x0 - x) / acc, uy = (y0 - y) / acc;
  p[i0 * 2] = x0 + ux * amount; p[i0 * 2 + 1] = y0 + uy * amount;
}

// ------------------------------------------------------------------ Hauptfunktion

/**
 * Maske -> Striche.
 * opts: xhPx (x-Hoehe in px, optional, fuer Punkt-/Spurgrenzen), speck (Mindestflaeche, Standard 4),
 *       epsilon (RDP in px, Standard 0.8), smooth (Radius in Punkten, Standard automatisch), extend (Enden verlaengern, true)
 * Rueckgabe: {strokes: [[x,y,...],...] (Pixelindexraum), strokeWidth, dots: Anzahl 2-Punkt-Punktstriche}
 * Der Eingabe-Maske wird nicht veraendert.
 */
export function extractStrokes(maskIn, w, h, opts = {}) {
  const xhPx = opts.xhPx || 0;
  const prof = opts.prof, _n = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let _t = prof ? _n() : 0;
  const _lap = (k) => { if (prof) { const t = _n(); prof[k] = (prof[k] || 0) + (t - _t); _t = t; } };
  const mask = new Uint8Array(maskIn);
  // Einmal beschriften: Staub entfernen, ignorierte Bereiche (z. B. gedruckte Beschriftung) entfernen, Punkte erkennen.
  const cc = labelComponents(mask, w, h);
  const speck = opts.speck || 4, ig = opts.ignoreRect;
  const keepL = new Uint8Array(cc.count + 1);
  let nKeep = 0;
  for (let l = 1; l <= cc.count; l++) {
    if (cc.area[l] < speck) continue;
    if (ig && cc.x0[l] >= ig[0] && cc.x1[l] <= ig[2] && cc.y0[l] >= ig[1] && cc.y1[l] <= ig[3]) continue;
    keepL[l] = 1; nKeep++;
  }
  if (!nKeep) return { strokes: [], strokeWidth: 0, dots: 0 };
  for (let i = 0; i < mask.length; i++) if (mask[i] && !keepL[cc.labels[i]]) mask[i] = 0;
  _lap('speck');
  let thin = thinPadded(mask, w, h);
  _lap('thin');
  let sw = estimateStrokeWidth(mask, thin.img, w, h, thin.W);
  const holeMax = Math.max(3, Math.round(0.5 * sw * sw + 1));
  if (fillSmallHoles(mask, w, h, holeMax) > 0) {
    thin = thinPadded(mask, w, h);
    sw = estimateStrokeWidth(mask, thin.img, w, h, thin.W);
  }
  _lap('width_holes');
  const W = thin.W, H = thin.H;

  // Punkte: kleine kompakte Komponenten (Beschriftung aus dem ersten Durchlauf, Loecher aendern keine Komponenten)
  const dotMax = Math.max(2.4 * sw, 0.13 * xhPx);
  const dropMask = new Uint8Array(W * H);
  const dotStrokes = [];
  for (let l = 1; l <= cc.count; l++) {
    if (!keepL[l]) continue;
    const bw = cc.x1[l] - cc.x0[l] + 1, bh = cc.y1[l] - cc.y0[l] + 1;
    if (Math.max(bw, bh) <= dotMax) {
      const cx = cc.sx[l] / cc.area[l], cy = cc.sy[l] / cc.area[l];
      const ext = Math.max(0.6, Math.max(bw, bh) - sw);
      if (bw >= bh) dotStrokes.push([cx - ext / 2, cy, cx + ext / 2, cy]);
      else dotStrokes.push([cx, cy - ext / 2, cx, cy + ext / 2]);
      for (let y = cc.y0[l]; y <= cc.y1[l]; y++) for (let x = cc.x0[l]; x <= cc.x1[l]; x++) {
        if (cc.labels[y * w + x] === l) dropMask[(y + 1) * W + x + 1] = 1;
      }
    }
  }
  const g = buildGraph(thin.img, W, H, dropMask, thin.list, thin.n);
  const trace = opts.trace;
  const tr = (label) => { if (trace) trace.push({ label, nodes: g.nodes.map(n => [n.id, +n.x.toFixed(1), +n.y.toFixed(1), n.leaf ? 'L' : 'J']), edges: g.edges.filter(e => !e.dead).map(e => [e.a, e.b, +e.len.toFixed(1)]) }); };
  tr('graph');
  _lap('graph');
  const spurK = opts.spurK != null ? opts.spurK : 0.6, spurC = opts.spurC != null ? opts.spurC : 2;
  const spurLen = Math.max(opts.spurMin != null ? opts.spurMin : 3, Math.min(spurK * sw + spurC, xhPx ? 0.2 * xhPx : 1e9));
  pruneSpurs(g.nodes, g.edges, spurLen);
  tr('pruned');
  contractJunctions(g.nodes, g.edges, Math.max(2.5, (opts.contractK != null ? opts.contractK : 2.2) * sw, (opts.contractXh != null ? opts.contractXh : 0.36) * xhPx));
  pruneSpurs(g.nodes, g.edges, spurLen);
  tr('contracted');
  const chains = chainEdges(g.nodes, g.edges, Math.max(5, 2.6 * sw, 0.18 * xhPx), -0.45);
  for (const lp of g.loops) chains.push({ pts: lp, startLeaf: false, endLeaf: false, closed: true });
  for (const [x, y] of g.isolated) dotStrokes.push([x - 0.3, y, x + 0.3, y]);

  _lap('prune_chain');
  const smoothR = opts.smooth != null ? opts.smooth : (xhPx ? Math.max(1, Math.min(3, Math.round(0.03 * xhPx))) : Math.max(1, Math.min(3, Math.round(sw * 0.6))));
  const eps = opts.epsilon != null ? opts.epsilon : 0.8;
  const ext = opts.extend === false ? 0 : sw * 0.5;
  const strokes = [];
  for (const c of chains) {
    let p = c.pts;
    if (c.closed && p.length >= 6 && Math.abs(p[0] - p[p.length - 2]) < 0.5 && Math.abs(p[1] - p[p.length - 1]) < 0.5) p = p.slice(0, p.length - 2);
    p = smoothPolyline(p, smoothR, c.closed);
    if (c.closed) p = p.concat([p[0], p[1]]);
    p = rdp(p, eps);
    if (p.length < 4) continue;
    if (!c.closed) {
      if (c.startLeaf) extendEnd(p, true, ext);
      if (c.endLeaf) extendEnd(p, false, ext);
    }
    const oriented = orientStroke({ pts: c.closed ? p.slice(0, p.length - 2) : p, closed: c.closed });
    if (c.closed) oriented.push(oriented[0], oriented[1]);
    strokes.push(oriented);
  }
  // Schreibreihenfolge: von links nach rechts nach Startpunkt, Punkte zuletzt
  const key = (s) => { let mx = Infinity; for (let i = 0; i < s.length; i += 2) if (s[i] < mx) mx = s[i]; return mx; };
  strokes.sort((a, b) => key(a) - key(b) || a[1] - b[1]);
  _lap('post');
  dotStrokes.sort((a, b) => a[0] - b[0]);
  for (const d of dotStrokes) strokes.push(d);
  return { strokes, strokeWidth: sw, dots: dotStrokes.length };
}

// ------------------------------------------------------------------ Hand-Glyphe

/**
 * Striche (Pixel-Indexraum, y nach unten) -> Hand-Glyphe {adv, strokes} im Hand-Koordinatensystem
 * (Grundlinie y=0, x-Hoehe y=-100, linker Rand x=0).
 * baselineY / originX in kontinuierlichen Pixelkoordinaten (Pixelmitte = i + 0.5), xhPx = Pixel pro x-Hoehe.
 * opts: keepOrigin (x relativ zu originX statt linken Rand auf 0 schieben), adv (festes adv), side (Abstand rechts, Standard 24)
 */
export function strokesToGlyph(strokes, baselineY, xhPx, opts = {}) {
  if (!strokes.length) return null;
  const k = 100 / xhPx;
  let minX = Infinity, maxX = -Infinity;
  for (const s of strokes) for (let i = 0; i < s.length; i += 2) {
    const x = s[i] + 0.5;
    if (x < minX) minX = x; if (x > maxX) maxX = x;
  }
  const ox = opts.keepOrigin ? (opts.originX || 0) : minX;
  const r1 = (v) => Math.round(v * 10) / 10;
  const out = [];
  for (const s of strokes) {
    const q = new Array(s.length);
    for (let i = 0; i < s.length; i += 2) {
      q[i] = r1((s[i] + 0.5 - ox) * k);
      q[i + 1] = r1((s[i + 1] + 0.5 - baselineY) * k);
    }
    out.push(q);
  }
  const width = (maxX - minX) * k;
  const side = opts.side == null ? 24 : opts.side;
  const adv = opts.adv != null ? opts.adv : r1(Math.max(width + side, 30));
  return { adv, strokes: out };
}
