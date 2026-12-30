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
 let dir,writer,handle,holdUntil=0;
 const key='video-'+Date.now()+'-'+crypto.randomUUID();
 // Pull the stream inside the extension origin when the page cannot read
 // a cross-origin response. The URL comes only from the one-use permit.
 const controller=new AbortController();
 async function fetchVideo(){
   let reader,bytes=0,last=0;
   let timer=setTimeout(()=>controller.abort(),8000);
   try{
     const response=await fetch(authorized.mediaURL,{credentials:'include',signal:controller.signal});
     if(response.status!==200)throw Error('HTTP '+response.status);
     const encoding=response.headers.get('content-encoding');
     const total=encoding&&encoding!=='identity'?0:Number(response.headers.get('content-length'))||0;
     reader=response.body.getReader();
     const block=new Uint8Array(2*1024*1024);
     let buffered=0;
     while(true){
       const {done,value}=await reader.read();
       if(done)break;
       clearTimeout(timer);
       timer=setTimeout(()=>controller.abort(),22000);
       bytes+=value.byteLength;
       if(Date.now()-last>=350){
         port.postMessage({progress:bytes,total});last=Date.now();
       }
       for(let offset=0;offset<value.byteLength;){
         const count=Math.min(value.byteLength-offset,block.length-buffered);
         block.set(value.subarray(offset,offset+count),buffered);
         buffered+=count;offset+=count;
         if(buffered===block.length){
           await writer.write(block);buffered=0;
         }
       }
     }
     if(!bytes||(total&&total!==bytes))throw Error('Неполный файл');
     if(buffered)await writer.write(block.subarray(0,buffered));
     await writer.close();writer=null;
     port.postMessage({file:await handle.getFile(),bytes});
   }catch(e){
     if(e.name==='QuotaExceededError')throw e;
     if(!controller.signal.aborted||writer){
       port.postMessage({network:true,error:'Не удалось получить видео напрямую'});
       await dispose();
     }
   }finally{
     clearTimeout(timer);controller.abort();
     await reader?.cancel().catch(()=>{});
   }
 }
 dispose=async()=>{
   controller.abort();
   try{await writer?.abort();}catch{}
   if(dir&&handle){
     const remove=()=>dir.removeEntry(key,{recursive:true}).catch(()=>{});
     if(Date.now()<holdUntil)setTimeout(remove,holdUntil-Date.now());
     else await remove();
   }
   port.close();
 };
 const fail=async e=>{
   port.postMessage({error:e.name==='QuotaExceededError'?'Недостаточно места для видео':'Временное хранилище недоступно'});
   await dispose();
 };
 async function openDisk(){
   const root=await navigator.storage.getDirectory();
   dir=await root.getDirectoryHandle('ovd-temp',{create:true});
   // Best effort recovery if a tab or browser exited while writing.
   for await(const name of dir.keys()){
     const match=/^video-(\d+)-/.exec(name);
     if(match&&Date.now()-Number(match[1])>86400000)await dir.removeEntry(name,{recursive:true}).catch(()=>{});
   }
   const folder=await dir.getDirectoryHandle(key,{create:true});
   const name=event.data.name;
   const safe=typeof name==='string'&&name.length>0&&name!=='.'&&name!=='..'&&!/[\\/\x00]/.test(name);
   handle=await folder.getFileHandle(safe?name:'video.bin',{create:true});
   writer=await handle.createWritable();
 }
 try{
   try{await openDisk();}
   catch(error){
     if(!authorized.mediaURL||error.name==='QuotaExceededError')throw error;
     // WebKit can omit StorageManager in embedded extension documents.
     // Keep the response in browser-managed Blob parts without base64 IPC.
     let parts=[];
     writer={
       write(bytes){parts.push(new Blob([bytes]));},
       close(){},
       abort(){parts=[];}
     };
     handle={getFile:()=>new Blob(parts)};
   }
   port.onmessage=async({data})=>{
     try{
       if(data==='hold'){holdUntil=Date.now()+120000;return;}
       if(data==='discard'){await dispose();return;}
       if(data==='fetch'){
         if(!authorized.mediaURL)throw Error('No media URL');
         return await fetchVideo();
       }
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
window.addEventListener('pagehide',event=>{if(!event.persisted)dispose?.();});
