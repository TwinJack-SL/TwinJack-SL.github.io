// Shared clock. Every device works out how far its own clock is from the host's.
export const now = () => performance.now() / 1000; // seconds

export const median = a => {
  if (!a.length) return 0;
  const s = [...a].sort((x, y) => x - y), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

export class SharedClock {
  constructor() { this.reset(); }
  reset() { this.samples = []; this.odd = 0; this.offset = 0; this.error = Infinity; this.isHost = false; }
  beHost() { this.reset(); this.isHost = true; this.error = 0; }
  get ready() { return this.isHost || this.samples.length >= 5; }
  // t0: we sent, h: host clock when it answered, t1: we received
  add(t0, h, t1) {
    const rtt = t1 - t0;
    if (!(rtt >= 0 && rtt < 3) || !Number.isFinite(h)) return;
    // The other clock jumped (a phone woke from sleep): start measuring afresh.
    if (this.ready && Math.abs(h - (t0 + t1) / 2 - this.offset) > rtt / 2 + this.error + 0.03) {
      if (++this.odd >= 3) { this.samples = []; this.odd = 0; } else return;
    } else this.odd = 0;
    this.samples.push({ off: h - (t0 + t1) / 2, rtt, at: t1 });
    this.samples = this.samples.filter(s => t1 - s.at < 45);
    // The quickest round trips carry the least uncertainty.
    const best = [...this.samples].sort((a, b) => a.rtt - b.rtt).slice(0, 5);
    this.offset = median(best.map(s => s.off));
    this.error = best[0].rtt / 2;
  }
  hostNow() { return now() + this.offset; }
  toLocal(h) { return h - this.offset; }
  toHost(l) { return l + this.offset; }
}
export const clock = new SharedClock();
