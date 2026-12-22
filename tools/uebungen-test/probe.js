// Startet eine Übung und meldet je Schritt: Titel, ok, welches hl sichtbar ist
const BASE = process.env.BASE || 'http://127.0.0.1:8793/wexhainis-strichliste/';
const { chromium } = require('playwright');
module.exports = async function open(track, mobile = true) {
  const b = await chromium.launch();
  const c = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: 'block', acceptDownloads: true } : { serviceWorkers: 'block' });
  const p = await c.newPage(); p.errs = []; p.on('pageerror', e => p.errs.push(e.message));
  await p.goto(BASE); await p.evaluate(t => { sessionStorage.setItem('wex_demo', t); }, track);
  await p.goto(BASE); await p.waitForTimeout(4000);
  p.state = async () => p.evaluate(() => { const c = document.getElementById('coach'); const hl = document.querySelector('.co-hl'); return { step: (c.querySelector('.co-n') || {}).textContent, t: (c.querySelector('h4') || {}).textContent, hl: hl ? (hl.outerHTML.slice(0, 90)) : null }; });
  p.next = async () => { const n = p.locator('#coach [data-co=next]'); if (await n.count() && await n.isEnabled()) { await n.click(); await p.waitForTimeout(700); return true; } return false; };
  p.help = async () => { await p.locator('#coach [data-co=help]').click().catch(() => {}); await p.waitForTimeout(500); return p.evaluate(() => document.getElementById('coachSpot') ? true : 'NEIN: ' + document.getElementById('coach').innerText.slice(-160).replace(/\n/g, ' ')); };
  p.br = b; return p;
};
