/* Push-Nachrichten für We(x) Chat (Repo wexhainis-chat).
   Eingebunden in index.js mit: Object.assign(exports, require('./chat')({ db, REGION, SUPER_UIDS }));
   Die Handys tragen ihre Kennung in chatPushTokens/{Nutzer-ID} ein (eigener Service Worker, eigene Kennungen).
   Auslöser:
    1. Neue Nachricht in chats/{cid}/msgs → alle Mitglieder des Chats außer dem Absender
       - Einzel- und Gruppenchat: members
       - Kanal „Alle Mitglieder“ und „Ankündigungen“: alle für den Chat freigegebenen Mitglieder (users.chat) und der Super-Admin
       - Gruppenkanal g_{Gruppe}: freigegebene Mitglieder dieser Gruppe
       Wer mit @Name erwähnt wird (men), bekommt die Push auch bei stummgeschaltetem Chat.
       Nicht an: stummgeschaltete Chats (chatState/{uid}.mute[cid]) und wer den Chat gerade offen hat (chatseen/{uid}.cur, in den letzten 2 Minuten).
    2. Nachricht bearbeitet (chatPushEdit) → die Benachrichtigung des Chats wird still mit dem neuen Text ersetzt,
       nur wenn es die letzte Nachricht des Chats ist und nur bei Empfängern, die den Chat noch nicht gelesen haben.
    3. Später senden (chatSchedSend, jede Minute): fällige chatSched-Einträge werden als Nachricht des Absenders
       geschrieben (dann greift 1.). Darf der Absender dort nicht mehr schreiben, bleibt der Eintrag mit fail stehen.
    4. Zugestellt-Haken (chatDlv): Bei Einzel- und Gruppenchats trägt jede Push eine signierte Kennung (dlv) mit.
       Der Service Worker meldet sie beim Empfang an chatDlv, das setzt chats/{cid}.dl.{uid}. Schlüssel: srv/chatdlv (nur Server).
   Gleicher Chat = gleiche Benachrichtigung (tag chat-{cid}), sie wird ersetzt statt gestapelt. */
const { onDocumentCreated, onDocumentUpdated } = require('firebase-functions/v2/firestore');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
const crypto = require('crypto');
const { getMessaging } = require('firebase-admin/messaging');
const { FieldValue } = require('firebase-admin/firestore');

module.exports = ({ db, REGION, SUPER_UIDS }) => {
  const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
  const dKey = t => t.slice(-16).replace(/[^A-Za-z0-9_-]/g, '_');
  const okUser = u => u && !u.blocked && !u.deleted && !u.pending && u.chat === true;
  const fmtDur = s => Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');

  // Schlüssel für die Zugestellt-Kennung (einmal erzeugt, nur für den Server lesbar)
  let dlvKey = null;
  async function key() {
    if (dlvKey) return dlvKey;
    const ref = db.collection('srv').doc('chatdlv');
    dlvKey = await db.runTransaction(async tr => { const g = await tr.get(ref); if (g.exists && g.data().k) return g.data().k; const k = crypto.randomBytes(32).toString('hex'); tr.set(ref, { k, t: Date.now() }); return k; });
    return dlvKey;
  }
  const sig = (k, u, c) => crypto.createHmac('sha256', k).update(u + '|' + c).digest('hex').slice(0, 32);

  // Empfänger eines Chats (ohne Absender, Stummgeschaltete und gerade Lesende)
  async function recipients(c, cid, by, men) {
    let list;
    if (c.type === 'dm' || c.type === 'group') list = (c.members || []).slice();
    else {
      const s = await db.collection('users').where('chat', '==', true).get();
      list = s.docs.filter(d => okUser(d.data()) && (c.type === 'ann' || c.grp === 'all' || d.data().grp === c.grp)).map(d => d.id);
      if (c.type === 'ann' || c.grp === 'all') list.push(...SUPER_UIDS);
    }
    list = [...new Set(list)].filter(u => u && u !== by);
    if (!list.length) return [];
    const [st, seen] = await Promise.all([Promise.all(list.map(u => db.collection('chatState').doc(u).get())), Promise.all(list.map(u => db.collection('chatseen').doc(u).get()))]);
    const now = Date.now();
    return list.filter((u, i) => {
      const m = st[i].exists ? (st[i].data().mute || {}) : {};
      if (m[cid] === true && !(men || []).includes(u)) return false; // @erwähnt: trotz Stummschaltung
      const sn = seen[i].exists ? seen[i].data() : null, open = sn && sn.open && sn.open.toMillis ? sn.open.toMillis() : 0;
      if (sn && sn.on === true && sn.cur === cid && now - open < 120000) return false;
      return true;
    });
  }

  async function pushTo(uids, p) {
    if (!uids.length) return { an: 0, gesendet: 0, ok: 0 };
    const snaps = await Promise.all(uids.map(u => db.collection('chatPushTokens').doc(u).get()));
    const owner = {}, tokens = [];
    snaps.forEach(s => { if (!s.exists) return; (s.data().tokens || []).forEach(t => { if (typeof t === 'string' && !owner[t]) { owner[t] = s.id; tokens.push(t); } }); });
    const st = { an: uids.length, gesendet: tokens.length, ok: 0, fehler: [] };
    if (!tokens.length) return st;
    const data = { title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), tag: String(p.tag || 'chat') }; if (p.silent) data.silent = '1';
    const k = p.dlv ? await key() : '';
    for (let i = 0; i < tokens.length; i += 500) {
      const chunk = tokens.slice(i, i + 500);
      const msgs = chunk.map(tk => ({ token: tk, data: k ? Object.assign({ dlv: owner[tk] + '.' + sig(k, owner[tk], data.go) }, data) : data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } }));
      const res = await getMessaging().sendEach(msgs);
      st.ok += res.successCount;
      const dead = {};
      res.responses.forEach((r, k) => {
        const c = r.error && r.error.code; if (!c) return; st.fehler.push(c);
        if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') (dead[owner[chunk[k]]] = dead[owner[chunk[k]]] || []).push(chunk[k]);
      });
      // ungültige Kennungen (Gerät abgemeldet, App gelöscht) entfernen
      await Promise.all(Object.keys(dead).map(async u => {
        const ref = db.collection('chatPushTokens').doc(u), s = await ref.get();
        if (!s.exists) return;
        const up = { tokens: (s.data().tokens || []).filter(t => !dead[u].includes(t)) }; dead[u].forEach(t => { up['devs.' + dKey(t)] = FieldValue.delete(); });
        await ref.update(up);
      }));
    }
    return st;
  }

  // Text der Benachrichtigung
  function note(c, m) {
    const what = m.kind === 'poll' ? '📊 ' + cut(m.text, 150) : m.kind === 'loc' ? (m.until ? '📍 Live-Standort' : '📍 Standort') : m.kind === 'img' ? '📷 ' + (m.text ? cut(m.text, 100) : 'Foto') : m.kind === 'voice' ? '🎤 Sprachnachricht' + (m.dur ? ' (' + fmtDur(m.dur) + ')' : '') : cut(m.text, 180);
    const name = cut(m.name || 'Jemand', 40);
    if (c.type === 'dm') return { title: name, body: what };
    const cname = c.type === 'ann' ? '📣 Ankündigungen' : cut(c.name || 'We(x) Chat', 40);
    return { title: cname, body: name + ': ' + what };
  }

  const ex = {};
  ex.chatPush = onDocumentCreated({ region: REGION, document: 'chats/{cid}/msgs/{mid}' }, async event => {
    const m = event.data && event.data.data(); if (!m || m.del) return;
    const cid = event.params.cid, cs = await db.collection('chats').doc(cid).get();
    if (!cs.exists) return;
    const c = cs.data(), to = await recipients(c, cid, m.by, Array.isArray(m.men) ? m.men : []);
    const res = await pushTo(to, Object.assign(note(c, m), { go: cid, tag: 'chat-' + cid, dlv: c.type === 'dm' || c.type === 'group' }));
    if (res.fehler && res.fehler.length) console.warn('chatPush', cid, JSON.stringify(res));
  });
  // Bearbeitet: Benachrichtigung still ersetzen (nur Ungelesene, nur letzte Nachricht)
  ex.chatPushEdit = onDocumentUpdated({ region: REGION, document: 'chats/{cid}/msgs/{mid}' }, async event => {
    const a = event.data.before.data() || {}, m = event.data.after.data() || {};
    if (!m.ed || m.del || a.text === m.text) return;
    const cid = event.params.cid, mid = event.params.mid, cs = await db.collection('chats').doc(cid).get();
    if (!cs.exists) return; const c = cs.data();
    if (!c.last || c.last.mid !== mid) return;
    const t = m.t && m.t.toMillis ? m.t.toMillis() : 0;
    const to = await recipients(c, cid, m.by);
    const st = await Promise.all(to.map(u => db.collection('chatState').doc(u).get()));
    const unread = to.filter((u, i) => !(st[i].exists && +((st[i].data().read || {})[cid] || 0) >= t));
    const n = note(c, m); n.body = '✏️ ' + n.body;
    const res = await pushTo(unread, Object.assign(n, { go: cid, tag: 'chat-' + cid, silent: true }));
    if (res.fehler && res.fehler.length) console.warn('chatPushEdit', cid, JSON.stringify(res));
  });

  // Später senden
  async function schedOne(id, x) {
    const by = x.by, cid = x.cid;
    const [us, cs, cfg] = await Promise.all([db.collection('users').doc(by).get(), db.collection('chats').doc(cid).get(), db.collection('chatcfg').doc('main').get()]);
    const sup = SUPER_UIDS.includes(by), u = us.exists ? us.data() : null, c = cs.exists ? cs.data() : null;
    if (!c) return 'Chat gibt es nicht mehr';
    if (!sup && !okUser(u)) return 'Kein Zugang mehr zu We(x) Chat';
    if ((c.type === 'dm' || c.type === 'group') && !(c.members || []).includes(by)) return 'Nicht mehr Mitglied des Chats';
    if (c.type === 'chan' && !sup && c.grp !== 'all' && u.grp !== c.grp) return 'Nicht mehr in dieser Gruppe';
    if (c.type === 'ann' && !sup && !((cfg.exists ? cfg.data().admins : []) || []).includes(by)) return 'Nur Moderatoren schreiben in Ankündigungen';
    const name = cut((u && u.name) || 'Jemand', 40), text = String(x.text || '').slice(0, 4000);
    const ref = db.collection('chats').doc(cid).collection('msgs').doc(), b = db.batch();
    const m = { by, name, t: FieldValue.serverTimestamp(), kind: 'text', text };
    if (x.reply && typeof x.reply === 'object') m.reply = { id: String(x.reply.id || ''), name: String(x.reply.name || ''), text: String(x.reply.text || '').slice(0, 200), kind: String(x.reply.kind || 'text') };
    b.set(ref, m);
    b.update(cs.ref, { last: { t: FieldValue.serverTimestamp(), by, name, text: text.slice(0, 120), kind: 'text', mid: ref.id } });
    await b.commit();
    return '';
  }
  ex.chatSchedSend = onSchedule({ region: REGION, schedule: 'every 1 minutes', timeZone: 'Europe/Berlin' }, async () => {
    const s = await db.collection('chatSched').where('at', '<=', Date.now()).limit(100).get();
    for (const d of s.docs) {
      // erst „in Arbeit“ markieren (gegen doppeltes Senden bei überlappenden Läufen)
      const x = await db.runTransaction(async tr => { const g = await tr.get(d.ref); if (!g.exists || g.data().fail || (g.data().busy && Date.now() - g.data().busy < 300000)) return null; tr.update(d.ref, { busy: Date.now() }); return g.data(); });
      if (!x) continue;
      let why = '';
      try { why = await schedOne(d.id, x); } catch (e) { console.warn('chatSchedSend', d.id, e); why = 'Fehler beim Senden'; }
      if (why) await d.ref.update({ fail: why, at0: x.at, at: 9e15, busy: FieldValue.delete() }); else await d.ref.delete();
    }
  });
  // Zugestellt-Meldung vom Service Worker
  ex.chatDlv = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5, memory: '256MiB' }, async (req, res) => {
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } } b = b || {};
      const d = String(b.d || ''), c = String(b.c || ''), i = d.lastIndexOf('.');
      if (i < 1 || !/^[A-Za-z0-9_-]{1,80}$/.test(c)) return res.status(400).json({ error: 'Ungültig' });
      const u = d.slice(0, i), s = d.slice(i + 1), k = await key(), want = sig(k, u, c);
      if (s.length !== want.length || !crypto.timingSafeEqual(Buffer.from(s), Buffer.from(want))) return res.status(403).json({ error: 'Nicht erlaubt' });
      const ref = db.collection('chats').doc(c), g = await ref.get();
      if (!g.exists || !['dm', 'group'].includes(g.data().type) || !(g.data().members || []).includes(u)) return res.status(404).json({ error: 'Nicht gefunden' });
      await ref.update({ ['dl.' + u]: Date.now() });
      res.json({ ok: true });
    } catch (e) { console.error('chatDlv', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
  });
  ex._test = { note, recipients, pushTo, schedOne, sig };
  return ex;
};
