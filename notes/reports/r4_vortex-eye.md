REPORT vortex-eye (round 4 final)

CHANGED (all verified on integrated stills, no console errors, wall passing t<134 unchanged because the new look is gated by eye.amount):
- storm_vortex_glsl.js: eye skin relit by art direction. Gold raking windows on the sun-facing wall, indigo plus cool sky-lit ledges on the backlit side, windows follow the skin relief, golden dust skirt, a golden "slit" glow at the horizon (t=145-155), a gold-white crinkled rim around the sky opening. Lilac murk removed (the blue ambient plus gold made grey).
- Geometry: billowed wall (holeD lobes and billows), billowed inner skin, eye bellies out +55% so the sky opening grows from ~12 to ~17 degrees and stays deep blue.
- Veils: 3 helical-streak curtains, low scud only (y<250 m). Anything higher greyed or whitened the sky opening from the floor (tried many densities), so they are subtle.
- storm_glsl.js: 2 lines in the MARCH_FRAG funnel block (veilK/reliefK captured before the light march, restored before vortexGlow). Told storm-sky in notes.
- shots.js eye_down key0 only: p[-56,118,28] l[14,52,-14] fov 64. camscan clean.

COST (RTX 1080p): whole frame 4.8-7.2 ms at t=132-174, atmo 1.9-3.6 ms, funnel on/off delta <=~1.4 ms.

HONEST STATE: far richer and warmer than before, but wall surfaces are still soft lobes (volume march is 0.41x res with >=28 m steps). eye_down shows golden-lit cloud pillars over a dusty skirt, not a towering coliseum (the camera only sees the lowest ~150 m). t=175 reverts to the murky original look as the rear wall arrives. Not done: gold-catching debris specks (debris.js).

DIFF REQUESTS:
1. lightning.js makeWall(): crawlers snap to the old radius. Replace rIn with:
   const belly=(y)=>1+0.55*smooth(0.25*H,0.9*H,y)*(1-rope)*smooth(0.85,1.0,touch);
   const rIn=(y)=>{ if(y<=H) return rOut(y)*frac*belly(y); const RH=rOut(H)*frac*belly(H), d=(y-H)/H; return Math.max(RH,Math.min(RH*(1+1.2*d+0.1*d*d),0.46*y)); };
2. Optional, untested (shaderlib.js sunVisibility). The floor streaks are low-sun object shadows of trees/hedges, not the cloud map. To flatten them inside the eye:
   return mix(sunShadowMap(wp),1.0,0.7*sstep(0.5,1.0,uStormMisc.x)*(1.0-sstep(120.0,260.0,length(wp.xz-uFunnelA.xy)))) * cloudShadowAt(wp);

PNGs (D:\Projects\TornadoScene\out\film\):
- r4_vortex_eye_before_after.png
- r4_vortex_eye_up_t141.png
- r4_vortex_eye_down_t164.png

Notes updated: notes/storm-vortex.md (state, lessons, debug) and notes/storm-sky.md.