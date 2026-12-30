// Download in the extension document. A hidden tab need not schedule requests.
globalThis.OVDEngine=(()=>{
// Static DASH: resolve the selected representation only. No script execution,
// external XML entities, license requests or synthetic CDN parameters.
function dash(text,base,height=0){
 const fail=()=>{throw Error('Неподдерживаемая структура DASH');};
 if(!text||text.length>2097152||/<!DOCTYPE|<!ENTITY/i.test(text))fail();
 const root=new DOMParser().parseFromString(text,'application/xml').documentElement;
 const children=(n,k)=>Array.from(n?.children||[]).filter(x=>x.localName===k);
 const child=(n,k)=>children(n,k)[0];
 const attr=(n,k)=>n?.getAttribute(k);
 if(root.localName!=='MPD'||children(root,'Period').length!==1)fail();
 if(attr(root,'type')==='dynamic')throw Error('Прямой эфир DASH не поддерживается');
 if(root.getElementsByTagNameNS('*','ContentProtection').length)throw Error('Защищённый DASH не поддерживается');
 const period=child(root,'Period');
 const iso=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?$/.exec(attr(period,'duration')||attr(root,'mediaPresentationDuration'));
 const duration=iso?(+iso[1]||0)*3600+(+iso[2]||0)*60+(+iso[3]||0):0;
 const tracks={video:[],audio:[]};
 for(const set of children(period,'AdaptationSet')){
   for(const rep of children(set,'Representation')){
     const field=k=>attr(rep,k)||attr(set,k)||'';
     const mime=field('mimeType'),codec=field('codecs');
     const kind=field('contentType')||mime.split('/')[0]||(+field('height')?'video':/^mp4a/.test(codec)?'audio':'');
     if(kind!=='video'&&kind!=='audio')continue;
     tracks[kind].push({set,rep,height:+field('height'),rate:+field('bandwidth')||0,
       main:attr(child(set,'Role'),'value')==='main',supported:!mime||/\/mp4$/i.test(mime)});
   }
 }
 const videos=tracks.video.filter(t=>t.supported).sort((a,b)=>b.height-a.height||b.rate-a.rate);
 const audio=tracks.audio.filter(t=>t.supported).sort((a,b)=>b.main-a.main||b.rate-a.rate)[0];
 const video=height?videos.find(t=>t.height===height):videos[0];
 if(!video||tracks.audio.length&&!audio)fail();
 function build({set,rep,rate}){
   const path=[root,period,set,rep];
   let url=base;
   for(const node of path){
     const ref=child(node,'BaseURL')?.textContent.trim();
     if(ref)url=OVDCore.http(ref,url);
   }
   const nodes=path.reverse().flatMap(n=>Array.from(n.children).filter(x=>['SegmentTemplate','SegmentList','SegmentBase'].includes(x.localName)));
   const type=nodes[0]?.localName;
   if(!type)fail();
   const levels=nodes.filter(n=>n.localName===type);
   const get=k=>levels.map(n=>attr(n,k)).find(x=>x!=null);
   const first=k=>levels.map(n=>child(n,k)).find(Boolean);
   const plan={ext:'mp4',mime:'video/mp4',parts:[]};
   const part=(source,span,map=false)=>{
     const p={url:source?OVDCore.http(source,url):url,map};
     if(span){
       if(!/^\d+-\d+$/.test(span))fail();
       const [start,end]=span.split('-').map(Number);
       if(!Number.isSafeInteger(end)||start>end)fail();
       p.range={start,end};
     }
     return p;
   };
   const init=first('Initialization');
   if(type==='SegmentTemplate'){
     const media=get('media'),start=Number(get('startNumber')??1),scale=Number(get('timescale')??1);
     if(!media||!Number.isSafeInteger(start)||start<0||!(scale>0))fail();
     const expand=(str,t,n)=>{
       if(!str||str.length>8192)fail();
       return str.replace(/\$\$|\$(RepresentationID|Bandwidth|Time|Number)(?:%0(\d{1,2})d)?\$/g,(full,key,pad)=>{
         if(full==='$$')return '$';
         const v={RepresentationID:attr(rep,'id'),Bandwidth:rate,Time:t,Number:n}[key];
         if(v==null||String(v).length>256)fail();
         return String(v).padStart(+pad||0,'0');
       });
     };
     plan.parts.push(part(expand(get('initialization'),0,start),null,true));
     let t=0,n=start,chars=0;
     function push(d,count){
       if(!Number.isSafeInteger(d)||d<=0||!Number.isSafeInteger(count)||count<=0||count+plan.parts.length>12001)fail();
       for(let i=0;i<count;i++){
         if(!Number.isSafeInteger(t)||t<0)fail();
         const item=part(expand(media,t,n++));
         chars+=item.url.length;if(chars>8388608)fail();
         plan.parts.push(item);t+=d;
       }
     }
     const timeline=children(first('SegmentTimeline'),'S');
     if(timeline.length){
       for(const [i,s] of timeline.entries()){
         t=Number(attr(s,'t')??t);
         const d=+attr(s,'d'),r=Number(attr(s,'r')??0);
         const end=Number(attr(timeline[i+1],'t')??(duration*scale+Number(get('presentationTimeOffset')||0)));
         push(d,r===-1?Math.ceil((end-t)/d):r+1);
       }
     }else{
       const d=+get('duration');push(d,Math.ceil(duration*scale/d));
     }
   }else{
     if(!init)fail();
     plan.parts.push(part(attr(init,'sourceURL'),attr(init,'range'),true));
     if(type==='SegmentBase'){
       if(!get('indexRange'))fail();
       plan.index=part(null,get('indexRange'));
     }else{
       const segments=children(nodes[0],'SegmentURL');
       if(!segments.length||segments.length>12000)fail();
       for(const s of segments)plan.parts.push(part(attr(s,'media'),attr(s,'mediaRange')));
     }
   }
   return plan;
 }
 return {video:build(video),audio:audio?build(audio):null,duration,height:video.height,
   qualities:[...new Set(videos.map(t=>t.height).filter(Boolean))]};
}
function readIndex(plan,b){
 const data=new DataView(b.buffer,b.byteOffset,b.byteLength);
 const fail=()=>{throw Error('Некорректный индекс DASH');};
 if(b.length<32||data.getUint32(4)!==0x73696478||b[8]>1)fail();
 const size=data.getUint32(0),wide=b[8]===1;
 let pos=wide?40:32;
 if(size>b.length||size<pos)fail();
 const count=data.getUint16(pos-2);
 if(!count||count>12000||pos+12*count>size)fail();
 let start=plan.index.range.start+size+(wide?data.getUint32(28)*4294967296+data.getUint32(32):data.getUint32(24));
 for(let i=0;i<count;i++,pos+=12){
   const n=data.getUint32(pos);
   if(!n||n>0x7fffffff||!Number.isSafeInteger(start+n))fail();
   plan.parts.push({url:plan.index.url,range:{start,end:start+n-1},map:false});
   start+=n;
 }
}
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
   if(!m.hls&&!m.dash){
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
   let v,a;
   const read=m.read||get;
   if(m.dash){
     const d=dash(m.dash.text,m.dash.url,m.dash.height);
     v=d.video;a=d.audio;
     for(const plan of [v,a].filter(Boolean)){
       if(plan.index)readIndex(plan,(await read(plan.index,signal,2097152)).data);
       if(m.preview)plan.parts.length=Math.min(3,plan.parts.length);
     }
   }else{
   let audio=m.audio;
   let [p,other]=await Promise.all([load(m.url),audio?load(audio):null]);
   if(p.protectedStream)throw Error('Зашифрованный поток');
   if(p.variants.length){
     const choice=p.variants.sort((a,b)=>b.height-a.height||b.bitrate-a.bitrate)[0];
     audio=choice.audioURL;[p,other]=await Promise.all([load(choice.url),audio?load(audio):null]);
   }
   v=OVDCore.plan(p);
   a=other?OVDCore.plan(other):null;
   if(other&&(!p.duration||!other.duration||Math.abs(other.duration-p.duration)>Math.max(2,p.duration*.005)))throw Error('Длительность дорожек отличается');
   if(a&&a.ext!==v.ext)throw Error('Разные контейнеры аудио и видео');
   if(m.preview)for(const plan of [v,a].filter(Boolean))plan.parts.length=Math.min(3,plan.parts.length);
   }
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
       read(part,signal,undefined,slowDown,size=>{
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
 return {assemble,get,dash};
})();
