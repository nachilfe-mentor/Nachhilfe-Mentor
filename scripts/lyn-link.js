// Seiten hinter den Lyn-Links (/einladung/, /familie/, /empfehlung/, /falle/).
// Liest den Code aus der Adresse, prüft ihn streng und zeigt ihn an.
// Keine Anfragen, kein Speichern, keine Cookies, kein Tracking.
// Werte kommen nur per textContent und in den Link "In Lyn öffnen" auf die Seite.
(function () {
  'use strict';

  // Gleiche Regeln wie in der App (lib/services/app_link.dart):
  // Code: 6 Zeichen ohne 0, O, 1, I, L. Groß und klein, Leerzeichen und
  // Bindestriche sind egal. Genau ein Wert, sonst ist der Link nicht eindeutig.
  var CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$/;
  var TRAP_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,31}$/;

  var body = document.body;
  var host = body.getAttribute('data-host');
  var isTrap = body.getAttribute('data-kind') === 'trap';

  function byId(id) { return document.getElementById(id); }

  function single(name) {
    var values = new URLSearchParams(window.location.search).getAll(name);
    return values.length === 1 ? values[0] : null;
  }

  function readCode(raw) {
    if (raw === null || raw.length > 32) return null;
    var compact = raw.replace(/[\s-]/g, '');
    // Vor dem Großschreiben nur ASCII zulassen (sonst würde z. B. "ſ" zu "S").
    if (!/^[A-Za-z0-9]{6}$/.test(compact)) return null;
    var code = compact.toUpperCase();
    return CODE_RE.test(code) ? code : null;
  }

  function showError() {
    var title = byId('ll-title');
    title.textContent = 'Link unvollständig';
    document.title = 'Link unvollständig | Lyn';
    byId('ll-lead').hidden = true;
    byId('ll-error').hidden = false;
  }

  // Der Knopf in die App wird zur Hauptaktion, der App Store rückt darunter.
  function offerOpen(href) {
    var open = byId('ll-open');
    open.setAttribute('href', href);
    open.hidden = false;
    byId('ll-store').classList.remove('btn-primary');
    byId('ll-help').textContent = 'Der Knopf tut nichts?';
  }

  if (isTrap) {
    var trap = single('f');
    if (trap === null || !TRAP_RE.test(trap)) {
      byId('ll-valid').hidden = true;
      showError();
      return;
    }
    offerOpen('nachhilfementor://' + host + '?f=' + encodeURIComponent(trap));
    return;
  }

  var code = readCode(single('c'));
  if (code === null) {
    showError();
    return;
  }

  var codeEl = byId('ll-code');
  var copy = byId('ll-copy');
  var status = byId('ll-copy-status');
  codeEl.textContent = code;
  byId('ll-code-box').hidden = false;
  offerOpen('nachhilfementor://' + host + '?c=' + code);

  function copied() {
    copy.textContent = 'Kopiert';
    status.textContent = 'Code kopiert';
  }

  // Ohne Zwischenablage-Recht bleibt der Code markiert, zum Kopieren von Hand.
  function selectCode() {
    var range = document.createRange();
    range.selectNodeContents(codeEl);
    var selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    if (ok) {
      copied();
    } else {
      status.textContent = 'Code ist markiert. Bitte von Hand kopieren.';
    }
  }

  copy.addEventListener('click', function () {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(code).then(copied, selectCode);
    } else {
      selectCode();
    }
  });
})();
