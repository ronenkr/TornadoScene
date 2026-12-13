// Village layout planner: places houses along the main street and lanes, farmsteads on the outskirts and the
// landmarks (church, windmill, barn) with collision tests against roads, ponds, orchard and each other.
// Output is a list of build orders executed by village.js (deterministic: only seeded RNG is used).
import { VILLAGE } from './layout.js';
import { ROAD_META, ROAD_SEG, roadHit } from './ground.js';
import { terrainHeight } from './terrain_height.js';
import { M } from './village_geo.js';
import { PAL, pick, rr, mixc } from './village_build.js';
import { mulberry32 } from '../core/math.js';

const hypot = Math.hypot;
const C = VILLAGE.center;

// ---- polyline helpers ---------------------------------------------------------------------------------------
function makePath(pts) {
  const seg = [];
  let L = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1], l = hypot(b[0] - a[0], b[1] - a[1]);
    seg.push({ a, b, l, s0: L, tx: (b[0] - a[0]) / l, tz: (b[1] - a[1]) / l });
    L += l;
  }
  const at = (s) => {
    s = Math.max(0, Math.min(L, s));
    let k = 0;
    while (k < seg.length - 1 && s > seg[k].s0 + seg[k].l) k++;
    const g = seg[k], u = (s - g.s0);
    return { x: g.a[0] + g.tx * u, z: g.a[1] + g.tz * u, tx: g.tx, tz: g.tz };
  };
  return { seg, L, at };
}
const PATHS = {};
// the ground map smooths the road polylines (Catmull-Rom): frontage must follow the smoothed centre lines
ROAD_META.forEach((m) => {
  const pts = [];
  for (let k = m.first; k < m.last; k++) pts.push([ROAD_SEG[k][0], ROAD_SEG[k][1]]);
  pts.push([ROAD_SEG[m.last - 1][2], ROAD_SEG[m.last - 1][3]]);
  PATHS[m.name] = { ...makePath(pts), width: m.hw * 2 };
});
const _rh = {};
function roadDist(x, z) {
  roadHit(x, z, _rh);
  return { d: _rh.sd, name: _rh.id >= 0 ? ROAD_META[_rh.id].name : '' };
}

// ---- oriented boxes -------------------------------------------------------------------------------------------
export function obb(x, z, hx, hz, yaw, pad = 0) {
  const c = Math.cos(yaw), s = Math.sin(yaw);
  return { x, z, hx: hx + pad, hz: hz + pad, ax: [c, -s], az: [s, c] };
}
function obbOverlap(a, b) {
  const axes = [a.ax, a.az, b.ax, b.az];
  const dx = b.x - a.x, dz = b.z - a.z;
  for (const ax of axes) {
    const ra = a.hx * Math.abs(ax[0] * a.ax[0] + ax[1] * a.ax[1]) + a.hz * Math.abs(ax[0] * a.az[0] + ax[1] * a.az[1]);
    const rb = b.hx * Math.abs(ax[0] * b.ax[0] + ax[1] * b.ax[1]) + b.hz * Math.abs(ax[0] * b.az[0] + ax[1] * b.az[1]);
    if (Math.abs(dx * ax[0] + dz * ax[1]) > ra + rb) return false;
  }
  return true;
}
function obbPoints(o, step = 2.5) {
  const pts = [];
  const nx = Math.max(1, Math.ceil((2 * o.hx) / step)), nz = Math.max(1, Math.ceil((2 * o.hz) / step));
  for (let i = 0; i <= nx; i++) for (const sz of [-1, 1]) { const u = -o.hx + (2 * o.hx * i) / nx; pts.push([o.x + o.ax[0] * u + o.az[0] * o.hz * sz, o.z + o.ax[1] * u + o.az[1] * o.hz * sz]); }
  for (let j = 1; j < nz; j++) for (const sx of [-1, 1]) { const v = -o.hz + (2 * o.hz * j) / nz; pts.push([o.x + o.ax[0] * o.hx * sx + o.az[0] * v, o.z + o.ax[1] * o.hx * sx + o.az[1] * v]); }
  pts.push([o.x, o.z]);
  return pts;
}
function slope(o) {
  let mn = 1e9, mx = -1e9;
  for (const p of obbPoints(o, 4)) { const h = terrainHeight(p[0], p[1]); if (h < mn) mn = h; if (h > mx) mx = h; }
  return mx - mn;
}

// ---- house catalogue -------------------------------------------------------------------------------------------
export function houseSpec(type, r) {
  const sp = { type, rng: r, seed: 1 + Math.floor(r() * 9000) };
  const plaster = pick(r, PAL.plaster);
  const trimLight = r() < 0.7;
  sp.stone = pick(r, PAL.stone);
  sp.trim = trimLight ? PAL.trim[r() < 0.6 ? 0 : 1] : PAL.trim[2];
  sp.doorColor = pick(r, PAL.paint);
  sp.shutterColor = pick(r, PAL.paint);
  sp.shutters = r() < 0.5;
  sp.curtain = [1, 0.65 + r() * 0.25, 0.35 + r() * 0.3];
  sp.chimneyColor = pick(r, PAL.brick);
  const tileRoof = (pitch, moss = 0.35) => ({ kind: r() < 0.22 ? 'hip' : 'gable', m: M.TILE, c: pick(r, PAL.tile), pitch, ov: 0.42, thick: 0.13, moss });
  const slateRoof = (pitch) => ({ kind: r() < 0.3 ? 'hip' : 'gable', m: M.SLATE, c: pick(r, PAL.slate), pitch, ov: 0.4, thick: 0.12, moss: 0.4 });
  const thatchRoof = (pitch) => ({ kind: 'gable', m: M.THATCH, c: pick(r, PAL.thatch), pitch, ov: 0.5, ovx: 0.35, thick: 0.4, moss: 0.65 });
  const brickWall = () => ({ m: M.BRICK, c: pick(r, PAL.brick) });
  const plasterWall = () => ({ m: M.PLASTER, c: plaster });
  const stoneWall = () => ({ m: M.STONE, c: pick(r, PAL.stone) });
  switch (type) {
    case 'cottage':
      sp.L = rr(r, 7.0, 9.6); sp.W = rr(r, 5.0, 6.0); sp.floors = 1; sp.hf = rr(r, 2.5, 2.8);
      sp.roof = r() < 0.5 ? thatchRoof(rr(r, 46, 53)) : tileRoof(rr(r, 38, 46));
      sp.wall = r() < 0.55 ? plasterWall() : (r() < 0.5 ? stoneWall() : brickWall());
      sp.win = { w: 0.85, h: 1.15, sill: 0.9 }; sp.bay = 2.4; sp.chimneys = 1; sp.porch = r() < 0.3; sp.dormers = sp.roof.m === M.TILE && r() < 0.25 ? 1 : 0;
      break;
    case 'house':
      sp.L = rr(r, 9.0, 12.0); sp.W = rr(r, 6.0, 7.2); sp.floors = 2; sp.hf = rr(r, 2.65, 2.9);
      sp.roof = r() < 0.65 ? tileRoof(rr(r, 34, 42)) : slateRoof(rr(r, 34, 42));
      sp.wall = r() < 0.5 ? brickWall() : plasterWall();
      sp.win = { w: 1.0, h: 1.4, sill: 0.85 }; sp.bay = 2.7; sp.chimneys = r() < 0.6 ? 2 : 1; sp.porch = r() < 0.35; sp.dormers = 0; sp.vane = r() < 0.12;
      break;
    case 'timber':
      sp.L = rr(r, 9.0, 13.0); sp.W = rr(r, 6.5, 8.0); sp.floors = 2; sp.hf = rr(r, 2.6, 2.8);
      sp.roof = tileRoof(rr(r, 40, 48), 0.5);
      sp.wall = { m: M.PLASTER, c: mixc(plaster, [0.7, 0.66, 0.55], 0.5), p1: 1, p2: sp.hf };
      sp.timber = true; sp.win = { w: 0.95, h: 1.25, sill: 0.8 }; sp.bay = 2.5; sp.chimneys = 1; sp.porch = false; sp.dormers = 0; sp.shutters = false; sp.trim = PAL.trim[2];
      break;
    case 'farmhouse':
      sp.L = rr(r, 12.0, 15.0); sp.W = rr(r, 7.5, 9.0); sp.floors = 2; sp.hf = rr(r, 2.7, 3.0);
      sp.roof = r() < 0.5 ? slateRoof(rr(r, 36, 44)) : tileRoof(rr(r, 35, 42));
      sp.wall = r() < 0.55 ? brickWall() : (r() < 0.5 ? stoneWall() : plasterWall());
      sp.win = { w: 1.05, h: 1.45, sill: 0.85 }; sp.bay = 2.9; sp.chimneys = 2; sp.porch = r() < 0.6; sp.dormers = r() < 0.5 ? 2 : 0; sp.vane = r() < 0.3;
      break;
    case 'inn':
      sp.L = rr(r, 15.0, 17.5); sp.W = rr(r, 8.0, 9.2); sp.floors = 2; sp.hf = 3.0;
      sp.roof = tileRoof(rr(r, 36, 42)); sp.roof.kind = 'gable';
      sp.wall = plasterWall(); sp.win = { w: 1.1, h: 1.5, sill: 0.8 }; sp.bay = 2.9; sp.chimneys = 2; sp.porch = true; sp.dormers = 2; sp.sign = 2; sp.shutters = true; sp.vane = true;
      sp.doorColor = PAL.paint[2];
      break;
    case 'longhouse':
      sp.L = rr(r, 15.0, 20.0); sp.W = rr(r, 5.5, 6.5); sp.floors = 1; sp.hf = rr(r, 2.5, 2.8);
      sp.roof = r() < 0.55 ? thatchRoof(rr(r, 44, 50)) : tileRoof(rr(r, 36, 42));
      sp.wall = r() < 0.5 ? plasterWall() : stoneWall();
      sp.win = { w: 0.85, h: 1.15, sill: 0.9 }; sp.bay = 2.6; sp.chimneys = 2; sp.porch = false; sp.dormers = 0;
      break;
    default: throw new Error('house type ' + type);
  }
  if (sp.wall.m === M.BRICK) { sp.trim = trimLight ? PAL.trim[1] : PAL.trim[0]; }
  return sp;
}

function shedSpec(r, big = false) {
  const walls = [{ m: M.PLANK, c: pick(r, [[0.16, 0.13, 0.10], [0.22, 0.06, 0.04], [0.10, 0.085, 0.07], [0.22, 0.17, 0.12]]) }, { m: M.STONE, c: pick(r, PAL.stone) }, { m: M.PLASTER, c: pick(r, PAL.plaster) }];
  const roofs = [{ kind: 'mono', m: M.CORRUG, c: pick(r, PAL.tin), pitch: 14 }, { kind: 'gable', m: M.TILE, c: pick(r, PAL.tile), pitch: 32, moss: 0.5 }, { kind: 'gable', m: M.CORRUG, c: pick(r, PAL.tin), pitch: 24 }, { kind: 'mono', m: M.TILE, c: pick(r, PAL.tile), pitch: 20, moss: 0.5 }];
  return {
    type: 'shed', rng: r, seed: 1 + Math.floor(r() * 9000),
    L: big ? rr(r, 9, 13) : rr(r, 3.6, 6.4), W: big ? rr(r, 5.5, 7) : rr(r, 3.0, 4.4), h: big ? rr(r, 3.0, 3.5) : rr(r, 2.3, 2.9),
    wall: pick(r, walls), roof: pick(r, roofs), stone: pick(r, PAL.stone), trim: PAL.trim[2], doorColor: pick(r, PAL.paint),
  };
}

// ---- the planner ------------------------------------------------------------------------------------------------
export function planVillage(ctx) {
  const rngPlan = mulberry32(20240611);
  const items = [];
  const placed = [];          // obbs of everything solid
  const zones = [];           // circles/rects that are off-limits
  const L = VILLAGE;

  // exclusion zones for the hero elements (church frame: +x along the nave, +z = street side; see village_landmarks.js)
  const ch = L.church;
  const cc = Math.cos(ch.rotation), cs = Math.sin(ch.rotation);
  const CL = (lx, lz) => [ch.x + lx * cc + lz * cs, ch.z - lx * cs + lz * cc];
  const churchYard = obb(...CL(0, 1), 21.5, 14.5, ch.rotation, 0);
  placed.push({ ...obb(...CL(-0.4, 0.8), 17.0, 8.4, ch.rotation, 3), tag: 'church' });
  const wm = L.windmill, bn = L.barn;
  const BARN_YAW = -0.85;
  const circles = [
    { x: wm.x, z: wm.z, r: 14, tag: 'windmill' },
    { x: L.pond.x, z: L.pond.z, r: L.pond.r + 6, tag: 'pond' },
    { x: L.orchard.x, z: L.orchard.z, r: L.orchard.r + 3, tag: 'orchard' },
  ];
  const barnBox = obb(bn.x, bn.z, 14.5, 7.5, BARN_YAW, 2);
  placed.push({ ...barnBox, tag: 'barn' });
  const barnLoc = (lx, lz) => [bn.x + lx * Math.cos(BARN_YAW) + lz * Math.sin(BARN_YAW), bn.z - lx * Math.sin(BARN_YAW) + lz * Math.cos(BARN_YAW)];
  // silo footprint
  { const [sx, sz] = barnLoc(-13.9, 3.6); circles.push({ x: sx, z: sz, r: 5, tag: 'silo' }); }

  const okBox = (o, front = null, opts = {}) => {
    // not inside zones
    for (const c of circles) { if (hypot(o.x - c.x, o.z - c.z) < c.r + Math.max(o.hx, o.hz) * 0.9) return false; }
    for (const p of placed) if (obbOverlap(o, p)) return false;
    // churchyard (rect in church frame)
    if (obbOverlap(o, churchYard)) return false;
    // roads: every perimeter point must clear every road (except the front road may be closer)
    const clear = opts.roadClear !== undefined ? opts.roadClear : 2.2;
    for (const p of obbPoints(o, 2.5)) {
      const rd = roadDist(p[0], p[1]);
      if (rd.d < clear) return false;
    }
    if (slope(o) > (opts.slope || 1.35)) return false;
    return true;
  };

  const add = (kind, x, z, yaw, spec, hx, hz, extra = {}) => {
    const box = obb(x, z, hx, hz, yaw, 0);
    placed.push(box);
    items.push({ kind, x, z, yaw, spec, ...extra });
    return box;
  };

  // ---------------- landmarks ----------------
  items.push({ kind: 'church', x: ch.x, z: ch.z, yaw: ch.rotation, rng: mulberry32(7001) });
  items.push({ kind: 'windmill', x: wm.x, z: wm.z, rng: mulberry32(7002) });
  items.push({ kind: 'barn', x: bn.x, z: bn.z, yaw: BARN_YAW, rng: mulberry32(7003) });

  // churchyard wall + gravestones: a rectangle around the church (church frame), gap on the street side at the porch
  {
    const P = CL;
    const x0 = -21, x1 = 21, z0 = -13, z1 = 15;
    items.push({ kind: 'lowwall', pts: [P(x0, z1), P(-9, z1)], h: 0.95, t: 0.5 });
    items.push({ kind: 'lowwall', pts: [P(-5.4, z1), P(x1, z1), P(x1, z0), P(x0, z0), P(x0, z1)], h: 0.95, t: 0.5 });
    const gp = (lx, lz) => { const q = CL(lx, lz); return { x: q[0], z: q[1] }; };
    items.push({ kind: 'graves', ...gp(4, 11.3), yaw: ch.rotation, nx: 6, nz: 2, sx: 2.5, sz: 2.2, rng: mulberry32(7010) });
    items.push({ kind: 'graves', ...gp(12, -7.5), yaw: ch.rotation, nx: 5, nz: 2, sx: 2.4, sz: 2.2, rng: mulberry32(7011) });
    items.push({ kind: 'graves', ...gp(-9, -9), yaw: ch.rotation, nx: 4, nz: 2, sx: 2.4, sz: 2.2, rng: mulberry32(7012) });
  }

  // ---------------- frontage along a road ----------------
  const frontage = (name, sFrom, sTo, sides, typeWeights, opt = {}) => {
    const P = PATHS[name];
    const half = P.width * 0.5;
    for (const side of sides) {
      let s = sFrom + rr(rngPlan, 0, 5);
      let fails = 0;
      while (s < sTo) {
        const rt = mulberry32(100000 + Math.floor(s * 7) + (side > 0 ? 1 : 2) * 977 + name.length * 31);
        const w = typeWeights;
        let u = rt() * w.reduce((a, b) => a + b[1], 0), type = w[0][0];
        for (const [t, wt] of w) { if (u < wt) { type = t; break; } u -= wt; }
        const sp = houseSpec(type, rt);
        const pt = P.at(s + sp.L * 0.5);
        const nx = -pt.tz * side, nz = pt.tx * side;           // points away from the road
        const gableOn = rt() < (opt.gable !== undefined ? opt.gable : 0.12);
        const depthAlong = gableOn ? sp.W : sp.L, depthAcross = gableOn ? sp.L : sp.W;
        const set = rr(rt, 1.0, 5.0) + (opt.setback || 0);
        const off = half + 3.0 + depthAcross * 0.5 + set;
        const cx = pt.x + nx * off, cz = pt.z + nz * off;
        // front faces the road: front direction = -(nx,nz) ; yaw such that (sin yaw, cos yaw) = front
        let yaw = Math.atan2(-nx, -nz);
        if (gableOn) yaw += Math.PI / 2 * (rt() < 0.5 ? 1 : -1) * 1;
        yaw += (rt() - 0.5) * 0.07;
        const box = obb(cx, cz, sp.L / 2, sp.W / 2, yaw, 1.4);
        if (okBox(box)) {
          placed.push(obb(cx, cz, sp.L / 2, sp.W / 2, yaw, 0));
          items.push({ kind: 'house', x: cx, z: cz, yaw, spec: sp, front: [-nx, -nz], side });
          // backyard shed
          if (rt() < (opt.shed !== undefined ? opt.shed : 0.55)) {
            const sh = shedSpec(rt);
            const bx = cx + nx * (depthAcross * 0.5 + sh.W * 0.5 + rr(rt, 4, 9)) + pt.tx * rr(rt, -2, 2), bz = cz + nz * (depthAcross * 0.5 + sh.W * 0.5 + rr(rt, 4, 9)) + pt.tz * rr(rt, -2, 2);
            const sy = Math.atan2(-nx, -nz) + (rt() - 0.5) * 0.15;
            const sb = obb(bx, bz, sh.L / 2, sh.W / 2, sy, 1.0);
            if (okBox(sb, null, { roadClear: 3 })) { placed.push(obb(bx, bz, sh.L / 2, sh.W / 2, sy, 0)); items.push({ kind: 'shed', x: bx, z: bz, yaw: sy, spec: sh }); }
          }
          if (rt() < 0.28) {
            const gx = cx + nx * (depthAcross * 0.5 + 9) + pt.tx * rr(rt, -3, 3), gz = cz + nz * (depthAcross * 0.5 + 9) + pt.tz * rr(rt, -3, 3);
            const gb = obb(gx, gz, 3, 3, 0, 0.5);
            if (okBox(gb, null, { roadClear: 3 })) { placed.push(gb); items.push({ kind: 'laundry', a: [gx - 2.5 * pt.tx, gz - 2.5 * pt.tz], b: [gx + 2.5 * pt.tx, gz + 2.5 * pt.tz], rng: mulberry32(Math.floor(gx * 13 + gz * 7)), seed: 3 }); }
          }
          s += depthAlong + rr(rt, 1.5, 6);
          fails = 0;
        } else {
          s += 5; fails++;
        }
      }
    }
  };

  // main street: the polyline spans far beyond the village; pick the arc-length window near the centre
  const mainP = PATHS.main;
  const sOf = (x) => { // arc length at the closest point to a given x on the main road (coarse)
    let best = 0, bd = 1e9;
    for (let s = 0; s <= mainP.L; s += 4) { const p = mainP.at(s); const d = hypot(p.x - x, p.z - (-470 - (x + 330) * 0.24)); if (d < bd) { bd = d; best = s; } }
    return best;
  };
  const sMid = (() => { let best = 0, bd = 1e9; for (let s = 0; s <= mainP.L; s += 2) { const p = mainP.at(s); const d = hypot(p.x - C.x, p.z - C.z); if (d < bd) { bd = d; best = s; } } return best; })();
  const mainW = [['house', 4], ['timber', 2.2], ['cottage', 3], ['longhouse', 0.8], ['farmhouse', 1.0]];
  frontage('main', sMid - 190, sMid + 160, [1, -1], mainW, { gable: 0.14 });

  // the inn: replace a good frontage slot near the centre on the south side
  {
    const P = PATHS.main, half = P.width * 0.5;
    const rt = mulberry32(777);
    let done = false;
    for (let s = sMid - 30; s < sMid + 70 && !done; s += 4) for (const side of [1, -1]) {
      if (done) break;
      const sp = houseSpec('inn', rt);
      const pt = P.at(s + sp.L * 0.5);
      const nx = -pt.tz * side, nz = pt.tx * side;
      const off = half + 3.0 + sp.W * 0.5 + 2.2;
      const cx = pt.x + nx * off, cz = pt.z + nz * off;
      const yaw = Math.atan2(-nx, -nz);
      const box = obb(cx, cz, sp.L / 2, sp.W / 2, yaw, 1.4);
      // remove overlapping houses already placed there (the inn wins)
      const hit = items.filter((it) => it.kind === 'house' && obbOverlap(box, obb(it.x, it.z, it.spec.L / 2, it.spec.W / 2, it.yaw, 1)));
      if (hit.length <= 2 && !circles.some((c) => hypot(cx - c.x, cz - c.z) < c.r + 10) && !obbOverlap(box, churchYard) && slope(box) < 1.4) {
        for (const h of hit) {
          const k = items.indexOf(h); items.splice(k, 1);
          for (let q = placed.length - 1; q >= 0; q--) if (Math.abs(placed[q].x - h.x) < 1e-6 && Math.abs(placed[q].z - h.z) < 1e-6) placed.splice(q, 1);
        }
        placed.push(obb(cx, cz, sp.L / 2, sp.W / 2, yaw, 0));
        items.push({ kind: 'house', x: cx, z: cz, yaw, spec: sp, front: [-nx, -nz], side });
        done = true;
      }
    }
  }
  // lanes
  const laneS = PATHS.lane_s, laneE = PATHS.lane_e;
  frontage('lane_s', 12, 175, [1, -1], [['cottage', 4], ['house', 2.2], ['longhouse', 1.2], ['farmhouse', 1.2], ['timber', 1]], { gable: 0.22, setback: 0.5, shed: 0.6 });
  frontage('lane_e', 10, 110, [1, -1], [['cottage', 3], ['house', 1.8], ['farmhouse', 1.5], ['longhouse', 1]], { gable: 0.2, setback: 1.0, shed: 0.6 });

  // ---------------- barn farm: farmhouse + sheds around the barn yard ----------------
  {
    const rt = mulberry32(4242);
    const sp = houseSpec('farmhouse', rt);
    // farmhouse east of the barn yard, facing the yard (barn local +x is the yard)
    const [fx, fz] = barnLoc(27, -11);
    const fyaw = BARN_YAW - Math.PI / 2 * 0 + Math.PI / 2 * 0; // local +z of the house faces world direction (sin, cos)
    // face toward the barn door axis: front faces -x of barn frame turned toward +z: choose yaw so that front looks at the yard centre
    const yc = barnLoc(20, 0);
    const yaw = Math.atan2(yc[0] - fx, yc[1] - fz);
    const box = obb(fx, fz, sp.L / 2, sp.W / 2, yaw, 1.0);
    if (!placed.some((p) => obbOverlap(box, p) && p.tag !== 'dummy')) { placed.push(obb(fx, fz, sp.L / 2, sp.W / 2, yaw, 0)); items.push({ kind: 'house', x: fx, z: fz, yaw, spec: sp, front: [Math.sin(yaw), Math.cos(yaw)], side: 0 }); }
    for (let i = 0; i < 3; i++) {
      const sh = shedSpec(rt, i === 0);
      const [sx, sz] = i === 0 ? barnLoc(20, 14) : i === 1 ? barnLoc(16, -13) : barnLoc(34, 3);
      const sy = BARN_YAW + (i === 2 ? Math.PI / 2 : 0) + (rt() - 0.5) * 0.06;
      const sb = obb(sx, sz, sh.L / 2, sh.W / 2, sy, 0.8);
      if (okBox(sb, null, { roadClear: 2.5 })) { placed.push(obb(sx, sz, sh.L / 2, sh.W / 2, sy, 0)); items.push({ kind: 'shed', x: sx, z: sz, yaw: sy, spec: sh }); }
    }
    for (const [lx, lz] of [[19, 7], [22, -6], [-2, 11]]) { const [hx, hz] = barnLoc(lx, lz); items.push({ kind: 'haystack', x: hx, z: hz, r: 2.1 + rt() * 0.6, h: 3.6 + rt() * 1.0, seed: 9 }); }
    const f1 = barnLoc(14, 9), f2 = barnLoc(14, -9), f3 = barnLoc(38, -9), f4 = barnLoc(38, 9);
    items.push({ kind: 'fence', pts: [f1, barnLoc(26, 9), barnLoc(38, 9), f4, barnLoc(38, 1.5)], seed: 4 });
    items.push({ kind: 'fence', pts: [barnLoc(38, -1.5), f3, barnLoc(30, -9), f2], seed: 5 });
  }
  // ---------------- windmill cluster: miller's cottage + stack ----------------
  {
    const rt = mulberry32(5150);
    const sp = houseSpec('cottage', rt);
    sp.roof = { kind: 'gable', m: M.THATCH, c: PAL.thatch[0], pitch: 49, ov: 0.5, ovx: 0.35, thick: 0.4, moss: 0.6 };
    const px = wm.x + 24, pz = wm.z + 6;
    const yaw = Math.atan2(wm.x - px, wm.z - pz) + 0.1;
    const box = obb(px, pz, sp.L / 2, sp.W / 2, yaw, 1);
    if (okBox(box)) { placed.push(obb(px, pz, sp.L / 2, sp.W / 2, yaw, 0)); items.push({ kind: 'house', x: px, z: pz, yaw, spec: sp, front: [Math.sin(yaw), Math.cos(yaw)], side: 0 }); }
    const sh = shedSpec(rt);
    const sx = wm.x + 14, sz = wm.z + 20;
    const sb = obb(sx, sz, sh.L / 2, sh.W / 2, 0.3, 1);
    if (okBox(sb)) { placed.push(obb(sx, sz, sh.L / 2, sh.W / 2, 0.3, 0)); items.push({ kind: 'shed', x: sx, z: sz, yaw: 0.3, spec: sh }); }
  }
  // ---------------- farmsteads on the outskirts ----------------
  const farm = (cx, cz, yaw, seed) => {
    const rt = mulberry32(seed);
    const loc = (lx, lz) => [cx + lx * Math.cos(yaw) + lz * Math.sin(yaw), cz - lx * Math.sin(yaw) + lz * Math.cos(yaw)];
    const sp = houseSpec('farmhouse', rt);
    const hb = obb(cx, cz, sp.L / 2, sp.W / 2, yaw, 1.2);
    if (!okBox(hb, null, { roadClear: 4 })) return false;
    placed.push(obb(cx, cz, sp.L / 2, sp.W / 2, yaw, 0));
    items.push({ kind: 'house', x: cx, z: cz, yaw, spec: sp, front: [Math.sin(yaw), Math.cos(yaw)], side: 0 });
    // barn across the yard (behind the house, long axis along the house)
    const bsp = shedSpec(rt, true);
    const [bx, bz] = loc(rr(rt, -4, 4), -(sp.W / 2 + bsp.W / 2 + 15));
    const bb = obb(bx, bz, bsp.L / 2, bsp.W / 2, yaw, 1.0);
    if (okBox(bb, null, { roadClear: 3 })) { placed.push(obb(bx, bz, bsp.L / 2, bsp.W / 2, yaw, 0)); items.push({ kind: 'shed', x: bx, z: bz, yaw, spec: bsp }); }
    for (const side of [-1, 1]) {
      const ssp = shedSpec(rt);
      const [sx, sz] = loc(side * (sp.L / 2 + ssp.L / 2 + rr(rt, 3, 6)), -rr(rt, 5, 12));
      const sy = yaw + (side > 0 ? Math.PI / 2 : -Math.PI / 2) * (rt() < 0.5 ? 1 : 0);
      const sb = obb(sx, sz, ssp.L / 2, ssp.W / 2, sy, 0.8);
      if (okBox(sb, null, { roadClear: 3 })) { placed.push(obb(sx, sz, ssp.L / 2, ssp.W / 2, sy, 0)); items.push({ kind: 'shed', x: sx, z: sz, yaw: sy, spec: ssp }); }
    }
    const [hx, hz] = loc(rr(rt, -9, 9), -rr(rt, 8, 14));
    items.push({ kind: 'haystack', x: hx, z: hz, r: 1.9 + rt() * 0.8, h: 3.2 + rt(), seed: 4 });
    items.push({ kind: 'fence', pts: [loc(-17, 15), loc(17, 15), loc(17, -2)], seed: seed });
    return true;
  };
  const fsites = [[-540, -420, 0.2], [-505, -350, 1.1], [-430, -330, 0.4], [-300, -330, -0.3], [-215, -405, 2.9], [-160, -530, 0.35], [-250, -580, -2.9], [-420, -560, 2.4], [-520, -500, 2.9], [-365, -590, 3.1], [-140, -460, 3.0], [-455, -300, 0.9]];
  for (let i = 0; i < fsites.length; i++) {
    const [x, z, yaw] = fsites[i];
    const rd = roadDist(x, z);
    if (!farm(x, z, yaw, 8800 + i * 31)) continue;
  }

  // ---------------- street lamps along the main street ----------------
  {
    const P = PATHS.main;
    let k = 0;
    for (let s = sMid - 150; s < sMid + 140; s += 36 + (k % 3) * 5) {
      const pt = P.at(s);
      const side = k % 2 ? 1 : -1;
      const x = pt.x + (-pt.tz) * side * 3.7, z = pt.z + pt.tx * side * 3.7;
      // the lantern arm reaches over the road: direction toward the centre line
      const ax = pt.tz * side, az = -pt.tx * side;
      const lb = obb(x, z, 0.5, 0.5, 0, 0.3);
      if (!circles.some((c) => hypot(x - c.x, z - c.z) < c.r) && !placed.some((p) => obbOverlap(lb, p))) {
        items.push({ kind: 'lamp', x, z, yaw: Math.atan2(-az, ax) });
        placed.push(obb(x, z, 0.2, 0.2, 0, 0));
      }
      k++;
    }
  }
  // village well on the green near the church (first free spot)
  {
    const cands = [[20, 24], [26, 22], [-26, 20], [30, 30], [-30, 28], [0, 32]];
    for (const [lx, lz] of cands) {
      const q = CL(lx, lz);
      const wb = obb(q[0], q[1], 2.0, 2.0, 0, 0.5);
      if (placed.some((p) => obbOverlap(wb, p)) || obbOverlap(wb, churchYard) || roadDist(q[0], q[1]).d < 2.5) continue;
      items.push({ kind: 'well', x: q[0], z: q[1], seed: 3 });
      placed.push(obb(q[0], q[1], 1.2, 1.2, 0, 0));
      break;
    }
  }
  return { items, placed, barnYaw: BARN_YAW };
}
