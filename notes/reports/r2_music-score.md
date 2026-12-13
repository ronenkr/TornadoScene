REPORT music-score (round 2)

CREATED: src/audio/music.js (class MusicLayer, standard Layer interface, built on music_inst.js; 337 lines) and notes/music-score.md. No director-owned file was touched; none needs a diff.

WHAT IT IS: a cue-based score (struck / held / range / state cues) driven purely by film time. Everything in your brief is in at the requested times: pastoral opening and title statement, wall, funnel build, 98-123.7 accelerando, silence drop 123.8, BRAAAM 126, eye at 134, hand swell 139-151, unease from 160, tension 170-178, theme 178-190, consoling 190-215, rope-out, last statement, fade.
- Motif D E F# A G. It turns minor in the cellos and the 8th-note ostinato, becomes D E F# A B in glass at 139-170, resolves in the theme (the G becomes the IV chord), then returns as the retrograde and the final statement.
- Seek restarts re-issue the held harmony (attack <= 1.2 s) and the sequences in progress; nothing from before the seek sounds.
- One macro dB curve (MACRO_DB) scales every instrument family, dry and reverb send together.

MEASURED (offline, real engine + real sfx):
- Integrated -17.4 LUFS, peak -1.86 dBFS, LRA 16.1, 0 clipped, no clicks over 240 s.
- Momentary max per 4 s, music + sfx:
  - opening -27.6 to -29.8
  - 116-132 -12.7 to -10.6
  - eye 140-168 -26 to -29
  - theme 176-188 about -11
  - tail -31.5 at 236
- Pitch-class check per block shows the planned harmony at every section.
- Seek restarts at 44, 100, 136, 151, 181 and 210 are within 1-3 dB of a continuous render after 1 s.
- Real-time film test, 7 seeks: 0 engine errors, audio flowing everywhere.
- Integrated still at t=8: no errors.

COST: init about 1.1 s (instrument buffers). The offline music-only render is about 3x faster than real time. Live node count is typically 240-265. Peaks of 300-365 for about 2 s each at 97-103, 117-124, 134-135 and 177-179, mostly lookahead voices that are not yet sounding.

REMAINING ISSUES:
- I cannot listen. Timbre and phrasing are checked only by pitch class, level and spectrogram. Please audition once: motif at 4.3 s, gated-string 16ths 98-123, BRAAAM 126, eye choir 134, theme chord changes at 178, rope-out 206-224.
- Pads, choir and brass glide between chords; strings and the theme are re-bowed instead.
- Reverb tail of the last chord rings for about 1-2 s after the 123.8 drop. It is natural and the hero-strike duck covers it.
- The 404 in the console is the browser favicon request, not a module.

BEST FILES:
- out/audio_test/score/out/spec_fullmusic.png (spectrogram, music only)
- out/audio_test/score/out/env_final_sfx.png (envelope, music + sfx)
- out/audio_test/score/out/render_final_music.wav (music-only mix for a listening session)
- Harness: out/audio_test/score/run_score.py