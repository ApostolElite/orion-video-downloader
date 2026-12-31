(() => {
'use strict';
const {storage,parse,newer,download,program,dueAt,intervals}=OVDScripts;
const api=globalThis.browser||chrome;
const key='ovdUserscripts';
const read=async()=> (await storage('get',key))[key]||[];
const active=new Map();
let queue=Promise.resolve();
// Only serialize writes. Network delays must not prevent disabling or removing a script.
function write(fn){
 const task=queue.then(async()=>{
  const items=await read();
  if(fn(items)!==false)await storage('set',{[key]:items});
 });
 queue=task.catch(()=>{});
 return task;
}
function validate(item){
 try{acorn.parse(program(item),{ecmaVersion:'latest'})}
 catch(e){throw Error('Ошибка JavaScript. '+e.message)}
}
const scope=({version,...rest})=>JSON.stringify(rest);
async function check(snapshot,mode){
 const id=snapshot.id;
 if(active.has(id)){
  await active.get(id);
  if(mode==='apply')return check(snapshot,mode);
  return;
 }
 const task=(async()=>{
  let code,meta,error;
  try{
   code=await download(snapshot.url);
   meta=parse(code);
   if(code!==snapshot.code){
    if(scope(snapshot.meta)!==scope(meta))throw Error('Изменились сайты, настройки или зависимости. Проверьте код и установите вручную.');
    if(!newer(meta.version,snapshot.meta.version))throw Error('Код изменился без повышения числовой версии');
    validate({...snapshot,code,meta});
   }
  }catch(e){error=e.name==='AbortError'?'Сервер не ответил за 20 секунд':e.message||'Ошибка загрузки'}
  await write(items=>{
   const s=items.find(i=>i.id===id);
   if(!s||s.code!==snapshot.code||mode==='due'&&dueAt(s)===null)return false;
   s.checked=Date.now();
   s.error=error||'';
   if(error){s.status=error;delete s.available;return}
   s.success=s.checked;
   delete s.available;
   if(s.code===code){s.status='Версия актуальна';return}
   if(mode==='apply'||s.auto&&s.enabled&&snapshot.auto){
    s.code=code;s.meta=meta;s.updated=s.checked;s.status='Обновлено до '+meta.version;
   }else{s.available=meta.version;s.status='Доступна '+meta.version}
  });
 })();
 active.set(id,task);
 try{await task}finally{active.delete(id)}
}
async function change({action,id,item}){
 if(['due','all','apply','check'].includes(action)){
  await queue;
  const list=(await read()).filter(s=>{
   if(!s.url||s.meta.fixed)return false;
   if(action==='due')return dueAt(s)!==null&&dueAt(s)<=Date.now();
   return action==='all'?s.enabled:s.id===id;
  });
  async function worker(){while(list.length)await check(list.shift(),action)}
  await Promise.all([worker(),worker(),worker()]);
  return;
 }
 return write(items=>{
  if(action==='install'){
   item.meta=parse(item.code);
   validate(item);
   const pos=items.findIndex(i=>item.url?i.url===item.url:!i.url&&i.meta.name===item.meta.name);
   if(pos>=0)items.splice(pos,1);
   items.unshift({...item,installed:Date.now(),checked:0});
   return;
  }
  const i=items.findIndex(s=>s.id===id),s=items[i];
  if(!s)throw Error('Скрипт уже удалён');
  if(action==='remove')items.splice(i,1);
  else if(action==='toggle')s.enabled=!s.enabled;
  else if(action==='auto')s.auto=!s.auto;
  else if(action==='schedule'&&intervals.includes(item)){s.hours=item;if(!item)s.auto=false;}
  else throw Error('Недопустимая настройка');
 });
}
api.runtime.onMessage.addListener((m,s,reply)=>{
 if(m?.type!=='ovd-manager'||s.url?.split(/[?#]/)[0]!==api.runtime.getURL('userscripts/manage.html'))return;
 change(m).then(()=>reply({ok:true}),e=>reply({error:e.message}));
 return true;
});
const tick=()=>change({action:'due'}).catch(console.warn);
tick();setInterval(tick,5*60000);
})();
