// Village geometry kit: growable typed-array "channels" + a Builder with a local-frame stack and primitives
// (quad / tri / box / lathe), used by village_build.js. Everything is generated procedurally at init.
//
// Vertex layout of a full channel (main / glass / mover):
//   position f32x3 (world, metres) | normal f32x3 | uv f32x2 (local surface metres) | aCol u8x4 (rgb = sqrt(albedo tint), a = baked AO)
//   aInfo f32x4 = (material id, per-building seed, p1, p2)       [glass: (type, seed, lit-threshold, width)]
//   aEx1 / aEx2 f32x4 (glass: centre.xyz + height; mover: hinge.xyz + type | axis.xyz + amplitude)
// Proxy channels (shadow casters) only carry positions.
import * as THREE from 'three';

// material ids (keep in sync with village_shaders.js)
export const M = {
  PLASTER: 0, BRICK: 1, STONE: 2, TILE: 3, SLATE: 4, THATCH: 5, PLANK: 6, TIMBER: 7, METAL: 8, DOOR: 9, FRAME: 10,
  CORRUG: 11, STRAW: 12, CLOTH: 13, DIAL: 14, BRONZE: 15, GOLD: 16, DARK: 17, SOIL: 18, WOOD: 19, LEAD: 20, GLOW: 21, PAINT: 22,
};

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a) => Math.hypot(a[0], a[1], a[2]);
const nrm = (a) => { const l = len(a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
const q8 = (x) => { x = x < 0 ? 0 : x > 1 ? 1 : x; return Math.round(Math.sqrt(x) * 255); };
const a8 = (x) => Math.round((x < 0 ? 0 : x > 1 ? 1 : x) * 255);

export class Chan {
  constructor(kind = 'main') {
    this.kind = kind;
    this.full = kind !== 'proxy';
    this.ex = kind === 'glass' ? 1 : kind === 'mover' ? 2 : 0;
    this.cap = 0; this.nv = 0; this.ni = 0;
    this.idx = new Uint32Array(6144);
    this._alloc(1024);
    this.min = [Infinity, Infinity, Infinity]; this.max = [-Infinity, -Infinity, -Infinity];
  }
  _alloc(cap) {
    const g = (old, n, T) => { const b = new T(cap * n); if (old) b.set(old); return b; };
    this.pos = g(this.pos, 3, Float32Array);
    if (this.full) {
      this.nor = g(this.nor, 3, Float32Array); this.uv = g(this.uv, 2, Float32Array);
      this.col = g(this.col, 4, Uint8Array); this.info = g(this.info, 4, Float32Array);
    }
    if (this.ex >= 1) this.ex1 = g(this.ex1, 4, Float32Array);
    if (this.ex >= 2) this.ex2 = g(this.ex2, 4, Float32Array);
    this.cap = cap;
  }
  v(p, n, u, v, rgb, ao, m, s, p1, p2, e1, e2) {
    if (this.nv >= this.cap) this._alloc(this.cap * 2);
    const i = this.nv++, i3 = i * 3;
    this.pos[i3] = p[0]; this.pos[i3 + 1] = p[1]; this.pos[i3 + 2] = p[2];
    const mn = this.min, mx = this.max;
    if (p[0] < mn[0]) mn[0] = p[0]; if (p[1] < mn[1]) mn[1] = p[1]; if (p[2] < mn[2]) mn[2] = p[2];
    if (p[0] > mx[0]) mx[0] = p[0]; if (p[1] > mx[1]) mx[1] = p[1]; if (p[2] > mx[2]) mx[2] = p[2];
    if (this.full) {
      this.nor[i3] = n[0]; this.nor[i3 + 1] = n[1]; this.nor[i3 + 2] = n[2];
      this.uv[i * 2] = u; this.uv[i * 2 + 1] = v;
      const i4 = i * 4;
      this.col[i4] = q8(rgb[0]); this.col[i4 + 1] = q8(rgb[1]); this.col[i4 + 2] = q8(rgb[2]); this.col[i4 + 3] = a8(ao);
      this.info[i4] = m; this.info[i4 + 1] = s; this.info[i4 + 2] = p1; this.info[i4 + 3] = p2;
      if (e1) { this.ex1[i4] = e1[0]; this.ex1[i4 + 1] = e1[1]; this.ex1[i4 + 2] = e1[2]; this.ex1[i4 + 3] = e1[3]; }
      if (e2) { this.ex2[i4] = e2[0]; this.ex2[i4 + 1] = e2[1]; this.ex2[i4 + 2] = e2[2]; this.ex2[i4 + 3] = e2[3]; }
    }
    return i;
  }
  tri(a, b, c) {
    if (this.ni + 3 > this.idx.length) { const n = new Uint32Array(this.idx.length * 2); n.set(this.idx); this.idx = n; }
    this.idx[this.ni++] = a; this.idx[this.ni++] = b; this.idx[this.ni++] = c;
  }
  get triCount() { return this.ni / 3; }
  toGeometry() {
    const g = new THREE.BufferGeometry(), n = this.nv;
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, n * 3), 3));
    if (this.full) {
      g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, n * 3), 3));
      g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, n * 2), 2));
      g.setAttribute('aCol', new THREE.BufferAttribute(this.col.slice(0, n * 4), 4, true));
      g.setAttribute('aInfo', new THREE.BufferAttribute(this.info.slice(0, n * 4), 4));
    }
    if (this.ex >= 1) g.setAttribute('aEx1', new THREE.BufferAttribute(this.ex1.slice(0, n * 4), 4));
    if (this.ex >= 2) g.setAttribute('aEx2', new THREE.BufferAttribute(this.ex2.slice(0, n * 4), 4));
    g.setIndex(new THREE.BufferAttribute(this.idx.slice(0, this.ni), 1));
    g.computeBoundingSphere();
    return g;
  }
}

const NOOPT = {};

export class Builder {
  constructor(cellSize = 110) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.glass = new Chan('glass');
    this.mover = new Chan('mover');
    this.cur = null;
    this.ox = 0; this.oy = 0; this.oz = 0; this.yaw = 0; this.c = 1; this.s = 0;
    this.stack = [];
    this.out = { smoke: [], lamps: [], vanes: [], windows: 0 };
  }
  /** choose the spatial cell (main + proxy channel) that receives the following geometry */
  setCell(wx, wz) {
    const cs = this.cellSize, key = Math.floor(wx / cs) + ',' + Math.floor(wz / cs);
    let c = this.cells.get(key);
    if (!c) { c = { key, main: new Chan('main'), proxy: new Chan('proxy') }; this.cells.set(key, c); }
    this.cur = c;
    return c;
  }
  // ---- local frame stack -------------------------------------------------------------------------
  frame(x, y, z, yaw = 0) {
    this.stack.push([this.ox, this.oy, this.oz, this.yaw, this.c, this.s]);
    const c = this.c, s = this.s;
    this.ox += x * c + z * s; this.oz += -x * s + z * c; this.oy += y;
    this.yaw += yaw; this.c = Math.cos(this.yaw); this.s = Math.sin(this.yaw);
    return this;
  }
  end() {
    const f = this.stack.pop();
    this.ox = f[0]; this.oy = f[1]; this.oz = f[2]; this.yaw = f[3]; this.c = f[4]; this.s = f[5];
    return this;
  }
  /** local point -> world */
  P(p) { return [this.ox + p[0] * this.c + p[2] * this.s, this.oy + p[1], this.oz - p[0] * this.s + p[2] * this.c]; }
  /** local direction -> world */
  D(p) { return [p[0] * this.c + p[2] * this.s, p[1], -p[0] * this.s + p[2] * this.c]; }

  // ---- generic quad / tri ---------------------------------------------------------------------------
  _chan(st) { return st.ch === 'glass' ? this.glass : st.ch === 'mover' ? this.mover : this.cur.main; }

  /**
   * quad a,b,c,d (local points, CCW seen from outside). o.facing = local direction the face must look at
   * (flips the winding when needed). uv: planar basis at `a` (u along a->b, v up the face) in metres.
   * o.u0/o.v0 uv offsets, o.us/o.vs scales, o.uvs = explicit corner uvs [u,v]*4, o.ao = number | [4].
   */
  quad(a, b, c, d, st, o) {
    o = o || NOOPT;
    let A = this.P(a), B = this.P(b), C = this.P(c), Dd = this.P(d);
    let n = cross(sub(C, A), sub(Dd, B));                 // diagonal cross product: valid also for quads collapsed into triangles
    if (len(n) < 1e-9) return this;                       // zero area: nothing to draw (and a zero normal would turn into NaN in the shader)
    n = nrm(n);
    let flip = false;
    if (o.facing) { const h = this.D(o.facing); if (dot(n, h) < 0) flip = true; }
    // reversed winding keeps the u axis running left->right as seen from the facing side: (a,b,c,d) -> (b,a,d,c)
    if (flip) { const tA = A, tC = C; A = B; B = tA; C = Dd; Dd = tC; n = [-n[0], -n[1], -n[2]]; }
    const ch = this._chan(st);
    const eb = sub(B, A), e1 = nrm(len(eb) > 1e-6 ? eb : sub(C, A)), e2 = cross(n, e1);
    const us = o.us || 1, vs = o.vs || 1, u0 = o.u0 || 0, v0 = o.v0 || 0;
    const aoA = o.ao !== undefined ? o.ao : (st.ao !== undefined ? st.ao : 1);
    const pts = [A, B, C, Dd];
    const base = ch.nv;
    const m = st.m, s = st.s || 0;
    let p1 = st.p1 || 0, p2 = st.p2 || 0;
    // unflipped-order ao / uvs index permutation: if flipped, b<->d
    const perm = flip ? [1, 0, 3, 2] : [0, 1, 2, 3];
    let cx = 0, cy = 0, cz = 0, wd = 0, ht = 0;
    if (ch.kind === 'glass') {
      cx = (A[0] + B[0] + C[0] + Dd[0]) * 0.25; cy = (A[1] + B[1] + C[1] + Dd[1]) * 0.25; cz = (A[2] + B[2] + C[2] + Dd[2]) * 0.25;
      wd = len(sub(B, A)); ht = len(sub(Dd, A));
      p1 = st.thr || 0; p2 = wd;
    }
    for (let k = 0; k < 4; k++) {
      const P = pts[k], pk = perm[k];
      let u, v;
      if (o.uvs) { u = o.uvs[pk * 2]; v = o.uvs[pk * 2 + 1]; }
      else if (ch.kind === 'glass') { u = (k === 1 || k === 2) ? 1 : 0; v = (k >= 2) ? 1 : 0; }
      else { const r = sub(P, A); u = dot(r, e1) * us + u0; v = dot(r, e2) * vs + v0; }
      const ao = Array.isArray(aoA) ? aoA[pk] : aoA;
      let ex1, ex2;
      if (ch.kind === 'glass') ex1 = [cx, cy, cz, ht];
      else if (ch.kind === 'mover') {
        const t = st.type;
        if (t === 3) ex1 = [P[0], st.topY !== undefined ? this.oy + st.topY : P[1], P[2], 3];
        else { const h = this.P(st.hinge || [0, 0, 0]); ex1 = [h[0], h[1], h[2], t]; }
        const ax = this.D(st.axis || [0, 1, 0]);
        ex2 = [ax[0], ax[1], ax[2], st.amp !== undefined ? st.amp : 0.3];
      }
      ch.v(P, n, u, v, st.c, ao, ch.kind === 'glass' ? (st.type || 0) : m, s, p1, p2, ex1, ex2);
    }
    ch.tri(base, base + 1, base + 2); ch.tri(base, base + 2, base + 3);
    return this;
  }
  tri(a, b, c, st, o) {
    o = o || NOOPT;
    let A = this.P(a), B = this.P(b), C = this.P(c);
    let n = cross(sub(B, A), sub(C, A));
    if (len(n) < 1e-9) return this;
    n = nrm(n);
    let flip = false;
    if (o.facing) { const h = this.D(o.facing); if (dot(n, h) < 0) flip = true; }
    if (flip) { const t = B; B = C; C = t; n = [-n[0], -n[1], -n[2]]; }
    const ch = this._chan(st);
    const eb = sub(B, A), e1 = nrm(len(eb) > 1e-6 ? eb : sub(C, A)), e2 = cross(n, e1);
    const us = o.us || 1, vs = o.vs || 1, u0 = o.u0 || 0, v0 = o.v0 || 0;
    const aoA = o.ao !== undefined ? o.ao : (st.ao !== undefined ? st.ao : 1);
    const base = ch.nv;
    const perm = flip ? [0, 2, 1] : [0, 1, 2];
    const pts = [A, B, C];
    for (let k = 0; k < 3; k++) {
      const P = pts[k], pk = perm[k], r = sub(P, A);
      const ao = Array.isArray(aoA) ? aoA[pk] : aoA;
      const uu = o.uvs ? o.uvs[pk * 2] : dot(r, e1) * us + u0, vv = o.uvs ? o.uvs[pk * 2 + 1] : dot(r, e2) * vs + v0;
      ch.v(P, n, uu, vv, st.c, ao, st.m, st.s || 0, st.p1 || 0, st.p2 || 0);
    }
    ch.tri(base, base + 1, base + 2);
    return this;
  }
  /** oriented box: centre c, unit axes ax/ay/az (local vectors), half sizes. faces: all unless o.faces */
  obox(c, ax, ay, az, hx, hy, hz, st, o) {
    o = o || NOOPT;
    const faces = o.faces || 'xXyYzZ';
    const pt = (sx, sy, sz) => [c[0] + ax[0] * hx * sx + ay[0] * hy * sy + az[0] * hz * sz, c[1] + ax[1] * hx * sx + ay[1] * hy * sy + az[1] * hz * sz, c[2] + ax[2] * hx * sx + ay[2] * hy * sy + az[2] * hz * sz];
    const q = (a, b, cc, d, f, u0, v0) => this.quad(a, b, cc, d, st, { facing: f, u0: u0 + (o.u0 || 0), v0: v0 + (o.v0 || 0), ao: o.ao, us: o.us, vs: o.vs });
    const neg = (v) => [-v[0], -v[1], -v[2]];
    if (faces.includes('x')) q(pt(1, -1, 1), pt(1, -1, -1), pt(1, 1, -1), pt(1, 1, 1), ax, 0, 0);
    if (faces.includes('X')) q(pt(-1, -1, -1), pt(-1, -1, 1), pt(-1, 1, 1), pt(-1, 1, -1), neg(ax), 0, 0);
    if (faces.includes('y')) q(pt(-1, 1, 1), pt(1, 1, 1), pt(1, 1, -1), pt(-1, 1, -1), ay, 0, 0);
    if (faces.includes('Y')) q(pt(-1, -1, -1), pt(1, -1, -1), pt(1, -1, 1), pt(-1, -1, 1), neg(ay), 0, 0);
    if (faces.includes('z')) q(pt(-1, -1, 1), pt(1, -1, 1), pt(1, 1, 1), pt(-1, 1, 1), az, 0, 0);
    if (faces.includes('Z')) q(pt(1, -1, -1), pt(-1, -1, -1), pt(-1, 1, -1), pt(1, 1, -1), neg(az), 0, 0);
    return this;
  }
  /** flat disc / fan in the plane spanned by unit vectors u,v at centre c (uv = -1..1 for the dial shader) */
  disc(c, u, v, r, seg, st, facing) {
    for (let k = 0; k < seg; k++) {
      const a0 = (k / seg) * Math.PI * 2, a1 = ((k + 1) / seg) * Math.PI * 2;
      const p = (a) => [c[0] + (u[0] * Math.cos(a) + v[0] * Math.sin(a)) * r, c[1] + (u[1] * Math.cos(a) + v[1] * Math.sin(a)) * r, c[2] + (u[2] * Math.cos(a) + v[2] * Math.sin(a)) * r];
      this.tri(c, p(a0), p(a1), st, { facing, uvs: [0, 0, Math.cos(a0), Math.sin(a0), Math.cos(a1), Math.sin(a1)] });
    }
    return this;
  }

  /** axis-aligned (in the local frame) box; o.bottom adds the underside; o.v0 = height of y0 above the ground (uv.v offset) */
  box(x0, y0, z0, x1, y1, z1, st, o) {
    o = o || NOOPT;
    const v0 = o.v0 || 0;
    const faces = o.faces || 'sntwe'; // s=+z n=-z e=+x w=-x t=top b=bottom
    const ao = o.ao;
    const q = (a, b, c, d, f, u0, v00) => this.quad(a, b, c, d, st, { facing: f, u0, v0: v00, ao: ao !== undefined ? ao : undefined, us: o.us, vs: o.vs });
    if (faces.includes('s')) q([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1], [0, 0, 1], x0, y0 + v0);
    if (faces.includes('n')) q([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [0, 0, -1], -x1, y0 + v0);
    if (faces.includes('e')) q([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [1, 0, 0], -z1, y0 + v0);
    if (faces.includes('w')) q([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0], [-1, 0, 0], z0, y0 + v0);
    if (faces.includes('t')) q([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0], [0, 1, 0], x0, -z1);
    if (faces.includes('b') || o.bottom) q([x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [0, -1, 0], x0, z0);
    return this;
  }
  /** box by centre + size */
  boxC(cx, cy, cz, sx, sy, sz, st, o) { return this.box(cx - sx / 2, cy - sy / 2, cz - sz / 2, cx + sx / 2, cy + sy / 2, cz + sz / 2, st, o); }

  /**
   * surface of revolution about a vertical axis through (cx,*,cz). prof = [[radius, y], ...] bottom -> top (y relative to cy).
   * o.flat: faceted (per-segment) normals; o.rot: start angle; o.sx/o.sz elliptical scale; o.closeBottom/Top add caps.
   */
  lathe(cx, cy, cz, prof, seg, st, o) {
    o = o || NOOPT;
    const rot = o.rot || 0, sx = o.sx || 1, sz = o.sz || 1;
    const nR = prof.length;
    const ch = this._chan(st);
    const aoA = o.ao !== undefined ? o.ao : (st.ao !== undefined ? st.ao : 1);
    const vs = o.vs || 1, us = o.us || 1;
    // profile normals (2D: outward radial component nr, vertical ny)
    const pn = [];
    for (let i = 0; i < nR; i++) {
      const i0 = Math.max(0, i - 1), i1 = Math.min(nR - 1, i + 1);
      const dr = prof[i1][0] - prof[i0][0], dy = prof[i1][1] - prof[i0][1];
      const l = Math.hypot(dr, dy) || 1;
      pn.push([dy / l, -dr / l]); // rotate tangent (dr,dy) by -90deg -> outward for a profile going upward
    }
    const rmax = Math.max(...prof.map((p) => p[0])) || 1;
    for (let i = 0; i < nR - 1; i++) {
      const r0 = prof[i][0], r1 = prof[i + 1][0], y0 = prof[i][1], y1 = prof[i + 1][1];
      if (r0 < 1e-5 && r1 < 1e-5) continue;
      const slen = Math.hypot(r1 - r0, y1 - y0);
      const vv0 = (o.v0 || 0) + (o.vAbs ? y0 : 0), vv1 = vv0 + slen * vs;
      for (let k = 0; k < seg; k++) {
        const a0 = rot + (k / seg) * Math.PI * 2, a1 = rot + ((k + 1) / seg) * Math.PI * 2;
        const c0 = Math.cos(a0), s0 = Math.sin(a0), c1 = Math.cos(a1), s1 = Math.sin(a1);
        const am = (a0 + a1) * 0.5, cm = Math.cos(am), sm = Math.sin(am);
        const mk = (r, y, cc, ss) => [cx + r * cc * sx * (1), cy + y, cz + r * ss * sz];
        const pA = this.P(mk(r0, y0, c0, s0)), pB = this.P(mk(r0, y0, c1, s1));
        const pC = this.P(mk(r1, y1, c1, s1)), pD = this.P(mk(r1, y1, c0, s0));
        const circ0 = Math.PI * 2 * Math.max(r0, 0.001) * us, circ1 = Math.PI * 2 * Math.max(r1, 0.001) * us;
        const uA = (k / seg) * circ0, uB = ((k + 1) / seg) * circ0, uC = ((k + 1) / seg) * circ1, uD = (k / seg) * circ1;
        // normals
        let nA, nB, nC, nD;
        const nrmAt = (i2, cc, ss) => this.D([pn[i2][0] * cc / sx, pn[i2][1], pn[i2][0] * ss / sz]);
        if (o.flat) {
          const f = this.D([pn[i][0] * cm / sx * 0.5 + pn[i + 1][0] * cm / sx * 0.5, (pn[i][1] + pn[i + 1][1]) * 0.5, (pn[i][0] + pn[i + 1][0]) * 0.5 * sm / sz]);
          nA = nB = nC = nD = nrm(f);
        } else {
          nA = nrm(nrmAt(i, c0, s0)); nB = nrm(nrmAt(i, c1, s1)); nC = nrm(nrmAt(i + 1, c1, s1)); nD = nrm(nrmAt(i + 1, c0, s0));
        }
        // geometric normal to fix winding
        let g = cross(sub(pB, pA), sub(pD, pA));
        if (len(g) < 1e-9) g = cross(sub(pB, pA), sub(pC, pA));
        const flip = dot(g, [nA[0] + nC[0], nA[1] + nC[1], nA[2] + nC[2]]) < 0;
        const ao0 = Array.isArray(aoA) ? aoA[0] : aoA, ao1 = Array.isArray(aoA) ? aoA[1] : aoA;
        const base = ch.nv;
        const col = st.c;
        const put = (P, N, u, v, ao) => ch.v(P, N, u, v, col, ao, st.m, st.s || 0, st.p1 || 0, st.p2 || 0);
        if (!flip) {
          put(pA, nA, uA, vv0, ao0); put(pB, nB, uB, vv0, ao0); put(pC, nC, uC, vv1, ao1); put(pD, nD, uD, vv1, ao1);
        } else {
          put(pA, nA, uA, vv0, ao0); put(pD, nD, uD, vv1, ao1); put(pC, nC, uC, vv1, ao1); put(pB, nB, uB, vv0, ao0);
        }
        ch.tri(base, base + 1, base + 2); ch.tri(base, base + 2, base + 3);
      }
    }
    if (o.capTop || o.capBottom) {
      const top = prof[nR - 1], bot = prof[0];
      const cap = (r, y, up) => {
        for (let k = 0; k < seg; k++) {
          const a0 = rot + (k / seg) * Math.PI * 2, a1 = rot + ((k + 1) / seg) * Math.PI * 2;
          const p0 = [cx, cy + y, cz], p1 = [cx + r * Math.cos(a0) * sx, cy + y, cz + r * Math.sin(a0) * sz], p2 = [cx + r * Math.cos(a1) * sx, cy + y, cz + r * Math.sin(a1) * sz];
          this.tri(p0, p1, p2, st, { facing: [0, up ? 1 : -1, 0], u0: 0, v0: 0, ao: aoA });
        }
      };
      if (o.capTop && top[0] > 1e-4) cap(top[0], top[1], true);
      if (o.capBottom && bot[0] > 1e-4) cap(bot[0], bot[1], false);
    }
    return this;
  }
  /** tapered upright cylinder / cone: radius r0 at y0 -> r1 at y1 */
  cyl(cx, y0, cz, r0, r1, y1, seg, st, o) {
    return this.lathe(cx, 0, cz, [[r0, y0], [r1, y1]], seg, st, o);
  }

  // ---- shadow proxies (closed solids, positions only) ------------------------------------------------
  _pq(a, b, c, d) {
    const ch = this.cur.proxy, base = ch.nv;
    for (const p of [a, b, c, d]) ch.v(this.P(p));
    ch.tri(base, base + 1, base + 2); ch.tri(base, base + 2, base + 3);
  }
  _pt(a, b, c) {
    const ch = this.cur.proxy, base = ch.nv;
    for (const p of [a, b, c]) ch.v(this.P(p));
    ch.tri(base, base + 1, base + 2);
  }
  pbox(x0, y0, z0, x1, y1, z1) {
    this._pq([x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]);
    this._pq([x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]);
    this._pq([x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]);
    this._pq([x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]);
    this._pq([x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]);
    return this;
  }
  /** gable roof solid (ridge along local x): half extents hx (incl. overhang), hz, eave height ye, ridge height yr */
  pgable(hx, hz, ye, yr) {
    this._pq([-hx, ye, hz], [hx, ye, hz], [hx, yr, 0], [-hx, yr, 0]);
    this._pq([hx, ye, -hz], [-hx, ye, -hz], [-hx, yr, 0], [hx, yr, 0]);
    this._pt([hx, ye, hz], [hx, ye, -hz], [hx, yr, 0]);
    this._pt([-hx, ye, -hz], [-hx, ye, hz], [-hx, yr, 0]);
    this._pq([-hx, ye, -hz], [hx, ye, -hz], [hx, ye, hz], [-hx, ye, hz]);
    return this;
  }
  /** hip roof solid: half extents hx,hz at eave ye, ridge half-length rl at yr */
  phip(hx, hz, ye, yr, rl) {
    this._pq([-hx, ye, hz], [hx, ye, hz], [rl, yr, 0], [-rl, yr, 0]);
    this._pq([hx, ye, -hz], [-hx, ye, -hz], [-rl, yr, 0], [rl, yr, 0]);
    this._pt([hx, ye, hz], [hx, ye, -hz], [rl, yr, 0]);
    this._pq([hx, ye, hz], [rl, yr, 0], [rl, yr, 0], [hx, ye, -hz]);
    this._pt([-hx, ye, -hz], [-hx, ye, hz], [-rl, yr, 0]);
    this._pq([-hx, ye, -hz], [hx, ye, -hz], [hx, ye, hz], [-hx, ye, hz]);
    return this;
  }
  /** lathe-shaped proxy (octagonal spire, round towers) */
  plathe(cx, cy, cz, prof, seg, rot = 0) {
    const ch = this.cur.proxy;
    for (let i = 0; i < prof.length - 1; i++) {
      for (let k = 0; k < seg; k++) {
        const a0 = rot + (k / seg) * Math.PI * 2, a1 = rot + ((k + 1) / seg) * Math.PI * 2;
        const pt = (r, y, a) => [cx + r * Math.cos(a), cy + y, cz + r * Math.sin(a)];
        this._pq(pt(prof[i][0], prof[i][1], a0), pt(prof[i][0], prof[i][1], a1), pt(prof[i + 1][0], prof[i + 1][1], a1), pt(prof[i + 1][0], prof[i + 1][1], a0));
      }
    }
    return this;
  }
}

/** simple style factory */
export function S(m, c, s = 0, p1 = 0, p2 = 0, extra) {
  const st = { m, c, s, p1, p2 };
  if (extra) Object.assign(st, extra);
  return st;
}
