/* Admin service worker: push notifications and an installable admin app.
   Prefix-agnostic: SW_BASE is '' at the domain root (single/hub mode) or
   '/e/<slug>' when the entity admin is served under that path. */
const SW_BASE = self.location.pathname.replace(/\/admin-sw\.js$/, '');
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

self.addEventListener('push', (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: event.data ? event.data.text() : '' };
  }
  event.waitUntil(
    self.registration.showNotification(data.title || 'New activity', {
      body: data.body || '',
      icon: '/img/icon-192.png',
      badge: '/img/icon-192.png',
      tag: data.tag || undefined,
      data: { url: data.url || `${SW_BASE}/admin` },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = new URL((event.notification.data && event.notification.data.url) || `${SW_BASE}/admin`, self.location.origin).href;
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if (c.url.startsWith(self.location.origin + `${SW_BASE}/admin`)) {
          c.focus();
          return c.navigate ? c.navigate(url) : null;
        }
      }
      return self.clients.openWindow(url);
    })
  );
});

// Network-first for the admin page, so it opens (read-only) when briefly offline.
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).pathname !== `${SW_BASE}/admin`) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open('admin-shell').then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req))
  );
});
