/* „Nur Vorname“ für einzelne Mitglieder (users/{uid}.vn == true, setzt nur der Super-Admin in WexSuperAdmin).
   pubnames/main = { m: { uid: angezeigter Name } }, nur für diese Mitglieder. Alle Apps ersetzen damit die Namen bei der Anzeige
   (core/wex-base.js, wexNm); Verwaltungsbereiche zeigen weiter den vollen Namen. In den Daten selbst bleibt der volle Name stehen.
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

module.exports = ({ db, REGION }) => {
  const ref = db.collection('pubnames').doc('main');
  const sync = () => db.runTransaction(async tx => {
    const cur = await tx.get(ref), us = await tx.get(db.collection('users').select('name', 'vn', 'deleted', 'pending'));
    const m = shortNames(us.docs.map(d => Object.assign({ id: d.id }, d.data()))), old = (cur.exists && cur.data().m) || {};
    const key = o => JSON.stringify(Object.entries(o).sort());
    if (key(m) !== key(old)) tx.set(ref, { m, t: Date.now() });
  });
  let at = 0, map = Promise.resolve({});
  // Name, den andere Mitglieder sehen dürfen (für Push-Texte); höchstens 30 s alt
  const pub = async (uid, name) => {
    if (Date.now() - at > 30000) { at = Date.now(); map = ref.get().then(s => (s.exists && s.data().m) || {}).catch(e => { console.warn('pubnames', e); at = 0; return {}; }); }
    return (uid && (await map)[uid]) || name;
  };
  const ex = {};   // Schreibweise „ex.name = …“: nur so erkennt tools/geaendert.js die Funktion
  ex.nurVorname = onDocumentWritten({ region: REGION, document: 'users/{uid}' }, async ev => {
    const k = s => { const d = s && s.exists ? s.data() : null; return d ? [d.name || '', d.vn === true, d.deleted === true, d.pending === true].join('|') : ''; };
    if (k(ev.data.before) !== k(ev.data.after)) await sync();
  });
  return { sync, pub, shortNames, ex };
};
