/* Übungsmodus: Hinweiskarte über der echten App. Die App läuft dabei mit Beispieldaten (Sandbox, keine Verbindung zum Verein). */
const $ = s => document.querySelector(s);
const DB = () => { try { return JSON.parse(localStorage.getItem('__fs')) || {}; } catch (e) { return {}; } };
const vals = c => Object.entries(DB()[c] || {}).map(([id, d]) => Object.assign({ _id: id }, d));
const get = (c, id) => (DB()[c] || {})[id];
const ME = () => window.__mockUid;
// Daten für Simulationen (andere Mitglieder) direkt in die Beispieldaten schreiben
function put(c, id, data, merge) {
  const st = DB(); st[c] = st[c] || {}; st[c][id] = merge ? Object.assign(st[c][id] || {}, data) : data;
  localStorage.setItem('__fs', JSON.stringify(st)); window.dispatchEvent(new StorageEvent('storage', { key: '__fs' }));
}
function del(c, id) { const st = DB(); if (st[c]) delete st[c][id]; localStorage.setItem('__fs', JSON.stringify(st)); window.dispatchEvent(new StorageEvent('storage', { key: '__fs' })); }
const myScans = p => vals('scans').filter(s => s.uid === ME() && s.day === 'd_demo' && (!p || s.p === p)).length;
const newDay = () => vals('days').find(d => d._id !== 'd_old' && d._id !== 'd_demo');
const overlay = () => ['modal', 'dlg', 'sheet', 'bcOv'].some(id => { const e = document.getElementById(id); return e && !e.hidden; });
const wasClicked = (...sels) => () => sels.some(sel => FLAG.has(sel));
const FLAG = new Set();
document.addEventListener('click', e => { ['[data-act=busShow]', '[data-lg=log]', '[data-x=konto]', '[data-s=konto]', '[data-req=new]', '[data-act=undoAllLoad]', '[data-xa=kaExcel]'].forEach(sel => { if (e.target.closest && e.target.closest(sel)) FLAG.add(sel); }); }, true);
const shown = e => !!e && (e.checkVisibility ? e.checkVisibility() : e.offsetHeight > 0);
const vis = sel => shown($(sel));
const chip = name => () => [...document.querySelectorAll('#adminBody button')].find(b => shown(b) && b.textContent.trim().replace(/\s*\d+$/, '') === name);
const menu = x => () => [...document.querySelectorAll('#sbar [data-s=' + x + ']:not(.on), #extraTabs [data-x=' + x + ']:not(.on)')].find(shown);
// Admin-Reiter: alte Reiterleiste oder neues Auswahlmenü (Knopf „📅 Tag ▾“ öffnet die Liste)
// Lager-Buchung: erst aufklappen, dann Art wählen, dann buchen
const lgHl = t => () => { const d = document.querySelector('details[data-k=lgBook]'); if (d && !d.open) return d.querySelector('summary'); const b = document.querySelector('[data-lgt=' + t + ']'); if (b && shown(b) && !b.classList.contains('on')) return b; return [...document.querySelectorAll('[data-lg=book]')].find(shown) || null; };
const atab = t => () => {
  if (document.querySelector('.admtab.on[data-admtab=' + t + '], .admopt.on[data-admtab=' + t + ']')) return null; // schon dort
  return [...document.querySelectorAll('.admtab[data-admtab=' + t + '], .admopt[data-admtab=' + t + ']')].find(shown) || [...document.querySelectorAll('[data-admpick]')].find(shown) || null;
};
let off = false;
function setNet(on) {
  off = !on;
  try { Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => !off }); } catch (e) {}
  window.dispatchEvent(new Event(on ? 'online' : 'offline'));
}
// Ersatz für den Standort (ein fester Punkt, damit der Check-in im Bus klappt)
try {
  const pos = () => ({ coords: { latitude: 48.5216, longitude: 9.0576, accuracy: 12 }, timestamp: Date.now() });
  Object.defineProperty(navigator, 'geolocation', { configurable: true, value: { getCurrentPosition: ok => setTimeout(() => ok(pos()), 400), watchPosition: ok => { setTimeout(() => ok(pos()), 400); return 1; }, clearWatch() {} } });
} catch (e) {}

const adminIntro = 'Tippe unten in der Leiste auf <b>Admin</b>.';
const TRACKS = {
  member: { title: '👤 Mitglieder: Getränke buchen', steps: [
    { t: 'So sieht die App für dich aus', say: 'Du bist hier als <b>Lena Müller</b> angemeldet. Dein Konto ist schon freigeschaltet. Beim ersten echten Mal tippst du auf der Anmeldeseite auf <b>Registrieren</b>, gibst Name, E-Mail und Passwort ein, und ein Admin schaltet dich frei. Unten steht „Beispiel-Ausflug“ als heutiger Tag. Alles hier ist nur Übung.', ok: () => true },
    { t: 'Getränk buchen', say: 'Normalerweise hältst du den Barcode der Flasche vor die Kamera („Kamera starten“). Geht das nicht, nutzt du in der Liste <b>+1</b>. Buche ein <b>Bier</b> und ein <b>Spezi</b>.', hl: ['[data-plus="p_bier"]', '[data-plus="p_spezi"]'], ok: () => myScans('p_bier') >= 1 && myScans('p_spezi') >= 1 },
    { t: 'Vertippt? Rückgängig', say: 'Buche aus Versehen ein <b>Wasser</b> (+1) und tippe direkt danach unter der Buchung auf <b>Rückgängig</b>. Das geht nur wenige Sekunden lang.', hl: ['[data-undo][data-up="p_wasser"]', '[data-plus="p_wasser"]'], ok: () => vals('undos').some(u => u.uid === ME() && u.p === 'p_wasser') },
    { t: 'Konto', say: 'Tippe unten in der Leiste auf <b>Konto</b> und dann auf <b>Kosten und Buchungen</b>. Dort siehst du alle deine Getränke und Kosten, auch von früheren Tagen, und kannst sie als Excel speichern.', hl: ['[data-xa=kCosts]', menu('konto')], ok: () => vis('[data-xa=kExcel]') || vis('[data-xa=kSeason]') },
    { t: 'Zahlungsaufforderung', say: 'Hat der Kassenwart dich zur Zahlung aufgefordert, erscheint ein <b>großes Pop-up</b>, bis du es bestätigst. Tippe auf <b>Aufforderung simulieren</b>. Im Pop-up stehen die Angaben zum Überweisen mit Kopierknöpfen und einem QR-Code. Die <b>Nummer</b> im Verwendungszweck bitte immer mit angeben. Tippe danach auf <b>✓ Gelesen</b>. Die Kasse sieht, dass du es gelesen hast.', act: () => ({ label: '📨 Aufforderung simulieren', fn: () => put('payask', ME(), { uid: ME(), name: 'Lena Müller', amt: 12.5, note: '', t: Date.now(), by: 'DEMO_KASSE', byName: 'Alex Beispiel', nr: 'Z-' + new Date().getFullYear() + '-0007' }) }), hl: ['[data-pp=read]'], ok: () => !!(get('payask', ME()) || {}).readAt },
    { t: 'Begleichung beantragen', say: 'Hast du bezahlt, öffne unten <b>Konto</b> → <b>Kosten und Buchungen</b> und tippe auf <b>💶 Begleichung beantragen</b>. Wähle den gesamten offenen Betrag oder einen eigenen Betrag. Auf Wunsch gibst du unter <b>Bezahlt am</b> das Datum an und schreibst einen <b>Kommentar</b> dazu. Der Kassenwart bucht die Zahlung und du bekommst eine Meldung in der Glocke.', hl: ['[data-xa=prNew]', '[data-xa=kCosts]', menu('konto')], ok: () => vals('payreq').some(p => p.uid === ME()) },
    { t: 'Familie', say: 'Du kannst für deine <b>Familie</b> mitbezahlen. Öffne <b>Konto</b> → <b>Familie</b>, tippe auf <b>+ Familienmitglied einladen</b>, wähle <b>Tom Muster</b> und bestätige. Danach tippst du hier auf <b>Tom nimmt an</b>. Tom bucht weiter mit seinem eigenen Konto, und du siehst, was zusammen offen ist.', act: () => (get('fam', 'u_tom') || {}).st === 'open' ? { label: '👪 Tom nimmt an (Simulation)', fn: () => put('fam', 'u_tom', { st: 'ok', at: Date.now() }, true) } : null, hl: ['.wexpR[data-u=u_tom]', '[data-xa=famAdd]', '[data-xa=kFam]', '[data-xa=kHub]', menu('konto')], ok: () => (get('fam', 'u_tom') || {}).st === 'ok' },
    { t: 'Kind ohne Handy', say: 'Für <b>Kinder ohne Handy</b> buchst du selbst mit. Tippe unter <b>Konto</b> → <b>Familie</b> auf <b>+ Kind ohne Handy</b> und trage <b>Mia</b> ein. Beim Buchen tippst du dann oben den Namen an. Alkohol geht dabei nicht.', hl: ['#inV', '[data-xa=famKidAdd]', '[data-xa=kFam]', '[data-xa=kHub]', menu('konto')], ok: () => ((get('famkids', ME()) || {}).k || []).length > 0 },
    { t: 'Ohne Netz', say: 'Ohne Empfang merkt sich die App deine Buchungen und sendet sie später. Tippe auf <b>Netz aus</b>, buche ein <b>Radler</b> (+1), und schalte danach das Netz wieder ein. Oben siehst du „offline · 1 warten“.', act: () => off ? { label: '📶 Netz wieder ein', fn: () => { setNet(true); FLAG.add('net-back'); } } : { label: '✈️ Netz aus', fn: () => setNet(false) }, hl: ['[data-plus="p_radler"]'], ok: () => !off && FLAG.has('net-back') && myScans('p_radler') >= 1 },
    { t: 'Etwas vergessen?', say: 'Hast du ein Getränk nicht gebucht, tippst du unter der Getränkeliste bei „Etwas vergessen oder falsch gebucht?“ auf <b>Korrektur beantragen</b>. Wähle Getränk und Menge und sende den Antrag. Ein Admin entscheidet darüber. Zum Bezahlen ist der Antrag nicht da.', hl: ['[data-req=new]'], ok: () => vals('reqs').some(r => r.uid === ME()) },
    { t: 'Geschafft! 🎉', say: 'Das war der Ablauf. Fragen, Fehler und Ideen schickst du über <b>Kontakt & Feedback</b>. Tippe auf <b>Übung beenden</b>, um zur echten App zurückzukehren.', ok: () => true }
  ] },
  membus: { title: '🚌 Mitglieder: Bus-Check-in', steps: [
    { t: 'Per Standort einchecken', say: 'Der Admin hat den <b>Bus-Check-in</b> gestartet. Oben auf der Startseite siehst du den Kasten „Bus-Check-in läuft“. Tippe auf <b>Ich bin im Bus</b>. Die App prüft einmal deinen Standort (in der Übung ist er fest).', hl: ['[data-busgeo]'], ok: () => vals('checkins').some(c => c.uid === ME()) },
    { t: 'Geht der Standort nicht? Code', say: 'Klappt der Standort nicht, gibt es den <b>Code</b>. Tippe auf „Neue Runde“, dann im Kasten auf <b>Code eingeben</b> und tippe <b>482193</b>. Beim echten Check-in steht der Code beim Admin unter dem QR-Code und wechselt alle 20 Sekunden.', act: () => ({ label: '↺ Neue Runde (Simulation)', fn: () => { vals('checkins').filter(c => c.uid === ME()).forEach(c => del('checkins', c._id)); } }), hl: ['[data-buscode]'], ok: () => vals('checkins').some(c => c.uid === ME() && c.how === 'qr') },
    { t: 'Als Bus-Leiter', say: 'Bist du <b>Bus-Leiter</b>, trägst du Personen ohne Handy selbst ein. Tippe auf „Ich bin Bus-Leiter“. Im Kasten erscheint ein Suchfeld. Tippe <b>Karl</b> ein und dann bei Opa Karl auf <b>+ eintragen</b>.', act: () => ({ label: '🚌 Ich bin Bus-Leiter (Simulation)', fn: () => { const d = get('days', 'd_demo'); const b = Object.assign({}, d.bus.buses, { b2: { name: 'Bus 2', leader: ME(), leaderName: 'Lena Müller' } }); put('days', 'd_demo', { bus: Object.assign({}, d.bus, { buses: b }) }, true); put('busloc', 'd_demo_b2', { uid: ME(), day: 'd_demo', bus: 'b2', lat: 48.5216, lng: 9.0576, acc: 10, t: Date.now() }); } }), hl: ['[data-pick]', '#lbFind'], ok: () => vals('checkins').some(c => c.how === 'leader' && c.by === ME() && c.uid !== ME()) },
    { t: 'Geschafft! 🎉', say: 'So funktioniert der Bus-Check-in. Tippe auf <b>Übung beenden</b>, um zur echten App zurückzukehren.', ok: () => true }
  ] },
  admin: { title: '🛠 Admin: ein kompletter Tag', steps: [
    { t: 'Admin-Bereich öffnen', say: adminIntro + ' Du bist hier als <b>Alex Beispiel</b> mit Admin-Rechten angemeldet. Der <b>Tagesmodus</b> führt dich Schritt für Schritt durch den Tag.', hl: [menu('admin')], ok: () => !!$('#adminBody .wz') || !!$('#adminBody section') },
    { t: 'Tag anlegen', say: 'Trage das <b>Ziel / den Ort</b> ein (z. B. „Umzug Rottenburg“) und tippe auf <b>Tag anlegen</b>.', hl: ['#ndPlace', '[data-act=createDay]'], ok: () => !!newDay() },
    { t: 'Einladen', say: 'Trage ein, was <b>in den Bus kommt</b>: <b>+1</b>/<b>−1</b> oder ein ganzer Kasten. Mehr als im Lager geht nicht. Mit <b>Fertig eingeladen</b> wird alles <b>automatisch aus dem Lager abgebucht</b>. Gleich darunter gibt es <b>Tag verwerfen</b>: bricht den Tag ab, solange er noch nicht freigegeben ist (das Lager wird zurückgebucht).', hl: ['[data-act=wzLoadDone]'], ok: () => { const d = newDay(); return !!(d && d.loadDone); } },
    { t: 'Zum Scannen freigeben', say: 'Erst jetzt können alle buchen. Tippe auf <b>Zum Scannen freigeben</b>. Ab hier gibt es „Tag verwerfen“ nicht mehr.', hl: ['[data-act=activate]'], ok: () => { const d = newDay(); return !!(d && get('meta', 'state') && get('meta', 'state').active === d._id); } },
    { t: 'Mitglieder buchen', say: 'Jetzt buchen die Mitglieder mit ihrem Handy. Tippe auf <b>Mitglieder buchen lassen</b>, um das zu simulieren. In der App siehst du die Buchungen sofort.', act: () => ({ label: '👥 Mitglieder buchen lassen', fn: () => { const d = newDay(); if (!d) return; const plan = [['u_max', 'p_bier', 3], ['u_tom', 'p_bier', 3], ['u_sophie', 'p_radler', 2], ['u_max', 'p_radler', 1], ['u_tom', 'p_spezi', 2], ['u_karl', 'p_wasser', 1]]; const used = {}; let k = 0; const names = { u_max: 'Max Beispiel', u_tom: 'Tom Muster', u_sophie: 'Sophie Probe', u_karl: 'Opa Karl' }; plan.forEach(([u, p, n]) => { for (let i = 0; i < n; i++) { if ((used[p] || 0) >= ((d.load || {})[p] || 0)) return; used[p] = (used[p] || 0) + 1; put('scans', 'sim' + Date.now() + (k++), { uid: u, day: d._id, p, src: 'manuell', t: Date.now() + k, at: Date.now() + k, who: names[u] }); } }); FLAG.add('sim'); } }), ok: () => FLAG.has('sim') },
    { t: 'Scannen beenden', say: 'Sind alle zurück, tippe auf <b>Scannen beenden</b>. Danach kann niemand mehr buchen, und du zählst, was übrig ist.', hl: ['[data-act=deactivate]'], ok: () => { const d = newDay(); return !!(d && d.ended); } },
    { t: 'Rest zählen', say: 'Trage pro Getränk ein, wie viele <b>volle Flaschen noch da sind</b>. Die App rechnet eingeladen − gebucht = Soll. Wer nicht zählen mag: <b>Zahlen einsetzen</b> füllt es aus (bei Bier fehlt dann eine Flasche). Danach <b>Fertig gezählt</b>. Ist nichts mehr da, hilft „Rest ist leer = 0“.', act: () => ({ label: '✍️ Zahlen einsetzen (Simulation)', fn: () => { [...document.querySelectorAll('[data-cnt]')].forEach(inp => { const tr = inp.closest('tr'), soll = parseInt(tr && tr.children[3] ? tr.children[3].textContent : '0') || 0, pid = inp.dataset.cnt; inp.value = String(Math.max(0, soll - (pid === 'p_bier' && soll > 0 ? 1 : 0))); inp.dispatchEvent(new Event('input', { bubbles: true })); inp.dispatchEvent(new Event('change', { bubbles: true })); }); } }), hl: ['[data-act=wzCountDone]', '[data-cnt]'], ok: () => { const d = newDay(); return !!(d && d.countDone); } },
    { t: 'Tag abschließen', say: 'Die Zählung ist fertig und der <b>Rest ist schon zurück im Lager</b> gebucht. Bei einer Abweichung (Diff. rot) fragst du Mitglieder per Rückfrage. Zum Schluss: <b>Tag abschließen</b>.', hl: ['[data-act=close]'], ok: () => { const d = newDay(); return !!(d && d.closed); } },
    { t: 'Geschafft! 🎉', say: 'Der Tag ist abgeschlossen. Tippe auf <b>Übung beenden</b>, um zur echten App zurückzukehren.', ok: () => true }
  ] },
  adminbus: { title: '🛠 Admin: Bus-Check-in', steps: [
    { t: 'Alle Admin-Funktionen', say: adminIntro + ' Dann so: 1) auf <b>Alle Admin-Funktionen</b> (falls du noch im Tagesmodus bist), 2) oben im Bereichs-Menü <b>📅 Tag</b>, 3) darunter auf den Knopf <b>Bus-Check-in</b>. Der gelbe Rahmen zeigt dir den nächsten Knopf.', hl: [menu('admin'), '[data-wz=off]', atab('day'), chip('Bus-Check-in')], ok: () => vis('[data-act=busStart]') || vis('[data-act=busStop]') },
    { t: 'Check-in starten', say: 'Pro Bus legst du einen <b>Bus-Leiter</b> fest und wählst die Dauer. Tippe dann auf <b>Check-in starten</b>.', hl: ['[data-act=busStart]'], ok: () => { const d = get('days', 'd_demo'); return !!(d && d.bus && d.bus.open); } },
    { t: 'QR-Code zeigen', say: 'Zeige im Bus den <b>QR-Code</b>: Tippe auf <b>QR-Code zeigen</b>. Er wechselt alle 20 Sekunden. Mitglieder scannen ihn oder tippen die 6 Ziffern ein. Schließe das Fenster danach wieder.', hl: ['[data-act=busShow]'], ok: wasClicked('[data-act=busShow]') },
    { t: 'Mitglieder checken ein', say: 'Mitglieder checken sich mit ihrem Handy ein. Tippe auf <b>Mitglieder checken ein</b>. In der Liste siehst du, <b>wer</b> eingecheckt ist und <b>wie</b>.', act: () => ({ label: '👥 Mitglieder checken ein', fn: () => { const t = Date.now(); [['u_max', 'Max Beispiel', 'geo'], ['u_tom', 'Tom Muster', 'qr']].forEach(([u, n, how]) => put('checkins', 'd_demo_' + u, { uid: u, name: n, day: 'd_demo', bus: 'b1', t, how })); FLAG.add('simbus'); } }), ok: () => FLAG.has('simbus') },
    { t: 'Jemanden selbst eintragen', say: 'Sophie hat ihr Handy vergessen. Scrolle zum Suchfeld unter „Bus-Check-in“, tippe <b>Sophie</b> ein und dann bei ihr auf <b>+ eintragen</b>.', hl: ['[data-pick]', '#abFind'], ok: () => vals('checkins').some(c => c.uid === 'u_sophie') },
    { t: 'Check-in beenden', say: 'Wenn alle drin sind, tippe auf <b>Beenden</b> und halte im Fenster <b>Beenden</b> kurz gedrückt, bis der Balken voll ist.', hl: ['[data-act=busStop]'], ok: () => { const d = get('days', 'd_demo'); return !!(d && d.bus && d.bus.open === false); } },
    { t: 'Geschafft! 🎉', say: 'So läuft der Bus-Check-in. Tippe auf <b>Übung beenden</b>, um zur echten App zurückzukehren.', ok: () => true }
  ] },
  lager: { title: '📦 Admin: Lager', steps: [
    { t: 'Lager öffnen', say: adminIntro + ' Dann so: 1) auf <b>Alle Admin-Funktionen</b> (falls du noch im Tagesmodus bist), 2) oben im Bereichs-Menü (Knopf mit ▾) <b>🍺 Getränke</b>, 3) darunter auf den Knopf <b>Lager</b>. Der gelbe Rahmen zeigt dir den nächsten Knopf. Danach siehst du pro Getränk den Bestand, <b>Spezi</b> liegt unter dem Mindestbestand.', hl: [menu('admin'), '[data-wz=off]', atab('drinks'), chip('Lager')], ok: () => vis('details[data-k=lgBook] > summary') },
    { t: 'Wareneingang', say: 'Ihr habt Spezi gekauft. Klappe <b>Buchen</b> auf. Wähle <b>Wareneingang</b>, Getränk <b>Spezi</b>, Menge <b>12</b> (ein Kasten) und tippe auf <b>Eingang buchen</b>.', hl: [lgHl('in')], ok: () => vals('stockmv').some(m => m.type === 'in' && m.p === 'p_spezi') },
    { t: 'Entnahme', say: 'Für ein Vereinsfest werden <b>10 Radler</b> entnommen. Wähle <b>Entnahme</b>, Getränk <b>Radler</b>, Menge <b>10</b> und tippe auf <b>Entnahme buchen</b>.', hl: [lgHl('out')], ok: () => vals('stockmv').some(m => m.type === 'out' && m.p === 'p_radler') },
    { t: 'Inventur', say: 'Beim Nachzählen sind nur <b>27 Wasser</b> da (die App führt 30). Wähle <b>Inventur</b>, Getränk <b>Wasser</b>, Menge <b>27</b> und tippe auf <b>Bestand setzen</b>.', hl: [lgHl('inv')], ok: () => vals('stockmv').some(m => m.type === 'inv' && m.p === 'p_wasser') },
    { t: 'Verlauf', say: 'Jede Bewegung steht im <b>Verlauf</b>. Klappe weiter unten <b>Verlauf</b> auf und tippe auf <b>Verlauf laden</b>, um zu sehen, wer wann was gebucht hat.', hl: ['[data-lg=log]', 'details[data-k=lgLog] > summary'], ok: wasClicked('[data-lg=log]') },
    { t: 'Geschafft! 🎉', say: 'Das Lager ist gepflegt. Einladen und Rest eines Tages buchst du nicht hier, das macht der Tagesmodus automatisch. Tippe auf <b>Übung beenden</b>.', ok: () => true }
  ] }
  ,kasse: { title: '💶 Kasse: Zahlungen', steps: [
    { t: 'Kasse öffnen', say: 'Tippe unten in der Leiste auf <b>Kasse</b>. Dort siehst du <b>alle Personen</b> mit Kosten, Bezahlt und Offen.', hl: [menu('kasse')], ok: () => vis('#extra .khero') },
    { t: 'Person öffnen', say: 'Oben stehen Gesamtkosten, bezahlt und <b>offen</b>. Tippe auf die Zeile von <b>Opa Karl</b>, um seine Zahlungen zu sehen.', hl: ['details[data-k=kau_karl] > summary'], ok: () => { const d = document.querySelector('details[data-k=kau_karl]'); return !!(d && d.open); } },
    { t: 'Zahlung buchen', say: 'Opa Karl gibt dir <b>5 €</b> in bar. Tippe auf <b>Zahlung buchen</b>, trage <b>5</b> ein und bestätige. Sein offener Betrag sinkt.', hl: ['details[data-k=kau_karl] [data-xa=kaPay]', 'details[data-k=kau_karl] > summary'], ok: () => vals('pays').some(p => p.uid === 'u_karl' && +p.amt === 5) },
    { t: 'Alles bezahlt', say: 'Sophie bezahlt ihren <b>ganzen Betrag</b>. Öffne ihre Zeile und tippe auf <b>✓ Alles bezahlt</b>. Die App bucht genau den offenen Betrag. Ein <b>Kommentar</b> ist möglich, zum Beispiel „bar bekommen“. Den <b>internen Kommentar</b> 🔒 sieht das Mitglied nicht.', hl: ['details[data-k=kau_sophie] [data-xa=kaAll]', 'details[data-k=kau_sophie] > summary'], ok: () => vals('pays').some(p => p.uid === 'u_sophie') },
    { t: 'Storno', say: 'Bei <b>Tom</b> wurden aus Versehen <b>10 €</b> gebucht (er schuldet nur 1,50 €). Öffne seine Zeile, tippe bei der Zahlung auf <b>Stornieren</b>, gib einen <b>Grund</b> ein (z. B. „Falsch gebucht“) und bestätige. Die Zahlung bleibt durchgestrichen mit Grund sichtbar, die Getränke-Buchungen bleiben unverändert.', hl: ['details[data-k=kau_tom] [data-xa=kaDel]', 'details[data-k=kau_tom] > summary'], ok: () => !vals('pays').some(p => p.uid === 'u_tom' && !p.storno) },
    { t: 'Antrag auf Begleichung', say: 'Mitglieder können ihre Zahlung in der App <b>beantragen</b>. Neue Anträge zeigt dir die 🔔 Glocke, und oben in der Kasse stehen sie unter <b>Anträge auf Begleichung</b>. Max hat <b>3 €</b> beantragt: Tippe auf <b>✓ Zahlung buchen</b> und bestätige.', hl: ['[data-xa=kaPrOk]', '#bellBtn'], ok: () => vals('payreq').some(p => p.uid === 'u_max' && p.status === 'ok') && vals('pays').some(p => p.uid === 'u_max' && +p.amt === 3 && /^auf Antrag/.test(p.note)) },
    { t: 'Kassenzettel', say: 'Admins legen manchmal Geld aus und schicken dir den <b>Kassenzettel</b>. Oben in der Kasse steht er unter <b>Kassenzettel zu überweisen</b>. Tippe ihn an: Du siehst Foto, Betrag und Bankdaten mit QR-Code. Tippe nach dem Überweisen auf <b>Als bezahlt eintragen</b> und bestätige.', hl: ['[data-bona=paid]', '#bonK [data-bon]'], ok: () => vals('kzettel').some(b => b.st === 'paid') },
    { t: 'Rechnung', say: 'Öffne die Zeile von <b>Opa Karl</b> und tippe auf <b>🧾 Rechnung</b>. Wähle <b>Text kopieren</b> und <b>Erstellen</b>. Die Rechnung bekommt eine <b>laufende Nummer</b> (R-Jahr-0001); dieselbe Rechnung behält ihre Nummer.', hl: ['details[data-k=kau_karl] [data-xa=kaInv]', 'details[data-k=kau_karl] > summary'], ok: () => vals('rechnungen').length > 0 },
    { t: 'Zahlung anfordern', say: 'Oma Gerda hat noch nicht bezahlt. Öffne ihre Zeile und tippe auf <b>📨 Zahlung anfordern</b>. Nach dem Betrag siehst du eine Vorschau und kannst den Text ändern. Sie bekommt ein großes Pop-up und muss es als gelesen bestätigen. In der Kasse siehst du, ob sie es gelesen hat. Jede Aufforderung hat eine <b>Nummer</b> (Z-Jahr-0001) für den Verwendungszweck. Gibst du sie vom Kontoauszug oben in die Suche ein, findest du sofort die Person.', hl: ['details[data-k=kau_gerda] [data-xa=kaAsk]', 'details[data-k=kau_gerda] > summary'], ok: () => vals('payask').some(a => a.uid === 'u_gerda') },
    { t: 'An alle auffordern', say: 'Tippe oben auf <b>📨 An alle auffordern</b>. Jede Person mit offenem Betrag bekommt ihren eigenen Betrag gemeldet. Wer schon eine Aufforderung hat, ist nicht angehakt, und du kannst weitere Personen abwählen. Tippe auf <b>Weiter</b>. In der <b>Vorschau</b> kannst du den Text ändern. Tippe dann auf <b>Senden</b>.', hl: ['[data-xa=kaAskAll]'], ok: () => vals('payask').length >= 3 },
    { t: 'Familien', say: 'Mitglieder können sich zu einer <b>Familie</b> zusammentun: Jede Person bucht selbst, eine bezahlt für alle. Tippe auf <b>Familie simulieren</b>. In der Kasse steht dann nur noch <b>eine Zeile</b> für Max mit allen Beträgen zusammen. Öffne sie, um die Personen einzeln zu sehen. Buchst du dort eine Zahlung, teilt die App sie selbst auf.', act: () => get('fam', 'DEMO_ME') ? null : { label: '👪 Familie simulieren', fn: () => { put('fam', 'DEMO_ME', { payer: 'u_max', st: 'ok', t: Date.now(), at: Date.now(), n: 'Lena Müller', pn: 'Max Beispiel' }); setTimeout(() => { const b = document.querySelector('[data-xa=kaRefresh]'); if (b) b.click(); }, 50); } }, hl: ['details[data-k=kau_max] > summary'], ok: () => { const d = document.querySelector('details[data-k=kau_max]'); return !!(d && d.open && d.querySelector('[data-k^=kf]')); } },
    { t: 'Excel-Kassenliste', say: 'Tippe oben auf <b>📊 Excel-Export</b>: Du bekommst eine Liste mit Kosten, Bezahlt und Offen pro Person sowie alle Zahlungen.', hl: ['[data-xa=kaExcel]'], ok: wasClicked('[data-xa=kaExcel]') },
    { t: 'Geschafft! 🎉', say: 'So führst du die Kasse. Mitglieder sehen ihren eigenen offenen Betrag unter „Konto“ → „Kosten und Buchungen“. Tippe auf <b>Übung beenden</b>.', ok: () => true }
  ] }
};
export const TRACK_LIST = Object.keys(TRACKS).map(k => [k, TRACKS[k].title]);

export function startGuide(track, exit) {
  const tr = TRACKS[track]; if (!tr) return;
  const KEY = 'wex_demo_i_' + track; let i = Math.min(+sessionStorage.getItem(KEY) || 0, tr.steps.length - 1), mini = false, hlEl = null, lastHl = null;
  const css = document.createElement('style');
  css.textContent = '#coach{position:fixed;left:12px;right:12px;bottom:calc(var(--nb,0px) + 8px);max-width:616px;margin:0 auto;z-index:96;background:var(--white,#fff);color:var(--ink,#111);border:1.5px solid var(--line,#ccc);border-top:4px solid var(--wy,#f5c000);border-radius:16px;box-shadow:0 10px 30px rgba(0,0,0,.4);padding:12px 14px;font-size:.93rem;line-height:1.4}' +
    '#coach .co-top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px}#coach .co-badge{font-size:.72rem;font-weight:800;background:var(--wy,#f5c000);color:#141414;border-radius:999px;padding:3px 9px}#coach .co-n{font-size:.76rem;color:var(--mu,#666)}' +
    '#coach h4{font-size:1rem;margin:2px 0}#coach .co-say{max-height:34vh;overflow:auto}#coach .co-nav{display:flex;gap:8px;justify-content:space-between;margin-top:8px;flex-wrap:wrap}#coach .co-act{margin-top:8px}' +
    '#coach .b{padding:10px 14px;font-size:.92rem;border-radius:12px}.co-hl{outline:3px solid #f5c000 !important;outline-offset:2px;border-radius:8px;animation:coPulse 1.4s ease-in-out infinite}@keyframes coPulse{50%{outline-color:#e07a00}}body.demo-on{padding-bottom:230px}#coachSpot{position:fixed;z-index:95;pointer-events:none;border-radius:14px;box-shadow:0 0 0 100vmax rgba(0,0,0,.62);outline:4px solid #f5c000;transition:all .15s}#coachSpot b{position:absolute;left:50%;transform:translateX(-50%);white-space:nowrap;background:#f5c000;color:#111;border-radius:999px;padding:5px 12px;font-size:.95rem;animation:coBob .8s ease-in-out infinite}#coachSpot b.up{bottom:calc(100% + 10px)}#coachSpot b.dn{top:calc(100% + 10px)}@keyframes coBob{50%{margin-top:6px}}#coach .co-wait{animation:coPulse2 1s ease-in-out infinite}@keyframes coPulse2{50%{box-shadow:0 0 0 5px rgba(245,192,0,.6)}}#coach.co-low{top:8px;bottom:auto;z-index:300}';
  document.head.appendChild(css); document.body.classList.add('demo-on');
  const box = document.createElement('div'); box.id = 'coach'; document.body.appendChild(box);
  let hintMsg = '', since = Date.now(), autoDone = false, actHl = false;
  function render() {
    const st = tr.steps[i], ok = !!st.ok(), a = st.act ? st.act() : null, low = overlay(); box.classList.toggle('co-low', low);
    const helpHTML = ok ? '' : '<div class="co-act"><button class="b' + (Date.now() - since > 20000 ? ' co-wait' : '') + '" data-co="help">👀 Zeig mir, wo ich tippen soll</button></div>' + (hintMsg ? '<div class="co-say" style="margin-top:6px">' + hintMsg + '</div>' : '');
    box.innerHTML = '<div class="co-top"><span class="co-badge">🎓 ÜBUNG – Beispieldaten</span><span class="co-n">Schritt ' + (i + 1) + '/' + tr.steps.length + '</span><span style="display:flex;gap:6px"><button class="b sm" data-co="min">' + (mini ? '▲' : '▼') + '</button><button class="b sm" data-co="exit">Beenden</button></span></div>' +
      (low ? '<h4>' + st.t + (ok ? ' ✓' : '') + '</h4>' : mini ? '' : '<h4>' + st.t + (ok ? ' ✓' : '') + '</h4><div class="co-say">' + st.say + '</div>' + (a ? '<div class="co-act"><button class="b' + (actHl ? ' co-hl' : '') + '" data-co="act">' + a.label + '</button></div>' : '') +
        helpHTML + '<div class="co-nav"><button class="b" data-co="prev"' + (i === 0 ? ' disabled' : '') + '>◀ Zurück</button><button class="b ' + (ok ? 'pri go' : '') + '" data-co="' + (i === tr.steps.length - 1 ? 'exit' : 'next') + '"' + (ok ? '' : ' disabled') + '>' + (i === tr.steps.length - 1 ? 'Übung beenden' : 'Weiter ▶') + '</button></div>');
  }
  // freier Bereich zwischen fest stehender Kopfzeile oben und Hinweiskarte
  function freeWindow() {
    let top = 0; document.querySelectorAll('body *').forEach(e => { if (e.id === 'coach' || e.id === 'coachSpot' || box.contains(e)) return; const cs = getComputedStyle(e); if ((cs.position === 'sticky' || cs.position === 'fixed') && cs.display !== 'none') { const r = e.getBoundingClientRect(); if (r.top < innerHeight * 0.45 && r.height > 20 && r.bottom > top && r.bottom < innerHeight * 0.7 && r.width > innerWidth * 0.5) top = r.bottom; } });
    const cr = box.getBoundingClientRect();
    return box.classList.contains('co-low') ? [cr.bottom + 8, innerHeight - 8] : [top + 8, cr.top - 8];
  }
  function ensureVisible(el) {
    const [a, b] = freeWindow(), r = el.getBoundingClientRect(); if (b - a < 40) return;
    if (r.top >= a && r.bottom <= b) return;
    const d = r.height >= b - a ? r.top - a : r.top + r.height / 2 - (a + b) / 2; window.scrollBy({ top: d, behavior: 'smooth' });
  }
  let spot = null, spotT = 0, spotH = 0;
  function hideSpot() { if (spot) { spot.remove(); spot = null; } clearInterval(spotT); clearTimeout(spotH); }
  function showSpot() {
    hideSpot(); const st = tr.steps[i]; let el = null;
    (st.hl || []).some(h => { const e = typeof h === 'function' ? h() : [...document.querySelectorAll(h)].find(shown); if (e) { el = e; return true; } return false; });
    if (!el && st.act && st.act() && !st.ok()) { actHl = true; hintMsg = '👆 Tippe hier in der Karte auf <b>' + st.act().label + '</b>.'; sig = ''; tick(); return; }
    if (!el) { hintMsg = 'Ich sehe den Knopf gerade nicht. Scrolle ein Stück nach oben oder unten, oder gehe mit „Zurück“ einen Schritt zurück.'; sig = ''; tick(); return; }
    hintMsg = ''; ensureVisible(el);
    spot = document.createElement('div'); spot.id = 'coachSpot'; spot.innerHTML = '<b>👆 Hier tippen</b>'; document.body.appendChild(spot);
    const place = () => { if (spot && !el.isConnected) { el = null; (st.hl || []).some(h => { const e = typeof h === 'function' ? h() : [...document.querySelectorAll(h)].find(shown); if (e) { el = e; return true; } return false; }); } if (!spot || !el) return hideSpot(); /* App hat neu gezeichnet: gleichen Knopf neu suchen */ const r = el.getBoundingClientRect(), [wa] = freeWindow(), lab = spot.firstChild; spot.style.cssText = 'left:' + (r.left - 6) + 'px;top:' + (r.top - 6) + 'px;width:' + (r.width + 12) + 'px;height:' + (r.height + 12) + 'px'; const up = r.top - wa > 50; lab.className = up ? 'up' : 'dn'; lab.textContent = up ? '👇 Hier tippen' : '👆 Hier tippen'; };
    place(); spotT = setInterval(place, 150); spotH = setTimeout(hideSpot, 9000);
  }
  document.addEventListener('click', e => { if (spot && !(e.target.closest && e.target.closest('#coach'))) hideSpot(); }, true);
  let sig = '';
  function tick() {
    const st = tr.steps[i], ok = !!st.ok(), a = st.act ? (st.act() || {}).label || '' : '', s = i + '|' + ok + '|' + a + '|' + mini + '|' + overlay();
    if (s !== sig) { sig = s; render(); }
    // Hervorhebung: erstes passende sichtbare Element
    let el = null; (st.hl || []).some(h => { const e = typeof h === 'function' ? h() : [...document.querySelectorAll(h)].find(shown); if (e) { el = e; return true; } return false; });
    if (ok) el = null;
    if (el !== hlEl) { if (hlEl) hlEl.classList.remove('co-hl'); hlEl = el; if (el) { el.classList.add('co-hl'); if (el !== lastHl) { lastHl = el; ensureVisible(el); } } }
    const ph = box.offsetHeight + 24; if (document.body.dataset.coPh !== String(ph)) { document.body.dataset.coPh = ph; document.body.style.paddingBottom = ph + 'px'; }
    if (!ok && !autoDone && Date.now() - since > 25000 && !overlay()) { autoDone = true; sig = ''; showSpot(); }
  }
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-co]'); if (!b) return; const k = b.dataset.co, st = tr.steps[i];
    if (k === 'exit') return exit();
    if (k === 'help') return showSpot();
    if (k === 'min') mini = !mini; else if (k === 'prev' && i > 0) { i--; lastHl = null; since = Date.now(); autoDone = false; hintMsg = ''; actHl = false; hideSpot(); } else if (k === 'next' && st.ok() && i < tr.steps.length - 1) { i++; lastHl = null; since = Date.now(); autoDone = false; hintMsg = ''; actHl = false; hideSpot(); } else if (k === 'act' && (actHl = false, hintMsg = '', true) && st.act) st.act().fn();
    sessionStorage.setItem(KEY, i); sig = ''; tick();
  });
  setInterval(tick, 400); tick();
}
