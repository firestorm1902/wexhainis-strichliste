/* WexUmzug: Kalender-Abo (ab WexUmzug 1.18.0)
   umzKalender?t=<Schlüssel>&m=alle|meine liefert die Umzüge als Kalenderdatei (iCalendar, .ics).
   Google Kalender, Apple Kalender und Outlook abonnieren diese Adresse und holen Änderungen selbst ab.
   Der Schlüssel steht in umzCal/{uid} (legt die Person in WexUmzug → Konto → Kalender-Abo an; erneuern macht den alten ungültig).
   Ausgeliefert werden nur Termindaten (Titel, Datum, Zeit, Ort, Abfahrt, Hinweis) und der eigene Anmeldestand – keine Namen anderer. */
const { onRequest } = require('firebase-functions/v2/https');

const APP_URL = 'https://firestorm1902.github.io/wexhainis-umzug/';

// Text für iCalendar maskieren und lange Zeilen falten (max. 75 Bytes je Zeile)
const esc = s => String(s == null ? '' : s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
function fold(line) {
  const b = Buffer.from(line, 'utf8'); if (b.length <= 75) return line;
  const out = []; let cur = '', len = 0;
  for (const ch of line) { const l = Buffer.byteLength(ch); if (len + l > (out.length ? 74 : 75)) { out.push(cur); cur = ''; len = 0; } cur += ch; len += l; }
  out.push(cur); return out.join('\r\n ');
}
const pad = n => String(n).padStart(2, '0');
const ymd = iso => iso.replace(/-/g, '');
const nextDay = iso => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); };
// „17:30–21:30 Uhr“, „ab 14 Uhr“, „14.00“ → Beginn/Ende; ohne Uhrzeit ganztägig
function times(e) {
  const m = String(e.time || '').match(/(\d{1,2})(?:[:.](\d{2}))?\s*(?:Uhr)?\s*(?:(?:–|-|bis)\s*(\d{1,2})(?:[:.](\d{2}))?)?/);
  if (!m || +m[1] > 23) return null;
  const s = [+m[1], +(m[2] || 0)]; let en = m[3] != null && +m[3] <= 24 ? [+m[3], +(m[4] || 0)] : null;
  if (!en) en = [Math.min(23, s[0] + 3), s[1]];
  return { s, e: en, nextDay: en[0] * 60 + en[1] <= s[0] * 60 + s[1] };
}
const VTZ = ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];

function vevent(e, state, stamp) {
  const L = ['BEGIN:VEVENT', 'UID:' + e.id + '@wexhainer-umzug', 'DTSTAMP:' + stamp];
  const t = times(e);
  if (t) {
    const end = t.nextDay ? nextDay(e.date) : e.date;
    L.push('DTSTART;TZID=Europe/Berlin:' + ymd(e.date) + 'T' + pad(t.s[0]) + pad(t.s[1]) + '00', 'DTEND;TZID=Europe/Berlin:' + ymd(end) + 'T' + pad(t.e[0] % 24) + pad(t.e[1]) + '00');
  } else L.push('DTSTART;VALUE=DATE:' + ymd(e.date), 'DTEND;VALUE=DATE:' + ymd(nextDay(e.date)));
  L.push('SUMMARY:' + esc('🐝 ' + e.title + (state ? ' (' + state + ')' : '')));
  if (e.place) L.push('LOCATION:' + esc(e.place)); if (e.map && Number.isFinite(e.map.la) && Number.isFinite(e.map.lo)) L.push('GEO:' + e.map.la + ';' + e.map.lo);
  const d = [e.kind && 'Art: ' + e.kind, e.time && 'Zeit: ' + e.time, e.bus ? 'Bus' + (e.dep ? ': ' + e.dep : '') : 'Kein Bus', state && 'Ich: ' + state, e.closed && 'Anmeldung geschlossen', e.note, e.link && 'Link: ' + e.link, 'WexUmzug: ' + APP_URL].filter(Boolean);
  L.push('DESCRIPTION:' + esc(d.join('\n')), 'URL:' + APP_URL);
  if (e.t) L.push('LAST-MODIFIED:' + new Date(e.t).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, ''));
  L.push('END:VEVENT');
  return L;
}

module.exports = ({ db, REGION, SUPER_UIDS }) => ({
  umzKalender: onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5, memory: '256MiB' }, async (req, res) => {
    const tok = String(req.query.t || '').toLowerCase(), mine = String(req.query.m || '') === 'meine';
    if (!/^[0-9a-f]{40}$/.test(tok)) { res.status(400).send('Ungültiger Link'); return; }
    const q = await db.collection('umzCal').where('tok', '==', tok).limit(1).get();
    if (q.empty) { res.status(404).send('Dieser Kalender-Link gilt nicht mehr. In WexUmzug unter Konto (in WexApps „Mehr“) einen neuen erstellen.'); return; }
    const uid = q.docs[0].id;
    const u = (await db.collection('users').doc(uid).get()).data() || {};
    const ok = SUPER_UIDS.includes(uid) || (u.umz === true && !u.blocked && !u.deleted && !u.pending);
    if (!ok) { res.status(403).send('Kein Zugang zu WexUmzug.'); return; }
    const from = new Date(Date.now() - 60 * 864e5).toISOString().slice(0, 10);
    const [ev, seats, selfs] = await Promise.all([
      db.collection('umzuege').where('date', '>=', from).get(),
      db.collection('umzSeat').where('uid', '==', uid).get(),
      db.collection('umzSelf').where('uid', '==', uid).get()
    ]);
    const st = {}, stop = (id, s) => { const L = ((ev.docs.find(d => d.id === id) || { data: () => ({}) }).data().stops) || [], x = L.length === 1 ? L[0] : L.includes(s) ? s : ''; return x ? ', Zustieg: ' + x : L.length ? ', Zustieg noch wählen' : ''; };
    seats.docs.forEach(d => { const x = d.data(); st[x.eid] = x.offer ? 'Bus, Platz in der Tauschbörse' : 'mit dem Bus' + stop(x.eid, x.stop); });
    selfs.docs.forEach(d => { const x = d.data(); if (!st[x.eid]) st[x.eid] = x.open ? 'Anreise noch wählen' : 'fahre selber'; });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const list = ev.docs.map(d => Object.assign({ id: d.id }, d.data())).filter(e => /^\d{4}-\d{2}-\d{2}$/.test(e.date || '') && (!mine || st[e.id])).sort((a, b) => a.date.localeCompare(b.date));
    const name = mine ? 'WexUmzüge (meine)' : 'WexUmzüge';
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Wexhainer//WexUmzug//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', 'X-WR-CALNAME:' + esc(name), 'NAME:' + esc(name), 'X-WR-CALDESC:' + esc('Umzüge der Wexhainer aus WexUmzug'), 'X-WR-TIMEZONE:Europe/Berlin',
      'REFRESH-INTERVAL;VALUE=DURATION:PT3H', 'X-PUBLISHED-TTL:PT3H', ...VTZ];
    list.forEach(e => L.push(...vevent(e, st[e.id] || '', stamp)));
    L.push('END:VCALENDAR');
    res.set('Content-Type', 'text/calendar; charset=utf-8');
    res.set('Content-Disposition', 'inline; filename="umzuege.ics"');
    res.set('Cache-Control', 'private, max-age=900');
    res.send(L.map(fold).join('\r\n') + '\r\n');
  })
});
module.exports._test = { times, vevent, fold };
