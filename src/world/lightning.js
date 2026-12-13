// =====================================================================================================
// LIGHTNING - cloud-to-ground bolts, ground-strike glow/sparks/dust and in-cloud / eye "crawlers".
// Drawn in ctx.overlay (after the atmosphere composite, additive, manually depth-tested).
//
//  * Bolts are generated ONCE per timeline event (cached by event id) from the event seed:
//    midpoint-displaced main channel + side branches + sub-branches + forked ends + ground streamers.
//    Pure function of (seed, top, base): the film can jump anywhere.
//  * Rendering = instanced screen-space segment quads. Every segment is rendered as an exactly
//    Gaussian-blurred 2D line segment (erf along the segment) so adjacent segments add up seamlessly
//    (no joint beads, no aliasing, sub-pixel thin channels stay smooth):
//       fine layer  : white-hot core + blue-violet inner glow   (full-detail polyline, sigma ~ 0.6..4 px)
//       halo layer  : wide soft additive halo + cloud glow blobs (coarse polyline, sigma ~ 8..30 px)
//  * Time: leader grow-in (first ~30 ms), re-strike flicker from the stroke list, continuing-current glow,
//    short afterglow. All derived from (event, age).
//  * Cloud base: the channel's upper part dims / widens above the REAL cloud base of render/storm.js (cloudBaseAt), and a bolt
//    whose scheduled top lies below that base is lifted into the cloud.
//  * In-cloud / eye events (the non-'cg' entries of the timeline schedule, the same ones that become state.lightning.sheet[])
//    are drawn as branching 'crawlers' that creep out over ~0.5 s. Eye crawlers are placed on the INNER WALL at the point the
//    film camera looks at (camera + funnel are sampled from a private timeline at the event's own start time, so a seek
//    reproduces the same picture) and every channel point is pulled onto the wall surface (JS twin of funnelROut).
//  * Occlusion by terrain / buildings / wheat = manual depth test against the scene depth (GLSL.sceneDepth).
// Public: LightningModule { init, update, setQuality }.  module.debug = last frame's stats.
// Dev URL param: ?ltmask=<bits> 1 fine 2 halo 4 ground glow 8 sparks (0 hides everything).
// =====================================================================================================
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { mulberry32 } from '../core/math.js';

const TAU = Math.PI * 2;
const N_CG = 4;            // simultaneous cloud-to-ground bolts drawn (timeline gives <= 4)
const N_IC = 3;            // simultaneous crawler systems (timeline gives <= 3 sheet entries)
const FINE_MAX = 7600;     // instanced segments per slot (fine layer)
const HALO_MAX = 420;      // instanced segments per slot (halo layer)
const STRIDE = 12;         // floats per instance
// peak radiance (HDR, linear) of the layers at stroke peak, amp = 1 (the post bloom is energy-hungry: keep thin lines modest)
const CORE_HDR = 14, INNER_HDR = 2.0, HALO_HDR = 0.20;
const CRAWL_CORE = 9.0, CRAWL_INNER = 1.5, CRAWL_HALO = 0.16;

// ---------------------------------------------------------------------------------------------------
// bolt generator (plain arrays, runs once per event)
// ---------------------------------------------------------------------------------------------------
const gauss = (r) => (r() + r() + r() + r() - 2) * 1.7320508;
const lerp = (a, b, t) => a + (b - a) * t;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

function perpBasis(dx, dy, dz, out) {
  let hx = 0, hy = 1, hz = 0;
  if (Math.abs(dy) > 0.9) { hx = 1; hy = 0; }
  let ux = dy * hz - dz * hy, uy = dz * hx - dx * hz, uz = dx * hy - dy * hx;
  const ul = Math.hypot(ux, uy, uz) || 1; ux /= ul; uy /= ul; uz /= ul;
  out[0] = ux; out[1] = uy; out[2] = uz;
  out[3] = dy * uz - dz * uy; out[4] = dz * ux - dx * uz; out[5] = dx * uy - dy * ux;
  return out;
}
const _B = [0, 0, 0, 0, 0, 0];

/** midpoint displacement; P = [[x,y,z],...]; c0 = relative displacement at level 0, decay per level */
function midDisp(P, levels, c0, decay, rng, droop = 0) {
  for (let l = 0; l < levels; l++) {
    const c = c0 * Math.pow(decay, l);
    const Q = new Array(P.length * 2 - 1);
    Q[0] = P[0];
    for (let i = 0; i < P.length - 1; i++) {
      const a = P[i], b = P[i + 1];
      const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
      const len = Math.hypot(dx, dy, dz) || 1e-6;
      perpBasis(dx / len, dy / len, dz / len, _B);
      const off = len * c * gauss(rng);
      const ang = rng() * TAU, ca = Math.cos(ang), sa = Math.sin(ang);
      Q[2 * i + 1] = [
        (a[0] + b[0]) * 0.5 + (_B[0] * ca + _B[3] * sa) * off,
        (a[1] + b[1]) * 0.5 + (_B[1] * ca + _B[4] * sa) * off - len * droop,
        (a[2] + b[2]) * 0.5 + (_B[2] * ca + _B[5] * sa) * off,
      ];
      Q[2 * i + 2] = b;
    }
    P = Q;
  }
  return P;
}

function cumLen(P) {
  const c = new Float32Array(P.length);
  for (let i = 1; i < P.length; i++) c[i] = c[i - 1] + Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1], P[i][2] - P[i - 1][2]);
  return c;
}

/** append polyline segments: [p0,g0, p1,g1, width, intensity, level, rnd] */
function emit(out, P, cl, gA, gSpan, w0, w1, i0, i1, lvl, rng) {
  const tot = cl[cl.length - 1] || 1;
  for (let i = 0; i < P.length - 1; i++) {
    const u0 = cl[i] / tot, u1 = cl[i + 1] / tot, um = (u0 + u1) * 0.5;
    const a = P[i], b = P[i + 1];
    out.push(a[0], a[1], a[2], gA + gSpan * u0, b[0], b[1], b[2], gA + gSpan * u1, lerp(w0, w1, um), lerp(i0, i1, um), lvl, rng());
  }
}

/**
 * Cloud-to-ground bolt.  top/base = {x,y,z}.  detail = extra subdivision levels (0..3) for close bolts.
 * returns { fine:Float32Array, nFine, coarse:Float32Array, nCoarse }
 */
function buildBolt(seed, top, base, detail) {
  const rng = mulberry32((seed * 2654435761 + 0x51ED27) >>> 0);
  const T = [top.x, top.y, top.z], Bt = [base.x, base.y, base.z];
  const ax = [Bt[0] - T[0], Bt[1] - T[1], Bt[2] - T[2]];
  const L = Math.hypot(ax[0], ax[1], ax[2]);
  const fine = [], coarse = [];
  // --- main channel: 7 coarse nodes with big lateral wander, then midpoint displacement
  const N0 = 7;
  const nodes = [T];
  perpBasis(ax[0] / L, ax[1] / L, ax[2] / L, _B);
  const wA = L * (0.035 + 0.05 * rng()), wB = L * (0.035 + 0.05 * rng());
  const ph = [rng() * TAU, rng() * TAU, rng() * TAU, rng() * TAU];
  for (let i = 1; i < N0; i++) {
    const s = i / N0, env = Math.pow(Math.sin(Math.PI * s), 0.6);
    const o1 = (Math.sin(ph[0] + s * 5.1) * 0.7 + Math.sin(ph[1] + s * 11) * 0.3) * wA * env + gauss(rng) * L * 0.02;
    const o2 = (Math.sin(ph[2] + s * 4.3) * 0.7 + Math.sin(ph[3] + s * 9) * 0.3) * wB * env + gauss(rng) * L * 0.02;
    nodes.push([T[0] + ax[0] * s + _B[0] * o1 + _B[3] * o2, T[1] + ax[1] * s + _B[1] * o1 + _B[4] * o2, T[2] + ax[2] * s + _B[2] * o1 + _B[5] * o2]);
  }
  nodes.push(Bt);
  const lv = 6 + detail;                       // 7 * 64 = 448 segments (far) .. 7 * 512 (close)
  const M = midDisp(nodes, lv, 0.33, 0.80, rng);
  const cl = cumLen(M);
  const mainLen = cl[cl.length - 1];
  emit(fine, M, cl, 0, 1, 1.0, 0.85, 1.0, 1.0, 0, rng);
  const nM = M.length;
  const rootG = (i) => cl[i] / mainLen;

  // --- branches (long ones high up, short stubs low down; sparse - the channel must stay readable)
  const cand = 64;
  const stride = Math.max(1, Math.floor((nM - 1) / cand));
  const dir3 = [0, 0, 0];
  const mkBranch = (P0, len, azim, elev, g0, wS, iS, level, nLev) => {
    const ce = Math.cos(elev);
    dir3[0] = Math.cos(azim) * ce; dir3[1] = Math.sin(elev); dir3[2] = Math.sin(azim) * ce;
    const P1 = [P0[0] + dir3[0] * len, P0[1] + dir3[1] * len, P0[2] + dir3[2] * len];
    const B = midDisp([P0, P1], nLev, 0.32, 0.70, rng, 0.012);
    const bc = cumLen(B), bl = bc[bc.length - 1];
    emit(fine, B, bc, g0, Math.min(0.62 * bl / mainLen, 0.2), wS, wS * 0.55, iS, iS * 0.5, level, rng);
    return { B, bc, bl, g0, wS, iS, level };
  };
  const branches = [];
  for (let i = stride; i < nM - stride * 2; i += stride) {
    const s = i / (nM - 1);
    const p = s < 0.2 ? 0.55 : s < 0.55 ? 0.34 : 0.12;
    if (rng() > p) continue;
    const down = s > 0.2;
    const len = L * lerp(0.26, 0.04, Math.pow(s, 0.6)) * (0.3 + 0.7 * rng());
    const az = rng() * TAU;
    const el = down ? -(0.25 + 0.9 * rng()) : (rng() - 0.5) * 0.5;       // in-cloud branches run roughly horizontal
    branches.push(mkBranch(M[i], len, az, el, rootG(i), 0.5, 0.40 * (down ? 1 : 0.7), 1, Math.max(3, lv - 2)));
  }
  // sub-branches
  for (const br of branches.slice()) {
    const n = br.B.length;
    const st = Math.max(2, Math.floor(n / 6));
    for (let i = st; i < n - 2; i += st) {
      if (rng() > 0.2) continue;
      const u = br.bc[i] / br.bl;
      const len = br.bl * (0.18 + 0.35 * rng()) * (1 - 0.6 * u);
      mkBranch(br.B[i], len, rng() * TAU, -(0.1 + 0.9 * rng()), br.g0 + 0.3 * u * Math.min(br.bl / mainLen, 0.2), br.wS * 0.6, br.iS * 0.45, 2, Math.max(2, lv - 4));
    }
  }
  // forked ends: prongs diverging in the last 7% of the channel (some stop short of the ground)
  const nForks = 2 + Math.floor(rng() * 3);
  for (let k = 0; k < nForks; k++) {
    const idx = Math.floor((nM - 1) * (0.9 + 0.075 * rng()));
    const len = 18 + 80 * Math.pow(rng(), 1.4);
    const P0 = M[idx];
    const el = -(0.5 + 0.75 * rng());
    const f = mkBranch(P0, len, rng() * TAU, el, rootG(idx), 0.8, 0.72, 1, Math.max(3, lv - 3), 1);
    // keep forks above the terrain (they may end in the air = "stopped leader")
    for (const q of f.B) if (q[1] < Bt[1] - 2) q[1] = Bt[1] - 2;
  }
  // ground streamers: short upward leaders from the ground around the strike point
  for (let k = 0; k < 3; k++) {
    const a = rng() * TAU, r = 3 + 14 * rng();
    const P0 = [Bt[0] + Math.cos(a) * r, Bt[1], Bt[2] + Math.sin(a) * r];
    mkBranch(P0, 5 + 14 * rng(), a + Math.PI * 0.5, 0.9 + 0.5 * rng(), 0.97, 0.4, 0.5, 2, 3);
  }

  // --- coarse (halo) polyline: ~26 segments on the main channel, 3 on each branch
  const coarsePush = (P, cl2, gA, gSpan, iS, wS, lvl, target) => {
    const n = P.length - 1;
    const tot = cl2[cl2.length - 1] || 1;
    let prev = 0;
    for (let k = 1; k <= target; k++) {
      const j = k === target ? n : Math.round(n * k / target);
      if (j <= prev) continue;
      const a = P[prev], b = P[j];
      coarse.push(a[0], a[1], a[2], gA + gSpan * cl2[prev] / tot, b[0], b[1], b[2], gA + gSpan * cl2[j] / tot, wS, iS, lvl, rng());
      prev = j;
    }
  };
  coarsePush(M, cl, 0, 1, 1.0, 1.0, 0, 28);
  for (const br of branches) {
    if (br.bl > 0.07 * L) coarsePush(br.B, br.bc, br.g0, Math.min(0.62 * br.bl / mainLen, 0.2), 0.45, 0.6, 1, br.bl > 0.14 * L ? 3 : 2);
  }
  // cloud glow blobs along the upper channel: [pos, g, world sigma, intensity, level -1]
  const nBlob = 5;
  for (let k = 0; k < nBlob; k++) {
    const u = 0.02 + 0.2 * (k / (nBlob - 1)) + 0.03 * rng();
    const idx = Math.min(nM - 1, Math.floor(u * (nM - 1)));
    const p = M[idx];
    const sz = (50 + 90 * rng()) * (1.15 - 0.6 * u);
    coarse.push(p[0] + gauss(rng) * 25, p[1] + gauss(rng) * 25, p[2] + gauss(rng) * 25, u, p[0], p[1], p[2], u, sz, 0.22 * (1.0 - 0.6 * u), -1, rng());
  }
  return { fine: new Float32Array(fine), nFine: Math.min(fine.length / STRIDE, FINE_MAX), coarse: new Float32Array(coarse), nCoarse: Math.min(coarse.length / STRIDE, HALO_MAX) };
}

/**
 * Crawler system: horizontal creeping channels with forks, rooted at `pos`, heading along `tan` (both ways).
 * returns the same structure as buildBolt.
 */
function buildCrawler(seed, pos, tan, len, vspread, nLev, wall) {
  const rng = mulberry32((seed * 2246822519 + 0x1234567) >>> 0);
  const fine = [], coarse = [];
  // eye crawlers creep ALONG the inner wall: every polyline point is pulled onto the wall surface
  const snap = wall ? (A) => { for (let i = 1; i < A.length; i++) wall(A[i]); return A; } : (A) => A;
  const tl = Math.hypot(tan[0], tan[1], tan[2]) || 1;
  const t = [tan[0] / tl, tan[1] / tl, tan[2] / tl];
  const arms = [];
  const mkArm = (sign, L) => {
    const end = [pos[0] + t[0] * L * sign + gauss(rng) * L * 0.12, pos[1] + gauss(rng) * vspread, pos[2] + t[2] * L * sign + gauss(rng) * L * 0.12];
    const P = snap(midDisp([[pos[0], pos[1], pos[2]], end], nLev, 0.30, 0.76, rng));
    const c = cumLen(P);
    emit(fine, P, c, 0, 1, 1.0, 0.6, 1.0, 0.55, 0, rng);
    arms.push({ P, c, L: c[c.length - 1] });
  };
  mkArm(1, len * (0.7 + 0.5 * rng()));
  mkArm(-1, len * (0.5 + 0.6 * rng()));
  const subs = [];
  for (const arm of arms) {
    const n = arm.P.length, st = Math.max(2, Math.floor(n / 14));
    for (let i = st; i < n - 2; i += st) {
      if (rng() > 0.34) continue;
      const u = arm.c[i] / arm.L;
      const a = rng() * TAU, bl = arm.L * (0.14 + 0.34 * rng()) * (1.1 - 0.6 * u);
      const dir = [Math.cos(a) * 0.8, (rng() - 0.35) * 0.9, Math.sin(a) * 0.8];
      const dl = Math.hypot(dir[0], dir[1], dir[2]);
      const P0 = arm.P[i];
      const P1 = [P0[0] + dir[0] / dl * bl, P0[1] + dir[1] / dl * bl, P0[2] + dir[2] / dl * bl];
      const B = snap(midDisp([P0, P1], Math.max(2, nLev - 1), 0.34, 0.78, rng));
      const bc = cumLen(B);
      emit(fine, B, bc, 0.06 + 0.9 * u * 0.9, 0.35 * bl / arm.L, 0.6, 0.3, 0.5, 0.25, 1, rng);
      subs.push({ B, bc, u });
      if (rng() < 0.5 && B.length > 6) {   // a second-order twig
        const j = Math.floor(B.length * (0.3 + 0.4 * rng()));
        const a2 = rng() * TAU, l2 = bl * (0.25 + 0.3 * rng());
        const q0 = B[j], q1 = [q0[0] + Math.cos(a2) * l2, q0[1] + (rng() - 0.5) * l2 * 0.8, q0[2] + Math.sin(a2) * l2];
        const B2 = snap(midDisp([q0, q1], Math.max(2, nLev - 2), 0.34, 0.78, rng));
        emit(fine, B2, cumLen(B2), 0.08 + 0.9 * u, 0.2, 0.4, 0.2, 0.3, 0.15, 2, rng);
      }
    }
  }
  for (const arm of arms) {
    const target = 6, n = arm.P.length - 1;
    let prev = 0;
    for (let k = 1; k <= target; k++) {
      const j = Math.round(n * k / target); if (j <= prev) continue;
      const a = arm.P[prev], b = arm.P[j];
      coarse.push(a[0], a[1], a[2], arm.c[prev] / arm.L, b[0], b[1], b[2], arm.c[j] / arm.L, 1.0, 1.0, 0, rng());
      prev = j;
    }
  }
  for (const s of subs) {
    const n = s.B.length - 1, a = s.B[0], b = s.B[n];
    coarse.push(a[0], a[1], a[2], 0.05 + 0.9 * s.u, b[0], b[1], b[2], 0.05 + 0.9 * s.u + 0.1, 0.6, 0.4, 1, rng());
  }
  // soft glow blobs along the arms
  for (let k = 0; k < 4; k++) {
    const arm = arms[k & 1], j = Math.floor(arm.P.length * (0.1 + 0.7 * rng()));
    const p = arm.P[j];
    coarse.push(p[0], p[1], p[2], arm.c[j] / arm.L, p[0], p[1], p[2], arm.c[j] / arm.L, len * (0.1 + 0.12 * rng()), 0.5, -1, rng());
  }
  return { fine: new Float32Array(fine), nFine: Math.min(fine.length / STRIDE, FINE_MAX), coarse: new Float32Array(coarse), nCoarse: Math.min(coarse.length / STRIDE, HALO_MAX) };
}

// ---------------------------------------------------------------------------------------------------
// shaders: instanced segment ribbons
// ---------------------------------------------------------------------------------------------------
const RIB_VERT = /* glsl */ `
attribute vec4 aA;      // p0.xyz, g0   (g = leader growth order 0 (cloud) .. 1 (ground))
attribute vec4 aB;      // p1.xyz, g1
attribute vec4 aC;      // widthScale, intensityScale, level (-1 = glow blob), rnd
uniform vec2 uResolution;
uniform vec4 uW;        // core sigma (m), inner sigma (m), halo sigma (m), min core sigma (px)
uniform vec4 uCl;       // cloud base y, cloud fade range, unused, layer (0 fine / 1 halo)
uniform vec4 uAtt;      // rgb tint, extinction per metre
varying vec4 vSeg;      // pixel endpoints
varying vec4 vSig;      // sigma core, inner, halo (px), intensity
varying vec4 vGrow;     // g0, g1, level, cloud
varying vec3 vTint;

void main() {
  vec3 p0 = aA.xyz, p1 = aB.xyz;
  float lvl = aC.z;
  bool halo = uCl.w > 0.5;
  if ((lvl < -0.5) && !halo) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 v0 = (viewMatrix * vec4(p0, 1.0)).xyz;
  vec3 v1 = (viewMatrix * vec4(p1, 1.0)).xyz;
  float nearZ = 0.35;
  float d0 = -v0.z - nearZ, d1 = -v1.z - nearZ;
  if (d0 <= 0.0 && d1 <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float g0 = aA.w, g1 = aB.w;
  if (d0 <= 0.0) { float k = d1 / (d1 - d0); v0 = v1 + (v0 - v1) * k; g0 = g1 + (g0 - g1) * k; }
  else if (d1 <= 0.0) { float k = d0 / (d0 - d1); v1 = v0 + (v1 - v0) * k; g1 = g0 + (g1 - g0) * k; }
  vec4 c0 = projectionMatrix * vec4(v0, 1.0);
  vec4 c1 = projectionMatrix * vec4(v1, 1.0);
  vec2 s0 = (c0.xy / c0.w * 0.5 + 0.5) * uResolution;
  vec2 s1 = (c1.xy / c1.w * 0.5 + 0.5) * uResolution;
  float zm = max(-(v0.z + v1.z) * 0.5, nearZ);
  float pxm = projectionMatrix[1][1] * uResolution.y * 0.5 / zm;      // pixels per metre at this segment
  float resK = max(0.75, uResolution.y / 1080.0);
  // cloud: the channel above the cloud base is diffuse and dimmer
  float ymid = 0.5 * (p0.y + p1.y);
  float cloud = smoothstep(uCl.x - 90.0, uCl.x + 260.0, ymid);
  float wS = aC.x;
  float sc = sqrt(pow(uW.w * resK, 2.0) + pow(uW.x * wS * pxm, 2.0));
  float si = sqrt(pow(uW.w * resK * 2.3, 2.0) + pow(uW.y * sqrt(wS) * pxm, 2.0));
  float sh = clamp(uW.z * wS * pxm, 7.0 * resK, 30.0 * resK);
  float inten = aC.y;
  float ext;
  if (lvl < -0.5) {
    sh = clamp(aC.x * pxm, 6.0, 190.0);                              // blob: aC.x = world sigma (m)
    ext = sh * 3.6;
    sc = si = sh;
  } else if (halo) {
    sh *= mix(1.0, 2.2, cloud);
    inten *= mix(1.0, 0.5, cloud);
    ext = sh * 3.0;
  } else {
    sc *= mix(1.0, 2.2, cloud);
    si *= mix(1.0, 3.0, cloud);
    inten *= mix(1.0, 0.45, cloud);
    ext = max(si * 4.2, sc * 5.0) + 1.0;
  }
  vec2 ab = s1 - s0;
  float l = length(ab);
  vec2 dir = l > 1e-3 ? ab / l : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  vec2 pos = mix(s0, s1, position.x) + dir * (position.x * 2.0 - 1.0) * ext + nrm * position.y * ext;
  vec2 ndc = pos / uResolution * 2.0 - 1.0;
  float zn = mix(c0.z / c0.w, c1.z / c1.w, position.x);
  gl_Position = vec4(ndc, zn, 1.0);
  vSeg = vec4(s0, s1);
  vSig = vec4(sc, si, sh, inten);
  vGrow = vec4(g0, g1, lvl, cloud);
  vTint = uAtt.rgb * exp(-uAtt.a * zm);
}
`;

const RIB_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
uniform vec4 uB1;      // core, inner, halo peak radiance, branch factor
uniform vec4 uB2;      // leader progress, tip glow, trail decay (crawlers), unused
uniform vec4 uCl;      // cloud base y, ., ., layer
varying vec4 vSeg;
varying vec4 vSig;
varying vec4 vGrow;
varying vec3 vTint;

float erfa(float x) {
  float x2 = x * x;
  float t = x2 * (1.2732395 + 0.147 * x2) / (1.0 + 0.147 * x2);
  return sign(x) * sqrt(max(1.0 - exp(-t), 0.0));
}
// exactly Gaussian-blurred segment (unit peak far from the ends)
float segK(vec2 q, vec2 a, vec2 dir, float l, float sg, float tq, float dq) {
  float s2 = sg * 1.41421356;
  float along = 0.5 * (erfa((l - tq) / s2) + erfa(tq / s2));
  return exp(-0.5 * dq * dq / (sg * sg)) * along;
}
void main() {
  vec2 q = gl_FragCoord.xy;
  vec2 a = vSeg.xy, b = vSeg.zw;
  float lvl = vGrow.z;
  bool halo = uCl.w > 0.5;
  vec3 col = vec3(0.0);
  float growVis = 1.0;
  float tip = 0.0;
  float kc = 0.0, ki = 0.0, kh = 0.0;
  if (lvl < -0.5) {
    vec2 d = q - a;
    float r2 = dot(d, d);
    float s = vSig.z;
    kh = exp(-0.5 * r2 / (s * s));
    float P = uB2.x;
    growVis = 1.0 - smoothstep(P - 0.05, P + 0.02, vGrow.x);
  } else {
    vec2 ab = b - a;
    float l = length(ab);
    if (l < 1e-3) discard;
    vec2 dir = ab / l;
    vec2 aq = q - a;
    float tq = dot(aq, dir);
    float dq = aq.x * dir.y - aq.y * dir.x;
    float tn = clamp(tq / l, 0.0, 1.0);
    float g = mix(vGrow.x, vGrow.y, tn);
    float P = uB2.x;
    growVis = (1.0 - smoothstep(P - 0.02, P + 0.01, g)) * mix(1.0, exp(-max(P - g, 0.0) * uB2.z) * 0.85 + 0.15, step(0.001, uB2.z));
    float front = exp(-pow((P - g) / 0.035, 2.0)) * step(P, 0.995);
    tip = front * uB2.y;
    if (!halo) { kc = segK(q, a, dir, l, vSig.x, tq, dq); ki = segK(q, a, dir, l, vSig.y, tq, dq); }
    else { kh = segK(q, a, dir, l, vSig.z, tq, dq); }
  }
  float lv = max(lvl, 0.0);
  float bf = (lv < 0.5) ? 1.0 : uB1.w;
  float inten = vSig.w * bf;
  vec3 coreCol = vec3(1.0, 0.95, 0.88);
  vec3 innerCol = vec3(0.60, 0.66, 1.0);
  vec3 haloCol = vec3(0.52, 0.50, 1.0);
  if (!halo) {
    col = coreCol * (uB1.x * inten * kc) + innerCol * (uB1.y * inten * ki);
    col += innerCol * tip * inten * (kc + ki);
  } else {
    col = haloCol * (uB1.z * inten * kh);
    col += haloCol * tip * 0.05 * inten * kh;
  }
  col *= growVis;
  if (max(col.r, max(col.g, col.b)) < 1e-4) discard;
  // manual depth test (the channel touches the ground: bias towards the camera)
  float zf = linearizeDepth(gl_FragCoord.z);
  float zs = linearizeDepth(sceneDepthRaw(q / uResolution));
  float bias = 1.5 + 0.0045 * zf;
  float vis = clamp((zs - zf + bias) / (0.8 + 0.004 * zf), 0.0, 1.0);
  gl_FragColor = vec4(col * vTint * vis, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------
// ground glow (strike point flash) - one instanced billboard per slot
// ---------------------------------------------------------------------------------------------------
const GLOW_VERT = /* glsl */ `
attribute vec4 aG0;     // centre.xyz, radius (m)
attribute vec4 aG1;     // intensity, hot-core factor, seed, 0
uniform vec2 uResolution;
varying vec2 vUv;
varying vec4 vP;
varying float vZc;
void main() {
  vec3 c = aG0.xyz;
  float R = aG0.w;
  vec4 vc = viewMatrix * vec4(c, 1.0);
  if (-vc.z < 0.5 || aG1.x <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // keep a minimum angular size so far strikes still read
  float pxm = projectionMatrix[1][1] * uResolution.y * 0.5 / -vc.z;
  float Rm = max(R, 5.5 / pxm);
  vec4 vp = vc;
  vp.xy += position.xy * Rm * 3.2;
  vUv = position.xy * 3.2;
  vP = vec4(R / Rm, aG1.x, aG1.y, aG1.z);
  vZc = -vc.z;
  vp.z += Rm * 0.9;                       // push towards the camera: the glow lies ON the ground, in front of it
  gl_Position = projectionMatrix * vp;
}
`;
const GLOW_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
varying vec2 vUv;
varying vec4 vP;
varying float vZc;
void main() {
  float r = length(vUv);
  float k = vP.x;
  float core = exp(-r * r * 9.0) * vP.z;
  float mid = 1.0 / (1.0 + r * r * 14.0);
  float wide = exp(-r * r * 0.9) * 0.22;
  float v = (core * 6.0 + mid * 0.9 + wide) * vP.y;
  v *= smoothstep(3.2, 2.2, r);
  vec3 col = mix(vec3(0.62, 0.62, 1.0), vec3(1.0, 0.95, 0.88), clamp(core * 2.0 + mid * 0.35, 0.0, 1.0)) * v;
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  float vis = clamp((zs - vZc + vZc * 0.004 + 6.0) / (6.0 + vZc * 0.01), 0.0, 1.0);
  gl_FragColor = vec4(col * vis, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------
// ground-strike sparks: ballistic streaks from the strike point, one burst per return stroke
// ---------------------------------------------------------------------------------------------------
const SPARK_N = 28, SPARK_BURSTS = 3;
const SPARK_VERT = /* glsl */ `
${GLSL.header}
attribute vec3 aId;           // spark j, burst b, slot s
uniform vec2 uResolution;
uniform vec4 uStrike[4];      // x, y, z, seed (<0: off)
uniform vec4 uBurst[12];      // age since the stroke (s, <0 = not yet), amp, speed scale, 0
varying vec4 vInfo;           // brightness, heat, pixel width, depth bias
varying vec2 vUv;
varying float vZ;
vec3 h31(float p) { vec3 p3 = fract(vec3(p) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }
void main() {
  int s = int(aId.z + 0.5), b = int(aId.y + 0.5);
  vec4 st = uStrike[s];
  vec4 bu = uBurst[s * 3 + b];
  if (st.w < 0.0 || bu.x < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 r = h31(aId.x * 7.13 + float(b) * 131.7 + float(s) * 977.3 + st.w);
  vec3 r2 = h31(aId.x * 3.71 + float(b) * 51.7 + st.w * 1.3);
  float life = mix(0.22, 0.75, r2.x);
  float tau = bu.x;
  if (tau > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float ang = r.x * TAU;
  float el = mix(0.12, 1.45, r.y * r.y);
  float spd = mix(2.5, 17.0, r.z * r.z) * bu.z;
  vec3 v = vec3(cos(ang) * cos(el), sin(el), sin(ang) * cos(el)) * spd;
  vec3 g = vec3(0.0, -9.8, 0.0);
  float drag = exp(-1.4 * tau);
  vec3 p = st.xyz + vec3(0.0, 0.25, 0.0) + v * (1.0 - drag) / 1.4 + 0.5 * g * tau * tau;
  vec3 vel = v * drag + g * tau;
  float shutter = 0.035;
  vec3 p2 = p - vel * shutter;
  vec3 v0 = (viewMatrix * vec4(p, 1.0)).xyz, v1 = (viewMatrix * vec4(p2, 1.0)).xyz;
  if (-v0.z < 0.4 || -v1.z < 0.4) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 c0 = projectionMatrix * vec4(v0, 1.0), c1 = projectionMatrix * vec4(v1, 1.0);
  vec2 s0 = (c0.xy / c0.w * 0.5 + 0.5) * uResolution, s1 = (c1.xy / c1.w * 0.5 + 0.5) * uResolution;
  vec2 ab = s0 - s1; float l = length(ab);
  vec2 dir = l > 1e-3 ? ab / l : vec2(1.0, 0.0);
  vec2 nrm = vec2(-dir.y, dir.x);
  float w = 1.1 * max(0.75, uResolution.y / 1080.0);
  // minimum streak length of 2.5 px so distant sparks still read as points
  float ext = w * 1.5;
  vec2 pos = mix(s1, s0, position.x) + dir * (position.x * 2.0 - 1.0) * ext + nrm * position.y * (w + 0.8);
  gl_Position = vec4(pos / uResolution * 2.0 - 1.0, mix(c1.z / c1.w, c0.z / c0.w, position.x), 1.0);
  float fade = pow(1.0 - tau / life, 1.6);
  vInfo = vec4(fade * bu.y, 1.0 - tau / life, w, 0.0);
  vUv = vec2(position.x, position.y);
  vZ = -v0.z;
}
`;
const SPARK_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
varying vec4 vInfo;
varying vec2 vUv;
varying float vZ;
void main() {
  float across = exp(-vUv.y * vUv.y * 2.4);
  float along = smoothstep(0.0, 0.25, vUv.x) * 0.55 + 0.45 * vUv.x;
  vec3 hot = mix(vec3(1.0, 0.55, 0.22), vec3(1.0, 0.92, 0.75), vInfo.y * vInfo.y);
  vec3 col = hot * vInfo.x * 14.0 * across * along;
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  float vis = clamp((zs - vZ + 0.5 + 0.004 * vZ) / (0.6 + 0.004 * vZ), 0.0, 1.0);
  gl_FragColor = vec4(col * vis, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------
// the module
// ---------------------------------------------------------------------------------------------------
function makeRibbonLayer(ctx, maxSeg, layer, sharedU) {
  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const buf = new THREE.InstancedInterleavedBuffer(new Float32Array(maxSeg * STRIDE), STRIDE, 1);
  buf.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('aA', new THREE.InterleavedBufferAttribute(buf, 4, 0));
  geo.setAttribute('aB', new THREE.InterleavedBufferAttribute(buf, 4, 4));
  geo.setAttribute('aC', new THREE.InterleavedBufferAttribute(buf, 4, 8));
  geo.instanceCount = 0;
  const uCl = { value: new THREE.Vector4(1200, 0, 0, layer) };
  const mat = new THREE.ShaderMaterial({
    vertexShader: RIB_VERT, fragmentShader: RIB_FRAG,
    uniforms: ctx.uniforms({ ...sharedU, uCl }),
    transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.visible = false;
  mesh.renderOrder = layer === 0 ? 32 : 30;
  return { geo, buf, mat, mesh, uCl };
}

class Slot {
  constructor(ctx, kind) {
    this.kind = kind;                       // 'cg' | 'ic'
    this.u = {
      uW: { value: new THREE.Vector4(0.12, 0.8, 4.0, 0.62) },
      uB1: { value: new THREE.Vector4(0, 0, 0, 1) },
      uB2: { value: new THREE.Vector4(1, 0, 0, 0) },
      uAtt: { value: new THREE.Vector4(1, 1, 1, 0) },
    };
    this.fine = makeRibbonLayer(ctx, FINE_MAX, 0, this.u);
    this.halo = makeRibbonLayer(ctx, HALO_MAX, 1, this.u);
    this.key = null;       // event id / crawler key currently loaded
    this.t0 = 0;           // film time the event started
    this.ev = null;        // cache entry
    this.alive = false;
    this.lastSeen = -1e9;
  }
  setVisible(v, mask = 7) { this.fine.mesh.visible = v && (mask & 1) !== 0; this.halo.mesh.visible = v && (mask & 2) !== 0; }
  load(data) {
    this.fine.buf.array.set(data.fine.subarray(0, data.nFine * STRIDE));
    this.fine.buf.needsUpdate = true; this.fine.geo.instanceCount = data.nFine;
    this.halo.buf.array.set(data.coarse.subarray(0, data.nCoarse * STRIDE));
    this.halo.buf.needsUpdate = true; this.halo.geo.instanceCount = data.nCoarse;
  }
}

// envelope of one stroke, identical to timeline.strokeEnv (so the bolt flashes in sync with the world light)
function strokeEnv(tau, dur) {
  if (tau < 0) return 0;
  if (tau < 0.012) return tau / 0.012;
  const x = (tau - 0.012) / (dur * 0.5);
  return x > 6 ? 0 : Math.exp(-x);
}
const sT = (s) => (s.t !== undefined ? s.t : s[0]);
const sD = (s) => (s.dur !== undefined ? s.dur : s[1]);
const sA = (s) => (s.amp !== undefined ? s.amp : s[2]);
function hashN(n) { const x = Math.sin(n * 12.9898 + 78.233) * 43758.5453; return x - Math.floor(x); }
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const noise1 = (x) => { const i = Math.floor(x), f = x - i; const u = f * f * (3 - 2 * f); return hashN(i) * (1 - u) + hashN(i + 1) * u; };

// ---------------------------------------------------------------------------------------------------
// atmosphere facts the bolts must agree with (see render/storm.js + storm_vortex_glsl.js)
// ---------------------------------------------------------------------------------------------------
/** world y of the cloud base at (x,z): storm.js baseY = funnel.height + 110, lowered by the wall cloud near the axis */
function cloudBaseAt(state, x, z) {
  const st = state.storm, f = st.funnel;
  const wl = 430 * smooth(0.62, 0.95, st.growth) * (1 - 0.8 * smooth(0.2, 0.9, st.decay));
  const d = Math.hypot(x - (f.pos.x + f.lean.x), z - (f.pos.z + f.lean.y));
  return f.height + 110 - wl * (1 - smooth(200, 1800, d));
}

/** inner wall of the eye (JS twin of funnelROut / holeRadius): numbers are copied, the source state may change afterwards */
function makeWall(F) {
  const H = F.height, W = F.width, touch = F.touch, rope = F.rope;
  const frac = (F.eyeR / Math.max(W, 1)) * (1 - rope);
  const yTip = H * (1 - touch);
  const Rtip = 4 + (W - 4) * smooth(0.55, 1.0, touch);
  const a = Math.max(110, W * 2.5 + 40), b = Math.max(26, W * 1.6);
  const Rtop = a + (b - a) * rope;
  const pw = 1.9 + (1.35 - 1.9) * rope;
  const px = F.pos.x, py = F.pos.y, pz = F.pos.z, lx = F.lean.x * (1 + 1.3 * rope), lz = F.lean.y * (1 + 1.3 * rope);
  const rOut = (y) => { const v = clamp((y - yTip) / Math.max(H - yTip, 1), 0, 1); return Rtip + (Rtop - Rtip) * Math.pow(v, pw); };
  const belly = (y) => 1 + 0.55 * smooth(0.25 * H, 0.9 * H, y) * (1 - rope) * smooth(0.85, 1.0, touch);   // matches storm_vortex_glsl.js (eye bellies out +55%)
  const rIn = (y) => {
    if (y <= H) return rOut(y) * frac * belly(y);
    const RH = rOut(H) * frac * belly(H), d = (y - H) / H;
    return Math.max(RH, Math.min(RH * (1 + 1.2 * d + 0.1 * d * d), 0.46 * y));
  };
  const axis = (y, o) => { const u = clamp(y / H, 0, 2.2), u2 = u * u; o[0] = px + lx * u2; o[1] = pz + lz * u2; return o; };
  const tmp = [0, 0];
  return {
    H, y0: py,
    /** > 0 inside the cavity (metres to the wall surface) */
    margin(x, y, z) { const yr = Math.max(y - py, 3); axis(yr, tmp); return rIn(yr) * 0.97 - Math.hypot(x - tmp[0], z - tmp[1]); },
    radial(x, y, z) { const yr = Math.max(y - py, 3); axis(yr, tmp); const dx = x - tmp[0], dz = z - tmp[1]; const l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; },
    /** pull a point radially onto the wall surface (keeps its height) */
    snap(q) {
      const yr = Math.max(q[1] - py, 3); axis(yr, tmp);
      let dx = q[0] - tmp[0], dz = q[2] - tmp[1]; const d = Math.hypot(dx, dz);
      if (d < 1e-3) { dx = 1; dz = 0; } else { dx /= d; dz /= d; }
      const R = rIn(yr) * 0.97;
      q[0] = tmp[0] + dx * R; q[2] = tmp[1] + dz * R;
    },
  };
}

export class LightningModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.cache = new Map();         // event id -> cached bolt data
    this.ccache = new Map();        // event id -> cached crawler data
    this.cg = [];
    this.ic = [];
    this.icEvents = [];             // in-cloud / eye events of the (deterministic) schedule
    this._cand = [];
    this.tl = null; this.ps = null; // private timeline + state: exact camera / funnel at an event's start time
    this.debug = { bolts: 0, crawlers: 0, segs: 0, gen: 0 };
    const qs = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    this.mask = qs && qs.has('ltmask') ? parseInt(qs.get('ltmask'), 10) : 15;     // dev: 1 fine, 2 halo, 4 glow, 8 sparks
    this.sparkScale = 1;
    this.lod = 0;
  }

  async init() {
    const ctx = this.ctx;
    for (let i = 0; i < N_CG; i++) { const s = new Slot(ctx, 'cg'); this.cg.push(s); ctx.overlay.add(s.halo.mesh, s.fine.mesh); }
    for (let i = 0; i < N_IC; i++) { const s = new Slot(ctx, 'ic'); this.ic.push(s); ctx.overlay.add(s.halo.mesh, s.fine.mesh); }
    // ground glow: instanced billboards (one per cg slot)
    {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      this.glowBuf = new THREE.InstancedInterleavedBuffer(new Float32Array(N_CG * 8), 8, 1);
      this.glowBuf.setUsage(THREE.DynamicDrawUsage);
      geo.setAttribute('aG0', new THREE.InterleavedBufferAttribute(this.glowBuf, 4, 0));
      geo.setAttribute('aG1', new THREE.InterleavedBufferAttribute(this.glowBuf, 4, 4));
      geo.instanceCount = N_CG;
      const mat = new THREE.ShaderMaterial({ vertexShader: GLOW_VERT, fragmentShader: GLOW_FRAG, uniforms: ctx.uniforms({}), transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false });
      this.glow = new THREE.Mesh(geo, mat);
      this.glow.frustumCulled = false; this.glow.renderOrder = 31; this.glow.visible = false;
      ctx.overlay.add(this.glow);
    }
    // the event schedule: createTimeline() is deterministic, so a private copy gives exact strokes / ages for the in-cloud events and
    // lets a crawler look up the camera + funnel of its own start time (seek-proof)
    try {
      const [tm, st] = await Promise.all([import('../core/timeline.js'), import('../core/state.js')]);
      this.tl = tm.createTimeline(); this.ps = st.createState();
      for (const ev of this.tl.events) {
        if (ev.kind === 'cg') continue;
        const rng = mulberry32((ev.seed ^ 0x9e3779b9) >>> 0);
        const eye = !!ev.eye;
        this.icEvents.push({
          id: ev.id, t: ev.t, life: ev.life, amp: ev.amp, seed: ev.seed, eye, rel: ev.rel, pos: ev.center, radius: ev.sheetRadius,
          strokes: ev.strokes.map((q) => ({ t: sT(q), dur: sD(q), amp: sA(q) })),
          crawlT: eye ? 0.5 + 0.4 * rng() : 0.3 + 0.35 * rng(),      // how long the channel takes to creep to its full length
        });
      }
    } catch (e) { /* optional: without the schedule there are simply no crawlers */ }
    // sparks
    {
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, -1, 0, 1, -1, 0, 1, 1, 0, 0, 1, 0]), 3));
      geo.setIndex([0, 1, 2, 0, 2, 3]);
      const ids = new Float32Array(SPARK_N * SPARK_BURSTS * N_CG * 3);
      let k = 0;
      for (let sl = 0; sl < N_CG; sl++) for (let b = 0; b < SPARK_BURSTS; b++) for (let j = 0; j < SPARK_N; j++) { ids[k++] = j; ids[k++] = b; ids[k++] = sl; }
      geo.setAttribute('aId', new THREE.InstancedBufferAttribute(ids, 3));
      geo.instanceCount = SPARK_N * SPARK_BURSTS * N_CG;
      this.uStrike = { value: Array.from({ length: N_CG }, () => new THREE.Vector4(0, 0, 0, -1)) };
      this.uBurst = { value: Array.from({ length: N_CG * SPARK_BURSTS }, () => new THREE.Vector4(-1, 0, 1, 0)) };
      const mat = new THREE.ShaderMaterial({
        vertexShader: SPARK_VERT, fragmentShader: SPARK_FRAG,
        uniforms: ctx.uniforms({ uStrike: this.uStrike, uBurst: this.uBurst }),
        transparent: true, blending: THREE.AdditiveBlending, depthTest: false, depthWrite: false,
      });
      this.sparks = new THREE.Mesh(geo, mat);
      this.sparks.frustumCulled = false; this.sparks.renderOrder = 33; this.sparks.visible = false;
      ctx.overlay.add(this.sparks);
    }
  }

  setQuality(q) {
    this.quality = q;
    this.sparkScale = q && q.density ? Math.min(1, q.density) : 1;
    this.lod = q && q.detail !== undefined && q.detail < 0.8 ? 1 : 0;        // low / med tier: one subdivision level less (half the segments)
  }

  // ------------------------------------------------------------------------------------------------
  _getEvent(a, state) {
    let ev = this.cache.get(a.id);
    if (!ev) {
      const t0 = performance.now();                    // debug statistic only
      const cam = state.cam.pos;
      const dist = Math.hypot(a.base.x - cam.x, a.base.y - cam.y, a.base.z - cam.z);
      const detail = (dist < 250 ? 3 : dist < 700 ? 2 : dist < 2200 ? 1 : 0) - this.lod;
      // the channel has to start INSIDE the cloud: lift a top that ended below the real cloud base (hanging bolts look wrong)
      const cb = cloudBaseAt(state, a.base.x, a.base.z);
      const top = a.top.y < cb + 180 ? { x: a.top.x, y: cb + 180 + 220 * hashN(a.id * 3.7 + 1.3), z: a.top.z } : a.top;
      const data = buildBolt(a.seed | 0, top, a.base, detail);
      const strokes = [];
      for (const s of a.strokes) strokes.push({ t: sT(s), dur: sD(s), amp: sA(s) });
      ev = { id: a.id, data, strokes, eAmp: 1, base: a.base, top };
      this.cache.set(a.id, ev);
      this.debug.gen = performance.now() - t0;
    }
    return ev;
  }

  update(state, dt) {
    this.setQuality(this.ctx.quality);
    const L = state.lightning, t = state.t;
    const cam = state.cam.pos;
    const act = L.active;
    const rainFar = state.storm.rain.far;
    // ------- assign cg events to slots; a slot keeps drawing its cached event for a short afterglow
    for (const s of this.cg) s.seen = false;
    for (let i = 0; i < act.length; i++) {
      const a = act[i];
      if (a.kind && a.kind !== 'cg') continue;
      let slot = null;
      for (const s of this.cg) if (s.alive && s.key === a.id) { slot = s; break; }
      if (!slot) {
        for (const s of this.cg) if (!s.alive) { slot = s; break; }
        if (!slot) { slot = this.cg[0]; for (const s of this.cg) if (s.t0 < slot.t0) slot = s; }
        const ev = this._getEvent(a, state);
        slot.key = a.id; slot.ev = ev; slot.alive = true;
        slot.load(ev.data);
      }
      slot.seen = true; slot.t0 = t - a.age;
      if (a.env > 1e-3) slot.ev.eAmp = Math.max(0.3, a.amp / a.env);
    }
    let nBolt = 0, nSeg = 0, anySpark = false;
    for (let si = 0; si < this.cg.length; si++) {
      const s = this.cg[si];
      if (!s.alive) { s.setVisible(false); this._glowOff(si); this.uStrike.value[si].w = -1; continue; }
      const age = t - s.t0, ev = s.ev;
      const last = ev.strokes[ev.strokes.length - 1];
      const life = last ? last.t + last.dur * 3 + 0.15 : 0.5;
      if (age < -0.02 || age > life + 1.0) { s.alive = false; s.setVisible(false); this._glowOff(si); this.uStrike.value[si].w = -1; continue; }
      anySpark = this._drawBolt(s, si, ev, age, life, state, cam, rainFar) || anySpark;
      nBolt++; nSeg += s.fine.geo.instanceCount + s.halo.geo.instanceCount;
    }
    this.debug.bolts = nBolt; this.debug.segs = nSeg;
    this.glow.visible = nBolt > 0 && (this.mask & 4) !== 0;
    this.glowBuf.needsUpdate = nBolt > 0;
    this.sparks.visible = anySpark && (this.mask & 8) !== 0;
    this._updateCrawlers(state, t, cam, rainFar);
  }

  _glowOff(si) { this.glowBuf.array[si * 8 + 4] = 0; }

  _drawBolt(s, si, ev, age, life, state, cam, rainFar) {
    const strokes = ev.strokes;
    // stroke envelope (== timeline env / eAmp) + persistence terms
    let S = 0, tail = 0, cc = 0, lastT = 0, lastDur = 0.05;
    for (let i = 0; i < strokes.length; i++) {
      const k = strokes[i];
      S += k.amp * strokeEnv(age - k.t, k.dur);
      if (age >= k.t) tail += k.amp * Math.exp(-(age - k.t) / (0.16 + 1.6 * k.dur));
      if (k.t >= lastT) { lastT = k.t; lastDur = k.dur; }
    }
    if (age >= 0 && age < lastT + lastDur * 2.2) cc = 1;          // continuing current keeps the channel faintly alive between strokes
    const fade = 1 - smooth(life, life + 0.9, age);                // end of the afterglow
    const P = age <= 0 ? 0 : Math.min(1.05, age / 0.018);           // stepped-leader grow-in (dim leader, then the return stroke lights the whole channel)
    const leader = P < 1 ? 0.12 + 0.88 * smooth(0.75, 1.0, P) : 1;
    const ampK = Math.pow(clamp(ev.eAmp, 0.4, 3.6), 0.3);          // gentle: a stroke is already hugely overexposed
    const ampW = Math.pow(clamp(ev.eAmp, 0.4, 3.6), 0.45);         // big strokes are fatter channels
    const flick = 0.85 + 0.3 * noise1(age * 83.0 + ev.id * 7.1);
    const Sc = Math.min(S, 1.7);
    const coreB = (Sc * flick * leader + 0.07 * cc * (0.6 + 0.8 * noise1(age * 190.0 + 3.3))) * ampK;
    const glowB = (Sc * 0.9 * leader + 0.55 * Math.min(tail, 1.2) * fade * leader + 0.12 * cc) * ampK;
    const dist = Math.hypot(ev.base.x - cam.x, ev.base.y - cam.y, ev.base.z - cam.z);
    const far = 1 - Math.exp(-dist / 7000);
    const U = s.u;
    U.uW.value.set((0.05 + 0.0006 * Math.min(dist, 900)) * ampW, (0.35 + 0.0016 * Math.min(dist, 3000)) * ampW, (9.0 + 0.0055 * dist) * ampW, 0.62);
    U.uB1.value.set(CORE_HDR * coreB, INNER_HDR * glowB, HALO_HDR * glowB, age < strokes[0].t + 0.1 ? 1.0 : 0.6);
    U.uB2.value.set(P, P < 1 ? 5.0 : 0, 0, 0);
    // air + rain between the bolt and the camera: bluer / dimmer with distance (extinction per metre in .w)
    U.uAtt.value.set(1.0 - 0.10 * far, 1.0 - 0.17 * far, 1.0 - 0.30 * far, 0.00003 + 0.00004 * rainFar);
    const cb = cloudBaseAt(state, ev.base.x, ev.base.z);
    s.fine.uCl.value.set(cb, 0, 0, 0);
    s.halo.uCl.value.set(cb, 0, 0, 1);
    s.setVisible(coreB + glowB > 0.002, this.mask);
    // ground flash glow at the strike point (far strikes: just a hint, the channel itself carries the picture)
    const gb = si * 8, ga = this.glowBuf.array;
    ga[gb] = ev.base.x; ga[gb + 1] = ev.base.y + 0.5; ga[gb + 2] = ev.base.z;
    ga[gb + 3] = 5 + 0.012 * dist;
    ga[gb + 4] = (Sc + 0.5 * Math.min(tail, 1.0) * fade) * ampK * (0.45 + 0.55 * (1 - smooth(1500, 5000, dist))) * (age > 0.004 ? 1 : 0);
    ga[gb + 5] = 1.0 + 0.6 * clamp(S, 0, 1); ga[gb + 6] = hashN(ev.id); ga[gb + 7] = 0;
    // sparks: one burst per return stroke (first SPARK_BURSTS strokes), only when the strike is near enough to see them
    const sk = this.uStrike.value[si];
    const near = 1 - smooth(1400, 3800, dist);
    let on = false;
    if (near > 0.01 && this.sparkScale > 0.2) {
      sk.set(ev.base.x, ev.base.y, ev.base.z, ev.id * 13.37 + 1.0);
      for (let b = 0; b < SPARK_BURSTS; b++) {
        const bu = this.uBurst.value[si * SPARK_BURSTS + b];
        const k = strokes[b];
        if (!k) { bu.x = -1; continue; }
        const a2 = age - k.t - 0.012;
        if (a2 < 0 || a2 > 0.8) { bu.x = -1; continue; }
        bu.set(a2, k.amp * ampK * near * (b === 0 ? 1.0 : 0.7), 0.9 + 0.25 * Math.min(ev.eAmp, 3), 0);
        on = true;
      }
    } else sk.w = -1;
    return on;
  }

  // ------------------------------------------------------------------------------------------------
  // in-cloud / eye crawlers, driven by the schedule (the same events the timeline turns into state.lightning.sheet[])
  _updateCrawlers(state, t, cam, rainFar) {
    const cand = this._cand; cand.length = 0;
    const ics = this.icEvents;
    for (let i = 0; i < ics.length; i++) {
      const e = ics[i];
      if (t < e.t - 0.03) break;                                           // sorted by time
      if (t > e.t + Math.max(e.life, e.crawlT) + 0.5) continue;
      cand.push(e);
    }
    if (cand.length > N_IC) cand.splice(0, cand.length - N_IC);
    for (const s of this.ic) s.seen = false;
    for (let i = 0; i < cand.length; i++) {
      const e = cand[i];
      let slot = null;
      for (const s of this.ic) if (s.alive && s.key === e.id) { slot = s; break; }
      if (!slot) {
        for (const s of this.ic) if (!s.alive) { slot = s; break; }
        if (!slot) { slot = this.ic[0]; for (const s of this.ic) if (s.t0 < slot.t0) slot = s; }
        slot.ev = this._getCrawler(e, state);
        slot.key = e.id; slot.alive = true;
        slot.load(slot.ev.data);
      }
      slot.seen = true; slot.t0 = e.t; slot.e = e;
    }
    let n = 0;
    for (const s of this.ic) {
      if (!s.seen) { s.alive = false; s.setVisible(false); continue; }
      this._drawCrawler(s, t, cam, rainFar);
      n++;
    }
    this.debug.crawlers = n;
  }

  /** where an EYE crawler goes: the point of the inner wall the film camera looks at (sampled at the event's own start time, so
   *  it is identical after a seek). Returns null when the camera is not inside the eye (or looks at the ground / past the walls). */
  _aimWall(e, rng) {
    if (!this.tl) return null;
    const S = this.ps;
    this.tl.evaluate(e.t + 0.03, S);
    const F = S.storm.funnel;
    if (F.touch < 0.9 || S.storm.eye.amount < 0.5) return null;
    const c = S.cam, cx = c.pos.x, cy = c.pos.y, cz = c.pos.z;
    let fx = c.target.x - cx, fy = c.target.y - cy, fz = c.target.z - cz;
    const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    let rx = -fz, rz = fx; const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;        // right = f x up
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;                                // up = right x f
    const tv = Math.tan(c.fov * Math.PI / 360), th = tv * 16 / 9;
    const nx = (rng() * 2 - 1) * 0.5, ny = -0.1 + rng() * 0.7;                                // somewhere in the frame, mostly upper half
    let dx = fx + rx * nx * th + ux * ny * tv, dy = fy + uy * ny * tv, dz = fz + rz * nx * th + uz * ny * tv;
    const dl = Math.hypot(dx, dy, dz); dx /= dl; dy /= dl; dz /= dl;
    const W = makeWall(F);
    if (W.margin(cx, cy, cz) <= 0) return null;                                              // camera outside the eye
    let s0 = 2, s1 = 2, hit = false;
    for (let s = 2; s < 3200; s += Math.max(2, s * 0.03)) {
      const x = cx + dx * s, y = cy + dy * s, z = cz + dz * s;
      if (y - W.y0 < 1.0) return null;                                                       // the ray ends on the ground first
      if (W.margin(x, y, z) <= 0) { s1 = s; hit = true; break; }
      s0 = s;
    }
    if (!hit) return null;
    for (let k = 0; k < 8; k++) { const sm = 0.5 * (s0 + s1); if (W.margin(cx + dx * sm, cy + dy * sm, cz + dz * sm) > 0) s0 = sm; else s1 = sm; }
    const px = cx + dx * s1, py = cy + dy * s1, pz = cz + dz * s1;
    if (py - W.y0 > 1.6 * W.H || py - W.y0 < 3) return null;
    const q = [px, py, pz]; W.snap(q);
    const rad = W.radial(q[0], q[1], q[2]);
    const len = clamp(0.8 * th * s1, 26, 230);
    return { pos: q, tan: [-rad[1], 0, rad[0]], len, vs: 0.2 * len, wall: (p) => W.snap(p) };
  }

  _getCrawler(e, state) {
    let ev = this.ccache.get(e.id);
    if (ev) return ev;
    const rng = mulberry32((e.seed ^ 0x5bd1e995) >>> 0);
    let pos, tan, len, vs, wall = null;
    const aim = e.eye ? this._aimWall(e, rng) : null;
    if (aim) { pos = aim.pos; tan = aim.tan; len = aim.len; vs = aim.vs; wall = aim.wall; }
    else if (e.eye) {
      pos = [e.pos.x, e.pos.y, e.pos.z];
      let rx = e.rel ? e.rel[0] : 1, rz = e.rel ? e.rel[1] : 0;
      const rl = Math.hypot(rx, rz) || 1; rx /= rl; rz /= rl;
      tan = [-rz, 0, rx];
      len = 70 + 110 * rng();
      vs = 0.22 * len;
    } else {
      // anvil crawler: creeps along the underside of the cloud deck
      pos = [e.pos.x, cloudBaseAt(state, e.pos.x, e.pos.z) - 40 + (rng() - 0.3) * 160, e.pos.z];
      const a = rng() * TAU;
      tan = [Math.cos(a), 0, Math.sin(a)];
      len = Math.max(200, Math.min(900, e.radius * 0.5)) * (0.7 + 0.5 * rng());
      vs = 0.1 * len;
    }
    const data = buildCrawler(e.seed | 0, pos, tan, len, vs, 6 - this.lod, wall);
    ev = { data, eye: e.eye, id: e.id, pos };
    if (this.ccache.size > 80) this.ccache.clear();
    this.ccache.set(e.id, ev);
    return ev;
  }

  _drawCrawler(s, t, cam, rainFar) {
    const e = s.e, ev = s.ev;
    const age = t - e.t;
    const P = clamp(age / e.crawlT, 0, 1.05);
    // return-stroke pulses (same envelope as the world flash) + a fainter creeping glow that lasts while the channel grows
    let S = 0;
    for (let i = 0; i < e.strokes.length; i++) S += e.strokes[i].amp * strokeEnv(age - e.strokes[i].t, e.strokes[i].dur);
    const persist = smooth(0.0, 0.04, age) * (1 - smooth(e.crawlT * 0.85, e.crawlT * 0.85 + 0.5, age));
    const amp = (Math.min(S, 1.6) + 0.34 * persist) * clamp(e.amp, 0.4, 1.8);
    const flick = 0.78 + 0.44 * noise1(age * 47.0 + ev.id);
    const dist = Math.hypot(ev.pos[0] - cam.x, ev.pos[1] - cam.y, ev.pos[2] - cam.z);
    const k = amp * flick;
    const U = s.u;
    if (ev.eye) U.uW.value.set(0.10 + 0.0009 * Math.min(dist, 400), 0.6 + 0.0035 * Math.min(dist, 500), 5 + 0.01 * dist, 0.62);
    else U.uW.value.set(0.6 + 0.0006 * Math.min(dist, 3000), 2.2 + 0.0014 * Math.min(dist, 4000), 16 + 0.0045 * dist, 0.6);
    const gk = k;
    U.uB1.value.set(CRAWL_CORE * gk, CRAWL_INNER * gk, CRAWL_HALO * gk, 0.85);
    U.uB2.value.set(P, P < 1 ? 1.4 : 0, 2.2, 0);
    const far = 1 - Math.exp(-dist / 7000);
    U.uAtt.value.set(1.0 - 0.10 * far, 1.0 - 0.17 * far, 1.0 - 0.30 * far, 0.00003 + 0.00004 * rainFar);
    s.fine.uCl.value.set(1e9, 0, 0, 0);       // no cloud softening
    s.halo.uCl.value.set(1e9, 0, 0, 1);
    s.setVisible(k > 0.003, this.mask);
  }
}
