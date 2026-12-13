// Shared GLSL chunks + the shared-uniform block used by every material in the scene.
//
//   import { GLSL, createSharedUniforms } from '../render/shaderlib.js';
//   fragmentShader: GLSL.header + GLSL.common + GLSL.wind + GLSL.light + `...your code...`
//
// Chunks are plain strings (GLSL ES 3.00 via three's ShaderMaterial; write GLSL1-style `varying`,
// `attribute`, `gl_FragColor`, `texture2D` - three maps them). All chunks are safe to concatenate in
// the order below. Uniform declarations live in the chunks; make sure your ShaderMaterial gets
// `uniforms: ctx.uniforms({...yours})` which merges the shared block (shared Uniform objects, updated
// once per frame by the pipeline).
import * as THREE from 'three';
import { GLSL_TERRAIN_HEIGHT } from '../world/terrain_height.js';
import { GLSL_GROUND } from '../world/ground.js';
import { STORM } from '../world/layout.js';

// ------------------------------------------------------------------------------------------------
// Shared uniform block (one set of Uniform objects, referenced by every ShaderMaterial)
// ------------------------------------------------------------------------------------------------
export function createSharedUniforms() {
  const white = (() => { const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); t.needsUpdate = true; return t; })();
  const dummyDepth = (() => { const t = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1); t.needsUpdate = true; return t; })();
  return {
    uTime: { value: 0 },
    uSunDir: { value: new THREE.Vector3(0, 1, 0) },
    uSunColor: { value: new THREE.Vector3(3, 2, 1) },
    uAmbTop: { value: new THREE.Vector3(0.3, 0.35, 0.5) },
    uAmbBottom: { value: new THREE.Vector3(0.3, 0.22, 0.12) },
    uAmbIntensity: { value: 1 },
    uWind: { value: new THREE.Vector4(0, -1, 2, 0.2) },       // dirX, dirZ, speed, gust
    uWindPhase: { value: 0 },
    uTurb: { value: 0.2 },
    uFunnelA: { value: new THREE.Vector4(0, 0, 40, 10) },      // pos.x, pos.z, width, eyeR
    uFunnelB: { value: new THREE.Vector4(0, 0, 1, 0) },        // touch, vmax, spin, rope
    uFunnelC: { value: new THREE.Vector4(1300, 0, 0, 0) },     // height, lean.x, lean.z, debris
    uStormMisc: { value: new THREE.Vector4(0, 0, 0, 0) },      // eye.amount, rain.here, ground.wet, decay
    uLightA: { value: new THREE.Vector4(0, 0, 1, 0) },         // flash, dir.xyz
    uLightColor: { value: new THREE.Vector3(0.75, 0.85, 1.0) },
    uCamPos: { value: new THREE.Vector3() },
    uResolution: { value: new THREE.Vector2(1920, 1080) },
    // shadows (2 cascades of an orthographic sun camera; depth in [0,1])
    uShadowMap0: { value: white }, uShadowMap1: { value: white },
    uShadowMat0: { value: new THREE.Matrix4() }, uShadowMat1: { value: new THREE.Matrix4() },
    uShadowInfo: { value: new THREE.Vector4(1 / 2048, 1 / 2048, 0.0006, 0.0004) }, // texel0, texel1, bias0, bias1 (depth units)
    // cloud shadow map: R = sun transmittance on the ground; rect = (minX, minZ, sizeX, sizeZ)
    uCloudShadow: { value: white },
    uCloudShadowRect: { value: new THREE.Vector4(-3000, -3000, 6000, 6000) },
    // tileable RGBA noise (256^2, repeat, linear)
    uNoise: { value: white },
    // storm swath table: rows (D, t, width, eyeR) sorted by increasing t (D decreasing); see GLSL.swath
    uSwath: { value: Array.from({ length: 40 }, () => new THREE.Vector4(0, 1e9, 0, 0)) },
    uSwathCount: { value: 0 },
  };
}

const header = /* glsl */ `
#define PI 3.14159265359
#define TAU 6.28318530718
`;

// ------------------------------------------------------------------------------------------------
// common: hashing, noise, helpers
// ------------------------------------------------------------------------------------------------
const common = /* glsl */ `
uniform float uTime;
uniform vec3 uCamPos;
uniform vec2 uResolution;
uniform sampler2D uNoise;

float saturate(float x) { return clamp(x, 0.0, 1.0); }
vec3 saturate(vec3 x) { return clamp(x, 0.0, 1.0); }
float remap(float x, float a, float b, float c, float d) { return c + (x - a) / (b - a) * (d - c); }
float remapc(float x, float a, float b, float c, float d) { return c + clamp((x - a) / (b - a), 0.0, 1.0) * (d - c); }
float sstep(float a, float b, float x) { float t = clamp((x - a) / (b - a), 0.0, 1.0); return t * t * (3.0 - 2.0 * t); } // safe for reversed edges
mat2 rot2(float a) { float c = cos(a), s = sin(a); return mat2(c, -s, s, c); }

// hash without sine (Dave Hoskins)
float hash11(float p) { p = fract(p * .1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * .1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec2 hash21(float p) { vec3 p3 = fract(vec3(p) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec2 hash22(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xx + p3.yz) * p3.zy); }
vec3 hash31(float p) { vec3 p3 = fract(vec3(p) * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }
vec3 hash33(vec3 p3) { p3 = fract(p3 * vec3(.1031, .1030, .0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }

float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y);
  float b = mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y);
  return mix(a, b, u.z);
}
float fbm(vec2 p) {
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s;
}
float fbm3(vec2 p) { // 3 octaves (cheap)
  float a = 0.5, s = 0.0;
  for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
  return s * 1.14;
}
// cheap texture-based noise (tileable 256^2 RGBA white noise with bilinear smoothing)
vec4 texNoise(vec2 p) { return texture2D(uNoise, p / 256.0); }

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
`;

// ------------------------------------------------------------------------------------------------
// wind: ambient wind with travelling gust fronts + the storm vortex (calm eye, wall, inflow)
// windAt(p) -> world-space wind velocity in m/s at position p
// ------------------------------------------------------------------------------------------------
const wind = /* glsl */ `
uniform vec4 uWind;       // dirX, dirZ, speed, gust
uniform float uWindPhase;
uniform float uTurb;
uniform vec4 uFunnelA;    // pos.x, pos.z, width, eyeR
uniform vec4 uFunnelB;    // touch, vmax, spin, rope
uniform vec4 uFunnelC;    // height, lean.x, lean.z, debris
uniform vec4 uStormMisc;  // eye.amount, rain.here, ground.wet, decay

// scalar gust field in ~[0,1]: broad travelling fronts + smaller eddies
float gustField(vec2 p) {
  vec2 d = uWind.xy;
  float travel = uWindPhase;
  float broad = vnoise((p - d * travel * 1.0) * 0.010 + 3.7);
  float mid = vnoise((p - d * travel * 1.7) * 0.045 + 11.3);
  float fine = vnoise((p - d * travel * 2.6) * 0.20 + 5.1);
  return clamp(broad * 0.60 + mid * 0.28 + fine * 0.12 + 0.02, 0.0, 1.0);
}

// tangential direction of cyclonic (counter-clockwise on the map) rotation about the funnel axis
vec2 vortexTangent(vec2 q) { float l = max(length(q), 1e-3); return vec2(q.y, -q.x) / l; }

// profile of tangential speed 0..1 vs radius (calm core -> wall peak -> slow decay)
float vortexProfile(float r, float rEye, float rWall) {
  float rPeak = mix(rEye, rWall, 0.65);
  float core = sstep(rEye * 0.55, rPeak, r);                // ~0 in the eye
  float outer = pow(rPeak / max(r, rPeak), 0.75);           // decays outside the wall
  return core * outer;
}

vec3 windAt(vec3 p) {
  vec2 d = uWind.xy;
  float g = gustField(p.xz);
  float speed = uWind.z * (0.55 + (0.35 + 1.1 * uWind.w) * g * 1.8);
  vec3 w = vec3(d.x, 0.0, d.y) * speed;
  // turbulent sideways jitter
  float tj = vnoise(p.xz * 0.35 + vec2(uTime * 0.9, -uTime * 0.7)) - 0.5;
  w.xz += vec2(-d.y, d.x) * tj * uTurb * speed * 0.9;
  // storm vortex
  float touchW = max(uFunnelB.x, 0.0);
  if (uFunnelB.y > 0.01) {
    vec2 q = p.xz - uFunnelA.xy;
    float r = length(q);
    float vt = uFunnelB.y * vortexProfile(r, max(uFunnelA.w, 1.0), max(uFunnelA.z, uFunnelA.w + 1.0));
    vec2 tang = vortexTangent(q);
    vec2 radial = -q / max(r, 1e-3);                        // toward the axis
    float inflow = 0.45 * vt * sstep(uFunnelA.w * 0.8, uFunnelA.z * 1.6, r);
    w.xz += tang * vt + radial * inflow;
    w.y += 0.35 * vt * (1.0 - sstep(uFunnelA.z * 0.9, uFunnelA.z * 1.8, r));
    // a bit of broad inflow wind toward the storm well before it arrives (gust-front feel)
    // (kept in uWind.z by the timeline; nothing extra here)
  }
  return w;
}
// convenience: bend factor (0..1.5) used by plants: 0 calm ... 1 strong
float windBend(vec3 p) {
  vec3 w = windAt(p);
  return clamp(length(w.xz) / 14.0, 0.0, 1.5);
}
`;

// ------------------------------------------------------------------------------------------------
// light: sun/sky/lightning lighting + 2-cascade sun shadows + cloud shadow
// ------------------------------------------------------------------------------------------------
const light = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;       // direct sun radiance multiplier (HDR, linear)
uniform vec3 uAmbTop;
uniform vec3 uAmbBottom;
uniform float uAmbIntensity;
uniform vec4 uLightA;         // flash, dir.xyz (toward flash)
uniform vec3 uLightColor;
uniform sampler2D uShadowMap0, uShadowMap1;
uniform mat4 uShadowMat0, uShadowMat1;
uniform vec4 uShadowInfo;     // texel0, texel1, bias0, bias1
uniform sampler2D uCloudShadow;
uniform vec4 uCloudShadowRect;

float shadowPCF(sampler2D map, vec3 sp, float texel, float bias) {
  float z = sp.z - bias;
  float s = 0.0;
  // 4 rotated taps + centre; cheap but smooth with the screen-space noise offset
  float a = hash12(gl_FragCoord.xy) * TAU;
  vec2 o1 = vec2(cos(a), sin(a)) * texel * 1.2;
  vec2 o2 = vec2(-o1.y, o1.x);
  s += step(z, texture2D(map, sp.xy).r) * 0.28;
  s += step(z, texture2D(map, sp.xy + o1).r) * 0.18;
  s += step(z, texture2D(map, sp.xy - o1).r) * 0.18;
  s += step(z, texture2D(map, sp.xy + o2).r) * 0.18;
  s += step(z, texture2D(map, sp.xy - o2).r) * 0.18;
  return s;
}
// 1 = lit, 0 = in shadow, from the sun's shadow cascades (object shadows only)
float sunShadowMap(vec3 wp) {
  vec4 c0 = uShadowMat0 * vec4(wp, 1.0);
  vec3 s0 = c0.xyz * 0.5 + 0.5;
  float e0 = max(abs(c0.x), abs(c0.y));
  vec4 c1 = uShadowMat1 * vec4(wp, 1.0);
  vec3 s1 = c1.xyz * 0.5 + 0.5;
  float e1 = max(abs(c1.x), abs(c1.y));
  float sh1 = 1.0;
  if (e1 < 1.0 && s1.z < 1.0 && s1.z > 0.0) sh1 = shadowPCF(uShadowMap1, s1, uShadowInfo.y, uShadowInfo.w);
  sh1 = mix(sh1, 1.0, max(sstep(0.62, 1.0, e1), sstep(0.80, 1.0, s1.z)));   // fade to 'lit' toward the cascade's edge: no hard cut-off lines
  sh1 = mix(1.0, sh1, sstep(0.015, 0.05, uSunDir.y));                        // sun below ~1-3 deg: object shadows are kilometres long, far beyond the cascade -> no visible cut-off rectangle (afterglow aerials)
  float sh = sh1;
  if (e0 < 1.0 && s0.z < 1.0 && s0.z > 0.0) {
    float sh0 = shadowPCF(uShadowMap0, s0, uShadowInfo.x, uShadowInfo.z);
    sh = mix(sh0, sh1, sstep(0.78, 1.0, e0));
  }
  return sh;
}
// sun transmittance through the storm clouds at a ground-level point (cloud shadows racing over the fields)
float cloudShadowAt(vec3 wp) {
  vec2 uv = (wp.xz - uCloudShadowRect.xy) / uCloudShadowRect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  return texture2D(uCloudShadow, uv).r;
}
// inside the calm eye the floor is bathed in diffuse golden light: soften the long low-sun object shadows of trees / hedges there
float sunVisibility(vec3 wp) {
  float eyeFlat = 0.55 * sstep(0.5, 1.0, uStormMisc.x) * (1.0 - sstep(120.0, 260.0, length(wp.xz - uFunnelA.xy)));
  return mix(sunShadowMap(wp), 1.0, eyeFlat) * cloudShadowAt(wp);
}

struct Surf {
  vec3 albedo;
  vec3 N;          // world normal
  vec3 V;          // unit vector from surface to camera
  vec3 P;          // world position
  float rough;     // 0 glossy .. 1 matte
  float spec;      // specular strength 0..1
  float ao;        // ambient occlusion 0..1
  float trans;     // translucency / back-lighting (leaves, wheat, cloth) 0..1
  float shadow;    // pre-computed sunVisibility(P) (pass 1.0 to skip)
  float wet;       // 0..1 wetness (darkens albedo, adds gloss)
};
Surf defaultSurf() { Surf s; s.albedo = vec3(0.5); s.N = vec3(0, 1, 0); s.V = vec3(0, 0, 1); s.P = vec3(0); s.rough = 0.8; s.spec = 0.0; s.ao = 1.0; s.trans = 0.0; s.shadow = 1.0; s.wet = 0.0; return s; }

vec3 shadeSurf(Surf s) {
  vec3 L = uSunDir;
  vec3 N = normalize(s.N);
  float wetK = s.wet;
  vec3 alb = s.albedo * mix(1.0, 0.62, wetK);
  float NdL = dot(N, L);
  float wrap = max(NdL, 0.0);
  vec3 sun = uSunColor * s.shadow;
  vec3 col = alb * sun * wrap;   // a white surface facing the sun reads exactly uSunColor
  // translucency: light scattered through thin material towards the viewer (backlit wheat, leaves, cloth)
  if (s.trans > 0.0) {
    float back = pow(saturate(dot(-L, s.V) * 0.5 + 0.5), 3.0);
    col += alb * sun * s.trans * (back * 0.9 + max(-NdL, 0.0) * 0.45);
  }
  // hemispheric ambient
  vec3 amb = mix(uAmbBottom, uAmbTop, N.y * 0.5 + 0.5) * uAmbIntensity;
  col += alb * amb * s.ao;
  // specular (blinn-phong with fresnel), stronger when wet
  float gloss = mix(8.0, 90.0, 1.0 - s.rough);
  float spec = s.spec + wetK * 0.5;
  if (spec > 0.001) {
    vec3 H = normalize(L + s.V);
    float fres = 0.04 + 0.96 * pow(1.0 - saturate(dot(N, s.V)), 5.0);
    float sp = pow(saturate(dot(N, H)), gloss * (1.0 + wetK * 3.0)) * (gloss + 8.0) / 25.0;
    col += sun * wrap * sp * spec * (0.04 + fres) ;
    col += mix(uAmbTop, uAmbBottom, 0.3) * uAmbIntensity * fres * spec * 0.6 * s.ao;   // sky reflection
  }
  // lightning: wrap-lit by the flash direction
  float fl = uLightA.x;
  if (fl > 0.001) {
    vec3 Ld = normalize(uLightA.yzw);
    float w = saturate(dot(N, Ld) * 0.5 + 0.5);
    col += alb * uLightColor * fl * (0.25 + 0.75 * w * w) * s.ao;
  }
  return col;
}
`;


// ------------------------------------------------------------------------------------------------
// swath: where the tornado has already passed, crops lie flattened in a cyclonic spiral pattern,
// except in the calm corridor around the eye. lodgeAt(p) -> (amount 0..1, dirX, dirZ) where dir is the
// horizontal direction the stalks are pushed toward. Valid after the passage time at that point.
// ------------------------------------------------------------------------------------------------
const swath = /* glsl */ `
uniform vec4 uSwath[40];
uniform int uSwathCount;
const vec2 TRAVEL = vec2(${STORM.travel.x.toFixed(5)}, ${STORM.travel.z.toFixed(5)});
vec3 lodgeAt(vec2 p) {
  float Dp = -(p.x * TRAVEL.x + p.y * TRAVEL.y);      // along-track coordinate of the point (D>0 = before the subject)
  float off = p.x * TRAVEL.y - p.y * TRAVEL.x;        // signed lateral offset, + = west of the track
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
  if (tp > 1e8) return vec3(0.0);
  float passed = smoothstep(tp - 0.5, tp + 4.0, uTime);
  float ao = abs(off);
  // flattened where the wall passed (outside the calm eye, decaying beyond the wall's outer edge)
  float amount = smoothstep(E * 0.95, E * 1.25, ao) * (1.0 - smoothstep(W * 1.0, W * 1.9, ao));
  vec2 perp = vec2(TRAVEL.y, -TRAVEL.x);              // unit vector pointing west of the track
  vec2 q = perp * off;                                // point relative to the axis at closest approach
  vec2 tang = vec2(q.y, -q.x) / max(ao, 1e-3);        // counter-clockwise tangent
  vec2 inw = -q / max(ao, 1e-3);                      // toward the axis
  // forward motion adds to the flow on the east side (right-hand side of travel) and opposes it on the west
  float side = off > 0.0 ? -0.35 : 0.35;
  vec2 d = normalize(tang * 0.8 + inw * 0.45 + TRAVEL * side + 1e-4);
  return vec3(amount * passed, d);
}
`;

// scene depth (opaque pass) for manual depth testing / soft particles in the overlay pass
const sceneDepth = /* glsl */ `
uniform sampler2D uSceneDepth;
uniform vec2 uNearFar;
float linearizeDepth(float d) { return (uNearFar.x * uNearFar.y) / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); }
// raw (0..1) opaque depth under this fragment (use gl_FragCoord.xy / uResolution)
float sceneDepthRaw(vec2 fragUv) { return texture2D(uSceneDepth, fragUv).r; }
// returns 1 when this fragment is in front of the opaque scene (use as alpha mask), softened over soft metres
float depthVisible(vec2 fragUv, float fragRawDepth, float soft) {
  float zs = linearizeDepth(sceneDepthRaw(fragUv));
  float zf = linearizeDepth(fragRawDepth);
  return clamp((zs - zf) / max(soft, 1e-4), 0.0, 1.0);
}
`;

export const GLSL = {
  header,
  common,
  wind,
  light,
  swath,
  sceneDepth,
  terrain: GLSL_TERRAIN_HEIGHT,
  ground: GLSL_GROUND,
  /** everything most surface shaders want */
  standard: header + common + wind + light,
};
