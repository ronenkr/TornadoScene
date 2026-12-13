# storm-vortex (round 4, part 1 = THE TORNADO FROM OUTSIDE; part 2 = the eye, 'vortex-eye', continues) - notes
Files: src/render/storm_vortex_glsl.js + funnel lines of storm_glsl.js + 'passing','ropeout' entries of SHOTS (src/core/shots.js).

## Coordination with storm-sky (they own the rest of storm_glsl.js / storm.js)
- I own VORTEX_GEOM (funnelTipY / funnelAxis / funnelROut / holeRadius / holeD / vortexEmpty), VORTEX_MEDIA (funnelMedia), VORTEX_LIGHT (vortexSunTau / vortexFlicker /
  vortexHazeK / vortexGlow). In storm_glsl.js only: `Tair = exp(-hazeTau * vortexHazeK(sf,sT))`, dust colour vec3(0.38,0.28,0.19) + `amb * 1.0` in Ld / S,
  the pre-reject in mediaMacro (`vortexEmpty(p) > 0.0 ? 0 : funnelMedia`), and the egDim/eg/Lcv/S block. ALWAYS grep before editing (same file is edited live by the other
  engineer; a half-edited file breaks the whole film for minutes: wait and retry, errors like uDev / patch / edge are theirs).

## State at the end of round 4 part 1 (exterior) - verified in out/film/vortex_r4_before.png / _after.png / _proposed_cams.png
- Funnel reads: dark brown-grey debris-laden wedge, sunlit striations, ragged edge (band .84-1.02 + 3 noise scales + sub-vortex bulges, tubes have dark core / sunlit rim),
  dust bowl (hD 68+.38W, reach 2.9W+135 squared falloff, floor 0.45 at touchdown, sunlit-tan vxShade 1.7 so the dark wall stands out of it), reduced haze on funnel
  samples (vortexHazeK .38), thin dust halo, dirt 58-100 %, shaded dust darker (amb 1.0).
- Pendant funnel (touch<.85, t=62-97) was hidden INSIDE the lowered wall cloud (cloud base = H+110-wallLower ~ H-300). funnelTipY() hangs the tip ~500 m lower, radius x1.6
  (exaggerated; scale-true when touch>=1), clean condensate (no dirt) x0.6 dark grey; condenses in smoothly (sstep(.03,.14,touch)). Visible valley t=76-93, touchdown ~97.
- Rope (rope>.2): denser (x(1+.6 rope)), darker (x.72), dirt laden; lightning flicker is now soft crawling patches (R0 40+.24Rw, tall, smooth noise, x2.6).
- Cost (RTX, 1080p high): whole frame 5.5-8.8 ms (tools/bench.py t=8..214); funnel on/off delta ~ +1.0..1.4 ms (vbench). Optimised: bounding pre-reject in mediaMacro,
  flicker rejects decayed slots before hashing, atan only inside the wall.
- Cameras (mine): 'passing' 179-205 + 'ropeout' 205-222 redesigned: wide (fov 46-56) camera ~5 m NNE of the subject looking SSW over his left shoulder, hero oak (sun-backlit)
  right, wedge -> rope rising out of the frame, subject lower-left silhouette; one continuous take (same key at 205), push-in to fov 34. camscan: no pan > 6 deg/s.
- Director-owned diffs REQUESTED (not applied): lowwatch keys l: R('head',2.0,0.5,0) @0 and R('head',1.4,0.35,0) @22 (subject left third, funnel + horizon right);
  valley key22 l: R('storm',30,650,0), fov 32; arrival ap .45 -> ~.2 (funnel is defocused by the subject focus; UNTESTED).

## Known issues / ideas
1 arrival t=114-122: the near-field rain streaks (rain.js) wash the funnel (no-rain frames are strong); 2 debris.js flat orange quad at t=110 (lowwatch top-right).
3 passing t=186-198 is only copper dust + streaks (camera is inside the dust bowl); ok as a reveal but long. 4 wall-cloud collar ring above the funnel not done.

## PART 2 = THE EYE (round 4 final) - state (before/after: out/film/r4_vortex_eye_before_after.png; frames out/shots/vortex-eye/a_final_*.png)
Files touched: storm_vortex_glsl.js (VORTEX_GEOM/MEDIA/LIGHT), 3 lines in MARCH_FRAG (veilK/reliefK capture + restore before vortexGlow: the light march re-enters
funnelMedia and used to reset the vx* globals), shots.js 'eye_down' key0 only (p [-56,118,28], l [14,52,-14], fov 64; camscan clean, t0/t1 kept).
- LOOK: while the wall passes (eye.amount < .35, t<134) everything is the ORIGINAL look (gated by ek = sstep(.35,.95,uStormMisc.x) in vortexGlow / rpIn / veils); once the eye opens
  the skin is lit by art direction: gold raking windows on the side that faces the sun (fs = facing the sun azimuth), indigo + cool blue-white sky-lit ledges on the backlit side,
  windows follow the inner-skin relief (vxRelief from funnelMedia: lobes catch light, hollows stay dark), golden dust-skirt lowest 150 m, wheat bounce, a thin golden 'slit' at the foot
  of the sunward wall (horizon glow from the ground, t=145-155), gold-white crinkled rim ring around the sky opening (`rim`), fine perlin wisps (tDetail) on the lit skin.
  amb on the chimney skin is much darker (dim = (.30,.31,.44) x height) and flo (flat brown fill) x.35: this is what removed the lilac murk (it was uniform blue amb + gold = grey).
- GEOMETRY: holeD billows (lobes ~150-300 m + 210 m billows, y>.4H); inner skin rpIn relief x.34; funnelEyeBelly(): the eye bellies out +55% between .25H and .9H (sky opening
  ~12 deg -> ~17 deg from the floor; funnelRin/holeRadius/ef in funnelMedia all use it). NOTE lightning.js makeWall() is a JS twin of funnelRin: crawlers snap at the OLD radius
  (they hang up to ~100 m inside the skin at y>600 m): diff requested to the lightning engineer (see report).
- VEILS: eyeVeils() = 3 thin helical-streak curtains at .56/.75/.94 of the chimney radius, y<~250 m only, sigma .006, faded near the lens, camera march only. LESSON: any curtain above
  ~300 m is seen edge-on from the floor (eye_up) as a fog that greys / whitens the deep-blue sky opening (tried sigma .004-.012, bright and dark: all bad) -> kept low and subtle.
  Round fine noise (nf = Worley 14 m cells) used as a LIGHT pattern = polka dots; use only large lobes (nv, nv2) or perlin (tDetail).
- COST (RTX 1080p): whole frame 4.8-7.2 ms at t=132..174 (atmo 1.9-3.6 ms); funnel on/off delta <= ~1.4 ms.
- NOT DONE: debris specks catching gold (debris.js), sharper wall surfaces (the march is 0.41x res with >= 28 m steps: wall features read as soft lobes), eye_down floor shadows
  (long dark streaks / blotches on the floor are sunShadowMap object shadows of trees/hedges/poles at 3-5 deg sun, NOT the cloud map: shaderlib sunVisibility diff in the report).
- Debug: ?sa_dev=a,b,c,d is free again (veils no longer read uDev.y). vms.py '@x,y,z,tx,ty,tz,fov' absolute camera.

## Tools (scratchpad/vortex, not in repo): vms.py (multi-view one page session; '@x,y,z,tx,ty,tz,fov', '@f:dist,az,camY,lookY,fov' funnel-relative (az 201 = from the south,
21 = from the subject after t=180), '@s:cx,cy,cz,ox,oy,oz,fov' abs camera + look at funnel+offset; --keep saves frames), vbench.py (funnel on/off ms), probe.py (film camera + funnel NDC),
flash.py (lightning times). Funnel internal discharge slots fire every ~1.2 s (see vortexFlicker; compute with hash11).
