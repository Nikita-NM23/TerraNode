/* TerraNode offline cache: keeps the app shell available when the phone loses the
   rover's Wi-Fi for a moment. Live data (/api/...) is never cached. Only runs on
   HTTPS or localhost, as browsers require. */
const CACHE = "terranode-v1";
const SHELL = ["./", "index.html", "style.css", "app.js", "planner.js", "mock.js", "manifest.webmanifest",
  "vendor/leaflet.js", "vendor/leaflet.css", "icons/icon-192.png",
  "vendor/fonts/plus-jakarta-sans-latin-400-normal.woff2", "vendor/fonts/plus-jakarta-sans-latin-600-normal.woff2",
  "vendor/fonts/plus-jakarta-sans-latin-700-normal.woff2", "vendor/fonts/plus-jakarta-sans-latin-800-normal.woff2"];
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL))); self.skipWaiting(); });
self.addEventListener("activate", (e) => { e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))); self.clients.claim(); });
self.addEventListener("fetch", (e) => {
  const u = new URL(e.request.url);
  if (u.origin !== location.origin || u.pathname.includes("/api/") || e.request.method !== "GET") return;
  e.respondWith(fetch(e.request).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request)));
});
