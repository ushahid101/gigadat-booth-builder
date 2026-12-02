// Simple furniture models for the object library. Built from the floor up (y = 0), centred on (0,0);
// width runs along x, length along z, the "front" faces +z. One shared material colours the whole piece.
import * as THREE from 'three';

function edgeLines(geom) {
  const l = new THREE.LineSegments(
    new THREE.EdgesGeometry(geom, 35),
    new THREE.LineBasicMaterial({ color: 0x2a2a2a, transparent: true, opacity: 0.5 }),
  );
  l.raycast = () => {};
  l.userData.isEdge = true; l.userData.def = 0.5; l.userData.base = 0.5;
  return l;
}
const bx = (mat, w, h, d, x, y, z) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z); m.add(edgeLines(m.geometry)); return m;
};
const cy = (mat, rTop, rBot, h, x, y, z) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, 32), mat);
  m.position.set(x, y, z); m.add(edgeLines(m.geometry)); return m;
};

export function buildModel(type, { w, l, h }, mat) {
  const g = new THREE.Group();
  const add = (...m) => m.forEach((x) => g.add(x));
  const legs = (inset, size, height, y0 = 0) => [[1, 1], [1, -1], [-1, 1], [-1, -1]]
    .map(([sx, sz]) => bx(mat, size, height, size, sx * (w / 2 - inset), y0 + height / 2, sz * (l / 2 - inset)));

  switch (type) {
    case 'chair': {
      const seatY = h * 0.52, t = 0.18;
      add(bx(mat, w, t, l, 0, seatY - t / 2, 0));
      add(...legs(0.1, 0.1, seatY - t));
      add(bx(mat, w, h - seatY, 0.14, 0, seatY + (h - seatY) / 2, -(l / 2 - 0.07)));
      break;
    }
    case 'stool': {
      const r = Math.min(w, l) / 2;
      add(cy(mat, r, r, 0.2, 0, h - 0.1, 0));
      add(cy(mat, 0.06, 0.06, h - 0.28, 0, (h - 0.2) / 2 + 0.04, 0));
      add(cy(mat, r * 0.8, r * 0.8, 0.08, 0, 0.04, 0));
      break;
    }
    case 'armchair':
    case 'sofa': {
      const baseH = h * 0.36, armW = Math.min(0.55, w * 0.18), backD = Math.min(0.6, l * 0.28), armH = h * 0.68;
      add(bx(mat, w, baseH, l, 0, baseH / 2, 0));
      add(bx(mat, w, h - baseH, backD, 0, baseH + (h - baseH) / 2, -l / 2 + backD / 2));
      for (const sx of [-1, 1]) add(bx(mat, armW, armH - baseH, l - backD, sx * (w / 2 - armW / 2), baseH + (armH - baseH) / 2, backD / 2));
      const n = type === 'sofa' ? Math.max(2, Math.round((w - 2 * armW) / 2.2)) : 1;
      const inner = w - 2 * armW, cw = inner / n, ch = h * 0.14;
      for (let i = 0; i < n; i++) add(bx(mat, cw - 0.04, ch, l - backD - 0.05, -inner / 2 + cw * (i + 0.5), baseH + ch / 2, backD / 2 + 0.02));
      break;
    }
    case 'table-rect': {
      add(bx(mat, w, 0.16, l, 0, h - 0.08, 0));
      add(...legs(0.2, 0.14, h - 0.16));
      break;
    }
    case 'table-round': {
      const r = Math.min(w, l) / 2;
      add(cy(mat, r, r, 0.16, 0, h - 0.08, 0));
      add(cy(mat, 0.1, 0.1, h - 0.22, 0, (h - 0.16) / 2 + 0.03, 0));
      add(cy(mat, r * 0.55, r * 0.55, 0.06, 0, 0.03, 0));
      break;
    }
    case 'coffee-table': {
      add(bx(mat, w, 0.12, l, 0, h - 0.06, 0));
      add(...legs(0.15, 0.1, h - 0.12));
      add(bx(mat, w - 0.4, 0.06, l - 0.4, 0, h * 0.28, 0));
      break;
    }
    default: add(bx(mat, w, h, l, 0, h / 2, 0));
  }
  return g;
}
