# lightning-rain (round 2) - notes

Owner files: src/world/lightning.js, src/world/rain.js. My test tools live in the session scratchpad (mshot.py = multi-frame shooter with
per-frame camera override + black-rectangle retry; abbench.py = interleaved A/B cost of a module via its `mask`); otherwise use tools/shot.py.

## Status
- [x] lightning: ribbon extinction sign fixed (far bolts were BRIGHTER), core/inner/halo HDR raised for the now-low post bloom, true cloud base
      (cloudBaseAt = storm.js baseY - wall-cloud lowering) used for the in-cloud softening and to lift a too-low bolt top into the cloud,
      far ground glow reduced, halo overdraw trimmed, low tier = one subdivision level less.
- [x] eye / in-cloud crawlers are now driven by the schedule (private createTimeline copy, same events as state.lightning.sheet), grow over
      0.5-0.9 s with a creeping glow, eye crawlers are AIMED at the inner wall point the film camera looks at (camera+funnel sampled at the
      event start time => seek-proof) and every channel point is snapped onto the wall (JS twin of funnelROut). Fallback = schedule position.
- [x] rain: brighter drop lighting (rain was invisible against the bright haze at 116-125), wider forward-scatter lobe, +20% alpha, soft
      instance fade (no popping while the intensity ramps), smaller/dimmer splash rings, 2x spray; quality read live (ctx.quality is mutated).
- [x] final A/B at 1080p high: lightning +0.2 ms (87.4, 111.15), ~0 (184); rain +0.3 / +0.1 / +0.3 ms (118 / 128 / 190).
- [ ] open: see "Requests" below (hero strikes are mostly outside the film cameras).

## Findings / decisions
- Hero strikes vs film cameras (screen x of the bolt at e.t+0.03): 58/59.9 off (profile shot looks E), 76.8/82.5/87.5x2 in frame (valley),
  90.7/97.6/104 at/over the left edge, 111.2 left third, 118.4 + 123.8 BEHIND the 'arrival' camera (looks SW, storm is NNE), 184/192/201
  behind the 'passing' camera, 221/232 out of frame. Positions are director-owned (timeline.js `rel`), see Requests.
- A bolt in front of the flash-lit white cloud is invisible for ~3 frames at the stroke peak (storm.js sheet light saturates), then reads.
- Black rectangles seen in some contact sheets are not from my modules (reproduced with ltmask=0, then vanished): transient.
- Warning X3595 (66,12-86) and the particles.js 404 are not mine (present with mods=terrain).
- storm.js cloud base = funnel.height + 110 - 430*smooth(.62,.95,growth)*(1-.8*smooth(.2,.9,decay)) * (1 - sstep(200,1800,|xz - (funnel+lean)|)).
- eye inner wall radius = funnelROut(y)*eyeFrac (~90 m at the ground -> ~240 m at the cloud base for W=250).

## Requests (timeline.js, numbers only; strike distances unchanged so thunder / shake / flash strength stay as they are)
  add(104.0,'cg',1.2,[-400,200]) -> [61,374]       add(111.2,'cg',1.4,[-200,150]) -> [492,618]      (lowwatch camera: bolts land in frame)
  rec: [184,1.4,[60,-260]] -> [31,-102]; [192,1.2,[-40,-420]] -> [73,-118]; [201,1.1,[120,-700]] -> [106,-373]; [221,0.8,[150,-1700]] -> [342,-883]
  Previewed in out/shots/lightning/r2j_proposed.png (184 / 192 are spectacular). 118.4 / 123.8 stay behind the 'arrival' camera on purpose:
  the SW sky there is bright haze and a bolt would not read (flash on the face + whiteout is the better picture).
- storm.js: a close strike (amp >= 1.4) saturates the whole cloud base to white at the stroke peak (~3 frames), the bolt only reads from
  the next frames on; if that is too strong cap the sheet light there.

## Next steps if cut off
- After the director applies the timeline `rel` changes: re-check 104.0 / 111.2 / 184 / 192 / 201 (preview: out/shots/lightning/r2j_proposed.png).
- Optional: bolts are drawn over the funnel/clouds (no volumetric occlusion); a bolt behind the wall still shows through.
