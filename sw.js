// Raise the version whenever you change a file, so phones pick up the update.
const V = 'twinjack-5';
const FILES = ['./', 'index.html', 'style.css', 'manifest.webmanifest', 'fonts/gabarito.woff2', 'vendor/peerjs.min.js', 'vendor/qrcode.js',
  'js/app.js', 'js/check.js', 'js/audio.js', 'js/capture-worklet.js', 'js/clock.js', 'js/config.js', 'js/live.js', 'js/net.js', 'js/songs.js', 'js/store.js', 'js/tags.js', 'js/youtube.js',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'icons/apple-touch-icon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(V).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => x.startsWith('twinjack-') && x !== V).map(x => caches.delete(x)))).then(() => self.clients.claim())));
// Everything comes from the saved copy, which a new version replaces as a whole, so
// files never mix versions. The page reloads itself when a new version takes over.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(caches.open(V).then(async c => (await c.match(e.request, { ignoreSearch: true })) || fetch(e.request)));
});
