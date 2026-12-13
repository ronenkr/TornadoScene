STORM-SKY REPORT (round 2)

Changed: src/render/storm.js, src/render/storm_glsl.js, notes/storm-sky.md. No director-owned file edited. Vortex lines untouched; I only added the cheap-light / empty-skip lines around them in MARCH_FRAG.

What I did
- Veil killed. Root cause: skyClear mixed orange horizon straight into blue, giving a grey-beige sky, plus a broad sun-glow wash. Rewrote it as a Rayleigh-blue gradient with a thin warm horizon band, compact sun halo and a golden wash near the sun. Haze now veils only the low sky. Clouds get a cold ambient tint and stronger sun, so lit cauliflower is white-gold against blue-grey shadow. Sun disc dims near the horizon.
- Cloud shadow map was never rendered. Now rendered in prepare() (256^2, follows the camera, every 2nd frame). It is the cloud body times an arrival term (t 96-134) that shields the low sun; the eye and the clearing get it back. Rain is left out because it would black out the eye and the clearing.
- Rainbow implemented: primary and secondary bow around the antisolar point, tied to state.rainbow. Only the left leg of the bow reaches the 'after' shot.
- Pixel-aware stars.
- Cost: storm was +13 ms at t=100/124/200, now about +2 to +4 ms (full film 5-8.4 ms at 1080p high on the RTX). Levers: cheap 3-tap light march for rain/dust, empty-space skips, march resolution times 0.82, shadow map at half rate. Steps stay at 60 or more on every tier; fewer clips the far anvil.
- Consecutive frames 0.1 s apart differ by about 1.5/255 in the sky (grain off).

State, honestly
- Acts I and II (including the gold shot) and the afterglow are much richer. The low tier works but is blocky.
- Film cameras at t=20-76 mostly see the storm's low rain/base, so the sky reads as soft blue-violet with grey shafts and little hard cloud structure. Distinct cauliflower and anvil appear only when the camera looks up or toward the storm.
- The eye up-view is indigo with a golden ring; the walls are smooth (vortex engineer's area).
- t=124 is a full white-out by design.

Other engineers' issues
- A subject-module work-in-progress briefly produced black rectangles in stills; re-run before blaming the sky.
- One run logged a vertex-shader compile error from a module that includes shaderlib's light chunk in a vertex stage (gl_FragCoord used in shadowPCF).
- The X3595 warning is not mine; it also appears with noatmo=1.

Requests: none.

Best PNGs (out/shots/storm-sky/)
- r8_sheet.png (film cameras, t=4-128)
- r7_00_t215_cam.png (double rainbow, afterglow)
- cmp_c_00_t8_cam.png (supercell, deep blue sky)

Debug params: sa_view=vol|T|dbg, sa_steps, sa_vs, sa_ls.