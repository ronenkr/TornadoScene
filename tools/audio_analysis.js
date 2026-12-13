/* In-page audio analysis (injected by tools/audio_report.py).
 * window.__analyzeAudio(audio, opts) -> { summary, spectrogramPNG, envelopePNG }
 * audio = { sampleRate, length, channels: [Float32Array, ...] }
 * Everything runs inside the browser so we never ship tens of millions of floats over the wire.
 */
(function () {
  function dB(x) { return x > 1e-9 ? 20 * Math.log10(x) : -180; }

  // ---------- BS.1770-style K-weighting (approximate, per-channel biquads) ----------
  function kWeightCoeffs(fs) {
    // stage 1: high shelf (+4 dB @ ~1.68 kHz)
    const f0 = 1681.974450955533, G = 3.999843853973347, Q = 0.7071752369554196;
    let K = Math.tan(Math.PI * f0 / fs);
    const Vh = Math.pow(10, G / 20), Vb = Math.pow(Vh, 0.4996667741545416);
    let a0 = 1 + K / Q + K * K;
    const s1 = {
      b: [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0],
      a: [1, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0],
    };
    // stage 2: high-pass (~38 Hz)
    const f1 = 38.13547087602444, Q1 = 0.5003270373238773;
    K = Math.tan(Math.PI * f1 / fs);
    a0 = 1 + K / Q1 + K * K;
    const s2 = { b: [1, -2, 1], a: [1, 2 * (K * K - 1) / a0, (1 - K / Q1 + K * K) / a0] };
    return [s1, s2];
  }
  function biquad(x, c) {
    const y = new Float32Array(x.length);
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    const [b0, b1, b2] = c.b, [, a1, a2] = c.a;
    for (let i = 0; i < x.length; i++) {
      const xi = x[i];
      const yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
      x2 = x1; x1 = xi; y2 = y1; y1 = yi; y[i] = yi;
    }
    return y;
  }
  function kWeight(x, fs) {
    const [s1, s2] = kWeightCoeffs(fs);
    return biquad(biquad(x, s1), s2);
  }

  // ---------- FFT ----------
  function makeFFT(N) {
    const levels = Math.log2(N) | 0;
    const cos = new Float64Array(N / 2), sin = new Float64Array(N / 2);
    for (let i = 0; i < N / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / N); sin[i] = Math.sin(2 * Math.PI * i / N); }
    const rev = new Uint32Array(N);
    for (let i = 0; i < N; i++) { let r = 0, x = i; for (let j = 0; j < levels; j++) { r = (r << 1) | (x & 1); x >>= 1; } rev[i] = r; }
    return function fft(re, im) {
      for (let i = 0; i < N; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
      for (let size = 2; size <= N; size <<= 1) {
        const half = size >> 1, step = N / size;
        for (let i = 0; i < N; i += size) {
          for (let j = i, k = 0; j < i + half; j++, k += step) {
            const l = j + half;
            const tre = re[l] * cos[k] + im[l] * sin[k];
            const tim = -re[l] * sin[k] + im[l] * cos[k];
            re[l] = re[j] - tre; im[l] = im[j] - tim; re[j] += tre; im[j] += tim;
          }
        }
      }
    };
  }

  // inferno-like colour map (hand-tuned control points)
  const STOPS = [[0, [0, 0, 4]], [0.15, [31, 12, 72]], [0.3, [85, 15, 109]], [0.45, [136, 34, 106]], [0.6, [186, 54, 85]], [0.75, [227, 89, 51]], [0.88, [249, 140, 10]], [0.96, [249, 201, 50]], [1, [252, 255, 164]]];
  function cmap(v) {
    v = Math.max(0, Math.min(1, v));
    for (let i = 1; i < STOPS.length; i++) {
      if (v <= STOPS[i][0]) {
        const [p0, c0] = STOPS[i - 1], [p1, c1] = STOPS[i], f = (v - p0) / (p1 - p0);
        return [c0[0] + (c1[0] - c0[0]) * f, c0[1] + (c1[1] - c0[1]) * f, c0[2] + (c1[2] - c0[2]) * f];
      }
    }
    return STOPS[STOPS.length - 1][1];
  }

  function canvasPNG(w, h, draw) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); draw(g, c);
    return c.toDataURL('image/png');
  }

  window.__analyzeAudio = async function (audio, opts) {
    opts = opts || {};
    const fs = audio.sampleRate, N = audio.length, nCh = audio.channels.length;
    const L = audio.channels[0], R = audio.channels[nCh > 1 ? 1 : 0];
    const secs = Math.ceil(N / fs);
    const summary = { sampleRate: fs, seconds: +(N / fs).toFixed(2), channels: nCh, perSecond: [], warnings: [] };
    let nan = 0, clipped = 0, sumL = 0, sumR = 0, peakAll = 0;
    // ---- per second stats
    for (let s = 0; s < secs; s++) {
      const a = s * fs, b = Math.min(N, a + fs);
      let pl = 0, pr = 0, ssl = 0, ssr = 0;
      for (let i = a; i < b; i++) {
        const l = L[i], r = R[i];
        if (!(l === l) || !(r === r) || !isFinite(l) || !isFinite(r)) { nan++; continue; }
        const al = Math.abs(l), ar = Math.abs(r);
        if (al > pl) pl = al; if (ar > pr) pr = ar;
        if (al >= 0.999 || ar >= 0.999) clipped++;
        ssl += l * l; ssr += r * r; sumL += l; sumR += r;
      }
      const n = Math.max(1, b - a);
      summary.perSecond.push({ s, peakL: +dB(pl).toFixed(1), peakR: +dB(pr).toFixed(1), rmsL: +dB(Math.sqrt(ssl / n)).toFixed(1), rmsR: +dB(Math.sqrt(ssr / n)).toFixed(1) });
      peakAll = Math.max(peakAll, pl, pr);
    }
    summary.peakDBFS = +dB(peakAll).toFixed(2);
    summary.nanCount = nan; summary.clippedSamples = clipped;
    summary.dcL = +(sumL / N).toExponential(2); summary.dcR = +(sumR / N).toExponential(2);
    if (nan) summary.warnings.push('NaN/Inf samples: ' + nan);
    if (clipped) summary.warnings.push('Clipped samples (>=0.999): ' + clipped);
    if (peakAll < 0.05) summary.warnings.push('Very quiet render (peak below -26 dBFS)');

    // ---- silence gaps (>1.5 s below -70 dBFS RMS)
    let run = 0, runStart = 0; const gaps = [];
    for (const p of summary.perSecond) {
      const m = Math.max(p.rmsL, p.rmsR);
      if (m < -70) { if (!run) runStart = p.s; run++; } else { if (run >= 2) gaps.push([runStart, runStart + run]); run = 0; }
    }
    if (run >= 2) gaps.push([runStart, runStart + run]);
    summary.silenceGaps = gaps;
    if (gaps.length) summary.warnings.push('Silent gaps (s): ' + JSON.stringify(gaps));

    // ---- loudness (K-weighted, 400 ms blocks, 75% overlap, gated)
    const kl = kWeight(L, fs), kr = nCh > 1 ? kWeight(R, fs) : kl;
    const blk = Math.round(0.4 * fs), hop = Math.round(0.1 * fs);
    const blocks = [];
    for (let a = 0; a + blk <= N; a += hop) {
      let sl = 0, sr = 0;
      for (let i = a; i < a + blk; i++) { sl += kl[i] * kl[i]; sr += kr[i] * kr[i]; }
      blocks.push({ t: a / fs, z: sl / blk + sr / blk });
    }
    const lufs = z => -0.691 + 10 * Math.log10(Math.max(z, 1e-12));
    const abs = blocks.filter(b => lufs(b.z) > -70);
    let meanZ = abs.reduce((s, b) => s + b.z, 0) / Math.max(1, abs.length);
    const rel = abs.filter(b => lufs(b.z) > lufs(meanZ) - 10);
    meanZ = rel.reduce((s, b) => s + b.z, 0) / Math.max(1, rel.length);
    summary.integratedLUFS = +lufs(meanZ).toFixed(1);
    // momentary per second (max over blocks in the second) + short-term loudness range (95th - 10th pct)
    const mom = new Array(secs).fill(-99);
    for (const b of blocks) { const s = Math.floor(b.t); mom[s] = Math.max(mom[s], lufs(b.z)); }
    summary.momentaryLUFSPerSecond = mom.map(v => +v.toFixed(1));
    const sorted = rel.map(b => lufs(b.z)).sort((x, y) => x - y);
    if (sorted.length > 10) summary.loudnessRangeLU = +(sorted[Math.floor(sorted.length * 0.95)] - sorted[Math.floor(sorted.length * 0.10)]).toFixed(1);

    // ---- stereo correlation (whole file)
    let sLR = 0, sLL = 0, sRR = 0;
    for (let i = 0; i < N; i += 7) { sLR += L[i] * R[i]; sLL += L[i] * L[i]; sRR += R[i] * R[i]; }
    summary.stereoCorrelation = +(sLR / Math.sqrt(Math.max(1e-20, sLL * sRR))).toFixed(3);

    // ---- spectrogram
    const FFT = 4096, HOP = 2048, fft = makeFFT(FFT);
    const win = new Float64Array(FFT); for (let i = 0; i < FFT; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (FFT - 1));
    const frames = Math.max(1, Math.floor((N - FFT) / HOP));
    const SW = 1600, SH = 600, MARGIN_L = 56, MARGIN_B = 22;
    const plotW = SW - MARGIN_L, plotH = SH - MARGIN_B;
    const fmin = 20, fmax = Math.min(20000, fs / 2);
    // row -> bin range
    const rowLo = new Uint16Array(plotH), rowHi = new Uint16Array(plotH);
    for (let y = 0; y < plotH; y++) {
      const f0 = fmin * Math.pow(fmax / fmin, (plotH - 1 - y) / plotH), f1 = fmin * Math.pow(fmax / fmin, (plotH - y) / plotH);
      rowLo[y] = Math.max(1, Math.floor(f0 * FFT / fs)); rowHi[y] = Math.max(rowLo[y], Math.ceil(f1 * FFT / fs));
    }
    const col = new Float32Array(plotH * plotW).fill(-140);
    const re = new Float64Array(FFT), im = new Float64Array(FFT), mag = new Float32Array(FFT / 2);
    const cnt = new Float32Array(plotW);
    for (let f = 0; f < frames; f++) {
      const a = f * HOP;
      for (let i = 0; i < FFT; i++) { re[i] = 0.5 * (L[a + i] + R[a + i]) * win[i]; im[i] = 0; }
      fft(re, im);
      for (let k = 0; k < FFT / 2; k++) mag[k] = dB(Math.hypot(re[k], im[k]) / (FFT / 4));
      const x = Math.min(plotW - 1, Math.floor((a + FFT / 2) / N * plotW));
      cnt[x]++;
      for (let y = 0; y < plotH; y++) {
        let m = -140;
        for (let k = rowLo[y]; k <= rowHi[y]; k++) if (mag[k] > m) m = mag[k];
        const idx = y * plotW + x;
        // max-hold within a column
        if (m > col[idx]) col[idx] = m;
      }
      if ((f & 255) === 0) await new Promise(r => setTimeout(r, 0));
    }
    const specPNG = canvasPNG(SW, SH, (g) => {
      g.fillStyle = '#000'; g.fillRect(0, 0, SW, SH);
      const img = g.createImageData(plotW, plotH);
      for (let y = 0; y < plotH; y++) for (let x = 0; x < plotW; x++) {
        const v = (col[y * plotW + x] + 100) / 70; // -100..-30 dB
        const c = cmap(v), o = (y * plotW + x) * 4;
        img.data[o] = c[0]; img.data[o + 1] = c[1]; img.data[o + 2] = c[2]; img.data[o + 3] = 255;
      }
      g.putImageData(img, MARGIN_L, 0);
      g.fillStyle = '#ddd'; g.font = '11px monospace'; g.textBaseline = 'middle';
      for (const f of [30, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000]) {
        if (f > fmax) continue;
        const y = plotH - 1 - Math.log(f / fmin) / Math.log(fmax / fmin) * plotH;
        g.fillText(f >= 1000 ? (f / 1000) + 'k' : String(f), 6, y);
        g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(MARGIN_L, y, plotW, 1); g.fillStyle = '#ddd';
      }
      const total = N / fs, step = total > 120 ? 20 : total > 40 ? 10 : 5;
      g.textBaseline = 'top';
      for (let s = 0; s <= total; s += step) {
        const x = MARGIN_L + s / total * plotW;
        g.fillText(s + 's', x + 2, plotH + 4); g.fillStyle = 'rgba(255,255,255,0.18)'; g.fillRect(x, 0, 1, plotH); g.fillStyle = '#ddd';
      }
    });

    // ---- envelope strip
    const EW = SW, EH = 220, ex0 = MARGIN_L, ePlotW = EW - MARGIN_L;
    const envPNG = canvasPNG(EW, EH, (g) => {
      g.fillStyle = '#0b0b0f'; g.fillRect(0, 0, EW, EH);
      const mid = EH / 2;
      g.fillStyle = '#6fa8dc';
      const per = N / ePlotW;
      for (let x = 0; x < ePlotW; x++) {
        const a = Math.floor(x * per), b = Math.min(N, Math.floor((x + 1) * per));
        let mn = 1, mx = -1;
        for (let i = a; i < b; i += 3) { const v = 0.5 * (L[i] + R[i]); if (v < mn) mn = v; if (v > mx) mx = v; }
        g.fillRect(ex0 + x, mid - mx * mid, 1, Math.max(1, (mx - mn) * mid));
      }
      // LUFS line
      g.strokeStyle = '#f1c232'; g.lineWidth = 1.5; g.beginPath();
      for (let s = 0; s < secs; s++) {
        const v = Math.max(-60, summary.momentaryLUFSPerSecond[s]);
        const x = ex0 + (s + 0.5) / secs * ePlotW, y = EH - 8 - (v + 60) / 60 * (EH - 16);
        if (s === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
      g.stroke();
      g.fillStyle = '#ddd'; g.font = '11px monospace'; g.fillText('waveform (blue) + momentary LUFS (yellow, -60..0)', ex0 + 6, 12);
      g.fillText('0 dBFS', 4, 12); g.fillText('-6', 18, mid - mid * 0.5 + 4);
    });

    return { summary, spectrogramPNG: specPNG, envelopePNG: envPNG };
  };

  // 16-bit interleaved PCM chunk as base64 (for WAV export)
  window.__wavChunk = function (audio, startFrame, count) {
    const n = Math.max(0, Math.min(count, audio.length - startFrame));
    const ch = audio.channels.length;
    const out = new Int16Array(n * 2);
    const L = audio.channels[0], R = audio.channels[ch > 1 ? 1 : 0];
    for (let i = 0; i < n; i++) {
      out[2 * i] = Math.max(-1, Math.min(1, L[startFrame + i])) * 32767;
      out[2 * i + 1] = Math.max(-1, Math.min(1, R[startFrame + i])) * 32767;
    }
    const bytes = new Uint8Array(out.buffer);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  };
})();
