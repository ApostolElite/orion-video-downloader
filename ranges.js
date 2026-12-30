// Stream immediately. Only split a stable, byte-addressable representation.
globalThis.ovdTransfer=async function(url,credentials,signal,width,write,progress){
 const chunk=2*1024*1024;
 let limit=Math.max(1,Math.min(16,Number(width)||1));
 const main=new AbortController(),ranges=new AbortController();
 const stop=()=>{main.abort();ranges.abort();};
 if(signal.aborted)throw Error('Отменено');
 signal.addEventListener('abort',stop,{once:true});
 let timer,reader,received=0;
 const tick=(ms=30000)=>{clearTimeout(timer);timer=setTimeout(()=>main.abort(),ms);};
 try{
   tick(20000);
   const response=await fetch(url,{credentials,signal:main.signal});
   if(response.status!==200){main.abort();throw Error('HTTP '+response.status);}
   const h=response.headers,encoding=h.get('content-encoding');
   const total=encoding&&encoding!=='identity'?0:Number(h.get('content-length'))||0;
   const modified=h.get('last-modified');
   const stableDate=!h.has('etag')&&Date.parse(h.get('date'))-Date.parse(modified)>=60000;
   const validator=stableDate?'last-modified':'etag',tag=h.get(validator);
   const split=limit>1&&Number.isSafeInteger(total)&&total>=4*chunk&&
     h.get('accept-ranges')?.toLowerCase()!=='none'&&(stableDate||/^"[^"]*"$/.test(tag||''));
   reader=response.body.getReader();
   const queue=[];
   let next=chunk,parallel=false;
   async function range(start,end,probe=false){
     for(let attempt=0;;attempt++){
       if(signal.aborted||ranges.signal.aborted)return {error:Error('Отменено')};
       const result=await readRange(start,end);
       if(!result.error||probe||attempt>=3||signal.aborted||ranges.signal.aborted||
          /Неверный диапазон/.test(result.error.message))return result;
       limit=Math.max(1,Math.floor(limit/2));
       await new Promise(resolve=>setTimeout(resolve,250*2**attempt));
     }
   }
   async function readRange(start,end){
     const ac=new AbortController(),cancel=()=>ac.abort();
     ranges.signal.addEventListener('abort',cancel,{once:true});
     let finished=false,timeout=setTimeout(cancel,20000);
     try{
       const r=await fetch(url,{credentials,signal:ac.signal,headers:{
         Range:'bytes='+start+'-'+end,'If-Range':tag
       }});
       const headers=r.headers;
       if([408,429,500,502,503,504].includes(r.status))throw Error('HTTP '+r.status);
       if(r.status!==206||r.url!==response.url||headers.get(validator)!==tag||
          headers.get('content-range')!=='bytes '+start+'-'+end+'/'+total||
          (headers.get('content-encoding')||'identity')!=='identity')throw Error('Неверный диапазон');
       const bytes=new Uint8Array(end-start+1),rd=r.body.getReader();
       let pos=0;
       while(true){
         clearTimeout(timeout);timeout=setTimeout(cancel,35000);
         const {done,value}=await rd.read();
         if(done)break;
         bytes.set(value,pos);pos+=value.length;
       }
       if(pos!==bytes.length)throw Error('Неполный блок');
       finished=true;return {bytes};
     }catch(error){return {error};}
     finally{clearTimeout(timeout);if(!finished)cancel();ranges.signal.removeEventListener('abort',cancel);}
   }
   function fill(){
     while(queue.length<limit&&next<total&&!ranges.signal.aborted){
       const end=Math.min(next+chunk,total)-1;
       queue.push(range(next,end));next=end+1;
     }
   }
   // Keep the original stream until a second request proves ranges work.
   if(split){queue.push(range(next,next+chunk-1,true));next+=chunk;}
   async function append(data,n){
     if(signal.aborted)throw Error('Отменено');
     await write(data);received+=data.length;progress(received,total,n);
   }
   tick();
   while(true){
     const {done,value}=await reader.read();
     if(done)break;
     tick();
     if(queue.length&&received+value.length>=chunk){
       const cut=chunk-received;
       await append(value.subarray(0,cut),1);
       const probe=await queue.shift();
       if(!probe.error){
         parallel=true;clearTimeout(timer);main.abort();
         fill();await append(probe.bytes,limit);
         break;
       }
       if(cut<value.length)await append(value.subarray(cut),1);
     }else await append(value,1);
   }
   while(parallel&&queue.length){
     const part=await queue.shift();
     if(part.error)throw part.error;
     fill();await append(part.bytes,limit);
   }
   if(signal.aborted||!received||(total&&received!==total))throw Error('Неполный файл');
   return received;
 }finally{
   clearTimeout(timer);stop();signal.removeEventListener('abort',stop);
   await reader?.cancel().catch(()=>{});
 }
};
