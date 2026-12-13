sfx-storm report (round 2)

FILES: created src/audio/sfx_storm.js (StormSfx, standard Layer interface; sfx.js already loads it) and notes/sfx-storm.md. Scratch test tools (not film code) are in out/audio_test/. I edited no director-owned files.

WHAT IT DOES
- Thunder: one sound per timeline.events entry at e.thunderT, HRTF-spatialised at the bolt.
  - Near cg: sizzle, crack with low-pass sweep, saturated sub boom, rolling tail, and return strokes from e.strokes.
  - Far: soft low rolls with distance-dependent absorption, random offsets, and a reflection from the opposite side.
  - ic and eye events: fizz plus rumble.
  - The t=123.8 hero strike adds 6-9 kHz tinnitus (about 3 s), setDuck(0.72, 3.4 s) and a temporary-threshold-shift low-pass on our own roar.
  - Thunder softens after the storm has passed.
- Tornado: 6 decorrelated HRTF sources on a ring around funnel.pos, rotating with the vortex.
  - Level follows distance times vmax; pitch follows vmax (0.8 to 1.0).
  - A non-spatial "wall" bed is on only while the listener is inside the wall (about 126-134).
  - Sub-bass pressure, and a rope whine from t>196.
- Eye: ring muffled to 400 Hz and 28 dB down, hush, 27-41 Hz throb, eardrum thump at entry (~134.5 s) and surge at exit (~174 s), cathedral send, creaks, fizz.
- Debris: deterministic 200 ms slots (crashes, snaps, rattles, moving whooshes, tree rips, far crashes, creaks, groans).

MEASURED
- tools/audio_report.py, real layers (ambient + storm, music missing): integrated -19.2 LUFS, peak -2.5 dBFS, LRA 16.9, no clipping, NaN, gaps or warnings.
- Momentary max per 10 s: 120-140 about -12 LUFS, eye -27 to -30, 180 about -12.7, 230 about -34.
- Roar alone: t100 -45, t116 -30, t128 -17 dBFS RMS, eye -36, near silent after 232.
- Init is 2.5-3 s with yielding, about 55 MB of buffers. Real-time run with seeks: 0 errors, at most 27 live voices plus 24 persistent sources. Offline layer cost is about 14% of one core.
- Integrated still at t=130 is clean.

ISSUES
- I cannot listen. Balance was verified only by bands and spectrograms; groan tonality, debris density (about 6/s in the wall) and far-thunder level are taste calls.
- The roar plus ambient already reaches about -12 LUFS at 120-140 and 176-190, so the music needs headroom there.
- Geometry: the roar returns at 172-178 from the NNE (trailing wall), not the SSW as the brief says, because I followed funnel.pos.
- The cg strikes at 184, 192 and 201 s are only 84-195 m away in the timeline, so they are very loud. If you want the hero to stay unique, move their `rel` offsets farther out. No other requests.

PNGs
- out/audio_test/full3/spectrogram.png (whole film)
- out/audio_test/gal_a.png (synthesised buffer spectrograms)
- out/shots/sfx-storm/int_t130.png (integrated still)