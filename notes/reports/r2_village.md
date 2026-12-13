VILLAGE (round 2) - report to director

CHANGED (all inside my files): village_geo.js, village_shaders.js, village.js, village_landmarks.js, notes/village.md.

1) CRITICAL BUG FIXED - the "black rectangles". The church buttress quads were collapsed into triangles (a==b). That gave zero normals, so normalize() produced NaN in the vertex shader. The NaN reached the HDR buffer and bloom smeared it into big black rectangles. They showed in the film's valley shot (t=78 sheet) and in every church view. Fix: Builder.quad/tri now use a robust diagonal-cross normal and skip zero-area primitives, and the static vertex shader has a fallback normal. A geometry scan now finds 0 zero-normal vertices in any mesh. Film cameras at t=69/80/89/232 are clean.

2) SMOKE rewritten, so no more white feathers or cotton-ball chains. Soft gaussian/noise puffs (22 per plume) are advected by the wind history of the last 9 s (private timeline table). Plumes therefore bend, meander and shear in the storm, and reverse smoothly at the t=182 wind flip. Puffs stretch along the plume tangent into streaks in strong wind. They are backlit (forward scattering, pink at sunset), and far plumes widen so they stay readable at 570 m.

3) Windmill: sail radius 8.6 -> 10.4 m, plus spread canvas panels. Before, the sails were an invisible lattice beyond 100 m. The clock dial emission now follows the dial pattern and switches on at dusk. This.info / window.__village.info are slimmed so the Builder arrays can be garbage-collected.

STATE (honest): The village looks like a real place at every distance I tested. Lit windows glow warm at HDR 6-12; the church, windmill, bell, shutters and lamps work; low tier OK; no console errors from the village. Verified at the knoll tele (t=8/60/100), valley, drone (t=22/100), dusk (t=205/232), windmill, belfry (bell visible and swinging) and flash (t=118.5).

COST: roughly 0.3-0.6 ms at 1080p high (bench A/B, noisy because the GPU is shared). 111k main tris, 5.6k shadow-proxy tris (cascade 1 only), about 21 draws.

REMAINING / for other owners:
- trees.js groves hide most houses from the knoll; the church spire stays visible.
- storm.js: the haze flash at lightning (t=118.5) whites out the whole frame; the village surfaces respond fine.
- Church nave slate roof is a dark slab in shade, and the belfry interior is dark.
- Laundry lines were not re-checked.
- No director-owned file changes needed.

BEST PNGs:
- d:\Projects\TornadoScene\out\shots\village\r2_sheet9.png (dusk t=232 and passing t=205: lit windows and backlit smoke)
- d:\Projects\TornadoScene\out\shots\village\r2_d1.png (golden-hour drone view with the new smoke)
- d:\Projects\TornadoScene\out\shots\village\r2_mill30b.png (windmill)
- d:\Projects\TornadoScene\out\shots\village\r2_valley2.png (film-camera valley shot, no artifacts)