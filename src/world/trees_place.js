// Where the trees stand: hero oak, poplar rows/windbreaks, groves, orchard, hedgerows (+ hedgerow trees), shrubs, forest.
// Pure and deterministic (seeded RNG, no Math.random). Output: array of {x, z, v, s, yaw, cls, cast}
//   v   = index into VARIANTS     s = scale (1 = variant size)     cls = LOD class (see trees.js LODTAB)     cast = casts a (cascade-1) shadow
import { evalGround, ROAD_SEG, ROAD_META } from './ground.js';
import { VILLAGE, ROADS } from './layout.js';
import { makeRng } from './trees_gen.js';

export const VI = { oakHero: 0, oakA: 1, oakB: 2, oakC: 3, ashA: 4, ashB: 5, beechA: 6, beechB: 7, poplarA: 8, poplarB: 9, appleA: 10, appleB: 11, shrubA: 12, shrubB: 13 };
export const CLS = { HERO: 0, TREE: 1, FOREST: 2, SHRUB: 3 };
const OAKS = [1, 2, 3], ASHES = [4, 5], BEECHES = [6, 7];
const TAU = Math.PI * 2;

// ---- integer-hash value noise (same flavour as the ground map) ----------------------------------
function lb32(x) { x ^= x >>> 16; x = Math.imul(x, 0x7feb352d); x ^= x >>> 15; x = Math.imul(x, 0x846ca68b); x ^= x >>> 16; return x >>> 0; }
function h2(ix, iy, salt) { return lb32((Math.imul(ix, 0x27d4eb2d) ^ lb32((iy + Math.imul(salt, 0x9e3779b1)) | 0)) | 0); }
const f24 = (h) => (h >>> 8) / 16777216;
function vn(x, y, salt) {
  const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = f24(h2(xi, yi, salt)), b = f24(h2(xi + 1, yi, salt)), c = f24(h2(xi, yi + 1, salt)), d = f24(h2(xi + 1, yi + 1, salt));
  const ab = a + (b - a) * u, cd = c + (d - c) * u;
  return ab + (cd - ab) * v;
}

/** polyline helper over the (smoothed) road segments of road `id` */
function roadPath(id) {
  const m = ROAD_META[id];
  const segs = ROAD_SEG.slice(m.first, m.last);
  return {
    length: m.length, hw: m.hw,
    at(s) {
      s = Math.max(0, Math.min(m.length - 1e-3, s));
      let lo = 0, hi = segs.length - 1;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (segs[mid][4] <= s) lo = mid; else hi = mid - 1; }
      const S = segs[lo], t = (s - S[4]) / S[5];
      const tx = (S[2] - S[0]) / S[5], tz = (S[3] - S[1]) / S[5];
      return { x: S[0] + (S[2] - S[0]) * t, z: S[1] + (S[3] - S[1]) * t, tx, tz };
    },
  };
}

/**
 * @param {object} o { density (0..1.5), blockers: [{x,z,hx,hz,ax,az}] (building footprints), hero: {x,z} , farmHouses: [{x,z,yaw,hx,hz}] }
 * @returns {Array}
 */
export function planTrees(o) {
  const rng = makeRng(0x7ee5 + 1);
  const out = [];
  const G = {};
  const dens = Math.max(0.15, o.density ?? 1);
  const blockers = o.blockers || [];
  const add = (x, z, v, s, cls, cast, yaw) => out.push({ x, z, v, s, yaw: yaw ?? rng() * TAU, cls, cast: !!cast, tint: rng() });
  const blocked = (x, z, m) => {
    for (const b of blockers) {
      const dx = x - b.x, dz = z - b.z;
      const u = dx * b.ax[0] + dz * b.ax[1], w = dx * b.az[0] + dz * b.az[1];
      if (Math.abs(u) < b.hx + m && Math.abs(w) < b.hz + m) return true;
    }
    return false;
  };
  // ground checks: not on a road/verge, not in the pond
  const free = (x, z, m = 1.5, clearMax = 0.12) => {
    evalGround(x, z, G);
    return G.clear < clearMax && G.water < 0.02 && !blocked(x, z, m);
  };
  const hero = o.hero;

  // ---- 1. the hero oak ------------------------------------------------------------------------------
  out.push({ x: hero.x, z: hero.z, v: VI.oakHero, s: hero.height / 15.5, yaw: 0.7, cls: CLS.HERO, cast: true, tint: 0.42 });

  // ---- 2. Lombardy poplar rows along the main road (both sides, gated runs) -----------------------------
  {
    const P = roadPath(1);
    for (const side of [1, -1]) {
      let s = 6 + rng() * 6;
      while (s < P.length - 6) {
        const gate = 0.5 + 0.30 * Math.sin(s * 0.0161 + side * 2.3) + 0.22 * Math.sin(s * 0.0057 + side * 5.1 + 1.3) + 0.1 * Math.sin(s * 0.047 + side);
        const q = P.at(s);
        const step = 7.2 + rng() * 2.6;
        if (gate > 0.5) {
          const off = P.hw + 6.2 + rng() * 2.0;
          const x = q.x - q.tz * side * off + (rng() - 0.5) * 0.8, z = q.z + q.tx * side * off + (rng() - 0.5) * 0.8;
          if (free(x, z, 3.5) && G.village < 0.35) add(x, z, rng() < 0.5 ? VI.poplarA : VI.poplarB, 0.85 + rng() * 0.3, CLS.TREE, true);
        }
        s += step;
      }
    }
  }

  // ---- 3. hedgerows (+ windbreak poplars, hedgerow trees) ---------------------------------------------------
  {
    const R = 1250 * Math.sqrt(Math.min(1.4, dens)), cell = 9;
    const nR = Math.ceil(R / cell);
    for (let j = -nR; j <= nR; j++) for (let i = -nR; i <= nR; i++) {
      const cx = i * cell + cell * 0.5, cz = j * cell + cell * 0.5;
      if (cx * cx + cz * cz > R * R) continue;
      evalGround(cx, cz, G);
      if (G.edge > 14 || G.forest > 0.5 || G.village > 0.9) continue;
      for (let sj = 0; sj < 3; sj++) for (let si = 0; si < 3; si++) {
        const x = cx - cell * 0.5 + (si + 0.15 + 0.7 * rng()) * (cell / 3), z = cz - cell * 0.5 + (sj + 0.15 + 0.7 * rng()) * (cell / 3);
        evalGround(x, z, G);
        if (G.hedge < 0.4 + 0.3 * rng() || G.clear > 0.1 || G.water > 0.02) continue;
        if (blocked(x, z, 2)) continue;
        const d0 = Math.hypot(x, z);
        const wb = vn(x * 0.0042, z * 0.0042, 91) > 0.80;               // patchy windbreaks of poplars
        if (wb && rng() < 0.55 && d0 > 190) { add(x, z, rng() < 0.5 ? VI.poplarA : VI.poplarB, 0.8 + rng() * 0.35, CLS.TREE, true); continue; }
        // hedgerow tree: more of them toward the low evening sun (they stand against the glowing sky)
        const az = ((Math.atan2(x, -z) * 180 / Math.PI) + 360) % 360;
        const sunB = Math.abs(((az - 255 + 540) % 360) - 180) < 48 && d0 > 150 && d0 < 800 ? 0.075 : 0;
        if (d0 > 140 && rng() < 0.030 + sunB) {
          const r = rng();
          add(x, z, r < 0.55 ? OAKS[(rng() * 3) | 0] : r < 0.85 ? ASHES[(rng() * 2) | 0] : BEECHES[(rng() * 2) | 0], 0.85 + rng() * 0.4, CLS.TREE, true);
          continue;
        }
        if (rng() < 0.82) add(x, z, rng() < 0.5 ? VI.shrubA : VI.shrubB, 0.95 + rng() * 0.75, CLS.SHRUB, false);
      }
    }
  }

  // ---- 4. groves around the village and out in the countryside ---------------------------------------------
  {
    const grove = (cx, cz, r, kind) => {
      const n = Math.max(5, Math.round((Math.PI * r * r) / (62 + rng() * 25) * dens));
      const ga = rng() * TAU;
      for (let k = 0; k < n; k++) {
        const rad = r * Math.sqrt((k + 0.5) / n) * (0.82 + 0.3 * rng()), a = ga + k * 2.399963 + rng() * 0.6;
        const x = cx + Math.cos(a) * rad, z = cz + Math.sin(a) * rad;
        if (!free(x, z, 4.5) || G.forest > 0.4) continue;
        const dominant = rng() < 0.72 ? kind : (rng() * 3) | 0;
        const list = dominant === 0 ? OAKS : dominant === 1 ? ASHES : BEECHES;
        const big = 1.15 - 0.3 * (rad / r);
        add(x, z, list[(rng() * list.length) | 0], (0.78 + rng() * 0.35) * big, CLS.TREE, true);
      }
    };
    const C = VILLAGE.center;
    for (let i = 0; i < 13; i++) {
      const a = ((i + rng() * 0.8) / 13) * TAU, d = 150 + rng() * 240;
      const x = C.x + Math.cos(a) * d, z = C.z + Math.sin(a) * d;
      evalGround(x, z, G);
      if (G.forest > 0.4 || G.water > 0.05) continue;
      grove(x, z, 14 + rng() * 24, (rng() * 3) | 0);
    }
    for (let i = 0; i < 14; i++) {
      const a = rng() * TAU, d = 300 + Math.pow(rng(), 1.4) * 1600;
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      evalGround(x, z, G);
      if (G.forest > 0.4 || G.water > 0.05 || G.village > 0.5) continue;
      grove(x, z, 16 + rng() * 26, (rng() * 3) | 0);
    }
  }

  // ---- 5. the apple orchard (VILLAGE.orchard) -------------------------------------------------------------------
  {
    const O = VILLAGE.orchard, rot = 0.3, cr = Math.cos(rot), sr = Math.sin(rot), sx = 6.4, sz = 7.0;
    const nI = Math.ceil(O.r / Math.min(sx, sz)) + 1;
    for (let j = -nI; j <= nI; j++) for (let i = -nI; i <= nI; i++) {
      const lx = i * sx + (j & 1 ? sx * 0.5 : 0) + (rng() - 0.5) * 0.9, lz = j * sz + (rng() - 0.5) * 0.9;
      if (Math.hypot(lx, lz) > O.r - 2.5) continue;
      if (rng() < 0.05) continue;
      const x = O.x + lx * cr - lz * sr, z = O.z + lx * sr + lz * cr;
      if (!free(x, z, 1.5)) continue;
      add(x, z, rng() < 0.5 ? VI.appleA : VI.appleB, 0.85 + rng() * 0.35, CLS.TREE, true);
    }
  }

  // ---- 6. shrubs: pond rim, along the track, farm yards ---------------------------------------------------------------
  {
    const P = VILLAGE.pond;
    for (let k = 0; k < 26; k++) {
      const a = (k + rng() * 0.8) / 26 * TAU, r = P.r + 0.5 + rng() * 4.5;
      const x = P.x + Math.cos(a) * r, z = P.z + Math.sin(a) * r;
      if (!free(x, z, 1.0)) continue;
      add(x, z, rng() < 0.5 ? VI.shrubA : VI.shrubB, 0.55 + rng() * 0.55, CLS.SHRUB, false);
    }
    for (let k = 0; k < 3; k++) {            // pond-side trees (ash standing in for willows)
      const a = 0.4 + k * 2.1 + rng() * 0.5, r = P.r + 4 + rng() * 5;
      const x = P.x + Math.cos(a) * r, z = P.z + Math.sin(a) * r;
      if (free(x, z, 3)) add(x, z, rng() < 0.5 ? VI.ashA : VI.ashB, 0.7 + rng() * 0.25, CLS.TREE, true);
    }
    // along the track (road 0), beyond the subject's immediate surroundings
    const T = roadPath(0);
    let s = 80;
    while (s < T.length - 20) {
      const q = T.at(s), side = rng() < 0.5 ? 1 : -1;
      const gate = vn(s * 0.02, 3.3, 77);
      if (gate > 0.42) {
        const n = 1 + ((rng() * 3) | 0);
        for (let k = 0; k < n; k++) {
          const off = T.hw + 1.6 + rng() * 3.2;
          const x = q.x - q.tz * side * off + q.tx * (rng() - 0.5) * 5, z = q.z + q.tx * side * off + q.tz * (rng() - 0.5) * 5;
          if (free(x, z, 1.0)) add(x, z, rng() < 0.5 ? VI.shrubA : VI.shrubB, 0.6 + rng() * 0.7, CLS.SHRUB, false);
        }
      }
      s += 10 + rng() * 26;
    }
    // farm yards: shrubs by the houses, an apple/ash tree in the back garden
    for (const h of o.farmHouses || []) {
      const ns = 2 + ((rng() * 3) | 0);
      for (let k = 0; k < ns; k++) {
        const a = rng() * TAU, r = Math.max(h.hx, h.hz) + 2.5 + rng() * 5;
        const x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r;
        if (free(x, z, 1.2)) add(x, z, rng() < 0.5 ? VI.shrubA : VI.shrubB, 0.55 + rng() * 0.6, CLS.SHRUB, false);
      }
      if (rng() < 0.45) {
        const a = rng() * TAU, r = Math.max(h.hx, h.hz) + 9 + rng() * 6;
        const x = h.x + Math.cos(a) * r, z = h.z + Math.sin(a) * r;
        if (free(x, z, 4.5)) { const rr = rng(); add(x, z, rr < 0.4 ? VI.appleA : rr < 0.7 ? VI.ashA : VI.oakC, 0.8 + rng() * 0.3, CLS.TREE, true); }
      }
    }
  }

  // ---- 7. forests (whole ground-map "forest" fields), far impostor trees --------------------------------------------------
  {
    const R = 4000, coarse = 48, nC = Math.ceil(R / coarse);
    const sp = 10.5 / Math.sqrt(dens);
    for (let j = -nC; j <= nC; j++) for (let i = -nC; i <= nC; i++) {
      const cx = i * coarse + coarse * 0.5, cz = j * coarse + coarse * 0.5;
      if (cx * cx + cz * cz > R * R) continue;
      evalGround(cx, cz, G);
      // quick reject: a forest cell must be forest at the centre or within reach of a forest field (fields are ~235 m wide)
      if (G.forest < 0.5 && G.edge > 34) continue;
      const fh = G.hash;
      const nS = Math.ceil(coarse / sp);
      for (let sj = 0; sj < nS; sj++) for (let si = 0; si < nS; si++) {
        const x = cx - coarse * 0.5 + (si + 0.1 + 0.8 * rng()) * (coarse / nS), z = cz - coarse * 0.5 + (sj + 0.1 + 0.8 * rng()) * (coarse / nS);
        evalGround(x, z, G);
        if (G.forest < 0.5 || G.clear > 0.08 || G.water > 0.02) continue;
        const pick = rng();
        const kind = pick < 0.65 ? ((fh * 3) | 0) % 3 : (rng() * 3) | 0;
        const list = kind === 0 ? OAKS : kind === 1 ? ASHES : BEECHES;
        add(x, z, list[(rng() * list.length) | 0], 0.85 + rng() * 0.6, CLS.FOREST, false);
      }
    }
  }
  return out;
}
