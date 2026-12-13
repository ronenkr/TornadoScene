// ====================================================================================================================
// THE EYE - STORM SOUND DESIGN  (layer: thunder, the tornado, the wall, the eye, the passing)
//
//   const L = new StormSfx(engine);  await L.init();  L.start(tFilm);  L.schedule(a, b);  L.control(state, tFilm);  L.stop();
//   (the standard Layer interface of src/audio/engine.js; SfxLayer imports + drives it.  Discrete events -> engine.buses.sfx,
//    the continuous roar / hush / sub-bass -> engine.buses.amb, reverb through engine.sends.{open,hall,cathedral}.)
//
// WHAT IT DOES
//   1. THUNDER  - one sound per timeline.events entry at e.thunderT.  Near cg strikes: electrical sizzle -> crack (sharp
//      broadband N-wave + ripping) -> boom (35-60 Hz sub body, saturated) -> rolling tail, re-strikes follow e.strokes, all
//      HRTF-spatialised at the bolt (base / mid-channel).  Far strikes: boom head + soft rolls whose low-pass falls with
//      distance (air absorption) + a delayed reflection from the opposite side.  'ic' = long continuous crackle + rumble,
//      eye 'ic' = delicate fizz in the cathedral.  The huge strike (amp >= 2.5): massive crack, sub boom, 6-9 kHz ringing,
//      temporary threshold shift (our own roar closes down for ~3 s) and engine.setDuck for music + ambience.
//   2. THE TORNADO - six decorrelated HRTF sources on a ring around state.storm.funnel.pos (radius ~ eye wall, rotating with the
//      vortex).  Level = f(distance to the axis) x activity(vmax), absorption low-pass per source from its own distance, pitch
//      follows vmax (the roar falls in pitch as the vortex dies).  Plus a non-spatial 'immersion' bed that is only on while the
//      listener is inside the wall (126-134 s: wall of sound), sub-bass pressure, the rope's thin whine (t > 196).
//   3. THE EYE (state.storm.eye.amount): ring muffled to ~400 Hz and ~25 dB down (still circling: the sources rotate), airy hush,
//      20-40 Hz pressure throb, eardrum thump at the entry / surge at the exit, creaks of circling debris, fizzing lightning.
//   4. DEBRIS - deterministic slot generator (200 ms slots, hash-seeded): crashes, snaps, rattles, whooshes (moving sources),
//      tree rips, far crashes, creaks / groans; rates follow activity, wall immersion and eye amount.
//
// All buffers are synthesised at init() (yielding), everything else is AudioParam automation: deterministic, seekable, offline-safe.
// Calibration constants: MIX below.  Test hook: StormSfx.mask = { ring, bed, sub, hush, whine, thunder, debris, eyefx } (1/0).
// ====================================================================================================================
import { clamp, lerp, dbToGain, mulberry32, makePanner, noiseBuffer } from './util.js';

const TAU = Math.PI * 2;
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const hash32 = (a) => { a = Math.imul(a ^ (a >>> 16), 0x85EBCA6B); a = Math.imul(a ^ (a >>> 13), 0xC2B2AE35); return (a ^ (a >>> 16)) >>> 0; };
const h01 = (a, b = 0, c = 0) => hash32((Math.imul(a | 0, 0x9E3779B1) ^ Math.imul(b | 0, 0x85EBCA6B) ^ Math.imul(c | 0, 0xC2B2AE35)) | 0) / 4294967296;
const lognorm = (r, s) => Math.exp((r() + r() + r() - 1.5) * 1.15 * s);
/** piecewise-linear table T=[[x,y],...] sampled at log(x) */
function tabLog(T, x) {
  const lx = Math.log(Math.max(x, 1e-3));
  if (lx <= Math.log(T[0][0])) return T[0][1];
  for (let i = 1; i < T.length; i++) {
    const l1 = Math.log(T[i][0]);
    if (lx <= l1) { const l0 = Math.log(T[i - 1][0]); return T[i - 1][1] + (T[i][1] - T[i - 1][1]) * (lx - l0) / (l1 - l0); }
  }
  return T[T.length - 1][1];
}

// --------------------------------------------------------------------------------------------------------------------
// calibration (dBFS unless noted).  Ring/bed levels are RMS at the listener of THIS layer alone.
// --------------------------------------------------------------------------------------------------------------------
const MIX = {
  ringDb: -16.5,       // spatial roar total RMS at its peak (listener at the wall, t ~ 130)
  bedLowDb: -20, bedHiDb: -29,   // immersion bed (listener inside the wall): low / mid-high path RMS
  subRoarDb: -33, subThrobDb: -37, hushDb: -48, whineDb: -47,
  eyeDipDb: -28,       // how far the ring sinks in the calm eye
  thunderDb: -3.0,     // crack peak for amp 1 at 250 m
  heroDb: 0.0, farBoostDb: 8.0,   // director: +8 dB for thunder from > ~3 km (all flashes of Acts I-II) so every flash is answered by an audible rumble (see timeline.js thunderDelay)
  debrisDb: 0,         // global trim of the debris class levels
};
// level of the ring vs horizontal distance to the vortex axis (dB re peak): the far end is lifted a little ("audible from t ~ 80")
const RING_DB = [[30, 1.0], [125, 0], [240, -2], [440, -5.5], [708, -9], [1060, -13.5], [1465, -17.5], [1900, -20.5], [2300, -22], [2715, -23],
  [3100, -24.5], [3650, -26], [4400, -28], [6000, -33], [9000, -41]];

// --------------------------------------------------------------------------------------------------------------------
// tiny DSP kit (double precision state, used only at init)
// --------------------------------------------------------------------------------------------------------------------
class BQ {
  constructor(type, fc, Q, sr) { this.sr = sr; this.type = type; this.Q = Q; this.x1 = this.x2 = this.y1 = this.y2 = 0; this.set(fc); }
  set(fc) {
    const sr = this.sr, w = TAU * Math.min(fc, sr * 0.45) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * this.Q), a0 = 1 + al;
    let b0, b1, b2;
    if (this.type === 'lp') { b1 = 1 - c; b0 = b2 = b1 / 2; } else if (this.type === 'hp') { b1 = -(1 + c); b0 = b2 = -b1 / 2; } else { b0 = al; b1 = 0; b2 = -al; }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = -2 * c / a0; this.a2 = (1 - al) / a0;
  }
  p(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; return y;
  }
}
class Pink {
  constructor(r) { this.r = r; this.b0 = this.b1 = this.b2 = this.b3 = this.b4 = this.b5 = this.b6 = 0; }
  n() {
    const w = this.r() * 2 - 1;
    this.b0 = 0.99886 * this.b0 + w * 0.0555179; this.b1 = 0.99332 * this.b1 + w * 0.0750759; this.b2 = 0.969 * this.b2 + w * 0.153852;
    this.b3 = 0.8665 * this.b3 + w * 0.3104856; this.b4 = 0.55 * this.b4 + w * 0.5329522; this.b5 = -0.7616 * this.b5 - w * 0.016898;
    const v = this.b0 + this.b1 + this.b2 + this.b3 + this.b4 + this.b5 + this.b6 + w * 0.5362; this.b6 = w * 0.115926; return v * 0.15;
  }
}
class Brown { constructor(r) { this.r = r; this.y = 0; } n() { this.y = this.y * 0.9985 + (this.r() * 2 - 1) * 0.05; return this.y; } }

/** scale a (or a[from,to)) to unit RMS; returns the factor */
function unit(a, from = 0, to = a.length) {
  let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i];
  const k = 1 / Math.sqrt(s / Math.max(1, to - from) + 1e-20); for (let i = 0; i < a.length; i++) a[i] *= k; return k;
}
function scaleTo(a, rms, peakMax = 0.98) {
  unit(a); let pk = 0; for (let i = 0; i < a.length; i++) { const v = a[i] < 0 ? -a[i] : a[i]; if (v > pk) pk = v; }
  const k = pk * rms > peakMax ? peakMax / pk : rms;
  for (let i = 0; i < a.length; i++) a[i] *= k;
}
function peakNorm(a, pk) { let m = 0; for (let i = 0; i < a.length; i++) { const v = a[i] < 0 ? -a[i] : a[i]; if (v > m) m = v; } const k = pk / (m + 1e-12); for (let i = 0; i < a.length; i++) a[i] *= k; }
function fadeOut(a, sr, sec) { const m = Math.min(a.length >> 1, Math.round(sec * sr)); for (let i = 0; i < m; i++) { const f = Math.cos(((i + 1) / m) * Math.PI * 0.5); a[a.length - m + i] *= f * f; } }
function fadeIn(a, sr, sec) { const m = Math.min(a.length >> 1, Math.round(sec * sr)); for (let i = 0; i < m; i++) { const f = Math.sin(((i + 0.5) / m) * Math.PI * 0.5); a[i] *= f * f; } }
const bpGain = (fc, Q, sr) => Math.sqrt(sr / (Math.PI * fc / Q));      // compensates the narrow band so noise through bp(fc,Q) has ~unit RMS

/** band-limited noise around f0 (low-rate filter, linearly interpolated), unit RMS: used as slow AM / FM control signals */
function modSignal(n, sr, f0, Q, r) {
  const cr = Math.max(60, f0 * 20), m = Math.ceil(n * cr / sr) + 4, a = new Float32Array(m), f = new BQ('bp', f0, Q, cr);
  for (let i = -Math.ceil(cr * 4 / f0); i < m; i++) { const v = f.p(r() * 2 - 1); if (i >= 0) a[i] = v; }
  let s = 0; for (let i = 0; i < m; i++) s += a[i] * a[i];
  const k = 1 / Math.sqrt(s / m + 1e-20), out = new Float32Array(n), step = cr / sr;
  for (let i = 0; i < n; i++) { const p = i * step, j = p | 0, fr = p - j; out[i] = (a[j] * (1 - fr) + a[j + 1] * fr) * k; }
  return out;
}
/** add a smooth burst (sin^2 attack, exponential decay) to an envelope array */
function addBurst(env, sr, t0, a, att, tau) {
  const i0 = Math.round(t0 * sr), na = Math.max(1, Math.round(att * sr)), nd = Math.round(tau * 6 * sr), n = env.length, dec = Math.exp(-1 / (tau * sr));
  let e = 1;
  for (let j = 0; j < na + nd; j++) {
    const i = i0 + j; if (i >= n) break; if (i < 0) continue;
    let s; if (j < na) { const x = Math.sin(0.5 * Math.PI * j / na); s = x * x; } else { s = e; e *= dec; }
    env[i] += a * s;
  }
}
/** loop fold: crossfade the tail into the head so the wrap is sample-continuous; normalise to rms */
function foldLoop(tmp, n, m, rms) {
  const out = new Float32Array(n);
  for (let i = 0; i < m; i++) { const a = ((i + 0.5) / m) * Math.PI * 0.5; out[i] = tmp[i] * Math.sin(a) + tmp[n + i] * Math.cos(a); }
  for (let i = m; i < n; i++) out[i] = tmp[i];
  unit(out); const c = 0.7;                                   // gentle tanh limiting: peaks of the AM'd noise would otherwise cap the RMS
  for (let i = 0; i < n; i++) out[i] = c * Math.tanh(out[i] * rms / c);
  unit(out); for (let i = 0; i < n; i++) out[i] *= rms;
  return out;
}

// --------------------------------------------------------------------------------------------------------------------
// synthesis: the tornado roar (seamless loops)
//   low   : brown noise, 2x low-pass ~85-120 Hz, 6-12 Hz "sub flutter" AM + slow rotation AM
//   growl : pink noise 80-420/700 Hz, 4-5 Hz chop + swell
//   rush  : white noise band 500-4200 Hz (jet hiss), swell AM
//   grit  : sparse debris ticks (resonant clicks around 2.3 kHz)
// --------------------------------------------------------------------------------------------------------------------
const ROAR = [
  { low: 1.0, growl: 0.62, rush: 0.16, grit: 0.10, lowFc: 85, growlFc: 420, flutter: 0.46, chop: 0.38, rotAm: 0.30, gritRate: 14 },
  { low: 0.8, growl: 0.90, rush: 0.24, grit: 0.14, lowFc: 105, growlFc: 560, flutter: 0.42, chop: 0.45, rotAm: 0.35, gritRate: 22 },
  { low: 0.7, growl: 0.70, rush: 0.42, grit: 0.20, lowFc: 120, growlFc: 700, flutter: 0.38, chop: 0.40, rotAm: 0.30, gritRate: 30 },
];
const cl = (x) => (x < -2 ? -2 : x > 2 ? 2 : x);
function synthRoar(sr, sec, seed, P) {
  const n = Math.round(sec * sr), m = Math.round(0.5 * sr), tot = n + m, warm = Math.round(0.35 * sr), r = mulberry32(seed);
  const rot = modSignal(tot, sr, 0.17, 0.9, r), swell = modSignal(tot, sr, 0.6, 0.9, r), chop = modSignal(tot, sr, 4.4, 0.8, r);
  const flut = modSignal(tot, sr, 8.4, 1.0, r), flut2 = modSignal(tot, sr, 11.8, 1.3, r);
  const low = new Float32Array(tot), gro = new Float32Array(tot), rus = new Float32Array(tot), grit = new Float32Array(tot);
  const br = new Brown(r), pk = new Pink(r);
  const l1 = new BQ('lp', P.lowFc, 0.62, sr), l2 = new BQ('lp', P.lowFc * 1.4, 0.55, sr), lh = new BQ('hp', 24, 0.7, sr);
  const g1 = new BQ('lp', P.growlFc, 0.6, sr), g2 = new BQ('hp', 80, 0.7, sr), g3 = new BQ('lp', P.growlFc * 1.8, 0.5, sr);
  const r1 = new BQ('bp', 1500, 0.55, sr), r2 = new BQ('lp', 4200, 0.6, sr), r3 = new BQ('hp', 520, 0.7, sr);
  const gb = new BQ('bp', 2300, 1.4, sr), gh = new BQ('hp', 900, 0.7, sr), gp = P.gritRate / sr;
  for (let i = -warm; i < tot; i++) {
    const v = lh.p(l2.p(l1.p(br.n()))), w = g3.p(g2.p(g1.p(pk.n()))), u = r3.p(r2.p(r1.p(r() * 2 - 1)));
    let x = 0; if (r() < gp) x = (r() < 0.5 ? -1 : 1) * Math.min(3, lognorm(r, 1.0));
    const c = gh.p(gb.p(x));
    if (i < 0) continue;
    const ro = Math.max(0.3, 1 + P.rotAm * cl(rot[i]));
    low[i] = v * Math.max(0.1, 1 + P.flutter * cl(flut[i]) + 0.4 * P.flutter * cl(flut2[i])) * ro;
    gro[i] = w * Math.max(0.1, 1 + P.chop * cl(chop[i])) * Math.max(0.3, 1 + 0.35 * cl(swell[i])) * ro;
    rus[i] = u * Math.max(0.1, 1 + 0.55 * cl(swell[i])) * ro;
    grit[i] = c * Math.max(0.1, 1 + 0.6 * cl(rot[i]));
  }
  unit(low); unit(gro); unit(rus); unit(grit);
  const tmp = new Float32Array(tot);
  for (let i = 0; i < tot; i++) tmp[i] = P.low * low[i] + P.growl * gro[i] + P.rush * rus[i] + P.grit * grit[i];
  return foldLoop(tmp, n, m, 0.2);
}
/** airy hush for the eye: very soft pink noise with slow breathing, loopable, mono */
function synthHush(sr, sec, seed) {
  const n = Math.round(sec * sr), m = Math.round(0.6 * sr), tot = n + m, r = mulberry32(seed), pk = new Pink(r);
  const br = modSignal(tot, sr, 0.11, 0.9, r), hp = new BQ('hp', 140, 0.7, sr), lp = new BQ('lp', 2600, 0.6, sr), lp2 = new BQ('lp', 1500, 0.6, sr);
  const tmp = new Float32Array(tot);
  for (let i = -6000; i < tot; i++) { const v = lp2.p(lp.p(hp.p(pk.n()))); if (i >= 0) tmp[i] = v * Math.max(0.3, 1 + 0.35 * br[i]); }
  return foldLoop(tmp, n, m, 0.2);
}

// --------------------------------------------------------------------------------------------------------------------
// synthesis: thunder building blocks
// --------------------------------------------------------------------------------------------------------------------
/** the crack: N-wave snap + ripping click train + mid body + a short thump.  peak 0.95, 1.3 s */
function synthCrack(sr, seed, o = {}) {
  const n = Math.round((o.len ?? 1.3) * sr), out = new Float32Array(n), r = mulberry32(seed), W = () => r() * 2 - 1;
  const hp = new BQ('hp', 450, 0.7, sr), b1 = new BQ('bp', 2400, 0.7, sr), b2 = new BQ('bp', 900, 1.1, sr), l1 = new BQ('lp', 330, 0.7, sr), l2 = new BQ('lp', 360, 0.7, sr);
  const cb = new BQ('bp', 3100, 0.9, sr), ch = new BQ('hp', 800, 0.7, sr), cb2 = new BQ('bp', 5200, 1.2, sr);
  const g1 = bpGain(2400, 0.7, sr) * 0.55, g2 = bpGain(900, 1.1, sr) * 0.5, snap = o.snap ?? 1, rip = o.rip ?? 1, thump = o.thump ?? 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    let y = snap * hp.p(W()) * (1 - Math.exp(-t / 0.00035)) * Math.exp(-t / 0.010);
    y += snap * 0.9 * g1 * b1.p(W()) * (1 - Math.exp(-t / 0.0008)) * Math.exp(-t / 0.045);
    y += 0.8 * g2 * b2.p(W()) * (1 - Math.exp(-t / 0.002)) * Math.exp(-t / 0.16);
    y += thump * 1.3 * l2.p(l1.p(W())) * 3 * (1 - Math.exp(-t / 0.0015)) * Math.exp(-t / 0.075);
    let x = 0; if (r() < (40 + 900 * Math.exp(-t / 0.11)) / sr) x = (r() < 0.5 ? -1 : 1) * lognorm(r, 1.1);
    y += rip * 2.2 * (ch.p(cb.p(x)) + 0.7 * cb2.p(x)) * Math.exp(-t / 0.20);
    out[i] = y;
  }
  peakNorm(out, 0.95); fadeOut(out, sr, 0.08); return out;
}
/** the boom: low-passed rumble + pitched-down sub (36-62 Hz) + octave, tanh-saturated so it speaks on small speakers.  3.6 s */
function synthBoom(sr, seed, o = {}) {
  const n = Math.round((o.len ?? 3.6) * sr), out = new Float32Array(n), body = new Float32Array(n), r = mulberry32(seed);
  const br = new Brown(r), fc = o.fc ?? 140, l1 = new BQ('lp', fc, 0.7, sr), l2 = new BQ('lp', fc * 1.2, 0.6, sr), hp = new BQ('hp', 22, 0.7, sr), mb = new BQ('bp', 260, 0.8, sr);
  for (let i = 0; i < n; i++) body[i] = hp.p(l2.p(l1.p(br.n())));
  unit(body);
  const gm = bpGain(260, 0.8, sr) * 0.3; let ph1 = 0, ph2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, env = (1 - Math.exp(-t / 0.014)) * (0.7 * Math.exp(-t / 0.42) + 0.3 * Math.exp(-t / 1.9));
    const f1 = (o.f0 ?? 36) + 26 * Math.exp(-t / 0.32); ph1 += TAU * f1 / sr; ph2 += TAU * 2 * f1 / sr;
    const sub = Math.sin(ph1) * Math.exp(-t / 0.62) * (1 - Math.exp(-t / 0.018)) + 0.4 * Math.sin(ph2) * Math.exp(-t / 0.33) * (1 - Math.exp(-t / 0.012));
    const mid = gm * mb.p(r() * 2 - 1) * Math.exp(-t / 0.12) * (1 - Math.exp(-t / 0.004));
    out[i] = Math.tanh(0.8 * (body[i] * env * 0.75 + sub * 1.0 + mid));
  }
  peakNorm(out, 0.95); fadeOut(out, sr, 0.25); return out;
}
/** rolling thunder: noise whose amplitude is a sum of random bursts (density decays) -> multi-peak "rolls".  RMS-normalised. */
function synthRoll(sr, seed, o) {
  const len = o.len, n = Math.round(len * sr), r = mulberry32(seed), e1 = new Float32Array(n), e2 = new Float32Array(n);
  let t = o.delay ?? 0.05, guard = 0;
  while (t < len - 0.4 && guard++ < 600) {
    const u = t / len;
    t += -Math.log(1 - r()) / (o.rate0 + (o.rate1 - o.rate0) * Math.pow(u, 0.55)) + 0.04;
    if (t >= len - 0.3) break;
    const a = lognorm(r, 0.6) * Math.exp(-t / o.tauBig), tau = (o.tau0 + (o.tau1 - o.tau0) * u) * (0.55 + 0.9 * r());
    addBurst(e1, sr, t, a, 0.04 + 0.22 * r(), tau);
    if (o.mid > 0 && r() < 0.65) addBurst(e2, sr, t - 0.03, a * (0.4 + r()), 0.02 + 0.07 * r(), tau * 0.5);
  }
  addBurst(e1, sr, o.delay ?? 0.05, o.head ?? 1.0, o.att ?? 0.12, o.tauHead ?? 0.9);
  const br = new Brown(r), pk = new Pink(r), l1 = new BQ('lp', o.fc0, 0.7, sr), l2 = new BQ('lp', o.fc0 * 1.25, 0.6, sr), hp = new BQ('hp', 20, 0.7, sr);
  const mb = new BQ('bp', 330, 0.7, sr), ml = new BQ('lp', 900, 0.7, sr), low = new Float32Array(n), mid = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if ((i & 127) === 0) { const fc = o.fc0 * Math.pow(o.fc1 / o.fc0, i / n); l1.set(fc); l2.set(fc * 1.25); }
    low[i] = hp.p(l2.p(l1.p(br.n()))); mid[i] = ml.p(mb.p(pk.n()));
  }
  unit(low); unit(mid);
  const cg = o.crack || 0, gb = new BQ('bp', 2600, 1.1, sr), gh = new BQ('hp', 1100, 0.7, sr), out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let x = 0; if (cg > 0 && r() < (cg * 60 / sr) * Math.min(1.5, e1[i])) x = (r() < 0.5 ? -1 : 1) * lognorm(r, 1.0);
    const c = cg > 0 ? gh.p(gb.p(x)) : 0;
    out[i] = low[i] * e1[i] + (o.mid || 0) * mid[i] * e2[i] + cg * 0.7 * c * Math.min(1, e1[i]);
  }
  fadeIn(out, sr, 0.03); fadeOut(out, sr, Math.min(1.2, len * 0.15)); scaleTo(out, o.rms ?? 0.14); return out;
}
/** electrical sizzle before a close strike: ticks of rising density / level (0.42 s) */
function synthSizzle(sr, seed) {
  const n = Math.round(0.42 * sr), out = new Float32Array(n), r = mulberry32(seed), b = new BQ('bp', 4200, 0.9, sr), h = new BQ('hp', 1500, 0.7, sr), c = new BQ('bp', 2300, 1.5, sr);
  for (let i = 0; i < n; i++) {
    const u = i / n; let x = 0;
    if (r() < (120 + 1800 * u * u) / sr) x = (r() < 0.5 ? -1 : 1) * Math.min(2.2, lognorm(r, 0.9));
    out[i] = (h.p(b.p(x)) + 0.8 * c.p(x)) * (0.25 + 0.75 * Math.pow(u, 1.1)) + 0.01 * u * (r() * 2 - 1);
  }
  peakNorm(out, 0.9); fadeOut(out, sr, 0.006); return out;
}
/** crawling-lightning fizz: gated bursts of fine ticks (1.8 s) */
function synthFizz(sr, seed) {
  const n = Math.round(1.8 * sr), out = new Float32Array(n), r = mulberry32(seed), h = new BQ('hp', 2200, 0.7, sr), b = new BQ('bp', 5600, 1.1, sr), l = new BQ('lp', 9000, 0.7, sr);
  let on = true, left = Math.round((0.05 + 0.2 * r()) * sr);
  for (let i = 0; i < n; i++) {
    if (--left <= 0) { on = !on; left = Math.round((on ? 0.04 + 0.22 * r() : 0.03 + 0.28 * r()) * sr); }
    const u = i / n, env = Math.pow(Math.sin(Math.PI * u), 0.8);
    let x = 0; if (on && r() < (50 + 260 * r() * (1 - u)) / sr) x = (r() < 0.5 ? -1 : 1) * lognorm(r, 1.0);
    out[i] = l.p(h.p(x) + 0.8 * b.p(x)) * env;
  }
  peakNorm(out, 0.85); fadeOut(out, sr, 0.15); return out;
}

// --------------------------------------------------------------------------------------------------------------------
// synthesis: debris (all mono one-shots, peak ~0.8)
// --------------------------------------------------------------------------------------------------------------------
/** wood creak: stick-slip pulse train (25-70 Hz) through gliding formant resonators, irregular slip phases */
function synthCreak(sr, seed, o) {
  const n = Math.round(o.len * sr), r = mulberry32(seed), out = new Float32Array(n);
  const A = new BQ('bp', o.f1, o.q1 ?? 6, sr), B = new BQ('bp', o.f2, 5, sr), C = new BQ('bp', o.f3 ?? o.f2 * 2.1, 4, sr);
  const p1 = r() * TAU, p2 = r() * TAU, p3 = r() * TAU; let ph = r(), gate = 1, gs = 0, gl = 0, rm = 1;
  for (let i = 0; i < n; i++) {
    const t = i / sr, u = t / o.len;
    if (--gl <= 0) { gate = r() < 0.22 ? 0.12 : 0.35 + 0.65 * r(); rm = 0.65 + 0.7 * r(); gl = Math.round((0.04 + 0.2 * r()) * sr); }
    gs += (gate - gs) * 0.0016;
    if ((i & 63) === 0) { const m = 1 + 0.16 * Math.sin(TAU * 0.6 * t + p1); A.set(o.f1 * m); B.set(o.f2 * m * (1 + 0.05 * Math.sin(TAU * 1.3 * t + p2))); }
    const rate = o.rate * rm * (1 + 0.28 * Math.sin(TAU * 0.8 * t + p1) + 0.2 * Math.sin(TAU * 2.1 * t + p2) + 0.15 * (r() - 0.5)) * (1 - 0.25 * u);
    ph += Math.max(6, rate) / sr;
    let x = 0; if (ph >= 1) { ph -= 1; x = (0.45 + r()) * (r() < 0.5 ? 1 : -0.7); }
    x += 0.05 * (r() * 2 - 1);
    const env = Math.pow(Math.sin(Math.PI * Math.min(1, u)), 1.25) * gs * (0.65 + 0.35 * Math.sin(TAU * 2.7 * t + p3));
    out[i] = (A.p(x) + 0.75 * B.p(x) + 0.35 * C.p(x)) * env;
  }
  peakNorm(out, 0.8); fadeOut(out, sr, 0.04); return out;
}
/** metal / rafter groan: dense inharmonic partials with individual glides + rough (stick-slip) AM + bow noise */
function synthGroan(sr, seed, o) {
  const n = Math.round(o.len * sr), r = mulberry32(seed), out = new Float32Array(n), ratios = o.ratios ?? [1, 1.37, 1.93, 2.61, 3.34, 4.12, 5.3, 6.6], P = ratios.length;
  const ph = new Float64Array(P), det = new Float64Array(P), lf = new Float64Array(P), lph = new Float64Array(P), gl = new Float64Array(P);
  for (let k = 0; k < P; k++) { ph[k] = r() * TAU; det[k] = 1 + (r() - 0.5) * 0.04; lf[k] = 2 + 8 * r(); lph[k] = r() * TAU; gl[k] = (r() - 0.5) * 0.12; }
  const lp = new BQ('lp', o.lp ?? 1700, 0.7, sr), nz = new BQ('bp', o.f0 * 2.3, 2, sr), gn = bpGain(o.f0 * 2.3, 2, sr) * 0.5, bend = o.bend ?? 0.12;
  const rough = modSignal(n, sr, 42, 0.8, r), vib = r() * TAU;
  for (let i = 0; i < n; i++) {
    const t = i / sr, u = t / o.len, f0 = o.f0 * (1 + bend * Math.sin(Math.PI * (u * 0.9 + 0.1)) - 0.05 * u) * (1 + 0.012 * Math.sin(TAU * 5.3 * t + vib));
    let y = 0;
    for (let k = 0; k < P; k++) {
      ph[k] += TAU * f0 * ratios[k] * det[k] * (1 + gl[k] * u) / sr;
      y += Math.sin(ph[k]) * Math.pow(1 / (k + 1), 0.8) * (0.25 + 0.75 * (0.5 + 0.5 * Math.sin(TAU * lf[k] * t + lph[k])));
    }
    y = (y + gn * nz.p(r() * 2 - 1)) * Math.max(0.15, 1 + 0.5 * cl(rough[i]));
    out[i] = lp.p(y) * Math.pow(Math.sin(Math.PI * Math.min(1, u)), 0.8);
  }
  peakNorm(out, 0.8); fadeOut(out, sr, 0.05); return out;
}
/** wood snap: broadband tick + damped modes + splinters */
function synthSnap(sr, seed, o = {}) {
  const n = Math.round((o.len ?? 0.7) * sr), r = mulberry32(seed), out = new Float32Array(n), f = o.f ?? 420;
  const modes = [[f, 1.0, 0.045], [f * (1.9 + 0.3 * r()), 0.7, 0.03], [f * (3.4 + 0.6 * r()), 0.45, 0.02], [f * (5.6 + r()), 0.3, 0.012]];
  const hp = new BQ('hp', 900, 0.7, sr), bp = new BQ('bp', 2300, 0.9, sr), gB = bpGain(2300, 0.9, sr) * 0.5;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const nz = (r() * 2 - 1) * (1 - Math.exp(-t / 0.0004)) * (Math.exp(-t / 0.006) + 0.12 * Math.exp(-t / 0.05));
    let y = 0.9 * hp.p(nz) + 0.7 * gB * bp.p(nz) * 1.5;
    for (const [mf, ma, mt] of modes) y += 0.55 * ma * Math.sin(TAU * mf * t) * Math.exp(-t / mt) * (1 - Math.exp(-t / 0.0006));
    if (t > 0.012 && t < 0.4 && r() < (170 * Math.exp(-t / 0.12)) / sr) y += (r() < 0.5 ? -1 : 1) * lognorm(r, 0.8) * 0.45;
    out[i] = y;
  }
  peakNorm(out, 0.85); fadeOut(out, sr, 0.05); return out;
}
/** collapse / impact cluster: thud + n impacts (band-limited noise bursts), density decays */
function synthCrash(sr, seed, o) {
  const n = Math.round(o.len * sr), r = mulberry32(seed), out = new Float32Array(n), thud = new Float32Array(n);
  const br = new Brown(r), tl = new BQ('lp', 110, 0.7, sr);
  for (let i = 0; i < n; i++) { const t = i / sr; thud[i] = tl.p(br.n()) * (1 - Math.exp(-t / 0.004)) * Math.exp(-t / 0.16); }
  unit(thud);
  for (let i = 0; i < n; i++) out[i] = (o.thud ?? 1) * 0.9 * thud[i] * (i < 1 ? 0 : 1);
  for (let k = 0; k < o.n; k++) {
    const tk = o.len * Math.pow(r(), 1.9) * 0.92, a = lognorm(r, 0.9) * Math.exp(-tk / (o.len * 0.55));
    const fc = 180 * Math.pow(3500 / 180, r()), q = 0.9 + 2 * r(), tau = 0.012 + 0.12 * r() * (fc < 600 ? 1.4 : 0.6);
    const i0 = Math.round(tk * sr), dur = Math.min(n - i0, Math.round(tau * 6 * sr)), f = new BQ('bp', fc, q, sr), g = bpGain(fc, q, sr) * a * 0.9;
    for (let j = 0; j < dur; j++) out[i0 + j] += g * f.p((r() * 2 - 1) * Math.exp(-j / (tau * sr))) * (j < 40 ? j / 40 : 1);
  }
  peakNorm(out, 0.85); fadeOut(out, sr, Math.min(0.4, o.len * 0.2)); return out;
}
/** loose tin / gravel rattle: dense resonant ticks with a swelling envelope */
function synthRattle(sr, seed, o) {
  const n = Math.round(o.len * sr), r = mulberry32(seed), out = new Float32Array(n);
  const fs = o.fs ?? [1800, 2900, 4100], res = fs.map((f) => new BQ('bp', f * (0.9 + 0.2 * r()), 10 + 8 * r(), sr)), hp = new BQ('hp', 600, 0.7, sr);
  for (let i = 0; i < n; i++) {
    const u = i / n, t = i / sr, env = Math.pow(Math.sin(Math.PI * u), 1.4) * (0.6 + 0.4 * Math.sin(TAU * 7.3 * t + 1));
    let x = 0; if (r() < (o.rate * (0.6 + 0.8 * r()) * (0.5 + env)) / sr) x = (r() < 0.5 ? -1 : 1) * lognorm(r, 1.1);
    let y = 0; for (let k = 0; k < res.length; k++) y += res[k].p(x) * (1 - 0.2 * k);
    out[i] = (y * 14 + 0.5 * hp.p(x)) * env;
  }
  peakNorm(out, 0.75); fadeOut(out, sr, 0.05); return out;
}
/** whoosh of flying debris: band-passed noise whose centre rises then falls, bell envelope */
function synthWhoosh(sr, seed, o) {
  const n = Math.round(o.len * sr), r = mulberry32(seed), out = new Float32Array(n), bp = new BQ('bp', o.f0, 1.3, sr), lp = new BQ('lp', 4200, 0.6, sr), g = bpGain(o.f0, 1.3, sr) * 0.5;
  for (let i = 0; i < n; i++) {
    const u = i / n, bell = Math.pow(Math.sin(Math.PI * u), 2.0);
    if ((i & 63) === 0) bp.set(o.f0 * (0.6 + 1.1 * Math.sin(Math.PI * Math.min(1, u * 1.15))));
    let x = r() * 2 - 1; if (r() < 90 / sr) x += (r() < 0.5 ? -1 : 1) * 6 * lognorm(r, 0.6);
    out[i] = lp.p(bp.p(x)) * g * bell;
  }
  peakNorm(out, 0.8); return out;
}
/** a tree torn out: crack, fibrous tearing (rough stick-slip), final thud */
function synthTreeRip(sr, seed, o) {
  const n = Math.round(o.len * sr), r = mulberry32(seed), out = new Float32Array(n), A = new BQ('bp', 780, 1.6, sr), B = new BQ('bp', 2100, 1.4, sr), lw = new BQ('lp', 140, 0.7, sr), br = new Brown(r);
  const gA = bpGain(780, 1.6, sr) * 0.4, gB = bpGain(2100, 1.4, sr) * 0.3, mr = modSignal(n, sr, 3.5, 0.7, r); let ph = 0;
  const snap = synthSnap(sr, seed + 7, { len: 0.5, f: 300 });
  for (let i = 0; i < n; i++) {
    const t = i / sr, u = t / o.len, rate = 55 + 50 * Math.sin(TAU * 0.9 * t) * 0.5 + 40 * u;
    ph += rate / sr; let x = r() * 2 - 1; if (ph >= 1) { ph -= 1; x *= 5; }
    const env = Math.min(1, t / 0.05) * Math.pow(1 - u, 0.7) * Math.max(0.1, 0.65 + 0.4 * cl(mr[i]));
    const thud = Math.exp(-Math.max(0, t - o.len * 0.78) / 0.08) * (t > o.len * 0.78 ? 1 : 0);
    out[i] = (gA * A.p(x) + gB * B.p(x)) * env * 1.2 + 12 * lw.p(br.n()) * thud + (i < snap.length ? snap[i] * 0.9 : 0);
  }
  peakNorm(out, 0.8); fadeOut(out, sr, 0.1); return out;
}
/** eardrum pop (12 ms) */
function synthPop(sr, seed) {
  const n = Math.round(0.06 * sr), out = new Float32Array(n), r = mulberry32(seed), b = new BQ('bp', 900, 1.2, sr);
  for (let i = 0; i < n; i++) { const t = i / sr; out[i] = b.p(r() * 2 - 1) * Math.exp(-t / 0.006) * (1 - Math.exp(-t / 0.0008)); }
  peakNorm(out, 0.8); return out;
}

// exported for the offline test harness only
export const STORM_DSP = { synthRoar, synthHush, synthCrack, synthBoom, synthRoll, synthSizzle, synthFizz, synthCreak, synthGroan, synthSnap, synthCrash, synthRattle, synthWhoosh, synthTreeRip, synthPop, ROAR };

// --------------------------------------------------------------------------------------------------------------------
// the layer
// --------------------------------------------------------------------------------------------------------------------
const NRING = 6;
const fcAbs = (d) => clamp(16000 * Math.pow(150 / Math.max(d, 150), 0.85), 220, 16000);     // air absorption low-pass (Hz) at distance d
const attDebris = (d) => -20 * Math.log10(1 + d / 70);

let SKIP = new Set();
try { SKIP = new Set((new URLSearchParams(location.search).get('stormskip') || '').split(',')); } catch (err) { /* no location */ }

export class StormSfx {
  constructor(engine) {
    this.e = engine; this.ctx = engine.ctx; this.sr = engine.sr;
    this.B = {}; this.O = {}; this.M = {}; this.ring = []; this.voices = new Set(); this._srcs = []; this._on = false;
    this.mask = Object.assign({ ring: 1, bed: 1, sub: 1, hush: 1, whine: 1, thunder: 1, debris: 1, eyefx: 1 }, StormSfx.mask || {});
    try {                                                    // QA solo: ?stormonly=thunder,ring (only the listed groups sound)
      const so = new URLSearchParams(location.search).get('stormonly');
      if (so) { const on = so.split(','); for (const k of Object.keys(this.mask)) this.mask[k] = on.includes(k) ? 1 : 0; }
    } catch (err) { /* no location: ignore */ }
    this.st = null; this._stT = NaN; this._lis = { x: 0, y: 0, z: 0 };
    this.theta = null; this.tEnter = 133.5; this.tExit = 174; this.heroT = []; this.evInfo = new Map();
  }

  // ------------------------------------------------------------------------------------------------------------
  async init() {
    try { const m = await import('../core/state.js'); this.st = m.createState(); } catch (err) { this.st = null; }
    this._tables();
    await this._prerender();
    this._graph();
    this.ring = Array.from({ length: NRING }, (_, i) => ({
      phi: (i / NRING) * TAU + (h01(7, i) - 0.5) * 0.6, rK: 0.82 + 0.36 * h01(8, i), hK: [60, 150, 35, 210, 95, 270][i], vk: [0, 1, 2, 1, 2, 0][i],
      det: 0.975 + 0.05 * h01(9, i), off: h01(10, i), wob: 0.2 + 0.25 * h01(11, i),
    }));
  }

  /** film-time tables from a private state: ring angle integral, eye entry / exit, hero strikes */
  _tables() {
    const tl = this.e.timeline, st = this.st, N = 961, dt = 0.25;
    this.theta = new Float32Array(N);
    if (tl && tl.evaluate && st) {
      let th = 0, inEye = false, hadEye = false;
      for (let k = 0; k < N; k++) {
        const t = k * dt; tl.evaluate(t, st);
        this.theta[k] = th; th += 0.55 * st.storm.funnel.spin * dt;
        const ea = st.storm.eye.amount;
        if (!hadEye && t > 100 && ea >= 0.35) { this.tEnter = t; hadEye = true; inEye = true; }
        else if (inEye && ea < 0.45) { this.tExit = t; inEye = false; }
      }
      this._stT = NaN;
    }
    this.evInfo = new Map();
    for (const ev of (tl && tl.events) || []) {
      if (ev.amp >= 2.5) this.heroT.push(ev.thunderT);
      if (tl.evaluate && st) { tl.evaluate(ev.thunderT, st); this.evInfo.set(ev.id, { eyeA: st.storm.eye.amount, decay: st.storm.decay, cam: { x: st.cam.pos.x, y: st.cam.pos.y, z: st.cam.pos.z } }); }
    }
    this._stT = NaN;
  }
  _thetaAt(t) { const f = clamp(t, 0, 240) / 0.25, i = Math.min(959, f | 0); return this.theta[i] + (this.theta[i + 1] - this.theta[i]) * (f - i); }
  _stateAt(t) {
    const tl = this.e.timeline; if (!tl || !tl.evaluate || !this.st) return null;
    if (this._stT !== t) { tl.evaluate(t, this.st); this._stT = t; }
    return this.st;
  }

  async _prerender() {
    const sr = this.sr, ctx = this.ctx, B = this.B, jobs = [];
    const mono = (a) => { const b = ctx.createBuffer(1, a.length, sr); b.getChannelData(0).set(a); return b; };
    const add = (key, label, fn) => jobs.push({ key, label, fn });
    // --- roar loops (ring sources) + stereo immersion bed + hush
    B.roar = []; B.crack = []; B.boom = []; B.rollFar = []; B.rollNear = []; B.rollIc = []; B.sizzle = []; B.fizz = []; B.creak = []; B.groan = []; B.snap = []; B.crash = [];
    B.rattle = []; B.whoosh = []; B.rip = []; B.crashFar = [];
    add('roar', 'tornado roar', () => mono(synthRoar(sr, 12.0, 1101, ROAR[0])));
    add('roar', 'tornado roar', () => mono(synthRoar(sr, 14.0, 1203, ROAR[1])));
    add('roar', 'tornado roar', () => mono(synthRoar(sr, 17.0, 1307, ROAR[2])));
    add('bed', 'the wall', () => { const b = ctx.createBuffer(2, Math.round(15 * sr), sr); b.getChannelData(0).set(synthRoar(sr, 15, 2101, ROAR[1])); b.getChannelData(1).set(synthRoar(sr, 15, 2203, ROAR[2])); return b; });
    add('hush', 'the eye', () => { const b = ctx.createBuffer(2, Math.round(13 * sr), sr); b.getChannelData(0).set(synthHush(sr, 13, 3101)); b.getChannelData(1).set(synthHush(sr, 13, 3203)); return b; });
    for (let i = 0; i < 3; i++) add('crack', 'thunder', () => mono(synthCrack(sr, 4100 + i * 31, { snap: 1, rip: 1, thump: 1 })));
    for (let i = 0; i < 3; i++) add('boom', 'thunder', () => mono(synthBoom(sr, 4200 + i * 37, { f0: 34 + 4 * i, fc: 130 + 20 * i })));
    for (let i = 0; i < 5; i++) add('rollFar', 'thunder', () => mono(synthRoll(sr, 4300 + i * 41, { len: 14, rate0: 2.2, rate1: 0.55, tauBig: 4.8, tau0: 0.55, tau1: 1.4, fc0: 170, fc1: 60, mid: 0.35, head: 0.6, att: 0.4, tauHead: 1.5, delay: 0.1, rms: 0.14 })));
    for (let i = 0; i < 4; i++) add('rollNear', 'thunder', () => mono(synthRoll(sr, 4400 + i * 43, { len: 9, rate0: 5, rate1: 1.0, tauBig: 2.6, tau0: 0.3, tau1: 0.9, fc0: 230, fc1: 60, mid: 0.55, head: 0.5, att: 0.1, tauHead: 0.9, crack: 0.35, delay: 0.05, rms: 0.14 })));
    for (let i = 0; i < 4; i++) add('rollIc', 'lightning', () => mono(synthRoll(sr, 4500 + i * 47, { len: 9, rate0: 3.2, rate1: 1.4, tauBig: 7, tau0: 0.25, tau1: 0.55, fc0: 380, fc1: 140, mid: 0.6, head: 0.25, att: 0.35, tauHead: 0.7, crack: 1.0, delay: 0.1, rms: 0.14 })));
    for (let i = 0; i < 2; i++) add('sizzle', 'lightning', () => mono(synthSizzle(sr, 4600 + i * 53)));
    for (let i = 0; i < 3; i++) add('fizz', 'lightning', () => mono(synthFizz(sr, 4700 + i * 59)));
    // --- debris
    [[1.6, 380, 900, 34], [2.2, 520, 1300, 48], [1.1, 650, 1700, 62], [2.6, 300, 800, 27], [1.4, 760, 1900, 52]].forEach(([len, f1, f2, rate], i) =>
      add('creak', 'debris', () => mono(synthCreak(sr, 5100 + i * 61, { len, f1, f2, rate }))));
    [[2.6, 140, 1.1], [3.2, 95, 0.9], [2.0, 210, 1.2], [3.6, 120, 1.0]].forEach(([len, f0, bend], i) => add('groan', 'debris', () => mono(synthGroan(sr, 5200 + i * 67, { len, f0, bend: 0.1 * bend, lp: 1500 + 400 * i }))));
    [310, 520, 760, 410].forEach((f, i) => add('snap', 'debris', () => mono(synthSnap(sr, 5300 + i * 71, { f, len: 0.7 }))));
    [[1.8, 18, 1], [2.6, 30, 1.1], [3.4, 40, 0.9], [1.4, 12, 1.0]].forEach(([len, n, thud], i) => add('crash', 'debris', () => mono(synthCrash(sr, 5400 + i * 73, { len, n, thud }))));
    [[1.3, 90], [1.9, 130], [1.1, 70]].forEach(([len, rate], i) => add('rattle', 'debris', () => mono(synthRattle(sr, 5500 + i * 79, { len, rate }))));
    [[1.3, 520], [1.6, 760], [1.0, 640]].forEach(([len, f0], i) => add('whoosh', 'debris', () => mono(synthWhoosh(sr, 5600 + i * 83, { len, f0 }))));
    [[2.0], [2.8]].forEach(([len], i) => add('rip', 'debris', () => mono(synthTreeRip(sr, 5700 + i * 89, { len }))));
    add('pop', 'debris', () => mono(synthPop(sr, 5800)));
    add('pink', 'noise', () => noiseBuffer(ctx, 'pink', 8, 77));
    add('brown', 'noise', () => noiseBuffer(ctx, 'brown', 7, 78));
    let last = performance.now();
    for (let i = 0; i < jobs.length; i++) {
      const j = jobs[i], buf = j.fn();
      if (Array.isArray(B[j.key])) B[j.key].push(buf); else B[j.key] = buf;
      this.e.progress((i + 1) / jobs.length, 'storm sound: ' + j.label);
      if (performance.now() - last > 35) { await new Promise((r) => setTimeout(r)); last = performance.now(); }
    }
    B.crashFar = B.crash;
  }

  // ------------------------------------------------------------------------------------------------------------
  // persistent graph (sources are created in start())
  // ------------------------------------------------------------------------------------------------------------
  _graph() {
    const ctx = this.ctx, e = this.e, O = this.O, M = this.M;
    const g = (v = 0) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const bq = (type, f, q = 0.7) => { const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q; return n; };
    // masters (opened in start, closed in stop)
    for (const k of ['ring', 'bed', 'sub', 'hush', 'whine']) { M[k] = g(0); M[k].connect(e.buses.amb); }
    O.debrisBus = bq('lowpass', 9000, 0.6); O.debrisBus.connect(e.buses.sfx);
    // ring sources: lp -> gain -> HRTF panner -> ring master; gain also feeds the (eye) cathedral send
    O.ringSend = g(0); O.ringSend.connect(e.sends.cathedral);
    O.ringSend2 = g(0); O.ringSend2.connect(e.sends.hall);
    O.ringLP = []; O.ringG = []; O.ringP = [];
    for (let i = 0; i < NRING; i++) {
      const lp = bq('lowpass', 8000, 0.6), gg = g(0), p = makePanner(ctx, { x: 0, y: 100, z: -1000, rolloffFactor: 0, refDistance: 1 });
      lp.connect(gg); gg.connect(p); p.connect(M.ring); gg.connect(O.ringSend); gg.connect(O.ringSend2);
      O.ringLP.push(lp); O.ringG.push(gg); O.ringP.push(p);
    }
    // bed (stereo, non-spatial): low path + mid/high path
    O.bedLo = bq('lowpass', 230, 0.7); O.bedGLo = g(0); O.bedLo.connect(O.bedGLo); O.bedGLo.connect(M.bed);
    O.bedHp = bq('highpass', 230, 0.7); O.bedHi = bq('lowpass', 2600, 0.6); O.bedGHi = g(0); O.bedHp.connect(O.bedHi); O.bedHi.connect(O.bedGHi); O.bedGHi.connect(M.bed);
    // hush: pink -> band -> breathing -> level
    O.hushHp = bq('highpass', 160, 0.7); O.hushLp = bq('lowpass', 1800, 0.6); O.hushBr = g(0.7); O.hushG = g(0);
    O.hushHp.connect(O.hushLp); O.hushLp.connect(O.hushBr); O.hushBr.connect(O.hushG); O.hushG.connect(M.hush);
    // sub: two sines (A0 27.5 Hz, D1 36.7 Hz) + brown rumble; AM stage then level stage
    O.subRoarG = g(0); O.subThrobG = g(0); O.subRoarG.connect(M.sub); O.subThrobG.connect(M.sub);
    O.subNzLp = bq('lowpass', 55, 0.7); O.subNzG = g(0); O.subNzLp.connect(O.subNzG); O.subNzG.connect(M.sub);
    // rope whine: noise -> 3 high-Q bands (frequency wanders) -> HRTF panner at the funnel
    O.whIn = g(1); O.whBand = []; O.whMix = g(0);
    [[520, 1.0], [790, 0.55], [1160, 0.3]].forEach(([f, a]) => { const b = bq('bandpass', f, 26), ga = g(a); O.whIn.connect(b); b.connect(ga); ga.connect(O.whMix); O.whBand.push(b); });
    O.whP = makePanner(ctx, { x: 0, y: 100, z: -1000, rolloffFactor: 0 }); O.whLP = bq('lowpass', 3000, 0.6);
    O.whMix.connect(O.whLP); O.whLP.connect(O.whP); O.whP.connect(M.whine);
  }

  // ------------------------------------------------------------------------------------------------------------
  start(tFilm) {
    this.stop();
    const ctx = this.ctx, e = this.e, now = ctx.currentTime, B = this.B, O = this.O, M = this.M;
    const when = Math.max(now + 0.005, e.filmToCtx(tFilm));
    this._on = true;
    for (const k of Object.keys(M)) { const p = M[k].gain; p.cancelScheduledValues(now); p.setValueAtTime(1, now); }
    const loop = (buf, off, rate = 1) => { const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true; s.playbackRate.value = rate; s.start(when, ((off % buf.duration) + buf.duration) % buf.duration); this._srcs.push(s); return s; };
    const sk = (k) => SKIP.has(k);                                   // QA: ?stormskip=ring,bed,hush,sub,whine (do not create those sources: cost bisection)
    if (!sk('ring')) this.ring.forEach((r, i) => { const buf = B.roar[r.vk], s = loop(buf, r.off * buf.duration + tFilm, 1); s.connect(O.ringLP[i]); r.src = s; });
    if (!sk('bed')) { const bed = loop(B.bed, 3.3 + tFilm); bed.connect(O.bedLo); bed.connect(O.bedHp); this.bedSrc = bed; }
    if (!sk('hush')) { const hush = loop(B.hush, 1.7 + tFilm); hush.connect(O.hushHp); }
    if (!sk('sub')) { const sn = loop(B.brown, 2.1 + tFilm); sn.connect(O.subNzLp); }
    if (!sk('whine')) { const wn = loop(B.pink, 5.9 + tFilm); wn.connect(O.whIn); }
    const osc = (f, dest, lfoF, lfoD) => {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const am = ctx.createGain(); am.gain.value = 1 - lfoD; o.connect(am); am.connect(dest);
      const l = ctx.createOscillator(); l.frequency.value = lfoF; const lg = ctx.createGain(); lg.gain.value = lfoD; l.connect(lg); lg.connect(am.gain);
      o.start(when); l.start(when); this._srcs.push(o, l); return o;
    };
    if (!sk('sub')) { osc(36.7, O.subRoarG, 7.6, 0.28); osc(55.0, O.subRoarG, 9.3, 0.3); osc(27.5, O.subThrobG, 0.52, 0.45); osc(36.9, O.subThrobG, 0.47, 0.45); osc(41.2, O.subThrobG, 0.31, 0.5); }
    // whine band wander + hush breathing LFOs
    const wl = (b, f, d) => { const l = ctx.createOscillator(); l.frequency.value = f; const lg = ctx.createGain(); lg.gain.value = d; l.connect(lg); lg.connect(b.frequency); l.start(when); this._srcs.push(l); };
    if (!sk('whine')) O.whBand.forEach((b, i) => wl(b, 0.17 + 0.09 * i, 28 + 22 * i));
    const hb = ctx.createOscillator(); hb.frequency.value = 0.085; const hg = ctx.createGain(); hg.gain.value = 0.3; hb.connect(hg); hg.connect(O.hushBr.gain); hb.start(when); this._srcs.push(hb);
    const st0 = this._stateAt(tFilm);
    if (st0) this._ctl(st0, tFilm, true);
  }

  stop() {
    const ctx = this.ctx, now = ctx.currentTime;
    this._on = false;
    for (const k of Object.keys(this.M)) { const p = this.M[k].gain; p.cancelScheduledValues(now); p.setTargetAtTime(0, now, 0.01); }
    for (const s of this._srcs) { try { s.stop(now + 0.06); } catch (x) { /* */ } }
    this._srcs = [];
    for (const v of Array.from(this.voices)) {
      try { v.g.gain.cancelScheduledValues(now); v.g.gain.setTargetAtTime(0, now, 0.008); v.src.stop(now + 0.05); } catch (x) { /* */ }
      if (v.extra) for (const s of v.extra) { try { s.stop(now + 0.05); } catch (x) { /* */ } }
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // continuous control (about 25 Hz)
  // ------------------------------------------------------------------------------------------------------------
  control(state, t) { if (this._on && state && state.storm) this._ctl(state, t, false); }

  _activity(f) {
    const aV = Math.pow(clamp(f.vmax / 84, 0, 1), 0.4), aA = 0.85 * sstep(0.1, 0.4, f.touch);
    return Math.max(aV, aA) * sstep(0.0, 0.5, f.touch);
  }
  _tts(t) { let k = 0; for (const th of this.heroT) { const x = t - th; if (x > -0.05 && x < 5) k = Math.max(k, 1 - sstep(0.3, 4.2, x)); } return k; }

  _ctl(st, t, snap) {
    const ctx = this.ctx, now = ctx.currentTime, O = this.O, M = this.mask;
    const f = st.storm.funnel, cam = st.cam.pos, ea = st.storm.eye.amount;
    const dAx = Math.hypot(f.pos.x - cam.x, f.pos.z - cam.z), act = this._activity(f), tts = this._tts(t);
    const kEye = sstep(0.05, 0.9, ea);
    const G = (p, v, tau) => this.e.smoothParam(p, v, tau, snap), P = (p, v) => this.e.smoothParam(p, v, 0.03, snap);     // instant steps, see AudioEngine.smoothParam
    // ---- ring ---------------------------------------------------------------------------------------------------
    const R = Math.max(f.eyeR * 1.2, f.width * 0.5, 25), th = this._thetaAt(t + 0.06);
    const pitch = 0.80 + 0.20 * Math.pow(clamp(f.vmax / 84, 0, 1), 0.5);
    const lvl = dbToGain(MIX.ringDb + tabLog(RING_DB, Math.max(dAx, 30)) + MIX.eyeDipDb * sstep(0.1, 0.85, ea)) * act * 5 * (M.ring ? 1 : 0);
    const dd = [], w = []; let sw = 0;
    for (let i = 0; i < NRING; i++) {
      const r = this.ring[i], phi = r.phi + th, rr = R * r.rK;
      const px = f.pos.x + Math.cos(phi) * rr, pz = f.pos.z - Math.sin(phi) * rr, py = f.pos.y + r.hK + 40 * Math.sin(0.37 * t + i * 1.3);
      const d = Math.hypot(px - cam.x, py - cam.y, pz - cam.z); dd.push(d);
      const wi = 1 / Math.sqrt(d * d + 3025); w.push(wi); sw += wi * wi;
      P(O.ringP[i].positionX, px); P(O.ringP[i].positionY, py); P(O.ringP[i].positionZ, pz);
    }
    const norm = 1 / Math.sqrt(sw), fcEye = 400 * (1 + 0.18 * Math.sin(0.5 * t));
    for (let i = 0; i < NRING; i++) {
      const r = this.ring[i], wi = w[i] * norm * (1 + 0.14 * Math.sin(0.9 * t + i * 2.1 + r.wob * 5));
      let fc = Math.exp((1 - kEye) * Math.log(fcAbs(dd[i])) + kEye * Math.log(fcEye)) * (0.55 + 0.45 * Math.pow(clamp(f.vmax / 84, 0, 1), 0.5)) * (1 - 0.7 * tts);
      fc = clamp(fc, 90, 16000);
      G(O.ringG[i].gain, lvl * wi, 0.09); G(O.ringLP[i].frequency, fc, 0.1);
      if (r.src) G(r.src.playbackRate, pitch * r.det, 0.3);
    }
    G(O.ringSend.gain, 0.5 * kEye * kEye, 0.2); G(O.ringSend2.gain, 0.10 * (1 - kEye) * sstep(0.05, 0.4, act), 0.3);
    // ---- immersion bed ------------------------------------------------------------------------------------------
    const sIn = 1 - sstep(f.width * 0.9, f.width * 2.2, dAx), bedA = act * sIn * Math.pow(1 - ea, 1.5) * (M.bed ? 1 : 0) * (f.touch > 0.9 ? 1 : 0);
    G(O.bedGLo.gain, dbToGain(MIX.bedLowDb) * 5 * bedA * (1 - 0.8 * tts), 0.15);
    G(O.bedGHi.gain, dbToGain(MIX.bedHiDb) * 5 * bedA * (1 - 0.95 * tts), 0.15);
    G(O.bedHi.frequency, (1500 + 3500 * Math.pow(clamp(f.vmax / 84, 0, 1), 0.7)) * (1 - 0.6 * tts), 0.2);
    if (this.bedSrc) G(this.bedSrc.playbackRate, pitch, 0.3);
    // ---- sub-bass: pressure of the wall + the eye's throb -------------------------------------------------------
    const prox = sstep(1500, 150, dAx) * act * (1 - ea);
    G(O.subRoarG.gain, dbToGain(MIX.subRoarDb) * prox * (M.sub ? 1 : 0), 0.3);
    G(O.subNzG.gain, dbToGain(MIX.subRoarDb + 4) * 5 * prox * (M.sub ? 1 : 0), 0.3);
    G(O.subThrobG.gain, dbToGain(MIX.subThrobDb) * kEye * (M.sub ? 1 : 0), 0.4);
    // ---- the eye's hush -------------------------------------------------------------------------------------------
    G(O.hushG.gain, dbToGain(MIX.hushDb) * 5 * kEye * (M.hush ? 1 : 0), 0.4);
    // ---- the rope's whine -----------------------------------------------------------------------------------------
    const whA = f.rope * sstep(0.04, 0.35, f.rope) * sstep(0.0, 0.5, f.touch) * (M.whine ? 1 : 0);
    const dW = Math.hypot(f.pos.x - cam.x, f.pos.y + 100 - cam.y, f.pos.z - cam.z);
    G(O.whMix.gain, whA > 0 ? dbToGain(MIX.whineDb + tabLog([[100, 4], [400, 0], [1500, -7], [4000, -16]], dW)) * 28 * whA : 0, 0.3);
    G(O.whLP.frequency, clamp(fcAbs(dW) * 0.6, 300, 3500), 0.3);
    P(O.whP.positionX, f.pos.x); P(O.whP.positionY, f.pos.y + 100); P(O.whP.positionZ, f.pos.z);
  }

  // ------------------------------------------------------------------------------------------------------------
  // discrete events
  // ------------------------------------------------------------------------------------------------------------
  schedule(a, b) {
    if (!this._on) return;
    const tl = this.e.timeline, M = this.mask;
    if (M.thunder && tl && tl.events) {
      for (const ev of tl.events) {
        const lead = this._sizzleLead(ev);
        if (lead > 0) { const tS = ev.thunderT - lead; if (tS >= a && tS < b) this._sizzle(ev, tS); }
        if (ev.thunderT >= a && ev.thunderT < b) this._thunder(ev);
      }
    }
    if (M.eyefx) {
      if (this.tEnter >= a && this.tEnter < b) this._thump(this.tEnter, 0);
      if (this.tExit >= a && this.tExit < b) this._thump(this.tExit, 1);
    }
    if (M.debris) this._debris(a, b);
  }

  /** build + start one voice: src -> [lp] -> gain -> [panner] -> bus (+ reverb send).  returns {src,g}.  when = context time. */
  _voice(o) {
    const ctx = this.ctx, e = this.e;
    if (this.voices.size > (o.debris ? 26 : 60)) return null;
    const src = ctx.createBufferSource(); src.buffer = o.buf; if (o.rate && o.rate !== 1) src.playbackRate.value = o.rate;
    const nodes = [src]; let node = src;
    if (o.hp) { const h = ctx.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = o.hp; h.Q.value = 0.6; node.connect(h); node = h; nodes.push(h); }
    if (o.lp) {
      const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.Q.value = 0.6; f.frequency.setValueAtTime(o.lp, o.when);
      if (o.lpTo) f.frequency.exponentialRampToValueAtTime(Math.max(40, o.lpTo), o.when + (o.lpDur || 4));
      node.connect(f); node = f; nodes.push(f);
    }
    const g = ctx.createGain(); g.gain.value = o.gain; node.connect(g); nodes.push(g); node = g;
    if (o.fadeIn) { g.gain.setValueAtTime(0, o.when); g.gain.linearRampToValueAtTime(o.gain, o.when + o.fadeIn); }
    if (o.pos) {
      const p = makePanner(ctx, { x: o.pos.x, y: o.pos.y, z: o.pos.z, rolloffFactor: 0, refDistance: 1 });
      if (o.pos2) { p.positionX.setValueAtTime(o.pos.x, o.when); p.positionY.setValueAtTime(o.pos.y, o.when); p.positionZ.setValueAtTime(o.pos.z, o.when); const t1 = o.when + o.buf.duration / (o.rate || 1) * (o.move || 0.8); p.positionX.linearRampToValueAtTime(o.pos2.x, t1); p.positionY.linearRampToValueAtTime(o.pos2.y, t1); p.positionZ.linearRampToValueAtTime(o.pos2.z, t1); }
      g.connect(p); node = p; nodes.push(p);
    }
    node.connect(o.bus || (o.debris && this.O.debrisBus) || e.buses.sfx);
    if (o.send && e.sends && e.sends[o.send[0]]) { const s = ctx.createGain(); s.gain.value = o.send[1]; g.connect(s); s.connect(e.sends[o.send[0]]); nodes.push(s); }
    const v = { src, g, nodes };
    this.voices.add(v);
    src.onended = () => { this.voices.delete(v); for (const n of nodes) { try { n.disconnect(); } catch (x) { /* */ } } };
    src.start(o.when, o.offset || 0);
    return v;
  }
  _when(tf) { const base = this.e.filmToCtx(tf); return base < this.ctx.currentTime - 0.25 ? -1 : Math.max(this.ctx.currentTime + 0.005, base); }

  _sizzleLead(ev) { const inf = this.evInfo.get(ev.id); return ev.kind === 'cg' && !ev.eye && ev.dist < 750 && ev.t < 183 && !(inf && inf.decay > 0.5) ? 0.34 : 0; }   // no electric sizzle for the departing storm (rolling thunder, see _thunder)
  _sizzle(ev, tS) {
    const when = this._when(tS); if (when < 0) return;
    const g = dbToGain(MIX.thunderDb - 14 + 12 * (1 - sstep(150, 750, ev.dist)) + 8 * Math.log10(Math.max(ev.amp, 0.3)));
    this._voice({ buf: this.B.sizzle[Math.floor(h01(ev.seed, 1) * 2) % 2], when, gain: g, pos: { x: ev.base.x, y: ev.base.y + 4, z: ev.base.z } });
  }

  _thunder(ev) {
    const when = this._when(ev.thunderT); if (when < 0) return;
    const e = this.e, B = this.B, amp = ev.amp, hero = amp >= 2.5, seed = ev.seed | 0;
    // rl: after the eye the storm is LEAVING (strikes land SSW, 400-1500 m): its thunder rolls instead of cracking -> treated as ~1.6x farther, crack -6 dB, boom / roll +2 dB
    const rl = hero ? 0 : sstep(178, 186, ev.t), d = ev.dist * (1 + 0.6 * rl), crackK = 1 - 0.5 * rl, rollK = 1 + 0.25 * rl;
    const pick = (arr, k) => arr[Math.floor(h01(seed, k) * arr.length) % arr.length];
    const rr = (k, a, b) => a + (b - a) * h01(seed, k + 100);
    const dEff = Math.max(d, 250), att = -20 * Math.log10(1 + Math.pow(dEff / 250, 0.75)), far = sstep(900, 3200, d);
    const inf = this.evInfo.get(ev.id) || { eyeA: 0, decay: 0, cam: this._lis }, cam = inf.cam, eyeA = inf.eyeA, dk = sstep(0.25, 0.9, inf.decay);   // dk: the storm has passed -> thunder gets distant and soft
    const lv = MIX.thunderDb + att + 16 * Math.log10(Math.max(amp, 0.2)) + (hero ? MIX.heroDb : 0) + MIX.farBoostDb * far - 5 * sstep(1500, 4000, d) + 4 * sstep(3500, 6500, d) - 9 * dk;
    const g = dbToGain(lv);
    const bs = ev.base, tp = ev.top, c = ev.center;
    const posBase = { x: bs.x, y: bs.y + 5, z: bs.z };
    const posMid = ev.kind === 'cg' ? { x: lerp(bs.x, tp.x, 0.4), y: lerp(bs.y, tp.y, 0.4), z: lerp(bs.z, tp.z, 0.4) } : { x: c.x, y: c.y, z: c.z };
    const fcCrack = (hero ? 10500 : clamp(11000 / Math.pow(1 + d / 320, 0.95), 650, 11000)) * (1 - 0.5 * dk), fcBoom = clamp(3600 / (1 + d / 800), 300, 3600) * (1 - 0.35 * dk);
    const send = (lvl) => ['open', lvl];
    if (ev.kind === 'ic' || ev.eye) {
      // ---- in-cloud / crawling discharge: crackle + soft continuous rumble
      const quiet = ev.eye ? lerp(1, 0.3, eyeA) : 1, gq = g * quiet;
      const sx = Math.hypot(posMid.x - cam.x, posMid.z - cam.z) || 1, ux = -(posMid.z - cam.z) / sx, uz = (posMid.x - cam.x) / sx, sp = ev.eye ? 90 : Math.min(900, (ev.sheetRadius || 600) * 0.5);
      const snd = ev.eye ? ['cathedral', 0.45 * eyeA + 0.1] : ['open', 0.3];
      this._voice({ buf: pick(B.fizz, 1), when, gain: gq * (ev.eye ? 0.4 : 0.55 * (1 - far)), lp: ev.eye ? 7000 : fcCrack, pos: { x: posMid.x, y: posMid.y, z: posMid.z }, send: snd, rate: rr(2, 0.92, 1.08) });
      const ro = (k, side, delay, gain) => this._voice({ buf: pick(B.rollIc, k), offset: rr(k + 40, 0, 2.2), fadeIn: 0.5, when: when + delay, gain: gain, hp: ev.eye ? 90 : 0, lp: ev.eye ? 900 : Math.max(220, fcBoom), lpTo: ev.eye ? 300 : Math.max(90, fcBoom * 0.35), lpDur: 6,
        pos: { x: posMid.x + ux * sp * side, y: posMid.y, z: posMid.z + uz * sp * side }, send: snd, rate: rr(k + 3, 0.92, 1.1) });
      ro(5, -1, 0.05, gq * (ev.eye ? 0.8 : 1.5)); ro(6, 1, 0.22 + rr(7, 0, 0.25), gq * (ev.eye ? 0.55 : 1.0));
      if (!ev.eye && d < 1500) this._voice({ buf: pick(B.crack, 8), when, gain: g * 0.3 * (1 - sstep(500, 1500, d)), lp: fcCrack * 0.6, pos: posMid, send: send(0.2) });
      if (!ev.eye && d < 1000) e.setDuck(clamp(0.2 * amp * 600 / (d + 300), 0, 0.3), 0.02, 0.9, when);
      return;
    }
    // ---- cloud-to-ground
    const near = d < 900;
    if (d < 3600) this._voice({ buf: pick(B.crack, 1), when, gain: g * crackK * (1 - 0.8 * sstep(1200, 3600, d)), lp: fcCrack, lpTo: fcCrack * 0.22, lpDur: 1.0, pos: posBase, send: send(0.12 + 0.28 * sstep(300, 3000, d)), rate: rr(2, 0.95, 1.05) });
    this._voice({ buf: pick(B.boom, 3), when: when + 0.02, gain: g * rollK * (hero ? 0.7 : 0.85) * (1 - 0.65 * far), lp: fcBoom, pos: posMid, send: send(0.3), rate: rr(4, 0.93, 1.07) });
    const pathDelay = near ? 0.06 + Math.min(1.2, (Math.hypot(Math.hypot(tp.x - cam.x, tp.z - cam.z), tp.y - cam.y) - d) / 617 * 0.3) : 0.12;
    const rollBuf = near ? pick(B.rollNear, 5) : pick(B.rollFar, 5), rollDur = rollBuf.duration;
    this._voice({ buf: rollBuf, offset: near ? 0 : rr(12, 0, 3.2), fadeIn: near ? 0 : 0.6, when: when + pathDelay, gain: g * rollK * (near ? (hero ? 0.8 : 1.0) : 1.5), lp: Math.max(260, fcBoom * 0.9), lpTo: Math.max(80, fcBoom * 0.3), lpDur: rollDur, pos: posMid, send: send(0.4), rate: rr(6, 0.94, 1.06) });
    if (d > 500) {   // terrain reflection / second channel: delayed, darker, from the other side
      const ref = { x: cam.x - (posMid.x - cam.x) * 0.5, y: posMid.y * 0.6, z: cam.z - (posMid.z - cam.z) * 0.5 };
      this._voice({ buf: pick(B.rollFar, 9), offset: rr(13, 0, 3.2), fadeIn: 0.6, when: when + 0.7 + rr(10, 0, 1.0), gain: g * 0.9, lp: Math.max(200, fcBoom * 0.6), lpTo: 70, lpDur: 12, pos: ref, send: send(0.5), rate: rr(11, 0.9, 1.0) });
    }
    if (d < 2600) {   // return strokes: rapid secondary cracks
      for (let i = 1; i < ev.strokes.length; i++) {
        const [dt, , sa] = ev.strokes[i]; if (sa < 0.3) continue;
        const wn = when + dt; if (wn < this.ctx.currentTime) continue;
        this._voice({ buf: pick(B.crack, 20 + i), when: wn, gain: g * crackK * sa * 0.55 * (1 - sstep(900, 2600, d)), lp: fcCrack * 0.8, lpTo: fcCrack * 0.2, lpDur: 0.8, pos: posBase, send: send(0.2), rate: rr(30 + i, 0.9, 1.1) });
      }
    }
    if (d < 1200) e.setDuck(hero ? 0.72 : clamp(0.55 * (amp / 1.5) * 600 / (d + 300), 0, 0.5), hero ? 0.01 : 0.015, hero ? 3.4 : 1.2, when);
    if (hero) this._tinnitus(when + 0.05);
  }

  /** 6-9 kHz ringing after the huge strike (beating pairs, exponential decay ~3 s) */
  _tinnitus(when) {
    const ctx = this.ctx, bus = this.e.buses.sfx;
    for (const [f, a] of [[7300, 1], [7303.6, 0.8], [8650, 0.55], [8646.5, 0.45], [6150, 0.3]]) {
      const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
      const g = ctx.createGain(); g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(0.014 * a, when + 0.07); g.gain.setTargetAtTime(0, when + 0.2, 1.1);
      o.connect(g); g.connect(bus); o.start(when); o.stop(when + 5.5);
      const v = { src: o, g, nodes: [o, g] }; this.voices.add(v); o.onended = () => { this.voices.delete(v); try { g.disconnect(); } catch (x) { /* */ } };
    }
  }

  /** eardrum thump entering the eye (kind 0) / pressure surge leaving it (kind 1) */
  _thump(tf, kind) {
    const when = this._when(tf); if (when < 0) return;
    const ctx = this.ctx, bus = this.e.buses.sfx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    if (kind === 0) {
      o.frequency.setValueAtTime(64, when); o.frequency.exponentialRampToValueAtTime(25, when + 0.9);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(0.2, when + 0.012); g.gain.setTargetAtTime(0, when + 0.02, 0.26);
      this._voice({ buf: this.B.pop, when: when + 0.5, gain: 0.09, send: ['cathedral', 0.3] });
      this._voice({ buf: this.B.boom[1], when: when + 0.005, gain: 0.16, lp: 190, send: ['cathedral', 0.25] });
    } else {
      o.frequency.setValueAtTime(24, when); o.frequency.exponentialRampToValueAtTime(48, when + 1.5);
      g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(0.14, when + 1.2); g.gain.setTargetAtTime(0, when + 1.35, 0.25);
    }
    o.connect(g); g.connect(bus); o.start(when); o.stop(when + 3);
    const v = { src: o, g, nodes: [o, g] }; this.voices.add(v); o.onended = () => { this.voices.delete(v); try { g.disconnect(); } catch (x) { /* */ } };
  }

  // ------------------------------------------------------------------------------------------------------------
  // debris: deterministic 200 ms slots
  // ------------------------------------------------------------------------------------------------------------
  _debris(a, b) {
    const D = 0.2, B = this.B;
    for (let k = Math.ceil(a / D - 1e-9); k * D < b; k++) {
      const t0 = k * D; if (t0 < a) continue;
      const st = this._stateAt(t0 + D * 0.5); if (!st) return;
      const f = st.storm.funnel, cam = st.cam.pos, ea = st.storm.eye.amount, ne = 1 - ea;
      const A = this._activity(f); if (A < 0.04) continue;
      const dAx = Math.hypot(f.pos.x - cam.x, f.pos.z - cam.z), sIn = 1 - sstep(f.width * 0.9, f.width * 2.2, dAx), vm = clamp(f.vmax / 84, 0, 1);
      const approach = A * ne * (1 - sIn);
      const lam = [
        0.9 * sIn * ne * ne,                                                        // 0 near crash
        1.2 * sIn * ne * ne + 0.10 * approach * sstep(2500, 400, dAx),              // 1 snap
        1.0 * sIn * ne + 0.22 * approach * sstep(1500, 300, dAx),                   // 2 rattle
        1.5 * sIn * ne * ne,                                                        // 3 whoosh (passing)
        0.20 * A * ne * sstep(0.55, 0.9, A) * (1 - 0.5 * sIn),                      // 4 tree rip (funnel)
        0.45 * Math.pow(A, 1.2) * ne * sstep(60, 500, dAx) * (1 - sstep(2800, 4200, dAx)),   // 5 far crash
        0.22 * A * ne * (1 - 0.6 * sIn),                                           // 6 creak / groan on the wall
        0.30 * ea * Math.min(1, f.debris + 0.2),                                   // 7 circling debris in the eye
        0.16 * Math.pow(vm, 0.5) * ne * (t0 > 178 ? 1 : 0),                         // 8 last creaks of the passing
      ];
      for (let c = 0; c < lam.length; c++) {
        if (lam[c] < 0.002 || h01(k, c, 1) >= 1 - Math.exp(-lam[c] * D)) continue;
        this._debrisVoice(c, k, t0 + h01(k, c, 2) * D, st, dAx, sIn);
      }
    }
  }

  _debrisVoice(c, k, tf, st, dAx, sIn) {
    const when = this._when(tf); if (when < 0) return;
    const e = this.e, B = this.B, f = st.storm.funnel, cam = st.cam.pos, ea = st.storm.eye.amount;
    const u = (i) => h01(k, c, 10 + i), pick = (arr, i) => arr[Math.floor(u(i) * arr.length) % arr.length];
    const R = Math.max(f.eyeR * 1.2, f.width * 0.5, 25);
    const near = (rmin, rmax, y0, y1) => { const az = u(3) * TAU, r = rmin + (rmax - rmin) * u(4); return { x: cam.x + Math.cos(az) * r, y: cam.y + y0 + (y1 - y0) * u(5), z: cam.z + Math.sin(az) * r }; };
    const onRing = (rk, y0, y1) => { const phi = u(3) * TAU, rr = R * rk; return { x: f.pos.x + Math.cos(phi) * rr, y: f.pos.y + y0 + (y1 - y0) * u(5), z: f.pos.z - Math.sin(phi) * rr }; };
    const dist = (p) => Math.hypot(p.x - cam.x, p.y - cam.y, p.z - cam.z);
    const lvl = (db, p) => { const d = dist(p); return dbToGain(db + MIX.debrisDb + attDebris(d)); };
    const mk = (buf, db, p, o = {}) => { const d = dist(p); return this._voice(Object.assign({ buf, when, gain: lvl(db, p), pos: p, debris: true, lp: d > 300 ? clamp(fcAbs(d), 400, 9000) : 0, rate: 0.9 + 0.25 * u(6) }, o)); };
    switch (c) {
      case 0: { const p = near(30, 150, 2, 30); mk(pick(B.crash, 1), -7, p, { send: ['open', 0.3] }); break; }
      case 1: { const p = sIn > 0.3 ? near(10, 90, 1, 15) : onRing(0.9 + 0.3 * u(7), 3, 60); mk(pick(B.snap, 1), -8 + (sIn > 0.3 ? 0 : 9), p, { send: ['open', 0.2] }); break; }
      case 2: { const p = near(20, 100, 3, 25); mk(pick(B.rattle, 1), -2, p); break; }
      case 3: {
        const side = u(1) < 0.5 ? -1 : 1, az = u(3) * TAU, r0 = 40 + 50 * u(4), y = cam.y + 2 + 18 * u(5), ca = Math.cos(az), sa = Math.sin(az);
        const p0 = { x: cam.x + ca * r0 + sa * side * 60, y, z: cam.z + sa * r0 - ca * side * 60 }, p1 = { x: cam.x + ca * r0 - sa * side * 60, y: y + 6, z: cam.z + sa * r0 + ca * side * 60 };
        mk(pick(B.whoosh, 1), 0, p0, { pos2: p1, move: 0.9, gain: dbToGain(-5 + MIX.debrisDb - 4 * (r0 / 90)) }); break;
      }
      case 4: { const p = onRing(0.8 + 0.5 * u(7), 5, 40); mk(pick(B.rip, 1), -1 + 6 * (1 - sIn), p, { send: ['open', 0.3] }); break; }
      case 5: { const p = onRing(0.7 + 0.7 * u(7), 3, 40); mk(pick(B.crashFar, 1), 4, p, { send: ['open', 0.4], lp: clamp(fcAbs(dist(p)) * 0.7, 300, 6000) }); break; }
      case 6: { const p = onRing(0.8 + 0.5 * u(7), 8, 140), m = u(2) < 0.55, arr = m ? B.creak : B.groan; mk(pick(arr, 1), (m ? -4 : -14) + 8 * (1 - sIn), p, { send: ['open', 0.25] }); break; }
      case 7: { const p = onRing(0.9 + 0.35 * u(7), 10, 130), m = u(2) < 0.5, arr = m ? B.creak : B.groan; mk(pick(arr, 1), m ? -26 : -36, p, { lp: 700 + 700 * u(8), send: ['cathedral', 0.5 + 0.3 * ea] }); break; }
      case 8: { const p = onRing(0.8 + 0.6 * u(7), 8, 100), m = u(2) < 0.4, arr = m ? B.creak : B.groan; mk(pick(arr, 1), m ? 4 : -6, p, { send: ['open', 0.35], lp: clamp(fcAbs(dist(p)) * 0.8, 350, 4000) }); break; }
    }
  }
}
StormSfx.mask = null;
