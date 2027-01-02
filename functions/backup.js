/* Backups der Wex-Apps ohne eigenen Backup-Code (WexUmzug, We(x) Chat, WexApps und künftige Apps).
   Dateien im Firebase Storage unter backups/{präfix}-…json, lesen/löschen darf sie nur der Super-Admin (storage.rules).
     1. wexAutoBackup: jede Nacht um 3:45 Uhr alle Apps ({präfix}-backup-DATUM.json, je App die letzten 30), danach eine Push
     2. wexServerBackup (nur Super-Admin, aus WexSuperAdmin): { op: 'save', app } sofort sichern ({präfix}-manuell-…),
        { op: 'look', file } zeigt, was in der Datei steht (Bereiche mit Anzahl, PARTS),
        { op: 'restore', file, mode, parts } Datei einspielen: parts = gewählte Bereiche (fehlt parts: alle außer Personen),
        mode 'missing' = nur Fehlendes ergänzen, 'all' = Gesichertes auf den alten Stand setzen. Neueres wird nie gelöscht. Vorher wird der jetzige Stand gesichert ({präfix}-vorher-…).
        { op: 'resetInfo' | 'reset' | 'resetState' } je App zurücksetzen (reset.js).
   Getränke und WexStunden sichern sich selbst (index.js, stundentracker.js), ihre Dateien lassen sich hier aber auch einspielen (OLD).
   Personen nur, wenn ausdrücklich gewählt: Sie gelten für alle Apps.
   Während des Einspielens sind die Auslöser der betroffenen Sammlungen still (still.js), sonst gingen alte Meldungen als Push raus.
   Neue App: in APPS und PARTS eintragen (Sammlungen ohne Eintrag in PARTS erscheinen mit ihrem technischen Namen). Vergisst man das, landen ihre Sammlungen automatisch in „Weitere“ (rest): Alles, was hier
   nirgends bekannt ist (KNOWN), wird dort mitgesichert.
   We(x) Chat: Einzel- und Gruppenchats darf niemand außer den Mitgliedern lesen, auch der Super-Admin nicht. Backups sind für
   ihn lesbar, deshalb stehen private Nachrichten NICHT darin – nur Kanäle/Ankündigungen (Text), Gruppen (Name, Mitglieder)
   und Einstellungen. Kanäle mit Speicherzeit: ohne Nachrichten, sonst lebten abgelaufene Nachrichten im Backup weiter. */
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
const { getStorage } = require('firebase-admin/storage');
const { Timestamp, FieldValue } = require('firebase-admin/firestore');

const APPS = {
  umzug: { n: 'WexUmzug', pre: 'wexumzug', unit: 'Einträge', cols: ['umzuege', 'umzBus', 'umzSeat', 'umzSelf', 'umzNo', 'umzWait', 'umzcfg'], cfg: /^umz/ },
  shop: { n: 'WexShop', pre: 'wexshop', unit: 'Einträge', cols: ['shopItems', 'shopImg', 'shopStock', 'shopWant', 'shopOrders', 'shopPays', 'shopInv', 'shopNotes', 'shopNr', 'shopcfg'], cfg: /^shop/ },
  chat: { n: 'We(x) Chat', pre: 'wexchat', unit: 'Einträge', cols: ['chatcfg'], cfg: /^chat/, chats: true },
  apps: { n: 'WexApps', pre: 'wexapps', unit: 'Einträge', cols: ['appsseen', 'musicWish', 'musPriv'], extra: ['avatars', 'msgs'], cfg: /^(apps|applinks|intro)/ },
  rest: { n: 'Weitere', pre: 'wexweitere', unit: 'Einträge', cols: null }
};
// Dateien von Strichliste und WexStunden: Sammlungen, nur ergänzte Sammlungen (add), Einstellungen (cfg)
const OLD = {
  sl: { n: 'Getränke', re: /^backups\/(strichliste-backup|backup|tag|manuell|vorher)-[\w-]+\.json$/, ok: o => o.v === 4 && !o.kind, add: ['log'],
    cols: ['products', 'days', 'scans', 'buscosts', 'pays', 'paynotes', 'payreq', 'payask', 'zahlnr', 'rechnungen', 'belege', 'kzettel', 'paydata', 'fam', 'famkids', 'reqs', 'msgs', 'log', 'album', 'ueggs', 'drv', 'undos', 'asks', 'checkins', 'stockmv', 'bcmsg', 'config'],
    cfg: id => !/^(std|umz|shop|chat|apps|applinks$|intro$|privacy$|usage$|push|backup$|wexbackup$|app$)/.test(id) },
  std: { n: 'Stundentracker', re: /^backups\/wexstunden-(backup|einsatz|manuell|vorher)-[\w-]+\.json$/, ok: o => o.kind === 'wexstunden', add: ['stdlog'],
    cols: ['stunden', 'stdcfg', 'stdsoll', 'stdrem', 'stdinv', 'einsaetze', 'einsatzBoard', 'einsatzMeld', 'stdmsgs', 'stdbc', 'stdbcu', 'stdbcread', 'stdlog', 'config'], cfg: id => /^std/.test(id) && id !== 'stdbackup' && id !== 'stdapp' }
};
// Alle bekannten Sammlungen: in einem anderen Backup enthalten oder bewusst nicht gesichert (Kennungen, Schlüssel, Zwischenstände, Spiele).
// tfShare: geteilte Soundboards der eigenen App Tonfang (verschlüsselt, laufen nach 30 Tagen ab)
const KNOWN = new Set(('products days meta admincheck supercheck boardcheck cashcheck users gstats ustats live ueggs avatars gboard album drv config dused undos asks stockmv prefs ' +
  'buscode busloc busgeo checkins dsum bcmsg bcread slseen log msgs srv reqs stunden stdcfg stdseen stdmsgs stdsoll stdrem stdinv einsaetze einsatzBoard einsatzMeld stdPushTokens ' +
  'stdPushHeld pushLog pushResend stdbc stdbcu stdbcread stdlog pays paynotes payreq payask zahlnr rechnungen belege kzettel kzettelImg paydata fam famkids buscosts pushTokens shiplobby shipgames racescores gamescores mpgames scans umzcfg umzCal ' +
  'slWidget umzuege umzSeat umzBus appsseen umzseen chats chatMedia chatState chatBlocks chatInv chatDir chatcfg chatseen chatSched chatPres chatReports chatStory chatStoryMedia chatStoryViews chatPushTokens appsPushTokens umzSelf umzNo umzWait umzUndo msgShots pubnames ' +
  'shopItems shopImg shopStock shopWant shopOrders shopPays shopInv shopNotes shopNr shopcfg shopseen musicWish musPriv tfShare').split(' '));
// Auswahl beim Einspielen: k Kürzel, t Name, d Hinweis, c Sammlungen ('msgs*' = Nachrichten in Kanälen), off = nicht vorausgewählt
const one = L => L.map(([c, t, d, off]) => ({ k: c, t, d: d || '', c: [c], off: !!off }));
const PEOPLE = ['users', 'Personen', 'Gilt für alle Apps: Rollen, Freigaben und Sperren kommen aus dem Backup', true];
const PARTS = {
  sl: one([['products', 'Getränke', 'mit Preisen und Bestand'], ['days', 'Tage', 'mit Einladen, Zählen und Bus-Einstellungen'], ['scans', 'Buchungen', 'passt nur zusammen mit Tagen und Getränken'], ['buscosts', 'Buskosten'],
    ['pays', 'Zahlungen (Kasse)', 'Offene Beträge ergeben sich aus Buchungen und Zahlungen'], ['paynotes', 'Interne Kommentare (Kasse)', 'nur für Kasse, Vorstand und Super-Admin sichtbar'], ['payreq', 'Begleichungsanträge'], ['payask', 'Zahlungsaufforderungen'],
    ['zahlnr', 'Nummern der Aufforderungen', 'für den Verwendungszweck'], ['rechnungen', 'Rechnungen', 'mit laufender Nummer'], ['belege', 'Zahlungsbelege', 'mit laufender Nummer'], ['kzettel', 'Kassenzettel', 'mit Fotos, soweit gesichert'],
    ['paydata', 'Bezahldaten für Kassenzettel', 'Kontakt- und Bankdaten'], ['fam', 'Familien'], ['famkids', 'Kinder ohne Handy'], ['config', 'Einstellungen', 'Texte, Abschnitte, Gruppen, Easter Eggs, Titel, Kontakt'], ['reqs', 'Korrekturanträge'],
    ['msgs', 'Posteingang'], ['bcmsg', 'Nachrichten an Mitglieder'], ['album', 'Sammelalben'], ['ueggs', 'Easter-Egg-Verläufe'], ['drv', 'Fahrer-Markierungen'], ['undos', 'Rückgängig-Protokoll'], ['asks', 'Rückfragen'], ['checkins', 'Bus-Check-ins'],
    ['stockmv', 'Lagerbewegungen'], ['log', 'Historie', 'wird nur ergänzt, nie überschrieben', true], PEOPLE]),
  std: one([['stunden', 'Arbeitsstunden'], ['stdsoll', 'Persönliche Pflichtstunden'], ['stdinv', 'Rechnungen (Pflichtstunden)'], ['stdrem', 'Erinnerungen'], ['einsaetze', 'Einsätze'], ['einsatzBoard', 'Einsatz-Übersichten', 'gehören zu den Einsätzen'],
    ['einsatzMeld', 'Einsatz-Meldungen', 'gehören zu den Einsätzen'], ['stdmsgs', 'Nachrichten an Stunden-Admins'], ['stdbc', 'Nachrichten an alle'], ['stdbcu', 'Nachrichten an ausgewählte Mitglieder'], ['stdbcread', 'Lesebestätigungen'], ['stdcfg', 'Einstellungen und Kontakte'],
    ['config', 'App-Schalter', 'Einsätze und Wochenübersicht'], ['stdlog', 'Protokoll', 'wird nur ergänzt, nie überschrieben', true], PEOPLE]),
  umzug: [{ k: 'umz', t: 'Umzüge', d: 'Termine mit Bussen und Buskosten', c: ['umzuege'] }, { k: 'seat', t: 'Busplätze und Warteliste', d: 'passt nur zusammen mit den Umzügen', c: ['umzSeat', 'umzBus', 'umzWait'] },
    { k: 'self', t: 'Selbstfahrer', d: 'passt nur zusammen mit den Umzügen', c: ['umzSelf'] }, { k: 'no', t: 'Absagen', d: 'passt nur zusammen mit den Umzügen', c: ['umzNo'] }, { k: 'cfg', t: 'Einstellungen', d: 'auch wer Umzug-Admin ist', c: ['umzcfg', 'config'] }],
  shop: [{ k: 'items', t: 'Artikel', d: 'mit Bildern', c: ['shopItems', 'shopImg'] }, { k: 'stock', t: 'Bestand', d: 'passt nur zusammen mit Artikeln und Bestellungen', c: ['shopStock'] }, { k: 'want', t: 'Vormerkungen', d: '', c: ['shopWant'] },
    { k: 'orders', t: 'Bestellungen', d: 'mit internen Kommentaren', c: ['shopOrders', 'shopNotes', 'shopNr'] }, { k: 'pays', t: 'Zahlungen und Rechnungen', d: 'passt nur zusammen mit den Bestellungen', c: ['shopPays', 'shopInv'] },
    { k: 'cfg', t: 'Einstellungen', d: 'Abholorte, Bankverbindung und Shop-Admins', c: ['shopcfg', 'config'] }],
  chat: [{ k: 'chats', t: 'Gruppen und Kanäle', d: 'Name, Bild und Mitglieder', c: ['chats'] }, { k: 'msgs', t: 'Nachrichten in Kanälen', d: 'passt nur zusammen mit den Kanälen. Private Nachrichten stehen in keinem Backup.', c: ['msgs*'] },
    { k: 'cfg', t: 'Einstellungen', d: 'auch wer Moderator ist', c: ['chatcfg', 'config'] }],
  apps: [{ k: 'music', t: 'Musikwünsche', d: '', c: ['musicWish', 'musPriv'] }, { k: 'cfg', t: 'Einstellungen', d: 'App-Links, Intro und Freigabe-Schalter', c: ['config'] }, { k: 'seen', t: 'Zuletzt online', d: '', c: ['appsseen'] },
    { k: 'avatars', t: 'Profilbilder', d: 'gelten für alle Apps', c: ['avatars'] }, { k: 'msgs', t: 'Posteingang', d: 'Nachrichten aus allen Apps', c: ['msgs'] }],
  rest: []
};
const SECRET = /token|secret|srv|held|receipt|rcpt|pushst|^push|^wid/i;   // nie in ein Backup

const out = v => v && typeof v === 'object' ? (typeof v.toMillis === 'function' ? { __ts: v.toMillis() } : Array.isArray(v) ? v.map(out) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, out(x)]))) : v;
const inn = v => v && typeof v === 'object' ? (Array.isArray(v) ? v.map(inn) : typeof v.__ts === 'number' && Object.keys(v).length === 1 ? Timestamp.fromMillis(v.__ts) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inn(x)]))) : v;
const kbTxt = n => n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

module.exports = ({ db, REGION, SUPER_UIDS, bkLog, push, saveOld = {}, bonImg = null, names = null, wait = require('./still').CACHE + 1500, bucket = () => getStorage().bucket() }) => {
  async function build(app, by, extra = []) {   // extra: nur beim Zurücksetzen (reset.js), z. B. Profilbilder
    const A = APPS[app], o = { v: 1, kind: 'wex-' + app, app: 'server', exported: new Date().toISOString(), by, data: {}, skipped: [] };
    const put = (p, docs, f) => { o.data[p] = {}; docs.forEach(d => { const x = f ? f(d.data()) : d.data(); if (x) o.data[p][d.id] = out(x); }); };
    let cols = A.cols;
    if (!cols) cols = (await db.listCollections()).map(c => c.id).filter(c => !KNOWN.has(c) && !SECRET.test(c));
    for (const c of cols.concat(extra)) put(c, (await db.collection(c).get()).docs);
    if (A.cfg) { const s = await db.collection('config').get(); put('config', s.docs.filter(d => A.cfg.test(d.id))); }
    if (A.chats) {
      const s = await db.collection('chats').where('type', 'in', ['chan', 'ann', 'group']).get();
      put('chats', s.docs, x => { const y = Object.assign({}, x); ['last', 'pin', 'rd', 'dl', 'ty'].forEach(k => delete y[k]); return y; });
      for (const d of s.docs.filter(d => d.data().type !== 'group' && !d.data().keep)) {
        put('chats/' + d.id + '/msgs', (await d.ref.collection('msgs').get()).docs, m => m.del || m.media || !m.text ? null : m);
      }
      o.skipped.push('Einzelchats und Nachrichten aus Gruppen (privat)', 'Fotos und Sprachnachrichten', 'Snaps und Storys', 'Nachrichten aus Kanälen mit Speicherzeit');
    }
    const n = Object.entries(o.data).reduce((a, [k, x]) => a + (k === 'config' ? 0 : Object.keys(x).length), 0);
    return { json: JSON.stringify(o), n };
  }
  async function save(app, art, name, by, uid, extra) {
    const A = APPS[app], pre = A.pre + '-' + art + '-';
    try {
      const { json, n } = await build(app, by, extra);
      if (app === 'rest' && !n) return null;   // keine unbekannten Sammlungen: keine leere Datei
      const b = bucket(), file = 'backups/' + pre + name + '.json';
      await b.file(file).save(json, { contentType: 'application/json' });
      const [files] = await b.getFiles({ prefix: 'backups/' + pre });
      const old = files.map(f => f.name).sort().slice(0, -30);
      await Promise.all(old.map(x => b.file(x).delete().catch(e => console.warn('wex backup delete', x, e))));
      await db.collection('config').doc('wexbackup').set({ [app]: { t: Date.now(), byName: by, n } }, { merge: true });
      console.log('Backup ok', file, n);
      await bkLog('💾 Backup ' + A.n + ' erstellt – ' + by + ': ' + pre + name + '.json · ' + n + ' ' + A.unit + ' · ' + kbTxt(Buffer.byteLength(json)) + (old.length ? ' · ' + old.length + ' ältere gelöscht' : ''), uid);
      return { file, n };
    } catch (e) {
      console.error('Backup fehlgeschlagen', app, e);
      await bkLog('⚠️ Backup ' + A.n + ' fehlgeschlagen – ' + by + ' · ' + String(e && e.message || e).slice(0, 120), uid);
      throw e;
    }
  }
  async function saveAll(name) {
    const ok = [], bad = [];
    for (const a of Object.keys(APPS)) { try { const r = await save(a, 'backup', name, 'automatisch (Server)'); if (r) ok.push(APPS[a].n + ' ' + r.n); } catch (e) { bad.push(APPS[a].n); } }
    await push(SUPER_UIDS, bad.length
      ? { title: '⚠️ Backup fehlgeschlagen: ' + bad.join(', '), body: 'Bitte in WexSuperAdmin unter Mehr → Protokoll prüfen.' + (ok.length ? ' Gesichert: ' + ok.join(' · ') : ''), go: 'admin:log', tag: 'wexbackup-fail' }
      : { title: '✅ Wex-Apps-Backup gesichert', body: ok.join(' · ') + ' Einträge', go: 'admin:backup', tag: 'wexbackup-ok' }).catch(e => console.warn('backup push', e));
    return { ok, bad };
  }
  // Auslöser stillhalten, solange fn schreibt
  async function still(cols, fn) {
    const ref = db.collection('srv').doc('restore'); await ref.set({ until: Date.now() + 10 * 60000, cols });
    await new Promise(r => setTimeout(r, wait));
    try { return await fn(); } finally { await ref.set({ until: Date.now() + 60000, cols }).catch(e => console.warn('Ruhe', e)); }
  }
  async function write(p, docs, mode) {   // docs: { id: Daten }; liefert [ergänzt, zurückgesetzt]
    const ids = Object.keys(docs); let neu = 0, upd = 0;
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200), refs = part.map(id => db.collection(p).doc(id)), have = await db.getAll(...refs), b = db.batch(); let w = 0;
      have.forEach((s, k) => {
        if (s.exists && mode !== 'all') return;
        b.set(refs[k], inn(docs[part[k]]), p === 'chats' ? { merge: true } : {}); w++; if (s.exists) upd++; else neu++;
      });
      if (w) await b.commit();
    }
    return [neu, upd];
  }
  const uErr = t => Object.assign(new Error(t), { user: 1 });
  // Datei lesen und prüfen; cols = was davon eingespielt werden darf
  async function load(file) {
    const k = Object.keys(OLD).find(x => OLD[x].re.test(file)), m = !k && /^backups\/(wex[a-z]+)-(backup|manuell|vorher)-[0-9-]+\.json$/.exec(file), app = k || (m && Object.keys(APPS).find(x => APPS[x].pre === m[1]));
    if (!app) throw uErr('Diese Datei lässt sich hier nicht einspielen');
    const A = k ? OLD[k] : APPS[app]; let o = null;
    const [buf] = await bucket().file(file).download(); try { o = JSON.parse(buf.toString('utf8')); } catch (e) { o = null; }
    if (!o || !o.data || (k ? !A.ok(o) : o.kind !== 'wex-' + app)) throw uErr(k ? 'Keine gültige Backup-Datei (sehr alte Dateien bitte in der App einspielen)' : 'Keine gültige Backup-Datei');
    const okCol = k ? p => p === 'users' || A.cols.includes(p) : p => p === 'config' ? !!A.cfg : A.cols ? A.cols.includes(p) || (A.extra || []).includes(p) || (A.chats && (p === 'chats' || /^chats\/[A-Za-z0-9_-]+\/msgs$/.test(p))) : !p.includes('/') && !KNOWN.has(p) && !SECRET.test(p);
    const cfgOk = id => typeof A.cfg === 'function' ? A.cfg(id) : A.cfg.test(id);
    const docs = {};
    Object.keys(o.data).filter(okCol).forEach(p => { const x = p === 'config' ? Object.fromEntries(Object.entries(o.data[p]).filter(([id]) => cfgOk(id))) : o.data[p]; if (x && Object.keys(x).length) docs[p] = x; });
    return { old: !!k, app, A, o, docs };
  }
  // Bereiche der Datei mit Anzahl; Sammlungen ohne Eintrag in PARTS einzeln, damit nichts unter den Tisch fällt
  function partsOf(app, docs) {
    const left = new Set(Object.keys(docs)), hit = c => c === 'msgs*' ? [...left].filter(p => p.includes('/')) : left.has(c) ? [c] : [];
    const L = PARTS[app].map(p => { const cols = p.c.flatMap(hit); cols.forEach(c => left.delete(c)); return Object.assign({}, p, { cols }); });
    [...left].forEach(c => L.push({ k: c, t: c, d: '', cols: [c] }));
    return L.filter(p => p.cols.length).map(p => ({ k: p.k, t: p.t, d: p.d, off: !!p.off, cols: p.cols, n: p.cols.filter(c => c !== 'shopNr').reduce((a, c) => a + Object.keys(docs[c]).length, 0) }));
  }
  async function look(file) {
    const { app, o, docs } = await load(file);
    return { app, exported: String(o.exported || ''), by: String(o.by || ''), parts: partsOf(app, docs).map(({ cols, ...p }) => p) };
  }
  async function restoreOld(D, file, mode, uid, W) {
    const { app: k, A, o, docs: DD } = D, has = c => cols.includes(c);
    await saveOld[k](new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-'), 'vor dem Einspielen (Server)', 30, uid);
    const cols = A.cols.concat('users').filter(c => DD[c] && W.cols.has(c)); let neu = 0, upd = 0;
    await still(cols, async () => {
      for (const c of cols) {
        const [n, u] = await write(c, DD[c], A.add.includes(c) ? 'missing' : mode); neu += n; upd += u;
      }
      if (k === 'sl' && neu + upd) {   // Zähler und Bestenliste rechnet die Strichliste beim nächsten Öffnen neu
        const ref = db.collection('meta').doc('state'), m = (await ref.get()).data() || {}, st = {};
        if (['scans', 'days', 'products', 'users'].some(has)) st.recountFull = true;
        if (has('days') && o.active && !m.active) st.active = String(o.active);
        if (mode === 'all' && o.meta && has('scans')) st.epoch = o.meta.epoch ? inn(o.meta.epoch) : FieldValue.delete();   // Bestenliste zählt wieder ab damals
        if (mode === 'all' && has('config') && o.meta && o.meta.eggs != null) st.eggs = inn(o.meta.eggs);
        if (Object.keys(st).length) await ref.set(st, { merge: true });
      }
      if (k === 'sl' && bonImg && has('kzettel')) neu += await bonImg();   // Fotos zu den Kassenzetteln (backups/kassenzettel)
    });
    if (names && has('users')) await names().catch(e => console.warn('pubnames', e));   // Namensliste: Auslöser waren still
    await bkLog('♻️ Backup ' + A.n + ' eingespielt: ' + file.slice(8) + W.txt + ' · ' + neu + ' ergänzt' + (mode === 'all' ? ' · ' + upd + ' zurückgesetzt' : ''), uid);
    return { neu, upd };
  }
  async function restore(file, mode, uid, keys) {   // keys: gewählte Bereiche; ohne (ältere WexSuperAdmin) alles außer Personen
    const D = await load(file), { app, A, docs } = D, all = partsOf(app, docs), P = Array.isArray(keys) ? all.filter(p => keys.includes(p.k)) : all.filter(p => p.k !== 'users');
    if (!P.length) throw uErr('Nichts ausgewählt');
    const W = { cols: new Set(P.flatMap(p => p.cols)), txt: P.length < all.length && Array.isArray(keys) ? ' (' + P.map(p => p.t).join(', ') + ')' : '' };
    if (D.old) return restoreOld(D, file, mode, uid, W);
    await save(app, 'vorher', stamp(), 'vor dem Einspielen (Server)', uid);
    let neu = 0, upd = 0; const paths = Object.keys(docs).filter(p => W.cols.has(p)).sort((a, b) => a.split('/').length - b.split('/').length);
    // Kanäle/Gruppen vor ihren Nachrichten (kürzerer Pfad zuerst)
    const go = async () => { for (const p of paths) {
      const [n, u] = await write(p, docs[p], p === 'shopNr' ? 'missing' : mode);   // Nummern laufen nie zurück, sonst gäbe es sie doppelt
      neu += n; upd += u;
    } };
    // Posteingang (nur nach einem Zurücksetzen in der Datei) hat Auslöser: solange still
    if (paths.includes('msgs')) await still(['msgs'], go); else await go();
    await bkLog('♻️ Backup ' + A.n + ' eingespielt: ' + file.slice(8) + W.txt + ' · ' + neu + ' ergänzt' + (mode === 'all' ? ' · ' + upd + ' zurückgesetzt' : ''), uid);
    return { neu, upd };
  }
  const rs = require('./reset')({ db, REGION, SUPER_UIDS, bkLog, save, saveOld, still, stamp });
  const opt = { region: REGION, memory: '512MiB', timeoutSeconds: 540 };
  return {
    wexAutoBackup: onSchedule({ ...opt, schedule: 'every day 03:45', timeZone: 'Europe/Berlin' }, async () => { await saveAll(new Date().toISOString().slice(0, 10));
      const alt = await db.collection('umzUndo').where('t', '<', Date.now() - 30 * 864e5).limit(200).get(); await Promise.all(alt.docs.map(d => d.ref.delete()));   // „Rückgängig“ gilt 30 Tage (umzliste.js)
    }),
    wexServerBackup: onRequest({ ...opt, cors: true, invoker: 'public', maxInstances: 2 }, async (req, res) => {
      try {
        if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
        const m = /^Bearer (.+)$/.exec(req.get('Authorization') || ''); if (!m) return res.status(401).json({ error: 'Nicht angemeldet' });
        const tok = await require('firebase-admin/auth').getAuth().verifyIdToken(m[1]).catch(() => null);
        if (!tok || !SUPER_UIDS.includes(tok.uid)) return res.status(403).json({ error: 'Nur für den Super-Admin' });
        const b = req.body && typeof req.body === 'object' ? req.body : {};
        if (b.op === 'save' && Object.prototype.hasOwnProperty.call(APPS, b.app)) { const r = await save(b.app, 'manuell', stamp(), 'manuell (Server)', tok.uid); return res.json({ ok: true, file: r ? r.file : '', n: r ? r.n : 0 }); }
        if (b.op === 'look') return res.json(Object.assign({ ok: true }, await look(String(b.file || ''))));
        if (b.op === 'restore') return res.json(Object.assign({ ok: true }, await restore(String(b.file || ''), b.mode === 'all' ? 'all' : 'missing', tok.uid, Array.isArray(b.parts) ? b.parts.map(String).slice(0, 100) : null)));
        if (['resetInfo', 'resetState', 'reset'].includes(b.op)) return res.json(Object.assign({ ok: true }, await rs.handle(b, tok)));
        res.status(400).json({ error: 'Unbekannt' });
      } catch (e) { console.error('wexServerBackup', e); res.status(e && e.user ? 400 : 500).json({ error: e && e.user ? e.message : /^reset/.test((req.body || {}).op) ? 'Zurücksetzen fehlgeschlagen' : 'Backup fehlgeschlagen' }); }
    }),
    _test: { build, save, saveAll, restore, look, PARTS, APPS, OLD, KNOWN, reset: rs }
  };
};
