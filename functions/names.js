/* „Nur Vorname“ für einzelne Mitglieder (users/{uid}.vn == true, setzt nur der Super-Admin in WexSuperAdmin).
   pubnames/main = { m: { uid: angezeigter Name } }, nur für diese Mitglieder. Alle Apps ersetzen damit die Namen bei der Anzeige
   (core/wex-base.js, wexNm); Verwaltungsbereiche zeigen weiter den vollen Namen. In den Daten selbst bleibt der volle Name stehen.
   Spitznamen (users/{uid}.nick, trägt jedes Mitglied selbst ein): pubnames/main.k = { uid: Spitzname }, nur solange der Super-Admin
   sie eingeschaltet hat (config/names.nick); sonst fehlt k. Push-Texte nehmen immer den echten Namen.
   pubnames/people = { p: { uid: { n, g, c } } }: Mitgliederliste aller Apps (core/wex-base.js, wexPeople), ohne users.nl.
   Gleicher Vorname bei einem anderen Mitglied: Anfangsbuchstabe des Nachnamens dazu, notfalls bis zu 3 Buchstaben. */
const { onDocumentWritten } = require('./still');

function shortNames(users) {   // users: [{ id, name, vn, deleted, pending }]
  const L = users.filter(u => u.name && u.deleted !== true && u.pending !== true).map(u => { const w = String(u.name).trim().split(/\s+/); return { id: u.id, vn: u.vn === true, f: w[0], l: w.length > 1 ? w[w.length - 1] : '' }; });
  const low = s => s.toLocaleLowerCase('de'), out = {};
  L.filter(u => u.vn).forEach(u => {
    const same = L.filter(o => o.id !== u.id && low(o.f) === low(u.f));
    if (!same.length || !u.l) { out[u.id] = u.f; return; }
    let n = 1; while (n < 3 && n < u.l.length && same.some(o => low(o.l.slice(0, n)) === low(u.l.slice(0, n)))) n++;
    out[u.id] = u.f + ' ' + u.l.slice(0, n) + '.';
  });
  return out;
}

// Mitgliederliste (pubnames/people): nur was jedes Mitglied sehen darf; wer „Nur Vorname“ hat, steht hier nur mit der Kurzform
function people(users, short, supers = []) {
  const p = {};
  users.filter(u => u.name && u.deleted !== true && u.pending !== true && u.blocked !== true && u.nl !== true).forEach(u => {
    p[u.id] = Object.assign({ n: short[u.id] || String(u.name).trim() }, u.grp ? { g: String(u.grp) } : {}, u.chat === true || supers.includes(u.id) ? { c: 1 } : {});
  });
  return p;
}

// Spitznamen für die Anzeige; aus = null
function nicks(users, on) {
  if (!on) return null; const k = {};
  users.filter(u => typeof u.nick === 'string' && u.nick.trim() && u.deleted !== true && u.pending !== true && u.blocked !== true).forEach(u => { k[u.id] = [...u.nick.replace(/[\u0000-\u001f\u200b-\u200f\u202a-\u202e\u2060-\u2069<>]/g, '').trim()].slice(0, 20).join(''); });
  return k;
}

module.exports = ({ db, REGION, SUPER_UIDS = [] }) => {
  const ref = db.collection('pubnames').doc('main'), pref = db.collection('pubnames').doc('people');
  let made = false;   // Mitgliederliste schon angelegt? (merkt sich die laufende Instanz)
  const sync = () => db.runTransaction(async tx => {
    const cur = await tx.get(ref), pc = await tx.get(pref), us = await tx.get(db.collection('users').select('name', 'vn', 'deleted', 'pending', 'blocked', 'nl', 'grp', 'chat', 'nick')), cf = await tx.get(db.collection('config').doc('names'));
    const L = us.docs.map(d => Object.assign({ id: d.id }, d.data())), m = shortNames(L), p = people(L, m, SUPER_UIDS), k = nicks(L, cf.exists && cf.data().nick === true), ok = (cur.exists && cur.data().k) || null, old = (cur.exists && cur.data().m) || {}, po = (pc.exists && pc.data().p) || null;
    const key = o => JSON.stringify(Object.entries(o || {}).map(([k, v]) => [k, v && v.n ? [v.n, v.g || '', v.c || 0] : v]).sort());
    if (key(m) !== key(old) || !k !== !ok || key(k) !== key(ok)) tx.set(ref, Object.assign({ m, t: Date.now() }, k ? { k } : {}));
    if (!po || key(p) !== key(po)) tx.set(pref, { p, t: Date.now() });
  }).then(() => { made = true; });
  const ensure = async () => { if (made) return; if ((await pref.get()).exists) made = true; else await sync(); };
  let at = 0, map = Promise.resolve({});
  // Name, den andere Mitglieder sehen dürfen (für Push-Texte); höchstens 30 s alt
  const pub = async (uid, name) => {
    if (Date.now() - at > 30000) { at = Date.now(); map = ref.get().then(s => (s.exists && s.data().m) || {}).catch(e => { console.warn('pubnames', e); at = 0; return {}; }); }
    return (uid && (await map)[uid]) || name;
  };
  const ex = {};   // Schreibweise „ex.name = …“: nur so erkennt tools/geaendert.js die Funktion
  ex.nurVorname = onDocumentWritten({ region: REGION, document: 'users/{uid}' }, async ev => {
    const k = s => { const d = s && s.exists ? s.data() : null; return d ? [d.name || '', d.vn === true, d.deleted === true, d.pending === true, d.blocked === true, d.nl === true, d.grp || '', d.chat === true, d.nick || ''].join('|') : ''; };
    if (k(ev.data.before) !== k(ev.data.after)) await sync();
  });
  // Super-Admin schaltet Spitznamen ein oder aus
  ex.spitznamen = onDocumentWritten({ region: REGION, document: 'config/names' }, sync);
  return { sync, ensure, pub, shortNames, nicks, people, ex };
};
