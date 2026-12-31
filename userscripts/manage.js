'use strict';
const {storage,parse,download,sourceURL}=OVDScripts;
const api=globalThis.browser||chrome;
const $=id=>document.getElementById(id);
function el(root,tag,text){
 const node=document.createElement(tag);node.textContent=text;root.append(node);return node;
}
let busy=false;
function task(fn){
 return async()=>{
  if(busy)return;
  busy=true;$('msg').textContent='Подождите…';
  try{const msg=await fn();$('msg').textContent=msg||''}
  catch(e){$('msg').textContent=e.message}
  finally{busy=false}
 };
}
function button(root,text,fn){const b=el(root,'button',text);b.onclick=task(fn);return b}
async function send(action,id,item){
 const m={type:'ovd-manager',action,id,item};
 const r=globalThis.browser?await api.runtime.sendMessage(m):await new Promise((ok,no)=>api.runtime.sendMessage(m,v=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(v)));
 if(!r?.ok)throw Error(r?.error||'Фоновый модуль недоступен');
 await render();
}
function card(root,s){
 const a=el(root,'article',''),m=s.meta;
 el(a,'h2',m.name+' · '+m.version);
 el(a,'small',s.url||'Локальная копия');
 const d=el(a,'details','');el(d,'summary','Сайты и код · '+m.sites.length);
 el(d,'p',m.sites.join(' · '));
 if(m.exclude.length)el(d,'p','Исключения • '+m.exclude.join(' · '));
 el(d,'p',m.when+' · '+(m.top?'только страница':'включая фреймы'));
 el(d,'pre',s.code);
 for(const dep of [...m.requires,...m.resources])el(a,'p','Зависимость • '+dep);
 return a;
}
async function render(){
 const {ovdUserscripts:items=[]}=await storage('get','ovdUserscripts');
 const list=$('list');list.replaceChildren();
 if(!items.length)el(list,'p','Пока нет скриптов');
 for(const s of items){
  const a=card(list,s);
  el(a,'p',s.enabled?'Включён':'Выключен');
  button(a,s.enabled?'Выключить':'Включить',()=>send('toggle',s.id));
  if(s.url&&!s.meta.fixed){
   el(a,'p',s.checked?'Проверка '+new Date(s.checked).toLocaleString()+' · '+s.status:'Ещё не проверялся');
   button(a,s.auto?'Отключить автообновление':'Включить автообновление',()=>{
    if(s.auto||confirm('Доверять этому источнику и запускать новые версии без просмотра кода?'))return send('auto',s.id);
   });
   button(a,'Обновить',()=>send('apply',s.id));
  }else el(a,'p','Без проверки обновлений');
  button(a,'Удалить',()=>{if(confirm('Удалить '+s.meta.name+'?'))return send('remove',s.id)});
 }
}
function preview(code,url=''){
 const meta=parse(code),root=$('preview');
 root.replaceChildren();
 const item={id:crypto.randomUUID(),code,url,meta,enabled:true,auto:false,checked:0,libs:[],resources:Object.create(null)};
 const a=card(root,item);
 el(a,'strong','Скрипт и зависимости смогут читать и менять содержимое указанных сайтов. Устанавливайте только из доверенных источников.');
 let auto;
 if(url&&!meta.fixed){
  const l=el(a,'label','Доверять будущим версиям и обновлять автоматически ');
  auto=el(l,'input','');auto.type='checkbox';
 }
 button(a,'Установить',async()=>{
  const existing=(await storage('get','ovdUserscripts')).ovdUserscripts||[];
  if(existing.some(i=>url?i.url===url:!i.url&&i.meta.name===meta.name)&&!confirm('Заменить установленную копию?'))return;
  item.auto=!!auto?.checked;
  item.libs=[];
  if(meta.requires.length+meta.resources.length>20)throw Error('Слишком много зависимостей');
  for(const src of meta.requires)item.libs.push(await download(src));
  for(const row of meta.resources){
   const [key,src]=row.split(/\s+/);
   item.resources[key]=await download(src);
  }
  await send('install',item.id,item);root.replaceChildren();$('url').value=$('code').value='';
  return 'Установлено. Перезагрузите страницу сайта.';
 }).className='primary';
 button(a,'Отмена',()=>root.replaceChildren());
 root.scrollIntoView();
}
$('load').onclick=task(async()=>{const u=sourceURL($('url').value.trim());preview(await download(u),u)});
$('paste').onclick=task(()=>preview($('code').value));
$('file').onchange=task(async()=>{if($('file').files[0])preview(await $('file').files[0].text())});
$('sample').onclick=task(async()=>preview(await (await fetch('shiki.user.js')).text(),'https://raw.githubusercontent.com/ApostolElite/orion-video-downloader/feature/orion-userscripts/userscripts/shiki.user.js'));
$('check').onclick=task(()=>send('all'));
task(render)();
