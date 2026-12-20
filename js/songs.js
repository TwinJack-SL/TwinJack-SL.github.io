// Plays a song so that every device is at the same place at the same moment.
import { clock } from './clock.js';
import { audio } from './audio.js';
import { files } from './store.js';

export const songs = {
  cache: new Map(), loading: new Map(), bad: new Set(),
  want: null, src: null, drift: 0,

  async load(id) {
    if (this.cache.has(id)) return this.cache.get(id);
    if (this.bad.has(id) || !audio.ctx) return null;
    if (this.loading.has(id)) return this.loading.get(id);
    const p = (async () => {
      const blob = await files.get(id); if (!blob) return null;
      try {
        const buf = await audio.ctx.decodeAudioData(await blob.arrayBuffer());
        this.cache.set(id, buf); return buf;
      } catch { this.bad.add(id); return null; }
    })().finally(() => this.loading.delete(id));
    this.loading.set(id, p); return p;
  },
  keepOnly(ids) { for (const k of this.cache.keys()) if (!ids.includes(k)) this.cache.delete(k); },

  // want = {id, pos, at} : position `pos` is heard when the host clock says `at`
  set(want) {
    const same = want && this.want && want.id === this.want.id && Math.abs((want.pos - want.at) - (this.want.pos - this.want.at)) < 0.001;
    this.want = want;
    if (!want) return this.stop();
    if (!same) this.stop();
    this.tick();
  },
  // Song position that should leave the graph at audio time T.
  expected(T) { return this.want.pos + (clock.toHost(audio.toWall(T)) - this.want.at); },
  actual(T) { return this.anchor.pos + (T - this.anchor.T) * this.anchor.rate; },

  stop(when) {
    const s = this.src; if (!s) return; this.src = null;
    const t = when ?? audio.ctx.currentTime;
    try { s.g.gain.setTargetAtTime(0, t, 0.006); s.n.stop(t + 0.05); } catch {}
  },
  tick() {
    const w = this.want;
    if (!w || !audio.ready || !clock.ready) return;
    const buf = this.cache.get(w.id);
    if (!buf) { this.load(w.id).then(b => { if (b && this.want?.id === w.id) this.tick(); }); return; }
    const c = audio.ctx, t = c.currentTime;
    if (this.src && this.src.id === w.id) {
      const err = this.actual(t) - this.expected(t);
      this.drift = err;
      if (t < this.anchor.T) { if (Math.abs(err) > 0.02) this.stop(); else return; }
      else if (Math.abs(err) > 0.05) this.stop();
      else {
        // Small drift: lean the speed by at most 0.4 %, too little to hear.
        const rate = Math.abs(err) < 0.002 ? 1 : 1 - Math.max(-0.004, Math.min(0.004, err * 0.4));
        if (rate !== this.anchor.rate) {
          const T = t + 0.02, pos = this.actual(T);
          this.src.n.playbackRate.setValueAtTime(rate, T);
          this.anchor = { T, pos, rate };
        }
        return;
      }
    }
    let T = t + 0.08, pos = this.expected(T);
    if (pos < 0) { T -= pos; pos = 0; }
    if (pos >= buf.duration) return;
    const n = c.createBufferSource(), g = c.createGain();
    n.buffer = buf; n.connect(g).connect(audio.out);
    g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(1, T + 0.012);
    n.start(T, pos);
    this.src = { id: w.id, n, g }; this.anchor = { T, pos, rate: 1 };
  }
};
