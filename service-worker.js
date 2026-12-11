// Service worker نقطة: الملفات الأساسية من الكاش، والتحديثات من الشبكة الأول.
const CACHE_NAME = "noqta-shell-v15";
const SHELL = [
  "./",
  "./index.html",
  "./css/style.css",
  "./css/app.css",
  "./js/app.js",
  "./js/shared.js",
  "./js/config.js",
  "./assets/logo.svg",
  "./assets/icon-192.png",
  "./manifest.json",
  "./pages/reset.html",
  "./pages/admin.html",
  "./pages/profile.html",
  "./pages/privacy.html",
  "./pages/terms.html",
  "./css/admin.css",
  "./css/profile.css",
  "./js/admin.js",
  "./js/profile.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;
  const fresh = ["document", "script", "style"].includes(request.destination);
  event.respondWith(
    (fresh
      ? fetch(request).then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          return response;
        })
      : caches.match(request).then((cached) => cached || fetch(request))
    ).catch(() => caches.match(request).then((cached) => cached || caches.match("./index.html"))),
  );
});
