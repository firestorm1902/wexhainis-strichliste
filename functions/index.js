// Veröffentlichen: automatisch per GitHub Actions bei jedem Push auf main, der functions/ ändert (.github/workflows/deploy-functions.yml).
/* Push-Nachrichten der Getränke-Strichliste (Firebase Cloud Messaging).
   Auslöser:
   1. Neuer Antrag auf Begleichung        → Kassenwart und Super-Admin
   2. Antrag gebucht / abgelehnt          → die antragstellende Person
   3. Gebuchte Zahlung storniert          → die Person
   4. Neue Zahlungsaufforderung           → die Person
   Ab v2.41.0 zusätzlich:
   5. Neuer Korrekturantrag               → Getränke-Admins und Super-Admin
   6. Korrekturantrag genehmigt / abgelehnt → die antragstellende Person
   7. Rückfrage eines Admins              → das Mitglied; Antwort darauf → der fragende Admin
   8. Neue Nachricht (Kontakt & Feedback) → Super-Admin; Antwort darauf → die Person
   9. Getränk ausgebucht                  → Getränke-Admins und Super-Admin
  10. Nachricht des Super-Admins (an alle / Admins und Vorstand / einzelne) → die Empfänger
  16. Backup per Knopf (Super-Admin, App: Einstellungen → Backup/Export) → Datei backups/manuell-…
  15. Tag abgeschlossen (nicht schon bei „Scannen beenden“) → sofort ein Backup im Storage (backups/tag-…)
  14. Automatisches Backup (täglich 3 Uhr) → Datei im Firebase Storage (Ordner backups/), gleiches Format wie der Backup-Knopf in der App
  13. Backup überfällig (config/backup: every Tage, t = letztes Backup) → Super-Admin, täglich um 9 Uhr, bis ein Backup gemacht wurde (nur Server)
   „Nicht stören“ (App ab v2.43.0): Handys in der Pause (prefs/{Nutzer-ID}.pushDnd) bekommen bis zum Ende nichts.
   Ab v2.48.1 (nur Server): Was in der Pause nicht zugestellt wurde, merkt sich der Server in pushHeld/{Nutzer-ID}_{Handy-Kürzel}
   und schickt am Ende der Pause eine Sammel-Push (11./12. unten). Ohne Änderung an der App.
   Die Handys tragen ihre Kennung selbst in pushTokens/{Nutzer-ID} ein (App ab v2.40.0). */
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('./still');
const { initializeApp } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { getMessaging } = require('firebase-admin/messaging');
const { FieldValue } = require('firebase-admin/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getStorage } = require('firebase-admin/storage');
const { getAuth } = require('firebase-admin/auth');
const { onRequest } = require('firebase-functions/v2/https');
const { onObjectMetadataUpdated, onObjectFinalized } = require('firebase-functions/v2/storage');

initializeApp();
const db = getFirestore();

// Entspricht dem Standort der Firestore-Datenbank (europe-west3, Frankfurt).
const REGION = 'europe-west3';
const SUPER_UIDS = ['M6oUtrEDdAd7dKlrOGxdUezuSsE3'];
const opt = { region: REGION };
const { famRoot } = require('./familie');
const eur = n => (+n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });

// Push-Nachrichten für WexStunden (Stundentracker, ab App 1.21.0) – eigene Datei, gleiche Firebase-Umgebung
const names = require('./names')({ db, REGION, SUPER_UIDS }); // „Nur Vorname“
Object.assign(exports, names.ex);
const hub = require('./hub')({ db }); // Push über WexApps für weitergeleitete Mitglieder
const hooks = {}; // vom Stundentracker-Modul gefüllt (hooks.stdPushTo)
Object.assign(exports, require('./stundentracker')({ db, REGION, SUPER_UIDS, bkLog: (...a) => bkLog(...a), hooks, hub, names })); // bkLog erst weiter unten definiert, daher als Hülle
// WexUmzug: Kalender-Abo (umzKalender, eigene Datei)
Object.assign(exports, require('./umzug')({ db, REGION, SUPER_UIDS }));
// WexUmzug: Teilnehmerliste einlesen (umzListe), eigene Datei
// Warteliste für den Bus (warteliste.js): rückt automatisch nach und verschickt die Nachrichten dazu
const umzW = require('./warteliste')({ db, REGION, SUPER_UIDS, names, pushTo: (...a) => pushTo(...a) });
Object.assign(exports, umzW.ex);
Object.assign(exports, require('./umzliste')({ db, REGION, SUPER_UIDS, W: umzW, push: (...a) => pushSuper(...a) }));
// Familie: Summen für den Zahler (strichlisteFamilie) und Push zu Einladungen (pushFamilie), eigene Datei
Object.assign(exports, require('./familie')({ db, REGION, SUPER_UIDS, names, activeUids: (...a) => activeUids(...a), pushTo: (...a) => pushTo(...a) }));
// WexShop: Bestellungen, Shop-Kasse, Rechnungen (shopApi, eigene Datei)
const shopM = require('./shop')({ db, REGION, SUPER_UIDS, pushTo: (...a) => pushTo(...a) });
Object.assign(exports, shopM.ex);
// Homescreen-Widget des Super-Admins: eigene Getränke als JSON (strichlisteWidget, eigene Datei)
Object.assign(exports, require('./widget')({ db, REGION, SUPER_UIDS }));
// Fehlermeldungen an Claude geben: GitHub-Issue anlegen (claudeIssue, eigene Datei)
Object.assign(exports, require('./claude')({ db, REGION, SUPER_UIDS, push: (...a) => pushSuper(...a) }));
// We(x) Chat: Push bei neuen Nachrichten (chatPush, eigene Datei)
let chatPushTo = async () => ({ gesendet: 0 });
{ const ch = require('./chat')({ db, REGION, SUPER_UIDS, hub, hooks, names }); chatPushTo = ch._test.pushTo; delete ch._test; Object.assign(exports, ch); }
// Backups für WexUmzug, We(x) Chat, WexApps und künftige Apps
{ const bk = require('./backup')({ db, REGION, SUPER_UIDS, bonImg: () => bonM.loadImg(), names: () => names.sync(), bkLog: (...a) => bkLog(...a), push: (...a) => pushSuper(...a),
  saveOld: { sl: (...a) => saveBackup('vorher-', ...a), std: (...a) => hooks.stdSaveBackup('wexstunden-vorher-', ...a) } }); delete bk._test; Object.assign(exports, bk); }

async function kasseUids() {
  const s = await db.collection('users').where('role', '==', 'kasse').get();
  const ok = s.docs.filter(d => { const u = d.data(); return !u.blocked && !u.slBlock && !u.deleted && !u.pending; }).map(d => d.id);
  return [...new Set([...ok, ...SUPER_UIDS])];
}

async function activeUids(filter) {
  const s = await db.collection('users').get();
  return s.docs.filter(d => { const u = d.data(); return !u.blocked && !u.slBlock && !u.deleted && !u.slGone && !u.pending && (!filter || filter(u)); }).map(d => d.id);
}
const adminUids = async () => [...new Set([...(await activeUids(u => u.role === 'admin')), ...SUPER_UIDS])];
const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
async function pname(id) { try { const d = await db.collection('products').doc(String(id)).get(); return (d.exists && d.data().name) || '(Getränk)'; } catch (e) { return '(Getränk)'; } }
const reqTxt = async r => (r.type === 'del' ? '−' : '+') + r.n + '× ' + await pname(r.p);

const dKey = t => t.slice(-16).replace(/[^A-Za-z0-9_-]/g, '_'); // Kürzel der Kennung (wie in der App)
// Während „Nicht stören“ nicht zugestellte Push merken (pro Handy), damit am Ende der Pause eine Sammel-Push kommt
async function holdPushes(held, p) {
  if (!held.length) return;
  const item = { title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), t: Date.now() };
  await Promise.all(held.map(h => db.collection('pushHeld').doc(h.uid + '_' + h.key)
    .set({ uid: h.uid, key: h.key, until: h.until, items: FieldValue.arrayUnion(item) }, { merge: true })
    .catch(e => console.warn('pushHeld', e))));
}
// Messung für die Verwaltung („Push-Gesundheit“): je Tag und Gerätetyp, wie viele Pushes zugestellt wurden und wie viele Kennungen ungültig waren (config/pushstats)
async function pushStatWrite(app, agg) {
  const labs = Object.keys(agg); if (!labs.length) return;
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }), o = {};
  labs.forEach(l => { const c = agg[l], k = l.replace(/[./\[\]*`~]/g, ' ').slice(0, 60); o[k] = {}; if (c.ok) o[k].ok = FieldValue.increment(c.ok); if (c.stale) o[k].stale = FieldValue.increment(c.stale); });
  await db.collection('config').doc('pushstats').set({ days: { [day]: { [app]: o } } }, { merge: true }).catch(e => console.warn('pushstats', e));
}
// Meldungen an den Super-Admin: zuerst Strichliste-Geräte, danach zusätzlich Geräte, die nur in WexStunden angemeldet sind
// (z. B. wenn nach einem Neustart nur eine App wieder angemeldet ist). Geräte mit derselben Bezeichnung wie ein Strichliste-Gerät bekommen es nicht doppelt.
async function pushSuper(uids, p) {
  const st = await pushTo(uids, p);
  try {
    if (hooks.stdPushTo) {
      const sn = await Promise.all([...new Set(uids)].filter(Boolean).map(u => db.collection('pushTokens').doc(u).get())), labs = [];
      sn.forEach(s => { if (s.exists) Object.entries(s.data().devs || {}).forEach(([k, d]) => { if (d && d.n && (!p.onlyKeys || p.onlyKeys.includes(k))) labs.push(d.n); }); });
      // Über WexApps kam es schon an: nicht noch einmal als WexStunden-Meldung
      const via = p.onlyKeys ? {} : await hub.docs(uids), rest = uids.filter(u => !via[u]);
      if (rest.length) st.std = await hooks.stdPushTo(rest, { ...p, go: '', skipLabels: labs, onlyKeys: p.onlyKeysStd });
    }
  } catch (e) { console.warn('pushSuper', e); }
  return st;
}
const pst = st => ({ t: Date.now(), g: st.gesendet || 0, ok: st.ok || 0, bad: (st.fehler || []).length, h: st.zurueck || 0 }); // Ergebnis eines Push für den Posteingang (WexSuperAdmin)
// Empfangsquittung: Jeder Test-Push trägt eine Kennung (rid). Die Handys melden beim Anzeigen zurück (pushReceipt, auch nachträglich, wenn sie offline waren);
// config/pushtest.rc.<rid> = { s gesendet, kind, e: { '<app>_<Kürzel>': Gerät }, g: { '<app>_<Kürzel>': angezeigt um } }
const newRid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
hooks.newRid = newRid;
// Nächster Nachsende-Zeitpunkt (ms, auf 15 Min. gerundet, nur innerhalb des Tagesfensters) – für die Anzeige in der Verwaltung
function rsNextT(cfg, s, stepMin, now) { let t = Math.max((+s || now) + stepMin * 60000, now); t = Math.ceil(t / 900000) * 900000; for (let i = 0; i < 200 && !rsHourOk(cfg, t); i++) t += 900000; return t; }
async function rcptExpect(app, p, list) {
  if (!p.rid || !list.length || p.plog) return; // p.plog: allgemeiner Verlauf (pushLog), nicht der Test-Speicher
  if (p.resend) { // Meldung an ein Mitglied mit Nachsenden: eigener Speicher je Meldung (pushResend/{rid}), nicht config/pushtest
    const e = {}; list.forEach(x => { e[app + '_' + x.k] = x.n; });
    const base = p.resendRun ? {} : { uid: String(p.resend), app, kind: String(p.kind || ''), s: +p.ts || Date.now(), n: 0, done: false, x: p.resendX || null, p: { t: String(p.title).slice(0, 120), b: String(p.body || '').slice(0, 300), g: String(p.go || ''), tg: String(p.tag || 'bell') } };
    try {
      if (!p.resendRun) { const cfg = await resendCfg(), steps = RS_ONLY[p.kind] ? RS_ONLY[p.kind].map(i => cfg.at[i]).filter(Boolean) : cfg.at;
        if (cfg.on && cfg.kinds[p.kind] !== false && steps.length) { base.nx = rsNextT(cfg, base.s, steps[0], Date.now()); await db.collection('pushLog').doc(String(p.rid)).set({ nx: base.nx, rk: true }, { merge: true }).catch(() => {}); } }
      await db.collection('pushResend').doc(String(p.rid)).set(Object.assign(base, { e }), { merge: true });
    } catch (err) { console.warn('rcptExpect resend', err); }
    return;
  }
  const ref = db.collection('config').doc('pushtest'), up = {};
  up['rc.' + p.rid + '.s'] = +p.ts || Date.now(); up['rc.' + p.rid + '.kind'] = String(p.kind || '');
  if (p.title) up['rc.' + p.rid + '.p'] = { t: String(p.title).slice(0, 120), b: String(p.body || '').slice(0, 300), g: String(p.go || ''), tg: String(p.tag || 'bell') }; // für das erneute Senden
  list.forEach(x => { up['rc.' + p.rid + '.e.' + app + '_' + x.k] = x.n; });
  try {
    await ref.update(up);
    const d = (await ref.get()).data() || {}, ids = Object.keys(d.rc || {});
    if (ids.length > 30) { const del = {}; ids.sort((a, b) => ((d.rc[a] || {}).s || 0) - ((d.rc[b] || {}).s || 0)).slice(0, ids.length - 30).forEach(i => { del['rc.' + i] = FieldValue.delete(); }); await ref.update(del); }
  } catch (e) { console.warn('rcptExpect', e); }
}
hooks.rcptExpect = rcptExpect;
// Warnung an den Super-Admin, wenn eines seiner Handys das Push-Abo verliert (je Gerät höchstens alle 6 Stunden; abschaltbar: config/pushtest.lossWarn = false)
async function lossWarn(appName, labels) {
  try {
    const cfg = await db.collection('config').doc('pushtest').get();
    if (cfg.exists && cfg.data().lossWarn === false) return;
    const ref = db.collection('pushState').doc('lossWarn'), s = await ref.get(), last = (s.exists && s.data()) || {}, now = Date.now(), up = {}, fresh = [];
    for (const l of [...new Set(labels)]) { const k = require('crypto').createHash('sha1').update(appName + '|' + l).digest('hex').slice(0, 10); if (now - (+last[k] || 0) < 6 * 3600000) continue; up[k] = now; fresh.push(l); }
    if (!fresh.length) return;
    await ref.set(up, { merge: true });
    await pushTo(SUPER_UIDS, { title: '⚠️ Push-Abo verloren', body: cut(fresh.join(', '), 120) + ' (' + appName + ') – App dort einmal öffnen.', go: 'admin:push', tag: 'loss', noLossWarn: true });
  } catch (e) { console.warn('lossWarn', e); }
}
hooks.lossWarn = lossWarn;
// Verlauf aller Push-Meldungen an Mitglieder (pushLog/{Kennung}, nur der Super-Admin liest in WexSuperAdmin, Löschen nach 14 Tagen):
// wer hat wann was bekommen – Geräte gesendet / angekommen (v) / angezeigt (g), zurückgehaltene („Nicht stören“) und Personen ohne Gerät
async function plogWrite(app, p, list, snaps, owner, tokens, held, exp, skip) {
  if (!p.rid || p.kind === 'test' || p.noLog) return;
  skip = skip || {};
  // Doppelter Weg über WexStunden (pushSuper): Geräte, die die Meldung schon über die Strichliste bekamen, werden übersprungen.
  // Hat niemand ein weiteres Gerät, ist der Eintrag nur ein Duplikat („nicht gesendet“) – dann keinen eigenen Verlaufseintrag schreiben.
  if (p.skipLabels && list.every(u => !tokens.some(t => owner[t] === u) && !held.some(x => x.uid === u) && (skip[u] || 0) > 0)) return;
  try {
    const to = {}, e = {}, eu = {}, ls = list.slice(0, 400);
    ls.forEach((u, i) => { const sn = snaps[i], none = !sn || !sn.exists || !(sn.data().tokens || []).length;
      to[u] = { n: tokens.filter(t => owner[t] === u).length, ok: exp.filter(x => x.u === u).length, h: held.filter(x => x.uid === u).length, x: none ? 1 : 0, sk: skip[u] || 0 }; });
    exp.forEach(x => { e[app + '_' + x.k] = x.n; eu[app + '_' + x.k] = x.u; });
    const base = p.resendRun ? { rs: FieldValue.arrayUnion(Date.now()) } : { s: +p.ts || Date.now(), app, kind: String(p.kind || ''), tg: String(p.tag || ''), t: String(p.title).slice(0, 120), b: String(p.body || '').slice(0, 200), go: String(p.go || ''), to };
    await db.collection('pushLog').doc(String(p.rid)).set(Object.assign(base, { e, eu }), { merge: true });
  } catch (err) { console.warn('plogWrite', err); }
}
hooks.plogWrite = plogWrite;
// Ziele (go) beim Antippen – die Strichliste wertet sie in pushGo() aus, die Admin-App in ihrem pushGo(), WexApps verteilt (wexhainis-apps/sw.js und hubRoute):
//   konto, kasse, myreq, mymsg (mymsg:hub = aus WexUmzug/WexApps/Chat geschrieben), myask, '' = nur öffnen
//   admin:<Bereich>[:ID] – req, ask:Tag, reg:Person bleiben in der Strichliste (reg beim Super-Admin → Admin-App);
//   inbox:Nachricht, user:Person, fam:Mitglied, backup, log, push, home gehen nur an den Super-Admin → in WexApps immer die Admin-App
async function pushTo(uids, p) {
  if (!p.rid && !p.noLog) p = Object.assign({}, p, { rid: newRid(), ts: Date.now(), plog: true });
  const list = [...new Set(uids)].filter(Boolean);
  const [snaps0, prefs] = await Promise.all([Promise.all(list.map(u => db.collection('pushTokens').doc(u).get())), Promise.all(list.map(u => db.collection('prefs').doc(u).get()))]);
  const { snaps, via } = p.noHub ? { snaps: snaps0, via: [] } : await hub.swap(snaps0, 'sl', p.onlyKeys); // weitergeleitete Mitglieder: nur WexApps
  // „Nicht stören“ (pro Handy): prefs/{uid}.pushDnd[Kürzel der Kennung] = Ende der Pause in ms
  const dnd = {}; prefs.forEach(p => { if (p.exists) dnd[p.id] = p.data().pushDnd || {}; });
  const now = Date.now(), owner = {}, tokens = [], held = [];
  snaps.forEach(s => { if (!s.exists) return; (s.data().tokens || []).forEach(t => {
    if (typeof t !== 'string' || owner[t]) return;
    if (p.onlyKeys && !p.onlyKeys.includes(dKey(t))) return; // erneutes Senden nur an bestimmte Geräte
    const end = p.noDnd ? 0 : (dnd[s.id] || {})[dKey(t)]; // noDnd: Test-Push ignoriert „Nicht stören“
    if (end > now) { held.push({ uid: s.id, key: dKey(t), until: end }); return; }
    owner[t] = s.id; tokens.push(t);
  }); });
  await holdPushes(held, p);
  // Statistik für die Server-Protokolle (wird von saveBackup ausgegeben, sonst ignoriert)
  const st = { an: list.length, ohneKennung: list.filter((u, i) => !snaps[i].exists || !(snaps[i].data().tokens || []).length).length, gesendet: tokens.length, zurueck: held.length, ok: 0, fehler: [] };
  // Empfänger (nur bei wenigen, z. B. Backup an den Super-Admin) mit Namen und Zahl der Geräte ins Protokoll
  if (list.length <= 5) { const nm = await Promise.all(list.map(async u => { try { const d = await db.collection('users').doc(u).get(); return (d.exists && d.data().name) || u.slice(0, 6); } catch (e) { return u.slice(0, 6); } }));
    st.empf = list.map((u, i) => nm[i] + ': ' + tokens.filter(t => owner[t] === u).length + ' Gerät(e)' + (held.filter(h => h.uid === u).length ? ', ' + held.filter(h => h.uid === u).length + ' zurückgehalten' : '')); }
  if (!tokens.length) { await plogWrite('sl', p, list, snaps, owner, tokens, held, []); return st; }
  const data = Object.assign({ a: p.a || 'sl', title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), tag: String(p.tag || 'bell') }, p.rid ? { rid: String(p.rid), ts: String(p.ts || Date.now()) } : {});
  const exp = [], lostSuper = [], agg = {}, again = [], labOf = (u, t) => { const sn = snaps.find(x => x.id === u), dv = sn && sn.exists ? (sn.data().devs || {})[dKey(t)] : null; return (dv && dv.n) || 'unbekanntes Gerät'; };
  for (let i = 0; i < tokens.length; i += 500) {
    const chunk = tokens.slice(i, i + 500);
    const res = await getMessaging().sendEachForMulticast({ tokens: chunk, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } });
    // ungültige Kennungen (App gelöscht, Erlaubnis entzogen) aufräumen
    const dead = {};
    st.ok += res.successCount;
    res.responses.forEach((r, k) => {
      const c = r.error && r.error.code;
      const L = labOf(owner[chunk[k]], chunk[k]); (agg[L] = agg[L] || { ok: 0, stale: 0 }); if (!c) agg[L].ok++; else if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') agg[L].stale++;
      if (c) st.fehler.push(c);
      if (!c && p.rid) exp.push({ k: dKey(chunk[k]), n: L, u: owner[chunk[k]] });
      if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') {
        (dead[owner[chunk[k]]] = dead[owner[chunk[k]]] || []).push(chunk[k]);
        if (SUPER_UIDS.includes(owner[chunk[k]])) lostSuper.push(L);
        // welches Gerät und wie lange angemeldet – für die Fehlersuche im Protokoll
        const sn = snaps.find(x => x.id === owner[chunk[k]]), dv = sn && sn.exists ? (sn.data().devs || {})[dKey(chunk[k])] : null;
        (st.alt = st.alt || []).push(dv && dv.n ? dv.n + ', angemeldet vor ' + Math.round((Date.now() - (+dv.t || Date.now())) / 60000) + ' Min' : 'ältere Anmeldung ohne Angaben');
      }
    });
    await Promise.all(Object.keys(dead).map(u => hub.drop('pushTokens', u, dead[u])));
    again.push(...hub.lost(via, snaps, dead));
  }
  await pushStatWrite('sl', agg);
  if (p.rid) { await plogWrite('sl', p, list, snaps, owner, tokens, held, exp); await rcptExpect('sl', p, exp); }
  if (lostSuper.length && !p.noLossWarn) await lossWarn('Getränke', lostSuper);
  if (again.length && !p.onlyKeys) { const r = await pushTo(again, Object.assign({}, p, { noHub: true })); st.gesendet += r.gesendet; st.ok += r.ok; } // WexApps-Kennung ungültig → über die Strichliste
  return st;
}

// 0. Neue Anmeldung wartet auf Freischaltung → Super-Admin und Admins

// ---- Nachsenden an Mitglieder (ab Strichliste 2.116.0) ----
// Wichtige Meldungen (Zahlungsaufforderung, Freischaltung, Entscheidung zum Begleichungsantrag, Stunden abgelehnt, neuer Einsatz) tragen eine Kennung.
// Der Server merkt sich je Meldung in pushResend/{Kennung}, welche Geräte sie bekommen haben (e) und welche sie angezeigt haben (g, v).
// Alle 5 Minuten: Geräte ohne Quittung bekommen die Meldung zu den Zeitpunkten aus config/pushresend.at (Minuten) noch einmal – nur tagsüber (from–to Uhr),
// „Nicht stören“ gilt weiter, und es endet, sobald das Gerät quittiert, die App geöffnet wird (Signal „open“) oder die Sache erledigt ist.
const RS_KINDS = { pay: 'Zahlungsaufforderung', approve: 'Freischaltung', req: 'Entscheidung zum Begleichungsantrag', hours: 'Stunden abgelehnt', einsatz: 'Neuer Einsatz', plan: 'Einsatzplan veröffentlicht' };
const RS_ONLY = { einsatz: [1] }; // Einsatz: nur der zweite Zeitpunkt (ca. 3 Std.)
const RS_AT = [10, 180, 1440];
async function resendCfg() {
  try {
    const s = await db.collection('config').doc('pushresend').get(), c = s.exists ? s.data() : {};
    const at = Array.isArray(c.at) ? [...new Set(c.at.map(Number).filter(x => x >= 1 && x <= 4320))].sort((a, b) => a - b).slice(0, 5) : [];
    const hh = (v, d) => (Number.isFinite(+v) && +v >= 0 && +v <= 24 && v !== null && v !== '') ? Math.round(+v) : d;
    return { on: c.on !== false, at: at.length ? at : RS_AT, from: hh(c.from, 8), to: hh(c.to, 21), kinds: c.kinds || {} };
  } catch (e) { return { on: true, at: RS_AT, from: 8, to: 21, kinds: {} }; }
}
const rsHourOk = (cfg, t) => { const h = +new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: 'numeric', hourCycle: 'h23' }).format(new Date(t)); return cfg.from < cfg.to ? (h >= cfg.from && h < cfg.to) : (h >= cfg.from || h < cfg.to); };
async function pushRes(app, uids, p, kind) {
  const send = (u, q) => app === 'std' ? (hooks.stdPushTo ? hooks.stdPushTo(u, q) : null) : pushTo(u, q);
  const list = [...new Set(uids)].filter(Boolean), cfg = await resendCfg();
  if (!RS_KINDS[kind] || !cfg.on || cfg.kinds[kind] === false) return send(list, p);
  let last = null;
  for (let i = 0; i < list.length; i += 10) await Promise.all(list.slice(i, i + 10).map(async u => { try { last = await send([u], Object.assign({}, p, { rid: newRid(), ts: Date.now(), kind, resend: u })); } catch (e) { console.warn('pushRes', kind, e); } }));
  return list.length === 1 ? last : { gesendet: list.length };
}
hooks.pushRes = pushRes;
async function rsValid(r) { // ist die Sache noch offen? sonst nicht mehr nachsenden
  try {
    const x = r.x || {};
    if (r.kind === 'pay') { const s = await db.collection('payask').doc(r.uid).get(), v = s.exists && s.data(); return !!v && v.t === x.t && !v.readAt; }
    if (r.kind === 'hours') { const s = await db.collection('stunden').doc(String(x.id || '-')).get(); return s.exists && s.data().status === 'abgelehnt'; }
    if (r.kind === 'einsatz') {
      const e = await db.collection('einsaetze').doc(String(x.id || '-')).get(); if (!e.exists) return false;
      const v = e.data(); if (v.closed || v.planPub || v.done || !(+v.dl > Date.now())) return false;
      return !(await db.collection('einsatzMeld').doc(x.id + '_' + r.uid).get()).exists;
    }
    if (r.kind === 'plan') { const m = await db.collection('stdrem').doc(String(x.rem || '-')).get(); return m.exists && m.data().seen !== true; }
    if (r.kind === 'approve') { const u = await db.collection('users').doc(r.uid).get(), v = u.exists && u.data(); return !!v && v.pending !== true && !v.blocked && !v.deleted; }
    return true;
  } catch (e) { return true; }
}
const rsEnd = async (d, why) => { await d.ref.update({ done: true, why }); await db.collection('pushLog').doc(d.id).set({ nx: null, nw: why }, { merge: true }).catch(() => {}); };
exports.pushNachsendenMitglieder = onSchedule({ region: REGION, memory: '512MiB', timeoutSeconds: 240, schedule: 'every 5 minutes', timeZone: 'Europe/Berlin' }, async () => {
  try { const old = await db.collection('pushLog').where('s', '<', Date.now() - 14 * 864e5).limit(200).get(); await Promise.all(old.docs.map(d => d.ref.delete())); } catch (e) { console.warn('pushLog aufräumen', e); }
  const cfg = await resendCfg(), now = Date.now(), log = [];
  const s = await db.collection('pushResend').where('done', '==', false).limit(400).get();
  for (const d of s.docs) {
    try {
      const r = d.data(), age = (now - (+r.s || 0)) / 60000;
      const steps = RS_ONLY[r.kind] ? RS_ONLY[r.kind].map(i => cfg.at[i]).filter(Boolean) : cfg.at;
      if (!cfg.on || cfg.kinds[r.kind] === false) { await rsEnd(d, 'aus'); continue; }
      if (age > 4320) { await rsEnd(d, 'abgelaufen'); continue; }
      const keys = Object.keys(r.e || {}).filter(k => k.startsWith(r.app + '_') && !(r.g || {})[k] && !(r.v || {})[k]);
      if (!keys.length) { await rsEnd(d, 'quittiert'); continue; }
      const n = +r.n || 0; if (n >= steps.length) { await rsEnd(d, 'fertig'); continue; }
      { const nx = rsNextT(cfg, r.s, steps[n], now); if (r.nx !== nx) { await d.ref.update({ nx }); await db.collection('pushLog').doc(d.id).set({ nx, rk: true }, { merge: true }).catch(() => {}); } }
      const due = steps.filter(x => age >= x).length; if (due <= n || !rsHourOk(cfg, now)) continue;
      if (!(await rsValid(r))) { await rsEnd(d, 'erledigt'); continue; }
      const q = { title: r.p.t, body: r.p.b, go: r.p.g, tag: r.p.tg, rid: d.id, ts: r.s, kind: r.kind, resend: r.uid, resendRun: true, noLossWarn: true, onlyKeys: keys.map(k => k.slice(r.app.length + 1)) };
      await (r.app === 'std' ? (hooks.stdPushTo ? hooks.stdPushTo([r.uid], q) : null) : pushTo([r.uid], q));
      await d.ref.update({ n: due, last: now }); log.push({ t: now, uid: r.uid, kind: r.kind, n: due, d: keys.length });
    } catch (e) { console.warn('nachsendenMitglieder', d.id, e); }
  }
  // erledigte Einträge nach 3 Tagen entfernen
  try { const o = await db.collection('pushResend').where('done', '==', true).limit(200).get(); await Promise.all(o.docs.filter(x => now - (+x.data().s || 0) > 3 * 864e5).map(x => x.ref.delete())); } catch (e) { console.warn('pushResend cleanup', e); }
  if (log.length) { try { const ref = db.collection('config').doc('pushresend'), cur = ((await ref.get()).data() || {}).last || []; await ref.set({ last: log.reverse().concat(cur).slice(0, 15) }, { merge: true }); } catch (e) { console.warn('pushresend last', e); } }
});

// Manuell nachsenden (Verwaltung → Push-Verlauf → „Jetzt nachsenden“): die Verwaltung trägt config/pushresend.man.<Kennung> = Zeit ein,
// der Server sendet die Meldung noch einmal an alle Geräte, die sie nicht angezeigt haben, und entfernt den Eintrag wieder.
exports.pushNachsendenManuell = onDocumentWritten({ ...opt, document: 'config/pushresend' }, async event => {
  const a = event.data && event.data.after && event.data.after.data(), man = (a && a.man) || {}, ids = Object.keys(man).slice(0, 5); if (!ids.length) return;
  const ref = event.data.after.ref;
  for (const id of ids) {
    try {
      const d = await db.collection('pushLog').doc(id).get(); if (!d.exists) continue;
      const r = d.data(), by = {};
      Object.keys(r.e || {}).filter(k => k.startsWith(r.app + '_') && !(r.g || {})[k]).forEach(k => { const u = (r.eu || {})[k]; if (u) (by[u] = by[u] || []).push(k.slice(r.app.length + 1)); });
      for (const u of Object.keys(by)) {
        const q = { title: r.t, body: r.b || '', go: r.go || '', tag: r.tg || 'bell', rid: id, ts: r.s, kind: r.kind || '', resendRun: true, plog: true, noLossWarn: true, onlyKeys: by[u] };
        await (r.app === 'std' ? (hooks.stdPushTo ? hooks.stdPushTo([u], q) : null) : pushTo([u], q));
      }
    } catch (e) { console.warn('nachsendenManuell', id, e); }
  }
  await ref.update(Object.fromEntries(ids.map(i => ['man.' + i, FieldValue.delete()]))).catch(e => console.warn('man löschen', e));
});

exports.pushNeueAnmeldung = onDocumentCreated({ ...opt, document: 'users/{uid}' }, async event => {
  const u = event.data && event.data.data();
  if (!u || u.pending !== true) { console.log('signup: übersprungen', event.params.uid, u ? 'pending=' + u.pending : 'keine Daten'); return; }
  const to = (await adminUids()).filter(x => x !== event.params.uid);
  console.log('signup: sende an', to.length, 'Empfänger für', event.params.uid);
  await pushTo(to, { title: '🆕 Neue Anmeldung', body: (cut(u.name, 40) || 'Jemand') + ' wartet auf Freischaltung', go: 'admin:reg:' + event.params.uid, tag: 'signup:' + event.params.uid });
});

// 0b. Erinnerung: Anmeldung wartet länger als einen Tag → eine zweite Push an Super-Admin und Admins (je Person nur einmal)
exports.pushFreischaltungErinnerung = onSchedule({ region: REGION, schedule: 'every day 10:00', timeZone: 'Europe/Berlin' }, async () => {
  await names.sync().catch(e => console.warn('pubnames', e)); // Sicherheitsnetz, z. B. nach dem Einspielen eines Backups
  const s = await db.collection('users').where('pending', '==', true).get(), now = Date.now();
  for (const d of s.docs) {
    const u = d.data(); if (u.deleted || u.slGone || !(+u.t) || now - (+u.t) < 864e5) continue;
    const ref = db.collection('pushState').doc('signup-remind_' + d.id);
    if ((await ref.get()).exists) continue;
    await ref.set({ at: now });
    await pushTo((await adminUids()).filter(x => x !== d.id), { title: '⏰ Freischaltung offen', body: (cut(u.name, 40) || 'Jemand') + ' wartet seit über einem Tag', go: 'admin:reg:' + d.id, tag: 'signup-remind:' + d.id });
  }
});

// 0c. Konto freigeschaltet / gesperrt / Rolle geändert → Betroffene (und bei Sperre/Rolle der Super-Admin)
const ROLE_LABEL = { '': 'Mitglied', admin: 'Getränke-Admin', vorstand: 'Vorstand', kasse: 'Kassenwart' };
exports.pushKontoAenderung = onDocumentUpdated({ ...opt, document: 'users/{uid}' }, async event => {
  const b = event.data.before.data() || {}, a = event.data.after.data() || {}, uid = event.params.uid, nm = cut(a.name, 40) || 'Ein Konto';
  const sup = SUPER_UIDS.filter(x => x !== uid);
  if (b.pending === true && a.pending !== true && !a.deleted && !a.blocked && !a.slBlock) {
    await pushRes('sl', [uid], { title: '✅ Freigeschaltet', body: 'Du kannst jetzt Getränke buchen.', go: '', tag: 'approved:' + uid }, 'approve');
  }
  const bl = x => !!(x.blocked || x.slBlock);
  if (!bl(b) && bl(a)) {
    await pushTo([uid], { title: 'Konto gesperrt', body: 'Dein Zugang zur Getränke-App wurde gesperrt.', go: '', tag: 'acct:' + uid });
    await pushSuper(sup, { title: 'Konto gesperrt', body: nm, go: 'admin:user:' + uid, tag: 'acct-s:' + uid });
  } else if (bl(b) && !bl(a)) {
    await pushTo([uid], { title: 'Konto entsperrt', body: 'Du kannst die Getränke-App wieder nutzen.', go: '', tag: 'acct:' + uid });
    await pushSuper(sup, { title: 'Konto entsperrt', body: nm, go: 'admin:user:' + uid, tag: 'acct-s:' + uid });
  }
  if ((b.role || '') !== (a.role || '') && !a.pending) {
    const r = x => ROLE_LABEL[x || ''] || String(x);
    await pushTo([uid], { title: 'Neue Rolle', body: 'Du bist jetzt: ' + r(a.role), go: '', tag: 'role:' + uid });
    await pushSuper(sup, { title: 'Rolle geändert', body: nm + ': ' + r(b.role) + ' → ' + r(a.role), go: 'admin:user:' + uid, tag: 'role-s:' + uid });
  }
});

// 0d. Wochenübersicht → Super-Admin. Wochentag und An/Aus stehen in config/weekly { on, day } (0 = Sonntag … 6 = Samstag), gesendet um 18 Uhr
const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
exports.pushWochenuebersicht = onSchedule({ region: REGION, memory: '512MiB', timeoutSeconds: 300, schedule: 'every day 18:00', timeZone: 'Europe/Berlin' }, async () => {
  const c = await db.collection('config').doc('weekly').get(), cfg = c.exists ? c.data() : {};
  if (cfg.on !== true) return;
  const today = WD[new Date().toLocaleDateString('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' })];
  if (today !== +cfg.day) return;
  const [ps, sc, bc, py, pr, rq, us, fm] = await Promise.all(['products', 'scans', 'buscosts', 'pays', 'payreq', 'reqs', 'users', 'fam'].map(n => db.collection(n).get()));
  const prod = {}; ps.docs.forEach(d => { prod[d.id] = d.data(); });
  const priceAt = (pid, t) => { const p = prod[pid]; if (!p) return 0; if (t != null && Array.isArray(p.ph)) { const e = p.ph.filter(x => t < x.u).sort((a, b) => a.u - b.u)[0]; if (e) return +e.v || 0; } return +p.price || 0; };
  const since = Date.now() - 7 * 864e5, cost = {}, root = famRoot(fm.docs, new Set(us.docs.filter(d => { const u = d.data(); return !u.deleted && !u.slGone; }).map(d => d.id))); let week = 0, n = 0;
  sc.docs.forEach(d => { const x = d.data(), v = priceAt(x.p, x.t), u = root(x.uid); cost[u] = (cost[u] || 0) + v; if ((x.t || 0) >= since) { week += v; n++; } });
  bc.docs.forEach(d => { const x = d.data(), u = root(x.uid); cost[u] = (cost[u] || 0) + (+x.amt || 0); });
  const paid = {}; py.docs.forEach(d => { const x = d.data(); if (x.storno) return; const u = root(x.uid); paid[u] = (paid[u] || 0) + (+x.amt || 0); });
  let open = 0, persons = 0;
  Object.keys(cost).forEach(u => { const o = Math.round((cost[u] - (paid[u] || 0)) * 100) / 100; if (o > 0.004) { open += o; persons++; } });
  const payOpen = pr.docs.filter(d => d.data().status === 'open').length, reqOpen = rq.docs.filter(d => d.data().status === 'open').length;
  const pend = us.docs.filter(d => { const u = d.data(); return u.pending === true && !u.deleted && !u.slGone; }).length;
  await pushTo(SUPER_UIDS, {
    title: '📊 Wochenübersicht',
    body: 'Umsatz 7 Tage: ' + eur(week) + ' (' + n + ' Getränke) · Offen: ' + eur(open) + ' bei ' + persons + ' Pers. · Offene Anträge: ' + (payOpen + reqOpen) + (pend ? ' · Freischaltungen: ' + pend : ''),
    go: 'admin:home', tag: 'weekly'
  });
});

// 1. Neuer Antrag → Kasse
exports.pushNeuerAntrag = onDocumentCreated({ ...opt, document: 'payreq/{id}' }, async event => {
  const r = event.data && event.data.data(); if (!r || r.status !== 'open') return;
  const uids = (await kasseUids()).filter(u => u !== r.uid);
  await pushTo(uids, { title: '💶 Antrag auf Begleichung', body: (r.name || 'Jemand') + ': ' + eur(r.amt), go: 'kasse', tag: 'req-new:' + event.params.id });
});

// Kassenzettel (bon.js)
const bonM = require('./bon')({ db, opt, pushTo, kasseUids, eur, cut, remindDue, remindGroup });
exports.pushKassenzettel = bonM.pushKassenzettel;

// 2. + 3. Antwort auf Antrag bzw. Storno → Mitglied
exports.pushAntragAntwort = onDocumentUpdated({ ...opt, document: 'payreq/{id}' }, async event => {
  const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid) return;
  if (b.status === 'open' && a.status === 'ok') return pushRes('sl', [a.uid], { title: 'Begleichung gebucht ✓', body: eur(a.amt), go: 'konto', tag: 'myreq:' + event.params.id + ':' + a.status }, 'req');
  if (b.status === 'open' && a.status === 'no') return pushRes('sl', [a.uid], { title: 'Begleichung abgelehnt', body: eur(a.amt) + (a.reason ? ' – ' + String(a.reason).slice(0, 80) : ''), go: 'konto', tag: 'myreq:' + event.params.id + ':' + a.status }, 'req');
  if (b.status === 'ok' && a.status === 'no' && a.reason === 'Zahlung storniert') return pushTo([a.uid], { title: 'Zahlung storniert', body: eur(a.amt) + ' ist wieder offen', go: 'konto', tag: 'myreq:' + event.params.id + ':' + a.status });
});

// 4. Zahlungsaufforderung → Mitglied (auch beim Ersetzen einer bestehenden)
exports.pushAufforderung = onDocumentWritten({ ...opt, document: 'payask/{uid}' }, async event => {
  const a = event.data.after && event.data.after.data(); if (!a) return;
  const b = event.data.before && event.data.before.data();
  if (b && b.t === a.t) return; // nur echte neue Aufforderung, nicht „gelesen“-Markierung
  await pushRes('sl', [event.params.uid], { title: '📨 Zahlungsaufforderung', body: 'Bitte ' + eur(a.amt) + ' überweisen', go: 'konto', tag: 'myask', resendX: { t: a.t } }, 'pay');
});

// Partymodus gestartet → alle freigeschalteten Mitglieder (außer dem, der ihn gestartet hat)
exports.pushPartyStart = onDocumentWritten({ ...opt, document: 'config/party' }, async event => {
  const a = event.data.after && event.data.after.data(); if (!a || a.on !== true) return;
  const b = event.data.before && event.data.before.data();
  if (b && b.on === true && b.t === a.t) return; // nur echter Start, keine Änderung der Effekte
  if (a.until && Date.now() >= a.until) return;
  const uids = (await activeUids()).filter(u => u !== a.by);
  const bis = a.until ? ' (bis ' + new Date(a.until).toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Berlin' }) + ' Uhr)' : '';
  await pushTo(uids, { title: '🪩 Partymodus gestartet', body: cut((await names.pub(a.by, a.byName) || 'Ein Admin') + ' hat den Partymodus gestartet' + bis + '. Öffne die App und mach mit!', 120), go: '', tag: 'party' });
});

// Kritische Aktionen eines Getränke-Admins (aus dem Protokoll log/{id}) → Super-Admin
const KRIT = {
  getraenk: /^(legt Getränk|löscht Getränk)|aus dem Sortiment genommen|wieder im Sortiment|: Preis /,
  buchung: /^(Zahlung gelöscht|löscht Antrag|löscht \d+ erledigte)|storniert/i,
  tag: /^(löscht |verwirft )|öffnet .* wieder$/,
  person: /^(entfernt (?!das Profilbild)(?!.* aus dem Bus-Check-in)|löscht den Eintrag|stellt .* wieder her|lehnt die Anmeldung|löscht Gruppe)/,
  system: /^importiert/
};
exports.pushKritischeAktion = onDocumentCreated({ ...opt, document: 'log/{id}' }, async event => {
  const l = event.data && event.data.data(); if (!l || !l.uid || !l.text) return;
  if (SUPER_UIDS.includes(l.uid)) return;
  const re = KRIT[l.type]; if (!re || !re.test(String(l.text))) return;
  const u = await db.collection('users').doc(l.uid).get();
  if (!u.exists || u.data().role !== 'admin') return; // nur Getränke-Admins
  await pushSuper(SUPER_UIDS, { title: '⚠️ ' + cut(l.who || u.data().name || 'Admin', 30), body: cut(l.text, 140), go: 'admin:log', tag: 'krit:' + event.params.id });
});

// Test-Push je Mitglied: der Super-Admin legt in der App ein Protokoll-Dokument (type 'pushtest', to = Ziel) an; Ergebnis kommt in res.sl zurück
exports.pushTestStrichliste = onDocumentCreated({ ...opt, document: 'log/{id}' }, async event => {
  const l = event.data && event.data.data(); if (!l || l.type !== 'pushtest' || !l.to || !SUPER_UIDS.includes(l.uid)) return;
  let res;
  try { res = await pushTo([String(l.to)], { title: '🔔 Test-Push (Getränke)', body: 'Test vom Super-Admin – dieses Gerät erhält Pushes.', go: '', tag: 'test:' + event.params.id }); }
  catch (e) { res = { fehler: ['intern: ' + cut(e && e.message, 80)] }; }
  // We(x) Chat nur, wenn die Person dafür freigeschaltet ist (off: nicht freigeschaltet)
  let ch = { off: true };
  try { const u = await db.collection('users').doc(String(l.to)).get();
    if (SUPER_UIDS.includes(String(l.to)) || (u.exists && u.data().chat === true)) ch = await chatPushTo([String(l.to)], { title: '🔔 Test-Push (We(x) Chat)', body: 'Test vom Super-Admin – dieses Gerät erhält Pushes.', go: '', tag: 'chat-test:' + event.params.id }); }
  catch (e) { ch = { fehler: ['intern: ' + cut(e && e.message, 80)] }; }
  await event.data.ref.set({ res: { sl: res || {}, ch: ch || {} } }, { merge: true });
});

// 5. Neuer Korrekturantrag → Getränke-Admins und Super-Admin
exports.pushNeuerKorrektur = onDocumentCreated({ ...opt, document: 'reqs/{id}' }, async event => {
  const r = event.data && event.data.data(); if (!r || r.status !== 'open') return;
  const uids = (await adminUids()).filter(u => u !== r.uid);
  await pushTo(uids, { title: 'Neuer Korrekturantrag', body: (r.name || 'Jemand') + ': ' + await reqTxt(r), go: 'admin:req', tag: 'req-new:' + event.params.id });
});

// 6. Korrekturantrag entschieden → antragstellende Person
exports.pushKorrekturAntwort = onDocumentUpdated({ ...opt, document: 'reqs/{id}' }, async event => {
  const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || b.status !== 'open' || a.status === 'open') return;
  await pushTo([a.uid], { title: 'Antrag ' + (a.status === 'ok' ? 'genehmigt ✓' : 'abgelehnt'), body: await reqTxt(a) + (a.reason ? ' – ' + cut(a.reason, 80) : ''), go: 'myreq', tag: 'myreq:' + event.params.id });
});

// 7. Rückfrage eines Admins → Mitglied (neu) bzw. Antwort → fragender Admin
exports.pushRueckfrage = onDocumentCreated({ ...opt, document: 'asks/{id}' }, async event => {
  const a = event.data && event.data.data(); if (!a || !a.uid || a.status !== 'open') return;
  await pushTo([a.uid], { title: 'Rückfrage von ' + (await names.pub(a.by, a.byName) || 'einem Admin'), body: cut(a.text, 140), go: 'myask', tag: 'myask:' + event.params.id });
});
exports.pushRueckfrageAntwort = onDocumentUpdated({ ...opt, document: 'asks/{id}' }, async event => {
  const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.by || !a.answerAt || a.answerAt === b.answerAt) return;
  await pushTo([a.by], { title: 'Antwort von ' + (a.name || 'Mitglied'), body: cut(a.answer, 140), go: 'admin:ask:' + (a.day || ''), tag: 'ask-ans:' + event.params.id });
});

// 8. Kontakt & Feedback: neue Nachricht → Super-Admin; Antwort → die Person
// Kontakt & Feedback aus den anderen Apps (WexBase → wexContact): info beginnt mit dem App-Namen, z. B. „WexUmzug v1.19.0“
const msgApp = m => { const x = /^(WexUmzug|WexApps|We\(x\) Chat|[A-Z][\wäöüß() ]{2,24}?) v\d/.exec(String(m.info || '')); return x && !/^(Version|WexStunden)/.test(x[1]) ? ' (' + ((/ · zu ([^·]{2,30})/.exec(String(m.info)) || [])[1] || x[1]).trim() + ')' : ''; };
// Nachrichten und Antworten aus WexStunden verschicken beide Apps; wer über WexApps alles auf einem Weg bekommt, soll sie nur einmal sehen (dann nur die von WexStunden)
const notHub = async (uids, is) => { if (!is) return uids; const via = await hub.docs(uids); return uids.filter(u => !via[u]); };
exports.pushNachricht = onDocumentCreated({ ...opt, document: 'msgs/{id}' }, async event => {
  const m = event.data && event.data.data(); if (!m) return;
  const t = m.kind === 'bug' ? 'Fehlermeldung' : m.kind === 'idea' ? 'Feedback' : 'Neue Nachricht';
  // Nachrichten aus WexStunden gehen schon über deren eigene Funktion an die WexStunden-Geräte
  const viaStd = /^WexStunden/.test(String(m.info || '')), to = await notHub(SUPER_UIDS.filter(u => u !== m.uid), viaStd);
  const st = await (viaStd ? pushTo : pushSuper)(to, { title: t + (m.name ? ' von ' + m.name : '') + msgApp(m), body: cut(m.text, 160), go: 'admin:inbox:' + event.params.id, tag: 'msg-new:' + event.params.id });
  await event.data.ref.update(Object.assign({ 'pushSt.sl': pst(st) }, st.std ? { 'pushSt.std': pst(st.std) } : {})).catch(e => console.warn('pushSt', e));
});
exports.pushNachrichtAntwort = onDocumentUpdated({ ...opt, document: 'msgs/{id}' }, async event => {
  const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || !a.replyAt || a.replyAt === b.replyAt) return;
  const p = { title: 'Antwort von ' + (a.replyBy || 'der Verwaltung'), body: cut(a.reply, 140), tag: 'myreply:' + event.params.id };
  // Aus We(x) Chat geschrieben: zuerst dorthin (eigene Geräteliste); ist dort kein Gerät angemeldet, über die Strichliste
  if (/^We\(x\) Chat/.test(String(a.info || ''))) { const c = await chatPushTo([a.uid], { ...p, go: '@fb' }).catch(e => { console.warn('Antwort Chat', e); return {}; }); if (c.ok) return; }
  const st = await pushTo(await notHub([a.uid], /^WexStunden/.test(String(a.info || ''))), { ...p, go: /^(WexUmzug|WexApps|We\(x\) Chat) v/.test(String(a.info || '')) ? 'mymsg:hub' : 'mymsg' });
  await event.data.after.ref.update({ 'replySt.sl': pst(st) }).catch(e => console.warn('replySt', e));
});

// 9. Getränk ausgebucht (gebucht ≥ eingeladen + Reserve) → Getränke-Admins und Super-Admin
exports.pushAusgebucht = onDocumentUpdated({ ...opt, document: 'dused/{dayId}' }, async event => {
  const b = event.data.before.data() || {}, a = event.data.after.data() || {}, pid = a.last;
  if (typeof pid !== 'string' || pid === 'last') return;
  const nb = +b[pid] || 0, na = +a[pid] || 0; if (na <= nb) return;
  const [day, prod] = await Promise.all([db.collection('days').doc(event.params.dayId).get(), db.collection('products').doc(pid).get()]);
  if (!day.exists || !prod.exists) return;
  const load = day.data().load || {}, p = prod.data();
  if (p.over == null || p.over === '' || !Object.keys(load).some(k => load[k] > 0)) return; // ohne Buchungsgrenze nichts melden
  const lim = (+load[pid] || 0) + (+p.over || 0);
  if (!(nb < lim && na >= lim)) return;
  await pushTo(await adminUids(), { title: (p.name || 'Getränk') + ' ist ausgebucht', body: 'Eingeladen ' + (+load[pid] || 0) + ' + Reserve ' + (+p.over || 0) + ' – alle gebucht', go: 'admin:ask:' + event.params.dayId, tag: 'soldout:' + event.params.dayId + ':' + pid });
});

// 10. Nachricht des Super-Admins → alle / Admins und Vorstand / einzelne Personen
exports.pushNachrichtAnAlle = onDocumentCreated({ ...opt, document: 'bcmsg/{id}' }, async event => {
  const b = event.data && event.data.data(); if (!b || !b.text) return;
  if (b.until && Date.now() > b.until) return;
  let uids;
  if (b.to === 'list') uids = (b.uids || []).filter(Boolean);
  else if (b.to === 'staff') uids = await activeUids(u => u.role === 'admin' || u.role === 'vorstand');
  else uids = (await db.collection('users').get()).docs.filter(d => { const u = d.data(); return !u.blocked && !u.deleted && !u.pending && ((!u.slBlock && !u.slGone) || (u.apps === true && !u.appsBlock)); }).map(d => d.id);
  uids = uids.filter(u => u !== b.by);
  await pushTo(uids, { title: cut(b.title, 60) || ('Nachricht von ' + (await names.pub(b.by, b.byName) || 'der Verwaltung')), body: cut(b.text, 160), go: 'bc', tag: 'bc:' + event.params.id });
});

// 11. + 12. „Nicht stören“ vorbei → Sammel-Push mit dem, was in der Pause nicht zugestellt wurde (einmal pro Handy, danach gelöscht)
async function flushHeld(ref, snap) {
  const h = snap.data(), now = Date.now();
  const [pf, tk] = await Promise.all([db.collection('prefs').doc(h.uid).get(), db.collection('pushTokens').doc(h.uid).get()]);
  const end = ((pf.exists && pf.data().pushDnd) || {})[h.key] || 0;
  if (end > now) { if (end !== h.until) await ref.update({ until: end }); return; } // Pause wurde verlängert
  const items = (h.items || []).filter(i => i && now - i.t < 25 * 3600000).sort((a, b) => a.t - b.t);
  const token = await hub.token(tk, h.uid, h.key);
  await ref.delete(); // erst löschen, dann senden: lieber einmal zu wenig als doppelt
  if (!token || !items.length) return;
  const n = items.length, one = items[0];
  const data = n === 1
    ? { title: cut(one.title, 60), body: cut(one.body, 160), go: one.go || '', tag: 'dnd-end' }
    : { title: '🔔 ' + n + ' Meldungen während „Nicht stören“', body: cut(items.slice(-3).map(i => i.title).join(' · ') + (n > 3 ? ' …' : ''), 160), go: '', tag: 'dnd-end' };
  data.a = 'sl';
  await getMessaging().send({ token, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } })
    .then(() => console.log('dnd-end nachgesendet', h.uid, n, 'Meldung(en)'))
    .catch(e => console.warn('dnd-end', e && e.code));
}
// Pause ist von selbst abgelaufen (kein Schreibvorgang) → alle paar Minuten nachsehen
// Nachsenden: Test-Pushes (mit Kennung), die ein Gerät nach 4 / 14 / 30 Minuten noch nicht quittiert hat, gehen an genau dieses Gerät noch einmal
// (gleiche Kennung und gleiches Tag: eine schon angezeigte Meldung wird nur ersetzt, nicht doppelt). Höchstens 3 Wiederholungen, nur Geräte des Super-Admins (alle Apps mit Push).
const SIM_ORG = o => ['std', 'both', 'ch', 'um', 'ap'].includes(o) ? o : 'sl'; // Herkunft der simulierten Mitglieder-Nachricht
async function nachsendenRun(rid, r, manuell) {
  const by = {}; Object.keys(r.e || {}).filter(k => !(r.g || {})[k]).forEach(k => { const a = k.split('_')[0]; if (TP_APP[a]) (by[a] = by[a] || []).push(k.slice(a.length + 1)); });
  if (!Object.keys(by).length || !r.p) return 0;
  const ref = db.collection('config').doc('pushtest'), now = Date.now();
  const up = { ['rc.' + rid + '.rl']: FieldValue.arrayUnion(manuell ? now + 0.5 : now) }; if (!manuell) up['rc.' + rid + '.rs'] = FieldValue.increment(1);
  await ref.update(up); // rl: Zeitpunkte des Nachsendens (Anzeige im Admin; ,5 = von Hand)
  let n = 0;
  for (const a of Object.keys(by)) { n += by[a].length;
    const go = r.kind === 'sim' ? (a === 'std' ? 'adm:msg' : 'admin:inbox') : r.p.g;
    await tpSend(a, SUPER_UIDS, { title: r.p.t, body: r.p.b, go, tag: r.p.tg, rid, ts: r.s, kind: r.kind, noDnd: true, noLossWarn: true, onlyKeys: by[a] }); }
  return n;
}
exports.pushNachsenden = onSchedule({ region: REGION, schedule: 'every 5 minutes', timeZone: 'Europe/Berlin' }, async () => {
  const d = (await db.collection('config').doc('pushtest').get()).data() || {}, now = Date.now();
  // Einstellbar im Admin (config/pushtest.resendCfg = { on, at: [Minuten, …] }); Standard 4/14/30 Min.
  const cfg = d.resendCfg || {}, AFTER = Array.isArray(cfg.at) ? cfg.at.map(Number).filter(x => x >= 1 && x <= 1430).sort((a, b) => a - b).slice(0, 8) : [4, 14, 30], RS_ON = cfg.on !== false;
  // Verzögerte Test-Nachricht (Admin: „Mitglieder-Nachricht simulieren“ mit Verzögerung): Zeit erreicht → sofort auslösen
  const sl = d.simlater;
  if (sl && sl.at) {
    try {
      if (sl.at <= now) {
        // Serie: noch weitere Nachrichten offen → nächster Termin alle `every` Minuten (höchstens 100 Stück)
        const left = Math.min(+sl.left || 0, 99), every = Math.max(1, Math.min(+sl.every || 5, 60));
        await db.collection('config').doc('pushtest').update({ simlater: left > 0 ? { at: Math.max(+sl.at + every * 60000, now + 60000), origin: SIM_ORG(sl.origin), every, left: left - 1 } : FieldValue.delete(), sim: { t: now, origin: SIM_ORG(sl.origin), name: 'Test-Mitglied' } });
      }
    } catch (e) { console.warn('simlater', e); }
  }
  for (const [rid, r] of Object.entries(d.rc || {})) {
    if (!RS_ON) break;
    const n = +r.rs || 0, age = (now - (+r.s || 0)) / 60000;
    if (n >= AFTER.length || age < AFTER[n] || age > AFTER[n] + 90) continue;
    try { await nachsendenRun(rid, r, false); } catch (e) { console.warn('nachsenden', e); }
  }
});
// Von Hand: Der Admin schreibt resend { rid, t } – die offenen Geräte dieses Laufs bekommen den Push sofort erneut (zählt nicht gegen die automatischen Versuche)
exports.pushNachsendenJetzt = onDocumentWritten({ region: REGION, document: 'config/pushtest' }, async event => {
  const b = (event.data.before && event.data.before.data()) || {}, a = (event.data.after && event.data.after.data()) || {}, rs = a.resend;
  if (!rs || !rs.t || rs.t === (b.resend || {}).t || Date.now() - rs.t > 2 * 60000 || !a.rc || !a.rc[rs.rid]) return;
  try { await nachsendenRun(String(rs.rid), a.rc[rs.rid], true); } catch (e) { console.warn('nachsenden von Hand', e); }
});
exports.pushNachNichtStoeren = onSchedule({ region: REGION, schedule: 'every 5 minutes', timeZone: 'Europe/Berlin' }, async () => {
  const s = await db.collection('pushHeld').where('until', '<=', Date.now()).get();
  await Promise.all(s.docs.map(d => flushHeld(d.ref, d).catch(e => console.warn('flushHeld', e))));
});
// Pause wurde in der App vorzeitig beendet („Jetzt beenden“) → sofort zustellen
exports.pushNachNichtStoerenEnde = onDocumentWritten({ ...opt, document: 'prefs/{uid}' }, async event => {
  const b = ((event.data.before && event.data.before.data()) || {}).pushDnd || {}, a = ((event.data.after && event.data.after.data()) || {}).pushDnd || {}, now = Date.now();
  const keys = Object.keys(a).filter(k => (+a[k] || 0) <= now && (+b[k] || 0) > now);
  await Promise.all(keys.map(async k => { const ref = db.collection('pushHeld').doc(event.params.uid + '_' + k), s = await ref.get(); if (s.exists) await flushHeld(ref, s); }));
});

// 13b. Erinnerungen an Offenes (täglich 10 Uhr, „Nicht stören“ wird über pushTo beachtet). Jede Sache wird höchstens so oft erinnert
//      wie unten angegeben; der Stand steht in pushState/remind_… (nur Server). Erledigte Sachen tauchen in den Abfragen nicht mehr auf.
//      Zahlungsaufforderung → Mitglied nach 7 und 14 Tagen (nicht, solange ein eigener Antrag auf Begleichung offen ist)
//      Antrag auf Begleichung → Kasse nach 2 Tagen · Korrekturantrag → Admins nach 2 Tagen
//      Rückfrage unbeantwortet → Mitglied nach 3 Tagen · Kontakt & Feedback ohne Antwort → Super-Admin nach 3 Tagen
const DAY = 864e5;
async function remindDue(key, srcT, steps) { // gibt die Nummer der fälligen Erinnerung zurück (1, 2 …) oder 0
  if (!(+srcT)) return 0;
  const ref = db.collection('pushState').doc('remind_' + key), s = await ref.get(), st = s.exists ? s.data() : {};
  const n = st.t === +srcT ? (+st.n || 0) : 0;
  if (n >= steps.length || Date.now() - srcT < steps[n] * DAY) return 0;
  await ref.set({ t: +srcT, n: n + 1, at: Date.now() });
  return n + 1;
}
// Protokoll (Sammlung log, nur der Super-Admin liest sie): erscheint in WexSuperAdmin unter Protokoll → Erinnerungen
const rlog = (uid, text) => db.collection('log').add({ t: Date.now(), date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }),
  uid: uid || '', who: 'Server', type: 'push', text: cut(text, 300) }).catch(e => console.warn('remind log', e));
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
async function remindGroup(recips, items, title, go, tag, to) { // eine Sammel-Push je Empfänger, eigene Sachen zählen nicht
  if (!items.length) return;
  await Promise.all(items.map(i => rlog(i.uid, '⏰ Erinnerung an ' + to + ': ' + i.text)));
  await Promise.all(recips.map(u => {
    const mine = items.filter(i => i.uid !== u); if (!mine.length) return null;
    return pushTo([u], { title: title(mine.length), body: cut(mine.map(i => i.text).join(' · '), 160), go, tag }).catch(e => console.warn('remind', tag, e));
  }));
}
exports.pushErinnerungen = onSchedule({ region: REGION, memory: '512MiB', timeoutSeconds: 300, schedule: 'every day 10:00', timeZone: 'Europe/Berlin' }, async () => {
  await shopM.shWieder().catch(e => console.warn('Shop: wieder da', e));   // einmal am Tag nachholen, was ein Auslöser verpasst hat
  const active = new Set(await activeUids()), open = c => db.collection(c).where('status', '==', 'open').get();
  const [asksP, payreq, reqs, asks, msgs, fam] = await Promise.all([db.collection('payask').get(), open('payreq'), open('reqs'), open('asks'), open('msgs'), db.collection('fam').where('st', '==', 'ok').get()]);
  const root = famRoot(fam.docs, active); // in einer Familie zahlt jemand anderes: keine Erinnerung an das Mitglied
  const sent = { aufforderung: 0, kasse: 0, korrektur: 0, rueckfrage: 0, nachricht: 0 };
  // Zahlungsaufforderungen → Mitglied
  const hasReq = new Set(payreq.docs.map(d => d.data().uid));
  for (const d of asksP.docs) {
    const a = d.data(), uid = a.uid || d.id;
    if (!active.has(uid) || root(uid) !== uid || hasReq.has(uid) || !(+a.amt > 0)) continue;
    const n = await remindDue('payask_' + d.id, a.t, [7, 14]); if (!n) continue;
    sent.aufforderung++;
    await rlog(uid, '⏰ Erinnerung an ' + (a.name || 'Mitglied') + ': Zahlungsaufforderung ' + eur(a.amt) + ' offen (' + n + '. von 2)');
    await pushTo([uid], { title: '⏰ Zahlungsaufforderung offen', body: 'Bitte ' + eur(a.amt) + ' überweisen' + (n > 1 ? ' – letzte Erinnerung' : ''), go: 'konto', tag: 'myask' }).catch(e => console.warn('remind payask', e));
  }
  // Rückfragen → Mitglied
  for (const d of asks.docs) {
    const a = d.data(); if (!a.uid || !active.has(a.uid)) continue;
    if (!await remindDue('ask_' + d.id, a.t, [3])) continue;
    sent.rueckfrage++;
    await rlog(a.uid, '⏰ Erinnerung an ' + (a.name || 'Mitglied') + ': Rückfrage' + (a.byName ? ' von ' + a.byName : '') + ' noch offen – „' + cut(a.text, 80) + '“');
    await pushTo([a.uid], { title: '⏰ Rückfrage noch offen', body: (a.byName ? await names.pub(a.by, a.byName) + ': ' : '') + cut(a.text, 120), go: 'myask', tag: 'myask:' + d.id }).catch(e => console.warn('remind ask', e));
  }
  // Anträge auf Begleichung → Kasse (gesammelt)
  const kItems = [];
  for (const d of payreq.docs) { const r = d.data(); if (await remindDue('payreq_' + d.id, r.t, [2])) kItems.push({ uid: r.uid, text: 'Antrag auf Begleichung von ' + (r.name || 'Jemand') + ' ' + eur(r.amt) }); }
  sent.kasse = kItems.length;
  sent.kassenzettel = await bonM.remind().catch(e => { console.warn('remind bon', e); return 0; });
  await remindGroup(await kasseUids(), kItems, n => '⏰ ' + plural(n, 'Antrag', 'Anträge') + ' auf Begleichung offen', 'kasse', 'remind-kasse', 'Kasse');
  // Korrekturanträge → Getränke-Admins und Super-Admin (gesammelt)
  const rItems = [];
  for (const d of reqs.docs) { const r = d.data(); if (await remindDue('req_' + d.id, r.t, [2])) rItems.push({ uid: r.uid, text: 'Korrekturantrag von ' + (r.name || 'Jemand') + ': ' + await reqTxt(r) }); }
  sent.korrektur = rItems.length;
  await remindGroup(await adminUids(), rItems, n => '⏰ ' + plural(n, 'Korrekturantrag', 'Korrekturanträge') + ' offen', 'admin:req', 'remind-req', 'Getränke-Admins');
  // Kontakt & Feedback ohne Antwort → Super-Admin (gesammelt)
  const mItems = [];
  for (const d of msgs.docs) { const m = d.data(); if (m.replyAt) continue; if (await remindDue('msg_' + d.id, m.t, [3])) mItems.push({ uid: m.uid, text: 'Nachricht von ' + (m.name || 'Jemand') + ' ohne Antwort – „' + cut(m.text, 50) + '“' }); }
  sent.nachricht = mItems.length;
  await remindGroup(SUPER_UIDS, mItems, n => '⏰ ' + plural(n, 'Nachricht', 'Nachrichten') + ' ohne Antwort', 'admin:inbox', 'remind-msg', 'Super-Admin');
  console.log('Erinnerungen', JSON.stringify(sent));
});

// 13. Backup-Erinnerung → Super-Admin (wie die Erinnerung in der App: überfällig nach „every“ Tagen, Standard 30; 0 = aus)
exports.pushBackupErinnerung = onSchedule({ region: REGION, schedule: 'every day 09:00', timeZone: 'Europe/Berlin' }, async () => {
  const s = await db.collection('config').doc('backup').get(), c = Object.assign({ every: 30, t: 0 }, s.exists ? s.data() : {});
  const every = +c.every || 0, t = +c.t || 0;
  if (every <= 0 || Date.now() - t <= every * 864e5) return;
  const days = t ? Math.floor((Date.now() - t) / 864e5) : 0;
  await pushSuper(SUPER_UIDS, { title: 'Zeit für ein Backup', body: t ? 'Das letzte Backup ist ' + days + (days === 1 ? ' Tag' : ' Tage') + ' her.' : 'Es gibt noch kein Backup.', go: 'admin:backup', tag: 'backup-due' });
});

// 14. Automatisches Backup: jede Nacht um 3 Uhr, gleiche Datei wie der Backup-Knopf in der App (ohne Profilbilder),
//     im Firebase Storage unter backups/. Die letzten 30 Dateien bleiben, ältere werden gelöscht. Einspielen: Datei herunterladen
//     und in der App unter „Backup einspielen“ wählen. Voraussetzung: Firebase Storage ist aktiviert und seine Regeln sind gesperrt (Standard: kein Zugriff).
const BACKUP_COLS = ['products', 'days', 'scans', 'buscosts', 'pays', 'paynotes', 'payreq', 'payask', 'zahlnr', 'rechnungen', 'belege', 'kzettel', 'paydata', 'fam', 'famkids', 'users', 'config', 'reqs', 'msgs', 'log', 'album', 'ueggs', 'drv', 'undos', 'asks', 'checkins', 'stockmv', 'bcmsg'];
const bkOut = v => v && typeof v === 'object' ? (typeof v.toMillis === 'function' ? { __ts: v.toMillis() } : Array.isArray(v) ? v.map(bkOut) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bkOut(x)]))) : v;
async function buildBackup(by) {
  const out = { v: 4, app: 'server', exported: new Date().toISOString(), by, active: null, meta: {}, data: {}, skipped: ['Profilbilder (nicht gewählt)', 'Fotos der Kassenzettel (eigener Ordner backups/kassenzettel)'] };
  for (const c of BACKUP_COLS) {
    const snap = await db.collection(c).get(); out.data[c] = {};
    snap.docs.forEach(d => { out.data[c][d.id] = bkOut(d.data()); });
  }
  const ms = await db.collection('meta').doc('state').get();
  if (ms.exists) { const x = ms.data(); out.meta = { eggs: bkOut(x.eggs), epoch: bkOut(x.epoch) }; out.active = x.active || null; }
  return { json: JSON.stringify(out), n: Object.keys(out.data.scans || {}).length };
}
// Backup im Protokoll vermerken (Sammlung log, Typ backup – nur der Super-Admin liest sie; WexSuperAdmin → Protokoll → Backups).
// Auch von functions/stundentracker.js genutzt (WexStunden-Backups).
const bkLog = (text, uid) => db.collection('log').add({ t: Date.now(), date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }),
  uid: uid || '', who: 'Server', type: 'backup', text: String(text).slice(0, 300) }).catch(e => console.warn('backup log', e));
const kbTxt = n => n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
// Datei speichern, ältere mit gleichem Präfix aufräumen (die letzten „keep“ bleiben), Erinnerung in der App zurücksetzen
async function saveBackup(prefix, name, by, keep, uid) {
  try {
    const { json, n } = await buildBackup(by), bucket = getStorage().bucket(); await bonM.saveImg();   // Fotos der Kassenzettel: jedes nur einmal
    await bucket.file('backups/' + prefix + name + '.json').save(json, { contentType: 'application/json' });
    const [files] = await bucket.getFiles({ prefix: 'backups/' + prefix });
    const old = files.map(f => f.name).sort().slice(0, -keep);
    await Promise.all(old.map(nm => bucket.file(nm).delete().catch(e => console.warn('backup delete', e))));
    await db.collection('config').doc('backup').set({ t: Date.now(), by: 'server', byName: by, n, full: true }, { merge: true });
    console.log('Backup ok', prefix + name, n, 'Buchungen');
    await bkLog('💾 Backup Getränke erstellt – ' + by + ': ' + prefix + name + '.json · ' + n + ' Buchungen · ' + kbTxt(Buffer.byteLength(json)) + (old.length ? ' · ' + old.length + ' ältere gelöscht' : ''), uid);
    await pushSuper(SUPER_UIDS, { title: '✅ WexGetränke-Backup gesichert', body: by + ' · ' + n + ' Buchungen', go: 'admin:backup', tag: 'backup-ok' })
      .then(st => console.log('backup push WexGetränke', JSON.stringify(st))).catch(e => console.warn('backup push', e));
  } catch (e) {
    console.error('Backup fehlgeschlagen', prefix + name, e);
    await bkLog('⚠️ Backup Getränke fehlgeschlagen – ' + by + ': ' + prefix + name + ' · ' + String(e && e.message || e).slice(0, 120), uid);
    await pushSuper(SUPER_UIDS, { title: '⚠️ WexGetränke-Backup fehlgeschlagen', body: by + ' – bitte in den Server-Protokollen prüfen', go: 'admin:log', tag: 'backup-fail' })
      .then(st => console.log('backup push WexGetränke', JSON.stringify(st))).catch(x => console.warn('backup push', x));
    throw e;
  }
}
const bkOpt = { region: REGION, memory: '512MiB', timeoutSeconds: 300 };
exports.autoBackup = onSchedule({ ...bkOpt, schedule: 'every day 03:00', timeZone: 'Europe/Berlin' }, async () => {
  await saveBackup('strichliste-backup-', new Date().toISOString().slice(0, 10), 'automatisch (Server)', 30);
});
// 15. Tag abgeschlossen → sofort ein Backup (Ordner backups/, Dateiname tag-DATUM-ID-…; die letzten 30 bleiben)
exports.backupBeiTagEnde = onDocumentUpdated({ ...bkOpt, document: 'days/{id}' }, async event => {
  const b = event.data.before.data() || {}, a = event.data.after.data() || {};
  // Nur beim Abschließen („Tag abschließen“), nicht schon bei „Scannen beenden“
  const closed = b.closed !== true && a.closed === true;
  if (!closed) return;
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  await saveBackup('tag-', (a.date || 'tag') + '-' + event.params.id.slice(0, 8) + '-' + 'abgeschlossen' + '-' + stamp, 'automatisch beim Tag-Abschließen (Server)', 30);
});

// (Jedes Server-Backup meldet sich per Push beim Super-Admin: Erfolg mit Buchungszahl, Fehler als Warnung.)
// 16. Backup per Knopf in der App (nur Super-Admin): Die App schickt ihr Anmelde-Token, der Server prüft es und speichert
//     die Datei im Storage (backups/manuell-DATUM-UHRZEIT.json; die letzten 30 bleiben).
exports.serverBackup = onRequest({ ...bkOpt, cors: true, invoker: 'public' }, async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
    const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
    if (!m) return res.status(401).json({ error: 'Nicht angemeldet' });
    const tok = await getAuth().verifyIdToken(m[1]).catch(() => null);
    if (!tok || !SUPER_UIDS.includes(tok.uid)) return res.status(403).json({ error: 'Nur für den Super-Admin' });
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
    const name = 'manuell-' + stamp + '.json';
    await saveBackup('manuell-', stamp, 'manuell (Server)', 30, tok.uid);
    res.json({ ok: true, file: 'backups/' + name });
  } catch (e) { console.error('serverBackup', e); res.status(500).json({ error: 'Backup fehlgeschlagen' }); }
});

// 17. Push-Kennung im Hintergrund erneuern: Der Service Worker eines Handys (Periodic Background Sync) meldet nach verlorenem Push-Abo eine neue Kennung.
//     Ausweis: Geräte-Kennung (d) + Geheimnis, dessen SHA-256 die App beim Anmelden in devs[…].h hinterlegt hat. Gilt für Strichliste (pushTokens), WexStunden (stdPushTokens) und WexApps (appsPushTokens).
exports.pushRenew = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5 }, async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
    const b = req.body || {}, col = b.app === 'std' ? 'stdPushTokens' : b.app === 'sl' ? 'pushTokens' : b.app === 'hub' ? 'appsPushTokens' : '';
    const okS = s => typeof s === 'string' && s.length > 0 && s.length < 600;
    if (!col || !okS(b.u) || !okS(b.d) || !okS(b.s) || !okS(b.t) || !/^[\w:.\-]+$/.test(b.t) || b.u.includes('/')) return res.status(400).json({ error: 'Ungültig' });
    const ref = db.collection(col).doc(b.u), h = require('crypto').createHash('sha256').update(b.s).digest('hex');
    const ok = await db.runTransaction(async tx => {
      const s = await tx.get(ref); if (!s.exists) return false;
      const x = s.data(), devs = Object.assign({}, x.devs || {}), toks = Array.isArray(x.tokens) ? x.tokens : [];
      const own = Object.keys(devs).filter(k => devs[k] && devs[k].d === b.d);
      if (!own.some(k => devs[k].h === h)) return false;
      const base = devs[own.find(k => devs[k].h === h)];
      const nt = [b.t].concat(toks.filter(t => t !== b.t && !own.includes(dKey(t)))).slice(0, 8), ndevs = {};
      nt.forEach(t => { const k = dKey(t); if (devs[k] && !own.includes(k)) ndevs[k] = devs[k]; });
      ndevs[dKey(b.t)] = { n: base.n || 'unbekanntes Gerät', t: Date.now(), d: b.d, h, e: '-', ps: base.ps || 0, r: Date.now() };
      tx.set(ref, Object.assign({ tokens: nt, t: Date.now(), devs: ndevs }, x.off ? { off: x.off } : {}));
      return true;
    });
    if (!ok) return res.status(403).json({ error: 'Nicht erlaubt' });
    res.json({ ok: true });
  } catch (e) { console.error('pushRenew', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
});

// Empfangsquittung: Das Handy meldet (aus dem Service Worker, ggf. verspätet), dass ein Test-Push angezeigt wurde. Prüfung wie bei pushRenew (Geräte-ID + Geheimnis).
exports.pushReceipt = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5 }, async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
    let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } } b = b || {};
    const col = b.app === 'std' ? 'stdPushTokens' : b.app === 'sl' ? 'pushTokens' : b.app === 'hub' ? 'appsPushTokens' : b.app === 'ch' ? 'chatPushTokens' : '', okS = x => typeof x === 'string' && x.length > 0 && x.length < 600;
    if (!col || !okS(b.u) || !okS(b.d) || !okS(b.s) || !/^[a-z0-9]{3,24}$/.test(String(b.rid)) || b.u.includes('/')) return res.status(400).json({ error: 'Ungültig' });
    const snap = await db.collection(col).doc(b.u).get(); if (!snap.exists) return res.status(403).json({ error: 'Nicht erlaubt' });
    const devs = snap.data().devs || {}, h = require('crypto').createHash('sha256').update(b.s).digest('hex');
    const k = Object.keys(devs).find(x => devs[x] && devs[x].d === b.d && devs[x].h === h);
    if (!k) return res.status(403).json({ error: 'Nicht erlaubt' });
    if (b.app === 'hub') { if (!['sl', 'std', 'ch', 'hub'].includes(b.a)) return res.status(400).json({ error: 'Ungültig' }); b.app = b.a; } // über WexApps: zählt für die App, um die es geht
    if (b.rid === 'open') { // App wurde geöffnet: offene Nachsende-Meldungen dieser Person in dieser App sind damit erledigt
      const og = Math.min(+b.g || Date.now(), Date.now() + 60000), q = await db.collection('pushResend').where('uid', '==', b.u).get();
      await Promise.all(q.docs.filter(x => { const v = x.data(); return v.app === b.app && !v.done; }).map(x => Promise.all([x.ref.update({ done: true, why: 'geöffnet', opened: og }), db.collection('pushLog').doc(x.id).update({ nx: null, nw: 'geöffnet' }).catch(() => {})])));   // auch im Verlauf, sonst steht dort weiter „nächstes …“
      return res.json({ ok: true });
    }
    const g = Math.min(+b.g || Date.now(), Date.now() + 60000), ts = +b.ts || 0, key = b.app + '_' + k, ref = db.collection('config').doc('pushtest'), d = (await ref.get()).data() || {};
    if (b.rid === 'probe') { if ((d.probe && d.probe.dev || {})[key]) await ref.update({ ['probe.dev.' + key + '.rg']: g, ['probe.dev.' + key + '.rs']: ts }); }
    else if (d.rc && d.rc[b.rid]) await ref.update({ ['rc.' + b.rid + (b.st === 'r' ? '.v.' : '.g.') + key]: g }); // st=r: Push im Service Worker angekommen (noch vor dem Anzeigen)
    else { const rr = db.collection('pushResend').doc(String(b.rid)); if ((await rr.get()).exists) await rr.update({ [(b.st === 'r' ? 'v.' : 'g.') + key]: g }); } // Meldung mit Nachsenden
    await db.collection('pushLog').doc(String(b.rid)).update({ [(b.st === 'r' ? 'v.' : 'g.') + key]: g }).catch(() => {}); // Verlauf
    res.json({ ok: true });
  } catch (e) { console.error('pushReceipt', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
});

// 18. „Test-Nachricht senden“ in WexApps (Mein Konto): schickt eine Push nur an das Gerät, auf dem getippt wurde. „Nicht stören“ gilt nicht. Höchstens alle 10 Sekunden.
exports.hubPushTest = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 3 }, async (req, res) => {
  try {
    if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
    const m = /^Bearer (.+)$/.exec(req.get('Authorization') || ''), tok = m ? await getAuth().verifyIdToken(m[1]).catch(() => null) : null;
    if (!tok) return res.status(401).json({ error: 'Nicht angemeldet' });
    const k = String((req.body || {}).k || ''), id = String((req.body || {}).id || '');
    if (!/^[A-Za-z0-9_-]{8,16}$/.test(k) || !/^[a-z0-9]{4,24}$/.test(id)) return res.status(400).json({ error: 'Ungültig' });
    const s = await db.collection('appsPushTokens').doc(tok.uid).get(), token = ((s.exists && s.data().tokens) || []).find(t => typeof t === 'string' && dKey(t) === k);
    if (!token) return res.json({ ok: false, why: 'weg' });
    const ref = db.collection('pushState').doc('hubtest_' + tok.uid);
    const go = await db.runTransaction(async tx => { const x = await tx.get(ref); if (x.exists && Date.now() - (+x.data().t || 0) < 10000) return false; tx.set(ref, { t: Date.now() }); return true; });
    if (!go) return res.json({ ok: false, why: 'warten' });
    try { await getMessaging().send({ token, data: { a: 'wa', title: '🔔 Test-Nachricht', body: 'Push funktioniert auf diesem Gerät.', go: '', tag: 'test', test: id }, webpush: { headers: { Urgency: 'high', TTL: '300' } } }); }
    catch (e) {
      if (e && (e.code === 'messaging/registration-token-not-registered' || e.code === 'messaging/invalid-registration-token')) { await hub.drop('appsPushTokens', tok.uid, [token]); await ref.delete(); return res.json({ ok: false, why: 'weg' }); }
      throw e;
    }
    res.json({ ok: true });
  } catch (e) { console.error('hubPushTest', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
});

// 14. Backups ohne öffentlichen Link: Die Firebase Console legt beim Öffnen einer Datei einen Download-Token an
//     (firebaseStorageDownloadTokens). Wer diesen Link kennt, kann die Datei ohne Anmeldung laden.
//     Taucht in backups/ ein solcher Token auf, wird er sofort wieder entfernt. Download nur noch angemeldet (WexSuperAdmin).
const BUCKET = 'wexhainis-getraenkestrichliste.firebasestorage.app';
async function stripToken(o) {
  if (!o || !String(o.name || '').startsWith('backups/')) return;
  if (!(o.metadata && o.metadata.firebaseStorageDownloadTokens)) return;
  await getStorage().bucket(o.bucket).file(o.name).setMetadata({ metadata: { firebaseStorageDownloadTokens: null } });
  console.log('Download-Token entfernt', o.name);
}
const stOpt = { region: REGION, bucket: BUCKET };
exports.backupTokenEntfernen = onObjectMetadataUpdated(stOpt, ev => stripToken(ev.data).catch(e => console.warn('token', ev.data && ev.data.name, e)));
exports.backupTokenNeu = onObjectFinalized(stOpt, ev => stripToken(ev.data).catch(e => console.warn('token', ev.data && ev.data.name, e)));

// 15. Test-Push an den Super-Admin (WexSuperAdmin → Online → Test-Push). Einstellungen in config/pushtest:
//     { on, times: ['08:00', …], days: [1..7] (1 = Montag), apps: ['sl', 'std', 'ch', 'hub'], now: ms (Knopf „Jetzt senden“) }
//     Geplant: alle 15 Minuten prüfen, ob eine Uhrzeit fällig ist (Fenster 20 Min., jeder Termin nur einmal, Stand in pushState/testpush).
//     „Nicht stören“ gilt nicht. Ergebnis im Server-Protokoll („test push …“) und im Protokoll (log, Typ system).
//     WexUmzug und die Admin-App haben keine eigenen Push-Geräte: ihre Meldungen laufen über Strichliste/WexApps.
const TP_APP = { sl: 'WexGetränke', std: 'Stundentracker', ch: 'We(x) Chat', hub: 'WexApps' };
const TP_GO = { sl: 'admin', std: 'adm:cfg', ch: '@adm', hub: '' };
const tpSend = (a, uids, p) => a === 'std' ? (hooks.stdPushTo ? hooks.stdPushTo(uids, p) : null) : a === 'ch' ? chatPushTo(uids, p) : a === 'hub' ? hubPushTo(uids, p) : pushTo(uids, p);
// Direkt an die in WexApps angemeldeten Geräte (appsPushTokens), unabhängig von der Weiterleitung – nur für Tests
async function hubPushTo(uids, p) {
  const st = { an: uids.length, gesendet: 0, ok: 0, fehler: [] }, exp = [];
  for (const u of uids) {
    const s = await db.collection('appsPushTokens').doc(u).get(), d = s.exists ? s.data() : {}, dead = [];
    const toks = (d.tokens || []).filter(t => typeof t === 'string' && (!p.onlyKeys || p.onlyKeys.includes(dKey(t)))); if (!toks.length) continue;
    const data = Object.assign({ a: 'hub', title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), tag: String(p.tag || 'bell') }, p.rid ? { rid: String(p.rid), ts: String(p.ts || Date.now()) } : {});
    const res = await getMessaging().sendEachForMulticast({ tokens: toks, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } });
    st.gesendet += toks.length; st.ok += res.successCount;
    res.responses.forEach((r, k) => { const c = r.error && r.error.code; if (!c) { exp.push({ k: dKey(toks[k]), n: ((d.devs || {})[dKey(toks[k])] || {}).n || 'unbekanntes Gerät' }); return; }
      st.fehler.push(c); if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') dead.push(toks[k]); });
    if (dead.length) await hub.drop('appsPushTokens', u, dead);
  }
  if (p.rid) await rcptExpect('hub', p, exp);
  return st;
}
// Geräte-Auswahl für Tests (config/pushtest.devs = ['sl_<Kürzel>', 'std_<Kürzel>', …]); leer = alle Geräte. Ergebnis: Kürzel-Liste je App oder undefined
// WexApps-Geräte (hub_…) gelten für jede App, weil deren Pushes bei Weiterleitung dort ankommen (own: nur die eigenen Geräte der App)
const devSel = (cfg, app, own) => { const l = Array.isArray(cfg && cfg.devs) ? cfg.devs.filter(x => typeof x === 'string') : []; return l.length ? l.filter(x => x.startsWith(app + '_') || (!own && x.startsWith('hub_'))).map(x => x.slice(x.indexOf('_') + 1)) : undefined; };
async function sendTestPush(cfg, why) {
  const apps = (Array.isArray(cfg.apps) && cfg.apps.length ? cfg.apps : ['sl']).filter(a => TP_APP[a]), res = [];
  for (const a of apps) {
    let st = null;
    try { st = await tpSend(a, SUPER_UIDS, { title: '🔔 Test-Push', body: TP_APP[a] + ' · ' + why, go: TP_GO[a], tag: 'testpush-' + a, noDnd: true, rid: newRid(), ts: Date.now(), kind: 'test', onlyKeys: devSel(cfg, a) }); }
    catch (e) { st = { fehler: [String(e && e.code || e)] }; }
    console.log('test push', TP_APP[a], JSON.stringify(st || {}));
    res.push(TP_APP[a] + ': ' + (st && st.gesendet ? (st.ok || 0) + ' von ' + st.gesendet + ' Gerät(en) zugestellt' : 'kein Gerät angemeldet') + (st && st.fehler && st.fehler.length ? ' (' + st.fehler.length + ' veraltete Kennung(en) entfernt' + (st.alt && st.alt.length ? ': ' + st.alt.join('; ') : '') + ')' : ''));
  }
  const text = cut('🔔 Test-Push (' + why + ') – ' + res.join(' · '), 300);
  await db.collection('log').add({ t: Date.now(), date: new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }), uid: '', who: 'Server', type: 'system', text })
    .catch(e => console.warn('test push log', e));
  // die letzten 5 Ergebnisse für die Karte in WexSuperAdmin (spart dort das Laden des ganzen Protokolls)
  const ref = db.collection('config').doc('pushtest'), cur = await ref.get().catch(() => null);
  await ref.set({ last: [{ t: Date.now(), text }].concat(((cur && cur.exists && cur.data().last) || [])).slice(0, 5) }, { merge: true }).catch(e => console.warn('test push last', e));
}
exports.pushTestGeplant = onSchedule({ region: REGION, schedule: '*/15 * * * *', timeZone: 'Europe/Berlin' }, async () => {
  const s = await db.collection('config').doc('pushtest').get(); if (!s.exists) return;
  // Lebenszeichen: wann der Server zuletzt geprüft hat (Anzeige in der Verwaltung)
  await s.ref.set({ tick: Date.now() }, { merge: true }).catch(e => console.warn('tick', e));
  const c = s.data(); if (!c.on || !Array.isArray(c.times) || !c.times.length) return;
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hourCycle: 'h23' }).formatToParts(new Date()).map(x => [x.type, x.value]));
  const wd = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 }[p.weekday], days = Array.isArray(c.days) && c.days.length ? c.days.map(Number) : [1, 2, 3, 4, 5, 6, 7];
  if (!days.includes(wd)) return;
  const nowM = +p.hour * 60 + +p.minute, date = p.year + '-' + p.month + '-' + p.day;
  const due = c.times.filter(t => /^\d{2}:\d{2}$/.test(t)).filter(t => { const m = +t.slice(0, 2) * 60 + +t.slice(3); return nowM >= m && nowM < m + 20; });
  if (!due.length) return;
  const ref = db.collection('pushState').doc('testpush'), st = await ref.get(), sent = (st.exists && st.data().sent) || [];
  const todo = due.filter(t => !sent.includes(date + ' ' + t)); if (!todo.length) return;
  await ref.set({ sent: sent.concat(todo.map(t => date + ' ' + t)).slice(-50) });
  await sendTestPush(c, 'geplant ' + todo.join(', ') + ' Uhr');
});
// Messung: solange config/pushtest.probe.on gilt, geht alle 5 Minuten ein Push an jedes Gerät des Super-Admins (Strichliste, WexStunden, We(x) Chat und WexApps).
// Jedes Abo wird einzeln ausgewertet (probe.dev.<app>_<Kürzel> = { a App, n Gerät, t0 angemeldet, first, ok letzte Zustellung, cnt Anzahl, lost, why,
// rg/rs letzte Empfangsquittung: angezeigt um / gesendet um }). Ein verlorenes Abo bleibt mit seinem Zeitpunkt in der Liste stehen.
exports.pushProbe = onSchedule({ region: REGION, schedule: '*/5 * * * *', timeZone: 'Europe/Berlin' }, async () => {
  await names.ensure().catch(e => console.warn('Mitgliederliste', e)); // legt sie an, falls es sie noch nicht gibt
  const ref = db.collection('config').doc('pushtest'), s = await ref.get(); if (!s.exists) return;
  const pr = s.data().probe; if (!pr || !pr.on) return;
  if (Date.now() > (pr.until || 0)) { await ref.update({ 'probe.on': false }).catch(() => {}); return; }
  const dv = pr.dev || {}, up = {}, now = Date.now(), items = [], cols = [['sl', 'pushTokens'], ['std', 'stdPushTokens'], ['ch', 'chatPushTokens'], ['hub', 'appsPushTokens']];
  const snaps = await Promise.all(cols.map(c => Promise.all(SUPER_UIDS.map(u => db.collection(c[1]).doc(u).get()))));
  cols.forEach(([a, col], ci) => snaps[ci].forEach(sn => { if (!sn.exists) return; const d = sn.data(), devs = d.devs || {};
    (d.tokens || []).forEach(tok => { const dk = dKey(tok), v = devs[dk] || {}; items.push({ a, col, uid: sn.id, tok, dk, k: a + '_' + dk, n: v.n || 'unbekanntes Gerät', t0: +v.t || 0 }); }); }));
  // war in der Messung, steht aber nicht mehr in der Liste (anderer Push hat die ungültige Kennung schon entfernt)
  Object.keys(dv).forEach(k => { if (!dv[k].lost && !items.some(i => i.k === k)) { up['probe.dev.' + k + '.lost'] = now; up['probe.dev.' + k + '.why'] = 'Kennung wurde vom Server entfernt'; } });
  const lostBy = { sl: [], std: [], ch: [], hub: [] };
  if (items.length) {
    const hh = new Date().toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
    const data = { title: '🔬 Messung', body: 'Push-Messung ' + hh + ' Uhr', go: 'admin', tag: 'probe', rid: 'probe', ts: String(now) };
    const dead = {};
    for (let a = 0; a < items.length; a += 500) {
      const chunk = items.slice(a, a + 500);
      let res = null;
      try { res = await getMessaging().sendEach(chunk.map(x => ({ token: x.tok, data: Object.assign({ a: x.a }, data, x.a === 'ch' || x.a === 'hub' ? { go: TP_GO[x.a] } : {}), webpush: { headers: { Urgency: 'high', TTL: '86400' } } }))); }
      catch (e) { console.warn('probe send', e); continue; }
      res.responses.forEach((r, q) => {
        const it = chunk[q], c = r.error && r.error.code, p = 'probe.dev.' + it.k + '.';
        up[p + 'a'] = it.a; up[p + 'n'] = it.n; up[p + 't0'] = it.t0; if (!dv[it.k]) up[p + 'first'] = now;
        if (!c) { up[p + 'ok'] = now; up[p + 'cnt'] = FieldValue.increment(1); }
        else if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') {
          up[p + 'lost'] = now; up[p + 'why'] = 'von Google als ungültig gemeldet'; lostBy[it.a].push(it.n);
          const dk = it.col + '/' + it.uid; (dead[dk] = dead[dk] || { col: it.col, uid: it.uid, list: [] }).list.push(it);
        } else up[p + 'err'] = String(c).slice(0, 60);
      });
    }
    await Promise.all(Object.keys(dead).map(async x => {
      const d0 = dead[x], r2 = db.collection(d0.col).doc(d0.uid), sn = await r2.get(), toks = d0.list.map(i => i.tok);
      if (sn.exists) { const upd = { tokens: (sn.data().tokens || []).filter(t => !toks.includes(t)) }; d0.list.forEach(i => { upd['devs.' + i.dk] = FieldValue.delete(); }); await r2.update(upd); }
    }));
  }
  if (Object.keys(up).length) await ref.update(up).catch(e => console.warn('probe log', e));
  if (lostBy.sl.length) await lossWarn('Getränke', lostBy.sl);
  if (lostBy.std.length) await lossWarn('Stundentracker', lostBy.std);
  if (lostBy.ch.length) await lossWarn('We(x) Chat', lostBy.ch);
  if (lostBy.hub.length) await lossWarn('WexApps', lostBy.hub);
});
// Simulierte Mitglieder-Nachricht (Knopf in WexSuperAdmin): geht denselben Weg wie eine echte Nachricht aus der Strichliste (pushSuper)
// bzw. aus WexStunden, ohne einen Eintrag im Posteingang anzulegen. Ergebnis in config/pushtest.simres, Empfang unter rc.<rid>.
exports.pushSimMitglied = onDocumentWritten({ region: REGION, document: 'config/pushtest' }, async event => {
  const b = (event.data.before && event.data.before.data()) || {}, a = (event.data.after && event.data.after.data()) || {}, sm = a.sim;
  if (!sm || !sm.t || sm.t === (b.sim || {}).t || Date.now() - sm.t > 5 * 60000) return;
  const rid = newRid(), ts = Date.now(), name = cut(sm.name || 'Test-Mitglied', 40);
  const kenn = rid.slice(-4).toUpperCase() + ' · ' + new Date(ts).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin' });   // eindeutige Kennung, damit mehrere Test-Nachrichten unterscheidbar sind
  const org = SIM_ORG(sm.origin), src = { ch: ' (We(x) Chat)', um: ' (WexUmzug)', ap: ' (WexApps)' }[org] || '';   // Kontakt & Feedback aus diesen Apps geht denselben Weg wie aus der Strichliste, nur mit App-Name
  const p = { title: 'Neue Nachricht von ' + name + src, body: 'Simulierte Mitglieder-Nachricht (Test) · Kennung ' + kenn, go: 'admin:inbox', tag: 'msg-sim:' + rid, rid, ts, kind: 'sim', noDnd: true };
  let sl = null, sd = null;
  const kSl = devSel(a, 'sl'), kStd = devSel(a, 'std'), kOwn = devSel(a, 'std', true);   // Geräte-Auswahl aus der Verwaltung
  try {
    if (sm.origin === 'std') sd = await hooks.stdPushTo(SUPER_UIDS, Object.assign({}, p, { go: 'adm:msg', tag: 'std-msg-sim:' + rid, onlyKeys: kStd }));
    else if (sm.origin === 'both') { sl = await pushTo(SUPER_UIDS, Object.assign({}, p, { onlyKeys: kSl })); sd = await hooks.stdPushTo(SUPER_UIDS, Object.assign({}, p, { go: 'adm:msg', tag: 'std-msg-sim:' + rid, onlyKeys: kStd })); }   // beide Apps, jedes Gerät in jeder App (ohne Zusammenfassen gleicher Handys)
    else { sl = await pushSuper(SUPER_UIDS, Object.assign({}, p, { onlyKeys: kSl, onlyKeysStd: kOwn })); sd = sl && sl.std || null; }
  } catch (e) { console.warn('sim', e); }
  await event.data.after.ref.update({ simres: { t: ts, rid, origin: org, sl: sl ? pst(sl) : null, std: sd ? pst(sd) : null } }).catch(e => console.warn('simres', e));
});
exports.pushTestJetzt = onDocumentWritten({ region: REGION, document: 'config/pushtest' }, async event => {
  const b = (event.data.before && event.data.before.data()) || {}, a = (event.data.after && event.data.after.data()) || {};
  if (!a.now || a.now === b.now || Date.now() - a.now > 5 * 60000) return;
  await sendTestPush(a, 'manuell');
});
