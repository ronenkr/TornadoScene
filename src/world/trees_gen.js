// Procedural tree generator for the trees module.
//   skeleton  : seeded recursive branching with tropisms, crown envelope, pipe-model radii (da Vinci rule)
//   pads      : leaf pad centres at the twig tips (+ along the outer twigs); pads drive the leaf cards
//   geometry  : tapered-tube bark meshes (root flare, branch collars) and leaf-card meshes (LOD0 / LOD1)
// All output is plain typed arrays so that the module can build three.js geometries from them.
import { cellIndex, cellUV, CELL_SPRIG_A, CELL_SPRIG_B, CELL_CLUMP, CELL_SINGLE } from './trees_tex.js';

const PI = Math.PI, TAU = Math.PI * 2;
const GOLDEN = 2.399963229728653;

// ----------------------------------------------------------------------------------------------------
// tiny helpers (arrays, allocation is fine at init time)
// ----------------------------------------------------------------------------------------------------
export function makeRng(seed) {
  let a = seed >>> 0;
  const r = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  r.range = (lo, hi) => lo + (hi - lo) * r();
  r.int = (n) => Math.floor(r() * n);
  r.unit = () => { const z = 2 * r() - 1, an = TAU * r(), s = Math.sqrt(Math.max(0, 1 - z * z)); return [s * Math.cos(an), z, s * Math.sin(an)]; };
  r.gauss = () => (r() + r() + r() + r() - 2) * 1.7;
  return r;
}
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const sub3 = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const mul3 = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len3 = (a) => Math.hypot(a[0], a[1], a[2]);
const norm3 = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const lerp3 = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function rotAxis(v, k, ang) {
  const c = Math.cos(ang), s = Math.sin(ang), d = dot3(k, v) * (1 - c), cr = cross3(k, v);
  return [v[0] * c + cr[0] * s + k[0] * d, v[1] * c + cr[1] * s + k[1] * d, v[2] * c + cr[2] * s + k[2] * d];
}
function perpFrame(d) {
  const ref = Math.abs(d[1]) < 0.92 ? [0, 1, 0] : [1, 0, 0];
  const u = norm3(cross3(d, ref)), w = cross3(d, u);
  return [u, w];
}

// ----------------------------------------------------------------------------------------------------
// variants (species recipes). Lengths in metres; fractions are relative to H.
// ----------------------------------------------------------------------------------------------------
const BASE = {
  gen: 'broad', H: 14, R: 8, crown: { cy: 0.58, ry: 0.40, zr: 1.0 },
  trunkFrac: 0.26, trunkR: 0.5, flare: 0.8, nLimbs: [4, 5], limbPolar: [0.6, 1.0], limbReach: 1.3, limbSeg: 0.7, limbWobble: 0.07, limbUp: 0.02, limbUpTip: 0.10,
  kinkEvery: 1.9, kinkAng: 0.5,
  sub1: { first: 1.6, step: [1.0, 1.9], len: 5.0, ang: [0.7, 1.2], up: 0.35, wobble: 0.12, seg: 0.45, kink: 1.2 },
  sub2: { first: 0.5, step: [0.5, 0.9], len: [0.6, 1.7], ang: [0.7, 1.15], up: 0.3, wobble: 0.15, seg: 0.28 },
  lobeN: 0, lobeAmp: 0.0, limbPolarList: null,
  pad: { r: [0.75, 1.15], flat: 0.72, cards: 46, card: [0.42, 0.6], bend: 0.62, interior: 0.0, midPads: 0.5, l3: 1.0, l2along: 0, l2tip: 1.15 },
  lod1: { cards: 3, size: 2.2, stride: 1 },
  barkTint: [0.045, 0.037, 0.03], barkLight: [0.115, 0.098, 0.08], moss: 0.5, barkRough: 1.0,
  wind: { freq: 0.31, bend: 5e-5, flutter: 0.5, flex: 0.035 },
  leafTint: [1, 1, 1], under: [0.16, 0.2, 0.08], autumn: 0.004,
  tipVisible: [0.02, 0.03, 0.011, 0.0045], mult: [1, 1, 1, 46], pipeN: 2.35,
};
function V(o) {
  const v = JSON.parse(JSON.stringify(BASE));
  for (const k of Object.keys(o)) { if (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) && v[k] && typeof v[k] === 'object') Object.assign(v[k], o[k]); else v[k] = o[k]; }
  return v;
}

export const VARIANTS = [
  // 0: the hero oak (open-grown, mature)
  V({ id: 'oakHero', species: 'oak', seed: 90433, H: 15.5, R: 11.8, crown: { cy: 0.58, ry: 0.42, zr: 0.92 }, trunkFrac: 0.21, trunkR: 0.62, flare: 1.1, nLimbs: [6, 6],
      limbPolarList: [1.3, 1.1, 1.35, 1.0, 1.25, 1.4], limbReach: 1.25, limbUp: -0.01, limbUpTip: 0.08, kinkAng: 0.5, kinkEvery: 2.2, lobeN: 7, lobeAmp: 0.16,
      sub1: { first: 2.2, step: [1.2, 2.2], len: 6.5, up: 0.5, ang: [0.6, 1.05] }, sub2: { step: [0.6, 1.0] },
      pad: { cards: 54, r: [1.0, 1.55], card: [0.46, 0.64], flat: 0.62, l3: 0.2, l2along: 2, l2tip: 1.2 }, lod1: { cards: 3, size: 2.2 } }),
  V({ id: 'oakA', species: 'oak', seed: 3301, H: 14, R: 8.6, trunkFrac: 0.27, trunkR: 0.46, pad: { cards: 40, r: [0.7, 1.1] } }),
  V({ id: 'oakB', species: 'oak', seed: 5522, H: 17.5, R: 6.2, crown: { cy: 0.62, ry: 0.36, zr: 1.0 }, trunkFrac: 0.40, trunkR: 0.44, nLimbs: [4, 5], limbPolar: [0.45, 0.85], pad: { cards: 38, r: [0.7, 1.05] } }),
  V({ id: 'oakC', species: 'oak', seed: 7783, H: 12.5, R: 7.8, trunkFrac: 0.24, trunkR: 0.42, kinkAng: 0.65, pad: { cards: 36 } }),
  V({ id: 'ashA', species: 'ash', seed: 4411, H: 19, R: 5.6, crown: { cy: 0.6, ry: 0.4, zr: 1.0 }, trunkFrac: 0.38, trunkR: 0.38, flare: 0.5, nLimbs: [4, 6], limbPolar: [0.4, 0.8], limbUp: 0.05, limbUpTip: 0.2, kinkAng: 0.3, kinkEvery: 2.6,
      pad: { cards: 34, r: [0.65, 0.95], card: [0.5, 0.7], flat: 0.8 }, barkTint: [0.1, 0.095, 0.08], barkLight: [0.2, 0.19, 0.16], leafTint: [1.1, 1.14, 0.9], under: [0.2, 0.25, 0.1], wind: { freq: 0.38, bend: 6e-5, flutter: 0.6 } }),
  V({ id: 'ashB', species: 'ash', seed: 4412, H: 16, R: 5.0, crown: { cy: 0.6, ry: 0.42, zr: 1.0 }, trunkFrac: 0.34, trunkR: 0.34, flare: 0.5, nLimbs: [3, 5], limbPolar: [0.35, 0.75], limbUp: 0.05, limbUpTip: 0.2, kinkAng: 0.3,
      pad: { cards: 32, r: [0.6, 0.9], card: [0.5, 0.7] }, barkTint: [0.1, 0.095, 0.08], barkLight: [0.2, 0.19, 0.16], leafTint: [1.1, 1.14, 0.9], under: [0.2, 0.25, 0.1], wind: { freq: 0.4, bend: 6e-5, flutter: 0.6 } }),
  V({ id: 'beechA', species: 'beech', seed: 6601, H: 20, R: 8.0, crown: { cy: 0.56, ry: 0.42, zr: 1.0 }, trunkFrac: 0.2, trunkR: 0.5, flare: 1.0, nLimbs: [6, 8], limbPolar: [0.5, 1.15], limbUp: 0.03, limbUpTip: 0.12, kinkAng: 0.2, kinkEvery: 3.2,
      pad: { cards: 40, r: [0.8, 1.2], card: [0.5, 0.68], flat: 0.65 }, barkTint: [0.165, 0.16, 0.15], barkLight: [0.28, 0.27, 0.25], moss: 0.3, leafTint: [0.8, 0.95, 0.75], under: [0.12, 0.17, 0.07], wind: { freq: 0.33, bend: 5e-5, flutter: 0.4 } }),
  V({ id: 'beechB', species: 'beech', seed: 6602, H: 22, R: 6.4, crown: { cy: 0.6, ry: 0.4, zr: 1.0 }, trunkFrac: 0.3, trunkR: 0.46, flare: 0.9, nLimbs: [5, 7], limbPolar: [0.4, 0.95], kinkAng: 0.2, kinkEvery: 3.2,
      pad: { cards: 38, r: [0.75, 1.1], card: [0.5, 0.68] }, barkTint: [0.165, 0.16, 0.15], barkLight: [0.28, 0.27, 0.25], moss: 0.3, leafTint: [0.8, 0.95, 0.75], under: [0.12, 0.17, 0.07], wind: { freq: 0.33, bend: 5e-5, flutter: 0.4 } }),
  V({ id: 'poplarA', gen: 'poplar', species: 'poplar', seed: 2201, H: 26, R: 2.35, trunkR: 0.34, flare: 0.5, crown: { cy: 0.52, ry: 0.5, zr: 1.0 },
      pad: { cards: 9, r: [0.34, 0.5], card: [0.28, 0.4], flat: 1.0, bend: 0.7 }, lod1: { cards: 1, size: 1.0, stride: 2 }, barkTint: [0.1, 0.09, 0.075], barkLight: [0.2, 0.19, 0.16], moss: 0.1,
      wind: { freq: 0.55, bend: 1.4e-4, flutter: 1.0, flex: 0.02 }, leafTint: [1.05, 1.12, 0.85], under: [0.26, 0.3, 0.16] }),
  V({ id: 'poplarB', gen: 'poplar', species: 'poplar', seed: 2202, H: 22, R: 2.0, trunkR: 0.3, flare: 0.5, crown: { cy: 0.52, ry: 0.5, zr: 1.0 },
      pad: { cards: 9, r: [0.32, 0.46], card: [0.28, 0.4], flat: 1.0, bend: 0.7 }, lod1: { cards: 1, size: 1.0, stride: 2 }, barkTint: [0.1, 0.09, 0.075], barkLight: [0.2, 0.19, 0.16], moss: 0.1,
      wind: { freq: 0.6, bend: 1.4e-4, flutter: 1.0, flex: 0.02 }, leafTint: [1.05, 1.12, 0.85], under: [0.26, 0.3, 0.16] }),
  V({ id: 'appleA', species: 'apple', seed: 8801, H: 5.2, R: 3.4, crown: { cy: 0.62, ry: 0.42, zr: 1.0 }, trunkFrac: 0.26, trunkR: 0.2, flare: 0.5, nLimbs: [5, 6], limbPolar: [0.6, 1.0], limbSeg: 0.3, limbWobble: 0.12, kinkEvery: 0.9, kinkAng: 0.7,
      sub1: { first: 0.5, step: [0.5, 0.9], len: 2.0, seg: 0.25, kink: 0.6 }, sub2: { first: 0.3, step: [0.3, 0.55], len: [0.4, 0.9], seg: 0.16 },
      pad: { cards: 30, r: [0.4, 0.6], card: [0.32, 0.44], flat: 0.75 }, lod1: { cards: 3, size: 1.3 }, barkTint: [0.08, 0.07, 0.06], barkLight: [0.18, 0.16, 0.14], moss: 0.7, tipVisible: [0.02, 0.012, 0.006, 0.003],
      mult: [1, 1, 1, 14], wind: { freq: 0.75, bend: 1.5e-4, flutter: 0.55, flex: 0.05 }, under: [0.2, 0.24, 0.12] }),
  V({ id: 'appleB', species: 'apple', seed: 8802, H: 4.6, R: 3.0, crown: { cy: 0.62, ry: 0.44, zr: 1.0 }, trunkFrac: 0.28, trunkR: 0.18, flare: 0.5, nLimbs: [4, 6], limbPolar: [0.55, 1.1], limbSeg: 0.3, limbWobble: 0.14, kinkEvery: 0.8, kinkAng: 0.8,
      sub1: { first: 0.45, step: [0.5, 0.9], len: 1.8, seg: 0.25, kink: 0.6 }, sub2: { first: 0.3, step: [0.3, 0.55], len: [0.4, 0.8], seg: 0.16 },
      pad: { cards: 28, r: [0.38, 0.55], card: [0.32, 0.44], flat: 0.75 }, lod1: { cards: 3, size: 1.2 }, barkTint: [0.08, 0.07, 0.06], barkLight: [0.18, 0.16, 0.14], moss: 0.7, tipVisible: [0.02, 0.012, 0.006, 0.003],
      mult: [1, 1, 1, 14], wind: { freq: 0.8, bend: 1.5e-4, flutter: 0.55, flex: 0.05 }, under: [0.2, 0.24, 0.12] }),
  V({ id: 'shrubA', gen: 'shrub', species: 'shrub', seed: 9101, H: 2.2, R: 1.7, crown: { cy: 0.5, ry: 0.5, zr: 1.0 }, trunkR: 0.03, flare: 0.0,
      pad: { cards: 14, r: [0.28, 0.42], card: [0.2, 0.3], flat: 0.8, bend: 0.7 }, lod1: { cards: 2, size: 0.8 }, barkTint: [0.1, 0.07, 0.05], barkLight: [0.2, 0.14, 0.1], moss: 0.0, tipVisible: [0.02, 0.012, 0.006, 0.003],
      wind: { freq: 1.0, bend: 3e-4, flutter: 0.6, flex: 0.06 }, under: [0.2, 0.24, 0.12], mult: [1, 1, 1, 6] }),
  V({ id: 'shrubB', gen: 'shrub', species: 'shrub', seed: 9102, H: 1.7, R: 1.9, crown: { cy: 0.5, ry: 0.5, zr: 1.0 }, trunkR: 0.025, flare: 0.0,
      pad: { cards: 14, r: [0.28, 0.42], card: [0.2, 0.3], flat: 0.8, bend: 0.7 }, lod1: { cards: 2, size: 0.8 }, barkTint: [0.1, 0.07, 0.05], barkLight: [0.2, 0.14, 0.1], moss: 0.0, tipVisible: [0.02, 0.012, 0.006, 0.003],
      wind: { freq: 1.1, bend: 3e-4, flutter: 0.6, flex: 0.06 }, under: [0.2, 0.24, 0.12], mult: [1, 1, 1, 6] }),
];

// ----------------------------------------------------------------------------------------------------
// skeleton helpers
// ----------------------------------------------------------------------------------------------------
function newSkel(v) {
  const H = v.H;
  const rng = makeRng(v.seed ^ 0x3c6ef372);
  const lobes = [];
  for (let i = 0; i < (v.lobeN || 0); i++) { const u = rng.unit(); u[1] = Math.abs(u[1]) * 0.6 + (rng() - 0.5) * 0.3; lobes.push({ d: norm3(u), a: (rng() - 0.35) * 2 * v.lobeAmp, k: rng.range(2.5, 6) }); }
  return { v, H, crown: { c: [0, H * v.crown.cy, 0], r: [v.R, H * v.crown.ry, v.R * v.crown.zr], lobes }, branches: [], pads: [] };
}
function rho(cr, p) {
  const x = (p[0] - cr.c[0]) / cr.r[0], y = (p[1] - cr.c[1]) / cr.r[1], z = (p[2] - cr.c[2]) / cr.r[2];
  let r = Math.sqrt(x * x + y * y + z * z);
  if (cr.lobes && r > 0.05) {
    // lobes push the boundary out (amp>0) or pull it in (amp<0) in some directions -> irregular, bumpy crown outline
    const ix = x / r, iy = y / r, iz = z / r;
    let m = 0;
    for (const L of cr.lobes) { const d = ix * L.d[0] + iy * L.d[1] + iz * L.d[2]; if (d > 0) m += L.a * Math.pow(d, L.k); }
    r /= (1 + m);
  }
  return r;
}
function rayExit(cr, p, d) {
  // distance along d until the ray leaves the (lobed) envelope; if it starts outside, wait until it enters
  const step = 0.3;
  let t = 0, inside = rho(cr, p) <= 1;
  for (let i = 0; i < 200; i++) {
    t += step;
    const q = [p[0] + d[0] * t, p[1] + d[1] * t, p[2] + d[2] * t];
    const r = rho(cr, q);
    if (!inside) { if (r <= 1) inside = true; else if (t > 4) return 1.2; }
    else if (r > 1) return Math.max(0, t - step * 0.5);
  }
  return t;
}
function addBranch(skel, level, pts, parent, at) {
  skel.branches.push({ level, pts, parent, at, r: null, kids: [] });
  return skel.branches.length - 1;
}
function pointAt(pts, f) {
  const n = pts.length, i = Math.min(n - 2, Math.max(0, Math.floor(f))), t = clamp(f - i, 0, 1);
  return lerp3(pts[i], pts[i + 1], t);
}
function tangentAt(pts, f) {
  const n = pts.length, i = Math.min(n - 2, Math.max(0, Math.floor(f)));
  const a = pts[Math.max(0, i - 0)], b = pts[Math.min(n - 1, i + 1)];
  return norm3(sub3(b, a));
}
function arcLen(pts) { let s = 0; for (let i = 1; i < pts.length; i++) s += len3(sub3(pts[i], pts[i - 1])); return s; }
function indexAtArc(pts, s) {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = len3(sub3(pts[i], pts[i - 1]));
    if (acc + l >= s) return (i - 1) + (s - acc) / Math.max(l, 1e-6);
    acc += l;
  }
  return pts.length - 1;
}

/** grow a polyline: noisy direction with tropisms and optional kinks; stops at the crown envelope */
function growPath(rng, skel, p0, d0, len, o) {
  const pts = [p0.slice()];
  let p = p0.slice(), d = norm3(d0);
  const seg = o.seg, n = Math.max(2, Math.round(len / seg));
  let rhoPrev = 0;
  let acc = 0, kinkAt = o.kinkEvery ? o.kinkEvery * rng.range(0.6, 1.4) : 1e9;
  for (let i = 0; i < n; i++) {
    const u = (i + 1) / n;
    const rv = rng.unit();
    d = norm3([d[0] + rv[0] * o.wobble, d[1] + rv[1] * o.wobble + (o.up || 0) + (o.upTip || 0) * u * u, d[2] + rv[2] * o.wobble]);
    if (o.toward) d = norm3([d[0] + o.toward[0] * o.towardW, d[1] + o.toward[1] * o.towardW, d[2] + o.toward[2] * o.towardW]);
    acc += seg;
    if (acc >= kinkAt) {
      acc = 0; kinkAt = o.kinkEvery * rng.range(0.6, 1.4);
      const fr = perpFrame(d), a = rng() * TAU;
      const ax = add3(mul3(fr[0], Math.cos(a)), mul3(fr[1], Math.sin(a)));
      d = rotAxis(d, ax, o.kinkAng * rng.range(0.55, 1.1));
      if (o.kinkUp) d = norm3([d[0], d[1] + o.kinkUp, d[2]]);
    }
    if (o.minY !== undefined && d[1] < o.minY) { d[1] = o.minY; d = norm3(d); }
    p = add3(p, mul3(d, seg));
    if (o.env) { const rh = rho(skel.crown, p); if (rh > (o.envMax || 1.0) && i > 0 && rh > rhoPrev) break; rhoPrev = rh; }
    pts.push(p.slice());
  }
  return pts;
}

/** child direction: rotate the parent tangent by `ang` about a random axis perpendicular to it */
function childDir(rng, tang, ang, az, up, minY) {
  const fr = perpFrame(tang);
  const ax = add3(mul3(fr[0], Math.cos(az)), mul3(fr[1], Math.sin(az)));
  let d = rotAxis(tang, ax, ang);
  d = norm3([d[0], d[1] + up, d[2]]);
  if (d[1] < minY) { d[1] = minY; d = norm3(d); }
  return d;
}

// ----------------------------------------------------------------------------------------------------
// broadleaf recipe (oak, ash, beech, apple)
// ----------------------------------------------------------------------------------------------------
function genBroad(rng, v) {
  const sk = newSkel(v);
  const H = v.H, trunkH = H * v.trunkFrac;
  const lean = [rng.range(-1, 1) * 0.06, 1, rng.range(-1, 1) * 0.06];
  const tpts = growPath(rng, sk, [0, -0.4, 0], lean, trunkH + 0.4, { seg: 0.5, wobble: 0.03, up: 0 });
  const trunk = addBranch(sk, 0, tpts, -1, 0);
  const nL = v.nLimbs[0] + rng.int(v.nLimbs[1] - v.nLimbs[0] + 1);
  const az0 = rng() * TAU;
  const limbs = [];
  for (let i = 0; i < nL; i++) {
    const f = (tpts.length - 1) * rng.range(0.78, 1.0);
    const origin = pointAt(tpts, f);
    const az = az0 + i * TAU / nL + rng.range(-0.4, 0.4);
    const polar = v.limbPolarList ? v.limbPolarList[i % v.limbPolarList.length] + rng.range(-0.08, 0.08) : rng.range(v.limbPolar[0], v.limbPolar[1]);
    const dir = [Math.sin(polar) * Math.cos(az), Math.cos(polar), Math.sin(polar) * Math.sin(az)];
    const len = Math.max(1.5, rayExit(sk.crown, origin, dir) * v.limbReach);
    const pts = growPath(rng, sk, origin, dir, len, { seg: v.limbSeg, wobble: v.limbWobble, up: v.limbUp, upTip: v.limbUpTip, kinkEvery: v.kinkEvery, kinkAng: v.kinkAng, kinkUp: 0.25, env: true, envMax: 0.97 });
    if (pts.length < 3) continue;
    limbs.push(addBranch(sk, 1, pts, trunk, f));
  }
  let node = 0;
  const s1 = v.sub1, s2 = v.sub2;
  const l2 = [];
  for (const li of limbs) {
    const L = sk.branches[li].pts, total = arcLen(L);
    let s = s1.first * rng.range(0.8, 1.2);
    while (s < total - 0.3) {
      const f = indexAtArc(L, s), origin = pointAt(L, f), tang = tangentAt(L, f);
      const u = s / total;
      const nk = rng() < 0.55 ? 2 : 1;
      for (let k = 0; k < nk; k++) {
        node++;
        const az = node * GOLDEN + k * PI + rng.range(-0.5, 0.5);
        const dir = childDir(rng, tang, rng.range(s1.ang[0], s1.ang[1]), az, s1.up, -0.3);
        const ex = rayExit(sk.crown, origin, dir);
        const len = Math.min(ex * 0.95, s1.len * (1.1 - 0.55 * u) * rng.range(0.7, 1.25));
        if (len < 0.7) continue;
        const pts = growPath(rng, sk, origin, dir, len, { seg: s1.seg, wobble: s1.wobble, up: 0.03, upTip: 0.05, kinkEvery: s1.kink, kinkAng: 0.35, kinkUp: 0.2, env: true, envMax: 1.0, minY: -0.3 });
        if (pts.length < 2) continue;
        l2.push(addBranch(sk, 2, pts, li, f));
      }
      s += rng.range(s1.step[0], s1.step[1]) * (1.15 - 0.45 * u);
    }
  }
  const l3 = [];
  for (const bi of l2) {
    const L = sk.branches[bi].pts, total = arcLen(L);
    let s = s2.first * rng.range(0.8, 1.2);
    while (s < total - 0.15) {
      const f = indexAtArc(L, s), origin = pointAt(L, f), tang = tangentAt(L, f);
      const u = s / total;
      for (let k = 0; k < 2; k++) {
        if (k === 1 && rng() < 0.3) continue;
        node++;
        const az = node * GOLDEN + k * PI + rng.range(-0.5, 0.5);
        const dir = childDir(rng, tang, rng.range(s2.ang[0], s2.ang[1]), az, s2.up, -0.2);
        const ex = rayExit(sk.crown, origin, dir);
        const len = Math.min(ex * 0.95, rng.range(s2.len[0], s2.len[1]) * (1.15 - 0.45 * u));
        if (len < 0.3) continue;
        const pts = growPath(rng, sk, origin, dir, len, { seg: s2.seg, wobble: s2.wobble, up: 0.03, env: true, envMax: 1.02, minY: -0.2 });
        if (pts.length < 2) continue;
        l3.push(addBranch(sk, 3, pts, bi, f));
      }
      s += rng.range(s2.step[0], s2.step[1]) * (1.1 - 0.3 * u);
    }
  }
  // pads: at level-3 tips, level-2 tips, level-1 tips and along the outer half of level-3 twigs
  const P = v.pad;
  const mkPad = (p, dir, rScale, level) => {
    const r = rng.range(P.r[0], P.r[1]) * rScale;
    const ρ = rho(sk.crown, p);
    sk.pads.push({ c: [p[0] + dir[0] * r * 0.25, p[1] + dir[1] * r * 0.25, p[2] + dir[2] * r * 0.25], r, dir, level, rho: ρ });
  };
  for (const bi of l3) {
    const b = sk.branches[bi], n = b.pts.length;
    if (rng() < P.l3) mkPad(b.pts[n - 1], tangentAt(b.pts, n - 2), 1.0, 3);
    if (P.l3 >= 0.99 && n > 3 && rng() < P.midPads) mkPad(pointAt(b.pts, (n - 1) * 0.6), norm3(add3(tangentAt(b.pts, (n - 1) * 0.6), rng.unit())), 0.8, 3);
  }
  for (const bi of l2) {
    const b = sk.branches[bi], n = b.pts.length;
    mkPad(b.pts[n - 1], tangentAt(b.pts, n - 2), P.l2tip, 2);
    for (let k = 0; k < P.l2along; k++) {
      const f = (n - 1) * (0.5 + 0.28 * k) ;
      if (f < 1) continue;
      mkPad(pointAt(b.pts, f), norm3(add3(tangentAt(b.pts, f), mul3(rng.unit(), 0.8))), 0.9, 2);
    }
  }
  for (const li of limbs) { const b = sk.branches[li], n = b.pts.length; mkPad(b.pts[n - 1], tangentAt(b.pts, n - 2), 1.25, 1); }
  return sk;
}

// ----------------------------------------------------------------------------------------------------
// Lombardy poplar: straight leader, many short ascending branches (spindle profile)
// ----------------------------------------------------------------------------------------------------
function genPoplar(rng, v) {
  const sk = newSkel(v);
  const H = v.H;
  const lean = [rng.range(-1, 1) * 0.02, 1, rng.range(-1, 1) * 0.02];
  const tpts = growPath(rng, sk, [0, -0.4, 0], lean, H + 0.4, { seg: 0.9, wobble: 0.012, up: 0.0 });
  const trunk = addBranch(sk, 0, tpts, -1, 0);
  let az = rng() * TAU, h = 1.7;
  const l1 = [], l2 = [];
  while (h < H * 0.985) {
    const hN = h / H;
    az += GOLDEN + rng.range(-0.25, 0.25);
    const spind = Math.pow(Math.sin(PI * clamp((hN - 0.02) / 0.98, 0, 1) ** 0.72), 0.85);
    const reach = v.R * (0.18 + 0.82 * spind) * rng.range(0.85, 1.1);
    const polar = (62 - 38 * Math.pow(hN, 0.7)) * PI / 180;
    const dir = [Math.sin(polar) * Math.cos(az), Math.cos(polar), Math.sin(polar) * Math.sin(az)];
    const f = indexAtArc(tpts, h + 0.4);
    const origin = pointAt(tpts, f);
    const pts = growPath(rng, sk, origin, dir, reach * 2.1 + 0.4, { seg: 0.32, wobble: 0.05, up: 0.085, upTip: 0.12, env: true, envMax: 1.0 });
    if (pts.length >= 2) {
      const bi = addBranch(sk, 1, pts, trunk, f);
      l1.push(bi);
      // twigs along the branch
      const total = arcLen(pts);
      let s = 0.3;
      let tk = 0;
      while (s < total - 0.15) {
        const ff = indexAtArc(pts, s), o2 = pointAt(pts, ff), tg = tangentAt(pts, ff);
        const d2 = childDir(rng, tg, rng.range(0.5, 0.85), (tk++) * GOLDEN + rng.range(-0.4, 0.4), 0.55, -0.1);
        const len = rng.range(0.35, 0.95) * (1.1 - 0.5 * s / total);
        const p2 = growPath(rng, sk, o2, d2, len, { seg: 0.2, wobble: 0.07, up: 0.06, env: true, envMax: 1.05 });
        if (p2.length >= 2) l2.push(addBranch(sk, 2, p2, bi, ff));
        s += rng.range(0.28, 0.5);
      }
    }
    h += rng.range(0.3, 0.46) * (1.0 + 0.4 * (1 - hN));
  }
  const P = v.pad;
  for (const bi of l2) {
    const b = sk.branches[bi], n = b.pts.length;
    const r = rng.range(P.r[0], P.r[1]);
    sk.pads.push({ c: b.pts[n - 1].slice(), r, dir: tangentAt(b.pts, n - 2), level: 2, rho: rho(sk.crown, b.pts[n - 1]) });
    if (rng() < 0.5) {
      const pp = pointAt(b.pts, (n - 1) * 0.55);
      sk.pads.push({ c: pp, r: r * 0.8, dir: tangentAt(b.pts, 0), level: 2, rho: rho(sk.crown, pp) });
    }
  }
  for (const bi of l1) {
    const b = sk.branches[bi], n = b.pts.length;
    sk.pads.push({ c: b.pts[n - 1].slice(), r: rng.range(P.r[0], P.r[1]) * 1.2, dir: tangentAt(b.pts, n - 2), level: 1, rho: rho(sk.crown, b.pts[n - 1]) });
  }
  // the leader's tip
  sk.pads.push({ c: [tpts[tpts.length - 1][0], tpts[tpts.length - 1][1] - 0.4, tpts[tpts.length - 1][2]], r: 0.7, dir: [0, 1, 0], level: 1, rho: 0.5 });
  return sk;
}

// ----------------------------------------------------------------------------------------------------
// shrub / hedge bush: many arching canes from the ground
// ----------------------------------------------------------------------------------------------------
function genShrub(rng, v) {
  const sk = newSkel(v);
  const H = v.H;
  const nC = 11 + rng.int(7);
  const canes = [];
  for (let i = 0; i < nC; i++) {
    const az = i * GOLDEN + rng.range(-0.3, 0.3);
    const polar = rng.range(0.15, 0.95);
    const dir = [Math.sin(polar) * Math.cos(az), Math.cos(polar), Math.sin(polar) * Math.sin(az)];
    const o = [rng.range(-0.15, 0.15), -0.05, rng.range(-0.15, 0.15)];
    const len = rng.range(0.8, 1.0) * H * 1.25;
    const pts = growPath(rng, sk, o, dir, len, { seg: 0.22, wobble: 0.09, up: -0.01, upTip: -0.03, env: true, envMax: 1.0 });
    if (pts.length >= 3) canes.push(addBranch(sk, 1, pts, -1, 0));
  }
  const l2 = [];
  for (const ci of canes) {
    const L = sk.branches[ci].pts, total = arcLen(L);
    let s = 0.3;
    let k = 0;
    while (s < total - 0.1) {
      const f = indexAtArc(L, s), o2 = pointAt(L, f), tg = tangentAt(L, f);
      const d2 = childDir(rng, tg, rng.range(0.6, 1.1), (k++) * GOLDEN, 0.25, -0.2);
      const len = rng.range(0.3, 0.8) * (1.15 - 0.4 * s / total);
      const p2 = growPath(rng, sk, o2, d2, len, { seg: 0.16, wobble: 0.1, up: 0.0, env: true, envMax: 1.05 });
      if (p2.length >= 2) l2.push(addBranch(sk, 2, p2, ci, f));
      s += rng.range(0.25, 0.45);
    }
  }
  const P = v.pad;
  for (const bi of l2) {
    const b = sk.branches[bi], n = b.pts.length;
    sk.pads.push({ c: b.pts[n - 1].slice(), r: rng.range(P.r[0], P.r[1]), dir: tangentAt(b.pts, n - 2), level: 2, rho: rho(sk.crown, b.pts[n - 1]) });
  }
  for (const ci of canes) { const b = sk.branches[ci], n = b.pts.length; sk.pads.push({ c: b.pts[n - 1].slice(), r: rng.range(P.r[0], P.r[1]) * 1.2, dir: tangentAt(b.pts, n - 2), level: 1, rho: rho(sk.crown, b.pts[n - 1]) }); }
  return sk;
}

// ----------------------------------------------------------------------------------------------------
// pipe-model radii. Each visible terminal stands for `mult[level]` hidden twigs; the drawn tip tapers to tipVisible.
// ----------------------------------------------------------------------------------------------------
function computeRadii(sk) {
  const v = sk.v, B = sk.branches, n = v.pipeN;
  B.forEach((b, i) => { b.kids = []; });
  B.forEach((b, i) => { if (b.parent >= 0) B[b.parent].kids.push(i); });
  const tipAcc = [0.012, 0.014, 0.009, 0.0065];
  for (let bi = B.length - 1; bi >= 0; bi--) {
    const b = B[bi], m = b.pts.length;
    const add = new Float64Array(m);
    for (const ci of b.kids) add[Math.min(m - 1, Math.floor(B[ci].at))] += Math.pow(B[ci].rBase, n);
    const lvl = Math.min(b.level, 3);
    const rn = new Float64Array(m);
    rn[m - 1] = v.mult[lvl] * Math.pow(tipAcc[lvl], n) + add[m - 1];
    for (let i = m - 2; i >= 0; i--) {
      const ds = len3(sub3(b.pts[i], b.pts[i + 1]));
      rn[i] = rn[i + 1] * Math.pow(1 + 0.05 * ds, n) + add[i];
    }
    b.r = Array.from(rn, (x) => Math.pow(x, 1 / n));
    b.rBase = b.r[0];
  }
  // global scale so the trunk base matches
  const k = v.trunkR / B[0].r[0];
  for (const b of B) {
    for (let i = 0; i < b.r.length; i++) b.r[i] *= k;
    b.rBase = b.r[0];
    // visible taper towards the tip
    const lvl = Math.min(b.level, 3), tv = v.tipVisible[lvl];
    const m = b.pts.length;
    let acc = 0; const arc = [0];
    for (let i = 1; i < m; i++) { acc += len3(sub3(b.pts[i], b.pts[i - 1])); arc.push(acc); }
    if (b.level > 0 || v.gen === 'poplar') {
      for (let i = 0; i < m; i++) {
        const u = acc > 0 ? arc[i] / acc : 1;
        const w = sstep(0.35, 1.0, u);
        b.r[i] = Math.max(tv * 0.6, b.r[i] * (1 - w) + Math.min(b.r[i], tv) * w);
      }
    }
  }
}

export function buildSkeleton(variant) {
  const rng = makeRng(variant.seed);
  let sk;
  if (variant.gen === 'poplar') sk = genPoplar(rng, variant);
  else if (variant.gen === 'shrub') sk = genShrub(rng, variant);
  else sk = genBroad(rng, variant);
  computeRadii(sk);
  sk.rng = rng;
  return sk;
}

// ----------------------------------------------------------------------------------------------------
// Bark geometry: tapered tubes along Catmull-Rom resampled branch polylines
// ----------------------------------------------------------------------------------------------------
function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  const o = [0, 0, 0];
  for (let k = 0; k < 3; k++) o[k] = 0.5 * ((2 * p1[k]) + (-p0[k] + p2[k]) * t + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2 + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
  return o;
}

export function buildBarkGeometry(sk, lod, detail = 1) {
  const v = sk.v;
  const pos = [], nrm = [], uv = [], tan = [], att = [], idx = [];
  const maxLevel = lod === 0 ? 4 : lod === 1 ? (v.gen === 'shrub' ? 1 : 2) : 1;
  const dq = clamp(detail, 0.3, 1.5);
  const rngB = makeRng(v.seed ^ 0x5bd1e995);
  for (let bi = 0; bi < sk.branches.length; bi++) {
    const b = sk.branches[bi];
    if (b.level > maxLevel) continue;
    const m = b.pts.length;
    if (m < 2) continue;
    const rBase = b.r[0];
    if (lod > 0 && rBase < (lod === 2 ? 0.035 : 0.012) && b.level >= 2) continue;
    if (lod === 2 && b.level >= 1 && v.gen !== 'shrub' && (rBase < 0.09 || v.gen === 'poplar')) continue;   // shadow-only geometry: 68 cm shadow texels never see thin wood
    // resample
    const rp = [], rr = [], rs = [];
    let arcS = 0, lastRing = -1e9;
    for (let i = 0; i < m - 1; i++) {
      const p0 = b.pts[Math.max(0, i - 1)], p1 = b.pts[i], p2 = b.pts[i + 1], p3 = b.pts[Math.min(m - 1, i + 2)];
      const segL = len3(sub3(p2, p1));
      const rMean = 0.5 * (b.r[i] + b.r[i + 1]);
      const spacing = lod === 0 ? clamp(rMean * 5.5 / dq, 0.12 / dq, 0.55 / dq) : lod === 1 ? clamp(rMean * 9.0, 0.35, 1.4) : clamp(rMean * 14.0, 1.1, 3.6);
      if (lod === 2 && i > 0 && i < m - 2 && arcS - lastRing < spacing) { arcS += segL; continue; }   // shadow-only wood: one ring per `spacing` metres
      lastRing = arcS;
      const sub = Math.max(1, Math.round(segL / spacing));
      for (let k = 0; k < sub; k++) {
        const t = k / sub;
        rp.push(catmull(p0, p1, p2, p3, t));
        rr.push(b.r[i] + (b.r[i + 1] - b.r[i]) * t);
        rs.push(arcS + segL * t);
      }
      arcS += segL;
    }
    rp.push(b.pts[m - 1].slice()); rr.push(b.r[m - 1]); rs.push(arcS);
    // tip cap ring
    const tipDir = norm3(sub3(rp[rp.length - 1], rp[rp.length - 2]));
    rp.push(add3(rp[rp.length - 1], mul3(tipDir, rr[rr.length - 1] * 0.8))); rr.push(rr[rr.length - 1] * 0.12); rs.push(arcS + rr[rr.length - 2] * 0.8);
    const R = rp.length;
    const sides = lod === 0 ? clamp(Math.round((4 + rBase * 28) * (0.55 + 0.45 * dq)), 4, 14) : lod === 1 ? clamp(Math.round(3 + rBase * 14), 3, 8) : clamp(Math.round(3 + rBase * 2), 3, 4);
    const nU = Math.max(1, Math.round(TAU * rBase / 0.6));
    const vOff = rngB() * 4;
    const parentR = b.parent >= 0 ? sk.branches[b.parent].r[Math.min(sk.branches[b.parent].r.length - 1, Math.floor(b.at))] : 0;
    // frames
    let tPrev = norm3(sub3(rp[1], rp[0]));
    let N = norm3(cross3(tPrev, Math.abs(tPrev[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0]));
    const base = pos.length / 3;
    const phi0 = rngB() * TAU;
    for (let i = 0; i < R; i++) {
      const t = i === 0 ? norm3(sub3(rp[1], rp[0])) : (i === R - 1 ? norm3(sub3(rp[i], rp[i - 1])) : norm3(sub3(rp[i + 1], rp[i - 1])));
      // parallel transport
      N = sub3(N, mul3(t, dot3(N, t))); N = norm3(N);
      const Bv = cross3(t, N);
      let r = rr[i];
      const sArc = rs[i];
      // collar at child bases / root flare at the trunk base
      if (b.level > 0 && parentR > 0) r *= 1 + 0.6 * Math.exp(-Math.max(0, sArc - parentR * 0.9) / (1.0 * rBase + 0.012));
      const h = rp[i][1];
      const dr = i < R - 1 ? (rr[i + 1] - rr[i]) / Math.max(1e-4, rs[i + 1] - rs[i]) : 0;
      for (let j = 0; j <= sides; j++) {
        const a = (j / sides) * TAU;
        let rj = r;
        if (b.level === 0) {
          const hh = Math.max(0, h);
          rj *= 1 + v.flare * Math.exp(-hh / 0.55) * (0.45 + 0.55 * Math.cos(5 * a + phi0)) + 0.05 * Math.sin(3 * a + 1.7 * sArc + phi0) + 0.03 * Math.sin(7 * a - 2.3 * sArc);
        } else if (lod === 0 && rBase > 0.03) {
          rj *= 1 + 0.04 * Math.sin(3 * a + 2.1 * sArc + phi0) + 0.025 * Math.sin(5 * a - 3.1 * sArc);
        }
        const ca = Math.cos(a), sa = Math.sin(a);
        const rad = [N[0] * ca + Bv[0] * sa, N[1] * ca + Bv[1] * sa, N[2] * ca + Bv[2] * sa];
        pos.push(rp[i][0] + rad[0] * rj, rp[i][1] + rad[1] * rj, rp[i][2] + rad[2] * rj);
        const nn = norm3([rad[0] - t[0] * dr, rad[1] - t[1] * dr, rad[2] - t[2] * dr]);
        nrm.push(nn[0], nn[1], nn[2]);
        uv.push((j / sides) * nU, sArc / 0.6 + vOff);
        tan.push(t[0], t[1], t[2]);
        att.push(rj, b.level, rngB(), bi);
      }
    }
    for (let i = 0; i < R - 1; i++) {
      for (let j = 0; j < sides; j++) {
        const a = base + i * (sides + 1) + j, bb = a + 1, c = a + sides + 1, d = c + 1;
        idx.push(a, bb, c, bb, d, c);
      }
    }
  }
  return {
    position: new Float32Array(pos), normal: new Float32Array(nrm), uv: new Float32Array(uv), tangent: new Float32Array(tan), aBark: new Float32Array(att),
    index: pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx),
  };
}

// ----------------------------------------------------------------------------------------------------
// Leaf geometry: cards (quads) placed in pads. Attributes (per vertex):
//   position(3) normal(3, bent toward the crown) uv(2) aPivot(3) aWind(4: stiffness, phase jitter, flutter, rand) aShade(4: ao, hue, autumn, trans)
// ----------------------------------------------------------------------------------------------------
export function buildLeafGeometry(sk, lod, detail = 1) {
  const v = sk.v, P = v.pad;
  const rng = makeRng(v.seed ^ 0x9e3779b9 ^ (lod * 7919));
  const pos = [], nrm = [], uv = [], piv = [], wnd = [], shd = [], idx = [];
  const sprA = cellUV(cellIndex(v.species, CELL_SPRIG_A)), sprB = cellUV(cellIndex(v.species, CELL_SPRIG_B)), clump = cellUV(cellIndex(v.species, CELL_CLUMP));
  const cr = sk.crown;
  let nCards = 0;
  const pushCard = (C, X, Y, Nn, S, SY, pivot, uvr, flip, wnd4, shd4) => {
    const b = pos.length / 3;
    const hx = mul3(X, S * 0.5), hy = mul3(Y, SY * 0.5);
    const cs = [sub3(sub3(C, hx), hy), sub3(add3(C, hx), hy), add3(add3(C, hx), hy), add3(sub3(C, hx), hy)];
    const u0 = flip ? uvr[2] : uvr[0], u1 = flip ? uvr[0] : uvr[2];
    const us = [[u0, uvr[1]], [u1, uvr[1]], [u1, uvr[3]], [u0, uvr[3]]];
    for (let k = 0; k < 4; k++) {
      pos.push(cs[k][0], cs[k][1], cs[k][2]);
      nrm.push(Nn[0], Nn[1], Nn[2]);
      uv.push(us[k][0], us[k][1]);
      piv.push(pivot[0], pivot[1], pivot[2]);
      wnd.push(wnd4[0], wnd4[1], wnd4[2], wnd4[3]);
      shd.push(shd4[0], shd4[1], shd4[2], shd4[3]);
    }
    idx.push(b, b + 1, b + 2, b, b + 2, b + 3);
    nCards++;
  };
  const crownOut = (p) => norm3([(p[0] - cr.c[0]) / (cr.r[0] * cr.r[0]), (p[1] - cr.c[1]) / (cr.r[1] * cr.r[1]), (p[2] - cr.c[2]) / (cr.r[2] * cr.r[2])]);
  const aoOf = (rh, q) => (0.14 + 0.86 * sstep(0.30, 0.98, rh)) * (0.62 + 0.38 * q);
  const pads = sk.pads;
  const cardScale = lod === 0 ? Math.sqrt(1 / Math.max(0.3, detail)) : 1;
  const L0cards = Math.max(8, Math.round(P.cards * detail));
  for (let pi = 0; pi < pads.length; pi++) {
    const pad = pads[pi];
    if (lod > 0 && (pi % (v.lod1.stride * (lod === 2 ? 3 : 1))) !== 0) continue;
    const stiff = pad.level >= 3 ? 1.0 : pad.level === 2 ? 0.7 : 0.45;
    const flutter = v.wind.flutter;
    if (lod === 0) {
      for (let k = 0; k < L0cards; k++) {
        const q = rng.unit(), qr = Math.cbrt(rng());
        const lp = [q[0] * qr * pad.r, q[1] * qr * pad.r * P.flat, q[2] * qr * pad.r];
        const bpos = add3(pad.c, mul3(lp, 0.7));
        const outP = norm3(add3(add3(mul3(norm3(lp), 0.8), mul3(pad.dir, 0.35)), mul3(rng.unit(), 0.3)));
        const S = rng.range(P.card[0], P.card[1]) * cardScale;
        // card plane: normal tends to face outward / sky, with random roll
        const O = crownOut(bpos);
        let ng = norm3(add3(add3(mul3(O, 0.55), [0, 0.3, 0]), mul3(rng.unit(), 0.85)));
        let Y = sub3(outP, mul3(ng, dot3(outP, ng)));
        if (len3(Y) < 0.2) Y = sub3([0, 1, 0], mul3(ng, ng[1]));
        Y = norm3(Y);
        let X = cross3(Y, ng);
        const C = add3(bpos, mul3(Y, S * 0.5));
        const rh = rho(cr, C), qn = qr;
        const bend = P.bend * rng.range(0.85, 1.1);
        const Nb = norm3(add3(mul3(ng, 1 - bend), mul3(norm3(add3(mul3(O, 0.75), mul3(norm3(lp), 0.35))), bend)));
        const uvr = rng() < 0.5 ? sprA : sprB;
        const au = rng() < v.autumn ? 1 : 0;
        pushCard(C, X, Y, Nb, S, S, bpos, uvr, rng() < 0.5, [stiff, rng(), flutter * rng.range(0.7, 1.15), rng()], [aoOf(rh, qn), rng(), au, 0.35 + 0.65 * sstep(0.5, 1.0, rh)]);
      }
    } else {
      const nc = lod === 2 ? 1 : v.lod1.cards;
      for (let k = 0; k < nc; k++) {
        const jit = mul3(rng.unit(), pad.r * 0.35);
        const C = add3(pad.c, jit);
        const O = crownOut(C);
        const ng = norm3(add3(mul3(O, 0.7), mul3(rng.unit(), 0.75)));
        const Y0 = rng.unit();
        let Y = sub3(Y0, mul3(ng, dot3(Y0, ng)));
        Y = norm3(Y);
        const X = cross3(Y, ng);
        const S = pad.r * v.lod1.size * (lod === 2 ? 1.75 : 1) * rng.range(0.9, 1.15) * (pad.level <= 1 ? 1.1 : 1);
        const rh = rho(cr, C);
        const Nb = norm3(add3(mul3(ng, 0.3), mul3(O, 0.7)));
        const au = rng() < v.autumn ? 1 : 0;
        pushCard(C, X, Y, Nb, S, S, C, clump, rng() < 0.5, [stiff, rng(), flutter * 0.35, rng()], [aoOf(rh, 0.7), rng(), au, 0.35 + 0.65 * sstep(0.5, 1.0, rh)]);
      }
    }
  }
  return {
    position: new Float32Array(pos), normal: new Float32Array(nrm), uv: new Float32Array(uv), aPivot: new Float32Array(piv), aWind: new Float32Array(wnd), aShade: new Float32Array(shd),
    index: pos.length / 3 > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), cards: nCards,
  };
}

/** Positions on the crown surface (for blown-away leaves): returns array of [x,y,z] */
export function sampleLeafSpots(sk, n, rng) {
  const out = [];
  const pads = sk.pads.filter((p) => p.rho > 0.7);
  for (let i = 0; i < n && pads.length; i++) {
    const p = pads[rng.int(pads.length)];
    const q = rng.unit();
    out.push([p.c[0] + q[0] * p.r, p.c[1] + q[1] * p.r * 0.7, p.c[2] + q[2] * p.r]);
  }
  return out;
}
