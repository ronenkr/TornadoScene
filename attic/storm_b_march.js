// March + resolve + cloud-shadow shaders for renderer B.
import { GLSL } from './shaderlib.js';
import { SKY } from './storm_b_glsl.js';
import { FIELD } from './storm_b_field.js';

const F = (x) => (Number.isInteger(x) ? x.toFixed(1) : String(+x.toPrecision(7)));

// light helpers shared by the march and the shadow pass
const LIGHT = (T) => /* glsl */ `
float hgp(float c, float g) { float g2 = g * g; return (1.0 - g2) / (12.566370614 * pow(max(1.0 + g2 - 2.0 * g * c, 1e-3), 1.5)); }
float hgDual(float c, float k) { return mix(hgp(c, -0.22 * k), hgp(c, 0.80 * k), ${F(T.fwdLobe)}); }
// multi-octave (multiple scattering approximation) phase * transmittance
float msPhase(float c, float tau) {
  float s = 0.0, a = 1.0, b = 1.0, k = 1.0;
  for (int i = 0; i < 3; i++) { s += b * hgDual(c, k) * exp(-tau * a); a *= 0.5; b *= 0.5; k *= 0.5; }
  return s;
}
float ign(vec2 p, float f) { return fract(52.9829189 * fract(dot(p + f * 5.588238, vec2(0.06711056, 0.00583715)))); }

// light sample tables: fine samples are geometric (35 m .. 1.9 km) with the full cloud density;
// coarse samples (envelope only) cover the long haul to 18 km
const float LC_E[5] = float[5](1900.0, 4200.0, 8000.0, 13000.0, 22000.0);

// optical depth (SIG*rho integrated) toward the sun from storm-relative P
float sunTau(vec3 P, int nFine, float jit) {
  float tau = 0.0;
  float bd, se;
  float r = pow(1900.0 / 35.0, 1.0 / max(float(nFine) - 1.0, 1.0));
  float sr = sqrt(r);
  for (int k = 0; k < 6; k++) {
    if (k >= nFine) break;
    float dk = 35.0 * pow(r, float(k));
    float len = dk * (sr - 1.0 / sr);
    if (k == 0) len = dk * sr;
    vec3 q = P + uSunDir * (dk * (0.8 + 0.4 * jit));
    float rho = cloudDensity(q, 30.0 * dk * 0.1 + 20.0, k < 2 ? 2 : (k < 4 ? 1 : 0), bd, se);
    float rb; float rr = rainDensity(q, 60.0, rb);
    tau += (rho * SIG_CLOUD + rr * SIG_RAIN) * len;
  }
  // coarse, stochastic samples across long segments (envelope density only)
  for (int k = 0; k < 4; k++) {
    float d0 = k == 0 ? 1900.0 : LC_E[k - 1], d1 = LC_E[k];
    vec3 q = P + uSunDir * mix(d0, d1, fract(jit * 7.31 + float(k) * 0.37));
    float bd2, se2;
    float rho = cloudDensity(q, 400.0, 0, bd2, se2);
    float rb2; float rr2 = (k < 3) ? rainDensity(q, 200.0, rb2) : 0.0;
    tau += (rho * 0.62 * SIG_CLOUD + rr2 * SIG_RAIN * 0.8) * (d1 - d0) * 0.55;
  }
  return tau;
}
`;

export const LIGHT_X = LIGHT;

export const MARCH_FRAG = (T) => /* glsl */ `
layout(location = 1) out highp vec4 oB;
layout(location = 2) out highp vec4 oD;
${GLSL.header}
${GLSL.common}
uniform vec4 uWind;
${SKY}
${FIELD(T)}
${LIGHT(T)}
uniform sampler2D tDepth;
uniform mat4 uInvViewProj;
uniform vec3 uCamFwd;
uniform vec2 uNearFar;
uniform vec2 uLowSize;
uniform float uPixAng, uFrame, uSteps, uLightSteps, uDetail, uStepMul, uDebug;
varying vec2 vUv;

float linZ(float d) { return (uNearFar.x * uNearFar.y) / (uNearFar.y - d * (uNearFar.y - uNearFar.x)); }

void main() {
  fieldSetup();
  vec2 uv = vUv;
  vec4 wpos = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(wpos.xyz / wpos.w - uCamPos);
  vec3 ro = uCamPos;
  float fwdk = max(dot(rd, uCamFwd), 1e-3);

  // nearest scene depth in this low-res footprint
  float zmin = 6.0e4;
  {
    vec2 o = 0.25 / uLowSize;
    float d0 = texture2D(tDepth, uv + vec2(-o.x, -o.y)).r, d1 = texture2D(tDepth, uv + vec2(o.x, -o.y)).r;
    float d2 = texture2D(tDepth, uv + vec2(-o.x, o.y)).r, d3 = texture2D(tDepth, uv + vec2(o.x, o.y)).r;
    float dm = min(min(d0, d1), min(d2, d3));
    if (dm < 0.99999) zmin = min(linZ(dm) / fwdk, 6.0e4);
  }

  const float SLAB_LO = -80.0;
  const float SLAB_HI = 13400.0;
  float t0 = 0.0, t1 = 9.0e4;
  if (abs(rd.y) > 1e-5) {
    float ta = (SLAB_LO - ro.y) / rd.y, tb = (SLAB_HI - ro.y) / rd.y;
    t0 = max(0.0, min(ta, tb)); t1 = min(9.0e4, max(ta, tb));
  } else if (ro.y < SLAB_LO || ro.y > SLAB_HI) { t0 = 1e9; }

  vec3 L = vec3(0.0), LB = vec3(0.0);
  float T = 1.0, TB = 1.0, wt = 0.0, ws = 0.0, wtB = 0.0, wsB = 0.0;
  bool snapped = false;
  #define T_KTOP ${F(T.kTop)}
  #define T_KBOT ${F(T.kBot)}
  #define T_KBOT2 ${F(T.kBot2)}
  #define T_KSUN ${F(T.kSun)}
  #define T_CLOUDHAZE ${F(T.cloudHaze)}
  #define T_LOWSHADE ${F(T.lowShade)}
  float jit = ign(gl_FragCoord.xy, uFrame);
  float jit2 = ign(gl_FragCoord.yx + 17.0, uFrame * 1.7 + 3.0);
  int nSteps = 0;

  if (t0 < t1) {
    float t = t0 + jit * 20.0;
    vec3 sunC = uSunColor;
    for (int i = 0; i < ${T.maxSteps}; i++) {
      if (float(i) >= uSteps || t >= t1) break;
      if (!snapped && t >= zmin) { snapped = true; LB = L; TB = T; wtB = wt; wsB = ws; }
      nSteps = i;
      float foot = max(t * uPixAng, 0.3);
      vec3 p = ro + rd * t;
      vec3 P = toStorm(p);
      float stepMin = max(foot * 2.0, 24.0) * uStepMul;
      float bc, se, br;
      int lod = uDetail > 0.9 ? 2 : (uDetail > 0.5 ? 1 : 0);
      float rhoC = cloudDensity(P, foot, lod, bc, se);
      float rhoR = rainDensity(P, foot, br);
      float dt = stepMin;
      float bound = min(bc, br);
      if (bound > 0.0) dt = max(bound * 0.7, stepMin);
      else if (rhoC <= 0.0 && rhoR <= 0.0) dt = max(-se * 0.3, stepMin);
      if (!snapped && t + dt > zmin) dt = max(zmin - t, 0.25);
      float sigC = rhoC * SIG_CLOUD, sigR = rhoR * SIG_RAIN;
      float sig = sigC + sigR;
      if (sig > 2e-4) {
        float tau = sunTau(P, int(uLightSteps), jit2);
        if (uDebug > 4.5 && uDebug < 5.5) { L = vec3(tau / 12.0, 1.0 / (1.0 + tau), exp(-tau)); T = 0.0; break; }
        float cosT = dot(rd, uSunDir);
        float hh = sstep(1500.0, 9000.0, P.y);
        vec3 sunCol = mix(uSunColor, vec3(1.0, 0.84, 0.70) * luma(uSunColor) * 1.05, hh * 0.5);
        // the low storm sits in the long shadow of unmodelled flanking cloud / dust: only the upper tower catches full sun
        sunCol *= mix(T_LOWSHADE, 1.0, sstep(1300.0, 5200.0, P.y + gH * 0.0));
        float ph = msPhase(cosT, tau);
        // sky openness: probes straight up and sideways (outward from the storm axis)
        float bu, su, bo, so;
        float up = cloudDensity(P + vec3(0.0, 350.0, 0.0), 300.0, 0, bu, su);
        vec2 hd = P.xz / max(length(P.xz), 1.0);
        float sd = cloudDensity(P + vec3(hd.x, 0.15, hd.y) * 300.0, 300.0, 0, bo, so);
        float open = max(exp(-up * 2.5), 0.85 * exp(-sd * 2.5));
        vec3 amb = (uAmbTop * open * T_KTOP + mix(uAmbBottom * T_KBOT, uAmbTop * T_KBOT2, 0.5) * (1.0 - open)) * uAmbIntensity;
        vec3 Sc = sunCol * ph * T_KSUN + amb;
        // lightning
        vec3 pw = p;
        float lg = uLightA.x * 0.10;
        for (int k = 0; k < 3; k++) {
          vec3 dd = pw - uSheet[k].xyz;
          float r2 = dot(dd, dd) / (uSheet[k].w * uSheet[k].w + 1.0);
          lg += uSheetA[k] * 2.2 / (1.0 + r2);
        }
        Sc += uLightColor * lg;
        vec3 Sr = Sc * vec3(0.78, 0.86, 1.0);      // rain: cooler, less bright
        vec3 S = (sigC * Sc + sigR * Sr * 0.8) / sig;
        // haze toward the sample (clouds sit above most of the haze layer: reduced)
        float th = exp(-hazeTau(ro.y, rd.y, t) * T_CLOUDHAZE);
        vec3 Sh = S * th + hazeCol(rd) * (1.0 - th);
        float Ts = exp(-sig * dt);
        float a = (1.0 - Ts);
        L += T * a * Sh;
        wt += T * a * t; ws += T * a;
        T *= Ts;
        if (T < 0.012) { T = 0.0; break; }
      }
      t += dt;
    }
  }
  if (!snapped) { LB = L; TB = T; wtB = wt; wsB = ws; }
  float tHitA = ws > 1e-4 ? wt / ws : 1.0e5;
  float tHitB = wsB > 1e-4 ? wtB / wsB : 1.0e5;
  gl_FragColor = vec4(L, T);
  oB = vec4(LB, TB);
  oD = vec4(zmin, tHitA, tHitB, float(nSteps));
}
`;

export const RESOLVE_FRAG = () => /* glsl */ `
layout(location = 1) out highp vec4 oB;
layout(location = 2) out highp vec4 oD;
${GLSL.header}
${GLSL.common}
uniform sampler2D tCurA, tCurB, tCurD, tHistA, tHistB;
uniform mat4 uInvViewProj, uPrevViewProj;
uniform vec2 uLowSize;
uniform float uAlpha, uReset;
varying vec2 vUv;
void main() {
  vec2 uv = vUv;
  vec4 cA = texture2D(tCurA, uv), cB = texture2D(tCurB, uv), cD = texture2D(tCurD, uv);
  if (uReset > 0.5) { gl_FragColor = cA; oB = cB; oD = cD; return; }
  vec4 wpos = uInvViewProj * vec4(uv * 2.0 - 1.0, 1.0, 1.0);
  vec3 rd = normalize(wpos.xyz / wpos.w - uCamPos);
  // neighbourhood statistics of the current frame (variance clipping)
  vec2 px = 1.0 / uLowSize;
  vec4 m1A = vec4(0.0), m2A = vec4(0.0), m1B = vec4(0.0), m2B = vec4(0.0);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 o = uv + vec2(float(i), float(j)) * px;
    vec4 a = texture2D(tCurA, o), b = texture2D(tCurB, o);
    m1A += a; m2A += a * a; m1B += b; m2B += b * b;
  }
  m1A /= 9.0; m2A /= 9.0; m1B /= 9.0; m2B /= 9.0;
  vec4 sA = sqrt(max(m2A - m1A * m1A, 0.0)) * 1.6 + 0.004, sB = sqrt(max(m2B - m1B * m1B, 0.0)) * 1.6 + 0.004;
  // reproject: A by its transmittance-weighted hit distance, B by the nearest scene depth / its hit distance
  vec3 wA = uCamPos + rd * min(cD.y, 1.0e5);
  float tb = cD.z < 9.0e4 ? cD.z : min(cD.x, 1.0e5);
  vec3 wB = uCamPos + rd * tb;
  vec4 pa = uPrevViewProj * vec4(wA, 1.0), pb = uPrevViewProj * vec4(wB, 1.0);
  vec2 ua = pa.xy / pa.w * 0.5 + 0.5, ub = pb.xy / pb.w * 0.5 + 0.5;
  float okA = (pa.w > 0.0 && all(greaterThan(ua, vec2(0.0))) && all(lessThan(ua, vec2(1.0)))) ? 1.0 : 0.0;
  float okB = (pb.w > 0.0 && all(greaterThan(ub, vec2(0.0))) && all(lessThan(ub, vec2(1.0)))) ? 1.0 : 0.0;
  vec4 hA = texture2D(tHistA, ua), hB = texture2D(tHistB, ub);
  hA = clamp(hA, m1A - sA, m1A + sA); hB = clamp(hB, m1B - sB, m1B + sB);
  gl_FragColor = mix(cA, mix(hA, cA, uAlpha), okA);
  oB = mix(cB, mix(hB, cB, uAlpha), okB);
  oD = cD;
}
`;

// ground-level sun transmittance map (R); G = rain/dark-sky factor reserved
export const SHADOW_FRAG = (T) => /* glsl */ `
${GLSL.header}
${GLSL.common}
uniform vec4 uWind;
${SKY}
${FIELD(T)}
${LIGHT(T)}
${GLSL.terrain}
uniform vec4 uRect;
uniform float uFrame;
varying vec2 vUv;
void main() {
  fieldSetup();
  vec2 xz = uRect.xy + vUv * uRect.zw;
  float gy = terrainHeight(xz);
  vec3 p = vec3(xz.x, gy + 1.5, xz.y);
  vec3 P = toStorm(p);
  float jit = ign(gl_FragCoord.xy, uFrame);
  float tau = 0.0;
  float bd, se;
  // log-spaced samples along the sun ray (stochastic within each segment)
  float d0 = 0.0;
  for (int k = 0; k < 12; k++) {
    float d1 = 40.0 * pow(1.78, float(k + 1));
    float d = mix(d0, d1, fract(jit + float(k) * 0.618));
    vec3 q = P + uSunDir * d;
    float r = cloudDensity(q, 300.0, 0, bd, se);
    float rb; float rr = rainDensity(q, 200.0, rb);
    tau += (r * 0.7 * SIG_CLOUD + rr * SIG_RAIN) * (d1 - d0);
    d0 = d1;
  }
  float tr = exp(-tau * 0.5);
  gl_FragColor = vec4(tr, 0.0, 0.0, 1.0);
}
`;
