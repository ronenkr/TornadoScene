// =====================================================================================================================
// THE EYE - THE SCORE                                   src/audio/music.js                       export class MusicLayer
// Standard Layer interface (init / start / stop / schedule / control).  Everything is sequenced here and synthesized by the
// instrument library (./music_inst.js).  Pure function of film time: a sorted cue list built once at init.
//
// KEY D.  MOTIF (5 notes, scale degrees 1 2 3 5 4):  D E F# A G.  It is a QUESTION (ends on the unresolved 4th) and returns transformed:
//   pastoral   D E F# A G      plucked piano / harp, bare, huge reverb          (0-46)
//   ominous    D E F  A G      F natural = minor; cellos; then a pizzicato OSTINATO cycling the 5 notes (D Eb F A G)  (46-126)
//   transcend. D E F# A B      bells / glass / high piano; the last note LIFTS to the 6th instead of hanging on the 4th (139-170)
//   resolved   D E F# A G | F# E D   the theme at the emotional peak: the G is now a chord tone (IV) and the line walks home (178-190)
//   consoling  G A F# E D      the RETROGRADE = the answer, cello + piano (190-215); last statement = the whole theme, softly (224-236)
// HARMONY: pastoral D pedal (D+A drone, add9 / sus colours)  ->  Dm / Bb / Gm / A (i VI iv V) + minor-second cluster (D+Eb)
//   ->  dominant build into silence, tonic BRAAAM (D, tritone Ab)  ->  eye: D add9 -> Dmaj9 (C# E)  ->  A7b9 tension  ->  D major release.
// FILM-TIME ANCHORS (s): 4-11.5 title | 46 act II | 62 funnel aloft | 76 pendant | 97 touchdown | 98-123.7 build | 123.8 SILENCE
//   | 126 BRAAAM | 134 THE EYE | 139-151 hand rises | 151 luminous | 160 unease | 170 tension | 178 release / theme | 190 consoling
//   | 205 rope-out wonder | 224 last statement | 240 end (picture fades from 235).
// CUES:  S struck (skipped when late) | H held voice (re-issued with a short fade-in after a seek) | Q range/sequence (re-issued, the
//   instruments skip the hits that are already past) | X global state (replayed).  Mix: one macro gain curve (MACRO_DB, dB) applied to every instrument family (dry + reverb send).
// =====================================================================================================================
import { Instruments } from './music_inst.js';

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const PCS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const nn = (s) => { const m = /^([A-G])([#b]?)(-?\d)$/.exec(s); if (!m) throw new Error('music.js: bad note ' + s); return 12 * (+m[3] + 1) + PCS[m[1]] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0); };
const N = (s) => s.trim().split(/\s+/).map(nn);
const db2g = (db) => Math.pow(10, db / 20);

/** piecewise-linear [[t,x],...] clamped at both ends */
function lvlAt(pts, t) {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; return a[1] + (b[1] - a[1]) * (t - a[0]) / Math.max(1e-9, b[0] - a[0]); }
  return pts[pts.length - 1][1];
}
/** schedule a voice's level breakpoints (absolute levels) that lie after tNow */
function fadePts(h, pts, tNow) { let prev = tNow; for (const [t, x] of pts) if (t > prev + 0.02) { h.fade(prev, t, x); prev = t; } }
/** lazily fired custom sequence (hits are created by inst.pump as the schedule window reaches them) */
const seq = (I, hits, fire, fam) => { if (hits.length) I._seq(hits, fire, fam || 'perc'); };
/** accelerating beat grid (quarter notes): exponential bpm(t) from bpmA to bpmB */
function beatGrid(tA, tB, bpmA, bpmB) { const b = []; let t = tA; while (t < tB - 1e-6) { b.push(t); t += 60 / (bpmA * Math.pow(bpmB / bpmA, (t - tA) / (tB - tA))); } return b; }

// ---------------------------------------------------------------------------------------------------------------------
// MIX: macro gain in dB over film time (calibrated against the offline analysis; the sfx layers carry the storm)
// ---------------------------------------------------------------------------------------------------------------------
const MACRO_DB = [[0, -3.5], [8, -3], [14, -2], [18, -2.5], [24, -4.5], [40, -3.8], [48, -3.5], [54, -5], [60, -8], [64, -2], [70, -0.5], [76, -2], [80, -0.5], [90, 0], [95, -1.5], [100, 1], [106, 0],
  [112, -1.5], [118, -3.5], [123.7, -4.5], [127, 1.5], [133, 1.5], [134, -6], [139, -9.5], [143, -14.5], [152, -13], [158, -11], [164, -8.5], [170, -6.5], [177, -1], [178, 2.5], [188, 2.5],
  [192, 1], [200, -1.5], [206, -3], [214, -4.5], [220, -6.5], [226, -3], [236, -4]];

// ---------------------------------------------------------------------------------------------------------------------
// THE SCORE
// ---------------------------------------------------------------------------------------------------------------------
function buildScore() {
  const C = [];
  const S = (t, fn) => C.push({ k: 'S', t, fn });
  const H = (t, dur, inst, notes, o = {}, lvl = null, post = null) => C.push({ k: 'H', t, dur, inst, notes: typeof notes === 'function' ? notes : [].concat(notes), o, lvl, post });
  const Q = (t, t1, fn) => C.push({ k: 'Q', t, t1, fn });
  const X = (t, fn) => C.push({ k: 'X', t, fn });
  /** struck line: notes at cumulative gaps; options may be arrays (cycled per note) */
  const line = (t0, midis, gaps, fn, o = {}) => {
    let t = t0;
    midis.forEach((m, i) => {
      const oi = {}; for (const k of Object.keys(o)) oi[k] = Array.isArray(o[k]) ? o[k][i % o[k].length] : o[k];
      const tt = t; S(tt, (I) => I[fn](tt, m, oi));
      t += Array.isArray(gaps) ? gaps[i % gaps.length] : gaps;
    });
  };
  /** legato line of held notes: [[t, 'D4', dur], ...] */
  const hline = (inst, notes, o, lvl) => { for (const [t, n, d, extra] of notes) H(t, d, inst, [nn(n)], { ...o, ...(extra || {}) }, lvl); };
  /** chord track: chords = [[t, notes], ...]; each voice starts `lead` before its chord and overlaps the next by `over` */
  const track = (inst, chords, tEnd, o, lvl, lead = 1.2, over = 1.6) => chords.forEach(([t, notes], i) => {
    const tn = i + 1 < chords.length ? chords[i + 1][0] : tEnd;
    H(t - lead, tn - t + lead + over, inst, notes, o, typeof lvl === 'function' ? lvl(i, t, tn) : lvl);
  });

  /** ONE held voice for a whole run of chords: the notes glide (retune) at each change -> no overlapping voices (node budget) */
  const morph = (inst, chords, t0, tEnd, o, lvl, glide = 1.6, post = null) => {
    const at = (t) => { let k = 0; while (k + 1 < chords.length && chords[k + 1][0] <= t + 0.01) k++; return chords[k][1]; };
    H(t0, tEnd - t0, inst, at, o, lvl, (h, I, tn) => { for (const [t, notes] of chords) if (t > tn + 0.05) h.retune(t, notes, glide); if (post) post(h, I, tn); });
  };
  /** ONE bowed voice re-articulated at every change: level dips, the pitches jump under the dip (a new bow), level returns.  lvl = constant or [[t,x],...] */
  const rebow = (inst, chords, t0, tEnd, o, lvl, dip = 0.3) => {
    const at = (t) => { let k = 0; while (k + 1 < chords.length && chords[k + 1][0] <= t + 0.01) k++; return chords[k][1]; };
    const base = typeof lvl === 'number' ? [[0, lvl]] : lvl, pts = base.slice();
    for (const [t] of chords) if (t > t0 + 0.2) pts.push([t - 0.07, lvlAt(base, t - 0.07)], [t - 0.005, lvlAt(base, t) * dip], [t + 0.14, lvlAt(base, t + 0.14)]);
    pts.sort((a, b) => a[0] - b[0]);
    H(t0, tEnd - t0, inst, at, o, pts, (h, I, tn) => { for (const [t, notes] of chords) if (t > tn + 0.1) h.retune(t, notes, 0); });
  };

  const MOTIF = N('D4 E4 F#4 A4 G4');

  // ================================================================ 0-16  BARE GOLDEN OPENING
  H(0, 123.7, 'drone', (t) => (t < 47 ? N('D2 A2') : N('D2 Eb2')), { attack: 11, release: 4, level: 0.5, warmth: 0.35 },
    [[0, 0.45], [40, 0.5], [47, 0.5], [62, 0.42], [97, 0.5], [123.7, 0.7]], (h, I, t) => { if (t < 47) h.retune(46.5, N('D2 Eb2'), 9); });
  H(1.5, 14.5, 'pad', N('D3 A3 E4 A4'), { attack: 7, release: 5, level: 0.6, bright: 0.35 });                         // Dsus2, open fifths
  line(4.3, MOTIF, [1.75, 1.75, 2.15, 2.6], 'pluck', { kind: 'piano', vel: [0.46, 0.42, 0.48, 0.54, 0.4], send: 1.9 });  // the motif, bare, under the title

  // ================================================================ 16-46  THE MOTIF DEVELOPS, STRINGS ENTER, A HOPEFUL RISING LINE
  const P1 = [[14, N('D3 A3 E4 F#4')], [23.5, N('D3 G3 B3 E4')], [31.5, N('D3 B3 F#4 A4')], [39.5, N('D3 A3 C#4 E4')]];      // Dadd9 | G6/D | Bm7/D | A/D = Dmaj9 (no 3rd)
  morph('pad', P1, 14, 46.5, { attack: 4, release: 4.5, bright: 0.4 }, [[14, 0.5], [30, 0.62], [44, 0.75]], 2.2);
  rebow('strings', [[22.8, N('G3 B3 E4')], [31.5, N('B3 F#4 A4')], [39.5, N('A3 C#4 E4')]], 22.8, 46.5, { kind: 'legato', attack: 5, release: 3, bright: 0.42, vibrato: 0.8 }, [[22.8, 0.4], [40, 0.65]], 0.35);
  hline('cello', [[16.5, 'D4', 8.2], [24, 'E4', 7.7], [31, 'F#4', 7.7], [38, 'A4', 6.2], [43.5, 'C#5', 4.5]], { attack: 0.7, release: 1.6, level: 0.5, vibrato: 0.9, send: 1.2 });
  line(19.0, N('D5 E5 F#5 A5 G5'), [1.4, 1.4, 1.7, 2.2], 'pluck', { kind: 'harp', vel: [0.36, 0.34, 0.38, 0.42, 0.32], send: 1.8 });
  line(27.0, N('F#4 G4 A4 C#5 B4'), [1.5, 1.5, 1.9, 2.4], 'pluck', { kind: 'piano', vel: [0.5, 0.46, 0.5, 0.56, 0.42], send: 1.6 });
  line(34.2, N('A4 B4 C#5 E5 D5'), [1.3, 1.3, 1.6, 2.0], 'pluck', { kind: 'harp', vel: [0.42, 0.4, 0.44, 0.5, 0.38], send: 1.7 });
  line(41.0, N('D5 E5 F#5 E5 F#5 A5 F#5 A5 C#6'), [0.85, 0.85, 1.3, 0.85, 0.85, 1.3, 0.85, 0.85, 1.6], 'pluck', { kind: 'harp', vel: [0.34, 0.36, 0.42, 0.38, 0.4, 0.46, 0.42, 0.46, 0.5], send: 1.8 });

  // ================================================================ 46-62  ACT II "THE WALL": low tremolo, minor motif in the cellos, a heartbeat
  H(45, 19, 'strings', N('D2 A2 F3 A3'), { kind: 'trem', attack: 4.5, release: 3.5, bright: 0.35 }, [[45, 0.5], [62, 1.0]]);
  H(46.5, 16.5, 'pad', N('D3 F3 A3 C4'), { attack: 5, release: 4, bright: 0.25 }, [[46.5, 0.4], [62, 0.7]]);
  hline('cello', [[48, 'D3', 3.7], [51.2, 'E3', 3.5], [54.2, 'F3', 3.5], [57.2, 'A3', 4.6], [61, 'G3', 8.5]], { attack: 0.5, release: 1.8, level: 0.75, vibrato: 0.8, send: 1.1 });
  Q(46.5, 97, (I, t0, t1) => I.pulse(t0, t1, { bpm0: 50, bpm1: 70, vel0: 0.2, vel1: 0.55 }));

  // ================================================================ 62-97  THE FUNNEL FORMS: i VI iv V, ostinato, Shepard rise, touchdown
  const P2 = [[62, N('D3 F3 A3 D4')], [70.5, N('Bb2 F3 Bb3 D4')], [79, N('G2 D3 G3 Bb3')], [87.5, N('A2 E3 A3 C#4')]];
  morph('pad', P2, 62, 98, { attack: 4.5, release: 4, bright: 0.45 }, [[62, 0.55], [80, 0.9], [97, 1.3]], 1.4);
  S(76, (I) => { I.boom(76, { level: 0.4 }); I.taiko(76, { vel: 0.7, pitch: 33 }); });                               // the pendant funnel appears
  H(75, 12.5, 'brass', N('D2 A2 Eb3'), { attack: 4.5, release: 3, level: 0.5, bright: 0.4 });
  Q(73.5, 78, (I, t0, t1) => I.cymbal(t0, { kind: 'swell', dur: t1 - t0, tail: 2.5, level: 0.35 }));
  morph('choir', [[79.5, N('G3 Bb3 D4 G4')], [87.5, N('A3 C#4 E4 A4')]], 79.5, 98, { vowel: 'oo', vowelTo: 'oh', morph: 10, attack: 6, release: 3, bright: 0.4 }, [[79.5, 0.3], [97, 0.75]], 0.9);
  // pizzicato ostinato = the motif as a pulse (E natural, then Phrygian Eb when the funnel appears), 8ths of 0.3 s, growing; low taiko joins from 84
  Q(64, 97, (I, t0, t1, tn) => {
    const hits = [], hits2 = [];
    for (let k = 0, t = t0; t < t1 - 0.01; k++, t += 0.3) {
      if (t < tn - 0.02) continue;
      const x = (t - t0) / (t1 - t0), m = (t < 76 ? N('D3 E3 F3 A3 G3') : N('D3 Eb3 F3 A3 G3'))[k % 5];
      hits.push({ t, m, vel: 0.2 + 0.6 * x * x });
      if (t >= 84) hits2.push({ t, vel: 0.14 + 0.5 * Math.pow((t - 84) / 13, 1.5) });
    }
    seq(I, hits, (h) => { I.pluck(h.t, h.m, { kind: 'pizz', vel: h.vel, dur: 0.3, send: 0.5, pan: 0 }); I.pluck(h.t, h.m - 12, { kind: 'pizz', vel: h.vel * 0.35, dur: 0.25, send: 0.3, pan: 0.15 }); }, 'strings');
    seq(I, hits2, (h) => I.taiko(h.t, { vel: h.vel, pitch: 31, lite: true, stopAt: 0.27, send: 0.4 }), 'perc');
  });
  const SHEP = [[62, 0.25], [97, 0.5], [110, 0.8], [123.7, 1.1]];
  Q(62, 123.7, (I, t0, t1, tn) => { const h = I.shepard(t0, t1, { dir: 1, rate: 0.11, base: 55, octaves: 7, fadeIn: 6, level: lvlAt(SHEP, tn), end: 'cut', pan: 0 }); fadePts(h, SHEP, tn); });
  Q(89, 96.9, (I, t0, t1) => I.riser(t0, t1, { from: 300, to: 8000, power: 2.4, end: 'cut', level: 0.5 }));
  S(97, (I) => { I.boom(97, { level: 1.0 }); I.taiko(97, { vel: 1, pitch: 33 }); I.cymbal(97, { kind: 'crash', dur: 4, level: 0.4 }); });
  H(96.9, 12, 'brass', N('D2 A2 D3 F3'), { attack: 0.35, release: 3.5, bright: 0.5, growl: 0.15 }, [[96.9, 1.2], [104, 0.8]]);

  // ================================================================ 98-123.7  THE BUILD (accelerando, rising choir, 16th ostinato, rolls)
  const T_END = 123.7, G = beatGrid(98, T_END, 92, 140), NB = Math.floor(G.length / 4);
  const barT = (k) => (k >= NB ? T_END : G[4 * k]);
  const PLAN = [0, 0, 1, 1, 2, 2, 1, 1, 3, 3, 3, 3];                       // 0 Dm  1 Bb  2 Gm  3 A
  const bars = []; for (let k = 0; k < NB; k++) bars.push(PLAN[Math.min(11, Math.floor((k * 12) / NB))]);
  const segs = []; for (let k = 0; k < NB; k++) { if (segs.length && segs[segs.length - 1].c === bars[k]) segs[segs.length - 1].t1 = barT(k + 1); else segs.push({ c: bars[k], t0: barT(k), t1: barT(k + 1) }); }
  const BRASS = [N('D2 A2 D3 F3'), N('Bb1 F2 Bb2 D3'), N('G1 D2 G2 Bb2'), N('A1 E2 A2 C#3')];
  const CHOIR = [N('D4 F4 A4 D5'), N('F4 Bb4 D5 F5'), N('G4 Bb4 D5 G5'), N('C#5 E5 A5 C#6')];
  const OST = [N('D3 A3 D4 F4'), N('Bb2 F3 Bb3 D4'), N('G2 D3 G3 Bb3'), N('A2 E3 A3 C#4')];
  const BLD = [[98, 0.5], [110, 1.0], [123.7, 1.7]];
  morph('brass', segs.map((s) => [s.t0, BRASS[s.c]]), 97.6, T_END + 0.1, { attack: 1.3, release: 0.3, bright: 0.55, growl: 0.15 }, [[98, 0.45], [110, 0.9], [123.7, 1.5]], 0.5);
  morph('choir', segs.map((s) => [s.t0, CHOIR[s.c]]), 98, T_END, { vowel: 'ah', attack: 2.5, release: 0.3, bright: 0.85 }, [[98, 0.5], [110, 1.0], [123.7, 1.9]], 0.8,
    (h, I, t) => { if (t < T_END - 2.4) h.retune(T_END - 2.4, N('E5 A5 C#6 E6'), 2.2); });
  // 16th-note gated string ostinato (one saw-stack voice retuned per 16th, 3+3+2 accents)
  Q(98.5, T_END, (I, t0, t1, tn) => {
    const hits = [], acc = [1, 0.55, 0.6, 0.95, 0.55, 0.6, 0.9, 0.55], pat = [0, 2, 1, 3, 2, 1, 3, 2];
    let k = 0;
    for (let b = 0; b < G.length; b++) {
      const step = ((b + 1 < G.length ? G[b + 1] : T_END) - G[b]) / 4;
      for (let j = 0; j < 4; j++, k++) {
        const t = G[b] + j * step; if (t < t0 || t >= t1 - 0.05) continue;
        if (t < tn - 0.01) continue;
        const s = segs.find((q) => t < q.t1) || segs[segs.length - 1];
        hits.push({ t, m: OST[s.c][pat[k % 8]], a: acc[k % 8] * lvlAt(BLD, t) * 0.75, len: step * 0.85 });
      }
    }
    if (!hits.length) return;
    const h = I.strings(t0, [OST[0][3]], { kind: 'legato', dur: t1 - t0, attack: 0.02, release: 0.05, level: 0, bright: 0.6, vibrato: 0, send: 0.6 });
    seq(I, hits, (x) => { h.retune(x.t, [x.m], 0.003); h.fade(x.t, x.t + 0.012, x.a); h.fade(x.t + 0.012, x.t + x.len, x.a * 0.12); }, 'strings');
  });
  // percussion on the beat grid: taiko every beat (accent pattern), timpani rolls into bars 4, 8 and the final bar
  Q(98, T_END, (I, t0, t1, tn) => {
    const hits = []; G.forEach((t, b) => { if (t >= tn - 0.02 && t < t1) hits.push({ t, vel: [1.0, 0.42, 0.78, 0.42][b % 4] * (0.55 + 0.45 * (t - 98) / 25.7) }); });
    seq(I, hits, (h) => I.taiko(h.t, { vel: h.vel, pitch: 33 + (h.vel > 0.9 ? 0 : 3), send: 0.5, stopAt: h.vel > 0.9 ? 1.3 : 0.7 }), 'perc');
    [[4, 0.45, 0.8], [8, 0.55, 0.9], [NB - 1, 0.65, 1.0]].forEach(([bi, vf, vt]) => { const a = barT(bi), b = barT(bi + 1); if (b > tn + 0.3) I.roll(a, b, { kind: 'timpani', pitch: 38, rate0: 8, rate1: 16, velFrom: vf, velTo: vt }); });
  });
  Q(97.6, T_END, (I, t0, t1) => I.pulse(t0, t1, { bpm0: 72, bpm1: 150, vel0: 0.5, vel1: 1.0 }));
  Q(117.5, 123.6, (I, t0, t1) => I.riser(t0, t1, { from: 400, to: 9000, power: 2.5, end: 'cut', level: 0.9, tone: 81 }));
  Q(114, 123.6, (I, t0, t1) => I.cymbal(t0, { kind: 'swell', dur: t1 - t0, tail: 0.2, level: 0.6 }));

  // ================================================================ 123.8  SILENCE DROP  ->  126  THE BRAAAM
  X(123.8, (I, t, replay) => { if (!replay) { I.pump(t); I.stopAll(t); } });
  S(123.95, (I) => I.bell(123.95, 98, { kind: 'glass', vel: 0.3, send: 1.5, pan: 0.2 }));                           // the faint ringing tone (D7)
  Q(124.4, 126.0, (I, t0, t1) => I.cymbal(t0, { kind: 'swell', dur: t1 - t0, tail: 0.2, level: 0.45 }));
  S(126.0, (I) => { I.braam(126, { midis: N('D1 D2 A2 D3 F3 Ab3'), dur: 5.5, release: 4.5, level: 1.0 }); I.taiko(126, { vel: 1, pitch: 33 }); I.cymbal(126, { kind: 'crash', dur: 5, level: 0.6 }); });

  // ================================================================ 126-134  THE WALL ARRIVES: chaos, peak power (a D / Eb / A / Ab cluster)
  H(126.2, 7.7, 'brass', N('D2 Eb2 A2 Eb3'), { attack: 1.0, release: 0.2, bright: 0.65, growl: 0.3 }, [[126.2, 0.9], [134, 1.2]]);
  H(126.5, 7.4, 'strings', N('D4 Eb4 A4 Ab4'), { kind: 'trem', attack: 1.5, release: 0.2, bright: 0.8 }, [[126.5, 1.0], [134, 1.5]]);
  H(126.5, 7.4, 'choir', N('D4 Eb4 A4 D5'), { vowel: 'oh', vowelTo: 'ah', morph: 4, attack: 1.2, release: 0.2, bright: 0.8 }, [[126.5, 1.0], [134, 1.6]]);
  Q(126.9, 133.9, (I, t0, t1, tn) => { const hits = []; for (let t = t0; t < t1; t += 1.5) if (t >= tn - 0.02) hits.push({ t, vel: 1.0 }); seq(I, hits, (h) => I.taiko(h.t, { vel: h.vel, pitch: 33, send: 0.6 }), 'perc'); });
  Q(130, 133.9, (I, t0, t1) => I.roll(t0, t1, { kind: 'timpani', pitch: 38, rate0: 7, rate1: 15, velFrom: 0.5, velTo: 1.0 }));

  // ================================================================ 134  THE EYE: everything falls away; one choir chord ppp, harp, glass, hush
  X(134.0, (I, t, replay) => { if (!replay) { I.pump(t); I.stopAll(t); } });
  morph('choir', [[134.3, N('D3 A3 E4 F#4')], [146, N('D3 A3 F#4 C#5')]], 134.3, 156.8, { vowel: 'oo', vowelTo: 'ah', morph: 16, morphDelay: 4, attack: 4.5, release: 7, send: 1.7, breath: 0.6 },
    [[134.3, 0.34], [139, 0.4], [151, 0.8], [156, 0.8]], 3);
  H(135.2, 18, 'glassPad', N('D5 A5 E6 F#6'), { attack: 6, release: 6, send: 1.2 }, [[135.2, 0.45], [151, 0.8]]);
  H(137, 16, 'shimmer', N('E6 A6 D7'), { attack: 6, release: 6, send: 1.2 }, [[137, 0.4], [151, 0.7]]);
  Q(135.6, 151, (I) => I.arp(135.6, N('D3 A3 E4 F#4 A4 E5 F#5 A4 E4 F#4 A3 E4'), { step: 1.25, count: 13, kind: 'harp', vel: 0.28, velStep: 0.012, send: 2.2 }));

  // ================================================================ 139-151  THE HAND RISES: the swell into the luminous chord, the motif transcendent
  line(142.0, N('D5 E5 F#5 A5 B5'), [1.9, 1.9, 2.1, 2.5], 'bell', { kind: 'glass', vel: [0.5, 0.46, 0.52, 0.58, 0.5], send: 1.3 });

  // ================================================================ 151-170  SUSTAINED SERENITY, unease from 160
  const P3 = [[151, N('D3 A3 C#4 F#4')], [158, N('D3 G3 B3 C#4')], [165, N('D3 B3 F#4 C#5')]];                  // Dmaj9 | Gmaj7(#11)/D | Bm9/D
  morph('pad', [[140, N('D3 A3 D4 F#4')], ...P3], 140, 173, { attack: 8, release: 5, bright: 0.5 }, [[140, 0.3], [151, 0.6], [165, 0.5]], 2.4);
  rebow('strings', [[139, N('A3 D4 F#4 C#5')], [158, N('G3 D4 B4 C#5')], [165, N('B3 D4 F#4 C#5')]], 139, 172, { kind: 'legato', attack: 9, release: 5, bright: 0.58, vibrato: 0.8, send: 1.3 }, [[139, 0.3], [151, 0.8], [158, 0.7], [165, 0.4]], 0.4);
  line(153.5, N('D5 E5 F#5 A5 B5'), [2.7, 2.7, 3.0, 3.6], 'pluck', { kind: 'piano', vel: [0.42, 0.38, 0.44, 0.5, 0.4], send: 1.9 });
  line(163.0, N('A5 F#5 D5 E5 C#5'), [2.2, 2.2, 2.6, 3.0], 'bell', { kind: 'celesta', vel: [0.36, 0.34, 0.34, 0.38, 0.32], send: 1.4 });
  Q(151, 168, (I) => I.arp(152, N('D4 A4 C#5 E5 F#5 E5 C#5 A4'), { step: 1.6, count: 10, kind: 'harp', vel: 0.24, send: 2 }));
  H(158.5, 12.5, 'drone', N('D1 A1'), { attack: 9, release: 4, warmth: 0.45 }, [[158.5, 0.1], [171, 0.7]]);
  morph('strings', [[161, N('D2 A2 D3 Eb3')], [170.5, N('A2 E3 G3 Bb3')]], 161, 178, { kind: 'trem', attack: 7, release: 0.3, bright: 0.35 }, [[161, 0.1], [170, 0.35], [178, 1.1]], 3.5);
  Q(164, 177.8, (I, t0, t1) => I.pulse(t0, t1, { bpm0: 46, bpm1: 68, vel0: 0.12, vel1: 0.55 }));

  // ================================================================ 170-178  TENSION: the far wall (A7b9 over a dominant pedal) -> 178 RELEASE
  H(172, 6, 'brass', N('A1 E2 A2 C#3'), { attack: 5, release: 0.3, bright: 0.4 }, [[172, 0.3], [178, 0.95]]);
  Q(174.3, 177.9, (I, t0, t1) => I.roll(t0, t1, { kind: 'timpani', pitch: 45, rate0: 6, rate1: 15, velFrom: 0.2, velTo: 0.85, accent: false }));
  Q(172.5, 177.9, (I, t0, t1) => I.riser(t0, t1, { from: 350, to: 7500, power: 2.4, end: 'cut', level: 0.55 }));

  // ================================================================ 178-190  THE FAR WALL PASSES: THE WARM RESOLVING THEME in D major (the emotional peak)
  {
    const B = 0.75, tb = (b) => 178 + b * B;
    const MEL = [[0, 'D5', 2], [2, 'E5', 1], [3, 'F#5', 1], [4, 'A5', 2], [6, 'G5', 2], [8, 'F#5', 2], [10, 'E5', 2], [12, 'D5', 4.4]];
    const CH = [[0, N('D3 A3 D4 F#4 A4'), N('D2 D3')], [6, N('G3 B3 D4 G4 B4'), N('G1 G2')], [8, N('F#3 A3 D4 F#4 A4'), N('F#1 F#2')], [10, N('E3 G3 B3 D4 E4'), N('E1 E2')], [12, N('D3 A3 D4 F#4 A4'), N('D2 D3')]];
    S(178, (I) => { I.cymbal(178, { kind: 'crash', dur: 5, level: 0.7 }); I.taiko(178, { vel: 1, pitch: 33 }); I.boom(178, { level: 0.5 }); });
    rebow('strings', CH.map(([b, ch]) => [tb(b), ch]), 178, 190.6, { kind: 'legato', attack: 0.1, release: 0.9, bright: 0.62, vibrato: 1.0, send: 1.0 }, 1.4);
    rebow('choir', CH.map(([b, ch]) => [tb(b), ch.slice(1)]), 178, 190.6, { vowel: 'ah', attack: 0.18, release: 1.0, bright: 0.6, send: 1.0 }, 1.5);
    rebow('cello', CH.map(([b, , bass]) => [tb(b), bass]), 178, 190.4, { attack: 0.3, release: 0.8, vibrato: 0.7 }, 1.1);
    rebow('strings', MEL.map(([b, n]) => [tb(b), [nn(n)]]), 178, 190.6, { kind: 'legato', attack: 0.22, release: 0.9, bright: 0.75, vibrato: 1.0, send: 1.2 }, 1.3, 0.45);
    [[0, 0.95, 38], [4, 0.8, 38], [6, 0.6, 43], [8, 0.8, 38], [10, 0.6, 40], [12, 0.9, 38], [14, 0.55, 45]].forEach(([b, v, p]) => S(tb(b), (I) => I.taiko(tb(b), { kind: 'timpani', pitch: p, vel: v, send: 0.6 })));
    [0, 6, 8, 12].forEach((b, i) => S(tb(b), (I) => I.arp(tb(b) + 0.03, CH[[0, 1, 2, 4][i]][1].slice(0, 5).map((m) => m + 12), { step: 0.075, count: 5, kind: 'harp', vel: 0.42, send: 1.5, dur: 2.2 })));
    Q(186.5, 190.2, (I, t0, t1) => I.roll(t0, t1, { kind: 'timpani', pitch: 38, rate0: 5, rate1: 9, velFrom: 0.2, velTo: 0.5, accent: false }));
  }

  // ================================================================ 190-215  CONSOLING: cello + piano state the answer (the retrograde G A F# E D), pads thin
  H(189.5, 16, 'pad', N('D3 A3 D4 F#4'), { attack: 2.5, release: 6, bright: 0.4 }, [[189.5, 0.55], [200, 0.4], [207.5, 0.3]]);
  hline('cello', [[190.8, 'G4', 3.0], [193.6, 'A4', 3.0], [196.4, 'F#4', 2.6], [198.8, 'E4', 2.9], [201.4, 'D4', 5.8]], { attack: 0.5, release: 1.8, level: 0.7, vibrato: 1.0, send: 1.4 });
  [[190.8, 'G3 D4 F#4 B4'], [193.6, 'A2 D3 F#3 A3 E4'], [196.4, 'B2 F#3 A3 D4'], [198.8, 'E3 B3 D4 G4'], [201.4, 'D3 A3 E4 F#4']].forEach(([t, ch]) => {
    const notes = N(ch); S(t, (I) => I.arp(t, notes, { step: 0.22, count: notes.length, kind: 'piano', vel: 0.34, velStep: 0.02, send: 1.5 }));
  });
  line(205.5, MOTIF, [2.2, 2.2, 2.6, 3.0], 'pluck', { kind: 'piano', vel: [0.48, 0.44, 0.5, 0.56, 0.42], send: 1.6 });
  H(203.5, 20, 'strings', N('A3 D4 F#4 C#5'), { kind: 'legato', attack: 6, release: 5, bright: 0.45, vibrato: 0.7 }, [[203.5, 0.2], [214, 0.45], [222, 0.3]]);

  // ================================================================ 205-222  THE ROPE-OUT: gentle, rising wonder (Lydian IV chord G with C#, rainbow arpeggios)
  H(205, 19, 'glassPad', N('D5 A5 C#6 E6'), { attack: 6, release: 5, send: 1.1 }, [[205, 0.2], [214, 0.7], [222, 0.5]]);
  H(208, 16, 'shimmer', N('E6 A6 D7 F#6'), { attack: 6, release: 5, send: 1.1 }, [[208, 0.2], [218, 0.6]]);
  [[206.5, N('D4 F#4 A4 B4 D5 E5 F#5 A5 B5 D6')], [214, N('G4 B4 D5 F#5 A5 C#6 B5 D6 F#6 A6')], [219, N('D5 F#5 A5 C#6 E6 D6 A5 F#5 E5 D5')]].forEach(([t, ms], i) => {
    Q(t, t + 5, (I, t0) => I.arp(t0, ms, { step: 0.45, count: ms.length, kind: i === 1 ? 'celesta' : 'harp', inst: i === 1 ? 'bell' : 'pluck', vel: 0.34, velStep: 0.006, send: 1.8 }));
  });

  // ================================================================ 224-236  LAST STATEMENT: harp / piano arpeggio, the whole theme softly, a D add9 pad; the final chord fades with the picture
  H(223.5, 16.5, 'pad', N('D3 A3 E4 F#4'), { attack: 4, release: 6, bright: 0.38 }, [[223.5, 0.3], [232, 0.6], [238, 0.4]]);
  H(226, 14, 'drone', N('D2 A2'), { attack: 8, release: 6, warmth: 0.35 }, [[226, 0.1], [236, 0.45]]);
  H(230, 10, 'choir', N('D3 A3 E4 F#4'), { vowel: 'oo', attack: 5, release: 6, send: 1.6, breath: 0.5 }, [[230, 0.15], [238, 0.45]]);
  Q(224, 240, (I, t0) => I.arp(t0, N('D3 A3 E4 F#4 A4 E4 F#4 A4'), { step: 1.1, count: 14, kind: 'harp', vel: 0.24, velStep: -0.004, send: 2 }));
  line(225, N('D4 E4 F#4 A4 G4 F#4 E4 D4'), [1.55, 1.55, 1.9, 2.3, 1.7, 1.7, 2.0, 4], 'pluck', { kind: 'piano', vel: [0.4, 0.37, 0.42, 0.48, 0.36, 0.32, 0.3, 0.32], send: 2.0 });
  S(237.5, (I) => I.bell(237.5, 74, { kind: 'bell', vel: 0.22, send: 1.6 }));

  C.forEach((c, i) => { c.i = i; });
  C.sort((a, b) => (a.t - b.t) || (a.i - b.i));
  return C;
}

// ---------------------------------------------------------------------------------------------------------------------
export class MusicLayer {
  constructor(engine) {
    this.e = engine; this.inst = null; this.cues = []; this.i = 0; this.macroPts = []; this.tStart = 0; this._warned = new Set(); this.n = { fired: 0, starts: 0 }; this.nodeLog = {};
  }

  async init() {
    this.inst = new Instruments(this.e);
    await this.inst.init();
    this.cues = buildScore();
    // macro breakpoints every 0.5 s (linear in gain between them)
    const last = MACRO_DB[MACRO_DB.length - 1][0];
    let prev = -1;                                    // instant steps every 0.1 s, only where the level changes (a ramp that never ends keeps every send / convolver behind it on the expensive per-sample path)
    for (let t = 0; t <= last + 8; t += 0.1) { const g = db2g(lvlAt(MACRO_DB, t)); if (Math.abs(g - prev) > 1e-4 * g) { this.macroPts.push([t, g]); prev = g; } }
  }

  /** (re)start at film time tFilm: the sustained harmony that belongs there, sequences in progress, global state; nothing from before tFilm */
  start(tFilm) {
    const I = this.inst; if (!I) return;
    this.n.starts++;
    try { I.stopAll(); } catch (err) { this._warn('stopAll', err); }
    const C = this.cues; let i = 0;
    while (i < C.length && C[i].t < tFilm - 1e-6) {
      const c = C[i++];
      try {
        if (c.k === 'H') { if (c.t + c.dur > tFilm + 0.35) this._playHeld(c, tFilm); }
        else if (c.k === 'Q') { if (c.t1 > tFilm + 0.3) c.fn(I, c.t, c.t1, tFilm); }
        else if (c.k === 'X') c.fn(I, c.t, true);
      } catch (err) { this._warn('start ' + c.k + '@' + c.t, err); }
    }
    this.i = i; this.tStart = tFilm;
    this._macro(db2g(lvlAt(MACRO_DB, tFilm)), this.e.ctx.currentTime, 0);
  }

  stop() {
    const I = this.inst; if (!I) return;
    try { I.stopAll(); } catch (err) { this._warn('stop', err); }
  }

  schedule(a, b) {
    const I = this.inst; if (!I) return;
    const C = this.cues, e = this.e;
    for (const [t, g] of this.macroPts) if (t >= a && t < b) this._macro(g, Math.max(e.ctx.currentTime, e.filmToCtx(t)), 1);
    while (this.i < C.length && C[this.i].t < b) {
      const c = C[this.i++]; this.n.fired++;
      try {
        if (c.k === 'S') c.fn(I, c.t);
        else if (c.k === 'H') this._playHeld(c, c.t);
        else if (c.k === 'Q') c.fn(I, c.t, c.t1, c.t);
        else c.fn(I, c.t, false);
      } catch (err) { this._warn(c.k + '@' + c.t, err); }
    }
    try { I.pump(b); } catch (err) { this._warn('pump', err); }
    const sec = Math.floor(a); this.nodeLog[sec] = Math.max(this.nodeLog[sec] || 0, I.liveNodes);
  }

  /** macro mix gain on every family (dry AND wet: the reverb sends scale with it).  mode 0 = reset + set, 1 = ramp */
  _macro(g, c, mode) {
    for (const f of Object.values(this.inst.fams)) for (const p of [f.dry.gain, f.wet.gain]) { if (mode === 0) { p.cancelScheduledValues(0); p.setValueAtTime(g, c); } else p.setValueAtTime(g, c); }
  }

  control() { /* the score is a pure function of film time (sample-accurate scheduling in schedule()); nothing to drive per frame */ }

  _playHeld(c, tNow) {
    const I = this.inst, t0 = Math.max(c.t, tNow), join = c.t < tNow - 0.3;
    const o = { ...c.o, dur: c.dur };
    if (c.lvl) o.level = lvlAt(c.lvl, t0);
    if (join) o.attack = Math.min(o.attack === undefined ? 1.2 : o.attack, 1.2);
    const notes = typeof c.notes === 'function' ? c.notes(t0) : c.notes;
    const h = I[c.inst](c.t, notes, o);
    if (c.lvl) fadePts(h, c.lvl, t0);
    if (c.post) c.post(h, I, t0);
    return h;
  }

  report() { const I = this.inst; const hi = Object.entries(this.nodeLog).filter(([, v]) => v > 235).map(([k, v]) => k + ':' + v).join(' '); return { hiNodes: hi, cues: this.cues.length, starts: this.n.starts, fired: this.n.fired, peakNodes: I ? I.stats.peakNodes : 0, late: I ? I.stats.late : 0, voices: I ? I.stats.voices : 0 }; }
  _warn(what, err) { if (this._warned.has(what)) return; this._warned.add(what); console.warn('[music] ' + what + ':', (err && (err.stack || err.message)) || err); }
}
