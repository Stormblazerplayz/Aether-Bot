// Persist generated meshes so history survives a refresh. Structured-clone
// into IndexedDB — vertices/indices are the real engine parts, not placeholders.
// Cap: at most 16 runs and ~20MB so a 135-part scene cannot fill the disk.

const DB_NAME = 'forge3d';
const DB_VER = 1;
const STORE = 'history';
const MAX = 16;
export const MAX_BYTES = 20 * 1024 * 1024;

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const os = db.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
        os.createIndex('t', 't');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function entryBytes(entry) {
  try {
    const s = JSON.stringify(entry);
    return typeof Blob !== 'undefined' ? new Blob([s]).size : s.length;
  } catch { return 0; }
}

/** Oldest-first drop until under the count and ~20MB caps. Always keep the newest row. */
export function survivorsToKeep(rows, maxCount = MAX, maxBytes = MAX_BYTES) {
  const sorted = [...rows].sort((a, b) => (a.t || 0) - (b.t || 0));
  let total = sorted.reduce((n, r) => n + entryBytes(r), 0);
  while (sorted.length > 1 && (sorted.length > maxCount || total > maxBytes)) {
    const oldest = sorted.shift();
    total -= entryBytes(oldest);
  }
  return { keep: sorted, bytes: total };
}

export async function historySave(entry) {
  const db = await openDb();
  const { id: _id, ...safe } = entry || {};
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.objectStore(STORE).add(safe);
  });
  await historyPrune(db);
}

export async function historyAll() {
  const db = await openDb();
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  return rows.sort((a, b) => (b.t || 0) - (a.t || 0)).slice(0, MAX);
}

export async function historyStats() {
  const rows = await historyAll();
  const bytes = rows.reduce((n, r) => n + entryBytes(r), 0);
  return { count: rows.length, bytes, maxBytes: MAX_BYTES };
}

export function formatBytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export async function historyClear() {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    tx.objectStore(STORE).clear();
  });
}

async function historyPrune(db) {
  const rows = await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve(req.result || []);
    req.onerror = () => reject(req.error);
  });
  const ids = new Set(rows.map(r => r.id));
  const { keep } = survivorsToKeep(rows);
  const keepIds = new Set(keep.map(r => r.id));
  const drop = rows.filter(r => r.id != null && ids.has(r.id) && !keepIds.has(r.id));
  if (!drop.length) return;
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
    const os = tx.objectStore(STORE);
    for (const r of drop) if (r.id != null) os.delete(r.id);
  });
}
