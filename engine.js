// Download in the extension document. A hidden tab need not schedule requests.
globalThis.OVDEngine=(()=>{
 async function get(part,signal,limit=24*1024*1024){
   const {url,range}=part;
   for(let attempt=0;attempt<3;attempt++){
     if(signal.aborted)throw Error('Отменено');
     const ac=new AbortController(),abort=()=>ac.abort();
     signal.addEventListener('abort',abort,{once:true});
     let timer=setTimeout(abort,12000);
     try{
       const r=await fetch(OVDCore.http(url),{credentials:'include',signal:ac.signal,
         headers:range?{Range:'bytes='+range.start+'-'+range.end}:{}});
       if(r.status!==(range?206:200))throw Error('HTTP '+r.status);
       if(range&&!r.headers.get('content-range')?.startsWith('bytes '+range.start+'-'+range.end+'/'))throw Error('Ошибочный диапазон');
       const expected=range?range.end-range.start+1:r.headers.get('content-encoding')?0:+r.headers.get('content-length');
       if(expected>limit)throw Error('Слишком большой сегмент');
       const rd=r.body.getReader(),blocks=[];
       let size=0;
       while(true){
         clearTimeout(timer);timer=setTimeout(abort,20000);
         const {done,value}=await rd.read();if(done)break;
         size+=value.length;if(size>limit)throw Error('Слишком большой сегмент');
         blocks.push(value);
       }
       if(!size||expected&&expected!==size)throw Error('Неполный сегмент');
       const data=new Uint8Array(size);
       let pos=0;for(const b of blocks){data.set(b,pos);pos+=b.length;}
       return {data,url:r.url||url};
     }catch(e){
       if(signal.aborted||attempt===2||/^HTTP 40[134]/.test(e.message))throw e;
       await new Promise(resolve=>setTimeout(resolve,200*(attempt+1)));
     }finally{clearTimeout(timer);abort();signal.removeEventListener('abort',abort);}
   }
 }
 async function playlist(url,signal){
   const r=await get({url},signal,2097152);
   return OVDCore.parse(new TextDecoder().decode(r.data),r.url);
 }
 async function assemble(m,signal,notify){
   const width=Math.min(16,Math.max(1,Math.floor(+m.width)||4));
   let bytes=0;
   const parts=[];
   let pending=[],length=0;
   const flush=()=>{if(length)parts.push(new Blob(pending));pending=[];length=0;};
   if(!m.hls){
     await ovdTransfer(OVDCore.http(m.url),'include',signal,width,b=>{
       pending.push(b);length+=b.length;if(length>=2097152)flush();
     },notify);
     flush();return {blob:new Blob(parts)};
   }
   let p=await playlist(m.url,signal),audio=m.audio;
   if(p.protectedStream)throw Error('Зашифрованный поток');
   if(p.variants.length){
     const choice=p.variants.sort((a,b)=>b.height-a.height||b.bitrate-a.bitrate)[0];
     audio=choice.audioURL;p=await playlist(choice.url,signal);
   }
   const v=OVDCore.plan(p);
   const other=audio?await playlist(audio,signal):null,a=other?OVDCore.plan(other):null;
   if(other&&(!p.duration||!other.duration||Math.abs(other.duration-p.duration)>Math.max(2,p.duration*.005)))throw Error('Длительность дорожек отличается');
   if(a&&a.ext!==v.ext)throw Error('Разные контейнеры аудио и видео');
   const count=v.parts.length+(a?.parts.length||0);
   let complete=0,active=0;
   const waiting=[];
   function pump(){
     while(active<width&&waiting.length){
       active++;
       const {part,resolve}=waiting.shift();
       get(part,signal).then(({data})=>{
         bytes+=data.length;complete++;notify(bytes,0,width,complete,count);
         resolve({data});
       },error=>resolve({error})).finally(()=>{active--;pump();});
     }
   }
   function schedule(part){return new Promise(resolve=>{waiting.push({part,resolve});pump();});}
   async function take(job){const r=await job;if(r.error)throw r.error;return r.data;}
   let mux;
   if(a&&v.ext==='ts')mux=OVDMux.tsPair();
   else if(a){
     const [vi,ai]=await Promise.all([v,a].map(t=>take(schedule(t.parts.shift()))));
     mux=OVDMux.pair(vi,ai);parts.push(mux.header);
   }
   function track(plan,sound){
     const q=[];let i=0;
     function fill(){
       while(i<plan.parts.length&&q.length<(a?Math.ceil(width*.75):width+2))q.push(schedule(plan.parts[i++]));
     }
     return async()=>{
       fill();if(!q.length)return null;
       const data=await take(q.shift());fill();
       if(mux)return mux.fragment(data,sound);
       if(plan.ext==='ts'?!OVDCore.ts(data):!OVDCore.mp4(data))throw Error('Неверный формат сегмента');
       return {time:0,emit:()=>new Blob([data])};
     };
   }
   const video=track(v,false),sound=a?track(a,true):async()=>null;
   let [x,y]=await Promise.all([video(),sound()]);
   if(y&&Math.abs(x.time-y.time)>.6)throw Error('Начало дорожек не совпадает');
   while(x||y){
     if(signal.aborted)throw Error('Отменено');
     if(!y||x&&(parts.length===0||x.time<=y.time)){parts.push(x.emit());x=await video();}
     else{parts.push(y.emit());y=await sound();}
   }
   return {blob:new Blob(parts,{type:v.mime}),ext:v.ext,mime:v.mime};
 }
 return {assemble,get};
})();
