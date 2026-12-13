# props-debris (round 2) - notes

Files: src/world/props.js, props_geo.js, props_items.js, props_debris.js, debris.js.
Test tools (scratchpad, session-local): pd/pdb.py = batch stills w/ film cams + retry on black frames, pd_ab.py = interleaved A/B GPU cost,
pd_vis.py = which props are in the film frustums, pd_tarp.py = zoom on one debris kind.  Black rectangles in stills = GPU contention glitch, not a bug.

## Status
- DONE wires: now drawn in ctx.overlay (alpha-blended, analytic AA line, manual depth test vs uSceneDepth, glint boost, haze fade). The old scene-pass
  version dashed at distance (noise discard) and A2C does not work there (MSAA depth resolve = sample 0 -> thin lines vanish).
  Vibration = standing-wave modes 1-3 scaled by wind (0 in the calm eye), pole tops sway (POLE_SWAY define, poleMat) and the wire ends follow.
- DONE debris: VS early-out on the instance centre (skips 2nd itemAt + the rest), smear limited to ~2.2 body lengths (tyre looked like a blue ghost
  loop), desaturated lit colour, min size 2.0 px, slots denser at the inner wall (exp 1.6), corrugated sheet / barrel meshes ~3x fewer triangles.
- DONE tractor moved next to the open field gate (~55 m N of the knoll) so it is seen in valley/eye_down/after; wagon+trough split into own mesh.
- Cost (interleaved A/B, 1080p high, whole film, last run on a quiet GPU): props 0..0.2 ms, debris 0.4-0.5 ms at peak (t=130-150); low tier (720p) debris 0.3 ms.
  Debris altitude spread raised (pow 2.4) so more pieces are overhead in the eye_up / eye_rise frames.
- Film cams that SEE props: reveal t=22-26 (pole+wires), valley 68-90, eye_up (wires overhead, rim-lit), eye_rise 143-153 (fence/pole/stand),
  eye_down, after.  NOT seen: gold (everything beyond ~30 m is hidden behind the knoll horizon + DOF), profile, lowwatch, arrival (looks away from props),
  passing, ropeout.  Deliberate: those are subject / sky shots, props would clutter.

## Known issues / ideas
- Debris from inside the eye is sparse-ish overhead (only items above ~150 m are in the 60-70 deg eye_up frame); more instances = more cost.
- No storm damage to poles/fence (they sit in the calm corridor anyway); lodgeAt() could topple poles beyond |offset| > 1.25*eyeR if wanted.
- Wires are not fogged by the atmosphere (overlay): faded by exp(-d/2400) only; wires in front of a dust wall stay crisp.
- Shadows: fence/hero meshes cascade 0 (+1), poles cascade 1; pole sway is not mirrored in the shadow depth pass (<= 7 cm).
