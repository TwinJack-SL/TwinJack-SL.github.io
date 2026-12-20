// Title and artist from an MP3's ID3v2 tag, else from the file name.
const text = (b, enc) => {
  const label = enc === 1 ? 'utf-16' : enc === 2 ? 'utf-16be' : enc === 3 ? 'utf-8' : 'iso-8859-1';
  return new TextDecoder(label).decode(b).replace(/\0[\s\S]*$/, '').trim();
};
export async function readTags(file) {
  const base = file.name.replace(/\.[^.]+$/, '').replace(/_/g, ' ').trim();
  const m = base.match(/^(.+?)\s+[-–]\s+(.+)$/);
  const out = m ? { title: m[2], artist: m[1] } : { title: base || 'Untitled', artist: '' };
  try {
    const u = new Uint8Array(await file.slice(0, 256 * 1024).arrayBuffer());
    if (u[0] !== 0x49 || u[1] !== 0x44 || u[2] !== 0x33 || u[3] < 3) return out;
    const sync = i => (u[i] << 21) | (u[i + 1] << 14) | (u[i + 2] << 7) | u[i + 3];
    const be = i => ((u[i] << 24) | (u[i + 1] << 16) | (u[i + 2] << 8) | u[i + 3]) >>> 0;
    const end = Math.min(u.length, 10 + sync(6));
    let p = 10; if (u[5] & 0x40) p += u[3] === 4 ? sync(10) : be(10) + 4;
    while (p + 10 < end && u[p]) {
      const id = String.fromCharCode(u[p], u[p + 1], u[p + 2], u[p + 3]);
      const len = u[3] === 4 ? sync(p + 4) : be(p + 4);
      if (!len || p + 10 + len > u.length) break;
      if (id === 'TIT2' || id === 'TPE1') {
        const t = text(u.subarray(p + 11, p + 10 + len), u[p + 10]);
        if (t) out[id === 'TIT2' ? 'title' : 'artist'] = t;
      }
      p += 10 + len;
    }
  } catch {}
  return out;
}
export function durationOf(file) {
  return new Promise(res => {
    const a = document.createElement('audio'), url = URL.createObjectURL(file);
    const done = v => { clearTimeout(t); a.removeAttribute('src'); URL.revokeObjectURL(url); res(v); };
    const t = setTimeout(() => done(0), 6000);
    a.preload = 'metadata';
    a.onloadedmetadata = () => done(Number.isFinite(a.duration) ? a.duration : 0);
    a.onerror = () => done(-1);
    a.src = url;
  });
}
