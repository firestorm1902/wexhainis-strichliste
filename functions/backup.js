/* Backups der Wex-Apps ohne eigenen Backup-Code (WexUmzug, We(x) Chat, WexApps und künftige Apps).
   Dateien im Firebase Storage unter backups/{präfix}-…json, lesen/löschen darf sie nur der Super-Admin (storage.rules).
     1. wexAutoBackup: jede Nacht um 3:45 Uhr alle Apps ({präfix}-backup-DATUM.json, je App die letzten 30), danach eine Push
     2. wexServerBackup (nur Super-Admin, aus WexSuperAdmin): { op: 'save', app } sofort sichern ({präfix}-manuell-…),
        { op: 'restore', file, mode } Datei einspielen: 'missing' = nur Fehlendes ergänzen, 'all' = Gesichertes auf den alten Stand
        setzen. Neueres wird nie gelöscht. Vorher wird der jetzige Stand gesichert ({präfix}-vorher-…).
        { op: 'resetInfo' | 'reset' | 'resetState' } je App zurücksetzen (reset.js).
   Getränke und WexStunden sichern sich selbst (index.js, stundentracker.js), ihre Dateien lassen sich hier aber auch einspielen (OLD).
   Personen bleiben dabei immer, wie sie sind: Sie gelten für alle Apps (geht nur einzeln in der App selbst).
   Während des Einspielens sind die Auslöser der betroffenen Sammlungen still (still.js), sonst gingen alte Meldungen als Push raus.
   Neue App: in APPS eintragen. Vergisst man das, landen ihre Sammlungen automatisch in „Weitere“ (rest): Alles, was hier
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
    cols: ['stunden', 'stdcfg', 'stdsoll', 'stdrem', 'stdinv', 'einsaetze', 'einsatzBoard', 'einsatzMeld', 'stdmsgs', 'stdbc', 'stdbcread', 'stdlog', 'config'], cfg: id => /^std/.test(id) && id !== 'stdbackup' && id !== 'stdapp' }
};
// Alle bekannten Sammlungen: in einem anderen Backup enthalten oder bewusst nicht gesichert (Kennungen, Schlüssel, Zwischenstände, Spiele).
// tfShare: geteilte Soundboards der eigenen App Tonfang (verschlüsselt, laufen nach 30 Tagen ab)
const KNOWN = new Set(('products days meta admincheck supercheck boardcheck cashcheck users gstats ustats live ueggs avatars gboard album drv config dused undos asks stockmv prefs ' +
  'buscode busloc busgeo checkins dsum bcmsg bcread slseen log msgs srv reqs stunden stdcfg stdseen stdmsgs stdsoll stdrem stdinv einsaetze einsatzBoard einsatzMeld stdPushTokens ' +
  'stdPushHeld pushLog pushResend stdbc stdbcread stdlog pays paynotes payreq payask zahlnr rechnungen belege kzettel kzettelImg paydata fam famkids buscosts pushTokens shiplobby shipgames racescores gamescores mpgames scans umzcfg umzCal ' +
  'slWidget umzuege umzSeat umzBus appsseen umzseen chats chatMedia chatState chatBlocks chatInv chatDir chatcfg chatseen chatSched chatPres chatReports chatStory chatStoryMedia chatStoryViews chatPushTokens appsPushTokens umzSelf umzNo umzWait umzUndo msgShots pubnames ' +
  'shopItems shopImg shopStock shopWant shopOrders shopPays shopInv shopNotes shopNr shopcfg shopseen musicWish musPriv tfShare').split(' '));
const SECRET = /token|secret|srv|held|receipt|rcpt|pushst|^push|^wid/i;   // nie in ein Backup

const out = v => v && typeof v === 'object' ? (typeof v.toMillis === 'function' ? { __ts: v.toMillis() } : Array.isArray(v) ? v.map(out) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, out(x)]))) : v;
const inn = v => v && typeof v === 'object' ? (Array.isArray(v) ? v.map(inn) : typeof v.__ts === 'number' && Object.keys(v).length === 1 ? Timestamp.fromMillis(v.__ts) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, inn(x)]))) : v;
const kbTxt = n => n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

module.exports = ({ db, REGION, SUPER_UIDS, bkLog, push, saveOld = {}, bonImg = null, wait = require('./still').CACHE + 1500, bucket = () => getStorage().bucket() }) => {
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
  async function restoreOld(k, file, mode, uid) {
    const A = OLD[k], [buf] = await bucket().file(file).download(), o = JSON.parse(buf.toString('utf8'));
    if (!A.ok(o) || !o.data) throw Object.assign(new Error('Keine gültige Backup-Datei (sehr alte Dateien bitte in der App einspielen)'), { user: 1 });
    await saveOld[k](new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-'), 'vor dem Einspielen (Server)', 30, uid);
    const cols = A.cols.filter(c => o.data[c] && Object.keys(o.data[c]).length); let neu = 0, upd = 0;
    await still(cols, async () => {
      for (const c of cols) {
        const docs = c === 'config' ? Object.fromEntries(Object.entries(o.data[c]).filter(([id]) => A.cfg(id))) : o.data[c];
        const [n, u] = await write(c, docs, A.add.includes(c) ? 'missing' : mode); neu += n; upd += u;
      }
      if (k === 'sl' && neu + upd) {   // Zähler und Bestenliste rechnet die Strichliste beim nächsten Öffnen neu
        const ref = db.collection('meta').doc('state'), m = (await ref.get()).data() || {}, st = { recountFull: true };
        if (o.active && !m.active) st.active = String(o.active);
        if (mode === 'all' && o.meta) st.epoch = o.meta.epoch ? inn(o.meta.epoch) : FieldValue.delete();   // Bestenliste zählt wieder ab damals
        if (mode === 'all' && o.meta && o.meta.eggs != null) st.eggs = inn(o.meta.eggs);
        await ref.set(st, { merge: true });
      }
      if (k === 'sl' && bonImg) neu += await bonImg();   // Fotos zu den Kassenzetteln (backups/kassenzettel)
    });
    await bkLog('♻️ Backup ' + A.n + ' eingespielt: ' + file.slice(8) + ' · ' + neu + ' ergänzt' + (mode === 'all' ? ' · ' + upd + ' zurückgesetzt' : ''), uid);
    return { neu, upd };
  }
  async function restore(file, mode, uid) {
    const k = Object.keys(OLD).find(x => OLD[x].re.test(file)); if (k) return restoreOld(k, file, mode, uid);
    const m = /^backups\/(wex[a-z]+)-(backup|manuell|vorher)-[0-9-]+\.json$/.exec(file), app = m && Object.keys(APPS).find(k => APPS[k].pre === m[1]);
    if (!app) throw Object.assign(new Error('Diese Datei lässt sich hier nicht einspielen'), { user: 1 });
    const A = APPS[app], [buf] = await bucket().file(file).download(), o = JSON.parse(buf.toString('utf8'));
    if (o.kind !== 'wex-' + app || !o.data) throw Object.assign(new Error('Keine gültige Backup-Datei'), { user: 1 });
    const okCol = p => p === 'config' ? !!A.cfg : A.cols ? A.cols.includes(p) || (A.extra || []).includes(p) || (A.chats && (p === 'chats' || /^chats\/[A-Za-z0-9_-]+\/msgs$/.test(p))) : !p.includes('/') && !KNOWN.has(p) && !SECRET.test(p);
    await save(app, 'vorher', stamp(), 'vor dem Einspielen (Server)', uid);
    let neu = 0, upd = 0; const paths = Object.keys(o.data).filter(okCol).sort((a, b) => a.split('/').length - b.split('/').length);
    // Kanäle/Gruppen vor ihren Nachrichten (kürzerer Pfad zuerst)
    const go = async () => { for (const p of paths) {
      const [n, u] = await write(p, Object.fromEntries(Object.entries(o.data[p]).filter(([id]) => p !== 'config' || A.cfg.test(id))), mode); neu += n; upd += u;
    } };
    // Posteingang (nur nach einem Zurücksetzen in der Datei) hat Auslöser: solange still
    if (paths.includes('msgs')) await still(['msgs'], go); else await go();
    await bkLog('♻️ Backup ' + A.n + ' eingespielt: ' + file.slice(8) + ' · ' + neu + ' ergänzt' + (mode === 'all' ? ' · ' + upd + ' zurückgesetzt' : ''), uid);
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
        if (b.op === 'restore') return res.json(Object.assign({ ok: true }, await restore(String(b.file || ''), b.mode === 'all' ? 'all' : 'missing', tok.uid)));
        if (['resetInfo', 'resetState', 'reset'].includes(b.op)) return res.json(Object.assign({ ok: true }, await rs.handle(b, tok)));
        res.status(400).json({ error: 'Unbekannt' });
      } catch (e) { console.error('wexServerBackup', e); res.status(e && e.user ? 400 : 500).json({ error: e && e.user ? e.message : /^reset/.test((req.body || {}).op) ? 'Zurücksetzen fehlgeschlagen' : 'Backup fehlgeschlagen' }); }
    }),
    _test: { build, save, saveAll, restore, KNOWN, reset: rs }
  };
};
