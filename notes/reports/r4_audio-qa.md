AUDIO-QA REPORT (round 4)

CRITICAL FIND + FIX. The real-time audio could not keep up. Chrome playbackStats showed 20-43 % underrun in film 100-150 s and the audio clock ran at 0.5-0.9x, so the film (which follows the audio clock) played in slow motion with dropouts. Cause: control() wrote setTargetAtTime / ramps every tick, which kept every PannerNode, BiquadFilter and convolver on the per-sample path and stopped silence propagation. The new AudioEngine.smoothParam (JS one-pole plus instant setValueAtTime steps) now drives the listener, film fade, AmbientSfx._set, StormSfx._ctl and the music macro.
Measured, offline CPU cost (1.0 = one core): t=20 0.92 to 0.45; 112 1.41 to 0.58; 150 1.11 to 0.49; worst now 170-190 at 0.70. Real time: engine alone 100-208 s is 1.000x with 0 underruns (was 0.84x, 43 %); whole film with rAF capped at 60 Hz is 0.998x with 0.32 % underrun (was 0.91x, 20 %).

Other changes
- Seeks froze frames ~100 ms because 4 convolvers were rebuilt. A pre-built spare is now swapped in (mean 24 ms, was 100 ms).
- Thunder after t=178 now rolls (~1.6x farther, crack -6 dB, boom/roll +2 dB, no sizzle).
- QA URL hooks: ?audiolayers=music|sfx, ?sfxsub=, ?stormonly=, ?stormskip=, ?ambsolo=.

Verified
- 6 play_test starts: audio running, no audio errors.
- 30-seek stress, pause, mute, hidden tab, replay: 0 engine errors, no node leak (380-580 live, flat).
- No clicks at the 11 cuts; A/V offset drift 0.36 ms over 150 s.
- Final mix: -17.36 LUFS, true peak -2.03 dBTP, all programme targets met.
- Suspended context, then a click, recovers audio in sync.

Remaining risks
- Headroom on a CPU ~2x slower than this one is thin in 170-190 (levers in notes).
- The real autoplay-block path could not be reproduced headless (sticky activation); it was simulated with suspend().
- Early far thunder is now audible (+2.6 dB at 21 s).

DIRECTOR DIFF (src/main.js line 180, showEnd()): REPLAY throws a TypeError at film end because the overlay element is `begin`, not `beginBtn`.
- overlay.el.beginBtn.textContent = 'REPLAY';
+ overlay.el.begin.textContent = 'REPLAY';

Files
- out/audio/the-eye_mix.wav (also the-eye_music.wav, the-eye_sfx.wav)
- out/film/r4_audio_before_spectrogram.png and r4_audio_after_spectrogram.png (envelopes alongside)
- notes/audio-qa.md (tools in out/audio_test/qa/)