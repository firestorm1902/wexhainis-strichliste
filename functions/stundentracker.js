/* Push-Nachrichten für WexStunden (Wexhainer Stundentracker, ab App-Version 1.21.0).
   Eingebunden in index.js mit: Object.assign(exports, require('./stundentracker')({ db, REGION, SUPER_UIDS }));
   Die Handys tragen ihre Kennung in stdPushTokens/{Nutzer-ID} ein (getrennt von pushTokens der Strichliste,
   weil WexStunden einen eigenen Service Worker und damit eigene Kennungen hat).
   „Nicht stören“ pro Handy: prefs/{Nutzer-ID}.stdPushDnd[Kürzel] = Ende der Pause in ms. Was in der Pause nicht
   zugestellt wurde, merkt sich der Server in stdPushHeld/{Nutzer-ID}_{Kürzel} und schickt danach eine Sammel-Push.
   Auslöser:
    1. Neuer Stunden-Eintrag (wartet)          → Stunden-Admins und Super-Admin
    2. Eintrag genehmigt / abgelehnt           → das Mitglied
    3. Nachricht an Stunden-Admin (stdmsgs)    → der Admin; Antwort → das Mitglied
    4. Nachricht an den Super-Admin aus dem Stundentracker (msgs, info „WexStunden …“) → Super-Admin; Antwort → das Mitglied
    5. Erinnerung / Einteilung (stdrem)        → das Mitglied
    6. Rechnung Pflichtstunden (stdinv)        → das Mitglied
    7. Neuer Einsatz mit offener Anmeldung     → alle freigegebenen Mitglieder
    8. Nachmeldung / abgegebene Schicht       → Planer (Super-Admin, Stunden-Admins, Vorstand)
    9. Nachricht an alle (stdbc)               → alle freigegebenen Mitglieder; an Ausgewählte (stdbcu, uids) → nur diese
   10. Wochenübersicht (config/stdweekly { on, day }) → Super-Admin, um 18 Uhr am gewählten Wochentag
   Backup (ab App 1.23.0, wie in der Strichliste) – Dateien im Firebase Storage unter backups/wexstunden-…:
   11. Automatisch jede Nacht um 3:30 Uhr (wexstunden-backup-DATUM.json, die letzten 30 bleiben)
   12. Einsatz abgerechnet (done) → sofort ein Backup (wexstunden-einsatz-…, die letzten 30 bleiben)
   13. Per Knopf in der App (nur Super-Admin): stdServerBackup (wexstunden-manuell-…, die letzten 30 bleiben)
   14. Backup überfällig (config/stdbackup: every Tage, t = letztes Backup) → Super-Admin, täglich 9:05 Uhr
   Jedes Server-Backup meldet sich per Push beim Super-Admin. Download-Links (Tokens) entfernt die Strichliste (backupToken…). */
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('./still');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getMessaging } = require('firebase-admin/messaging');
const { FieldValue } = require('firebase-admin/firestore');
const { onRequest } = require('firebase-functions/v2/https');
const { getStorage } = require('firebase-admin/storage');
const { getAuth } = require('firebase-admin/auth');

module.exports = ({ db, REGION, SUPER_UIDS, bkLog = async () => {}, hooks = {}, hub, names = { pub: async (u, n) => n } }) => {
  const opt = { region: REGION };
  const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const nf = n => (+n || 0).toLocaleString('de-DE', { maximumFractionDigits: 2 });
  const dfmt = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : String(s || '');
  const pst = st => ({ t: Date.now(), g: st.gesendet || 0, ok: st.ok || 0, bad: (st.fehler || []).length, h: st.zurueck || 0 }); // Ergebnis eines Push für den Posteingang (WexSuperAdmin)
  const dKey = t => t.slice(-16).replace(/[^A-Za-z0-9_-]/g, '_'); // Kürzel der Kennung (wie in der App)
  // Messung für die Verwaltung („Push-Gesundheit“): je Tag und Gerätetyp, wie viele Pushes zugestellt wurden und wie viele Kennungen ungültig waren (config/pushstats)
  async function pushStatWrite(app, agg) {
    const labs = Object.keys(agg); if (!labs.length) return;
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' }), o = {};
    labs.forEach(l => { const c = agg[l], k = l.replace(/[./\[\]*`~]/g, ' ').slice(0, 60); o[k] = {}; if (c.ok) o[k].ok = FieldValue.increment(c.ok); if (c.stale) o[k].stale = FieldValue.increment(c.stale); });
    await db.collection('config').doc('pushstats').set({ days: { [day]: { [app]: o } } }, { merge: true }).catch(e => console.warn('pushstats', e));
  }
  const ok = u => !u.blocked && !u.stdBlock && !u.deleted && !u.pending && u.std === true;
  async function stdUids(filter) {
    const s = await db.collection('users').get();
    return s.docs.filter(d => { const u = d.data(); return ok(u) && (!filter || filter(u)); }).map(d => d.id);
  }
  const adminUids = async () => [...new Set([...(await stdUids(u => u.sr === 'admin')), ...SUPER_UIDS])];
  const plannerUids = async () => [...new Set([...(await stdUids(u => u.sr === 'admin' || u.sr === 'vorstand')), ...SUPER_UIDS])];

  async function pushTo(uids, p) {
    const list = [...new Set(uids)].filter(Boolean);
    if (!list.length) return;
    if (!p.rid && !p.noLog && hooks.newRid) p = Object.assign({}, p, { rid: hooks.newRid(), ts: Date.now(), plog: true });
    const [snaps0, prefs] = await Promise.all([Promise.all(list.map(u => db.collection('stdPushTokens').doc(u).get())), Promise.all(list.map(u => db.collection('prefs').doc(u).get()))]);
    const { snaps, via } = p.noHub ? { snaps: snaps0, via: [] } : await hub.swap(snaps0, 'std', p.onlyKeys); // weitergeleitete Mitglieder: nur WexApps
    const dnd = {}; prefs.forEach(x => { if (x.exists) dnd[x.id] = x.data().stdPushDnd || {}; });
    const now = Date.now(), owner = {}, tokens = [], held = [], skip = {};
    snaps.forEach(s => { if (!s.exists) return; (s.data().tokens || []).forEach(t => {
      if (typeof t !== 'string' || owner[t]) return;
      if (p.onlyKeys && !p.onlyKeys.includes(dKey(t))) return; // nur bestimmte Geräte (Test-Auswahl in der Verwaltung)
      // skipLabels: Geräte, die dieselbe Meldung schon über die Strichliste bekommen (Doppelte vermeiden, siehe pushSuper in index.js)
      if (p.skipLabels && p.skipLabels.length) { const dv = (s.data().devs || {})[dKey(t)]; if (dv && p.skipLabels.includes(dv.n)) { skip[s.id] = (skip[s.id] || 0) + 1; return; } }
      const end = p.noDnd ? 0 : (dnd[s.id] || {})[dKey(t)]; // noDnd: Test-Push ignoriert „Nicht stören“
      if (end > now) { held.push({ uid: s.id, key: dKey(t), until: end }); return; }
      owner[t] = s.id; tokens.push(t);
    }); });
    const item = { title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), t: now };
    await Promise.all(held.map(h => db.collection('stdPushHeld').doc(h.uid + '_' + h.key)
      .set({ uid: h.uid, key: h.key, until: h.until, items: FieldValue.arrayUnion(item) }, { merge: true }).catch(e => console.warn('stdPushHeld', e))));
    // Statistik für die Server-Protokolle (von saveBackup als „std backup push …“ ausgegeben, sonst ignoriert)
    const st = { an: list.length, ohneKennung: list.filter((u, i) => !snaps[i].exists || !(snaps[i].data().tokens || []).length).length, gesendet: tokens.length, zurueck: held.length, ok: 0, fehler: [] };
    // Empfänger (nur bei wenigen, z. B. Backup an den Super-Admin) mit Namen und Zahl der Geräte ins Protokoll
    if (list.length <= 5) { const nm = await Promise.all(list.map(async u => { try { const d = await db.collection('users').doc(u).get(); return (d.exists && d.data().name) || u.slice(0, 6); } catch (e) { return u.slice(0, 6); } }));
      st.empf = list.map((u, i) => nm[i] + ': ' + tokens.filter(t => owner[t] === u).length + ' Gerät(e)' + (held.filter(h => h.uid === u).length ? ', ' + held.filter(h => h.uid === u).length + ' zurückgehalten' : '')); }
    if (!tokens.length) { if (hooks.plogWrite) await hooks.plogWrite('std', p, list, snaps, owner, tokens, held, [], skip); return st; }
    const data = Object.assign({ a: 'std', title: item.title, body: item.body, go: item.go, tag: String(p.tag || 'std') }, p.rid ? { rid: String(p.rid), ts: String(p.ts || Date.now()) } : {});
    const exp = [], lostSuper = [], agg = {}, again = [], labOf = (u, t) => { const sn = snaps.find(x => x.id === u), dv = sn && sn.exists ? (sn.data().devs || {})[dKey(t)] : null; return (dv && dv.n) || 'unbekanntes Gerät'; };
    for (let i = 0; i < tokens.length; i += 500) {
      const chunk = tokens.slice(i, i + 500);
      const res = await getMessaging().sendEachForMulticast({ tokens: chunk, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } });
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
      await Promise.all(Object.keys(dead).map(u => hub.drop('stdPushTokens', u, dead[u])));
      again.push(...hub.lost(via, snaps, dead));
    }
    await pushStatWrite('std', agg);
    if (p.rid && hooks.plogWrite) await hooks.plogWrite('std', p, list, snaps, owner, tokens, held, exp, skip);
    if (p.rid && hooks.rcptExpect) await hooks.rcptExpect('std', p, exp);
    if (lostSuper.length && !p.noLossWarn && hooks.lossWarn) await hooks.lossWarn('Stundentracker', lostSuper);
    if (again.length && !p.onlyKeys) { const r = await pushTo(again, Object.assign({}, p, { noHub: true })); st.gesendet += r.gesendet; st.ok += r.ok; } // WexApps-Kennung ungültig → über WexStunden
    return st;
  }

  const ex = {};
  // Test-Push je Mitglied (siehe pushTestStrichliste in index.js): Ergebnis für WexStunden kommt in res.std zurück
  ex.stdPushTest = onDocumentCreated({ ...opt, document: 'log/{id}' }, async event => {
    const l = event.data && event.data.data(); if (!l || l.type !== 'pushtest' || !l.to || !SUPER_UIDS.includes(l.uid)) return;
    let res;
    try { res = await pushTo([String(l.to)], { title: '🔔 Test-Push (Stundentracker)', body: 'Test vom Super-Admin – dieses Gerät erhält Pushes.', go: '', tag: 'std-test:' + event.params.id }); }
    catch (e) { res = { fehler: ['intern: ' + cut(e && e.message, 80)] }; }
    await event.data.ref.set({ res: { std: res || {} } }, { merge: true });
  });
  // 1. Neuer Eintrag wartet auf Genehmigung
  ex.stdPushNeuerEintrag = onDocumentCreated({ ...opt, document: 'stunden/{id}' }, async event => {
    const e = event.data && event.data.data(); if (!e || e.status !== 'offen') return;
    await pushTo((await adminUids()).filter(u => u !== e.uid), { title: '⏳ Neuer Stunden-Eintrag', body: cut(e.name, 40) + ': ' + nf(e.stunden) + ' h am ' + dfmt(e.datum) + (e.taetigkeit ? ' – ' + cut(e.taetigkeit, 60) : ''), go: 'adm:ok', tag: 'std-new:' + event.params.id });
  });
  // 2. Entscheidung → Mitglied
  ex.stdPushEntscheidung = onDocumentUpdated({ ...opt, document: 'stunden/{id}' }, async event => {
    const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || (b.status || 'ok') === (a.status || 'ok')) return;
    if (a.okBy && a.okBy === a.uid) return;
    if (a.status === 'ok') return pushTo([a.uid], { title: '✅ Stunden genehmigt', body: nf(a.stunden) + ' h am ' + dfmt(a.datum) + (a.okByName ? ' – von ' + cut(await names.pub(a.okBy, a.okByName), 40) : ''), go: 'list', tag: 'std-dec:' + event.params.id });
    if (a.status === 'abgelehnt') { const q = { title: '❌ Eintrag abgelehnt', body: nf(a.stunden) + ' h am ' + dfmt(a.datum) + (a.grund ? ' – ' + cut(a.grund, 100) : ''), go: 'list', tag: 'std-dec:' + event.params.id, resendX: { id: event.params.id } }; return hooks.pushRes ? hooks.pushRes('std', [a.uid], q, 'hours') : pushTo([a.uid], q); }
  });
  // 3. Nachrichten an Stunden-Admins
  ex.stdPushNachricht = onDocumentCreated({ ...opt, document: 'stdmsgs/{id}' }, async event => {
    const m = event.data && event.data.data(); if (!m || !m.to) return;
    const t = m.kind === 'bug' ? 'Fehlermeldung' : m.kind === 'idea' ? 'Feedback' : 'Neue Nachricht';
    await pushTo([m.to], { title: t + ' von ' + cut(m.name, 40), body: cut(m.text, 160), go: 'adm:msg', tag: 'std-msg:' + event.params.id });
  });
  ex.stdPushNachrichtAntwort = onDocumentUpdated({ ...opt, document: 'stdmsgs/{id}' }, async event => {
    const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || !a.replyAt || a.replyAt === b.replyAt) return;
    await pushTo([a.uid], { title: 'Antwort von ' + cut(a.replyBy || 'der Verwaltung', 40), body: cut(a.reply, 140), go: 'fb', tag: 'std-reply:' + event.params.id });
  });
  // 4. Nachrichten an den Super-Admin aus WexStunden (gemeinsamer Posteingang msgs) – die Strichliste schickt ihre eigene Push an pushTokens
  const fromStd = m => /^WexStunden/.test(String(m.info || ''));
  ex.stdPushSuperNachricht = onDocumentCreated({ ...opt, document: 'msgs/{id}' }, async event => {
    const m = event.data && event.data.data(); if (!m || !fromStd(m)) return;
    const t = m.kind === 'bug' ? 'Fehlermeldung' : m.kind === 'idea' ? 'Feedback' : 'Neue Nachricht';
    const st = await pushTo(SUPER_UIDS.filter(u => u !== m.uid), { title: t + ' von ' + cut(m.name, 40), body: cut(m.text, 160), go: 'adm:msg:super:' + event.params.id, tag: 'std-msg:' + event.params.id });
    await event.data.ref.update({ 'pushSt.std': pst(st) }).catch(e => console.warn('pushSt', e));
  });
  ex.stdPushSuperAntwort = onDocumentUpdated({ ...opt, document: 'msgs/{id}' }, async event => {
    const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || !fromStd(a) || !a.replyAt || a.replyAt === b.replyAt) return;
    const st = await pushTo([a.uid], { title: 'Antwort von ' + cut(a.replyBy || 'der Verwaltung', 40), body: cut(a.reply, 140), go: 'fb', tag: 'std-reply:' + event.params.id });
    await event.data.after.ref.update({ 'replySt.std': pst(st) }).catch(e => console.warn('replySt', e));
  });
  // 5. Erinnerungen und Einteilungen
  ex.stdPushErinnerung = onDocumentCreated({ ...opt, document: 'stdrem/{id}' }, async event => {
    const r = event.data && event.data.data(); if (!r || !r.uid) return;
    const lines = String(r.text || '').split('\n').map(x => x.trim()).filter(Boolean);
    const q = { title: '🔔 ' + cut(lines[0] || 'Erinnerung', 60), body: cut(lines.slice(1).join(' '), 160), go: r.eid ? 'eins:' + r.eid : 'new', tag: 'std-rem:' + event.params.id };
    if (r.eid && hooks.pushRes) await hooks.pushRes('std', [r.uid], { ...q, resendX: { rem: event.params.id } }, 'plan'); else await pushTo([r.uid], q);
  });
  // 6. Rechnung über fehlende Pflichtstunden
  ex.stdPushRechnung = onDocumentCreated({ ...opt, document: 'stdinv/{id}' }, async event => {
    const r = event.data && event.data.data(); if (!r || !r.uid) return;
    await pushTo([r.uid], { title: '🧾 Rechnung Pflichtstunden ' + (r.year || ''), body: (r.nr ? r.nr + ': ' : '') + (+r.betrag || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }) + (r.due ? ' – fällig ' + dfmt(r.due) : ''), go: 'new', tag: 'std-inv:' + event.params.id });
  });
  // 7. Neuer Einsatz
  ex.stdPushNeuerEinsatz = onDocumentCreated({ ...opt, document: 'einsaetze/{id}' }, async event => {
    const e = event.data && event.data.data(); if (!e || e.closed || e.planPub || !(+e.dl > Date.now())) return;
    const feat = await db.collection('config').doc('stdfeat').get(); if (feat.exists && feat.data().eins === false) return;
    const dl = new Date(+e.dl).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
    { const q = { title: '🙋 Helfer gesucht: ' + cut(e.title, 50), body: dfmt(e.date) + (e.place ? ', ' + cut(e.place, 40) : '') + ' – Anmeldung bis ' + dl + ' Uhr', go: 'eins:' + event.params.id, tag: 'std-eins:' + event.params.id, resendX: { id: event.params.id } }, to = (await stdUids()).filter(u => u !== e.by); await (hooks.pushRes ? hooks.pushRes('std', to, q, 'einsatz') : pushTo(to, q)); }
  });
  // 8. Nachmeldung oder abgegebene Schicht nach Veröffentlichung → Planer
  ex.stdPushNachmeldung = onDocumentWritten({ ...opt, document: 'einsatzMeld/{id}' }, async event => {
    const a = event.data.after && event.data.after.data(); if (!a || !a.eid) return;
    const b = (event.data.before && event.data.before.data()) || {};
    const added = k => Object.keys(a[k] || {}).filter(s => !(b[k] || {})[s]);
    const nach = added('nach'), ab = added('ab'); if (!nach.length && !ab.length) return;
    const e = await db.collection('einsaetze').doc(a.eid).get(); if (!e.exists) return;
    const ed = e.data(), lab = sid => { const s = (ed.shifts || []).find(x => x.id === sid); return s ? (s.title || ((s.from || '') + (s.to ? '–' + s.to : ''))) : sid; };
    const parts = [];
    if (nach.length) parts.push('meldet sich nach für ' + nach.map(lab).join(', '));
    if (ab.length) parts.push('gibt ab: ' + ab.map(lab).join(', '));
    await pushTo((await plannerUids()).filter(u => u !== a.uid), { title: (ab.length ? '🔄 ' : '🙋 ') + cut(ed.title, 50), body: cut(cut(a.name, 40) + ' ' + parts.join('; '), 160), go: 'eins:' + a.eid + ':plan', tag: 'std-late:' + event.params.id });
  });
  // 9. Nachricht an alle
  const bcPush = async event => {
    const b = event.data && event.data.data(); if (!b || !b.text || (b.until && Date.now() > b.until)) return;
    await pushTo((await stdUids()).filter(u => u !== b.by && (!b.uids || b.uids.includes(u))), { title: '📣 ' + (cut(b.title, 60) || 'Nachricht von ' + cut(await names.pub(b.by, b.byName), 40)), body: cut(b.text, 160), go: 'bc', tag: 'std-bc:' + event.params.id });
  };
  ex.stdPushNachrichtAnAlle = onDocumentCreated({ ...opt, document: 'stdbc/{id}' }, bcPush);
  ex.stdPushNachrichtAuswahl = onDocumentCreated({ ...opt, document: 'stdbcu/{id}' }, bcPush);
  // 10. Wochenübersicht → Super-Admin (täglich 18 Uhr prüfen, ob heute der gewählte Wochentag ist)
  const WD = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  ex.stdPushWochenuebersicht = onSchedule({ region: REGION, memory: '512MiB', timeoutSeconds: 300, schedule: 'every day 18:00', timeZone: 'Europe/Berlin' }, async () => {
    const c = await db.collection('config').doc('stdweekly').get(), cfg = c.exists ? c.data() : {};
    if (cfg.on !== true) return;
    if (WD[new Date().toLocaleDateString('en-US', { timeZone: 'Europe/Berlin', weekday: 'short' })] !== +cfg.day) return;
    const since = Date.now() - 7 * 864e5, today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const in14 = new Date(Date.now() + 14 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
    const [neu, wait, msgs, eins] = await Promise.all([
      db.collection('stunden').where('t', '>=', since).get(),
      db.collection('stunden').where('status', '==', 'offen').get(),
      db.collection('stdmsgs').where('status', '==', 'open').get(),
      db.collection('einsaetze').where('date', '>=', today).get()]);
    const h = neu.docs.reduce((s, d) => s + (+d.data().stunden || 0), 0);
    const open = eins.docs.map(d => d.data()).filter(e => e.date <= in14 && !e.done).map(e => {
      const need = (e.shifts || []).reduce((s, x) => s + (+x.need || 0), 0), have = (e.shifts || []).reduce((s, x) => s + ((e.plan || {})[x.id] || []).length, 0);
      return cut(e.title, 30) + ' ' + dfmt(e.date).slice(0, 6) + (e.planPub ? ' (' + have + '/' + need + ')' : ' (Anmeldung läuft)');
    });
    const parts = ['Neu 7 Tage: ' + neu.size + ' Einträge, ' + nf(h) + ' h', 'Wartend: ' + wait.size];
    if (msgs.size) parts.push('Offene Nachrichten: ' + msgs.size);
    if (open.length) parts.push('Einsätze: ' + open.join(', '));
    await pushTo(SUPER_UIDS, { title: '📊 Stundentracker – Wochenübersicht', body: cut(parts.join(' · '), 240), go: 'adm:ok', tag: 'std-weekly' });
  });

  // ---- Backup ----
  const BACKUP_COLS = ['stunden', 'stdcfg', 'stdsoll', 'stdrem', 'stdinv', 'einsaetze', 'einsatzBoard', 'einsatzMeld', 'stdmsgs', 'stdbc', 'stdbcu', 'stdbcread', 'stdlog', 'users'];
  const bkOut = v => v && typeof v === 'object' ? (typeof v.toMillis === 'function' ? { __ts: v.toMillis() } : Array.isArray(v) ? v.map(bkOut) : Object.fromEntries(Object.entries(v).map(([k, x]) => [k, bkOut(x)]))) : v;
  async function buildBackup(by) {
    const out = { v: 4, kind: 'wexstunden', app: 'server', exported: new Date().toISOString(), by, data: {}, skipped: [] };
    for (const c of BACKUP_COLS) {
      const snap = await db.collection(c).get(); out.data[c] = {};
      snap.docs.forEach(d => { out.data[c][d.id] = bkOut(d.data()); });
    }
    // Einstellungen von WexStunden aus config (stdfeat, stdweekly, stdapp, stdbackup)
    const cfg = await db.collection('config').get(); out.data.config = {};
    cfg.docs.filter(d => d.id.startsWith('std')).forEach(d => { out.data.config[d.id] = bkOut(d.data()); });
    return { json: JSON.stringify(out), n: Object.keys(out.data.stunden || {}).length };
  }
  const kbTxt = n => n >= 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  async function saveBackup(prefix, name, by, keep, uid) { // jedes Backup steht auch im Protokoll (log, Typ backup → WexSuperAdmin)
    try {
      const { json, n } = await buildBackup(by), bucket = getStorage().bucket();
      await bucket.file('backups/' + prefix + name + '.json').save(json, { contentType: 'application/json' });
      const [files] = await bucket.getFiles({ prefix: 'backups/' + prefix });
      const old = files.map(f => f.name).sort().slice(0, -keep);
      await Promise.all(old.map(nm => bucket.file(nm).delete().catch(e => console.warn('std backup delete', e))));
      await db.collection('config').doc('stdbackup').set({ t: Date.now(), by: 'server', byName: by, n, full: true }, { merge: true });
      console.log('WexStunden-Backup ok', prefix + name, n, 'Einträge');
      await bkLog('💾 Backup WexStunden erstellt – ' + by + ': ' + prefix + name + '.json · ' + n + ' Stunden-Einträge · ' + kbTxt(Buffer.byteLength(json)) + (old.length ? ' · ' + old.length + ' ältere gelöscht' : ''), uid);
      await pushTo(SUPER_UIDS, { title: '✅ Stundentracker-Backup gesichert', body: by + ' · ' + n + ' Stunden-Einträge', go: 'adm:cfg', tag: 'std-backup-ok' })
        .then(st => console.log('backup push WexStunden', JSON.stringify(st))).catch(e => console.warn('std backup push', e));
      return 'backups/' + prefix + name + '.json';
    } catch (e) {
      console.error('WexStunden-Backup fehlgeschlagen', prefix + name, e);
      await bkLog('⚠️ Backup WexStunden fehlgeschlagen – ' + by + ': ' + prefix + name + ' · ' + String(e && e.message || e).slice(0, 120), uid);
      await pushTo(SUPER_UIDS, { title: '⚠️ Stundentracker-Backup fehlgeschlagen', body: by + ' – bitte in den Server-Protokollen prüfen', go: 'adm:cfg', tag: 'std-backup-fail' })
        .then(st => console.log('backup push WexStunden', JSON.stringify(st))).catch(x => console.warn('std backup push', x));
      throw e;
    }
  }
  hooks.stdSaveBackup = saveBackup;   // Sicherung vor dem Einspielen (backup.js)
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
  const bkOpt = { region: REGION, memory: '512MiB', timeoutSeconds: 300 };
  // 11. jede Nacht (eine halbe Stunde nach dem Backup der Strichliste)
  ex.stdAutoBackup = onSchedule({ ...bkOpt, schedule: 'every day 03:30', timeZone: 'Europe/Berlin' }, async () => {
    await saveBackup('wexstunden-backup-', new Date().toISOString().slice(0, 10), 'automatisch (Server)', 30);
  });
  // 12. Einsatz abgerechnet → sofort sichern
  ex.stdBackupBeiEinsatzEnde = onDocumentUpdated({ ...bkOpt, document: 'einsaetze/{id}' }, async event => {
    const b = event.data.before.data() || {}, a = event.data.after.data() || {};
    if (b.done === true || a.done !== true) return;
    await saveBackup('wexstunden-einsatz-', (a.date || 'einsatz') + '-' + event.params.id.slice(0, 8) + '-' + stamp(), 'automatisch nach Abrechnung „' + cut(a.title, 40) + '“ (Server)', 30);
  });
  // 13. per Knopf (nur Super-Admin): die App schickt ihr Anmelde-Token
  ex.stdServerBackup = onRequest({ ...bkOpt, cors: true, invoker: 'public' }, async (req, res) => {
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const m = /^Bearer (.+)$/.exec(req.get('Authorization') || '');
      if (!m) return res.status(401).json({ error: 'Nicht angemeldet' });
      const tok = await getAuth().verifyIdToken(m[1]).catch(() => null);
      if (!tok || !SUPER_UIDS.includes(tok.uid)) return res.status(403).json({ error: 'Nur für den Super-Admin' });
      const file = await saveBackup('wexstunden-manuell-', stamp(), 'manuell (Server)', 30, tok.uid);
      res.json({ ok: true, file });
    } catch (e) { console.error('stdServerBackup', e); res.status(500).json({ error: 'Backup fehlgeschlagen' }); }
  });
  // 14. Backup überfällig → Super-Admin (Standard 30 Tage, 0 = aus)
  ex.stdPushBackupErinnerung = onSchedule({ region: REGION, schedule: 'every day 09:05', timeZone: 'Europe/Berlin' }, async () => {
    const s = await db.collection('config').doc('stdbackup').get(), c = Object.assign({ every: 30, t: 0 }, s.exists ? s.data() : {});
    const every = +c.every || 0, t = +c.t || 0;
    if (every <= 0 || Date.now() - t <= every * 864e5) return;
    const days = t ? Math.floor((Date.now() - t) / 864e5) : 0;
    await pushTo(SUPER_UIDS, { title: 'Zeit für ein Stundentracker-Backup', body: t ? 'Das letzte Backup ist ' + days + (days === 1 ? ' Tag' : ' Tage') + ' her.' : 'Es gibt noch kein Backup.', go: 'adm:cfg', tag: 'std-backup-due' });
  });

  // „Nicht stören“ vorbei → Sammel-Push (einmal pro Handy, danach gelöscht)
  async function flushHeld(ref, snap) {
    const h = snap.data(), now = Date.now();
    const [pf, tk] = await Promise.all([db.collection('prefs').doc(h.uid).get(), db.collection('stdPushTokens').doc(h.uid).get()]);
    const end = ((pf.exists && pf.data().stdPushDnd) || {})[h.key] || 0;
    if (end > now) { if (end !== h.until) await ref.update({ until: end }); return; }
    const items = (h.items || []).filter(i => i && now - i.t < 25 * 3600000).sort((a, b) => a.t - b.t);
    const token = await hub.token(tk, h.uid, h.key);
    await ref.delete();
    if (!token || !items.length) return;
    const n = items.length, one = items[0];
    const data = n === 1 ? { title: cut(one.title, 60), body: cut(one.body, 160), go: one.go || '', tag: 'std-dnd-end' }
      : { title: '🔔 ' + n + ' Meldungen während „Nicht stören“', body: cut(items.slice(-3).map(i => i.title).join(' · ') + (n > 3 ? ' …' : ''), 160), go: '', tag: 'std-dnd-end' };
    data.a = 'std';
    await getMessaging().send({ token, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } }).catch(e => console.warn('std dnd-end', e && e.code));
  }
  ex.stdPushNachNichtStoeren = onSchedule({ region: REGION, schedule: 'every 5 minutes', timeZone: 'Europe/Berlin' }, async () => {
    const s = await db.collection('stdPushHeld').where('until', '<=', Date.now()).get();
    await Promise.all(s.docs.map(d => flushHeld(d.ref, d).catch(e => console.warn('std flushHeld', e))));
  });
  ex.stdPushNachNichtStoerenEnde = onDocumentWritten({ ...opt, document: 'prefs/{uid}' }, async event => {
    const b = ((event.data.before && event.data.before.data()) || {}).stdPushDnd || {}, a = ((event.data.after && event.data.after.data()) || {}).stdPushDnd || {}, now = Date.now();
    const keys = Object.keys(a).filter(k => (+a[k] || 0) <= now && (+b[k] || 0) > now);
    await Promise.all(keys.map(async k => { const ref = db.collection('stdPushHeld').doc(event.params.uid + '_' + k), s = await ref.get(); if (s.exists) await flushHeld(ref, s); }));
  });
  hooks.stdPushTo = pushTo; // für den Test-Push in index.js
  return ex;
};
