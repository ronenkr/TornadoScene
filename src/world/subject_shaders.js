// THE BYSTANDER - shaders. One skinned vertex program (4-bone LBS from a uniform palette + stateless wind-driven cloth / scarf / hair
// displacement) and one fragment program per material class (waxed canvas, wool, skin, eye, leather, hair). Depth materials for the sun
// shadow cascades reuse exactly the same vertex code (SJ_DEPTH) so shadows follow the cloth.
import * as THREE from 'three';
import { GLSL } from '../render/shaderlib.js';
import { NB } from './subject_rig.js';

// =====================================================================================================================
// VERTEX
// =====================================================================================================================
const VERT = /* glsl */ `
attribute vec4 aSkinIdx;
attribute vec4 aSkinW;
attribute vec4 aCloth;      // x hang 0..1, y seed 0..1, z along / arc length, w part*2+lining (cloth) | chain length (wool ends) | lock id (hair)
attribute vec4 aExtra;      // material specific
attribute vec3 aAnchor;     // chain root in rest space (scarf ends, hair)
uniform vec4 uBones[${NB * 3}];
uniform vec4 uCaps[24];     // collision proxies in model space: per proxy [a.xyz, ra] [b.xyz, rb] [sx, sz, 0, 0]
uniform vec4 uFig;          // x: wind gain, y: reserved, z: reserved, w: reserved

varying vec3 vW;            // displaced world position
varying vec3 vW0;           // skinned world position without wind
varying vec3 vN;            // skinned world normal
varying vec3 vRest;         // rest-space position (stable texture / paint coordinates)
varying vec4 vCl;
varying vec4 vEx;
varying vec2 vUv;
varying vec3 vGaze;         // eyes: world gaze direction
varying vec3 vTan;          // hair: world tangent
varying vec3 vVol;          // hair: smooth 'mass' normal (from the head centre), lights the hair as a volume instead of strand by strand

void sjSkin(vec3 p, vec3 n, out vec3 sp, out vec3 sn) {
  sp = vec3(0.0); sn = vec3(0.0);
  vec4 hp = vec4(p, 1.0);
  for (int k = 0; k < 4; k++) {
    float w = aSkinW[k];
    if (w > 0.0) {
      int b = int(aSkinIdx[k] + 0.5) * 3;
      vec4 r0 = uBones[b], r1 = uBones[b + 1], r2 = uBones[b + 2];
      sp += w * vec3(dot(r0, hp), dot(r1, hp), dot(r2, hp));
      sn += w * vec3(dot(r0.xyz, n), dot(r1.xyz, n), dot(r2.xyz, n));
    }
  }
}
vec3 sjSkinVec(vec3 v) {
  vec3 o = vec3(0.0);
  for (int k = 0; k < 4; k++) {
    float w = aSkinW[k];
    if (w > 0.0) {
      int b = int(aSkinIdx[k] + 0.5) * 3;
      o += w * vec3(dot(uBones[b].xyz, v), dot(uBones[b + 1].xyz, v), dot(uBones[b + 2].xyz, v));
    }
  }
  return o;
}
vec3 sjRot(vec3 v, vec3 axis, float ang) {
  float c = cos(ang), s = sin(ang);
  return v * c + cross(axis, v) * s + axis * dot(axis, v) * (1.0 - c);
}

// push a model-space point out of the collision proxies [first, last]
vec3 sjCollide(vec3 pw, float margin, int first, int last) {
  mat3 M3 = mat3(modelMatrix);
  vec3 o = modelMatrix[3].xyz;
  vec3 pm = transpose(M3) * (pw - o);
  for (int i = 0; i < 8; i++) {
    if (i < first || i > last) continue;
    vec4 A = uCaps[i * 3], B = uCaps[i * 3 + 1], C = uCaps[i * 3 + 2];
    vec3 sc = vec3(C.x, 1.0, C.y);
    vec3 ps = pm / sc, as = A.xyz / sc, bs = B.xyz / sc;
    vec3 ba = bs - as;
    float t = clamp(dot(ps - as, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
    vec3 c = as + ba * t;
    vec3 d = ps - c;
    float l = length(d);
    float r = mix(A.w, B.w, t) + margin;
    if (l < r) {
      vec3 dn = l > 1e-5 ? d / l : vec3(0.0, 0.0, -1.0);
      pm = (c + dn * r) * sc;
    }
  }
  return M3 * pm + o;
}

// ---------------------------------------------------------------------------------------------------------------------
// generic cloth: stateless wind response. P = (streaming amplitude, flutter amplitude, hem lift) in metres at full wind.
// ---------------------------------------------------------------------------------------------------------------------
vec3 sjClothDisp(vec3 pw, vec3 nw, vec4 cl, vec3 wnd, vec3 P) {
  float sp = length(wnd.xz);
  float k = pow(saturate(sp / 18.0), 1.25);
  if (k < 1e-3) return vec3(0.0);
  vec2 wd = wnd.xz / max(sp, 1e-3);
  float h = cl.x, hh = h * h;
  vec2 nh = nw.xz; float nl = length(nh);
  nh = nl > 1e-3 ? nh / nl : vec2(0.0);
  float lee = dot(nh, wd);                                            // +1: the surface faces downwind
  float ph = uTime * (2.4 + 4.6 * k) + cl.y * 18.85 - dot(pw.xz, wd) * 2.2 + cl.z * 5.0;
  float fl = sin(ph) * 0.62 + sin(ph * 2.31 + 1.7) * 0.38;
  float gus = 0.6 + 0.4 * sin(uTime * 1.3 + cl.y * 12.57);
  vec2 stream = wd * (P.x * k * hh * (0.50 + 0.50 * (lee * 0.5 + 0.5)));
  float lift = P.z * k * hh * (0.30 + 0.70 * saturate(lee + 0.2)) * (0.60 + 0.40 * fl);
  vec2 flut = nh * (P.y * k * hh * fl * gus);
  vec3 d = vec3(stream.x + flut.x, lift, stream.y + flut.y);
  d.y += dot(d.xz, d.xz) / (2.0 * max(0.3, 0.8 * h + 0.2));          // swinging sideways raises the hem a little
  return d;
}

// ---------------------------------------------------------------------------------------------------------------------
// chain (scarf end / hair lock): the strip hangs along d0 (skinned rest direction) from its root and bends toward the wind with the
// bend angle growing with the arc length s; travelling flutter, lateral waving and roll grow towards the free end.
// ---------------------------------------------------------------------------------------------------------------------
vec3 sjChain(vec3 pS, vec3 nS, vec3 aS, vec3 d0, float s, float Ltot, float seed, vec3 wnd, float stiff, float amp, float gain, out vec3 nOut, out vec3 dirOut) {
  float sp = length(wnd.xz) * gain;
  float k = saturate(sp / 14.0);
  vec2 wd2 = sp > 1e-3 ? wnd.xz * gain / sp : vec2(0.0, 1.0);
  vec3 wd = vec3(wd2.x, wnd.y * gain / max(sp, 1.0) * 0.5, wd2.y);
  vec3 wp = wd - d0 * dot(wd, d0);
  float wl = length(wp);
  wp = wl > 1e-3 ? wp / wl : vec3(1.0, 0.0, 0.0);
  vec3 lat = cross(d0, wp);
  float thMax = 1.5708 * (1.0 - exp(-sp * sp / 55.0));
  vec3 c = vec3(0.0), dir = d0;
  float ds = s / 8.0;
  for (int i = 0; i < 8; i++) {
    float sg = (float(i) + 0.5) * ds;
    float u = sg / Ltot;
    float grow = 1.0 - exp(-sg / stiff);
    float ph = uTime * (5.0 + 3.0 * k) - sg * 15.0 + seed * 6.2831;
    float th = thMax * grow + amp * k * u * 0.55 * sin(ph) * (0.4 + 0.6 * (1.0 - thMax / 1.5708));
    float ps = amp * k * u * 0.90 * sin(uTime * 3.9 - sg * 11.0 + seed * 3.7 + 1.3) * (0.5 + 0.5 * k);
    dir = normalize(d0 * cos(th) + wp * sin(th) + lat * ps);
    c += dir * ds;
  }
  float roll = amp * 2.6 * k * saturate(s / Ltot) * sin(uTime * 3.3 + seed * 5.0 - s * 7.0);
  vec3 ax = cross(d0, dir);
  float al = length(ax);
  float ang = atan(al, dot(d0, dir));
  vec3 axn = al > 1e-4 ? ax / al : vec3(0.0, 0.0, 1.0);
  vec3 off = (pS - aS) - d0 * s;
  off = sjRot(off, axn, ang);
  vec3 n = sjRot(nS, axn, ang);
  off = sjRot(off, dir, roll);
  n = sjRot(n, dir, roll);
  nOut = n;
  dirOut = dir;
  return aS + c + off;
}

void main() {
  vec3 sp, sn;
  sjSkin(position, normal, sp, sn);
  mat3 M3 = mat3(modelMatrix);
  vec3 pw0 = (modelMatrix * vec4(sp, 1.0)).xyz;
  vec3 nw0 = normalize(M3 * sn);
  vec3 pw = pw0;
  vec3 pwRef = pw0;
  vec3 nw = nw0;
  vec3 tw = vec3(0.0, -1.0, 0.0);
  vec3 vol = nw0;
#if defined(SJ_CLOTH) || defined(SJ_WOOL) || defined(SJ_HAIR)
  vec3 wnd = windAt(pw0) * (1.0 - uStormMisc.x) * uFig.x;
#endif
#ifdef SJ_CLOTH
  {
    float part = floor(aCloth.w * 0.5 + 0.01);
    vec3 P = part < 0.5 ? vec3(0.17, 0.045, 0.090) : (part < 1.5 ? vec3(0.050, 0.022, 0.030) : (part < 2.5 ? vec3(0.055, 0.016, 0.0) : vec3(0.040, 0.012, 0.0)));
    pw = pw0 + sjClothDisp(pw0, nw0, aCloth, wnd, P);
    if (part < 0.5) pw = sjCollide(pw, 0.010, 0, 4);
  }
#endif
#ifdef SJ_WOOL
  if (aCloth.w > 0.01) {
    vec3 aS, aN;
    sjSkin(aAnchor, vec3(0.0, 1.0, 0.0), aS, aN);
    aS = (modelMatrix * vec4(aS, 1.0)).xyz;
    vec3 d0 = normalize(M3 * sjSkinVec(vec3(0.0, -1.0, 0.0)));
    vec3 nO, dO;
    pw = sjChain(pw0, nw0, aS, d0, aCloth.z, aCloth.w, aCloth.y, wnd, 0.075, 0.55, 1.0, nO, dO);
    nw = nO; tw = dO;
    pw = sjCollide(pw, 0.012, 5, 6);
    pw = sjCollide(pw, 0.004, 0, 0);
    pwRef = pw;
  }
#endif
#ifdef SJ_HAIR
  {
    vec3 aS, aN;
    sjSkin(aAnchor, vec3(0.0, 1.0, 0.0), aS, aN);
    aS = (modelMatrix * vec4(aS, 1.0)).xyz;
    vec3 d0 = normalize(M3 * sjSkinVec(aExtra.xyz));
    vec3 nO, dO;
    pw = sjChain(pw0, nw0, aS, d0, aCloth.z, aCloth.w, aCloth.y, wnd, aExtra.w, 0.8, 0.85, nO, dO);
    pw = sjCollide(pw, 0.003, 5, 5);
    tw = normalize(nO);
    vol = normalize(M3 * sjSkinVec(normalize((aAnchor - vec3(0.0, 1.630, 0.012)) * vec3(1.0, 0.85, 1.0))));
    vec3 viewDir = normalize(pw - uCamPos);
    vec3 sideV = normalize(cross(tw, viewDir));
    pw += sideV * (aCloth.x * uv.x);
    nw = tw;
    pwRef = pw;
  }
#endif
  vW = pw; vW0 = pwRef; vN = nw; vRest = position; vCl = aCloth; vEx = aExtra; vUv = uv; vTan = tw; vVol = vol;
#ifdef SJ_EYE
  vGaze = normalize(M3 * sjSkinVec(vec3(0.0, 0.0, -1.0)));
#else
  vGaze = vec3(0.0, 0.0, -1.0);
#endif
  gl_Position = projectionMatrix * viewMatrix * vec4(pw, 1.0);
}
`;

const DEPTH_FRAG = /* glsl */ `
varying vec3 vW; varying vec3 vW0; varying vec3 vN; varying vec3 vRest; varying vec4 vCl; varying vec4 vEx; varying vec2 vUv; varying vec3 vGaze; varying vec3 vTan;
void main() { gl_FragColor = vec4(1.0); }
`;

// =====================================================================================================================
// FRAGMENT - shared lighting
// =====================================================================================================================
const FRAG_COMMON = /* glsl */ `
varying vec3 vW; varying vec3 vW0; varying vec3 vN; varying vec3 vRest; varying vec4 vCl; varying vec4 vEx; varying vec2 vUv; varying vec3 vGaze; varying vec3 vTan; varying vec3 vVol;
uniform vec4 uFig;

struct Fig {
  vec3 alb; vec3 N; vec3 V;
  float rough; float spec; float ao; float shadow;
  vec3 wrap;        // per channel diffuse wrap (skin: red wraps further)
  float trans; vec3 transCol;
  float sheen; vec3 sheenCol;
  float wet;
};
Fig sjFig() {
  Fig f; f.alb = vec3(0.5); f.N = vec3(0.0, 1.0, 0.0); f.V = vec3(0.0, 0.0, 1.0);
  f.rough = 0.6; f.spec = 0.3; f.ao = 1.0; f.shadow = 1.0; f.wrap = vec3(0.0); f.trans = 0.0; f.transCol = vec3(1.0);
  f.sheen = 0.0; f.sheenCol = vec3(1.0); f.wet = 0.0;
  return f;
}
vec3 sjEnv(vec3 R) {
  float up = R.y * 0.5 + 0.5;
  vec3 e = mix(uAmbBottom, uAmbTop, up);
  // the low sun lights the sky near the horizon: a broad glow around the sun direction
  float g = pow(saturate(dot(R, uSunDir)), 6.0);
  e += uSunColor * 0.05 * g;
  return e * uAmbIntensity;
}
vec3 sjLight(Fig f) {
  if (uFig.y > 0.5 && uFig.y < 1.5) return f.alb;
  if (uFig.y > 1.5 && uFig.y < 2.5) return f.N * 0.5 + 0.5;
  if (uFig.y > 2.5 && uFig.y < 3.5) return vec3(f.shadow);
  vec3 L = uSunDir;
  vec3 N = f.N, V = f.V;
  float NdL = dot(N, L);
  float NdV = saturate(dot(N, V));
  vec3 sunC = uSunColor * f.shadow;
  float wetK = f.wet;
  vec3 alb = f.alb * mix(1.0, 0.68, wetK);
  vec3 dif = saturate((vec3(NdL) + f.wrap) / (1.0 + f.wrap));
  vec3 col = alb * sunC * dif;
  if (f.trans > 0.0) {
    float back = pow(saturate(dot(-L, V) * 0.5 + 0.5), 3.0);
    col += alb * f.transCol * sunC * f.trans * (back * 0.9 + max(-NdL, 0.0) * 0.45);
  }
  vec3 amb = mix(uAmbBottom, uAmbTop, N.y * 0.5 + 0.5) * uAmbIntensity;
  col += alb * amb * f.ao;
  // microfacet specular (GGX, Smith-Schlick), energy such that a white lambert reads uSunColor
  float rough = mix(f.rough, f.rough * 0.45, wetK);
  float a = max(rough * rough, 0.015), a2 = a * a;
  vec3 H = normalize(L + V);
  float NdH = saturate(dot(N, H)), VdH = saturate(dot(V, H));
  float dd = NdH * NdH * (a2 - 1.0) + 1.0;
  float D = a2 / (PI * dd * dd);
  float kk = a * 0.5;
  float Vis = 0.25 / ((max(NdL, 0.0) * (1.0 - kk) + kk) * (NdV * (1.0 - kk) + kk) + 1e-4);
  float Fr = 0.04 + 0.96 * pow(1.0 - VdH, 5.0);
  float spec = f.spec * (1.0 + wetK * 0.8);
  col += sunC * max(NdL, 0.0) * D * Vis * Fr * spec * PI;
  vec3 R = reflect(-V, N);
  float Fe = 0.04 + 0.96 * pow(1.0 - NdV, 5.0);
  col += sjEnv(R) * Fe * spec * f.ao * (1.0 - 0.5 * rough);
  // cloth sheen / rim: soft light catching the grazing silhouette
  if (f.sheen > 0.0 && !(uFig.y > 3.5 && uFig.y < 4.5)) {
    float g = pow(1.0 - NdV, 3.0);
    float lit = saturate(NdL * 0.5 + 0.5);
    col += f.sheenCol * g * f.sheen * (sunC * lit * 0.8 + sjEnv(vec3(0.0, 1.0, 0.0)) * 0.5 * f.ao);
  }
  // cinematographer's fill: a soft light from the camera side keeps the figure readable when the sun is behind it or hidden by the storm
  {
    float sunL = dot(uSunColor * f.shadow, vec3(0.3, 0.55, 0.15));
    float need = 1.0 - saturate(sunL * 0.35);
    col += alb * vec3(1.0, 0.80, 0.62) * (0.060 * need) * (saturate(dot(N, V)) * 0.7 + 0.3) * f.ao;
  }
  // lightning flash
  float fl = uLightA.x;
  if (fl > 0.001) {
    vec3 Ld = normalize(uLightA.yzw);
    float w = saturate(dot(N, Ld) * 0.5 + 0.5);
    col += alb * uLightColor * fl * (0.25 + 0.75 * w * w) * f.ao;
  }
  return col;
}

// the shading normal: skinned normal plus the tilt the wind displacement added to the surface (from screen-space derivatives)
vec3 sjNormal(float fs) {
  vec3 N = normalize(vN) * fs;
  vec3 dx = dFdx(vW), dy = dFdy(vW), dx0 = dFdx(vW0), dy0 = dFdy(vW0);
  vec3 c1 = cross(dx, dy), c0 = cross(dx0, dy0);
  float l1 = length(c1), l0 = length(c0);
  if (l1 > 1e-12 && l0 > 1e-12) {
    vec3 dN = c1 / l1 - c0 / l0;
    N = normalize(N + dN);
  }
  return N;
}
// cheap bump from a scalar height via screen-space derivatives
vec3 sjBump(vec3 N, vec3 P, float h, float strength) {
  vec3 dpx = dFdx(P), dpy = dFdy(P);
  float hx = dFdx(h), hy = dFdy(h);
  vec3 r1 = cross(dpy, N), r2 = cross(N, dpx);
  float det = dot(dpx, r1);
  vec3 grad = sign(det) * (hx * r1 + hy * r2);
  return normalize(abs(det) * N - strength * grad);
}
float sjPatchWet() { return saturate(max(uStormMisc.z * 0.9, uStormMisc.y * 1.4)); }
`;

// =====================================================================================================================
// FRAGMENT - waxed canvas / wool / trousers (one cloth material; the part is selected by the material id)
// =====================================================================================================================
const FRAG_CLOTH = /* glsl */ `
void main() {
  float fs = gl_FrontFacing ? 1.0 : -1.0;
  Fig f = sjFig();
  vec3 N = sjNormal(fs);
  vec3 V = normalize(uCamPos - vW);
  float id = vEx.x;
  float part = floor(vCl.w * 0.5 + 0.01);
  float lining = vCl.w - part * 2.0;
  vec3 rp = vRest;
  float fold = vEx.y;                           // baked radial fold offset (m)
  float wet = sjPatchWet();
  vec3 alb; float rough = 0.55, spec = 0.5, sheen = 0.5; float tr = 0.18;
  float dist = length(uCamPos - vW);
  float nz = vnoise(rp * vec3(18.0, 22.0, 18.0));
  float nz2 = vnoise(rp * vec3(70.0, 80.0, 70.0));
  float ao = clamp(1.0 + fold * 26.0, 0.38, 1.0);
  if (id > 2.5 && id < 3.5) {
    // trousers: dark twill, mud and wear
    alb = vec3(0.046, 0.042, 0.038) * (0.85 + 0.3 * nz);
    float twill = sin((rp.x + rp.y * 1.3) * 520.0) * 0.5 + 0.5;
    alb *= 0.92 + 0.12 * twill * saturate(1.0 - dist * 0.5);
    float mud = sstep(0.62, 0.40, nz + (0.30 - rp.y) * 1.4 + nz2 * 0.15) * sstep(0.34, 0.12, rp.y);
    alb = mix(alb, vec3(0.052, 0.040, 0.030), saturate(mud) * 0.8);
    rough = 0.88; spec = 0.08; sheen = 0.18; tr = 0.04;
  } else if (lining > 0.5) {
    // inside of the hem / cuffs: a dark, dull twill lining (only its rolled edge shows)
    float check = step(0.55, fract(vUv.x * 36.0)) * 0.5 + step(0.6, fract(vEx.w * 40.0)) * 0.5;
    alb = mix(vec3(0.030, 0.040, 0.044), vec3(0.022, 0.030, 0.034), check * 0.5) * (0.80 + 0.30 * nz);
    rough = 0.80; spec = 0.12; sheen = 0.22; tr = 0.03;
  } else {
    // waxed cotton canvas. Footprint-aware: fine weave only where a pixel is smaller than the thread, thread bundles / grain further out
    float px = length(fwidth(vW));
    float fadeFine = 1.0 - sstep(0.0007, 0.0026, px);
    float fadeMid = 1.0 - sstep(0.0028, 0.0100, px);
    float u = vEx.z, vv = vEx.w;
    float isBody = (1.0 - step(0.5, part)) * (1.0 - step(0.5, id));
    // base colour: dark olive-teal, sun-faded and warmer on the shoulders and upper back, darker and wetter towards the hem; broad slow drifts
    float shoulder = sstep(0.95, 1.46, rp.y);
    alb = mix(vec3(0.034, 0.046, 0.050), vec3(0.060, 0.066, 0.052), shoulder * 0.75);
    float broad = vnoise(rp * vec3(4.0, 3.0, 4.0)) * 0.6 + vnoise(rp * vec3(11.0, 8.0, 11.0)) * 0.4;
    alb *= 0.84 + 0.30 * broad;
    // thread structure: tall warp streaks (vertical) and the weft, as a bump and a faint colour modulation
    float warp = vnoise(vec3((rp.x + rp.z) * 210.0, rp.y * 9.0, 1.7));
    float weft = vnoise(vec3((rp.x + rp.z) * 40.0, rp.y * 150.0, 4.1));
    float grain = mix(0.5, warp * 0.6 + weft * 0.4, fadeMid);
    alb *= 0.95 + 0.10 * grain;
    float tw = sin((rp.x * 3.0 + rp.y) * 900.0) * 0.5 + 0.5;                         // twill diagonal
    alb *= 1.0 - 0.07 * (tw - 0.5) * fadeFine;
    // wear: pale dry wax abrasion on the fold ridges, on the shoulders, along the seams and the hem edge; cracked wax lines
    float ridge = sstep(0.006, 0.022, fold) * (0.25 + 0.75 * sstep(0.45, 0.75, vnoise(rp * vec3(40.0, 30.0, 40.0))));
    float crack = 1.0 - sstep(0.0, 0.07, abs(vnoise(vec3(rp.x * 30.0 + rp.z * 30.0, rp.y * 22.0, 2.3)) - 0.5));
    float wear = saturate(ridge * 0.75 + crack * (0.12 + 0.30 * ridge) + sstep(0.62, 0.9, vnoise(rp * 26.0)) * 0.20 + shoulder * 0.12);
    alb = mix(alb, vec3(0.092, 0.088, 0.068), wear * 0.45);
    // mud, splashed finely and dark near the hem (not blotches)
    float splash = sstep(0.60, 0.40, rp.y + (vnoise(rp * vec3(9.0, 14.0, 9.0)) - 0.5) * 0.35) * sstep(0.52, 0.80, vnoise(rp * 70.0));
    alb = mix(alb, vec3(0.030, 0.024, 0.019), saturate(splash) * 0.70);
    // seams and stitching (body: centre-back, sides, yoke, belt; collar and sleeves: edge topstitch)
    float seam = 0.0, stitch = 0.0;
    if (isBody > 0.5) {
      float du = min(abs(u - 0.5), min(abs(u - 0.25), abs(u - 0.75))) * 1.1;
      float vertOk = sstep(0.60, 0.66, rp.y) * (1.0 - sstep(1.30, 1.34, rp.y));
      float yoke = abs(rp.y - 1.31), yokeOk = 1.0 - sstep(0.15, 0.19, abs(u - 0.5));
      float belt = abs(rp.y - 1.075), beltOk = 1.0 - sstep(0.17, 0.21, abs(u - 0.5));
      seam = max(max((1.0 - sstep(0.0008, 0.0022, du)) * vertOk, (1.0 - sstep(0.0008, 0.0022, yoke)) * yokeOk), (1.0 - sstep(0.0006, 0.0016, belt)) * beltOk * 0.6);
      float st1 = (1.0 - sstep(0.0002, 0.0006, abs(du - 0.0048))) * vertOk;
      float st2 = (1.0 - sstep(0.0002, 0.0006, abs(yoke - 0.0048))) * yokeOk;
      stitch = max(st1, st2) * (0.5 + 0.5 * sign(sin(rp.y * 1000.0 + rp.x * 900.0))) * fadeFine;
      // patch pockets (front): topstitch around the patch and the flap line
      for (int sI = 0; sI < 2; sI++) {
        float tc = sI == 0 ? 0.86 : 6.28318 - 0.86;
        float dth = mod(u * 6.28318 - tc + 3.14159, 6.28318) - 3.14159;
        float ppx = dth / 0.36, ppy = (rp.y - 0.775) / 0.105;
        float qd = length(vec2(max(abs(ppx) - 0.78, 0.0), max(abs(ppy) - 0.72, 0.0)));
        float pe = 1.0 - sstep(0.004, 0.018, abs(qd - 0.07));
        float fx = dth / 0.40, fy = (rp.y - 0.866) / 0.030;
        float fe = (1.0 - sstep(0.0, 0.06, abs(abs(fy) - 0.88))) * (1.0 - sstep(0.85, 1.0, abs(fx)));
        stitch = max(stitch, max(pe, fe * 0.7) * (0.45 + 0.55 * sign(sin(rp.y * 900.0 + dth * 160.0))) * fadeFine * step(rp.z, 0.0));
      }
    } else if (part > 0.5 && part < 1.5) {
      float edge = 1.0 - vv;                                                           // collar: 0 at the rolled top edge
      stitch = (1.0 - sstep(0.0, 0.05, abs(edge - 0.058))) * (0.5 + 0.5 * sign(sin(u * 1500.0))) * fadeFine;
      seam = (1.0 - sstep(0.0, 0.030, abs(edge - 0.0)));
    } else if (part > 1.5 && part < 2.5) {
      seam = (1.0 - sstep(0.0004, 0.0016, abs(fract(u * 2.0 + 0.12) - 0.5) * 0.37 + 0.0)) * 0.0;
      float cuff = 1.0 - sstep(0.0, 0.02, abs(vv - 0.94));
      stitch = cuff * (0.5 + 0.5 * sign(sin(u * 600.0))) * fadeFine;
    }
    alb *= 1.0 - 0.30 * seam;
    alb = mix(alb, vec3(0.12, 0.105, 0.075), stitch * 0.70);
    ao *= 1.0 - 0.20 * seam;
    rough = mix(0.70, 0.52, wear); spec = 0.20 + 0.12 * wear; sheen = 0.34; tr = 0.05;
    // normal relief: grain bundles at the centimetre scale, a finer twill, seams as sunken lines; all faded by the pixel footprint
    float hgt = (warp * 0.5 + weft * 0.3 + 0.2 * vnoise(rp * 60.0)) * fadeMid * 0.0011 + tw * 0.00030 * fadeFine - seam * 0.0010 + crack * 0.0004 * fadeMid;
    N = sjBump(N, vW, hgt / 0.0007, 0.0007);
  }
  // collar / scarf shadow: the coat is darker under the scarf and inside the collar
  ao *= 1.0 - 0.45 * sstep(1.30, 1.46, rp.y) * (1.0 - sstep(1.50, 1.62, rp.y));
  f.alb = alb * (1.0 - 0.18 * wet); f.N = N; f.V = V; f.rough = rough; f.spec = spec; f.ao = ao; f.wet = wet;
  f.shadow = sunVisibility(vW + N * 0.02);
  f.trans = tr; f.transCol = vec3(1.0, 0.85, 0.65);
  f.sheen = sheen; f.sheenCol = vec3(1.0, 0.82, 0.62) * 0.50;
  vec3 col = sjLight(f);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// =====================================================================================================================
// FRAGMENT - wool (scarf): knit rib pattern, fuzz, backlit glow
// =====================================================================================================================
const FRAG_WOOL = /* glsl */ `
void main() {
  float fs = gl_FrontFacing ? 1.0 : -1.0;
  Fig f = sjFig();
  vec3 N = sjNormal(fs);
  vec3 V = normalize(uCamPos - vW);
  vec2 uvm = vUv;                                        // metres: x across / around, y along / around the tube
  float dist = length(uCamPos - vW);
  float aa = saturate(1.0 - dist * 0.55);               // knit detail fades with distance
  // plain rib: columns of V-stitches
  float colp = uvm.x / 0.0042;
  float rowp = uvm.y / 0.0050;
  float rib = abs(sin(colp * PI));
  float stitch = abs(sin((rowp + 0.5 * floor(colp)) * PI));
  float knit = mix(0.80, 1.12, rib * 0.65 + stitch * 0.35);
  knit = mix(1.0, knit, aa);
  // chunky rib (about 1.1 cm pitch): still readable at film distances where the fine stitches have faded
  float ab = saturate(1.35 - dist * 0.15);
  knit *= mix(1.0, 0.62 + 0.70 * abs(sin(uvm.x / 0.0115 * PI)), ab * ab * (3.0 - 2.0 * ab));
  float nz = vnoise(vRest * 160.0), nz2 = vnoise(vRest * 18.0);
  vec3 crimson = vec3(0.215, 0.024, 0.026);
  float yarn = vnoise(vec3(vRest.x * 300.0, vRest.y * 90.0, vRest.z * 300.0));             // fibre-scale mottling
  vec3 alb = crimson * (0.78 + 0.34 * nz2) * (0.86 + 0.28 * yarn) * knit;
  // two darker stripes near the end of each scarf strip
  if (vCl.w > 0.01) {
    float s = vCl.z;
    float endS = vCl.w - 0.055;                                                         // the fringe hangs below endS
    float stripe = sstep(0.012, 0.0, abs(s - (endS - 0.10))) + sstep(0.010, 0.0, abs(s - (endS - 0.145)));
    alb = mix(alb, vec3(0.10, 0.012, 0.016), stripe * 0.85);
    // loose yarn tassels: twisted strands with a lighter, fluffier tone
    float tass = sstep(endS - 0.002, endS + 0.004, s);
    alb *= 1.0 + tass * (0.25 * sin(s * 900.0 + vRest.x * 400.0) * 0.5 + 0.18);
  }
  // sheen from tiny fibres: lighter, more saturated at grazing angles
  float NdV = saturate(dot(N, V));
  float fuzz = pow(1.0 - NdV, 2.2);
  alb *= 1.0 + 0.35 * fuzz;
  // fuzzy pile: noise-broken edge brightness
  float ao = clamp(0.55 + 0.45 * sstep(0.0, 0.5, nz2 + 0.1) , 0.45, 1.0);
  if (vCl.w > 0.01) { float ex = abs(vEx.z - 0.5) * 2.0; ao *= 1.0 - 0.30 * ex * ex; alb *= 1.0 + 0.30 * sstep(0.7, 1.0, ex) * (0.5 + nz); }   // scarf tails: rolled, fluffy edges
  if (vCl.w < 0.01) ao *= mix(0.50, 1.0, 0.5 + 0.5 * sin(vEx.w * 6.2832));   // wrap: the underside of the tube is darker (v = angle around the tube)
  f.alb = alb; f.N = N; f.V = V; f.rough = 0.95; f.spec = 0.06; f.ao = ao; f.wet = sjPatchWet() * 0.6;
  f.shadow = sunVisibility(vW + N * 0.02);
  f.trans = 0.22; f.transCol = vec3(1.0, 0.30, 0.20);
  f.sheen = 0.45; f.sheenCol = vec3(0.90, 0.16, 0.14);
  vec3 col = sjLight(f);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// =====================================================================================================================
// FRAGMENT - skin (head, neck, hands)
// =====================================================================================================================
const FRAG_SKIN = /* glsl */ `
const vec3 HP = vec3(0.0, 1.585, 0.012);

// scalp hair mask in head space: 1 where hair grows
float sjHairMask(vec3 hp) {
  float phi = atan(abs(hp.x), -hp.z);
  float yh = 0.056 + 0.004 * cos(phi * 5.0);
  yh = mix(yh, 0.028, sstep(0.45, 1.05, phi));
  yh = mix(yh, -0.010, sstep(1.05, 1.40, phi));
  yh = mix(yh, 0.036, sstep(1.40, 1.80, phi));
  yh = mix(yh, -0.082, sstep(1.90, 2.50, phi));
  return sstep(yh - 0.004, yh + 0.004, hp.y);
}

// the head SDF shortens everything below the eye line (subject_head.js warpY): the lower-face features here are authored in the old coordinates
float sjWarpY(float y) {
  const float Y1 = -0.010, Y2 = 0.022, S0 = 1.22;
  if (y >= Y2) return y;
  float t = clamp((y - Y1) / (Y2 - Y1), 0.0, 1.0);
  float H = t * t * t - 0.5 * t * t * t * t;
  return Y2 - S0 * (Y2 - y) - (1.0 - S0) * (Y2 - Y1) * (0.5 - H);
}

void main() {
  float fs = gl_FrontFacing ? 1.0 : -1.0;
  Fig f = sjFig();
  vec3 N = sjNormal(fs);
  vec3 V = normalize(uCamPos - vW);
  vec3 hp = vRest - HP;
  float hy = sjWarpY(hp.y);
  float thin = vEx.x, ao = vEx.y;
  float dist = length(uCamPos - vW);
  // ---- albedo -------------------------------------------------------------------------------------------------------
  vec3 skin = vec3(0.46, 0.330, 0.262);
  float tone = vnoise(vRest * 55.0) * 0.5 + vnoise(vRest * 9.0) * 0.5;
  skin *= 0.90 + 0.20 * tone;
  // weathered flush: cheeks, nose, ears, forehead a little
  vec2 q = vec2(abs(hp.x) - 0.050, hy + 0.012);
  float cheek = exp(-dot(q, q) / 0.00055) * sstep(-0.020, -0.075, hp.z);
  vec2 qn = vec2(hp.x, hy + 0.040);
  float nose = exp(-dot(qn, qn) / 0.00018) * sstep(-0.07, -0.10, hp.z);
  float ear = sstep(0.060, 0.070, abs(hp.x)) * sstep(0.0, 0.01, hp.z) * sstep(0.050, 0.030, hp.z);
  float red = saturate(cheek * 0.55 + nose * 0.75 + ear * 0.55 + thin * 0.25);
  skin = mix(skin, vec3(0.58, 0.24, 0.18), red * 0.42);
  // eye sockets are a little darker and warmer, the area under the eyes slightly bruised
  vec2 qe = vec2(abs(hp.x) - 0.0305, hp.y - 0.003);
  float socket = exp(-dot(qe, qe * vec2(1.0, 1.6)) / 0.00045);
  skin = mix(skin, vec3(0.30, 0.21, 0.18), socket * 0.30 * sstep(-0.040, -0.070, hp.z));
  // eye rims: the lash line (dark liner on the upper lid margin, a finer one below), the lid fold above, a faint blue-brown hollow under the eye
  {
    vec2 ep = vec2(abs(hp.x) - 0.0305, hp.y - 0.0116);
    float cr = cos(0.15), sr = sin(0.15);
    vec2 er = vec2(cr * ep.x + sr * ep.y, -sr * ep.x + cr * ep.y);
    float e = length(er / vec2(0.0152, 0.0068));
    float front = sstep(-0.045, -0.060, hp.z);
    float up = sstep(-0.2, 0.3, er.y);
    float liner = (1.0 - sstep(0.0, mix(0.10, 0.34, up), abs(e - 1.06))) * front;
    skin = mix(skin, vec3(0.018, 0.011, 0.008), liner * mix(0.55, 0.92, up));
    float fold = exp(-pow((e - 1.95) / 0.30, 2.0)) * up * front;
    skin = mix(skin, skin * vec3(0.78, 0.60, 0.56), fold * 0.45);
    float bag = exp(-dot(vec2(ep.x * 1.0, (ep.y + 0.0155) * 1.7), vec2(ep.x * 1.0, (ep.y + 0.0155) * 1.7)) / 0.00016) * (1.0 - up) * front;
    skin = mix(skin, skin * vec3(0.84, 0.72, 0.74), bag * 0.40);
  }
  // lips
  float lipY = sstep(-0.0665, -0.0705, hy) * sstep(-0.0905, -0.0865, hy);
  float lipX = sstep(0.0300, 0.0225, abs(hp.x));
  float lips = lipY * lipX * sstep(-0.074, -0.082, hp.z);
  skin = mix(skin, vec3(0.40, 0.21, 0.18), lips * 0.50);
  float seam = sstep(0.0016, 0.0, abs(hy + 0.0765));
  skin *= 1.0 - 0.45 * seam * lipX * sstep(-0.07, -0.085, hp.z);
  // eyebrows
  float bx = abs(hp.x);
  vec2 qb = vec2((bx - 0.0310) / 0.0205, (hp.y - (0.0318 + 0.0070 * sin(clamp((bx - 0.014) / 0.040, 0.0, 1.0) * 3.14159) - 0.0030 * sstep(0.040, 0.056, bx))) / (0.0050 - 0.0020 * sstep(0.034, 0.054, bx)));
  float brow = (1.0 - sstep(0.55, 1.0, length(qb))) * sstep(0.0, 0.18, 0.043 - abs(hp.x)) * sstep(-0.060, -0.072, hp.z);
  brow *= 0.65 + 0.35 * vnoise(vec2(hp.x * 700.0, hp.y * 220.0));
  skin = mix(skin, vec3(0.050, 0.032, 0.021), saturate(brow) * 0.72);
  // scalp: the hair grows over it (hair locks are drawn on top; the scalp must look like hair roots, not skin)
  float hair = sjHairMask(hp) * step(-0.12, hp.y);
  vec3 hairBase = vec3(0.026, 0.016, 0.010);
  skin = mix(skin, hairBase, hair);
  // a day of stubble: jaw, chin, upper lip, throat (fine noise, darker and drier than the skin)
  {
    float zone = sstep(-0.010, -0.040, hy) * sstep(0.064, 0.048, abs(hp.x)) * (1.0 - sstep(-0.150, -0.118, hp.y)) * sstep(0.035, -0.020, hp.z);
    float sn = vnoise(vRest * vec3(900.0, 1100.0, 900.0)) * 0.6 + vnoise(vRest * 260.0) * 0.4;
    float stub = zone * (1.0 - lips) * sstep(0.30, 0.75, sn) * (1.0 - 0.7 * sstep(0.020, 0.035, abs(hp.x)) * sstep(-0.050, -0.062, hp.y) * 0.0);
    skin = mix(skin, skin * vec3(0.55, 0.52, 0.56) + vec3(0.010, 0.008, 0.007), stub * 0.78);
    skin = mix(skin, skin * vec3(0.90, 0.92, 1.0), zone * 0.30);          // the blue-ish five-o-clock shadow under the skin
  }
  // neck is a little darker below the jaw
  skin *= mix(1.0, 0.82, sstep(-0.095, -0.150, hp.y));
  // hands: slightly redder knuckles
  skin = mix(skin, skin * vec3(1.05, 0.88, 0.85), sstep(1.2, 0.9, vRest.y) * 0.6);
  // pores
  float pore = vnoise(vRest * 420.0) * 0.6 + vnoise(vRest * 800.0) * 0.4;
  N = sjBump(N, vW, pore, 0.0007 * saturate(1.0 - dist * 0.30));
  float wet = sjPatchWet();
  float oil = 0.55 + 0.9 * (sstep(0.018, 0.045, hp.y) * 0.5 + exp(-dot(qn, qn) / 0.0004) * 0.6 + 0.5 * vnoise(vRest * 40.0));
  f.alb = skin; f.N = N; f.V = V; f.rough = mix(0.62 - 0.12 * wet - 0.06 * oil, 0.85, hair); f.spec = mix(0.20 * oil, 0.05, hair); f.ao = ao * (1.0 - 0.30 * hair);
  f.shadow = sunVisibility(vW + N * 0.012);
  f.wrap = vec3(0.52, 0.32, 0.22) * (1.0 - hair);
  f.trans = 0.55 * thin; f.transCol = vec3(1.0, 0.32, 0.16);
  f.sheen = 0.35 * (1.0 - hair); f.sheenCol = vec3(1.0, 0.72, 0.50) * 0.40;
  f.wet = wet * 0.25;
  vec3 col = sjLight(f);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// =====================================================================================================================
// FRAGMENT - eyes
// =====================================================================================================================
const FRAG_EYE = /* glsl */ `
const vec3 EYEC = vec3(0.0305, 1.5965, -0.052);   // right eye centre in rest space (x mirrored for the left)
void main() {
  Fig f = sjFig();
  vec3 N = normalize(vN);
  vec3 V = normalize(uCamPos - vW);
  vec3 gz = normalize(vGaze);
  vec3 dir = vEx.xyz;
  float a = acos(clamp(-dir.z, -1.0, 1.0));
  float ph = atan(dir.y, dir.x);
  float pupil = mix(0.200, 0.265, uStormMisc.x);
  float irisR = 0.50;
  // iris: radial fibres, golden collarette, dark limbal ring
  float fib = vnoise(vec2(ph * 9.0, a * 26.0)) * 0.6 + vnoise(vec2(ph * 21.0, a * 55.0)) * 0.4;
  vec3 irisIn = vec3(0.34, 0.22, 0.080), irisOut = vec3(0.085, 0.120, 0.070);
  vec3 iris = mix(irisIn, irisOut, sstep(0.22, 0.48, a));
  iris *= 0.55 + 0.95 * fib;
  iris = mix(iris, vec3(0.34, 0.22, 0.07), exp(-((a - 0.27) * (a - 0.27)) / 0.0025) * 0.6);
  iris *= mix(1.0, 0.25, sstep(0.42, 0.51, a));
  vec3 sclera = vec3(0.50, 0.455, 0.41);
  vec3 vein = vec3(0.60, 0.34, 0.30);
  float veins = vnoise(vec2(ph * 14.0, a * 6.0)) * sstep(0.7, 1.2, a);
  sclera = mix(sclera, vein, veins * 0.35);
  vec3 alb = mix(iris, sclera, sstep(irisR - 0.02, irisR + 0.02, a));
  alb = mix(alb, vec3(0.004), 1.0 - sstep(pupil - 0.015, pupil + 0.012, a));
  // lid shadow: the upper lid shades the top of the globe, the lower lid a little less
  vec3 ec = EYEC; ec.x *= sign(vRest.x);
  float ey = (vRest.y - ec.y) / 0.0118;
  float ao = 1.0 - 0.80 * sstep(0.05, 0.55, ey) - 0.30 * sstep(-0.25, -0.75, ey);
  ao *= mix(1.0, 0.65, sstep(0.55, 1.0, abs(vRest.x - ec.x) / 0.0118));
  // cornea: a bulge in front of the iris reflecting the sky
  float cmask = 1.0 - sstep(0.52, 0.80, a);
  vec3 Nc = normalize(mix(N, gz, 0.50 * cmask));
  f.alb = alb; f.N = N; f.V = V; f.rough = 0.35; f.spec = 0.2; f.ao = ao; f.shadow = mix(sunVisibility(vW + N * 0.004), 1.0, 0.55);
  f.wrap = vec3(0.3);
  vec3 col = sjLight(f);
  // glossy tear film: sky and sun reflected off the cornea
  vec3 R = reflect(-V, Nc);
  float Fe = 0.03 + 0.97 * pow(1.0 - saturate(dot(Nc, V)), 5.0);
  col += sjEnv(R) * (0.10 + Fe) * (0.5 + 0.7 * cmask) * ao;
  vec3 Lc = normalize(V + vec3(0.25, 0.55, 0.0));                    // a soft key beside the lens: the eyes stay alive when the sun is behind
  col += vec3(1.0, 0.95, 0.88) * pow(saturate(dot(R, Lc)), 240.0) * 1.1 * cmask * ao;
  float glint = pow(saturate(dot(R, uSunDir)), 700.0);
  col += uSunColor * f.shadow * glint * 14.0 * cmask * ao;
  // tear film: a bright wet meniscus along the lower lid margin, and lightning mirrored in the cornea
  float tear = sstep(-0.28, -0.42, ey) * (1.0 - sstep(-0.50, -0.66, ey));
  col += (sjEnv(R) * 0.9 + vec3(1.0, 0.95, 0.90) * 0.12 * saturate(dot(R, Lc) * 0.5 + 0.5)) * tear;
  float flz = uLightA.x;
  if (flz > 0.001) col += uLightColor * flz * pow(saturate(dot(R, normalize(uLightA.yzw))), 40.0) * 2.5 * cmask * ao;
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// =====================================================================================================================
// FRAGMENT - leather boots
// =====================================================================================================================
const FRAG_BOOT = /* glsl */ `
void main() {
  Fig f = sjFig();
  vec3 N = sjNormal(1.0);
  vec3 V = normalize(uCamPos - vW);
  vec3 rp = vec3(abs(vRest.x - 0.095), vRest.y, vRest.z);
  float dist = length(uCamPos - vW);
  float n1 = vnoise(rp * vec3(40.0, 90.0, 40.0)), n2 = vnoise(rp * 260.0), n3 = vnoise(rp * vec3(8.0, 12.0, 8.0));
  vec3 alb = vec3(0.040, 0.024, 0.014) * (0.7 + 0.6 * n3);
  float crease = sstep(0.55, 0.85, n1);
  alb = mix(alb, vec3(0.13, 0.085, 0.050), crease * 0.35 * sstep(0.03, 0.10, rp.y));
  // dust and dried mud towards the sole
  float mud = sstep(0.075, 0.012, rp.y + (n3 - 0.5) * 0.04);
  alb = mix(alb, vec3(0.115, 0.082, 0.052), mud * 0.75);
  // sole / welt
  float sole = sstep(0.016, 0.011, rp.y);
  alb = mix(alb, vec3(0.018, 0.016, 0.015), sole);
  float welt = sstep(0.0025, 0.0, abs(rp.y - 0.021));
  alb = mix(alb, vec3(0.20, 0.15, 0.10), welt * 0.5 * (1.0 - sole));
  float wet = sjPatchWet();
  f.alb = alb; f.N = sjBump(N, vW, n2, 0.0008 * saturate(1.0 - dist * 0.6)); f.V = V;
  f.rough = mix(0.50, 0.68, mud); f.spec = 0.55; f.ao = clamp(0.35 + 0.65 * sstep(0.0, 0.05, rp.y), 0.0, 1.0); f.wet = wet * 0.7;
  f.shadow = sunVisibility(vW + N * 0.02);
  f.sheen = 0.4; f.sheenCol = vec3(1.0, 0.8, 0.6) * 0.4;
  vec3 col = sjLight(f);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// =====================================================================================================================
// FRAGMENT - hair (camera facing clump ribbons with strand streaks, Kajiya-Kay highlights, sun rim, soft alpha)
// =====================================================================================================================
const FRAG_HAIR = /* glsl */ `
void main() {
  vec3 V = normalize(uCamPos - vW);
  vec3 T = normalize(vTan);
  float across = vUv.x;                    // -1 .. 1 across the ribbon (0 on the undercoat shell)
  float al = saturate(vUv.y);              // 0 at the root .. 1 at the tip (interpolated uv can dip below 0: never pow() it raw)
  float seed = vCl.y;
  bool cap = vCl.x < 0.00005;              // the undercoat shell (no ribbon expansion)
  bool wisp = !cap && vCl.x < 0.0019;      // thin flyaway strand
  float ax = abs(across);
  // strand streaks: a few darker / lighter strand bundles running along the clump
  float st1 = vnoise(vec2(across * 6.0 + seed * 53.0, al * 2.0 + seed * 17.0));
  float dHair = length(uCamPos - vW);
  float st2 = vnoise(vec2(across * 15.0 + seed * 31.0, al * 4.0 + seed * 5.0));
  float streak = mix(st1, st1 * 0.62 + st2 * 0.38, saturate(1.6 - dHair * 0.8));      // the fine strand bundles fade out with distance (they would only alias)
  // coverage: frayed soft edges and a frayed pointed tip
  float cov = 1.0;
  if (!cap) {
    cov = 1.0 - sstep(0.55, 1.0, ax + (0.5 - streak) * 0.34);
    cov *= 1.0 - sstep(0.70, 1.0, al + (streak - 0.5) * 0.30);
    if (wisp) cov *= 0.75;
  }
#ifdef A2C
  if (cov < 0.03) discard;
#else
  float dith = hash12(gl_FragCoord.xy + seed * 91.0);
  if (cov < dith * 0.9 + 0.05) discard;
#endif
  // shading normals: the smooth dome normal lights the hair as a mass; the ribbon cylinder adds clump relief
  vec3 Nv = normalize(vVol);
  vec3 B = normalize(cross(T, V));
  vec3 Nc = normalize(B * across + V * sqrt(max(0.0, 1.0 - across * across)));
  vec3 Nh = cap ? Nv : normalize(Nv * 0.85 + Nc * 0.55);
  float tone = fract(seed * 7.31), tone2 = fract(seed * 13.17 + 0.37);
  // dark chestnut, clump by clump a little warmer / lighter; the streaks break every clump into strand bundles
  vec3 alb = mix(vec3(0.0135, 0.0075, 0.0042), vec3(0.036, 0.0200, 0.0105), tone);
  alb *= 0.78 + 0.44 * streak;
  alb *= 1.0 + 0.45 * al * tone2;
  if (cap) alb = vec3(0.016, 0.0090, 0.0050) * (0.7 + 0.6 * vnoise(vRest * 140.0));
  float wet = sjPatchWet();
  alb *= 1.0 - 0.30 * wet;
  float ao = cap ? 0.55 : mix(0.34, 1.0, sstep(0.0, 0.55, al));                       // roots are buried in the mass of hair
  if (!cap) ao *= 0.78 + 0.22 * sstep(-0.9, 0.9, across);
  vec3 L = uSunDir;
  float shadow = sunVisibility(vW);
  vec3 sunC = uSunColor * shadow;
  // diffuse: wrapped, mostly from the volume normal
  float NdLv = dot(Nv, L), NdLh = dot(Nh, L);
  float lit = mix(saturate(NdLh * 0.60 + 0.40), saturate(NdLv * 0.55 + 0.45), 0.55);
  lit *= lit;
  vec3 col = alb * sunC * lit * mix(0.50, 1.0, ao);
  // Kajiya-Kay: a sharp near-white lobe and a broader, warm, root-shifted one; broken up by the streaks, strongest mid-ribbon, only on the sun side
  float TdL = dot(T, L), TdV = dot(T, V);
  float sinTL = sqrt(max(0.0, 1.0 - TdL * TdL)), sinTV = sqrt(max(0.0, 1.0 - TdV * TdV));
  float kk1 = TdL * TdV + sinTL * sinTV;
  float TdL2 = clamp(TdL + 0.16, -1.0, 1.0);
  float kk2 = TdL2 * TdV + sqrt(max(0.0, 1.0 - TdL2 * TdL2)) * sinTV;
  float lobe1 = pow(saturate(kk1), 70.0 * (1.0 - 0.4 * wet));
  float lobe2 = pow(saturate(kk2), 14.0);
  float face = saturate(NdLv * 1.4 + 0.25);
  float brk = 0.30 + 1.1 * streak * streak;
  float mid = cap ? 0.35 : (1.0 - ax * ax);
  col += sunC * (lobe1 * vec3(1.0, 0.90, 0.76) * 0.20 + lobe2 * vec3(1.0, 0.60, 0.30) * 0.075) * face * brk * mid * ao * (0.55 + 0.9 * tone);
  // backlit glow: the low sun shining through the strands towards the viewer (a thin warm rim)
  float back = pow(saturate(dot(-L, V) * 0.5 + 0.5), 5.0);
  col += alb * vec3(1.0, 0.58, 0.28) * sunC * back * 1.5 * (0.30 + 0.70 * al) * ao * (0.5 + 0.9 * streak);
  vec3 amb = mix(uAmbBottom, uAmbTop, Nv.y * 0.5 + 0.5) * uAmbIntensity;
  col += alb * mix(amb, vec3(dot(amb, vec3(0.33))) * vec3(1.0, 0.82, 0.62), 0.65) * ao * 2.0;
  // the sky sheen on the dome (hair is a good diffuse reflector of the open sky)
  col += sjEnv(reflect(-V, Nh)) * vec3(1.0, 0.80, 0.62) * 0.014 * ao * saturate(Nv.y * 1.2 + 0.2) * (0.4 + 0.9 * streak);
  // cinematographer's fill from the camera side when the sun is behind / hidden (same as the other materials)
  {
    float sunL = dot(uSunColor * shadow, vec3(0.3, 0.55, 0.15));
    float need = 1.0 - saturate(sunL * 0.35);
    col += alb * vec3(1.0, 0.80, 0.62) * (0.060 * need) * (saturate(dot(Nv, V)) * 0.7 + 0.3) * ao;
  }
  float fl = uLightA.x;
  if (fl > 0.001) col += alb * uLightColor * fl * 0.6 * ao;
#ifdef A2C
  gl_FragColor = vec4(max(col, vec3(0.0)), cov);
#else
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
#endif
}
`;

// =====================================================================================================================
// material factory
// =====================================================================================================================
export function createSubjectMaterials(ctx, shared) {
  const U = ctx.uniforms(shared);
  const a2c = !!(ctx.quality && ctx.quality.msaa >= 2);           // alpha-to-coverage needs the MSAA scene target; otherwise dithered discard
  const vsrc = GLSL.header + GLSL.common + GLSL.wind + VERT;
  const fpre = GLSL.standard + FRAG_COMMON;
  const make = (frag, defines, opts = {}) => new THREE.ShaderMaterial({
    vertexShader: vsrc, fragmentShader: fpre + frag, uniforms: U, defines, side: THREE.FrontSide, ...opts,
  });
  const makeDepth = (defines) => new THREE.ShaderMaterial({
    vertexShader: vsrc, fragmentShader: DEPTH_FRAG, uniforms: U, defines: { SJ_DEPTH: '', ...defines }, side: THREE.DoubleSide, colorWrite: false,
  });
  const m = {
    cloth: make(FRAG_CLOTH, { SJ_CLOTH: '' }, { side: THREE.DoubleSide }),
    wool: make(FRAG_WOOL, { SJ_WOOL: '' }, { side: THREE.DoubleSide }),
    skin: make(FRAG_SKIN, { SJ_SKIN: '' }),
    eye: make(FRAG_EYE, { SJ_EYE: '' }),
    boot: make(FRAG_BOOT, { SJ_BOOT: '' }),
    hair: make(FRAG_HAIR, { SJ_HAIR: '', ...(a2c ? { A2C: '' } : {}) }, { side: THREE.DoubleSide, alphaToCoverage: a2c }),
    depth: {
      cloth: makeDepth({ SJ_CLOTH: '' }),
      wool: makeDepth({ SJ_WOOL: '' }),
      skin: makeDepth({ SJ_SKIN: '' }),
      boot: makeDepth({ SJ_BOOT: '' }),
    },
  };
  return m;
}
