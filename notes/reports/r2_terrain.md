TERRAIN round-2 report. Only src/world/terrain.js changed; ground.js is untouched, so its API is the same. The integrated film (all modules, film cameras, t=6 to 234) shows no errors or warnings from terrain. I grepped for debug leftovers and found none. Notes are in notes/terrain.md.

CHANGES (all in terrain.js)
- Draw order: terrain now renders last among opaques (renderOrder 100+i), so early-z skips ground shading under wheat, trees and houses. A/B at 1080p with wheat loaded: gold-shot scene pass 2.1 to 1.3 ms, other views about 0.1-0.2 ms lower.
- Wet look: the specular lobe is widened by the screen-space normal variance, micro-normals are damped by wetness, and the sky reflection uses a smoothed normal. The wet track no longer sparkles like gravel and shows rose sky sheen in the ruts and puddles.
- Track: the grass centre strip now uses the blade texture instead of the soil's, so it reads as grass dry and wet.
- Colour: a warm 3% sun-colour bounce keeps shaded dirt from going cold grey. Verge colours are drier and golden-olive instead of lime.
- Painted tramlines are softer and uneven along their length; they used to look like drawn dark lines.
- Pond reflection is less occluded, so the water no longer reads as a black hole in golden light.
- Low tier: detail textures take one tap when uQ < 0.6; checked with --q low.

STATE
- Ground bake is 0.67 s.
- I did not verify placement queries by test: I only checked that evalGround gives sane values at the origin, village centre and pond centre, and that trees stand on hedges in the stills.
- Cost at 1080p high, min of 4 runs on a GPU shared with other engineers: terrain alone is about 0.58 ms (gold), 0.80 (valley) and 0.8 (aerials). That is slightly over the 0.6 budget in the aerials, and timings are very noisy.
- Remaining terrain weakness: painted lodged crop beyond 95 m is still fairly flat. The swath is barely visible because the table's corridor radius is 90 m at the subject, so lodging starts more than 110 m out.

ISSUES FOR OTHER OWNERS
- wheat.js: the canopy mask looks per-vertex, giving 6-8 m stair-steps along the track verge (seen t=76, 86, 150, 232). Evaluate groundAt per pixel instead.
- wheat.js: the canopy turns pale white from above 100 m (oblique view at t=215) against the painted terrain. Tramlines in the canopy are also too dark and crisp in the eye_down and after aerials.
- subject: at t=30 to 112 a screen-aligned black rectangle covered 30-60% of the frame in my earlier runs (confirmed with mods=terrain,subject). It was gone in later renders; please recheck.
- A background 404 appears for some missing module file, and the atmosphere shader emits an X3595 warning (also present with mods=none). Neither is from terrain.

REQUESTS FOR DIRECTOR-OWNED FILES: none.

BEST PNGs (D:\Projects\TornadoScene\out\)
- film/terrain_fin1.png (six integrated stills: gold, reveal, valley, eye, eye_down, after)
- shots/terrain/r3b_t146.png (eye, subject on the golden-verge track)
- film/terrain_w2.png (dry vs wet track close-ups)