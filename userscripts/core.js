(() => {
'use strict';
const api=globalThis.browser||globalThis.chrome;
const storage=(op,arg)=>globalThis.browser?api.storage.local[op](arg):
 new Promise((ok,no)=>api.storage.local[op](arg,v=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(v)));
function parse(code){
 const header=code.match(/^\s*\/\/\s*==UserScript==([\s\S]*?)\/\/\s*==\/UserScript==/);
 if(!header) throw Error('Нет заголовка ==UserScript==. Нужен файл .user.js');
 const m=Object.create(null);
 for(const [,key,value] of header[1].matchAll(/^\s*\/\/[ \t]*@([\w:-]+)[ \t]*(.*)$/gm))
   (m[key]??=[]).push(value.trim());
 const name=m.name?.[0], version=m.version?.[0]||'0';
 const sites=[...m.match||[],...m.include||[]],exclude=[...m.exclude||[],...m['exclude-match']||[]];
 if(!name||!sites.length) throw Error('Нужны @name и @match или @include');
 if([...sites,...exclude].some(v=>v.startsWith('/')||!v)) throw Error('Регулярные выражения и пустые маски не поддерживаются');
 const grants=m.grant||[];
 for(const g of grants)if(!['none','unsafeWindow','GM_info','GM_addStyle','GM.addStyle','GM_getResourceText','GM_getResourceURL','GM.getResourceText','GM.getResourceUrl'].includes(g))throw Error('Не поддерживается @grant '+g);
 const when=m['run-at']?.[0]||'document-end';
 if(!['document-start','document-end','document-idle'].includes(when))throw Error('Не поддерживается @run-at '+when);
 return {name,version,sites,exclude,grants,when,top:!!m.noframes,requires:m.require||[],resources:m.resource||[],namespace:m.namespace?.[0]||'',fixed:m.updateURL?.[0]==='none'||m.downloadURL?.[0]==='none'};
}
function glob(pattern,value,host=false){
 // Linear wildcard matching without compiling untrusted regular expressions.
 let i=0,j=0,star=-1,next=0;
 while(j<value.length){
  if(pattern[i]==='*'){star=i++; next=j}
  else if(pattern[i]===value[j]){i++;j++}
  else if(star>=0&&(!host||value[next]!=='.')){i=star+1;j=++next}
  else return false;
 }
 return /^\**$/.test(pattern.slice(i));
}
function matches(meta,url,frame){
 const u=new URL(url);
 if(!/^https?:$/.test(u.protocol)||frame&&meta.top)return false;
 u.hash='';
 function test(v){
  if(v==='<all_urls>')return true;
  const m=v.match(/^(https?|\*):\/\/([^/]+)(\/.*)$/);
  if(!m)return glob(v,u.href);
  if(m[1]!=='*'&&m[1]+':'!==u.protocol)return false;
  const sub=m[2].startsWith('*.'),h=m[2].toLowerCase().replace(/^\*\./,'');
  const host=sub?u.hostname.split('.').slice(-h.split('.').length).join('.'):u.hostname;
  return (h==='*'||glob(h,host,true))&&glob(m[3],u.pathname+u.search);
 }
 return meta.sites.some(test)&&!meta.exclude.some(test);
}
function newer(a,b){
 if(![a,b].every(v=>/^\d+(\.\d+)*$/.test(v)))return false;
 const x=a.split('.'),y=b.split('.');
 for(let i=0;i<Math.max(x.length,y.length);i++){
  const d=Number(x[i]||0)-Number(y[i]||0);
  if(d)return d>0;
 }
 return false;
}
function sourceURL(raw){
 const u=new URL(raw);
 if(u.protocol!=='https:'||u.username||u.password)throw Error('Нужна HTTPS-ссылка без логина и пароля');
 const gf=u.hostname==='greasyfork.org'&&u.pathname.match(/^\/(?:[\w-]+\/)?scripts\/(\d+)/);
 if(gf)return 'https://greasyfork.org/scripts/'+gf[1]+'/code/script.user.js';
 return u.href;
}
async function download(url){
 const c=new AbortController(),timer=setTimeout(()=>c.abort(),20000);
 try{
  const r=await fetch(sourceURL(url),{credentials:'omit',cache:'no-store',referrerPolicy:'no-referrer',signal:c.signal});
  if(!r.ok||!r.url.startsWith('https:'))throw Error('Ошибка загрузки HTTP '+r.status);
  const t=await r.text();
  if(t.length>1500000||/^\s*</.test(t))throw Error('Слишком большой файл или вместо кода получен HTML');
  return t;
 }finally{clearTimeout(timer)}
}
function program(s){
 const data=JSON.stringify({resources:s.resources,meta:s.meta});
 return `(function(){
 const {resources,meta}=${data};
 const unsafeWindow=window,GM_info={script:{...meta,matches:meta.sites,resources:meta.resources.map(row=>{
   const [name,url]=row.split(/\\s+/);return {name,url,content:resources[name]};
 })}},GM_getResourceText=k=>resources[k],
 GM_getResourceURL=k=>'data:text/plain;charset=utf-8,'+encodeURIComponent(resources[k]),
 GM_addStyle=css=>{const el=document.createElement('style');el.textContent=css;(document.head||document.documentElement).append(el);return el},
 GM={info:GM_info,addStyle:GM_addStyle,getResourceText:async k=>resources[k],getResourceUrl:async k=>GM_getResourceURL(k)};
 ${s.libs.join('\n;\n')}
 ;(function(){
 ${s.code}
 }).call(window)
 }).call(window)`;
}
const intervals=[0,1,6,12,24,72,168];
function hours(s){return intervals.includes(s.hours)?s.hours:24}
function dueAt(s){
 if(!s.enabled||!s.url||s.meta.fixed||!hours(s))return null;
 return (s.checked||s.installed||0)+hours(s)*3600000;
}
globalThis.OVDScripts={program,intervals,hours,dueAt,storage,parse,matches,newer,sourceURL,download};
})();
