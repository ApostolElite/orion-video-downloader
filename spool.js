// Temporary video storage belongs to the extension, never to the host page.
'use strict';
let dispose;
async function start(event){
 const port=event.ports[0];
 if(!port||event.data?.kind!=='ovdWriter'||window===parent)return;
 const api=globalThis.browser||chrome;
 const request={kind:'claimWriter',ticket:event.data.ticket};
 const authorized=globalThis.browser?await api.runtime.sendMessage(request):
   await new Promise(resolve=>api.runtime.sendMessage(request,resolve));
 if(!authorized||dispose)return port.close();
 window.removeEventListener('message',start);
 let dir,writer,handle;
 const key='video-'+Date.now()+'-'+crypto.randomUUID();
 dispose=async()=>{
   try{await writer?.abort();}catch{}
   if(dir&&handle)await dir.removeEntry(key).catch(()=>{});
   port.close();
 };
 const fail=async e=>{
   port.postMessage({error:e.name==='QuotaExceededError'?'Недостаточно места для видео':'Временное хранилище недоступно'});
   await dispose();
 };
 try{
   const root=await navigator.storage.getDirectory();
   dir=await root.getDirectoryHandle('ovd-temp',{create:true});
   // Best effort recovery if a tab or browser exited while writing.
   for await(const name of dir.keys()){
     const match=/^video-(\d+)-/.exec(name);
     if(match&&Date.now()-Number(match[1])>86400000)await dir.removeEntry(name).catch(()=>{});
   }
   handle=await dir.getFileHandle(key,{create:true});
   writer=await handle.createWritable();
   port.onmessage=async({data})=>{
     try{
       if(data==='discard'){await dispose();return;}
       if(data==='finish'){
         await writer.close();writer=null;
         port.postMessage({file:await handle.getFile()});
       }else{
         await writer.write(data);
         port.postMessage({ok:true});
       }
     }catch(e){await fail(e);}
   };
   port.postMessage({ok:true,file:await handle.getFile()});
 }catch(e){await fail(e);}
}
window.addEventListener('message',start);
window.addEventListener('pagehide',()=>dispose?.());
