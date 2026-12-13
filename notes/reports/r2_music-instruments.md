REPORT (music-instruments, round 2)

FILES. Created `src/audio/music_inst.js` (export class Instruments, ~1000 lines) and `notes/music-instruments.md` (status, measured level table, decisions). Test tools are in `out/audio_test/` and nothing under src/ except my file: `run_inst_tests.py` (struck/sustain/rise/vowels tables, functional checks, reverb-tail test), `demo.js` plus `run_demo.py` (a 100 s demo score as a Layer through the real engine offline), `run_rt.py` (live AudioContext smoke test). I edited no shared files.

API (stable, documented in the header block). `new Instruments(engine)`, then `await init()`, `stopAll(t,{keep:[families]})`, `setFamilyLevel`, `setSends`, and `pump(tTo)` at the end of schedule(). All times are film seconds. Every call returns a handle (setLevel, fade, release, stop, retune, setBright, setVowel) and never throws.
- Struck: pluck (piano, harp, pizz), bell (glass, bell, celesta), taiko, timpani, boom, braam, heartbeat, tick, cymbal.
- Sustained: pad, strings (legato, trem, pizz), cello, choir (vowel morph), brass, drone, glassPad, shimmer, air.
- Risers: riser, shepard.
- Sequences (need pump): roll, clock, pulse, arp.
- Events more than 0.25 s late are skipped (struck) or join with a fade-in (sustained), so after a seek the score just re-issues held notes.

VERIFIED (offline, bus level, 44.1 kHz). Pitch error ≤ 3.5 cents; 0 clicks; onset ≤ 2 ms. Energy above 9 kHz ≤ -40 dB, except the noise sources (-22 to -30 dB). Single-note peaks -12 to -17 dBFS; braam -5.7, boom -8, taiko -11. Vowel formant bands behave; stopAll, keep, join, retune, setBright and sequences pass. The demo through the real engine (real reverbs, master chain): -19.6 LUFS, peak -5.2 dBFS, 0 clipped. The live engine path (start, seek, pause/resume) ran with 0 errors.

COST. No GPU. Init ~1.1 s and ~81 MB of buffers. Nodes: 59 persistent; pluck 4; chord voices 13-29; braam 39. Sustained voices render at ~22× realtime, so about 4.5% of one core, before the engine's convolvers.

ISSUES. I could not listen; the timbres are verified by spectra and levels only, so audition piano, harp, choir and braam once. Sub-bass items are inaudible on laptop speakers except through their harmonics (added). A tutti of everything at level 1 is about -3 dBFS, so use level 0.5-0.8 in swells.

REQUESTS. None for director files. music.js must call `inst.pump(b)` at the end of schedule() and `inst.stopAll()` in stop().

PNGs. `d:\Projects\TornadoScene\out\audio_test\demo\spectrogram.png`, `d:\Projects\TornadoScene\out\audio_test\demo\envelope.png`.