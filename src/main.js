import { Engine } from './engine.js';
import {
  initUI, toast, showHint, openFace, closeModal, togglePreview, rerenderPanel, updatePlus, deleteItem,
} from './ui.js';
import { store, rotateObject, emptyDoc } from './state.js';
import { loadDraft, hasContent, startAutosave, flushNow } from './persist.js';
import { initComments, updatePins } from './comments.js';
import { isConfigured, fetchBooth, boothVersion } from './share.js';
import { normalizeDoc } from './io.js';

// ?s=<booth-id> opens a shared booth read-only (stakeholder view)
const shareId = new URLSearchParams(location.search).get('s');
const isViewer = Boolean(shareId);

const engine = new Engine(document.getElementById('viewport'), {
  onFacePick: (pick) => openFace(pick),
  onHint: showHint,
  onToast: toast,
  onFrame: () => { updatePins(); updatePlus(); },
});
initUI(engine);
initComments({
  engine,
  getBoothId: () => (isViewer ? shareId : store.doc.share?.id ?? null),
  onChange: rerenderPanel,
  openFace,
});
window.__booth = { store, engine }; // handy for debugging in the console

function showMessage(title, text) {
  document.getElementById('modal-body').innerHTML = `
    <div class="mh"><div><h2>${title}</h2><p>${text}</p></div><button class="x" data-act="close-modal" aria-label="Close">✕</button></div>`;
  document.getElementById('modal').classList.add('open');
}

// ---------------------------------------------------------------- viewer (shared link)
async function startViewer(id) {
  document.body.dataset.viewer = '1';
  store.setUi({ mode: 'preview', selection: null });
  if (!isConfigured()) { showMessage('Sharing is not set up', 'This copy of the app has no sharing backend configured.'); return; }
  let loadedVersion = 0;
  const apply = (b) => {
    loadedVersion = b.version;
    store.load(normalizeDoc(b.doc));
    document.getElementById('viewer-title').textContent = b.name;
    document.title = `${b.name} · Gigadat Booth`;
  };
  try { apply(await fetchBooth(id)); engine.resetView(); } catch (e) { showMessage('Can’t open this booth', e.message); return; }
  // pick up newly published versions without a manual refresh
  setInterval(async () => {
    if (document.visibilityState !== 'visible') return;
    try {
      const v = await boothVersion(id);
      if (v && v > loadedVersion) { apply(await fetchBooth(id)); toast('The designer published an update — showing the latest version.'); }
    } catch { /* offline */ }
  }, 30000);
}

// ---------------------------------------------------------------- builder: autosave + restore
const SAVE_LABEL = { pending: 'Unsaved changes…', saving: 'Saving…', saved: 'All changes saved', error: 'Autosave unavailable — use Save' };
const saveEl = document.getElementById('savestate');
const setSaveStatus = (s) => { saveEl.textContent = SAVE_LABEL[s] || ''; saveEl.classList.toggle('error', s === 'error'); };

if (isViewer) {
  startViewer(shareId);
} else {
  (async () => {
    const draft = await loadDraft();
    if (draft && hasContent(draft)) {
      store.load(draft);
      engine.resetView();
      toast(`Restored “${draft.name}” from your last session`);
      setSaveStatus('saved');
    }
    startAutosave(setSaveStatus); // start after restoring so a blank booth never overwrites the draft
  })();
}

document.getElementById('new').addEventListener('click', async () => {
  const d = store.doc;
  // a published booth is kept (with its latest edits) under "My booths"; anything else is lost unless saved to a file
  if (d.share) await flushNow();
  else if ((d.walls.length || d.objects.length || d.doors.length || d.screens.length) && !window.confirm('Start a new booth? This clears the current booth (use Save first if you want to keep it as a file).')) return;
  store.load(emptyDoc());
  store.setUi({ tool: 'select', selection: null, placing: null });
  engine.resetView();
});

const typing = (e) => /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) && e.target.type !== 'color';

window.addEventListener('keydown', (e) => {
  if (typing(e)) return;
  const mod = e.metaKey || e.ctrlKey;
  const k = e.key.toLowerCase();
  if (isViewer) { if (k === 'escape') closeModal(); return; }
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? store.redo() : store.undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); store.redo(); return; }
  if (mod) return;
  const { ui } = store;
  if (k === 'escape') {
    if (document.getElementById('modal').classList.contains('open')) { closeModal(); return; }
    if (ui.mode === 'preview') { togglePreview(); return; }
    engine.cancelDrag();
    store.setUi({ selection: null, placing: null });
    return;
  }
  if (ui.mode === 'preview') return;
  if (k === 'w') store.setUi({ tool: 'draw', placing: null });
  else if (k === 'v') store.setUi({ tool: 'select' });
  else if (k === 'r' && ui.selection?.kind === 'object') rotateObject(ui.selection.id);
  else if ((k === 'delete' || k === 'backspace') && ui.selection) {
    e.preventDefault();
    deleteItem(ui.selection.kind, ui.selection.id);
  }
});
