// =====================================================================================================================
// THE EYE - INSTRUMENT LIBRARY FOR THE SCORE            src/audio/music_inst.js          export class Instruments
// 100% synthesized (Web Audio + buffers pre-rendered in JS at init), deterministic, band-limited, nothing above ~9 kHz.
// Nothing sounds until the score asks.  The score (src/audio/music.js) only sequences; every timbre lives here.
//
//   import { Instruments } from './music_inst.js';
//   const inst = new Instruments(engine);            // engine = the AudioEngine given to the layer ({ctx, buses, sends, filmToCtx, progress})
//   await inst.init();                               // Layer.init(): builds the persistent graph, pre-renders ~80 MB of buffers (~1-2 s, yields)
//   inst.stopAll([tFilm, {keep:['perc']}]);          // Layer.stop() : everything fades in ~30 ms, sequences are dropped.  keep = 'silence drop' (spares those families)
//   ...inst.pad(t, [...], {...})                     // Layer.schedule(a,b): call the instruments for the events with a <= t < b
//   inst.pump(b);                                    // END of Layer.schedule(a,b): only needed for sequences (roll / clock / pulse / arp)
//
// CONVENTIONS
//  * Every time argument is FILM SECONDS (the same clock as schedule(tFrom,tTo)).  Notes are MIDI numbers (60 = C4, 69 = A4 = 440 Hz;
//    the key of the film: D = 26 38 50 62 74 86 98).  Arrays of notes = one chord / one section (one handle for the whole chord).
//  * Events that are more than 0.25 s late (after a seek) are skipped (percussive) or JOIN with a fade-in for the time that remains
//    (sustained voices whose `dur` still covers `now`).  So at Layer.start(tFilm) simply re-issue the held notes with their ORIGINAL t and dur.
//  * Every play method returns a HANDLE (never null, never throws; a no-op handle if the event was skipped):
//        h.setLevel(t, x, tc=0.25)   level multiplier x (1 = as calibrated) approached with time constant ~tc/3 s  (use for state-driven swells)
//        h.fade(t0, t1, x)           linear level ramp from the current value to x between film times t0..t1
//        h.release(t, rel)           natural release (exponential, `rel` seconds; default = the voice's `release`)
//        h.stop(t)                   hard stop with a 25 ms fade (default now)
//        h.retune(t, midis, glide)   glide the held notes to new pitches (sustained voices; notes map index-to-index)
//        h.setBright(t, b01, tc)     move the filter of pad/strings/cello/brass/choir/drone  (0 dark .. 1 open, 0.5 = as created)
//        h.setVowel(t, 'ah'|'oh'|'oo'|'eh'|'ee', tc)   choir only
//        h.alive  (bool)  h.kind  h.t0
//    Group handles (arp / roll / strings pizz) have stop(t), release(t), setLevel(t,x).
//  * Common options: level (linear, 1 = calibrated nominal; sustained voices) | vel 0..1 (struck voices, default 0.8) | pan -1..1
//    (default: pitch-dependent for plucks, 0 for sustained: the chorus makes pads/strings/choir wide anyway) | send (multiplier of the
//    family's reverb send, default 1, 0 = dry) | dur (seconds the note is HELD; omit = struck: rings out / sustained: until h.release())
//    attack / release (seconds).  Level of the family: inst.setFamilyLevel(name, x, t, tc) (names: pluck pad strings choir glass shim brass
//    drone perc riser air; shim = glassPad + shimmer, glass = bell hits,
//    brass also holds the braam, perc = drums / ticks / heartbeat); reverb mix of a family: inst.setSends(name, {hall, cathedral, room, open}, t, tc).
//
// LEVELS  (measured offline at the music bus, before the master chain; peak dBFS of the louder channel, one note, default options, level=1):
//   piano -12..-16 | harp -14..-16 | pizz -15 | glass/bell/celesta -16..-18 | taiko -11 | timpani -12 | boom -8 | braam -5.6 | heartbeat -14 | tick -24
//   cymbal -19 | pad -17 (4-chord -21) | strings -17 | cello -14 | choir -17 (4-chord -14) | brass -17 | drone -24 | glassPad -17 | shimmer -22
//   air -20..-22 | riser -16 | shepard -16.  Sustained voices keep roughly constant RMS whatever the chord size.  EVERYTHING at once ~ -3 dBFS, a
//   realistic 6-8 voice tutti ~ -6 dBFS.  Reverb: default sends give a wet tail ~ -10..-18 dB under the note; `send` 2..3 = "ethereal".
// INSTRUMENTS
//  STRUCK (buffer based, cheap: 3-4 nodes per note)
//   pluck(t, midi, {kind:'piano'|'harp'|'pizz', vel=.8, dur, pan, send, bright=1})   piano = soft felt piano (additive, 2-stage decay, beating
//         unison strings, hammer thump); harp = clean plucked string, blooming top; pizz = Karplus-Strong pizzicato (cello/bass).  midi 28..100
//   bell(t, midi, {kind:'glass'|'bell'|'celesta', vel=.8, pan, send, dur})           glass = crystalline inharmonic partials, 7 s ring;
//         bell = church/tubular; celesta = harmonic music-box.  midi ~48..100.  `dur` damps the ring.
//   taiko(t, {pitch=38, vel=.9, pan, send, kind:'taiko'|'timpani'})  /  timpani(t, {pitch=43, ...})   pitched membrane + beater noise
//   boom(t, {level=1, pitch=26, send})            sub boom: 90 Hz -> 37 Hz drop + harmonics + impact noise + rumble (7 s)
//   braam(t, {midis=[26,38,45,50,53], dur=3.2, attack, release, level=1, send})   the BRAAAM: saturated low saw stack + sub + boom, filter sweep
//   heartbeat(t, {vel=.8, gap=0.30, send})        lub-dub (soft kick pair + sub); second beat `gap` s later at 70 %
//   tick(t, {vel=.7, pitch=0|1, pan})             clock tick (0) / tock (1), wood-like
//   cymbal(t, {kind:'swell'|'crash', dur=4, tail=2.5, level=1, pan})   metallic noise swell (rises over dur, then rings `tail`) or crash
//  SUSTAINED (oscillator based, one handle per chord; ~15-30 nodes)
//   pad(t, midis, {dur, attack=2.5, release=3.5, level=1, bright=.5, movement=1, pan, send})       warm detuned-saw pad: 2-3 saws per note + sub on the lowest note, 24 dB/oct
//         low-pass that opens during the attack and breathes (slow LFO), chorus.
//   strings(t, midis, {kind:'legato'|'trem'|'pizz', dur, attack=.9, release=1.6, level=1, bright=.5, vibrato=1, pan, send})   ensemble: 3-4 detuned saws per
//         note + body resonances + vibrato (+ tremolo 9 Hz / pizz = KS plucks with a tiny strum)
//   cello(t, midi|[midis], {dur, attack=.22, release=.7, level=1, bright=.5, vibrato=1, pan, send})   solo lead: bowed-string saw + body formants,
//         delayed expressive vibrato, bow noise, bite at the attack; h.retune(t, midi, glide) = portamento
//   choir(t, midis, {vowel='ah', vowelTo, morph=3, dur, attack=1.6, release=2.5, level=1, bright=.5, breath=1, pan, send})   formant choir (glottal-like
//         wave, 2-3 detuned voices per note, 4 parallel formant filters, breath noise); voice type (bass/tenor/alto/soprano) follows the mean pitch
//   glassPad(t, midis, {dur, attack=1.8, release=3, level=1, pan, send})   glass-harmonica: pure sines + beating twins + 2.76x / 5.4x partials
//   shimmer(t, midis, {dur, attack=3, release=4, level=1, pan, send})        high bed of beating sine pairs (use midis 84..100)
//   brass(t, midis, {dur, attack=1.4, release=1.2, level=1, bright=.6, growl=.12, vibrato=0, pan, send})   low-brass swell: saw stack -> saturation -> opening
//         low-pass, growl AM
//   drone(t, midis=[26], {dur, attack=6, release=6, level=1, warmth=.4, movement=1, send})   sub drone: sines + saturated harmonics + slow saw body
//   air(t, {kind:'breath'|'wind'|'whistle', dur=4, midi (whistle), attack, release, level=1, pan, send})   noise textures
//  RISERS (automation based)
//   riser(t0, t1, {from=250, to=7000, q0=.7, q1=3, power=2.2, end:'cut'|'decay'|'hold', tail=1.5, level=1, tone, pan, send})   filtered-noise riser
//   shepard(t0, t1, {dir=+1|-1, rate=0.4 (octaves/s), base=30 (Hz), octaves=8, fadeIn, fadeOut, level=1, timbre:'tri'|'sine'|'saw', end:'cut'|'decay', pan, send})
//  SEQUENCES (need inst.pump(tTo) at the end of schedule(); lazily create voices, so long rolls cost nothing)
//   roll(t0, t1, {kind, pitch, rate0=7, rate1=14 (hits/s), velFrom=.25, velTo=.9, accent=true, send})  taiko/timpani roll, alternating hands
//   clock(t0, t1, {rate=2 (ticks/s), rateTo, vel=.6, accentEvery=0})
//   pulse(t0, t1, {bpm0=54, bpm1=96, vel0=.4, vel1=1, gap})   heartbeat train, accelerating
//   arp(t0, midis, {step=.25, kind, vel, velStep, dur, pan, ...pluck options})   plucks on a grid (also kind:'glass' etc. via `inst:'bell'`)
//   (static) Instruments.rollHits(t0,t1,o) -> [{t,vel,pan,rate,accent?}]  pure helper if the score wants to expand rolls itself.
//
// ENGINE USE: out -> engine.buses.music (dry) and engine.sends.{hall,cathedral,room,open} (wet) through persistent per-family nodes;
//  a shared stereo chorus (pad/strings/choir/brass) widens the sustained instruments.  Live nodes: ~4 per plucked note, 15-30 per chord voice;
//  inst.stats.peakNodes / inst.liveNodes report it.  No timers, no Math.random(), no Date: pure function of the film times you pass.
// =====================================================================================================================
import { noiseBuffer, pluckBuffer, makeSaturator, midiToHz, clamp, lerp, mulberry32 } from './util.js';

const TAU = Math.PI * 2;
const mtof = midiToHz;
const yieldNow = () => new Promise((r) => setTimeout(r, 0));
const db2g = (db) => Math.pow(10, db / 20);
/** deterministic hash -> [0,1) (used instead of a running RNG so that voices are a pure function of (time, note)) */
const hash01 = (a, b = 0, c = 0) => {
  let h = (Math.imul(a | 0, 0x9E3779B1) ^ Math.imul(b | 0, 0x85EBCA6B) ^ Math.imul(c | 0, 0xC2B2AE35)) >>> 0;
  h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D) >>> 0; h ^= h >>> 12; h = Math.imul(h, 0x297A2D39) >>> 0; h ^= h >>> 15;
  return (h >>> 0) / 4294967296;
};
const hold = (p, t) => { if (p.cancelAndHoldAtTime) p.cancelAndHoldAtTime(t); else p.cancelScheduledValues(t); };
/** schedule fn(0..1) over [t0, t0+dur] as n linear segments */
function rampCurve(param, t0, dur, fn, n = 24) {
  param.setValueAtTime(fn(0), t0);
  for (let i = 1; i <= n; i++) param.linearRampToValueAtTime(fn(i / n), t0 + (dur * i) / n);
}

// ---------------------------------------------------------------------------------------------------------------------
// persistent families: [trim dB, reverb sends (relative to source RMS), chorus send]
// ---------------------------------------------------------------------------------------------------------------------
const FAMS = {
  pluck:   { sends: { hall: 0.42, room: 0.05 } },
  pad:     { sends: { hall: 0.45, cathedral: 0.22 }, chorus: 0.85 },
  strings: { sends: { hall: 0.42, cathedral: 0.18 }, chorus: 0.80 },
  choir:   { sends: { cathedral: 0.50, hall: 0.18 }, chorus: 0.75 },
  glass:   { sends: { hall: 0.50, cathedral: 0.30 } },
  shim:    { sends: { hall: 0.50, cathedral: 0.30 }, chorus: 0.8 },
  brass:   { sends: { hall: 0.22, cathedral: 0.22 }, chorus: 0.35 },
  drone:   { sends: { hall: 0.08 } },
  perc:    { sends: { open: 0.14, hall: 0.22 } },
  riser:   { sends: { hall: 0.22, cathedral: 0.10 } },
  air:     { sends: { hall: 0.35, cathedral: 0.15 } },
};

// calibrated voice gains (linear, applied at the voice's level node; level=1 reaches the documented peak)
const G = {
  piano: 0.255, harp: 0.27, pizz: 0.34, glass: 0.22, bell: 0.28, celesta: 0.30,
  taiko: 0.32, timpani: 0.30, boom: 0.42, heartA: 0.22, heartB: 0.17, tick: 0.07,
  pad: 0.03, strings: 0.04, cello: 0.058, choir: 0.077, glassPad: 0.045, shimmer: 0.02, brass: 0.065, drone: 0.042, braam: 0.14,
  breath: 0.22, wind: 0.28, whistle: 1.7, cymbal: 0.33, riser: 0.5, shepard: 0.063,
};

const VOWELS = {   // formant Hz (F1..F4) and dB, mixed male/female adult values; scaled by voice type
  ah: { f: [780, 1150, 2750, 3700], db: [0, -5, -20, -28], trim: 0 },
  oh: { f: [480, 830, 2700, 3600], db: [0, -9, -23, -30], trim: -2.3 },
  oo: { f: [340, 780, 2500, 3500], db: [0, -13, -26, -32], trim: -8.3 },
  eh: { f: [560, 1950, 2600, 3500], db: [0, -8, -17, -26], trim: -3.4 },
  ee: { f: [290, 2300, 3000, 3700], db: [0, -13, -17, -26], trim: -12.8 },
};
const FORMANT_Q = [4, 5, 6, 6];
const TILT = 1.45;      // spectral tilt exponent of the glottal wave (amp ~ k^-TILT), compensated in the formant gains

// ---------------------------------------------------------------------------------------------------------------------
// offline renderers (pure functions of their arguments; mono Float32Array unless noted)
// ---------------------------------------------------------------------------------------------------------------------
/** add one exponentially decaying sinusoid (recursive oscillator, exact pitch) with a 2-stage decay */
function addPartial(out, sr, p) {
  const n = out.length, w = (TAU * p.f) / sr;
  if (w >= Math.PI * 0.92 || p.a < 1e-6) return;
  const c2 = 2 * Math.cos(w);
  let y1 = Math.sin(p.ph - w), y0 = Math.sin(p.ph);
  const d1 = Math.exp(-1 / (p.t1 * sr)), d2 = Math.exp(-1 / ((p.t2 || p.t1) * sr));
  const w1 = p.w1 === undefined ? 1 : p.w1;
  let e1 = p.a * w1, e2 = p.a * (1 - w1);
  const floor = p.a * 2e-5;
  for (let i = 0; i < n; i++) {
    const e = e1 + e2;
    if (e < floor) break;
    out[i] += e * y0;
    const y2 = c2 * y0 - y1; y1 = y0; y0 = y2; e1 *= d1; e2 *= d2;
  }
}
function addThump(out, sr, rnd, amp, lp, tau) {
  const a = 1 - Math.exp((-TAU * lp) / sr), m = Math.min(out.length, Math.round(tau * 8 * sr));
  let s = 0;
  for (let i = 0; i < m; i++) { s += a * ((rnd() * 2 - 1) - s); out[i] += amp * s * Math.exp(-i / (tau * sr)); }
}
function finish(out, sr, peak, fadeSec, attackSec) {
  const n = out.length;
  const na = Math.max(1, Math.round((attackSec || 0.001) * sr));
  for (let i = 0; i < na && i < n; i++) { const r = i / na; out[i] *= r * r * (3 - 2 * r); }
  let pk = 0;
  for (let i = 0; i < n; i++) { const v = Math.abs(out[i]); if (v > pk) pk = v; }
  const g = peak / (pk + 1e-12), nf = Math.min(n >> 1, Math.round(fadeSec * sr));
  for (let i = 0; i < n; i++) out[i] *= g;
  for (let i = 0; i < nf; i++) { const f = Math.cos(((i + 1) / nf) * Math.PI * 0.5); out[n - nf + i] *= f * f; }
  return out;
}

/** soft felt piano (harp = false) or harp (true) note, exact pitch, f0 = mtof(m) */
function renderString(sr, m, harp) {
  const f0 = mtof(m), rnd = mulberry32(0x51A0 + m * 131 + (harp ? 7 : 0));
  const P = harp
    ? { t60: 6.2 * Math.pow(2, -(m - 60) / 19), B: 3e-6, tilt: 1.0, comb: 0.23, cf: 0.25, fh: 6800, fast: 0, dk: 0.9, lenK: 0.8, lmin: 2.2, att: 0.0008, thump: 0.5, tlp: 2600, ttau: 0.002, twin: 0.3, kmax: 30 }
    : { t60: Math.min(11, 9 * Math.pow(2, -(m - 48) / 18)), B: 1.6e-4 * Math.pow(2, (m - 52) / 11), tilt: 1.05, comb: 1 / 7.6, cf: 0.35, fh: 5200, fast: 0.62, dk: 0.45, lenK: 0.62, lmin: 2.4, att: 0.0016, thump: 0.55, tlp: 800, ttau: 0.007, twin: 0.55, kmax: 28 };
  const len = clamp(P.t60 * P.lenK + 1.0, P.lmin, 6.6);
  const n = Math.round(len * sr), out = new Float32Array(n);
  const tau1 = P.t60 / 6.9;
  for (let k = 1; k <= P.kmax; k++) {
    const fk = k * f0 * Math.sqrt((1 + P.B * k * k) / (1 + P.B));
    if (fk > 9000) break;
    let a = Math.pow(k, -P.tilt) * (P.cf + (1 - P.cf) * Math.abs(Math.sin(Math.PI * k * P.comb))) * Math.exp(-Math.pow(fk / P.fh, 2));
    if (f0 < 140 && k === 1) a *= 0.55;
    const tk = tau1 / (1 + P.dk * Math.pow(k - 1, 1.2));
    const base = P.fast > 0 ? { t1: tk * 0.24, t2: tk * 1.5, w1: P.fast } : { t1: tk * 1.0 };
    const twin = k <= 10 ? P.twin : 0;
    addPartial(out, sr, { f: fk, a: a * (1 - 0.5 * twin), ph: rnd() * TAU, ...base });
    if (twin > 0) {
      const cents = 0.7 + 1.1 * rnd();
      addPartial(out, sr, { f: fk * Math.pow(2, cents / 1200), a: a * 0.5 * twin * 1.6, ph: rnd() * TAU, ...base });
    }
  }
  addThump(out, sr, rnd, P.thump, P.tlp, P.ttau);
  return finish(out, sr, 0.9, Math.min(0.6, len * 0.25), P.att);
}

const STRIKE = {      // rows: [ratio, amp, decay fraction of len (T60), twin detune cents (0 = none)]
  glass:   { len: 7.0, tick: 0.05, stereo: true, rows: [[1, 1, 1, 1.1], [2.0, 0.40, 0.52, 0], [2.76, 0.30, 0.46, 0.9], [3.0, 0.17, 0.34, 0], [4.07, 0.12, 0.26, 0], [5.40, 0.11, 0.20, 0], [8.93, 0.05, 0.10, 0]] },
  bell:    { len: 8.5, tick: 0.10, stereo: false, rows: [[0.5, 0.42, 1, 0], [1, 1, 0.9, 1.3], [1.183, 0.62, 0.75, 0], [1.506, 0.34, 0.6, 0], [2.0, 0.5, 0.5, 0], [2.514, 0.26, 0.38, 0], [3.011, 0.2, 0.3, 0], [4.166, 0.14, 0.22, 0], [5.433, 0.09, 0.14, 0], [6.796, 0.06, 0.1, 0]] },
  celesta: { len: 3.8, tick: 0.08, stereo: false, rows: [[1, 1, 1, 0.8], [2.0, 0.55, 0.55, 0], [3.0, 0.32, 0.38, 0], [4.0, 0.2, 0.26, 0], [5.04, 0.12, 0.2, 0], [6.1, 0.08, 0.14, 0]] },
};
/** struck bell-like tone -> [Float32Array] or [L, R] */
function renderStrike(sr, m, kind) {
  const S = STRIKE[kind], f0 = mtof(m), chs = S.stereo ? 2 : 1, n = Math.round(S.len * sr), res = [];
  for (let ch = 0; ch < chs; ch++) {
    const rnd = mulberry32(0xB311 + m * 17 + ch * 101 + kind.length), out = new Float32Array(n), det = ch ? 1.00035 : 1;
    for (const [r, a, dec, twin] of S.rows) {
      const f = f0 * r * det, tau = Math.max(0.02, (S.len * dec) / 6.9);
      if (f > 9500) continue;
      const amp = a * (f > 3500 ? Math.exp(-(f - 3500) / 3500) : 1);
      addPartial(out, sr, { f, a: amp, t1: tau, ph: rnd() * TAU });
      if (twin) addPartial(out, sr, { f: f * Math.pow(2, (twin * (ch ? 1.6 : 1)) / 1200), a: amp * 0.7, t1: tau * 0.92, ph: rnd() * TAU });
    }
    const nt = Math.round(0.005 * sr); let pv = 0;
    for (let i = 0; i < nt; i++) { const wv = rnd() * 2 - 1, hp = wv - pv; pv = wv; const e = 1 - i / nt; out[i] += hp * e * e * S.tick; }
    res.push(out);
  }
  for (const o of res) finish(o, sr, 0.9, 0.7, 0.0015);
  return res;
}

const DRUMS = {       // modes: [ratio, amp, T60 s, glide(rel. pitch overshoot)]
  taiko:   { len: 2.2, gt: 0.05, modes: [[1, 1, 0.9, 0.30], [1.5, 0.55, 0.55, 0.18], [1.99, 0.42, 0.42, 0.12], [2.44, 0.26, 0.30, 0.08], [2.89, 0.16, 0.22, 0.06], [3.5, 0.08, 0.15, 0.04]], noise: [0.9, 3200, 0.005], sub: [0.55, 0.30] },
  timpani: { len: 3.4, gt: 0.07, modes: [[1, 1, 2.2, 0.10], [1.5, 0.75, 1.7, 0.07], [1.99, 0.55, 1.2, 0.05], [2.44, 0.3, 0.8, 0.04], [2.9, 0.15, 0.5, 0.03]], noise: [0.38, 2500, 0.004], sub: [0.25, 0.4] },
};
function renderDrum(sr, m, kind) {
  const D = DRUMS[kind], f0 = mtof(m), n = Math.round(D.len * sr), out = new Float32Array(n), rnd = mulberry32(0xD00D + m);
  for (const [r, a, t60, gl] of D.modes) {
    const fj = f0 * r, tau = t60 / 6.9; let ph = 0;
    for (let i = 0; i < n; i++) {
      const t = i / sr, e = a * Math.exp(-t / tau);
      if (e < 1e-4) break;
      ph += (TAU * fj * (1 + gl * Math.exp(-t / D.gt))) / sr;
      out[i] += e * Math.sin(ph);
    }
  }
  { // sub body
    const fs = f0 * 0.5; let ph = 0;
    for (let i = 0; i < n; i++) { const t = i / sr, e = D.sub[0] * Math.exp(-t / D.sub[1]) * (1 - Math.exp(-t / 0.004)); if (e < 1e-4) break; ph += (TAU * fs * (1 + 0.2 * Math.exp(-t / 0.05))) / sr; out[i] += e * Math.sin(ph); }
  }
  addThump(out, sr, rnd, D.noise[0], D.noise[1], D.noise[2]);
  return finish(out, sr, 0.9, 0.3, 0.0008);
}
function renderBoom(sr) {
  const len = 7, n = Math.round(len * sr), out = new Float32Array(n), rnd = mulberry32(0xB00B);
  const fb = 36.71; let ph = 0, s1 = 0, s2 = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, f = fb * (1 + 1.45 * Math.exp(-t / 0.2));
    ph += (TAU * f) / sr;
    const a = (1 - Math.exp(-t / 0.005)) * (0.7 * Math.exp(-t / 1.5) + 0.3 * Math.exp(-t / 3.2));
    let s = a * Math.sin(ph) + 0.55 * a * Math.exp(-t / 0.9) * Math.sin(2 * ph + 0.3) + 0.3 * a * Math.exp(-t / 0.5) * Math.sin(3 * ph + 0.7) + 0.14 * a * Math.exp(-t / 0.3) * Math.sin(4 * ph);
    s1 += 0.012 * ((rnd() * 2 - 1) - s1); s2 += 0.05 * (s1 - s2);          // rumble (low-passed noise ~ 60..90 Hz)
    out[i] = s + 14 * s2 * (1 - Math.exp(-t / 0.08)) * Math.exp(-t / 1.8);
  }
  // impact crack: noise burst, 4-pole low-pass at ~2.2 kHz (a thump, nothing above ~5 kHz)
  const nc = Math.round(0.5 * sr), crack = new Float32Array(nc), ka = 1 - Math.exp((-TAU * 2200) / sr);
  let y1 = 0, y2 = 0, y3 = 0, y4 = 0;
  for (let i = 0; i < nc; i++) {
    y1 += ka * ((rnd() * 2 - 1) - y1); y2 += ka * (y1 - y2); y3 += ka * (y2 - y3); y4 += ka * (y3 - y4);
    crack[i] = 1.6 * y4 * Math.exp(-i / (0.05 * sr)) * (1 - Math.exp(-i / (0.0008 * sr)));
  }
  for (let i = 0; i < nc; i++) out[i] += crack[i];
  return finish(out, sr, 0.95, 0.8, 0.002);
}
function renderHeart(sr, which) {
  const n = Math.round(0.7 * sr), out = new Float32Array(n), rnd = mulberry32(0x4EA7 + which);
  const f1 = which ? 54 : 46, f2 = which ? 92 : 78, tau = which ? 0.085 : 0.11; let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, f = f1 + (f2 - f1) * Math.exp(-t / 0.045);
    ph += (TAU * f) / sr;
    const e = (1 - Math.exp(-t / 0.003)) * Math.exp(-t / tau);
    out[i] = e * (Math.sin(ph) + 0.55 * Math.exp(-t / 0.07) * Math.sin(2 * ph + 0.4) + 0.3 * Math.exp(-t / 0.05) * Math.sin(3 * ph + 0.9));
  }
  addThump(out, sr, rnd, 0.9, 280, 0.02);
  return finish(out, sr, 0.9, 0.2, 0.002);
}
function renderTick(sr, which) {
  const n = Math.round(0.16 * sr), out = new Float32Array(n), rnd = mulberry32(0x71C + which);
  const modes = which ? [[1180, 1, 0.032], [2490, 0.5, 0.016], [640, 0.4, 0.045]] : [[2350, 1, 0.014], [4710, 0.45, 0.007], [980, 0.35, 0.022]];
  for (const [f, a, tau] of modes) addPartial(out, sr, { f, a, t1: tau, ph: rnd() * TAU });
  let pv = 0; const nt = Math.round(0.0015 * sr);
  for (let i = 0; i < nt; i++) { const wv = rnd() * 2 - 1, hp = wv - pv; pv = wv; out[i] += hp * (1 - i / nt) * 0.22; }
  return finish(out, sr, 0.9, 0.04, 0.0003);
}

// ---------------------------------------------------------------------------------------------------------------------
// handles / voices
// ---------------------------------------------------------------------------------------------------------------------
const noop = () => NOOP;
const NOOP = Object.freeze({
  alive: false, kind: 'none', t0: 0, setLevel: noop, fade: noop, release: noop, stop: noop, retune: noop, setBright: noop, setVowel: noop,
});

class Voice {
  constructor(inst, kind, fam) {
    this.inst = inst; this.kind = kind; this.fam = fam;
    this.nodes = []; this.srcs = []; this.live = 0; this.dead = false;
    this.env = null; this.lvl = null; this.base = 1; this.rel = 1; this.relC = Infinity;
    this.lps = []; this.lpBase = 0; this.oscs = []; this.bank = null; this.t0 = 0;
    this.id = ++inst._vid; inst._voices.add(this); inst.stats.voices++;
  }
  add(n) { this.nodes.push(n); const I = this.inst; I._nodes++; if (I._nodes + I._perm > I.stats.peakNodes) I.stats.peakNodes = I._nodes + I._perm; return n; }
  start(src, c, off) {
    this.srcs.push(src); this.live++;
    src.onended = () => { if (--this.live <= 0) this._dispose(); };
    if (off !== undefined) src.start(c, off); else src.start(c);
    return src;
  }
  _dispose() {
    if (this.dead) return; this.dead = true;
    for (const n of this.nodes) { try { n.disconnect(); } catch (e) { /* */ } }
    this.inst._nodes -= this.nodes.length; this.inst._voices.delete(this); this.nodes = []; this.srcs = []; this.oscs = []; this.lps = [];
  }
  get alive() { return !this.dead; }
  _c(tFilm) { return this.inst._ctxTime(tFilm); }
  _stopAt(c) { for (const s of this.srcs) { try { s.stop(c); } catch (e) { /* */ } } }
  setLevel(tFilm, x, tc = 0.25) {
    if (this.dead || !this.lvl) return this;
    const c = this._c(tFilm), p = this.lvl.gain;
    hold(p, c); p.setTargetAtTime(Math.max(0, x) * this.base, c, Math.max(0.003, tc / 3));
    return this;
  }
  fade(t0, t1, x) {
    if (this.dead || !this.lvl) return this;
    const c0 = this._c(t0), c1 = Math.max(c0 + 0.01, this.inst._ctxTime(t1)), p = this.lvl.gain;
    hold(p, c0); p.linearRampToValueAtTime(Math.max(0, x) * this.base, c1);
    return this;
  }
  release(tFilm, rel) { return this._releaseC(this._c(tFilm), rel); }
  _releaseC(c, rel) {
    if (this.dead || !this.env || this.relC <= c + 1e-4) return this;
    rel = Math.max(0.02, rel === undefined ? this.rel : rel);
    this.relC = c;
    const g = this.env.gain; hold(g, c); g.setTargetAtTime(0, c, rel / 5);
    for (const f of this.lps) { hold(f.detune, c); f.detune.setTargetAtTime(this.lpBase - 700, c, rel / 3); }
    this._stopAt(c + rel * 1.4 + 0.05);
    return this;
  }
  stop(tFilm) { return this._stopC(tFilm === undefined ? this.inst.ctx.currentTime : this._c(tFilm)); }
  _stopC(c) {
    if (this.dead) return this;
    const p = (this.lvl || this.env).gain; hold(p, c); p.setTargetAtTime(0, c, 0.007);
    this.relC = Math.min(this.relC, c); this._stopAt(c + 0.06);
    return this;
  }
  retune(tFilm, midis, glide = 0.35) {
    if (this.dead) return this;
    const c = this._c(tFilm), m = [].concat(midis);
    for (const o of this.oscs) {
      const mm = m[Math.min(o.i, m.length - 1)], f = mtof(mm) * o.mult;
      hold(o.osc.frequency, c);
      if (glide <= 0.004) o.osc.frequency.setValueAtTime(f, c); else o.osc.frequency.setTargetAtTime(f, c, glide / 3);
    }
    return this;
  }
  setBright(tFilm, b, tc = 0.5) {
    if (this.dead) return this;
    const c = this._c(tFilm); this.lpBase = (clamp(b, 0, 1) - 0.5) * 2400;
    for (const f of this.lps) { hold(f.detune, c); f.detune.setTargetAtTime(this.lpBase, c, Math.max(0.01, tc / 3)); }
    return this;
  }
  setVowel(tFilm, vowel, tc = 0.6) {
    if (this.dead || !this.bank) return this;
    const c = this._c(tFilm), B = this.bank, V = VOWELS[vowel] || VOWELS.ah, f0max = B.f0max;
    for (let j = 0; j < 4; j++) {
      const fr = Math.max(V.f[j] * B.scale, j === 0 ? f0max * 1.05 : 0);
      hold(B.bp[j].frequency, c); B.bp[j].frequency.setTargetAtTime(fr, c, Math.max(0.01, tc / 3));
      hold(B.g[j].gain, c); B.g[j].gain.setTargetAtTime(formantGain(V, j, B.scale, B.bright), c, Math.max(0.01, tc / 3));
    }
    return this;
  }
}
const formantGain = (V, j, scale, bright) => db2g(V.db[j] + (V.trim || 0) + (j >= 2 ? (bright - 0.5) * 10 : 0)) * Math.pow((V.f[j] * scale) / (V.f[0] * scale), TILT) * 1.6;

class Group {
  constructor(items) { this.items = items; this.kind = 'group'; this.t0 = items.length ? items[0].t0 : 0; }
  get alive() { return this.items.some((v) => v.alive); }
  add(h) { this.items.push(h); return this; }
  stop(t) { for (const v of this.items) v.stop(t); return this; }
  release(t, r) { for (const v of this.items) v.release(t, r); return this; }
  setLevel(t, x, tc) { for (const v of this.items) v.setLevel(t, x, tc); return this; }
  fade(a, b, x) { for (const v of this.items) v.fade(a, b, x); return this; }
  retune() { return this; } setBright() { return this; } setVowel() { return this; }
}

// ---------------------------------------------------------------------------------------------------------------------
// Instruments
// ---------------------------------------------------------------------------------------------------------------------
export class Instruments {
  constructor(engine, opts = {}) {
    if (!engine || !engine.ctx) throw new Error('Instruments: engine.ctx missing');
    this.e = engine; this.ctx = engine.ctx; this.sr = engine.ctx.sampleRate; this.opts = opts;
    this.fams = {}; this.bufs = {}; this.noise = {}; this._voices = new Set(); this._seqs = [];
    this._nodes = 0; this._perm = 0; this._vid = 0; this.ready = false; this._warned = new Set();
    this.stats = { voices: 0, late: 0, peakNodes: 0, buffers: 0, bufferMB: 0 };
  }
  get liveNodes() { return this._nodes + this._perm; }

  // ------------------------------------------------------------------------------------------------------------
  async init() {
    if (this.ready) return this;
    const ctx = this.ctx, sr = this.sr, e = this.e, prog = (f, l) => { if (e.progress) e.progress(f, 'score: ' + l); };
    this._buildGraph();
    const lite = !!this.opts.lite, step = lite ? 1.5 : 1;
    const mk = (n, ch, fill) => { const b = ctx.createBuffer(ch, n, sr); return b; };
    const put = (arrs) => { const b = ctx.createBuffer(arrs.length, arrs[0].length, sr); arrs.forEach((a, i) => b.getChannelData(i).set(a)); this.stats.buffers++; this.stats.bufferMB += (arrs.length * arrs[0].length * 4) / 1048576; return b; };
    const grid = (a, b, s) => { const r = []; for (let m = a; m <= b + 1e-6; m += s * step) r.push(Math.round(m)); return r; };
    const vgrid = (a, b) => { const r = []; for (let m = a; m <= b; m += (m < a + 8 || m > b - 10) ? 4 : 2) r.push(m); return r; };
    const jobs = [];
    jobs.push(['noise', () => { this.noise.white = noiseBuffer(ctx, 'white', 6, 11); this.noise.pink = noiseBuffer(ctx, 'pink', 8, 12); }]);
    this.bufs.piano = []; this.bufs.harp = []; this.bufs.pizz = [];
    for (const m of vgrid(36, 96)) jobs.push(['piano', () => this.bufs.piano.push({ m, buf: put([renderString(sr, m, false)]) })]);
    for (const m of vgrid(40, 100)) jobs.push(['harp', () => this.bufs.harp.push({ m, buf: put([renderString(sr, m, true)]) })]);
    for (const m of grid(28, 64, 3)) jobs.push(['pizz', () => { const b = pluckBuffer(ctx, { freq: mtof(m), seconds: 2.0, brightness: 0.5, damping: 0.62, seed: 31 }); this.stats.buffers++; this.stats.bufferMB += b.length * 4 / 1048576; this.bufs.pizz.push({ m, buf: b }); }]);
    this.bufs.glass = []; this.bufs.bell = []; this.bufs.celesta = [];
    for (const m of grid(62, 98, 6)) jobs.push(['glass', () => this.bufs.glass.push({ m, buf: put(renderStrike(sr, m, 'glass')) })]);
    for (const m of grid(46, 82, 6)) jobs.push(['bell', () => this.bufs.bell.push({ m, buf: put(renderStrike(sr, m, 'bell')) })]);
    for (const m of grid(64, 96, 4)) jobs.push(['celesta', () => this.bufs.celesta.push({ m, buf: put(renderStrike(sr, m, 'celesta')) })]);
    this.bufs.taiko = []; this.bufs.timpani = [];
    for (const m of [31, 36, 41]) jobs.push(['taiko', () => this.bufs.taiko.push({ m, buf: put([renderDrum(sr, m, 'taiko')]) })]);
    for (const m of [38, 43, 48, 53]) jobs.push(['timpani', () => this.bufs.timpani.push({ m, buf: put([renderDrum(sr, m, 'timpani')]) })]);
    jobs.push(['boom', () => { this.bufs.boom = put([renderBoom(sr)]); }]);
    jobs.push(['heart', () => { this.bufs.heart = [put([renderHeart(sr, 0)]), put([renderHeart(sr, 1)])]; }]);
    jobs.push(['tick', () => { this.bufs.tick = [put([renderTick(sr, 0)]), put([renderTick(sr, 1)])]; }]);
    jobs.push(['waves', () => this._makeWaves()]);
    for (let i = 0; i < jobs.length; i++) {
      jobs[i][1]();
      if (i % 2 === 1 || jobs[i][0] === 'noise') { prog(i / jobs.length, jobs[i][0]); await yieldNow(); }
    }
    prog(1, 'ready');
    this.ready = true;
    return this;
  }

  _makeWaves() {
    const ctx = this.ctx, N = 65, re = new Float32Array(N), im = new Float32Array(N);
    for (let k = 1; k < N; k++) im[k] = Math.pow(k, -TILT);                       // glottal-like source: -8.7 dB/oct
    this.wGlottal = ctx.createPeriodicWave(re, im);
  }

  // ------------------------------------------------------------------------------------------------------------
  // persistent graph: one dry + one wet bus per family, a shared stereo chorus
  // ------------------------------------------------------------------------------------------------------------
  _gain(v = 1) { const g = this.ctx.createGain(); g.gain.value = v; this._perm++; return g; }
  _buildGraph() {
    const ctx = this.ctx, e = this.e, music = e.buses.music;
    // shared chorus (wet only, two decorrelated hard-panned taps on a mono sum, high-passed so the bass stays centred)
    const cin = this._gain(1); cin.channelCount = 1; cin.channelCountMode = 'explicit';
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 230; hp.Q.value = 0.5; this._perm++;
    cin.connect(hp);
    const cout = this._gain(0.8); cout.connect(music);
    for (const side of [-1, 1]) {
      const d = ctx.createDelay(0.06); d.delayTime.value = side < 0 ? 0.0165 : 0.0215; this._perm++;
      const lfo = ctx.createOscillator(); lfo.type = 'sine'; lfo.frequency.value = side < 0 ? 0.27 : 0.21; this._perm++;
      const lg = this._gain(side < 0 ? 0.0032 : -0.0036); lfo.connect(lg); lg.connect(d.delayTime); lfo.start(0);
      const p = ctx.createStereoPanner(); p.pan.value = side; this._perm++;
      hp.connect(d); d.connect(p); p.connect(cout);
    }
    this.chorus = { in: cin, out: cout };
    for (const name of Object.keys(FAMS)) {
      const f = FAMS[name], dry = this._gain(1), wet = this._gain(1);
      dry.connect(music);
      const fam = { name, dry, wet, sendG: {}, level: 1, cfg: f };
      for (const k of Object.keys(f.sends || {})) {
        if (!e.sends || !e.sends[k]) continue;
        const sg = this._gain(f.sends[k]); wet.connect(sg); sg.connect(e.sends[k]); fam.sendG[k] = sg;
      }
      if (f.chorus) { const cs = this._gain(f.chorus); dry.connect(cs); cs.connect(cin); fam.chorusG = cs; }
      this.fams[name] = fam;
    }
  }

  setFamilyLevel(name, x, tFilm, tc = 0.3) {
    const f = this.fams[name]; if (!f) return;
    const c = tFilm === undefined ? this.ctx.currentTime : this._ctxTime(tFilm);
    for (const p of [f.dry.gain, f.wet.gain]) { hold(p, c); p.setTargetAtTime(Math.max(0, x), c, Math.max(0.003, tc / 3)); }
    f.level = x;
  }
  setSends(name, sends, tFilm, tc = 0.5) {
    const f = this.fams[name]; if (!f) return;
    const c = tFilm === undefined ? this.ctx.currentTime : this._ctxTime(tFilm);
    for (const k of Object.keys(sends)) if (f.sendG[k]) { const p = f.sendG[k].gain; hold(p, c); p.setTargetAtTime(Math.max(0, sends[k]), c, Math.max(0.003, tc / 3)); }
  }

  // ------------------------------------------------------------------------------------------------------------
  // lifecycle / time
  // ------------------------------------------------------------------------------------------------------------
  /** stop everything at film time tFilm (default now); opts.keep = ['perc', 'brass', ...] keeps those families (voices AND sequences): the "silence drop" */
  stopAll(tFilm, opts) {
    const c = tFilm === undefined ? this.ctx.currentTime : this._ctxTime(tFilm), keep = opts && opts.keep;
    this._seqs = keep ? this._seqs.filter((q) => keep.includes(q.fam)) : [];
    for (const v of [...this._voices]) { if (keep && v.fam && keep.includes(v.fam.name)) continue; try { v._stopC(c); } catch (e) { this._warn('stopAll', e); } }
  }
  dispose() { this.stopAll(); }
  _ctxTime(tFilm) { return Math.max(this.ctx.currentTime, this.e.filmToCtx(tFilm)); }
  /** -> {c (context time to start), join, dur} or null when the event is too late to play */
  _when(tFilm, dur, sustained) {
    const now = this.ctx.currentTime, raw = this.e.filmToCtx(tFilm);
    if (!Number.isFinite(raw)) return null;
    const late = now - raw;
    if (late <= 0.25) return { c: Math.max(raw, now + 0.005), join: false, dur };
    if (sustained && dur === undefined) return { c: now + 0.01, join: true, dur };
    if (sustained && dur - late > 0.6) return { c: now + 0.01, join: true, dur: dur - late };
    this.stats.late++;
    return null;
  }
  _warn(what, e) { if (this._warned.has(what)) return; this._warned.add(what); console.warn('[Instruments] ' + what + ':', e && (e.stack || e.message) || e); }

  // ------------------------------------------------------------------------------------------------------------
  // shared building blocks
  // ------------------------------------------------------------------------------------------------------------
  _pick(kind, midi) {
    const L = this.bufs[kind]; if (!L || !L.length) return null;
    let best = L[0], bd = Infinity;
    for (const x of L) { const d = Math.abs(x.m - midi); if (d < bd) { bd = d; best = x; } }
    return { buf: best.buf, rate: clamp(Math.pow(2, (midi - best.m) / 12), 0.4, 2.5) };
  }
  _route(v, node, fam, o, pan) {
    let out = node;
    if (pan) { const p = v.add(this.ctx.createStereoPanner()); p.pan.value = clamp(pan, -1, 1); out.connect(p); out = p; }
    out.connect(fam.dry);
    const send = o.send === undefined ? 1 : o.send;
    if (send > 0) {
      if (send === 1) out.connect(fam.wet);
      else { const sg = v.add(this.ctx.createGain()); sg.gain.value = send; out.connect(sg); sg.connect(fam.wet); }
    }
    return out;
  }
  _filt(v, type, f, Q = 0.7, gainDb = 0) {
    const b = v.add(this.ctx.createBiquadFilter()); b.type = type; b.frequency.value = clamp(f, 20, this.sr * 0.45); b.Q.value = Q; b.gain.value = gainDb;
    if (type === 'lowpass') v.lps.push(b);
    return b;
  }
  /** one-shot buffer voice: src -> gain [-> lowpass] [-> pan] -> family */
  _shot(famName, kind, buf, c, o) {
    const ctx = this.ctx, fam = this.fams[famName], v = new Voice(this, kind, fam);
    v.t0 = c;
    const src = v.add(ctx.createBufferSource()); src.buffer = buf;
    if (o.rate && o.rate !== 1) src.playbackRate.value = o.rate;
    const g = v.add(ctx.createGain()); g.gain.value = o.gain; v.env = v.lvl = g; v.base = o.gain; v.rel = o.damp || 0.15;
    src.connect(g);
    let node = g;
    if (o.lpHz) { const f = this._filt(v, 'lowpass', o.lpHz, o.lpQ || 0.5); node.connect(f); node = f; v.lps.length = 0; }
    this._route(v, node, fam, o, o.pan);
    v.start(src, c);
    if (o.dur !== undefined) { const tOff = c + Math.max(0.02, o.dur); g.gain.setTargetAtTime(0, tOff, (o.damp || 0.12) / 3); v.relC = tOff; v._stopAt(tOff + (o.damp || 0.12) * 1.8 + 0.05); }
    else if (o.stopAt !== undefined) { g.gain.setTargetAtTime(0, c + o.stopAt, (o.damp || 0.05) / 3); v._stopAt(c + o.stopAt + (o.damp || 0.05) * 2 + 0.05); }
    return v;
  }
  /** oscillator stack: for each layer, each note, each detune -> osc -> layer mix gain -> dest. returns the layer mix nodes */
  _stack(v, midis, layers, c, salt, dest) {
    const ctx = this.ctx, N = midis.length, mixes = [];
    layers.forEach((L, li) => {
      const dets = L.det || [0], nd = dets.length;
      const mix = v.add(ctx.createGain()); mix.gain.value = (L.gain === undefined ? 1 : L.gain) / Math.sqrt(N * nd); mix.connect(dest); mixes.push(mix);
      const mult = L.ratio !== undefined ? L.ratio : Math.pow(2, L.oct || 0);
      for (let i = 0; i < N; i++) {
        const f = mtof(midis[i]) * mult;
        if (f > this.sr * 0.42 || f < 8) continue;
        for (let d = 0; d < nd; d++) {
          const o = v.add(ctx.createOscillator());
          if (L.wave) o.setPeriodicWave(L.wave); else o.type = L.type || 'sawtooth';
          o.frequency.value = f + (L.dHz ? L.dHz[d % L.dHz.length] * (1 + 0.3 * (hash01(salt, midis[i], 31 + d) - 0.5)) : 0);
          o.detune.value = (L.dHz ? 0 : dets[d]) + (hash01(salt, midis[i], li * 7 + d) - 0.5) * (L.jit === undefined ? 3 : L.jit);
          o.connect(mix); v.start(o, c);
          v.oscs.push({ osc: o, i, mult });
        }
      }
    });
    return mixes;
  }
  _lfo(v, c, rate, type = 'sine') { const o = v.add(this.ctx.createOscillator()); o.type = type; o.frequency.value = rate; v.start(o, c); return o; }
  /** vibrato on every oscillator of the voice: rate Hz, depth cents, delay, rise (s) */
  _vibrato(v, c, rate, depth, delay, rise, wobble = 0) {
    if (!(depth > 0)) return;
    const lfo = this._lfo(v, c, rate), dg = v.add(this.ctx.createGain());
    dg.gain.setValueAtTime(0, c); dg.gain.setValueAtTime(0, c + delay); dg.gain.linearRampToValueAtTime(depth, c + delay + rise);
    lfo.connect(dg);
    if (wobble > 0) { const l2 = this._lfo(v, c, 0.37), g2 = v.add(this.ctx.createGain()); g2.gain.value = depth * wobble; l2.connect(g2); g2.connect(dg.gain); }
    for (const o of v.oscs) dg.connect(o.osc.detune);
  }
  /** movement LFO on the detune of the voice's low-pass filters (cents) */
  _moveFilters(v, c, rate, cents) {
    if (!(cents > 0) || !v.lps.length) return;
    const lfo = this._lfo(v, c, rate), g = v.add(this.ctx.createGain()); g.gain.value = cents; lfo.connect(g);
    for (const f of v.lps) g.connect(f.detune);
  }
  /** envelope + level + routing + start/stop scheduling for a sustained voice */
  _finishSustain(v, last, c, w, o, d) {
    const ctx = this.ctx, fam = d.fam;
    const env = v.env = v.add(ctx.createGain()); env.gain.value = 0; last.connect(env);
    const lvl = v.lvl = v.add(ctx.createGain()); v.base = d.base; lvl.gain.value = d.base * (o.level === undefined ? 1 : o.level); env.connect(lvl);
    this._route(v, lvl, fam, o, o.pan);
    let attack = Math.max(0.005, o.attack === undefined ? d.attack : o.attack);
    if (w.join) attack = Math.max(attack, 0.35);
    const rel = Math.max(0.03, o.release === undefined ? d.release : o.release);
    v.rel = rel; v.t0 = c;
    const p = d.curve === undefined ? 1.5 : d.curve;
    if (d.shape) d.shape(env.gain); else rampCurve(env.gain, c, attack, (x) => Math.pow(x, p), Math.min(24, Math.max(6, Math.round(attack * 8))));
    if (w.dur !== undefined && w.dur !== null && Number.isFinite(w.dur)) v._releaseC(c + Math.max(attack * 0.5, w.dur), rel);
    return v;
  }
  _begin(t, o, famName, kind, sustained = true) {
    const w = this._when(t, o.dur, sustained); if (!w) return null;
    const fam = this.fams[famName], v = new Voice(this, kind, fam);
    v.t0 = w.c;
    return { w, v, fam, c: w.c, salt: Math.round(t * 100) };
  }
  _notes(m) { return [].concat(m).filter((x) => Number.isFinite(x)).sort((a, b) => a - b); }

  // ============================================================================================================
  // STRUCK INSTRUMENTS
  // ============================================================================================================
  pluck(t, midi, o = {}) {
    const kind = o.kind || 'piano', w = this._when(t); if (!w) return NOOP;
    if (kind === 'pizz' && o.fam !== 'pluck') o = { fam: 'strings', ...o };
    const ent = this._pick(kind === 'harp' ? 'harp' : kind === 'pizz' ? 'pizz' : 'piano', midi); if (!ent) return NOOP;
    const vel = clamp(o.vel === undefined ? 0.8 : o.vel, 0, 1.25), f0 = mtof(midi);
    const P = kind === 'harp' ? { g: G.harp, cMin: 3.5, cMax: 28, damp: 0.14 } : kind === 'pizz' ? { g: G.pizz, cMin: 3, cMax: 16, damp: 0.05 } : { g: G.piano, cMin: 2.6, cMax: 24, damp: 0.09 };
    const tilt = db2g(clamp((60 - midi) * 0.055, -2.2, 2.4));
    const lp = clamp(f0 * lerp(P.cMin, P.cMax, Math.pow(Math.min(vel, 1), 1.1)) * (o.bright === undefined ? 1 : o.bright), 350, 11000);
    const pan = o.pan !== undefined ? o.pan : clamp((midi - 66) / 30, -1, 1) * 0.5;
    return this._shot(o.fam || 'pluck', kind, ent.buf, w.c, { gain: P.g * tilt * Math.pow(vel, 1.2) * (o.level === undefined ? 1 : o.level), rate: ent.rate, lpHz: lp, pan, send: o.send, dur: o.dur, damp: P.damp });
  }

  bell(t, midi, o = {}) {
    const kind = o.kind || 'glass', w = this._when(t); if (!w) return NOOP;
    const ent = this._pick(kind, midi); if (!ent) return NOOP;
    const vel = clamp(o.vel === undefined ? 0.8 : o.vel, 0, 1.25), f0 = mtof(midi);
    const lp = clamp(f0 * lerp(5, 30, Math.pow(Math.min(vel, 1), 1.1)) * (o.bright === undefined ? 1 : o.bright), 600, 11000);
    const pan = o.pan !== undefined ? o.pan : (hash01(Math.round(t * 50), midi, 5) - 0.5) * 1.1;
    return this._shot('glass', kind, ent.buf, w.c, { gain: G[kind] * Math.pow(vel, 1.1) * (o.level === undefined ? 1 : o.level), rate: ent.rate, lpHz: lp, pan, send: o.send, dur: o.dur, damp: 0.6 });
  }

  taiko(t, o = {}) {
    const kind = o.kind === 'timpani' ? 'timpani' : 'taiko', w = this._when(t); if (!w) return NOOP;
    const pitch = o.pitch === undefined ? (kind === 'taiko' ? 38 : 43) : o.pitch;
    const ent = this._pick(kind, pitch); if (!ent) return NOOP;
    const vel = clamp(o.vel === undefined ? 0.9 : o.vel, 0, 1.25);
    const lp = o.lite ? 0 : clamp(lerp(500, 9000, Math.pow(Math.min(vel, 1), 1.3)), 400, 9500);
    return this._shot('perc', kind, ent.buf, w.c, { gain: G[kind] * Math.pow(vel, 1.25) * (o.level === undefined ? 1 : o.level), rate: ent.rate, lpHz: lp, pan: o.pan, send: o.send, stopAt: o.stopAt, damp: 0.12 });
  }
  timpani(t, o = {}) { return this.taiko(t, { ...o, kind: 'timpani' }); }

  boom(t, o = {}) {
    const w = this._when(t); if (!w || !this.bufs.boom) return NOOP;
    const pitch = o.pitch === undefined ? 26 : o.pitch;
    return this._shot('perc', 'boom', this.bufs.boom, w.c, { gain: G.boom * (o.level === undefined ? 1 : o.level), rate: clamp(Math.pow(2, (pitch - 26) / 12), 0.5, 2), send: o.send === undefined ? 1.5 : o.send, damp: 1.0 });
  }

  heartbeat(t, o = {}) {
    if (!this.bufs.heart) return NOOP;
    const vel = clamp(o.vel === undefined ? 0.8 : o.vel, 0, 1.25), gap = o.gap === undefined ? 0.30 : o.gap, w = this._when(t); if (!w) return NOOP;
    const a = this._shot('perc', 'heart', this.bufs.heart[0], w.c, { gain: G.heartA * Math.pow(vel, 1.1), send: o.send === undefined ? 0.3 : o.send, pan: o.pan });
    const w2 = this._when(t + gap);
    const items = [a];
    if (w2) items.push(this._shot('perc', 'heart', this.bufs.heart[1], w2.c, { gain: G.heartB * Math.pow(vel, 1.1), send: o.send === undefined ? 0.3 : o.send, pan: o.pan }));
    return new Group(items);
  }

  tick(t, o = {}) {
    const w = this._when(t); if (!w || !this.bufs.tick) return NOOP;
    const vel = clamp(o.vel === undefined ? 0.7 : o.vel, 0, 1.25), p = o.pitch ? 1 : 0;
    return this._shot('perc', 'tick', this.bufs.tick[p], w.c, { gain: G.tick * Math.pow(vel, 1.2), rate: 1 + (hash01(Math.round(t * 100), p, 3) - 0.5) * 0.03, pan: o.pan, send: o.send === undefined ? 0.5 : o.send });
  }

  cymbal(t, o = {}) {
    const kind = o.kind || 'swell', dur = o.dur === undefined ? 4 : o.dur, tail = o.tail === undefined ? 2.5 : o.tail;
    const w = this._when(t, dur + tail, false); if (!w) return NOOP;
    const ctx = this.ctx, fam = this.fams.perc, v = new Voice(this, 'cymbal', fam), c = w.c;
    const src = v.add(ctx.createBufferSource()); src.buffer = this.noise.white; src.loop = true;
    const hp = this._filt(v, 'highpass', 1100, 0.6), lp = this._filt(v, 'lowpass', 7200, 0.6), lp2 = this._filt(v, 'lowpass', 7800, 0.6); lp.connect(lp2); v.lps.length = 0;
    src.connect(hp);
    const sum = v.add(ctx.createGain()); sum.gain.value = 1; lp2.connect(sum);
    const direct = v.add(ctx.createGain()); direct.gain.value = 0.25; hp.connect(direct); direct.connect(lp);
    [1100, 1650, 2400, 3500, 4800, 6300].forEach((f, i) => { const bp = v.add(ctx.createBiquadFilter()); bp.type = 'bandpass'; bp.frequency.value = f; bp.Q.value = 12; const g = v.add(ctx.createGain()); g.gain.value = 0.9 - i * 0.07; hp.connect(bp); bp.connect(g); g.connect(lp); });
    const env = v.env = v.add(ctx.createGain()); env.gain.value = 0; sum.connect(env);
    const lvl = v.lvl = v.add(ctx.createGain()); v.base = G.cymbal; lvl.gain.value = G.cymbal * (o.level === undefined ? 1 : o.level); env.connect(lvl);
    this._route(v, lvl, fam, o, o.pan);
    const off = hash01(Math.round(t * 10), 7, 7) * 4;
    v.start(src, c, off);
    if (kind === 'crash') { env.gain.setValueAtTime(0, c); env.gain.linearRampToValueAtTime(1, c + 0.004); env.gain.setTargetAtTime(0, c + 0.004, Math.max(0.3, dur) / 4.2); v._stopAt(c + dur * 1.6 + 0.1); }
    else {
      rampCurve(env.gain, c, dur, (x) => 0.004 + 0.996 * Math.pow(x, 2.4), 32);
      hp.frequency.setValueAtTime(900, c); hp.frequency.exponentialRampToValueAtTime(2200, c + dur);
      env.gain.setTargetAtTime(0, c + dur, Math.max(0.2, tail) / 4.5); v.relC = c + dur; v._stopAt(c + dur + tail * 1.5 + 0.1);
    }
    return v;
  }

  braam(t, o = {}) {
    const midis = this._notes(o.midis || [26, 38, 45, 50, 53]), dur = o.dur === undefined ? 3.2 : o.dur;
    const b = this._begin(t, { dur }, 'brass', 'braam'); if (!b) return NOOP;
    const { v, c, fam } = b, ctx = this.ctx, w = b.w;
    const pre = v.add(ctx.createGain()); pre.gain.value = 0.9;
    const sat = makeSaturator(ctx, 0.75); v.add(sat); pre.connect(sat);
    const lp = this._filt(v, 'lowpass', 600, 1.2), lp2 = this._filt(v, 'lowpass', 2400, 0.7);
    sat.connect(lp); lp.connect(lp2);
    lp.frequency.setValueAtTime(7500, c); lp.frequency.exponentialRampToValueAtTime(700, c + 1.2); lp.frequency.setTargetAtTime(380, c + 1.2, 1.4);
    this._stack(v, midis, [{ type: 'sawtooth', det: [-15, 0, 15], gain: 1, jit: 5 }, { type: 'square', det: [-6, 6], oct: 0, gain: 0.35 }], c, b.salt, pre);
    // pitch bend: starts 3 % flat and rises (the lips settling)
    for (const o2 of v.oscs) { o2.osc.detune.setValueAtTime(-55, c); o2.osc.detune.setTargetAtTime(0, c, 0.12); }
    // sub with a small drop
    const sub = v.add(ctx.createOscillator()), sg = v.add(ctx.createGain()); sub.type = 'sine';
    const fs = mtof(midis[0]); sub.frequency.setValueAtTime(fs * 1.5, c); sub.frequency.setTargetAtTime(fs, c, 0.09); sg.gain.value = 0.9; sub.connect(sg); v.start(sub, c);
    const mixer = v.add(ctx.createGain()); mixer.gain.value = 1; lp2.connect(mixer); sg.connect(mixer);
    const att = o.attack === undefined ? 0.03 : o.attack;
    this._finishSustain(v, mixer, c, w, o, { fam, base: G.braam, attack: att, release: o.release === undefined ? 2.8 : o.release,
      shape: (g) => { g.setValueAtTime(0, c); g.linearRampToValueAtTime(1, c + att); g.setTargetAtTime(0.5, c + att + 0.03, 1.1); } });   // loud at the hit, settles to 50 %
    this.boom(t, { level: 0.5 * (o.level === undefined ? 1 : o.level), send: 1.3 });
    return v;
  }

  // ============================================================================================================
  // SUSTAINED INSTRUMENTS
  // ============================================================================================================
  pad(t, midis, o = {}) {
    midis = this._notes(midis); if (!midis.length) return NOOP;
    const b = this._begin(t, o, 'pad', 'pad'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx, bright = o.bright === undefined ? 0.5 : o.bright;
    const top = mtof(midis[midis.length - 1]), bot = mtof(midis[0]);
    const attack = o.attack === undefined ? 2.5 : o.attack;
    const hp = this._filt(v, 'highpass', clamp(bot * 0.6, 22, 90), 0.5);
    const lp1 = this._filt(v, 'lowpass', 1000, 0.55), lp2 = this._filt(v, 'lowpass', 1000, 0.8);
    hp.connect(lp1); lp1.connect(lp2);
    const fc = clamp(top * (2.0 + 5 * bright) + 250, 500, 6500);
    for (const lp of [lp1, lp2]) { lp.frequency.setValueAtTime(fc * 0.32, c); lp.frequency.exponentialRampToValueAtTime(fc, c + Math.max(0.3, attack * 0.9)); }
    const N = midis.length;
    if (mtof(midis[0]) >= 56) this._stack(v, [midis[0]], [{ type: 'sine', oct: -1, det: [0], gain: 0.5 * Math.sqrt(1 / N) }], c, b.salt + 5, hp);
    this._stack(v, midis, [{ type: 'sawtooth', det: N <= 3 ? [-11, 0, 11] : [-10, 10], gain: 1, jit: 4 }], c, b.salt, hp);
    this._moveFilters(v, c, 0.05 + 0.06 * hash01(b.salt, 3, 1), 520 * (o.movement === undefined ? 1 : o.movement));
    return this._finishSustain(v, lp2, c, w, o, { fam, base: G.pad, attack: 2.5, release: 3.5, curve: 1.6 });
  }

  strings(t, midis, o = {}) {
    midis = this._notes(midis); if (!midis.length) return NOOP;
    if (o.kind === 'pizz') {
      const items = midis.map((m, i) => this.pluck(t + i * 0.011, m, { kind: 'pizz', vel: o.vel === undefined ? 0.8 : o.vel, dur: o.dur, pan: o.pan, send: o.send, level: (o.level === undefined ? 1 : o.level) / Math.sqrt(midis.length), bright: o.bright, fam: 'strings' }));
      return new Group(items);
    }
    const trem = o.kind === 'trem';
    const b = this._begin(t, o, 'strings', trem ? 'strings-trem' : 'strings'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx, bright = o.bright === undefined ? 0.5 : o.bright;
    const top = mtof(midis[midis.length - 1]);
    const lp = this._filt(v, 'lowpass', 2000, 0.6);
    const fc = clamp(top * (4 + 9 * bright), 900, 6500);
    const attack = o.attack === undefined ? (trem ? 0.4 : 0.9) : o.attack;
    lp.frequency.setValueAtTime(fc * 0.4, c); lp.frequency.exponentialRampToValueAtTime(fc, c + Math.max(0.2, attack));
    const pk1 = this._filt(v, 'peaking', 340, 1.0, 2.0), pk2 = this._filt(v, 'peaking', 1250, 1.0, 3.0), sh = this._filt(v, 'highshelf', 5200, 0.7, -4);
    lp.connect(pk1); pk1.connect(pk2); pk2.connect(sh);
    this._stack(v, midis, [{ type: 'sawtooth', det: midis.length <= 3 ? [-14, -4.5, 5, 14.5] : [-13, 0, 13], gain: 1, jit: 3 }], c, b.salt, lp);
    // bow rosin: band-passed noise at -34 dB
    const ns = v.add(ctx.createBufferSource()); ns.buffer = this.noise.pink; ns.loop = true;
    const nb = this._filt(v, 'bandpass', 3000, 0.8), ng = v.add(ctx.createGain()); ng.gain.value = 0.05; ns.connect(nb); nb.connect(ng); ng.connect(sh);
    v.start(ns, c, hash01(b.salt, 9, 9) * 6);
    this._vibrato(v, c, 5.4 + 0.5 * hash01(b.salt, 1, 2), 7 * (o.vibrato === undefined ? 1 : o.vibrato), 0.7, 1.0, 0);
    let last = sh;
    if (trem) {
      const tg = v.add(ctx.createGain()); tg.gain.value = 0.55; sh.connect(tg);
      const lfo = this._lfo(v, c, 9.3 + hash01(b.salt, 4, 4), 'triangle'), lg = v.add(ctx.createGain()); lg.gain.value = 0.42; lfo.connect(lg); lg.connect(tg.gain);
      last = tg;
    }
    return this._finishSustain(v, last, c, w, o, { fam, base: G.strings * (trem ? 1.25 : 1), attack: 0.9, release: 1.6, curve: 1.7 });
  }

  cello(t, midis, o = {}) {
    midis = this._notes(midis); if (!midis.length) return NOOP;
    const b = this._begin(t, o, 'strings', 'cello'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx, bright = o.bright === undefined ? 0.5 : o.bright, f = mtof(midis[midis.length - 1]);
    const lp = this._filt(v, 'lowpass', 1500, 0.7);
    const fc = clamp(f * (5 + 7 * bright), 800, 5200);
    lp.frequency.setValueAtTime(fc * 2.2, c); lp.frequency.exponentialRampToValueAtTime(fc, c + 0.18);      // bow bite
    const pk = [this._filt(v, 'peaking', 210, 1.8, 4), this._filt(v, 'peaking', 520, 1.4, 2.5), this._filt(v, 'peaking', 2300, 1.2, 2.0)];
    lp.connect(pk[0]); pk[0].connect(pk[1]); pk[1].connect(pk[2]);
    this._stack(v, midis, [{ type: 'sawtooth', det: [-5, 4], gain: 0.9, jit: 2 }, { type: 'triangle', det: [0], gain: 0.55, jit: 0 }], c, b.salt, lp);
    const ns = v.add(ctx.createBufferSource()); ns.buffer = this.noise.pink; ns.loop = true;
    const nb = this._filt(v, 'bandpass', 2400, 0.9), ng = v.add(ctx.createGain()); ng.gain.value = 0.03; ns.connect(nb); nb.connect(ng); ng.connect(pk[2]);
    v.start(ns, c, hash01(b.salt, 8, 8) * 6);
    this._vibrato(v, c, 5.3 + 0.4 * hash01(b.salt, 1, 2), 20 * (o.vibrato === undefined ? 1 : o.vibrato), 0.45, 0.7, 0.35);
    return this._finishSustain(v, pk[2], c, w, o, { fam, base: G.cello, attack: 0.22, release: 0.7, curve: 1.3 });
  }

  choir(t, midis, o = {}) {
    midis = this._notes(midis); if (!midis.length) return NOOP;
    const b = this._begin(t, o, 'choir', 'choir'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx, bright = o.bright === undefined ? 0.5 : o.bright;
    const mean = midis.reduce((a, x) => a + x, 0) / midis.length, scale = mean < 50 ? 0.88 : mean < 60 ? 0.95 : mean < 72 ? 1.0 : 1.08;
    const f0max = mtof(midis[midis.length - 1]), V = VOWELS[o.vowel] || VOWELS.ah;
    const bankIn = v.add(ctx.createGain()), bankOut = v.add(ctx.createGain()); bankIn.gain.value = 1; bankOut.gain.value = 1;
    const bp = [], gs = [];
    for (let j = 0; j < 4; j++) {
      const f = this._filt(v, 'bandpass', Math.max(V.f[j] * scale, j === 0 ? f0max * 1.05 : 0), FORMANT_Q[j]);
      const g = v.add(ctx.createGain()); g.gain.value = formantGain(V, j, scale, bright);
      bankIn.connect(f); f.connect(g); g.connect(bankOut); bp.push(f); gs.push(g);
    }
    const body = this._filt(v, 'lowpass', 520, 0.6), bg = v.add(ctx.createGain()); bg.gain.value = 0.06; bankIn.connect(body); body.connect(bg); bg.connect(bankOut);
    v.bank = { bp, g: gs, scale, bright, f0max };
    this._stack(v, midis, [{ wave: this.wGlottal, det: midis.length <= 2 ? [-13, 0, 13] : [-11, 11], gain: 1, jit: 5 }], c, b.salt, bankIn);
    const br = o.breath === undefined ? 1 : o.breath;
    if (br > 0) { const ns = v.add(ctx.createBufferSource()); ns.buffer = this.noise.white; ns.loop = true; const ng = v.add(ctx.createGain()); ng.gain.value = 0.16 * br; ns.connect(ng); ng.connect(bankIn); v.start(ns, c, hash01(b.salt, 5, 5) * 4); }
    this._vibrato(v, c, 5.0 + 0.5 * hash01(b.salt, 1, 2), 13 * (o.vibrato === undefined ? 1 : o.vibrato), 0.9, 1.2, 0.3);
    const h = this._finishSustain(v, bankOut, c, w, o, { fam, base: G.choir, attack: 1.6, release: 2.5, curve: 1.5 });
    if (o.vowelTo && VOWELS[o.vowelTo]) h.setVowel(t + Math.max(0.01, (o.morphDelay || 0)), o.vowelTo, o.morph === undefined ? 3 : o.morph);
    return h;
  }

  brass(t, midis, o = {}) {
    midis = this._notes(midis); if (!midis.length) return NOOP;
    const b = this._begin(t, o, 'brass', 'brass'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx, bright = o.bright === undefined ? 0.6 : o.bright, top = mtof(midis[midis.length - 1]);
    const attack = o.attack === undefined ? 1.4 : o.attack;
    const pre = v.add(ctx.createGain()); pre.gain.value = 0.8;
    const sat = makeSaturator(ctx, 0.4); v.add(sat); pre.connect(sat);
    const lp = this._filt(v, 'lowpass', 1500, 0.9), pk = this._filt(v, 'peaking', 620, 1.1, 3);
    sat.connect(lp); lp.connect(pk);
    const fc = clamp(top * (6 + 12 * bright), 1500, 7500);
    lp.frequency.setValueAtTime(clamp(top * 1.5, 250, 1500), c); lp.frequency.exponentialRampToValueAtTime(fc, c + Math.max(0.25, attack * 0.9));
    this._stack(v, midis, [{ type: 'sawtooth', det: [-6, 0, 7], gain: 1, jit: 3 }, { type: 'square', det: [0], oct: -1, gain: 0.3, jit: 0 }], c, b.salt, pre);
    const growl = o.growl === undefined ? 0.12 : o.growl;
    let last = pk;
    if (growl > 0) {
      const gg = v.add(ctx.createGain()); gg.gain.value = 1 - 0.5 * growl; pk.connect(gg);
      const lfo = this._lfo(v, c, 58 + 8 * hash01(b.salt, 2, 2)), ld = v.add(ctx.createGain()); ld.gain.value = 0.5 * growl; lfo.connect(ld); ld.connect(gg.gain); last = gg;
    }
    this._vibrato(v, c, 5.0, 8 * (o.vibrato === undefined ? 0 : o.vibrato), 0.8, 1.0);
    return this._finishSustain(v, last, c, w, o, { fam, base: G.brass, attack: 1.4, release: 1.2, curve: 1.8 });
  }

  drone(t, midis, o = {}) {
    midis = this._notes(midis === undefined ? [26] : midis); if (!midis.length) return NOOP;
    const b = this._begin(t, o, 'drone', 'drone'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx, warmth = o.warmth === undefined ? 0.4 : o.warmth;
    const sum = v.add(ctx.createGain()); sum.gain.value = 1;
    const sin = v.add(ctx.createGain()); sin.gain.value = 0.8;
    const sat = makeSaturator(ctx, clamp(warmth, 0, 1)); v.add(sat); sin.connect(sat); sat.connect(sum);
    this._stack(v, midis, [{ type: 'sine', det: [0], gain: 1, jit: 0 }, { type: 'sine', det: [0], ratio: 2, gain: 0.4, jit: 0 }, { type: 'sine', det: [0], ratio: 3, gain: 0.24, jit: 0 }, { type: 'sine', det: [0], ratio: 4, gain: 0.13, jit: 0 }], c, b.salt, sin);
    const lp = this._filt(v, 'lowpass', 220, 0.7); lp.connect(sum);
    this._stack(v, midis, [{ type: 'sawtooth', det: [-7, 6], gain: 0.55, jit: 2 }], c, b.salt + 1, lp);
    lp.frequency.setValueAtTime(90, c); lp.frequency.exponentialRampToValueAtTime(260, c + 8);
    this._moveFilters(v, c, 0.045 + 0.03 * hash01(b.salt, 3, 1), 600 * (o.movement === undefined ? 1 : o.movement));
    return this._finishSustain(v, sum, c, w, o, { fam, base: G.drone, attack: 6, release: 6, curve: 1.4 });
  }

  glassPad(t, midis, o = {}) { return this._glass(t, midis, o, false); }
  shimmer(t, midis, o = {}) { return this._glass(t, midis, o, true); }
  _glass(t, midis, o, shim) {
    midis = this._notes(midis); if (!midis.length) return NOOP;
    const b = this._begin(t, o, 'shim', shim ? 'shimmer' : 'glassPad'); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx;
    const lp = this._filt(v, 'lowpass', shim ? 9000 : 7000, 0.5), hp = this._filt(v, 'highpass', 150, 0.5); lp.connect(hp); v.lps.length = 0;
    const layers = shim
      ? [{ type: 'sine', dHz: [-0.55, 0.62, -0.21], det: [0, 0, 0], gain: 1, jit: 0 }, { type: 'sine', ratio: 2.0, dHz: [0.4, -0.5], det: [0, 0], gain: 0.35, jit: 0 }]
      : [{ type: 'sine', dHz: [-0.5, 0.55], det: [0, 0], gain: 1, jit: 0 }, { type: 'sine', ratio: 2.76, dHz: [-0.4, 0.5], det: [0, 0], gain: 0.22, jit: 0 }, { type: 'sine', ratio: 5.4, dHz: [0.7], det: [0], gain: 0.07, jit: 0 }];
    this._stack(v, midis, layers, c, b.salt, lp);
    return this._finishSustain(v, hp, c, w, o, { fam, base: shim ? G.shimmer : G.glassPad, attack: shim ? 3 : 1.8, release: shim ? 4 : 3, curve: 1.4 });
  }

  air(t, o = {}) {
    const kind = o.kind || 'breath', dur = o.dur === undefined ? 4 : o.dur;
    const b = this._begin(t, { dur: o.dur === undefined ? dur : o.dur }, 'air', 'air-' + kind); if (!b) return NOOP;
    const { v, c, fam, w } = b, ctx = this.ctx;
    const src = v.add(ctx.createBufferSource()); src.buffer = this.noise.pink; src.loop = true;
    const sum = v.add(ctx.createGain()); sum.gain.value = 1;
    if (kind === 'whistle') {
      const f = mtof(o.midi === undefined ? 81 : o.midi);
      [[1, 40, 1], [2, 55, 0.35]].forEach(([r, q, g]) => { const bp = this._filt(v, 'bandpass', f * r, q), gg = v.add(ctx.createGain()); gg.gain.value = g; src.connect(bp); bp.connect(gg); gg.connect(sum); });
    } else if (kind === 'wind') {
      const lp = this._filt(v, 'lowpass', 700, 0.8), bp = this._filt(v, 'bandpass', 380, 0.9); src.connect(lp); lp.connect(bp); bp.connect(sum);
      this._moveFilters(v, c, 0.13, 700);
    } else {
      [[700, 1.1, 1], [1900, 1.6, 0.6], [3400, 2, 0.25]].forEach(([f, q, g]) => { const bp = this._filt(v, 'bandpass', f, q), gg = v.add(ctx.createGain()); gg.gain.value = g; src.connect(bp); bp.connect(gg); gg.connect(sum); });
    }
    v.start(src, c, hash01(b.salt, 6, 6) * 6);
    return this._finishSustain(v, sum, c, w, o, { fam, base: G[kind] || G.breath, attack: 1.5, release: 2.2, curve: 1.5 });
  }

  // ============================================================================================================
  // RISERS
  // ============================================================================================================
  riser(t0, t1, o = {}) {
    const dur = t1 - t0; if (!(dur > 0.1)) return NOOP;
    const b = this._begin(t0, { dur }, 'riser', 'riser'); if (!b) return NOOP;
    const { v, c: c0, fam } = b, ctx = this.ctx, c1 = Math.max(c0 + 0.2, this.e.filmToCtx(t1));
    const src = v.add(ctx.createBufferSource()); src.buffer = o.pink ? this.noise.pink : this.noise.white; src.loop = true;
    const hp = this._filt(v, 'highpass', 150, 0.6), bp = this._filt(v, 'bandpass', 300, 0.8), lp0 = this._filt(v, 'lowpass', 8000, 0.6), lp = this._filt(v, 'lowpass', 8500, 0.6); v.lps.length = 0;
    src.connect(hp); hp.connect(bp); bp.connect(lp0); lp0.connect(lp);
    const f0 = o.from === undefined ? 250 : o.from, f1 = o.to === undefined ? 7000 : o.to;
    bp.frequency.setValueAtTime(f0, c0); bp.frequency.exponentialRampToValueAtTime(f1, c1);
    bp.Q.setValueAtTime(o.q0 === undefined ? 0.7 : o.q0, c0); bp.Q.linearRampToValueAtTime(o.q1 === undefined ? 3 : o.q1, c1);
    hp.frequency.setValueAtTime(80, c0); hp.frequency.exponentialRampToValueAtTime(Math.max(200, f1 * 0.12), c1);
    const env = v.env = v.add(ctx.createGain()); env.gain.value = 0; lp.connect(env);
    let tone = null;
    if (o.tone !== undefined) {   // optional tonal glide underneath (saw) from tone-12 to tone
      const os = v.add(ctx.createOscillator()); os.type = 'sawtooth'; const f = mtof(o.tone);
      os.frequency.setValueAtTime(f * 0.5, c0); os.frequency.exponentialRampToValueAtTime(f, c1);
      const tl = this._filt(v, 'lowpass', 800, 0.7); const tg = v.add(ctx.createGain()); tg.gain.value = 0.22; os.connect(tl); tl.connect(tg); tg.connect(env); v.start(os, c0);
      tl.frequency.setValueAtTime(300, c0); tl.frequency.exponentialRampToValueAtTime(3000, c1); tone = os;
    }
    const lvl = v.lvl = v.add(ctx.createGain()); v.base = G.riser; lvl.gain.value = G.riser * (o.level === undefined ? 1 : o.level); env.connect(lvl);
    this._route(v, lvl, fam, o, o.pan);
    const pw = o.power === undefined ? 2.2 : o.power, end = o.end || 'cut', tail = o.tail === undefined ? 1.5 : o.tail;
    rampCurve(env.gain, c0, c1 - c0, (x) => 0.002 + 0.998 * Math.pow(x, pw), 40);
    v.start(src, c0, hash01(b.salt, 2, 2) * 4);
    let endC = c1 + 0.04;
    if (end === 'cut') env.gain.linearRampToValueAtTime(0, c1 + 0.03);
    else if (end === 'decay') { env.gain.setTargetAtTime(0, c1, tail / 4.5); endC = c1 + tail * 1.5 + 0.1; }
    else endC = Infinity;
    v.relC = c1; if (Number.isFinite(endC)) v._stopAt(endC);
    return v;
  }

  shepard(t0, t1, o = {}) {
    const dur = t1 - t0; if (!(dur > 0.2)) return NOOP;
    const b = this._begin(t0, { dur }, 'riser', 'shepard'); if (!b) return NOOP;
    const { v, c: c0, fam } = b, ctx = this.ctx, c1 = Math.max(c0 + 0.3, this.e.filmToCtx(t1));
    const N = Math.round(o.octaves === undefined ? 8 : o.octaves), rate = o.rate === undefined ? 0.4 : o.rate, dir = o.dir < 0 ? -1 : 1;
    const base = o.base === undefined ? 30 : o.base, D = c1 - c0, timbre = o.timbre || 'tri';
    const lp = this._filt(v, 'lowpass', 7500, 0.6); v.lps.length = 0;
    const env = v.env = v.add(ctx.createGain()); env.gain.value = 0; lp.connect(env);
    const lvl = v.lvl = v.add(ctx.createGain()); v.base = G.shepard; lvl.gain.value = G.shepard * (o.level === undefined ? 1 : o.level); env.connect(lvl);
    this._route(v, lvl, fam, o, o.pan);
    const wgt = (x) => { const s = Math.sin((Math.PI * x) / N); return s * s; };
    const SEG = 6;                                              // gain breakpoints per octave
    for (let i = 0; i < N; i++) {
      const os = v.add(ctx.createOscillator()); os.type = timbre === 'sine' ? 'sine' : timbre === 'saw' ? 'sawtooth' : 'triangle';
      const g = v.add(ctx.createGain()); os.connect(g); g.connect(lp);
      // position x (octaves above base, in [0,N)) at time s after c0: x = (x0 + dir*rate*s) mod N
      const x = i % N;                                              // evenly spaced start positions (1 octave apart)
      const fp = os.frequency, gp = g.gain;
      fp.setValueAtTime(base * Math.pow(2, x), c0); gp.setValueAtTime(wgt(x), c0);
      let s = 0, xx = x;
      while (s < D - 1e-6) {
        const toEdge = dir > 0 ? (N - xx) : xx;                 // octaves until the wrap
        const step = Math.min(toEdge, 1 / SEG), ds = step / rate;
        const s2 = Math.min(D, s + ds), x2 = dir > 0 ? xx + (s2 - s) * rate : xx - (s2 - s) * rate;
        fp.exponentialRampToValueAtTime(base * Math.pow(2, x2), c0 + s2); gp.linearRampToValueAtTime(wgt(x2), c0 + s2);
        s = s2; xx = x2;
        if ((dir > 0 && xx >= N - 1e-9) || (dir < 0 && xx <= 1e-9)) { xx = dir > 0 ? 0 : N; fp.setValueAtTime(base * Math.pow(2, xx), c0 + s); gp.setValueAtTime(wgt(xx), c0 + s); }
      }
      v.start(os, c0);
    }
    const fi = o.fadeIn === undefined ? Math.min(2.5, D * 0.3) : o.fadeIn, fo = o.fadeOut === undefined ? 0.08 : o.fadeOut;
    env.gain.setValueAtTime(0, c0); env.gain.linearRampToValueAtTime(1, c0 + fi);
    const end = o.end || 'cut', tail = o.tail === undefined ? 1.5 : o.tail;
    if (end === 'decay') { env.gain.setValueAtTime(1, c1); env.gain.setTargetAtTime(0, c1, tail / 4.5); v._stopAt(c1 + tail * 1.5 + 0.1); }
    else { env.gain.setValueAtTime(1, Math.max(c0 + fi, c1 - fo)); env.gain.linearRampToValueAtTime(0, c1); v._stopAt(c1 + 0.05); }
    v.relC = c1;
    return v;
  }

  // ============================================================================================================
  // SEQUENCES
  // ============================================================================================================
  static rollHits(t0, t1, o = {}) {
    const r0 = o.rate0 === undefined ? 7 : o.rate0, r1 = o.rate1 === undefined ? 14 : o.rate1;
    const v0 = o.velFrom === undefined ? 0.25 : o.velFrom, v1 = o.velTo === undefined ? 0.9 : o.velTo, cv = o.curve === undefined ? 1.4 : o.curve;
    const hits = []; let t = t0, k = 0; const L = Math.max(1e-3, t1 - t0);
    while (t < t1 - 1e-6 && k < 600) {
      const x = (t - t0) / L, rate = r0 * Math.pow(r1 / r0, x);
      const jit = (hash01(k, Math.round(t0 * 10), 91) - 0.5) * 0.18 / rate;
      hits.push({ rate, t: Math.max(t0, t + jit), vel: (v0 + (v1 - v0) * Math.pow(x, cv)) * (k % 2 ? 0.86 : 1), pan: (k % 2 ? 1 : -1) * 0.12 });
      t += 1 / rate; k++;
    }
    if (o.accent !== false) hits.push({ t: t1, vel: Math.min(1.1, (o.accentVel === undefined ? v1 + 0.15 : o.accentVel)), pan: 0, accent: true });
    return hits;
  }
  _seq(hits, fire, fam) {
    const s = { hits, i: 0, fire, fam, stopT: Infinity, stop(t) { s.stopT = t === undefined ? -Infinity : t; return s; }, release(t) { return s.stop(t); }, setLevel() { return s; }, get alive() { return s.i < s.hits.length; }, kind: 'seq', t0: hits.length ? hits[0].t : 0 };
    this._seqs.push(s); return s;
  }
  pump(tTo) {
    if (!this._seqs.length) return;
    for (const s of this._seqs) {
      while (s.i < s.hits.length && s.hits[s.i].t < tTo) {
        const h = s.hits[s.i++];
        if (h.t >= s.stopT) { s.i = s.hits.length; break; }
        try { s.fire(h); } catch (e) { this._warn('pump', e); }
      }
    }
    this._seqs = this._seqs.filter((s) => s.i < s.hits.length);
  }
  roll(t0, t1, o = {}) {
    const hits = Instruments.rollHits(t0, t1, o), kind = o.kind || 'taiko';
    return this._seq(hits, (h) => this.taiko(h.t, { kind, pitch: o.pitch, vel: h.vel * (h.accent ? 1 : 0.8) * (o.level === undefined ? 1 : o.level), pan: h.accent ? 0 : h.pan, send: o.send, lite: !h.accent, stopAt: h.accent ? undefined : clamp(2.2 / h.rate, 0.14, 0.5) }), 'perc');
  }
  clock(t0, t1, o = {}) {
    const r0 = o.rate === undefined ? 2 : o.rate, r1 = o.rateTo === undefined ? r0 : o.rateTo, hits = []; let t = t0, k = 0;
    while (t < t1 - 1e-6 && k < 2000) { const x = (t - t0) / Math.max(1e-3, t1 - t0); hits.push({ t, k }); t += 1 / (r0 * Math.pow(r1 / r0, x)); k++; }
    const ae = o.accentEvery || 0;
    return this._seq(hits, (h) => this.tick(h.t, { vel: (o.vel === undefined ? 0.6 : o.vel) * (ae && h.k % ae === 0 ? 1.3 : 1), pitch: h.k % 2, pan: o.pan, send: o.send }), 'perc');
  }
  pulse(t0, t1, o = {}) {
    const b0 = o.bpm0 === undefined ? 54 : o.bpm0, b1 = o.bpm1 === undefined ? 96 : o.bpm1, v0 = o.vel0 === undefined ? 0.4 : o.vel0, v1 = o.vel1 === undefined ? 1 : o.vel1;
    const hits = []; let t = t0;
    while (t < t1 - 1e-6 && hits.length < 800) { const x = (t - t0) / Math.max(1e-3, t1 - t0), bpm = b0 * Math.pow(b1 / b0, x); hits.push({ t, vel: v0 + (v1 - v0) * x, gap: (o.gap === undefined ? 0.3 : o.gap) * (60 / bpm) / (60 / 72) }); t += 60 / bpm; }
    return this._seq(hits, (h) => this.heartbeat(h.t, { vel: h.vel, gap: Math.min(0.45, h.gap), send: o.send, pan: o.pan }), 'perc');
  }
  arp(t0, midis, o = {}) {
    const step = o.step === undefined ? 0.25 : o.step, hits = [], n = o.count || midis.length, vs = o.velStep === undefined ? 0 : o.velStep;
    for (let i = 0; i < n; i++) hits.push({ t: t0 + i * step, m: midis[i % midis.length], vel: clamp((o.vel === undefined ? 0.7 : o.vel) + vs * i, 0, 1.2) });
    const use = o.inst === 'bell' ? 'bell' : 'pluck';
    return this._seq(hits, (h) => { if (use === 'bell') this.bell(h.t, h.m, { ...o, vel: h.vel }); else this.pluck(h.t, h.m, { ...o, vel: h.vel }); }, use === 'bell' ? 'glass' : 'pluck');
  }
}

// every public play method must never throw into the film: wrap them
for (const name of ['pluck', 'bell', 'taiko', 'timpani', 'boom', 'braam', 'heartbeat', 'tick', 'cymbal', 'pad', 'strings', 'cello', 'choir', 'brass', 'drone', 'glassPad', 'shimmer', 'air', 'riser', 'shepard', 'roll', 'clock', 'pulse', 'arp']) {
  const orig = Instruments.prototype[name];
  Instruments.prototype[name] = function (...a) {
    const mark = this._vid;
    try { return orig.apply(this, a); } catch (e) {
      this._warn(name, e);
      for (const v of [...this._voices]) if (v.id > mark) { v._stopAt(0); v._dispose(); }          // never leave a half-built voice running
      return NOOP;
    }
  };
}
