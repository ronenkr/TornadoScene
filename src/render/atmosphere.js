// BASELINE atmosphere: sky gradient + sun + haze fog + a crude placeholder storm mass.
// This file implements the interface that the full volumetric storm renderer must also implement:
//
//   class Atmosphere {
//     constructor(ctx)            ctx = pipeline context (renderer, U shared uniforms, quality...)
//     async init()                allocate/generate (call ctx.progress(frac,label) for long work)
//     resize(w, h)                internal render size in pixels (full-res of the scene RT)
//     setQuality(q)               q = ctx.quality object
//     prepare(state)              before the scene pass: update cloud-shadow map (ctx.U.uCloudShadow) etc.
//     render(renderer, state, camera, sceneRT, outRT)   composite scene + atmosphere into outRT (HDR)
//   }
//
// `outRT` receives: scene * transmittance + in-scattered light (sky, clouds, funnel, rain, fog).
import * as THREE from 'three';
import { FullscreenPass, FS_VERT } from './post.js';
import { GLSL } from './shaderlib.js';

const FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
uniform sampler2D tScene;
uniform sampler2D tDepth;
uniform mat4 uInvViewProj;
uniform vec3 uCamFwd;
uniform vec2 uNearFar;
uniform vec3 uSunDir;
uniform vec3 uSkyZenith, uSkyHorizon, uSkyGlow;
uniform float uSunDisc, uStars;
uniform vec3 uFogColor;
uniform float uFogDensity, uFogFalloff;
uniform vec4 uStormA;          // center.x, center.z, intensity, growth
uniform vec3 uStormDir;        // unit horizontal direction from camera-ish to storm (for placeholder)
varying vec2 vUv;

float linZ(float d) { return (uNearFar.x * uNearFar.y) / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); }

vec3 skyColor(vec3 rd) {
  float h = max(rd.y, 0.0);
  float mu = max(dot(rd, uSunDir), 0.0);
  vec3 col = mix(uSkyHorizon, uSkyZenith, pow(h, 0.42));
  col += uSkyGlow * (pow(mu, 5.0) * 0.45 + pow(mu, 48.0) * 1.2);
  float disc = smoothstep(0.99985, 0.99996, mu);
  col += uSkyGlow * 60.0 * disc * uSunDisc;
  if (rd.y < 0.0) col = mix(col, uFogColor, 0.8);
  return col;
}

void main() {
  vec2 ndc = vUv * 2.0 - 1.0;
  vec4 wp = uInvViewProj * vec4(ndc, 1.0, 1.0);
  vec3 rd = normalize(wp.xyz / wp.w - uCamPos);
  float d = texture2D(tDepth, vUv).r;
  vec3 scene = texture2D(tScene, vUv).rgb;
  vec3 col;
  if (d >= 0.99999) {
    col = skyColor(rd);
    // placeholder storm mass in the direction of the storm: dark fbm cloud wall
    vec3 sd = normalize(vec3(uStormDir.x, 0.0, uStormDir.z));
    float az = dot(normalize(vec3(rd.x, 0.0, rd.z) + 1e-4), sd);
    float elevMask = smoothstep(0.55, 0.0, rd.y) * smoothstep(-0.02, 0.03, rd.y);
    float body = smoothstep(0.55, 0.95, az) * elevMask * uStormA.z;
    float n = fbm(vec2(atan(rd.x, rd.z) * 9.0, rd.y * 14.0) + uTime * 0.02);
    float dens = clamp((body * 1.6 - 0.25) + (n - 0.5) * 0.9 * body, 0.0, 1.0);
    vec3 cloudCol = mix(vec3(0.015, 0.02, 0.03), vec3(0.35, 0.28, 0.22) * (0.3 + 0.7 * pow(max(dot(rd, uSunDir), 0.0), 3.0)), n * n);
    col = mix(col, cloudCol, dens);
  } else {
    float z = linZ(d);
    float dist = z / max(dot(rd, uCamFwd), 1e-3);
    float hAvg = max(uCamPos.y + rd.y * dist * 0.5, 0.0);
    float f = 1.0 - exp(-uFogDensity * dist * exp(-hAvg * uFogFalloff));
    vec3 fogCol = uFogColor + uSkyGlow * pow(max(dot(rd, uSunDir), 0.0), 6.0) * 0.35;
    col = mix(scene, fogCol, clamp(f, 0.0, 1.0));
  }
  gl_FragColor = vec4(col, 1.0);
}
`;

export class Atmosphere {
  constructor(ctx) {
    this.ctx = ctx;
    this.u = {
      tScene: { value: null }, tDepth: { value: null },
      uInvViewProj: { value: new THREE.Matrix4() },
      uCamFwd: { value: new THREE.Vector3() },
      uNearFar: { value: new THREE.Vector2(0.2, 60000) },
      uSkyZenith: { value: new THREE.Vector3() }, uSkyHorizon: { value: new THREE.Vector3() }, uSkyGlow: { value: new THREE.Vector3() },
      uSunDisc: { value: 1 }, uStars: { value: 0 },
      uFogColor: { value: new THREE.Vector3() }, uFogDensity: { value: 1e-4 }, uFogFalloff: { value: 1 / 600 },
      uStormA: { value: new THREE.Vector4() }, uStormDir: { value: new THREE.Vector3(0.36, 0, -0.93) },
      ...ctx.U,
    };
    this.pass = null;
  }
  async init() {
    const mat = new THREE.ShaderMaterial({
      uniforms: this.u, vertexShader: FS_VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false,
    });
    this.pass = new FullscreenPass(mat);
    // cloud shadow map: fully lit for the baseline
    const white = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    white.needsUpdate = true;
    this.ctx.U.uCloudShadow.value = white;
  }
  resize() {}
  setQuality() {}
  prepare() {}
  render(renderer, state, camera, sceneRT, outRT) {
    const u = this.u;
    u.tScene.value = sceneRT.texture;
    u.tDepth.value = sceneRT.depthTexture;
    camera.updateMatrixWorld();
    u.uInvViewProj.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    camera.getWorldDirection(u.uCamFwd.value);
    u.uNearFar.value.set(camera.near, camera.far);
    u.uSkyZenith.value.set(state.sky.zenith.r, state.sky.zenith.g, state.sky.zenith.b);
    u.uSkyHorizon.value.set(state.sky.horizon.r, state.sky.horizon.g, state.sky.horizon.b);
    u.uSkyGlow.value.set(state.sky.glow.r, state.sky.glow.g, state.sky.glow.b);
    u.uSunDisc.value = state.sun.disc;
    u.uFogColor.value.set(state.fog.color.r, state.fog.color.g, state.fog.color.b);
    u.uFogDensity.value = state.fog.density;
    u.uFogFalloff.value = state.fog.heightFalloff;
    u.uStormA.value.set(state.storm.center.x, state.storm.center.z, state.storm.intensity, state.storm.growth);
    const dx = state.storm.center.x - camera.position.x, dz = state.storm.center.z - camera.position.z;
    const l = Math.hypot(dx, dz) || 1;
    u.uStormDir.value.set(dx / l, 0, dz / l);
    this.pass.render(renderer, outRT);
  }
}
