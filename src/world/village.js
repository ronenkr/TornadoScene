// THE VILLAGE: church (bell tower, spire, clock, open belfry with a swinging bell), four-sail windmill, open barn, ~60 houses
// and farmsteads with chimney smoke, lit windows, loose shutters, laundry, hanging signs, weathervanes and street lamps.
// Everything is generated procedurally at init (village_plan.js -> village_build.js / village_landmarks.js -> village_geo.js),
// merged into one mesh per 110 m cell (+ a hidden shadow-proxy mesh per cell) with a single uber surface shader
// (village_shaders.js).  Windows / movers are global meshes animated in the vertex shader; the windmill cap, sails, fantail
// and the bell are small dynamic meshes.  Everything is a pure function of state.t (private tables for sail / wind yaw).
import * as THREE from 'three';
import { terrainHeight } from './terrain_height.js';
import { createTimeline } from '../core/timeline.js';
import { createState } from '../core/state.js';
import { mulberry32 } from '../core/math.js';
import { makeDepthMaterial } from '../render/shadows.js';
import { Builder } from './village_geo.js';
import { house, shed, haystack, fence, lowWall, lampPost, laundry, gravestones, well } from './village_build.js';
import { church, windmill, barn } from './village_landmarks.js';
import { planVillage } from './village_plan.js';
import { VERT_STATIC, VERT_MOVER, FRAG_MAIN, VERT_GLASS, FRAG_GLASS, VERT_SMOKE, FRAG_SMOKE, SMOKE_N } from './village_shaders.js';

const TAU = Math.PI * 2;
const wrapPi = (a) => a - TAU * Math.round(a / TAU);
const DUR = 240;
const TAB_STEP = 0.1;
const SMOKE_WIND = 0.5;       // smoke travels at this fraction of the wind speed (shelter, boundary layer)
const SMOKE_LIFE = 9.0;       // seconds a puff lives (uSmokeLife)

// ---------------------------------------------------------------------------------------------------------------
// deterministic tables from a private copy of the timeline: sail angle (integral of windmillSpeed), windmill cap yaw
// (slow rate-limited follow of the wind direction) and weathervane yaw (quick follow). The shared wind direction flips by
// 180 degrees in one frame around t=182, so the visible parts must be smoothed by a pure function of time.
// ---------------------------------------------------------------------------------------------------------------
function buildTables() {
  const tl = createTimeline(), st = createState();
  const N = Math.ceil(DUR / TAB_STEP) + 2;
  const sail = new Float32Array(N), cap = new Float32Array(N), vane = new Float32Array(N), fan = new Float32Array(N);
  const fx = new Float32Array(N), fz = new Float32Array(N);       // cumulative smoke-level wind displacement (m)
  let capY = 0, vaneY = 0, tgtCap = 0, tgtVane = 0, init = false, sa = 0, fa = 0, prevCap = 0, cx = 0, cz = 0, w0x = 0, w0z = 0;
  for (let i = 0; i < N; i++) {
    const t = Math.min(DUR, i * TAB_STEP);
    tl.evaluate(t, st);
    const dx = st.wind.dir.x, dz = st.wind.dir.z;
    // wind at chimney height: the shared windAt() speed law at its mean gust, scaled for the sheltered village level
    const ws = SMOKE_WIND * st.wind.speed * (0.55 + 0.94 * (0.35 + 1.1 * st.wind.gust));
    const wx = dx * ws, wz = dz * ws;
    if (i === 0) { w0x = wx; w0z = wz; } else { cx += wx * TAB_STEP; cz += wz * TAB_STEP; }
    fx[i] = cx; fz[i] = cz;
    if (Math.hypot(dx, dz) > 0.5) {                     // (the flip passes through a zero vector: hold the last target)
      tgtCap = Math.atan2(-dx, -dz);                      // sails face upwind
      tgtVane = Math.atan2(dz, -dx);                      // vane arrow points upwind (convention of VERT_MOVER type 4)
    }
    if (!init) { capY = tgtCap; vaneY = tgtVane; prevCap = capY; init = true; }
    if (i > 0) {
      let e = wrapPi(tgtCap - capY);
      let s = e * (1 - Math.exp(-TAB_STEP / 5.0));
      const m = 0.085 * TAB_STEP;
      capY += Math.max(-m, Math.min(m, s));
      e = wrapPi(tgtVane - vaneY);
      s = e * (1 - Math.exp(-TAB_STEP / 0.55));
      const mv = 1.6 * TAB_STEP;
      vaneY += Math.max(-mv, Math.min(mv, s));
      sa += st.windmillSpeed * TAB_STEP;
      fa += (st.windmillSpeed * 0.35 + 0.6) * TAB_STEP + Math.abs(capY - prevCap) * 7.0;
    }
    prevCap = capY;
    sail[i] = sa; cap[i] = capY; vane[i] = vaneY; fan[i] = fa;
  }
  return { sail, cap, vane, fan, fx, fz, w0x, w0z };
}
function look(tab, t) {
  const f = Math.max(0, Math.min(DUR, t)) / TAB_STEP, i = Math.floor(f), k = f - i;
  return tab[i] + (tab[Math.min(tab.length - 1, i + 1)] - tab[i]) * k;
}

// cumulative wind displacement at time t (before t=0 the wind of t=0 is extrapolated)
function lookF(tab, w0, t) { return t <= 0 ? w0 * t : look(tab, t); }

const DEBUG_NAN = typeof location !== 'undefined' && /[?&]vdebug=1/.test(location.search);
const VHIDE = typeof location !== 'undefined' ? (new URLSearchParams(location.search).get('vhide') || '').split(',').filter(Boolean) : [];
const DITHER_DEPTH_FRAG = /* glsl */ `void main() { if (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) > 0.30) discard; gl_FragColor = vec4(1.0); }`;

export class VillageModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.group.name = 'village';
    this.meshes = [];
    this.casters = [];
    this.stats = { tris: 0, windows: 0, houses: 0, cells: 0, chimneys: 0 };
    this.own = {
      uLights: { value: 0 }, uClock: { value: 19 }, uDetail: { value: 1 }, uVaneYaw: { value: 0 },
      uSmokeLife: { value: SMOKE_LIFE }, uSmokeOn: { value: 1 }, uSmokeCalm: { value: 1 },
      uSmokeF: { value: Array.from({ length: SMOKE_N }, () => new THREE.Vector2()) },
      uFogCol: { value: new THREE.Vector3(0.6, 0.5, 0.45) }, uFogDens: { value: 1.2e-4 },
    };
    this._ready = false;
  }

  _mesh(geo, mat, name) {
    const m = new THREE.Mesh(geo, mat);
    m.name = name;
    if (VHIDE.some((h) => name.includes(h))) m.visible = false;
    this.group.add(m);
    this.meshes.push(m);
    return m;
  }

  async init() {
    const ctx = this.ctx, q = ctx.quality || { detail: 1, density: 1 };
    const yieldNow = () => new Promise((r) => setTimeout(r));
    ctx.progress && ctx.progress(0.0, 'village: plan');
    const plan = planVillage(ctx);
    await yieldNow();

    // ---- materials -------------------------------------------------------------------------------------------
    const mk = (o) => new THREE.ShaderMaterial({ uniforms: ctx.uniforms(this.own), ...o });
    this.matStatic = mk({ vertexShader: VERT_STATIC, fragmentShader: FRAG_MAIN, side: THREE.DoubleSide });
    this.matMover = mk({ vertexShader: VERT_MOVER, fragmentShader: FRAG_MAIN, side: THREE.DoubleSide });
    this.matGlass = mk({ vertexShader: VERT_GLASS, fragmentShader: FRAG_GLASS, side: THREE.FrontSide, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 });
    this.matSmoke = mk({ vertexShader: VERT_SMOKE, fragmentShader: FRAG_SMOKE, transparent: true, depthTest: false, depthWrite: false, side: THREE.DoubleSide });
    this.matProxy = new THREE.MeshBasicMaterial({ colorWrite: false });
    this.matSailDepth = makeDepthMaterial(THREE.DoubleSide);
    this.matSailDepth.fragmentShader = DITHER_DEPTH_FRAG;

    // ---- geometry --------------------------------------------------------------------------------------------
    const B = new Builder(110);
    const dyn = { bell: new Builder(), cap: new Builder(), sail: new Builder(), fan: new Builder() };
    const info = {};
    const items = plan.items;
    let nItems = 0;
    for (const it of items) {
      const depth = B.stack.length;
      try {
        switch (it.kind) {
          case 'church': info.church = church(B, { x: it.x, z: it.z, yaw: it.yaw, rng: it.rng, seed: 11, dynBell: dyn.bell }); break;
          case 'windmill': info.mill = windmill(B, { x: it.x, z: it.z, rng: it.rng, seed: 21, dynCap: dyn.cap, dynSail: dyn.sail, dynFan: dyn.fan }); break;
          case 'barn': barn(B, { x: it.x, z: it.z, yaw: it.yaw, rng: it.rng, seed: 31 }); break;
          case 'house': house(B, { ...it.spec, x: it.x, z: it.z, yaw: it.yaw }); this.stats.houses++; break;
          case 'shed': shed(B, { ...it.spec, x: it.x, z: it.z, yaw: it.yaw }); break;
          case 'haystack': haystack(B, it.x, it.z, it.r, it.h, it.seed); break;
          case 'fence': fence(B, it.pts, { seed: it.seed }); break;
          case 'lowwall': lowWall(B, it.pts, { h: it.h, t: it.t }); break;
          case 'laundry': laundry(B, it.a, it.b, it.rng, it.seed); break;
          case 'graves': gravestones(B, it.x, it.z, it.yaw, it.nx, it.nz, it.sx, it.sz, it.rng); break;
          case 'lamp': lampPost(B, it.x, it.z, it.yaw); break;
          case 'well': well(B, it.x, it.z, it.seed); break;
          default: break;
        }
      } catch (e) {
        console.error('[village] build failed for', it.kind, e);
        while (B.stack.length > depth) B.end();
      }
      if (DEBUG_NAN) this._scanNaN(B, it);
      nItems++;
      if (nItems % 12 === 0) { ctx.progress && ctx.progress(0.1 + 0.6 * nItems / items.length, 'village: buildings'); await yieldNow(); }
    }
    // keep only the small facts other code needs (the full church info references the Builder and all its typed arrays)
    const slim = {};
    if (info.church) slim.church = { bell: info.church.bell, top: info.church.top, tower: info.church.tower, yF: info.church.yF };
    if (info.mill) slim.mill = { x: info.mill.x, z: info.mill.z, top: info.mill.top, hubY: info.mill.hubY };
    this.info = slim;
    this.stats.windows = B.out.windows;

    // ---- per-cell meshes + hidden shadow proxies -----------------------------------------------------------------
    ctx.progress && ctx.progress(0.75, 'village: meshes');
    B.cells.forEach((c) => {
      if (c.main.nv > 0) {
        const m = this._mesh(c.main.toGeometry(), this.matStatic, 'village_cell_' + c.key);
        this.stats.tris += c.main.triCount;
        this.stats.cells++;
      }
      if (c.proxy.nv > 0) {
        const pm = new THREE.Mesh(c.proxy.toGeometry(), this.matProxy);
        pm.name = 'village_proxy_' + c.key;
        pm.layers.set(3);                                  // shadow layer only: never drawn by the main camera
        this.group.add(pm);
        this.casters.push(pm);
        this.stats.proxyTris = (this.stats.proxyTris || 0) + c.proxy.triCount;
      }
    });
    if (B.glass.nv > 0) {
      const g = this._mesh(B.glass.toGeometry(), this.matGlass, 'village_glass');
      g.frustumCulled = false;
      this.stats.tris += B.glass.triCount;
    }
    if (B.mover.nv > 0) {
      const g = this._mesh(B.mover.toGeometry(), this.matMover, 'village_movers');
      g.frustumCulled = false;
      this.stats.tris += B.mover.triCount;
    }

    // ---- dynamic: windmill cap + sails + fantail, church bell ---------------------------------------------------------
    const dynGeo = (b) => { const c = b.cells.get('0,0'); return c && c.main.nv > 0 ? c.main.toGeometry() : null; };
    if (info.mill) {
      const mill = info.mill;
      this.capGroup = new THREE.Group();
      this.capGroup.position.set(mill.x, mill.top, mill.z);
      const gc = dynGeo(dyn.cap), gs = dynGeo(dyn.sail), gf = dynGeo(dyn.fan);
      this.capMesh = gc && new THREE.Mesh(gc, this.matStatic);
      this.sailMesh = gs && new THREE.Mesh(gs, this.matStatic);
      this.fanMesh = gf && new THREE.Mesh(gf, this.matStatic);
      if (this.capMesh) { this.capMesh.name = 'windmill_cap'; this.capGroup.add(this.capMesh); }
      if (this.sailMesh) { this.sailMesh.name = 'windmill_sails'; this.sailMesh.position.set(0, 1.45, 4.4); this.capGroup.add(this.sailMesh); }
      if (this.fanMesh) { this.fanMesh.name = 'windmill_fan'; this.fanMesh.position.set(0, 0.6, -7.4); this.capGroup.add(this.fanMesh); }
      this.group.add(this.capGroup);
      if (gc) this.stats.tris += gc.index.count / 3;
      if (gs) this.stats.tris += gs.index.count / 3;
      if (gf) this.stats.tris += gf.index.count / 3;
    }
    if (info.church && info.church.bell) {
      const gb = dynGeo(dyn.bell);
      if (gb) {
        this.bellMesh = new THREE.Mesh(gb, this.matStatic);
        this.bellMesh.name = 'church_bell';
        this.bellMesh.rotation.order = 'YXZ';
        const p = info.church.bell.pivot;
        this.bellMesh.position.set(p[0], p[1], p[2]);
        this.bellYaw = info.church.bell.yaw;
        this.bellMesh.rotation.y = this.bellYaw;
        this.group.add(this.bellMesh);
        this.stats.tris += gb.index.count / 3;
      }
    }

    // ---- smoke (overlay, instanced billboards) ----------------------------------------------------------------------
    this._buildSmoke(B.out.smoke);

    ctx.scene.add(this.group);

    // ---- shadows ----------------------------------------------------------------------------------------------------
    if (ctx.shadows) {
      for (const pm of this.casters) ctx.shadows.register(pm, { cascades: [1] });
      if (this.sailMesh) ctx.shadows.register(this.sailMesh, { depthMaterial: this.matSailDepth, cascades: [1] });
      if (this.capMesh) ctx.shadows.register(this.capMesh, { cascades: [1] });
      if (this.fanMesh) ctx.shadows.register(this.fanMesh, { depthMaterial: this.matSailDepth, cascades: [1] });
    }

    this.tabs = buildTables();
    this.setQuality(q);
    this._ready = true;
    ctx.progress && ctx.progress(1.0, 'village: done');
    window.__village = { stats: this.stats, info: slim, plan: { items: items.length }, cells: [...B.cells.keys()], group: this.group };
    console.info(`[village] ${this.stats.houses} houses, ${items.length} items, ${this.stats.windows} windows, ${this.stats.cells} cells, ${Math.round(this.stats.tris)} tris (+${this.stats.proxyTris || 0} shadow), ${B.out.smoke.length} chimneys`);
  }

  _scanNaN(B, it) {
    const chans = [B.glass, B.mover];
    B.cells.forEach((c) => { chans.push(c.main, c.proxy); });
    for (const ch of chans) {
      const from = ch._scanned || 0;
      for (let i = from * 3; i < ch.nv * 3; i++) if (!Number.isFinite(ch.pos[i])) { console.error('[village] NaN position in', it.kind, JSON.stringify(it).slice(0, 200)); break; }
      ch._scanned = ch.nv;
    }
  }

  _buildSmoke(emitters) {
    const rng = mulberry32(5551);
    const list = [];
    for (const e of emitters) {
      const on = rng() < 0.74;
      const seed = rng();
      if (!on) continue;
      list.push({ p: e.p, k: (0.55 + 0.45 * rng()) * (e.k || 1), seed });
    }
    this.stats.chimneys = list.length;
    const PUFFS = 22;
    const n = list.length * PUFFS;
    if (n === 0) return;
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(12), 3));
    g.setAttribute('aCorner', new THREE.BufferAttribute(new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const src = new Float32Array(n * 4), sd = new Float32Array(n * 4);
    let o = 0;
    for (let j = 0; j < PUFFS; j++) {                      // puff-major so that truncating the instance count thins every plume evenly
      for (const e of list) {
        src[o * 4] = e.p[0]; src[o * 4 + 1] = e.p[1]; src[o * 4 + 2] = e.p[2]; src[o * 4 + 3] = e.k;
        sd[o * 4] = e.seed; sd[o * 4 + 1] = (j + rng() * 0.5) / PUFFS; sd[o * 4 + 2] = rng(); sd[o * 4 + 3] = 0;
        o++;
      }
    }
    g.setAttribute('aSrc', new THREE.InstancedBufferAttribute(src, 4));
    g.setAttribute('aSeed', new THREE.InstancedBufferAttribute(sd, 4));
    g.instanceCount = n;
    this.smokeTotal = n;
    this.smokeMesh = new THREE.Mesh(g, this.matSmoke);
    this.smokeMesh.frustumCulled = false;
    this.smokeMesh.name = 'village_smoke';
    if (VHIDE.includes('smoke')) this.smokeMesh.visible = false;
    this.ctx.overlay.add(this.smokeMesh);
  }

  setQuality(q) {
    if (!q) return;
    this.own.uDetail.value = Math.max(0, Math.min(1, q.detail === undefined ? 1 : q.detail));
    if (this.smokeMesh) this.smokeMesh.geometry.instanceCount = Math.max(1, Math.floor(this.smokeTotal * Math.min(1, 0.35 + 0.65 * (q.density === undefined ? 1 : q.density))));
  }

  update(state, dt) {
    if (!this._ready) return;
    const t = state.t, U = this.own;
    U.uLights.value = state.villageLights;
    U.uClock.value = 18.9 + (t / DUR) * 0.55;
    U.uVaneYaw.value = look(this.tabs.vane, t);
    const f = state.fog;
    if (f) { U.uFogCol.value.set(f.color.r, f.color.g, f.color.b); U.uFogDens.value = f.density; }
    // smoke: downwind displacement of a puff of age a = integral of the smoke-level wind over its last a*life seconds
    const tb = this.tabs, F = U.uSmokeF.value, fx0 = lookF(tb.fx, tb.w0x, t), fz0 = lookF(tb.fz, tb.w0z, t);
    for (let k = 0; k < SMOKE_N; k++) {
      const tau = t - (k / (SMOKE_N - 1)) * SMOKE_LIFE;
      F[k].set(fx0 - lookF(tb.fx, tb.w0x, tau), fz0 - lookF(tb.fz, tb.w0z, tau));
    }
    const sp = F[1].length() / (SMOKE_LIFE / (SMOKE_N - 1));        // current smoke-level wind speed (m/s)
    U.uSmokeCalm.value = 1 - Math.max(0, Math.min(1, (sp - 1.2) / 9));
    if (this.capGroup) {
      this.capGroup.rotation.y = look(this.tabs.cap, t);
      if (this.sailMesh) this.sailMesh.rotation.z = look(this.tabs.sail, t);
      if (this.fanMesh) this.fanMesh.rotation.x = look(this.tabs.fan, t);
    }
    if (this.bellMesh) {
      const a = state.bell;
      const swing = a * 0.9 * Math.sin(t * 2.55 + 0.7) * (0.88 + 0.12 * Math.sin(t * 0.41));
      this.bellMesh.rotation.z = swing;
    }
  }

  dispose() {
    const ctx = this.ctx;
    if (ctx.shadows) for (const m of [...this.casters, this.sailMesh, this.capMesh, this.fanMesh]) if (m) ctx.shadows.unregister(m);
    ctx.scene.remove(this.group);
    if (this.smokeMesh) ctx.overlay.remove(this.smokeMesh);
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    if (this.smokeMesh) this.smokeMesh.geometry.dispose();
    for (const m of [this.matStatic, this.matMover, this.matGlass, this.matSmoke, this.matProxy, this.matSailDepth]) if (m) m.dispose();
  }
}
