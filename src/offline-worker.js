const cacheName = 'jug-ledger-shell-__BUILD_ID__'
const assets = __PRECACHE_ASSETS__

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(cacheName)
    await cache.addAll(['/', ...assets])
    await self.skipWaiting()
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys()
    const previous = names.filter((name) => name.startsWith('jug-ledger-shell-') && name !== cacheName)
    await Promise.all(previous.map((name) => caches.delete(name)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url)
  if (event.request.method !== 'GET' || url.origin !== self.location.origin) return

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(async () => {
      const cache = await caches.open(cacheName)
      return await cache.match('/') ?? Response.error()
    }))
  } else if (assets.includes(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open(cacheName)
      return await cache.match(url.pathname) ?? fetch(event.request)
    })())
  }
})
