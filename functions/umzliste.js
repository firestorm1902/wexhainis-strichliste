/* WexUmzug: Teilnehmerliste einlesen (Umzug-Admins). Lesen und Zuordnen passiert in der App, hier nur Namen liefern und eintragen.
   umzListe (POST, angemeldet als Umzug-Admin oder Super-Admin):
     op names:  uid → voller Name. Sonst keine Mitgliedsdaten: Umzug-Admins dürfen users nicht lesen.
     op add:    { eid, list: [{ uid | name, k: 'bus' | 'self' | '' }] } trägt ein. Ohne Konto: uid = g_<Kennung aus dem Namen>, damit dieselbe Person
                bei jedem Umzug dieselbe Kennung hat. k '' = Anreise offen (umzSelf mit open: true). Wer schon selbst gewählt hat, wird nie geändert.
     op assign: { g, uid } hängt alle Einträge einer Person ohne Konto an ihr Konto. */
const { onRequest } = require('firebase-functions/v2/https');
const crypto = require('crypto');
const norm = n => String(n || '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]+/g, ' ').trim();
const guestId = n => 'g_' + crypto.createHash('sha256').update(norm(n)).digest('hex').slice(0, 16);
const guestName = n => { n = String(n || '').replace(/\s+/g, ' ').trim(); return /^[\p{L}][\p{L}\p{M}'’. -]{1,58}$/u.test(n) && norm(n) ? n : ''; };
const there = u => !!u && !u.pending && !u.deleted && !!u.name;
const bad = (m, c = 400) => Object.assign(new Error(m), { http: c });

async function add(db, by, eid, list) {
  if (typeof eid !== 'string' || !/^[\w-]{1,80}$/.test(eid)) throw bad('Termin fehlt');
  if (!Array.isArray(list) || !list.length || list.length > 120) throw bad('Liste leer oder zu lang (höchstens 120 Personen)');
  const col = c => db.collection(c), L = new Map();
  list.forEach(x => { const uid = x && typeof x.uid === 'string' && /^[\w-]{1,128}$/.test(x.uid) && !x.uid.startsWith('g_') ? x.uid : '', name = uid ? '' : guestName(x && x.name); if (!uid && !name) throw bad('Ungültiger Name in der Liste'); const id = uid || guestId(name); if (!L.has(id)) L.set(id, { uid: id, name, k: ['bus', 'self'].includes(x.k) ? x.k : '' }); });
  return db.runTransaction(async tx => {
    const ids = [...L.values()].filter(x => !x.name).map(x => x.uid), q = c => tx.get(col(c).where('eid', '==', eid));
    const [ev, seats, buses, selfs, nos] = await Promise.all([tx.get(col('umzuege').doc(eid)), q('umzSeat'), q('umzBus'), q('umzSelf'), q('umzNo')]), us = ids.length ? await tx.getAll(...ids.map(i => col('users').doc(i))) : [];
    if (!ev.exists) throw bad('Den Termin gibt es nicht mehr', 404);
    const e = ev.data(), U = {}, taken = new Set(seats.docs.map(d => d.data().n)), inBus = new Set(buses.docs.map(d => d.data().uid).concat(seats.docs.map(d => d.data().uid))), own = {}, no = new Set(nos.docs.map(d => d.data().uid)), t = Date.now();
    us.forEach(d => { if (there(d.data())) U[d.id] = d.data().name; }); selfs.docs.forEach(d => { own[d.data().uid] = d.data(); });
    const out = { bus: 0, self: 0, open: 0, full: 0, had: 0, gone: 0 }; let n = 1;
    L.forEach(x => {
      const name = x.name || U[x.uid]; if (!name) { out.gone++; return; }
      const cur = own[x.uid]; if (inBus.has(x.uid) || (cur && (!cur.open || !x.k))) { out.had++; return; }
      const id = eid + '_' + x.uid; let k = x.k;
      if (k === 'bus') { while (taken.has(n)) n++; if (e.bus !== true || n > (e.cap || 0)) { k = ''; out.full++; if (cur) return; } }
      if (k === 'bus') { tx.set(col('umzSeat').doc(eid + '_' + n), { eid, n, uid: x.uid, name, t, offer: false, by }); tx.set(col('umzBus').doc(id), { eid, uid: x.uid, n }); taken.add(n); if (cur) tx.delete(col('umzSelf').doc(id)); out.bus++; }
      else { tx.set(col('umzSelf').doc(id), Object.assign({ eid, uid: x.uid, name, t, by }, k ? {} : { open: true })); if (k) out.self++; else if (x.k !== 'bus') out.open++; }
      if (no.has(x.uid)) tx.delete(col('umzNo').doc(id));
    });
    return out;
  });
}
async function assign(db, g, uid) {
  if (!/^g_[0-9a-f]{16}$/.test(g || '') || typeof uid !== 'string' || !/^[\w-]{1,128}$/.test(uid) || uid.startsWith('g_')) throw bad('Ungültige Zuordnung');
  const col = c => db.collection(c);
  return db.runTransaction(async tx => {
    const q = (c, u) => tx.get(col(c).where('uid', '==', u)), [u, seats, selfs, mSeat, mSelf, mNo] = await Promise.all([tx.get(col('users').doc(uid)), q('umzSeat', g), q('umzSelf', g), q('umzSeat', uid), q('umzSelf', uid), q('umzNo', uid)]);
    if (!there(u.data())) throw bad('Das Konto gibt es nicht mehr', 404);
    const name = u.data().name, bus = new Set(mSeat.docs.map(d => d.data().eid)), self = {}, no = new Set(mNo.docs.map(d => d.data().eid)); mSelf.docs.forEach(d => { self[d.data().eid] = d.data(); }); let n = 0;
    const free = eid => { if (no.has(eid)) tx.delete(col('umzNo').doc(eid + '_' + uid)); };
    seats.docs.forEach(d => { const x = d.data(), s = self[x.eid]; tx.delete(col('umzBus').doc(x.eid + '_' + g)); n++;
      if (bus.has(x.eid) || (s && !s.open)) { tx.delete(d.ref); return; }   // hat sich schon selbst angemeldet: das gilt
      tx.update(d.ref, { uid, name }); tx.set(col('umzBus').doc(x.eid + '_' + uid), { eid: x.eid, uid, n: x.n }); if (s) tx.delete(col('umzSelf').doc(x.eid + '_' + uid)); free(x.eid); });
    selfs.docs.forEach(d => { const x = d.data(); tx.delete(d.ref); n++; if (bus.has(x.eid) || self[x.eid]) return; tx.set(col('umzSelf').doc(x.eid + '_' + uid), Object.assign({}, x, { uid, name })); free(x.eid); });
    return { n };
  });
}
module.exports = ({ db, REGION, SUPER_UIDS }) => ({
  umzListe: onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 3 }, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const m = /^Bearer (.+)$/.exec(req.get('Authorization') || ''), tok = m ? await require('firebase-admin/auth').getAuth().verifyIdToken(m[1]).catch(() => null) : null;
      if (!tok) return res.status(401).json({ error: 'Nicht angemeldet' });
      if (!SUPER_UIDS.includes(tok.uid)) {
        const [u, c] = await Promise.all([db.collection('users').doc(tok.uid).get(), db.collection('umzcfg').doc('main').get()]), x = u.data();
        if (!there(x) || x.blocked || x.umz !== true || !((c.data() || {}).admins || []).includes(tok.uid)) return res.status(403).json({ error: 'Nur für Umzug-Admins' });
      }
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      if (b.op === 'names') { const o = {}; (await db.collection('users').select('name', 'pending', 'deleted').get()).docs.forEach(d => { if (there(d.data())) o[d.id] = d.data().name; }); return res.json({ names: o }); }
      if (b.op === 'add') return res.json(await add(db, tok.uid, b.eid, b.list));
      if (b.op === 'assign') return res.json(await assign(db, b.g, b.uid));
      res.status(400).json({ error: 'Unbekannte Aktion' });
    } catch (e) { if (e && e.http) return res.status(e.http).json({ error: e.message }); console.error('umzListe', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
  })
});
module.exports._test = { add, assign, guestId, norm };
