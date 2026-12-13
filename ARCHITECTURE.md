# THE EYE — architecture & contract

A ~4 minute real-time cinematic (three.js r187 + Web Audio, **no external assets, no Node, no build step in dev**):
a golden-hour wheat-field village, a bystander on a knoll, a monstrous supercell/tornado that approaches,
swallows the bystander in its calm **eye**, then passes on. Everything — picture and sound — is procedural and
is a **pure function of film time**.

Dev server: `python tools/serve.py` → http://127.0.0.1:8765/ . Tests/screenshots: see **Tools** below.

---------------------------------------------------------------------------------------------------------

## 1. Hard rules

1. **Determinism.** Animation = f(`state.t`, `state`, instance attributes). No `Math.random()`/`Date.now()` at runtime
   (seed a PRNG at init: `ctx.rng(seed)`); no CPU simulations that can't be reproduced after a seek (a short warm-up
   re-simulation from `t-2s` is OK). The film must look identical when seeked to t=137 or played to it.
2. **No external files.** Textures/geometry/audio are generated in code (canvas 2D, typed arrays, shaders, Web Audio).
3. **Own your files only.** Edit only the files assigned to you. Shared files (`state.js`, `timeline.js`, `shots.js`,
   `pipeline.js`, `shaderlib.js`, `layout.js`, `ground.js`, `terrain_height.js`, `main.js`, `index.html`, this document)
   belong to the director. If you need a change there, say so in your final report (exact diff you want) — don't edit.
4. **Performance budget** (RTX 5080 Laptop, 1920×1080, quality `high`; the Intel iGPU is ~8-10× slower, hence the `low`/`med`
   tiers must scale cost down — read `ctx.quality`): storm/volumetrics ≤ 3.5 ms · wheat ≤ 1.5 ms · terrain ≤ 0.6 ms ·
   village ≤ 0.8 ms · trees ≤ 0.7 ms · subject ≤ 0.3 ms · each fx module ≤ 0.4 ms · shadows ≤ 0.6 ms · post ≤ 1.0 ms.
   No per-frame allocations in hot paths (reuse vectors), no `new THREE.*` inside `update()`.
   Heavy init work (>200 ms) should yield (`await new Promise(r => setTimeout(r))`) and call `ctx.progress(frac, label)`.
5. **Robustness.** A module must never throw in `update()`. Missing optional features degrade gracefully.
   WebGL2 only. Half-float render targets are available. No WebGPU.
6. **Quality bar = cinematic.** This is meant to look like a film still, not a tech demo. Look at your frames critically
   (see §9) and keep iterating until they'd survive a close look at 1920×1080.

---------------------------------------------------------------------------------------------------------

## 2. World, units, layout

* Metres. **+y up, +x east, −z NORTH.** Origin = the subject's feet on a gentle knoll. `terrainHeight(x,z)` (src/world/terrain_height.js,
  with a GLSL twin `GLSL.terrain`) is the single height function; it is exactly 0 at the origin.
* The subject (1.74 m tall) stands on a dirt farm **track** that runs from the knoll NW down to the village basin.
  North/north-west of the knoll the land falls ~20 m to the village (centre (−330,−470)), then rises to low hills; a hazy
  mountain ring sits 12–25 km out. Wheat everywhere within ~200 m of the subject, a patchwork of fields beyond (ground.js).
* The **storm** comes from the NNE along a straight **track** through the subject (`STORM.travel` in layout.js).
  `state.storm.dist` = signed distance D along the track (7600 m at t=0 → 0 at t≈152 → −2650 at t=240).
  Sun: low in the WSW (azimuth ≈ 255°, elevation 13° → 0° across the film).
* **Funnel geometry facts** (`state.storm.funnel`, same numbers in `uFunnelA/B/C`): `pos` = ground axis position (m, y = terrain), `width` = OUTER
  RADIUS of the vortex wall at the ground (18 m at touchdown t≈97 → 250 m at t≈132–176 → 14 m rope at t≈232; i.e. up to a 500 m wide wedge),
  `eyeR` = radius of the CALM EYE (= width·eyeFrac ≈ 0.36 → ≈ 90 m at maximum; the subject is on the axis, so he is inside the eye from ≈134 s to
  ≈172 s), `height` = cloud-base height (≈ 1050–1400 m; the funnel runs ground → cloud base, widening upward like a stadium: eye radius ≈ ×2.5 at
  cloud base, the walls lean/tilt), `lean` = horizontal offset (m) of the TOP of the funnel relative to the ground axis (top trails behind the
  motion), `touch` 0..1 (0 = no funnel, 0.35 = pendant funnel cloud aloft not touching, 1 = on the ground), `spin` ≈ angular speed factor,
  `rope` 0..1 = ropes out (thin, writhing), `debris` 0..1 = debris cloud amount at the base, `vmax` = peak tangential wind (m/s, up to 84).
  Rotation is cyclonic = COUNTER-CLOCKWISE seen from above. Motion: toward SSW (`STORM.travel`).
* Layout constants (roads, village landmarks, track) live in `src/world/layout.js`.
  Church (−322,−508), windmill (−462,−388), barn (−205,−452), pond (−392,−436), village radius 200 m.
* Ground cover/roads/hedges come from the baked **ground map** (`ctx.ground`, GLSL `groundAt(vec2)` in `GLSL.ground`; JS
  `ctx.ground.sample(x,z)`): weights `wheat, green, stubble, plowed, grass, forest, village, water` + `road, clear, hedge, hash`.
  Place things using it (trees on `forest`/`hedge`, wheat on `wheat*(1-clear)`, props near `road`, …).

### Film timeline (seconds)
| t | event |
|---|---|
| 0–3 | fade in. Shot 'gold': low in the wheat looking into the low sun. Title card 4–11 |
| 16–44 | 'reveal': dolly/crane to the subject from behind; far storm visible; first silent flickers |
| 44–66 | **Act II "The Wall"**: profile of the subject, storm approaching, birds flee, wind rises, village lights on |
| 62–97 | funnel cloud appears aloft (touch 0.35 @76), touches down @97, debris cloud, wedge forms |
| 98–125 | rain, hail-green sky, flattening wind, windmill racing, lightning every few seconds |
| 123.8 | the huge strike → whiteout cut |
| 126–178 | **Act III "The Eye"** — wall passes over (≈126–136), then calm: eye amount = 1 from ≈134 to ≈172, subject raises a hand @139–151; walls tower around, golden light from above |
| 178–240 | **Act IV "The Passing"** — wall on the far side, storm leaves SSW, rope-out 200–230, rainbow 198+, sunset, wheat swath flattened except the calm corridor, stars at the end, fade out 235–240 |

`timeline.events` (lightning/thunder schedule) is the shared source of truth for flashes (visual) and thunder (audio).

---------------------------------------------------------------------------------------------------------

## 3. The state object (src/core/state.js — read it, it is the contract)

`timeline.evaluate(t, state)` fills it each frame. Highlights modules use most:
`state.t`, `state.cam.{pos,target,fov}`, `state.subject.{pos,yaw,headYaw,headPitch,armRaise,lean,breath}`,
`state.sun.{dir,color}`, `state.amb.*`, `state.wind.{dir,speed,gust,turb,phase}`,
`state.storm.{dist,center,intensity,decay,eye.{amount,radius},rain.{here,far,slant},funnel.{pos,touch,width,eyeR,height,lean,spin,rope,debris,vmax}}`,
`state.ground.wet`, `state.lightning.{flash,dir,color,active[],sheet[]}`, `state.birds`, `state.villageLights`,
`state.windmillSpeed`, `state.rainbow`, `state.audio.*`.

HDR reference (scene-referred linear): sunlit diffuse white ≈ 3.0 · clear sky zenith ≈ 0.35 · horizon ≈ 1.4 ·
sun disc ≈ 60-80 · dark storm base ≈ 0.06 · ambient sky ≈ 0.3–0.6. Exposure/ACES happens in the final pass.

---------------------------------------------------------------------------------------------------------

## 4. Rendering pipeline & how to draw

```
shadows (2 sun cascades) → scene pass (HDR float16, MSAA, depth texture) → ATMOSPHERE/VOLUMETRICS composite
  (sky, clouds, tornado, rain curtains, haze, cloud-shadow map — src/render/atmosphere.js baseline / storm.js real)
→ overlay pass (ctx.overlay: bolts, near-field particles; manual depth test) → DOF → bloom → ACES/grade/grain → canvas
```
`ctx` (passed to every module) has: `ctx.renderer, ctx.scene` (opaque world: draw here, depth-tested, goes through the
atmosphere → fog/haze/volumetrics apply automatically), `ctx.overlay` (drawn AFTER the atmosphere composite: use for
additive/transparent things that must stay bright against the sky — bolts, near rain streaks, glints; depthTest is
disabled, test manually with `GLSL.sceneDepth`), `ctx.camera`, `ctx.U` (shared uniforms), `ctx.uniforms(extra)`
(merges `ctx.U` into your material uniforms — **always use it**), `ctx.ground`, `ctx.shadows`, `ctx.quality`
(`low|med|high|ultra` presets; fields: `density` instance-count multiplier 0.3–1.5, `detail`, `renderScale`, `msaa`,
`volQuality`…), `ctx.rng(seed)`, `ctx.progress(f,label)`.

**Never** use three's built-in lights/materials for world objects — they won't match the lighting. Write
`THREE.ShaderMaterial`s using the shared GLSL (src/render/shaderlib.js):

```js
import { GLSL } from '../render/shaderlib.js';
const mat = new THREE.ShaderMaterial({
  uniforms: ctx.uniforms({ uMine: { value: 1 } }),
  vertexShader:  GLSL.header + GLSL.common + GLSL.wind + GLSL.swath + `...your vertex code (windAt(p), lodgeAt(p)) ...`,
  fragmentShader: GLSL.standard /* header+common+wind+light */ + `
     varying vec3 vN, vW;
     void main() {
       Surf s = defaultSurf();               // see struct Surf in shaderlib.js
       s.albedo = ...; s.N = normalize(vN); s.V = normalize(uCamPos - vW); s.P = vW;
       s.trans = 0.4;                         // translucency for leaves/wheat/cloth
       s.shadow = sunVisibility(vW);          // sun shadow cascades × cloud shadows
       gl_FragColor = vec4(shadeSurf(s), 1.0);
     }`,
});
```
Chunks: `GLSL.header` (PI, TAU) · `GLSL.common` (hashes `hash11/12/13/21/22/31/33`, `vnoise` 2D/3D, `fbm`, `fbm3`, `rot2`, `remap`,
`sstep` (safe smoothstep), `texNoise`, `luma`) · `GLSL.wind` (`windAt(vec3)->m/s`, `windBend`, `gustField`, uniforms `uWind uFunnelA/B/C uStormMisc`) ·
`GLSL.light` (`sunVisibility`, `sunShadowMap`, `cloudShadowAt`, `Surf`, `shadeSurf`, lightning wrap-light) · `GLSL.swath` (`lodgeAt(vec2)` →
(amount, dirX, dirZ): where crops lie flattened after the tornado passed) · `GLSL.terrain` (`terrainHeight(vec2)`, `terrainNormal`) ·
`GLSL.ground` (`groundAt(vec2)`) · `GLSL.sceneDepth` (`depthVisible`, for overlay/soft particles) .
ShaderMaterial maps GLSL1 names (`varying`, `attribute`, `gl_FragColor`, `texture2D`) to GLSL3 for you.

Shared uniform names (all in `ctx.U`): uTime, uSunDir, uSunColor, uAmbTop, uAmbBottom, uAmbIntensity, uWind(dirX,dirZ,speed,gust), uWindPhase, uTurb,
uFunnelA(x,z,width,eyeR), uFunnelB(touch,vmax,spin,rope), uFunnelC(height,leanX,leanZ,debris), uStormMisc(eye.amount,rain.here,wet,decay),
uLightA(flash,dirXYZ), uLightColor, uCamPos, uResolution, shadow maps/matrices, uCloudShadow(+Rect), uNoise (256² white noise, repeat),
ground textures, uSwath(+Count), uSceneDepth, uNearFar.

### Shadows
`ctx.shadows.register(object3D, { depthMaterial?, cascades?: [0,1] })` for things that must CAST sun shadows (subject, trees,
houses, fence posts, windmill…). Cascade 0 = ±30 m around the subject (3 cm texels, hero close-ups), cascade 1 = ±700 m around
the village side. Objects with shader-side vertex animation need a `depthMaterial` that reproduces the displacement
(see `makeDepthMaterial` in shadows.js — a ShaderMaterial with `colorWrite:false`; use `discard` for alpha-tested foliage).
Instanced wheat is a receiver only (use height-based AO instead). Everything shaded with `shadeSurf` should set
`s.shadow = sunVisibility(worldPos)`.

### Wind (consistency across everything that moves)
Use `windAt(worldPos)` (GLSL) for plants, cloth, particles, birds-in-flight… It already contains: travelling gust fronts, turbulence,
the storm's vortex (tangential + inflow + updraft) and a **dead-calm eye**. In the eye the wind is ~0 → plants stand still, cloth hangs.
Typical plant bend: `bend = clamp(length(windAt(p).xz)/14, 0, 1.5)`.

### Wheat ↔ terrain contract
3D wheat is fully dense within 60 m of the camera and must fade out (dither/alpha-to-coverage/scale-to-ground) by 175 m; the
terrain shader paints golden wheat from 95 → 175 m (`WHEAT_LOOK` in terrain.js — keep colours consistent: stalks ≈ linear
(0.62,0.43,0.14) … (0.78,0.60,0.24), heads a touch lighter/yellower, darker/greener at the base).

---------------------------------------------------------------------------------------------------------

## 5. Modules (src/world/*.js) — fixed file & export names

Each module is `export class XModule { constructor(ctx); async init(); update(state, dt); setQuality?(q); dispose?() }`.
Registry: `src/world/index.js` (already lists all names; a missing file is just skipped). Use `?mods=a,b` to enable only some.

| file | export | owner task |
|---|---|---|
| world/terrain.js | TerrainModule | ground shading, roads, swath, wet look (exists: baseline) |
| world/wheat.js | WheatModule | THE hero crop (instanced, wind, vortex, eye calm, lodging, backlit glow) |
| world/village.js | VillageModule | houses, church, windmill, barn, lights, smoke, damage-free |
| world/trees.js | TreesModule | oaks, poplar rows, hedgerows, shrubs, wind-animated foliage |
| world/props.js | PropsModule | fence, hay bales/stacks, posts, scarecrow?, signs, wires, puddles… |
| world/subject.js | SubjectModule | the bystander: coat, scarf, hair, animation from state.subject |
| world/birds.js | BirdsModule | flocks fleeing, swallows, crows |
| world/debris.js | DebrisModule | debris orbiting the funnel (near-field instanced bits), flung straw/roofing |
| world/particles.js | ParticlesModule | pollen/dust motes, chaff, leaves, fireflies, spray |
| world/rain.js | RainModule | near-field rain streaks, splashes, wet ground sheen helpers |
| world/lightning.js | LightningModule | bolt geometry (overlay), flicker, branching |
| render/storm.js | StormAtmosphere | the volumetric storm / sky / funnel / eye (replaces render/atmosphere.js baseline) |
| audio/engine.js, sfx.js, music.js | — | see §8 |

`StormAtmosphere` must implement the interface documented at the top of `render/atmosphere.js` (constructor(ctx), init, resize, setQuality,
prepare(state, camera), render(renderer, state, camera, sceneRT, outRT)) and also fill `ctx.U.uCloudShadow` (+`uCloudShadowRect`) so the
ground gets moving cloud shadows. It is loaded automatically if `src/render/storm.js` exists (`?noatmo=1` forces the baseline).

---------------------------------------------------------------------------------------------------------

## 6. Visual bible

* **Mood arc**: pastoral gold & lazy warmth → ominous teal-black wall with a slit of golden light under it → surreal, hushed,
  amber-and-indigo calm inside the eye → rose/violet afterglow, wet and sparkling, stars arriving.
* **Contrast** is the style: saturated warm wheat & sun against cold, dark, huge sky. Rim-lit silhouettes. Long raking shadows
  (sun 3–13° elevation). Atmospheric depth: hazy blue-gold layers to the horizon.
* **Scale truth**: a stalk of wheat is ~1 m tall, ~3 mm thick, heads 8 cm; houses 6–10 m; the church tower 30 m; the wedge tornado
  ≈ 500 m wide at the ground, 1.3 km at cloud base; storm tower 12 km. Make the *size* felt.
* **Palette hints** (linear albedo): wheat gold (0.70,0.50,0.18) · hedge/foliage (0.07,0.12,0.03) · roof terracotta (0.35,0.12,0.07),
  slate (0.08,0.09,0.11) · plaster cream (0.62,0.55,0.42) · timber (0.16,0.10,0.06) · soil (0.075,0.05,0.03) · subject coat deep
  charcoal-teal (0.045,0.06,0.07), scarf crimson (0.45,0.03,0.03).
* Reference feel: storm-chaser photography (Mike Hollingshead, Camille Seaman), Terrence Malick golden hour, *Twister/Interstellar* dust,
  Roger Deakins low-sun silhouettes. Painterly realism; restraint over noise; no cartoon.

---------------------------------------------------------------------------------------------------------

## 7. Camera & grade
Defined in `core/shots.js` (director's file) — you can look at the film through `?t=` stills; for module work override the camera
with `--cam x,y,z,tx,ty,tz,fov`. DOF (focus/aperture from the shot), bloom, ACES tonemap, split-tone grade, grain, vignette,
chromatic aberration are in the final pass.

---------------------------------------------------------------------------------------------------------

## 8. Audio architecture (src/audio/*)

Everything is synthesized with Web Audio (no samples). The score is **film-time driven & seekable**; the same code runs in real time
(`AudioContext`) and offline (`OfflineAudioContext`, used by `tools/audio_report.py` for analysis: loudness, spectrogram, clipping).

* `audio/engine.js` (owner: audio engine/sfx agent) — `AudioEngine` (API in the existing stub): owns the context, master chain
  (bus compressor + brickwall-ish limiter, target **integrated ≈ −17 LUFS, peaks ≤ −1 dBFS**, wide dynamics: the eye is hushed, the
  arrival is huge), buses `{music, sfx, amb}`, reverb sends (convolution with synthesized impulses: hall ≈ 5 s, room, cathedral),
  helpers (`noiseBuffer`, `makeImpulse`, RNG, HRTF `PannerNode` factory), the scheduler, listener ← camera pose, mute/pause/seek,
  `renderOffline(seconds, sr)`. It loads layers: `import('./sfx.js')` → `SfxLayer`, `import('./music.js')` → `MusicLayer`.
* **Layer interface** (both layers implement; engine calls):
  ```js
  class Layer {
    constructor(engine)           // engine: { ctx, buses, reverb, timeline, util, filmToCtx(tf) }
    init()                        // create persistent nodes (drones, noise beds), connect to buses
    start(tFilm)                  // (re)start continuous sources at film time tFilm (also after a seek)
    stop()                        // fade/stop everything
    schedule(tFrom, tTo)          // schedule discrete events whose film time lies in [tFrom,tTo) (notes, hits, thunder, bells…)
    control(state, tFilm)         // ≈20 Hz: drive AudioParams from `state` (use setTargetAtTime / linearRamp), lookahead-aware
  }
  ```
  `engine.filmToCtx(tf)` maps film time → context time. In offline mode the engine walks windows (≈0.5 s) using `ctx.suspend()` and
  calls `control` + `schedule` per window, so layers must **only** use AudioParam automation & scheduled sources (no JS-driven
  per-sample callbacks or Date/performance clocks).
* `audio/sfx.js` — soundscape: pastoral ambience (crickets, distant birds, wind in wheat, far bell, windmill creak) → storm
  (distance-aware thunder from `timeline.events`: delay = `e.thunderT`, rumble length/low-pass by distance, crack for close ones; wind with
  gust-front howls; rain beds & drops; tornado freight-train roar spatialised at `state.storm.funnel.pos` (HRTF), rotating wall roar around the
  listener in the eye; debris creaks/snaps; church bell in the wind) → eye (hushed, low-passed, airy, circling distant roar, crawling-lightning
  crackle) → passing (roar recedes, rain returns, drips, birds/crickets/frogs, final bell).
* `audio/music.js` — the score (owner: music agent): see §8.1.

### 8.1 Score brief
Key centre **D** (pastoral D Dorian/major → D minor tension → suspended/D major add9 resolution). Tempo-free ambience that
breathes with the picture. Palette: soft piano/harp-like plucks (Karplus-Strong or additive, pre-rendered to buffers), warm pad
(detuned saws → low-pass, slow filter), string swells (saw stacks + vibrato + formant-ish filter), choir "ah" (formant-filtered
pulse), sub drone, taiko/boom hits and a heartbeat pulse building through Act II, a Shepard-Risset riser into the whiteout, a huge
BRAAAM + silence-drop at ≈126, ethereal glassy choir + harp arpeggios in the eye (ppp, lots of reverb), a warm resolving theme at
the passing, last chord fading with the picture at 240 s. Structure follows the timeline table in §2; it should have a memorable
simple motif (e.g. 5 notes) that returns transformed (pastoral → ominous → transcendent → consoling).

---------------------------------------------------------------------------------------------------------

## 9. Tools (Python + Playwright + system Chrome; run from the project root)

```
python tools/serve.py                         # dev server (http://127.0.0.1:8765/)
python tools/shot.py --t 120 --size 1280x720 [--q low|med|high|ultra] [--gpu rtx|intel] [--out out/shots/<you>/name.png]
        [--params "mods=wheat,terrain&debug=1&noshadow=1&noatmo=1"] ["--cam=x,y,z,tx,ty,tz,fov"]   # NB use --cam=VALUE when it starts with '-'
python tools/filmstrip.py --range 0:240:15 --tile 480x270 --cols 4 --out out/film/<you>.png   # contact sheet of many times
python tools/perf.py --t 100 --seconds 8 --gpu rtx|intel [--size 1920x1080]                    # real-time frame stats (+ GPU pass times with debug)
python tools/audio_report.py --seconds 240 [--wav]                                             # offline audio render + loudness/spectrogram
```
* `--gpu rtx` forces the RTX 5080; `--gpu intel` = the Intel iGPU (the performance floor!). Always check cost on both for heavy things.
* Output PNGs: put yours under `out/shots/<your-module>/`. **View them** with the Read tool; judge critically; iterate.
* `shot.py` prints console messages and page errors as JSON; fix every error/warning that is yours (GLSL compile errors show up there).
* At t < 3.2 s the film is faded to black on purpose; stills should use t ≥ 4.
* Useful times: 8 (golden, backlit), 30 (calm, far storm), 60 (storm growing), 85 (wall cloud), 100 (funnel), 112 (rain, wind), 124
  (arrival), 134 (eye begins), 150 (deep eye), 172 (eye ends), 190 (passing), 210 (rope-out), 232 (afterglow).

* `?atmo=a` / `?atmo=b` loads `render/storm_a.js` / `storm_b.js` instead of `render/storm.js` (competing storm implementations during development).
  Pass it through `--params "atmo=a"`.

### Pitfalls we already hit
* Texture sampling inside loops with a variable trip count / non-uniform control flow: use `textureLod(...)` / `texture2DLodEXT`-style explicit-LOD
  fetches (ANGLE/D3D warns X3595 and derivatives are undefined there). Same for anything with `discard` before derivative-using fetches.
* Don't put backticks inside GLSL comments in JS template literals. Don't name GLSL functions `luminance`, `saturate` (macro in three's chunks
  when `<common>` is included), or anything three's ShaderMaterial prefix defines; prefix your own helpers.
* GLSL `smoothstep(a,b,x)` with a>b is undefined → use `sstep`.
* Shader-displaced geometry needs `frustumCulled = false` (or a huge bounding sphere).
* Textures that hold data: `colorSpace = THREE.NoColorSpace`, `generateMipmaps=false` unless you want them.
* `scene` objects render into an HDR float target: write linear radiance (no sRGB conversion in your shader).
* Keep fragment samplers ≤ 12 per material (WebGL2 min guarantee is 16 and the shared block already uses ~11 when you include everything).

---------------------------------------------------------------------------------------------------------

## 10. Definition of done / final report
Your final reply (the only thing the director sees) must be SHORT and contain: files created/changed · public API/uniforms you expose
· what you tested (times/cameras) and the screenshot paths of your best frames · measured cost (shot.py/perf.py numbers, both GPUs if you
can) · known issues / requests for director-owned files (exact diffs). Don't paste code.

---------------------------------------------------------------------------------------------------------

## 11. Round-2 conventions (read this too)

* **Usage-limit hygiene.** Work can be cut off at any moment by the account's usage limit. Therefore: (1) keep ONE short notes file per task in
  `notes/<task>.md` (status, decisions, known issues, next steps; <= 60 lines) and update it after every milestone — a replacement engineer will
  continue from it; (2) never leave the film broken: edit in small steps, re-run an integrated still (`tools/shot.py` WITHOUT `--params mods`) before
  you pause, remove any debug output you put in a shader (use a URL param like `?sa_view=` instead of overwriting gl_FragColor); (3) iterate at
  960x540 and view few images (a contact sheet beats ten single images); (4) don't re-read big files you already know.
* The chosen atmosphere is **src/render/storm.js + storm_glsl.js** (formerly "storm A"; the loser lives in attic/). Other leftovers: attic/.
* Look-dev overrides (URL params, any tool): `?exp=0.7` (exposure multiplier), `?post.bloom=0.05&post.grain=0&post.vignette=0.2&post.contrast=1.1&post.saturation=1.1`
  (any state.post field). The director tuned the global exposure/bloom curves in timeline.js; if something looks milky/hazy the cause is probably the
  atmosphere's haze/in-scattering (storm.js) or your own material, not post.
* `python tools/bench.py --times 8,100,150 --size 1920x1080 --gpu rtx [--params ...]` = blocking whole-frame ms (median) at several film times. Per-pass numbers
  (disjoint timer queries) are only roughly right. Compare with/without your module (`mods=`, `noatmo=1`) to get its cost. Budget: whole film <= ~12 ms at
  1080p 'high' on the RTX (so the storm <= ~4 ms, everything else together <= ~8 ms).
* Test in the INTEGRATED film (all modules, film camera) — an isolated module can look fine and still clash (haze, exposure, z-fighting, shadow seams, popping).
  Useful full-film times: 4, 8, 20, 40, 60, 76, 92, 100, 112, 124, 130, 136, 150, 165, 175, 190, 205, 220, 232.
* Z precision: near 0.2 / far 60000 with a non-reversed depth buffer -> z-fighting beyond a few hundred metres for coplanar things; offset or fade them.

### Load time, shader backends, frame pacing (director notes, end of round 4)
* The volumetric storm march shader costs ~57 s to compile in Chrome's default ANGLE/Direct3D 11 backend (FXC), every launch (no persistent cache); ANGLE-Vulkan needs ~1 s but
  stutters in real time (250 ms stalls even with an empty scene) -> do not recommend it for playback. Mitigation in the app: `storm.js` builds a LITE march shader (no funnel
  media / eye lighting; pixel-identical while no funnel exists, t<62) that is used until the FULL one, compiled in the background via `compileAsync`, is ready (`startFullCompile`);
  `main.js precompileAll()` links all other programs in parallel (KHR_parallel_shader_compile) and warm-up frames use `atmosphere.forceLite`. Cold boot ~53 s (was ~73-90 s).
  Diagnose with `?compstats=1` (per-pass compile times in `__ts.bootLog`), `?sa_full=1` (force the full shader).
* Tools default to ANGLE-Vulkan for stills / bench (`EYE_ANGLE`, tools/_common.py): 5-10 s per still instead of ~90 s. `play_test.py` / `perf.py` / `play.py` use D3D11.
* The render loop caps at ~60-72 fps (`?uncapped=1` removes the cap for perf tools).
* Camera: look-at pans are interpolated in angle space (tracking shots in point space); `key.hold = true` rests the camera on a key; `python tools/camscan.py` prints rates.
* Thunder follows lightning after `thunderDelay(dist)` (timeline.js): 0.3 s (eye) .. 3.1 s (7 km); audio levels in sfx_storm.js `MIX`.

