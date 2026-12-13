# Director status (round 4 start) - what the finished-looking film still needs

Current film = out/film/r3_c1.png (t=3..110) and out/film/r3_c2.png (t=114..214): two 16-frame contact sheets at the CURRENT state (view both first).
It plays end to end, 4-8 ms/frame at 1080p on the RTX, no console errors. The director fixed the camera spline (look-at pans are now smooth:
`python tools/camscan.py` prints angular / positional rates per 0.5 s; keep every in-shot pan <= ~15 deg/s) and rewrote several shots.
Shots (src/core/shots.js): gold 0-16 | reveal 16-44 | profile 44-68 | valley 68-90 | lowwatch 90-112 | arrival 112-125.6 | eye_up 125.6-143 |
eye_rise 143-162 | eye_down 162-179 | passing 179-205 | ropeout 205-222 | after 222-240.5.

## What works (do not break)
gold-shot wheat band + oak + motes; reveal pan and the wide anvil view t=36-44; profile (t=44-68: lovely); village / pylons / murmuration in valley;
lightning bolts; eye_up opening (t=138) and the arm-raised figure under a bolt (t=146); afterglow with double rainbow + fireflies (t=224).

## Defects by area (film time -> what)
STORM SKY (src/render/storm.js, storm_glsl.js)
- Free camera up at the cumulus (t=20, --cam=-4.5,1.6,9,60,160,-250,60): regular grid of dark square dots on the dark cloud mass (upper left); cauliflower
  reads as uniform popcorn blobs. The establishing anvil (reveal end t=36-44) must look massive and real.
- Act I sky (t=0-30) reads lavender / grey-blue instead of golden pastoral (warm sun halo, amber horizon, deep blue zenith, rose on clouds).
- Inside the eye the sunlit ground gets large dark irregular blotches (cloud-shadow map, visible in eye_down t=166-174): inside the eye the floor must be evenly golden.
- haze flash at lightning whites out whole frames at t=118.5; keep the 123.8 white-out only.
STORM VORTEX (src/render/storm_vortex_glsl.js + funnel/eye lines in MARCH_FRAG)
- The tornado is not the hero of Act II: 'lowwatch' t=94-110 shows clouds and rain but no wedge; 'arrival' t=114-122 shows a faint pale vertical column behind the
  silhouetted subject; 'valley' t=76-90 pendant funnel is small and faint. At t=100 the funnel is ~2.8 km away (azimuth +21 deg east of north), at t=112 ~1.3 km,
  radius 100 m (=200 m wide wedge ~9 deg across): it must be a thick dark debris-laden ragged wedge against the rain-lit backdrop.
- eye (t=134-172) is good but tunnel-like (regular striations, one smooth tube); eye_down t=162-179: walls are soft hazy purple; ground inside the ring looks blotchy.
- passing t=179-205 / ropeout 205-222: rope is visible (t=204, 214) but hazy; make it a dark rose-brown writhing rope rim-lit by the low WSW sun.
TERRAIN / GROUND (src/world/terrain.js, ground.js) + WHEAT (src/world/wheat*.js)
- Painted wheat beyond the 3D wheat (>~60 m) is a flat pale cream sheet with a grid of straight parallel tramlines: valley t=76-84, eye_rise t=152, eye_down t=166-174,
  after t=231-238. From 12-250 m up (the camera is often there) the ground must look like a golden crop carpet: fine row texture (drill rows ~0.15-0.2 m,
  aliasing-free with distance), ear speckle, field-to-field colour variation (some greener, paler straw, russet), soft combed mottling, gust waves, tramlines subtle
  and slightly irregular.
- Final aerial (after, t=229-240: camera rises from 14 m to ~230 m): the swath must read: standing golden corridor (radius ~eyeR<=90 m) around the track, flanked by two
  bands (90-250 m from the track) where crop is laid flat and combed counter-clockwise, scoured strips, debris specks. Today it is a flat orange field with an X of roads.
- Wet track in the eye (t=146): the centre of the dirt track is flat black asphalt, verges acid yellow-green.
SUBJECT (src/world/subject*.js)
- From behind at 3-4 m (reveal t=24-34) hair looks like a straw clump; coat is plastic-ish; red scarf-end blotches at the coat hem. Face (profile t=44-68, eye_rise t=143-150,
  after t=222-228) is mask-like.
WORLD
- debris sheet (flat orange rectangle) filled the frame corner at t=110 (director widened the near fade in debris.js).
AUDIO
- Never listened to by anyone. Integrated mix -17.4 LUFS (offline). Needs real-time robustness / seek stress / sync verification (notes/sfx-*.md, music-*.md).
