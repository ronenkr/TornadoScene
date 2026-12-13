// Hand-built prop models (local space: origin at ground contact, +y up, +x = "front/length", metres).
// All use GeoBuilder transforms; materials are described by vertex colour + surf(rough, spec, ao, MAT.*).
import * as THREE from 'three';
import { MAT } from './props_geo.js';

const TAU = Math.PI * 2;
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);

// ---- small near-field props ------------------------------------------------------------------------------------------
export function fencePost(b, rnd, h = 1.3, thick = 1) {
  const r0 = (0.05 + rnd() * 0.012) * thick;
  b.color(0.36 + rnd() * 0.05, 0.295 + rnd() * 0.04, 0.225).surf(0.92, 0, 1, MAT.WOOD).seed(rnd());
  b.push().translate(0, h * 0.5 - 0.18, 0).rotY(rnd() * TAU).cyl(r0 * 0.9, r0 * 1.12, h + 0.36, 7, false).pop();
  b.push().translate(0, h + 0.018, 0).rotY(rnd() * TAU).rotZ((rnd() - 0.5) * 0.7).cyl(0.0, r0 * 0.9, 0.055, 7, false).pop();
}

export function churn(b, rnd) {
  // old, dull galvanised steel: dark warm grey (the first version was pale and glowed like milk-white plastic in the sun)
  b.color(0.165 + rnd() * 0.02, 0.152 + rnd() * 0.02, 0.132).surf(0.62, 0.30, 1, MAT.ZINC).seed(rnd());
  b.lathe([[0.0, 0.0], [0.15, 0.0], [0.168, 0.012], [0.188, 0.05], [0.2, 0.14], [0.206, 0.34], [0.198, 0.49], [0.17, 0.585], [0.128, 0.652], [0.1, 0.688], [0.097, 0.74], [0.0, 0.74]], 16);
  b.color(0.15, 0.145, 0.128);
  b.lathe([[0.0, 0.735], [0.128, 0.735], [0.134, 0.752], [0.125, 0.772], [0.07, 0.8], [0.03, 0.81], [0.025, 0.83], [0.0, 0.83]], 16);
  b.color(0.3, 0.3, 0.3).surf(0.6, 0.4, 1, MAT.RUST);
  for (const s of [-1, 1]) b.push().translate(s * 0.2, 0.55, 0).rotX(Math.PI / 2).rotZ(s > 0 ? 0 : Math.PI).translate(0.03, 0, 0).torus(0.05, 0.011, 8, 5).pop();
}

export function crate(b, rnd, sx = 0.56, sy = 0.34, sz = 0.38) {
  b.color(0.43, 0.34, 0.23).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  const slat = 0.062, gap = 0.012, t = 0.018;
  for (const [x, z] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) b.push().translate(x * (sx / 2 - 0.022), sy / 2, z * (sz / 2 - 0.022)).box(0.044, sy, 0.044, { grain: 'y' }).pop();
  const n = Math.floor(sy / (slat + gap));
  for (let i = 0; i < n; i++) {
    const y = 0.02 + slat / 2 + i * (slat + gap);
    b.color(0.40 + rnd() * 0.08, 0.32 + rnd() * 0.06, 0.22);
    for (const sgn of [-1, 1]) {
      if (!(i === 2 && sgn === 1)) b.push().translate(0, y, sgn * (sz / 2 - t / 2)).box(sx, slat, t, { grain: 'x' }).pop();
      b.push().translate(sgn * (sx / 2 - t / 2), y, 0).box(t, slat, sz - 0.05, { grain: 'z' }).pop();
    }
  }
  b.push().translate(0, 0.012, 0).box(sx - 0.04, 0.022, sz - 0.04).pop();
}

export function bucketUp(b, rnd, upright = false) {
  b.color(0.50, 0.42, 0.36).surf(0.55, 0.35, 1, MAT.RUST).seed(rnd());
  b.push().translate(0, 0.13, 0);
  if (!upright) b.rotX(Math.PI);
  b.lathe([[0.0, -0.13], [0.108, -0.13], [0.118, -0.118], [0.15, 0.115], [0.157, 0.13], [0.143, 0.13], [0.0, 0.12]], 14);
  b.pop();
}

export function stoneMarker(b, rnd, h = 0.72, w = 0.34) {
  b.color(0.50, 0.49, 0.45).surf(0.95, 0.02, 1, MAT.STONE).seed(rnd());
  const k = [rnd() * 6, rnd() * 6, rnd() * 6];
  b.grid(14, 10, (u, v, o) => {
    const a = u * TAU;
    const dome = v < 0.82 ? 1 - 0.12 * v : Math.sqrt(Math.max(0, 1 - Math.pow((v - 0.82) / 0.18, 2))) * 0.9;
    const n = 1 + 0.10 * Math.sin(a * 2 + k[0]) + 0.07 * Math.sin(a * 5 + v * 4 + k[1]) + 0.05 * Math.sin(a * 3 - v * 6 + k[2]);
    const sq = 1 + 0.22 * Math.pow(Math.abs(Math.cos(2 * a)), 0.5) * 0;
    o[0] = Math.cos(a) * w * 0.5 * dome * n;
    o[1] = v * h * (v > 0.82 ? 1 - (v - 0.82) * 0.25 : 1);
    o[2] = Math.sin(a) * w * 0.4 * dome * n;
    return o;
  }, { flip: true, uvScale: [1.2, 1.0] });
}

export function platform(b, rnd) {
  b.color(0.40, 0.32, 0.22).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  for (const [x, z] of [[-0.46, -0.4], [0.46, -0.4], [0.46, 0.4], [-0.46, 0.4]]) b.push().translate(x, 0.19, z).box(0.07, 0.38, 0.07, { grain: 'y' }).pop();
  for (let i = 0; i < 6; i++) { b.color(0.40 + rnd() * 0.08, 0.32 + rnd() * 0.05, 0.22); b.push().translate(0, 0.41, -0.4 + 0.16 * i + 0.01).box(1.06, 0.034, 0.145, { grain: 'x' }).pop(); }
  for (const z of [-0.36, 0.36]) b.push().translate(0, 0.37, z).box(1.0, 0.07, 0.05).pop();
}

export function signBoard(b, rnd, w = 1.18, h = 0.5) {
  b.color(0.30, 0.24, 0.17).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  for (const x of [-w * 0.38, w * 0.38]) b.push().translate(x, 0.8, 0).box(0.085, 1.65, 0.085, { grain: 'y' }).pop();
  b.color(0.16, 0.20, 0.15).surf(0.8, 0.04, 1, MAT.PAINT).seed(rnd());
  b.push().translate(0, 1.34, 0.062).box(w + 0.06, h + 0.06, 0.034).pop();
  // face with decal uv (0..1)
  b.color(1, 1, 1).surf(0.8, 0.04, 1, MAT.SIGN);
  const z = 0.082, y0 = 1.34 - h / 2, y1 = 1.34 + h / 2;
  const a = b.v(-w / 2, y0, z, 0, 0, 1, 0, 0), c = b.v(w / 2, y0, z, 0, 0, 1, 1, 0), d = b.v(w / 2, y1, z, 0, 0, 1, 1, 1), e = b.v(-w / 2, y1, z, 0, 0, 1, 0, 1);
  b.quad(a, c, d, e);
}

// ---- farm gate (5 bar, galvanised) ----------------------------------------------------------------------------------------
export function farmGate(b, rnd, len = 3.5, hgt = 1.15) {
  b.color(0.55, 0.57, 0.58).surf(0.45, 0.6, 1, MAT.ZINC).seed(rnd());
  const r = 0.017;
  const bars = [0.1, 0.34, 0.58, 0.82, hgt - 0.04];
  for (const y of bars) b.push().translate(len / 2, y, 0).rotZ(Math.PI / 2).cyl(r, r, len, 6, true).pop();
  for (const x of [0.02, len - 0.02]) b.push().translate(x, hgt / 2 + 0.03, 0).cyl(r * 1.1, r * 1.1, hgt, 6, true).pop();
  // diagonal brace
  const dl = Math.hypot(len - 0.2, hgt - 0.2), ang = Math.atan2(hgt - 0.2, len - 0.2);
  b.push().translate(len / 2, hgt / 2, 0).rotZ(ang).rotZ(-Math.PI / 2).cyl(r * 0.9, r * 0.9, dl, 6, true).pop();
  // vertical stays
  for (const x of [len * 0.33, len * 0.66]) b.push().translate(x, hgt / 2 + 0.03, 0).cyl(r * 0.8, r * 0.8, hgt - 0.12, 6, true).pop();
}
export function gatePost(b, rnd, h = 1.6) {
  b.color(0.30, 0.24, 0.17).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  b.push().translate(0, h / 2 - 0.3, 0).box(0.2, h + 0.6, 0.2, { grain: 'y' }).pop();
  b.push().translate(0, h + 0.03, 0).box(0.24, 0.05, 0.24).pop();
}

// ---- power pole -------------------------------------------------------------------------------------------------------------
export const POLE_H = 9.6;
export function pole(b, rnd) {
  const H = POLE_H;
  b.color(0.21, 0.16, 0.115).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  b.push().translate(0, H / 2 - 0.4, 0).cyl(0.105, 0.165, H + 0.8, 9, true).pop();
  const yc = H - 1.15;
  b.color(0.25, 0.19, 0.13);
  b.push().translate(0, yc, 0).box(0.1, 0.12, 2.4, { grain: 'z' }).pop();
  for (const s of [-1, 1]) b.push().translate(0, yc - 0.42, s * 0.55).rotX(s * 0.8).box(0.07, 0.92, 0.06, { grain: 'y' }).pop();
  // pins + insulators
  const ins = [[0, yc + 0.06, -0.9], [0, yc + 0.06, 0.9], [0, H + 0.02, 0]];
  for (const [x, y, z] of ins) {
    b.color(0.16, 0.12, 0.09).surf(0.9, 0, 1, MAT.WOOD);
    b.push().translate(x, y + 0.05, z).cyl(0.012, 0.014, 0.1, 5, false).pop();
    b.color(0.42, 0.40, 0.33).surf(0.25, 0.7, 1, MAT.PLAIN);
    b.push().translate(x, y + 0.14, z).cyl(0.032, 0.05, 0.1, 8, true).pop();
    b.push().translate(x, y + 0.205, z).cyl(0.02, 0.034, 0.045, 8, true).pop();
  }
  // transformer-less: a cross-bolt plate and a stub of earth wire
  b.color(0.18, 0.18, 0.19).surf(0.5, 0.5, 1, MAT.ZINC);
  b.push().translate(0.07, yc, 0).box(0.02, 0.2, 0.2).pop();
}
export const POLE_WIRE = [[0, POLE_H - 1.15 + 0.3, -0.9], [0, POLE_H - 1.15 + 0.3, 0.9], [0, POLE_H + 0.3, 0]];

// ---- round hay bale (axis along z, rests on its curved side) ------------------------------------------------------------
export function roundBale(b, rnd) {
  b.color(0.80, 0.62, 0.28).surf(1.0, 0, 1, MAT.STRAW).seed(rnd());
  b.push().translate(0, 0.74, 0).rotX(Math.PI / 2);
  b.lathe([[0.0, -0.6], [0.60, -0.6], [0.72, -0.56], [0.76, -0.48], [0.77, 0.0], [0.76, 0.48], [0.72, 0.56], [0.60, 0.6], [0.0, 0.6]], 22);
  b.pop();
}

// ---- tractor (front = +x) ------------------------------------------------------------------------------------------------------
function wheel(b, rnd, R, r, width, lugs, rimCol) {
  b.color(0.04, 0.04, 0.04).surf(0.85, 0.08, 1, MAT.RUBBER);
  b.push().rotX(Math.PI / 2);
  b.torus(R - r * 0.6, r, 18, 8);
  b.pop();
  if (lugs) {
    for (let i = 0; i < lugs; i++) {
      const a = (i / lugs) * TAU;
      b.push().translate(Math.cos(a) * (R + r * 0.25), Math.sin(a) * (R + r * 0.25), 0).rotZ(a + 0.3).box(r * 0.55, r * 0.7, width * 0.82).pop();
    }
  }
  b.color(rimCol[0], rimCol[1], rimCol[2]).surf(0.6, 0.2, 1, MAT.RUST);
  b.push().rotX(Math.PI / 2).cyl(R - r * 1.1, R - r * 1.1, width * 0.62, 14, true).pop();
  b.color(0.25, 0.25, 0.26).surf(0.5, 0.4, 1, MAT.RUST);
  b.push().rotX(Math.PI / 2).cyl(R * 0.18, R * 0.18, width * 0.78, 8, true).pop();
}
export function tractor(b, rnd) {
  const red = [0.36, 0.085, 0.045];
  b.seed(rnd());
  // body parts
  b.color(red[0], red[1], red[2]).surf(0.6, 0.18, 1, MAT.RUST);
  b.push().translate(0, 0, 0).extrude([[0.15, 0.68], [2.0, 0.68], [2.02, 1.28], [1.55, 1.48], [0.72, 1.5], [0.15, 1.22]].map((p) => [p[0], p[1]]), 0.6).pop();
  b.color(red[0] * 0.8, red[1] * 0.8, red[2] * 0.8);
  b.push().translate(-0.45, 0.88, 0).box(1.4, 0.5, 0.62).pop();
  b.color(0.07, 0.065, 0.06).surf(0.7, 0.2, 1, MAT.RUST);
  b.push().translate(2.04, 1.0, 0).box(0.06, 0.55, 0.5).pop();                    // grille
  b.push().translate(2.22, 0.8, 0).box(0.28, 0.32, 0.66).pop();                   // front weight
  b.color(0.30, 0.30, 0.30).surf(0.5, 0.3, 1, MAT.RUST);
  b.push().translate(0.9, 0.55, 0).box(0.14, 0.14, 1.0).pop();                    // front axle
  b.push().translate(-0.6, 0.78, 0).box(0.16, 0.16, 1.95).pop();                  // rear axle
  // fenders
  b.color(red[0], red[1], red[2]).surf(0.6, 0.18, 1, MAT.RUST);
  for (const z of [-1, 1]) {
    const pts = [];
    const R0 = 0.94, R1 = 0.88;
    for (let i = 0; i <= 12; i++) { const a = (-0.15 + (i / 12) * 3.4); pts.push([R0 * Math.cos(a), R0 * Math.sin(a)]); }
    for (let i = 12; i >= 0; i--) { const a = (-0.15 + (i / 12) * 3.4); pts.push([R1 * Math.cos(a), R1 * Math.sin(a)]); }
    b.push().translate(-0.6, 0.78, z * 0.93).extrude(pts, 0.5).pop();
  }
  // seat, steering
  b.color(0.05, 0.05, 0.05).surf(0.9, 0.05, 1, MAT.RUBBER);
  b.push().translate(-0.55, 1.45, 0).box(0.4, 0.09, 0.42).pop();
  b.push().translate(-0.74, 1.62, 0).rotZ(-0.2).box(0.07, 0.34, 0.4).pop();
  b.push().translate(0.05, 1.62, 0).rotZ(0.9).torus(0.17, 0.014, 12, 5).pop();
  b.push().translate(0.28, 1.45, 0).rotZ(-0.7).cyl(0.016, 0.016, 0.45, 5, true).pop();
  // ROPS frame + canopy
  b.color(0.22, 0.2, 0.18).surf(0.6, 0.3, 1, MAT.RUST);
  for (const [x, z, h] of [[-0.95, -0.52, 2.45], [-0.95, 0.52, 2.45], [0.28, -0.52, 2.45], [0.28, 0.52, 2.45]]) b.push().translate(x, h / 2 + 0.55, z).box(0.07, h - 1.1, 0.07, { grain: 'y' }).pop();
  b.color(red[0] * 0.9, red[1] * 0.9, red[2] * 0.9).surf(0.6, 0.18, 1, MAT.RUST);
  b.push().translate(-0.34, 2.43, 0).box(1.6, 0.07, 1.28).pop();
  // exhaust
  b.color(0.16, 0.10, 0.07).surf(0.7, 0.2, 1, MAT.RUST);
  b.push().translate(1.4, 1.95, 0.2).cyl(0.04, 0.045, 0.95, 8, true).pop();
  b.push().translate(1.4, 2.45, 0.2).rotZ(0.5).cyl(0.07, 0.05, 0.03, 8, true).pop();
  // lights
  b.color(0.7, 0.66, 0.5).surf(0.3, 0.5, 1, MAT.PLAIN);
  for (const z of [-1, 1]) b.push().translate(2.06, 1.2, z * 0.24).rotZ(Math.PI / 2).cyl(0.07, 0.07, 0.07, 10, true).pop();
  // wheels
  for (const z of [-1, 1]) {
    b.push().translate(-0.6, 0.78, z * 0.98); wheel(b, rnd, 0.78, 0.21, 0.42, 22, [0.33, 0.1, 0.05]); b.pop();
    b.push().translate(1.5, 0.46, z * 0.62); wheel(b, rnd, 0.46, 0.09, 0.2, 14, [0.33, 0.1, 0.05]); b.pop();
  }
}

// ---- hay wagon -------------------------------------------------------------------------------------------------------------------
function spokedWheel(b, rnd, R, w) {
  b.color(0.08, 0.075, 0.07).surf(0.6, 0.3, 1, MAT.RUST);
  b.push().rotX(Math.PI / 2).torus(R, 0.022, 16, 5).pop();
  b.color(0.30, 0.23, 0.15).surf(0.95, 0, 1, MAT.WOOD);
  for (let i = 0; i < 12; i++) b.push().rotZ((i / 12) * TAU).translate(R * 0.5, 0, 0).box(R * 0.95, 0.045, 0.04, { grain: 'x' }).pop();
  b.push().rotX(Math.PI / 2).cyl(0.07, 0.07, w, 8, true).pop();
}
export function wagon(b, rnd) {
  b.color(0.30, 0.235, 0.16).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  const L = 3.9, W = 1.7;
  for (let i = 0; i < 9; i++) { b.color(0.28 + rnd() * 0.08, 0.22 + rnd() * 0.05, 0.15); b.push().translate(0, 0.92, -W / 2 + 0.1 + i * 0.185).box(L, 0.04, 0.17, { grain: 'x' }).pop(); }
  for (const z of [-0.5, 0.5]) b.push().translate(0, 0.84, z).box(L + 0.2, 0.1, 0.1).pop();
  for (const z of [-1, 1]) for (let i = 0; i < 3; i++) { b.color(0.30, 0.23, 0.16); b.push().translate(0, 1.0 + i * 0.17, z * (W / 2 - 0.03)).box(L, 0.15, 0.03, { grain: 'x' }).pop(); }
  for (const x of [-L / 2 + 0.03, L / 2 - 0.03]) for (let i = 0; i < 3; i++) b.push().translate(x, 1.0 + i * 0.17, 0).box(0.03, 0.15, W - 0.04, { grain: 'z' }).pop();
  for (const x of [-L / 2 + 0.05, -L / 6, L / 6, L / 2 - 0.05]) for (const z of [-1, 1]) b.push().translate(x, 1.18, z * (W / 2 - 0.02)).box(0.07, 0.58, 0.05, { grain: 'y' }).pop();
  b.color(0.07, 0.065, 0.06).surf(0.6, 0.3, 1, MAT.RUST);
  b.push().translate(1.1, 0.6, 0).box(0.1, 0.1, 1.5).pop();
  b.push().translate(-1.1, 0.62, 0).box(0.1, 0.1, 1.9).pop();
  b.push().translate(2.9, 0.55, 0).rotZ(0.06).box(2.0, 0.06, 0.06).pop();
  for (const z of [-1, 1]) {
    b.push().translate(-1.1, 0.62, z * (W / 2 + 0.06)); spokedWheel(b, rnd, 0.62, 0.1); b.pop();
    b.push().translate(1.1, 0.5, z * (W / 2 - 0.1)); spokedWheel(b, rnd, 0.5, 0.1); b.pop();
  }
}

export function trough(b, rnd) {
  b.color(0.33, 0.26, 0.18).surf(0.95, 0, 1, MAT.WOOD).seed(rnd());
  const L = 2.4, W = 0.62, H = 0.5;
  for (const z of [-1, 1]) for (let i = 0; i < 3; i++) { b.color(0.30 + rnd() * 0.06, 0.24 + rnd() * 0.05, 0.17); b.push().translate(0, 0.18 + i * 0.12, z * (W / 2 - 0.02)).box(L, 0.115, 0.04, { grain: 'x' }).pop(); }
  for (const x of [-1, 1]) b.push().translate(x * (L / 2 - 0.02), 0.3, 0).box(0.04, 0.5, W, { grain: 'z' }).pop();
  b.push().translate(0, 0.06, 0).box(L - 0.04, 0.04, W - 0.04).pop();
  for (const x of [-0.9, 0, 0.9]) for (const z of [-1, 1]) b.push().translate(x, 0.28, z * (W / 2 + 0.01)).box(0.08, 0.56, 0.05, { grain: 'y' }).pop();
  for (const x of [-1, 1]) b.push().translate(x * 1.0, 0.09, 0).box(0.1, 0.18, W + 0.1).pop();
  // water
  b.color(0.035, 0.05, 0.045).surf(0.08, 0.9, 1, MAT.PLAIN);
  b.push().translate(0, 0.42, 0).box(L - 0.1, 0.01, W - 0.1, { skip: ['-y'] }).pop();
}
