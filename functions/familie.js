/* Familie in der Strichliste: fam/{Mitglied} = { payer, st: open|ok|no|out, t, at, n, pn, lim?, show? } (Regeln: firestore.rules, match /fam).
   Jede Person bucht weiter mit dem eigenen Konto; bezahlt wird gemeinsam vom Zahler (payer).
   Zahlungen der Familie werden beim Buchen auf die Personen aufgeteilt (pays mit fam = Zahler, grp = gemeinsame Nummer), damit jedes Einzelkonto
   stimmt und beim Verlassen der Familie nichts umgerechnet werden muss.
   strichlisteFamilie: der Zahler bekommt je Mitglied nur Summen (die Regeln erlauben ihm die Buchungen nicht). Einzelne Getränke nur mit show (setzt das Mitglied).
   limitFamilie: lim = Limit je Monat für Getränke; Meldung bei 80 % (Zahler) und 100 % (Zahler und Mitglied). Gebucht werden kann weiter.
   tagFamilie: nach dem Tagesabschluss der Betrag der ganzen Familie an den Zahler. Kinder ohne Handy: famkids/{Zahler}, Buchungen auf den Zahler mit kid = Name.
   pushFamilie: Einladung, Annahme, Ablehnung, Verlassen, Entfernen. */
const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentWritten, onDocumentCreated, onDocumentUpdated } = require('./still');
const priceAt = (...a) => require('./widget')._test.priceAt(...a);   // erst beim Aufruf laden: widget.js lädt diese Datei
const cent = v => Math.round(v * 100) / 100, eur = v => cent(v).toFixed(2).replace('.', ',') + ' €';
const month = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }).slice(0, 7);
const byIds = async (db, c, ids) => { const o = {}; if (ids.length) (await db.getAll(...ids.map(i => db.collection(c).doc(i)))).forEach(d => { if (d.exists) o[d.id] = d.data(); }); return o; };

// uid → wer bezahlt. Nur eine Ebene: Ist der Zahler selbst Mitglied einer Familie oder nicht mehr dabei, zahlt jede Person selbst.
function famRoot(docs, there) {
  const m = {}; docs.forEach(d => { const x = d.data(); if (x.st === 'ok') m[d.id] = x.payer; });
  return u => { const p = m[u]; return p && p !== u && !m[p] && (!there || there.has(p)) ? p : u; };
}
async function sums(db, uid, prod, f = {}) {
  const q = c => db.collection(c).where('uid', '==', uid).get().then(s => s.docs.map(d => d.data()));
  const [scans, bus, pays] = await Promise.all([q('scans'), q('buscosts'), q('pays')]);
  const cost = cent(scans.reduce((a, s) => a + priceAt(prod[s.p], s.t), 0) + bus.reduce((a, b) => a + (+b.amt || 0), 0));
  const sum = f => cent(pays.filter(p => !p.storno && f(p)).reduce((a, p) => a + (+p.amt || 0), 0)), paid = sum(p => p.kind !== 'bonus'), bonus = sum(p => p.kind === 'bonus');
  const out = { uid, n: scans.length, cost, paid, bonus, open: cent(cost - paid - bonus) };
  if (f.lim || f.show === true) {   // nur dafür werden die Tage gelesen (höchstens die letzten 31)
    const ids = [...new Set(scans.sort((a, b) => b.t - a.t).map(s => s.day).filter(Boolean))].slice(0, 31), D = await byIds(db, 'days', ids), mon = month();
    if (f.lim) out.mon = cent(scans.reduce((a, s) => a + (D[s.day] && String(D[s.day].date || '').startsWith(mon) ? priceAt(prod[s.p], s.t) : 0), 0));
    if (f.show === true) out.days = ids.filter(i => D[i]).map(i => { const L = scans.filter(s => s.day === i), m = {}; L.forEach(s => { m[s.p] = (m[s.p] || 0) + 1; }); return { d: D[i].date || '', pl: D[i].place || '', m, c: cent(L.reduce((a, s) => a + priceAt(prod[s.p], s.t), 0)) }; });
  }
  return out;
}
const members = async (db, uid) => (await db.collection('fam').where('payer', '==', uid).get()).docs.filter(d => d.data().st === 'ok').map(d => d.id);
const isMember = async (db, uid) => { const s = await db.collection('fam').doc(uid).get(); return s.exists && s.data().st === 'ok'; };
// Was zum eigenen offenen Betrag dazukommt (Widget): Zahler + Mitglieder, Mitglied − eigener Betrag
async function famOpen(db, uid, own, prod) {
  if (await isMember(db, uid)) return -own;
  return (await Promise.all((await members(db, uid)).map(u => sums(db, u, prod)))).reduce((a, x) => a + x.open, 0);
}

module.exports = ({ db, REGION, names, activeUids, pushTo }) => ({
  strichlisteFamilie: onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5 }, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const m = /^Bearer (.+)$/.exec(req.get('Authorization') || ''), tok = m ? await require('firebase-admin/auth').getAuth().verifyIdToken(m[1]).catch(() => null) : null;
      if (!tok) return res.status(401).json({ error: 'Nicht angemeldet' });
      if (!(await activeUids()).includes(tok.uid)) return res.status(403).json({ error: 'Kein Zugang' });
      const L = await isMember(db, tok.uid) ? [] : (await db.collection('fam').where('payer', '==', tok.uid).get()).docs.filter(d => d.data().st === 'ok');
      if (!L.length) return res.json({ t: Date.now(), m: [] });
      const prod = {}; (await db.collection('products').get()).docs.forEach(d => { prod[d.id] = d.data(); });
      res.json({ t: Date.now(), m: await Promise.all(L.map(d => sums(db, d.id, prod, d.data()))) });
    } catch (e) { console.error('strichlisteFamilie', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
  }),
  pushFamilie: onDocumentWritten({ region: REGION, document: 'fam/{uid}' }, async event => {
    const b = event.data.before && event.data.before.data(), a = event.data.after && event.data.after.data(), uid = event.params.uid;
    if ((b && b.st) === (a && a.st) && (b && b.payer) === (a && a.payer)) return;
    const nm = async (u, n) => await names.pub(u, n) || 'Jemand', send = (u, title, body) => pushTo([u], { title, body, go: 'fam', tag: 'fam:' + uid });
    if (!a) { if (b && b.st === 'ok') await send(uid, '👪 Familie beendet', await nm(b.payer, b.pn) + ' bezahlt deine Getränke nicht mehr mit.'); return; }
    if (a.st === 'open') return send(uid, '👪 Einladung zur Familie', await nm(a.payer, a.pn) + ' möchte deine Getränke mitbezahlen. Tippe, um zu antworten.');
    if (a.st === 'ok' && a.by) {   // vom Super-Admin zugeordnet (WexSuperAdmin → Familien): beide Seiten erfahren es
      await send(uid, '👪 Familie', await nm(a.payer, a.pn) + ' bezahlt ab jetzt deine Getränke mit. Das hat der Verein eingetragen.');
      return send(a.payer, '👪 Familie', await nm(uid, a.n) + ' ist jetzt in deiner Familie. Das hat der Verein eingetragen.');
    }
    const t = { ok: ' ist jetzt in deiner Familie.', no: ' hat deine Einladung abgelehnt.', out: ' hat deine Familie verlassen.' }[a.st];
    if (t) await send(a.payer, '👪 Familie', await nm(uid, a.n) + t);
  }),
  limitFamilie: onDocumentCreated({ region: REGION, document: 'scans/{id}' }, async event => {
    const s = event.data && event.data.data(); if (!s || !s.uid || !s.day) return;
    const f = ((await db.collection('fam').doc(s.uid).get()).data()) || {}, lim = +f.lim || 0; if (f.st !== 'ok' || !lim) return;
    const mon = month(), day = (await db.collection('days').doc(s.day).get()).data(); if (!day || !String(day.date || '').startsWith(mon)) return;   // nachgetragene alte Tage zählen nicht
    if (await isMember(db, f.payer)) return;
    const ids = (await db.collection('days').where('date', '>=', mon + '-01').where('date', '<=', mon + '-31').select().get()).docs.map(d => d.id), L = [];
    for (let i = 0; i < ids.length; i += 30) L.push(...(await db.collection('scans').where('uid', '==', s.uid).where('day', 'in', ids.slice(i, i + 30)).get()).docs.map(d => d.data()));
    const prod = await byIds(db, 'products', [...new Set(L.map(x => x.p).filter(Boolean))]), sum = cent(L.reduce((a, x) => a + priceAt(prod[x.p], x.t), 0));
    const step = sum >= lim - 0.004 ? 100 : sum >= lim * 0.8 - 0.004 ? 80 : 0; if (!step) return;
    const ref = db.collection('pushState').doc('famlim_' + s.uid);   // je Monat und Stufe nur einmal
    if (!await db.runTransaction(async tx => { const o = (await tx.get(ref)).data() || {}; if (o.mon === mon && o.lim === lim && o.step >= step) return false; tx.set(ref, { mon, lim, step, at: Date.now() }); return true; })) return;
    const n = await names.pub(s.uid, f.n) || 'Jemand', send = (u, body) => pushTo([u], { title: '👪 Limit ' + (step === 100 ? 'erreicht' : 'bald erreicht'), body, go: 'fam', tag: 'famlim:' + s.uid });
    await send(f.payer, n + ' hat diesen Monat ' + eur(sum) + ' von ' + eur(lim) + ' verbraucht.');
    if (step === 100) await send(s.uid, 'Du hast diesen Monat ' + eur(sum) + ' von ' + eur(lim) + ' verbraucht.');
  }),
  tagFamilie: onDocumentUpdated({ region: REGION, document: 'days/{id}' }, async event => {
    const b = event.data.before.data() || {}, a = event.data.after.data() || {}, id = event.params.id;
    if (b.closed === true || a.closed !== true) return;
    const q = c => db.collection(c).where('day', '==', id).get().then(s => s.docs.map(d => d.data()));
    const [scans, bus, fam] = await Promise.all([q('scans'), q('buscosts'), db.collection('fam').where('st', '==', 'ok').get()]);
    const prod = await byIds(db, 'products', [...new Set(scans.map(s => s.p).filter(Boolean))]), root = famRoot(fam.docs), T = {};
    const add = (x, v) => { if (!x.uid) return; const p = root(x.uid), t = T[p] = T[p] || { v: 0, on: false }; t.v += v; if (p !== x.uid || x.kid) t.on = true; };
    scans.forEach(s => add(s, priceAt(prod[s.p], s.t))); bus.forEach(x => add(x, +x.amt || 0));
    const L = Object.entries(T).filter(([, t]) => t.on && t.v > 0.004); if (!L.length) return;
    try { await db.collection('pushState').doc('famtag_' + id).create({ at: Date.now() }); } catch (e) { return; }   // Tag wieder geöffnet und nochmal abgeschlossen: keine zweite Nachricht
    const act = new Set(await activeUids()), d = String(a.date || '').split('-'), wo = (a.place || 'Ausflug') + (d.length === 3 ? ' am ' + +d[2] + '.' + +d[1] + '.' : '');
    await Promise.all(L.filter(([u]) => act.has(u)).map(([u, t]) => pushTo([u], { title: '👪 Deine Familie: ' + eur(t.v), body: wo + ', alle zusammen.', go: 'fam', tag: 'famtag:' + id })));
  })
});
module.exports.famRoot = famRoot; module.exports.famOpen = famOpen; module.exports.sums = sums;
