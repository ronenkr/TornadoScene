# village (round 2) - notes

Files: src/world/village.js (module, private wind/sail tables, smoke), village_plan.js (layout), village_build.js (houses etc.),
village_landmarks.js (church / windmill / barn), village_geo.js (Builder), village_shaders.js (GLSL).
Debug URL params: ?vdebug=1 (NaN scan of geometry), ?vhide=smoke,glass,movers,village_cell (hide mesh groups by name substring).
window.__village = {stats, info, cells, group}.

## Status (R2 milestone 1, all verified in the integrated film)
- FIXED the "black rectangle" bug of round 1: church buttress quads collapsed into triangles (a == b) got a ZERO normal
  -> normalize() = NaN in the vertex shader -> NaN pixels in the HDR buffer -> bloom smeared them into big black rectangles
  (they showed up in the valley shot t=78 and in every church view). Fix: village_geo.js quad()/tri() use the diagonal cross
  product, skip zero-area primitives; VERT_STATIC has a fallback normal. Geometry scan (probe) finds 0 zero-normals now.
- SMOKE rewritten (village_shaders.js VERT_SMOKE/FRAG_SMOKE + village.js tables): soft gaussian+noise puffs (22 per plume),
  advected by the WIND HISTORY (uSmokeF[10] = downwind displacement of a puff of age k/9, from a cumulative integral of the
  timeline wind over the last 9 s; so plumes bend, swing, shear and reverse smoothly at the t=182 wind flip), buoyant rise
  shrinks with wind (uSmokeCalm), puffs stretch along the plume tangent so they merge into streaks in the storm, size grows
  with camera distance so far plumes stay readable, lit with forward scattering, own aerial perspective (overlay pass).
  Per-puff sun visibility in the VS (single cascade-1 tap + cloud shadow; GLSL.light cannot be used in a VS: gl_FragCoord).
- Windmill: sail radius 8.6 -> 10.4 and spread canvas panels on the sail frames (before the sails were invisible lattice
  beyond 100 m). Clock dial emission now follows the dial pattern (hands/ticks dark) and switches on at dusk (uLights 0.3-0.55).
- Cost: ~0.3-0.6 ms at 1080p high (noisy; GPU shared). 13 cell meshes + glass + movers + 4 dynamic + 1 smoke draw; 111k tris
  main, 5.6k shadow-proxy tris (cascade 1 only).

- Verified (integrated, film + custom cams): knoll tele t=8/60/100 (low tier too), valley t=69/80/89, drone t=22/100, dusk t=205/232,
  windmill t=30/112, belfry t=215 (bell visible, swings with state.bell), flash t=118.5. No console errors from the village.
- this.info / window.__village.info are slim now (the old church info referenced the whole Builder = MBs of typed arrays).

## Decisions
- The village is ~570 m from the knoll and 24-29 m below it (terrainHeight(church) = -28); in the film it is a small strip on
  the horizon in the valley shot (t=68-90). Priorities: no artifacts, silhouette (church spire, windmill), warm window dots,
  believable smoke.
- Smoke stays in the overlay pass (ctx.overlay), because blended into the scene RT it would vanish against the sky.

## Known issues / next steps
- Trees (trees.js groves around the village) hide most houses from the knoll; church spire + windmill stay visible.
- Church nave slate roof reads as a dark slab in shade; belfry interior dark (bell hard to see). Laundry lines not re-checked.
- Lightning: the haze flash from storm.js dominates the village during strikes; the surfaces themselves respond via shadeSurf.
- Possible: more variety of roof colours / chimney count, drone-range detail (street props) is decent at 50 m already.
