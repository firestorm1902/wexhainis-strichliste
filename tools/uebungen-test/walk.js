const open = require('./probe');
const fs = require('fs');
const [track, upto] = [process.argv[2], +(process.argv[3] || 99)];
const A = require('./acts')[track];
(async () => {
  const p = await open(track);
  const tap = async sel => { const l = p.locator(sel).filter({ visible: true }).first(); await l.scrollIntoViewIfNeeded().catch(() => {}); await l.click({ timeout: 4000 }); await p.waitForTimeout(600); };
  const hlTap = async () => { const ok = await p.evaluate(() => { const e = document.querySelector('.co-hl'); if (!e) return false; e.click(); return true; }); await p.waitForTimeout(700); return ok; };
  const act = async () => { await p.locator('#coach [data-co=act]').click(); await p.waitForTimeout(700); };
  const H = { p, tap, hlTap, act };
  for (let i = 0; i < A.length && i < upto; i++) {
    const s = await p.state();
    const ok0 = await p.evaluate(() => !document.querySelector('#coach [data-co=help]'));
    let spot = null; if (!ok0) { spot = await p.help(); await p.mouse.click(2, 2).catch(() => {}); await p.waitForTimeout(300); }
    let err = '';
    try { await A[i](H); } catch (e) { err = e.message.split('\n')[0]; }
    await p.waitForTimeout(500);
    const s2 = await p.state();
    console.log(`#${i + 1} ${s.t} | hl: ${s.hl ? s.hl.slice(0, 70) : '—'} | Zeig-mir: ${spot} | danach ok: ${/✓/.test(s2.t)}${err ? ' | FEHLER: ' + err : ''}`);
    if (!/✓/.test(s2.t)) { await p.screenshot({ path: '/tmp/uebung_' + track + '_' + (i + 1) + '.png' }); console.log('   STOP (nicht erfüllt)'); break; }
    if (!(await p.next())) { const isLast = await p.locator('#coach [data-co=exit]').count(); console.log(isLast ? '   ENDE' : '   Weiter gesperrt'); }
  }
  console.log('Seitenfehler:', p.errs.slice(0, 3)); await p.br.close();
})();
