// Autosave the working booth to IndexedDB (localStorage is too small once artwork is embedded).
import { store, normalizeDoc, usedImageIds } from './state.js';

const DB_NAME = 'gigadat-booth-builder';
const STORE = 'kv';
const KEY = 'draft';
const DELAY = 700;

function openDb() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) { reject(new Error('IndexedDB unavailable')); return; }
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function tx(mode, fn) {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => { db.close(); resolve(r?.result); };
    t.onerror = () => { db.close(); reject(t.error); };
    t.onabort = () => { db.close(); reject(t.error); };
  });
}

/** The saved draft, or null if there isn't one worth restoring. */
export async function loadDraft() {
  try {
    const d = await tx('readonly', (s) => s.get(KEY));
    return d ? normalizeDoc(d) : null;
  } catch { return null; }
}

/** True if the doc has anything in it beyond a blank booth. */
export const hasContent = (d) => d.walls.length > 0 || d.objects.length > 0 || d.doors.length > 0 || d.screens.length > 0;

function snapshot() {
  const { doc, ui } = store;
  // only keep images something still references
  const used = usedImageIds(doc);
  const images = Object.fromEntries(Object.entries(doc.images).filter(([id]) => used.has(id)));
  return { ...doc, defaults: { ...doc.defaults, wallHeight: ui.newWallHeight }, images };
}

// ---- "My booths": a local library of every booth published from this browser ----
// Each published booth keeps its own copy (latest working version, incl. its share link + edit key) so you can
// switch projects and come back later. Stored in the same IndexedDB as the draft: `booth:<id>` = doc, `meta:<id>` = small summary.
const metaOf = (d) => ({
  id: d.share.id, name: d.name || 'Untitled booth', version: d.share.version ?? 1, publishedAt: d.share.publishedAt || null,
  updatedAt: Date.now(), w: d.booth.w, d: d.booth.d,
});

export async function listBooths() {
  try {
    const all = await tx('readonly', (s) => s.getAll(IDBKeyRange.bound('meta:', 'meta:\uffff')));
    return (all || []).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch { return []; }
}
export async function loadBooth(id) {
  const d = await tx('readonly', (s) => s.get(`booth:${id}`));
  return d ? normalizeDoc(d) : null;
}
export async function forgetBooth(id) {
  await tx('readwrite', (s) => { s.delete(`booth:${id}`); s.delete(`meta:${id}`); });
}

let flushRef = async () => {};
/** Write any pending autosave right now (call before swapping the working booth). */
export const flushNow = () => flushRef();

/** Save shortly after every committed change. onStatus('saving'|'saved'|'error'). */
export function startAutosave(onStatus) {
  let timer = 0;
  let dirty = false;
  const flush = async () => {
    clearTimeout(timer);
    if (!dirty) return;
    dirty = false;
    onStatus('saving');
    try {
      const snap = snapshot();
      await tx('readwrite', (s) => {
        s.put(snap, KEY);
        if (snap.share?.id) { s.put(snap, `booth:${snap.share.id}`); s.put(metaOf(snap), `meta:${snap.share.id}`); }
      });
      onStatus('saved');
    } catch { onStatus('error'); }
  };
  store.subscribe((meta) => {
    if (!meta.doc || meta.live) return; // skip mid-drag updates; end() emits a final one
    dirty = true;
    onStatus('pending');
    clearTimeout(timer);
    timer = setTimeout(flush, DELAY);
  });
  // a restored draft that was already published gets (re)listed under "My booths" even before the next edit
  if (store.doc.share) { dirty = true; timer = setTimeout(flush, DELAY); }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flush(); });
  window.addEventListener('pagehide', flush);
  flushRef = flush;
  return flush;
}
