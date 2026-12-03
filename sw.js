// 讓 App 沒網路也打得開，同時確保每次打開都是最新版。
// 做法：先抓網路上的最新檔案，1.5 秒內沒回應或沒網路，就用手機裡上次存的版本。
// 只處理 App 本身的檔案；帳單資料由 App 自己存在手機上，不經過這裡。
const CACHE = 'cm-shell-v2.6';
const SHELL = [
  './', './index.html', './css/app.css?v=2.6', './js/app.js?v=2.6', './js/api.js', './js/engine.js', './rules.json',
  './manifest.json', './icon-192.png', './icon-512.png', './apple-touch-icon.png'
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isPage = e.request.mode === 'navigate';
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const cached = () => c.match(isPage ? './index.html' : e.request, { ignoreSearch: isPage });
    try {
      const res = await Promise.race([
        fetch(e.request, { cache: 'no-cache' }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 1500))
      ]);
      if (res && res.ok) c.put(isPage ? './index.html' : e.request, res.clone());
      return res;
    } catch (err) {
      return (await cached()) || fetch(e.request);
    }
  })());
});
