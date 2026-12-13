// THE EYE - bootstrap, main loop, debug/test hooks.
import * as THREE from 'three';
import { Pipeline, QUALITY } from './render/pipeline.js';
import { FullscreenPass } from './render/post.js';
import { createState } from './core/state.js';
import { createTimeline, DURATION } from './core/timeline.js';
import { createModules } from './world/index.js';
import { Overlay } from './ui/overlay.js';
import { Clock } from './core/clock.js';
import { AudioEngine } from './audio/engine.js';

// ------------------------------------------------------------------------------------------------
// URL parameters (see tools/README.md)
// ------------------------------------------------------------------------------------------------
const qs = new URLSearchParams(location.search);
const flag = (k) => qs.has(k) && qs.get(k) !== '0';
const P = {
  still: flag('still'), t: parseFloat(qs.get('t') || '0') || 0,
  w: parseInt(qs.get('w') || '0', 10), h: parseInt(qs.get('h') || '0', 10),
  q: qs.get('q') || 'auto', autostart: flag('autostart'), noaudio: flag('noaudio'),
  mods: qs.get('mods') ? qs.get('mods').split(',').map((s) => s.trim()) : null,
  debug: flag('debug'), cam: qs.get('cam'), audiotest: flag('audiotest'),
  noatmo: flag('noatmo'), nowarm: flag('nowarm'), uncapped: flag('uncapped'), postOverride: [...qs.entries()].filter(([k]) => k.startsWith('post.')).map(([k, v]) => [k.slice(5), parseFloat(v)]), exp: parseFloat(qs.get('exp') || '1') || 1, noshadow: flag('noshadow'), atmo: (qs.get('atmo') || '').replace(/[^a-z0-9_]/gi, ''),
};

const overlay = new Overlay();
const ts = (window.__ts = { ready: false, audioReady: false, params: P, perf: {}, state: null });
window.__initMs = null;

const state = createState();
const timeline = createTimeline();
ts.state = state; ts.timeline = timeline;
const clock = new Clock(DURATION);
clock.seek(P.t);
const audio = new AudioEngine({ timeline, enabled: !P.noaudio });
clock.attachAudio(audio);
ts.audio = audio; ts.clock = clock; ts.hitches = []; ts.bootLog = [];
const bootMark = (label) => ts.bootLog.push([label, Math.round(performance.now())]);

let pipeline = null, modules = [];

// ------------------------------------------------------------------------------------------------
// perf bookkeeping
// ------------------------------------------------------------------------------------------------
const perfWin = []; let perfFrames = 0, cpuAcc = 0, cpuN = 0;
function perfPush(ms, cpu) {
  perfFrames++;
  if (ms > 33 && perfFrames > 5 && ts.hitches.length < 300) ts.hitches.push([+state.t.toFixed(2), +ms.toFixed(1)]);   // frame-interval spikes (play_test.py)
  perfWin.push(ms); if (perfWin.length > 360) perfWin.shift();
  if (cpu !== undefined) { cpuAcc += cpu; cpuN++; }
}
function perfUpdate() {
  if (pipeline) Object.assign(ts.perf, { renderer: pipeline.rendererName, quality: pipeline.quality.name, internal: `${pipeline.internal.w}x${pipeline.internal.h}`, gpuMs: { ...pipeline.gpuMs } });
  if (!perfWin.length) return;
  const s = perfWin.slice().sort((a, b) => a - b);
  const q = (p) => s[Math.min(s.length - 1, Math.floor(p * s.length))];
  const avg = perfWin.reduce((a, b) => a + b, 0) / perfWin.length;
  Object.assign(ts.perf, {
    frames: perfFrames, avgMs: +avg.toFixed(2), p50Ms: +q(0.5).toFixed(2), p95Ms: +q(0.95).toFixed(2), p99Ms: +q(0.99).toFixed(2),
    fps: +(1000 / avg).toFixed(1), cpuMs: cpuN ? +(cpuAcc / cpuN).toFixed(2) : 0,
    resScale: pipeline ? +pipeline.resScale.toFixed(2) : 1, quality: pipeline ? pipeline.quality.name : '?',
    renderer: pipeline ? pipeline.rendererName : '?', gpuMs: pipeline ? { ...pipeline.gpuMs } : {},
    internal: pipeline ? `${pipeline.internal.w}x${pipeline.internal.h}` : '',
  });
}
ts.resetPerf = () => { perfWin.length = 0; perfFrames = 0; cpuAcc = 0; cpuN = 0; };

// ------------------------------------------------------------------------------------------------
// stage fitting (16:9)
// ------------------------------------------------------------------------------------------------
const stage = document.getElementById('stage');
const canvas = document.getElementById('c');
let MAX_W = 2560;
function fitStage() {
  let w = innerWidth, h = innerHeight, dpr = Math.min(window.devicePixelRatio || 1, 2);
  if (P.w && P.h) { w = P.w; h = P.h; dpr = 1; }
  else if (w / h > 16 / 9) w = Math.round(h * 16 / 9); else h = Math.round(w * 9 / 16);
  stage.style.width = w + 'px'; stage.style.height = h + 'px';
  stage.style.setProperty('--s', (w / 1920).toFixed(4));
  let pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (pw > MAX_W) { ph = Math.round(ph * MAX_W / pw); pw = MAX_W; }
  if (pipeline) pipeline.setSize(pw, ph);
  return [pw, ph];
}

// ------------------------------------------------------------------------------------------------
// frame
// ------------------------------------------------------------------------------------------------
let camOverride = null;
if (P.cam) { const a = P.cam.split(',').map(Number); if (a.length >= 6) camOverride = a; }

function renderFrame(t, dt) {
  timeline.evaluate(t, state);
  if (P.exp !== 1) state.post.exposure *= P.exp;   // look-dev overrides: ?exp=0.6  ?post.bloom=0&post.grain=0&post.vignette=0.2 ...
  for (const [k, v] of P.postOverride) if (k in state.post) state.post[k] = v;
  if (camOverride) {
    const c = state.cam;
    c.pos.set(camOverride[0], camOverride[1], camOverride[2]);
    c.target.set(camOverride[3], camOverride[4], camOverride[5]);
    if (camOverride[6]) c.fov = camOverride[6];
    c.roll = 0; c.aperture = 0;
  }
  pipeline.applyState(state);
  for (const m of modules) {
    try { m.update(state, dt); } catch (e) { if (!m._warned) { console.error(`[module ${m.name}] update error:`, e); m._warned = true; } }
  }
  pipeline.render(state);
}

ts.seek = (t) => { clock.seek(t); audio.seek(t); };
ts.play = () => { clock.play(); audio.resume(); };
ts.pause = () => { clock.pause(); audio.pause(); };

/** Deterministic still: render `warm` frames at time t then (optionally) return a PNG data URL. */
ts.grab = async (t, { w, h, warm = 3 } = {}) => {
  if (w && h && (pipeline.size.w !== w || pipeline.size.h !== h)) { P.w = w; P.h = h; fitStage(); }
  clock.seek(t);
  for (let i = 0; i < warm; i++) renderFrame(t, 1 / 60);
  renderFrame(t, 1 / 60);
  overlay.updateCaptions(state.captions);
  pipeline.gl.finish();
  return canvas.toDataURL('image/png');
};

/** Blocking GPU benchmark at film time t: whole-frame ms (canvas read-back barrier after every frame) and, when the page was
 *  opened with ?debug=1, per-pass GPU ms (median of disjoint timer queries: shadow/scene/atmo/overlay/dof/bloom/final).
 *  The film time advances like real playback (1/60 s per frame) so animated things stay representative. */
ts.bench = (t, { w, h, n = 40, warm = 8 } = {}) => {
  if (w && h && (pipeline.size.w !== w || pipeline.size.h !== h)) { P.w = w; P.h = h; fitStage(); }
  clock.seek(t);
  for (let i = 0; i < warm; i++) { renderFrame(t + i / 60, 1 / 60); pipeline.syncGpu(); }   // shader compiles + history warm-up
  const times = [];
  for (let i = 0; i < n; i++) {
    const a = performance.now();
    renderFrame(t + (warm + i) / 60, 1 / 60); pipeline.syncGpu();
    times.push(performance.now() - a);
  }
  times.sort((x, y) => x - y);
  const med = times[times.length >> 1], p90 = times[Math.floor(times.length * 0.9)];
  const passes = {}; for (const k in pipeline.gpuMs) passes[k] = +pipeline.gpuMs[k].toFixed(2);
  return { t, frameMs: +med.toFixed(2), p90Ms: +p90.toFixed(2), passes, size: `${pipeline.internal.w}x${pipeline.internal.h}`, quality: pipeline.quality.name, renderer: pipeline.rendererName };
};

ts.renderAudioOffline = (seconds, sr) => audio.renderOffline(seconds, sr);

// ------------------------------------------------------------------------------------------------
// real-time loop with dynamic resolution
// ------------------------------------------------------------------------------------------------
let lastNow = performance.now(), lowCount = 0, highCount = 0, drsCool = 0;
let userQuality = P.q;
function loop() {
  requestAnimationFrame(loop);
  const now = performance.now();
  if (!P.uncapped && now - lastNow < 13.5) return;   // frame cap ~60-72 fps (144 Hz displays render every 2nd frame): keeps CPU / GPU load, heat and the audio thread comfortable
  const raw = now - lastNow; lastNow = now;
  const c0 = performance.now();
  const { t, dt } = clock.tick();
  renderFrame(t, dt);
  const cpu = performance.now() - c0;
  perfPush(raw, cpu);
  overlay.updateCaptions(state.captions);
  overlay.updateScrub(t, DURATION);
  overlay.tickHud();
  audio.update(state);
  if (perfFrames % 20 === 0) { perfUpdate(); if (P.debug) debugText(); }
  // dynamic resolution (only with auto quality & while playing)
  if (userQuality === 'auto' && clock.playing && perfWin.length > 60) {
    drsCool--;
    const recent = perfWin.slice(-45); const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
    if (avg > 21.5) { lowCount++; highCount = 0; } else if (avg < 17.6) { highCount++; lowCount = 0; } else { lowCount = highCount = 0; }
    if (lowCount > 30 && drsCool <= 0) { pipeline.setResScale(pipeline.resScale - 0.1); lowCount = 0; drsCool = 90; perfWin.length = 0; }
    else if (highCount > 480 && pipeline.resScale < 1 && drsCool <= 0) { pipeline.setResScale(pipeline.resScale + 0.05); highCount = 0; drsCool = 300; perfWin.length = 0; }
  }
  if (clock.ended && !ts._endShown) { ts._endShown = true; showEnd(); }
}
function debugText() {
  const p = ts.perf;
  const g = Object.entries(p.gpuMs || {}).map(([k, v]) => `${k} ${v.toFixed(2)}`).join('  ');
  overlay.setDebug(`${p.fps} fps  avg ${p.avgMs} ms  p95 ${p.p95Ms}  cpu ${p.cpuMs}\n${p.internal} (x${p.resScale})  q=${p.quality}\nt=${state.t.toFixed(1)}  D=${state.storm.dist.toFixed(0)} m  shot ${state.shot}\ngpu: ${g}`);
}
function showEnd() {
  overlay.el.intro.style.display = ''; overlay.el.intro.classList.remove('gone');
  overlay.el.begin.textContent = 'REPLAY';
  overlay.ready(() => { ts._endShown = false; ts.seek(0); overlay.hideIntro(); clock.play(); audio.start(0); }, '');
}

// ------------------------------------------------------------------------------------------------
// input
// ------------------------------------------------------------------------------------------------
let muted = false;
function toggleFullscreen() {
  if (!document.fullscreenElement) document.documentElement.requestFullscreen?.().catch(() => {});
  else document.exitFullscreen?.();
}
addEventListener('keydown', (e) => {
  if (e.repeat && !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
  switch (e.key) {
    case ' ': e.preventDefault(); if (clock.playing) { ts.pause(); overlay.toast('PAUSED'); } else { ts.play(); overlay.toast('PLAY'); } break;
    case 'ArrowRight': ts.seek(Math.min(DURATION - 0.1, clock.t + 10)); overlay.toast(`+10s`); break;
    case 'ArrowLeft': ts.seek(Math.max(0, clock.t - 10)); overlay.toast(`-10s`); break;
    case 'Home': ts.seek(0); break;
    case 'f': case 'F': toggleFullscreen(); break;
    case 'm': case 'M': muted = !muted; audio.setMuted(muted); overlay.toast(muted ? 'MUTED' : 'SOUND ON'); break;
    case 'd': case 'D': P.debug = !P.debug; if (!P.debug) overlay.setDebug(''); break;
    case 'q': case 'Q': {
      const order = ['auto', 'low', 'med', 'high', 'ultra'];
      userQuality = order[(order.indexOf(userQuality) + 1) % order.length];
      if (userQuality === 'auto') { pipeline.setQuality(autoBaseQuality); } else pipeline.setQuality(userQuality);
      overlay.toast('QUALITY: ' + userQuality.toUpperCase()); break;
    }
    default: break;
  }
  overlay.poke();
});
addEventListener('mousemove', () => overlay.poke());
overlay.el.scrub.addEventListener('click', (e) => {
  const r = overlay.el.scrub.getBoundingClientRect();
  ts.seek(((e.clientX - r.left) / r.width) * DURATION);
});
stage.addEventListener('dblclick', toggleFullscreen);
addEventListener('resize', () => { if (pipeline) fitStage(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden && clock.playing) { ts._autoPaused = true; ts.pause(); }
  else if (!document.hidden && ts._autoPaused) { ts._autoPaused = false; ts.play(); }
});
canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); overlay.toast('GRAPHICS CONTEXT LOST - RELOAD THE PAGE'); });

// ------------------------------------------------------------------------------------------------
// boot
// ------------------------------------------------------------------------------------------------
let autoBaseQuality = 'high';

/** Link EVERY shader program up front and IN PARALLEL (KHR_parallel_shader_compile via compileAsync): scene + overlay materials (hidden
 *  meshes included) and all full-screen passes (post + the storm's march / composite shaders). Compiling them lazily one by one during the first
 *  frames took ~80 s (cold shader cache) - in parallel it is bounded by the slowest program. */
async function precompileAll() {
  const r = pipeline.renderer, cam = pipeline.camera, flipped = [], jobs = [];
  // Chrome's default ANGLE/Direct3D11 backend needs ~1 min for the storm shader (FXC); Vulkan ~1 s. Tell the user and keep the bar moving.
  const slow = /direct3d11|d3d11/i.test(pipeline.rendererName || '');
  const label = slow ? 'Compiling shaders for your GPU (about a minute with this browser backend - play.bat starts in ~15 s)' : 'Compiling shaders';
  const tStart = performance.now();
  const ticker = setInterval(() => overlay.setProgress(0.3 + 0.64 * (1 - Math.exp(-(performance.now() - tStart) / (slow ? 35000 : 6000))), label), 300);
  overlay.setProgress(0.3, label);
  for (const root of [pipeline.scene, pipeline.overlay]) root.traverse((o) => { if (!o.visible) { o.visible = true; flipped.push(o); } });
  try {
    r.setRenderTarget(pipeline.sceneRT); jobs.push(r.compileAsync(pipeline.scene, cam));
    r.setRenderTarget(pipeline.compRT); jobs.push(r.compileAsync(pipeline.overlay, cam));
    const seen = new Set(), passes = [];
    const scan = (obj, depth) => {
      if (!obj || typeof obj !== 'object' || seen.has(obj) || depth > 2) return;
      seen.add(obj);
      if (obj instanceof FullscreenPass) { if (!obj.deferred) passes.push(obj); return; }   // 'deferred' = compiled in the background (storm's full march shader)
      if (obj.isObject3D || obj.isTexture || obj.isMaterial || obj.isWebGLRenderTarget || obj.isWebGLRenderer) return;
      for (const k of Object.keys(obj)) { const v = obj[k]; if (v && typeof v === 'object') scan(v, depth + 1); }
    };
    for (const k of ['finalPass', 'dofPass', 'bloomDownPass', 'bloomUpPass']) scan(pipeline[k], 0);
    scan(pipeline.atmosphere, 0);
    if (qs.get('compstats')) {   // diagnostics: compile one by one and log the time of each pass (cold shader cache!)
      await Promise.all(jobs); bootMark('scene+overlay compiled');
      for (const p of passes) { r.setRenderTarget(p === pipeline.finalPass ? null : pipeline.compRT); const t0 = performance.now(); await r.compileAsync(p.scene, p.camera); bootMark('pass ' + (p.material.name || p.material.uuid.slice(0, 6)) + ' ' + Math.round(performance.now() - t0) + ' ms'); }
    } else {
      for (const p of passes) { r.setRenderTarget(p === pipeline.finalPass ? null : pipeline.compRT); jobs.push(r.compileAsync(p.scene, p.camera)); }
      await Promise.all(jobs);
    }
  } finally {
    clearInterval(ticker);
    for (const o of flipped) o.visible = false;
    r.setRenderTarget(null);
  }
}

async function boot() {
  const t0 = performance.now();
  try {
    if (P.audiotest) {
      await audio.init();
      ts.audioReady = true; ts.ready = true; window.__stillReady = true;
      return;
    }
    // choose quality
    const probe = new Pipeline(canvas, { quality: 'high', debug: P.debug || flag('gputimers') });
    pipeline = probe;
    const rn = pipeline.rendererName;
    ts.rendererName = rn;
    const integrated = /intel|uhd|iris|llvmpipe|swiftshader|microsoft basic/i.test(rn) && !/arc\s*(a|b)\d{3}/i.test(rn);
    autoBaseQuality = integrated ? 'med' : 'high';
    if (P.q === 'auto') pipeline.setQuality(autoBaseQuality); else pipeline.setQuality(QUALITY[P.q] ? P.q : 'high');
    if (integrated && P.q === 'auto') MAX_W = 1920;
    fitStage();
    bootMark('pipeline created');
    overlay.setProgress(0.04, 'Loading');
    await pipeline.init((f, label) => overlay.setProgress(0.04 + f * 0.2, label));
    bootMark('pipeline init (ground bake etc.)');
    if (P.noshadow) pipeline.shadows.enabled = false;
    { // upload the storm swath table (see GLSL.swath)
      const U = pipeline.U, rows = timeline.swath;
      rows.slice(0, 40).forEach((r, i) => U.uSwath.value[i].set(r[0], r[1], r[2], r[3]));
      U.uSwathCount.value = Math.min(rows.length, 40);
    }
    if (!P.noatmo) {
      // ?atmo=a|b selects render/storm_a.js | storm_b.js (competing implementations during development); default render/storm.js
      const atmoFile = P.atmo ? `./render/storm_${P.atmo}.js` : './render/storm.js';
      try { const m = await import(atmoFile); await pipeline.useAtmosphere(m.StormAtmosphere); }
      catch (e) { if (!String(e && e.message).includes('Failed to fetch dynamically imported module') && !String(e).includes('storm')) console.warn('storm renderer unavailable, using baseline atmosphere:', e); else console.info(atmoFile + ' not present: baseline atmosphere'); }
    }
    modules = await createModules(pipeline.ctx, {
      only: P.mods, onProgress: (f, label) => overlay.setProgress(0.25 + f * 0.7, label),
      onError: (name, e) => { (window.__moduleErrors = window.__moduleErrors || []).push(name + ': ' + (e && e.message)); },
    });
    ts.modules = modules; ts.pipeline = pipeline;
    bootMark('modules created');
    // compile every shader program (lightning, rain, debris, funnel, fireflies ... only draw at certain film times) BEFORE playback so no
    // frame hitches mid-film; the film state is re-seeked to P.t afterwards.
    if (!P.still && !P.nowarm) {
      try { await precompileAll(); bootMark('precompile done'); } catch (e) { console.warn('precompile failed (programs will compile lazily)', e); }
      const atmo = pipeline.atmosphere;
      if (atmo) atmo.forceLite = true;                       // warm-up frames use the lite storm shader (the funnel's full shader compiles in the background)
      if (atmo && atmo.startFullCompile) atmo.startFullCompile();
      const WARM_T = [3.6, 8.5, 24, 58.1, 76, 100, 111.3, 118, 123.9, 128, 140, 150, 160, 176, 184.1, 190, 214, 232];
      for (let i = 0; i < WARM_T.length; i++) {
        overlay.setProgress(0.95 + 0.03 * (i / WARM_T.length), 'Compiling shaders');
        try { renderFrame(WARM_T[i], 1 / 60); pipeline.syncGpu(); bootMark('warm t=' + WARM_T[i] + ' programs=' + pipeline.renderer.info.programs.length); } catch (e) { console.warn('warm-up frame failed', e); }
        await new Promise((r) => setTimeout(r, 0));
      }
      if (atmo) atmo.forceLite = false;
      timeline.evaluate(P.t, state);
    }

    bootMark('warm-up done');
    audio.onProgress = (f, label) => overlay.setProgress(0.98 + f * 0.02, label);
    const audioInit = audio.init().then(() => { ts.audioReady = true; }).catch((e) => console.warn('audio init failed', e));
    if (!P.still && !P.autostart) await audioInit;   // interactive: 'Begin' appears only after the sfx/score buffers are pre-rendered
    bootMark('audio ready');
    window.__initMs = Math.round(performance.now() - t0);
    ts.ready = true;

    if (P.still) {
      overlay.el.intro.style.display = 'none';
      // stills render several frames at the same film time so temporal accumulation (volumetrics, TAA-like filters) can converge
      const warm = Math.max(1, parseInt(qs.get('frames') || '16', 10) || 16);
      for (let i = 0; i < warm; i++) renderFrame(P.t, 1 / 60);
      overlay.updateCaptions(state.captions);
      perfUpdate();
      window.__stillReady = true;
      return;
    }
    if (P.autostart) {
      overlay.el.intro.style.display = 'none';
      await audio.start(P.t).catch(() => {});
      clock.play();
      requestAnimationFrame(loop);
      return;
    }
    // show first frame behind the intro and wait for the user gesture
    renderFrame(P.t, 0);
    const note = integrated ? 'Integrated GPU detected — for the best picture, set your browser to "High performance" in Windows Graphics settings.' : '';
    overlay.ready(async () => {
      overlay.hideIntro();
      await audio.start(P.t).catch((e) => console.warn(e));
      clock.play();
      overlay.poke();
    }, note);
    requestAnimationFrame(loop);
  } catch (e) {
    console.error('FATAL', e);
    window.__fatal = String(e && e.stack || e);
    overlay.failed(String(e && e.message || e));
  }
}
boot();
