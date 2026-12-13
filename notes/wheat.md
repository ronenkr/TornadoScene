# notes/wheat.md  (task: wheat; files: src/world/wheat.js, wheat_shaders.js, wheat_geom.js)  -- ROUND 4 (final polish): DONE
Tools (session scratchpad wheat_r4/): wmulti.py = many stills in ONE page session, terrain-relative cam y; jobs "name@t[@x,y,z,tx,ty,tz,fov[@js]]" separated by ";" or "||";
--params "debug=1" exposes window.__wheat (.debug.{near,mid,canopy}, .fadeV Vector4); --wheatpatch f.py (patch(src) on wheat_shaders.js in the served page only);
--root <dir> serves another project copy (proj_orig = round-3 wheat files for A/B); --bench. shimmer.py = abs luma diff of two frames 1/60 s apart.

## Architecture (unchanged)  near 2 m tiles (real plants) / mid 6 m tiles / canopy = 4 clipmap rings x 5 alpha shells / per-frame 256^2 field pass (wind, lodge, mask, sun).

## What changed in round 4
1. SEAM: canopy colour = the painted ground's own functions (ground.js GLSL_WHEAT_PAINT wpTone + terrain.js matWheat bands / combs / rows / tramline darkening /
   gust waves, footprint-faded) => shells and paint are interchangeable at 60-190 m (fade settings 55..188 m look identical). The old 'pale cream sheet' that HID the
   new paint is gone; hero field = one hash (0.42) within ~200 m, so colour variation there is the within-field patchiness only.
2. RING GRID: all 4 clipmap rings share ONE centre snapped to 16 m (per-ring snapping left 0..2-cell gaps/overlaps = the dark grid; verified with a ring-colour patch).
3. CONTOUR BANDS: alpha-to-coverage ramps (4x MSAA = 5 levels) printed concentric cream arcs near the camera from above (t=224 'blobs'); fades (near fade-in, far
   fade-out, tramlines, field edge) are now a per-pixel IGN dither decorrelated per layer. Low tier (no A2C) uses the same dither + hard alpha test.
4. SHIMMER: own MIP-MAPPED noise texture uWN (shared uNoise has no mips). 1080p frame-to-frame diff (grain off) equal or lower than round 3 (gold 1.92 vs 1.96, t=76 2.13 vs 2.35).
5. SHADOWS: sun + cloud shadow per FRAGMENT with soft borders and calm-eye compression (= terrain's sunShadowSoft/cloudShadowSoft), terrain's bounce / in-crop glow terms.
6. WIND vs LODGE: wind alone no longer flattens shells to 17 % (3D plants only bend; shells 55 % at max wind); only the swath lays crop flat.
7. LODGING: shells use the paint's applyLodge model (pale straw, combed wavy streaks along the lay dir, KK glint) + a stem-scale octave, PATCHY at the swath edge
   (streaks of lodged crop); 3D plants: coherent patches, combed (small scatter, smooth drift), ~25 % cross-layers, stems resting at different heights (layers),
   broken stalks (abrupt kink, top hangs) mostly where the swath thins, paler straw tint. Verified macro (1 m) and from 12-30 m up; shells t=190-236.
8. Quality: uFade (CFG.canopy.fade = [90,150,45,100]; med [75,125,40,90]; low [60,105,35,75]); WHEAT_VSHADOW removed (unused).

## Cost (1080p high, RTX, whole frame noisy because other engineers share the GPU): scene pass +0.1..0.3 ms vs round 3 (1.35..1.6 -> 1.45..2.0); wheat total ~1.4 ms (budget 2.0).
Low tier renders on the Intel iGPU (640x360, t=8/76/152/224: sparse but fine, no errors). Console: only the pre-existing X3595 (identical on round-3 files).

## Known / left
- 3D lodged plants within ~25 m of the camera never appear in the film (camera stays in the standing corridor, eyeR <= 90 m): only shells / paint show the swath.
- No headland tint in the shells (baked GroundInfo has no 'edge'; the paint has it): visible only as a slight tone strip appearing when shells fade into paint.
- Cloud-shadow blotches / straight lit trapezoid in the final aerial and the dark 'puddle' blotch in eye_down are the storm's cloud-shadow map, not the crop.
- Dotted rows of ears at the track verge from 1-3 m (jittered lattice thinning) unchanged.
Sheets: out/film/r4_wheat_before.png, r4_wheat_after.png, r4_wheat_before_after.png; stills out/shots/wheat/r4/.
