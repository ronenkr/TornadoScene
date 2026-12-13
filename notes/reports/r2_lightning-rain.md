LIGHTNING-RAIN round 2 report. Files changed: src/world/lightning.js, src/world/rain.js, notes/lightning-rain.md. No director-owned file edited.

LIGHTNING
- Fixed the ribbon extinction sign (far bolts were brighter). Raised core/inner/halo HDR now that bloom is low. Far ground glow is smaller. Halo overdraw is trimmed.
- Bolt tops use the real storm.js cloud base. A top that ended below the base is lifted into the cloud.
- Eye and in-cloud crawlers are now driven by the schedule, through a private createTimeline copy. They creep out over 0.5-0.9 s with a lasting glow.
- Eye crawlers land on the inner-wall point the film camera looks at, sampled at the event's own start time. Every channel point is snapped onto the wall, so they now read as branching discharges. A seek gives the same placement (IoU 0.8 on bright pixels).
- Low tier uses half the segments. Quality is read live from ctx.quality.

RAIN
- Rain was invisible against the bright haze at 116-125, so drop lighting is brighter, the forward-scatter lobe wider, and alpha up about 20%.
- Drops now fade in as the intensity ramps (no popping). Splashes are smaller and dimmer, spray is stronger.
- Near and far rain read as one weather with the storm.js curtains in a t=118 wide shot.

COST (1080p high, RTX, interleaved A/B, min of 4)
- Lightning +0.2 ms (87.4, 111.15), about 0 at 184. Rain +0.3 / +0.1 / +0.3 ms (118 / 128 / 190). Both under 0.4 ms.

REQUESTS (timeline.js, `rel` numbers only; strike distances unchanged)
- Most hero bolts sit outside the film cameras. 58/59.9 are off-screen. 104 and 111.2 hug the left edge. 118.4, 123.8, 184, 192 and 201 are behind the camera. 221 and 232 are out of frame.
- Change these `rel` values:
  - add(104.0): [-400,200] -> [61,374]
  - add(111.2): [-200,150] -> [492,618]
  - rec 184: [60,-260] -> [31,-102]
  - rec 192: [-40,-420] -> [73,-118]
  - rec 201: [120,-700] -> [106,-373]
  - rec 221: [150,-1700] -> [342,-883]
- Preview: out/shots/lightning/r2j_proposed.png (184 and 192 are spectacular).
- I left 118.4 and 123.8 behind the 'arrival' camera on purpose: the SW sky is bright haze and a bolt would not read there.
- For the storm.js engineer: a close strike (amp >= 1.4) saturates the whole cloud base to white for about 3 frames at the stroke peak. The bolt reads from the next frames on.

ISSUES
- Bolts are drawn over the funnel and clouds, so a bolt behind the wall still shows through.
- Not mine: the X3595 warning and the particles.js 404.
- Black rectangles in some contact sheets were transient and not mine; they reproduced with lightning hidden, then vanished.

BEST PNGs
- out/shots/lightning/r2h_sheet.png (low knoll camera, bolts behind wheat)
- out/shots/lightning/r2c_sheet.png (eye crawlers, big bolt at 111.29)
- out/shots/rain/r2f_sheet.png (rain at 116 / 124.5 / 128.5 / 190)