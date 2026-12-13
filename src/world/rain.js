// =====================================================================================================
// RAIN - near-field rain for THE EYE.  Everything is a pure function of film time + the camera pose.
//
//  * Streaks: three camera-centred, world-fixed periodic volumes (near / mid / far) of instanced streaks. A
//    drop's position is derived from its instance randoms + time only (no simulation): it falls at terminal
//    speed through a periodic column; the horizontal wind is applied as a height-shear (x = x0 - u/vfall * y) so
//    the drop follows windAt() of its column and the result is deterministic after seeks. The streak is drawn
//    along its true 3D velocity with length = |v| * shutter (soft-limited). Sub-pixel thin streaks keep a Gaussian
//    footprint with energy-conserving alpha (no shimmer); near streaks are widened/dimmed like the DOF would.
//    Lit by ambient + fog tint, the (cloud-shadowed) sun with a forward-scatter lobe, and strongly by lightning.
//  * Splashes: a camera-centred grid of tiny crowns/rings on the terrain (or the wheat canopy).
//  * Spray: low wind-driven mist cards drifting over the field.
//  * Curtains: two big cylindrical shells with procedural falling hairlines for the mid distance (the
//    atmosphere renderer owns the far shafts).
// Everything is drawn into ctx.overlay with a manual depth test against GLSL.sceneDepth.
// Public: RainModule { init, update, setQuality, intensityAt(x,z), intensity }
// Dev URL params: ?rain=0..1 forces the intensity, ?rainmask=<bits> 1 streaks 2 splashes 4 spray 8 curtains.
// =====================================================================================================
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { mulberry32 } from '../core/math.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------------------------------
// shared GLSL: light scattered by rain towards the camera (vertex-shader side, so no GLSL.light here)
// ---------------------------------------------------------------------------------------------------
const RAIN_LIGHT = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbTop;
uniform vec3 uAmbBottom;
uniform float uAmbIntensity;
uniform vec4 uLightA;
uniform vec3 uLightColor;
uniform sampler2D uCloudShadow;
uniform vec4 uCloudShadowRect;
uniform vec3 uTint;      // fog colour (what the drops refract)
float rainCloudShadow(vec3 wp) {
  vec2 uv = (wp.xz - uCloudShadowRect.xy) / uCloudShadowRect.zw;
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) return 1.0;
  return texture2D(uCloudShadow, uv).r;
}
// V = unit vector from the camera towards the drop
vec3 rainLight(vec3 P, vec3 V) {
  vec3 amb = mix(uAmbBottom, uAmbTop, 0.6) * uAmbIntensity;
  float cs = max(dot(V, uSunDir), 0.0);
  float ph = 0.10 + 0.5 * cs * cs + 1.2 * pow(cs, 4.0) + 3.0 * pow(cs, 14.0);
  vec3 sun = uSunColor * rainCloudShadow(P) * ph * 0.22;
  float lc = max(dot(V, normalize(uLightA.yzw)), 0.0);
  vec3 flash = uLightColor * uLightA.x * (0.75 + 0.6 * lc * lc) * 0.7;
  return amb * 0.55 + uTint * 0.80 + sun * 1.3 + flash;
}
`;
const RAIN_VS_COMMON = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.wind}
${RAIN_LIGHT}
`;

// ---------------------------------------------------------------------------------------------------
// streaks
// ---------------------------------------------------------------------------------------------------
const STREAK_VERT = /* glsl */ `
${RAIN_VS_COMMON}
attribute vec4 aR;
uniform vec4 uBox;      // B (half size xz, m), H (height, m), width (m), alpha
uniform vec4 uRainP;    // intensity, shutter (s), terminal speed (m/s), max streak length (m)
uniform vec4 uStyle;    // min sigma px, slant knee (m/s), near fade distance (m), sheet strength
uniform vec4 uDof;      // focus (m), aperture, max blur radius (px at 1080), unused
varying vec4 vCol;
varying vec2 vUv;
varying float vZ;

void main() {
  float B = uBox.x, H = uBox.y;
  vec2 cam = uCamPos.xz;
  float rv = fract(aR.w * 7.13);
  float fall = uRainP.z * (0.86 + 0.28 * rv);
  vec2 base = (aR.xy - 0.5) * (2.0 * B);
  vec2 anchor = base + (2.0 * B) * floor((cam - base + B) / (2.0 * B));        // world-fixed lattice, image nearest to the camera
  // rain comes in drifting sheets: local density modulates which instances are alive
  float sheet = 1.0 + uStyle.w * (vnoise((anchor - uWind.xy * uWindPhase * 1.2) * 0.035 + 7.0) * 1.6 - 0.8);
  float thr = uRainP.x * sheet;
  if (aR.w > thr) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float alive = 1.0 - smoothstep(thr - 0.07, thr, aR.w);                          // drops fade in as the rain builds (no popping)
  vec3 w = windAt(vec3(anchor.x, uCamPos.y, anchor.y));
  vec2 uh = w.xz / (1.0 + length(w.xz) / uStyle.y);                              // soft knee: strong wind -> steep but not horizontal streaks
  float yw = aR.z * H - fall * uTime;
  yw += H * floor((uCamPos.y - yw + 0.5 * H) / H);
  float y01 = (yw - (uCamPos.y - 0.5 * H)) / H;
  vec2 pxz = anchor - (uh / fall) * yw;                                         // height shear: the drop follows the wind of its column
  pxz += (2.0 * B) * floor((cam - pxz + B) / (2.0 * B));
  vec3 P = vec3(pxz.x, yw, pxz.y);

  vec3 vel = vec3(uh.x, -fall + 0.25 * w.y, uh.y);
  float sp = length(vel);
  vec3 dir = vel / max(sp, 1e-3);
  float lf = 0.6 + 0.8 * fract(aR.w * 5.9 + aR.y * 3.1);
  float len = uRainP.w * tanh(sp * uRainP.y * lf / uRainP.w);
  vec3 vA = (viewMatrix * vec4(P, 1.0)).xyz;
  vec3 vB = (viewMatrix * vec4(P - dir * len, 1.0)).xyz;
  float nearZ = 0.3;
  float dA = -vA.z - nearZ, dB = -vB.z - nearZ;
  if (dA <= 0.0 && dB <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (dA <= 0.0) { float k = dB / (dB - dA); vA = vB + (vA - vB) * k; }
  else if (dB <= 0.0) { float k = dA / (dA - dB); vB = vA + (vB - vA) * k; }
  vec4 cA = projectionMatrix * vec4(vA, 1.0);
  vec4 cB = projectionMatrix * vec4(vB, 1.0);
  vec3 sA = vec3((cA.xy / cA.w * 0.5 + 0.5) * uResolution, cA.z / cA.w);
  vec3 sB = vec3((cB.xy / cB.w * 0.5 + 0.5) * uResolution, cB.z / cB.w);
  float zm = max(-(vA.z + vB.z) * 0.5, nearZ);
  float focal = projectionMatrix[1][1] * uResolution.y * 0.5;
  float pxm = focal / zm;
  float resK = max(0.6, uResolution.y / 1080.0);
  // width: true projected width, thin ones keep a minimum gaussian sigma with energy-conserving alpha
  float wTrue = uBox.z * (0.6 + 0.8 * fract(aR.w * 13.7 + aR.x * 5.0)) * pxm;
  float coc = abs(1.0 / uDof.x - 1.0 / zm) * uDof.x;
  coc = zm < uDof.x ? min(coc, 1.6) : min(coc, 1.0);
  float blur = coc * uDof.y * uDof.z * resK * 0.5;                              // std-dev of the DOF disc
  float sig = max(uStyle.x * resK, wTrue * 0.4) ;
  sig = sqrt(sig * sig + blur * blur);
  float cover = mix(0.42, 1.0, min(1.0, wTrue / (sig * 2.5)));
  vec2 ab = sA.xy - sB.xy;
  float l = length(ab);
  vec2 d2 = l > 1e-3 ? ab / l : vec2(0.0, 1.0);
  float lMin = 3.0 * resK;
  if (l < lMin) { sB.xy = sA.xy - d2 * lMin; }
  vec2 n2 = vec2(-d2.y, d2.x);
  float hw = sig * 3.0 + 0.75;
  vec2 ext = d2 * hw * 0.6;                                                     // little cap so the head/tail ends are round
  vec2 pos = mix(sB.xy - ext, sA.xy + ext, position.x) + n2 * position.y * hw;
  gl_Position = vec4(pos / uResolution * 2.0 - 1.0, mix(sB.z, sA.z, position.x), 1.0);
  vUv = vec2(position.x, position.y);
  vZ = zm;
  // fades: box edges (horizontal and vertical), near-camera, per-drop brightness variation
  vec2 rel = P.xz - cam;
  float edge = max(abs(rel.x), abs(rel.y)) / B;
  float fade = (1.0 - smoothstep(0.72, 1.0, edge)) * smoothstep(0.0, 0.08, y01) * (1.0 - smoothstep(0.92, 1.0, y01));
  fade *= smoothstep(0.35, uStyle.z, zm);
  vec3 V = normalize(P - uCamPos);
  vec3 L = rainLight(P, V);
  float a = uBox.w * fade * alive * cover * (0.5 + 0.5 * fract(aR.w * 3.7 + aR.x * 11.0));
  vCol = vec4(L, a);
}
`;
const STREAK_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
varying vec4 vCol;
varying vec2 vUv;
varying float vZ;
void main() {
  float across = exp(-4.5 * vUv.y * vUv.y);
  float along = smoothstep(0.0, 0.45, vUv.x) * (0.7 + 0.3 * vUv.x);
  float a = vCol.a * across * along;
  if (a < 0.002) discard;
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  a *= clamp((zs - vZ) / 0.4 + 0.25, 0.0, 1.0);
  gl_FragColor = vec4(vCol.rgb * a, a);
}
`;

// ---------------------------------------------------------------------------------------------------
// ground splashes (rings + crowns) - a camera-centred grid of cells, each emitting a splash every cycle
// ---------------------------------------------------------------------------------------------------
const SPLASH_VERT = /* glsl */ `
${RAIN_VS_COMMON}
${GLSL.terrain}
${GLSL.ground}
${GLSL.swath}
attribute vec2 aCell;
uniform vec4 uSp;       // cell size (m), grid radius (m), density, canopy height (m)
varying vec4 vInfo;     // age01, squash, alpha, seed
varying vec3 vCol;
varying vec2 vUv;
varying vec2 vZS;       // view depth, tolerance
void main() {
  float c = uSp.x;
  vec2 camCell = floor(uCamPos.xz / c);
  vec2 cell = camCell + aCell;
  float T = 0.46;
  vec2 hc = hash22(cell * 1.37 + 11.0);
  float tt = uTime / T + hc.x;
  float n = floor(tt);
  float age01 = fract(tt);
  vec3 rnd = hash33(vec3(cell, n * 0.731 + hc.y * 5.0));
  float life = 0.62;
  if (rnd.z > uSp.z || age01 > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec2 xz = (cell + rnd.xy) * c;
  float d = length(xz - uCamPos.xz);
  if (d > uSp.y) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  GroundInfo g = groundAt(xz);
  float canopy = uSp.w * clamp(g.wheat * (1.0 - g.road) * (1.0 - g.clear), 0.0, 1.0);
  canopy *= 1.0 - 0.75 * lodgeAt(xz).x;
  vec3 P = vec3(xz.x, terrainHeight(xz) + canopy + 0.02, xz.y);
  float a01 = age01 / life;
  float size = (0.034 + 0.036 * rnd.z / max(uSp.z, 0.05)) * (0.7 + 0.6 * hc.y);
  vec4 vp = viewMatrix * vec4(P, 1.0);
  if (-vp.z < 0.3) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  float focal = projectionMatrix[1][1] * uResolution.y * 0.5;
  float pxm = focal / -vp.z;
  float S = max(size, 1.4 / pxm);
  vec3 Vv = normalize(P - uCamPos);
  vp.xy += position.xy * S * 2.4;
  gl_Position = projectionMatrix * vp;
  vUv = position.xy * 2.4;
  float squash = clamp(abs(Vv.y) * 1.1 + 0.08, 0.08, 1.0);
  float fade = 1.0 - smoothstep(0.6 * uSp.y, uSp.y, d);
  vInfo = vec4(a01, squash, fade * (1.0 - a01 * a01), rnd.x * 7.0 + hc.y * 13.0);
  vCol = rainLight(P, Vv);
  vZS = vec2(-vp.z, S * 2.4 * (1.0 - squash) + 0.08);
}
`;
const SPLASH_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
varying vec4 vInfo;
varying vec3 vCol;
varying vec2 vUv;
varying vec2 vZS;
void main() {
  float a01 = vInfo.x, sq = vInfo.y;
  vec2 q = vUv;
  // ring on the ground plane, seen as a flat ellipse centred on the impact point
  float r0 = 0.10 + 0.62 * sqrt(a01);
  vec2 e = vec2(q.x, q.y / max(sq, 0.08));
  float re = length(e);
  float ring = exp(-pow((re - r0) / (0.05 + 0.05 * a01), 2.0)) * (1.0 - a01) * (1.0 - a01);
  // crown: a handful of droplets thrown up and out on ballistic arcs
  float crown = 0.0;
  for (int i = 0; i < 6; i++) {
    float fi = float(i);
    float ang = (fi + 0.5 * fract(vInfo.w + fi * 0.37)) * 1.0472 + vInfo.w;
    float spread = (0.25 + 0.55 * fract(vInfo.w * 1.7 + fi * 0.31)) * sqrt(a01) * 1.4;
    float h = (1.0 - (a01 * 2.0 - 1.0) * (a01 * 2.0 - 1.0)) * 0.55 * (0.5 + fract(vInfo.w + fi * 0.113));
    vec2 p = vec2(cos(ang) * spread, h * (0.45 + 0.55 * sq) + sin(ang) * spread * sq * 0.5);
    vec2 dd = q - p;
    crown += exp(-dot(dd, dd) * 520.0 * (1.0 - 0.5 * a01)) * (1.0 - a01 * 0.7);
  }
  float core = exp(-dot(q, q) * 90.0) * (1.0 - smoothstep(0.0, 0.25, a01));
  float v = ring * 0.40 + crown * 0.8 + core * 0.6;
  float a = clamp(v, 0.0, 1.0) * vInfo.z * 0.6;
  if (a < 0.003) discard;
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  a *= clamp((zs - vZS.x + vZS.y) / (0.1 + 0.4 * vZS.y), 0.0, 1.0);
  vec3 col = vCol * 1.5 + vec3(0.03);
  gl_FragColor = vec4(col * a, a * 0.8);
}
`;

// ---------------------------------------------------------------------------------------------------
// spray / low mist: flat, wind-driven cards near the ground
// ---------------------------------------------------------------------------------------------------
const SPRAY_VERT = /* glsl */ `
${RAIN_VS_COMMON}
${GLSL.terrain}
attribute vec4 aR;
uniform vec4 uSpr;      // box half size (m), cycle time (s), intensity, size (m)
varying vec4 vCol;
varying vec2 vUv;
varying vec2 vSeed;
varying vec2 vZS;
void main() {
  float B = uSpr.x, Tc = uSpr.y;
  vec2 cam = uCamPos.xz;
  vec2 base = (aR.xy - 0.5) * (2.0 * B);
  vec2 anchor = base + (2.0 * B) * floor((cam - base + B) / (2.0 * B));
  vec3 w = windAt(vec3(anchor.x, 1.0, anchor.y));
  float spd = length(w.xz);
  float cyc = fract(aR.z + uTime / (Tc * (0.8 + 0.4 * aR.w)));
  vec2 xz = anchor + w.xz * 0.8 * (cyc - 0.5) * Tc;                             // drifts with the local wind during its life
  xz += (2.0 * B) * floor((cam - xz + B) / (2.0 * B));
  float life = sin(3.14159 * cyc);
  float h = terrainHeight(xz) + 0.12 + 0.8 * fract(aR.w * 5.3);
  vec3 P = vec3(xz.x, h, xz.y);
  vec3 Vv = P - uCamPos;
  float dist = length(Vv);
  if (dist < 1.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  Vv /= dist;
  vec3 rightV = cross(vec3(0.0, 1.0, 0.0), Vv);
  float rl = length(rightV);
  rightV = rl > 1e-3 ? rightV / rl : vec3(1.0, 0.0, 0.0);
  float S = uSpr.w * (0.7 + 0.8 * fract(aR.w * 9.1)) * (0.55 + 0.45 * life);
  float stretch = 1.0 + clamp(spd / 14.0, 0.0, 1.2);
  vec2 q = position.xy;
  vec3 Pw = P + rightV * (q.x * S * stretch) + vec3(0.0, 1.0, 0.0) * (q.y * S * 0.32);
  vec4 vp = viewMatrix * vec4(Pw, 1.0);
  gl_Position = projectionMatrix * vp;
  vUv = q;
  vSeed = vec2(aR.w * 17.0, aR.x * 13.0);
  vZS = vec2(-vp.z, S);
  float fade = (1.0 - smoothstep(0.55 * B, B, length(P.xz - cam))) * life;
  fade *= smoothstep(1.0, 4.0, dist);
  vCol = vec4(rainLight(P, Vv) * 0.9 + vec3(0.015), uSpr.z * fade * 0.7);
}
`;
const SPRAY_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
varying vec4 vCol;
varying vec2 vUv;
varying vec2 vSeed;
varying vec2 vZS;
void main() {
  float r = length(vUv);
  float n = vnoise(vUv * 2.3 + vSeed + uTime * 0.35) * 0.6 + vnoise(vUv * 5.1 - vSeed) * 0.4;
  float a = vCol.a * smoothstep(1.0, 0.0, r) * (0.35 + 0.9 * n);
  if (a < 0.002) discard;
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  a *= clamp((zs - vZS.x) / (0.6 + vZS.y) + 0.5, 0.0, 1.0);
  gl_FragColor = vec4(vCol.rgb * a, a);
}
`;

// ---------------------------------------------------------------------------------------------------
// mid-distance curtains: large cylindrical shells around the camera with procedural falling hairlines
// ---------------------------------------------------------------------------------------------------
const CURTAIN_VERT = /* glsl */ `
${RAIN_VS_COMMON}
uniform vec4 uCur;      // radius, y0 (m, absolute), y1 (m), slant knee
varying vec3 vW;
varying vec2 vUv;
varying float vK;       // streak shear: tangential wind / terminal speed
varying vec3 vL;
void main() {
  float ang = position.x * 6.2831853;
  vec3 tang = vec3(-sin(ang), 0.0, cos(ang));
  vec3 P = vec3(uCamPos.x + cos(ang) * uCur.x, mix(uCur.y, uCur.z, position.y), uCamPos.z + sin(ang) * uCur.x);
  vec3 w = windAt(vec3(uCamPos.x, uCamPos.y, uCamPos.z));
  vec2 uh = w.xz / (1.0 + length(w.xz) / uCur.w);
  vK = dot(vec3(uh.x, 0.0, uh.y), tang) / 8.6;
  vL = rainLight(P, normalize(P - uCamPos));
  vW = P;
  vUv = vec2(position.x, position.y);
  gl_Position = projectionMatrix * viewMatrix * vec4(P, 1.0);
}
`;
const CURTAIN_FRAG = /* glsl */ `
${GLSL.header}
${GLSL.common}
${GLSL.sceneDepth}
uniform vec4 uCur;
uniform vec4 uCurP;     // intensity, terminal speed, shutter, brightness
varying vec3 vW;
varying vec2 vUv;
varying float vK;
varying vec3 vL;
// one layer of falling hairlines on a cylinder: (arc, y) -> coverage
float streakLayer(float arc, float y, float yr, float k, float scale, float speed, float lenM, float seed) {
  float cx = (arc + k * yr) / scale;
  float cell = floor(cx);
  float fx = fract(cx);
  vec2 h = hash22(vec2(cell, seed));
  float yy = y + speed * uTime * (0.9 + 0.2 * h.x);
  float period = 9.0 + 14.0 * h.y;
  float cy = floor(yy / period);
  vec2 h2 = hash22(vec2(cell * 1.7 + cy * 13.1, seed + 3.0));
  float yc = fract(yy / period) * period;
  float dy = yc - h2.x * period;                             // along the fall direction (positive = above the head)
  float along = smoothstep(0.0, 0.5, dy) * smoothstep(lenM, lenM * 0.25, dy);
  float across = exp(-pow((fx - (0.25 + 0.5 * h2.y)) * 2.6, 2.0) * 9.0);
  float on = step(h2.y * 0.6 + 0.2, uCurP.x * 0.95 + 0.1);
  return along * across * on;
}
void main() {
  float R = uCur.x;
  float arc = vUv.x * 6.2831853 * R;
  float y = vW.y;
  float yr = clamp(y - uCamPos.y, -16.0, 16.0);
  float c = streakLayer(arc, y, yr, vK, 0.55, uCurP.y, 6.5, 1.0);
  c += streakLayer(arc, y, yr, vK, 0.9, uCurP.y * 0.97, 7.5, 5.0) * 0.8;
  float h = vW.y - uCamPos.y;
  float vfade = sstep(-6.0, 6.0, h) * (1.0 - sstep(14.0, 38.0, h));
  vfade = clamp(vfade + 0.5 * (1.0 - sstep(-6.0, 6.0, h)) * sstep(-80.0, -8.0, h), 0.0, 1.0);
  float gust = 0.55 + 0.45 * vnoise(vec2(vUv.x * 40.0 * (R / 120.0), uTime * 0.2));
  float a = clamp(c, 0.0, 1.0) * uCurP.x * vfade * gust * uCurP.w;
  if (a < 0.002) discard;
  float zs = linearizeDepth(sceneDepthRaw(gl_FragCoord.xy / uResolution));
  float zf = length(vW - uCamPos);
  a *= clamp((zs - zf) / 6.0, 0.0, 1.0);
  gl_FragColor = vec4(vL * a, a);
}
`;

// ---------------------------------------------------------------------------------------------------
// the module
// ---------------------------------------------------------------------------------------------------
const LAYERS = [
  // B: half box (m), H: height (m), N: instances at full intensity, width (m), alpha, minSigma (px)
  { name: 'near', B: 7, H: 12, N: 6500, width: 0.0042, alpha: 0.56, sig: 0.75, seed: 11, order: 12 },
  { name: 'mid', B: 26, H: 28, N: 28000, width: 0.0034, alpha: 0.42, sig: 0.70, seed: 23, order: 11 },
  { name: 'far', B: 72, H: 48, N: 42000, width: 0.0036, alpha: 0.30, sig: 0.65, seed: 37, order: 10 },
];
const SPLASH_R = 11.0, SPLASH_CELL = 0.32;
const SPRAY_N = 160;
const SHUTTER = 1 / 60;

export class RainModule {
  constructor(ctx) {
    this.ctx = ctx;
    this.layers = [];
    this.intensity = 0;
    this.density = 1;
    this.debug = { instances: 0, intensity: 0 };
    const qs = typeof location !== 'undefined' ? new URLSearchParams(location.search) : null;
    this.mask = qs && qs.has('rainmask') ? parseInt(qs.get('rainmask'), 10) : 15;     // dev: 1 streaks, 2 splashes, 4 spray, 8 curtains
    this.force = qs && qs.has('rain') ? parseFloat(qs.get('rain')) : -1;             // dev: force intensity
    this._eye = { r: 100, fx: 0, fz: 0, base: 0 };
    this.uTint = { value: new THREE.Vector3(0.3, 0.3, 0.3) };
    this.uDof = { value: new THREE.Vector4(10, 0, 14, 0) };
  }

  async init() {
    const ctx = this.ctx;
    const quad = (x0, x1, y0, y1) => {
      const g = new THREE.InstancedBufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([x0, y0, 0, x1, y0, 0, x1, y1, 0, x0, y1, 0]), 3));
      g.setIndex([0, 1, 2, 0, 2, 3]);
      return g;
    };
    const mk = (vs, fs, uniforms, extra = {}) => new THREE.ShaderMaterial({
      vertexShader: vs, fragmentShader: fs, uniforms: ctx.uniforms({ uTint: this.uTint, ...uniforms }),
      transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, ...extra,
    });

    // --- streak layers
    for (const L of LAYERS) {
      const rng = mulberry32(L.seed * 7919 + 17);
      const geo = quad(0, 1, -1, 1);
      const arr = new Float32Array(L.N * 4);
      for (let i = 0; i < arr.length; i++) arr[i] = rng();
      geo.setAttribute('aR', new THREE.InstancedBufferAttribute(arr, 4));
      geo.instanceCount = 0;
      const u = {
        uBox: { value: new THREE.Vector4(L.B, L.H, L.width, L.alpha) },
        uRainP: { value: new THREE.Vector4(0, SHUTTER, 8.6, 0.4) },
        uStyle: { value: new THREE.Vector4(L.sig, 36, L.name === 'near' ? 2.2 : 0.9, 0.55) },
        uDof: this.uDof,
      };
      const mesh = new THREE.Mesh(geo, mk(STREAK_VERT, STREAK_FRAG, u));
      mesh.frustumCulled = false; mesh.renderOrder = L.order; mesh.visible = false;
      ctx.overlay.add(mesh);
      this.layers.push({ L, geo, mesh, u });
    }

    // --- splashes
    {
      const cells = [];
      const n = Math.ceil(SPLASH_R / SPLASH_CELL);
      for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) if (i * i + j * j <= n * n) cells.push(i, j);
      const geo = quad(-1, 1, -1, 1);
      geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(new Float32Array(cells), 2));
      geo.instanceCount = cells.length / 2;
      this.uSp = { value: new THREE.Vector4(SPLASH_CELL, SPLASH_R, 0, 0.9) };
      this.splash = new THREE.Mesh(geo, mk(SPLASH_VERT, SPLASH_FRAG, { uSp: this.uSp }));
      this.splash.frustumCulled = false; this.splash.renderOrder = 13; this.splash.visible = false;
      ctx.overlay.add(this.splash);
    }

    // --- spray
    {
      const rng = mulberry32(777);
      const geo = quad(-1, 1, -1, 1);
      const arr = new Float32Array(SPRAY_N * 4);
      for (let i = 0; i < arr.length; i++) arr[i] = rng();
      geo.setAttribute('aR', new THREE.InstancedBufferAttribute(arr, 4));
      geo.instanceCount = SPRAY_N;
      this.uSpr = { value: new THREE.Vector4(40, 5.0, 0, 3.4) };
      this.spray = new THREE.Mesh(geo, mk(SPRAY_VERT, SPRAY_FRAG, { uSpr: this.uSpr }));
      this.spray.frustumCulled = false; this.spray.renderOrder = 9; this.spray.visible = false;
      ctx.overlay.add(this.spray);
    }

    // --- mid-distance curtains
    {
      const SEG = 96;
      const pos = [], idx = [];
      for (let i = 0; i <= SEG; i++) { pos.push(i / SEG, 0, 0, i / SEG, 1, 0); }
      for (let i = 0; i < SEG; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
      this.curtains = [];
      for (const R of [95, 190]) {
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(pos), 3));
        geo.setIndex(idx);
        const uCur = { value: new THREE.Vector4(R, -60, 260, 36) };
        const uCurP = { value: new THREE.Vector4(0, 8.6, SHUTTER, 0.34) };
        const mesh = new THREE.Mesh(geo, mk(CURTAIN_VERT, CURTAIN_FRAG, { uCur, uCurP }, { side: THREE.DoubleSide }));
        mesh.frustumCulled = false; mesh.renderOrder = 8; mesh.visible = false;
        ctx.overlay.add(mesh);
        this.curtains.push({ mesh, uCur, uCurP, R });
      }
    }
    this.setQuality(ctx.quality);
  }

  setQuality(q) {
    this.density = q && q.density !== undefined ? q.density : 1;
    this.dof = !!(q && q.dof);
  }

  /** rain intensity 0..1 at a world position (x,z): the camera-centred value outside the eye, ~0 inside the eye */
  intensityAt(x, z) {
    const e = this._eye;
    const r = Math.hypot(x - e.fx, z - e.fz) / Math.max(e.r, 1);
    const mask = 1 - smooth(0.55, 1.35, r);
    return clamp(e.base * (1 - 0.97 * mask), 0, 1);
  }

  update(state, dt) {
    this.setQuality(this.ctx.quality);
    const I = this.force >= 0 ? this.force : clamp(state.storm.rain.here, 0, 1);
    this.intensity = I;
    // remember the un-eyed base intensity so that intensityAt() works for other points
    const f = state.storm.funnel, e = this._eye;
    e.fx = f.pos.x; e.fz = f.pos.z; e.r = Math.max(state.storm.eye.radius, 1);
    const eyeAmt = state.storm.eye.amount;
    if (eyeAmt < 0.95) e.base = I / (1 - 0.97 * eyeAmt);
    this.debug.intensity = I;
    const on = I > 0.004;
    const dens = this.density;
    const fog = state.fog.color;
    this.uTint.value.set(fog.r, fog.g, fog.b);
    this.uDof.value.set(Math.max(0.3, state.cam.focusDist), this.dof ? state.cam.aperture : 0, 14, 0);
    let inst = 0;
    for (const ly of this.layers) {
      const L = ly.L;
      const n = Math.min(L.N, Math.ceil(L.N * clamp(dens / 1.0, 0.12, 1.2) * clamp(I * 1.6 + 0.03, 0, 1)));
      ly.geo.instanceCount = n;
      ly.mesh.visible = on && n > 8 && (this.mask & 1) !== 0;
      ly.u.uRainP.value.set(clamp(I * 1.25, 0, 1.0), SHUTTER, 8.6, 0.4);
      inst += n;
    }
    this.debug.instances = inst;
    // splashes: probability per cell per cycle
    this.uSp.value.z = clamp(I * 0.9, 0, 1) * clamp(dens / 1.0, 0.3, 1.2);
    this.splash.visible = on && (this.mask & 2) !== 0;
    // spray
    this.uSpr.value.z = I * I * (0.35 + 0.65 * smooth(4, 22, state.wind.speed));
    this.spray.visible = I > 0.05 && (this.mask & 4) !== 0;
    // curtains
    for (const c of this.curtains) {
      c.uCurP.value.set(I, 8.6, SHUTTER, 0.30);
      c.uCur.value.y = state.cam.pos.y - 90;
      c.uCur.value.z = state.cam.pos.y + 320;
      c.mesh.visible = I > 0.02 && (this.mask & 8) !== 0;
    }
  }
}
