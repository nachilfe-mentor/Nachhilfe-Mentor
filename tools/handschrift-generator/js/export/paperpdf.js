/*
 * One-page blank paper PDF (PDF 1.4), as GoodNotes and Notability carry it as background.
 *
 * Port of gnnote/pdfutil.py make_paper_pdf(style="plain"), Copyright (c) 2026 Jakub Fabrici,
 * MIT License; see LICENSE-gnnote.txt in this folder.
 *
 * The content stream is zlib-compressed (FlateDecode) when CompressionStream('deflate') is
 * available, like gnnote does with zlib; otherwise it is written as zlib stored blocks, which
 * is still a valid FlateDecode stream.
 */
import { concat, utf8, zlibCompress } from './util.js';

function fmt(x) {
  let s = Number(x).toFixed(3);
  if (s.indexOf('.') >= 0) s = s.replace(/0+$/, '').replace(/\.$/, '');
  if (s === '' || s === '-0') s = '0';
  return s;
}

/** @returns {Promise<Uint8Array>} */
export async function makePaperPdf(width, height, color = [1, 1, 1]) {
  if (!(width > 0 && height > 0) || width !== width || height !== height) {
    throw new Error('page size must be positive');
  }
  const rgb = color.slice(0, 3).map((c) => Math.min(1, Math.max(0, Number(c))));
  const content = `q ${fmt(rgb[0])} ${fmt(rgb[1])} ${fmt(rgb[2])} rg 0 0 ${fmt(width)} ${fmt(height)} re f Q\n`;
  const stream = await zlibCompress(utf8(content));
  const objects = [
    utf8('<< /Type /Catalog /Pages 2 0 R >>'),
    utf8('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    utf8(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${fmt(width)} ${fmt(height)}] ` +
        '/Resources << /ProcSet [/PDF] >> /Contents 4 0 R >>',
    ),
    concat([
      utf8(`<< /Length ${stream.length} /Filter /FlateDecode >>\nstream\n`),
      stream,
      utf8('\nendstream'),
    ]),
    utf8('<< /Producer (handschrift-generator) /Creator (handschrift-generator) >>'),
  ];
  const parts = [Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a, 0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a])];
  let pos = parts[0].length;
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(pos);
    const head = utf8(`${i + 1} 0 obj\n`);
    const tail = utf8('\nendobj\n');
    parts.push(head, body, tail);
    pos += head.length + body.length + tail.length;
  });
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) xref += `${String(off).padStart(10, '0')} 00000 n \n`;
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${pos}\n%%EOF\n`;
  parts.push(utf8(xref));
  return concat(parts);
}
