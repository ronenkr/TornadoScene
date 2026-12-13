// The storm FIELD for renderer B: analytic envelopes (tower, base, wall cloud, shelf, anvil, rain curtains,
// funnel / eye wall, dust) + noise erosion + lighting helpers. Shared by the march pass and the cloud-shadow
// pass. World coordinates in, storm-relative inside (P = p - centre, y above storm ground level).
import { GLSL } from './shaderlib.js';

const F = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(+x.toPrecision(7)));

export const FIELD = (T) => /* glsl */ `
uniform sampler3D tNoise;
uniform vec4 uSt0;       // centre.x, centre.z, groundY, growth
uniform vec4 uSt1;       // intensity, decay, rainFar, shelf
uniform vec4 uSt2;       // anvil dir x, z, wallCloud amount, eye opening
uniform vec4 uSt3;       // rainbow, funnelVis (0..1), pendantLen (m), debris scale
uniform vec4 uSheet[3];  // world pos xyz + radius
uniform vec3 uSheetA;    // amplitudes
uniform vec4 uFunnelA, uFunnelB, uFunnelC, uStormMisc;

#define SIG_CLOUD ${F(T.sigCloud)}
#define SIG_RAIN ${F(T.sigRain)}
#define EDGE_W ${F(T.edgeW)}

float gGrow, gInt, gTop, gLean, gH, gWall, gRainFar;
vec2 gA;

void fieldSetup() {
  gGrow = uSt0.w; gInt = uSt1.x; gRainFar = uSt1.z;
  gTop = ${F(T.towerTop[0])} + ${F(T.towerTop[1])} * gGrow;
  gLean = ${F(T.towerLean[0])} + ${F(T.towerLean[1])} * gGrow;
  gH = uFunnelC.x;
  gA = uSt2.xy;
  gWall = uSt2.z;
}
vec3 toStorm(vec3 p) { return vec3(p.x - uSt0.x, p.y - uSt0.z, p.z - uSt0.y); }

float smn(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float ell(vec3 p, vec3 r) { float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-6); }
vec4 nz3(vec3 P, float tile) { return textureLod(tNoise, P / tile, 0.0); }

// ---------------- envelopes (inside depth in metres, > 0 inside) ----------------
const vec4 TB[6] = vec4[6](
  vec4(0.20, 2600.0, 1900.0, 0.02), vec4(0.38, 2900.0, 2300.0, 0.14), vec4(0.55, 3000.0, 2500.0, 0.34),
  vec4(0.70, 2700.0, 2200.0, 0.60), vec4(0.83, 2300.0, 1800.0, 0.85), vec4(0.93, 1600.0, 1300.0, 1.00));

float towerS(vec3 P) {
  float d = 1e9;
  for (int i = 0; i < 6; i++) {
    vec4 b = TB[i];
    vec2 c = gA * (gLean * b.w);
    vec3 q = vec3(P.x - c.x, P.y - b.x * gTop, P.z - c.y);
    d = smn(d, ell(q, vec3(b.y, b.z, b.y)), 1400.0);
  }
  return min(-d, P.y - gH);
}
// base: flat-bottomed dome (rain-free base); sBot is the flat underside
float baseS(vec3 P, out float sBot) {
  vec3 q = vec3(P.x - ${F(T.baseOff[0])}, P.y - gH, P.z - ${F(T.baseOff[1])});
  sBot = P.y - gH;
  return -ell(q, vec3(${F(T.baseR)}, ${F(T.baseTop)}, ${F(T.baseR)}));
}
float wallS(vec3 P) {
  vec2 fa = uFunnelA.xy - uSt0.xy;
  float yb = gH - ${F(T.wallDrop)} * gWall;
  vec3 q = vec3(P.x - fa.x, P.y - (yb + ${F(T.wallRy)}), P.z - fa.y);
  return -ell(q, vec3(${F(T.wallRh)}, ${F(T.wallRy)}, ${F(T.wallRh)}));
}
float anvilS(vec3 P, out float k0o) {
  vec2 A = gA, B = vec2(-A.y, A.x);
  float L = ${F(T.anvilLen)} * (0.40 + 0.60 * gGrow);
  float W = ${F(T.anvilHW)} * (0.50 + 0.50 * gGrow);
  float Lu = ${F(T.anvilUp)};
  vec2 q = P.xz - A * gLean;
  float ua = dot(q, A), wa = dot(q, B);
  float a = 0.5 * (L + Lu), c = 0.5 * (L - Lu);
  vec2 e = vec2((ua - c) / a, wa / W);
  float k0 = length(e);
  float k1 = length(e / vec2(a, W));
  float sLat = -(k0 * (k0 - 1.0) / max(k1, 1e-6));
  k0o = k0;
  // mammatus: pouches hanging below the underside, strongest toward the rim and downwind
  float mamK = sstep(0.18, 0.62, k0) * (0.55 + 0.45 * sstep(-0.2, 0.5, e.x));
  vec4 nm = nz3(vec3(P.x, 0.0, P.z) + vec3(0.0, 4300.0, 0.0), 4200.0);
  float pouch = pow(clamp(nm.g * 1.25 - 0.1, 0.0, 1.0), 1.4) * 0.75 + 0.25 * nm.b;
  float yb = ${F(T.anvilBot)} - ${F(T.mamDepth)} * mamK * pouch;
  float yt = ${F(T.anvilBot)} + 500.0 + ${F(T.anvilThick)} * sstep(1.0, 0.1, k0);
  return min(sLat, min(P.y - yb, yt - P.y));
}

// ---------------- erosion noise (cauliflower) ----------------
// domed Worley: w = 1 - 1.05 F1 is stored in the texture; dome(F1) is 1 at a cell centre and falls to 0 at the creases
// with a spherical profile -> rounded bumps separated by narrow valleys (the cauliflower look).
float dome(float w, float r) { float f = (1.0 - w) * 0.9524 / r; return sqrt(max(1.0 - f * f, 0.0)); }
float erosion(vec3 P, float foot, int lod) {
  vec3 q = P + vec3(0.0, -uTime * ${F(T.riseSpeed)}, 0.0);
  vec4 a = nz3(q, 7000.0);
  vec4 c0 = nz3(q * 0.5 + vec3(5400.0, 0.0, 2100.0), 7000.0);
  float e = ${F(T.eroA[0])} * (1.0 - dome(c0.g, 0.80)) * (0.55 + 0.9 * c0.r)
          + ${F(T.eroA[1])} * (1.0 - dome(a.g, 0.70)) * (0.6 + 0.8 * a.r)
          + ${F(T.eroA[2])} * (1.0 - dome(a.b, 0.68))
          + ${F(T.eroA[3])} * (1.0 - dome(a.a, 0.66));
  if (lod >= 1 && foot < 130.0) {
    vec4 b = nz3(q + vec3(311.0, 97.0, 53.0), 1400.0);
    float f = ${F(T.eroB[0])} * (1.0 - dome(b.g, 0.70)) + ${F(T.eroB[1])} * (1.0 - dome(b.b, 0.68)) + ${F(T.eroB[2])} * (1.0 - dome(b.a, 0.66));
    e += f * sstep(130.0, 30.0, foot);
    if (lod >= 2 && foot < 30.0) {
      vec4 c = nz3(q + vec3(77.0, 241.0, 19.0), 330.0);
      float g = ${F(T.eroC[0])} * (1.0 - dome(c.g, 0.70)) + ${F(T.eroC[1])} * (1.0 - dome(c.b, 0.68)) + ${F(T.eroC[2])} * (1.0 - dome(c.a, 0.66));
      e += g * sstep(30.0, 7.0, foot);
    }
  }
  return e;
}

// cloud mass density 0..1. bound: distance (m) to the nearest envelope when outside (>0), 0 inside.
// sE: eroded signed depth (for void skipping inside the envelope).
float cloudDensity(vec3 P, float foot, int lod, out float bound, out float sE) {
  float sT = (P.y > 400.0) ? towerS(P) : -1e9;
  float sBot;
  float sB = baseS(P, sBot);
  float sW = (gWall > 0.02) ? wallS(P) : -1e9;
  float k0;
  float sA = (P.y > 6200.0) ? anvilS(P, k0) : -1e9;
  float smax = max(max(sT, min(sB, sBot)), max(sW, sA));
  bound = max(-smax, 0.0);
  sE = -1e9;
  if (smax <= 0.0) return 0.0;
  float e = erosion(P, foot, lod);
  float s1 = max(max(sT - e * ${F(T.ampTower)}, min(sB - e * ${F(T.ampBase)}, sBot - e * 0.14)), max(sW - e * ${F(T.ampWall)}, sA - e * ${F(T.ampAnvil)}));
  sE = s1;
  return sstep(0.0, max(EDGE_W, foot * 1.6), s1);
}

// ---------------- rain curtains ----------------
// columns in storm-relative (u = along travel, w = to the right of travel) metres: u, w, radius, strength
const vec4 RC[4] = vec4[4](vec4(-2300.0, 300.0, 3000.0, 1.0), vec4(-500.0, 3700.0, 1500.0, 0.8), vec4(-900.0, -3900.0, 1900.0, 0.8), vec4(1200.0, 1700.0, 1100.0, 0.5));
float rainDensity(vec3 P, float foot, out float bound) {
  bound = 1e9;
  float yTop = gH + 300.0;
  if (P.y > yTop + 200.0) { bound = P.y - yTop; return 0.0; }
  vec2 Fv = vec2(${F(T.travel[0])}, ${F(T.travel[1])});
  vec2 Rv = vec2(-Fv.y, Fv.x);
  float best = -1e9; float amp = 0.0;
  vec2 sh = vec2(uWind.x, uWind.y) * (yTop - P.y) * 0.35;
  for (int i = 0; i < 4; i++) {
    vec4 c = RC[i];
    vec2 cc = Fv * c.x + Rv * c.y + sh;
    float s = c.z - length(P.xz - cc);
    if (s > best) { best = s; amp = c.w; }
  }
  bound = max(-best, 0.0);
  if (best <= 0.0 || gRainFar < 0.02) return 0.0;
  vec3 q = vec3(P.x, P.y * 0.10, P.z) + vec3(uTime * 6.0, 0.0, 0.0);
  vec4 n = nz3(q, 3200.0);
  float streak = sstep(0.30, 0.80, 0.55 * n.g + 0.30 * n.b + 0.15 * n.a);
  float edge = sstep(0.0, 0.55 * 1500.0, best);
  float vert = sstep(0.0, 300.0, P.y + 40.0) * sstep(yTop, gH - 100.0, P.y);
  return amp * edge * vert * (0.25 + 0.75 * streak) * gRainFar;
}
`;
