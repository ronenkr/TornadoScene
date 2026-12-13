// The ONE analytic height function of the world. JS and GLSL versions must agree.
// World: metres, +y up, +x east, -z north. Origin = the subject's feet, on a gentle knoll.
//   - the farm track descends north-west from the knoll to the village basin (centre ~(-330,-470))
//   - the land rises into low hills to the north / north-east (where the storm is born), and a hazy
//     mountain ring sits 12-25 km away.
// Everything (terrain mesh, wheat, village, trees, particles, camera) calls terrainHeight().

const K = {
  // gentle rolling base (amplitude m, freq 1/m ...)
  basin: { cx: -330, cz: -470, rx: 360, rz: 400, depth: 17.0 },
  knoll: { r: 58, h: 7.5 },
  far: { r0: 11000, r1: 24000, h: 520 },
  hills: { z0: 2200, z1: 9000, h: 95 },
};

function rawHeight(x, z) {
  let h = 0;
  h += 7.0 * Math.sin(0.0023 * x + 0.9) * Math.sin(0.0019 * z + 0.3);
  h += 4.0 * Math.sin(0.0051 * x + 0.0021 * z - 0.8) * Math.cos(0.0043 * z + 1.7);
  h += 1.8 * Math.sin(0.0113 * x + 2.1) * Math.sin(0.0127 * z - 0.4);
  h += 0.7 * Math.sin(0.027 * x - 0.021 * z + 4.0);
  h += 0.22 * Math.sin(0.083 * x + 1.0) * Math.sin(0.071 * z + 2.0);
  // village basin
  const bx = (x - K.basin.cx) / K.basin.rx, bz = (z - K.basin.cz) / K.basin.rz;
  h -= K.basin.depth * Math.exp(-(bx * bx + bz * bz));
  // knoll the subject stands on
  h += K.knoll.h * Math.exp(-(x * x + z * z) / (2 * K.knoll.r * K.knoll.r));
  // general fall toward the north valley, rise again beyond
  const sm = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  h -= 6.0 * sm(-20, -400, z);
  const rise = sm(K.hills.z0, K.hills.z1, -z + 0.25 * x);
  h += K.hills.h * rise * (0.6 + 0.4 * Math.sin(0.0007 * x + 1.0) * Math.sin(0.0009 * z + 0.3));
  // far hazy mountain ring
  const r = Math.hypot(x, z);
  h += K.far.h * sm(K.far.r0, K.far.r1, r) * (0.55 + 0.45 * Math.sin(0.0006 * x + 0.5 * Math.sin(0.0011 * z) + 0.7));
  return h;
}

const H0 = rawHeight(0, 0);

/** Terrain height (m) at world (x,z); exactly 0 at the subject's feet. */
export function terrainHeight(x, z) {
  return rawHeight(x, z) - H0;
}

/** Analytic-ish normal (central differences). Returns [nx,ny,nz]. */
export function terrainNormal(x, z, e = 1.0) {
  const hl = terrainHeight(x - e, z), hr = terrainHeight(x + e, z);
  const hd = terrainHeight(x, z - e), hu = terrainHeight(x, z + e);
  const nx = hl - hr, ny = 2 * e, nz = hd - hu;
  const l = Math.hypot(nx, ny, nz);
  return [nx / l, ny / l, nz / l];
}

// ---------------------------------------------------------------------------------------------
// GLSL twin. Include with  ${GLSL_TERRAIN_HEIGHT}  inside any shader that needs terrainHeight().
// ---------------------------------------------------------------------------------------------
const f = (v) => (Number.isInteger(v) ? v.toFixed(1) : String(v));

export const GLSL_TERRAIN_HEIGHT = /* glsl */ `
float ssm(float a, float b, float v) { float t = clamp((v - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); }
float terrainHeightRaw(vec2 p) {
  float x = p.x, z = p.y;
  float h = 0.0;
  h += 7.0 * sin(0.0023 * x + 0.9) * sin(0.0019 * z + 0.3);
  h += 4.0 * sin(0.0051 * x + 0.0021 * z - 0.8) * cos(0.0043 * z + 1.7);
  h += 1.8 * sin(0.0113 * x + 2.1) * sin(0.0127 * z - 0.4);
  h += 0.7 * sin(0.027 * x - 0.021 * z + 4.0);
  h += 0.22 * sin(0.083 * x + 1.0) * sin(0.071 * z + 2.0);
  float bx = (x - (${f(K.basin.cx)})) / ${f(K.basin.rx)};
  float bz = (z - (${f(K.basin.cz)})) / ${f(K.basin.rz)};
  h -= ${f(K.basin.depth)} * exp(-(bx * bx + bz * bz));
  h += ${f(K.knoll.h)} * exp(-(x * x + z * z) / (2.0 * ${f(K.knoll.r)} * ${f(K.knoll.r)}));
  h -= 6.0 * ssm(-20.0, -400.0, z);
  float rise = ssm(${f(K.hills.z0)}, ${f(K.hills.z1)}, -z + 0.25 * x);
  h += ${f(K.hills.h)} * rise * (0.6 + 0.4 * sin(0.0007 * x + 1.0) * sin(0.0009 * z + 0.3));
  float r = length(p);
  h += ${f(K.far.h)} * ssm(${f(K.far.r0)}, ${f(K.far.r1)}, r) * (0.55 + 0.45 * sin(0.0006 * x + 0.5 * sin(0.0011 * z) + 0.7));
  return h;
}
float terrainHeight(vec2 p) {
  return terrainHeightRaw(p) - ${f(H0)};
}
vec3 terrainNormal(vec2 p, float e) {
  float hl = terrainHeight(p - vec2(e, 0.0)), hr = terrainHeight(p + vec2(e, 0.0));
  float hd = terrainHeight(p - vec2(0.0, e)), hu = terrainHeight(p + vec2(0.0, e));
  return normalize(vec3(hl - hr, 2.0 * e, hd - hu));
}
`;

export const TERRAIN_H0 = H0;
