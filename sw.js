// AeroPlus Schedule — Service Worker
// Same approach as AeroPlus Deco: the app shell is served from the cache so the
// app opens instantly and works offline; a fresh copy is fetched in the background.
// Bump CACHE_VERSION (and APP_VERSION in index.html) with every release:
// that is what makes the app show "New version available".
const CACHE_VERSION = '2026-12-14z2';
const CACHE_NAME = 'aeroplus-weather-' + CACHE_VERSION;

const CORE_ASSETS = ['./', './index.html', './manifest.json', './vendor/leaflet.js', './vendor/leaflet.css', './vendor/topojson-client.min.js', './vendor/countries-50m.json', './stations.json', './gramet.js'];
const EXTRA_ASSETS = ['./img/dot_green.png', './img/dot_blue.png', './img/dot_yellow.png', './img/dot_orange.png', './img/dot_red.png', './img/dot_grey.png', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache =>
      cache.addAll(CORE_ASSETS.map(u => new Request(u, { cache: 'reload' }))).then(() =>
        Promise.allSettled(EXTRA_ASSETS.map(u => cache.add(u)))
      )
    )
    // no skipWaiting here: the page shows "Update now" and the user decides
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys
        .filter(k => k.startsWith('aeroplus-weather-') && k !== CACHE_NAME)
        .map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (url.origin !== location.origin) return;   // never touch the AeroPlus API
  if (request.method !== 'GET') return;

  if (request.mode === 'navigate') {
    // network first, so a fresh page (title, icons, name) is always used when online;
    // the cached copy is used offline or when the network is slower than 3 seconds
    event.respondWith(
      caches.open(CACHE_NAME).then(cache => {
        const net = fetch(request, { cache: 'no-store' }).then(res => {
          if (res && res.status === 200) cache.put('./index.html', res.clone());
          return res;
        });
        const slow = new Promise(r => setTimeout(r, 3000)).then(() => cache.match('./index.html'));
        return Promise.race([net.catch(() => null), slow]).then(res => res
          || net.catch(() => null).then(r => r || cache.match('./index.html'))
          || caches.match('./index.html'));
      })
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(cached => cached || fetch(request).then(res => {
      if (res && res.status === 200 && res.type === 'basic') {
        const copy = res.clone();
        caches.open(CACHE_NAME).then(c => c.put(request, copy));
      }
      return res;
    }))
  );
});

self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});
