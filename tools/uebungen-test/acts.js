module.exports = {
  member: [
    async () => {},
    async H => { await H.tap('[data-plus="p_bier"]'); await H.tap('[data-plus="p_spezi"]'); },
    async H => { console.log('   hl vor Wasser:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 60))); await H.tap('[data-plus="p_wasser"]'); console.log('   hl nach Wasser:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80))); await H.tap('[data-undo][data-up="p_wasser"]'); },
    async H => { await H.hlTap(); await H.hlTap(); },
    async H => { await H.act(); console.log('   hl:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80))); await H.hlTap(); },
    async H => { console.log('   hl:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80))); await H.hlTap(); console.log('   hl:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80))); await H.hlTap(); await H.p.waitForTimeout(500);
      for (let k = 0; k < 3; k++) { const d = H.p.locator('#dlg:visible, #modal:visible'); if (!(await d.count())) break; const b = d.locator('button.pri, button.b.pri, button:has-text("Weiter"), button:has-text("Senden"), button:has-text("Beantragen")').filter({ visible: true }).last(); console.log('   Dialog-Knopf:', await b.textContent().catch(() => '?')); await b.click().catch(() => {}); await H.p.waitForTimeout(700); } },
    async H => { await H.p.locator('#sbar [data-s=konto]').click(); await H.p.waitForTimeout(500); if (!(await H.p.locator('[data-xa=kFam]:visible').count())) await H.tap('[data-xa=kHub]'); await H.tap('[data-xa=kFam]'); await H.tap('[data-xa=famAdd]'); await H.tap('.wexpR[data-u=u_tom]'); await H.p.click('#dlgOk'); await H.p.waitForTimeout(900); await H.act(); },
    async H => { await H.p.waitForTimeout(800); await H.tap('[data-xa=famKidAdd]'); await H.p.fill('#inV', 'Mia'); await H.p.click('#inF [type=submit]'); await H.p.waitForTimeout(600); },
    async H => { console.log('   hl vorher:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 60))); await H.act(); await H.p.locator('#sbar [data-s=home]').click(); await H.p.waitForTimeout(600); await H.tap('[data-plus="p_radler"]'); await H.act(); },
    async H => { console.log('   hl vorher:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 60))); await H.hlTap(); await H.p.waitForTimeout(600);
      const sel = H.p.locator('select:visible').nth(1); const v = await sel.evaluate(s => [...s.options].find(o => o.value)?.value); await sel.selectOption(v); await H.p.getByRole('button', { name: 'Antrag senden' }).click(); await H.p.waitForTimeout(800); },
    async H => {},
  ]
};
module.exports.membus = [
  async H => { await H.hlTap(); await H.p.waitForTimeout(1500); },
  async H => { await H.act(); console.log('   hl nach Runde:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 60))); await H.hlTap(); await H.p.waitForTimeout(600); await H.p.keyboard.type('482193'); await H.p.getByRole('button', { name: 'Einchecken' }).click(); await H.p.waitForTimeout(1000); },
  async H => { await H.act(); await H.p.waitForTimeout(1000); console.log('   hl nach Leiter:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80))); await H.p.locator('#lbFind').fill('Karl'); await H.p.waitForTimeout(800); console.log('   hl nach Suche:', await H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80))); await H.hlTap(); await H.p.waitForTimeout(800); },
  async H => {},
];
const hlOf = H => H.p.evaluate(() => document.querySelector('.co-hl')?.outerHTML.slice(0, 80));
module.exports.admin = [
  async H => { await H.hlTap(); await H.p.waitForTimeout(1200); },
  async H => { console.log('   hl:', await hlOf(H)); await H.p.locator('#ndPlace').fill('Umzug Rottenburg'); await H.tap('[data-act=createDay]'); await H.p.waitForTimeout(1200); },
  async H => {  console.log('   hl:', await hlOf(H)); for (const pid of ['p_bier', 'p_spezi']) { const b = H.p.locator('[data-chk="' + pid + '"][data-d="1"]'); if (await b.count()) { await b.first().click(); await H.p.waitForTimeout(300); } } console.log('   spot-Test:', await H.p.locator('#coach [data-co=help]').click().then(() => H.p.waitForTimeout(400)).then(() => H.p.evaluate(() => document.getElementById('coachSpot')?.textContent || ('kein Spot: ' + document.querySelector('#coach').innerText.slice(-200).replace(/\n/g, ' '))))); await H.p.mouse.click(5, 300); await H.p.waitForTimeout(300);
    console.log('   Werte:', await H.p.evaluate(() => [...document.querySelectorAll('[data-chkset]')].map(i => i.dataset.chkset + '=' + i.value).join(' ')));
    await H.hlTap(); await H.p.waitForTimeout(600); console.log('   sichtbare Dialoge:', await H.p.evaluate(() => ['dlg', 'modal', 'sheet'].filter(id => { const e = document.getElementById(id); return e && !e.hidden; }).join(',')));  for (let k = 0; k < 2; k++) { const d = H.p.locator('#dlg:visible'); if (!(await d.count())) break; console.log('   Dialog:', (await d.innerText()).slice(0, 120).replace(/\n/g, ' ')); await d.locator('button.pri').last().click(); await H.p.waitForTimeout(800); } },
];
const dlgOk = async H => { for (let k = 0; k < 3; k++) { const d = H.p.locator('#dlg:visible'); if (!(await d.count())) break; console.log('   Dialog:', (await d.innerText()).slice(0, 100).replace(/\n/g, ' ')); const btn = d.locator('button').filter({ visible: true }).last(); const cls = await btn.getAttribute('class'); console.log('   -> tippe', await btn.innerText(), cls); if (/hold/.test(cls || '')) { const r = await btn.boundingBox(); await H.p.mouse.move(r.x + 10, r.y + 10); await H.p.mouse.down(); await H.p.waitForTimeout(1300); await H.p.mouse.up(); } else await btn.click(); await H.p.waitForTimeout(800); } };
module.exports.admin.push(
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { await H.act(); await H.p.waitForTimeout(800); },
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H));  await H.act(); await H.p.waitForTimeout(800); console.log('   hl nach Zahlen:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => {},
);
module.exports.adminbus = [
  async H => { for (let k = 0; k < 5; k++) { const h = await hlOf(H); console.log('   hl:', h); if (!h) break; await H.hlTap(); await H.p.waitForTimeout(900); }  },
];
module.exports.adminbus.push(
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(600); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(800); await H.p.keyboard.press('Escape'); const x = H.p.locator('#modal:visible button:has-text("Schließen"), #modal:visible .x, #modal:visible [data-close]').first(); if (await x.count()) await x.click().catch(() => {}); await H.p.waitForTimeout(600); console.log('   Overlay offen:', await H.p.evaluate(() => ['modal', 'dlg', 'sheet', 'bcOv'].filter(id => { const e = document.getElementById(id); return e && !e.hidden; }).join(','))); },
  async H => { await H.act(); await H.p.waitForTimeout(800); },
  async H => { console.log('   hl:', await hlOf(H)); await H.p.locator('#abFind').fill('Sophie'); await H.p.waitForTimeout(700); console.log('   hl nach Suche:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(800); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(600); await dlgOk(H); },
  async H => {},
);
module.exports.lager = [
  async H => { for (let k = 0; k < 5; k++) { const h = await hlOf(H); console.log('   hl:', h); if (!h) break; await H.hlTap(); await H.p.waitForTimeout(900); }  },
];
const lgBook = (type, pid, n) => async H => {
  console.log('   hl:', await hlOf(H));
  const sum = H.p.locator('details[data-k=lgBook] > summary'); if (!(await H.p.evaluate(() => document.querySelector('details[data-k=lgBook]')?.open))) { await sum.click(); await H.p.waitForTimeout(400); }
  console.log('   hl nach Aufklappen:', await hlOf(H));
  await H.tap('[data-lgt=' + type + ']');
  const box = H.p.locator('details[data-k=lgBook]');
  console.log('   Felder:', await box.evaluate(b => [...b.querySelectorAll('select,input')].filter(e => e.offsetParent).map(e => (e.id || e.name || e.tagName) + ':' + e.type).join(' ')));
  await box.locator('select').filter({ visible: true }).first().selectOption(pid);
  await box.locator('input[type=number], input[inputmode=numeric]').filter({ visible: true }).first().fill(String(n));
  console.log('   Buchen-Knopf:', await H.p.locator('[data-lg=book]').innerText());
  await H.tap('[data-lg=book]'); await dlgOk(H);
};
module.exports.lager.push(lgBook('in', 'p_spezi', 12), lgBook('out', 'p_radler', 10), lgBook('inv', 'p_wasser', 27),
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); },
  async H => {});
const kRow = async (H, who) => { const open = await H.p.evaluate(w => document.querySelector('details[data-k=kau_' + w + ']')?.open, who); if (!open) { await H.tap('details[data-k=kau_' + who + '] > summary'); } };
const typeDlg = async (H, v) => { const i = H.p.locator('#dlg input:visible').first(); if (await i.count()) { await i.fill(String(v)); } };
module.exports.kasse = [
  async H => { await H.hlTap(); await H.p.waitForTimeout(1200); },
  async H => { await H.hlTap(); },
  async H => { await kRow(H, 'karl'); console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await typeDlg(H, 5); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H)); await kRow(H, 'sophie'); console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { await kRow(H, 'tom'); console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await H.p.locator('#dlg input:visible, #dlg textarea:visible').first().fill('Falsch gebucht'); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H));  const b = H.p.locator('[data-xa=kaPrOk]').filter({ visible: true }).first(); await b.scrollIntoViewIfNeeded(); await b.click(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H)); await H.p.locator('#bonK [data-bon]').click(); await H.p.waitForTimeout(1500); console.log('   hl:', await hlOf(H), '| Foto:', await H.p.locator('[data-bonz] img').count()); await H.p.screenshot({ path: '/tmp/ueb_bon.png' }); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { await kRow(H, 'karl'); console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(600);  await dlgOk(H); const m = H.p.locator('#modal:visible'); if (await m.count()) { console.log('   Modal:', (await m.innerText()).slice(0, 200).replace(/\n/g, ' ')); } },
];
module.exports.kasse.push(
  async H => { await kRow(H, 'gerda'); console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(500); await dlgOk(H); },
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(600); console.log('   Dialog:', await H.p.locator('#dlg:visible, #modal:visible').first().innerText().catch(() => '-').then(t => t.slice(0, 250).replace(/\n/g, ' '))); const o = H.p.getByText('Nur ohne Aufforderung'); if (await o.count()) await o.first().click(); await H.p.waitForTimeout(300); const s = H.p.locator('#dlg:visible button, #modal:visible button').filter({ hasText: 'Senden' }); if (await s.count()) await s.last().click(); await H.p.waitForTimeout(800); await dlgOk(H); },
  async H => { await H.act(); await H.p.waitForTimeout(1500); await kRow(H, 'max'); await H.p.waitForTimeout(500); },
  async H => { console.log('   hl:', await hlOf(H)); await H.hlTap(); await H.p.waitForTimeout(800); await dlgOk(H); },
  async H => {},
);
