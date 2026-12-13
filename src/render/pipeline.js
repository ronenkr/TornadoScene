// Render pipeline orchestrator.
//
//   shadows (2 cascades) -> scene (HDR, MSAA, depth tex) -> atmosphere/volumetrics composite -> overlay
//   -> DOF -> bloom -> final (tonemap/grade/grain) -> canvas
//
// `ctx` (created here) is what every world module receives:
//   ctx.renderer, ctx.scene (opaque world, drawn into the HDR scene RT), ctx.overlay (drawn after the
//   atmosphere composite, depth-tested MANUALLY against uSceneDepth - use GLSL.sceneDepth), ctx.camera,
//   ctx.U (shared uniforms), ctx.uniforms(extra), ctx.ground, ctx.shadows, ctx.quality, ctx.progress(),
//   ctx.size, ctx.rng(seed)
import * as THREE from 'three';
import { createSharedUniforms } from './shaderlib.js';
import { FullscreenPass, FS_VERT, BLOOM_DOWN, BLOOM_UP, DOF_FRAG, FINAL_FRAG } from './post.js';
import { ShadowSystem } from './shadows.js';
import { Atmosphere } from './atmosphere.js';
import { createGround } from '../world/ground.js';
import { mulberry32 } from '../core/math.js';

export const QUALITY = {
  low:   { name: 'low',   renderScale: 0.60, msaa: 0, dof: false, bloom: 4, shadow: 1024, volScale: 0.30, volQuality: 0.5,  density: 0.30, detail: 0.4 },
  med:   { name: 'med',   renderScale: 0.80, msaa: 2, dof: true,  bloom: 5, shadow: 2048, volScale: 0.40, volQuality: 0.75, density: 0.55, detail: 0.7 },
  high:  { name: 'high',  renderScale: 1.00, msaa: 4, dof: true,  bloom: 6, shadow: 2048, volScale: 0.50, volQuality: 1.0,  density: 1.00, detail: 1.0 },
  ultra: { name: 'ultra', renderScale: 1.00, msaa: 4, dof: true,  bloom: 6, shadow: 4096, volScale: 0.667, volQuality: 1.3, density: 1.50, detail: 1.0 },
};

class GpuTimer {
  constructor(gl) {
    this.gl = gl;
    this.ext = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    this.pending = []; // {name, q}
    this.pool = [];
    this.ms = {};
    this.hist = {};   // last samples per pass; ms[name] = median (robust against the shader-compile outliers an EMA never forgets)
    this.active = null;
    this.enabled = !!this.ext;
  }
  begin(name) {
    if (!this.enabled || this.active) return;
    const gl = this.gl;
    const q = this.pool.pop() || gl.createQuery();
    gl.beginQuery(this.ext.TIME_ELAPSED_EXT, q);
    this.active = { name, q };
  }
  end() {
    if (!this.enabled || !this.active) return;
    this.gl.endQuery(this.ext.TIME_ELAPSED_EXT);
    this.pending.push(this.active);
    this.active = null;
  }
  poll() {
    if (!this.enabled) return;
    const gl = this.gl;
    const disjoint = gl.getParameter(this.ext.GPU_DISJOINT_EXT);
    while (this.pending.length) {
      const p = this.pending[0];
      if (!gl.getQueryParameter(p.q, gl.QUERY_RESULT_AVAILABLE)) break;
      this.pending.shift();
      if (!disjoint) {
        const ms = gl.getQueryParameter(p.q, gl.QUERY_RESULT) / 1e6;
        const h = this.hist[p.name] || (this.hist[p.name] = []);
        h.push(ms); if (h.length > 41) h.shift();
        const sorted = h.slice().sort((x, y) => x - y);
        this.ms[p.name] = sorted[sorted.length >> 1];
      }
      this.pool.push(p.q);
    }
    if (this.pending.length > 64) { for (const p of this.pending) this.pool.push(p.q); this.pending.length = 0; }
  }
}

export class Pipeline {
  constructor(canvas, { quality = 'high', debug = false } = {}) {
    this.canvas = canvas;
    this.debug = debug;
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false, depth: false, preserveDrawingBuffer: false });
    renderer.autoClear = false;
    renderer.setPixelRatio(1);
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace; // all conversion is done in our final pass
    renderer.toneMapping = THREE.NoToneMapping;
    this.renderer = renderer;
    this.gl = renderer.getContext();
    this.timer = debug ? new GpuTimer(this.gl) : null;

    this.U = createSharedUniforms();
    this.U.uSceneDepth = { value: null };
    this.U.uNearFar = { value: new THREE.Vector2(0.2, 60000) };

    this.scene = new THREE.Scene();
    this.overlay = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(35, 16 / 9, 0.2, 60000);
    this.quality = { ...QUALITY[quality] || QUALITY.high };
    this.size = { w: 1920, h: 1080 };       // display (canvas) size in pixels
    this.internal = { w: 1920, h: 1080 };   // scene render size
    this.resScale = 1;                       // dynamic resolution multiplier (on top of quality.renderScale)

    this.ctx = {
      THREE,
      renderer, scene: this.scene, overlay: this.overlay, camera: this.camera,
      U: this.U,
      uniforms: (extra = {}) => ({ ...this.U, ...extra }),
      quality: this.quality,
      size: this.size,
      rng: (seed = 1) => mulberry32(seed),
      progress: () => {},
      ground: null, shadows: null, atmosphere: null,
    };
    this._makePasses();
  }

  // ---------------------------------------------------------------------------------------------
  async init(progress = () => {}) {
    const ctx = this.ctx;
    ctx.progress = progress;
    progress(0.02, 'ground');
    this.ground = createGround();
    ctx.ground = this.ground;
    Object.assign(this.U, this.ground.uniforms);

    // tileable white noise texture
    {
      const n = 256, d = new Uint8Array(n * n * 4), rnd = mulberry32(1234567);
      for (let i = 0; i < d.length; i++) d[i] = (rnd() * 256) | 0;
      const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.needsUpdate = true;
      this.U.uNoise.value = t;
    }

    this.shadows = new ShadowSystem(this.renderer, this.U, { sizes: [this.quality.shadow, this.quality.shadow] });
    ctx.shadows = this.shadows;

    this.atmosphere = new Atmosphere(ctx);
    ctx.atmosphere = this.atmosphere;
    progress(0.05, 'atmosphere');
    await this.atmosphere.init();
    this.setSize(this.size.w, this.size.h);
  }

  /** allow main.js to swap in the full volumetric storm renderer */
  async useAtmosphere(AtmosphereClass) {
    this.atmosphere = new AtmosphereClass(this.ctx);
    this.ctx.atmosphere = this.atmosphere;
    await this.atmosphere.init();
    this.atmosphere.resize(this.internal.w, this.internal.h);
    this.atmosphere.setQuality(this.quality);
  }

  _makePasses() {
    const mk = (frag, uniforms, extra = {}) => new FullscreenPass(new THREE.ShaderMaterial({ uniforms, vertexShader: FS_VERT, fragmentShader: frag, depthTest: false, depthWrite: false, ...extra }));
    this.bloomDownPass = mk(BLOOM_DOWN, { tInput: { value: null }, uTexel: { value: new THREE.Vector2() }, uKaris: { value: 0 } });
    this.bloomUpPass = mk(BLOOM_UP, { tLow: { value: null }, tHigh: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } });
    this.dofPass = mk(DOF_FRAG, { tColor: { value: null }, tDepth: { value: null }, uTexel: { value: new THREE.Vector2() }, uNear: { value: 0.2 }, uFar: { value: 60000 }, uFocus: { value: 10 }, uAperture: { value: 0.5 }, uMaxRadius: { value: 12 } });
    this.finalPass = mk(FINAL_FRAG, {
      tColor: { value: null }, tBloom: { value: null },
      uExposure: { value: 1 }, uBloom: { value: 0.5 }, uVignette: { value: 0.3 }, uGrain: { value: 0.04 }, uSaturation: { value: 1 }, uContrast: { value: 1 },
      uAberration: { value: 0.1 }, uFade: { value: 0 }, uWhiteout: { value: 0 }, uTime: { value: 0 }, uLensDirt: { value: 0 },
      uShadowTint: { value: new THREE.Vector3(1, 1, 1) }, uHighlightTint: { value: new THREE.Vector3(1, 1, 1) },
      uRes: { value: new THREE.Vector2(1920, 1080) }, uSunUv: { value: new THREE.Vector2(0.5, 0.5) }, uSunGlare: { value: 0 },
    });
  }

  _rt(w, h, { depth = false, samples = 0, type = THREE.HalfFloatType, filter = THREE.LinearFilter } = {}) {
    const opts = { type, format: THREE.RGBAFormat, minFilter: filter, magFilter: filter, generateMipmaps: false, depthBuffer: depth, samples, stencilBuffer: false };
    if (depth) {
      const dt = new THREE.DepthTexture(w, h);
      dt.type = THREE.UnsignedIntType;
      dt.minFilter = THREE.NearestFilter; dt.magFilter = THREE.NearestFilter;
      opts.depthTexture = dt;
    }
    const rt = new THREE.WebGLRenderTarget(w, h, opts);
    rt.texture.colorSpace = THREE.NoColorSpace;
    return rt;
  }

  /** Set the DISPLAY size (canvas pixels). The scene renders at size * quality.renderScale * resScale. */
  setSize(w, h) {
    w = Math.max(64, Math.round(w)); h = Math.max(36, Math.round(h));
    this.size.w = w; this.size.h = h;
    this.renderer.setSize(w, h, false);
    this._allocate();
  }

  setResScale(s) {
    s = Math.min(1.0, Math.max(0.4, s));
    if (Math.abs(s - this.resScale) < 1e-3) return;
    this.resScale = s;
    this._allocate();
  }

  setQuality(name) {
    const q = QUALITY[name] || QUALITY.high;
    Object.assign(this.quality, q);
    if (this.atmosphere) this.atmosphere.setQuality(this.quality);
    this._allocate();
  }

  _allocate() {
    const q = this.quality;
    const s = q.renderScale * this.resScale;
    const iw = Math.max(64, Math.round(this.size.w * s)), ih = Math.max(36, Math.round(this.size.h * s));
    this.internal.w = iw; this.internal.h = ih;
    const dispose = (rt) => { if (rt) { rt.dispose(); if (rt.depthTexture) rt.depthTexture.dispose(); } };
    dispose(this.sceneRT); dispose(this.compRT); dispose(this.dofRT);
    (this.bloomDown || []).forEach(dispose); (this.bloomUp || []).forEach(dispose);
    this.sceneRT = this._rt(iw, ih, { depth: true, samples: q.msaa });
    this.compRT = this._rt(iw, ih);
    this.dofRT = this._rt(iw, ih);
    this.bloomDown = []; this.bloomUp = [];
    let bw = iw, bh = ih;
    for (let i = 0; i < q.bloom; i++) {
      bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1);
      this.bloomDown.push(this._rt(bw, bh)); this.bloomUp.push(this._rt(bw, bh));
    }
    this.U.uResolution.value.set(iw, ih);
    this.U.uSceneDepth.value = this.sceneRT.depthTexture;
    this.dofPass.material.uniforms.uTexel.value.set(1 / iw, 1 / ih);
    this.dofPass.material.uniforms.uMaxRadius.value = 14 * (ih / 1080);
    this.finalPass.material.uniforms.uRes.value.set(this.size.w, this.size.h);
    if (this.atmosphere) { this.atmosphere.resize(iw, ih); this.atmosphere.setQuality(q); }
  }

  // ---------------------------------------------------------------------------------------------
  /** Apply the evaluated world state to camera + shared uniforms. */
  applyState(state) {
    const U = this.U, cam = this.camera, c = state.cam;
    cam.position.copy(c.pos);
    cam.up.set(0, 1, 0);
    cam.lookAt(c.target);
    if (c.roll) cam.rotateZ(c.roll);
    cam.fov = c.fov; cam.near = c.near; cam.far = c.far; cam.aspect = this.size.w / this.size.h;
    cam.updateProjectionMatrix(); cam.updateMatrixWorld(true);
    U.uNearFar.value.set(c.near, c.far);

    U.uTime.value = state.t;
    U.uCamPos.value.copy(c.pos);
    const sc = state.sun.color;
    U.uSunDir.value.copy(state.sun.dir);
    U.uSunColor.value.set(sc.r, sc.g, sc.b);
    U.uAmbTop.value.set(state.amb.top.r, state.amb.top.g, state.amb.top.b);
    U.uAmbBottom.value.set(state.amb.bottom.r, state.amb.bottom.g, state.amb.bottom.b);
    U.uAmbIntensity.value = state.amb.intensity;
    U.uWind.value.set(state.wind.dir.x, state.wind.dir.z, state.wind.speed, state.wind.gust);
    U.uWindPhase.value = state.wind.phase;
    U.uTurb.value = state.wind.turb;
    const f = state.storm.funnel;
    U.uFunnelA.value.set(f.pos.x, f.pos.z, f.width, f.eyeR);
    U.uFunnelB.value.set(f.touch, f.vmax, f.spin, f.rope);
    U.uFunnelC.value.set(f.height, f.lean.x, f.lean.y, f.debris);
    U.uStormMisc.value.set(state.storm.eye.amount, state.storm.rain.here, state.ground.wet, state.storm.decay);
    U.uLightA.value.set(state.lightning.flash, state.lightning.dir.x, state.lightning.dir.y, state.lightning.dir.z);
    U.uLightColor.value.set(state.lightning.color.r, state.lightning.color.g, state.lightning.color.b);
  }

  /** Render one frame of the given state. `modules` are asked to update before drawing. */
  render(state) {
    const r = this.renderer, T = this.timer, U = this.U, q = this.quality;
    this.applyState(state);

    T && T.begin('shadow');
    const focus0 = new THREE.Vector3(state.subject.pos.x, state.subject.pos.y + 1.0, state.subject.pos.z);
    const focus1 = new THREE.Vector3(state.subject.pos.x - 120, state.subject.pos.y - 5, state.subject.pos.z - 250);
    this.shadows.update(this.scene, state.sun.dir, focus0, focus1, state.sun.dir.y > 0.01);
    T && T.end();

    this.atmosphere.prepare(state, this.camera);

    // ---- scene -> sceneRT
    T && T.begin('scene');
    r.setRenderTarget(this.sceneRT);
    r.setClearColor(0x000000, 0);
    r.clear(true, true, false);
    r.render(this.scene, this.camera);
    T && T.end();

    // ---- atmosphere composite -> compRT
    T && T.begin('atmo');
    this.atmosphere.render(r, state, this.camera, this.sceneRT, this.compRT);
    T && T.end();

    // ---- overlay (lightning bolts, near particles) onto compRT (manual depth test via uSceneDepth)
    if (this.overlay.children.length) {
      T && T.begin('overlay');
      r.setRenderTarget(this.compRT);
      r.render(this.overlay, this.camera);
      T && T.end();
    }

    // ---- DOF
    let src = this.compRT;
    const p = state.post;
    if (q.dof && state.cam.aperture > 0.02) {
      T && T.begin('dof');
      const u = this.dofPass.material.uniforms;
      u.tColor.value = this.compRT.texture; u.tDepth.value = this.sceneRT.depthTexture;
      u.uNear.value = this.camera.near; u.uFar.value = this.camera.far;
      u.uFocus.value = Math.max(0.3, state.cam.focusDist); u.uAperture.value = state.cam.aperture;
      this.dofPass.render(r, this.dofRT);
      src = this.dofRT;
      T && T.end();
    }

    // ---- bloom
    T && T.begin('bloom');
    const n = this.bloomDown.length;
    {
      const d = this.bloomDownPass.material.uniforms;
      let from = src.texture, fw = this.internal.w, fh = this.internal.h;
      for (let i = 0; i < n; i++) {
        d.tInput.value = from; d.uTexel.value.set(1 / fw, 1 / fh); d.uKaris.value = i === 0 ? 1 : 0;
        this.bloomDownPass.render(r, this.bloomDown[i]);
        from = this.bloomDown[i].texture; fw = this.bloomDown[i].width; fh = this.bloomDown[i].height;
      }
      const u = this.bloomUpPass.material.uniforms;
      let low = this.bloomDown[n - 1].texture, lw = this.bloomDown[n - 1].width, lh = this.bloomDown[n - 1].height;
      for (let i = n - 2; i >= 0; i--) {
        u.tLow.value = low; u.tHigh.value = this.bloomDown[i].texture; u.uTexel.value.set(1 / lw, 1 / lh); u.uWeight.value = 1.0;
        this.bloomUpPass.render(r, this.bloomUp[i]);
        low = this.bloomUp[i].texture; lw = this.bloomUp[i].width; lh = this.bloomUp[i].height;
      }
      this._bloomTex = n > 1 ? this.bloomUp[0].texture : this.bloomDown[0].texture;
    }
    T && T.end();

    // ---- final -> canvas
    T && T.begin('final');
    {
      const u = this.finalPass.material.uniforms;
      u.tColor.value = src.texture; u.tBloom.value = this._bloomTex;
      u.uExposure.value = p.exposure; u.uBloom.value = p.bloom; u.uVignette.value = p.vignette; u.uGrain.value = p.grain;
      u.uSaturation.value = p.saturation; u.uContrast.value = p.contrast; u.uAberration.value = p.aberration;
      u.uFade.value = p.fade; u.uWhiteout.value = p.whiteout; u.uTime.value = state.t; u.uLensDirt.value = p.lensDirt;
      u.uShadowTint.value.set(p.shadowTint.r, p.shadowTint.g, p.shadowTint.b);
      u.uHighlightTint.value.set(p.highlightTint.r, p.highlightTint.g, p.highlightTint.b);
      // sun screen position (for glare)
      const sp = new THREE.Vector3().copy(this.camera.position).addScaledVector(state.sun.dir, 5000).project(this.camera);
      const facing = new THREE.Vector3(); this.camera.getWorldDirection(facing);
      u.uSunUv.value.set(sp.x * 0.5 + 0.5, sp.y * 0.5 + 0.5);
      u.uSunGlare.value = facing.dot(state.sun.dir) > 0 ? state.sun.disc * Math.min(1, Math.max(0, facing.dot(state.sun.dir) * 3)) : 0;
      this.finalPass.render(r, null);
    }
    T && T.end();
    T && T.poll();
    r.setRenderTarget(null);
  }

  get gpuMs() { return this.timer ? this.timer.ms : {}; }

  /** Block until the frame just rendered has finished on the GPU (benchmarks): 1-pixel readback of the canvas. Call right after render(). */
  syncGpu() {
    if (!this._px) this._px = new Uint8Array(4);
    this.gl.readPixels(0, 0, 1, 1, this.gl.RGBA, this.gl.UNSIGNED_BYTE, this._px);
  }
  get rendererName() {
    const gl = this.gl, e = gl.getExtension('WEBGL_debug_renderer_info');
    return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  }
}
