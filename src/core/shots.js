// The camera script ("cinematography"). Each shot has spline keyframes; keys may be absolute [x,y,z]
// or live references (subject / head / storm funnel / village landmarks) that are resolved every frame.
// Coordinates: metres, subject feet = origin, +x east, -z north, y up (terrain height at the subject = 0).
import * as THREE from 'three';
import { clamp, lerp, smoothstep, noise1, ease, DEG } from './math.js';
import { VILLAGE, LANDMARK, SUBJECT } from '../world/layout.js';
import { terrainHeight } from '../world/terrain_height.js';

const R = (name, ox = 0, oy = 0, oz = 0) => ({ ref: name, off: [ox, oy, oz] });

// resolve a key position into out (THREE.Vector3)
function resolve(k, s, out) {
  if (Array.isArray(k)) return out.set(k[0], k[1], k[2]);
  const o = k.off;
  switch (k.ref) {
    case 'head': return out.set(s.subject.pos.x + o[0], s.subject.pos.y + 1.55 + o[1], s.subject.pos.z + o[2]);
    case 'subject': return out.set(s.subject.pos.x + o[0], s.subject.pos.y + o[1], s.subject.pos.z + o[2]);
    case 'storm': return out.set(s.storm.funnel.pos.x + o[0], s.storm.funnel.pos.y + o[1], s.storm.funnel.pos.z + o[2]);
    case 'center': return out.set(s.storm.center.x + o[0], s.storm.center.y + o[1], s.storm.center.z + o[2]);
    case 'church': return out.set(VILLAGE.church.x + o[0], LANDMARK.churchY + o[1], VILLAGE.church.z + o[2]);
    case 'village': return out.set(VILLAGE.center.x + o[0], LANDMARK.villageY + o[1], VILLAGE.center.z + o[2]);
    case 'windmill': return out.set(VILLAGE.windmill.x + o[0], LANDMARK.windmillY + o[1], VILLAGE.windmill.z + o[2]);
    default: return out.set(o[0], o[1], o[2]);
  }
}

// Shot definitions. keys: {t (seconds from shot start), p, l (look-at), fov, focus ('subject'|'storm'|metres), ap}
export const SHOTS = [
  { id: 'gold', t0: 0, t1: 16, shake: 0.35, keys: [
    { t: 0,  p: [3.6, 0.85, 2.8], l: [-14, 1.5, 6.5], fov: 24, focus: 2.6, ap: 0.95 },
    { t: 16, p: [2.2, 0.98, 2.0], l: [-14, 1.5, 4.5], fov: 24, focus: 3.4, ap: 0.9 },
  ] },
  { id: 'reveal', t0: 16, t1: 44, shake: 0.35, keys: [
    { t: 0,  p: [2.2, 0.98, 2.0], l: [-14, 1.5, 4.5], fov: 24, focus: 3.4, ap: 0.9 },
    { t: 12, p: [-1.2, 1.15, 4.2], l: R('head', 0.4, 0, 0), fov: 26, focus: 'subject', ap: 0.7, hold: true },
    { t: 28, p: [-4.5, 1.6, 9.0], l: [-1.66, 4.17, -2.4], fov: 50, focus: 'subject', ap: 0.3 }, // = look toward (60,60,-250); kept NEAR because hermite look-at paths overshoot when key distances differ 50x
  ] },
  { id: 'profile', t0: 44, t1: 68, shake: 0.4, keys: [
    { t: 0,  p: [-5.2, 1.45, -3.2], l: R('head', 1.2, 0, -1.0), fov: 30, focus: 'subject', ap: 0.65 },
    { t: 24, p: [-4.0, 1.55, -1.2], l: R('head', 4.5, 0.4, -4.0), fov: 36, focus: 'subject', ap: 0.5 },
  ] },
  { id: 'valley', t0: 68, t1: 90, shake: 0.5, keys: [
    { t: 0,  p: [-6, 2.1, 10], l: [-24, 14, -119], fov: 40, focus: 60, ap: 0.2 },
    { t: 22, p: [-12, 14, 30], l: R('storm', 30, 650, 0), fov: 32, focus: 400, ap: 0.0 },
  ] },
  { id: 'lowwatch', t0: 90, t1: 112, shake: 0.9, keys: [
    { t: 0,  p: [1.0, 0.55, 7.0], l: R('head', 2.0, 0.5, 0), fov: 32, focus: 'subject', ap: 0.6 },
    { t: 22, p: [0.6, 0.5, 5.2], l: R('head', 1.4, 0.35, 0), fov: 36, focus: 'subject', ap: 0.5 },
  ] },
  { id: 'arrival', t0: 112, t1: 125.6, shake: 1.6, keys: [
    { t: 0,    p: [-0.6, 1.45, 3.6], l: R('storm', 0, 170, 0), fov: 38, focus: 'subject', ap: 0.2 },
    { t: 13.6, p: [-0.3, 1.4, 2.5], l: R('storm', 0, 150, 0), fov: 42, focus: 'storm', ap: 0.2 },
  ] },
  { id: 'eye_up', t0: 125.6, t1: 143, shake: 0.35, keys: [
    { t: 0,  p: [1.8, 0.55, 2.8], l: [-3, 60, -30], fov: 62, focus: 12, ap: 0.12 },
    { t: 17.4, p: [2.4, 0.9, 3.2], l: [-1, 140, -4], fov: 70, focus: 20, ap: 0.1 },
  ] },
  { id: 'eye_rise', t0: 143, t1: 162, shake: 0.2, keys: [
    { t: 0,  p: [2.4, 0.9, 3.2], l: R('head', 0, 0.5, 0), fov: 50, focus: 'subject', ap: 0.35 },
    { t: 9,  p: [5.5, 12, 14], l: R('head', 0, 8, 0), fov: 50, focus: 'subject', ap: 0.2 },
    { t: 19, p: [4, 55, 26], l: [0, 140, -10], fov: 56, focus: 80, ap: 0.0 },
  ] },
  { id: 'eye_down', t0: 162, t1: 179, shake: 0.15, keys: [
    { t: 0,  p: [-56, 118, 28], l: [14, 52, -14], fov: 64, focus: 'subject', ap: 0.0 },   // (round 4: look-at lifted, fov wider: more of the rising wall in the frame)
    { t: 17, p: [-16, 24, 14], l: R('subject', 0, 1.4, 0), fov: 48, focus: 'subject', ap: 0.15 },
  ] },
  { id: 'passing', t0: 179, t1: 205, shake: 0.8, keys: [
    { t: 0,  p: [-2.6, 1.5, -3.8], l: R('storm', 0, 160, 0), fov: 34, focus: 'storm', ap: 0.1 },
    { t: 10, p: [-1.6, 1.5, -4.2], l: R('storm', 0, 230, 0), fov: 46, focus: 'storm', ap: 0.06 },
    { t: 26, p: [0.4, 1.4, -5.2], l: R('storm', 0, 400, 0), fov: 56, focus: 'storm', ap: 0.04 },
  ] },
  { id: 'ropeout', t0: 205, t1: 222, shake: 0.35, keys: [
    { t: 0,  p: [0.4, 1.4, -5.2], l: R('storm', 0, 400, 0), fov: 56, focus: 'storm', ap: 0.04 },
    { t: 17, p: [0.2, 1.35, -4.6], l: R('storm', 0, 330, 0), fov: 34, focus: 'storm', ap: 0.04 },
  ] },
  { id: 'after', t0: 222, t1: 240.5, shake: 0.3, keys: [
    { t: 0,    p: [-4.0, 1.9, 5.2], l: R('head', 0, 0.2, 0), fov: 32, focus: 'subject', ap: 0.3 },
    { t: 7,    p: [-9, 14, 20], l: R('subject', 0, 3, 0), fov: 38, focus: 'subject', ap: 0.12, hold: true },
    { t: 18.5, p: [55, 230, -150], l: [-15, 0, 70], fov: 46, focus: 260, ap: 0.0 },
  ] },
];

// ---- spline helpers ----------------------------------------------------------------------------------
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
function hermite(p0, p1, m0, m1, t, out) {
  const t2 = t * t, t3 = t2 * t;
  const h00 = 2 * t3 - 3 * t2 + 1, h10 = t3 - 2 * t2 + t, h01 = -2 * t3 + 3 * t2, h11 = t3 - t2;
  out.x = h00 * p0.x + h10 * m0.x + h01 * p1.x + h11 * m1.x;
  out.y = h00 * p0.y + h10 * m0.y + h01 * p1.y + h11 * m1.y;
  out.z = h00 * p0.z + h10 * m0.z + h01 * p1.z + h11 * m1.z;
}
const kp = [], kl = [], kd = [], kdist = new Array(8).fill(1), kpsi = new Array(8).fill(0), kphi = new Array(8).fill(0);
for (let i = 0; i < 8; i++) { kp.push(new THREE.Vector3()); kl.push(new THREE.Vector3()); kd.push(new THREE.Vector3()); }
const mA = new THREE.Vector3(), mB = new THREE.Vector3(), mC = new THREE.Vector3(), mD = new THREE.Vector3();

let HOLD = [];   // per-key flag: key.hold = true -> the camera comes to rest on that key (zero tangent = ease in / out)
function tangent(arr, times, i, out) {
  const n = times.length;
  if (i === 0) { out.set(0, 0, 0); return out; }               // ease out of the shot start
  if (i === n - 1) { out.set(0, 0, 0); return out; }           // and into the end
  if (HOLD[i]) { out.set(0, 0, 0); return out; }
  const dt = times[i + 1] - times[i - 1];
  out.copy(arr[i + 1]).sub(arr[i - 1]).multiplyScalar(1 / dt);
  return out;
}

function sampleKeys(shot, ts, s, outP, outL, out) {
  const keys = shot.keys, n = keys.length;
  for (let i = 0; i < n; i++) {
    resolve(keys[i].p, s, kp[i]); resolve(keys[i].l, s, kl[i]);
    kd[i].copy(kl[i]).sub(kp[i]); kdist[i] = Math.max(kd[i].length(), 0.05); kd[i].multiplyScalar(1 / kdist[i]);
    kpsi[i] = Math.atan2(kd[i].x, -kd[i].z); kphi[i] = Math.asin(clamp(kd[i].y, -1, 1));
    if (i > 0) { while (kpsi[i] - kpsi[i - 1] > Math.PI) kpsi[i] -= 2 * Math.PI; while (kpsi[i] - kpsi[i - 1] < -Math.PI) kpsi[i] += 2 * Math.PI; }
  }
  const times = keys.map((k) => k.t);
  HOLD = keys.map((k) => !!k.hold);
  let i = 0;
  while (i < n - 2 && ts > times[i + 1]) i++;
  const t0 = times[i], t1 = times[i + 1];
  const u = clamp((ts - t0) / (t1 - t0), 0, 1);
  const h = t1 - t0;
  // tangents scaled by segment length (hermite wants dp/du)
  tangent(kp, times, i, mA).multiplyScalar(h);
  tangent(kp, times, i + 1, mB).multiplyScalar(h);
  hermite(kp[i], kp[i + 1], mA, mB, u, outP);
  // look-at: when both keys look at (nearly) the same world point (tracking a subject) interpolate the POINT; when they look at different
  // points (a pan) interpolate the DIRECTION + distance - a point path would sweep past the camera (huge angular rates) or overshoot
  // (hermite tangents scale with the distance of far targets).
  const sep = kl[i].distanceTo(kl[i + 1]), dmin = Math.min(kdist[i], kdist[i + 1]);
  if (sep > 0.6 * dmin) {
    // pan: hermite on (azimuth, pitch) angles - uniform angular rates, no normalisation speed-up, no overshoot between rests
    const sh = (v0, v1, m0, m1) => { const t2 = u * u, t3 = t2 * u; return (2 * t3 - 3 * t2 + 1) * v0 + (t3 - 2 * t2 + u) * m0 + (-2 * t3 + 3 * t2) * v1 + (t3 - t2) * m1; };
    const tan1 = (arr, k) => { const nn = times.length; if (k === 0 || k === nn - 1 || HOLD[k]) return 0; return (arr[k + 1] - arr[k - 1]) / (times[k + 1] - times[k - 1]) * h; };
    const psi = sh(kpsi[i], kpsi[i + 1], tan1(kpsi, i), tan1(kpsi, i + 1));
    const phi = sh(kphi[i], kphi[i + 1], tan1(kphi, i), tan1(kphi, i + 1));
    const cp = Math.cos(phi);
    outL.set(Math.sin(psi) * cp, Math.sin(phi), -Math.cos(psi) * cp);
    const dist = Math.exp(lerp(Math.log(kdist[i]), Math.log(kdist[i + 1]), u));
    outL.multiplyScalar(dist).add(outP);
  } else {
    tangent(kl, times, i, mC).multiplyScalar(h);
    tangent(kl, times, i + 1, mD).multiplyScalar(h);
    hermite(kl[i], kl[i + 1], mC, mD, u, outL);
  }
  const a = keys[i], b = keys[i + 1];
  const se = u * u * (3 - 2 * u);
  out.fov = lerp(a.fov, b.fov, se);
  out.ap = lerp(a.ap, b.ap, se);
  out.focusA = a.focus; out.focusB = b.focus; out.focusU = se;
  out.roll = lerp(a.roll || 0, b.roll || 0, se);
}

const P = new THREE.Vector3(), Lk = new THREE.Vector3(), tmpV = new THREE.Vector3();
const SAMPLE = {};

function focusDist(f, s, camPos) {
  if (typeof f === 'number') return f;
  if (f === 'subject') return tmpV.set(s.subject.pos.x, s.subject.pos.y + 1.5, s.subject.pos.z).distanceTo(camPos);
  if (f === 'storm') return tmpV.set(s.storm.funnel.pos.x, s.storm.funnel.pos.y + 150, s.storm.funnel.pos.z).distanceTo(camPos);
  return 20;
}

export function evalCamera(t, s, kick = 0) {
  let shot = SHOTS[SHOTS.length - 1];
  for (const sh of SHOTS) if (t >= sh.t0 && t < sh.t1) { shot = sh; break; }
  s.shot = SHOTS.indexOf(shot);
  const ts = clamp(t - shot.t0, 0, shot.keys[shot.keys.length - 1].t);
  sampleKeys(shot, ts, s, P, Lk, SAMPLE);

  // ground clearance
  const gy = terrainHeight(P.x, P.z);
  if (P.y < gy + 0.35) P.y = gy + 0.35;

  // handheld shake: slow drift + micro jitter, scaled by shot style, storm wind and thunder kicks
  const wind = clamp(s.wind.speed / 20, 0, 1);
  const amt = shot.shake * (0.25 + 0.75 * wind) + kick * 1.2;
  const tt = t;
  const ox = (noise1(tt * 0.55 + 1.3) * 0.5 + noise1(tt * 2.1 + 5.0) * 0.18) * 0.045 * amt;
  const oy = (noise1(tt * 0.5 + 7.7) * 0.5 + noise1(tt * 2.4 + 2.0) * 0.18) * 0.04 * amt;
  const oz = (noise1(tt * 0.47 + 11.1)) * 0.03 * amt;
  P.x += ox; P.y += oy; P.z += oz;
  // rotational shake as small offsets of the look target
  const dist = Math.max(P.distanceTo(Lk), 1);
  const ang = 0.004 + 0.012 * amt;
  Lk.x += (noise1(tt * 0.9 + 3.3) + 0.4 * noise1(tt * 3.1)) * ang * dist;
  Lk.y += (noise1(tt * 0.8 + 8.1) + 0.4 * noise1(tt * 3.7)) * ang * dist;

  const c = s.cam;
  const prevX = c.pos.x, prevY = c.pos.y, prevZ = c.pos.z;
  c.pos.copy(P); c.target.copy(Lk);
  c.fov = SAMPLE.fov;
  c.roll = SAMPLE.roll + (noise1(tt * 0.4 + 20) * 0.006 + kick * noise1(tt * 9.0) * 0.02) * (0.4 + amt);
  c.near = 0.2; c.far = 60000;
  c.shake = clamp(amt, 0, 2);
  const fa = focusDist(SAMPLE.focusA, s, c.pos), fb = focusDist(SAMPLE.focusB, s, c.pos);
  c.focusDist = lerp(fa, fb, SAMPLE.focusU);
  c.aperture = SAMPLE.ap;
  c.speed = s.dt > 0 ? Math.hypot(c.pos.x - prevX, c.pos.y - prevY, c.pos.z - prevZ) / Math.max(s.dt, 1e-3) : 0;
}
