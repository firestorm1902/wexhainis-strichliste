/* Push-Nachrichten für We(x) Chat (Repo wexhainis-chat).
   Eingebunden in index.js mit: Object.assign(exports, require('./chat')({ db, REGION, SUPER_UIDS }));
   Die Handys tragen ihre Kennung in chatPushTokens/{Nutzer-ID} ein (eigener Service Worker, eigene Kennungen).
   Auslöser:
    1. Neue Nachricht in chats/{cid}/msgs → alle Mitglieder des Chats außer dem Absender
       - Einzel- und Gruppenchat: members
       - Kanal „Alle Mitglieder“ und „Ankündigungen“: alle für den Chat freigegebenen Mitglieder (users.chat) und der Super-Admin
       - Gruppenkanal g_{Gruppe}: freigegebene Mitglieder dieser Gruppe
       Wer mit @Name oder @alle erwähnt wird (men), bekommt die Push auch bei stummgeschaltetem Chat.
       Nicht an: stummgeschaltete Chats (chatState/{uid}.mute[cid]) und wer den Chat gerade offen hat (chatseen/{uid}.cur, in den letzten 2 Minuten).
    2. Nachricht bearbeitet (chatPushEdit) → die Benachrichtigung des Chats wird still mit dem neuen Text ersetzt,
       nur wenn es die letzte Nachricht des Chats ist und nur bei Empfängern, die den Chat noch nicht gelesen haben.
    3. Später senden (chatSchedSend, jede Minute): fällige chatSched-Einträge werden als Nachricht des Absenders
       geschrieben (dann greift 1.). Darf der Absender dort nicht mehr schreiben, bleibt der Eintrag mit fail stehen.
    4. Zugestellt-Haken (chatDlv): Bei Einzel- und Gruppenchats trägt jede Push eine signierte Kennung (dlv) mit.
       Der Service Worker meldet sie beim Empfang an chatDlv, das setzt chats/{cid}.dl.{uid}. Schlüssel: srv/chatdlv (nur Server).
    5. Meldung (chatReportPush): neue chatReports → Push an Moderatoren (chatcfg/main.admins) und Super-Admin.
    6. Link-Vorschau (chatLink): angemeldete Chat-Nutzer schicken eine Adresse, der Server holt Titel, Beschreibung, Bild
       (nur öffentliche Adressen, keine internen Netze, max. 400 KB, 5 s).
    7. Verwaltung (chatAdm, keine Push): Gruppe zu Einsatz/Umzug anlegen (Moderatoren), Gruppenliste und Speicherzeit setzen,
       Chat für alle leeren (Gruppen-Admin/Moderator), Einladungslinks für Gruppen (inv, invInfo, join; Sammlung chatInv nur für den Server), alle Chats leeren/löschen (wipe, nur Super-Admin). chatPurge (alle 10 Min.) löscht abgelaufene Nachrichten samt Medien
       (chats.keep für Gruppen/Kanäle, chatcfg/main.dmKeep zentral für alle Einzelchats, chats.eph für selbstlöschende Einzelchats).
    8. Zusatzfunktionen (chatcfg/main: fSnap, fStory, fEdit, fFire, schaltet der Super-Admin): Flammen zählt chatPush mit (chats/{cid}.fl, ohne eigene Push),
       chatPurge löscht nicht geöffnete Snaps nach 7 Tagen und Storys nach 24 Stunden (Feld exp).
   Gleicher Chat = gleiche Benachrichtigung (tag chat-{cid}), sie wird ersetzt statt gestapelt. */
const { onDocumentCreated, onDocumentUpdated } = require('./still');
const { onSchedule } = require('firebase-functions/v2/scheduler');
const { onRequest } = require('firebase-functions/v2/https');
const crypto = require('crypto');
const { getMessaging } = require('firebase-admin/messaging');
const { FieldValue } = require('firebase-admin/firestore');

module.exports = ({ db, REGION, SUPER_UIDS, hub, hooks = {}, names = { pub: async (u, n) => n } }) => {
  // Formatzeichen (*fett* _kursiv_ __unter__ ~durch~, „# “, „> “) für Push und Chatliste entfernen – gleich wie fmtP in wexhainis-chat/index.html
  const FMT = [['__', '_'], ['\\*', '\\*'], ['_', '_'], ['~', '~']].map(([q, c]) => new RegExp('(^|[^\\p{L}\\p{N}' + c + '])' + q + '(?=[^\\s' + c + '])([^' + c + '\\n]*?[^\\s' + c + '])' + q + '(?![\\p{L}\\p{N}' + c + '])', 'gu'));
  const fmtP = raw => String(raw || '').split('\n').map(l => {
    const L = []; let t = l.replace(/^#{1,3} +(?=\S)/, '').replace(/^> ?(?=\S)/, '').replace(/[\uE000\uE001]/g, '').replace(/\bhttps?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]*~_]/gi, u => '\uE000' + (L.push(u) - 1) + '\uE001');
    FMT.forEach(re => { t = t.replace(re, '$1$2'); });
    return t.replace(/\uE000(\d+)\uE001/g, (_, k) => L[k]);
  }).join('\n');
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
    let list, all = (men || []).includes('alle');   // @alle: in Gruppen jeder, in Kanälen nur Moderatoren und Super-Admin
    if (all && c.type !== 'group') all = SUPER_UIDS.includes(by) || ((await cfgGet()).admins || []).includes(by);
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
      if (m[cid] === true && !all && !(men || []).includes(u)) return false; // @erwähnt: trotz Stummschaltung
      const sn = seen[i].exists ? seen[i].data() : null, open = sn && sn.open && sn.open.toMillis ? sn.open.toMillis() : 0;
      if (sn && sn.on === true && sn.cur === cid && now - open < 120000) return false;
      return true;
    });
  }

  async function pushTo(uids, p) {
    if (!uids.length) return { an: 0, gesendet: 0, ok: 0 };
    const snaps0 = await Promise.all(uids.map(u => db.collection('chatPushTokens').doc(u).get()));
    const { snaps, via } = p.noHub ? { snaps: snaps0, via: [] } : await hub.swap(snaps0, 'ch', p.onlyKeys), again = []; // weitergeleitete Mitglieder: nur WexApps
    const owner = {}, tokens = [];
    snaps.forEach(s => { if (!s.exists) return; (s.data().tokens || []).forEach(t => { if (typeof t === 'string' && !owner[t] && (!p.onlyKeys || p.onlyKeys.includes(dKey(t)))) { owner[t] = s.id; tokens.push(t); } }); });
    const st = { an: uids.length, gesendet: tokens.length, ok: 0, fehler: [] };
    if (!tokens.length) return st;
    const data = { a: 'ch', title: String(p.title), body: String(p.body || ''), go: String(p.go || ''), tag: String(p.tag || 'chat') }; if (p.silent) data.silent = '1'; if (p.rid) { data.rid = String(p.rid); data.ts = String(p.ts || Date.now()); }   // rid: Test-Push mit Empfangsquittung
    const exp = [], labOf = (u, t) => { const s = snaps.find(x => x.id === u), d = s && s.exists ? (s.data().devs || {})[dKey(t)] : null; return (d && d.n) || 'unbekanntes Gerät'; };
    const k = p.dlv ? await key() : '';
    for (let i = 0; i < tokens.length; i += 500) {
      const chunk = tokens.slice(i, i + 500);
      const msgs = chunk.map(tk => ({ token: tk, data: k ? Object.assign({ dlv: owner[tk] + '.' + sig(k, owner[tk], data.go) }, data) : data, webpush: { headers: { Urgency: 'high', TTL: '86400' } } }));
      const res = await getMessaging().sendEach(msgs);
      st.ok += res.successCount;
      const dead = {};
      res.responses.forEach((r, k) => {
        const c = r.error && r.error.code; if (!c) { if (p.rid) exp.push({ k: dKey(chunk[k]), n: labOf(owner[chunk[k]], chunk[k]) }); return; } st.fehler.push(c);
        if (c === 'messaging/registration-token-not-registered' || c === 'messaging/invalid-registration-token') (dead[owner[chunk[k]]] = dead[owner[chunk[k]]] || []).push(chunk[k]);
      });
      // ungültige Kennungen (Gerät abgemeldet, App gelöscht) entfernen
      await Promise.all(Object.keys(dead).map(u => hub.drop('chatPushTokens', u, dead[u])));
      again.push(...hub.lost(via, snaps, dead));
    }
    if (p.rid && hooks.rcptExpect) await hooks.rcptExpect('ch', p, exp);
    if (again.length && !p.onlyKeys) { const r = await pushTo(again, Object.assign({}, p, { noHub: true })); st.gesendet += r.gesendet; st.ok += r.ok; } // WexApps-Kennung ungültig → über We(x) Chat
    return st;
  }

  // Text der Benachrichtigung
  const evWhen = e => { const x = e && /^\d{4}-\d\d-\d\d$/.test(e.d || '') ? new Date(e.d + 'T12:00:00Z') : null; return x ? ' · ' + x.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'numeric', timeZone: 'Europe/Berlin' }) + (/^\d\d:\d\d$/.test(e.h || '') ? ', ' + e.h + ' Uhr' : '') : ''; };
  async function note(c, m) {
    const what = m.kind === 'snap' ? '👻 Snap' : m.kind === 'stk' ? '🙂 Sticker' : m.kind === 'event' ? '📅 ' + cut(m.text, 120) + evWhen(m.ev) : m.kind === 'poll' ? '📊 ' + cut(m.text, 150) : m.kind === 'loc' ? (m.until ? '📍 Live-Standort' : '📍 Standort') : m.kind === 'img' ? '📷 ' + (m.text ? cut(fmtP(m.text), 100) : 'Foto') : m.kind === 'video' ? '🎬 ' + (m.text ? cut(fmtP(m.text), 100) : 'Video') : m.kind === 'voice' ? '🎤 Sprachnachricht' + (m.dur ? ' (' + fmtDur(m.dur) + ')' : '') : cut(fmtP(m.text), 180);
    const name = cut(await names.pub(m.by, m.name) || 'Jemand', 40);
    if (c.type === 'dm') return { title: name, body: what };
    const cname = c.type === 'ann' ? '📣 Ankündigungen' : cut(c.name || 'We(x) Chat', 40);
    return { title: cname, body: name + ': ' + what };
  }

  /* Flammen: Tage in Folge, an denen sich beide im Einzelchat geschrieben haben (deutsche Zeit).
     fl = { d: { uid: letzter Tag }, n: Tage, l: letzter Tag, an dem beide geschrieben haben }. Höchstens ein Schreibvorgang je Person und Tag. */
  let cfgC = null, cfgT = 0;
  const cfgGet = async () => { if (!cfgC || Date.now() - cfgT > 300000) { const s = await db.collection('chatcfg').doc('main').get(); cfgC = s.exists ? s.data() : {}; cfgT = Date.now(); } return cfgC; };
  const dayOf = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
  const dayBack = d => new Date(Date.parse(d + 'T12:00:00Z') - 86400000).toISOString().slice(0, 10);
  function flNext(fl, by, other, day) {
    const f = { d: Object.assign({}, (fl && fl.d) || {}), n: (fl && +fl.n) || 0, l: (fl && fl.l) || '' };
    if (f.d[by] && f.d[by] >= day) return null;
    f.d[by] = day;
    if (f.d[other] === day && f.l !== day) { f.n = f.l === dayBack(day) ? f.n + 1 : 1; f.l = day; }
    return f;
  }
  async function flame(cid, c, m) {
    if (c.type !== 'dm' || (await cfgGet()).fFire !== true) return;
    const day = dayOf(m.t && m.t.toMillis ? m.t.toMillis() : Date.now()), other = (c.members || []).find(x => x !== m.by);
    if (!other || !flNext(c.fl, m.by, other, day)) return;
    const ref = db.collection('chats').doc(cid);
    await db.runTransaction(async tr => { const g = await tr.get(ref); if (!g.exists) return; const f = flNext(g.data().fl, m.by, other, day); if (f) tr.update(ref, { fl: f }); });
  }

  const ex = {};
  ex.chatPush = onDocumentCreated({ region: REGION, document: 'chats/{cid}/msgs/{mid}' }, async event => {
    const m = event.data && event.data.data(); if (!m || m.del || m.kind === 'sys') return;   // sys = Hinweis im Verlauf (z. B. über Link beigetreten)
    if (m.t && m.t.toMillis && m.t.toMillis() < Date.now() - 15 * 60000) return;   // aus einem Backup eingespielt: keine Push
    const cid = event.params.cid, cs = await db.collection('chats').doc(cid).get();
    if (!cs.exists) return;
    const c = cs.data(); await flame(cid, c, m).catch(e => console.warn('Flammen', cid, e));
    const to = await recipients(c, cid, m.by, Array.isArray(m.men) ? m.men : []);
    const res = await pushTo(to, Object.assign(await note(c, m), { go: cid, tag: 'chat-' + cid, dlv: c.type === 'dm' || c.type === 'group' }));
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
    const n = await note(c, m); n.body = '✏️ ' + n.body;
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
    if (c.type === 'group' && c.ro === true && !sup && !(c.admins || []).includes(by)) return 'Hier schreiben nur noch die Gruppen-Admins';
    if (c.type === 'dm') { const o = (c.members || []).find(x => x !== by), os = o ? await db.collection('chatState').doc(o).get() : null; if (os && os.exists && (os.data().block || {})[by] && !sup && !((cfg.exists ? cfg.data().admins : []) || []).includes(by)) return 'Zustellung nicht möglich'; }
    const name = cut((u && u.name) || 'Jemand', 40), text = String(x.text || '').slice(0, 4000);
    const ref = db.collection('chats').doc(cid).collection('msgs').doc(), b = db.batch();
    const m = { by, name, t: FieldValue.serverTimestamp(), kind: 'text', text };
    if (x.reply && typeof x.reply === 'object') m.reply = { id: String(x.reply.id || ''), name: String(x.reply.name || ''), text: String(x.reply.text || '').slice(0, 200), kind: String(x.reply.kind || 'text') };
    b.set(ref, m);
    b.update(cs.ref, { last: { t: FieldValue.serverTimestamp(), by, name, text: fmtP(text).slice(0, 120), kind: 'text', mid: ref.id } });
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
  // Meldung → Moderatoren
  ex.chatReportPush = onDocumentCreated({ region: REGION, document: 'chatReports/{id}' }, async event => {
    const x = event.data && event.data.data(); if (!x) return;
    const cfg = await db.collection('chatcfg').doc('main').get();
    const to = [...new Set([...((cfg.exists && cfg.data().admins) || []), ...SUPER_UIDS])].filter(u => u && u !== x.by);
    const res = await pushTo(to, { title: '⚠️ Meldung in We(x) Chat', body: cut((x.name || 'Jemand') + ' meldet ' + (x.whoName || '') + ': ' + (x.text || ''), 180), go: '@adm', tag: 'chat-rep' });
    if (res.fehler && res.fehler.length) console.warn('chatReportPush', JSON.stringify(res));
  });

  // Link-Vorschau
  const dns = require('dns').promises, net = require('net');
  const badIp = ip => {
    if (net.isIPv6(ip)) { const l = ip.toLowerCase(); if (l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80') || l.startsWith('::ffff:')) return l.startsWith('::ffff:') ? badIp(l.slice(7)) : true; return false; }
    const [a, b] = ip.split('.').map(Number);
    return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
  };
  async function safeUrl(u) {
    let x; try { x = new URL(u); } catch (e) { return null; }
    if (!/^https?:$/.test(x.protocol) || x.username || x.password || (x.port && !['80', '443'].includes(x.port))) return null;
    if (net.isIP(x.hostname)) { if (badIp(x.hostname)) return null; }
    else { const ips = await dns.lookup(x.hostname, { all: true }).catch(() => []); if (!ips.length || ips.some(i => badIp(i.address))) return null; }
    return x;
  }
  const ent = t => String(t || '').replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos|nbsp);/gi, (m, k) => { k = k.toLowerCase(); if (k[0] === '#') { const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10); return n ? String.fromCodePoint(n) : ''; } return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }[k]; }).replace(/\s+/g, ' ').trim();
  function meta(html, base) {
    const head = html.slice(0, 200000), tags = head.match(/<meta\b[^>]*>/gi) || [], m = {};
    tags.forEach(t => { const k = (t.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1], v = (t.match(/\bcontent\s*=\s*["']([^"']*)["']/i) || [])[1]; if (k && v != null && !(k.toLowerCase() in m)) m[k.toLowerCase()] = ent(v); });
    const title = m['og:title'] || m['twitter:title'] || ent((head.match(/<title[^>]*>([^<]*)<\/title>/i) || [])[1]);
    let img = m['og:image'] || m['og:image:url'] || m['twitter:image'] || '';
    try { img = img ? new URL(img, base).href : ''; } catch (e) { img = ''; }
    if (!/^https:\/\//.test(img)) img = '';
    return { t: cut(title, 200), d: cut(m['og:description'] || m['twitter:description'] || m.description || '', 300), i: img.slice(0, 900), s: cut(m['og:site_name'] || '', 60) };
  }
  ex.chatLink = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5, memory: '256MiB', timeoutSeconds: 20 }, async (req, res) => {
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const tok = String(req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      let who; try { who = await require('firebase-admin/auth').getAuth().verifyIdToken(tok); } catch (e) { return res.status(401).json({ error: 'Nicht angemeldet' }); }
      const us = await db.collection('users').doc(who.uid).get();
      if (!SUPER_UIDS.includes(who.uid) && !okUser(us.exists ? us.data() : null)) return res.status(403).json({ error: 'Kein Zugang' });
      let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } } b = b || {};
      let url = String(b.u || '').slice(0, 1000), r = null;
      for (let hop = 0; hop < 4; hop++) {
        const x = await safeUrl(url); if (!x) return res.status(400).json({ error: 'Adresse nicht erlaubt' });
        const ac = new AbortController(), tm = setTimeout(() => ac.abort(), 5000);
        try { r = await fetch(x.href, { redirect: 'manual', signal: ac.signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; WexChat-Linkvorschau/1.0)', Accept: 'text/html,application/xhtml+xml', 'Accept-Language': 'de,en;q=0.7' } }); } finally { clearTimeout(tm); }
        if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { url = new URL(r.headers.get('location'), x.href).href; continue; }
        url = x.href; break;
      }
      if (!r || !r.ok || !/text\/html|xhtml/i.test(r.headers.get('content-type') || '')) return res.json({});
      const rd = r.body.getReader(), parts = []; let n = 0;
      while (n < 400000) { const { done, value } = await rd.read(); if (done) break; parts.push(value); n += value.length; }
      try { rd.cancel(); } catch (e) {}
      const html = Buffer.concat(parts.map(p => Buffer.from(p))).toString('utf8');
      const o = meta(html, url);
      res.set('Cache-Control', 'private, max-age=3600');
      res.json(o.t ? o : {});
    } catch (e) { console.warn('chatLink', e && e.message); res.json({}); }
  });
  /* ---------- Verwaltung (chatAdm): Gruppe zu einem Termin, Gruppenliste und Speicherzeit für Moderatoren, Chat für alle leeren ---------- */
  const KEEPS = [0, 86400000, 172800000, 604800000, 2592000000, 7776000000, 31536000000];
  async function delChatMsgs(cid, before, since) {
    // löscht Nachrichten (t < before, ab since) samt Medien; gibt die gelöschten IDs zurück
    const gone = new Set(); const ts = x => require('firebase-admin/firestore').Timestamp.fromMillis(x);
    for (let round = 0; round < 40; round++) {
      let q = db.collection('chats').doc(cid).collection('msgs').where('t', '<', ts(before));
      if (since) q = q.where('t', '>=', ts(since));
      const s = await q.orderBy('t').limit(300).get(); if (s.empty) break;
      const b = db.batch();
      s.docs.forEach(d => { const m = d.data(); if (m.media) b.delete(db.collection('chatMedia').doc(String(m.media))); b.delete(d.ref); gone.add(d.id); });
      await b.commit(); if (s.size < 300) break;
    }
    return gone;
  }
  async function afterDel(cid, gone, note) {
    if (!gone.size) return;
    const ref = db.collection('chats').doc(cid), c = (await ref.get()).data(); if (!c) return;
    const up = {};
    if (c.last && (gone.has(c.last.mid) || !c.last.mid)) up.last = Object.assign({}, c.last, { text: '', kind: note, mid: '' });
    if (c.pin && gone.has(c.pin.mid)) up.pin = FieldValue.delete();
    if (Object.keys(up).length) await ref.update(up);
  }
  const kindOf = id => id.startsWith('d_') ? 'dm' : id.startsWith('grp_') ? 'group' : 'chan';
  // listDocuments liefert auch Chats, deren Dokument schon weg ist, die aber noch Nachrichten haben (früher gelöschte Gruppen)
  async function wipeList(kinds) {
    const refs = await db.collection('chats').listDocuments(), have = new Set((await db.collection('chats').select().get()).docs.map(d => d.id));
    return refs.map(r => ({ id: r.id, ref: r, k: kindOf(r.id), ex: have.has(r.id) })).filter(x => kinds.includes(x.k));
  }
  // before (ms, nur Leeren): nur Nachrichten davor, wie beim Ablauf der Speicherzeit
  async function wipe(kinds, mode, who, before) {
    const L = await wipeList(kinds), r = { chats: 0, msgs: 0, bad: 0 };
    const one = async x => {
      if (before) { for (;;) { const g = await delChatMsgs(x.id, before); r.msgs += g.size; await afterDel(x.id, g, 'exp'); if (g.size) r.chats++; if (g.size < 12000) return; } }
      const now = Date.now(), del = !x.ex || (mode === 'delete' && x.k !== 'chan');   // Vereinskanäle bleiben bestehen (werden nur geleert)
      for (;;) { const g = await delChatMsgs(x.id, now + 1000, 0); r.msgs += g.size; if (g.size < 12000) break; }
      if (del) { const pic = ((await x.ref.get()).data() || {}).pic; if (pic) await db.collection('chatMedia').doc(String(pic)).delete(); const iv = await db.collection('chatInv').where('cid', '==', x.id).get(); await Promise.all(iv.docs.map(d => d.ref.delete())); await db.recursiveDelete(x.ref); const s = await db.collection('chatSched').where('cid', '==', x.id).get(); await Promise.all(s.docs.map(d => d.ref.delete())); }
      else await x.ref.update({ last: { t: FieldValue.serverTimestamp(), by: who.by, name: who.name, text: '', kind: 'clr', mid: '' }, pin: FieldValue.delete(), clrAll: now });
      if (x.ex) r.chats++;
    };
    for (let i = 0; i < L.length; i += 8) await Promise.all(L.slice(i, i + 8).map(x => one(x).catch(e => { console.error('wipe', x.id, e); r.bad++; })));
    return r;
  }
  // Zentrale Speicherzeit für private Chats (chatcfg/main.dmKeep, ms; leer = Mitglieder vereinbaren sie selbst)
  async function purgeDm(v) {
    const L = (await db.collection('chats').where('type', '==', 'dm').select().get()).docs; let n = 0, bad = 0;
    for (let i = 0; i < L.length; i += 8) await Promise.all(L.slice(i, i + 8).map(async d => { try { const g = await delChatMsgs(d.id, Date.now() - v); n += g.size; await afterDel(d.id, g, 'exp'); } catch (er) { bad++; console.warn('purgeDm', d.id, er); } }));
    return { n, bad };
  }
  // Abgelaufen (Feld exp, ms): nicht geöffnete Snaps (chatMedia) und Storys samt Foto und Ansichten
  async function purgeExp(now) {
    let n = 0;
    for (const col of ['chatMedia', 'chatStory', 'chatStoryMedia', 'chatStoryViews']) for (let i = 0; i < 40; i++) {
      const s = await db.collection(col).where('exp', '<', now).select().limit(300).get(); if (s.empty) break;
      const b = db.batch(); s.docs.forEach(d => b.delete(d.ref)); await b.commit(); n += s.size; if (s.size < 300) break;
    }
    return n;
  }
  // Speicherzeit (chats.keep, ms) und selbstlöschende Einzelchats (chats.eph = { d, since }): alle 10 Minuten aufräumen
  ex.chatPurge = onSchedule({ region: REGION, schedule: 'every 10 minutes', timeZone: 'Europe/Berlin' }, async () => {
    const now = Date.now();
    const [k, e] = await Promise.all([db.collection('chats').where('keep', '>', 0).get(), db.collection('chats').where('eph.d', '>', 0).get()]);
    for (const d of k.docs) { try { await afterDel(d.id, await delChatMsgs(d.id, now - d.data().keep), 'exp'); } catch (er) { console.warn('chatPurge', d.id, er); } }
    for (const d of e.docs) { const x = d.data().eph || {}; try {
      // eph.to: Vereinbarung durch die zentrale Speicherzeit beendet – gilt nur noch für Nachrichten bis dahin
      await afterDel(d.id, await delChatMsgs(d.id, x.to ? Math.min(now - x.d, x.to) : now - x.d, x.since || 0), 'exp');
      if (x.to && now - x.d > x.to) await d.ref.update({ eph: FieldValue.delete() });
    } catch (er) { console.warn('chatPurge', d.id, er); } }
    try { await purgeExp(now); } catch (er) { console.warn('chatPurge exp', er); }
    // private Chats nur einmal je Stunde (spart Lesevorgänge, die App blendet Abgelaufenes sofort aus)
    if (new Date(now).getMinutes() < 10) { const c = await db.collection('chatcfg').doc('main').get(), v = c.exists ? +c.data().dmKeep || 0 : 0; if (v > 0) await purgeDm(v); }
  });
  async function termPeople(k, id) {
    // Angemeldete eines Einsatzes (Schichtplan veröffentlicht: die Eingeteilten) bzw. eines Umzugs (Busplatz oder Selbstanreise)
    if (k === 'eins') {
      const e = await db.collection('einsaetze').doc(id).get(); if (!e.exists) return null;
      const x = e.data(); let L;
      if (x.planPub && x.plan) L = [].concat(...Object.values(x.plan).map(v => Array.isArray(v) ? v : []));
      else L = (await db.collection('einsatzMeld').where('eid', '==', id).get()).docs.map(d => d.data()).filter(m => m.s && Object.keys(m.s).length).map(m => m.uid);
      return { title: x.title || 'Einsatz', date: x.date || '', uids: [...new Set(L)] };
    }
    if (k === 'umz') {
      const e = await db.collection('umzuege').doc(id).get(); if (!e.exists) return null;
      const [b, s] = await Promise.all([db.collection('umzBus').where('eid', '==', id).get(), db.collection('umzSelf').where('eid', '==', id).get()]);
      return { title: e.data().title || 'Umzug', date: e.data().date || '', uids: [...new Set(b.docs.concat(s.docs).map(d => d.data().uid).filter(u => !String(u).startsWith('g_')))] };
    }
    return null;
  }
  const chatUsers = async uids => { const ok = []; for (let i = 0; i < uids.length; i += 30) { const s = await db.collection('users').where(require('firebase-admin/firestore').FieldPath.documentId(), 'in', uids.slice(i, i + 30)).get(); s.docs.forEach(d => { if (okUser(d.data()) || SUPER_UIDS.includes(d.id)) ok.push(d.id); }); } return ok; };
  ex.chatAdm = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5, memory: '512MiB', timeoutSeconds: 540 }, async (req, res) => {
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const tok = String(req.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      let who; try { who = await require('firebase-admin/auth').getAuth().verifyIdToken(tok); } catch (e) { return res.status(401).json({ error: 'Nicht angemeldet' }); }
      const me = who.uid, sup = SUPER_UIDS.includes(me);
      const [us, cfg] = await Promise.all([db.collection('users').doc(me).get(), db.collection('chatcfg').doc('main').get()]);
      const u = us.exists ? us.data() : null;
      if (!sup && !okUser(u)) return res.status(403).json({ error: 'Kein Zugang' });
      const mod = sup || ((cfg.exists && cfg.data().admins) || []).includes(me);
      let b = req.body; if (typeof b === 'string') { try { b = JSON.parse(b); } catch (e) { b = {}; } } b = b || {};
      const op = String(b.op || '');
      const today = new Date(Date.now() + 3600000).toISOString().slice(0, 10);
      if (op === 'terms') {
        if (!mod) return res.status(403).json({ error: 'Nur Moderatoren' });
        const [es, us2, gs] = await Promise.all([db.collection('einsaetze').where('date', '>=', today).get(), db.collection('umzuege').where('date', '>=', today).get(), db.collection('chats').where('type', '==', 'group').get()]);
        const have = {}; gs.docs.forEach(d => { const s = d.data().src; if (s) have[s.k + ':' + s.id] = d.id; });
        const L = es.docs.map(d => ({ k: 'eins', id: d.id, title: d.data().title || 'Einsatz', date: d.data().date || '' })).concat(us2.docs.map(d => ({ k: 'umz', id: d.id, title: d.data().title || 'Umzug', date: d.data().date || '' })))
          .sort((x, y) => x.date.localeCompare(y.date)).slice(0, 60);
        for (const x of L) { const p = await termPeople(x.k, x.id); x.n = p ? (await chatUsers(p.uids)).length : 0; x.cid = have[x.k + ':' + x.id] || ''; }
        return res.json({ terms: L });
      }
      if (op === 'termGroup') {
        if (!mod) return res.status(403).json({ error: 'Nur Moderatoren' });
        const k = String(b.k || ''), id = String(b.id || '').slice(0, 80), p = await termPeople(k, id);
        if (!p) return res.status(404).json({ error: 'Termin nicht gefunden' });
        const ok = await chatUsers(p.uids);
        const g = (await db.collection('chats').where('type', '==', 'group').where('src.id', '==', id).get()).docs.find(d => d.data().src.k === k);
        if (g) { // vorhandene Gruppe: neue Angemeldete hinzufügen
          const add = ok.filter(x => !(g.data().members || []).includes(x));
          if (add.length) await g.ref.update({ members: FieldValue.arrayUnion(...add) });
          return res.json({ cid: g.id, added: add.length, n: (g.data().members || []).length + add.length });
        }
        const name = cut(String(b.name || '') || p.title, 80) || 'Termin';
        const cid = 'grp_' + crypto.randomBytes(8).toString('hex');
        const members = [...new Set([me].concat(ok))];
        await db.collection('chats').doc(cid).set({ type: 'group', name, members, admins: [me], t: Date.now(), by: me, src: { k, id, date: p.date } });
        return res.json({ cid, added: members.length - 1, n: members.length });
      }
      if (op === 'groups') {
        if (!mod) return res.status(403).json({ error: 'Nur Moderatoren' });
        const gs = await db.collection('chats').where('type', '==', 'group').get();
        return res.json({ groups: gs.docs.map(d => ({ id: d.id, name: d.data().name || '', n: (d.data().members || []).length, keep: d.data().keep || 0, src: !!d.data().src })).sort((x, y) => x.name.localeCompare(y.name, 'de')) });
      }
      // Alle Chats leeren oder löschen (nur Super-Admin; Inhalte sieht er dabei nicht, nur die Anzahl)
      if (op === 'wipeInfo' || op === 'wipe') {
        if (!sup) return res.status(403).json({ error: 'Nur für den Super-Admin' });
        if (op === 'wipeInfo') { const L = await wipeList(['dm', 'group', 'chan']), n = { dm: 0, group: 0, chan: 0 }; L.forEach(x => { if (x.ex) n[x.k]++; }); return res.json({ n }); }
        const kinds = (Array.isArray(b.kinds) ? b.kinds : []).filter(k => ['dm', 'group', 'chan'].includes(k));
        if (!kinds.length || !['clear', 'delete'].includes(b.mode) || b.confirm !== 'LÖSCHEN') return res.status(400).json({ error: 'Ungültig' });
        const r = await wipe(kinds, b.mode, { by: me, name: cut((u && u.name) || 'Super-Admin', 40) });
        console.log('Chats ' + b.mode, kinds.join(','), JSON.stringify(r), me);
        return r.bad ? res.status(500).json({ error: r.bad + ' Chats konnten nicht verarbeitet werden – bitte noch einmal starten' }) : res.json(Object.assign({ ok: true }, r));
      }
      if (op === 'dmKeep') {
        if (!sup) return res.status(403).json({ error: 'Nur für den Super-Admin' });
        const v = b.keep; if (!KEEPS.includes(v)) return res.status(400).json({ error: 'Ungültig' });
        await db.collection('chatcfg').doc('main').set({ dmKeep: v ? v : FieldValue.delete(), dmKeepT: Date.now() }, { merge: true });
        if (!v) return res.json({ ok: true, n: 0 });
        // bestehende Vereinbarungen enden jetzt, offene Vorschläge fallen weg
        const now = Date.now(), [e, q] = await Promise.all([db.collection('chats').where('eph.d', '>', 0).get(), db.collection('chats').where('ephAsk.t', '>', 0).get()]), up = {};
        e.docs.forEach(d => { if (!d.data().eph.to) up[d.id] = { 'eph.to': now }; }); q.docs.forEach(d => { up[d.id] = Object.assign(up[d.id] || {}, { ephAsk: FieldValue.delete() }); });
        const ids = Object.keys(up); for (let i = 0; i < ids.length; i += 400) { const w = db.batch(); ids.slice(i, i + 400).forEach(id => w.update(db.collection('chats').doc(id), up[id])); await w.commit(); }
        return res.json(Object.assign({ ok: true }, await purgeDm(v)));
      }
      // Einladungslink einer Gruppe: chatInv/{Kennung} = { cid, by, t }. Beitreten kann, wer für We(x) Chat freigegeben ist
      if (op === 'invInfo' || op === 'join') {
        const k = String(b.k || ''); if (!/^[a-f0-9]{24}$/.test(k)) return res.status(400).json({ error: 'Der Einladungslink ist ungültig' });
        const iv = await db.collection('chatInv').doc(k).get(), gone = () => res.status(404).json({ error: 'Der Einladungslink gilt nicht mehr' }); if (!iv.exists) return gone();
        const g = db.collection('chats').doc(iv.data().cid);
        const r = await db.runTransaction(async tr => {
          const s = await tr.get(g), x = s.exists ? s.data() : null; if (!x || x.type !== 'group') return null;
          const n = (x.members || []).length, o = { cid: g.id, name: x.name || 'Gruppe', desc: x.desc || '', n, in: (x.members || []).includes(me) };
          if (op === 'join' && !o.in) {
            if (n >= 300) return { full: true };
            tr.update(g, { members: FieldValue.arrayUnion(me) });
            tr.set(g.collection('msgs').doc(), { by: me, name: cut((u && u.name) || 'Jemand', 40), t: FieldValue.serverTimestamp(), kind: 'sys', text: 'ist über den Einladungslink beigetreten.' });
            o.n++; o.joined = true;
          }
          return o;
        });
        if (!r) { await iv.ref.delete(); return gone(); }
        return r.full ? res.status(409).json({ error: 'Die Gruppe ist voll (300 Mitglieder)' }) : res.json(r);
      }
      const cid = String(b.cid || '').slice(0, 80), ref = cid ? db.collection('chats').doc(cid) : null, cs = ref ? await ref.get() : null, c = cs && cs.exists ? cs.data() : null;
      if (op === 'keep') {
        if (!mod) return res.status(403).json({ error: 'Nur Moderatoren' });
        const v = +b.keep; if (!c || !['group', 'chan', 'ann'].includes(c.type) || !KEEPS.includes(v)) return res.status(400).json({ error: 'Ungültig' });
        await ref.update({ keep: v ? v : FieldValue.delete(), keepBy: me, keepT: Date.now() });
        return res.json({ ok: true });
      }
      if (op === 'inv') { // act: get (anlegen, falls keiner da), new (alter gilt nicht mehr), off, show (nur nachsehen)
        if (!c || c.type !== 'group' || !(c.members || []).includes(me) || !((c.admins || []).includes(me) || sup)) return res.status(403).json({ error: 'Nur für Gruppen-Admins' });
        const L = (await db.collection('chatInv').where('cid', '==', cid).get()).docs, act = String(b.act || 'show');
        if (act === 'show' || (act === 'get' && L.length)) return res.json({ k: L.length ? L[0].id : '' });
        await Promise.all(L.map(d => d.ref.delete())); if (act === 'off') return res.json({ k: '' });
        const k = crypto.randomBytes(12).toString('hex'); await db.collection('chatInv').doc(k).set({ cid, by: me, t: Date.now() });
        return res.json({ k });
      }
      if (op === 'grpAdm') { // Gruppe ohne Admin: ein Mitglied übernimmt
        if (!c || c.type !== 'group' || !(c.members || []).includes(me)) return res.status(403).json({ error: 'Nicht erlaubt' });
        const ok = await db.runTransaction(async tr => { const x = (await tr.get(ref)).data(); if (!x || !(x.members || []).includes(me) || (x.admins || []).some(a => x.members.includes(a))) return false; tr.update(ref, { admins: [me] }); return true; });
        return ok ? res.json({ ok: true }) : res.status(409).json({ error: 'Die Gruppe hat schon einen Admin' });
      }
      if (op === 'clear') {
        // für alle leeren: Gruppe (Gruppen-Admin oder Moderator), Kanal/Ankündigungen (Moderator)
        if (!c) return res.status(404).json({ error: 'Chat nicht gefunden' });
        const can = c.type === 'group' ? (mod || (c.admins || []).includes(me)) : ['chan', 'ann'].includes(c.type) ? mod : false;
        if (!can) return res.status(403).json({ error: 'Nicht erlaubt' });
        const now = Date.now(), gone = await delChatMsgs(cid, now + 1000, 0);
        await ref.update({ last: { t: FieldValue.serverTimestamp(), by: me, name: cut((u && u.name) || 'Moderator', 40), text: '', kind: 'clr', mid: '' }, pin: FieldValue.delete(), clrAll: now });
        return res.json({ ok: true, n: gone.size });
      }
      res.status(400).json({ error: 'Unbekannt' });
    } catch (e) { console.error('chatAdm', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
  });
  ex._test = { note, recipients, pushTo, schedOne, sig, meta, safeUrl, termPeople, delChatMsgs, wipeList, wipe, flNext, flame, purgeExp };
  return ex;
};
