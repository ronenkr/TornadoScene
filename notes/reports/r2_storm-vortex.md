STORM-VORTEX REPORT (round 2)

Changed: src/render/storm_vortex_glsl.js (rewritten); in storm_glsl.js only my lines: the import, the VORTEX_LIGHT splice, emptyFunnel() now calls vortexEmpty(), and in MARCH_FRAG `fsh = vxShade`, `tauS += vortexSunTau(p)`, and the egDim/eg/Lcv/S block. storm.js untouched. storm-sky kept my lines intact. notes/storm-vortex.md is updated.

What it does now:
- Funnel geometry: pendant funnel, touchdown dust bowl with spiral arms, wedge with striations, sub-vortices, ragged translucent edges and a dark dirty skirt, and a rope in act IV. The rotation is rigid and counter-clockwise (the old code sheared with time and wound the pattern up).
- The eye chimney scales with eyeR. Before, it cut a 5 km hole through the tower the moment the tornado touched down.
- Eye interior (t=134-172): a hollow glowing tube with an irregular indigo opening and a sunlit rim. The walls are amber low and pale gold high, with layered rings and converging striations. Internal lightning strobes inside the wall and along the inner skin.
- Wall arrival (t=126-134): the camera passes through a black, dirty wall. The reveal at about 133 is gradual: dust thins ahead of the clean inner skin, then the rings open up.
- Fixes: the eye was flat grey because dust filled it. The funnel wall was nearly empty in its lowest 70 m. The sun counted as reaching the eye because the light march missed the wall, so I added an analytic wall sun shadow.

State (honest): the eye and wall-arrival look filmic. The exterior wedge reads well in free cameras and from outside at t=98-114. It is low contrast in the film's 'passing' shot, seen through the near-field rain. The thin rope at t=225+ is ghostly white. Several frames show a subject-hair black rectangle; that is not mine.

Cost (1080p high, RTX, funnel on vs forced off, noisy because the GPU is shared): about +0.3 to +1.5 ms, inside my 2 ms allowance. The Intel iGPU was not measured. Console clean (only the old X3595 warning and a 404).

Requests for director-owned files:
1. shots.js 'valley' (t=68-90): the pendant funnel sits about 34 deg right of centre, so it is out of frame. Pan the look-at right (toward x about +500, z about -1500).
2. shots.js 'eye_down' (t=162-179): the camera looks straight down from 110 m and never sees the walls. Tilt it about 30 deg off nadir.

Open (details in notes): no golden slit under the wall, the eye striations are a little regular, and holeD and vortexGlow are the first places to optimise.

Best PNGs (d:\Projects\TornadoScene\out\shots\storm-vortex\):
- v10.png (eye views plus rope)
- ext2.png (touchdown and wedge from outside)
- final_strip.png (integrated film, 20 times)