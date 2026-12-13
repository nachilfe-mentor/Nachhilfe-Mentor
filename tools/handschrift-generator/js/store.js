// Local persistence. Everything stays on the device (localStorage, IndexedDB fallback for big hands).

const KEY_STATE = 'hg-state-v1';
const KEY_HANDS = 'hg-hands-v1';
const DB = 'hg-db', STORE = 'hands';

export function loadState() {
  try { return JSON.parse(localStorage.getItem(KEY_STATE)) || {}; } catch { return {}; }
}
export function saveState(s) {
  try { localStorage.setItem(KEY_STATE, JSON.stringify(s)); } catch { /* private mode or full */ }
}

function idb() {
  return new Promise((res, rej) => {
    if (!('indexedDB' in globalThis)) return rej(new Error('no idb'));
    const rq = indexedDB.open(DB, 1);
    rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
    rq.onsuccess = () => res(rq.result);
    rq.onerror = () => rej(rq.error);
  });
}
async function idbDo(mode, fn) {
  const db = await idb();
  return new Promise((res, rej) => {
    const tx = db.transaction(STORE, mode);
    const out = fn(tx.objectStore(STORE));
    tx.oncomplete = () => res(out && 'result' in out ? out.result : undefined);
    tx.onerror = () => rej(tx.error);
  });
}

export async function listHands() {
  try {
    const db = await idb();
    return await new Promise((res, rej) => {
      const out = [];
      const tx = db.transaction(STORE, 'readonly');
      const cur = tx.objectStore(STORE).openCursor();
      cur.onsuccess = () => { const c = cur.result; if (c) { out.push(c.value); c.continue(); } };
      tx.oncomplete = () => res(out.sort((a, b) => (b.updated || 0) - (a.updated || 0)));
      tx.onerror = () => rej(tx.error);
    });
  } catch {
    try { return Object.values(JSON.parse(localStorage.getItem(KEY_HANDS)) || {}); } catch { return []; }
  }
}

export async function putHand(hand) {
  if (!hand.id) hand.id = 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  hand.updated = Date.now();
  try { await idbDo('readwrite', (st) => st.put(hand, hand.id)); }
  catch {
    const all = JSON.parse(localStorage.getItem(KEY_HANDS) || '{}');
    all[hand.id] = hand;
    localStorage.setItem(KEY_HANDS, JSON.stringify(all));
  }
  return hand;
}

export async function deleteHand(id) {
  try { await idbDo('readwrite', (st) => st.delete(id)); }
  catch {
    const all = JSON.parse(localStorage.getItem(KEY_HANDS) || '{}');
    delete all[id];
    localStorage.setItem(KEY_HANDS, JSON.stringify(all));
  }
}
