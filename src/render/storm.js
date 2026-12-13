// =====================================================================================================
// StormAtmosphere: the volumetric storm / sky / funnel / eye renderer.
//
// Pipeline per frame (all in this file):
//   prepare(state, camera)   : derive the storm parameter uniforms, render the ground cloud-shadow map
//   render(...)              : 1. depth downsample (scene depth -> low-res ray distance)
//                              2. low-res volumetric ray march (clouds, rain, funnel, dust, haze) + temporal accumulation
//                              3. full-res composite (sky, sun, stars, haze, depth-aware upsample of the volume)
//
// Everything is a pure function of state (film time) + a frame counter that only drives sampling jitter.
// URL debugging: ?sa_view=vol|T|dbg|sky|haze|cs  (composite debug views)   ?sa_steps=N (override march steps)
// =====================================================================================================
import * as THREE from 'three';
import { FullscreenPass, FS_VERT } from './post.js';
import {
  NOISE_BAKE_FRAG, DEPTH_FRAG, COMPOSITE_FRAG, MARCH_FRAG, MARCH_FRAG_LITE, SHADOW_FRAG,
} from './storm_glsl.js';

// -----------------------------------------------------------------------------------------------------
// FILM-TIME TUNING (named constants; the numbers the director may want to touch)
// -----------------------------------------------------------------------------------------------------
export const TUNE = {
  anvilAzimuthDeg: 58,          // compass azimuth the anvil blows toward (ENE/NE)
  towerRadius: 2500,            // main updraft column radius (m)
  towerTop: [11800, 1700],      // [base value, + growth*x] overshooting top altitude (m)
  anvilBottom: 10100,           // anvil underside (m)
  anvilTop: 12000,              // anvil top (m)
  anvilLenDown: [14000, 26000], // [min, +growth*x] anvil extent downwind (m)
  anvilLenUp: 11000,            // anvil extent upshear (m); shrinks to a cut edge with storm.decay
  anvilHalfWidth: 17000,
  wallCloudLower: 430,          // max wall-cloud lowering below the base (m)
  mammatusDepth: 420,
  spinRate: 0.035,              // rad/s base swirl (wall cloud rotation)
  boilRate: 7.0,                // m/s upward drift of the tower noise (boiling)
  anvilDriftRate: 24.0,         // m/s outflow drift of the anvil noise
  shadowRectMax: 11000, shadowRectMin: 5000,   // cloud-shadow map ground rectangle (m): min at ground level, grows with camera height
  shadowRes: 256,
  volScaleMul: 0.82,            // march resolution = quality.volScale * this (cost budget: storm <= ~4 ms at 1080p high)
  stepsBase: 72,               // max march steps at volQuality 1; never below 60 on any tier (fewer starves the far anvil)
  volAlphaMin: 0.22,            // temporal blend factor floor (history weight = 1 - alpha)
};

const rt2 = (w, h, opts = {}) => {
  const rt = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping, depthBuffer: false, stencilBuffer: false, generateMipmaps: false, ...opts,
  });
  rt.texture.colorSpace = THREE.NoColorSpace;
  return rt;
};

const yieldFrame = () => new Promise((r) => setTimeout(r, 0));

export class StormAtmosphere {
  constructor(ctx) {
    this.ctx = ctx;
    this.q = { ...ctx.quality };
    this.size = { w: 1920, h: 1080 };
    this.vsize = { w: 0, h: 0 };
    this.frame = 0;
    this._accum = 0;
    this._reset = true;
    this._lastT = -1e9;
    this._lastPos = new THREE.Vector3(1e9, 0, 0);
    this._lastFwd = new THREE.Vector3(0, 0, -1);
    this._lastFov = 35;
    this._lastFlash = 0;
    this._tmp = new THREE.Matrix4();
    this._tmp3 = new THREE.Matrix3();
    this._fwd = new THREE.Vector3();
    this._vol = [null, null];
    this._cur = 0;
    this._depthLo = null;
    this._noiseReady = false;
    const qs = new URLSearchParams(typeof location !== 'undefined' ? location.search : '');
    this.dbgView = qs.get('sa_view') || '';
    this.dbgSteps = parseInt(qs.get('sa_steps') || '0', 10) || 0;
    this.dbgVs = parseFloat(qs.get('sa_vs') || '0') || 0;                 // ?sa_vs=0.4 override of the march resolution scale
    this.dbgLs = parseInt(qs.get('sa_ls') || '0', 10) || 0;                // ?sa_ls=4 override of the light-march steps
    this.dbgDev = (qs.get('sa_dev') || '').split(',').map(parseFloat);       // ?sa_dev=a,b,c,d : look-dev knobs (uDev), unused in the final shaders

    const V3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
    const V4 = (x = 0, y = 0, z = 0, w = 0) => new THREE.Vector4(x, y, z, w);
    const V2 = (x = 0, y = 0) => new THREE.Vector2(x, y);
    this.u = {
      ...ctx.U,
      tShape: { value: null }, tDetail: { value: null },
      tScene: { value: null }, tDepth: { value: null }, tVol: { value: null }, tDepthLo: { value: null }, tHist: { value: null },
      uInvViewProj: { value: new THREE.Matrix4() },
      uCamFwd: { value: V3(0, 0, -1) },
      uPrevRot: { value: new THREE.Matrix3() }, uPrevPS: { value: V2(1, 1) },
      uVolSize: { value: V2(480, 270) }, uLoTexel: { value: V2(1 / 480, 1 / 270) },
      uFrame: { value: 0 }, uAlpha: { value: 1 }, uDebug: { value: 0 },
      uQ: { value: V4(64, 5, 1, 0) },       // steps, light steps, detail, pixel angle (rad)
      uSkyZenith: { value: V3() }, uSkyHorizon: { value: V3() }, uSkyGlow: { value: V3() },
      uSkyP: { value: V4(0, 1, 1, 0) },
      uFogColor: { value: V3() }, uFogP: { value: V2(1e-4, 1 / 700) },
      uSunTintHigh: { value: V3(1.0, 0.93, 0.80) },   // high cloud keeps the golden / rose sun (a bluer tint turned every sunlit top cream-white)
      uS0: { value: V4() }, uS1: { value: V4() }, uS2: { value: V4() }, uS3: { value: V4() },
      uS4: { value: V4() }, uS5: { value: V4() }, uS6: { value: V4() }, uS7: { value: V4() }, uS8: { value: V4() },
      uSheetA: { value: V4() }, uSheetB: { value: V4() }, uSheetC: { value: V4() }, uSheetAmp: { value: V4() },
      uShadowRectU: { value: V4(-3000, -3000, 6000, 6000) },
      uDev: { value: V4(0, 0, 0, 0) },
    };
    for (let i = 0; i < 4; i++) if (Number.isFinite(this.dbgDev[i])) this.u.uDev.value.setComponent(i, this.dbgDev[i]);
    this.passes = {};
  }

  // ---------------------------------------------------------------------------------------------------
  async init() {
    const ctx = this.ctx, renderer = ctx.renderer;
    const mk = (frag, extra = {}) => new FullscreenPass(new THREE.ShaderMaterial({
      uniforms: this.u, vertexShader: FS_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, ...extra,
    }));
    this.passes.depth = mk(DEPTH_FRAG);
    // two-stage shader: the full march shader (funnel / eye lighting) needs ~60 s to compile with the browser's default Direct3D11 backend, the 'lite'
    // one (identical until the funnel exists, t<62) ~30 s. Start with lite, compile the full one in the background, switch when ready.
    this.passes.marchLite = mk(MARCH_FRAG_LITE);
    this.passes.marchFull = mk(MARCH_FRAG);
    this.passes.marchFull.deferred = true;      // tells main.js's precompileAll not to wait for it
    this.passes.march = this.passes.marchLite;
    this._fullReady = false;
    this._fullPromise = null;
    this._qFull = typeof location !== 'undefined' && /[?&]sa_full=1/.test(location.search);   // diagnostics: always use the full shader
    this.passes.shadow = mk(SHADOW_FRAG);
    this.passes.comp = mk(COMPOSITE_FRAG);

    // cloud shadow map target (R = sun transmittance on the ground)
    const S = TUNE.shadowRes;
    this.shadowRT = rt2(S, S);
    this.shadowRT.texture.wrapS = this.shadowRT.texture.wrapT = THREE.ClampToEdgeWrapping;
    // start fully lit
    renderer.setRenderTarget(this.shadowRT);
    renderer.setClearColor(0xffffff, 1);
    renderer.clear(true, false, false);
    renderer.setRenderTarget(null);
    ctx.U.uCloudShadow.value = this.shadowRT.texture;

    this.startFullCompile();     // as early as possible: it is the long pole of the whole load (~1 min in Chrome's default D3D11 backend)

    await this._bakeNoise(renderer);
    this.resize(this.size.w, this.size.h);
  }

  /** Start compiling the full march shader (funnel / eye) in the background (KHR_parallel_shader_compile). Programs are keyed by the render
   *  target they are compiled for, so use an RT like the march target. Call it once everything else is compiled (main.js does). */
  startFullCompile() {
    if (this._fullPromise) return this._fullPromise;
    const renderer = this.ctx.renderer;
    try {
      const probeRT = rt2(2, 2), prevRT = renderer.getRenderTarget();
      renderer.setRenderTarget(probeRT);
      this._fullPromise = renderer.compileAsync(this.passes.marchFull.scene, this.passes.marchFull.camera).then(() => { this._fullReady = true; });
      renderer.setRenderTarget(prevRT);
    } catch (e) { console.warn('storm: background compile failed, falling back to lazy compile', e); this._fullReady = true; this._fullPromise = Promise.resolve(); }
    return this._fullPromise;
  }

  // GPU-bake the two tileable 3D noise volumes (deterministic, hash based) ----------------------------
  async _bakeNoise(renderer) {
    const ctx = this.ctx;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uSlice: { value: 0 }, uMode: { value: 0 } },
      vertexShader: FS_VERT, fragmentShader: NOISE_BAKE_FRAG, depthTest: false, depthWrite: false,
    });
    const pass = new FullscreenPass(mat);
    const make = (n) => {
      const rt = new THREE.WebGL3DRenderTarget(n, n, n, {
        type: THREE.UnsignedByteType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
        depthBuffer: false, stencilBuffer: false, generateMipmaps: false,
      });
      rt.texture.wrapS = rt.texture.wrapT = rt.texture.wrapR = THREE.RepeatWrapping;
      rt.texture.colorSpace = THREE.NoColorSpace;
      rt.texture.generateMipmaps = false;
      return rt;
    };
    const jobs = [{ n: 128, mode: 0, key: 'shape' }, { n: 64, mode: 1, key: 'detail' }];
    const total = jobs.reduce((a, j) => a + j.n, 0);
    let done = 0;
    this._noiseRT = {};
    for (const j of jobs) {
      const rt = make(j.n);
      this._noiseRT[j.key] = rt;
      mat.uniforms.uMode.value = j.mode;
      for (let z = 0; z < j.n; z++) {
        mat.uniforms.uSlice.value = (z + 0.5) / j.n;
        renderer.setRenderTarget(rt, z);
        renderer.render(pass.scene, pass.camera);
        done++;
        if ((z & 15) === 15) { ctx.progress && ctx.progress(0.05 + 0.2 * (done / total), 'storm noise'); await yieldFrame(); }
      }
    }
    renderer.setRenderTarget(null);
    mat.dispose();
    this.u.tShape.value = this._noiseRT.shape.texture;
    this.u.tDetail.value = this._noiseRT.detail.texture;
    this._noiseReady = true;
  }

  // ---------------------------------------------------------------------------------------------------
  resize(w, h) {
    this.size.w = Math.max(16, w | 0); this.size.h = Math.max(16, h | 0);
    this._alloc();
  }

  setQuality(q) {
    this.q = { ...q };
    const vq = q.volQuality || 1;
    const detail = q.detail === undefined ? 1 : q.detail;
    const steps = this.dbgSteps || Math.max(60, Math.min(160, Math.round(TUNE.stepsBase * vq)));
    const lsteps = this.dbgLs || (vq >= 1.0 ? 6 : vq >= 0.75 ? 5 : 4);
    this.u.uQ.value.set(steps, lsteps, detail, 0);
    this._alloc();
  }

  _alloc() {
    const vs = this.dbgVs || (this.q.volScale || 0.5) * TUNE.volScaleMul;
    const w = Math.max(16, Math.round(this.size.w * vs)), h = Math.max(16, Math.round(this.size.h * vs));
    if (this.vsize.w === w && this.vsize.h === h && this._vol[0]) return;
    this.vsize.w = w; this.vsize.h = h;
    for (const rt of this._vol) rt && rt.dispose();
    this._depthLo && this._depthLo.dispose();
    this._vol = [rt2(w, h), rt2(w, h)];
    this._depthLo = rt2(w, h);
    this.u.uVolSize.value.set(w, h);
    this.u.uLoTexel.value.set(1 / w, 1 / h);
    this._reset = true;
  }

  // ---------------------------------------------------------------------------------------------------
  /** derive the per-frame parameter uniforms from the state (shared by prepare and render) */
  _updateParams(state, camera) {
    const u = this.u, st = state.storm, T = TUNE;
    const g = st.growth, dec = st.decay;
    const az = T.anvilAzimuthDeg * Math.PI / 180;
    const ax = Math.sin(az), azz = -Math.cos(az);
    const f = st.funnel;

    u.uS0.value.set(st.center.x, st.center.z, ax, azz);
    const baseY = f.height + 110;
    const topY = T.towerTop[0] + T.towerTop[1] * g;
    u.uS1.value.set(baseY, topY, T.anvilBottom, T.anvilTop);
    const Ld = (T.anvilLenDown[0] + T.anvilLenDown[1] * g) * (1 - 0.35 * dec);
    const Lu = T.anvilLenUp - 17500 * dec;                 // negative = the upshear edge has swept past the centre
    u.uS2.value.set(Ld, Lu, T.anvilHalfWidth, dec);
    u.uS3.value.set(st.intensity, g, st.rain.far, state.rainbow);
    const t = state.t;
    const wallLower = T.wallCloudLower * smooth(0.62, 0.95, g) * (1 - 0.8 * smooth(0.2, 0.9, dec));
    u.uS4.value.set(T.spinRate * t, T.boilRate * t, T.anvilDriftRate * t, 0);
    u.uS5.value.set(1700 + 900 * g, T.towerRadius, T.mammatusDepth, wallLower);
    // rain-free slot (inflow side) closes as the wall arrives; deck leading edge sweeps over the camera around t~80
    const slot = 0.96 * (1 - smooth(96, 126, t));
    u.uS6.value.set(st.heading.x, st.heading.z, slot, 0);
    const dEdge = 3600 - 5400 * smooth(30, 95, t);
    const Lfwd = Math.min(8500, Math.max(4000, st.dist - dEdge));
    u.uS7.value.set(Lfwd, st.rain.slant.x, st.rain.slant.y, 0);
    // the low sun is shielded by the rain wall while the storm arrives (t ~ 96-134); the eye and the clearing give it back
    // (tied to the eye amount: the wall shields the sun from the first rain until the eye is open, and again while the back wall passes, t ~ 172-195)
    const eyeA = st.eye ? st.eye.amount : 0;
    u.uS8.value.set(smooth(96, 118, t) * (1 - smooth(186, 200, t)) * (1 - smooth(0.5, 1.0, eyeA)), 0, 0, 0);

    // sky
    const sk = state.sky;
    u.uSkyZenith.value.set(sk.zenith.r, sk.zenith.g, sk.zenith.b);
    u.uSkyHorizon.value.set(sk.horizon.r, sk.horizon.g, sk.horizon.b);
    u.uSkyGlow.value.set(sk.glow.r, sk.glow.g, sk.glow.b);
    const sunElev = state.sun.elev;
    const twilight = smooth(5.5, 0.5, sunElev * 57.29578);
    u.uSkyP.value.set(sk.stars, state.sun.disc, 1.0, twilight);
    u.uFogColor.value.set(state.fog.color.r, state.fog.color.g, state.fog.color.b);
    u.uFogP.value.set(state.fog.density, state.fog.heightFalloff);

    // lightning sheets (<=3)
    const sh = state.lightning.sheet;
    const sets = [u.uSheetA.value, u.uSheetB.value, u.uSheetC.value];
    const amp = u.uSheetAmp.value;
    amp.set(0, 0, 0, 0);
    for (let i = 0; i < 3; i++) {
      const s = sh[i];
      if (s) { sets[i].set(s.pos.x, s.pos.y, s.pos.z, s.radius); amp.setComponent(i, s.amp); } else { sets[i].set(0, -1e5, 0, 1); }
    }
    u.uAlpha.value = 1;
  }

  prepare(state, camera) {
    this._updateParams(state, camera);
    this._renderShadow(camera);
  }

  /** Ground cloud-shadow map (sun transmittance in R): a square ground rectangle that follows the camera, snapped to a
   *  16 m grid so the map does not crawl; the rectangle grows with camera height (high cameras see far more ground).
   *  Published to the world through ctx.U.uCloudShadow / uCloudShadowRect (consumed by sunVisibility() & co). */
  _renderShadow(camera) {
    const T = TUNE, r = this.ctx.renderer;
    const every = this.q.name === 'ultra' ? 1 : this.q.name === 'low' ? 4 : 2;     // the map changes slowly: update every 2nd (4th) frame
    if (this._accum > 0 && this.frame % every) return;
    const size = Math.min(T.shadowRectMax, T.shadowRectMin + 60 * Math.max(camera.position.y, 0));
    const g = 16;
    const x0 = Math.round(camera.position.x / g) * g - size * 0.5;
    const z0 = Math.round(camera.position.z / g) * g - size * 0.5;
    this.u.uShadowRectU.value.set(x0, z0, size, size);
    this.ctx.U.uCloudShadowRect.value.set(x0, z0, size, size);
    this.passes.shadow.render(r, this.shadowRT);
  }

  // ---------------------------------------------------------------------------------------------------
  render(renderer, state, camera, sceneRT, outRT) {
    const u = this.u;
    if (!this._vol[0]) this._alloc();
    camera.updateMatrixWorld();
    this._tmp.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).invert();
    u.uInvViewProj.value.copy(this._tmp);
    camera.getWorldDirection(this._fwd);
    u.uCamFwd.value.copy(this._fwd);
    u.uNearFar.value.set(camera.near, camera.far);

    // ---- discontinuity detection (seek / camera cut) -> reset temporal history
    let reset = this._reset;
    if (Math.abs(state.t - this._lastT) > 0.25) reset = true;
    if (this._lastPos.distanceToSquared(camera.position) > 16) reset = true;
    if (this._lastFwd.dot(this._fwd) < 0.985) reset = true;
    if (Math.abs(camera.fov - this._lastFov) > 5) reset = true;
    const flash = state.lightning.flash;
    const flashJump = Math.abs(flash - this._lastFlash) > 0.35;
    if (reset) this._accum = 0;
    const alpha = reset ? 1 : Math.max(1 / (this._accum + 1), flashJump ? 0.6 : TUNE.volAlphaMin);
    u.uAlpha.value = alpha;
    u.uFrame.value = this.frame;

    const vs = this.vsize;
    const fovRad = camera.fov * Math.PI / 180;
    u.uQ.value.w = 2 * Math.tan(fovRad * 0.5) / vs.h;                // rad per volume pixel (approx)

    // ---- 1. depth downsample
    u.tDepth.value = sceneRT.depthTexture;
    this.passes.depth.render(renderer, this._depthLo);
    u.tDepthLo.value = this._depthLo.texture;

    // ---- 2. volumetric march (+ temporal accumulate)
    const cur = this._vol[this._cur], prev = this._vol[1 - this._cur];
    u.tHist.value = prev.texture;
    const fn = state.storm.funnel;
    const needFull = fn.touch > 0.005 || state.storm.eye.amount > 0.001;           // the funnel exists: the lite shader cannot draw it (blocking compile if the full one is not ready yet)
    (!this.forceLite && (this._fullReady || needFull || this._qFull) ? this.passes.marchFull : this.passes.marchLite).render(renderer, cur);   // forceLite: shader warm-up frames must not wait for the full shader

    // keep camera of this frame as the "previous" for the next march's reprojection
    this._tmp3.setFromMatrix4(camera.matrixWorldInverse);
    u.uPrevRot.value.copy(this._tmp3);
    u.uPrevPS.value.set(camera.projectionMatrix.elements[0], camera.projectionMatrix.elements[5]);

    // ---- 3. composite
    u.tScene.value = sceneRT.texture;
    u.tVol.value = cur.texture;
    u.uDebug.value = this.dbgView === 'vol' ? 1 : this.dbgView === 'T' ? 2 : this.dbgView === 'dbg' ? 3 : this.dbgView === 'sky' ? 4 : this.dbgView === 'haze' ? 5 : this.dbgView === 'cs' ? 6 : 0;
    this.passes.comp.render(renderer, outRT);

    this._cur = 1 - this._cur;
    this._accum++;
    this._reset = false;
    this._lastT = state.t;
    this._lastPos.copy(camera.position);
    this._lastFwd.copy(this._fwd);
    this._lastFov = camera.fov;
    this._lastFlash = flash;
    this.frame++;
  }
}

// debug helper: read a few pixels (uv in 0..1) of the latest volume buffer or an arbitrary half-float RT
StormAtmosphere.prototype.probe = function (rt, pts) {
  const r = this.ctx.renderer;
  rt = rt || this._vol[1 - this._cur];
  const out = [];
  const buf = new Uint16Array(4);
  for (const [u, v] of pts) {
    const x = Math.min(rt.width - 1, Math.max(0, Math.round(u * rt.width - 0.5)));
    const y = Math.min(rt.height - 1, Math.max(0, Math.round(v * rt.height - 0.5)));
    r.readRenderTargetPixels(rt, x, y, 1, 1, buf);
    out.push([...buf].map((h) => +THREE.DataUtils.fromHalfFloat(h).toFixed(4)));
  }
  return out;
};

function smooth(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
