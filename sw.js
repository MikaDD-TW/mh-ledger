// MH 記帳本 service worker：讓 App 秒開、沒網路也打得開。
// 畫面檔案用「先給快取、背景更新」。背景抓到的 index.html 跟快取不一樣時，
// 通知頁面顯示「有新版本」，使用者按「更新」就換成新版（不按的話，下次打開也會是新版）。
// 記帳資料不經過這裡（是 POST 到 Apps Script），離線時由頁面自己暫存。
const SHELL_CACHE = 'mh-ledger-shell-v2';
const FONT_CACHE = 'mh-ledger-fonts-v1';
const SHELL = ['./', 'manifest.webmanifest', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/favicon-32.png'];

self.addEventListener('install', (event) => {
  // cache: 'reload'：跳過瀏覽器自己的 HTTP 快取，確定裝進來的是伺服器上最新的檔案
  event.waitUntil(
    caches.open(SHELL_CACHE)
      .then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('mh-ledger-') && k !== SHELL_CACHE && k !== FONT_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// 網路太快時，新版會在頁面開始聽訊息之前就抓完；先記著，等頁面用 mh-check 來問
let updateReady = false;
self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'mh-check' && updateReady && event.source) event.source.postMessage({ type: 'mh-update' });
});

function announceUpdate() {
  updateReady = true;
  return self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    .then((list) => list.forEach((c) => c.postMessage({ type: 'mh-update' })));
}

function staleWhileRevalidate(event, key, networkUrl, notify) {
  return caches.open(SHELL_CACHE).then((cache) =>
    cache.match(key, { ignoreSearch: true }).then((cached) => {
      // 交給頁面的那份 body 會被讀掉，所以要比對內容的話先留一份
      const before = notify && cached ? cached.clone() : null;
      const network = fetch(networkUrl, { cache: 'no-cache' })
        .then(async (res) => {
          if (!res || !res.ok) return res;
          let changed = false;
          if (before) {
            const [a, b] = await Promise.all([before.text(), res.clone().text()]);
            changed = a !== b;
          }
          await cache.put(key, res.clone());
          if (changed) await announceUpdate();
          return res;
        })
        .catch(() => null);
      event.waitUntil(network);
      return cached || network.then((res) => res || new Response('離線中，也還沒有快取', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }));
    })
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  if (url.origin === self.location.origin) {
    if (url.pathname.endsWith('/sw.js')) return;
    if (req.mode === 'navigate') {
      // 網址上的 ?me=&k=&u= 只給頁面自己讀，不送去伺服器，也不當快取的 key
      const root = new URL('./', self.registration.scope).href;
      updateReady = false;
      event.respondWith(staleWhileRevalidate(event, root, root, true));
      return;
    }
    const clean = url.origin + url.pathname;
    event.respondWith(staleWhileRevalidate(event, clean, clean, false));
    return;
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(
      caches.open(FONT_CACHE).then((cache) =>
        cache.match(req).then((hit) => hit || fetch(req).then((res) => { if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone()); return res; }))
      )
    );
  }
});
