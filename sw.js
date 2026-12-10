const CACHE = 'calc-v3';
const SHELL = ['./', './index.html', './style.css', './calc.js', './app.js', './config.js', './lib/supabase.js',
  './manifest.json', './icons/icon-192.png', './icons/icon-512.png', './icons/apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
// إشعار يوصل حتى والتطبيق مسكّر
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (_) { d = {}; }
  const opts = {
    body: d.body || '',
    tag: d.tag || 'calc',
    renotify: true,
    silent: !!d.silent,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png'
  };
  e.waitUntil(self.registration.showNotification(d.title || 'Calculator', opts));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const all = await clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of all) { if (c.url.startsWith(location.origin)) return c.focus(); }
    return clients.openWindow('./');
  })());
});

// الشبكة أولاً (لتوصل التحديثات فوراً)، والكاش احتياط إذا ما في نت
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((r) => r || caches.match('./index.html')))
  );
});
