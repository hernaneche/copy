const prefix = "look-mom-" + self.registration.scope;
const version = prefix + "-9";
const assets = ["./", "index.html", "style.css", "app.js", "icon.svg", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "vendor/space-grotesk-latin-wght-normal.woff2",
  "vendor/qrcode.js", "vendor/jsQR.js"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(version)
    .then(cache => cache.addAll(assets.map(url => new Request(url, { cache: "reload" }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener("activate", event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(prefix + "-") && key !== version).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  event.respondWith(caches.open(version).then(async cache => {
    const saved = await cache.match(event.request, { ignoreSearch: true });
    return saved || fetch(event.request);
  }));
});
