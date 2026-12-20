// The same YouTube video in YouTube's own player on every device, kept in step.
import { now, clock } from './clock.js';

export function ytId(s) {
  s = String(s).trim();
  if (/^[\w-]{11}$/.test(s)) return s;
  const m = s.match(/https?:\/\/\S+/); if (!m) return null;
  try {
    const u = new URL(m[0]), h = u.hostname.replace(/^(www|m|music)\./, '');
    const id = h === 'youtu.be' ? u.pathname.slice(1, 12)
      : h === 'youtube.com' || h === 'youtube-nocookie.com' ? (u.searchParams.get('v') || u.pathname.match(/^\/(?:shorts|embed|live)\/([\w-]{11})/)?.[1]) : null;
    return /^[\w-]{11}$/.test(id || '') ? id : null;
  } catch { return null; }
}
// The playlist id in a link, e.g. youtube.com/playlist?list=PL… or watch?v=…&list=…
export function ytList(s) {
  const m = String(s).trim().match(/https?:\/\/\S+/); if (!m) return /^(PL|OL|UU|FL|LL|RD)[\w-]{10,}$/.test(String(s).trim()) ? String(s).trim() : null;
  try { const l = new URL(m[0]).searchParams.get('list'); return /^[\w-]{10,64}$/.test(l || '') ? l : null; } catch { return null; }
}

// The video ids in a playlist, read with a hidden YouTube player (no account or key needed).
export async function playlistIds(list) {
  await loadApi();
  const box = document.createElement('div'); box.style.cssText = 'position:fixed;left:-9999px;top:0;width:320px;height:180px;opacity:0;pointer-events:none';
  const el = document.createElement('div'); box.append(el); document.body.append(box);
  try {
    return await new Promise((res, rej) => {
      let p, tries = 0;
      const t = setTimeout(() => rej(new Error('slow')), 20000);
      const look = () => {
        const ids = p.getPlaylist?.();
        if (ids?.length) { clearTimeout(t); return res(ids.filter(id => /^[\w-]{11}$/.test(id))); }
        if (++tries > 60) { clearTimeout(t); rej(new Error('empty')); } else setTimeout(look, 250);
      };
      p = new window.YT.Player(el, {
        width: 320, height: 180, playerVars: { listType: 'playlist', list, playsinline: 1, origin: location.origin },
        events: { onReady: look, onError: () => { clearTimeout(t); rej(new Error('private')); } }
      });
    });
  } finally { setTimeout(() => box.remove(), 100); }
}

// A video's title, from YouTube's public oEmbed service.
export async function ytTitle(id) {
  const u = encodeURIComponent('https://www.youtube.com/watch?v=' + id);
  for (const src of ['https://www.youtube.com/oembed?format=json&url=' + u, 'https://noembed.com/embed?url=' + u]) {
    try {
      const r = await fetch(src, { signal: AbortSignal.timeout?.(6000) }); if (!r.ok) continue;
      const j = await r.json(); if (typeof j.title === 'string' && j.title) return { title: j.title.slice(0, 200), artist: String(j.author_name || '').slice(0, 120) };
    } catch {}
  }
  return null;
}
let api;
const loadApi = () => api ??= new Promise((res, rej) => {
  if (window.YT?.Player) return res();
  window.onYouTubeIframeAPIReady = res;
  const s = document.createElement('script'); s.src = 'https://www.youtube.com/iframe_api';
  s.onerror = () => { api = null; s.remove(); rej(new Error('offline')); };
  document.head.append(s);
});

export class YT {
  // hooks: {isHost, title(t,d), moved(pos), userToggle(playing), ended, error(msg), blocked(bool)}
  constructor(box, hooks) { this.box = box; this.h = hooks; this.want = null; this.marks = []; this.lead = 0.25; this.lastSeek = -9; this.cmdAt = -9; this.offs = 0; }
  async set(w) { // {id, playing, hold, pos, at}
    const newId = w.id !== this.want?.id; this.want = w; this.cmdAt = now(); this.offs = 0;
    if (!this.p) {
      if (this.making) return; this.making = true;
      try { await loadApi(); } catch { this.making = false; this.h.error('Can’t reach YouTube. Check this device’s internet.'); return; }
      if (this.dead) return;
      const el = document.createElement('div'); this.box.replaceChildren(el);
      this.loaded = this.want.id;
      this.p = new window.YT.Player(el, {
        videoId: this.want.id, width: '100%', height: '100%',
        playerVars: { playsinline: 1, rel: 0, origin: location.origin },
        events: {
          onReady: () => { this.ok = true; this.apply(true); },
          onStateChange: e => this.changed(e.data),
          onError: e => { this.h.error([101, 150].includes(e.data) ? 'The owner of this video doesn’t allow it outside YouTube. Skipping it.' : 'YouTube can’t play this video. Skipping it.'); this.h.failed?.(this.loaded); }
        }
      });
      this.iv = setInterval(() => this.tick(), 200);
      return;
    }
    if (this.ok) this.apply(newId);
  }
  target() { const w = this.want; return w.playing && !w.hold ? w.pos + (clock.hostNow() - w.at) : w.pos; }
  apply(fresh) {
    const w = this.want, p = this.p; this.cmdAt = now(); this.marks = [];
    if (this.loaded !== w.id) { this.loaded = w.id; fresh = true; w.playing ? p.loadVideoById(w.id, this.target()) : p.cueVideoById(w.id, w.pos); }
    const s = p.getPlayerState?.();
    if (w.playing && (this.h.isHost || !w.hold)) {
      if (fresh || s !== 1 || Math.abs(p.getCurrentTime() - this.target()) > 0.4) this.seek(this.target());
      p.playVideo(); this.playAsked = now();
    } else { if (s === 1 || s === 3) p.pauseVideo(); if (s !== 5 && s !== -1) p.seekTo(w.pos, true); }
  }
  seek(t) { this.lastSeek = now(); this.marks = []; this.p.seekTo(Math.max(0, t), true); }
  changed(s) {
    if (s === 1) {
      this.h.blocked(false);
      const t = this.p.getVideoData?.()?.title; if (t) this.h.title(t, this.p.getDuration());
    }
    if (s === 0 && this.h.isHost && this.want.playing) return this.h.ended();
    // Someone used YouTube's own play/pause button.
    if (document.hidden || now() - this.cmdAt < 1.5 || now() - this.lastSeek < 1.5) return;
    if (s === 2 && this.want.playing && !this.want.hold) this.h.userToggle(false);
    if (s === 1 && !this.want.playing) this.h.userToggle(true);
  }
  // YouTube reports its position in coarse steps; the freshest step is the truest.
  position() {
    const t = this.p.getCurrentTime(), n = now();
    if (t !== this.lastT) { this.lastT = t; this.marks.push(t - n); if (this.marks.length > 6) this.marks.shift(); }
    return this.marks.length >= 4 ? Math.max(...this.marks) + n : null;
  }
  tick() {
    if (!this.ok || !this.want) return;
    const w = this.want, s = this.p.getPlayerState();
    if (w.playing && (this.h.isHost || !w.hold) && s !== 1 && s !== 3 && now() - this.playAsked > 3) this.h.blocked(true);
    if (s !== 1 || !w.playing) { this.marks = []; return; }
    const pos = this.position(); if (pos === null) return;
    if (this.h.isHost) { // everyone follows the host's player
      if (w.hold || Math.abs(pos - this.target()) > 0.2) this.h.moved(pos);
      return;
    }
    if (w.hold) return;
    const err = this.err = pos - this.target();
    if (Math.abs(err) > 0.2 + this.offs * 0.1 && now() - this.lastSeek > 4) {
      // Learn how long a jump takes on this device, so the next one lands closer.
      if (this.jumped && Math.abs(err) < 2) this.lead = Math.max(0, Math.min(1.5, this.lead - err * 0.7));
      this.offs = Math.min(4, this.offs + 1); this.jumped = true;
      this.seek(this.target() + this.lead);
    } else if (Math.abs(err) < 0.2) this.jumped = false;
  }
  destroy() { this.dead = true; clearInterval(this.iv); try { this.p?.destroy(); } catch {} this.box.replaceChildren(); }
}
