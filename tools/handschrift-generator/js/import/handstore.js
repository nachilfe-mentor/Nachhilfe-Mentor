// Handschriften speichern (IndexedDB) und als `.handschrift.json` aus-/einlesen.
//   listHands() / getHand(id) / putHand(hand, id?) / deleteHand(id)
//   exportHandFile(hand) -> Blob;  handFileName(hand) -> string
//   importHandFile(file) -> Hand  (wirft HandFormatError mit deutscher Meldung)
//   validateHand(obj) -> bereinigte Hand (oder HandFormatError)

const DB_NAME = 'nm-handschrift';
const STORE = 'hands';
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_VARIANTS = 12;
const MAX_STROKES = 64;
const MAX_POINTS_TOTAL = 400000;
const COORD_LIMIT = 2000;
const SOURCES = ['drawn', 'photo', 'font', 'penvy', 'builtin'];
const STYLES = ['print', 'mixed', 'cursive'];

export class HandFormatError extends Error {
  constructor(msg) { super(msg); this.name = 'HandFormatError'; }
}

// ------------------------------------------------------------------ Validierung

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function validateHand(obj) {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new HandFormatError('Das ist keine Handschrift-Datei (kein JSON-Objekt).');
  }
  if (obj.format !== 'nm-handschrift') {
    throw new HandFormatError('Das ist keine Handschrift-Datei von Nachhilfe Mentor (Feld "format" fehlt oder ist falsch).');
  }
  if (!isNum(obj.version) || obj.version < 1) {
    throw new HandFormatError('Die Handschrift-Datei hat keine gueltige Versionsnummer.');
  }
  if (obj.version > 1) {
    throw new HandFormatError(`Diese Handschrift wurde mit einer neueren Version erstellt (Version ${obj.version}). Bitte die Seite aktualisieren.`);
  }
  if (obj.glyphs === null || typeof obj.glyphs !== 'object' || Array.isArray(obj.glyphs)) {
    throw new HandFormatError('Die Handschrift-Datei enthaelt keine Zeichen ("glyphs" fehlt).');
  }
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim().slice(0, 80) : 'Meine Schrift';
  const source = SOURCES.includes(obj.source) ? obj.source : 'drawn';
  const style = STYLES.includes(obj.style) ? obj.style : 'print';
  const glyphs = {};
  let nChars = 0, nPoints = 0;
  for (const key of Object.keys(obj.glyphs)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new HandFormatError('Die Handschrift-Datei enthaelt ungueltige Zeichen-Schluessel.');
    }
    if (Array.from(key).length !== 1) {
      throw new HandFormatError(`Ungueltiger Zeichen-Schluessel "${key.slice(0, 10)}": erwartet wird genau ein Zeichen.`);
    }
    const variants = obj.glyphs[key];
    if (!Array.isArray(variants) || variants.length < 1 || variants.length > MAX_VARIANTS) {
      throw new HandFormatError(`Zeichen "${key}": erwartet werden 1 bis ${MAX_VARIANTS} Varianten.`);
    }
    const outV = [];
    variants.forEach((v, vi) => {
      const where = `Zeichen "${key}", Variante ${vi + 1}`;
      if (v === null || typeof v !== 'object') throw new HandFormatError(`${where}: kein Objekt.`);
      if (!isNum(v.adv) || v.adv < 0 || v.adv > COORD_LIMIT) throw new HandFormatError(`${where}: "adv" fehlt oder ist keine gueltige Zahl.`);
      if (!Array.isArray(v.strokes) || v.strokes.length > MAX_STROKES) throw new HandFormatError(`${where}: "strokes" fehlt oder ist zu lang.`);
      const strokes = v.strokes.map((s, si) => {
        if (!Array.isArray(s) || s.length < 2 || s.length % 2 !== 0) {
          throw new HandFormatError(`${where}, Strich ${si + 1}: erwartet wird eine gerade Anzahl Zahlen (x,y,x,y,...).`);
        }
        nPoints += s.length / 2;
        if (nPoints > MAX_POINTS_TOTAL) throw new HandFormatError('Die Handschrift-Datei ist zu gross (zu viele Punkte).');
        for (let i = 0; i < s.length; i++) {
          if (!isNum(s[i]) || Math.abs(s[i]) > COORD_LIMIT) {
            throw new HandFormatError(`${where}, Strich ${si + 1}: ungueltiger Koordinatenwert.`);
          }
        }
        return s.slice();
      });
      const nv = { adv: v.adv, strokes };
      for (const f of ['entry', 'exit']) {
        if (v[f] != null) {
          if (!Array.isArray(v[f]) || v[f].length !== 2 || !isNum(v[f][0]) || !isNum(v[f][1])) {
            throw new HandFormatError(`${where}: "${f}" muss [x,y] sein.`);
          }
          nv[f] = [v[f][0], v[f][1]];
        }
      }
      outV.push(nv);
    });
    glyphs[key] = outV;
    nChars++;
  }
  if (nChars === 0) throw new HandFormatError('Die Handschrift-Datei enthaelt kein einziges Zeichen.');
  return { format: 'nm-handschrift', version: 1, name, source, style, glyphs };
}

// ------------------------------------------------------------------ Dateien

export function handFileName(hand) {
  const base = String(hand && hand.name ? hand.name : 'handschrift').normalize('NFKD')
    .replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9 _-]+/g, '').trim().replace(/\s+/g, '-').slice(0, 48) || 'handschrift';
  return `${base}.handschrift.json`;
}

export function exportHandFile(hand) {
  const clean = validateHand(hand);
  return new Blob([JSON.stringify(clean)], { type: 'application/json' });
}

export async function importHandFile(file) {
  if (!file || typeof file.size !== 'number') throw new HandFormatError('Keine Datei ausgewaehlt.');
  if (file.size === 0) throw new HandFormatError('Die Datei ist leer.');
  if (file.size > MAX_FILE_BYTES) throw new HandFormatError('Die Datei ist zu gross (mehr als 25 MB). Das ist keine Handschrift-Datei.');
  let text;
  try { text = typeof file.text === 'function' ? await file.text() : await new Response(file).text(); }
  catch (e) { throw new HandFormatError('Die Datei konnte nicht gelesen werden.'); }
  let obj;
  try { obj = JSON.parse(text); }
  catch (e) { throw new HandFormatError('Die Datei ist kein gueltiges JSON und damit keine Handschrift-Datei.'); }
  return validateHand(obj);
}

// ------------------------------------------------------------------ Speicher (IndexedDB, Rueckfall: Arbeitsspeicher)

const mem = new Map();
let dbPromise = null;
let memoryMode = false;

function openDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') { memoryMode = true; resolve(null); return; }
    let req;
    try { req = indexedDB.open(DB_NAME, 1); } catch (e) { memoryMode = true; resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => { memoryMode = true; resolve(null); };
    req.onblocked = () => { memoryMode = true; resolve(null); };
  });
  return dbPromise;
}

function tx(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    const r = fn(store);
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error || new Error('Speicherfehler'));
    t.onabort = () => reject(t.error || new Error('Speichern abgebrochen'));
  });
}

function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/** 'indexeddb' oder 'memory' (z. B. privater Modus ohne IndexedDB). */
export async function storageMode() { await openDb(); return memoryMode ? 'memory' : 'indexeddb'; }

export async function listHands() {
  const db = await openDb();
  let rows;
  if (db) rows = await tx(db, 'readonly', (s) => s.getAll());
  else rows = [...mem.values()];
  return (rows || []).map(r => ({
    id: r.id, name: r.name, source: r.source, style: r.style, updated: r.updated, glyphCount: r.glyphCount,
  })).sort((a, b) => b.updated - a.updated);
}

export async function getHand(id) {
  const db = await openDb();
  const row = db ? await tx(db, 'readonly', (s) => s.get(id)) : mem.get(id);
  return row ? row.hand : null;
}

/** Speichert (oder ersetzt, wenn id gegeben). Rueckgabe: id. */
export async function putHand(hand, id) {
  const clean = validateHand(hand);
  const row = {
    id: id || newId(), name: clean.name, source: clean.source, style: clean.style,
    updated: Date.now(), glyphCount: Object.keys(clean.glyphs).length, hand: clean,
  };
  const db = await openDb();
  if (db) await tx(db, 'readwrite', (s) => s.put(row)); else mem.set(row.id, row);
  return row.id;
}

export async function deleteHand(id) {
  const db = await openDb();
  if (db) await tx(db, 'readwrite', (s) => s.delete(id)); else mem.delete(id);
}
