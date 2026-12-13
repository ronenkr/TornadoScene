# notes/

Per-area status notes written by the engineers who built THE EYE (each lists state, decisions, debug tools and open issues), plus:
* `director-status.md` - the director's defect list at the start of round 4 (mostly resolved; see ARCHITECTURE.md section 11 + the end-of-round-4 notes).
* `reports/` - the final reports of every engineer for rounds 2 and 4 (`r2_*.md`, `r4_*.md`).
* area notes: storm-sky, storm-vortex, terrain, wheat, subject, village, trees, props-debris, lightning-rain, birds-particles, world-qa, sfx-ambient, sfx-storm,
  music-instruments, music-score, audio-qa.

Known remaining items (honest list): the face of the subject is still stylised up close; the eye walls are soft lobes rather than a crisp coliseum; the 'passing' shot at
t=186-198 is mostly dust and rain streaks; real 3D lodged wheat never appears on camera (only painted/shell crop shows the swath); nobody has *listened* to the audio
(it is verified numerically: integrated -17.4 LUFS, peak -2 dBTP, no clipping); first start needs ~1 min of shader compilation in Chrome's default backend.
