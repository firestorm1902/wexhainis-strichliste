/* Kassenzettel (Getränke-App): kzettel/{id}, Fotos in kzettelImg/{id}_{Seite}, Bezahldaten in paydata/{uid}.
     pushKassenzettel  neu bei der Kasse → Kasse; überwiesen, abgelehnt oder zurückgesetzt → wer ihn hochgeladen hat
     remind()          2 Tage nichts passiert → Kasse, gesammelt (läuft in pushErinnerungen mit)
     saveImg()         bei jedem Getränke-Backup (saveBackup): neue Fotos einmal als backups/kassenzettel/{Bild}.json ablegen. Die Fotos stehen
                       bewusst nicht in den täglichen Dateien, sonst läge jedes Bild 30-mal im Speicher. Ist das Foto gelöscht, bleibt die Datei 35 Tage.
     loadImg()         nach dem Einspielen: fehlende Fotos zu vorhandenen Kassenzetteln zurückholen (backup.js) */
const { onDocumentWritten } = require('./still');
const { getStorage } = require('firebase-admin/storage');
const DIR = 'backups/kassenzettel/', KEEP = 35 * 864e5;

module.exports = ({ db, opt, pushTo, kasseUids, eur, cut, remindDue, remindGroup, bucket = () => getStorage().bucket() }) => {
  const shop = b => b.shop ? ' · ' + cut(b.shop, 40) : '';
  async function handle(id, b, a) {
    if (!a || !a.uid || (b && b.st === a.st)) return;
    const was = b && b.st, tag = 'bon:' + id;
    if (a.st === 'open' && was !== 'paid') {
      const uids = (await kasseUids()).filter(u => u !== a.uid);
      return pushTo(uids, { title: '🧾 Kassenzettel: bitte überweisen', body: (a.name || 'Jemand') + ': ' + eur(a.amt) + shop(a) + (a.note ? ' · ' + cut(a.note, 60) : ''), go: 'kasse:bon', tag });
    }
    if (a.by === a.uid) return;   // eigener Kassenzettel des Kassenwarts
    if (a.st === 'paid') return pushTo([a.uid], { title: a.how === 'bar' ? '🧾 Kassenzettel bar ausgezahlt ✓' : '🧾 Kassenzettel überwiesen ✓', body: eur(a.amt) + shop(a), go: 'bon', tag });
    if (a.st === 'no') return pushTo([a.uid], { title: '🧾 Kassenzettel abgelehnt', body: eur(a.amt) + shop(a) + (a.reason ? ' – ' + cut(a.reason, 80) : ''), go: 'bon', tag });
    if (a.st === 'open' && was === 'paid') return pushTo([a.uid], { title: '🧾 Kassenzettel wieder offen', body: eur(a.amt) + shop(a) + ' ist doch noch nicht überwiesen', go: 'bon', tag });
  }
  async function remind() {
    const s = await db.collection('kzettel').where('st', '==', 'open').get(), L = [];
    for (const d of s.docs) { const b = d.data(); if (await remindDue('kzettel_' + d.id, b.sentAt || b.t, [2])) L.push({ uid: b.uid, text: 'Kassenzettel von ' + (b.name || 'Jemand') + ' ' + eur(b.amt) }); }
    if (L.length) await remindGroup(await kasseUids(), L, n => '⏰ ' + n + ' Kassenzettel noch nicht überwiesen', 'kasse:bon', 'remind-bon', 'Kasse');
    return L.length;
  }
  async function saveImg() {
    const b = bucket(), [files] = await b.getFiles({ prefix: DIR }), refs = await db.collection('kzettelImg').listDocuments(), have = new Map(files.map(f => [f.name.slice(DIR.length, -5), f])), live = new Set(refs.map(r => r.id));
    let neu = 0, weg = 0;
    for (const r of refs) { if (have.has(r.id)) continue; const s = await r.get(); if (!s.exists) continue; await b.file(DIR + r.id + '.json').save(JSON.stringify(s.data()), { contentType: 'application/json' }); neu++; }
    for (const [id, f] of have) {
      const gone = +((f.metadata || {}).metadata || {}).gone || 0;
      if (live.has(id)) { if (gone) await f.setMetadata({ metadata: { gone: null } }); continue; }
      if (!gone) await f.setMetadata({ metadata: { gone: String(Date.now()) } }); else if (Date.now() - gone > KEEP) { await f.delete(); weg++; }
    }
    if (neu || weg) console.log('Kassenzettel-Fotos gesichert', neu, 'gelöscht', weg);
    return { neu, weg };
  }
  async function loadImg() {
    const b = bucket(), [files] = await b.getFiles({ prefix: DIR }), z = new Set((await db.collection('kzettel').listDocuments()).map(r => r.id)), have = new Set((await db.collection('kzettelImg').listDocuments()).map(r => r.id)); let n = 0;
    for (const f of files) { const id = f.name.slice(DIR.length, -5); if (have.has(id) || !z.has(id.replace(/_\d$/, ''))) continue; const [buf] = await f.download(); await db.collection('kzettelImg').doc(id).set(JSON.parse(buf.toString('utf8'))); n++; }
    return n;
  }
  return { remind, saveImg, loadImg, _test: { handle }, pushKassenzettel: onDocumentWritten({ ...opt, document: 'kzettel/{id}' }, ev => handle(ev.params.id, ev.data.before && ev.data.before.data(), ev.data.after && ev.data.after.data())) };
};
