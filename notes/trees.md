# notes/trees.md  (round 2, task "trees")  -- keep <= 60 lines

## Status: DONE for round 2 (integrated film verified at t=6..238; low tier checked; no console errors from trees)
- Leaf lighting rewrite (trees_shaders.js LEAF_FRAG + IMP_FRAG): back-face normal flipped, transmitted sun is soft-shadowed and
  survives inside the crown (uLeafLit = shadowFloor, interiorFloor, forwardGain, backlitGain; one shared Vector4 in trees.js,
  default 0.40,0.45,2.6,1.6), golden-green tint (1.8,1.6,0.6), spec only on sun-facing side, wet = darker albedo only (no fresnel rim).
  Impostor albedo desaturated 14 % (parity with LOD0 within ~5 % mean luminance, measured).
- Hero oak (trees_gen.js oakHero): seed 90433, 6 limbs, flatter polar angles, limbUpTip 0.08 -> broad spreading dome (was a V/vase).
  Position unchanged: TREE_HERO (-22.1, 17.2), height 15.5, yaw 0.7. 'gold' cam sees trunk + lower limbs + glowing foliage top-left,
  limb points at the sun; 'valley' passes ~15 m from it (foreground repoussoir); 'arrival' it stands behind the subject; 'after' seen from above.
- Shadows: hero full geometry -> cascade 0, all cast-flagged trees (L2 geometry) -> cascade 1. L2 slimmed: 4.7 M -> 1.1 M tris
  (trunk-only poplars, one ring per 1.1-3.6 m, 3-4 sided, leaf stride 3). Hero shadow verified from above (dappled, ~50 m long).
- Wind: BEND_K 1.8 -> 2.3. Torn-off leaves: release bursts at 121-133 (front wall) and 172-186 (rear wall), flight integral stalls in the
  calm eye (eyeCalm()). Autumn-leaf rate 0.012 -> 0.004.
- CPU: camera-frustum cull of LOD0/LOD1 instance lists, empty LOD meshes hidden (no program switch), LODTAB tree band 105-150 m (was 125-175).
- Debug URL params: ?tlog=1 (init log), ?timp=1 (force impostors), ?timp=0, ?tleaves=0, ?tbark=0.

## Cost (1080p high, RTX, GPU shared with other agents -> +-0.5 ms noise): trees ~0.6-1.0 ms whole-frame delta (interleaved on/off),
  of which ~0.3 shadow casters, CPU submit ~0.2 (32 draw calls). Budget 0.7: borderline. Ideas left: merge caster meshes, drop LOD1 for
  distant forests, impostor atlas 128 px for FOREST class.

## Tools (not in repo): scratchpad ms.py = multi-view renderer (one page session, camera override via ts.timeline patch, black-frame retry);
  out/shots/trees/sil.html = fast silhouette harness for tree shapes (?v=0&ov=[{limbPolarList:[..]}]), test page only.

## Known issues / not mine
- GPU contention gives partial black frames / lost context in stills (re-run). 404 + X3595 console lines come from other modules.
- Post-storm drip not implemented (invisible from the film cameras). No wheat clearing around the hero trunk (ground.js/wheat).
- Shrubs in storm light look a bit stylised (dark clumps, pale edges) at 20-40 m (t~118); LOD1 clump cards.
