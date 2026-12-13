// THE HERO WHEAT CROP.
//
// Fully procedural, GPU-placed, camera-centred, zero per-frame CPU work except choosing which world-anchored
// tiles to draw:
//   tier 0  NEAR   real plants (bent stem with nodes, 3 folded leaves, ear with spikelets, awns)      0 .. ~6 m
//   tier 1  MID    simplified plants (stem, 2 leaves, one ear ribbon)                                   ~4 .. ~25 m
//   tier 2  CANOPY layered alpha-tested shells (procedural ear/leaf field, wind lean, lodging, gust waves)  ~3 .. ~190 m
//            (crown + understory shells early when seen from above, intermediate layers only beyond the 3D plants' range)
// Placement = hash of the world cell (stable under camera motion); LOD hand-over = stochastic distance thinning,
// so nothing pops. Wind = windAt() + eye calm + travelling gust ripple; storm vortex flattens the crop; the
// post-passage swath comes from lodgeAt(). Wheat is a shadow RECEIVER only.
import * as THREE from 'three';
import { terrainHeight } from './terrain_height.js';
import { buildNearStalk, buildMidStalk, buildRing } from './wheat_geom.js';
import { STALK_VS, STALK_FS, CANOPY_VS, CANOPY_FS, FIELD_VS, FIELD_FS } from './wheat_shaders.js';
import { FullscreenPass } from '../render/post.js';

const TRAM_ANGLE = 0.17;
const CFG = {
  height: 1.05,                                  // metres, plant top (ear tip, without awns)
  tram: { spacing: 12, half: 0.27 },
  near: { tile: 2.0, cell: 0.056, reach: 7.0, rng: [-2, -1, 4.4, 6.4], width: 1.0 },
  mid: { tile: 6.0, cell: 0.10, reach: 27.0, rng: [3.8, 6.8, 17.0, 25.0], width: 1.3 },
  canopy: { N: 64, levels: [1, 2, 4, 8], shells: 5, fade: [90, 150, 45, 100] },   // fade: dissolve into the paint (m), crown-only (m)
  field: { size: 64, res: 256 },                 // near-field data window (m) and resolution
};

const mod = (a, n) => ((a % n) + n) % n;

// ------------------------------------------------------------------------------------------------------
// A pool of world-anchored tile meshes that share ONE instanced geometry + material. The tile origin is the
// mesh position (the vertex shader reads modelMatrix[3]); toroidal slot addressing keeps every tile on the same
// mesh while the camera moves.
// ------------------------------------------------------------------------------------------------------
class TilePool {
  constructor(parent, geometry, material, { tile, reach, maxDist, minDist = 0, hMax = 1.6 }) {
    this.tile = tile; this.reach = reach; this.maxDist = maxDist; this.minDist = minDist; this.hMax = hMax;
    this.R = Math.ceil(reach / tile);
    this.N = 2 * this.R + 3;
    this.meshes = [];
    for (let i = 0; i < this.N * this.N; i++) {
      const m = new THREE.Mesh(geometry, material);
      m.frustumCulled = false; m.visible = false; m.matrixAutoUpdate = true;
      parent.add(m); this.meshes.push(m);
    }
    this.info = new Map();
    this.box = new THREE.Box3();
    this.enabled = true;
    this.drawn = 0;
  }
  setMaterialGeometry(geometry) { for (const m of this.meshes) m.geometry = geometry; }
  tileInfo(I, J, ground) {
    const key = I * 73856093 ^ J * 19349663;
    let inf = this.info.get(key);
    if (inf && inf.I === I && inf.J === J) return inf;
    const t = this.tile, x0 = I * t, z0 = J * t;
    let wheat = 0, ymin = 1e9, ymax = -1e9;
    const out = {};
    for (let a = 0; a <= 2; a++) for (let b = 0; b <= 2; b++) {
      const x = x0 + (a * 0.5) * t, z = z0 + (b * 0.5) * t;
      const h = terrainHeight(x, z);
      if (h < ymin) ymin = h; if (h > ymax) ymax = h;
      ground.sample(x, z, out);
      wheat = Math.max(wheat, out.wheat * (1 - out.clear * 0.9));
    }
    // slope margin: terrain curvature inside a tile
    inf = { I, J, wheat, ymin: ymin - 0.15 - t * 0.02, ymax: ymax + 0.15 + t * 0.02 };
    this.info.set(key, inf);
    if (this.info.size > 6000) this.info.clear();
    return inf;
  }
  update(cam, frustum, ground) {
    const t = this.tile, N = this.N, R = this.R;
    for (const m of this.meshes) m.visible = false;
    this.drawn = 0;
    if (!this.enabled) return;
    const I0 = Math.floor(cam.x / t), J0 = Math.floor(cam.z / t);
    const box = this.box;
    const md2 = this.maxDist * this.maxDist, mn2 = this.minDist * this.minDist;
    for (let dj = -R; dj <= R; dj++) for (let di = -R; di <= R; di++) {
      const I = I0 + di, J = J0 + dj;
      const inf = this.tileInfo(I, J, ground);
      if (inf.wheat < 0.02) continue;
      box.min.set(I * t, inf.ymin, J * t);
      box.max.set((I + 1) * t, inf.ymax + this.hMax, (J + 1) * t);
      // nearest / farthest point distances
      const cx = Math.max(box.min.x, Math.min(cam.x, box.max.x)), cy = Math.max(box.min.y, Math.min(cam.y, box.max.y)), cz = Math.max(box.min.z, Math.min(cam.z, box.max.z));
      const dx = cam.x - cx, dy = cam.y - cy, dz = cam.z - cz;
      if (dx * dx + dy * dy + dz * dz > md2) continue;
      if (this.minDist > 0) {
        const fx = Math.max(Math.abs(cam.x - box.min.x), Math.abs(cam.x - box.max.x)), fz = Math.max(Math.abs(cam.z - box.min.z), Math.abs(cam.z - box.max.z));
        if (fx * fx + fz * fz + dy * dy < mn2) continue;
      }
      if (!frustum.intersectsBox(box)) continue;
      const m = this.meshes[mod(I, N) + N * mod(J, N)];
      m.position.set(I * t, 0, J * t);
      m.visible = true; this.drawn++;
    }
  }
}

export class WheatModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.cfg = JSON.parse(JSON.stringify(CFG));   // live copy (debug / tuning hooks)
    this.group = new THREE.Group();
    this.group.name = 'wheat';
    this.frustum = new THREE.Frustum();
    this.pv = new THREE.Matrix4();
    this.q = { density: -1, detail: -1, msaa: -1 };
    this.debug = { near: true, mid: true, canopy: true };
    this.stats = { near: 0, mid: 0, canopy: 0 };
    this._ids = {};
  }

  async init() {
    const ctx = this.ctx;
    // terrain.js owns the painted-wheat distances; read them lazily so a broken/missing terrain never breaks the crop
    this.look = { nearFade0: 95, nearFade1: 175 };
    try { const m = await import('./terrain.js'); if (m.WHEAT_LOOK) this.look = { ...this.look, ...m.WHEAT_LOOK }; } catch (e) { /* defaults */ }
    const tramDir = new THREE.Vector2(Math.cos(TRAM_ANGLE), -Math.sin(TRAM_ANGLE));
    // ---- near-field data pass (wind / lodging / mask / ground height / sun visibility), 3 half-float targets ----
    this.fieldU = {
      uFieldOrg: { value: new THREE.Vector2() }, uFieldSize: { value: CFG.field.size }, uFieldBaseY: { value: 0 },
    };
    this.fieldMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3, vertexShader: FIELD_VS, fragmentShader: FIELD_FS,
      uniforms: ctx.uniforms(this.fieldU), depthTest: false, depthWrite: false, side: THREE.DoubleSide,
    });
    this.fieldPass = new FullscreenPass(this.fieldMat);
    this.fieldRT = null; this._fieldRes = 0;
    this.fieldTex = { uF0: { value: null }, uF1: { value: null }, uF2: { value: null }, uFieldInfo: { value: new THREE.Vector3() }, uFieldBaseY: this.fieldU.uFieldBaseY };
    const mkMat = (cfg, tier, extra = {}) => new THREE.ShaderMaterial({
      vertexShader: STALK_VS, fragmentShader: STALK_FS,
      uniforms: ctx.uniforms({
        uLod: { value: new THREE.Vector4(cfg.cell, Math.round(cfg.tile / cfg.cell), tier, cfg.width) },
        uRng: { value: new THREE.Vector4(...cfg.rng) },
        uCfg: { value: new THREE.Vector4(CFG.height, 1.0, 0.85, 0.5) },
        uTram: { value: new THREE.Vector4(tramDir.x, tramDir.y, CFG.tram.spacing, CFG.tram.half) },
        ...this.fieldTex,
        ...extra,
      }),
      side: THREE.DoubleSide,
    });
    this.nearMat = mkMat(CFG.near, 0);
    this.midMat = mkMat(CFG.mid, 1);
    this.nearGeo = buildNearStalk(1);
    this.midGeo = buildMidStalk(1);
    this.near = new TilePool(this.group, this.nearGeo, this.nearMat, { tile: CFG.near.tile, reach: CFG.near.reach, maxDist: CFG.near.rng[3] + 0.2 });
    this.mid = new TilePool(this.group, this.midGeo, this.midMat, { tile: CFG.mid.tile, reach: CFG.mid.reach, maxDist: CFG.mid.rng[3] + 0.5, minDist: CFG.mid.rng[0] - 0.2 });
    // ---- canopy shells (far tier): clipmap rings, instanced once per shell layer ----
    // own MIP-MAPPED white noise for the shell texture (the shared uNoise has no mip chain: it aliases / shimmers beyond a few metres)
    {
      const n = 256, d = new Uint8Array(n * n * 4), rnd = ctx.rng(0x57a1c);
      for (let i = 0; i < d.length; i++) d[i] = (rnd() * 256) | 0;
      const t = new THREE.DataTexture(d, n, n, THREE.RGBAFormat, THREE.UnsignedByteType);
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
      t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
      this.noiseTex = t;
    }
    // shells dissolve into the painted ground between fade.x .. fade.y metres; lower layers vanish between fade.z .. fade.w (crown = opaque average surface)
    this.fadeV = new THREE.Vector4(...CFG.canopy.fade);
    this.canopy = [];
    CFG.canopy.levels.forEach((cell, i) => {
      const geo = buildRing(CFG.canopy.N, i === 0 ? 0 : CFG.canopy.N / 2);
      geo.instanceCount = CFG.canopy.shells;
      const mat = new THREE.ShaderMaterial({
        vertexShader: CANOPY_VS, fragmentShader: CANOPY_FS,
        uniforms: ctx.uniforms({
          uCenter: { value: new THREE.Vector2() }, uCell: { value: cell },
          uCan: { value: new THREE.Vector4(CFG.height, CFG.canopy.shells, i, 1) },
          uTram: { value: new THREE.Vector4(tramDir.x, tramDir.y, CFG.tram.spacing, CFG.tram.half) },
          uFade: { value: this.fadeV }, uWN: { value: this.noiseTex },
        }),
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false; mesh.renderOrder = 1;
      this.group.add(mesh);
      this.canopy.push({ mesh, mat, geo, cell });
    });
    ctx.scene.add(this.group);
    this._applyQuality(true);
    // look-dev / test handle (window.__wheat.debug.{near,mid,canopy} toggles tiers); only with ?debug=1 or ?wheatdbg=1
    if (typeof window !== 'undefined' && /[?&](debug|wheatdbg)=1/.test(window.location.search)) window.__wheat = this;
  }

  _ensureField(res) {
    if (this.fieldRT && this._fieldRes === res) return;
    if (this.fieldRT) this.fieldRT.dispose();
    const rt = new THREE.WebGLRenderTarget(res, res, {
      count: 3, type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
      minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: false,
      wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
    });
    for (const t of rt.textures) { t.colorSpace = THREE.NoColorSpace; t.minFilter = THREE.LinearFilter; t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; }
    this.fieldRT = rt; this._fieldRes = res;
    this.fieldTex.uF0.value = rt.textures[0]; this.fieldTex.uF1.value = rt.textures[1]; this.fieldTex.uF2.value = rt.textures[2];
  }

  _renderField(cam) {
    const r = this.ctx.renderer, size = CFG.field.size, texel = size / this._fieldRes;
    const ox = Math.floor(cam.x / texel) * texel - size / 2, oz = Math.floor(cam.z / texel) * texel - size / 2;
    this.fieldU.uFieldOrg.value.set(ox, oz);
    this.fieldU.uFieldBaseY.value = terrainHeight(cam.x, cam.z);
    this.fieldTex.uFieldInfo.value.set(ox, oz, 1 / size);
    const prev = r.getRenderTarget();
    this.fieldPass.render(r, this.fieldRT);
    r.setRenderTarget(prev);
  }

  _applyQuality(force) {
    const q = this.ctx.quality;
    if (!force && q.density === this.q.density && q.detail === this.q.detail && q.msaa === this.q.msaa) return;
    const detailChanged = q.detail !== this.q.detail;
    this.q = { density: q.density, detail: q.detail, msaa: q.msaa };
    const dens = Math.max(0.15, Math.min(1.6, q.density));
    this._ensureField(q.detail >= 0.9 ? 256 : q.detail >= 0.6 ? 192 : 128);
    const setTier = (mat, geo, cfg) => {
      const cell0 = cfg.cell / Math.sqrt(dens);
      const n = Math.max(4, Math.round(cfg.tile / cell0));
      const cell = cfg.tile / n;
      mat.uniforms.uLod.value.set(cell, n, mat.uniforms.uLod.value.z, cfg.width * Math.pow(cfg.cell / cell, 0.55));
      geo.instanceCount = n * n;
      mat.uniforms.uCfg.value.z = q.msaa > 0 ? 0.85 : 1.0;
    };
    if (detailChanged) {
      const oldN = this.nearGeo, oldM = this.midGeo;
      this.nearGeo = buildNearStalk(q.detail); this.midGeo = buildMidStalk(q.detail);
      this.near.setMaterialGeometry(this.nearGeo); this.mid.setMaterialGeometry(this.midGeo);
      oldN.dispose(); oldM.dispose();
    }
    setTier(this.nearMat, this.nearGeo, this.cfg.near);
    setTier(this.midMat, this.midGeo, this.cfg.mid);
    const shells = q.detail >= 0.9 ? (q.density > 1.2 ? 6 : 5) : (q.detail >= 0.6 ? 4 : 3);
    // lower tiers hand the crop to the painted ground sooner (fewer shell fragments)
    this.fadeV.set(...(q.detail >= 0.9 ? CFG.canopy.fade : q.detail >= 0.6 ? [75, 125, 40, 90] : [60, 105, 35, 75]));
    for (const c of this.canopy) { c.geo.instanceCount = shells; c.mat.uniforms.uCan.value.y = shells; }
    for (const m of [this.nearMat, this.midMat, ...this.canopy.map((c) => c.mat)]) {
      const a2c = q.msaa > 0;
      if (a2c !== !!m.defines.WHEAT_A2C) { if (a2c) m.defines.WHEAT_A2C = 1; else delete m.defines.WHEAT_A2C; m.alphaToCoverage = a2c; m.needsUpdate = true; }
    }
  }

  update(state, dt) {
    this._applyQuality(false);
    const ctx = this.ctx, cam = state.cam.pos, camera = ctx.camera;
    this.pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pv);
    const gy = terrainHeight(cam.x, cam.z) + 0.5;
    this.nearMat.uniforms.uCfg.value.w = gy;
    this.midMat.uniforms.uCfg.value.w = gy;
    this._renderField(cam);
    this.near.enabled = this.debug.near; this.mid.enabled = this.debug.mid;
    this.near.update(cam, this.frustum, ctx.ground);
    this.mid.update(cam, this.frustum, ctx.ground);
    this.stats.near = this.near.drawn; this.stats.mid = this.mid.drawn;
    // ALL rings share one centre snapped to the coarsest ring's grid (2 x its cell): ring i's outer edge then coincides exactly with
    // ring i+1's hole edge (per-ring camera snapping left 0..2 cells of gap / overlap = the dark grid seen from the air)
    const snap = 2 * this.canopy[this.canopy.length - 1].cell;
    const cx = Math.round(cam.x / snap) * snap, cz = Math.round(cam.z / snap) * snap;
    for (const c of this.canopy) {
      c.mat.uniforms.uCenter.value.set(cx, cz);
      c.mesh.visible = this.debug.canopy;
    }
  }

  dispose() {
    this.ctx.scene.remove(this.group);
    this.nearGeo.dispose(); this.midGeo.dispose();
    this.nearMat.dispose(); this.midMat.dispose(); this.fieldMat.dispose();
    if (this.noiseTex) this.noiseTex.dispose();
    if (this.fieldRT) this.fieldRT.dispose();
    for (const c of this.canopy) { c.geo.dispose(); c.mat.dispose(); }
  }
}
