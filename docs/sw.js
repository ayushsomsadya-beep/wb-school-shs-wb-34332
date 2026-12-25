// Pure Network-Only Service Worker — ZERO browser/offline caching of app or school data (Q9)
// Preserves PWA installability & PWABuilder APK packaging while guaranteeing zero cached records.
self.addEventListener('install', (event) => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  // Only intercept same-origin GET requests so cross-origin API POST/PATCH/DELETE and fonts pass natively.
  if (event.request.method !== 'GET') return;
  let reqUrl;
  try { reqUrl = new URL(event.request.url); } catch (_) { return; }
  if (reqUrl.origin !== self.location.origin) return;
  event.respondWith(fetch(event.request, { cache: 'no-store' }));
});
