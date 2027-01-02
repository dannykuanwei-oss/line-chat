// 《防詐守門員》離線用的 Service Worker：把網站本身的檔案存起來，沒網路也能打開。
// 只快取本網站的檔案；Gmail、Google 登入等外部連線一律不經過快取。
const CACHE = "mmg-v9";
const FILES = [
  "./", "./index.html", "./privacy.html", "./manifest.webmanifest", "./icon128.png",
  "./css/app.css",
  "./js/config.js", "./js/risk.js", "./js/ext.js", "./js/mail.js", "./js/gmail-api.js", "./js/store.js", "./js/app.js",
  "./icons/icon-192.png", "./icons/icon-512.png", "./icons/maskable-512.png", "./icons/apple-touch-icon.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// 先用網路拿最新版，失敗（離線）才用快取
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(
    fetch(e.request).then((res) => {
      if (res.ok && FILES.some((f) => new URL(f, self.registration.scope).pathname === url.pathname)) {
        const copy = res.clone();
        // 存的時候去掉 ?後面的參數（分享進來的網址不留在快取裡）
        caches.open(CACHE).then((c) => c.put(url.origin + url.pathname, copy));
      }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match("./index.html")))
  );
});
