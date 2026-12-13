// Ground map (v2): a deterministic description of what covers the land (crops, meadows, forest, village
// yards, roads, hedges, the pond). ONE analytic generator, written twice with bit-compatible integer hashing:
//   - JS  evalGround(x,z)            -> CPU placement queries (trees on forest, wheat on wheat, ...) and the bake
//   - GLSL gf_ground(vec2)           -> pixel-exact, resolution-free evaluation used by the terrain shader
// and baked into two LOD sets of textures that every other shader can sample cheaply with groundAt():
//   fine +-256 m @0.5 m/texel, coarse +-4096 m @8 m/texel.
//
// Channel layout (all RGBA8, linear filtered, clamp)  [UNCHANGED CONTRACT]:
//   texA: R wheat   G green crop   B stubble   A plowed soil
//   texB: R road core (packed dirt)  G crop clearance (verge: no crops/trees)  B hedge/field boundary  A per-field hash
//   texC: R forest  G village yard   B water   A (v2: signed distance to the nearest road edge, 0.5 = on the edge, +-24 m range)
// grass/meadow = 1 - (wheat+green+stubble+plowed+forest+village+water) (clamped).
//
// v2 additions (documented, all backwards compatible):
//   * roads follow Catmull-Rom smoothed polylines with organic width / edge noise (road, clear are noisy and crisp)
//   * field borders get a second, finer domain warp (hedge lines are no longer straight Voronoi edges)
//   * GroundInfo (GLSL groundAt) gains `roadSd` (signed distance, m, to the road edge) and `edge` is NOT exposed (see gf_ground)
//   * GLSL_GROUND_FIELD: heavy analytic evaluation (gf_cell, gf_ground, gf_road) for the terrain shader only
//   * ground.sample(x,z,out) also fills out.edge (distance to the field border, m), out.rd (distance to the nearest road edge)
import * as THREE from 'three';
import { ROADS, VILLAGE } from './layout.js';

export const GROUND_FINE = { size: 1024, extent: 256 };    // covers [-extent, +extent]
export const GROUND_COARSE = { size: 1024, extent: 4096 };

export const FIELD = { size: 235, rot: 0.30 };
const FIELD_SIZE = FIELD.size;
const CR = Math.cos(FIELD.rot), SR = Math.sin(FIELD.rot);

// ----------------------------------------------------------------------------------------------------
// bit-exact integer hashing (identical results in JS and GLSL ES 3.00 uint arithmetic)
// ----------------------------------------------------------------------------------------------------
function lb32(x) {
  x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16;
  return x >>> 0;
}
function h2(ix, iy, salt) {
  return lb32((Math.imul(ix, 0x27d4eb2d) ^ lb32((iy + Math.imul(salt, 0x9e3779b1)) | 0)) | 0);
}
const f24 = (h) => (h >>> 8) / 16777216;
/** value noise in [0,1] on an integer lattice (smoothstep fade), same maths as GLSL gf_vn */
function vnoise(x, y, salt) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = f24(h2(xi, yi, salt)), b = f24(h2(xi + 1, yi, salt)), c = f24(h2(xi, yi + 1, salt)), d = f24(h2(xi + 1, yi + 1, salt));
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}
const sstep = (a, b, x) => { const t = x < a ? 0 : x > b ? 1 : (x - a) / (b - a); return t * t * (3 - 2 * t); };
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);

// ----------------------------------------------------------------------------------------------------
// fields (jittered-grid Voronoi in a warped, rotated frame)
// ----------------------------------------------------------------------------------------------------
const FC = { hash: 0, edge: 0, ci: 0, cj: 0 };
function fieldCell(x, z, o) {
  let u = (x * CR - z * SR) / FIELD_SIZE, v = (x * SR + z * CR) / FIELD_SIZE;
  u += 0.38 * (vnoise(x * 0.0042, z * 0.0042, 1) - 0.5) + 0.035 * (vnoise(x * 0.018 + 4.3, z * 0.018 - 1.7, 5) - 0.5);
  v += 0.38 * (vnoise(x * 0.0042 + 9.1, z * 0.0042 + 3.3, 2) - 0.5) + 0.035 * (vnoise(x * 0.018 - 6.2, z * 0.018 + 2.9, 6) - 0.5);
  const iu = Math.floor(u), iv = Math.floor(v);
  let f1 = 9, f2 = 9, bi = 0, bj = 0;
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    const ni = iu + di, nj = iv + dj;
    const px = ni + 0.15 + 0.7 * f24(h2(ni, nj, 11)), pz = nj + 0.15 + 0.7 * f24(h2(ni, nj, 12));
    const dx = px - u, dz = pz - v;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d < f1) { f2 = f1; f1 = d; bi = ni; bj = nj; } else if (d < f2) f2 = d;
  }
  o.hash = f24(h2(bi, bj, 13)); o.edge = (f2 - f1) * FIELD_SIZE * 0.5; o.ci = bi; o.cj = bj;
  return o;
}

function heroRadius(theta) { return 205 + 38 * Math.sin(3 * theta + 1.1) + 22 * Math.sin(5 * theta + 2.3); }

// ----------------------------------------------------------------------------------------------------
// roads: Catmull-Rom smoothed polylines
// ----------------------------------------------------------------------------------------------------
const ROAD_SUB = 4;
function smoothPolyline(pts, sub) {
  const n = pts.length, out = [];
  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(i - 1, 0)], p1 = pts[i], p2 = pts[i + 1], p3 = pts[Math.min(i + 2, n - 1)];
    for (let k = 0; k < sub; k++) {
      const t = k / sub, t2 = t * t, t3 = t2 * t;
      out.push([
        0.5 * (2 * p1[0] + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
        0.5 * (2 * p1[1] + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
      ]);
    }
  }
  out.push([pts[n - 1][0], pts[n - 1][1]]);
  return out;
}
export const ROAD_SEG = [];      // [ax, az, bx, bz, arcStart, len, roadIndex]
export const ROAD_META = ROADS.map((rd, i) => {
  const P = smoothPolyline(rd.pts, ROAD_SUB);
  const first = ROAD_SEG.length;
  let arc = 0, minx = 1e9, minz = 1e9, maxx = -1e9, maxz = -1e9;
  for (let k = 0; k < P.length - 1; k++) {
    const len = Math.hypot(P[k + 1][0] - P[k][0], P[k + 1][1] - P[k][1]);
    ROAD_SEG.push([P[k][0], P[k][1], P[k + 1][0], P[k + 1][1], arc, len, i]);
    arc += len;
  }
  for (const q of P) { minx = Math.min(minx, q[0]); maxx = Math.max(maxx, q[0]); minz = Math.min(minz, q[1]); maxz = Math.max(maxz, q[1]); }
  const hw = rd.width * 0.5, m = hw + 7;
  return { first, last: ROAD_SEG.length, hw, kind: rd.kind === 'packed' ? 1 : 0, length: arc, name: rd.name, bb: [minx - m, minz - m, maxx + m, maxz + m] };
});

/** Nearest road (by distance to the road EDGE). o = {d (to centreline), sd (to edge, signed, + outside), a (arc length), id, hw, kind, s (signed lateral), tx, tz} */
export function roadHit(x, z, o = {}) {
  let best = 1e9, bi = -1, bt = 0, bd = 0, bsx = 0, bsz = 0;
  for (let r = 0; r < ROAD_META.length; r++) {
    const m = ROAD_META[r], bb = m.bb;
    if (x < bb[0] || z < bb[1] || x > bb[2] || z > bb[3]) continue;
    let rd2 = 1e18, ri = 0, rt = 0;
    for (let i = m.first; i < m.last; i++) {
      const S = ROAD_SEG[i];
      const abx = S[2] - S[0], abz = S[3] - S[1];
      let t = ((x - S[0]) * abx + (z - S[1]) * abz) / (S[5] * S[5]);
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = S[0] + abx * t - x, pz = S[1] + abz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < rd2) { rd2 = d2; ri = i; rt = t; }
    }
    const d = Math.sqrt(rd2), sd = d - m.hw;
    if (sd < best) { best = sd; bi = ri; bt = rt; bd = d; }
  }
  o.id = -1; o.d = bd; o.sd = best; o.a = 0; o.hw = 0; o.kind = 0; o.s = 0; o.tx = 0; o.tz = 1;
  if (bi >= 0) {
    const S = ROAD_SEG[bi], m = ROAD_META[S[6]];
    o.id = S[6]; o.a = S[4] + S[5] * bt; o.hw = m.hw; o.kind = m.kind;
    o.tx = (S[2] - S[0]) / S[5]; o.tz = (S[3] - S[1]) / S[5];
    const cx = S[0] + (S[2] - S[0]) * bt, cz = S[1] + (S[3] - S[1]) * bt;
    o.s = (x - cx) * (-o.tz) + (z - cz) * o.tx;
  }
  return o;
}

// ----------------------------------------------------------------------------------------------------
// the analytic ground description
// ----------------------------------------------------------------------------------------------------
const RH = {};
/** Analytic ground description at (x,z). Fills/returns `out` (cheap enough for placement). */
export function evalGround(x, z, out = {}) {
  let wheat = 0, green = 0, stubble = 0, plowed = 0, forest = 0, village = 0, water = 0, hedge = 0;
  const r = Math.hypot(x, z);
  const rh = heroRadius(Math.atan2(z, x));
  let hash, edge;

  const vd = Math.hypot(x - VILLAGE.center.x, z - VILLAGE.center.z);
  const vNoise = 0.5 * vnoise(x * 0.02, z * 0.02, 3) + 0.5 * vnoise(x * 0.07 + 3, z * 0.07, 4);
  const villageR = 128 + 55 * vNoise;

  if (r < rh) {
    wheat = 1; hash = 0.42; edge = rh - r;                       // hero field: its outline acts as the field boundary
  } else {
    fieldCell(x, z, FC);
    hash = FC.hash; edge = FC.edge;
    if (vd < villageR) { village = 1; edge = 99; }
    else if (vd < villageR + 120) { edge = 99; }                  // gardens, orchard, meadow around the village
    else {
      const h = hash;
      if (h < 0.50) wheat = 1; else if (h < 0.62) green = 1; else if (h < 0.74) stubble = 1; else if (h < 0.82) plowed = 1; else if (h < 0.93) { /* meadow */ } else forest = 1;
    }
  }
  // pond
  const pd = Math.hypot(x - VILLAGE.pond.x, z - VILLAGE.pond.z);
  water = 1 - sstep(VILLAGE.pond.r - 1.5, VILLAGE.pond.r + 1.0, pd);
  if (water > 0) { village *= 1 - water; wheat *= 1 - water; }

  // roads (smoothed polylines, organic width + edge noise)
  let road = 0, clear = 0, rdEdge = 99;
  roadHit(x, z, RH);
  if (RH.id >= 0 && RH.sd < 8) {
    const wn = vnoise(RH.a * 0.045, RH.id * 7.3 + 0.5, 21) * 2 - 1;           // width varies along the road
    const en = (vnoise(x * 1.7, z * 1.7, 22) - 0.5) * 0.35;                    // ragged edge
    const e = RH.d - RH.hw * (1 + 0.10 * wn) + en;                              // signed distance to the (noisy) edge
    road = 1 - sstep(-0.25, 0.45, e);
    clear = 1 - sstep(0.9, 2.8, e + en);
    rdEdge = e;
  } else if (RH.id >= 0) rdEdge = RH.sd;
  // hedge lines on field boundaries (not near roads/gates, not around forest/village)
  if (!forest && !village) hedge = 1 - sstep(0.9, 2.6, edge);
  hedge *= 1 - clear;
  if (vd < villageR + 120) hedge *= 0.3;

  out.wheat = wheat; out.green = green; out.stubble = stubble; out.plowed = plowed;
  out.forest = forest; out.village = village; out.water = water;
  out.road = road; out.clear = clear; out.hedge = hedge; out.hash = hash;
  out.edge = edge; out.rd = rdEdge;
  out.grass = Math.min(1, Math.max(0, 1 - (wheat + green + stubble + plowed + forest + village + water)));
  return out;
}

// ----------------------------------------------------------------------------------------------------
// bake
// ----------------------------------------------------------------------------------------------------
function bake(def) {
  const { size, extent } = def;
  const A = new Uint8Array(size * size * 4), B = new Uint8Array(size * size * 4), C = new Uint8Array(size * size * 4);
  const g = {};
  const cellSize = (extent * 2) / size;
  for (let j = 0; j < size; j++) {
    const z = -extent + (j + 0.5) * cellSize;
    for (let i = 0; i < size; i++) {
      const x = -extent + (i + 0.5) * cellSize;
      evalGround(x, z, g);
      const o = (j * size + i) * 4;
      A[o] = g.wheat * 255 + 0.5; A[o + 1] = g.green * 255 + 0.5; A[o + 2] = g.stubble * 255 + 0.5; A[o + 3] = g.plowed * 255 + 0.5;
      B[o] = g.road * 255 + 0.5; B[o + 1] = g.clear * 255 + 0.5; B[o + 2] = g.hedge * 255 + 0.5; B[o + 3] = g.hash * 255 + 0.5;
      C[o] = g.forest * 255 + 0.5; C[o + 1] = g.village * 255 + 0.5; C[o + 2] = g.water * 255 + 0.5;
      C[o + 3] = Math.min(255, Math.max(0, (0.5 + g.rd / 48) * 255 + 0.5));
    }
  }
  const mk = (data) => {
    const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.generateMipmaps = false; t.needsUpdate = true;
    t.colorSpace = THREE.NoColorSpace;
    return t;
  };
  return { A: mk(A), B: mk(B), C: mk(C) };
}

/** Build both LOD sets and the shared uniform entries. Call once at init. */
export function createGround() {
  const fine = bake(GROUND_FINE), coarse = bake(GROUND_COARSE);
  const uniforms = {
    uGroundA: { value: fine.A }, uGroundB: { value: fine.B }, uGroundC: { value: fine.C },
    uGroundA2: { value: coarse.A }, uGroundB2: { value: coarse.B }, uGroundC2: { value: coarse.C },
  };
  return { fine, coarse, uniforms, sample: evalGround, roadHit, ROAD_META };
}

// ----------------------------------------------------------------------------------------------------
// GLSL: cheap baked sampling (the API other modules use)
// ----------------------------------------------------------------------------------------------------
export const GLSL_GROUND = /* glsl */ `
uniform sampler2D uGroundA, uGroundB, uGroundC;      // fine   (+-${GROUND_FINE.extent} m)
uniform sampler2D uGroundA2, uGroundB2, uGroundC2;   // coarse (+-${GROUND_COARSE.extent} m)
struct GroundInfo {
  float wheat, green, stubble, plowed, grass, forest, village, water; // land cover weights (sum ~1)
  float road, clear, hedge, hash;
  float roadSd;                                                       // signed distance (m) to the road edge, + outside (clamped +-24)
};
GroundInfo groundAt(vec2 p) {
  vec4 a2 = texture2D(uGroundA2, p / ${(GROUND_COARSE.extent * 2).toFixed(1)} + 0.5);
  vec4 b2 = texture2D(uGroundB2, p / ${(GROUND_COARSE.extent * 2).toFixed(1)} + 0.5);
  vec4 c2 = texture2D(uGroundC2, p / ${(GROUND_COARSE.extent * 2).toFixed(1)} + 0.5);
  vec2 fuv = p / ${(GROUND_FINE.extent * 2).toFixed(1)} + 0.5;
  float fw = 1.0 - smoothstep(0.80, 0.97, max(abs(fuv.x - 0.5), abs(fuv.y - 0.5)) * 2.0);
  vec4 a = a2, b = b2, c = c2;
  if (fw > 0.0) {
    vec4 a1 = texture2D(uGroundA, fuv), b1 = texture2D(uGroundB, fuv), c1 = texture2D(uGroundC, fuv);
    a = mix(a2, a1, fw); b = mix(b2, b1, fw); c = mix(c2, c1, fw);
  }
  GroundInfo g;
  g.wheat = a.r; g.green = a.g; g.stubble = a.b; g.plowed = a.a;
  g.road = b.r; g.clear = b.g; g.hedge = b.b; g.hash = b.a;
  g.forest = c.r; g.village = c.g; g.water = c.b;
  g.roadSd = (c.a - 0.5) * 48.0;
  g.grass = clamp(1.0 - (g.wheat + g.green + g.stubble + g.plowed + g.forest + g.village + g.water), 0.0, 1.0);
  return g;
}
`;

// ----------------------------------------------------------------------------------------------------
// GLSL: analytic evaluation (terrain shader). Bit-compatible with evalGround above.
// ----------------------------------------------------------------------------------------------------
const F = (v) => { const s = Number(v).toFixed(6); return s; };
function roadConsts() {
  const segs = ROAD_SEG.map((s) => `vec4(${F(s[0])},${F(s[1])},${F(s[2])},${F(s[3])})`).join(',');
  const info = ROAD_SEG.map((s) => `vec4(${F(s[4])},${F(s[5])},${s[6]}.0,0.0)`).join(',');
  const n = ROAD_SEG.length;
  let loops = '';
  ROAD_META.forEach((m, r) => {
    loops += `
  if (p.x > ${F(m.bb[0])} && p.y > ${F(m.bb[1])} && p.x < ${F(m.bb[2])} && p.y < ${F(m.bb[3])}) {
    float rd2 = 1e18; int ri = 0; float rt = 0.0;
    for (int i = ${m.first}; i < ${m.last}; i++) {
      vec4 S = GF_RSEG[i];
      vec2 ab = S.zw - S.xy;
      float len2 = GF_RINF[i].y * GF_RINF[i].y;
      float t = clamp(dot(p - S.xy, ab) / len2, 0.0, 1.0);
      vec2 q = S.xy + ab * t - p;
      float d2 = dot(q, q);
      if (d2 < rd2) { rd2 = d2; ri = i; rt = t; }
    }
    float d = sqrt(rd2), sd = d - ${F(m.hw)};
    if (sd < best) { best = sd; bi = ri; bt = rt; bd = d; bhw = ${F(m.hw)}; bkind = ${F(m.kind)}; }
  }`;
  });
  return `
const vec4 GF_RSEG[${n}] = vec4[${n}](${segs});
const vec4 GF_RINF[${n}] = vec4[${n}](${info});   // arcStart, len, roadIndex
struct GfRoad { float d; float sd; float s; float a; float hw; float kind; float id; vec2 t; };
GfRoad gf_road(vec2 p) {
  float best = 1e9; int bi = -1; float bt = 0.0, bd = 0.0, bhw = 0.0, bkind = 0.0;
  ${loops}
  GfRoad h;
  h.d = bd; h.sd = best; h.a = 0.0; h.hw = bhw; h.kind = bkind; h.id = -1.0; h.s = 0.0; h.t = vec2(0.0, 1.0);
  if (bi >= 0) {
    vec4 S = GF_RSEG[bi]; vec4 I = GF_RINF[bi];
    h.id = I.z; h.a = I.x + I.y * bt;
    h.t = (S.zw - S.xy) / I.y;
    vec2 c = S.xy + (S.zw - S.xy) * bt;
    h.s = dot(p - c, vec2(-h.t.y, h.t.x));
  }
  return h;
}`;
}

export const GLSL_GROUND_FIELD = /* glsl */ `
// ===== analytic ground (gf_*) =====
const vec2 GF_ROT = vec2(${CR.toFixed(9)}, ${SR.toFixed(9)});
const float GF_FS = ${FIELD_SIZE.toFixed(1)};
const vec2 GF_VILLAGE = vec2(${VILLAGE.center.x.toFixed(1)}, ${VILLAGE.center.z.toFixed(1)});
const vec3 GF_POND = vec3(${VILLAGE.pond.x.toFixed(1)}, ${VILLAGE.pond.z.toFixed(1)}, ${VILLAGE.pond.r.toFixed(1)});
uint gf_lb32(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
uint gf_h2(ivec2 i, uint salt) { return gf_lb32((uint(i.x) * 0x27d4eb2du) ^ gf_lb32(uint(i.y) + salt * 0x9e3779b1u)); }
float gf_f(uint h) { return float(h >> 8u) * (1.0 / 16777216.0); }
float gf_vn(vec2 p, uint salt) {
  vec2 ip = floor(p); vec2 f = p - ip; ivec2 i = ivec2(ip);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = gf_f(gf_h2(i, salt)), b = gf_f(gf_h2(i + ivec2(1, 0), salt));
  float c = gf_f(gf_h2(i + ivec2(0, 1), salt)), d = gf_f(gf_h2(i + ivec2(1, 1), salt));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
float gf_rand(ivec2 id, uint k) { return gf_f(gf_h2(id, 100u + k)); }   // extra per-field random numbers (visual only)

struct GfCell { float hash; float edge; ivec2 id; };
GfCell gf_cell(vec2 p) {
  vec2 q = vec2(p.x * GF_ROT.x - p.y * GF_ROT.y, p.x * GF_ROT.y + p.y * GF_ROT.x) / GF_FS;
  q.x += 0.38 * (gf_vn(p * 0.0042, 1u) - 0.5) + 0.035 * (gf_vn(p * 0.018 + vec2(4.3, -1.7), 5u) - 0.5);
  q.y += 0.38 * (gf_vn(p * 0.0042 + vec2(9.1, 3.3), 2u) - 0.5) + 0.035 * (gf_vn(p * 0.018 + vec2(-6.2, 2.9), 6u) - 0.5);
  ivec2 iq = ivec2(floor(q));
  float f1 = 9.0, f2 = 9.0; ivec2 bid = ivec2(0);
  for (int dj = -1; dj <= 1; dj++) {
    for (int di = -1; di <= 1; di++) {
      ivec2 n = iq + ivec2(di, dj);
      vec2 site = vec2(n) + 0.15 + 0.7 * vec2(gf_f(gf_h2(n, 11u)), gf_f(gf_h2(n, 12u)));
      float d = length(site - q);
      if (d < f1) { f2 = f1; f1 = d; bid = n; } else if (d < f2) { f2 = d; }
    }
  }
  GfCell c; c.hash = gf_f(gf_h2(bid, 13u)); c.edge = (f2 - f1) * GF_FS * 0.5; c.id = bid;
  return c;
}
float gf_heroR(float th) { return 205.0 + 38.0 * sin(3.0 * th + 1.1) + 22.0 * sin(5.0 * th + 2.3); }

${roadConsts()}

// signed distances (+ inside) of the hard land-cover boundaries, for anti-aliasing in the terrain shader
struct GfGround {
  float wheat, green, stubble, plowed, forest, village, water, grass;
  float hedge, hash, edge;     // hedge = baked-compatible hedge weight, edge = distance to the field border (m)
  float heroSd;                // + inside the hero wheat field (m)
  float villageSd;             // + inside the village yard (m)
  ivec2 id;                    // field cell id (hero field: ivec2(0,0) is NOT used; see hero)
  float hero;                  // 1 inside the hero field
};
GfGround gf_ground(vec2 p) {
  GfGround g;
  g.wheat = 0.0; g.green = 0.0; g.stubble = 0.0; g.plowed = 0.0; g.forest = 0.0; g.village = 0.0; g.hedge = 0.0;
  float r = length(p);
  float rh = gf_heroR(atan(p.y, p.x));
  g.heroSd = rh - r;
  g.hero = step(0.0, g.heroSd);
  vec2 vv = p - GF_VILLAGE;
  float vd = length(vv);
  float vNoise = 0.5 * gf_vn(p * 0.02, 3u) + 0.5 * gf_vn(p * 0.07 + vec2(3.0, 0.0), 4u);
  float villageR = 128.0 + 55.0 * vNoise;
  g.villageSd = villageR - vd;
  g.id = ivec2(0); g.hash = 0.42; g.edge = rh - r;
  if (r < rh) {
    g.wheat = 1.0;
  } else {
    GfCell c = gf_cell(p);
    g.hash = c.hash; g.edge = c.edge; g.id = c.id;
    if (vd < villageR) { g.village = 1.0; g.edge = 99.0; }
    else if (vd < villageR + 120.0) { g.edge = 99.0; }
    else {
      float h = c.hash;
      if (h < 0.50) g.wheat = 1.0; else if (h < 0.62) g.green = 1.0; else if (h < 0.74) g.stubble = 1.0; else if (h < 0.82) g.plowed = 1.0; else if (h >= 0.93) g.forest = 1.0;
    }
  }
  float pd = length(p - GF_POND.xy);
  g.water = 1.0 - smoothstep(GF_POND.z - 1.5, GF_POND.z + 1.0, pd);
  g.village *= 1.0 - g.water; g.wheat *= 1.0 - g.water;
  if (g.forest < 0.5 && g.village < 0.5) g.hedge = 1.0 - smoothstep(0.9, 2.6, g.edge);
  if (vd < villageR + 120.0) g.hedge *= 0.3;
  g.grass = clamp(1.0 - (g.wheat + g.green + g.stubble + g.plowed + g.forest + g.village + g.water), 0.0, 1.0);
  return g;
}
// road mask / verge (organic edges, identical formula to evalGround). h = result of gf_road(p)
void gf_roadMasks(vec2 p, GfRoad h, out float road, out float clear, out float e) {
  road = 0.0; clear = 0.0; e = 99.0;
  if (h.id >= 0.0 && h.sd < 8.0) {
    float wn = gf_vn(vec2(h.a * 0.045, h.id * 7.3 + 0.5), 21u) * 2.0 - 1.0;
    float en = (gf_vn(p * 1.7, 22u) - 0.5) * 0.35;
    e = h.d - h.hw * (1.0 + 0.10 * wn) + en;
    road = 1.0 - smoothstep(-0.25, 0.45, e);
    clear = 1.0 - smoothstep(0.9, 2.8, e + en);
  } else if (h.id >= 0.0) e = h.sd;
}
`;

// ----------------------------------------------------------------------------------------------------
// GLSL: shared look of the PAINTED crop (round 4). terrain.js paints the far wheat with these; the 3D canopy's crown shells
// (wheat_shaders.js wheatFarColor) should call the same functions so the colour matches at the 60-190 m seam.
// Needs GLSL.common (vnoise) and GLSL.wind (uWind, uWindPhase) before it. Include with:  import { GLSL_WHEAT_PAINT } from './ground.js'
//   wpRipe(hash)      per-field ripeness axis 0..1 (hash = groundAt(p).hash, the baked 8-bit field hash; wheat fields have hash < 0.5)
//   wpField(hash)     mean albedo (linear) of that field's standing crop: amber / russet / pale straw / green-gold / gold palette
//   wpTone(p,hash,fp) wpField + within-field large-scale patchiness (90 / 28 / 9 m), fp = pixel footprint in metres (0 in a vertex shader)
//   wpGust(p,fp)      gustField() with the fine octaves faded by the footprint; painted crop uses 1 + 0.8*(g-0.45)*smoothstep(1,5,uWind.z)
// ----------------------------------------------------------------------------------------------------
export const GLSL_WHEAT_PAINT = /* glsl */ `
float wpN(vec2 p, float freq, float fp) {
  float k = fp * freq;
  if (k > 0.55) return 0.5;
  return 0.5 + (vnoise(p * freq) - 0.5) * (1.0 - smoothstep(0.18, 0.55, k));
}
float wpRipe(float hash) { return clamp(hash * 2.0, 0.0, 1.0); }
vec3 wpField(float hash) {
  float t = wpRipe(hash);
  vec3 amber  = vec3(0.72, 0.42, 0.09);
  vec3 russet = vec3(0.62, 0.34, 0.10);
  vec3 straw  = vec3(0.80, 0.65, 0.30);
  vec3 green  = vec3(0.54, 0.49, 0.13);
  vec3 gold   = mix(vec3(0.69, 0.46, 0.12), vec3(0.77, 0.55, 0.17), 0.5 + 0.5 * sin(t * 17.0 + 1.0));
  vec3 c = amber;
  c = mix(c, russet, smoothstep(0.08, 0.14, t));
  c = mix(c, straw,  smoothstep(0.20, 0.26, t));
  c = mix(c, green,  smoothstep(0.34, 0.40, t));
  c = mix(c, gold,   smoothstep(0.48, 0.56, t));
  return c * (0.93 + 0.14 * fract(hash * 7.13));
}
vec3 wpTone(vec2 p, float hash, float fp) {
  vec3 c = wpField(hash);
  float s = hash * 61.0;
  float pt = wpN(p + s, 0.011, fp) * 0.5 + wpN(p + s * 1.7, 0.036, fp) * 0.32 + wpN(p + s * 2.3, 0.11, fp) * 0.18 - 0.5;
  c *= 1.0 + 0.45 * pt;
  c = mix(c, c * vec3(0.84, 1.0, 0.72), saturate(-pt * 3.0));     // damp, greener hollows
  c = mix(c, c * vec3(1.08, 1.01, 0.88), saturate(pt * 3.0));     // drier, paler knolls
  return c;
}
float wpGust(vec2 p, float fp) {
  vec2 d = uWind.xy; float tr = uWindPhase;
  float broad = vnoise((p - d * tr) * 0.010 + 3.7);
  float mid = 0.5 + (vnoise((p - d * tr * 1.7) * 0.045 + 11.3) - 0.5) * (1.0 - smoothstep(0.18, 0.55, fp * 0.045));
  float fine = 0.5 + (vnoise((p - d * tr * 2.6) * 0.20 + 5.1) - 0.5) * (1.0 - smoothstep(0.18, 0.55, fp * 0.20));
  return clamp(broad * 0.60 + mid * 0.28 + fine * 0.12 + 0.02, 0.0, 1.0);
}
`;
