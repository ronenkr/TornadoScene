REPORT birds-particles (round 2)

CHANGED
- src/world/birds.js: removed the leftover magenta debug line (all birds were hot pink). Body now draws its near side only (gl_FrontFacing), which fixes the white-dash zebra artefact. Flocks, geese and the 4 hero swallow skims are anchored to the film's own cameras (camFrame(t) reads the real timeline), so the exodus crosses the 'profile' (t49-67) and 'valley' (71-93) frames. Starlings are drawn at 0.8 m span and geese at 2.2 m because the film DOF erases anything smaller. Crows circle lower (4-11 m) near the knoll. Flocks are tighter. Hero swallows pass 4-6 m from the lens at 7.1/9.4/11.7/13.9 s. A few birds return low over the fields at t 231-237. update() hides the meshes for 114<t<205.
- src/world/particles.js (NEW, ParticlesModule): 5 instanced kinds, all hashed periodic volumes around the camera, drawn in ctx.overlay with premultiplied blend and a manual depth test.
  - Pollen/dust motes: backlit forward-scatter sparkle, warm bokeh in the opening.
  - Gnats.
  - Chaff/straw/husks/leaves: lit tumbling cards advected by windAt, amount follows wind speed, hang near-still in the eye.
  - Eye dust: slow rise, golden.
  - Fireflies: t>205, a handful, warm pulse.
  Scales with ctx.quality.density, zero per-frame CPU beyond uniforms.

TESTED (integrated, film cameras, all modules): t = 8, 9.4, 11.7, 40, 52-62, 71, 85, 100, 110, 118, 140-170, 222-237.
COST (bench 1080p high, RTX): particles about 0 +/-0.2 ms, birds within noise (<=0.6 ms); birds are not drawn at all for 114<t<205.

HONEST STATE
- Motes, swallows, crows, murmuration, chaff in the storm, eye dust and fireflies all read in the picture.
- Murmurations are still sparse dot swarms at 100+ m (only 3300 starlings).
- Hero swallow passes are blink-brief and soft.
- Geese Vs are barely visible.
- Gnats (t<60) are subtle and I did not verify them closely.

REQUESTS / NOTES FOR OTHERS
- post.js DOF: overlay pixels get the blur of the scene depth behind them (sky = max blur), so small birds/specks dissolve. No change needed, but any smaller-scale birds/particles will vanish.
- debris.js (not mine): the pale rectangular confetti in the eye (t=144, 170) comes from it (verified by hiding my module). At my last run it also threw "SyntaxError: Unexpected identifier 'bound'", presumably an in-progress edit.
- Storm engineer: the opening sky is a milky beige haze.

BEST PNGs
- d:\Projects\TornadoScene\out\shots\particles\r2_sheet_f1.png (contact sheet: motes, swallow, murmuration, fireflies, eye dust)
- d:\Projects\TornadoScene\out\shots\birds\fin3_01_t9.4.png (swallow under the sun, motes)
- d:\Projects\TornadoScene\out\shots\particles\f1_02_t52.png (flock and crows beside the subject)

Notes: d:\Projects\TornadoScene\notes\birds-particles.md. Dev helper: notes/birds-particles_ms.py.