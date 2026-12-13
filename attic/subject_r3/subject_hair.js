// THE BYSTANDER - hair. Clumped locks: tapered camera-facing ribbons grown from the scalp, following a hand designed flow field
// (swept back and over the ears, falling at the nape, a few strands over the brow), kept outside the head SDF.
// Rest-space data only; the vertex shader (subject_shaders.js, SJ_HAIR) expands the ribbons and bends them with the wind.
//   position = lock centre line point     normal = rest tangent           uv = (side -1/+1, along 0..1)
//   aCloth   = (half width m, seed, arc length s m, lock length m)         aExtra = (rest chord direction xyz, stiffness m)
//   aAnchor  = lock root
import { Mesh, surfaceNets } from './subject_geo.js';
import { makeHeadSDF } from './subject_head.js';
import { HEAD_PIVOT, BI } from './subject_rig.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sst = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const norm = (v) => { const l = Math.hypot(v[0], v[1], v[2]) || 1; return [v[0] / l, v[1] / l, v[2] / l]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/** same mask as the skin shader: 1 where hair grows (head space) */
export function hairMask(x, y, z) {
  const phi = Math.atan2(Math.abs(x), -z);
  let yh = 0.056 + 0.004 * Math.cos(phi * 5.0);
  const mix = (a, b, t) => a + (b - a) * t;
  yh = mix(yh, 0.028, sst(0.45, 1.05, phi));
  yh = mix(yh, -0.010, sst(1.05, 1.40, phi));
  yh = mix(yh, 0.036, sst(1.40, 1.80, phi));
  yh = mix(yh, -0.082, sst(1.90, 2.50, phi));
  return sst(yh - 0.004, yh + 0.004, y);
}

export function buildHair(rnd, opt = {}) {
  const detail = opt.detail === undefined ? 1 : opt.detail;
  const head = makeHeadSDF();
  const f = (x, y, z) => head(x, y, z);
  const grad = (x, y, z) => {
    const e = 0.0015;
    return norm([f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)]);
  };
  const nGuides = Math.round(190 * (0.5 + 0.5 * detail));
  const perGuide = detail >= 0.95 ? 7 : detail >= 0.65 ? 5 : 3;
  const NS = 8;                                   // segments per lock
  const m = new Mesh();
  const si = [BI.head, BI.neck, 0, 0];
  const C = [0, 0.030, 0.012];                    // sampling centre inside the cranium

  let made = 0, tries = 0;
  while (made < nGuides && tries < nGuides * 60) {
    tries++;
    // random direction on the sphere, ray-march to the scalp
    const u = rnd() * 2 - 1, ph = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
    const d = [r * Math.cos(ph), u, r * Math.sin(ph)];
    if (d[1] < -0.25) continue;
    let lo = 0.03, hi = 0.17;
    if (f(C[0] + d[0] * hi, C[1] + d[1] * hi, C[2] + d[2] * hi) < 0) continue;      // still inside at the far end: not a scalp point
    for (let k = 0; k < 18; k++) { const mid = (lo + hi) * 0.5; if (f(C[0] + d[0] * mid, C[1] + d[1] * mid, C[2] + d[2] * mid) < 0) lo = mid; else hi = mid; }
    const rt = [C[0] + d[0] * hi, C[1] + d[1] * hi, C[2] + d[2] * hi];
    const mask = hairMask(rt[0], rt[1], rt[2]);
    if (mask < 0.9 || rnd() > 1.0) continue;
    // the root itself must be on the cranium proper (not the face / neck)
    if (rt[1] < -0.085) continue;
    const n = grad(rt[0], rt[1], rt[2]);
    const sx = rt[0] >= 0 ? 1 : -1;
    // ---- region weights ----
    const wTop = sst(0.065, 0.105, rt[1]);                                        // crown
    const wBack = sst(0.030, 0.075, rt[2]) * (1 - wTop * 0.5);                    // back of the head
    const wSide = sst(0.040, 0.070, Math.abs(rt[0])) * (1 - wTop);                // above / around the ears
    const wFront = sst(-0.020, -0.075, rt[2]) * sst(0.030, 0.056, rt[1]);         // fringe
    // ---- initial direction: leaves the scalp along the surface flow ----
    const radial = norm([rt[0], 0, rt[2] - 0.012]);
    let flow = [0, 0, 0];
    // crown: radiates outwards and backwards, with a sweep to the side
    flow = [radial[0] * 0.6 * wTop + sx * 0.25 * wTop, 0.0, radial[2] * 0.45 * wTop + 0.55 * wTop];
    // sides: swept back behind the ear, then down
    flow[0] += 0.10 * sx * wSide; flow[1] -= 0.45 * wSide; flow[2] += 0.85 * wSide;
    // back: falls
    flow[1] -= 1.0 * wBack; flow[2] += 0.15 * wBack;
    // front: up and back with a lateral sweep, tips falling over the brow on some locks
    flow[0] += (0.55 + 0.4 * (rnd() - 0.5)) * (rt[0] > -0.01 ? 1 : 0.6) * wFront; flow[1] += 0.30 * wFront; flow[2] += (0.55 - 1.1 * (rnd() < 0.22 ? 1 : 0)) * wFront;
    if (Math.hypot(...flow) < 0.05) flow = [radial[0], -0.3, radial[2] + 0.4];
    flow = norm(flow);
    // tangent-ize against the surface, then lift off a little
    const nd = dot(flow, n);
    let dir = norm([flow[0] - n[0] * nd * 0.6 + n[0] * 0.35, flow[1] - n[1] * nd * 0.6 + n[1] * 0.35, flow[2] - n[2] * nd * 0.6 + n[2] * 0.35]);
    // ---- guide length ----
    let L = 0.060 + 0.030 * wTop + 0.024 * wBack + 0.012 * wSide - 0.018 * wFront;
    L *= 1 - 0.45 * sst(-0.020, -0.075, rt[1]);                                   // tapered nape
    L *= 0.85 + 0.35 * rnd();
    if (rt[1] > 0.12) L *= 0.9;                                                   // very top: shorter, stands up
    const gseed = rnd();
    const grav = (0.30 + 0.9 * wBack + 0.55 * wSide + 0.25 * wTop) * (0.8 + 0.4 * rnd());
    const curl = 0.5 + 1.2 * rnd();
    const gwob = rnd() * 6.28;
    // ---- build the guide polyline, then each lock is a perturbed copy ----
    for (let li = 0; li < perGuide; li++) {
      const jitter = li === 0 ? 0 : 1;
      const off = [(rnd() - 0.5) * 0.016 * jitter, (rnd() - 0.5) * 0.016 * jitter, (rnd() - 0.5) * 0.016 * jitter];
      // slide the root over the surface: project the jittered point back onto the scalp
      let p = [rt[0] + off[0], rt[1] + off[1], rt[2] + off[2]];
      for (let k = 0; k < 3; k++) { const dd = f(p[0], p[1], p[2]); const g = grad(p[0], p[1], p[2]); p = [p[0] - g[0] * dd, p[1] - g[1] * dd, p[2] - g[2] * dd]; }
      if (hairMask(p[0], p[1], p[2]) < 0.6) p = rt.slice();
      const root = [p[0] - n[0] * 0.0012, p[1] - n[1] * 0.0012, p[2] - n[2] * 0.0012];
      const Lk = L * (0.80 + 0.40 * rnd());
      const ds = Lk / NS;
      let dr = norm([dir[0] + (rnd() - 0.5) * 0.35 * jitter, dir[1] + (rnd() - 0.5) * 0.35 * jitter, dir[2] + (rnd() - 0.5) * 0.35 * jitter]);
      const pts = [root.slice()];
      let q = root.slice();
      const wob = gwob + (rnd() - 0.5) * 0.9;                                       // locks of one clump wave together
      for (let i = 1; i <= NS; i++) {
        const t = i / NS;
        const gi = grav * (0.15 + 0.85 * t) * 0.55;
        const side = cross(dr, [0, 1, 0]);
        dr = norm([dr[0] + (side[0] * 0.55 * Math.sin(t * 5 * curl + wob)) * t * 0.5, dr[1] - gi + 0.16 * Math.sin(t * 7 + wob) * t * 0.3, dr[2] + (side[2] * 0.55 * Math.sin(t * 5 * curl + wob)) * t * 0.5]);
        q = [q[0] + dr[0] * ds, q[1] + dr[1] * ds, q[2] + dr[2] * ds];
        // stay outside the head (+ ear / neck clearance)
        const marg = 0.0035 + 0.0030 * t;
        for (let k = 0; k < 2; k++) {
          const dd = f(q[0], q[1], q[2]) - marg;
          if (dd < 0) { const g = grad(q[0], q[1], q[2]); q = [q[0] - g[0] * dd, q[1] - g[1] * dd, q[2] - g[2] * dd]; }
        }
        // do not poke into the coat collar / scarf (head space y below about -0.085): slide out backwards
        if (q[1] < -0.088) { q[1] = -0.088 + (q[1] + 0.088) * 0.2; }
        pts.push(q.slice());
      }
      // ---- emit the ribbon ----
      const chord = norm([pts[NS][0] - pts[0][0], pts[NS][1] - pts[0][1], pts[NS][2] - pts[0][2]]);
      const w0 = (0.0021 + 0.0011 * rnd()) * (0.8 + 0.4 * (1 - wFront * 0.4));
      const seed = (gseed * 0.37 + li * 0.131 + rnd() * 0.2) % 1;
      const stiff = 0.020 + 0.030 * rnd() + 0.020 * wTop;
      let arc = 0;
      const base = m.count;
      for (let i = 0; i <= NS; i++) {
        if (i > 0) arc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
        const a = pts[Math.max(0, i - 1)], b = pts[Math.min(NS, i + 1)];
        const tan = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
        const t = i / NS;
        const width = w0 * (1 - 0.82 * Math.pow(t, 1.25)) + 0.00025;
        for (const sd of [-1, 1]) {
          m.vert(
            [pts[i][0] + HEAD_PIVOT[0], pts[i][1] + HEAD_PIVOT[1], pts[i][2] + HEAD_PIVOT[2]], tan, [sd, t], si, [1, 0, 0, 0],
            [width, seed, arc, 0],
            [chord[0], chord[1], chord[2], stiff],
            [root[0] + HEAD_PIVOT[0], root[1] + HEAD_PIVOT[1], root[2] + HEAD_PIVOT[2]],
          );
        }
      }
      // lock length now known: patch cloth.w of this lock's vertices
      for (let v = base; v < m.count; v++) m.cl[v * 4 + 3] = arc;
      for (let i = 0; i < NS; i++) {
        const a = base + i * 2, b = a + 1, c = a + 3, d2 = a + 2;
        m.tri(a, b, c); m.tri(a, c, d2);
      }
    }
    made++;
  }
  addCapShell(m, f, grad, si, detail);
  return m;
}

/** a thin, smooth hair "undercoat" over the scalp: fills the gaps between the ribbons so the hair reads as a mass, not as straw.
 *  It is the head SDF offset by a few mm, kept where the hair mask says hair grows; uv.x = 0 makes the ribbon expansion a no-op. */
function addCapShell(m, f, grad, si, detail) {
  const off = 0.0050;
  const h = detail >= 0.95 ? 0.0036 : detail >= 0.65 ? 0.0044 : 0.0055;
  const g = (x, y, z) => f(x, y, z) - off;
  const r = surfaceNets(g, [-0.090, -0.100, -0.110], [0.090, 0.165, 0.120], h, { block: 6 });
  const P = r.pos;
  const ok = new Uint8Array(r.count);
  const flowAt = (x, y, z, n) => {
    const sx = x >= 0 ? 1 : -1;
    const wTop = sst(0.065, 0.105, y), wBack = sst(0.030, 0.075, z) * (1 - wTop * 0.5), wSide = sst(0.040, 0.070, Math.abs(x)) * (1 - wTop), wFront = sst(-0.020, -0.075, z) * sst(0.030, 0.056, y);
    const radial = norm([x, 0, z - 0.012]);
    let fl = [radial[0] * 0.6 * wTop + sx * 0.25 * wTop, 0, radial[2] * 0.45 * wTop + 0.55 * wTop];
    fl[0] += 0.10 * sx * wSide; fl[1] -= 0.45 * wSide; fl[2] += 0.85 * wSide;
    fl[1] -= 1.0 * wBack; fl[2] += 0.15 * wBack;
    fl[0] += 0.55 * wFront; fl[1] += 0.30 * wFront; fl[2] += 0.55 * wFront;
    if (Math.hypot(fl[0], fl[1], fl[2]) < 0.05) fl = [radial[0], -0.3, radial[2] + 0.4];
    fl = norm(fl);
    const d = dot(fl, n);
    return norm([fl[0] - n[0] * d, fl[1] - n[1] * d, fl[2] - n[2] * d]);        // tangent to the surface
  };
  const base = m.count;
  const map = new Int32Array(r.count).fill(-1);
  for (let v = 0; v < r.count; v++) {
    const x = P[v * 3], y = P[v * 3 + 1], z = P[v * 3 + 2];
    const n = [r.nrm[v * 3], r.nrm[v * 3 + 1], r.nrm[v * 3 + 2]];
    // the scalp point below this vertex decides whether hair grows here
    const mk = hairMask(x - n[0] * off, y - n[1] * off, z - n[2] * off);
    if (mk < 0.55 || y < -0.082) continue;
    ok[v] = 1;
    const tan = flowAt(x, y, z, n);
    const seed = (Math.abs(Math.sin(v * 12.9898)) * 43758.5453) % 1;
    map[v] = m.vert([x + HEAD_PIVOT[0], y + HEAD_PIVOT[1], z + HEAD_PIVOT[2]], tan, [0, 0.10], si, [1, 0, 0, 0],
      [0, seed, 0, 0.05], [tan[0], tan[1], tan[2], 0.05], [x + HEAD_PIVOT[0], y + HEAD_PIVOT[1], z + HEAD_PIVOT[2]]);
  }
  for (let t = 0; t < r.idx.length; t += 3) {
    const a = r.idx[t], b = r.idx[t + 1], c = r.idx[t + 2];
    if (ok[a] && ok[b] && ok[c]) m.tri(map[a], map[b], map[c]);
  }
  return base;
}
