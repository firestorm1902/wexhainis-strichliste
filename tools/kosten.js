#!/usr/bin/env node
/* Passt die Kosten-Schätzung der Admin-App noch zu den Server-Funktionen?   node tools/kosten.js [Ordner von wexhainis-admin]
   Vergleicht KO_FN, KO_JOBS und KO_RUNS mit functions/. KO_SRVR (Lesevorgänge der geplanten Läufe) und KO_APPS von Hand prüfen.
   Braucht acorn wie geaendert.js. Ende mit 1, wenn etwas nicht passt. */
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const root = path.join(__dirname, '..'), fdir = path.join(root, 'functions'), adm = process.argv[2] || path.join(root, '..', 'wexhainis-admin');
const html = fs.readFileSync(path.join(adm, 'index.html'), 'utf8'), k = n => +(html.match(new RegExp('\\b' + n + ' = (\\d+)')) || [])[1];
const names = execFileSync('node', [path.join(__dirname, 'geaendert.js'), '--namen', fdir], { encoding: 'utf8' }).split(/[\s,]+/).filter(Boolean);
const perDay = s => { let m = s.match(/^every (\d+) minutes?$/) || s.match(/^\*\/(\d+) \* \* \* \*$/); if (m) return 1440 / m[1]; if ((m = s.match(/^every (\d+) hours?$/))) return 24 / m[1]; if (/^every day \d/.test(s)) return 1; return NaN; };
const jobs = fs.readdirSync(fdir).filter(f => f.endsWith('.js')).flatMap(f => [...fs.readFileSync(path.join(fdir, f), 'utf8').matchAll(/\bschedule: '([^']+)'/g)].map(m => m[1]));
const odd = jobs.filter(s => isNaN(perDay(s))), runs = Math.round(jobs.filter(s => !odd.includes(s)).reduce((a, s) => a + perDay(s), 0));
let bad = 0; const row = (n, is, want, tol) => { const ok = Math.abs(is - want) <= (tol || 0); if (!ok) bad++; console.log((ok ? 'ok      ' : 'ANPASSEN ') + n + ': Admin-App ' + is + ', Server ' + want); };
row('KO_FN', k('KO_FN'), names.length); row('KO_JOBS', k('KO_JOBS'), jobs.length); row('KO_RUNS', k('KO_RUNS'), runs, runs * 0.02);
odd.forEach(s => { bad++; console.log('ANPASSEN Zeitplan unbekannt, KO_RUNS von Hand prüfen: ' + s); });
process.exit(bad ? 1 : 0);
