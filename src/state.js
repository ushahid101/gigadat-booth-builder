// Document model + store (with undo/redo). Units: 1 three.js unit = 1 ft = one 100px Figma square.
//
// doc = {
//   version, name,
//   booth:   { w, d, front:'z+'|'z-'|'x+'|'x-' },
//   defaults:{ wallHeight },
//   walls:   [{ id, name:'A', axis:'x'|'z', line, a, b, height, flip, faces:{ inside, outside } }],
//   doors:   [{ id, name, wallId, t, w, h, type:'pull'|'sliding', open, faces:{ inside, outside } }],
//   screens: [{ id, name, wallId, face:'inside'|'outside', t, y, w, h, faces:{ screen } }],
//   objects: [{ id, name, type, w, l, h, x, z, rot, faces }],   // type 'box' (custom) has 5 face slots, library types one 'body'
//   images:  { [id]: { src (dataURL / URL), w, h, name, kind?:'video' } }
// }
// face = { color:'#rrggbb', image: id|null, fit:'stretch'|'cover' }
//
// A wall on axis 'x' runs along x at z = line from a to b; on axis 'z' it runs along z at x = line.
// Doors/screens hang off a wall by `t` = distance from wall.a to their centre, so they travel with the wall.
import { wallShape, validRange, T } from './geometry.js';

export { T as WALL_THICKNESS };
export const PX_PER_FT = 100;
export const DEFAULT_WALL_COLOR = '#dfe2e7';
export const DEFAULT_OBJECT_COLOR = '#161616';
export const DEFAULT_BOOTH = 8;
export const FRONT_ORDER = ['z+', 'x-', 'z-', 'x+']; // clockwise on screen in the default isometric view

export const DOOR_PRESETS = [
  { key: 'single', label: 'Single 3 × 7', w: 3, h: 7, panels: 1 },
  { key: 'double', label: 'Double 6 × 7', w: 6, h: 7, panels: 2 },
];
export const SCREEN_PRESETS = [
  { label: '55″', w: 4, h: 2.25 },
  { label: '65″', w: 4.7, h: 2.65 },
  { label: '75″', w: 5.45, h: 3.05 },
  { label: 'Video wall 8 × 4.5', w: 8, h: 4.5 },
];
export const OBJECT_LIBRARY = [
  { type: 'chair', name: 'Chair', w: 1.6, l: 1.7, h: 3, color: '#3b3f46' },
  { type: 'stool', name: 'Bar stool', w: 1.3, l: 1.3, h: 2.6, color: '#3b3f46' },
  { type: 'armchair', name: 'Armchair', w: 2.6, l: 2.6, h: 2.8, color: '#475569' },
  { type: 'sofa', name: 'Sofa', w: 6.5, l: 3, h: 2.8, color: '#475569' },
  { type: 'table-rect', name: 'Rectangular table', w: 6, l: 2.5, h: 2.5, color: '#e5e7eb' },
  { type: 'table-round', name: 'Round table', w: 3.5, l: 3.5, h: 2.5, color: '#e5e7eb' },
  { type: 'coffee-table', name: 'Coffee table', w: 3.5, l: 2, h: 1.4, color: '#e5e7eb' },
];

let uidCounter = 0;
export const newId = (p) => `${p}_${Date.now().toString(36)}${(uidCounter++).toString(36)}`;
export const face = (color = DEFAULT_WALL_COLOR) => ({ color, image: null, fit: 'stretch' });

export function emptyDoc(w = DEFAULT_BOOTH, d = DEFAULT_BOOTH) {
  return {
    version: 2,
    name: 'Untitled booth',
    booth: { w, d, front: 'z+' },
    defaults: { wallHeight: 8 },
    wallCounter: 0, objectCounter: 0, doorCounter: 0, screenCounter: 0,
    walls: [], doors: [], screens: [], objects: [],
    images: {},
    share: null, // { id, editKey, uploaded:{imageId:path}, version } once published
  };
}

/** Validate a parsed project and fill in anything older files lack. */
export function normalizeDoc(d) {
  if (!d || !d.booth || !Array.isArray(d.walls) || !Array.isArray(d.objects)) throw new Error('That does not look like a booth project file.');
  const base = emptyDoc(d.booth.w, d.booth.d);
  return {
    ...base, ...d,
    booth: { ...base.booth, ...d.booth, front: FRONT_ORDER.includes(d.booth.front) ? d.booth.front : 'z+' },
    doors: (d.doors || []).map((x) => (x.leaves ? x : { ...x, leaves: Array.from({ length: x.type !== 'sliding' && x.w >= 5 ? 2 : 1 }, () => ({ kind: 'door', glass: x.glass || 'solid' })) })), screens: d.screens || [],
    objects: d.objects.map((o) => (o.type ? o : { ...o, type: 'box' })),
    images: d.images || {},
    defaults: { ...base.defaults, ...(d.defaults || {}) },
  };
}

// ---------- naming / lookup ----------
export function letters(n) { // 0 -> A, 25 -> Z, 26 -> AA
  let s = '';
  n += 1;
  while (n > 0) { const r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); }
  return s;
}
export const wallLabel = (wall) => `Wall ${wall.name}`;
export const WALL_FACES = ['inside', 'outside'];
export const DOOR_FACES = ['inside', 'outside'];
export const SCREEN_FACES = ['screen'];
export const BOX_FACES = ['front', 'back', 'left', 'right', 'top'];
export const OBJECT_FACES = BOX_FACES; // kept for older imports
const cap = (s) => s[0].toUpperCase() + s.slice(1);

export const KINDS = ['wall', 'door', 'screen', 'object'];
const KEY = { wall: 'walls', door: 'doors', screen: 'screens', object: 'objects' };
export const listFor = (kind, d) => d[KEY[kind]];
export const findItem = (kind, id, d) => listFor(kind, d).find((x) => x.id === id);
export const isBox = (o) => !o.type || o.type === 'box';
export function faceKeysFor(kind, item) {
  if (kind === 'wall' || kind === 'door') return WALL_FACES;
  if (kind === 'screen') return SCREEN_FACES;
  return isBox(item) ? BOX_FACES : ['body'];
}
export const faceTitle = (kind, item, faceKey) => `${kind === 'wall' ? wallLabel(item) : item.name} - ${cap(faceKey)}`;
export const kindLabel = (kind) => ({ wall: 'wall', door: 'door', screen: 'LED screen', object: 'object' }[kind]);

/** Every image/video id some face still references. */
export function usedImageIds(d) {
  const used = new Set();
  for (const k of KINDS) for (const it of listFor(k, d)) for (const f of Object.values(it.faces)) if (f.image && d.images[f.image]) used.add(f.image);
  return used;
}

// ---------- geometry helpers ----------
export const wallLength = (w) => w.b - w.a;
/** +1 / -1: which side (along the wall's normal) is the "inside" face = the side facing the booth centre. */
export function insideSign(wall, booth) {
  const c = wall.axis === 'x' ? booth.d / 2 : booth.w / 2;
  let s = c >= wall.line ? 1 : -1;
  if (wall.flip) s = -s;
  return s;
}
export const faceSide = (wall, booth, faceKey) => (faceKey === 'inside' ? insideSign(wall, booth) : -insideSign(wall, booth));
export const objectFootprint = (o) => (o.rot % 180 === 0 ? { ex: o.w / 2, ez: o.l / 2 } : { ex: o.l / 2, ez: o.w / 2 });
export const doorHeight = (door, wall) => Math.min(door.h, wall.height - 0.5);

/** Visible length of a wall face (differs from the grid length at mitred / trimmed joints). */
export function faceLength(wall, d, faceKey) {
  const shape = wallShape(wall, d.walls);
  const side = faceSide(wall, d.booth, faceKey);
  return shape.s1[side] - shape.s0[side];
}

/** Recommended artwork size (px) for a face, from the 100 px = 1 ft rule. */
export function recommendedPx(kind, item, faceKey, d = doc) {
  const r = (n) => Math.round(n * PX_PER_FT);
  if (kind === 'wall') return { w: r(faceLength(item, d, faceKey)), h: r(item.height) };
  if (kind === 'door') return { w: r(item.w), h: r(item.h) };
  if (kind === 'screen') return { w: r(item.w), h: r(item.h) };
  if (!isBox(item)) return { w: r(item.w), h: r(item.h) };
  if (faceKey === 'front' || faceKey === 'back') return { w: r(item.w), h: r(item.h) };
  if (faceKey === 'left' || faceKey === 'right') return { w: r(item.l), h: r(item.h) };
  return { w: r(item.w), h: r(item.l) };
}

// ---------- placement validators (pure) ----------
const overlap1 = (a0, a1, b0, b1, gap = 0) => a0 < b1 + gap && b0 < a1 + gap;

export function canPlaceDoor(d, wallId, t, w, h, exceptId = null) {
  const wall = d.walls.find((x) => x.id === wallId);
  if (!wall) return false;
  const [lo, hi] = validRange(wallShape(wall, d.walls));
  const s0 = wall.a + t - w / 2, s1 = wall.a + t + w / 2;
  if (s0 < lo + 0.15 || s1 > hi - 0.15) return false;
  const dh = Math.min(h, wall.height - 0.5);
  for (const o of d.doors) {
    if (o.id === exceptId || o.wallId !== wallId) continue;
    if (overlap1(s0, s1, wall.a + o.t - o.w / 2, wall.a + o.t + o.w / 2, 0.1)) return false;
  }
  for (const sc of d.screens) {
    if (sc.wallId !== wallId) continue;
    if (overlap1(s0, s1, wall.a + sc.t - sc.w / 2, wall.a + sc.t + sc.w / 2) && sc.y < dh) return false;
  }
  return true;
}

export function canPlaceScreen(d, wallId, faceKey, t, y, w, h, exceptId = null) {
  const wall = d.walls.find((x) => x.id === wallId);
  if (!wall) return false;
  const shape = wallShape(wall, d.walls);
  const side = faceSide(wall, d.booth, faceKey);
  const s0 = wall.a + t - w / 2, s1 = wall.a + t + w / 2;
  if (s0 < shape.s0[side] + 0.05 || s1 > shape.s1[side] - 0.05) return false;
  if (y < 0 || y + h > wall.height) return false;
  for (const o of d.screens) {
    if (o.id === exceptId || o.wallId !== wallId || o.face !== faceKey) continue;
    if (overlap1(s0, s1, wall.a + o.t - o.w / 2, wall.a + o.t + o.w / 2) && overlap1(y, y + h, o.y, o.y + o.h)) return false;
  }
  for (const dr of d.doors) {
    if (dr.wallId !== wallId) continue;
    if (overlap1(s0, s1, wall.a + dr.t - dr.w / 2, wall.a + dr.t + dr.w / 2) && y < doorHeight(dr, wall)) return false;
  }
  return true;
}

function attachmentsValid(d) {
  return d.doors.every((o) => canPlaceDoor(d, o.wallId, o.t, o.w, o.h, o.id))
    && d.screens.every((o) => canPlaceScreen(d, o.wallId, o.face, o.t, o.y, o.w, o.h, o.id));
}

/** New doc with wall `id` set to `geom` ({a,b,line}). mode 'resize' keeps attachments at their absolute spot, 'move' carries them along. */
function applyWallGeom(d, id, geom, mode) {
  const wall = d.walls.find((x) => x.id === id);
  const shift = mode === 'resize' ? geom.a - wall.a : 0;
  const fix = (o) => (o.wallId === id ? { ...o, t: o.t - shift } : o);
  return {
    ...d,
    walls: d.walls.map((x) => (x.id === id ? { ...x, ...geom } : x)),
    doors: d.doors.map(fix),
    screens: d.screens.map(fix),
  };
}

export function wallEditValid(d, id, geom, mode) {
  const wall = d.walls.find((x) => x.id === id);
  if (!wall) return false;
  const max = wall.axis === 'x' ? d.booth.w : d.booth.d;
  const maxLine = wall.axis === 'x' ? d.booth.d : d.booth.w;
  if (geom.b - geom.a < 1 || geom.a < 0 || geom.b > max || geom.line < 0 || geom.line > maxLine) return false;
  if (d.walls.some((o) => o.id !== id && o.axis === wall.axis && o.line === geom.line && geom.a < o.b && o.a < geom.b)) return false;
  return attachmentsValid(applyWallGeom(d, id, geom, mode));
}

// ---------- store ----------
const listeners = new Set();
let doc = emptyDoc();
let undoStack = [];
let redoStack = [];
let base = null; // checkpoint for live (drag) edits

const ui = {
  mode: 'build',      // 'build' | 'preview'
  tool: 'select',     // 'select' | 'draw'
  view: 'iso',        // 'iso' | 'free'
  selection: null,    // { kind, id, face? }
  placing: null,      // { kind:'door'|'screen' } while dropping a new door/screen onto a wall
  fade: true,
  trueColors: false,
  newWallHeight: 8,
  doorSpec: { type: 'pull', w: 3, h: 7, panels: 1, glass: 'solid' },
  screenSpec: { w: 4.7, h: 2.65, face: 'inside' },
};

function emit(meta = {}) { for (const l of listeners) l(meta); }

function fixSelection() {
  const s = ui.selection;
  if (s && !listFor(s.kind, doc).some((x) => x.id === s.id)) ui.selection = null;
}

export const store = {
  get doc() { return doc; },
  get ui() { return ui; },
  get canUndo() { return undoStack.length > 0; },
  get canRedo() { return redoStack.length > 0; },
  subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },

  setUi(patch, meta) { Object.assign(ui, patch); emit({ ui: true, ...meta }); },

  /** Apply an undoable change. fn(doc) must return a new doc (or the same doc for no-op). */
  commit(fn, meta) {
    const next = fn(doc);
    if (next === doc) return;
    undoStack.push(doc);
    if (undoStack.length > 100) undoStack.shift();
    redoStack = [];
    doc = next;
    fixSelection();
    emit({ doc: true, ...meta });
  },
  /** Live (non-undoable) edit during a drag; call end() when finished to record one undo step. */
  live(fn, meta) {
    if (base === null) base = doc;
    doc = fn(doc);
    emit({ doc: true, live: true, ...meta });
  },
  end() {
    if (base === null) return;
    if (base !== doc) { undoStack.push(base); redoStack = []; }
    base = null;
    emit({ doc: true });
  },
  undo() { if (!undoStack.length) return; redoStack.push(doc); doc = undoStack.pop(); fixSelection(); emit({ doc: true }); },
  redo() { if (!redoStack.length) return; undoStack.push(doc); doc = redoStack.pop(); fixSelection(); emit({ doc: true }); },
  load(next) {
    undoStack = []; redoStack = []; base = null; doc = next; ui.selection = null; ui.placing = null;
    ui.newWallHeight = next.defaults?.wallHeight ?? 8;
    emit({ doc: true, loaded: true });
  },
};

// ---------- actions ----------
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const upd = (key, id, patch) => (d) => ({ ...d, [key]: d[key].map((x) => (x.id === id ? { ...x, ...patch } : x)) });
const run = (fn, live) => (live ? store.live(fn, { silent: true }) : store.commit(fn));

export function addWall(axis, line, a, b) {
  const { booth } = doc;
  const max = axis === 'x' ? booth.w : booth.d;
  const maxLine = axis === 'x' ? booth.d : booth.w;
  a = clamp(a, 0, max); b = clamp(b, 0, max); line = clamp(line, 0, maxLine);
  if (b - a < 1) return null;
  if (doc.walls.some((w) => w.axis === axis && w.line === line && a < w.b && w.a < b)) return { error: 'A wall already exists there.' };
  const id = newId('wall');
  store.commit((d) => ({
    ...d,
    wallCounter: d.wallCounter + 1,
    walls: [...d.walls, {
      id, name: letters(d.wallCounter), axis, line, a, b,
      height: ui.newWallHeight, flip: false,
      faces: { inside: face(), outside: face() },
    }],
  }));
  ui.selection = { kind: 'wall', id };
  emit({ ui: true });
  return { id };
}
export const updateWall = (id, patch, live = false) => run(upd('walls', id, patch), live);
export function deleteWall(id) {
  store.commit((d) => ({
    ...d,
    walls: d.walls.filter((w) => w.id !== id),
    doors: d.doors.filter((o) => o.wallId !== id),
    screens: d.screens.filter((o) => o.wallId !== id),
  }));
}
/** Resize ('resize') or slide ('move') a wall to geom {a,b,line}. Returns false if the result would be invalid. */
export function setWallGeom(id, geom, mode, live = false) {
  if (!wallEditValid(doc, id, geom, mode)) return false;
  const w = doc.walls.find((x) => x.id === id);
  if (w.a === geom.a && w.b === geom.b && w.line === geom.line) return true;
  run((d) => applyWallGeom(d, id, geom, mode), live);
  return true;
}

// ----- doors -----
export function addDoor(wallId, t, spec = ui.doorSpec) {
  if (!canPlaceDoor(doc, wallId, t, spec.w, spec.h)) return null;
  const wall = doc.walls.find((x) => x.id === wallId);
  const id = newId('door');
  store.commit((d) => ({
    ...d,
    doorCounter: d.doorCounter + 1,
    doors: [...d.doors, {
      id, name: `Door ${d.doorCounter + 1}`, wallId, t, w: spec.w, h: spec.h, type: spec.type, open: false,
      leaves: Array.from({ length: spec.type === 'sliding' ? 1 : spec.panels || 1 }, () => ({ kind: 'door', glass: spec.glass || 'solid' })),
      faces: { inside: face('#8b919a'), outside: face('#8b919a') },
    }],
  }));
  ui.selection = { kind: 'door', id };
  emit({ ui: true });
  return { id, wall };
}
export const updateDoor = (id, patch, live = false) => run(upd('doors', id, patch), live);
export const deleteDoor = (id) => store.commit((d) => ({ ...d, doors: d.doors.filter((o) => o.id !== id) }));

// ----- LED screens -----
export function addScreen(wallId, faceKey, t, y, spec = ui.screenSpec) {
  if (!canPlaceScreen(doc, wallId, faceKey, t, y, spec.w, spec.h)) return null;
  const id = newId('led');
  store.commit((d) => ({
    ...d,
    screenCounter: d.screenCounter + 1,
    screens: [...d.screens, {
      id, name: `LED ${d.screenCounter + 1}`, wallId, face: faceKey, t, y, w: spec.w, h: spec.h,
      faces: { screen: face('#0b1220') },
    }],
  }));
  ui.selection = { kind: 'screen', id };
  emit({ ui: true });
  return { id };
}
export const updateScreen = (id, patch, live = false) => run(upd('screens', id, patch), live);
export const deleteScreen = (id) => store.commit((d) => ({ ...d, screens: d.screens.filter((o) => o.id !== id) }));

/** Find a free spot on a wall for a new door/screen by scanning outwards from the middle. */
export function findFreeSpot(kind, wallId, faceKey, spec) {
  const wall = doc.walls.find((x) => x.id === wallId);
  if (!wall) return null;
  const mid = wallLength(wall) / 2;
  const y = kind === 'screen' ? clamp((wall.height - spec.h) / 2 + 0.3, 0, Math.max(0, wall.height - spec.h)) : 0;
  for (let k = 0; k <= wallLength(wall) * 2; k++) {
    for (const sign of k === 0 ? [1] : [1, -1]) {
      const t = mid + sign * k * 0.5;
      const ok = kind === 'door' ? canPlaceDoor(doc, wallId, t, spec.w, spec.h) : canPlaceScreen(doc, wallId, faceKey, t, y, spec.w, spec.h);
      if (ok) return { t, y };
    }
  }
  return null;
}

// ----- objects -----
export function addObject(spec) {
  const id = newId('obj');
  const { booth } = doc;
  const type = spec.type || 'box';
  store.commit((d) => {
    const n = d.objectCounter + 1;
    const o = {
      id, type,
      name: (spec.name && spec.name.trim()) || `Object ${n}`,
      w: spec.w, l: spec.l, h: spec.h,
      x: spec.x ?? booth.w / 2, z: spec.z ?? booth.d / 2, rot: spec.rot ?? 0,
      faces: {},
    };
    const color = spec.color || DEFAULT_OBJECT_COLOR;
    for (const f of (type === 'box' ? [...BOX_FACES, 'bottom'] : ['body'])) o.faces[f] = face(color);
    return { ...d, objectCounter: n, objects: [...d.objects, o] };
  });
  ui.selection = { kind: 'object', id };
  emit({ ui: true });
  return id;
}
export const updateObject = (id, patch, live = false) => run(upd('objects', id, patch), live);
export const deleteObject = (id) => store.commit((d) => ({ ...d, objects: d.objects.filter((o) => o.id !== id) }));
export function duplicateObject(id) {
  const src = doc.objects.find((o) => o.id === id);
  if (!src) return;
  const nid = newId('obj');
  store.commit((d) => ({
    ...d,
    objectCounter: d.objectCounter + 1,
    objects: [...d.objects, {
      ...src, id: nid, name: `${src.name} copy`,
      x: Math.min(d.booth.w, src.x + 1), z: Math.min(d.booth.d, src.z + 1),
      faces: Object.fromEntries(Object.entries(src.faces).map(([k, v]) => [k, { ...v }])),
    }],
  }));
  ui.selection = { kind: 'object', id: nid };
  emit({ ui: true });
}
export function rotateObject(id) {
  const o = doc.objects.find((x) => x.id === id);
  if (!o) return;
  const rot = (o.rot + 90) % 360;
  const { ex, ez } = objectFootprint({ ...o, rot });
  const { booth } = doc;
  updateObject(id, {
    rot,
    x: ex * 2 <= booth.w ? clamp(o.x, ex, booth.w - ex) : booth.w / 2,
    z: ez * 2 <= booth.d ? clamp(o.z, ez, booth.d - ez) : booth.d / 2,
  });
}

/** Patch one face of any item. live=true for colour-picker drags. */
export function setFace(kind, id, faceKey, patch, live = false) {
  const key = KEY[kind];
  const fn = (d) => ({
    ...d,
    [key]: d[key].map((it) => (it.id === id
      ? { ...it, faces: { ...it.faces, [faceKey]: { ...it.faces[faceKey], ...patch } } }
      : it)),
  });
  run(fn, live);
}

export function addImage(rec) {
  const id = newId('img');
  // images are content-addressed by id only; adding one is not an undo step on its own
  doc = { ...doc, images: { ...doc.images, [id]: rec } };
  return id;
}

/** Record publish info on the doc. Not an undo step (publishing can't be undone locally). */
export function setShare(share) {
  doc = { ...doc, share };
  emit({ doc: true });
}

export function setFront(front) {
  store.commit((d) => (d.booth.front === front ? d : { ...d, booth: { ...d.booth, front } }));
}

const wallInBooth = (x, w, d) => (x.axis === 'x' ? x.line <= d && x.b <= w : x.line <= w && x.b <= d);
export function setBooth(w, d) {
  w = clamp(Math.round(w), 4, 100); d = clamp(Math.round(d), 4, 100);
  store.commit((doc0) => {
    const walls = doc0.walls.filter((x) => wallInBooth(x, w, d));
    const keep = new Set(walls.map((x) => x.id));
    const objects = doc0.objects.map((o) => {
      const { ex, ez } = objectFootprint(o);
      return {
        ...o,
        x: ex * 2 <= w ? clamp(o.x, ex, w - ex) : w / 2,
        z: ez * 2 <= d ? clamp(o.z, ez, d - ez) : d / 2,
      };
    });
    return {
      ...doc0, booth: { ...doc0.booth, w, d }, walls, objects,
      doors: doc0.doors.filter((o) => keep.has(o.wallId)),
      screens: doc0.screens.filter((o) => keep.has(o.wallId)),
    };
  });
}
export const wallsOutsideBooth = (w, d) => doc.walls.filter((x) => !wallInBooth(x, w, d)).length;

export function select(sel, meta) { store.setUi({ selection: sel }, meta); }
