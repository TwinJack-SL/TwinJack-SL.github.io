// Plays a song so that every device is at the same place at the same moment.
import { clock, median } from './clock.js';
import { audio } from './audio.js';
import { files } from './store.js';

export const songs = {
  cache: new Map(), loading: new Map(), bad: new Set(),
  want: null, src: null, drift: 0, errs: [], startedAt: 0,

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
      const raw = this.actual(t) - this.expected(t);
      // Phone clocks report in coarse steps, so one reading can be off. Judge by the
      // middle of the last few readings, not the latest one.
      this.errs.push(raw); if (this.errs.length > 5) this.errs.shift();
      const err = this.drift = median(this.errs);
      if (t < this.anchor.T) return;
      const sinceStart = t - this.startedAt;
      // Only jump when far out, and never again straight after a jump: restarting in a
      // loop is what leaves a phone stuck "catching up" with no sound.
      if (Math.abs(err) > 0.35 || (Math.abs(err) > 0.09 && sinceStart > 2.5 && this.errs.length >= 3)) this.stop();
      else {
        // Lean the speed: at most 0.6 %, too little to hear.
        const rate = Math.abs(err) < 0.004 ? 1 : 1 - Math.max(-0.006, Math.min(0.006, err * 0.5));
        if (Math.abs(rate - this.anchor.rate) > 0.0004 || (rate === 1 && this.anchor.rate !== 1)) {
          const T = t + 0.02, pos = this.actual(T);
          this.src.n.playbackRate.setValueAtTime(rate, T);
          this.anchor = { T, pos, rate };
        }
        return;
      }
    }
    let T = t + 0.1, pos = this.expected(T);
    if (pos < 0) { T -= pos; pos = 0; }
    if (pos >= buf.duration) return;
    const n = c.createBufferSource(), g = c.createGain();
    n.buffer = buf; n.connect(g).connect(audio.out);
    g.gain.setValueAtTime(0, T); g.gain.linearRampToValueAtTime(1, T + 0.012);
    n.start(T, pos);
    this.src = { id: w.id, n, g }; this.anchor = { T, pos, rate: 1 }; this.startedAt = T; this.errs = []; this.drift = 0;
  }
};
