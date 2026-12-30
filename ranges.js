// Stream immediately. Only split a stable, byte-addressable representation.
globalThis.ovdTransfer=async function(url,credentials,signal,width,write,progress,boundedStart=false){
 const chunk=2*1024*1024;
 const maxWidth=Math.max(1,Math.min(16,Number(width)||1));
 let limit=maxWidth,good=0,lastPressure=-Infinity;
 function pressure(){
   if(Date.now()-lastPressure<1000)return;
   lastPressure=Date.now();good=0;limit=Math.max(1,Math.floor(limit/2));
 }
 function recovered(){
   if(limit<maxWidth&&++good>=Math.max(3,limit)){good=0;limit++;}
 }
 const main=new AbortController(),ranges=new AbortController();
 const stop=()=>{main.abort();ranges.abort();};
 if(signal.aborted)throw Error('Отменено');
 signal.addEventListener('abort',stop,{once:true});
 let timer,reader,received=0;
 const tick=(ms=30000)=>{clearTimeout(timer);timer=setTimeout(()=>main.abort(),ms);};
 try{
   tick(7500);
   // WebKit can buffer an entire extension fetch before exposing its body.
   // Request the first usable block directly, not a throwaway HEAD request.
   const bounded=boundedStart&&limit>1;
   const response=await fetch(url,{credentials,signal:main.signal,
     ...(bounded?{headers:{Range:'bytes=0-'+(chunk-1)}}:{})});
   const partial=bounded&&response.status===206;
   const restart=()=>{
     main.abort();
     return globalThis.ovdTransfer(url,credentials,signal,width,write,progress,false);
   };
   if(bounded&&[400,416].includes(response.status))return restart();
   if(!partial&&response.status!==200){main.abort();throw Error('HTTP '+response.status);}
   const h=response.headers,encoding=h.get('content-encoding');
   const span=partial&&/^bytes 0-(\d+)\/(\d+)$/.exec(h.get('content-range')||'');
   const total=encoding&&encoding!=='identity'?0:Number(partial?span?.[2]:h.get('content-length'))||0;
   if(partial&&(!span||!Number.isSafeInteger(total)||total<1||Number(span[1])!==Math.min(total,chunk)-1))return restart();
   const modified=h.get('last-modified');
   const dated=Date.parse(modified);
   // Last-Modified is visible to CORS JavaScript even when Date and ETag
   // are not. Check it on each 206 without sending an unsafe If-Range.
   const corsDate=!h.has('etag')&&!h.has('date')&&response.type==='cors'&&
     Number.isFinite(dated)&&Date.now()-dated>=60000;
   const stableDate=corsDate||(!h.has('etag')&&Date.parse(h.get('date'))-dated>=60000);
   const validator=stableDate?'last-modified':'etag',tag=h.get(validator);
   const split=limit>1&&Number.isSafeInteger(total)&&total>=(partial?chunk+1:4*chunk)&&
     h.get('accept-ranges')?.toLowerCase()!=='none'&&(stableDate||/^"[^"]*"$/.test(tag||''));
   if(partial&&total>chunk&&!split)return restart();
   reader=response.body.getReader();
   // On large files amortize request latency after the 2 MiB startup block.
   // Keep the queued payload bounded even at the highest setting.
   const block=total>=256*1024*1024?4*1024*1024:chunk;
   const queue=[];
   // Report received bytes across all partial requests, not just blocks
   // already written in order. A retried prefix is counted only once.
   let downloaded=0,lastReport=0;
   function record(delta,n){
     downloaded+=delta;
     const now=Date.now();
     if(!lastReport||now-lastReport>=80){
       lastReport=now;
       progress(total?Math.min(downloaded,total-1):downloaded,total,n);
     }
   }
   let next=chunk,parallel=false,confirmed=false;
   async function range(start,end,probe=false){
     let high=0;
     function advanced(pos){
       if(pos>high){record(pos-high,limit);high=pos;}
     }
     for(let attempt=0;;attempt++){
       if(signal.aborted||ranges.signal.aborted)return {error:Error('Отменено')};
       const result=await readRange(start,end,advanced);
       if(!result.error||probe||attempt>=3||signal.aborted||ranges.signal.aborted||
          /Неверный диапазон/.test(result.error.message))return result;
       pressure();
       await new Promise(resolve=>setTimeout(resolve,250*2**attempt));
     }
   }
   async function readRange(start,end,advanced){
     const ac=new AbortController(),cancel=()=>ac.abort();
     ranges.signal.addEventListener('abort',cancel,{once:true});
     let finished=false,timeout=setTimeout(cancel,20000);
     try{
       const r=await fetch(url,{credentials,signal:ac.signal,headers:{
         Range:'bytes='+start+'-'+end,...(response.type==='cors'?{}:{'If-Range':tag})
       }});
       const headers=r.headers;
       if([408,429,500,502,503,504].includes(r.status))throw Error('HTTP '+r.status);
       if(r.status!==206||r.url!==response.url||headers.get(validator)!==tag||
          headers.get('content-range')!=='bytes '+start+'-'+end+'/'+total||
          (headers.get('content-encoding')||'identity')!=='identity')throw Error('Неверный диапазон');
       if(!partial&&start===chunk&&!confirmed){
         confirmed=true;
         // One slot is used by the initial GET and another by the probe.
         fill(Math.max(1,limit-1));
       }
       const bytes=new Uint8Array(end-start+1),rd=r.body.getReader();
       let pos=0;
       while(true){
         clearTimeout(timeout);timeout=setTimeout(cancel,35000);
         const {done,value}=await rd.read();
         if(done)break;
         bytes.set(value,pos);pos+=value.length;advanced(pos);
       }
       if(pos!==bytes.length)throw Error('Неполный блок');
       finished=true;return {bytes};
     }catch(error){return {error};}
     finally{clearTimeout(timeout);if(!finished)cancel();ranges.signal.removeEventListener('abort',cancel);}
   }
   function fill(cap=limit){
     while(queue.length<cap&&next<total&&!ranges.signal.aborted){
       const end=Math.min(next+block,total)-1;
       queue.push(range(next,end));next=end+1;
     }
   }
   // Keep the original stream until a second request proves ranges work.
   if(split){
     if(partial){confirmed=true;fill(limit-1);}
     else{queue.push(range(next,next+chunk-1,true));next+=chunk;}
   }
   async function append(data,n){
     if(signal.aborted)throw Error('Отменено');
     if(!parallel)record(data.length,n);
     await write(data);received+=data.length;
   }
   tick();
   while(true){
     const {done,value}=await reader.read();
     if(done)break;
     tick();
     if(partial&&received+value.length>Math.min(chunk,total))throw Error('Неверная длина диапазона');
     if(!partial&&queue.length&&received+value.length>=chunk){
       const cut=chunk-received;
       await append(value.subarray(0,cut),confirmed?limit:1);
       const probe=await queue[0];queue.shift();
       if(!probe.error){
         parallel=true;clearTimeout(timer);main.abort();
         fill();await append(probe.bytes,limit);
         break;
       }
       confirmed=false;ranges.abort();queue.length=0;downloaded=received;
       if(cut<value.length)await append(value.subarray(cut),1);
     }else await append(value,confirmed?limit:1);
   }
   if(partial&&split){
     if(received!==chunk)throw Error('Неполный начальный блок');
     clearTimeout(timer);parallel=true;fill();
   }
   while(parallel&&queue.length){
     const part=await queue.shift();
     if(part.error)throw part.error;
     recovered();fill();await append(part.bytes,limit);
   }
   if(signal.aborted||!received||(total&&received!==total))throw Error('Неполный файл');
   progress(received,total,parallel?limit:1);
   return received;
 }finally{
   clearTimeout(timer);stop();signal.removeEventListener('abort',stop);
   await reader?.cancel().catch(()=>{});
 }
};
