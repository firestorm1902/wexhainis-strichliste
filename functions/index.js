/* Push-Nachrichten der Getränke-Strichliste (Firebase Cloud Messaging).
   Vier Auslöser:
   1. Neuer Antrag auf Begleichung        → Kassenwart und Super-Admin
   2. Antrag gebucht / abgelehnt          → die antragstellende Person
   3. Gebuchte Zahlung storniert          → die Person
   4. Neue Zahlungsaufforderung           → die Person
   Die Handys tragen ihre Kennung selbst in pushTokens/{Nutzer-ID} ein (App ab v2.40.0). */
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');

initializeApp();
const db = getFirestore();

// Entspricht dem Standort der Firestore-Datenbank (europe-west3, Frankfurt).
const REGION = 'europe-west3';
const SUPER_UIDS = ['M6oUtrEDdAd7dKlrOGxdUezuSsE3'];
const opt = { region: REGION };
const eur = n => (+n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

async function kasseUids() {
  const s = await db.collection('users').where('role', '==', 'kasse').get();
  const ok = s.docs.filter(d => { const u = d.data(); return !u.blocked && !u.slBlock && !u.deleted && !u.pending; }).map(d => d.id);
  return [...new Set([...ok, ...SUPER_UIDS])];
}

async function pushTo(uids, p) {
  const list = [...new Set(uids)].filter(Boolean);
  const snaps = await Promise.all(list.map(u => db.collection('pushTokens').doc(u).get()));
  const owner = {}, tokens = [];
  snaps.forEach(s => { if (!s.exists) return; (s.data().tokens || []).forEach(t => { if (typeof t === 'string' && !owner[t]) { owner[t] = s.id; tokens.push(t); } }); });
  if (!tokens.length) return;
  const data = { title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), tag: String(p.tag || 'bell') };
  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    const res = await getMessaging().sendEachForMulticast({ tokens: chunk, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } });
    // ungültige Kennungen (App gelöscht, Erlaubnis entzogen) aufräumen
    const dead = {};
    res.responses.forEach((r, k) => {
      const c = r.error && r.error.code;
      if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') (dead[owner[chunk[k]]] = dead[owner[chunk[k]]] || []).push(chunk[k]);
    });
    await Promise.all(Object.keys(dead).map(async u => {
      const ref = db.collection('pushTokens').doc(u), s = await ref.get();
      if (s.exists) await ref.update({ tokens: (s.data().tokens || []).filter(t => !dead[u].includes(t)) });
    }));
  }
}

// 1. Neuer Antrag → Kasse
exports.pushNeuerAntrag = onDocumentCreated({ ...opt, document: 'payreq/{id}' }, async event => {
  const r = event.data && event.data.data(); if (!r || r.status !== 'open') return;
  const uids = (await kasseUids()).filter(u => u !== r.uid);
  await pushTo(uids, { title: '💶 Antrag auf Begleichung', body: (r.name || 'Jemand') + ': ' + eur(r.amt), go: 'kasse', tag: 'req-new' });
});

// 2. + 3. Antwort auf Antrag bzw. Storno → Mitglied
exports.pushAntragAntwort = onDocumentUpdated({ ...opt, document: 'payreq/{id}' }, async event => {
  const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid) return;
  if (b.status === 'open' && a.status === 'ok') return pushTo([a.uid], { title: 'Begleichung gebucht ✓', body: eur(a.amt), go: 'konto', tag: 'myreq' });
  if (b.status === 'open' && a.status === 'no') return pushTo([a.uid], { title: 'Begleichung abgelehnt', body: eur(a.amt) + (a.reason ? ' – ' + String(a.reason).slice(0, 80) : ''), go: 'konto', tag: 'myreq' });
  if (b.status === 'ok' && a.status === 'no' && a.reason === 'Zahlung storniert') return pushTo([a.uid], { title: 'Zahlung storniert', body: eur(a.amt) + ' ist wieder offen', go: 'konto', tag: 'myreq' });
});

// 4. Zahlungsaufforderung → Mitglied (auch beim Ersetzen einer bestehenden)
exports.pushAufforderung = onDocumentWritten({ ...opt, document: 'payask/{uid}' }, async event => {
  const a = event.data.after && event.data.after.data(); if (!a) return;
  const b = event.data.before && event.data.before.data();
  if (b && b.t === a.t) return; // nur echte neue Aufforderung, nicht „gelesen“-Markierung
  await pushTo([event.params.uid], { title: '📨 Zahlungsaufforderung', body: 'Bitte ' + eur(a.amt) + ' überweisen', go: 'konto', tag: 'myask' });
});
