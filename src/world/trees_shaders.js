// GLSL for the trees module: wind-animated bark & leaf-card materials (LOD0/LOD1), depth (shadow) variants,
// the cylindrical-billboard impostor, the impostor bake materials and the blown-away leaves.
import { GLSL } from '../render/shaderlib.js';

// ----------------------------------------------------------------------------------------------------
// shared vertex-side wind model + LOD fade
// ----------------------------------------------------------------------------------------------------
export const TREE_WIND = /* glsl */ `
attribute vec4 aInstA;        // x, y, z (base, world), scale
attribute vec4 aInstB;        // yaw, tint hash, variant, class
uniform vec4 uTreeA;          // H (m at scale 1), sway freq (Hz), bend coefficient, flex coefficient
uniform vec4 uLodTab[4];      // per class: a0, b0, a1, b1 (distance multipliers of the size scale s)
uniform vec4 uLodB;           // minS, mode (0 LOD0, 1 LOD1, 2 always), sMul, maxS
const float TREE_TAU = 6.28318530718;
vec3 rotY(vec3 p, float a) { float c = cos(a), s = sin(a); return vec3(c * p.x + s * p.z, p.y, -s * p.x + c * p.z); }
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// the calm eye cancels the ambient wind inside the vortex core
float treeCalm(vec2 xz) {
  float inEye = 0.0;
  if (uFunnelB.x > 0.9) inEye = 1.0 - sstep(uFunnelA.w * 0.8, uFunnelA.w * 1.3, length(xz - uFunnelA.xy));
  return 1.0 - 0.97 * inEye;
}
void treeWindAt(vec3 baseW, float H, out vec2 wdir, out float spd) {
  vec3 w = windAt(baseW + vec3(0.0, 0.62 * H, 0.0));
  w.xz *= treeCalm(baseW.xz);
  spd = length(w.xz);
  wdir = spd > 1e-3 ? w.xz / spd : uWind.xy;
}
// displacement (world metres) of a point at local (scaled) position lp for a tree based at baseW
vec3 treeSway(vec4 tp, vec3 baseW, float H, vec3 lp, float stiff, float jit, vec2 wdir, float spd) {
  float hN = clamp(lp.y / H, 0.0, 1.3);
  float bend = H * tp.z * spd * spd / (1.0 + spd * 0.04);
  float ph = TREE_TAU * tp.y * uTime + dot(baseW.xz, vec2(0.37, 0.71));
  float osc = 0.6 * sin(ph) + 0.25 * sin(ph * 2.31 + 1.7) + 0.35 * sin(ph * 0.57 + 4.1);
  float amp = bend * (0.45 + 0.9 * uTurb);
  float prof = pow(hN, 1.65);
  vec2 d = wdir * (bend + amp * osc * 0.5) * prof;
  d += vec2(-wdir.y, wdir.x) * amp * 0.35 * sin(ph * 0.83 + 2.0) * prof;
  float rd = length(lp.xz);
  float flex = rd * tp.w * stiff * clamp(spd / 14.0, 0.0, 1.6);
  float fph = TREE_TAU * tp.y * 2.7 * uTime + dot(lp, vec3(2.1, 1.3, 1.7)) + jit * 1.5 + dot(baseW.xz, vec2(0.51, 0.13));
  d += wdir * (0.6 + 0.5 * sin(fph)) * flex + vec2(-wdir.y, wdir.x) * sin(fph * 1.31 + 0.9) * flex * 0.4;
  float dl = length(d);
  return vec3(d.x, -dl * dl / (2.0 * (lp.y + 1.5)), d.y);
}
// leaf card flutter: rotate about the pivot (card base) around the axis perpendicular to the wind
vec3 leafFlutter(vec3 wp, vec3 pivotW, inout vec3 N, float flutterAmp, float rnd, vec2 wdir, float spd) {
  float s = clamp(spd / 12.0, 0.0, 1.6);
  float fl = flutterAmp * sstep(0.15, 2.5, spd);
  float p1 = rnd * TREE_TAU + dot(pivotW, vec3(3.1, 1.7, 2.3));
  float osc = 0.62 * sin(uTime * (5.0 + 4.5 * s) + p1) + 0.38 * sin(uTime * (8.7 + 6.0 * s) + p1 * 1.7 + 1.3);
  float ang = fl * ((0.18 + 0.5 * s) * osc + 0.45 * s);
  vec3 axis = cross(N, vec3(wdir.x, 0.25, wdir.y));
  float al = length(axis);
  if (al < 1e-3 || abs(ang) < 1e-4) return wp;
  axis /= al;
  vec3 rel = wp - pivotW;
  float c = cos(ang), sn = sin(ang);
  vec3 rr = rel * c + cross(axis, rel) * sn + axis * dot(axis, rel) * (1.0 - c);
  N = N * c + cross(axis, N) * sn + axis * dot(axis, N) * (1.0 - c);
  return pivotW + rr;
}
// LOD cross-fade thresholds (dither): x = keep pixels with ign >= x, y = keep pixels with ign < y
vec2 treeFade(vec3 base, float h, float cls) {
  if (uLodB.y > 1.5) return vec2(-1.0, 2.0);
  vec4 L = uLodTab[int(cls + 0.5)];
  float d = distance(uCamPos, base + vec3(0.0, h * 0.35, 0.0));
  float s = clamp(h / 14.0 * uLodB.z, uLodB.x, uLodB.w);
  float t0 = sstep(L.x * s, L.y * s, d);
  float t1 = sstep(L.z * s, L.w * s, d);
  return uLodB.y < 0.5 ? vec2(t0, 2.0) : vec2(t1, t0);
}
`;

// leaf colour variation shared by the real leaves, the bake and the flying leaves
const LEAF_COMMON = /* glsl */ `
vec3 leafColor(vec3 texRgb, vec3 tint, float hue, float hash, float autumnFlag, bool front, vec3 underCol) {
  vec3 col = texRgb * tint;
  col *= mix(vec3(0.80, 0.93, 0.70), vec3(1.18, 1.08, 1.0), hue);
  col *= 0.85 + 0.3 * fract(hash * 7.31);
  float aut = autumnFlag * 0.85 + smoothstep(0.93, 1.0, fract(hash * 13.7)) * 0.9;
  col = mix(col, vec3(0.34, 0.26, 0.035) * (0.6 + 0.8 * luma(texRgb) * 6.0), clamp(aut, 0.0, 0.9));
  if (!front) col = mix(col, underCol * (0.8 + 0.4 * hue), 0.78);
  return col;
}
// sharpened, mip-adaptive alpha of an atlas texel (atlas is 1024 x 1536)
float leafAlphaFn(float texA, vec2 uv) {
  vec2 dx = dFdx(uv * vec2(1024.0, 1536.0)), dy = dFdy(uv * vec2(1024.0, 1536.0));
  float lod = 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1.0));
  float aw = max(fwidth(texA), 1e-3);
  float thr = mix(0.5, 0.28, clamp(lod * 0.3, 0.0, 1.0));
  return clamp((texA - thr) / aw * 0.75 + 0.5, 0.0, 1.0);
}
`;

// foliage grade shared by the leaf, impostor and blown-leaf shaders. uLeafGrade: x = gold mix of the transmitted (back-lit) light,
// y = saturation of the lit foliage (<1 keeps sunlit leaves olive instead of lime), z = warm olive shift, w = shadow-side darkening
const LEAF_GRADE = /* glsl */ `
uniform vec4 uLeafGrade;
vec3 leafTransTint(vec3 col) {
  float lum = luma(col);
  vec3 chroma = col / (lum + 0.004);
  return mix(chroma, vec3(1.30, 0.98, 0.34), uLeafGrade.x) * lum * 1.2;
}
vec3 leafGrade(vec3 c) {
  c = mix(vec3(luma(c)), c, uLeafGrade.y);
  return c * mix(vec3(1.0), vec3(1.07, 1.0, 0.84), uLeafGrade.z);
}
`;

const COMMON_VS = GLSL.header + GLSL.common + GLSL.wind + TREE_WIND;
const ign_fs = /* glsl */ `float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }`;

// ----------------------------------------------------------------------------------------------------
// bark
// ----------------------------------------------------------------------------------------------------
export const BARK_VERT = COMMON_VS + /* glsl */ `
attribute vec3 aTan;
attribute vec4 aBark;      // radius, level, rand, branch id
varying vec2 vUv; varying vec3 vN; varying vec3 vT; varying vec3 vW; varying vec4 vA; varying vec2 vFade; varying float vHeight;
void main() {
  vec3 base = aInstA.xyz; float sc = aInstA.w, yaw = aInstB.x;
  vec3 lp = position * sc;
  vec3 wp = base + rotY(lp, yaw);
  float H = uTreeA.x * sc;
  vec2 wdir; float spd;
  treeWindAt(base, H, wdir, spd);
  float stiff = 1.0 / (1.0 + aBark.x * 22.0);
  wp += treeSway(uTreeA, base, H, lp, stiff, aBark.z, wdir, spd);
  vW = wp; vUv = uv; vA = vec4(aBark.x * sc, aBark.y, aBark.z, aInstB.y);
  vN = rotY(normal, yaw); vT = rotY(aTan, yaw);
  vFade = treeFade(base, H, aInstB.w); vHeight = lp.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

export const BARK_FRAG = GLSL.standard + ign_fs + /* glsl */ `
uniform sampler2D uBark;
uniform vec3 uBarkDark, uBarkLight;
uniform vec4 uBarkMisc;   // x moss amount, y uv scale mult, z normal strength, w unused
varying vec2 vUv; varying vec3 vN; varying vec3 vT; varying vec3 vW; varying vec4 vA; varying vec2 vFade; varying float vHeight;
void main() {
  float dth = ign(gl_FragCoord.xy);
  if (dth < vFade.x || dth >= vFade.y) discard;
  vec2 uv = vUv * uBarkMisc.y;
  vec4 b = texture2D(uBark, uv);
  float e = 1.0 / 256.0;
  float hu = texture2D(uBark, uv + vec2(e, 0.0)).a, hv = texture2D(uBark, uv + vec2(0.0, e * 0.5)).a;
  vec3 N = normalize(vN), T = normalize(vT - N * dot(vT, N));
  vec3 C = normalize(cross(T, N));
  float k = uBarkMisc.z * 9.0;
  N = normalize(N - k * ((hu - b.a) * C + (hv - b.a) * T * 0.5));
  float t = clamp(b.g * 1.25 - 0.1, 0.0, 1.0);
  vec3 alb = mix(uBarkDark, uBarkLight, t * t * (3.0 - 2.0 * t));
  alb *= 0.85 + 0.3 * vA.w;
  // moss on the shaded / north side of thick wood
  float thick = smoothstep(0.03, 0.3, vA.x);
  float mn = vnoise(vW * vec3(2.2, 1.1, 2.2));
  float moss = uBarkMisc.x * thick * smoothstep(0.45, 0.8, mn + 0.3 * (-N.z) + 0.2 * N.y);
  alb = mix(alb, vec3(0.035, 0.065, 0.02) * (0.7 + 0.6 * b.g), moss * 0.85);
  Surf s = defaultSurf();
  s.albedo = alb; s.N = N; s.V = normalize(uCamPos - vW); s.P = vW;
  s.rough = 0.9; s.spec = 0.05;
  s.ao = mix(0.35, 1.0, smoothstep(0.05, 0.75, b.a)) * mix(0.55, 1.0, smoothstep(0.0, 1.5, vHeight));
  s.wet = uStormMisc.z;
  s.shadow = sunVisibility(vW + vN * 0.03);
  gl_FragColor = vec4(shadeSurf(s), 1.0);
}`;

export const BARK_DEPTH_VERT = COMMON_VS + /* glsl */ `
attribute vec4 aBark;
void main() {
  vec3 base = aInstA.xyz; float sc = aInstA.w, yaw = aInstB.x;
  vec3 lp = position * sc;
  vec3 wp = base + rotY(lp, yaw);
  float H = uTreeA.x * sc;
  vec2 wdir; float spd;
  treeWindAt(base, H, wdir, spd);
  wp += treeSway(uTreeA, base, H, lp, 1.0 / (1.0 + aBark.x * 22.0), aBark.z, wdir, spd);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
export const DEPTH_FRAG_OPAQUE = /* glsl */ `void main() { gl_FragColor = vec4(1.0); }`;

// ----------------------------------------------------------------------------------------------------
// leaves
// ----------------------------------------------------------------------------------------------------
export const LEAF_VERT = COMMON_VS + /* glsl */ `
attribute vec3 aPivot;
attribute vec4 aWind;      // stiffness, phase jitter, flutter amplitude, rand
attribute vec4 aShade;     // ao, hue hash, autumn flag, translucency
uniform float uFlutterMul;
varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying vec4 vShade; varying vec4 vInst; varying vec2 vFade; varying float vSpd; varying vec3 vC;
void main() {
  vec3 base = aInstA.xyz; float sc = aInstA.w, yaw = aInstB.x;
  vec3 lp = position * sc, pv = aPivot * sc;
  vec3 wpR = base + rotY(lp, yaw), pvR = base + rotY(pv, yaw);
  float H = uTreeA.x * sc;
  vec2 wdir; float spd;
  treeWindAt(base, H, wdir, spd);
  vec3 sw = treeSway(uTreeA, base, H, pv, aWind.x, aWind.y, wdir, spd);
  vec3 N = rotY(normal, yaw);
  vec3 wp = leafFlutter(wpR + sw, pvR + sw, N, aWind.z * uFlutterMul, aWind.w, wdir, spd);
  vW = wp; vN = N; vUv = uv; vShade = aShade; vInst = vec4(aInstB.y, aWind.w, 0.0, 0.0); vFade = treeFade(base, H, aInstB.w); vSpd = spd; vC = pvR + sw;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

export const LEAF_FRAG = GLSL.standard + ign_fs + LEAF_COMMON + LEAF_GRADE + /* glsl */ `
uniform sampler2D uLeafAlb, uLeafNrm;
uniform vec3 uLeafTint, uUnderCol;
uniform vec4 uLeafMisc;    // x spec, y translucency gain, z alpha-to-coverage flag, w normal-map strength
uniform vec4 uLeafLit;     // x sun floor of transmitted light inside shadow, y interior floor, z forward-scatter gain, w back-lit (N.L) gain
varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying vec4 vShade; varying vec4 vInst; varying vec2 vFade; varying float vSpd; varying vec3 vC;
void main() {
  float dth = ign(gl_FragCoord.xy);
  if (dth < vFade.x || dth >= vFade.y) discard;
  vec4 tex = texture2D(uLeafAlb, vUv);
  vec2 dx = dFdx(vUv * vec2(1024.0, 1536.0)), dy = dFdy(vUv * vec2(1024.0, 1536.0));
  float lod = 0.5 * log2(max(max(dot(dx, dx), dot(dy, dy)), 1.0));
  float a = leafAlphaFn(tex.a, vUv);
  if (a < 0.04) discard;
  if (uLeafMisc.z < 0.5 && a < 0.5) discard;
  vec4 nm = texture2D(uLeafNrm, vUv);
  vec3 N = normalize(vN);
  // cotangent frame from derivatives (leaf-level normal detail)
  vec3 dp1 = dFdx(vW), dp2 = dFdy(vW);
  vec2 du1 = dFdx(vUv), du2 = dFdy(vUv);
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  vec3 T = dp2perp * du1.x + dp1perp * du2.x;
  vec3 Bt = dp2perp * du1.y + dp1perp * du2.y;
  float invmax = inversesqrt(max(max(dot(T, T), dot(Bt, Bt)), 1e-12));
  T *= invmax; Bt *= invmax;
  vec2 nxy = (nm.xy * 2.0 - 1.0) * uLeafMisc.w * (1.0 - clamp(lod * 0.35, 0.0, 1.0));
  N = normalize(N + T * nxy.x + Bt * nxy.y);

  bool front = gl_FrontFacing;
  if (!front) N = -N;                                   // light the side that is seen (thin double-sided card)
  vec3 col = leafColor(tex.rgb, uLeafTint, vShade.y, vInst.x, vShade.z, front, uUnderCol);
  Surf s = defaultSurf();
  vec3 L = uSunDir;
  float NdL = dot(N, L);
  s.albedo = col; s.N = N; s.V = normalize(uCamPos - vW); s.P = vW;
  s.rough = 0.6; s.spec = uLeafMisc.x * (front ? 1.0 : 0.4) * sstep(0.0, 0.4, NdL); s.ao = vShade.x; s.trans = 0.0;
  s.albedo *= mix(1.0, 0.8, uStormMisc.z);               // wet leaves are darker; no extra gloss (it outlined every clump with a white fresnel rim)
  float cs = cloudShadowAt(vW), sm = sunShadowMap(vW + uSunDir * 0.15);
  s.shadow = sm * cs * mix(0.32, 1.0, vShade.x);
  vec3 c = shadeSurf(s);
  // translucency: sun transmitted through the card is yellow-green; it also survives (multiple scattering) inside the shadowed crown.
  float back = pow(clamp(dot(-L, s.V) * 0.5 + 0.5, 0.0, 1.0), 2.6);
  float tr = vShade.w * (0.5 + 0.5 * nm.z) * uLeafMisc.y;
  vec3 tc = leafTransTint(col);
  float visT = mix(uLeafLit.x, 1.0, sm) * mix(uLeafLit.y, 1.0, vShade.x) * cs;
  c += tc * uSunColor * visT * tr * (back * uLeafLit.z + uLeafLit.w * max(-NdL, 0.0));
  gl_FragColor = vec4(leafGrade(c), a);
}`;

export const LEAF_DEPTH_VERT = COMMON_VS + /* glsl */ `
attribute vec3 aPivot;
attribute vec4 aWind;
varying vec2 vUv;
void main() {
  vec3 base = aInstA.xyz; float sc = aInstA.w, yaw = aInstB.x;
  vec3 lp = position * sc, pv = aPivot * sc;
  vec3 wpR = base + rotY(lp, yaw), pvR = base + rotY(pv, yaw);
  float H = uTreeA.x * sc;
  vec2 wdir; float spd;
  treeWindAt(base, H, wdir, spd);
  vec3 sw = treeSway(uTreeA, base, H, pv, aWind.x, aWind.y, wdir, spd);
  vec3 N = rotY(normal, yaw);
  vec3 wp = leafFlutter(wpR + sw, pvR + sw, N, aWind.z, aWind.w, wdir, spd);
  vUv = uv;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
export const LEAF_DEPTH_FRAG = /* glsl */ `
uniform sampler2D uLeafAlb;
varying vec2 vUv;
void main() {
  float a = texture2D(uLeafAlb, vUv).a;
  if (a < 0.45) discard;
  gl_FragColor = vec4(1.0);
}`;

// ----------------------------------------------------------------------------------------------------
// impostor bake: orthographic views of a tree written as (sqrt(albedo), coverage) and (normal.xy, ao, translucency)
// ----------------------------------------------------------------------------------------------------
export const BAKE_LEAF_VERT = GLSL.header + /* glsl */ `
attribute vec3 aPivot; attribute vec4 aWind; attribute vec4 aShade;
varying vec2 vUv; varying vec3 vN; varying vec4 vShade;
void main() {
  vUv = uv; vShade = aShade;
  vN = mat3(viewMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
const BAKE_LEAF_COMMON = GLSL.header + GLSL.common + LEAF_COMMON + /* glsl */ `
uniform sampler2D uLeafAlb, uLeafNrm;
uniform vec3 uLeafTint, uUnderCol;
varying vec2 vUv; varying vec3 vN; varying vec4 vShade;
`;
export const BAKE_LEAF_FRAG_A = BAKE_LEAF_COMMON + /* glsl */ `
void main() {
  vec4 tex = texture2D(uLeafAlb, vUv);
  float a = leafAlphaFn(tex.a, vUv);
  if (a < 0.5) discard;
  vec3 col = leafColor(tex.rgb, uLeafTint, vShade.y, 0.5, vShade.z, gl_FrontFacing, uUnderCol);
  gl_FragColor = vec4(sqrt(max(col, 0.0)), 1.0);
}`;
export const BAKE_LEAF_FRAG_B = BAKE_LEAF_COMMON + /* glsl */ `
void main() {
  vec4 tex = texture2D(uLeafAlb, vUv);
  float a = leafAlphaFn(tex.a, vUv);
  if (a < 0.5) discard;
  vec4 nm = texture2D(uLeafNrm, vUv);
  vec3 N = normalize(vN);
  gl_FragColor = vec4(N.xy * 0.5 + 0.5, vShade.x, vShade.w * (0.5 + 0.5 * nm.z));
}`;
export const BAKE_BARK_VERT = GLSL.header + /* glsl */ `
attribute vec3 aTan; attribute vec4 aBark;
varying vec2 vUv; varying vec3 vN; varying float vRand;
void main() {
  vUv = uv; vRand = aBark.z;
  vN = mat3(viewMatrix) * normal;
  gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
}`;
export const BAKE_BARK_FRAG_A = GLSL.header + GLSL.common + /* glsl */ `
uniform sampler2D uBark; uniform vec3 uBarkDark, uBarkLight;
varying vec2 vUv; varying vec3 vN; varying float vRand;
void main() {
  vec4 b = texture2D(uBark, vUv);
  float t = clamp(b.g * 1.25 - 0.1, 0.0, 1.0);
  vec3 alb = mix(uBarkDark, uBarkLight, t * t * (3.0 - 2.0 * t)) * (0.85 + 0.3 * vRand);
  gl_FragColor = vec4(sqrt(alb), 1.0);
}`;
export const BAKE_BARK_FRAG_B = GLSL.header + /* glsl */ `
varying vec2 vUv; varying vec3 vN; varying float vRand;
void main() {
  vec3 N = normalize(vN);
  gl_FragColor = vec4(N.xy * 0.5 + 0.5, 0.55, 0.0);
}`;

export const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
// 2x2 box downsample of the 512^2 bake (coverage weighted) with a 6x6 dilation ring so that bilinear/mip filtering never pulls in black
export const DOWNSAMPLE_FRAG = /* glsl */ `
precision highp float;
uniform sampler2D uA, uB;
uniform float uMode;      // 0 albedo, 1 normal/ao/trans
uniform vec2 uTexel;      // 1 / source size
varying vec2 vUv;
void main() {
  vec4 acc = vec4(0.0); float wsum = 0.0, cov = 0.0;
  for (int j = 0; j < 6; j++) for (int i = 0; i < 6; i++) {
    vec2 o = (vec2(float(i), float(j)) - 2.5) * uTexel;
    vec4 a = texture2D(uA, vUv + o);
    bool inner = abs(float(i) - 2.5) < 1.0 && abs(float(j) - 2.5) < 1.0;
    float w = a.a * (inner ? 1.0 : 0.12);
    vec4 v = uMode < 0.5 ? a : texture2D(uB, vUv + o);
    acc += v * w; wsum += w;
    if (inner) cov += a.a * 0.25;
  }
  vec4 c = acc / max(wsum, 1e-4);
  if (wsum < 1e-4) c = vec4(0.1, 0.2, 0.05, 0.0);
  gl_FragColor = vec4(c.rgb, uMode < 0.5 ? cov : c.a);
}`;

// ----------------------------------------------------------------------------------------------------
// impostor: cylindrical billboard, two baked azimuth views blended, shader-lit from the baked albedo/normal/ao/translucency
// ----------------------------------------------------------------------------------------------------
export const IMP_VERT = COMMON_VS + /* glsl */ `
uniform vec4 uImpV[16];   // halfW, yMin, yMax, first layer
uniform vec4 uImpW[16];   // H, sway freq, bend coeff, shimmer
uniform vec4 uImpX[16];   // minS, sMul, maxS, unused
uniform vec4 uImpLod;     // unused, unused, unused, max distance
varying vec2 vUv; varying vec3 vLayer; varying vec2 vAz; varying float vFade; varying vec4 vInst; varying vec3 vW; varying vec3 vBase;
void main() {
  vec3 base = aInstA.xyz; float sc = aInstA.w;
  int vi = int(aInstB.z + 0.5);
  vec4 V = uImpV[vi], W = uImpW[vi], X = uImpX[vi];
  float h = W.x * sc;
  float d = distance(uCamPos, base + vec3(0.0, h * 0.35, 0.0));
  vec4 L = uLodTab[int(aInstB.w + 0.5)];
  float s = clamp(h / 14.0 * X.y, X.x, X.z);
  float t1 = sstep(L.z * s, L.w * s, d);
  float farF = 1.0 - sstep(uImpLod.w * 0.8, uImpLod.w, d);
  if (t1 < 0.002 || farF < 0.002) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 toC = uCamPos.xz - base.xz;
  float dl = max(length(toC), 1e-3);
  vec2 cd = toC / dl;                                   // (sin az, cos az)
  vec3 R = vec3(cd.y, 0.0, -cd.x);
  float lx = (position.x * 2.0 - 1.0) * V.x * sc;
  float ly = mix(V.y, V.z, position.y) * sc;
  vec3 wp = base + R * lx + vec3(0.0, ly, 0.0);
  vec2 wdir; float spd;
  treeWindAt(base, h, wdir, spd);
  vec4 tp = vec4(h, W.y, W.z, 0.0);
  wp += treeSway(tp, base, h, vec3(0.0, ly, 0.0), 0.5, 0.0, wdir, spd);
  float az = atan(cd.x, cd.y);
  float f = (az - aInstB.x) * (8.0 / TREE_TAU);
  f -= 8.0 * floor(f / 8.0);
  float k0 = floor(f);
  float k1 = k0 + 1.0; if (k1 > 7.5) k1 = 0.0;
  vLayer = vec3(V.w + k0, V.w + k1, f - k0);
  vAz = vec2(k0, k1) * (TREE_TAU / 8.0) + aInstB.x;
  vUv = position.xy;
  vFade = t1 * farF;
  vInst = vec4(aInstB.y, W.w, spd, aInstB.z);
  vW = wp; vBase = base;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
export const IMP_FRAG = GLSL.standard + ign_fs + LEAF_GRADE + /* glsl */ `
precision highp sampler2DArray;
uniform sampler2DArray uImpAlb, uImpNrm;
uniform vec4 uImpMisc;     // x alpha-to-coverage flag, y translucency gain
uniform vec4 uLeafLit;     // see LEAF_FRAG
varying vec2 vUv; varying vec3 vLayer; varying vec2 vAz; varying float vFade; varying vec4 vInst; varying vec3 vW; varying vec3 vBase;
vec3 impNormal(vec4 n, float az) {
  vec3 nv = vec3(n.xy * 2.0 - 1.0, 0.0);
  nv.z = sqrt(max(0.05, 1.0 - dot(nv.xy, nv.xy)));
  vec3 r = vec3(cos(az), 0.0, -sin(az)), f = vec3(sin(az), 0.0, cos(az));
  return r * nv.x + vec3(0.0, 1.0, 0.0) * nv.y + f * nv.z;
}
void main() {
  if (ign(gl_FragCoord.xy) >= vFade) discard;
  vec4 a0 = texture(uImpAlb, vec3(vUv, vLayer.x)), a1 = texture(uImpAlb, vec3(vUv, vLayer.y));
  float w = vLayer.z;
  float wa0 = (1.0 - w) * a0.a, wa1 = w * a1.a;
  float a = wa0 + wa1;
  if (uImpMisc.x < 0.5 && a < 0.45) discard;
  if (a < 0.03) discard;
  vec4 n0 = texture(uImpNrm, vec3(vUv, vLayer.x)), n1 = texture(uImpNrm, vec3(vUv, vLayer.y));
  vec3 alb = (a0.rgb * wa0 + a1.rgb * wa1) / max(a, 1e-3);
  alb *= alb;
  alb = mix(vec3(luma(alb)), alb, 0.86);                  // baked colours are a touch more saturated than the full-detail leaves
  vec3 N = normalize(impNormal(n0, vAz.x) * wa0 + impNormal(n1, vAz.y) * wa1 + vec3(0.0, 0.0001, 0.0));
  float ao = (n0.b * wa0 + n1.b * wa1) / max(a, 1e-3);
  float tr = (n0.a * wa0 + n1.a * wa1) / max(a, 1e-3);
  float hue = fract(vInst.x * 3.71);
  alb *= mix(vec3(0.82, 0.93, 0.74), vec3(1.16, 1.07, 0.98), hue) * (0.88 + 0.24 * fract(vInst.x * 7.31));
  float aut = smoothstep(0.93, 1.0, fract(vInst.x * 13.7));
  alb = mix(alb, vec3(0.30, 0.24, 0.04) * (0.5 + 3.0 * luma(alb)), aut * 0.8);
  // poplar shimmer: leaves flipping to their pale undersides in gusty air
  float sh = vInst.y * sstep(2.0, 12.0, vInst.z);
  if (sh > 0.001) {
    float fl = vnoise(vec3(vUv * vec2(26.0, 90.0), uTime * 2.6 + vInst.x * 40.0));
    alb = mix(alb, vec3(0.42, 0.50, 0.30) * (0.5 + 2.0 * luma(alb) * 1.2), smoothstep(0.55, 0.8, fl) * sh * 0.55);
  }
  Surf s = defaultSurf();
  s.albedo = alb; s.N = N; s.V = normalize(uCamPos - vW); s.P = vW;
  s.rough = 0.7; s.spec = 0.04; s.ao = ao;
  float vis = cloudShadowAt(vBase);
  s.shadow = vis * mix(0.3, 1.0, ao);
  s.spec *= sstep(0.0, 0.4, dot(N, uSunDir));
  vec3 c = shadeSurf(s);
  vec3 L = uSunDir;
  float back = pow(clamp(dot(-L, s.V) * 0.5 + 0.5, 0.0, 1.0), 2.6);
  vec3 tc = leafTransTint(alb);
  float visT = mix(uLeafLit.x, 1.0, 0.8) * mix(uLeafLit.y, 1.0, ao) * vis;
  c += tc * uSunColor * visT * tr * uImpMisc.y * (back * uLeafLit.z + uLeafLit.w * max(-dot(N, L), 0.0));
  gl_FragColor = vec4(leafGrade(c), a);
}`;

// ----------------------------------------------------------------------------------------------------
// blown-away leaves (analytic flight from a release time, driven by the integral of the wind speed)
// ----------------------------------------------------------------------------------------------------
export const FLY_VERT = GLSL.header + GLSL.common + /* glsl */ `
attribute vec4 aFlyA;      // release position xyz, release time
attribute vec4 aFlyB;      // life, wind integral at release, rand, size
uniform float uWindInt;
uniform vec3 uWdirNow;
varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying float vFlyRnd; varying float vAlpha;
void main() {
  float tau = uTime - aFlyA.w, life = aFlyB.x;
  if (tau < 0.0 || tau > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float u = tau / life, rnd = aFlyB.z;
  vec3 wd = uWdirNow, side = vec3(-wd.z, 0.0, wd.x);
  float travel = max(uWindInt - aFlyB.y, 0.0) * 0.8 + 1.4 * tau;
  vec3 p = aFlyA.xyz + wd * travel
         + side * sin(tau * 1.9 + rnd * 6.28) * (0.8 + 2.4 * u)
         + vec3(0.0, 1.6 * sin(tau * 2.6 + rnd * 9.0) * min(tau, 1.0) + 0.7 * tau - 0.28 * tau * tau * u, 0.0);
  // tumbling basis
  float a1 = tau * (3.0 + 4.0 * rnd) + rnd * 40.0, a2 = tau * (2.0 + 3.0 * fract(rnd * 7.1)) + rnd * 17.0;
  vec3 ax = normalize(vec3(sin(a1), 0.35 + 0.4 * cos(a2), cos(a1)));
  vec3 ay = normalize(cross(ax, vec3(sin(a2), cos(a1) * 0.6, cos(a2))));
  vec3 az = cross(ax, ay);
  float sz = aFlyB.w * (1.0 - 0.6 * smoothstep(0.7, 1.0, u));
  vec3 wp = p + ax * (position.x - 0.5) * sz + ay * (position.y - 0.5) * sz;
  vW = wp; vN = az; vUv = uv; vFlyRnd = rnd; vAlpha = smoothstep(0.0, 0.05, u) * (1.0 - smoothstep(0.85, 1.0, u));
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;
export const FLY_FRAG = GLSL.standard + ign_fs + LEAF_COMMON + LEAF_GRADE + /* glsl */ `
uniform sampler2D uLeafAlb;
uniform vec3 uLeafTint, uUnderCol;
varying vec2 vUv; varying vec3 vN; varying vec3 vW; varying float vFlyRnd; varying float vAlpha;
void main() {
  if (ign(gl_FragCoord.xy) >= vAlpha) discard;
  vec4 tex = texture2D(uLeafAlb, vUv);
  float a = leafAlphaFn(tex.a, vUv);
  if (a < 0.5) discard;
  bool front = gl_FrontFacing;
  vec3 N = normalize(vN); if (!front) N = -N;
  vec3 col = leafColor(tex.rgb, uLeafTint, fract(vFlyRnd * 3.7), vFlyRnd, step(0.7, fract(vFlyRnd * 5.3)), front, uUnderCol);
  Surf s = defaultSurf();
  s.albedo = col; s.N = N; s.V = normalize(uCamPos - vW); s.P = vW; s.rough = 0.6; s.spec = 0.1; s.ao = 1.0; s.trans = 0.6;
  s.shadow = sunVisibility(vW);
  gl_FragColor = vec4(leafGrade(shadeSurf(s)), 1.0);
}`;
