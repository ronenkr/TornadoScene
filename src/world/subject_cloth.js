// THE BYSTANDER - clothing geometry: coat (body, hem lining, collar), sleeves, trousers, scarf. Row-lofted tubes with folds baked in.
// All in rest-pose model space (see subject_rig.js). The shader adds wind/gravity secondary motion on top (attributes below).
//   aCloth = (hang 0..1, seed, along 0..1, lining 0/1)      aExtra = (material id, free, u, v)     aAnchor = chain anchor (rest space)
import { Mesh, WAcc, smooth, clamp, mix, BI } from './subject_geo.js';
import { BONES, HANDS } from './subject_rig.js';

export const MAT = { COAT: 0, COLLAR: 1, SLEEVE: 2, TROUSER: 3, WOOL: 4, LINING: 5 };

const TAU = Math.PI * 2;
const sgn = (x) => (x < 0 ? -1 : 1);
const sstep = (a, b, x) => smooth(a, b, x);

// piecewise-linear table interpolation: knots = [[x, v0, v1, ...], ...]
function table(knots) {
  return (x, out) => {
    const n = knots.length;
    if (x <= knots[0][0]) { for (let i = 1; i < knots[0].length; i++) out[i - 1] = knots[0][i]; return out; }
    if (x >= knots[n - 1][0]) { for (let i = 1; i < knots[0].length; i++) out[i - 1] = knots[n - 1][i]; return out; }
    let k = 0; while (k < n - 2 && x > knots[k + 1][0]) k++;
    const a = knots[k], b = knots[k + 1], t0 = (x - a[0]) / (b[0] - a[0]);
    const t = t0 * t0 * (3 - 2 * t0) * 0.35 + t0 * 0.65;       // gentle smoothing between knots
    for (let i = 1; i < a.length; i++) out[i - 1] = a[i] + (b[i] - a[i]) * t;
    return out;
  };
}
const vsub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const vadd = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const vmul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const vlen = (a) => Math.hypot(a[0], a[1], a[2]);
const vnorm = (a) => { const l = vlen(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const vcross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const vdot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vlerp = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

// value noise (deterministic, 2D) for fold irregularity
function hash2(x, y) { const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123; return s - Math.floor(s); }
function vnoise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return (hash2(xi, yi) * (1 - u) + hash2(xi + 1, yi) * u) * (1 - v) + (hash2(xi, yi + 1) * (1 - u) + hash2(xi + 1, yi + 1) * u) * v;
}

/**
 * Row loft. rows[i] = { c, N, B, rn, rb, n, off(theta)->radial offset, dy(theta)->vertical offset, hang, along, lining, mat, v }
 * theta range [t0, t1] (closed tube when t1 - t0 = TAU). Returns the mesh and fills weights via wfn(pos, rowIndex, theta, row, w).
 */
export function loftRows(rows, nu, t0, t1, wfn, opts = {}) {
  const m = opts.mesh || new Mesh();
  const closed = Math.abs(t1 - t0 - TAU) < 1e-6;
  const cols = closed ? nu : nu + 1;
  const base = m.count;
  const w = new WAcc(), si = [0, 0, 0, 0], sw = [0, 0, 0, 0];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    for (let u = 0; u < cols; u++) {
      const th = t0 + (t1 - t0) * (u / nu);
      const c = Math.cos(th), s = Math.sin(th), e = 2 / (r.n || 2);
      const ex = sgn(c) * Math.pow(Math.abs(c), e), ey = sgn(s) * Math.pow(Math.abs(s), e);
      let rn = r.rn, rb = r.rb;
      const off = r.off ? r.off(th) : 0;
      // outward direction in the ring plane (ellipse gradient)
      let gx = ex / Math.max(rn, 1e-4), gy = ey / Math.max(rb, 1e-4); const gl = Math.hypot(gx, gy) || 1; gx /= gl; gy /= gl;
      const px = ex * rn + gx * off, py = ey * rb + gy * off;
      const dy = r.dy ? r.dy(th) : 0;
      const p = [r.c[0] + r.N[0] * px + r.B[0] * py, r.c[1] + r.N[1] * px + r.B[1] * py + dy, r.c[2] + r.N[2] * px + r.B[2] * py];
      wfn(p, i, th, r, w);
      w.finish(si, sw);
      m.vert(p, [0, 1, 0], [u / nu, r.v === undefined ? i / (rows.length - 1) : r.v], si, sw,
        [r.hang || 0, r.seed === undefined ? u / nu : r.seed, r.along === undefined ? i / (rows.length - 1) : r.along, (opts.part || 0) * 2 + (r.lining ? 1 : 0)],
        [r.mat === undefined ? 0 : r.mat, off, u / nu, r.v === undefined ? i / (rows.length - 1) : r.v]);
    }
  }
  // orientation: the first quad must face away from its ring centre
  let flip = !!opts.flip;
  {
    const u1 = closed ? 1 % nu : 1;
    const a = base + 0, b = base + u1, c = base + cols + u1;
    const P = m.pos, ax = P[a * 3], ay = P[a * 3 + 1], az = P[a * 3 + 2];
    const e1 = [P[b * 3] - ax, P[b * 3 + 1] - ay, P[b * 3 + 2] - az], e2 = [P[c * 3] - ax, P[c * 3 + 1] - ay, P[c * 3 + 2] - az];
    const nf = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    const out = [ax - rows[0].c[0], ay - rows[0].c[1], az - rows[0].c[2]];
    // remove the component along the loft direction (rows[1].c - rows[0].c) from `out`
    const dv = [rows[1].c[0] - rows[0].c[0], rows[1].c[1] - rows[0].c[1], rows[1].c[2] - rows[0].c[2]];
    const dl = Math.hypot(dv[0], dv[1], dv[2]) || 1, dd = (out[0] * dv[0] + out[1] * dv[1] + out[2] * dv[2]) / (dl * dl);
    out[0] -= dv[0] * dd; out[1] -= dv[1] * dd; out[2] -= dv[2] * dd;
    if (nf[0] * out[0] + nf[1] * out[1] + nf[2] * out[2] < 0) flip = !flip;
    if (opts.forceFlip) flip = !flip;
  }
  for (let i = 0; i < rows.length - 1; i++) {
    for (let u = 0; u < nu; u++) {
      const u1 = closed ? (u + 1) % nu : u + 1;
      const a = base + i * cols + u, b = base + i * cols + u1, c = base + (i + 1) * cols + u1, d = base + (i + 1) * cols + u;
      if (flip) { m.tri(a, c, b); m.tri(a, d, c); } else { m.tri(a, b, c); m.tri(a, c, d); }
    }
  }
  return m;
}

// ------------------------------------------------------------------------------------------------------------------
// COAT BODY (+ hem lining) : a long waxed-canvas coat. Rest posture = straight standing.
// ------------------------------------------------------------------------------------------------------------------
const COAT_PROF = table([
  // y     a      b      zc      n
  [0.50, 0.318, 0.240, -0.002, 2.00],
  [0.58, 0.298, 0.226, -0.002, 2.00],
  [0.66, 0.274, 0.209, -0.003, 2.02],
  [0.76, 0.248, 0.188, -0.004, 2.05],
  [0.86, 0.226, 0.167, -0.005, 2.10],
  [0.96, 0.212, 0.150, -0.006, 2.20],
  [1.06, 0.205, 0.141, -0.007, 2.30],
  [1.16, 0.205, 0.138, -0.008, 2.40],
  [1.26, 0.208, 0.136, -0.009, 2.50],
  [1.34, 0.211, 0.131, -0.008, 2.50],
  [1.385, 0.209, 0.120, -0.006, 2.40],
  [1.418, 0.202, 0.106, -0.004, 2.30],
  [1.442, 0.168, 0.094, -0.002, 2.20],
  [1.462, 0.116, 0.085, 0.000, 2.10],
  [1.478, 0.082, 0.079, 0.003, 2.00],
]);
export const COAT_TOP = 1.478;
export const coatHem = (th) => 0.585 + 0.030 * Math.cos(th) - 0.012 * Math.cos(2 * th);   // front 0.603, back 0.567 (theta = 0 front, PI back)
const tmp5 = [0, 0, 0, 0, 0];

function coatFold(th, y, seeds) {
  const hem = sstep(1.22, 0.60, y);
  const amp = 0.0062 + 0.030 * Math.pow(hem, 1.25);
  const n1 = 0.65 + 0.7 * vnoise2(th * 2.3 + seeds[0], y * 3.1);
  const f = 0.40 * Math.sin(4 * th + 1.3 * Math.sin(th + 0.7) + 1.9 * y + seeds[0])
          + 0.55 * Math.sin(7 * th + 0.9 * Math.sin(2 * th + 1.3) + 2.4 * y + seeds[1])
          + 0.32 * Math.sin(11 * th + 1.9 + 3.3 * y + seeds[2])
          + 0.20 * Math.sin(17 * th + 0.5 - 2.1 * y + seeds[3]);
  return amp * f * n1;
}

export function buildCoat(rnd) {
  const seeds = [rnd() * 9, rnd() * 6, rnd() * 6, rnd() * 6];
  const rows = [];
  const NV = 66;
  const hemOff = 0.0;
  // outer shell rows from the hem up to the neck hole
  const yTop = COAT_TOP, yBase = 0.56;
  for (let k = 0; k <= NV; k++) {
    const t = k / NV;
    // denser near the hem and the shoulders
    const y = yBase + (yTop - yBase) * (t < 0.5 ? 0.5 * Math.pow(2 * t, 1.12) : 1 - 0.5 * Math.pow(2 - 2 * t, 1.12));
    COAT_PROF(y, tmp5);
    const a = tmp5[0], b = tmp5[1], zc = tmp5[2], n = tmp5[3];
    const hangW = sstep(1.04, 0.62, y);
    rows.push({
      c: [0, y, zc], N: [0, 0, -1], B: [1, 0, 0], rn: b, rb: a, n,
      off: (th) => coatOffset(th, y, seeds, hangW),
      // the hem line is not horizontal: rows below the local hem height are squashed onto it
      dy: (th) => { const hh = coatHem(th); return y < hh + 0.05 ? (hh - yBase) * (1 - sstep(yBase, hh + 0.05, y)) * (1 - (y - yBase) / (hh + 0.05 - yBase) * 0) : 0; },
      hang: hangW, along: (y - 0.56) / (yTop - 0.56), mat: MAT.COAT, v: (y - 0.5) / (yTop - 0.5),
    });
  }
  const wfn = coatWeights;
  const m = loftRows(rows, 112, 0, TAU, wfn, { part: 0 });
  // hem lining: rolled edge + inner lining going back up
  const lin = [];
  const turn = 5;
  const y0 = rows[0].c[1];
  COAT_PROF(y0, tmp5);
  const a0 = tmp5[0], b0 = tmp5[1], zc0 = tmp5[2], n0 = tmp5[3];
  const th0 = 0.0035;
  for (let k = 1; k <= turn; k++) {
    const be = (k / turn) * Math.PI;
    lin.push({ c: [0, y0 - th0 * Math.sin(be) , zc0], N: [0, 0, -1], B: [1, 0, 0], rn: b0 - th0 * (1 - Math.cos(be)), rb: a0 - th0 * (1 - Math.cos(be)), n: n0,
      off: (th) => coatOffset(th, y0, seeds, 1) * (1 - 0.35 * (1 - Math.cos(be)) / 2), dy: rows[0].dy, hang: 1, along: 0, mat: MAT.LINING, lining: true, v: 0.0 });
  }
  const NL = 14;
  for (let k = 1; k <= NL; k++) {
    const y = y0 + 0.0 + k * (0.115 / NL);
    COAT_PROF(y, tmp5);
    const a = tmp5[0] - 2 * th0, b = tmp5[1] - 2 * th0, zc = tmp5[2], n = tmp5[3];
    lin.push({ c: [0, y, zc], N: [0, 0, -1], B: [1, 0, 0], rn: b, rb: a, n,
      off: (th) => coatOffset(th, y, seeds, 1) * 0.6, dy: rows[0].dy, hang: 1 - k / NL * 0.6, along: 0, mat: MAT.LINING, lining: true, v: 0.0 });
  }
  // connect: the first lining row continues from rows[0]
  const all = [rows[0], ...lin];
  const mm = loftRows(all, 112, 0, TAU, wfn, { part: 0 });
  m.append(mm);
  m.computeNormals();
  return m;
}

// the coat's radial offset at the hem line / on the body
function coatOffset(th, y, seeds, hang) {
  let o = coatFold(th, y, seeds);
  // patch pockets with flaps (front, both sides)
  for (const s of [-1, 1]) {
    const tc = s > 0 ? 0.86 : TAU - 0.86, dth = ((th - tc + Math.PI) % TAU + TAU) % TAU - Math.PI;
    const px = dth / 0.36, py = (y - 0.775) / 0.105;
    const q = Math.max(Math.abs(px) - 0.78, 0) ** 2 + Math.max(Math.abs(py) - 0.72, 0) ** 2;
    const inside = 1 - sstep(0.0, 0.16, Math.sqrt(q));
    o += 0.0085 * inside;
    // flap
    const fy = (y - 0.866) / 0.030, fx = dth / 0.40;
    const fl = (1 - sstep(0.8, 1.15, Math.abs(fx))) * (1 - sstep(0.7, 1.0, Math.abs(fy)));
    o += 0.0060 * fl;
  }
  // centre-back vent: two overlapping flaps below the hip
  const dp = th - Math.PI;                                          // signed angle from the back centre
  const vent = sstep(0.93, 0.70, y) * (1 - sstep(0.0, 0.20, Math.abs(dp)));
  o += vent * (dp < 0 ? 0.009 : -0.003) * (1 - sstep(0.0, 0.03, Math.abs(dp))) + vent * (dp < 0 ? 0.004 : -0.004) * sstep(0.0, 0.03, Math.abs(dp));
  // half-belt at the back
  const bd = (th - Math.PI), belt = (1 - sstep(0.9, 1.25, Math.abs(bd))) * (1 - sstep(0.020, 0.036, Math.abs(y - 1.075)));
  o += 0.0055 * belt;
  // front placket
  const front = (1 - sstep(0.025, 0.055, Math.min(th, TAU - th))) * (y < 1.40 ? 1 : 0) * (y > 0.64 ? 1 : 0);
  o += 0.0035 * front;
  return o;
}

function coatWeights(p, i, th, r, w) {
  const y = p[1], x = p[0];
  w.reset();
  const cH = sstep(1.04, 1.26, y), hH = 1 - sstep(0.90, 1.10, y);
  let sp = Math.max(0, 1 - cH - hH);
  let wc = cH, wh = hH;
  // collar base follows mostly the chest; shoulders add the clavicle bones
  const ax = Math.abs(x);
  const wcl = sstep(0.07, 0.17, ax) * sstep(1.30, 1.40, y) * 0.75;
  const wn = sstep(1.44, 1.48, y) * 0.12;
  const side = x < 0 ? 'L' : 'R';
  w.add(BI.hips, wh).add(BI.spine, sp).add(BI.chest, wc * (1 - wcl) * (1 - wn)).add(BI['clav' + side], wc * wcl).add(BI.neck, wc * wn);
}

// ------------------------------------------------------------------------------------------------------------------
// COLLAR: an open band that stands up around the neck, flared; the front is open for the scarf.
// ------------------------------------------------------------------------------------------------------------------
export function buildCollar(rnd) {
  const seeds = [rnd() * 7, rnd() * 7];
  const rows = [];
  const NV = 12;
  const th0 = 0.46, th1 = TAU - 0.46;
  for (let k = 0; k <= NV; k++) {
    const t = k / NV;
    const y = COAT_TOP - 0.012 + t * 0.108;
    const flare = 1 + 0.30 * Math.pow(t, 1.1);
    rows.push({
      c: [0, y, 0.004], N: [0, 0, -1], B: [1, 0, 0], rn: 0.081 * flare, rb: 0.084 * flare, n: 2.2,
      off: (th) => 0.004 * Math.sin(5 * th + seeds[0] + 4 * t) * t,
      dy: (th) => { const back = Math.pow(0.5 - 0.5 * Math.cos(th), 1.5); return -(1 - back) * 0.055 * t + 0.010 * Math.sin(3 * th + seeds[1]) * t * back; },
      hang: 0.25 * t, along: t, mat: MAT.COLLAR, v: t,
    });
  }
  // folded edge: rolled top and inner lining coming back down
  const top = rows[NV];
  const edge = [];
  for (let k = 1; k <= 4; k++) {
    const be = (k / 4) * Math.PI;
    edge.push({ c: [0, top.c[1] + 0.0042 * Math.sin(be), 0.004], N: [0, 0, -1], B: [1, 0, 0], rn: top.rn - 0.0042 * (1 - Math.cos(be)), rb: top.rb - 0.0042 * (1 - Math.cos(be)), n: 2.2,
      off: top.off, dy: top.dy, hang: top.hang, along: 1, mat: MAT.LINING, lining: true, v: 1 });
  }
  for (let k = 1; k <= 8; k++) {
    const t = 1 - k / 8 * 0.9;
    const y = COAT_TOP - 0.012 + t * 0.108;
    const flare = 1 + 0.30 * Math.pow(t, 1.1);
    edge.push({ c: [0, y, 0.004], N: [0, 0, -1], B: [1, 0, 0], rn: 0.081 * flare - 0.0085, rb: 0.084 * flare - 0.0085, n: 2.2,
      off: (th) => 0.004 * Math.sin(5 * th + seeds[0] + 4 * t) * t * 0.5, dy: (th) => rows[0].dy(th) * 0 + (top.dy(th) * t), hang: 0.25 * t, along: t, mat: MAT.LINING, lining: true, v: t });
  }
  const wfn = (p, i, th, r, w) => { w.reset().add(BI.chest, 0.78).add(BI.neck, 0.22); };
  const m = loftRows(rows, 46, th0, th1, wfn, { part: 1 });
  m.append(loftRows([top, ...edge], 46, th0, th1, wfn, { part: 1 }));
  m.computeNormals();
  return m;
}

// ------------------------------------------------------------------------------------------------------------------
// SLEEVES (right arm built, left mirrored by the caller through `side`)
// ------------------------------------------------------------------------------------------------------------------
function armGeometry() {
  const iu = BI.uarmR, ifo = BI.farmR, ih = BI.handR;
  const S = BONES[iu].rest, E = BONES[ifo].rest, W = BONES[ih].rest;
  return { S, E, W };
}
export function buildSleeve(side, rnd) {
  const sg = side === 'L' ? -1 : 1;
  const { S, E, W } = armGeometry();
  const mir = (p) => [p[0] * sg, p[1], p[2]];
  const Sm = mir(S), Em = mir(E), Wm = mir(W);
  const du = vnorm(vsub(Em, Sm)), df = vnorm(vsub(Wm, Em));
  const Lu = vlen(vsub(Em, Sm)), Lf = vlen(vsub(Wm, Em));
  const seeds = [rnd() * 7, rnd() * 7, rnd() * 7];
  const Rcap = 0.0615;
  const rows = [];
  const frame = (dir) => { let N = vnorm(vcross(dir, [0, 0, 1])); if (vlen(vcross(dir, [0, 0, 1])) < 1e-3) N = [1, 0, 0]; const B = vcross(dir, N); return [N, B]; };
  // cap (hemisphere above the shoulder joint, in the arm frame)
  const [N0, B0] = frame(du);
  const capN = 8;
  for (let k = 0; k < capN; k++) {
    const ph = (k / capN) * (Math.PI / 2) ;          // 0 at the pole
    const up = vmul(du, -1);                          // "up" along the axis, pointing from the arm toward the shoulder
    const c = vadd(Sm, vmul(up, Rcap * Math.cos(ph) * 0.80));
    const r = Math.max(Rcap * Math.sin(ph), 0.0008);
    rows.push({ c, N: N0, B: B0, rn: r, rb: r * 1.04, n: 2, hang: 0, along: 0, mat: MAT.SLEEVE, v: 0 });
  }
  // straight part: upper arm then forearm with a smooth elbow
  const nU = 14, nF = 12;
  const radU = (t) => mix(0.0615, 0.0555, t * t * (3 - 2 * t));
  const radF = (t) => mix(0.0555, 0.0505, t);
  const total = Lu + Lf + 0.012;
  for (let k = 0; k <= nU; k++) {
    const t = k / nU, c = vadd(Sm, vmul(du, Lu * t));
    // blend the frame direction near the elbow
    const dir = vnorm(vlerp(du, df, sstep(0.80, 1.0, t) * 0.5));
    const [N, B] = frame(dir);
    rows.push({ c, N, B, rn: radU(t), rb: radU(t) * 1.03, n: 2, off: (th) => sleeveOff(th, t * Lu, seeds, 0), hang: sstep(0.2, 1, t) * 0.35, along: (t * Lu) / total, mat: MAT.SLEEVE, v: t * Lu / total });
  }
  for (let k = 1; k <= nF; k++) {
    const t = k / nF, c = vadd(Em, vmul(df, (Lf + 0.012) * t));
    const dir = vnorm(vlerp(du, df, 0.5 + 0.5 * sstep(0.0, 0.25, t)));
    const [N, B] = frame(dir);
    rows.push({ c, N, B, rn: radF(t), rb: radF(t) * 1.02, n: 2, off: (th) => sleeveOff(th, Lu + t * Lf, seeds, 1) * (1 - 0.4 * t), hang: 0.35 + 0.65 * t, along: (Lu + t * Lf) / total, mat: MAT.SLEEVE, v: (Lu + t * Lf) / total });
  }
  const last = rows[rows.length - 1];
  // folded cuff edge + inner lining going back toward the elbow
  const edge = [];
  const [Nc, Bc] = frame(df);
  for (let k = 1; k <= 4; k++) {
    const be = (k / 4) * Math.PI, th_ = 0.0036;
    edge.push({ c: vadd(last.c, vmul(df, th_ * Math.sin(be))), N: Nc, B: Bc, rn: last.rn - th_ * (1 - Math.cos(be)), rb: last.rb - th_ * (1 - Math.cos(be)), n: 2, off: last.off, hang: 1, along: 1, mat: MAT.LINING, lining: true, v: 1 });
  }
  for (let k = 1; k <= 6; k++) {
    const t = k / 6, c = vsub(last.c, vmul(df, 0.06 * t));
    edge.push({ c, N: Nc, B: Bc, rn: last.rn - 0.0072 + 0.002 * t, rb: last.rb - 0.0072 + 0.002 * t, n: 2, off: (th) => 0, hang: 1 - t * 0.5, along: 1, mat: MAT.LINING, lining: true, v: 1 });
  }
  const wfn = (p, i, th, r, w) => sleeveWeights(p, r, w, side);
  const m = loftRows(rows, 28, 0, TAU, wfn, { part: 2 });
  m.append(loftRows([last, ...edge], 28, 0, TAU, wfn, { part: 2 }));
  m.computeNormals();
  return m;
}
function sleeveOff(th, s, seeds, part) {
  // drape wrinkles: longitudinal pleats plus horizontal crumples near the elbow
  const pl = 0.0045 * Math.sin(5 * th + seeds[0] + s * 4.0) + 0.0026 * Math.sin(8 * th + seeds[1] - s * 6);
  const elbow = Math.exp(-Math.pow((s - 0.312) / 0.055, 2));
  const cr = 0.0042 * elbow * Math.sin(s * 150 + seeds[2]) * (0.6 + 0.4 * Math.sin(th - 0.5));
  const cuff = sstep(0.50, 0.57, s) * 0.0035 * Math.sin(7 * th + seeds[2]);
  return pl * (0.4 + 0.6 * sstep(0.1, 0.5, s)) + cr + cuff;
}
function sleeveWeights(p, r, w, side) {
  const sg = side === 'L' ? -1 : 1;
  const { S, E } = armGeometry();
  const iu = BI['uarm' + side], ifo = BI['farm' + side], ih = BI['hand' + side], ic = BI['clav' + side];
  w.reset();
  // distance along the arm axes decides the blend; the cap blends chest / clavicle / upper arm
  const s = r.along;
  const sx = S[0] * sg, sy = S[1], sz = S[2];
  const dy = p[1] - sy;                       // above the joint -> cap
  const capUp = sstep(-0.01, 0.06, dy);
  const elbowY = E[1];
  const wf = sstep(elbowY + 0.07, elbowY - 0.07, p[1]);
  const wuA = (1 - capUp * 0.0) * (1 - wf);
  w.add(iu, wuA * (1 - capUp * 0.85)).add(ic, capUp * 0.55 * (1 - wf)).add(BI.chest, capUp * 0.30 * (1 - wf)).add(ifo, wf);
  if (s > 0.93 || r.lining) w.add(ih, 0.0);
}

// ------------------------------------------------------------------------------------------------------------------
// TROUSERS (one leg, mirrored by `side`)
// ------------------------------------------------------------------------------------------------------------------
export function buildTrouser(side, rnd) {
  const sg = side === 'L' ? -1 : 1;
  const seeds = [rnd() * 7, rnd() * 7, rnd() * 7];
  const rows = [];
  const hipY = 0.935, kneeY = 0.510, cuffY = 0.108;
  const NV = 34;
  const radAt = (y) => {
    if (y > kneeY) return mix(0.066, 0.108, sstep(kneeY, hipY, y)) ;
    return mix(0.060, 0.066, sstep(0.30, kneeY, y));
  };
  for (let k = 0; k <= NV; k++) {
    const t = k / NV, y = hipY - (hipY - cuffY) * t;
    const kneeBend = 0;
    const r = radAt(y) * (1 + 0.06 * Math.exp(-Math.pow((y - kneeY) / 0.05, 2)) * 0) + (y < 0.19 ? 0.004 * (1 - (y - cuffY) / 0.082) : 0);
    const z = 0.004 * sstep(hipY, kneeY, y) - 0.004 * sstep(kneeY, cuffY, y);
    rows.push({
      c: [0.095 * sg, y, z], N: [1, 0, 0], B: [0, 0, -1], rn: r * 1.0, rb: r * 1.02, n: 2,
      off: (th) => trouserOff(th, y, seeds),
      hang: sstep(0.30, 0.108, y), along: t, mat: MAT.TROUSER, v: t,
    });
  }
  const last = rows[NV];
  const edge = [];
  for (let k = 1; k <= 4; k++) {
    const be = (k / 4) * Math.PI, th_ = 0.004;
    edge.push({ c: [0.095 * sg, cuffY - th_ * Math.sin(be), last.c[2]], N: [1, 0, 0], B: [0, 0, -1], rn: last.rn - th_ * (1 - Math.cos(be)), rb: last.rb - th_ * (1 - Math.cos(be)), n: 2, off: last.off, hang: 1, along: 1, mat: MAT.LINING, lining: true, v: 1 });
  }
  for (let k = 1; k <= 6; k++) {
    const t = k / 6;
    edge.push({ c: [0.095 * sg, cuffY + 0.05 * t, last.c[2]], N: [1, 0, 0], B: [0, 0, -1], rn: last.rn - 0.008, rb: last.rb - 0.008, n: 2, off: (th) => 0, hang: 1 - t, along: 1, mat: MAT.LINING, lining: true, v: 1 });
  }
  const wfn = (p, i, th, r, w) => {
    const y = p[1];
    const wh = sstep(0.80, 0.97, y);
    const wk = sstep(kneeY + 0.07, kneeY - 0.07, y);
    w.reset().add(BI.hips, wh).add(BI['thigh' + side], (1 - wh) * (1 - wk)).add(BI['shin' + side], (1 - wh) * wk);
  };
  const m = loftRows(rows, 28, 0, TAU, wfn, { part: 3 });
  m.append(loftRows([last, ...edge], 28, 0, TAU, wfn, { part: 3 }));
  m.computeNormals();
  return m;
}
function trouserOff(th, y, seeds) {
  const knee = Math.exp(-Math.pow((y - 0.50) / 0.07, 2));
  const wr = 0.0035 * knee * Math.sin(th * 3 + seeds[0]) * Math.sin(y * 90);
  const drape = 0.0025 * Math.sin(5 * th + seeds[1] + y * 6);
  const bunch = sstep(0.27, 0.11, y) * 0.0050 * (Math.sin(y * 120 + seeds[2] + th * 2) * 0.6 + Math.sin(th * 6 + y * 40) * 0.4);
  return wr + drape + bunch;
}

// ------------------------------------------------------------------------------------------------------------------
// SCARF: wrapped loops around the neck + two ends that hang down the chest (they are dynamic chains in the shader)
// ------------------------------------------------------------------------------------------------------------------
export function buildScarfWrap(rnd) {
  const seeds = [rnd() * 9, rnd() * 9, rnd() * 9, rnd() * 9];
  const m = new Mesh();
  // three stacked loops, lumpy, tucked inside the collar. The stack is tilted: low under the chin (the mouth stays free), high at the nape.
  const loops = [
    { y: 1.438, R: 0.088, tilt: 0.16, rv: 0.024, rr: 0.027, ph: seeds[0] },
    { y: 1.466, R: 0.087, tilt: -0.10, rv: 0.023, rr: 0.026, ph: seeds[1] },
    { y: 1.490, R: 0.083, tilt: 0.12, rv: 0.021, rr: 0.024, ph: seeds[2] },
  ];
  loops.forEach((lp, li) => {
    const rows = [];
    const NV = 14;
    for (let k = 0; k <= NV; k++) {
      // cross-section loop of the tube (v): angle around the tube
      rows.push(null);
    }
    // build as a torus-like grid: u around the neck, v around the tube section
    const nu = 56, nv = 14, base = m.count;
    const w = new WAcc(), si = [0, 0, 0, 0], sw = [0, 0, 0, 0];
    for (let j = 0; j < nv; j++) {
      const be = (j / nv) * TAU;
      for (let u = 0; u < nu; u++) {
        const th = (u / nu) * TAU;
        const lump = 1 + 0.12 * Math.sin(5 * th + lp.ph) + 0.07 * Math.sin(9 * th + lp.ph * 2.1) + 0.05 * Math.sin(2 * th + lp.ph * 0.7);
        const lumpV = 1 + 0.10 * Math.sin(3 * th + lp.ph * 1.3);
        const backK = Math.max(0, -Math.cos(th));                       // 0 at the front .. 1 at the nape
        const rr = lp.rr * lump * (li === 0 ? 1 - 0.30 * backK : 1), rv = lp.rv * lumpV;   // the lowest loop is slimmer at the back (it must not poke through the coat)
        const Rr = lp.R + Math.cos(be) * rr * 0.0;
        // ring radius in plan (a bit wider at the back, scarf sits forward under the chin)
        const rad = lp.R * (1 + 0.04 * Math.cos(th)) + Math.cos(be) * rr;
        const x = Math.sin(th) * rad * 1.02, z = 0.006 - Math.cos(th) * rad * 0.96;
        const y = lp.y + Math.sin(be) * rv + lp.tilt * 0.05 * Math.cos(th) + 0.008 - 0.026 * Math.cos(th) + (li === 0 ? 0.016 * backK : 0);
        w.reset().add(BI.chest, 0.70).add(BI.neck, 0.30);
        w.finish(si, sw);
        m.vert([x, y, z], [0, 1, 0], [(j / nv) * TAU * lp.rr, (u / nu) * TAU * lp.R], si, sw, [0.0, (li * 0.3 + u / nu) % 1, 0, 0], [MAT.WOOL, 0, u / nu, j / nv], [x, y, z]);
      }
    }
    for (let j = 0; j < nv; j++) for (let u = 0; u < nu; u++) {
      const j1 = (j + 1) % nv, u1 = (u + 1) % nu;
      const a = base + j * nu + u, b = base + j * nu + u1, c = base + j1 * nu + u1, d = base + j1 * nu + u;
      m.tri(a, c, b); m.tri(a, d, c);
    }
  });
  m.computeNormals();
  return m;
}

/** one scarf end: a ribbon draped on the chest, conforming to the coat front, with a short loose-yarn fringe hanging from its free end. */
export const SCARF_FRINGE = 0.055;
export function buildScarfEnd(spec, rnd) {
  const m = new Mesh();
  const { x0, y0, len, width, twist, seed } = spec;
  const FR = SCARF_FRINGE, total = len + FR;
  const ns = 34, nw = 9;
  const w = new WAcc(), si = [0, 0, 0, 0], sw = [0, 0, 0, 0];
  const prof = COAT_PROF;
  const t5 = [0, 0, 0, 0, 0];
  const frontZ = (x, y) => {
    prof(y, t5);
    const a = t5[0], b = t5[1], zc = t5[2], n = t5[3];
    const q = Math.min(Math.abs(x) / a, 0.995);
    return zc - b * Math.pow(1 - Math.pow(q, n), 1 / n);
  };
  const anchor = [x0, y0, frontZ(x0, y0) - 0.035];
  // position of the point (arc length s, across -0.5..0.5) of the draped strip
  const P = (s, wv) => {
    const along = Math.min(1, s / len);
    const y = y0 - s;
    const xc = x0 + spec.drift * along + 0.012 * Math.sin(s * 13 + seed) * along;
    const tw = twist * along * (0.6 + 0.4 * Math.sin(seed + s * 4));
    const x = xc + Math.cos(tw) * wv * width;
    const zoff = 0.016 + Math.sin(tw) * wv * width + 0.007 * Math.sin(wv * 16 + s * 11 + seed) * (0.3 + 0.7 * along);
    return [x, y, frontZ(x, y) - zoff - 0.012 * (1 - Math.min(1, along * 4))];
  };
  const base = m.count;
  for (let i = 0; i <= ns; i++) {
    const s = (i / ns) * len;
    const along = i / ns;
    for (let j = 0; j < nw; j++) {
      const wv = j / (nw - 1) - 0.5;                       // -0.5 .. 0.5
      w.reset().add(BI.chest, 0.82).add(BI.neck, 0.18);
      w.finish(si, sw);
      m.vert(P(s, wv), [0, 0, -1], [(j / (nw - 1)) * width, s], si, sw,
        [along, seed, s, total],                                   // cloth: x = along (0 at the knot), y = seed, z = arc length (m), w = chain length (m)
        [MAT.WOOL, 1, j / (nw - 1), along], anchor);
    }
  }
  for (let i = 0; i < ns; i++) for (let j = 0; j < nw - 1; j++) {
    const a = base + i * nw + j, b = a + 1, c = a + nw + 1, d = a + nw;
    m.tri(a, b, c); m.tri(a, c, d);
  }
  // fringe: loose yarn tassels, each its own thin strip (own flutter phase), slightly different lengths
  const nF = 11, nr = 4, hw = 0.0046;
  const hf = (k) => { const v = Math.sin(k * 127.1 + seed * 311.7) * 43758.5453; return v - Math.floor(v); };
  for (let jf = 0; jf < nF; jf++) {
    const wv = (jf / (nF - 1) - 0.5) * 0.94;
    const tl = FR * (0.66 + 0.34 * hf(jf + 1)) + 0.004;
    const bF = m.count;
    const sd0 = (seed + 0.17 * hf(jf + 7)) % 1;
    for (let k = 0; k <= nr; k++) {
      const s = len - 0.004 + (k / nr) * tl;
      const p0 = P(s, wv);
      for (const sd of [-1, 1]) {
        const taper = 1 - 0.45 * (k / nr);
        w.reset().add(BI.chest, 0.82).add(BI.neck, 0.18);
        w.finish(si, sw);
        m.vert([p0[0] + sd * hw * taper, p0[1], p0[2]], [0, 0, -1], [(sd * 0.5 + 0.5) * 0.0092 + jf * 0.011, s], si, sw,
          [1, sd0, s, total], [MAT.WOOL, 1, jf / (nF - 1), 1], anchor);
      }
    }
    for (let k = 0; k < nr; k++) { const a = bF + k * 2; m.tri(a, a + 1, a + 3); m.tri(a, a + 3, a + 2); }
  }
  m.computeNormals();
  return m;
}
