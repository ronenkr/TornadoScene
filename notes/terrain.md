# terrain notes (round 4)  -  owner files: src/world/terrain.js, src/world/ground.js

## Status: round 4 polish DONE (integrated stills verified t=4,8,24,46,76,84,100,146,152,166,174,190,224,232,235,236; low tier t=76/232; no errors)
API unchanged (createGround / evalGround / GLSL_GROUND / GLSL_GROUND_FIELD / WHEAT_LOOK / uniforms). NEW export in ground.js: `GLSL_WHEAT_PAINT`.
Cost (1080p high RTX, paired with/without mods=terrain): scene pass +0.31..0.35 ms (t=150, 232); whole frame within noise (0..+0.5). Budget 0.6 ms: OK.

## What changed (round 4)
- PAINTED WHEAT (matWheat far part) = aerial-photo ripe wheat: per-field ripeness palette (amber / russet / pale straw / green-gold / gold; from the baked
  field hash), within-field patchiness (90/28/9 m), drill-pass bands + combing = anisotropic noise on the tramline lattice (vnFrame, footprint-faded, no
  aliasing), ear speckle, rows only while resolved, SUBTLE irregular / broken tramlines, headland frame, gust waves 1+0.8*(g-0.45)*smoothstep(1,5,uWind.z).
- Far crop follows the land (relief shading beyond 110-200 m), in-canopy warm glow in shade, calm eye = cloud-shadow blotches compressed (uStormMisc.x).
- Under the 3D canopy the terrain paints crop (not black soil) beyond 45-90 m (underK); lane floor under shells = dry trampled soil.
- SWATH (applyLodge): pale straw (0.78,0.62,0.34) + dark combed streaks (3 anisotropic octaves 0.21/0.85/4.2 m, wavy warp; lay dir constant per side =
  antiparallel/cyclonic), KK sheen x1.25, hedges torn into gaps. Scour strips / debris specks unchanged.
- sunShadowSoft (cascade-1 rectangle + depth range fade to lit: tree/hedge shadows no longer end in a straight cut from the air) + cloudShadowSoft.
- Wet track: brown mud ruts, olive grass strip, verge golden-olive (was acid green), wet darkening 0.58 -> 0.60 (min(wetK,1.2)), road wetK 1.05, gloss floor
  0.34, puddle body dark brown, sky reflection clamped to 4.0 (no blown-out puddle blobs).

## HAND-OVER for the wheat engineer (near-field crop)  [prototype-verified with a served-page patch: scratchpad terrain_r4/wpatch1.py / wpatch2.py]
1. wheat_shaders.js: `import { GLSL_WHEAT_PAINT } from './ground.js';`, put `${GLSL_WHEAT_PAINT}` after `${WHEAT_VSHADOW}` in CANOPY_VS, and make
   `wheatFarColor(p, hash)` = `return wpTone(p, hash, 0.0);`. wpRipe(hash) = the per-field 'rnd' ripeness (0..1, wheat fields hash < 0.5), wpField(hash)
   its mean albedo, wpGust(p,fp) the filtered gust field. Then the canopy and the paint share palette + patchiness at the 60-190 m seam.
2. Final aerial (t=229-234): the shells (reach 188 m) form a DOME around the camera, pale/grey-teal in cloud shadow vs warm paint outside. In CANOPY_FS
   `float ff = (1.0 - sstep(150.0, 188.0, d)) * (1.0 - sstep(70.0, 130.0, uCamPos.y - vW.y));` hands the crop to the paint above ~100 m (verified t=235).
   Also the shade glow term only works when sun-lit (it multiplies vA.w): in cloud shadow the canopy goes grey-teal; use e.g. 0.05*(1-vA.y) instead.
3. DARK GRID in eye_rise/eye_down (t=143-179): straight lines in both directions = canopy clipmap ring seams (rings +-32/64/128 m, cells 1/2/4/8 m). Persists
   with near+mid tiers off, noshadow=1 and the terrain painting crop everywhere => shell tier (rings abut without overlap / shading step). NOT fixed.
4. t=224 bottom-left: big pale cream blobs on the left of the track are NOT terrain (gone with mods=terrain,props,trees,village,subject): wheat tier.

## For the director
- Shadow cascade rectangle cut also affects wheat/trees/village shaders: in shaderlib sunShadowMap, after `sh1 = shadowPCF(...)` add
  `sh1 = mix(sh1, 1.0, max(smoothstep(0.62, 1.0, e1), smoothstep(0.80, 1.0, s1.z)));` (terrain already does this).
- Swath outer fall-off 250 -> 475 m: for a clear "untouched beyond ~250 m" use `1.0 - smoothstep(W * 1.0, W * 1.35, ao)` in lodgeAt AND terrain swathAt.
- Inside the eye the dark blotches on the ground at t=166-174 survive the terrain compression: they come from the atmosphere composite (dust / debris), not
  from the cloud-shadow map.

## Tools (session scratchpad terrain_r4/): tmulti.py (many stills, terrain-relative cam y, --wheatpatch, --eval), paint.sh (terrain-only painted wheat:
mods=terrain,props,trees,village + uWheatFade(-10,-5) => paint everywhere, no 3D wheat). Bench: tools/bench.py with / without mods=terrain.
Sheets: out/film/r4_terrain_before_after.png, out/film/r4_terrain_after.png; stills out/shots/terrain_r4/.
