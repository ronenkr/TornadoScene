REPORT - subject (the bystander), round 2

CRITICAL BUG FIXED. The black frame was a NaN. FRAG_HAIR in subject_shaders.js did pow(along, 1.5), and along (vUv.y) interpolates slightly below 0 at the lock roots. The NaN pixels went through bloom/DOF and blacked out the frame. Fixed by clamping. Every subject fragment output is now max(col, 0), and pow(x, 2.0) in the eye shader is gone. Found by toggling meshes at runtime, then truncating the hair shader.

Changes (src/world/subject*.js only):
- Hair: dark chestnut, weak specular lobes, thin golden rim, lit as a volume. Added a thin undercoat shell over the scalp (addCapShell), so the hair is a mass, not straw. Nape shortened, clumped waves.
- Coat: matte waxed canvas with twill bump instead of the latex look. Hem lining toned down.
- Scarf: deeper crimson, no orange glow, chunky rib visible at film distance. The wrap is lower and tilted, so the mouth shows. The red spot poking through the coat at the back is gone.
- Shoulders: smaller sleeve caps, raised coat shoulder line. Contrapposto added in the rig.
- Face: less gloss, softer sculpt, stubble, eyes opened, catchlight, soft camera-side fill (matters at arrival and in the eye).
- Debug URL param ?sj_view=1..4 (albedo / normal / shadow / no sheen).
- notes/subject.md written.

Tested in the integrated film: t=8, 30, 50, 52, 60, 92, 100, 104, 118, 118.8, 122, 124, 145, 148, 156, 190, 200, 222.5, 226, 230, plus free close cameras and the low quality tier. tools/shot.py integrated stills at t=52 and t=118.8 passed in one attempt, no errors.

Cost: below benchmark noise, roughly +0.1 to 0.3 ms at 1080p high. Terrain vs terrain+subject: 7.7/12.9/3.9 ms vs 7.8/13.1/4.6 ms at t=8/100/150. Init about 2.6 s.

Honest state:
- The figure reads as a believable person in every film shot.
- The face is still stylised: mask-like when closer than 1.5 m, at film distance a serious, tired man.
- Hair from behind in strong low sun is still a little strand-like.
- The figure is nearly black in the storm shots at t=100-125. That is physically right for a dark coat; it relies on sun rim light and my fill.

Not caused by the subject (checked with mods=terrain,subject):
- X3595 loop-gradient warning (also appears with mods=terrain alone).
- X4008 division by zero, seen in the full film.
- A "Vertex shader is not compiled ... gl_FragCoord / hash12 / shadowPCF" error seen once at t=156. Some other module puts the light chunk (GLSL.standard) into a vertex shader. The files edited at that moment were village_shaders.js and particles.js, so check those first.
Requests for director-owned files: none.

Best PNGs (in D:/Projects/TornadoScene/out/shots/subject/r2/):
- final_t52_b.png (profile shot, integrated)
- best_sheet.png (1080p film stills, contact sheet; originals best_t52.png, best_t118.8.png, best_close_b.png)
- w_sheet.png (head close-ups at film range, arrival)