/* Firestore-Auslöser mit Ruhe beim Einspielen eines Backups.
   Eingespielte Einträge sind für den Server „neu“ und würden Pushes auslösen (z. B. alte „Nachricht an alle“). Solange ein Backup
   eingespielt wird (srv/restore = { until, cols }), überspringen alle Auslöser die betroffenen Sammlungen.
   Der Merker wird höchstens alle CACHE ms gelesen; backup.js wartet deshalb nach dem Setzen etwas länger, bevor es schreibt.
   Neue Auslöser immer von hier holen, nicht aus firebase-functions/v2/firestore. */
const FS = require('firebase-functions/v2/firestore');
const { getFirestore } = require('firebase-admin/firestore');
const CACHE = 15000;
let at = 0, cur = Promise.resolve(null);
function quiet(doc) {
  if (Date.now() - at > CACHE) { at = Date.now(); cur = getFirestore().collection('srv').doc('restore').get().then(s => s.exists ? s.data() : null).catch(e => { console.warn('Ruhe', e); return null; }); }
  return cur.then(r => !!r && r.until > Date.now() && (r.cols || []).includes(String(doc || '').split('/')[0]));
}
const wrap = f => (opt, h) => f(opt, async ev => { if (await quiet(ev.document)) return; return h(ev); });
module.exports = { CACHE, onDocumentCreated: wrap(FS.onDocumentCreated), onDocumentUpdated: wrap(FS.onDocumentUpdated), onDocumentWritten: wrap(FS.onDocumentWritten), onDocumentDeleted: FS.onDocumentDeleted };
