STORM-SKY ROUND 4 REPORT (files changed: src/render/storm.js, src/render/storm_glsl.js; notes/storm-sky.md updated)

WHAT CHANGED
1. Cloud artifact: the regular dot grid was the old single-scale worley "plateau" mammatus under the anvil. It is now patchy, irregular hemispherical pouches with a warm belly glow, plus a far sun-shadow of the anvil slab (anvilTauFar) so the underside is dark instead of lit dots.
2. Cloud realism: popcorn became cauliflower. The cloud noise is now 4 nested octaves with amplitude about 0.3 x wavelength and free domain warp, and the fine octaves fade with pixel footprint. Sunlit tops are warm gold over blue-grey shadows (uSunTintHigh now 1.0,0.93,0.80).
3. Act I warmth: skyClear is a chroma-preserving ramp (blue, cream, peach, gold) with a broad sun lobe. No PAL change needed. The sun disc dropped 70 to 16 (it only fed the bloom veil). The gold shot is now golden peach, not lavender.
4. Act II structure: scudDrop() lowers only the deck underside (deckD2) with tapering pendants and a sloping lip. Ragged sunlit scud and a shelf now show at t=36-110, and the funnel reads against it.
5. Eye shadow map: the map is forced to 1 inside the fully open eye. Arrival dimming is tied to eye.amount (0.80 strength). IMPORTANT: the dark blotches on the eye_down floor are NOT the cloud-shadow map. They persist with ?noatmo=1 (white map) and appear with ?mods=terrain,wheat only, so the wheat/ground owner should look. The cream fabric at t=128 is a debris sheet or cloth, not the sky.
6. Lightning: ordinary flashes (118.4) use a soft knee, so rain and cloud keep structure and the scene shows through. The 123.8 hero strike keeps its white-out (checked at 123.82 and 124.1).
7. Added a faint hail-core green tint. New debug params: sa_view=sky|haze|cs and sa_dev=a,b,c,d.

COST (1080p high, RTX)
- Atmo pass is about 2.6 ms at t=76-200 and about 2.2 ms with a camera looking up at the tower.
- Whole frame is 7-10.6 ms (noisy). noatmo=1 whole-frame numbers were too noisy to subtract.
- No new textures, so cold start is unchanged. Intel iGPU not re-measured. Low tier (t=76) and high tier (t=150) stills are clean, no console errors.

REMAINING
- The scud is bright sunlit cream at t=76-100 and competes a little with the funnel. Lower the 470 m / pendant strength in scudDrop() if needed.
- Mammatus still reads spotty from straight below at 15 km (only free cams see this).
- The eye walls' smooth tunnel look and the debris sheet at t=110 and t=128 belong to other owners.

DIFF REQUESTS: none required. Optional: raise state.post.saturation about 0.1 in Act I (t=0-30), since ACES still pales warm colours.

PNGs
- out/film/storm-sky_r4_before_after.png (before/after pairs)
- out/film/r4_sky_c1.png and out/film/r4_sky_c2.png (full 16-frame sheets)
- out/shots/storm-sky/t3.png (t=8, 22, 36, 42, 76, 94)