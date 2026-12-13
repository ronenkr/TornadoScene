# subject (the bystander) - round 4 notes (final polish pass)

## Status: integrated film renders fine; figure reads as a person in all subject shots (back t=24-34, profile 44-68, arrival 112-125, eye 139-171, after 222-228)
Backups of the round-3 files: attic/subject_r3/ (A/B baseline). Before/after sheet: out/film/r4_subject_before_after.png. Lab shots: out/shots/subject/r4/.

## What changed in round 4
* HAIR (subject_hair.js + FRAG_HAIR): blue-noise (dart-throwing) roots, 150 guides x 5 locks = coherent CLUMPS (shared direction / gravity / wave phase, tip flick
  only off the crown), 1-1.6 cm wide ribbons with strand streaks drawn in the shader (fade out with distance, they would alias), pointed frayed tips, 16 thin
  flyaway wisps, denser undercoat shell (cap, 5.8 mm offset, flow tangent). Locks are routed around the ear / cut short above it (earPush / earCut) so the ear
  and sideburn read in profile; sides above the ear are short. Shader: dark chestnut albedo per clump, Kajiya-Kay (sharp pale + broad warm lobe, broken by
  streaks), warm sun rim, warm ambient lift (crown is brown not blue-black), ALPHA-TO-COVERAGE (define A2C, needs msaa>=2; SubjectModule.setQuality toggles it;
  dithered discard otherwise). Lesson (still true): never pow() unclamped uv.
* COAT (FRAG_CLOTH coat branch + subject_cloth.js folds): footprint-aware (fwidth) weave / grain, sun-faded olive shoulders, patchy dry-wax wear on fold ridges,
  fine dark mud splashes at the hem, SEAMS + stitching (centre-back, side, yoke y=1.31, belt y=1.075, pocket outline + flap, collar topstitch, cuff), bump
  relief faded with pixel size. Broader drape folds (coatFold). Hem / cuff lining branch now the same dark teal as the shell (it was the rust 'blotches').
  Trousers darker, boots darker / less glossy.
* SCARF (subject_cloth.js buildScarfEnd, FRAG_WOOL): tails get a 5.5 cm loose-yarn FRINGE (11 tassels, own flutter phase, SCARF_FRINGE const; chain length
  includes it), deeper madder red, chunkier rib that stays readable to ~5 m, rolled fluffy edges (edge AO + lightening).
* FACE (subject_head.js, FRAG_SKIN, FRAG_EYE, rig): lower face shortened by a DOMAIN WARP (warpY: WY1/WY2/WS0=1.22, mirrored in GLSL sjWarpY - every lower-face
  feature in the skin shader uses hy = sjWarpY(hp.y)); nose shorter / tip smaller, lips tucked back and fuller, chin forward, narrower jaw, softer brow ridge,
  eye aperture larger, softer cavity AO. Skin: lash line + lid fold + under-eye hollow (ellipse metric of the aperture), thinner arched brows, stronger stubble with
  blue shadow, oil map (T-zone) and lower spec (less wax), pore bump visible to ~3 m. Eyes: tear meniscus on the lower lid, visible sky window in the cornea,
  lightning mirrored in the cornea, brighter sclera; rig: eyes look up 0.22*pitch (was 0.10), upper lids open wider (awe).
* CONTACT SHADOW (new subject_ground.js): one 16x16 multiply decal on the terrain under the boots (tight contact + soft pool), follows the stance (lean).

* Neck: slimmer (r 0.0505), set back 4 mm, tighter blend (k 0.022) so the jaw / neck angle reads from below and in profile.

## Cost (measured, 1080p high RTX, whole frame median ms, identical frozen project snapshots, old = attic/subject_r3)
t=26 / 52 / 146: old 8.9 / 7.7 / 8.5, new 8.5 / 7.3 / 8.5, re-run of new 9.2 / 8.0 / 9.2 -> the delta is inside the +-0.5 ms noise (<= ~0.3 ms).
Hair ~1000 ribbons (~20k verts) instead of ~1300 (12k); no new samplers; hair A2C is free. Integrated stills t=26 / 146 on the real project: no page errors,
console = the known 404 + X3595 only.

## Debug / tools
* ?sj_view=1 albedo, 2 normal, 3 shadow, 4 no sheen. Lab (scratchpad sj4.py + lab.py): one page load (50-120 s), many frames, hooks timeline.evaluate for cameras;
  it serves a SNAPSHOT of the project (scratchpad/proj) so other engineers' mid-edit breakages cannot spoil the look-dev; subject*.js are synced before each run.
* Console noise that is NOT the subject: X3595 loop-gradient warning (exists with mods=terrain alone), a 404.

## Known issues / next steps
* Face is stylised: still a big nose, slightly pursed mouth, cheeks a bit full; fine at film distance (<= 60 px tall), mask-like only in the 0.9 m close-ups.
  A proper sculpt (mouth corners, nasolabial folds, eyelid thickness, ear helix) would be the next step.
* Hair crown can read blue-black when only sky-lit (warm ambient lift helps); hair is not a shadow caster (head volume covers it).
* Sleeves hang as straight tubes beside the body (arm rest pose D_UP / D_FO in subject_rig.js): a relaxed forward bend + elbow wrinkles would help the back view.
* Seams are thin dark lines (~3 mm): visible as a faint grid on the back at 2-3 m; soften further if the director finds it busy.
