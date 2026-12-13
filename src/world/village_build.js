// Procedural building generators for the village: walls with recessed openings, roofs, chimneys, houses, sheds, props.
// Everything is authored in a local frame (x along the building, +z = the street-facing front, y absolute world height)
// and written through the Builder (village_geo.js).
import { M, S } from './village_geo.js';
import { terrainHeight } from './terrain_height.js';

export const D2R = Math.PI / 180;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const mixc = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
export const mulc = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
export const pick = (r, a) => a[Math.min(a.length - 1, Math.floor(r() * a.length))];
export const rr = (r, a, b) => a + (b - a) * r();

// linear albedo palettes
export const PAL = {
  plaster: [[0.66, 0.58, 0.44], [0.63, 0.50, 0.32], [0.60, 0.44, 0.36], [0.52, 0.54, 0.44], [0.58, 0.58, 0.54], [0.68, 0.64, 0.52], [0.56, 0.42, 0.26], [0.50, 0.46, 0.40], [0.64, 0.50, 0.40]],
  brick: [[0.36, 0.125, 0.08], [0.31, 0.12, 0.085], [0.40, 0.18, 0.105], [0.28, 0.11, 0.08]],
  tile: [[0.42, 0.145, 0.075], [0.36, 0.12, 0.065], [0.46, 0.17, 0.085], [0.30, 0.105, 0.06]],
  slate: [[0.10, 0.105, 0.125], [0.08, 0.085, 0.10]],
  thatch: [[0.36, 0.25, 0.105], [0.28, 0.20, 0.085], [0.40, 0.30, 0.13]],
  stone: [[0.32, 0.29, 0.24], [0.36, 0.33, 0.27], [0.29, 0.28, 0.26]],
  paint: [[0.07, 0.17, 0.12], [0.08, 0.12, 0.26], [0.30, 0.05, 0.04], [0.20, 0.14, 0.07], [0.55, 0.52, 0.45], [0.10, 0.10, 0.11], [0.45, 0.30, 0.08], [0.16, 0.24, 0.20]],
  wood: [[0.17, 0.125, 0.085], [0.14, 0.105, 0.075], [0.20, 0.15, 0.10]],
  trim: [[0.60, 0.58, 0.52], [0.52, 0.50, 0.44], [0.12, 0.09, 0.07], [0.50, 0.56, 0.52]],
  barnRed: [[0.22, 0.055, 0.035], [0.26, 0.07, 0.04]],
  tin: [[0.38, 0.38, 0.38], [0.30, 0.31, 0.32]],
};

export function groundRange(B, cx, cz, hx, hz, nx = 4, nz = 3) {
  let mn = Infinity, mx = -Infinity, sum = 0, n = 0;
  for (let i = 0; i <= nx; i++) for (let j = 0; j <= nz; j++) {
    const p = B.P([cx - hx + (2 * hx * i) / nx, 0, cz - hz + (2 * hz * j) / nz]);
    const h = terrainHeight(p[0], p[2]);
    if (h < mn) mn = h; if (h > mx) mx = h; sum += h; n++;
  }
  return { min: mn, max: mx, avg: sum / n };
}

// ------------------------------------------------------------------------------------------------------------
// Wall: a straight axis-aligned wall from (x0,z0) to (x1,z1) (outward normal (-dz,dx)); coordinates s (along), y, d (outward)
// ------------------------------------------------------------------------------------------------------------
export class Wall {
  constructor(B, x0, z0, x1, z1) {
    this.B = B; this.x0 = x0; this.z0 = z0;
    const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz);
    this.L = L; this.dx = dx / L; this.dz = dz / L; this.nx = -this.dz; this.nz = this.dx;
  }
  pt(s, y, d = 0) { return [this.x0 + this.dx * s + this.nx * d, y, this.z0 + this.dz * s + this.nz * d]; }
  get n() { return [this.nx, 0, this.nz]; }
  get d() { return [this.dx, 0, this.dz]; }
  /** axis-aligned box from wall coords */
  box(s0, s1, y0, y1, d0, d1, st, o) {
    const a = this.pt(s0, y0, d0), b = this.pt(s1, y1, d1);
    this.B.box(Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2]), st, o);
  }
  /** wall surface with rectangular openings cut out: ops = [{s0,s1,y0,y1}] */
  panel(y0, y1, ops, st, gy, aoFn) {
    const B = this.B, n = this.n;
    const xs = [0, this.L], ys = [y0, y1];
    for (const p of ops) { xs.push(p.s0, p.s1); ys.push(p.y0, p.y1); }
    const uniq = (a) => [...new Set(a.map((v) => Math.round(v * 1000) / 1000))].sort((p, q) => p - q);
    const X = uniq(xs).filter((v) => v >= -1e-6 && v <= this.L + 1e-6), Y = uniq(ys).filter((v) => v >= y0 - 1e-6 && v <= y1 + 1e-6);
    const ao = aoFn || (() => 1);
    for (let j = 0; j < Y.length - 1; j++) {
      const ya = Y[j], yb = Y[j + 1], ym = (ya + yb) * 0.5;
      let run = null;
      for (let i = 0; i < X.length - 1; i++) {
        const xa = X[i], xb = X[i + 1], xm = (xa + xb) * 0.5;
        const inside = ops.some((p) => xm > p.s0 && xm < p.s1 && ym > p.y0 && ym < p.y1);
        if (!inside && run === null) run = xa;
        if (run !== null && (inside || i === X.length - 2)) {
          const end = inside ? xa : xb;
          if (end - run > 1e-4) {
            const a0 = ao(ya), a1 = ao(yb);
            B.quad(this.pt(run, ya), this.pt(end, ya), this.pt(end, yb), this.pt(run, yb), st, { facing: n, u0: run, v0: ya - gy, ao: [a0, a0, a1, a1] });
          }
          run = null;
        }
      }
    }
  }
  /** triangular gable above y=yE up to the apex at yA (wall spans the whole length) */
  gable(yE, yA, st, gy, ao = 1) {
    this.B.tri(this.pt(0, yE), this.pt(this.L, yE), this.pt(this.L * 0.5, yA), st, { facing: this.n, u0: 0, v0: yE - gy, ao: [ao, ao, ao] });
  }
  /** reveals of an opening (recessed by dep) */
  reveals(op, dep, st, ao = 0.55) {
    const B = this.B, o = (s, y) => this.pt(s, y, 0), i = (s, y) => this.pt(s, y, -dep);
    const f = { ao };
    B.quad(o(op.s0, op.y0), i(op.s0, op.y0), i(op.s0, op.y1), o(op.s0, op.y1), st, { facing: this.d, ao: [0.8, ao, ao, 0.8], v0: 0 });
    B.quad(o(op.s1, op.y0), i(op.s1, op.y0), i(op.s1, op.y1), o(op.s1, op.y1), st, { facing: [-this.dx, 0, -this.dz], ao: [0.8, ao, ao, 0.8] });
    B.quad(o(op.s0, op.y1), o(op.s1, op.y1), i(op.s1, op.y1), i(op.s0, op.y1), st, { facing: [0, -1, 0], ao: [0.7, 0.7, 0.4, 0.4] });
    B.quad(o(op.s0, op.y0), o(op.s1, op.y0), i(op.s1, op.y0), i(op.s0, op.y0), st, { facing: [0, 1, 0], ao: [0.85, 0.85, 0.6, 0.6] });
  }
}

// ------------------------------------------------------------------------------------------------------------
// Roofs. All take the footprint half extents (hx along ridge, hz across), eave height ye of the WALL TOP and the pitch.
// ------------------------------------------------------------------------------------------------------------
export function roofGable(B, o) {
  const { hx, hz, ye, tan, ov, thick, st, fascia } = o;
  const Lx = hx + (o.ovx !== undefined ? o.ovx : ov), Wz = hz + ov;
  const yE = ye - ov * tan, yR = ye + hz * tan;
  const f = { facing: [0, 1, 0] };
  B.quad([-Lx, yE, Wz], [Lx, yE, Wz], [Lx, yR, 0], [-Lx, yR, 0], st, { facing: [0, 1, 0.01], u0: o.u0 || 0 });
  B.quad([Lx, yE, -Wz], [-Lx, yE, -Wz], [-Lx, yR, 0], [Lx, yR, 0], st, { facing: [0, 1, -0.01], u0: o.u0 || 0 });
  // soffit
  const dk = o.under || S(M.DARK, [0.05, 0.04, 0.035], 0);
  B.quad([-Lx, yE - thick, Wz], [Lx, yE - thick, Wz], [Lx, yR - thick, 0], [-Lx, yR - thick, 0], dk, { facing: [0, -1, 0], ao: 0.35 });
  B.quad([Lx, yE - thick, -Wz], [-Lx, yE - thick, -Wz], [-Lx, yR - thick, 0], [Lx, yR - thick, 0], dk, { facing: [0, -1, 0], ao: 0.35 });
  // eave fascia + rake edges
  const fs = fascia || st;
  B.quad([-Lx, yE - thick, Wz], [Lx, yE - thick, Wz], [Lx, yE, Wz], [-Lx, yE, Wz], fs, { facing: [0, 0, 1] });
  B.quad([Lx, yE - thick, -Wz], [-Lx, yE - thick, -Wz], [-Lx, yE, -Wz], [Lx, yE, -Wz], fs, { facing: [0, 0, -1] });
  for (const sx of [1, -1]) {
    B.quad([sx * Lx, yE, Wz], [sx * Lx, yR, 0], [sx * Lx, yR - thick, 0], [sx * Lx, yE - thick, Wz], fs, { facing: [sx, 0, 0] });
    B.quad([sx * Lx, yE, -Wz], [sx * Lx, yR, 0], [sx * Lx, yR - thick, 0], [sx * Lx, yE - thick, -Wz], fs, { facing: [sx, 0, 0] });
  }
  if (o.ridge) {
    const rt = o.ridge;
    B.box(-Lx - 0.02, yR - 0.05, -rt.w / 2, Lx + 0.02, yR + rt.h, rt.w / 2, rt.st);
  }
  if (o.proxy !== false) B.pgable(Lx, Wz, yE, yR);
  return { yE, yR, Lx, Wz };
}

export function roofHip(B, o) {
  const { hx, hz, ye, tan, ov, thick, st, fascia } = o;
  const X = hx + ov, Z = hz + ov, yE = ye - ov * tan, yR = ye + hz * tan, rl = Math.max(0, hx - hz);
  B.quad([-X, yE, Z], [X, yE, Z], [rl, yR, 0], [-rl, yR, 0], st, { facing: [0, 1, 0.01] });
  B.quad([X, yE, -Z], [-X, yE, -Z], [-rl, yR, 0], [rl, yR, 0], st, { facing: [0, 1, -0.01] });
  B.tri([X, yE, Z], [X, yE, -Z], [rl, yR, 0], st, { facing: [1, 0.3, 0] });
  B.tri([-X, yE, -Z], [-X, yE, Z], [-rl, yR, 0], st, { facing: [-1, 0.3, 0] });
  const dk = o.under || S(M.DARK, [0.05, 0.04, 0.035], 0);
  B.quad([-X, yE - thick, -Z], [X, yE - thick, -Z], [X, yE - thick, Z], [-X, yE - thick, Z], dk, { facing: [0, -1, 0], ao: 0.3 });
  const fs = fascia || st;
  B.quad([-X, yE - thick, Z], [X, yE - thick, Z], [X, yE, Z], [-X, yE, Z], fs, { facing: [0, 0, 1] });
  B.quad([X, yE - thick, -Z], [-X, yE - thick, -Z], [-X, yE, -Z], [X, yE, -Z], fs, { facing: [0, 0, -1] });
  B.quad([X, yE - thick, Z], [X, yE - thick, -Z], [X, yE, -Z], [X, yE, Z], fs, { facing: [1, 0, 0] });
  B.quad([-X, yE - thick, -Z], [-X, yE - thick, Z], [-X, yE, Z], [-X, yE, -Z], fs, { facing: [-1, 0, 0] });
  if (o.ridge && rl > 0.1) B.box(-rl - 0.1, yR - 0.05, -o.ridge.w / 2, rl + 0.1, yR + o.ridge.h, o.ridge.w / 2, o.ridge.st);
  if (o.proxy !== false) B.phip(X, Z, yE, yR, rl);
  return { yE, yR, X, Z, rl };
}

/** lean-to / mono-pitch roof falling toward +z (front) by `drop` over depth 2*hz */
export function roofMono(B, o) {
  const { hx, hz, yHigh, yLow, ov, thick, st, fascia } = o;
  const X = hx + ov, Z = hz + ov;
  const slope = (yHigh - yLow) / (2 * hz);
  const yb = yLow - ov * slope, yt = yHigh + ov * slope;
  B.quad([-X, yb, Z], [X, yb, Z], [X, yt, -Z], [-X, yt, -Z], st, { facing: [0, 1, 0.01] });
  const dk = o.under || S(M.DARK, [0.05, 0.04, 0.035], 0);
  B.quad([-X, yb - thick, Z], [X, yb - thick, Z], [X, yt - thick, -Z], [-X, yt - thick, -Z], dk, { facing: [0, -1, 0], ao: 0.3 });
  const fs = fascia || st;
  B.quad([-X, yb - thick, Z], [X, yb - thick, Z], [X, yb, Z], [-X, yb, Z], fs, { facing: [0, 0, 1] });
  B.quad([-X, yt - thick, -Z], [X, yt - thick, -Z], [X, yt, -Z], [-X, yt, -Z], fs, { facing: [0, 0, -1] });
  for (const sx of [1, -1]) B.quad([sx * X, yb, Z], [sx * X, yt, -Z], [sx * X, yt - thick, -Z], [sx * X, yb - thick, Z], fs, { facing: [sx, 0, 0] });
  if (o.proxy !== false) {
    B._pq([-X, yb, Z], [X, yb, Z], [X, yt, -Z], [-X, yt, -Z]);
    B._pq([-X, yb - thick, Z], [-X, yt - thick, -Z], [X, yt - thick, -Z], [X, yb - thick, Z]);
    B._pq([X, yb, Z], [X, yb - thick, Z], [X, yt - thick, -Z], [X, yt, -Z]);
    B._pq([-X, yb - thick, Z], [-X, yb, Z], [-X, yt, -Z], [-X, yt - thick, -Z]);
  }
  return { yb, yt };
}

/** brick chimney stack with cap; registers a smoke emitter at its top. (x,z) local; base/top absolute heights. */
export function chimney(B, x, z, yBase, yTop, w, d, st, capSt, smoke = 0.8) {
  B.box(x - w / 2, yBase, z - d / 2, x + w / 2, yTop, z + d / 2, st, { v0: 0 });
  B.box(x - w / 2 - 0.07, yTop, z - d / 2 - 0.07, x + w / 2 + 0.07, yTop + 0.1, z + d / 2 + 0.07, capSt || st);
  B.box(x - w / 2 + 0.07, yTop + 0.1, z - d / 2 + 0.07, x + w / 2 - 0.07, yTop + 0.13, z + d / 2 - 0.07, S(M.DARK, [0.03, 0.03, 0.03], 0));
  B.pbox(x - w / 2, yBase, z - d / 2, x + w / 2, yTop + 0.1, z + d / 2);
  if (smoke > 0) { const p = B.P([x, yTop + 0.15, z]); B.out.smoke.push({ p, k: smoke }); }
}

// ------------------------------------------------------------------------------------------------------------
// openings: windows / doors with reveals, trim, glass, optional shutters
// ------------------------------------------------------------------------------------------------------------
export function openingFurniture(B, W, op, sp, r) {
  const dep = op.dep;
  const inner = (s, y) => W.pt(s, y, -dep);
  const n = W.n;
  const revealSt = sp.revealSt;
  W.reveals(op, dep, revealSt);
  if (op.kind === 'door') {
    const dst = S(M.DOOR, sp.doorColor, sp.seed + 5);
    B.quad(inner(op.s0, op.y0), inner(op.s1, op.y0), inner(op.s1, op.y1), inner(op.s0, op.y1), dst, { facing: n, u0: 0, v0: 0, ao: 0.7 });
    // door frame
    W.box(op.s0 - 0.09, op.s0, op.y0, op.y1 + 0.1, 0, 0.05, sp.trimSt);
    W.box(op.s1, op.s1 + 0.09, op.y0, op.y1 + 0.1, 0, 0.05, sp.trimSt);
    W.box(op.s0 - 0.09, op.s1 + 0.09, op.y1, op.y1 + 0.1, 0, 0.05, sp.trimSt);
    // step
    W.box(op.s0 - 0.25, op.s1 + 0.25, sp.yF - 0.28, sp.yF, 0, 0.55, sp.stoneSt);
    // lantern by the door
    if (op.lamp) {
      const sl = op.s1 + 0.38, yl = op.y1 - 0.25;
      W.box(sl - 0.09, sl + 0.09, yl - 0.15, yl + 0.15, 0.0, 0.16, S(M.METAL, [0.04, 0.04, 0.04], 1));
      const gl = { ch: 'glass', type: 3, thr: 0, c: [1, 0.7, 0.4], s: sp.seed + 9 };
      const g = (s, d2) => W.pt(s, yl, d2);
      B.quad(W.pt(sl - 0.065, yl - 0.11, 0.165), W.pt(sl + 0.065, yl - 0.11, 0.165), W.pt(sl + 0.065, yl + 0.11, 0.165), W.pt(sl - 0.065, yl + 0.11, 0.165), gl, { facing: n });
      B.out.lamps.push({ p: B.P(W.pt(sl, yl, 0.3)) });
    }
    return;
  }
  // window
  const w = op.s1 - op.s0;
  const thr = op.thr;
  const gl = { ch: 'glass', type: 1, thr, c: sp.curtain, s: sp.seed + op.s0 * 3.1 + op.y0 };
  B.quad(inner(op.s0, op.y0), inner(op.s1, op.y0), inner(op.s1, op.y1), inner(op.s0, op.y1), gl, { facing: n });
  B.out.windows++;
  W.box(op.s0 - 0.07, op.s1 + 0.07, op.y0 - 0.075, op.y0, 0, 0.08, sp.stoneSt);
  W.box(op.s0 - 0.055, op.s1 + 0.055, op.y1, op.y1 + 0.1, 0, 0.045, sp.trimSt);
  W.box(op.s0 - 0.07, op.s0, op.y0, op.y1, 0, 0.035, sp.trimSt);
  W.box(op.s1, op.s1 + 0.07, op.y0, op.y1, 0, 0.035, sp.trimSt);
  if (sp.shutters && op.shut) {
    const wl = w * 0.5;
    const loose = op.loose;
    for (const side of [0, 1]) {
      const sH = side === 0 ? op.s0 : op.s1;
      const sA = side === 0 ? op.s0 - wl - 0.02 : op.s1 + 0.02, sB = side === 0 ? op.s0 - 0.02 : op.s1 + wl + 0.02;
      const mine = side === 0 ? sp.shutterSt : sp.shutterSt;
      if (loose && side === (op.looseSide || 0)) {
        const st2 = { ...sp.shutterSt, ch: 'mover', type: 1, hinge: W.pt(sH + (side === 0 ? -0.02 : 0.02), op.y0, 0.06), axis: side === 0 ? [0, 1, 0] : [0, -1, 0], amp: 0.9 };
        B.quad(W.pt(sA, op.y0, 0.06), W.pt(sB, op.y0, 0.06), W.pt(sB, op.y1, 0.06), W.pt(sA, op.y1, 0.06), st2, { facing: n, ao: 0.95 });
        B.quad(W.pt(sB, op.y0, 0.06), W.pt(sA, op.y0, 0.06), W.pt(sA, op.y1, 0.06), W.pt(sB, op.y1, 0.06), st2, { facing: [-n[0], 0, -n[2]], ao: 0.7 });
      } else {
        W.box(sA, sB, op.y0, op.y1, 0.0, 0.04, mine, { faces: 'sntwe' });
      }
    }
  }
}

/** window row layout along a wall of length len: returns openings; door = {s,w,h} placed on ground floor */
export function layoutOpenings(r, len, o) {
  const ops = [];
  const nb = Math.max(1, Math.round((len - 0.8) / o.bay));
  const pos = [];
  for (let i = 0; i < nb; i++) pos.push(len * (i + 0.5) / nb);
  let doorS = null;
  if (o.door) {
    // door in the bay nearest to the middle (+/- one bay random)
    let bi = Math.round((nb - 1) / 2) + (nb > 2 && r() < 0.5 ? (r() < 0.5 ? -1 : 1) : 0);
    bi = clamp(bi, 0, nb - 1);
    doorS = pos[bi];
  }
  for (let f = 0; f < o.floors; f++) {
    for (let i = 0; i < nb; i++) {
      const s = pos[i];
      if (doorS !== null && f === 0 && Math.abs(s - doorS) < 1e-3) continue;
      if (o.skip && r() < o.skip) continue;
      const y0 = o.yF + f * o.hf + o.sill;
      const thr = r() < 0.05 ? 0.02 + r() * 0.04 : (r() < 0.22 ? 5 : 0.12 + r() * 0.85);
      ops.push({ kind: 'win', s0: s - o.w / 2, s1: s + o.w / 2, y0, y1: y0 + o.h, dep: 0.17, thr, shut: true, loose: r() < o.loose, looseSide: r() < 0.5 ? 0 : 1 });
    }
  }
  if (doorS !== null) ops.push({ kind: 'door', s0: doorS - o.doorW / 2, s1: doorS + o.doorW / 2, y0: o.yF, y1: o.yF + o.doorH, dep: 0.17, lamp: r() < 0.55 });
  ops.nb = nb;
  return ops;
}

// ------------------------------------------------------------------------------------------------------------
// a house (all residential variants through one parametric generator)
// sp: {x,z,yaw,L,W,floors,hf,wall:{m,c,p1,p2},roof:{kind,m,c,pitch,ov,thick,moss},rng,seed,
//      stone,trim,doorColor,shutters,shutterColor,chimneys,porch,dormers,sign,bay,win,curtain}
// ------------------------------------------------------------------------------------------------------------
export function house(B, sp) {
  const r = sp.rng;
  const hl = sp.L / 2, hw = sp.W / 2;
  B.setCell(sp.x, sp.z);
  B.frame(sp.x, 0, sp.z, sp.yaw);
  const g = groundRange(B, 0, 0, hl + 0.6, hw + 0.6);
  const yF = g.max + 0.17, yB = g.min - 0.5;
  const floors = sp.floors, hf = sp.hf;
  const yE = yF + floors * hf;
  const roof = sp.roof, tan = Math.tan(roof.pitch * D2R);
  const yR = yE + hw * tan;
  const gy = yF - 0.17;
  const seed = sp.seed;
  const wallSt = S(sp.wall.m, sp.wall.c, seed, sp.wall.p1 || 0, sp.wall.p2 || 0);
  const stoneSt = S(M.STONE, sp.stone, seed + 1);
  const trimSt = S(M.PAINT, sp.trim, seed + 2);
  const roofSt = S(roof.m, roof.c, seed + 3, 0, roof.moss);
  const revealSt = S(sp.wall.m === M.PLANK ? M.PLANK : M.PLASTER, mulc(sp.wall.c, 0.9), seed, 0, 0);
  const shutterSt = S(M.PAINT, sp.shutterColor || [0.1, 0.17, 0.12], seed + 6);
  const aoFn = (y) => (0.62 + 0.38 * smooth(yF, yF + 1.2, y)) * (0.80 + 0.20 * smooth(yE, yE - 0.9, y));
  const psp = { yF, seed, stoneSt, trimSt, revealSt, shutterSt, shutters: sp.shutters, doorColor: sp.doorColor, curtain: sp.curtain || [1, 0.8, 0.5] };

  // foundation plinth (sinks into the ground)
  B.box(-hl - 0.05, yB, -hw - 0.05, hl + 0.05, yF, hw + 0.05, stoneSt, { v0: yB - gy });
  B.pbox(-hl, yB, -hw, hl, yE, hw);

  // wall openings
  const win = sp.win || { w: 1.0, h: 1.35, sill: 0.85 };
  const lo = { bay: sp.bay || 2.7, floors, hf, yF, w: win.w, h: win.h, sill: win.sill, doorW: 1.05, doorH: 2.1, loose: sp.loose !== undefined ? sp.loose : 0.12 };
  const frontOps = layoutOpenings(r, sp.L, { ...lo, door: true, skip: 0.03 });
  const backOps = layoutOpenings(r, sp.L, { ...lo, door: false, skip: 0.18 });
  const sideN = Math.max(1, Math.round(sp.W / 3.6));
  const sideOps = (flip) => layoutOpenings(r, sp.W, { ...lo, bay: 3.3, door: false, skip: 0.35 });
  const rightOps = sideOps(), leftOps = sideOps();

  const defs = [
    { W: new Wall(B, -hl, hw, hl, hw), ops: frontOps, gable: false },
    { W: new Wall(B, hl, hw, hl, -hw), ops: rightOps, gable: roof.kind === 'gable' },
    { W: new Wall(B, hl, -hw, -hl, -hw), ops: backOps, gable: false },
    { W: new Wall(B, -hl, -hw, -hl, hw), ops: leftOps, gable: roof.kind === 'gable' },
  ];
  for (const d of defs) {
    // half-timbered: posts every half window bay so that posts frame the windows
    const wst = sp.timber ? S(sp.wall.m, sp.wall.c, seed, d.W.L / d.ops.nb / 2, hf) : wallSt;
    d.W.panel(yF, yE, d.ops, wst, gy, aoFn);
    for (const op of d.ops) openingFurniture(B, d.W, op, psp, r);
    if (d.gable) {
      d.W.gable(yE, yR, wst, gy);
      // attic window in the gable
      if (hw * tan > 1.7 && sp.atticWindow !== false) {
        const s = d.W.L / 2, y0 = yE + 0.35;
        const aw = { kind: 'win', s0: s - 0.34, s1: s + 0.34, y0, y1: y0 + 0.75, dep: 0, thr: r() < 0.3 ? 5 : 0.2 + r() * 0.7 };
        d.W.box(aw.s0 - 0.07, aw.s1 + 0.07, aw.y0 - 0.07, aw.y1 + 0.07, 0, 0.06, trimSt);
        const gl = { ch: 'glass', type: 1, thr: aw.thr, c: psp.curtain, s: seed + 40 };
        B.quad(d.W.pt(aw.s0, aw.y0, 0.075), d.W.pt(aw.s1, aw.y0, 0.075), d.W.pt(aw.s1, aw.y1, 0.075), d.W.pt(aw.s0, aw.y1, 0.075), gl, { facing: d.W.n });
        B.out.windows++;
      }
    }
  }

  // roof
  const ridgeSt = roof.m === M.THATCH ? S(M.THATCH, mulc(roof.c, 0.8), seed + 4, 0, roof.moss) : S(roof.m, mulc(roof.c, 0.82), seed + 4, 0, 0);
  const ropt = { hx: hl, hz: hw, ye: yE, tan, ov: roof.ov, thick: roof.thick, st: roofSt, fascia: S(M.WOOD, mulc(PAL.wood[0], 0.8), seed), ridge: { w: roof.m === M.THATCH ? 0.5 : 0.3, h: roof.m === M.THATCH ? 0.22 : 0.15, st: ridgeSt }, ovx: roof.ovx };
  const rf = roof.kind === 'hip' ? roofHip(B, ropt) : roofGable(B, ropt);

  // chimneys
  const brickSt = S(M.BRICK, sp.chimneyColor || PAL.brick[0], seed + 7);
  const ncm = sp.chimneys;
  const ridgeHalf = roof.kind === 'hip' ? Math.max(0, hl - hw) : hl;
  const cxs = [];
  if (ncm >= 1) cxs.push(roof.kind === 'hip' ? (r() - 0.5) * ridgeHalf : (r() < 0.5 ? -1 : 1) * (hl - 0.9 - r() * 0.8));
  if (ncm >= 2) cxs.push(-cxs[0] * (0.6 + 0.4 * r()));
  for (const cx of cxs) chimney(B, cx, (r() - 0.5) * 0.4, yR - 1.3, yR + 0.95 + r() * 0.35, 0.62 + r() * 0.2, 0.62, brickSt, stoneSt, 0.9);

  // dormers on the front slope
  if (sp.dormers && roof.kind === 'gable' && floors >= 1) {
    const nd = sp.dormers;
    for (let i = 0; i < nd; i++) {
      const dx = (sp.L * (i + 0.5)) / nd - hl;
      dormer(B, { x: dx, hz: hw, yE, yR, tan, ye: yE, wallSt, trimSt, roofSt, seed: seed + 20 + i, gy, psp, r, sign: 1 });
    }
  }
  // porch over the door
  if (sp.porch) {
    const door = frontOps.find((o) => o.kind === 'door');
    if (door) porch(B, defs[0].W, door, { yF, trimSt, roofSt, stoneSt, wood: S(M.WOOD, PAL.wood[1], seed + 30), seed });
  }
  // hanging sign (inn)
  if (sp.sign) {
    const door = frontOps.find((o) => o.kind === 'door');
    if (door) hangSign(B, defs[0].W, door.s1 + 1.15, yF + 2.55, sp.sign, seed);
  }
  // weathervane on the ridge
  if (sp.vane) vane(B, hl * 0.7 * (r() < 0.5 ? -1 : 1), yR + 0.1, 0, 0.9);
  B.end();
  return { yF, yE, yR };
}

function porch(B, W, door, o) {
  const w = (door.s1 - door.s0) + 0.9, s = (door.s0 + door.s1) / 2;
  const depth = 1.5, yE = door.y1 + 0.55;
  // two posts + small gable canopy
  W.box(s - w / 2, s - w / 2 + 0.11, o.yF - 0.05, yE, depth - 0.15, depth - 0.04, o.wood);
  W.box(s + w / 2 - 0.11, s + w / 2, o.yF - 0.05, yE, depth - 0.15, depth - 0.04, o.wood);
  const a = W.pt(s - w / 2 - 0.15, yE, 0), b = W.pt(s + w / 2 + 0.15, yE, depth + 0.2);
  // canopy as a small pent roof (axis-aligned in the local frame because the wall is)
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]), z0 = Math.min(a[2], b[2]), z1 = Math.max(a[2], b[2]);
  const nx = W.nx, nz = W.nz;
  // slab with slight slope: written as a thin box + sloped top via a quad
  const p = (ss, d, y) => W.pt(ss, y, d);
  const s0 = s - w / 2 - 0.15, s1 = s + w / 2 + 0.15;
  B.quad(p(s0, depth + 0.2, yE + 0.12), p(s1, depth + 0.2, yE + 0.12), p(s1, 0, yE + 0.55), p(s0, 0, yE + 0.55), o.roofSt, { facing: [0, 1, 0] });
  B.quad(p(s0, depth + 0.2, yE), p(s1, depth + 0.2, yE), p(s1, 0, yE + 0.43), p(s0, 0, yE + 0.43), S(M.DARK, [0.05, 0.04, 0.035], 0), { facing: [0, -1, 0], ao: 0.4 });
  B.quad(p(s0, depth + 0.2, yE), p(s1, depth + 0.2, yE), p(s1, depth + 0.2, yE + 0.12), p(s0, depth + 0.2, yE + 0.12), o.trimSt, { facing: [nx, 0, nz] });
}

function dormer(B, o) {
  const { x, hz, yE, yR, tan, wallSt, trimSt, roofSt, seed, gy, psp, r } = o;
  const zf = hz - 0.9, hd = 1.15, w = 1.35;
  const yf = yE + (hz - zf) * tan * 0 + (hz - zf) * tan; // main roof plane height at zf (plane through the wall top line)
  const yRoofAt = (z) => yE + (hz - z) * tan;
  const y0 = yRoofAt(zf) - 0.35, yEave = yRoofAt(zf) + hd;
  const W = new Wall(B, x - w / 2, zf, x + w / 2, zf);
  const op = { kind: 'win', s0: 0.2, s1: w - 0.2, y0: yRoofAt(zf) + 0.15, y1: yRoofAt(zf) + hd - 0.15, dep: 0.15, thr: r() < 0.3 ? 5 : 0.2 + r() * 0.7 };
  W.panel(y0, yEave, [op], wallSt, gy, () => 0.9);
  openingFurniture(B, W, op, { ...psp, shutters: false }, r);
  // cheeks
  const depth = 2.0;
  for (const sx of [-1, 1]) {
    const xx = x + sx * w / 2;
    B.quad([xx, y0, zf], [xx, y0, zf - depth], [xx, yEave, zf - depth], [xx, yEave, zf], wallSt, { facing: [sx, 0, 0], ao: 0.9 });
  }
  const pd = 38 * D2R, rise = (w / 2 + 0.2) * Math.tan(pd), yRd = yEave + rise;
  const X = w / 2 + 0.2;
  // dormer gable triangle + roof slopes
  B.tri([x - w / 2, yEave, zf], [x + w / 2, yEave, zf], [x, yEave + (w / 2) * Math.tan(pd), zf], wallSt, { facing: [0, 0, 1] });
  const zb = zf - 2.8;
  B.quad([x - X, yEave - 0.12, zf + 0.22], [x - X, yEave - 0.12, zb], [x, yRd, zb], [x, yRd, zf + 0.22], roofSt, { facing: [0, 1, 0] });
  B.quad([x + X, yEave - 0.12, zb], [x + X, yEave - 0.12, zf + 0.22], [x, yRd, zf + 0.22], [x, yRd, zb], roofSt, { facing: [0, 1, 0] });
  // thin fascia on the front
  B.quad([x - X, yEave - 0.12, zf + 0.22], [x + X, yEave - 0.12, zf + 0.22], [x, yRd, zf + 0.22], [x, yRd, zf + 0.22], trimSt, { facing: [0, 0, 1] });
  B.pbox(x - w / 2, y0, zf - 1.4, x + w / 2, yEave, zf);
}

export function vane(B, x, y, z, s = 1) {
  // static mast; the animated vane is a mover (type 4) hinged at the mast top
  const metal = S(M.METAL, [0.05, 0.05, 0.055], 3);
  B.box(x - 0.025 * s, y, z - 0.025 * s, x + 0.025 * s, y + 1.0 * s, z + 0.025 * s, metal);
  const mv = { ch: 'mover', type: 4, hinge: [x, y + 1.0 * s, z], axis: [0, 1, 0], amp: B.yaw, m: M.METAL, c: [0.05, 0.05, 0.055], s: 4 };
  const hy = y + 1.0 * s;
  // arrow shaft + head + tail fin (all in the local x-z plane, arrow points to +x... rotated by uVaneYaw)
  B.box(x - 0.45 * s, hy - 0.02 * s, z - 0.02 * s, x + 0.55 * s, hy + 0.02 * s, z + 0.02 * s, mv);
  B.quad([x + 0.5 * s, hy - 0.09 * s, z], [x + 0.72 * s, hy, z], [x + 0.5 * s, hy + 0.09 * s, z], [x + 0.5 * s, hy + 0.09 * s, z], mv, { facing: [0, 0, 1] });
  B.quad([x - 0.45 * s, hy - 0.16 * s, z], [x - 0.15 * s, hy - 0.16 * s, z], [x - 0.15 * s, hy + 0.16 * s, z], [x - 0.45 * s, hy + 0.16 * s, z], mv, { facing: [0, 0, 1] });
  B.quad([x - 0.15 * s, hy - 0.16 * s, z], [x - 0.45 * s, hy - 0.16 * s, z], [x - 0.45 * s, hy + 0.16 * s, z], [x - 0.15 * s, hy + 0.16 * s, z], mv, { facing: [0, 0, -1] });
  B.out.vanes.push({ p: B.P([x, hy, z]) });
}

export function hangSign(B, W, s, y, colorIdx, seed) {
  // bracket arm out of the wall + a swinging board
  const wood = S(M.METAL, [0.04, 0.04, 0.045], seed);
  W.box(s - 0.025, s + 0.025, y, y + 0.05, 0, 1.15, wood);
  W.box(s - 0.025, s + 0.025, y - 0.5, y + 0.05, 0, 0.05, wood);
  const board = { ch: 'mover', type: 2, hinge: W.pt(s, y, 0.9), axis: W.d, amp: 0.8, m: M.PAINT, c: PAL.paint[colorIdx % PAL.paint.length], s: seed + 9 };
  const wb = 0.42, hb = 0.55;
  const p = (ss, yy) => W.pt(ss, yy, 0.9);
  // board plane contains the wall-normal direction: it is a quad in the (d=out, y) plane at s
  B.quad(W.pt(s - 0.03, y - 0.04 - hb, 0.9 - wb * 0.5), W.pt(s - 0.03, y - 0.04 - hb, 0.9 + wb * 0.5), W.pt(s - 0.03, y - 0.04, 0.9 + wb * 0.5), W.pt(s - 0.03, y - 0.04, 0.9 - wb * 0.5), board, { facing: W.d });
  B.quad(W.pt(s + 0.03, y - 0.04 - hb, 0.9 + wb * 0.5), W.pt(s + 0.03, y - 0.04 - hb, 0.9 - wb * 0.5), W.pt(s + 0.03, y - 0.04, 0.9 - wb * 0.5), W.pt(s + 0.03, y - 0.04, 0.9 + wb * 0.5), board, { facing: [-W.dx, 0, -W.dz] });
}

// ------------------------------------------------------------------------------------------------------------
// outbuildings, haystacks, fences, walls, lamps, laundry ...
// ------------------------------------------------------------------------------------------------------------
export function shed(B, sp) {
  const r = sp.rng, hl = sp.L / 2, hw = sp.W / 2;
  B.setCell(sp.x, sp.z);
  B.frame(sp.x, 0, sp.z, sp.yaw);
  const g = groundRange(B, 0, 0, hl + 0.4, hw + 0.4, 3, 2);
  const yF = g.max + 0.12, yB = g.min - 0.4;
  const h = sp.h, seed = sp.seed, gy = yF - 0.12;
  const wallSt = S(sp.wall.m, sp.wall.c, seed, sp.wall.p1 || 0, sp.wall.p2 || 0);
  const stoneSt = S(M.STONE, sp.stone, seed + 1);
  const roofSt = S(sp.roof.m, sp.roof.c, seed + 3, 0, sp.roof.moss || 0.3);
  const aoFn = (y) => 0.7 + 0.3 * smooth(yF, yF + 0.9, y);
  B.box(-hl - 0.03, yB, -hw - 0.03, hl + 0.03, yF, hw + 0.03, stoneSt, { v0: yB - gy });
  const mono = sp.roof.kind === 'mono';
  const yE = yF + h;
  const tan = Math.tan((sp.roof.pitch || 25) * D2R);
  const walls = [
    new Wall(B, -hl, hw, hl, hw), new Wall(B, hl, hw, hl, -hw), new Wall(B, hl, -hw, -hl, -hw), new Wall(B, -hl, -hw, -hl, hw),
  ];
  const ops = [[], [], [], []];
  // a door on the front and one window
  const ds = (r() - 0.5) * (sp.L - 3);
  ops[0].push({ kind: 'door', s0: sp.L / 2 + ds - 0.5, s1: sp.L / 2 + ds + 0.5, y0: yF, y1: yF + 1.95, dep: 0.12 });
  if (sp.L > 5) ops[0].push({ kind: 'win', s0: sp.L / 2 - ds * 0.5 + 1.1, s1: sp.L / 2 - ds * 0.5 + 1.8, y0: yF + 1.0, y1: yF + 1.7, dep: 0.12, thr: r() < 0.7 ? 5 : 0.4 + r() * 0.5 });
  const psp = { yF, seed, stoneSt, trimSt: S(M.PAINT, sp.trim, seed + 2), revealSt: S(M.PLANK, mulc(sp.wall.c, 0.7), seed), shutters: false, doorColor: sp.doorColor || PAL.paint[3], curtain: [1, 0.75, 0.4] };
  const hh = (i) => yE + (sp.roof.kind === 'gable' && (i === 1 || i === 3) ? 0 : 0);
  for (let i = 0; i < 4; i++) {
    const high = mono && i === 2 ? yE + 2 * hw * tan * 0.0 : yE;
    let top = yE;
    if (mono) top = i === 2 ? yE + 2 * hw * Math.tan((sp.roof.pitch || 14) * D2R) : yE;
    walls[i].panel(yF, top, ops[i], wallSt, gy, aoFn);
    for (const op of ops[i]) openingFurniture(B, walls[i], op, psp, r);
    if (!mono && sp.roof.kind === 'gable' && (i === 1 || i === 3)) walls[i].gable(yE, yE + hw * tan, wallSt, gy);
    if (mono && (i === 1 || i === 3)) {
      const lowY = yE, hiY = yE + 2 * hw * Math.tan((sp.roof.pitch || 14) * D2R);
      const W = walls[i];
      // trapezoid closing the side up to the sloped roof (high at the back)
      const sHigh = i === 1 ? W.L : 0; // right wall runs front(+z)->back(-z): high at its end
      B.tri(W.pt(0, lowY), W.pt(W.L, lowY), W.pt(i === 1 ? W.L : 0, hiY), wallSt, { facing: W.n, u0: 0, v0: lowY - gy });
    }
  }
  if (mono) {
    const dr = 2 * hw * Math.tan((sp.roof.pitch || 14) * D2R);
    roofMono(B, { hx: hl, hz: hw, yHigh: yE + dr, yLow: yE, ov: 0.25, thick: 0.08, st: roofSt, fascia: roofSt });
    B.pbox(-hl, yB, -hw, hl, yE + dr * 0.5, hw);
  } else {
    roofGable(B, { hx: hl, hz: hw, ye: yE, tan, ov: 0.3, thick: 0.1, st: roofSt, fascia: S(M.WOOD, PAL.wood[1], seed), ridge: null });
    B.pbox(-hl, yB, -hw, hl, yE, hw);
  }
  B.end();
}

export function haystack(B, x, z, r0, h, seed) {
  B.setCell(x, z);
  const y0 = terrainHeight(x, z) - 0.2;
  const st = S(M.STRAW, [0.55, 0.42, 0.16], seed);
  B.lathe(x, 0, z, [[r0 * 0.98, y0], [r0, y0 + h * 0.12], [r0 * 0.9, y0 + h * 0.35], [r0 * 0.62, y0 + h * 0.7], [r0 * 0.22, y0 + h * 0.93], [0.02, y0 + h]], 10, st, { vAbs: true, ao: 0.9 });
  B.plathe(x, 0, z, [[r0 * 0.98, y0], [r0, y0 + h * 0.12], [r0 * 0.9, y0 + h * 0.35], [r0 * 0.62, y0 + h * 0.7], [0.05, y0 + h]], 8);
}

export function rectStack(B, x, z, yaw, L, W, H, st) {
  B.setCell(x, z);
  B.frame(x, 0, z, yaw);
  const g = groundRange(B, 0, 0, L / 2, W / 2, 2, 1);
  B.box(-L / 2, g.min - 0.2, -W / 2, L / 2, g.max + H, W / 2, st, { v0: 0 });
  B.pbox(-L / 2, g.min - 0.2, -W / 2, L / 2, g.max + H, W / 2);
  B.end();
}

/** fence along a polyline of local-world points [[x,z],...] (world coords); posts + 2 rails, follows the terrain */
export function fence(B, pts, o = {}) {
  const spacing = o.spacing || 2.4, hgt = o.h || 1.05;
  pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.05);
  if (pts.length < 2) return;
  const post = S(M.WOOD, o.c || PAL.wood[0], o.seed || 3), rail = S(M.WOOD, mulc(o.c || PAL.wood[0], 1.05), (o.seed || 3) + 1);
  const posts = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(l / spacing));
    for (let k = 0; k < n; k++) { const t = k / n; posts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  }
  posts.push(pts[pts.length - 1]);
  const saved = [B.ox, B.oy, B.oz, B.yaw, B.c, B.s];
  B.ox = 0; B.oy = 0; B.oz = 0; B.yaw = 0; B.c = 1; B.s = 0;
  const gh = posts.map((p) => terrainHeight(p[0], p[1]));
  for (let i = 0; i < posts.length; i++) {
    const [x, z] = posts[i], y = gh[i];
    if (i === 0 || (i % 8 === 0)) B.setCell(x, z);
    B.box(x - 0.05, y - 0.25, z - 0.05, x + 0.05, y + hgt, z + 0.05, post, { v0: 0.3, faces: 'sntwe' });
    if (i < posts.length - 1) {
      const [x2, z2] = posts[i + 1], y2 = gh[i + 1];
      const dx = x2 - x, dz = z2 - z, dy = y2 - y, L = Math.hypot(dx, dy, dz);
      const ax = [dx / L, dy / L, dz / L];
      const up = [0, 1, 0];
      let az = [ax[1] * 0 - ax[2] * 1 * 0, 0, 0];
      const hz = Math.hypot(dx, dz) || 1;
      const side = [-dz / hz, 0, dx / hz];
      const upv = [ax[1] * side[2] - ax[2] * side[1], ax[2] * side[0] - ax[0] * side[2], ax[0] * side[1] - ax[1] * side[0]];
      for (const hy of [0.45, 0.85]) {
        const c = [(x + x2) / 2, (y + y2) / 2 + hy, (z + z2) / 2];
        B.obox(c, ax, upv, side, L / 2, 0.045, 0.02, rail);
      }
    }
  }
  B.ox = saved[0]; B.oy = saved[1]; B.oz = saved[2]; B.yaw = saved[3]; B.c = saved[4]; B.s = saved[5];
}

/** low drystone wall along a polyline (world coords) */
export function lowWall(B, pts, o = {}) {
  pts = pts.filter((p, i) => i === 0 || Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) > 0.05);
  if (pts.length < 2) return;
  const st = S(M.STONE, o.c || PAL.stone[0], o.seed || 5);
  const saved = [B.ox, B.oy, B.oz, B.yaw, B.c, B.s];
  B.ox = 0; B.oy = 0; B.oz = 0; B.yaw = 0; B.c = 1; B.s = 0;
  const hgt = o.h || 0.8, th = o.t || 0.45;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const n = Math.max(1, Math.round(l / 2.5));
    for (let k = 0; k < n; k++) {
      const t0 = k / n, t1 = (k + 1) / n;
      const x0 = a[0] + (b[0] - a[0]) * t0, z0 = a[1] + (b[1] - a[1]) * t0, x1 = a[0] + (b[0] - a[0]) * t1, z1 = a[1] + (b[1] - a[1]) * t1;
      const y0 = terrainHeight(x0, z0), y1 = terrainHeight(x1, z1);
      B.setCell(x0, z0);
      const dx = x1 - x0, dz = z1 - z0, L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
      const dy = y1 - y0, LL = Math.hypot(L, dy);
      const ax = [dx / LL, dy / LL, dz / LL], side = [-uz, 0, ux];
      const upv = [-ax[1] * ux * 0 + 0, 1, 0];
      const c = [(x0 + x1) / 2, (y0 + y1) / 2 + hgt * 0.5 - 0.15, (z0 + z1) / 2];
      const hh = (hgt + 0.3) * (0.9 + 0.2 * ((i * 7 + k * 13) % 5) / 5);
      B.obox([c[0], (y0 + y1) / 2 + hh * 0.5 - 0.3, c[2]], ax, [0, 1, 0], side, LL / 2 + 0.02, hh / 2, th / 2, st, { v0: 0.0 });
      B.pbox(Math.min(x0, x1) - th * 0.5, Math.min(y0, y1) - 0.3, Math.min(z0, z1) - th * 0.5, Math.max(x0, x1) + th * 0.5, Math.max(y0, y1) + hgt, Math.max(z0, z1) + th * 0.5);
    }
  }
  B.ox = saved[0]; B.oy = saved[1]; B.oz = saved[2]; B.yaw = saved[3]; B.c = saved[4]; B.s = saved[5];
}

export function lampPost(B, x, z, yaw = 0) {
  B.setCell(x, z);
  const y0 = terrainHeight(x, z);
  const metal = S(M.METAL, [0.03, 0.035, 0.035], 2);
  B.lathe(x, 0, z, [[0.12, y0 - 0.1], [0.1, y0 + 0.3], [0.05, y0 + 0.5], [0.04, y0 + 3.5]], 8, metal, { flat: false });
  // arm + lantern
  const ax = Math.cos(yaw) * 0.45, az = -Math.sin(yaw) * 0.45;
  B.box(x - 0.02, y0 + 3.45, z - 0.02, x + ax + 0.02, y0 + 3.5, z + az + 0.02, metal);
  const lx = x + ax, lz = z + az, ly = y0 + 3.15;
  B.box(lx - 0.13, ly - 0.02, lz - 0.13, lx + 0.13, ly, lz + 0.13, metal);
  B.box(lx - 0.15, ly + 0.36, lz - 0.15, lx + 0.15, ly + 0.4, lz + 0.15, metal);
  B.cyl(lx, ly + 0.4, lz, 0.2, 0.02, ly + 0.55, 4, metal, { flat: true, rot: Math.PI / 4 });
  const gl = { ch: 'glass', type: 3, thr: 0, c: [1, 0.7, 0.4], s: x * 0.13 + z * 0.17 };
  const h = 0.12, y1 = ly + 0.02, y2 = ly + 0.36;
  B.quad([lx - h, y1, lz + h], [lx + h, y1, lz + h], [lx + h, y2, lz + h], [lx - h, y2, lz + h], gl, { facing: [0, 0, 1] });
  B.quad([lx + h, y1, lz - h], [lx - h, y1, lz - h], [lx - h, y2, lz - h], [lx + h, y2, lz - h], gl, { facing: [0, 0, -1] });
  B.quad([lx + h, y1, lz + h], [lx + h, y1, lz - h], [lx + h, y2, lz - h], [lx + h, y2, lz + h], gl, { facing: [1, 0, 0] });
  B.quad([lx - h, y1, lz - h], [lx - h, y1, lz + h], [lx - h, y2, lz + h], [lx - h, y2, lz - h], gl, { facing: [-1, 0, 0] });
  B.out.lamps.push({ p: [lx, ly + 0.2, lz] });
  B.pbox(x - 0.1, y0 - 0.1, z - 0.1, x + 0.1, y0 + 3.5, z + 0.1);
}

/** clothes line between two poles with hanging sheets (cloth movers). a,b = world xz endpoints */
export function laundry(B, a, b, rng, seed) {
  B.setCell(a[0], a[1]);
  const saved = [B.ox, B.oy, B.oz, B.yaw, B.c, B.s];
  B.ox = 0; B.oy = 0; B.oz = 0; B.yaw = 0; B.c = 1; B.s = 0;
  const ya = terrainHeight(a[0], a[1]), yb = terrainHeight(b[0], b[1]);
  const hLine = 1.85;
  const wood = S(M.WOOD, PAL.wood[1], seed);
  for (const [p, y] of [[a, ya], [b, yb]]) B.box(p[0] - 0.04, y - 0.2, p[1] - 0.04, p[0] + 0.04, y + hLine + 0.1, p[1] + 0.04, wood);
  const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz), ux = dx / L, uz = dz / L;
  const nx = -uz, nz = ux;
  const lineY = (t) => ya + (yb - ya) * t + hLine - 0.12 * Math.sin(Math.PI * t) * 0.0;
  const colors = [[0.62, 0.60, 0.55], [0.55, 0.57, 0.62], [0.50, 0.12, 0.10], [0.15, 0.22, 0.40], [0.62, 0.58, 0.45], [0.35, 0.40, 0.33]];
  let s = 0.5;
  let idx = 0;
  while (s < L - 0.9) {
    const w = 0.7 + rng() * 0.7, h = 0.8 + rng() * 0.75;
    const t0 = s / L, t1 = (s + w) / L;
    const c = colors[Math.floor(rng() * colors.length)];
    const st = { ch: 'mover', type: 3, m: M.CLOTH, c, s: seed + idx * 3.7, amp: 1.0, topY: 0 };
    const NU = 6, NV = 5;
    for (let i = 0; i < NU; i++) for (let j = 0; j < NV; j++) {
      const u0 = i / NU, u1 = (i + 1) / NU, v0 = j / NV, v1 = (j + 1) / NV;
      const P = (u, v) => { const t = t0 + (t1 - t0) * u; const yTop = lineY(t) - 0.02; return [a[0] + dx * t, yTop - h * v, a[1] + dz * t]; };
      st.topY = lineY(t0 + (t1 - t0) * 0.5) - 0.02;
      const p00 = P(u0, v1), p10 = P(u1, v1), p11 = P(u1, v0), p01 = P(u0, v0);
      B.quad(p00, p10, p11, p01, st, { facing: [nx, 0, nz], u0: u0 * w, v0: (1 - v1) * h, ao: 0.95 });
    }
    s += w + 0.12 + rng() * 0.35; idx++;
  }
  // the line itself
  B.obox([(a[0] + b[0]) / 2, (ya + yb) / 2 + hLine - 0.02, (a[1] + b[1]) / 2], [ux, 0, uz], [0, 1, 0], [nx, 0, nz], L / 2, 0.006, 0.006, S(M.METAL, [0.2, 0.2, 0.2], 1));
  B.ox = saved[0]; B.oy = saved[1]; B.oz = saved[2]; B.yaw = saved[3]; B.c = saved[4]; B.s = saved[5];
}

export function gravestones(B, cx, cz, yaw, nx, nz, sx, sz, rng) {
  B.setCell(cx, cz);
  B.frame(cx, 0, cz, yaw);
  const st = S(M.STONE, [0.38, 0.37, 0.33], 5);
  for (let i = 0; i < nx; i++) for (let j = 0; j < nz; j++) {
    if (rng() < 0.2) continue;
    const lx = (i - (nx - 1) / 2) * sx + (rng() - 0.5) * 0.5, lz = (j - (nz - 1) / 2) * sz + (rng() - 0.5) * 0.5;
    const p = B.P([lx, 0, lz]);
    const y = terrainHeight(p[0], p[2]);
    const h = 0.6 + rng() * 0.5, w = 0.4 + rng() * 0.2;
    B.box(lx - w / 2, y - 0.1, lz - 0.05, lx + w / 2, y + h, lz + 0.05, st, { v0: 0.0 });
    B.cyl(lx, y + h, lz, w / 2, w / 2, y + h + 0.02, 6, st, {});
  }
  B.end();
}

export function well(B, x, z, seed) {
  B.setCell(x, z);
  const y0 = terrainHeight(x, z);
  const st = S(M.STONE, PAL.stone[0], seed), wood = S(M.WOOD, PAL.wood[0], seed + 1), roof = S(M.TILE, PAL.tile[1], seed + 2, 0, 0.3);
  B.lathe(x, 0, z, [[0.85, y0 - 0.3], [0.85, y0 + 0.9], [0.65, y0 + 0.9], [0.65, y0 + 0.2]], 10, st, { vAbs: true });
  B.box(x - 0.9, y0 + 0.9, z - 0.04, x - 0.82, y0 + 2.5, z + 0.04, wood);
  B.box(x + 0.82, y0 + 0.9, z - 0.04, x + 0.9, y0 + 2.5, z + 0.04, wood);
  B.quad([x - 1.05, y0 + 2.4, z + 0.8], [x + 1.05, y0 + 2.4, z + 0.8], [x + 1.05, y0 + 3.0, z], [x - 1.05, y0 + 3.0, z], roof, { facing: [0, 1, 0.5] });
  B.quad([x + 1.05, y0 + 2.4, z - 0.8], [x - 1.05, y0 + 2.4, z - 0.8], [x - 1.05, y0 + 3.0, z], [x + 1.05, y0 + 3.0, z], roof, { facing: [0, 1, -0.5] });
  B.pbox(x - 1.0, y0, z - 0.8, x + 1.0, y0 + 2.9, z + 0.8);
}
