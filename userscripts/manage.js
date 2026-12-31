'use strict';
const {storage,parse,download,sourceURL,hours,dueAt}=OVDScripts;
const api=globalThis.browser||chrome;
const $=id=>document.getElementById(id);
const sampleURL='https://raw.githubusercontent.com/ApostolElite/orion-video-downloader/feature/orion-userscripts/userscripts/shiki.user.js';
function el(root,tag,text='',cls=''){
 const e=document.createElement(tag);e.className=cls;e.textContent=text;root.append(e);return e;
}
let timer,revision=0;
function note(msg='',error=false){
 clearTimeout(timer);
 $('msg').className=error?'error':'';
 $('msg').textContent=msg;
 if(msg&&!error)timer=setTimeout(()=>note(),5500);
}
function task(fn){
 return async e=>{
  const target=e?.currentTarget;
  if(target)target.disabled=true;
  try{note('Подождите…');note(await fn())}
  catch(err){note(err.message||'Ошибка загрузки',true);await render()}
  finally{if(target)target.disabled=false}
 };
}
function button(root,text,fn,cls=''){
 const b=el(root,'button',text,cls);b.onclick=task(fn);return b;
}
function toggle(root,text,value,fn){
 const label=el(root,'label',text,'switch');
 const control=el(label,'input');control.type='checkbox';control.setAttribute('role','switch');control.checked=value;
 if(fn)control.onchange=task(fn);
 return control;
}
async function request(action,id,item){
 const m={type:'ovd-manager',action,id,item};
 const r=globalThis.browser?await api.runtime.sendMessage(m):await new Promise((ok,no)=>api.runtime.sendMessage(m,v=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(v)));
 if(!r?.ok)throw Error(r?.error||'Фоновый модуль недоступен');
}
async function send(...args){await request(...args);await render()}
function stamp(t){
 if(!t)return 'Нет данных';
 return new Date(t).toLocaleString('ru-RU',{day:'2-digit',month:'2-digit',year:'2-digit',hour:'2-digit',minute:'2-digit'});
}
function timing(a,s){
 const dl=el(a,'dl');
 function row(k,v){el(dl,'dt',k);el(dl,'dd',v)}
 if(s.installed)row('Установка',stamp(s.installed));
 if(!s.url||s.meta.fixed)return;
 row('Последняя проверка',s.checked?stamp(s.checked):'Ещё не было');
 if(s.error)row('Последняя успешная',stamp(s.success));
 row('Обновление',s.updated?stamp(s.updated):s.installed?'Ещё не было':'Нет данных');
 const due=dueAt(s);
 row('Следующая проверка',due===null?s.enabled?'Вручную':'На паузе':due<=Date.now()?'При активности':stamp(due));
}
function settings(a,s,preview=false){
 const l=el(a,'label','Проверять','switch');
 const sel=el(l,'select');sel.setAttribute('aria-label','Интервал проверки');
 for(const [v,t] of [[1,'Каждый час'],[6,'Раз в 6 часов'],[12,'Раз в 12 часов'],[24,'Раз в сутки'],[72,'Раз в 3 дня'],[168,'Раз в неделю'],[0,'Вручную']]){
  el(sel,'option',t).value=v;
 }
 sel.value=hours(s);
 const auto=toggle(a,'Автоустановка',s.auto,async()=>{
  if(!s.auto&&!confirm('Автоматически устанавливать новые версии из этого источника без просмотра кода?')){auto.checked=false;return}
  if(preview)s.auto=auto.checked;else await send('auto',s.id);
 });
 auto.disabled=!hours(s);
 sel.onchange=task(async()=>{
  const n=Number(sel.value);
  if(preview){s.hours=n;auto.disabled=!n;if(!n){auto.checked=false;s.auto=false}}
  else await send('schedule',s.id,n);
 });
}
function info(a,s,preview=false){
 const d=el(a,'details');d.open=preview;
 el(d,'summary','Сайты и исходный код');
 el(d,'p',s.url||'Локальная копия');
 el(d,'p',s.meta.sites.join(' · '));
 if(s.meta.exclude.length)el(d,'p','Исключения • '+s.meta.exclude.join(' · '));
 el(d,'small',s.meta.when+' · '+(s.meta.top?'только страница':'включая фреймы'));
 for(const dep of [...s.meta.requires,...s.meta.resources])el(d,'p','Зависимость • '+dep);
 const src=el(d,'details');el(src,'summary','Показать код');el(src,'pre',s.code);
 if(!preview)button(d,'Удалить скрипт',async()=>{
  if(confirm('Удалить «'+s.meta.name+'»?'))await send('remove',s.id);
 },'danger');
}
function card(root,s){
 const a=el(root,'article');a.dataset.id=s.id;
 const head=el(a,'div','','line'),title=el(head,'div');
 el(title,'h2',s.meta.name);
 el(title,'small','v'+s.meta.version+' · '+(s.url?new URL(s.url).hostname:'Локальный файл'));
 return a;
}
async function render(){
 const n=++revision;
 const {ovdUserscripts:items=[]}=await storage('get','ovdUserscripts');
 if(n!==revision)return;
 const list=$('list'),opened=new Set([...list.children].filter(a=>a.querySelector('details')?.open).map(a=>a.dataset.id));
 list.replaceChildren();
 $('summary').textContent=items.length?'Включено '+items.filter(i=>i.enabled).length+' из '+items.length:'Нет установленных';
 $('check').hidden=!items.some(s=>s.url&&s.enabled&&!s.meta.fixed);
 $('starter').hidden=items.some(i=>i.url===sampleURL);
 for(const s of items){
  const a=card(list,s);
  const control=toggle(a.firstChild,'',s.enabled,async()=>{
   await send('toggle',s.id);return 'Перезагрузите страницу сайта, чтобы применить изменения.';
  });
  control.setAttribute('aria-label',s.enabled?'Выключить':'Включить');
  const remote=s.url&&!s.meta.fixed;
  const message=!s.enabled?'Выключен':!remote?'Ручная установка':s.status||(!hours(s)?'Только вручную':'Ожидает проверки');
  el(a,'div',message,'badge '+(!s.enabled?'muted':s.error?'error':s.available?'pending':!s.success?'muted':''));
  timing(a,s);
  if(remote){
   settings(a,s);
   const actions=el(a,'div','','actions');
   button(actions,'Проверить',()=>send('check',s.id));
   if(s.available)button(actions,'Установить '+s.available,async()=>{
    await send('apply',s.id);return 'После обновления перезагрузите страницу сайта.';
   },'primary');
  }
  info(a,s);
  if(opened.has(s.id))a.querySelector('details').open=true;
 }
}
function panel(show){
 $('panel').hidden=!show;$('preview').replaceChildren();$('file').value='';
 if(show)$('panel').scrollIntoView({block:'nearest'});
}
function preview(code,url=''){
 const meta=parse(code);panel(false);
 const item={id:crypto.randomUUID(),code,url,meta,enabled:true,auto:false,hours:24,libs:[],resources:Object.create(null)};
 const a=card($('preview'),item);
 info(a,item,true);
 if(url&&!meta.fixed)settings(a,item,true);
 el(a,'p','Скрипт и зависимости смогут читать и менять указанные страницы. Устанавливайте код только из доверенных источников.');
 const actions=el(a,'div','','actions');
 button(actions,'Отмена',()=>panel(false));
 button(actions,'Установить',async()=>{
  const existing=(await storage('get','ovdUserscripts')).ovdUserscripts||[];
  if(existing.some(i=>url?i.url===url:!i.url&&i.meta.name===meta.name)&&!confirm('Заменить установленную копию?'))return;
  item.libs=[];
  if(meta.requires.length+meta.resources.length>20)throw Error('Слишком много зависимостей');
  for(const src of meta.requires)item.libs.push(await download(src));
  for(const row of meta.resources){
   const [key,src]=row.split(/\s+/);
   item.resources[key]=await download(src);
  }
  await send('install',item.id,item);panel(false);$('url').value=$('code').value='';
  return 'Установлено. Перезагрузите страницу сайта.';
 },'primary');
 a.scrollIntoView({block:'nearest'});
}
$('add').onclick=()=>panel($('panel').hidden);
$('close').onclick=()=>panel(false);
for(const b of $('tabs').children)b.onclick=()=>{
 for(const t of $('tabs').children){t.setAttribute('aria-pressed',String(t===b));$(t.dataset.pane).hidden=t!==b}
};
$('load').onclick=task(async()=>{const u=sourceURL($('url').value.trim());preview(await download(u),u)});
$('paste').onclick=task(()=>preview($('code').value));
$('file').onchange=task(async()=>{if($('file').files[0])preview(await $('file').files[0].text())});
$('sample').onclick=task(async()=>preview(await (await fetch('shiki.user.js')).text(),sampleURL));
$('check').onclick=task(()=>send('all'));
function refresh(){render().catch(e=>note(e.message,true));send('due').catch(e=>note(e.message,true))}
document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
api.storage.onChanged?.addListener((changes,area)=>{if(area==='local'&&changes.ovdUserscripts)render().catch(e=>note(e.message,true))});
refresh();
