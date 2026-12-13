// Terrain (v2): nested square rings of grid cells (a geometry clipmap) displaced in the vertex shader by the analytic
// terrainHeight() with ANALYTIC per-vertex normals, shaded per pixel from the analytic ground description
// (ground.js gf_*): crisp fields / hedges / roads at every distance, GPU-baked tileable detail textures (soil, grass,
// straw) with mip + anisotropic filtering, wet look (puddles, sky reflection), pond, swath look.
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { FullscreenPass, FS_VERT } from '../render/post.js';
import { GLSL_GROUND_FIELD, createGround } from './_ground_dev.js';

export const WHEAT_LOOK = {
  nearFade0: 95, nearFade1: 175,                       // distance (m) over which terrain "paints" wheat once 3D wheat ends
  stalk: [0.62, 0.43, 0.14], stalkLight: [0.78, 0.60, 0.24], head: [0.80, 0.62, 0.26], base: [0.20, 0.22, 0.06],
};

const N = 96;            // cells per side per level
const LEVELS = 10;       // cell sizes 2, 4, ... 1024 m
const HOLE = 23;         // hole half-size in cells: 1 cell narrower than the finer ring's extent -> 1-cell overlap, never a crack

function ringGeometry(withHole) {
  const verts = [], idx = [], skirt = [];
  const half = N / 2;
  const id = (i, j) => j * (N + 1) + i;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) { verts.push(i - half, j - half); skirt.push(0); }
  const hole = HOLE;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x0 = i - half, x1 = x0 + 1, z0 = j - half, z1 = z0 + 1;
    if (withHole && x0 >= -hole && x1 <= hole && z0 >= -hole && z1 <= hole) continue;
    const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
    idx.push(a, d, b, b, d, c);
  }
  // skirts along the outer boundary (and inner boundary if hole)
  const addSkirt = (pts) => {
    const base = verts.length / 2;
    for (const [x, z] of pts) { verts.push(x, z); skirt.push(0); }
    for (const [x, z] of pts) { verts.push(x, z); skirt.push(1); }
    const n = pts.length;
    for (let k = 0; k < n - 1; k++) {
      const a = base + k, b = base + k + 1, c = base + n + k + 1, d = base + n + k;
      idx.push(a, b, d, b, c, d, a, d, b, b, d, c); // double-sided
    }
  };
  const ring = (lo, hi) => {
    const pts = [];
    for (let x = lo; x <= hi; x++) pts.push([x, lo]);
    for (let z = lo + 1; z <= hi; z++) pts.push([hi, z]);
    for (let x = hi - 1; x >= lo; x--) pts.push([x, hi]);
    for (let z = hi - 1; z >= lo + 1; z--) pts.push([lo, z]);
    pts.push(pts[0]);
    addSkirt(pts);
  };
  ring(-half, half);
  if (withHole) ring(-hole, hole);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts.length / 2 * 3).fill(0), 3));
  g.setAttribute('aGrid', new THREE.BufferAttribute(new Float32Array(verts), 2));
  g.setAttribute('aSkirt', new THREE.BufferAttribute(new Float32Array(skirt), 1));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  return g;
}

// ------------------------------------------------------------------------------------------------------------
// detail texture bake (GPU, once): tileable soil / grass / straw: RG = height gradient (slope, m/m), B = albedo variation, A = height
// ------------------------------------------------------------------------------------------------------------
export const DETAIL = {
  soil: { size: 1024, tile: 2.0 },
  grass: { size: 512, tile: 0.9 },
  straw: { size: 1024, tile: 1.0 },
};
const BAKE_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
uniform int uKind;
uniform float uTileM;
uniform float uSizePx;
float th(vec2 i, float P) { return hash12(mod(i, P) + 11.7); }
vec2 th2(vec2 i, float P) { return hash22(mod(i, P) + 5.3); }
float tvn(vec2 p, float P) {
  vec2 i = floor(p), f = p - i; vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(th(i, P), th(i + vec2(1, 0), P), u.x), mix(th(i + vec2(0, 1), P), th(i + vec2(1, 1), P), u.x), u.y);
}
float tfbm(vec2 p, float P) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * tvn(p, P); p *= 2.0; P *= 2.0; a *= 0.5; } return s; }
// cellular noise (F1 distance, cell id, vector to the feature point)
vec4 tcell(vec2 p, float P) {
  vec2 i = floor(p), f = p - i; float best = 9.0; float id = 0.0; vec2 bv = vec2(0.0);
  for (int j = -1; j <= 1; j++) for (int k = -1; k <= 1; k++) {
    vec2 g = vec2(float(k), float(j)); vec2 cell = mod(i + g, P);
    vec2 o = th2(cell, P + 100.0);
    vec2 d = g + o - f; float dd = dot(d, d);
    if (dd < best) { best = dd; id = hash12(cell + 3.3); bv = d; }
  }
  return vec4(sqrt(best), id, bv);
}
// randomly oriented thin strokes (blades / straw) in a periodic grid. returns height (0..1), writes occlusion-ish shade
float tstrokes(vec2 uv, float P, float len, float wid, float ang0, float spread, float seed, out float tip) {
  vec2 p = uv * P; vec2 i = floor(p), f = p - i;
  float h = 0.0; tip = 0.0;
  for (int j = -1; j <= 1; j++) for (int k = -1; k <= 1; k++) {
    vec2 g = vec2(float(k), float(j)); vec2 cell = mod(i + g, P);
    vec2 r = hash22(cell + seed); float r3 = hash12(cell * 1.37 + seed + 9.1); float r4 = hash12(cell * 0.71 + seed + 3.7);
    vec2 c = g + 0.1 + 0.8 * r;
    float ang = ang0 + (r3 - 0.5) * spread;
    vec2 dir = vec2(cos(ang), sin(ang));
    vec2 d = f - c;
    float along = dot(d, dir), across = dot(d, vec2(-dir.y, dir.x));
    float L = len * (0.55 + 0.9 * r4);
    float t = abs(along) / (0.5 * L);
    float w = wid * (0.7 + 0.6 * r3) * (1.0 - 0.5 * t);
    float prof = (1.0 - smoothstep(0.35 * w, w, abs(across))) * (1.0 - smoothstep(0.75, 1.0, t));
    float sh = prof * (0.55 + 0.45 * r4);                     // each stroke has its own height
    if (sh > h) { h = sh; tip = clamp(0.5 + 0.5 * along / (0.5 * L), 0.0, 1.0); }
  }
  return h;
}
// pebbles: one (elliptical, randomly oriented) stone per sparse cell; returns height 0..1, lum = stone brightness
float pebbles(vec2 uv, float P, float dens, float rmin, float rmax, out float lum) {
  vec4 c = tcell(uv * P, P);
  float id = c.y;
  float has = step(1.0 - dens, fract(id * 91.7));
  float r = mix(rmin, rmax, fract(id * 17.3));
  float ang = 6.2831 * fract(id * 33.1);
  float el = 0.55 + 0.45 * fract(id * 7.7);
  vec2 d = c.zw;
  vec2 q = vec2(cos(ang) * d.x + sin(ang) * d.y, -sin(ang) * d.x + cos(ang) * d.y);
  q.y /= el;
  float pd = length(q) / r;
  float inside = 1.0 - smoothstep(0.86, 1.0, pd);
  lum = 0.55 + 0.9 * fract(id * 53.3);
  return has * inside * sqrt(max(1.0 - pd * pd, 0.0));
}
float ridged(vec2 p, float P) { return 1.0 - abs(2.0 * tvn(p, P) - 1.0); }
// ---- SOIL: lumps + clods + ridged crumbs + stones of two sizes
float hSoil(vec2 uv, out float alb) {
  float lump = tfbm(uv * 5.0, 5.0);
  float cr = 0.5 * ridged(uv * 26.0, 26.0) + 0.3 * ridged(uv * 58.0, 58.0) + 0.2 * ridged(uv * 120.0, 120.0);
  vec2 w = uv + 0.025 * vec2(tvn(uv * 9.0, 9.0) - 0.5, tvn(uv * 9.0 + 3.0, 9.0) - 0.5);
  vec4 c1 = tcell(w * 9.0, 9.0);
  float clod = smoothstep(0.62, 0.0, c1.x) * (0.5 + 0.5 * c1.y);
  float l1, l2;
  float p1 = pebbles(uv, 15.0, 0.22, 0.20, 0.42, l1);
  float p2 = pebbles(uv + 0.37, 37.0, 0.34, 0.20, 0.46, l2);
  float peb = max(p1, p2 * 0.8);
  float h = 0.34 * lump + 0.26 * cr + 0.22 * clod + 0.55 * peb;
  float lum = 0.5 + 0.30 * (lump - 0.5) + 0.20 * (cr - 0.5) + 0.12 * (clod - 0.3);
  float pl = p1 > p2 * 0.8 ? l1 : l2;
  lum = mix(lum, lum * pl, smoothstep(0.02, 0.2, peb));
  lum -= 0.10 * smoothstep(0.55, 0.9, cr) * (1.0 - peb);
  alb = clamp(lum, 0.0, 1.0);
  return clamp(h, 0.0, 1.0);
}
// ---- GRASS: short broad blades at all angles + tuft domes + fine noise
float hGrass(vec2 uv, out float alb) {
  float tip1, tip2;
  float b1 = tstrokes(uv, 30.0, 2.3, 0.22, 0.0, 6.2831, 1.0, tip1);
  float b2 = tstrokes(uv, 46.0, 1.9, 0.24, 0.0, 6.2831, 5.0, tip2);
  float blades = max(b1, b2 * 0.9);
  vec4 c = tcell(uv * 12.0, 12.0);
  float tuft = smoothstep(0.75, 0.0, c.x) * (0.5 + 0.5 * c.y);
  float h = 0.55 * blades + 0.35 * tuft + 0.10 * tvn(uv * 60.0, 60.0);
  float tip = max(tip1 * b1, tip2 * b2);
  float lum = 0.42 + 0.45 * (blades - 0.4) + 0.22 * (tuft - 0.3) + 0.18 * (tip - 0.4) * blades + 0.15 * (tvn(uv * 17.0, 17.0) - 0.5);
  lum *= 0.65 + 0.5 * smoothstep(0.0, 0.45, blades);     // dark gaps between blades
  alb = clamp(lum, 0.0, 1.0);
  return clamp(h, 0.0, 1.0);
}
// ---- STRAW: long strands lying roughly along +u, with crossing ones
float hStraw(vec2 uv, out float alb) {
  float t1, t2, t3;
  float s1 = tstrokes(uv, 24.0, 7.5, 0.085, 0.0, 0.50, 2.0, t1);
  float s2 = tstrokes(uv, 30.0, 5.5, 0.09, 0.15, 0.95, 7.0, t2);
  float s3 = tstrokes(uv, 38.0, 3.6, 0.11, -0.1, 1.9, 11.0, t3);
  float h = max(max(s1, s2 * 0.92), s3 * 0.8);
  float lum = 0.50 + 0.28 * (h - 0.45) + 0.22 * (tvn(uv * 9.0, 9.0) - 0.5) + 0.20 * (max(t1 * s1, t2 * s2) - 0.5) * step(0.05, h);
  lum *= 0.55 + 0.6 * smoothstep(0.0, 0.5, h);   // dark between strands (self-occlusion)
  alb = clamp(lum, 0.0, 1.0);
  return clamp(h, 0.0, 1.0);
}
float heightOf(vec2 uv, out float alb) {
  float h = 0.0; alb = 0.5;
  if (uKind == 0) { h = hSoil(uv, alb); }
  else if (uKind == 1) { h = hGrass(uv, alb); }
  else { h = hStraw(uv, alb); }
  return h;
}
void main() {
  vec2 uv = (floor(gl_FragCoord.xy) + 0.5) / uSizePx;
  float e = 1.0 / uSizePx;
  float alb, a2;
  float h = heightOf(uv, alb);
  float hx1 = heightOf(uv + vec2(e, 0.0), a2), hx0 = heightOf(uv - vec2(e, 0.0), a2);
  float hy1 = heightOf(uv + vec2(0.0, e), a2), hy0 = heightOf(uv - vec2(0.0, e), a2);
  // physical relief amplitude (m) per kind
  float S = uKind == 0 ? 0.050 : (uKind == 1 ? 0.045 : 0.014);
  float k = S / (2.0 * e * uTileM);                 // slope = dh(m) / dx(m)
  vec2 g = vec2(hx1 - hx0, hy1 - hy0) * k;
  gl_FragColor = vec4(clamp(g * 0.5 + 0.5, 0.0, 1.0), alb, clamp(h, 0.0, 1.0));
}
`;

// ------------------------------------------------------------------------------------------------------------
// terrain shaders
// ------------------------------------------------------------------------------------------------------------
const VERT = /* glsl */ `
${GLSL.header}
${GLSL.terrain}
uniform vec2 uCenter;
uniform float uCell;
uniform float uSkirtDepth;
attribute vec2 aGrid;
attribute float aSkirt;
varying vec3 vWorld;
varying vec3 vNg;
varying float vDist;
void main() {
  vec2 xz = uCenter + aGrid * uCell;
  float h = terrainHeight(xz);
  vec3 wp = vec3(xz.x, h - aSkirt * uSkirtDepth, xz.y);
  vWorld = wp;
  vNg = terrainNormal(xz, max(1.0, uCell * 0.5));
  vec4 mv = viewMatrix * vec4(wp, 1.0);
  vDist = length(mv.xyz);
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
${GLSL.standard}
${GLSL.swath}
${GLSL_GROUND_FIELD}
uniform vec2 uWheatFade;
uniform vec3 uSkyZenith, uSkyHorizon, uSkyGlow;
uniform vec4 uStormDir;          // dirX, dirZ (unit, from the camera toward the storm), presence 0..1, wall elevation (tan)
uniform float uSunDisc;
uniform float uQ;                // detail quality 0.4 .. 1
uniform sampler2D uDetSoil, uDetGrass, uDetStraw;
uniform sampler2D uGroundC, uGroundC2;
varying vec3 vWorld;
varying vec3 vNg;
varying float vDist;

// ---------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------
// value noise that fades to its mean when its wavelength is below the pixel footprint
float vnf(vec2 p, float freq, float fp) {
  float w = 1.0 - smoothstep(0.18, 0.55, fp * freq);
  return 0.5 + (vnoise(p * freq) - 0.5) * w;
}
vec2 rotv(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }

// tileable detail texture lookup, 2 taps (rotated + scaled) so the tiling never reads; textureGrad = hardware anisotropy
// returns: xy slope (m/m), z albedo variation (about 1.0), w height 0..1
vec4 detail(sampler2D tex, vec2 p, float tile, vec2 dpx, vec2 dpy) {
  vec2 uv1 = p / tile;
  vec4 a = textureGrad(tex, uv1, dpx / tile, dpy / tile);
  const float SC = 0.713; const float ANG = 0.61;
  vec2 q = rotv(p, ANG) / (tile * SC) + vec2(0.37, 0.71);
  vec4 b = textureGrad(tex, q, rotv(dpx, ANG) / (tile * SC), rotv(dpy, ANG) / (tile * SC));
  vec2 ga = a.xy * 2.0 - 1.0, gb = rotv(b.xy * 2.0 - 1.0, -ANG) * 1.2;
  vec4 r;
  r.xy = (ga + gb) * 0.7071;
  r.z = 0.5 + ((a.z - 0.5) + (b.z - 0.5)) * 0.7071;
  r.w = 0.5 * (a.w + b.w);
  r.z = r.z * 2.0;      // 0.5 -> 1.0
  return r;
}

vec3 skyApprox(vec3 rd) {
  float h = max(rd.y, 0.0);
  float mu = max(dot(rd, uSunDir), 0.0);
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(h, 0.42));
  col += uSkyGlow * (pow(mu, 5.0) * 0.45 + pow(mu, 48.0) * 1.2);
  col += uSkyGlow * 60.0 * smoothstep(0.99985, 0.99996, mu) * uSunDisc;
  float az = dot(normalize(rd.xz + vec2(1e-4)), uStormDir.xy);
  float wall = smoothstep(0.35, 0.92, az) * (1.0 - smoothstep(0.0, uStormDir.w, h)) * uStormDir.z;
  col = mix(col, vec3(0.02, 0.03, 0.035) + uAmbTop * 0.25, wall * 0.92);
  return col;
}

// ---------------------------------------------------------------------------------------------------------
// material accumulator
// ---------------------------------------------------------------------------------------------------------
struct Mat {
  vec3 alb;        // linear albedo (dry)
  float rough;     // 0 glossy .. 1 matte
  vec2 g;          // height gradient (dh/dx, dh/dz), m/m
  float ao;        // ambient occlusion
  float canopy;    // 0..1 canopy-style lighting (wheat / crops): wrap + back scatter
  float wetK;      // how strongly rain wets / darkens this surface (0 = not at all)
  float dirK;      // fraction of direct sun reaching the surface (canopy shade under 3D wheat)
  float trans;     // back-scatter strength
};
Mat mixM(Mat a, Mat b, float w) {
  Mat m;
  m.alb = mix(a.alb, b.alb, w); m.rough = mix(a.rough, b.rough, w); m.g = mix(a.g, b.g, w); m.ao = mix(a.ao, b.ao, w);
  m.canopy = mix(a.canopy, b.canopy, w); m.wetK = mix(a.wetK, b.wetK, w); m.dirK = mix(a.dirK, b.dirK, w); m.trans = mix(a.trans, b.trans, w);
  return m;
}
Mat newMat() { Mat m; m.alb = vec3(0.2); m.rough = 0.9; m.g = vec2(0.0); m.ao = 1.0; m.canopy = 0.0; m.wetK = 1.0; m.dirK = 1.0; m.trans = 0.0; return m; }

// shared per-pixel context
struct Ctx {
  vec2 p; vec2 dpx; vec2 dpy; float fp; float dist;
  float distFade;     // 0 near (3D wheat in charge) .. 1 far (painted wheat)
  vec2 lodge;         // lodge direction
  float lodgeAmt;
};

// ---------------------------------------------------------------------------------------------------------
// land-cover materials
// ---------------------------------------------------------------------------------------------------------
Mat matSoilBase(Ctx c, vec3 col, float tile) {   // bare soil with clods + pebbles
  Mat m = newMat();
  vec4 d = detail(uDetSoil, c.p, tile, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.2, 2.0);
  m.g = d.xy; m.rough = 0.92; m.ao = 0.55 + 0.45 * smoothstep(0.1, 0.6, d.w);
  return m;
}

Mat matWheat(Ctx c, float hash) {
  float fp = c.fp;
  // ---- far (painted) wheat canopy
  float ang = hash * 6.2831 + 0.5;
  float mott = vnf(c.p, 0.045, fp) * 0.6 + vnf(c.p, 0.21, fp) * 0.3 + vnf(c.p, 0.9, fp) * 0.1;
  vec3 gold = mix(vec3(0.62, 0.43, 0.14), vec3(0.78, 0.60, 0.24), mott);
  gold *= 0.90 + 0.22 * hash;
  float rowsK = 1.0 - smoothstep(0.02, 0.06, fp);
  vec2 q = rotv(c.p, ang);
  float rows = 0.5 + 0.5 * sin(q.x * 6.2831 / 0.17);
  gold *= 1.0 - 0.10 * rowsK * (rows - 0.5);
  float gust = gustField(c.p);
  gold *= 0.92 + 0.22 * gust * (0.3 + uWind.z * 0.08);
  Mat farM = newMat();
  farM.alb = gold; farM.rough = 0.8; farM.ao = 1.0; farM.canopy = 0.7; farM.trans = 0.5; farM.dirK = 1.0;
  // ---- near: dark earth with straw litter + green stalk bases under the 3D crop
  Mat nearM = matSoilBase(c, vec3(0.085, 0.058, 0.034), 2.0);
  vec4 st = detail(uDetStraw, c.p, 1.0, c.dpx, c.dpy);
  float litter = smoothstep(0.08, 0.5, st.w) * 0.8;
  nearM.alb = mix(nearM.alb, vec3(0.36, 0.27, 0.12) * st.z, litter * 0.55);
  nearM.g += st.xy * litter * 0.5;
  nearM.alb = mix(nearM.alb, vec3(0.05, 0.085, 0.02), 0.35);       // green stalk bases
  nearM.ao = 0.38; nearM.dirK = 0.35; nearM.canopy = 0.0;
  return mixM(nearM, farM, c.distFade);
}

Mat matGreen(Ctx c, float hash) {
  Mat m = newMat();
  float n1 = vnf(c.p, 0.05, c.fp), n2 = vnf(c.p, 0.4, c.fp);
  vec3 col = mix(vec3(0.10, 0.20, 0.035), vec3(0.20, 0.33, 0.07), n1) * (0.85 + 0.3 * hash);
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  m.alb = col * clamp(d.z * 1.0, 0.3, 1.8) * (0.9 + 0.2 * n2);
  m.g = d.xy * 0.8; m.rough = 0.8; m.ao = 0.6 + 0.4 * d.w; m.canopy = 0.5; m.trans = 0.3; m.wetK = 0.5;
  float gust = gustField(c.p);
  m.alb *= 0.94 + 0.2 * gust;
  return m;
}

Mat matStubble(Ctx c, float hash) {
  Mat m = newMat();
  float n1 = vnf(c.p, 0.04, c.fp);
  vec3 col = mix(vec3(0.46, 0.36, 0.17), vec3(0.58, 0.47, 0.24), n1) * (0.85 + 0.25 * hash);
  vec4 d = detail(uDetStraw, c.p, 1.0, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy * 1.3; m.rough = 0.85; m.ao = 0.55 + 0.45 * smoothstep(0.0, 0.5, d.w); m.canopy = 0.25; m.wetK = 0.7;
  return m;
}

Mat matPlowed(Ctx c, float hash) {
  Mat m = matSoilBase(c, vec3(0.26, 0.165, 0.10), 2.0);
  float ang = hash * 3.14159;
  vec2 dir = vec2(cos(ang), sin(ang));
  float w = dot(c.p, dir) / 0.74;
  float fw = c.fp / 0.74;
  float amp = (1.0 - smoothstep(0.12, 0.5, fw));
  float prof = sin(w * 6.2831);
  // ridges lighter / furrows darker + slope
  m.alb *= 1.0 + 0.30 * amp * prof;
  float dh = 0.10 * 6.2831 / 0.74 * cos(w * 6.2831) * amp;      // dh/dw (m/m): amplitude 10 cm
  m.g += dir * dh * 0.5;
  m.ao *= 1.0 - 0.45 * amp * smoothstep(0.2, 1.0, -prof);
  m.alb *= 0.88 + 0.24 * vnf(c.p, 0.05, c.fp);
  return m;
}

Mat matMeadow(Ctx c, float hash) {
  Mat m = newMat();
  float n1 = vnf(c.p, 0.035, c.fp), n2 = vnf(c.p, 0.3, c.fp);
  vec3 col = mix(vec3(0.13, 0.19, 0.045), vec3(0.27, 0.30, 0.08), n1) * (0.85 + 0.3 * n2);
  col = mix(col, vec3(0.30, 0.27, 0.10), smoothstep(0.6, 0.85, vnf(c.p, 0.012, c.fp)) * 0.6);   // sun-dried patches
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy; m.rough = 0.85; m.ao = 0.55 + 0.45 * d.w; m.wetK = 0.5; m.canopy = 0.15;
  return m;
}

Mat matForest(Ctx c) {
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  vec3 col = mix(vec3(0.045, 0.06, 0.025), vec3(0.10, 0.075, 0.035), vnf(c.p, 0.25, c.fp));
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy; m.rough = 0.9; m.ao = 0.35; m.dirK = 0.45;
  return m;
}

Mat matYard(Ctx c) {
  Mat m = matSoilBase(c, vec3(0.30, 0.235, 0.14), 2.0);
  float grassy = smoothstep(0.45, 0.7, vnf(c.p, 0.06, c.fp) + 0.15 * vnf(c.p, 0.5, c.fp));
  Mat gm = matMeadow(c, 0.5);
  return mixM(m, gm, grassy);
}

Mat matVerge(Ctx c) {      // grass + weeds at the crop / road boundary
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  float n1 = vnf(c.p, 0.3, c.fp), n2 = vnf(c.p, 1.7, c.fp);
  vec3 col = mix(vec3(0.15, 0.20, 0.05), vec3(0.30, 0.30, 0.09), n1) * (0.8 + 0.4 * n2);
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy * 1.2; m.rough = 0.85; m.ao = 0.5 + 0.5 * d.w; m.wetK = 0.5; m.canopy = 0.2;
  return m;
}

Mat matHedge(Ctx c) {
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  m.alb = vec3(0.045, 0.07, 0.025) * clamp(d.z, 0.3, 1.8);
  m.g = d.xy; m.ao = 0.4; m.dirK = 0.5; m.rough = 0.9;
  return m;
}

// ---------------------------------------------------------------------------------------------------------
// the dirt track / roads
// ---------------------------------------------------------------------------------------------------------
Mat matRoad(Ctx c, GfRoad R, float roadMask) {
  Mat m = newMat();
  float hw = R.hw;
  float s = R.s, as = abs(s), a = R.a;
  float k = R.kind;
  vec4 d = detail(uDetSoil, c.p, 2.0, c.dpx, c.dpy);
  float lump = vnf(vec2(a * 0.35, R.id * 5.0), 1.0, c.fp);
  if (k < 0.5) {
    // two ruts, a grassy centre strip, pale compacted shoulders
    float wander = 0.07 * sin(a * 0.31 + R.id) + 0.05 * (vnf(vec2(a * 0.5, 3.0), 1.0, c.fp) - 0.5);
    float rs = 0.78 * hw / 1.8;
    float sp = s - wander;
    float asp = abs(sp);
    float dr = asp - rs;                                   // signed distance from the rut centre line
    float sig = 0.15;
    float rut = exp(-dr * dr / (2.0 * sig * sig));
    float depth = 0.040 * (0.65 + 0.7 * lump);
    float bd = (asp - rs - 0.30) / 0.12;
    float berm = exp(-bd * bd);
    float bermH = 0.018;
    // albedo
    vec3 dust = mix(vec3(0.36, 0.28, 0.185), vec3(0.45, 0.37, 0.25), vnf(c.p, 0.8, c.fp));
    vec3 rutC = mix(vec3(0.13, 0.09, 0.055), vec3(0.20, 0.145, 0.09), vnf(c.p, 2.0, c.fp));
    vec3 grassC = mix(vec3(0.12, 0.17, 0.04), vec3(0.28, 0.27, 0.09), vnf(c.p, 1.3, c.fp));
    vec3 col = mix(dust, rutC, rut);
    float gcov = (1.0 - smoothstep(rs - 0.34, rs - 0.1, asp)) * (0.45 + 0.9 * vnf(vec2(a * 0.9, 7.0), 1.0, c.fp));
    gcov = clamp(gcov, 0.0, 1.0);
    col = mix(col, grassC, gcov);
    m.alb = col * clamp(d.z, 0.3, 1.9);
    // height profile gradient across the road: h = -depth*rut + bermH*berm
    float dhda = (depth / (sig * sig)) * dr * rut + bermH * (-2.0 * bd / 0.12) * berm;     // dh / d|s|
    float dhds = dhda * sign(sp + 1e-6);
    vec2 nrm = vec2(-R.t.y, R.t.x);
    m.g = d.xy * 0.9 + nrm * dhds;
    float gd = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy).w;
    m.ao = 1.0 - 0.55 * rut * (0.6 + 0.4 * depth / 0.04);
    m.rough = mix(0.9, 0.55, rut);
    m.wetK = 1.4;
    m.ao *= mix(1.0, 0.65 + 0.5 * gd, gcov);
  } else {
    // packed lane / main road: pale compacted gravel, faint wheel wear
    vec3 col = mix(vec3(0.34, 0.29, 0.21), vec3(0.44, 0.38, 0.28), vnf(c.p, 0.7, c.fp));
    float wear = exp(-pow((as - 0.8 * hw / 1.8 * 2.0) / 0.3, 2.0));
    col *= 1.0 - 0.18 * wear;
    m.alb = col * clamp(d.z, 0.3, 1.9);
    m.g = d.xy * 0.8; m.rough = 0.8; m.ao = 0.7 + 0.3 * d.w; m.wetK = 1.2;
  }
  return m;
}

// ---------------------------------------------------------------------------------------------------------
// lighting
// ---------------------------------------------------------------------------------------------------------
vec3 lightGround(Mat m, vec3 N, vec3 V, float shadow, float wet, float puddle, vec3 Pw) {
  vec3 L = uSunDir;
  float NdL = dot(N, L);
  float dif = max(NdL, 0.0);
  // canopy: wrapped lighting so lit crops glow at low sun instead of going dark
  float wrapW = 0.62;
  float canopyDif = max((NdL + wrapW) / (1.0 + wrapW), 0.0) * smoothstep(0.0, 0.05, L.y);
  dif = mix(dif, canopyDif, m.canopy);
  vec3 alb = m.alb;
  alb *= mix(1.0, 0.58, wet * m.wetK);
  vec3 sun = uSunColor * shadow * m.dirK;
  vec3 col = alb * sun * dif;
  if (m.trans > 0.0) {
    float back = pow(saturate(dot(-L, V) * 0.5 + 0.5), 3.0);
    col += alb * sun * m.trans * back * 0.7;
  }
  vec3 amb = mix(uAmbBottom, uAmbTop, N.y * 0.5 + 0.5) * uAmbIntensity;
  col += alb * amb * m.ao;
  // specular: GGX-ish, only when it matters (wet / smooth)
  float rough = mix(m.rough, 0.3 + 0.2 * m.rough, wet * m.wetK);
  rough = clamp(rough, 0.04, 1.0);
  float wetSpec = wet * m.wetK;
  if (wetSpec > 0.02) {
    vec3 H = normalize(L + V);
    float NdH = saturate(dot(N, H)), NdV = saturate(dot(N, V));
    float a2 = rough * rough; a2 *= a2; a2 = max(a2, 1e-4);
    float dd = NdH * NdH * (a2 - 1.0) + 1.0;
    float D = a2 / (PI * dd * dd);
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    float vis = 0.25 / max(0.15 + 0.85 * NdV, 0.05);
    col += sun * saturate(NdL) * D * vis * F * min(wetSpec, 1.0) * 2.0;
    vec3 R = reflect(-V, N);
    float horiz = smoothstep(-0.05, 0.1, R.y);
    col += skyApprox(R) * F * min(wetSpec, 1.0) * m.ao * horiz * 0.8;
  }
  // lightning: wrap-lit by the flash direction
  float fl = uLightA.x;
  if (fl > 0.001) {
    vec3 Ld = normalize(uLightA.yzw);
    float w = saturate(dot(N, Ld) * 0.5 + 0.5);
    col += alb * uLightColor * fl * (0.25 + 0.75 * w * w) * m.ao;
  }
  return col;
}

void main() {
  vec2 p = vWorld.xz;
  vec3 Ng = normalize(vNg);
  vec3 V = normalize(uCamPos - vWorld);
  Ctx c;
  c.p = p; c.dpx = dFdx(p); c.dpy = dFdy(p);
  c.fp = max(length(c.dpx), length(c.dpy));
  c.dist = vDist;
  c.distFade = smoothstep(uWheatFade.x, uWheatFade.y, vDist);
  c.lodge = vec2(0.0); c.lodgeAmt = 0.0;

  GfGround G = gf_ground(p);
  // soften the village boundary
  if (G.hero < 0.5 && G.edge > 98.0) G.village = smoothstep(-4.0, 4.0, G.villageSd);
  G.village *= 1.0 - G.water;
  G.grass = clamp(1.0 - (G.wheat + G.green + G.stubble + G.plowed + G.forest + G.village + G.water), 0.0, 1.0);

  // base land cover
  Mat M = newMat();
  float wsum = 0.0;
  Mat acc; acc.alb = vec3(0.0); acc.rough = 0.0; acc.g = vec2(0.0); acc.ao = 0.0; acc.canopy = 0.0; acc.wetK = 0.0; acc.dirK = 0.0; acc.trans = 0.0;
  // weighted sum helper (inline)
  #define ACCUM(W, MAT) { float w_ = (W); if (w_ > 0.004) { Mat t_ = (MAT); acc.alb += t_.alb * w_; acc.rough += t_.rough * w_; acc.g += t_.g * w_; acc.ao += t_.ao * w_; acc.canopy += t_.canopy * w_; acc.wetK += t_.wetK * w_; acc.dirK += t_.dirK * w_; acc.trans += t_.trans * w_; wsum += w_; } }
  ACCUM(G.wheat, matWheat(c, G.hash));
  ACCUM(G.green, matGreen(c, G.hash));
  ACCUM(G.stubble, matStubble(c, G.hash));
  ACCUM(G.plowed, matPlowed(c, G.hash));
  ACCUM(G.grass, matMeadow(c, G.hash));
  ACCUM(G.forest, matForest(c));
  ACCUM(G.village, matYard(c));
  ACCUM(G.water, matSoilBase(c, vec3(0.05, 0.05, 0.04), 2.0));
  float inv = 1.0 / max(wsum, 1e-3);
  M.alb = acc.alb * inv; M.rough = acc.rough * inv; M.g = acc.g * inv; M.ao = acc.ao * inv; M.canopy = acc.canopy * inv; M.wetK = acc.wetK * inv; M.dirK = acc.dirK * inv; M.trans = acc.trans * inv;

  // roads, verge, hedges
  float roadSd = 99.0;
  { vec4 cc = texture2D(uGroundC2, p / ${(8192).toFixed(1)} + 0.5); roadSd = (cc.a - 0.5) * 48.0; vec2 fuv = p / ${(512).toFixed(1)} + 0.5; if (abs(fuv.x - 0.5) < 0.48 && abs(fuv.y - 0.5) < 0.48) { cc = texture2D(uGroundC, fuv); roadSd = (cc.a - 0.5) * 48.0; } }
  if (roadSd < 8.0) {
    GfRoad R = gf_road(p);
    float roadW, clearW, e;
    gf_roadMasks(p, R, roadW, clearW, e);
    float verge = clearW * (1.0 - roadW);
    if (verge > 0.004) M = mixM(M, matVerge(c), verge * (1.0 - G.water));
    if (roadW > 0.004) M = mixM(M, matRoad(c, R, roadW), roadW);
    G.hedge *= 1.0 - clearW;
  }
  if (G.hedge > 0.004) M = mixM(M, matHedge(c), G.hedge);

  vec3 N = normalize(Ng + vec3(-M.g.x, 0.0, -M.g.y));
  float shadow = sunVisibility(vWorld + Ng * 0.05);
  float wet = uStormMisc.z;
  vec3 col = lightGround(M, N, V, shadow, wet, 0.0, vWorld);
  gl_FragColor = vec4(col, 1.0);
}`;

export class TerrainModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.levels = [];
    this.group = new THREE.Group();
    this._stormDir = new THREE.Vector4(0, -1, 0, 0.1);
  }
  _bakeDetail() {
    const ctx = this.ctx, r = ctx.renderer;
    const kinds = ['soil', 'grass', 'straw'];
    const mat = new THREE.ShaderMaterial({
      uniforms: { uKind: { value: 0 }, uTileM: { value: 1 }, uSizePx: { value: 512 } },
      vertexShader: FS_VERT, fragmentShader: BAKE_FRAG, depthTest: false, depthWrite: false,
    });
    const pass = new FullscreenPass(mat);
    this.detail = {};
    const aniso = Math.min(16, r.capabilities.getMaxAnisotropy ? r.capabilities.getMaxAnisotropy() : 1);
    const prevRT = r.getRenderTarget();
    kinds.forEach((k, i) => {
      const d = DETAIL[k];
      const rt = new THREE.WebGLRenderTarget(d.size, d.size, {
        type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter,
        wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping, generateMipmaps: true, depthBuffer: false, stencilBuffer: false, anisotropy: aniso,
      });
      rt.texture.colorSpace = THREE.NoColorSpace;
      mat.uniforms.uKind.value = i; mat.uniforms.uTileM.value = d.tile; mat.uniforms.uSizePx.value = d.size;
      pass.render(r, rt);
      this.detail[k] = rt;
    });
    r.setRenderTarget(prevRT);
  }
  async init() {
    const ctx = this.ctx;
    if (!ctx.__groundV2) {
      const G2 = createGround(); ctx.__groundV2 = G2; ctx.ground = G2;
      for (const k in G2.uniforms) ctx.U[k].value = G2.uniforms[k].value;
    }
    this._bakeDetail();
    const geoHole = ringGeometry(true), geoFull = ringGeometry(false);
    for (let i = 0; i < LEVELS; i++) {
      const cell = 2 * Math.pow(2, i);
      const mat = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: FRAG,
        uniforms: ctx.uniforms({
          uCenter: { value: new THREE.Vector2() }, uCell: { value: cell }, uSkirtDepth: { value: cell * 0.5 + 3 },
          uWheatFade: { value: new THREE.Vector2(WHEAT_LOOK.nearFade0, WHEAT_LOOK.nearFade1) },
          uSkyZenith: { value: new THREE.Vector3() }, uSkyHorizon: { value: new THREE.Vector3() }, uSkyGlow: { value: new THREE.Vector3() },
          uStormDir: { value: this._stormDir }, uSunDisc: { value: 1 }, uQ: { value: 1 },
          uDetSoil: { value: this.detail.soil.texture }, uDetGrass: { value: this.detail.grass.texture }, uDetStraw: { value: this.detail.straw.texture },
        }),
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(i === 0 ? geoFull : geoHole, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -10 + i;
      this.levels.push({ mesh, mat, cell });
      this.group.add(mesh);
    }
    ctx.scene.add(this.group);
  }
  update(state) {
    const c = state.cam.pos;
    const sd = this._stormDir;
    const dx = state.storm.center.x - c.x, dz = state.storm.center.z - c.z;
    const dl = Math.hypot(dx, dz) || 1;
    sd.set(dx / dl, dz / dl, Math.min(1, state.storm.intensity * (0.35 + 0.65 * Math.min(1, state.t / 90))), Math.min(0.9, 1200 / Math.max(dl, 400)));
    const sk = state.sky;
    for (const L of this.levels) {
      const step = L.cell * 2;
      const cx = Math.floor(c.x / step) * step, cz = Math.floor(c.z / step) * step;
      const u = L.mat.uniforms;
      u.uCenter.value.set(cx, cz);
      u.uSkyZenith.value.set(sk.zenith.r, sk.zenith.g, sk.zenith.b);
      u.uSkyHorizon.value.set(sk.horizon.r, sk.horizon.g, sk.horizon.b);
      u.uSkyGlow.value.set(sk.glow.r, sk.glow.g, sk.glow.b);
      u.uSunDisc.value = state.sun.disc;
      u.uQ.value = this.ctx.quality.detail ?? 1;
    }
  }
}
