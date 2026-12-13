// =====================================================================================================
// storm_vortex_glsl.js - the VORTEX part of the storm renderer: tornado funnel geometry, the calm eye "chimney"
// (holeRadius / holeD carve a hollow through the whole cell) and the funnel's condensate + dust media.
// Spliced into STORM_CHUNK (storm_glsl.js) at the marked places; they use helpers declared before the splice
// points (uniforms uFunnelA/B/C, tShape, sstep, sat, sq, uTime, SIG_F ...).
//   VORTEX_GEOM  : funnelTipY() funnelAxis(y) funnelROut(y) funnelRin(y) funnelEyeFrac() holeRadius(y) holeD(p) vortexEmpty(p)
//   VORTEX_MEDIA : vec2 funnelMedia(p, fp) -> (condensate sigma, dust/debris sigma); fp >= 30 = cheap analytic version
//   VORTEX_LIGHT : vortexSunTau(p) analytic sun shadow of the wall; vortexGlow(p, out dim) amber light of the calm eye + dark dirty low wall; vortexHazeK (less haze on funnel samples);
//                  vortexFlicker (internal discharges). Globals set as side effects: vxShade (funnelMedia), vxFlk (vortexGlow).
// Owner: the "vortex" engineer (S2). The march loop that consumes these lives in MARCH_FRAG (storm_glsl.js).
// Conventions: rotation is counter-clockwise seen from above: phi = atan(-dz, dx) grows from east to north.
// =====================================================================================================

export const VORTEX_GEOM = /* glsl */ `
// ---------------------------------------------------------------------------------------------------
// funnel geometry
// ---------------------------------------------------------------------------------------------------
float vxRot() { return uTime * uFunnelB.z * 0.42; }                 // rigid rotation of the visible wall pattern (rad, CCW +)
float vxTwist(float y, float R) { return 0.8 * y / (R + 30.0); }    // helical lean of the striations with height

// tileable-noise lookup on a circle of the unrolled wall (angle, height): seamless around the funnel
vec4 vxCirc(float ang, float y, float cr, float sy, float z0) {
  return textureLod(tShape, vec3(0.5 + cr * cos(ang), 0.5 + cr * sin(ang), y * sy + z0), 0.0);
}

float vxFlk = 1.0;     // set by vortexGlow: attenuation of the lightning sheet light on the glowing eye skin (flashes flicker, they do not blow out the amber walls)
float vxShade = 1.0;   // set by funnelMedia: surface-texture brightness modulation of the sample just evaluated (1 = none)
float vxRelief = -1.0; // set by funnelMedia (camera march): surface relief of the inner skin at the sample, 0 hollow .. 1 bulge (-1 = not evaluated); lights the glow windows
float vxVeil = 0.0;    // set by funnelMedia: fraction of the sample's condensate that is a chimney veil (lit by the sky opening, not by the dirty wall glow)

vec2 funnelAxis(float y) {
  float H = uFunnelC.x;
  float u = clamp(y / H, 0.0, 2.2);
  float rope = uFunnelB.w;
  vec2 lean = uFunnelC.yz * (1.0 + 1.3 * rope);
  vec2 off = lean * (u * u);
  vec2 dir = normalize(lean + vec2(1e-3, 0.0));
  vec2 perp = vec2(-dir.y, dir.x);
  float amp = uFunnelA.z * 0.10 * (1.0 - rope) + rope * (35.0 + 95.0 * min(u, 1.2));
  float wob = amp * sin(y * 0.0105 + uTime * 0.85) + 0.5 * amp * sin(y * 0.027 - uTime * 1.3 + 2.0);
  return uFunnelA.xy + off + perp * wob * sstep(0.0, 160.0, y);
}
// altitude of the lowest point of the funnel cloud. The wall cloud lowers the base ~300 m below H, so a pendant funnel hangs a further
// ~500 m lower than the bare touch fraction says (otherwise it would sit entirely inside the wall cloud); down on the ground the two agree
float funnelTipY() {
  float H = uFunnelC.x, touch = uFunnelB.x;
  return max(H * (1.0 - touch) - 520.0 * (1.0 - sstep(0.42, 0.85, touch)), 0.0);
}
float funnelROut(float y) {
  float H = uFunnelC.x, touch = uFunnelB.x, W = uFunnelA.z, rope = uFunnelB.w;
  float yTip = funnelTipY();
  float v = clamp((y - yTip) / max(H - yTip, 1.0), 0.0, 1.0);
  float pend = mix(1.6, 1.0, sstep(0.55, 1.0, touch));          // pendant funnel cloud aloft: exaggerated so that it reads at 4 km; scale-true once down
  float Rtip = mix(7.0, W, sstep(0.55, 1.0, touch));
  float Rtop = mix(max(110.0, W * 2.5 + 40.0) * pend, max(26.0, W * 1.6), rope);
  return mix(Rtip, Rtop, pow(v, mix(1.9, 1.35, rope)));
}
float funnelEyeFrac() { return uFunnelA.w / max(uFunnelA.z, 1.0) * (1.0 - uFunnelB.w); }
// the calm eye also bellies out between 0.3 H and H (stadium effect): the sky opening seen from the floor grows from ~12 to ~17 deg
float funnelEyeBelly(float y) { return 1.0 + 0.55 * sstep(0.25 * uFunnelC.x, 0.90 * uFunnelC.x, y) * (1.0 - uFunnelB.w) * sstep(0.85, 1.0, uFunnelB.x); }
float funnelRin(float y) { return funnelROut(y) * funnelEyeFrac() * funnelEyeBelly(y); }

// radius of the hollow ("eye chimney") through the whole storm; 0 before the tornado is on the ground.
// Stadium effect: the walls widen with height (x2.5 at cloud base, then flaring out through the cell).
float holeRadius(float y) {
  float eyeOn = sstep(0.85, 1.0, uFunnelB.x);
  if (eyeOn <= 0.0) return 0.0;
  float H = uFunnelC.x;
  float R;
  if (y <= H) R = funnelRin(y);
  else {
    float RH = funnelRin(H);
    float d = (y - H) / H;
    R = max(RH, min(RH * (1.0 + 1.2 * d + 0.10 * d * d), 0.46 * y));
  }
  return R * eyeOn;
}
// signed distance outside the hollow (>0 = outside = cloud allowed); the rim is irregular
float holeD(vec3 p) {
  if (uFunnelB.x < 0.85) return 1.0e5;
  vec2 q = p.xz - funnelAxis(min(p.y, uFunnelC.x * 2.2));
  float R = holeRadius(p.y);
  float d = length(q) - R;
  if (p.y > uFunnelC.x * 0.40 && abs(d) < 0.8 * R + 200.0) {
    float H = uFunnelC.x;
    float ang = atan(-q.y, q.x) - vxRot() * 0.35;
    float near = 1.0 - sstep(0.5 * R + 100.0, 0.8 * R + 200.0, abs(d));
    if (p.y > H * 0.7) {
      vec4 n = vxCirc(ang, p.y, 0.14, 0.00006, 0.3);
      vec4 n2 = vxCirc(ang * 3.0, p.y, 0.09, 0.00013, 0.8);
      float shape = 0.20 * sin(2.0 * ang + 0.3) + 0.14 * sin(3.0 * ang - 1.1) + 0.07 * sin(5.0 * ang + 2.0)
                  + 0.9 * (n.g * 0.6 + n.b * 0.4 - 0.45) + 0.35 * (n2.g - 0.43);
      d -= R * shape * sstep(0.7, 1.4, p.y / H) * near;
    }
    // billows and terraces: the chimney wall is a stack of irregular ledges and lobes (tens to hundreds of metres), not a smooth flare
    if (abs(d) < 0.35 * R + 110.0) {
      float rot = vxRot();
      vec4 b1 = vxCirc(ang * 2.0 + 1.3, p.y, 0.16, 0.00048, 0.55);                        // lobes ~150-300 m tall, ~8 around
      vec2 qr = rot2(-rot * 0.5) * q;
      vec4 b2 = nShape(vec3(qr.x, p.y * 1.25, qr.y), 210.0 + 0.2 * R);                      // small billows
      float bl = 0.20 * R * (b1.g * 0.6 + b1.b * 0.4 - 0.43) * 1.6 + (22.0 + 0.07 * R) * (b2.g * 0.7 + b2.b * 0.3 - 0.43) * 2.0;
      d -= bl * sstep(0.40 * H, 0.85 * H, p.y) * (1.0 - sstep(0.35 * R + 60.0, 0.35 * R + 110.0, abs(d)));
    }
  }
  return d;
}

// distance we may safely skip when no funnel media can be present (<=0: may be present)
float vortexEmpty(vec3 p) {
  if (uFunnelB.x < 0.03) return 1.0e5;
  vec2 ax = uFunnelA.xy + uFunnelC.yz * 0.5;
  float Rf = uFunnelA.z * 3.4 + 420.0 + length(uFunnelC.yz) * 2.0;
  return max(length(p.xz - ax) - Rf, p.y - 1.28 * uFunnelC.x);
}

`;

export const VORTEX_MEDIA = /* glsl */ `
// ---------------------------------------------------------------------------------------------------
// funnel media: returns (condensate sigma, dust/debris sigma). fp = footprint (m/pixel), >= 30: cheap analytic version
// (light marches / shadow map), < 30: the full noisy version for the camera march.
// ---------------------------------------------------------------------------------------------------
// translucent curtains inside the calm chimney: three thin cylindrical sheets (0.56 / 0.75 / 0.94 of the chimney radius), each torn into irregular streaks
// that shear along the helical flow, each with its own slow billow of radius and its own rotation rate (differential rotation = parallax: a lone smooth
// tube reads as a tunnel, layered gauze reads as a space). Returns condensate sigma; vsh = brightness modulation of the patch.
float eyeVeils(vec3 p, vec2 q, float r, float y, float Rin, float on, out float vsh) {
  vsh = 1.0;
  float H = uFunnelC.x;
  float env = on * sstep(10.0, 80.0, y) * (1.0 - sstep(0.07 * H, 0.24 * H, y)) * sstep(12.0, 55.0, length(p - uCamPos));   // low scud only (below ~250 m): none near the lens (out-of-focus blobs), none up the chimney (seen edge-on from the floor a higher curtain is a fog that dirties / whitens the sky opening)
  if (env < 0.01) return 0.0;
  float ang = 0.0;
  bool haveAng = false;
  float tot = 0.0, sh = 0.0;
  for (int k = 0; k < 3; k++) {
    float fk = float(k);
    float fr = 0.56 + 0.19 * fk;
    float th = (9.0 + 0.11 * Rin) * (1.0 + 0.10 * fk);
    float rk0 = fr * Rin;
    if (abs(r - rk0) > 2.4 * th + 0.22 * rk0) continue;
    if (!haveAng) { ang = atan(-q.y, q.x); haveAng = true; }
    float a = ang - vxRot() * (1.7 - 0.45 * fk) + 1.4 * y / (Rin + 90.0) + 2.1 * fk;
    float hel = (k == 1) ? -2.0 : 2.0 + fk;                                   // whole turns of shear per revolution: seamless helical streaks, long and tilted (not round cells)
    vec4 nb = vxCirc(a, y, 0.19 + 0.04 * fk, 0.0008, 0.17 + 0.29 * fk);
    vec4 nm = vxCirc(a + 0.7, y, 0.20 + 0.03 * fk, 0.0011, 0.43 + 0.31 * fk + hel * (a + 0.7) / 6.2831853);
    float rk = rk0 * (1.0 + 0.34 * (nb.g * 0.6 + nb.b * 0.4 - 0.43));
    float dd = (r - rk) / th;
    float prof = exp(-dd * dd * 1.3);
    float tear = sstep(0.32, 0.58, nm.r * 0.45 + nm.g * 0.35 + nm.b * 0.20);
    float s = prof * tear * (1.0 - 0.18 * fk);
    tot += s;
    sh += s * (0.55 + 1.0 * sstep(0.3, 0.8, nb.g));
  }
  vsh = tot > 1e-4 ? sh / tot : 1.0;
  return 0.0060 * tot * env;
}

vec2 funnelMedia(vec3 p, float fp) {
  float touch = uFunnelB.x;
  float H = uFunnelC.x;
  float y = p.y;
  vxShade = 1.0;
  vxVeil = 0.0;
  vxRelief = -1.0;
  if (touch < 0.03 || y > H * 1.28) return vec2(0.0);
  float W = uFunnelA.z, rope = uFunnelB.w;
  float yTip = funnelTipY();
  vec2 q = p.xz - funnelAxis(y);
  float r = length(q);
  float Rout = funnelROut(max(y, yTip));
  float ef = funnelEyeFrac() * funnelEyeBelly(y);
  float rho = r / max(Rout, 1.0);
  bool full = fp < 30.0;
  float cond = 0.0, dust = 0.0, bowl = 0.0;
  float phi = 0.0, rot = 0.0;

  // ---- ground debris bowl: dirt thrown out around the base, rolling in spiral arms
  float deb = max(uFunnelC.w, 0.45 * sstep(0.92, 1.0, touch)) * sstep(0.6, 1.0, touch);   // the dust bowl blooms the moment the funnel reaches the ground
  float hD = 68.0 + 0.38 * W;
  if (deb > 0.01 && y < 4.5 * hD) {
    float Rg = max(W, 10.0);
    float rin = Rg * ef;
    float radial = sstep(rin * 0.9, rin * 1.5 + 12.0, r) * sq(1.0 - sstep(Rg * 1.05, Rg * 2.9 + 135.0, r));   // dense at the wall, thinning quickly outward (the wedge must stay visible from 400 m)
    float k = radial * exp(-y / hD);
    if (k > 0.002) {
      float n = 0.5;
      if (full) {
        float a = -uTime * 0.35 * uFunnelB.z + 900.0 / (r + 150.0);
        vec2 qr = rot2(a) * q;
        vec3 sp = vec3(qr.x, y * 1.7, qr.y);
        n = nShape(sp, 420.0).g * 0.55 + nShape(sp, 1500.0).g * 0.45;
      }
      dust = 0.032 * pow(deb, 0.6) * k * sstep(0.22, 0.70, n + 0.40 * k);
      bowl = dust;
    }
  }

  // ---- the wall: condensate (upper) turning into dirt-laden dust (lower), hollow eye inside
  if (rho < 2.3 && y >= yTip - 12.0) {
    float tipFade = mix(sstep(yTip - 12.0, yTip + 70.0, y), 1.0, sstep(0.85, 1.0, touch));   // pendant funnels taper to a tip; a grounded wall is dense to the ground
    float topFade = 1.0 - sstep(H * 0.97, H * 1.25, y);
    float rp = rho, rpIn = rho;
    float stri = 1.0, lump = 0.5, sub = 0.0;
    vec2 qc = q;
    if (full) {
      phi = atan(-q.y, q.x); rot = vxRot();
      qc = rot2(-rot * 0.8 + 0.8 * y / (Rout + 30.0)) * q;
      vec4 nf = nShape(vec3(qc.x, y * 1.5, qc.y), 60.0 + 0.10 * Rout);   // fine ragged edge (10-20 m bites and bulges)
      float ph = phi - rot + vxTwist(y, Rout);
      vec4 nv = vxCirc(ph, y, 0.17, 0.00052, 0.13);                    // lumps and billows
      vec4 nv2 = vxCirc(ph * 2.0 - rot * 0.4, y, 0.30, 0.00045, 0.61);  // striations
      float rough = (nv.g - 0.43) * 0.9 + (nv.b - 0.43) * 0.5;
      lump = nv.g;
      // sub-vortices: dirt-filled tubes orbiting just inside the surface of the wide wedge
      float subW = sstep(60.0, 140.0, W) * (1.0 - rope) * (1.0 - sstep(0.25 * H, 0.75 * H, y));
      if (subW > 0.01) {
        for (int k = 0; k < 3; k++) {
          float fk = float(k);
          float a = rot * (2.3 + 0.35 * fk) + fk * 2.094 + vxTwist(y, Rout) * 0.5;
          vec2 c = 0.80 * vec2(cos(a), -sin(a));
          float d = length(q / max(Rout, 1.0) - c);
          sub = max(sub, 1.0 - sstep(0.07, 0.25, d));
        }
        sub *= subW;
      }
      rp = rho * (1.0 + rough * 0.55 + (nv2.b - 0.43) * 0.22 + (nf.g - 0.43) * 0.34 * sstep(0.35, 0.9, rho)) * (1.0 - 0.36 * sub);
      float eyeK = sstep(0.35, 0.95, uStormMisc.x);                         // the wall keeps its original (smoother) skin while it passes over the subject, t < 134
      rpIn = rho * (1.0 + rough * mix(0.12, 0.34, eyeK) + eyeK * ((nf.g - 0.43) * 0.16 + (nv2.g - 0.43) * 0.12));   // once the eye is open the inner skin is billowy, not a smooth tube
      vxRelief = clamp(0.5 + 1.3 * rough + 0.9 * (nv2.g - 0.43), 0.0, 1.0);   // large lobes only: the fine noise (nf) is round 14 m cells = polka dots
      stri = 0.55 + 0.90 * sstep(0.25, 0.75, nv2.g * 0.6 + nv2.a * 0.4);
      vxShade = (0.45 + 0.90 * sstep(0.22, 0.78, nv2.g * 0.6 + nv2.a * 0.4)) * (0.78 + 0.40 * sstep(0.2, 0.7, nv.g)) * mix(0.60, 1.0, sstep(0.45, 0.9, touch)) * mix(1.0, 0.72, rope)
        * (1.0 + 1.1 * sstep(0.08, 0.45, sub) * (1.0 - sstep(0.55, 0.95, sub)) - 0.35 * sstep(0.75, 1.0, sub));   // a funnel cloud aloft is a dark grey rope against the rain-lit backdrop; sub-vortex tubes = dark core with a sunlit rim
    }
    float band = (1.0 - sstep(0.84, 1.02, rp)) * sstep(ef * 0.90, ef * 1.06 + 0.01, rpIn);
    float wall = 1.10 * SIG_F * band * stri * tipFade * topFade * (1.0 + 0.6 * rope) * sstep(0.03, 0.14, touch);   // the funnel cloud condenses out of the base (no pop at touch 0.03)
    float dirt = (0.58 + 0.42 * exp(-y / (700.0 + 1.5 * W))) * (1.0 - 0.10 * rope) * sstep(ef, ef + 0.30, rho) * sstep(0.55, 0.95, touch);   // a funnel cloud aloft is clean condensate   // dirt-laden fraction of the wall (dark skirt); the inner skin stays clean
    float dw = wall * clamp(0.80 * dirt + 0.7 * sub, 0.0, 0.92);
    cond = wall - dw;
    float clump = 1.0;
    if (full) {
      clump = 0.45 + 1.1 * sstep(0.25, 0.75, nShape(vec3(qc.x, y * 1.4, qc.y), 380.0).a);
    }
    float dustIn = sstep(ef * 0.9, ef * 1.7 + 0.04, rho);                   // dirt thins out ahead of the clean inner skin
    dust += dw * 0.9 * clump * dustIn;
    // ragged dust / rain sheath around the wall
    float halo = exp(-max(r - Rout, 0.0) / (0.30 * Rout + 20.0)) * sstep(ef * 0.8, ef, rho) * (1.0 - sstep(1.2, 2.3, rho));
    dust += 0.0018 * halo * (0.5 + lump) * tipFade * topFade * sstep(0.2, 0.9, touch) * (0.6 + 1.2 * dirt);
  }
  // ---- veils hanging inside the chimney (camera march only)
  if (full && touch > 0.85 && r < 1.05 * ef * Rout + 6.0) {
    float vs;
    float veil = eyeVeils(p, q, r, y, ef * Rout, sstep(0.9, 1.0, touch) * sstep(0.35, 0.95, uStormMisc.x) * (1.0 - rope), vs);
    if (veil > 0.0) {
      vxVeil = veil / (veil + cond + dust + 1e-6);
      vxShade = mix(vxShade, vs, vxVeil);
      cond += veil;
    }
  }
  if (bowl > 0.0) vxShade = mix(vxShade, 1.7, bowl / max(dust, 1e-6));   // the dust bowl is sunlit tan; the wall above it is dark
  return vec2(cond, dust);
}

`;

export const VORTEX_LIGHT = /* glsl */ `
// ---------------------------------------------------------------------------------------------------
// light of the calm eye: sun cannot reach the inside (sun elevation < 13 deg, walls are 100s of metres thick), so the
// inner skin of the wall and the walls of the chimney glow with warm raking light low and cool sky light high.
// returns radiance to ADD to the sample's lighting (multiplied by the sample's own albedo / sigma by the caller)
// ---------------------------------------------------------------------------------------------------
// optical depth of the funnel wall along the sun direction from p (analytic: ray vs the wall annulus at the sample's height).
// lightTau's six coarse steps miss a 200 m wall, so without this the inner wall of the eye would look sunlit.
float vortexSunTau(vec3 p) {
  if (uFunnelB.x < 0.5) return 0.0;
  float H = uFunnelC.x;
  float y = p.y;
  if (y > H * 1.25) return 0.0;
  float Ro = funnelROut(y);
  float Ri = funnelRin(y) * sstep(0.85, 1.0, uFunnelB.x);
  float u = clamp(y / H, 0.0, 2.2);
  vec2 q = p.xz - (uFunnelA.xy + uFunnelC.yz * (1.0 + 1.3 * uFunnelB.w) * (u * u));
  vec2 sh = normalize(uSunDir.xz + vec2(1e-5, 0.0));
  float cosE = max(length(uSunDir.xz), 0.05);
  float b = dot(q, sh);
  float perp2 = dot(q, q) - b * b;
  if (perp2 >= Ro * Ro) return 0.0;
  float ho = sqrt(Ro * Ro - perp2);
  float s2 = -b + ho;
  if (s2 <= 0.0) return 0.0;
  float s1 = max(-b - ho, 0.0);
  float len = s2 - s1;
  if (perp2 < Ri * Ri) {
    float hi = sqrt(Ri * Ri - perp2);
    len -= max(min(-b + hi, s2) - max(-b - hi, s1), 0.0);
  }
  return len * 0.050 / cosE;
}

// internal lightning of the funnel: crawling discharges that strobe inside the wall and along the inner skin (not tied to the
// thunder schedule: deterministic in film time). Returns radiance to add (blue-white).
vec3 vortexFlicker(vec3 p, float Rw) {
  float H = uFunnelC.x;
  float flick = 0.0;
  for (int k = 0; k < 4; k++) {
    float fk = float(k);
    float P = 1.4 + 0.45 * fk * fk * 0.5 + 0.5 * fk;             // 1.4, 2.35, 3.8 ... s between discharges
    float tt = uTime / P + 0.37 * fk;
    float i = floor(tt);
    float tau = (tt - i) * P;
    if (tau > 0.5) continue;                                       // decayed (exp(-7 tau) < 0.03): cheap reject before the hashes
    float h0 = hash11(i * 7.31 + fk * 19.7);
    if (h0 > 0.78) continue;                                       // not every slot fires
    float ev = exp(-tau * 7.0) * (0.55 + 0.45 * step(0.0, sin(tau * 62.0 + h0 * 40.0)));   // strobing decay
    if (ev < 0.03) continue;
    float a = hash11(i * 3.17 + fk * 5.3) * 6.2831853;
    float rr = Rw * (0.45 + 0.5 * hash11(i * 1.93 + fk * 2.2));
    float yy = H * (0.05 + 0.8 * hash11(i * 5.71 + fk * 9.1));
    vec3 c = vec3(uFunnelA.x + rr * cos(a), yy, uFunnelA.y - rr * sin(a));
    vec3 dd = p - c; dd.y *= 0.55;                                 // taller than wide: a discharge climbs the wall
    float d = length(dd);
    float R0 = 40.0 + 0.24 * Rw;
    flick += ev * exp(-sq(d / R0) * 1.6) * (0.6 + 0.8 * hash11(i * 8.8 + fk));
  }
  if (flick > 0.02) flick *= 0.45 + 1.1 * sstep(0.25, 0.75, nShape(p + vec3(0.0, uTime * 90.0, 0.0), 420.0 + 0.5 * Rw).r);   // soft crawling patches, not a spotlight or sparkle
  return vec3(0.55, 0.68, 1.0) * flick * 2.6;
}

// aerial perspective of funnel samples: the tornado is dark and rain-wrapped; the film keeps it readable at kilometres (haze depth x k)
float vortexHazeK(vec2 sf, float sT) { return mix(1.0, 0.38, sat((sf.x + sf.y) / max(sT, 1e-6))); }

vec3 vortexGlow(vec3 p, out vec3 dim) {
  dim = vec3(1.0);
  vxFlk = 1.0;
  if (uFunnelB.x < 0.85) return vec3(0.0);
  float H = uFunnelC.x;
  float y = p.y;
  float R = holeRadius(y);
  float Rw = funnelROut(y);
  float u = clamp(y / H, 0.0, 2.2);
  vec2 q0 = p.xz - (uFunnelA.xy + uFunnelC.yz * (1.0 + 1.3 * uFunnelB.w) * (u * u));
  if (dot(q0, q0) > sq(max(R + 380.0, Rw * 1.2 + 120.0))) return vec3(0.0);
  vec2 q = p.xz - funnelAxis(min(y, H * 2.2));
  float r = length(q);
  float skin = exp(-max(r - R, 0.0) / (24.0 + 0.12 * R));
  // faint warm multiple-scattering light inside the dirty wall: the dust is dark brown, not black
  float inWall = (1.0 - sstep(Rw * 0.9, Rw * 1.25, r)) * (1.0 - sstep(H, H * 1.3, y));
  vec3 flo = vec3(0.060, 0.042, 0.028) * inWall * (0.4 + 0.6 * sstep(0.0, 0.5 * H, y));
  if (y < H * 1.3 && r < Rw * 1.05) {
    flo += vortexFlicker(p, Rw) * (1.0 - sstep(H * 0.9, H * 1.3, y)) * (1.0 - sstep(Rw * 0.80, Rw * 1.05, r)) * sstep(0.6, 1.0, uFunnelB.x);
  }
  if (skin < 0.01) return flo;
  float ek = sstep(0.35, 0.95, uStormMisc.x);                              // 0 while the wall passes over the subject (original look), 1 once the eye is open
  flo *= mix(1.0, 0.35, skin * ek);                                       // the chimney skin is clean cloud: no flat dirty-brown fill
  // The low sun cannot reach the inside, so the skin is lit by art direction: the stretch of wall that looks INTO the sun (far side from it) catches raking gold
  // through irregular windows (ledges in height, torn in azimuth), the backlit side stays indigo with a thin golden slit where the light leaks under the wall
  // foot; brightness grows with height (the sky opening); a little warm bounce from the wheat floor lights the foot of the whole ring.
  float ang = atan(-q.y, q.x) - vxRot() * 0.7 + 0.6 * y / (R + 60.0);
  vec2 sdir = normalize(uSunDir.xz + vec2(1e-5, 0.0));
  float face = r > 2.0 ? dot(-q / r, sdir) : 0.0;                         // +1: this bit of skin looks straight into the sun
  float fs = 0.5 + 0.5 * face;
  float h = sstep(0.0, 1.0, y / H);
  float low = sstep(4.0, 70.0, y);
  float g = 0.0;
  vec3 col = mix(vec3(1.0, 0.52, 0.20), vec3(1.0, 0.72, 0.44), h);
  if (ek < 0.999) {                                                       // original radial terraces (wall passing)
    vec4 o1 = vxCirc(ang, y, 0.05, 0.0016, 0.77);
    vec4 o2 = vxCirc(ang, y, 0.08, 0.0034, 0.21);
    float lay = (o1.g * 0.6 + o2.b * 0.4 - 0.43) * 3.2 + 0.5;
    g = ((0.09 + 0.62 * h) * low * (0.10 + 1.9 * sstep(0.22, 0.78, lay)) + 0.07 * exp(-y / 350.0) * low) * (1.0 - ek);
  }
  if (ek > 0.001) {
    vec4 n1 = vxCirc(ang * 2.0, y, 0.10, 0.0011, 0.77);
    vec4 n2 = vxCirc(ang * 3.0 + 1.7, y, 0.07, 0.0030, 0.21);
    float win = sstep(0.30, 0.60, n1.g * 0.55 + n2.b * 0.45);
    if (vxRelief >= 0.0) win = mix(win, sstep(0.38, 0.64, vxRelief), 0.65);     // lobes that bulge into the eye catch the light, hollows stay dark
    float gn = (0.30 + 0.70 * fs * fs) * (0.12 + 2.5 * win) * (0.10 + 0.95 * h + 0.45 * sstep(0.5, 1.6, y / H)) * low;   // + the sunlit rim around the sky opening
    gn += 0.14 * exp(-y / 300.0) * low * (0.6 + 0.4 * fs);                 // golden bounce from the wheat below
    // dust skirt (lowest ~150 m): the sunward-facing billows catch the raking gold, the rest stays dark brown
    gn += (0.30 + 0.70 * fs * fs) * (0.05 + 2.2 * win) * 0.95 * exp(-y / 85.0) * sstep(1.0, 22.0, y);
    float rim = sstep(0.45 * H, 1.0 * H, y) * (1.0 - sstep(1.8 * H, 3.2 * H, y));      // the sunlit rim of the sky opening: a crinkled ring of gold-white cloud tops, all the way round
    gn += rim * (0.45 + 0.55 * fs) * 0.95;
    vec3 coln = mix(vec3(1.0, 0.46, 0.14), vec3(1.0, 0.70, 0.40), h);
    coln = mix(coln, vec3(1.0, 0.80, 0.55), 0.6 * rim);
    if (vxVeil > 0.0) {                                                    // veils: pale gold-pink gauze lit from the sky opening, brighter higher up
      float hv = sstep(0.0, 1.0, y / (1.2 * H));
      gn = mix(gn, (0.35 + 0.65 * fs) * (0.50 + 0.60 * hv) * 1.25, vxVeil);
      coln = mix(coln, mix(vec3(1.0, 0.55, 0.26), vec3(1.0, 0.82, 0.66), hv), vxVeil);
    }
    vec2 qf = rot2(-vxRot() * 0.6) * q;                                    // fine wisps (perlin, not round cells) break the smooth gradients of the lit skin
    vec3 fd = textureLod(tDetail, vec3(qf.x, y * 1.2, qf.y) / 230.0, 0.0).rgb;
    gn *= mix(0.55, 1.6, sstep(0.28, 0.72, fd.r * 0.6 + fd.g * 0.4));
    g += gn * ek;
    col = mix(col, coln, ek);
  }
  // the backlit side is not a flat indigo: lobes and ledges that look up at the sky opening catch cool blue-white light
  vec3 cool = vec3(0.0);
  if (ek > 0.001) {
    vec4 c1 = vxCirc(ang * 2.0 + 0.9, y, 0.11, 0.0013, 0.35);
    vec4 c2 = vxCirc(ang * 3.0 - 0.4, y, 0.07, 0.0026, 0.61);
    float cw = sstep(0.28, 0.60, c1.b * 0.5 + c2.g * 0.5);
    if (vxRelief >= 0.0) cw = mix(cw, sstep(0.36, 0.66, vxRelief), 0.5);
    cool = vec3(0.42, 0.55, 1.0) * (1.0 - fs) * (0.35 + 0.65 * (1.0 - fs)) * cw * (0.10 + 0.90 * h) * 0.50 * ek * low;
  }
  float slit = exp(-y / 12.0) * sstep(0.1, 0.9, 0.5 - 0.5 * face) * 1.6 * ek;
  vxFlk = mix(1.0, mix(0.42, 0.85, ek), skin);
  vec3 dimOld = vec3(0.80, 0.58, 0.42) * (0.45 + 0.55 * sstep(20.0, 420.0, y));
  vec3 dimNew = mix(vec3(0.30, 0.31, 0.44) * (0.40 + 0.60 * sstep(20.0, 420.0, y)), vec3(0.9), 0.6 * vxVeil);
  dim = mix(vec3(1.0), mix(dimOld, dimNew, ek), skin);                    // dark low wall; sky blue is muted
  return (col * g + vec3(1.0, 0.55, 0.20) * slit + cool) * skin + flo;
}

`;
