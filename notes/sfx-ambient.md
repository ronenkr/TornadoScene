# sfx-ambient (ambient sound design) - status notes

Files (mine): src/audio/sfx.js (composite: AmbientSfx + optional StormSfx, each call in try/catch), src/audio/sfx_amb.js (AmbientSfx),
src/audio/sfx_amb_dsp.js (pure buffer synthesis; extra helper file, no Web Audio graph).

## Architecture
* init(): samples the timeline into a table (private createState, 0.25 s: wind (eye-suppressed), rain, far, eye, birds, bell, mill, decay,
  run-off reservoir `res`) used ONLY for lookahead (discrete events, reservoirs).  Beds use the LIVE state in control() (~25 Hz).
* Beds (looping sources created in start(); gains from dB tables WIND_DB / RAIN_DB at the top of sfx_amb.js = the place to tune the mix):
  wind = low / body / roar / rustle x2 / hiss + 3 aeolian howl resonators (f = 36 v m/s), rain = hiss / patter / big + far curtain + far
  roofs (HRTF at the village) + ditch burble, crickets A/B/C, eye dust/air, night tone, foley at the subject (cloth, flap, breath, swish),
  windmill whoosh (LFO = 4 sails x state.windmillSpeed), siren (2 saws, 70-118 s, gate cut at 118.0 by a scheduled event).
* Discrete events: ONE precomputed sorted list (`_buildEvents`), delivered once per start() by schedule() (pointer by bisection).
  Types: bird, swallow, flutter, alarm, dog, bell, creak, boot, breath, cloth, drip, frog, snap (far-wall gust 173.4), sirenCut.
  Event gains are specified as dBFS PEAK at the listener (`_gFor` divides out the panner's distance gain g0).
* Effective wind: v = state.wind.speed * (1+swell) * (1 - 0.95*eye.amount) * gust(t).  NB state.wind.speed itself never drops in the eye.
  gust(t) = deterministic value noise (8.5 s / 2.9 s / 0.85 s) scaled by state.wind.gust / turb.
* Placed sources (HRTF, `_placed`): church bell, windmill, siren + far roofs (village), dog (barn), 3 songbird spots, subject foley/feet/head,
  and the fleeing flock = one emitter moving along FLOCK_PATH (NNE -> over the subject at ~64 s -> SSW, gone by 100 s) driven in control().
* Ground-level sounds (crickets, dust, drips, frogs, wheat rustle) thin out with camera height (grd); everything dies away by -12 dB over 214-238.
* Debug: `globalThis.__AMB_SOLO='wind,rain'` before init renders only those groups (wind rain crick eye foley mill siren birds bell dog drip frog).

## Verification tools (scratchpad, not in repo): amb_test.py (offline render of AmbientSfx alone via AudioEngine.layerOverrides, per-block
LUFS + band table, `--groups a,b --windows t0:sec,..` per-group solo levels, `--clicks`, `--png` spectrograms), live_test.py (real-time path:
autostart, seek, pause/resume, meters).  Official: python tools/audio_report.py --seconds 240.

## Mix state (my layer alone, momentary LUFS max per 10 s): opening -35, 60 -32, 80 -26, 100 -21, 110-130 -17, eye -43..-49,
170-190 -21/-19 (snap + swell), 200 -26, 210 -33, 220-240 -39 (tolling bell) ; integrated -24.6, peak -5.9.
Official tools/audio_report.py (my layer + sfx_storm.js, no music.js yet): integrated -19.2 LUFS, peak -2.5 dBFS, LRA 16.9, no clipping / NaN.
Restart at t=100 vs continuous: same levels (+-0.3 LU).  Real-time: seeks/pause OK, no console warnings, engine.stats.errors = 0.

## Known issues / next steps
* Cannot listen: balance verified numerically only.  Taste knobs: cricket level (cA/cB/cC), siren lvl, frantic bell (-44+14 b^0.8 dB), foley.
* sfx_storm.js is much louder than my layer in the eye / passing (-28 / -18 LUFS vs my -45 / -26): its call.
* init costs ~2.2 s at 44.1 kHz (buffer synthesis, yields between jobs); ~100 MB of AudioBuffers; ~165 live nodes.
* Click scan of the whole film: only the intentional drip transients in the eye are flagged.
