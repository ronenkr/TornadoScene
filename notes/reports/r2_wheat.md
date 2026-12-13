WHEAT (round 2) report

Changed: src/world/wheat_shaders.js (canopy VS/FS rewritten, stalk FS tweaks), src/world/wheat.js (window.__wheat only with ?debug=1 or ?wheatdbg=1, header comment), notes/wheat.md. No shared files touched.

What I did:
- Canopy field edges: the stair-stepped boundaries along the track and field edges are gone. Presence is now decided per fragment from the ground map; the vertex stage keeps whole triangles.
- Wall look: the 4-30 m wall now shows real 3D ears and stems. Shells fade in early only when seen from above; at grazing angles the 3D plants stay in charge to about 20 m. Mid-range plants get chunkier with distance. The soil no longer shows through.
- Interior glow: warm scattered light inside the crop, so it never goes black. The wet look is no longer milky.
- Wind and lodging: gust waves are stronger and visible in the valley shot. Lodged straw has combed wisps and a glint model matching the terrain's. Near-field lodging looked flat in my tests (t=235 at ~140 m from the subject) and the vortex lean was not checked visually. The eye stays calm and still (t=146, t=150).
- Low tier: structured dither and hard alpha test instead of white noise. It renders on RTX low and Intel low (640x360, no errors), but is sparse.
- Cost: paired in-session measurement at 1080p high with all modules: +1.2 / 1.3 / 1.0 / 1.4 ms at t=8 / 34 / 100 / 150. That is inside the 1.5 ms budget with no headroom.

Remaining issues:
- Canopy and terrain painted wheat can differ in colour at the 100-180 m seam. The terrain applies a per-field ripeness (`rnd` from gf_rand) that the baked ground map doesn't expose.
- Lodged crop at 20-100 m is flat and dull.
- Aliasing was checked only at 960x540, not at 1080p.
- Intel low-tier frame rate was not measured.
- Stills can come out partially black under GPU contention. This reproduces with wheat disabled, so it is not wheat. The X4008 division-by-zero shader warning is also not from wheat.

Requests (director):
1. shots.js 'gold': the camera sits on the track verge, and there is no wheat within about 4.5 m of the track axis. Change both gold keys to p0 [8.4,0.95,4.2] and p1 [7.4,1.02,3.4] (look targets unchanged). 'reveal' key 0 must equal p1. A test with --cam (DOF off) gave backlit stalks and ears around the lens with a golden glow (out/shots/wheat/r2/G_gold_proposal.png).
2. terrain.js owner: expose the per-field ripeness `rnd`. Also raise the painted-wheat gust modulation to about `1 + 0.8*(gust-0.45)*smoothstep(1,5,uWind.z)`, so waves continue past 95 m.

Best PNGs (d:\Projects\TornadoScene\out\shots\wheat\r2\):
- R1_t0440.png (profile, wall of ears)
- S1_t1460.png (eye, calm crop)
- P1_t0960.png (lowwatch)