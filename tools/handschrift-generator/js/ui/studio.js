// "Eigene Schrift erstellen": draw, photo of the template, or import from other apps.
import { DrawPad, CHARSETS } from './drawpad.js';
import { HandSource } from '../engine/handsource.js';
import { layout } from '../engine/layout.js';
import { pathData } from '../export/svg.js';
import { bbox } from '../engine/geom.js';
import { importPenvy } from '../import/penvy.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

function emptyHand(name) {
  return { format: 'nm-handschrift', version: 1, name, source: 'drawn', style: 'print', glyphs: {} };
}

function previewSvg(hand, fallback, text = 'Hallo, schöne Grüße!', mode = 'print') {
  try {
    const res = layout(text, new HandSource(hand, { fallback }), { seed: 5, nat: 0.2, mode, page: [520, 60], margins: [6, 4, 6, 4] });
    let d = '';
    for (const s of res.pages[0].strokes) { const pts = []; for (let k = 0; k < s.pts.length; k += 2) pts.push([s.pts[k], s.pts[k + 1]]); d += pathData(pts); }
    return `<svg viewBox="0 0 300 40" aria-label="Vorschau"><path d="${d}" fill="none" stroke="currentColor" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  } catch { return ''; }
}

export function openStudio({ base, hand = null, fallback = null }) {
  const dlg = $('#hg-studio');
  return new Promise((resolve) => {
    let result = null;
    const work = hand ? JSON.parse(JSON.stringify(hand)) : emptyHand('Meine Schrift');
    let pad = null, items = [], idx = 0;

    const show = (pane) => {
      $$('.hg-st-pane', dlg).forEach((p) => (p.hidden = p.dataset.pane !== pane));
      $$('.hg-st-tabs button', dlg).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === pane || (pane === 'draw-run' && b.dataset.tab === 'draw'))));
    };

    // ----- tabs -----
    $$('.hg-st-tabs button', dlg).forEach((b) => (b.onclick = () => show(b.dataset.tab)));

    // ----- draw: start -----
    $('#hg-st-name', dlg).value = work.name || 'Meine Schrift';
    const startDraw = (setKey) => {
      work.name = $('#hg-st-name', dlg).value.trim().slice(0, 40) || 'Meine Schrift';
      const chars = CHARSETS[setKey].chars;
      const seen = {};
      items = chars.map((ch) => { const v = seen[ch] || 0; seen[ch] = v + 1; return { ch, v }; });
      idx = 0;
      show('draw-run');
      if (!pad) pad = new DrawPad($('#hg-st-canvas', dlg), { onChange: onStrokes });
      requestAnimationFrame(() => { pad.resize(); loadItem(); });
    };
    $$('[data-set]', dlg).forEach((b) => (b.onclick = () => startDraw(b.dataset.set)));

    function onStrokes(strokes) {
      const it = items[idx];
      const vars = work.glyphs[it.ch] || (work.glyphs[it.ch] = []);
      if (strokes.length) {
        const b = bbox(strokes);
        vars[it.v] = { adv: Math.round(b.w + 14), strokes: strokes.map((s) => s.slice()) };
      } else if (vars[it.v]) {
        vars.splice(it.v, 1);
        if (!vars.length) delete work.glyphs[it.ch];
      }
      updatePreview();
    }

    function loadItem() {
      const it = items[idx];
      $('#hg-st-char', dlg).textContent = it.ch;
      $('#hg-st-variant', dlg).textContent = it.v ? `(${it.v + 1}. Variante)` : '';
      $('#hg-st-prog', dlg).textContent = `${idx + 1} / ${items.length}`;
      $('#hg-st-bar', dlg).style.width = `${((idx) / items.length) * 100}%`;
      const v = (work.glyphs[it.ch] || [])[it.v];
      pad.load(v ? v.strokes : []);
      $('#hg-st-back', dlg).disabled = idx === 0;
      $('#hg-st-next', dlg).textContent = idx === items.length - 1 ? 'Fertig' : 'Weiter';
      updatePreview();
    }

    function updatePreview() {
      const n = Object.keys(work.glyphs).length;
      $('#hg-st-preview', dlg).innerHTML = n ? previewSvg(work, fallback) : '<span class="hg-muted">Hier siehst du gleich deine Schrift.</span>';
      $('#hg-st-save', dlg).disabled = n < 5;
    }

    $('#hg-st-undo', dlg).onclick = () => pad.undo();
    $('#hg-st-clear', dlg).onclick = () => pad.clear();
    $('#hg-st-back', dlg).onclick = () => { if (idx > 0) { idx--; loadItem(); } };
    $('#hg-st-skip', dlg).onclick = () => { if (idx < items.length - 1) { idx++; loadItem(); } };
    $('#hg-st-next', dlg).onclick = () => { if (idx < items.length - 1) { idx++; loadItem(); } else finish(); };
    $('#hg-st-save', dlg).onclick = () => finish();

    const onKey = (e) => {
      if ($('[data-pane="draw-run"]', dlg).hidden) return;
      if (e.key === 'Enter' && !e.target.matches('input')) { e.preventDefault(); $('#hg-st-next', dlg).click(); }
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') { e.preventDefault(); pad.undo(); }
    };
    dlg.addEventListener('keydown', onKey);

    function finish() {
      if (Object.keys(work.glyphs).length < 5) return;
      work.name = $('#hg-st-name', dlg).value.trim().slice(0, 40) || work.name;
      work.source = work.source || 'drawn';
      result = work;
      dlg.close();
    }

    // ----- photo -----
    $('#hg-st-template', dlg).onclick = async () => {
      const { templatePdf } = await import('../import/template.js');
      const bytes = await templatePdf();
      const file = new File([bytes], 'Handschrift-Vorlage.pdf', { type: 'application/pdf' });
      const url = URL.createObjectURL(file);
      const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    };
    const photoIn = $('#hg-st-photo', dlg);
    photoIn.onchange = async () => {
      const files = [...photoIn.files];
      if (!files.length) return;
      const st = $('#hg-st-photo-status', dlg);
      st.innerHTML = '<span class="hg-spin"></span> Foto wird ausgewertet …';
      try {
        const { importPhoto } = await import('../import/photo.js');
        let merged = null;
        const notes = [];
        for (const f of files) {
          const { hand: h, report } = await importPhoto(f);
          if (report?.warnings?.length) notes.push(...report.warnings);
          if (!merged) merged = h; else for (const [k, v] of Object.entries(h.glyphs)) (merged.glyphs[k] = merged.glyphs[k] || []).push(...v);
        }
        const n = Object.keys(merged.glyphs).length;
        if (n < 5) throw new Error(notes.length ? notes.join(' ') : 'Auf dem Foto wurden kaum Buchstaben erkannt. Achte darauf, dass alle vier schwarzen Ecken zu sehen sind.');
        merged.name = $('#hg-st-photo-name', dlg).value.trim() || 'Schrift vom Foto';
        merged.source = 'photo';
        st.innerHTML = `<strong>${n} Zeichen erkannt.</strong> ${notes.map(escapeHtml).join(' ')}<div class="hg-st-prev">${previewSvg(merged, fallback)}</div>
          <button type="button" class="hg-btn hg-btn-primary" id="hg-st-photo-save">Schrift speichern</button>`;
        $('#hg-st-photo-save', dlg).onclick = () => { merged.name = $('#hg-st-photo-name', dlg).value.trim() || merged.name; result = merged; dlg.close(); };
      } catch (e) {
        st.innerHTML = `<span class="hg-err">${escapeHtml(e.message)}</span>`;
      }
      photoIn.value = '';
    };

    // ----- import -----
    const fileIn = $('#hg-st-file', dlg);
    const drop = $('#hg-st-drop', dlg);
    const handleFile = async (file) => {
      const st = $('#hg-st-import-status', dlg);
      st.innerHTML = '<span class="hg-spin"></span> Wird importiert …';
      try {
        const name = file.name.toLowerCase();
        let h;
        if (/\.(ttf|otf|woff2?)$/.test(name)) {
          const { importFontFile } = await import('../import/fontfile.js');
          h = await importFontFile(await file.arrayBuffer());
          h.name = file.name.replace(/\.[^.]+$/, '').slice(0, 40);
        } else if (/\.json$/.test(name)) {
          const json = JSON.parse(await file.text());
          if (json.format === 'nm-handschrift') h = validateHand(json);
          else h = importPenvy(json);
          h.name = h.name && h.name !== 'Aus Penvy' ? h.name : file.name.replace(/(\.handschrift)?\.json$/, '').slice(0, 40);
        } else {
          throw new Error('Dieses Dateiformat kenne ich nicht. Erlaubt sind Schriftdateien (.ttf, .otf, .woff), Handschrift-Dateien (.handschrift.json) und Penvy-Exporte (.json).');
        }
        const n = Object.keys(h.glyphs).length;
        st.innerHTML = `<strong>${n} Zeichen importiert.</strong><div class="hg-st-prev">${previewSvg(h, fallback)}</div>
          <button type="button" class="hg-btn hg-btn-primary" id="hg-st-import-save">Schrift speichern</button>`;
        $('#hg-st-import-save', dlg).onclick = () => { result = h; dlg.close(); };
      } catch (e) {
        st.innerHTML = `<span class="hg-err">${escapeHtml(e.message || 'Import fehlgeschlagen.')}</span>`;
      }
    };
    fileIn.onchange = () => { if (fileIn.files[0]) handleFile(fileIn.files[0]); fileIn.value = ''; };
    drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('is-over'); };
    drop.ondragleave = () => drop.classList.remove('is-over');
    drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('is-over'); if (e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); };

    // ----- open / close -----
    $('#hg-st-close', dlg).onclick = () => dlg.close();
    dlg.addEventListener('close', function onClose() {
      dlg.removeEventListener('close', onClose);
      dlg.removeEventListener('keydown', onKey);
      document.documentElement.classList.remove('hg-modal-open');
      resolve(result);
    });
    $('#hg-st-photo-status', dlg).innerHTML = '';
    $('#hg-st-import-status', dlg).innerHTML = '';
    document.documentElement.classList.add('hg-modal-open');
    dlg.showModal();
    if (hand && hand.source === 'drawn') { $('#hg-st-name', dlg).value = hand.name; startDraw(Object.keys(hand.glyphs).some((c) => /[A-Z0-9]/.test(c)) ? 'full' : 'quick'); }
    else if (hand) { $('#hg-st-name', dlg).value = hand.name; startDraw('full'); }
    else show('draw');
  });
}

export function validateHand(json) {
  if (!json || json.format !== 'nm-handschrift' || typeof json.glyphs !== 'object') throw new Error('Das ist keine gültige Handschrift-Datei.');
  const glyphs = {};
  for (const [ch, vars] of Object.entries(json.glyphs)) {
    if ([...ch].length !== 1 || !Array.isArray(vars)) continue;
    const ok = vars.filter((v) => v && Array.isArray(v.strokes)).map((v) => ({
      adv: Number.isFinite(v.adv) ? v.adv : undefined,
      strokes: v.strokes.filter((s) => Array.isArray(s) && s.length >= 2 && s.length % 2 === 0 && s.length < 20000 && s.every(Number.isFinite)),
    })).filter((v) => v.strokes.length).slice(0, 8);
    if (ok.length) glyphs[ch] = ok;
  }
  if (Object.keys(glyphs).length < 3) throw new Error('Die Handschrift-Datei enthält zu wenige Zeichen.');
  return { format: 'nm-handschrift', version: 1, name: String(json.name || 'Importierte Schrift').slice(0, 40), source: json.source || 'file', style: json.style || 'print', glyphs };
}

function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
