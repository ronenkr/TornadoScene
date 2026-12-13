WHEAT round 4 report (files: src/world/wheat.js, wheat_shaders.js; notes/wheat.md updated; no director-owned file touched)

CHANGED
1. Seam. The canopy shells' colour now comes from the painted ground's own functions: GLSL_WHEAT_PAINT wpTone, plus the terrain's bands, combing, rows, tramline darkening and gust waves, all footprint-faded. The old pale cream sheet was hiding the new paint (valley t=76-84, eye_rise 152, eye_down 166-174, final aerial). Fade distances from 55 to 188 m look identical, so there is no visible ring or colour step.
2. Dark grid fixed. The four clipmap rings snapped to the camera separately, leaving 0-2 cell gaps and overlaps. They now share one centre snapped to 16 m.
3. t=224 cream blobs fixed. They were concentric contour arcs from alpha-to-coverage fade ramps (5 levels). The fades are now a per-pixel dither, decorrelated per layer. Low tier gets the same dither plus a hard alpha test.
4. Shimmer. The shells use their own mip-mapped noise texture (the shared one has no mips). Soft-border sun and cloud shadows are now computed per fragment, matching the terrain.
5. Wind no longer flattens the shells to 17 % (the 3D plants only bend). Only lodging lays the crop flat.
6. Lodging. Shells use the paint's swath model (pale straw, combed wavy streaks, Kajiya-Kay glint, a stem-scale octave) and go patchy at the swath edge. Real plants are combed with small scatter, a few cross-layers, stems resting at different heights, broken stalks where the swath thins, and paler straw.

TESTED
Film cameras at t=8, 12, 30, 44, 60, 76, 84, 100, 112, 118, 126-132, 146, 152, 166, 174, 182, 190, 205, 222, 224, 229, 232, 236. Free cameras covered the track edge, the lodge band and macro views at 1 m. Intel iGPU low tier at 640x360: renders, sparse but fine. The only console warning is the X3595 that is identical on the round-3 files.

COST (1080p high, RTX, noisy shared GPU)
Scene pass +0.1 to 0.3 ms against round 3, so wheat is about 1.4 ms of the 2.0 budget. Whole-frame medians are within noise. 1080p shimmer with grain off, two stills 1/60 s apart: gold shot 1.92 vs 1.96, t=76 ground 2.13 vs 2.35, so equal or better. The gold shot is unchanged, with warmer stalk bases.

REMAINING / NOT MINE
- Real 3D lodged plants never appear in the film: the camera stays inside the standing corridor, so only shells and paint show the swath.
- The sharp lit trapezoid at t=232, the dark blotch at t=166-174 and the eye_down shadow patches come from the storm's cloud-shadow map.
- The shells have no headland tint, because the baked GroundInfo has no edge field.

DIFF REQUESTS: none required. Optional, in shaderlib.js (director-owned) sunShadowMap, as the terrain notes suggest, so trees and hedges stop casting cut-off shadows: after the `sh1 = shadowPCF(...)` line add `sh1 = mix(sh1, 1.0, max(smoothstep(0.62, 1.0, e1), smoothstep(0.80, 1.0, s1.z)));`

BEST IMAGES
- out/film/r4_wheat_before_after.png (8 before/after pairs)
- out/film/r4_wheat_after.png (16-frame sheet; before is r4_wheat_before.png)
- out/shots/wheat/r4/lg2_sheet.png (lodged swath, free cameras)
- out/shots/wheat/r4/mc_sheet.png (1 m macro of the lodged straw mat)