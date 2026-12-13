TREES round 2 report. Status: solid and clean. Integrated film checked at t=6..238, low tier checked, no console errors from trees (the 404 and X3595 lines are not ours).

CHANGED (trees_shaders.js, trees.js, trees_gen.js only; no director files touched)
- Foliage lighting rewrite, LOD0/1 and impostor. Backlit crowns used to read black. Back-face normals are now flipped. Transmitted sun is soft-shadowed and survives inside the crown, with a golden-green tint. Spec only on sun-facing leaves. Wet leaves get darker albedo, not a gloss rim. Shared tuning uniform uLeafLit. Impostor vs LOD0 mean luminance matches within about 5%.
- Hero oak was a V/vase shape. New seed and flatter limbs give a broad spreading oak. Position unchanged: TREE_HERO (-22.1, 17.2), height 15.5. 'gold' shows trunk, a limb pointing at the sun and glowing foliage top-left, not blocking sun or wheat. 'valley' passes about 15 m away as a foreground tree. 'arrival' has it behind the subject. 'after' sees it from above.
- Shadows: hero full geometry in cascade 0, all other trees in cascade 1. Caster triangles cut from 4.7 M to 1.1 M. Hero shadow checked from above: dappled, about 50 m long.
- Wind: stronger sway (BEND_K 2.3). Torn leaves now release at 121-133 and 172-186, and stall in the calm eye. Autumn-leaf rate cut to a third.
- CPU: frustum cull of LOD0/LOD1 instances (image diff ~0), empty LOD meshes hidden, LOD1-to-impostor band moved to 105-150 m.

COST (1080p high, RTX, interleaved with/without trees, GPU shared so noisy): +0.65 / +0.45 / +0.3-0.6 ms at t=8 / 100 / 150. Under heavy contention I saw up to about 1 ms. Budget is 0.7, so borderline. About 0.3 ms is shadow casters and 0.2 ms is CPU submit (+32 draws). Low tier renders fine; not benched on the Intel iGPU.

REMAINING
- Shrubs and hedge clumps at 20-40 m in storm light look a bit stylised (dark, pale edges).
- Post-storm drip not done (invisible from the cameras).
- Wheat is not cleared around the hero trunk (ground/wheat owner).
- Frames are slightly milky from atmosphere haze (storm engineer).
- Stills on the shared GPU sometimes come back partly black or lose context; re-run.

REQUESTS: none.

PNGs (all in D:\Projects\TornadoScene\out\shots\trees\)
- r2_wind.png (hero at t=8, 121, 150, no DOF)
- r2_final1.png (film frames: gold, valley, arrival, passing, after)
- r2_wide2.png (landscape and impostors)
- final_t8.png (official integrated still, after the last edits)

Notes: D:\Projects\TornadoScene\notes\trees.md. Shape test page for the next engineer: out\shots\trees\sil.html.