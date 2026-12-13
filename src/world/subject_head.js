// THE BYSTANDER - SDF-sculpted parts: head + neck (the face), hand, boot. Meshed once at init with surface nets.
import { sdf as S, surfaceNets, Mesh, WAcc, segDist, smooth, clamp, BI } from './subject_geo.js';
import { HEAD_PIVOT, EYE_C, EYE_R, HANDS, handFrame, handToModel } from './subject_rig.js';

// =====================================================================================================================
// HEAD  (authored in head space: origin = pivot, x right, y up, -z forward)
// =====================================================================================================================
export const FACE = {
  eye: EYE_C, eyeR: EYE_R,
  globeR: 0.0134,                                   // lid shell radius around the eyeball
  aperture: { dy: 0.0001, rx: 0.0152, ry: 0.0068, rotZ: 0.15 },   // almond opening, in the eye frame
};

// Domain warp that shortens everything below the eye line (round 4: the lower face was ~17 % too long -> 'long nose, horse jaw').
// New y -> old y; identity above WY2, scale WS0 (> 1 samples the old shape further away, i.e. shrinks it) below WY1, smooth in between.
const WY1 = -0.010, WY2 = 0.022, WS0 = 1.22;
function warpY(y) {
  if (y >= WY2) return y;
  if (y <= WY1) return WY2 - WS0 * (WY2 - y) - (1 - WS0) * (WY2 - WY1) * 0.5 + 0.0 * 0;
  const t = (y - WY1) / (WY2 - WY1), H = t * t * t - 0.5 * t * t * t * t;
  return WY2 - WS0 * (WY2 - y) - (1 - WS0) * (WY2 - WY1) * (0.5 - H);
}
const lowW = (fn) => (x, y, z) => fn(x, warpY(y), z);

export function makeHeadSDF() {
  const mirror = S.mirror, sm = S.smin, sb = S.sub;
  // ---- skull / face mass / jaw ---------------------------------------------------------------------------------
  const cranium = S.ell(0, 0.052, 0.012, 0.0745, 0.098, 0.099);
  const midface = lowW(S.ell(0, -0.028, -0.030, 0.062, 0.068, 0.058));
  const temporal = mirror(S.ell(0.040, -0.010, 0.020, 0.031, 0.043, 0.040));
  const lowerFace = lowW(S.ell(0, -0.066, -0.030, 0.045, 0.042, 0.050));
  const jawBody = lowW(mirror(S.cap(0.0445, -0.064, 0.014, 0.019, -0.099, -0.056, 0.0195, 0.0165)));
  const ramus = lowW(mirror(S.cap(0.054, -0.012, 0.024, 0.048, -0.062, 0.014, 0.020, 0.0190)));
  const chin = lowW(S.ell(0, -0.096, -0.0675, 0.0250, 0.0170, 0.0205));
  let head = sm(0.035, cranium, midface);
  head = sm(0.030, head, temporal);
  head = sm(0.030, head, lowerFace);
  head = sm(0.020, head, jawBody);
  head = sm(0.020, head, ramus);
  head = sm(0.012, head, chin);
  // cheekbones + brow ridge + temples
  const cheek = lowW(mirror(S.ell(0.050, -0.012, -0.031, 0.0175, 0.0145, 0.0225)));
  const brow = mirror(S.ell(0.030, 0.0300, -0.0760, 0.0300, 0.0084, 0.0080));
  const glabella = S.ell(0, 0.0250, -0.0795, 0.0125, 0.012, 0.0090);
  head = sm(0.020, head, cheek);
  head = sm(0.022, head, brow);
  head = sm(0.012, head, glabella);
  // neck + nape + sterno-cleido-mastoid cords
  const neck = S.cap(0, -0.040, 0.020, 0, -0.168, 0.040, 0.0505, 0.0525);
  const nape = S.ell(0, -0.035, 0.047, 0.050, 0.050, 0.048);
  const scm = mirror(S.cap(0.040, -0.034, 0.030, 0.0125, -0.150, -0.012, 0.0140, 0.0150));
  head = sm(0.022, head, neck);
  head = sm(0.030, head, nape);
  head = sm(0.020, head, scm);
  // ---- nose -----------------------------------------------------------------------------------------------------
  const dorsum = lowW(S.cap(0, 0.0120, -0.0830, 0, -0.0345, -0.1030, 0.0056, 0.0090));
  const tip = lowW(S.ell(0, -0.0390, -0.1015, 0.0096, 0.0088, 0.0098));
  const alae = lowW(mirror(S.ell(0.0118, -0.0430, -0.0930, 0.0064, 0.0092, 0.0086)));
  const colum = lowW(S.cap(0, -0.0390, -0.0990, 0, -0.0505, -0.0925, 0.0060, 0.0062));
  let nose = sm(0.010, dorsum, tip);
  nose = sm(0.008, nose, alae);
  nose = sm(0.006, nose, colum);
  nose = S.bound(nose, 0, -0.02, -0.095, 0.07);
  head = sm(0.010, head, nose);
  // ---- lips -----------------------------------------------------------------------------------------------------
  const upperLip = S.sminN(0.006,
    S.cap(-0.0170, -0.0725, -0.0806, 0.0170, -0.0725, -0.0806, 0.0066, 0.0066),
    mirror(S.ell(0.0058, -0.0695, -0.0825, 0.0070, 0.0050, 0.0062)),
    mirror(S.ell(0.0185, -0.0735, -0.0775, 0.0095, 0.0055, 0.0080)));
  const lowerLip = S.sminN(0.006,
    S.cap(-0.0150, -0.0830, -0.0800, 0.0150, -0.0830, -0.0800, 0.0068, 0.0068),
    mirror(S.ell(0.0165, -0.0795, -0.0765, 0.0090, 0.0060, 0.0085)));
  head = sm(0.007, head, S.bound(lowW(upperLip), 0, -0.065, -0.085, 0.04));
  head = sm(0.007, head, S.bound(lowW(lowerLip), 0, -0.072, -0.085, 0.04));
  // ---- ears -----------------------------------------------------------------------------------------------------
  const earOuter = S.ellR(0.0715, -0.0075, 0.0225, 0.0082, 0.0335, 0.0185, 0.20, 0.33, 0.0);
  const earInner = S.ellR(0.0715 + 0.0050, -0.0075 + 0.001, 0.0225 - 0.0015, 0.0078, 0.0262, 0.0128, 0.20, 0.33, 0.0);
  const earDisc = S.ellR(0.0702, -0.0075, 0.0225, 0.0034, 0.0295, 0.0160, 0.20, 0.33, 0.0);
  const tragus = S.ell(0.0660, -0.0070, 0.0072, 0.0052, 0.0070, 0.0042);
  const lobe = S.ellR(0.0722, -0.0325, 0.0235, 0.0050, 0.0080, 0.0085, 0.20, 0.33, 0.0);
  const anti = S.ellR(0.0742, -0.0040, 0.0245, 0.0030, 0.0150, 0.0070, 0.20, 0.33, 0.1);
  let ear = sb(0.0016, earOuter, earInner);
  ear = sm(0.003, ear, earDisc); ear = sm(0.004, ear, tragus); ear = sm(0.006, ear, lobe); ear = sm(0.002, ear, anti);
  ear = S.mirror(S.bound(ear, 0.0715, -0.01, 0.022, 0.05));
  head = sm(0.008, head, ear);
  // ---- carving: eyes, orbits, nostrils, mouth, grooves ------------------------------------------------------------
  const ap = FACE.aperture;
  const ex = EYE_C[0], ey = EYE_C[1], ez = EYE_C[2];
  // eye socket recess, lid globes (the lids hug the eyeball), then the almond opening cut through the globe
  const orbit = mirror(S.ell(ex, ey, ez - 0.0185, 0.0235, 0.0195, 0.0165));
  const globe = mirror(S.sphere(ex, ey, ez, FACE.globeR));
  const crease = mirror(S.ellR(ex, ey + 0.0132, ez - 0.0105, 0.0150, 0.0021, 0.0058, 0, 0, 0.10));
  const cr = Math.cos(ap.rotZ), sr = Math.sin(ap.rotZ), irx = 1 / ap.rx, iry = 1 / ap.ry;
  const cutShape = mirror((x, y, z) => {
    // almond (ellipse in the xy-plane of the eye frame) extruded along z, only in front of the eye centre, clipped to a sphere
    const lx = x - ex, ly = y - ey - ap.dy;
    const rx = cr * lx + sr * ly, ry = -sr * lx + cr * ly;
    const ed = (Math.hypot(rx * irx, ry * iry) - 1) * Math.min(ap.rx, ap.ry);
    const sph = Math.hypot(x - ex, y - ey, z - ez) - 0.0175;
    return Math.max(ed, sph, z - ez);
  });
  const buccal = lowW(mirror(S.ell(0.0745, -0.0560, -0.0160, 0.0120, 0.0160, 0.0240)));
  const temple = mirror(S.ell(0.0705, 0.0330, -0.0430, 0.0120, 0.0210, 0.0150));
  const nostrils = lowW(mirror(S.ellR(0.0072, -0.0505, -0.0950, 0.0040, 0.0034, 0.0060, 0.3, 0, 0)));
  const slit = lowW(S.ellR(0, -0.0765, -0.0850, 0.0240, 0.0011, 0.0120, 0, 0, 0));
  const philtrum = lowW(S.cap(0, -0.0525, -0.0890, 0, -0.0670, -0.0870, 0.0022, 0.0026));
  const naso = lowW(mirror(S.cap(0.0178, -0.0490, -0.0865, 0.0290, -0.0760, -0.0790, 0.0024, 0.0030)));
  const mentolabial = lowW(S.ell(0, -0.0935, -0.0790, 0.0150, 0.0024, 0.0060));
  const mouthCorner = lowW(mirror(S.ell(0.0262, -0.0742, -0.0780, 0.0034, 0.0032, 0.0036)));
  head = sb(0.014, head, orbit);
  head = sm(0.007, head, globe);
  head = sb(0.034, head, buccal);
  head = sb(0.012, head, temple);
  head = sb(0.004, head, crease);
  head = sb(0.0026, head, cutShape);
  head = sb(0.003, head, nostrils);
  head = sb(0.0018, head, slit);
  head = sb(0.004, head, philtrum);
  head = sb(0.006, head, naso);
  head = sb(0.004, head, mentolabial);
  head = sb(0.004, head, mouthCorner);
  return head;
}

/** weights for the head mesh: head / neck bones, upper-lid bones around the eye (the lid shell rotates about the eye centre) */
function headWeights(p, w, si, sw) {
  const py = p[1] - HEAD_PIVOT[1];
  const wHead = smooth(-0.135, -0.045, py);
  w.reset().add(BI.head, wHead).add(BI.neck, 1 - wHead);
  const hx = Math.abs(p[0] - HEAD_PIVOT[0]), hy = p[1] - HEAD_PIVOT[1], hz = p[2] - HEAD_PIVOT[2];
  const dx = hx - EYE_C[0], dy = hy - EYE_C[1] - FACE.aperture.dy, dz = hz - EYE_C[2];
  const rxy = Math.hypot(dx, dy);
  // upper lid: above the aperture centre line, within the lid globe region, in front of the eyeball centre plane
  let lid = 0;
  if (dz < 0.002) lid = smooth(0.030, 0.0185, Math.hypot(rxy, dz * 0.6)) * smooth(-0.0012, 0.0040, dy);
  if (lid > 0.002) {
    const lb = p[0] - HEAD_PIVOT[0] < 0 ? BI.lidL : BI.lidR;
    const total = w.w[0] + w.w[1];
    w.w[0] *= 1 - lid; w.w[1] *= 1 - lid;
    w.add(lb, lid * (total || 1));
  }
  w.finish(si, sw);
}

export function buildHead(h = 0.0028) {
  const f = makeHeadSDF();
  const [ox, oy, oz] = HEAD_PIVOT;
  const g = (x, y, z) => f(x - ox, y - oy, z - oz);
  const r = surfaceNets(g, [ox - 0.094, oy - 0.190, oz - 0.130], [ox + 0.094, oy + 0.162, oz + 0.128], h, { block: 6 });
  const m = new Mesh();
  const w = new WAcc(), si = [0, 0, 0, 0], sw = [0, 0, 0, 0];
  const P = r.pos, N = r.nrm;
  for (let v = 0; v < r.count; v++) {
    const p = [P[v * 3], P[v * 3 + 1], P[v * 3 + 2]], n = [N[v * 3], N[v * 3 + 1], N[v * 3 + 2]];
    headWeights(p, w, si, sw);
    // thinness (ears, alae...) and cavity occlusion from the SDF
    const q = g(p[0] - n[0] * 0.010, p[1] - n[1] * 0.010, p[2] - n[2] * 0.010);
    const thin = clamp(1 + q / 0.0055, 0, 1);
    let occ = 0;
    for (let k = 1; k <= 3; k++) { const d = 0.004 * k * k; const s = g(p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d); occ += Math.max(0, d - s) / d * (1 / k); }
    const ao = clamp(1 - occ * 0.40, 0.42, 1);
    m.vert(p, n, null, si, sw, [0, 0, 0, 0], [thin, ao, 0, 0]);
  }
  for (let i = 0; i < r.idx.length; i++) m.idx.push(r.idx[i]);
  return m;
}

// =====================================================================================================================
// HAND (right hand; the left hand is a mirrored copy)
// =====================================================================================================================
export function makeHandSDF() {
  const sm = S.smin;
  const palm = S.ell(0.0, 0.0500, 0.0, 0.0395, 0.0505, 0.0135);
  const wrist = S.ell(0.0, -0.0500, 0.0, 0.0292, 0.0700, 0.0225);
  const thenar = S.ell(0.0245, 0.0320, 0.0100, 0.0165, 0.0300, 0.0100);
  const hypo = S.ell(-0.0255, 0.0420, 0.0050, 0.0105, 0.0340, 0.0088);
  let hand = sm(0.020, palm, wrist);
  hand = sm(0.012, hand, thenar);
  hand = sm(0.010, hand, hypo);
  for (const f of HANDS.fingers) {
    const dx = Math.sin(f.sp), dy = Math.cos(f.sp);
    const m = f.mcp, pip = [m[0] + dx * f.l1, m[1] + dy * f.l1, m[2]], tip = [pip[0] + dx * f.l2, pip[1] + dy * f.l2, pip[2]];
    const prox = S.cap(m[0], m[1] - 0.004, m[2], pip[0], pip[1], pip[2], f.r0, f.r0 * 0.90);
    const dist = S.cap(pip[0], pip[1], pip[2], tip[0], tip[1], tip[2], f.r0 * 0.90, f.r0 * 0.70);
    const knuckle = S.ell(m[0], m[1] + 0.001, m[2] - 0.0035, f.r0 * 1.12, 0.0085, f.r0 * 0.95);
    let fing = sm(0.004, prox, dist);
    fing = sm(0.006, fing, knuckle);
    hand = sm(0.0075, hand, S.bound(fing, m[0], m[1] + (tip[1] - m[1]) * 0.5, m[2], 0.060));
  }
  const th = HANDS.thumb;
  const t1 = S.cap(th.cmc[0], th.cmc[1], th.cmc[2], th.ip[0], th.ip[1], th.ip[2], th.r0 * 1.25, th.r0 * 0.92);
  const t2 = S.cap(th.ip[0], th.ip[1], th.ip[2], th.tip[0], th.tip[1], th.tip[2], th.r0 * 0.92, th.r0 * 0.72);
  hand = sm(0.010, hand, sm(0.004, t1, t2));
  return hand;
}

export function buildHand(h = 0.0030) {
  const f = makeHandSDF();
  const r = surfaceNets(f, [-0.058, -0.120, -0.034], [0.062, 0.215, 0.040], h, { block: 6 });
  const F = handFrame();
  const fingerBones = [['index', 0], ['middle', 1], ['ring', 2], ['pinky', 3]];
  // segments with bones (hand frame)
  const segs = [];
  segs.push({ a: [0, -0.1, 0], b: [0, 0.075, 0], r: 0.025, bone: BI.handR, bias: 0 });
  segs.push({ a: [0, -0.25, 0], b: [0, -0.06, 0], r: 0.025, bone: BI.farmR, bias: 0 });
  for (const [name, k] of fingerBones) {
    const fd = HANDS.fingers[k], dx = Math.sin(fd.sp), dy = Math.cos(fd.sp), m = fd.mcp;
    const pip = [m[0] + dx * fd.l1, m[1] + dy * fd.l1, m[2]], tip = [pip[0] + dx * fd.l2 * 1.1, pip[1] + dy * fd.l2 * 1.1, pip[2]];
    segs.push({ a: [m[0], m[1] - 0.002, m[2]], b: pip, r: fd.r0, bone: BI[name + '1R'], bias: 0 });
    segs.push({ a: pip, b: tip, r: fd.r0 * 0.8, bone: BI[name + '2R'], bias: 0 });
  }
  const th = HANDS.thumb;
  segs.push({ a: th.cmc, b: th.ip, r: th.r0, bone: BI.th1R, bias: 0 });
  segs.push({ a: th.ip, b: th.tip, r: th.r0 * 0.8, bone: BI.th2R, bias: 0 });
  const mR = new Mesh(), mL = new Mesh();
  const w = new WAcc(), si = [0, 0, 0, 0], sw = [0, 0, 0, 0];
  const tau = 0.0032;
  const mapL = (b) => { const n = Object.keys(BI).find((k) => BI[k] === b); return n.endsWith('R') ? BI[n.slice(0, -1) + 'L'] : n === 'handR' ? BI.handL : n === 'farmR' ? BI.farmL : b; };
  for (let v = 0; v < r.count; v++) {
    const p = [r.pos[v * 3], r.pos[v * 3 + 1], r.pos[v * 3 + 2]], n = [r.nrm[v * 3], r.nrm[v * 3 + 1], r.nrm[v * 3 + 2]];
    // weights in the hand frame
    let dmin = 1e9; const ds = [];
    for (const s of segs) { const q = segDist(p[0], p[1], p[2], s.a[0], s.a[1], s.a[2], s.b[0], s.b[1], s.b[2]); const d = q.d - s.r; ds.push(d); if (d < dmin) dmin = d; }
    w.reset();
    segs.forEach((s, i) => w.add(s.bone, Math.exp(-(ds[i] - dmin) / tau)));
    // forearm vs hand: blend over the wrist
    w.finish(si, sw);
    // model-space position / normal
    const toM = (a) => [F.x[0] * a[0] + F.y[0] * a[1] + F.z[0] * a[2], F.x[1] * a[0] + F.y[1] * a[1] + F.z[1] * a[2], F.x[2] * a[0] + F.y[2] * a[1] + F.z[2] * a[2]];
    const pm = handToModel(p), nm = toM(n);
    const q = g_thin(f, p, n);
    mR.vert(pm, nm, null, si, sw, [0, 0, 0, 0], [q.thin, q.ao, 0, 0]);
    mL.vert([-pm[0], pm[1], pm[2]], [-nm[0], nm[1], nm[2]], null, [mapL(si[0]), mapL(si[1]), mapL(si[2]), mapL(si[3])], sw, [0, 0, 0, 0], [q.thin, q.ao, 0, 0]);
  }
  for (let i = 0; i < r.idx.length; i += 3) {
    mR.idx.push(r.idx[i], r.idx[i + 1], r.idx[i + 2]);
    mL.idx.push(r.idx[i], r.idx[i + 2], r.idx[i + 1]);          // mirrored: flip winding
  }
  // the hand frame is right-handed in X,Y,Z but handToModel keeps handedness (X x Y = Z), so winding is preserved for R
  return { right: mR, left: mL };
}
function g_thin(f, p, n) {
  const q = f(p[0] - n[0] * 0.007, p[1] - n[1] * 0.007, p[2] - n[2] * 0.007);
  const thin = clamp(1 + q / 0.004, 0, 1);
  let occ = 0;
  for (let k = 1; k <= 3; k++) { const d = 0.003 * k * k; const s = f(p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d); occ += Math.max(0, d - s) / d * (1 / k); }
  return { thin, ao: clamp(1 - occ * 0.55, 0.3, 1) };
}

// =====================================================================================================================
// BOOT (right foot in model space; ankle joint at (0.095, 0.095, 0)); the left boot is mirrored
// =====================================================================================================================
export function makeBootSDF() {
  const sm = S.smin, sb = S.sub;
  const cx = 0.095;
  const forefoot = S.ell(cx, 0.0165, -0.135, 0.0545, 0.0165, 0.100);
  const heel = S.ell(cx, 0.0165, 0.030, 0.0385, 0.0165, 0.048);
  let sole = sm(0.035, forefoot, heel);
  const toe = S.ell(cx, 0.036, -0.142, 0.0470, 0.0300, 0.078);
  const vamp = S.ell(cx, 0.072, -0.062, 0.0440, 0.0480, 0.090);
  const counter = S.ell(cx, 0.078, 0.032, 0.0410, 0.0620, 0.046);
  const shaft = S.cap(cx, 0.090, 0.012, cx, 0.200, 0.018, 0.0500, 0.0470);
  let up = sm(0.030, toe, vamp);
  up = sm(0.030, up, counter);
  up = sm(0.022, up, shaft);
  let boot = sm(0.006, sole, up);
  // heel block steps under the heel, sole overhang (welt) comes from the wider sole ellipsoids
  const heelBlock = S.box(cx, 0.0150, 0.045, 0.0355, 0.0150, 0.0300, 0.006);
  boot = sm(0.004, boot, heelBlock);
  // flatten the underside to the ground
  const ground = (x, y, z) => -y + 0.0;
  boot = S.smax(0.002, boot, ground);
  // instep dip where the laces / tongue sit
  const dip = S.ell(cx, 0.118, -0.050, 0.020, 0.012, 0.070);
  boot = sb(0.012, boot, dip);
  return boot;
}

export function buildBoots(h = 0.0035) {
  const f = makeBootSDF();
  const r = surfaceNets(f, [0.095 - 0.075, -0.004, -0.250], [0.095 + 0.075, 0.215, 0.100], h, { block: 6 });
  const mR = new Mesh(), mL = new Mesh();
  const w = [BI.footR, 1, 0, 0], one = [1, 0, 0, 0];
  for (let v = 0; v < r.count; v++) {
    const p = [r.pos[v * 3], r.pos[v * 3 + 1], r.pos[v * 3 + 2]], n = [r.nrm[v * 3], r.nrm[v * 3 + 1], r.nrm[v * 3 + 2]];
    // blend the shaft top into the shin so the boot follows the leg slightly
    const ws = smooth(0.150, 0.215, p[1]);
    mR.vert(p, n, null, [BI.footR, BI.shinR, 0, 0], [1 - ws * 0.6, ws * 0.6, 0, 0], [0, 0, 0, 0], [0, 1, 0, 0]);
    mL.vert([-p[0], p[1], p[2]], [-n[0], n[1], n[2]], null, [BI.footL, BI.shinL, 0, 0], [1 - ws * 0.6, ws * 0.6, 0, 0], [0, 0, 0, 0], [0, 1, 0, 0]);
  }
  for (let i = 0; i < r.idx.length; i += 3) {
    mR.idx.push(r.idx[i], r.idx[i + 1], r.idx[i + 2]);
    mL.idx.push(r.idx[i], r.idx[i + 2], r.idx[i + 1]);
  }
  return { right: mR, left: mL };
}


// =====================================================================================================================
// EYEBALLS (two spheres; aExtra.xyz = unit direction in the eye's rest frame, used by the iris shader)
// =====================================================================================================================
export function buildEyes(nu = 40, nv = 26) {
  const m = new Mesh();
  for (const side of [-1, 1]) {
    const bone = side < 0 ? BI.eyeL : BI.eyeR;
    const c = [HEAD_PIVOT[0] + side * EYE_C[0], HEAD_PIVOT[1] + EYE_C[1], HEAD_PIVOT[2] + EYE_C[2]];
    const base = m.count;
    for (let j = 0; j <= nv; j++) {
      const th = (j / nv) * Math.PI;             // polar angle from the +y pole
      for (let i = 0; i <= nu; i++) {
        const ph = (i / nu) * Math.PI * 2;
        const d = [Math.sin(th) * Math.sin(ph), Math.cos(th), -Math.sin(th) * Math.cos(ph)];   // ph = 0 -> forward (-z)
        // rotate so that the pole axis is the gaze axis (-z): pole at -z
        const dir = [Math.sin(th) * Math.cos(ph), Math.sin(th) * Math.sin(ph), -Math.cos(th)];
        m.vert([c[0] + dir[0] * EYE_R, c[1] + dir[1] * EYE_R, c[2] + dir[2] * EYE_R], dir, [i / nu, j / nv], [bone, 0, 0, 0], [1, 0, 0, 0], [0, 0, 0, 0], [dir[0], dir[1], dir[2], 1]);
      }
    }
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const a = base + j * (nu + 1) + i, b = a + 1, c2 = a + nu + 1, d = c2 + 1;
      m.tri(a, c2, b); m.tri(b, c2, d);
    }
  }
  return m;
}
