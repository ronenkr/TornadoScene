// =====================================================================================================
// THE STATE CONTRACT.
// `timeline.evaluate(t, state)` is a PURE FUNCTION OF TIME: it fills this object deterministically for
// film-time t (seconds). Nothing else mutates it. Visual modules and the audio engine only READ it.
//
// Units: metres, seconds, radians (unless a name says deg). World: +y up, +x east, -z NORTH.
// Colours are THREE.Color in LINEAR space and are scene-referred HDR multipliers where noted.
// Reference exposure ("HDR scale"): a diffuse white surface in full evening sun reads ~3.0, clear sky
// zenith ~0.35, horizon ~1.4, sun disc ~80, dark storm base ~0.06, ambient sky light ~0.3-0.6.
// =====================================================================================================
import * as THREE from 'three';

export function createState() {
  const V3 = () => new THREE.Vector3();
  const C = (r = 0, g = 0, b = 0) => new THREE.Color(r, g, b);
  return {
    // ---- time -----------------------------------------------------------------------------------
    t: 0,                // film time, seconds
    dt: 0,               // seconds since previous evaluate (0 on seek)
    duration: 240,
    act: 0,              // 0 calm, 1 approach, 2 eye, 3 passing/aftermath (integer)
    actT: 0,             // 0..1 progress within the act
    shot: 0,             // current shot index

    // ---- the subject (bystander) ---------------------------------------------------------------
    subject: {
      pos: V3(),         // feet (on terrain)
      yaw: 0,            // facing direction, radians. 0 = facing north (-z); +yaw rotates toward WEST (CCW from above)
      headYaw: 0,        // extra head turn relative to body (rad, +left)
      headPitch: 0,      // extra head pitch (rad, + = looking up)
      armRaise: 0,       // 0..1 right arm raised, palm open to the sky
      hood: 0,           // 0..1 how far the hood is pulled up (0 = down)
      lean: 0,           // 0..1 leaning into the wind (bracing)
      breath: 0,         // -1..1 slow breathing oscillation
    },

    // ---- camera (final, after shake) -----------------------------------------------------------
    cam: {
      pos: V3(), target: V3(), up: new THREE.Vector3(0, 1, 0),
      fov: 35,           // vertical field of view (deg)
      roll: 0,           // radians
      near: 0.2, far: 60000,
      shake: 0,          // 0..1 current shake intensity (already applied to pos/target; exposed for audio/FX)
      focusDist: 12,     // metres to the plane in focus (DOF)
      aperture: 0.5,     // 0..1 DOF strength
      speed: 0,          // m/s camera linear speed (for motion cues / audio)
    },

    // ---- sun / sky / atmosphere -----------------------------------------------------------------
    sun: {
      dir: new THREE.Vector3(0, 1, 0),   // unit vector TOWARD the sun
      elev: 0.2, azim: 4.4,              // radians (azim compass-style: 0=N, PI/2=E)
      color: C(1, 0.7, 0.4),             // linear radiance multiplier of direct light on the ground BEFORE cloud shadows
      disc: 1,                           // visibility/brightness multiplier of the sun disc in the sky
    },
    sky: {
      zenith: C(0.05, 0.1, 0.25), horizon: C(0.8, 0.5, 0.3), glow: C(1.0, 0.5, 0.2),
      stars: 0,                          // 0..1
    },
    amb: {                               // ambient (skylight) used for object lighting
      top: C(0.2, 0.25, 0.4), bottom: C(0.25, 0.2, 0.1), intensity: 1,
    },
    fog: {                               // aerial perspective / haze (used by the volumetric pass and any forward fog)
      color: C(0.6, 0.5, 0.45), density: 1.2e-4, heightFalloff: 1 / 600,
    },

    // ---- wind -------------------------------------------------------------------------------------
    // Ambient wind at the subject. The storm adds its own vortex/inflow field: see windAt() in
    // render/shaderlib.js (GLSL) and world/wind.js (JS), which both read these + storm.funnel.
    wind: {
      dir: new THREE.Vector3(0.5, 0, -0.85).normalize(),  // direction air moves TOWARD (horizontal, unit)
      speed: 2,          // m/s mean ambient wind at head height
      gust: 0.2,         // 0..1 gustiness
      turb: 0.2,         // 0..1 small-scale turbulence
      phase: 0,          // monotonically increasing phase driving travelling gust fronts (accumulated analytically)
    },

    // ---- the storm --------------------------------------------------------------------------------
    storm: {
      dist: 7600,        // signed distance (m) of the tornado from the subject along the track (>0 = still approaching)
      center: V3(),      // ground point under the mesocyclone
      heading: new THREE.Vector3(-0.3611, 0, 0.9325), // unit travel direction
      intensity: 0.8,    // 0..1 overall strength (coverage, darkness, rotation)
      growth: 0,         // 0..1 maturity of the storm structure (updraft tower, anvil, wall cloud)
      decay: 0,          // 0..1 weakening/clearing after the passage (breaks in cloud, mammatus, sunset light)
      funnel: {
        pos: V3(),       // ground position of the funnel axis
        touch: 0,        // 0 none | ~0.35 funnel cloud aloft | 1 condensed to ground with debris cloud
        width: 40,       // outer radius of the visible wall at ground level (m)
        eyeR: 10,        // radius of the calm/clear core at ground level (m)
        height: 1300,    // height of the funnel top / cloud base it attaches to (m AGL)
        lean: new THREE.Vector2(0, 0), // horizontal displacement (m) of the funnel top relative to its base
        spin: 1.2,       // wall angular speed at mid radius (rad/s)
        rope: 0,         // 0..1 rope-out/dissipation stage (narrow, tilted, dying)
        debris: 0,       // 0..1 dust/debris skirt strength at the ground
        vmax: 0,         // peak tangential wind speed (m/s) at the wall
      },
      eye: {
        amount: 0,       // 0..1 smooth: how deeply the SUBJECT/camera is inside the calm eye
        radius: 90,      // calm radius at ground level (m) around funnel.pos
      },
      rain: {
        here: 0,         // 0..1 rain intensity at the subject
        far: 1,          // 0..1 visible rain shafts under the storm
        slant: new THREE.Vector2(0, 0), // horizontal drift of falling rain (m/s, world xz)
      },
      hail: 0,           // 0..1 (optional visual/audio)
    },
    ground: {
      wet: 0,            // 0..1 wetness (darker, shinier ground and wheat)
      lodge: 0,          // 0..1 how much the storm swath has flattened crops (module reads track via layout.js)
    },

    // ---- lightning --------------------------------------------------------------------------------
    lightning: {
      flash: 0,          // global flash envelope NOW (0..~4); drives ambient/sun-like illumination spikes
      dir: new THREE.Vector3(0, 1, 0),  // unit direction (from subject) toward the strongest active flash
      color: C(0.75, 0.85, 1.0),
      active: [],        // [{id, kind:'cg'|'ic'|'cc', age, life, amp, seed, base:V3, top:V3, strokes:[{t,dur,amp}]}]  bolts to draw (<=4)
      sheet: [],         // [{pos:V3, radius:m, amp}] in-cloud illumination sources (<=3) for the volumetric pass
    },

    // ---- precipitation / misc ------------------------------------------------------------------------
    rainbow: 0,          // 0..1
    birds: 0,            // 0..1 flock activity (flee from the storm)
    villageLights: 0,    // 0..1 windows lit
    windmillSpeed: 0.3,  // rad/s sail rotation
    bell: 0,             // 0..1 church bell activity (visual swing; audio has its own)

    // ---- post / grade -----------------------------------------------------------------------------
    post: {
      exposure: 1.0,     // multiplier before tone mapping
      bloom: 0.6,        // 0..2
      vignette: 0.35,
      grain: 0.05,
      saturation: 1.0,
      contrast: 1.0,
      aberration: 0.15,  // chromatic aberration strength
      fade: 0,           // 0..1 fade to black
      whiteout: 0,       // 0..1 additive white flash on the final image
      shadowTint: C(0.9, 1.0, 1.1), highlightTint: C(1.1, 1.0, 0.9),   // multiplicative split-tone
      lensDirt: 0,       // 0..1 sun/lightning glare through the lens
    },

    // ---- audio hints (derived, for convenience) ------------------------------------------------------
    audio: {
      intensity: 0,      // 0..1 overall musical/dramatic intensity curve (score driver)
      calm: 1,           // 0..1 how serene the moment is (1 = pastoral/eye calm)
    },

    // ---- text overlays -----------------------------------------------------------------------------
    captions: [],        // [{id, text, alpha}] filled by the timeline
  };
}
