// THE BYSTANDER - geometry toolkit: SDF kit, surface-nets mesher, mesh container, skin weights, loft helper.
// Everything here is deterministic and runs once at init.
import { BONES, BI, NB } from './subject_rig.js';

// ------------------------------------------------------------------------------------------------------------------
// SDF kit (closures over scalars; no allocation in the sampling path)
// ------------------------------------------------------------------------------------------------------------------
const hypot3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);

export const sdf = {
  // axis-aligned ellipsoid (Inigo Quilez' bound-based approximation)
  ell(cx, cy, cz, rx, ry, rz) {
    const irx = 1 / rx, iry = 1 / ry, irz = 1 / rz, i2x = irx * irx, i2y = iry * iry, i2z = irz * irz;
    return (x, y, z) => {
      x -= cx; y -= cy; z -= cz;
      const k0 = hypot3(x * irx, y * iry, z * irz);
      const k1 = hypot3(x * i2x, y * i2y, z * i2z);
      return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
    };
  },
  // ellipsoid rotated by (rotation about x, then y, then z) in radians
  ellR(cx, cy, cz, rx, ry, rz, ax = 0, ay = 0, az = 0) {
    const ca = Math.cos(ax), sa = Math.sin(ax), cb = Math.cos(ay), sb = Math.sin(ay), cc = Math.cos(az), sc = Math.sin(az);
    // R = Rz * Ry * Rx ; we need R^T (world -> local)
    const r00 = cc * cb, r01 = cc * sb * sa - sc * ca, r02 = cc * sb * ca + sc * sa;
    const r10 = sc * cb, r11 = sc * sb * sa + cc * ca, r12 = sc * sb * ca - cc * sa;
    const r20 = -sb, r21 = cb * sa, r22 = cb * ca;
    const irx = 1 / rx, iry = 1 / ry, irz = 1 / rz, i2x = irx * irx, i2y = iry * iry, i2z = irz * irz;
    return (x, y, z) => {
      x -= cx; y -= cy; z -= cz;
      const lx = r00 * x + r10 * y + r20 * z, ly = r01 * x + r11 * y + r21 * z, lz = r02 * x + r12 * y + r22 * z;
      const k0 = hypot3(lx * irx, ly * iry, lz * irz);
      const k1 = hypot3(lx * i2x, ly * i2y, lz * i2z);
      return k1 < 1e-9 ? -Math.min(rx, ry, rz) : k0 * (k0 - 1) / k1;
    };
  },
  // round cone / capsule from a to b with radii ra, rb
  cap(ax, ay, az, bx, by, bz, ra, rb = ra) {
    const dx = bx - ax, dy = by - ay, dz = bz - az, l2 = dx * dx + dy * dy + dz * dz || 1e-12;
    return (x, y, z) => {
      const px = x - ax, py = y - ay, pz = z - az;
      let t = (px * dx + py * dy + pz * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
      const qx = px - dx * t, qy = py - dy * t, qz = pz - dz * t;
      return Math.sqrt(qx * qx + qy * qy + qz * qz) - (ra + (rb - ra) * t);
    };
  },
  sphere(cx, cy, cz, r) { return (x, y, z) => hypot3(x - cx, y - cy, z - cz) - r; },
  // rounded box (half extents hx,hy,hz, corner radius r), optionally rotated about y
  box(cx, cy, cz, hx, hy, hz, r = 0, ay = 0) {
    const c = Math.cos(ay), s = Math.sin(ay);
    return (x, y, z) => {
      x -= cx; y -= cy; z -= cz;
      const lx = c * x - s * z, lz = s * x + c * z;
      const qx = Math.abs(lx) - hx + r, qy = Math.abs(y) - hy + r, qz = Math.abs(lz) - hz + r;
      const mx = Math.max(qx, 0), my = Math.max(qy, 0), mz = Math.max(qz, 0);
      return Math.sqrt(mx * mx + my * my + mz * mz) + Math.min(Math.max(qx, qy, qz), 0) - r;
    };
  },
  smin(k, f, g) {
    const ik = 1 / k;
    return (x, y, z) => {
      const a = f(x, y, z), b = g(x, y, z);
      const h = Math.max(k - Math.abs(a - b), 0) * ik;
      return Math.min(a, b) - h * h * k * 0.25;
    };
  },
  sminN(k, ...fs) { return fs.reduce((a, b) => sdf.smin(k, a, b)); },
  smax(k, f, g) {
    const ik = 1 / k;
    return (x, y, z) => {
      const a = f(x, y, z), b = g(x, y, z);
      const h = Math.max(k - Math.abs(a - b), 0) * ik;
      return Math.max(a, b) + h * h * k * 0.25;
    };
  },
  // smooth subtraction: remove g from f
  sub(k, f, g) { return sdf.smax(k, f, (x, y, z) => -g(x, y, z)); },
  // conservative bounding wrapper: far from the bounding sphere return a lower bound instead of evaluating f
  bound(f, cx, cy, cz, R) {
    return (x, y, z) => {
      const d = hypot3(x - cx, y - cy, z - cz) - R;
      return d > 0.03 ? d : f(x, y, z);
    };
  },
  // mirror across x = 0 (evaluates f on |x|)
  mirror(f) { return (x, y, z) => f(Math.abs(x), y, z); },
  shift(f, dx, dy, dz) { return (x, y, z) => f(x - dx, y - dy, z - dz); },
};

// ------------------------------------------------------------------------------------------------------------------
// Naive surface nets (smooth quad mesh from an SDF) + SDF-gradient normals + Newton projection.
//   returns { pos: Float32Array, nrm: Float32Array, idx: Uint32Array } in the SDF's coordinate frame.
// ------------------------------------------------------------------------------------------------------------------
export function surfaceNets(f, min, max, h, opt = {}) {
  const nx = Math.ceil((max[0] - min[0]) / h), ny = Math.ceil((max[1] - min[1]) / h), nz = Math.ceil((max[2] - min[2]) / h);
  const sx = nx + 1, sy = ny + 1, sz = nz + 1;
  const D = new Float32Array(sx * sy * sz);
  const B = opt.block || 6;                         // coarse block size in cells for narrow-band culling
  const bx = Math.ceil(nx / B), by = Math.ceil(ny / B), bz = Math.ceil(nz / B);
  const slack = opt.slack || 1.25;
  for (let kb = 0; kb < bz; kb++) for (let jb = 0; jb < by; jb++) for (let ib = 0; ib < bx; ib++) {
    const i0 = ib * B, j0 = jb * B, k0 = kb * B;
    const i1 = Math.min(i0 + B, nx), j1 = Math.min(j0 + B, ny), k1 = Math.min(k0 + B, nz);
    const cx = min[0] + (i0 + i1) * 0.5 * h, cy = min[1] + (j0 + j1) * 0.5 * h, cz = min[2] + (k0 + k1) * 0.5 * h;
    const rad = 0.5 * h * Math.sqrt((i1 - i0) * (i1 - i0) + (j1 - j0) * (j1 - j0) + (k1 - k0) * (k1 - k0)) * slack + h;
    const dc = f(cx, cy, cz);
    if (Math.abs(dc) > rad) {
      const v = dc > 0 ? Math.max(dc - rad, h) : Math.min(dc + rad, -h);
      for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) { const o = (k * sy + j) * sx; for (let i = i0; i <= i1; i++) D[o + i] = v; }
    } else {
      for (let k = k0; k <= k1; k++) for (let j = j0; j <= j1; j++) { const o = (k * sy + j) * sx; for (let i = i0; i <= i1; i++) D[o + i] = f(min[0] + i * h, min[1] + j * h, min[2] + k * h); }
    }
  }
  // cell vertices
  const cellV = new Int32Array(nx * ny * nz).fill(-1);
  const pos = [];
  const E = [[0, 1], [2, 3], [4, 5], [6, 7], [0, 2], [1, 3], [4, 6], [5, 7], [0, 4], [1, 5], [2, 6], [3, 7]];
  const cd = new Float64Array(8);
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    let mask = 0;
    for (let c = 0; c < 8; c++) { const v = D[((k + (c >> 2)) * sy + (j + ((c >> 1) & 1))) * sx + i + (c & 1)]; cd[c] = v; if (v < 0) mask |= 1 << c; }
    if (mask === 0 || mask === 255) continue;
    let px = 0, py = 0, pz = 0, n = 0;
    for (let e = 0; e < 12; e++) {
      const a = E[e][0], b = E[e][1];
      if (((mask >> a) & 1) === ((mask >> b) & 1)) continue;
      const t = cd[a] / (cd[a] - cd[b]);
      const ax = a & 1, ay = (a >> 1) & 1, az = a >> 2, bx_ = b & 1, by_ = (b >> 1) & 1, bz_ = b >> 2;
      px += ax + (bx_ - ax) * t; py += ay + (by_ - ay) * t; pz += az + (bz_ - az) * t; n++;
    }
    cellV[(k * ny + j) * nx + i] = pos.length / 3;
    pos.push(min[0] + (i + px / n) * h, min[1] + (j + py / n) * h, min[2] + (k + pz / n) * h);
  }
  // quads over grid edges with a sign change
  const idx = [];
  const cv = (i, j, k) => cellV[(k * ny + j) * nx + i];
  const emit = (a, b, c, d, flip) => { if (a < 0 || b < 0 || c < 0 || d < 0) return; if (flip) idx.push(a, c, b, a, d, c); else idx.push(a, b, c, a, c, d); };
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const d0 = D[(k * sy + j) * sx + i];
    if (i < nx && j > 0 && k > 0 && j < ny && k < nz) {                  // x-edge
      const d1 = D[(k * sy + j) * sx + i + 1];
      if ((d0 < 0) !== (d1 < 0)) emit(cv(i, j - 1, k - 1), cv(i, j, k - 1), cv(i, j, k), cv(i, j - 1, k), d0 < 0);
    }
    if (j < ny && i > 0 && k > 0 && i < nx && k < nz) {                  // y-edge
      const d1 = D[(k * sy + j + 1) * sx + i];
      if ((d0 < 0) !== (d1 < 0)) emit(cv(i - 1, j, k - 1), cv(i - 1, j, k), cv(i, j, k), cv(i, j, k - 1), d0 < 0);
    }
    if (k < nz && i > 0 && j > 0 && i < nx && j < ny) {                  // z-edge
      const d1 = D[((k + 1) * sy + j) * sx + i];
      if ((d0 < 0) !== (d1 < 0)) emit(cv(i - 1, j - 1, k), cv(i, j - 1, k), cv(i, j, k), cv(i - 1, j, k), d0 < 0);
    }
  }
  const nv = pos.length / 3;
  const P = new Float32Array(pos), N = new Float32Array(nv * 3);
  const eps = (opt.eps || 0.45) * h;
  const iters = opt.project === undefined ? 1 : opt.project;
  for (let v = 0; v < nv; v++) {
    let x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    let gx = 0, gy = 0, gz = 0;
    for (let it = 0; it <= iters; it++) {
      gx = f(x + eps, y, z) - f(x - eps, y, z); gy = f(x, y + eps, z) - f(x, y - eps, z); gz = f(x, y, z + eps) - f(x, y, z - eps);
      const gl2 = gx * gx + gy * gy + gz * gz;
      if (it < iters && gl2 > 1e-14) {
        const d = f(x, y, z), s = d * 2 * eps / gl2;                // gradient (unnormalised) is 2*eps*|grad|
        const step = Math.max(-h, Math.min(h, s));
        x -= gx * step; y -= gy * step; z -= gz * step;
      }
    }
    const gl = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
    P[v * 3] = x; P[v * 3 + 1] = y; P[v * 3 + 2] = z;
    N[v * 3] = gx / gl; N[v * 3 + 1] = gy / gl; N[v * 3 + 2] = gz / gl;
  }
  // make the winding agree with the gradient (flip the whole mesh if most triangles disagree)
  let agree = 0, tot = 0;
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
    const nx_ = uy * vz - uz * vy, ny_ = uz * vx - ux * vz, nz_ = ux * vy - uy * vx;
    const g = N[a] * nx_ + N[a + 1] * ny_ + N[a + 2] * nz_;
    if (g > 0) agree++; tot++;
  }
  if (agree < tot * 0.5) for (let t = 0; t < idx.length; t += 3) { const q = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = q; }
  return { pos: P, nrm: N, idx: new Uint32Array(idx), count: nv };
}

// ------------------------------------------------------------------------------------------------------------------
// Mesh container
// ------------------------------------------------------------------------------------------------------------------
export class Mesh {
  constructor() {
    this.pos = []; this.nrm = []; this.uv = []; this.si = []; this.sw = []; this.cl = []; this.ex = []; this.an = []; this.idx = [];
  }
  get count() { return this.pos.length / 3; }
  /** push one vertex; si/sw are 4-arrays (bone indices / weights) */
  vert(p, n, uv, si, sw, cl, ex, an) {
    this.pos.push(p[0], p[1], p[2]); this.nrm.push(n[0], n[1], n[2]);
    this.uv.push(uv ? uv[0] : 0, uv ? uv[1] : 0);
    this.si.push(si[0], si[1], si[2], si[3]); this.sw.push(sw[0], sw[1], sw[2], sw[3]);
    this.cl.push(cl ? cl[0] : 0, cl ? cl[1] : 0, cl ? cl[2] : 0, cl ? cl[3] : 0);
    this.ex.push(ex ? ex[0] : 0, ex ? ex[1] : 0, ex ? ex[2] : 0, ex ? ex[3] : 0);
    this.an.push(an ? an[0] : p[0], an ? an[1] : p[1], an ? an[2] : p[2]);
    return this.count - 1;
  }
  tri(a, b, c) { this.idx.push(a, b, c); }
  quad(a, b, c, d) { this.idx.push(a, b, c, a, c, d); }
  /** recompute smooth normals from the triangles (area weighted) */
  computeNormals() {
    const n = this.count, acc = new Float64Array(n * 3), P = this.pos, I = this.idx;
    for (let t = 0; t < I.length; t += 3) {
      const a = I[t] * 3, b = I[t + 1] * 3, c = I[t + 2] * 3;
      const ux = P[b] - P[a], uy = P[b + 1] - P[a + 1], uz = P[b + 2] - P[a + 2], vx = P[c] - P[a], vy = P[c + 1] - P[a + 1], vz = P[c + 2] - P[a + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const k of [a, b, c]) { acc[k] += nx; acc[k + 1] += ny; acc[k + 2] += nz; }
    }
    for (let i = 0; i < n; i++) {
      const x = acc[i * 3], y = acc[i * 3 + 1], z = acc[i * 3 + 2], l = Math.hypot(x, y, z) || 1;
      this.nrm[i * 3] = x / l; this.nrm[i * 3 + 1] = y / l; this.nrm[i * 3 + 2] = z / l;
    }
  }
  /** append another mesh (indices re-based) */
  append(m) {
    const base = this.count;
    for (const k of ['pos', 'nrm', 'uv', 'si', 'sw', 'cl', 'ex', 'an']) for (let i = 0; i < m[k].length; i++) this[k].push(m[k][i]);
    for (let i = 0; i < m.idx.length; i++) this.idx.push(m.idx[i] + base);
    return base;
  }
  toGeometry(THREE) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(this.nrm), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(this.uv), 2));
    g.setAttribute('aSkinIdx', new THREE.BufferAttribute(new Float32Array(this.si), 4));
    g.setAttribute('aSkinW', new THREE.BufferAttribute(new Float32Array(this.sw), 4));
    g.setAttribute('aCloth', new THREE.BufferAttribute(new Float32Array(this.cl), 4));
    g.setAttribute('aExtra', new THREE.BufferAttribute(new Float32Array(this.ex), 4));
    g.setAttribute('aAnchor', new THREE.BufferAttribute(new Float32Array(this.an), 3));
    g.setIndex(new THREE.BufferAttribute(this.count > 65535 ? new Uint32Array(this.idx) : new Uint16Array(this.idx), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 3.0);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-3, -0.5, -3), new THREE.Vector3(3, 3, 3));
    return g;
  }
}

// ------------------------------------------------------------------------------------------------------------------
// skin weights
// ------------------------------------------------------------------------------------------------------------------
export class WAcc {
  constructor() { this.b = new Int32Array(24); this.w = new Float64Array(24); this.n = 0; }
  reset() { this.n = 0; return this; }
  add(bone, w) {
    if (w <= 1e-5) return this;
    for (let i = 0; i < this.n; i++) if (this.b[i] === bone) { this.w[i] += w; return this; }
    this.b[this.n] = bone; this.w[this.n] = w; this.n++; return this;
  }
  /** writes top-4 normalised into si (4) and sw (4) */
  finish(si, sw) {
    const n = this.n;
    const order = [];
    for (let i = 0; i < n; i++) order.push(i);
    order.sort((a, b) => this.w[b] - this.w[a]);
    let s = 0;
    for (let k = 0; k < 4; k++) { const i = order[k]; if (i === undefined) { si[k] = 0; sw[k] = 0; } else { si[k] = this.b[i]; sw[k] = this.w[i]; s += this.w[i]; } }
    if (s < 1e-9) { si[0] = 0; sw[0] = 1; s = 1; }
    for (let k = 0; k < 4; k++) sw[k] /= s;
  }
}
export function segDist(px, py, pz, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az, l2 = dx * dx + dy * dy + dz * dz || 1e-12;
  let t = ((px - ax) * dx + (py - ay) * dy + (pz - az) * dz) / l2; t = t < 0 ? 0 : t > 1 ? 1 : t;
  return { d: Math.hypot(px - ax - dx * t, py - ay - dy * t, pz - az - dz * t), t };
}
export const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
export const mix = (a, b, t) => a + (b - a) * t;
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export { BONES, BI, NB };
