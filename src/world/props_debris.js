// The catalogue of storm debris: ~28 object kinds, each a small procedural mesh (local space, metres, long axis = +x).
// aInfo for debris = (rough, spec, flutter weight, material code); see MAT in props_geo.js.
import * as THREE from 'three';
import { GeoBuilder, MAT } from './props_geo.js';

const TAU = Math.PI * 2;

// ---- individual builders -------------------------------------------------------------------------------------------
const wood = (b, r, g, bl, rough = 0.92) => b.color(r, g, bl).surf(rough, 0, 0, MAT.WOOD);

function stud(b, rnd) { wood(b, 0.60, 0.48, 0.32); b.box(2.4, 0.09, 0.04); b.color(0.50, 0.40, 0.27).push().translate(1.2, 0, 0).box(0.02, 0.09, 0.04).pop(); }
function plank(b, rnd) { wood(b, 0.36, 0.30, 0.23); b.box(1.8, 0.19, 0.022); }
function plankShort(b, rnd) {
  wood(b, 0.42, 0.34, 0.25);
  b.extrude([[-0.35, -0.085], [0.30, -0.085], [0.36, -0.02], [0.27, 0.035], [0.38, 0.085], [-0.35, 0.085]], 0.02);
}
function beam(b, rnd) { wood(b, 0.30, 0.24, 0.18); b.box(3.2, 0.14, 0.085); b.color(0.55, 0.45, 0.30).push().translate(1.6, 0, 0).box(0.03, 0.14, 0.085).pop(); }
function postWhole(b, rnd) {
  wood(b, 0.32, 0.26, 0.19);
  b.push().rotZ(-Math.PI / 2).cyl(0.052, 0.058, 1.4, 8).pop();
  b.push().translate(0.78, 0, 0).rotZ(-Math.PI / 2).cyl(0.0, 0.052, 0.18, 8, false).pop();
}
function postBroken(b, rnd) {
  wood(b, 0.34, 0.27, 0.20);
  b.push().rotZ(-Math.PI / 2).cyl(0.055, 0.06, 0.8, 8).pop();
  // splintered end: three skewed spikes
  b.color(0.62, 0.50, 0.34);
  for (let i = 0; i < 3; i++) b.push().translate(0.4, (i - 1) * 0.025, (i % 2 - 0.5) * 0.04).rotZ(-Math.PI / 2 + (i - 1) * 0.25).translate(0, 0.07, 0).cyl(0.0, 0.025, 0.16, 5, false).pop();
}
function tile(b, rnd) {
  b.color(0.46, 0.18, 0.095).surf(0.85, 0.04, 0, MAT.TERRA);
  b.grid(6, 2, (u, v, o) => { const a = (u - 0.5) * 2.3; o[0] = (v - 0.5) * 0.42; o[1] = 0.075 * Math.cos(a) - 0.04; o[2] = 0.075 * Math.sin(a) * (1.0 - 0.18 * v); return o; }, { flip: true, uvScale: [0.2, 0.42] });
}
function slate(b, rnd) { b.color(0.065, 0.07, 0.085).surf(0.7, 0.08, 0, MAT.PLAIN); b.box(0.34, 0.012, 0.22); }
function corrGrid(b, L, W, waves, bend, torn) {
  const wl = W / waves;
  b.grid(6, waves * 4, (u, v, o) => {
    const x = (u - 0.5) * L, z = (v - 0.5) * W;
    let y = 0.022 * Math.sin((z / wl) * TAU) + bend * (x * x) / (L * L) * 1.2 + 0.06 * Math.sin(x * 1.3 + z * 0.7);
    o[0] = x; o[1] = y; o[2] = z; return o;
  }, { uvScale: [L, W] });
}
function corrSheet(b, rnd) { b.color(0.62, 0.64, 0.65).surf(0.35, 0.9, 0, MAT.ZINC); corrGrid(b, 2.4, 0.84, 5, 0.18); }
function corrPiece(b, rnd) { b.color(0.55, 0.52, 0.5).surf(0.4, 0.8, 0, MAT.ZINC); corrGrid(b, 1.1, 0.66, 4, -0.35); }
function plywood(b, rnd) {
  b.color(0.60, 0.48, 0.30).surf(0.85, 0, 0, MAT.PLY);
  b.grid(8, 4, (u, v, o) => { const x = (u - 0.5) * 2.4, z = (v - 0.5) * 1.2; o[0] = x; o[1] = 0.07 * Math.sin(x * 1.6) * (0.6 + 0.8 * v); o[2] = z; return o; }, { uvScale: [2.4, 1.2], flip: true });
  b.color(0.45, 0.36, 0.22).push().translate(0, -0.006, 0).box(2.4, 0.012, 1.2, { skip: ['+y', '-y'] }).pop();
}
function plywoodScrap(b, rnd) {
  b.color(0.58, 0.46, 0.29).surf(0.85, 0, 0, MAT.PLY);
  b.push().rotX(Math.PI / 2).extrude([[-0.34, -0.22], [0.25, -0.26], [0.36, 0.05], [0.12, 0.26], [-0.30, 0.2], [-0.4, 0.0]], 0.012).pop();
}
function baleSquare(b, rnd) {
  b.color(0.74, 0.56, 0.24).surf(1.0, 0, 0, MAT.STRAW); b.box(0.95, 0.38, 0.48, { grain: 'x' });
  b.color(0.07, 0.07, 0.06).surf(0.7, 0, 0, MAT.PLAIN);
  for (const x of [-0.25, 0.25]) b.push().translate(x, 0, 0).box(0.015, 0.39, 0.49).pop();
}
function baleChunk(b, rnd) {
  b.color(0.72, 0.55, 0.23).surf(1.0, 0, 0, MAT.STRAW);
  b.push().rotZ(Math.PI / 2).cyl(0.42, 0.42, 0.62, 12).pop();
}
function leafCluster(b, rnd, p, n, size) {
  b.color(0.10, 0.20, 0.05).surf(0.7, 0.04, 0.35, MAT.LEAF);
  for (let i = 0; i < n; i++) {
    const a = rnd() * TAU, e = (rnd() - 0.5) * 1.6, d = 0.03 + rnd() * size, s = size * (0.5 + rnd() * 0.7);
    const cx = p.x + Math.cos(a) * d, cy = p.y + Math.sin(e) * d, cz = p.z + Math.sin(a) * d;
    const ax = Math.cos(a + 1.2), az = Math.sin(a + 1.2);
    const nx = ax * 0.3, ny = 0.9, nz = az * 0.3;
    const i0 = b.v(cx - ax * s * 0.5, cy, cz - az * s * 0.5, nx, ny, nz, 0, 0);
    const i1 = b.v(cx + ax * s * 0.5, cy, cz + az * s * 0.5, nx, ny, nz, s, 0);
    const i2 = b.v(cx + (ax * 0.2) * s, cy + s * 0.9, cz + az * 0.2 * s, nx, ny, nz, s * 0.5, s);
    b.tri(i0, i1, i2);
  }
}
function branchPath(rnd, len, bendA) {
  const pts = [];
  for (let i = 0; i < 7; i++) { const t = i / 6; pts.push(new THREE.Vector3((t - 0.5) * len, Math.sin(t * 3.1) * bendA + (rnd() - 0.5) * 0.03, Math.cos(t * 2.3) * bendA * 0.6 + (rnd() - 0.5) * 0.03)); }
  return pts;
}
function branch(b, rnd) {
  b.color(0.20, 0.14, 0.09).surf(1.0, 0, 0, MAT.BARK);
  const path = branchPath(rnd, 2.6, 0.12);
  b.tube(path, (t) => 0.05 * (1 - t) + 0.012, 6, true);
  for (let k = 0; k < 4; k++) {
    const t = 0.25 + k * 0.2, i = Math.floor(t * 6), p = path[i];
    const dir = new THREE.Vector3(0.4 + rnd() * 0.4, (rnd() - 0.5) * 0.9, (rnd() - 0.5) * 1.2).normalize();
    const tp = []; for (let s = 0; s < 4; s++) tp.push(p.clone().addScaledVector(dir, s * 0.2).add(new THREE.Vector3(0, s * s * 0.01, 0)));
    b.color(0.2, 0.14, 0.09).surf(1.0, 0, 0, MAT.BARK);
    b.tube(tp, (t2) => 0.016 * (1 - t2) + 0.005, 4, true);
    leafCluster(b, rnd, tp[3], 9, 0.18);
  }
  leafCluster(b, rnd, path[6], 12, 0.22);
}
function twigBundle(b, rnd) {
  for (let k = 0; k < 4; k++) {
    const dir = new THREE.Vector3(1, (rnd() - 0.5) * 0.4, (rnd() - 0.5) * 0.4).normalize();
    const tp = []; for (let s = 0; s < 4; s++) tp.push(dir.clone().multiplyScalar(-0.3 + s * 0.22).add(new THREE.Vector3(0, (k - 1.5) * 0.02, (rnd() - 0.5) * 0.05)));
    b.color(0.22, 0.16, 0.10).surf(1.0, 0, 0, MAT.BARK);
    b.tube(tp, (t) => 0.012 * (1 - t) + 0.004, 4, true);
    leafCluster(b, rnd, tp[3], 7, 0.13);
  }
}
function fencePanel(b, rnd) {
  wood(b, 0.36, 0.30, 0.23);
  for (const y of [-0.28, 0.28]) b.push().translate(0, y, -0.03).box(2.4, 0.075, 0.035, { grain: 'x' }).pop();
  for (let i = 0; i < 7; i++) b.push().translate(-1.04 + i * 0.347, 0, 0.0).box(0.1, 0.95 - (i % 2) * 0.05, 0.02, { grain: 'y' }).pop();
}
function barrel(b, rnd) {
  b.color(0.30, 0.115, 0.06).surf(0.5, 0.3, 0, MAT.RUST);
  b.push().rotZ(Math.PI / 2);
  b.lathe([[0.0, -0.44], [0.27, -0.44], [0.29, -0.41], [0.285, -0.37], [0.272, -0.3], [0.29, -0.28], [0.272, -0.26], [0.272, -0.02], [0.29, 0.0], [0.272, 0.02], [0.272, 0.26], [0.29, 0.28], [0.272, 0.3], [0.285, 0.37], [0.29, 0.41], [0.27, 0.44], [0.0, 0.44]], 10);
  b.pop();
}
function bucket(b, rnd) {
  b.color(0.55, 0.57, 0.58).surf(0.4, 0.7, 0, MAT.ZINC);
  b.push().rotZ(Math.PI / 2);
  b.lathe([[0.0, -0.13], [0.105, -0.13], [0.115, -0.12], [0.145, 0.11], [0.15, 0.13], [0.135, 0.13], [0.0, 0.13]], 10);
  b.pop();
  b.color(0.2, 0.2, 0.2).surf(0.6, 0.4, 0, MAT.RUST);
  b.push().translate(0.13, 0, 0).rotX(Math.PI / 2).torus(0.14, 0.006, 10, 4).pop();
}
function clothGrid(b, w, h, nx, ny, col, mat = MAT.CLOTH) {
  b.color(col[0], col[1], col[2]).surf(0.9, 0.02, 1, mat);
  b.grid(nx, ny, (u, v, o) => { o[0] = (u - 0.5) * w; o[1] = 0.04 * Math.sin(u * 5 + v * 3); o[2] = (v - 0.5) * h; return o; }, { uvScale: [w, h] });
}
function tarp(b, rnd) { clothGrid(b, 2.5, 1.8, 9, 6, [0.07, 0.17, 0.30]); }
function rag(b, rnd) { clothGrid(b, 0.9, 0.55, 5, 3, [0.62, 0.58, 0.5]); }
function sod(b, rnd) {
  b.color(0.12, 0.085, 0.05).surf(1.0, 0, 0, MAT.EARTH);
  const k0 = b.vcount;
  b.grid(8, 6, (u, v, o) => {
    const a = u * TAU, e = -Math.PI * 0.5 + v * Math.PI;
    const n = 1.0 + 0.22 * Math.sin(a * 3 + e * 2) + 0.15 * Math.sin(a * 5 - e * 3 + 1);
    o[0] = Math.cos(a) * Math.cos(e) * 0.30 * n; o[1] = Math.sin(e) * 0.17 * n; o[2] = Math.sin(a) * Math.cos(e) * 0.24 * n; return o;
  }, { flip: false });
  for (let i = k0; i < b.vcount; i++) { // green on top
    const ny = b.nrm[i * 3 + 1];
    const g = Math.max(0, Math.min(1, ny * 1.6 - 0.2));
    b.col[i * 3] = 0.12 * (1 - g) + 0.12 * g; b.col[i * 3 + 1] = 0.085 * (1 - g) + 0.22 * g; b.col[i * 3 + 2] = 0.05 * (1 - g) + 0.05 * g;
  }
}
function hayClump(b, rnd) {
  b.color(0.74, 0.58, 0.26).surf(1.0, 0, 0.6, MAT.STRAW);
  for (let i = 0; i < 16; i++) {
    const a = rnd() * TAU, e = (rnd() - 0.5) * 2.2, len = 0.30 + rnd() * 0.35, curl = (rnd() - 0.5) * 0.5;
    const dx = Math.cos(a) * Math.cos(e), dy = Math.sin(e), dz = Math.sin(a) * Math.cos(e);
    const px = -dz, pz = dx, w = 0.012;
    const ids = [];
    for (let s = 0; s <= 3; s++) {
      const t = s / 3, o = t * len - len * 0.5, cx = dx * o, cy = dy * o + curl * t * t, cz = dz * o;
      ids.push(b.v(cx - px * w, cy, cz - pz * w, 0, 1, 0, t * len, 0), b.v(cx + px * w, cy, cz + pz * w, 0, 1, 0, t * len, 0.02));
    }
    for (let s = 0; s < 3; s++) b.quad(ids[s * 2], ids[s * 2 + 1], ids[s * 2 + 3], ids[s * 2 + 2]);
  }
}
function chips(b, rnd) {
  wood(b, 0.40, 0.32, 0.22);
  for (let i = 0; i < 3; i++) {
    const l = 0.18 + rnd() * 0.3;
    b.push().translate((rnd() - 0.5) * 0.2, (rnd() - 0.5) * 0.1, (rnd() - 0.5) * 0.1).rotZ(rnd() * TAU).rotY(rnd() * TAU)
      .extrude([[-l * 0.5, -0.02], [l * 0.5, 0], [-l * 0.5, 0.025]], 0.012).pop();
  }
}
function door(b, rnd) {
  b.color(0.55, 0.60, 0.58).surf(0.8, 0.08, 0, MAT.PAINT);
  b.box(2.0, 0.85, 0.04, { grain: 'x' });
  b.color(0.50, 0.55, 0.53);
  for (const [x, y, w, h] of [[-0.5, 0.2, 0.7, 0.28], [-0.5, -0.2, 0.7, 0.28], [0.45, 0.2, 0.8, 0.28], [0.45, -0.2, 0.8, 0.28]]) b.push().translate(x, y, 0.025).box(w, h, 0.012).pop();
  b.color(0.15, 0.12, 0.08).surf(0.4, 0.5, 0, MAT.RUST);
  b.push().translate(0.2, 0.0, 0.05).sphere(0.03, 8, 5).pop();
}
function shutter(b, rnd) {
  b.color(0.18, 0.30, 0.24).surf(0.8, 0.05, 0, MAT.PAINT);
  b.push().translate(0, 0.27, 0).box(1.3, 0.04, 0.04).pop();
  b.push().translate(0, -0.27, 0).box(1.3, 0.04, 0.04).pop();
  for (let i = 0; i < 10; i++) b.push().translate(-0.55 + i * 0.12, 0, 0).rotZ(0.0).rotX(0.5).box(0.1, 0.5, 0.012, { grain: 'y' }).pop();
}
function tire(b, rnd) {
  b.color(0.035, 0.035, 0.035).surf(0.85, 0.1, 0, MAT.RUBBER);
  b.push().rotX(Math.PI / 2).torus(0.27, 0.1, 14, 8).pop();
}
function chaff(b, rnd) {
  b.color(0.85, 0.66, 0.30).surf(0.9, 0, 0.8, MAT.STRAW);
  for (let i = 0; i < 3; i++) {
    const a = i * 1.05;
    const w = 0.045, h = 0.014, ca = Math.cos(a), sa = Math.sin(a);
    const i0 = b.v(-w, -h * ca, -h * sa, 0, 0, 1, 0, 0), i1 = b.v(w, -h * ca, -h * sa, 0, 0, 1, 1, 0), i2 = b.v(w, h * ca, h * sa, 0, 0, 1, 1, 1), i3 = b.v(-w, h * ca, h * sa, 0, 0, 1, 0, 1);
    b.quad(i0, i1, i2, i3);
  }
}

/** Catalogue. size = characteristic size (m) used for the minimum on-screen size; bound = bounding radius (m);
 *  align 0..1 = how much the long axis follows the flow; tumble = tumble rate scale; heavy 0..1 = how high it can be lifted;
 *  axis = bias for the tumble axis (end-over-end = z, roll = x, flat = y); weight = share of the instance budget. */
export const KINDS = [
  { name: 'chips',       build: chips,        weight: 0.150, size: 0.22, bound: 0.25, align: 0.3, tumble: 1.8, heavy: 1.0,  axis: [0, 0, 0] },
  { name: 'chaff',       build: chaff,        weight: 0.085, size: 0.07, bound: 0.06, align: 0.0, tumble: 2.5, heavy: 1.0,  axis: [0, 0, 0] },
  { name: 'slate',       build: slate,        weight: 0.060, size: 0.28, bound: 0.2,  align: 0.1, tumble: 1.6, heavy: 0.9,  axis: [0, 0, 1.5] },
  { name: 'tile',        build: tile,         weight: 0.045, size: 0.30, bound: 0.22, align: 0.1, tumble: 1.5, heavy: 0.8,  axis: [0, 0, 1.2] },
  { name: 'plankShort',  build: plankShort,   weight: 0.070, size: 0.55, bound: 0.45, align: 0.6, tumble: 1.2, heavy: 0.9,  axis: [0, 0, 2.0] },
  { name: 'plank',       build: plank,        weight: 0.065, size: 0.9,  bound: 0.95, align: 0.7, tumble: 0.9, heavy: 0.75, axis: [0.4, 0, 1.5] },
  { name: 'stud',        build: stud,         weight: 0.045, size: 1.2,  bound: 1.2,  align: 0.8, tumble: 0.8, heavy: 0.7,  axis: [0.6, 0, 1.2] },
  { name: 'beam',        build: beam,         weight: 0.012, size: 1.6,  bound: 1.65, align: 0.85, tumble: 0.45, heavy: 0.35, axis: [0.3, 0, 1.4] },
  { name: 'postBroken',  build: postBroken,   weight: 0.012, size: 0.5,  bound: 0.5,  align: 0.5, tumble: 1.0, heavy: 0.55, axis: [0.8, 0, 1.2] },
  { name: 'postWhole',   build: postWhole,    weight: 0.010, size: 0.8,  bound: 0.85, align: 0.7, tumble: 0.8, heavy: 0.5,  axis: [0.8, 0, 1.2] },
  { name: 'corrSheet',   build: corrSheet,    weight: 0.032, size: 1.3,  bound: 1.3,  align: 0.55, tumble: 0.7, heavy: 0.65, axis: [0.3, 1.2, 0.3] },
  { name: 'corrPiece',   build: corrPiece,    weight: 0.030, size: 0.7,  bound: 0.65, align: 0.4, tumble: 1.1, heavy: 0.75, axis: [0.3, 0.8, 0.8] },
  { name: 'plywood',     build: plywood,      weight: 0.020, size: 1.3,  bound: 1.4,  align: 0.5, tumble: 0.6, heavy: 0.6,  axis: [0.2, 1.2, 0.4] },
  { name: 'plywoodScrap',build: plywoodScrap, weight: 0.030, size: 0.5,  bound: 0.45, align: 0.2, tumble: 1.4, heavy: 0.9,  axis: [0.2, 0.6, 0.6] },
  { name: 'baleSquare',  build: baleSquare,   weight: 0.018, size: 0.6,  bound: 0.6,  align: 0.3, tumble: 0.6, heavy: 0.4,  axis: [0.5, 0.5, 0.5] },
  { name: 'baleChunk',   build: baleChunk,    weight: 0.014, size: 0.6,  bound: 0.5,  align: 0.2, tumble: 0.6, heavy: 0.35, axis: [0.4, 0.4, 0.8] },
  { name: 'branch',      build: branch,       weight: 0.026, size: 1.0,  bound: 1.4,  align: 0.6, tumble: 0.8, heavy: 0.7,  axis: [0.5, 0.2, 1.0] },
  { name: 'twigBundle',  build: twigBundle,   weight: 0.030, size: 0.5,  bound: 0.5,  align: 0.4, tumble: 1.3, heavy: 1.0,  axis: [0.5, 0.4, 0.8] },
  { name: 'fencePanel',  build: fencePanel,   weight: 0.010, size: 1.3,  bound: 1.3,  align: 0.5, tumble: 0.5, heavy: 0.4,  axis: [0.2, 0.8, 0.8] },
  { name: 'barrel',      build: barrel,       weight: 0.008, size: 0.6,  bound: 0.55, align: 0.3, tumble: 0.7, heavy: 0.28, axis: [0.3, 0.3, 1.0] },
  { name: 'bucket',      build: bucket,       weight: 0.007, size: 0.28, bound: 0.25, align: 0.2, tumble: 1.5, heavy: 0.7,  axis: [0.5, 0.5, 0.5] },
  { name: 'tarp',        build: tarp,         weight: 0.014, size: 1.5,  bound: 1.4,  align: 0.6, tumble: 0.6, heavy: 1.0,  axis: [0.5, 0.3, 0.3], flutter: 1 },
  { name: 'rag',         build: rag,          weight: 0.030, size: 0.6,  bound: 0.5,  align: 0.5, tumble: 1.2, heavy: 1.0,  axis: [0.4, 0.4, 0.4], flutter: 1 },
  { name: 'sod',         build: sod,          weight: 0.038, size: 0.45, bound: 0.38, align: 0.2, tumble: 1.0, heavy: 0.45, axis: [0.5, 0.5, 0.5] },
  { name: 'hayClump',    build: hayClump,     weight: 0.070, size: 0.7,  bound: 0.4,  align: 0.2, tumble: 1.2, heavy: 1.0,  axis: [0.5, 0.5, 0.5] },
  { name: 'door',        build: door,         weight: 0.006, size: 1.4,  bound: 1.15, align: 0.5, tumble: 0.45, heavy: 0.3, axis: [0.2, 0.5, 1.0] },
  { name: 'shutter',     build: shutter,      weight: 0.007, size: 0.9,  bound: 0.75, align: 0.4, tumble: 0.8, heavy: 0.5,  axis: [0.2, 0.6, 1.0] },
  { name: 'tire',        build: tire,         weight: 0.005, size: 0.55, bound: 0.4,  align: 0.3, tumble: 0.9, heavy: 0.3,  axis: [0.5, 0.5, 0.5] },
];

/** Build the BufferGeometry for one kind (deterministic from the kind index). */
export function buildKindGeometry(kind, index, rngFactory) {
  const b = new GeoBuilder();
  kind.build(b, rngFactory(7001 + index * 13));
  if (kind.flutter) { // flutter weight: stronger toward the grid's edges (info.z)
    for (let i = 0; i < b.vcount; i++) b.inf[i * 4 + 2] = 1;
  } else {
    for (let i = 0; i < b.vcount; i++) b.inf[i * 4 + 2] = 0;
  }
  return b.toGeometry();
}
