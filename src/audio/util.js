// THE EYE - audio helpers shared by the engine and the sfx / music layers.
// Pure, deterministic (all randomness is seeded), no globals, no timers.  Every function works with an
// AudioContext AND an OfflineAudioContext (only ctx.sampleRate / ctx.createXxx are used).
//
// Exports (the contract names): noiseBuffer, makeImpulse, dbToGain, gainToDb, midiToHz, clamp, lerp, pluckBuffer,
// bellBuffer, makeSaturator, makePanner, adsr, periodicWave.   Extra: mulberry32 (the PRNG behind engine.rng).
//
// Conventions
//  * Buffers are generated at ctx.sampleRate.  Peak/RMS levels of generated buffers are documented per function so you can
//    set gains deterministically (e.g. noise buffers have RMS 0.2 = -14 dBFS).
//  * "seed" is any integer; same seed -> same samples, on every machine, in real time and offline.

// ------------------------------------------------------------------------------------------------------------
// scalar helpers
// ------------------------------------------------------------------------------------------------------------
export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
/** decibels -> linear gain (amplitude) */
export const dbToGain = (db) => Math.pow(10, db / 20);
/** linear gain -> decibels (floored at -200 dB) */
export const gainToDb = (g) => 20 * Math.log10(Math.max(g, 1e-10));
/** MIDI note number -> Hz (69 = A4 = 440 Hz) */
export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);

/** mulberry32 PRNG: returns a function giving floats in [0,1). Deterministic for a given integer seed. */
export function mulberry32(seed) {
  let a = (seed | 0) >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// roughly gaussian, unit variance (Irwin-Hall n=4) - cheap and good enough for noise / reverb tails
const gauss = (r) => (r() + r() + r() + r() - 2) * 1.7320508;
const TAU = Math.PI * 2;
const mixSeed = (seed, a, b) => ((Math.imul(seed | 0, 0x9E3779B1) ^ Math.imul(a | 0, 0x85EBCA6B) ^ Math.imul(b | 0, 0xC2B2AE35)) >>> 0) || 1;

// ------------------------------------------------------------------------------------------------------------
// noise
// ------------------------------------------------------------------------------------------------------------
/**
 * noiseBuffer(ctx, kind, seconds, seed) -> AudioBuffer (STEREO, two independent channels, seamlessly loopable).
 *   kind: 'white' (flat) | 'pink' (-3 dB/oct, Paul Kellet refined filter) | 'brown' (-6 dB/oct above ~10 Hz, DC free)
 *   Level: every kind is normalised to RMS 0.2 (-14 dBFS) with peaks kept below 0.98.
 *   Loop: a 0.4 s equal-power cross-fade of the tail into the head makes the wrap sample-continuous (no tick).
 */
export function noiseBuffer(ctx, kind = 'white', seconds = 2, seed = 1) {
  const sr = ctx.sampleRate;
  const n = Math.max(256, Math.round(seconds * sr));
  const buf = ctx.createBuffer(2, n, sr);
  for (let c = 0; c < 2; c++) fillNoise(buf.getChannelData(c), kind, mulberry32(mixSeed(seed, c, 17)), sr);
  return buf;
}

function fillNoise(out, kind, rnd, sr) {
  const n = out.length;
  const m = Math.max(16, Math.min(n >> 2, Math.round(0.4 * sr)));       // cross-fade length
  const tmp = new Float32Array(n + m);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0, y = 0;
  const warm = kind === 'white' ? 0 : 6000;
  for (let i = -warm; i < n + m; i++) {
    const w = rnd() * 2 - 1;
    let v;
    if (kind === 'pink') {
      b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856; b4 = 0.55000 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.0168980;
      v = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362; b6 = w * 0.115926;
    } else if (kind === 'brown') {
      y = y * 0.9985 + w * 0.05; v = y;
    } else v = w;
    if (i >= 0) tmp[i] = v;
  }
  // equal-power fold: out[0] = tmp[n] is the exact continuation of tmp[n-1]
  for (let i = 0; i < m; i++) { const a = ((i + 0.5) / m) * Math.PI * 0.5; out[i] = tmp[i] * Math.sin(a) + tmp[n + i] * Math.cos(a); }
  for (let i = m; i < n; i++) out[i] = tmp[i];
  let ss = 0, pk = 0;
  for (let i = 0; i < n; i++) { const v = out[i]; ss += v * v; const av = v < 0 ? -v : v; if (av > pk) pk = av; }
  let g = 0.2 / Math.sqrt(ss / n + 1e-20);
  if (pk * g > 0.98) g = 0.98 / pk;
  for (let i = 0; i < n; i++) out[i] *= g;
}

// ------------------------------------------------------------------------------------------------------------
// reverb impulse responses
// ------------------------------------------------------------------------------------------------------------
/**
 * makeImpulse(ctx, {seconds, decay, predelay, lowpassStart, lowpassEnd, stereo, seed, ...}) -> AudioBuffer
 *   Synthesised room / hall impulse response, ENERGY-NORMALISED (sum of squares per channel = `gain`^2, default 1), so a
 *   ConvolverNode with `normalize=false` returns roughly unit RMS for white input whatever the length.
 *   seconds      length of the buffer (s)                                  default 2
 *   decay        RT60 of the diffuse tail (s)                              default 0.8*seconds
 *   predelay     silence before the first reflection (s)                   default 0.01
 *   lowpassStart / lowpassEnd   tail brightness (Hz) at t=0 and t=seconds, exponential glide; high frequencies therefore
 *                               die faster than lows, like a real room                 default 9000 -> 1500
 *   stereo       true: two decorrelated channels (wide); false: mono       default true
 *   seed         integer seed
 *   Optional extras: early (0..2 early-reflection level, default 1), attack (tail onset ramp s, default 0.012),
 *   tail (level of the diffuse tail relative to early taps / echoes, default 1; the whole IR is re-normalised afterwards),
 *   echoes [{t, gain, width, lp}] discrete smeared slap-backs (t s after predelay, gain relative to unit noise, width s, lp Hz),
 *   gain (overall, default 1), highpass (Hz, default 45).
 * Use with a ConvolverNode: conv.normalize = false; conv.buffer = makeImpulse(...).
 */
export function makeImpulse(ctx, o = {}) {
  const sr = ctx.sampleRate;
  const seconds = Math.max(0.05, o.seconds ?? 2);
  const decay = Math.max(0.05, o.decay ?? seconds * 0.8);
  const pre = Math.max(0, o.predelay ?? 0.01);
  const lp0 = Math.max(200, o.lowpassStart ?? 9000), lp1 = Math.max(100, o.lowpassEnd ?? 1500);
  const stereo = o.stereo !== false;
  const seed = (o.seed ?? 1) | 0;
  const early = o.early ?? 1, attack = Math.max(0.0005, o.attack ?? 0.012), outGain = o.gain ?? 1, tailG = o.tail ?? 1;
  const echoes = o.echoes || [];
  const hpA = 1 - Math.exp(-TAU * (o.highpass ?? 45) / sr);
  const n = Math.max(64, Math.round(seconds * sr));
  const pd = Math.min(n - 2, Math.round(pre * sr));
  const chs = stereo ? 2 : 1;
  const buf = ctx.createBuffer(chs, n, sr);
  const decPerSample = Math.exp(-(Math.LN10 * 3 / decay) / sr);
  const tDense = Math.min(0.25, 0.03 + seconds * 0.02);
  for (let ch = 0; ch < chs; ch++) {
    const d = buf.getChannelData(ch);
    const rnd = mulberry32(mixSeed(seed, ch, 91));
    // ---- diffuse tail: sparse->dense noise, 2-pole lowpass gliding lp0->lp1, exponential envelope
    let env = 1, s1 = 0, s2 = 0, a = 0.5, comp = 1;
    for (let i = pd; i < n; i++) {
      const j = i - pd;
      if ((j & 31) === 0) {
        const t = j / sr;
        const fc = Math.min(sr * 0.42, lp0 * Math.pow(lp1 / lp0, Math.min(1, t / seconds)));
        a = 1 - Math.exp(-TAU * fc / sr);
        const r = 1 - a;                                   // variance of a 2-pole smoothed unit-variance noise = a(1+r^2)/(2-a)^3
        comp = Math.pow(Math.sqrt(Math.pow(2 - a, 3) / (a * (1 + r * r))), 0.5);  // half-compensated: dark tails keep some low-end energy
      }
      const t = j / sr;
      let w = gauss(rnd);
      if (t < tDense) { const p = 0.04 + 0.96 * (t / tDense) * (t / tDense); w = rnd() < p ? w / Math.sqrt(p) : 0; }
      s1 += a * (w - s1); s2 += a * (s1 - s2);
      let e = env;
      if (t < attack) { const r = t / attack; e *= r * r * (3 - 2 * r); }
      d[i] = s2 * comp * e * tailG;
      env *= decPerSample;
    }
    // ---- early reflections (sparse taps, slightly smoothed)
    if (early > 0) {
      const nTap = 10 + Math.floor(seconds * 2.5), span = Math.min(0.16, 0.025 + seconds * 0.02);
      const A = early * Math.sqrt(0.2 * 0.1 * sr / nTap);
      for (let k = 0; k < nTap; k++) {
        const idx = pd + Math.round((0.0015 + ((k + rnd()) / nTap) * span) * sr);
        if (idx + 2 >= n) continue;
        const amp = A * (rnd() < 0.5 ? -1 : 1) * (0.5 + 0.5 * rnd()) * Math.exp(-2.2 * k / nTap);
        d[idx - 1] += amp * 0.3; d[idx] += amp * 0.8; d[idx + 1] += amp * 0.3;
      }
    }
    // ---- discrete slap-back echoes
    for (const e of echoes) {
      const i0 = pd + Math.round((e.t ?? 0.3) * sr), w = Math.max(8, Math.round((e.width ?? 0.03) * sr));
      const g = (e.gain ?? 1), aa = 1 - Math.exp(-TAU * (e.lp ?? 3000) / sr), cc = Math.sqrt((2 - aa) / aa);
      let s = 0;
      for (let j = 0; j < w && i0 + j < n; j++) {
        const wn = Math.sin(Math.PI * (j / w)); s += aa * (gauss(rnd) - s);
        d[i0 + j] += g * wn * wn * s * cc;
      }
    }
    // ---- DC / rumble removal, end fade, energy normalisation
    let lpv = 0;
    for (let i = 0; i < n; i++) { lpv += hpA * (d[i] - lpv); d[i] -= lpv; }
    const fade = Math.max(32, Math.min(n >> 1, Math.round(Math.max(0.04, seconds * 0.08) * sr)));
    for (let i = 0; i < fade; i++) { const f = Math.cos(((i + 1) / fade) * Math.PI * 0.5); d[n - fade + i] *= f * f; }
    let ss = 0; for (let i = 0; i < n; i++) ss += d[i] * d[i];
    const sc = outGain / Math.sqrt(ss + 1e-20);
    for (let i = 0; i < n; i++) d[i] *= sc;
  }
  return buf;
}

// ------------------------------------------------------------------------------------------------------------
// pre-rendered instruments
// ------------------------------------------------------------------------------------------------------------
/**
 * pluckBuffer(ctx, {freq, seconds, brightness, damping, seed}) -> AudioBuffer (MONO, peak 0.9)
 *   Karplus-Strong string with fractional-delay tuning (pitch accurate to ~1 cent), comb "pick position" and a loop filter.
 *   freq Hz | seconds length (also scales the decay) | brightness 0..1 (pick hardness / harmonics) | damping 0..1 (0 = rings
 *   the whole buffer, 1 = very short).  Play with an AudioBufferSourceNode (playbackRate 1).
 */
export function pluckBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate;
  const freq = clamp(o.freq ?? 220, 20, sr * 0.45), seconds = Math.max(0.05, o.seconds ?? 3);
  const bright = clamp(o.brightness ?? 0.5, 0, 1), damp = clamp(o.damping ?? 0.5, 0, 1);
  const rnd = mulberry32(mixSeed(o.seed ?? 1, Math.round(freq * 10), 5));
  const n = Math.round(seconds * sr);
  const buf = ctx.createBuffer(1, n, sr), out = buf.getChannelData(0);
  const period = sr / freq;
  const S = 0.5 - 0.45 * bright;                     // loop lowpass: (1-S) x[n] + S x[n-1]  (mean delay S samples)
  const target = period - S - 0.5;                   // integer line + allpass fraction in [0.5, 1.5)
  const M = Math.max(2, Math.floor(target)), frac = Math.max(0.1, target - M + 0.5);
  const apc = (1 - frac) / (1 + frac);               // first-order allpass, DC delay = frac samples
  const line = new Float64Array(M);
  // excitation (fills the delay line): noise, one-pole lowpassed by brightness, DC removed, comb = pick position
  const ea = 0.12 + 0.88 * Math.pow(bright, 1.6);
  let s = 0, mean = 0;
  for (let i = 0; i < M; i++) { s += ea * ((rnd() * 2 - 1) - s); line[i] = s; mean += s; }
  mean /= M;
  const pick = Math.max(1, Math.round(M * (0.12 + 0.2 * (1 - bright))));
  for (let i = M - 1; i >= 0; i--) line[i] = (line[i] - mean) - (i >= pick ? (line[i - pick] - mean) * 0.6 : 0);
  const T60 = seconds * (1.7 - 1.45 * damp);
  const rho = Math.exp(-6.9078 * (period / sr) / T60);
  let vPrev = 0, apIn = 0, apOut = 0, pos = 0;
  for (let i = 0; i < n; i++) {
    const v = line[pos];
    const lp = rho * ((1 - S) * v + S * vPrev); vPrev = v;
    const y = apc * lp + apIn - apc * apOut; apIn = lp; apOut = y;
    line[pos] = y; if (++pos >= M) pos = 0;
    out[i] = v;
  }
  let pk = 0; for (let i = 0; i < n; i++) { const v = Math.abs(out[i]); if (v > pk) pk = v; }
  const g = 0.9 / (pk + 1e-12), fade = Math.min(n >> 2, Math.round(0.03 * sr));
  for (let i = 0; i < n; i++) out[i] *= g;
  for (let i = 0; i < fade; i++) { const f = Math.cos(((i + 1) / fade) * Math.PI * 0.5); out[n - fade + i] *= f * f; }
  return buf;
}

// bell partial tables: [ratio, amplitude, decay (fraction of `seconds`)]. B = church-bell-like, H = harmonic (celesta / music box)
const BELL_B = [[0.5, 0.40, 1.00], [1.0, 1.00, 0.90], [1.183, 0.65, 0.75], [1.506, 0.35, 0.60], [2.0, 0.55, 0.50], [2.514, 0.28, 0.38], [3.011, 0.22, 0.30], [4.166, 0.16, 0.22], [5.433, 0.10, 0.14], [6.796, 0.07, 0.10]];
const BELL_H = [[0.5, 0.20, 0.85], [1.0, 1.00, 0.90], [2.0, 0.55, 0.60], [3.0, 0.40, 0.45], [4.0, 0.30, 0.35], [5.0, 0.22, 0.28], [6.0, 0.16, 0.22], [7.0, 0.11, 0.17], [8.0, 0.08, 0.13], [10.0, 0.05, 0.10]];
/**
 * bellBuffer(ctx, {freq, seconds, inharmonic, brightness, seed}) -> AudioBuffer (STEREO, peak 0.9)
 *   Additive bell: 10 partials (+ detuned twins on the lower ones for the slow "beating" shimmer) with individual exponential
 *   decays, plus a short clapper tick.  `freq` is the strike note (ratio 1.0); a hum partial sits an octave below.
 *   inharmonic 0 = harmonic partials (celesta / glass / music box)  ..  1 = church-bell partials (minor third, 1.506, 2.514...).
 *   brightness 0..1 = level of the upper partials.  seconds = length: the longest partial has decayed by ~60 dB at `seconds`
 *   (the audible ring is ~60% of it).
 */
export function bellBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate;
  const freq = clamp(o.freq ?? 440, 40, sr * 0.2), seconds = Math.max(0.1, o.seconds ?? 4);
  const inh = clamp(o.inharmonic ?? 0.5, 0, 1), bright = clamp(o.brightness ?? 0.6, 0, 1);
  const n = Math.round(seconds * sr);
  const buf = ctx.createBuffer(2, n, sr);
  const rnd = mulberry32(mixSeed(o.seed ?? 1, Math.round(freq * 10), 9));
  const parts = [];
  for (let k = 0; k < BELL_B.length; k++) {
    const r = lerp(BELL_H[k][0], BELL_B[k][0], inh), amp = lerp(BELL_H[k][1], BELL_B[k][1], inh) * Math.pow(Math.max(bright, 0.03), k * 0.32);
    const dec = lerp(BELL_H[k][2], BELL_B[k][2], inh) * seconds / 6.9;       // time constant: the longest partial is down 60 dB at `seconds`
    const f = freq * r;
    if (f > sr * 0.45 || amp < 1e-4) continue;
    parts.push({ f, amp, tau: Math.max(0.02, dec), ph: rnd() * TAU });
    if (k < 5) parts.push({ f: f * (1 + 0.0009 * (k + 1) + 0.0004 * rnd()), amp: amp * 0.55, tau: Math.max(0.02, dec * 0.9), ph: rnd() * TAU });
  }
  for (let ch = 0; ch < 2; ch++) {
    const out = buf.getChannelData(ch);
    const det = ch === 0 ? 1 : 1.00035;
    for (const p of parts) {
      const w = (TAU * p.f * det) / sr, c2 = 2 * Math.cos(w);
      let y1 = Math.sin(p.ph - w), y0 = Math.sin(p.ph);           // recursive sine: y[n+1] = 2cos(w) y[n] - y[n-1]
      const dec = Math.exp(-1 / (p.tau * sr)); let env = p.amp;
      for (let i = 0; i < n && env > 1e-5; i++) {
        out[i] += env * y0;
        const y2 = c2 * y0 - y1; y1 = y0; y0 = y2; env *= dec;
      }
    }
    // clapper tick: 6 ms of highpassed noise
    const nt = Math.round(0.006 * sr), tr = mulberry32(mixSeed(o.seed ?? 1, ch, 3)); let pv = 0;
    for (let i = 0; i < nt && i < n; i++) { const wv = tr() * 2 - 1; const hp = wv - pv; pv = wv; const e = 1 - i / nt; out[i] += hp * e * e * 0.12 * (0.3 + 0.7 * bright); }
  }
  let pk = 0;
  for (let ch = 0; ch < 2; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < n; i++) { const v = Math.abs(d[i]); if (v > pk) pk = v; } }
  const g = 0.9 / (pk + 1e-12), fade = Math.min(n >> 2, Math.round(0.05 * sr));
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < n; i++) d[i] *= g;
    for (let i = 0; i < fade; i++) { const f = Math.cos(((i + 1) / fade) * Math.PI * 0.5); d[n - fade + i] *= f * f; }
  }
  return buf;
}

// ------------------------------------------------------------------------------------------------------------
// nodes
// ------------------------------------------------------------------------------------------------------------
/**
 * makeSaturator(ctx, amount 0..1) -> WaveShaperNode (4x oversampled).  Curve = tanh(k x)/tanh(k), k = 1 + 6*amount.
 *   Peak-normalised: full-scale in = full-scale out; small signals are amplified by k/tanh(k) (1.3 at 0 ... 7 at 1), so size the
 *   level you feed it (pre-gain) to choose how hard it saturates, and trim afterwards.  Inputs beyond +-1 are clamped.
 */
export function makeSaturator(ctx, amount = 0.5) {
  const ws = ctx.createWaveShaper();
  const N = 2049, curve = new Float32Array(N), k = 1 + 6 * clamp(amount, 0, 1), nrm = Math.tanh(k);
  for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * 2 - 1; curve[i] = Math.tanh(k * x) / nrm; }
  ws.curve = curve; ws.oversample = '4x';
  return ws;
}

/**
 * makePanner(ctx, {x,y,z, refDistance, rolloffFactor, maxDistance}) -> PannerNode (HRTF, inverse distance model, omnidirectional).
 *   World coordinates (metres, +y up, +x east, -z north) = Web Audio coordinates (the engine moves the listener with the camera).
 *   Defaults: refDistance 1, rolloffFactor 1, maxDistance 10000.  Inverse model gain = ref / (ref + rolloff*(d - ref)) for d >= ref.
 *   Move it later with panner.positionX.setValueAtTime(v, t) (or linearRampToValueAtTime) etc.
 */
export function makePanner(ctx, o = {}) {
  const p = ctx.createPanner();
  p.panningModel = 'HRTF'; p.distanceModel = 'inverse';
  p.refDistance = o.refDistance ?? 1; p.rolloffFactor = o.rolloffFactor ?? 1; p.maxDistance = o.maxDistance ?? 10000;
  p.coneInnerAngle = 360; p.coneOuterAngle = 360; p.coneOuterGain = 0;
  const x = o.x ?? 0, y = o.y ?? 0, z = o.z ?? -1;
  if (p.positionX) { p.positionX.value = x; p.positionY.value = y; p.positionZ.value = z; } else p.setPosition(x, y, z);
  return p;
}

/**
 * adsr(param, t0, {a, d, s, r, peak, sus, dur, base}) -> end time (s, context time)
 *   Schedules an envelope on an AudioParam starting at context time t0:
 *     base -> (linear attack `a`) -> peak -> (exponential decay over `d`) -> sustain -> gate off at t0+dur -> (exponential release over `r`) -> base
 *   a, d, r  seconds (defaults 0.01, 0.1, 0.3)       peak  top value (default 1)       base  rest value (default 0)
 *   s        sustain level as a FRACTION of peak (default 0.7)      sus  sustain level in ABSOLUTE units (overrides s)
 *   dur      gate length: seconds from t0 to note-off (default a + d); if dur < a the attack is cut and the release starts from the
 *            partially risen value.  The value is exactly `base` again at the returned end time t0 + dur + r.
 *   Does not cancel earlier events; call param.cancelScheduledValues(t0) first if you reuse a param.
 */
export function adsr(param, t0, o = {}) {
  const a = Math.max(0.001, o.a ?? 0.01), d = Math.max(0.001, o.d ?? 0.1), r = Math.max(0.001, o.r ?? 0.3);
  const peak = o.peak ?? 1, base = o.base ?? 0;
  const sus = o.sus !== undefined ? o.sus : base + (peak - base) * clamp(o.s ?? 0.7, 0, 1);
  const dur = Math.max(0, o.dur ?? (a + d));
  const tOff = t0 + dur;
  const tauD = d / 4, tauR = r / 6;
  let vOff;
  param.setValueAtTime(base, t0);
  if (dur >= a) {
    param.linearRampToValueAtTime(peak, t0 + a);
    param.setTargetAtTime(sus, t0 + a, tauD);
    vOff = sus + (peak - sus) * Math.exp(-(dur - a) / tauD);
  } else {
    vOff = base + (peak - base) * (dur / a);
    param.linearRampToValueAtTime(vOff, tOff);
  }
  param.setValueAtTime(vOff, tOff);
  param.setTargetAtTime(base, tOff, tauR);
  param.setValueAtTime(base, tOff + r);
  return tOff + r;
}

/**
 * periodicWave(ctx, kind, partials) -> PeriodicWave, band-limited additive tables ('saw' | 'square' | 'pulse').
 *   partials = number of harmonics (default 64; the browser band-limits further per played frequency, so aliasing is not an issue).
 *   'pulse' has duty cycle `width` (4th argument, default 0.25 = hollow/choir-like); partials may also be {partials, width}.
 *   Use: osc.setPeriodicWave(w).  Normalised by the browser to peak +-1.
 */
export function periodicWave(ctx, kind = 'saw', partials = 64, width = 0.25) {
  if (partials && typeof partials === 'object') { width = partials.width ?? width; partials = partials.partials ?? 64; }
  const N = Math.max(2, Math.min(512, Math.round(partials || 64))) + 1;
  const real = new Float32Array(N), imag = new Float32Array(N);
  for (let k = 1; k < N; k++) {
    if (kind === 'square') imag[k] = (k & 1) ? 1 / k : 0;
    else if (kind === 'pulse') real[k] = (2 / (k * Math.PI)) * Math.sin(k * Math.PI * clamp(width, 0.02, 0.98));
    else imag[k] = ((k & 1) ? 1 : -1) / k;                       // saw (rising ramp, like OscillatorNode 'sawtooth')
  }
  return ctx.createPeriodicWave(real, imag);
}
