// SVG for one page (preview and download) and PNG rasterisation via canvas.
import { PAPERS } from '../engine/layout.js';

const r1 = (v) => Math.round(v * 10) / 10;
const css = (c) => `rgb(${Math.round(c[0] * 255)},${Math.round(c[1] * 255)},${Math.round(c[2] * 255)})`;

export function pathData(points) {
  if (!points.length) return '';
  let d = `M${r1(points[0][0])} ${r1(points[0][1])}`;
  if (points.length === 1) return d + `l0.01 0`;
  for (let i = 1; i < points.length; i++) d += `L${r1(points[i][0])} ${r1(points[i][1])}`;
  return d;
}

export function paperSvg(paper, W, H) {
  const p = PAPERS[paper];
  if (!p || !p.pitch) return '';
  let s = '';
  if (paper === 'lined') {
    for (let y = p.top; y < H - 30; y += p.pitch) s += `<line x1="0" x2="${W}" y1="${r1(y)}" y2="${r1(y)}" stroke="#9fbfe6" stroke-width="0.5"/>`;
    s += `<line x1="${p.left}" x2="${p.left}" y1="0" y2="${H}" stroke="#ee8c8c" stroke-width="0.6"/>`;
  } else {
    let d = '';
    for (let y = p.top; y < H - 20; y += p.pitch) d += `M${r1(p.left)} ${r1(y)}H${W - 28}`;
    for (let x = p.left; x < W - 20; x += p.pitch) d += `M${r1(x)} ${p.top}V${H - 20}`;
    s += `<path d="${d}" stroke="#b8cce6" stroke-width="0.35" fill="none"/>`;
  }
  return s;
}

export function writeSvg(page, { paper = 'blank', background = true } = {}) {
  const W = page.width, H = page.height;
  const groups = new Map();
  for (const s of page.strokes) {
    const key = css(s.color) + '|' + s.width;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pathData(s.points));
  }
  let body = '';
  for (const [key, ds] of groups) {
    const [col, w] = key.split('|');
    body += `<path d="${ds.join('')}" fill="none" stroke="${col}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">` +
    (background ? `<rect width="${W}" height="${H}" fill="#fff"/>` + paperSvg(paper, W, H) : '') + body + '</svg>';
}

// Transparent PNG of the inked area (for pasting into any app). scale: px per pt.
export async function writePng(page, { scale = 3, crop = true, background = null } = {}) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const s of page.strokes) for (const [x, y] of s.points) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  if (!crop || x0 === Infinity) { x0 = 0; y0 = 0; x1 = page.width; y1 = page.height; }
  const pad = 6;
  x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
  const w = Math.ceil((x1 - x0) * scale), h = Math.ceil((y1 - y0) * scale);
  const cv = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(w, h) : Object.assign(document.createElement('canvas'), { width: w, height: h });
  const g = cv.getContext('2d');
  if (background) { g.fillStyle = background; g.fillRect(0, 0, w, h); }
  g.lineCap = 'round'; g.lineJoin = 'round';
  for (const s of page.strokes) {
    g.strokeStyle = css(s.color); g.lineWidth = s.width * scale;
    g.beginPath();
    s.points.forEach(([x, y], i) => { const X = (x - x0) * scale, Y = (y - y0) * scale; if (i) g.lineTo(X, Y); else g.moveTo(X, Y); });
    if (s.points.length === 1) g.lineTo((s.points[0][0] - x0) * scale + 0.1, (s.points[0][1] - y0) * scale);
    g.stroke();
  }
  if (cv.convertToBlob) return cv.convertToBlob({ type: 'image/png' });
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}
