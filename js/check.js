// "Check this device": tests each part the app depends on, on the real phone, and
// writes a short report that can be copied and sent to whoever looks after the app.
import { audio, isIOS } from './audio.js';
import { peerOptions } from './net.js';
import { PEER_SERVER } from './config.js';

const log = [];
const t = () => new Date().toTimeString().slice(0, 8);
export const note = m => { log.push(`${t()} ${String(m).slice(0, 200)}`); if (log.length > 40) log.shift(); };
addEventListener('error', e => note(`error: ${e.message || e.type} (${String(e.filename || '').split('/').pop()}:${e.lineno || 0})`));
addEventListener('unhandledrejection', e => note(`failed: ${e.reason?.message || e.reason}`));

const wait = ms => new Promise(r => setTimeout(r, ms));

function beep() {
  const c = audio.ctx; if (!c) return;
  [0, 0.25].forEach((d, k) => {
    const o = c.createOscillator(), g = c.createGain(), T = c.currentTime + 0.05 + d;
    o.frequency.value = k ? 880 : 660; o.connect(g).connect(audio.out);
    g.gain.setValueAtTime(0.0001, T); g.gain.exponentialRampToValueAtTime(0.4, T + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, T + 0.2);
    o.start(T); o.stop(T + 0.22);
  });
}

async function server() {
  const s = PEER_SERVER || { host: '0.peerjs.com', port: 443, path: '/', secure: true };
  const url = `${s.secure === false ? 'http' : 'https'}://${s.host}:${s.port || 443}${s.path || '/'}`;
  const t0 = performance.now();
  try { const r = await fetch(url, { cache: 'no-store' }); return { ok: r.ok, ms: Math.round(performance.now() - t0) }; }
  catch (e) { return { ok: false, why: e.message }; }
}

// Asks every STUN/TURN server for a route and reports which kinds came back.
async function routes() {
  const { config } = await peerOptions();
  const found = { host: 0, srflx: 0, relay: 0 }, relays = new Set();
  let pc;
  try {
    pc = new RTCPeerConnection(config); pc.createDataChannel('check');
    pc.onicecandidate = e => {
      const c = e.candidate; if (!c?.candidate) return;
      const type = c.type || (c.candidate.match(/ typ (\w+)/) || [])[1];
      if (type in found) found[type]++;
      if (type === 'relay') relays.add((e.url || c.url || '').replace(/\?.*/, '') || 'a relay');
    };
    await pc.setLocalDescription(await pc.createOffer());
    for (let i = 0; i < 40 && pc.iceGatheringState !== 'complete'; i++) await wait(250);
  } catch (e) { return { error: e.message }; }
  finally { try { pc?.close(); } catch {} }
  return { ...found, relays: [...relays] };
}

export async function runCheck(show, room) {
  const lines = [], ok = '✓', bad = '✗', info = '•';
  const put = (mark, text) => { lines.push(`${mark} ${text}`); show(lines.join('\n')); };
  // Sound first, while this still counts as part of the tap.
  const unlocked = audio.unlock();
  const ver = (await caches?.keys?.().catch(() => []) || []).filter(k => k.startsWith('twinjack-')).join(', ') || 'not saved';
  put(info, `App ${ver} · ${isIOS ? 'iPhone/iPad' : /Android/.test(navigator.userAgent) ? 'Android' : 'computer'} · ${navigator.userAgent.match(/(Version|Chrome|Firefox|CriOS|EdgA?)\/[\d.]+/)?.[0] || ''}${matchMedia('(display-mode: standalone)').matches || navigator.standalone ? ' · home-screen app' : ''}`);
  const sound = await unlocked;
  put(sound ? ok : bad, sound ? `Sound works (${audio.ctx.sampleRate} Hz, ${Math.round(((audio.ctx.outputLatency || audio.ctx.baseLatency || 0) * 1000))} ms output delay). You should hear two beeps.` : 'Sound is blocked. Tap the check again, turn the volume up, and on iPhone turn off silent mode.');
  if (sound) beep();
  put(info, 'Checking the room server…');
  const s = await server(); lines.pop();
  put(s.ok ? ok : bad, s.ok ? `Room server answers (${s.ms} ms)` : `Can't reach the room server${s.why ? ` (${s.why})` : ''}. Check this phone's internet.`);
  put(info, 'Checking routes to other phones (up to 10 s)…');
  const r = await routes(); lines.pop();
  if (r.error) put(bad, `This browser can't make connections: ${r.error}`);
  else {
    put(r.host ? ok : info, r.host ? 'Same-Wi-Fi route: available' : 'Same-Wi-Fi route: none found');
    put(r.srflx ? ok : bad, r.srflx ? 'Internet route (STUN): works' : 'Internet route (STUN): blocked on this network');
    put(r.relay ? ok : bad, r.relay ? `Relay (TURN): works via ${r.relays.join(', ')}` : 'Relay (TURN): none of the relays answered');
    if (!r.relay && !r.srflx) put(info, 'This network only allows same-Wi-Fi connections. Put all phones on the same Wi-Fi or one phone’s hotspot.');
    else if (!r.relay) put(info, 'Phones on different networks (e.g. mobile data) may fail. Same Wi-Fi works best, or add your own relay (see README).');
  }
  const rs = room(); if (rs) put(info, rs);
  if (log.length) put(info, 'Recent problems:\n  ' + log.slice(-12).join('\n  '));
  else put(ok, 'No errors recorded');
  return lines.join('\n');
}
