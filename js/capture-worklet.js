// Cuts the movie's (or tab's) sound into small numbered pieces.
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.N = 2048; this.buf = new Int16Array(this.N * 2); this.n = 0; this.start = 0; }
  process(inputs) {
    const i = inputs[0], L = i?.[0], R = i?.[1] || L, len = L ? L.length : 128;
    for (let k = 0; k < len; k++) {
      if (this.n === 0) this.start = currentFrame + k;
      const l = L ? L[k] : 0, r = R ? R[k] : 0;
      this.buf[this.n * 2] = Math.max(-1, Math.min(1, l)) * 32767;
      this.buf[this.n * 2 + 1] = Math.max(-1, Math.min(1, r)) * 32767;
      if (++this.n === this.N) {
        this.port.postMessage({ start: this.start, pcm: this.buf.buffer }, [this.buf.buffer]);
        this.buf = new Int16Array(this.N * 2); this.n = 0;
      }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
