import {
  store, SCREEN_PRESETS, DOOR_PRESETS, OBJECT_LIBRARY, wallLabel, faceTitle, wallLength, recommendedPx, listFor, findItem,
  faceKeysFor, isBox, addImage, setFace, updateWall, deleteWall, addObject, updateObject, deleteObject, duplicateObject,
  rotateObject, setBooth, wallsOutsideBooth, DEFAULT_OBJECT_COLOR, updateDoor, deleteDoor, updateScreen, deleteScreen,
  addDoor, addScreen, findFreeSpot, canPlaceDoor, canPlaceScreen, setShare, setWallGeom,
} from './state.js';
import { readMediaFile, saveProject, loadProjectFile, exportPNG } from './io.js';
import { mountThread, enabled as commentsEnabled, counts, targetKey, refresh as refreshComments } from './comments.js';
import { isConfigured, publish, shareLink, listComments } from './share.js';
import { listBooths, loadBooth, forgetBooth, flushNow, hasContent } from './persist.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (Math.round(n * 100) / 100).toString();

const SECTIONS = [
  ['booth', 'Booth'], ['walls', 'Walls'], ['doors', 'Doors'], ['objects', 'Objects'], ['screens', 'LED screens'], ['designs', 'Designs'],
];
const KIND_SECTION = { wall: 'walls', door: 'doors', screen: 'screens', object: 'objects' };
const CUSTOM_TEMPLATES = [
  { name: 'Table', w: 6, l: 2.5, h: 2.5 },
  { name: 'Counter', w: 8, l: 2, h: 3.5 },
  { name: 'Pedestal', w: 2, l: 2, h: 4 },
  { name: 'Banner stand', w: 3, l: 1, h: 7 },
];
const ICONS = {
  chair: '<path d="M11 5h10v9H11zM9 14h14v4H9zM11 18v8M21 18v8"/>',
  stool: '<ellipse cx="16" cy="9" rx="8" ry="3"/><path d="M16 12v12M10 27h12"/>',
  armchair: '<path d="M7 13a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v9H7zM7 18h18M10 22v3M22 22v3"/>',
  sofa: '<path d="M4 13a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v9H4zM4 18h24M8 22v3M24 22v3M16 10v8"/>',
  'table-rect': '<path d="M4 10h24v3H4zM7 13v12M25 13v12"/>',
  'table-round': '<ellipse cx="16" cy="11" rx="11" ry="4"/><path d="M16 15v10M10 26h12"/>',
  'coffee-table': '<path d="M5 14h22v3H5zM8 17v7M24 17v7M9 21h14"/>',
  door: '<path d="M8 27V5h16v22M8 27h16"/><circle cx="20" cy="17" r="1"/>',
  led: '<rect x="4" y="7" width="24" height="15" rx="1.5"/><path d="M12 27h8M16 22v5"/>',
};
const icon = (k) => `<svg viewBox="0 0 32 32" width="30" height="30" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[k] || ''}</svg>`;

let engine = null;
let objForm = { name: '', w: 6, l: 2.5, h: 2.5, color: DEFAULT_OBJECT_COLOR };
let pendingUpload = null;
let lastSelKey = '';

// collapsed sections / design groups persist per browser
const loadSet = (key) => { try { return new Set(JSON.parse(localStorage.getItem(key) || '[]')); } catch { return new Set(); } };
const saveSet = (key, set) => { try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* private mode */ } };
const collapsed = loadSet('booth-collapsed');
const closedGroups = new Set();

// ---------------------------------------------------------------- toast / hint
let toastTimer = 0;
export function toast(msg) {
  const el = $('#toast');
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 3200);
}
export function showHint(info) {
  const el = $('#hint');
  if (!info) { el.style.display = 'none'; return; }
  const r = $('#stage').getBoundingClientRect();
  el.textContent = info.text;
  el.style.display = 'block';
  el.style.left = `${info.x - r.left + 16}px`;
  el.style.top = `${info.y - r.top + 18}px`;
}

// ---------------------------------------------------------------- helpers
const selected = () => {
  const s = store.ui.selection;
  if (!s) return null;
  const item = findItem(s.kind, s.id, store.doc);
  return item ? { kind: s.kind, item, face: s.face } : null;
};
const selOf = (kind) => { const s = selected(); return s && s.kind === kind ? s.item : null; };
const numVal = (el, min, max, fallback) => {
  const v = parseFloat(el.value);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(max, Math.max(min, v));
};
const wallNameOf = (id) => { const w = store.doc.walls.find((x) => x.id === id); return w ? wallLabel(w) : ''; };
export function deleteItem(kind, id) {
  ({ wall: deleteWall, door: deleteDoor, screen: deleteScreen, object: deleteObject })[kind](id);
}
const itemRow = (kind, it, sub) => {
  const s = store.ui.selection;
  return `<button class="item ${s && s.id === it.id ? 'sel' : ''}" data-act="pick" data-kind="${kind}" data-id="${it.id}">
    <b>${kind === 'wall' ? wallLabel(it) : esc(it.name)}</b><small>${sub}</small></button>`;
};
const seg = (act, cur, opts) => `<div class="seg n${opts.length}">${opts.map(([v, l]) => `<button class="${cur === v ? 'on' : ''}" data-act="${act}" data-v="${v}">${l}</button>`).join('')}</div>`;

// ---------------------------------------------------------------- sections
function boothSection() {
  const { booth, name } = store.doc;
  return `
    <label class="fld">Project name<input id="pname" type="text" value="${esc(name)}"></label>
    <h4>Custom size</h4>
    <div class="row">
      <label class="fld sm">Width (ft)<input id="bw" type="number" min="4" max="100" step="1" value="${booth.w}"></label>
      <span class="x">×</span>
      <label class="fld sm">Depth (ft)<input id="bd" type="number" min="4" max="100" step="1" value="${booth.d}"></label>
    </div>
    <p class="hint tiny">Every grid square is 1&nbsp;ft — the same as one 100&nbsp;px square in Figma. Click the arrow next to the booth to choose which side is the front.</p>`;
}

/** Colour / artwork controls for every face of the selected item, shown right in its card (no trip to Designs). */
const inlineFaces = (kind, item) => `<h4 class="inl">${kind === 'screen' ? 'Content' : 'Colours &amp; designs'}</h4>
  <div class="inline-faces">${faceKeysFor(kind, item).map((fk) => faceEditor(kind, item, fk)).join('')}</div>`;

function wallsSection() {
  const { walls } = store.doc;
  const { tool, newWallHeight } = store.ui;
  const sw = selOf('wall');
  return `
    <div class="seg n2">
      <button class="${tool === 'draw' ? 'on' : ''}" data-act="tool" data-tool="draw">Draw wall <kbd>W</kbd></button>
      <button class="${tool === 'select' ? 'on' : ''}" data-act="tool" data-tool="select">Select <kbd>V</kbd></button>
    </div>
    <p class="hint">Hover a grid edge until it highlights, then <b>click and drag along the grid</b>. To change a wall later, choose Select, click it, then <b>drag an end handle to resize</b> or <b>drag the wall to move it</b>.</p>
    <div class="fld">New wall height
      <div class="chips">
        ${[8, 10, 12].map((h) => `<button class="chip ${newWallHeight === h ? 'on' : ''}" data-act="newh" data-v="${h}">${h} ft</button>`).join('')}
        <span class="inp"><input id="newh" type="number" min="1" max="40" step="0.5" value="${newWallHeight}"><i>ft</i></span>
      </div>
    </div>
    <h4>Walls <span class="count">${walls.length}</span></h4>
    ${walls.length === 0 ? '<p class="empty">No walls yet. Drag on the grid to add one.</p>' : ''}
    <div class="list">${walls.map((w) => itemRow('wall', w, `${fmt(wallLength(w))} ft long · ${fmt(w.height)} ft high`)).join('')}</div>
    ${sw ? `
      <div class="card">
        <div class="card-h"><b>${wallLabel(sw)}</b></div>
        <div class="row">
          <label class="fld sm">Length (ft)<input id="wl" type="number" min="1" step="1" value="${fmt(wallLength(sw))}" data-id="${sw.id}"></label>
          <label class="fld sm">Height (ft)<input id="wh" type="number" min="1" max="40" step="0.5" value="${sw.height}" data-id="${sw.id}"></label>
        </div>
        <div class="row">
          <button class="btn" data-act="add-door-wall" data-id="${sw.id}">+ Door</button>
          <button class="btn" data-act="add-led-wall" data-id="${sw.id}">+ LED screen</button>
          <button class="btn" data-act="flip" data-id="${sw.id}" title="Swap which face counts as Inside / Outside">Swap in/out</button>
        </div>
        <div class="row">
          <button class="btn danger" data-act="del" data-kind="wall" data-id="${sw.id}">Delete</button>
        </div>
        ${inlineFaces('wall', sw)}
      </div>` : ''}`;
}

const GLASS = [['solid', 'Solid'], ['translucent', 'Translucent'], ['transparent', 'Transparent']];
/** Per-panel controls: pull doors with two panels can mix an operable door with a fixed glass panel, each with its own material. */
function leafControls(d) {
  const leaves = d.leaves && d.leaves.length ? d.leaves : [{ kind: 'door', glass: 'solid' }];
  const two = d.type === 'pull' && leaves.length === 2;
  return leaves.slice(0, d.type === 'sliding' ? 1 : 2).map((l, i) => {
    const wrap = (html) => html.replace(/data-act="(leaf-[a-z]+)"/g, `data-act="$1" data-id="${d.id}" data-i="${i}"`);
    return `<div class="leaf">
      ${two ? `<div class="leaf-h">Panel ${i + 1} <small>${i === 0 ? '(hinged left)' : '(hinged right)'}</small></div>
        ${wrap(seg('leaf-kind', l.kind || 'door', [['door', 'Opening door'], ['fixed', 'Fixed panel']]))}` : ''}
      <div class="fld">${two ? '' : 'Material'} ${wrap(seg('leaf-glass', l.glass || 'solid', GLASS))}</div>
    </div>`;
  }).join('');
}

const doorSummary = (d) => {
  const ls = d.leaves || [];
  const glassy = ls.map((l) => l.glass).filter((g) => g && g !== 'solid');
  return `${ls.length === 2 ? 'two panels · ' : ''}${glassy.length ? [...new Set(glassy)].join('/') + ' · ' : ''}`;
};

function doorsSection() {
  const { doors } = store.doc;
  const spec = store.ui.doorSpec;
  const sd = selOf('door');
  return `
    <p class="hint">Drag the door onto a wall — or click it, then click a wall. You can also click a wall in the view and use the <b>+</b> that appears.</p>
    ${seg('door-spec-type', spec.type, [['pull', 'Pull (hinged)'], ['sliding', 'Sliding']])}
 ${spec.type === 'pull' ? `<div class="fld">Panels ${seg('door-spec-panels', String(spec.panels || 1), [['1', 'Single panel'], ['2', 'Two panels']])}</div>` : ''}
    <div class="fld">Material ${seg('door-spec-glass', spec.glass || 'solid', [['solid', 'Solid'], ['translucent', 'Translucent'], ['transparent', 'Transparent']])}</div>
    <div class="chips">${DOOR_PRESETS.map((p) => `<button class="chip ${spec.w === p.w && spec.h === p.h && (spec.panels || 1) === p.panels ? 'on' : ''}" data-act="door-preset" data-w="${p.w}" data-h="${p.h}" data-panels="${p.panels}">${p.label}</button>`).join('')}</div>
    <div class="row">
      <label class="fld sm">Width (ft)<input id="dr-w" type="number" min="2" max="20" step="0.25" value="${spec.w}"></label>
      <label class="fld sm">Height (ft)<input id="dr-h" type="number" min="5" max="14" step="0.25" value="${spec.h}"></label>
    </div>
    <div class="tiles">
      <button class="tile" draggable="true" data-drag="door" data-act="place" data-kind="door" data-tip="Drag onto a wall, or click then click a wall">${icon('door')}<b>${spec.type === 'sliding' ? 'Sliding door' : 'Pull door'}</b></button>
    </div>
    <h4>Doors <span class="count">${doors.length}</span></h4>
    ${doors.length === 0 ? '<p class="empty">No doors yet.</p>' : ''}
    <div class="list">${doors.map((d) => itemRow('door', d, `${d.type === 'sliding' ? 'Sliding' : 'Pull'} · ${doorSummary(d)}${fmt(d.w)} × ${fmt(d.h)} ft · ${wallNameOf(d.wallId)}`)).join('')}</div>
    ${sd ? `
      <div class="card">
        <label class="fld">Name<input id="dr-name" type="text" value="${esc(sd.name)}" data-id="${sd.id}"></label>
        ${seg('door-type', sd.type, [['pull', 'Pull (hinged)'], ['sliding', 'Sliding']])}
        ${sd.type === 'pull' ? `<div class="fld">Panels ${seg('door-panels', String((sd.leaves || []).length || 1), [['1', 'Single panel'], ['2', 'Two panels']])}</div>` : ''}
        ${leafControls(sd)}
        <div class="row">
          <label class="fld sm">Width<input class="dr-dim" data-k="w" data-id="${sd.id}" type="number" min="2" max="20" step="0.25" value="${sd.w}"></label>
          <label class="fld sm">Height<input class="dr-dim" data-k="h" data-id="${sd.id}" type="number" min="5" max="14" step="0.25" value="${sd.h}"></label>
        </div>
        <div class="row">
          <button class="btn" data-act="door-open" data-id="${sd.id}">${sd.open ? 'Close door' : 'Open door'}</button>
          <button class="btn danger" data-act="del" data-kind="door" data-id="${sd.id}">Delete</button>
        </div>
        <p class="hint tiny">Drag it along the wall in the view. <kbd>Shift</kbd> snaps to the grid. For see-through glass pick Translucent / Transparent and upload a <b>PNG with transparency</b>.</p>
        ${inlineFaces('door', sd)}
      </div>` : ''}`;
}

function objectsSection() {
  const { objects } = store.doc;
  const so = selOf('object');
  return `
    <div class="tiles lib">
      ${OBJECT_LIBRARY.map((t) => `<button class="tile" data-act="add-lib" data-type="${t.type}" data-tip="${esc(t.name)}">${icon(t.type)}<b>${esc(t.name)}</b></button>`).join('')}
    </div>
    <h4>Custom object</h4>
    <div class="chips">${CUSTOM_TEMPLATES.map((t, i) => `<button class="chip" data-act="tpl" data-i="${i}">${t.name}</button>`).join('')}</div>
    <label class="fld">Name<input id="ob-name" type="text" placeholder="e.g. Reception desk" value="${esc(objForm.name)}"></label>
    <div class="row">
      <label class="fld sm">Width<input id="ob-w" type="number" min="0.25" max="60" step="0.25" value="${objForm.w}"></label>
      <label class="fld sm">Length<input id="ob-l" type="number" min="0.25" max="60" step="0.25" value="${objForm.l}"></label>
      <label class="fld sm">Height<input id="ob-h" type="number" min="0.25" max="40" step="0.25" value="${objForm.h}"></label>
    </div>
    <div class="row">
      <label class="fld sm">Colour<input id="ob-color" type="color" value="${objForm.color}"></label>
      <button class="btn primary grow" data-act="add-object">Add custom object</button>
    </div>
    <p class="hint tiny">Sizes are in feet. Then <b>drag an object</b> on the floor to place it. <kbd>Shift</kbd> snaps to the grid, <kbd>R</kbd> rotates 90°. Hover an object to see its name.</p>
    <h4>In your booth <span class="count">${objects.length}</span></h4>
    ${objects.length === 0 ? '<p class="empty">Nothing placed yet.</p>' : ''}
    <div class="list">${objects.map((o) => itemRow('object', o, `${fmt(o.w)} × ${fmt(o.l)} × ${fmt(o.h)} ft`)).join('')}</div>
    ${so ? `
      <div class="card">
        <label class="fld">Name<input id="so-name" type="text" value="${esc(so.name)}" data-id="${so.id}"></label>
        <div class="row">
          <label class="fld sm">Width<input class="so-dim" data-k="w" data-id="${so.id}" type="number" min="0.25" step="0.25" value="${so.w}"></label>
          <label class="fld sm">Length<input class="so-dim" data-k="l" data-id="${so.id}" type="number" min="0.25" step="0.25" value="${so.l}"></label>
          <label class="fld sm">Height<input class="so-dim" data-k="h" data-id="${so.id}" type="number" min="0.25" step="0.25" value="${so.h}"></label>
        </div>
        <div class="row">
          <button class="btn" data-act="rotate" data-id="${so.id}">Rotate 90° <kbd>R</kbd></button>
          <button class="btn" data-act="dup" data-id="${so.id}">Duplicate</button>
        </div>
        <div class="row">
          <button class="btn danger" data-act="del" data-kind="object" data-id="${so.id}">Delete</button>
        </div>
        ${inlineFaces('object', so)}
      </div>` : ''}`;
}

function screensSection() {
  const { screens } = store.doc;
  const spec = store.ui.screenSpec;
  const ss = selOf('screen');
  return `
    <p class="hint">Mount a screen on a wall face. Drag it onto a wall, or click a wall and use the <b>+</b>. Set an image, colour or looping video in Designs.</p>
    <div class="chips">${SCREEN_PRESETS.map((p) => `<button class="chip ${spec.w === p.w && spec.h === p.h ? 'on' : ''}" data-act="sc-preset" data-w="${p.w}" data-h="${p.h}">${p.label}</button>`).join('')}</div>
    <div class="row">
      <label class="fld sm">Width (ft)<input id="sc-w" type="number" min="0.5" max="40" step="0.05" value="${spec.w}"></label>
      <label class="fld sm">Height (ft)<input id="sc-h" type="number" min="0.5" max="30" step="0.05" value="${spec.h}"></label>
    </div>
    <div class="fld">Face for “+ LED screen” buttons ${seg('sc-spec-face', spec.face, [['inside', 'Inside'], ['outside', 'Outside']])}</div>
    <div class="tiles">
      <button class="tile" draggable="true" data-drag="screen" data-act="place" data-kind="screen" data-tip="Drag onto a wall, or click then click a wall">${icon('led')}<b>LED screen</b></button>
    </div>
    <h4>LED screens <span class="count">${screens.length}</span></h4>
    ${screens.length === 0 ? '<p class="empty">No screens yet.</p>' : ''}
    <div class="list">${screens.map((s) => itemRow('screen', s, `${fmt(s.w)} × ${fmt(s.h)} ft · ${wallNameOf(s.wallId)} ${s.face}`)).join('')}</div>
    ${ss ? `
      <div class="card">
        <label class="fld">Name<input id="sc-name" type="text" value="${esc(ss.name)}" data-id="${ss.id}"></label>
        <div class="row">
          <label class="fld sm">Width<input class="sc-dim" data-k="w" data-id="${ss.id}" type="number" min="0.5" step="0.05" value="${ss.w}"></label>
          <label class="fld sm">Height<input class="sc-dim" data-k="h" data-id="${ss.id}" type="number" min="0.5" step="0.05" value="${ss.h}"></label>
          <label class="fld sm">From floor<input class="sc-dim" data-k="y" data-id="${ss.id}" type="number" min="0" step="0.25" value="${fmt(ss.y)}"></label>
        </div>
        <div class="fld">Mounted on ${seg('sc-face', ss.face, [['inside', 'Inside'], ['outside', 'Outside']]).replace(/data-act="sc-face"/g, `data-act="sc-face" data-id="${ss.id}"`)}</div>
        <div class="row">
          <button class="btn danger" data-act="del" data-kind="screen" data-id="${ss.id}">Delete</button>
        </div>
        ${inlineFaces('screen', ss)}
        <p class="hint tiny">Drag it around the wall in the view. <kbd>Shift</kbd> snaps to the grid.</p>
      </div>` : ''}`;
}

function faceEditor(kind, item, faceKey) {
  const f = item.faces[faceKey];
  const img = f.image ? store.doc.images[f.image] : null;
  const rec = recommendedPx(kind, item, faceKey, store.doc);
  const s = store.ui.selection;
  const on = s && s.id === item.id && s.face === faceKey;
  const colorOnly = kind === 'object' && !isBox(item);
  const media = kind === 'screen';
  const isVid = img && img.kind === 'video';
  const thumb = img && !isVid ? `style="background-image:url('${img.src}')"` : `style="background:${isVid ? '#111' : f.color}"`;
  const cc = commentsEnabled() ? counts(targetKey(kind, item.id, faceKey)) : { total: 0, open: 0 };
  return `
    <div class="face ${on ? 'on' : ''}" data-kind="${kind}" data-id="${item.id}" data-face="${faceKey}">
      <div class="face-top" data-act="pick-face">
        <div class="thumb ${isVid ? 'vid' : ''}" ${thumb}></div>
        <div class="face-meta">
          <b>${esc(faceTitle(kind, item, faceKey))}</b>
          <small>${img ? `<span class="ok">${isVid ? 'Video' : 'Design'}</span> · ${esc(img.name)}` : '<span class="dim">Solid colour</span>'}</small>
        </div>
        ${cc.total ? `<button class="cbadge ${cc.open ? '' : 'done'}" data-act="open-comments" title="Open comments">💬 ${cc.open || cc.total}</button>` : ''}
      </div>
      <div class="face-ctl">
        ${colorOnly ? '' : `<button class="btn sm" data-act="upload">${img ? 'Replace' : media ? 'Upload image / video' : kind === 'door' ? 'Upload PNG / JPG' : 'Upload JPG'}</button>`}
        ${img ? '<button class="btn sm ghost" data-act="rm-img">Remove</button>' : ''}
        <label class="swatch" title="${img ? 'Colour is hidden while a design is applied' : 'Solid colour'}">
          <input type="color" class="face-color" value="${f.color}"><span style="background:${f.color}"></span>
        </label>
        ${img && !isVid ? `<select class="face-fit" title="How the design fits this face">
          <option value="stretch" ${f.fit === 'stretch' ? 'selected' : ''}>Stretch</option>
          <option value="cover" ${f.fit === 'cover' ? 'selected' : ''}>Fill &amp; crop</option>
        </select>` : ''}
        ${isVid ? `<select class="face-fit" title="How the video fits the screen">
          <option value="stretch" ${f.fit === 'stretch' ? 'selected' : ''}>Stretch</option>
          <option value="cover" ${f.fit === 'cover' ? 'selected' : ''}>Fill &amp; crop</option>
        </select>` : ''}
      </div>
      ${colorOnly ? '' : `<div class="hint tiny">${isVid ? 'Video plays on a loop (muted). Best aspect' : 'Artwork size for this face'}: <b>${rec.w} × ${rec.h} px</b></div>`}
    </div>`;
}

function group(kind, item, faces) {
  const key = `${kind}:${item.id}`;
  const label = kind === 'wall' ? wallLabel(item) : esc(item.name);
  const done = faces.filter((fk) => item.faces[fk].image).length;
  return `
    <details class="grp" data-key="${key}" ${closedGroups.has(key) ? '' : 'open'}>
      <summary><b>${label}</b><small>${done}/${faces.length} designs</small></summary>
      ${faces.map((fk) => faceEditor(kind, item, fk)).join('')}
    </details>`;
}

function designsSection() {
  const { walls, doors, screens, objects } = store.doc;
  const block = (title, kind, list, note = '') => (list.length ? `<h4>${title}</h4>${note}${list.map((it) => group(kind, it, faceKeysFor(kind, it))).join('')}` : '');
  const any = walls.length + doors.length + screens.length + objects.length > 0;
  return `
    <p class="hint">Each wall and door has an <b>Inside</b> and an <b>Outside</b> face. Upload a JPG per face or pick a solid colour. Artwork fits the face exactly — use the size shown (100&nbsp;px&nbsp;=&nbsp;1&nbsp;ft).</p>
    ${any ? '' : '<p class="empty">Build something first.</p>'}
    ${block('Walls', 'wall', walls)}
    ${block('Doors', 'door', doors, '<p class="hint tiny">For a see-through door set its Material to Translucent or Transparent, then upload a <b>PNG with transparency</b> — clear areas of the PNG stay see-through.</p>')}
    ${block('LED screens', 'screen', screens, '<p class="hint tiny">Screens take an image, a colour, or an MP4 / WebM video (up to 25 MB) that loops.</p>')}
    ${block('Objects', 'object', objects)}
    <div class="next"><button class="btn primary" data-act="preview">Preview booth →</button></div>`;
}

const BODIES = { booth: boothSection, walls: wallsSection, doors: doorsSection, objects: objectsSection, screens: screensSection, designs: designsSection };

let lastNav = '';
export function renderPanel() {
  const panel = $('#panel');
  const top = panel.scrollTop;
  const s = store.ui.selection;
  const selKey = s ? `${s.kind}:${s.id}` : '';
  const selChanged = selKey !== lastSelKey;
  lastSelKey = selKey;
  if (selChanged && s && collapsed.has(KIND_SECTION[s.kind])) { collapsed.delete(KIND_SECTION[s.kind]); saveSet('booth-collapsed', collapsed); }
  panel.innerHTML = SECTIONS.map(([k, label]) => `
    <details class="sec" id="sec-${k}" data-sec="${k}" ${collapsed.has(k) ? '' : 'open'}>
      <summary><span>${label}</span><i class="chev"></i></summary>
      <div class="sec-body">${BODIES[k]()}</div>
    </details>`).join('');
  panel.scrollTop = top;
  if (selChanged && s) {
    const el = $('.card', $(`#sec-${KIND_SECTION[s.kind]}`)) || $('.item.sel', panel);
    el?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  renderNav();
}

function renderNav() {
  const nav = $('#secnav');
  if (!nav.dataset.ready) {
    nav.innerHTML = SECTIONS.map(([k, label]) => `<button data-act="goto-sec" data-sec="${k}">${label}</button>`).join('');
    nav.dataset.ready = '1';
  }
  updateActiveNav(true);
}
function updateActiveNav(force = false) {
  const panel = $('#panel');
  let cur = SECTIONS[0][0];
  const base = panel.getBoundingClientRect().top;
  for (const [k] of SECTIONS) {
    const el = $(`#sec-${k}`);
    if (el && el.getBoundingClientRect().top - base <= 48) cur = k;
  }
  if (!force && cur === lastNav) return;
  lastNav = cur;
  for (const b of $('#secnav').children) b.classList.toggle('on', b.dataset.sec === cur);
}
function gotoSection(k) {
  collapsed.delete(k); saveSet('booth-collapsed', collapsed);
  const el = $(`#sec-${k}`);
  if (!el) return;
  el.open = true;
  const panel = $('#panel');
  panel.scrollTo({ top: el.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 2, behavior: 'smooth' });
}

function renderChrome() {
  const { ui } = store;
  $('#v-iso').classList.toggle('on', ui.view === 'iso');
  $('#v-free').classList.toggle('on', ui.view === 'free');
  $('#undo').disabled = !store.canUndo;
  $('#redo').disabled = !store.canRedo;
  $('#preview').textContent = ui.mode === 'preview' ? 'Back to editor' : 'Preview';
  $('#preview').classList.toggle('on', ui.mode === 'preview');
  document.body.dataset.mode = ui.mode;
  $('#truecolors').checked = ui.trueColors;
  $('#fade').checked = ui.fade;
  if (document.activeElement !== $('#title')) $('#title').value = store.doc.name;
  for (const b of $('#tools').children) b.classList.toggle('on', b.dataset.tool === ui.tool && !ui.placing);
  const banner = $('#banner');
  banner.style.display = ui.placing ? 'flex' : 'none';
  if (ui.placing) banner.firstElementChild.textContent = `Click a wall to place the ${ui.placing.kind === 'door' ? 'door' : 'LED screen'} · Esc to cancel`;
  $('#stage').classList.toggle('placing', !!ui.placing);
}

// ---------------------------------------------------------------- "+" add menu on a clicked wall
let plusKey = '';
export function updatePlus() {
  const el = $('#plus');
  const pt = store.ui.mode === 'build' && store.ui.tool === 'select' && !store.ui.placing ? engine.plusPoint() : null;
  const key = pt ? `${Math.round(pt.x)},${Math.round(pt.y)}` : '';
  if (key === plusKey && (pt ? el.style.display === 'block' : el.style.display === 'none')) return;
  plusKey = key;
  if (!pt) { el.style.display = 'none'; el.classList.remove('open'); return; }
  el.style.display = 'block';
  el.style.transform = `translate(${pt.x}px, ${pt.y}px)`;
}

// ---------------------------------------------------------------- face modal (preview)
function showFace(pick) {
  if (!pick.face) return;
  const item = findItem(pick.kind, pick.id, store.doc);
  if (!item) return;
  const f = item.faces[pick.face];
  const img = f.image ? store.doc.images[f.image] : null;
  const rec = recommendedPx(pick.kind, item, pick.face, store.doc);
  const title = faceTitle(pick.kind, item, pick.face);
  const media = !img ? `<span class="swatch-label">${f.color.toUpperCase()}</span>`
    : img.kind === 'video' ? `<video src="${img.src}" autoplay muted loop controls playsinline crossorigin="anonymous"></video>`
      : `<img src="${img.src}" alt="${esc(title)}">`;
  $('#modal-body').innerHTML = `
    <div class="mh"><div><h2>${esc(title)}</h2>
      <p>${img ? `${img.kind === 'video' ? 'Video' : 'Design'}: ${esc(img.name)} · ${img.w} × ${img.h} px` : 'No design uploaded — solid colour'} · Face size ${rec.w} × ${rec.h} px</p></div>
      <button class="x" data-act="close-modal" aria-label="Close">✕</button></div>
    <div class="mcols">
      <div class="mimg" style="${img ? '' : `background:${f.color}`}">${media}</div>
      ${commentsEnabled() ? '<aside id="thread-host"></aside>' : ''}
    </div>`;
  $('#modal').classList.add('open');
  if (commentsEnabled()) {
    refreshComments().then(() => mountThread($('#thread-host'), targetKey(pick.kind, pick.id, pick.face)));
    $('#thread-host').innerHTML = '<p class="empty" style="padding:16px">Loading comments…</p>';
  }
}

// ---------------------------------------------------------------- share dialog
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.round(m / 60)} h ago`; };

function openShare() {
  const body = $('#modal-body');
  const draw = (status = '', error = '') => {
    const sh = store.doc.share;
    const head = `<div class="mh"><div><h2>Share this booth</h2><p>Stakeholders get a read-only 3D preview they can comment on</p></div>
      <button class="x" data-act="close-modal" aria-label="Close">✕</button></div>`;
    if (!isConfigured()) {
      body.innerHTML = `${head}<div class="sharebody">
        <p><b>One-time setup needed.</b> Sharing keeps a published copy of the booth, its artwork and the comments in a free Supabase project.</p>
        <ol>
          <li>Create a project at supabase.com and run <code>supabase/setup.sql</code> in its SQL editor.</li>
          <li>Copy the project URL and anon key into <code>src/config.js</code>.</li>
          <li>Reload this page, then click Share again.</li>
        </ol>
        <p class="hint">Step-by-step: <code>supabase/SETUP.md</code>.</p></div>`;
      return;
    }
    const link = sh ? shareLink(sh.id) : '';
    const local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
    body.innerHTML = `${head}<div class="sharebody">
      ${sh ? `
        <label class="fld">Share link
          <div class="copyrow"><input id="sharelink" readonly value="${esc(link)}"><button class="btn" id="copylink">Copy</button></div></label>
        <p class="hint">Version ${sh.version ?? 1} published ${sh.publishedAt ? ago(sh.publishedAt) : ''}. The link always shows the latest <b>published</b> version, and your edits stay private until you publish again. Comments carry over between versions.</p>
        ${local ? '<p class="warn">This link points at <b>localhost</b>, so it only opens on this computer. Host the app (see supabase/SETUP.md) to send it to stakeholders.</p>' : ''}`
      : `<p>Publishing creates a link anyone can open to rotate the booth, click any face to see its design, and leave comments. Nothing is uploaded until you click Publish.</p>`}
      <div class="status" id="sharestatus">${esc(status)}</div>
      <div class="err" role="alert">${esc(error)}</div>
      <button class="btn primary" id="dopublish">${sh ? 'Publish update' : 'Publish booth'}</button>
    </div>`;
    $('#copylink')?.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(link); } catch { $('#sharelink').select(); document.execCommand('copy'); }
      $('#copylink').textContent = 'Copied ✓';
    });
    $('#dopublish').addEventListener('click', async () => {
      const btn = $('#dopublish'); btn.disabled = true;
      try {
        const res = await publish(store.doc, (m) => { $('#sharestatus').textContent = m; });
        setShare(res.share);
        refreshComments();
        draw('Published ✓');
      } catch (e) { draw('', e.message); }
    });
  };
  draw();
  $('#modal').classList.add('open');
}
export function closeModal() { $('#modal').classList.remove('open'); }

// ---------------------------------------------------------------- My booths
/** Every booth published from this browser: reopen it for editing, copy/view its link, see its open comments. */
export async function openBooths() {
  const body = $('#modal-body');
  const head = `<div class="mh"><div><h2>My booths</h2><p>Booths you've published from this browser</p></div>
    <button class="x" data-act="close-modal" aria-label="Close">✕</button></div>`;
  body.innerHTML = `${head}<div class="sharebody"><p class="hint">Loading…</p></div>`;
  $('#modal').classList.add('open');
  await flushNow(); // make sure the booth you're working on is in the list with its latest edits
  const items = await listBooths();
  const current = store.doc.share?.id;
  const rows = items.map((b) => `
    <li class="bl-row" data-id="${esc(b.id)}">
      <div class="bl-main">
        <div class="bl-name">${esc(b.name)}${b.id === current ? ' <span class="bl-now">open now</span>' : ''}</div>
        <div class="bl-meta">v${b.version}${b.publishedAt ? ` · published ${ago(b.publishedAt)}` : ''} · ${fmt(b.w)} × ${fmt(b.d)} ft · <span class="bl-cm">checking comments…</span></div>
      </div>
      <div class="bl-btns">
        <button class="btn primary" data-bl="open" ${b.id === current ? 'disabled' : ''}>Open</button>
        <button class="btn" data-bl="copy">Copy link</button>
        <a class="btn" data-bl="view" href="${esc(shareLink(b.id))}" target="_blank" rel="noopener">View</a>
        <button class="btn danger" data-bl="forget" title="Remove from this list (the published link keeps working)">Remove</button>
      </div>
    </li>`).join('');
  body.innerHTML = `${head}<div class="sharebody">
    ${items.length ? `<ul class="bl">${rows}</ul>` : '<p>Nothing here yet. When you click <b>Share → Publish booth</b>, the booth is added to this list.</p>'}
    <p class="hint">Opening a booth loads your latest working copy, including edits you haven't published yet. This list lives in this browser only — use <b>Save</b> to keep a file as a backup.</p>
  </div>`;
  // open-comment counts, fetched in the background
  for (const b of items) {
    const el = body.querySelector(`.bl-row[data-id="${CSS.escape(b.id)}"] .bl-cm`);
    if (!el || !isConfigured()) { if (el) el.textContent = 'sharing not set up'; continue; }
    listComments(b.id).then((list) => {
      const roots = (list || []).filter((c) => !c.parent_id);
      const open = roots.filter((c) => !c.resolved).length;
      el.textContent = open ? `${open} open comment${open > 1 ? 's' : ''}` : roots.length ? 'all comments resolved' : 'no comments yet';
      el.classList.toggle('has', open > 0);
    }).catch(() => { el.textContent = 'comments unavailable'; });
  }
  body.querySelector('.bl')?.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-bl]');
    const row = e.target.closest('.bl-row');
    if (!btn || !row) return;
    const id = row.dataset.id, act = btn.dataset.bl;
    if (act === 'copy') {
      const link = shareLink(id);
      try { await navigator.clipboard.writeText(link); } catch { const t = document.createElement('input'); t.value = link; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
      btn.textContent = 'Copied ✓';
    } else if (act === 'forget') {
      if (btn.dataset.sure !== '1') { btn.dataset.sure = '1'; btn.textContent = 'Sure? Click again'; return; }
      await forgetBooth(id); openBooths();
    } else if (act === 'open') {
      const here = store.doc;
      if (hasContent(here) && !here.share && !window.confirm('The booth you are working on has not been published or saved to a file, and it will be replaced. Open the other booth anyway?')) return;
      const doc = await loadBooth(id);
      if (!doc) { toast('That booth could not be loaded.'); return; }
      store.load(doc);
      store.setUi({ tool: 'select', selection: null, placing: null });
      engine.resetView();
      refreshComments();
      closeModal();
      toast(`Opened “${doc.name}”`);
    }
  });
}

// ---------------------------------------------------------------- events
async function handleUpload(file) {
  const target = pendingUpload;
  pendingUpload = null;
  if (!file || !target) return;
  if (target.kind !== 'screen' && file.type.startsWith('video/')) { toast('Only LED screens can play video.'); return; }
  try {
    const rec = await readMediaFile(file);
    const id = addImage(rec);
    setFace(target.kind, target.id, target.face, { image: id });
    const item = findItem(target.kind, target.id, store.doc);
    if (item) {
      const r = recommendedPx(target.kind, item, target.face, store.doc);
      const ratio = (rec.w / rec.h) / (r.w / r.h);
      if (Math.abs(ratio - 1) > 0.03) {
        toast(`${rec.kind === 'video' ? 'Video' : 'Image'} is ${rec.w}×${rec.h}px but this face is ${r.w}×${r.h}px — it will be stretched to fit. Choose "Fill & crop" to avoid distortion.`);
      } else if (rec.downscaled) toast('Large image was scaled down to 4096 px for performance.');
    }
  } catch (err) { toast(err.message); }
}

function addLibraryObject(type) {
  const t = OBJECT_LIBRARY.find((x) => x.type === type);
  if (!t) return;
  const n = store.doc.objects.filter((o) => o.type === type).length + 1;
  const { booth } = store.doc;
  const k = (n - 1) % 5;
  addObject({
    type, name: `${t.name} ${n}`, w: t.w, l: t.l, h: t.h, color: t.color,
    x: Math.min(booth.w - t.w / 2, booth.w / 2 + k * 0.6), z: Math.min(booth.d - t.l / 2, booth.d / 2 + k * 0.6),
  });
  store.setUi({ tool: 'select' });
}

function addToWall(kind, wallId) {
  const { ui, doc } = store;
  const wall = doc.walls.find((x) => x.id === wallId);
  if (!wall) return;
  const spec = kind === 'door' ? ui.doorSpec : ui.screenSpec;
  const face = ui.screenSpec.face;
  const f = findFreeSpot(kind, wallId, face, spec);
  if (!f) { toast(kind === 'door' ? "There's no room for a door on this wall." : "There's no room for an LED screen on that face."); return; }
  if (kind === 'door') addDoor(wallId, f.t, spec); else addScreen(wallId, face, f.t, f.y, spec);
}

function onPanelClick(e) {
  const el = e.target.closest('[data-act]');
  if (!el) return;
  const act = el.dataset.act;
  const ui = store.ui;
  const faceEl = el.closest('.face');
  const v = el.dataset.v;
  switch (act) {
    case 'goto-sec': gotoSection(el.dataset.sec); break;
    case 'tool': store.setUi({ tool: el.dataset.tool, placing: null }); break;
    case 'newh': store.setUi({ newWallHeight: parseFloat(v) }); break;
    case 'pick': store.setUi({ selection: { kind: el.dataset.kind, id: el.dataset.id }, tool: 'select' }); break;
    case 'del': deleteItem(el.dataset.kind, el.dataset.id); break;
    case 'flip': { const w = store.doc.walls.find((x) => x.id === el.dataset.id); if (w) updateWall(w.id, { flip: !w.flip }); break; }
    case 'goto-designs': {
      closedGroups.delete(`${el.dataset.kind}:${el.dataset.id}`);
      store.setUi({ tool: 'select', selection: { kind: el.dataset.kind, id: el.dataset.id } });
      gotoSection('designs');
      setTimeout(() => $(`.grp[data-key="${el.dataset.kind}:${el.dataset.id}"]`)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
      break;
    }
    // doors
    case 'door-spec-type': store.setUi({ doorSpec: { ...ui.doorSpec, type: v } }); break;
    case 'door-preset': store.setUi({ doorSpec: { ...ui.doorSpec, type: 'pull', w: +el.dataset.w, h: +el.dataset.h, panels: +el.dataset.panels } }); break;
    case 'door-spec-panels': store.setUi({ doorSpec: { ...ui.doorSpec, panels: +v } }); break;
    case 'door-panels': {
      const d = store.doc.doors.find((x) => x.id === selOf('door')?.id);
      if (!d) break;
      const cur = d.leaves || [{ kind: 'door', glass: 'solid' }];
      const leaves = +v === 2 ? [cur[0], cur[1] || { kind: 'door', glass: cur[0].glass }] : [cur[0]];
      updateDoor(d.id, { leaves });
      break;
    }
    case 'leaf-kind': case 'leaf-glass': {
      const d = store.doc.doors.find((x) => x.id === el.dataset.id);
      if (!d) break;
      const i = +el.dataset.i, key = act === 'leaf-kind' ? 'kind' : 'glass';
      updateDoor(d.id, { leaves: (d.leaves || []).map((l, j) => (j === i ? { ...l, [key]: v } : l)) });
      break;
    }
    case 'door-spec-glass': store.setUi({ doorSpec: { ...ui.doorSpec, glass: v } }); break;
    case 'door-type': { const d = selOf('door'); if (d) updateDoor(d.id, { type: v }); break; }
    case 'door-open': { const d = store.doc.doors.find((x) => x.id === el.dataset.id); if (d) updateDoor(d.id, { open: !d.open }); break; }
    case 'add-door-wall': addToWall('door', el.dataset.id); break;
    // screens
    case 'sc-preset': store.setUi({ screenSpec: { ...ui.screenSpec, w: +el.dataset.w, h: +el.dataset.h } }); break;
    case 'sc-spec-face': store.setUi({ screenSpec: { ...ui.screenSpec, face: v } }); break;
    case 'sc-face': moveScreenFace(el.dataset.id, v); break;
    case 'add-led-wall': addToWall('screen', el.dataset.id); break;
    case 'place': store.setUi({ placing: { kind: el.dataset.kind }, tool: 'select' }); break;
    // objects
    case 'add-lib': addLibraryObject(el.dataset.type); break;
    case 'tpl': { const t = CUSTOM_TEMPLATES[+el.dataset.i]; objForm = { ...objForm, name: t.name, w: t.w, l: t.l, h: t.h }; renderPanel(); break; }
    case 'add-object': {
      readObjForm();
      addObject({ ...objForm, type: 'box', w: Math.max(0.25, objForm.w), l: Math.max(0.25, objForm.l), h: Math.max(0.25, objForm.h) });
      objForm = { ...objForm, name: '' };
      store.setUi({ tool: 'select' });
      break;
    }
    case 'rotate': rotateObject(el.dataset.id); break;
    case 'dup': duplicateObject(el.dataset.id); break;
    case 'preview': togglePreview(); break;
    case 'pick-face': if (faceEl) store.setUi({ selection: { kind: faceEl.dataset.kind, id: faceEl.dataset.id, face: faceEl.dataset.face }, tool: 'select' }); break;
    case 'upload': {
      pendingUpload = { kind: faceEl.dataset.kind, id: faceEl.dataset.id, face: faceEl.dataset.face };
      const input = $('#file');
      input.accept = pendingUpload.kind === 'screen' ? 'image/jpeg,image/png,image/webp,video/mp4,video/webm' : 'image/jpeg,image/png,image/webp';
      input.value = ''; input.click(); break;
    }
    case 'open-comments': if (faceEl) showFace({ kind: faceEl.dataset.kind, id: faceEl.dataset.id, face: faceEl.dataset.face }); break;
    case 'rm-img': setFace(faceEl.dataset.kind, faceEl.dataset.id, faceEl.dataset.face, { image: null }); break;
    default: break;
  }
}

function moveScreenFace(id, face) {
  const s = store.doc.screens.find((x) => x.id === id);
  if (!s || s.face === face) return;
  if (!canPlaceScreen(store.doc, s.wallId, face, s.t, s.y, s.w, s.h, s.id)) { toast("It doesn't fit on that face (something is in the way)."); renderPanel(); return; }
  updateScreen(id, { face });
}

function readObjForm() {
  const g = (id) => $(id);
  if (!g('#ob-w')) return;
  objForm = {
    name: g('#ob-name').value,
    w: numVal(g('#ob-w'), 0.25, 60, 4), l: numVal(g('#ob-l'), 0.25, 60, 2), h: numVal(g('#ob-h'), 0.25, 40, 3),
    color: g('#ob-color').value,
  };
}

function applySize(w, d) {
  const { booth } = store.doc;
  if (w === booth.w && d === booth.d) return;
  const out = wallsOutsideBooth(w, d);
  if (out && !window.confirm(`${out} wall${out > 1 ? 's' : ''} fall outside the new size and will be removed. Continue?`)) { renderPanel(); return; }
  setBooth(w, d);
  engine.resetView();
}

function onPanelInput(e) {
  const t = e.target;
  if (t.classList.contains('face-color')) {
    const faceEl = t.closest('.face');
    setFace(faceEl.dataset.kind, faceEl.dataset.id, faceEl.dataset.face, { color: t.value }, true);
    t.nextElementSibling.style.background = t.value;
    faceEl.querySelector('.thumb').style.background = t.value;
  }
}

function setDim(kind, t, getRange) {
  const doc = store.doc;
  const item = findItem(kind, t.dataset.id, doc);
  if (!item) return;
  const k = t.dataset.k;
  const [min, max] = getRange(k);
  const val = numVal(t, min, max, item[k]);
  const next = { ...item, [k]: val };
  const ok = kind === 'door' ? canPlaceDoor(doc, item.wallId, item.t, next.w, next.h, item.id)
    : canPlaceScreen(doc, item.wallId, item.face, item.t, next.y, next.w, next.h, item.id);
  if (!ok) { toast("That size doesn't fit where it is — move it first or pick a smaller size."); renderPanel(); return; }
  (kind === 'door' ? updateDoor : updateScreen)(item.id, { [k]: val });
}

function onPanelChange(e) {
  const t = e.target;
  if (t.classList.contains('face-color')) { store.end(); return; }
  if (t.classList.contains('face-fit')) {
    const faceEl = t.closest('.face');
    setFace(faceEl.dataset.kind, faceEl.dataset.id, faceEl.dataset.face, { fit: t.value });
    return;
  }
  switch (t.id) {
    case 'newh': store.setUi({ newWallHeight: numVal(t, 1, 40, 8) }); break;
    case 'wh': updateWall(t.dataset.id, { height: numVal(t, 1, 40, 8) }); break;
    case 'wl': {
      const w = store.doc.walls.find((x) => x.id === t.dataset.id);
      if (!w) break;
      const max = w.axis === 'x' ? store.doc.booth.w : store.doc.booth.d;
      const len = Math.round(numVal(t, 1, max - w.a, wallLength(w)));
      if (!setWallGeom(w.id, { a: w.a, b: w.a + len, line: w.line }, 'resize')) toast("That length doesn't fit (it would hit another wall or leave a door hanging).");
      renderPanel();
      break;
    }
    case 'so-name': updateObject(t.dataset.id, { name: t.value.trim() || 'Object' }); break;
    case 'dr-name': store.commit((d) => ({ ...d, doors: d.doors.map((x) => (x.id === t.dataset.id ? { ...x, name: t.value.trim() || 'Door' } : x)) })); break;
    case 'sc-name': store.commit((d) => ({ ...d, screens: d.screens.map((x) => (x.id === t.dataset.id ? { ...x, name: t.value.trim() || 'LED screen' } : x)) })); break;
    case 'pname': store.commit((d) => ({ ...d, name: t.value.trim() || 'Untitled booth' })); break;
    case 'bw': case 'bd': applySize(Math.round(numVal($('#bw'), 4, 100, 8)), Math.round(numVal($('#bd'), 4, 100, 8))); break;
    case 'dr-w': store.setUi({ doorSpec: { ...store.ui.doorSpec, w: numVal(t, 2, 20, 3) } }); break;
    case 'dr-h': store.setUi({ doorSpec: { ...store.ui.doorSpec, h: numVal(t, 5, 14, 7) } }); break;
    case 'sc-w': store.setUi({ screenSpec: { ...store.ui.screenSpec, w: numVal(t, 0.5, 40, 4.7) } }); break;
    case 'sc-h': store.setUi({ screenSpec: { ...store.ui.screenSpec, h: numVal(t, 0.5, 30, 2.65) } }); break;
    case 'ob-name': case 'ob-w': case 'ob-l': case 'ob-h': case 'ob-color': readObjForm(); break;
    default:
      if (t.classList.contains('so-dim')) {
        const o = store.doc.objects.find((x) => x.id === t.dataset.id);
        if (o) updateObject(o.id, { [t.dataset.k]: numVal(t, 0.25, 60, o[t.dataset.k]) });
      } else if (t.classList.contains('dr-dim')) setDim('door', t, (k) => (k === 'w' ? [2, 20] : [5, 14]));
      else if (t.classList.contains('sc-dim')) setDim('screen', t, (k) => (k === 'w' ? [0.5, 40] : k === 'h' ? [0.5, 30] : [0, 30]));
  }
}

export function togglePreview() {
  const entering = store.ui.mode !== 'preview';
  closeModal();
  store.setUi({ mode: entering ? 'preview' : 'build', selection: null, placing: null });
  if (entering) engine.resetView();
}

// ---------------------------------------------------------------- init
export function initUI(eng) {
  engine = eng;
  const panel = $('#panel');
  panel.addEventListener('click', onPanelClick);
  panel.addEventListener('input', onPanelInput);
  panel.addEventListener('change', onPanelChange);
  panel.addEventListener('scroll', () => updateActiveNav(), { passive: true });
  panel.addEventListener('toggle', (e) => {
    const d = e.target.closest?.('details');
    if (!d) return;
    if (d.classList.contains('sec')) { d.open ? collapsed.delete(d.dataset.sec) : collapsed.add(d.dataset.sec); saveSet('booth-collapsed', collapsed); updateActiveNav(); }
    else if (d.classList.contains('grp')) d.open ? closedGroups.delete(d.dataset.key) : closedGroups.add(d.dataset.key);
  }, true);
  // dragging a door / LED tile onto the 3D view (the store is mutated without a re-render so the drag isn't interrupted)
  panel.addEventListener('dragstart', (e) => {
    const t = e.target.closest?.('[data-drag]');
    if (!t) return;
    e.dataTransfer.setData('text/plain', t.dataset.drag);
    e.dataTransfer.effectAllowed = 'copy';
    store.ui.placing = { kind: t.dataset.drag, dragging: true };
    store.ui.tool = 'select';
  });
  panel.addEventListener('dragend', () => {
    if (store.ui.placing?.dragging) { store.ui.placing = null; engine.cancelDrag(); renderChrome(); }
  });
  $('#secnav').addEventListener('click', onPanelClick);
  $('#tools').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tool]');
    if (b) store.setUi({ tool: b.dataset.tool, placing: null });
  });
  $('#banner').addEventListener('click', () => store.setUi({ placing: null }));
  $('#plus').addEventListener('click', (e) => {
    const add = e.target.closest('[data-add]');
    const el = $('#plus');
    if (add) { engine.addAtPlus(add.dataset.add); el.style.display = 'none'; el.classList.remove('open'); return; }
    if (e.target.closest('.plus-btn')) el.classList.toggle('open');
  });
  $('#file').addEventListener('change', (e) => handleUpload(e.target.files[0]));

  $('#v-iso').onclick = () => engine.goIso();
  $('#v-free').onclick = () => store.setUi({ view: 'free' });
  $('#rot-l').onclick = () => engine.rotate90(-1);
  $('#rot-r').onclick = () => engine.rotate90(1);
  $('#zoom-in').onclick = () => engine.zoomBy(1.3);
  $('#zoom-out').onclick = () => engine.zoomBy(1 / 1.3);
  $('#zoom-fit').onclick = () => engine.resetView();
  $('#undo').onclick = () => store.undo();
  $('#redo').onclick = () => store.redo();
  $('#preview').onclick = togglePreview;
  $('#save').onclick = () => saveProject();
  $('#png').onclick = () => exportPNG(engine);
  $('#share').onclick = openShare;
  $('#mybooths').onclick = openBooths;
  $('#open').onclick = () => { $('#openfile').value = ''; $('#openfile').click(); };
  $('#openfile').addEventListener('change', async (e) => {
    const f = e.target.files[0];
    if (!f) return;
    try { store.load(await loadProjectFile(f)); engine.resetView(); toast(`Opened “${store.doc.name}”`); } catch (err) { toast(err.message); }
  });
  $('#title').addEventListener('change', (e) => store.commit((d) => ({ ...d, name: e.target.value.trim() || 'Untitled booth' })));
  $('#truecolors').onchange = (e) => store.setUi({ trueColors: e.target.checked });
  $('#fade').onchange = (e) => store.setUi({ fade: e.target.checked });
  $('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal' || e.target.closest('[data-act="close-modal"]')) closeModal(); });

  store.subscribe((meta) => {
    renderChrome();
    if (!meta.silent) renderPanel();
  });
  renderChrome();
  renderPanel();
}

export const openFace = showFace;
export { renderPanel as rerenderPanel };
