// Handschrift-Generator: UI controller.
import { layout } from './engine/layout.js';
import { HandSource, beautify } from './engine/handsource.js';
import { ShapedSource } from './engine/shapedsource.js';
import { titleFrom } from './engine/markdown.js';
import { pathData, paperSvg } from './export/svg.js';
import { loadState, saveState, listHands, putHand, deleteHand } from './store.js';
import { openStudio } from './ui/studio.js';

const BASE = new URL('../', import.meta.url).href;
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const COLORS = {
  schwarz: { name: 'Schwarz', rgb: [0.1, 0.1, 0.13] },
  blau: { name: 'Blau', rgb: [0.11, 0.25, 0.68] },
  rot: { name: 'Rot', rgb: [0.78, 0.13, 0.16] },
  gruen: { name: 'Grün', rgb: [0.06, 0.5, 0.3] },
};
const STYLE_NAMES = { print: 'Druckschrift', mixed: 'Gemischt', cursive: 'Schreibschrift' };

const EXAMPLE = `# Photosynthese

**Definition:** Pflanzen wandeln mit Licht Wasser und Kohlenstoffdioxid in Traubenzucker und Sauerstoff um.

## Was man braucht
- Licht (Energie)
- Wasser aus den Wurzeln
- CO2 aus der Luft

Wortgleichung: Wasser + Kohlenstoffdioxid → Traubenzucker + Sauerstoff`;

const state = Object.assign({
  text: EXAMPLE, style: 'print', font: 'de-grund', nat: 0.35, pretty: false, size: 1,
  paper: 'blank', color: 'blau', hcolor: 'blau', seed: 7,
}, loadState());

let fonts = [];          // built-in font index
let hands = [];          // own hands
const sources = new Map();
let current = null;      // last layout result
let renderToken = 0;
const fileCache = new Map();

// ---------- sources ----------
async function builtin(id) {
  if (!sources.has(id)) sources.set(id, ShapedSource.load(BASE, id));
  return sources.get(id);
}

async function activeSource() {
  if (state.font.startsWith('own:')) {
    const hand = hands.find((h) => 'own:' + h.id === state.font);
    if (hand) {
      let fb = null;
      try { fb = await builtin(fonts.find((f) => f.style === 'print')?.id || 'de-grund'); } catch { /* fallback optional */ }
      const h = state.pretty ? beautify(hand, 0.8) : hand;
      return new HandSource(h, { fallback: fb });
    }
    state.font = fonts[0]?.id || 'de-grund';
  }
  return builtin(state.font);
}

function layoutOpts() {
  const own = state.font.startsWith('own:');
  return {
    seed: state.seed, size: state.size, paper: state.paper, mode: own ? state.style : undefined,
    nat: state.pretty ? Math.min(state.nat, 0.12) : state.nat,
  };
}

// ---------- render ----------
async function render() {
  const token = ++renderToken;
  saveState(state);
  fileCache.clear();
  const pagesEl = $('#hg-pages');
  if (!state.text.trim()) {
    current = null;
    pagesEl.innerHTML = '<div class="hg-empty">Schreib links deinen Text, hier erscheint er sofort in Handschrift.</div>';
    updateMeta();
    return;
  }
  pagesEl.classList.add('is-busy');
  let src;
  try { src = await activeSource(); }
  catch (e) { pagesEl.classList.remove('is-busy'); toast('Schrift konnte nicht geladen werden: ' + e.message, 'error'); return; }
  if (token !== renderToken) return;
  const t0 = performance.now();
  const res = layout(state.text, src, layoutOpts());
  current = res;
  const [W, H] = res.size;
  const tc = COLORS[state.color].rgb, hc = COLORS[state.hcolor].rgb;
  const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(',')})`;
  pagesEl.innerHTML = res.pages.map((pg, i) => {
    let dt = '', dh = '';
    for (const s of pg.strokes) {
      const pts = [];
      for (let k = 0; k < s.pts.length; k += 2) pts.push([s.pts[k], s.pts[k + 1]]);
      if (s.role === 'heading') dh += pathData(pts); else dt += pathData(pts);
    }
    return `<figure class="hg-sheet"><svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Seite ${i + 1} in Handschrift">` +
      `<rect width="${W}" height="${H}" fill="#fff"/>${paperSvg(state.paper, W, H)}` +
      `<path d="${dt}" fill="none" stroke="${css(tc)}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<path d="${dh}" fill="none" stroke="${css(hc)}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>` +
      `</svg><figcaption>Seite ${i + 1} von ${res.pages.length}</figcaption></figure>`;
  }).join('');
  pagesEl.classList.remove('is-busy');
  pagesEl.dataset.ms = Math.round(performance.now() - t0);
  updateMeta();
}

function updateMeta() {
  const n = current ? current.pages.length : 0;
  $('#hg-pagecount').textContent = n ? `${n} ${n === 1 ? 'Seite' : 'Seiten'}` : '';
  $$('.hg-export button').forEach((b) => (b.disabled = !n));
}

let timer = 0;
const schedule = (ms = 220) => { clearTimeout(timer); timer = setTimeout(render, ms); };

// ---------- export ----------
function exportDoc() {
  const tc = COLORS[state.color].rgb, hc = COLORS[state.hcolor].rgb;
  const [W, H] = current.size;
  return {
    title: titleFrom(state.text), paper: state.paper,
    pages: current.pages.map((pg) => ({
      width: W, height: H,
      strokes: pg.strokes.map((s) => {
        const points = [];
        for (let k = 0; k < s.pts.length; k += 2) points.push([s.pts[k], s.pts[k + 1]]);
        const head = s.role === 'heading';
        return { points, color: [...(head ? hc : tc), 1], width: head ? 1.25 : 1.1 };
      }),
    })),
  };
}

const FORMATS = {
  goodnotes: { ext: 'goodnotes', mime: 'application/octet-stream', label: 'Goodnotes', mod: './export/goodnotes.js', fn: 'writeGoodnotes' },
  notability: { ext: 'note', mime: 'application/octet-stream', label: 'Notability', mod: './export/notability.js', fn: 'writeNotability' },
  pdf: { ext: 'pdf', mime: 'application/pdf', label: 'PDF', mod: './export/pdf.js', fn: 'writePdf' },
  xopp: { ext: 'xopp', mime: 'application/x-xopp', label: 'Xournal++', mod: './export/xopp.js', fn: 'writeXopp' },
  svg: { ext: 'svg', mime: 'image/svg+xml', label: 'SVG' },
};

function safeName(s) { return (s || 'Handschrift').replace(/[\\/:*?"<>|#]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 60) || 'Handschrift'; }

async function buildFile(fmt) {
  if (fileCache.has(fmt)) return fileCache.get(fmt);
  const F = FORMATS[fmt];
  const doc = exportDoc();
  let bytes;
  if (fmt === 'svg') {
    const { writeSvg } = await import('./export/svg.js');
    const svgs = doc.pages.map((p) => writeSvg(p, { paper: state.paper }));
    bytes = new TextEncoder().encode(svgs[0]);
  } else {
    const mod = await import(F.mod);
    bytes = await mod[F.fn](doc);
  }
  const file = new File([bytes], `${safeName(doc.title)}.${F.ext}`, { type: F.mime });
  fileCache.set(fmt, file);
  return file;
}

const isTouchApple = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canShareFiles = (file) => !!(navigator.canShare && navigator.share && navigator.canShare({ files: [file] }));

function download(file) {
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

async function doExport(fmt, btn) {
  if (!current) return;
  const F = FORMATS[fmt];
  btn?.classList.add('is-busy');
  let file;
  try { file = await buildFile(fmt); }
  catch (e) { btn?.classList.remove('is-busy'); console.error(e); toast(`${F.label}-Datei konnte nicht erstellt werden: ${e.message}`, 'error'); return; }
  btn?.classList.remove('is-busy');
  const mobile = isTouchApple() || /Android/.test(navigator.userAgent);
  if (mobile && canShareFiles(file)) {
    try {
      await navigator.share({ files: [file], title: file.name });
      track('export', fmt);
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
      // Safari may refuse share after an async step: offer a second tap that shares instantly
      return offerShare(file, fmt);
    }
  }
  download(file);
  track('export', fmt);
  toast(hintFor(fmt), 'ok', 9000);
}

function offerShare(file, fmt) {
  const bar = $('#hg-ready');
  bar.hidden = false;
  $('#hg-ready-name').textContent = file.name;
  const go = $('#hg-ready-go');
  go.onclick = async () => {
    try { await navigator.share({ files: [file], title: file.name }); bar.hidden = true; track('export', fmt); }
    catch (e) { if (e.name !== 'AbortError') { download(file); bar.hidden = true; } }
  };
}

function hintFor(fmt) {
  const ipad = isTouchApple();
  switch (fmt) {
    case 'goodnotes': return ipad ? 'Fertig. Wähle im Teilen-Menü „Goodnotes“ (ggf. unter „Mehr“).' : 'Datei geladen. Doppelklick auf die .goodnotes-Datei öffnet sie in Goodnotes, oder in Goodnotes: Neu > Importieren.';
    case 'notability': return 'Datei geladen. In Notability: Importieren > Datei wählen, oder die .note-Datei doppelklicken.';
    case 'pdf': return 'PDF geladen. Funktioniert in jeder App: OneNote, Noteshelf, CollaNote, Notizen, Word, Druck.';
    case 'xopp': return 'Datei geladen. In Xournal++ oder Saber öffnen.';
    default: return 'Datei geladen.';
  }
}

async function copyImage(btn) {
  if (!current) return;
  const { writePng } = await import('./export/svg.js');
  const doc = exportDoc();
  const page = doc.pages[0];
  try {
    if (navigator.clipboard && window.ClipboardItem) {
      // pass a promise so Safari keeps the user gesture
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': writePng(page, { scale: 3 }) })]);
      toast(doc.pages.length > 1 ? 'Seite 1 als Bild kopiert. In jeder App einfügen.' : 'Als Bild kopiert. In jeder App einfügen (z. B. Goodnotes, Word, OneNote).', 'ok');
      track('export', 'png-copy');
      return;
    }
    throw new Error('no clipboard');
  } catch {
    const blob = await writePng(page, { scale: 3 });
    download(new File([blob], safeName(doc.title) + '.png', { type: 'image/png' }));
    toast('Bild als PNG geladen (transparenter Hintergrund).', 'ok');
  }
}

// ---------- font chooser ----------
async function renderFontList() {
  const wrap = $('#hg-fonts');
  const list = fonts.filter((f) => f.style === state.style);
  const own = hands.map((h) => ({ id: 'own:' + h.id, name: h.name || 'Meine Schrift', own: true, hand: h }));
  const card = (f) => `<button type="button" class="hg-font${state.font === f.id ? ' is-on' : ''}" data-font="${f.id}" aria-pressed="${state.font === f.id}">
      <span class="hg-font-sample" data-sample="${f.id}"></span>
      <span class="hg-font-name">${escapeHtml(f.name)}</span>
      ${f.own ? `<span class="hg-font-menu" data-menu="${f.id}" role="button" tabindex="0" aria-label="Optionen für ${escapeHtml(f.name)}">⋯</span>` : ''}
    </button>`;
  wrap.innerHTML = list.map(card).join('') +
    (own.length ? `<div class="hg-fonts-sep">Meine Schriften</div>` + own.map(card).join('') : '') +
    `<button type="button" class="hg-font hg-font-add" id="hg-add-font"><span class="hg-plus">+</span><span class="hg-font-name">Eigene Schrift erstellen</span></button>`;
  $$('.hg-font[data-font]', wrap).forEach((b) => b.addEventListener('click', (e) => {
    if (e.target.closest('[data-menu]')) return;
    state.font = b.dataset.font;
    const f = fonts.find((x) => x.id === state.font);
    if (f && f.style !== state.style) state.style = f.style;
    syncControls(); renderFontList(); render();
  }));
  $$('[data-menu]', wrap).forEach((m) => m.addEventListener('click', (e) => { e.stopPropagation(); handMenu(m.dataset.menu.slice(4), m); }));
  $('#hg-add-font').addEventListener('click', () => startStudio());
  for (const f of [...list, ...own]) sample(f);
}

const sampleCache = new Map();
async function sample(f) {
  const el = $(`[data-sample="${CSS.escape(f.id)}"]`);
  if (!el) return;
  const key = f.id + '|' + (f.own ? f.hand.updated : '') + '|' + state.style;
  if (sampleCache.has(key)) { el.innerHTML = sampleCache.get(key); return; }
  try {
    const src = f.own ? new HandSource(f.hand, { fallback: await builtin(fonts.find((x) => x.style === 'print')?.id || 'de-grund').catch(() => null) }) : await builtin(f.id);
    const res = layout('Hallo Schule', src, { seed: 3, nat: 0.2, mode: f.own ? state.style : undefined, page: [300, 60], margins: [6, 4, 4, 4] });
    const pg = res.pages[0];
    let d = '';
    for (const s of pg.strokes) { const pts = []; for (let k = 0; k < s.pts.length; k += 2) pts.push([s.pts[k], s.pts[k + 1]]); d += pathData(pts); }
    const svg = `<svg viewBox="0 0 150 34" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    sampleCache.set(key, svg);
    const el2 = $(`[data-sample="${CSS.escape(f.id)}"]`);
    if (el2) el2.innerHTML = svg;
  } catch { el.textContent = 'Aa'; }
}

function handMenu(id, anchor) {
  const hand = hands.find((h) => h.id === id);
  if (!hand) return;
  const menu = $('#hg-menu');
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  menu.style.top = `${r.bottom + window.scrollY + 4}px`;
  menu.style.left = `${Math.max(8, r.right + window.scrollX - 200)}px`;
  menu.onclick = async (e) => {
    const act = e.target.closest('button')?.dataset.act;
    menu.hidden = true;
    if (act === 'edit') startStudio(hand);
    if (act === 'rename') {
      const n = prompt('Neuer Name für die Schrift:', hand.name || '');
      if (n && n.trim()) { hand.name = n.trim().slice(0, 40); await putHand(hand); await refreshHands(); }
    }
    if (act === 'export') {
      const blob = new File([JSON.stringify({ ...hand, id: undefined, updated: undefined })], `${safeName(hand.name)}.handschrift.json`, { type: 'application/json' });
      if (isTouchApple() && canShareFiles(blob)) navigator.share({ files: [blob] }).catch(() => download(blob)); else download(blob);
    }
    if (act === 'delete' && confirm(`„${hand.name}“ wirklich löschen? Das lässt sich nicht rückgängig machen.`)) {
      await deleteHand(id);
      if (state.font === 'own:' + id) state.font = fonts[0]?.id;
      await refreshHands(); render();
    }
  };
  setTimeout(() => document.addEventListener('click', function close(ev) { if (!menu.contains(ev.target)) { menu.hidden = true; document.removeEventListener('click', close); } }), 0);
}

async function refreshHands() { hands = await listHands(); renderFontList(); }

async function startStudio(hand) {
  const saved = await openStudio({ base: BASE, hand, fallback: await builtin(fonts.find((f) => f.style === 'print')?.id || 'de-grund').catch(() => null) });
  if (saved) {
    await putHand(saved);
    hands = await listHands();
    state.font = 'own:' + saved.id;
    syncControls(); renderFontList(); render();
    try { await navigator.storage?.persist?.(); } catch { /* optional */ }
    toast(`„${saved.name}“ gespeichert, nur auf diesem Gerät. Tipp: Über ⋯ › „Als Datei teilen“ sicherst du sie. Safari löscht Webseiten-Daten nach 7 Tagen ohne Besuch.`, 'ok', 12000);
    track('font_created', saved.source);
  }
}

// ---------- controls ----------
function press(b, on) { b.setAttribute('aria-pressed', String(on)); b.classList.toggle('is-on', on); }
function syncControls() {
  $$('#hg-style button').forEach((b) => press(b, b.dataset.style === state.style));
  $('#hg-text').value !== state.text && ($('#hg-text').value = state.text);
  $('#hg-pretty').checked = state.pretty;
  $('#hg-nat').value = state.nat;
  $('#hg-size').value = state.size;
  $$('#hg-paper button').forEach((b) => press(b, b.dataset.paper === state.paper));
  $$('#hg-color button').forEach((b) => press(b, b.dataset.color === state.color));
  $$('#hg-hcolor button').forEach((b) => press(b, b.dataset.color === state.hcolor));
  const own = state.font.startsWith('own:');
  $('#hg-style-note').textContent = own ? 'Bei deiner eigenen Schrift werden die Buchstaben automatisch passend verbunden.' : '';
}

function bind() {
  const ta = $('#hg-text');
  ta.value = state.text;
  ta.addEventListener('input', () => { state.text = ta.value; schedule(); });
  $$('#hg-style button').forEach((b) => b.addEventListener('click', () => {
    state.style = b.dataset.style;
    if (!state.font.startsWith('own:')) {
      const f = fonts.find((x) => x.style === state.style);
      if (f) state.font = f.id;
    }
    syncControls(); renderFontList(); render();
  }));
  $('#hg-pretty').addEventListener('change', (e) => { state.pretty = e.target.checked; render(); });
  $('#hg-nat').addEventListener('input', (e) => { state.nat = +e.target.value; schedule(120); });
  $('#hg-size').addEventListener('input', (e) => { state.size = +e.target.value; schedule(120); });
  $$('#hg-paper button').forEach((b) => b.addEventListener('click', () => { state.paper = b.dataset.paper; syncControls(); render(); }));
  $$('#hg-color button').forEach((b) => b.addEventListener('click', () => { state.color = b.dataset.color; syncControls(); render(); }));
  $$('#hg-hcolor button').forEach((b) => b.addEventListener('click', () => { state.hcolor = b.dataset.color; syncControls(); render(); }));
  $('#hg-reroll').addEventListener('click', () => { state.seed = (state.seed * 7 + 13) % 100000; render(); });
  $('#hg-example').addEventListener('click', () => { state.text = EXAMPLE; ta.value = EXAMPLE; render(); });
  $('#hg-clear').addEventListener('click', () => { state.text = ''; ta.value = ''; ta.focus(); render(); });
  $$('.hg-export [data-fmt]').forEach((b) => b.addEventListener('click', () => doExport(b.dataset.fmt, b)));
  $('#hg-copy').addEventListener('click', (e) => copyImage(e.currentTarget));
  $('#hg-ready-close').addEventListener('click', () => ($('#hg-ready').hidden = true));
  $$('[data-open-studio]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); $('#tool').scrollIntoView({ behavior: 'smooth' }); startStudio(); }));
}

// ---------- helpers ----------
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

let toastTimer = 0;
export function toast(msg, kind = 'ok', ms = 5000) {
  const t = $('#hg-toast');
  t.textContent = msg;
  t.dataset.kind = kind;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

function track(event, detail) {
  try { if (typeof window.gtag === 'function') window.gtag('event', 'handschrift_' + event, { detail }); } catch { /* analytics optional */ }
}

// ---------- boot ----------
async function boot() {
  if (typeof HTMLDialogElement === 'undefined' || !HTMLDialogElement.prototype.showModal) {
    $('#hg-pages').innerHTML = '<div class="hg-empty">Dein Browser ist zu alt für den Handschrift-Generator. Bitte aktualisiere auf iPadOS/iOS 15.4 oder neuer, oder nutze einen aktuellen Chrome, Edge oder Firefox.</div>';
    return;
  }
  bind();
  try { fonts = await fetch(BASE + 'data/fonts/index.json').then((r) => r.json()); }
  catch { fonts = []; toast('Schriftliste konnte nicht geladen werden.', 'error'); }
  hands = await listHands();
  if (!state.font.startsWith('own:') && !fonts.some((f) => f.id === state.font)) state.font = fonts.find((f) => f.style === state.style)?.id || fonts[0]?.id;
  syncControls();
  await renderFontList();
  await render();
  document.documentElement.classList.add('hg-booted');
}

boot();
