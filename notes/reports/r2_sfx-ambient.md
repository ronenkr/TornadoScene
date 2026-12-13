REPORT sfx-ambient (round 2)

FILES (all new, mine): src/audio/sfx.js (SfxLayer composite: AmbientSfx + optional StormSfx, every call in try/catch, per-sublayer progress slice), src/audio/sfx_amb.js (AmbientSfx), src/audio/sfx_amb_dsp.js (extra helper: pure buffer synthesis), notes/sfx-ambient.md. No director-owned file or engine edit; none requested.

WHAT IT DOES: pre-rendered loops + live-state control (~25 Hz) for wind (low/body/roar/rustle/hiss + 3 aeolian howl resonators, deterministic gusts, dead calm in the eye derived from eye.amount, since state.wind.speed never drops there), rain (hiss/patter/big drops/far curtain/far roofs/ditch run-off), crickets (gated by wind, rain, eye, decay), eye dust/air, night tone, bystander foley, windmill, siren 70-118 s (abrupt cut at 118.0), church bell (vespers, frantic 100-125, faint strokes in the eye, tolling 226-234), dog, songbirds, swallow fly-bys at the hero skims, flock panic on a moving HRTF path, gust snap 173.4, drips, frogs, lone bird 226 s. One precomputed event list, delivered once per start(); HRTF for placed sources.

VERIFIED (numerically only; I cannot listen): offline renders (per-group solo, band tables, click scan, spectrograms); restart at t=100 matches continuous play within 0.3 LU; real-time autostart/seek/pause/resume: engine errors 0, no warnings. Mix (my layer alone, momentary LUFS): opening -35, 80 -26, arrival -17, eye -45, swell -19, 210 -33, end -39; integrated -24.6. Official audio_report (with sfx_storm.js, no music yet): -19.2 LUFS integrated, peak -2.5 dBFS, LRA 16.9, no clipping/NaN.

COST: no GPU. Init ~2.2 s at 44.1 kHz (yields between jobs), ~100 MB AudioBuffers, ~165 persistent nodes (12 HRTF panners, mostly idle).

REMAINING / FYI: (1) taste knobs are the dB tables WIND_DB/RAIN_DB and per-event dB at the top of sfx_amb.js; (2) sfx_storm.js is far louder than the ambience in the eye/passing (about -28/-18 LUFS vs my -45/-26), their call; (3) the 404 console line is not audio (favicon / music.js missing); (4) debug hook globalThis.__AMB_SOLO (solo groups) is documented in the notes.

BEST IMAGES: out/audio/sfx-ambient/spectrogram.png, out/audio/sfx-ambient/envelope.png, out/shots/sfx-ambient/spec/s_siren-bell_96.png (siren wail + cut at 118, bell strokes).