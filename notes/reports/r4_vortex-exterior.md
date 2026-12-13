REPORT storm-vortex part 1 (tornado from outside), round 4

CHANGED (storm_vortex_glsl.js, 4 funnel lines in storm_glsl.js, 'passing'/'ropeout' in shots.js)
- Funnel now reads as a dark, debris-laden wedge: sunlit striations, ragged edge (3 noise scales, sub-vortex bulges and lit tube rims), bigger sunlit-tan dust bowl that blooms at touchdown (t~97), less haze on funnel samples, darker dust, thin halo.
- Root cause of the invisible pendant funnel (t=62-97): it sat entirely inside the lowered wall cloud. It now hangs ~500 m lower (new funnelTipY), x1.6 radius, dark grey, condenses in smoothly. Visible in valley, lowwatch and the touchdown.
- Rope: denser, darker, dirt-laden. Internal lightning is now soft crawling patches instead of a white blob.
- passing/ropeout cameras redesigned: wide 5 m behind the subject, looking SSW with the sun-backlit oak right and the subject lower-left. One take, no pan above 6 deg/s. t=204-220 are now hero shots.

COST (RTX, 1080p high): funnel on/off +1.0..1.4 ms. Whole frame 5.5-8.8 ms (bench.py: t=8 5.8, t=100 7.6, t=112 7.7, t=150 5.5, t=200 8.8, t=214 7.5). No new console errors; only the old 404 and X3595 remain. Intel iGPU not measured.

DIFF REQUESTS (shots.js, verified in out/film/vortex_r4_proposed_cams.png)
- lowwatch key t:0 `l` -> R('head',2.0,0.5,0); key t:22 `l` -> R('head',1.4,0.35,0). Subject left third, whole funnel and horizon right. Today the horizon is below the frame and the funnel is cut at the right edge.
- valley key t:22 `l:[81,18,-255], fov:44` -> `l:R('storm',30,650,0), fov:32`. The pendant funnel then reads.
- arrival key 0: `ap` 0.45 -> ~0.2. The subject focus defocuses the funnel. Untested.

REMAINING / NOT MINE
- rain.js streaks wash out the funnel at t=114-118; without them it is strong (see out/shots/vortex-r4/film1_norain.png).
- debris.js: flat orange quad still covers the top-right corner at t=110.
- passing t=186-198 is copper dust plus streaks only, because the camera is inside the dust bowl.
- No wall-cloud collar ring.
- A transient terrain shader error appeared in one low-tier run from another engineer's edit.

NOTES: notes/storm-vortex.md has the state, tools and eye suggestions for vortex-eye. Do not change funnelROut for touch>=1 (lightning.js has a JS twin).

BEST PNGs
- out/film/vortex_r4_after.png, with vortex_r4_before.png and vortex_r4_proposed_cams.png alongside
- out/shots/vortex-r4/final_t214.png (rope)
- out/shots/vortex-r4/sub1_1_t118.png (wedge)