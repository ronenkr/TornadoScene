TERRAIN / GROUND, round 4 report

CHANGED (src/world/terrain.js, src/world/ground.js; API unchanged; new export GLSL_WHEAT_PAINT in ground.js)
- Painted wheat rewritten as aerial-photo ripe wheat: per-field palette (amber / russet / pale straw / green-gold / gold), within-field patchiness, drill-pass bands and combing (anisotropic, footprint-faded, no aliasing), subtle broken tramlines, headland frame, gust waves 1+0.8*(g-0.45)*smoothstep(1,5,uWind.z). Ripeness 'rnd' is exposed as wpRipe/wpField/wpTone; hand-over is in notes/terrain.md.
- Far crop now gets relief shading and a warm shade glow. Under the 3D canopy the terrain paints crop, not black soil.
- Swath: pale straw with dark combed streaks, sheen, torn hedges. Soft borders for the cascade-1 shadow cut and the cloud-shadow rect. Calm-eye cloud blotches compressed.
- Wet track: brown mud ruts, olive grass strip, golden-olive verges. No more asphalt or acid green.

HONEST STATE
- Paint-only aerials now look like a real golden-hour aerial photograph. Verified with integrated stills at 16 film times, plus low tier; no errors.
- Integrated eye_rise, eye_down and the final aerial are still held back by the wheat canopy shells:
  - The dark straight grid at t=143-179 is the canopy clipmap ring seams (rings at 32/64/128 m). It persists with terrain painting crop everywhere and with noshadow=1. Not fixable in my files.
  - The shells form a pale grey-teal dome around the camera at t=229-234.
  - The pale cream blobs at t=224 bottom-left come from the wheat tier, not the terrain.

COST (1080p high RTX, paired with/without mods=terrain): scene pass +0.31..0.35 ms; whole frame within noise (0..+0.5 ms).

DIFF REQUESTS
1. wheat_shaders.js, verified by a served-page patch at t=76/84/152/166/235:
   - add `import { GLSL_WHEAT_PAINT } from './ground.js';`
   - add `${GLSL_WHEAT_PAINT}` after `${WHEAT_VSHADOW}` in CANOPY_VS
   - make wheatFarColor return `wpTone(p, hash, 0.0);`
   - in CANOPY_FS use `float ff = (1.0 - sstep(150.0, 188.0, d)) * (1.0 - sstep(70.0, 130.0, uCamPos.y - vW.y));` to remove the dome
   - make the shade-glow term independent of sunlight (e.g. 0.05*(1-vA.y)); unverified.
2. shaderlib sunShadowMap: after `sh1 = shadowPCF(...)` add `sh1 = mix(sh1, 1.0, max(smoothstep(0.62,1.0,e1), smoothstep(0.80,1.0,s1.z)));` (terrain already does this).
3. Optional: swath outer fall-off 250 -> 475 m; use `1.0 - smoothstep(W*1.0, W*1.35, ao)` in lodgeAt and terrain swathAt.

REMAINING: the ring-seam grid and the shaded-canopy colour (wheat engineer); dark blotches in the eye at t=166-174 come from the atmosphere composite.

PNGs
- out/film/r4_terrain_before_after.png (before/after contact sheet, 8 times)
- out/shots/terrain_r4/p3_sheet.png (paint-only swath aerials)
- out/shots/terrain_r4/t1_sheet.png (wet track, t=146/100/8)
Also out/film/r4_terrain_after.png.