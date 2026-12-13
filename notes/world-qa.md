# world-qa (round 3) - cross-module QA / polish notes   (keep <= 80 lines)

Files I may edit: trees*.js props*.js village*.js birds.js particles.js lightning.js rain.js debris.js.  Report-only: storm*, wheat*, terrain*, subject*.
Tools: tools/filmstrip.py (before sheets: out/shots/qa/before_N.png, 12 frames each, 960x540 -> 640x360 tiles),
       scratchpad ms.py = copy of notes/birds-particles_ms.py (many stills / one page session, `T@cam`, `T#js:expr`).
       Live tuning of foliage grade: __ts.modules.find(m=>m.name==='trees').uLeafGrade.value.set(goldMix, sat, olive, 0)

## Phase 1 - defect list (film time, what, owner)   [filled while reviewing sheets]
(see bottom: "Findings")

## Phase 2 - done so far
- props.js: wires fade with camera pitch (uWireDim, from t=98 on; ~0.07 when looking straight up) -> no golden scratches in the wall / eye shots.
- props_items.js: milk churns recoloured (old dull galvanised steel instead of pale zinc-white).
- trees*: new shared uniform uLeafGrade (trees.js) + LEAF_GRADE GLSL (trees_shaders.js) used by LOD0/LOD1 leaves, impostors and blown leaves:
  gold-mixed transmitted light, saturation of the lit foliage < 1 (olive instead of lime), warm olive shift.  Defaults to be tuned.
  Backups of the pre-edit files: out/shots/qa/*.bak

## Findings
