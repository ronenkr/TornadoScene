# music-instruments (round 2) - status notes

Owner file: `src/audio/music_inst.js` (export class `Instruments`) + this note.  The API is documented in the block comment at the top of the
file (stable; the score engineer writes `src/audio/music.js` against it).  Scratch/test layer lives in `out/audio_test/` (NOT in src).

## Status (FINAL: all instruments done, calibrated, verified offline + real-time through the real engine)
* Init: ~1.1 s on the RTX laptop (102 buffers, ~81 MB: piano 26, harp 26, pizz 13, glass 7 stereo, bell 7, celesta 9, taiko 3, timpani 4, boom, heart x2, tick x2, noise x2). `new Instruments(engine,{lite:true})` thins the grids.
* Live node cost (measured): pluck 4 (+1 with dur / send!=1), bell 4, taiko 3, heartbeat 6, tick 3, boom 3, braam 39, cymbal 20, pad 13-18, strings 16-27, cello 18,
  choir 24-29, brass 19, drone 15, glassPad/shimmer 21-22, air 10, riser 7, shepard 19.  Persistent graph: 59 nodes.  Never above ~240 even with EVERY sustained voice at once.
* Everything deterministic: hash(film time, note) for jitter, seeded buffers.  No timers, no Math.random.  stopAll() + late-join (seek) verified.

## Level table (peak dBFS of the louder channel at the MUSIC BUS, before the master chain; level=1 / default vel; 44.1 kHz offline)
| instrument | peak | rms400 | note |
|---|---|---|---|
| pluck piano vel1 (m38..86) | -12 .. -16 | -27 .. -31 | vel .3 = -28 |
| pluck harp vel.9 | -14 .. -16.5 | -24 .. -29 | |
| pluck pizz vel.9 | -15 .. -16.5 | -31 | chord of 3: scaled 1/sqrt(N) |
| bell glass / bell / celesta vel.8 | -16 .. -18 | -25 .. -28 | glass is stereo (corr .1-.5) |
| taiko vel1 / timpani vel.9 | -11 / -12.5 | -29 / -26 | roll hits x0.8, accent x1 |
| boom / braam / heartbeat v1 / tick v1 | -8 / -5.6 / -14 / -24 | -17 / -15 / -24 / -44 | braam includes its own boom |
| cymbal swell / crash | -19.4 / -20 | -32 | centroid 4.8 kHz, 0.6 % energy > 9 kHz |
| pad (1 note / 4-chord) | -16.6 / -20.8 | -30 / -33 | corr .67-.77 |
| strings legato / trem / pizz chord | -17.5 / -17 / ~-14 | -27.5 / -31 | corr .7-.85 |
| cello (solo) | -16 (m45) / -13.5 (m57) | -24 / -21 | vibrato 20 cents delayed |
| choir ah (1 note / 4 chord) | -17.5 / -14.5 | -29 / -28 | vowels equalised in rms; corr .65 |
| brass 38 / 38+45 | -17.6 / -16.5 | -25 | |
| drone 26 | -24 | -26.5 | strong sub: use setLevel from state; harmonics 2-4 added so laptops hear it |
| glassPad (1 / 3 notes) / shimmer / air | -17 / -15 / -22 / -20..-22 | -25 / -31 / -33 | glass pads now have their own chorus family `shim` (corr .6-.7) |
| riser (6 s) / shepard (12 s) | -16 / -16 | -27 / -24 | |
Full "tutti" with EVERY instrument at level 1 at once peaked at about -3 dBFS (before master); a realistic tutti (6-8 voices) lands near -6.
Pitch accuracy: all FFT-peak/centroid errors <= 3.5 cents (detune stacks +-10 cents are symmetric; vibrato smears the peak).  Clicks: 0 everywhere.
Spectral: energy above 9 kHz <= -40 dB except noise sources (cymbal -22, riser -23, air breath -23, ticks -30).

## Test tools (all in out/audio_test/)
* `python out/audio_test/run_inst_tests.py struck sustain rise vowels` tables; `stopAll join handles seq nodes stress fam:<family> wet` functional checks.
* `python out/audio_test/run_demo.py --seconds 100 [--t0 40]` = demo score layer (demo.js) through the REAL AudioEngine offline (reverbs+master) -> spectrogram/envelope PNG + LUFS table.
  The demo (D motif D F A G E, ~100 s) is also the usage example for Layer.start/schedule/pump/stop.

## Decisions / gotchas
* Times are FILM seconds. Late events (> 0.25 s) are skipped (struck) or JOIN with remaining dur + fade-in (sustained).  Sequences (roll/clock/pulse/arp) need `inst.pump(tTo)` at the end of schedule().
* Families (setFamilyLevel/setSends): pluck pad strings choir glass shim brass drone perc riser air; shared stereo chorus feeds pad/strings/choir/shim/brass.
* Pitch shifting by playbackRate only +-1..3 semitones from the nearest buffer; bells/glass use sparse grids (+-3 st).
* Riser 'cut' ends with a 30 ms ramp (a hard step was a broadband click in the spectrogram).

* Real-time smoke test (out/audio_test/run_rt.py): live AudioContext 48 kHz through the real engine: start at 30, seek 60, pause/resume, seek 5: audio flows (music bus -13..-16 dBFS), 0 engine errors, 0 late skips.
* Offline demo (100 s, real reverbs + master chain): integrated -19.5 LUFS, peak -4.5 dBFS, 0 clipped, LRA 12 LU; start-of-film short-term -28..-25 LUFS with vel .5-.7 piano.
* stopAll(t,{keep:['perc','brass']}) = silence drop that spares the BRAAAM (voices+sequences verified).
* A play call that throws is swallowed (console.warn once) and its half-built voice is disposed.

## Known issues / next
* Cannot listen: timbres are verified by spectra / pitch / levels / formant bands only; audition piano, harp, choir and the braam once on real speakers.
* Sub-bass items (drone, boom, braam, heartbeat, taiko) put most energy below 80 Hz: inaudible on laptop speakers except through their harmonics (added).
* A tutti of EVERYTHING at level 1 is ~ -3 dBFS before the master chain: use `level` 0.5-0.8 for layers in the big swells.
* The extreme all-sustained-voices test reaches ~240 live nodes incl. 59 persistent; typical scores will use 100-150.
