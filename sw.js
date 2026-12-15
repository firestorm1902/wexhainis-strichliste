/* Service Worker: hält die App offline startbar.
   Firestore selbst puffert Buchungen eigenständig (IndexedDB). */
const VERSION = 'strichliste-v2.82.8';
const FB = 'https://www.gstatic.com/firebasejs/13.4.0/';
const CORE = [
  './',
  './index.html',
  './index_min.js',
  './manifest.webmanifest',
  './icons/icon.svg',
  './icons/icon-192.png',
  './icons/badge-96.png',
  './icons/icon-512.png',
  './icons/icon-96.webp',
  './icons/icon-192.webp',
  './icons/maskable-192.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
  './icons/favicon-32.png',
  './icons/sc-scan.png',
  './icons/sc-konto.png',
  './icons/sc-req.png',
  './icons/sc-msg.png',
  './icons/sc-admin.png',
  './sounds/bier-1.mp3',
  './sounds/bier-2.mp3',
  './sounds/bier-3.mp3',
  './sounds/bier-4.mp3',
  './sounds/wein-1.mp3',
  './sounds/wein-2.mp3',
  './sounds/wein-3.mp3',
  './sounds/wein-4.mp3',
  './sounds/wein-5.mp3',
  './sounds/soft-1.mp3',
  './sounds/soft-2.mp3',
  './sounds/wasser-1.mp3',
  './sounds/wasser-2.mp3',
  './demo/guide.js',
  './demo/seed.js',
  './demo/firebase-app.js',
  './demo/firebase-auth.js',
  './demo/firebase-firestore.js',
  FB + 'firebase-app.js',
  FB + 'firebase-auth.js',
  FB + 'firebase-firestore.js'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(VERSION)
      .then(cache => Promise.all(CORE.map(url => cache.add(new Request(url, { cache: 'reload' })).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== VERSION && k !== 'wex-diag').map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;
  const cdn = ['www.gstatic.com', 'unpkg.com', 'fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname);
  // Datenbank- und Anmelde-Anfragen nie anfassen
  if (!sameOrigin && !cdn) return;

  // Seite selbst: erst Netz (für Updates), sonst Cache
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
        .then(res => { const copy = res.clone(); caches.open(VERSION).then(c => c.put('./index.html', copy)); return res; })
        .catch(() => caches.match('./index.html').then(r => r || caches.match('./')))
        // App-Verknüpfungen wie ./?scan=1 offline ebenfalls auf die gecachte Seite
    );
    return;
  }

  // Übungsmodus (demo/): erst Netz, damit nach einem Update nie alte Übungsdateien laufen; offline aus dem Cache
  if (sameOrigin && url.pathname.indexOf('/demo/') >= 0) {
    event.respondWith(fetch(req, { cache: 'no-cache' }).then(res => { if (res && res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); } return res; }).catch(() => caches.match(req)));
    return;
  }

  // Skripte: aus dem Cache, im Hintergrund aktualisieren
  event.respondWith(
    caches.match(req).then(cached => {
      const net = fetch(req).then(res => {
        if (res && (res.ok || res.type === 'opaque')) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); }
        return res;
      }).catch(() => cached);
      return cached || net;
    })
  );
});

// Benachrichtigung antippen: App nach vorne holen und an die passende Stelle springen
// Push von Firebase Cloud Messaging (Server-Teil functions/): immer als Benachrichtigung anzeigen (iOS verlangt das)
self.addEventListener('push', event => {
  let p = {};
  try { p = event.data ? event.data.json() : {}; } catch (e) { try { p = { body: event.data.text() }; } catch (e2) {} }
  const n = p.data || p.notification || p, title = n.title || 'Getränke-Strichliste';
  event.waitUntil(self.registration.showNotification(title, { body: n.body || '', tag: n.tag || 'bell', data: { go: n.go || '' }, icon: 'icons/icon-192.png', badge: 'icons/badge-96.png', renotify: true }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const go = (event.notification.data && event.notification.data.go) || '';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const c = list.find(x => x.url.startsWith(self.registration.scope));
    if (c) { if (go) c.postMessage({ go }); return c.focus(); }
    const map = { admin: 'admin', myreq: 'req', mymsg: 'msg', konto: 'konto', kasse: 'kasse' };
    return self.clients.openWindow('./' + (map[go] ? '?go=' + map[go] : ''));
  }));
});

// Fehlersuche: Ersetzt das System das Push-Abo (z. B. nach einem Neustart), merkt sich das der Service Worker; die App meldet es beim nächsten Öffnen
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => { try {
    const c = await caches.open('wex-diag'), k = self.registration.scope + '__diag', r = await c.match(k), a = r ? await r.json() : [];
    a.push({ t: Date.now(), n: event.newSubscription ? 1 : 0 }); await c.put(k, new Response(JSON.stringify(a.slice(-5))));
  } catch (e) {} })());
});
