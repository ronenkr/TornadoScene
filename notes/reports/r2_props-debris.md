props-debris report (round 2)

CHANGED (all in my files; no director-file edits, no requests)
- props.js: power wires moved from the scene pass to ctx.overlay (alpha-blended analytic anti-aliased lines, manual depth test, sun-glint boost, haze fade). The old version dashed at distance, and alpha-to-coverage cannot work there because the MSAA depth resolve erases sub-pixel lines. Wires now vibrate as taut strings (standing-wave modes scaled by windAt, zero in the calm eye). Pole tops sway a few cm (poleMat, POLE_SWAY) and the wire ends follow. Tractor moved to the open field gate (~55 m N of the knoll) so wide shots see it; wagon+trough split into their own mesh. Dead code removed.
- debris.js / props_debris.js: vertex-shader early-out on the instance centre, motion smear limited to ~2.2 body lengths (a tyre had become a blue ghost loop), desaturated lit colour, min size 2.0 px, slots denser at the inner wall, wider altitude spread. Corrugated sheet and barrel meshes now ~3x fewer triangles. Notes: notes/props-debris.md.

STATE (honest)
- Wires are continuous and rim-lit in reveal t=22-26, valley, eye_up and eye_rise; poles, fence, gate and milk stand read well in valley, eye_rise and after.
- No props in gold, profile, lowwatch, arrival or passing. In gold, anything beyond ~30 m hides behind the knoll horizon and the DOF; the other four are subject/sky shots that props would clutter. Not forced.
- Debris: none before t=92, heavy 124-196, gone by ~232, following funnel.debris and touch. Rotation is counter-clockwise by code review (same tangent as windAt); I did not verify it by comparing two frames. From the eye it is a believable layer at the wall base. Overhead in eye_up it is still sparse (~25 visible pieces); more would cost more.
- Low tier and the console are clean.

COST (interleaved A/B, 1080p high, whole film, quiet GPU)
- props 0-0.2 ms
- debris 0.4-0.5 ms at peak t=130-150, right at budget
- debris low tier (720p) 0.3 ms
Under contention from other agents the numbers swing by ±1 ms.

FOR OTHERS
- The all-black rectangles in stills are GPU contention, not module bugs; they repeated across engineers' runs.
- Storm engineer: overlay wires are not fogged by the atmosphere, only faded by exp(-d/2400).

BEST PNGs
- d:\Projects\TornadoScene\out\shots\props-debris\y136.png (eye_up, debris + golden wires)
- d:\Projects\TornadoScene\out\shots\props-debris\w1.png (pole + wires, t=30 side view)
- d:\Projects\TornadoScene\out\shots\props-debris\k1.png (inside the eye t=150, debris layer at the wall base)