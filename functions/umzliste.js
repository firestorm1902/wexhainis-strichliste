/* WexUmzug: Teilnehmerliste einlesen (Umzug-Admins). Lesen und Zuordnen passiert in der App, hier nur Namen liefern und eintragen.
   umzListe (POST, angemeldet als Umzug-Admin oder Super-Admin):
     op names:  uid → voller Name. Sonst keine Mitgliedsdaten: Umzug-Admins dürfen users nicht lesen.
     op add:    { eid, list: [{ uid | name, k: 'bus' | 'self' | '' }] } trägt ein. Ohne Konto: uid = g_<Kennung aus dem Namen>, damit dieselbe Person
                bei jedem Umzug dieselbe Kennung hat. k '' = Anreise offen (umzSelf mit open: true). Wer schon selbst gewählt hat, wird nie geändert.
     op fam:    { eid, who: uid | 'kid:Name', k: 'bus' | 'self' | 'out' | 'offer' | 'unoffer' } für jedes Mitglied: Kinder ohne Konto (famkids, uid = k_<Kennung>, par = Elternteil)
                und Familienmitglieder, für die man bezahlt (fam mit st ok). Was jemand selbst gewählt hat, ändert die Familie nie.
     op wait / unwait: { eid, who: 'me' | uid | 'kid:Name' } Warteliste (warteliste.js): anstellen (ist doch ein Platz frei, gibt es ihn sofort) und austragen.
                Austragen dürfen auch Umzug-Admins (who = uid aus der Liste). Antwort wait: { pos } oder { bus: true }.
     op guests: Namen ohne Konto von eingelesenen Listen → { l: [{ uid, name, eid }] } für „Kind ohne Konto“. Wie das Zuordnen fürs eigene Kind
                auch für Erwachsene nur mit Getränke-Zugang (ohne WexUmzug), damit später alles schon passt.
     op assign: { g, uid } hängt alle Einträge einer Person ohne Konto an ihr Konto; { g, par, kid } an ein Kind ohne Konto (famkids) von par. Mitglieder nur für die eigene Familie, der Super-Admin für alle.
                neu: true = das Kind wurde gerade erst eingetragen (geht beim Rückgängigmachen wieder aus der Familie).
     op rename: { g, name } oder { g, to } (nur Super-Admin): Name ohne Konto ändern bzw. mit einem anderen Namen ohne Konto zusammenführen. Weil die Kennung aus dem Namen
                entsteht, zieht alles auf die neue Kennung um (wie assign, mit umzUndo). Stehen beide beim selben Umzug, gilt der Eintrag des Ziels, außer dort ist die Anreise noch offen.
     op undo:   { id } macht eine Zuordnung rückgängig (nur Super-Admin). Grundlage: umzUndo/{id} = { g, was, uid (neue Kennung), acc (Konto), pn, par?, kid?, neu?, t, by,
                ev: [Einträge je Umzug], ck: [Check-ins], sc, pa: JSON [[id, Name]] }, bleibt 30 Tage (UNDO_DAYS, aufgeräumt in backup.js). Was sich seitdem geändert hat, bleibt und steht in miss. */
const { onRequest } = require('firebase-functions/v2/https');
const { FieldValue: LEER } = require('firebase-admin/firestore');
const crypto = require('crypto');
const { untilOf } = require('./warteliste');
const norm = n => String(n || '').toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z]+/g, ' ').trim();
const guestId = n => 'g_' + crypto.createHash('sha256').update(norm(n)).digest('hex').slice(0, 16);
const guestName = n => { n = String(n || '').replace(/\s+/g, ' ').trim(); return /^[\p{L}][\p{L}\p{M}'’. -]{1,58}$/u.test(n) && norm(n) ? n : ''; };
const kidId = (par, n) => 'k_' + crypto.createHash('sha256').update(par + '|' + norm(n)).digest('hex').slice(0, 16);
const G_ID = /^g_[0-9a-f]{16}$/;
const there = u => !!u && !u.pending && !u.deleted && !!u.name;
const bad = (m, c = 400) => Object.assign(new Error(m), { http: c });

async function add(db, by, eid, list) {
  if (typeof eid !== 'string' || !/^[\w-]{1,80}$/.test(eid)) throw bad('Termin fehlt');
  if (!Array.isArray(list) || !list.length || list.length > 120) throw bad('Liste leer oder zu lang (höchstens 120 Personen)');
  const col = c => db.collection(c), L = new Map();
  list.forEach(x => { const uid = x && typeof x.uid === 'string' && /^[\w-]{1,128}$/.test(x.uid) && !/^[gk]_/.test(x.uid) ? x.uid : '', name = uid ? '' : guestName(x && x.name); if (!uid && !name) throw bad('Ungültiger Name in der Liste'); const id = uid || guestId(name); if (!L.has(id)) L.set(id, { uid: id, name, k: ['bus', 'self'].includes(x.k) ? x.k : '' }); });
  return db.runTransaction(async tx => {
    const ids = [...L.values()].filter(x => !x.name).map(x => x.uid), q = c => tx.get(col(c).where('eid', '==', eid));
    const [ev, seats, buses, selfs, nos] = await Promise.all([tx.get(col('umzuege').doc(eid)), q('umzSeat'), q('umzBus'), q('umzSelf'), q('umzNo')]), us = ids.length ? await tx.getAll(...ids.map(i => col('users').doc(i))) : [];
    if (!ev.exists) throw bad('Den Termin gibt es nicht mehr', 404);
    const e = ev.data(), U = {}, taken = new Set(seats.docs.map(d => d.data().n)), inBus = new Set(buses.docs.map(d => d.data().uid).concat(seats.docs.map(d => d.data().uid))), own = {}, no = new Set(nos.docs.map(d => d.data().uid)), t = Date.now();
    us.forEach(d => { if (there(d.data())) U[d.id] = d.data().name; }); selfs.docs.forEach(d => { own[d.data().uid] = d.data(); });
    const out = { bus: 0, self: 0, open: 0, full: 0, had: 0, gone: 0 }; let n = 1;
    L.forEach(x => {
      const name = x.name || U[x.uid]; if (!name) { out.gone++; return; }
      const cur = own[x.uid]; if (inBus.has(x.uid) || (cur && (!cur.open || !x.k))) { out.had++; return; }
      const id = eid + '_' + x.uid; let k = x.k;
      if (k === 'bus') { while (taken.has(n)) n++; if (e.bus !== true || n > (e.cap || 0)) { k = ''; out.full++; if (cur) return; } }
      if (k === 'bus') { tx.set(col('umzSeat').doc(eid + '_' + n), { eid, n, uid: x.uid, name, t, offer: false, by }); tx.set(col('umzBus').doc(id), { eid, uid: x.uid, n }); taken.add(n); if (cur) tx.delete(col('umzSelf').doc(id)); out.bus++; }
      else { tx.set(col('umzSelf').doc(id), Object.assign({ eid, uid: x.uid, name, t, by }, k ? {} : { open: true })); if (k) out.self++; else if (x.k !== 'bus') out.open++; }
      if (no.has(x.uid)) tx.delete(col('umzNo').doc(id));
    });
    return out;
  });
}
async function fam(db, me, eid, who, k, stop) {
  if (typeof eid !== 'string' || !/^[\w-]{1,80}$/.test(eid) || typeof who !== 'string' || !['bus', 'self', 'out', 'offer', 'unoffer'].includes(k)) throw bad('Ungültige Anfrage');
  const col = c => db.collection(c), kid = who.startsWith('kid:') ? who.slice(4).trim() : '', uid = kid ? kidId(me, kid) : who; if (!kid && (!/^[\w-]{1,128}$/.test(uid) || uid === me)) throw bad('Ungültige Person');
  return db.runTransaction(async tx => {
    const id = eid + '_' + uid, q = c => tx.get(col(c).where('eid', '==', eid)), one = (c, i) => tx.get(col(c).doc(i));
    const [ev, seats, self, no, rel, u, my, gu, wl] = await Promise.all([one('umzuege', eid), q('umzSeat'), one('umzSelf', id), one('umzNo', id), kid ? one('famkids', me) : one('fam', uid), kid ? null : one('users', uid), one('users', me), kid ? q('umzSelf') : null, one('umzWait', eid)]);
    if (!ev.exists) throw bad('Den Termin gibt es nicht mehr', 404);
    const e = ev.data(), S = seats.docs.map(d => Object.assign({ ref: d.ref }, d.data())), t = Date.now(), pn = (my.data() || {}).name || ''; let st = S.find(s => s.uid === uid), se = self.exists ? self.data() : null;
    if (e.date < new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })) throw bad('Der Termin ist vorbei');
    const mine = x => kid || (x.by === me && (!x.prev || x.wl === x.t)); if ((st && !mine(st)) || (se && !mine(se) && !se.open)) throw bad('Hat sich schon selbst angemeldet');
    if (k === 'offer' || k === 'unoffer') { if (!kid || !st) throw bad('Kein Busplatz'); tx.update(st.ref, { offer: k === 'offer', offT: k === 'offer' ? t : null }); return { ok: 1 }; }
    if (e.closed) throw bad('Die Anmeldung ist geschlossen');
    const busRef = col('umzBus').doc(id), selfRef = col('umzSelf').doc(id), drop = () => { if (st) { tx.delete(st.ref); tx.delete(busRef); } if (se) tx.delete(selfRef); };
    if (k === 'out') { drop(); return { ok: 1 }; }
    const okRel = kid ? rel.exists && (rel.data().k || []).includes(kid) && !(my.data() || {}).minor : rel.exists && rel.data().st === 'ok' && rel.data().payer === me && there(u.data()) && !u.data().blocked;
    if (!okRel) throw bad(kid ? 'Das Kind steht nicht in deiner Familie' : 'Die Person gehört nicht zu deiner Familie', 403);
    if (no.exists) throw bad('Hat für diesen Termin abgesagt');
    // Kind stand schon ohne Konto auf einer eingelesenen Liste: Eintrag (und Busplatz) übernehmen statt doppelt zählen
    let g = null; if (kid && !st && !se) { const last = norm(pn).split(' ').pop(), want = [norm(kid), norm(kid) + ' ' + last], is = x => String(x.uid).startsWith('g_') && want.includes(norm(x.name)); g = S.find(is) || null; const d = !g && gu.docs.find(x => is(x.data())); if (d) tx.delete(d.ref); }
    const base = kid ? { eid, uid, name: kid, t, by: me, par: me, pn } : { eid, uid, name: u.data().name, t, by: me };
    if (k === 'self') { if (st || !se || se.open) { if (st) { tx.delete(st.ref); tx.delete(busRef); } if (g) { tx.delete(g.ref); tx.delete(col('umzBus').doc(eid + '_' + g.uid)); } tx.set(selfRef, base); } return { ok: 1 }; }
    if (e.bus !== true) throw bad('Für diesen Termin fährt kein Bus'); if (st) return { ok: 1 };
    let n = g ? g.n : 1; if (!g) { if (wl.exists && (wl.data().l || []).length && t < untilOf(e.date)) throw bad('Es gibt eine Warteliste. Bitte dort eintragen'); const taken = new Set(S.map(s => s.n)); while (taken.has(n)) n++; if (n > (e.cap || 0)) throw bad('Der Bus ist voll'); }
    if (g) tx.delete(col('umzBus').doc(eid + '_' + g.uid));
    tx.set(col('umzSeat').doc(eid + '_' + n), Object.assign({ n, offer: false }, base, typeof stop === 'string' && (e.stops || []).includes(stop) ? { stop } : {})); tx.set(busRef, { eid, uid, n }); if (se) tx.delete(selfRef);
    return { ok: 1 };
  });
}
// Warteliste: prüft in der Transaktion von warteliste.js (fill), wer sich anstellen darf
async function wait(db, W, me, eid, who) {
  if (typeof eid !== 'string' || !/^[\w-]{1,80}$/.test(eid) || typeof who !== 'string') throw bad('Ungültige Anfrage');
  const col = c => db.collection(c), kid = who.startsWith('kid:') ? who.slice(4).trim() : '', self = who === 'me', uid = self ? me : kid ? kidId(me, kid) : who; if (!kid && !/^[\w-]{1,128}$/.test(uid)) throw bad('Ungültige Person');
  const [my, u] = await Promise.all([col('users').doc(me).get(), self || kid ? null : col('users').doc(uid).get()]), m = my.data() || {}, t = Date.now();
  const plus = Object.assign({ uid, name: kid || (self ? m.name : (u.data() || {}).name) || '', t, by: me }, kid ? { par: me, pn: m.name || '' } : {}); if (!plus.name) throw bad('Ungültige Person'); let seat = false;
  const r = await W.go(eid, { plus, inTx: async (tx, { e, S, L, until }) => {
    const [no, rel, gu] = await Promise.all([tx.get(col('umzNo').doc(eid + '_' + uid)), self ? null : tx.get(col(kid ? 'famkids' : 'fam').doc(kid ? me : uid)), kid ? tx.get(col('umzSelf').where('eid', '==', eid)) : null]);
    if (e.bus !== true) throw bad('Für diesen Termin fährt kein Bus'); if (S.some(s => s.uid === uid)) throw bad(self ? 'Du hast schon einen Busplatz' : 'Hat schon einen Busplatz');
    if (t >= until) throw bad('Die Warteliste ist beendet. Schau in die Tauschbörse');
    if (e.closed && S.length < (e.cap || 0) && !L.length) throw bad('Die Anmeldung ist geschlossen'); if (L.length >= 150) throw bad('Die Warteliste ist voll');
    if (!self) {
      const ok = kid ? rel.exists && (rel.data().k || []).includes(kid) && !m.minor : rel.exists && rel.data().st === 'ok' && rel.data().payer === me && there(u.data()) && !u.data().blocked;
      if (!ok) throw bad(kid ? 'Das Kind steht nicht in deiner Familie' : 'Die Person gehört nicht zu deiner Familie', 403); if (no.exists) throw bad('Hat für diesen Termin abgesagt');
    }
    if (kid) { const want = [norm(kid), norm(kid) + ' ' + norm(m.name).split(' ').pop()], is = x => String(x.uid).startsWith('g_') && want.includes(norm(x.name)); if (S.some(is)) { seat = true; throw bad('Platz vorhanden'); } const d = gu.docs.find(x => is(x.data())); if (d) plus.g = d.id; }
    return { no: no.exists ? no.ref : null };
  } }).catch(e => { if (seat) return null; throw e; });
  if (!r) { await fam(db, me, eid, who, 'bus'); return { bus: true }; }   // stand schon mit Busplatz auf einer eingelesenen Liste
  if (r.gone) throw bad('Den Termin gibt es nicht mehr', 404);
  return r.moved.some(x => x.uid === uid) ? { bus: true } : { pos: r.pos };
}
async function unwait(db, W, me, eid, who, adm) {
  if (typeof eid !== 'string' || !/^[\w-]{1,80}$/.test(eid) || typeof who !== 'string') throw bad('Ungültige Anfrage');
  const uid = who === 'me' ? me : who.startsWith('kid:') ? kidId(me, who.slice(4).trim()) : who;
  await W.go(eid, { minus: uid, inTx: async (tx, { L }) => { const x = L.find(y => y.uid === uid); if (x && !adm && uid !== me && x.par !== me && x.by !== me) throw bad('Nur für Umzug-Admins', 403); } });
  return { ok: 1 };
}
// Bus-Check-in: Personen ohne Konto = Namen aus eingelesenen Listen und Kinder ohne Konto
async function busPers(db) {
  const q = c => db.collection(c).where('uid', '>=', 'g_').where('uid', '<', 'g`').select('uid', 'name').get(), [a, b, k] = await Promise.all([q('umzSeat'), q('umzSelf'), db.collection('famkids').get()]), o = {};
  a.docs.concat(b.docs).forEach(d => { const x = d.data(); o[x.uid] = { uid: x.uid, name: String(x.name || '') }; });
  const par = k.docs.filter(d => (d.data().k || []).length), us = par.length ? await db.getAll(...par.map(d => db.collection('users').doc(d.id))) : [];
  par.forEach((d, i) => { const u = us[i].data(); if (there(u)) d.data().k.forEach(n => { const id = kidId(d.id, n); o[id] = { uid: id, name: n, par: d.id, pn: String(u.name || '') }; }); });
  return Object.values(o).filter(x => x.name);
}
async function gZuordnen(db, g, uid, par, kid, by = '', neu = false, gn = '') {   // gn: Ziel ist selbst ein Name ohne Konto
  if (kid) { if (typeof kid !== 'string' || typeof par !== 'string' || !/^[\w-]{1,128}$/.test(par) || /^[gk]_/.test(par)) throw bad('Ungültige Zuordnung'); uid = kidId(par, kid); }
  if (!/^g_[0-9a-f]{16}$/.test(g || '') || typeof uid !== 'string' || !/^[\w-]{1,128}$/.test(uid) || (gn ? !G_ID.test(uid) || uid === g : !kid && /^[gk]_/.test(uid))) throw bad('Ungültige Zuordnung');
  const col = c => db.collection(c), uRef = col('umzUndo').doc();
  return db.runTransaction(async tx => {
    const q = (c, u) => tx.get(col(c).where('uid', '==', u)), [u, fk, seats, selfs, mSeat, mSelf, mNo] = await Promise.all([gn ? { data: () => ({ name: gn }) } : tx.get(col('users').doc(kid ? par : uid)), kid ? tx.get(col('famkids').doc(par)) : null, q('umzSeat', g), q('umzSelf', g), q('umzSeat', uid), q('umzSelf', uid), q('umzNo', uid)]);
    if (!there(u.data())) throw bad('Das Konto gibt es nicht mehr', 404);
    if (kid && u.data().minor) throw bad('Kinder ohne Konto tragen nur Erwachsene ein', 403);
    if (kid && !((fk.data() || {}).k || []).includes(kid)) throw bad('Das Kind steht nicht in der Familie');
    const name = kid || u.data().name, who = kid ? { uid, name, by: par, par, pn: u.data().name } : { uid, name }, bus = new Set(mSeat.docs.map(d => d.data().eid)), self = {}, no = new Set(mNo.docs.map(d => d.data().eid)); mSelf.docs.forEach(d => { self[d.data().eid] = d.data(); }); let n = 0;
    const ev = [], noOf = eid => { const d = mNo.docs.find(x => x.data().eid === eid); return d ? d.data() : null; };
    const free = eid => { if (no.has(eid)) tx.delete(col('umzNo').doc(eid + '_' + uid)); };
    seats.docs.forEach(d => { const x = d.data(), s = self[x.eid]; tx.delete(col('umzBus').doc(x.eid + '_' + g)); n++;
      if (bus.has(x.eid) || (s && !s.open)) { tx.delete(d.ref); ev.push({ eid: x.eid, b: x, del: true }); return; }   // hat sich schon selbst angemeldet: das gilt
      ev.push({ eid: x.eid, b: x, self: s || null, no: noOf(x.eid) });
      tx.update(d.ref, who); tx.set(col('umzBus').doc(x.eid + '_' + uid), { eid: x.eid, uid, n: x.n }); if (s) tx.delete(col('umzSelf').doc(x.eid + '_' + uid)); free(x.eid); });
    selfs.docs.forEach(d => { const x = d.data(); tx.delete(d.ref); n++;
      if (gn && !x.open && !bus.has(x.eid) && (self[x.eid] || {}).open) { ev.push({ eid: x.eid, b: x, self: self[x.eid], no: null }); tx.set(col('umzSelf').doc(x.eid + '_' + uid), Object.assign({}, x, who)); return; }   // Ziel war noch offen: die Angabe übernehmen
      if (bus.has(x.eid) || self[x.eid]) { ev.push({ eid: x.eid, b: x, del: true }); return; } ev.push({ eid: x.eid, b: x, self: null, no: noOf(x.eid) }); tx.set(col('umzSelf').doc(x.eid + '_' + uid), Object.assign({}, x, who)); free(x.eid); });
    const x = (seats.docs[0] || selfs.docs[0]), was = x ? String(x.data().name || '') : '';
    tx.set(uRef, Object.assign({ g, was, uid, acc: kid ? par : uid, pn: String(u.data().name || ''), t: Date.now(), by, ev, ck: [], sc: '[]', pa: '[]' }, kid ? { par, kid, neu: neu === true } : {}));
    return { n, was, pn: u.data().name, undo: uRef };
  });
}
// Bus-Check-ins ziehen mit um, wenn aus einem Namen ohne Konto ein Konto oder Kind wird
async function busUmzug(db, g, uid, name, undo) {
  const C = db.collection('checkins'), [x, y] = await Promise.all([C.where('uid', '==', g).get(), C.where('uid', '==', uid).get()]), da = y.docs.map(d => d.data().day), wb = db.batch();
  if (x.size && undo) wb.update(undo, { ck: x.docs.map(d => ({ b: d.data(), del: da.includes(d.data().day) })) });
  x.docs.forEach(d => { const v = d.data(); wb.delete(d.ref); if (!da.includes(v.day)) wb.set(C.doc(v.day + '_' + uid), { ...v, uid, name }); }); if (x.size) await wb.commit();
}
// Nachgetragene Getränke und Zahlungen ziehen ebenso um (Kind: auf das Elternkonto). Die Tage werden neu gezählt, weil Buchungen ohne Konto nicht in der Bestenliste stehen
async function geldUmzug(db, g, uid, name, kid, undo) {
  const q = c => db.collection(c).where('uid', '==', g).get(), [s, p] = await Promise.all([q('scans'), q('pays')]), nm = String(name || '').slice(0, 40), dirty = {};
  if (undo && (s.size || p.size)) await undo.update({ sc: JSON.stringify(s.docs.map(d => [d.id, d.data().who || ''])), pa: JSON.stringify(p.docs.map(d => [d.id, d.data().name || ''])) });   // vor dem Umhängen merken
  const w = db.bulkWriter();
  s.docs.forEach(d => { dirty[d.data().day] = Date.now(); w.update(d.ref, Object.assign({ uid, who: nm }, kid ? { kid } : {})); });
  p.docs.forEach(d => w.update(d.ref, { uid, name: nm }));
  if (s.size) w.set(db.collection('meta').doc('state'), { dirty }, { merge: true });
  await w.close();
}
// Name ohne Konto ändern oder mit einem anderen zusammenführen. → { n, was, name, uid }
async function umbenennen(db, g, name, to, by) {
  if (!G_ID.test(g || '')) throw bad('Ungültige Anfrage'); const q = (c, u) => db.collection(c).where('uid', '==', u), nameOf = { umzSeat: 'name', umzSelf: 'name', checkins: 'name', scans: 'who', pays: 'name' }, C = Object.keys(nameOf);
  let gn, uid;
  if (to) { if (!G_ID.test(to) || to === g) throw bad('Ungültige Anfrage'); uid = to; for (const c of C) { const d = (await q(c, to).limit(1).get()).docs[0]; if (d) { gn = String(d.data()[nameOf[c]] || ''); if (gn) break; } } if (!gn) throw bad('Diesen Namen gibt es nicht mehr', 404); }
  else { gn = guestName(name); if (!gn) throw bad('Bitte einen gültigen Namen eingeben'); uid = guestId(gn); }
  const S = await Promise.all(C.map(c => q(c, g).get())); if (S.every(s => s.empty)) throw bad('Diesen Namen gibt es nicht mehr', 404);
  if (uid === g) {   // gleiche Kennung (nur Schreibweise, z. B. ö statt oe): überall den Text ersetzen
    const w = db.bulkWriter(); S.forEach((s, i) => s.docs.forEach(d => w.update(d.ref, { [nameOf[C[i]]]: C[i] === 'scans' || C[i] === 'pays' ? gn.slice(0, 40) : gn }))); await w.close(); return { n: S[0].size + S[1].size, name: gn, uid };
  }
  const r = await gZuordnen(db, g, uid, '', '', by, false, gn); await busUmzug(db, g, uid, gn, r.undo); await geldUmzug(db, g, uid, gn, '', r.undo); await undoRein(r.undo);
  return { n: r.n, was: r.was, name: gn, uid };
}
// Nach dem Umhängen: leere Merkzettel weg, fehlenden alten Namen ergänzen
async function undoRein(ref) {
  const u = (await ref.get()).data(), S = u && JSON.parse(u.sc), P = u && JSON.parse(u.pa);
  if (u && !u.ev.length && !u.ck.length && !S.length && !P.length) await ref.delete(); else if (u && !u.was) await ref.update({ was: String((S[0] || P[0] || [])[1] || (u.ck[0] || { b: {} }).b.name || '') });
}
// Zuordnung rückgängig machen. Je Umzug eine Transaktion; mehrmals aufrufen schadet nicht (was schon zurück ist, bleibt)
const UNDO_DAYS = 30;
async function undo(db, id) {
  if (typeof id !== 'string' || !/^[\w-]{1,60}$/.test(id)) throw bad('Ungültige Anfrage');
  const col = c => db.collection(c), ref = col('umzUndo').doc(id);
  const r = await db.runTransaction(async tx => { const d = await tx.get(ref), x = d.data(); if (!x || Date.now() - x.t > UNDO_DAYS * 864e5) throw bad('Diese Zuordnung lässt sich nicht mehr rückgängig machen', 404); if (x.run && Date.now() - x.run < 120e3) throw bad('Läuft schon', 409); tx.update(ref, { run: Date.now() }); return x; });
  const g = r.g, uid = r.uid, miss = []; let n = 0;
  for (const o of r.ev || []) {
    const m = await db.runTransaction(async tx => {
      const eid = o.eid, q = c => tx.get(col(c).where('eid', '==', eid)), one = (c, u) => col(c).doc(eid + '_' + u), sG = one('umzSelf', g), sU = one('umzSelf', uid), nU = one('umzNo', uid);
      const [e, seats, a, b] = await Promise.all([tx.get(col('umzuege').doc(eid)), q('umzSeat'), tx.get(sG), tx.get(sU)]); if (!e.exists) return '';
      const E = e.data(), S = seats.docs, my = S.find(d => d.data().uid === uid); if (a.exists || S.some(d => d.data().uid === g)) return '';   // steht schon wieder da
      const back = x => { const y = Object.assign({}, x, { uid: g, name: o.b.name }); ['by', 'par', 'pn'].forEach(k => { if (o.b[k] === undefined) delete y[k]; else y[k] = o.b[k]; }); return y; };
      if (!o.del) {
        if (!my && !b.exists) return 'abgemeldet';
        if (my) { const x = back(my.data()); x.offer = false; delete x.offT; tx.set(my.ref, x); tx.delete(one('umzBus', uid)); tx.set(one('umzBus', g), { eid, uid: g, n: x.n }); if (o.self) tx.set(sU, o.self); }
        else { tx.set(sG, back(b.data())); if (o.self) tx.set(sU, o.self); else tx.delete(sU); }
        if (o.no && !o.self) tx.set(nU, o.no); return '';
      }
      if (o.b.n === undefined) { tx.set(sG, o.b); return ''; }
      if (E.bus === true && o.b.n <= (E.cap || 0) && !S.some(d => d.data().n === o.b.n)) { tx.set(col('umzSeat').doc(eid + '_' + o.b.n), o.b); tx.set(one('umzBus', g), { eid, uid: g, n: o.b.n }); return ''; }
      tx.set(sG, Object.assign({ eid, uid: g, name: o.b.name, t: o.b.t || Date.now(), open: true }, o.b.by ? { by: o.b.by } : {})); return 'platz';
    }); n++;
    if (m) { const e = (await col('umzuege').doc(o.eid).get()).data() || {}; miss.push((e.title || 'Umzug') + (m === 'platz' ? ': Der Busplatz ist inzwischen vergeben, die Anreise ist jetzt offen' : ': inzwischen abgemeldet')); }
  }
  let cm = 0; const C = col('checkins');
  for (const o of r.ck || []) await db.runTransaction(async tx => {
    const G = C.doc(o.b.day + '_' + g), M = C.doc(o.b.day + '_' + uid), [a, b] = await Promise.all([tx.get(G), tx.get(M)]); if (a.exists) return;
    if (o.del) tx.set(G, o.b); else if (b.exists) { tx.set(G, Object.assign({}, b.data(), { uid: g, name: o.b.name })); tx.delete(M); } else cm++;
  });
  if (cm) miss.push(cm + (cm === 1 ? ' Check-in ist' : ' Check-ins sind') + ' inzwischen gelöscht');
  const dirty = {}; let gm = 0;
  for (const [c, L, nk] of [['scans', JSON.parse(r.sc || '[]'), 'who'], ['pays', JSON.parse(r.pa || '[]'), 'name']]) for (let i = 0; i < L.length; i += 200) {
    const T = L.slice(i, i + 200); await db.runTransaction(async tx => {
      const D = await tx.getAll(...T.map(x => col(c).doc(x[0]))); let f = 0; const days = [];
      D.forEach((d, j) => { const v = d.data(); if (v && v.uid === g) return; if (!v || v.uid !== r.acc || (r.kid && c === 'scans' && v.kid !== r.kid)) { f++; return; }
        tx.update(d.ref, Object.assign({ uid: g, [nk]: T[j][1] }, r.kid && c === 'scans' ? { kid: LEER.delete() } : {})); if (v.day) days.push(v.day); });
      return { f, days };
    }).then(x => { gm += x.f; x.days.forEach(d => { dirty[d] = Date.now(); }); });
  }
  if (gm) miss.push(gm + (gm === 1 ? ' Buchung ist' : ' Buchungen sind') + ' inzwischen gelöscht oder geändert');
  if (Object.keys(dirty).length) await col('meta').doc('state').set({ dirty }, { merge: true });
  if (r.kid && r.neu) await db.runTransaction(async tx => { const k = col('famkids').doc(r.par), d = await tx.get(k), L = (d.data() || {}).k || []; if (L.includes(r.kid)) tx.update(k, { k: L.filter(x => x !== r.kid), t: Date.now() }); });
  await ref.delete(); return { n, miss };
}
module.exports = ({ db, REGION, SUPER_UIDS, W, push = async () => {} }) => ({
  umzListe: onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 3 }, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const m = /^Bearer (.+)$/.exec(req.get('Authorization') || ''), tok = m ? await require('firebase-admin/auth').getAuth().verifyIdToken(m[1]).catch(() => null) : null;
      if (!tok) return res.status(401).json({ error: 'Nicht angemeldet' });
      const b = req.body && typeof req.body === 'object' ? req.body : {};
      const own = b.op === 'assign' && !!b.kid, kidOp = own || b.op === 'guests', busOp = b.op === 'buspers', all = kidOp || busOp || ['fam', 'wait', 'unwait'].includes(b.op); let adm = SUPER_UIDS.includes(tok.uid);
      if (!adm) {
        const [u, c] = await Promise.all([db.collection('users').doc(tok.uid).get(), all && b.op !== 'unwait' ? null : db.collection('umzcfg').doc('main').get()]), x = u.data();
        if (!there(x) || x.blocked || (x.umz !== true && !((kidOp || busOp) && !x.slBlock && !x.slGone))) return res.status(403).json({ error: 'Kein Zugang zu WexUmzug' });
        if (busOp && x.role !== 'admin') return res.status(403).json({ error: 'Nur für Admins' });
        if (kidOp && x.minor) return res.status(403).json({ error: 'Kinder ohne Konto tragen nur Erwachsene ein' });
        adm = !!c && ((c.data() || {}).admins || []).includes(tok.uid); if (!all && !adm) return res.status(403).json({ error: 'Nur für Umzug-Admins' });
      }
      if (b.op === 'fam') { const r = await fam(db, tok.uid, b.eid, b.who, b.k, b.stop); if (b.k === 'out' && !(await db.collection('umzWait').doc(b.eid).get().then(x => !x.exists))) await unwait(db, W, tok.uid, b.eid, b.who, false).catch(e => { if (!e.http) throw e; }); return res.json(r); }
      if (b.op === 'wait') return res.json(await wait(db, W, tok.uid, b.eid, b.who));
      if (b.op === 'unwait') return res.json(await unwait(db, W, tok.uid, b.eid, b.who, adm));
      if (b.op === 'names') { const o = {}; (await db.collection('users').select('name', 'pending', 'deleted').get()).docs.forEach(d => { if (there(d.data())) o[d.id] = d.data().name; }); return res.json({ names: o }); }
      if (b.op === 'guests') { const q = c => db.collection(c).where('uid', '>=', 'g_').where('uid', '<', 'g`').select('uid', 'name', 'eid').get(); return res.json({ l: (await Promise.all([q('umzSeat'), q('umzSelf')])).flatMap(s => s.docs.map(d => d.data())) }); }
      if (b.op === 'undo') { if (!SUPER_UIDS.includes(tok.uid)) return res.status(403).json({ error: 'Nur für den Super-Admin' }); return res.json(await undo(db, b.id)); }
      if (b.op === 'rename') { if (!SUPER_UIDS.includes(tok.uid)) return res.status(403).json({ error: 'Nur für den Super-Admin' }); return res.json(await umbenennen(db, b.g, b.name, b.to, tok.uid)); }
      if (busOp) return res.json({ l: await busPers(db) });
      if (b.op === 'add') return res.json(await add(db, tok.uid, b.eid, b.list));
      if (b.op === 'assign') { if (own && b.par !== tok.uid && !SUPER_UIDS.includes(tok.uid)) return res.status(403).json({ error: 'Nur für deine eigene Familie' }); const r = await gZuordnen(db, b.g, b.uid, b.par, b.kid, tok.uid, b.neu === true);
        await busUmzug(db, b.g, b.kid ? kidId(b.par, b.kid) : b.uid, b.kid ? b.kid + ' (Kind von ' + r.pn + ')' : r.pn, r.undo).catch(e => console.warn('Check-in-Umzug', e));
        await geldUmzug(db, b.g, b.kid ? b.par : b.uid, r.pn, b.kid || '', r.undo);
        await undoRein(r.undo);
        // Mitglied übernimmt jemanden von einer Liste: Der Super-Admin schaut, ob es stimmt
        if (own && r.n && !SUPER_UIDS.includes(tok.uid)) await push(SUPER_UIDS, { title: '👪 Kind von Umzugsliste übernommen', body: r.pn + ' hat „' + r.was + '“ als Kind „' + b.kid + '“ eingetragen (' + r.n + (r.n === 1 ? ' Termin' : ' Termine') + '). Stimmt das?', go: 'admin:fam:' + tok.uid, tag: 'kid:' + b.g }).catch(e => console.warn('Kind-Push', e));
        return res.json({ n: r.n }); }
      res.status(400).json({ error: 'Unbekannte Aktion' });
    } catch (e) { if (e && e.http) return res.status(e.http).json({ error: e.message }); console.error('umzListe', e); res.status(500).json({ error: 'Fehlgeschlagen' }); }
  })
});
module.exports._test = { add, assign: gZuordnen, umbenennen, undo, fam, wait, unwait, guestId, kidId, norm };
