import { clock, now } from './clock.js';
import { audio } from './audio.js';
import { files, meta, hashOf } from './store.js';
import { readTags, durationOf } from './tags.js';
import { Room, newCode, cleanCode, CODE_LEN, explain } from './net.js';
import { songs } from './songs.js';
import { listener, Movie, Tab, canShareTab, MOVIE_LEAD } from './live.js';
import { YT, ytId, ytList, playlistIds, ytTitle } from './youtube.js';
import { MAX_SONG_MB, MAX_SONG_MINUTES, MAX_ITEMS } from './config.js';
import qrcode from '../vendor/qrcode.js';
import { runCheck, note } from './check.js';

const $ = id => document.getElementById(id);
const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };
const icon = n => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), u = document.createElementNS(s.namespaceURI, 'use'); u.setAttribute('href', '#i-' + n); s.append(u); return s; };
const mmss = s => { s = Math.max(0, Math.floor(s || 0)); const h = s / 3600 | 0, m = (s / 60 | 0) % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s % 60).padStart(2, '0'); };
const ls = { get(k) { try { return localStorage.getItem('tj.' + k); } catch { return null; } }, set(k, v) { try { v === null ? localStorage.removeItem('tj.' + k) : localStorage.setItem('tj.' + k, v); } catch {} } };
let toastT; const toast = m => { note(m); const t = $('toast'); t.textContent = m; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 4200); };

const myId = ls.get('id') || [...crypto.getRandomValues(new Uint8Array(8))].map(b => b.toString(16).padStart(2, '0')).join(''); ls.set('id', myId);
const ua = navigator.userAgent, isIOS = /iPhone|iPad|iPod/.test(ua) || (/Mac/.test(ua) && navigator.maxTouchPoints > 1);
const kindOfPhone = isIOS ? 'iPhone' : /Android/.test(ua) ? 'Android' : 'Computer';

// ---------------- shared room state (the host owns it) ----------------
const blank = () => ({ kind: null, item: null, owner: null, title: '', artist: '', dur: 0, playing: false, wait: false, pos: 0, at: 0, repeat: true, open: true });
let S = blank(), items = [], devices = [], room = null, host = false, left = true;
let route = '', movieSince = 0, updateReady = false;
let movie = null, tab = null, yt = null, pending = 0, upstream = null, fetching = null, progress = {}, seeking = false, reconnecting = false;
const peers = new Map(); // host only: link -> {id,name,ready,audio,drift,prog,seen}

const item = id => items.find(i => i.id === id);
const posNow = () => {
  if (movie) return movie.pos;
  const p = S.playing && !S.wait ? S.pos + (clock.hostNow() - S.at) : S.pos;
  return Math.max(0, S.dur ? Math.min(S.dur, p) : p);
};

// Everything arriving from another device is checked before it is used.
const str = (v, n) => typeof v === 'string' ? v.slice(0, n) : '';
const num = v => Number.isFinite(v) ? v : 0;
const cleanItem = i => {
  if (!i || typeof i !== 'object') return null;
  const base = { title: str(i.title, 200) || 'Untitled', artist: str(i.artist, 120), dur: Math.max(0, Math.min(86400, num(i.dur))), ok: !!i.ok };
  if (i.kind === 'yt' && /^[\w-]{11}$/.test(i.id)) return { ...base, id: i.id, kind: 'yt', ok: true };
  if (i.kind === 'song' && /^[0-9a-f]{64}$/.test(i.id) && i.size > 0 && i.size <= MAX_SONG_MB * 1048576) return { ...base, id: i.id, kind: 'song', size: i.size };
  return null;
};

// ---------------- host ----------------
function commit(patch) { Object.assign(S, patch); room?.all({ t: 'state', s: S }); apply(); }
function saveList() { if (host) meta.set('list', items.filter(i => i.ok).map(({ from, ...i }) => i)); }
function listChanged() { room?.all({ t: 'list', items: items.map(({ from, ...i }) => i) }); saveList(); drawList(); fetchSongs(); fillTitles(); }
// YouTube titles are looked up in the background, so a long playlist shows real names.
const titled = new Set(); let titling = false;
async function fillTitles() {
  if (!host || titling) return; titling = true; let n = 0;
  try {
    for (const i of items) {
      if (left || !host) break;
      if (i.kind !== 'yt' || i.title !== 'YouTube video' || titled.has(i.id)) continue;
      titled.add(i.id); const t = await ytTitle(i.id);
      if (t && item(i.id) === i) { i.title = t.title; i.artist = t.artist; if (++n % 10 === 0) { room?.all({ t: 'list', items: items.map(({ from, ...x }) => x) }); drawList(); } }
    }
  } finally { titling = false; if (n && !left) { room?.all({ t: 'list', items: items.map(({ from, ...x }) => x) }); saveList(); drawList(); } }
}

function endLive() {
  if ((S.kind === 'movie' || S.kind === 'tab') && S.owner && S.owner !== myId) linkOf(S.owner)?.send({ t: 'mclose' });
  if (movie) { movie.close(); movie = null; }
  if (tab) { tab.close(); tab = null; }
  listener.stop(); room?.all({ t: 'flush' });
}
function startItem(id, pos = 0) {
  const i = item(id); if (!i) return;
  if (!i.ok) return toast('That song is still arriving.');
  endLive(); pending = now() + 15;
  commit({ kind: i.kind, item: id, title: i.title, artist: i.artist, dur: i.dur, playing: true, wait: true, pos, at: clock.hostNow() });
}
function step(d, auto) {
  const l = items.filter(i => i.ok); if (!l.length) return;
  let k = l.findIndex(i => i.id === S.item) + d;
  if (auto && k >= l.length && !S.repeat) return commit({ playing: false, pos: 0 });
  startItem(l[(k + l.length) % l.length].id);
}
const actions = {
  async toggle(v) {
    if (S.kind === 'movie') return movie ? movieAct('toggle', v) : ownerCmd('toggle', typeof v === 'boolean' ? v : !S.playing);
    const play = typeof v === 'boolean' ? v : !S.playing; if (play === S.playing) return;
    if (tab) return;
    if (!S.item) return step(1);
    if (play) startItem(S.item, S.dur && S.pos > S.dur - 1 ? 0 : S.pos); else commit({ playing: false, wait: false, pos: posNow() });
  },
  async seek(p) {
    p = Math.max(0, Math.min(S.dur || 1e6, num(p)));
    if (S.kind === 'movie') return movie ? movieAct('seek', p) : ownerCmd('seek', p);
    if (!S.item) return;
    commit({ pos: p, at: clock.hostNow() + 0.3, wait: S.kind === 'yt' && S.playing });
  },
  next() { S.kind === 'movie' ? actions.seek(posNow() + 10) : step(1); },
  prev() { S.kind === 'movie' ? actions.seek(posNow() - 10) : posNow() > 4 ? actions.seek(0) : step(-1); },
  clear() { endLive(); for (const i of items) if (i.kind === 'song') { files.drop(i.id); songs.cache.delete(i.id); } items = []; commit({ ...blank(), repeat: S.repeat, open: S.open }); listChanged(); },
  item(id) { startItem(String(id)); },
  remove(id) {
    const i = item(id); if (!i) return;
    const was = S.item === id; items = items.filter(x => x !== i); files.drop(id); songs.cache.delete(id);
    if (was) commit({ ...blank(), repeat: S.repeat, open: S.open });
    listChanged();
  },
  up(id) { const k = items.findIndex(i => i.id === id); if (k > 0) { [items[k - 1], items[k]] = [items[k], items[k - 1]]; listChanged(); } },
  shuffle() { for (let i = items.length - 1; i > 0; i--) { const j = Math.random() * (i + 1) | 0; [items[i], items[j]] = [items[j], items[i]]; } listChanged(); },
  repeat() { commit({ repeat: !S.repeat }); },
  async ticks() { if (S.playing && !tab) await actions.toggle(false); const at = clock.hostNow() + 0.8; room.all({ t: 'ticks', at }); ticks(at); }
};
function flush(gen) { listener.stop(gen); if (host) room?.all({ t: 'flush', gen }); else upstream?.send({ t: 'flush', gen }); }

// ---------------- movies (on whichever device has the file) ----------------
const linkOf = id => { for (const [l, p] of peers) if (p.id === id) return l; return null; };
function ownerCmd(a, v) { const l = linkOf(S.owner); if (l) l.send({ t: 'mcmd', a, v }); else toast('The phone with the movie isn’t connected.'); }
function movieAct(a, v) { // runs on the device that has the movie
  const m = movie; if (!m) return;
  const done = () => report();
  if (a === 'toggle') {
    const play = typeof v === 'boolean' ? v : !m.playing;
    if (play === m.playing) return done();
    if (!play) { flush(m.pause()); return done(); }
    return m.play().then(done, () => { toast('Tap play on this phone to start the movie.'); done(); });
  }
  const p = a === 'seek' ? num(v) : m.pos + (a === 'next' ? 10 : a === 'prev' ? -10 : 0);
  return m.seek(Math.max(0, Math.min(m.dur || 1e9, p))).then(done, done);
}
function report() {
  const m = movie; if (!m) return;
  const st = { playing: m.playing, pos: Math.max(0, m.heardPos), at: clock.hostNow(), dur: m.dur };
  if (host) commit(st); else upstream?.send({ t: 'mstate', ...st });
}
setInterval(() => { if (movie?.playing && !left) { const d = Math.abs(movie.heardPos - posNow()); if (d > 0.25) report(); } }, 2000);

// ---------------- resync ----------------
// Every device measures its clock and sound delay afresh, then starts playback again
// from the shared position. Anyone in the room may ask for it.
let lastResync = -9;
function resyncAll(who) {
  if (now() - lastResync < 3) return; lastResync = now();
  room?.all({ t: 'resync', full: true }); resyncHere();
  if (S.kind === 'song' && S.playing && !S.wait) commit({ pos: posNow(), at: clock.hostNow() + 1.5 }); // a short pause, then everyone restarts together
  if (S.kind === 'yt' && S.playing) commit({ pos: posNow(), at: clock.hostNow(), wait: true });
  toast(who ? `${who} resynced everyone` : 'Resyncing everyone…');
}
function resyncHere() {
  if (!host) { clock.reset(); pingBurst(); }
  audio.remeasure(); songs.stop(); songs.errs = []; listener.stop(); listener.extra = 0;
  if (yt) { yt.lead = 0.25; yt.offs = 0; yt.marks = []; yt.jumped = false; }
  if (!host) toast('Resyncing…');
  setTimeout(() => { if (!left) { apply(); sendStatus(); } }, 1200);
}
const act = (a, v) => {
  if (a === 'resync') { if (host) resyncAll(); else if (upstream) upstream.send({ t: 'resyncReq' }); else toast('Not connected right now.'); return; }
  if (movie && !host && ['toggle', 'seek', 'next', 'prev'].includes(a)) return movieAct(a, v); // my own movie: act at once, inside the tap
  if (host) return actions[a]?.(v);
  if (!S.open) return toast('Only the person who started the room can control playback.');
  if (!upstream) return toast('Not connected right now.');
  upstream.send({ t: 'cmd', a, v });
};

function hostTick() {
  for (const [l, p] of peers) if (now() - l.alive > 15) l.close();
  if (S.kind === 'song' && S.wait) {
    const here = songs.cache.has(S.item);
    if (songs.bad.has(S.item)) { toast(`This phone can’t play “${S.title}”.`); const i = item(S.item); if (i) i.ok = false; listChanged(); commit({ playing: false, wait: false }); return; }
    const others = [...peers.values()].every(p => !p.audio || p.ready === S.item || p.bad === S.item);
    if (here && (others || now() > pending)) {
      const d = songs.cache.get(S.item).duration, i = item(S.item); if (i && Math.abs(i.dur - d) > 1) { i.dur = d; listChanged(); }
      commit({ wait: false, dur: d, at: clock.hostNow() + 0.35 });
    }
  } else if (S.kind === 'song' && S.playing && S.dur && clock.hostNow() - S.at + S.pos >= S.dur) step(1, true);
  const d = [{ id: myId, name: myName(), host: true, s: myStatus() }, ...[...peers.values()].filter(p => p.id).map(p => ({ id: p.id, name: p.name, s: p.status }))];
  if (JSON.stringify(d) !== JSON.stringify(devices)) { devices = d; room.all({ t: 'devices', d }); drawDevices(); }
}

function hostMessage(l, m) {
  let p = peers.get(l);
  if (m.t === 'ping') return l.send({ t: 'pong', t0: m.t0, h: now() });
  if (m.t === 'hello') {
    const id = str(m.id, 32); for (const [ol, op] of peers) if (op.id === id && ol !== l) ol.close();
    p = { id, name: str(m.name, 18) || 'Guest', audio: false, status: 'connecting' }; peers.set(l, p);
    l.send({ t: 'list', items: items.map(({ from, ...i }) => i) }); l.send({ t: 'state', s: S });
    toast(`${p.name} joined`); devices = []; return;
  }
  if (!p) return;
  if (m.t === 'status') { p.ready = m.ready; p.bad = m.bad; p.audio = !!m.audio; const r = Math.round(num(m.rtt)); p.status = str(m.s, 40) + (r > 0 && r < 5000 ? ` · ${r} ms` : ''); }
  if (m.t === 'need') { const i = item(m.id); if (i?.kind === 'song' && i.ok) files.get(i.id).then(b => b && l.sendFile(i.id, b)); }
  if (m.t === 'resyncReq') resyncAll(p.name);
  if (m.t === 'cmd' && S.open && Object.prototype.hasOwnProperty.call(actions, m.a)) actions[m.a](m.v);
  if (m.t === 'movie' && S.open) {
    endLive(); listener.gen = 0;
    commit({ ...blank(), repeat: S.repeat, open: S.open, kind: 'movie', owner: p.id, title: str(m.title, 200) || 'Movie', dur: Math.max(0, num(m.dur)), playing: false, pos: 0, at: clock.hostNow() });
    room.all({ t: 'flush', reset: true });
  }
  if (m.t === 'tab' && S.open) {
    endLive(); listener.gen = 0;
    commit({ ...blank(), repeat: S.repeat, open: S.open, kind: 'tab', owner: p.id, title: `Sound from ${p.name}’s browser tab`, playing: true, at: clock.hostNow() });
    room.all({ t: 'flush', reset: true });
  }
  if (m.t === 'tabend' && S.kind === 'tab' && S.owner === p.id) { listener.stop(); room.all({ t: 'flush' }); commit({ ...blank(), repeat: S.repeat, open: S.open }); }
  if (m.t === 'mstate' && S.kind === 'movie' && S.owner === p.id) commit({ playing: !!m.playing, pos: Math.max(0, num(m.pos)), at: num(m.at), dur: Math.max(0, num(m.dur)) || S.dur });
  if (m.t === 'flush' && (S.kind === 'movie' || S.kind === 'tab') && S.owner === p.id) { const gen = Number.isInteger(m.gen) ? m.gen : undefined; listener.stop(gen); room.all({ t: 'flush', gen }); }
  if (m.t === 'add' && S.open && Array.isArray(m.items)) {
    for (const raw of m.items.slice(0, MAX_ITEMS)) {
      const i = cleanItem(raw); if (!i || item(i.id) || items.length >= MAX_ITEMS) continue;
      i.ok = i.kind === 'yt'; i.from = l; items.push(i);
      if (i.kind === 'song') l.send({ t: 'need', id: i.id });
    }
    listChanged();
  }
}

// ---------------- guest ----------------
function guestMessage(l, m) {
  if (m.t === 'pong') clock.add(num(m.t0), m.h, now());
  if (m.t === 'full') { leave('That room is full.'); }
  if (m.t === 'bye') { leave('The room was closed.'); }
  if (m.t === 'list' && Array.isArray(m.items)) { items = m.items.slice(0, MAX_ITEMS).map(cleanItem).filter(Boolean); drawList(); fetchSongs(); }
  if (m.t === 'state' && m.s) {
    const s = m.s, k = ['song', 'yt', 'movie', 'tab'].includes(s.kind) ? s.kind : null;
    S = { kind: k, item: str(s.item, 64) || null, owner: str(s.owner, 32) || null, title: str(s.title, 200), artist: str(s.artist, 120), dur: num(s.dur), playing: !!s.playing, wait: !!s.wait, pos: num(s.pos), at: num(s.at), repeat: !!s.repeat, open: !!s.open };
    apply();
  }
  if (m.t === 'devices' && Array.isArray(m.d)) { devices = m.d.slice(0, 12).map(d => ({ id: str(d?.id, 32), name: str(d?.name, 18), s: str(d?.s, 60), host: !!d?.host })); drawDevices(); }
  if (m.t === 'flush') { if (m.reset) listener.gen = 0; listener.stop(Number.isInteger(m.gen) ? m.gen : undefined); }
  if (m.t === 'mcmd' && movie && ['toggle', 'seek', 'next', 'prev'].includes(m.a)) movieAct(m.a, m.v);
  if (m.t === 'mclose') { if (movie) { movie.close(); movie = null; } if (tab) { tab.close(); tab = null; } draw(); }
  if (m.t === 'ticks' && Number.isFinite(m.at)) ticks(m.at);
  if (m.t === 'resync') { if (m.full) resyncHere(); else { clock.reset(); pingBurst(); } }
  if (m.t === 'need') { if (mine.has(m.id)) files.get(m.id).then(b => b && l.sendFile(m.id, b)); }
}
const mine = new Set(); // songs this guest offered to the room
const ping = () => upstream?.send({ t: 'ping', t0: now() });
const pingBurst = () => { for (let i = 0; i < 12; i++) setTimeout(ping, i * 70); };

async function fetchSongs() { // guests copy songs ahead of time, the next ones first
  if (host || !upstream) return;
  if (fetching && now() - fetching.at < 15) return;
  fetching = { at: now() };
  const k = Math.max(0, items.findIndex(i => i.id === S.item)), order = [...items.slice(k), ...items.slice(0, k)].filter(i => i.kind === 'song' && i.ok);
  for (const i of order) if (!files.has(i.id) && !(await files.get(i.id))) { fetching = { id: i.id, at: now() }; upstream?.send({ t: 'need', id: i.id }); return; }
  fetching = null;
}

// ---------------- both ----------------
const handlers = {
  message: (l, m) => host ? hostMessage(l, m) : guestMessage(l, m),
  pcm: (l, d) => {
    if (!host) { if ((S.kind === 'movie' || S.kind === 'tab') && !movie && !tab) listener.play(d); return; }
    // A guest's movie or tab: pass its sound on to everyone else.
    if ((S.kind === 'movie' || S.kind === 'tab') && S.owner && S.owner === peers.get(l)?.id) { for (const o of room.links) if (o !== l) o.pcm(d); listener.play(d); }
  },
  acceptFile: (l, m) => { const i = item(m?.id); return !!i && i.kind === 'song' && m.size === i.size && (host ? !i.ok && i.from === l : fetching?.id === m.id); },
  progress: (l, id, f) => { progress[id] = f; if (fetching?.id === id) fetching.at = now(); },
  async file(l, id, blob) {
    const good = await hashOf(blob) === id; delete progress[id];
    if (good) await files.put(id, blob, host);
    if (host) { const i = item(id); if (i) { if (good) i.ok = true; else items = items.filter(x => x !== i); listChanged(); } }
    else { fetching = null; fetchSongs(); if (S.item === id) { apply(); sendStatus(); } }
  },
  closed(l) {
    room?.links.delete(l);
    if (host) {
      const p = peers.get(l); peers.delete(l); if (p?.id) toast(`${p.name} left`);
      if (p?.id && (S.kind === 'movie' || S.kind === 'tab') && S.owner === p.id && !linkOf(p.id)) { listener.stop(); room.all({ t: 'flush' }); commit({ ...blank(), repeat: S.repeat, open: S.open }); }
      const n = items.length; items = items.filter(i => i.ok || i.from !== l); if (items.length !== n) listChanged();
    } else if (!left && l === upstream) { upstream = null; fetching = null; reconnect(); }
  }
};

function myStatus() {
  if (!audio.running) return 'needs a tap';
  if (S.kind === 'song') {
    if (songs.bad.has(S.item)) return 'can’t play this file';
    if (progress[S.item] !== undefined) return `getting song ${Math.round(progress[S.item] * 100)}%`;
    if (S.playing && !songs.cache.has(S.item)) return 'loading';
    if (S.playing && !S.wait && !songs.src) return 'starting';
    if (S.playing && songs.src) return Math.abs(songs.drift) < 0.04 ? 'in sync' : 'catching up';
  }
  if (S.kind === 'yt' && S.playing) return yt?.isBlocked ? 'tap the video' : S.wait ? 'starting' : Math.abs(yt?.err || 0) < 0.3 ? 'in sync' : 'catching up';
  if (S.kind === 'tab' && tab) return 'sharing a tab';
  if ((S.kind === 'movie' || S.kind === 'tab') && S.playing) return listener.live.size ? 'in sync' : 'catching up';
  if (S.kind === 'movie' && movie) return 'has the movie';
  return 'ready';
}
function sendStatus() { upstream?.send({ t: 'status', rtt: Number.isFinite(clock.error) ? Math.round(clock.error * 2000) : 0, s: myStatus() + (route === 'relay' ? ' · via relay' : ''), audio: audio.running, ready: songs.cache.has(S.item) ? S.item : null, bad: songs.bad.has(S.item) ? S.item : null }); }

function apply() {
  if (left) return;
  const isSong = S.kind === 'song';
  songs.set(isSong && S.playing && !S.wait ? { id: S.item, pos: S.pos, at: S.at } : null);
  if (isSong) { songs.keepOnly([S.item, nextSong()]); if (!songs.cache.has(S.item)) songs.load(S.item).then(b => { if (b) sendStatus(); }); }
  if (S.kind === 'yt') {
    yt ??= new YT($('yt'), {
      isHost: host,
      title(t, d) { const i = item(S.item); if (host && i && (i.title !== t || Math.abs(i.dur - d) > 1)) { i.title = t.slice(0, 200); i.dur = d; listChanged(); commit({ title: i.title, dur: d }); } },
      moved(pos) { if (S.kind === 'yt' && S.playing) commit({ wait: false, pos, at: clock.hostNow() }); },
      userToggle: p => act('toggle', p), ended: () => step(1, true), error: toast,
      failed: id => { if (host && S.kind === 'yt' && S.item === id) setTimeout(() => { if (S.item === id) step(1, true); }, 2500); },
      blocked(b) { yt && (yt.isBlocked = b); $('ytHint').hidden = !b; }
    });
    yt.set({ id: S.item, playing: S.playing, hold: S.wait, pos: S.pos, at: S.at });
  } else if (yt) { yt.destroy(); yt = null; $('ytHint').hidden = true; }
  if (S.kind !== 'movie' && S.kind !== 'tab') listener.reset();
  // Someone else's movie or song took over: let go of mine.
  if (movie && !host && ((S.owner && S.owner !== myId) || (S.kind !== 'movie' && now() - movieSince > 6))) { movie.close(); movie = null; }
  if (tab && !host && ((S.owner && S.owner !== myId) || (S.kind !== 'tab' && now() - movieSince > 6))) { tab.close(); tab = null; }
  draw(); keepAwake(); fetchSongs(); media();
}
// Title and buttons on the lock screen and in the notification area.
function media() {
  const ms = navigator.mediaSession; if (!ms) return;
  try {
    ms.metadata = S.title && !left ? new MediaMetadata({ title: S.title, artist: S.artist || 'Twinjack', artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }] }) : null;
    ms.playbackState = left || !S.kind ? 'none' : S.playing ? 'playing' : 'paused';
  } catch {}
}
if (navigator.mediaSession) for (const [a, f] of [['play', () => act('toggle', true)], ['pause', () => act('toggle', false)], ['nexttrack', () => act('next')], ['previoustrack', () => act('prev')]]) try { navigator.mediaSession.setActionHandler(a, () => { if (!left) f(); }); } catch {}
function nextSong() { const l = items.filter(i => i.ok), k = l.findIndex(i => i.id === S.item), n = l[(k + 1) % l.length]; return n?.kind === 'song' ? n.id : null; }

function ticks(at) {
  lastTicks = at;
  if (!audio.ready) return; const c = audio.ctx;
  for (let k = 0; k < 24; k++) {
    const T = audio.toAudio(clock.toLocal(at + k * 0.5)); if (T < c.currentTime + 0.01) continue;
    const o = c.createOscillator(), g = c.createGain(); o.frequency.value = k % 4 ? 1400 : 2100; o.connect(g).connect(audio.out);
    g.gain.setValueAtTime(0.5, T); g.gain.exponentialRampToValueAtTime(0.001, T + 0.04); o.start(T); o.stop(T + 0.05);
    tickNodes.push(o); 
  }
}
let tickNodes = [];
const retick = () => { tickNodes.forEach(o => { try { o.stop(); } catch {} }); tickNodes = []; if (lastTicks) ticks(lastTicks); };
let lastTicks = 0;

let lock; async function keepAwake() {
  try {
    if (S.playing && !document.hidden) { if (!lock || lock.released) lock = await navigator.wakeLock?.request('screen'); }
    else if (lock) { lock.release(); lock = null; }
  } catch {}
}

setInterval(() => {
  if (left) return;
  if (host) hostTick(); 
  songs.tick(); 
  if (S.kind === 'song' && S.playing && S.dur - posNow() < 20) { const n = nextSong(); if (n && n !== S.item) songs.load(n); }
  drawTime();
}, 250);
setInterval(() => { if (!left && !host && upstream) { ping(); sendStatus(); if (now() - upstream.alive > 9) upstream.close(); else fetchSongs(); } }, 1000);
document.addEventListener('visibilitychange', () => {
  if (document.hidden || left) return;
  if (host) room.all({ t: 'resync' }); else { clock.reset(); pingBurst(); }
  keepAwake(); setTimeout(apply, 900);
});

// ---------------- entering and leaving ----------------
const myName = () => $('name').value.trim().slice(0, 18) || kindOfPhone;
const busy = b => { $('start').disabled = b; $('joinForm').querySelector('button').disabled = b; };
async function startRoom(code) {
  busy(true); $('homeMsg').textContent = 'Opening the room…'; await audio.unlock();
  host = true; clock.beHost(); S = blank(); peers.clear(); devices = [];
  items = ((await meta.get('list')) || []).map(cleanItem).filter(Boolean);
  room = new Room(handlers);
  try { await room.host(code); } catch (e) { room.end(); room = null; $('homeMsg').textContent = explain(e); return busy(false); }
  ls.set('room', JSON.stringify({ code, at: Date.now() })); enter();
}
async function joinRoom(code) {
  busy(true); $('lanRetry').hidden = true; $('homeMsg').textContent = 'Looking for the room…'; await audio.unlock();
  host = false; S = blank(); items = []; devices = []; mine.clear();
  try { await connect(code); } catch (e) {
    room?.end(); room = null; lanOff(); busy(false);
    $('homeMsg').textContent = ['ice-failed', 'timeout'].includes(e?.type) && ls.get('lan') === '1'
      ? 'Found the room, but the phones couldn’t reach each other, even by Wi-Fi address. Turn on the hotspot on one phone, connect the other phone to it, and try again.' : explain(e);
    // iPhone + Android on one Wi-Fi often can't see each other: offer the Wi-Fi address route.
    if (['ice-failed', 'timeout'].includes(e?.type) && ls.get('lan') !== '1') { $('lanRetry').hidden = false; $('lanRetry').dataset.code = code; }
    return;
  }
  enter();
}
// Phone browsers hide their Wi-Fi address from web pages unless the page may use the
// microphone. With it, an iPhone and an Android phone on the same Wi-Fi can find each
// other directly. Nothing is recorded, and the microphone is let go once connected.
let lanStream = null;
async function lanOn() {
  if (lanStream || !navigator.mediaDevices?.getUserMedia) return !!lanStream;
  try { lanStream = await navigator.mediaDevices.getUserMedia({ audio: true }); return true; } catch { return false; }
}
function lanOff() { lanStream?.getTracks().forEach(t => t.stop()); lanStream = null; }
async function connect(code) {
  clock.reset(); listener.gen = 0; listener.reset();
  if (ls.get('lan') === '1') await lanOn();
  room = new Room(handlers);
  try { upstream = await room.join(code); } finally { setTimeout(lanOff, 4000); }
  route = '';
  upstream.send({ t: 'hello', id: myId, name: myName() }); pingBurst(); setTimeout(sendStatus, 300);
  const up = upstream; setTimeout(async () => { if (up === upstream) route = await up.route(); }, 3000);
}
async function reconnect() {
  if (reconnecting) return; reconnecting = true; const code = room.code; banner('Connection lost. Reconnecting…');
  for (let n = 0; n < 40 && !left; n++) {
    room?.end(); try { await connect(code); if (left) room.end(); banner(''); reconnecting = false; return; } catch {}
    await new Promise(r => setTimeout(r, 2000));
  }
  reconnecting = false; if (!left) leave('The room is gone. Ask for a new code.');
}
function enter() {
  left = false; busy(false); $('homeMsg').textContent = ''; $('home').hidden = true; $('room').hidden = false; scrollTo(0, 0);
  $('roomCode').textContent = $('codeBig').textContent = room.code;
  const q = qrcode(0, 'M'); q.addData(link()); q.make(); $('qr').innerHTML = q.createSvgTag({ scalable: true, margin: 0 });
  history.replaceState(null, '', location.pathname + location.search);
  $('openRow').hidden = !host; $('keep').hidden = host;
  drawList(); drawDevices(); apply();
}
function leave(msg = '') {
  if (left) return; left = true; if (host) { endLive(); room.all({ t: 'bye' }); ls.set('room', null); }
  else { if (movie) { movie.close(); movie = null; } if (tab) { tab.close(); tab = null; } }
  songs.set(null); listener.stop(); yt?.destroy(); yt = null; const r = room; room = upstream = null; fetching = null; progress = {};
  setTimeout(() => r?.end(), 250); S = blank(); keepAwake(); banner('');
  document.querySelectorAll('dialog[open]').forEach(d => d.close());
  $('room').hidden = true; $('home').hidden = false; $('homeMsg').textContent = msg; homeResume();
  if (updateReady) setTimeout(() => location.reload(), 600);
}
const link = () => location.origin + location.pathname + '#join=' + room.code;
const banner = m => { $('banner').textContent = m; $('banner').hidden = !m; };

// ---------------- adding things ----------------
async function addSongs(list) {
  const out = []; let n = 0;
  for (const f of list) {
    $('addMsg').textContent = `Reading ${++n} of ${list.length}…`;
    if (f.size > MAX_SONG_MB * 1048576) { toast(`“${f.name}” is too big for the playlist. ${host ? 'Open it under Movie or video instead.' : ''}`); continue; }
    const dur = await durationOf(f);
    if (/\.(ogg|oga|opus|webm|weba)$/i.test(f.name) || /ogg|opus|webm/.test(f.type)) toast(`“${f.name}” may not play on iPhones. MP3 or M4A plays on every phone.`);
    if (dur < 0) { toast(`This device can’t play “${f.name}”.`); continue; }
    if (dur > MAX_SONG_MINUTES * 60) { toast(`“${f.name}” is longer than ${MAX_SONG_MINUTES} minutes. ${host ? 'Open it under Movie or video instead.' : ''}`); continue; }
    const id = await hashOf(f); if (item(id)) continue;
    const blob = new Blob([f], { type: f.type || 'audio/mpeg' }); await files.put(id, blob, host);
    out.push({ ...(await readTags(f)), id, kind: 'song', dur, size: f.size, ok: true });
  }
  addItems(out); $('addMsg').textContent = ''; if (out.length) { $('addDlg').close(); toast(out.length === 1 ? 'Song added' : `${out.length} songs added`); }
}
function addItems(list) {
  list = list.filter(i => !item(i.id)); if (!list.length) return;
  if (host) { items.push(...list.slice(0, MAX_ITEMS - items.length)); listChanged(); }
  else if (!S.open) toast('Only the person who started the room can add to it.');
  else { list.forEach(i => mine.add(i.id)); upstream?.send({ t: 'add', items: list }); }
}
const emit = b => { for (const l of room.links) l.pcm(b); };
async function openMovie(f) {
  if (!host && !S.open) return toast('Only the person who started the room can add to it.');
  $('addDlg').close(); toast('Opening the video…');
  if (!audio.running) await audio.unlock();
  if (movie) { movie.close(); movie = null; }
  if (host) { endLive(); commit({ ...blank(), repeat: S.repeat, open: S.open }); }
  const out = host ? emit : b => upstream?.pcm(b);
  const m = new Movie(f, $('video'), {
    emit: b => { out(b); listener.play(b); }, flush,
    ended: () => { flush(m.pause()); $('video').currentTime = 0; report(); }
  });
  movie = m; movieSince = now(); draw();
  try { await m.open(); } catch (e) {
    m.close(); if (movie === m) movie = null; draw();
    return toast(e.message === 'slow' ? 'The video is taking too long to open. Try a shorter clip, or save it to the phone first.' : 'This device can’t play that video. MP4 (H.264) or iPhone .MOV works best.');
  }
  if (movie !== m) return m.close();
  const title = f.name.replace(/\.[^.]+$/, '') || 'Movie';
  listener.gen = 0;
  if (host) commit({ kind: 'movie', item: null, owner: myId, title, dur: m.dur, playing: false, pos: 0, at: clock.hostNow() });
  else upstream?.send({ t: 'movie', title, dur: m.dur });
  movieSince = now(); toast('Ready. Press play.');
}
async function openTab() {
  if (!host && !S.open) return toast('Only the person who started the room can add to it.');
  $('addDlg').close(); if (!audio.running) await audio.unlock();
  if (host) endLive(); else if (movie) { movie.close(); movie = null; }
  const t = new Tab({
    emit: host ? emit : b => upstream?.pcm(b),
    ended: () => { if (tab !== t) return; if (host) { endLive(); commit({ ...blank(), repeat: S.repeat, open: S.open }); } else { tab.close(); tab = null; upstream?.send({ t: 'tabend' }); } }
  });
  try { await t.open(); } catch (e) { t.close(); return toast(e.message === 'noaudio' ? 'No sound was shared. Choose a tab and turn on “Also share tab audio”.' : 'Tab sharing was cancelled.'); }
  tab = t; movieSince = now(); listener.gen = 0;
  if (host) commit({ ...blank(), kind: 'tab', owner: myId, title: 'Sound from a browser tab', playing: true, repeat: S.repeat, open: S.open });
  else upstream?.send({ t: 'tab' });
  toast('Sharing the tab’s sound. Stop sharing in the browser to end it.');
}

// ---------------- drawing ----------------
function draw() {
  $('room').classList.toggle('playing', S.playing && !S.wait);
  $('title').textContent = S.title || 'Nothing playing yet'; $('artist').textContent = S.artist;
  const showVideo = !!movie, showYt = S.kind === 'yt';
  $('screen').hidden = !showVideo && !showYt; $('video').hidden = !showVideo; $('yt').hidden = !showYt; $('full').hidden = $('subs').hidden = !showVideo;
  if (!movie) $('video').querySelectorAll('track').forEach(x => { URL.revokeObjectURL(x.src); x.remove(); });
  if (S.kind === 'movie' && !movie) $('artist').textContent = `Picture on ${devices.find(d => d.id === S.owner)?.name || 'the other device'}`;
  $('movieRow').hidden = !host && !S.open; $('tabRow').hidden = !canShareTab() || (!host && !S.open); $('clear').hidden = !items.length || (!host && !S.open);
  $('play').querySelector('use').setAttribute('href', S.playing ? '#i-pause' : '#i-play'); $('play').setAttribute('aria-label', S.playing ? 'Pause' : 'Play');
  const mv = S.kind === 'movie'; $('prev').setAttribute('aria-label', mv ? 'Back 10 seconds' : 'Previous'); $('next').setAttribute('aria-label', mv ? 'Forward 10 seconds' : 'Next');
  for (const b of ['play', 'prev', 'next', 'seek']) $(b).disabled = S.kind === 'tab' || (!S.kind && !items.length);
  $('repeat').setAttribute('aria-pressed', S.repeat); $('open').checked = S.open;
  document.title = S.playing ? S.title : 'Twinjack';
  for (const li of $('list').children) li.classList.toggle('on', li.dataset.id === S.item);
  if (S.item !== shownItem) { shownItem = S.item; const li = [...$('list').children].find(l => l.dataset.id === S.item); if (li && items.length > 6) li.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }
  drawTime();
}
function drawTime() {
  $('wake').hidden = audio.running; if (seeking) return;
  const p = posNow(); $('seek').max = S.dur || 1; $('seek').value = p; $('t0').textContent = mmss(p); $('t1').textContent = mmss(S.dur);
  $('seek').setAttribute('aria-valuetext', `${mmss(p)} of ${mmss(S.dur)}`);
}
function drawList() {
  $('empty').hidden = items.length > 0; $('find').hidden = items.length < 9; if ($('find').hidden) $('find').value = '';
  $('list').replaceChildren(...items.map((i, k) => {
    const sub = !i.ok ? 'Arriving…' : [i.kind === 'yt' ? (i.artist ? 'YouTube · ' + i.artist : 'YouTube') : i.artist, i.dur ? mmss(i.dur) : ''].filter(Boolean).join(', ');
    const main = el('button', { className: 'it', onclick: () => act('item', i.id) }, el('b', { textContent: i.title }), el('small', { textContent: sub }));
    const up = el('button', { className: 'icon', ariaLabel: `Move ${i.title} up`, disabled: !k, onclick: () => act('up', i.id) }, icon('up'));
    const x = el('button', { className: 'icon', ariaLabel: `Remove ${i.title}`, onclick: () => act('remove', i.id) }, icon('x'));
    const li = el('li', { className: i.id === S.item ? 'on' : '' }, main, up, x); li.dataset.id = i.id; return li;
  }));
  filterList(); draw(); // buttons depend on whether there is anything to play
}
function filterList() {
  const q = $('find').value.trim().toLowerCase();
  for (const li of $('list').children) { const i = item(li.dataset.id); li.hidden = !!q && !!i && !`${i.title} ${i.artist}`.toLowerCase().includes(q); }
}
let shownItem = null;
function drawDevices() {
  const ds = devices.length ? devices : [{ id: myId, name: myName(), s: myStatus() }], alone = ds.length === 1, n = ds.length + (alone ? 1 : 0), W = 360, H = 104;
  let p = `<path d="M180 0V30" stroke="var(--paper)"/>`, flow = '';
  for (let k = 0; k < n; k++) {
    const x = W * (k + 0.5) / n, x0 = 180 + (k - (n - 1) / 2) * Math.min(6, 18 / n), d = `M${x0} 52C${x0} 88 ${x} 58 ${x} ${H - 10}`, loose = alone && k === 1;
    p += `<path d="${d}" stroke="${loose ? 'var(--seam)' : `var(--c${k % 8})`}" ${loose ? 'stroke-dasharray="1 12"' : ''}/>` + (loose ? '' : `<circle cx="${x}" cy="${H - 9}" r="9" fill="var(--c${k % 8})"/>`);
    if (!loose) flow += `<path class="flow" d="${d}"/>`;
  }
  $('cord').setAttribute('viewBox', `0 0 ${W} ${H}`); $('cord').setAttribute('preserveAspectRatio', 'none');
  $('cord').innerHTML = p + `<rect x="168" y="24" width="24" height="30" rx="6" fill="var(--paper)"/>` + flow;
  const lis = ds.map(d => el('li', {}, el('b', { textContent: d.id === myId ? `${d.name} (you)` : d.name }), el('small', { textContent: d.s })));
  if (alone && host) lis.push(el('li', {}, el('button', { textContent: 'Invite', onclick: openInvite })));
  $('devices').replaceChildren(...lis); if (S.kind === 'movie') draw();
}

// ---------------- buttons ----------------
const openInvite = () => $('inviteDlg').showModal();
$('start').onclick = () => startRoom(newCode());
$('joinForm').onsubmit = e => { e.preventDefault(); const c = cleanCode($('code').value); if (c.length !== CODE_LEN) return $('homeMsg').textContent = `The code has ${CODE_LEN} letters and numbers.`; joinRoom(c); };
$('leave').onclick = () => leave();
$('resync').onclick = () => { if (!audio.running) audio.unlock(); act('resync'); };
$('lanRetry').onclick = async () => {
  const code = $('lanRetry').dataset.code; $('lanRetry').hidden = true;
  if (!(await lanOn())) return $('homeMsg').textContent = 'Microphone permission was not given, so the Wi-Fi address can’t be used. You can allow it in the browser’s site settings and try again.';
  ls.set('lan', '1'); await audio.unlock(); joinRoom(code);
};
$('inviteTop').onclick = openInvite;
$('settingsBtn').onclick = () => $('setDlg').showModal();
$('wake').onclick = async () => { await audio.unlock(); drawTime(); setTimeout(apply, 300); };
$('play').onclick = () => { if (!audio.running) audio.unlock().then(() => setTimeout(apply, 300)); act('toggle'); };
$('clear').onclick = () => { if (confirm('Remove everything from the playlist?')) act('clear'); };
$('next').onclick = () => act('next'); $('prev').onclick = () => act('prev'); $('shuffle').onclick = () => act('shuffle'); $('repeat').onclick = () => act('repeat');
$('seek').oninput = () => { seeking = true; $('t0').textContent = mmss($('seek').value); };
$('seek').onchange = () => { act('seek', +$('seek').value); setTimeout(() => seeking = false, 400); };
$('add').onclick = () => { $('addMsg').textContent = ''; $('addDlg').showModal(); };
$('songFiles').onchange = e => { const l = [...e.target.files]; e.target.value = ''; if (l.length) addSongs(l); };
$('movieFile').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) openMovie(f); };
$('tabRow').onclick = openTab;
const ytItem = (id, t) => ({ id, kind: 'yt', title: t?.title || 'YouTube video', artist: t?.artist || '', dur: 0, ok: true });
$('ytForm').onsubmit = async e => {
  e.preventDefault(); const url = $('ytUrl').value, id = ytId(url), list = ytList(url), btn = $('ytForm').querySelector('button');
  if (!id && !list) return $('addMsg').textContent = 'That isn’t a YouTube link. In YouTube, press Share, then Copy link.';
  if (list) {
    btn.disabled = true; $('addMsg').textContent = 'Reading the playlist…';
    try {
      let ids = await playlistIds(list); if (id && ids.includes(id)) ids = [...ids.slice(ids.indexOf(id)), ...ids.slice(0, ids.indexOf(id))];
      ids = ids.filter(x => !item(x)).slice(0, Math.max(0, MAX_ITEMS - items.length));
      addItems(ids.map(x => ytItem(x))); $('ytUrl').value = ''; $('addDlg').close(); toast(ids.length ? `${ids.length} videos added from the playlist` : 'Those videos are already in the playlist');
      return;
    } catch { if (!id) return $('addMsg').textContent = 'Couldn’t read that playlist. Check it is public or unlisted, not private.'; }
    finally { btn.disabled = false; }
  }
  addItems([ytItem(id, await ytTitle(id))]); $('ytUrl').value = ''; $('addMsg').textContent = ''; $('addDlg').close(); toast('Video added');
};
$('share').onclick = async () => { try { if (navigator.share) await navigator.share({ title: 'Listen with me on Twinjack', url: link() }); else { await navigator.clipboard.writeText(link()); toast('Link copied'); } } catch {} };
$('full').onclick = () => { const v = $('video'); if ($('screen').requestFullscreen) document.fullscreenElement ? document.exitFullscreen() : $('screen').requestFullscreen(); else v.webkitEnterFullscreen?.(); };
$('video').addEventListener('webkitendfullscreen', () => { if (movie?.playing) setTimeout(() => $('video').play().catch(() => {}), 300); });
$('ticks').onclick = async () => { if (!audio.running) await audio.unlock(); act('ticks'); };
$('open').onchange = e => commit({ open: e.target.checked });
$('keep').onclick = async () => {
  const l = ((await meta.get('list')) || []).map(cleanItem).filter(Boolean); let n = 0;
  for (const i of items) { if (l.some(x => x.id === i.id)) continue; if (i.kind === 'song') { const b = await files.get(i.id); if (!b) continue; await files.put(i.id, b, true); } l.push({ ...i, ok: true }); n++; }
  await meta.set('list', l); toast(n ? `Saved ${n} to this device` : 'Already saved');
};
$('find').oninput = filterList;
// Check this device
const roomSummary = () => left ? '' : [`In room ${room?.code} as ${host ? 'host' : 'guest'}, ${devices.length || 1} device(s)` + (host ? '' : `, clock ±${Math.round((Number.isFinite(clock.error) ? clock.error : 9) * 1000)} ms, ${route || 'direct'} link`),
  `Now: ${S.kind || 'nothing'} ${S.playing ? 'playing' : 'paused'}${S.wait ? ' (starting)' : ''}`, ...devices.map(d => `  ${d.name}${d.id === myId ? ' (this)' : ''}: ${d.s}`)].join('\n• ');
let checkReport = '';
const check = () => { $('checkDlg').open || $('checkDlg').showModal(); $('checkOut').textContent = 'Checking…'; $('checkCopy').disabled = true;
  runCheck(t => $('checkOut').textContent = t, roomSummary).then(r => { checkReport = r; $('checkCopy').disabled = false; }, e => { $('checkOut').textContent += '\n✗ The check stopped: ' + e.message; }); };
$('checkBtn').onclick = $('checkHome').onclick = $('checkAgain').onclick = check;
$('checkCopy').onclick = async () => { try { await navigator.clipboard.writeText(checkReport); toast('Report copied. Paste it in a message.'); } catch { const r = document.createRange(); r.selectNodeContents($('checkOut')); getSelection().removeAllRanges(); getSelection().addRange(r); toast('Select and copy the text.'); } };
// Keyboard, on computers: Space play/pause, arrows seek and volume, N next, P previous.
document.addEventListener('keydown', e => {
  const tag = e.target.tagName;
  if (left || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open]') || /^(INPUT|TEXTAREA|SELECT)$/.test(tag) || (tag === 'BUTTON' && (e.key === ' ' || e.key === 'Enter'))) return;
  const k = e.key.toLowerCase(), vol = d => { const v = Math.max(0, Math.min(1, audio.volume + d)); audio.setVolume(v); $('vol').value = v; ls.set('vol', v); toast(`Volume ${Math.round(v * 100)}%`); };
  if (k === ' ' || k === 'k') { e.preventDefault(); $('play').click(); }
  else if (k === 'arrowright' && S.kind !== 'tab') { e.preventDefault(); act('seek', posNow() + 10); }
  else if (k === 'arrowleft' && S.kind !== 'tab') { e.preventDefault(); act('seek', posNow() - 10); }
  else if (k === 'arrowup') { e.preventDefault(); vol(0.1); }
  else if (k === 'arrowdown') { e.preventDefault(); vol(-0.1); }
  else if (k === 'n') act('next');
  else if (k === 'r') act('resync');
  else if (k === 'p') act('prev');
});
// Subtitles for a movie, shown on the device with the picture.
const srtToVtt = t => 'WEBVTT\n\n' + t.replace(/\r/g, '').replace(/^\uFEFF/, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
$('subs').onclick = () => $('subFile').click();
$('subFile').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f || !movie) return;
  try {
    let t = await f.text(); if (!/^\uFEFF?WEBVTT/.test(t)) t = srtToVtt(t);
    const v = $('video'); v.querySelectorAll('track').forEach(x => { URL.revokeObjectURL(x.src); x.remove(); });
    const tr = Object.assign(document.createElement('track'), { kind: 'subtitles', label: 'Subtitles', srclang: 'en', src: URL.createObjectURL(new Blob([t], { type: 'text/vtt' })), default: true });
    v.append(tr); tr.track.mode = 'showing'; toast('Subtitles on');
  } catch { toast('Couldn’t read those subtitles. Use an .srt or .vtt file.'); }
};
document.querySelectorAll('.close').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));

const setTrim = ms => { audio.trim = ms / 1000; $('trimOut').textContent = ms ? `${ms > 0 ? '+' : ''}${ms} ms` : 'none'; };
$('trim').value = ls.get('trim') || 0; setTrim(+$('trim').value);
$('trim').oninput = () => { const v = +$('trim').value; setTrim(v); ls.set('trim', v); retick(); };
audio.volume = +(ls.get('vol') ?? 1); $('vol').value = audio.volume; $('vol').oninput = () => { audio.setVolume(+$('vol').value); ls.set('vol', $('vol').value); };
$('name').value = ls.get('name') || ''; $('name').onchange = () => ls.set('name', $('name').value.trim());

function homeResume() {
  let r; try { r = JSON.parse(ls.get('room')); } catch {}
  const fresh = r && Date.now() - r.at < 3 * 3600e3 && cleanCode(r.code) === r.code;
  $('start').textContent = fresh ? `Reopen room ${r.code}` : 'Start a room'; $('start').onclick = () => startRoom(fresh ? r.code : newCode());
}
function readLink() { const j = location.hash.match(/^#join=(\w+)/); if (j) { $('code').value = cleanCode(j[1]); $('homeMsg').textContent = `You’re invited to room ${$('code').value}. Press Join room.`; } }
homeResume(); readLink(); addEventListener('hashchange', readLink);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
if (!standalone && kindOfPhone !== 'Computer') { $('installTip').hidden = false; $('installTip').textContent = isIOS ? 'To keep it as an app: press Share in Safari, then Add to Home Screen.' : 'To keep it as an app: open the browser menu, then Add to Home screen.'; }
navigator.storage?.persist?.();
if ('serviceWorker' in navigator) {
  // When a new version arrives, load it at once on the home screen, or after leaving a room.
  const had = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!had) return; updateReady = true; if (left) location.reload(); else toast('An update is ready. It loads when you leave the room.'); });
  navigator.serviceWorker.register('sw.js').then(r => { setInterval(() => r.update().catch(() => {}), 30 * 60e3); }).catch(() => {});
}
window.__tj = { get S() { return S; }, get items() { return items; }, clock, audio, songs, listener, get movie() { return movie; }, get yt() { return yt; }, get devices() { return devices; } };
