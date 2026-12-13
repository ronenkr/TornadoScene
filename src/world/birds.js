// BIRDS: swallows, starling murmurations, crows and geese.
// Everything is an instanced, vertex-animated silhouette whose position is an ANALYTIC function of film time
// (flock centre on a spline-like route + curl-style deformation of the flock cloud + per-bird jitter), so any
// seek reproduces the same sky. Birds are drawn in ctx.overlay (alpha, manual depth test, own haze) so tiny
// birds get true coverage-alpha instead of aliasing, and are lit with the shared sun/ambient/lightning model.
//   public: new BirdsModule(ctx); update(state, dt); setQuality(q); dispose()
//   state read: state.t, state.birds (activity), state.cam, state.subject.pos, state.fog, state.sky
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { createTimeline } from '../core/timeline.js';
import { createState } from '../core/state.js';
import { STORM } from './layout.js';
import { terrainHeight } from './terrain_height.js';
import { mulberry32, clamp } from '../core/math.js';

// ------------------------------------------------------------------------------------------------
// Species. All geometry is authored for a wingspan of 1.0 and scaled by `span` metres in the shader.
// ------------------------------------------------------------------------------------------------
const SPECIES = {
  swallow: {
    kind: 0, span: 0.33, count: 14,
    body: [0.52, 0.060, 0.062], profile: [[0, 0.0], [0.05, 0.38], [0.14, 0.62], [0.32, 0.95], [0.5, 1.0], [0.72, 0.68], [0.92, 0.26], [1, 0.12]],
    beak: [0.035, 0.022], tail: { type: 'fork', len: 0.36, w: 0.085, notch: 0.50 },
    wing: { rootChord: 0.21, tipChord: 0.018, sweep: 0.20, lePos: 0.07, tipPow: 0.55, nSpan: 6 },
    top: [0.010, 0.014, 0.034], belly: [0.34, 0.27, 0.19], wingUnder: [0.10, 0.085, 0.07], flapHz: 6.5, amp: 0.85, kind_trans: 0.55,
  },
  starling: {
    kind: 1, span: 0.80, count: 3300,
    body: [0.50, 0.075, 0.07], profile: [[0, 0.0], [0.45, 1.0], [1, 0.15]],
    beak: null, tail: { type: 'wedge', len: 0.22, w: 0.10 },
    wing: { rootChord: 0.24, tipChord: 0.05, sweep: 0.12, lePos: 0.06, tipPow: 0.7, nSpan: 2 },
    top: [0.035, 0.032, 0.030], belly: [0.065, 0.058, 0.050], wingUnder: [0.060, 0.055, 0.050], flapHz: 11.0, amp: 0.95, kind_trans: 0.45,
  },
  crow: {
    kind: 2, span: 0.95, count: 8,
    body: [0.50, 0.082, 0.082], profile: [[0, 0.0], [0.03, 0.34], [0.10, 0.62], [0.17, 0.52], [0.28, 0.80], [0.48, 1.0], [0.70, 0.72], [0.9, 0.36], [1, 0.2]],
    beak: [0.095, 0.045], tail: { type: 'wedge', len: 0.30, w: 0.16 },
    wing: { rootChord: 0.30, tipChord: 0.10, sweep: 0.06, lePos: 0.09, tipPow: 1.6, nSpan: 6 },
    top: [0.010, 0.011, 0.014], belly: [0.020, 0.021, 0.024], wingUnder: [0.030, 0.03, 0.034], flapHz: 3.4, amp: 0.75, kind_trans: 0.35,
  },
  goose: {
    kind: 3, span: 2.2, count: 26,
    body: [0.46, 0.060, 0.062], profile: [[0, 0.0], [0.02, 0.25], [0.07, 0.30], [0.22, 0.27], [0.34, 0.5], [0.5, 1.0], [0.75, 0.8], [0.92, 0.4], [1, 0.2]],
    beak: [0.05, 0.022], tail: { type: 'wedge', len: 0.14, w: 0.09 },
    wing: { rootChord: 0.15, tipChord: 0.05, sweep: 0.14, lePos: 0.05, tipPow: 1.4, nSpan: 4 },
    top: [0.12, 0.10, 0.085], belly: [0.45, 0.42, 0.38], wingUnder: [0.30, 0.28, 0.25], flapHz: 2.6, amp: 0.7, kind_trans: 0.3,
  },
};

// ------------------------------------------------------------------------------------------------
// Geometry: non-indexed triangles. Attributes: position (rest pose, +z = forward, +y = up, +x = left, span = 1),
//   aNrm (rest normal), aInfo = (part, u, v, tone):  part 0 body, 1 wing, 2 tail, 3 beak;  u = 0 root..1 tip,
//   v = 0 leading..1 trailing edge;  tone = 0 back .. 1 belly (body) .
// ------------------------------------------------------------------------------------------------
function buildBirdGeometry(spec, lite) {
  const P = [], N = [], I = [];
  const V = (p, n, part, u = 0, v = 0, tone = 0) => ({ p, n, part, u, v, tone });
  const tri = (a, b, c) => {
    for (const q of [a, b, c]) { P.push(q.p[0], q.p[1], q.p[2]); N.push(q.n[0], q.n[1], q.n[2]); I.push(q.part, q.u, q.v, q.tone); }
  };
  const quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  const norm = (x, y, z) => { const l = Math.hypot(x, y, z) || 1; return [x / l, y / l, z / l]; };
  const [L, W, H] = spec.body;
  const prof = spec.profile;
  const rprof = (s) => {
    for (let i = 0; i < prof.length - 1; i++) {
      if (s <= prof[i + 1][0]) { const f = (s - prof[i][0]) / (prof[i + 1][0] - prof[i][0] || 1); return prof[i][1] + (prof[i + 1][1] - prof[i][1]) * f; }
    }
    return prof[prof.length - 1][1];
  };
  // ---- body (lathe)
  const rings = lite ? [0, 0.45, 1] : [0, 0.05, 0.14, 0.26, 0.4, 0.55, 0.72, 0.88, 1];
  const radial = lite ? 3 : 8;
  const ringV = (s, j) => {
    const a = (j / radial) * Math.PI * 2 + (lite ? Math.PI / 2 : 0);
    const r = rprof(s);
    const ca = Math.cos(a), sa = Math.sin(a);
    return V([W * r * ca, H * r * sa, L * (0.5 - s)], norm(ca * H, sa * W, 0.15), 0, 0, 0.5 - 0.5 * sa);
  };
  for (let i = 0; i < rings.length - 1; i++) {
    for (let j = 0; j < radial; j++) {
      const a = ringV(rings[i], j), b = ringV(rings[i], j + 1), c = ringV(rings[i + 1], j + 1), d = ringV(rings[i + 1], j);
      if (i === 0) tri(a, d, c); else quad(a, d, c, b);
    }
  }
  // ---- beak
  if (spec.beak) {
    const [bl, bw] = spec.beak, z0 = L * 0.5 - 0.005;
    const tip = V([0, -0.004, z0 + bl], [0, 0.3, 1], 3);
    const l = V([bw * 0.5, 0, z0], [0.7, 0.4, 0.2], 3), r = V([-bw * 0.5, 0, z0], [-0.7, 0.4, 0.2], 3);
    const up = V([0, bw * 0.45, z0], [0, 1, 0.2], 3), dn = V([0, -bw * 0.4, z0], [0, -1, 0.2], 3);
    tri(tip, l, up); tri(tip, up, r); tri(tip, r, dn); tri(tip, dn, l);
  }
  // ---- wings
  const w = spec.wing, nS = w.nSpan, nC = lite ? 1 : 2;
  const rootX = W * 0.55, half = 0.5;
  for (const side of [1, -1]) {
    const grid = [];
    for (let i = 0; i <= nS; i++) {
      const u = i / nS, row = [];
      const chord = w.rootChord + (w.tipChord - w.rootChord) * Math.pow(u, w.tipPow);
      const zle = L * w.lePos - w.sweep * Math.pow(u, 1.25) + 0.02;
      for (let j = 0; j <= nC; j++) {
        const v = j / nC;
        const camber = 0.012 * Math.sin(v * Math.PI) * (1 - u);
        row.push(V([side * (rootX + u * (half - rootX)), camber, zle - v * chord], [0, 1, 0], 1, u, v, 0));
      }
      grid.push(row);
    }
    for (let i = 0; i < nS; i++) for (let j = 0; j < nC; j++) {
      const a = grid[i][j], b = grid[i + 1][j], c = grid[i + 1][j + 1], d = grid[i][j + 1];
      if (side > 0) quad(a, b, c, d); else quad(a, d, c, b);
    }
  }
  // ---- tail
  const t = spec.tail, tz = -L * 0.5 + 0.02;
  const tv = (x, z) => V([x, 0, z], [0, 1, 0], 2, 0, 0, 0);
  if (t.type === 'fork') {
    const rl = tv(t.w, tz), rr = tv(-t.w, tz), tl = tv(t.w * 1.15, tz - t.len), trr = tv(-t.w * 1.15, tz - t.len), nt = tv(0, tz - t.len * t.notch), rc = tv(0, tz + 0.02);
    tri(rl, tl, nt); tri(rr, nt, trr); tri(rl, nt, rc); tri(rc, nt, rr);
  } else {
    const rl = tv(t.w * 0.55, tz), rr = tv(-t.w * 0.55, tz), ml = tv(t.w, tz - t.len * 0.65), mr = tv(-t.w, tz - t.len * 0.65), tip = tv(0, tz - t.len);
    tri(rl, ml, rr); tri(rr, ml, mr); tri(ml, tip, mr);
    if (!lite) { const tl = tv(t.w * 0.75, tz - t.len * 0.92), trr = tv(-t.w * 0.75, tz - t.len * 0.92); tri(ml, tl, tip); tri(mr, tip, trr); }
  }
  return { pos: new Float32Array(P), nrm: new Float32Array(N), info: new Float32Array(I), verts: P.length / 3 };
}

// ------------------------------------------------------------------------------------------------
// Flight tables (film-time choreography). Compass headings: 0 = N, 90 = E, 180 = S, 270 = W.
// STORM.travel points toward the SSW; birds flee along it (psi ~ 201 deg).
// ------------------------------------------------------------------------------------------------
const DEG = Math.PI / 180;
const PSI_FLEE = Math.atan2(STORM.travel.x, -STORM.travel.z);            // compass heading of the storm's travel (SSW)
const hdOf = (psi) => [Math.sin(psi), -Math.cos(psi)];
// Route flocks and geese are ANCHORED TO THE FILM CAMERAS: at film time `tp` the flock centre is `dist` m in front of the
// camera (horizontal view direction), `lat` m to its right and `alt` m above the terrain; the launch time is tp - lead.
// (mode 0 = a wheeling loop flock around a fixed centre; mode 1 = route flight.) `end` = fade-out time, R = flock radius (m),
// elong/flat = stretch along the flight direction / vertical squash, mean = meander amplitude, share = relative bird count.
const FLOCKS = [
  { mode: 0, T: -20, ox: -150, oz: -250, orad: 150, om: 0.07, alt: 48, R: 16, end: 78, elong: 1.8, flat: 0.45, share: 90 },
  // 'profile' shot (44-68): the camera looks east, the exodus streams south (left -> right) across the stormy sky
  { mode: 1, tp: 49.0, lead: 14, dist: 130, lat: -25, alt: 19, v0: 9, v1: 15, psi: PSI_FLEE - 10 * DEG, R: 15, mean: 16, end: 92, elong: 2.4, flat: 0.42, share: 420 },
  { mode: 1, tp: 52.5, lead: 14, dist: 90, lat: 15, alt: 15, v0: 9, v1: 16, psi: PSI_FLEE + 5 * DEG, R: 17, mean: 20, end: 96, elong: 2.3, flat: 0.40, share: 560 },
  { mode: 1, tp: 56.0, lead: 13, dist: 150, lat: -15, alt: 22, v0: 9, v1: 17, psi: PSI_FLEE - 4 * DEG, R: 19, mean: 24, end: 98, elong: 2.3, flat: 0.45, share: 700 },
  { mode: 1, tp: 59.5, lead: 13, dist: 75, lat: 18, alt: 12, v0: 10, v1: 19, psi: PSI_FLEE + 9 * DEG, R: 16, mean: 14, end: 100, elong: 2.2, flat: 0.40, share: 560 },
  { mode: 1, tp: 63.0, lead: 12, dist: 125, lat: -8, alt: 19, v0: 10, v1: 20, psi: PSI_FLEE - 8 * DEG, R: 20, mean: 22, end: 104, elong: 2.2, flat: 0.42, share: 600 },
  { mode: 1, tp: 66.5, lead: 12, dist: 95, lat: 20, alt: 14, v0: 10, v1: 21, psi: PSI_FLEE + 2 * DEG, R: 14, mean: 12, end: 106, elong: 2.3, flat: 0.40, share: 420 },
  // 'valley' shot (68-90): camera looks north, flocks stream toward and over it, ever bigger
  { mode: 1, tp: 71.0, lead: 14, dist: 170, lat: 35, alt: 26, v0: 11, v1: 21, psi: PSI_FLEE + 4 * DEG, R: 22, mean: 24, end: 108, elong: 2.2, flat: 0.40, share: 560 },
  { mode: 1, tp: 76.0, lead: 14, dist: 200, lat: -60, alt: 40, v0: 11, v1: 22, psi: PSI_FLEE - 6 * DEG, R: 26, mean: 30, end: 110, elong: 2.1, flat: 0.40, share: 520 },
  { mode: 1, tp: 82.0, lead: 14, dist: 130, lat: 20, alt: 34, v0: 11, v1: 22, psi: PSI_FLEE + 7 * DEG, R: 20, mean: 20, end: 112, elong: 2.2, flat: 0.40, share: 360 },
  { mode: 1, tp: 93.0, lead: 12, dist: 110, lat: -15, alt: 36, v0: 12, v1: 22, psi: PSI_FLEE - 2 * DEG, R: 16, mean: 14, end: 112, elong: 2.2, flat: 0.40, share: 150 },
  // the few that come back after the storm (the 'after' shot, 222+): heading back north-east
  { mode: 1, tp: 234.5, lead: 14, dist: 55, lat: 8, alt: 9, v0: 10, v1: 11, psi: PSI_FLEE + Math.PI + 4 * DEG, R: 12, mean: 8, end: 262, elong: 1.8, flat: 0.45, share: 520 },
];
const NFLK = FLOCKS.length;
// geese V formations (same anchoring; v = ground speed m/s, n = birds)
const VEES = [
  { tp: 47.0, lead: 20, dist: 260, lat: -70, alt: 42, v: 17, psi: PSI_FLEE + 12 * DEG, end: 100, n: 15 },
  { tp: 224.5, lead: 20, dist: 300, lat: 40, alt: 40, v: 15, psi: PSI_FLEE + Math.PI - 6 * DEG, end: 262, n: 11 },
];
// hero swallow skims in front of the opening lens: film time at closest approach, distance ahead of the lens, side of travel
// (+1 right-to-left), height above the lens, speed, swerve amplitude, approach angle (deg, + = toward the lens)
const HEROES = [
  { tc: 9.4, dist: 4.8, side: 1, up: 0.55, speed: 8.5, swerve: 0.5, beta: 8 },
  { tc: 11.7, dist: 4.2, side: -1, up: 0.42, speed: 9.0, swerve: 0.5, beta: 5 },
  { tc: 13.9, dist: 5.2, side: 1, up: 0.75, speed: 8.0, swerve: 0.6, beta: -5 },
  { tc: 7.1, dist: 5.6, side: -1, up: 0.70, speed: 8.0, swerve: 0.6, beta: -6 },
];

// horizontal camera frame of the film at time t (the timeline is a pure function of t, so this is exact up to hand-held shake)
let _tl = null, _st = null;
function camFrame(t) {
  if (!_tl) { _tl = createTimeline(); _st = createState(); }
  _tl.evaluate(t, _st);
  const c = _st.cam.pos, g = _st.cam.target;
  let fx = g.x - c.x, fz = g.z - c.z; const fl = Math.hypot(fx, fz) || 1; fx /= fl; fz /= fl;
  return { cx: c.x, cy: c.y, cz: c.z, fx, fz, rx: -fz, rz: fx };
}

// ------------------------------------------------------------------------------------------------
// GLSL
// ------------------------------------------------------------------------------------------------
const VS_COMMON = /* glsl */ `
uniform float uBirdAct;          // state.birds : flock activity 0..1
uniform vec3 uHead;              // subject head (birds keep clear of it)
uniform vec2 uFlee;              // unit xz direction the storm travels (birds flee along it)
uniform vec4 uHeroA[4];          // swallow skims: xyz position at tc, w = tc
uniform vec4 uHeroB[4];          // xyz velocity, w = swerve
uniform vec4 uFlkA[16];           // T, v0, v1, psi   (loop flocks: T, -, omega, -)
uniform vec4 uFlkB[16];           // start x, start z, alt0, climb  (loop: centre x, z, alt, orbit radius)
uniform vec4 uFlkC[16];           // R, meander, phase, end time
uniform vec4 uFlkD[16];           // mode, elong, flat, -
uniform vec4 uVeeA[2];           // T, speed, psi, end
uniform vec4 uVeeB[2];           // start x, start z, alt, phase
uniform float uSpan, uFlapHz, uAmp, uMinPx;
attribute vec3 aNrm;
attribute vec4 aInfo;            // part, u, v, tone
attribute vec4 aSeed, aSeed2, aGrp;
varying vec3 vWp;
varying vec3 vN;
varying vec4 vInfo;
varying float vAlpha;

float smoothRamp(float x, float k) { x = max(x, 0.0); return sqrt(x * x + k * k) - k; }
vec2 headingXZ(float psi) { return vec2(sin(psi), -cos(psi)); }
// divergence-free swirl (ABC-flow style) used to fold the flock cloud into ribbons and sheets
vec3 curlD(vec3 p, float t) {
  float k = 2.3;
  return -vec3(cos(k * p.z + t + 1.3) + 0.5 * cos(2.1 * k * p.y + 1.7 * t),
               cos(k * p.x + 1.1 * t + 2.2) + 0.5 * cos(2.3 * k * p.z - t),
               cos(k * p.y + 0.9 * t + 4.1) + 0.5 * cos(1.9 * k * p.x + 1.3 * t + 0.7));
}
`;

const VS_PATHS = /* glsl */ `
// ---- KIND 0: swallows. 0..3 hero skims past the lens, 4..9 hunters, 10..13 returners ----------------------------
#if KIND == 0
vec3 birdPath(float t, out float vis) {
  float id = aGrp.y;
  vec4 sd = aSeed, sd2 = aSeed2;
  vec2 c = vec2(-25.0, 12.0) + (sd.xy * 2.0 - 1.0) * vec2(60.0, 55.0);
  float w = 0.26 + 0.20 * sd.z;
  vec2 q = vec2(sin(w * t + sd2.x * TAU) * 18.0 + sin(w * 1.93 * t + sd2.y * TAU) * 7.0,
                cos(w * 0.83 * t + sd2.z * TAU) * 16.0 + cos(w * 2.41 * t + sd2.x * TAU) * 6.0);
  vec2 xz = c + q;
  float h = 1.4 + 2.4 * (0.5 + 0.5 * sin(w * 1.37 * t + sd2.y * TAU)) + 3.5 * sd2.w * (0.5 + 0.5 * sin(w * 0.41 * t + sd2.z * TAU));
  vis = 1.0;
  float depart = 44.0 + 24.0 * sd.w;
  float away = 15.0 * smoothRamp(t - depart, 3.0);
  if (id > 9.5) {                                   // returners: swing back in from the SSW after the storm
    float tArr = 224.0 + 8.0 * sd.w;
    away = 14.0 * max(tArr - t, 0.0);
    vis = smoothstep(207.0, 210.0, t);
  } else {
    vis = 1.0 - smoothstep(96.0, 106.0, t);
  }
  xz += uFlee * away;
  float gy = terrainHeight(xz);
  vec3 p = vec3(xz.x, gy + h + 0.25 * away * 0.0, xz.y);
  if (id < 3.5) {                                   // hero skim: straight, fast line through the foreground of the opening shot
    int hi = int(id + 0.5);
    vec4 A = uHeroA[hi], B = uHeroB[hi];
    float dt = t - A.w;
    vec3 v = B.xyz;
    vec3 side = normalize(cross(v, vec3(0.0, 1.0, 0.0)));
    vec3 ph = A.xyz + v * dt + side * B.w * sin(0.9 * dt) + vec3(0.0, 0.35 * sin(2.3 * dt + 1.0), 0.0);
    ph.y = max(ph.y, terrainHeight(ph.xz) + 1.15);
    float back = smoothstep(17.0, 30.0, t);
    p = mix(ph, p, back);
    vis = 1.0 - smoothstep(96.0, 106.0, t);
  }
  return p;
}
#endif

// ---- KIND 1: starlings. Flock centre on a route, cloud shaped by time-varying stretch + waves + curl swirl --------
#if KIND == 1
vec3 birdPath(float t, out float vis) {
  int k = int(aGrp.x + 0.5);
  vec4 A = uFlkA[k], B = uFlkB[k], C = uFlkC[k], D = uFlkD[k];
  vec4 sd = aSeed, sd2 = aSeed2;
  float tau = t - A.x;
  float soft = smoothstep(sd2.w, sd2.w + 0.14, uBirdAct);       // activity gate (per bird, soft)
  if (D.x < 0.5) soft = 1.0;
  vis = soft * (1.0 - smoothstep(C.w - 8.0, C.w, t)) * smoothstep(0.0, 2.0, tau);
  vec2 c2; float alt;
  vec2 hd = vec2(0.0, 1.0);
  if (D.x < 0.5) {                                              // wheeling loop
    float ang = A.z * t + C.z;
    c2 = B.xy + vec2(cos(ang), sin(ang * 1.0)) * B.w * vec2(1.0, 0.65);
    alt = B.z + 12.0 * sin(0.21 * t + C.z * 2.0);
    hd = normalize(vec2(-sin(ang), cos(ang) * 0.65));
  } else {                                                      // route flight
    float x = max(tau, 0.0), tc = 7.0;
    float s = A.z * x - (A.z - A.y) * tc * (1.0 - exp(-x / tc));
    hd = headingXZ(A.w);
    vec2 pr = vec2(-hd.y, hd.x);
    float mx = C.y * (sin(s / 260.0 * TAU + C.z) + 0.45 * sin(s / 105.0 * TAU + 2.0 * C.z));
    c2 = B.xy + hd * s + pr * mx;
    alt = B.z + B.w * (1.0 - exp(-x / 9.0)) + 5.0 * sin(s / 70.0 + C.z * 3.0);
  }
  vec2 pr2 = vec2(-hd.y, hd.x);
  vec3 q = sd.xyz + sd2.xyz - 1.0;                              // triangular distribution in [-1,1]^3 (denser core)
  float R = C.x * (0.85 + 0.3 * sd.w);
  float ts = t * 0.37 + C.z;
  vec3 scl = vec3(R * (1.0 + 0.35 * sin(ts)), R * D.z * (1.0 + 0.3 * sin(ts * 1.3 + 1.0)), R * D.y * (1.0 + 0.4 * sin(ts * 0.7 + 2.0)));
  vec3 o = q * scl;                                             // x lateral, y up, z along the flight direction
  float wv = sin(o.z * 0.09 - t * 1.4 + C.z * 5.0 + o.x * 0.04);   // travelling density wave
  o.x += wv * R * 0.20; o.y += wv * R * 0.07;
  float tw = 0.8 * sin(0.21 * t + C.z * 2.0) + o.z * 0.010;
  o.xy = rot2(tw) * o.xy;                                       // slow twist of the whole ribbon
  o += curlD(o / R + vec3(C.z, 0.0, 0.0), t * 0.25) * R * 0.28;
  o += vec3(sin(3.1 * t + sd.x * TAU), 0.5 * sin(4.3 * t + sd.y * TAU), sin(2.7 * t + sd.z * TAU)) * 0.55;   // individual jink
  vec2 xz = c2 + pr2 * o.x + hd * o.z;
  float gy = terrainHeight(xz);
  return vec3(xz.x, gy + max(alt + o.y, 1.8), xz.y);
}
#endif

// ---- KIND 2: crows. Slow loops over the knoll field, spooked at t~50-58 into a climbing flight away from the storm ----
#if KIND == 2
vec3 crowAmbient(float t, vec4 sd, vec4 sd2) {
  vec2 c0 = vec2(24.0, 0.0) + (sd.xy * 2.0 - 1.0) * vec2(14.0, 20.0);
  float w = (0.17 + 0.10 * sd.z) * (sd2.x > 0.5 ? 1.0 : -1.0);
  float a = w * t + sd2.y * TAU;
  vec2 xz = c0 + vec2(cos(a) * (14.0 + 20.0 * sd2.z), sin(a) * (11.0 + 16.0 * sd.w));
  float h = 4.5 + 6.0 * sd2.w + 1.6 * sin(0.7 * t + sd.z * TAU);
  return vec3(xz.x, terrainHeight(xz) + h, xz.y);
}
vec3 birdPath(float t, out float vis) {
  vec4 sd = aSeed, sd2 = aSeed2;
  float Ts = 49.0 + 9.0 * sd.w;                                  // each crow is spooked at its own moment
  vec3 pa = crowAmbient(t, sd, sd2);
  vec3 p0 = crowAmbient(Ts, sd, sd2);
  float tau = max(t - Ts, 0.0);
  vec2 hd = headingXZ(atan(uFlee.x, -uFlee.y) + (sd2.z - 0.5) * 0.5);
  vec3 pe = p0 + vec3(hd.x, 0.0, hd.y) * (13.0 * smoothRamp(tau, 2.5)) + vec3(0.0, 55.0 * (1.0 - exp(-tau / 12.0)), 0.0)
          + vec3(-hd.y, 0.0, hd.x) * (6.0 * sin(tau * 0.31 + sd.z * 6.0));
  float wmix = smoothstep(0.0, 2.6, t - Ts);
  vec3 p = mix(pa, pe, wmix);
  p.y = max(p.y, terrainHeight(p.xz) + 2.6);
  vis = 1.0 - smoothstep(96.0, 108.0, t);
  return p;
}
#endif

// ---- KIND 3: geese in V formation, high overhead ----------------------------------------------------------------------
#if KIND == 3
vec3 birdPath(float t, out float vis) {
  int v = int(aGrp.x + 0.5);
  vec4 A = uVeeA[v], B = uVeeB[v];
  vec4 sd = aSeed;
  float x = t - A.x;
  vec2 hd = headingXZ(A.z);
  vec2 pr = vec2(-hd.y, hd.x);
  float s = A.y * x;
  vec2 c2 = B.xy + hd * s + pr * (40.0 * sin(s / 900.0 * TAU + B.w));
  float k = aGrp.y;
  float row = ceil(k * 0.5);
  float side = mod(k, 2.0) > 0.5 ? 1.0 : -1.0;
  float wob = 0.45 * sin(0.5 * t + row * 0.7);                   // the V slowly breathes
  vec2 off = pr * (side * row * (3.6 + wob)) - hd * (row * 4.6) + (sd.xy - 0.5) * 1.3;
  float alt = B.z + 0.9 * sin(0.7 * t + k * 0.6) + 2.0 * sin(0.11 * t + B.w);
  vec2 xz = c2 + off;
  vis = smoothstep(0.0, 6.0, x) * (1.0 - smoothstep(A.w - 8.0, A.w, t));
  return vec3(xz.x, terrainHeight(xz) + alt, xz.y);
}
#endif
`;

const VS_MAIN = /* glsl */ `
vec3 avoidPts(vec3 p) {
  vec3 d = p - uHead; float dl = length(d);
  if (dl < 3.6) p += d / max(dl, 1e-3) * (3.6 - dl);
  vec3 e = p - uCamPos; float el = length(e);
  if (el < 2.4) p += e / max(el, 1e-3) * (2.4 - el);
  return p;
}
void main() {
  float t = uTime;
  const float eps = 0.12;
  float vis, v2, v3;
  vec3 p0 = avoidPts(birdPath(t, vis));
  vec3 pp = avoidPts(birdPath(t + eps, v2));
  vec3 F, Y;
#if KIND == 1
  vec3 vel = (pp - p0) / eps;
  F = vel / max(length(vel), 0.2);
  float bank = 0.7 * sin(0.8 * t + aSeed.x * TAU) + 0.35 * sin(2.3 * t + aSeed.z * TAU);
  vec3 Y0 = normalize(vec3(0.0, 1.0, 0.0) - F * F.y + 1e-4);
  Y = normalize(Y0 * cos(bank) + cross(Y0, F) * sin(bank));
#else
  vec3 pm = avoidPts(birdPath(t - eps, v3));
  vec3 vel = (pp - pm) / (2.0 * eps);
  F = vel / max(length(vel), 0.2);
  vec3 acc = clamp((pp - 2.0 * p0 + pm) / (eps * eps), vec3(-22.0), vec3(22.0));
  vec3 lift = vec3(0.0, 9.81, 0.0) + acc;
  Y = normalize(lift - F * dot(lift, F) + vec3(0.0, 1e-3, 0.0));
#endif
  vec3 X = cross(Y, F);                                           // bird's left

  // ---- wingbeat: per-bird phase and frequency, flap / glide cycles
  float hz = uFlapHz * (0.88 + 0.24 * aSeed.y) * (1.0 + 0.30 * uBirdAct);
  float ph = TAU * hz * t + aSeed.x * TAU;
  float gate = 1.0, glide = 0.0;
#if KIND == 0
  float m = fract(t / (2.4 + 1.6 * aSeed.z) + aSeed.w);
  gate = smoothstep(0.0, 0.07, m) * (1.0 - smoothstep(0.52, 0.60, m));
  glide = -0.12;
#elif KIND == 1
  float m = fract(t / 4.7 + aSeed.w);
  gate = 1.0 - 0.85 * smoothstep(0.82, 0.88, m) * (1.0 - smoothstep(0.96, 1.0, m));
  glide = 0.14;
#elif KIND == 2
  float m = fract(t / (5.0 + 2.5 * aSeed.z) + aSeed.w);
  gate = 1.0 - 0.9 * smoothstep(0.78, 0.84, m) * (1.0 - smoothstep(0.96, 1.0, m));
  glide = 0.16;
#else
  ph -= aGrp.y * 0.35;
  glide = 0.10;
#endif

  // ---- on-screen size: keep every bird at least uMinPx wide (coverage-alpha compensates), twinkle when sub-pixel
  vec4 mvc = viewMatrix * vec4(p0, 1.0);
  float depth = max(-mvc.z, 0.05);
  float ppm = 0.5 * uResolution.y * projectionMatrix[1][1] / depth;
  float sz = 0.9 + 0.22 * aSeed2.x;
  float spanM = uSpan * sz;
  float ks = max(1.0, uMinPx * (uResolution.y / 540.0) / max(spanM * ppm, 1e-4));
  float tw = mix(1.0, 0.72 + 0.28 * sin(ph * 0.5 + aSeed.w * TAU), smoothstep(1.0, 1.8, ks));
  vAlpha = vis * pow(1.0 / (ks * ks), 0.60) * tw;
  if (vAlpha < 0.004 || mvc.z > -0.05) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }

  // ---- local pose (rest pose is already in bird space: +z forward, +y up, +x left)
  vec3 lp = position, ln = aNrm;
  float part = aInfo.x;
  if (part > 0.5 && part < 1.5) {
    float u = aInfo.y;
    float side = lp.x > 0.0 ? 1.0 : -1.0;
    float ax = abs(lp.x);
    float th = uAmp * gate * sin(ph - 1.15 * u) * (0.25 + 0.75 * u) + (1.0 - gate) * glide;
    float ct = cos(th), st = sin(th);
    lp.x = side * ax * ct;
    lp.y += ax * st;
    lp.z -= 0.06 * u * gate * sin(ph - 1.15 * u + 1.57);
    ln = vec3(-side * st, ct, 0.0);
  }
  float sc = spanM * ks;
  vec3 wpos = p0 + (X * lp.x + Y * lp.y + F * lp.z) * sc;
  vWp = wpos;
  vN = normalize(X * ln.x + Y * ln.y + F * ln.z);
  vInfo = vec4(part, aInfo.y, aInfo.w, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(wpos, 1.0);
}
`;

const FS = /* glsl */ `
${GLSL.standard}
${GLSL.sceneDepth}
uniform vec3 uTop, uBelly, uWingUnder, uFogCol, uSkyGlow;
uniform float uTrans, uFogDen, uFogFall;
varying vec3 vWp;
varying vec3 vN;
varying vec4 vInfo;
varying float vAlpha;
void main() {
  vec3 Vv = normalize(uCamPos - vWp);
  vec3 N = normalize(vN);
  float part = vInfo.x;
  float facing = dot(N, Vv);
  if (part < 0.5 && !gl_FrontFacing) discard;          // closed body: draw the near side only (no depth buffer here, so no sort artefacts)
  vec3 alb;
  if (part < 0.5 || part > 2.5) {
    alb = mix(uTop, uBelly, smoothstep(0.35, 0.7, vInfo.z)) * (part > 2.5 ? 0.45 : 1.0);
  } else {
    if (facing < 0.0) { N = -N; alb = part > 1.5 ? mix(uBelly, uWingUnder, 0.4) : uWingUnder; } else alb = uTop;
  }
  vec3 L = uSunDir;
  Surf s = defaultSurf();
  s.albedo = alb; s.N = N; s.V = Vv; s.P = vWp;
  s.rough = 0.55; s.spec = 0.12;
  s.trans = (part > 0.5 && part < 2.5) ? uTrans : 0.08;
  vec2 g = vWp.xz - L.xz * (vWp.y / max(L.y, 0.03));          // cloud-shadow map is ground referenced: follow the sun ray down
  s.shadow = cloudShadowAt(vec3(g.x, 0.0, g.y));
  vec3 col = shadeSurf(s);
  float back = saturate(-dot(Vv, L));
  float rim = pow(1.0 - abs(facing), 2.2) * back * back;
  col += uSunColor * s.shadow * rim * 0.8;                      // golden rim against the low sun
  vec3 toP = vWp - uCamPos; float dist = length(toP);
  vec3 rd = toP / max(dist, 1e-3);
  float f = 1.0 - exp(-uFogDen * dist * exp(-max(0.5 * (uCamPos.y + vWp.y), 0.0) * uFogFall));
  vec3 fogC = uFogCol + uSkyGlow * pow(max(dot(rd, L), 0.0), 6.0) * 0.35;
  col = mix(col, fogC, clamp(f, 0.0, 1.0));
  float vis = depthVisible(gl_FragCoord.xy / uResolution, gl_FragCoord.z, 0.5 + dist * 0.002);
  gl_FragColor = vec4(col, vAlpha * vis);
}
`;

// ------------------------------------------------------------------------------------------------
export class BirdsModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.parts = [];                       // {key, mesh, mat, max}
    this.shared = null;
  }

  async init() {
    const ctx = this.ctx;
    this._buildTables();
    for (const key of Object.keys(SPECIES)) this._addSpecies(key);
    this.group.frustumCulled = false;
    ctx.overlay.add(this.group);
    this.setQuality(ctx.quality);
  }

  // uniform tables shared by all species (flock routes, hero skims)
  _buildTables() {
    const V4 = () => new THREE.Vector4();
    const sh = (this.shared = {
      uBirdAct: { value: 0 }, uHead: { value: new THREE.Vector3(0, 1.7, 0) },
      uFlee: { value: new THREE.Vector2(STORM.travel.x, STORM.travel.z) },
      uHeroA: { value: [V4(), V4(), V4(), V4()] }, uHeroB: { value: [V4(), V4(), V4(), V4()] },
      uFlkA: { value: Array.from({ length: 16 }, V4) }, uFlkB: { value: Array.from({ length: 16 }, V4) },
      uFlkC: { value: Array.from({ length: 16 }, V4) }, uFlkD: { value: Array.from({ length: 16 }, V4) },
      uVeeA: { value: [V4(), V4()] }, uVeeB: { value: [V4(), V4()] },
      uFogCol: { value: new THREE.Vector3(0.6, 0.5, 0.4) }, uFogDen: { value: 1e-4 }, uFogFall: { value: 1 / 700 },
      uSkyGlow: { value: new THREE.Vector3(1, 0.5, 0.2) },
    });
    // flocks
    const TC = 7.0, sOf = (v0, v1, x) => v1 * x - (v1 - v0) * TC * (1 - Math.exp(-x / TC));
    FLOCKS.forEach((f, k) => {
      if (f.mode === 0) {
        sh.uFlkA.value[k].set(f.T, 0, f.om, 0);
        sh.uFlkB.value[k].set(f.ox, f.oz, f.alt, f.orad);
        sh.uFlkC.value[k].set(f.R * 0.75, 0, k * 1.7, f.end);
      } else {
        const hd = hdOf(f.psi), pr = [-hd[1], hd[0]], ph = k * 1.7;
        const cf = camFrame(f.tp);
        const px = cf.cx + cf.fx * f.dist + cf.rx * f.lat, pz = cf.cz + cf.fz * f.dist + cf.rz * f.lat;
        const s0 = sOf(f.v0, f.v1, f.lead);
        const mx = f.mean * (Math.sin(s0 / 260 * Math.PI * 2 + ph) + 0.45 * Math.sin(s0 / 105 * Math.PI * 2 + 2 * ph));
        const alt0 = 2.5, climb = (f.alt - alt0 - 5 * Math.sin(s0 / 70 + ph * 3)) / (1 - Math.exp(-f.lead / 9));
        sh.uFlkA.value[k].set(f.tp - f.lead, f.v0, f.v1, f.psi);
        sh.uFlkB.value[k].set(px - hd[0] * s0 - pr[0] * mx, pz - hd[1] * s0 - pr[1] * mx, alt0, climb);
        sh.uFlkC.value[k].set(f.R * 0.75, f.mean, ph, f.end);
      }
      sh.uFlkD.value[k].set(f.mode, f.elong, f.flat, 0);
    });
    VEES.forEach((v, i) => {
      const hd = hdOf(v.psi), pr = [-hd[1], hd[0]], ph = i * 2.1;
      const cf = camFrame(v.tp);
      const px = cf.cx + cf.fx * v.dist + cf.rx * v.lat, pz = cf.cz + cf.fz * v.dist + cf.rz * v.lat;
      const s0 = v.v * v.lead, wob = 40 * Math.sin(s0 / 900 * Math.PI * 2 + ph);
      sh.uVeeA.value[i].set(v.tp - v.lead, v.v, v.psi, v.end);
      sh.uVeeB.value[i].set(px - hd[0] * s0 - pr[0] * wob, pz - hd[1] * s0 - pr[1] * wob, v.alt, ph);
    });
    // hero swallow skims: placed relative to the opening shot's camera at the pass time
    HEROES.forEach((h, i) => {
      const cf = camFrame(h.tc), b = h.beta * DEG, sb = Math.sin(b), cb = Math.cos(b);
      const px = cf.cx + cf.fx * h.dist, pz = cf.cz + cf.fz * h.dist, py = cf.cy + h.up;
      sh.uHeroA.value[i].set(px, py, pz, h.tc);
      sh.uHeroB.value[i].set((-cf.rx * h.side * cb - cf.fx * sb) * h.speed, -0.25 * h.side, (-cf.rz * h.side * cb - cf.fz * sb) * h.speed, h.swerve);
    });
  }

  _addSpecies(key) {
    const ctx = this.ctx, sp = SPECIES[key];
    const lite = sp.kind === 1;
    const geo = buildBirdGeometry(sp, lite);
    const maxN = lite ? Math.round(sp.count * 1.5) : sp.count;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(geo.pos, 3));
    g.setAttribute('aNrm', new THREE.BufferAttribute(geo.nrm, 3));
    g.setAttribute('aInfo', new THREE.BufferAttribute(geo.info, 4));
    const rnd = mulberry32(4001 + sp.kind * 977);
    const seed = new Float32Array(maxN * 4), seed2 = new Float32Array(maxN * 4), grp = new Float32Array(maxN * 4);
    for (let i = 0; i < maxN * 4; i++) { seed[i] = rnd(); seed2[i] = rnd(); }
    if (sp.kind === 1) {
      const tot = FLOCKS.reduce((a, f) => a + f.share, 0);
      for (let i = 0; i < maxN; i++) {
        let r = rnd() * tot, k = 0;
        while (k < NFLK - 1 && r > FLOCKS[k].share) { r -= FLOCKS[k].share; k++; }
        grp[i * 4] = k; grp[i * 4 + 1] = i;
      }
    } else if (sp.kind === 3) {
      let idx = 0;
      VEES.forEach((v, vi) => { for (let k = 0; k < v.n && idx < maxN; k++, idx++) { grp[idx * 4] = vi; grp[idx * 4 + 1] = k; } });
    } else {
      for (let i = 0; i < maxN; i++) grp[i * 4 + 1] = i;
    }
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4));
    g.setAttribute('aSeed2', new THREE.InstancedBufferAttribute(seed2, 4));
    g.setAttribute('aGrp', new THREE.InstancedBufferAttribute(grp, 4));
    g.instanceCount = maxN;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    const sh = this.shared;
    const mat = new THREE.ShaderMaterial({
      defines: { KIND: sp.kind },
      uniforms: ctx.uniforms({
        ...sh,
        uSpan: { value: sp.span }, uFlapHz: { value: sp.flapHz }, uAmp: { value: sp.amp }, uMinPx: { value: lite ? 3.2 : 1.8 },
        uTop: { value: new THREE.Vector3(...sp.top) }, uBelly: { value: new THREE.Vector3(...sp.belly) },
        uWingUnder: { value: new THREE.Vector3(...sp.wingUnder) }, uTrans: { value: sp.kind_trans },
      }),
      vertexShader: GLSL.header + GLSL.common + GLSL.terrain + VS_COMMON + VS_PATHS + VS_MAIN,
      fragmentShader: FS,
      transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(g, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 6;
    mesh.name = 'birds_' + key;
    this.group.add(mesh);
    this.parts.push({ key, mesh, mat, maxN, lite, geo: g });
  }

  setQuality(q) {
    const d = clamp((q && q.density) || 1, 0.25, 1.5);
    for (const p of this.parts) {
      if (p.lite) p.geo.instanceCount = Math.max(60, Math.min(p.maxN, Math.round(SPECIES.starling.count * d)));
    }
  }

  update(state) {
    const sh = this.shared; if (!sh) return;
    sh.uBirdAct.value = state.birds;
    const on = state.t < 114 || state.t > 205;                     // nothing flies through the storm / the eye: skip the draw calls entirely
    for (const p of this.parts) p.mesh.visible = on;
    sh.uHead.value.set(state.subject.pos.x, state.subject.pos.y + 1.7, state.subject.pos.z);
    const f = state.fog;
    sh.uFogCol.value.set(f.color.r, f.color.g, f.color.b);
    sh.uFogDen.value = f.density; sh.uFogFall.value = f.heightFalloff;
    const gl = state.sky.glow; sh.uSkyGlow.value.set(gl.r, gl.g, gl.b);
  }

  dispose() {
    for (const p of this.parts) { p.geo.dispose(); p.mat.dispose(); this.group.remove(p.mesh); }
    this.ctx.overlay.remove(this.group);
    this.parts.length = 0;
  }
}
