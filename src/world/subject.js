// THE BYSTANDER - the emotional centre of the film. A procedural, rigged, wind-driven figure:
//   * skeleton + stateless pose (subject_rig.js)      - a pure function of film time and state.subject (seekable, deterministic)
//   * SDF-sculpted head / hands / boots (subject_head.js), row-lofted clothing (subject_cloth.js), hair locks (subject_hair.js)
//   * shaders (subject_shaders.js): GPU skinning, stateless cloth / scarf / hair response to windAt(), waxed canvas, wool, skin, eyes
// The figure's feet are at state.subject.pos, the group is rotated by state.subject.yaw.
import * as THREE from 'three';
import { terrainHeight } from './terrain_height.js';
import { Pose, NB } from './subject_rig.js';
import { buildHead, buildHand, buildBoots, buildEyes } from './subject_head.js';
import { buildCoat, buildCollar, buildSleeve, buildTrouser, buildScarfWrap, buildScarfEnd } from './subject_cloth.js';
import { createSubjectMaterials } from './subject_shaders.js';
import { buildContactShadow } from './subject_ground.js';

const yieldNow = () => new Promise((r) => setTimeout(r));
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);

export class SubjectModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.group.name = 'subject';
    this.pose = new Pose();
    this.meshes = {};
    this._yaw = 0; this._px = 0; this._py = 0; this._pz = 0;
    this._ground = (lx, lz) => {
      const c = Math.cos(this._yaw), s = Math.sin(this._yaw);
      return terrainHeight(this._px + c * lx + s * lz, this._pz - s * lx + c * lz) - this._py;
    };
    this.stats = { buildMs: 0, verts: 0, tris: 0 };
  }

  async init() {
    const ctx = this.ctx, T0 = performance.now();
    const prog = (f, l) => { try { ctx.progress && ctx.progress(f, l); } catch (e) { /* ignore */ } };
    const detail = ctx.quality && ctx.quality.detail !== undefined ? ctx.quality.detail : 1;
    const rnd = ctx.rng(20240611);

    // ---- shared uniforms: the bone palette and collision proxies are written in place every frame
    this.U = {
      uBones: { value: this.pose.skin },
      uCaps: { value: this.pose.caps },
      uFig: { value: new THREE.Vector4(1, parseFloat(new URLSearchParams(location.search).get('sj_view') || '0') || 0, 0, 0) },   // y: debug view (?sj_view=1 albedo, 2 normal, 3 shadow, 4 no sheen)
    };
    this.mats = createSubjectMaterials(ctx, this.U);

    // ---- geometry
    prog(0.05, 'subject: head');
    await yieldNow();
    const hHead = detail >= 0.95 ? 0.0027 : detail >= 0.65 ? 0.0034 : 0.0045;
    const skin = buildHead(hHead);
    const hands = buildHand(detail >= 0.65 ? 0.0030 : 0.0040);
    skin.append(hands.right); skin.append(hands.left);
    prog(0.35, 'subject: boots');
    await yieldNow();
    const boots = buildBoots(detail >= 0.65 ? 0.0035 : 0.0048);
    const bootMesh = boots.right; bootMesh.append(boots.left);
    const eyes = buildEyes(detail >= 0.65 ? 40 : 24, detail >= 0.65 ? 26 : 16);
    prog(0.5, 'subject: clothing');
    await yieldNow();
    const cloth = buildCoat(rnd);
    cloth.append(buildCollar(rnd));
    cloth.append(buildSleeve('R', rnd)); cloth.append(buildSleeve('L', rnd));
    cloth.append(buildTrouser('R', rnd)); cloth.append(buildTrouser('L', rnd));
    await yieldNow();
    const wool = buildScarfWrap(rnd);
    wool.append(buildScarfEnd({ x0: -0.040, y0: 1.468, len: 0.62, width: 0.150, twist: 0.50, seed: 0.31, drift: -0.020 }, rnd));
    wool.append(buildScarfEnd({ x0: 0.062, y0: 1.456, len: 0.47, width: 0.140, twist: -0.40, seed: 0.77, drift: 0.030 }, rnd));

    // ---- meshes
    const add = (name, mesh, mat, depth, cast = true) => {
      const g = mesh.toGeometry(THREE);
      const o = new THREE.Mesh(g, mat);
      o.name = 'subject-' + name; o.frustumCulled = false;
      this.group.add(o); this.meshes[name] = o;
      this.stats.verts += mesh.count; this.stats.tris += mesh.idx.length / 3;
      return o;
    };
    const mC = add('cloth', cloth, this.mats.cloth);
    const mW = add('wool', wool, this.mats.wool);
    const mS = add('skin', skin, this.mats.skin);
    const mB = add('boots', bootMesh, this.mats.boot);
    const mE = add('eyes', eyes, this.mats.eye);
    ctx.scene.add(this.group);
    // shadow casters (hero cascade only; hair and eyes are covered by the head volume)
    ctx.shadows.register(mC, { depthMaterial: this.mats.depth.cloth, cascades: [0] });
    ctx.shadows.register(mW, { depthMaterial: this.mats.depth.wool, cascades: [0] });
    ctx.shadows.register(mS, { depthMaterial: this.mats.depth.skin, cascades: [0] });
    ctx.shadows.register(mB, { depthMaterial: this.mats.depth.boot, cascades: [0] });

    // hair is optional (own file); a failure there must never take the figure down
    try {
      const hm = await import('./subject_hair.js');
      prog(0.8, 'subject: hair');
      await yieldNow();
      const hair = hm.buildHair(ctx.rng(777), { detail });
      const mH = add('hair', hair, this.mats.hair);
      mH.renderOrder = 1;
    } catch (e) {
      if (!/Failed to fetch dynamically imported module|Failed to resolve module/.test(String(e && e.message))) console.warn('[subject] hair unavailable:', e);
    }
    this.stats.buildMs = performance.now() - T0;
    prog(1, 'subject');
  }

  update(state, dt) {
    const s = state.subject, g = this.group;
    this._px = s.pos.x; this._py = s.pos.y; this._pz = s.pos.z; this._yaw = s.yaw;
    g.position.copy(s.pos);
    g.rotation.y = s.yaw;
    if (!this.contact) {                       // the contact shadow follows the terrain under the boots (built once the figure's position is known)
      try { this.contact = buildContactShadow(this._ground); this.group.add(this.contact); } catch (e) { console.warn('[subject] contact shadow unavailable:', e); this.contact = {}; }
    }
    if (this.contact && this.contact.material) {                 // the boots move apart / forward as the figure braces into the wind
      const u = this.contact.material.uniforms, ln = clamp(s.lean || 0, 0, 1), fx = 0.103 + 0.038 * ln;
      u.uFootR.value.set(fx, -0.128 - 0.010 * ln, 0.050, 0.150); u.uFootL.value.set(-fx, -0.053 + 0.012 * ln, 0.050, 0.150);
    }
    const eye = state.storm && state.storm.eye ? state.storm.eye.amount : 0;
    const w = state.wind;
    // wind strength felt by the body (the GLSL windAt adds gust fronts and the vortex on top; the eye is dead calm)
    const windK = clamp((w.speed * (0.55 + 0.9 * w.gust)) / 20, 0, 1) * (1 - eye);
    // model-space wind direction (the figure is rotated by yaw): used by the rig for bracing and by nothing else
    const c = Math.cos(s.yaw), sn = Math.sin(s.yaw);
    const wx = w.dir.x, wz = w.dir.z;
    const mx = c * wx - sn * wz, mz = sn * wx + c * wz;
    this.pose.update({
      t: state.t, lean: s.lean, breath: s.breath, headYaw: s.headYaw, headPitch: s.headPitch, armRaise: s.armRaise,
      windK, windDirX: mx, windDirZ: mz, eye, ground: this._ground,
    });
  }

  setQuality(q) {
    // geometry detail is fixed at init; only the hair's alpha edge depends on the tier (alpha-to-coverage needs the MSAA scene target)
    const m = this.mats && this.mats.hair;
    if (!m || !q) return;
    const a2c = q.msaa >= 2;
    if (m.alphaToCoverage !== a2c) { m.alphaToCoverage = a2c; m.defines = a2c ? { SJ_HAIR: '', A2C: '' } : { SJ_HAIR: '' }; m.needsUpdate = true; }
  }

  dispose() {
    this.ctx.scene.remove(this.group);
    for (const k in this.meshes) { this.meshes[k].geometry.dispose(); this.ctx.shadows.unregister(this.meshes[k]); }
    if (this.contact && this.contact.geometry) { this.group.remove(this.contact); this.contact.geometry.dispose(); this.contact.material.dispose(); }
  }
}
