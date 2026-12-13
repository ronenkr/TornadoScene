# birds-particles (round 2) - notes
Files: src/world/birds.js, src/world/particles.js (NEW). Dev helper: notes/birds-particles_ms.py (many integrated stills in ONE page
session, camera override, per-item JS, contact sheet; see its docstring). Shots in out/shots/birds, out/shots/particles.

## Status
- birds.js: removed leftover magenta debug line (DBGMARK). Body (closed lathe) now draws near side only (gl_FrontFacing) -> fixes the
  zebra/white-dash artefact (no depth buffer in overlay => triangle order showed far-side belly). Route flocks, geese and the 4 hero swallow
  skims are now ANCHORED TO THE FILM CAMERAS (camFrame(t) reads the real timeline): tables FLOCKS/VEES/HEROES (tp = pass time, dist/lat/alt
  relative to the camera). Starlings drawn 0.8 m span (the film's DOF erases anything smaller), crows lower (4-11 m) near the knoll.
- particles.js: 5 instanced kinds (0 motes, 1 gnats, 2 chaff/straw/leaves, 3 eye dust, 4 fireflies), all hashed + periodic volumes around the
  camera, drawn in ctx.overlay (premultiplied blend, manual depth test). Activity curves in update(). Scales with ctx.quality.density.

## Decisions / findings
- The film's DOF blurs overlay pixels by the CoC of the SCENE depth behind them (sky = max blur). Sub-pixel specks vanish => particles use
  min-pixel sizing with energy compensation and a high gain (motes gain 7 / eye dust 16); birds use bigger spans.
- Pale rectangular 'confetti' seen in the eye (t=144, 170) is NOT from particles (verified by hiding the module): it is debris.js.
- Division-by-zero X4008 warning came from vv/vl with a constant-zero velocity; fixed (mix + max).

## Final state (end of round 2)
- Cost (bench 1080p high RTX, mods=terrain vs +module): particles ~0 +/-0.2 ms (within noise), birds ~0..0.6 ms noise-level; birds are not drawn at
  all for 114 < t < 205 (update() hides the meshes).
- Verified at t = 8, 9.4, 11.7, 12, 40, 52, 55, 58, 59, 62, 71, 85, 100, 110, 118, 140, 144, 150, 156, 170, 215, 222-237 with the film cameras.
- Hero swallows pass 4-6 m from the lens at 7.1 / 9.4 / 11.7 / 13.9 s (blink-quick, soft, forked-tail silhouette). Exodus flocks cross the
  'profile' (t 49-67) and 'valley' (71-93) cameras; returning birds low over the fields at t 231-237 (crane shot); geese V's are very far.
- Chaff amount follows state.wind.speed (4.5-16 m/s); eye: dead-calm straw bits (10% population) + eye dust (3600 motes) + glow.

## Known issues / next steps
- Murmurations are still sparse dot swarms at 100+ m (3300 starlings only); could use denser flocks or more instances.
- Fireflies only exist 205-239; in the 'after' camera they are small. Check once more with the final camera.
- Gnats (t<60) are subtle (dark specks + glints); verify at 4 s / 30 s with the reveal camera.
