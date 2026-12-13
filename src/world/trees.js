// TREES: hero oak, Lombardy poplar rows, groves, apple orchard, hedgerows, shrubs, forest.
//   LOD0 (full geometry, <~60 m) -> LOD1 (clump cards, to ~200 m) -> baked-view billboard impostors (to the horizon),
//   dithered cross-fades computed on the GPU from the distance to the camera; the CPU only picks which instances go
//   into the LOD0/LOD1 instance buffers each frame (spatial grid, no allocations).
import * as THREE from 'three';
import { terrainHeight } from './terrain_height.js';
import { buildLeafAtlas, buildBarkTexture, cellIndex, cellUV, CELL_SINGLE } from './trees_tex.js';
import { VARIANTS, buildSkeleton, buildBarkGeometry, buildLeafGeometry, sampleLeafSpots, makeRng } from './trees_gen.js';
import * as S from './trees_shaders.js';
import { bakeImpostors, IMP_VIEWS } from './trees_bake.js';
import { planTrees, CLS } from './trees_place.js';

/** The hero lone oak (world metres, base on the terrain). Exported for other modules (wheat clearing, cameras ...). */
export const TREE_HERO = { x: -22.1, z: 17.2, height: 15.5 };

const DEBUG = typeof location !== 'undefined' ? new URLSearchParams(location.search) : new URLSearchParams('');
const SHADOW_LAYER = 3;
const NV = VARIANTS.length;
// LOD class bands (multipliers of the size scale s):  a0,b0 = LOD0 -> LOD1 fade,  a1,b1 = LOD1 -> impostor fade
const LODTAB = [[42, 58, 190, 260], [34, 48, 105, 150], [0.01, 0.02, 55, 90], [32, 44, 80, 115]];
const CAP0 = (v) => (v === 0 ? 1 : VARIANTS[v].gen === 'shrub' ? 160 : VARIANTS[v].gen === 'poplar' ? 28 : VARIANTS[v].species === 'apple' ? 48 : 18);
const CAP1 = (v) => (VARIANTS[v].gen === 'shrub' ? 700 : VARIANTS[v].gen === 'poplar' ? 420 : VARIANTS[v].species === 'apple' ? 320 : 260);
const sMulOf = (v) => (VARIANTS[v].gen === 'poplar' ? 0.75 : 1);
const minSOf = (v) => (VARIANTS[v].gen === 'shrub' ? 0.5 : 0.6);
const MAXS = 1.5;
const BEND_K = 2.3;
// copy of the timeline's ambient wind-speed curve (used only to time the blown-away leaves)
const WIND_KEYS = [[0, 1.7], [30, 2.6], [60, 4.5], [85, 7.5], [105, 11.5], [118, 16.5], [128, 20], [150, 16], [172, 12], [186, 11], [205, 6.5], [225, 3.2], [240, 2.2]];
// the calm eye (timeline: eye amount ~1 from 134 s to 172 s) stops the air: torn-off leaves must not keep travelling there
const eyeCalm = (t) => { const a = Math.min(1, Math.max(0, (t - 129) / 6)), b = Math.min(1, Math.max(0, (t - 171) / 6)); return a * a * (3 - 2 * a) * (1 - b * b * (3 - 2 * b)); };
function windSpeedAt(t) {
  if (t <= 0) return WIND_KEYS[0][1];
  for (let i = 1; i < WIND_KEYS.length; i++) if (t <= WIND_KEYS[i][0]) { const a = WIND_KEYS[i - 1], b = WIND_KEYS[i], u = (t - a[0]) / (b[0] - a[0]); return a[1] + (b[1] - a[1]) * (u * u * (3 - 2 * u)); }
  return WIND_KEYS[WIND_KEYS.length - 1][1];
}

function instGeometry(arr, kind, aA, aB) {
  const g = new THREE.InstancedBufferGeometry();
  const A = (a, n) => new THREE.BufferAttribute(a, n);
  g.setAttribute('position', A(arr.position, 3));
  g.setAttribute('normal', A(arr.normal, 3));
  g.setAttribute('uv', A(arr.uv, 2));
  if (kind === 'bark') { g.setAttribute('aTan', A(arr.tangent, 3)); g.setAttribute('aBark', A(arr.aBark, 4)); }
  else { g.setAttribute('aPivot', A(arr.aPivot, 3)); g.setAttribute('aWind', A(arr.aWind, 4)); g.setAttribute('aShade', A(arr.aShade, 4)); }
  g.setIndex(A(arr.index, 1));
  g.setAttribute('aInstA', aA); g.setAttribute('aInstB', aB);
  g.instanceCount = 0;
  return g;
}
/** a second geometry that shares every vertex buffer of `src` but has its own instance attributes */
function shareGeometry(src, aA, aB) {
  const g = new THREE.InstancedBufferGeometry();
  for (const k of Object.keys(src.attributes)) if (k !== 'aInstA' && k !== 'aInstB') g.setAttribute(k, src.attributes[k]);
  g.setIndex(src.index);
  g.setAttribute('aInstA', aA); g.setAttribute('aInstB', aB);
  g.instanceCount = 0;
  return g;
}
const dynAttr = (cap) => { const a = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4); a.setUsage(THREE.DynamicDrawUsage); return a; };

export class TreesModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.group.name = 'trees';
    this.ready = false;
  }

  async init() {
    const ctx = this.ctx, q = ctx.quality;
    const t0 = performance.now();
    const log = (m) => { if (DEBUG.get('tlog') === '1') console.info(`[trees] ${m} @${(performance.now() - t0).toFixed(0)}ms`); };
    ctx.progress && ctx.progress(0.0, 'trees: leaves');
    this.leafTex = buildLeafAtlas(ctx.rng(4242));
    this.barkTex = buildBarkTexture(777);
    this.msaa = q.msaa > 0;
    this.uLodTab = { value: LODTAB.map((r) => new THREE.Vector4(...r)) };
    this.uLeafLit = { value: new THREE.Vector4(0.40, 0.45, 2.6, 1.6) };      // transmitted-light shaping shared by LOD0/LOD1/impostor leaves
    this.uLeafGrade = { value: new THREE.Vector4(0.5, 0.82, 0.5, 0) };         // foliage grade (see LEAF_GRADE): gold transmission, saturation, olive shift
    this.lodScale = 1;
    await new Promise((r) => setTimeout(r));
    log('atlas');

    // ---- placement -----------------------------------------------------------------------------------
    ctx.progress && ctx.progress(0.1, 'trees: placing');
    let blockers = [], farmHouses = [];
    try {
      const vp = await import('./village_plan.js');
      const plan = vp.planVillage(ctx);
      blockers = plan.placed.filter((b) => b.ax && b.hx > 0.5);
      farmHouses = plan.items.filter((it) => it.kind === 'house' && it.spec).map((it) => ({ x: it.x, z: it.z, yaw: it.yaw, hx: it.spec.L / 2, hz: it.spec.W / 2 }));
      const wm = plan.items.find((it) => it.kind === 'windmill');
      if (wm) blockers.push({ x: wm.x, z: wm.z, hx: 13, hz: 13, ax: [1, 0], az: [0, 1] });
    } catch (e) { console.info('[trees] village plan unavailable, placing without building footprints', e && e.message); }
    const list = planTrees({ density: q.density, blockers, farmHouses, hero: TREE_HERO });
    log(`placed ${list.length}`);
    this._buildTable(list);
    await new Promise((r) => setTimeout(r));

    // ---- variants: skeletons + geometry for the variants that are used ---------------------------------------
    ctx.progress && ctx.progress(0.25, 'trees: growing');
    const used = new Array(NV).fill(false), needCast = new Array(NV).fill(false);
    for (let i = 0; i < this.N; i++) { used[this.D[i * 8 + 6] | 0] = true; if (this.cast[i]) needCast[this.D[i * 8 + 6] | 0] = true; }
    const dq = Math.max(0.3, q.detail);
    this.rec = [];
    for (let v = 0; v < NV; v++) {
      if (!used[v]) { this.rec.push(null); continue; }
      const def = VARIANTS[v];
      const sk = buildSkeleton(def);
      const d0 = v === 0 ? Math.max(0.4, dq) : Math.max(0.3, 0.5 * dq);
      const r = { v, def, sk, L0: { bark: buildBarkGeometry(sk, 0, d0), leaf: buildLeafGeometry(sk, 0, d0) }, L1: { bark: buildBarkGeometry(sk, 1, 1), leaf: buildLeafGeometry(sk, 1, 1) }, L2: null };
      if (needCast[v]) r.L2 = { bark: buildBarkGeometry(sk, 2, 1), leaf: buildLeafGeometry(sk, 2, 1) };
      this.rec.push(r);
      if (v % 3 === 2) await new Promise((rr) => setTimeout(rr));
    }
    log('geometry');

    // ---- impostor bake -------------------------------------------------------------------------------------------
    ctx.progress && ctx.progress(0.55, 'trees: impostors');
    const items = [];
    const impIndex = new Array(NV).fill(-1);
    for (let v = 0; v < NV; v++) if (this.rec[v]) { impIndex[v] = items.length; items.push({ def: this.rec[v].def, leafArr: this.rec[v].L0.leaf, barkArr: v === 0 ? this.rec[v].L0.bark : this.rec[v].L1.bark }); }
    this.impIndex = impIndex;
    this.bake = bakeImpostors(ctx.renderer, items, { leaf: this.leafTex, bark: this.barkTex });
    log('bake');

    // ---- meshes --------------------------------------------------------------------------------------------------------
    ctx.progress && ctx.progress(0.8, 'trees: meshes');
    this.lists = new Array(NV).fill(null);
    for (let v = 0; v < NV; v++) if (this.rec[v]) this._buildVariantMeshes(this.rec[v]);
    this._buildImpostors();
    this._buildCasters(needCast);
    this._buildFlying();
    this._buildGrid();
    ctx.scene.add(this.group);
    this.setQuality(q);
    this.ready = true;
    log('ready');
    const stats = { instances: this.N, forest: 0, tree: 0, shrub: 0 };
    for (let i = 0; i < this.N; i++) { const c = this.D[i * 8 + 7] | 0; if (c === CLS.FOREST) stats.forest++; else if (c === CLS.SHRUB) stats.shrub++; else stats.tree++; }
    if (DEBUG.get('tlog') === '1') console.info('[trees] ready', JSON.stringify(stats), `hero tris ${(this.rec[0].L0.bark.index.length + this.rec[0].L0.leaf.index.length) / 3 | 0}`);
  }

  // ------------------------------------------------------------------------------------------------------------
  _buildTable(list) {
    // order: hero first, the rest shuffled (so that any prefix is a uniform random subset: quality.density scaling)
    const rng = makeRng(0x51ed270b);
    const rest = list.slice(1);
    for (let i = rest.length - 1; i > 0; i--) { const j = (rng() * (i + 1)) | 0; const t = rest[i]; rest[i] = rest[j]; rest[j] = t; }
    const all = [list[0], ...rest];
    const N = all.length;
    this.N = N; this.nSpecial = 1;
    this.D = new Float32Array(N * 8);
    this.cast = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      const t = all[i], o = i * 8;
      const y = terrainHeight(t.x, t.z) - (t.cls === CLS.SHRUB ? 0.08 : 0.05);
      this.D[o] = t.x; this.D[o + 1] = y; this.D[o + 2] = t.z; this.D[o + 3] = t.s; this.D[o + 4] = t.yaw; this.D[o + 5] = t.tint; this.D[o + 6] = t.v; this.D[o + 7] = t.cls;
      this.cast[i] = t.cast ? 1 : 0;
    }
    this.planDensity = Math.max(0.15, this.ctx.quality.density);
    this.activeN = N;
  }

  // ------------------------------------------------------------------------------------------------------------
  _matSet(r) {
    const ctx = this.ctx, def = r.def, msaa = this.msaa;
    const uTreeA = { value: new THREE.Vector4(def.H, def.wind.freq, def.wind.bend * BEND_K, def.wind.flex) };
    const lodB = (mode) => ({ value: new THREE.Vector4(minSOf(r.v), mode, sMulOf(r.v), MAXS) });
    const barkU = (mode) => ctx.uniforms({
      uTreeA, uLodTab: this.uLodTab, uLodB: lodB(mode), uBark: { value: this.barkTex },
      uBarkDark: { value: new THREE.Vector3(...def.barkTint) }, uBarkLight: { value: new THREE.Vector3(...def.barkLight) },
      uBarkMisc: { value: new THREE.Vector4(def.moss, 1.0, 1.0, 0) },
    });
    const leafU = (mode) => ctx.uniforms({
      uTreeA, uLodTab: this.uLodTab, uLodB: lodB(mode), uLeafLit: this.uLeafLit, uLeafGrade: this.uLeafGrade, uLeafAlb: { value: this.leafTex.albedo }, uLeafNrm: { value: this.leafTex.normal },
      uLeafTint: { value: new THREE.Vector3(...def.leafTint) }, uUnderCol: { value: new THREE.Vector3(...def.under) },
      uLeafMisc: { value: new THREE.Vector4(0.12, 1.0, msaa ? 1 : 0, 0.7) }, uFlutterMul: { value: 1 },
    });
    const bark = (mode) => new THREE.ShaderMaterial({ vertexShader: S.BARK_VERT, fragmentShader: S.BARK_FRAG, uniforms: barkU(mode), side: THREE.FrontSide });
    const leaf = (mode) => new THREE.ShaderMaterial({ vertexShader: S.LEAF_VERT, fragmentShader: S.LEAF_FRAG, uniforms: leafU(mode), side: THREE.DoubleSide, alphaToCoverage: msaa });
    const depthU = () => ctx.uniforms({ uTreeA, uLodTab: this.uLodTab, uLodB: lodB(2), uLeafAlb: { value: this.leafTex.albedo } });
    const barkD = () => new THREE.ShaderMaterial({ vertexShader: S.BARK_DEPTH_VERT, fragmentShader: S.DEPTH_FRAG_OPAQUE, uniforms: depthU(), side: THREE.DoubleSide, colorWrite: false });
    const leafD = () => new THREE.ShaderMaterial({ vertexShader: S.LEAF_DEPTH_VERT, fragmentShader: S.LEAF_DEPTH_FRAG, uniforms: depthU(), side: THREE.DoubleSide, colorWrite: false });
    return { uTreeA, bark, leaf, barkD, leafD };
  }

  _buildVariantMeshes(r) {
    const v = r.v, M = this._matSet(r);
    r.M = M;
    const mk = (lod, cap, mode) => {
      const aA = dynAttr(cap), aB = dynAttr(cap);
      const A = r['L' + lod];
      const bg = instGeometry(A.bark, 'bark', aA, aB), lg = instGeometry(A.leaf, 'leaf', aA, aB);
      const bm = new THREE.Mesh(bg, M.bark(mode)), lm = new THREE.Mesh(lg, M.leaf(mode));
      for (const m of [bm, lm]) { m.frustumCulled = false; m.name = `tree${v}_L${lod}`; this.group.add(m); }
      bm.name += '_bark'; lm.name += '_leaf';
      bm.visible = lm.visible = false;
      return { aA, aB, bg, lg, cap, bm, lm, n: 0, showBark: DEBUG.get('tbark') !== '0', showLeaves: DEBUG.get('tleaves') !== '0' };
    };
    this.lists[v] = { l0: mk(0, CAP0(v), 0), l1: mk(1, CAP1(v), 1) };
  }

  _buildImpostors() {
    const ctx = this.ctx, N = this.N;
    const aA = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4), aB = new THREE.InstancedBufferAttribute(new Float32Array(N * 4), 4);
    for (let i = 0; i < N; i++) {
      const o = i * 8;
      for (let k = 0; k < 4; k++) { aA.array[i * 4 + k] = this.D[o + k]; aB.array[i * 4 + k] = this.D[o + 4 + k]; }
      aB.array[i * 4 + 2] = this.impIndex[this.D[o + 6] | 0];       // layer-variant index (not the VARIANTS index)
      aB.array[i * 4 + 3] = this.D[o + 7];
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aInstA', aA); g.setAttribute('aInstB', aB);
    g.instanceCount = N;
    const V = [], W = [], X = [];
    for (let k = 0; k < 16; k++) { V.push(new THREE.Vector4()); W.push(new THREE.Vector4()); X.push(new THREE.Vector4()); }
    for (let v = 0; v < NV; v++) {
      const k = this.impIndex[v]; if (k < 0) continue;
      const e = this.bake.extents[k], def = VARIANTS[v];
      V[k].set(e.halfW, e.yMin, e.yMax, k * IMP_VIEWS);
      W[k].set(def.H, def.wind.freq, def.wind.bend * BEND_K, def.gen === 'poplar' ? 1.0 : 0.0);
      X[k].set(minSOf(v), sMulOf(v), MAXS, 0);
    }
    const uniforms = ctx.uniforms({
      uImpAlb: { value: this.bake.alb }, uImpNrm: { value: this.bake.nrm }, uImpV: { value: V }, uImpW: { value: W }, uImpX: { value: X },
      uImpLod: { value: new THREE.Vector4(0, 0, 0, 7000) }, uImpMisc: { value: new THREE.Vector4(this.msaa ? 1 : 0, 1.0, 0, 0) },
      uLodTab: this.uLodTab, uLeafLit: this.uLeafLit, uLeafGrade: this.uLeafGrade, uTreeA: { value: new THREE.Vector4(1, 1, 1, 0) }, uLodB: { value: new THREE.Vector4(0.6, 1, 1, 1.5) },
    });
    const m = new THREE.ShaderMaterial({ vertexShader: S.IMP_VERT, fragmentShader: S.IMP_FRAG, uniforms, side: THREE.DoubleSide, alphaToCoverage: this.msaa });
    this.impMesh = new THREE.Mesh(g, m);
    this.impMesh.frustumCulled = false; this.impMesh.name = 'treeImpostors';
    if (DEBUG.get('timp') === '0') this.impMesh.visible = false;
    this.group.add(this.impMesh);
  }

  /** static shadow casters: low-poly geometry, all flagged instances inside the cascade-1 region, camera independent */
  _buildCasters(needCast) {
    const ctx = this.ctx;
    this.casters = [];
    if (!ctx.shadows) return;
    const cx = -120, cz = -250, R = 900;
    for (let v = 0; v < NV; v++) {
      const r = this.rec[v]; if (!r || !needCast[v] || !r.L2) continue;
      const pick = [];
      for (let i = 0; i < this.N; i++) {
        if (!this.cast[i] || (this.D[i * 8 + 6] | 0) !== v) continue;
        if (Math.abs(this.D[i * 8] - cx) > R || Math.abs(this.D[i * 8 + 2] - cz) > R) continue;
        pick.push(i);
      }
      if (!pick.length) continue;
      const aA = new THREE.InstancedBufferAttribute(new Float32Array(pick.length * 4), 4), aB = new THREE.InstancedBufferAttribute(new Float32Array(pick.length * 4), 4);
      pick.forEach((i, k) => { for (let c = 0; c < 4; c++) { aA.array[k * 4 + c] = this.D[i * 8 + c]; aB.array[k * 4 + c] = this.D[i * 8 + 4 + c]; } });
      const bg = instGeometry(r.L2.bark, 'bark', aA, aB), lg = instGeometry(r.L2.leaf, 'leaf', aA, aB);
      bg.instanceCount = lg.instanceCount = pick.length;
      const bm = new THREE.Mesh(bg, new THREE.MeshBasicMaterial()), lm = new THREE.Mesh(lg, new THREE.MeshBasicMaterial());
      for (const m of [bm, lm]) { m.frustumCulled = false; m.name = `treeCaster${v}`; this.group.add(m); }
      ctx.shadows.register(bm, { depthMaterial: r.M.barkD(), cascades: [1] });
      ctx.shadows.register(lm, { depthMaterial: r.M.leafD(), cascades: [1] });
      bm.layers.disable(0); lm.layers.disable(0);      // shadow-only
      this.casters.push(bm, lm);
    }
    // the hero's full geometry casts into the near cascade (independent of its visible LOD)
    const hr = this.rec[0];
    if (hr) {
      const aA = new THREE.InstancedBufferAttribute(new Float32Array(4), 4), aB = new THREE.InstancedBufferAttribute(new Float32Array(4), 4);
      for (let c = 0; c < 4; c++) { aA.array[c] = this.D[c]; aB.array[c] = this.D[4 + c]; }
      const bg = instGeometry(hr.L0.bark, 'bark', aA, aB), lg = instGeometry(hr.L0.leaf, 'leaf', aA, aB);
      bg.instanceCount = lg.instanceCount = 1;
      const bm = new THREE.Mesh(bg, new THREE.MeshBasicMaterial()), lm = new THREE.Mesh(lg, new THREE.MeshBasicMaterial());
      for (const m of [bm, lm]) { m.frustumCulled = false; m.name = 'treeHeroCaster0'; this.group.add(m); }
      ctx.shadows.register(bm, { depthMaterial: hr.M.barkD(), cascades: [0] });
      ctx.shadows.register(lm, { depthMaterial: hr.M.leafD(), cascades: [0] });
      bm.layers.disable(0); lm.layers.disable(0);
      this.casters.push(bm, lm);
    }
  }

  /** leaves torn from the hero oak: analytic flights from release time (driven by the integral of the wind speed) */
  _buildFlying() {
    const ctx = this.ctx, hr = this.rec[0];
    // cumulative wind integral table (m of air travel), 0.25 s resolution
    const step = 0.25, n = Math.ceil(260 / step);
    this.windTab = new Float32Array(n + 1);
    const flightSpd = (t) => windSpeedAt(t) * (1 - 0.97 * eyeCalm(t));
    for (let i = 1; i <= n; i++) this.windTab[i] = this.windTab[i - 1] + 0.5 * (flightSpd((i - 1) * step) + flightSpd(i * step)) * step;
    this.windStep = step;
    const rng = makeRng(0x1eaf5);
    const NF = 150;
    const spots = sampleLeafSpots(hr.sk, NF, rng);
    const aA = new Float32Array(NF * 4), aB = new Float32Array(NF * 4);
    const hx = this.D[0], hy = this.D[1], hz = this.D[2], hs = this.D[3], yaw = this.D[4];
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    for (let i = 0; i < NF; i++) {
      const p = spots[i];
      const lx = (cy * p[0] + sy * p[2]) * hs, lz = (-sy * p[0] + cy * p[2]) * hs;
      aA[i * 4] = hx + lx; aA[i * 4 + 1] = hy + p[1] * hs; aA[i * 4 + 2] = hz + lz;
      // release when the wind first exceeds a personal threshold, or in a late gusty burst
      let T;
      if (rng() < 0.62) { const thr = 6.5 + rng() * 14; T = 0; while (T < 240 && windSpeedAt(T) < thr) T += 0.25; T += rng() * 1.5; }
      else T = rng() < 0.6 ? 121 + rng() * 12 : 172.5 + rng() * 13;      // gust bursts as the front wall arrives (121-133) and as the rear wall hits (172-186)
      aA[i * 4 + 3] = T;
      aB[i * 4] = 3.5 + rng() * 5.5; aB[i * 4 + 1] = this.windIntegral(T); aB[i * 4 + 2] = rng(); aB[i * 4 + 3] = 0.16 + rng() * 0.12;
    }
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this._singleLeafUV(hr.def.species), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aFlyA', new THREE.InstancedBufferAttribute(aA, 4)); g.setAttribute('aFlyB', new THREE.InstancedBufferAttribute(aB, 4));
    g.instanceCount = NF;
    this.uWindInt = { value: 0 }; this.uWdirNow = { value: new THREE.Vector3(0.36, 0, -0.93) };
    const uniforms = ctx.uniforms({
      uWindInt: this.uWindInt, uWdirNow: this.uWdirNow, uLeafAlb: { value: this.leafTex.albedo }, uLeafGrade: this.uLeafGrade,
      uLeafTint: { value: new THREE.Vector3(...hr.def.leafTint) }, uUnderCol: { value: new THREE.Vector3(...hr.def.under) },
    });
    this.flyMesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ vertexShader: S.FLY_VERT, fragmentShader: S.FLY_FRAG, uniforms, side: THREE.DoubleSide }));
    this.flyMesh.frustumCulled = false; this.flyMesh.name = 'treeFlyingLeaves';
    this.group.add(this.flyMesh);
  }
  _singleLeafUV(species) {
    const r = cellUV(cellIndex(species, CELL_SINGLE));
    return new Float32Array([r[0], r[1], r[2], r[1], r[2], r[3], r[0], r[3]]);
  }
  windIntegral(t) {
    const f = Math.max(0, Math.min(this.windTab.length - 2, t / this.windStep)), i = Math.floor(f);
    return this.windTab[i] + (this.windTab[i + 1] - this.windTab[i]) * (f - i);
  }

  // ------------------------------------------------------------------------------------------------------------
  _buildGrid() {
    const CELL = 64;
    let minX = 1e9, minZ = 1e9, maxX = -1e9, maxZ = -1e9;
    for (let i = this.nSpecial; i < this.N; i++) { const x = this.D[i * 8], z = this.D[i * 8 + 2]; if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z; }
    const nx = Math.max(1, Math.ceil((maxX - minX) / CELL) + 1), nz = Math.max(1, Math.ceil((maxZ - minZ) / CELL) + 1);
    const cellOf = new Int32Array(this.N);
    const start = new Int32Array(nx * nz + 1);
    for (let i = this.nSpecial; i < this.N; i++) {
      const c = Math.floor((this.D[i * 8 + 2] - minZ) / CELL) * nx + Math.floor((this.D[i * 8] - minX) / CELL);
      cellOf[i] = c; start[c + 1]++;
    }
    for (let c = 0; c < nx * nz; c++) start[c + 1] += start[c];
    const fill = start.slice(0, nx * nz), items = new Int32Array(this.N);
    for (let i = this.nSpecial; i < this.N; i++) items[fill[cellOf[i]]++] = i;
    this.grid = { CELL, minX, minZ, nx, nz, start, items };
    this.gridR = 285;
    // per-variant lookup tables for the classifier
    this.vH = new Float32Array(NV); this.vSMul = new Float32Array(NV); this.vMinS = new Float32Array(NV); this.vCap0 = new Int32Array(NV); this.vCap1 = new Int32Array(NV);
    for (let v = 0; v < NV; v++) { this.vH[v] = VARIANTS[v].H; this.vSMul[v] = sMulOf(v); this.vMinS[v] = minSOf(v); this.vCap0[v] = this.lists[v] ? this.lists[v].l0.cap : 0; this.vCap1[v] = this.lists[v] ? this.lists[v].l1.cap : 0; }
    this.cnt0 = new Int32Array(NV); this.cnt1 = new Int32Array(NV);
    this.tabF = new Float32Array(16);
    // per-variant bounding radius (m at scale 1) and the camera frustum used to skip off-screen LOD0/LOD1 instances
    this.vRad = new Float32Array(NV);
    for (let v = 0; v < NV; v++) this.vRad[v] = Math.max(VARIANTS[v].R * 1.05, VARIANTS[v].H * 0.55);
    this.fr = new Float32Array(12);       // cam pos(3), forward(3), right(3), up(3)
    this.frT = new Float32Array(2);       // tan(half fov) x, y (with margin)
    this.frOn = false;
  }

  _setFrustum(state) {
    const c = state.cam, p = c.pos, t = c.target, f = this.fr;
    let fx = t.x - p.x, fy = t.y - p.y, fz = t.z - p.z;
    const fl = Math.hypot(fx, fy, fz);
    if (fl < 1e-4) { this.frOn = false; return; }
    fx /= fl; fy /= fl; fz /= fl;
    let rx = -fz, rz = fx; const rl = Math.hypot(rx, rz);          // right = forward x up(0,1,0) (roll ignored, margin covers it)
    if (rl < 1e-4) { this.frOn = false; return; }
    rx /= rl; rz /= rl;
    const ux = -rz * fy, uy = rz * fx - rx * fz, uz = rx * fy;       // up = right x forward
    f[0] = p.x; f[1] = p.y; f[2] = p.z; f[3] = fx; f[4] = fy; f[5] = fz; f[6] = rx; f[7] = 0; f[8] = rz; f[9] = ux; f[10] = uy; f[11] = uz;
    const aspect = (this.ctx.camera && this.ctx.camera.aspect) || 16 / 9;
    const ty = Math.tan(c.fov * Math.PI / 360) * 1.18 + 0.04;
    this.frT[0] = ty * Math.max(aspect, 1) ; this.frT[1] = ty;
    this.frOn = true;
  }

  _classify(i, cx, cy, cz) {
    const D = this.D, o = i * 8, v = D[o + 6] | 0, cls = D[o + 7] | 0, T = this.tabF;
    const h = this.vH[v] * D[o + 3];
    let s = h / 14 * this.vSMul[v]; if (s < this.vMinS[v]) s = this.vMinS[v]; if (s > MAXS) s = MAXS;
    const dx = D[o] - cx, dy = D[o + 1] + h * 0.35 - cy, dz = D[o + 2] - cz;
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    const t = cls * 4, L = this.lists[v];
    if (!L) return;
    if (this.frOn) {                                          // skip instances that are certainly outside the view
      const F = this.fr, rad = this.vRad[v] * D[o + 3] * 1.2;
      const vx = D[o] - F[0], vy = D[o + 1] + h * 0.5 - F[1], vz = D[o + 2] - F[2];
      const z = vx * F[3] + vy * F[4] + vz * F[5];
      if (z < -rad) return;
      if (Math.abs(vx * F[6] + vz * F[8]) > z * this.frT[0] + rad) return;
      if (Math.abs(vx * F[9] + vy * F[10] + vz * F[11]) > z * this.frT[1] + rad) return;
    }
    if (T[t + 1] > 0.1 && d < T[t + 1] * s * 1.04) {
      const n = this.cnt0[v];
      if (n < this.vCap0[v]) {
        const a = L.l0.aA.array, b = L.l0.aB.array, k = n * 4;
        a[k] = D[o]; a[k + 1] = D[o + 1]; a[k + 2] = D[o + 2]; a[k + 3] = D[o + 3]; b[k] = D[o + 4]; b[k + 1] = D[o + 5]; b[k + 2] = D[o + 6]; b[k + 3] = D[o + 7];
        this.cnt0[v] = n + 1;
      }
    }
    if (d > T[t] * s * 0.96 && d < T[t + 3] * s * 1.04) {
      const n = this.cnt1[v];
      if (n < this.vCap1[v]) {
        const a = L.l1.aA.array, b = L.l1.aB.array, k = n * 4;
        a[k] = D[o]; a[k + 1] = D[o + 1]; a[k + 2] = D[o + 2]; a[k + 3] = D[o + 3]; b[k] = D[o + 4]; b[k + 1] = D[o + 5]; b[k + 2] = D[o + 6]; b[k + 3] = D[o + 7];
        this.cnt1[v] = n + 1;
      }
    }
  }

  _select(cx, cy, cz) {
    this.cnt0.fill(0); this.cnt1.fill(0);
    const G = this.grid, active = this.activeN;
    for (let i = 0; i < this.nSpecial; i++) this._classify(i, cx, cy, cz);
    const r = Math.ceil(this.gridR / G.CELL);
    const gx = Math.floor((cx - G.minX) / G.CELL), gz = Math.floor((cz - G.minZ) / G.CELL);
    const x0 = Math.max(0, gx - r), x1 = Math.min(G.nx - 1, gx + r), z0 = Math.max(0, gz - r), z1 = Math.min(G.nz - 1, gz + r);
    for (let z = z0; z <= z1; z++) {
      for (let x = x0; x <= x1; x++) {
        const c = z * G.nx + x;
        for (let k = G.start[c], e = G.start[c + 1]; k < e; k++) { const i = G.items[k]; if (i < active) this._classify(i, cx, cy, cz); }
      }
    }
    for (let v = 0; v < NV; v++) {
      const L = this.lists[v]; if (!L) continue;
      this._commit(L.l0, this.cnt0[v]); this._commit(L.l1, this.cnt1[v]);
    }
  }
  _commit(l, cnt) {
    if (cnt === 0 && l.n === 0) return;
    l.n = cnt;
    l.bg.instanceCount = cnt; l.lg.instanceCount = cnt;
    l.bm.visible = cnt > 0 && l.showBark; l.lm.visible = cnt > 0 && l.showLeaves;     // empty lists cost nothing (no program switch / uniform upload)
    l.aA.clearUpdateRanges(); l.aB.clearUpdateRanges();
    if (cnt > 0) { l.aA.addUpdateRange(0, cnt * 4); l.aB.addUpdateRange(0, cnt * 4); l.aA.needsUpdate = true; l.aB.needsUpdate = true; }
  }

  // ------------------------------------------------------------------------------------------------------------
  update(state, dt) {
    if (!this.ready) return;
    const c = state.cam.pos;
    this._setFrustum(state);
    this._select(c.x, c.y, c.z);
    this.uWindInt.value = this.windIntegral(state.t);
    const wd = state.wind.dir;
    this.uWdirNow.value.set(wd.x, 0, wd.z);
  }

  setQuality(q) {
    if (!this.impMesh) return;
    const f = Math.max(0.25, Math.min(1, q.density / this.planDensity));
    this.activeN = Math.max(this.nSpecial, Math.floor(this.N * f));
    this.impMesh.geometry.instanceCount = this.activeN;
    // LOD distances breathe a little with the detail setting
    const sc = 0.8 + 0.2 * Math.min(1.2, q.detail) / 1.0;
    const force = DEBUG.get('timp') === '1';
    LODTAB.forEach((r, i) => {
      const k = i === CLS.FOREST ? 1 : sc;
      if (force && i !== CLS.HERO) this.uLodTab.value[i].set(0.01, 0.02, 0.03, 0.04);
      else this.uLodTab.value[i].set(r[0] === 0.01 ? r[0] : r[0] * k, r[1] === 0.02 ? r[1] : r[1] * k, r[2] * k, r[3] * k);
    });
    for (let i = 0; i < 4; i++) { const v = this.uLodTab.value[i]; this.tabF[i * 4] = v.x; this.tabF[i * 4 + 1] = v.y; this.tabF[i * 4 + 2] = v.z; this.tabF[i * 4 + 3] = v.w; }
  }

  dispose() {
    if (this.ctx.shadows) for (const m of this.casters || []) this.ctx.shadows.unregister(m);
    this.ctx.scene.remove(this.group);
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }
}
