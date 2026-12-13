// Druckbare Handschrift-Vorlage (A4, Vektor-PDF) und das zugehoerige Layout.
// Reines ES-Modul, keine Abhaengigkeiten. Alle Masse in mm (Ursprung oben links, y nach unten).
//
//   templatePdf()    -> Uint8Array  (2 Seiten A4)
//   templateLayout() -> Layout-Objekt (Zellen, Marker, Seitencode); der Importer nutzt dieselben Zahlen.

export const TEMPLATE_VERSION = 1;

const PAGE_W = 210;
const PAGE_H = 297;
const MM = 72 / 25.4;

// Marker: 4 volle schwarze Quadrate, Mittelpunkte tl, tr, br, bl (im Uhrzeigersinn).
const MARKER_SIZE = 8;
const MARKER_CENTERS = [[12, 12], [198, 12], [198, 285], [12, 285]];

// Seitencode: 7 Quadrate (3 mm) oben rechts: Sync 1 0 1, 3 Bit Seitenindex (0..7), Paritaet.
const CODE_X0 = 148;
const CODE_Y = 10.5;
const CODE_PITCH = 5;
const CODE_SIZE = 3;
const CODE_N = 7;

// Raster
const COLS = 7;
const ROWS = 8;
const GRID_X = 14;
const GRID_Y = 35;
const CELL_W = 26;
const CELL_H = 30;
const BASE_FROM_TOP = 20;      // Grundlinie: 20 mm unter Zellenoberkante
const XH_MM = 7.5;             // x-Hoehe in mm (Abstand Grundlinie bis x-Hoehen-Linie)

const LOWER = 'abcdefghijklmnopqrstuvwxyz'.split('');
const UPPER = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
const PUNCT = ['.', ',', ':', ';', '!', '?', '-', '(', ')', '"', "'", '+', '=', '/', '→'];

// Grauwerte der gedruckten Hilfen (0 = schwarz, 1 = weiss). Tinte soll deutlich dunkler sein.
const GREY_BASE = 0.78;
const GREY_XH = 0.84;
const GREY_BOX = 0.72;
const GREY_LABEL = 0.66;

export const TEMPLATE_GREYS = { base: GREY_BASE, xh: GREY_XH, box: GREY_BOX, label: GREY_LABEL };

function pageChars() {
  const p1 = [];
  for (const c of LOWER) p1.push({ char: c, variant: 0 });
  for (const c of ['ä', 'ö', 'ü', 'ß']) p1.push({ char: c, variant: 0 });
  for (const c of LOWER) p1.push({ char: c, variant: 1 });
  const p2 = [];
  for (const c of UPPER) p2.push({ char: c, variant: 0 });
  for (const c of ['Ä', 'Ö', 'Ü']) p2.push({ char: c, variant: 0 });
  for (let d = 0; d < 10; d++) p2.push({ char: String(d), variant: 0 });
  for (const c of PUNCT) p2.push({ char: c, variant: 0 });
  return [p1, p2];
}

function codeBits(pageIndex) {
  const b2 = (pageIndex >> 2) & 1, b1 = (pageIndex >> 1) & 1, b0 = pageIndex & 1;
  const bits = [1, 0, 1, b2, b1, b0];
  const parity = bits.reduce((a, b) => a + b, 0) % 2;   // gerade Gesamtzahl der Einsen
  bits.push(parity);
  return bits;
}

let cachedLayout = null;

export function templateLayout() {
  if (cachedLayout) return cachedLayout;
  const lists = pageChars();
  const pages = lists.map((list, pi) => {
    const cells = list.map((it, i) => {
      const col = i % COLS, row = Math.floor(i / COLS);
      const x = GRID_X + col * CELL_W, y = GRID_Y + row * CELL_H;
      return {
        index: i, char: it.char, variant: it.variant, col, row,
        x, y, w: CELL_W, h: CELL_H,
        baselineY: y + BASE_FROM_TOP,
        xHeightY: y + BASE_FROM_TOP - XH_MM,
        label: { x: x + 1.4, y: y + 3.9 },
      };
    });
    return { index: pi, code: codeBits(pi), cells };
  });
  const squares = [];
  for (let i = 0; i < CODE_N; i++) squares.push({ x: CODE_X0 + i * CODE_PITCH, y: CODE_Y });
  cachedLayout = {
    version: TEMPLATE_VERSION,
    unit: 'mm',
    page: { w: PAGE_W, h: PAGE_H },
    markers: { size: MARKER_SIZE, centers: MARKER_CENTERS.map(c => c.slice()) },
    code: { size: CODE_SIZE, squares },
    grid: { cols: COLS, rows: ROWS, x: GRID_X, y: GRID_Y, cellW: CELL_W, cellH: CELL_H },
    xHeightMm: XH_MM,
    greys: { base: GREY_BASE, xh: GREY_XH, box: GREY_BOX, label: GREY_LABEL },
    pages,
  };
  return cachedLayout;
}

// ---------------------------------------------------------------- PDF-Erzeugung

const f2 = (n) => (Math.round(n * 100) / 100).toString();
const px = (xmm) => f2(xmm * MM);
const py = (ymm) => f2((PAGE_H - ymm) * MM);

// Text -> WinAnsi-Bytes als Latin-1-String (Zeichencodes <= 255), Klammern/Backslash escaped.
function pdfText(s) {
  let out = '';
  for (const ch of s) {
    let c = ch.codePointAt(0);
    if (c === 0x2013) c = 0x96;          // Halbgeviertstrich in WinAnsi
    if (c > 255) c = 0x3f;
    if (c === 0x28 || c === 0x29 || c === 0x5c) out += '\\' + ch;
    else out += String.fromCharCode(c);
  }
  return out;
}

function fillRect(xmm, ymm, wmm, hmm, grey) {
  return `${f2(grey)} g ${px(xmm)} ${py(ymm + hmm)} ${f2(wmm * MM)} ${f2(hmm * MM)} re f\n`;
}
function strokeRect(xmm, ymm, wmm, hmm, grey, lw) {
  return `${f2(grey)} G ${f2(lw)} w [] 0 d ${px(xmm)} ${py(ymm + hmm)} ${f2(wmm * MM)} ${f2(hmm * MM)} re S\n`;
}
function line(x1, y1, x2, y2, grey, lw, dash) {
  return `${f2(grey)} G ${f2(lw)} w ${dash ? `[${dash} ${dash}] 0 d` : '[] 0 d'} ${px(x1)} ${py(y1)} m ${px(x2)} ${py(y2)} l S\n`;
}
function text(xmm, ymm, size, str, grey, bold) {
  return `BT /${bold ? 'F2' : 'F1'} ${f2(size)} Tf ${f2(grey)} g ${px(xmm)} ${py(ymm)} Td (${pdfText(str)}) Tj ET\n`;
}

function arrowLabel(x, y, grey) {
  // Pfeil nach rechts als Vektor (WinAnsi hat kein Pfeilzeichen). (x, y) = linke Grundlinie des Labels.
  const yy = y - 1.1, x2 = x + 3.2;
  return `${f2(grey)} G 0.5 w [] 0 d ${px(x)} ${py(yy)} m ${px(x2)} ${py(yy)} l S\n`
    + `${px(x2 - 1)} ${py(yy - 0.8)} m ${px(x2)} ${py(yy)} l ${px(x2 - 1)} ${py(yy + 0.8)} l S\n`;
}

function pageContent(layout, pi) {
  const pg = layout.pages[pi];
  let s = '';
  // Marker
  const m = layout.markers;
  for (const [cx, cy] of m.centers) s += fillRect(cx - m.size / 2, cy - m.size / 2, m.size, m.size, 0);
  // Titel und Anleitung
  s += text(20, 14.6, 13, 'Handschrift-Vorlage – Nachhilfe Mentor', 0, true);
  s += text(20, 19.2, 7.5, `Seite ${pi + 1} von ${layout.pages.length}`, 0.45, false);
  s += text(20, 23.6, 7.2, 'Mit schwarzem oder dunkelblauem Stift in jedes Feld schreiben: Kleinbuchstaben zwischen Grundlinie und', 0.25, false);
  s += text(20, 27.2, 7.2, 'gestrichelter Linie, Großbuchstaben, Zahlen und Zeichen etwas höher. Nicht über den Feldrand malen.', 0.25, false);
  s += text(20, 30.8, 7.2, 'Kleine Buchstaben gibt es zweimal (zwei Varianten). Flach fotografieren oder scannen, alle 4 Eckmarken sichtbar.', 0.25, false);
  // Seitencode
  const bits = pg.code;
  for (let i = 0; i < layout.code.squares.length; i++) {
    const q = layout.code.squares[i], h = layout.code.size / 2;
    if (bits[i]) s += fillRect(q.x - h, q.y - h, layout.code.size, layout.code.size, 0);
    else s += strokeRect(q.x - h, q.y - h, layout.code.size, layout.code.size, 0.75, 0.3);
  }
  // Felder
  for (const c of pg.cells) {
    s += strokeRect(c.x, c.y, c.w, c.h, layout.greys.box, 0.4);
    s += line(c.x + 1, c.baselineY, c.x + c.w - 1, c.baselineY, layout.greys.base, 0.4, null);
    s += line(c.x + 1, c.xHeightY, c.x + c.w - 1, c.xHeightY, layout.greys.xh, 0.35, 1.4);
    if (c.char === '→') {
      s += arrowLabel(c.label.x, c.label.y, layout.greys.label);
    } else {
      s += text(c.label.x, c.label.y, 8, c.char + (c.variant ? ' (2)' : ''), layout.greys.label, false);
    }
  }
  // Fuss
  s += text(76, 285.2, 6.5, 'nachhilfe-mentor.de/tools/handschrift-generator – Foto bleibt auf deinem Gerät', 0.7, false);
  return s;
}

export function templatePdf() {
  const layout = templateLayout();
  const objs = [];               // Strings je Objekt (ohne "n 0 obj" Huelle)
  const nPages = layout.pages.length;
  // Objektnummern: 1 Catalog, 2 Pages, 3 F1, 4 F2, dann je Seite (Page, Content)
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  const kids = [];
  for (let i = 0; i < nPages; i++) kids.push(`${5 + i * 2} 0 R`);
  objs[2] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${nPages} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  for (let i = 0; i < nPages; i++) {
    const content = pageContent(layout, i);
    objs[5 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${f2(PAGE_W * MM)} ${f2(PAGE_H * MM)}] `
      + `/Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`;
    objs[6 + i * 2] = `<< /Length ${content.length} >>\nstream\n${content}endstream`;
  }
  let out = '%PDF-1.4\n%âãÏÓ\n';
  const offsets = [];
  for (let n = 1; n < objs.length; n++) {
    offsets[n] = out.length;
    out += `${n} 0 obj\n${objs[n]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objs.length; n++) out += String(offsets[n]).padStart(10, '0') + ' 00000 n \n';
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R /Info << /Title (Handschrift-Vorlage \\205 Nachhilfe Mentor) >> >>\nstartxref\n${xref}\n%%EOF\n`;
  const bytes = new Uint8Array(out.length);
  for (let i = 0; i < out.length; i++) bytes[i] = out.charCodeAt(i) & 255;
  return bytes;
}
