// Terrain (v2): nested square rings of grid cells (a geometry clipmap) displaced in the vertex shader by the analytic
// terrainHeight() with ANALYTIC per-vertex normals, shaded per pixel from the analytic ground description
// (ground.js gf_*): crisp fields / hedges / roads at every distance, GPU-baked tileable detail textures (soil, grass,
// straw) with mip + anisotropic filtering, wet look (puddles, sky reflection), pond, swath look.
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { FullscreenPass, FS_VERT } from '../render/post.js';
import { GLSL_GROUND_FIELD, GLSL_WHEAT_PAINT } from './ground.js';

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
  vec2 wp = uv + 0.012 * vec2(tvn(uv * 13.0, 13.0) - 0.5, tvn(uv * 13.0 + 7.0, 13.0) - 0.5) + 0.004 * vec2(tvn(uv * 41.0, 41.0) - 0.5, tvn(uv * 41.0 + 3.0, 41.0) - 0.5);
  vec4 q1 = tcell(wp * 30.0, 30.0), q2 = tcell(wp * 71.0 + 0.3, 71.0), q3 = tcell(wp * 137.0 + 0.6, 137.0);
  float cr = 0.5 * sstep(0.62, 0.05, q1.x) * (0.55 + 0.45 * q1.y) + 0.32 * sstep(0.6, 0.05, q2.x) * (0.55 + 0.45 * q2.y) + 0.18 * sstep(0.6, 0.05, q3.x);
  vec2 w = uv + 0.025 * vec2(tvn(uv * 9.0, 9.0) - 0.5, tvn(uv * 9.0 + 3.0, 9.0) - 0.5);
  vec4 c1 = tcell(w * 9.0, 9.0);
  float clod = sstep(0.62, 0.0, c1.x) * (0.5 + 0.5 * c1.y);
  float l1, l2;
  float p1 = pebbles(uv, 17.0, 0.30, 0.13, 0.28, l1);
  float p2 = pebbles(uv + 0.37, 43.0, 0.45, 0.16, 0.36, l2);
  float peb = max(p1, p2 * 0.8);
  float h = 0.34 * lump + 0.30 * cr + 0.22 * clod + 0.55 * peb;
  float lum = 0.5 + 0.30 * (lump - 0.5) + 0.26 * (cr - 0.3) + 0.12 * (clod - 0.3);
  float pl = p1 > p2 * 0.8 ? l1 : l2;
  lum = mix(lum, lum * pl, smoothstep(0.02, 0.2, peb));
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
  float tuft = sstep(0.75, 0.0, c.x) * (0.5 + 0.5 * c.y);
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
  float S = uKind == 0 ? 0.035 : (uKind == 1 ? 0.040 : 0.012);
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
${GLSL_WHEAT_PAINT}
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

// tramlines (same lattice as the 3D wheat: wheat.js TRAM_ANGLE 0.17, spacing 12 m, half width 0.27 m, offset 4.3)
const vec2 TRAM_DIR = vec2(0.98558, -0.16918);
const vec2 TRAM_PERP = vec2(0.16918, 0.98558);      // direction the tramlines (and the drill passes) run along

// ---------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------
// value noise that fades to its mean when its wavelength is below the pixel footprint
float vnf(vec2 p, float freq, float fp) {
  float k = fp * freq;
  if (k > 0.55) return 0.5;
  float w = 1.0 - smoothstep(0.18, 0.55, k);
  return 0.5 + (vnoise(p * freq) - 0.5) * w;
}
vec2 rotv(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// box-filtered coverage of periodic stripes (centre line every 'period', half width halfW) over a footprint fpq along the normal
float stripeCov(float q, float period, float halfW, float fpq) {
  if (fpq > period * 0.45) return min(2.0 * halfW / period, 1.0);
  float d = abs(fract(q / period + 0.5) - 0.5) * period;
  float w = max(fpq, 0.01) * 0.5;
  return clamp((min(d + w, halfW) - max(d - w, -halfW)) / (2.0 * w), 0.0, 1.0);
}

// tileable detail texture lookup, 2 taps (rotated + scaled) so the tiling never reads; textureGrad = hardware anisotropy
// returns: xy slope (m/m), z albedo variation (about 1.0), w height 0..1
vec4 detail(sampler2D tex, vec2 p, float tile, vec2 dpx, vec2 dpy) {
  if (max(dot(dpx, dpx), dot(dpy, dpy)) > tile * tile * 0.30) return vec4(0.0, 0.0, 1.0, 0.5);
  vec2 uv1 = p / tile;
  vec4 a = textureGrad(tex, uv1, dpx / tile, dpy / tile);
  if (uQ < 0.6) return vec4((a.xy * 2.0 - 1.0) * 1.56, 1.0 + (a.z - 0.5) * 1.75, a.w);      // low tier: one tap (same mean look)
  const float SC = 0.713; const float ANG = 0.61;
  vec2 q = rotv(p, ANG) / (tile * SC) + vec2(0.37, 0.71);
  vec4 b = textureGrad(tex, q, rotv(dpx, ANG) / (tile * SC), rotv(dpy, ANG) / (tile * SC));
  vec2 ga = a.xy * 2.0 - 1.0, gb = rotv(b.xy * 2.0 - 1.0, -ANG) * 1.2;
  vec4 r;
  r.xy = (ga + gb) * 0.7071;
  r.z = 1.0 + ((a.z - 0.5) + (b.z - 0.5)) * 0.7071 * 2.0 * 0.62;      // 0.5 -> 1.0, contrast damped
  r.w = 0.5 * (a.w + b.w);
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
  col += uLightColor * uLightA.x * 0.35;                      // the whole sky lights up in a flash
  return col;
}

// ---------------------------------------------------------------------------------------------------------
// the storm swath (flattened, spiral-combed crop; scoured strips). Mirrors lodgeAt() in shaderlib + extras.
// ---------------------------------------------------------------------------------------------------------
struct Sw { float amt; vec2 dir; float ao; float E; float W; float along; float age; };
Sw swathAt(vec2 p) {
  Sw s; s.amt = 0.0; s.dir = vec2(1.0, 0.0); s.ao = 0.0; s.E = 1.0; s.W = 1.0; s.along = 0.0; s.age = 0.0;
  float off = p.x * TRAVEL.y - p.y * TRAVEL.x;
  if (abs(off) > 520.0) return s;
  float Dp = -(p.x * TRAVEL.x + p.y * TRAVEL.y);
  float tp = 1e9, W = 0.0, E = 0.0;
  for (int i = 0; i < 39; i++) {
    if (i + 1 >= uSwathCount) break;
    vec4 a = uSwath[i], b = uSwath[i + 1];
    if (Dp <= a.x && Dp >= b.x) {
      float u = (a.x - Dp) / max(a.x - b.x, 1e-3);
      tp = mix(a.y, b.y, u); W = mix(a.z, b.z, u); E = mix(a.w, b.w, u);
      break;
    }
  }
  if (tp > 1e8) return s;
  float passed = smoothstep(tp - 0.5, tp + 4.0, uTime);
  float ao = abs(off);
  float amount = smoothstep(E * 0.95, E * 1.25, ao) * (1.0 - smoothstep(W, W * 1.9, ao));
  vec2 perp = vec2(TRAVEL.y, -TRAVEL.x);
  vec2 q = perp * off;
  vec2 tang = vec2(q.y, -q.x) / max(ao, 1e-3);
  vec2 inw = -q / max(ao, 1e-3);
  float side = off > 0.0 ? -0.35 : 0.35;
  s.dir = normalize(tang * 0.8 + inw * 0.45 + TRAVEL * side + 1e-4);
  s.amt = amount * passed; s.ao = ao; s.E = E; s.W = W; s.along = Dp; s.age = uTime - tp;
  return s;
}

// ---------------------------------------------------------------------------------------------------------
// material accumulator
// ---------------------------------------------------------------------------------------------------------
struct Mat {
  vec3 alb;        // linear albedo (dry)
  float rough;     // 0 glossy .. 1 matte
  vec2 g;          // height gradient (dh/dx, dh/dz), m/m
  float ao;        // ambient occlusion
  float canopy;    // 0..1 canopy-style lighting (wheat / crops): bent normal + back scatter
  float wetK;      // how strongly rain wets / darkens this surface (0 = not at all)
  float dirK;      // fraction of direct sun reaching the surface (canopy shade under 3D wheat)
  float trans;     // back-scatter strength
  float kk;        // straw sheen (lodged crop): extra sun-lit radiance fraction
  float hollow;    // 0..1 how readily rain water pools here (ruts, furrows, hollows)
};
Mat mixM(Mat a, Mat b, float w) {
  Mat m;
  m.alb = mix(a.alb, b.alb, w); m.rough = mix(a.rough, b.rough, w); m.g = mix(a.g, b.g, w); m.ao = mix(a.ao, b.ao, w);
  m.canopy = mix(a.canopy, b.canopy, w); m.wetK = mix(a.wetK, b.wetK, w); m.dirK = mix(a.dirK, b.dirK, w); m.trans = mix(a.trans, b.trans, w);
  m.kk = mix(a.kk, b.kk, w); m.hollow = mix(a.hollow, b.hollow, w);
  return m;
}
Mat newMat() { Mat m; m.alb = vec3(0.2); m.rough = 0.9; m.g = vec2(0.0); m.ao = 1.0; m.canopy = 0.0; m.wetK = 1.0; m.dirK = 1.0; m.trans = 0.0; m.kk = 0.0; m.hollow = 0.0; return m; }

// shared per-pixel context
struct Ctx {
  vec2 p; vec2 dpx; vec2 dpy; float fp; float dist;
  float distFade;     // 0 near (3D wheat in charge) .. 1 far (painted wheat)
  Sw sw;              // storm swath
  float edge;         // distance to the field border (m)
  vec3 V;
};

// value noise on a stretched / rotated lattice (axes axA, axB, cycles per metre f), faded to its mean when the pixel footprint
// (in lattice cells) gets large: streaks along rows, combed straw, drill passes - never aliases or shimmers
float vnFrame(Ctx c, vec2 axA, vec2 axB, vec2 f, float seed) {
  vec2 q = vec2(dot(c.p, axA), dot(c.p, axB)) * f;
  vec2 dqx = vec2(dot(c.dpx, axA), dot(c.dpx, axB)) * f, dqy = vec2(dot(c.dpy, axA), dot(c.dpy, axB)) * f;
  float k = max(max(abs(dqx.x), abs(dqx.y)), max(abs(dqy.x), abs(dqy.y)));
  if (k > 0.55) return 0.5;
  return 0.5 + (vnoise(q + seed) - 0.5) * (1.0 - smoothstep(0.18, 0.55, k));
}

// small flowers / weeds as albedo specks: returns rgb + coverage
vec4 flowers(vec2 p, float fp, float dens, float seed) {
  if (fp > 0.16 || uQ < 0.6) return vec4(0.0);
  const float CS = 0.21;
  vec2 q = p / CS; vec2 i = floor(q); vec2 f = q - i;
  float h = hash12(i + seed * 17.0);
  if (h > dens) return vec4(0.0);
  vec2 o = 0.22 + 0.56 * hash22(i + 3.1 + seed);
  float hh = h / dens;
  float r = 0.05 + 0.07 * fract(hh * 7.31);
  float cov = 1.0 - smoothstep(r * 0.6, r, length(f - o));
  float k = fract(hh * 3.7 + seed);
  vec3 col = k < 0.42 ? vec3(0.80, 0.78, 0.62) : (k < 0.72 ? vec3(0.85, 0.55, 0.03) : (k < 0.90 ? vec3(0.30, 0.10, 0.42) : vec3(0.62, 0.05, 0.03)));
  return vec4(col, cov * (1.0 - smoothstep(0.06, 0.16, fp)));
}

// ---------------------------------------------------------------------------------------------------------
// land-cover materials
// ---------------------------------------------------------------------------------------------------------
Mat matSoilBase(Ctx c, vec3 col, float tile) {   // bare soil with clods + pebbles
  Mat m = newMat();
  vec4 d = detail(uDetSoil, c.p, tile, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.2, 2.0);
  m.g = d.xy; m.rough = 0.92; m.ao = 0.55 + 0.45 * smoothstep(0.1, 0.6, d.w); m.hollow = 0.08 + 0.45 * vnf(c.p, 0.11, c.fp) * vnf(c.p, 0.31, c.fp);
  return m;
}

// swath treatment of the painted crop: crop laid flat and combed (pale straw, darker streaks where the stalks pile up, wavy), + KK sheen
// along the lay direction. The lay direction is constant on each side of the track (antiparallel: cyclonic), so the streak lattice never scrambles.
void applyLodge(inout Mat m, Ctx c, float strength) {
  float L = c.sw.amt * strength;
  if (L < 0.01) return;
  vec2 ld = c.sw.dir, pp = vec2(-ld.y, ld.x);
  Ctx cw = c;                                                         // wavy streaks: smooth domain warp (Jacobian ~1, footprint unchanged)
  cw.p += 13.0 * (vec2(vnoise(c.p * 0.0085 + 2.3), vnoise(c.p * 0.0085 + 8.1)) - 0.5);
  float s1 = vnFrame(cw, ld, pp, vec2(1.0 / 26.0, 1.0 / 0.85), 0.0);
  float s2 = vnFrame(cw, ld, pp, vec2(1.0 / 120.0, 1.0 / 4.2), 7.0);
  float s3 = vnFrame(cw, ld, pp, vec2(1.0 / 4.0, 1.0 / 0.21), 3.0);
  float st = s1 * 0.30 + s2 * 0.50 + s3 * 0.20;
  st = clamp(0.5 + (st - 0.5) * 1.6, 0.0, 1.0);
  vec3 lodged = vec3(0.78, 0.62, 0.34) * (0.50 + 1.00 * st);       // lighter straw than the standing crop, darker streaks
  lodged = mix(lodged, lodged * vec3(0.80, 0.70, 0.55), smoothstep(0.55, 0.0, st) * 0.5);
  m.alb = mix(m.alb, lodged, L * 0.84);
  m.g *= 1.0 - 0.5 * L;
  m.canopy = mix(m.canopy, 0.30, L);
  m.trans *= 1.0 - 0.6 * L;
  m.ao = mix(m.ao, 0.85, L * 0.6);
  m.rough = mix(m.rough, 0.55, L);
  // Kajiya-Kay: straw lying flat along 'ld' glints where the lay direction lines up with sun and eye
  vec3 T = vec3(ld.x, 0.0, ld.y);
  float tl = dot(T, uSunDir), tv = dot(T, c.V);
  float kk = pow(saturate(tl * tv + sqrt(max(1.0 - tl * tl, 0.0)) * sqrt(max(1.0 - tv * tv, 0.0))), 14.0);
  m.kk += L * kk * (0.30 + 0.70 * st) * 1.25;
}

Mat matWheat(Ctx c, float hash, float rnd) {
  float fp = c.fp;
  // what lies UNDER the 3D crop: dark earth + litter only close to the camera; beyond ~45-90 m the painted crop itself, so any crack between
  // the canopy's clipmap rings / tiles (they show as a dark grid from above) reveals more crop, never black soil
  float underK = max(c.distFade, smoothstep(45.0, 90.0, c.dist));
  // ---- far (painted) wheat canopy: an aerial photograph of ripe wheat
  Mat farM = newMat();
  if (underK > 0.001) {
    vec3 gold = wpTone(c.p, hash, fp);                                  // field colour (ripeness palette) + large-scale patchiness (shared with the 3D crown shells)
    float sd = hash * 57.0;
    // drill passes + combing: streak noise on the tramline lattice, faded by the pixel footprint (no aliasing, no shimmer)
    float bands = vnFrame(c, TRAM_PERP, TRAM_DIR, vec2(1.0 / 170.0, 1.0 / 3.4), sd) - 0.5;
    float comb1 = vnFrame(c, TRAM_PERP, TRAM_DIR, vec2(1.0 / 26.0, 1.0 / 0.95), sd + 3.0) - 0.5;
    float comb2 = vnFrame(c, TRAM_PERP, TRAM_DIR, vec2(1.0 / 6.0, 1.0 / 0.30), sd + 9.0) - 0.5;
    gold *= 1.0 + 0.20 * bands + 0.16 * comb1 + 0.14 * comb2;
    float speck = vnf(c.p, 1.3, fp) - 0.5;                              // ear speckle (only when resolved)
    gold *= 1.0 + 0.12 * speck;
    // drill rows (0.17 m): only while they are resolved
    float rowsK = 1.0 - smoothstep(0.02, 0.06, fp);
    if (rowsK > 0.01) {
      vec2 q = rotv(c.p, hash * 6.2831 + 0.5);
      gold *= 1.0 - 0.10 * rowsK * (0.5 + 0.5 * sin(q.x * 6.2831 / 0.17) - 0.5);
    }
    // tramlines: the 3D crop leaves the same lanes open. Subtle in the paint: thin, uneven along their length, often broken
    float lanes = stripeCov(dot(c.p, TRAM_DIR) + 4.3, 12.0, 0.27, abs(dot(c.dpx, TRAM_DIR)) + abs(dot(c.dpy, TRAM_DIR)));
    if (lanes > 0.003) {
      float laneK = floor((dot(c.p, TRAM_DIR) + 4.3) / 12.0 + 0.5);
      float lv = smoothstep(0.22, 0.70, vnf(vec2(dot(c.p, TRAM_PERP) * 0.045, laneK * 7.3 + hash * 9.0), 1.0, fp * 0.045));
      gold = mix(gold, gold * vec3(0.84, 0.77, 0.64), clamp(lanes * 0.62 * lv, 0.0, 1.0));
    }
    // headland: a perimeter strip drilled the other way (slightly different tone), thinner crop at the border, bare dust at the very edge
    float hl = 1.0 - smoothstep(2.0, 14.0, c.edge);
    gold *= 1.0 - 0.06 * (1.0 - smoothstep(8.0, 22.0, c.edge));
    gold = mix(gold, gold * vec3(1.08, 1.0, 0.8), hl * 0.5);
    gold = mix(gold, vec3(0.36, 0.26, 0.13), (1.0 - smoothstep(0.5, 3.0, c.edge)) * 0.35);
    // gust waves travelling through the crop (needs wind: none in the calm eye)
    if (uWind.z > 1.0) gold *= 1.0 + 0.8 * (wpGust(c.p, fp) - 0.45) * smoothstep(1.0, 5.0, uWind.z);
    farM.alb = gold; farM.rough = 0.8; farM.ao = 1.0; farM.canopy = 1.0; farM.trans = 0.6; farM.dirK = 1.0; farM.wetK = 0.7;
    applyLodge(farM, c, 1.0);
  }
  // ---- near: dark earth with straw litter + green stalk bases under the 3D crop
  Mat nearM = newMat();
  if (underK < 0.999) {
    nearM = matSoilBase(c, vec3(0.085, 0.058, 0.034), 2.0);
    vec4 st = detail(uDetStraw, c.p, 1.0, c.dpx, c.dpy);
    float litter = smoothstep(0.08, 0.5, st.w) * 0.8;
    litter = mix(litter, 0.95, c.sw.amt);
    nearM.alb = mix(nearM.alb, vec3(0.36, 0.27, 0.12) * st.z, litter * 0.55);
    nearM.g += st.xy * litter * 0.5;
    nearM.alb = mix(nearM.alb, vec3(0.05, 0.085, 0.02), 0.35 * (1.0 - c.sw.amt));       // green stalk bases
    nearM.ao = mix(0.38, 0.7, c.sw.amt); nearM.dirK = mix(0.35, 0.9, c.sw.amt); nearM.canopy = 0.0;
    float lanes = stripeCov(dot(c.p, TRAM_DIR) + 4.3, 12.0, 0.27, abs(dot(c.dpx, TRAM_DIR)) + abs(dot(c.dpy, TRAM_DIR)));
    nearM.dirK = mix(nearM.dirK, 1.0, lanes); nearM.ao = mix(nearM.ao, 0.9, lanes);
    // the lane floor: dry trampled soil and crushed straw (lighter than the shaded earth under the crop, never a black line)
    nearM.alb = mix(nearM.alb, vec3(0.27, 0.20, 0.105) * (0.75 + 0.5 * vnf(c.p, 0.9, c.fp)), lanes * 0.85);
  }
  return mixM(nearM, farM, underK);
}

Mat matGreen(Ctx c, float hash, float rnd) {
  Mat m = newMat();
  float n1 = vnf(c.p, 0.05, c.fp), n2 = vnf(c.p, 0.4, c.fp);
  // crop type per field: grass-green barley / blue-green / yellow-green
  vec3 a0 = mix(vec3(0.10, 0.20, 0.035), vec3(0.09, 0.19, 0.07), smoothstep(0.35, 0.6, rnd));
  vec3 a1 = mix(vec3(0.20, 0.33, 0.07), vec3(0.17, 0.30, 0.12), smoothstep(0.35, 0.6, rnd));
  vec3 y0 = vec3(0.19, 0.27, 0.05), y1 = vec3(0.34, 0.38, 0.08);
  float yel = smoothstep(0.72, 0.9, rnd);
  vec3 col = mix(mix(a0, a1, n1), mix(y0, y1, n1), yel) * (0.85 + 0.3 * hash);
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.3, 1.8) * (0.9 + 0.2 * n2);
  m.g = d.xy * 0.8; m.rough = 0.8; m.ao = 0.6 + 0.4 * d.w; m.canopy = 0.6; m.trans = 0.4; m.wetK = 0.5;
  m.hollow = 0.08 + 0.3 * smoothstep(0.55, 0.8, vnf(c.p, 0.08, c.fp));
  // drilled rows + tramlines
  float ang = hash * 3.14159 + 1.0;
  vec2 q = rotv(c.p, ang);
  float rowsK = 1.0 - smoothstep(0.03, 0.10, c.fp);
  m.alb *= 1.0 - 0.13 * rowsK * (0.5 + 0.5 * sin(q.x * 6.2831 / 0.19) - 0.5);
  float lanes = stripeCov(dot(c.p, vec2(cos(ang), sin(ang))) + 3.1, 9.0, 0.28, abs(dot(c.dpx, vec2(cos(ang), sin(ang)))) + abs(dot(c.dpy, vec2(cos(ang), sin(ang)))));
  m.alb = mix(m.alb, vec3(0.22, 0.15, 0.08), lanes * 0.7);
  float gust = gustField(c.p);
  m.alb *= 0.94 + 0.2 * gust;
  float hl = 1.0 - smoothstep(2.0, 12.0, c.edge);
  m.alb = mix(m.alb, m.alb * vec3(1.1, 1.0, 0.8), hl * 0.35);
  applyLodge(m, c, 0.75);
  return m;
}

Mat matStubble(Ctx c, float hash, float rnd) {
  Mat m = newMat();
  float n1 = vnf(c.p, 0.04, c.fp);
  vec3 col = mix(vec3(0.46, 0.36, 0.17), vec3(0.58, 0.47, 0.24), n1) * (0.85 + 0.25 * hash);
  // freshly cut = pale straw, older = darker / dustier, a few with bales' worth of swath rows
  col = mix(col, col * vec3(0.8, 0.74, 0.68), smoothstep(0.55, 1.0, rnd) * 0.6);
  vec4 d = detail(uDetStraw, c.p, 1.0, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy * 1.3; m.rough = 0.85; m.ao = 0.55 + 0.45 * smoothstep(0.0, 0.5, d.w); m.canopy = 0.25; m.wetK = 0.7;
  m.hollow = 0.08 + 0.3 * smoothstep(0.55, 0.8, vnf(c.p, 0.09, c.fp));
  // combine passes: broad light/dark stripes
  float ang = hash * 6.2831;
  vec2 dir = vec2(cos(ang), sin(ang));
  float st = stripeCov(dot(c.p, dir), 6.0, 1.5, abs(dot(c.dpx, dir)) + abs(dot(c.dpy, dir)));
  m.alb *= 1.0 + 0.10 * (st - 0.5);
  applyLodge(m, c, 0.15);
  return m;
}

Mat matPlowed(Ctx c, float hash, float rnd) {
  vec3 base = mix(vec3(0.26, 0.165, 0.10), vec3(0.30, 0.20, 0.12), smoothstep(0.3, 0.7, rnd));
  base = mix(base, vec3(0.36, 0.30, 0.22), smoothstep(0.82, 1.0, rnd) * 0.7);        // chalky field
  Mat m = matSoilBase(c, base, 2.0);
  float ang = hash * 3.14159;
  vec2 dir = vec2(cos(ang), sin(ang));
  float w = dot(c.p, dir) / 0.74;
  float fw = c.fp / 0.74;
  float amp = (1.0 - smoothstep(0.12, 0.5, fw));
  float prof = sin(w * 6.2831);
  // ridges lighter / furrows darker + slope + self shadow of the low sun across the furrows
  m.alb *= 1.0 + 0.30 * amp * prof;
  float dh = 0.10 * 6.2831 / 0.74 * cos(w * 6.2831) * amp;      // dh/dw (m/m): amplitude 10 cm
  m.g += dir * dh * 0.5;
  m.ao *= 1.0 - 0.45 * amp * smoothstep(0.2, 1.0, -prof);
  m.alb *= 0.88 + 0.24 * vnf(c.p, 0.05, c.fp);
  // furrow shadowing by the low sun: furrows whose axis is across the sun stay dark
  float across = abs(dot(dir, normalize(uSunDir.xz + 1e-4)));
  float shade = smoothstep(0.35, 0.98, across) * sstep(0.45, 0.05, uSunDir.y) * amp;
  m.dirK *= 1.0 - shade * 0.8 * smoothstep(-0.2, 1.0, -prof);
  m.hollow = 0.15 + 0.85 * amp * smoothstep(0.2, 1.0, -prof) * (0.35 + 0.65 * vnf(c.p, 0.13, c.fp)) + 0.15 * vnf(c.p, 0.05, c.fp);
  return m;
}

Mat matMeadow(Ctx c, float hash, float rnd) {
  Mat m = newMat();
  float n1 = vnf(c.p, 0.035, c.fp), n2 = vnf(c.p, 0.3, c.fp);
  vec3 col = mix(vec3(0.13, 0.19, 0.045), vec3(0.27, 0.30, 0.08), n1) * (0.85 + 0.3 * n2);
  col = mix(col, vec3(0.30, 0.27, 0.10), smoothstep(0.6, 0.85, vnf(c.p, 0.012, c.fp)) * 0.6);   // sun-dried patches
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy; m.rough = 0.85; m.ao = 0.55 + 0.45 * d.w; m.wetK = 0.5; m.canopy = 0.3; m.trans = 0.25;
  m.hollow = 0.10 + 0.42 * smoothstep(0.5, 0.78, vnf(c.p, 0.06, c.fp) * 0.6 + vnf(c.p, 0.017, c.fp) * 0.4);
  float kind = rnd;
  if (kind < 0.40) {                                   // mown hay field: alternating cutting stripes
    float ang = hash * 3.14159 + 0.4;
    vec2 dir = vec2(cos(ang), sin(ang));
    float st = stripeCov(dot(c.p, dir), 7.0, 1.75, abs(dot(c.dpx, dir)) + abs(dot(c.dpy, dir)));
    m.alb *= 1.0 + 0.22 * (st - 0.5) * 2.0 * 0.5;
    m.alb = mix(m.alb, m.alb * vec3(1.18, 1.1, 0.7), 0.35);
  } else if (kind < 0.75) {                            // flowery meadow: tall seed heads + wildflowers
    m.alb *= vec3(1.0, 0.96, 0.8);
    vec4 fl = flowers(c.p, c.fp, 0.06, 1.0);
    m.alb = mix(m.alb, fl.rgb * 0.7, fl.a * 0.85);
  }
  return m;
}

Mat matForest(Ctx c) {
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  vec3 col = mix(vec3(0.045, 0.06, 0.025), vec3(0.10, 0.075, 0.035), vnf(c.p, 0.25, c.fp));
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy; m.rough = 0.9; m.ao = 0.35; m.dirK = 0.45; m.hollow = 0.2;
  return m;
}

Mat matYard(Ctx c) {
  Mat m = matSoilBase(c, vec3(0.30, 0.235, 0.14), 2.0);
  float grassy = smoothstep(0.45, 0.7, vnf(c.p, 0.06, c.fp) + 0.15 * vnf(c.p, 0.5, c.fp));
  Mat gm = matMeadow(c, 0.5, 0.9);
  return mixM(m, gm, grassy);
}

Mat matVerge(Ctx c) {      // grass + weeds at the crop / road boundary
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  float n1 = vnf(c.p, 0.3, c.fp), n2 = vnf(c.p, 1.7, c.fp);
  vec3 col = mix(vec3(0.21, 0.185, 0.065), vec3(0.39, 0.29, 0.10), n1) * (0.8 + 0.4 * n2);     // late-summer verge: dry, golden-olive (never acid green)
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy * 1.2; m.rough = 0.85; m.ao = 0.5 + 0.5 * d.w; m.wetK = 0.5; m.canopy = 0.25; m.trans = 0.25;
  m.hollow = 0.10 + 0.35 * smoothstep(0.55, 0.8, vnf(c.p, 0.15, c.fp));
  vec4 fl = flowers(c.p, c.fp, 0.10, 2.0);
  m.alb = mix(m.alb, fl.rgb * 0.7, fl.a * 0.85);
  return m;
}

Mat matHedge(Ctx c) {
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  m.alb = vec3(0.045, 0.07, 0.025) * clamp(d.z, 0.3, 1.8);
  m.g = d.xy; m.ao = 0.4; m.dirK = 0.5; m.rough = 0.9; m.hollow = 0.0;
  return m;
}

// muddy reed fringe around the pond
Mat matReeds(Ctx c) {
  Mat m = newMat();
  vec4 d = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);
  vec3 col = mix(vec3(0.045, 0.05, 0.02), vec3(0.15, 0.13, 0.05), vnf(c.p, 0.9, c.fp));
  m.alb = col * clamp(d.z, 0.3, 1.8);
  m.g = d.xy * 1.4; m.rough = 0.8; m.ao = 0.35; m.dirK = 0.6; m.canopy = 0.3; m.wetK = 1.1; m.hollow = 0.6;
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
    vec3 dust = mix(vec3(0.36, 0.27, 0.17), vec3(0.45, 0.35, 0.22), vnf(c.p, 0.8, c.fp));
    vec3 rutC = mix(vec3(0.21, 0.145, 0.085), vec3(0.34, 0.24, 0.15), vnf(c.p, 1.7, c.fp)) * (0.85 + 0.3 * vnf(c.p, 5.5, c.fp));     // mud: lighter than a shadow, mottled
    vec3 grassC = mix(vec3(0.15, 0.17, 0.045), vec3(0.31, 0.29, 0.08), vnf(c.p, 1.3, c.fp));       // dry olive-gold grass strip
    vec3 col = mix(dust, rutC, rut);
    float gcov = (1.0 - smoothstep(rs - 0.34, rs - 0.1, asp)) * (0.45 + 0.9 * vnf(vec2(a * 0.9, 7.0), 1.0, c.fp));
    gcov = clamp(gcov, 0.0, 1.0);
    col = mix(col, grassC, gcov);
    vec4 dg = detail(uDetGrass, c.p, 0.9, c.dpx, c.dpy);          // the grassy centre strip uses the blade texture, not the soil's
    m.alb = col * clamp(mix(d.z, dg.z, gcov), 0.3, 1.9);
    // height profile gradient across the road: h = -depth*rut + bermH*berm
    float dhda = (depth / (sig * sig)) * dr * rut + bermH * (-2.0 * bd / 0.12) * berm;     // dh / d|s|
    float dhds = dhda * sign(sp + 1e-6);
    vec2 nrm = vec2(-R.t.y, R.t.x);
    m.g = mix(d.xy, dg.xy, gcov) * 0.9 + nrm * dhds;
    float gd = dg.w;
    m.ao = 1.0 - 0.55 * rut * (0.6 + 0.4 * depth / 0.04);
    m.rough = mix(0.9, 0.55, rut);
    m.wetK = 1.05;
    m.ao *= mix(1.0, 0.65 + 0.5 * gd, gcov);
    // puddle sites: deeper stretches of the ruts
    float site = smoothstep(0.30, 0.72, vnf(vec2(a * 0.21 + (sp > 0.0 ? 5.0 : 0.0), R.id * 3.1 + 1.7), 1.0, c.fp));
    m.hollow = rut * (1.0 - gcov * 0.8) * (0.30 + 0.75 * site * (0.7 + 0.5 * lump));
  } else {
    // packed lane / main road: pale compacted gravel, faint wheel wear
    vec3 col = mix(vec3(0.34, 0.29, 0.21), vec3(0.44, 0.38, 0.28), vnf(c.p, 0.7, c.fp));
    float wear = exp(-pow((as - 0.8 * hw / 1.8 * 2.0) / 0.3, 2.0));
    col *= 1.0 - 0.18 * wear;
    m.alb = col * clamp(d.z, 0.3, 1.9);
    m.g = d.xy * 0.8; m.rough = 0.8; m.ao = 0.7 + 0.3 * d.w; m.wetK = 1.2;
    m.hollow = 0.18 + 0.5 * wear * smoothstep(0.4, 0.75, vnf(vec2(a * 0.13, R.id * 2.3), 1.0, c.fp));
  }
  return m;
}

// ---------------------------------------------------------------------------------------------------------
// water: ripples, rain rings, Fresnel sky reflection, sun glitter (pond + puddles)
// ---------------------------------------------------------------------------------------------------------
vec2 rippleGrad(vec2 p, float fp, float rainK) {
  vec2 g = vec2(0.0);
  float spd = clamp(uWind.z, 0.0, 14.0);
  float A = 0.0035 + 0.0012 * spd;
  float fade1 = 1.0 - smoothstep(0.05, 0.5, fp);
  if (fade1 > 0.01) {
    vec2 q = p * 2.3 - uWind.xy * (uTime * 0.45);
    float e = 0.04;
    float n0 = vnoise(q), nx = vnoise(q + vec2(e, 0.0)), ny = vnoise(q + vec2(0.0, e));
    g += vec2(nx - n0, ny - n0) / e * A * 2.3 * fade1;
    vec2 q2 = p * 6.1 + uWind.xy * (uTime * 0.7) + 11.0;
    float m0 = vnoise(q2), mx = vnoise(q2 + vec2(e, 0.0)), my = vnoise(q2 + vec2(0.0, e));
    g += vec2(mx - m0, my - m0) / e * A * 0.8 * 6.1 * fade1 * (1.0 - smoothstep(0.02, 0.2, fp));
  }
  // raindrop rings
  float fadeR = (1.0 - smoothstep(0.015, 0.09, fp)) * smoothstep(0.02, 0.2, rainK);
  if (fadeR > 0.01 && uQ > 0.6) {
    const float CS = 0.32;
    vec2 q = p / CS; vec2 i = floor(q);
    for (int y = -1; y <= 1; y++) {
      for (int x = -1; x <= 1; x++) {
        vec2 ci = i + vec2(float(x), float(y));
        vec3 h = hash33(vec3(ci, 7.1));
        if (h.z > rainK * 1.1) continue;
        float ph = fract(uTime * (0.8 + 0.7 * h.y) + h.x * 7.0);
        vec2 d = (q - (ci + 0.12 + 0.76 * h.xy)) * CS;
        float r = length(d);
        float Rr = ph * 0.11;
        float x_ = (r - Rr) / 0.014;
        float env = (1.0 - ph) * (1.0 - ph);
        float slope = env * 0.30 * cos(x_ * 2.2) * exp(-0.5 * x_ * x_);
        g += d / max(r, 1e-4) * slope * fadeR;
      }
    }
  }
  return g;
}
// body = colour of the water volume / bed seen through it, bodyK its brightness; returns radiance
vec3 waterShade(vec3 Nw, vec3 V, float shadow, vec3 body, float landK) {
  float NdV = saturate(dot(Nw, V));
  float F = min(0.02 + 0.98 * pow(1.0 - NdV, 5.0), 0.82);
  vec3 R = reflect(-V, Nw);
  R.y = max(R.y, 0.015);
  vec3 sky = min(skyApprox(R), vec3(4.0));                    // a small puddle mirroring the sun disc would otherwise blow out to a flat cream blob
  // the shore (houses, trees, hedges, the far crop) occludes the low part of the reflected sky
  float az = atan(R.z, R.x);
  float tanE = R.y / max(length(R.xz), 1e-3);
  float skyl = 0.04 + 0.17 * vnoise(vec2(az * 3.0, 1.7)) + 0.07 * vnoise(vec2(az * 11.0, 4.1));
  float land = 1.0 - smoothstep(skyl * 0.8, skyl * 1.1, tanE);
  vec3 landCol = mix(uAmbBottom, uAmbTop, 0.35) * uAmbIntensity * vec3(0.34, 0.30, 0.22) + uSunColor * shadow * vec3(0.020, 0.016, 0.010);
  sky = mix(sky, landCol, land * landK);
  vec3 L = uSunDir;
  vec3 amb = mix(uAmbBottom, uAmbTop, 0.75) * uAmbIntensity;
  vec3 bodyLit = body * (amb + uSunColor * shadow * saturate(L.y) * 0.35);
  vec3 col = bodyLit * (1.0 - F) + sky * F;
  // sun glitter on the ripples
  vec3 H = normalize(L + V);
  float NdH = saturate(dot(Nw, H));
  float D = pow(NdH, 500.0) * (500.0 + 8.0) / (8.0 * PI);
  col += uSunColor * shadow * saturate(dot(Nw, L)) * D * F * 0.18;
  // lightning glint
  float fl = uLightA.x;
  if (fl > 0.001) {
    vec3 Ld = normalize(uLightA.yzw);
    col += uLightColor * fl * pow(saturate(dot(R, Ld)), 80.0) * F * 3.0;
  }
  return col;
}

// ---------------------------------------------------------------------------------------------------------
// lighting
// ---------------------------------------------------------------------------------------------------------
vec3 lightGround(Mat m, vec3 N, vec3 V, float shadow, float wetK, float dist) {
  vec3 L = uSunDir;
  float NdL = dot(N, L);
  // canopy: the same bent normal as the 3D wheat's far shells, so painted crops continue the 3D look seamlessly
  float kc = mix(0.55, 0.05, sstep(80.0, 180.0, dist));
  vec3 Nb = normalize(mix(vec3(0.0, 1.0, 0.0), N, 0.9 * sstep(110.0, 200.0, dist)));      // the far crop follows the land (relief shading at distance); the near crop keeps the 3D canopy's up normal (seam)
  vec3 Nc = normalize(Nb + L * kc);
  float ndl = mix(NdL, dot(Nc, L), m.canopy);
  float nyA = mix(N.y, Nc.y, m.canopy);
  vec3 alb = m.alb * mix(1.0, 0.60, min(wetK, 1.2));
  vec3 sun = uSunColor * shadow * m.dirK;
  vec3 col = alb * sun * max(ndl, 0.0);
  if (m.trans > 0.0) {
    float back = pow(saturate(dot(-L, V) * 0.5 + 0.5), 3.0);
    col += alb * sun * m.trans * (back * 0.9 + max(-ndl, 0.0) * 0.45);
  }
  if (m.canopy > 0.0) {
    float fsc = pow(saturate(dot(-L, V)), 6.0);
    col += alb * sun * fsc * 0.16 * m.canopy;
  }
  col += alb * sun * m.kk;
  vec3 amb = mix(uAmbBottom, uAmbTop, nyA * 0.5 + 0.5) * uAmbIntensity;
  col += alb * amb * m.ao;
  col += alb * uSunColor * (0.03 * mix(0.35, 1.0, shadow)) * m.ao;      // warm bounce from the golden fields: keeps shaded dirt from going cold grey
  col += alb * uSunColor * vec3(1.0, 0.86, 0.62) * (0.05 * m.canopy * (1.0 - shadow));   // light scattered inside the crop: a shaded canopy stays gold, not grey-green
  // wet: glossy GGX sun lobe + Fresnel sky reflection
  vec3 dNx = dFdx(N), dNy = dFdy(N);                          // derivatives outside the (divergent) wet branch
  float nVar = min(0.5 * (dot(dNx, dNx) + dot(dNy, dNy)), 0.25);
  float wetSpec = min(wetK, 1.0);
  if (wetSpec > 0.02) {
    float rough = clamp(mix(m.rough, 0.34 + 0.2 * m.rough, wetSpec), 0.05, 1.0);
    vec3 H = normalize(L + V);
    float NdH = saturate(dot(N, H)), NdV = saturate(dot(N, V));
    float a2 = rough * rough; a2 *= a2;
    a2 = clamp(a2 + nVar, 1e-4, 1.0);     // specular anti-aliasing: the bumpy detail normals would sparkle, so widen the lobe by the screen-space normal variance
    float dd = NdH * NdH * (a2 - 1.0) + 1.0;
    float D = a2 / (PI * dd * dd);
    float F = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
    float vis = 0.25 / max(0.15 + 0.85 * NdV, 0.05);
    col += sun * saturate(NdL) * D * vis * F * wetSpec * 2.0;
    vec3 R = reflect(-V, normalize(mix(N, vec3(0.0, 1.0, 0.0), 0.55 * wetSpec)));   // a water film smooths the micro relief
    float horiz = smoothstep(-0.05, 0.1, R.y);
    col += skyApprox(R) * F * wetSpec * m.ao * horiz * 0.8;
    float fl = uLightA.x;
    if (fl > 0.001) col += uLightColor * fl * pow(saturate(dot(R, normalize(uLightA.yzw))), 20.0) * F * wetSpec * 0.6;
  }
  // lightning: wrap-lit by the flash direction
  float fl2 = uLightA.x;
  if (fl2 > 0.001) {
    vec3 Ld = normalize(uLightA.yzw);
    float w = saturate(dot(N, Ld) * 0.5 + 0.5);
    col += alb * uLightColor * fl2 * (0.25 + 0.75 * w * w) * m.ao;
  }
  return col;
}

// sun shadow cascades with a soft border: beyond the cascade-1 rectangle there is no shadow information (lit), which from the air showed as long
// tree / hedge shadows ending in a dead-straight cut. Fade each cascade's shadow toward 'lit' near its rectangle (and depth range) edge.
float sunShadowSoft(vec3 wp) {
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
  return sh;
}

// cloud shadow map with a soft border: the map is a camera-following rectangle that is lit (1.0) outside; a hard edge would show as a straight cut across the fields from high up
float cloudShadowSoft(vec3 wp) {
  vec2 uv = (wp.xz - uCloudShadowRect.xy) / uCloudShadowRect.zw;
  vec2 e = min(uv, 1.0 - uv);
  float w = smoothstep(0.0, 0.08, min(e.x, e.y));
  return mix(1.0, texture2D(uCloudShadow, clamp(uv, 0.002, 0.998)).r, w);
}

Sw swNone() { Sw s; s.amt = 0.0; s.dir = vec2(1.0, 0.0); s.ao = 0.0; s.E = 1.0; s.W = 1.0; s.along = 0.0; s.age = 0.0; return s; }

void main() {
  vec2 p = vWorld.xz;
  vec3 Ng = normalize(vNg);
  vec3 V = normalize(uCamPos - vWorld);
  Ctx c;
  c.p = p; c.dpx = dFdx(p); c.dpy = dFdy(p);
  c.fp = max(length(c.dpx), length(c.dpy));
  c.dist = vDist;
  c.distFade = smoothstep(uWheatFade.x, uWheatFade.y, vDist);
  c.V = V;
  c.sw = swNone();
  if (uTime > 92.0) c.sw = swathAt(p);

  GfGround G = gf_ground(p);
  // soften the village boundary
  if (G.hero < 0.5 && G.edge > 98.0) G.village = smoothstep(-4.0, 4.0, G.villageSd);
  G.village *= 1.0 - G.water;
  G.grass = clamp(1.0 - (G.wheat + G.green + G.stubble + G.plowed + G.forest + G.village + G.water), 0.0, 1.0);
  c.edge = G.edge;
  float rnd = G.hero > 0.5 ? 0.37 : gf_rand(G.id, 1u);          // per-field random number (visual variety)

  // base land cover
  Mat M = newMat();
  float wsum = 0.0;
  Mat acc; acc.alb = vec3(0.0); acc.rough = 0.0; acc.g = vec2(0.0); acc.ao = 0.0; acc.canopy = 0.0; acc.wetK = 0.0; acc.dirK = 0.0; acc.trans = 0.0; acc.kk = 0.0; acc.hollow = 0.0;
  #define ACCUM(W, MAT) { float w_ = (W); if (w_ > 0.004) { Mat t_ = (MAT); acc.alb += t_.alb * w_; acc.rough += t_.rough * w_; acc.g += t_.g * w_; acc.ao += t_.ao * w_; acc.canopy += t_.canopy * w_; acc.wetK += t_.wetK * w_; acc.dirK += t_.dirK * w_; acc.trans += t_.trans * w_; acc.kk += t_.kk * w_; acc.hollow += t_.hollow * w_; wsum += w_; } }
  ACCUM(G.wheat, matWheat(c, G.hash, rnd));
  ACCUM(G.green, matGreen(c, G.hash, rnd));
  ACCUM(G.stubble, matStubble(c, G.hash, rnd));
  ACCUM(G.plowed, matPlowed(c, G.hash, rnd));
  ACCUM(G.grass, matMeadow(c, G.hash, rnd));
  ACCUM(G.forest, matForest(c));
  ACCUM(G.village, matYard(c));
  ACCUM(G.water, matSoilBase(c, vec3(0.05, 0.05, 0.04), 2.0));
  float inv = 1.0 / max(wsum, 1e-3);
  M.alb = acc.alb * inv; M.rough = acc.rough * inv; M.g = acc.g * inv; M.ao = acc.ao * inv; M.canopy = acc.canopy * inv; M.wetK = acc.wetK * inv; M.dirK = acc.dirK * inv; M.trans = acc.trans * inv; M.kk = acc.kk * inv; M.hollow = acc.hollow * inv;

  // the pond's reed + mud fringe
  float pdist = length(p - GF_POND.xy);
  float pondRim = 0.0, mud = 0.0;
  if (pdist < GF_POND.z + 7.0) {
    float rn = vnoise(p * 0.35) + 0.5 * vnoise(p * 1.3);
    pondRim = (1.0 - smoothstep(GF_POND.z + 0.2, GF_POND.z + 2.6 + 1.6 * rn, pdist)) * (1.0 - G.water);
    mud = (1.0 - smoothstep(GF_POND.z - 0.6, GF_POND.z + 0.9 + 0.7 * rn, pdist)) * (1.0 - G.water);
    if (pondRim > 0.004) M = mixM(M, matReeds(c), pondRim * 0.9);
    M.alb *= 1.0 - 0.5 * mud;
  }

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
  if (c.sw.amt > 0.02) G.hedge *= 1.0 - 0.85 * c.sw.amt * smoothstep(0.30, 0.62, vnf(p, 0.055, c.fp));      // the storm tore gaps in the hedge lines
  if (G.hedge > 0.004) M = mixM(M, matHedge(c), G.hedge);

  // storm scour: bare, churned soil strips + debris specks along the damage edge of the swath
  if (c.sw.amt > 0.02 && c.fp < 12.0) {
    float aoE = c.sw.ao / max(c.sw.E, 1.0);
    float band = smoothstep(1.0, 1.35, aoE) * (1.0 - smoothstep(1.9, 3.2, aoE));
    float sn = vnf(vec2(c.sw.ao * 0.13, c.sw.along * 0.014), 1.0, c.fp * 0.5) * 0.7 + vnf(vec2(c.sw.ao * 0.9, c.sw.along * 0.05), 1.0, c.fp) * 0.3;
    float scour = smoothstep(0.58, 0.8, sn) * (0.25 + 0.75 * band) * c.sw.amt * (1.0 - G.water) * (1.0 - G.village) * (1.0 - G.forest);
    if (scour > 0.01) {
      Mat sm = matSoilBase(c, vec3(0.115, 0.078, 0.048), 2.0);
      sm.dirK = 1.0; sm.ao = 0.8; sm.wetK = 1.3; sm.hollow = 0.3;
      M = mixM(M, sm, scour * 0.9);
    }
    if (uQ > 0.6 && c.fp < 0.35) {
      // debris specks: straw bits, torn leaves, clods
      float dens = c.sw.amt * (0.05 + 0.20 * band);
      vec2 q = p / 0.37; vec2 qi = floor(q); vec2 qf = q - qi;
      float hs = hash12(qi + 91.0);
      if (hs < dens) {
        vec2 o = 0.2 + 0.6 * hash22(qi + 17.0);
        float r = 0.06 + 0.10 * fract(hs * 53.0 / max(dens, 1e-3));
        float cv = (1.0 - smoothstep(r * 0.55, r, length((qf - o) * vec2(1.0, 1.7)))) * (1.0 - smoothstep(0.08, 0.35, c.fp));
        vec3 dc = fract(hs * 37.0 / max(dens, 1e-3)) < 0.55 ? vec3(0.50, 0.40, 0.20) : vec3(0.05, 0.07, 0.025);
        M.alb = mix(M.alb, dc, cv * 0.9);
      }
    }
  }

  float wet = uStormMisc.z;
  float rainK = uStormMisc.y;
  vec3 N = normalize(Ng + vec3(-M.g.x, 0.0, -M.g.y) * (1.0 - 0.4 * saturate(wet * M.wetK)));   // rain fills the micro relief
  float shadow = sunShadowSoft(vWorld + Ng * 0.05) * mix(cloudShadowSoft(vWorld), 0.78 + 0.22 * cloudShadowSoft(vWorld), uStormMisc.x);     // calm eye: golden light falls evenly, no dark cloud-shadow blotches

  // puddles collect in the hollows once it has rained for a while
  float puddle = 0.0, rimW = 0.0;
  if (wet > 0.26) {
    float fill = saturate((wet - 0.26) * 1.35);
    float th = 1.0 - 0.52 * fill;
    float hh = M.hollow + 0.10 * (vnf(p, 2.3, c.fp) - 0.5) + 0.07 * (vnf(p, 7.0, c.fp) - 0.5);
    puddle = smoothstep(th, th + 0.07, hh);
    rimW = smoothstep(th - 0.25, th, hh) * (1.0 - puddle);
  }
  float wetK = wet * M.wetK + rimW * 1.3 * smoothstep(0.26, 0.5, wet) + mud * 1.4;
  vec3 col = lightGround(M, N, V, shadow, wetK, vDist);

  if (puddle > 0.01) {
    vec2 gr = rippleGrad(p, c.fp, rainK);
    vec3 Nw = normalize(vec3(-gr.x, 1.0, -gr.y));
    vec3 body = mix(M.alb * 0.26, vec3(0.032, 0.027, 0.016), 0.50);      // muddy water: dark brown body (the sky reflection does the rest), neither black glass nor cream paint
    col = mix(col, waterShade(Nw, V, shadow, body, 0.35), puddle);
  }

  // the pond
  if (G.water > 0.004) {
    float wm = smoothstep(0.36, 0.64, G.water + (vnoise(p * 1.1) - 0.5) * 0.30 + (vnoise(p * 0.31 + 5.0) - 0.5) * 0.35);
    if (wm > 0.003) {
      vec2 gr = rippleGrad(p, c.fp, rainK);
      vec3 Nw = normalize(vec3(-gr.x, 1.0, -gr.y));
      float dep = smoothstep(0.0, 5.0, (GF_POND.z - pdist) + (vnoise(p * 0.5) - 0.5) * 2.0);
      vec3 body = mix(vec3(0.070, 0.062, 0.032), vec3(0.010, 0.020, 0.019), dep);
      col = mix(col, waterShade(Nw, V, shadow, body, 0.9), wm);
    }
  }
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
      mesh.renderOrder = 100 + i;     // drawn LAST among the opaques: early-z then skips the (expensive) ground shading under wheat, trees, houses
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
