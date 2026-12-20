// Songs stay on the device (IndexedDB). Falls back to memory if storage is blocked.
const mem = new Map();
let dbp;
const db = () => dbp ??= new Promise(res => {
  try {
    const r = indexedDB.open('twinjack', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('files'); r.result.createObjectStore('meta'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => res(null);
  } catch { res(null); }
});
const tx = async (store, mode, fn) => {
  const d = await db(); if (!d) return undefined;
  return new Promise(res => {
    try {
      const t = d.transaction(store, mode), q = fn(t.objectStore(store));
      t.oncomplete = () => res(q?.result); t.onerror = t.onabort = () => res(undefined);
    } catch { res(undefined); }
  });
};
// Bytes are stored, not Blobs: iPhone Safari has lost stored Blobs in the past.
export const files = {
  has: id => mem.has(id),
  async get(id) {
    if (mem.has(id)) return mem.get(id);
    const v = await tx('files', 'readonly', s => s.get(id));
    if (!v?.buf) return null;
    const b = new Blob([v.buf], { type: v.type }); mem.set(id, b); return b;
  },
  async put(id, blob, keep) {
    mem.set(id, blob);
    if (keep) { const buf = await blob.arrayBuffer(); await tx('files', 'readwrite', s => s.put({ buf, type: blob.type }, id)); }
  },
  async drop(id) { mem.delete(id); await tx('files', 'readwrite', s => s.delete(id)); }
};
export const meta = {
  get: k => tx('meta', 'readonly', s => s.get(k)),
  set: (k, v) => tx('meta', 'readwrite', s => s.put(v, k))
};
export async function hashOf(blob) {
  const d = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
