// Post-processing shaders & helpers: bloom (dual filter), depth-of-field, filmic tonemap + grade.
import * as THREE from 'three';

export const FS_VERT = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** One big triangle covering the screen (avoids the diagonal seam of a quad). */
export function makeFullscreenGeometry() {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

export class FullscreenPass {
  constructor(material) {
    this.material = material;
    this.mesh = new THREE.Mesh(FullscreenPass.geometry || (FullscreenPass.geometry = makeFullscreenGeometry()), material);
    this.mesh.frustumCulled = false;
    this.scene = new THREE.Scene();
    this.scene.add(this.mesh);
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }
  render(renderer, target) {
    renderer.setRenderTarget(target);
    renderer.render(this.scene, this.camera);
  }
}

// ---------------------------------------------------------------------------------------------------
// Bloom (physically-motivated dual filter, as in "Next Generation Post Processing in Call of Duty")
// ---------------------------------------------------------------------------------------------------
export const BLOOM_DOWN = /* glsl */ `
uniform sampler2D tInput;
uniform vec2 uTexel;       // 1/size of the INPUT texture
uniform float uKaris;      // 1 on the first downsample (firefly suppression)
varying vec2 vUv;
vec3 fetch(vec2 uv) { return texture2D(tInput, uv).rgb; }
float karis(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722))); }
void main() {
  vec2 t = uTexel;
  vec3 a = fetch(vUv + t * vec2(-2, 2)), b = fetch(vUv + t * vec2(0, 2)), c = fetch(vUv + t * vec2(2, 2));
  vec3 d = fetch(vUv + t * vec2(-2, 0)), e = fetch(vUv), f = fetch(vUv + t * vec2(2, 0));
  vec3 g = fetch(vUv + t * vec2(-2, -2)), h = fetch(vUv + t * vec2(0, -2)), i = fetch(vUv + t * vec2(2, -2));
  vec3 j = fetch(vUv + t * vec2(-1, 1)), k = fetch(vUv + t * vec2(1, 1));
  vec3 l = fetch(vUv + t * vec2(-1, -1)), m = fetch(vUv + t * vec2(1, -1));
  vec3 col;
  if (uKaris > 0.5) {
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    col = g0 * karis(g0) * 0.125 + g1 * karis(g1) * 0.125 + g2 * karis(g2) * 0.125 + g3 * karis(g3) * 0.125 + g4 * karis(g4) * 0.5;
    col /= (karis(g0) * 0.125 + karis(g1) * 0.125 + karis(g2) * 0.125 + karis(g3) * 0.125 + karis(g4) * 0.5);
  } else {
    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

export const BLOOM_UP = /* glsl */ `
uniform sampler2D tLow;    // smaller (blurrier) level
uniform sampler2D tHigh;   // current level (from downsample chain)
uniform vec2 uTexel;       // 1/size of tLow
uniform float uWeight;
varying vec2 vUv;
void main() {
  vec2 t = uTexel * 1.0;
  vec3 s = texture2D(tLow, vUv + t * vec2(-1, 1)).rgb + texture2D(tLow, vUv + t * vec2(0, 1)).rgb * 2.0 + texture2D(tLow, vUv + t * vec2(1, 1)).rgb
         + texture2D(tLow, vUv + t * vec2(-1, 0)).rgb * 2.0 + texture2D(tLow, vUv).rgb * 4.0 + texture2D(tLow, vUv + t * vec2(1, 0)).rgb * 2.0
         + texture2D(tLow, vUv + t * vec2(-1, -1)).rgb + texture2D(tLow, vUv + t * vec2(0, -1)).rgb * 2.0 + texture2D(tLow, vUv + t * vec2(1, -1)).rgb;
  s /= 16.0;
  gl_FragColor = vec4(texture2D(tHigh, vUv).rgb + s * uWeight, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------
// Depth of field (gather, golden-angle spiral, CoC from thin-lens, depth-aware weights)
// ---------------------------------------------------------------------------------------------------
export const DOF_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tDepth;
uniform vec2 uTexel;
uniform float uNear, uFar;
uniform float uFocus;        // metres
uniform float uAperture;     // 0..1
uniform float uMaxRadius;    // max blur radius in pixels (scaled to resolution)
varying vec2 vUv;
float linZ(float d) { return (uNear * uFar) / (uFar - d * (uFar - uNear)); }
float cocOf(vec2 uv) {
  float d = texture2D(tDepth, uv).r;
  float z = d >= 0.99999 ? uFar : linZ(d);
  float c = abs(1.0 / uFocus - 1.0 / z) * uFocus;       // 0 at focus .. 1 at infinity (for z>>focus)
  c = z < uFocus ? min(c, 1.6) : min(c, 1.0);
  return c * uAperture;
}
void main() {
  vec4 center = texture2D(tColor, vUv);
  float coc = cocOf(vUv);
  float rad = coc * uMaxRadius;
  if (rad < 0.6) { gl_FragColor = center; return; }
  const int N = 28;
  vec3 acc = center.rgb; float wsum = 1.0;
  float ang = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  for (int i = 0; i < N; i++) {
    float fi = (float(i) + 0.5) / float(N);
    float r = sqrt(fi) * rad;
    float a = ang + float(i) * 2.39996323;
    vec2 off = vec2(cos(a), sin(a)) * r;
    vec2 uv = vUv + off * uTexel;
    float cs = cocOf(uv) * uMaxRadius;
    // sample contributes if its own blur circle reaches us (prevents sharp objects bleeding into blur),
    // but background samples behind a sharp centre are limited by the centre's coc
    float w = smoothstep(r - 1.0, r + 1.0, max(cs, rad * 0.35));
    vec3 s = texture2D(tColor, uv).rgb;
    // bokeh highlight emphasis
    float lum = dot(s, vec3(0.2126, 0.7152, 0.0722));
    w *= 1.0 + min(lum, 12.0) * 0.06;
    acc += s * w; wsum += w;
  }
  gl_FragColor = vec4(acc / wsum, 1.0);
}
`;

// ---------------------------------------------------------------------------------------------------
// Final: chromatic aberration, bloom add, exposure, ACES (Stephen Hill fit), grade, vignette, grain, dither, sRGB
// ---------------------------------------------------------------------------------------------------
export const FINAL_FRAG = /* glsl */ `
uniform sampler2D tColor;
uniform sampler2D tBloom;
uniform float uExposure, uBloom, uVignette, uGrain, uSaturation, uContrast, uAberration, uFade, uWhiteout, uTime, uLensDirt;
uniform vec3 uShadowTint, uHighlightTint;
uniform vec2 uRes;
uniform vec2 uSunUv;         // screen uv of sun (for glare), may be off-screen
uniform float uSunGlare;     // 0..1 how visible the sun is
varying vec2 vUv;

vec3 RRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 ACESFilmic(vec3 c) {
  // sRGB -> AP1-ish input matrix, RRT+ODT fit, output matrix (Stephen Hill)
  const mat3 ACESIn = mat3(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
  const mat3 ACESOut = mat3(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
  c = ACESIn * c;
  c = RRTAndODTFit(c);
  c = ACESOut * c;
  return clamp(c, 0.0, 1.0);
}
vec3 toSRGB(vec3 c) {
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(lo, hi, step(vec3(0.0031308), c));
}
float hash12(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * .1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

void main() {
  vec2 uv = vUv;
  vec2 cc = uv - 0.5;
  float r2 = dot(cc, cc);
  // chromatic aberration (radial, grows toward corners)
  vec2 shift = cc * r2 * uAberration * 0.035;
  vec3 col;
  col.r = texture2D(tColor, uv - shift).r;
  col.g = texture2D(tColor, uv).g;
  col.b = texture2D(tColor, uv + shift).b;
  vec3 bloom = texture2D(tBloom, uv).rgb;
  col += bloom * uBloom;
  // soft sun glare / lens veil
  if (uSunGlare > 0.0) {
    float d = length((uv - uSunUv) * vec2(uRes.x / uRes.y, 1.0));
    col += vec3(1.0, 0.72, 0.42) * uSunGlare * uLensDirt * (0.18 / (1.0 + d * d * 18.0));
  }
  col *= uExposure;
  col = ACESFilmic(col);
  // grade: split tone + saturation + contrast
  float l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col *= mix(uShadowTint, uHighlightTint, smoothstep(0.0, 0.8, l));
  l = dot(col, vec3(0.2126, 0.7152, 0.0722));
  col = mix(vec3(l), col, uSaturation);
  col = (col - 0.18) * uContrast + 0.18;
  col = max(col, 0.0);
  // vignette
  float vig = 1.0 - uVignette * smoothstep(0.15, 0.85, r2 * 2.2);
  col *= vig;
  col += vec3(uWhiteout);
  col = toSRGB(clamp(col, 0.0, 1.0));
  // film grain (luma-weighted) + triangular dither
  float g = hash12(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0) + hash12(gl_FragCoord.xy * 1.37 + fract(uTime * 3.17) * 71.0) - 1.0;
  col += g * uGrain * (0.35 + 0.65 * (1.0 - l)) ;
  col += (hash12(gl_FragCoord.xy + 0.5) - 0.5) / 255.0;
  col *= (1.0 - uFade);
  gl_FragColor = vec4(col, 1.0);
}
`;
