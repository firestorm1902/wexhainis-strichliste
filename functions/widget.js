/* WexGetränke: Daten für das persönliche Homescreen-Widget (ab WexGetränke 2.149.0)
   strichlisteWidget?t=<Schlüssel> liefert die eigenen Getränke der Saison, die Getränke von heute und den offenen Betrag als JSON.
   Der Schlüssel steht in slWidget/{uid} (Mein Konto → Widget-Link; erneuern macht den alten ungültig, löschen schaltet ab).
   Nur für den Super-Admin. Ausgeliefert werden nur Zahlen und Getränkenamen – keine Namen, keine Zahlungsdetails, nichts von anderen. */
const { onRequest } = require('firebase-functions/v2/https');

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

module.exports = ({ db, REGION, SUPER_UIDS }) => ({
  strichlisteWidget: onRequest({ region: REGION, invoker: 'public', maxInstances: 2, memory: '256MiB' }, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    const tok = String(req.query.t || '').toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(tok)) { res.status(400).json({ error: 'Ungültiger Link' }); return; }
    const q = await db.collection('slWidget').where('tok', '==', tok).limit(1).get();
    if (q.empty) { res.status(404).json({ error: 'Dieser Widget-Link gilt nicht mehr' }); return; }
    const uid = q.docs[0].id;
    if (!SUPER_UIDS.includes(uid)) { res.status(403).json({ error: 'Kein Zugang' }); return; }
    const mine = c => db.collection(c).where('uid', '==', uid).get().then(s => s.docs.map(d => d.data()));
    const [scans, bus, pays, ps, meta, cfg] = await Promise.all([mine('scans'), mine('buscosts'), mine('pays'),
      db.collection('products').get(), db.collection('meta').doc('state').get(), db.collection('config').doc('seasons').get()]);
    const prod = {}; ps.docs.forEach(d => { prod[d.id] = d.data(); });
    const ids = [...new Set(scans.concat(bus).map(x => x.day).filter(Boolean))], dates = {};
    if (ids.length) (await db.getAll(...ids.map(i => db.collection('days').doc(i)))).forEach(d => { if (d.exists) dates[d.id] = d.data().date || ''; });
    res.json(summary({ now: Date.now(), scans, bus, pays, prod, dates, active: (meta.data() || {}).active || null, seasons: (cfg.data() || {}).list }));
  })
});
module.exports._test = { season, ashWednesday, priceAt, summary };
