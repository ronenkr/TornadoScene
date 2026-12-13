# storm-sky (round 4 final) - notes   (owner files: src/render/storm.js, src/render/storm_glsl.js; NOT storm_vortex_glsl.js / funnel+eye lines of MARCH_FRAG)

## State (integrated stills checked at t=4..238; before/after sheet: out/film/storm-sky_r4_before_after.png, full sheets out/film/r4_sky_c1.png / c2.png)
- SKY (skyClear, SKY_CHUNK): colour ramp blue -> cream -> peach -> gold driven by a "warmth" w = horizon band + broad (~24 deg) forward lobe around the sun;
  skyChroma(k=2.1) stretches the chroma of the PAL horizon / glow colours because the ACES fit desaturates bright warm HDR (a straight blue/orange mix
  was the lavender-grey). Sun disc 70 -> 16 (a 70 disc only fed the bloom veil that washed the blue out). Act I = golden peach, blue only above ~30 deg.
- CLOUD BODY: noiseOcts() = 4 nested octaves (tiles 7000/3000/1250/520, amplitude ~0.3 x wavelength), free domain warp from the coarse noise (wp),
  fine octaves fade by pixel footprint. aT/aD amplitudes in cloudSigma. Popcorn -> cauliflower; tops now golden (uSunTintHigh = 1.0,0.93,0.80 in storm.js).
- MAMMATUS: mammatusField() = patchy hemispherical pouches (tiles 5600/2400). The old single-scale worley plateau WAS the regular dot grid on the anvil
  underside. gPouch (global set by cloudSigma lod 0, read right after the call in MARCH) -> warm belly glow; anvilTauFar() (3 coarse taps, only for samples
  above anvilBottom-1500 m) = far sun shadow of the anvil slab, so the underside is dark instead of lit dots. High cloud keeps a small sky-light floor.
- SCUD / ARCUS (Act II): scudDrop() lowers the deck UNDERSIDE only (deckD2, the top stays) by up to 470 m in the front ring of the deck: tapering pendant
  lobes + a sloping lip. Gives hard sunlit ragged structure under the soft rain (t=36-110) and a backdrop for the funnel.
- EYE / ARRIVAL: SHADOW_FRAG: eyeKeep forces the map to 1 inside the open eye (eye.amount > 0.8, r < 1.25 eyeR + 30 .. 2.4 eyeR + 120); uS8.x (arrival
  dimming, storm.js) is now tied to eye.amount (wall shields the sun until the eye opens and again t~172-195), strength 0.80.
  NOTE: the dark blotches on the eye_down floor (t=162-175) are NOT the cloud-shadow map: they persist with ?noatmo=1 (white map) and appear with
  ?mods=terrain,wheat only -> wheat / ground shading (other owner). The cream fabric filling the frame at t=128 is a debris sheet / cloth (not the sky).
- LIGHTNING: flashLight() soft-knee 1.15*(1-exp(-raw/1.7)) + 0.06*flash uniform part, so ordinary strikes (118.4) light the rain / cloud without a
  white-out; only the hero strike (sheet amp > 2.2 = the 123.8 one) keeps raw*0.9 (full white-out, checked at 123.82 / 124.1).
- Faint green tinge (hailG in MARCH) in dense cloud near the precipitation core: subtle by design.
- COST (1080p high RTX, bench): atmo pass ~2.6 ms at t=76..200, ~2.2 ms with the camera looking up at the tower/anvil; whole frame 7-10.6 ms (noisy).
  The old levers still apply (lightTauLite, empty-space skips, volScaleMul 0.82, steps >= 60). Not re-measured on the Intel iGPU.

## Debug URL params
sa_view=vol|T|dbg|sky|haze|cs (composite debug views; cs = ground cloud-shadow map)   sa_steps=N   sa_vs=scale   sa_ls=light steps
sa_dev=a,b,c,d -> uDev (x = warp gain, others free for look-dev). Fast look-dev stills: --params "mods=terrain" (sky only, ~45 s, run 3 in parallel).
Always grep the shot JSON console for "Shader Error" (a compile error leaves the sky black but "errors": [] stays empty).

## Known issues / next steps
- Scud pendants are bright sunlit cream at t=76-100: striking, but they compete with the funnel; if the vortex engineers want a darker backdrop lower
  the 470 m / the pendant strength in scudDrop().
- Mammatus is still a spotted pattern when looked at from straight below at 15 km (only free cams do this); a bump-lit flank term would be the next step.
- Eye walls (t=138-160) are tower noise + holeD: only touched indirectly by the new octaves; smooth tunnel look is the vortex owner's.
- Low tier: blocky but correct (unchanged); Intel iGPU cost not re-measured.

## From the vortex-eye engineer (round 4 final)
- The dark streaks / blotches on the eye_down floor (t=162-175) are low-sun OBJECT shadows (sunShadowMap cascade 1: trees, hedges, poles at 3-5 deg elevation = 15-20x long),
  not the cloud-shadow map (agrees with your noatmo test). Only fix would be director-owned (shaderlib.js sunVisibility, see the vortex report). The eye term in SHADOW_FRAG is fine.
- MARCH_FRAG got 2 small additions in the funnel block (veilK/reliefK capture right after funnelMedia, restore right before vortexGlow): keep them if you re-edit those lines.
