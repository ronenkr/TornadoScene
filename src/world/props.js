// PropsModule - the static world dressing: fence line + gate + story props around the knoll, power poles with sagging wires,
// round hay bales on the stubble fields, a rusty tractor parked inside the field gate, a wagon and trough near the farmstead.
//
// Everything is baked once at init (deterministic, seeded) into a handful of merged meshes / one instanced mesh per area; the
// only per-frame work is the shared uniforms. Surfaces use shadeSurf (+ procedural weathering from props_geo.js). Poles sway a few
// cm in the wind (vertex shader, POLE_SWAY). Wires are camera-facing ribbons drawn in the OVERLAY pass (real alpha blending for
// sub-pixel lines, analytic anti-aliasing, manual depth test) that vibrate like taut strings in proportion to windAt().
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { terrainHeight, terrainNormal } from './terrain_height.js';
import { ROADS, VILLAGE } from './layout.js';
import { GeoBuilder, PROP_SURF, offsetPoly, polyLen, polyAt } from './props_geo.js';
import * as I from './props_items.js';

const TAU = Math.PI * 2;

// ------------------------------------------------------------------------------------------------------------------------
// shaders
// ------------------------------------------------------------------------------------------------------------------------
// pole top displacement in the wind (metres): a slender pole bends ~7 cm at its crossarm in a 20 m/s gale; hAbove = height above the ground
const POLE_SWAY = /* glsl */ `
vec3 poleSway(vec3 p, float hAbove) {
  float f = hAbove * (1.0 / 9.6); f *= f;
  vec3 w = windAt(p);
  return vec3(w.x, 0.0, w.z) * (0.0035 * f);
}
`;

const PROP_VERT = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.wind}
${POLE_SWAY}
attribute vec3 aCol; attribute vec4 aInfo; attribute vec2 aUv; attribute float aH; attribute float aSeed;
varying vec3 vW; varying vec3 vN; varying vec3 vCol; varying vec4 vInfo; varying vec2 vUv; varying float vH; varying float vSeed;
void main() {
  vec4 lp = vec4(position, 1.0);
  vec3 ln = normal;
  float sd = aSeed;
  #ifdef USE_INSTANCING
    lp = instanceMatrix * lp;
    ln = mat3(instanceMatrix) * ln;
    sd += fract(instanceMatrix[3].x * 0.0371 + instanceMatrix[3].z * 0.0713);
  #endif
  vec4 w = modelMatrix * lp;
  #ifdef POLE_SWAY
    w.xyz += poleSway(w.xyz, max(aH, 0.0));
  #endif
  vW = w.xyz; vN = normalize(mat3(modelMatrix) * ln);
  vCol = aCol; vInfo = aInfo; vUv = aUv; vH = aH; vSeed = sd;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

const PROP_FRAG = /* glsl */ `
${GLSL.standard}
${PROP_SURF}
uniform sampler2D uSignTex;
varying vec3 vW; varying vec3 vN; varying vec3 vCol; varying vec4 vInfo; varying vec2 vUv; varying float vH; varying float vSeed;
void main() {
  Surf s = defaultSurf();
  vec3 N = normalize(vN + vec3(0.0, 1e-5, 0.0)); if (!gl_FrontFacing) N = -N;
  vec3 V = normalize(uCamPos - vW);
  int mat = int(vInfo.w + 0.5);
  float h = max(vH, 0.0);
  if (mat == 13) {
    vec4 d = texture2D(uSignTex, vUv);
    s.albedo = d.rgb * (0.9 + 0.2 * vnoise(vW.xy * 5.0 + vW.z * 3.0));
    s.rough = 0.7; s.spec = 0.04;
  } else {
    propSurf(s, mat, vCol, vUv, vW, h, vSeed);
  }
  s.rough = min(s.rough, vInfo.x + 0.15); s.spec = max(s.spec, vInfo.y * 0.8);
  s.N = N; s.V = V; s.P = vW;
  s.ao = vInfo.z * (0.55 + 0.45 * smoothstep(0.0, 0.4, h));
  s.shadow = sunVisibility(vW + N * 0.02);
  s.wet = uStormMisc.z * 0.45;
  vec3 col = shadeSurf(s);
  col += propRim(s.albedo, N, V) * s.shadow;
  if (!(col.r >= 0.0 && col.g >= 0.0 && col.b >= 0.0)) col = vec3(0.0);
  gl_FragColor = vec4(col, 1.0);
}`;

const WIRE_VERT = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.wind}
${POLE_SWAY}
attribute vec3 aNext; attribute float aSide; attribute vec4 aW; attribute vec2 aSpan; attribute vec3 aCol;
varying vec3 vW; varying vec3 vT; varying float vSide; varying vec3 vCol; varying vec3 vPx;
// aW = (radius, sway weight, seed, attach height above ground for pole wires / 0 for fence wires)
vec3 swayPoint(vec3 p, float t, vec4 wd) {
  vec3 w = windAt(p);
  float s = clamp(t, 0.0, 1.0);
  float sh = sin(3.14159 * s);
  float spd = min(length(w.xz), 30.0);
  vec3 off = vec3(w.x, 0.0, w.z) * (0.010 * wd.y) * sh;                           // leans downwind in gusts
  // aeolian "whistle": standing-wave modes 1-3 of a taut string, amplitude grows with the wind and vanishes in the calm eye
  float ph = wd.z * 40.0 + p.x * 0.7 + p.z * 0.5;
  float vib = sin(3.14159 * s) * sin(uTime * (5.5 + 3.0 * wd.z) + ph)
            + 0.55 * sin(6.28318 * s) * sin(uTime * (11.0 + 5.0 * wd.z) + ph * 1.7)
            + 0.30 * sin(9.42478 * s) * sin(uTime * (17.0 + 6.0 * wd.z) + ph * 2.3);
  off.y += 0.0011 * wd.y * spd * vib + 0.0006 * wd.y * spd * sh * sin(uTime * 1.7 + wd.z * 9.0);
  off.xz += 0.0006 * wd.y * spd * vib * vec2(-w.z, w.x) / max(spd, 1.0);            // a little cross-wind shimmer
  if (wd.w > 0.0) off += poleSway(p, wd.w) * (1.0 - sh);                           // the wire ends follow the swaying pole tops
  return p + off;
}
void main() {
  vec3 p0 = swayPoint(position, aSpan.x, aW);
  vec3 p1 = swayPoint(aNext, aSpan.y, aW);
  vec4 v0 = viewMatrix * vec4(p0, 1.0), v1 = viewMatrix * vec4(p1, 1.0);
  vec4 c0 = projectionMatrix * v0;
  vec2 s0 = v0.xy / max(-v0.z, 0.05), s1 = v1.xy / max(-v1.z, 0.05);
  vec2 dirv = (s1 - s0) * vec2(projectionMatrix[0][0] * uResolution.x, projectionMatrix[1][1] * uResolution.y);
  float dl = length(dirv);
  vec2 d = dl > 1e-6 ? dirv / dl : vec2(1.0, 0.0);
  vec2 nrm = vec2(-d.y, d.x);
  float pxPerM = projectionMatrix[1][1] * 0.5 * uResolution.y / max(-v0.z, 0.1);
  float widthPx = 2.0 * aW.x * pxPerM;                       // true projected width of the wire (often << 1 px)
  float ribbonPx = max(widthPx + 1.0, 2.0);                  // the quad is always wide enough for an analytic anti-aliased line
  vec2 offNdc = nrm * aSide * ribbonPx * 2.0 / uResolution * 0.5;
  gl_Position = c0;
  gl_Position.xy += offNdc * c0.w;
  vW = p0; vT = normalize(p1 - p0); vSide = aSide; vCol = aCol;
  vPx = vec3(widthPx, ribbonPx * 0.5, -v0.z);
}`;

// Wires live in the OVERLAY pass (after the atmosphere composite): sub-pixel lines need real alpha blending, an MSAA resolve
// (depth of sample 0) would erase or dash them. Occlusion by the opaque scene is tested manually against the scene depth.
const WIRE_FRAG = /* glsl */ `
${GLSL.standard}
${GLSL.sceneDepth}
varying vec3 vW; varying vec3 vT; varying float vSide; varying vec3 vCol; varying vec3 vPx;
uniform float uWireDim;
void main() {
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  float vis = clamp((zs - vPx.z) / (0.06 + 0.002 * vPx.z) + 0.5, 0.0, 1.0);
  float w = vPx.x, dpx = abs(vSide) * vPx.y;
  float alpha = w >= 1.0 ? clamp(w * 0.5 + 0.5 - dpx, 0.0, 1.0) : w * clamp(1.0 - dpx, 0.0, 1.0);
  vec3 toCam = uCamPos - vW;
  float dist = length(toCam);
  alpha *= vis * uWireDim * exp(-dist * (1.0 / 2400.0));     // thin wires melt into the haze; uWireDim fades them when the camera looks up into the storm
  if (alpha < 0.003) discard;
  vec3 T = normalize(vT), V = toCam / max(dist, 1e-3);
  vec3 Nc = normalize(V - T * dot(T, V) + 1e-4);
  vec3 Bn = normalize(cross(T, Nc));
  float a = clamp(vSide, -1.0, 1.0) * 0.85;
  vec3 N = normalize(Nc * sqrt(max(1.0 - a * a, 0.0)) + Bn * a);
  Surf s = defaultSurf();
  s.albedo = vCol; s.N = N; s.V = V; s.P = vW; s.rough = 0.5; s.spec = 0.3;
  s.shadow = sunVisibility(vW);
  vec3 col = shadeSurf(s);
  // Kajiya-Kay highlight: thin metal wires flash when the sun sits on their reflection cone (strong in contre-jour). A real wire only
  // covers a fraction of a pixel but its glint is orders of magnitude brighter than the diffuse term, so the glint gets a coverage boost.
  vec3 L = normalize(uSunDir);
  float TL = dot(T, L), TV = dot(T, V);
  float kk = TL * TV + sqrt(max(1.0 - TL * TL, 0.0)) * sqrt(max(1.0 - TV * TV, 0.0));
  float sp = pow(clamp(kk, 0.0, 1.0), 28.0);
  float fwd = pow(clamp(dot(-V, L) * 0.5 + 0.5, 0.0, 1.0), 4.0);
  vec3 glint = uSunColor * s.shadow * (sp * 0.9 + fwd * 0.35 * (1.0 - a * a)) * 0.9;
  float gA = clamp(alpha * 2.5, 0.0, 1.0);
  gl_FragColor = vec4(col * alpha + glint * gA, alpha);
}`;

// ------------------------------------------------------------------------------------------------------------------------
class WireBuilder {
  constructor() { this.P = []; this.NX = []; this.SD = []; this.W = []; this.SP = []; this.C = []; this.idx = []; }
  /** points: array of THREE.Vector3 (rest positions); radius metres; amp = sway weight; seed 0..1; hAttach = attach height above ground of a swaying pole (0 = none) */
  add(points, radius, amp, seed, color, t0 = 0, t1 = 1, hAttach = 0) {
    const n = points.length;
    for (let i = 0; i < n - 1; i++) {
      const a = points[i], b = points[i + 1];
      const ta = t0 + (t1 - t0) * (i / (n - 1)), tb = t0 + (t1 - t0) * ((i + 1) / (n - 1));
      const base = this.P.length / 3;
      const push = (p, nx, side, ts, to) => { this.P.push(p.x, p.y, p.z); this.NX.push(nx.x, nx.y, nx.z); this.SD.push(side); this.W.push(radius, amp, seed, hAttach); this.SP.push(ts, to); this.C.push(color[0], color[1], color[2]); };
      push(a, b, -1, ta, tb); push(a, b, 1, ta, tb); push(b, a, 1, tb, ta); push(b, a, -1, tb, ta);
      this.idx.push(base, base + 1, base + 3, base, base + 3, base + 2);
    }
  }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.P, 3));
    g.setAttribute('aNext', new THREE.Float32BufferAttribute(this.NX, 3));
    g.setAttribute('aSide', new THREE.Float32BufferAttribute(this.SD, 1));
    g.setAttribute('aW', new THREE.Float32BufferAttribute(this.W, 4));
    g.setAttribute('aSpan', new THREE.Float32BufferAttribute(this.SP, 2));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.C, 3));
    g.setIndex(this.P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere();
    g.boundingSphere.radius += 5;
    return g;
  }
}

class Buckets {
  constructor(cell, mk) { this.cell = cell; this.map = new Map(); this.mk = mk; }
  get(x, z) {
    const key = Math.floor(x / this.cell) + ',' + Math.floor(z / this.cell);
    let v = this.map.get(key);
    if (!v) { v = this.mk(); this.map.set(key, v); }
    return v;
  }
}

function makeSignTexture(rng) {
  const W = 1024, H = 432;
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#1b2a20'; g.fillRect(0, 0, W, H);
  // paint unevenness
  for (let i = 0; i < 260; i++) { g.fillStyle = `rgba(${20 + rng() * 25},${35 + rng() * 25},${25 + rng() * 15},${0.12 + rng() * 0.2})`; g.fillRect(rng() * W, rng() * H, 40 + rng() * 160, 3 + rng() * 18); }
  // border
  g.strokeStyle = '#d8cfae'; g.lineWidth = 11; g.strokeRect(24, 24, W - 48, H - 48);
  g.lineWidth = 3; g.strokeRect(46, 46, W - 92, H - 92);
  // hand-painted lettering: per-letter jitter
  const word = 'STILLWATER';
  g.textBaseline = 'alphabetic'; g.fillStyle = '#e6dcc0';
  g.font = 'bold 150px Georgia, "Times New Roman", serif';
  let x = 118;
  for (const ch of word) {
    const w = g.measureText(ch).width;
    g.save(); g.translate(x + w / 2, 218 + (rng() - 0.5) * 8); g.rotate((rng() - 0.5) * 0.06); g.fillText(ch, -w / 2, 0); g.restore();
    if (rng() < 0.3) { g.fillStyle = 'rgba(230,220,192,0.85)'; g.fillRect(x + w * 0.4 + rng() * 10, 220, 4 + rng() * 3, 14 + rng() * 40); g.fillStyle = '#e6dcc0'; }
    x += w * 0.97;
  }
  g.font = 'italic 78px Georgia, serif'; g.fillText('1 mile', 130, 346);
  // arrow
  g.fillStyle = '#e6dcc0'; g.beginPath(); g.moveTo(520, 326); g.lineTo(790, 326); g.lineTo(790, 296); g.lineTo(880, 340); g.lineTo(790, 384); g.lineTo(790, 354); g.lineTo(520, 354); g.closePath(); g.fill();
  // wear: scratches, flaking, speckle, dark rim
  for (let i = 0; i < 420; i++) { g.fillStyle = `rgba(${20 + rng() * 25},${30 + rng() * 25},${22 + rng() * 15},${0.3 + rng() * 0.5})`; g.fillRect(rng() * W, rng() * H, 1 + rng() * 5, 1 + rng() * 4); }
  for (let i = 0; i < 40; i++) { g.strokeStyle = `rgba(14,18,14,${0.25 + rng() * 0.3})`; g.lineWidth = 1 + rng() * 2; g.beginPath(); const x0 = rng() * W, y0 = rng() * H; g.moveTo(x0, y0); g.lineTo(x0 + (rng() - 0.5) * 120, y0 + (rng() - 0.5) * 30); g.stroke(); }
  const grad = g.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, W * 0.62); grad.addColorStop(0, 'rgba(0,0,0,0)'); grad.addColorStop(1, 'rgba(0,0,0,0.45)');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

// ------------------------------------------------------------------------------------------------------------------------
export class PropsModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.group = new THREE.Group();
    this.meshes = [];
    this.wireMeshes = [];   // drawn in the overlay pass (alpha-blended thin lines)
    this.stats = { tris: 0, draws: 0 };
    this.layout = {};     // world positions of the hero props (used by test tooling / other modules)
  }

  async init() {
    const ctx = this.ctx;
    const rng = ctx.rng(20250611);
    let sign = null;
    try { sign = makeSignTexture(ctx.rng(77)); } catch (e) { sign = null; }
    if (!sign) { sign = new THREE.DataTexture(new Uint8Array([40, 60, 45, 255]), 1, 1); sign.needsUpdate = true; }
    const U = ctx.uniforms({ uSignTex: { value: sign } });
    this.propMat = new THREE.ShaderMaterial({ vertexShader: PROP_VERT, fragmentShader: PROP_FRAG, uniforms: U, side: THREE.DoubleSide });
    this.poleMat = new THREE.ShaderMaterial({ vertexShader: PROP_VERT, fragmentShader: PROP_FRAG, uniforms: U, side: THREE.DoubleSide, defines: { POLE_SWAY: 1 } });
    this.wireMat = new THREE.ShaderMaterial({
      vertexShader: WIRE_VERT, fragmentShader: WIRE_FRAG, uniforms: ctx.uniforms({ uWireDim: { value: 1 } }), side: THREE.DoubleSide,
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mk = () => new GeoBuilder();
    const wires = new WireBuilder();
    const wiresNear = new WireBuilder();

    this.buildNear(rng, wiresNear);
    await this.yieldNow();
    this.buildPoles(rng, wires);
    this.buildBales(rng);
    this.buildFarm(rng);

    // wires -> meshes
    const addWire = (wb, name) => {
      if (!wb.P.length) return;
      const m = new THREE.Mesh(wb.geometry(), this.wireMat);
      m.name = name; m.frustumCulled = true; m.renderOrder = 2;
      ctx.overlay.add(m); this.meshes.push(m); this.wireMeshes.push(m);
    };
    addWire(wiresNear, 'props_wires_near');
    addWire(wires, 'props_wires');
    ctx.scene.add(this.group);
    let tris = 0;
    this.group.traverse((o) => { if (o.isMesh) { this.stats.draws++; const g = o.geometry; tris += (g.index ? g.index.count : g.attributes.position.count) / 3 * (o.isInstancedMesh ? o.count : 1); } });
    this.stats.tris = Math.round(tris);
  }

  yieldNow() { return new Promise((r) => setTimeout(r)); }

  _addMesh(builder, name, cascades, opts = {}) {
    if (!builder.vcount) return null;
    const g = builder.toGeometry({ groundH: opts.noGround ? null : terrainHeight });
    const m = new THREE.Mesh(g, opts.mat || this.propMat);
    m.name = name; m.frustumCulled = true;
    this.group.add(m); this.meshes.push(m);
    if (cascades) this.ctx.shadows.register(m, { cascades });
    return m;
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // near field: fence, gate, roadside story props (all within ~100 m of the subject)
  // ---------------------------------------------------------------------------------------------------------------------
  buildNear(rng, wires) {
    const TR = ROADS[0].pts;
    const west = offsetPoly(TR, 3.6);       // +d = west side of the track (travel direction south -> north)
    const east = offsetPoly(TR, -4.4);
    const S0 = polyLen(TR.slice(0, 3));      // arclength of the knoll (the origin is polyline vertex 2)
    this.S0 = S0;

    const bNear = new GeoBuilder();   // cascade 0 casters
    // ---- fence runs
    const runs = [
      { poly: west, a: S0 - 118, b: S0 - 13, sp: 2.7 },        // south of the knoll
      { poly: west, a: S0 + 17, b: S0 + 150, sp: 2.75 },      // north, downhill toward the village
    ];
    this.fencePosts = [];
    for (const run of runs) {
      const posts = [];
      let s = run.a;
      while (s <= run.b) {
        const p = polyAt(run.poly, s);
        const gh = terrainHeight(p.x, p.z);
        const bent = rng() < 0.11;
        posts.push({ x: p.x, z: p.z, y: gh, h: 1.22 + rng() * 0.2, lean: (bent ? 0.10 + rng() * 0.12 : (rng() - 0.5) * 0.05), dir: rng() * TAU, seed: rng() });
        s += run.sp * (0.88 + rng() * 0.26);
      }
      // gate gap: the 2nd run has a field gate about 52 m north of the knoll
      this.fencePosts.push(posts);
    }
    // gate location (north run): remove posts within the opening and add heavy gate posts
    const GATE_S = S0 + 58, GATE_W = 3.6;
    const gp0 = polyAt(west, GATE_S), gp1 = polyAt(west, GATE_S + GATE_W);
    const gateYaw = Math.atan2(-(gp1.z - gp0.z), gp1.x - gp0.x);   // local +x -> toward gp1
    const inGate = (p) => { const d0 = Math.hypot(p.x - gp0.x, p.z - gp0.z), d1 = Math.hypot(p.x - gp1.x, p.z - gp1.z); return d0 + d1 < GATE_W + 1.6; };
    const wireRuns = [];
    for (let r = 0; r < this.fencePosts.length; r++) {
      let posts = this.fencePosts[r];
      if (r === 1) posts = posts.filter((p) => !inGate(p));
      // split into continuous spans (gap if two consecutive posts are far apart)
      for (const p of posts) {
        bNear.push().translate(p.x, p.y, p.z).rotY(p.dir).rotX(p.lean);
        I.fencePost(bNear, rng, p.h, 1);
        bNear.pop();
      }
      wireRuns.push(posts);
    }
    // gate posts + gate
    const gpA = { x: gp0.x, z: gp0.z, y: terrainHeight(gp0.x, gp0.z) }, gpB = { x: gp1.x, z: gp1.z, y: terrainHeight(gp1.x, gp1.z) };
    for (const p of [gpA, gpB]) { bNear.push().translate(p.x, p.y, p.z).rotY(rng() * TAU); I.gatePost(bNear, rng, 1.55); bNear.pop(); }
    const gateOpen = -0.42;  // radians: gate swung partly open into the field
    bNear.push().translate(gpA.x, gpA.y + 0.08, gpA.z).rotY(gateYaw + gateOpen).rotX(-0.012);
    I.farmGate(bNear, rng, GATE_W - 0.12, 1.12);
    bNear.pop();
    // wires of the runs (4 strands); the gate gap simply breaks the run
    const strands = [0.30, 0.58, 0.86, 1.12];
    const wireColor = [0.42, 0.43, 0.44];
    const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
    for (const posts of wireRuns) {
      for (let i = 0; i < posts.length - 1; i++) {
        const A = posts[i], B = posts[i + 1];
        const L = Math.hypot(B.x - A.x, B.z - A.z);
        if (L > 6.5) continue;
        const nSeg = Math.max(4, Math.round(L / 0.55));
        for (let k = 0; k < strands.length; k++) {
          const ha = Math.min(strands[k], A.h - 0.08), hb = Math.min(strands[k], B.h - 0.08);
          const pts = [];
          const sag = 0.025 + 0.012 * L * (1 + k * 0.1) * (0.6 + 0.8 * ((A.seed * 7.31 + k * 0.37) % 1));
          for (let j = 0; j <= nSeg; j++) {
            const t = j / nSeg;
            const x = A.x + (B.x - A.x) * t + (A.lean * Math.sin(A.dir) * (1 - t) + B.lean * Math.sin(B.dir) * t) * ha * 0.6, z = A.z + (B.z - A.z) * t;
            const gy = A.y + (B.y - A.y) * t;
            const y = gy + (ha + (hb - ha) * t) - sag * 4 * t * (1 - t);
            pts.push(new THREE.Vector3(x, y, z));
          }
          wires.add(pts, 0.0016, 1.0, (A.seed + k * 0.23) % 1, wireColor);
        }
      }
    }
    this._addMesh(bNear, 'props_fence', [0]);

    // ---- roadside story props (hero detail, cascade 0 + 1)
    const bHero = new GeoBuilder();
    const placeAt = (x, z, yaw, fn, ...a) => { const y = terrainHeight(x, z); bHero.push().translate(x, y, z).rotY(yaw); fn(bHero, rng, ...a); bHero.pop(); return y; };
    // milk stand west of the track just south of the knoll
    const stand = polyAt(offsetPoly(TR, 2.5), S0 - 9.5);
    const sy = terrainHeight(stand.x, stand.z);
    this.layout.stand = { x: stand.x, y: sy, z: stand.z };
    this.layout.gate = { x: gp0.x, y: terrainHeight(gp0.x, gp0.z), z: gp0.z };
    bHero.push().translate(stand.x, sy - 0.04, stand.z).rotY(-Math.atan2(stand.tz, stand.tx) + 0.15);
    I.platform(bHero, rng);
    bHero.push().translate(-0.25, 0.43, -0.05); I.churn(bHero, rng); bHero.pop();
    bHero.push().translate(0.22, 0.43, 0.12).rotY(1.1); I.churn(bHero, rng); bHero.pop();
    bHero.push().translate(0.18, 0.43, -0.22).rotY(0.3); I.crate(bHero, rng, 0.42, 0.26, 0.3); bHero.pop();
    bHero.pop();
    // a leaning crate and a bucket on a fence post
    const fp = this.fencePosts[0];
    if (fp.length > 2) {
      const p = fp[fp.length - 3];
      bHero.push().translate(p.x, p.y + p.h + 0.03, p.z).rotY(rng() * TAU); I.bucketUp(bHero, rng, false); bHero.pop();
    }
    // road sign on the east verge ~24 m north of the knoll, facing south
    const sg = polyAt(east, S0 + 26);
    this.layout.sign = { x: sg.x, y: terrainHeight(sg.x, sg.z), z: sg.z };
    bHero.push().translate(sg.x, terrainHeight(sg.x, sg.z) - 0.05, sg.z).rotY(Math.PI * 0.5 + 0.05 + Math.atan2(-sg.tz, sg.tx) * 0.0).rotZ(0.012);
    I.signBoard(bHero, rng);
    bHero.pop();
    // boundary stone on the verge near the knoll
    const st = polyAt(west, S0 + 9);
    this.layout.stone = { x: st.x - 0.6, y: terrainHeight(st.x - 0.6, st.z), z: st.z };
    placeAt(st.x - 0.6, st.z, 0.4, I.stoneMarker);
    this._addMesh(bHero, 'props_hero', [0, 1]);
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // power poles + sagging wires: along the main road (north side) and along the track (east side)
  // ---------------------------------------------------------------------------------------------------------------------
  buildPoles(rng, wires) {
    const lines = [
      { poly: offsetPoly(ROADS[1].pts, 7.5), name: 'main', skip: (x, z) => Math.hypot(x - VILLAGE.center.x, z - VILLAGE.center.z) < 150 },
      { poly: offsetPoly(ROADS[0].pts, -4.6), name: 'track', skip: (x, z) => Math.hypot(x - VILLAGE.center.x, z - VILLAGE.center.z) < 180 },
    ];
    const buckets = new Buckets(500, () => new GeoBuilder());
    const attach = I.POLE_WIRE;
    const wcol = [0.34, 0.35, 0.37];
    for (const line of lines) {
      const total = polyLen(line.poly);
      const poles = [];
      let s = line.name === 'track' ? 8 : 0;
      while (s < total) {
        const p = polyAt(line.poly, s);
        if (!line.skip(p.x, p.z) && Math.hypot(p.x, p.z) < 2600) {
          poles.push({ x: p.x, z: p.z, y: terrainHeight(p.x, p.z), yaw: Math.atan2(-p.tz, p.tx), seed: rng() });
        } else if (poles.length && poles[poles.length - 1] !== null) poles.push(null);   // break the line
        s += 52 + rng() * 8;
      }
      for (let i = 0; i < poles.length; i++) {
        const p = poles[i];
        if (!p) continue;
        const b = buckets.get(p.x, p.z);
        b.push().translate(p.x, p.y, p.z).rotY(p.yaw);
        I.pole(b, rng);
        b.pop();
        const q = poles[i + 1];
        if (!q) continue;
        // wires: attach points in each pole frame
        const cA = Math.cos(p.yaw), sA = Math.sin(p.yaw), cB = Math.cos(q.yaw), sB = Math.sin(q.yaw);
        const L = Math.hypot(q.x - p.x, q.z - p.z);
        const sag = L * L / (8 * 330);
        const nSeg = Math.max(8, Math.round(L / 4));
        for (let w = 0; w < attach.length; w++) {
          const [ax, ay, az] = attach[w];
          // rotY(yaw): (x,z) -> (x cos + z sin, -x sin + z cos)
          const A = new THREE.Vector3(p.x + ax * cA + az * sA, p.y + ay, p.z - ax * sA + az * cA);
          const B = new THREE.Vector3(q.x + ax * cB + az * sB, q.y + ay, q.z - ax * sB + az * cB);
          const pts = [];
          for (let j = 0; j <= nSeg; j++) {
            const t = j / nSeg;
            pts.push(new THREE.Vector3(A.x + (B.x - A.x) * t, A.y + (B.y - A.y) * t - sag * 4 * t * (1 - t) * (1 + (w === 2 ? 0.04 : 0)), A.z + (B.z - A.z) * t));
          }
          wires.add(pts, 0.0085, 2.6, (p.seed + w * 0.31) % 1, wcol, 0, 1, ay);
        }
      }
    }
    for (const [key, b] of buckets.map) this._addMesh(b, 'props_poles_' + key, [1], { mat: this.poleMat });
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // round bales on stubble fields
  // ---------------------------------------------------------------------------------------------------------------------
  buildBales(rng) {
    const ctx = this.ctx;
    const geoB = new GeoBuilder();
    I.roundBale(geoB, rng);
    const geo = geoB.toGeometry();
    const g = {};
    const pts = [];
    const STEP = 30;
    for (let gx = -900; gx <= 900; gx += STEP) for (let gz = -900; gz <= 900; gz += STEP) {
      const x = gx + (rng() - 0.5) * 12, z = gz + (rng() - 0.5) * 12;
      const r = Math.hypot(x, z);
      if (r < 120 || r > 900) continue;
      ctx.ground.sample(x, z, g);
      if (g.stubble < 0.92 || g.road > 0.01 || g.clear > 0.02 || g.hedge > 0.04 || g.water > 0.01) continue;
      if (rng() > 0.52) continue;
      pts.push([x, z]);
    }
    const buckets = new Buckets(500, () => []);
    for (const [x, z] of pts) buckets.get(x, z).push([x, z]);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), sc = new THREE.Vector3(), pos = new THREE.Vector3(), up = new THREE.Vector3(0, 1, 0);
    for (const [key, list] of buckets.map) {
      const im = new THREE.InstancedMesh(geo, this.propMat, list.length);
      im.name = 'props_bales_' + key;
      list.forEach(([x, z], i) => {
        const y = terrainHeight(x, z);
        const n = terrainNormal(x, z, 1.5);
        q.setFromUnitVectors(up, new THREE.Vector3(n[0], n[1], n[2]));
        qy.setFromAxisAngle(up, rng() * Math.PI);
        q.multiply(qy);
        const s = 0.9 + rng() * 0.22;
        sc.set(s, s, s); pos.set(x, y - 0.02, z);
        m4.compose(pos, q, sc);
        im.setMatrixAt(i, m4);
      });
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.frustumCulled = true;
      this.group.add(im); this.meshes.push(im);
      ctx.shadows.register(im, { cascades: [1] });
    }
    this.baleCount = pts.length;
  }

  // ---------------------------------------------------------------------------------------------------------------------
  // tractor in the wheat (~125 m WSW of the knoll), wagon + trough near the lane to the barn
  // ---------------------------------------------------------------------------------------------------------------------
  buildFarm(rng) {
    const b = new GeoBuilder();
    // tractor: parked in the field just inside the gate of the north fence run (the gate stands open), ~55 m north of the knoll: a red scale cue
    // in the wide 'valley' / 'eye' shots (beyond ~60 m the terrain paints the wheat, so it stands on clean ground there)
    const TR = ROADS[0].pts;
    const fieldEdge = offsetPoly(TR, 3.6 + 7.5);
    const tp = polyAt(fieldEdge, this.S0 + 52);
    const tx = tp.x, tz = tp.z;
    const ty = Math.min(terrainHeight(tx, tz), terrainHeight(tx + 2, tz + 1.5), terrainHeight(tx - 2, tz - 1.5));
    this.layout.tractor = { x: tx, y: ty, z: tz };
    b.push().translate(tx, ty - 0.03, tz).rotY(Math.atan2(-tp.tz, tp.tx) + 0.35); I.tractor(b, rng); b.pop();
    this._addMesh(b, 'props_tractor', [0, 1]);
    // wagon + trough at the barn lane
    const bf = new GeoBuilder();
    const wx = -150, wz = -412;
    bf.push().translate(wx, terrainHeight(wx, wz), wz).rotY(0.5); I.wagon(bf, rng); bf.pop();
    const tr = { x: wx + 7.5, z: wz - 3.5 };
    this.layout.wagon = { x: wx, y: terrainHeight(wx, wz), z: wz };
    this.layout.trough = { x: tr.x, y: terrainHeight(tr.x, tr.z), z: tr.z };
    bf.push().translate(tr.x, terrainHeight(tr.x, tr.z) - 0.03, tr.z).rotY(0.45); I.trough(bf, rng); bf.pop();
    this._addMesh(bf, 'props_farm', [1]);
  }

  // static scene: wire vibration / pole sway live in the vertex shaders. Only the wire opacity is driven here. Against the clear dark anvil
  // (reveal 16-44, valley 68-90) the wires give scale and look good; from the low-watch shot on (t>=90) they cross the funnel / wall as bright
  // golden scratches, so they drop to ~20 %, and to a few % when the camera looks up into the wall and the eye (126-180).
  update(state) {
    const c = state && state.cam;
    if (!c || !this.wireMat) return;
    const t = state.t;
    const dx = c.target.x - c.pos.x, dy = c.target.y - c.pos.y, dz = c.target.z - c.pos.z;
    const fy = dy / Math.max(Math.hypot(dx, dy, dz), 1e-3);                    // sin(camera pitch)
    const up = Math.min(Math.max((fy - 0.10) / 0.35, 0), 1);
    const era = Math.min(Math.max((t - 88) / 3, 0), 1);
    const dimEra = 1 - 0.80 * era * era * (3 - 2 * era);
    this.wireMat.uniforms.uWireDim.value = dimEra * (1 - 0.70 * era * up * up * (3 - 2 * up));
  }

  dispose() {
    this.ctx.scene.remove(this.group);
    for (const m of this.wireMeshes) this.ctx.overlay.remove(m);
    for (const m of this.meshes) { if (m.geometry) m.geometry.dispose(); }
    if (this.propMat) this.propMat.dispose();
    if (this.poleMat) this.poleMat.dispose();
    if (this.wireMat) this.wireMat.dispose();
  }
}
