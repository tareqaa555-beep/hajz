/* Directory (front door) service worker: presence only, so the single
   Hajz link at / is installable. It deliberately caches nothing and
   passes every GET straight to the network, so it can never serve a
   stale page or interfere with entity pages, shop admins (which have
   their own longer-scoped admin SW), bookings or payments. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
