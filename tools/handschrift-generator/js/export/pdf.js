// Minimal vector PDF writer: pen strokes as round-capped paths, optional ruled/grid paper.
// Works with every app that imports PDF (Goodnotes, Notability, OneNote, Noteshelf, CollaNote, Apple Notizen ...).

import { PAPERS } from '../engine/layout.js';

const enc = new TextEncoder();
const f = (v) => (Math.round(v * 100) / 100).toString();

async function deflate(bytes) {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const cs = new CompressionStream('deflate');
    const out = new Response(new Blob([bytes]).stream().pipeThrough(cs));
    return new Uint8Array(await out.arrayBuffer());
  } catch { return null; }
}

export function paperOps(paper, W, H) {
  const p = PAPERS[paper];
  if (!p || !p.pitch) return '';
  let s = '';
  if (paper === 'lined') {
    s += '0.62 0.75 0.9 RG 0.5 w\n';
    for (let y = p.top; y < H - 30; y += p.pitch) s += `0 ${f(H - y)} m ${f(W)} ${f(H - y)} l S\n`;
    s += '0.93 0.55 0.55 RG 0.6 w\n' + `${f(p.left)} 0 m ${f(p.left)} ${f(H)} l S\n`;
  } else if (paper === 'grid') {
    s += '0.72 0.8 0.9 RG 0.35 w\n';
    for (let y = p.top; y < H - 20; y += p.pitch) s += `${f(p.left)} ${f(H - y)} m ${f(W - 28)} ${f(H - y)} l S\n`;
    for (let x = p.left; x < W - 20; x += p.pitch) s += `${f(x)} ${f(H - p.top)} m ${f(x)} ${f(20)} l S\n`;
  }
  return s;
}

/** doc: {title, paper, pages:[{width,height,strokes:[{points:[[x,y]...], color:[r,g,b,a], width}]}]} */
export async function writePdf(doc, { compress = true } = {}) {
  const objs = [];
  const add = (body) => { objs.push(body); return objs.length; };
  const catalogId = add(null), pagesId = add(null);
  const pageIds = [];
  for (const pg of doc.pages) {
    const W = pg.width, H = pg.height;
    let ops = '1 J 1 j\n' + paperOps(doc.paper, W, H);
    let cur = '';
    for (const s of pg.strokes) {
      const pts = s.points;
      if (!pts.length) continue;
      const [r, g, b] = s.color;
      const st = `${f(r)} ${f(g)} ${f(b)} RG ${f(s.width)} w`;
      if (st !== cur) { ops += st + '\n'; cur = st; }
      ops += `${f(pts[0][0])} ${f(H - pts[0][1])} m`;
      if (pts.length === 1) ops += ` ${f(pts[0][0] + 0.01)} ${f(H - pts[0][1])} l`;
      for (let i = 1; i < pts.length; i++) ops += ` ${f(pts[i][0])} ${f(H - pts[i][1])} l`;
      ops += ' S\n';
    }
    const raw = enc.encode(ops);
    const z = compress ? await deflate(raw) : null;
    const data = z || raw;
    const contentId = add({ dict: `<< /Length ${data.length}${z ? ' /Filter /FlateDecode' : ''} >>`, stream: data });
    pageIds.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${f(W)} ${f(H)}] /Contents ${contentId} 0 R /Resources << >> >>`));
  }
  objs[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objs[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;
  const title = (doc.title || 'Handschrift').replace(/[()\\]/g, '');
  const infoId = add(`<< /Title (${toPdfString(title)}) /Producer (Handschrift-Generator nachhilfe-mentor.de) >>`);

  const parts = [];
  let len = 0;
  const push = (u8) => { parts.push(u8); len += u8.length; };
  push(enc.encode('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n'));
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(len);
    if (typeof o === 'string') push(enc.encode(`${i + 1} 0 obj\n${o}\nendobj\n`));
    else { push(enc.encode(`${i + 1} 0 obj\n${o.dict}\nstream\n`)); push(o.stream); push(enc.encode('\nendstream\nendobj\n')); }
  });
  const xref = len;
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) x += `${String(o).padStart(10, '0')} 00000 n \n`;
  x += `trailer\n<< /Size ${objs.length + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(enc.encode(x));
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

// PDFDocEncoding is Latin-1 compatible for German characters; other chars become '?'.
function toPdfString(s) {
  let o = '';
  for (const ch of s) { const c = ch.codePointAt(0); o += c < 256 ? (c < 32 || c > 126 ? '\\' + c.toString(8).padStart(3, '0') : ch) : '?'; }
  return o;
}
