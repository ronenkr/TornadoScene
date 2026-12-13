// DebrisModule - near-field storm debris orbiting in the vortex wall.
//
// Everything is GPU-side and a pure function of film time: per-kind InstancedBufferGeometry whose instances only carry random
// numbers; the vertex shader reconstructs position / spin / motion blur from
//   * an "orbit table" (RGBA32F texture, built at init from the film timeline): for 48 radial slots x 1024 time samples it stores the
//     time-integrated orbital phase (so seeks are exact), the slot radius and the tangential speed - all derived from the SAME
//     vortexProfile as windAt() in GLSL.wind - plus rows with the funnel axis / width / eye / height / lean over time;
//   * per-instance life cycles (spawn at the ground inside the wall, spiral up to ~300 m, fade), tumbling, ejection on tangents.
// CPU per frame: a few uniforms + instanceCount per kind.
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { createTimeline, DURATION } from '../core/timeline.js';
import { createState } from '../core/state.js';
import { PROP_SURF } from './props_geo.js';
import { KINDS, buildKindGeometry } from './props_debris.js';

const J = 48;            // radial slots
const K = 1024;          // time samples over [0, DURATION]
const N_MAX = 30000;     // instance budget at density 1.5 (ultra); 'high' (1.0) = 20k

const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
// identical to vortexProfile() in render/shaderlib.js (GLSL.wind)
function vortexProfile(r, rEye, rWall) {
  const rPeak = rEye + (rWall - rEye) * 0.65;
  const core = sstep(rEye * 0.55, rPeak, r);
  const outer = Math.pow(rPeak / Math.max(r, rPeak), 0.75);
  return core * outer;
}
const slotRadius = (u, W, E) => E * 0.9 + (W * 1.3 - E * 0.9) * Math.pow(u, 1.6);   // denser at the inner wall, thinning out into the dust sheath

/** Orbit table: data[(row*K + k)*4 + c]. rows 0..J-1 = slots (theta, r, vt, w), row J = (axisX, axisZ, W, E), row J+1 = (H, leanX, leanZ, amount). */
function buildOrbitTable() {
  const tl = createTimeline(), st = createState();
  const dt = DURATION / (K - 1);
  const data = new Float32Array(K * (J + 3) * 4);
  const par = [];
  for (let k = 0; k < K; k++) {
    tl.evaluate(k * dt, st);
    const f = st.storm.funnel;
    const amount = f.debris * sstep(0.5, 0.95, f.touch);
    par.push({ ax: f.pos.x, az: f.pos.z, W: f.width, E: f.eyeR, H: f.height, lx: f.lean.x, lz: f.lean.y, vmax: f.vmax, amount, touch: f.touch });
  }
  for (let j = 0; j < J; j++) {
    const u = j / (J - 1);
    let theta = 0, wPrev = 0;
    for (let k = 0; k < K; k++) {
      const p = par[k];
      const E = Math.max(p.E, 1), W = Math.max(p.W, E + 1);
      const r = slotRadius(u, p.W, p.E);
      const vt = 0.92 * p.vmax * vortexProfile(Math.max(r, 1e-3), E, W);
      const w = vt / Math.max(r, 1);
      if (k > 0) theta += 0.5 * (wPrev + w) * dt;
      wPrev = w;
      const o = (j * K + k) * 4;
      data[o] = theta; data[o + 1] = r; data[o + 2] = vt; data[o + 3] = w;
    }
  }
  for (let k = 0; k < K; k++) {
    const p = par[k];
    let o = (J * K + k) * 4;
    data[o] = p.ax; data[o + 1] = p.az; data[o + 2] = p.W; data[o + 3] = p.E;
    o = ((J + 1) * K + k) * 4;
    data[o] = p.H; data[o + 1] = p.lx; data[o + 2] = p.lz; data[o + 3] = p.amount;
    o = ((J + 2) * K + k) * 4;
    data[o] = p.vmax; data[o + 1] = p.touch;
  }
  const tex = new THREE.DataTexture(data, K, J + 3, THREE.RGBAFormat, THREE.FloatType);
  tex.minFilter = THREE.NearestFilter; tex.magFilter = THREE.NearestFilter; tex.generateMipmaps = false;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping; tex.colorSpace = THREE.NoColorSpace; tex.needsUpdate = true;
  return { tex, par };
}

// ------------------------------------------------------------------------------------------------------------------------
const VERT = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.terrain}
uniform sampler2D uOrbit;
uniform vec4 uTab;      // x (K-1)/duration, y K, z J, w -
uniform vec4 uD;        // x active amount, y shutter (s), z eject fraction, w min pixels
uniform vec4 uK;        // size, align, tumble, heavy
uniform vec4 uK2;       // bound, -, -, -
uniform vec4 uSubj;     // subject position
uniform sampler2D uCloudShadow;
uniform vec4 uCloudShadowRect;
uniform vec3 uSunDir;

attribute vec3 aCol; attribute vec4 aInfo; attribute vec2 aUv;
attribute vec4 aR1; attribute vec4 aR2; attribute vec4 aR3; attribute vec4 aR4;

varying vec3 vW; varying vec3 vN; varying vec3 vCol; varying vec4 vInfo; varying vec2 vUv; varying vec4 vMisc;

vec4 orbRow(float tt, int row) {
  float f = clamp(tt * uTab.x, 0.0, uTab.y - 1.001);
  int k = int(f); float fr = f - float(k);
  return mix(texelFetch(uOrbit, ivec2(k, row), 0), texelFetch(uOrbit, ivec2(k + 1, row), 0), fr);
}
vec4 orbSlot(float u, float tt) {
  float f = clamp(tt * uTab.x, 0.0, uTab.y - 1.001);
  int k = int(f); float fr = f - float(k);
  float uf = u * (uTab.z - 1.0);
  int j = int(min(uf, uTab.z - 1.001)); float fu = uf - float(j);
  vec4 a = mix(texelFetch(uOrbit, ivec2(k, j), 0), texelFetch(uOrbit, ivec2(k + 1, j), 0), fr);
  vec4 b = mix(texelFetch(uOrbit, ivec2(k, j + 1), 0), texelFetch(uOrbit, ivec2(k + 1, j + 1), 0), fr);
  return mix(a, b, fu);
}
mat3 rotAA(vec3 ax, float ang) {
  float c = cos(ang), s = sin(ang), k = 1.0 - c;
  return mat3(ax.x * ax.x * k + c,        ax.x * ax.y * k + ax.z * s, ax.x * ax.z * k - ax.y * s,
              ax.x * ax.y * k - ax.z * s, ax.y * ax.y * k + c,        ax.y * ax.z * k + ax.x * s,
              ax.x * ax.z * k + ax.y * s, ax.y * ax.z * k - ax.x * s, ax.z * ax.z * k + c);
}
mat3 rotY(float a) { float c = cos(a), s = sin(a); return mat3(c, 0.0, -s, 0.0, 1.0, 0.0, s, 0.0, c); }

// state of this instance at film time tt: centre P, orientation R, life factor, ground height under it
void itemAt(float tt, out vec3 P, out mat3 R, out float life, out float gyo) {
  int rowG = int(uTab.z);
  float T = mix(7.0, 24.0, aR2.x);
  float a = tt + aR2.y * T;
  float cyc = floor(a / T);
  float ph = a / T - cyc;
  vec3 hc = hash31(aR1.y * 977.0 + cyc * 13.37 + aR4.w * 311.0);
  float ej = step(aR2.w, uD.z);
  float phE = 0.30 + 0.5 * aR2.w / max(uD.z, 1e-3);
  bool ejected = ej > 0.5 && ph > phE;
  float phEff = ejected ? phE : ph;
  float tEff = ejected ? tt - (ph - phE) * T : tt;

  float ytop = uK.w * (6.0 + 300.0 * pow(hc.y, 2.4));
  float y = ytop * pow(phEff, 1.45);
  vec4 g0 = orbRow(tEff, rowG);        // axis.x, axis.z, W, E
  vec4 g1 = orbRow(tEff, rowG + 1);    // H, lean.x, lean.z, amount
  vec4 sl = orbSlot(aR1.x, tEff);      // theta, r, vt, w
  float s = clamp(y / max(g1.x, 100.0), 0.0, 1.0);
  float widen = 1.0 + 1.1 * pow(s, 1.3);
  float th = hc.x * TAU + sl.x;
  vec2 dir = vec2(cos(th), -sin(th));
  vec2 tang = vec2(-sin(th), -cos(th)); // counter-clockwise flow direction (seen from above, north up)
  float rr = sl.y * widen * (0.9 + 0.2 * hc.z);
  vec2 xz = g0.xy + g1.yz * pow(s, 1.6) + dir * rr;
  float lift = uK2.x * 0.55;
  float gy = terrainHeight(xz);
  vec3 Pc = vec3(xz.x, gy + lift + y, xz.y);
  life = smoothstep(0.0, 0.06, ph) * (1.0 - smoothstep(0.90, 1.0, ph));

  if (ejected) {
    float tau = tt - tEff;
    vec4 ga = orbRow(tEff + 0.3, rowG), gb = orbRow(tEff - 0.3, rowG);
    vec2 axv = (ga.xy - gb.xy) / 0.6;
    float climb = 1.45 * ytop * pow(max(phEff, 1e-3), 0.45) / T;
    float vt = sl.z;
    vec2 v0 = tang * vt * 0.95 + dir * vt * (0.25 + 0.5 * hc.z) + axv;
    float kd = 0.10;
    vec2 xz2 = xz + v0 * (1.0 - exp(-kd * tau)) / kd;
    float vy0 = climb + 4.0 + 10.0 * hc.y;
    float yy = Pc.y + vy0 * tau - 4.905 * tau * tau;
    float gy2 = terrainHeight(xz2) + lift;
    Pc = vec3(xz2.x, max(yy, gy2), xz2.y);
    gy = gy2 - lift;
    life = smoothstep(0.0, 0.06, ph) * smoothstep(0.0, 2.5, yy - gy2);
  }
  P = Pc; gyo = gy;

  float yaw = uK.y * (th + 1.5708) + (1.0 - uK.y) * (aR4.z * TAU) + (hc.z - 0.5) * 0.7 * uK.y;
  float rate = uK.z * mix(0.6, 2.6, aR3.w);
  float beta = rate * a + hc.y * TAU;
  vec3 ax = normalize(aR3.xyz + vec3(1e-3));
  R = rotY(yaw) * rotAA(ax, beta);
}

void main() {
  float act = smoothstep(aR1.w - 0.012, aR1.w, uD.x);
  if (act <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float hs = uD.y * 0.5;
  float sc = mix(0.7, 1.35, aR1.z);
  float bound = uK2.x * sc;
  vec3 P0, P1; mat3 R0, R1; float l0, l1, gy0, gy1;
  itemAt(uTime - hs, P0, R0, l0, gy0);
  // early-out: most of the 20k instances are outside the view; their whole body lives within bound * grow of the centre
  float dC0 = length(P0 - uCamPos);
  float ppm0 = projectionMatrix[1][1] * 0.5 * uResolution.y / max(dC0, 0.5);
  float gr0 = clamp(uD.w / max(uK.x * sc * ppm0, 1e-4), 1.0, 7.0);
  float mg = bound * gr0 * 1.5 + 3.5;
  vec4 cc = projectionMatrix * (viewMatrix * vec4(P0, 1.0));
  if (cc.w < -mg || abs(cc.x) > cc.w + mg * projectionMatrix[0][0] || abs(cc.y) > cc.w + mg * projectionMatrix[1][1]) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  itemAt(uTime + hs, P1, R1, l1, gy1);
  // motion blur: smear at most ~2 body lengths (a tyre 15 m away must not become a 2 m ghost loop)
  float L0 = max(uK.x * sc * gr0, 0.05);
  vec3 dP = P1 - P0;
  P1 = P0 + dP * min(1.0, 2.2 * L0 / max(length(dP), 1e-4));
  vec3 Pm = 0.5 * (P0 + P1);
  float dCam = length(Pm - uCamPos);
  float pxPerM = projectionMatrix[1][1] * 0.5 * uResolution.y / max(dCam, 0.5);
  float sizePx = uK.x * sc * pxPerM;
  float grow = clamp(uD.w / max(sizePx, 1e-4), 1.0, 7.0);
  float vis = act * 0.5 * (l0 + l1);
  vis *= sstep(4.0, 18.0, dCam - bound);   // nothing big tumbles within ~15 m of the lens (a flat sheet filling 20% of the frame looks CG)
  vis *= sstep(1.0, 3.5, length(Pm - vec3(uSubj.x, uSubj.y + 0.9, uSubj.z)) - bound);
  vis /= pow(grow, 0.7);

  vec3 lp = position * sc * grow;
  if (aInfo.z > 0.5) { // cloth flutter
    lp.y += 0.09 * sc * sin(uTime * 13.0 + lp.x * 5.0 + lp.z * 4.0 + aR4.y * 20.0) + 0.04 * sc * sin(uTime * 23.0 + lp.z * 9.0);
  }
  vec3 rl0 = R0 * lp, rl1 = R1 * lp;
  vec3 dm = P1 - P0; float sp = length(dm); dm = sp > 1e-4 ? dm / sp : vec3(1.0, 0.0, 0.0);
  float lead = step(0.0, dot(0.5 * (rl0 + rl1), dm));
  vec3 w0 = P0 + rl0, w1 = P1 + rl1;
  vec3 wp = mix(w0, w1, lead);
  float L = max(uK.x * sc * grow, 0.05);
  vis *= pow(L / (L + length(w1 - w0)), 0.6);

  // sun visibility: cloud shadow evaluated at the ground point on the same sun ray
  float alt = max(Pm.y - 0.5 * (gy0 + gy1), 0.0);
  vec2 gq = Pm.xz - uSunDir.xz / max(uSunDir.y, 0.04) * alt;
  vec2 cuv = (gq - uCloudShadowRect.xy) / uCloudShadowRect.zw;
  float sunVis = 1.0;
  if (cuv.x > 0.0 && cuv.y > 0.0 && cuv.x < 1.0 && cuv.y < 1.0) sunVis = texture2D(uCloudShadow, cuv).r;

  vW = wp;
  vN = normalize(R0 * normal);
  vCol = aCol; vInfo = aInfo; vUv = aUv;
  vMisc = vec4(vis, sunVis, aR4.y, aR4.x);
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

const FRAG = /* glsl */ `
${GLSL.standard}
${PROP_SURF}
uniform vec4 uK;
uniform vec4 uD;
varying vec3 vW; varying vec3 vN; varying vec3 vCol; varying vec4 vInfo; varying vec2 vUv; varying vec4 vMisc;

void main() {
  #ifdef A2C
    if (vMisc.x < 0.02) discard;
  #else
    float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    if (vMisc.x <= ign) discard;
  #endif
  Surf s = defaultSurf();
  vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0)); if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCamPos - vW);
  float tint = 0.8 + 0.4 * vMisc.w;
  int mat = int(vInfo.w + 0.5);
  propSurf(s, mat, vCol * tint, vUv, vW, 4.0, vMisc.z);
  // storm debris is dust-caked and weathered: pull the palette towards grey-brown so it reads as silhouettes, not confetti
  float lum = dot(s.albedo, vec3(0.3, 0.59, 0.11));
  s.albedo = mix(vec3(lum), s.albedo, 0.62) * 0.82;
  s.rough = min(s.rough, vInfo.x); s.spec = max(s.spec, vInfo.y);
  s.N = N; s.V = V; s.P = vW; s.ao = 1.0;
  s.shadow = vMisc.y;
  vec3 col = shadeSurf(s);
  col = mix(vec3(dot(col, vec3(0.3, 0.59, 0.11))), col, 0.7);
  // golden light from the open top of the eye
  float eye = uStormMisc.x;
  float up = 0.5 + 0.5 * N.y;
  col += s.albedo * vec3(1.0, 0.64, 0.30) * eye * 0.5 * (0.25 + 0.75 * up * up);
  col += propRim(s.albedo, N, V);
  // metal glints
  if (mat == 3) {
    vec3 H = normalize(uSunDir + V);
    col += uSunColor * vMisc.y * pow(max(dot(N, H), 0.0), 60.0) * 0.9;
  }
  if (!(col.r >= 0.0 && col.g >= 0.0 && col.b >= 0.0)) col = vec3(0.0);
  #ifdef A2C
    gl_FragColor = vec4(col, clamp(vMisc.x, 0.0, 1.0));
  #else
    gl_FragColor = vec4(col, 1.0);
  #endif
}`;

// ------------------------------------------------------------------------------------------------------------------------
export class DebrisModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.items = [];
    this.amount = 0;
  }

  async init() {
    const ctx = this.ctx;
    const { tex } = buildOrbitTable();
    this.tex = tex;
    this.a2c = !!(ctx.quality && ctx.quality.msaa >= 2);     // alpha-to-coverage needs the MSAA scene target; otherwise dithered discard
    this.shared = {
      uOrbit: { value: tex },
      uTab: { value: new THREE.Vector4((K - 1) / DURATION, K, J, 0) },
      uD: { value: new THREE.Vector4(0, 1 / 36, 0.06, 2.0) },
      uSubj: { value: new THREE.Vector4(0, 0, 0, 0) },
    };
    const wsum = KINDS.reduce((a, k) => a + k.weight, 0);
    let ki = 0;
    for (const kind of KINDS) {
      const rng = ctx.rng(48611 + ki * 7919);
      const N = Math.max(8, Math.round(N_MAX * kind.weight / wsum));
      const src = buildKindGeometry(kind, ki, ctx.rng);
      const g = new THREE.InstancedBufferGeometry();
      g.index = src.index;
      for (const name of Object.keys(src.attributes)) g.setAttribute(name, src.attributes[name]);
      const R1 = new Float32Array(N * 4), R2 = new Float32Array(N * 4), R3 = new Float32Array(N * 4), R4 = new Float32Array(N * 4);
      const ab = kind.axis;
      for (let i = 0; i < N; i++) {
        R1[i * 4] = rng(); R1[i * 4 + 1] = rng(); R1[i * 4 + 2] = rng(); R1[i * 4 + 3] = (i + 0.5) / N;
        R2[i * 4] = rng(); R2[i * 4 + 1] = rng(); R2[i * 4 + 2] = rng(); R2[i * 4 + 3] = rng();
        const ax = (rng() * 2 - 1) * (0.25 + ab[0]) , ay = (rng() * 2 - 1) * (0.25 + ab[1]), az = (rng() * 2 - 1) * (0.25 + ab[2]);
        const bx = ab[0] * (rng() < 0.5 ? -1 : 1) * 0.5, by = ab[1] * (rng() < 0.5 ? -1 : 1) * 0.5, bz = ab[2] * (rng() < 0.5 ? -1 : 1) * 0.5;
        R3[i * 4] = ax + bx; R3[i * 4 + 1] = ay + by; R3[i * 4 + 2] = az + bz; R3[i * 4 + 3] = rng();
        R4[i * 4] = rng(); R4[i * 4 + 1] = rng(); R4[i * 4 + 2] = rng(); R4[i * 4 + 3] = rng();
      }
      g.setAttribute('aR1', new THREE.InstancedBufferAttribute(R1, 4));
      g.setAttribute('aR2', new THREE.InstancedBufferAttribute(R2, 4));
      g.setAttribute('aR3', new THREE.InstancedBufferAttribute(R3, 4));
      g.setAttribute('aR4', new THREE.InstancedBufferAttribute(R4, 4));
      g.instanceCount = 0;
      const mat = new THREE.ShaderMaterial({
        vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide,
        defines: this.a2c ? { A2C: 1 } : {}, alphaToCoverage: this.a2c,
        uniforms: ctx.uniforms({
          ...this.shared,
          uK: { value: new THREE.Vector4(kind.size, kind.align, kind.tumble, kind.heavy) },
          uK2: { value: new THREE.Vector4(kind.bound, 0, 0, 0) },
        }),
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.visible = false;
      mesh.name = 'debris_' + kind.name;
      this.group.add(mesh);
      this.items.push({ mesh, g, N, kind });
      ki++;
    }
    ctx.scene.add(this.group);
  }

  update(state) {
    const f = state.storm.funnel;
    const q = this.ctx.quality;
    const dens = (q && q.density !== undefined ? q.density : 1) / 1.5;
    const a2c = !!(q && q.msaa >= 2);
    if (a2c !== this.a2c) {      // quality changed at runtime: recompile the (tiny) materials once
      this.a2c = a2c;
      for (const it of this.items) { const m = it.mesh.material; m.alphaToCoverage = a2c; m.defines = a2c ? { A2C: 1 } : {}; m.needsUpdate = true; }
    }
    const amount = f.debris * sstep(0.5, 0.95, f.touch);
    this.amount = amount;
    const eff = amount * dens;
    this.shared.uD.value.x = eff;
    this.shared.uSubj.value.set(state.subject.pos.x, state.subject.pos.y, state.subject.pos.z, 0);
    const on = eff > 0.0005;
    for (const it of this.items) {
      it.mesh.visible = on;
      if (on) it.g.instanceCount = Math.min(it.N, Math.ceil(eff * it.N) + 2);
    }
  }

  dispose() {
    this.ctx.scene.remove(this.group);
    for (const it of this.items) { it.g.dispose(); it.mesh.material.dispose(); }
    if (this.tex) this.tex.dispose();
  }
}
