// The audio output, plus the mapping between "audio time" and "wall time".
import { now, median } from './clock.js';

const ua = navigator.userAgent;
export const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1);

// Older iPhones mute web audio when the ring/silent switch is on. A silent media
// element playing alongside moves the page into the "playback" audio category.
let keeper;
function unmuteIOS() {
  if (keeper) return;
  const n = 4410, b = new ArrayBuffer(44 + n * 2), v = new DataView(b), w = (o, t) => [...t].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, 44100, true); v.setUint32(28, 88200, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
  keeper = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' })));
  keeper.loop = true; keeper.setAttribute('playsinline', ''); keeper.play().catch(() => { keeper = null; });
}

export const audio = {
  ctx: null, out: null,
  trim: 0,          // seconds my earphones run late (Bluetooth), set by the person
  heard: [], raw: [],

  // Must first be called from a tap.
  async unlock() {
    if (!this.ctx) {
      try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
      const AC = window.AudioContext || window.webkitAudioContext;
      // Use the phone's own sample rate. Forcing one (iPhones often run at 44.1 kHz)
      // makes some phones' audio clock run at the wrong speed, so songs never settle.
      try { this.ctx = new AC({ latencyHint: 'interactive' }); }
      catch { this.ctx = new AC(); }
      if (isIOS && !navigator.audioSession) unmuteIOS();
      this.out = this.ctx.createGain();
      this.out.connect(this.ctx.destination);
      this.setVolume(this.volume ?? 1);
      setInterval(() => this.measure(), 150);
    }
    if (isIOS && !navigator.audioSession && keeper?.paused) keeper.play().catch(() => {});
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
