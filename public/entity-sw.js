/* Clinic (entity) service worker: presence only, so one business page
   (e.g. /e/awass-dental/) is installable as its own app — separate from
   the Hajz directory app at /. It deliberately caches nothing and passes
   every GET straight to the network, so it can never serve a stale page
   or interfere with bookings or payments. Registered by book.js from
   this office's own path with scope '<officePath>/'. */
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(fetch(event.request));
});
