/* Zurücksetzen je App (nur Super-Admin, aus WexSuperAdmin → Mehr → Backups → Zurücksetzen).
   Läuft über wexServerBackup: { op: 'resetInfo', app } liefert die Teile mit Anzahl, { op: 'reset', app, parts, confirm } löscht
   (beide mit before: 'JJJJ-MM-TT' nur für Einträge vor diesem Tag),
   { op: 'resetState' } meldet den Fortschritt (srv/reset). Vor dem Löschen wird die App immer gesichert ({präfix}-vorher-…),
   schlägt das fehl, wird nichts gelöscht. Die Anmeldung darf höchstens FRESH Sekunden alt sein (die App fragt das Passwort neu ab).
   Neue App: hier in RESET eintragen, die Admin-App zeigt die Teile von selbst an.
     k, t, d   Kürzel, Name, Erklärung        cols  ganze Sammlungen     cfg  Einstellungen in config/
     empty     Dokumente, die leer bleiben müssen (Regeln lesen sie)     del  einzelne Dokumente
     needs     gehört immer mit dazu          chat  [Art, 'clear'|'delete'] (chat.js wipe)   fn  Sonderfall
     old       { Sammlung: Feld } für „nur Einträge vor einem Datum“ (before): 't' = Zeitpunkt in ms, 'd:Feld' = Datum JJJJ-MM-TT, 'y:Feld' = Jahr
               (nur ganz vergangene), 'in:Sammlung:Feld' = gehört zu einem dort gelöschten Eintrag, mehrere Sammlungen mit + (Feld 'id' = gleiche Kennung).
               Fehlt old, geht der Teil nur komplett (all = Begründung dafür). Chats leeren kann es immer.
     warn      { k, t } Hinweis t, solange der Teil k nicht mit angehakt ist
   sets: fertige Vorschläge { t, d, parts, before? } mit before 'year' (1. Januar), 'today' oder 'y1' (vor einem Jahr)
     nobk      steht nicht im Backup, lässt sich also nicht zurückholen
   Nie dabei: Personen und Konten, Freigaben, Datenschutz-Bestätigungen, Gruppen, Kontakt, App-Links, Push-Geräte, Blockierungen im Chat. */
const { FieldValue } = require('firebase-admin/firestore');
const FRESH = 600, WORD = 'LÖSCHEN';

const RESET = {
  // Posteingang und Profilbilder gelten für alle Apps → apps
  sl: { n: 'Getränke', parts: [
    { k: 'stats', t: 'Statistiken & Bestenlisten', d: 'Zähler und Bestenlisten. Buchungen bis jetzt zählen danach nicht mehr mit. Setzt auch die Easter Eggs zurück.', cols: ['gstats', 'ustats', 'gboard', 'dsum'], needs: ['eggrun'] },
    { k: 'eggrun', t: 'Easter Eggs (Verläufe und Sammelalben)', d: 'Danach können alle Easter Eggs neu ausgelöst werden. Bestenlisten und Zähler bleiben.', cols: ['live', 'ueggs', 'album'] },
    { k: 'data', t: 'Buchungen und Tage', d: 'Tage, Buchungen, Buskosten, Fahrer-Markierungen, Rückgängig-Protokoll und Rückfragen', cols: ['scans', 'days', 'dused', 'drv', 'undos', 'asks', 'dsum', 'buscosts'], needs: ['bus'],
      all: 'sonst stimmen die offenen Beträge nicht mehr', warn: { k: 'kasse', t: 'Ohne „Kasse“ bleiben die Zahlungen stehen und zählen als Guthaben.' } },
    { k: 'bus', t: 'Bus-Check-ins', d: 'Check-ins mit Standorten und Codes', cols: ['checkins', 'busgeo', 'busloc', 'buscode'] },
    { k: 'kasse', t: 'Kasse', d: 'Zahlungen mit Kommentaren, Anträge, Aufforderungen, Rechnungen und Belege. Danach ist wieder alles offen, die Rechnungsangaben bleiben.', cols: ['pays', 'paynotes', 'payreq', 'payask', 'zahlnr', 'rechnungen', 'belege'], all: 'sonst stimmen die offenen Beträge nicht mehr' },
    { k: 'bon', t: 'Kassenzettel', d: 'Hochgeladene Kassenzettel mit Fotos, auch überwiesene. Die hinterlegten Bezahldaten bleiben.', cols: ['kzettel', 'kzettelImg'], old: { kzettel: 't', kzettelImg: 't' } },
    { k: 'fam', t: 'Familien', d: 'Wer für wen mitbezahlt, auch offene Einladungen, Limits und Kinder ohne Handy. Danach hat wieder jede Person ihren eigenen offenen Betrag.', cols: ['fam', 'famkids'] },
    { k: 'prod', t: 'Getränke', d: 'Getränke mit Preisen, Barcodes und Bestand, Packliste', cols: ['products'], cfg: ['packlist'], needs: ['stock'] },
    { k: 'stock', t: 'Lagerbestand', d: 'Bestand aller Getränke auf 0. Getränke, Preise und Mindestbestand bleiben.', fn: 'stock' },
    { k: 'stockmv', t: 'Lagerverlauf', d: 'Eingang, Entnahme, Inventur und Buchungen je Tag', cols: ['stockmv'], old: { stockmv: 't' } },
    { k: 'msgs', t: 'Korrekturanträge und Nachrichten an Mitglieder', d: 'mit Lesebestätigungen', cols: ['reqs', 'bcmsg', 'bcread'], cfg: ['broadcast'], old: { reqs: 't', bcread: 'in:bcmsg:bc', bcmsg: 't' } },
    { k: 'eggs', t: 'Eigene Easter Eggs und Fasnets-Titel', d: 'Easter Eggs, Kategorien, Titel und Bestenlisten-Einstellungen zurück auf Standard', cfg: ['eggs', 'eggcats', 'titles', 'best'] },
    { k: 'cfg', t: 'Einstellungen auf Standard', d: 'Texte, Abschnitte, Farben, Rückgängig, Funktionen, Partymodus und Spielinhalte', cfg: ['texts', 'sections', 'theme', 'undo', 'features', 'party', 'gametexts'] },
    { k: 'log', t: 'Historie', d: 'Das Protokoll der Getränke-App, auch die Einträge der Verwaltung. Danach steht dort nur noch, dass zurückgesetzt wurde.', cols: ['log'], old: { log: 't' } }
  ], sets: [
    { t: 'Neue Saison', d: 'Buchungen, Kasse, Bestenlisten, Lagerverlauf und Nachrichten weg. Getränke, Bestand und Einstellungen bleiben.', parts: ['stats', 'data', 'kasse', 'stockmv', 'msgs'] },
    { t: 'Nur Bestenlisten', d: 'Zähler, Bestenlisten und Easter Eggs beginnen von vorn. Alle Buchungen bleiben.', parts: ['stats'] },
    { t: 'Altes aufräumen', d: 'Lagerverlauf, Nachrichten und Historie, die älter als ein Jahr sind.', parts: ['stockmv', 'msgs', 'log'], before: 'y1' }
  ] },
  std: { n: 'Stundentracker', parts: [
    { k: 'std', t: 'Stunden-Einträge', d: 'alle eingetragenen Stunden, auch bestätigte und offene', cols: ['stunden'], old: { stunden: 'd:datum' } },
    { k: 'eins', t: 'Einsätze', d: 'mit Anmeldungen, Einteilung und Nachmeldungen. Schon gutgeschriebene Stunden bleiben.', cols: ['einsaetze', 'einsatzBoard', 'einsatzMeld'], old: { einsatzBoard: 'in:einsaetze:id', einsatzMeld: 'in:einsaetze:eid', einsaetze: 'd:date' } },
    { k: 'inv', t: 'Rechnungen und Erinnerungen', d: 'zu fehlenden Pflichtstunden', cols: ['stdinv', 'stdrem'], old: { stdinv: 'y:year', stdrem: 'y:year' } },
    { k: 'soll', t: 'Persönliche Pflichtstunden', d: 'Danach gilt für alle wieder der allgemeine Wert.', cols: ['stdsoll'], old: { stdsoll: 'y:year' } },
    { k: 'msgs', t: 'Nachrichten', d: 'Nachrichten an die Stunden-Admins und an Mitglieder mit Lesebestätigungen', cols: ['stdmsgs', 'stdbc', 'stdbcu', 'stdbcread'], old: { stdmsgs: 't', stdbcread: 'in:stdbc+stdbcu:bc', stdbc: 't', stdbcu: 't' } },
    { k: 'cfg', t: 'Einstellungen auf Standard', d: 'Pflichtstunden, Betrag je Stunde, Absender und Bankdaten der Rechnungen, Einsatzverwaltung und Wochenübersicht', del: ['stdcfg/main'], cfg: ['stdfeat', 'stdweekly'] },
    { k: 'log', t: 'Protokoll', d: 'alle Änderungen im Stundentracker', cols: ['stdlog'], old: { stdlog: 't' } }
  ], sets: [
    { t: 'Vorjahre aufräumen', d: 'Stunden, Einsätze, Rechnungen, persönliche Pflichtstunden und Nachrichten aus vergangenen Jahren. Das laufende Jahr bleibt.', parts: ['std', 'eins', 'inv', 'soll', 'msgs'], before: 'year' },
    { t: 'Neu anfangen', d: 'Alle Stunden, Einsätze, Rechnungen und Nachrichten weg. Pflichtstunden, Einstellungen und Protokoll bleiben.', parts: ['std', 'eins', 'inv', 'msgs'] }
  ] },
  umzug: { n: 'WexUmzug', parts: [
    { k: 'umz', t: 'Umzüge', d: 'alle Termine mit Buskosten und Anmeldungen', cols: ['umzuege'], needs: ['anm'], old: { umzuege: 'd:date' } },
    { k: 'anm', t: 'Anmeldungen', d: 'Busplätze, Warteliste, Selbstfahrer und Absagen. Die Umzüge bleiben.', cols: ['umzWait', 'umzSeat', 'umzBus', 'umzSelf', 'umzNo', 'umzUndo'], old: { umzUndo: 't', umzWait: 'in:umzuege:eid', umzSeat: 'in:umzuege:eid', umzBus: 'in:umzuege:eid', umzSelf: 'in:umzuege:eid', umzNo: 'in:umzuege:eid' } },
    { k: 'cfg', t: 'Umzug-Admins', d: 'Danach pflegst nur noch du die Termine.', empty: ['umzcfg/main'] }
  ], sets: [
    { t: 'Vergangene Umzüge', d: 'Alle Umzüge vor heute samt Anmeldungen. Kommende bleiben.', parts: ['umz'], before: 'today' },
    { t: 'Neue Saison', d: 'Alle Umzüge und Anmeldungen weg, die Umzug-Admins bleiben.', parts: ['umz'] }
  ] },
  shop: { n: 'WexShop', parts: [
    { k: 'best', t: 'Bestellungen und Shop-Kasse', d: 'Bestellungen, Zahlungen, Rechnungen und interne Kommentare. Die Nummern laufen danach weiter, Artikel und Bestand bleiben.', cols: ['shopNotes', 'shopPays', 'shopInv', 'shopOrders'], old: { shopNotes: 'in:shopOrders:id', shopPays: 'in:shopOrders:nr', shopInv: 'in:shopOrders:ord', shopOrders: 'y:year' } },
    { k: 'items', t: 'Artikel', d: 'alle Artikel mit Bildern, Bestand und Vormerkungen. Bestellungen bleiben.', cols: ['shopWant', 'shopItems', 'shopImg', 'shopStock'] },
    { k: 'cfg', t: 'Einstellungen', d: 'Abholorte, Bankverbindung, Rechnungsangaben und Texte', del: ['shopcfg/shop'] },
    { k: 'adm', t: 'Shop-Admins', d: 'Danach verwaltest nur noch du den Shop.', empty: ['shopcfg/main'] }
  ], sets: [
    { t: 'Vorjahre aufräumen', d: 'Bestellungen, Zahlungen und Rechnungen aus vergangenen Jahren. Prüfe vorher, ob noch etwas offen ist und wie lange ihr Rechnungen aufbewahren müsst.', parts: ['best'], before: 'year' }
  ] },
  chat: { n: 'We(x) Chat', note: 'Private Nachrichten, Fotos und Sprachnachrichten stehen in keinem Backup und sind danach endgültig weg.', parts: [
    { k: 'dmc', t: 'Einzelchats leeren', d: 'Alle Nachrichten weg, die Chats bleiben.', chat: ['dm', 'clear'], nobk: 1 },
    { k: 'dm', t: 'Einzelchats ganz löschen', d: 'Die Chats verschwinden auch aus der Liste.', chat: ['dm', 'delete'], needs: ['dmc'], nobk: 1 },
    { k: 'grpc', t: 'Gruppen leeren', d: 'Alle Nachrichten weg, Gruppen und Mitglieder bleiben.', chat: ['group', 'clear'], nobk: 1 },
    { k: 'grp', t: 'Gruppen ganz löschen', d: 'Auch die Gruppen zu Terminen.', chat: ['group', 'delete'], needs: ['grpc'], nobk: 1 },
    { k: 'chan', t: 'Kanäle leeren', d: 'Vereinskanäle und Ankündigungen. Die Kanäle selbst bleiben.', chat: ['chan', 'clear'] },
    { k: 'sched', t: 'Geplante Nachrichten', d: 'Noch nicht gesendete Nachrichten aller Mitglieder.', cols: ['chatSched'], nobk: 1 },
    { k: 'story', t: 'Storys', d: 'Alle laufenden Storys samt Fotos und Ansichten.', cols: ['chatStory', 'chatStoryMedia', 'chatStoryViews'], nobk: 1 },
    { k: 'rep', t: 'Meldungen an die Moderatoren', d: 'offene und erledigte', cols: ['chatReports'], nobk: 1, old: { chatReports: 't' } },
    { k: 'cfg', t: 'Moderatoren und Schutz', d: 'Moderatoren, Speicherzeit für private Chats, Speichersperre, Wasserzeichen und Zusatzfunktionen (Snaps, Storys, Fotos bearbeiten, Flammen)', empty: ['chatcfg/main'] }
  ], sets: [
    { t: 'Älter als ein Jahr', d: 'Nachrichten samt Fotos und Sprachnachrichten in allen Chats und alte Meldungen.', parts: ['dmc', 'grpc', 'chan', 'rep'], before: 'y1' },
    { t: 'Alle Nachrichten', d: 'Alle Chats leer, auch geplante Nachrichten. Chats, Gruppen und Moderatoren bleiben.', parts: ['dmc', 'grpc', 'chan', 'sched'] }
  ] },
  apps: { n: 'WexApps & Gemeinsames', note: 'Das hier gilt für alle Apps gleichzeitig.', parts: [
    { k: 'inbox', t: 'Posteingang (Kontakt & Feedback)', d: 'Nachrichten, Ideen und Fehlermeldungen aus allen Apps samt Antworten. Screenshots stehen nicht im Backup.', cols: ['msgs', 'msgShots'], extra: ['msgs'], old: { msgShots: 'in:msgs:id', msgs: 't' } },
    { k: 'mus', t: 'Musikwünsche', d: 'Alle Wünsche und Stimmen. Die Einstellungen zur Musik bleiben.', cols: ['musicWish'], old: { musicWish: 't' } },
    { k: 'av', t: 'Profilbilder', d: 'Alle Profilbilder in allen Apps.', cols: ['avatars'], extra: ['avatars'] },
    { k: 'push', t: 'Push-Verlauf', d: 'Liste der verschickten Benachrichtigungen. Die Geräte bleiben angemeldet.', cols: ['pushLog'], nobk: 1 },
    { k: 'seen', t: 'Zuletzt online und Versionen', d: 'Füllt sich von selbst wieder, sobald jemand eine App öffnet.', cols: ['appsseen', 'slseen', 'stdseen', 'umzseen', 'chatseen', 'shopseen'], nobk: 1 }
  ], sets: [
    { t: 'Altes aufräumen', d: 'Posteingang, soweit älter als ein Jahr.', parts: ['inbox'], before: 'y1' }
  ] }
};
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k), uErr = t => Object.assign(new Error(t), { user: 1 });

module.exports = ({ db, REGION, SUPER_UIDS, bkLog, save, saveOld, still, stamp }) => {
  // Chats leert und löscht nur chat.js; hier wird nur die Logik gebraucht, die Funktionen selbst meldet index.js an
  let CH = null; const chat = () => CH || (CH = require('./chat')({ db, REGION, SUPER_UIDS, hub: {}, hooks: {} })._test);
  const st = db.collection('srv').doc('reset');
  const App = app => { if (!has(RESET, app)) throw uErr('Für diese App gibt es kein Zurücksetzen'); return RESET[app]; };
  // gewählte Teile samt allem, was dazugehört
  function pick(app, keys) {
    const A = App(app), K = new Set(A.parts.filter(p => (Array.isArray(keys) ? keys : []).includes(p.k)).map(p => p.k));
    for (let n = -1; n !== K.size;) { n = K.size; A.parts.forEach(p => { if (K.has(p.k)) (p.needs || []).forEach(x => K.add(x)); }); }
    return A.parts.filter(p => K.has(p.k));
  }
  const cnt = async c => (await db.collection(c).count().get()).data().count;
  const stockDocs = async () => (await db.collection('products').get()).docs.filter(d => typeof d.data().stock === 'number' && d.data().stock !== 0);
  // Datum prüfen; ms = Mitternacht in Deutschland
  function cutoff(v) {
    if (v == null || v === '') return null; const d = String(v), z = Date.parse(d + 'T00:00:00Z');
    if (!/^20\d\d-\d\d-\d\d$/.test(d) || !z || new Date(z).toISOString().slice(0, 10) !== d) throw uErr('Ungültiges Datum');
    const h = +new Intl.DateTimeFormat('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(z)).find(x => x.type === 'hour').value;
    return { d, y: +d.slice(0, 4), ms: z - h * 3600000 };
  }
  const canOld = p => !!p.old || !!(p.chat && p.chat[1] === 'clear');
  // Alle Verweise der Sammlung c, die vor dem Datum liegen. memo: jede Sammlung nur einmal lesen
  const DATED = {}; Object.values(RESET).forEach(A => A.parts.forEach(p => Object.assign(DATED, p.old || {})));
  function olds(c, B, memo) {
    return memo[c] = memo[c] || (async () => {
      const [k, a, f] = DATED[c].split(':'), col = db.collection(c), q = async (x, v) => (await col.where(x, '<', v).select().get()).docs.map(d => d.ref);
      if (k === 't') return q('t', B.ms);
      if (k === 'd') return (await q(a, B.d));
      if (k === 'y') return (await Promise.all([q(a, B.y), q(a, String(B.y))])).flat();   // Jahr steht als Zahl oder Text
      const ids = new Set((await Promise.all(a.split('+').map(x => olds(x, B, memo)))).flat().map(r => r.id)); if (!ids.size) return [];
      return (await (f === 'id' ? col.select() : col.select(f)).get()).docs.filter(d => ids.has(f === 'id' ? d.id : d.get(f))).map(d => d.ref);
    })();
  }
  async function info(app, before) {
    const A = App(app), chats = {}, B = cutoff(before), memo = {};
    if (A.parts.some(p => p.chat)) (await chat().wipeList(['dm', 'group', 'chan'])).forEach(x => { if (x.ex) chats[x.k] = (chats[x.k] || 0) + 1; });
    const parts = await Promise.all(A.parts.map(async p => {
      let n = null;
      if (B) n = p.old ? (await Promise.all(Object.keys(p.old).map(c => olds(c, B, memo)))).reduce((a, x) => a + x.length, 0) : null;
      else if (p.chat) n = chats[p.chat[0]] || 0;
      else if (p.fn === 'stock') n = (await stockDocs()).length;
      else if (p.cols) n = (await Promise.all(p.cols.map(cnt))).reduce((a, x) => a + x, 0);
      return { k: p.k, t: p.t, d: p.d, n, needs: p.needs || [], nobk: !!p.nobk, old: canOld(p), all: p.all || '', warn: p.warn || null, unit: p.chat ? 'Chats' : p.fn === 'stock' ? 'Getränke' : 'Einträge' };
    }));
    return { n: A.n, note: A.note || '', parts, sets: A.sets || [] };
  }
  const state = async () => { const s = await st.get(), x = s.exists ? s.data() : null; return x ? { app: x.app, s: x.s, n: x.n || 0, total: x.total || 0, t: x.t, err: x.err || '' } : null; };
  async function reset(app, keys, uid, before) {
    const A = App(app), P = pick(app, keys), B = cutoff(before); if (!P.length) throw uErr('Nichts ausgewählt');
    const no = B && P.find(p => !canOld(p)); if (no) throw uErr('„' + no.t + '“ geht nur komplett');
    await db.runTransaction(async t => {   // nie zwei gleichzeitig
      const s = await t.get(st), x = s.exists ? s.data() : null;
      if (x && ['bk', 'del'].includes(x.s) && Date.now() - x.t < 10 * 60000) throw uErr('Es läuft schon ein Zurücksetzen');
      t.set(st, { app, s: 'bk', n: 0, total: 0, t: Date.now() });
    });
    const names = P.map(p => p.t), K = new Set(P.map(p => p.k)), all = P.length === A.parts.length; let n = 0;
    try {
      const by = 'vor dem Zurücksetzen (Server)';
      if (saveOld[app]) await saveOld[app](stamp(), by, 30, uid); else await save(app, 'vorher', stamp(), by, uid, P.flatMap(p => p.extra || []));
      const u = f => [...new Set(P.flatMap(p => p[f] || []))], cols = u('cols'), cfg = B ? [] : u('cfg'), del = u('del'), empty = u('empty');
      const memo = {}, refs = B ? await Promise.all(cols.map(c => olds(c, B, memo))) : [];
      const counts = B ? refs.map(x => x.length) : await Promise.all(cols.map(cnt)), stock = K.has('stock') && !K.has('prod') ? await stockDocs() : [];
      // je Art nur einmal: „ganz löschen“ schließt „leeren“ ein
      const kinds = {}; P.forEach(p => { if (p.chat && kinds[p.chat[0]] !== 'delete') kinds[p.chat[0]] = p.chat[1]; });
      const total = counts.reduce((a, x) => a + x, 0) + stock.length + cfg.length + del.length + empty.length;
      const tick = () => st.set({ app, s: 'del', n, total, t: Date.now() });
      await tick();
      // Nur Strichliste und WexStunden haben Auslöser, die auch beim Löschen laufen (payask, einsatzMeld, config)
      const quiet = app === 'sl' || app === 'std' ? f => still([...cols, ...(cfg.length ? ['config'] : [])], f) : f => f();
      await quiet(async () => {
        // abhängige Einträge stehen in refs schon fest, die Reihenfolge ist also egal
        for (const L of refs) for (let i = 0; i < L.length; i += 400) { const b = db.batch(), x = L.slice(i, i + 400); x.forEach(d => b.delete(d)); await b.commit(); n += x.length; await tick(); }
        if (!B) for (const c of cols) for (;;) {
          const q = await db.collection(c).select().limit(400).get(); if (q.empty) break;
          const b = db.batch(); q.docs.forEach(d => b.delete(d.ref)); await b.commit(); n += q.size; await tick();
        }
        for (let i = 0; i < stock.length; i += 400) { const b = db.batch(); stock.slice(i, i + 400).forEach(d => b.update(d.ref, { stock: 0 })); await b.commit(); n += stock.slice(i, i + 400).length; }
        const b = db.batch(); cfg.forEach(id => b.delete(db.collection('config').doc(id))); del.forEach(p => b.delete(db.doc(p))); empty.forEach(p => b.set(db.doc(p), { admins: [] }));
        if (cfg.length + del.length + empty.length) { await b.commit(); n += cfg.length + del.length + empty.length; }
        for (const mode of ['clear', 'delete']) {
          const k = Object.keys(kinds).filter(x => kinds[x] === mode); if (!k.length) continue;
          const r = await chat().wipe(k, mode, { by: uid, name: String(((await db.collection('users').doc(uid).get()).data() || {}).name || 'Super-Admin').slice(0, 40) }, B ? B.ms : 0); n += r.msgs + (mode === 'delete' ? r.chats : 0);
          if (r.bad) throw uErr(r.bad + ' Chats konnten nicht verarbeitet werden, bitte noch einmal starten');
        }
        if (app === 'sl') {   // Zählbeginn und aktiver Tag
          const m = { dirty: FieldValue.delete(), recountFull: FieldValue.delete() };
          if (K.has('stats')) m.epoch = Date.now(); if (K.has('eggrun')) m.eggEpoch = Date.now(); if (K.has('data')) m.active = null;
          await db.collection('meta').doc('state').set(m, { merge: true });
        }
      });
      await st.set({ app, s: 'ok', n, total, t: Date.now() });
      await bkLog('🗑️ ' + A.n + (B ? ': Einträge vor dem ' + B.d.split('-').reverse().join('.') + ' gelöscht' : all ? ' komplett zurückgesetzt' : ' zurückgesetzt') + ' (Super-Admin): ' + n + ' Einträge · ' + names.join(', '), uid);
      return { n, names };
    } catch (e) {
      await st.set({ app, s: 'err', n, total: 0, t: Date.now(), err: e && e.user ? e.message : '' }).catch(() => {});
      await bkLog('⚠️ Zurücksetzen ' + A.n + ' abgebrochen nach ' + n + ' Einträgen · ' + String(e && e.message || e).slice(0, 120), uid);
      throw e;
    }
  }
  async function handle(b, tok) {
    if (b.op === 'resetInfo') return info(String(b.app || ''), b.before);
    if (b.op === 'resetState') return { st: await state() };
    if (b.confirm !== WORD) throw uErr('Nicht bestätigt');
    if (!(Date.now() / 1000 - tok.auth_time < FRESH)) throw uErr('Bitte das Passwort noch einmal eingeben');
    return reset(String(b.app || ''), b.parts, tok.uid, b.before);
  }
  return { RESET, info, state, reset, handle, pick };
};
