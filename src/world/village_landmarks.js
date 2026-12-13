// Landmarks: the church (nave, chancel, porch, tower with clock + open belfry + spire), the windmill (static tower +
// dynamic cap/sails/fantail geometry) and the barn with open doors (+ silo). Local frames as in village_build.js.
import { M, S } from './village_geo.js';
import { terrainHeight } from './terrain_height.js';
import { Wall, PAL, groundRange, roofGable, roofMono, mulc, smooth, D2R, vane } from './village_build.js';

/** four walls of an axis-aligned rectangle (outward normals), nothing emitted yet */
const wallsOf = (B, x0, z0, x1, z1) => ({
  front: new Wall(B, x0, z1, x1, z1), right: new Wall(B, x1, z1, x1, z0),
  back: new Wall(B, x1, z0, x0, z0), left: new Wall(B, x0, z0, x0, z1),
});

/** pointed-arch top: two stone spandrels fill the corners of a rect opening (spring line ySpring, apex = op.y1) */
function spandrels(B, W, op, ySpring, st, gy) {
  const sm = (op.s0 + op.s1) * 0.5;
  B.tri(W.pt(op.s0, ySpring), W.pt(op.s0, op.y1), W.pt(sm, op.y1), st, { facing: W.n, u0: op.s0, v0: ySpring - gy });
  B.tri(W.pt(op.s1, ySpring), W.pt(sm, op.y1), W.pt(op.s1, op.y1), st, { facing: W.n, u0: op.s0, v0: ySpring - gy });
}

// ------------------------------------------------------------------------------------------------------------
// CHURCH. Local frame: +x along the nave (tower at -x, chancel at +x), +z = south (the street side).
// o: {x,z,yaw,rng,seed, dynBell: Builder}
// ------------------------------------------------------------------------------------------------------------
export function church(B, o) {
  const r = o.rng, seed = o.seed || 11;
  B.setCell(o.x, o.z);
  B.frame(o.x, 0, o.z, o.yaw);
  const g = groundRange(B, -0.4, 0, 16.4, 7.5, 8, 4);
  const yF = g.max + 0.25, yB = g.min - 0.7, gy = yF - 0.25;
  const stoneC = [0.37, 0.34, 0.28], stoneL = [0.47, 0.44, 0.37];
  const st = S(M.STONE, stoneC, seed), stL = S(M.STONE, stoneL, seed + 1);
  const slate = S(M.SLATE, [0.085, 0.09, 0.11], seed + 2, 0, 0.35);
  const rev = S(M.STONE, mulc(stoneC, 0.8), seed + 4);
  const oak = S(M.WOOD, [0.12, 0.08, 0.05], seed + 5);
  const dark = S(M.DARK, [0.04, 0.035, 0.03], 0);
  const gold = S(M.GOLD, [1.0, 0.62, 0.14], seed + 7);
  const leadRidge = S(M.LEAD, [0.12, 0.125, 0.14], seed + 8);
  const aoFn = (y) => (0.6 + 0.4 * smooth(yF, yF + 1.6, y)) * (0.82 + 0.18 * smooth(yF + 7, yF + 5.5, y));
  const info = { yF };
  const tan52 = Math.tan(52 * D2R);

  // ================= nave =================
  const NH = 10, NW = 4.8, nE = yF + 6.6, nR = nE + NW * tan52;
  B.box(-NH - 0.1, yB, -NW - 0.1, NH + 0.1, yF, NW + 0.1, stL, { v0: yB - gy });
  B.pbox(-NH, yB, -NW, NH, nE, NW);
  const Wn = wallsOf(B, -NH, -NW, NH, NW);
  const winY0 = yF + 2.1, winYS = yF + 4.9, winYA = yF + 5.85;
  const lancs = [];
  const addL = (W, key, s, thr, wd = 1.05, y0 = winY0, yS = winYS, yA = winYA, dep = 0.32, type = 2) => {
    const op = { s0: s - wd / 2, s1: s + wd / 2, y0, y1: yA, dep, ySpring: yS, W, thr, type, sill: true };
    lancs.push(op); return op;
  };
  const nOps = { front: [], back: [], right: [], left: [] };
  nOps.front.push(addL(Wn.front, 'front', 7.5, 0.10), addL(Wn.front, 'front', 12.5, 0.28), addL(Wn.front, 'front', 17.5, 0.19));
  nOps.back.push(addL(Wn.back, 'back', 2.5, 0.4), addL(Wn.back, 'back', 7.5, 0.33), addL(Wn.back, 'back', 12.5, 0.5), addL(Wn.back, 'back', 17.5, 0.62));
  // a few extras with random thresholds handled above; panels:
  Wn.front.panel(yF, nE, nOps.front, st, gy, aoFn);
  Wn.back.panel(yF, nE, nOps.back, st, gy, aoFn);
  Wn.right.panel(yF, nE, [], st, gy, aoFn);
  Wn.right.gable(nE, nR, st, gy);
  // buttresses
  for (const xb of [-10, -5, 0, 5, 10]) for (const side of [1, -1]) {
    const W = side > 0 ? Wn.front : Wn.back;
    const s = side > 0 ? xb + NH : NH - xb;
    if (xb === -10 && false) continue;
    W.box(s - 0.36, s + 0.36, yB, yF + 4.95, 0, 0.78, stL, { v0: yB - gy });
    B.quad(W.pt(s - 0.36, yF + 4.95, 0.78), W.pt(s + 0.36, yF + 4.95, 0.78), W.pt(s + 0.36, yF + 5.55, 0.1), W.pt(s - 0.36, yF + 5.55, 0.1), stL, { facing: [0, 1, 0] });
    B.quad(W.pt(s - 0.36, yF + 5.55, 0.1), W.pt(s - 0.36, yF + 5.55, 0.1), W.pt(s - 0.36, yF + 4.95, 0.78), W.pt(s - 0.36, yF + 4.95, 0.1), stL, { facing: W.d });
  }
  roofGable(B, { hx: NH, hz: NW, ye: nE, tan: tan52, ov: 0.4, ovx: 0.3, thick: 0.16, st: slate, fascia: S(M.WOOD, [0.09, 0.07, 0.05], seed), ridge: { w: 0.34, h: 0.18, st: leadRidge }, proxy: true });

  // ================= chancel =================
  const CX0 = 10, CX1 = 15.5, CW = 3.3, cE = yF + 5.2, cR = cE + CW * tan52;
  B.box(CX0 - 0.1, yB, -CW - 0.1, CX1 + 0.1, yF, CW + 0.1, stL, { v0: yB - gy });
  B.pbox(CX0, yB, -CW, CX1, cE, CW);
  const Wc = wallsOf(B, CX0, -CW, CX1, CW);
  const cOps = { front: [addL(Wc.front, 'front', 2.75, 0.22, 0.95, yF + 1.9, yF + 4.0, yF + 4.85, 0.3)], back: [addL(Wc.back, 'back', 2.75, 0.36, 0.95, yF + 1.9, yF + 4.0, yF + 4.85, 0.3)], right: [] };
  cOps.right.push(addL(Wc.right, 'right', 1.75, 0.06, 0.95, yF + 1.8, yF + 4.0, yF + 4.7, 0.3));
  cOps.right.push(addL(Wc.right, 'right', 3.3, 0.06, 1.05, yF + 1.8, yF + 4.4, yF + 5.4, 0.3));
  cOps.right.push(addL(Wc.right, 'right', 4.85, 0.06, 0.95, yF + 1.8, yF + 4.0, yF + 4.7, 0.3));
  Wc.front.panel(yF, cE, cOps.front, st, gy, aoFn);
  Wc.back.panel(yF, cE, cOps.back, st, gy, aoFn);
  Wc.right.panel(yF, cE, cOps.right, st, gy, aoFn);
  Wc.right.gable(cE, cR, st, gy);
  B.frame((CX0 + CX1) / 2, 0, 0, 0);
  roofGable(B, { hx: (CX1 - CX0) / 2, hz: CW, ye: cE, tan: tan52, ov: 0.35, ovx: 0.3, thick: 0.14, st: slate, fascia: S(M.WOOD, [0.09, 0.07, 0.05], seed), ridge: { w: 0.3, h: 0.16, st: leadRidge } });
  B.end();
  for (const sz of [1, -1]) { // chancel corner buttresses
    for (const xb of [CX1]) {
      B.box(xb - 0.3, yB, sz * CW - (sz > 0 ? -0.0 : 0.0) - 0.3 * 0, xb + 0.75, yF + 3.8, sz * (CW + 0.7), stL, { v0: yB - gy });
    }
  }

  // ================= porch (south side of the nave) =================
  {
    const px = -7.5, pz = NW + 1.4, pl = 1.4, pw = 1.5, pH = yF + 3.4;
    B.frame(px, 0, pz, Math.PI / 2);
    B.box(-pl - 0.08, yB, -pw - 0.08, pl + 0.08, yF, pw + 0.08, stL, { v0: yB - gy });
    B.pbox(-pl, yB, -pw, pl, pH, pw);
    const Wp = { left: new Wall(B, -pl, -pw, -pl, pw), front: new Wall(B, -pl, pw, pl, pw), back: new Wall(B, pl, -pw, -pl, -pw) };
    const door = { s0: 0.7, s1: 2.3, y0: yF, y1: yF + 2.95, dep: 0.3 };
    Wp.left.panel(yF, pH, [door], st, gy, aoFn);
    Wp.front.panel(yF, pH, [], st, gy, aoFn);
    Wp.back.panel(yF, pH, [], st, gy, aoFn);
    Wp.left.reveals(door, 0.3, rev, 0.4);
    spandrels(B, Wp.left, door, yF + 2.2, st, gy);
    Wp.left.gable(pH, pH + pw * tan52, st, gy);
    roofGable(B, { hx: pl, hz: pw, ye: pH, tan: tan52, ov: 0.3, ovx: 0.25, thick: 0.13, st: slate, fascia: S(M.WOOD, [0.09, 0.07, 0.05], seed), ridge: { w: 0.3, h: 0.16, st: leadRidge } });
    // the church door seen through the porch (on the nave wall)
    B.end();
    const dr = S(M.DOOR, [0.10, 0.065, 0.04], seed + 12);
    B.quad([-8.2, yF, NW + 0.06], [-6.8, yF, NW + 0.06], [-6.8, yF + 2.5, NW + 0.06], [-8.2, yF + 2.5, NW + 0.06], dr, { facing: [0, 0, 1], ao: 0.5 });
    B.out.lamps.push({ p: B.P([-7.5, yF + 3.0, NW + 2.7]) });
  }

  // ================= tower =================
  const TX0 = -16.3, TX1 = -10.1, TZ = 3.1, TC = (TX0 + TX1) / 2;
  const yS = yF + 14.5, yT = yF + 19.5;
  B.box(TX0 - 0.15, yB, -TZ - 0.15, TX1 + 0.1, yF, TZ + 0.15, stL, { v0: yB - gy });
  const Wt = wallsOf(B, TX0, -TZ, TX1, TZ);
  const tDoor = { s0: 2.35, s1: 3.85, y0: yF, y1: yF + 2.9, dep: 0.5 };
  const tWin = (W, s, thr) => { const op = addL(W, '', s, thr, 0.7, yF + 6.2, yF + 8.1, yF + 8.7, 0.4); return op; };
  const tOps = { left: [tDoor, tWin(Wt.left, 3.1, 0.5)], front: [tWin(Wt.front, 3.1, 0.7)], back: [tWin(Wt.back, 3.1, 0.7)], right: [] };
  tOps.left[1].y0 = yF + 6.2;
  for (const k of ['left', 'front', 'back', 'right']) Wt[k].panel(yF, yS, tOps[k], st, gy, aoFn);
  Wt.left.reveals(tDoor, 0.5, rev, 0.35);
  spandrels(B, Wt.left, tDoor, yF + 2.1, st, gy);
  const dr2 = S(M.DOOR, [0.09, 0.06, 0.04], seed + 13);
  B.quad(Wt.left.pt(tDoor.s0, yF, -0.5), Wt.left.pt(tDoor.s1, yF, -0.5), Wt.left.pt(tDoor.s1, yF + 2.2, -0.5), Wt.left.pt(tDoor.s0, yF + 2.2, -0.5), dr2, { facing: Wt.left.n, ao: 0.5 });
  // string courses
  for (const yc of [yF + 7.3, yS - 0.05]) {
    for (const k of ['front', 'back', 'left', 'right']) Wt[k].box(-0.12, Wt[k].L + 0.12, yc, yc + 0.16, 0, 0.14, stL);
  }
  // corner buttresses (west corners)
  for (const sz of [1, -1]) {
    B.box(TX0 - 0.5, yB, sz * TZ - (sz > 0 ? 0.0 : 0.7), TX0 + 0.2, yF + 9.0, sz * TZ + (sz > 0 ? 0.7 : 0.0), stL, { v0: yB - gy });
  }
  // clock dials on S, W, N
  const clockY = yF + 11.4;
  const dial = S(M.DIAL, [1, 1, 1], seed);
  const stP = S(M.STONE, mulc(stoneL, 0.75), seed + 20);
  const dials = [
    { c: [TC, clockY, TZ], n: [0, 0, 1], u: [1, 0, 0] },
    { c: [TX0, clockY, 0], n: [-1, 0, 0], u: [0, 0, 1] },
    { c: [TC, clockY, -TZ], n: [0, 0, -1], u: [-1, 0, 0] },
  ];
  for (const d of dials) {
    const off = (k) => [d.c[0] + d.n[0] * k, d.c[1], d.c[2] + d.n[2] * k];
    const ctr = off(0.16);
    B.disc(ctr, d.u, [0, 1, 0], 1.18, 28, dial, d.n);
    // stone plaque behind
    const sx = Math.abs(d.n[0]) > 0.5 ? 0.06 : 1.4, sz = Math.abs(d.n[2]) > 0.5 ? 0.06 : 1.4;
    B.boxC(d.c[0] + d.n[0] * 0.06, clockY, d.c[2] + d.n[2] * 0.06, sx * 2 || 0.12, 2.8, sz * 2 || 0.12, stP);
  }
  // belfry stage: four walls with big pointed openings, open to the sky behind
  const bOps = {};
  const bel = (W) => { const op = { s0: 1.4, s1: 4.8, y0: yS + 0.9, y1: yT - 0.5, dep: 0.62, ySpring: yT - 2.0 }; return op; };
  for (const k of ['front', 'right', 'back', 'left']) bOps[k] = [bel()];
  for (const k of ['front', 'right', 'back', 'left']) {
    Wt[k].panel(yS, yT, bOps[k], st, gy, () => 0.85);
    Wt[k].reveals(bOps[k][0], 0.62, rev, 0.4);
    spandrels(B, Wt[k], bOps[k][0], bOps[k][0].ySpring, st, gy);
    // louvre hint inside the lower part of each opening: thin dark slats (deep in the opening)
    for (let i = 0; i < 4; i++) {
      const yy = bOps[k][0].y0 + 0.15 + i * 0.22;
      Wt[k].box(1.55, 4.65, yy, yy + 0.05, -0.55, -0.4, dark);
    }
  }
  B.box(TX0 + 0.1, yS - 0.05, -TZ + 0.1, TX1 - 0.1, yS + 0.08, TZ - 0.1, S(M.STONE, mulc(stoneC, 0.6), seed + 3), { v0: 0 });
  B.box(TX0 + 0.1, yT - 0.4, -TZ + 0.1, TX1 - 0.1, yT, TZ - 0.1, dark);
  B.pbox(TX0, yB, -TZ, TX1, yT, TZ);
  // cornice + slab under the spire
  B.box(TX0 - 0.28, yT, -TZ - 0.28, TX1 + 0.28, yT + 0.3, TZ + 0.28, stL);
  // corner pinnacles
  for (const [px, pz] of [[TX0 + 0.35, TZ - 0.35], [TX1 - 0.35, TZ - 0.35], [TX0 + 0.35, -TZ + 0.35], [TX1 - 0.35, -TZ + 0.35]]) {
    B.box(px - 0.32, yT + 0.3, pz - 0.32, px + 0.32, yT + 0.95, pz + 0.32, stL);
    B.lathe(px, 0, pz, [[0.4, yT + 0.95], [0.02, yT + 2.2]], 4, stL, { flat: true, rot: Math.PI / 4 });
  }
  // octagonal broach spire
  const sy0 = yT + 0.3;
  const sp = [[3.2, 0], [3.1, 0.7], [2.5, 2.7], [1.82, 4.8], [1.15, 6.6], [0.62, 7.9], [0.24, 8.6], [0.08, 8.9]].map(([rr2, h]) => [rr2, sy0 + h]);
  B.lathe(TC, 0, 0, sp, 8, slate, { flat: true, rot: -Math.PI / 8, vAbs: true, us: 1, ao: 1 });
  B.plathe(TC, 0, 0, sp, 8, -Math.PI / 8);
  // lucarnes (tiny gabled windows on the four cardinal spire faces)
  for (const a of [0, Math.PI / 2, Math.PI, Math.PI * 1.5]) {
    const ca = Math.cos(a), sa = Math.sin(a);
    const rr2 = 2.65, yL = sy0 + 2.9;
    B.frame(TC + ca * rr2, 0, sa * rr2, -a + Math.PI / 2 * 0);
    // oriented so that local +z faces outward: frame yaw such that local +z -> (ca, sa) in (x,z): yaw = atan2(ca, sa)
    B.end();
    const yaw = Math.atan2(ca, sa);
    B.frame(TC + ca * rr2, 0, sa * rr2, yaw);
    B.box(-0.28, yL, -0.2, 0.28, yL + 0.55, 0.3, stL);
    B.tri([-0.3, yL + 0.55, 0.32], [0.3, yL + 0.55, 0.32], [0, yL + 0.85, 0.32], stL, { facing: [0, 0, 1] });
    B.quad([-0.34, yL + 0.55, 0.34], [0.34, yL + 0.55, 0.34], [0, yL + 0.88, 0.0], [0, yL + 0.88, 0.0], slate, { facing: [0, 1, 0.3] });
    B.quad([-0.22, yL + 0.1, 0.31], [0.22, yL + 0.1, 0.31], [0.22, yL + 0.5, 0.31], [-0.22, yL + 0.5, 0.31], dark, { facing: [0, 0, 1] });
    B.end();
  }
  // finial: gold orb + cross
  const ty = sy0 + 8.9;
  B.lathe(TC, 0, 0, [[0.01, ty + 0.0], [0.17, ty + 0.06], [0.27, ty + 0.25], [0.28, ty + 0.38], [0.2, ty + 0.55], [0.01, ty + 0.62]], 10, gold, {});
  B.box(TC - 0.035, ty + 0.55, -0.035, TC + 0.035, ty + 2.05, 0.035, gold);
  B.box(TC - 0.28, ty + 1.5, -0.03, TC + 0.28, ty + 1.58, 0.03, gold);
  B.box(-0.03 + TC, ty + 1.5, -0.28, TC + 0.03, ty + 1.58, 0.28, gold);

  // belfry interior: oak frame (static part) -- the swinging bell is dynamic (o.dynBell)
  const bellY = yF + 17.9;
  for (const sz of [-1.45, 1.45]) {
    B.box(TC - 0.12, yS + 0.08, sz - 0.1, TC + 0.12, bellY + 0.15, sz + 0.1, oak);
    B.box(TC - 0.55, bellY - 0.2, sz - 0.12, TC + 0.55, bellY + 0.12, sz + 0.12, oak);
  }
  const pivot = B.P([TC, bellY, 0]);
  info.bell = { pivot, yaw: B.yaw };
  info.top = yT + 12;
  info.tower = B.P([TC, 0, 0]);
  if (o.dynBell) {
    const D = o.dynBell;
    D.setCell(0, 0);
    const bronze = S(M.BRONZE, [0.33, 0.20, 0.07], seed + 6);
    D.lathe(0, 0, 0, [[0.66, -1.28], [0.70, -1.22], [0.58, -1.12], [0.47, -0.88], [0.37, -0.62], [0.30, -0.42], [0.24, -0.27], [0.15, -0.16], [0.0, -0.12]], 14, bronze, { vAbs: true, capBottom: false });
    D.lathe(0, 0, 0, [[0.58, -1.12], [0.52, -1.1]], 14, S(M.DARK, [0.05, 0.04, 0.03], 0), {});
    D.box(-0.12, -0.15, -1.0, 0.12, 0.1, 1.0, oak);
    D.box(-0.05, -0.05, -1.5, 0.05, 0.05, 1.5, S(M.METAL, [0.04, 0.04, 0.04], 1));
    D.lathe(0, 0, 0, [[0.06, -1.15], [0.05, -0.3]], 6, S(M.METAL, [0.04, 0.04, 0.04], 1), {});
    // big wheel (counterweighted) on one side
    D.lathe(0, 0, 0, [[0.0, 0.0]], 4, bronze, {});
  }
  B.end();
  info.clockHeight = clockY;
  info.lancets = lancs;
  // ----- emit all lancet furniture (reveals, spandrels, glass, sills) now (needs the frame of the church) -----
  B.frame(o.x, 0, o.z, o.yaw);
  for (const op of lancs) {
    const W = op.W;
    if (op.hidden) continue;
    W.reveals(op, op.dep, rev, 0.45);
    spandrels(B, W, op, op.ySpring, st, gy);
    const gl = { ch: 'glass', type: op.type, thr: op.thr, c: [1, 0.8, 0.5], s: seed + op.s0 * 5.3 + op.y0 };
    const inner = (ss, yy) => W.pt(ss, yy, -op.dep);
    B.quad(inner(op.s0, op.y0), inner(op.s1, op.y0), inner(op.s1, op.y1), inner(op.s0, op.y1), gl, { facing: W.n });
    B.out.windows++;
    W.box(op.s0 - 0.08, op.s1 + 0.08, op.y0 - 0.1, op.y0, 0, 0.14, stL);
  }
  B.end();
  return info;
}

// ------------------------------------------------------------------------------------------------------------
// WINDMILL. Static tower into B; cap / sails / fantail into dynamic builders (their own local frames).
//   cap frame: origin = centre of the tower top, +z = direction the sails face
//   sail frame: origin = hub, arms in the xy plane, +z forward
// ------------------------------------------------------------------------------------------------------------
export function windmill(B, o) {
  const seed = o.seed || 21, r = o.rng;
  B.setCell(o.x, o.z);
  const gg = groundRange(B, o.x, o.z, 5, 5, 4, 4);
  const yG = gg.max + 0.2, yB = gg.min - 0.7, gy = yG - 0.2;
  const brick = S(M.BRICK, [0.34, 0.12, 0.075], seed);
  const white = S(M.PLASTER, [0.70, 0.66, 0.56], seed + 1, 0, 0);
  const wood = S(M.WOOD, [0.13, 0.095, 0.065], seed + 2);
  const trim = S(M.PAINT, [0.07, 0.07, 0.07], seed + 3);
  const Ht = 11.6, rot = -Math.PI / 8;
  const prof = [[4.75, yB], [4.75, yG + 1.5]];
  B.lathe(o.x, 0, o.z, prof, 8, brick, { flat: true, rot, vAbs: false, v0: yB - gy });
  const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
  const rAt = (y) => 4.55 - (4.55 - 3.05) * clamp01((y - (yG + 1.5)) / (Ht - 1.5));
  const body = [[4.55, yG + 1.5], [3.05, yG + Ht]];
  B.lathe(o.x, 0, o.z, body, 8, white, { flat: true, rot, v0: 1.5 + 0.0, us: 1 });
  B.plathe(o.x, 0, o.z, [[4.75, yB], [4.75, yG + 1.5], [3.05, yG + Ht]], 8, rot);
  // brick course ring + cornice
  B.lathe(o.x, 0, o.z, [[4.95, yG + 1.45], [4.95, yG + 1.65], [4.5, yG + 1.65]], 8, brick, { flat: true, rot, capTop: false });
  B.lathe(o.x, 0, o.z, [[3.55, yG + Ht - 0.2], [3.55, yG + Ht + 0.05], [3.0, yG + Ht + 0.05]], 8, wood, { flat: true, rot });
  // gallery (stage)
  const yGa = yG + 2.9;
  B.lathe(o.x, 0, o.z, [[5.7, yGa], [4.2, yGa]], 8, wood, { flat: true, rot, vAbs: false });
  B.lathe(o.x, 0, o.z, [[4.2, yGa - 0.14], [5.7, yGa - 0.14]], 8, wood, { flat: true, rot });
  B.lathe(o.x, 0, o.z, [[5.7, yGa - 0.14], [5.7, yGa]], 8, wood, { flat: true, rot });
  B.lathe(o.x, 0, o.z, [[5.55, yGa + 1.0], [5.55, yGa + 1.07], [5.45, yGa + 1.07]], 8, wood, { flat: true, rot });
  B.lathe(o.x, 0, o.z, [[5.55, yGa + 0.45], [5.55, yGa + 0.5], [5.45, yGa + 0.5]], 8, wood, { flat: true, rot });
  for (let k = 0; k < 8; k++) {
    const a = rot + (k / 8) * Math.PI * 2;
    const px = o.x + Math.cos(a) * 5.5, pz = o.z + Math.sin(a) * 5.5;
    B.box(px - 0.06, yGa - 0.1, pz - 0.06, px + 0.06, yGa + 1.07, pz + 0.06, wood);
    // support strut down to the plinth
    B.box(px - 0.08, yB, pz - 0.08, px + 0.08, yGa - 0.14, pz + 0.08, wood);
  }
  // windows + door on the cardinal faces
  const faceN = (k) => [Math.cos(rot + (k + 0.5) * Math.PI / 4), Math.sin(rot + (k + 0.5) * Math.PI / 4)];
  const rin = (y) => (y < yG + 1.5 ? 4.75 : rAt(y)) * Math.cos(Math.PI / 8);
  const onFace = (k, y, d) => { const n = faceN(k); const rr2 = rin(y) + d; return [o.x + n[0] * rr2, y, o.z + n[1] * rr2]; };
  const tang = (k) => { const n = faceN(k); return [-n[1], 0, n[0]]; };
  const rotate = (k) => { const n = faceN(k); return [n[0], 0, n[1]]; };
  const winSt = (thr) => ({ ch: 'glass', type: 1, thr, c: [1, 0.8, 0.5], s: seed + thr * 11 });
  const placeWin = (k, y, w, h, thr, dr) => {
    const t = tang(k), n = rotate(k);
    const c0 = onFace(k, y, 0.03), c1 = onFace(k, y + h, 0.03);
    const add = (c, s) => [c[0] + t[0] * s * w / 2, c[1], c[2] + t[2] * s * w / 2];
    // frame
    B.quad(add(c0, -1).map((v, i) => (i === 1 ? y - 0.0 : v)), add(c0, 1), add(c1, 1), add(c1, -1), trim, { facing: n });
    const off = 0.07;
    const g0 = onFace(k, y + 0.07, 0.09), g1 = onFace(k, y + h - 0.07, 0.09);
    const gadd = (c, s) => [c[0] + t[0] * s * (w / 2 - 0.07), c[1], c[2] + t[2] * s * (w / 2 - 0.07)];
    B.quad(gadd(g0, -1), gadd(g0, 1), gadd(g1, 1), gadd(g1, -1), dr || winSt(thr), { facing: n });
    B.out.windows++;
  };
  placeWin(2, yG + 5.2, 0.9, 1.25, 0.18);
  placeWin(1, yG + 6.0, 0.8, 1.1, 0.4);
  placeWin(3, yG + 8.2, 0.8, 1.1, 0.5);
  placeWin(2, yG + 9.0, 0.7, 1.0, 0.3);
  // door (south face) at gallery level and a lower door
  {
    const k = 2, t = tang(k), n = rotate(k), w = 1.0;
    const c0 = onFace(k, yG, 0.05), c1 = onFace(k, yG + 2.0, 0.05);
    const dst = S(M.DOOR, [0.10, 0.17, 0.12], seed + 4);
    const add = (c, s) => [c[0] + t[0] * s * w / 2, c[1], c[2] + t[2] * s * w / 2];
    B.quad(add(c0, -1), add(c0, 1), add(c1, 1), add(c1, -1), dst, { facing: n, ao: 0.8 });
  }
  // proxies for the gallery
  B.pbox(o.x - 5.6, yGa - 0.15, o.z - 5.6, o.x + 5.6, yGa + 0.05, o.z + 5.6);

  const top = yG + Ht;
  const info = { top, hubY: top + 1.45, x: o.x, z: o.z };
  // ================= dynamic: cap =================
  const C = o.dynCap, Sl = o.dynSail, Fan = o.dynFan;
  const slate = S(M.SLATE, [0.075, 0.08, 0.095], seed + 5, 0, 0.2);
  const iron = S(M.METAL, [0.05, 0.05, 0.055], seed + 6);
  if (C) {
    C.setCell(0, 0);
    const capProf = [[3.35, 0], [3.4, 0.25], [3.15, 1.0], [2.55, 1.9], [1.65, 2.65], [0.7, 3.1], [0.02, 3.3]];
    C.lathe(0, 0, 0, capProf, 14, slate, { sz: 1.3, sx: 1.0, vAbs: true, us: 1 });
    C.lathe(0, 0.0, 0, [[3.4, 0], [3.4, -0.18]], 14, wood, { sz: 1.3, sx: 1.0 });
    // poll end / bearing housing where the sail shaft leaves the cap
    C.obox([0, 1.45, 3.7], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.4, 0.4, 0.55, iron);
    C.obox([0, 1.45, 3.1], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.7, 0.7, 0.15, wood);
    C.lathe(0, 0, 0, [[0.14, 3.3], [0.02, 3.9]], 6, iron, {});
    // tail pole + fantail frame
    C.obox([0, 0.55, -5.0], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.1, 0.1, 3.2, wood);
    C.obox([0, 0.15, -7.2], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.55, 0.06, 0.14, wood);
    C.obox([-0.5, 0.15, -7.2], [0, 1, 0], [1, 0, 0], [0, 0, 1], 0.45, 0.05, 0.1, wood);
    C.obox([0.5, 0.15, -7.2], [0, 1, 0], [1, 0, 0], [0, 0, 1], 0.45, 0.05, 0.1, wood);
  }
  // ================= dynamic: sails (lattice) =================
  if (Sl) {
    Sl.setCell(0, 0);
    const timber = S(M.WOOD, [0.20, 0.145, 0.095], seed + 7);
    const timber2 = S(M.WOOD, [0.16, 0.12, 0.08], seed + 8);
    // hub
    Sl.obox([0, 0, 0.1], [1, 0, 0], [0, 1, 0], [0, 0, 1], 0.55, 0.55, 0.45, iron);
    Sl.lathe(0, 0, 0, [[0.4, 0.3], [0.3, 0.95], [0.02, 1.0]], 8, iron, { rot: 0 });
    const R = 10.4;
    const canvas = S(M.CLOTH, [0.46, 0.41, 0.31], seed + 13);
    for (let k = 0; k < 4; k++) {
      const th = k * Math.PI / 2;
      const ur = [-Math.sin(th), Math.cos(th), 0], ut = [Math.cos(th), Math.sin(th), 0], uz = [0, 0, 1];
      const P = (rad, w, z) => [ur[0] * rad + ut[0] * w + uz[0] * z, ur[1] * rad + ut[1] * w + uz[1] * z, ur[2] * rad + ut[2] * w + uz[2] * z];
      // stock (long beam through the hub) - the full arm
      Sl.obox(P(R * 0.5 + 0.3, 0, 0), ur, ut, uz, R * 0.5 + 0.3, 0.14, 0.12, timber);
      // leading board + trailing edge rails
      const w0 = 0.42, w1 = 2.3;
      Sl.obox(P((R + 1.7) / 2 + 0.2, w0, 0.16), ur, ut, uz, (R - 1.7) / 2, 0.045, 0.05, timber2);
      Sl.obox(P((R + 1.7) / 2 + 0.2, w1, 0.30), ur, ut, uz, (R - 1.7) / 2, 0.035, 0.04, timber2);
      Sl.obox(P(R + 0.1, (w0 + w1) / 2, 0.23), ur, ut, uz, 0.05, (w1 - w0) / 2, 0.06, timber2);
      // spread canvas on the sail frame (the big pale panels are what reads as a windmill from far away)
      {
        const rA = 2.1, rB = R - 0.25, nSeg = 6, tw0 = 24 * D2R, tw1 = 12 * D2R;
        for (let i = 0; i < nSeg; i++) {
          const r0 = rA + (rB - rA) * i / nSeg, r1 = rA + (rB - rA) * (i + 1) / nSeg;
          const tws = (r) => (tw0 + (tw1 - tw0) * (r / R));
          const pp = (r, w) => { const tw = tws(r); return P(r, w0 + (w - w0) * Math.cos(tw), 0.2 + (w - w0) * Math.sin(tw) * 0.7); };
          Sl.quad(pp(r0, w0 + 0.05), pp(r0, w1 - 0.05), pp(r1, w1 - 0.05), pp(r1, w0 + 0.05), canvas, { facing: [0, 0, 1], ao: 1 });
        }
      }
      // lattice rungs with a wind-twist that grows toward the hub
      const nR = 17;
      for (let i = 0; i < nR; i++) {
        const rad = 1.7 + (i / (nR - 1)) * (R - 1.8);
        const tw = (24 - 12 * (rad / R)) * D2R;                       // twist (rad)
        const dirT = [ut[0] * Math.cos(tw), ut[1] * Math.cos(tw), Math.sin(tw)];
        const c = [ur[0] * rad + ut[0] * ((w0 + w1) / 2) * Math.cos(tw), ur[1] * rad + ut[1] * ((w0 + w1) / 2) * Math.cos(tw), 0.16 + ((w0 + w1) / 2) * Math.sin(tw) * 0.7];
        Sl.obox(c, dirT, ur, [0, 0, 1], (w1 - w0) / 2 + 0.04, 0.03, 0.03, timber2);
      }
      // a few cloth-covered boards near the tip (furled sail look)
      for (let i = 0; i < 3; i++) {
        const rad = R - 0.6 - i * 0.55;
        Sl.obox([ur[0] * rad + ut[0] * 1.35, ur[1] * rad + ut[1] * 1.35, 0.26], ut, ur, [0, 0, 1], 0.88, 0.2, 0.012, S(M.CLOTH, [0.42, 0.38, 0.3], seed + 9 + i));
      }
    }
  }
  if (Fan) {
    Fan.setCell(0, 0);
    const wd = S(M.WOOD, [0.2, 0.15, 0.1], seed + 10);
    for (let k = 0; k < 8; k++) {
      const th = (k / 8) * Math.PI * 2;
      const ur = [0, Math.cos(th), Math.sin(th)], ut = [0, -Math.sin(th), Math.cos(th)];
      Fan.obox([0.0, ur[1] * 1.15, ur[2] * 1.15], ut, ur, [1, 0, 0], 0.3, 1.0, 0.02, wd);
    }
    Fan.lathe(0, 0, 0, [[0.2, -0.1], [0.2, 0.1]], 8, S(M.METAL, [0.05, 0.05, 0.055], 1), {});
  }
  return info;
}

// ------------------------------------------------------------------------------------------------------------
// BARN with open doors (local +x = the door gable end), cupola, silo.
// ------------------------------------------------------------------------------------------------------------
export function barn(B, o) {
  const r = o.rng, seed = o.seed || 31;
  B.setCell(o.x, o.z);
  B.frame(o.x, 0, o.z, o.yaw);
  const hl = 10.5, hw = 5.5;
  const g = groundRange(B, 0, 0, hl + 0.5, hw + 0.5, 6, 3);
  const yF = g.max + 0.2, yB = g.min - 0.5, gy = yF - 0.2;
  const yE = yF + 5.0, tan = Math.tan(30 * D2R), yR = yE + hw * tan;
  const red = S(M.PLANK, PAL.barnRed[0], seed, 0, 0);
  const stoneSt = S(M.STONE, PAL.stone[1], seed + 1);
  const tin = S(M.CORRUG, PAL.tin[0], seed + 2);
  const dark = S(M.DARK, [0.03, 0.025, 0.02], 0);
  const trim = S(M.PAINT, [0.55, 0.52, 0.45], seed + 3);
  const aoFn = (y) => (0.6 + 0.4 * smooth(yF, yF + 1.2, y));
  B.box(-hl - 0.05, yB, -hw - 0.05, hl + 0.05, yF, hw + 0.05, stoneSt, { v0: yB - gy });
  B.pbox(-hl, yB, -hw, hl, yE, hw);
  const W = wallsOf(B, -hl, -hw, hl, hw);
  const door = { s0: 3.3, s1: 7.7, y0: yF, y1: yF + 4.2, dep: 0.3 };
  const hwin = (s, thr) => ({ s0: s - 0.4, s1: s + 0.4, y0: yF + 3.0, y1: yF + 3.8, dep: 0.15, thr });
  const wsides = (list) => { for (const s of [3, 7.5, 12.5, 18]) list.push(hwin(s, r() < 0.5 ? 5 : 0.3 + r() * 0.6)); return list; };
  const ops = { front: wsides([]), back: wsides([]), right: [door], left: [{ s0: 4.5, s1: 6.5, y0: yF + 2.6, y1: yF + 3.8, dep: 0.15, thr: 0.35 }] };
  for (const k of ['front', 'right', 'back', 'left']) W[k].panel(yF, yE, ops[k], red, gy, aoFn);
  for (const k of ['front', 'back', 'left']) for (const op of ops[k]) {
    W[k].reveals(op, op.dep, S(M.PLANK, mulc(PAL.barnRed[0], 0.7), seed), 0.5);
    const gl = { ch: 'glass', type: 1, thr: op.thr, c: [1, 0.7, 0.4], s: seed + op.s0 };
    B.quad(W[k].pt(op.s0, op.y0, -op.dep), W[k].pt(op.s1, op.y0, -op.dep), W[k].pt(op.s1, op.y1, -op.dep), W[k].pt(op.s0, op.y1, -op.dep), gl, { facing: W[k].n });
    W[k].box(op.s0 - 0.07, op.s1 + 0.07, op.y0 - 0.07, op.y0, 0, 0.06, trim);
    W[k].box(op.s0 - 0.07, op.s1 + 0.07, op.y1, op.y1 + 0.08, 0, 0.05, trim);
    W[k].box(op.s0 - 0.07, op.s0, op.y0, op.y1, 0, 0.04, trim);
    W[k].box(op.s1, op.s1 + 0.07, op.y0, op.y1, 0, 0.04, trim);
    B.out.windows++;
  }
  W.right.reveals(door, door.dep, S(M.PLANK, mulc(PAL.barnRed[0], 0.6), seed), 0.4);
  W.right.gable(yE, yR, red, gy);
  // hayloft opening in the gable (dark) with a trimmed frame
  {
    const s = hw, y0 = yE + 0.7, y1 = yE + 1.9;
    W.right.box(s - 0.55, s + 0.55, y0, y1, 0, 0.05, trim);
    B.quad(W.right.pt(s - 0.47, y0 + 0.08, 0.06), W.right.pt(s + 0.47, y0 + 0.08, 0.06), W.right.pt(s + 0.47, y1 - 0.08, 0.06), W.right.pt(s - 0.47, y1 - 0.08, 0.06), dark, { facing: W.right.n, ao: 0.3 });
  }
  W.left.gable(yE, yR, red, gy);
  // white X-braced trim on the doors' surround
  W.right.box(door.s0 - 0.12, door.s0, door.y0, door.y1 + 0.12, 0, 0.06, trim);
  W.right.box(door.s1, door.s1 + 0.12, door.y0, door.y1 + 0.12, 0, 0.06, trim);
  W.right.box(door.s0 - 0.12, door.s1 + 0.12, door.y1, door.y1 + 0.12, 0, 0.06, trim);
  // doors swung open (outwards) -- leaves hinged at the jambs
  const leaf = S(M.PLANK, mulc(PAL.barnRed[1], 1.0), seed + 4);
  const leafTrim = S(M.PAINT, [0.5, 0.47, 0.4], seed + 5);
  for (const sg of [1, -1]) {
    const hz = sg * 2.2;
    B.frame(hl + 0.12, 0, hz, sg > 0 ? -1.75 : 1.75);
    // closed leaf spans toward the centre (-z for the +z hinge)
    const x0 = -0.0, z0 = sg > 0 ? -2.2 : 0, z1 = sg > 0 ? 0 : 2.2;
    B.box(-0.04, yF, z0, 0.04, yF + 4.15, z1, leaf, { v0: 0, faces: 'sneto' });
    // trim cross-brace
    B.box(0.04, yF + 0.05, z0, 0.08, yF + 0.35, z1, leafTrim);
    B.box(0.04, yF + 3.75, z0, 0.08, yF + 4.1, z1, leafTrim);
    B.end();
  }
  // interior lining (dark), floor, hay, lantern glow
  const lin = S(M.WOOD, [0.07, 0.05, 0.035], seed + 6);
  const inset = 0.32;
  B.quad([-hl + inset, yF + 0.03, -hw + inset], [hl - inset, yF + 0.03, -hw + inset], [hl - inset, yF + 0.03, hw - inset], [-hl + inset, yF + 0.03, hw - inset], S(M.SOIL, [0.07, 0.05, 0.03], seed), { facing: [0, 1, 0], ao: 0.35 });
  B.quad([-hl + inset, yF, hw - inset], [hl - inset, yF, hw - inset], [hl - inset, yE + 0.5, hw - inset], [-hl + inset, yE + 0.5, hw - inset], lin, { facing: [0, 0, -1], ao: 0.3 });
  B.quad([hl - inset, yF, -hw + inset], [-hl + inset, yF, -hw + inset], [-hl + inset, yE + 0.5, -hw + inset], [hl - inset, yE + 0.5, -hw + inset], lin, { facing: [0, 0, 1], ao: 0.3 });
  B.quad([-hl + inset, yF, -hw + inset], [-hl + inset, yF, hw - inset], [-hl + inset, yR - 0.3, hw - inset], [-hl + inset, yR - 0.3, -hw + inset], lin, { facing: [1, 0, 0], ao: 0.28 });
  // hayloft floor
  B.quad([-hl + inset, yF + 3.5, -hw + inset], [hl - inset - 2.5, yF + 3.5, -hw + inset], [hl - inset - 2.5, yF + 3.5, hw - inset], [-hl + inset, yF + 3.5, hw - inset], lin, { facing: [0, -1, 0], ao: 0.25 });
  // hay bales stacked inside
  const hay = S(M.STRAW, [0.55, 0.42, 0.17], seed + 7);
  for (let i = 0; i < 9; i++) {
    const bx = 4.5 - (i % 3) * 1.0, bz = -3.4 + Math.floor(i / 3) * 0.55 + (i % 2) * 0.05, by = yF + 0.05 + Math.floor(i / 3) % 2 * 0.0;
    B.box(bx - 0.45, yF + 0.04 + Math.floor(i / 6) * 0.48, bz - 0.25, bx + 0.45, yF + 0.5 + Math.floor(i / 6) * 0.48, bz + 0.25, hay, { v0: 0 });
  }
  B.lathe(-5.5, 0, 2.5, [[2.2, yF], [1.8, yF + 0.9], [0.9, yF + 1.7], [0.05, yF + 2.0]], 9, hay, { vAbs: true, ao: 0.5 });
  const lamp = { ch: 'glass', type: 4, thr: 0.12, c: [1, 0.6, 0.3], s: seed + 3 };
  B.quad([-hl + inset + 0.02, yF + 0.3, -3.6], [-hl + inset + 0.02, yF + 0.3, 3.6], [-hl + inset + 0.02, yF + 3.3, 3.6], [-hl + inset + 0.02, yF + 3.3, -3.6], lamp, { facing: [1, 0, 0] });
  const lant = { ch: 'glass', type: 3, thr: 0, c: [1, 0.7, 0.4], s: seed + 5 };
  const lx = -3.0, ly = yF + 2.4;
  for (const [nx2, nz2, ax2, az2] of [[0, 1, 1, 0], [0, -1, 1, 0], [1, 0, 0, 1], [-1, 0, 0, 1]]) {
    const hh = 0.12, cx2 = lx + nx2 * hh, cz2 = nz2 * hh;
    B.quad([cx2 - ax2 * hh, ly - 0.15, cz2 - az2 * hh], [cx2 + ax2 * hh, ly - 0.15, cz2 + az2 * hh], [cx2 + ax2 * hh, ly + 0.15, cz2 + az2 * hh], [cx2 - ax2 * hh, ly + 0.15, cz2 - az2 * hh], lant, { facing: [nx2, 0, nz2] });
  }
  B.out.lamps.push({ p: B.P([lx, ly, 0]) });
  // roof (corrugated tin) + cupola
  roofGable(B, { hx: hl, hz: hw, ye: yE, tan, ov: 0.55, ovx: 0.5, thick: 0.12, st: tin, fascia: S(M.PAINT, [0.5, 0.47, 0.4], seed), ridge: { w: 0.4, h: 0.12, st: S(M.METAL, [0.3, 0.3, 0.3], seed) }, under: dark });
  {
    const cx = 0, y0 = yR - 0.1, w = 0.8;
    B.box(cx - w, y0, -w * 0.9, cx + w, y0 + 1.15, w * 0.9, red);
    B.box(cx - w + 0.1, y0 + 0.2, -w * 0.9 - 0.02, cx + w - 0.1, y0 + 0.9, -w * 0.9 + 0.02 + 0.0, dark, { faces: 's' });
    B.lathe(cx, 0, 0, [[w * 1.5, y0 + 1.15], [0.04, y0 + 2.0]], 4, tin, { flat: true, rot: Math.PI / 4 });
    B.pbox(cx - w, y0, -w, cx + w, y0 + 1.2, w);
    vane(B, cx, y0 + 2.0, 0, 1.1);
  }
  B.end();
  // silo next to the barn (world placement through the local frame)
  B.frame(o.x, 0, o.z, o.yaw);
  {
    const sx = -hl - 3.4, sz = 3.6, sr = 2.7;
    const p = B.P([sx, 0, sz]);
    const gh = terrainHeight(p[0], p[2]);
    const silo = S(M.CORRUG, [0.46, 0.46, 0.47], seed + 8);
    const sy = gh - 0.4;
    B.lathe(sx, 0, sz, [[sr, sy], [sr, sy + 12.5]], 18, silo, { vAbs: false, us: 1 });
    B.lathe(sx, 0, sz, [[sr + 0.05, sy + 12.5], [sr * 0.78, sy + 13.5], [sr * 0.42, sy + 14.2], [0.1, sy + 14.5]], 18, S(M.METAL, [0.34, 0.34, 0.35], seed + 9), { vAbs: true });
    B.lathe(sx, 0, sz, [[sr + 0.08, sy], [sr + 0.12, sy + 0.45], [sr + 0.02, sy + 0.45]], 18, stoneSt, {});
    B.plathe(sx, 0, sz, [[sr, sy], [sr, sy + 12.5], [sr * 0.4, sy + 14.2], [0.1, sy + 14.5]], 14);
    // hoops
    for (let h = 1.6; h < 12.4; h += 2.2) B.lathe(sx, 0, sz, [[sr + 0.03, sy + h], [sr + 0.03, sy + h + 0.08]], 18, S(M.METAL, [0.2, 0.2, 0.2], 1), {});
  }
  B.end();
  return { yF, yR };
}
