/* Krikbuzz Live Service Worker — Offline PWA Scorecard & Wicket Web Push */

const SHELL_CACHE = 'krikbuzz-shell-v1';
const SCORECARD_CACHE = 'krikbuzz-scorecard-v1';
const ACTIVE_CACHES = [SHELL_CACHE, SCORECARD_CACHE];

const MAX_SHELL_ENTRIES = 60;
const MAX_SCORECARD_ENTRIES = 20;

const CORE_SHELL_URLS = [
  '/',
  '/index.html',
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
];

function isPublicMatchApiRequest(url, request) {
  if (request.headers && request.headers.has('authorization')) {
    return false;
  }
  const path = url.pathname;
  // Strictly cache ONLY public match list and public match detail/scoreboard.
  // Never cache /api/auth/*, /api/push/*, /balls, /chat, /predictions, /ask, /leaderboard, /summaries, or /simulate.
  return path === '/api/matches' || /^\/api\/matches\/[a-z0-9-]+$/i.test(path);
}

function isStaticAssetPath(pathname) {
  return (
    pathname.startsWith('/assets/') ||
    pathname === '/manifest.webmanifest' ||
    pathname === '/icon.svg' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png'
  );
}

async function trimCache(cacheName, maxEntries) {
  try {
    const cache = await caches.open(cacheName);
    const keys = await cache.keys();
    if (keys.length <= maxEntries) return;
    const toDelete = keys.slice(0, keys.length - maxEntries);
    await Promise.all(toDelete.map((req) => cache.delete(req)));
  } catch {
    // Cache cleanup failure must never break request handling.
  }
}

async function safeCachePut(cacheName, request, response, maxEntries) {
  if (!response || !response.ok || response.type === 'opaque') return;
  try {
    const cache = await caches.open(cacheName);
    await cache.put(request, response);
    await trimCache(cacheName, maxEntries);
  } catch {
    // Ignore storage quota or cache errors safely.
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) =>
        Promise.allSettled(
          CORE_SHELL_URLS.map((url) =>
            cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
          )
        )
      )
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((names) =>
        Promise.all(
          names
            .filter((name) => !ACTIVE_CACHES.includes(name))
            .map((name) => caches.delete(name))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  if (url.origin !== self.location.origin) return;

  // 1. Public match detail/list API: network-first with bounded cache fallback.
  if (url.pathname.startsWith('/api/')) {
    if (!isPublicMatchApiRequest(url, request)) {
      return; // Never intercept or cache auth/private/mutation API routes.
    }
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              safeCachePut(SCORECARD_CACHE, request, copy, MAX_SCORECARD_ENTRIES)
            );
          }
          return response;
        })
        .catch(() => caches.match(request))
        .then((result) => result || Response.error())
    );
    return;
  }

  // 2. Navigation requests: network-first, falling back to cached app shell.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            event.waitUntil(
              safeCachePut(SHELL_CACHE, '/index.html', copy, MAX_SHELL_ENTRIES)
            );
          }
          return response;
        })
        .catch(async () => {
          const cachedIndex = await caches.match('/index.html');
          if (cachedIndex) return cachedIndex;
          const cachedRoot = await caches.match('/');
          return cachedRoot || Response.error();
        })
    );
    return;
  }

  // 3. Built static app shell assets: cache-first with bounded background update.
  if (isStaticAssetPath(url.pathname)) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const networkFetch = fetch(request)
          .then((response) => {
            if (response.ok) {
              const copy = response.clone();
              event.waitUntil(
                safeCachePut(SHELL_CACHE, request, copy, MAX_SHELL_ENTRIES)
              );
            }
            return response;
          })
          .catch(() => cached || Response.error());

        return cached || networkFetch;
      })
    );
  }
});

/* --- Existing Wicket Web Push Notification Handlers (preserved) --- */

self.addEventListener('push', (event) => {
  if (!event.data) {
    return;
  }

  let payload;
  try {
    payload = event.data.json();
  } catch {
    payload = {
      title: 'WICKET!',
      body: event.data.text() || 'A wicket has fallen in your subscribed match.',
      data: { url: '/' },
    };
  }

  const title = typeof payload?.title === 'string' ? payload.title : 'WICKET!';
  const options = {
    body:
      typeof payload?.body === 'string'
        ? payload.body
        : 'A wicket has fallen in your subscribed match.',
    tag: typeof payload?.tag === 'string' ? payload.tag : 'krikbuzz-wicket',
    renotify: false,
    data: {
      matchId: payload?.data?.matchId || '',
      seq: payload?.data?.seq ?? null,
      url:
        typeof payload?.data?.url === 'string' && payload.data.url.startsWith('/')
          ? payload.data.url
          : '/',
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();

  const rawUrl = event.notification?.data?.url || '/';
  const targetUrl =
    typeof rawUrl === 'string' && rawUrl.startsWith('/') ? rawUrl : '/';
  const absoluteTarget = new URL(targetUrl, self.location.origin).href;

  event.waitUntil(
    self.clients
      .matchAll({ type: 'window', includeUncontrolled: true })
      .then((windowClients) => {
        for (const client of windowClients) {
          if (new URL(client.url).origin === self.location.origin) {
            return client.focus().then((focused) => {
              if (focused && 'navigate' in focused) {
                return focused.navigate(absoluteTarget);
              }
              return focused;
            });
          }
        }
        return self.clients.openWindow(absoluteTarget);
      })
  );
});
