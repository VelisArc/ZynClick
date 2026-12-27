const CACHE_PREFIXES = ['zynclick-static-'];

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => CACHE_PREFIXES.some((prefix) => String(key || '').startsWith(prefix)))
          .map((key) => caches.delete(key))
      );

      await self.registration.unregister();

      const clients = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true
      });
      await Promise.all(
        clients.map((client) => {
          if (typeof client.navigate === 'function') {
            return client.navigate(client.url).catch(() => undefined);
          }
          return Promise.resolve();
        })
      );
    })()
  );
});
