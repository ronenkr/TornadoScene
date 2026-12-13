# sfx-storm (storm sound design) - notes

Owner file: `src/audio/sfx_storm.js` (export `StormSfx`, standard Layer interface; `STORM_DSP` exported for the test harness only).
`src/audio/sfx.js` (ambient engineer) already imports it: `new StormSfx(engine)` + init/start/stop/schedule/control.

## Test harness (not part of the film; out/audio_test/)
- `render.html` + `run_render.py`: offline render of ONLY this layer (engine.layerOverrides = {sfx: StormSfx}).
  `python out/audio_test/run_render.py --t0 90 --seconds 50 --step 2 [--mask ring,bed,sub,hush,whine,thunder,debris,eyefx] [--bufs] [--png --name x] [--wav]
   [--gallery "crack0,boom0,...:file"]` -> per-step L/R RMS, peak, 6 band levels (20/60/150/500/2k/6k/16k Hz), LUFS, spectrogram PNGs, buffer gallery PNG.
  ~0.7x realtime (the engine's reverbs dominate).  `--mask` = StormSfx.mask.
- `rt_test.py "118,130,150,176,100,5" 4`: REAL-TIME run of the film page (autostart, seeks, meters, live voice count, console).  Passed: 0 errors.
- Official: `python tools/audio_report.py --seconds 240 --params "audiolayers=real"` (ambient + storm; music not present yet).

## Status
- All four parts implemented and verified numerically; init ~2.5-3 s (yields every 35 ms), ~55 MB of buffers, ~90 persistent nodes + <= ~26 debris / 60 total voices.
- Calibration constants: `MIX`, `RING_DB` at the top of the file.  Roar alone (RMS dBFS): t84 -45, 100 -45, 108 -38, 116 -30, 124 -21,
  128 -17, 132 -15(wall), eye -36 (mostly the 20-60 Hz throb), 176-184 -17, 200 -26, 212 -34, 220 -40, 228 -47, silent after 232.
- Full film, ambient + storm, no music yet (tools/audio_report.py): integrated -19.2 LUFS, peak -2.5 dBFS, LRA 16.9, no clipping / NaN / gaps / warnings.
  Momentary max per 10 s: 0-90 -35..-26, 100 -20.6, 110 -15.6, 120 -12.6, 130 -11.9, eye 140-170 -27..-30, 170 -13.3, 180 -12.7, 190 -14.8, 200 -19, 220 -29, 230 -34.
- Real-time (rt_test.py, real engine, seeks): 0 errors, <= 27 live voices + 24 persistent sources, init ~2.5-3 s.

## Decisions
- Spatial roar = 6 HRTF sources on a ring (radius max(1.2 eyeR, 0.5 width)) rotating with the vortex (angle table from a private timeline state);
  level = table of horizontal distance to the axis (RING_DB) x activity(vmax) x per-source weight 1/sqrt(d^2+55^2) (power-normalised);
  absorption low-pass per source from its own 3D distance; eye: low-pass 400 Hz and -28 dB; pitch (playbackRate) follows vmax (0.8..1.0).
  Panner rolloffFactor = 0 (distance law is ours).
- Immersion bed (stereo, non-spatial) only while the listener is inside the wall (sIn) and not in the eye -> "wall of sound" 126-134.
- Thunder per timeline event at e.thunderT: cg near = sizzle(-0.34 s) + crack + boom + roll + return strokes(e.strokes); mid/far = softer crack, boom head,
  roll + reflection from the opposite side; ic / eye = fizz + 2 spread rolls.  After the storm has passed (state.storm.decay) thunder is softened (-9 dB, darker).
  Hero (amp >= 2.5): tinnitus 6-9 kHz, setDuck(0.72, 3.4 s), 'threshold shift' (our roar is low-passed for ~4 s).
- Debris: 200 ms hash-seeded slots (9 classes), rates from activity / wall immersion / eye amount; cap 60 live voices.
- Eye: thump at tEnter (first eye.amount >= 0.35, ~134.5 s), surge at tExit (~174 s), hush, throb (27.5/36.9/41.2 Hz beating), cathedral send on the ring.
- Physics note for the director: the leading wall is the SSW one and the trailing wall the NNE one, so the roar "returns" at 172-178 from the NNE side
  (nearest ring sources), not from the SSW; the model follows the geometry of state.storm.funnel.

## Known issues / next steps
- Cannot listen: spectral/level balance verified only numerically (bands, gallery).  Candidates for taste: debris density in the wall (6/s), groan tonality,
  far-thunder level (peaks about -15 dBFS at 3-4 km), eye hush level, sub throb (-37 dBFS 20-60 Hz).
- Lightning events at 184 / 192 / 201 s are 84-195 m away (timeline) -> very close cracks during the passing; they are softened by dk only after 205 s.


## DIRECTOR CHANGE (user request: "add thunder sound after lightning")
- timeline.js: e.thunderT = e.t + thunderDelay(e.dist), thunderDelay = 0.18 + 3.0*(1-exp(-dist/2000)) s (was dist/617: 10-12 s late for the 3-7 km flashes of
  Acts I-II, so thunder felt unrelated to the flash). Now every flash is answered 0.3 s (eye crawlers) .. 3.1 s (7 km) later.
- sfx_storm.js MIX.farBoostDb 0 -> 8 dB so the far rumble is clearly audible. Re-measure the mix after any change (opening short-term target -30..-26 LUFS).
