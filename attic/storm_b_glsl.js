// GLSL for the StormAtmosphere "B" renderer (see storm_b.js). Pure strings, no THREE import.
// Everything here is a function of uniforms; tuning constants are injected by makeShaders(T).
import { GLSL } from './shaderlib.js';

const F = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(+x.toPrecision(7)));
const V2 = (a) => `vec2(${F(a[0])}, ${F(a[1])})`;

// ------------------------------------------------------------------------------------------------
// 3D tileable noise generation (GPU, one slice per draw). R = Perlin-Worley, G/B/A = inverted Worley at
// 4 / 8 / 16 cells per tile ("1 - F1": 1 at cell centres, small in the creases -> cauliflower bumps).
// ------------------------------------------------------------------------------------------------
export const NOISE_FRAG = /* glsl */ `
uniform float uSlice;
uniform float uN;
varying vec2 vUv;
vec3 hsh(vec3 p) {
  p = fract(p * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float worleyP(vec3 x, float cells, float seed) {
  vec3 p = x * cells;
  vec3 ip = floor(p), fp = p - ip;
  float d = 8.0;
  for (int k = -1; k <= 1; k++) for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec3 g = vec3(float(i), float(j), float(k));
    vec3 c = mod(ip + g + cells, cells);
    vec3 o = hsh(c + seed);
    vec3 r = g + o - fp;
    d = min(d, dot(r, r));
  }
  return sqrt(d);
}
float perlinP(vec3 x, float cells, float seed) {
  vec3 p = x * cells;
  vec3 ip = floor(p), fp = p - ip;
  vec3 u = fp * fp * fp * (fp * (fp * 6.0 - 15.0) + 10.0);
  float n[8];
  for (int k = 0; k < 2; k++) for (int j = 0; j < 2; j++) for (int i = 0; i < 2; i++) {
    vec3 g = vec3(float(i), float(j), float(k));
    vec3 gr = normalize(hsh(mod(ip + g, cells) + seed) * 2.0 - 1.0 + 1e-4);
    n[k * 4 + j * 2 + i] = dot(gr, fp - g);
  }
  float x0 = mix(mix(n[0], n[1], u.x), mix(n[2], n[3], u.x), u.y);
  float x1 = mix(mix(n[4], n[5], u.x), mix(n[6], n[7], u.x), u.y);
  return mix(x0, x1, u.z) * 0.5 + 0.5;
}
void main() {
  vec3 x = vec3(vUv, (uSlice + 0.5) / uN);
  float f1 = worleyP(x, 4.0, 1.0), f2 = worleyP(x, 8.0, 7.0), f3 = worleyP(x, 16.0, 13.0);
  float w1 = clamp(1.0 - f1 * 1.05, 0.0, 1.0), w2 = clamp(1.0 - f2 * 1.05, 0.0, 1.0), w3 = clamp(1.0 - f3 * 1.05, 0.0, 1.0);
  float pf = perlinP(x, 4.0, 3.0) * 0.55 + perlinP(x, 8.0, 5.0) * 0.28 + perlinP(x, 16.0, 9.0) * 0.17;
  float pw = clamp((pf - (1.0 - w3) * 0.45) / (1.0 - (1.0 - w3) * 0.45), 0.0, 1.0);
  gl_FragColor = vec4(pw, w1, w2, w3);
}
`;

// ------------------------------------------------------------------------------------------------
// Shared helpers (sky colour, haze) used by composite + march
// ------------------------------------------------------------------------------------------------
export const SKY = /* glsl */ `
uniform vec3 uSunDir, uSunColor, uAmbTop, uAmbBottom;
uniform float uAmbIntensity;
uniform vec3 uSkyZenith, uSkyHorizon, uSkyGlow, uFogColor;
uniform vec2 uFog;            // density, height falloff
uniform float uSunDisc, uStars;
uniform vec4 uLightA;         // flash, dir
uniform vec3 uLightColor;

// analytic optical depth of the exponential height haze along a ray (origin height oy, vertical slope dy, length t)
float hazeTau(float oy, float dy, float t) {
  float k = uFog.y;
  float a = uFog.x * exp(-k * max(oy, -200.0));
  float kd = k * dy;
  if (abs(kd) < 1e-5) return a * t;
  return a * (1.0 - exp(-kd * t)) / kd;
}
vec3 hazeCol(vec3 rd) {
  float mu = max(dot(rd, uSunDir), 0.0);
  return uFogColor * (0.9 + 0.1 * (1.0 - rd.y)) + uSkyGlow * (pow(mu, 6.0) * 0.28 + pow(mu, 32.0) * 0.55);
}

vec3 starField(vec3 rd) {
  vec3 g = rd * 150.0;
  vec3 id = floor(g), f = fract(g) - 0.5;
  vec3 h = fract(sin(vec3(dot(id, vec3(127.1, 311.7, 74.7)), dot(id, vec3(269.5, 183.3, 246.1)), dot(id, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
  float on = step(0.972, h.x);
  vec3 off = (h - 0.5) * 0.6;
  float d = length(f - off * vec3(1.0, 1.0, 1.0));
  float b = exp(-d * d * 260.0) * on * (0.25 + 1.6 * h.y * h.y);
  float tw = 0.75 + 0.25 * sin(uTime * (1.5 + 3.0 * h.z) + h.x * 40.0);
  vec3 tint = mix(vec3(1.0, 0.85, 0.7), vec3(0.75, 0.85, 1.0), h.z);
  return tint * b * tw;
}

vec3 skyColor(vec3 rd) {
  float y = rd.y;
  float h = clamp(y, 0.0, 1.0);
  float mu = dot(rd, uSunDir);
  float mus = max(mu, 0.0);
  // director palette gradient; zenith deepens quickly, horizon band hugs the ground
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(h, 0.42));
  col = mix(col, hazeCol(rd), exp(-h * 14.0) * 0.55);
  // anti-solar belt of venus: a soft rose/violet band above the horizon opposite the sun
  float anti = max(-mu, 0.0);
  vec3 belt = mix(uSkyHorizon, vec3(0.9, 0.55, 0.62), 0.5) * (0.30 * anti * anti) * exp(-pow((y - 0.07) / 0.12, 2.0));
  col += belt * uSunColor * 0.12;
  // Mie glow around the sun
  col += uSkyGlow * (pow(mus, 4.0) * 0.30 + pow(mus, 16.0) * 0.55 + pow(mus, 120.0) * 1.6);
  // sun disc
  float disc = smoothstep(0.99996, 0.999985, mu);
  col += uSkyGlow * 70.0 * disc * uSunDisc * (y > -0.02 ? 1.0 : 0.0);
  // stars
  if (uStars > 0.002 && y > -0.02) {
    float vis = uStars * smoothstep(0.02, 0.35, y) * (1.0 - smoothstep(0.0, 1.2, luma(col) * 6.0));
    col += starField(rd) * vis * 2.2;
  }
  if (y < 0.0) col = mix(col, uFogColor * 0.7, smoothstep(0.0, -0.12, y) * 0.85);
  return col;
}
`;

// ------------------------------------------------------------------------------------------------
// Composite (full resolution)
// ------------------------------------------------------------------------------------------------
export const COMP_FRAG = (T) => /* glsl */ `
${GLSL.header}
${GLSL.common}
${SKY}
uniform sampler2D tScene, tDepth, tVolA, tVolB, tVolD;
uniform mat4 uInvViewProj;
uniform vec3 uCamFwd;
uniform vec2 uNearFar;
uniform vec2 uLowSize;
uniform float uDebug;
varying vec2 vUv;

float linZ(float d) { return (uNearFar.x * uNearFar.y) / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); }

void main() {
  vec2 uv = vUv;
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(wp.xyz / wp.w - uCamPos);
  float d = texture2D(tDepth, uv).r;
  vec3 col;
  if (d >= 0.99999) {
    vec4 a = texture2D(tVolA, uv);
    col = a.rgb + skyColor(rd) * a.a;
  } else {
    vec3 scene = texture2D(tScene, uv).rgb;
    float dist = linZ(d) / max(dot(rd, uCamFwd), 1e-3);
    // depth-aware (joint bilateral) 2x2 upsample of the near-limited volume
    vec2 lr = uv * uLowSize - 0.5;
    vec2 i0 = floor(lr), f = lr - i0;
    vec4 acc = vec4(0.0); float ws = 0.0;
    vec4 bestV = vec4(0.0, 0.0, 0.0, 1.0); float bestRel = 1e9;
    for (int k = 0; k < 4; k++) {
      vec2 o = vec2(float(k & 1), float(k >> 1));
      vec2 tuv = (i0 + o + 0.5) / uLowSize;
      vec4 b = texture2D(tVolB, tuv);
      float zm = texture2D(tVolD, tuv).x;
      float rel = abs(dist - zm) / max(dist, 1.0);
      vec2 bw = mix(1.0 - f, f, o);
      float w = bw.x * bw.y / (1.0 + rel * rel * 140.0);
      acc += b * w; ws += w;
      if (rel < bestRel) { bestRel = rel; bestV = b; }
    }
    vec4 b = ws > 1e-4 ? acc / ws : bestV;
    float tau = hazeTau(uCamPos.y, rd.y, dist);
    float th = exp(-tau);
    vec3 hazed = scene * th + hazeCol(rd) * (1.0 - th);
    col = b.rgb + hazed * b.a;
  }
  if (uDebug > 3.5) {
    float lg = clamp((log2(max(luma(col), 1e-4)) + 7.0) / 10.0, 0.0, 1.0);
    vec3 fc = vec3(clamp(1.5 - abs(lg * 4.0 - 3.0), 0.0, 1.0), clamp(1.5 - abs(lg * 4.0 - 2.0), 0.0, 1.0), clamp(1.5 - abs(lg * 4.0 - 1.0), 0.0, 1.0));
    col = fc * 0.35;
  } else if (uDebug > 0.5) {
    if (uDebug < 1.5) col = texture2D(tVolA, uv).rgb * 4.0;
    else if (uDebug < 2.5) col = vec3(texture2D(tVolA, uv).a);
    else if (uDebug < 3.5) { float h = texture2D(tVolD, uv).y; col = vec3(fract(h / 400.0), fract(h / 4000.0), clamp(h / 30000.0, 0.0, 1.0)); }
  }
  gl_FragColor = vec4(col, 1.0);
}
`;
