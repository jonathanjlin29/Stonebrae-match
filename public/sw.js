const CACHE_NAME = "stonebrae-shell-v2"
const OFFLINE_URL = "/offline"

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll([OFFLINE_URL, "/"])))
  self.skipWaiting()
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

function putInCache(request, response) {
  if (!response.ok) return
  const copy = response.clone()
  caches.open(CACHE_NAME).then((cache) => cache.put(request, copy))
}

self.addEventListener("fetch", (event) => {
  if (event.request.method !== "GET") return
  const url = new URL(event.request.url)
  if (url.origin !== self.location.origin) return

  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request)
        .then((response) => {
          putInCache(event.request, response)
          return response
        })
        .catch(async () => (await caches.match(event.request)) || (await caches.match(OFFLINE_URL))),
    )
    return
  }

  // Content-hashed build assets never change, so cache-first is safe for them only.
  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(event.request).then(
        (cached) =>
          cached ||
          fetch(event.request).then((response) => {
            putInCache(event.request, response)
            return response
          }),
      ),
    )
    return
  }

  // Everything else (RSC payloads, images, API data): network first, cache as offline fallback.
  event.respondWith(
    fetch(event.request)
      .then((response) => {
        putInCache(event.request, response)
        return response
      })
      .catch(async () => (await caches.match(event.request)) || Response.error()),
  )
})

self.addEventListener("message", (event) => {
  if (event.data?.type === "SKIP_WAITING") self.skipWaiting()
})
