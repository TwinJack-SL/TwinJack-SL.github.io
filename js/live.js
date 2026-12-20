// Movies and computer tabs: the sound is sent live, each piece stamped with the
// moment it must be heard. For movies the sound is read a little ahead and the
// picture held back by the same amount, so nobody hears it late.
import { clock, now, median } from './clock.js';
import { audio } from './audio.js';

const HEAD = 24;
export const MOVIE_LEAD = 0.5, TAB_LEAD = 0.15;

// ---------- listening ----------
export const listener = {
  gen: 0, anchor: null, live: new Set(), extra: 0, late: 0, played: 0,
  reset() {
    this.anchor = null; this.late = 0;
    for (const s of this.live) try { s.stop(); } catch {}
    this.live.clear();
  },
  stop(gen) { if (gen !== undefined) this.gen = Math.max(this.gen, gen); this.reset(); this.extra = 0; },
  play(ab) {
    if (!(ab instanceof ArrayBuffer) || ab.byteLength <= HEAD || !audio.ready || !clock.ready) return;
    const v = new DataView(ab), gen = v.getUint32(0), idx = v.getUint32(4), at = v.getFloat64(8), sr = v.getFloat32(16);
    if (gen < this.gen || !(sr >= 8000 && sr <= 192000) || !Number.isFinite(at)) return;
    if (gen > this.gen) { this.reset(); this.gen = gen; }
    const pcm = new Int16Array(ab, HEAD), frames = pcm.length >> 1, dur = frames / sr, c = audio.ctx;
    const want = audio.toAudio(clock.toLocal(at)) + this.extra;
    let fade = false, T = this.anchor ? this.anchor.T + (idx - this.anchor.idx) * dur : want;
    if (!this.anchor || Math.abs(want - T) > 0.015) {
      T = Math.round(want * c.sampleRate) / c.sampleRate; this.anchor = { idx, T }; fade = true;
    }
    if (T < c.currentTime + 0.004) {
      // Arrived too late for this device. If it keeps happening, wait a bit longer.
      this.gap = true;
      if (++this.late >= 4) { this.late = 0; this.extra = Math.min(0.8, this.extra + 0.04); this.anchor = null; }
      return;
    }
    const b = c.createBuffer(2, frames, sr), L = b.getChannelData(0), R = b.getChannelData(1);
    for (let i = 0; i < frames; i++) { L[i] = pcm[i * 2] / 32768; R[i] = pcm[i * 2 + 1] / 32768; }
    if (fade || this.gap) { for (let i = 0; i < 144; i++) { L[i] *= i / 144; R[i] *= i / 144; } this.gap = false; }
    const n = c.createBufferSource(); n.buffer = b; n.connect(audio.out); n.start(T);
    this.live.add(n); n.onended = () => this.live.delete(n); this.played++;
  }
};

// ---------- sharing ----------
let gen = Date.now() % 1e9 | 0;
let moduleReady;
async function tap(input, lead, emit) {
  const c = audio.ctx;
  await (moduleReady ??= c.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url)));
  const node = new AudioWorkletNode(c, 'capture', { numberOfInputs: 1, numberOfOutputs: 1, channelCount: 2, channelCountMode: 'explicit' });
  const mute = c.createGain(); mute.gain.value = 0;
  input.connect(node); node.connect(mute).connect(c.destination);
  const t = { on: false, gen: 0, idx: 0,
    start() { this.gen = ++gen; this.idx = 0; this.on = true; },
    stop() { this.on = false; gen++; return gen; },
    free() { this.on = false; node.port.onmessage = null; try { input.disconnect(); node.disconnect(); mute.disconnect(); } catch {} } };
  node.port.onmessage = e => {
    if (!t.on) return;
    const { start, pcm } = e.data, out = new ArrayBuffer(HEAD + pcm.byteLength), v = new DataView(out);
    v.setUint32(0, t.gen); v.setUint32(4, t.idx++);
    v.setFloat64(8, clock.toHost(audio.graphToWall(start / c.sampleRate)) + lead);
    v.setFloat32(16, c.sampleRate);
    new Uint8Array(out, HEAD).set(new Uint8Array(pcm));
    emit(out);
  };
  return t;
}

export class Movie {
  constructor(file, video, hooks) {
    this.h = hooks; this.video = video; this.url = URL.createObjectURL(file);
    this.sound = new Audio(); this.sound.preload = 'auto'; this.sound.playsInline = true;
    this.playing = false; this.lag = [];
  }
  async open() {
    const ready = el => new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error('slow')), 20000);
      el.onloadedmetadata = () => { clearTimeout(t); res(); };
      el.onerror = () => { clearTimeout(t); rej(new Error('format')); };
      el.src = this.url; el.load?.();
    });
    this.video.muted = true;
    await Promise.all([ready(this.sound), ready(this.video)]);
    this.dur = this.sound.duration;
    this.node = audio.ctx.createMediaElementSource(this.sound);
    this.tap = await tap(this.node, MOVIE_LEAD, b => this.h.emit(b));
    this.sound.onended = () => setTimeout(() => this.playing && this.h.ended(), MOVIE_LEAD * 1000);
    this.iv = setInterval(() => this.follow(), 100);
  }
  // What people are seeing and hearing right now.
  get pos() { return this.playing ? Math.max(this.from, this.sound.currentTime - MOVIE_LEAD) : this.video.currentTime; }
  async play() {
    if (this.playing) return;
    this.from = this.video.currentTime; this.sound.currentTime = this.from; this.lag = [];
    // Sent first, so the opening moment isn't lost while the player spins up.
    this.tap.start(); this.playing = true;
    try { await this.sound.play(); } catch (e) { this.playing = false; this.tap.stop(); throw e; }
  }
  pause() {
    if (!this.playing) return this.tap?.stop();
    const p = this.pos; this.playing = false; const g = this.tap.stop();
    this.sound.pause(); this.video.pause(); this.video.currentTime = p; return g;
  }
  async seek(p) {
    const was = this.playing, g = this.pause();
    this.video.currentTime = Math.max(0, Math.min(this.dur - 0.5, p));
    this.h.flush(g);
    if (was) await this.play();
  }
  // Keep the (silent) picture exactly MOVIE_LEAD behind the sound being read.
  follow() {
    if (!this.playing) return;
    this.lag.push(this.sound.currentTime - now()); if (this.lag.length > 9) this.lag.shift();
    const goal = median(this.lag) + now() - MOVIE_LEAD, v = this.video;
    if (goal < this.from) return;
    if (v.paused && !v.ended) { v.play().catch(() => {}); }
    const err = v.currentTime - goal; this.err = err;
    if (Math.abs(err) > 0.4) { v.currentTime = goal + 0.05; v.playbackRate = 1; }
    else v.playbackRate = Math.abs(err) < 0.02 ? 1 : 1 - Math.max(-0.12, Math.min(0.12, err * 0.6));
  }
  close() {
    clearInterval(this.iv); this.playing = false; this.tap?.stop(); this.tap?.free(); this.sound.onended = null;
    this.sound.pause(); this.sound.removeAttribute('src');
    this.video.pause(); this.video.removeAttribute('src'); this.video.load(); URL.revokeObjectURL(this.url);
  }
}

export const canShareTab = () => !!navigator.mediaDevices?.getDisplayMedia && !/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
export class Tab {
  constructor(hooks) { this.h = hooks; }
  async open() {
    const s = this.stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, systemAudio: 'include' });
    if (!s.getAudioTracks().length) { s.getTracks().forEach(t => t.stop()); throw new Error('noaudio'); }
    s.getVideoTracks()[0].onended = s.getAudioTracks()[0].onended = () => this.h.ended();
    this.node = audio.ctx.createMediaStreamSource(new MediaStream(s.getAudioTracks()));
    this.tap = await tap(this.node, TAB_LEAD, b => this.h.emit(b));
    this.tap.start();
  }
  close() { const g = this.tap?.stop(); this.tap?.free(); this.stream?.getTracks().forEach(t => { t.onended = null; t.stop(); }); return g; }
}
