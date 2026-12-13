// =====================================================================================================
// PARTICLES - airborne specks for THE EYE.  Everything is a pure function of film time + the camera pose:
// instanced billboards / cards whose positions are hashed from per-instance randoms inside camera-centred,
// world-anchored periodic volumes (no simulation, nothing to reset after a seek, zero per-frame CPU except uniforms).
//   KIND 0  pollen / dust motes   0.5-6 m from the lens, 1-8 mm, forward-scattering sparkle in the low sun, Brownian + wind drift
//   KIND 1  gnat swarms           dusk backlight (t < 60): dark specks with sparse glints, erratic flight in a few clouds
//   KIND 2  chaff / straw / husks / leaves   lit tumbling cards, wind (incl. the vortex) advected, amount ~ wind speed;
//                                 inside the eye they hang almost still and rise slowly
//   KIND 3  eye dust              t ~ 134-172: sparse suspended motes drifting up through the golden light (3-D volume)
//   KIND 4  fireflies             afterglow t > 205: a handful low over the wheat, warm pulsing
// Drawn in ctx.overlay (after the atmosphere): premultiplied blending, manual depth test through GLSL.sceneDepth.
//   public: new ParticlesModule(ctx); init(); update(state, dt); setQuality(q); dispose()
// =====================================================================================================
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { mulberry32, clamp } from '../core/math.js';

const sm = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// per-kind configuration. count = instances at density 1 (the buffers hold 1.5x), box = period of the world lattice (m),
// hmax = height range above the terrain, life = [min, max] seconds per respawn cycle, fade = [far0, far1, near0, near1] (m)
const KINDS = [
  { name: 'motes', count: 6000, box: 12, hmax: 6.0, life: [14, 26], fade: [3.6, 6.0, 0.25, 0.7], velK: 0.30, rise: 0.05, brown: 0.28, minPx: 3.4, gain: 7.0, soft: 0.06, order: 4 },
  { name: 'gnats', count: 700, box: 12, hmax: 0, life: [18, 40], fade: [3.2, 5.8, 0.3, 0.8], velK: 0, rise: 0, brown: 0, minPx: 2.4, gain: 1.0, soft: 0.06, order: 3 },
  { name: 'chaff', count: 1100, box: 60, hmax: 16, life: [2.6, 5.0], fade: [18, 30, 2.0, 5.0], velK: 1, rise: 0, brown: 0, minPx: 0.7, gain: 1.0, soft: 0.10, order: 5 },
  { name: 'eyedust', count: 3600, box: 44, hmax: 0, life: [30, 70], fade: [12, 21, 0.3, 0.9], velK: 0, rise: 0.10, brown: 0.35, minPx: 3.2, gain: 16.0, soft: 0.10, order: 4 },
  { name: 'fireflies', count: 220, box: 50, hmax: 0, life: [60, 60], fade: [16, 25, 0.5, 1.5], velK: 0, rise: 0, brown: 0, minPx: 2.4, gain: 1.0, soft: 0.10, order: 5 },
];

const VS = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.wind}
${GLSL.terrain}
uniform float uAct, uBox, uHmax, uVelK, uRise, uBrown, uMinPx, uShutter, uCalm;
uniform vec2 uLife;
uniform vec4 uFade;               // far fade start/end, near fade start/end (m)
attribute vec4 aR0, aR1;          // per-instance randoms in [0,1)
varying vec2 vQ;
varying vec3 vWp;
varying vec4 vP;                  // x = coverage*fade (alpha), y = glint / blink
varying vec3 vAlb;
varying vec3 vNrm;

vec2 wrapC(vec2 d, float L) { return d - L * floor(d / L + 0.5); }
vec3 wrapC3(vec3 d, float L) { return d - L * floor(d / L + 0.5); }
vec3 brownian(float t, vec4 r) {
  return vec3(sin(0.83 * t + r.x * 37.0) + 0.55 * sin(2.31 * t + r.y * 53.0) + 0.3 * sin(5.7 * t + r.z * 29.0),
              sin(0.67 * t + r.y * 41.0) + 0.5 * sin(1.97 * t + r.z * 61.0) + 0.3 * sin(4.9 * t + r.x * 23.0),
              sin(0.91 * t + r.z * 47.0) + 0.55 * sin(2.53 * t + r.x * 31.0) + 0.3 * sin(6.3 * t + r.y * 19.0)) * 0.55;
}
vec3 rotv(vec3 v, vec3 k, float c, float s) { return v * c + cross(k, v) * s + k * dot(k, v) * (1.0 - c); }
#define OFFSCREEN gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return;

void main() {
  vQ = position.xy;
  vAlb = vec3(1.0); vNrm = vec3(0.0, 1.0, 0.0); vP = vec4(0.0);
  float t = uTime;
  vec4 r0 = aR0, r1 = aR1;
  if (r1.w > uAct) { OFFSCREEN }                                  // the active fraction of the population
  float life = mix(uLife.x, uLife.y, r0.w);
  float tt = t + r1.x * 997.0;
  float cyc = floor(tt / life);
  float age = tt - cyc * life, u = age / life;
  vec3 rr = hash33(r0.xyz * 91.3 + cyc * vec3(1.37, 2.11, 0.53) + vec3(0.0, 0.0, r1.y * 13.0));
  float fade = smoothstep(0.0, 0.12, u) * (1.0 - smoothstep(0.88, 1.0, u));
  vec3 P = vec3(0.0), vel = vec3(0.0);
  float size = 0.004, glint = 1.0;
  vec2 xz = vec2(0.0);

#if KIND == 0
  vec2 xz0 = rr.xz * uBox;
  float h0 = 0.10 + rr.y * rr.y * uHmax;
  vec2 img = uCamPos.xz + wrapC(xz0 - uCamPos.xz, uBox);
  vec3 w = windAt(vec3(img.x, terrainHeight(img) + h0, img.y));
  vel = w * uVelK * (1.0 - uCalm) + vec3(0.0, uRise, 0.0);
  vec3 disp = vel * age + brownian(t, r0) * uBrown;
  xz = uCamPos.xz + wrapC(xz0 + disp.xz - uCamPos.xz, uBox);
  float gy = terrainHeight(xz);
  P = vec3(xz.x, max(gy + h0 + disp.y, gy + 0.03), xz.y);
  size = mix(0.0012, 0.0085, pow(r1.y, 2.5));
  glint = (0.35 + 0.65 * pow(0.5 + 0.5 * sin(TAU * mix(0.35, 1.6, r1.z) * t + r0.x * 50.0), 3.0)) * mix(0.35, 1.5, pow(r1.y, 1.5));
#elif KIND == 1
  float sw = floor(r1.z * 7.0);
  vec3 sc = hash33(vec3(sw * 17.31, 3.7, 9.1));
  vec2 sxz = sc.xz * uBox + vec2(sin(0.13 * t + sw * 2.0), cos(0.11 * t + sw * 3.0)) * 1.5;
  vec3 off = (rr - 0.5) * vec3(2.4, 1.5, 2.4);
  vec3 jig = vec3(sin(7.3 * t + r0.x * 60.0) + 0.6 * sin(13.1 * t + r0.y * 40.0), 0.7 * sin(8.9 * t + r0.y * 50.0) + 0.5 * sin(15.7 * t + r0.z * 35.0),
                  sin(6.1 * t + r0.z * 70.0) + 0.6 * sin(11.9 * t + r0.x * 45.0)) * 0.22;
  xz = uCamPos.xz + wrapC(sxz + off.xz + jig.xz - uCamPos.xz, uBox);
  float gy = terrainHeight(xz);
  P = vec3(xz.x, gy + 0.7 + sc.y * 2.0 + off.y + jig.y, xz.y);
  size = mix(0.002, 0.004, r1.y);
  glint = 0.2 + 0.8 * fract(sin(floor(t * 9.0 + r0.x * 50.0) * 12.9898 + r0.y * 78.2) * 43758.5);
#elif KIND == 3
  vec3 b0 = rr * uBox;
  vel = vec3(0.0, uRise, 0.0);
  vec3 disp = vel * age + brownian(t, r0) * uBrown;
  P = uCamPos + wrapC3(b0 + disp - uCamPos, uBox);
  size = mix(0.006, 0.030, pow(r1.y, 2.0));
  glint = 0.4 + 0.6 * pow(0.5 + 0.5 * sin(TAU * mix(0.15, 0.8, r1.z) * t + r0.x * 50.0), 3.0);
  fade *= smoothstep(0.0, 0.4, P.y - terrainHeight(P.xz));
#elif KIND == 4
  vec2 xz0 = rr.xz * uBox;
  vec3 path = vec3(sin(0.31 * t + r0.x * 40.0) * 2.2 + sin(0.77 * t + r0.y * 30.0) * 0.7, sin(0.43 * t + r0.y * 20.0) * 0.35,
                   cos(0.27 * t + r0.z * 50.0) * 2.2 + sin(0.69 * t + r0.x * 23.0) * 0.7);
  xz = uCamPos.xz + wrapC(xz0 + path.xz - uCamPos.xz, uBox);
  float gy = terrainHeight(xz);
  P = vec3(xz.x, gy + 0.5 + rr.y * 1.9 + path.y, xz.y);
  float ph = fract(0.38 * t * (0.85 + 0.3 * r1.y) + r0.w);
  glint = smoothstep(0.0, 0.07, ph) * (1.0 - smoothstep(0.10, 0.34, ph));
  size = 0.22;
  fade = 1.0;
#endif

#if KIND == 2
  // ---- chaff: straw sticks / husk flakes / leaves as tumbling cards, advected by windAt (two-stage midpoint)
  vec2 xz0 = rr.xz * uBox;
  float h0 = 0.25 + pow(rr.y, 1.6) * uHmax;
  vec2 img = uCamPos.xz + wrapC(xz0 - uCamPos.xz, uBox);
  vec3 p0 = vec3(img.x, terrainHeight(img) + h0, img.y);
  vec3 v1 = windAt(p0) * (1.0 - uCalm);
  vec3 v2 = windAt(p0 + v1 * age * 0.5) * (1.0 - uCalm);
  float sp = length(v2); if (sp > 32.0) v2 *= 32.0 / sp;
  vel = v2 * 0.92 + vec3(0.0, -0.35 * (1.0 - uCalm) + 0.10 * uCalm, 0.0);
  vec3 disp = vel * age + brownian(t, r0) * 0.15;
  xz = uCamPos.xz + wrapC(xz0 + disp.xz - uCamPos.xz, uBox);
  float gy = terrainHeight(xz);
  P = vec3(xz.x, max(gy + h0 + disp.y, gy + 0.05), xz.y);
  float dist2 = length(P - uCamPos);
  fade *= (1.0 - smoothstep(uFade.x, uFade.y, dist2)) * smoothstep(uFade.z, uFade.w, dist2);
  if (fade < 0.004) { OFFSCREEN }
  float ty = r1.z;
  vec2 hs; vec3 alb;
  if (ty < 0.50) { hs = vec2(mix(0.035, 0.075, r0.w), 0.0024); alb = mix(vec3(0.50, 0.34, 0.10), vec3(0.72, 0.55, 0.22), r1.y); }           // straw stick
  else if (ty < 0.65) { hs = vec2(mix(0.008, 0.017, r0.w)); alb = mix(vec3(0.40, 0.30, 0.13), vec3(0.62, 0.50, 0.24), r1.y); }                 // husk flake
  else { hs = vec2(mix(0.022, 0.045, r0.w), mix(0.012, 0.024, r0.w)); alb = mix(vec3(0.07, 0.10, 0.02), vec3(0.30, 0.20, 0.05), r1.y); }     // leaf
  hs *= mix(1.0, 0.6, uCalm);
  vec3 kax = normalize(hash33(rr * 71.0 + r1.xyz * 9.0) * 2.0 - 1.0 + vec3(0.0, 1e-3, 0.0));
  float om = mix(2.5, 11.0, r1.y) * (0.35 + 0.65 * smoothstep(0.0, 14.0, length(vel))) * (1.0 - 0.8 * uCalm);
  float th = om * age + TAU * r0.z;
  float ct = cos(th), st = sin(th);
  vec3 A = rotv(vec3(1.0, 0.0, 0.0), kax, ct, st), B = rotv(vec3(0.0, 0.0, 1.0), kax, ct, st);
  vec4 mv0 = viewMatrix * vec4(P, 1.0);
  float ppm = 0.5 * uResolution.y * projectionMatrix[1][1] / max(-mv0.z, 0.05);
  float minH = uMinPx * (uResolution.y / 540.0) / ppm;
  vec2 hu = max(hs, vec2(minH));
  float cov = (hs.x * hs.y) / (hu.x * hu.y);
  vec3 Pc = P + A * (vQ.x * hu.x) + B * (vQ.y * hu.y);
  Pc -= vel * uShutter * step(0.0, vQ.y);                           // motion streak
  vWp = Pc;
  vNrm = rotv(vec3(0.0, 1.0, 0.0), kax, ct, st);
  vAlb = alb;
  vP = vec4(cov * fade * step(-mv0.z, 1e5) * step(0.05, -mv0.z), 1.0, 0.0, 0.0);
  gl_Position = projectionMatrix * viewMatrix * vec4(Pc, 1.0);
#else
  float dist = length(P - uCamPos);
  fade *= (1.0 - smoothstep(uFade.x, uFade.y, dist)) * smoothstep(uFade.z, uFade.w, dist);
  if (fade < 0.004) { OFFSCREEN }
  vec4 mv = viewMatrix * vec4(P, 1.0);
  if (mv.z > -0.05) { OFFSCREEN }
  float ppm = 0.5 * uResolution.y * projectionMatrix[1][1] / (-mv.z);
  float ks = max(1.0, uMinPx * (uResolution.y / 540.0) / max(size * ppm, 1e-4));
  float rad = 0.5 * size * ks;
  float cover = 1.0 / (ks * ks);
  vec2 vv = (viewMatrix * vec4(vel, 0.0)).xy;
  float vl = length(vv);
  vec2 ax = mix(vec2(1.0, 0.0), vv / max(vl, 1e-3), step(1e-3, vl));
  float hx = rad + 0.5 * vl * uShutter;
  cover *= rad / hx;
  mv.xy += ax * (vQ.x * hx) + vec2(-ax.y, ax.x) * (vQ.y * rad);
  vWp = P;
  vP = vec4(cover * fade, glint, 0.0, 0.0);
  gl_Position = projectionMatrix * mv;
#endif
}
`;

const FS = /* glsl */ `
${GLSL.standard}
${GLSL.sceneDepth}
uniform float uGain, uSoft, uCalm;
varying vec2 vQ;
varying vec3 vWp;
varying vec4 vP;
varying vec3 vAlb;
varying vec3 vNrm;

void main() {
  float d2 = dot(vQ, vQ);
  float vis = depthVisible(gl_FragCoord.xy / uResolution, gl_FragCoord.z, uSoft);
  vec3 L = uSunDir;
  vec2 g = vWp.xz - L.xz * (vWp.y / max(L.y, 0.03));                 // the cloud-shadow map is ground referenced: follow the sun ray down
  float sunv = cloudShadowAt(vec3(g.x, 0.0, g.y));
#if KIND == 2
  vec3 V = normalize(uCamPos - vWp);
  vec3 N = normalize(vNrm); if (dot(N, V) < 0.0) N = -N;
  Surf s = defaultSurf();
  s.albedo = vAlb; s.N = N; s.V = V; s.P = vWp;
  s.rough = 0.7; s.spec = 0.06; s.trans = 0.45; s.shadow = mix(sunv, 1.0, 0.7 * uCalm); s.wet = uStormMisc.z * 0.5;
  vec3 col = shadeSurf(s);
  float a = vP.x * vis;
  gl_FragColor = vec4(col * a, a);
#else
  float win = 1.0 - smoothstep(0.7, 1.0, d2);
  vec3 rd = normalize(vWp - uCamPos);
  float cs = max(dot(rd, L), 0.0);
  float ph = 0.10 + 0.9 * pow(cs, 4.0) + 6.0 * pow(cs, 48.0);       // forward-scattering lobe: motes light up looking into the sun
  vec3 amb = mix(uAmbBottom, uAmbTop, 0.6) * uAmbIntensity;
  #if KIND == 4
    float core = exp(-d2 * 26.0), halo = exp(-d2 * 6.0) * 0.16;
    vec3 col = vec3(0.78, 1.0, 0.16) * (core * 14.0 + halo * 3.0) * vP.y;
    gl_FragColor = vec4(col * vP.x * vis * win, 0.0);
  #elif KIND == 1
    float cov = vP.x * exp(-d2 * 3.0) * win * vis;
    float gl = pow(vP.y, 6.0);
    vec3 glc = (uSunColor * sunv * ph + amb * 0.3) * gl * 0.9;
    gl_FragColor = vec4(glc * cov, cov * 0.75 * (1.0 - gl));
  #else
    float lit = mix(sunv, 1.0, 0.85 * uCalm);                          // inside the eye the golden light comes from everywhere above
    vec3 col = (uSunColor * lit * (ph + 0.22 * uCalm) + amb * 0.22 + uLightColor * uLightA.x * 0.45) * vec3(1.0, 0.88, 0.66) * vP.y * uGain;
    gl_FragColor = vec4(col * vP.x * exp(-d2 * 3.2) * win * vis, 0.0);
  #endif
#endif
}
`;

export class ParticlesModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.parts = [];
  }

  async init() {
    const ctx = this.ctx;
    const quad = new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3);
    const index = new THREE.BufferAttribute(new Uint16Array([0, 1, 2, 0, 2, 3]), 1);
    KINDS.forEach((cfg, kind) => {
      const maxN = Math.ceil(cfg.count * 1.5);
      const rnd = mulberry32(9100 + kind * 131);
      const r0 = new Float32Array(maxN * 4), r1 = new Float32Array(maxN * 4);
      for (let i = 0; i < maxN * 4; i++) { r0[i] = rnd(); r1[i] = rnd(); }
      const g = new THREE.InstancedBufferGeometry();
      g.setIndex(index);
      g.setAttribute('position', quad);
      g.setAttribute('aR0', new THREE.InstancedBufferAttribute(r0, 4));
      g.setAttribute('aR1', new THREE.InstancedBufferAttribute(r1, 4));
      g.instanceCount = cfg.count;
      g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
      const mat = new THREE.ShaderMaterial({
        defines: { KIND: kind },
        uniforms: ctx.uniforms({
          uAct: { value: 0 }, uCalm: { value: 0 }, uBox: { value: cfg.box }, uHmax: { value: cfg.hmax },
          uLife: { value: new THREE.Vector2(cfg.life[0], cfg.life[1]) }, uFade: { value: new THREE.Vector4(...cfg.fade) },
          uVelK: { value: cfg.velK }, uRise: { value: cfg.rise }, uBrown: { value: cfg.brown }, uMinPx: { value: cfg.minPx },
          uShutter: { value: 1 / 48 }, uGain: { value: cfg.gain }, uSoft: { value: cfg.soft },
        }),
        vertexShader: VS, fragmentShader: FS,
        transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide,
        blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
        blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
        blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = cfg.order;
      mesh.name = 'particles_' + cfg.name;
      mesh.visible = false;
      this.group.add(mesh);
      this.parts.push({ cfg, mesh, mat, geo: g, maxN });
    });
    this.group.frustumCulled = false;
    ctx.overlay.add(this.group);
    this.setQuality(ctx.quality);
  }

  setQuality(q) {
    const d = clamp((q && q.density) || 1, 0.25, 1.5);
    for (const p of this.parts) p.geo.instanceCount = Math.max(8, Math.min(p.maxN, Math.round(p.cfg.count * d)));
  }

  // activity (0..1 fraction of each population that is alive) as a function of the film state
  update(state) {
    if (!this.parts.length) return;
    const t = state.t, wind = state.wind.speed, rain = state.storm.rain.here, eye = state.storm.eye.amount, wet = state.ground.wet;
    const calm = sm(0.05, 0.9, eye);
    const windAct = sm(4.5, 16, wind);
    const act = [
      (1 - 0.85 * sm(0.05, 0.7, rain)) * (1 - 0.6 * sm(8, 22, wind)) * (1 - 0.8 * wet) * (1 - calm),   // pollen / dust motes
      (1 - sm(38, 72, t)) * (1 - 0.8 * sm(5, 10, wind)),                                                // gnats (dusk, calm)
      Math.max(windAct * (1 - calm), 0.10 * calm),                                                      // chaff / straw / leaves
      sm(0.15, 0.8, eye),                                                                               // eye dust
      sm(204, 214, t) * (1 - sm(236.5, 239.5, t)),                                                      // fireflies
    ];
    this.parts.forEach((p, i) => {
      p.mat.uniforms.uAct.value = act[i];
      p.mat.uniforms.uCalm.value = calm;
      p.mesh.visible = act[i] > 0.004;
    });
  }

  dispose() {
    for (const p of this.parts) { p.geo.dispose(); p.mat.dispose(); this.group.remove(p.mesh); }
    this.ctx.overlay.remove(this.group);
    this.parts.length = 0;
  }
}
