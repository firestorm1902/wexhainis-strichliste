/* Push über WexApps (Repo wexhainis-apps, ab App 1.13.0).
   Wer für WexApps freigegeben ist UND weitergeleitet wird (users.apps und users.appsGo), bekommt alle Push-Nachrichten
   nur noch über WexApps: Die Handys tragen ihre Kennung in appsPushTokens/{Nutzer-ID} ein (tokens, t, devs, off).
   Solange dort noch kein Gerät angemeldet ist, geht alles wie bisher über die einzelnen Apps – niemand verpasst etwas.
   Jeder Versandweg (index.js, stundentracker.js, chat.js) ruft dafür hub.swap() auf und schickt in den Daten a = Kürzel der App mit
   (sl, std, um, ch), damit WexApps das richtige Symbol zeigt und beim Antippen die richtige App öffnet.
   off.ch = true: Mitglied hat Chat-Nachrichten in WexApps ausgeschaltet. */
const { FieldValue } = require('firebase-admin/firestore');
const COL = 'appsPushTokens';
module.exports = ({ db }) => {
  const dKey = t => t.slice(-16).replace(/[^A-Za-z0-9_-]/g, '_');
  const on = u => !!(u && u.apps === true && u.appsGo === true && !u.blocked && !u.deleted && !u.pending);
  // Geräte in WexApps je Nutzer-ID – nur für weitergeleitete Mitglieder mit mindestens einem Gerät
  async function docs(uids) {
    const out = {};
    await Promise.all([...new Set(uids)].filter(Boolean).map(async id => {
      try {
        const h = await db.collection(COL).doc(id).get(); if (!h.exists || !(h.data().tokens || []).length) return;
        const u = await db.collection('users').doc(id).get(); if (u.exists && on(u.data())) out[id] = h.data();
      } catch (e) { console.warn('hub', e); }
    }));
    return out;
  }
  // Geräteliste der App gegen die von WexApps tauschen. onlyKeys (Test/Nachsenden an bestimmte Geräte): beide Listen, gefiltert wird beim Senden
  async function swap(snaps, app, onlyKeys) {
    const h = await docs(snaps.map(s => s.id)), via = Object.keys(h);
    return { via, snaps: snaps.map(s => {
      const d = h[s.id]; if (!d) return s;
      const old = onlyKeys && s.exists ? s.data() : {}, toks = d.off && d.off[app] === true ? [] : d.tokens;
      const data = { tokens: toks.concat(old.tokens || []), devs: Object.assign({}, old.devs || {}, d.devs || {}) };
      return { id: s.id, exists: true, data: () => data };
    }) };
  }
  // ungültige Kennungen entfernen (aus der Liste der App und aus der von WexApps)
  async function drop(col, uid, list) {
    await Promise.all([...new Set([col, COL])].map(async c => {
      const ref = db.collection(c).doc(uid), s = await ref.get(); if (!s.exists) return;
      const toks = s.data().tokens || [], hit = toks.filter(t => list.includes(t)); if (!hit.length) return;
      const up = { tokens: toks.filter(t => !list.includes(t)) }; hit.forEach(t => { up['devs.' + dKey(t)] = FieldValue.delete(); });
      await ref.update(up);
    }));
  }
  // Weitergeleitete, bei denen kein WexApps-Gerät mehr gültig war → noch einmal über die einzelne App versuchen
  const lost = (via, snaps, dead) => via.filter(u => { const s = snaps.find(x => x.id === u), t = s ? s.data().tokens || [] : []; return t.length && dead[u] && t.every(x => dead[u].includes(x)); });
  // Kennung eines Handys in der Pause („Nicht stören“): App-Liste, sonst WexApps
  async function token(tk, uid, key) {
    const f = d => ((d && d.tokens) || []).find(t => typeof t === 'string' && dKey(t) === key), a = f(tk.exists && tk.data()); if (a) return a;
    const h = await db.collection(COL).doc(uid).get(); return h.exists ? f(h.data()) : undefined;
  }
  return { docs, swap, drop, lost, token };
};
