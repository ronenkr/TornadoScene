// The film's score for the visuals AND the audio: a pure function of time.
//   createTimeline() -> { duration, events, evaluate(t, state) }
// `events` = lightning/thunder schedule (resolved world positions, distances, thunder arrival times) that the
// audio engine and the visual effects both consume.
import * as THREE from 'three';
import { clamp, lerp, smoothstep, curve, monotone, bump, attackDecay, mulberry32, noise1, DEG, ease } from './math.js';
import { STORM, SUBJECT, SUN, stormTrackPoint, LANDMARK, ROADS } from '../world/layout.js';
import { terrainHeight } from '../world/terrain_height.js';
import { evalCamera, SHOTS } from './shots.js';

export const DURATION = 240;

// act boundaries (seconds)
export const ACTS = [0, 46, 126, 178, DURATION];

// ---- storm kinematics ------------------------------------------------------------------------------
// D(t): signed distance of the tornado from the subject along the track. Monotone, slows into the eye.
export const stormDist = monotone([
  [0, 7600], [20, 7250], [40, 6600], [60, 5700], [80, 4400], [96, 3100], [106, 2100], [114, 1250], [120, 700],
  [125, 380], [130, 170], [136, 70], [144, 18], [152, 0], [160, -22], [168, -52], [176, -100], [184, -190], [192, -330],
  [200, -540], [210, -900], [220, -1400], [230, -2000], [240, -2650],
]);

// ---- curves ----------------------------------------------------------------------------------------
const K = {
  intensity: curve([[0, 0.72], [40, 0.82], [90, 1.0], [180, 1.0], [215, 0.7], [240, 0.45]]),
  growth: curve([[0, 0.55], [60, 0.8], [100, 1.0]]),
  decay: curve([[0, 0], [176, 0], [190, 0.25], [215, 0.7], [240, 1.0]]),
  touch: curve([[62, 0], [76, 0.34, 'linear'], [90, 0.42], [97, 1.0], [226, 1.0], [234, 0]]),
  width: monotone([[96, 18], [100, 34], [108, 70], [116, 130], [124, 200], [132, 245], [176, 250], [190, 220], [200, 150], [212, 80], [224, 30], [232, 14]]),
  eyeFrac: curve([[96, 0.25], [124, 0.32], [135, 0.36], [176, 0.36], [200, 0.30], [224, 0.22]]),
  height: curve([[0, 1350], [96, 1250], [128, 1050], [176, 1100], [215, 1300], [240, 1400]]),
  spin: curve([[96, 0.9], [130, 1.6], [180, 1.3], [230, 0.7]]),
  rope: curve([[196, 0], [214, 0.5], [230, 1.0]]),
  debris: curve([[92, 0], [100, 0.25], [124, 0.9], [136, 1.0], [196, 0.85], [224, 0.25], [236, 0]]),
  vmax: curve([[94, 0], [100, 30], [112, 60], [124, 84], [178, 84], [200, 58], [222, 22], [236, 0]]),
  leanLen: curve([[96, 120], [130, 220], [178, 260], [200, 340], [230, 520]]),

  windSpeed: curve([[0, 1.7], [30, 2.6], [60, 4.5], [85, 7.5], [105, 11.5], [118, 16.5], [128, 20], [150, 16], [172, 12], [186, 11], [205, 6.5], [225, 3.2], [240, 2.2]]),
  windGust: curve([[0, 0.12], [50, 0.25], [90, 0.5], [118, 0.9], [150, 0.7], [190, 0.65], [215, 0.4], [240, 0.2]]),
  windTurb: curve([[0, 0.12], [60, 0.2], [110, 0.55], [128, 0.9], [160, 0.55], [190, 0.6], [225, 0.25], [240, 0.15]]),

  rainHere: curve([[98, 0], [112, 0.10], [119, 0.30], [124, 0.62], [127, 1.0], [134, 1.0], [178, 0.0], [186, 0.55], [196, 0.6], [206, 0.12], [214, 0]]),
  rainFar: curve([[0, 0.15], [40, 0.45], [80, 0.85], [110, 1.0], [190, 1.0], [220, 0.8], [240, 0.5]]),
  wet: curve([[0, 0], [104, 0], [124, 0.55], [140, 0.8], [190, 1.0], [240, 0.85]]),
  rainbow: curve([[198, 0], [210, 0.55], [226, 1.0], [240, 1.0]]),
  birds: curve([[0, 0.05], [30, 0.15], [58, 1.0], [84, 0.7], [108, 0.0], [210, 0.0], [228, 0.35]]),
  villageLights: curve([[0, 0.0], [20, 0.18], [60, 0.55], [100, 1.0]]),
  bell: curve([[0, 0], [100, 0], [112, 0.8], [124, 1.0], [180, 0.4], [226, 0.7], [240, 0.0]]),

  // sun elevation in degrees: time-lapse style descent across the film
  sunElev: monotone([[0, 13.0], [60, 10.5], [110, 7.0], [140, 5.2], [180, 3.6], [220, 1.6], [240, 0.2]]),
  sunAzim: curve([[0, 255], [240, 264]]),
  sunDisc: curve([[0, 1], [80, 0.9], [110, 0.3], [140, 1.0], [240, 1.0]]),

  // post
  exposure: curve([[0, 0.62], [60, 0.70], [100, 0.92], [126, 1.0], [140, 0.85], [185, 0.80], [240, 0.90]]),
  bloom: curve([[0, 0.10], [100, 0.09], [140, 0.12], [200, 0.13], [240, 0.15]]),
  vignette: curve([[0, 0.38], [120, 0.42], [150, 0.36], [240, 0.4]]),
  saturation: curve([[0, 1.16], [30, 1.12], [90, 0.95], [140, 1.0], [200, 1.1], [240, 1.1]]),
  contrast: curve([[0, 1.05], [120, 1.15], [240, 1.08]]),

  subjectArm: curve([[0, 0], [139, 0], [151, 1.0], [171, 1.0], [182, 0]]),
  subjectHeadPitch: curve([[0, 0.0], [24, 0.05], [60, 0.18], [100, 0.28], [126, 0.1], [136, 0.7], [160, 0.85], [176, 0.4], [190, 0.1], [240, 0.05]]),
  subjectHeadYaw: curve([[0, 0.5], [18, 0.0], [40, -0.1], [190, 0.0], [196, 0.3], [212, 0.0], [240, 0]]),
  subjectYaw: curve([[0, -0.1], [30, -0.30], [100, -0.37], [186, -0.37], [212, -1.8], [226, -2.77], [240, -2.77]]),
  subjectLean: curve([[0, 0], [60, 0.1], [100, 0.4], [124, 0.9], [134, 0.2], [176, 0.0], [190, 0.5], [212, 0.2], [240, 0]]),
};

// sun/sky palette keyframes (times) -> [zenith, horizon, glow] colours (linear) and ambient / fog
const PAL = [
  // t,   zenith,            horizon,           glow,              sunColor,           ambTop,             ambBottom,          fog
  [0,    [0.05, 0.11, 0.27], [0.95, 0.63, 0.38], [1.0, 0.55, 0.22], [3.3, 2.25, 1.15], [0.24, 0.31, 0.52], [0.30, 0.22, 0.10], [0.82, 0.58, 0.40]],
  [50,   [0.045, 0.09, 0.22], [0.80, 0.55, 0.36], [1.0, 0.50, 0.20], [3.0, 1.95, 0.95], [0.19, 0.25, 0.42], [0.27, 0.20, 0.09], [0.66, 0.50, 0.38]],
  [95,   [0.03, 0.055, 0.10], [0.42, 0.42, 0.34], [0.95, 0.45, 0.18], [2.4, 1.40, 0.62], [0.10, 0.15, 0.17], [0.19, 0.15, 0.07], [0.34, 0.37, 0.32]],
  [125,  [0.025, 0.045, 0.085], [0.30, 0.30, 0.27], [0.90, 0.40, 0.15], [2.0, 1.05, 0.45], [0.07, 0.10, 0.14], [0.14, 0.11, 0.05], [0.25, 0.27, 0.25]],
  [145,  [0.04, 0.08, 0.20], [0.62, 0.37, 0.25], [1.0, 0.45, 0.16], [2.4, 1.00, 0.38], [0.11, 0.15, 0.27], [0.20, 0.13, 0.06], [0.30, 0.25, 0.22]],
  [185,  [0.05, 0.09, 0.22], [0.92, 0.44, 0.30], [1.0, 0.40, 0.18], [2.7, 1.05, 0.36], [0.16, 0.19, 0.33], [0.23, 0.14, 0.07], [0.60, 0.36, 0.28]],
  [215,  [0.035, 0.06, 0.16], [0.80, 0.33, 0.26], [1.0, 0.36, 0.16], [2.2, 0.80, 0.28], [0.13, 0.15, 0.28], [0.20, 0.12, 0.06], [0.55, 0.29, 0.25]],
  [240,  [0.015, 0.03, 0.09], [0.50, 0.22, 0.20], [0.9, 0.30, 0.15], [1.2, 0.45, 0.16], [0.07, 0.09, 0.19], [0.12, 0.08, 0.04], [0.30, 0.16, 0.16]],
];
const palSample = (t, col, out) => {
  let i = 0;
  while (i < PAL.length - 2 && t > PAL[i + 1][0]) i++;
  const a = PAL[i], b = PAL[i + 1];
  const u = clamp((t - a[0]) / (b[0] - a[0]), 0, 1), s = u * u * (3 - 2 * u);
  const ca = a[col], cb = b[col];
  return out.setRGB(lerp(ca[0], cb[0], s), lerp(ca[1], cb[1], s), lerp(ca[2], cb[2], s));
};
const fogDensity = curve([[0, 0.000075], [60, 0.00010], [100, 0.00018], [124, 0.00026], [140, 0.00014], [180, 0.00018], [215, 0.00015], [240, 0.00012]]);
const stars = curve([[0, 0], [190, 0], [225, 0.4], [240, 0.8]]);

// ---- lightning schedule ------------------------------------------------------------------------------
// Each event: { t, kind: 'cg'|'ic', amp, rel:[dx,dz] metres from the storm centre at time t, altitude, strokes, seed }
// Thunder follows its flash CLOSELY (cinematic time compression: real thunder from 6 km would arrive 17 s late and feel unrelated to the flash):
// delay = 0.18 s + up to 3 s, saturating with distance  ->  100 m: 0.3 s | 400 m: 0.7 s | 1 km: 1.4 s | 2 km: 2.0 s | 4 km: 2.7 s | 7 km: 3.1 s.
const thunderDelay = (dist) => 0.18 + 3.0 * (1 - Math.exp(-dist / 2000));
function buildEvents() {
  const rnd = mulberry32(90210);
  const ev = [];
  const add = (t, kind, amp, rel, extra = {}) => ev.push({ t, kind, amp, rel, altitude: 1250 + rnd() * 250, seed: Math.floor(rnd() * 1e6), strokes: extra.strokes || strokesFor(kind, amp, rnd), ...extra });
  // distant flickers in the anvil (silent-ish sheet lightning), from 10 s
  let t = 9;
  while (t < 124) {
    const rate = lerp(8.5, 2.6, clamp((t - 9) / 110, 0, 1));
    t += rate * (0.55 + 0.9 * rnd());
    const kind = rnd() < (t < 60 ? 0.2 : 0.35) ? 'cg' : 'ic';
    add(t, kind, (kind === 'cg' ? 0.9 : 0.6) * (0.6 + 0.8 * rnd()), [(rnd() - 0.5) * 3600, (rnd() - 0.5) * 3600]);
  }
  // hero strikes (hand-placed, approach)
  add(58.0, 'cg', 1.0, [-500, 0]);
  add(87.5, 'cg', 1.1, [-700, 300]);
  add(104.0, 'cg', 1.2, [-420, 520]);
  add(111.2, 'cg', 1.4, [-200, 150]);
  add(118.4, 'cg', 1.8, [-150, 120]);
  add(123.8, 'cg', 3.4, [-60, 40], { strokes: [[0, 0.07, 1], [0.13, 0.05, 0.8], [0.27, 0.09, 1.0], [0.55, 0.06, 0.6], [0.8, 0.04, 0.4]] }); // the big one right before the whiteout
  // inside the eye: crawling discharges around the wall (ic), every 2.5-5 s
  t = 130;
  while (t < 176) {
    t += 2.2 + rnd() * 3.2;
    const a = rnd() * Math.PI * 2, r = 70 + rnd() * 160;
    add(t, 'ic', 0.55 + rnd() * 0.8, [Math.cos(a) * r, Math.sin(a) * r], { altitude: 60 + rnd() * 700, eye: true });
  }
  // receding storm: occasional cloud-to-ground strikes on the departing wall
  const rec = [[184, 1.4, [-60, 250]], [192, 1.2, [100, 400]], [201, 1.1, [-150, 500]], [212, 1.0, [200, 600]], [221, 0.8, [100, 700]], [232, 0.7, [-100, 800]]]; // behind-the-wall strikes SSW of the departing storm
  for (const [tt, amp, rel] of rec) add(tt, rnd() < 0.8 ? 'cg' : 'ic', amp, rel);
  // anvil crawlers while it recedes
  for (let tt = 186; tt < 236; tt += 4 + rnd() * 6) add(tt, 'ic', 0.4 + rnd() * 0.4, [(rnd() - 0.5) * 1800, 300 + rnd() * 1800]);

  ev.sort((a, b) => a.t - b.t);
  // resolve
  const tmp = [0, 0];
  ev.forEach((e, i) => {
    e.id = i;
    const D = stormDist(e.t);
    stormTrackPoint(D, tmp);
    const x = tmp[0] + e.rel[0], z = tmp[1] + e.rel[1];
    const gy = terrainHeight(x, z);
    e.base = new THREE.Vector3(x, gy, z);
    e.top = new THREE.Vector3(x + (rnd() - 0.5) * 300, gy + e.altitude, z + (rnd() - 0.5) * 300);
    e.dist = Math.hypot(x - SUBJECT.x, gy - LANDMARK.subjectY, z - SUBJECT.z);
    e.center = e.kind === 'cg' ? e.top.clone().lerp(e.base, 0.2) : new THREE.Vector3(x, gy + e.altitude * (e.eye ? 1 : 2.2), z);
    e.sheetRadius = e.eye ? 260 : 600 + 900 * Math.min(1, e.amp / 2);
    e.life = e.strokes[e.strokes.length - 1][0] + e.strokes[e.strokes.length - 1][1] * 3 + 0.15;
    e.thunderT = e.t + thunderDelay(e.dist);
  });
  return ev;
}
function strokesFor(kind, amp, rnd) {
  const n = kind === 'cg' ? 2 + Math.floor(rnd() * 3) : 1 + Math.floor(rnd() * 3);
  const s = []; let tt = 0;
  for (let i = 0; i < n; i++) { s.push([tt, 0.04 + rnd() * 0.05, (i === 0 ? 1 : 0.5 + rnd() * 0.5)]); tt += 0.06 + rnd() * 0.16; }
  return s;
}
function strokeEnv(tau, dur) {
  if (tau < 0) return 0;
  if (tau < 0.012) return tau / 0.012;
  const x = (tau - 0.012) / (dur * 0.5);
  return x > 6 ? 0 : Math.exp(-x);
}
export function eventFlash(e, t) {
  const tau = t - e.t;
  if (tau < 0 || tau > e.life) return 0;
  let f = 0;
  for (const [dt, dur, a] of e.strokes) f += a * strokeEnv(tau - dt, dur);
  return f * e.amp;
}

// ---------------------------------------------------------------------------------------------------------
export function createTimeline() {
  const events = buildEvents();

  // wind phase table (integral of wind speed) for travelling gust fronts
  const STEP = 0.1, N = Math.ceil(DURATION / STEP) + 2;
  const phaseTab = new Float32Array(N);
  for (let i = 1; i < N; i++) phaseTab[i] = phaseTab[i - 1] + K.windSpeed((i - 0.5) * STEP) * STEP * 0.9;
  const windPhase = (t) => { const f = clamp(t, 0, DURATION) / STEP, i = Math.floor(f); return phaseTab[i] + (phaseTab[Math.min(N - 1, i + 1)] - phaseTab[i]) * (f - i); };

  const tmpCol = new THREE.Color();
  const v2 = [0, 0];
  const shakeKick = (t) => {
    // camera kicks from nearby strokes
    let k = 0;
    for (const e of events) {
      if (e.dist > 2500) continue;
      const tt = Math.max(e.t, e.thunderT);
      if (t < tt || t > tt + 1.4) continue;
      k += (e.amp * 700 / (e.dist + 250)) * Math.exp(-(t - tt) * 3.2);
    }
    return Math.min(k, 1.5);
  };

  function evaluate(t, s) {
    t = clamp(t, 0, DURATION);
    s.dt = t - s.t; s.t = t; s.duration = DURATION;
    s.act = t < ACTS[1] ? 0 : t < ACTS[2] ? 1 : t < ACTS[3] ? 2 : 3;
    s.actT = (t - ACTS[s.act]) / (ACTS[s.act + 1] - ACTS[s.act]);

    // ---- storm kinematics
    const D = stormDist(t);
    s.storm.dist = D;
    stormTrackPoint(D, v2);
    const f = s.storm.funnel;
    // gentle meander of the axis (stays on the track on average so the eye passes the subject)
    const wob = Math.min(1, Math.abs(D) / 400);
    const mx = v2[0] + noise1(t * 0.21) * 16 * wob, mz = v2[1] + noise1(t * 0.17 + 9) * 16 * wob;
    f.pos.set(mx, terrainHeight(mx, mz), mz);
    s.storm.center.set(v2[0], terrainHeight(v2[0], v2[1]), v2[1]);
    s.storm.heading.set(STORM.travel.x, 0, STORM.travel.z);
    s.storm.intensity = K.intensity(t); s.storm.growth = K.growth(t); s.storm.decay = K.decay(t);
    f.touch = K.touch(t);
    f.width = f.touch > 0.5 ? K.width(t) : 18;
    f.eyeR = f.width * K.eyeFrac(t);
    f.height = K.height(t);
    f.spin = K.spin(t); f.rope = K.rope(t); f.debris = K.debris(t); f.vmax = K.vmax(t);
    const ll = K.leanLen(t);
    f.lean.set(STORM.travel.x * -ll * 0.35 + noise1(t * 0.13) * 30, STORM.travel.z * -ll * 0.35 + noise1(t * 0.11 + 4) * 30); // top trails behind the base
    // how deep the subject is inside the eye
    const r = Math.hypot(f.pos.x - SUBJECT.x, f.pos.z - SUBJECT.z);
    const eyeAmt = f.touch > 0.9 ? 1 - smoothstep(0.55, 1.35, r / Math.max(f.eyeR, 1)) : 0;
    s.storm.eye.amount = eyeAmt;
    s.storm.eye.radius = f.eyeR;
    s.storm.rain.here = K.rainHere(t) * (1 - 0.97 * eyeAmt);
    s.storm.rain.far = K.rainFar(t);
    s.storm.rain.slant.set(s.wind.dir.x * 6, s.wind.dir.z * 6);
    s.storm.hail = 0;
    s.ground.wet = K.wet(t);
    s.ground.lodge = smoothstep(120, 150, t);
    s.rainbow = K.rainbow(t);
    s.birds = K.birds(t);
    s.villageLights = K.villageLights(t);
    s.windmillSpeed = 0.25 + 0.06 * K.windSpeed(t) + (t > 100 && t < 180 ? 1.2 : 0);
    s.bell = K.bell(t);

    // ---- wind (inflow toward the storm while it approaches, outflow after)
    const ax = -STORM.travel.x, az = -STORM.travel.z; // unit vector subject -> storm origin side (NNE)
    const inflow = 1 - smoothstep(168, 196, t);
    const outAng = lerp(0, 1, smoothstep(196, 232, t));
    const dxIn = ax, dzIn = az, dxOut = STORM.travel.x, dzOut = STORM.travel.z;
    let wx = lerp(dxOut, dxIn, inflow), wz = lerp(dzOut, dzIn, inflow);
    const rotA = outAng * 0.9; // veers west as it calms
    const cx = wx * Math.cos(rotA) - wz * Math.sin(rotA), cz = wx * Math.sin(rotA) + wz * Math.cos(rotA);
    const l = Math.hypot(cx, cz) || 1;
    s.wind.dir.set(cx / l, 0, cz / l);
    s.wind.speed = K.windSpeed(t);
    s.wind.gust = K.windGust(t);
    s.wind.turb = K.windTurb(t);
    s.wind.phase = windPhase(t);

    // ---- sun / sky / atmosphere
    const elev = K.sunElev(t) * DEG, az0 = (K.sunAzim(t)) * DEG;
    s.sun.elev = elev; s.sun.azim = az0;
    s.sun.dir.set(Math.sin(az0) * Math.cos(elev), Math.sin(elev), -Math.cos(az0) * Math.cos(elev)).normalize();
    s.sun.disc = K.sunDisc(t);
    palSample(t, 4, s.sun.color);
    palSample(t, 1, s.sky.zenith); palSample(t, 2, s.sky.horizon); palSample(t, 3, s.sky.glow);
    palSample(t, 5, s.amb.top); palSample(t, 6, s.amb.bottom); palSample(t, 7, s.fog.color);
    s.sky.stars = stars(t);
    s.amb.intensity = 1.0;
    s.fog.density = fogDensity(t);
    s.fog.heightFalloff = 1 / 700;

    // ---- lightning
    const L = s.lightning;
    L.active.length = 0; L.sheet.length = 0;
    let flash = 0, best = 0;
    for (const e of events) {
      if (t < e.t - 0.05 || t > e.t + e.life) continue;
      const fe = eventFlash(e, t);
      if (fe <= 0.001) continue;
      const prox = clamp(Math.pow(1100 / (e.dist + 350), 1.25), 0.02, 4.0);
      const contrib = fe * prox * (e.kind === 'cg' ? 1.0 : 0.55);
      flash += contrib;
      if (contrib > best) { best = contrib; L.dir.set(e.center.x - SUBJECT.x, e.center.y - LANDMARK.subjectY, e.center.z - SUBJECT.z).normalize(); }
      if (L.active.length < 4 && e.kind === 'cg') L.active.push({ id: e.id, kind: e.kind, age: t - e.t, life: e.life, amp: e.amp * fe, seed: e.seed, base: e.base, top: e.top, strokes: e.strokes, env: fe });
      if (L.sheet.length < 3) L.sheet.push({ pos: e.center, radius: e.sheetRadius, amp: e.amp * fe });
    }
    L.flash = Math.min(flash, 5);
    if (best === 0) L.dir.set(0, 1, 0);
    L.color.setRGB(0.72, 0.82, 1.0);

    // ---- subject
    const sj = s.subject;
    sj.pos.set(SUBJECT.x, LANDMARK.subjectY, SUBJECT.z);
    sj.yaw = K.subjectYaw(t);
    sj.headYaw = K.subjectHeadYaw(t);
    sj.headPitch = K.subjectHeadPitch(t);
    sj.armRaise = K.subjectArm(t);
    sj.hood = 0;
    sj.lean = K.subjectLean(t);
    sj.breath = Math.sin(t * 1.3);

    // ---- post
    const p = s.post;
    p.exposure = K.exposure(t);
    p.bloom = K.bloom(t);
    p.vignette = K.vignette(t);
    p.saturation = K.saturation(t);
    p.contrast = K.contrast(t);
    p.grain = 0.045;
    p.aberration = 0.18;
    p.shadowTint.setRGB(0.90, 1.0, 1.10);
    p.highlightTint.setRGB(1.10, 1.0, 0.88);
    p.lensDirt = 0.8;
    // fades: in at the start, out at the end
    p.fade = Math.max(1 - smoothstep(0, 3.2, t), smoothstep(DURATION - 5, DURATION - 0.2, t));
    // lightning white-out (only for the huge strikes)
    p.whiteout = clamp((L.flash - 2.2) * 0.12, 0, 0.55);

    // ---- audio hints
    s.audio.intensity = clamp(smoothstep(30, 120, t) * (1 - eyeAmt * 0.85) * (1 - smoothstep(176, 215, t) * 0.8), 0, 1);
    s.audio.calm = clamp(1 - smoothstep(20, 80, t) + eyeAmt + smoothstep(205, 235, t), 0, 1);

    // ---- captions
    const cap = s.captions; cap.length = 0;
    const win = (id, text, a, b, fi = 1.2, fo = 1.5) => { const al = smoothstep(a, a + fi, t) * (1 - smoothstep(b - fo, b, t)); if (al > 0.001) cap.push({ id, text, alpha: al }); };
    win('title', 'THE EYE', 4.0, 11.5, 2.0, 2.4);
    win('sub', 'a bystander · a storm', 5.2, 11.5, 2.0, 2.4);
    win('c2', 'II · THE WALL', 47, 52.5);
    win('c3', 'III · THE EYE', 132, 138.5);
    win('c4', 'IV · THE PASSING', 183, 189);
    win('end', 'It passes. The stillness stays.', 224, 236.5, 2.5, 2.5);

    // ---- camera (shots.js writes s.cam, incl. shake)
    evalCamera(t, s, shakeKick(t));
    return s;
  }

  // swath table for lodgeAt(): sampled (D, t, width, eyeR) rows, increasing t
  const swath = [];
  for (let tt = 94; tt <= 236; tt += 3.6) swath.push([stormDist(tt), tt, K.width(Math.max(tt, 96)) * (K.touch(tt) > 0.5 ? 1 : 0.3), K.width(Math.max(tt, 96)) * K.eyeFrac(tt)]);
  return { duration: DURATION, events, evaluate, stormDist, SHOTS, swath };
}
