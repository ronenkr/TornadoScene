// DOM overlay: loading screen / begin button, cinematic captions, scrubber, key hints.
export class Overlay {
  constructor() {
    this.el = {
      intro: document.getElementById('intro'),
      bar: document.getElementById('introBar'),
      status: document.getElementById('introStatus'),
      begin: document.getElementById('beginBtn'),
      hint: document.getElementById('introHint'),
      captions: document.getElementById('captions'),
      hud: document.getElementById('hud'),
      scrub: document.getElementById('scrub'),
      scrubFill: document.getElementById('scrubFill'),
      time: document.getElementById('timeLabel'),
      debug: document.getElementById('debug'),
      toast: document.getElementById('toast'),
    };
    this._cap = new Map();
    this._hideT = 0;
    this._toastT = 0;
  }
  setProgress(f, label) {
    this.el.bar.style.transform = `scaleX(${Math.max(0.02, Math.min(1, f))})`;
    if (label) this.el.status.textContent = label;
  }
  ready(onBegin, gpuNote = '') {
    this.el.bar.style.transform = 'scaleX(1)';
    this.el.status.textContent = gpuNote || '';
    this.el.begin.classList.add('show');
    this.el.hint.classList.add('show');
    const go = () => { this.el.begin.removeEventListener('click', go); onBegin(); };
    this.el.begin.addEventListener('click', go);
    this._go = go;
  }
  hideIntro() {
    this.el.intro.classList.add('gone');
    setTimeout(() => { this.el.intro.style.display = 'none'; }, 2000);
  }
  failed(msg) {
    this.el.status.textContent = 'Something went wrong: ' + msg;
    this.el.status.style.color = '#e88';
  }
  toast(text) {
    const t = this.el.toast; t.textContent = text; t.classList.add('show'); this._toastT = performance.now();
    clearTimeout(this._toastTimer); this._toastTimer = setTimeout(() => t.classList.remove('show'), 1800);
  }
  /** captions: [{id,text,alpha}] */
  updateCaptions(caps) {
    const seen = new Set();
    for (const c of caps) {
      seen.add(c.id);
      let n = this._cap.get(c.id);
      if (!n) {
        n = document.createElement('div'); n.className = 'cap cap-' + c.id; n.textContent = c.text;
        this.el.captions.appendChild(n); this._cap.set(c.id, n);
      }
      n.style.opacity = c.alpha.toFixed(3);
    }
    for (const [id, n] of this._cap) if (!seen.has(id)) { n.remove(); this._cap.delete(id); }
  }
  updateScrub(t, dur) {
    this.el.scrubFill.style.transform = `scaleX(${(t / dur).toFixed(5)})`;
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    this.el.time.textContent = `${m}:${String(s).padStart(2, '0')}`;
  }
  poke() { this._hideT = performance.now(); this.el.hud.classList.add('show'); }
  tickHud() { if (this.el.hud.classList.contains('show') && performance.now() - this._hideT > 2600) this.el.hud.classList.remove('show'); }
  setDebug(text) { this.el.debug.textContent = text; }
}
