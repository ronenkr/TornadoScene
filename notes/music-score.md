# music-score (round 2) - status notes

Owner file: `src/audio/music.js` (export `MusicLayer`, standard Layer interface; builds `Instruments` from `music_inst.js`). Scratch harness (NOT part of the film): `out/audio_test/score/`.

## Design (see the header comment of music.js)
* Motif = D E F# A G (degrees 1 2 3 5 4; a question that ends on the unresolved 4th). Pastoral (piano/harp, 0-46) -> minor D E F A G (cellos, then a pizzicato OSTINATO cycling it as 8ths,
  Phrygian Eb from the pendant at 76) -> transcendent D E F# A B (glass bells, high piano, 139-170) -> resolved theme 178-190 (G becomes the IV chord, line walks G F# E D) ->
  consoling = retrograde G A F# E D (cello + piano 190-215) -> last statement = the whole theme, softly (224-236). The sfx church bell is F#3 (185 Hz): in key.
* Harmony: D pedal (D+A drone) -> Dm / Bb / Gm / A (build, dominant pedal on A 116-123.7) -> silence 123.8 -> tonic BRAAAM 126 (D1..Ab3 tritone) -> eye D add9 -> Dmaj9 ->
  A7b9 tension 170-178 -> D major release 178 -> consoling -> lydian IV chord (G B D F# A C#) in the rope-out -> D add9.
* Score = sorted cue list (S struck / H held voice / Q range-sequence / X state). `start(t)` re-issues held voices (attack <= 1.2 s), sequences in progress and X state; nothing
  from before t sounds. `schedule(a,b)` fires cues in [a,b) + `inst.pump(b)`. No per-frame control needed (pure function of film time; state.audio is not needed).
* Node economy: ONE voice per layer that `retune`s (glides) at chord changes (`morph`: pads, choir, brass, low tremolo) or is re-bowed (`rebow`: level dip, pitch jump under it: strings,
  theme). `inst.liveNodes` counts the lookahead voices of fast sequences (rolls/pulses/ostinati, created up to 1.2 s early but silent until their start), so it over-reports:
  typical 240-265, peaks 300-365 for ~2 s at 97-103, 117-124, 134-135, 177-179 (all transitions). Idle not-yet-started voices cost nothing in Chrome.
* Mix: `MACRO_DB` (dB over film time) is applied to the dry AND wet gain of every instrument family (so reverb sends scale too). Per-cue `level`s hold the internal balance.
* Silence drops: X cues at 123.8 and 134.0 call `inst.pump(t); inst.stopAll(t)` (not on replay). Reverb tails of the last chord ring on (natural, ~-11 dB per s).

## Measured (offline, real engine + real sfx, 44.1 kHz): integrated -17.4 LUFS, peak -1.86 dBFS, LRA 16.1, 0 clipped, L/R corr 0.47. Music alone: -19.2 LUFS, peak -2.9 (fresh WAV: out/audio_test/score/out/render_final_music.wav).
Momentary max per 4 s, music+sfx: opening 4-16 -27.6/-28.2/-29.8 | 60 -20.9 | 96 -14.1 | 116-132 -12.7..-10.6 | eye 140-168 -28..-26 (sfx alone -30..-27) | 172 -15.2 |
176-188 -11.6..-11.2 | 196-204 -17.8..-19.7 | 208-220 -23.4..-21.6 | 228-236 -28.5..-31.5.  Seek restarts (44, 100, 136, 151, 181, 210): within 1-3 dB of the continuous render after 1 s.
Click detector (10 ms diff-RMS jump >= 12 dB): 0 candidates over the whole film. Real-time film (rt_test.py, 7 seeks): 0 engine errors. init ~1.1 s (buffers of music_inst).

## Test tools
* `python out/audio_test/score/run_score.py --t0 0 --seconds 62 [--sfx] [--nomusic] [--block 5] [--detail 120:128] [--nodes ..] [--clicks] [--nochroma] [--wav]` : renders the REAL MusicLayer
  through the REAL engine offline (reverbs + master chain): loudness table, per-block key / pitch-class / band table, node stats, console. `run_seek.py A B S` = fresh start at B vs continuous from A.
* Chroma check = `window.__chroma` in score.js (Krumhansl key guess + top pitch classes per block; Dmaj9 reads as F# minor etc., read the pc list not the key name).

## Known issues / next
* Cannot listen: timbre/phrasing verified only by pitch classes, levels, spectrogram. Audition once: the motif entry (4.3 s), the cello minor motif (48 s), the gated-string 16ths (98-123),
  the BRAAAM (126), the eye choir (134), the theme (178: strings + choir re-bowed, check the chord changes do not sound like stabs), the rope-out arpeggios (206-224).
* Pads/choir glide between chords (retune) - if a glide sounds too synthetic, raise `glide` less / switch that track to `rebow`.
* Taste knobs: `MACRO_DB` (top of music.js), per-cue `level`/`lvl` arrays, `send` multipliers (reverb), tempo `beatGrid(98,123.7,92,140)`.
