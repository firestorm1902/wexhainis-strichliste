/* WexShop (Repo wexhainis-shop): Bestellungen, Shop-Kasse und Rechnungen. Eine Funktion „shopApi“ (POST, angemeldet), { op, … }.
   Alles, was Geld, Bestand oder Nummern ändert, macht nur der Server in einer Transaktion. Die Regeln erlauben Mitgliedern dort nur das Lesen.
   shopcfg/main   { admins }  Shop-Admins, setzt nur der Super-Admin
   shopcfg/shop   Einstellungen: open, closed, info, places [{ id, n, w }], cash, name, addr, iban, bic, bank, days, tax, note
   shopItems/{id} { name, desc, cat, price, vl, vars [{ k, n, p? }], img, on, until, sort, t }   shopImg/{id} große Bilder
   shopStock/{id} { s: { Variante: Anzahl } }  Variante „_“ = ohne Auswahl; fehlt der Eintrag = auf Bestellung (kein Limit)
   shopOrders/{S-JJJJ-0001}  st: neu → ok → ready → done, x = storniert. sum, paid, due (= es ist noch Geld offen), h = Verlauf
   shopPays/{id}  unveränderlich; Rückzahlung = negativer Betrag, Storno über void     shopInv/{SR-JJJJ-0001}  Rechnung (Nummer wie die Bestellung, Storno mit -S), entsteht beim Bestätigen, unveränderlich; entfernen kann sie nur der Super-Admin (op invDel, Merker invd an der Bestellung)
   shopNr/main    laufende Nummern { o: { Jahr: n } } (r = alter Rechnungszähler)                   shopNotes/{Nr.}  interner Kommentar (nie an Mitglieder)
   shopWant/{uid_Artikel_Variante} { uid, i, v, t }  „Bescheid geben, wenn wieder da“: legt das Mitglied an (nur bei Bestand 0), der Server löscht sie beim Benachrichtigen
   Push-Ziele (go): sh:o:Nr. (Mitglied), sh:adm:Nr. (Shop-Admin), sh:i:Artikel (Artikel öffnen) */
const { onRequest } = require('firebase-functions/v2/https');
const { onDocumentWritten } = require('./still');
const err = (http, m) => Object.assign(new Error(m), { http });
const ct = n => Math.round((+n || 0) * 100), eu = c => Math.round(c) / 100;
const fmt = n => (+n || 0).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
const str = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u0009\u000b-\u001f]/g, ' ').trim().slice(0, n);
const there = u => !!u && u.pending !== true && u.deleted !== true && u.blocked !== true;
const dayOf = t => new Date(t).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const okNr = nr => { if (!/^S-\d{4}-\d{4,}$/.test(String(nr || ''))) throw err(400, 'Bestellung fehlt'); return nr; };
const openCt = o => o.st === 'x' ? -ct(o.paid) : ct(o.sum) - ct(o.paid);   // > 0: Mitglied schuldet etwas, < 0: Rückzahlung nötig
const withDue = o => Object.assign(o, { due: openCt(o) !== 0 });

module.exports = ({ db, REGION, SUPER_UIDS, pushTo }) => {
  const col = c => db.collection(c), cfgRef = () => col('shopcfg').doc('shop');
  // Nächste freie Nummer: Zähler und (falls ein altes Backup eingespielt wurde) Prüfung, ob es sie schon gibt
  async function nextNr(tx, kind, pre, coll, now, skip = 0) {
    const ref = col('shopNr').doc('main'), s = await tx.get(ref), d = s.exists ? s.data() : {}, y = dayOf(now).slice(0, 4);
    let n = ((d[kind] || {})[y] || 0) + 1 + skip;
    for (let i = 0; i < 200; i++, n++) { const nr = pre + '-' + y + '-' + String(n).padStart(4, '0'), r = col(coll).doc(nr); if (!(await tx.get(r)).exists) return { nr, year: +y, seq: n, ref: r, save: () => tx.set(ref, { [kind]: { [y]: n } }, { merge: true }) }; }
    throw err(500, 'Keine freie Nummer');
  }
  // Rechnungsnummer = Bestellnummer mit SR (S-2026-0005 → SR-2026-0005), Stornorechnung mit -S. Entfernte oder (aus der Zeit mit eigenem Zähler) schon vergebene Nummern bekommen -2, -3 …
  async function invNr(tx, base, o, now) {
    const weg = (o.invd || []).map(x => x.nr);
    for (let i = 1; i < 60; i++) { const nr = base + (i > 1 ? '-' + i : ''), r = col('shopInv').doc(nr); if (!weg.includes(nr) && !(await tx.get(r)).exists) return { nr, year: +dayOf(now).slice(0, 4), seq: o.seq || 0, ref: r }; }
    throw err(500, 'Keine freie Nummer');
  }
  const srOf = o => 'SR-' + String(o.nr).slice(2);
  const need = async (tx, nr) => { const ref = col('shopOrders').doc(okNr(nr)), s = await tx.get(ref); if (!s.exists) throw err(404, 'Die Bestellung gibt es nicht mehr.'); return { ref, o: s.data() }; };
  const hist = (o, s, who, x) => (o.h || []).concat([Object.assign({ s, t: Date.now(), by: who.uid, n: who.name }, x)]).slice(-60);

  async function order(who, b) {
    const now = Date.now(), L = Array.isArray(b.items) ? b.items : [], key = str(b.key, 40);
    if (!L.length) throw err(400, 'Der Warenkorb ist leer.'); if (L.length > 40) throw err(400, 'Zu viele verschiedene Artikel. Bitte teile die Bestellung auf.');
    if (!/^[\w-]{8,40}$/.test(key)) throw err(400, 'Kennung fehlt');
    return db.runTransaction(async tx => {
      const dup = await tx.get(col('shopOrders').where('uid', '==', who.uid).where('ck', '==', key).limit(1)); if (!dup.empty) return { nr: dup.docs[0].id, dup: true };   // doppelt getippt oder Antwort verloren
      const cs = await tx.get(cfgRef()), c = cs.exists ? cs.data() : {};
      if (c.open === false) throw err(409, 'Der Shop ist gerade geschlossen.');
      const m = new Map(); L.forEach(x => { const id = str(x && x.id, 60), v = str(x && x.v, 30) || '_', q = Math.floor(+(x && x.q)); if (!id || id.includes('/') || !(q > 0 && q <= 50)) throw err(400, 'Ungültige Menge'); const k = id + '|' + v, y = m.get(k); if (y) y.q += q; else m.set(k, { id, v, q }); });
      const lines = [...m.values()], ids = [...new Set(lines.map(x => x.id))];
      const its = {}, st = {};
      for (const id of ids) { const [i, s] = [await tx.get(col('shopItems').doc(id)), await tx.get(col('shopStock').doc(id))]; its[id] = i.exists ? i.data() : null; st[id] = (s.exists && s.data().s) || {}; }
      let sum = 0; const items = [], take = {}, today = dayOf(now);
      for (const x of lines) {
        const it = its[x.id]; if (!it || it.on !== true) throw err(409, 'Ein Artikel im Warenkorb ist nicht mehr im Shop. Bitte prüfe deinen Warenkorb.');
        if (it.until && it.until < today) throw err(409, '„' + it.name + '“ kann nicht mehr bestellt werden (Bestellschluss vorbei).');
        const vars = it.vars || [], v = vars.find(y => y.k === x.v); if (vars.length ? !v : x.v !== '_') throw err(409, 'Die Auswahl bei „' + it.name + '“ gibt es nicht mehr. Bitte prüfe deinen Warenkorb.');
        const left = st[x.id][x.v]; if (typeof left === 'number') { if (left < x.q) throw err(409, left > 0 ? 'Von „' + it.name + (v ? ' (' + v.n + ')' : '') + '“ sind nur noch ' + left + ' da.' : '„' + it.name + (v ? ' (' + v.n + ')' : '') + '“ ist ausverkauft.'); (take[x.id] = take[x.id] || {})[x.v] = left - x.q; }
        const p = ct(v && typeof v.p === 'number' ? v.p : it.price); sum += p * x.q;
        items.push({ id: x.id, v: x.v, name: str(it.name, 80), vn: v ? str(v.n, 30) : '', q: x.q, p: eu(p), st: typeof left === 'number' });
      }
      if (b.expect != null && ct(b.expect) !== sum) throw err(409, 'Ein Preis hat sich geändert. Neue Summe: ' + fmt(eu(sum)) + '. Bitte prüfe deinen Warenkorb.');
      const places = c.places || [], pl = places.find(p => p.id === b.place); if (places.length && !pl) throw err(400, 'Bitte wähle, wo du abholst.');
      const pay = b.pay === 'bank' ? 'bank' : 'bar'; if (sum > 0 && (pay === 'bank' ? !c.iban : c.cash === false && c.iban)) throw err(409, 'Diese Zahlungsart gibt es nicht mehr. Bitte wähle neu.');
      const nr = await nextNr(tx, 'o', 'S', 'shopOrders', now);
      const o = withDue({ nr: nr.nr, year: nr.year, seq: nr.seq, uid: who.uid, name: who.name, items, sum: eu(sum), paid: 0, pay, place: pl ? str(pl.n + (pl.w ? ' · ' + pl.w : ''), 200) : '', note: str(b.note, 300), st: 'neu', t: now, ck: key, h: [{ s: 'neu', t: now, by: who.uid, n: who.name }] });
      nr.save(); tx.create(nr.ref, o); Object.keys(take).forEach(id => tx.set(col('shopStock').doc(id), { s: take[id] }, { merge: true }));
      return { nr: nr.nr, o };
    });
  }

  // Rechnung bzw. Stornorechnung aus der Bestellung. Alle Lesezugriffe müssen vor dem ersten Schreiben fertig sein
  const invRec = (c, o, who, now, nr, x) => Object.assign({ nr: nr.nr, year: nr.year, seq: nr.seq, ord: o.nr, uid: o.uid, name: o.name, items: o.items, sum: o.sum, ot: o.t, t: now, by: who.uid, byName: who.name,
    from: { name: str(c.name, 80), addr: str(c.addr, 300), iban: str(c.iban, 40), bic: str(c.bic, 15), bank: str(c.bank, 60) }, tax: str(c.tax, 400), note: str(c.note, 400), due: c.days > 0 ? dayOf(now + c.days * 864e5) : '' }, x);

  async function cancel(who, b) {
    const why = str(b.why, 200);
    return db.runTransaction(async tx => {
      const { ref, o } = await need(tx, b.nr), mine = o.uid === who.uid;
      if (!who.adm && !mine) throw err(403, 'Keine Berechtigung'); if (o.st === 'x') throw err(409, 'Die Bestellung ist schon storniert.');
      if (o.st !== 'neu' && !who.adm) throw err(409, 'Die Bestellung ist schon bestätigt. Bitte wende dich an den Shop-Admin.');
      if (who.adm && !mine && why.length < 3) throw err(400, 'Bitte gib einen Grund an.');
      const now = Date.now(), back = {}; let inv = null, old = null;
      if (b.restock !== false) for (const x of o.items.filter(x => x.st)) { const k = x.id; if (!back[k]) { const [s, i] = [await tx.get(col('shopStock').doc(k)), await tx.get(col('shopItems').doc(k))]; back[k] = { ok: i.exists, s: Object.assign({}, (s.exists && s.data().s) || {}) }; } if (typeof back[k].s[x.v] === 'number') back[k].s[x.v] += x.q; }
      if (o.inv) { old = await tx.get(col('shopInv').doc(o.inv)); if (old.exists) inv = await invNr(tx, o.inv + '-S', o, now); }
      const n = withDue(Object.assign({}, o, { st: 'x' })), up = { st: 'x', due: n.due, xt: now, xr: why, xa: !mine, told: null, h: hist(o, 'x', who, why ? { x: why } : {}) };
      if (inv) { const p = old.data(); tx.create(inv.ref, Object.assign({}, p, { nr: inv.nr, year: inv.year, seq: inv.seq, kind: 'x', ref: p.nr, sum: -p.sum, due: '', t: now, by: who.uid, byName: who.name })); up.invx = inv.nr; }
      tx.update(ref, up); Object.keys(back).filter(k => back[k].ok).forEach(k => tx.set(col('shopStock').doc(k), { s: back[k].s }, { merge: true }));
      return { nr: o.nr, o: Object.assign({}, o, up), mine };
    });
  }

  const status = (who, b) => db.runTransaction(async tx => {
    if (!['neu', 'ok', 'ready', 'done'].includes(b.st)) throw err(400, 'Unbekannter Stand');
    const { ref, o } = await need(tx, b.nr); if (o.st === 'x') throw err(409, 'Die Bestellung ist storniert.');
    const txt = str(b.txt, 200), same = o.st === b.st; if (same && !txt) return { nr: o.nr, o, same: true };
    const up = { st: b.st, h: hist(o, b.st, who, txt ? { x: txt } : {}) }; if (b.st === 'ready') up.rdy = txt;
    // Bestätigen erstellt die Rechnung gleich mit. Fehlen Name und Anschrift, wird trotzdem bestätigt (noinv) und die Rechnung später von Hand erstellt
    let inv = '', noinv = false, bank = false;
    if (o.st === 'neu' && b.st !== 'neu' && !o.inv && ct(o.sum) > 0) {
      const cs = await tx.get(cfgRef()), c = cs.exists ? cs.data() : {};
      if (str(c.name, 80) && str(c.addr, 300)) { const now = Date.now(), nr = await invNr(tx, srOf(o), o, now); tx.create(nr.ref, invRec(c, o, who, now, nr)); inv = up.inv = nr.nr; bank = !!str(c.iban, 40); } else noinv = true;
    }
    tx.update(ref, up); return { nr: o.nr, o: Object.assign({}, o, up), inv, noinv, bank };
  });

  const pay = (who, b) => db.runTransaction(async tx => {
    const { ref, o } = await need(tx, b.nr), a = ct(b.amt), open = openCt(o), now = Date.now(), t = +b.t || now, how = b.how === 'bank' ? 'bank' : 'bar', id = str(b.key, 40);
    if (!/^[\w-]{8,40}$/.test(id)) throw err(400, 'Kennung fehlt');
    const pr = col('shopPays').doc(id); if ((await tx.get(pr)).exists) return { nr: o.nr, o, dup: true };
    if (!a || Math.abs(a) > 1e7) throw err(400, 'Bitte einen Betrag eingeben.'); if (t > now + 864e5 || t < now - 3 * 366 * 864e5) throw err(400, 'Das Datum passt nicht.');
    if (a > 0 && (o.st === 'x' || a > open)) throw err(409, o.st === 'x' ? 'Die Bestellung ist storniert.' : 'Offen sind nur ' + fmt(eu(Math.max(0, open))) + '.');
    if (a < 0 && -a > ct(o.paid)) throw err(409, 'Bezahlt sind nur ' + fmt(o.paid) + '.');
    const paid = eu(ct(o.paid) + a), n = withDue(Object.assign({}, o, { paid }));
    tx.create(pr, { nr: o.nr, uid: o.uid, name: o.name, year: o.year, amt: eu(a), how, t, c: str(b.c, 200), by: who.uid, byName: who.name, at: now });
    tx.update(ref, { paid, due: n.due, told: null }); return { nr: o.nr, o: n, amt: eu(a), how };
  });

  const undo = (who, b) => db.runTransaction(async tx => {
    const why = str(b.why, 200); if (why.length < 3) throw err(400, 'Bitte gib einen Grund an.'); const id = str(b.id, 40); if (!/^[\w-]{8,40}$/.test(id)) throw err(400, 'Zahlung fehlt');
    const pr = col('shopPays').doc(id), s = await tx.get(pr); if (!s.exists) throw err(404, 'Die Zahlung gibt es nicht mehr.'); const p = s.data(); if (p.void) throw err(409, 'Die Zahlung ist schon storniert.');
    const { ref, o } = await need(tx, p.nr), c = ct(o.paid) - ct(p.amt), max = ct(o.sum); if (c < 0 || c > max) throw err(409, 'Storniere zuerst die spätere Buchung zu dieser Bestellung.');
    const n = withDue(Object.assign({}, o, { paid: eu(c) })); tx.update(pr, { void: { t: Date.now(), by: who.uid, byName: who.name, why } }); tx.update(ref, { paid: n.paid, due: n.due }); return { nr: o.nr, o: n, amt: p.amt, why };
  });

  const told = (who, b) => db.runTransaction(async tx => {
    const { ref, o } = await need(tx, b.nr); if (o.uid !== who.uid) throw err(403, 'Keine Berechtigung'); if (b.on !== false && (o.st === 'x' || openCt(o) <= 0)) throw err(409, 'Hier ist nichts mehr offen.');
    const was = !!o.told; tx.update(ref, { told: b.on === false ? null : { t: Date.now() } }); return { nr: o.nr, o, fresh: b.on !== false && !was };
  });

  const invoice = (who, b) => db.runTransaction(async tx => {
    const { ref, o } = await need(tx, b.nr); if (o.inv) return { nr: o.nr, o, inv: o.inv, dup: true };
    if (o.st === 'x') throw err(409, 'Die Bestellung ist storniert.'); if (o.st === 'neu') throw err(409, 'Bitte bestätige die Bestellung zuerst.');
    const cs = await tx.get(cfgRef()), c = cs.exists ? cs.data() : {}; if (!str(c.name, 80) || !str(c.addr, 300)) throw err(409, 'Bitte trage zuerst Name und Anschrift für Rechnungen ein (Verwaltung → Einstellungen).');
    const now = Date.now(), nr = await invNr(tx, srOf(o), o, now); tx.create(nr.ref, invRec(c, o, who, now, nr)); tx.update(ref, { inv: nr.nr }); return { nr: o.nr, o, inv: nr.nr };
  });

  // Rechnung entfernen (nur Super-Admin): eine Stornorechnung dazu geht mit. Die Nummer wird nicht neu vergeben, an der Bestellung bleibt stehen, wer es wann war
  const invDel = (who, b) => db.runTransaction(async tx => {
    const id = str(b.id, 40); if (!/^SR-\d{4}-\d{4,}(-\d+)?(-S(-\d+)?)?$/.test(id)) throw err(400, 'Rechnung fehlt');
    const ir = col('shopInv').doc(id), s = await tx.get(ir); if (!s.exists) throw err(404, 'Die Rechnung gibt es nicht mehr.');
    const x = s.data(), more = x.kind === 'x' ? [] : (await tx.get(col('shopInv').where('ord', '==', x.ord))).docs.filter(d => d.id !== id && d.data().ref === id), oref = col('shopOrders').doc(okNr(x.ord)), os = await tx.get(oref);
    const weg = [id].concat(more.map(d => d.id)); tx.delete(ir); more.forEach(d => tx.delete(d.ref));
    if (os.exists) { const o = os.data(), up = { invd: (o.invd || []).concat(weg.map(nr => ({ nr, t: Date.now(), by: who.uid, n: who.name }))).slice(-20) }; if (weg.includes(o.inv)) up.inv = ''; if (weg.includes(o.invx)) up.invx = ''; tx.update(oref, up); }
    return { nr: x.ord, inv: weg.join(', ') };
  });

  // Nachrichten: an das Mitglied (o) bzw. an die Shop-Admins und den Super-Admin; nie an die Person, die es gerade ausgelöst hat
  async function send(uids, who, title, body, go, tag) { const L = [...new Set(uids)].filter(u => u && u !== who.uid); if (L.length) await pushTo(L, { a: 'sh', title, body, go: 'sh:' + go, tag: 'shop:' + tag }).catch(e => console.warn('Shop-Push', e)); }
  const admins = async () => { const s = await col('shopcfg').doc('main').get(); return ((s.exists && s.data().admins) || []).concat(SUPER_UIDS); };
  const cnt = o => { const n = o.items.reduce((a, x) => a + x.q, 0); return n === 1 ? '1 Artikel' : n + ' Artikel'; };
  async function tell(op, r, who) {
    const o = r.o, nr = r.nr, M = (t, b) => send([o.uid], who, t, b, 'o:' + nr, nr), A = async (t, b) => send(await admins(), who, t, b, 'adm:' + nr, 'a:' + nr);
    if (r.dup || r.same || !o) return;
    if (op === 'order') return A('🛍️ Neue Bestellung', o.name + ' · ' + cnt(o) + ' · ' + fmt(o.sum) + ' (' + nr + ')');
    if (op === 'cancel') return r.mine ? A('🛍️ Bestellung storniert', o.name + ' hat ' + nr + ' storniert.' + (o.paid > 0 ? ' Rückzahlung: ' + fmt(o.paid) : '')) : M('🛍️ Bestellung storniert', nr + ': ' + String(o.xr || '').replace(/[.\s]*$/, '.') + (o.paid > 0 ? ' Du bekommst ' + fmt(o.paid) + ' zurück.' : ''));
    if (op === 'status') { if (o.st === 'ok') return M('🛍️ Bestellung bestätigt', nr + ' ist bestätigt.' + (r.inv ? ' Deine Rechnung ' + r.inv + ' über ' + fmt(o.sum) + ' ist da' + (r.bank && openCt(o) > 0 ? ', mit Bankdaten und QR-Code zum Überweisen.' : '.') : '') + ' Du bekommst eine Nachricht, sobald du sie abholen kannst.'); if (o.st === 'ready') return M('📦 Abholbereit', nr + ': ' + (o.rdy || o.place || 'Deine Bestellung liegt bereit.')); return; }
    if (op === 'pay' && r.how === 'bank') return r.amt > 0 ? M('💶 Zahlung angekommen', fmt(r.amt) + ' für ' + nr + (openCt(o) > 0 ? '. Noch offen: ' + fmt(eu(openCt(o))) : '. Alles bezahlt, danke!')) : M('💶 Rückzahlung', fmt(-r.amt) + ' für ' + nr + ' wurden an dich überwiesen.');
    if (op === 'void') return M('💶 Zahlung storniert', fmt(r.amt) + ' für ' + nr + ': ' + r.why);
    if (op === 'told' && r.fresh) return A('💶 Überweisung gemeldet', o.name + ' · ' + fmt(eu(openCt(o))) + ' für ' + nr);
    if (op === 'invoice') return M('🧾 Rechnung ' + r.inv, 'Die Rechnung zu deiner Bestellung ' + nr + ' ist da.');
  }

  const OPS = { order: [order], cancel: [cancel], told: [told], status: [status, 1], pay: [pay, 1], void: [undo, 1], invoice: [invoice, 1], invDel: [invDel, 2] };
  async function run(uid, b) {
    const f = OPS[b && b.op]; if (!f) throw err(400, 'Unbekannte Aktion');
    const [u, c] = await Promise.all([col('users').doc(uid).get(), col('shopcfg').doc('main').get()]), x = u.exists ? u.data() : null, sup = SUPER_UIDS.includes(uid);
    if (!sup && (!there(x) || x.shop !== true)) throw err(403, 'Kein Zugang zum Shop');
    const who = { uid, name: str((x && x.name) || 'Super-Admin', 60), adm: sup || ((c.exists && c.data().admins) || []).includes(uid) }; if (f[1] && !who.adm) throw err(403, 'Nur für Shop-Admins'); if (f[1] === 2 && !sup) throw err(403, 'Das kann nur der Super-Admin.');
    const r = await f[0](who, b); await tell(b.op, r, who); return { ok: true, nr: r.nr, inv: r.inv || '', noinv: !!r.noinv, dup: !!r.dup };
  }
  /* Wieder da: prüft die Vormerkungen (alle oder nur die eines Artikels). Wer dran ist, wird erst gelöscht und dann benachrichtigt:
     Bestand und Artikel ändern sich oft im selben Moment, so kommt trotzdem nur eine Nachricht. Ist der Artikel aus, abgelaufen oder der Shop zu, warten sie weiter. */
  async function shWieder(id) {
    const W = (await (id ? col('shopWant').where('i', '==', id) : col('shopWant')).get()).docs; if (!W.length) return 0;
    const c = await cfgRef().get(), zu = c.exists && c.data().open === false, by = {}, today = dayOf(Date.now()); let n = 0; W.forEach(d => { const i = d.data().i; (by[i] = by[i] || []).push(d); });
    for (const i of Object.keys(by)) {
      const [it, st] = await Promise.all([col('shopItems').doc(i).get(), col('shopStock').doc(i).get()]), x = it.exists ? it.data() : null, s = (st.exists && st.data().s) || {}, vars = (x && x.vars) || [], hit = {};
      for (const d of by[i]) {
        const w = d.data(), va = vars.find(y => y.k === w.v);
        if (!x || (vars.length ? !va : w.v !== '_')) { await d.ref.delete(); continue; }   // Artikel oder Größe gibt es nicht mehr
        if (zu || x.on !== true || (x.until && x.until < today) || (typeof s[w.v] === 'number' && s[w.v] <= 0)) continue;
        try { await d.ref.delete({ lastUpdateTime: d.updateTime }); } catch (e) { continue; }   // hat schon ein anderer Lauf übernommen oder wurde abbestellt
        (hit[w.uid] = hit[w.uid] || []).push(va ? str(va.n, 30) : '');
      }
      for (const uid of Object.keys(hit)) {
        const u = await col('users').doc(uid).get(); if (!SUPER_UIDS.includes(uid) && !(u.exists && there(u.data()) && u.data().shop === true)) continue;
        const v = hit[uid].filter(Boolean).join(', '); n++; await send([uid], {}, '🔔 Wieder da: ' + str(x.name, 60) + (v ? ' (' + v + ')' : ''), 'Du kannst wieder bestellen, solange der Vorrat reicht.', 'i:' + i, 'w:' + i);
      }
    }
    return n;
  }
  const shDoc = s => s && s.exists ? s.data() : null;
  const ex = {};   // Schreibweise „ex.name = …“: nur so erkennt tools/geaendert.js die Funktion
  ex.shopApi = onRequest({ region: REGION, cors: true, invoker: 'public', maxInstances: 5 }, async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    try {
      if (req.method !== 'POST') return res.status(405).json({ error: 'POST erforderlich' });
      const m = /^Bearer (.+)$/.exec(req.get('Authorization') || ''), tok = m ? await require('firebase-admin/auth').getAuth().verifyIdToken(m[1]).catch(() => null) : null;
      if (!tok) return res.status(401).json({ error: 'Nicht angemeldet' });
      res.json(await run(tok.uid, req.body && typeof req.body === 'object' ? req.body : {}));
    } catch (e) { if (e && e.http) return res.status(e.http).json({ error: e.message }); console.error('shopApi', e); res.status(500).json({ error: 'Das hat nicht geklappt. Bitte versuche es noch einmal.' }); }
  });
  // Bei jeder Änderung des Bestands nachsehen (nicht nur von 0 auf mehr): so holt die nächste Änderung auch eine verpasste Vormerkung nach
  ex.shopWieder = onDocumentWritten({ region: REGION, document: 'shopStock/{id}' }, async ev => {
    const n = await shWieder(ev.params.id); if (n) console.log('Shop: wieder da', ev.params.id, n);
  });
  ex.shopWiederArtikel = onDocumentWritten({ region: REGION, document: 'shopItems/{id}' }, async ev => {   // wieder eingeschaltet, neuer Bestellschluss, Auswahl geändert, gelöscht
    const k = x => x ? JSON.stringify([x.on, x.until || '', (x.vars || []).map(v => v.k)]) : ''; if (shDoc(ev.data.before) && k(shDoc(ev.data.before)) !== k(shDoc(ev.data.after))) await shWieder(ev.params.id);
  });
  ex.shopWiederAuf = onDocumentWritten({ region: REGION, document: 'shopcfg/shop' }, async ev => { const a = shDoc(ev.data.before), b = shDoc(ev.data.after); if (a && a.open === false && !(b && b.open === false)) await shWieder(); });
  return { ex, shWieder, _test: { run, shWieder } };
};
