// Pure wall-joint geometry (no three.js). Units: feet. Walls are T thick, centred on their grid line.
//
// A wall runs along `s` (x for axis 'x', z for axis 'z') at a fixed `line` on the other axis. Its two big faces sit at
// n = +T/2 (side +1) and n = -T/2 (side -1). Where walls meet, each face is cut so the joint is flush:
//   flat   - free end, square cap
//   butt   - this wall's end meets the *side* of a wall that carries on past it: trim T/2 so the end hides in that face
//   miter  - L-corner: both walls are cut on the 45° diagonal so faces meet exactly at the corner line
export const T = 4 / 12;
const HT = T / 2;

function endInfo(w, walls, which) {
  const P = which === 'a' ? w.a : w.b;
  const perp = w.axis === 'x' ? 'z' : 'x';
  const through = walls.some((o) => o.axis === perp && o.line === P && o.a < w.line && w.line < o.b);
  if (through) return { kind: 'butt' };
  const stems = walls.filter((o) => o.axis === perp && o.line === P && (o.a === w.line || o.b === w.line));
  const partner = walls.some((o) => o !== w && o.axis === w.axis && o.line === w.line && (which === 'a' ? o.b === P : o.a === P));
  const dirs = stems.map((o) => (o.a === w.line ? 1 : -1));
  const opposite = dirs.includes(1) && dirs.includes(-1);
  if (opposite) return { kind: partner ? 'flat' : 'butt' };
  if (stems.length && partner) return { kind: 'flat' };
  if (stems.length) return { kind: 'miter', sz: dirs[0] };
  return { kind: 'flat' };
}

/** Where each face of wall `w` starts/ends along s. s0[side], s1[side] for side = 1 or -1. */
export function wallShape(w, walls) {
  const out = { s0: {}, s1: {}, kinds: {} };
  for (const which of ['a', 'b']) {
    const info = endInfo(w, walls, which);
    out.kinds[which] = info;
    const P = which === 'a' ? w.a : w.b;
    const inward = which === 'a' ? 1 : -1;
    const target = which === 'a' ? out.s0 : out.s1;
    for (const side of [1, -1]) {
      let d = 0; // + trims toward the wall's interior, - extends past the grid vertex
      if (info.kind === 'butt') d = HT;
      else if (info.kind === 'miter') d = side === info.sz ? HT : -HT;
      target[side] = P + inward * d;
    }
  }
  return out;
}

/** s-range where a full-thickness cut (door opening) is safe. */
export const validRange = (shape) => [Math.max(shape.s0[1], shape.s0[-1]), Math.min(shape.s1[1], shape.s1[-1])];

/** World [x,y,z] of (s along wall, y up, n across wall). */
export const wallPoint = (w, s, y, n) => (w.axis === 'x' ? [s, y, w.line + n] : [w.line + n, y, s]);
/** World outward normal of face `side` (+1/-1). */
export const wallNormal = (w, side) => (w.axis === 'x' ? [0, 0, side] : [side, 0, 0]);
/** World direction of increasing s. */
export const wallDirS = (w) => (w.axis === 'x' ? [1, 0, 0] : [0, 0, 1]);
/** +1 if texture u grows with s on this face (so it reads left-to-right for a viewer facing the face). */
export const uSign = (axis, side) => (axis === 'x' ? side : -side);
