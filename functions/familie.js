/* Familie in der Strichliste: fam/{Mitglied} = { payer, st: open|ok|no|out, t, at, n, pn } (Regeln: firestore.rules, match /fam).
   Jede Person bucht weiter mit dem eigenen Konto; bezahlt wird gemeinsam vom Zahler (payer).
   Zahlungen der Familie werden beim Buchen auf die Personen aufgeteilt (pays mit fam = Zahler, grp = gemeinsame Nummer), damit jedes Einzelkonto
   stimmt und beim Verlassen der Familie nichts umgerechnet werden muss.
   strichlisteFamilie: der Zahler bekommt je Mitglied nur Summen, nie einzelne Buchungen (die Regeln erlauben ihm die Buchungen nicht).
   pushFamilie: Einladung, Annahme, Ablehnung, Verlassen, Entfernen. */
const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('./still');
const priceAt = (...a) => require('./widget')._test.priceAt(...a);   // erst beim Aufruf laden: widget.js lädt diese Datei
const cent = v => Math.round(v * 100) / 100;

// uid → wer bezahlt. Nur eine Ebene: Ist der Zahler selbst Mitglied einer Familie oder nicht mehr dabei, zahlt jede Person selbst.
function famRoot(docs, there) {
  const m = {}; docs.forEach(d => { const x = d.data(); if (x.st === 'ok') m[d.id] = x.payer; });
  return u => { const p = m[u]; return p && p !== u && !m[p] && (!there || there.has(p)) ? p : u; };
}
async function sums(db, uid, prod) {
  const q = c => db.collection(c).where('uid', '==', uid).get().then(s => s.docs.map(d => d.data()));
  const [scans, bus, pays] = await Promise.all([q('scans'), q('buscosts'), q('pays')]);
  const cost = cent(scans.reduce((a, s) => a + priceAt(prod[s.p], s.t), 0) + bus.reduce((a, b) => a + (+b.amt || 0), 0));
  const sum = f => cent(pays.filter(p => !p.storno && f(p)).reduce((a, p) => a + (+p.amt || 0), 0)), paid = sum(p => p.kind !== 'bonus'), bonus = sum(p => p.kind === 'bonus');
  return { uid, n: scans.length, cost, paid, bonus, open: cent(cost - paid - bonus) };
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
      const L = await isMember(db, tok.uid) ? [] : await members(db, tok.uid);
      if (!L.length) return res.json({ t: Date.now(), m: [] });
      const prod = {}; (await db.collection('products').get()).docs.forEach(d => { prod[d.id] = d.data(); });
      res.json({ t: Date.now(), m: await Promise.all(L.map(u => sums(db, u, prod))) });
    } catch (e) { console.error('strichlisteFamilie', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
  }),
  pushFamilie: onDocumentWritten({ region: REGION, document: 'fam/{uid}' }, async event => {
    const b = event.data.before && event.data.before.data(), a = event.data.after && event.data.after.data(), uid = event.params.uid;
    if ((b && b.st) === (a && a.st) && (b && b.payer) === (a && a.payer)) return;
    const nm = async (u, n) => await names.pub(u, n) || 'Jemand', send = (u, title, body) => pushTo([u], { title, body, go: 'fam', tag: 'fam:' + uid });
    if (!a) { if (b && b.st === 'ok') await send(uid, '👪 Familie beendet', await nm(b.payer, b.pn) + ' bezahlt deine Getränke nicht mehr mit.'); return; }
    if (a.st === 'open') return send(uid, '👪 Einladung zur Familie', await nm(a.payer, a.pn) + ' möchte deine Getränke mitbezahlen. Tippe, um zu antworten.');
    const t = { ok: ' ist jetzt in deiner Familie.', no: ' hat deine Einladung abgelehnt.', out: ' hat deine Familie verlassen.' }[a.st];
    if (t) await send(a.payer, '👪 Familie', await nm(uid, a.n) + t);
  })
});
module.exports.famRoot = famRoot; module.exports.famOpen = famOpen; module.exports.sums = sums;
