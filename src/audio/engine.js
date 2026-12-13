// ====================================================================================================================
// THE EYE - AUDIO ENGINE (core).  100% synthesized Web Audio, film-time driven, seekable, renderable offline.
//
//   const audio = new AudioEngine({ timeline, enabled });   // enabled=false (?noaudio=1): silent, film clock only
//   await audio.init();          // builds the graph, loads + inits the layers (sfx.js, music.js).  AudioContext may stay suspended
//   await audio.start(t0);       // on the user's Begin click: resume the context, restart all layers at film time t0
//   audio.filmTime();            // film time derived from the audio clock (smoothed, output-latency compensated)
//   audio.update(state, dt);     // per frame: listener <- camera, control() of the layers at ~26 Hz, meters, watchdog
//   audio.pause(); audio.resume(); audio.seek(t); audio.setMuted(b); audio.running
//   await audio.renderOffline(seconds, sampleRate, opts) -> AudioBuffer (stereo) with an extra `.channels` = [Float32Array x2]
//
// URL switches: ?noaudio=1 (silent)  ?audiotest=1 (self-test layer + control panel, see TestLayer)  ?audiolayers=real|test|both|none|music|sfx
//   (which layers renderOffline() uses by default; realtime audiotest uses 'test'; music / sfx = one real layer, stems for QA)  ?avsync=<ms> (video latency compensation)
// AUDIO-THREAD RULE (measured, see notes/audio-qa.md): write control-rate parameters with engine.smoothParam(param, target, tau[, snap]) (instant steps,
//   nothing once settled), NOT param.setTargetAtTime / ramps from control(): a permanently automated AudioParam keeps every panner / biquad / convolver behind
//   it on the per-sample path and the whole film then needs > 1 CPU core in real time (underruns, film in slow motion).
//
// ---------------------------------------- what a LAYER (sfx / music) gets -------------------------------------------
//   class Layer { constructor(engine) }  engine.ctx (BaseAudioContext) .sr  .buses {music,sfx,amb}  .sends {hall,room,open,cathedral}
//     .listener .timeline .util .filmToCtx(tf) .rng(seed) .filmTime() .setDuck(amount,attack,release[,whenCtx]) .setSpace({reverb,damp})
//     .progress(frac,label)   plus: .returns (reverb return GainNodes, same keys), .master (GainNode in front of the dynamics: trim),
//     .reverb (= .sends), .getMeters() (real time only), .stats.   All of these are safe to destructure (bound / arrow functions).
//   Layer methods: async init() | start(tFilm) | stop() | schedule(tFrom,tTo) | control(state,tFilm)
//   - init(): create persistent nodes + pre-render buffers (yield with `await new Promise(r => setTimeout(r))` between heavy steps so
//     the loading screen stays alive); call engine.progress(frac,label).  Runs ONCE, before the Begin click (the context may still
//     be suspended: creating nodes / buffers is fine, do not rely on ctx.currentTime advancing).
//   - start(tFilm): called at the film start and after EVERY seek / restart, after stop().  Nothing from before tFilm may sound.
//     engine.filmToCtx(tFilm) is ~0.1 s in the future when it is called.
//   - stop(): fade out (<= ~50 ms) and stop/disconnect everything scheduled.  The engine also dips the master for ~30 ms around the
//     teardown and replaces the reverb convolvers, so reverb tails of the old position never leak into the new one.
//   - schedule(tFrom,tTo): windows are contiguous half-open film-time intervals (about every 100 ms, reaching 1.2 s past the audio
//     clock); each film instant is delivered exactly once per start().  Use engine.filmToCtx(tf) and never schedule in the past:
//     when = Math.max(ctx.currentTime + 0.005, engine.filmToCtx(tf)); skip events that are more than ~0.25 s late.  Window length
//     varies (first window after start ~1.1 s, offline 0.1 s): events must not depend on it.  setDuck(..., whenCtx) accepts a future
//     context time; setSpace() is immediate, so call it from control().
//   - control(state,tFilm): ~20-30 Hz in real time (40 ms steps offline): drive AudioParams with setTargetAtTime / short ramps.
//   An exception inside any layer method is caught and logged once per layer.method; the film goes on.
//   Reverbs (synthesized IRs, ENERGY-NORMALISED: a send gain s gives a wet signal of about s x the source RMS for broadband material,
//   so s = 0.3 is roughly -10 dB wet): hall 5.4 s (RT60 4.6 s, dark) | room 0.6 s | open 2.9 s (slap-backs at 0.27/0.51/0.93 s over a
//   diffuse tail, ~40% of the energy) | cathedral 8.6 s (RT60 7.6 s).  Return gains are 1.0 (engine.returns.X.gain); engine.setSpace scales/darkens them.
//
// ---------------------------------------- master chain (identical real time / offline) -------------------------------
//   buses.music -> duck -+                      sends.hall/room/open/cathedral (gain 1) -> ConvolverNode (synthesized IR, normalize=false)
//   buses.amb   -> duck -+-> master (trim) ->      -> damp lowpass -> return gain (-> duck for hall+cathedral) -+
//   buses.sfx           -+        ^                                                                             |
//                                 +-------------------------------------------------------------------------------+
//   master -> highpass 18 Hz -> glue compressor (gentle) -> limiter -> soft clipper (+-0.875 = -1.16 dBFS) -> film fade ->
//   mute -> transport (pause/seek dips) -> destination.   Peak guarantee: <= -1.2 dBFS.  Low-level gain of the whole chain = 0 dB.
//   Level reference (measured, see CHAIN): the chain is exactly 0 dB below about -14 dBFS (a bus sine of peak A comes out at A);
//   a 0 dBFS sine leaves at -3.0 dBFS, +20 dB of overdrive at -2.2 dBFS; transient bursts are hard-bounded at -1.16 dBFS.
//   White noise at -10 dBFS RMS leaves at -10.5 dBFS RMS (peaks -5.3).
// ====================================================================================================================
import * as util from './util.js';
import { mulberry32, clamp, dbToGain, makeImpulse } from './util.js';

const LOOKAHEAD = 1.2;        // seconds of film time scheduled ahead of the audio clock
const SCHED_MS = 100;         // scheduler interval (real time)
const CONTROL_MS = 38;        // control() interval (real time) ~ 26 Hz
const START_LEAD = 0.1;       // seconds between start()/seek() and the first audible sample (time to build + schedule)

/** master chain constants (re-measured with out/audio_test: Chrome's DynamicsCompressor adds automatic makeup gain, trimDb removes it) */
export const CHAIN = {
  highpassHz: 18,
  glue: { threshold: -12, knee: 14, ratio: 1.8, attack: 0.03, release: 0.35, trimDb: -1.19 },
  limiter: { threshold: -4, knee: 3, ratio: 20, attack: 0.002, release: 0.1, trimDb: -1.77 },
  clip: { ceiling: 0.875, linearUntil: 0.78 },
  latency: 0.012,             // lookahead of the two compressors (6 ms each): audio emerges this late
};

/** reverb spaces: parameters of util.makeImpulse + default return level */
export const SPACES = {
  hall:      { seconds: 5.4, decay: 4.6, predelay: 0.024, lowpassStart: 6500, lowpassEnd: 800, seed: 101, attack: 0.03, early: 0.8, ret: 1.0 },
  room:      { seconds: 0.62, decay: 0.45, predelay: 0.004, lowpassStart: 11000, lowpassEnd: 3200, seed: 202, attack: 0.004, early: 1.2, ret: 1.0 },
  open:      { seconds: 2.9, decay: 2.2, predelay: 0.012, lowpassStart: 5200, lowpassEnd: 650, seed: 303, attack: 0.05, early: 0.12, tail: 1.0, ret: 1.0,
               echoes: [{ t: 0.27, gain: 1.5, width: 0.045, lp: 2600 }, { t: 0.51, gain: 0.85, width: 0.07, lp: 1800 }, { t: 0.93, gain: 0.4, width: 0.12, lp: 1200 }] },
  cathedral: { seconds: 8.6, decay: 7.6, predelay: 0.038, lowpassStart: 5200, lowpassEnd: 600, seed: 404, attack: 0.07, early: 0.6, ret: 1.0 },
};

const LAYER_DEFS = [
  { key: 'sfx', url: './sfx.js', cls: 'SfxLayer' },
  { key: 'music', url: './music.js', cls: 'MusicLayer' },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const qsGet = (k) => { try { return new URLSearchParams(location.search).get(k); } catch (e) { return null; } };
const qsFlag = (k) => { const v = qsGet(k); return v !== null && v !== '0'; };

// ====================================================================================================================
export class AudioEngine {
  constructor({ timeline, enabled = true, onProgress = null } = {}) {
    this.timeline = timeline;
    this.enabled = !!enabled;
    this.onProgress = onProgress;         // external hook (overlay): (frac, label) => void
    this.util = util;
    this.duration = (timeline && timeline.duration) || 240;
    // ---- graph (filled by _attachContext / _buildGraph)
    this.ctx = null; this.sr = 0; this.buses = null; this.sends = null; this.returns = null; this.listener = null; this.master = null;
    this.layers = {};
    this.meters = { out: null, pre: null, music: null, sfx: null, amb: null, glueGR: 0, limiterGR: 0 };
    this.stats = { scheduled: 0, controls: 0, errors: 0, restarts: 0 };
    this.videoLatency = (parseFloat(qsGet('avsync')) || 20) / 1000;   // picture is shown ~1.5 frames after it is computed
    this.muted = false;
    // ---- film <-> context mapping
    this._t0 = 0; this._ctxT0 = 0; this._schedTo = 0;
    this._state = 'idle';       // 'idle' | 'playing' | 'paused'
    this._live = false;         // audio clock is the film master (context running + mapping valid)
    this._pending = false;      // seek/start in flight: filmTime() returns _frozen
    this._frozen = 0; this._pausedAt = 0;
    this._est = { valid: false, f: 0, p: 0 }; this._floor = 0;
    this._wallFilm0 = 0; this._wallPerf0 = 0;
    this._gen = 0; this._played = false; this._snap = true; this._lastCtl = 0; this._lastMeter = 0;
    this._wd = { ctxT: -1, perf: 0 };
    this._reverbAmt = 1; this._damp = 0;
    this._duckEnd = 0; this._duckTgt = 1;
    this._lis = { init: false, px: 0, py: 0, pz: 0, fx: 0, fy: 0, fz: -1, ux: 0, uy: 1, uz: 0 };
    this._warned = new Set(); this._sm = new WeakMap();
    this._offline = false; this._blocked = false;
    // ---- layer-facing functions are arrow functions / bound: safe to destructure
    this.filmToCtx = (tf) => this._ctxT0 + (tf - this._t0);
    this.rng = (seed) => mulberry32(seed);
    this.progress = (frac, label) => { try { if (this.onProgress) this.onProgress(this._progBase + clamp(frac, 0, 1) * this._progSpan, label); } catch (e) { /* ignore */ } };
    this._progBase = 0; this._progSpan = 1;
    this.filmTime = this.filmTime.bind(this);
    this.setDuck = this.setDuck.bind(this);
    this.setSpace = this.setSpace.bind(this);
    this.smoothParam = this.smoothParam.bind(this);
  }

  // ------------------------------------------------------------------------------------------------------------
  // lifecycle
  // ------------------------------------------------------------------------------------------------------------
  init() {
    if (!this._initP) this._initP = this._init().catch((e) => { this._warn('init', e); this._failed = true; });
    return this._initP;
  }

  async _init() {
    this._testMode = qsFlag('audiotest');
    if (!this.enabled) return;
    const AC = (typeof window !== 'undefined') && (window.AudioContext || window.webkitAudioContext);
    if (!AC) { console.warn('[audio] Web Audio not available: silent film'); this.enabled = false; return; }
    let ctx;
    try { ctx = new AC({ latencyHint: 'playback' }); } catch (e) { ctx = new AC(); }
    this._attachContext(ctx, false);
    this._buildGraph();
    const mode = this._testMode ? (qsGet('audiolayers') || 'test') : (qsGet('audiolayers') || 'real');
    this._fixedListener = mode === 'test';
    await this._loadLayers(mode);
    this._installPageHooks();
    if (this._testMode) await this._installTestUI();
    this._refillSpares();                                  // spare reverb convolvers for cheap seeks (built in idle time, before / after Begin)
    this._ready = true;
  }

  /** Begin / replay.  Call from the user's click.  Resolves when audio is audible-ready (or when it is known to be blocked). */
  async start(t0 = 0) {
    await this.init();
    t0 = clamp(+t0 || 0, 0, this.duration + 1);
    if (!this.enabled || !this.ctx || this._failed) { this._startWall(t0); return; }
    let ok = false;
    try { ok = await this._ensureRunning(); } catch (e) { ok = false; }
    if (!ok) {                                          // autoplay policy: film runs silently until the next user gesture
      this._blocked = true;
      console.info('[audio] AudioContext is suspended (autoplay policy?): the film runs silent until the next click / key press');
      this._startWall(t0);
      return;
    }
    this._blocked = false;
    this._state = 'playing';
    await this._begin(t0);
  }

  pause() { try { this._pause(); } catch (e) { this._warn('pause', e); } }
  _pause() {
    if (this._state !== 'playing') return;
    const f = this.filmTime();
    this._pausedAt = f; this._state = 'paused'; this._pending = false;
    this._clearTimers();
    if (this._live && this.ctx && this.ctx.state === 'running') {
      const now = this.ctx.currentTime, g = this._xport.gain;
      g.cancelScheduledValues(now); g.setTargetAtTime(0, now, 0.006);
      clearTimeout(this._susTimer);
      this._susTimer = setTimeout(() => { if (this._state === 'paused' && this.ctx && this.ctx.state === 'running') { this._ourSuspend = true; this.ctx.suspend().catch(() => {}); } }, 40);
    }
  }

  resume() { try { this._resume(); } catch (e) { this._warn('resume', e); } }
  _resume() {
    if (this._state !== 'paused') return;
    clearTimeout(this._susTimer);
    this._state = 'playing';
    const f = this._pausedAt;
    if (!this._live || !this.ctx || this.ctx.state === 'closed') { this._wallFilm0 = f; this._wallPerf0 = performance.now(); return; }
    const gen = ++this._gen;
    this._frozen = f; this._pending = true;
    const go = () => {
      if (gen !== this._gen || this._state !== 'playing') return;
      const ctx = this.ctx, now = ctx.currentTime;
      if (ctx.state !== 'running') { this._enterWall('resume failed'); return; }
      const hold = this._holdOnResume ? 0.09 : 0.0; this._holdOnResume = false;
      const g = this._xport.gain;
      g.cancelScheduledValues(now);
      if (hold > 0) { g.setValueAtTime(0, now + hold); g.linearRampToValueAtTime(1, now + hold + 0.03); } else g.setTargetAtTime(1, now, 0.012);
      this._est.valid = false; this._floor = f; this._pending = false; this._snap = true;
      this._wd.ctxT = -1; this._wd.perf = performance.now(); this._ourSuspend = false;
      this._setTimers();
    };
    if (this.ctx.state === 'running') go();
    else Promise.race([this.ctx.resume().catch(() => {}), sleep(900)]).then(go);
  }

  /** film seek: restarts every layer consistently at film time t */
  seek(t) { try { this._seek(t); } catch (e) { this._warn('seek', e); } }
  _seek(t) {
    t = clamp(+t || 0, 0, this.duration);
    if (this._state === 'idle') { this._pausedAt = t; return; }
    this.stats.restarts++;
    if (this._state === 'paused') this._pausedAt = t;
    if (!this._live || !this.ctx) { this._wallFilm0 = t; this._wallPerf0 = performance.now(); this._pausedAt = t; return; }
    this._frozen = t; this._pending = true;
    this._begin(t).catch((e) => this._warn('seek', e));
  }

  /** film time (s) = what is being HEARD now (output-latency compensated) + video latency.  Smooth, monotonic between seeks. */
  filmTime() {
    let v;
    try {
      if (this._state === 'idle') v = this._wallFilm0 || this._pausedAt || 0;
      else if (this._state === 'paused') v = this._pausedAt;
      else if (!this._live || !this.ctx) v = this._wallFilm0 + (performance.now() - this._wallPerf0) / 1000;
      else if (this._pending) v = this._frozen;
      else v = this._audioFilm();
    } catch (e) { this._warn('filmTime', e); v = NaN; }
    if (!Number.isFinite(v)) v = this._lastFilm || 0;               // the picture clock must never see NaN
    return (this._lastFilm = v);
  }

  /** true while the AUDIO clock is the film master (clock.js then follows filmTime()); false when paused / silent / blocked */
  get running() { return this._state === 'playing' && this._live; }

  setMuted(b) {
    this.muted = !!b;
    try { if (this.ctx && this._muteGain && !this._offline) this._muteGain.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.02); } catch (e) { this._warn('setMuted', e); }
  }

  /** per frame (any rate).  state = film state at the picture time. */
  update(state, dt = 0) { try { this._update(state); } catch (e) { this._warn('update', e); } }
  _update(state) {
    if (!state) return;
    const perf = performance.now();
    if (this._state !== 'playing' || !this._live) {
      this._wallFilm0 = state.t; this._wallPerf0 = perf;           // wall mode: adopt the clock's time (so a later recovery restarts in sync)
      if (this._state === 'playing' && this._blocked && this.ctx && this.ctx.state === 'running') this._recover();
      else if (this._state === 'playing' && !this._live && this.ctx && this._wallProbe(perf)) this._recover();
    }
    if (!this._ready || !this.ctx) return;
    if (this._state === 'playing' && this._live && !this._pending) this._watchdog(perf);
    const active = this._state === 'playing' && this._live && !this._pending;
    if (active && perf - this._lastCtl >= CONTROL_MS - 8) {
      const dtc = this._lastCtl ? Math.min(0.25, (perf - this._lastCtl) / 1000) : 0.04;
      this._lastCtl = perf;
      this._control(state, state.t, dtc);
    } else if (this._state === 'paused' && this._ctlDirty) { this._ctlDirty = false; this._control(state, state.t, 0.04); }
    if (perf - this._lastMeter >= 100) { this._lastMeter = perf; this._pollMeters(); }
  }

  // ------------------------------------------------------------------------------------------------------------
  // layer-facing helpers
  // ------------------------------------------------------------------------------------------------------------
  /**
   * Momentary sidechain duck of the music + amb buses (and 60% of it on the hall/cathedral reverb returns).
   * amount 0..1 (gain = 1-amount, e.g. 0.5 = -6 dB), attack/release seconds, optional context time `when` (default: now).
   */
  setDuck(amount = 0.5, attack = 0.03, release = 1.0, when) {
    const ctx = this.ctx;
    if (!ctx || !this._ducks) return;
    const amt = clamp(+amount || 0, 0, 0.95);
    const t = Math.max(when === undefined ? 0 : +when, ctx.currentTime + 0.002);
    let tgt = 1 - amt;
    if (t < this._duckEnd && this._duckTgt < tgt) tgt = this._duckTgt;                 // never get shallower while a deeper duck is still active
    const att = Math.max(0.004, +attack || 0.03), rel = Math.max(0.02, +release || 1);
    const tau1 = att / 4, tau2 = rel / 4, tRel = t + att;
    const tgtR = 1 - (1 - tgt) * 0.6;
    for (const p of this._ducks.bus) { p.cancelScheduledValues(t); p.setTargetAtTime(tgt, t, tau1); p.setTargetAtTime(1, tRel, tau2); }
    for (const p of this._ducks.ret) { p.cancelScheduledValues(t); p.setTargetAtTime(tgtR, t, tau1); p.setTargetAtTime(1, tRel, tau2); }
    this._duckEnd = tRel + rel; this._duckTgt = tgt;
  }

  /** optional space macro: reverb = return level multiplier (1 = nominal, 0..3), damp 0..1 = darker reverb returns (20 kHz -> 1.5 kHz) */
  setSpace(o = {}) {
    if (o.reverb !== undefined) this._reverbAmt = clamp(+o.reverb, 0, 3);
    if (o.damp !== undefined) this._damp = clamp(+o.damp, 0, 1);
    if (!this.ctx || !this._rv) return;
    const now = this.ctx.currentTime, hz = Math.min(20000, this.sr * 0.45) * Math.pow(1500 / 20000, this._damp);
    for (const k of Object.keys(this._rv)) {
      const rv = this._rv[k];
      rv.ret.gain.setTargetAtTime(SPACES[k].ret * this._reverbAmt, now, 0.25);
      rv.damp.frequency.setTargetAtTime(hz, now, 0.25);
    }
  }

  /**
   * Control-rate parameter smoothing that keeps the graph on the CHEAP path: a one-pole smoother runs in JS and each tick writes an instant
   * setValueAtTime step (nothing is written once the value has settled).  An AudioParam under a running setTargetAtTime / ramp is sample-accurate
   * (a-rate): every BiquadFilter behind it recomputes its coefficients per sample, every PannerNode does its trig per sample, and a GainNode with an
   * automated gain never flags its output silent, so HRTF panners and convolvers behind a muted gain keep crunching zeros.  Measured: this was
   * ~35 % of the whole audio-thread load.  Layers: use  engine.smoothParam(param, target, tau[, snap])  instead of param.setTargetAtTime(target, now, tau).
   */
  smoothParam(p, v, tau = 0.07, snap = false) {
    if (!(v === v) || !isFinite(v) || !this.ctx) return;
    const now = this.ctx.currentTime;
    let st = this._sm.get(p);
    if (!st) { st = { v: NaN, t: now }; this._sm.set(p, st); }
    if (snap || !(st.v === st.v)) { if (snap) p.cancelScheduledValues(now); p.setValueAtTime(v, now); st.v = v; st.t = now; return; }
    if (st.v === v) return;
    const dt = now - st.t;
    if (!(dt > 0)) return;
    st.t = now;
    let nv = st.v + (v - st.v) * (1 - Math.exp(-dt / Math.max(1e-3, tau)));
    if (Math.abs(nv - v) <= 1e-4 * Math.abs(v) + 1e-9) nv = v;
    st.v = nv; p.setValueAtTime(nv, now);
  }

  /** metering snapshot (dBFS): {out:{peak:[L,R],rms:[L,R]}, pre:{..}, music/sfx/amb:{peak,rms}, glueGR, limiterGR}.  Real-time only. */
  getMeters() { return this.meters; }

  // ------------------------------------------------------------------------------------------------------------
  // graph
  // ------------------------------------------------------------------------------------------------------------
  _attachContext(ctx, offline) {
    this.ctx = ctx; this.sr = ctx.sampleRate; this._offline = offline; this.listener = ctx.listener;
    this._hasListenerParams = !!(this.listener && this.listener.positionX);
  }

  _buildGraph() {
    const ctx = this.ctx, g = (v = 1) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    const buses = this.buses = { music: g(), sfx: g(), amb: g() };
    const premix = this.master = g(1);
    const duckM = g(), duckA = g();
    buses.music.connect(duckM); duckM.connect(premix);
    buses.amb.connect(duckA); duckA.connect(premix);
    buses.sfx.connect(premix);
    this._ducks = { bus: [duckM.gain, duckA.gain], ret: [] };
    // ---- reverbs
    this.sends = {}; this.returns = {}; this._rv = {}; this.reverb = this.sends;     // (engine.reverb = alias of engine.sends)
    const hz0 = Math.min(20000, this.sr * 0.45);
    for (const name of Object.keys(SPACES)) {
      const sp = SPACES[name];
      const send = g(1), ret = g(sp.ret), damp = ctx.createBiquadFilter();
      damp.type = 'lowpass'; damp.frequency.value = hz0; damp.Q.value = 0.5;
      const rv = { send, damp, ret, conv: null, ir: makeImpulse(ctx, sp) };
      this._makeConv(rv);
      damp.connect(ret);
      if (name === 'hall' || name === 'cathedral') { const dk = g(1); ret.connect(dk); dk.connect(premix); this._ducks.ret.push(dk.gain); } else ret.connect(premix);
      this.sends[name] = send; this.returns[name] = ret; this._rv[name] = rv;
    }
    // ---- master dynamics
    const C = CHAIN;
    const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = C.highpassHz; hp.Q.value = 0.6;
    const glue = ctx.createDynamicsCompressor();
    for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) glue[k].value = C.glue[k];
    const glueTrim = g(dbToGain(C.glue.trimDb));
    const lim = ctx.createDynamicsCompressor();
    for (const k of ['threshold', 'knee', 'ratio', 'attack', 'release']) lim[k].value = C.limiter[k];
    const limTrim = g(dbToGain(C.limiter.trimDb));
    const clip = ctx.createWaveShaper(); clip.curve = softClipCurve(C.clip.ceiling, C.clip.linearUntil); clip.oversample = 'none';   // no oversampling: bit-transparent below the knee, hard bound above
    const fade = g(1), mute = g(this.muted ? 0 : 1), xport = g(0);
    premix.connect(hp); hp.connect(glue); glue.connect(glueTrim); glueTrim.connect(lim); lim.connect(limTrim); limTrim.connect(clip);
    clip.connect(fade); fade.connect(mute); mute.connect(xport); xport.connect(ctx.destination);
    this._glue = glue; this._lim = lim; this._fadeGain = fade; this._muteGain = mute; this._xport = xport;
    if (this._offline) { xport.gain.value = 1; fade.gain.value = 1; }
    // ---- metering taps (real time only)
    if (!this._offline) {
      this._tapPre = this._stereoTap(premix); this._tapOut = this._stereoTap(xport);
      this._tapMusic = this._monoTap(buses.music); this._tapSfx = this._monoTap(buses.sfx); this._tapAmb = this._monoTap(buses.amb);
    }
  }

  /** a convolver with its IR set: the expensive part (partition FFTs of the impulse response, ~100 ms main thread for all four spaces) */
  _newConv(rv) {
    const c = this.ctx.createConvolver();
    c.normalize = false; c.buffer = rv.ir;
    return c;
  }
  _makeConv(rv) {
    const c = rv.spare || this._newConv(rv); rv.spare = null;
    rv.send.connect(c); c.connect(rv.damp); rv.conv = c;
  }

  /** fresh convolvers = reverb tails of the previous position vanish (called while the transport is dipped).  A pre-built, never-fed spare
   *  is swapped in (a seek then costs ~0 ms instead of ~100 ms of frozen frames); the spares are rebuilt one by one in idle time. */
  _flushReverbs() {
    for (const k of Object.keys(this._rv)) {
      const rv = this._rv[k], old = rv.conv;
      this._makeConv(rv);
      try { rv.send.disconnect(old); } catch (e) { /* */ }
      try { old.disconnect(); } catch (e) { /* */ }
    }
    this._refillSpares();
  }
  _refillSpares() {
    if (this._offline || this._spareTimer || !this._rv) return;
    const todo = Object.keys(this._rv).filter((k) => !this._rv[k].spare);
    if (!todo.length) return;
    this._spareTimer = setTimeout(() => {
      this._spareTimer = null;
      if (!this.ctx || this.ctx.state === 'closed') return;
      try { const rv = this._rv[todo[0]]; if (rv && !rv.spare) rv.spare = this._newConv(rv); } catch (e) { this._warn('spare reverb', e); return; }
      this._refillSpares();
    }, 140);
  }

  _stereoTap(node) {
    const ctx = this.ctx, sp = ctx.createChannelSplitter(2), a = [ctx.createAnalyser(), ctx.createAnalyser()];
    node.connect(sp);
    a.forEach((x, i) => { x.fftSize = 4096; x.smoothingTimeConstant = 0; sp.connect(x, i); });
    return { a, buf: new Float32Array(4096) };
  }
  _monoTap(node) { const a = this.ctx.createAnalyser(); a.fftSize = 4096; a.smoothingTimeConstant = 0; node.connect(a); return { a: [a], buf: new Float32Array(4096) }; }
  _readTap(tap, hold) {
    const peak = [], rms = [];
    for (let c = 0; c < tap.a.length; c++) {
      tap.a[c].getFloatTimeDomainData(tap.buf);
      let pk = 0, ss = 0; const b = tap.buf;
      for (let i = 0; i < b.length; i++) { const v = b[i]; ss += v * v; const av = v < 0 ? -v : v; if (av > pk) pk = av; }
      peak.push(20 * Math.log10(pk + 1e-9)); rms.push(10 * Math.log10(ss / b.length + 1e-18));
    }
    return { peak, rms };
  }
  _pollMeters() {
    if (!this._tapOut) return;
    const m = this.meters;
    m.out = this._readTap(this._tapOut); m.pre = this._readTap(this._tapPre);
    m.music = this._readTap(this._tapMusic); m.sfx = this._readTap(this._tapSfx); m.amb = this._readTap(this._tapAmb);
    const r = (n) => (typeof n.reduction === 'number' ? n.reduction : (n.reduction && n.reduction.value) || 0);
    m.glueGR = r(this._glue); m.limiterGR = r(this._lim);
  }

  // ------------------------------------------------------------------------------------------------------------
  // layers
  // ------------------------------------------------------------------------------------------------------------
  async _loadLayers(mode = 'real') {
    this.layers = {};
    const defs = [];
    if (mode === 'test' || mode === 'both') defs.push({ key: 'test', Cls: TestLayer });
    if (mode === 'real' || mode === 'both') defs.push(...LAYER_DEFS);
    else if (mode === 'music' || mode === 'sfx') defs.push(...LAYER_DEFS.filter((d) => d.key === mode));      // stems: ?audiolayers=music|sfx (+ ?sfxsub=amb|storm)
    for (let i = 0; i < defs.length; i++) {
      const d = defs[i];
      this._progBase = i / defs.length; this._progSpan = 1 / defs.length;
      try {
        let Cls = d.Cls || (AudioEngine.layerOverrides && AudioEngine.layerOverrides[d.key]);   // test hook: {sfx: Class, music: Class}
        if (!Cls) {
          const m = await import(d.url);
          Cls = m[d.cls];
          if (typeof Cls !== 'function') throw new Error(`${d.url} does not export ${d.cls}`);
        }
        const L = new Cls(this);
        if (typeof L.init === 'function') await L.init();
        this.layers[d.key] = L;
      } catch (e) {
        const missing = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|404/i.test(String(e && e.message));
        if (missing) console.info(`[audio] layer ${d.key} not present yet (${d.url})`);
        else this._warn('load ' + d.key, e);
      }
      await sleep(0);
    }
    this._progBase = 0; this._progSpan = 1;
    this.progress(1, 'audio ready');
  }

  _each(method, fn) { for (const k of Object.keys(this.layers)) { const L = this.layers[k]; try { fn(L, k); } catch (e) { this._warn(k + '.' + method, e); } } }
  _startLayers(t0) { this._each('start', (L) => { if (L.start) L.start(t0); }); }
  _stopLayers() { this._each('stop', (L) => { if (L.stop) L.stop(); }); }

  _scheduleTo(horizon) {
    horizon = Math.min(horizon, this.duration + 6);                 // nothing to schedule long after the film ended
    if (horizon <= this._schedTo + 1e-4) return;
    const a = this._schedTo, b = horizon;
    this._schedTo = b;                                              // advance first: an exception must not re-deliver the window
    this.stats.scheduled++;
    this._each('schedule', (L) => { if (L.schedule) L.schedule(a, b); });
  }

  /** control tick: listener <- camera, film fade, layer.control (shared by real time and offline) */
  _control(state, tFilm, dt) {
    this.stats.controls++;
    const snap = this._snap; this._snap = false;
    try { this._updateListener(state, dt, snap); this._updateFade(state, snap); } catch (e) { this._warn('engine control', e); }
    this._each('control', (L) => { if (L.control) L.control(state, tFilm); });
  }

  _updateFade(state, snap) {
    const f = state.post ? clamp(state.post.fade, 0, 1) : 0;
    const g = Math.pow(1 - f, 1.6), p = this._fadeGain.gain, now = this.ctx.currentTime;
    this.smoothParam(p, g, 0.04, snap);
  }

  /** camera pose -> AudioListener (smoothed; hard cuts and seeks snap) */
  _updateListener(state, dt, snap) {
    const c = this._fixedListener ? FIXED_CAM : state.cam; if (!c || !c.pos || !c.target) return;
    const now = this.ctx.currentTime, P = this._lis;
    let fx = c.target.x - c.pos.x, fy = c.target.y - c.pos.y, fz = c.target.z - c.pos.z;
    const fl = Math.hypot(fx, fy, fz) || 1; fx /= fl; fy /= fl; fz /= fl;
    let ux = c.up ? c.up.x : 0, uy = c.up ? c.up.y : 1, uz = c.up ? c.up.z : 0;
    const roll = c.roll || 0;
    if (roll) {                                                    // rotate up around forward by roll (Rodrigues, up is ~perpendicular to forward)
      const cr = Math.cos(roll), sr = Math.sin(roll), cx = fy * uz - fz * uy, cy = fz * ux - fx * uz, cz = fx * uy - fy * ux;
      ux = ux * cr + cx * sr; uy = uy * cr + cy * sr; uz = uz * cr + cz * sr;
    }
    if (!P.init) { snap = true; P.init = true; }
    else if (!snap) {
      const dist = Math.hypot(c.pos.x - P.px, c.pos.y - P.py, c.pos.z - P.pz), dot = fx * P.fx + fy * P.fy + fz * P.fz;
      if (dist > 3 || dot < 0.85) snap = true;                      // shot cut
    }
    const ap = snap ? 1 : 1 - Math.exp(-dt / 0.05), ao = snap ? 1 : 1 - Math.exp(-dt / 0.14);
    P.px += (c.pos.x - P.px) * ap; P.py += (c.pos.y - P.py) * ap; P.pz += (c.pos.z - P.pz) * ap;
    P.fx += (fx - P.fx) * ao; P.fy += (fy - P.fy) * ao; P.fz += (fz - P.fz) * ao;
    P.ux += (ux - P.ux) * ao; P.uy += (uy - P.uy) * ao; P.uz += (uz - P.uz) * ao;
    const L = this.listener;
    if (this._hasListenerParams) {
      // instant steps, NOT setTarget / ramps: an AudioParam with a running automation curve keeps EVERY PannerNode on its per-sample (sample-accurate)
      // path (trig per frame per panner) -- the single biggest audio-thread cost (measured: whole-film load 1.4 -> see notes/audio-qa.md).  The
      // JS-side smoothing above already filters the pose; at the control rate the steps are far below HRTF resolution.
      const set = (p, v) => { p.setValueAtTime(v, now); };
      set(L.positionX, P.px); set(L.positionY, P.py); set(L.positionZ, P.pz);
      set(L.forwardX, P.fx); set(L.forwardY, P.fy); set(L.forwardZ, P.fz);
      set(L.upX, P.ux); set(L.upY, P.uy); set(L.upZ, P.uz);
    } else if (L.setPosition) { L.setPosition(P.px, P.py, P.pz); L.setOrientation(P.fx, P.fy, P.fz, P.ux, P.uy, P.uz); }
  }

  // ------------------------------------------------------------------------------------------------------------
  // transport internals
  // ------------------------------------------------------------------------------------------------------------
  /** (re)start everything at film time t0 (start, seek, recovery).  A short transport dip hides the teardown. */
  async _begin(t0) {
    const gen = ++this._gen;
    const ctx = this.ctx;
    this._live = true; this._pending = true; this._frozen = t0; this._est.valid = false; this._floor = t0;
    const paused = this._state === 'paused';
    if (!paused && this._played && ctx.state === 'running') {
      const now = ctx.currentTime, g = this._xport.gain;
      g.cancelScheduledValues(now); g.setTargetAtTime(0, now, 0.005);
      await sleep(30);
      if (gen !== this._gen) return;
    }
    const pausedNow = this._state === 'paused';
    this._stopLayers();
    if (this._played) this._flushReverbs();
    this._played = true;
    const now = ctx.currentTime;
    this._t0 = t0; this._ctxT0 = now + START_LEAD; this._schedTo = t0; this._lastCtl = 0; this._snap = true;
    this._duckEnd = 0; this._duckTgt = 1; this._wd.ctxT = -1; this._wd.perf = performance.now();
    this._startLayers(t0);
    this._scheduleTo(t0 + LOOKAHEAD - START_LEAD);
    const g = this._xport.gain;
    g.cancelScheduledValues(now); g.setValueAtTime(0, now);
    this._est.valid = false; this._floor = t0;
    if (!pausedNow) {
      g.setValueAtTime(0, this._ctxT0 - 0.015); g.linearRampToValueAtTime(1, this._ctxT0 + 0.035);
      this._pending = false;
      this._setTimers();
    } else { this._holdOnResume = true; this._ctlDirty = true; this._pausedAt = t0; this._pending = false; }
  }

  _startWall(t0) {
    this._state = 'playing'; this._live = false; this._pending = false;
    this._wallFilm0 = t0; this._wallPerf0 = performance.now(); this._pausedAt = t0;
  }
  _enterWall(why) {
    if (!this._live) return;
    const f = this.filmTime();
    console.info('[audio] audio clock lost (' + why + '): film continues on the wall clock');
    this._clearTimers(); this._live = false; this._pending = false;
    this._wallFilm0 = f; this._wallPerf0 = performance.now(); this._wd.ctxT = -1; this._wd.probe = 0; this._wd.pt = undefined;
  }
  _recover() {
    if (this._state !== 'playing' || !this.ctx || this.ctx.state !== 'running' || this._recovering) return;
    this._recovering = true;
    const f = this._wallFilm0 + (performance.now() - this._wallPerf0) / 1000;
    this._blocked = false;
    this._begin(clamp(f, 0, this.duration)).catch((e) => this._warn('recover', e)).finally(() => { this._recovering = false; });
  }
  _wallProbe(perf) {          // wall mode, no gesture needed: has the context clock started moving again?
    if (!this.ctx || this.ctx.state !== 'running') return false;
    if (!this._wd.probe || perf - this._wd.probe > 500) {
      const t = this.ctx.currentTime, ok = this._wd.pt !== undefined && t > this._wd.pt + 0.2;
      this._wd.probe = perf; this._wd.pt = t;
      return ok;
    }
    return false;
  }
  _watchdog(perf) {
    const ctx = this.ctx, t = ctx.currentTime, w = this._wd;
    if (ctx.state !== 'running') { if (perf - (w.perf || perf) > 300) this._enterWall('state ' + ctx.state); w.perf = w.perf || perf; return; }
    if (t !== w.ctxT) { w.ctxT = t; w.perf = perf; } else if (perf - w.perf > 700) this._enterWall('context clock stalled');
  }

  async _ensureRunning() {
    const ctx = this.ctx;
    if (ctx.state === 'running') return true;
    await Promise.race([ctx.resume().catch(() => {}), sleep(700)]);
    return ctx.state === 'running';
  }

  _setTimers() { if (!this._schedTimer) this._schedTimer = setInterval(() => this._schedTick(), SCHED_MS); }
  _clearTimers() { if (this._schedTimer) { clearInterval(this._schedTimer); this._schedTimer = null; } }
  _schedTick() {
    if (this._state !== 'playing' || !this._live || this._pending || !this.ctx || this.ctx.state !== 'running') return;
    this._scheduleTo(this._t0 + (this.ctx.currentTime - this._ctxT0) + LOOKAHEAD);
  }

  /** film time of the sound that is being heard right now (+ video latency); exponential slew toward the audio clock */
  _audioFilm() {
    const ctx = this.ctx, perf = performance.now(), cur = ctx.currentTime;
    let heard;
    const ot = ctx.getOutputTimestamp ? ctx.getOutputTimestamp() : null;
    if (ot && ot.performanceTime > 0 && isFinite(ot.contextTime)) heard = ot.contextTime + (perf - ot.performanceTime) / 1000;
    if (!(heard <= cur + 0.05 && heard >= cur - 1.5)) heard = cur - (ctx.outputLatency || ctx.baseLatency || 0.03);
    heard -= CHAIN.latency;
    const raw = this._t0 + (heard - this._ctxT0), e = this._est;
    if (!e.valid) {
      if (raw < this._floor) return this._floor;
      e.valid = true; e.f = raw; e.p = perf;
    } else {
      const dp = perf - e.p, pred = e.f + dp / 1000, err = raw - pred;
      e.f = Math.abs(err) > 0.25 ? raw : pred + err * (1 - Math.exp(-dp / 400));
      e.p = perf;
    }
    return e.f + this.videoLatency;
  }

  // ------------------------------------------------------------------------------------------------------------
  // page hooks: autoplay-policy resume, tab visibility, context state
  // ------------------------------------------------------------------------------------------------------------
  _installPageHooks() {
    const ctx = this.ctx;
    this._onGesture = () => { if (ctx.state === 'suspended' && this._state !== 'paused') ctx.resume().catch(() => {}); };
    for (const ev of ['pointerdown', 'keydown', 'touchend', 'click']) window.addEventListener(ev, this._onGesture, { capture: true, passive: true });
    ctx.onstatechange = () => {
      if (ctx.state === 'running') { this._ourSuspend = false; if (this._state === 'playing' && !this._live) this._recover(); return; }
      if (this._state !== 'playing' || !this._live || this._pending || this._ourSuspend) return;
      this._enterWall('state ' + ctx.state);
    };
    this._onVis = () => {
      if (document.hidden) { if (this._state === 'playing') { this._visPaused = true; this.pause(); } }
      else if (this._visPaused) { this._visPaused = false; if (this._state === 'paused') this.resume(); }
    };
    document.addEventListener('visibilitychange', this._onVis);
  }

  dispose() {
    this._clearTimers(); clearTimeout(this._susTimer); clearInterval(this._testTimer);
    try { this._stopLayers(); } catch (e) { /* */ }
    if (this._onGesture) for (const ev of ['pointerdown', 'keydown', 'touchend', 'click']) window.removeEventListener(ev, this._onGesture, { capture: true });
    if (this._onVis) document.removeEventListener('visibilitychange', this._onVis);
    if (this.ctx && !this._offline && this.ctx.close) this.ctx.close().catch(() => {});
    this._state = 'idle'; this._live = false;
  }

  _warn(what, e) {
    this.stats.errors++;
    if (this._warned.has(what)) return;
    this._warned.add(what);
    console.warn(`[audio] ${what}:`, e && (e.stack || e.message) || e);
  }

  // ------------------------------------------------------------------------------------------------------------
  // offline rendering (same graph, same layers, same control cadence)
  // ------------------------------------------------------------------------------------------------------------
  /**
   * Render the soundtrack offline.  Returns the stereo AudioBuffer; the buffer also has `.channels` = [Float32Array, Float32Array]
   * (page contract used by tools/audio_report.py: {sampleRate, length, channels}).
   * opts: { t0 = 0 (film time of sample 0), layers = 'real'|'test'|'both'|'none' (default: ?audiolayers= or 'real'),
   *         controlHz = 25, scheduleEvery = 0.1 (s, window size), lookahead = 1.2, onProgress(frac) }
   */
  async renderOffline(seconds = 240, sampleRate = 44100, opts = {}) {
    const eng = new AudioEngine({ timeline: this.timeline, enabled: true });
    return eng._renderOffline(seconds, sampleRate, opts || {});
  }

  async _renderOffline(seconds, sr, opts) {
    const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const length = Math.max(1, Math.ceil(seconds * sr));
    const octx = new OAC({ numberOfChannels: 2, length, sampleRate: sr });
    this._attachContext(octx, true);
    this._buildGraph();
    const mode = opts.layers || qsGet('audiolayers') || 'real';
    this._fixedListener = mode === 'test';
    await this._loadLayers(mode);
    const { createState } = await import('../core/state.js');
    const state = createState();
    const t0 = opts.t0 || 0, step = 1 / (opts.controlHz || 25), look = opts.lookahead ?? LOOKAHEAD, every = opts.scheduleEvery ?? 0.1;
    this._t0 = t0; this._ctxT0 = 0; this._schedTo = t0; this._state = 'playing'; this._live = true; this._snap = true;
    this._startLayers(t0);
    const tick = () => {
      const film = t0 + octx.currentTime;
      this.timeline.evaluate(film, state);
      this._control(state, film, step);
      if (film + look - this._schedTo >= every - 1e-6) this._scheduleTo(film + look);   // ~100 ms windows, like the real-time scheduler
      if (opts.onProgress && (this.stats.controls % 250) === 0) opts.onProgress(octx.currentTime / seconds);
    };
    tick();
    let k = 1;
    const arm = () => {
      const target = k++ * step;
      if (target >= seconds - 0.05) return;
      octx.suspend(target).then(() => { try { tick(); } catch (e) { this._warn('offline tick', e); } arm(); octx.resume(); });
    };
    arm();
    const buf = await octx.startRendering();
    this._stopLayers();
    buf.channels = [buf.getChannelData(0), buf.numberOfChannels > 1 ? buf.getChannelData(1) : buf.getChannelData(0)];
    buf.engineStats = { ...this.stats };
    return buf;
  }

  // ------------------------------------------------------------------------------------------------------------
  // ?audiotest=1: self-test control panel (the page itself has no UI in this mode)
  // ------------------------------------------------------------------------------------------------------------
  async _installTestUI() {
    let createState = null;
    try { createState = (await import('../core/state.js')).createState; } catch (e) { /* no state: control() gets a stub */ }
    const st = createState ? createState() : { t: 0, cam: null, post: { fade: 0 }, wind: { speed: 3 } };
    const el = document.createElement('div');
    el.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:100000;font:12px/1.45 ui-monospace,Consolas,monospace;color:#cfe;background:rgba(0,0,0,.82);padding:10px 12px;border:1px solid #4a6;border-radius:4px;min-width:420px';
    el.innerHTML = '<b>AUDIO SELF-TEST</b> &nbsp; pink bed + HRTF pings (L,R,front,back..) + reverb send rotation (room,open,hall,cathedral) + duck<br>' +
      '<button data-a="start">Start 0</button> <button data-a="pause">Pause</button> <button data-a="resume">Resume</button> ' +
      '<button data-a="m10">-10s</button> <button data-a="p10">+10s</button> <button data-a="mute">Mute</button><pre style="margin:6px 0 0"></pre>';
    document.body.appendChild(el);
    const pre = el.querySelector('pre'); let muted = false;
    el.addEventListener('click', (e) => {
      const a = e.target && e.target.getAttribute && e.target.getAttribute('data-a'); if (!a) return;
      const t = this.filmTime();
      if (a === 'start') this.start(0); else if (a === 'pause') this.pause(); else if (a === 'resume') this.resume();
      else if (a === 'm10') this.seek(Math.max(0, t - 10)); else if (a === 'p10') this.seek(t + 10);
      else if (a === 'mute') { muted = !muted; this.setMuted(muted); }
    });
    this._testTimer = setInterval(() => {
      const t = this.filmTime();
      try { if (this.timeline && this.timeline.evaluate) this.timeline.evaluate(t, st); else st.t = t; } catch (e) { /* */ }
      this.update(st, 0.04);
      const m = this.meters.out;
      pre.textContent = `state ${this._state}  live ${this._live}  ctx ${this.ctx ? this.ctx.state : '-'}  film ${t.toFixed(2)} s  sr ${this.sr}\n` +
        (m ? `out peak ${m.peak.map((v) => v.toFixed(1)).join(' / ')} dB  rms ${m.rms.map((v) => v.toFixed(1)).join(' / ')} dB  GR ${this.meters.glueGR.toFixed(1)}/${this.meters.limiterGR.toFixed(1)}` : '');
    }, 40);
  }
}

/** debug / test hook: set before init() to replace layers, e.g. AudioEngine.layerOverrides = { sfx: MyDummyLayer } */
AudioEngine.layerOverrides = null;

// ====================================================================================================================
// helpers
// ====================================================================================================================
const FIXED_CAM = { pos: { x: 0, y: 0, z: 0 }, target: { x: 0, y: 0, z: -1 }, up: { x: 0, y: 1, z: 0 }, roll: 0 };   // self-test: listener at the origin facing north

/** linear up to `lin`, then a smooth tanh knee that saturates at `ceil` (C1 continuous); inputs beyond +-1 clamp to the curve end */
function softClipCurve(ceil, lin) {
  const N = 4097, c = new Float32Array(N), span = ceil - lin;
  for (let i = 0; i < N; i++) {
    const x = (i / (N - 1)) * 2 - 1, ax = Math.abs(x);
    const y = ax <= lin ? ax : lin + span * Math.tanh((ax - lin) / span);
    c[i] = x < 0 ? -y : y;
  }
  return c;
}

// ====================================================================================================================
// TestLayer: ?audiotest=1 (or ?audiolayers=test|both).  Deterministic function of film time, repeats every 30 s.
//   pink noise bed (amb bus) .......... level swells 0..16 s sine, lowpass follows state.wind.speed
//   ping every 1 s (from t=2) ......... bell, HRTF panner at 3 m, azimuth cycle: left, right, front, back, left-front, right-front;
//                                       reverb send rotates every 6 s: room, open, hall, cathedral
//   thunder burst at t = 25 + 30 n .... brown noise 3 s, send 'open', setDuck(0.55) of music+amb
//   marker tone every 10 s ............ 110 Hz, 0.4 s on the music bus (use it to verify seek positions)
// ====================================================================================================================
class TestLayer {
  constructor(engine) { this.e = engine; this.voices = new Set(); this.bed = null; }
  async init() {
    const e = this.e, ctx = e.ctx, U = e.util;
    this.pink = U.noiseBuffer(ctx, 'pink', 8, 7);
    this.brown = U.noiseBuffer(ctx, 'brown', 5, 8);
    this.bells = [0, 2, 4, 7, 9].map((s, i) => U.bellBuffer(ctx, { freq: U.midiToHz(74 + s), seconds: 2.2, inharmonic: 0.6, brightness: 0.55, seed: 20 + i }));
    this.bedLP = ctx.createBiquadFilter(); this.bedLP.type = 'lowpass'; this.bedLP.frequency.value = 900;
    this.bedGain = ctx.createGain(); this.bedGain.gain.value = 0;
    this.bedLP.connect(this.bedGain); this.bedGain.connect(e.buses.amb);
    e.progress(1, 'audio test layer');
  }
  level(t) { return 0.05 * (0.6 + 0.4 * Math.sin(t * Math.PI * 2 / 16)); }
  start(t) {
    this.stop();
    const e = this.e, ctx = e.ctx, now = ctx.currentTime;
    const src = ctx.createBufferSource(); src.buffer = this.pink; src.loop = true; src.connect(this.bedLP);
    src.start(Math.max(now, e.filmToCtx(t)), t % this.pink.duration);
    this.bed = src;
    this.bedGain.gain.cancelScheduledValues(now); this.bedGain.gain.setValueAtTime(this.level(t), now);
  }
  stop() {
    const e = this.e, now = e.ctx.currentTime;
    if (this.bed) { try { this.bed.stop(now + 0.06); } catch (x) { /* */ } this.bed = null; }
    this.bedGain.gain.cancelScheduledValues(now); this.bedGain.gain.setTargetAtTime(0, now, 0.01);
    for (const v of this.voices) { try { v.g.gain.cancelScheduledValues(now); v.g.gain.setTargetAtTime(0, now, 0.01); v.src.stop(now + 0.06); } catch (x) { /* */ } }
    this.voices.clear();
  }
  voice(buf, when, gain, dest, extra) {
    const e = this.e, ctx = e.ctx;
    const src = ctx.createBufferSource(); src.buffer = buf;
    const g = ctx.createGain(); g.gain.value = gain; src.connect(g);
    const v = { src, g }; this.voices.add(v);
    src.onended = () => { this.voices.delete(v); try { g.disconnect(); } catch (x) { /* */ } };
    return { v, src, g, when, dest, extra };
  }
  ping(k) {
    const e = this.e, ctx = e.ctx, U = e.util, i = k - 2;
    const when = e.filmToCtx(k);
    if (when < ctx.currentTime - 0.15) return;
    const az = [-90, 90, 0, 180, -45, 45][i % 6] * Math.PI / 180, dist = 3;
    const send = ['room', 'open', 'hall', 'cathedral'][Math.floor(i / 6) % 4];
    const o = this.voice(this.bells[i % 5], Math.max(ctx.currentTime + 0.005, when), 0.35, null);
    const pan = U.makePanner(ctx, { x: Math.sin(az) * dist, y: 0, z: -Math.cos(az) * dist, refDistance: 1, rolloffFactor: 0.5 });
    o.g.connect(pan); pan.connect(e.buses.sfx);
    const sg = ctx.createGain(); sg.gain.value = 0.6; pan.connect(sg); sg.connect(e.sends[send]);
    o.src.start(o.when);
  }
  thunder(k) {
    const e = this.e, ctx = e.ctx, when = Math.max(ctx.currentTime + 0.005, e.filmToCtx(k));
    const o = this.voice(this.brown, when, 0, null);
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.setValueAtTime(1800, when); lp.frequency.exponentialRampToValueAtTime(120, when + 3);
    o.g.gain.setValueAtTime(0, when); o.g.gain.linearRampToValueAtTime(1.6, when + 0.05); o.g.gain.setTargetAtTime(0, when + 0.05, 0.7);
    o.g.connect(lp); lp.connect(e.buses.sfx);
    const sg = ctx.createGain(); sg.gain.value = 0.5; lp.connect(sg); sg.connect(e.sends.open);
    o.src.start(when); o.src.stop(when + 3.2);
    e.setDuck(0.55, 0.03, 1.2, when);
  }
  marker(k) {
    const e = this.e, ctx = e.ctx, when = Math.max(ctx.currentTime + 0.005, e.filmToCtx(k));
    const osc = ctx.createOscillator(); osc.frequency.value = 110; const g = ctx.createGain();
    e.util.adsr(g.gain, when, { a: 0.01, d: 0.1, s: 0.8, r: 0.15, peak: 0.12, dur: 0.4 });
    osc.connect(g); g.connect(e.buses.music); osc.start(when); osc.stop(when + 0.7);
    const v = { src: osc, g }; this.voices.add(v); osc.onended = () => { this.voices.delete(v); try { g.disconnect(); } catch (x) { /* */ } };
  }
  schedule(a, b) {
    for (let k = Math.max(2, Math.ceil(a - 1e-9)); k < b; k++) {
      if (k < a) continue;
      this.ping(k);
      if (k >= 20 && k % 30 === 25) this.thunder(k);
      if (k % 10 === 0) this.marker(k);
    }
  }
  control(state, t) {
    const now = this.e.ctx.currentTime;
    this.bedGain.gain.setTargetAtTime(this.level(t), now, 0.1);
    const w = state && state.wind ? state.wind.speed : 3;
    this.bedLP.frequency.setTargetAtTime(400 + w * 90, now, 0.15);
  }
}
