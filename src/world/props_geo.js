// Shared helpers for PropsModule / DebrisModule (procedural geometry + procedural surface shading).
//
//  * GeoBuilder  - a tiny transform-stack mesh builder (box, cylinder, lathe, sphere, torus, extrude, tube, grid ...) that bakes
//                  per-vertex albedo, surface info (rough, spec, ao, material code) and "grain" UVs in metres.
//  * PROP_SURF   - GLSL: propSurf(Surf, material, ...) = procedural weathering for wood / rust / zinc / stone / straw / cloth ...
//  * helpers     - polyline offset / sampling, catenary sampling.
// No randomness at runtime: callers pass a seeded rng (ctx.rng).
import * as THREE from 'three';

const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _m = new THREE.Matrix4();
const _a = new THREE.Vector3(), _b = new THREE.Vector3(), _c = new THREE.Vector3();

// material codes (aInfo.w)
export const MAT = { PLAIN: 0, WOOD: 1, RUST: 2, ZINC: 3, STONE: 4, STRAW: 5, RUBBER: 6, CLOTH: 7, TERRA: 8, EARTH: 9, PAINT: 10, LEAF: 11, PLY: 12, SIGN: 13, BARK: 14 };

export class GeoBuilder {
  constructor() {
    this.pos = []; this.nrm = []; this.col = []; this.inf = []; this.uv = []; this.idx = []; this.sdv = [];
    this.sd = 0;
    this.m = new THREE.Matrix4(); this.nm = new THREE.Matrix3();
    this.stack = [];
    this.c = [0.5, 0.5, 0.5];
    this.i = [0.85, 0, 1, 0];
  }
  get vcount() { return this.pos.length / 3; }
  color(r, g, b) { this.c[0] = r; this.c[1] = g; this.c[2] = b; return this; }
  surf(rough, spec, ao, mat) { this.i[0] = rough; this.i[1] = spec; this.i[2] = ao; this.i[3] = mat; return this; }
  seed(v) { this.sd = v; return this; }
  push() { this.stack.push(this.m.clone()); return this; }
  pop() { this.m.copy(this.stack.pop()); this.nm.getNormalMatrix(this.m); return this; }
  reset() { this.m.identity(); this.nm.identity(); return this; }
  _apply(mm) { this.m.multiply(mm); this.nm.getNormalMatrix(this.m); return this; }
  translate(x, y, z) { return this._apply(_m.makeTranslation(x, y, z)); }
  rotX(a) { return this._apply(_m.makeRotationX(a)); }
  rotY(a) { return this._apply(_m.makeRotationY(a)); }
  rotZ(a) { return this._apply(_m.makeRotationZ(a)); }
  scale(x, y, z) { return this._apply(_m.makeScale(x, y, z)); }
  applyM4(m4) { return this._apply(m4); }

  v(x, y, z, nx, ny, nz, u, v) {
    _v.set(x, y, z).applyMatrix4(this.m);
    _n.set(nx, ny, nz).applyMatrix3(this.nm).normalize();
    this.pos.push(_v.x, _v.y, _v.z); this.nrm.push(_n.x, _n.y, _n.z);
    this.col.push(this.c[0], this.c[1], this.c[2]);
    this.inf.push(this.i[0], this.i[1], this.i[2], this.i[3]);
    this.uv.push(u, v); this.sdv.push(this.sd);
    return this.pos.length / 3 - 1;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }

  /** Box centred on the origin. opts.grain: 'x'|'y'|'z' (default longest axis); opts.skip: ['-y', ...] */
  box(sx, sy, sz, opts = {}) {
    const S = [sx, sy, sz];
    const grain = opts.grain ? 'xyz'.indexOf(opts.grain) : (sx >= sy && sx >= sz ? 0 : sy >= sz ? 1 : 2);
    const skip = opts.skip || [];
    const F = [
      ['+x', [1, 0, 0], 1, 2], ['-x', [-1, 0, 0], 2, 1], ['+y', [0, 1, 0], 2, 0],
      ['-y', [0, -1, 0], 0, 2], ['+z', [0, 0, 1], 0, 1], ['-z', [0, 0, -1], 1, 0],
    ];
    for (const [name, n, a1, a2] of F) {
      if (skip.includes(name)) continue;
      const t1 = [0, 0, 0], t2 = [0, 0, 0]; t1[a1] = S[a1] * 0.5; t2[a2] = S[a2] * 0.5;
      const ctr = [n[0] * sx * 0.5, n[1] * sy * 0.5, n[2] * sz * 0.5];
      let ua = a1, va = a2;
      if (a1 === grain) { ua = a1; va = a2; } else if (a2 === grain) { ua = a2; va = a1; }
      const idx = [];
      for (const [s1, s2] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const p = [ctr[0] + s1 * t1[0] + s2 * t2[0], ctr[1] + s1 * t1[1] + s2 * t2[1], ctr[2] + s1 * t1[2] + s2 * t2[2]];
        const lp = [p[0] + sx * 0.5, p[1] + sy * 0.5, p[2] + sz * 0.5];
        idx.push(this.v(p[0], p[1], p[2], n[0], n[1], n[2], lp[ua], lp[va]));
      }
      this.quad(idx[0], idx[1], idx[2], idx[3]);
    }
    return this;
  }

  /** Cylinder / cone frustum along +y (centred). */
  cyl(rTop, rBot, h, seg = 12, caps = true, opts = {}) {
    const slope = (rBot - rTop) / Math.max(h, 1e-6);
    const rows = [];
    const rm = (rTop + rBot) * 0.5;
    for (let k = 0; k < 2; k++) {
      const y = k === 0 ? -h * 0.5 : h * 0.5, r = k === 0 ? rBot : rTop;
      const row = [];
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        row.push(this.v(r * ca, y, r * sa, ca, slope, sa, y + h * 0.5, a * rm));   // uv.x along the axis (grain), uv.y around
      }
      rows.push(row);
    }
    for (let i = 0; i < seg; i++) this.quad(rows[0][i], rows[0][i + 1], rows[1][i + 1], rows[1][i]);
    if (caps) {
      for (let k = 0; k < 2; k++) {
        const y = k === 0 ? -h * 0.5 : h * 0.5, r = k === 0 ? rBot : rTop, ny = k === 0 ? -1 : 1;
        if (r <= 1e-5) continue;
        const c0 = this.v(0, y, 0, 0, ny, 0, 0, 0);
        const ring = [];
        for (let i = 0; i <= seg; i++) { const a = (i / seg) * Math.PI * 2; ring.push(this.v(r * Math.cos(a), y, r * Math.sin(a), 0, ny, 0, r * Math.cos(a), r * Math.sin(a))); }
        for (let i = 0; i < seg; i++) { if (ny > 0) this.tri(c0, ring[i + 1], ring[i]); else this.tri(c0, ring[i], ring[i + 1]); }
      }
    }
    return this;
  }

  /** Surface of revolution about +y. profile = [[r,y],...] going upward; smooth normals. */
  lathe(profile, seg = 16, opts = {}) {
    const n = profile.length;
    const nrm2 = [];
    for (let i = 0; i < n; i++) {
      const p0 = profile[Math.max(0, i - 1)], p1 = profile[Math.min(n - 1, i + 1)];
      const dr = p1[0] - p0[0], dy = p1[1] - p0[1];
      const l = Math.hypot(dr, dy) || 1;
      nrm2.push([dy / l, -dr / l]);
    }
    const rows = [];
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) acc += Math.hypot(profile[i][0] - profile[i - 1][0], profile[i][1] - profile[i - 1][1]);
      const row = [];
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        row.push(this.v(profile[i][0] * ca, profile[i][1], profile[i][0] * sa, nrm2[i][0] * ca, nrm2[i][1], nrm2[i][0] * sa, a * Math.max(profile[i][0], 0.05), acc));
      }
      rows.push(row);
    }
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < seg; k++) this.quad(rows[i][k], rows[i][k + 1], rows[i + 1][k + 1], rows[i + 1][k]);
    return this;
  }

  sphere(r, ws = 12, hs = 8) {
    const prof = [];
    for (let i = 0; i <= hs; i++) { const a = -Math.PI / 2 + (i / hs) * Math.PI; prof.push([Math.max(Math.cos(a) * r, 1e-4), Math.sin(a) * r]); }
    return this.lathe(prof, ws);
  }

  torus(R, r, seg = 20, tseg = 8) {
    const rows = [];
    for (let j = 0; j <= tseg; j++) {
      const b = (j / tseg) * Math.PI * 2, cb = Math.cos(b), sb = Math.sin(b);
      const row = [];
      for (let i = 0; i <= seg; i++) {
        const a = (i / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        row.push(this.v((R + r * cb) * ca, r * sb, (R + r * cb) * sa, cb * ca, sb, cb * sa, a * R, b * r));
      }
      rows.push(row);
    }
    for (let j = 0; j < tseg; j++) for (let i = 0; i < seg; i++) this.quad(rows[j][i], rows[j + 1][i], rows[j + 1][i + 1], rows[j][i + 1]);
    return this;
  }

  /** Parametric surface f(u,v,out) -> out=[x,y,z], u,v in [0,1]. Normals by finite differences. flip reverses winding. */
  grid(nu, nv, f, opts = {}) {
    const flip = !!opts.flip, su = opts.uvScale ? opts.uvScale[0] : 1, sv = opts.uvScale ? opts.uvScale[1] : 1;
    const P = [], e = 1e-3;
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) P.push(f(i / nu, j / nv, [0, 0, 0]));
    const idx = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) {
      const u = i / nu, v = j / nv;
      const uc = Math.min(0.996, Math.max(0.004, u)), vc = Math.min(0.996, Math.max(0.004, v));   // keep normals finite at poles / seams
      const du0 = f(uc - e, vc, [0, 0, 0]), du1 = f(uc + e, vc, [0, 0, 0]);
      const dv0 = f(uc, vc - e, [0, 0, 0]), dv1 = f(uc, vc + e, [0, 0, 0]);
      _a.set(du1[0] - du0[0], du1[1] - du0[1], du1[2] - du0[2]); _b.set(dv1[0] - dv0[0], dv1[1] - dv0[1], dv1[2] - dv0[2]);
      _c.crossVectors(_a, _b);
      if (_c.lengthSq() < 1e-18) _c.set(0, 1, 0); else _c.normalize();
      if (flip) _c.negate();
      const p = P[j * (nu + 1) + i];
      idx.push(this.v(p[0], p[1], p[2], _c.x, _c.y, _c.z, u * su, v * sv));
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = idx[j * (nu + 1) + i], b = idx[j * (nu + 1) + i + 1], c = idx[(j + 1) * (nu + 1) + i + 1], d = idx[(j + 1) * (nu + 1) + i];
      if (flip) this.quad(a, d, c, b); else this.quad(a, b, c, d);
    }
    return this;
  }

  /** Extrude a simple polygon [[x,y],...] (xy plane) along z (centred, thickness depth). Flat shaded. */
  extrude(poly, depth) {
    let area = 0;
    for (let i = 0; i < poly.length; i++) { const p = poly[i], q = poly[(i + 1) % poly.length]; area += p[0] * q[1] - q[0] * p[1]; }
    const pts = area < 0 ? poly.slice().reverse() : poly.slice();
    const tris = earClip(pts);
    const hz = depth * 0.5;
    for (const sgn of [1, -1]) {
      const base = this.vcount;
      for (const p of pts) this.v(p[0], p[1], sgn * hz, 0, 0, sgn, p[0], p[1]);
      for (const t of tris) { if (sgn > 0) this.tri(base + t[0], base + t[1], base + t[2]); else this.tri(base + t[0], base + t[2], base + t[1]); }
    }
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], q = pts[(i + 1) % pts.length];
      const dx = q[0] - p[0], dy = q[1] - p[1], l = Math.hypot(dx, dy) || 1;
      const nx = dy / l, ny = -dx / l;
      const a = this.v(p[0], p[1], -hz, nx, ny, 0, 0, 0), b = this.v(q[0], q[1], -hz, nx, ny, 0, l, 0);
      const c = this.v(q[0], q[1], hz, nx, ny, 0, l, depth), d = this.v(p[0], p[1], hz, nx, ny, 0, 0, depth);
      this.quad(a, b, c, d);
    }
    return this;
  }

  /** Swept tube along a Vector3 path. radius: number or fn(t). */
  tube(path, radius, seg = 6, caps = true) {
    const n = path.length, tang = [], rows = [];
    for (let i = 0; i < n; i++) {
      const p0 = path[Math.max(0, i - 1)], p1 = path[Math.min(n - 1, i + 1)];
      tang.push(new THREE.Vector3().subVectors(p1, p0).normalize());
    }
    let nrm = new THREE.Vector3(0, 1, 0);
    if (Math.abs(tang[0].y) > 0.9) nrm.set(1, 0, 0);
    let acc = 0;
    for (let i = 0; i < n; i++) {
      if (i > 0) acc += path[i].distanceTo(path[i - 1]);
      const T = tang[i];
      nrm = nrm.clone().addScaledVector(T, -nrm.dot(T)).normalize();
      const bin = new THREE.Vector3().crossVectors(T, nrm);
      const r = typeof radius === 'function' ? radius(i / (n - 1)) : radius;
      const row = [];
      for (let k = 0; k <= seg; k++) {
        const a = (k / seg) * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const dx = nrm.x * ca + bin.x * sa, dy = nrm.y * ca + bin.y * sa, dz = nrm.z * ca + bin.z * sa;
        row.push(this.v(path[i].x + dx * r, path[i].y + dy * r, path[i].z + dz * r, dx, dy, dz, a * r, acc));
      }
      rows.push(row);
    }
    for (let i = 0; i < n - 1; i++) for (let k = 0; k < seg; k++) this.quad(rows[i][k], rows[i + 1][k], rows[i + 1][k + 1], rows[i][k + 1]);
    if (caps) {
      for (const [ri, sgn] of [[0, -1], [n - 1, 1]]) {
        const T = tang[ri], c0 = this.v(path[ri].x, path[ri].y, path[ri].z, T.x * sgn, T.y * sgn, T.z * sgn, 0, 0);
        const r = rows[ri];
        for (let k = 0; k < seg; k++) { if (sgn > 0) this.tri(c0, r[k], r[k + 1]); else this.tri(c0, r[k + 1], r[k]); }
      }
    }
    return this;
  }

  toGeometry(opts = {}) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('aCol', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aInfo', new THREE.Float32BufferAttribute(this.inf, 4));
    g.setAttribute('aUv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('aSeed', new THREE.Float32BufferAttribute(this.sdv, 1));
    if (opts.groundH) {
      const h = new Float32Array(this.pos.length / 3);
      for (let i = 0; i < h.length; i++) h[i] = this.pos[i * 3 + 1] - opts.groundH(this.pos[i * 3], this.pos[i * 3 + 2]);
      g.setAttribute('aH', new THREE.BufferAttribute(h, 1));
    }
    g.setIndex(this.pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(this.idx, 1) : new THREE.Uint16BufferAttribute(this.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

// ---- ear clipping (simple polygons, CCW) ------------------------------------------------------------------------
function earClip(pts) {
  const n = pts.length, idx = [], out = [];
  for (let i = 0; i < n; i++) idx.push(i);
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const inside = (p, a, b, c) => cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;
  let guard = 0;
  while (idx.length > 3 && guard++ < 1000) {
    let clipped = false;
    for (let k = 0; k < idx.length; k++) {
      const i0 = idx[(k + idx.length - 1) % idx.length], i1 = idx[k], i2 = idx[(k + 1) % idx.length];
      const a = pts[i0], b = pts[i1], c = pts[i2];
      if (cross(a, b, c) <= 1e-9) continue;
      let ok = true;
      for (const j of idx) { if (j === i0 || j === i1 || j === i2) continue; if (inside(pts[j], a, b, c)) { ok = false; break; } }
      if (!ok) continue;
      out.push([i0, i1, i2]); idx.splice(k, 1); clipped = true; break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

// ---- polylines ------------------------------------------------------------------------------------------------
/** Offset a polyline (array of [x,z]) sideways by d metres (+d = to the left of travel direction in the xz plane, mitred). */
export function offsetPoly(pts, d) {
  const out = [], n = pts.length;
  const nor = [];
  for (let i = 0; i < n - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dz) || 1;
    nor.push([dz / l, -dx / l]); // right-hand normal in (x,z) for travel (dx,dz): with z pointing south this is the "west" side when travelling south->north
  }
  for (let i = 0; i < n; i++) {
    let nx, nz;
    if (i === 0) { nx = nor[0][0]; nz = nor[0][1]; }
    else if (i === n - 1) { nx = nor[n - 2][0]; nz = nor[n - 2][1]; }
    else {
      const a = nor[i - 1], b = nor[i];
      let mx = a[0] + b[0], mz = a[1] + b[1]; const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
      const k = 1 / Math.max(0.5, mx * a[0] + mz * a[1]);
      nx = mx * k; nz = mz * k;
    }
    out.push([pts[i][0] + nx * d, pts[i][1] + nz * d]);
  }
  return out;
}
export function polyLen(pts) { let l = 0; for (let i = 0; i < pts.length - 1; i++) l += Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); return l; }
/** Position + unit tangent at arclength s along a polyline. */
export function polyAt(pts, s, out = { x: 0, z: 0, tx: 0, tz: 1 }) {
  let acc = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1][0] - pts[i][0], dz = pts[i + 1][1] - pts[i][1], l = Math.hypot(dx, dz);
    if (s <= acc + l || i === pts.length - 2) {
      const u = l > 0 ? Math.min(1, Math.max(0, (s - acc) / l)) : 0;
      out.x = pts[i][0] + dx * u; out.z = pts[i][1] + dz * u; out.tx = dx / (l || 1); out.tz = dz / (l || 1);
      return out;
    }
    acc += l;
  }
  return out;
}

// ---- shared GLSL: procedural weathering ---------------------------------------------------------------------------
// needs GLSL.header + common + light (Surf). mat codes: see MAT.
export const PROP_SURF = /* glsl */ `
float pw_fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 11.7; a *= 0.5; } return s; }

// base = vertex albedo, uv = grain-aligned metres (x along grain), p = world pos, h = height above ground (m), seed 0..1
void propSurf(inout Surf s, int mat, vec3 base, vec2 uv, vec3 p, float h, float seed) {
  vec3 alb = base;
  float rough = 0.85, spec = 0.0, trans = 0.0;
  if (mat == 1) {                                   // weathered wood
    float g1 = vnoise(vec2(uv.x * 1.3, uv.y * 34.0 + seed * 91.0));
    float g2 = vnoise(vec2(uv.x * 6.0 + 7.0, uv.y * 150.0 + seed * 17.0));
    float rings = 0.5 + 0.5 * sin(uv.y * 55.0 + g1 * 6.0 + seed * 40.0);
    float crack = smoothstep(0.80, 0.93, vnoise(vec2(uv.x * 0.8, uv.y * 110.0 + seed * 5.0)));
    float wea = smoothstep(0.2, 0.8, vnoise(vec2(uv.x * 0.45, uv.y * 8.0) + seed * 33.0));
    vec3 silver = vec3(0.30, 0.275, 0.25) * (0.8 + 0.5 * g2);
    alb = mix(base, silver, wea * 0.6);
    alb *= 0.70 + 0.55 * mix(g1, rings, 0.45);
    alb *= 1.0 - 0.65 * crack;
    rough = 0.92;
  } else if (mat == 2) {                            // painted / bare steel with rust
    float rn = pw_fbm(uv * 3.5 + seed * 20.0);
    float rust = smoothstep(0.42, 0.68, rn + 0.12 * (1.0 - clamp(h * 0.4, 0.0, 1.0)));
    vec3 rustCol = mix(vec3(0.17, 0.065, 0.025), vec3(0.36, 0.15, 0.055), vnoise(uv * 26.0 + seed));
    float streak = vnoise(vec2(p.x * 9.0 + p.z * 9.0, p.y * 1.4 + seed * 9.0));
    rust = clamp(rust + 0.25 * smoothstep(0.55, 0.9, streak) * (0.5 + rust), 0.0, 1.0);
    alb = mix(base * (0.8 + 0.4 * vnoise(uv * 14.0)), rustCol, rust);
    rough = mix(0.45, 0.9, rust); spec = mix(0.35, 0.02, rust);
  } else if (mat == 3) {                            // galvanised / zinc
    float n = pw_fbm(uv * vec2(5.0, 2.0) + seed * 13.0);
    float rust = smoothstep(0.62, 0.8, pw_fbm(uv * 4.0 + seed * 7.0 + 3.0));
    alb = base * (0.8 + 0.4 * n);
    alb = mix(alb, vec3(0.30, 0.13, 0.06) * (0.7 + 0.6 * n), rust * 0.85);
    rough = mix(0.32, 0.8, rust); spec = mix(0.9, 0.05, rust);
  } else if (mat == 4) {                            // stone with lichen
    float n = pw_fbm(uv * 7.0 + seed * 11.0);
    alb = base * (0.55 + 0.9 * n);
    float lich = smoothstep(0.6, 0.78, pw_fbm(uv * 3.0 + seed * 5.0));
    alb = mix(alb, vec3(0.34, 0.36, 0.12) * (0.6 + 0.6 * n), lich * 0.7);
    alb = mix(alb, vec3(0.05, 0.08, 0.03), smoothstep(0.25, 0.0, h) * 0.6);
    rough = 0.95;
  } else if (mat == 5) {                            // straw / hay
    float f = vnoise(vec2(uv.x * 2.0, uv.y * 80.0 + seed * 7.0));
    float f2 = vnoise(vec2(uv.x * 9.0, uv.y * 25.0 + seed * 3.0));
    float wrap = smoothstep(0.93, 1.0, sin(uv.x * 11.0 + sin(uv.y * 3.0 + seed * 6.0) * 1.2));
    alb = base * (0.55 + 0.75 * f) * (0.8 + 0.4 * f2);
    alb = mix(alb, alb * vec3(0.55, 0.6, 0.7), wrap * 0.5);
    alb = mix(alb, vec3(0.2, 0.17, 0.1), smoothstep(0.3, 0.0, h) * 0.35);
    rough = 1.0; trans = 0.25;
  } else if (mat == 6) {                            // rubber
    alb = base * (0.7 + 0.6 * vnoise(uv * 18.0 + seed));
    rough = 0.8; spec = 0.12;
  } else if (mat == 7) {                            // cloth / tarpaulin
    float weave = 0.5 + 0.5 * sin(uv.x * 260.0) * sin(uv.y * 260.0);
    alb = base * (0.82 + 0.25 * weave) * (0.85 + 0.3 * pw_fbm(uv * 3.0 + seed * 9.0));
    rough = 0.9; spec = 0.05; trans = 0.55;
  } else if (mat == 8) {                            // terracotta
    float n = pw_fbm(uv * 9.0 + seed * 5.0);
    alb = base * (0.7 + 0.7 * n);
    alb = mix(alb, vec3(0.22, 0.2, 0.16), smoothstep(0.65, 0.85, pw_fbm(uv * 4.0 + 7.0)) * 0.5);
    rough = 0.85; spec = 0.05;
  } else if (mat == 9) {                            // earth / sod
    float n = pw_fbm(uv * 6.0 + seed * 5.0);
    alb = base * (0.6 + 0.8 * n);
    rough = 1.0;
  } else if (mat == 10) {                           // painted wood (chipped)
    float n = pw_fbm(uv * vec2(2.0, 6.0) + seed * 9.0);
    float chip = smoothstep(0.58, 0.72, pw_fbm(uv * 6.0 + seed * 3.0 + 4.0));
    vec3 wood = vec3(0.26, 0.22, 0.18) * (0.7 + 0.6 * vnoise(vec2(uv.x * 2.0, uv.y * 60.0)));
    alb = mix(base * (0.8 + 0.3 * n), wood, chip * 0.85);
    rough = 0.8; spec = 0.08 * (1.0 - chip);
  } else if (mat == 11) {                           // leaves
    alb = base * (0.65 + 0.7 * vnoise(uv * 30.0 + seed * 9.0));
    rough = 0.7; spec = 0.05; trans = 0.5;
  } else if (mat == 12) {                           // plywood
    float g = vnoise(vec2(uv.x * 3.0, uv.y * 40.0 + seed * 5.0));
    float g2 = vnoise(vec2(uv.x * 12.0, uv.y * 120.0));
    alb = base * (0.7 + 0.5 * g) * (0.85 + 0.3 * g2);
    alb = mix(alb, alb * vec3(0.5, 0.45, 0.4), smoothstep(0.6, 0.85, pw_fbm(uv * 2.5 + seed * 8.0)) * 0.6);
    rough = 0.85;
  } else if (mat == 14) {                           // bark
    float g = vnoise(vec2(uv.x * 0.8, uv.y * 40.0 + seed * 3.0));
    float g2 = vnoise(vec2(uv.x * 3.0, uv.y * 14.0));
    alb = base * (0.45 + 0.9 * g * (0.5 + g2));
    rough = 1.0;
  }
  // dirt / splash near the ground
  float dirt = exp(-h * 2.4);
  alb = mix(alb, alb * vec3(0.5, 0.43, 0.33), dirt * 0.75);
  // exposure compensation: the film's low sun is ~3.3 HDR, so a white-ish albedo blows out; keep weathered props in the 0.08-0.25 band
  alb *= (mat == 5) ? 0.78 : ((mat == 3 || mat == 13) ? 0.72 : 0.58);
  s.albedo = alb; s.rough = rough; s.spec = spec; s.trans = trans;
}

// rim light: edges that face the camera away from the sun glow (cheap stand-in for forward-scattered skylight / sun glow)
vec3 propRim(vec3 alb, vec3 N, vec3 V) {
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float back = clamp(dot(-V, uSunDir) * 0.5 + 0.5, 0.0, 1.0);
  float rim = pow(1.0 - ndv, 3.0) * back * back;
  return alb * uSunColor * rim * 0.22;
}
`;
