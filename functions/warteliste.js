/* WexUmzug: Warteliste für den Bus (ab WexUmzug 1.38.0).
   umzWait/{eid} = { eid, until, l: [{ uid, name, t, by, par?, pn?, g? }], u: [beteiligte uid] } – ein Dokument je Umzug, Reihenfolge = Reihenfolge in l.
   Nachgerückt: umzSeat.wl === umzSeat.t (nach einer späteren Übernahme ist t neuer, dann gelten wl, by und prevPar nicht mehr).
   g = Eintrag derselben Person ohne Konto aus einer eingelesenen Liste (umzSelf), fällt beim Nachrücken weg.
   Schreibt nur der Server: anstellen und austragen über umzListe (op wait / unwait), nachrücken über die beiden Auslöser hier.
   until = Tag vor dem Umzug, 18 Uhr (Europe/Berlin). Bis dahin bekommt ein frei gewordener oder in der Tauschbörse freigegebener Platz
   die erste Person der Liste, sofort und fest. Danach (und wenn niemand wartet) gilt wieder die Tauschbörse.
   Solange jemand wartet und until nicht vorbei ist, sperren die Regeln freie und freigegebene Plätze für alle anderen (umzFree in firestore.rules). */
const { onDocumentWritten } = require('./still');
const isKid = u => /^k_/.test(u);
// 18 Uhr in Berlin am Tag vor dem Termin (Sommer-/Winterzeit beachtet)
function untilOf(date) {
  const [y, m, d] = String(date || '').split('-').map(Number); if (!y || !m || !d) return 0;
  const h = t => +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' }).format(new Date(t)), t = Date.UTC(y, m - 1, d - 1, 17);
  return h(t) === 18 ? t : t - 3600e3;
}
const there = u => !!u && !u.pending && !u.deleted && !!u.name;
const packed = (eid, until, l) => ({ eid, until, l, u: [...new Set(l.flatMap(x => [x.uid, x.par, x.by]).filter(Boolean))] });

/* Verteilt freie und freigegebene Plätze an die Warteliste. plus = Eintrag, der zugleich hinten angestellt wird.
   Alles in einer Transaktion: kein Platz doppelt, keine zwei Plätze je Person. Rückgabe: { moved: [...], pos } */
async function fill(db, eid, { plus, minus, superUids = [], now = Date.now(), inTx } = {}) {
  const col = c => db.collection(c), wRef = col('umzWait').doc(eid);
  if (!plus && !minus) { const w = await wRef.get(); if (!w.exists) return { moved: [] }; }   // meistens wartet niemand: ein Lesevorgang
  return db.runTransaction(async tx => {
    const [w, ev] = await Promise.all([tx.get(wRef), tx.get(col('umzuege').doc(eid))]);
    let L = w.exists ? (w.data().l || []).slice() : []; const was = JSON.stringify(L);
    if (!ev.exists) { if (w.exists) tx.delete(wRef); return { moved: [], gone: true }; }
    const e = ev.data(), until = untilOf(e.date), seats = await tx.get(col('umzSeat').where('eid', '==', eid)), S = seats.docs.map(d => Object.assign({ ref: d.ref }, d.data()));
    let noPlus = null;
    if (inTx) { const x = await inTx(tx, { e, S, L, until }); if (x) noPlus = x.no; }
    if (minus) L = L.filter(x => x.uid !== minus);
    const has = new Set(S.map(s => s.uid)); L = L.filter(x => !has.has(x.uid));   // hat inzwischen einen Platz (z. B. vom Umzug-Admin eingetragen)
    if (plus && !has.has(plus.uid) && !L.some(x => x.uid === plus.uid)) L.push(plus);
    const moved = [], open = e.bus === true && now < until, free = [];
    if (open && L.length) {
      const taken = new Set(S.map(s => s.n)); for (let n = 1; n <= (e.cap || 0); n++) if (!taken.has(n)) free.push({ n });
      S.filter(s => s.offer === true && s.n <= (e.cap || 0)).sort((a, b) => (a.offT || 0) - (b.offT || 0) || a.n - b.n).forEach(s => free.push({ n: s.n, from: s }));
    }
    const got = [], drop = new Set();
    if (free.length) for (const x of L) {   // erst alles lesen, dann schreiben
      if (got.length >= free.length) break;
      const kid = isKid(x.uid), id = eid + '_' + x.uid, [u, no, self] = await Promise.all([tx.get(col('users').doc(kid ? x.par : x.uid)), tx.get(col('umzNo').doc(id)), tx.get(col('umzSelf').doc(id))]), v = u.data();
      const may = there(v) && !v.blocked && (kid || (x.by && x.by !== x.uid) || v.umz === true || superUids.includes(x.uid));
      if (!may || (no.exists && !(plus && plus.uid === x.uid && noPlus))) { drop.add(x.uid); continue; }
      got.push({ x, name: kid ? x.name : v.name, self });
    }
    got.forEach(({ x, name, self }, i) => {
      const f = free[i], o = f.from, id = eid + '_' + x.uid, s = { eid, n: f.n, uid: x.uid, name, t: now, offer: false, wl: now };
      if (x.par) { s.par = x.par; s.pn = x.pn || ''; } if (x.by && x.by !== x.uid) s.by = x.by;
      if (o) { Object.assign(s, { prev: o.uid, prevName: o.name, prevT: now }); if (o.par && isKid(o.uid)) s.prevPar = o.par; tx.delete(col('umzBus').doc(eid + '_' + o.uid)); }
      tx.set(col('umzSeat').doc(eid + '_' + f.n), s); tx.set(col('umzBus').doc(id), { eid, uid: x.uid, n: f.n }); if (self.exists) tx.delete(self.ref); if (x.g) tx.delete(col('umzSelf').doc(x.g));
      moved.push({ uid: x.uid, name, par: x.par || '', by: s.by || '', from: o ? { uid: o.uid, name: o.name, par: isKid(o.uid) ? o.par || '' : '' } : null }); drop.add(x.uid);
    });
    if (noPlus) tx.delete(noPlus);
    const at = plus ? L.filter(x => !drop.has(x.uid)).findIndex(x => x.uid === plus.uid) + 1 : 0; L = L.filter(x => !drop.has(x.uid));
    if (!L.length) { if (w.exists) tx.delete(wRef); } else if (JSON.stringify(L) !== was || (w.data() || {}).until !== until) tx.set(wRef, packed(eid, until, L));
    return { moved, pos: at, e: { title: e.title, date: e.date, wahl: (e.stops || []).length > 1 } };
  });
}
module.exports = ({ db, REGION, SUPER_UIDS, pushTo, names: nm }) => {
  const day = d => new Date(d + 'T12:00:00Z').toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'long', day: 'numeric', month: 'long' });
  // Wer nachgerückt ist und wer seinen Platz abgegeben hat, bekommt eine Nachricht (Kinder ohne Konto: der Elternteil). Personen ohne App (g_…) nie.
  async function tell(eid, r) {
    const real = u => u && !/^[gk]_/.test(u), go = 'um:ev:' + eid, at = '„' + String((r.e || {}).title || 'Umzug').slice(0, 60) + '“ am ' + day((r.e || {}).date), wo = (r.e || {}).wahl ? ' Bitte wähle noch den Zustieg.' : '';
    for (const m of r.moved || []) {
      const send = (u, title, body, tag) => real(u) ? pushTo([u], { a: 'um', title, body, go, tag: tag + eid + ':' + m.uid }).catch(e => console.warn('Warteliste Push', e)) : null, kid = !!m.par;
      const who = kid ? m.name : await nm.pub(m.uid, m.name) || 'Jemand';
      if (!kid) await send(m.uid, '🚌 Du fährst mit!', 'Bei ' + at + ' ist ein Busplatz frei geworden. Er ist fest für dich gebucht.' + wo, 'umzw:');
      const p = kid ? m.par : m.by; if (p && p !== m.uid) await send(p, '🚌 ' + who + ' fährt mit!', 'Bei ' + at + ' ist ein Busplatz frei geworden. Er ist fest gebucht.' + wo, 'umzw:');
      if (m.from) await send(m.from.par || m.from.uid, '🚌 Busplatz übernommen', who + ' übernimmt ' + (m.from.par ? 'den Platz von ' + m.from.name : 'deinen Platz') + ' bei ' + at + '. ' + (m.from.par ? m.from.name + ' ist' : 'Du bist') + ' dafür abgemeldet.', 'umzg:');
    }
  }
  const go = async (eid, o) => { const r = await fill(db, eid, Object.assign({ superUids: SUPER_UIDS }, o)); if (r.moved.length) await tell(eid, r); return r; };
  const ex = {};   // Schreibweise „ex.name = …“: nur so erkennt tools/geaendert.js die Funktion
  // Platz frei, freigegeben oder vergeben
  ex.umzWartePlatz = onDocumentWritten({ region: REGION, document: 'umzSeat/{id}' }, async ev => {
    const b = ev.data.before.data(), a = ev.data.after.data(), eid = (a || b || {}).eid; if (!eid) return;
    if (a && b && a.uid === b.uid && a.offer === b.offer) return; if (a && !b && a.wl) return;
    await go(eid);
  });
  // Mehr Plätze, Bus oder Datum geändert, Termin gelöscht
  ex.umzWarteTermin = onDocumentWritten({ region: REGION, document: 'umzuege/{eid}' }, async ev => {
    const b = ev.data.before.data(), a = ev.data.after.data(); if (!b) return; if (a && a.cap === b.cap && a.bus === b.bus && a.date === b.date) return;
    await go(ev.params.eid);
  });
  return { go, ex };
};
module.exports.untilOf = untilOf; module.exports.fill = fill;
