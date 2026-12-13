// GLSL for the village: one procedural surface shader (plaster / brick / stone / tile / slate / thatch / planks /
// corrugated / metal ...), a vertex-animated variant (shutters, signs, laundry, vane), window glass (lit windows), smoke.
// Material ids are written per vertex by village_geo.js (M.*).
import { GLSL } from '../render/shaderlib.js';

// ------------------------------------------------------------------------------------------------------
// static vertex shader (modelMatrix is used so the same program also serves the rotating sails / bell)
// ------------------------------------------------------------------------------------------------------
export const VERT_STATIC = /* glsl */ `
attribute vec4 aCol;
attribute vec4 aInfo;
varying vec3 vW;
varying vec3 vN;
varying vec4 vCol;
varying vec4 vInfo;
varying vec2 vUV;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  vec3 wn = mat3(modelMatrix) * normal;
  vN = dot(wn, wn) > 1e-10 ? normalize(wn) : vec3(0.0, 1.0, 0.0);
  vCol = aCol; vInfo = aInfo; vUV = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// movers: type 1 hinged panel (shutter), 2 hanging sign, 3 laundry cloth, 4 weather vane
export const VERT_MOVER = /* glsl */ `
${GLSL.header}${GLSL.common}${GLSL.wind}
attribute vec4 aCol;
attribute vec4 aInfo;
attribute vec4 aEx1;
attribute vec4 aEx2;
uniform float uVaneYaw;
varying vec3 vW;
varying vec3 vN;
varying vec4 vCol;
varying vec4 vInfo;
varying vec2 vUV;
vec3 rotAxis(vec3 v, vec3 a, float ang) { float c = cos(ang), s = sin(ang); return v * c + cross(a, v) * s + a * dot(a, v) * (1.0 - c); }
void main() {
  vec3 p = position;
  vec3 n = normal;
  float type = aEx1.w;
  vec3 hinge = aEx1.xyz;
  vec3 axis = aEx2.xyz;
  float amp = aEx2.w;
  vec3 wv = windAt(hinge + vec3(0.0, 2.0, 0.0));
  float ws = length(wv.xz);
  float wf = clamp(ws / 11.0, 0.0, 1.6);
  float ph = hash13(hinge * 1.37) * 6.283;
  if (type < 1.5) {
    // loose shutter: bangs about its hinge as gusts arrive
    float g = 0.55 * sin(uTime * (2.1 + ph * 0.2) + ph) + 0.45 * sin(uTime * 3.7 + ph * 1.9);
    float ang = amp * wf * (0.5 + 0.5 * g) * 1.4 + amp * 0.12 * sin(uTime * 0.7 + ph);
    p = hinge + rotAxis(p - hinge, axis, ang); n = rotAxis(n, axis, ang);
  } else if (type < 2.5) {
    // hanging sign: pendulum about the bracket axis
    float ang = amp * (0.06 + wf) * (sin(uTime * (1.3 + wf * 0.5) + ph) * 0.8 + 0.25) ;
    p = hinge + rotAxis(p - hinge, axis, ang); n = rotAxis(n, axis, ang);
  } else if (type < 3.5) {
    // laundry: anchor (clothes line) is in aEx1.xyz, hang length = anchor.y - p.y
    float hang = max(aEx1.y - p.y, 0.0);
    vec3 wl = windAt(hinge);
    vec2 w2 = wl.xz; float wsl = length(w2); vec2 wd = w2 / max(wsl, 0.001);
    float lean = clamp(wsl / 15.0, 0.0, 1.0);
    float a = lean * 1.25;
    // swing out downwind as a pendulum
    p.xz += wd * hang * sin(a) * 0.9;
    p.y = aEx1.y - hang * mix(1.0, cos(a), 0.9);
    // flutter ripples travelling along the sheet
    float k = dot(p.xz, vec2(2.3, 1.7));
    float fl = sin(k * 3.0 - uTime * (5.0 + wsl * 1.4) + ph) * 0.6 + sin(k * 7.1 - uTime * (9.0 + wsl * 2.0)) * 0.4;
    float fa = (0.02 + 0.22 * clamp(wsl / 12.0, 0.0, 1.5)) * amp * smoothstep(0.0, 0.5, hang);
    vec3 side = normalize(vec3(-wd.y, 0.0, wd.x) * 0.3 + normal * 1.0);
    p += normal * fl * fa;
    n = normalize(n + vec3(-fl * 0.6) * (vec3(wd.x, 0.3, wd.y)) * min(1.0, fa * 6.0));
  } else {
    // weather vane / cock: turn about the vertical through the hinge (amp = yaw the arrow was baked with)
    float va = uVaneYaw - amp + 0.10 * sin(uTime * 1.9 + ph) * (0.3 + wf);
    float c = cos(va), s = sin(va);
    vec3 d = p - hinge;
    p = hinge + vec3(d.x * c + d.z * s, d.y, -d.x * s + d.z * c);
    n = vec3(n.x * c + n.z * s, n.y, -n.x * s + n.z * c);
  }
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz;
  vN = normalize(mat3(modelMatrix) * n);
  vCol = aCol; vInfo = aInfo; vUV = uv;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

// ------------------------------------------------------------------------------------------------------
// fragment: procedural surfaces
// ------------------------------------------------------------------------------------------------------
export const FRAG_MAIN = /* glsl */ `
${GLSL.standard}
uniform float uLights;     // state.villageLights
uniform float uClock;      // hours (e.g. 19.7)
uniform float uDetail;     // 0..1 shading detail
varying vec3 vW;
varying vec3 vN;
varying vec4 vCol;
varying vec4 vInfo;
varying vec2 vUV;

float gRough; float gSpec; float gTrans; vec2 gGrad; vec3 gEmit; float gWet;

float lodW(float pix, float period) { return 1.0 - smoothstep(0.22, 0.62, pix / period); }

// normal perturbation from a height gradient (d h / d u, d h / d v) in surface metres
vec3 bumpN(vec3 N, vec3 p, vec2 uv, vec2 g) {
  vec3 dp1 = dFdx(p), dp2 = dFdy(p);
  vec2 duv1 = dFdx(uv), duv2 = dFdy(uv);
  vec3 dp2perp = cross(dp2, N), dp1perp = cross(N, dp1);
  vec3 T = dp2perp * duv1.x + dp1perp * duv2.x;
  vec3 B = dp2perp * duv1.y + dp1perp * duv2.y;
  float lt = dot(T, T), lb = dot(B, B);
  if (lt < 1e-14 || lb < 1e-14) return N;
  T *= inversesqrt(lt); B *= inversesqrt(lb);
  return normalize(N - T * g.x - B * g.y);
}

// ---- plaster / render -------------------------------------------------------------------------------
vec3 patPlaster(vec2 uv, vec3 base, float seed, float pix, float timber, float storey) {
  vec2 q = uv + seed * 37.0;
  float n1 = fbm3(q * 0.8);
  float lo = lodW(pix, 0.35), fine = lodW(pix, 0.05);
  vec3 c = base * (0.80 + 0.40 * n1);
  c *= 1.0 + ((vnoise(q * 6.0) - 0.5) * 0.20 * lo + (vnoise(q * 29.0) - 0.5) * 0.14 * fine);
  float st = vnoise(vec2(q.x * 3.2, q.y * 0.30));
  c *= 1.0 - 0.17 * smoothstep(0.55, 0.92, st) * mix(0.6, 1.0, lo);
  // splash / damp at the foot of the wall, algae in the shade
  float damp = 1.0 - smoothstep(0.0, 0.45 + 0.55 * n1, uv.y);
  c = mix(c, c * vec3(0.50, 0.48, 0.42), damp * 0.8);
  c = mix(c, vec3(0.06, 0.10, 0.03), damp * damp * 0.35 * smoothstep(0.35, 0.8, n1));
  // plaster loss exposing brick
  float lossN = fbm3(q * 1.9 + 7.0);
  float loss = smoothstep(0.70, 0.78, lossN) * smoothstep(0.0, 0.9, uv.y);
  if (loss > 0.01) {
    vec2 b = vec2(uv.x / 0.225 + 0.5 * mod(floor(uv.y / 0.075), 2.0), uv.y / 0.075);
    float h = hash12(floor(b) + seed * 3.0);
    vec3 brick = vec3(0.30, 0.10, 0.06) * (0.7 + 0.6 * h);
    c = mix(c, brick, loss * 0.85);
  }
  if (timber > 0.0) {
    // half-timbering: posts every 'timber' metres, rails at each storey, braces in alternate bays
    float bay = timber;
    float x = uv.x / bay;
    float cx = floor(x);
    float lx = (x - cx) * bay;
    float ly = mod(uv.y, storey);
    float wB = 0.075;
    float dPost = min(lx, bay - lx);
    float dRail = min(ly, storey - ly);
    float dRailMid = abs(ly - storey * 0.5) - 0.0;
    float lxm = mod(cx, 2.0) < 0.5 ? lx : bay - lx;
    float dBrace = abs(lxm * (storey * 0.5) - mod(ly, storey * 0.5) * bay) / length(vec2(bay, storey * 0.5));
    float dm = min(min(dPost, dRail), dBrace * 1.15);
    float beam = 1.0 - smoothstep(wB - 0.012, wB + 0.004 + pix * 0.6, dm);
    float above = step(0.35, uv.y);
    beam *= above;
    vec3 wood = vec3(0.075, 0.045, 0.026) * (0.7 + 0.6 * vnoise(vec2(uv.x * 40.0, uv.y * 2.0 + seed * 9.0)));
    c = mix(c, wood, beam * 0.96);
    gGrad += vec2(0.0);
  }
  gRough = 0.92; gSpec = 0.0; gTrans = 0.0;
  return c;
}

// ---- brick --------------------------------------------------------------------------------------------
vec3 patBrick(vec2 uv, vec3 base, float seed, float pix) {
  float row = floor(uv.y / 0.075);
  vec2 b = vec2(uv.x / 0.225 + 0.5 * mod(row, 2.0), uv.y / 0.075);
  vec2 id = floor(b), f = fract(b);
  float h = hash12(id + seed * 13.0);
  float ex = min(f.x, 1.0 - f.x) * 0.225, ey = min(f.y, 1.0 - f.y) * 0.075;
  float e = min(ex, ey);
  float wb = lodW(pix, 0.075);
  float body = smoothstep(0.003, 0.006 + pix * 0.5, e);
  vec3 mortar = vec3(0.36, 0.33, 0.28);
  vec3 bc = base * mix(0.68, 1.28, h) * (0.88 + 0.24 * vnoise(uv * 14.0));
  vec3 avg = mix(mortar, base, 0.9);
  vec3 c = mix(mortar, bc, body);
  c = mix(avg * (0.9 + 0.2 * fbm3(uv * 0.9 + seed * 9.0)), c, wb);
  c *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.5, uv.y)) * 0.6;
  float dh = (1.0 - body) * 0.0;
  float t = clamp(e / 0.01, 0.0, 1.0);
  float ds = 6.0 * t * (1.0 - t) / 0.01 * 0.0045;
  vec2 g = vec2(0.0);
  if (ex < ey) g.x = ds * (f.x < 0.5 ? 1.0 : -1.0); else g.y = ds * (f.y < 0.5 ? 1.0 : -1.0);
  gGrad += g * wb;
  gRough = 0.9;
  return c;
}

// ---- rough stone blocks -----------------------------------------------------------------------------
vec3 patStone(vec2 uv, vec3 base, float seed, float pix) {
  vec2 q = uv;
  float row = floor(q.y / 0.27 + 0.18 * vnoise(vec2(q.x * 0.8, seed)));
  float uw = q.x + 0.2 * vnoise(vec2(q.x * 1.7 + row * 7.3, row + seed)) + hash11(row + seed * 5.0) * 3.0;
  float cx = floor(uw / 0.58);
  vec2 f = vec2(fract(uw / 0.58), fract(q.y / 0.27 + 0.18 * vnoise(vec2(q.x * 0.8, seed))));
  float h = hash12(vec2(cx, row) + seed * 3.3);
  float e = min(min(f.x, 1.0 - f.x) * 0.58, min(f.y, 1.0 - f.y) * 0.27);
  float wb = lodW(pix, 0.27);
  float body = smoothstep(0.008, 0.02 + pix * 0.5, e);
  vec3 mortar = vec3(0.26, 0.24, 0.20);
  vec3 sc = base * mix(0.62, 1.3, h) * (0.85 + 0.3 * vnoise(uv * 9.0 + h * 20.0));
  sc = mix(sc, sc * vec3(0.8, 0.9, 0.6), step(0.82, hash12(vec2(cx, row) + 9.0)) * 0.6);   // lichen blocks
  vec3 c = mix(mortar, sc, body);
  vec3 avg = mix(mortar, base, 0.88) * (0.9 + 0.2 * fbm3(uv * 0.7 + seed * 4.0));
  c = mix(avg, c, wb);
  float t = clamp(e / 0.03, 0.0, 1.0);
  float ds = 6.0 * t * (1.0 - t) / 0.03 * 0.012;
  vec2 g = vec2(0.0);
  float ex = min(f.x, 1.0 - f.x) * 0.58, ey = min(f.y, 1.0 - f.y) * 0.27;
  if (ex < ey) g.x = ds * (f.x < 0.5 ? 1.0 : -1.0); else g.y = ds * (f.y < 0.5 ? 1.0 : -1.0);
  gGrad += g * wb;
  c = mix(c, c * vec3(0.6, 0.6, 0.5), (1.0 - smoothstep(0.0, 0.35, uv.y)) * 0.5);
  gRough = 0.95;
  return c;
}

// ---- clay tiles / slate / thatch / corrugated roofing ---------------------------------------------------
vec3 patTile(vec2 uv, vec3 base, float seed, float pix, float mossAmt, float wetK) {
  float rowH = 0.31, colW = 0.205;
  float r = floor(uv.y / rowH), fr = fract(uv.y / rowH);
  float cx = uv.x / colW + 0.5 * mod(r, 2.0);
  float c = floor(cx), fc = fract(cx);
  float h = hash12(vec2(c, r) + seed * 31.7);
  float h2 = hash12(vec2(c + 11.0, r + 7.0) + seed * 12.3);
  float wr = lodW(pix, rowH), wc = lodW(pix, colW);
  float shadeRow = mix(1.0, 0.50, smoothstep(0.70, 1.0, fr)) * mix(0.9, 1.0, smoothstep(0.0, 0.08, fr));
  float ribs = 0.5 + 0.5 * cos(fc * 6.2832);
  float k = mix(1.0, shadeRow, wr) * mix(1.0, mix(0.80, 1.07, ribs), wc * 0.85);
  float tone = mix(0.72, 1.22, h);
  tone = mix(tone, tone * 0.62, step(0.93, h2));
  vec3 col = base * mix(1.0, tone, wr * wc) * k;
  float patchN = vnoise(uv * 0.33 + seed * 20.0);
  float sootN = vnoise(uv * vec2(1.4, 0.4) + seed * 3.0);
  col *= 0.88 + 0.30 * patchN;
  float moss = smoothstep(0.58, 0.78, fbm3(uv * 0.55 + seed * 5.0)) * mossAmt;
  col = mix(col, vec3(0.10, 0.14, 0.04) * (0.7 + 0.6 * h), moss * 0.75);
  // pale lichen speckle
  col = mix(col, col * vec3(1.2, 1.2, 0.95), step(0.9, vnoise(uv * 13.0 + seed)) * 0.3 * wr);
  gGrad += vec2(wc * 0.20 * sin(fc * 6.2832), wr * (fr < 0.08 ? 0.0 : 0.05));
  gRough = 0.75; gSpec = 0.10; gTrans = 0.0;
  return col;
}
vec3 patSlate(vec2 uv, vec3 base, float seed, float pix, float mossAmt) {
  float rowH = 0.26, colW = 0.20;
  float r = floor(uv.y / rowH), fr = fract(uv.y / rowH);
  float cx = uv.x / colW + 0.5 * mod(r, 2.0) + hash11(r + seed) * 0.0;
  float c = floor(cx), fc = fract(cx);
  float h = hash12(vec2(c, r) + seed * 17.0);
  float wr = lodW(pix, rowH), wc = lodW(pix, colW);
  float shadeRow = mix(1.0, 0.45, smoothstep(0.80, 1.0, fr));
  float gap = 1.0 - smoothstep(0.0, 0.025 + pix * 0.5, min(fc, 1.0 - fc) * colW);
  float k = mix(1.0, shadeRow, wr) * (1.0 - 0.45 * gap * wc);
  vec3 col = base * mix(0.7, 1.35, h) * k;
  col *= 0.9 + 0.25 * vnoise(uv * 0.4 + seed * 11.0);
  col = mix(col, col * vec3(1.35, 1.2, 1.1), step(0.96, hash12(vec2(c, r) + 3.0)) * wr);
  float moss = smoothstep(0.6, 0.8, fbm3(uv * 0.5 + seed * 3.0)) * mossAmt;
  col = mix(col, vec3(0.07, 0.10, 0.04), moss * 0.7);
  gRough = 0.45; gSpec = 0.30; gTrans = 0.0;
  gGrad += vec2(0.0, wr * (fr > 0.8 ? -0.2 : 0.06));
  return col;
}
vec3 patThatch(vec2 uv, vec3 base, float seed, float pix, float mossAmt) {
  vec2 q = uv + seed * 13.0;
  float wfine = lodW(pix, 0.04), wmid = lodW(pix, 0.35);
  float streak = vnoise(vec2(q.x * 22.0, q.y * 1.3));
  float streak2 = vnoise(vec2(q.x * 60.0, q.y * 3.0));
  float lay = fract(q.y / 0.42 + vnoise(vec2(q.x * 0.7, 3.0)) * 0.4);
  float k = 0.80 + 0.35 * streak;
  k *= 1.0 + (streak2 - 0.5) * 0.35 * wfine;
  k *= mix(1.0, 0.62 + 0.38 * smoothstep(0.0, 0.5, lay), wmid * 0.6);
  vec3 col = base * k;
  col *= 0.82 + 0.34 * fbm3(q * 0.35);
  float moss = smoothstep(0.5, 0.75, fbm3(q * 0.45 + 4.0)) * (0.35 + 0.65 * mossAmt);
  col = mix(col, vec3(0.09, 0.11, 0.035) , moss * 0.55);
  col *= mix(0.55, 1.0, smoothstep(0.0, 0.6, uv.y));
  gRough = 0.97; gSpec = 0.0; gTrans = 0.35;
  gGrad += vec2((streak - 0.5) * 0.08 * wfine, 0.0);
  return col;
}
vec3 patCorrug(vec2 uv, vec3 base, float seed, float pix) {
  float period = 0.076;
  float w = lodW(pix, period);
  float ph = uv.x / period * 6.2832;
  float rib = 0.5 + 0.5 * sin(ph);
  float sheet = floor(uv.x / 0.90);
  float rust = smoothstep(0.45, 0.75, fbm3(uv * vec2(0.9, 1.3) + seed * 7.0 + sheet * 3.1));
  vec3 col = mix(base, vec3(0.30, 0.12, 0.05) * (0.6 + 0.8 * vnoise(uv * 8.0)), rust * 0.75);
  col *= mix(1.0, mix(0.78, 1.1, rib), w * 0.8);
  col *= 0.88 + 0.22 * hash11(sheet + seed * 9.0);
  gGrad += vec2(cos(ph) * 0.045 * w, 0.0);
  gRough = mix(0.35, 0.8, rust); gSpec = mix(0.85, 0.15, rust); gTrans = 0.0;
  return col;
}

// ---- timber / boards -----------------------------------------------------------------------------------
vec3 patPlank(vec2 uv, vec3 base, float seed, float pix) {
  float bw = 0.17;
  float id = floor(uv.x / bw), f = fract(uv.x / bw);
  float h = hash11(id + seed * 7.0);
  float wb = lodW(pix, bw);
  float gap = 1.0 - smoothstep(0.0, 0.03 + pix * 0.8, min(f, 1.0 - f) * bw);
  float grain = vnoise(vec2(uv.x * 55.0 + id * 9.0, uv.y * 1.4 + h * 30.0));
  float grain2 = vnoise(vec2(uv.x * 160.0, uv.y * 6.0 + id));
  vec3 col = base * mix(0.75, 1.25, h);
  col *= 0.85 + 0.30 * grain;
  col *= 1.0 + (grain2 - 0.5) * 0.25 * lodW(pix, 0.02);
  col *= mix(1.0, 0.25, gap * wb);
  // weathering: bleached by the sun high up, dark and damp near the ground
  float wea = vnoise(vec2(id * 3.7, uv.y * 0.6) + seed);
  col = mix(col, col * vec3(1.25, 1.2, 1.1) + 0.02, 0.35 * wea);
  col *= mix(0.55, 1.0, smoothstep(0.0, 0.7, uv.y));
  gGrad += vec2(gap * 0.0 + (f < 0.5 ? 1.0 : -1.0) * (1.0 - smoothstep(0.0, 0.03, min(f, 1.0 - f) * bw)) * 0.01, 0.0) * wb;
  gRough = 0.9; gSpec = 0.0;
  return col;
}
vec3 patWood(vec2 uv, vec3 base, float seed, float pix) {
  float grain = vnoise(vec2(uv.x * 30.0 + seed * 11.0, uv.y * 3.0));
  float grain2 = vnoise(vec2(uv.x * 90.0, uv.y * 8.0 + seed));
  vec3 col = base * (0.75 + 0.5 * grain) * (1.0 + (grain2 - 0.5) * 0.25 * lodW(pix, 0.02));
  gRough = 0.9;
  return col;
}
vec3 patPaint(vec2 uv, vec3 base, float seed, float pix) {
  float n = vnoise(uv * 14.0 + seed * 5.0);
  float chip = smoothstep(0.72, 0.84, fbm3(uv * 5.0 + seed * 3.0));
  vec3 col = base * (0.88 + 0.2 * n);
  col = mix(col, vec3(0.17, 0.11, 0.07) * (0.7 + 0.5 * n), chip * 0.7 * lodW(pix, 0.3));
  gRough = 0.6; gSpec = 0.08;
  return col;
}
vec3 patDoor(vec2 uv, vec3 base, float seed, float pix) {
  float bw = 0.14;
  float id = floor(uv.x / bw), f = fract(uv.x / bw);
  float gap = 1.0 - smoothstep(0.0, 0.012 + pix, min(f, 1.0 - f) * bw);
  vec3 col = base * (0.85 + 0.3 * vnoise(vec2(uv.x * 40.0, uv.y * 2.0 + id * 7.0)));
  col *= 1.0 - 0.6 * gap * lodW(pix, bw);
  // ledge boards
  float led = step(abs(uv.y - 0.35), 0.07) + step(abs(uv.y - 1.65), 0.07);
  col *= 1.0 - 0.18 * led;
  gRough = 0.75; gSpec = 0.05;
  return col;
}
vec3 patStraw(vec2 uv, vec3 base, float seed, float pix) {
  float s1 = vnoise(vec2(uv.x * 30.0 + seed * 5.0, uv.y * 3.0));
  float s2 = vnoise(vec2(uv.x * 90.0, uv.y * 7.0));
  vec3 col = base * (0.7 + 0.5 * s1) * (1.0 + (s2 - 0.5) * 0.3 * lodW(pix, 0.03));
  col *= 0.8 + 0.3 * fbm3(uv * 0.8 + seed);
  gRough = 1.0; gTrans = 0.3;
  return col;
}
vec3 patCloth(vec2 uv, vec3 base, float seed, float pix) {
  float wv = 0.5 + 0.25 * sin(uv.x * 400.0) + 0.25 * sin(uv.y * 420.0);
  vec3 col = base * (0.92 + 0.12 * wv * lodW(pix, 0.006)) * (0.94 + 0.1 * vnoise(uv * 5.0 + seed * 3.0));
  // faint stripes on some pieces
  float stripe = step(0.5, fract(uv.x * 4.0 + seed)) * step(0.6, hash11(seed * 3.0));
  col = mix(col, col * vec3(0.7, 0.8, 1.1), stripe * 0.5);
  gRough = 1.0; gTrans = 0.55;
  return col;
}
vec3 patMetal(vec2 uv, vec3 base, float seed, float pix, float lead) {
  float n = vnoise(uv * vec2(3.0, 0.6) + seed * 5.0);
  float st = vnoise(vec2(uv.x * 9.0 + seed, uv.y * 0.4));
  vec3 col = base * (0.8 + 0.4 * n) * (1.0 - 0.18 * smoothstep(0.55, 0.9, st));
  // standing seams on lead / copper roofs
  float seam = 1.0 - smoothstep(0.0, 0.02 + pix * 0.5, min(fract(uv.x / 0.62), 1.0 - fract(uv.x / 0.62)) * 0.62);
  col *= 1.0 - 0.35 * seam * lodW(pix, 0.62) * lead;
  gGrad += vec2(0.0);
  gRough = 0.42; gSpec = 0.45;
  return col;
}
vec3 patBronze(vec2 uv, vec3 base, float seed, float pix) {
  float n = vnoise(uv * 6.0 + seed);
  vec3 col = mix(base, vec3(0.10, 0.22, 0.16), smoothstep(0.55, 0.85, n) * 0.5) * (0.8 + 0.4 * vnoise(uv * 23.0));
  gRough = 0.38; gSpec = 0.8;
  return col;
}
vec3 patSoil(vec2 uv, vec3 base, float seed, float pix) {
  float rows = 0.5 + 0.5 * sin(uv.x * 7.0 + 0.4 * vnoise(uv * 2.0));
  float n = fbm3(uv * 3.0 + seed * 9.0);
  vec3 col = base * (0.6 + 0.8 * n);
  vec3 green = vec3(0.08, 0.17, 0.03) * (0.6 + 0.8 * vnoise(uv * 12.0));
  col = mix(col, green, smoothstep(0.55, 0.9, rows) * smoothstep(0.35, 0.6, vnoise(uv * 0.9 + seed)) * lodW(pix, 0.3) * 0.85);
  gRough = 1.0;
  return col;
}

// ---- clock dial -------------------------------------------------------------------------------------------
float sdSeg(vec2 p, vec2 a, vec2 b) { vec2 pa = p - a, ba = b - a; float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); return length(pa - ba * h); }
vec3 patDial(vec2 uv, vec3 base, float seed, float pix) {
  vec2 p = uv;   // [-1,1]
  float r = length(p);
  float a = atan(p.x, p.y);
  vec3 face = vec3(0.50, 0.47, 0.38);
  vec3 rim = vec3(0.35, 0.25, 0.08);
  vec3 col = face;
  float ticks = step(0.80, r) * step(r, 0.92) * (1.0 - smoothstep(0.02, 0.05, abs(fract(a / 0.5236 + 0.5) - 0.5) * r));
  col = mix(col, vec3(0.03), ticks);
  col = mix(col, rim, smoothstep(0.90, 0.94, r));
  float hrA = 6.2832 * (uClock / 12.0), mnA = 6.2832 * fract(uClock);
  vec2 hh = vec2(sin(hrA), cos(hrA)) * 0.5, mm = vec2(sin(mnA), cos(mnA)) * 0.78;
  float dh = sdSeg(p, vec2(0.0), hh), dm = sdSeg(p, vec2(0.0), mm);
  float w = 0.035 + pix * 0.3;
  col = mix(col, vec3(0.02), 1.0 - smoothstep(w, w + 0.02, dh));
  col = mix(col, vec3(0.02), 1.0 - smoothstep(w * 0.7, w * 0.7 + 0.02, dm));
  col = mix(col, rim, 1.0 - smoothstep(0.06, 0.08, r));
  float facemask = 1.0 - smoothstep(0.88, 0.92, r);
  float dialOn = smoothstep(0.30, 0.55, uLights);                         // the dial is lit from behind at dusk
  gEmit += vec3(1.0, 0.50, 0.15) * 2.6 * facemask * dialOn * (0.45 + 0.55 * smoothstep(0.1, 0.9, r)) * clamp(dot(col, vec3(0.3333)) / 0.45, 0.0, 1.2);
  gRough = 0.5; gSpec = 0.25;
  return col;
}

void main() {
  int m = int(vInfo.x + 0.5);
  float seed = vInfo.y;
  float p1 = vInfo.z, p2 = vInfo.w;
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 toCam = uCamPos - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 uv = vUV;
  float pix = max(length(dFdx(uv)), length(dFdy(uv)));
  vec3 tint = vCol.rgb * vCol.rgb;
  float ao = vCol.a;
  float wetK = uStormMisc.z;
  gRough = 0.85; gSpec = 0.0; gTrans = 0.0; gGrad = vec2(0.0); gEmit = vec3(0.0); gWet = 0.5;
  vec3 alb = tint;
  if (m == 0) { alb = patPlaster(uv, tint, seed, pix, p1, p2); gWet = 0.7; }
  else if (m == 1) { alb = patBrick(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 2) { alb = patStone(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 3) { alb = patTile(uv, tint, seed, pix, p2, wetK); gWet = 1.0; }
  else if (m == 4) { alb = patSlate(uv, tint, seed, pix, p2); gWet = 1.0; }
  else if (m == 5) { alb = patThatch(uv, tint, seed, pix, p2); gWet = 0.6; }
  else if (m == 6) { alb = patPlank(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 7) { alb = patWood(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 8) { alb = patMetal(uv, tint, seed, pix, 0.0); gWet = 1.0; }
  else if (m == 9) { alb = patDoor(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 10) { alb = patPaint(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 11) { alb = patCorrug(uv, tint, seed, pix); gWet = 1.0; }
  else if (m == 12) { alb = patStraw(uv, tint, seed, pix); gWet = 0.5; }
  else if (m == 13) { alb = patCloth(uv, tint, seed, pix); gWet = 0.9; }
  else if (m == 14) { alb = patDial(uv, tint, seed, pix); gWet = 0.5; }
  else if (m == 15) { alb = patBronze(uv, tint, seed, pix); gWet = 1.0; }
  else if (m == 16) { alb = tint; gRough = 0.18; gSpec = 1.0; gWet = 0.2; }
  else if (m == 17) { alb = tint * 0.5; gRough = 1.0; gWet = 0.0; }
  else if (m == 18) { alb = patSoil(uv, tint, seed, pix); gWet = 1.0; }
  else if (m == 19) { alb = patWood(uv, tint, seed, pix); gWet = 0.8; }
  else if (m == 20) { alb = patMetal(uv, tint, seed, pix, 1.0); gWet = 1.0; }
  else if (m == 21) { alb = tint * 0.1; gEmit = tint * 5.0 * uLights; gWet = 0.0; }
  else { alb = patPaint(uv, tint, seed, pix); }

  if (uDetail > 0.01 && dot(gGrad, gGrad) > 1e-7) N = bumpN(N, vW, uv, gGrad * uDetail);
  Surf s = defaultSurf();
  s.albedo = alb; s.N = N; s.V = V; s.P = vW;
  s.rough = gRough; s.spec = gSpec; s.ao = ao; s.trans = gTrans;
  s.wet = wetK * gWet;
  s.shadow = sunVisibility(vW + N * 0.12);
  vec3 col = shadeSurf(s) + gEmit;
  gl_FragColor = vec4(col, 1.0);
}`;

// ------------------------------------------------------------------------------------------------------
// windows / lamps: dark reflective glass by day, warm HDR emission when lit (villageLights)
// ------------------------------------------------------------------------------------------------------
export const VERT_GLASS = /* glsl */ `
attribute vec4 aCol;
attribute vec4 aInfo;     // type, seed, lit threshold, width
attribute vec4 aEx1;      // centre.xyz, height
uniform float uLights;
varying vec3 vW;
varying vec3 vN;
varying vec2 vUV;
varying vec4 vInfo;
varying vec3 vTint;
varying float vLit;
varying float vHeight;
float hash(float x) { return fract(sin(x * 91.3458) * 47453.5453); }
void main() {
  vec3 c = aEx1.xyz;
  float type = aInfo.x;
  float thr = aInfo.z;
  float lit = smoothstep(thr, thr + 0.07, uLights);
  if (type > 2.5 && type < 3.5) lit = smoothstep(0.30, 0.38, uLights);      // lamps: on at dusk
  vec3 p = position;
  vec3 n = normalize(mat3(modelMatrix) * normal);
  float dist = length(cameraPosition - c);
  float far = smoothstep(70.0, 200.0, dist);
  // distant lit windows: lift out of the wall plane (depth precision) and swell so they read as glowing dots
  p += n * (0.2 + dist * 0.0009) * far * step(0.001, lit);
  float k = 1.0 + 1.1 * smoothstep(150.0, 900.0, dist) * lit;
  p = c + (p - c) * k;
  vec4 w = modelMatrix * vec4(p, 1.0);
  vW = w.xyz; vN = n; vUV = uv; vInfo = aInfo; vTint = aCol.rgb * aCol.rgb; vLit = lit; vHeight = aEx1.w;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;

export const FRAG_GLASS = /* glsl */ `
${GLSL.standard}
uniform float uLights;
varying vec3 vW;
varying vec3 vN;
varying vec2 vUV;
varying vec4 vInfo;
varying vec3 vTint;
varying float vLit;
varying float vHeight;
void main() {
  float type = vInfo.x;
  float seed = vInfo.y;
  float width = vInfo.w, height = vHeight;
  vec3 N = normalize(vN);
  if (!gl_FrontFacing) N = -N;
  vec3 toCam = uCamPos - vW;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  vec2 uv = vUV;
  vec2 m = vec2(uv.x * width, uv.y * height);       // metres inside the pane
  float pix = max(length(dFdx(m)), length(dFdy(m)));
  // sash bars: 2 columns x 3 rows for windows, tall leaded lights for the church, none for lamps
  float cols = type > 1.5 ? 3.0 : 2.0;
  float rows = type > 1.5 ? 8.0 : max(2.0, floor(height / 0.42));
  float bar = 0.0;
  if (type < 2.5) {
    vec2 g = vec2(uv.x * cols, uv.y * rows);
    vec2 f = abs(fract(g + 0.5) - 0.5) * vec2(width / cols, height / rows);
    float bw = type > 1.5 ? 0.012 : 0.018;
    bar = 1.0 - smoothstep(bw, bw + 0.012 + pix * 0.6, min(f.x, f.y));
    float edge = min(min(m.x, width - m.x), min(m.y, height - m.y));
    bar = max(bar, 1.0 - smoothstep(0.03, 0.05 + pix * 0.5, edge));
    float far = smoothstep(0.02, 0.10, pix);
    bar *= 1.0 - far;                              // bars fade to the average at distance
  }
  float lit = vLit;
  vec3 R = reflect(-V, N);
  float fres = 0.04 + 0.96 * pow(1.0 - saturate(dot(N, V)), 5.0);
  vec3 sky = mix(uAmbBottom * 1.6, uAmbTop * 2.6, saturate(R.y * 1.2 + 0.4));
  float glint = pow(saturate(dot(R, uSunDir)), 120.0);
  vec3 refl = (sky * (0.35 + 0.65 * fres) + uSunColor * glint * 0.6) * (0.25 + 0.75 * fres);
  float rv = hash12(floor(uv * 3.0) + seed * 19.0);
  vec3 dark = vec3(0.012, 0.014, 0.018) + vec3(0.04, 0.03, 0.02) * rv;
  vec3 col = (dark + refl) * (1.0 - bar) + vTint * 0.15 * bar * (uSunColor * 0.12 + uAmbTop * 0.5);
  // lit interior
  vec3 warm = mix(vec3(1.0, 0.36, 0.07), vec3(1.0, 0.62, 0.24), fract(seed * 7.13));
  float lamp = mix(6.0, 11.0, fract(seed * 3.77));
  vec2 c2 = uv - 0.5;
  float prof = 1.0 - 0.55 * dot(c2, c2) * 2.0;
  float curtain = 1.0 - 0.65 * smoothstep(0.30, 0.5, abs(c2.x)) * step(fract(seed * 5.3), 0.5);
  float flick = 1.0 + 0.08 * sin(uTime * (3.0 + seed * 5.0) + seed * 30.0) * step(0.8, fract(seed * 13.1));
  if (type > 2.5) { prof = 1.0; curtain = 1.0; lamp = 9.0; }
  if (type > 3.5) { prof = pow(saturate(1.0 - 1.9 * length(c2)), 1.3); lamp = 4.0; if (prof * lit < 0.02) discard; }   // soft glow patch (lantern light on a barn wall)
  if (type > 1.5 && type < 2.5) { warm = mix(vec3(1.0, 0.45, 0.10), vec3(1.0, 0.72, 0.3), uv.y); lamp = 8.0; curtain = 1.0; }
  vec3 emit = warm * lamp * prof * curtain * flick * (1.0 - 0.9 * bar);
  col = mix(col, emit + refl * 0.3, lit);
  // storm light: lightning wraps on the glass a little
  col += uLightColor * uLightA.x * 0.05 * fres;
  gl_FragColor = vec4(col, 1.0);
}`;

// ------------------------------------------------------------------------------------------------------
// smoke: soft camera-facing puffs (overlay pass, manually depth tested). A puff of age a was emitted a*life seconds ago; it
// rose with the buoyancy profile and was advected by the wind HISTORY (uSmokeF[k] = downwind displacement of a puff of age
// k/(SMOKE_N-1), computed on the CPU from the wind of the last `life` seconds), so plumes bend, swing and shear exactly like
// the wind did, also across the wind reversal. Puffs are stretched along the plume tangent so that they merge into streaks
// when the wind is strong.
// ------------------------------------------------------------------------------------------------------
export const SMOKE_N = 10;
export const VERT_SMOKE = /* glsl */ `
${GLSL.header}${GLSL.common}${GLSL.wind}
uniform sampler2D uShadowMap1;
uniform mat4 uShadowMat1;
uniform vec4 uShadowInfo;
uniform sampler2D uCloudShadow;
uniform vec4 uCloudShadowRect;
attribute vec2 aCorner;       // -1..1
attribute vec4 aSrc;          // chimney top xyz, strength
attribute vec4 aSeed;         // seed, puff phase 0..1, random, -
uniform float uSmokeLife;
uniform float uSmokeOn;
uniform float uSmokeCalm;     // 1 = calm air, 0 = gale
uniform vec2 uSmokeF[${SMOKE_N}];
varying vec2 vC;
varying float vAge;
varying float vSeed;
varying float vA;
varying vec3 vWp;
varying float vSh;
// sun visibility of a puff centre (single tap of cascade 1 + cloud shadow; the shared sunVisibility() needs gl_FragCoord)
float smokeSunVis(vec3 wp) {
  vec4 c1 = uShadowMat1 * vec4(wp, 1.0);
  vec3 s1 = c1.xyz * 0.5 + 0.5;
  float sh = 1.0;
  if (max(abs(c1.x), abs(c1.y)) < 1.0 && s1.z < 1.0 && s1.z > 0.0) sh = step(s1.z - uShadowInfo.w * 2.0, texture2D(uShadowMap1, s1.xy).r);
  vec2 cu = (wp.xz - uCloudShadowRect.xy) / uCloudShadowRect.zw;
  float cs = (cu.x < 0.0 || cu.y < 0.0 || cu.x > 1.0 || cu.y > 1.0) ? 1.0 : texture2D(uCloudShadow, cu).r;
  return sh * cs;
}
vec2 smokeDrift(float a) {
  float f = clamp(a, 0.0, 1.0) * ${(SMOKE_N - 1).toFixed(1)};
  int i = int(min(floor(f), ${(SMOKE_N - 2).toFixed(1)}));
  float u = f - float(i);
  vec2 p1 = uSmokeF[i], p2 = uSmokeF[i + 1];
  vec2 p0 = i > 0 ? uSmokeF[i - 1] : 2.0 * p1 - p2;
  vec2 p3 = i < ${SMOKE_N - 2} ? uSmokeF[i + 2] : 2.0 * p2 - p1;
  float u2 = u * u, u3 = u2 * u;
  return 0.5 * ((2.0 * p1) + (p2 - p0) * u + (2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3) * u2 + (3.0 * p1 - p0 - 3.0 * p2 + p3) * u3);
}
vec3 smokePath(vec3 base, float a, float seed) {
  float H = 13.0 * (0.30 + 0.70 * uSmokeCalm);                 // buoyant rise (m): the wind flattens the plume
  vec3 p = base + vec3(0.0, 0.25 + H * (1.0 - pow(1.0 - a, 1.8)), 0.0);
  vec2 d = smokeDrift(a);
  p.xz += d;
  vec2 dn = normalize(d + vec2(1e-3, 0.0));
  vec2 side = vec2(-dn.y, dn.x);
  float meander = a * (0.25 + 1.3 * a) * (0.5 + 0.5 * uSmokeCalm + 0.4);
  p.xz += side * (sin(a * 6.5 + seed * 40.0 + uTime * 0.45) * 0.7 + sin(a * 13.0 + seed * 91.0 - uTime * 0.8) * 0.3) * meander;
  p.y += sin(a * 5.0 + seed * 17.0 + uTime * 0.35) * 0.45 * a;
  return p;
}
void main() {
  float seed = aSeed.x;
  float age = fract(aSeed.y + uTime / uSmokeLife + seed * 0.37);
  vec3 base = aSrc.xyz;
  vec3 pos = smokePath(base, age, seed);
  vec3 pos2 = smokePath(base, min(age + 0.045, 1.0), seed);
  float size = (0.32 + 2.9 * pow(age, 0.72)) * (0.8 + 0.4 * aSeed.z) * (1.0 + 0.5 * (1.0 - uSmokeCalm) * age);
  size *= 1.0 + 1.3 * smoothstep(80.0, 650.0, length(pos - cameraPosition));    // distant plumes stay readable as soft columns
  float fadeIn = smoothstep(0.0, 0.08, age);
  float fadeOut = 1.0 - smoothstep(0.18, 0.55 + 0.45 * uSmokeCalm, age);
  float a = fadeIn * fadeOut * aSrc.w * uSmokeOn;
  vec3 vd = normalize(pos - cameraPosition);
  vec3 tang = pos2 - pos;
  float dl = length(tang);
  vec3 A = tang - vd * dot(tang, vd);
  float al = length(A);
  A = al > 1e-4 ? A / al : vec3(0.0, 1.0, 0.0);
  vec3 B = cross(vd, A);
  float along = max(size, 0.62 * dl + 0.5 * size);
  vec3 wp = pos + A * aCorner.x * along + B * aCorner.y * size;
  vC = aCorner; vAge = age; vSeed = seed; vA = a; vWp = wp;
  vSh = a > 0.002 ? smokeSunVis(pos) : 1.0;
  gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
}`;

export const FRAG_SMOKE = /* glsl */ `
${GLSL.standard}
${GLSL.sceneDepth}
uniform vec3 uFogCol;
uniform float uFogDens;
varying vec2 vC;
varying float vAge;
varying float vSeed;
varying float vA;
varying vec3 vWp;
varying float vSh;
void main() {
  float r2 = dot(vC, vC);
  if (r2 > 1.0 || vA < 0.002) discard;
  vec2 q = vC * vec2(1.0, 1.5) * 1.7 + vSeed * 31.0 + vec2(uTime * 0.03, -uTime * 0.09);
  float n = 0.62 * vnoise(q * 1.4) + 0.38 * vnoise(q * 3.3 + 4.0);
  float shape = exp(-r2 * 2.6) * sstep(1.0, 0.65, r2) * (0.35 + 1.3 * n);
  float alpha = shape * vA * 0.62 * mix(1.0, 0.8, sstep(120.0, 600.0, length(uCamPos - vWp)));
  vec2 fuv = gl_FragCoord.xy / uResolution;
  alpha *= depthVisible(fuv, gl_FragCoord.z, 2.5);
  if (alpha < 0.0015) discard;
  vec3 toCam = uCamPos - vWp;
  float dist = length(toCam);
  vec3 V = toCam / dist;
  float mu = dot(V, uSunDir);                                    // +1: sun behind the camera (front lit), -1: backlit
  float fwd = pow(saturate(0.5 - 0.5 * mu), 3.0);               // forward scattering: thin smoke glows against the sun
  vec3 amb = mix(uAmbBottom, uAmbTop, 0.65) * uAmbIntensity;
  vec3 sun = uSunColor * vSh * (0.12 + 0.18 * saturate(0.5 + 0.5 * mu) + 0.7 * fwd);
  vec3 col = vec3(0.36, 0.37, 0.40) * (amb + sun) * mix(1.0, 0.82, vAge) * (0.85 + 0.3 * n);
  // aerial perspective (the overlay pass does not get the volumetric haze): same colour family as the haze
  float fogA = 1.0 - exp(-uFogDens * 1.7 * dist);
  vec3 hz = mix(uFogCol * vec3(0.62, 0.80, 1.10) * 0.7, uFogCol, pow(saturate(0.5 + 0.5 * dot(-V, uSunDir)), 2.8));
  col = mix(col, hz, fogA);
  gl_FragColor = vec4(col, alpha);
}`;
