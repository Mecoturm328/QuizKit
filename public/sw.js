// QuizKit service worker.
//
// Deliberately conservative: a quiz app whose answers and progress live in
// PostgreSQL must never show stale data, so nothing under /api is touched and
// the app shell is fetched from the network first. The only thing served from
// the cache first is /assets/*, which Vite fingerprints, so a cached file can
// never be the wrong version of itself.
//
// Its other job is to make the app installable: Chrome only offers "install"
// for a page whose service worker answers a navigation while offline.
const CACHE = 'quizkit-shell-v1';
const SHELL = '/index.html';
const PRECACHE = [SHELL, '/favicon.svg', '/icon-192.png', '/icon-512.png', '/manifest.webmanifest'];

self.addEventListener('install', event => {
  event.waitUntil(
    caches
      .open(CACHE)
      // A missing file must not fail the whole install, so each one is added on its own.
      .then(cache => Promise.all(PRECACHE.map(url => cache.add(url).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches
      .keys()
      .then(keys => Promise.all(keys.filter(key => key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  // Questions, answers, progress and AI replies are always live.
  if (url.pathname.startsWith('/api/')) return;

  // Fingerprinted build output: the name identifies the contents exactly.
  if (url.pathname.startsWith('/assets/')) {
    event.respondWith(
      caches.match(request).then(
        hit =>
          hit ||
          fetch(request).then(response => {
            if (response.ok) {
              const copy = response.clone();
              caches.open(CACHE).then(cache => cache.put(request, copy));
            }
            return response;
          })
      )
    );
    return;
  }

  // Navigations: network first so a deploy is picked up immediately, with the
  // cached shell as the offline fallback. The SPA serves index.html for every
  // route, so one cached shell covers them all.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then(response => {
          // Only the SPA shell may be stored under SHELL. A top-level
          // navigation straight to /examples/template.csv, /favicon.svg or
          // /manifest.webmanifest is also mode === 'navigate' and returns 200,
          // and caching one of those would serve it in place of the whole app
          // on the next offline visit.
          if (response.ok && (response.headers.get('content-type') || '').includes('text/html')) {
            const copy = response.clone();
            caches.open(CACHE).then(cache => cache.put(SHELL, copy));
          }
          return response;
        })
        .catch(() => caches.match(SHELL).then(hit => hit || Response.error()))
    );
  }
});
