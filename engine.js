// Download in the extension document. A hidden tab need not schedule requests.
globalThis.OVDEngine=(()=>{
 function pause(ms,signal){
   return new Promise((ok,no)=>{
     const timer=setTimeout(()=>{signal.removeEventListener('abort',cancel);ok();},ms);
     function cancel(){clearTimeout(timer);no(Error('Отменено'));}
     if(signal.aborted)cancel();else signal.addEventListener('abort',cancel,{once:true});
   });
 }
 async function get(part,signal,limit=24*1024*1024,onRetry=()=>{},onRead=()=>{}){
   const {url,range}=part;
   for(let attempt=0;attempt<5;attempt++){
     if(signal.aborted)throw Error('Отменено');
     const ac=new AbortController(),abort=()=>ac.abort();
     signal.addEventListener('abort',abort,{once:true});
     let finished=false,timedOut=false;
     const expire=()=>{timedOut=true;abort();};
     let timer=setTimeout(expire,20000);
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
         clearTimeout(timer);timer=setTimeout(expire,35000);
         const {done,value}=await rd.read();if(done){finished=true;break;}
         size+=value.length;if(size>limit)throw Error('Слишком большой сегмент');
         blocks.push(value);onRead(size);
       }
       if(!size||expected&&expected!==size)throw Error('Неполный сегмент');
       const data=new Uint8Array(size);
       let pos=0;for(const b of blocks){data.set(b,pos);pos+=b.length;}
       return {data,url:r.url||url};
     }catch(e){
       if(signal.aborted)throw Error('Отменено');
       const interrupted=timedOut||e.name==='AbortError'||/abort|interrupted|cancelled/i.test(e.message);
       const temporary=interrupted||e.name==='TypeError'||/^(Load failed|NetworkError|HTTP (408|429|5\d\d)|Неполный сегмент)/i.test(e.message);
       if(!temporary||attempt>=(interrupted?4:2)){
         if(!temporary&&!/^HTTP 40[13]/.test(e.message))throw e;
         const error=Error(timedOut?'Сервер долго не передаёт данные':interrupted?'Соединение прервано':e.message);
         error.network=true;throw error;
       }
       onRetry(attempt+1);
     }finally{clearTimeout(timer);if(!finished)abort();signal.removeEventListener('abort',abort);}
     await pause(250*2**attempt,signal);
   }
 }
 async function playlist(url,signal){
   const r=await get({url},signal,2097152);
   return OVDCore.parse(new TextDecoder().decode(r.data),r.url);
 }
 async function assemble(m,signal,notify){
   const controller=new AbortController(),cancel=()=>controller.abort();
   if(signal.aborted)throw Error('Отменено');
   signal.addEventListener('abort',cancel,{once:true});
   try{return await run(m,controller.signal,notify);}
   finally{signal.removeEventListener('abort',cancel);cancel();}
 }
 async function run(m,signal,notify){
   const width=Math.min(16,Math.max(1,Math.floor(+m.width)||4));
   let bytes=0;
   const parts=[];
   let pending=[],length=0;
   const flush=()=>{if(length)parts.push(new Blob(pending));pending=[];length=0;};
   if(!m.hls){
     await ovdTransfer(OVDCore.http(m.url),'include',signal,width,b=>{
       pending.push(b);length+=b.length;if(length>=2097152)flush();
     },notify,true);
     flush();return {blob:new Blob(parts)};
   }
   function load(url){
     const hit=m.cache?.find(x=>x.url===url);
     if(hit)return Promise.resolve(OVDCore.parse(hit.text,OVDCore.http(hit.base)));
     return playlist(url,signal);
   }
   let audio=m.audio;
   let [p,other]=await Promise.all([load(m.url),audio?load(audio):null]);
   if(p.protectedStream)throw Error('Зашифрованный поток');
   if(p.variants.length){
     const choice=p.variants.sort((a,b)=>b.height-a.height||b.bitrate-a.bitrate)[0];
     audio=choice.audioURL;[p,other]=await Promise.all([load(choice.url),audio?load(audio):null]);
   }
   const v=OVDCore.plan(p);
   const a=other?OVDCore.plan(other):null;
   if(other&&(!p.duration||!other.duration||Math.abs(other.duration-p.duration)>Math.max(2,p.duration*.005)))throw Error('Длительность дорожек отличается');
   if(a&&a.ext!==v.ext)throw Error('Разные контейнеры аудио и видео');
   const count=v.parts.length+(a?.parts.length||0);
   let complete=0,active=0,parallel=width,lastReduction=-Infinity,good=0,media=false;
   function slowDown(){
     const now=Date.now();
     if(now-lastReduction<500)return;
     parallel=Math.max(1,Math.floor(parallel/2));lastReduction=now;good=0;
   }
   const waiting=[];
   function pump(){
     if(signal.aborted){
       for(const entry of waiting.splice(0))entry.resolve({error:Error('Отменено')});
       return;
     }
     while(active<parallel&&waiting.length){
       active++;
       const {part,resolve}=waiting.shift();
       let high=0;
       get(part,signal,undefined,slowDown,size=>{
         if(size<=high||signal.aborted)return;
         bytes+=size-high;high=size;
         if('map' in part)media=true;
         notify(bytes,0,parallel,complete,count,media);
       }).then(({data})=>{
         if(parallel<width&&++good>=Math.max(3,parallel)){good=0;parallel++;}
         if('map' in part)media=true;
         complete++;notify(bytes,0,parallel,complete,count,media);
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
