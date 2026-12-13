// Procedural textures for the trees module (no external assets):
//   - leaf atlas   : canvas-2D drawn sprigs / clumps / single leaves for 6 species (albedo+alpha, sRGB)
//                    + a companion map (tangent normal xy, translucency) derived from a painted height field
//   - bark tile    : tileable fissured bark (rgb albedo ramp, a = height)
// Everything is a pure function of the seed.
import * as THREE from 'three';

export const CELL_PX = 256;
export const ATLAS_COLS = 4;
export const ATLAS_ROWS = 6;
export const SPECIES_KEYS = ['oak', 'ash', 'beech', 'poplar', 'apple', 'shrub'];
export const CELL_SPRIG_A = 0, CELL_SPRIG_B = 1, CELL_CLUMP = 2, CELL_SINGLE = 3;

export function cellIndex(species, k) { return SPECIES_KEYS.indexOf(species) * 4 + k; }
/** uv rectangle of an atlas cell as [u0, v0, u1, v1] (v up). A small inset avoids bleeding. */
export function cellUV(idx, inset = 0.5) {
  const col = idx % ATLAS_COLS, row = Math.floor(idx / ATLAS_COLS);
  const du = inset / (ATLAS_COLS * CELL_PX), dv = inset / (ATLAS_ROWS * CELL_PX);
  return [col / ATLAS_COLS + du, 1 - (row + 1) / ATLAS_ROWS + dv, (col + 1) / ATLAS_COLS - du, 1 - row / ATLAS_ROWS - dv];
}

const PI = Math.PI, TAU = Math.PI * 2;
const clamp01 = (x) => (x < 0 ? 0 : x > 1 ? 1 : x);
const sstep = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };

// ----------------------------------------------------------------------------------------------------
// leaf outlines: half-width factor (0..1) for s in [0,1] from base to tip
// ----------------------------------------------------------------------------------------------------
const PROFILE = {
  oak(s) {            // obovate, rounded lobes
    const env = Math.pow(Math.sin(PI * Math.pow(s, 0.78)), 0.85);
    const lob = Math.pow(0.5 + 0.5 * Math.cos(TAU * (s * 5.3 + 0.22)), 0.7);
    const aur = 1 + 0.35 * Math.exp(-Math.pow((s - 0.06) / 0.05, 2));
    return env * (0.40 + 0.60 * lob) * aur;
  },
  beech(s) {          // elliptic, acute tip, faintly wavy margin
    const env = Math.pow(Math.sin(PI * Math.pow(s, 0.88)), 0.72) * (1 - 0.35 * Math.pow(s, 5));
    return env * (1 + 0.05 * Math.sin(s * 46));
  },
  poplar(s) {         // deltoid
    const base = Math.pow(sstep(0.0, 0.16, s), 0.6);
    const tip = Math.pow(Math.max(0, 1 - s), 0.85);
    return Math.min(1, base * tip * 1.35) * (1 + 0.04 * Math.sin(s * 60));
  },
  apple(s) {          // ovate, serrate
    const env = Math.pow(Math.sin(PI * Math.pow(s, 0.9)), 0.7);
    const f = s * 24, saw = (f - Math.floor(f)) - 0.5;
    return env * (1 + 0.07 * saw);
  },
  hawthorn(s) {       // small, 3 lobes per side
    const env = Math.pow(Math.sin(PI * Math.pow(s, 0.85)), 0.7);
    const lob = 0.62 + 0.38 * Math.cos(TAU * (s * 3.1 + 0.1));
    return env * lob;
  },
  leaflet(s) {        // ash leaflet: lanceolate
    return Math.pow(Math.sin(PI * Math.pow(s, 0.72)), 0.95) * (1 - 0.25 * s);
  },
};

// species leaf palettes in HSL (h deg, s %, l %): [base, tip] jitter ranges
const SPECIES_LEAF = {
  oak:    { prof: 'oak',      len: [58, 76], asp: 0.52, hue: [78, 96],  sat: [36, 48], lit: [19, 28], nLeaf: [9, 12], vein: 0.18 },
  ash:    { prof: 'leaflet',  len: [44, 56], asp: 0.34, hue: [72, 90],  sat: [40, 52], lit: [27, 37], nLeaf: [3, 4],  vein: 0.10 },
  beech:  { prof: 'beech',    len: [58, 72], asp: 0.52, hue: [88, 108], sat: [34, 46], lit: [17, 25], nLeaf: [9, 12], vein: 0.22 },
  poplar: { prof: 'poplar',   len: [40, 52], asp: 0.86, hue: [68, 84],  sat: [44, 56], lit: [30, 40], nLeaf: [11, 15], vein: 0.12 },
  apple:  { prof: 'apple',    len: [54, 68], asp: 0.58, hue: [82, 100], sat: [36, 46], lit: [24, 32], nLeaf: [9, 12], vein: 0.16 },
  shrub:  { prof: 'hawthorn', len: [40, 54], asp: 0.78, hue: [88, 108], sat: [34, 44], lit: [21, 29], nLeaf: [12, 16], vein: 0.14 },
};

function rr(rng, a, b) { return a + (b - a) * rng(); }

// ----------------------------------------------------------------------------------------------------
// drawing one leaf (colour canvas c, height canvas h); origin = leaf base, leaf points to -y before rotation
// ----------------------------------------------------------------------------------------------------
function drawLeaf(c, h, prof, x, y, ang, L, W, sp, rng, shade) {
  const N = 72;
  const hue = rr(rng, sp.hue[0], sp.hue[1]), sat = rr(rng, sp.sat[0], sp.sat[1]), lit = rr(rng, sp.lit[0], sp.lit[1]) * shade;
  const colB = `hsl(${(hue + 4).toFixed(0)},${(sat * 0.9).toFixed(0)}%,${(lit * 1.18).toFixed(1)}%)`;
  const colT = `hsl(${(hue - 3).toFixed(0)},${(sat * 1.05).toFixed(0)}%,${(lit * 0.88).toFixed(1)}%)`;
  const tilt = (rng() - 0.5) * 2;           // height-field tilt of this leaf
  const tilt2 = (rng() - 0.5) * 2;
  for (let pass = 0; pass < 2; pass++) {
    const g = pass === 0 ? c : h;
    g.save();
    g.translate(x, y); g.rotate(ang);
    g.beginPath();
    for (let k = 0; k <= N; k++) { const s = k / N; g.lineTo(-PROFILE[prof](s) * W * 0.5, -s * L); }
    for (let k = N; k >= 0; k--) { const s = k / N; g.lineTo(PROFILE[prof](s) * W * 0.5, -s * L); }
    g.closePath();
    if (pass === 0) {
      const gr = g.createLinearGradient(0, 0, 0, -L);
      gr.addColorStop(0, colB); gr.addColorStop(1, colT);
      g.fillStyle = gr; g.fill();
      // darker rim (stroked with the outline path still current)
      g.lineWidth = 1.2; g.strokeStyle = `hsla(${hue.toFixed(0)},${sat.toFixed(0)}%,${(lit * 0.62).toFixed(1)}%,0.55)`; g.stroke();
      // midrib + veins, clipped to the blade
      g.save(); g.clip();
      g.strokeStyle = `hsla(${(hue + 12).toFixed(0)},${(sat * 0.7).toFixed(0)}%,${Math.min(60, lit * 1.9).toFixed(1)}%,0.75)`;
      g.lineWidth = Math.max(1.0, L * 0.022);
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -L * 0.96); g.stroke();
      g.lineWidth = Math.max(0.6, L * 0.010); g.globalAlpha = 0.5;
      const nv = 5 + ((L / 12) | 0);
      for (let k = 1; k < nv; k++) {
        const s = k / nv, hw = PROFILE[prof](s) * W * 0.5 * 1.3;
        g.beginPath(); g.moveTo(0, -s * L); g.lineTo(-hw, -(s + 0.16) * L); g.moveTo(0, -s * L); g.lineTo(hw, -(s + 0.16) * L); g.stroke();
      }
      g.globalAlpha = 1;
      g.restore();
    } else {
      // height field: tilted plane + V-fold along the midrib
      const a = rng() * TAU;
      const gr = g.createLinearGradient(-Math.cos(a) * W * 0.5, -L * 0.5 - Math.sin(a) * L * 0.5, Math.cos(a) * W * 0.5, -L * 0.5 + Math.sin(a) * L * 0.5);
      const g0 = 0.5 - 0.20 * tilt, g1 = 0.5 + 0.20 * tilt;
      gr.addColorStop(0, `rgb(${(g0 * 255) | 0},${(g0 * 255) | 0},${(g0 * 255) | 0})`);
      gr.addColorStop(1, `rgb(${(g1 * 255) | 0},${(g1 * 255) | 0},${(g1 * 255) | 0})`);
      g.fillStyle = gr; g.fill();
      // fold: left half lower on one side, right half higher (leaf curls along its length)
      g.save(); g.clip();
      const fold = 0.10 * tilt2;
      g.fillStyle = `rgba(${fold > 0 ? 255 : 0},${fold > 0 ? 255 : 0},${fold > 0 ? 255 : 0},${Math.abs(fold)})`;
      g.fillRect(-W, -L * 1.2, W, L * 1.4);
      g.fillStyle = `rgba(${fold > 0 ? 0 : 255},${fold > 0 ? 0 : 255},${fold > 0 ? 0 : 255},${Math.abs(fold)})`;
      g.fillRect(0, -L * 1.2, W, L * 1.4);
      g.restore();
      g.strokeStyle = 'rgba(0,0,0,0.55)'; g.lineWidth = Math.max(1.5, L * 0.035);
      g.beginPath(); g.moveTo(0, 0); g.lineTo(0, -L * 0.95); g.stroke();
    }
    g.restore();
  }
}

function drawAshLeaf(c, h, x, y, ang, L, sp, rng, shade) {
  // compound leaf: rachis + opposite leaflets + terminal leaflet
  const sn = Math.sin(ang), cs = Math.cos(ang);
  for (const g of [c, h]) {
    g.save(); g.strokeStyle = g === c ? 'rgba(95,105,50,0.95)' : 'rgb(70,70,70)'; g.lineWidth = 2.2; g.lineCap = 'round';
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + L * sn, y - L * cs); g.stroke(); g.restore();
  }
  for (let i = 0; i < 4; i++) {
    const s = 0.22 + 0.17 * i, ll = L * (0.36 - 0.025 * Math.abs(i - 1.2)), ww = ll * 0.38;
    const bx = x + s * L * sn, by = y - s * L * cs;
    for (const side of [-1, 1]) drawLeaf(c, h, 'leaflet', bx, by, ang + side * rr(rng, 0.85, 1.05), ll, ww, sp, rng, shade);
  }
  drawLeaf(c, h, 'leaflet', x + L * sn, y - L * cs, ang + rr(rng, -0.1, 0.1), L * 0.34, L * 0.13, sp, rng, shade);
}

function drawTwig(c, h, pts, w) {
  for (const g of [c, h]) {
    g.save();
    g.strokeStyle = g === c ? 'rgb(74,56,38)' : 'rgb(150,150,150)';
    g.lineWidth = w; g.lineCap = 'round';
    g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]);
    g.stroke(); g.restore();
  }
}

function drawSprig(c, h, key, rng, variant) {
  const sp = SPECIES_LEAF[key];
  const cx = CELL_PX / 2, top = 20, bot = CELL_PX - 10;
  const bend = (variant ? -1 : 1) * rr(rng, 10, 26);
  const pts = [];
  for (let i = 0; i <= 12; i++) { const s = i / 12; pts.push([cx + bend * Math.sin(s * 2.2) * s, bot - s * (bot - top)]); }
  drawTwig(c, h, pts, key === 'poplar' ? 2.2 : 3.2);
  const n = Math.round(rr(rng, sp.nLeaf[0], sp.nLeaf[1]));
  const items = [];
  for (let i = 0; i < n; i++) {
    const s = 0.12 + 0.82 * (i + rng() * 0.5) / n;
    const idx = Math.min(12, Math.floor(s * 12)), frac = s * 12 - idx;
    const p0 = pts[idx], p1 = pts[Math.min(12, idx + 1)];
    const x = p0[0] + (p1[0] - p0[0]) * frac, y = p0[1] + (p1[1] - p0[1]) * frac;
    const tdx = p1[0] - p0[0], tdy = p1[1] - p0[1];
    const tang = Math.atan2(tdx, -tdy);                 // angle of the twig from +up
    const side = (i % 2 ? 1 : -1);
    const spread = rr(rng, 0.55, 1.15);
    const L = rr(rng, sp.len[0], sp.len[1]) * (0.85 + 0.25 * Math.sin(PI * clamp01(s * 1.1)));
    items.push({ x, y, ang: tang + side * spread, L, shade: 0.9 + 0.2 * rng(), z: rng() });
  }
  // terminal leaf
  const pe = pts[12];
  items.push({ x: pe[0], y: pe[1], ang: Math.atan2(pe[0] - pts[11][0], -(pe[1] - pts[11][1])) + rr(rng, -0.2, 0.2), L: rr(rng, sp.len[0], sp.len[1]) * 0.9, shade: 1.0, z: 1 });
  items.sort((a, b) => a.z - b.z);
  for (const it of items) {
    if (key === 'ash') drawAshLeaf(c, h, it.x, it.y, it.ang, it.L * 1.35, sp, rng, it.shade);
    else drawLeaf(c, h, sp.prof, it.x, it.y, it.ang, it.L, it.L * sp.asp, sp, rng, it.shade);
  }
}

function drawClump(c, h, key, rng) {
  const sp = SPECIES_LEAF[key];
  const cx = CELL_PX / 2, cy = CELL_PX / 2, R = CELL_PX * 0.40;
  const n = key === 'ash' ? 30 : 70;
  const items = [];
  for (let i = 0; i < n; i++) {
    const a = rng() * TAU, r = Math.sqrt(rng()) * R * (0.95 - 0.1 * rng());
    const mx = cx + Math.cos(a) * r, my = cy + Math.sin(a) * r * 0.88;
    const ang = Math.atan2(Math.cos(a), -Math.sin(a)) + (rng() - 0.5) * 2.2;
    const L = rr(rng, sp.len[0], sp.len[1]) * rr(rng, 0.8, 1.05) * (key === 'ash' ? 1.1 : 1);
    items.push({ x: mx - 0.5 * L * Math.sin(ang), y: my + 0.5 * L * Math.cos(ang), ang, r: r / R, L });
  }
  items.sort((a, b) => a.r - b.r);
  for (const it of items) {
    const shade = 0.5 + 0.65 * Math.pow(it.r, 0.8);   // interior darker, rim lighter
    if (key === 'ash') drawAshLeaf(c, h, it.x, it.y, it.ang, it.L, sp, rng, shade);
    else drawLeaf(c, h, sp.prof, it.x, it.y, it.ang, it.L, it.L * sp.asp, sp, rng, shade);
  }
}

function drawSingle(c, h, key, rng) {
  const sp = SPECIES_LEAF[key];
  if (key === 'ash') { drawAshLeaf(c, h, CELL_PX / 2, CELL_PX - 14, 0, 210, sp, rng, 1.05); return; }
  const L = CELL_PX - 36;
  drawLeaf(c, h, sp.prof, CELL_PX / 2, CELL_PX - 14, 0, L, L * sp.asp, sp, rng, 1.05);
}

// ----------------------------------------------------------------------------------------------------
// atlas assembly
// ----------------------------------------------------------------------------------------------------
export function buildLeafAtlas(rng) {
  const W = ATLAS_COLS * CELL_PX, H = ATLAS_ROWS * CELL_PX;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const hv = document.createElement('canvas'); hv.width = W; hv.height = H;
  const c = cv.getContext('2d', { willReadFrequently: true }), h = hv.getContext('2d', { willReadFrequently: true });
  h.fillStyle = 'rgb(128,128,128)'; h.fillRect(0, 0, W, H);
  SPECIES_KEYS.forEach((key, si) => {
    for (let k = 0; k < 4; k++) {
      const idx = si * 4 + k, col = idx % ATLAS_COLS, row = (idx / ATLAS_COLS) | 0;
      c.save(); h.save();
      c.translate(col * CELL_PX, row * CELL_PX); h.translate(col * CELL_PX, row * CELL_PX);
      c.beginPath(); c.rect(2, 2, CELL_PX - 4, CELL_PX - 4); c.clip();
      h.beginPath(); h.rect(2, 2, CELL_PX - 4, CELL_PX - 4); h.clip();
      if (k === CELL_SPRIG_A) drawSprig(c, h, key, rng, 0);
      else if (k === CELL_SPRIG_B) drawSprig(c, h, key, rng, 1);
      else if (k === CELL_CLUMP) drawClump(c, h, key, rng);
      else drawSingle(c, h, key, rng);
      c.restore(); h.restore();
    }
  });
  const cd = c.getImageData(0, 0, W, H).data, hd = h.getImageData(0, 0, W, H).data;
  const alb = new Uint8Array(W * H * 4), nrm = new Uint8Array(W * H * 4);
  // 1) fill transparent pixels with a dilated colour (prevents dark fringes with mipmaps / bilinear)
  const filled = new Uint8Array(W * H);           // 1 = has colour
  for (let i = 0; i < W * H; i++) if (cd[i * 4 + 3] >= 128) filled[i] = 1;
  const cr = new Uint8Array(W * H * 3);
  for (let i = 0; i < W * H; i++) { cr[i * 3] = cd[i * 4]; cr[i * 3 + 1] = cd[i * 4 + 1]; cr[i * 3 + 2] = cd[i * 4 + 2]; }
  for (let pass = 0; pass < 5; pass++) {
    const nf = filled.slice();
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (filled[i]) continue;
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const j = i + dy * W + dx;
        if (filled[j]) { r += cr[j * 3]; g += cr[j * 3 + 1]; b += cr[j * 3 + 2]; n++; }
      }
      if (n) { cr[i * 3] = r / n; cr[i * 3 + 1] = g / n; cr[i * 3 + 2] = b / n; nf[i] = 1; }
    }
    filled.set(nf);
  }
  for (let i = 0; i < W * H; i++) {
    const o = i * 4, a = cd[o + 3];
    if (filled[i]) { alb[o] = cr[i * 3]; alb[o + 1] = cr[i * 3 + 1]; alb[o + 2] = cr[i * 3 + 2]; }
    else { alb[o] = 60; alb[o + 1] = 80; alb[o + 2] = 36; }
    alb[o + 3] = a;
  }
  // 2) normals from the height canvas (Sobel) + translucency (thin blade vs. veins/twig)
  const hv8 = (x, y) => hd[((Math.min(H - 1, Math.max(0, y))) * W + Math.min(W - 1, Math.max(0, x))) * 4] / 255;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, o = i * 4;
    const a = cd[o + 3];
    let nx = 0, ny = 0;
    if (a > 8) {
      nx = (hv8(x - 1, y) - hv8(x + 1, y)) * 2.2 + ((hv8(x - 1, y - 1) + hv8(x - 1, y + 1)) - (hv8(x + 1, y - 1) + hv8(x + 1, y + 1))) * 0.8;
      ny = (hv8(x, y + 1) - hv8(x, y - 1)) * 2.2 + ((hv8(x - 1, y + 1) + hv8(x + 1, y + 1)) - (hv8(x - 1, y - 1) + hv8(x + 1, y - 1))) * 0.8;
    }
    const l = Math.hypot(nx, ny, 1); nx /= l; ny /= l;
    nrm[o] = Math.round((nx * 0.5 + 0.5) * 255); nrm[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    // translucency: bright where the blade is thin (low height-derivative magnitude and not a vein)
    const vein = clamp01(Math.abs(hv8(x, y) - 0.5) * 0.0 + (Math.hypot(nx, ny) * 2.0));
    nrm[o + 2] = Math.round(255 * (0.55 + 0.45 * (1 - vein)));
    nrm[o + 3] = 255;
  }
  // flip rows so that data row 0 = bottom of the atlas (v = 0)
  const flip = (src) => { const out = new Uint8Array(src.length); for (let y = 0; y < H; y++) out.set(src.subarray(y * W * 4, (y + 1) * W * 4), (H - 1 - y) * W * 4); return out; };
  const mk = (data, srgb) => {
    const t = new THREE.DataTexture(flip(data), W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
    t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping; t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
    return t;
  };
  return { albedo: mk(alb, true), normal: mk(nrm, false), canvas: cv };
}

// ----------------------------------------------------------------------------------------------------
// bark: tileable fissured bark. rgb = neutral brown-grey ramp (sRGB), a = height
// ----------------------------------------------------------------------------------------------------
function makePeriodicNoise(px, py, seed) {
  const g = new Float32Array(px * py);
  const r = (function (s) { let a = s >>> 0; return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; })(seed);
  for (let i = 0; i < g.length; i++) g[i] = r();
  return (x, y) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const x0 = ((xi % px) + px) % px, x1 = (x0 + 1) % px, y0 = ((yi % py) + py) % py, y1 = (y0 + 1) % py;
    const a = g[y0 * px + x0], b = g[y0 * px + x1], c = g[y1 * px + x0], d = g[y1 * px + x1];
    return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
  };
}

export function buildBarkTexture(seed = 777) {
  const W = 256, H = 512;
  const n1 = makePeriodicNoise(7, 3, seed), n1b = makePeriodicNoise(14, 6, seed + 1), n1c = makePeriodicNoise(28, 12, seed + 2);
  const n2 = makePeriodicNoise(16, 40, seed + 3), n3 = makePeriodicNoise(64, 64, seed + 4), n4 = makePeriodicNoise(5, 2, seed + 5);
  const data = new Uint8Array(W * H * 4);
  const hh = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const u = x / W, v = y / H;
    // domain warp to make wandering fissures
    const wu = u * 7 + (n4(u * 5, v * 2) - 0.5) * 1.6, wv = v * 3 + (n4(u * 5 + 3, v * 2 + 1) - 0.5) * 1.2;
    const f = n1(wu, wv) * 0.55 + n1b(wu * 2, wv * 2) * 0.30 + n1c(wu * 4, wv * 4) * 0.15;
    const ridge = 1 - Math.abs(f - 0.5) * 2;                    // 1 at the valley line of the noise iso-surface
    const crack = sstep(0.80, 0.96, ridge);                     // thin fissure lines
    const plate = n2(u * 16, v * 40);                           // horizontal breaks in the plates
    const brk = sstep(0.84, 0.96, 1 - Math.abs(plate - 0.5) * 2) * 0.35;
    const fine = n3(u * 64, v * 64);
    let h = 1 - crack * 0.95 - brk;
    h = h * (0.82 + 0.18 * fine);
    hh[y * W + x] = Math.max(0, Math.min(1, h));
  }
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x, o = i * 4, h = hh[i];
    const fine = n3(x / W * 64 + 11, y / H * 64 + 7);
    const t = Math.pow(h, 1.4) * 0.75 + fine * 0.25;
    // ramp (sRGB 0..255): dark brown-grey -> lighter grey-brown
    data[o] = 30 + t * 82; data[o + 1] = 25 + t * 70; data[o + 2] = 21 + t * 60;
    data[o + 3] = Math.round(h * 255);
  }
  const t = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.colorSpace = THREE.NoColorSpace;         // we decode manually (rgb is a perceptual ramp, a = height)
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.minFilter = THREE.LinearMipmapLinearFilter; t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true;
  return t;
}
