// Master clock. Film time advances with the wall clock, or follows the audio clock when audio is running
// (so picture and sound can never drift apart, even if frames are dropped or the tab is throttled).
export class Clock {
  constructor(duration) {
    this.duration = duration;
    this.t = 0;
    this.playing = false;
    this._wall = 0;       // performance.now() at last update
    this.audio = null;    // object with filmTime() and running flag
    this.rate = 1;
    this.ended = false;
  }
  attachAudio(a) { this.audio = a; }
  play() { if (!this.playing) { this.playing = true; this._wall = performance.now(); } }
  pause() { this.playing = false; }
  seek(t) { this.t = Math.max(0, Math.min(this.duration, t)); this._wall = performance.now(); this.ended = false; }
  /** advance and return {t, dt} */
  tick() {
    const now = performance.now();
    let dt = 0;
    if (this.playing) {
      const prev = this.t;
      if (this.audio && this.audio.running) {
        this.t = Math.min(this.duration, this.audio.filmTime());
      } else {
        this.t = Math.min(this.duration, this.t + ((now - this._wall) / 1000) * this.rate);
      }
      dt = Math.max(0, this.t - prev);
      if (this.t >= this.duration) { this.playing = false; this.ended = true; }
    }
    this._wall = now;
    return { t: this.t, dt };
  }
}
