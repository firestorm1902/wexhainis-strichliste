/* Service Worker: hält die App offline startbar.
   Firestore selbst puffert Buchungen eigenständig (IndexedDB). */
const VERSION = 'strichliste-v2.184.1';
const FB = 'https://www.gstatic.com/firebasejs/13.4.0/';
const CORE = [
  './',
  './index.html',
  './index_min.js',
  './manifest.webmanifest',
  '/wexhainis-stundentracker/core/wex-core.css',
  '/wexhainis-stundentracker/core/wex-base.js',
  '/wexhainis-stundentracker/core/wex-core.js',
  '/wexhainis-stundentracker/core/wex-bon.js',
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
    // nur eigene alte Stände löschen – die anderen Wexhainer Apps liegen im selben Speicher
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('strichliste-') && k !== VERSION).map(k => caches.delete(k))))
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
        .then(res => { if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put('./index.html', copy)); } return res; })   // nie die 404-Seite als Startseite merken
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

  // Gemeinsame Bausteine (WexCore aus dem Stundentracker-Ordner): erst Netz, damit sie zur App passen; offline aus dem Cache
  if (sameOrigin && url.pathname.indexOf('/wexhainis-stundentracker/core/') === 0) {
    event.respondWith(fetch(req, { cache: 'no-cache' }).then(res => { if (res && res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(req, copy)); } return res; }).catch(() => caches.open(VERSION).then(c => c.match(req)).then(r => r || caches.match(req))));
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
  const n = p.data || p.notification || p, title = n.title || 'Getränke-App';
  event.waitUntil(wexRcpt(n, 'r').then(() => self.registration.showNotification(title, { body: n.body || '', tag: n.tag || 'bell', data: { go: n.go || '' }, icon: new URL('icons/icon-192.png', self.registration.scope).href, badge: new URL('icons/badge-96.png', self.registration.scope).href, renotify: true }).then(() => wexRcpt(n)).catch(() => {})).then(wexRcptFlush));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  const go = (event.notification.data && event.notification.data.go) || '';
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const zu = { um: '/wexhainis-umzug/', sh: '/wexhainis-shop/' }[(/^(um|sh):/.exec(go) || [])[1]];
    if (zu) {   // Nachricht von WexUmzug (z. B. Warteliste nachgerückt) oder WexShop: dort öffnen
      const u = list.find(x => x.frameType !== 'nested' && new URL(x.url).pathname.startsWith(zu)), g = go.slice(3);
      if (u) { u.postMessage({ go: g }); return u.focus(); }
      return self.clients.openWindow(zu + '?go=' + encodeURIComponent(g));
    }
    const c = list.find(x => x.url.startsWith(self.registration.scope));
    if (c) { if (go) c.postMessage({ go }); return c.focus(); }
    return self.clients.openWindow('./' + (go ? '?go=' + encodeURIComponent(go) : ''));
  }));
});

// Fehlersuche: Ersetzt das System das Push-Abo (z. B. nach einem Neustart), merkt sich das der Service Worker; die App meldet es beim nächsten Öffnen
self.addEventListener('pushsubscriptionchange', event => {
  event.waitUntil((async () => { try {
    const c = await caches.open('wex-diag'), k = self.registration.scope + '__diag', r = await c.match(k), a = r ? await r.json() : [];
    a.push({ t: Date.now(), n: event.newSubscription ? 1 : 0 }); await c.put(k, new Response(JSON.stringify(a.slice(-5))));
  } catch (e) {} })());
});

// Push-Kennung im Hintergrund erneuern (Periodic Background Sync): Löscht der Browser das Push-Abo (z. B. Chrome auf dem Pixel beim Neustart),
// meldet der Service Worker das Handy selbst neu an – ohne dass die App geöffnet wird. Zugangsdaten legt die App beim Öffnen in den Cache 'wex-diag'.
async function wexRenew() {
  const c = await caches.open('wex-diag'), reg = self.registration, sc = reg.scope;
  const log = async r => { try { const k = sc + '__bg', x = await c.match(k), a = x ? await x.json() : []; a.push({ t: Date.now(), r }); await c.put(k, new Response(JSON.stringify(a.slice(-5)))); } catch (e) {} return r; };
  try {
    const rr = await c.match(sc + '__renew'); if (!rr) return log('keine Daten');
    const g = await rr.json();
    const b64 = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); return Uint8Array.from(atob(s + '='.repeat((4 - s.length % 4) % 4)), ch => ch.charCodeAt(0)); };
    const send = async t => {
      const r = await fetch('https://europe-west3-' + g.p + '.cloudfunctions.net/pushRenew', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: g.app, u: g.u, d: g.d, s: g.s, t }) });
      if (!r.ok) throw new Error('Server ' + r.status);
      await c.delete(sc + '__pend');
    };
    let sub = await reg.pushManager.getSubscription();
    if (sub) { const pe = await c.match(sc + '__pend'); if (pe) { await send((await pe.json()).t); return log('Kennung nachgemeldet'); } return log('Abo ok'); }
    const key = b64(g.v);
    if ((await reg.pushManager.permissionState({ userVisibleOnly: true, applicationServerKey: key })) !== 'granted') return log('keine Erlaubnis');
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    const j = sub.toJSON(), hd = { 'Content-Type': 'application/json', Accept: 'application/json', 'x-goog-api-key': g.k };
    const fb = crypto.getRandomValues(new Uint8Array(17)); fb[0] = 0x70 | (fb[0] & 0x0f);
    const fid = btoa(String.fromCharCode.apply(null, fb)).replace(/\+/g, '-').replace(/\//g, '_').slice(0, 22);
    const ir = await fetch('https://firebaseinstallations.googleapis.com/v1/projects/' + g.p + '/installations', { method: 'POST', headers: hd, body: JSON.stringify({ fid, authVersion: 'FIS_v2', appId: g.a, sdkVersion: 'w:0.6.18' }) });
    if (!ir.ok) throw new Error('Installation ' + ir.status);
    const at = (await ir.json()).authToken.token;
    const fr = await fetch('https://fcmregistrations.googleapis.com/v1/projects/' + g.p + '/registrations', { method: 'POST', headers: Object.assign({ 'x-goog-firebase-installations-auth': 'FIS ' + at }, hd), body: JSON.stringify({ web: { endpoint: sub.endpoint, auth: j.keys.auth, p256dh: j.keys.p256dh, applicationPubKey: g.v } }) });
    if (!fr.ok) throw new Error('FCM ' + fr.status);
    const tok = (await fr.json()).token; if (!tok) throw new Error('ohne Kennung');
    await c.put(sc + '__pend', new Response(JSON.stringify({ t: tok })));
    await send(tok);
    return log('neu angemeldet');
  } catch (e) { return log('Fehler: ' + String(e && (e.message || e)).slice(0, 60)); }
}
self.addEventListener('periodicsync', event => { if (event.tag === 'wex-renew') event.waitUntil(wexRenew().then(wexRcptFlush)); });
// Empfangsquittung für Test-Pushes (Push mit rid): Der Service Worker merkt sich, wann die Meldung angezeigt wurde, und meldet das dem Server
// (pushReceipt). Ist das Handy gerade offline, bleibt die Quittung in der Warteschlange (Cache 'wex-diag') und geht beim nächsten Start/Push nach.
async function wexRq(c, sc) { try { const r = await c.match(sc + '__rq'); return r ? await r.json() : []; } catch (e) { return []; } }
async function wexRcptFlush() {
  try {
    // Jede Quittung ist ein eigener Cache-Eintrag (__rq/<rid>): so überschreiben sich gleichzeitig eintreffende Pushes nicht gegenseitig
    const c = await caches.open('wex-diag'), sc = self.registration.scope, pre = sc + '__rq/', ks = (await c.keys()).filter(k => k.url.startsWith(pre));
    for (const k of ks) {
      let x; try { x = await (await c.match(k)).json(); } catch (e) { await c.delete(k); continue; }
      try {
        const r = await fetch('https://europe-west3-' + x.p + '.cloudfunctions.net/pushReceipt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(x) });
        if (!((r.status >= 500 || r.status === 403) && Date.now() - x.g < 2 * 864e5)) await c.delete(k);
      } catch (e) { if (Date.now() - x.g > 2 * 864e5) await c.delete(k); }
    }
  } catch (e) {}
}
async function wexRcpt(n, st) {
  try {
    if (!n || !n.rid) return;
    const c = await caches.open('wex-diag'), sc = self.registration.scope, rr = await c.match(sc + '__renew'); if (!rr) return;
    const g = await rr.json(); if (!g || !g.u || !g.d || !g.s || !g.p || !g.app) return;
    await c.put(sc + '__rq/' + String(n.rid) + (st ? '.r' : ''), new Response(JSON.stringify({ st: st || '', app: g.app, u: g.u, d: g.d, s: g.s, p: g.p, rid: String(n.rid), ts: +n.ts || 0, g: Date.now() })));
  } catch (e) {}
  return st ? undefined : wexRcptFlush();
}
// Signal „App geöffnet“ (höchstens alle 3 Min.): Der Server beendet damit das Nachsenden offener Meldungen an dieses Mitglied in dieser App
async function wexOpenSignal() {
  try {
    const c = await caches.open('wex-diag'), sc = self.registration.scope, rr = await c.match(sc + '__renew'); if (!rr) return;
    const g = await rr.json(); if (!g || !g.u || !g.d || !g.s || !g.p || !g.app) return;
    const lr = await c.match(sc + '__open'), last = lr ? (+(await lr.text()) || 0) : 0; if (Date.now() - last < 3 * 60000) return;
    await c.put(sc + '__open', new Response(String(Date.now())));
    await fetch('https://europe-west3-' + g.p + '.cloudfunctions.net/pushReceipt', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ app: g.app, u: g.u, d: g.d, s: g.s, rid: 'open', g: Date.now() }) });
  } catch (e) {}
}
self.addEventListener('message', e => { if (e.data === 'wex-flush') e.waitUntil(wexRcptFlush().then(wexOpenSignal)); });

