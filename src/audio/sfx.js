// THE EYE - SFX layer (the engine loads this file: `import('./sfx.js')` -> SfxLayer).
// A thin composite: it drives two independent sub-layers that share the Layer interface
//   AmbientSfx (./sfx_amb.js)  wind, rain, insects, birds, bells, siren, foley, drips ...   (ambient sound design)
//   StormSfx   (./sfx_storm.js) thunder, tornado roar, debris, the huge strike              (storm sound design; optional)
// Every call into a sub-layer is wrapped in try/catch, so one failing (or missing) sub-layer can never silence the other.

const SUBS = [
  { key: 'amb', url: './sfx_amb.js', cls: 'AmbientSfx' },
  { key: 'storm', url: './sfx_storm.js', cls: 'StormSfx' },
];

export class SfxLayer {
  constructor(engine) { this.e = engine; this.subs = []; this._warned = new Set(); }

  async init() {
    const e = this.e, progress = e.progress, n = SUBS.length;
    let only = null;                                              // stems / solo for QA: ?sfxsub=amb|storm
    try { only = new URLSearchParams(location.search).get('sfxsub'); } catch (err) { only = null; }
    for (let i = 0; i < n; i++) {
      const d = SUBS[i];
      if (only && only !== d.key) continue;
      let Cls = null;
      try {
        const m = await import(d.url);
        Cls = m[d.cls];
      } catch (err) {
        const msg = String(err && err.message);
        const missing = /Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module|404/i.test(msg);
        if (!missing) this._warn(d.key + '.import', err);          // a missing sub-layer is fine (skipped quietly)
        continue;
      }
      if (typeof Cls !== 'function') continue;
      // give each sub-layer its own slice of the loading bar (they both call engine.progress(0..1))
      if (typeof progress === 'function') e.progress = (f, label) => progress((i + Math.max(0, Math.min(1, f))) / n, label);
      try {
        const L = new Cls(e);
        if (typeof L.init === 'function') await L.init();
        this.subs.push({ key: d.key, L });
      } catch (err) { this._warn(d.key + '.init', err); }
      finally { if (typeof progress === 'function') e.progress = progress; }
    }
  }

  _each(method, ...args) {
    for (const s of this.subs) {
      try { if (typeof s.L[method] === 'function') s.L[method](...args); } catch (err) { this._warn(s.key + '.' + method, err); }
    }
  }
  start(tFilm) { this._each('start', tFilm); }
  stop() { this._each('stop'); }
  schedule(tFrom, tTo) { this._each('schedule', tFrom, tTo); }
  control(state, tFilm) { this._each('control', state, tFilm); }

  _warn(what, err) {
    if (this._warned.has(what)) return;
    this._warned.add(what);
    console.warn('[sfx] ' + what + ':', (err && (err.stack || err.message)) || err);
  }
}
