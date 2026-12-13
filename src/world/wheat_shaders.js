// GLSL for the hero wheat crop. See wheat.js for the overall design.
import { GLSL } from '../render/shaderlib.js';
import { GLSL_WHEAT_PAINT } from './ground.js';

// ------------------------------------------------------------------------------------------------------
// Shared helpers (vertex stage): wind field with calm eye, gust ripple, lean law, cheap vertex shadows
// ------------------------------------------------------------------------------------------------------
export const WHEAT_WIND = /* glsl */ `
const vec3 WH_STALK0 = vec3(0.62, 0.43, 0.14);   // = terrain.js WHEAT_LOOK stalk colours (linear)
const vec3 WH_STALK1 = vec3(0.78, 0.60, 0.24);

// 1 inside the dead-calm eye of the grounded funnel (wheat stands perfectly still there), 0 outside
float wheatEyeCalm(vec2 p) {
  float t = sstep(0.5, 0.95, uFunnelB.x);
  float r = length(p - uFunnelA.xy);
  float e = max(uFunnelA.w, 2.0);
  return t * (1.0 - sstep(0.5, 0.9, r / e));
}
// ground-level wind (m/s, xz) as felt by the crop
vec2 wheatWindXZ(vec2 p) {
  vec3 w = windAt(vec3(p.x, 0.6, p.y));
  return w.xz * (1.0 - wheatEyeCalm(p));
}
// travelling gust fronts (visual ripple), roughly [-1,1]: long fronts across the wind, shorter along it
float wheatRipple(vec2 p) {
  vec2 d = uWind.xy;
  float ph = uWindPhase;
  float a = dot(p, d) - ph * 0.95;
  float b = dot(p, vec2(-d.y, d.x));
  float n1 = vnoise(vec2(a * 0.105, b * 0.032) + 4.1);
  float n2 = vnoise(vec2(a * 0.27 + 7.0, b * 0.085));
  float n3 = vnoise(vec2(a * 0.75 + 2.0, b * 0.20));
  return (n1 * 0.55 + n2 * 0.30 + n3 * 0.15 - 0.5) * 2.2;
}
// tip lean (radians from vertical) as a function of wind speed (m/s)
float wheatLean(float v) { return 1.5 * (1.0 - exp(-pow(max(v, 0.0) / 20.0, 1.1))); }
`;

// interleaved gradient noise: structured screen-space dither for the no-MSAA (low) tier (far less speckle than white noise)
export const WHEAT_DITHER = /* glsl */ `
float whIGN(vec2 fc) { return fract(52.9829189 * fract(dot(fc, vec2(0.06711056, 0.00583715)))); }
`;

// ------------------------------------------------------------------------------------------------------
// Near-field "field" pass: one fullscreen pass per frame writes everything the plant vertex shader would
// otherwise recompute per vertex (wind, ripple, lodging, mask, ground height, sun visibility, patch size).
//   F0 = (wind.x, wind.z, ripple, presence)   F1 = (lodge, lodgeDir.x, lodgeDir.z, groundY - baseY)
//   F2 = (sunVisibility, patch noise, 0, 0)
// ------------------------------------------------------------------------------------------------------
export const FIELD_VS = /* glsl */ `
varying vec2 vUv;
void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
export const FIELD_FS = /* glsl */ `
${GLSL.standard}
${GLSL.swath}
${GLSL.terrain}
${GLSL.ground}
${WHEAT_WIND}
uniform vec2 uFieldOrg;
uniform float uFieldSize;
uniform float uFieldBaseY;
varying vec2 vUv;
layout(location = 0) out highp vec4 oF0;
layout(location = 1) out highp vec4 oF1;
layout(location = 2) out highp vec4 oF2;
void main() {
  vec2 p = uFieldOrg + vUv * uFieldSize;
  GroundInfo g = groundAt(p);
  float pres = g.wheat * pow(1.0 - g.clear, 1.5) * (1.0 - 0.9 * g.hedge);
  vec2 wv = wheatWindXZ(p);
  oF0 = vec4(wv, wheatRipple(p), pres);
  vec3 lg = vec3(0.0, 1.0, 0.0);
  if (uTime > 92.0) lg = lodgeAt(p);
  float gy = terrainHeight(p);
  oF1 = vec4(lg.x, lg.yz, gy - uFieldBaseY);
  float vis = sunVisibility(vec3(p.x, gy + 0.78, p.y));
  float patchN = fbm3(p * 0.021 + vec2(3.1, 9.7));
  float mott = fbm3(p * 0.045 + g.hash * 31.0);
  oF2 = vec4(vis, patchN, mott, g.hash);
}
`;

// ------------------------------------------------------------------------------------------------------
// Plant vertex shader (near + mid tiers). One instance = one plant on a world-anchored jittered grid.
// ------------------------------------------------------------------------------------------------------
export const STALK_VS = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.wind}
${WHEAT_WIND}

attribute vec4 aInfo;
uniform vec3 uSunDir;
uniform vec4 uLod;     // x cell size (m), y cells per tile side, z tier (0 near, 1 mid), w width scale
uniform vec4 uRng;     // distance thinning: keep prob = sstep(x,y,d) * (1 - sstep(z,w,d))
uniform vec4 uCfg;     // x base plant height, y keep density, z min pixel width, w camera ground height + 0.5
uniform vec4 uTram;    // tramlines: dir.x, dir.y, spacing, half width
uniform sampler2D uF0, uF1, uF2;   // near-field data (see FIELD_FS)
uniform vec3 uFieldInfo;           // origin.x, origin.z, 1/size
uniform float uFieldBaseY;

varying vec3 vW;
varying vec3 vN;
varying vec4 vSide;    // xyz = ribbon side vector, w = 1 for round (cylinder-normal) parts
varying vec3 vT;
varying vec4 vMisc;    // part, v, u, coverage
varying vec4 vCol;     // albedo, ao
varying vec4 vLit;     // trans, spec, sunlight (shadow x canopy penetration), ripple

// ---- per-plant globals ----
vec2 gP; float gGY, gH, gLs, gLe, gYaw, gLodge, gLodgeK0, gLodgeW, gLift, gHref, gThick, gPxA, gLean, gRip, gWet, gDroop, gVis, gMott, gHash;
vec4 gR1, gR2, gR3;
vec2 gBA, gBB, gLodgeDir, gWd;

vec2 stemBend(float s) {
  vec2 b = gBA * s + gBB * (s * s);
  if (gLodge > 0.001) b = mix(b, gLodgeDir * (1.75 * sstep(gLodgeK0, gLodgeK0 + gLodgeW, s)), gLodge);
  return b;
}
vec3 bendTangent(vec2 b) {
  float phi = length(b);
  float sc = sin(phi) / max(phi, 1e-4);
  return vec3(b.x * sc, cos(phi), b.y * sc);
}
// centre line of the stem at fraction u (0 root .. 1 ear base): 4-interval Simpson integration of the bend
void stemPose(float u, out vec3 P, out vec3 T) {
  vec3 f0 = bendTangent(stemBend(0.0));
  vec3 f1 = bendTangent(stemBend(u * 0.25));
  vec3 f2 = bendTangent(stemBend(u * 0.5));
  vec3 f3 = bendTangent(stemBend(u * 0.75));
  vec3 f4 = bendTangent(stemBend(u));
  vec3 I = (f0 + 4.0 * f1 + 2.0 * f2 + 4.0 * f3 + f4) * (u * gLs / 12.0);
  P = vec3(gP.x, gGY, gP.y) + I;
  P.y = max(P.y + gLift * sstep(gLodgeK0, gLodgeK0 + 0.3, u), gGY + 0.012);
  T = f4;
}
float nodeBump(float u) {
  float a = (u - 0.16) / 0.022, b = (u - 0.40) / 0.022, c = (u - 0.68) / 0.022;
  return exp(-a * a) + exp(-b * b) + exp(-c * c);
}
float leafNode(int j) { return j == 0 ? 0.17 : (j == 1 ? 0.41 : 0.70); }

vec3 ribbonSide(vec3 P, vec3 T) {
  vec3 S = cross(T, uCamPos - P);
  return S / max(length(S), 1e-6);
}
float pxHalf(vec3 P) {
  float z = -(viewMatrix * vec4(P, 1.0)).z;
  return 0.5 * max(z, 0.05) * gPxA * uCfg.z;
}

bool wheatInstance() {
  vec3 org = modelMatrix[3].xyz;
  float cs = uLod.x, nn = uLod.y;
  float id = float(gl_InstanceID);
  float iy = floor(id / nn);
  float ix = id - iy * nn;
  vec2 cw = floor(org.xz / cs + 0.5) + vec2(ix, iy);
  vec3 r1 = hash33(vec3(cw, 3.17));
  vec3 r2 = hash33(vec3(cw, 11.9));
  gP = (cw + 0.5 + (r1.xy - 0.5) * 0.94) * cs;

  // ---- distance based stochastic thinning (LOD cross-fade without popping) ----
  vec2 dv = gP - uCamPos.xz;
  float dy = uCamPos.y - uCfg.w;
  float d = sqrt(dot(dv, dv) + dy * dy);
  float pk = sstep(uRng.x, uRng.y, d) * (1.0 - sstep(uRng.z, uRng.w, d));
  if (r2.z > pk) return false;
  vec3 r3 = hash33(vec3(cw + 57.0, 23.3));
  if (r3.x > uCfg.y) return false;

  // ---- near-field data ----
  vec2 fuv = (gP - uFieldInfo.xy) * uFieldInfo.z;
  if (fuv.x < 0.0 || fuv.y < 0.0 || fuv.x > 1.0 || fuv.y > 1.0) return false;
  vec4 f0 = texture2D(uF0, fuv);
  vec4 f1 = texture2D(uF1, fuv);
  gGY = f1.w + uFieldBaseY;

  // ---- frustum cull (view space, generous margin for the plant extent) ----
  vec4 vp = viewMatrix * vec4(gP.x, gGY + 0.5, gP.y, 1.0);
  float zf = max(-vp.z, 0.0);
  if (vp.z > 1.4 || abs(vp.x) > zf / projectionMatrix[0][0] + 1.4 || abs(vp.y) > zf / projectionMatrix[1][1] + 1.4) return false;

  // ---- where does wheat grow ----
  float q = dot(gP, uTram.xy) + 4.3;
  float lane = abs(fract(q / uTram.z + 0.5) - 0.5) * uTram.z;
  float tf = sstep(uTram.w * 0.8, uTram.w + 0.30, lane);
  float pres = f0.w * tf;
  if (r3.y > pres) return false;
  float edge = sstep(0.0, 0.6, pow(max(f0.w, 0.0), 0.667));
  vec4 f2 = texture2D(uF2, fuv);
  gVis = f2.x;
  vec4 r4 = vec4(hash33(vec3(cw + 13.0, 41.2)), 0.0);
  gR1 = vec4(r1, r4.x); gR2 = vec4(r2, r4.y); gR3 = vec4(r3, r4.z);

  // ---- size ----
  gHref = uCfg.x * (0.97 + 0.12 * f2.y) * mix(0.72, 1.0, edge);
  gH = gHref * (0.93 + 0.14 * r1.z) * (0.9 + 0.1 * tf);
  gLe = 0.078 + 0.022 * r1.y;
  gLs = gH - gLe * 0.92;
  gYaw = r1.x * 6.2831853;
  // area-preserving LOD: the sparser mid-range plants get chunkier with distance so the crop keeps its mass
  gThick = uLod.w * (uLod.z > 0.5 ? mix(1.0, 2.0, sstep(5.0, 16.0, d)) : mix(1.0, 1.2, sstep(2.0, 6.0, d)));
  gPxA = 2.0 / (projectionMatrix[1][1] * uResolution.y);
  gMott = f2.z;
  gHash = f2.w;

  // ---- wind ----
  vec2 wv = f0.xy;
  float vs = length(wv);
  gWd = vs > 0.02 ? wv / vs : uWind.xy;
  gRip = f0.z;
  float amp = sstep(0.0, 3.0, vs);
  float vEff = vs * (1.0 + 0.5 * gRip * amp);
  gWet = uStormMisc.z;
  gLean = (wheatLean(vEff) + 0.07 * gRip * amp + 0.12 * gWet * sstep(0.0, 1.0, vs * 0.5 + 0.2)) * (0.85 + 0.3 * r2.x);
  float psi0 = r2.x * 6.2831853;
  gBA = vec2(cos(psi0), sin(psi0)) * (0.025 + 0.08 * r2.y);
  gBB = gWd * gLean;
  // flutter: coherent along the wind, per-plant frequency, vanishes when the air is still
  float ph = uTime * (1.9 + 1.7 * r3.z) + r2.z * 6.2831853 + dot(gP, gWd) * 0.8;
  float fl = sin(ph) * 0.6 + sin(ph * 1.7 + 2.0) * 0.4;
  float flAmp = 0.07 * sstep(0.2, 5.0, vs) / (1.0 + gLean * gLean);
  gBB += gWd * (fl * flAmp) + vec2(-gWd.y, gWd.x) * (cos(ph * 0.83) * flAmp * 0.6);
  // the camera pushes stalks aside when it is inside the crop
  vec2 toCam = uCamPos.xz - gP;
  float dc = max(length(toCam), 1e-3);
  float push = sstep(0.55, 0.12, dc) * (1.0 - sstep(1.0, 1.5, uCamPos.y - gGY));
  gBB -= toCam / dc * (0.9 * push);
  gDroop = 0.20 + 0.45 * r2.x + 0.35 * min(gLean, 1.0);

  // ---- lodging (swath after the storm) ----
  gLodge = 0.0; gLodgeDir = vec2(1.0, 0.0); gLodgeK0 = 0.1; gLodgeW = 0.36; gLift = 0.0;
  if (f1.x > 0.001) {
    vec2 ld0 = normalize(f1.yz + 1e-5), lp0 = vec2(-ld0.y, ld0.x);
    // patchy lodging: plants go down in streaks along the lay direction (coherent patches), not as salt-and-pepper
    float lpatch = vnoise(vec2(dot(gP, ld0) * 0.07, dot(gP, lp0) * 0.55) + 3.7);
    float thr = mix(r3.z, lpatch, 0.55) * 0.6;
    gLodge = sstep(thr, thr + 0.4, f1.x);
    // combed: neighbours lie almost parallel (small scatter), the direction drifts smoothly over metres; a few plants lie across the others
    float lcross = r3.y > 0.78 ? (r2.y > 0.5 ? 1.0 : -1.0) * (0.55 + 0.6 * r1.y) : 0.0;
    float jit = (r2.y - 0.5) * 0.35 + (vnoise(gP * 0.35) - 0.5) * 0.9 + lcross;
    gLodgeDir = rot2(jit) * ld0;
    gLodgeK0 = 0.10 + 0.22 * r1.x;
    // broken stalks (mostly where the swath thins out): an abrupt kink part-way up, the top hangs over
    float brk = (1.0 - sstep(0.35, 0.9, f1.x)) * 0.5 + 0.12;
    if (r3.y < brk) { gLodgeK0 = 0.30 + 0.40 * r1.x; gLodgeW = 0.05; }
    gLift = 0.06 * r1.z * r1.z;       // stems rest on top of each other (layered straw)
    gDroop *= 1.0 - 0.8 * gLodge;
  }
  return true;
}

// ear axis direction from the stem top tangent
vec3 earAxis(vec3 T) {
  vec2 dd = normalize(gWd * (0.4 + gLean) + vec2(cos(gYaw * 1.7), sin(gYaw * 1.7)) * 0.6);
  return normalize(T + vec3(dd.x, 0.0, dd.y) * tan(gDroop));
}

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  if (!wheatInstance()) return;

  float part = aInfo.x;
  float u = position.x, v = position.y;
  vec3 wp, N, S = vec3(0.0), Tn = vec3(0.0, 1.0, 0.0);
  vec3 col;
  float cov = 1.0, trans = 0.5, spec = 0.15, round1 = 0.0;
  vec3 tint = mix(WH_STALK0, WH_STALK1, clamp(gMott + (gR1.w - 0.5) * 0.35, 0.0, 1.0)) * (0.88 + 0.24 * gHash);
  tint = mix(tint, vec3(0.80, 0.64, 0.36) * (0.85 + 0.30 * gMott), gLodge * 0.6);          // lodged straw is paler
  float yAbs;

  if (part < 0.5) {
    // ------------------------------------------------------------------ STEM
    vec3 P, T; stemPose(u, P, T);
    float nd = nodeBump(u);
    float rad = mix(0.0016, 0.00092, u) * (1.0 + 0.4 * nd) * gThick;
    S = ribbonSide(P, T);
    float rr = max(rad, pxHalf(P));
    cov = rad / rr;
    wp = P + S * (v * rr);
    N = normalize(cross(S, T)); Tn = T; round1 = 1.0;
    float base = 1.0 - sstep(0.0, 0.3, u);
    col = mix(tint * 0.96, vec3(0.30, 0.31, 0.10), base * 0.75);
    col *= 1.0 - 0.28 * clamp(nd, 0.0, 1.0);
    trans = 0.45; spec = 0.10;
  } else if (part < 1.5) {
    // ------------------------------------------------------------------ LEAF
    int j = int(aInfo.y + 0.5);
    float un = leafNode(j) + (gR2.w - 0.5) * 0.05;
    vec3 P0, T0; stemPose(un, P0, T0);
    vec3 ref = abs(T0.x) > 0.9 ? vec3(0.0, 0.0, 1.0) : vec3(1.0, 0.0, 0.0);
    vec3 E1 = normalize(ref - T0 * dot(ref, T0));
    vec3 E2 = cross(T0, E1);
    float az = gYaw + float(j) * 2.75 + (gR3.w - 0.5) * 1.1;
    vec3 a = E1 * cos(az) + E2 * sin(az);
    float g0 = 0.42 + 0.35 * gR2.y + 0.1 * float(j);
    vec3 d0 = normalize(T0 * cos(g0) + a * sin(g0));
    float Ll = (j == 2 ? 0.17 : 0.26) * (0.85 + 0.3 * gR3.x);
    float s = u * Ll;
    float kap = 1.5 + 2.2 * gR2.z;
    vec3 wdir = vec3(gWd.x, 0.0, gWd.y);
    vec3 dir = d0 * s + vec3(0.0, -1.0, 0.0) * (kap * s * s) + wdir * (gLean * s * s * 1.2);
    float fl = sin(uTime * (3.1 + gR1.z) + gR3.y * 6.28 + dot(gP, gWd)) * 0.012 * sstep(0.2, 2.0, gLean * 8.0);
    vec3 Pl = P0 + dir;
    Pl.y = max(Pl.y, gGY + 0.008);
    vec3 Tl = normalize(d0 + vec3(0.0, -2.0 * kap * s, 0.0) + wdir * (gLean * s * 2.4));
    vec3 ah = vec3(d0.x, 0.0, d0.z);
    vec3 Wh = normalize(cross(vec3(0.0, 1.0, 0.0), ah) + 1e-5);
    float tw = (gR1.y - 0.5) * 2.2 * u + (gR3.z - 0.5) * 0.8;
    vec3 Wt = Wh * cos(tw) + cross(Tl, Wh) * sin(tw);
    Wt = normalize(Wt - Tl * dot(Wt, Tl));
    vec3 Nl = normalize(cross(Wt, Tl));
    float wl = 0.0078 * (j == 2 ? 1.05 : 0.95) * gThick * pow(sin(3.14159 * pow(u, 0.55) * 0.97 + 0.05), 0.7) * (1.0 - 0.15 * u);
    float rr = max(wl, pxHalf(Pl));
    cov = wl / rr;
    float fold = aInfo.z;
    wp = Pl + Wt * (v * rr) + Nl * (abs(v) * rr * 0.30 * fold) + Nl * fl * u;
    N = normalize(Nl + Wt * (v * 0.55 * fold));
    Tn = Tl;
    float green = gR3.y > 0.86 ? 0.55 : 0.0;
    vec3 dry = tint * vec3(1.0, 0.98, 0.90);
    col = mix(dry, vec3(0.33, 0.37, 0.09), green * (1.0 - 0.7 * u));
    col = mix(col, tint * 1.12, sstep(0.55, 1.0, u) * 0.6);
    trans = 0.7; spec = 0.04;
  } else if (part < 2.5) {
    // ------------------------------------------------------------------ EAR
    int k = int(aInfo.y + 0.5);
    vec3 P1, T1; stemPose(1.0, P1, T1);
    vec3 E = earAxis(T1);
    float ear_flap = sin(uTime * 2.3 + gR3.z * 6.28 + dot(gP, gWd) * 0.8) * 0.06 * sstep(0.2, 4.0, gLean * 8.0);
    E = normalize(E + vec3(-gWd.y, 0.0, gWd.x) * ear_flap);
    vec3 Pe = P1 + E * (gLe * u);
    float sh = pow(sin(3.14159 * pow(u, 0.8) * 0.985 + 0.02), 0.62);
    float we = (0.0013 + 0.0049 * sh) * gThick * (1.0 + 0.16 * (aInfo.z * 2.0 - 1.0) * sh);
    vec3 ref = abs(E.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 F1 = normalize(cross(E, ref));
    vec3 F2 = cross(E, F1);
    if (k < 3) {
      float ang = gYaw + float(k) * 1.0472 + 0.3;
      S = F1 * cos(ang) + F2 * sin(ang);
    } else {
      S = ribbonSide(Pe, E);
    }
    float rr = max(we, pxHalf(Pe));
    cov = we / rr;
    wp = Pe + S * (v * rr);
    vec3 nf = normalize(cross(S, E));
    if (dot(nf, uCamPos - Pe) < 0.0) nf = -nf;
    N = nf; Tn = E; round1 = 1.0;
    col = tint * vec3(1.10, 1.13, 1.04) * (0.88 + 0.22 * u) + vec3(0.02, 0.015, 0.0);
    col = mix(col, vec3(0.70, 0.42, 0.13), (gR2.y > 0.8 ? 0.35 : 0.0));
    trans = 0.8; spec = 0.14;
  } else {
    // ------------------------------------------------------------------ AWN
    int ai = int(aInfo.y + 0.5);
    float na = max(aInfo.z, 1.0);
    vec3 P1, T1; stemPose(1.0, P1, T1);
    vec3 E = earAxis(T1);
    float fa = float(ai) / na;
    float ue = 0.2 + 0.76 * fract(fa * 1.618 + gR2.z);
    float phi = float(ai) * 2.39996 + gR3.w * 6.2831853;
    vec3 ref = abs(E.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 F1 = normalize(cross(E, ref));
    vec3 F2 = cross(E, F1);
    vec3 rad = F1 * cos(phi) + F2 * sin(phi);
    float sh = pow(sin(3.14159 * pow(ue, 0.8) * 0.985 + 0.02), 0.62);
    vec3 Pa = P1 + E * (gLe * ue) + rad * (0.0035 * sh);
    float La = 0.052 + 0.034 * hash11(float(ai) + gR1.x * 17.0);
    vec3 dA = normalize(E + rad * (0.2 + 0.14 * gR1.y));
    float s = La * u;
    vec3 Pk = Pa + dA * s + rad * (0.9 * s * s) + vec3(0.0, -0.4 * s * s, 0.0);
    vec3 Tk = normalize(dA + rad * (1.8 * s) + vec3(0.0, -0.8 * s, 0.0));
    vec3 flv = vec3(-gWd.y, 0.0, gWd.x);
    Pk += flv * (sin(uTime * 7.0 + float(ai) * 1.9 + gR2.x * 6.0) * 0.0035 * u * u * sstep(0.2, 3.0, gLean * 8.0));
    S = ribbonSide(Pk, Tk);
    float wr = 0.00021 * gThick * (1.0 - 0.7 * u);
    float rr = max(wr, pxHalf(Pk));
    float zv = -(viewMatrix * vec4(Pk, 1.0)).z;
    cov = (wr / rr) * (1.0 - sstep(3.2, 6.0, zv));
    wp = Pk + S * (v * rr);
    N = normalize(cross(S, Tk)); Tn = Tk; round1 = 1.0;
    col = tint * 1.28 + vec3(0.05, 0.04, 0.01);
    trans = 0.9; spec = 0.2;
  }

  // ---- lighting terms that only depend on the plant ----
  yAbs = max(wp.y - gGY, 0.0);
  float hh = clamp(yAbs / max(gHref, 0.2), 0.0, 1.2);
  float ao = mix(0.05, 1.0, pow(clamp(hh, 0.0, 1.0), 1.7));
  float sinE = max(uSunDir.y, 0.04);
  float depth = max(gHref - yAbs, 0.0);
  float pen = exp(-1.25 * depth / sinE);
  float vis = gVis;
  // plants close to the camera that are lodged flat get full sun
  pen = mix(pen, 1.0, gLodge * 0.85);
  ao = mix(ao, 0.85, gLodge * 0.7);

  vW = wp;
  vN = N;
  vSide = vec4(S, round1);
  vT = Tn;
  vMisc = vec4(part, v, u, cov);
  vCol = vec4(col, ao);
  vLit = vec4(trans, spec, vis * pen, vis);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const STALK_FS = /* glsl */ `
${GLSL.standard}
${WHEAT_DITHER}
varying vec3 vW;
varying vec3 vN;
varying vec4 vSide;
varying vec3 vT;
varying vec4 vMisc;
varying vec4 vCol;
varying vec4 vLit;

void main() {
  float cov = vMisc.w;
#ifndef WHEAT_A2C
  if (cov < whIGN(gl_FragCoord.xy)) discard;
#endif
  float part = vMisc.x, v = vMisc.y, u = vMisc.z;
  vec3 V = normalize(uCamPos - vW);
  vec3 N = normalize(vN);
  vec3 alb = vCol.rgb;
  if (vSide.w > 0.5) {
    N = normalize(vSide.xyz * v + N * sqrt(max(1.0 - v * v, 0.0)));
  } else if (!gl_FrontFacing) {
    N = -N;
  }
  if (part > 1.5 && part < 2.5) {
    // ear: spikelet scales and grooves
    float row = u * 15.0 + v * 0.35;
    float f = fract(row);
    float ridge = sstep(0.0, 0.4, f) * sstep(1.0, 0.6, f);
    alb *= mix(0.74, 1.10, ridge);
    N = normalize(N + vT * (f - 0.5) * 0.55);
  } else if (part > 0.5 && part < 1.5) {
    // leaf: midrib + veins
    alb *= 1.0 - 0.14 * (1.0 - sstep(0.0, 0.14, abs(v)));
    alb *= 0.95 + 0.05 * sin(v * 26.0);
  }
  // wet straw: darker and a little glossier, but never milky (thin stems would otherwise mirror the sky)
  float wet = uStormMisc.z;
  alb *= mix(1.0, 0.76, wet);
  Surf s = defaultSurf();
  s.albedo = alb;
  s.N = N; s.V = V; s.P = vW;
  s.rough = 0.62; s.spec = vLit.y * (1.0 + 0.8 * wet); s.ao = vCol.a; s.trans = vLit.x;
  s.shadow = vLit.z;
  vec3 col = shadeSurf(s);
  // light scattered inside the crop: what the canopy blocks from the direct sun comes back as a warm diffuse glow
  float pen = clamp(vLit.z / max(vLit.w, 0.02), 0.0, 1.0);
  col += alb * uSunColor * vLit.w * (1.0 - pen) * (0.07 + 0.06 * vLit.x) * vec3(1.0, 0.86, 0.62);
  // forward scattering of thin strands/ears when looking toward the sun (backlit glow)
  float fs = pow(saturate(dot(-uSunDir, V)), 6.0);
  float k = part > 2.5 ? 0.8 : (part > 1.5 ? 0.35 : 0.12);
  col += alb * uSunColor * vLit.z * fs * k * 0.8;
  gl_FragColor = vec4(col, cov);
}
`;

// ------------------------------------------------------------------------------------------------------
// Canopy shells (far tier): N stacked, alpha-tested layers over a clipmap grid, shaded like the crop top.
// The vertex shader keeps whole triangles whose 3x3 neighbourhood grows wheat; the fragment shader draws the
// crisp field / track / hedge edge from the baked ground map (no stair-stepped boundaries).
// Round 4: the colour comes from the painted ground's own functions (GLSL_WHEAT_PAINT + the same streak / row / lane / headland
// treatment as terrain.js matWheat), sun + cloud shadows are evaluated per fragment with soft borders (no ring-dependent shading,
// no straight cuts), the noise texture is mip-mapped (no shimmer), all four rings share one centre (no seam grid).
// ------------------------------------------------------------------------------------------------------
export const WHEAT_PAINTLIB = /* glsl */ `
const vec2 WH_TRAM_DIR = vec2(0.98558, -0.16918);     // = terrain.js TRAM_DIR (wheat.js TRAM_ANGLE 0.17)
const vec2 WH_TRAM_PERP = vec2(0.16918, 0.98558);
// value noise on a stretched / rotated lattice, faded to its mean when the pixel footprint covers a lattice cell (terrain.js vnFrame)
float whVnF(vec2 p, vec2 dpx, vec2 dpy, vec2 axA, vec2 axB, vec2 f, float seed) {
  vec2 q = vec2(dot(p, axA), dot(p, axB)) * f;
  vec2 dqx = vec2(dot(dpx, axA), dot(dpx, axB)) * f, dqy = vec2(dot(dpy, axA), dot(dpy, axB)) * f;
  float k = max(max(abs(dqx.x), abs(dqx.y)), max(abs(dqy.x), abs(dqy.y)));
  if (k > 0.55) return 0.5;
  return 0.5 + (vnoise(q + seed) - 0.5) * (1.0 - smoothstep(0.18, 0.55, k));
}
float whVnf(vec2 p, float freq, float fp) {             // terrain.js vnf
  float k = fp * freq;
  if (k > 0.55) return 0.5;
  return 0.5 + (vnoise(p * freq) - 0.5) * (1.0 - smoothstep(0.18, 0.55, k));
}
// box-filtered coverage of periodic stripes (terrain.js stripeCov)
float whStripeCov(float q, float period, float halfW, float fpq) {
  if (fpq > period * 0.45) return min(2.0 * halfW / period, 1.0);
  float d = abs(fract(q / period + 0.5) - 0.5) * period;
  float w = max(fpq, 0.01) * 0.5;
  return clamp((min(d + w, halfW) - max(d - w, -halfW)) / (2.0 * w), 0.0, 1.0);
}
// sun shadow cascades with a soft border + cloud shadow with a soft border and the calm-eye compression (terrain.js sunShadowSoft /
// cloudShadowSoft): from the air a hard rectangle edge would show as a straight cut across the fields
float whSunVis(vec3 wp) {
  vec4 c0 = uShadowMat0 * vec4(wp, 1.0);
  vec3 s0 = c0.xyz * 0.5 + 0.5;
  float e0 = max(abs(c0.x), abs(c0.y));
  vec4 c1 = uShadowMat1 * vec4(wp, 1.0);
  vec3 s1 = c1.xyz * 0.5 + 0.5;
  float e1 = max(abs(c1.x), abs(c1.y));
  float sh1 = 1.0;
  if (e1 < 1.0 && s1.z < 1.0 && s1.z > 0.0) {
    sh1 = shadowPCF(uShadowMap1, s1, uShadowInfo.y, uShadowInfo.w);
    sh1 = mix(sh1, 1.0, max(smoothstep(0.62, 1.0, e1), smoothstep(0.80, 1.0, s1.z)));
  }
  sh1 = mix(1.0, sh1, sstep(0.015, 0.05, uSunDir.y));   // sun below ~1-3 deg: object shadows are km long, far beyond the cascade -> no cut-off rectangle (afterglow aerials)
  float sh = sh1;
  if (e0 < 1.0 && s0.z < 1.0 && s0.z > 0.0) {
    float sh0 = shadowPCF(uShadowMap0, s0, uShadowInfo.x, uShadowInfo.z);
    sh = mix(sh0, sh1, sstep(0.78, 1.0, e0));
  }
  vec2 uv = (wp.xz - uCloudShadowRect.xy) / uCloudShadowRect.zw;
  vec2 e = min(uv, 1.0 - uv);
  float w = smoothstep(0.0, 0.08, min(e.x, e.y));
  float cs = mix(1.0, texture2D(uCloudShadow, clamp(uv, 0.002, 0.998)).r, w);
  cs = mix(cs, 0.78 + 0.22 * cs, uStormMisc.x);
  return sh * cs;
}
`;

export const CANOPY_VS = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.wind}
${GLSL.swath}
${GLSL.terrain}
${GLSL.ground}
${WHEAT_WIND}

uniform vec3 uSunDir;
uniform vec2 uCenter;
uniform float uCell;
uniform vec4 uCan;     // x base height, y shell count, z ring level, w quality (1 = full)

varying vec3 vW;
varying vec4 vA;       // h (shell height fraction), sun penetration through the crop, ao, Hs (height of the shell stack)
varying vec4 vWin;     // displacement xz (m), lean, ground height
varying vec4 vLg;      // lodge amount, lodge dir xz, flatten

float wheatPresAt(vec2 p) {
  GroundInfo g = groundAt(p);
  return g.wheat * pow(1.0 - g.clear, 1.5) * (1.0 - 0.9 * g.hedge);
}

void main() {
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  vec2 xz = uCenter + position.xy * uCell;
  GroundInfo g = groundAt(xz);
  float pres = g.wheat * pow(1.0 - g.clear, 1.5) * (1.0 - 0.9 * g.hedge);
  // a vertex is dropped only when nothing within one cell grows wheat: every triangle is then kept or dropped as a whole
  float pm = pres;
  if (pm < 0.02) {
    float c = uCell;
    pm = max(max(wheatPresAt(xz + vec2(c, 0.0)), wheatPresAt(xz - vec2(c, 0.0))), max(wheatPresAt(xz + vec2(0.0, c)), wheatPresAt(xz - vec2(0.0, c))));
    pm = max(pm, max(max(wheatPresAt(xz + vec2(c, c)), wheatPresAt(xz - vec2(c, c))), max(wheatPresAt(xz + vec2(c, -c)), wheatPresAt(xz + vec2(-c, c)))));
    if (pm < 0.02) return;
  }
  float gy = terrainHeight(xz);
  float ns = max(uCan.y, 1.0);
  float kf = float(gl_InstanceID) / max(ns - 1.0, 1.0);
  float h = mix(0.12, 1.0, 1.0 - pow(1.0 - kf, 1.6));
  if (uCan.z > 2.5 && h < 0.95) return;          // outermost ring (>= 128 m): only the crown shell is ever visible

  float patchN = fbm3(xz * 0.021 + vec2(3.1, 9.7));
  float Hc = uCan.x * (0.97 + 0.12 * patchN);

  vec2 wv = wheatWindXZ(xz);
  float vs = length(wv);
  vec2 wd = vs > 0.02 ? wv / vs : uWind.xy;
  float rip = wheatRipple(xz);
  float amp = sstep(0.0, 3.0, vs);
  float vEff = vs * (1.0 + 0.5 * rip * amp);
  float wet = uStormMisc.z;
  float lean = wheatLean(vEff) + 0.07 * rip * amp + 0.12 * wet * sstep(0.0, 1.0, vs * 0.5 + 0.2);

  float L = 0.0; vec2 ld = vec2(1.0, 0.0);
  if (uTime > 92.0) {
    vec3 lg = lodgeAt(xz);
    L = lg.x; ld = lg.yz;
  }
  // wind alone only bends the real plants over (the crown stays at ~55 % height at 80 m/s); only the swath (lodging) lays the crop flat
  float windFlat = sstep(0.85, 1.5, lean);
  float flat1 = max(L, windFlat * 0.5);
  float Hs = Hc * mix(mix(1.0, 0.55, windFlat), 0.17, L);
  vec2 disp = wd * (lean * h * h * 0.34 * Hc * (1.0 - L)) + ld * (L * h * 0.40 * Hc);
  // gently undulating shells (breaks up the parallel layers seen at grazing angles)
  float bump = (vnoise(xz * 0.30 + h * 9.0) - 0.5) * 0.12 * Hs * sstep(0.1, 0.5, h) * (1.0 - sstep(0.55, 0.95, h));
  vec3 wp = vec3(xz.x + disp.x, gy + h * Hs + bump, xz.y + disp.y);

  float sinE = max(uSunDir.y, 0.04);
  float pen = exp(-1.25 * (1.0 - h) * Hs / sinE);
  pen = mix(pen, 1.0, flat1 * 0.8);
  float ao = mix(0.05, 1.0, pow(h, 1.7));
  ao = mix(ao, 0.9, flat1 * 0.7);

  vW = wp;
  vA = vec4(h, pen, ao, Hs);
  vWin = vec4(disp, lean, gy);
  vLg = vec4(L, ld, flat1);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}
`;

export const CANOPY_FS = /* glsl */ `
${GLSL.standard}
${WHEAT_DITHER}
${GLSL.ground}
${WHEAT_WIND}
${GLSL_WHEAT_PAINT}
${WHEAT_PAINTLIB}
uniform vec4 uCan;
uniform vec4 uTram;
uniform vec4 uFade;       // x,y: the shells dissolve into the painted ground between these distances; z,w: lower layers vanish (crown = opaque average surface)
uniform sampler2D uWN;    // own mip-mapped RGBA white noise (the shared uNoise has no mip chain and aliases)
varying vec3 vW;
varying vec4 vA;
varying vec4 vWin;
varying vec4 vLg;

void main() {
  vec3 toC = uCamPos - vW;
  float d = length(toC);
  float h = vA.x;
  vec2 p = vW.xz - vWin.xy;                      // root position (the noise columns lean with the wind)
  vec2 dpx = dFdx(p), dpy = dFdy(p);
  float fw = max(length(dpx), length(dpy));      // pixel footprint on the ground (m)
  float L = vLg.x;
  // understory shells appear earlier than the crown shells (the soil never shows through the mid-range crop)
  // seen at a grazing angle (camera near crop height) the real 3D plants stay in charge twice as far out; from above the shells take over early
  float sinEl = clamp((uCamPos.y - vW.y) / max(d, 0.1), 0.0, 1.0);
  float de = d * mix(0.5, 1.0, sstep(0.03, 0.35, sinEl));
  float midK = sstep(0.25, 0.4, h) * (1.0 - sstep(0.8, 0.9, h));   // intermediate layers (between understory and crown)
  float fn = mix(sstep(2.4 + 3.6 * h, 6.0 + 5.0 * h, de), sstep(11.0, 32.0, de), midK);
  float ff = 1.0 - sstep(uFade.x, uFade.y, d);
  float fade = fn * ff;
  if (fade < 0.01) discard;
  float opaque = sstep(uFade.z, uFade.w, d);
  if (opaque > 0.995 && h < 0.95) discard;       // far away only the crown shell remains (an opaque average surface)
  GroundInfo gf = groundAt(p);
  float presF = gf.wheat * pow(1.0 - gf.clear, 1.5) * (1.0 - 0.9 * gf.hedge);
  if (presF < 0.05) discard;
  // tramlines (bare lanes): real holes while resolved, painted into the colour (as terrain.js does) once they get sub-pixel
  float lq = dot(p, uTram.xy) + 4.3;
  float lane = abs(fract(lq / uTram.z + 0.5) - 0.5) * uTram.z;
  float tfS = sstep(uTram.w * 0.8, uTram.w + 0.3, lane);
  float fpq = abs(dot(dpx, uTram.xy)) + abs(dot(dpy, uTram.xy));
  float tf = mix(tfS, 1.0, sstep(0.10, 0.40, fpq));
  // stalk-scale noise field (mip-mapped: filters to its mean with distance instead of shimmering)
  vec2 pn = p, dnx = dpx, dny = dpy;
  if (L > 0.01) { // lodged straw: features stretched along the lay direction
    vec2 ld = vLg.yz, lp = vec2(-ld.y, ld.x);
    pn = mix(p, vec2(dot(p, ld) * 0.30, dot(p, lp) * 1.5), L);
    dnx = mix(dpx, vec2(dot(dpx, ld) * 0.30, dot(dpx, lp) * 1.5), L);
    dny = mix(dpy, vec2(dot(dpy, ld) * 0.30, dot(dpy, lp) * 1.5), L);
  }
  vec2 q1 = pn * (22.0 / 256.0), q2 = pn * (67.0 / 256.0) + 0.37;
  float n1 = textureGrad(uWN, q1, dnx * (22.0 / 256.0), dny * (22.0 / 256.0)).r;
  float n2 = textureGrad(uWN, q2, dnx * (67.0 / 256.0), dny * (67.0 / 256.0)).g;
  float n = mix(n1, n2, 0.4);
  float tpp = fw * 22.0;
  float soft = mix(0.16, 0.5, sstep(0.35, 2.2, tpp));
  float edgeF = sstep(0.0, 0.6, 1.0 - gf.clear);   // thinner / shorter crop along the headland
  float c = mix(0.98, 0.88, sstep(0.3, 1.0, h));
  c -= (1.0 - edgeF) * 0.16 * sstep(0.45, 1.0, h);
  c = mix(1.03, c, sstep(0.12, 0.6, h));          // dense understory
  c = mix(c, 0.97, L * 0.8);
  float aShape = clamp((c - n) / soft + 0.5, 0.0, 1.0);
  // far away the canopy becomes an opaque average surface
  aShape = mix(aShape, h > 0.95 ? 1.0 : 0.0, opaque);
  float aFade = tf * sstep(0.05, 0.5, presF) * fade;
  // the fades (distance hand-over, tramlines, field edge) are decided per pixel by a structured dither, decorrelated per layer: a plain
  // alpha-to-coverage ramp quantises to 5 levels (4x MSAA) and printed concentric contour bands on the crop seen from above
  float dth = fract(whIGN(gl_FragCoord.xy) + h * 0.7548776662);
  float a = aShape * (aFade > dth ? 1.0 : 0.0);
#ifndef WHEAT_A2C
  // no MSAA (low tier): crisp alpha test for the texture + the structured dither for the fades -> no salt-and-pepper noise
  if (aShape < 0.5 || aFade <= dth) discard;
  a = 1.0;
#endif
  if (a < 0.01) discard;

  // ---- colour: the painted ground's own functions, so the crown shell continues the paint exactly at the seam
  vec3 pal = wpTone(p, gf.hash, fw);
  float sd = gf.hash * 57.0;
  float bands = whVnF(p, dpx, dpy, WH_TRAM_PERP, WH_TRAM_DIR, vec2(1.0 / 170.0, 1.0 / 3.4), sd) - 0.5;
  float comb1 = whVnF(p, dpx, dpy, WH_TRAM_PERP, WH_TRAM_DIR, vec2(1.0 / 26.0, 1.0 / 0.95), sd + 3.0) - 0.5;
  float comb2 = whVnF(p, dpx, dpy, WH_TRAM_PERP, WH_TRAM_DIR, vec2(1.0 / 6.0, 1.0 / 0.30), sd + 9.0) - 0.5;
  pal *= 1.0 + 0.20 * bands + 0.16 * comb1 + 0.14 * comb2;
  pal *= 1.0 + 0.12 * (whVnf(p, 1.3, fw) - 0.5);                                   // ear speckle (only when resolved)
  float rowsK = 1.0 - smoothstep(0.02, 0.06, fw);                                  // drill rows (0.17 m), only while resolved
  if (rowsK > 0.01) {
    float ca = cos(gf.hash * 6.2831 + 0.5), sa = sin(gf.hash * 6.2831 + 0.5);
    float qx = ca * p.x - sa * p.y;
    pal *= 1.0 - 0.05 * rowsK * sin(qx * 6.2831 / 0.17);
  }
  float laneK = floor(lq / uTram.z + 0.5);
  float lv = smoothstep(0.22, 0.70, whVnf(vec2(dot(p, WH_TRAM_PERP) * 0.045, laneK * 7.3 + gf.hash * 9.0), 1.0, fw * 0.045));
  pal = mix(pal, pal * vec3(0.84, 0.77, 0.64), clamp(whStripeCov(lq, uTram.z, uTram.w, fpq) * 0.62 * lv * sstep(0.10, 0.40, fpq), 0.0, 1.0));
  pal = mix(pal, vec3(0.36, 0.26, 0.13), gf.hedge * 0.35);                         // bare dust at the very edge of the field (baked hedge weight ~ edge < 2.6 m)
  // gust waves: the painted crop's field (wpGust) far away, the travelling ripple close up
  float wamp = sstep(0.03, 0.40, vWin.z) * (1.0 - L);
  float gustP = 1.0 + 0.8 * (wpGust(p, fw) - 0.45) * smoothstep(1.0, 5.0, uWind.z);
  float waveN = 1.0 + clamp(wheatRipple(p) * 1.9, -1.0, 1.0) * wamp;
  float gw = mix(waveN, gustP, sstep(40.0, 100.0, d));
  pal *= mix(1.0, gw, sstep(0.25, 0.8, h));

  // ear-scale variation; lower layers are darker / greener, the crown matches the paint
  float v1 = mix(n1, n2, 0.5);
  vec3 alb = pal * (0.88 + 0.24 * v1);
  alb = mix(alb * vec3(0.52, 0.48, 0.40), alb, sstep(0.2, 1.0, h));
  alb = mix(alb, vec3(0.20, 0.17, 0.06) * (0.65 + 0.7 * n2), (1.0 - sstep(0.1, 0.55, h)) * 0.6);
  // lodged straw = the painted swath's own model (terrain.js applyLodge): pale straw with dark combed streaks along the lay direction, wavy; plus
  // a stem-scale octave while resolved. Patchy at the swath edge (broken-stalk streaks) instead of a smooth blend.
  float stL = 0.5, Lc = 0.0;
  vec3 ldv3 = vec3(vLg.y, 0.0, vLg.z);
  if (L > 0.01) {
    vec2 ldv = vLg.yz, ppv = vec2(-ldv.y, ldv.x);
    vec2 pw = p + 13.0 * (vec2(vnoise(p * 0.0085 + 2.3), vnoise(p * 0.0085 + 8.1)) - 0.5);
    float s1 = whVnF(pw, dpx, dpy, ldv, ppv, vec2(1.0 / 26.0, 1.0 / 0.85), 0.0);
    float s2 = whVnF(pw, dpx, dpy, ldv, ppv, vec2(1.0 / 120.0, 1.0 / 4.2), 7.0);
    float s3 = whVnF(pw, dpx, dpy, ldv, ppv, vec2(1.0 / 4.0, 1.0 / 0.21), 3.0);
    float s4 = whVnF(pw, dpx, dpy, ldv, ppv, vec2(1.0 / 0.9, 1.0 / 0.045), 11.0);
    float sp = whVnF(pw, dpx, dpy, ldv, ppv, vec2(1.0 / 14.0, 1.0 / 1.8), 21.0);
    stL = s1 * 0.30 + s2 * 0.50 + s3 * 0.20;
    stL = clamp(0.5 + (stL - 0.5) * 1.6, 0.0, 1.0);
    stL = clamp(stL + (s4 - 0.5) * 0.45, 0.0, 1.0);
    Lc = clamp((L - (0.85 - 0.7 * sp)) * 6.0 + 0.5, 0.0, 1.0);
    vec3 lodged = vec3(0.78, 0.62, 0.34) * (0.50 + 1.00 * stL);
    lodged = mix(lodged, lodged * vec3(0.80, 0.70, 0.55), sstep(0.55, 0.0, stL) * 0.5);
    lodged *= mix(0.55, 1.0, sstep(0.2, 1.0, h));                    // the pile of stems: lower layers darker
    alb = mix(alb, lodged, Lc * 0.84);
  }
  float wet = uStormMisc.z;
  alb *= mix(1.0, 0.80, wet);

  vec3 V = toC / d;
  // canopy normal: up, bent toward the sun for the soft wheat look (same as the painted crop: terrain.js lightGround)
  vec3 up = vec3(0.0, 1.0, 0.0);
  vec3 Nc = normalize(up + uSunDir * mix(0.55, 0.05, sstep(80.0, 180.0, d)) * (1.0 - 0.6 * L));
  if (!gl_FrontFacing) Nc = -Nc;
  float gy = vWin.w, Hs = vA.w;
  float vis = whSunVis(vec3(p.x, gy + 0.8 * Hs, p.y));
  float shadow = vis * vA.y;
  Surf s = defaultSurf();
  s.albedo = alb;
  s.N = Nc; s.V = V; s.P = vW;
  s.rough = 0.7; s.spec = 0.0;
  s.ao = max(vA.z, 0.14 * (1.0 - 0.6 * L)); s.trans = 0.6 * (1.0 - 0.6 * L);   // light scatters inside the crop: the base is never black
  s.shadow = shadow;
  s.wet = wet * 0.3;
  vec3 col = shadeSurf(s);
  col += alb * uSunColor * (0.03 * mix(0.35, 1.0, shadow)) * s.ao;                              // warm bounce from the golden fields (as the paint)
  col += alb * uSunColor * vec3(1.0, 0.86, 0.62) * (0.05 * (1.0 - shadow)) * (1.0 - L);          // light scattered inside the crop: a shaded canopy stays gold
  if (Lc > 0.01) {
    // Kajiya-Kay glint: straw lying flat along the lay direction glints where it lines up with sun and eye (same model as the terrain's swath)
    float tl = dot(ldv3, uSunDir), tv = dot(ldv3, V);
    float kk = pow(saturate(tl * tv + sqrt(max(1.0 - tl * tl, 0.0)) * sqrt(max(1.0 - tv * tv, 0.0))), 14.0);
    col += alb * uSunColor * shadow * kk * Lc * (0.30 + 0.70 * stL) * 1.25 * sstep(0.5, 1.0, h);
  }
  float fsc = pow(saturate(dot(-uSunDir, V)), 6.0);
  col += alb * uSunColor * shadow * fsc * 0.16 * sstep(0.5, 1.0, h);
  gl_FragColor = vec4(col, a);
}
`;
