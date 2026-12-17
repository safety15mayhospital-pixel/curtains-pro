const CACHE_NAME = 'curtains-pro-cloud-v6.3';
const FONT_CACHE_NAME = 'curtains-shop-fonts-v2';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS_TO_CACHE))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) =>
          (key !== CACHE_NAME && key !== FONT_CACHE_NAME) ? caches.delete(key) : null
        )
      )
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);

  // API endpoints & SSE live stream are never cached
  if (url.pathname.startsWith('/api/')) {
    return;
  }

  // Fonts caching
  if (url.origin === 'https://fonts.googleapis.com' || url.origin === 'https://fonts.gstatic.com') {
    e.respondWith(
      caches.open(FONT_CACHE_NAME).then((cache) =>
        cache.match(e.request).then((cached) => {
          if (cached) return cached;
          return fetch(e.request).then((res) => {
            if (res && res.status === 200) cache.put(e.request, res.clone());
            return res;
          }).catch(() => new Response('', { status: 204 }));
        })
      )
    );
    return;
  }

  // HTML navigation requests: NETWORK-FIRST to ensure mobile always receives latest version
  const isHtmlNav = e.request.mode === 'navigate' ||
                    (e.request.headers.get('accept') && e.request.headers.get('accept').includes('text/html')) ||
                    url.pathname === '/' || url.pathname.endsWith('.html');

  if (isHtmlNav) {
    e.respondWith(
      fetch(e.request)
        .then((networkRes) => {
          if (networkRes && networkRes.status === 200) {
            const clone = networkRes.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(e.request, clone));
          }
          return networkRes;
        })
        .catch(() => caches.match(e.request).then((cached) => cached || caches.match('./index.html')))
    );
    return;
  }

  // Static assets: cache-first with network fallback
  if (url.origin === self.location.origin) {
    e.respondWith(
      caches.open(CACHE_NAME).then((cache) =>
        cache.match(e.request).then((cached) => {
          const networkFetch = fetch(e.request)
            .then((networkRes) => {
              if (networkRes && networkRes.status === 200) cache.put(e.request, networkRes.clone());
              return networkRes;
            })
            .catch(() => cached);
          return cached || networkFetch;
        })
      )
    );
  }
});
