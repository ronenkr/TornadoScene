# audio-qa (round 4) - state notes

Owner: src/audio/*.js + this note.  Scratch tools (not part of the film): out/audio_test/qa/ (see "Tools").  Nobody can listen: all numbers are measured.

## FOUND + FIXED (real-time path)
1. **Audio thread overload** (the big one).  Real-time AudioContext clock ran at 0.5-0.9x wall time in the dense part (film 100-150 s), Chrome `playbackStats`
   reported 20-43 % of the time in underrun, the film followed the audio clock = slow motion + dropouts.  Offline cost (rt_cost.py, 1.0 = one full core):
   t=20 **0.92**, t=112 **1.41**, t=150 **1.11**, t=184 0.87.  Root cause: control() wrote `setTargetAtTime` / `linearRamp` to listener, gains, filters, panner positions
   every tick -> every AudioParam permanently "sample-accurate": each BiquadFilter recomputes coefficients per sample, each PannerNode (19 persistent HRTF + voices)
   does trig per frame, and a GainNode with automated gain never flags silence -> HRTF panners / convolvers behind a muted gain crunch zeros (6 silent storm ring chains alone = 0.23 core).
   Fix: `AudioEngine.smoothParam(param, target, tau, snap)` = JS one-pole + instant `setValueAtTime` steps, nothing written once settled.  Used by: listener (engine),
   film fade (engine), AmbientSfx._set, StormSfx._ctl (G / P), music macro (steps every 0.1 s only where it changes).
   Offline cost after (1.0 = one core): t=20 0.45, 112-132 0.58, 124-144 0.58, 150-170 0.49, **170-190 0.70 (worst: exit surge + theme + thunder)**.
   Real time (rt_load.py, this machine, shared with other jobs): audio engine alone t=100-208: clock 1.000x, 0 underruns (was 0.84x, 43 %); whole film with rAF capped at 60 Hz:
   0.998x, 0.32 % underrun (was 0.91x, 20 %); uncapped 250 fps headless film (sync test): 6.9 % (was 45 %).  Headroom on a 2x slower CPU is thin in 170-190: next levers =
   equalpower panning for debris / secondary thunder voices (HRTF costs ~10x), fewer music voices in the theme, an underrun governor (ctx.playbackStats) that disconnects the cathedral / hall sends.
   RULE for new code: never leave an AudioParam under a running setTarget / ramp for long; use engine.smoothParam for anything written from control().
2. Seeks froze the picture ~100-150 ms (`_flushReverbs` re-created 4 ConvolverNodes: IR partition FFTs).  Now a pre-built never-fed spare is swapped in and the spares are
   rebuilt one per 140 ms in idle time (sync fallback if a spare is missing).
3. Thunder after the eye (t>=178, strikes SSW 446-1093 m): treated as ~1.6x farther, crack -6 dB, boom / roll +2 dB, no sizzle, softer duck: rolls instead of cracks (`rl` in StormSfx._thunder).
4. REPLAY: for the director (main.js, not mine): `showEnd()` uses `overlay.el.beginBtn` but overlay.js names it `el.begin` -> TypeError at the end of the film, REPLAY never wired.

## QA hooks (URL params, harmless in the film)
`?audiolayers=music|sfx` (engine) `?sfxsub=amb|storm` (sfx.js) `?stormonly=thunder,ring,..` `?stormskip=ring,bed,hush,sub,whine` (sfx_storm) `?ambsolo=eye,wind,..` (sfx_amb).

## Verified
* play_test.py at t=0/55/95/120/170/215 (40 s each): audio running, ctx running, no audio console message; hitches only at film start (<= 90 ms) and in runs disturbed by other jobs.
* Seek stress (30 random + rapid + pause / resume / seek while paused + mute (+ seek while muted) + hidden / shown tab + end / replay): 0 engine errors, node accounting created-destroyed = live
  (376-581 live, no growth), bed sources constant (28 amb / 24 storm), level vs continuous offline within 3 dB after 1 s except fade-in (t<4) and a thunder roll in progress at the seek (by design).
* FINAL offline mix (out/audio/the-eye_mix.wav, 16-bit 44.1 kHz; stems the-eye_music.wav / the-eye_sfx.wav): integrated -17.36 LUFS, true peak -2.03 dBTP, sample peak -2.10, LRA 15.7, 0 clipped, no gaps / NaN.
  Short-term (3 s) LUFS: 8-16 s -30.4..-31.1 | 124-132 -12.4..-11.4 | eye 140-172 -27..-31 | 180-188 -11.2..-11.6 | 232-236 -31 | 240 -44 (faded).  Octave bands: 2-4 kHz never above the 500 Hz-1 kHz bands (no harshness),
  31-125 Hz carries the wedge (-18..-23 dB at 126-134), opening 31 Hz -61 dB (clean).  Per-second loudness before/after the fixes: median |delta| 0.1 dB, max +2.6 dB (21 s: early far thunder now audible, as designed).
* Real-time recovery (rt_recover.py): context suspended -> film continues on the wall clock -> first click -> audio back in sync (film advance 5.33 s vs 5.51 s wall), no errors.
* A/V clock: film/audio offset drift 0.36 ms over 150 s (rt_qa sync); audio clock = film master (picture follows heard time, 20 ms video latency); outputLatency 48 ms, baseLatency 20 ms, sr 48 kHz.
* No clicks at the 11 camera cuts (1 ms diff-rms within +-40 ms never > +7.7 dB over the median, <= +3.5 dB over p99).  Listener snaps only on real cuts (dist > 3 m / turn > 32 deg).
* Mix balance (decided: keep): eye = low rumble (storm, < 250 Hz) under choir / glass (music 0.5-2 kHz), ambience -45 LUFS but its drips sit above the 2-4 kHz floor; afterglow ambience -40 vs music -29.

## Knobs
engine.js: LOOKAHEAD / SCHED_MS / CONTROL_MS / START_LEAD, CHAIN (glue, limiter, clip), SPACES (reverbs), `?avsync=<ms>`, listener smoothing 0.05 / 0.14 s, cut snap (3 m, dot 0.85).
sfx_storm.js: MIX, RING_DB, rolling-thunder `rl` (178-186 s, x1.6 distance, crackK 0.5, rollK 1.25).  sfx_amb.js: WIND_DB, RAIN_DB, endDb, event dB.  music.js: MACRO_DB.

## Tools (out/audio_test/qa/)
rt_qa.py seeks|begin|sync [--light] (CDP node counts, meters, seeks...)  rt_load.py baseline|audio|film (clock rate + playbackStats underruns)  rt_cost.py (offline CPU cost of a window / layer)
an.py bands|lufs|tp|clicks|cuts <wav>  render_win.py (fast window render + level table)  check_import.py (syntax check, no Node)  render_stems.sh (full + stems)  run_*.sh batches.
Headless Chrome starts with sticky user activation (AudioContext runs): rt_qa_extra.open_no_activation() navigates from about:blank to test the real autoplay policy.
