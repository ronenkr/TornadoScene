// Small math helpers shared by CPU-side code (timeline, placement, audio scheduling).
// GLSL equivalents live in render/shaderlib.js.

export const PI = Math.PI;
export const TAU = Math.PI * 2;
export const DEG = Math.PI / 180;

export const clamp = (x, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const invLerp = (a, b, x) => (x - a) / (b - a);
export const remap = (x, a, b, c, d) => c + ((x - a) / (b - a)) * (d - c);
export const saturate = (x) => clamp(x, 0, 1);
export const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
export const smootherstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
};
export const mix = lerp;
export const fract = (x) => x - Math.floor(x);
export const sign = (x) => (x < 0 ? -1 : x > 0 ? 1 : 0);
export const mod = (x, m) => ((x % m) + m) % m;

// ---- easing -------------------------------------------------------------
export const ease = {
  linear: (t) => t,
  inQuad: (t) => t * t,
  outQuad: (t) => 1 - (1 - t) * (1 - t),
  inOutQuad: (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2),
  inCubic: (t) => t * t * t,
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  inOutSine: (t) => -(Math.cos(Math.PI * t) - 1) / 2,
  smooth: (t) => t * t * (3 - 2 * t),
  smoother: (t) => t * t * t * (t * (t * 6 - 15) + 10),
};

// ---- hashing / noise (deterministic, CPU) -----------------------------
export function hash1(n) {
  // integer-ish hash -> [0,1)
  let x = Math.sin(n * 127.1 + 311.7) * 43758.5453123;
  return x - Math.floor(x);
}
export function hash2(x, y) {
  const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return h - Math.floor(h);
}
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function valueNoise2(x, y) {
  const xi = Math.floor(x), yi = Math.floor(y);
  const xf = x - xi, yf = y - yi;
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi), b = hash2(xi + 1, yi), c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  return lerp(lerp(a, b, u), lerp(c, d, u), v);
}
export function fbm2(x, y, oct = 4) {
  let a = 0.5, s = 0, f = 1;
  for (let i = 0; i < oct; i++) { s += a * valueNoise2(x * f, y * f); f *= 2.03; a *= 0.5; }
  return s;
}
// smooth 1D noise in [-1,1] (for camera shake etc.)
export function noise1(t) {
  const i = Math.floor(t), f = t - i;
  const a = hash1(i) * 2 - 1, b = hash1(i + 1) * 2 - 1;
  const u = f * f * (3 - 2 * f);
  return a + (b - a) * u;
}

// ---- keyframed curves -----------------------------------------------------
/**
 * Piecewise curve through [t, value, easeName?] keys. Value interpolation between key i and i+1
 * uses the ease of key i (default 'smooth'). Clamps outside the range.
 * Usage: const f = curve([[0,0],[10,1,'inOutCubic'],[20,0.5]]); f(t)
 */
export function curve(keys, defaultEase = 'smooth') {
  const ks = keys.slice().sort((a, b) => a[0] - b[0]);
  return function (t) {
    if (t <= ks[0][0]) return ks[0][1];
    const last = ks[ks.length - 1];
    if (t >= last[0]) return last[1];
    let i = 0;
    while (i < ks.length - 2 && t > ks[i + 1][0]) i++;
    const [t0, v0, e0] = ks[i];
    const [t1, v1] = ks[i + 1];
    const u = (t - t0) / (t1 - t0);
    const fn = ease[e0 || defaultEase] || ease.smooth;
    return v0 + (v1 - v0) * fn(u);
  };
}

/** Monotone cubic (Fritsch-Carlson) interpolation through [t,value] keys - no overshoot. */
export function monotone(keys) {
  const ks = keys.slice().sort((a, b) => a[0] - b[0]);
  const n = ks.length;
  const h = [], d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) { h[i] = ks[i + 1][0] - ks[i][0]; d[i] = (ks[i + 1][1] - ks[i][1]) / h[i]; }
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const tt = 3 / Math.sqrt(s); m[i] = tt * a * d[i]; m[i + 1] = tt * b * d[i]; }
  }
  return function (t) {
    if (t <= ks[0][0]) return ks[0][1];
    if (t >= ks[n - 1][0]) return ks[n - 1][1];
    let i = 0;
    while (i < n - 2 && t > ks[i + 1][0]) i++;
    const x = (t - ks[i][0]) / h[i];
    const x2 = x * x, x3 = x2 * x;
    return (2 * x3 - 3 * x2 + 1) * ks[i][1] + (x3 - 2 * x2 + x) * h[i] * m[i] + (-2 * x3 + 3 * x2) * ks[i + 1][1] + (x3 - x2) * h[i] * m[i + 1];
  };
}

/** Value of a smooth bump (0..1..0) centred at c with half-width w. */
export const bump = (t, c, w) => {
  const x = Math.abs(t - c) / w;
  return x >= 1 ? 0 : 1 - x * x * (3 - 2 * x);
};
/** Attack/decay envelope: 0 before t0, rises over `a` seconds, decays with time constant `d`. */
export const attackDecay = (t, t0, a, d) => {
  if (t < t0) return 0;
  const x = t - t0;
  return x < a ? x / a : Math.exp(-(x - a) / d);
};
