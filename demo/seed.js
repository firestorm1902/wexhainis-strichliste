/* Beispieldaten für den Übungsmodus – alles erfunden. */
export function seed(role) {
  const now = Date.now(), DAY = 86400000, iso = t => new Date(t).toISOString().slice(0, 10);
  const adminLike = /^(admin|adminbus|lager|kasse)$/.test(role);
  const me = adminLike ? 'DEMO_ADM' : 'DEMO_ME';
  const names = { DEMO_ME: 'Lena Müller', DEMO_ADM: 'Alex Beispiel', u_max: 'Max Beispiel', u_tom: 'Tom Muster', u_sophie: 'Sophie Probe', u_karl: 'Opa Karl', u_gerda: 'Oma Gerda' };
  const users = {};
  Object.keys(names).forEach(id => { if (id === 'DEMO_ME' && adminLike) return; if (id === 'DEMO_ADM' && !adminLike) return; users[id] = { name: names[id], email: id.toLowerCase() + '@uebung.example', t: now - 30 * DAY, dsgvo: now - 29 * DAY, grp: '' }; });
  if (adminLike) users.DEMO_ADM.role = role === 'kasse' ? 'kasse' : 'admin';
  if (role === 'kasse') users.DEMO_ME = { name: names.DEMO_ME, email: 'demo_me@uebung.example', t: now - 30 * DAY, dsgvo: now - 29 * DAY, grp: '' };
  const products = {
    p_bier: { name: 'Bier', price: 1.5, cat: 'bier', codes: ['4000000000011'], packs: [{ n: 20, l: 'Kasten' }], stock: 60, min: 40 },
    p_radler: { name: 'Radler', price: 1.5, cat: 'radler', codes: ['4000000000028'], packs: [{ n: 20, l: 'Kasten' }], stock: 40, min: 30 },
    p_spezi: { name: 'Spezi', price: 1, cat: 'soft', codes: ['4000000000035'], packs: [{ n: 12, l: 'Kasten' }], stock: 8, min: 20 },
    p_wasser: { name: 'Wasser', price: 0.5, cat: 'wasser', codes: ['4000000000042'], packs: [{ n: 12, l: 'Kasten' }], stock: 30, min: 10 }
  };
  const days = {}, scans = {}, meta = {}, extra = {};
  // ein früherer, abgeschlossener Tag mit ein paar Buchungen (für „Mein Konto“ und die Übersicht)
  days.d_old = { date: iso(now - 14 * DAY), place: 'Vereinsabend', load: { p_bier: 20, p_radler: 10, p_spezi: 6, p_wasser: 6 }, count: { p_bier: 12, p_radler: 7, p_spezi: 3, p_wasser: 4 }, closed: true, loadDone: true, countDone: true, ended: now - 14 * DAY + 3600000 };
  let k = 0; const add = (uid, day, p, n) => { for (let i = 0; i < n; i++) scans['s_old' + (k++)] = { uid, day, p, src: 'manuell', t: now - 14 * DAY + i * 60000, at: now - 14 * DAY + i * 60000, who: names[uid] || uid }; };
  add('DEMO_ME', 'd_old', 'p_bier', 4); add('DEMO_ME', 'd_old', 'p_radler', 2); add('DEMO_ME', 'd_old', 'p_spezi', 3); add('DEMO_ME', 'd_old', 'p_wasser', 1);
  add('u_max', 'd_old', 'p_bier', 4); add('u_tom', 'd_old', 'p_radler', 1);
  const pays = {};
  if (role === 'kasse') {
    add('u_sophie', 'd_old', 'p_spezi', 3); add('u_karl', 'd_old', 'p_bier', 5); add('u_gerda', 'd_old', 'p_wasser', 4);
    const pay = (id, uid, amt, d) => { pays[id] = { uid, name: names[uid], amt, t: now - d * DAY, by: 'DEMO_ADM', byName: names.DEMO_ADM, note: '' }; };
    pay('pay_max', 'u_max', 3, 7); pay('pay_tom', 'u_tom', 10, 2);
  }
  if (role === 'kasse') extra.payreq = { pr_max: { uid: 'u_max', name: names.u_max, amt: 3, full: true, note: 'per PayPal gesendet', t: now - 3600000, status: 'open' } };
  meta.state = { active: null };
  if (!adminLike || role === 'adminbus') {
    days.d_demo = { date: iso(now), place: 'Beispiel-Ausflug', load: { p_bier: 40, p_radler: 20, p_spezi: 12, p_wasser: 12 }, count: {}, closed: false, loadDone: true, stockOut: { p_bier: 40, p_radler: 20, p_spezi: 12, p_wasser: 12 } };
    meta.state = { active: 'd_demo' };
    if (role === 'membus') {
      const roster = {}; Object.keys(users).forEach(id => { roster[id] = users[id].name; });
      days.d_demo.bus = { open: true, until: now + 3600000, by: 'u_max', byName: names.u_max, startedAt: now, buses: { b1: { name: 'Bus 1', leader: 'u_max', leaderName: names.u_max } }, roster };
      extra.busloc = { d_demo_b1: { uid: 'u_max', day: 'd_demo', bus: 'b1', lat: 48.5216, lng: 9.0576, acc: 10, t: now } };
      extra.buscode = { d_demo: { open: true, until: now + 3600000, code: '482193', prev: '000000' } };
    }
  }
  return Object.assign({ users, products, days, scans, meta }, role === 'kasse' ? { pays } : {}, extra);
}
