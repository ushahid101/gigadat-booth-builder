// Supabase client for sharing + comments. Plain fetch against the REST/Storage APIs (no SDK needed).
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';
import { usedImageIds } from './state.js';

export const isConfigured = () => Boolean(SUPABASE_URL && SUPABASE_ANON_KEY);
const base = () => SUPABASE_URL.replace(/\/+$/, '');

function headers(extra = {}) {
  const h = { apikey: SUPABASE_ANON_KEY, ...extra };
  // legacy anon keys are JWTs and go in Authorization too; new "publishable" keys must only go in apikey
  if (SUPABASE_ANON_KEY.startsWith('eyJ')) h.Authorization = `Bearer ${SUPABASE_ANON_KEY}`;
  return h;
}

async function failure(res) {
  let msg = '';
  try { const j = await res.json(); msg = j.message || j.error || j.msg || ''; } catch { /* not json */ }
  return new Error(msg || `Request failed (${res.status})`);
}

async function rpc(fn, args) {
  if (!isConfigured()) throw new Error('Sharing is not set up yet.');
  let res;
  try {
    res = await fetch(`${base()}/rest/v1/rpc/${fn}`, {
      method: 'POST', headers: headers({ 'Content-Type': 'application/json' }), body: JSON.stringify(args),
    });
  } catch { throw new Error('Could not reach the sharing server. Check your connection.'); }
  if (!res.ok) throw await failure(res);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

export const shareLink = (id) => `${location.origin}${location.pathname}?s=${encodeURIComponent(id)}`;
const publicUrl = (path) => `${base()}/storage/v1/object/public/booth-images/${path}`;
const randomKey = () => [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, '0')).join('');

async function uploadImage(path, dataUrl) {
  const blob = await (await fetch(dataUrl)).blob();
  let res;
  try {
    res = await fetch(`${base()}/storage/v1/object/booth-images/${path}`, {
      method: 'POST',
      headers: headers({ 'Content-Type': blob.type || 'image/jpeg', 'cache-control': 'max-age=31536000' }),
      body: blob,
    });
  } catch { throw new Error('Could not upload artwork. Check your connection.'); }
  if (res.ok) return;
  // Image ids are unique, so "already exists" means an earlier (interrupted) publish uploaded this very file.
  // (Overwrite mode, x-upsert, is avoided on purpose: it needs read access on storage that the policies don't grant.)
  const text = await res.text();
  if (res.status === 409 || /already exists|duplicate/i.test(text)) return;
  let msg = ''; try { const j = JSON.parse(text); msg = j.message || j.error || ''; } catch { /* not json */ }
  throw new Error(msg || `Upload failed (${res.status})`);
}

/**
 * Publish (or update) the booth. Uploads any artwork not yet uploaded, then stores the booth
 * with image references pointing at public URLs. Returns the updated `share` record to keep in the doc.
 */
export async function publish(doc, onProgress = () => {}) {
  const share = doc.share || { id: crypto.randomUUID(), editKey: randomKey(), uploaded: {} };
  const uploaded = { ...(share.uploaded || {}) };
  const used = [...usedImageIds(doc)];
  const todo = used.filter((id) => !uploaded[id] && doc.images[id].src.startsWith('data:'));
  let done = 0;
  for (const id of todo) {
    onProgress(`Uploading artwork ${done + 1} of ${todo.length}…`);
    const rec = doc.images[id];
    const ext = rec.src.startsWith('data:video/webm') ? 'webm' : rec.src.startsWith('data:video/') ? 'mp4'
      : rec.src.startsWith('data:image/png') ? 'png' : rec.src.startsWith('data:image/webp') ? 'webp' : 'jpg';
    const path = `${share.id}/${id}.${ext}`;
    await uploadImage(path, rec.src);
    uploaded[id] = path;
    done++;
  }
  const images = {};
  for (const id of used) {
    const rec = doc.images[id];
    images[id] = { src: rec.src.startsWith('data:') ? publicUrl(uploaded[id]) : rec.src, w: rec.w, h: rec.h, name: rec.name, ...(rec.kind ? { kind: rec.kind } : {}) };
  }
  onProgress('Publishing booth…');
  const { share: _omit, ...rest } = doc;
  const out = await rpc('publish_booth', { p_id: share.id, p_edit_key: share.editKey, p_name: doc.name, p_doc: { ...rest, images } });
  return { share: { ...share, uploaded, version: out.version, publishedAt: Date.now() }, link: shareLink(share.id) };
}

export async function fetchBooth(id) {
  const out = await rpc('get_booth', { p_id: id });
  if (!out) throw new Error('This booth link is not valid, or it was removed.');
  return out; // { name, doc, version, updated_at }
}
export const boothVersion = (id) => rpc('booth_version', { p_id: id });
export const listComments = (boothId) => rpc('list_comments', { p_booth: boothId });
export const addComment = ({ boothId, target, parent = null, author, body }) =>
  rpc('add_comment', { p_booth: boothId, p_target: target, p_parent: parent, p_author: author, p_body: body });
export const setResolved = (boothId, commentId, resolved) =>
  rpc('set_comment_resolved', { p_booth: boothId, p_comment: commentId, p_resolved: resolved });
