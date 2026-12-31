(() => {
'use strict';
const {storage,parse,newer,download}=OVDScripts;
const api=globalThis.browser||chrome;
const key='ovdUserscripts';
let queue=Promise.resolve();
async function save(items){await storage('set',{[key]:items})}
async function update(s){
 s.checked=Date.now();
 try{
  const code=await download(s.url), meta=parse(code);
  if(code===s.code){s.status='Версия актуальна';return}
  if(!newer(meta.version,s.meta.version))throw Error('Код изменился без повышения числовой версии. Проверьте источник');
  const scope=({version,...rest})=>JSON.stringify(rest);
  if(scope(s.meta)!==scope(meta))throw Error('Изменились сайты, параметры или зависимости. Установите заново после проверки');
  if(s.auto){s.code=code;s.meta=meta;s.status='Обновлено до '+meta.version}
  else s.status='Доступна '+meta.version+' · нажмите «Обновить»';
 }catch(e){s.status=e.message}
}
async function change({action,id,item}){
 const items=(await storage('get',key))[key]||[];
 const index=items.findIndex(i=>i.id===id),s=items[index];
 if(action==='install'){
  const pos=items.findIndex(i=>item.url?i.url===item.url:!i.url&&i.meta.name===item.meta.name);
  if(pos>=0)items.splice(pos,1);
  items.push(item);
 }else if(action==='due'||action==='all'){
  for(const entry of items)if(entry.url&&!entry.meta.fixed&&(action==='all'||entry.enabled&&Date.now()-entry.checked>=86400000))await update(entry);
 }else if(s){
  if(action==='remove')items.splice(index,1);
  if(action==='toggle')s.enabled=!s.enabled;
  if(action==='auto')s.auto=!s.auto;
  if(action==='apply'){
   const old=s.auto;s.auto=true;await update(s);s.auto=old;
  }
 }
 if(action!=='due'||items.length)await save(items);
}
function enqueue(m){const task=queue.then(()=>change(m));queue=task.catch(()=>{});return task}
api.runtime.onMessage.addListener((m,s,reply)=>{
 if(m?.type!=='ovd-manager'||s.url!==api.runtime.getURL('userscripts/manage.html'))return;
 enqueue(m).then(()=>reply({ok:true}),e=>reply({error:e.message}));
 return true;
});
const check=()=>enqueue({action:'due'}).catch(console.warn);
check();setInterval(check,3600000);
})();
