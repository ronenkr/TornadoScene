// THE BYSTANDER - hair. Clumped locks: tapered camera-facing ribbons grown from the scalp, following a hand designed flow field
// (a crown that sweeps back and falls over the ears, a short tapered nape, a fringe brushed up and across the brow), kept outside the head SDF.
// Round 4: roots are blue-noise distributed (no bald patches / straw bunches), every guide is a CLUMP of 5-6 locks that share direction, gravity and
// wave phase (so clumps read as clumps), wider locks (the shader draws strand streaks inside them), a few thin flyaway wisps, a denser undercoat shell.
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

/** the ear (+ margin) as a normalised ellipsoid (mirrored): < 1 inside. Hair is routed around it so the ear stays visible in profile. */
function earMetric(x, y, z) {
  const dx = (Math.abs(x) - 0.0705) / 0.0165, dy = (y + 0.0075) / 0.0400, dz = (z - 0.0225) / 0.0270;
  return Math.hypot(dx, dy, dz);
}
/** hair never covers the ear: a lock that would enter the cone of space in front of / over the ear is cut short there */
function earCut(pts) {
  const inside = (q) => {
    const dx = (Math.abs(q[0]) - 0.0715) / 0.040, dy = (q[1] + 0.0075) / 0.046, dz = (q[2] - 0.0225) / 0.030;
    return dx * dx + dy * dy + dz * dz < 1;
  };
  for (let i = 1; i < pts.length; i++) {
    if (!inside(pts[i])) continue;
    if (i < 3) return null;                                                         // the whole lock lies over the ear: drop it
    const keep = pts.slice(0, i);                                                   // resample the kept part back to the same number of points
    const n = pts.length, out = [];
    for (let k = 0; k < n; k++) { const f = (k / (n - 1)) * (keep.length - 1), i0 = Math.floor(f), i1 = Math.min(keep.length - 1, i0 + 1), t = f - i0; out.push([keep[i0][0] + (keep[i1][0] - keep[i0][0]) * t, keep[i0][1] + (keep[i1][1] - keep[i0][1]) * t, keep[i0][2] + (keep[i1][2] - keep[i0][2]) * t]); }
    return out;
  }
  return pts;
}
function earPush(q) {
  const e = earMetric(q[0], q[1], q[2]);
  if (e >= 1) return q;
  const cx = q[0] >= 0 ? 0.0705 : -0.0705, cy = -0.0075, cz = 0.0225;
  const vx = q[0] - cx, vy = q[1] - cy, vz = q[2] - cz;
  const k = 1.02 / Math.max(e, 0.15);
  return [cx + vx * k, cy + vy * k, cz + vz * k];
}

/** growth direction field (head space, x right / y up / +z backwards): where the hair leaves the scalp, before gravity */
function flowAt(x, y, z, fr) {
  const sx = x >= 0 ? 1 : -1;
  const wTop = sst(0.060, 0.105, y);                                           // crown
  const wBack = sst(0.030, 0.075, z) * (1 - wTop * 0.5);                       // back of the head
  const wSide = sst(0.040, 0.070, Math.abs(x)) * (1 - wTop);                   // above / around the ears
  const wFront = sst(-0.020, -0.075, z) * sst(0.030, 0.056, y);                // fringe
  const rx = x, rz = z - 0.012, rl = Math.hypot(rx, rz) || 1;
  const radial = [rx / rl, 0, rz / rl];
  const fl = [radial[0] * 0.55 * wTop + sx * 0.20 * wTop, 0.0, radial[2] * 0.40 * wTop + 0.60 * wTop];
  fl[0] += 0.10 * sx * wSide; fl[1] -= 0.45 * wSide; fl[2] += 0.85 * wSide;       // sides: swept back behind the ear, then down
  fl[1] -= 1.0 * wBack; fl[2] += 0.15 * wBack;                                   // back: falls
  fl[0] += (0.55 + 0.30 * (fr - 0.5)) * (x > -0.01 ? 1 : 0.6) * wFront; fl[1] += 0.30 * wFront; fl[2] += (0.55 - 1.0 * (fr < 0.20 ? 1 : 0)) * wFront;
  if (Math.hypot(fl[0], fl[1], fl[2]) < 0.05) return norm([radial[0], -0.3, radial[2] + 0.4]);
  return norm(fl);
}

export function buildHair(rnd, opt = {}) {
  const detail = opt.detail === undefined ? 1 : opt.detail;
  const head = makeHeadSDF();
  const f = (x, y, z) => head(x, y, z);
  const grad = (x, y, z) => {
    const e = 0.0015;
    return norm([f(x + e, y, z) - f(x - e, y, z), f(x, y + e, z) - f(x, y - e, z), f(x, y, z + e) - f(x, y, z - e)]);
  };
  const nGuides = Math.round(150 * (0.5 + 0.5 * detail));
  const perGuide = detail >= 0.95 ? 5 : detail >= 0.65 ? 4 : 3;
  const NS = 9;                                   // segments per lock
  const m = new Mesh();
  const si = [BI.head, BI.neck, 0, 0];
  const C = [0, 0.030, 0.012];                    // sampling centre inside the cranium

  // ---- scalp points: Fibonacci directions ray-marched onto the head, then blue-noise thinned (dart throwing) -------------------------------
  const cand = [];
  const NC = 4200, GA = Math.PI * (3 - Math.sqrt(5));
  for (let i = 0; i < NC; i++) {
    const u = 1 - 2 * (i + 0.5) / NC, ph = i * GA, r = Math.sqrt(1 - u * u);
    if (u < -0.25) continue;
    const d = [r * Math.cos(ph), u, r * Math.sin(ph)];
    let lo = 0.03, hi = 0.17;
    if (f(C[0] + d[0] * hi, C[1] + d[1] * hi, C[2] + d[2] * hi) < 0) continue;
    for (let k = 0; k < 16; k++) { const mid = (lo + hi) * 0.5; if (f(C[0] + d[0] * mid, C[1] + d[1] * mid, C[2] + d[2] * mid) < 0) lo = mid; else hi = mid; }
    const rt = [C[0] + d[0] * hi, C[1] + d[1] * hi, C[2] + d[2] * hi];
    if (rt[1] < -0.085 || hairMask(rt[0], rt[1], rt[2]) < 0.9) continue;
    cand.push(rt);
  }
  for (let i = cand.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); const t = cand[i]; cand[i] = cand[j]; cand[j] = t; }
  let guides = [];
  for (let rmin = 0.0145; rmin > 0.006; rmin *= 0.92) {
    guides = [];
    for (const c of cand) {
      let ok = true;
      for (const g of guides) { const dx = c[0] - g[0], dy = c[1] - g[1], dz = c[2] - g[2]; if (dx * dx + dy * dy + dz * dz < rmin * rmin) { ok = false; break; } }
      if (ok) { guides.push(c); if (guides.length >= nGuides) break; }
    }
    if (guides.length >= nGuides * 0.92) break;
  }

  for (const rt of guides) {
    const n = grad(rt[0], rt[1], rt[2]);
    const sx = rt[0] >= 0 ? 1 : -1;
    const wTop = sst(0.065, 0.105, rt[1]);
    const wBack = sst(0.030, 0.075, rt[2]) * (1 - wTop * 0.5);
    const wSide = sst(0.040, 0.070, Math.abs(rt[0])) * (1 - wTop);
    const wFront = sst(-0.020, -0.075, rt[2]) * sst(0.030, 0.056, rt[1]);
    const flow = flowAt(rt[0], rt[1], rt[2], rnd());
    // tangent-ize against the surface, rotate a little about the normal (clumps part and cross: tousled), lift off the scalp (volume)
    const nd = dot(flow, n);
    let tdir = norm([flow[0] - n[0] * nd, flow[1] - n[1] * nd, flow[2] - n[2] * nd]);
    const twist = (rnd() - 0.5) * (0.95 - 0.30 * wBack);
    const bt = cross(n, tdir);
    tdir = norm([tdir[0] * Math.cos(twist) + bt[0] * Math.sin(twist), tdir[1] * Math.cos(twist) + bt[1] * Math.sin(twist), tdir[2] * Math.cos(twist) + bt[2] * Math.sin(twist)]);
    const lift = 0.12 + 0.10 * wTop + 0.06 * wFront + 0.12 * rnd();
    const dir = norm([tdir[0] + n[0] * lift, tdir[1] + n[1] * lift, tdir[2] + n[2] * lift]);
    // guide length: longest on the crown and back, tapered at the nape, short fringe
    let L = 0.062 + 0.030 * wTop + 0.026 * wBack + 0.012 * wSide - 0.016 * wFront;
    L *= 1 - 0.45 * sst(-0.020, -0.075, rt[1]);
    L *= 1 - 0.40 * sst(0.040, 0.066, Math.abs(rt[0])) * (1 - sst(0.026, 0.056, rt[1])) * sst(-0.030, 0.030, rt[2]);   // short sides above the ear
    L *= 0.85 + 0.35 * rnd();
    if (rt[1] > 0.12) L *= 0.88;
    const gseed = rnd();
    const grav = (0.38 + 0.9 * wBack + 0.55 * wSide + 0.55 * wTop + 0.5 * wFront) * (0.85 + 0.3 * rnd());
    const curl = 0.5 + 0.9 * rnd();
    const gwob = rnd() * 6.28;
    const flick = (rnd() < 0.55 ? 1 : -0.4) * (0.30 + 0.5 * rnd()) * (1 - 0.5 * wFront) * (1 - 0.75 * wTop);          // tips flick outwards: tousled, not combed
    const flickSide = (rnd() - 0.5) * 1.4;
    const tA = norm(cross(n, Math.abs(n[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), tB = cross(n, tA);
    for (let li = 0; li < perGuide; li++) {
      const jitter = li === 0 ? 0 : 1;
      // slide the root over the surface (a disc around the guide root): project the jittered point back onto the scalp
      const ra = rnd() * 6.283, rr = 0.0075 * Math.sqrt(rnd()) * jitter;
      let p = [rt[0] + (tA[0] * Math.cos(ra) + tB[0] * Math.sin(ra)) * rr, rt[1] + (tA[1] * Math.cos(ra) + tB[1] * Math.sin(ra)) * rr, rt[2] + (tA[2] * Math.cos(ra) + tB[2] * Math.sin(ra)) * rr];
      for (let k = 0; k < 3; k++) { const dd = f(p[0], p[1], p[2]); const g = grad(p[0], p[1], p[2]); p = [p[0] - g[0] * dd, p[1] - g[1] * dd, p[2] - g[2] * dd]; }
      if (hairMask(p[0], p[1], p[2]) < 0.6) p = rt.slice();
      const root = [p[0] - n[0] * 0.0012, p[1] - n[1] * 0.0012, p[2] - n[2] * 0.0012];
      const Lk = L * (0.82 + 0.36 * rnd());
      const ds = Lk / NS;
      let dr = norm([dir[0] + (rnd() - 0.5) * 0.16 * jitter, dir[1] + (rnd() - 0.5) * 0.16 * jitter, dir[2] + (rnd() - 0.5) * 0.16 * jitter]);
      const pts = [root.slice()];
      let q = root.slice();
      const wob = gwob + (rnd() - 0.5) * 0.7;                                       // locks of one clump wave together
      for (let i = 1; i <= NS; i++) {
        const t = i / NS;
        const gi = grav * (0.15 + 0.85 * t) * 0.55;
        const side = cross(dr, [0, 1, 0]);
        const sw = 0.80 * Math.sin(t * 4.0 * curl + wob) * t * 0.5;
        const fk = flick * Math.max(0, t - 0.45) * 0.9;
        dr = norm([dr[0] + side[0] * sw + (n[0] + side[0] * flickSide) * fk, dr[1] - gi + 0.12 * Math.sin(t * 6 + wob) * t * 0.3 + (n[1] + side[1] * flickSide) * fk, dr[2] + side[2] * sw + (n[2] + side[2] * flickSide) * fk]);
        q = [q[0] + dr[0] * ds, q[1] + dr[1] * ds, q[2] + dr[2] * ds];
        // stay outside the head (+ ear / neck clearance)
        const marg = 0.0035 + 0.0030 * t;
        for (let k = 0; k < 2; k++) {
          const dd = f(q[0], q[1], q[2]) - marg;
          if (dd < 0) { const g = grad(q[0], q[1], q[2]); q = [q[0] - g[0] * dd, q[1] - g[1] * dd, q[2] - g[2] * dd]; }
        }
        q = earPush(q);
        // do not poke into the coat collar / scarf (head space y below about -0.088): slide out backwards
        if (q[1] < -0.088) { q[1] = -0.088 + (q[1] + 0.088) * 0.2; }
        pts.push(q.slice());
      }
      const cut = earCut(pts);
      if (!cut) continue;
      emitRibbon(m, cut, NS, si, root, (0.0050 + 0.0030 * rnd()) * (1 - wFront * 0.35), (gseed * 0.37 + li * 0.131 + rnd() * 0.2) % 1, 0.020 + 0.030 * rnd() + 0.020 * wTop);
    }
  }
  // ---- flyaway wisps: a few thin, long, lifted strands (they catch the low sun) ------------------------------------------------------------
  const nWisp = Math.round(16 * detail);
  for (let w = 0, tries = 0; w < nWisp && tries < 4000; tries++) {
    const rt = cand[Math.floor(rnd() * cand.length)];
    if (!rt || rt[1] < 0.02) continue;
    const n = grad(rt[0], rt[1], rt[2]);
    const flow = flowAt(rt[0], rt[1], rt[2], rnd());
    const dir = norm([flow[0] + n[0] * 0.75 + (rnd() - 0.5) * 0.4, flow[1] + n[1] * 0.75 + (rnd() - 0.5) * 0.4, flow[2] + n[2] * 0.75 + (rnd() - 0.5) * 0.4]);
    const Lk = 0.050 + 0.035 * rnd();
    const ds = Lk / NS, pts = [rt.slice()];
    let q = rt.slice(), dr = dir;
    const wob = rnd() * 6.28, grav = 0.55 + 0.6 * rnd();
    for (let i = 1; i <= NS; i++) {
      const t = i / NS, side = cross(dr, [0, 1, 0]);
      dr = norm([dr[0] + side[0] * 0.5 * Math.sin(t * 5 + wob) * t * 0.5, dr[1] - grav * t * 0.45, dr[2] + side[2] * 0.5 * Math.sin(t * 5 + wob) * t * 0.5]);
      q = [q[0] + dr[0] * ds, q[1] + dr[1] * ds, q[2] + dr[2] * ds];
      const dd = f(q[0], q[1], q[2]) - 0.006;
      if (dd < 0) { const g = grad(q[0], q[1], q[2]); q = [q[0] - g[0] * dd, q[1] - g[1] * dd, q[2] - g[2] * dd]; }
      q = earPush(q);
      if (q[1] < -0.088) q[1] = -0.088 + (q[1] + 0.088) * 0.2;
      pts.push(q.slice());
    }
    emitRibbon(m, pts, NS, si, rt, 0.0011 + 0.0006 * rnd(), rnd(), 0.030 + 0.030 * rnd());
    w++;
  }
  addCapShell(m, f, grad, si, detail);
  return m;
}

/** one tapered ribbon along a polyline (head space); width = half width at the root, tip tapers to a point */
function emitRibbon(m, pts, NS, si, root, w0, seed, stiff) {
  const chord = norm([pts[NS][0] - pts[0][0], pts[NS][1] - pts[0][1], pts[NS][2] - pts[0][2]]);
  let arc = 0;
  const base = m.count;
  for (let i = 0; i <= NS; i++) {
    if (i > 0) arc += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]);
    const a = pts[Math.max(0, i - 1)], b = pts[Math.min(NS, i + 1)];
    const tan = norm([b[0] - a[0], b[1] - a[1], b[2] - a[2]]);
    const t = i / NS;
    const width = w0 * (0.55 + 0.45 * Math.sin(Math.min(1, t * 6) * 1.5708)) * (1 - 0.86 * Math.pow(t, 1.5)) + 0.00020;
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

/** a thin, smooth hair "undercoat" over the scalp: fills the gaps between the ribbons so the hair reads as a mass, not as straw.
 *  It is the head SDF offset by a few mm, kept where the hair mask says hair grows; uv.x = 0 makes the ribbon expansion a no-op. */
function addCapShell(m, f, grad, si, detail) {
  const off = 0.0058;
  const h = detail >= 0.95 ? 0.0036 : detail >= 0.65 ? 0.0044 : 0.0055;
  const g = (x, y, z) => f(x, y, z) - off;
  const r = surfaceNets(g, [-0.090, -0.100, -0.110], [0.090, 0.165, 0.120], h, { block: 6 });
  const P = r.pos;
  const ok = new Uint8Array(r.count);
  const flowTan = (x, y, z, n) => {
    const fl = flowAt(x, y, z, 0.5);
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
    const tan = flowTan(x, y, z, n);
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
