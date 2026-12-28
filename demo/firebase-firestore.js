import { seed } from './seed.js';
const KEY='__fs';
try { if (!localStorage.getItem(KEY)) localStorage.setItem(KEY, JSON.stringify(seed(String(window.__DEMO || 'member')))); } catch (e) {}
const shared=()=>{ try{return JSON.parse(localStorage.getItem(KEY))||{};}catch(e){return {};} };
let pending=[]; // offline gepufferte Ops dieser Seite
const listeners=new Set();
const rid=()=>Math.random().toString(36).slice(2,12);
const deep=o=>JSON.parse(JSON.stringify(o));
function applyOp(st,op){
  const c=st[op.col]=st[op.col]||{};
  if(op.t==='del'){ delete c[op.id]; return; }
  if(op.t==='set'){ const base=op.merge&&c[op.id]?c[op.id]:{}; const d=deep(op.data);
    const mergeInto=(b,src,top)=>{ for(const k in src){ const v=src[k];
      if(v&&v.__inc!==undefined) b[k]=(b[k]||0)+v.__inc; else if(v&&v.__au) b[k]=[...(b[k]||[]),...v.__au]; else if(v&&v.__ts) b[k]=Date.now(); else if(v&&v.__del) delete b[k];
      else if(op.merge && v && typeof v==='object' && !Array.isArray(v)) { b[k]=(b[k]&&typeof b[k]==='object'&&!Array.isArray(b[k]))?b[k]:{}; mergeInto(b[k],v,false); }
      else b[k]=v; } };
    mergeInto(base,d,true); c[op.id]=base; return; }
  if(op.t==='upd'){
    if(!c[op.id]) return; const d=c[op.id];
    for(const k in op.data){ const parts=k.split('.'); let o=d; for(let i=0;i<parts.length-1;i++){ o=o[parts[i]]=o[parts[i]]||{}; } const last=parts[parts.length-1], v=op.data[k];
      if(v&&v.__inc!==undefined) o[last]=(o[last]||0)+v.__inc; else if(v&&v.__del) delete o[last]; else if(v&&v.__au) o[last]=[...new Set([...(o[last]||[]),...v.__au])]; else if(v&&v.__ts) o[last]=Date.now(); else o[last]=deep(v); }
  }
}
function resolve(d){ for(const k in d){ const v=d[k]; if(v&&v.__ts) d[k]=Date.now(); else if(v&&v.__inc!==undefined) d[k]=v.__inc; } return d; }
function view(){ const st=shared(); pending.forEach(op=>applyOp(st,op)); return st; }
function isPending(col,id){ return pending.some(o=>o.col===col&&o.id===id); }
function who(){ const uid=window.__mockUid, U=(view().users||{}), pr=U[uid]; const sup=false; const act=!!(pr&&!pr.blocked&&!pr.deleted&&pr.pending!==true); const adm=sup||(act&&pr.role==='admin'); return {uid,sup,act,adm,brd:!adm&&act&&pr.role==='vorstand',csh:!adm&&act&&pr.role==='kasse',rd:adm||(act&&pr.role==='vorstand'),pr}; }
const ALC=['bier','radler','wein','schnaps'];
window.__who=who;
function allowed(op){
  const w=who(); if(!w.uid) return false;
  const ex=(view()[op.col]||{})[op.id];
  if(op.col==='days' && op.t==='del'){ const d=ex||{}; const act=((view().meta||{}).state||{}).active; return w.adm && d.closed!==true && !('ended' in d) && act!==op.id; }
  if(op.col==='pays') return op.t==='set' ? (w.sup||(w.csh&&op.data.by===w.uid&&op.data.amt>0)) : (w.sup||w.csh);
  if(op.col==='fam'){ if(op.t==='del') return w.sup||w.csh||(ex&&ex.payer===w.uid); if(op.t==='upd') return (op.id===w.uid||(ex&&ex.payer===w.uid&&Object.keys(op.data).every(k=>k==='lim')))&&!!ex; return w.act&&op.data.payer===w.uid&&op.id!==w.uid&&op.data.st==='open'&&(!ex||['no','out'].includes(ex.st)); }
  if(op.col==='famkids') return op.id===w.uid&&w.act;
  if(op.col==='paynotes') return op.t==='del' ? (w.sup||w.csh) : ((w.sup||w.csh)&&op.data.by===w.uid&&!!op.data.text);
  if(op.col==='payreq'){ if(op.t==='set') return w.sup||(w.act&&op.data.uid===w.uid&&op.data.status==='open'&&op.data.amt>0); if(op.t==='del') return w.sup||w.csh||(ex&&ex.uid===w.uid&&ex.status==='open'); return w.sup||(w.csh&&['ok','no'].includes(op.data.status)); }
  if(op.col==='payask'){ if(op.t==='upd') return w.sup||w.csh||(ex&&ex.uid===w.uid&&Object.keys(op.data).every(k=>k==='readAt')); if(op.t==='del') return w.sup||w.csh; return w.sup||(w.csh&&op.data.by===w.uid&&op.id===op.data.uid&&op.data.amt>0); }
  if(op.col==='kzettel'){ if(op.t==='upd') return w.sup||w.csh||(ex&&ex.uid===w.uid); if(op.t==='del') return w.sup||(ex&&ex.uid===w.uid&&ex.st!=='paid'); return (w.adm||w.csh)&&op.data.uid===w.uid; }
  if(op.col==='kzettelImg'||op.col==='paydata') return w.adm||w.csh;
  if(op.col==='zahlnr') return op.t==='set' && !ex && (w.sup||w.csh) && op.data.by===w.uid && op.id===op.data.nr;
  if(op.col==='rechnungen') return op.t==='set' && !ex && (w.sup||(w.csh&&op.data.by===w.uid&&op.id===op.data.nr));
  if(op.col==='belege') return op.t==='set' && !ex && (w.sup||(w.csh&&op.data.by===w.uid&&op.id===op.data.nr));
  if(op.col==='dsum') return w.sup && !window.__oldRules;
  if(op.col==='meta' && !w.sup && op.data && Object.keys(op.data).some(k=>['eggs','epoch'].includes(k.split('.')[0]))) return false;
  if(['products','days','meta'].includes(op.col)) return w.adm;
  if(op.col==='config') return w.sup || (['party','backup','packlist'].includes(op.id) && w.adm) || (op.id==='kasse' && w.csh);
  if(op.col==='log') return op.t==='set' && !ex && op.data.uid===w.uid;
  if(op.col==='users'){
    if(op.t==='del') return w.sup;
    if(op.t==='set'&&!ex) return w.sup || op.id===w.uid && op.data.pending===true && Object.keys(op.data).every(k=>['name','email','t','pending','grp','dsgvo'].includes(k));
    if(w.sup) return true;
    const keys=Object.keys(op.data).map(k=>k.split('.')[0]);
    if(w.adm && keys.every(k=>['name','pending','minor','grp'].includes(k)) && (!('pending' in op.data) || op.data.pending===false)) return true;
    if(w.adm && ex && ex.pending===true && keys.every(k=>['pending','deleted','blocked'].includes(k))) return true;
    if(op.id===w.uid && keys.every(k=>['email','dsgvo','dsapps','delreq','eggoff'].includes(k))) return true;
    return false;
  }
  if(op.col==='gboard' && !w.adm){ const pk=Object.keys((op.data||{}).p||{}); if(pk.some(k=>k!==w.uid)) return false; }
  if(op.col==='scans'){
    if(op.t==='set') { if(w.adm) return true; if(!(w.act && op.data.uid===w.uid)) return false;
      if(w.pr && w.pr.minor){ const pr=(view().products||{})[op.data.p]; if(ALC.includes((pr&&pr.cat)||'sonst')) return false; } return true; }
    if(op.t==='del') return w.adm || (w.act && ex && ex.uid===w.uid);
  }
  return true;
}
function write(op){
  if(!allowed(op)) return Promise.reject({code:'permission-denied'});
  if(navigator.onLine){ const st=shared(); applyOp(st,op); localStorage.setItem(KEY,JSON.stringify(st)); }
  else pending.push(op);
  notify();
  return navigator.onLine?Promise.resolve():new Promise(()=>{});
}
window.addEventListener('online',()=>{ if(!pending.length) return; const st=shared(); pending.forEach(op=>applyOp(st,op)); pending=[]; localStorage.setItem(KEY,JSON.stringify(st)); notify(); });
window.addEventListener('storage',e=>{ if(e.key===KEY) notify(); });
function snapDoc(col,id,data){ return { id, ref:{type:'doc',col,id}, exists:()=>data!==undefined, data:()=>data===undefined?undefined:deep(data), metadata:{hasPendingWrites:isPending(col,id), fromCache:!navigator.onLine} }; }
function runQuery(q){
  const st=view(); let docs=Object.entries(st[q.col]||{}).map(([id,d])=>({id,d}));
  for(const [f,op,v] of q.filters){ docs=docs.filter(x=>{const val=f==='__id__'?x.id:x.d[f]; return op==='=='?val===v:op==='in'?v.includes(val):op==='>='?val>=v:op==='<'?val<v:true;}); }
  if(q.order){ const [f,dir]=q.order; docs.sort((a,b)=>(a.d[f]>b.d[f]?1:-1)*(dir==='desc'?-1:1)); }
  if(q.sa){ const k=docs.findIndex(x=>x.id===q.sa); docs=docs.slice(k+1); }
  if(q.lim) docs=docs.slice(0,q.lim);
  return docs;
}
function checkPerm(q){
  const w=who(); if(!w.uid) throw {code:'permission-denied'};
  if(q.col==='scans' && !w.rd && !w.csh){ const f=q.filters.find(x=>x[0]==='uid'); if(!f||f[2]!==w.uid) throw {code:'permission-denied'}; }
  if(q.col==='users' && !w.rd && !w.csh) throw {code:'permission-denied'};
  if(q.col==='log' && !w.sup) throw {code:'permission-denied'};
  if((q.col==='pays'||q.col==='payreq'||q.col==='payask') && !(w.sup||w.brd||w.csh)){ const f=q.filters.find(x=>x[0]==='uid'||x[0]==='fam'); if(!f||f[2]!==w.uid) throw {code:'permission-denied'}; }
  if(q.col==='kzettel' && !(w.sup||w.brd||w.csh)){ const f=q.filters.find(x=>x[0]==='uid'); if(!f||f[2]!==w.uid) throw {code:'permission-denied'}; }
  if(q.col==='paynotes' && !(w.sup||w.brd||w.csh)) throw {code:'permission-denied'};
  if(q.col==='dsum' && (!w.sup || window.__oldRules)) throw {code:'permission-denied'};
}
function fireL(l){
  try{
    if(l.ref.type==='doc'){ const d=(view()[l.ref.col]||{})[l.ref.id]; l.cb(snapDoc(l.ref.col,l.ref.id,d)); }
    else { checkPerm(l.ref); const docs=runQuery(l.ref).map(x=>snapDoc(l.ref.col,x.id,x.d)); l.cb({docs,size:docs.length,metadata:{fromCache:!navigator.onLine,hasPendingWrites:false}}); }
  }catch(e){ if(e&&e.code){ listeners.delete(l); l.err&&l.err(e);} else throw e; }
}
function notify(){ [...listeners].forEach(l=>setTimeout(()=>listeners.has(l)&&fireL(l),0)); }
export const initializeFirestore=()=>({}); export const getFirestore=()=>({});
export const persistentLocalCache=o=>o; export const persistentMultipleTabManager=()=>({});
export const collection=(db,name)=>({type:'col',col:name,filters:[]});
export function doc(a,b,c){ if(a&&a.type==='col') return {type:'doc',col:a.col,id:rid()}; return {type:'doc',col:b,id:c}; }
export const query=(c,...cs)=>{ const q={type:'q',col:c.col,filters:[],order:null,lim:null}; cs.forEach(x=>{ if(x.w) q.filters.push(x.w); if(x.o) q.order=x.o; if(x.l) q.lim=x.l; if(x.sa) q.sa=x.sa; }); return q; };
export const startAfter=d=>({sa:d.id});
export const where=(f,op,v)=>({w:[f,op,v]}); export const orderBy=(f,d)=>({o:[f,d||'asc']}); export const limit=n=>({l:n});
export const documentId=()=>'__id__'; export const increment=n=>({__inc:n}); export const deleteField=()=>({__del:1}); export const serverTimestamp=()=>({__ts:1}); export const arrayUnion=(...v)=>({__au:v});
export const setDoc=(r,d,o)=>(window.__failCol===r.col?Promise.reject({code:'permission-denied'}):write({t:'set',col:r.col,id:r.id,data:d,merge:!!(o&&o.merge)}));
export const updateDoc=(r,d)=>{ if(!(view()[r.col]||{})[r.id]) return Promise.reject({code:'not-found'}); return write({t:'upd',col:r.col,id:r.id,data:d}); };
export const deleteDoc=r=>write({t:'del',col:r.col,id:r.id});
export async function getDoc(r){ window.__qn=(window.__qn||0)+1; (window.__ql=window.__ql||[]).push((r.col||'?'));  const w=who(); if(r.col==='admincheck'&&!w.adm) throw {code:'permission-denied'}; if(r.col==='supercheck'&&!w.sup) throw {code:'permission-denied'}; if(r.col==='boardcheck'&&!w.brd) throw {code:'permission-denied'}; if(r.col==='cashcheck'&&!w.csh) throw {code:'permission-denied'}; return snapDoc(r.col,r.id,(view()[r.col]||{})[r.id]); }
export async function getDocs(q){ window.__qn=(window.__qn||0)+1; (window.__ql=window.__ql||[]).push((q.col||'?'));  q=q.type==='col'?{col:q.col,filters:[]}:q; checkPerm(q); const docs=runQuery(q).map(x=>snapDoc(q.col,x.id,x.d)); return {docs,size:docs.length}; }
export async function getCountFromServer(q){ window.__qn=(window.__qn||0)+1; (window.__ql=window.__ql||[]).push((q.col||'?'));  if(!navigator.onLine) throw {code:'unavailable'}; const r=await getDocs(q); return {data:()=>({count:r.size})}; }
export function onSnapshot(ref,a,b,c){ let cb=a,err=b; if(typeof a==='object'&&typeof b==='function'){cb=b;err=c;} const q=ref.type==='col'?{type:'q',col:ref.col,filters:[]}:ref; const l={ref:q,cb,err}; listeners.add(l); setTimeout(()=>listeners.has(l)&&fireL(l),0); return ()=>listeners.delete(l); }
export function writeBatch(){ const ops=[]; return { set:(r,d,o)=>ops.push({t:'set',col:r.col,id:r.id,data:d,merge:!!(o&&o.merge)}), delete:r=>ops.push({t:'del',col:r.col,id:r.id}), update:(r,d)=>ops.push({t:'upd',col:r.col,id:r.id,data:d}), commit:async()=>{ for(const o of ops) await write(o); } }; }

export async function runTransaction(db, fn){
  if(!navigator.onLine) throw {code:'unavailable'};
  const ops=[];
  const tx={ get: async r=>snapDoc(r.col,r.id,(view()[r.col]||{})[r.id]), set:(r,d,o)=>{ops.push({t:'set',col:r.col,id:r.id,data:d,merge:!!(o&&o.merge)}); return tx;}, update:(r,d)=>{ops.push({t:'upd',col:r.col,id:r.id,data:d}); return tx;} };
  const res=await fn(tx);
  for(const o of ops) await write(o);
  return res;
}
