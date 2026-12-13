SUBJECT round 4 report. Files changed: src/world/subject.js, subject_hair.js, subject_head.js, subject_cloth.js, subject_rig.js, subject_shaders.js; new subject_ground.js. Round-3 originals are in attic/subject_r3/ and notes/subject.md is updated.

What changed:
- HAIR: now reads as a tousled head of dark chestnut hair instead of straw. Roots are evenly spread, locks form coherent clumps with strand streaks, soft alpha-to-coverage edges (dither fallback when MSAA is off), warm sun rim, and a few flyaway wisps. Locks are cut short above the ear and routed around it, so the ear and sideburn read in profile. Wind bend is the existing one.
- COAT: waxed-canvas look with fabric grain, sun-faded shoulders, dry-wax wear, fine mud splashes, seams and stitching (centre-back, yoke, belt, pockets, collar, cuff) and broader folds. The orange hem and cuff blotches were the lining branch and are now the shell colour. Trousers and boots are darker.
- SCARF: wool tails with a 5.5 cm yarn fringe, deeper red, chunkier rib, fluffy edges.
- FACE: lower face shortened about 18% (domain warp, mirrored in the skin shader), nose and chin reshaped, lips tucked back, jaw narrower, softer brow, clearer jaw-neck angle. Skin has lash line, brows, under-eye hollow, stubble and less wax. Eyes have a wet lower lid, a sky window in the cornea and lightning reflected in it, and look up further with wider lids.
- CONTACT SHADOW: one soft decal under the boots.

Cost (1080p, high, RTX, A/B on identical frozen snapshots): old 8.9/7.7/8.5 ms vs new 8.5/7.3/8.5 (re-run 9.2/8.0/9.2) at t=26/52/146. The difference is inside noise, so at most about 0.3 ms.

Verification: integrated stills at t=26 and t=146 on the real project show no page errors, only the known 404 and X3595 warning. The neck tweak and dispose cleanup were checked in the lab run only, not re-run on the real project.

Remaining issues:
- The face is still stylised. At 0.9 m it looks like a CG mannequin: large nose, slightly pursed lips, full cheeks. It reads as human at film distance.
- The seam grid on the back is faintly visible at 2-3 m.
- The sleeves are still straight tubes.
- The crown can look blue-black when only sky-lit.

Diff requests for director-owned files: none.

Best PNGs:
- out/film/r4_subject_before_after.png
- out/shots/subject/r4/int_t26.png
- out/shots/subject/r4/f6/sheet.png (3/4 coat, raised hand, scarf fringe, feet, arrival hair)