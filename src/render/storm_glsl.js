// =====================================================================================================
// storm_glsl.js - GLSL for the volumetric storm renderer (see storm.js).
//
// Layout of this file
//   1. NOISE_BAKE_FRAG   : GPU baking of the two tileable 3D noise volumes (shape 128^3, detail 64^3)
//   2. COMMON            : everything shared by the march / shadow / composite passes
//                          (uniforms, sky, haze, phase functions, storm geometry, media, light march)
//   3. DEPTH_FRAG        : scene depth -> low-res ray distance (min / max)
//   4. MARCH_FRAG        : the low-resolution volumetric ray march (+ temporal accumulation)
//   5. SHADOW_FRAG       : ground cloud-shadow map (sun transmittance)
//   6. COMPOSITE_FRAG    : full-res composite (sky, sun, stars, haze, depth-aware upsample of the volume)
//
// Conventions: metres, +y up, -z north. HDR scene-referred linear radiance (sunlit white ~3).
// All GLSL is GLSL-ES 3.00 written in three's ShaderMaterial dialect (texture2D/varying/gl_FragColor ok).
// =====================================================================================================
import { GLSL } from './shaderlib.js';

// -----------------------------------------------------------------------------------------------------
// 1. Noise bake. One draw per z-slice into a WebGL3DRenderTarget layer.
//    uMode 0: SHAPE  (128^3) R = perlin-worley, G/B/A = inverted worley at 6 / 12 / 24 cells per tile
//    uMode 1: DETAIL ( 64^3) R,G,B = smooth vector noise (curl-ish warp), A = inverted worley (7 cells)
// -----------------------------------------------------------------------------------------------------
import { VORTEX_GEOM, VORTEX_MEDIA, VORTEX_LIGHT } from './storm_vortex_glsl.js';
// vortex-free stand-ins for the 'lite' march shader (neutral values: identical picture while no funnel exists)
const STUB_MEDIA = 'vec2 funnelMedia(vec3 p, float fp) { return vec2(0.0); }';
const STUB_LIGHT = 'float vortexSunTau(vec3 p) { return 0.0; } vec3 vortexFlicker(vec3 p, float Rw) { return vec3(0.0); } float vortexHazeK(vec2 sf, float sT) { return 1.0; } vec3 vortexGlow(vec3 p, out vec3 dim) { dim = vec3(1.0); return vec3(0.0); }';

export const NOISE_BAKE_FRAG = /* glsl */ `
varying vec2 vUv;
uniform float uSlice;
uniform float uMode;

vec3 hb33(vec3 p) {
  p = fract(p * vec3(.1031, .1030, .0973));
  p += dot(p, p.yxz + 33.33);
  return fract((p.xxy + p.yxx) * p.zyx);
}
float worleyT(vec3 x, float f, float seed) {
  vec3 p = x * f; vec3 i = floor(p); vec3 fr = p - i;
  float d = 8.0;
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int xx = -1; xx <= 1; xx++) {
    vec3 g = vec3(float(xx), float(y), float(z));
    vec3 c = mod(i + g + f, f);
    vec3 o = hb33(c + seed * 7.13);
    vec3 r = g + o - fr;
    d = min(d, dot(r, r));
  }
  return sqrt(d);
}
float billow(float f1) { return 1.0 - clamp(f1 * 1.18, 0.0, 1.0); }
vec3 grad3(vec3 c, float seed) { return normalize(hb33(c + seed * 3.7 + 17.3) * 2.0 - 1.0 + 1e-3); }
float perlinT(vec3 x, float f, float seed) {
  vec3 p = x * f; vec3 i = floor(p); vec3 fr = p - i;
  vec3 u = fr * fr * fr * (fr * (fr * 6.0 - 15.0) + 10.0);
  float n000 = dot(grad3(mod(i + vec3(0, 0, 0), f), seed), fr - vec3(0, 0, 0));
  float n100 = dot(grad3(mod(i + vec3(1, 0, 0), f), seed), fr - vec3(1, 0, 0));
  float n010 = dot(grad3(mod(i + vec3(0, 1, 0), f), seed), fr - vec3(0, 1, 0));
  float n110 = dot(grad3(mod(i + vec3(1, 1, 0), f), seed), fr - vec3(1, 1, 0));
  float n001 = dot(grad3(mod(i + vec3(0, 0, 1), f), seed), fr - vec3(0, 0, 1));
  float n101 = dot(grad3(mod(i + vec3(1, 0, 1), f), seed), fr - vec3(1, 0, 1));
  float n011 = dot(grad3(mod(i + vec3(0, 1, 1), f), seed), fr - vec3(0, 1, 1));
  float n111 = dot(grad3(mod(i + vec3(1, 1, 1), f), seed), fr - vec3(1, 1, 1));
  float v = mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
                mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
  return clamp(0.5 + 0.5 * v * 1.55, 0.0, 1.0);
}
void main() {
  vec3 x = vec3(vUv, uSlice);
  vec4 o;
  if (uMode < 0.5) {
    float pf = perlinT(x, 4.0, 1.0) * 0.55 + perlinT(x, 8.0, 2.0) * 0.30 + perlinT(x, 16.0, 3.0) * 0.15;
    float wf = billow(worleyT(x, 4.0, 1.0)) * 0.55 + billow(worleyT(x, 8.0, 2.0)) * 0.30 + billow(worleyT(x, 16.0, 3.0)) * 0.15;
    float pw = wf + pf * (1.0 - wf);                    // perlin-worley (Schneider)
    pw = clamp((pw - 0.18) * 1.35, 0.0, 1.0);
    float g = billow(worleyT(x, 6.0, 4.0));
    float b = billow(worleyT(x, 12.0, 5.0));
    float a = billow(worleyT(x, 24.0, 6.0));
    o = vec4(pw, g, b, a);
  } else {
    float r = perlinT(x, 3.0, 11.0) * 0.65 + perlinT(x, 6.0, 12.0) * 0.35;
    float g = perlinT(x, 3.0, 13.0) * 0.65 + perlinT(x, 6.0, 14.0) * 0.35;
    float b = perlinT(x, 3.0, 15.0) * 0.65 + perlinT(x, 6.0, 16.0) * 0.35;
    float a = billow(worleyT(x, 7.0, 8.0));
    o = vec4(r, g, b, a);
  }
  gl_FragColor = o;
}
`;

// -----------------------------------------------------------------------------------------------------
// 2a. SKY / HAZE chunk (needs: uSunDir uSkyZenith uSkyHorizon uSkyGlow uFogColor uFogP uStars uSunDisc ...)
// -----------------------------------------------------------------------------------------------------
export const SKY_CHUNK = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbTop;
uniform vec3 uAmbBottom;
uniform float uAmbIntensity;
uniform vec3 uSkyZenith, uSkyHorizon, uSkyGlow;
uniform vec4 uSkyP;          // x = stars, y = sun disc visibility, z = clear-sky gain, w = twilight (0..1) earth shadow
uniform vec4 uDev;           // look-dev knobs (?sa_dev=a,b,c,d)
uniform vec3 uFogColor;
uniform vec2 uFogP;          // x = sigma0 (1/m), y = height falloff (1/m)

float sq(float x) { return x * x; }
float sat(float x) { return clamp(x, 0.0, 1.0); }

// 4*pi-normalised Henyey-Greenstein (isotropic == 1)
float phHG(float c, float g) { float g2 = g * g; return (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-3), 1.5); }

// exponential height fog: optical depth along ro + rd * t (closed form). t may be huge.
float hazeTau(float y0, float rdy, float t) {
  float k = uFogP.y;
  float s0 = uFogP.x * exp(-max(y0, -60.0) * k);
  float x = k * rdy * t;
  float f = abs(x) < 1e-3 ? t : (1.0 - exp(-x)) / (k * rdy);
  return s0 * f;
}

// warm Mie glow toward the sun + blue-ish Rayleigh fill away from it: colour the haze scatters toward the eye
vec3 hazeLight(vec3 rd) {
  float mu = dot(rd, uSunDir);
  float fwd = pow(max(mu * 0.5 + 0.5, 0.0), 2.8);
  vec3 sunC = uSunColor / max(max(uSunColor.r, uSunColor.g), max(uSunColor.b, 1e-3));
  vec3 warm = uFogColor;
  // away from the sun the haze is the sky's own pale blue (distance reads as blue-grey, not as beige milk)
  vec3 cool = mix(uFogColor * vec3(0.62, 0.80, 1.10) * 0.5, uSkyZenith * vec3(4.2, 3.4, 2.4), 0.55);
  vec3 c = mix(cool, warm, fwd);
  float m = max(mu, 0.0);
  c += sunC * uSkyGlow * (pow(m, 12.0) * 0.26 + pow(m, 110.0) * 0.9);
  return c;
}

// hue-preserving chroma stretch (k > 1 = more saturated): the filmic tonemapper desaturates bright warm colours, the golden sky needs it
vec3 skyChroma(vec3 c, float k) { float m = max(max(c.r, c.g), max(c.b, 1e-4)); return pow(c / m, vec3(k)) * m; }

// clear sky radiance (no sun disc, no stars, no clouds)
vec3 skyClear(vec3 rd) {
  float hp = max(rd.y, 0.0);
  float mu = dot(rd, uSunDir);
  vec2 hs = normalize(uSunDir.xz + vec2(1e-5, 0.0));
  vec2 hr = normalize(rd.xz + vec2(1e-5, 0.0));
  float az = dot(hs, hr);                                         // +1 toward the sun azimuth, -1 away
  float sunSide = sstep(-0.6, 1.0, az);
  float ang = acos(clamp(mu, -1.0, 1.0));                         // angle from the sun (rad)
  // Rayleigh blue: the zenith colour, brighter and paler toward the horizon (long optical path)
  float path = exp(-hp * 3.3);
  vec3 blue = mix(uSkyZenith, uSkyZenith * vec3(4.6, 3.5, 2.3), path);
  blue *= 1.0 - 0.22 * (1.0 - sunSide) * sstep(0.1, 0.9, hp);     // darker zenith away from the sun (polarisation / earth shadow)
  // "warmth" of the light: a thick horizon band (thicker toward the sun) + a broad forward-scatter lobe around the sun
  float lobe = exp(-ang * 2.7) * exp(-hp * 0.9);
  float band = exp(-hp * mix(15.0, 6.5, sunSide)) * (0.14 + 0.86 * sunSide * sunSide);
  float w = sat(max(lobe * 0.95, band));
  // colour ramp blue -> pale blue-white -> cream -> peach -> gold: a straight blue / orange mix goes lavender-grey, the ramp keeps its chroma
  vec3 hor = skyChroma(uSkyHorizon, 2.1) * mix(0.62, 1.3, sunSide);
  vec3 cream = mix(hor, vec3(luma(hor)), 0.20) * 1.05;
  vec3 gold = skyChroma(uSkyGlow, 2.1) * (0.75 + 0.5 * sunSide) * 1.3;
  vec3 col = mix(blue, cream, sstep(0.0, 0.55, w));
  col = mix(col, hor, sstep(0.50, 0.88, w));
  col = mix(col, gold, sstep(0.80, 1.0, w) * sunSide);
  // warm pink band above the antisolar horizon at dusk (belt of Venus)
  float belt = (1.0 - sunSide) * exp(-sq(hp - 0.10) / 0.012) * uSkyP.w;
  col += vec3(0.30, 0.17, 0.20) * belt * 0.6;
  // aureole: compact warm halo + core
  float m = max(mu, 0.0);
  col += uSkyGlow * (pow(m, 8.0) * 0.10 + pow(m, 70.0) * 0.55 + pow(m, 700.0) * 2.6);
  col *= uSkyP.z;
  return col;
}

vec3 sunDiscColor() {
  vec3 sunC = uSunColor / max(max(uSunColor.r, uSunColor.g), max(uSunColor.b, 1e-3));
  return sunC * 16.0;       // white-hot after the tonemap; a brighter disc only feeds the bloom veil that washes the blue sky out
}

// stars (only above the horizon): hashed cells, one star per ~28 cells, drawn at least ~1.2 px wide (pa = angular size of a pixel)
// so they neither alias nor vanish; peak brightness is kept when a star is widened
vec3 starField(vec3 rd, float pa) {
  if (rd.y < 0.02) return vec3(0.0);
  vec3 p = rd * 230.0;
  vec3 i = floor(p), f = fract(p) - 0.5;
  float h = hash13(i);
  if (h < 0.965) return vec3(0.0);
  vec3 o = (hash33(i + 3.7) - 0.5) * 0.6;
  float d = length(f - o);
  float b = (h - 0.965) / 0.035;
  float sig = max(0.0019 * 230.0, 1.15 * pa * 230.0);          // gaussian sigma in cell units (>= 1.15 pixel)
  float star = exp(-d * d / (2.0 * sig * sig)) * (0.35 + 1.6 * b * b) * min(1.0, sq(0.0019 * 230.0 / sig) * 4.0);
  float tw = 0.75 + 0.25 * sin(uTime * (2.0 + 6.0 * hash13(i + 9.1)) + h * 40.0);
  vec3 tint = mix(vec3(0.75, 0.85, 1.0), vec3(1.0, 0.85, 0.65), hash13(i + 1.3));
  return tint * star * tw * smoothstep(0.02, 0.18, rd.y);
}

// rainbow spectrum: u = 0 (violet, inner edge) .. 1 (red, outer edge)
vec3 bowColor(float u) {
  vec3 c = vec3(0.55, 0.12, 0.95) * exp(-sq((u - 0.00) / 0.15))
         + vec3(0.10, 0.35, 1.00) * exp(-sq((u - 0.24) / 0.15))
         + vec3(0.10, 0.95, 0.25) * exp(-sq((u - 0.48) / 0.15))
         + vec3(1.00, 0.85, 0.10) * exp(-sq((u - 0.72) / 0.13))
         + vec3(1.00, 0.16, 0.04) * exp(-sq((u - 0.96) / 0.15));
  return c * sstep(-0.12, 0.10, u) * sstep(1.12, 0.90, u);
}
`;

// -----------------------------------------------------------------------------------------------------
// 2b. camera / ray helpers
// -----------------------------------------------------------------------------------------------------
export const RAY_CHUNK = /* glsl */ `
uniform mat4 uInvViewProj;
uniform vec3 uCamFwd;
uniform vec2 uNearFar;
vec3 rayDirAt(vec2 uv) {
  vec4 wp = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  return normalize(wp.xyz / wp.w - uCamPos);
}
float linZ(float d) { return (uNearFar.x * uNearFar.y) / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); }
const float SKY_DEPTH = 0.9999995;
const float SKY_DIST = 60000.0;
`;

// -----------------------------------------------------------------------------------------------------
// 3. depth downsample: scene depth -> (nearest ray distance, farthest ray distance) at volume resolution
// -----------------------------------------------------------------------------------------------------
export const DEPTH_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${RAY_CHUNK}
uniform sampler2D tDepth;
uniform vec2 uLoTexel;
varying vec2 vUv;
void main() {
  vec3 rd = rayDirAt(vUv);
  float cf = max(dot(rd, uCamFwd), 1e-3);
  vec2 o = uLoTexel * 0.25;
  float d0 = texture2D(tDepth, vUv + vec2(-o.x, -o.y)).r;
  float d1 = texture2D(tDepth, vUv + vec2( o.x, -o.y)).r;
  float d2 = texture2D(tDepth, vUv + vec2(-o.x,  o.y)).r;
  float d3 = texture2D(tDepth, vUv + vec2( o.x,  o.y)).r;
  float dmin = min(min(d0, d1), min(d2, d3));
  float dmax = max(max(d0, d1), max(d2, d3));
  float a = dmin > SKY_DEPTH ? SKY_DIST : min(linZ(dmin) / cf, 59000.0);
  float b = dmax > SKY_DEPTH ? SKY_DIST : min(linZ(dmax) / cf, 59000.0);
  gl_FragColor = vec4(a, b, 0.0, 1.0);
}
`;

// -----------------------------------------------------------------------------------------------------
// 6. composite (full resolution): scene * transmittance + sky + haze + volumes
// -----------------------------------------------------------------------------------------------------
export const COMPOSITE_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${RAY_CHUNK}
${SKY_CHUNK}
uniform sampler2D tScene, tDepth, tVol, tDepthLo;
uniform vec2 uVolSize;
uniform float uDebug;
uniform vec4 uS3;            // only .w (rainbow strength) is used here
uniform sampler2D uCloudShadow;     // debug view only (?sa_view=cs)
uniform vec4 uCloudShadowRect;
varying vec2 vUv;

vec4 upsampleVol(vec2 uv, float dist) {
  vec2 p = uv * uVolSize - 0.5;
  vec2 i = floor(p);
  vec2 f = p - i;
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 o = vec2(float(k - (k / 2) * 2), float(k / 2));
    vec2 tc = (i + o + 0.5) / uVolSize;
    vec2 w2 = mix(1.0 - f, f, o);
    float wb = w2.x * w2.y;
    vec4 v = texture2D(tVol, tc);
    float dl = texture2D(tDepthLo, tc).r;
    float rel = abs(dl - dist) / (0.12 * dist + 1.5);
    float w = wb * (exp(-rel * 10.0) + 1e-4);
    acc += v * w;
    wsum += w;
  }
  return acc / max(wsum, 1e-9);
}

void main() {
  vec3 rd = rayDirAt(vUv);
  float cf = max(dot(rd, uCamFwd), 1e-3);
  vec4 sc = texture2D(tScene, vUv);
  float d = texture2D(tDepth, vUv).r;
  float alpha = clamp(sc.a, 0.0, 1.0);
  float dist = d > SKY_DEPTH ? SKY_DIST : linZ(d) / cf;

  // ---- sky behind everything (clear sky + horizon haze + sun + stars)
  vec3 hz = hazeLight(rd);
  vec3 sky = skyClear(rd);
  float tauInf = hazeTau(uCamPos.y, max(rd.y, 0.0015), 1.0e6);
  sky = mix(sky, hz, (1.0 - exp(-tauInf)) * exp(-max(rd.y, 0.0) * 5.0));     // haze only veils the low sky
  float mu = dot(rd, uSunDir);
  float disc = smoothstep(0.999955, 0.999985, mu);
  float limb = 0.55 + 0.45 * sqrt(max(1.0 - (1.0 - mu) / 4.5e-5, 0.0));
  sky += sunDiscColor() * disc * limb * uSkyP.y * mix(0.3, 1.0, sstep(0.0, 0.10, uSunDir.y));   // the setting sun is dimmed by the long air path
  float pixAng = max(length(fwidth(rd)), 1e-5);
  if (uSkyP.x > 0.001) sky += starField(rd, pixAng) * uSkyP.x * 3.0;

  // ---- scene surface with aerial perspective (premultiplied by coverage alpha)
  float Ts = exp(-hazeTau(uCamPos.y, rd.y, dist));
  vec3 col = sc.rgb * Ts + hz * (1.0 - Ts) * alpha + sky * (1.0 - alpha);

  // ---- volumes (clouds, rain, funnel...) from the low-res march
  vec4 vol = upsampleVol(vUv, alpha > 0.5 ? dist : SKY_DIST);
  col = col * vol.a + vol.rgb;
  // rainbow (state.rainbow = uS3.w): primary bow 42 deg and fainter, colour-reversed secondary bow 51 deg around the antisolar point;
  // it needs rain in front of the far sky (the volume's coverage) and is hidden by near geometry
  if (uS3.w > 0.001) {
    float ang = degrees(acos(clamp(dot(rd, -uSunDir), -1.0, 1.0)));
    float rainOpen = sstep(0.05, 0.55, 1.0 - vol.a) * (1.0 - alpha * step(dist, 9000.0));
    vec3 bow = bowColor((ang - 40.6) / 1.9) * 0.55 + bowColor(1.0 - (ang - 50.2) / 2.8) * 0.16;
    vec3 sunTint = uSunColor / max(max(uSunColor.r, uSunColor.g), max(uSunColor.b, 1e-3));
    col += bow * rainOpen * uS3.w * mix(vec3(1.0), sunTint, 0.55) * 0.9;
  }
  if (uDebug > 0.5 && uDebug < 1.5) col = vol.rgb + vec3(0.2) * vol.a;
  if (uDebug > 1.5 && uDebug < 2.5) col = vec3(vol.a);
  if (uDebug > 2.5 && uDebug < 3.5) col = vol.rgb;
  if (uDebug > 3.5 && uDebug < 4.5) col = skyClear(rd);
  if (uDebug > 4.5 && uDebug < 5.5) col = hazeLight(rd);
  if (uDebug > 5.5) { vec2 cuv = (uCamPos.xz + rd.xz * dist - uCloudShadowRect.xy) / uCloudShadowRect.zw; col = vec3(texture2D(uCloudShadow, cuv).r) * vec3(1.0, 0.9, 0.6) * (alpha > 0.5 ? 1.0 : 0.0); }
  gl_FragColor = vec4(col, 1.0);
}
`;

// -----------------------------------------------------------------------------------------------------
// 2c. STORM chunk: geometry of the cell (tower, anvil, deck/base, wall cloud), rain, funnel/eye, media
//     and the light march. Needs RAY_CHUNK + SKY_CHUNK.
//
//     Parameter uniforms (filled by storm.js _updateParams):
//       uS0 = (C.x, C.z, anvilDir.x, anvilDir.z)           storm centre (ground point under the mesocyclone), downwind dir
//       uS1 = (baseY, towerTopY, anvilBottomY, anvilTopY)
//       uS2 = (anvilLenDown, anvilLenUp (neg = cut edge past C), anvilHalfWidth, decay)
//       uS3 = (intensity, growth, rainFar, rainbow)
//       uS4 = (swirl angle rad, boil metres, anvil drift metres, 0)
//       uS5 = (tower tilt m, tower radius m, mammatus depth m, wall-cloud lowering m)
//       uS6 = (heading.x, heading.z, rain slot strength, rain drift m)
// -----------------------------------------------------------------------------------------------------
const stormChunk = (lite) => /* glsl */ `
uniform sampler3D tShape;
uniform sampler3D tDetail;
uniform vec4 uS0, uS1, uS2, uS3, uS4, uS5, uS6, uS7;
uniform vec4 uFunnelA, uFunnelB, uFunnelC, uStormMisc;
uniform vec4 uLightA;
uniform vec3 uLightColor;
uniform vec4 uSheetA, uSheetB, uSheetC, uSheetAmp;
uniform vec4 uQ;             // steps, light steps, detail, pixel angle (rad)
uniform vec3 uSunTintHigh;

const float SIG_C = 0.030;      // dense cloud extinction (1/m)
const float SIG_RAIN = 0.0042;
const float SIG_F = 0.050;      // funnel wall extinction
const float RB = 11500.0;       // radius of the storm bounding cylinder
const float NMARG = 700.0;      // max surface displacement of the cloud noise

vec4 nShape(vec3 p, float tile) { return textureLod(tShape, p / tile, 0.0); }
vec4 nDetail(vec3 p, float tile) { return textureLod(tDetail, p / tile, 0.0); }

float smaxk(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return max(a, b) + h * h * k * 0.25; }
float sminq(float a, float b, float k) { float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }

vec2 sRel(vec3 p) { return p.xz - uS0.xy; }

// ray / vertical cylinder and ray / horizontal slab intervals (x > y = miss)
vec2 isectCyl(vec3 ro, vec3 rd, vec2 c, float R) {
  vec2 oc = ro.xz - c;
  float a = dot(rd.xz, rd.xz);
  float b = dot(oc, rd.xz);
  float cc = dot(oc, oc) - R * R;
  if (a < 1e-9) return cc < 0.0 ? vec2(-1e9, 1e9) : vec2(1.0, -1.0);
  float disc = b * b - a * cc;
  if (disc < 0.0) return vec2(1.0, -1.0);
  float sd = sqrt(disc);
  return vec2((-b - sd) / a, (-b + sd) / a);
}
vec2 isectSlab(float oy, float dy, float y0, float y1) {
  if (abs(dy) < 1e-6) return (oy > y0 && oy < y1) ? vec2(-1e9, 1e9) : vec2(1.0, -1.0);
  float ta = (y0 - oy) / dy, tb = (y1 - oy) / dy;
  return vec2(min(ta, tb), max(ta, tb));
}

// ---- swirl: rotates noise lookups about the storm axis (differential: fast low and near the axis) ----
vec3 swirlPos(vec3 s) {
  float r = length(s.xz);
  float a = uS4.x * exp(-r / 2600.0) * (1.0 - 0.65 * sstep(1500.0, 9000.0, s.y));
  float ca = cos(a), sa = sin(a);
  return vec3(ca * s.x - sa * s.z, s.y - uS4.y, sa * s.x + ca * s.z);
}

${VORTEX_GEOM}
// ---------------------------------------------------------------------------------------------------
// storm body: tower + deck (base / forward flank) + anvil, as signed "metres inside" fields
// ---------------------------------------------------------------------------------------------------
float baseHeightAt(vec2 xz) {
  vec2 wc = xz - (uFunnelA.xy + uFunnelC.yz);
  float low = uS5.w * (1.0 - sstep(200.0, 1800.0, length(wc)));
  return uS1.x - low;
}
float towerRad(float y) {
  float R = uS5.y * (1.0 + 0.38 * sstep(1200.0, 9500.0, y));
  float yt = uS1.w;
  if (y > yt) { float k = (y - yt) / max(uS1.y - yt, 1.0); R *= sqrt(max(1.0 - k * k, 0.0)); }
  return R;
}
float towerD(vec3 p, vec2 s, float hb) {
  float y = p.y;
  vec2 q = s + uS0.zw * (uS5.x * sstep(1800.0, 10500.0, y));
  float R = towerRad(y);
  return min(min(R - length(q), y - hb), uS1.y - y);
}
float deckD(vec3 p, vec2 s, float hb) {
  float fwd = dot(s, uS6.xy);
  float side = dot(s, vec2(-uS6.y, uS6.x));
  float L = fwd > 0.0 ? uS7.x : 3800.0;
  float e = sqrt(sq(fwd / L) + sq(side / 6200.0));
  float fp = (1.0 - e) * 4200.0;
  float thick = 1700.0 + 2600.0 * sat(1.0 - e);
  return min(fp, min(p.y - hb, hb + thick - p.y));
}
// deck with the underside lowered by "drop" metres (scud / pendants); the top surface stays where it is
float deckD2(vec3 p, vec2 s, float hb, float drop) {
  float fwd = dot(s, uS6.xy);
  float side = dot(s, vec2(-uS6.y, uS6.x));
  float L = fwd > 0.0 ? uS7.x : 3800.0;
  float e = sqrt(sq(fwd / L) + sq(side / 6200.0));
  float fp = (1.0 - e) * 4200.0;
  float thick = 1700.0 + 2600.0 * sat(1.0 - e);
  return min(fp, min(p.y - hb + drop, hb + thick - p.y));
}
float anvilD(vec3 p, vec2 s, float mam) {
  float a = dot(s, uS0.zw);
  float b = dot(s, vec2(-uS0.w, uS0.z));
  float aEdge = -uS2.y;
  float fa = min(a - aEdge, uS2.x - a);
  float Wb = uS2.z * (1.0 - 0.5 * sat(a / max(uS2.x, 1.0)));
  float fb = Wb - abs(b);
  float fp = sminq(fa, fb, 5000.0);
  float th = sat(fp / 8000.0);
  float yb = uS1.z + (1.0 - th) * 800.0;
  yb -= uS5.z * sstep(0.10, 0.40, th) * (1.0 - sstep(0.82, 1.0, th)) * mam;
  float yt = uS1.w - (1.0 - th) * 1000.0;
  return min(fp, min(p.y - yb, yt - p.y));
}
// nominal (noise free) inside distance of the whole body
float macroD(vec3 p) {
  vec2 s = sRel(p);
  float hb = baseHeightAt(p.xz);
  float d = smaxk(smaxk(towerD(p, s, hb), deckD(p, s, hb), 400.0), anvilD(p, s, 0.0), 600.0);
  return min(d, holeD(p));
}

// four signed noise octaves (about [-1,1]) at storm-local advected coordinates. The wavelengths nest (about 1.5 km, 450 m, 180 m, 35 m) and every
// amplitude stays near 0.3 x its wavelength, so big lobes carry medium lobes carry small ones (cauliflower) instead of one popcorn size.
// The finer octaves are sampled at positions pushed around by the coarse noise (free domain warp: lobes lean and flow, none is a clean sphere),
// and fade out by pixel footprint (fp, metres per volume pixel) so far clouds do not shimmer.
vec4 noiseOcts(vec3 sp, float fp, int lod) {
  vec4 a = nShape(sp, 7000.0);
  float n0 = (a.r * 0.62 + a.g * 0.38 - 0.46) * 2.2;
  if (lod >= 2) return vec4(n0, 0.0, 0.0, 0.0);
  vec3 wp = (a.gbr - vec3(0.30, 0.30, 0.48)) * (1.0 + uDev.x);                        // warp vector (about +-0.5)
  vec4 b = nShape(sp + vec3(913.0, 311.0, 127.0) + wp * 300.0, 3000.0);
  float n1 = (b.g * 0.58 + b.b * 0.42 - 0.40) * 2.4;
  if (lod >= 1) return vec4(n0, n1, 0.0, 0.0);
  float f2 = 1.0 - sstep(22.0, 70.0, fp);
  float f3 = 1.0 - sstep(0.4 * 40.0, 1.0 * 40.0, fp);
  float n2 = 0.0, n3 = 0.0;
  if (f2 > 0.01) {
    vec4 c = nShape(sp + vec3(77.0, 531.0, 389.0) + (b.gbr - vec3(0.30, 0.30, 0.48)) * 90.0 + wp * 60.0, 1250.0);
    n2 = (c.g * 0.55 + c.b * 0.45 - 0.40) * 2.5 * f2;
    if (f3 > 0.01 && uQ.z > 0.3) {
      vec4 d = nShape(sp + vec3(401.0, 17.0, 233.0) + (c.gbr - vec3(0.30, 0.30, 0.48)) * 22.0, 520.0);
      n3 = (d.b * 0.4 + d.a * 0.6 - 0.40) * 2.6 * f3;
    }
  }
  return vec4(n0, n1, n2, n3);
}

// mammatus: irregular hemispherical pouches hanging under the anvil in patches, two sizes (about 450 m and 180 m across); 0..~1.1
float gPouch = 0.0;      // set by cloudSigma (lod 0): how deep inside a mammatus pouch this sample is (0..1); read right after the call
float mammatusField(vec3 sa) {
  vec4 a = nShape(sa, 5600.0);
  vec4 b = nShape(sa + vec3(211.0, 90.0, 97.0) + (a.gbr - 0.4) * 240.0, 2400.0);
  float pm = sstep(0.32, 0.64, a.r * 0.7 + a.b * 0.45);
  float x1 = (1.0 - a.g) / 0.74, x2 = (1.0 - b.g) / 0.74;
  float h1 = sqrt(max(1.0 - x1 * x1, 0.0)), h2 = sqrt(max(1.0 - x2 * x2, 0.0));
  return pm * (0.80 * h1 + 0.30 * h2 * (0.3 + 0.7 * b.r));
}

// scud / pendant base: ragged pieces plus a sloping low lip under the forward edge of the deck, 0..560 m below the nominal base
// (hard cloud structure under the soft rain curtains; the pieces slide toward the updraft). Only evaluated near the base, inside the front ring.
float scudDrop(vec2 s) {
  float fwd = dot(s, uS6.xy);
  float side = dot(s, vec2(-uS6.y, uS6.x));
  float L = fwd > 0.0 ? uS7.x : 3800.0;
  float e = sqrt(sq(fwd / L) + sq(side / 6200.0));
  float zone = sstep(0.30, 0.78, e) * (1.0 - sstep(0.96, 1.06, e)) * sstep(-0.35, 0.35, fwd / L);
  if (zone < 0.01) return 0.0;
  vec2 q = s + uS6.xy * (uTime * 9.0);
  vec4 a = nShape(vec3(q.x, 0.0, q.y), 2400.0);
  vec4 b = nShape(vec3(q.x + 311.0, 90.0, q.y + 57.0), 900.0);
  float x1 = (1.0 - a.g) / 0.74, x2 = (1.0 - b.g) / 0.74;
  float pend = pow(max(1.0 - x1 * x1, 0.0), 0.75) * 0.75 + pow(max(1.0 - x2 * x2, 0.0), 0.75) * 0.30 * (0.4 + 0.6 * b.r);   // tapering lobes, not columns
  float lip = 0.50 * sstep(0.62, 0.95, e);
  return 470.0 * zone * sat(pend * (0.50 + 0.50 * sstep(0.25, 0.65, a.r)) + lip * (0.7 + 0.5 * a.b));
}

// full cloud extinction at p (1/m). lod 0 = all octaves, 1 = medium, 2 = coarse only (light march / shadow).
float cloudSigma(vec3 p, float fp, int lod) {
  gPouch = 0.0;
  vec2 s = sRel(p);
  float hb = baseHeightAt(p.xz);
  float dT = towerD(p, s, hb);
  float dD = (lod < 2 && p.y < hb + 260.0) ? deckD2(p, s, hb, scudDrop(s)) : deckD(p, s, hb);
  float dA = anvilD(p, s, 0.0);
  float dh = holeD(p);
  float dn = smaxk(smaxk(dT, dD, 400.0), dA, 600.0);
  dn = min(dn, dh);
  if (dn < -NMARG) return 0.0;
  if (dn > NMARG + 80.0) return SIG_C;
  vec3 sl = vec3(s.x, p.y, s.y);
  float dm = -1.0e5;
  // tower + deck noise (storm swirl / boil)
  if (max(dT, dD) > -NMARG) {
    vec3 sp = swirlPos(sl);
    vec4 n = noiseOcts(sp, fp, lod);
    float aT = 340.0 * n.x + 150.0 * n.y + 42.0 * n.z + 13.0 * n.w;
    float aD = 130.0 * n.x + 84.0 * n.y + 28.0 * n.z + 9.0 * n.w;
    dm = smaxk(dT + aT, dD + aD, 400.0);
  }
  if (dA > -NMARG) {
    vec3 sa = vec3(sl.x - uS0.z * uS4.z, sl.y, sl.z - uS0.w * uS4.z);
    vec4 n = noiseOcts(sa, fp, lod);
    // mammatus: rounded pouches hanging below the anvil (only evaluated near its underside)
    float mam = (lod > 0 || p.y > uS1.z + 1100.0) ? 0.0 : mammatusField(sa);
    float dA2 = anvilD(p, s, mam) + 50.0 * n.x + 36.0 * n.y + 16.0 * n.z + 6.0 * n.w;
    if (mam > 0.0 && dA2 > dm - 150.0) gPouch = mam * sat((uS1.z + 90.0 - p.y) / (uS5.z + 90.0));
    dm = smaxk(dm, dA2, 500.0);
  }
  dm = min(dm, dh + 20.0 * 0.0);
  float edge = lod >= 2 ? 190.0 : 75.0;       // the coarse (light / shadow march) field is softer: stable shadows, no stepping noise
  return SIG_C * sstep(0.0, edge, dm);
}

// ---------------------------------------------------------------------------------------------------
// rain curtains
// ---------------------------------------------------------------------------------------------------
float rainSigma(vec3 p) {
  if (p.y > uS1.x + 60.0 || uS3.z < 0.01) return 0.0;
  vec2 s = sRel(p);
  float r = length(s);
  float W = uFunnelA.z;
  float inner = 70.0 + W * 0.95 * step(0.9, uFunnelB.x);
  float ring = sstep(inner, inner + 700.0 + W, r) * (1.0 - sstep(4200.0, 7800.0, r));
  if (ring <= 0.0) return 0.0;
  float cosH = dot(s, uS6.xy) / max(r, 1.0);
  float slot = 1.0 - 0.96 * uS6.z * sstep(0.35, 0.88, cosH);
  vec3 q = vec3(p.x - uS7.y * p.y * 0.11, p.y * 0.09 + uTime * 0.7, p.z - uS7.z * p.y * 0.11);
  vec4 n = nShape(q, 3300.0);
  float c = sstep(0.36, 0.60, n.g * 0.5 + n.b * 0.5 + (n.r - 0.45) * 0.35);
  float yb = baseHeightAt(p.xz);
  float yfade = sstep(yb + 80.0, yb - 300.0, p.y);
  return SIG_RAIN * uS3.z * ring * slot * c * yfade;
}
// distance we may safely skip where there is no rain (<= 0: rain may be present here)
float emptyRain(vec3 p) {
  if (uS3.z < 0.01) return 1.0e5;
  float r = length(sRel(p));
  return max(max(60.0 - r, r - 7800.0), p.y - (uS1.x + 70.0));
}

${lite ? STUB_MEDIA : VORTEX_MEDIA}
// ---------------------------------------------------------------------------------------------------
// light: sun colour at altitude, phase functions, light march
// ---------------------------------------------------------------------------------------------------
vec3 sunAt(float y) { return uSunColor * mix(vec3(1.0), uSunTintHigh, pow(sat(y / 12000.0), 0.8)); }

float mediaMacro(vec3 p, int lod) {
  float s = cloudSigma(p, 12.0, lod);
  s += rainSigma(p);
  vec2 f = vortexEmpty(p) > 0.0 ? vec2(0.0) : funnelMedia(p, 40.0);   // bounding cylinder first: most light-march taps are far from the funnel
  return s + f.x + f.y;
}

// the anvil slab shields everything below / behind it from the low sun far beyond the reach of the 6-tap march (3 coarse taps, only for high samples)
float anvilTauFar(vec3 p) {
  if (p.y < uS1.z - 1500.0) return 0.0;
  return cloudSigma(p + uSunDir * 2800.0, 200.0, 2) * 2400.0 + cloudSigma(p + uSunDir * 6800.0, 200.0, 2) * 5600.0 + cloudSigma(p + uSunDir * 13000.0, 200.0, 2) * 9000.0;
}
float lightTau(vec3 p, float jit) {
  float tau = 0.0, s = 0.0, ds = 48.0;
  for (int i = 0; i < 6; i++) {
    if (float(i) >= uQ.y) break;
    vec3 q = p + uSunDir * (s + ds * (0.35 + 0.3 * jit));
    tau += mediaMacro(q, i == 0 ? 0 : (i == 1 ? 1 : 2)) * ds;
    s += ds; ds *= 2.1;
    if (tau > 9.0) break;
  }
  return tau;
}
// 3-tap sun optical depth for rain / dust samples (they vary slowly: the full 6-tap march is only worth it in cloud)
float lightTauLite(vec3 p, float jit) {
  float j = 0.8 + 0.4 * jit;
  float tau = (cloudSigma(p + uSunDir * (70.0 * j), 60.0, 1) + rainSigma(p + uSunDir * (70.0 * j))) * 140.0;
  tau += (cloudSigma(p + uSunDir * (380.0 * j), 60.0, 2) + rainSigma(p + uSunDir * (380.0 * j))) * 520.0;
  tau += (cloudSigma(p + uSunDir * (1500.0 * j), 60.0, 2) + 0.5 * rainSigma(p + uSunDir * (1500.0 * j))) * 1900.0;
  return tau;
}

vec3 flashLight(vec3 p) {
  vec3 c = vec3(0.0);
  vec4 sh;
  sh = uSheetA; { float d = length(p - sh.xyz) / sh.w; c += uSheetAmp.x * exp(-d * d * 1.6) ; }
  sh = uSheetB; { float d = length(p - sh.xyz) / sh.w; c += uSheetAmp.y * exp(-d * d * 1.6) ; }
  sh = uSheetC; { float d = length(p - sh.xyz) / sh.w; c += uSheetAmp.z * exp(-d * d * 1.6) ; }
  // ordinary strikes: soft-knee compression so the lit rain / cloud keeps its structure and the scene shows through (a raw sum of ~10 used to
  // white out whole frames); only the hero strike (sheet amplitude > 2.2: the 123.8 s one) keeps its deliberate blow-out
  float raw = c.x * 7.0 + uLightA.x * 0.06;
  float hero = sstep(2.2, 3.0, max(max(uSheetAmp.x, uSheetAmp.y), uSheetAmp.z));
  return uLightColor * (1.15 * (1.0 - exp(-raw / 1.7)) + raw * 0.9 * hero);
}
${lite ? STUB_LIGHT : VORTEX_LIGHT}
`;
export const STORM_CHUNK = stormChunk(false);
const STORM_CHUNK_LITE = stormChunk(true);   // no funnel media / eye lighting: compiles ~25 s faster; used until the full shader is ready (t<62 has no funnel)


// -----------------------------------------------------------------------------------------------------
// 4. MARCH pass (low resolution): clouds + rain + funnel + dust, aerial perspective, temporal accumulation
//    output: rgb = in-scattered radiance towards the eye (already hazed), a = transmittance
// -----------------------------------------------------------------------------------------------------
const marchFrag = (STORM) => /* glsl */ `
${GLSL.header}
${GLSL.common}
${RAY_CHUNK}
${SKY_CHUNK}
${STORM}
uniform sampler2D tDepthLo, tHist;
uniform mat3 uPrevRot;
uniform vec2 uPrevPS;
uniform float uFrame, uAlpha, uDebug;
varying vec2 vUv;

float ign(vec2 p, float f) { p += 5.588238 * mod(f, 64.0); return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }

// distance we may safely skip for each medium (<=0: the medium may be present here)
float emptyFunnel(vec3 p) { return vortexEmpty(p); }   // bounding volume lives in storm_vortex_glsl.js

float tauUp(vec3 p) {
  float s1 = cloudSigma(p + vec3(0.0, 350.0, 0.0), 60.0, 2);
  float s2 = cloudSigma(p + vec3(0.0, 1400.0, 0.0), 60.0, 2);
  return s1 * 350.0 + s2 * 1050.0;
}

vec3 sunScatter(float tau, float cosT, float kAniso) {
  float a = 1.0, b = 1.0, c = 1.0, s = 0.0;
  for (int i = 0; i < 3; i++) {
    float ph = mix(phHG(cosT, -0.28 * c), phHG(cosT, 0.72 * c * kAniso), 0.42);
    s += a * ph * exp(-tau * b);
    a *= 0.5; b *= 0.5; c *= 0.5;
  }
  return vec3(s);
}

void main() {
  vec2 uv = vUv;
  vec3 ro = uCamPos;
  vec3 rd = rayDirAt(uv);
  vec2 dl = texture2D(tDepthLo, uv).rg;
  float tMax = dl.r > 59000.0 ? 150000.0 : dl.r;
  float jit = ign(gl_FragCoord.xy, uFrame);
  int steps = int(uQ.x);

  vec3 L = vec3(0.0);
  float T = 1.0;

  // ---- bounding intervals: storm cylinder (low volumes + tower) and the anvil slab
  vec2 ic = isectCyl(ro, rd, uS0.xy, RB);
  vec2 is = isectSlab(ro.y, rd.y, -80.0, uS1.y + 300.0);
  vec2 i1 = vec2(max(max(ic.x, is.x), 0.0), min(min(ic.y, is.y), tMax));
  vec2 ia = isectSlab(ro.y, rd.y, uS1.z - 900.0, uS1.w + 250.0);
  vec2 i2 = vec2(max(ia.x, 0.0), min(ia.y, min(tMax, 140000.0)));
  bool v1 = i1.x < i1.y, v2 = i2.x < i2.y;
  float tStart = 1e9, tEnd = -1.0;
  if (v1) { tStart = min(tStart, i1.x); tEnd = max(tEnd, i1.y); }
  if (v2) { tStart = min(tStart, i2.x); tEnd = max(tEnd, i2.y); }

  vec3 hz = hazeLight(rd);
  vec3 dbg = vec3(0.0); bool dbgSet = false;
  float cosT = dot(rd, uSunDir);
  vec3 ambBase = mix(uAmbBottom, uAmbTop, 0.62) * uAmbIntensity * vec3(0.74, 0.90, 1.18);   // cold fill: shadows read blue-grey

  if (tEnd > tStart) {
    float t = tStart + jit * 20.0;
    int fineLeft = 0;
    float sPrev = 0.0;
    for (int i = 0; i < 220; i++) {
      if (i >= steps) break;
      if (t >= tEnd || T < 0.012) break;
      vec3 p = ro + rd * t;
      float dCl = -macroD(p) - NMARG;
      float dRn = emptyRain(p);
      float dFn = emptyFunnel(p);
      float dmin = min(dCl, min(dRn, dFn));
      if (dmin > 0.0 && fineLeft == 0) { t += max(dmin * 0.85, 45.0); continue; }
      float dtC = clamp(t * 0.024, 28.0, 260.0);
      if (dCl > 0.0 && dFn > 0.0) dtC = max(dtC, clamp(t * 0.05, 70.0, 420.0));      // rain only: coarse
      float dtLo = max(8.0, t * 0.0035);
      float dt = dtC;
      if (fineLeft > 0) dt = clamp(0.9 / max(sPrev, 1e-3), dtLo, dtC);
      float tm = t + dt * 0.5;
      p = ro + rd * tm;
      float fp = tm * uQ.w;
      float sc = (dCl * 0.85 > dt) ? 0.0 : cloudSigma(p, fp, 0);        // empty-space skips: none of the media can lie within this step
      float pouch = sc > 0.0 ? gPouch : 0.0;                            // mammatus depth of this sample (the light march below reuses cloudSigma)
      float sr = (dRn > dt) ? 0.0 : rainSigma(p);
      vec2 sf = (dFn > dt) ? vec2(0.0) : funnelMedia(p, fp);
      float fsh = (dFn > dt) ? 1.0 : vxShade;                           // funnel surface-texture shading of this sample
      float veilK = (dFn > dt) ? 0.0 : vxVeil, reliefK = (dFn > dt) ? -1.0 : vxRelief;   // chimney veil fraction / skin relief of this sample (the light march below re-enters funnelMedia and would reset the globals)
      float sT = sc + sr + sf.x + sf.y;
      if (sT > 1e-5) {
        if (fineLeft == 0 && dt > 1.3 * clamp(0.9 / sT, dtLo, dtC)) { fineLeft = 6; sPrev = sT; continue; }   // refine: re-march this stretch finely
        fineLeft = 6; sPrev = sT;
        bool bulky = sc + sf.x > 2e-4;                                     // cloud / funnel body: full light march; rain or dust only: cheap
        float tauS = (bulky ? lightTau(p, jit) + anvilTauFar(p) : lightTauLite(p, jit)) + vortexSunTau(p);   // + analytic sun shadow of the funnel wall (storm_vortex_glsl.js)
        float tu = bulky ? tauUp(p) : 2.5;
        if (!dbgSet) { dbgSet = true; dbg = vec3(tauS * 0.1, tu * 0.02, float(i) / 100.0); }
        vec3 sunL = sunAt(p.y);
        float vis = exp(-tu * 0.33);
        vec3 amb = ambBase * (0.10 + 0.90 * vis + 0.12 * sat((p.y - 6500.0) / 3500.0)) + uAmbBottom * vec3(1.25, 1.0, 0.8) * (1.2 * pouch * uAmbIntensity);   // high cloud keeps some sky light; pouch bellies catch the warm glow from below
        // faint green tinge in the hail core: the dense base above / around the precipitation core scatters a greenish blue-grey skylight
        float hailG = sat(uS3.x) * sstep(3200.0, 900.0, length(sRel(p))) * sstep(2000.0, 500.0, p.y - baseHeightAt(p.xz)) * sat(tu * 0.05);
        amb *= mix(vec3(1.0), vec3(0.80, 1.10, 0.92), 0.65 * hailG);
        vec3 fl = flashLight(p);
        vec3 Lc = sunL * sunScatter(tauS, cosT, 1.0) * 0.80 + amb * 1.0 + fl;
        float phR = mix(phHG(cosT, -0.15), phHG(cosT, 0.78), 0.45);
        vec3 Lr = sunL * phR * exp(-tauS) * 0.45 + amb * 1.3 + fl * 0.8;
        vec3 Ld = (sunL * phHG(cosT, 0.3) * exp(-tauS * 0.8) * 0.5 + amb * 1.0 + fl) * vec3(0.38, 0.28, 0.19);
        vec3 egDim;
        vxVeil = veilK; vxRelief = reliefK;
        vec3 eg = vortexGlow(p, egDim);                                    // calm-eye glow + dark lower wall (storm_vortex_glsl.js)
        vec3 Lcv = (Lc - fl) * egDim + fl * vxFlk;
        vec3 S = sc * (Lcv + eg) + sr * 0.8 * Lr + sf.x * (0.92 * Lcv + eg) * fsh + sf.y * mix(1.0, fsh, 0.6) * ((Ld - fl * vec3(0.38, 0.28, 0.19)) * egDim + fl * vxFlk * vec3(0.38, 0.28, 0.19) + eg * vec3(0.38, 0.28, 0.19));
        float stepT = exp(-sT * dt);
        vec3 Sint = (S - S * stepT) / sT;
        float Tair = exp(-hazeTau(ro.y, rd.y, tm) * vortexHazeK(sf, sT));   // funnel samples: reduced haze (storm_vortex_glsl.js)
        L += T * (Tair * Sint + (1.0 - stepT) * (1.0 - Tair) * hz);
        T *= stepT;
      } else if (fineLeft > 0) { fineLeft--; sPrev = 0.0; }
      t += dt;
    }
  }
  vec4 cur = vec4(L, T);

  // ---- temporal accumulation (rotation-only reprojection)
  vec3 vp = uPrevRot * rd;
  vec2 puv = vec2(0.5) + 0.5 * vec2(uPrevPS.x * vp.x, uPrevPS.y * vp.y) / max(-vp.z, 1e-4);
  bool ok = vp.z < 0.0 && puv.x > 0.0 && puv.y > 0.0 && puv.x < 1.0 && puv.y < 1.0;
  float a = ok ? uAlpha : 1.0;
  vec4 hist = texture2D(tHist, puv);
  gl_FragColor = mix(hist, cur, a);
  if (uDebug > 2.5) gl_FragColor = vec4(dbg, 1.0);
}
`;
export const MARCH_FRAG = marchFrag(STORM_CHUNK);
export const MARCH_FRAG_LITE = marchFrag(STORM_CHUNK_LITE);


// -----------------------------------------------------------------------------------------------------
// 5. SHADOW pass: sun transmittance on the ground (cloud shadow map)
// -----------------------------------------------------------------------------------------------------
export const SHADOW_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${RAY_CHUNK}
${SKY_CHUNK}
${STORM_CHUNK}
uniform vec4 uShadowRectU;      // (x0, z0, sizeX, sizeZ) of the ground rectangle covered by the map
uniform vec4 uS8;               // x = sun covered by the storm near the cell (0..1: the arrival), y = z = w = 0
varying vec2 vUv;
void main() {
  vec2 xz = uShadowRectU.xy + vUv * uShadowRectU.zw;
  vec3 p0 = vec3(xz.x, 4.0, xz.y);
  vec3 sd = uSunDir;
  // geometric part: the cell body below the anvil (the anvil's own shadow lands tens of km away). Rain curtains are left out on
  // purpose: they ring the whole cell, so they would wrongly black out the eye and the clearing.
  vec2 ic = isectCyl(p0, sd, uS0.xy, RB);
  vec2 is = isectSlab(p0.y, sd.y, -50.0, min(uS1.y, uS1.z - 800.0) + 200.0);
  float t = max(max(ic.x, is.x), 0.0), tEnd = min(ic.y, is.y);
  float jit = hash12(xz * 0.37);
  float tau = 0.0;
  for (int i = 0; i < 36; i++) {
    if (t >= tEnd || tau > 7.0) break;
    vec3 q = p0 + sd * t;
    float dCl = -macroD(q) - NMARG;
    if (dCl > 0.0) { t += max(dCl * 0.9, 140.0); continue; }
    float ds = 120.0;
    tau += cloudSigma(q + sd * (ds * (0.35 + 0.3 * jit)), 60.0, 2) * ds;
    t += ds;
  }
  // arrival part: while the wall and its rain shield the low sun, the ground around the cell loses its direct light
  float prox = 1.0 - sstep(3500.0, 9500.0, length(xz - uS0.xy));
  float tr = exp(-tau) * (1.0 - 0.80 * uS8.x * prox);
  // inside the calm eye (and its ring) the floor is always evenly lit: the wall is a hole in the cloud, whatever the coarse noise says along the slanted sun ray
  float rAxis = length(xz - uFunnelA.xy);
  float eyeKeep = (1.0 - sstep(uFunnelA.w * 1.25 + 30.0, uFunnelA.w * 2.4 + 120.0, rAxis)) * sstep(0.8, 1.0, uStormMisc.x);   // only once the eye is fully open (the wall still shields the sun while it passes)
  gl_FragColor = vec4(mix(tr, 1.0, eyeKeep), 0.0, 0.0, 1.0);
}
`;
