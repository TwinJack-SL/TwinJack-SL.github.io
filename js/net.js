// Rooms. One host, everyone else connects to it directly (WebRTC, encrypted).
import { PEER_SERVER, ICE_SERVERS, TURN_CREDENTIALS_URL, MAX_DEVICES } from './config.js';
import { now } from './clock.js';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LEN = 6;
export const newCode = () => [...crypto.getRandomValues(new Uint32Array(CODE_LEN))].map(n => ALPHABET[n % ALPHABET.length]).join('');
export const cleanCode = s => [...String(s).toUpperCase()].filter(c => ALPHABET.includes(c)).join('').slice(0, CODE_LEN);
const peerId = code => 'twinjack-v1-' + code;

// Routes between devices. STUN finds a direct path; when a phone is on mobile data
// or on Wi-Fi that keeps devices apart, a TURN relay carries the (encrypted) traffic.
const DEFAULT_ICE = [
  { urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] },
  { urls: ['turn:eu-0.turn.peerjs.com:3478', 'turn:us-0.turn.peerjs.com:3478'], username: 'peerjs', credential: 'peerjsp' },
  { urls: ['turn:openrelay.metered.ca:80', 'turn:openrelay.metered.ca:443', 'turns:openrelay.metered.ca:443?transport=tcp'], username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: ['turn:freeturn.net:3478', 'turns:freeturn.tel:5349'], username: 'free', credential: 'free' }
];
let extraIce = null;
async function turnFromUrl() {
  if (!TURN_CREDENTIALS_URL || extraIce) return extraIce;
  try {
    const r = await fetch(TURN_CREDENTIALS_URL, { signal: AbortSignal.timeout?.(4000) });
    const l = await r.json(); if (Array.isArray(l)) extraIce = l.slice(0, 4);
  } catch {}
  return extraIce;
}
export const peerOptions = async () => {
  const own = await turnFromUrl();
  const ice = [...(own || []), ...(ICE_SERVERS || DEFAULT_ICE)];
  return { debug: 0, ...(PEER_SERVER || {}), config: { iceServers: ice } };
};

const CHUNK = 16 * 1024, HIGH = 512 * 1024;

// One connected device.
class Link {
  constructor(conn, h) {
    this.conn = conn; this.h = h; this.alive = now(); this.queue = []; this.sending = false; this.incoming = null; this.closed = false;
    const pc = conn.peerConnection;
    this.fileCh = pc.createDataChannel('file', { negotiated: true, id: 100 });
    this.pcmCh = pc.createDataChannel('pcm', { negotiated: true, id: 101, ordered: false, maxPacketLifeTime: 400 });
    this.fileCh.binaryType = this.pcmCh.binaryType = 'arraybuffer';
    this.fileCh.bufferedAmountLowThreshold = HIGH / 4;
    this.fileCh.onmessage = e => this.onFile(e.data);
    this.pcmCh.onmessage = e => h.pcm?.(this, e.data);
    conn.on('data', d => {
      this.alive = now();
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m && typeof m.t === 'string') h.message(this, m);
    });
    conn.on('close', () => this.close());
    conn.on('error', () => this.close());
  }
  // 'direct' or 'relay', to show how this device is connected.
  async route() {
    try {
      const st = await this.conn.peerConnection.getStats(); let pair, local;
      st.forEach(r => { if (r.type === 'transport' && r.selectedCandidatePairId) pair = st.get(r.selectedCandidatePairId); });
      if (!pair) st.forEach(r => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') pair ??= r; });
      if (pair) local = st.get(pair.localCandidateId);
      return local ? (local.candidateType === 'relay' ? 'relay' : 'direct') : '';
    } catch { return ''; }
  }
  send(m) { try { if (this.conn.open) this.conn.send(JSON.stringify(m)); } catch {} }
  pcm(buf) { try { if (this.pcmCh.readyState === 'open' && this.pcmCh.bufferedAmount < 256 * 1024) this.pcmCh.send(buf); } catch {} }
  close() { if (this.closed) return; this.closed = true; try { this.conn.close(); } catch {} this.h.closed(this); }

  sendFile(id, blob) { if (!this.queue.some(q => q.id === id)) { this.queue.push({ id, blob }); this.pump(); } }
  async pump() {
    if (this.sending) return; this.sending = true;
    const ch = this.fileCh;
    try {
      while (this.queue.length && !this.closed) {
        const { id, blob } = this.queue[0];
        while (ch.readyState === 'connecting') await new Promise(r => setTimeout(r, 50));
        ch.send(JSON.stringify({ id, size: blob.size, type: blob.type }));
        for (let p = 0; p < blob.size; p += CHUNK * 16) {
          const part = await blob.slice(p, p + CHUNK * 16).arrayBuffer();
          for (let i = 0; i < part.byteLength; i += CHUNK) {
            if (ch.bufferedAmount > HIGH) await new Promise(r => {
              const go = () => { clearInterval(iv); ch.removeEventListener('bufferedamountlow', go); r(); };
              const iv = setInterval(() => { if (ch.readyState !== 'open' || ch.bufferedAmount < HIGH / 4) go(); }, 250);
              ch.addEventListener('bufferedamountlow', go);
            });
            ch.send(part.slice(i, i + CHUNK));
          }
        }
        this.queue.shift();
      }
    } catch { this.queue = []; }
    this.sending = false;
  }
  onFile(d) {
    this.alive = now();
    if (typeof d === 'string') {
      let m; try { m = JSON.parse(d); } catch { return; }
      this.incoming = this.h.acceptFile(this, m) ? { ...m, got: 0, parts: [] } : null;
      return;
    }
    const f = this.incoming; if (!f) return;
    f.parts.push(d); f.got += d.byteLength;
    this.h.progress?.(this, f.id, f.got / f.size);
    if (f.got >= f.size) {
      this.incoming = null;
      this.h.file(this, f.id, new Blob(f.parts, { type: /^audio\/[\w.+-]+$/.test(f.type) ? f.type : 'audio/mpeg' }));
    }
  }
}

const ERR = {
  'browser-incompatible': 'This browser can’t connect devices. Use Safari on iPhone or Chrome on Android.',
  'peer-unavailable': 'No room with that code. Check the code, and that the other device still has the room open.',
  'network': 'Can’t reach the internet. A connection is needed to find the room.',
  'ice-failed': 'Found the room, but the phones couldn’t reach each other. Press the button below: the browser will ask to use the microphone, which lets it share this phone’s Wi-Fi address (nothing is recorded).',
  'timeout': 'Found the room, but the connection didn’t finish. Keep the other phone’s screen on, then press the button below. The browser will ask to use the microphone, which lets it share this phone’s Wi-Fi address (nothing is recorded).',
};
export const explain = e => ERR[e?.type] || (['server-error', 'socket-error', 'socket-closed'].includes(e?.type)
  ? 'The service that introduces devices isn’t answering. Try again in a minute.' : 'Couldn’t connect the devices. Put them on the same Wi-Fi and try again.');

export class Room {
  constructor(handlers) { this.h = handlers; this.links = new Set(); this.ended = false; }

  async host(code, tries = 0) {
    this.isHost = true; this.code = code;
    const o = await peerOptions();
    return new Promise((res, rej) => {
      const p = this.peer = new Peer(peerId(code), o);
      let opened = false;
      p.on('open', () => { opened = true; res(); });
      p.on('connection', conn => conn.on('open', () => {
        if (this.links.size >= MAX_DEVICES - 1) {
          try { conn.send(JSON.stringify({ t: 'full' })); } catch {}
          setTimeout(() => conn.close(), 500); return;
        }
        this.links.add(new Link(conn, this.h));
      }));
      p.on('disconnected', () => { if (!this.ended && !p.destroyed) setTimeout(() => { try { if (!this.ended) p.reconnect(); } catch {} }, 2000); });
      p.on('error', e => {
        if (opened) return;
        p.destroy();
        // After a reload the server may still hold the old registration for a moment.
        if (e.type === 'unavailable-id' && tries < 6 && !this.ended) setTimeout(() => this.host(code, tries + 1).then(res, rej), 2500);
        else rej(e);
      });
    });
  }

  async join(code) {
    this.isHost = false; this.code = code;
    const o = await peerOptions();
    return new Promise((res, rej) => {
      const p = this.peer = new Peer(o);
      let done = false;
      const fail = e => { if (done) return; done = true; clearTimeout(t); p.destroy(); rej(e); };
      const t = setTimeout(() => fail({ type: 'timeout' }), 30000);
      p.on('error', fail);
      p.on('open', () => {
        const conn = p.connect(peerId(code), { serialization: 'raw', reliable: true });
        conn.on('error', fail);
        // Relays can take a while to answer: give up only when every route has failed.
        conn.on('iceStateChanged', s => { if (s === 'failed') fail({ type: 'ice-failed' }); });
        conn.on('open', () => {
          if (done) return; done = true; clearTimeout(t);
          const l = new Link(conn, this.h); this.links.add(l); res(l);
        });
      });
    });
  }
  all(m) { for (const l of this.links) l.send(m); }
  end() { this.ended = true; for (const l of [...this.links]) { l.closed = true; try { l.conn.close(); } catch {} } this.links.clear(); this.peer?.destroy(); }
}
