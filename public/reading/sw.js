const key = 'family-rewards-reading-shell-5';
const prefix = 'family-rewards-reading-shell-';
const paths = [
  '/reading/', '/reading/app.js', '/reading/views.js', '/reading/styles.css',
  '/reading/manifest.webmanifest', '/reading/icon-192.png', '/reading/icon-512.png',
  '/reading/tide-letters.webp', '/request-id.js',
];
const shell = new Set(paths);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(key).then((cache) => cache.addAll(paths)));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((keys) => Promise.all(keys.filter((name) => name.startsWith(prefix) && name !== key)
      .map((name) => caches.delete(name)))),
    self.clients.claim(),
  ]));
});

self.addEventListener('fetch', (event) => {
  const { url, method } = event.request;
  const address = new URL(url);
  if (method !== 'GET' || address.origin !== self.location.origin) return;
  const path = address.pathname;
  if (!shell.has(path)) return;
  event.respondWith(fetch(event.request).catch(async () => (await caches.open(key)).match(path)));
});
