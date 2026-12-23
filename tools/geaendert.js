#!/usr/bin/env node
/* Welche Server-Funktionen haben sich geändert?   node tools/geaendert.js <alter functions-Ordner> <neuer functions-Ordner>
   Ausgabe: kommagetrennte Namen für „firebase deploy --only“, leer = keine, „ALLE“ = alles veröffentlichen.
   Für jede Funktion wird ihr Code samt allem, was sie (auch über mehrere Ecken und Dateien) beim Namen nennt, verglichen.
   Namen gelten zuerst in der eigenen Datei, „x.name“ und Unbekanntes in allen: lieber eine Funktion zu viel als eine zu wenig.
   Kommentare zählen nicht. Mit --namen <Ordner>: alle gefundenen Funktionen (der Ablauf vergleicht sie mit den echten). */
const fs = require('fs'), path = require('path'), acorn = require('acorn');
const FN = /^on(Schedule|Request|Call|Document|Object)/;
function scan(dir) {
  const defs = new Map(), fns = new Map(), rest = [], files = {};
  const own = new Set(), add = (m, k, v) => { if (!m.has(k)) m.set(k, []); m.get(k).push(v); };
  for (const f of fs.readdirSync(dir).filter(x => x.endsWith('.js')).sort()) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8'), toks = [];
    const ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', onToken: toks });
    const unit = n => { const t = toks.filter(x => x.start >= n.start && x.end <= n.end); return { t: t.map(x => src.slice(x.start, x.end)).join(' '), f, ids: new Set(t.map((x, i) => x.type.label === 'name' ? (i && /^\??\.$/.test(t[i - 1].type.label) ? '.' : '') + x.value : '').filter(Boolean)), req: [...src.slice(n.start, n.end).matchAll(/require\('\.\/([\w-]+)'\)/g)].map(m => m[1] + '.js') }; };
    const callee = n => n && n.type === 'CallExpression' && n.callee.type === 'Identifier' ? n.callee.name : '';
    const name = m => m.type === 'MemberExpression' && !m.computed ? m.property.name : m.type === 'Identifier' ? m.name : '';
    const pat = p => p.type === 'Identifier' ? [p.name] : p.type === 'ObjectPattern' ? p.properties.flatMap(x => pat(x.value || x.argument)) : p.type === 'ArrayPattern' ? p.elements.filter(Boolean).flatMap(pat) : p.type === 'AssignmentPattern' ? pat(p.left) : [];
    const factory = e => !e || !/Function/.test(e.type) ? null : e.body.type === 'BlockStatement' ? e.body.body : e.body.type === 'ObjectExpression' ? [{ type: 'ReturnStatement', argument: e.body }] : null;
    const walk = list => list.forEach(s => {
      if (s.type === 'FunctionDeclaration') return add(defs, s.id.name, unit(s));
      if (s.type === 'VariableDeclaration') return s.declarations.forEach(d => { const u = unit(d); pat(d.id).forEach(k => add(defs, k, u)); });
      if (s.type === 'ExpressionStatement' && s.expression.type === 'AssignmentExpression') {
        const { left, right } = s.expression, k = name(left);
        if (src.slice(left.start, left.end) === 'module.exports') { const b = factory(right); if (b) return walk(b); if (right.type === 'ObjectExpression') return right.properties.forEach(p => add(defs, p.key ? name(p.key) : '', unit(p))); }
        if (FN.test(callee(right))) return own.add(f), add(fns, k, unit(s));
        return add(defs, k, unit(s));
      }
      if (s.type === 'ReturnStatement' && s.argument && s.argument.type === 'ObjectExpression') return s.argument.properties.forEach(p => { if (!p.key) return; if (FN.test(callee(p.value))) { own.add(f); add(fns, name(p.key), unit(p)); } else add(defs, name(p.key), unit(p)); });
      if (s.type === 'ReturnStatement') return;
      if (s.type === 'BlockStatement') { const u = unit(s); s.body.forEach(x => { if (x.type === 'ExpressionStatement' && x.expression.type === 'AssignmentExpression') add(defs, name(x.expression.left), u); }); return; }
      const u = unit(s); if (/^Object \. assign \( exports/.test(u.t)) return;   // nur Einbinden der Dateien
      rest.push(u);                                                             // z. B. initializeApp(): gilt für alle
    });
    // Was index.js den anderen Dateien mitgibt: require('./claude')({ push: (...a) => pushSuper(...a) })
    (function inj(n) {
      if (!n || typeof n !== 'object') return; if (Array.isArray(n)) return n.forEach(inj);
      if (n.type === 'CallExpression' && n.callee.type === 'CallExpression' && n.callee.callee.name === 'require') n.arguments.filter(x => x.type === 'ObjectExpression').forEach(x => x.properties.filter(q => q.key && !q.shorthand).forEach(q => add(defs, name(q.key), Object.assign(unit(q), { inj: 1 }))));
      for (const k in n) if (k !== 'type') inj(n[k]);
    })(ast.body);
    walk(ast.body); files[f] = toks.map(x => src.slice(x.start, x.end)).join(' ');
  }
  const look = (u, i) => { const L = defs.get(i.replace('.', '')) || [], h = L.filter(d => d.f === u.f); return i[0] === '.' ? L.filter(d => !d.inj) : h.length ? h : L; };
  const out = {}, base = rest.map(u => u.t).join('\n');
  for (const [k, us] of fns) {
    const seen = new Set(), parts = [], todo = us.slice(), inc = new Set();
    while (todo.length) { const u = todo.pop(); if (seen.has(u)) continue; seen.add(u); parts.push(u.t); u.req.filter(f => !own.has(f)).forEach(f => inc.add(f)); u.ids.forEach(i => look(u, i).forEach(d => todo.push(d))); }
    rest.forEach(u => u.ids.forEach(i => look(u, i).forEach(d => { if (!seen.has(d)) { seen.add(d); parts.push(d.t); } })));
    out[k] = base + parts.sort().join('\n') + [...inc].sort().map(f => files[f]).join('\n');
  }
  return { out, pkg: fs.readFileSync(path.join(dir, 'package.json'), 'utf8') };
}
module.exports = scan;
if (require.main === module && process.argv[2] === '--namen') console.log(Object.keys(scan(process.argv[3]).out).sort().join('\n'));
else if (require.main === module) {
  const a = scan(process.argv[2]), b = scan(process.argv[3]), A = Object.keys(a.out), B = Object.keys(b.out);
  if (a.pkg !== b.pkg || A.some(k => !(k in b.out)) || !B.length) console.log('ALLE');   // neue Pakete oder entfernte Funktionen
  else console.log(B.filter(k => a.out[k] !== b.out[k]).map(k => 'functions:' + k).join(','));
}
