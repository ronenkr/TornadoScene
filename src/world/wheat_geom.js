// Wheat geometry builders. Everything is "parametric": a vertex only carries WHICH part of the plant it belongs
// to and its parametric coordinates; the vertex shader (wheat_shaders.js) builds the actual bent plant from them.
//
//   attribute position = (u, v, k)   u = 0..1 along the part, v = -1..1 across it, k = per-vertex aux random
//   attribute aInfo    = (part, index, aux0, aux1)
//
// parts: 0 stem (camera facing ribbon), 1 leaf (folded blade), 2 ear (crossed ribbons or camera ribbon),
//        3 awn (hair-thin camera ribbon)
import * as THREE from 'three';

export const PART = { STEM: 0, LEAF: 1, EAR: 2, AWN: 3 };

class Builder {
  constructor() { this.pos = []; this.info = []; this.idx = []; }
  vert(u, v, k, part, index, a0 = 0, a1 = 0) {
    this.pos.push(u, v, k); this.info.push(part, index, a0, a1);
    return this.pos.length / 3 - 1;
  }
  quad(a, b, c, d) { this.idx.push(a, b, c, b, d, c); }  // a b / c d  (a-b lower ring, c-d upper ring)
  geometry() {
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(this.pos), 3));
    g.setAttribute('aInfo', new THREE.BufferAttribute(new Float32Array(this.info), 4));
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(this.idx), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-1e5, -1e5, -1e5), new THREE.Vector3(1e5, 1e5, 1e5));
    return g;
  }
}

// ribbon with `rings` rings of 2 verts (v=-1,+1); returns ids of the first ring start
function ribbon(B, rings, part, index, a0fn = () => 0) {
  const ids = [];
  for (let i = 0; i < rings; i++) {
    const u = i / (rings - 1);
    const l = B.vert(u, -1, 0, part, index, a0fn(i), 0), r = B.vert(u, 1, 0, part, index, a0fn(i), 0);
    ids.push([l, r]);
  }
  for (let i = 0; i < rings - 1; i++) B.quad(ids[i][0], ids[i][1], ids[i + 1][0], ids[i + 1][1]);
}

// leaf: `rings` rings of 3 verts (left edge, mid rib, right edge) -> folded blade
function leaf(B, rings, index, fold) {
  const ids = [];
  for (let i = 0; i < rings; i++) {
    const u = i / (rings - 1);
    const row = fold ? [-1, 0, 1] : [-1, 1];
    ids.push(row.map((v) => B.vert(u, v, 0, PART.LEAF, index, fold ? 1 : 0, 0)));
  }
  for (let i = 0; i < rings - 1; i++) {
    const a = ids[i], b = ids[i + 1];
    for (let j = 0; j < a.length - 1; j++) B.quad(a[j], a[j + 1], b[j], b[j + 1]);
  }
}

/**
 * Full plant (near tier): stem + 3 leaves + ear (3 crossed ribbons) + awns.
 * detail 1 = everything, 0.7 = fewer awns, 0.4 = no awns, simpler ear/leaves.
 */
export function buildNearStalk(detail = 1) {
  const B = new Builder();
  const stemRings = detail > 0.5 ? 7 : 5;
  ribbon(B, stemRings, PART.STEM, 0);
  const leafRings = detail > 0.5 ? 5 : 4;
  const nLeaves = detail > 0.5 ? 3 : 2;
  for (let j = 0; j < nLeaves; j++) leaf(B, leafRings, j, detail > 0.5);
  // ear: crossed ribbons (index 0..2 = azimuth planes) with alternating ring parity for scalloped spikelets
  const earRings = detail > 0.5 ? 9 : 6;
  const planes = detail > 0.5 ? 3 : 2;
  for (let k = 0; k < planes; k++) ribbon(B, earRings, PART.EAR, k, (i) => i & 1);
  // awns
  const nAwn = detail > 0.85 ? 14 : detail > 0.5 ? 8 : 0;
  for (let a = 0; a < nAwn; a++) ribbon(B, 3, PART.AWN, a, () => nAwn);
  return B.geometry();
}

/** Simplified plant (mid tier): stem + 2 flat leaves + one camera-facing ear ribbon. */
export function buildMidStalk(detail = 1) {
  const B = new Builder();
  ribbon(B, 4, PART.STEM, 0);
  const nLeaves = detail > 0.5 ? 2 : 1;
  for (let j = 0; j < nLeaves; j++) leaf(B, 3, j === 0 ? 2 : 0, false);
  ribbon(B, 5, PART.EAR, 3, (i) => i & 1);
  if (detail > 0.85) { // two awn hairs for the fuzzy halo
    for (let a = 0; a < 2; a++) ribbon(B, 2, PART.AWN, a, () => 2);
  }
  return B.geometry();
}

/**
 * Square grid ring (like a geometry clipmap level) for the canopy shells: N x N cells in [-N/2, N/2],
 * with the central `hole` cells (per side, centred) removed. Position = (gx, gz, 0) in cell units.
 */
export function buildRing(N, hole) {
  const verts = [], idx = [];
  const id = (i, j) => j * (N + 1) + i;
  const half = N / 2;
  for (let j = 0; j <= N; j++) for (let i = 0; i <= N; i++) verts.push(i - half, j - half, 0);
  const h2 = hole / 2;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const x0 = i - half, x1 = x0 + 1, z0 = j - half, z1 = z0 + 1;
    if (hole > 0 && x0 >= -h2 && x1 <= h2 && z0 >= -h2 && z1 <= h2) continue;
    const a = id(i, j), b = id(i + 1, j), c = id(i + 1, j + 1), d = id(i, j + 1);
    idx.push(a, d, b, b, d, c);
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(verts), 3));
  g.setIndex(idx);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-1e5, -1e5, -1e5), new THREE.Vector3(1e5, 1e5, 1e5));
  return g;
}
