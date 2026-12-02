// Comment threads per face/object, pins in the 3D view, and polling for new comments.
import { store, listFor } from './state.js';
import { isConfigured, listComments, addComment, setResolved } from './share.js';

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const NAME_KEY = 'booth-commenter-name';
const POLL_MS = 15000;

let engine = null;
let getBoothId = () => null;
let onChange = () => {};
let currentId = null;
let comments = [];                    // flat list from the server
const pinEls = new Map();             // target -> element
let pinLayer = null;
let openFace = () => {};

export const targetKey = (kind, id, face) => `${kind}:${id}:${face}`;
export const enabled = () => isConfigured() && Boolean(getBoothId());

function savedName() { try { return localStorage.getItem(NAME_KEY) || ''; } catch { return ''; } }
function saveName(n) { try { localStorage.setItem(NAME_KEY, n); } catch { /* private mode */ } }

/** { open, total } of top-level threads for a face. */
export function counts(target) {
  const roots = comments.filter((c) => c.target === target && !c.parent_id);
  return { total: roots.length, open: roots.filter((c) => !c.resolved).length };
}

export async function refresh() {
  const id = getBoothId();
  if (id !== currentId) { currentId = id; comments = []; }
  if (!enabled()) { comments = []; updatePins(); onChange(); return; }
  try {
    const next = await listComments(id);
    if (id !== getBoothId()) return;
    if (JSON.stringify(next) !== JSON.stringify(comments)) { comments = next; onChange(); }
  } catch { /* offline: keep what we have */ }
  updatePins();
}

// ---------------------------------------------------------------- pins
function ensurePin(target) {
  let el = pinEls.get(target);
  if (!el) {
    el = document.createElement('button');
    el.className = 'pin';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const [kind, id, face] = target.split(':');
      openFace({ kind, id, face });
    });
    pinLayer.appendChild(el);
    pinEls.set(target, el);
  }
  return el;
}

export function updatePins() {
  if (!pinLayer) return;
  const wanted = new Set();
  if (enabled()) {
    const targets = new Set(comments.filter((c) => !c.parent_id).map((c) => c.target));
    for (const target of targets) {
      const [kind, id, face] = target.split(':');
      if (!listFor(kind, store.doc)?.some((x) => x.id === id)) continue;
      const pt = engine.screenPoint(engine.faceAnchor(kind, id, face));
      if (!pt) continue;
      const { open, total } = counts(target);
      const el = ensurePin(target);
      el.textContent = String(open || total);
      el.classList.toggle('done', open === 0);
      el.title = `${open} open comment${open === 1 ? '' : 's'}`;
      el.style.transform = `translate(${pt.x}px, ${pt.y}px) translate(-50%, -100%)`;
      el.style.display = 'grid';
      wanted.add(target);
    }
  }
  for (const [t, el] of pinEls) if (!wanted.has(t)) el.style.display = 'none';
}

// ---------------------------------------------------------------- thread UI
function ago(iso) {
  const s = Math.max(1, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function commentHtml(c, isRoot, replies) {
  return `
    <div class="c ${isRoot ? 'root' : 'reply'} ${c.resolved ? 'is-resolved' : ''}" data-id="${c.id}">
      <div class="c-h"><b>${esc(c.author)}</b><time>${ago(c.created_at)}</time>
        ${isRoot ? `<button class="lnk" data-a="${c.resolved ? 'reopen' : 'resolve'}">${c.resolved ? 'Reopen' : 'Resolve'}</button>` : ''}</div>
      <p>${esc(c.body)}</p>
      ${isRoot ? `${replies.map((r) => commentHtml(r, false)).join('')}
        <form class="reply-form" data-parent="${c.id}"><input name="body" maxlength="2000" placeholder="Reply…" autocomplete="off" required><button class="btn sm">Reply</button></form>` : ''}
    </div>`;
}

/** Render the thread for `target` into `el` and wire its events. */
export function mountThread(el, target) {
  const render = () => {
    const mine = comments.filter((c) => c.target === target);
    const roots = mine.filter((c) => !c.parent_id);
    const open = roots.filter((c) => !c.resolved), done = roots.filter((c) => c.resolved);
    const repliesOf = (r) => mine.filter((c) => c.parent_id === r.id);
    const draftName = el.querySelector('[name=author]')?.value ?? savedName();
    const draftBody = el.querySelector('.new [name=body]')?.value ?? '';
    el.innerHTML = `
      <div class="thread-h"><b>Comments</b><span>${open.length} open${done.length ? ` · ${done.length} resolved` : ''}</span></div>
      <div class="tlist">
        ${open.length ? open.map((r) => commentHtml(r, true, repliesOf(r))).join('') : `<p class="empty">${done.length ? 'No open comments.' : 'No comments on this face yet.'}</p>`}
        ${done.length ? `<details class="resolved"><summary>Resolved (${done.length})</summary>${done.map((r) => commentHtml(r, true, repliesOf(r))).join('')}</details>` : ''}
      </div>
      <form class="new">
        <input name="author" maxlength="60" placeholder="Your name" value="${esc(draftName)}" required autocomplete="name">
        <textarea name="body" maxlength="2000" rows="3" placeholder="Leave a comment on this face…" required>${esc(draftBody)}</textarea>
        <div class="err" role="alert"></div>
        <button class="btn primary">Post comment</button>
      </form>`;
  };
  const authorInput = () => el.querySelector('.new [name=author]');
  const fail = (form, err) => { const box = form.closest('.thread')?.querySelector('.new .err') || form.querySelector('.err'); if (box) box.textContent = err.message; };

  el.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const fd = new FormData(form);
    const isReply = form.classList.contains('reply-form');
    const author = (isReply ? authorInput()?.value || savedName() : fd.get('author')).trim();
    const body = String(fd.get('body') || '').trim();
    if (!author) { fail(form, new Error('Add your name in the box at the bottom first.')); authorInput()?.focus(); return; }
    saveName(author);
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      await addComment({ boothId: getBoothId(), target, parent: isReply ? form.dataset.parent : null, author, body });
      if (!isReply) form.querySelector('[name=body]').value = ''; // posted: don't carry the text into the redraw
      await refresh();
      render();
    } catch (err) { form.querySelectorAll('button').forEach((b) => { b.disabled = false; }); fail(form, err); }
  };
  el.onclick = async (e) => {
    const btn = e.target.closest('[data-a]');
    if (!btn) return;
    const id = btn.closest('.c').dataset.id;
    btn.disabled = true;
    try { await setResolved(getBoothId(), id, btn.dataset.a === 'resolve'); await refresh(); render(); } catch (err) { btn.disabled = false; }
  };
  el.classList.add('thread');
  render();
  // live-update while the dialog is open (new comments from other people)
  const stop = setInterval(async () => {
    if (!el.isConnected) { clearInterval(stop); return; }
    if (el.contains(document.activeElement)) return; // don't disturb typing
    await refresh();
    render();
  }, POLL_MS);
}

// ---------------------------------------------------------------- init
export function initComments(opts) {
  engine = opts.engine; getBoothId = opts.getBoothId; onChange = opts.onChange; openFace = opts.openFace;
  pinLayer = document.getElementById('pins');
  setInterval(() => { if (document.visibilityState === 'visible') refresh(); }, POLL_MS);
  store.subscribe((meta) => { if (meta.doc || meta.ui) { if (getBoothId() !== currentId) refresh(); else updatePins(); } });
  refresh();
}
