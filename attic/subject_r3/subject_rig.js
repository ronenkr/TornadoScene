// THE BYSTANDER - skeleton + stateless procedural pose (a pure function of film time and state.subject).
//
// Model space: metres, +y up, +x = the figure's RIGHT hand, -z = forward (the face looks to -z), origin = between the feet on the ground.
// The group is rotated by state.subject.yaw outside of this file. All bones have an IDENTITY rest orientation, so the bind matrix of
// a bone is just a translation by its rest position and the skin matrix is  M = [R | P - R * rest].
//
// Public:  RIG (bone table), HANDS (hand layout), class Pose { update(params) ; skin (Float32Array nb*12) ; caps ; head frame }
import { terrainHeight } from './terrain_height.js';

// ------------------------------------------------------------------------------------------------------------------
// small mat3 helpers (row-major arrays of 9). No allocations in the pose path.
// ------------------------------------------------------------------------------------------------------------------
const mIdent = (m) => { m[0] = 1; m[1] = 0; m[2] = 0; m[3] = 0; m[4] = 1; m[5] = 0; m[6] = 0; m[7] = 0; m[8] = 1; return m; };
function mMul(a, b, o) {
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3], a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7], a8 = a[8];
  const b0 = b[0], b1 = b[1], b2 = b[2], b3 = b[3], b4 = b[4], b5 = b[5], b6 = b[6], b7 = b[7], b8 = b[8];
  o[0] = a0 * b0 + a1 * b3 + a2 * b6; o[1] = a0 * b1 + a1 * b4 + a2 * b7; o[2] = a0 * b2 + a1 * b5 + a2 * b8;
  o[3] = a3 * b0 + a4 * b3 + a5 * b6; o[4] = a3 * b1 + a4 * b4 + a5 * b7; o[5] = a3 * b2 + a4 * b5 + a5 * b8;
  o[6] = a6 * b0 + a7 * b3 + a8 * b6; o[7] = a6 * b1 + a7 * b4 + a8 * b7; o[8] = a6 * b2 + a7 * b5 + a8 * b8;
  return o;
}
function mAxis(x, y, z, a, o) {
  const l = Math.hypot(x, y, z) || 1; x /= l; y /= l; z /= l;
  const c = Math.cos(a), s = Math.sin(a), t = 1 - c;
  o[0] = t * x * x + c; o[1] = t * x * y - s * z; o[2] = t * x * z + s * y;
  o[3] = t * x * y + s * z; o[4] = t * y * y + c; o[5] = t * y * z - s * x;
  o[6] = t * x * z - s * y; o[7] = t * y * z + s * x; o[8] = t * z * z + c;
  return o;
}
const mRotX = (a, o) => mAxis(1, 0, 0, a, o);
const mRotY = (a, o) => mAxis(0, 1, 0, a, o);
const mRotZ = (a, o) => mAxis(0, 0, 1, a, o);
const mTrans = (m, o) => { o[0] = m[0]; o[1] = m[3]; o[2] = m[6]; o[3] = m[1]; o[4] = m[4]; o[5] = m[7]; o[6] = m[2]; o[7] = m[5]; o[8] = m[8]; return o; };
const mCopy = (m, o) => { for (let i = 0; i < 9; i++) o[i] = m[i]; return o; };
// M R M with M = diag(-1,1,1): mirror a rotation across the x = 0 plane
const mMirror = (m, o) => { o[0] = m[0]; o[1] = -m[1]; o[2] = -m[2]; o[3] = -m[3]; o[4] = m[4]; o[5] = m[5]; o[6] = -m[6]; o[7] = m[7]; o[8] = m[8]; return o; };
// frame with columns (a, perp(pole), a x perp) built from a unit axis and a pole hint
function mFrame(ax, ay, az, px, py, pz, o) {
  let l = Math.hypot(ax, ay, az) || 1; ax /= l; ay /= l; az /= l;
  const d = px * ax + py * ay + pz * az;
  let qx = px - d * ax, qy = py - d * ay, qz = pz - d * az;
  l = Math.hypot(qx, qy, qz);
  if (l < 1e-6) { qx = 1; qy = 0; qz = 0; l = 1; }
  qx /= l; qy /= l; qz /= l;
  const cx = ay * qz - az * qy, cy = az * qx - ax * qz, cz = ax * qy - ay * qx;
  o[0] = ax; o[1] = qx; o[2] = cx;
  o[3] = ay; o[4] = qy; o[5] = cy;
  o[6] = az; o[7] = qz; o[8] = cz;
  return o;
}
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t;
const fract = (x) => x - Math.floor(x);
const h1 = (n) => fract(Math.sin(n * 127.1 + 311.7) * 43758.5453123);
const n1 = (t) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (h1(i) * (1 - u) + h1(i + 1) * u) * 2 - 1; };
const fbm1 = (t) => n1(t) * 0.6 + n1(t * 2.13 + 7.1) * 0.28 + n1(t * 4.7 + 3.3) * 0.12;

// ------------------------------------------------------------------------------------------------------------------
// bone table
// ------------------------------------------------------------------------------------------------------------------
export const BONES = [];
export const BI = {};
function def(name, parent, x, y, z) {
  const i = BONES.length;
  BONES.push({ name, parent: parent == null ? -1 : BI[parent], rest: [x, y, z] });
  BI[name] = i;
  return i;
}

// head pivot (atlanto-occipital joint) in model space. The head SDF is authored relative to it.
export const HEAD_PIVOT = [0, 1.585, 0.012];
export const EYE_C = [0.0305, 0.0115, -0.0640];      // eyeball centre in head space (right eye; left = mirrored)
export const EYE_R = 0.0118;

// arm chain rest geometry (A-pose, slightly bent, relaxed)
const SH = [0.185, 1.375, 0.0];
const D_UP = [0.122, -0.9925, 0.0];                 // shoulder -> elbow (unit)
const L_UP = 0.312, L_FO = 0.256;
const EL = [SH[0] + D_UP[0] * L_UP, SH[1] + D_UP[1] * L_UP, SH[2] + D_UP[2] * L_UP];
const D_FO = (() => { const v = [0.045, -0.972, -0.230]; const l = Math.hypot(...v); return v.map((c) => c / l); })();
const WR = [EL[0] + D_FO[0] * L_FO, EL[1] + D_FO[1] * L_FO, EL[2] + D_FO[2] * L_FO];
const D_HAND = (() => { const v = [0.030, -0.975, -0.220]; const l = Math.hypot(...v); return v.map((c) => c / l); })();

// hand layout in the HAND FRAME of the right hand: x toward the thumb, y along the fingers, z = palm normal
export const HANDS = {
  wrist: WR, yAxis: D_HAND,
  fingers: [
    { name: 'index',  mcp: [0.0285, 0.0905, 0.0020], l1: 0.041, l2: 0.046, r0: 0.0088, sp: 0.10, curl: [0.30, 0.50] },
    { name: 'middle', mcp: [0.0095, 0.0925, 0.0030], l1: 0.046, l2: 0.049, r0: 0.0092, sp: 0.01, curl: [0.38, 0.62] },
    { name: 'ring',   mcp: [-0.0095, 0.0890, 0.0020], l1: 0.043, l2: 0.045, r0: 0.0085, sp: -0.09, curl: [0.46, 0.72] },
    { name: 'pinky',  mcp: [-0.0270, 0.0810, 0.0000], l1: 0.034, l2: 0.037, r0: 0.0075, sp: -0.20, curl: [0.55, 0.82] },
  ],
  thumb: { cmc: [0.0200, 0.0120, 0.0070], ip: [0.0415, 0.0620, 0.0210], tip: [0.0405, 0.0885, 0.0310], r0: 0.0108 },
};
// the hand frame as model-space unit vectors (right hand): X = toward thumb (forward), Y = fingers, Z = palm normal (inward)
export function handFrame() {
  const y = HANDS.yAxis;
  let x = [0, 0, -1];
  const d = x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
  x = [x[0] - d * y[0], x[1] - d * y[1], x[2] - d * y[2]];
  const l = Math.hypot(...x); x = x.map((c) => c / l);
  const z = [x[1] * y[2] - x[2] * y[1], x[2] * y[0] - x[0] * y[2], x[0] * y[1] - x[1] * y[0]];
  return { x, y: y.slice(), z };
}
const HF = handFrame();
export const handToModel = (p) => [
  WR[0] + HF.x[0] * p[0] + HF.y[0] * p[1] + HF.z[0] * p[2],
  WR[1] + HF.x[1] * p[0] + HF.y[1] * p[1] + HF.z[1] * p[2],
  WR[2] + HF.x[2] * p[0] + HF.y[2] * p[1] + HF.z[2] * p[2],
];
const mirrorV = (p) => [-p[0], p[1], p[2]];

// --- the bones -----------------------------------------------------------------------------------------------------
def('hips', null, 0, 0.930, 0);
def('spine', 'hips', 0, 1.050, 0);
def('chest', 'spine', 0, 1.220, 0);
def('neck', 'chest', 0, 1.455, 0.008);
def('head', 'neck', ...HEAD_PIVOT);
def('clavL', 'chest', -0.030, 1.425, -0.012);
def('clavR', 'chest', 0.030, 1.425, -0.012);
def('uarmL', 'clavL', -SH[0], SH[1], SH[2]);
def('farmL', 'uarmL', -EL[0], EL[1], EL[2]);
def('handL', 'farmL', -WR[0], WR[1], WR[2]);
def('uarmR', 'clavR', SH[0], SH[1], SH[2]);
def('farmR', 'uarmR', EL[0], EL[1], EL[2]);
def('handR', 'farmR', WR[0], WR[1], WR[2]);
def('thighL', 'hips', -0.095, 0.920, 0.000);
def('shinL', 'thighL', -0.095, 0.510, 0.004);
def('footL', 'shinL', -0.095, 0.095, 0.000);
def('thighR', 'hips', 0.095, 0.920, 0.000);
def('shinR', 'thighR', 0.095, 0.510, 0.004);
def('footR', 'shinR', 0.095, 0.095, 0.000);
def('eyeL', 'head', -EYE_C[0] + HEAD_PIVOT[0], EYE_C[1] + HEAD_PIVOT[1], EYE_C[2] + HEAD_PIVOT[2]);
def('eyeR', 'head', EYE_C[0] + HEAD_PIVOT[0], EYE_C[1] + HEAD_PIVOT[1], EYE_C[2] + HEAD_PIVOT[2]);
def('lidL', 'head', -EYE_C[0] + HEAD_PIVOT[0], EYE_C[1] + HEAD_PIVOT[1], EYE_C[2] + HEAD_PIVOT[2]);
def('lidR', 'head', EYE_C[0] + HEAD_PIVOT[0], EYE_C[1] + HEAD_PIVOT[1], EYE_C[2] + HEAD_PIVOT[2]);
// fingers: for each hand: thumb1, thumb2, index1, index2, middle1, ... pinky2
for (const side of ['R', 'L']) {
  const tm = (p) => (side === 'R' ? handToModel(p) : mirrorV(handToModel(p)));
  const hand = 'hand' + side;
  def('th1' + side, hand, ...tm(HANDS.thumb.cmc));
  def('th2' + side, 'th1' + side, ...tm(HANDS.thumb.ip));
  for (const f of HANDS.fingers) {
    const dx = Math.sin(f.sp), dy = Math.cos(f.sp);
    const pip = [f.mcp[0] + dx * f.l1, f.mcp[1] + dy * f.l1, f.mcp[2]];
    def(f.name + '1' + side, hand, ...tm(f.mcp));
    def(f.name + '2' + side, f.name + '1' + side, ...tm(pip));
  }
}
export const NB = BONES.length;
export const REST = new Float32Array(NB * 3);
BONES.forEach((b, i) => { REST[i * 3] = b.rest[0]; REST[i * 3 + 1] = b.rest[1]; REST[i * 3 + 2] = b.rest[2]; });

// rest-pose leg segment lengths
const dist3 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const L_THIGH = dist3(BONES[BI.thighR].rest, BONES[BI.shinR].rest);
const L_SHIN = dist3(BONES[BI.shinR].rest, BONES[BI.footR].rest);

// ------------------------------------------------------------------------------------------------------------------
// the pose
// ------------------------------------------------------------------------------------------------------------------
const nrm3 = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function slerp3(a, b, t) {
  const d = clamp(dot3(a, b), -1, 1), om = Math.acos(d);
  if (om < 1e-4) return nrm3([lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]);
  const s = Math.sin(om), wa = Math.sin((1 - t) * om) / s, wb = Math.sin(t * om) / s;
  return [a[0] * wa + b[0] * wb, a[1] * wa + b[1] * wb, a[2] * wa + b[2] * wb];
}
const easeIO = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

// raised-arm target (right arm, "palm open toward the sky"): directions in the clavicle frame
const U1 = nrm3([0.80, 0.30, -0.45]);
const F1 = nrm3([0.52, 0.76, -0.38]);
const H1 = nrm3([0.60, 0.62, -0.50]);
const PALM1 = nrm3([0.10, 0.92, -0.25]);              // desired palm normal at full raise

export class Pose {
  constructor() {
    this.L = new Float64Array(NB * 9);   // local rotations
    this.R = new Float64Array(NB * 9);   // world rotations
    this.P = new Float64Array(NB * 3);   // world joint positions
    this.T0 = [0, 0, 0];                 // root translation
    this.skin = new Float32Array(NB * 12);
    this.caps = new Float32Array(8 * 3 * 4);   // collision proxies: 3 vec4 each
    this.headR = new Float64Array(9);
    this.headP = [0, 0, 0];
    this.blink = 0;
    this._t = [0, 1, 2, 3, 4, 5].map(() => new Float64Array(9));
    this._fu = new Float64Array(9); this._ff = new Float64Array(9); this._fh = new Float64Array(9);
    this._f0 = new Float64Array(9);
    this._armTmp = [new Float64Array(9), new Float64Array(9), new Float64Array(9)];
    this._mm = new Float64Array(9);
    this._lg = { Rt: new Float64Array(9), Rs: new Float64Array(9), Rf: new Float64Array(9), tmp: new Float64Array(9), tmp2: new Float64Array(9) };
    this._m3a = new Float64Array(9);
    // rest frames for the aim approach F(dir0, pole0)
    this._r0u = mFrame(D_UP[0], D_UP[1], D_UP[2], 0, 0, -1, new Float64Array(9));
    this._r0f = mFrame(D_FO[0], D_FO[1], D_FO[2], 0, 0, -1, new Float64Array(9));
    this._r0h = mFrame(D_HAND[0], D_HAND[1], D_HAND[2], 0, 0, -1, new Float64Array(9));
    this._r0leg = mFrame(0, -1, 0.0098, 0, 0, -1, new Float64Array(9));
    this._legFrames = { thigh: mFrame(0, -(0.92 - 0.51), 0.004, 0, 0, -1, new Float64Array(9)), shin: mFrame(0, -(0.51 - 0.095), -0.004, 0, 0, -1, new Float64Array(9)) };
    for (let i = 0; i < NB; i++) mIdent(this.L.subarray(i * 9, i * 9 + 9));
    this._fixedRoot = true;
  }
  _setL(i, m) { const o = this.L, k = i * 9; for (let j = 0; j < 9; j++) o[k + j] = m[j]; }
  _loc(i) { return this.L.subarray(i * 9, i * 9 + 9); }
  _wr(i) { return this.R.subarray(i * 9, i * 9 + 9); }

  /** One arm (computed as a RIGHT arm; the caller mirrors for the left). Writes local rotations of uarm, farm, hand into out[0..2]. */
  _armRot(A, relaxed, out, pf) {
    const [tu, tf, th] = out;
    const e1 = easeIO(A), e2 = easeIO((A - 0.10) / 0.90), e3 = easeIO((A - 0.18) / 0.82);
    // upper arm direction: slerp toward the raised direction with an outward bulge so the arm opens sideways first
    let u = slerp3([D_UP[0] + relaxed.ux, D_UP[1], D_UP[2] + relaxed.uz], U1, e1);
    const bulge = Math.sin(Math.PI * e1) * 0.22;
    u = nrm3([u[0] + bulge, u[1], u[2] - bulge * 0.2]);
    const f = slerp3([D_FO[0] + relaxed.fx, D_FO[1], D_FO[2] + relaxed.fz], F1, e2);
    let hd = slerp3([D_HAND[0] + relaxed.fx, D_HAND[1], D_HAND[2] + relaxed.fz], H1, e3);
    // frames (pole = forward baseline)
    const Fu = mFrame(u[0], u[1], u[2], 0, 0, -1, this._fu); const Fw_u = mMul(Fu, mTrans(this._r0u, this._f0), tu);
    const Ff = mFrame(f[0], f[1], f[2], 0, 0, -1, this._fu); const Fw_f = mMul(Ff, mTrans(this._r0f, this._f0), this._t[4]);
    // hand: baseline frame then a roll about its own axis to bring the palm to face the target normal
    const Fh = mFrame(hd[0], hd[1], hd[2], 0, 0, -1, this._fh);
    // baseline palm normal of this frame = (thumb x fingers) = col1 x col0
    const th0 = [Fh[1], Fh[4], Fh[7]], fi0 = [Fh[0], Fh[3], Fh[6]];
    const palmBase = cross3(th0, fi0);
    // target normal orthogonalised to the finger axis
    const d = dot3(PALM1, fi0); const pt = nrm3([PALM1[0] - d * fi0[0], PALM1[1] - d * fi0[1], PALM1[2] - d * fi0[2]]);
    const roll = Math.atan2(dot3(cross3(palmBase, pt), fi0), dot3(palmBase, pt));
    const Rr = mAxis(fi0[0], fi0[1], fi0[2], roll * e3, this._t[5]);
    const Fhr = mMul(Rr, Fh, this._t[3]);
    const Fw_h = mMul(Fhr, mTrans(this._r0h, this._f0), this._t[2]);
    // local rotations: tu = Fw_u (in the clavicle frame); farm = Fw_u^T Fw_f; hand = Fw_f^T Fw_h
    mCopy(Fw_u, tu);
    mMul(mTrans(Fw_u, this._f0), Fw_f, tf);
    mMul(mTrans(Fw_f, this._f0), Fw_h, th);
  }

  /** p: { t, lean, breath, headYaw, headPitch, armRaise, windK, windDirX, windDirZ, eye, ground(x,z) } */
  update(p) {
    const { L, R, P } = this;
    const [a0, a1, a2, a3] = this._t;
    const t = p.t, lean = clamp(p.lean || 0, 0, 1), breath = p.breath || 0;
    const wk = clamp(p.windK || 0, 0, 1);
    const A = clamp(p.armRaise || 0, 0, 1);
    for (let i = 0; i < NB; i++) mIdent(this._loc(i));

    // ---- idle weight shift / sway (deterministic and slow). Bracing (lean) and storm wind reduce the idle and add buffeting.
    const calm = 1 - 0.55 * lean;
    const sw = (0.55 * Math.sin(t * 0.58 + 0.4) + 0.45 * Math.sin(t * 0.331 + 2.0)) * calm;
    const g1 = fbm1(t * 0.55 + 11.0) * wk, g2 = fbm1(t * 0.83 + 3.0) * wk;

    // ---- pelvis (root)
    const hipsY = 0.9285 - 0.034 * lean - 0.0035 * Math.abs(sw);
    // contrapposto: the weight rests on the left leg (hips shifted over it, the free hip dropped); it fades as the body braces into the wind
    const stance = (1 - lean) * (1 - 0.5 * wk);
    const hipsX = 0.014 * sw + 0.006 * g2 - 0.024 * stance;
    const hipsZ = 0.010 + 0.030 * lean;
    const hipTwist = 0.030 * Math.sin(t * 0.27 + 1.1) * calm;
    const hipRoll = 0.020 * sw - 0.045 * stance;
    mRotZ(hipRoll, a0); mRotY(hipTwist, a1); mMul(a0, a1, a2);
    mRotX(-0.07 * lean, a0); mMul(a2, a0, a1);
    mCopy(a1, this._loc(0));
    this.T0[0] = hipsX; this.T0[1] = hipsY - BONES[0].rest[1]; this.T0[2] = hipsZ;
    // world transform of the root
    mCopy(a1, this._wr(0));
    P[0] = BONES[0].rest[0] + this.T0[0]; P[1] = BONES[0].rest[1] + this.T0[1]; P[2] = BONES[0].rest[2] + this.T0[2];

    // ---- spine / chest
    const tilt = 0.245 * lean;                                  // ~14 deg at full lean, shared by spine and chest
    mRotX(-tilt * 0.45 - 0.02 * g1, a0);
    mRotY(-hipTwist * 0.8 + 0.020 * Math.sin(t * 0.21 + 4.0), a1); mMul(a1, a0, a2);
    mRotZ(-hipRoll * 1.2 + 0.012 * g1, a0); mMul(a0, a2, a1);
    mCopy(a1, this._loc(BI.spine));
    mRotX(-tilt * 0.55 - 0.010 * breath, a0);
    mRotY(0.018 * Math.sin(t * 0.17 + 0.5), a1); mMul(a1, a0, a2);
    mRotZ(0.010 * g2, a0); mMul(a0, a2, a1);
    mCopy(a1, this._loc(BI.chest));

    // ---- shoulders (clavicles): lift with the raised right arm, breathe
    const lift = easeIO(A);
    mRotZ(0.20 * lift + 0.012 * breath, a0); mCopy(a0, this._loc(BI.clavR));     // + about z lifts the right shoulder
    mRotZ(-0.012 * breath, a0); mCopy(a0, this._loc(BI.clavL));

    // ---- head and neck: the neck/head compensate the forward lean so the gaze stays level; micro-motion; buffeting
    const hp = p.headPitch || 0, hy = p.headYaw || 0;
    const microY = 0.020 * n1(t * 0.47 + 5.0) + 0.012 * n1(t * 1.3 + 1.0);
    const microP = 0.016 * n1(t * 0.39 + 9.0) + 0.010 * n1(t * 1.1 + 4.0);
    const buffet = 0.030 * fbm1(t * 1.6 + 21.0) * wk;
    const compensate = 0.80 * tilt + 0.07 * lean;
    mRotX(hp * 0.35 + compensate * 0.45, a0); mRotY(hy * 0.4 + microY * 0.4, a1); mMul(a1, a0, a2);
    mRotZ(0.01 * sw + buffet * 0.5, a0); mMul(a0, a2, a1);
    mCopy(a1, this._loc(BI.neck));
    mRotX(hp * 0.65 + compensate * 0.55 + microP, a0); mRotY(hy * 0.6 + microY * 0.6, a1); mMul(a1, a0, a2);
    mRotZ(0.008 * sw + buffet * 0.6, a0); mMul(a0, a2, a1);
    mCopy(a1, this._loc(BI.head));

    // ---- eyes and lids
    const gx = 0.020 * n1(t * 0.9 + 2.2), gy = 0.015 * n1(t * 0.8 + 8.7);
    const lookUp = 0.10 * clamp(hp, 0, 1);
    for (const e of [BI.eyeL, BI.eyeR]) { mRotX(lookUp + gy, a0); mRotY(gx, a1); mMul(a1, a0, a2); mCopy(a2, this._loc(e)); }
    const slot = Math.floor(t / 3.4), tt = t - slot * 3.4, bt = 0.35 + 2.6 * h1(slot * 1.7 + 3.0);
    let blink = 0;
    { const u = (tt - bt) / 0.17; if (u > 0 && u < 1) blink = u < 0.38 ? easeIO(u / 0.38) : 1 - easeIO((u - 0.38) / 0.62); }
    if (h1(slot * 3.1 + 9.0) > 0.80) { const u = (tt - bt - 0.30) / 0.15; if (u > 0 && u < 1) blink = Math.max(blink, u < 0.4 ? easeIO(u / 0.4) : 1 - easeIO((u - 0.4) / 0.6)); }
    this.blink = blink;
    const lid = -0.95 * blink + 0.10 * clamp(hp, 0, 1) - 0.03 * clamp(-hp, 0, 1);   // upper-lid rotation about the eye centre (negative = closing)
    mRotX(lid, a0); mCopy(a0, this._loc(BI.lidL)); mCopy(a0, this._loc(BI.lidR));

    // ---- arms (computed as a right arm; the left is the mirror image)
    // each _armRot call overwrites the shared temporaries, so copy results right away
    const armTmp = this._armTmp;
    this._armRot(A, { ux: 0.01 * Math.sin(t * 0.41) + 0.02 * g1, uz: 0.015 * breath, fx: 0.0, fz: 0.02 * g2 }, armTmp);
    this._setL(BI.uarmR, armTmp[0]); this._setL(BI.farmR, armTmp[1]); this._setL(BI.handR, armTmp[2]);
    this._armRot(0, { ux: 0.012 * Math.sin(t * 0.37 + 2.0) - 0.02 * g2, uz: -0.015 * breath + 0.02 * g1, fx: 0.0, fz: -0.02 * g1 }, armTmp);
    const mm = this._mm;
    this._setL(BI.uarmL, mMirror(armTmp[0], mm)); this._setL(BI.farmL, mMirror(armTmp[1], mm)); this._setL(BI.handL, mMirror(armTmp[2], mm));

    // ---- fingers
    this._fingers(A, t, wk, lean);

    // ---- legs (2-bone IK to planted feet). Hips (root) world transform is already known.
    const footX = 0.103 + 0.038 * lean;
    const ground = p.ground;
    const gyL = ground ? ground(-footX, 0.025) : 0, gyR = ground ? ground(footX, -0.050) : 0;
    this._leg('L', -footX, 0.095 + gyL, 0.025 + 0.012 * lean, 0.11 + 0.10 * lean);
    this._leg('R', footX, 0.095 + gyR, -0.050 - 0.010 * lean, -(0.13 + 0.10 * lean));

    // ---- forward kinematics
    for (let i = 1; i < NB; i++) {
      const b = BONES[i], pi = b.parent;
      mMul(this._wr(pi), this._loc(i), this._wr(i));
      const pr = this._wr(pi), pb = BONES[pi];
      const ox = b.rest[0] - pb.rest[0], oy = b.rest[1] - pb.rest[1], oz = b.rest[2] - pb.rest[2];
      P[i * 3] = P[pi * 3] + pr[0] * ox + pr[1] * oy + pr[2] * oz;
      P[i * 3 + 1] = P[pi * 3 + 1] + pr[3] * ox + pr[4] * oy + pr[5] * oz;
      P[i * 3 + 2] = P[pi * 3 + 2] + pr[6] * ox + pr[7] * oy + pr[8] * oz;
    }
    // ---- skin matrices  M = [R | P - R * rest]
    const S = this.skin;
    for (let i = 0; i < NB; i++) {
      const r = this._wr(i);
      let m0 = r[0], m1 = r[1], m2 = r[2], m3 = r[3], m4 = r[4], m5 = r[5], m6 = r[6], m7 = r[7], m8 = r[8];
      if (i === BI.chest) {                       // breathing: scale the rib cage a little (in its own frame)
        const sy = 1 + 0.006 * breath, sz = 1 + 0.016 * breath;
        m1 *= sy; m4 *= sy; m7 *= sy; m2 *= sz; m5 *= sz; m8 *= sz;
      }
      const rx = REST[i * 3], ry = REST[i * 3 + 1], rz = REST[i * 3 + 2], k = i * 12;
      S[k] = m0; S[k + 1] = m1; S[k + 2] = m2; S[k + 3] = P[i * 3] - (m0 * rx + m1 * ry + m2 * rz);
      S[k + 4] = m3; S[k + 5] = m4; S[k + 6] = m5; S[k + 7] = P[i * 3 + 1] - (m3 * rx + m4 * ry + m5 * rz);
      S[k + 8] = m6; S[k + 9] = m7; S[k + 10] = m8; S[k + 11] = P[i * 3 + 2] - (m6 * rx + m7 * ry + m8 * rz);
    }
    // head frame (for face shading)
    mCopy(this._wr(BI.head), this.headR);
    this.headP[0] = P[BI.head * 3]; this.headP[1] = P[BI.head * 3 + 1]; this.headP[2] = P[BI.head * 3 + 2];
    this._caps();
    return this;
  }

  _leg(side, ax, ay, az, footYaw) {
    const sg = side === 'L' ? -1 : 1;
    const iT = BI['thigh' + side], iS = BI['shin' + side], iF = BI['foot' + side];
    const Rh = this._wr(0), Ph = this.P;
    const rest = BONES[iT].rest, rh = BONES[0].rest;
    const ox = rest[0] - rh[0], oy = rest[1] - rh[1], oz = rest[2] - rh[2];
    const H = [Ph[0] + Rh[0] * ox + Rh[1] * oy + Rh[2] * oz, Ph[1] + Rh[3] * ox + Rh[4] * oy + Rh[5] * oz, Ph[2] + Rh[6] * ox + Rh[7] * oy + Rh[8] * oz];
    const L1 = L_THIGH, L2 = L_SHIN;
    let d = [ax - H[0], ay - H[1], az - H[2]];
    let dl = Math.hypot(d[0], d[1], d[2]);
    const maxL = (L1 + L2) * 0.9995;
    if (dl > maxL) { dl = maxL; }
    const a = nrm3(d);
    const cosA = clamp((L1 * L1 + dl * dl - L2 * L2) / (2 * L1 * dl), -1, 1), alpha = Math.acos(cosA);
    const pole0 = [sg * 0.16 + 0.12 * Math.sin(footYaw) , 0, -1];
    const dp = dot3(pole0, a), pp = nrm3([pole0[0] - dp * a[0], pole0[1] - dp * a[1], pole0[2] - dp * a[2]]);
    const K = [H[0] + a[0] * L1 * Math.cos(alpha) + pp[0] * L1 * Math.sin(alpha), H[1] + a[1] * L1 * Math.cos(alpha) + pp[1] * L1 * Math.sin(alpha), H[2] + a[2] * L1 * Math.cos(alpha) + pp[2] * L1 * Math.sin(alpha)];
    const aT = nrm3([K[0] - H[0], K[1] - H[1], K[2] - H[2]]);
    const Af = [H[0] + a[0] * dl, H[1] + a[1] * dl, H[2] + a[2] * dl];
    const aS = nrm3([Af[0] - K[0], Af[1] - K[1], Af[2] - K[2]]);
    const [t0, t1, t2] = this._t;
    // world frames relative to rest
    const rT = this._legFrames.thigh, rS = this._legFrames.shin;
    const { Rt, Rs, Rf, tmp, tmp2 } = this._lg;
    mFrame(aT[0], aT[1], aT[2], pp[0], pp[1], pp[2], tmp); mMul(tmp, mTrans(rT, tmp2), Rt);
    mFrame(aS[0], aS[1], aS[2], pp[0], pp[1], pp[2], tmp); mMul(tmp, mTrans(rS, tmp2), Rs);
    // the rest frames use pole (0,0,-1); the pose pole pp differs slightly -> that is the knee twist we want
    mRotY(footYaw, tmp); mCopy(tmp, Rf);
    // local rotations
    mMul(mTrans(Rh, tmp2), Rt, this._loc(iT));
    mMul(mTrans(Rt, tmp2), Rs, this._loc(iS));
    mMul(mTrans(Rs, tmp2), Rf, this._loc(iF));
  }

  _fingers(A, t, wk, lean) {
    const hx = HF.x, hz = HF.z;
    const [a0, a1, a2] = this._t;
    const rel = 1 - A;
    const e = easeIO(A);
    const names = ['index', 'middle', 'ring', 'pinky'];
    for (const side of ['R', 'L']) {
      const wob = side === 'R' ? 0 : 1.7;
      for (let k = 0; k < 4; k++) {
        const f = HANDS.fingers[k];
        const c1 = lerp(f.curl[0] * (0.92 + 0.08 * Math.sin(t * 0.7 + k + wob)), 0.10 + 0.04 * k, e);
        const c2 = lerp(f.curl[1] * (0.92 + 0.08 * Math.sin(t * 0.9 + k * 1.3 + wob)), 0.16 + 0.05 * k, e);
        const spread = lerp(0.0, f.sp * 0.9 + 0.04 * (k === 3 ? -1 : 0), e);
        const i1 = BI[names[k] + '1' + side], i2 = BI[names[k] + '2' + side];
        mAxis(hx[0], hx[1], hx[2], c1, a0); mAxis(hz[0], hz[1], hz[2], spread, a1); mMul(a0, a1, a2);
        this._setL(i1, side === 'L' ? mMirror(a2, this._m3a) : a2);
        mAxis(hx[0], hx[1], hx[2], c2, a0);
        this._setL(i2, side === 'L' ? mMirror(a0, this._m3a) : a0);
      }
      // thumb
      const ab = lerp(0.18, 0.55, e), cu = lerp(0.20, 0.05, e);
      const tx = nrm3(cross3(hz, [0.42, 0.86, 0.29]));            // axis in the palm plane, perpendicular to the thumb direction
      mAxis(tx[0], tx[1], tx[2], -ab * 0.5, a0); mAxis(hx[0], hx[1], hx[2], cu, a1); mMul(a0, a1, a2);
      this._setL(BI['th1' + side], side === 'L' ? mMirror(a2, this._m3a) : a2);
      mAxis(hx[0], hx[1], hx[2], 0.20 * rel + 0.05, a0);
      this._setL(BI['th2' + side], side === 'L' ? mMirror(a0, this._m3a) : a0);
    }
  }

  /** Collision proxies in model space (3 vec4 each): [a.xyz, ra], [b.xyz, rb], [sx, sz, 0, 0]. */
  _caps() {
    const c = this.caps, P = this.P;
    const set = (i, ax, ay, az, ra, bx, by, bz, rb, sx, sz) => {
      const k = i * 12;
      c[k] = ax; c[k + 1] = ay; c[k + 2] = az; c[k + 3] = ra; c[k + 4] = bx; c[k + 5] = by; c[k + 6] = bz; c[k + 7] = rb; c[k + 8] = sx; c[k + 9] = sz; c[k + 10] = 0; c[k + 11] = 0;
    };
    const p = (b) => [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]];
    const hips = p(0), neck = p(BI.neck), head = p(BI.head);
    // torso column: pelvis -> shoulders (an ellipse in plan: wider than deep)
    set(0, hips[0], hips[1] - 0.02, hips[2], 0.115, neck[0], neck[1] - 0.03, neck[2], 0.105, 1.55, 1.0);
    const tL = p(BI.thighL), sL = p(BI.shinL), fL = p(BI.footL), tR = p(BI.thighR), sR = p(BI.shinR), fR = p(BI.footR);
    set(1, tL[0], tL[1], tL[2], 0.098, sL[0], sL[1], sL[2], 0.070, 1, 1);
    set(2, sL[0], sL[1], sL[2], 0.070, fL[0], fL[1] + 0.05, fL[2], 0.052, 1, 1);
    set(3, tR[0], tR[1], tR[2], 0.098, sR[0], sR[1], sR[2], 0.070, 1, 1);
    set(4, sR[0], sR[1], sR[2], 0.070, fR[0], fR[1] + 0.05, fR[2], 0.052, 1, 1);
    // head: an upright ellipsoid (capsule of two points), neck column
    const hr = this.headR;
    const up = [hr[1], hr[4], hr[7]], fw = [hr[2], hr[5], hr[8]];
    set(5, head[0] + up[0] * 0.035 + fw[0] * 0.0, head[1] + up[1] * 0.035, head[2] + up[2] * 0.035 + fw[2] * 0.0, 0.092, head[0] + up[0] * 0.085, head[1] + up[1] * 0.085, head[2] + up[2] * 0.085, 0.086, 0.92, 1.02);
    set(6, neck[0], neck[1] - 0.02, neck[2], 0.062, head[0], head[1] - 0.01, head[2], 0.058, 1, 1);
  }
}
