// ====================================================================================================================
// THE EYE - AMBIENT SOUND DESIGN (AmbientSfx): every continuous / environmental sound of the film.
//   wind (low whoosh, body, tree roar, wheat rustle, grass hiss, wire howl) .... beds on engine.buses.amb, driven by state.wind + eye
//   rain (hiss, patter, big drops, far curtain, ditch run-off) .................. beds, driven by state.storm.rain + a run-off reservoir
//   crickets / grasshoppers / night room tone / eye dust ......................... beds (pre-rendered chorus loops, gated by the storm)
//   bystander foley (cloth, flap, breath, boots) ................................. HRTF at the subject
//   church bell, windmill (whoosh + creaks), siren (70-118 s), dog, songbirds, flock panic ... HRTF-placed sources
//   drips, frogs, gust snap at the far wall, swallow fly-bys .................... discrete events on engine.buses.sfx
// Thunder, tornado roar, debris, strike = sfx_storm.js (other engineer).  Layer interface: init / start / stop / schedule / control.
// Deterministic: every random choice comes from seeded PRNGs; discrete events are a precomputed list (built at init from a
// sampled copy of the timeline) delivered exactly once per start(); beds are pure functions of the live state + film time.
// Debug: globalThis.__AMB_SOLO = 'wind,rain' (before init) renders only those groups (tools use it to calibrate levels).
// ====================================================================================================================
import * as D from './sfx_amb_dsp.js';
import { clamp, dbToGain, bellBuffer, makePanner, noiseBuffer, periodicWave, mulberry32 } from './util.js';

const DUR = 240, TAB_STEP = 0.25, TAU = Math.PI * 2;
const sstep = (a, b, x) => { const u = clamp((x - a) / (b - a), 0, 1); return u * u * (3 - 2 * u); };
const tick = () => new Promise((r) => setTimeout(r, 0));
const dB = dbToGain;

/** piecewise-linear dB curve through [[x, dB], ...] (flat outside) */
function curveDb(x, pts) {
  if (!(x > pts[0][0])) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (x <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; return a[1] + ((b[1] - a[1]) * (x - a[0])) / (b[0] - a[0]); }
  return pts[pts.length - 1][1];
}

// ---------------------------------------------------------------------------------------------------------------
// MIX TABLES.  Levels are dBFS RMS of each bed's output at the bus (before the master chain), as a function of its driver.
// ---------------------------------------------------------------------------------------------------------------
const WIND_DB = {            // driver: instantaneous wind speed v (m/s)
  low:   [[0, -95], [1, -70], [1.7, -61], [4, -49], [8, -38], [12, -31.5], [18, -26.5], [26, -23.5]],
  body:  [[0, -95], [1, -68], [1.7, -59], [4, -49], [8, -40], [12, -32.5], [18, -28], [26, -25.5]],
  roar:  [[0, -100], [3, -82], [6, -59], [9, -48], [13, -42.5], [18, -39], [26, -35]],
  rust:  [[0, -95], [0.6, -62], [1.7, -50.5], [4, -44.5], [8, -41], [14, -41.5], [20, -43], [28, -46]],
  rust2: [[0, -95], [0.6, -66], [1.7, -55.5], [4, -49.5], [8, -45], [14, -46], [20, -47], [28, -50]],
  hiss:  [[0, -95], [1, -72], [1.7, -62], [4, -53], [8, -48], [14, -46.5], [22, -46]],
  howl:  [[0, -100], [5, -92], [7.5, -62], [10, -50], [14, -41.5], [20, -37.5], [26, -37.5]],     // per voice (3 voices; tone >= 6 dB over the local noise)
  cloth: [[0, -100], [1, -62], [3, -53], [8, -47], [14, -45], [22, -45]],
  flap:  [[0, -100], [8, -88], [12, -60], [18, -50], [26, -47]],
};
const RAIN_DB = {            // driver: rain intensity 0..1
  hiss:   [[0, -100], [0.02, -71], [0.15, -49.5], [0.4, -39.5], [0.7, -33.5], [1, -30.5]],
  patter: [[0, -100], [0.02, -63], [0.15, -47.5], [0.4, -39.5], [0.7, -35.5], [1, -33.5]],
  big:    [[0, -100], [0.02, -71], [0.15, -53.5], [0.4, -44.5], [0.7, -40.5], [1, -38.5]],
  roof:   [[0, -100], [0.03, -80], [0.3, -63], [1, -55]],        // far roofs in the village (dBFS at the listener)
};

// the fleeing flock: one composite emitter flying along the storm's travel direction (SSW), passing the subject at ~30 m around t=64
// (matches the flights of world/birds.js: launch 40-70 s ~200-300 m NNE of the subject, over him at 61-80 s, gone by ~105 s): [t, x, y, z]
const FLOCK_PATH = [[44, 86, 6, -138], [64, 28, 25, 11], [82, -80, 50, 291], [100, -225, 90, 664]];

// ---------------------------------------------------------------------------------------------------------------
// the layer
// ---------------------------------------------------------------------------------------------------------------
export class AmbientSfx {
  constructor(engine) {
    this.e = engine; this.ctx = null; this.sr = 44100;
    this.buf = {}; this.beds = {}; this.tab = null; this._ev = []; this._evI = 0;
    this._ready = false; this._running = false; this._snap = true;
    this._srcs = []; this._oscs = []; this._live = new Set(); this._last = new Map(); this._warned = new Set();
    this._solo = null; this._t0 = 0; this._ps = null;
  }

  // ------------------------------------------------------------------------------------------------------------
  // init: tables, buffers, graph, events
  // ------------------------------------------------------------------------------------------------------------
  async init() {
    const e = this.e, ctx = (this.ctx = e.ctx); this.sr = ctx.sampleRate;
    try { const s = globalThis.__AMB_SOLO || new URLSearchParams(location.search).get('ambsolo'); if (s) this._solo = new Set(String(s).split(',').map((x) => x.trim())); } catch (err) { /* */ }   // QA: ?ambsolo=eye,wind
    const P = (f, l) => { try { if (e.progress) e.progress(f, l); } catch (err) { /* */ } };
    P(0.0, 'ambience');
    await this._loadWorld();
    await this._buildTables();
    await this._buildBuffers(P);
    this._buildGraph();
    this._buildEvents();
    this._ready = true;
    P(1, 'ambience ready');
  }

  _on(grp) { return !this._solo || this._solo.has(grp); }

  async _loadWorld() {
    // landmark positions (metres, world coordinates); layout.js is optional (constants from ARCHITECTURE.md as fallback)
    const W = { church: [-322, 4, -508], mill: [-462, 0, -388], village: [-330, -16, -470], barn: [-205, -14, -452] };
    try {
      const { VILLAGE, LANDMARK } = await import('../world/layout.js');
      W.church = [VILLAGE.church.x, LANDMARK.churchY + 24, VILLAGE.church.z];
      W.mill = [VILLAGE.windmill.x, LANDMARK.windmillY + 11, VILLAGE.windmill.z];
      W.village = [VILLAGE.center.x, LANDMARK.villageY + 12, VILLAGE.center.z];
      W.barn = [VILLAGE.barn.x, LANDMARK.villageY + 2, VILLAGE.barn.z];
    } catch (err) { /* keep the constants */ }
    this.world = W;
  }

  /** sample the timeline (private state) every 0.25 s: lookahead data for discrete events and slow reservoirs */
  async _buildTables() {
    this.tab = null;
    try {
      const { createState } = await import('../core/state.js');
      this._createState = createState;
      const tl = this.e.timeline;
      if (!tl || !tl.evaluate) return;
      const st = createState(), N = Math.ceil(DUR / TAB_STEP) + 2;
      const T = { wind: new Float32Array(N), rain: new Float32Array(N), far: new Float32Array(N), eye: new Float32Array(N), birds: new Float32Array(N),
        bell: new Float32Array(N), mill: new Float32Array(N), decay: new Float32Array(N), res: new Float32Array(N) };
      let res = 0;
      for (let i = 0; i < N; i++) {
        tl.evaluate(Math.min(DUR, i * TAB_STEP), st);
        const eye = st.storm.eye.amount;
        T.eye[i] = eye; T.wind[i] = st.wind.speed * (1 - 0.95 * eye); T.rain[i] = st.storm.rain.here; T.far[i] = st.storm.rain.far;
        T.birds[i] = st.birds; T.bell[i] = st.bell; T.mill[i] = st.windmillSpeed; T.decay[i] = st.storm.decay;
        const rr = st.storm.rain.here;
        res += (rr - res) * (TAB_STEP / (rr > res ? 18 : 42));       // run-off reservoir: fills while it rains, drains slowly
        T.res[i] = res;
      }
      this.tab = T;
    } catch (err) { this._warn('tables', err); }
  }
  _tv(name, t) {
    const a = this.tab && this.tab[name]; if (!a) return 0;
    const f = clamp(t, 0, DUR) / TAB_STEP, i = Math.floor(f), j = Math.min(a.length - 1, i + 1);
    return a[i] + (a[j] - a[i]) * (f - i);
  }

  async _buildBuffers(P) {
    const ctx = this.ctx, B = this.buf, sr = this.sr;
    const jobs = [];
    const job = (label, fn) => jobs.push([label, fn]);
    // ---- wind beds
    job('wind', () => {
      B.brown = noiseBuffer(ctx, 'brown', 12.7, 11);
      B.pinkA = noiseBuffer(ctx, 'pink', 11.3, 12);
      B.pinkB = noiseBuffer(ctx, 'pink', 9.7, 13);
      B.white = noiseBuffer(ctx, 'white', 7.7, 14);
      B.whiteH = noiseBuffer(ctx, 'white', 6.7, 15);
      for (const k of ['brown', 'pinkA', 'pinkB', 'white', 'whiteH']) B[k].rms = 0.2;
    });
    job('wheat', () => {
      B.rustA = D.rustleBuffer(ctx, { seconds: 8.3, seed: 31, hp: 1500, lp: 7500, layers: [{ density: 2600, minMs: 0.35, maxMs: 2.2, sigma: 0.5, gain: 0.55 }, { density: 170, minMs: 0.5, maxMs: 3.5, sigma: 0.9, gain: 1 }], am: { rate: 0.55, depth: 0.35 } });
      B.rustB = D.rustleBuffer(ctx, { seconds: 10.1, seed: 32, hp: 2200, lp: 8500, layers: [{ density: 90, minMs: 0.3, maxMs: 1.8, sigma: 0.9, gain: 1 }, { density: 1200, minMs: 0.3, maxMs: 1.2, sigma: 0.5, gain: 0.25 }], am: { rate: 0.8, depth: 0.45 }, crest: 5.0 });
    });
    // ---- rain
    job('rain', () => {
      B.rainHiss = D.rainBuffer(ctx, { kind: 'hiss', seconds: 10.3, seed: 41 });
      B.rainPatter = D.rainBuffer(ctx, { kind: 'patter', seconds: 12.7, seed: 42 });
      B.rainBig = D.rainBuffer(ctx, { kind: 'big', seconds: 13.9, seed: 43 });
      B.pinkFar = noiseBuffer(ctx, 'pink', 15.7, 44); B.pinkFar.rms = 0.2; B.rainRoof = D.rainBuffer(ctx, { kind: 'roof', seconds: 9.7, seed: 45 });
    });
    job('water', () => { B.burble = D.burbleBuffer(ctx, { seconds: 11.3, seed: 51 }); B.drips = []; for (const [k, n] of [['plink', 4], ['tick', 3], ['plop', 3]]) for (let i = 0; i < n; i++) B.drips.push({ kind: k, buf: D.dripBuffer(ctx, { kind: k, seed: 60 + i * 7 }) }); });
    // ---- insects, frogs
    job('crickets', () => {
      B.cricA = D.cricketBuffer(ctx, { seconds: 14.3, seed: 71, voices: [
        { fc: 4350, rate: 2.3, n: 4, pp: 0.026, pan: -0.85, gain: 0.9 }, { fc: 4620, rate: 2.0, n: 3, pp: 0.030, pan: -0.35, gain: 0.6 },
        { fc: 4800, rate: 2.7, n: 4, pp: 0.024, pan: 0.25, gain: 0.7 }, { fc: 4150, rate: 1.8, n: 5, pp: 0.028, pan: 0.7, gain: 0.85 },
        { fc: 5000, rate: 2.45, n: 3, pp: 0.027, pan: 0.95, gain: 0.45 }, { fc: 6300, kind: 'buzz', pp: 0.0118, pan: -0.55, gain: 0.35 }] });
      B.cricB = D.cricketBuffer(ctx, { seconds: 15.1, seed: 72, voices: [
        { fc: 4250, rate: 2.2, n: 4, pp: 0.027, pan: -0.6, gain: 0.8 }, { fc: 4700, rate: 2.6, n: 3, pp: 0.025, pan: -0.1, gain: 0.55 },
        { fc: 4950, rate: 1.9, n: 4, pp: 0.029, pan: 0.5, gain: 0.7 }, { fc: 4450, rate: 2.15, n: 5, pp: 0.026, pan: 0.9, gain: 0.8 },
        { fc: 3700, kind: 'trill', pp: 0.018, pan: -0.9, gain: 0.5 }, { fc: 6800, kind: 'buzz', pp: 0.0105, pan: 0.4, gain: 0.3 }] });
      B.cricC = D.cricketBuffer(ctx, { seconds: 16.9, seed: 73, voices: [
        { fc: 3350, rate: 1.7, n: 4, pp: 0.030, pan: -0.7, gain: 0.8 }, { fc: 3700, rate: 2.1, n: 3, pp: 0.027, pan: -0.2, gain: 0.6 },
        { fc: 4000, rate: 1.55, n: 4, pp: 0.031, pan: 0.45, gain: 0.7 }, { fc: 3550, kind: 'trill', pp: 0.020, pan: 0.85, gain: 0.5 },
        { fc: 4300, rate: 2.3, n: 3, pp: 0.028, pan: -0.95, gain: 0.45 }] });
    });
    job('frogs', () => {
      B.frogs = [];
      for (let i = 0; i < 3; i++) B.frogs.push({ kind: 'peep', buf: D.frogBuffer(ctx, { kind: 'peep', seed: 80 + i }) });
      for (let i = 0; i < 3; i++) B.frogs.push({ kind: 'croak', buf: D.frogBuffer(ctx, { kind: 'croak', seed: 90 + i }) });
      B.frogs.push({ kind: 'trill', buf: D.frogBuffer(ctx, { kind: 'trillfrog', seed: 99 }) });
    });
    // ---- birds
    job('birds', () => {
      B.birds = { chaff: [D.birdPhrase(ctx, 'chaff', 1), D.birdPhrase(ctx, 'chaff', 2)], flute: [D.birdPhrase(ctx, 'flute', 1), D.birdPhrase(ctx, 'flute', 2), D.birdPhrase(ctx, 'flute', 3)],
        bunting: [D.birdPhrase(ctx, 'bunting', 1)], warble: [D.birdPhrase(ctx, 'warble', 1)], swallow: [D.birdPhrase(ctx, 'swallow', 1), D.birdPhrase(ctx, 'swallow', 2)], dove: [D.birdPhrase(ctx, 'dove', 1)] };
      B.alarms = [D.alarmBuffer(ctx, { seed: 1, n: 5 }), D.alarmBuffer(ctx, { seed: 2, n: 4, f: 3900 }), D.alarmBuffer(ctx, { seed: 3, n: 6, f: 3200, gap: 0.075 }), D.alarmBuffer(ctx, { seed: 4, n: 3, f: 4300, gap: 0.1 })];
      B.flutters = [D.flutterBuffer(ctx, { seed: 4 }), D.flutterBuffer(ctx, { seed: 5, seconds: 2.6 }), D.flutterBuffer(ctx, { seed: 6, seconds: 3.8 })];
    });
    job('dog', () => { B.dogs = [D.dogBuffer(ctx, { seed: 1, f0a: 330, f0b: 230, dur: 0.2 }), D.dogBuffer(ctx, { seed: 2, f0a: 270, f0b: 175, dur: 0.25, big: true }), D.dogBuffer(ctx, { seed: 3, f0a: 450, f0b: 340, dur: 0.15 })]; });
    job('bell', () => { B.bells = []; for (let i = 0; i < 3; i++) { const b = bellBuffer(ctx, { freq: 185 * (1 + 0.0006 * i), seconds: 10, inharmonic: 0.92, brightness: 0.6, seed: 7 + i }); B.bells.push(b); } });
    job('foley', () => {
      B.cloth = D.rustleBuffer(ctx, { seconds: 9.1, seed: 111, hp: 500, lp: 3800, layers: [{ density: 130, minMs: 2, maxMs: 9, sigma: 0.8, gain: 1 }, { density: 700, minMs: 0.8, maxMs: 3, sigma: 0.5, gain: 0.35 }], am: { rate: 0.7, depth: 0.5 } });
      B.flap = D.flapBuffer(ctx, { seconds: 8.1, seed: 112 });
      B.dust = D.rustleBuffer(ctx, { seconds: 11.1, seed: 113, hp: 4500, lp: 11000, mono: false, layers: [{ density: 45, minMs: 0.2, maxMs: 1.0, sigma: 0.8, gain: 1 }], crest: 7 });
      B.scuffs = [D.scuffBuffer(ctx, { seed: 1, thud: 0.0 }), D.scuffBuffer(ctx, { seed: 2, grains: 14, span: 0.2, thud: 0.0 }), D.scuffBuffer(ctx, { seed: 3, grains: 8, span: 0.13, thud: 0.0 })];
      B.creaks = [D.creakBuffer(ctx, { seed: 1, seconds: 0.9 }), D.creakBuffer(ctx, { seed: 2, seconds: 1.3, rate0: 24, rate1: 52, f1: 560, f2: 1180 }), D.creakBuffer(ctx, { seed: 3, seconds: 0.6, rate0: 40, rate1: 85, f1: 760, f2: 1500 })];
      B.pinkSoft = noiseBuffer(ctx, 'pink', 17.3, 121); B.pinkSoft.rms = 0.2;
      B.pinkBreath = noiseBuffer(ctx, 'pink', 6.1, 122); B.pinkBreath.rms = 0.2;
    });
    for (let i = 0; i < jobs.length; i++) {
      P(0.02 + (0.9 * i) / jobs.length, 'ambience: ' + jobs[i][0]);
      jobs[i][1]();
      await tick();
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // graph (persistent nodes; sources are created in start())
  // ------------------------------------------------------------------------------------------------------------
  _gain(v = 0, dest) { const g = this.ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); return g; }
  _bq(type, f, q = 0.707) {
    const b = this.ctx.createBiquadFilter(); b.type = type; b.frequency.value = Math.min(f, this.sr * 0.45);
    b.Q.value = (type === 'lowpass' || type === 'highpass') ? 20 * Math.log10(q) : q;      // lp/hp: Q is in dB in Web Audio
    return b;
  }
  /** a looping bed: source -> filters -> gain -> dest.  chain = [[type, f, q], ...] */
  _bed(name, grp, buf, chain, dest) {
    let first = null, prev = null; const filters = [];
    for (const [type, f, q] of chain) { const b = this._bq(type, f, q); filters.push(b); if (prev) prev.connect(b); else first = b; prev = b; }
    const gain = this._gain(0, dest || this.ambMix);
    if (prev) prev.connect(gain); else first = gain;
    const bed = { name, grp, buf, first, filters, gain };
    this.beds[name] = bed; return bed;
  }
  /** HRTF-placed point source: in(lowpass) -> panner -> dest (+ reverb send). g0 = the panner's gain at the listener's usual spot */
  _placed(pos, { ref = 50, lp = 6000, send = 0.3, dest } = {}) {
    const ctx = this.ctx;
    const pan = makePanner(ctx, { x: pos[0], y: pos[1], z: pos[2], refDistance: ref, rolloffFactor: 1, maxDistance: 20000 });
    const inp = this._bq('lowpass', lp, 0.707);
    inp.connect(pan); pan.connect(dest || this.sfxMix);
    const d = Math.hypot(pos[0], pos[1], pos[2]);
    let snd = null;
    if (send > 0 && this.e.sends && this.e.sends.open) { snd = this._gain(send, this.e.sends.open); pan.connect(snd); }
    return { in: inp, pan, send: snd, g0: Math.min(1, ref / Math.max(d, 1e-3)), d, lp: inp };
  }

  _buildGraph() {
    const ctx = this.ctx, e = this.e, B = this.buf, W = this.world;
    this.ambMix = this._gain(1, e.buses.amb); this.sfxMix = this._gain(1, e.buses.sfx);
    // ---- wind
    this.beds.wLow = this._bed('wLow', 'wind', B.brown, [['lowpass', 200, 0.7]]);
    this.beds.wBody = this._bed('wBody', 'wind', B.pinkA, [['bandpass', 600, 0.6]]);
    this.beds.wRoar = this._bed('wRoar', 'wind', B.pinkB, [['bandpass', 1100, 0.5]]);
    this.beds.wRust = this._bed('wRust', 'wind', B.rustA, [['bandpass', 3200, 0.55]]);
    this.beds.wRust2 = this._bed('wRust2', 'wind', B.rustB, [['bandpass', 4300, 0.7]]);
    this.beds.wHiss = this._bed('wHiss', 'wind', B.white, [['bandpass', 6200, 0.5]]);
    this.howl = [];
    for (let i = 0; i < 3; i++) this.howl.push(this._bed('howl' + i, 'wind', B.whiteH, [['bandpass', 400 + 130 * i, 28 + 4 * i]]));
    // ---- rain
    this.beds.rHiss = this._bed('rHiss', 'rain', B.rainHiss, [['lowpass', 9500, 0.6]]);
    this.beds.rPatter = this._bed('rPatter', 'rain', B.rainPatter, []);
    this.beds.rBig = this._bed('rBig', 'rain', B.rainBig, []);
    this.beds.rFar = this._bed('rFar', 'rain', B.pinkFar, [['bandpass', 900, 0.45], ['lowpass', 2200, 0.6]]);
    this.roofPl = this._placed(W.village, { ref: 150, lp: 4500, send: 0.25, dest: this.ambMix });
    this.beds.rRoof = this._bed('rRoof', 'rain', B.rainRoof, [], this.roofPl.in);
    this.beds.ditch = this._bed('ditch', 'rain', B.burble, [['highpass', 160, 0.7], ['lowpass', 5500, 0.7]]);
    // ---- insects, eye, night
    this.beds.cA = this._bed('cA', 'crick', B.cricA, []);
    this.beds.cB = this._bed('cB', 'crick', B.cricB, []);
    this.beds.cC = this._bed('cC', 'crick', B.cricC, []);
    this.beds.dust = this._bed('dust', 'eye', B.dust, []);
    this.beds.air = this._bed('air', 'eye', B.pinkSoft, [['lowpass', 380, 0.6]]);
    this.beds.night = this._bed('night', 'eye', B.pinkSoft, [['bandpass', 520, 0.35], ['lowpass', 1500, 0.7]]);
    // ---- foley (HRTF at the subject)
    const SUBJ = [0, 1.15, 0];
    this.foley = this._placed(SUBJ, { ref: 1.6, lp: 14000, send: 0, dest: this.ambMix });
    this.feet = this._placed([0, 0.12, 0], { ref: 1.6, lp: 9000, send: 0.05, dest: this.sfxMix });
    this.head = this._placed([0, 1.6, 0], { ref: 1.4, lp: 9000, send: 0, dest: this.ambMix });
    this.beds.cloth = this._bed('cloth', 'foley', B.cloth, [['lowpass', 4200, 0.7]], this.foley.in);
    this.beds.flap = this._bed('flap', 'foley', B.flap, [], this.foley.in);
    this.beds.clothE = this._bed('clothE', 'foley', B.cloth, [['bandpass', 1800, 0.5]], this.foley.in);   // arm swish events (gain automation)
    this.beds.breath = this._bed('breath', 'foley', B.pinkBreath, [['bandpass', 760, 0.8], ['highshelf', 3000, 0.7]], this.head.in);
    this.beds.breath.filters[1].gain.value = -8;
    // ---- windmill
    this.mill = this._placed(W.mill, { ref: 140, lp: 3200, send: 0.3, dest: this.ambMix });
    this._wmLvl = this._gain(0, this.mill.in); this.wmAm = this._gain(0.55, this._wmLvl);
    this.beds.wmWhoosh = this._bed('wmWhoosh', 'mill', B.brown, [['lowpass', 240, 0.7]], this.wmAm); this.beds.wmWhoosh.fixed = 1;
    // ---- siren: 2 saw oscillators -> lowpass -> rotation AM -> level -> gate -> HRTF
    this.siren = this._placed(W.village, { ref: 110, lp: 9000, send: 0.4, dest: this.ambMix });
    this.sirenGate = this._gain(0, this.siren.in); this.sirenEnv = this._gain(0, this.sirenGate);
    this.sirenAm = this._gain(0.8, this.sirenEnv); this.sirenLP = this._bq('lowpass', 1500, 0.8); this.sirenLP.connect(this.sirenAm);
    this.sirenSum = this._gain(0.5, this.sirenLP); this.sirenWave = periodicWave(ctx, 'saw', 20);
    this.sirenAmDepth = this._gain(0.18, this.sirenAm.gain);
    // ---- church bell chain
    this.bell = this._placed(W.church, { ref: 90, lp: 4200, send: 0.45, dest: this.sfxMix });
    this.bellTrans = this._gain(1, this.bell.in); this.bellIn = this.bellTrans;
    // ---- dog
    this.dog = this._placed(W.barn, { ref: 80, lp: 2300, send: 0.5, dest: this.sfxMix });
    // ---- songbird positions (distant trees / hedges) and the fleeing flock
    this.birdPans = [[-85, 9, -95, 40], [75, 7, 60, 40], [-25, 13, -170, 60]].map(([x, y, z, ref]) => this._placed([x, y, z], { ref, lp: 6200, send: 0.4, dest: this.sfxMix }));
    this.flock = this._placed([FLOCK_PATH[0][1], FLOCK_PATH[0][2], FLOCK_PATH[0][3]], { ref: 25, lp: 7000, send: 0.3, dest: this.sfxMix });
    // ---- one-shot busses (drips, frogs)
    this.dripBus = this._gain(1, this.sfxMix); const ds = e.sends && e.sends.open ? this._gain(0.12, e.sends.open) : null; if (ds) this.dripBus.connect(ds);
    this.frogGain = this._gain(1, this.sfxMix); this.frogBus = this._bq('lowpass', 4200, 0.7); this.frogBus.connect(this.frogGain);
    if (e.sends && e.sends.open) { const fs = this._gain(0.45, e.sends.open); this.frogGain.connect(fs); }
    // ---- gust snap (transient chain driven by an automated gain)
    this.snapBp = this._bq('bandpass', 400, 1.0); this.snapGain = this._gain(0, this.ambMix); this.snapBp.connect(this.snapGain);
    this.snapRust = this._bq('bandpass', 3000, 0.6); this.snapRustG = this._gain(0, this.ambMix); this.snapRust.connect(this.snapRustG);
    this.snapLow = this._bq('lowpass', 150, 0.7); this.snapLowG = this._gain(0, this.ambMix); this.snapLow.connect(this.snapLowG);
  }

  // ------------------------------------------------------------------------------------------------------------
  // discrete events: one precomputed, time-sorted list (built once, delivered once per start())
  // ------------------------------------------------------------------------------------------------------------
  _buildEvents() {
    const ev = this._ev = [], B = this.buf, T = (n, t) => this._tv(n, t), add = (o) => { ev.push(o); };
    const R = (s) => mulberry32(s), rpick = (r, n) => Math.min(n - 1, (r() * n) | 0);
    // ---- songbirds: a few phrases with long gaps, they fall silent as the flock gathers (state.birds) and the wind builds
    { const r = R(1101); let t = 4.8 + r(), i = 0;
      const seq = [['chaff', 0], ['flute', 0], ['dove', 0], ['bunting', 0], ['warble', 0], ['flute', 1], ['chaff', 1], ['dove', 0]];
      const lvl = { chaff: -37, flute: -36, dove: -40, bunting: -37, warble: -42 };
      while (t < 56 && i < seq.length) {
        const b = T('birds', t), v = T('wind', t); if (b > 0.42 || v > 5.2) break;
        const [kind, vi] = seq[i++];
        add({ t, k: 'bird', grp: 'birds', kind, v: vi % B.birds[kind].length, p: rpick(r, 3), db: lvl[kind] - 4 * sstep(0.1, 0.42, b), rate: 1 + (r() - 0.5) * 0.03 });
        t += 5.5 + r() * 5.0 + 10 * b;
      }
      // the lone survivor of the passing (~226 s) and its answer
      add({ t: 226.2, k: 'bird', grp: 'birds', kind: 'flute', v: 2, p: 1, db: -35, rate: 1.0 });
      add({ t: 232.0, k: 'bird', grp: 'birds', kind: 'flute', v: 2, p: 1, db: -38, rate: 0.985 });
    }
    // ---- swallow fly-bys at the hero skims of world/birds.js (closest approach t, side, distance)
    [[7.1, -1, 11], [9.4, 1, 7.5], [11.7, -1, 5.2], [13.9, 1, 14]].forEach(([tc, side, d], i) => add({ t: tc - 0.42, k: 'swallow', grp: 'birds', v: i % 2, side, db: -41 + 14 * Math.min(1, 6 / (d + 1)) , rate: 0.97 + 0.05 * i }));
    // ---- flock panic at t~58: wing flutter of the take-offs + alarm calls following state.birds
    [[41.4, -30], [46.8, -27], [52.3, -25], [57.3, -22], [63.1, -22], [69.0, -26]].forEach(([t, db], i) => add({ t, k: 'flutter', grp: 'birds', v: i % 3, db }));
    { const r = R(1202); let t = 46.5;
      while (t < 96) {
        const b = T('birds', t); t += -Math.log(1 - r()) / (0.1 + 1.0 * b * b);
        if (t > 96 || b < 0.18) continue;
        add({ t, k: 'alarm', grp: 'birds', v: rpick(r, 4), db: -36 + 8 * b + 3 * r(), rate: 0.94 + 0.12 * r() });
      }
    }
    // ---- distant dog: calm evening (2 short barks series), nervous before the storm, answer after it
    const barks = (t0, n, gap, db, v0 = 0) => { const r = R(1300 + Math.round(t0)); let t = t0; for (let i = 0; i < n; i++) { add({ t, k: 'dog', grp: 'dog', v: (v0 + (i % 2 ? 1 : 0)) % 3, db: db - 2 * r() - 1.5 * i * 0.3, rate: 0.97 + 0.06 * r() }); t += gap * (0.8 + 0.5 * r()); } };
    barks(15.2, 3, 0.85, -38); barks(34.0, 2, 0.95, -41, 1); barks(71.2, 6, 0.55, -37, 2); barks(88.4, 3, 0.6, -36, 0); barks(216.0, 3, 0.9, -40, 1);
    // ---- church bell: vespers, frantic wind-blown ringing 100-125, one faint stroke in the eye, scattered strokes, tolling
    [[18.6, -45], [24.9, -46.5], [31.3, -47]].forEach(([t, db], i) => add({ t, k: 'bell', grp: 'bell', v: i % 3, db, rate: 1 }));
    { const r = R(2202); let t = 100.6;
      while (t < 125.0) {
        const b = T('bell', t), rate = 0.2 + 1.1 * Math.pow(b, 1.2);
        if (r() > 0.13) add({ t, k: 'bell', grp: 'bell', v: rpick(r, 3), db: -44 + 14 * Math.pow(b, 0.8) - 4 * r(), rate: 1 + (r() - 0.5) * 0.006 });
        t += (1 / rate) * (0.72 + 0.56 * r());
      }
      add({ t: 146.8, k: 'bell', grp: 'bell', v: 1, db: -44, rate: 1 }); add({ t: 163.6, k: 'bell', grp: 'bell', v: 2, db: -47, rate: 1 });
      t = 183.5; while (t < 202) { const b = T('bell', t); if (r() < 0.8) add({ t, k: 'bell', grp: 'bell', v: rpick(r, 3), db: -40 - 5 * r(), rate: 1 + (r() - 0.5) * 0.006 }); t += (4.5 + 5 * r()) / (0.4 + b); }
      [[226.3, -31], [230.0, -32.5], [233.7, -35]].forEach(([tt, db], i) => add({ t: tt, k: 'bell', grp: 'bell', v: i % 3, db, rate: 1 }));
    }
    // ---- windmill creaks (distant, stress follows the sail speed)
    { const r = R(3303); let t = 6;
      while (t < 207) { const m = T('mill', t); t += -Math.log(1 - r()) / (0.075 + 0.1 * m); if (t >= 207) break; add({ t, k: 'creak', grp: 'mill', v: rpick(r, 3), db: -39 + 5 * Math.min(1, m / 2) - 3 * r(), rate: 0.85 + 0.35 * r() }); }
    }
    // ---- boots on gravel + cloth swishes tied to the subject's actions (arm raise 139-151, lowering 171-182, turn 205-214)
    { const r = R(4404);
      const boots = [6.4, 12.9, 20.6, 27.8, 36.4, 43.7, 55.0, 62.2, 74.0, 93.4, 99.9, 106.7, 111.4, 116.2, 137.0, 142.4, 150.0, 158.4, 167.9, 187.9, 196.2, 204.7, 207.9, 210.6, 213.4, 221.9];
      boots.forEach((t) => { const v = T('wind', t); add({ t, k: 'boot', grp: 'foley', v: rpick(r, 3), db: -37 + 4 * r(), rate: 0.9 + 0.2 * r() }); });
      [[140.6, -43], [148.9, -46], [171.4, -45], [177.0, -47]].forEach(([t, db]) => add({ t, k: 'cloth', grp: 'foley', db }));
      // breathing: one cycle per 4.83 s (state.subject.breath = sin(1.3 t)); inhale from the trough; audible only when the wind is low
      for (let t = 3.625 + 4.833; t < 238; t += 4.833) {
        const v = T('wind', t), aud = 1 - sstep(1.5, 5.5, v); if (aud < 0.1) continue;
        add({ t, k: 'breath', grp: 'foley', db: -47 + 10 * Math.log10(aud) + 3 * T('eye', t) });
      }
    }
    // ---- drips off the wheat and puddles: reservoir x (not raining), from the first calm at 126 s until the end
    { const r = R(5505); let t = 126;
      while (t < 238) {
        const res = T('res', t), rn = T('rain', t), lam = 3.4 * res * (1 - sstep(0.02, 0.3, rn));
        if (lam < 0.04) { t += 0.5; continue; }
        t += -Math.log(1 - r()) / lam;
        if (t >= 238) break;
        const q = r(), kind = q < 0.4 ? 'plink' : q < 0.8 ? 'tick' : 'plop', list = B.drips.filter((d) => d.kind === kind);
        add({ t, k: 'drip', grp: 'drip', buf: list[rpick(r, list.length)].buf, pan: (r() * 2 - 1) * 0.9, db: -46 + 12 * Math.pow(r(), 2) + 4 * T('eye', t), rate: 0.85 + 0.35 * r() });
      }
    }
    // ---- the first frogs of the passing
    { const r = R(6606); let t = 199.4;
      const frog = (tt) => { const f = B.frogs[rpick(r, B.frogs.length)]; add({ t: tt, k: 'frog', grp: 'frog', buf: f.buf, pan: (r() * 2 - 1) * 0.85, db: -41 + 7 * r() + (f.kind === 'croak' ? 3 : 0), rate: 0.93 + 0.14 * r() }); };
      frog(t);
      while (t < 238) { const rn = T('rain', t); t += -Math.log(1 - r()) / (0.03 + 0.6 * sstep(204, 232, t)); if (t >= 238) break; if (rn > 0.08) continue; frog(t); if (r() < 0.3) frog(t + 0.4 + 0.5 * r()); }
    }
    // ---- scheduled one-offs
    add({ t: 173.4, k: 'snap', grp: 'wind' });
    add({ t: 118.0, k: 'sirenCut', grp: 'siren' });
    ev.sort((a, b) => a.t - b.t);
  }

  // ------------------------------------------------------------------------------------------------------------
  // transport
  // ------------------------------------------------------------------------------------------------------------
  start(tFilm) {
    if (!this._ready) return;
    try {
      const ctx = this.ctx, now = ctx.currentTime, when = Math.max(now, this.e.filmToCtx(tFilm));
      this._t0 = tFilm; this._running = true; this._snap = true; this._last.clear();
      for (const m of [this.ambMix, this.sfxMix]) { m.gain.cancelScheduledValues(0); m.gain.setValueAtTime(0, now); m.gain.linearRampToValueAtTime(1, when + 0.03); }
      const bn = this.beds;
      // looping sources (random but deterministic start offsets so a seek never restarts every texture at sample 0)
      let k = 0;
      for (const name of Object.keys(bn)) {
        const bed = bn[name]; if (!bed.buf) continue;
        const s = ctx.createBufferSource(); s.buffer = bed.buf; s.loop = true;
        const off = ((tFilm * 0.37 + 1.618 * (++k)) % 1) * bed.buf.duration;
        s.connect(bed.first); s.start(when, off); this._srcs.push(s);
        bed.gain.gain.cancelScheduledValues(0); bed.gain.gain.setValueAtTime(bed.fixed || 0, now);
      }
      // oscillators: siren (2 saws + rotation LFO) and the windmill blade-pass LFO
      const mk = (type, f, dest, wave) => { const o = ctx.createOscillator(); if (wave) o.setPeriodicWave(wave); else o.type = type; o.frequency.value = f; o.connect(dest); o.start(when); this._oscs.push(o); return o; };
      this.sirenO1 = mk('sawtooth', 400, this.sirenSum, this.sirenWave); this.sirenO2 = mk('sawtooth', 403, this.sirenSum, this.sirenWave);
      this.sirenLfo = mk('sine', 2.7, this.sirenAmDepth);
      this.wmLfo = mk('sine', 0.3, this._wmLfoDepth || (this._wmLfoDepth = this._gain(0.45, this.wmAm.gain)));
      // gates / one-shot envelopes
      this.sirenGate.gain.cancelScheduledValues(0); this.sirenGate.gain.setValueAtTime(tFilm >= 70 && tFilm < 118 ? 1 : 0, now);
      for (const p of [this.snapGain.gain, this.snapRustG.gain, this.snapLowG.gain]) { p.cancelScheduledValues(0); p.setValueAtTime(0, now); }
      this.bellTrans.gain.cancelScheduledValues(0); this.bellTrans.gain.setValueAtTime(1, now);
      // snap sources (white loop shared with the wind) and event pointer
      this._snapSrc = ctx.createBufferSource(); this._snapSrc.buffer = this.buf.white; this._snapSrc.loop = true;
      this._snapSrc.connect(this.snapBp); this._snapSrc.connect(this.snapRust); this._snapSrc.start(when, 0.5); this._srcs.push(this._snapSrc);
      this._snapLowSrc = ctx.createBufferSource(); this._snapLowSrc.buffer = this.buf.brown; this._snapLowSrc.loop = true; this._snapLowSrc.connect(this.snapLow); this._snapLowSrc.start(when, 1.5); this._srcs.push(this._snapLowSrc);
      let lo = 0, hi = this._ev.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this._ev[m].t < tFilm) lo = m + 1; else hi = m; } this._evI = lo;
      // first control tick from a private copy of the timeline (the real state arrives ~40 ms later)
      if (this._createState && this.e.timeline && this.e.timeline.evaluate) {
        if (!this._ps) this._ps = this._createState();
        this.e.timeline.evaluate(tFilm, this._ps); this.control(this._ps, tFilm);
      }
    } catch (err) { this._warn('start', err); }
  }

  stop() {
    if (!this._ready) return;
    try {
      const ctx = this.ctx, now = ctx.currentTime;
      this._running = false;
      for (const m of [this.ambMix, this.sfxMix]) { m.gain.cancelScheduledValues(0); m.gain.setValueAtTime(0, now); }
      for (const s of this._srcs) { try { s.stop(now + 0.002); } catch (e) { /* */ } try { s.disconnect(); } catch (e) { /* */ } }
      for (const o of this._oscs) { try { o.stop(now + 0.002); } catch (e) { /* */ } try { o.disconnect(); } catch (e) { /* */ } }
      this._srcs.length = 0; this._oscs.length = 0;
      for (const v of this._live) { try { v.src.stop(); } catch (e) { /* */ } for (const n of v.nodes) { try { n.disconnect(); } catch (e) { /* */ } } }
      this._live.clear();
    } catch (err) { this._warn('stop', err); }
  }

  // ------------------------------------------------------------------------------------------------------------
  // schedule: deliver the events of [a, b) exactly once
  // ------------------------------------------------------------------------------------------------------------
  schedule(a, b) {
    if (!this._ready || !this._running) return;
    const ev = this._ev, ctx = this.ctx, now = ctx.currentTime;
    while (this._evI < ev.length && ev[this._evI].t < b) {
      const e = ev[this._evI++];
      if (e.t < a - 1e-6 || !this._on(e.grp)) continue;
      let when = this.e.filmToCtx(e.t);
      if (when < now - 0.25) continue;
      when = Math.max(when, now + 0.005);
      try { this._play(e, when); } catch (err) { this._warn('play ' + e.k, err); }
    }
  }

  /** transient voice: buffer -> gain -> [extra] -> dest.  Registered for clean-up on stop() / ended */
  _voice(buf, when, { gain = 1, rate = 1, dest, nodes = [] }) {
    const ctx = this.ctx, s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain; s.connect(g);
    let out = g; for (const n of nodes) { out.connect(n); out = n; }
    out.connect(dest);
    const rec = { src: s, nodes: [g, ...nodes] }; this._live.add(rec);
    s.onended = () => { try { s.disconnect(); for (const n of rec.nodes) n.disconnect(); } catch (e) { /* */ } this._live.delete(rec); };
    s.start(when);
    return rec;
  }
  _gFor(buf, db, pl) { return dB(db) / ((buf.peak || 0.9) * (pl ? pl.g0 : 1)); }      // gain that makes the buffer's peak = db at the listener

  _play(e, when) {
    const B = this.buf, ctx = this.ctx;
    switch (e.k) {
      case 'bird': { const buf = B.birds[e.kind][e.v], pl = this.birdPans[e.p]; this._voice(buf, when, { gain: this._gFor(buf, e.db, pl), rate: e.rate, dest: pl.in }); break; }
      case 'swallow': {
        const buf = B.birds.swallow[e.v], s = ctx.createBufferSource(); s.buffer = buf; s.playbackRate.value = e.rate;
        const g = ctx.createGain(), sp = ctx.createStereoPanner(); g.gain.value = this._gFor(buf, e.db);
        sp.pan.setValueAtTime(-e.side * 0.8, when); sp.pan.linearRampToValueAtTime(e.side * 0.8, when + buf.duration / e.rate);
        s.connect(g); g.connect(sp); sp.connect(this.sfxMix);
        const rec = { src: s, nodes: [g, sp] }; this._live.add(rec); s.onended = () => { try { s.disconnect(); g.disconnect(); sp.disconnect(); } catch (x) { /* */ } this._live.delete(rec); };
        s.start(when); break;
      }
      case 'flutter': { const buf = B.flutters[e.v]; this._voice(buf, when, { gain: this._gFor(buf, e.db), dest: this.flock.in }); break; }
      case 'alarm': { const buf = B.alarms[e.v]; this._voice(buf, when, { gain: this._gFor(buf, e.db), rate: e.rate, dest: this.flock.in }); break; }
      case 'dog': { const buf = B.dogs[e.v]; this._voice(buf, when, { gain: this._gFor(buf, e.db, this.dog), rate: e.rate, dest: this.dog.in }); break; }
      case 'bell': {
        const buf = B.bells[e.v];
        this._voice(buf, when, { gain: this._gFor(buf, e.db, this.bell), rate: e.rate, dest: this.bellIn });
        break;
      }
      case 'creak': { const buf = B.creaks[e.v]; this._voice(buf, when, { gain: this._gFor(buf, e.db, this.mill), rate: e.rate, dest: this.mill.in }); break; }
      case 'boot': { const buf = B.scuffs[e.v]; this._voice(buf, when, { gain: this._gFor(buf, e.db, this.feet), rate: e.rate, dest: this.feet.in }); break; }
      case 'drip': { const buf = e.buf, sp = ctx.createStereoPanner(); sp.pan.value = e.pan; sp.connect(this.dripBus); const rec = this._voice(buf, when, { gain: this._gFor(buf, e.db), rate: e.rate, dest: sp }); rec.nodes.push(sp); break; }
      case 'frog': { const buf = e.buf, sp = ctx.createStereoPanner(); sp.pan.value = e.pan; sp.connect(this.frogBus); const rec = this._voice(buf, when, { gain: this._gFor(buf, e.db), rate: e.rate, dest: sp }); rec.nodes.push(sp); break; }
      case 'breath': {      // inhale 0.35..1.8 s after the trough, exhale 2.5..4.5 s
        const p = this.beds.breath.gain.gain, a = dB(e.db) / (0.2 * 0.30);
        p.setValueAtTime(0, when + 0.3); p.linearRampToValueAtTime(a * 0.55, when + 1.0); p.linearRampToValueAtTime(0, when + 1.8);
        p.setValueAtTime(0, when + 2.45); p.linearRampToValueAtTime(a, when + 2.8); p.setTargetAtTime(0, when + 2.85, 0.42); p.setValueAtTime(0, when + 4.6);
        break;
      }
      case 'cloth': {       // sleeve swish while the arm rises / falls
        const p = this.beds.clothE.gain.gain, a = dB(e.db) / (0.2 * 0.55);
        p.setValueAtTime(0, when); p.linearRampToValueAtTime(a, when + 0.28); p.setTargetAtTime(0, when + 0.3, 0.3); p.setValueAtTime(0, when + 1.6);
        break;
      }
      case 'sirenCut': { const g = this.sirenGate.gain; g.cancelScheduledValues(when); g.setTargetAtTime(0, when, 0.045); g.setValueAtTime(0, when + 0.5); break; }
      case 'snap': {        // the far wall: wind reverses with a crack of a gust (t ~ 173.4)
        const f = this.snapBp.frequency, g = this.snapGain.gain, g2 = this.snapRustG.gain, g3 = this.snapLowG.gain, a = dB(-31) / (0.2 * 0.32), a2 = dB(-37) / (0.2 * 0.5), a3 = dB(-30) / (0.2 * 0.9);
        f.cancelScheduledValues(when); f.setValueAtTime(260, when); f.exponentialRampToValueAtTime(2300, when + 1.3); f.setTargetAtTime(700, when + 1.3, 1.2);
        g.setValueAtTime(0, when - 0.02); g.linearRampToValueAtTime(a, when + 0.3); g.setTargetAtTime(0, when + 0.35, 0.9); g.setValueAtTime(0, when + 7);
        g2.setValueAtTime(0, when + 0.1); g2.linearRampToValueAtTime(a2, when + 0.5); g2.setTargetAtTime(0, when + 0.6, 1.3); g2.setValueAtTime(0, when + 9);
        g3.setValueAtTime(0, when - 0.02); g3.linearRampToValueAtTime(a3, when + 0.25); g3.setTargetAtTime(0, when + 0.3, 0.7); g3.setValueAtTime(0, when + 6);
        break;
      }
      default: break;
    }
  }

  // ------------------------------------------------------------------------------------------------------------
  // control: beds as pure functions of the live state + film time (~25 Hz)
  // ------------------------------------------------------------------------------------------------------------
  /** smooth deterministic gust multiplier (about 0.3 .. 1.9) at the listener */
  _gust(t, gust, turb) {
    const raw = 0.5 * D.vnoise(t / 8.5 + 3.1, 3) + 0.3 * D.vnoise(t / 2.9 + 17.7, 5) + 0.2 * D.vnoise(t / 0.85 + 31.3, 9);
    let f = 1 + (raw - 0.5) * (0.6 + 1.6 * gust);
    f *= 1 + (D.vnoise(t * 2.3 + 5.5, 11) - 0.5) * turb * 0.7;
    return clamp(f, 0.3, 1.9);
  }
  _set(p, v, tc = 0.07) {
    if (!(v === v) || !isFinite(v)) return;
    const now = this.ctx.currentTime;
    if (this._snap) { this.e.smoothParam(p, v, tc, true); this._last.set(p, v); return; }
    const l = this._last.get(p);
    if (l !== undefined && Math.abs(v - l) <= 1e-4 * Math.abs(l) + 1e-9) return;
    this.e.smoothParam(p, v, tc); this._last.set(p, v);          // instant steps (k-rate friendly), see AudioEngine.smoothParam
  }
  /** level of a bed: dB (RMS target at the bed output) -> gain.  `ref` = RMS of the signal entering the gain (buffer RMS x filter loss) */
  _lev(bed, db, loss = 0) { return db <= -90 ? 0 : dB(db + loss) / (bed.buf.rms || 0.2); }

  control(S, t) {
    if (!this._ready || !this._running) return;
    try { this._control(S, t); } catch (err) { this._warn('control', err); }
    this._snap = false;
  }

  _control(S, t) {
    const set = (p, v, tc) => this._set(p, v, tc), on = (g) => this._on(g), bn = this.beds;
    const eye = clamp(S.storm.eye.amount, 0, 1), rain = clamp(S.storm.rain.here, 0, 1), far = clamp(S.storm.rain.far, 0, 1);
    const decay = clamp(S.storm.decay, 0, 1), lodge = S.ground ? clamp(S.ground.lodge, 0, 1) : 0, wRaw = Math.max(0, S.wind.speed);
    const swell = 0.5 * sstep(171, 176, t) * (1 - sstep(184, 200, t));              // the far wall's outflow gust (wind reverses at ~173-182)
    const v = wRaw * (1 + swell) * (1 - 0.95 * eye) * this._gust(t, S.wind.gust, S.wind.turb);      // instantaneous wind at the listener (m/s); dead calm in the eye
    const camY = S.cam && S.cam.pos ? Math.max(0, S.cam.pos.y) : 0, grd = 1 / (1 + Math.pow(camY / 30, 1.2)), grdDb = 20 * Math.log10(grd);   // ground-level sounds thin out as the camera rises
    const res = this._tv('res', t), endDb = -12 * sstep(214, 238, t);          // the film dies away into the night
    // ---------------- wind
    const W = on('wind');
    const wl = (n, key, loss = 0, mult = 1) => set(bn[n].gain.gain, W ? this._lev(bn[n], curveDb(v, WIND_DB[key]) + endDb, loss) * mult : 0);
    wl('wLow', 'low', 1.0); wl('wBody', 'body', 9.5); wl('wRoar', 'roar', 9.5);
    const lodgeF = 1 - 0.3 * lodge, hard = 1 - 0.3 * sstep(14, 26, v);
    wl('wRust', 'rust', 2.5, lodgeF * hard * (0.4 + 0.6 * grd)); wl('wRust2', 'rust2', 2.5, lodgeF * hard * (0.4 + 0.6 * grd)); wl('wHiss', 'hiss', 10.0, lodgeF);
    set(bn.wLow.filters[0].frequency, 70 + 300 * Math.pow(clamp(v / 18, 0, 1.5), 0.6), 0.1);
    set(bn.wBody.filters[0].frequency, 240 + 700 * Math.pow(clamp(v / 18, 0, 1.5), 0.7), 0.1);
    set(bn.wRoar.filters[0].frequency, 500 + 1100 * Math.pow(clamp(v / 18, 0, 1.5), 0.7), 0.1);
    set(bn.wRust.filters[0].frequency, 2600 + 1100 * clamp(v / 20, 0, 1.2), 0.15);
    // aeolian howl through wires / fence: f = 0.2 v / d (d ~ 5-8 mm) -> pitch follows the gust; three wires
    const howlDb = curveDb(v, WIND_DB.howl), ratios = [1, 1.52, 0.73], q = [28, 32, 36];
    for (let i = 0; i < 3; i++) {
      const f = clamp(36 * v * ratios[i], 140, 1500), bed = this.howl[i], loss = 10 * Math.log10(1.5708 * (f / q[i]) / (this.sr / 2));
      set(bed.filters[0].frequency, f, 0.09);
      set(bed.gain.gain, W && howlDb > -90 ? dB(howlDb - loss - 4 * i) / 0.2 : 0, 0.15);
    }
    // ---------------- rain
    const R = on('rain');
    set(bn.rHiss.gain.gain, R ? this._lev(bn.rHiss, curveDb(rain, RAIN_DB.hiss)) : 0);
    set(bn.rPatter.gain.gain, R ? this._lev(bn.rPatter, curveDb(rain, RAIN_DB.patter)) : 0);
    set(bn.rBig.gain.gain, R ? this._lev(bn.rBig, curveDb(rain, RAIN_DB.big)) : 0);
    const farDb = -65 + 15 * Math.pow(far, 1.4) - 10 * rain - 3 * eye + endDb;                                  // distant rain curtain, grows while the storm approaches
    set(bn.rRoof.gain.gain, R ? this._lev(bn.rRoof, curveDb(rain, RAIN_DB.roof)) / this.roofPl.g0 : 0);
    set(bn.rFar.gain.gain, R ? this._lev(bn.rFar, farDb, 10) * (1 - eye * 0.6) : 0, 0.3);
    set(bn.ditch.gain.gain, R ? this._lev(bn.ditch, -75 + 22 * Math.pow(res, 0.8) + endDb, 3) * (1 - 0.6 * rain) : 0, 0.5);
    // ---------------- crickets: thin out as the wind builds, silent in the eye / rain, back when the storm has passed
    const C = on('crick');
    const gate = (1 - sstep(3.0, 7.5, wRaw * (1 - 0.95 * eye))) * (1 - sstep(0.0, 0.12, rain)) * (1 - sstep(0.0, 0.25, eye)) * (decay > 0.001 ? sstep(0.45, 0.85, decay) : 1) * (t > 100 && decay <= 0.001 ? 0 : 1);
    const gA = sstep(0.0, 0.55, gate), gB = sstep(0.25, 0.9, gate), gC = sstep(0.35, 1.0, gate) * sstep(0.55, 0.95, decay);
    set(bn.cA.gain.gain, C ? this._lev(bn.cA, -51.5 + endDb + grdDb + 20 * Math.log10(gA + 1e-4)) : 0, 0.4);
    set(bn.cB.gain.gain, C ? this._lev(bn.cB, -52.5 + endDb + grdDb + 20 * Math.log10(gB + 1e-4)) : 0, 0.4);
    set(bn.cC.gain.gain, C ? this._lev(bn.cC, -52.5 + endDb + grdDb + 20 * Math.log10(gC + 1e-4)) : 0, 0.5);
    // ---------------- the eye: dust settling, hush of open air; night room tone in the last seconds
    const E = on('eye'), eyeAge = Math.exp(-Math.max(0, t - 136) / 26);
    set(bn.dust.gain.gain, E ? this._lev(bn.dust, -105 + grdDb + 40 * sstep(0.3, 0.8, eye) + 8 * eye * eye * eyeAge) : 0, 0.4);
    set(bn.air.gain.gain, E ? this._lev(bn.air, -67 + 8 * eye * eye - 50 * (1 - sstep(0, 0.4, eye)), 4) : 0, 0.5);
    set(bn.night.gain.gain, E ? this._lev(bn.night, -60 + 4 * sstep(200, 232, t), 6) * sstep(196, 224, t) : 0, 0.8);
    // ---------------- bystander foley
    const F = on('foley');
    set(bn.cloth.gain.gain, F ? this._lev(bn.cloth, curveDb(v, WIND_DB.cloth) + 0.5 * endDb, 1.5) : 0);
    set(bn.flap.gain.gain, F ? this._lev(bn.flap, curveDb(v, WIND_DB.flap), 1.0) : 0);
    set(this.dripBus.gain, F ? grd : 0, 0.3); set(this.frogGain.gain, F ? grd : 0, 0.3);
    if (this.flock.pan.positionX && t > 40 && t < 112) {                       // the flock moves along its path (HRTF follows)
      let i = 0; while (i < FLOCK_PATH.length - 2 && t > FLOCK_PATH[i + 1][0]) i++;
      const a = FLOCK_PATH[i], b = FLOCK_PATH[i + 1], u = clamp((t - a[0]) / (b[0] - a[0]), 0, 1.15), pn = this.flock.pan;
      set(pn.positionX, a[1] + (b[1] - a[1]) * u, 0.15); set(pn.positionY, a[2] + (b[2] - a[2]) * u, 0.15); set(pn.positionZ, a[3] + (b[3] - a[3]) * u, 0.15);
    }
    // sound carried by the wind: the far bell / siren swell and fade with the gusts
    const carry = clamp(v / 18, 0, 1.2), flick = D.vnoise(t / 1.15 + 40, 21);
    set(this.bellTrans.gain, 1 - 0.65 * carry * (1 - flick), 0.12);
    // ---------------- windmill: blade-pass whoosh (4 sails) follows state.windmillSpeed; faint even in the eye (it stands in the village)
    const M = on('mill'), mill = Math.max(0, S.windmillSpeed);
    set(this._wmLvl.gain, M ? dB(-54 + 11 * clamp((mill - 0.3) / 2.2, 0, 1) + 3 * clamp(wRaw / 20, 0, 1) + endDb) * (1 - 0.9 * eye) / (0.2 * 0.7 * 0.5 * 0.55 * this.mill.g0) * 0.35 : 0, 0.3);
    if (this.wmLfo) set(this.wmLfo.frequency, 4 * mill / TAU, 0.25);
    // ---------------- siren (t 70-118): spin-up, wavering wail; cut at 118 by the scheduled gate
    const Z = on('siren');
    if (this.sirenO1) {
      const f = this._sirenPitch(t), lvl = -45 + 11 * clamp((t - 72) / 46, 0, 1) - 3 * (1 - sstep(70, 76, t));
      set(this.sirenO1.frequency, f, 0.04); set(this.sirenO2.frequency, f * 1.0042, 0.04); set(this.sirenLP.frequency, 800 + 1.5 * f, 0.05);
      set(this.sirenEnv.gain, Z && t >= 69.5 && t < 119 ? dB(lvl) / (0.36 * this.siren.g0) * sstep(69.8, 76.5, t) * (1 - 0.4 * carry * (1 - D.vnoise(t / 1.7 + 80, 23))) : 0, 0.05);
    }
  }
  _sirenPitch(t) {
    if (t < 76.5) { const u = clamp((t - 70) / 6.5, 0, 1); return 140 + 285 * (1 - (1 - u) * (1 - u)); }
    return 425 + 190 * (0.5 - 0.5 * Math.cos((TAU * (t - 76.5)) / 12.5));
  }

  _warn(what, e) {
    if (this._warned.has(what)) return; this._warned.add(what);
    console.warn('[sfx_amb] ' + what + ':', (e && (e.stack || e.message)) || e);
  }
}
