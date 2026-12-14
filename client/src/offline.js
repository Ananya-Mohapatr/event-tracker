// IndexedDB layer: cached API reads, queued offline operations, and temporary form drafts.
// (localStorage is intentionally not used for financial records.)
const DB_NAME = 'event-tracker';
let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) return reject(new Error('IndexedDB unavailable'));
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('cache');
      db.createObjectStore('outbox', { keyPath: 'op_id' });
      db.createObjectStore('drafts');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
const tx = async (store, mode, fn) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    t.oncomplete = () => resolve(r?.result);
    t.onerror = () => reject(t.error);
  });
};
const safe = (fn, dflt) => async (...a) => { try { return await fn(...a); } catch { return dflt; } };

export const cachePut = safe((key, data) => tx('cache', 'readwrite', (s) => s.put({ data, ts: Date.now() }, key)));
export const cacheGet = safe((key) => tx('cache', 'readonly', (s) => s.get(key)), null);
export const draftPut = safe((key, v) => tx('drafts', 'readwrite', (s) => s.put(v, key)));
export const draftGet = safe((key) => tx('drafts', 'readonly', (s) => s.get(key)), null);
export const draftDel = safe((key) => tx('drafts', 'readwrite', (s) => s.delete(key)));
export const outboxPut = (op) => tx('outbox', 'readwrite', (s) => s.put(op));
export const outboxAll = safe(() => tx('outbox', 'readonly', (s) => s.getAll()), []);
export const outboxDel = safe((id) => tx('outbox', 'readwrite', (s) => s.delete(id)));
export const clearAll = safe(async () => { for (const s of ['cache', 'drafts']) await tx(s, 'readwrite', (st) => st.clear()); });

// ---- tiny pub/sub for sync status ----
const listeners = new Set();
export const onSync = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const emitSync = (s) => listeners.forEach((f) => f(s));

export const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : 'op-' + Date.now() + '-' + Math.random().toString(16).slice(2));
