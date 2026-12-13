# THE EYE

*a bystander · a storm* — a ~4-minute, fully procedural, real-time cinematic. A golden-hour village among wheat fields; a lone
figure on a knoll watches a monstrous supercell and its tornado come in, is swallowed by the calm of the **eye**, and watches the
storm pass on. Everything — picture and sound — is generated in code (three.js r187 + Web Audio). No video, no images, no samples.

## Watch it

* **Easiest:** double-click `play.bat` — opens the film in its own Chrome / Edge window (builds `dist/the-eye.html` first if needed).
* **No launcher:** open `dist/the-eye.html` (one self-contained file, works offline) in Chrome or Edge. If it is missing or stale: `python tools/pack.py`.
* **Dev server:** `python tools/serve.py --open` serves the project at http://127.0.0.1:8765/ .

**The first start takes about a minute** ("Compiling shaders for your GPU"): Chrome's default Direct3D 11 backend compiles the volumetric storm shader on every
launch (it is not cached); the funnel part of it keeps compiling in the background during the first seconds of the film. Then press **BEGIN**
(headphones recommended), **F** for fullscreen. On a hybrid-graphics laptop set Chrome to *High performance* in *Windows Settings → System → Display →
Graphics* (`play.bat` already asks for the discrete GPU). Needs WebGL2 and a real GPU (it runs 4–10 ms/frame at 1080p on an RTX 5080 laptop and ~45 fps at
1024×576 on an Intel iGPU; the resolution adapts automatically).

| key | action |
|---|---|
| Space | pause / resume |
| ← / → | seek −10 s / +10 s (click the thin bar at the bottom to seek anywhere) |
| F | fullscreen |
| M | mute |
| Q | cycle quality (low · med · high · ultra); the default adapts the resolution automatically |
| D | debug overlay |

The picture is a pure function of film time (and so is the sound), so seeking anywhere is exact.

## Structure of the film (240 s)

| time | act |
|---|---|
| 0:00 – 0:46 | **I · calm.** Golden light, wheat, a village, a distant 12 km tower of cloud. The reveal of the bystander. |
| 0:46 – 2:06 | **II · the wall.** Birds flee, wind rises, lights come on in the village; a funnel forms (1:16), touches down (1:37), grows into a wedge; hail-green gloom, rain, lightning. |
| 2:06 – 2:58 | **III · the eye.** The wall passes; then total calm: a hollow rotating coliseum of cloud, a patch of blue and gold above, debris circling. The hand rises. |
| 2:58 – 4:00 | **IV · the passing.** The far wall goes by, the tornado thins to a rope, a rainbow, fireflies, stars; the swath of flattened crop with one untouched corridor. |

## For developers

* `ARCHITECTURE.md` is the contract between modules (units, the shared `state` object, shared uniforms and GLSL, the render pipeline, budgets, tools, pitfalls).
* `src/core` timeline + camera shots + state, `src/render` pipeline / atmosphere (volumetric storm) / post, `src/world` modules (terrain, wheat, village, trees, props,
  subject, birds, particles, rain, lightning, debris), `src/audio` engine + ambient/storm sound design + score.
* `tools/` (Python + Playwright + system Chrome; no Node): `shot.py` (one deterministic frame), `filmstrip.py` (contact sheet), `bench.py` (frame cost),
  `play_test.py` (real-time playback incl. audio), `camscan.py` (camera speed check), `play.py` (launcher), `audio_report.py` (offline audio render + loudness/spectrogram), `pack.py` (single-file build),
  `fetch_deps.py` (vendors three.js), `transcript_tail.py` (hand-over aid). Run `python tools/<tool>.py --help`.
* Tool tip: stills / bench default to ANGLE-Vulkan (`EYE_ANGLE=vulkan`, 5 s instead of 90 s per frame because it compiles the storm shader ~50x faster); it stutters
  in real time, so `play_test.py` / `play.py` use the default D3D11. Set `EYE_ANGLE=d3d11` to test the default-browser path.
* URL parameters: `?q=low|med|high|ultra`, `?t=<film seconds>`, `?debug=1`, `?exp=0.8`, `?post.bloom=0.1`, `?noaudio=1`, `?mods=wheat,terrain`, `?nowarm=1`.
* `notes/` — per-area status notes and the round reports of the engineers who built it.
