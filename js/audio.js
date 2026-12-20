// The audio output, plus the mapping between "audio time" and "wall time".
import { now, median } from './clock.js';

export const audio = {
  ctx: null, out: null,
  trim: 0,          // seconds my earphones run late (Bluetooth), set by the person
  heard: [], raw: [],

  // Must first be called from a tap.
  async unlock() {
    if (!this.ctx) {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      const AC = window.AudioContext || window.webkitAudioContext;
      try { this.ctx = new AC({ sampleRate: 48000, latencyHint: 'interactive' }); }
      catch { this.ctx = new AC(); }
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
      this.setVolume(this.volume ?? 1);
      setInterval(() => this.measure(), 150);
    }
    if (this.ctx.state !== 'running') {
      await Promise.race([this.ctx.resume().catch(() => {}), new Promise(r => setTimeout(r, 1500))]);
      this.remeasure();
    }
    return this.ctx.state === 'running';
  },
  get running() { return this.ctx?.state === 'running'; },
  get ready() { return this.running && this.heard.length >= 5; },
  volume: 1,
  setVolume(v) { this.volume = v; if (this.out) this.out.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02); },

  remeasure() { this.heard = []; this.raw = []; for (let i = 0; i < 5; i++) setTimeout(() => this.measure(), i * 25); },
  measure() {
    if (!this.running) return;
    const a = now() - this.ctx.currentTime;
    let h = a + (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    try {
      const ts = this.ctx.getOutputTimestamp();
      if (ts.contextTime > 0 && ts.performanceTime > 0) {
        const d = ts.performanceTime / 1000 - ts.contextTime;
        if (d > a - 0.03 && d < a + 1) h = d;
      }
    } catch {}
    this.heard.push(h); this.raw.push(a);
    if (this.heard.length > 25) { this.heard.shift(); this.raw.shift(); }
  },
  // A sample scheduled at audio time T reaches the ear at wall time T + heardOffset.
  get heardOffset() { return median(this.heard) + this.trim; },
  toAudio(wall) { return wall - this.heardOffset; },
  toWall(t) { return t + this.heardOffset; },
  // Wall time at which audio time T passes through the graph (no output delay).
  graphToWall(t) { return t + median(this.raw); }
};

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && audio.ctx) { audio.ctx.resume?.().catch(() => {}); audio.remeasure(); }
});
