// THE EYE - ambient sound design, part 1: pure buffer synthesis (no Web Audio graph, no clocks, no Math.random).
// Everything here is a deterministic function of (sample rate, options, seed).  Used by sfx_amb.js at init().
// Conventions: every function returns an AudioBuffer with two extra numeric properties, `rms` and `peak` (linear, measured
// after normalisation), so the layer can set gains in absolute dBFS (gain = targetRms / buf.rms).
//   * loops (rustle, rain, burble, crickets, cloth ...) are seamless: grains / events wrap around the buffer end and every
//     IIR filter runs on the periodic extension (two passes), so there is no tick at the loop point.
//   * one-shots (birds, drips, barks, creaks, scuffs ...) have short fades at both ends.
import { mulberry32 } from './util.js';

const TAU = Math.PI * 2;
const randn = (r) => (r() + r() + r() + r() - 2) * 1.7320508;
const wrapIdx = (k, n) => ((k % n) + n) % n;

// ---------------------------------------------------------------------------------------------------------------
// small DSP kit
// ---------------------------------------------------------------------------------------------------------------
/** RBJ biquad coefficients [b0,b1,b2,a1,a2] (a0 normalised).  'bp' = constant 0 dB peak gain (same as BiquadFilterNode). */
export function coef(type, fc, q, sr) {
  const w = (TAU * Math.min(fc, sr * 0.45)) / sr, c = Math.cos(w), s = Math.sin(w), al = s / (2 * q);
  let b0, b1, b2; const a0 = 1 + al, a1 = -2 * c, a2 = 1 - al;
  if (type === 'lp') { b1 = 1 - c; b0 = b2 = b1 / 2; }
  else if (type === 'hp') { b1 = -(1 + c); b0 = b2 = -b1 / 2; }
  else { b0 = al; b1 = 0; b2 = -al; }
  return [b0 / a0, b1 / a0, b2 / a0, a1 / a0, a2 / a0];
}
/** filter x in place.  loop=true: x is treated as periodic (two passes, the second one is kept). */
export function filt(x, c, loop = false) {
  const b0 = c[0], b1 = c[1], b2 = c[2], a1 = c[3], a2 = c[4], n = x.length;
  const src = loop ? Float32Array.from(x) : x;
  let z1 = 0, z2 = 0;
  for (let p = loop ? 0 : 1; p < 2; p++) {
    for (let i = 0; i < n; i++) {
      const xi = src[i], y = b0 * xi + z1;
      z1 = b1 * xi - a1 * y + z2; z2 = b2 * xi - a2 * y;
      if (p === 1) x[i] = y;
    }
  }
}
const lp4 = (x, fc, sr, loop) => { const k = coef('lp', fc, 0.707, sr); filt(x, k, loop); filt(x, k, loop); };
const hp4 = (x, fc, sr, loop) => { const k = coef('hp', fc, 0.707, sr); filt(x, k, loop); filt(x, k, loop); };

function stats(chs) {
  let ss = 0, n = 0, pk = 0;
  for (const d of chs) { for (let i = 0; i < d.length; i++) { const v = d[i], a = v < 0 ? -v : v; ss += v * v; if (a > pk) pk = a; } n += d.length; }
  return { rms: Math.sqrt(ss / Math.max(1, n)), pk };
}
/** normalise jointly (keeps channel balance) to a target RMS, but never above `peak`; writes into buf; stores buf.rms / buf.peak */
function finish(buf, chs, { rms, peak = 0.98, targetPeak, crest } = {}) {
  let s = stats(chs);
  if (crest) {          // soft-limit the crest factor (peak / rms) so sparse loud grains cannot dominate the loop's peak
    const c = crest * s.rms;
    for (const d of chs) for (let i = 0; i < d.length; i++) d[i] = c * Math.tanh(d[i] / c);
    s = stats(chs);
  }
  let g = targetPeak ? targetPeak / (s.pk + 1e-12) : (rms ?? 0.2) / (s.rms + 1e-12);
  if (s.pk * g > peak) g = peak / (s.pk + 1e-12);
  for (let c = 0; c < chs.length; c++) { const d = chs[c]; for (let i = 0; i < d.length; i++) d[i] *= g; buf.getChannelData(c).set(d); }
  buf.rms = s.rms * g; buf.peak = s.pk * g;
  return buf;
}
function fades(d, sr, inMs = 2, outMs = 20) {
  const a = Math.max(1, Math.round(inMs * 1e-3 * sr)), b = Math.max(1, Math.round(outMs * 1e-3 * sr)), n = d.length;
  for (let i = 0; i < a && i < n; i++) d[i] *= i / a;
  for (let i = 0; i < b && i < n; i++) d[n - 1 - i] *= i / b;
}
const newBuf = (ctx, ch, secs) => ctx.createBuffer(ch, Math.max(64, Math.round(secs * ctx.sampleRate)), ctx.sampleRate);
const seedOf = (seed, c, k = 0) => ((Math.imul(seed | 0, 0x9E3779B1) ^ Math.imul(c + 1, 0x85EBCA6B) ^ Math.imul(k + 7, 0xC2B2AE35)) >>> 0) || 1;

// hashed 1-D value noise (smooth), used inside buffer synthesis
function hashf(i, seed) { let h = Math.imul(i | 0, 0x9E3779B1) ^ Math.imul(seed | 0, 0x85EBCA6B); h ^= h >>> 15; h = Math.imul(h, 0x2C1B3C6D); h ^= h >>> 12; h = Math.imul(h, 0x297A2D39); h ^= h >>> 15; return (h >>> 0) / 4294967296; }
export function vnoise(x, seed = 0) { const i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return hashf(i, seed) * (1 - u) + hashf(i + 1, seed) * u; }

/** damped sinusoid added into a circular array: amp * exp(-t/tau) * sin(w t + ph) */
function addRing(d, n, pos, f, tau, amp, ph, sr) {
  const len = Math.min(Math.ceil(tau * sr * 6.9), 16384), dec = Math.exp(-1 / (tau * sr)), w = (TAU * f) / sr;
  const c = Math.cos(w) * dec, s = Math.sin(w) * dec;
  let re = amp * Math.cos(ph), im = amp * Math.sin(ph), k = pos % n;
  for (let i = 0; i < len; i++) {
    d[k] += im; if (++k >= n) k = 0;
    const t = re * c - im * s; im = re * s + im * c; re = t;
  }
}
/** unit-RMS array of damped-ring "drops": spec {rate, fLo, fHi, tauLo, tauHi, sigma} */
function dropsArray(n, sr, r, secs, sp) {
  const d = new Float32Array(n), count = Math.round(sp.rate * secs), lr = Math.log(sp.fHi / sp.fLo);
  for (let k = 0; k < count; k++) {
    const f = sp.fLo * Math.exp(lr * r()), tau = (sp.tauLo + (sp.tauHi - sp.tauLo) * r()) * 1e-3;
    addRing(d, n, (r() * n) | 0, f, tau, Math.exp(randn(r) * (sp.sigma ?? 0.6)), r() * TAU, sr);
  }
  return d;
}
function unit(d) { const s = stats([d]); const g = 1 / (s.rms + 1e-12); for (let i = 0; i < d.length; i++) d[i] *= g; return d; }
function whiteArray(n, r) { const d = new Float32Array(n); for (let i = 0; i < n; i++) d[i] = r() * 2 - 1; return d; }
function mixInto(dst, src, w) { for (let i = 0; i < dst.length; i++) dst[i] += src[i] * w; }

// ---------------------------------------------------------------------------------------------------------------
// wind / foliage / cloth textures
// ---------------------------------------------------------------------------------------------------------------
/**
 * Granular rustle (dry stalks, leaves, cloth): many short windowed noise grains of lognormal amplitude, band-limited.
 *  layers: [{density /s, minMs, maxMs, sigma, gain}]  hp/lp: band edges (Hz)
 */
export function rustleBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 9, ch = o.mono ? 1 : 2, buf = newBuf(ctx, ch, secs), n = buf.length, chs = [];
  const layers = o.layers || [{ density: 200, minMs: 0.4, maxMs: 3, sigma: 0.9, gain: 1 }];
  for (let c = 0; c < ch; c++) {
    const d = new Float32Array(n), r = mulberry32(seedOf(o.seed ?? 1, c));
    for (const L of layers) {
      const count = Math.round(L.density * secs);
      for (let g = 0; g < count; g++) {
        const pos = (r() * n) | 0, len = Math.max(3, Math.round((L.minMs + (L.maxMs - L.minMs) * r()) * 1e-3 * sr));
        const amp = (L.gain ?? 1) * Math.exp(randn(r) * L.sigma), inv = TAU / len;
        let k = pos;
        for (let i = 0; i < len; i++) { d[k] += amp * (0.5 - 0.5 * Math.cos(inv * (i + 0.5))) * (r() * 2 - 1); if (++k >= n) k = 0; }
      }
    }
    if (o.hp) hp4(d, o.hp, sr, true);
    if (o.lp) lp4(d, o.lp, sr, true);
    if (o.am) {                                   // slow random amplitude texture (periodic: integer number of cells per loop)
      const cells = Math.max(2, Math.round(secs * o.am.rate)), sd = seedOf(o.seed ?? 1, c, 5);
      for (let i = 0; i < n; i++) { const x = (i / n) * cells; const i0 = Math.floor(x), f = x - i0, u = f * f * (3 - 2 * f); const a = hashf(i0 % cells, sd), b = hashf((i0 + 1) % cells, sd); d[i] *= 1 - o.am.depth + o.am.depth * (a + (b - a) * u) * 2; }
    }
    chs.push(d);
  }
  return finish(buf, chs, { rms: o.rms ?? 0.2, crest: o.crest ?? 4.2 });
}

/** low "flap" thumps (loose coat in a strong wind): lowpassed noise gated by irregular soft pulses */
export function flapBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 8, buf = newBuf(ctx, 2, secs), n = buf.length, chs = [];
  for (let c = 0; c < 2; c++) {
    const r = mulberry32(seedOf(o.seed ?? 3, c)), d = new Float32Array(n), base = whiteArray(n, r);
    lp4(base, 420, sr, true); hp4(base, 60, sr, true);
    let t = r() * 0.1;
    while (t < secs) {
      const len = Math.round((0.05 + 0.1 * r()) * sr), amp = Math.exp(randn(r) * 0.5), pos = Math.round(t * sr);
      for (let i = 0; i < len; i++) { const k = (pos + i) % n, w = Math.sin(Math.PI * i / len); d[k] += base[k] * amp * w * w; }
      t += 0.085 + 0.2 * r() * r() * 2;
    }
    chs.push(d);
  }
  return finish(buf, chs, { rms: 0.2, crest: 4.5 });
}

// ---------------------------------------------------------------------------------------------------------------
// rain / water
// ---------------------------------------------------------------------------------------------------------------
/** rain texture.  kind 'hiss' (dense fine drops + floor) | 'patter' (leaf-sized drops) | 'big' (heavy drops on soil / puddles) | 'roof' */
export function rainBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 10, buf = newBuf(ctx, 2, secs), n = buf.length, chs = [], kind = o.kind || 'hiss';
  for (let c = 0; c < 2; c++) {
    const r = mulberry32(seedOf(o.seed ?? 5, c, kind.length));
    const d = new Float32Array(n);
    if (kind === 'hiss') {
      const a = unit(dropsArray(n, sr, r, secs, { rate: 1500, fLo: 2400, fHi: 9000, tauLo: 0.4, tauHi: 1.4, sigma: 0.5 }));
      const f = whiteArray(n, r); hp4(f, 2200, sr, true); lp4(f, 8500, sr, true); unit(f);
      const g = whiteArray(n, r); lp4(g, 1100, sr, true); hp4(g, 250, sr, true); unit(g);
      mixInto(d, a, 1.0); mixInto(d, f, 0.8); mixInto(d, g, 0.35);
    } else if (kind === 'patter') {
      const a = unit(dropsArray(n, sr, r, secs, { rate: 230, fLo: 1300, fHi: 4600, tauLo: 1.4, tauHi: 4.5, sigma: 0.75 }));
      const b = unit(dropsArray(n, sr, r, secs, { rate: 38, fLo: 650, fHi: 1900, tauLo: 4, tauHi: 10, sigma: 0.6 }));
      mixInto(d, a, 1.0); mixInto(d, b, 0.55);
    } else if (kind === 'big') {
      const a = unit(dropsArray(n, sr, r, secs, { rate: 16, fLo: 230, fHi: 820, tauLo: 11, tauHi: 30, sigma: 0.5 }));
      const b = unit(dropsArray(n, sr, r, secs, { rate: 55, fLo: 900, fHi: 2500, tauLo: 5, tauHi: 13, sigma: 0.6 }));
      mixInto(d, a, 1.0); mixInto(d, b, 0.7);
    } else {   // 'roof': sparse tinny pings
      const a = unit(dropsArray(n, sr, r, secs, { rate: 120, fLo: 1800, fHi: 4800, tauLo: 6, tauHi: 22, sigma: 0.8 }));
      mixInto(d, a, 1.0);
    }
    chs.push(d);
  }
  return finish(buf, chs, { rms: 0.2, crest: kind === 'big' ? 6 : 5 });
}

/** babbling water in a ditch: rising-pitch bubbles (Minnaert) + a low rush */
export function burbleBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 11, buf = newBuf(ctx, 2, secs), n = buf.length, chs = [];
  for (let c = 0; c < 2; c++) {
    const r = mulberry32(seedOf(o.seed ?? 9, c));
    const d = new Float32Array(n), count = Math.round((o.rate ?? 150) * secs);
    for (let k = 0; k < count; k++) {
      const f0 = 260 * Math.exp(Math.log(10) * r()), life = 0.014 + 0.04 * r(), rise = 1.15 + 0.8 * r(), amp = Math.exp(randn(r) * 0.6);
      const len = Math.round(life * sr * 2.2), tau = life / 3.2;
      let ph = r() * TAU, k2 = (r() * n) | 0;
      for (let i = 0; i < len; i++) {
        const t = i / sr, f = f0 * (1 + (rise - 1) * Math.min(1, t / life));
        ph += (TAU * f) / sr;
        d[k2] += amp * Math.exp(-t / tau) * Math.sin(ph) * Math.min(1, i / 12);
        if (++k2 >= n) k2 = 0;
      }
    }
    unit(d);
    const rush = whiteArray(n, r); lp4(rush, 700, sr, true); hp4(rush, 120, sr, true); unit(rush);
    const hiss = whiteArray(n, r); hp4(hiss, 2500, sr, true); lp4(hiss, 6500, sr, true); unit(hiss);
    mixInto(d, rush, 0.45); mixInto(d, hiss, 0.18);
    chs.push(d);
  }
  return finish(buf, chs, { rms: 0.2, crest: 4.5 });
}

/** one drip / drop sound (mono, short). kind 'plink' (bubble in a puddle) | 'tick' (on a leaf / stalk) | 'plop' (soil) */
export function dripBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, kind = o.kind || 'plink', r = mulberry32(seedOf(o.seed ?? 1, kind.length, 11));
  const secs = kind === 'plop' ? 0.28 : kind === 'tick' ? 0.1 : 0.22, buf = newBuf(ctx, 1, secs), n = buf.length, d = new Float32Array(n);
  let f0, rise, tau;
  if (kind === 'plink') { f0 = 900 + 1500 * r(); rise = 1.25 + 0.3 * r(); tau = 0.010 + 0.007 * r(); }
  else if (kind === 'plop') { f0 = 330 + 330 * r(); rise = 1.4 + 0.4 * r(); tau = 0.022 + 0.01 * r(); }
  else { f0 = 3000 + 2400 * r(); rise = 1.0; tau = 0.0022 + 0.001 * r(); }
  const life = tau * 3.5;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, f = f0 * (1 + (rise - 1) * Math.min(1, t / life));
    ph += (TAU * f) / sr;
    d[i] = Math.exp(-t / tau) * Math.sin(ph) * Math.min(1, i / 6);
  }
  // click transient
  const nc = Math.round(0.0008 * sr);
  for (let i = 0; i < nc; i++) d[i] += (r() * 2 - 1) * (1 - i / nc) * (kind === 'tick' ? 0.8 : 0.35);
  fades(d, sr, 0.3, 30);
  return finish(buf, [d], { targetPeak: 0.9 });
}

// ---------------------------------------------------------------------------------------------------------------
// insects & frogs
// ---------------------------------------------------------------------------------------------------------------
function cricketPulse(d, n, pos, f, len, amp, ph, sr, att = 0.0028, dec = 0.0048) {
  const w = (TAU * f) / sr, k0 = pos;
  for (let i = 0; i < len; i++) {
    const t = i / sr, e = t < att ? 0.5 - 0.5 * Math.cos((Math.PI * t) / att) : Math.exp(-(t - att) / dec);
    const k = (k0 + i) % n;
    d[k] += amp * e * (Math.sin(ph + w * i * (1 - 0.025 * i / len)) + 0.1 * Math.sin(2 * (ph + w * i)));
  }
}
/**
 * Cricket / grasshopper chorus, stereo, seamless loop.  voices: [{fc, rate, n, pp, pan, gain, kind}]
 *  kind 'chirp' (field cricket: n pulses of period pp, `rate` chirps/s) | 'trill' (continuous pulse trains in bursts) | 'buzz' (grasshopper zizz)
 */
export function cricketBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 14, buf = newBuf(ctx, 2, secs), n = buf.length;
  const L = new Float32Array(n), R = new Float32Array(n), r = mulberry32(seedOf(o.seed ?? 21, 0, 3));
  for (const v of o.voices) {
    const mono = new Float32Array(n), kind = v.kind || 'chirp', len = Math.round(0.016 * sr);
    if (kind === 'chirp') {
      const count = Math.max(1, Math.round(v.rate * secs)), period = secs / count, off = r() * period;
      for (let k = 0; k < count; k++) {
        const t0 = off + k * period + (r() - 0.5) * 0.3 * period, np = v.n + (r() < 0.25 ? 1 : r() < 0.2 ? -1 : 0);
        const f = v.fc * (1 + 0.005 * randn(r)), a = v.gain * (0.7 + 0.5 * r());
        for (let p = 0; p < Math.max(2, np); p++) cricketPulse(mono, n, wrapIdx(Math.round((t0 + p * v.pp * (1 + 0.04 * randn(r))) * sr), n), f, len, a * (p === 0 ? 0.75 : 1) * (0.9 + 0.2 * r()), r() * TAU, sr);
      }
    } else {
      const trill = kind === 'trill';
      let t = r() * 2;
      while (t < secs) {
        const dur = trill ? 1.4 + 2.2 * r() : 0.9 + 1.4 * r(), pp = v.pp * (1 + 0.04 * randn(r)), f = v.fc * (1 + 0.01 * randn(r)), a = v.gain * (0.7 + 0.5 * r());
        for (let q = 0; q < dur / pp; q++) {
          const u = q * pp / dur, env = Math.min(1, u * 6, (1 - u) * 6);
          cricketPulse(mono, n, wrapIdx(Math.round((t + q * pp) * sr), n), f * (1 + 0.004 * Math.sin(q * 0.7)), trill ? len : Math.round(0.009 * sr), a * env, r() * TAU, sr, trill ? 0.0028 : 0.0012, trill ? 0.0048 : 0.003);
        }
        t += dur + (trill ? 0.8 + 2.4 * r() : 2 + 4 * r());
      }
    }
    // stereo placement: equal-power pan + interaural delay
    const a = ((v.pan + 1) * Math.PI) / 4, gl = Math.cos(a), gr = Math.sin(a), itd = Math.round(Math.abs(v.pan) * 0.0005 * sr);
    for (let i = 0; i < n; i++) {
      const x = mono[i];
      L[(i + (v.pan > 0 ? itd : 0)) % n] += x * gl; R[(i + (v.pan < 0 ? itd : 0)) % n] += x * gr;
    }
  }
  return finish(buf, [L, R], { targetPeak: 0.9 });
}

/** frog calls (mono one-shots).  kind 'peep' (tree-frog upward whistle) | 'croak' (pulsed marsh-frog croak) | 'trillfrog' */
export function frogBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, kind = o.kind || 'peep', r = mulberry32(seedOf(o.seed ?? 1, kind.length, 31));
  const secs = kind === 'peep' ? 0.22 : kind === 'croak' ? 0.34 : 0.5, buf = newBuf(ctx, 1, secs), n = buf.length, d = new Float32Array(n);
  if (kind === 'peep') {
    const f0 = 2500 + 500 * r(), f1 = f0 * (1.18 + 0.1 * r()), dur = 0.13 + 0.03 * r(); let ph = 0;
    for (let i = 0; i < n; i++) {
      const u = i / (dur * sr); if (u >= 1) break;
      const f = f0 + (f1 - f0) * Math.pow(u, 0.7); ph += (TAU * f) / sr;
      const e = Math.pow(Math.sin(Math.PI * Math.pow(u, 0.55)), 0.9);
      d[i] = e * (Math.sin(ph) + 0.18 * Math.sin(2 * ph));
    }
  } else if (kind === 'croak') {
    const pulses = 4 + ((r() * 3) | 0), pp = 0.024 + 0.006 * r(), fb = 520 + 140 * r();
    for (let p = 0; p < pulses; p++) {
      const u = p / (pulses - 1), env = Math.sin(Math.PI * (0.12 + 0.8 * u)), pos = Math.round((0.01 + p * pp) * sr);
      addRing(d, n, pos, fb * (1.1 - 0.2 * u), 0.0075, env, r() * TAU, sr);
      addRing(d, n, pos, fb * 2.15 * (1.1 - 0.2 * u), 0.005, env * 0.55, r() * TAU, sr);
      addRing(d, n, pos, 1250 + 200 * r(), 0.004, env * 0.35, r() * TAU, sr);
    }
  } else {      // 'trillfrog': fast pulse trill at ~2 kHz
    const pulses = 14 + ((r() * 6) | 0), pp = 0.0155, fb = 1900 + 300 * r();
    for (let p = 0; p < pulses; p++) { const u = p / pulses; addRing(d, n, Math.round((0.01 + p * pp) * sr), fb, 0.0045, Math.sin(Math.PI * u) ** 0.8, r() * TAU, sr); }
  }
  fades(d, sr, 0.5, 25);
  return finish(buf, [d], { targetPeak: 0.9 });
}

// ---------------------------------------------------------------------------------------------------------------
// birds
// ---------------------------------------------------------------------------------------------------------------
/** additive tone with frequency glide (hz fa -> fb, exponent `curve`), vibrato and two overtones, windowed; adds into d */
function tone(d, sr, t0, dur, fa, fb, o = {}) {
  const n0 = Math.round(t0 * sr), len = Math.max(8, Math.round(dur * sr));
  const amp = o.amp ?? 1, h2 = o.h2 ?? 0.15, h3 = o.h3 ?? 0.05, curve = o.curve ?? 1, vibR = o.vibR ?? 0, vibD = o.vibD ?? 0, skew = o.skew ?? 1, pw = o.pw ?? 0.8;
  let ph = o.ph ?? 0;
  for (let i = 0; i < len; i++) {
    const idx = n0 + i; if (idx < 0 || idx >= d.length) continue;
    const u = i / len;
    let f = fa + (fb - fa) * Math.pow(u, curve);
    if (vibD) f *= 1 + vibD * Math.sin((TAU * vibR * i) / sr);
    ph += (TAU * f) / sr;
    const env = Math.pow(Math.max(0, Math.sin(Math.PI * Math.pow(u, skew))), pw);
    let s = Math.sin(ph);
    if (f * 2 < sr * 0.45) s += h2 * Math.sin(2 * ph);
    if (f * 3 < sr * 0.45) s += h3 * Math.sin(3 * ph);
    d[idx] += amp * env * s;
  }
}
function noteBuffer(ctx, secs, fn, targetPeak = 0.9) {
  const sr = ctx.sampleRate, buf = newBuf(ctx, 1, secs), d = new Float32Array(buf.length);
  fn(d, sr); fades(d, sr, 1, 40);
  return finish(buf, [d], { targetPeak });
}
/** songbird phrases.  kind: chaff | flute | bunting | warble | swallow | dove | tit */
export function birdPhrase(ctx, kind, seed = 1) {
  const r = mulberry32(seedOf(seed, kind.length, 77));
  switch (kind) {
    case 'chaff': return noteBuffer(ctx, 1.05, (d, sr) => {                      // chaffinch: descending run + flourish
      const n = 9 + ((r() * 3) | 0); let t = 0.03, f = 5300 + r() * 500;
      for (let i = 0; i < n; i++) { const dur = 0.040 + i * 0.0024; tone(d, sr, t, dur, f * 1.04, f * 0.93, { amp: 0.6 + 0.4 * Math.sin((Math.PI * (i + 0.5)) / n), h2: 0.1 }); t += dur + 0.017 + i * 0.0016; f *= 0.955; }
      t += 0.04; tone(d, sr, t, 0.09, 3300, 4700, { amp: 0.95, curve: 0.8 }); t += 0.1; tone(d, sr, t, 0.15, 4700, 2900, { amp: 0.9 });
    });
    case 'flute': return noteBuffer(ctx, 1.9, (d, sr) => {                       // blackbird / thrush: slow flutey phrase
      let t = 0.05, f = 1900 + r() * 700; const n = 4 + ((r() * 2) | 0);
      for (let i = 0; i < n; i++) {
        const dur = 0.16 + r() * 0.16, f2 = f * (0.78 + 0.5 * r());
        tone(d, sr, t, dur, f, f2, { amp: 0.8 + 0.2 * r(), h2: 0.22, h3: 0.07, pw: 0.9, skew: 0.8 + 0.4 * r() }); t += dur + 0.06 + 0.1 * r(); f = Math.max(1500, Math.min(3400, f2 * (0.9 + 0.3 * r())));
      }
      tone(d, sr, t, 0.32, f, f * 1.12, { amp: 0.7, vibR: 26, vibD: 0.05, h2: 0.2 });
    });
    case 'bunting': return noteBuffer(ctx, 1.5, (d, sr) => {                     // corn bunting / yellowhammer: tsit tsit ... jangle
      let t = 0.04; const f = 4100 + r() * 300;
      for (let i = 0; i < 6; i++) { tone(d, sr, t, 0.05, f, f * 1.04, { amp: 0.8, h2: 0.3 }); t += 0.115; }
      tone(d, sr, t + 0.03, 0.55, f * 1.04, f * 1.2, { amp: 0.75, vibR: 46, vibD: 0.05, h2: 0.3, skew: 0.9 });
    });
    case 'warble': return noteBuffer(ctx, 3.6, (d, sr) => {                      // skylark-like continuous high warble
      const n = d.length, s1 = seedOf(seed, 1), s2 = seedOf(seed, 2), s3 = seedOf(seed, 3), s4 = seedOf(seed, 4); let ph = 0;
      for (let i = 0; i < n; i++) {
        const t = i / sr, u = i / n;
        const f = 3100 + 1500 * (0.5 * vnoise(t * 8, s1) + 0.3 * vnoise(t * 17, s2) + 0.2 * vnoise(t * 31, s3) - 0.5);
        ph += (TAU * f) / sr;
        const env = Math.pow(Math.sin(Math.PI * u), 0.8) * (0.35 + 0.65 * vnoise(t * 3.2, s4));
        d[i] = env * (Math.sin(ph) + 0.2 * Math.sin(2 * ph));
      }
    });
    case 'swallow': return noteBuffer(ctx, 0.7, (d, sr) => {                     // swallow twitter
      let t = 0.02;
      for (let i = 0; i < 7; i++) { const f = 5000 + 1800 * r(), up = r() < 0.6; const dur = 0.04 + 0.04 * r(); tone(d, sr, t, dur, up ? f : f * 1.3, up ? f * 1.3 : f, { amp: 0.6 + 0.4 * r(), h2: 0.25 }); t += dur + 0.025 + 0.03 * r(); }
    });
    case 'dove': return noteBuffer(ctx, 2.0, (d, sr) => {                        // wood pigeon: coo-COO-coo, coo-COO
      const f = 430 + 40 * r(), o = { h2: 0.35, h3: 0.1, pw: 1, vibR: 5.5, vibD: 0.012 };
      tone(d, sr, 0.05, 0.14, f * 0.9, f, { ...o, amp: 0.6 }); tone(d, sr, 0.22, 0.4, f * 1.18, f * 1.08, { ...o, amp: 1, skew: 0.7 }); tone(d, sr, 0.68, 0.2, f * 1.0, f * 0.9, { ...o, amp: 0.55 });
      tone(d, sr, 1.1, 0.14, f * 0.9, f, { ...o, amp: 0.55 }); tone(d, sr, 1.27, 0.5, f * 1.18, f * 1.04, { ...o, amp: 0.95, skew: 0.7 });
    });
    default: return noteBuffer(ctx, 0.5, (d, sr) => { tone(d, sr, 0.02, 0.1, 6200, 7400, { amp: 0.7 }); tone(d, sr, 0.16, 0.1, 6400, 7600, { amp: 0.7 }); tone(d, sr, 0.3, 0.1, 6600, 7000, { amp: 0.6 }); });
  }
}
/** a burst of sharp alarm calls ("tchk-tchk-tchk"), n calls spaced `gap` s */
export function alarmBuffer(ctx, o = {}) {
  const r = mulberry32(seedOf(o.seed ?? 1, 5, 41)), n = o.n ?? 5, gap = o.gap ?? 0.085;
  return noteBuffer(ctx, n * gap + 0.12, (d, sr) => {
    for (let i = 0; i < n; i++) {
      const t = 0.01 + i * gap * (1 + 0.12 * randn(r)), f = (o.f ?? 3500) * (1 + 0.04 * randn(r)), a = Math.pow(0.9, i) * (0.8 + 0.2 * r());
      tone(d, sr, t, 0.022, f * 1.15, f * 0.85, { amp: a, h2: 0.55, h3: 0.3, pw: 0.7 });
      const nb = Math.round(0.012 * sr), k0 = Math.round(t * sr); for (let j = 0; j < nb; j++) if (k0 + j < d.length) d[k0 + j] += (r() * 2 - 1) * 0.5 * a * (1 - j / nb);
    }
    bpIn(d, 3300, 0.45, sr);
  });
}
function bpIn(d, f, q, sr) { const k = coef('bp', f, q, sr), t = Float32Array.from(d); filt(t, k, false); for (let i = 0; i < d.length; i++) d[i] = d[i] * 0.35 + t[i] * 1.4; }
/** wing flutter of a flock taking off: many desynchronised wing-beat trains, loud start then settling.  stereo */
export function flutterBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 3.4, buf = newBuf(ctx, 2, secs), n = buf.length, chs = [];
  for (let c = 0; c < 2; c++) {
    const r = mulberry32(seedOf(o.seed ?? 4, c, 51)), d = new Float32Array(n), base = whiteArray(n, r);
    hp4(base, 600, sr); lp4(base, 3200, sr);
    for (let b = 0; b < 16; b++) {
      const rate0 = 9 + 4 * r(), rate1 = rate0 * (0.78 + 0.1 * r()), t0 = r() * 0.5, lvl = 0.5 + 0.5 * r(), end = secs * (0.55 + 0.4 * r());
      let t = t0;
      while (t < end) {
        const u = t / secs, rate = rate0 + (rate1 - rate0) * u, len = Math.round((0.022 + 0.014 * r()) * sr), pos = Math.round(t * sr);
        const env = lvl * (0.2 + 0.8 * Math.exp(-t * 1.1)) * Math.min(1, (end - t) / 0.5);
        for (let i = 0; i < len && pos + i < n; i++) { const w = Math.sin(Math.PI * i / len); d[pos + i] += base[pos + i] * env * w * w; }
        t += (1 / rate) * (1 + 0.1 * randn(r));
      }
    }
    chs.push(d);
  }
  for (const d of chs) fades(d, sr, 2, 120);
  return finish(buf, chs, { rms: 0.2, peak: 0.95 });
}

// ---------------------------------------------------------------------------------------------------------------
// dog, wood creak, footsteps
// ---------------------------------------------------------------------------------------------------------------
/** one dog bark (mono).  f0a -> f0b: pitch glide; big = lower formants */
export function dogBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = (o.dur ?? 0.22) + 0.12, buf = newBuf(ctx, 1, secs), n = buf.length, r = mulberry32(seedOf(o.seed ?? 1, 2, 91));
  const src = new Float32Array(n), f0a = o.f0a ?? 330, f0b = o.f0b ?? 230, dur = o.dur ?? 0.22, ns = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr, u = Math.min(1, t / dur), f0 = (f0a + (f0b - f0a) * u) * (1 + 0.012 * randn(r));
    ph += (TAU * f0) / sr;
    const K = Math.min(28, Math.floor(4200 / f0)); let s = 0;
    for (let k = 1; k <= K; k++) s += Math.sin(k * ph) / Math.pow(k, 0.95);
    const env = (t < 0.006 ? t / 0.006 : 1) * Math.exp(-Math.max(0, t - 0.03) / (dur * 0.42));
    src[i] = s * env; ns[i] = (r() * 2 - 1) * env * 0.5;
  }
  const sc = o.big ? 0.82 : 1;
  const out = new Float32Array(n);
  for (const [fc, q, g] of [[720 * sc, 4.5, 1], [1500 * sc, 6, 0.6], [2700 * sc, 7, 0.28]]) {
    const a = Float32Array.from(src), b = Float32Array.from(ns), k = coef('bp', fc, q, sr);
    filt(a, k); filt(b, k);
    for (let i = 0; i < n; i++) out[i] += (a[i] + b[i] * 0.55) * g;
  }
  fades(out, sr, 1, 40);
  return finish(buf, [out], { targetPeak: 0.9 });
}
/** stick-slip creak of wood / a rusty axle: pulse train with gliding rate through two resonances */
export function creakBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = o.seconds ?? 0.9, buf = newBuf(ctx, 1, secs), n = buf.length, d = new Float32Array(n), r = mulberry32(seedOf(o.seed ?? 1, 3, 61));
  const r0 = o.rate0 ?? 30, r1 = o.rate1 ?? 70, f1 = o.f1 ?? 640, f2 = o.f2 ?? 1350;
  let t = 0.02;
  while (t < secs - 0.05) {
    const u = t / secs, rate = r0 + (r1 - r0) * Math.pow(u, 0.8), env = Math.pow(Math.sin(Math.PI * Math.min(1, u * 1.05)), 0.9) * (0.7 + 0.3 * r());
    const pos = Math.round(t * sr), a = env * Math.exp(randn(r) * 0.3);
    addRing(d, n, pos, f1 * (1 + 0.25 * u + 0.05 * randn(r)), 0.0062, a, r() * TAU, sr);
    addRing(d, n, pos, f2 * (1 + 0.2 * u + 0.05 * randn(r)), 0.0042, a * 0.6, r() * TAU, sr);
    t += (1 / rate) * (1 + 0.28 * randn(r));
  }
  fades(d, sr, 4, 60);
  return finish(buf, [d], { targetPeak: 0.9 });
}
/** boot scuff / weight shift on gravel (mono, ~0.3 s) */
export function scuffBuffer(ctx, o = {}) {
  const sr = ctx.sampleRate, secs = 0.34, buf = newBuf(ctx, 1, secs), n = buf.length, d = new Float32Array(n), r = mulberry32(seedOf(o.seed ?? 1, 4, 71));
  const span = o.span ?? 0.17, count = o.grains ?? 11, nz = whiteArray(n, r);
  for (let g = 0; g < count; g++) {
    const t = span * Math.pow(r(), 0.8), pos = Math.round(t * sr), len = Math.round((0.0015 + 0.004 * r()) * sr), a = Math.exp(randn(r) * 0.55) * (1 - 0.5 * t / span);
    for (let i = 0; i < len && pos + i < n; i++) d[pos + i] += nz[pos + i] * a * Math.sin((Math.PI * i) / len);
  }
  hp4(d, 1100, sr); lp4(d, 5200, sr);
  const th = Math.round(0.05 * sr);   // soft thud of the weight shift
  for (let i = 0; i < th; i++) d[i] += Math.sin(TAU * 95 * i / sr) * Math.exp(-i / (0.016 * sr)) * (o.thud ?? 0.0) * 4;
  fades(d, sr, 1, 50);
  return finish(buf, [d], { targetPeak: 0.9 });
}
