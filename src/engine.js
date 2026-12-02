import * as THREE from 'three';
import {
  store, addWall, addDoor, addScreen, updateDoor, updateScreen, updateObject, setWallGeom, setFront, findFreeSpot,
  canPlaceDoor, canPlaceScreen, wallLabel, WALL_THICKNESS as T, FRONT_ORDER, faceSide, faceLength, doorHeight, objectFootprint, isBox,
} from './state.js';
import { wallShape, validRange, wallPoint, wallNormal, uSign } from './geometry.js';
import { buildWall } from './wallmesh.js';
import { buildModel } from './models.js';

const HT = T / 2;
const ISO_PHI = Math.atan(1 / Math.SQRT2);         // true isometric elevation (35.264°)
const ISO_THETA0 = -Math.PI / 4;                    // camera sits at (-x, +y, +z): long wall at back-left like the Figma
const QUARTER = Math.PI / 2;
const ACCENT = 0x2563eb;
const EDGE_COLOR = 0x2a2a2a;
const FADED = 0.1;
const REST_COLOR = '#d6d9de';   // top / ends / jambs of walls
const ARROW_LEN = 1.5, ARROW_COLOR = 0x6b7280;
const OK = 0x16a34a, BAD = 0xdc2626;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
const noRay = () => {};

function mkEdges(geom, def) {
  const l = new THREE.LineSegments(geom, new THREE.LineBasicMaterial({ color: EDGE_COLOR, transparent: true, opacity: def }));
  l.raycast = noRay; l.userData.def = def; l.userData.base = def;
  return l;
}

export class Engine {
  /**
   * @param {HTMLElement} container
   * @param {{ onFacePick:(pick:object)=>void, onHint:(info:object|null)=>void, onToast:(msg:string)=>void, onFrame?:()=>void }} hooks
   */
  constructor(container, hooks) {
    this.container = container;
    this.hooks = hooks;

    // ---- renderer / scene ----
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: false });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    container.appendChild(this.renderer.domElement);
    this.canvas = this.renderer.domElement;
    this.canvas.style.touchAction = 'none';

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#f4f4f5');
    this.ambient = new THREE.AmbientLight(0xffffff, Math.PI * 0.55);
    this.sun = new THREE.DirectionalLight(0xffffff, Math.PI * 0.45);
    this.sun.position.set(-6, 10, 2);
    this.scene.add(this.ambient, this.sun);

    this.camera = new THREE.OrthographicCamera(-10, 10, 10, -10, -500, 500);
    this.cam = { theta: ISO_THETA0, phi: ISO_PHI, zoom: 1, target: new THREE.Vector3(4, 3, 4), baseH: 9 };
    this.tween = null;

    this.floorGroup = new THREE.Group();
    this.wallGroup = new THREE.Group();
    this.attachGroup = new THREE.Group();
    this.objectGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();
    this.handleGroup = new THREE.Group();
    this.scene.add(this.floorGroup, this.wallGroup, this.attachGroup, this.objectGroup, this.overlayGroup, this.handleGroup);

    this.entries = new Map();      // "kind:id" -> entry (see _entry)
    this.texCache = new Map();     // imageId -> { tex, video, w, h, ready }
    this.videoTexs = new Set();
    this.texEpoch = 0;
    this.boothKey = '';
    this.ray = new THREE.Raycaster();
    this.floorPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

    this.hover = null;       // hovered floor edge (draw tool)
    this.drag = null;        // active pointer interaction
    this.hoverFace = null;   // hovered face (preview / select)
    this.hoverKey = '';
    this.arrowHover = false;
    this.plus = null;        // { wallId, s, y, face } — where the "+" add-menu hangs
    this.cand = null;        // current placement candidate for a door / LED screen
    this.exporting = false;
    this.lastW = 0; this.lastH = 0;

    this._buildGhost();
    this._buildHandles();
    this._buildFront();
    this._bind();
    this.resize();
    this.sync();
    this._loop = this._loop.bind(this);
    requestAnimationFrame(this._loop);
    store.subscribe((meta) => this.sync(meta));
  }

  // ================= camera =================
  _applyCamera() {
    const { theta, phi, zoom, target } = this.cam;
    const r = 80;
    this.camera.position.set(
      target.x + r * Math.cos(phi) * Math.sin(theta),
      target.y + r * Math.sin(phi),
      target.z + r * Math.cos(phi) * Math.cos(theta),
    );
    this.camera.zoom = zoom;
    this.camera.lookAt(target);
    this.camera.updateProjectionMatrix();
  }
  _fitFrustum() {
    const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
    const aspect = w / h;
    // on tall/narrow screens (phones) grow the frustum so the booth's width still fits
    const H = Math.max(this.cam.baseH, (this.cam.baseH * 0.95) / aspect);
    this.cam.viewH = H;
    this.camera.left = -H * aspect; this.camera.right = H * aspect;
    this.camera.top = H; this.camera.bottom = -H;
  }
  resize() {
    const w = this.container.clientWidth, h = this.container.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h);
    this._fitFrustum();
    this._applyCamera();
  }
  _baseH() { const { w, d } = store.doc.booth; return Math.max(9, Math.hypot(w, d) * 0.66); }
  _fitBooth(animate = true) {
    const { w, d } = store.doc.booth;
    this.cam.baseH = this._baseH();
    this._fitFrustum();
    const target = new THREE.Vector3(w / 2, 2.5, d / 2);
    if (animate) this._tweenTo({ zoom: 1, target });
    else { this.cam.zoom = 1; this.cam.target.copy(target); this._applyCamera(); }
  }
  _tweenTo({ theta, phi, zoom, target }, dur = 420) {
    const from = { theta: this.cam.theta, phi: this.cam.phi, zoom: this.cam.zoom, target: this.cam.target.clone() };
    const to = {
      theta: theta ?? from.theta, phi: phi ?? from.phi, zoom: zoom ?? from.zoom, target: target ?? from.target,
    };
    this.tween = { from, to, t0: performance.now(), dur };
  }
  _isoIndex() { return Math.round((this.cam.theta - ISO_THETA0) / QUARTER); }
  goIso() {
    const k = this._isoIndex();
    this._tweenTo({ theta: ISO_THETA0 + k * QUARTER, phi: ISO_PHI });
    store.setUi({ view: 'iso' });
  }
  rotate90(dir) {
    const k = this._isoIndex() + dir;
    this._tweenTo({ theta: ISO_THETA0 + k * QUARTER, phi: ISO_PHI });
    store.setUi({ view: 'iso' });
  }
  zoomBy(f) { this._tweenTo({ zoom: clamp(this.cam.zoom * f, 0.3, 8) }, 180); }
  resetView() {
    const { w, d } = store.doc.booth;
    this.cam.baseH = this._baseH();
    this._fitFrustum();
    this._tweenTo({ zoom: 1, target: new THREE.Vector3(w / 2, 2.5, d / 2) });
  }
  _orbit(dx, dy) {
    this.tween = null;
    this.cam.theta -= dx * 0.008;
    this.cam.phi = clamp(this.cam.phi + dy * 0.006, 0.12, 1.5);
    if (store.ui.view !== 'free') store.setUi({ view: 'free' });
    this._applyCamera();
  }
  _pan(dx, dy) {
    this.tween = null;
    const h = this.container.clientHeight || 1;
    const worldPerPx = ((this.cam.viewH || this.cam.baseH) * 2) / this.cam.zoom / h;
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 1);
    this.cam.target.addScaledVector(right, -dx * worldPerPx).addScaledVector(up, dy * worldPerPx);
    this._applyCamera();
  }

  // ================= static overlays =================
  _buildGhost() {
    const mat = new THREE.MeshBasicMaterial({ color: ACCENT, transparent: true, opacity: 0.32, depthWrite: false });
    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat);
    this.ghostBar = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0x000000 }));
    this.ghost.visible = false; this.ghostBar.visible = false;
    // door / LED placement preview
    this.placeGhost = new THREE.Mesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshBasicMaterial({ color: OK, transparent: true, opacity: 0.5, depthWrite: false, depthTest: false }),
    );
    this.placeGhost.renderOrder = 15; this.placeGhost.visible = false;
    this.overlayGroup.add(this.ghost, this.ghostBar, this.placeGhost);
  }
  _showGhost(axis, line, a, b, height) {
    const len = b - a;
    const mid = (a + b) / 2;
    if (axis === 'x') {
      this.ghost.scale.set(len, height, T); this.ghost.position.set(mid, height / 2, line);
      this.ghostBar.scale.set(len, 0.05, 0.16); this.ghostBar.position.set(mid, 0.03, line);
    } else {
      this.ghost.scale.set(T, height, len); this.ghost.position.set(line, height / 2, mid);
      this.ghostBar.scale.set(0.16, 0.05, len); this.ghostBar.position.set(line, 0.03, mid);
    }
    this.ghost.visible = true; this.ghostBar.visible = true;
  }
  _hideGhost() { this.ghost.visible = false; this.ghostBar.visible = false; }

  _buildHandles() {
    this.handles = ['a', 'b'].map((end) => {
      const m = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 20, 14),
        new THREE.MeshBasicMaterial({ color: ACCENT, depthTest: false, transparent: true }),
      );
      const ring = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 10), new THREE.MeshBasicMaterial({ color: 0xffffff, depthTest: false }));
      ring.renderOrder = 21; ring.raycast = noRay;
      m.add(ring);
      m.renderOrder = 20;
      m.userData.end = end;
      this.handleGroup.add(m);
      return m;
    });
    this.handleGroup.visible = false;
  }

  _buildFront() {
    const g = new THREE.Group();
    // a slim stroke arrow lying on the floor, pointing toward -z: shaft + open chevron head
    const L = ARROW_LEN, W = 0.07, head = 0.34;
    const pos = [];
    const stroke = (x0, z0, x1, z1) => { // flat ribbon from (x0,z0) to (x1,z1)
      const dx = x1 - x0, dz = z1 - z0, n = Math.hypot(dx, dz) || 1, nx = (-dz / n) * W / 2, nz = (dx / n) * W / 2;
      pos.push(x0 + nx, 0, z0 + nz, x0 - nx, 0, z0 - nz, x1 + nx, 0, z1 + nz, x0 - nx, 0, z0 - nz, x1 - nx, 0, z1 - nz, x1 + nx, 0, z1 + nz);
    };
    stroke(0, 0, 0, -L + 0.02);
    stroke(0, -L, -head, -L + head); stroke(0, -L, head, -L + head);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.computeVertexNormals();
    this.arrowMat = new THREE.MeshBasicMaterial({ color: ARROW_COLOR, side: THREE.DoubleSide, transparent: true, opacity: 0.85 });
    const stroked = new THREE.Mesh(geo, this.arrowMat);
    stroked.position.y = 0.03; stroked.raycast = noRay;
    g.add(stroked);
    // invisible, more generous click target
    this.arrow = new THREE.Mesh(new THREE.PlaneGeometry(1.1, L + 0.5), new THREE.MeshBasicMaterial({ visible: false, side: THREE.DoubleSide }));
    this.arrow.rotation.x = -Math.PI / 2; this.arrow.position.set(0, 0.03, -L / 2);
    g.add(this.arrow);
    const cv = document.createElement('canvas'); cv.width = 256; cv.height = 64;
    const cx = cv.getContext('2d');
    cx.font = '600 22px system-ui, sans-serif'; cx.textAlign = 'center'; cx.textBaseline = 'middle';
    if ('letterSpacing' in cx) cx.letterSpacing = '5px';
    cx.fillStyle = '#6b7280'; cx.fillText('FRONT', 128, 33);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, opacity: 0.9 }));
    label.scale.set(1.7, 0.425, 1); label.position.set(0, 0.2, 0.55); label.renderOrder = 12; label.raycast = noRay;
    g.add(label);
    this.front = g;
    this.scene.add(g);
  }
  _syncFront() {
    const { w, d, front } = store.doc.booth;
    const gap = 0.8, len = ARROW_LEN;
    const set = (x, z, rot) => { this.front.position.set(x, 0, z); this.front.rotation.y = rot; };
    if (front === 'z+') set(w / 2, d + gap + len, 0);
    else if (front === 'z-') set(w / 2, -gap - len, Math.PI);
    else if (front === 'x+') set(w + gap + len, d / 2, Math.PI / 2);
    else set(-gap - len, d / 2, -Math.PI / 2);
  }

  _buildFloor() {
    const { w, d } = store.doc.booth;
    const key = `${w}x${d}`;
    if (key === this.boothKey) return;
    this.boothKey = key;
    for (const c of [...this.floorGroup.children]) { c.geometry?.dispose(); c.material?.dispose(); this.floorGroup.remove(c); }
    const floor = new THREE.Mesh(
      new THREE.PlaneGeometry(w, d),
      new THREE.MeshLambertMaterial({ color: '#dcdcdc' }),
    );
    floor.rotation.x = -Math.PI / 2; floor.position.set(w / 2, 0, d / 2);
    this.floorGroup.add(floor);
    const pts = [];
    for (let x = 0; x <= w; x++) pts.push(x, 0.004, 0, x, 0.004, d);
    for (let z = 0; z <= d; z++) pts.push(0, 0.004, z, w, 0.004, z);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
    this.grid = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x555555, transparent: true, opacity: 0.4 }));
    this.grid.raycast = noRay;
    this.grid.visible = store.ui.mode !== 'preview' && !this.exporting;
    this.floorGroup.add(this.grid);
    this._fitBooth(false);
  }

  // ================= textures / materials =================
  getTexture(imageId) {
    let e = this.texCache.get(imageId);
    if (e) return e.tex || e.ready ? e : null;
    const rec = store.doc.images[imageId];
    if (!rec) return null;
    e = { tex: null, video: null, ready: false, w: rec.w || 16, h: rec.h || 9 };
    this.texCache.set(imageId, e);
    if (rec.kind === 'video') {
      const v = document.createElement('video');
      v.crossOrigin = 'anonymous'; v.muted = true; v.loop = true; v.playsInline = true; v.autoplay = true; v.preload = 'auto';
      v.addEventListener('loadeddata', () => {
        e.w = v.videoWidth || e.w; e.h = v.videoHeight || e.h; e.ready = true;
        this.texEpoch++; this.sync();
        v.play().catch(() => {});
      });
      e.video = v;
      v.src = rec.src;
      v.play().catch(() => {});
      return null;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous'; // shared booths load artwork from Supabase storage
    img.onload = () => {
      const t = new THREE.Texture(img);
      t.colorSpace = THREE.SRGBColorSpace;
      t.anisotropy = this.renderer.capabilities.getMaxAnisotropy();
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.needsUpdate = true;
      e.tex = t; e.w = img.naturalWidth; e.h = img.naturalHeight;
      this.texEpoch++;
      this.sync();
    };
    img.src = rec.src;
    return null;
  }

  /** Material for one face of visible size len × height; artwork maps exactly onto it (or covers it when fit = 'cover'). */
  _faceMaterial(f, len, height, unlit = false) {
    const mat = unlit
      ? new THREE.MeshBasicMaterial({ color: f.color, transparent: true, toneMapped: false })
      : new THREE.MeshLambertMaterial({ color: f.color, transparent: true });
    const e = f.image ? this.getTexture(f.image) : null;
    if (e) {
      let tex;
      if (e.video) {
        // A plain Texture would be allocated with texStorage at 0×0 (a video's .width is 0) and render black. Flagging it as a video
        // texture avoids that; we bump `needsUpdate` ourselves each frame (THREE.VideoTexture's own frame callback can't be cancelled).
        tex = new THREE.Texture(e.video);
        tex.isVideoTexture = true; tex.update = noRay;
        tex.colorSpace = THREE.SRGBColorSpace; tex.generateMipmaps = false;
        tex.minFilter = THREE.LinearFilter; tex.magFilter = THREE.LinearFilter;
        this.videoTexs.add(tex);
      } else tex = e.tex.clone();
      tex.needsUpdate = true;
      const faceAspect = len / height, imgAspect = e.w / e.h;
      let fx = 1, fy = 1;
      if (f.fit === 'cover') { if (imgAspect > faceAspect) fx = faceAspect / imgAspect; else fy = imgAspect / faceAspect; }
      tex.repeat.set(fx, fy);
      tex.offset.set((1 - fx) / 2, (1 - fy) / 2);
      mat.map = tex;
      mat.color.set('#ffffff');
    }
    return mat;
  }

  _dispose(obj) {
    obj.traverse((c) => {
      c.geometry?.dispose();
      const ms = Array.isArray(c.material) ? c.material : c.material ? [c.material] : [];
      for (const m of ms) {
        if (m.map) { this.videoTexs.delete(m.map); m.map.dispose(); }
        m.dispose();
      }
    });
  }

  // ================= entries =================
  _entry(kind, item, obj, o) {
    const edges = [];
    obj.traverse((c) => { if (c.isLineSegments && c.userData.def !== undefined) edges.push(c); });
    return {
      kind, id: item.id, obj, edges, key: '', opacity: 1,
      allMats: o.allMats || [], faceMats: o.faceMats || {}, fadeMats: o.fade ? o.allMats : [], wallId: o.wallId || null,
    };
  }

  _buildWall(w, doc) {
    const { geom, lineGeom } = buildWall(w, doc);
    const fi = this._faceMaterial(w.faces.inside, faceLength(w, doc, 'inside'), w.height);
    const fo = this._faceMaterial(w.faces.outside, faceLength(w, doc, 'outside'), w.height);
    const rest = new THREE.MeshLambertMaterial({ color: REST_COLOR, transparent: true });
    const mats = [fi, fo, rest];
    for (const m of mats) { m.polygonOffset = true; m.polygonOffsetFactor = 1; m.polygonOffsetUnits = 1; }
    const mesh = new THREE.Mesh(geom, mats);
    mesh.add(mkEdges(lineGeom, 0.55));
    mesh.userData.pick = { kind: 'wall', id: w.id, faces: ['inside', 'outside', null] };
    return this._entry('wall', w, mesh, { allMats: mats, faceMats: { inside: [fi], outside: [fo] }, fade: true });
  }

  _panelGeom(pw, ph, depth, xOff, totalW) {
    const g = new THREE.BoxGeometry(pw, ph, depth);
    const pos = g.attributes.position, uv = g.attributes.uv;
    for (let i = 16; i < 24; i++) { // +z face = verts 16-19, -z face = 20-23
      const u = (pos.getX(i) + xOff + totalW / 2) / totalW;
      uv.setX(i, i >= 20 ? 1 - u : u);
    }
    return g;
  }

  /** Door: closed panel sitting in an opening cut in the wall. Local frame: x along the wall, y up, z = local normal. */
  _buildDoor(dr, wall, doc) {
    const inSide = faceSide(wall, doc.booth, 'inside');
    const lzIn = uSign(wall.axis, inSide);
    const frontKey = lzIn > 0 ? 'inside' : 'outside', backKey = lzIn > 0 ? 'outside' : 'inside';
    const W = dr.w, DH = doorHeight(dr, wall);
    const root = new THREE.Group();
    root.position.set(...wallPoint(wall, wall.a + dr.t, 0, 0));
    root.rotation.y = wall.axis === 'x' ? 0 : -Math.PI / 2;
    // Glass look: the door is a (tinted) panel whose opacity depends on its material; artwork (PNG alpha respected) is a decal on each face,
    // so transparent parts of a PNG let you see through a translucent / transparent door.
    const leafSpecs = dr.leaves && dr.leaves.length ? dr.leaves : [{ kind: 'door', glass: 'solid' }];
    const bodies = {}; // one front/back material pair per glass mode in use
    const bodyFor = (glass = 'solid') => {
      if (bodies[glass]) return bodies[glass];
      const baseOp = glass === 'transparent' ? 0.14 : glass === 'translucent' ? 0.5 : 1;
      const mk = (key) => {
        const m = new THREE.MeshLambertMaterial({ color: dr.faces[key].color, transparent: true });
        m.userData.base = baseOp; if (baseOp < 0.9) m.userData.noDepth = true;
        return m;
      };
      const front = mk(frontKey), back = mk(backKey);
      return (bodies[glass] = { front, back, mats: [mEdge, mEdge, mEdge, mEdge, front, back] });
    };
    const artFront = dr.faces[frontKey].image ? this._faceMaterial(dr.faces[frontKey], W, DH) : null;
    const artBack = dr.faces[backKey].image ? this._faceMaterial(dr.faces[backKey], W, DH) : null;
    for (const m of [artFront, artBack]) if (m) { m.userData.noDepth = true; m.depthWrite = false; }
    const mEdge = new THREE.MeshLambertMaterial({ color: '#6b7280', transparent: true });
    const mHandle = new THREE.MeshLambertMaterial({ color: '#2b2f36', transparent: true });
    const facesArr = [null, null, null, null, frontKey, backKey];

    const panel = (pw, ph, depth, cx, cy, cz, totalW, xOff, glass) => {
      const geom = this._panelGeom(pw, ph, depth, xOff, totalW);
      const m = new THREE.Mesh(geom, bodyFor(glass).mats);
      m.position.set(cx, cy, cz);
      m.add(mkEdges(new THREE.EdgesGeometry(geom), 0.55));
      m.userData.pick = { kind: 'door', id: dr.id, faces: facesArr };
      for (const [mat, key, front] of [[artFront, frontKey, true], [artBack, backKey, false]]) {
        if (!mat) continue;
        const pg = new THREE.PlaneGeometry(pw, ph);
        const pp = pg.attributes.position, pu = pg.attributes.uv;
        for (let i = 0; i < pp.count; i++) {
          const dx = front ? pp.getX(i) + xOff : xOff - pp.getX(i);
          const u = (dx + totalW / 2) / totalW;
          pu.setX(i, front ? u : 1 - u);
        }
        const d = new THREE.Mesh(pg, mat);
        d.position.z = (front ? 1 : -1) * (depth / 2 + 0.003);
        if (!front) d.rotation.y = Math.PI;
        d.userData.pick = { kind: 'door', id: dr.id, face: key };
        m.add(d);
      }
      return m;
    };
    const handle = (parent, x, y, zFace, faceKey) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.6, 0.07), mHandle);
      m.position.set(x, y, zFace);
      m.userData.pick = { kind: 'door', id: dr.id, face: faceKey };
      parent.add(m);
    };

    if (dr.type === 'sliding') {
      const [lo, hi] = validRange(wallShape(wall, doc.walls));
      const s = wall.a + dr.t;
      const dirS = hi - (s + W / 2) >= (s - W / 2) - lo ? 1 : -1;
      const pw = W + 0.2, ph = DH + 0.1, depth = 0.08, zc = lzIn * (HT + 0.07);
      const pivot = new THREE.Group();
      pivot.position.x = dr.open ? dirS * W * 0.96 : 0;
      pivot.add(panel(pw, ph, depth, 0, ph / 2, zc, pw, 0, leafSpecs[0].glass));
      handle(pivot, -dirS * (W / 2 - 0.2), Math.min(3.2, ph * 0.45), zc + depth / 2 + 0.04, frontKey);
      handle(pivot, -dirS * (W / 2 - 0.2), Math.min(3.2, ph * 0.45), zc - depth / 2 - 0.04, backKey);
      root.add(pivot);
      const track = new THREE.Mesh(new THREE.BoxGeometry(W * 2 + 0.5, 0.12, 0.14), mEdge);
      track.position.set(dirS * W / 2, ph + 0.1, zc);
      track.userData.pick = { kind: 'door', id: dr.id, face: null };
      root.add(track);
    } else {
      const gap = 0.03, n = Math.min(2, leafSpecs.length), leafW = n === 2 ? W / 2 - gap : W - 2 * gap, leafH = DH - 0.04, depth = 0.12;
      const hinges = n === 2
        ? [{ hx: -W / 2 + gap, dir: 1 }, { hx: W / 2 - gap, dir: -1 }]
        : [{ hx: -W / 2 + gap, dir: 1 }];
      hinges.forEach((lf, i) => {
        const spec = leafSpecs[i];
        const fixed = n === 2 && spec.kind === 'fixed';   // a fixed glass panel never swings and has no handle
        const pivot = new THREE.Group();
        pivot.position.x = lf.hx;
        if (dr.open && !fixed) pivot.rotation.y = lf.dir > 0 ? -lzIn * Math.PI / 2 : lzIn * Math.PI / 2;
        const cx = lf.dir * leafW / 2;
        pivot.add(panel(leafW, leafH, depth, cx, 0.02 + leafH / 2, 0, W, lf.hx + cx, spec.glass));
        if (!fixed) {
          const hy = Math.min(3.2, leafH * 0.45), hx = lf.dir * (leafW - 0.2);
          handle(pivot, hx, hy, depth / 2 + 0.04, frontKey);
          handle(pivot, hx, hy, -depth / 2 - 0.04, backKey);
        }
        root.add(pivot);
      });
    }
    const bs = Object.values(bodies);
    const mats = [...bs.flatMap((b) => [b.front, b.back]), mEdge, mHandle, ...[artFront, artBack].filter(Boolean)];
    return this._entry('door', dr, root, {
      allMats: mats, fade: true, wallId: wall.id,
      faceMats: { [frontKey]: [...bs.map((b) => b.front), artFront].filter(Boolean), [backKey]: [...bs.map((b) => b.back), artBack].filter(Boolean) },
    });
  }

  /** LED screen: dark bezel with an unlit picture / video plane on the chosen face of a wall. */
  _buildScreen(sc, wall, doc) {
    const side = faceSide(wall, doc.booth, sc.face);
    const lz = uSign(wall.axis, side);
    const root = new THREE.Group();
    root.position.set(...wallPoint(wall, wall.a + sc.t, 0, 0));
    root.rotation.y = wall.axis === 'x' ? 0 : -Math.PI / 2;
    const mBezel = new THREE.MeshLambertMaterial({ color: '#16181d', transparent: true });
    const mScreen = this._faceMaterial(sc.faces.screen, sc.w, sc.h, true);
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(sc.w + 0.1, sc.h + 0.1, 0.08), mBezel);
    bezel.position.set(0, sc.y + sc.h / 2, lz * (HT + 0.04));
    bezel.add(mkEdges(new THREE.EdgesGeometry(bezel.geometry), 0.55));
    bezel.userData.pick = { kind: 'screen', id: sc.id, face: 'screen' };
    const plane = new THREE.Mesh(new THREE.PlaneGeometry(sc.w, sc.h), mScreen);
    plane.position.set(0, sc.y + sc.h / 2, lz * (HT + 0.0815));
    plane.rotation.y = lz > 0 ? 0 : Math.PI;
    plane.userData.pick = { kind: 'screen', id: sc.id, face: 'screen' };
    root.add(bezel, plane);
    return this._entry('screen', sc, root, { allMats: [mBezel, mScreen], faceMats: { screen: [mScreen] }, fade: true, wallId: wall.id });
  }

  _buildObject(o) {
    const root = new THREE.Group();
    if (isBox(o)) {
      const geom = new THREE.BoxGeometry(o.w, o.h, o.l);
      // +x right, -x left, +y top, -y bottom, +z front, -z back
      const order = ['right', 'left', 'top', 'bottom', 'front', 'back'];
      const dims = { right: [o.l, o.h], left: [o.l, o.h], top: [o.w, o.l], bottom: [o.w, o.l], front: [o.w, o.h], back: [o.w, o.h] };
      const mats = order.map((k) => this._faceMaterial(o.faces[k], dims[k][0], dims[k][1]));
      mats.forEach((m) => { m.transparent = false; });
      const mesh = new THREE.Mesh(geom, mats);
      mesh.position.y = o.h / 2;
      mesh.add(mkEdges(new THREE.EdgesGeometry(geom), 0.7));
      mesh.userData.pick = { kind: 'object', id: o.id, faces: order };
      root.add(mesh);
      return this._entry('object', o, root, { allMats: mats, faceMats: Object.fromEntries(order.map((k, i) => [k, [mats[i]]])) });
    }
    const mat = new THREE.MeshLambertMaterial({ color: o.faces.body.color });
    const model = buildModel(o.type, o, mat);
    model.traverse((c) => { if (c.isMesh) c.userData.pick = { kind: 'object', id: o.id, face: 'body' }; });
    root.add(model);
    return this._entry('object', o, root, { allMats: [mat], faceMats: { body: [mat] } });
  }

  sync() {
    const { doc, ui } = store;
    this._buildFloor();
    this._syncFront();
    const seen = new Set();
    const booth = `${doc.booth.w}x${doc.booth.d}`;

    const ensure = (kind, item, key, parent, build) => {
      const id = `${kind}:${item.id}`;
      seen.add(id);
      let e = this.entries.get(id);
      if (!e || e.key !== key) {
        const prevOpacity = e ? e.opacity : 1;
        if (e) { e.obj.parent?.remove(e.obj); this._dispose(e.obj); }
        e = build();
        e.key = key;
        parent.add(e.obj);
        this.entries.set(id, e);
        this._setOpacity(e, prevOpacity);
      }
      return e;
    };

    for (const w of doc.walls) {
      const doors = doc.doors.filter((d) => d.wallId === w.id).map((d) => [d.t, d.w, d.h]);
      const key = [w.axis, w.line, w.a, w.b, w.height, w.flip, JSON.stringify(wallShape(w, doc.walls)), JSON.stringify(doors), JSON.stringify(w.faces), booth, this.texEpoch].join('|');
      ensure('wall', w, key, this.wallGroup, () => this._buildWall(w, doc));
    }
    const wallOf = (id) => doc.walls.find((x) => x.id === id);
    const wkey = (w) => `${w.axis}|${w.line}|${w.a}|${w.height}|${w.flip}|${JSON.stringify(wallShape(w, doc.walls))}|${booth}`;
    for (const d of doc.doors) {
      const w = wallOf(d.wallId); if (!w) continue;
      ensure('door', d, `${JSON.stringify(d)}|${wkey(w)}|${this.texEpoch}`, this.attachGroup, () => this._buildDoor(d, w, doc));
    }
    for (const s of doc.screens) {
      const w = wallOf(s.wallId); if (!w) continue;
      ensure('screen', s, `${JSON.stringify(s)}|${wkey(w)}|${this.texEpoch}`, this.attachGroup, () => this._buildScreen(s, w, doc));
    }
    for (const o of doc.objects) {
      const e = ensure('object', o, `${o.type}|${o.w}|${o.l}|${o.h}|${JSON.stringify(o.faces)}|${this.texEpoch}`, this.objectGroup, () => this._buildObject(o));
      e.obj.position.set(o.x, 0, o.z);
      e.obj.rotation.y = (o.rot * Math.PI) / 180;
    }
    for (const [id, e] of this.entries) {
      if (!seen.has(id)) { e.obj.parent?.remove(e.obj); this._dispose(e.obj); this.entries.delete(id); }
    }
    for (const e of this.entries.values()) if (e.wallId) e.obj.userData.wallId = e.wallId;

    // lighting — r155+ uses physical units: a Lambert surface only shows its true colour at intensity π
    const flat = ui.trueColors;
    this.ambient.intensity = Math.PI * (flat ? 1 : 0.55);
    this.sun.intensity = Math.PI * (flat ? 0 : 0.45);

    const preview = ui.mode === 'preview';
    this.grid.visible = !preview && !this.exporting;
    this._syncHandles();
    if (this.plus) {
      const sel = ui.selection;
      if (preview || ui.tool !== 'select' || !sel || sel.kind !== 'wall' || sel.id !== this.plus.wallId || !doc.walls.some((x) => x.id === sel.id)) this.plus = null;
    }
    this._applyHighlights();
    if (preview || ui.tool !== 'draw') {
      this._hideGhost(); this.hover = null;
      if (this.hintTemp && !this.drag) { this.hooks.onHint(null); this.hintTemp = false; } // draw/placement hints only; name tooltips stay
    }
    if (!ui.placing && !this.drag) this._hidePlaceGhost();
  }

  _syncHandles() {
    const { ui, doc } = store;
    const sel = ui.selection;
    const w = ui.mode === 'build' && ui.tool === 'select' && !this.exporting && sel && sel.kind === 'wall' && doc.walls.find((x) => x.id === sel.id);
    if (!w) { this.handleGroup.visible = false; return; }
    this.handleGroup.visible = true;
    for (const h of this.handles) {
      h.position.set(...wallPoint(w, h.userData.end === 'a' ? w.a : w.b, w.height + 0.45, 0));
      h.userData.wallId = w.id;
    }
  }

  _setOpacity(e, op) {
    e.opacity = op;
    for (const m of e.fadeMats) { const base = m.userData.base ?? 1; m.opacity = op * base; m.depthWrite = op > 0.9 && base > 0.9 && !m.userData.noDepth; }
    this._edgeOpacity(e);
  }
  _edgeOpacity(e) {
    const f = 0.25 + 0.75 * clamp((e.opacity - FADED) / (1 - FADED), 0, 1);
    for (const l of e.edges) l.material.opacity = l.userData.base * f;
  }

  _applyHighlights() {
    const { ui } = store;
    const sel = ui.mode === 'preview' ? null : ui.selection;
    for (const e of this.entries.values()) {
      const on = !!sel && sel.kind === e.kind && sel.id === e.id;
      const hov = this.hoverFace && this.hoverFace.kind === e.kind && this.hoverFace.id === e.id ? this.hoverFace.face : null;
      for (const l of e.edges) { l.material.color.set(on ? ACCENT : EDGE_COLOR); l.userData.base = on ? 1 : l.userData.def; }
      for (const m of e.allMats) if (m.emissive) { m.emissive.set(0x000000); m.emissiveIntensity = 1; }
      const selFace = on ? sel.face : null;
      const tintFace = selFace || hov;
      if (tintFace && e.faceMats[tintFace]) {
        for (const m of e.faceMats[tintFace]) if (m.emissive) { m.emissive.set(ACCENT); m.emissiveIntensity = selFace ? 0.4 : 0.18; }
      }
      this._edgeOpacity(e);
    }
    this.arrowMat.color.set(this.arrowHover ? ACCENT : ARROW_COLOR);
    this.arrowMat.opacity = this.arrowHover ? 1 : 0.85;
  }

  // ================= per-frame =================
  _loop(now) {
    requestAnimationFrame(this._loop);
    if (this.container.clientWidth !== this.lastW || this.container.clientHeight !== this.lastH) {
      this.lastW = this.container.clientWidth; this.lastH = this.container.clientHeight; this.resize();
    }
    if (this.tween) {
      const t = clamp((now - this.tween.t0) / this.tween.dur, 0, 1), k = ease(t);
      const { from, to } = this.tween;
      this.cam.theta = from.theta + (to.theta - from.theta) * k;
      this.cam.phi = from.phi + (to.phi - from.phi) * k;
      this.cam.zoom = from.zoom + (to.zoom - from.zoom) * k;
      this.cam.target.lerpVectors(from.target, to.target, k);
      this._applyCamera();
      if (t >= 1) this.tween = null;
    }
    for (const t of this.videoTexs) if (t.image && t.image.readyState >= 2) t.needsUpdate = true;
    this._updateFade();
    this.renderer.render(this.scene, this.camera);
    this.hooks.onFrame?.();
  }

  // ---- helpers for HTML overlays (comment pins, the "+" button) ----
  /** World-space centre + outward normal of one face, or null. */
  faceAnchor(kind, id, face) {
    const { doc } = store;
    const e = this.entries.get(`${kind}:${id}`);
    const item = doc[{ wall: 'walls', door: 'doors', screen: 'screens', object: 'objects' }[kind]]?.find((x) => x.id === id);
    if (!e || !item) return null;
    const opacity = e.opacity ?? 1;
    const mk = (pos, normal) => ({ pos: new THREE.Vector3(...pos), normal: new THREE.Vector3(...normal), opacity });
    const off = (p, n, k) => [p[0] + n[0] * k, p[1] + n[1] * k, p[2] + n[2] * k];
    if (kind === 'object') {
      const n ={ right: [1, 0, 0], left: [-1, 0, 0], top: [0, 1, 0], bottom: [0, -1, 0], front: [0, 0, 1], back: [0, 0, -1], body: [0, 1, 0] }[face];
      if (!n) return null;
      const local = isBox(item)
        ? new THREE.Vector3(n[0] * item.w / 2, item.h / 2 + n[1] * item.h / 2, n[2] * item.l / 2)
        : new THREE.Vector3(0, item.h, 0);
      e.obj.updateMatrixWorld();
      const normal = new THREE.Vector3(...n).transformDirection(e.obj.matrixWorld);
      const pos = e.obj.localToWorld(local).addScaledVector(normal, 0.05);
      return { pos, normal, opacity };
    }
    const wall = kind === 'wall' ? item : doc.walls.find((x) => x.id === item.wallId);
    if (!wall) return null;
    const side = faceSide(wall, doc.booth, kind === 'screen' ? item.face : face);
    const nrm = wallNormal(wall, side);
    if (kind === 'wall') {
      const sh = wallShape(wall, doc.walls);
      return mk(off(wallPoint(wall, (sh.s0[side] + sh.s1[side]) / 2, wall.height / 2, side * HT), nrm, 0.05), nrm);
    }
    if (kind === 'door') return mk(off(wallPoint(wall, wall.a + item.t, doorHeight(item, wall) / 2, side * HT), nrm, 0.2), nrm);
    return mk(off(wallPoint(wall, wall.a + item.t, item.y + item.h / 2, side * (HT + 0.1)), nrm, 0.06), nrm);
  }
  /** Is a world point on the camera-facing side of a face? Returns screen px or null. */
  screenPoint(anchor) {
    if (!anchor) return null;
    const toCam = this.camera.position.clone().sub(anchor.pos);
    if (toCam.dot(anchor.normal) <= 0.05 || anchor.opacity < 0.5) return null;
    const v = anchor.pos.clone().project(this.camera);
    if (v.z > 1) return null;
    return { x: ((v.x + 1) / 2) * this.container.clientWidth, y: ((1 - v.y) / 2) * this.container.clientHeight };
  }
  /** Screen position of the "+" add menu for the clicked wall spot, or null. */
  plusPoint() {
    const p = this.plus;
    if (!p) return null;
    const wall = store.doc.walls.find((x) => x.id === p.wallId);
    if (!wall) return null;
    const side = faceSide(wall, store.doc.booth, p.face || 'inside');
    const anchor = { pos: new THREE.Vector3(...wallPoint(wall, p.s, p.y, side * HT)), normal: new THREE.Vector3(...wallNormal(wall, side)), opacity: 1 };
    const pt = this.screenPoint(anchor);
    return pt;
  }
  clearPlus() { this.plus = null; }

  _updateFade() {
    const { ui, doc } = store;
    const active = ui.mode === 'build' && ui.fade && this.cam.phi < 1.15 && !this.exporting;
    const cx = Math.sin(this.cam.theta), cz = Math.cos(this.cam.theta);
    const bx = doc.booth.w / 2, bz = doc.booth.d / 2;
    for (const w of doc.walls) {
      const e = this.entries.get(`wall:${w.id}`);
      if (!e) continue;
      // A wall blocks the view when its line sits on the camera's side of the booth centre,
      // measured along the wall's own normal (and the camera isn't looking along the wall).
      const n = w.axis === 'x' ? (w.line - bz) * cz : (w.line - bx) * cx;
      const selected = ui.selection && ui.selection.kind === 'wall' && ui.selection.id === w.id;
      const target = active && n > 0.5 && !selected ? FADED : 1;
      if (Math.abs(e.opacity - target) > 0.002) this._setOpacity(e, e.opacity + (target - e.opacity) * 0.22);
    }
    for (const e of this.entries.values()) {
      if (!e.wallId) continue;
      const we = this.entries.get(`wall:${e.wallId}`);
      const op = we ? we.opacity : 1;
      if (Math.abs(e.opacity - op) > 0.002) this._setOpacity(e, op);
    }
  }

  // ================= input =================
  _bind() {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => this._down(e));
    c.addEventListener('pointermove', (e) => this._move(e));
    c.addEventListener('pointerup', (e) => this._up(e));
    c.addEventListener('pointercancel', (e) => this._up(e));
    c.addEventListener('pointerleave', () => {
      if (!this.drag) { this._hideGhost(); this.hover = null; this.hooks.onHint(null); if (!store.ui.placing) this._hidePlaceGhost(); }
    });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('wheel', (e) => this._wheel(e), { passive: false });
    // dropping a door / LED screen dragged in from the sidebar
    c.addEventListener('dragover', (e) => this._dragOver(e));
    c.addEventListener('dragleave', () => { this._hidePlaceGhost(); this.hooks.onHint(null); });
    c.addEventListener('drop', (e) => this._drop(e));
  }

  _ndc(e) {
    const r = this.canvas.getBoundingClientRect();
    return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  }
  _floorPoint(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const p = new THREE.Vector3();
    return this.ray.ray.intersectPlane(this.floorPlane, p) ? p : null;
  }
  _planePoint(e, y) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const p = new THREE.Vector3();
    return this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), p) ? p : null;
  }

  /** Nearest pickable thing under the pointer: { kind, id, face, point } or null. */
  _pick(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const targets = [];
    for (const en of this.entries.values()) {
      if (en.kind === 'object' || en.opacity > 0.5) targets.push(en.obj);
    }
    const hits = this.ray.intersectObjects(targets, true);
    for (const h of hits) {
      const p = h.object.userData.pick;
      if (!p) continue;
      const face = p.faces ? (p.faces[h.face?.materialIndex ?? -1] ?? null) : (p.face ?? null);
      return { kind: p.kind, id: p.id, face, point: h.point, distance: h.distance };
    }
    return null;
  }
  _pickHandle(e) {
    if (!this.handleGroup.visible) return null;
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const hit = this.ray.intersectObjects(this.handles, false)[0];
    return hit ? hit.object : null;
  }
  _pickArrow(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    return this.ray.intersectObject(this.arrow, false).length > 0;
  }
  /** Nearest wall face under the pointer: { wall, face, s, y, distance } or null. */
  _wallHit(e) {
    this.ray.setFromCamera(this._ndc(e), this.camera);
    const targets = [];
    for (const en of this.entries.values()) if (en.kind === 'wall' && en.opacity > 0.5) targets.push(en.obj);
    const h = this.ray.intersectObjects(targets, false)[0];
    if (!h) return null;
    const p = h.object.userData.pick;
    const wall = store.doc.walls.find((x) => x.id === p.id);
    if (!wall) return null;
    return { wall, face: p.faces[h.face.materialIndex] ?? null, s: wall.axis === 'x' ? h.point.x : h.point.z, y: h.point.y, distance: h.distance, point: h.point };
  }

  _wheel(e) {
    e.preventDefault();
    this.tween = null;
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey) {
      this._orbit(e.deltaX * 0.5, 0);
      return;
    }
    const k = e.ctrlKey ? 0.012 : 0.0016;
    this.cam.zoom = clamp(this.cam.zoom * Math.exp(-e.deltaY * k), 0.3, 8);
    this._applyCamera();
  }

  // nearest unit grid edge to a floor point, or null if the pointer isn't close to one
  _edgeAt(p) {
    const { w, d } = store.doc.booth;
    if (p.x < -0.6 || p.x > w + 0.6 || p.z < -0.6 || p.z > d + 0.6) return null;
    const zl = clamp(Math.round(p.z), 0, d);
    const xi = clamp(Math.floor(p.x), 0, w - 1);
    const xl = clamp(Math.round(p.x), 0, w);
    const zi = clamp(Math.floor(p.z), 0, d - 1);
    const dh = Math.abs(p.z - zl), dv = Math.abs(p.x - xl);
    if (Math.min(dh, dv) > 0.42) return null;
    return dh <= dv ? { axis: 'x', line: zl, i: xi } : { axis: 'z', line: xl, i: zi };
  }
  _range(axis, line, i0, i1) {
    const { w, d } = store.doc.booth;
    const max = (axis === 'x' ? w : d);
    const a = clamp(Math.min(i0, i1), 0, max - 1), b = clamp(Math.max(i0, i1) + 1, 1, max);
    return { a, b };
  }

  // ---------- door / LED placement ----------
  _hidePlaceGhost() { this.placeGhost.visible = false; this.cand = null; }

  /**
   * Where would a door / screen land with the pointer here? Returns
   * { kind, wall, face, t, y, w, h, valid } or null if the pointer isn't over a wall.
   * `own` = the item being dragged (so it may overlap its old spot and fall back to its own wall's plane).
   */
  _candidate(e, kind, spec, own = null) {
    const { doc } = store;
    let hit = this._wallHit(e);
    let wall = hit?.wall, s = hit?.s, yv = hit?.y, face = hit?.face;
    if (own) {
      const ow = doc.walls.find((x) => x.id === own.wallId);
      if (ow && (!hit || hit.wall.id !== ow.id)) {
        // pointer over this item's own opening/panel: use the wall's mid-plane unless another wall is nearer
        const n = wallNormal(ow, 1);
        const plane = new THREE.Plane(new THREE.Vector3(...n), -ow.line);
        const p = new THREE.Vector3();
        this.ray.setFromCamera(this._ndc(e), this.camera);
        if (this.ray.ray.intersectPlane(plane, p)) {
          const ps = ow.axis === 'x' ? p.x : p.z;
          const dist = this.ray.ray.origin.distanceTo(p);
          if (ps >= ow.a && ps <= ow.b && (!hit || dist <= hit.distance + 1e-3)) { wall = ow; s = ps; yv = p.y; face = own.face || null; hit = hit || {}; }
        }
      }
    }
    if (!wall) return null;
    const shift = !!e.shiftKey;
    if (kind === 'door') {
      const W = spec.w;
      const [lo, hi] = validRange(wallShape(wall, doc.walls));
      let c = lo + 0.15 + W / 2 <= hi - 0.15 - W / 2 ? clamp(s, lo + 0.15 + W / 2, hi - 0.15 - W / 2) : (lo + hi) / 2;
      if (shift) c = Math.round(c - W / 2) + W / 2;
      const t = c - wall.a;
      return { kind, wall, face: null, t, y: 0, w: W, h: Math.min(spec.h, wall.height - 0.5), valid: canPlaceDoor(doc, wall.id, t, W, spec.h, own?.id ?? null) };
    }
    if (!face) return null;
    const side = faceSide(wall, doc.booth, face);
    const sh = wallShape(wall, doc.walls);
    const lo = sh.s0[side] + 0.05 + spec.w / 2, hi = sh.s1[side] - 0.05 - spec.w / 2;
    let c = lo <= hi ? clamp(s, lo, hi) : (lo + hi) / 2;
    if (shift) c = Math.round(c - spec.w / 2) + spec.w / 2;
    let y0 = clamp(yv - spec.h / 2, 0, Math.max(0, wall.height - spec.h));
    if (shift) y0 = clamp(Math.round(y0 * 2) / 2, 0, Math.max(0, wall.height - spec.h));
    const t = c - wall.a;
    return { kind, wall, face, t, y: y0, w: spec.w, h: spec.h, valid: canPlaceScreen(doc, wall.id, face, t, y0, spec.w, spec.h, own?.id ?? null) };
  }

  _showPlaceGhost(c) {
    const g = this.placeGhost;
    const side = c.face ? faceSide(c.wall, store.doc.booth, c.face) : 0;
    const n = c.kind === 'screen' ? side * (HT + 0.06) : 0;
    const depth = c.kind === 'screen' ? 0.14 : T + 0.2;
    const cy = c.kind === 'screen' ? c.y + c.h / 2 : c.h / 2;
    g.position.set(...wallPoint(c.wall, c.wall.a + c.t, cy, n));
    if (c.wall.axis === 'x') g.scale.set(c.w, c.h, depth); else g.scale.set(depth, c.h, c.w);
    g.material.color.set(c.valid ? OK : BAD);
    g.visible = true;
  }

  _updatePlacement(e) {
    const pl = store.ui.placing;
    if (!pl) return null;
    const spec = pl.kind === 'door' ? store.ui.doorSpec : store.ui.screenSpec;
    const c = this._candidate(e, pl.kind, spec);
    this.cand = c; this.hintTemp = true;
    if (c) {
      this._showPlaceGhost(c);
      this.hooks.onHint({ x: e.clientX, y: e.clientY, text: c.valid ? (pl.kind === 'door' ? 'Click to place the door' : 'Click to place the LED screen') : "Doesn't fit here" });
    } else { this.placeGhost.visible = false; this.hooks.onHint({ x: e.clientX, y: e.clientY, text: `Move over a wall to place the ${pl.kind === 'door' ? 'door' : 'LED screen'}` }); }
    return c;
  }
  _commit(c) {
    if (!c) { this.hooks.onToast('Drop it on a wall.'); return false; }
    if (!c.valid) { this.hooks.onToast(c.kind === 'door' ? "The door doesn't fit there." : "The LED screen doesn't fit there."); return false; }
    const ok = c.kind === 'door' ? addDoor(c.wall.id, c.t, store.ui.doorSpec) : addScreen(c.wall.id, c.face, c.t, c.y, store.ui.screenSpec);
    return !!ok;
  }
  _dragOver(e) {
    if (!store.ui.placing || store.ui.mode !== 'build') return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    this._updatePlacement(e);
  }
  _drop(e) {
    const pl = store.ui.placing;
    if (!pl) return;
    e.preventDefault();
    const c = this._updatePlacement(e);
    this._hidePlaceGhost(); this.hooks.onHint(null);
    const ok = this._commit(c);
    store.setUi({ placing: null });
    return ok;
  }

  /** "+" menu: add a door / LED screen at the spot on the selected wall that was clicked. */
  addAtPlus(kind) {
    const p = this.plus;
    if (!p) return false;
    const { doc, ui } = store;
    const wall = doc.walls.find((x) => x.id === p.wallId);
    if (!wall) return false;
    this.plus = null;
    const spec = kind === 'door' ? ui.doorSpec : ui.screenSpec;
    if (kind === 'door') {
      const [lo, hi] = validRange(wallShape(wall, doc.walls));
      const W = spec.w;
      const c = lo + 0.15 + W / 2 <= hi - 0.15 - W / 2 ? clamp(p.s, lo + 0.15 + W / 2, hi - 0.15 - W / 2) : null;
      if (c !== null && canPlaceDoor(doc, wall.id, c - wall.a, W, spec.h)) return !!addDoor(wall.id, c - wall.a, spec);
      const f = findFreeSpot('door', wall.id, null, spec);
      if (f) return !!addDoor(wall.id, f.t, spec);
      this.hooks.onToast("There's no room for a door on this wall."); return false;
    }
    const face = p.face || 'inside';
    const side = faceSide(wall, doc.booth, face), sh = wallShape(wall, doc.walls);
    const lo = sh.s0[side] + 0.05 + spec.w / 2, hi = sh.s1[side] - 0.05 - spec.w / 2;
    const c = lo <= hi ? clamp(p.s, lo, hi) : null;
    const y0 = clamp(p.y - spec.h / 2, 0, Math.max(0, wall.height - spec.h));
    if (c !== null && canPlaceScreen(doc, wall.id, face, c - wall.a, y0, spec.w, spec.h)) return !!addScreen(wall.id, face, c - wall.a, y0, spec);
    const f = findFreeSpot('screen', wall.id, face, spec);
    if (f) return !!addScreen(wall.id, face, f.t, f.y, spec);
    this.hooks.onToast("There's no room for an LED screen on this face."); return false;
  }

  // ---------- pointer ----------
  _down(e) {
    const { ui } = store;
    this.canvas.setPointerCapture(e.pointerId);
    const orbitGesture = e.button === 2 || (e.button === 0 && e.altKey);
    const panGesture = e.button === 1 || (e.button === 2 && e.shiftKey);
    if (panGesture) { this.drag = { type: 'pan', x: e.clientX, y: e.clientY }; return; }
    if (orbitGesture) { this.drag = { type: 'orbit', x: e.clientX, y: e.clientY }; return; }
    if (e.button !== 0) return;

    if (ui.mode === 'preview') {
      this.drag = { type: 'orbit', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, click: true };
      return;
    }
    if (ui.placing) { // click-to-place mode
      const c = this._updatePlacement(e);
      if (this._commit(c)) { this._hidePlaceGhost(); this.hooks.onHint(null); store.setUi({ placing: null }); }
      return;
    }
    if (ui.tool === 'draw') {
      const p = this._floorPoint(e);
      const edge = p && this._edgeAt(p);
      if (edge) {
        this.drag = { type: 'wall', ...edge, i0: edge.i, i1: edge.i };
        this._updateWallDrag(e);
      } else if (ui.view === 'free') {
        this.drag = { type: 'orbit', x: e.clientX, y: e.clientY };
      }
      return;
    }

    // ---- select tool ----
    const handle = this._pickHandle(e);
    if (handle) {
      this.drag = { type: 'handle', id: handle.userData.wallId, end: handle.userData.end, planeY: handle.position.y };
      this.hooks.onHint(null);
      return;
    }
    const hit = this._pick(e);
    if (!hit && this._pickArrow(e)) {
      const next = FRONT_ORDER[(FRONT_ORDER.indexOf(store.doc.booth.front) + 1) % 4];
      setFront(next);
      return;
    }
    if (hit) {
      store.setUi({ selection: { kind: hit.kind, id: hit.id, face: hit.face } });
      this.plus = null;
      const name = this._nameFor(hit);
      this.hooks.onHint(name ? { x: e.clientX, y: e.clientY, text: name } : null);
      const doc = store.doc;
      if (hit.kind === 'object') {
        const o = doc.objects.find((x) => x.id === hit.id);
        const p = this._floorPoint(e);
        if (o && p) this.drag = { type: 'move', id: o.id, dx: o.x - p.x, dz: o.z - p.z, moved: false, name };
      } else if (hit.kind === 'wall') {
        const w = doc.walls.find((x) => x.id === hit.id);
        this.drag = {
          type: 'wallmove', name, id: hit.id, sx: e.clientX, sy: e.clientY, moved: false, p0: hit.point.clone(), planeY: hit.point.y,
          a0: w.a, b0: w.b, line0: w.line,
          click: { s: w.axis === 'x' ? hit.point.x : hit.point.z, y: hit.point.y, face: hit.face },
        };
      } else if (hit.kind === 'door' || hit.kind === 'screen') {
        this.drag = { type: 'attach', name, kind: hit.kind, id: hit.id, sx: e.clientX, sy: e.clientY, moved: false };
      }
    } else {
      store.setUi({ selection: null });
      this.plus = null; this.hooks.onHint(null);
      this.drag = { type: 'orbit', x: e.clientX, y: e.clientY };
    }
  }

  _updateWallDrag(e) {
    const dr = this.drag;
    const p = this._floorPoint(e);
    if (p) dr.i1 = dr.axis === 'x' ? clamp(Math.floor(p.x), 0, store.doc.booth.w - 1) : clamp(Math.floor(p.z), 0, store.doc.booth.d - 1);
    const { a, b } = this._range(dr.axis, dr.line, dr.i0, dr.i1);
    dr.a = a; dr.b = b;
    this._showGhost(dr.axis, dr.line, a, b, store.ui.newWallHeight);
    this.hintTemp = true;
    this.hooks.onHint({ x: e.clientX, y: e.clientY, text: `${b - a} ft` });
  }

  _move(e) {
    const { ui } = store;
    const dr = this.drag;
    if (dr) {
      if (dr.name) this.hooks.onHint({ x: e.clientX, y: e.clientY, text: dr.name });
      if (dr.type === 'orbit' || dr.type === 'pan') {
        const dx = e.clientX - dr.x, dy = e.clientY - dr.y;
        dr.x = e.clientX; dr.y = e.clientY;
        if (dr.click && Math.hypot(e.clientX - dr.sx, e.clientY - dr.sy) > 4) dr.click = false;
        dr.type === 'orbit' ? this._orbit(dx, dy) : this._pan(dx, dy);
      } else if (dr.type === 'wall') {
        this._updateWallDrag(e);
      } else if (dr.type === 'move') {
        const p = this._floorPoint(e);
        const o = store.doc.objects.find((x) => x.id === dr.id);
        if (!p || !o) return;
        const { ex, ez } = objectFootprint(o);
        const { w, d } = store.doc.booth;
        let x = p.x + dr.dx, z = p.z + dr.dz;
        if (e.shiftKey) { x = Math.round(x - ex) + ex; z = Math.round(z - ez) + ez; }
        x = ex * 2 <= w ? clamp(x, ex, w - ex) : w / 2;
        z = ez * 2 <= d ? clamp(z, ez, d - ez) : d / 2;
        if (x !== o.x || z !== o.z) { dr.moved = true; updateObject(o.id, { x, z }, true); }
      } else if (dr.type === 'handle') {
        const wall = store.doc.walls.find((x) => x.id === dr.id);
        const p = this._planePoint(e, dr.planeY);
        if (!wall || !p) return;
        const { w, d } = store.doc.booth;
        const max = wall.axis === 'x' ? w : d;
        const v = Math.round(wall.axis === 'x' ? p.x : p.z);
        const geom = { a: wall.a, b: wall.b, line: wall.line };
        if (dr.end === 'a') geom.a = clamp(v, 0, wall.b - 1); else geom.b = clamp(v, wall.a + 1, max);
        if (setWallGeom(dr.id, geom, 'resize', true)) { dr.moved = true; this.hooks.onHint({ x: e.clientX, y: e.clientY, text: `${(geom.b - geom.a)} ft` }); }
      } else if (dr.type === 'wallmove') {
        if (!dr.moved && Math.hypot(e.clientX - dr.sx, e.clientY - dr.sy) < 4) return;
        const wall = store.doc.walls.find((x) => x.id === dr.id);
        const p = this._planePoint(e, dr.planeY);
        if (!wall || !p) return;
        const { w, d } = store.doc.booth;
        const max = wall.axis === 'x' ? w : d, maxLine = wall.axis === 'x' ? d : w;
        const dAlong = Math.round(wall.axis === 'x' ? p.x - dr.p0.x : p.z - dr.p0.z);
        const dAcross = Math.round(wall.axis === 'x' ? p.z - dr.p0.z : p.x - dr.p0.x);
        const len = dr.b0 - dr.a0;
        const a = clamp(dr.a0 + dAlong, 0, max - len), line = clamp(dr.line0 + dAcross, 0, maxLine);
        const tries = [{ a, b: a + len, line }, { a, b: a + len, line: dr.line0 }, { a: dr.a0, b: dr.b0, line }];
        const good = tries.find((g) => setWallGeom(dr.id, g, 'move', true));
        if (good) { dr.moved = true; this.canvas.style.cursor = 'grabbing'; }
      } else if (dr.type === 'attach') {
        if (!dr.moved && Math.hypot(e.clientX - dr.sx, e.clientY - dr.sy) < 4) return;
        const doc = store.doc;
        const item = (dr.kind === 'door' ? doc.doors : doc.screens).find((x) => x.id === dr.id);
        if (!item) return;
        const c = this._candidate(e, dr.kind, item, item);
        if (c) this._showPlaceGhost(c); else this.placeGhost.visible = false;
        if (c && c.valid) {
          dr.moved = true;
          if (dr.kind === 'door') updateDoor(item.id, { wallId: c.wall.id, t: c.t }, true);
          else updateScreen(item.id, { wallId: c.wall.id, face: c.face, t: c.t, y: c.y }, true);
        }
      }
      return;
    }
    if (ui.placing && ui.mode === 'build') { this._updatePlacement(e); this.canvas.style.cursor = 'copy'; return; }

    if (ui.mode === 'preview') {
      const hit = this._pick(e);
      const key = hit ? `${hit.kind}|${hit.id}|${hit.face}` : '';
      if (key !== this.hoverKey) {
        this.hoverKey = key;
        this.hoverFace = hit && hit.face ? hit : null;
        this._applyHighlights();
      }
      this._tooltipFor(e, hit);
      this.canvas.style.cursor = hit && hit.face ? 'pointer' : 'grab';
      return;
    }
    if (ui.tool === 'draw') {
      const p = this._floorPoint(e);
      const edge = p && this._edgeAt(p);
      this.hover = edge;
      if (edge) {
        this._showGhost(edge.axis, edge.line, edge.i, edge.i + 1, ui.newWallHeight);
        this.hintTemp = true;
        this.hooks.onHint({ x: e.clientX, y: e.clientY, text: 'Click & drag to build a wall' });
      } else { this._hideGhost(); this.hooks.onHint(null); }
      this.canvas.style.cursor = edge ? 'crosshair' : 'default';
    } else {
      const handle = this._pickHandle(e);
      const hit = handle ? null : this._pick(e);
      const overArrow = !handle && !hit && this._pickArrow(e);
      if (overArrow !== this.arrowHover) { this.arrowHover = overArrow; this._applyHighlights(); }
      if (handle) { this.hooks.onHint({ x: e.clientX, y: e.clientY, text: 'Drag to resize the wall' }); this.canvas.style.cursor = 'ew-resize'; return; }
      if (overArrow) { this.hooks.onHint({ x: e.clientX, y: e.clientY, text: 'Front of the booth — click to move it' }); this.canvas.style.cursor = 'pointer'; return; }
      this._tooltipFor(e, hit);
      this.canvas.style.cursor = hit ? (hit.kind === 'wall' ? 'pointer' : 'move') : 'default';
    }
  }

  /** Name shown in tooltips: "Wall A - Inside", "Door 1", "Sofa 1"… */
  _nameFor(hit) {
    const doc = store.doc;
    if (hit.kind === 'wall') {
      const w = doc.walls.find((x) => x.id === hit.id);
      if (!w) return '';
      return hit.face ? `${wallLabel(w)} - ${hit.face[0].toUpperCase()}${hit.face.slice(1)}` : wallLabel(w);
    }
    const list = { door: doc.doors, screen: doc.screens, object: doc.objects }[hit.kind];
    return list?.find((x) => x.id === hit.id)?.name || '';
  }
  /** Hover tooltip with the name of whatever is under the pointer. */
  _tooltipFor(e, hit) {
    const text = hit ? this._nameFor(hit) : '';
    this.hooks.onHint(text ? { x: e.clientX, y: e.clientY, text } : null);
  }

  _up(e) {
    const dr = this.drag;
    this.drag = null;
    if (this.canvas.hasPointerCapture?.(e.pointerId)) this.canvas.releasePointerCapture(e.pointerId);
    if (!dr) return;
    if (dr.type === 'wall') {
      this._hideGhost(); this.hooks.onHint(null);
      const res = addWall(dr.axis, dr.line, dr.a, dr.b);
      if (res?.error) this.hooks.onToast(res.error);
    } else if (dr.type === 'move' || dr.type === 'handle') {
      store.end();
      if (dr.type === 'handle') this.hooks.onHint(null);
    } else if (dr.type === 'wallmove') {
      store.end();
      if (!dr.moved) this.plus = { wallId: dr.id, ...dr.click };
    } else if (dr.type === 'attach') {
      store.end();
      this._hidePlaceGhost();
      if (!dr.moved) store.setUi({}); // plain click: just keep the selection
    } else if (dr.type === 'orbit' && dr.click && store.ui.mode === 'preview') {
      const hit = this._pick(e);
      if (hit && hit.face) this.hooks.onFacePick(hit);
    }
  }

  cancelDrag() {
    if (this.drag?.type === 'wall') { this.drag = null; this._hideGhost(); this.hooks.onHint(null); }
    this._hidePlaceGhost();
    this.plus = null;
  }

  // ================= export =================
  exportPNG(scale = 2) {
    this.exporting = true;
    const prevRatio = this.renderer.getPixelRatio();
    this.renderer.setPixelRatio(scale);
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.grid.visible = false;
    const prevSel = store.ui.selection;
    store.ui.selection = null; this._applyHighlights();
    this._hideGhost(); this._hidePlaceGhost();
    const hv = this.handleGroup.visible; this.handleGroup.visible = false;
    for (const en of this.entries.values()) if (en.fadeMats.length) { // fully opaque in the export
      this._setOpacity(en, 1);
    }
    this.renderer.render(this.scene, this.camera);
    const url = this.canvas.toDataURL('image/png');
    this.renderer.setPixelRatio(prevRatio);
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.exporting = false;
    store.ui.selection = prevSel; this.grid.visible = store.ui.mode !== 'preview';
    this.handleGroup.visible = hv;
    this._applyHighlights();
    return url;
  }
}
