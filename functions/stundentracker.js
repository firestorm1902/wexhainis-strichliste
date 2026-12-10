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
    4. Nachricht an den Super-Admin aus WexStunden (msgs, info „WexStunden …“) → Super-Admin; Antwort → das Mitglied
    5. Erinnerung / Einteilung (stdrem)        → das Mitglied
    6. Rechnung Pflichtstunden (stdinv)        → das Mitglied
    7. Neuer Einsatz mit offener Anmeldung     → alle freigegebenen Mitglieder
    8. Nachmeldung / abgegebene Schicht       → Planer (Super-Admin, Stunden-Admins, Vorstand)
    9. Nachricht an alle (stdbc)               → alle freigegebenen Mitglieder
   10. Wochenübersicht (config/stdweekly { on, day }) → Super-Admin, um 18 Uhr am gewählten Wochentag */
const { onDocumentCreated, onDocumentUpdated, onDocumentWritten } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { getMessaging } = require('firebase-admin/messaging');
const { FieldValue } = require('firebase-admin/firestore');

module.exports = ({ db, REGION, SUPER_UIDS }) => {
  const opt = { region: REGION };
  const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const nf = n => (+n || 0).toLocaleString('de-DE', { maximumFractionDigits: 2 });
  const dfmt = s => /^\d{4}-\d{2}-\d{2}$/.test(s || '') ? s.slice(8, 10) + '.' + s.slice(5, 7) + '.' + s.slice(0, 4) : String(s || '');
  const dKey = t => t.slice(-16).replace(/[^A-Za-z0-9_-]/g, '_'); // Kürzel der Kennung (wie in der App)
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
    const [snaps, prefs] = await Promise.all([Promise.all(list.map(u => db.collection('stdPushTokens').doc(u).get())), Promise.all(list.map(u => db.collection('prefs').doc(u).get()))]);
    const dnd = {}; prefs.forEach(x => { if (x.exists) dnd[x.id] = x.data().stdPushDnd || {}; });
    const now = Date.now(), owner = {}, tokens = [], held = [];
    snaps.forEach(s => { if (!s.exists) return; (s.data().tokens || []).forEach(t => {
      if (typeof t !== 'string' || owner[t]) return;
      const end = (dnd[s.id] || {})[dKey(t)];
      if (end > now) { held.push({ uid: s.id, key: dKey(t), until: end }); return; }
      owner[t] = s.id; tokens.push(t);
    }); });
    const item = { title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), t: now };
    await Promise.all(held.map(h => db.collection('stdPushHeld').doc(h.uid + '_' + h.key)
      .set({ uid: h.uid, key: h.key, until: h.until, items: FieldValue.arrayUnion(item) }, { merge: true }).catch(e => console.warn('stdPushHeld', e))));
    if (!tokens.length) return;
    const data = { title: item.title, body: item.body, go: item.go, tag: String(p.tag || 'std') };
    for (let i = 0; i < tokens.length; i += 500) {
      const chunk = tokens.slice(i, i + 500);
      const res = await getMessaging().sendEachForMulticast({ tokens: chunk, data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } });
      const dead = {};
      res.responses.forEach((r, k) => {
        const c = r.error && r.error.code;
        if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') (dead[owner[chunk[k]]] = dead[owner[chunk[k]]] || []).push(chunk[k]);
      });
      await Promise.all(Object.keys(dead).map(async u => {
        const ref = db.collection('stdPushTokens').doc(u), s = await ref.get();
        if (s.exists) await ref.update({ tokens: (s.data().tokens || []).filter(t => !dead[u].includes(t)) });
      }));
    }
  }

  const ex = {};
  // 1. Neuer Eintrag wartet auf Genehmigung
  ex.stdPushNeuerEintrag = onDocumentCreated({ ...opt, document: 'stunden/{id}' }, async event => {
    const e = event.data && event.data.data(); if (!e || e.status !== 'offen') return;
    await pushTo((await adminUids()).filter(u => u !== e.uid), { title: '⏳ Neuer Stunden-Eintrag', body: cut(e.name, 40) + ': ' + nf(e.stunden) + ' h am ' + dfmt(e.datum) + (e.taetigkeit ? ' – ' + cut(e.taetigkeit, 60) : ''), go: 'adm:ok', tag: 'std-new:' + event.params.id });
  });
  // 2. Entscheidung → Mitglied
  ex.stdPushEntscheidung = onDocumentUpdated({ ...opt, document: 'stunden/{id}' }, async event => {
    const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || (b.status || 'ok') === (a.status || 'ok')) return;
    if (a.okBy && a.okBy === a.uid) return;
    if (a.status === 'ok') return pushTo([a.uid], { title: '✅ Stunden genehmigt', body: nf(a.stunden) + ' h am ' + dfmt(a.datum) + (a.okByName ? ' – von ' + cut(a.okByName, 40) : ''), go: 'list', tag: 'std-dec:' + event.params.id });
    if (a.status === 'abgelehnt') return pushTo([a.uid], { title: '❌ Eintrag abgelehnt', body: nf(a.stunden) + ' h am ' + dfmt(a.datum) + (a.grund ? ' – ' + cut(a.grund, 100) : ''), go: 'list', tag: 'std-dec:' + event.params.id });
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
    await pushTo(SUPER_UIDS.filter(u => u !== m.uid), { title: t + ' von ' + cut(m.name, 40), body: cut(m.text, 160), go: 'adm:msg', tag: 'std-msg:' + event.params.id });
  });
  ex.stdPushSuperAntwort = onDocumentUpdated({ ...opt, document: 'msgs/{id}' }, async event => {
    const b = event.data.before.data(), a = event.data.after.data(); if (!b || !a || !a.uid || !fromStd(a) || !a.replyAt || a.replyAt === b.replyAt) return;
    await pushTo([a.uid], { title: 'Antwort von ' + cut(a.replyBy || 'der Verwaltung', 40), body: cut(a.reply, 140), go: 'fb', tag: 'std-reply:' + event.params.id });
  });
  // 5. Erinnerungen und Einteilungen
  ex.stdPushErinnerung = onDocumentCreated({ ...opt, document: 'stdrem/{id}' }, async event => {
    const r = event.data && event.data.data(); if (!r || !r.uid) return;
    const lines = String(r.text || '').split('\n').map(x => x.trim()).filter(Boolean);
    await pushTo([r.uid], { title: '🔔 ' + cut(lines[0] || 'Erinnerung', 60), body: cut(lines.slice(1).join(' '), 160), go: r.eid ? 'eins:' + r.eid : 'new', tag: 'std-rem:' + event.params.id });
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
    await pushTo((await stdUids()).filter(u => u !== e.by), { title: '🙋 Helfer gesucht: ' + cut(e.title, 50), body: dfmt(e.date) + (e.place ? ', ' + cut(e.place, 40) : '') + ' – Anmeldung bis ' + dl + ' Uhr', go: 'eins:' + event.params.id, tag: 'std-eins:' + event.params.id });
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
  ex.stdPushNachrichtAnAlle = onDocumentCreated({ ...opt, document: 'stdbc/{id}' }, async event => {
    const b = event.data && event.data.data(); if (!b || !b.text || (b.until && Date.now() > b.until)) return;
    await pushTo((await stdUids()).filter(u => u !== b.by), { title: '📣 ' + (cut(b.title, 60) || 'Nachricht von ' + cut(b.byName, 40)), body: cut(b.text, 160), go: 'bc', tag: 'std-bc:' + event.params.id });
  });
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
    await pushTo(SUPER_UIDS, { title: '📊 WexStunden – Wochenübersicht', body: cut(parts.join(' · '), 240), go: 'adm:ok', tag: 'std-weekly' });
  });
  // „Nicht stören“ vorbei → Sammel-Push (einmal pro Handy, danach gelöscht)
  async function flushHeld(ref, snap) {
    const h = snap.data(), now = Date.now();
    const [pf, tk] = await Promise.all([db.collection('prefs').doc(h.uid).get(), db.collection('stdPushTokens').doc(h.uid).get()]);
    const end = ((pf.exists && pf.data().stdPushDnd) || {})[h.key] || 0;
    if (end > now) { if (end !== h.until) await ref.update({ until: end }); return; }
    const items = (h.items || []).filter(i => i && now - i.t < 25 * 3600000).sort((a, b) => a.t - b.t);
    const token = ((tk.exists && tk.data().tokens) || []).find(t => typeof t === 'string' && dKey(t) === h.key);
    await ref.delete();
    if (!token || !items.length) return;
    const n = items.length, one = items[0];
    const data = n === 1 ? { title: cut(one.title, 60), body: cut(one.body, 160), go: one.go || '', tag: 'std-dnd-end' }
      : { title: '🔔 ' + n + ' Meldungen während „Nicht stören“', body: cut(items.slice(-3).map(i => i.title).join(' · ') + (n > 3 ? ' …' : ''), 160), go: '', tag: 'std-dnd-end' };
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
  return ex;
};
