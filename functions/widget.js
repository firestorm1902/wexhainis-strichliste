/* Daten für die persönlichen Homescreen-Widgets der Wex-Apps (WexGetränke ab 2.149.0, die übrigen ab 2.151.0)
   strichlisteWidget?t=<Schlüssel>&a=<App> liefert JSON. Ein Schlüssel gilt für alle Widgets:
     (ohne a)   eigene Getränke der Saison, heute und offener Betrag
     a=umzug    kommende Umzüge mit dem eigenen Anmeldestand
     a=stunden  eigene Pflichtstunden im Jahr und kommende Einsätze mit der eigenen Schicht
     a=admin    Anzahl offener Aufgaben des Super-Admins (nur Zahlen, keine Namen)
     a=chat     ungelesene Chats und Nachrichten je Art (nur Zahlen, keine Namen, keine Texte)
   Der Schlüssel steht in slWidget/{uid} (WexSuperAdmin → Einstellungen → Widget-Link; erneuern macht den alten ungültig, löschen schaltet ab).
   Nur für den Super-Admin. Namen, Nachrichten oder Zahlungen anderer werden nie ausgeliefert. */
const { onRequest } = require('firebase-functions/v2/https');
const { Timestamp } = require('firebase-admin/firestore');

const TZ = 'Europe/Berlin';
const pad = n => String(n).padStart(2, '0');
const isoAt = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: TZ }); // JJJJ-MM-TT in deutscher Zeit
const cent = n => Math.round(n * 100) / 100;

// Aschermittwoch und Saison: gleiche Rechnung wie season() in index.html, nur mit Datumstexten statt Date
function ashWednesday(y) {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3),
    h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451),
    mo = Math.floor((h + l - 7 * m + 114) / 31), da = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(y, mo - 1, da - 46)).toISOString().slice(0, 10);
}
function season(today, list) {
  const c = (Array.isArray(list) ? list : []).find(x => x.from && x.to && today >= x.from && today <= x.to);
  if (c) return { from: c.from, to: c.to, label: c.name || 'Saison' };
  const y = +today.slice(0, 4), s = today >= y + '-11-11' ? y : y - 1;
  return { from: s + '-11-11', to: ashWednesday(s + 1), label: 'Fasnet ' + s + '/' + pad((s + 1) % 100) };
}
// Preis zum Zeitpunkt der Buchung, wie priceAt() in index.html
function priceAt(p, t) {
  if (!p) return 0;
  if (t != null && Array.isArray(p.ph)) { const e = p.ph.filter(x => t < x.u).sort((a, b) => a.u - b.u)[0]; if (e) return +e.v || 0; }
  return +p.price || 0;
}

/* scans, bus, pays: Dokumente der Person · prod: { id: Getränk } · dates: { Tag-ID: Datum } · active: ID des laufenden Tags */
function summary({ now, scans, bus, pays, prod, dates, active, seasons }) {
  const today = isoAt(now), se = season(today, seasons), dateOf = s => dates[s.day] || isoAt(s.t);
  const inSe = s => { const d = dateOf(s); return d >= se.from && d <= se.to; };
  const isToday = s => (active && s.day === active) || dateOf(s) === today;
  const items = {}; let n = 0, cost = 0, all = 0, tn = 0, tc = 0;
  scans.forEach(s => {
    const v = priceAt(prod[s.p], s.t); all += v;
    if (isToday(s)) { tn++; tc += v; }
    if (!inSe(s)) return;
    n++; cost += v;
    const x = items[s.p] = items[s.p] || { name: String((prod[s.p] || {}).name || 'Gelöschtes Getränk').slice(0, 60), n: 0, today: 0 };
    x.n++; if (isToday(s)) x.today++;
  });
  bus.forEach(b => { const v = +b.amt || 0; all += v; if (inSe(b)) cost += v; });
  const paid = pays.reduce((a, p) => a + (p.storno ? 0 : +p.amt || 0), 0);
  return {
    v: 1, season: se.label, count: n, cost: cent(cost), open: cent(all - paid), today: { count: tn, cost: cent(tc) }, running: !!active,
    drinks: Object.values(items).sort((a, b) => b.n - a.n || a.name.localeCompare(b.name, 'de')), at: now
  };
}

const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const isoDay = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

// Kommende Umzüge. seats, selfs: eigene Dokumente aus umzSeat und umzSelf
function umzug({ now, events, seats, selfs }) {
  const today = isoAt(now), st = {};
  selfs.forEach(x => { st[x.eid] = 'self'; });
  seats.forEach(x => { st[x.eid] = x.offer ? 'offer' : 'bus'; });
  return { v: 1, app: 'umzug', at: now, items: events.filter(e => isoDay(e.date) && e.date >= today).sort((a, b) => a.date.localeCompare(b.date) || String(a.time || '').localeCompare(String(b.time || ''))).slice(0, 40)
    .map(e => ({ id: e.id, title: cut(e.title, 80), date: e.date, time: cut(e.time, 40), place: cut(e.place, 80), dep: e.bus ? cut(e.dep, 120) : '', bus: e.bus === true, closed: e.closed === true, state: st[e.id] || '' })) };
}
// Pflichtstunden wie sollFor()/istFor() im Stundentracker, dazu Einsätze mit der eigenen Schicht (nur bei veröffentlichtem Plan)
function stunden({ now, uid, rows, cfg, own, eins }) {
  const today = isoAt(now), y = today.slice(0, 4), months = Array(12).fill(0), st = e => e.status || 'ok';
  let ist = 0, wait = 0;
  rows.filter(e => String(e.datum || '').slice(0, 4) === y).forEach(e => {
    const h = +e.stunden || 0;
    if (st(e) === 'ok') { ist += h; const m = +e.datum.slice(5, 7) - 1; if (m >= 0 && m < 12) months[m] = cent(months[m] + h); } else if (st(e) === 'offen') wait += h;
  });
  const soll = own && own.soll != null ? +own.soll : cfg && cfg.soll != null ? +cfg.soll : 6; // 6 = CFG_DEF im Stundentracker
  return { v: 1, app: 'stunden', at: now, year: +y, soll: cent(soll || 0), ist: cent(ist), wait: cent(wait), months,
    items: eins.filter(e => isoDay(e.date) && e.date >= today && e.done !== true).sort((a, b) => a.date.localeCompare(b.date)).slice(0, 30).map(e => {
      const mine = e.planPub ? (e.shifts || []).filter(s => ((e.plan || {})[s.id] || []).includes(uid)).map(s => s.kind === 'task' ? cut(s.title || 'Aufgabe', 40) : s.from + '–' + s.to) : [];
      return { id: e.id, title: cut(e.title, 80), date: e.date, place: cut(e.place, 80), mine: mine.slice(0, 4), open: !e.planPub && e.closed !== true && (+e.dl || 0) > now };
    }) };
}
// Ungelesen wie isUnread() in We(x) Chat; Stummgeschaltete, geleerte und abgelaufene zählen nicht mit. count(cid, ab) zählt die Nachrichten seit „gelesen bis“
async function chat({ now, uid, chats, state, count }) {
  const ms = t => t && t.toMillis ? t.toMillis() : +t || 0, read = state.read || {}, mute = state.mute || {}, clr = state.clr || {}, from = id => Math.max(+read[id] || 0, +clr[id] || 0); // clr: für mich geleert
  const out = { dm: { chats: 0, msgs: 0, t: 0 }, group: { chats: 0, msgs: 0, t: 0 }, chan: { chats: 0, msgs: 0, t: 0 }, ann: { chats: 0, msgs: 0, t: 0 } };
  const L = chats.filter(c => out[c.type] && c.last && c.last.by !== uid && c.last.text !== '' && ms(c.last.t) > from(c.id) && mute[c.id] !== true).slice(0, 60);
  await Promise.all(L.map(async c => { const n = Math.max(1, await count(c.id, from(c.id))), o = out[c.type]; o.chats++; o.msgs += n; o.t = Math.max(o.t, ms(c.last.t)); }));
  return Object.assign({ v: 1, app: 'chat', at: now }, out);
}

const { famOpen } = require('./familie');
module.exports = ({ db, REGION, SUPER_UIDS }) => ({
  strichlisteWidget: onRequest({ region: REGION, invoker: 'public', maxInstances: 2, memory: '256MiB' }, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tok = String(req.query.t || '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(tok)) { res.status(400).json({ error: 'Ungültiger Link' }); return; }
    const q = await db.collection('slWidget').where('tok', '==', tok).limit(1).get();
    if (q.empty) { res.status(404).json({ error: 'Dieser Widget-Link gilt nicht mehr' }); return; }
    const uid = q.docs[0].id;
    if (!SUPER_UIDS.includes(uid)) { res.status(403).json({ error: 'Kein Zugang' }); return; }
    const app = String(req.query.a || 'getraenke'), all = q => q.get().then(s => s.docs.map(d => Object.assign({}, d.data(), { id: d.id })));
    if (!['getraenke', 'umzug', 'stunden', 'admin', 'chat'].includes(app)) { res.status(400).json({ error: 'Unbekanntes Widget' }); return; }
    const now = Date.now(), one = (c, d) => db.collection(c).doc(d).get().then(x => x.exists ? x.data() : null), num = q => q.count().get().then(x => x.data().count);
    if (app === 'umzug') {
      const [events, seats, selfs] = await Promise.all([all(db.collection('umzuege').where('date', '>=', isoAt(now))), all(db.collection('umzSeat').where('uid', '==', uid)), all(db.collection('umzSelf').where('uid', '==', uid))]);
      res.json(umzug({ now, events, seats, selfs })); return;
    }
    if (app === 'stunden') {
      const [rows, cfg, own, eins] = await Promise.all([all(db.collection('stunden').where('uid', '==', uid)), one('stdcfg', 'main'), one('stdsoll', uid + '_' + isoAt(now).slice(0, 4)), all(db.collection('einsaetze').where('date', '>=', isoAt(now)))]);
      res.json(stunden({ now, uid, rows, cfg, own, eins })); return;
    }
    if (app === 'admin') {
      const [us, msgs, pr, reqs, std, reps] = await Promise.all([all(db.collection('users')), num(db.collection('msgs').where('read', '==', false)), all(db.collection('payreq').where('status', '==', 'open')),
        num(db.collection('reqs').where('status', '==', 'open')), num(db.collection('stunden').where('status', '==', 'offen')), num(db.collection('chatReports').where('done', '==', false))]);
      const live = us.filter(u => !u.deleted);
      res.json({ v: 1, app: 'admin', at: now, members: live.filter(u => !u.pending && !u.blocked).length, signups: live.filter(u => u.pending === true).length, delreqs: live.filter(u => u.delreq).length,
        msgs, pays: pr.length, paysSum: cent(pr.reduce((a, q) => a + (+q.amt || 0), 0)), reqs, hours: std, reports: reps }); return;
    }
    if (app === 'chat') {
      const [mem, pub, state] = await Promise.all([all(db.collection('chats').where('members', 'array-contains', uid)), all(db.collection('chats').where('type', 'in', ['chan', 'ann'])), one('chatState', uid)]);
      const chats = [...new Map(mem.concat(pub).map(c => [c.id, c])).values()];
      res.json(await chat({ now, uid, chats, state: state || {}, count: (cid, t) => num(db.collection('chats').doc(cid).collection('msgs').where('t', '>', Timestamp.fromMillis(t))) })); return;
    }
    const mine = c => db.collection(c).where('uid', '==', uid).get().then(s => s.docs.map(d => d.data()));
    const [scans, bus, pays, ps, meta, cfg] = await Promise.all([mine('scans'), mine('buscosts'), mine('pays'),
      db.collection('products').get(), db.collection('meta').doc('state').get(), db.collection('config').doc('seasons').get()]);
    const prod = {}; ps.docs.forEach(d => { prod[d.id] = d.data(); });
    const ids = [...new Set(scans.concat(bus).map(x => x.day).filter(Boolean))], dates = {};
    if (ids.length) (await db.getAll(...ids.map(i => db.collection('days').doc(i)))).forEach(d => { if (d.exists) dates[d.id] = d.data().date || ''; });
    const out = summary({ now: Date.now(), scans, bus, pays, prod, dates, active: (meta.data() || {}).active || null, seasons: (cfg.data() || {}).list });
    out.open = cent(out.open + await famOpen(db, uid, out.open, prod));   // Familie: der Zahler sieht die Summe aller, wer mitbezahlt wird 0 €
    res.json(out);
  })
});
module.exports._test = { season, ashWednesday, priceAt, summary, umzug, stunden, chat };
