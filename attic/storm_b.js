// =====================================================================================================
// StormAtmosphere "B": the volumetric storm / sky / funnel / eye renderer.
//
//   constructor(ctx) / async init() / resize(w,h) / setQuality(q) / prepare(state, camera) /
//   render(renderer, state, camera, sceneRT, outRT)     (interface of render/atmosphere.js)
//
// Pipeline per frame (all in HDR, linear):
//   prepare : cloud-shadow map (ground sun transmittance -> ctx.U.uCloudShadow / uCloudShadowRect)
//   march   : low-res (quality.volScale) analytic volume march -> 3 MRT: A = full ray (sky pixels),
//             B = ray clipped at the nearest scene depth of the footprint, D = (zmin, hitA, hitB, steps)
//   resolve : temporal accumulation (reprojection by hit distance, variance clipping, progressive blend)
//   comp    : full-res: sky (palette gradient, sun, stars) / scene + aerial perspective + bilateral upsample
//
// Film-specific tuning lives in TUNE below (and in the *_Curve helpers); the rest is a pure function of `state`.
// =====================================================================================================
import * as THREE from 'three';
import { FullscreenPass, FS_VERT } from './post.js';
import { NOISE_FRAG, COMP_FRAG } from './storm_b_glsl.js';
import { MARCH_FRAG, RESOLVE_FRAG, SHADOW_FRAG } from './storm_b_march.js';

// ---- visual tuning (metres unless noted) --------------------------------------------------------------
export const TUNE = {
  travel: [-0.3611, 0.9325],        // storm travel direction (xz), = layout.js STORM.travel
  anvilDeg: 72,                     // compass bearing the anvil blows toward (ENE)
  towerTop: [8200, 4300],           // top altitude = a + b * growth
  towerLean: [1500, 2600],          // lateral displacement of the very top toward the anvil = a + b * growth
  baseR: 5200, baseOff: [0, 0], baseTop: 1500,
  wallDrop: 480, wallRh: 1300, wallRy: 520,
  anvilLen: 52000, anvilHW: 22000, anvilUp: 5000, anvilBot: 8700, mamDepth: 650, anvilThick: 2600,
  ampTower: 1.0, ampBase: 0.5, ampWall: 0.5, ampAnvil: 0.45,   // erosion strength per component
  eroA: [700, 520, 260, 130], eroB: [85, 42, 20], eroC: [11, 6, 3],   // displacement amplitudes per octave (m)
  riseSpeed: 6,                     // m/s the cauliflower texture rises
  sigCloud: 0.055, sigRain: 0.0028, edgeW: 38, fwdLobe: 0.22,
  kTop: 0.55, kBot: 0.12, kBot2: 0.20, kSun: 4.5, cloudHaze: 0.5, lowShade: 0.22,   // lighting calibration
  maxSteps: 96,
  alphaMin: 0.12,                   // temporal blend floor (steady state)
  shadowRect: [-5000, -5000, 10000, 10000],
  // film-time dependent controls (seconds)
  wallCloud: [[60, 0], [118, 1], [172, 1], [206, 0.15]],
};

const NOISE_N = 128;
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const pw = (keys, t) => {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 0; i < keys.length - 1; i++) {
    if (t < keys[i + 1][0]) { const u = (t - keys[i][0]) / (keys[i + 1][0] - keys[i][0]); return keys[i][1] + (keys[i + 1][1] - keys[i][1]) * (u * u * (3 - 2 * u)); }
  }
  return keys[keys.length - 1][1];
};

export class StormAtmosphere {
  constructor(ctx) {
    this.ctx = ctx;
    this.full = { w: 1920, h: 1080 };
    this.low = { w: 960, h: 540 };
    this.q = ctx.quality;
    this.frame = 0;
    this.histCount = 0;
    this.histIdx = 0;
    this.lastT = -1e9;
    this._reset = true;
    this.prevCam = { pos: new THREE.Vector3(1e9, 0, 0), fwd: new THREE.Vector3(0, 0, -1) };
    this.vp = new THREE.Matrix4();
    this.vpPrev = new THREE.Matrix4();
    this.rtCur = null; this.rtHist = [null, null]; this.rtShadow = null; this.noiseRT = null;
    this._allocKey = '';
    const V3 = () => new THREE.Vector3(), V4 = () => new THREE.Vector4(), V2 = () => new THREE.Vector2();
    this.U = {
      ...ctx.U,
      tNoise: { value: null }, tDepth: { value: null }, tScene: { value: null },
      tVolA: { value: null }, tVolB: { value: null }, tVolD: { value: null },
      tCurA: { value: null }, tCurB: { value: null }, tCurD: { value: null }, tHistA: { value: null }, tHistB: { value: null },
      uInvViewProj: { value: new THREE.Matrix4() }, uPrevViewProj: { value: new THREE.Matrix4() },
      uCamFwd: { value: V3() }, uNearFar: { value: V2() }, uLowSize: { value: V2() },
      uPixAng: { value: 0.001 }, uFrame: { value: 0 }, uSteps: { value: 72 }, uLightSteps: { value: 4 }, uDetail: { value: 1 }, uStepMul: { value: 1 },
      uAlpha: { value: 1 }, uReset: { value: 1 }, uDebug: { value: 0 },
      uSt0: { value: V4() }, uSt1: { value: V4() }, uSt2: { value: V4() }, uSt3: { value: V4() },
      uSheet: { value: [V4(), V4(), V4()] }, uSheetA: { value: V3() },
      uSkyZenith: { value: V3() }, uSkyHorizon: { value: V3() }, uSkyGlow: { value: V3() }, uFogColor: { value: V3() }, uFog: { value: V2() },
      uSunDisc: { value: 1 }, uStars: { value: 0 },
      uRect: { value: V4() },
    };
    this.stats = { resets: 0 };
  }

  // -----------------------------------------------------------------------------------------------
  async init() {
    const r = this.ctx.renderer;
    await this._genNoise();
    const mk = (frag, extra = {}) => new FullscreenPass(new THREE.ShaderMaterial({
      uniforms: this.U, vertexShader: FS_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, ...extra,
    }));
    this.marchPass = mk(MARCH_FRAG(TUNE));
    this.resolvePass = mk(RESOLVE_FRAG(TUNE));
    this.compPass = mk(COMP_FRAG(TUNE));
    this.shadowPass = mk(SHADOW_FRAG(TUNE));
    this.U.tNoise.value = this.noiseRT.texture;
    this._allocate();
    // warm the programs now (shows GLSL errors at load, not in the middle of the film)
    try {
      this.ctx.progress && this.ctx.progress(0.9, 'storm shaders');
      const comp = r.compileAsync ? r.compileAsync.bind(r) : null;
      if (comp) for (const p of [this.marchPass, this.resolvePass, this.compPass, this.shadowPass]) await comp(p.scene, p.camera);
    } catch (e) { console.warn('[storm_b] shader precompile:', e); }
  }

  async _genNoise() {
    const r = this.ctx.renderer, N = NOISE_N;
    const rt = new THREE.WebGL3DRenderTarget(N, N, N, {
      type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: false, generateMipmaps: false,
    });
    rt.texture.wrapS = rt.texture.wrapT = rt.texture.wrapR = THREE.RepeatWrapping;
    rt.texture.colorSpace = THREE.NoColorSpace;
    const mat = new THREE.ShaderMaterial({ uniforms: { uSlice: { value: 0 }, uN: { value: N } }, vertexShader: FS_VERT, fragmentShader: NOISE_FRAG, depthTest: false, depthWrite: false });
    const pass = new FullscreenPass(mat);
    const prev = r.getRenderTarget();
    for (let z = 0; z < N; z++) {
      mat.uniforms.uSlice.value = z;
      r.setRenderTarget(rt, z);
      r.render(pass.scene, pass.camera);
      if (z % 8 === 7) {
        this.ctx.progress && this.ctx.progress(0.1 + 0.7 * (z / N), 'storm noise');
        await new Promise((res) => setTimeout(res));
      }
    }
    r.setRenderTarget(prev);
    mat.dispose();
    this.noiseRT = rt;
  }

  _mrt(w, h) {
    const rt = new THREE.WebGLRenderTarget(w, h, {
      count: 3, type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
      depthBuffer: false, generateMipmaps: false,
    });
    rt.textures.forEach((t) => { t.colorSpace = THREE.NoColorSpace; });
    return rt;
  }

  _allocate() {
    const q = this.q;
    const lw = Math.max(16, Math.round(this.full.w * q.volScale)), lh = Math.max(9, Math.round(this.full.h * q.volScale));
    const sh = q.detail < 0.5 ? 192 : q.detail < 0.9 ? 320 : 512;
    const key = `${lw}x${lh}/${sh}`;
    if (key === this._allocKey) return;
    this._allocKey = key;
    for (const rt of [this.rtCur, this.rtHist[0], this.rtHist[1], this.rtShadow]) rt && rt.dispose();
    this.low.w = lw; this.low.h = lh;
    this.rtCur = this._mrt(lw, lh);
    this.rtHist = [this._mrt(lw, lh), this._mrt(lw, lh)];
    this.rtShadow = new THREE.WebGLRenderTarget(sh, sh, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, generateMipmaps: false });
    this.rtShadow.texture.colorSpace = THREE.NoColorSpace;
    this.U.uLowSize.value.set(lw, lh);
    this.ctx.U.uCloudShadow.value = this.rtShadow.texture;
    this._reset = true;
  }

  resize(w, h) {
    this.full.w = Math.max(16, w | 0); this.full.h = Math.max(9, h | 0);
    if (this.marchPass) this._allocate();
  }

  setQuality(q) {
    this.q = q;
    const v = q.volQuality;
    this.U.uSteps.value = clamp(Math.round(72 * (0.5 + 0.5 * v)), 30, 92);
    this.U.uLightSteps.value = q.detail < 0.5 ? 2 : q.detail < 0.9 ? 3 : 4;
    this.U.uDetail.value = q.detail;
    this.U.uStepMul.value = 1 / clamp(v, 0.5, 1.4);
    if (this.marchPass) this._allocate();
  }

  // -----------------------------------------------------------------------------------------------
  /** film-time dependent storm controls + per-frame uniforms shared by all passes */
  _updateUniforms(state, camera) {
    const U = this.U, S = state.storm, f = S.funnel, t = state.t;
    const A = TUNE.anvilDeg * Math.PI / 180;
    const wall = pw(TUNE.wallCloud, t);
    // eye chimney opens when the camera is near the funnel axis
    const rc = Math.hypot(camera.position.x - f.pos.x, camera.position.z - f.pos.z);
    const eyeOpen = f.touch > 0.9 ? 1 - sstep(1.1, 3.2, rc / Math.max(f.eyeR, 1)) : 0;
    U.uSt0.value.set(S.center.x, S.center.z, S.center.y, S.growth);
    U.uSt1.value.set(S.intensity, S.decay, S.rain.far, 0);
    U.uSt2.value.set(Math.sin(A), -Math.cos(A), wall, eyeOpen);
    U.uSt3.value.set(state.rainbow, 0, 0, 0);
    const L = state.lightning, sh = U.uSheet.value, sa = U.uSheetA.value;
    for (let i = 0; i < 3; i++) {
      const e = L.sheet[i];
      if (e) { sh[i].set(e.pos.x, e.pos.y, e.pos.z, e.radius); sa.setComponent(i, e.amp); } else { sh[i].set(0, -1e5, 0, 1); sa.setComponent(i, 0); }
    }
    const c = state.sky;
    U.uSkyZenith.value.set(c.zenith.r, c.zenith.g, c.zenith.b);
    U.uSkyHorizon.value.set(c.horizon.r, c.horizon.g, c.horizon.b);
    U.uSkyGlow.value.set(c.glow.r, c.glow.g, c.glow.b);
    U.uFogColor.value.set(state.fog.color.r, state.fog.color.g, state.fog.color.b);
    U.uFog.value.set(state.fog.density, state.fog.heightFalloff);
    U.uSunDisc.value = state.sun.disc;
    U.uStars.value = c.stars;
    U.uFrame.value = this.frame;
  }

  prepare(state, camera) {
    this.frame++;
    // discontinuity detection (seek / camera cut / big jump)
    const dt = state.t - this.lastT;
    const dp = camera.position.distanceTo(this.prevCam.pos);
    camera.getWorldDirection(this._fwd || (this._fwd = new THREE.Vector3()));
    const ang = Math.acos(clamp(this._fwd.dot(this.prevCam.fwd), -1, 1));
    if (Math.abs(dt) > 0.25 || dt < -1e-4 || dp > 6 || ang > 0.2) { if (!this._reset) this.stats.resets++; this._reset = true; }
    this.lastT = state.t;
    this.prevCam.pos.copy(camera.position); this.prevCam.fwd.copy(this._fwd);
    this._updateUniforms(state, camera);
    // cloud shadow map for the ground
    const R = TUNE.shadowRect;
    this.U.uRect.value.set(R[0], R[1], R[2], R[3]);
    this.ctx.U.uCloudShadowRect.value.set(R[0], R[1], R[2], R[3]);
    this.ctx.U.uCloudShadow.value = this.rtShadow.texture;
    const r = this.ctx.renderer;
    this.shadowPass.render(r, this.rtShadow);
  }

  render(renderer, state, camera, sceneRT, outRT) {
    const U = this.U;
    camera.updateMatrixWorld();
    this.vp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    U.uInvViewProj.value.copy(this.vp).invert();
    U.uPrevViewProj.value.copy(this._reset ? this.vp : this.vpPrev);
    camera.getWorldDirection(U.uCamFwd.value);
    U.uNearFar.value.set(camera.near, camera.far);
    U.uPixAng.value = 2 * Math.tan(camera.fov * Math.PI / 360) / this.low.h;
    U.tDepth.value = sceneRT.depthTexture;
    U.tScene.value = sceneRT.texture;
    // progressive blend: converge to a plain average right after a reset, then settle on alphaMin
    this.histCount = this._reset ? 0 : this.histCount + 1;
    U.uReset.value = this._reset ? 1 : 0;
    U.uAlpha.value = this._reset ? 1 : Math.max(1 / (this.histCount + 1), TUNE.alphaMin);

    this.marchPass.render(renderer, this.rtCur);
    const w = this.histIdx, p = 1 - w;
    U.tCurA.value = this.rtCur.textures[0]; U.tCurB.value = this.rtCur.textures[1]; U.tCurD.value = this.rtCur.textures[2];
    U.tHistA.value = this.rtHist[p].textures[0]; U.tHistB.value = this.rtHist[p].textures[1];
    this.resolvePass.render(renderer, this.rtHist[w]);
    U.tVolA.value = this.rtHist[w].textures[0]; U.tVolB.value = this.rtHist[w].textures[1]; U.tVolD.value = this.rtHist[w].textures[2];
    this.compPass.render(renderer, outRT);

    this.histIdx = p;
    this.vpPrev.copy(this.vp);
    this._reset = false;
  }

  dispose() {
    for (const rt of [this.rtCur, this.rtHist[0], this.rtHist[1], this.rtShadow, this.noiseRT]) rt && rt.dispose();
  }
}
