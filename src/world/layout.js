// World layout constants. Metres. +y up, +x east, -z NORTH.  Origin = the subject's feet (knoll top).
// Everything that needs to agree about "where things are" reads this file.
import { terrainHeight } from './terrain_height.js';

export const SUBJECT = {
  x: 0, z: 0,
  height: 1.74,       // metres, head top
  eye: 1.62,
  yaw0: 0.0,          // radians; 0 = facing north (-z); positive yaw turns toward west (counter-clockwise seen from above)
};

// ---- storm ------------------------------------------------------------------------------------
// The tornado/mesocyclone travels along a straight track that passes exactly through the subject.
// Signed distance D along the track: D>0 = not yet arrived (north-north-east of the subject),
// D=0 = directly over the subject, D<0 = already past (south-south-west).
export const STORM = {
  travel: { x: -0.3611, z: 0.9325 },   // unit vector of travel direction (toward SSW)
  startDist: 7600,
};
export function stormTrackPoint(D, out = [0, 0]) {
  out[0] = -STORM.travel.x * D;
  out[1] = -STORM.travel.z * D;
  return out;
}
/** Signed distance along the track of the point closest to (x,z) (D>0 = before the subject). */
export function trackParam(x, z) { return -(x * STORM.travel.x + z * STORM.travel.z); }
/** Perpendicular distance (signed, +ve to the west of the track) from (x,z) to the storm track. */
export function trackOffset(x, z) { return x * STORM.travel.z - z * STORM.travel.x; }

// ---- sun --------------------------------------------------------------------------------------
export const SUN = {
  azimuthDeg: 255,    // compass: 0 = N, 90 = E, 180 = S, 270 = W  (WSW low evening sun)
};

// ---- village ----------------------------------------------------------------------------------
export const VILLAGE = {
  center: { x: -330, z: -470 },
  radius: 200,                 // buildings live within this radius of the centre
  mainStreet: { from: [-470, -430], to: [-185, -505] },
  church: { x: -322, z: -508, towerHeight: 30, rotation: 0.26 },
  windmill: { x: -462, z: -388, height: 17 },
  barn: { x: -205, z: -452 },
  orchard: { x: -262, z: -392, r: 45 },
  pond: { x: -392, z: -436, r: 14 },
};

// ---- roads: polylines (x,z) with width (m). The first one is the track the subject stands on. ---
export const ROADS = [
  { name: 'track', width: 3.6, kind: 'dirt', pts: [[38, 135], [14, 52], [0, 0], [-14, -56], [-40, -132], [-84, -232], [-150, -330], [-232, -412], [-300, -455], [-330, -470]] },
  { name: 'main', width: 5.5, kind: 'packed', pts: [[-700, -396], [-585, -418], [-470, -430], [-330, -470], [-185, -505], [-20, -585], [140, -700], [320, -900], [520, -1180], [760, -1500], [1100, -2000]] },
  { name: 'lane_s', width: 4.0, kind: 'dirt', pts: [[-330, -470], [-352, -360], [-380, -240], [-440, -120], [-560, -20], [-720, 60]] },
  { name: 'lane_e', width: 3.4, kind: 'dirt', pts: [[-205, -452], [-130, -400], [-60, -330], [30, -300], [160, -290], [320, -330]] },
  { name: 'field_cross', width: 3.0, kind: 'dirt', pts: [[-300, 120], [-160, 90], [-40, 70], [14, 52], [120, 40], [260, 60], [420, 90]] },
];

// ---- hero wheat zone ---------------------------------------------------------------------------
// Everything within this radius of the subject is golden, ripe wheat (except roads); it blends into
// the patchwork of fields (see ground.js) between r0 and r1.
export const HERO_WHEAT = { r0: 170, r1: 250 };

// ---- camera framing helper ----------------------------------------------------------------------
export const groundY = (x, z) => terrainHeight(x, z);

// Heights of landmarks (computed once)
export const LANDMARK = {
  subjectY: terrainHeight(SUBJECT.x, SUBJECT.z),
  villageY: terrainHeight(VILLAGE.center.x, VILLAGE.center.z),
  churchY: terrainHeight(VILLAGE.church.x, VILLAGE.church.z),
  windmillY: terrainHeight(VILLAGE.windmill.x, VILLAGE.windmill.z),
};

// ---- world extents --------------------------------------------------------------------------------
export const WORLD = {
  farClip: 60000,
  nearClip: 0.2,
  terrainRadius: 30000,
};
