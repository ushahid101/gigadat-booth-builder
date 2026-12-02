// Builds one wall as a single BufferGeometry from its mitred/butt joint shape, with door openings cut through.
// Material groups: 0 = inside face, 1 = outside face, 2 = everything else (top, ends, jambs, lintel underside).
import * as THREE from 'three';
import { T, wallShape, wallPoint, wallNormal, wallDirS, uSign } from './geometry.js';
import { faceSide, doorHeight } from './state.js';

const HT = T / 2;

export function buildWall(w, doc) {
  const H = w.height;
  const shape = wallShape(w, doc.walls);
  const inSide = faceSide(w, doc.booth, 'inside');
  const doors = doc.doors
    .filter((d) => d.wallId === w.id)
    .map((d) => ({ s0: w.a + d.t - d.w / 2, s1: w.a + d.t + d.w / 2, h: doorHeight(d, w) }))
    .sort((p, q) => p.s0 - q.s0);

  const G = [0, 1, 2].map(() => ({ p: [], n: [], uv: [] }));
  const quad = (gi, pts, uvs, normal) => {
    const [a, b, c] = pts;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const cr = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    if (cr[0] * normal[0] + cr[1] * normal[1] + cr[2] * normal[2] < 0) { pts = [pts[0], pts[3], pts[2], pts[1]]; uvs = [uvs[0], uvs[3], uvs[2], uvs[1]]; }
    for (const i of [0, 1, 2, 0, 2, 3]) { G[gi].p.push(...pts[i]); G[gi].n.push(...normal); G[gi].uv.push(...uvs[i]); }
  };

  const lines = [];
  const seg = (p, q) => lines.push(...p, ...q);

  // ---- the two big faces ----
  for (const sd of [1, -1]) {
    const gi = sd === inSide ? 0 : 1;
    const sA = shape.s0[sd], sB = shape.s1[sd], L = sB - sA;
    const uS = uSign(w.axis, sd);
    const U = (s) => (uS > 0 ? (s - sA) / L : (sB - s) / L);
    const P = (s, y) => wallPoint(w, s, y, sd * HT);
    const nrm = wallNormal(w, sd);
    const rect = (s0, s1, y0, y1) => {
      if (s1 - s0 < 1e-6 || y1 - y0 < 1e-6) return;
      quad(gi, [P(s0, y0), P(s1, y0), P(s1, y1), P(s0, y1)], [[U(s0), y0 / H], [U(s1), y0 / H], [U(s1), y1 / H], [U(s0), y1 / H]], nrm);
    };
    let cur = sA;
    for (const d of doors) {
      rect(cur, d.s0, 0, H);
      rect(d.s0, d.s1, d.h, H);
      cur = d.s1;
    }
    rect(cur, sB, 0, H);

    // outline
    seg(P(sA, H), P(sB, H)); seg(P(sA, 0), P(sA, H)); seg(P(sB, 0), P(sB, H));
    cur = sA;
    for (const d of doors) {
      if (d.s0 > cur) seg(P(cur, 0), P(d.s0, 0));
      seg(P(d.s0, 0), P(d.s0, d.h)); seg(P(d.s0, d.h), P(d.s1, d.h)); seg(P(d.s1, d.h), P(d.s1, 0));
      cur = d.s1;
    }
    if (sB > cur) seg(P(cur, 0), P(sB, 0));
  }

  // ---- top ----
  const top = [wallPoint(w, shape.s0[-1], H, -HT), wallPoint(w, shape.s1[-1], H, -HT), wallPoint(w, shape.s1[1], H, HT), wallPoint(w, shape.s0[1], H, HT)];
  quad(2, top, top.map(() => [0, 0]), [0, 1, 0]);
  seg(top[0], top[3]); seg(top[1], top[2]);

  // ---- free ends get a square cap; joined ends are hidden inside the neighbouring wall / mitre ----
  const dir = wallDirS(w);
  for (const which of ['a', 'b']) {
    if (shape.kinds[which].kind !== 'flat') continue;
    const s = which === 'a' ? shape.s0[1] : shape.s1[1];
    const cap = [wallPoint(w, s, 0, -HT), wallPoint(w, s, 0, HT), wallPoint(w, s, H, HT), wallPoint(w, s, H, -HT)];
    quad(2, cap, cap.map(() => [0, 0]), dir.map((c) => c * (which === 'a' ? -1 : 1)));
  }

  // ---- door reveals ----
  for (const d of doors) {
    for (const [s, k] of [[d.s0, 1], [d.s1, -1]]) {
      const jamb = [wallPoint(w, s, 0, -HT), wallPoint(w, s, 0, HT), wallPoint(w, s, d.h, HT), wallPoint(w, s, d.h, -HT)];
      quad(2, jamb, jamb.map(() => [0, 0]), dir.map((c) => c * k));
      seg(wallPoint(w, s, d.h, -HT), wallPoint(w, s, d.h, HT));
    }
    const soffit = [wallPoint(w, d.s0, d.h, -HT), wallPoint(w, d.s1, d.h, -HT), wallPoint(w, d.s1, d.h, HT), wallPoint(w, d.s0, d.h, HT)];
    quad(2, soffit, soffit.map(() => [0, 0]), [0, -1, 0]);
  }

  // ---- assemble ----
  const total = G.reduce((n, g) => n + g.p.length, 0);
  const pos = new Float32Array(total), nor = new Float32Array(total), uv = new Float32Array((total / 3) * 2);
  const geom = new THREE.BufferGeometry();
  let po = 0, uo = 0;
  G.forEach((g, i) => {
    const start = po / 3;
    pos.set(g.p, po); nor.set(g.n, po); uv.set(g.uv, uo);
    po += g.p.length; uo += g.uv.length;
    geom.addGroup(start, g.p.length / 3, i);
  });
  geom.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geom.computeBoundingSphere();
  const lineGeom = new THREE.BufferGeometry();
  lineGeom.setAttribute('position', new THREE.Float32BufferAttribute(lines, 3));
  return { geom, lineGeom };
}
