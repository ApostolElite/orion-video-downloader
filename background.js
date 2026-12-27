/* Independent implementation: conservative HLS VOD parser and player-source validation. */
(function(root){'use strict';
const LIMIT=192*1024*1024;
function attrs(s){const out={};for(const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g))out[m[1]]=m[2].replace(/^"|"$/g,'');return out;}
function http(raw,base){const u=new URL(raw,base);if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('Недопустимый URL потока');u.hash='';return u.href;}
function parse(text,base){const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);if(lines[0]!=='#EXTM3U')throw Error('Ответ не является HLS-плейлистом');const variants=[],audio=new Map(),segments=[];let pending=null,range=null,map=null,duration=0,ended=false,protectedStream=false,discontinuity=false,gap=false,previous=null;
for(const line of lines.slice(1)){if(line.startsWith('#EXT-X-MEDIA:')){const a=attrs(line.slice(13));if(a.TYPE==='AUDIO'&&a.URI)audio.set(a['GROUP-ID'],true);}
else if(line.startsWith('#EXT-X-STREAM-INF:'))pending=attrs(line.slice(18));
else if(line.startsWith('#EXT-X-KEY:')||line.startsWith('#EXT-X-SESSION-KEY:')){if(attrs(line.slice(line.indexOf(':')+1)).METHOD!=='NONE')protectedStream=true;}
else if(line.startsWith('#EXT-X-MAP:')){const a=attrs(line.slice(11));map={url:http(a.URI,base),range:a.BYTERANGE?makeRange(a.BYTERANGE,null):null};}
else if(line.startsWith('#EXT-X-BYTERANGE:'))range=line.slice(17);
else if(line.startsWith('#EXTINF:'))duration+=Number(line.slice(8).split(',')[0])||0;
else if(line==='#EXT-X-ENDLIST')ended=true;
else if(line==='#EXT-X-DISCONTINUITY')discontinuity=true;
else if(line==='#EXT-X-GAP')gap=true;
else if(!line.startsWith('#')){const url=http(line,base);if(pending){variants.push({url,height:Number(pending.RESOLUTION?.split('x')[1])||0,bitrate:Number(pending['AVERAGE-BANDWIDTH']||pending.BANDWIDTH)||0,codecs:pending.CODECS||'',audio:pending.AUDIO||''});pending=null;}else{const r=range?makeRange(range,previous?.url===url?previous.range:null):null;segments.push({url,range:r,map});previous={url,range:r};range=null;}}}
for(const v of variants)v.externalAudio=audio.has(v.audio);
return {variants,segments,duration,ended,protectedStream,discontinuity,gap};}
function makeRange(s,prev){const m=/^(\d+)(?:@(\d+))?$/.exec(s);if(!m)throw Error('Некорректный диапазон HLS');const len=Number(m[1]),start=m[2]!==undefined?Number(m[2]):prev?prev.end+1:NaN;const end=start+len-1;if(!Number.isSafeInteger(end)||!Number.isSafeInteger(start)||start<0||len<1)throw Error('Неизвестное смещение HLS');return {start,end};}
function plan(p){if(p.protectedStream)throw Error('Зашифрованный поток не поддерживается');if(p.variants.length)throw Error('Выберите конкретное качество');if(!p.ended)throw Error('Прямой эфир пока не поддерживается');if(p.gap||p.discontinuity)throw Error('Поток с разрывами пока не поддерживается');if(!p.segments.length||p.segments.length>12000)throw Error('Недопустимое число фрагментов');const first=p.segments[0].map;const key=x=>JSON.stringify(x||null);if(p.segments.some(s=>key(s.map)!==key(first)))throw Error('Несколько init-сегментов не поддерживаются');return {parts:[...(first?[first]:[]),...p.segments],ext:first?'mp4':'ts',mime:first?'video/mp4':'video/mp2t'};}
function type(u,t=''){if(typeof u!=='string')return null;if(u.startsWith('blob:'))return 'Blob';let p;try{p=new URL(u).pathname;}catch{return null;}if(/\.(?:m4s|ts|aac|m4a|vtt|srt|jpg|jpeg|png|gif|webp|svg|css|js|woff2?)$/i.test(p)||/mp2t|^audio\//i.test(t))return null;if(/\.m3u8$/i.test(p)||/mpegurl/i.test(t))return 'HLS';if(/\.mpd$/i.test(p)||/dash\+xml/i.test(t))return 'DASH';if(/\.(mp4|webm|mov|m4v|ogv)$/i.test(p)||/^video\/(mp4|webm|quicktime|ogg)/i.test(t))return 'Видео';return null;}
function height(v){const s=String(v??'').trim();return Number(s.match(/^(?:\d{2,5}x)?(\d{3,4})p?$/i)?.[1]||({hd:720,fullhd:1080,fhd:1080,uhd:2160,'4k':2160}[s.toLowerCase()])||0);}
function ts(b){return b.length>=188&&b[0]===0x47&&(b.length<376||b[188]===0x47);}
function mp4(b){return b.length>=8&&['ftyp','styp','moof','moov','sidx','emsg','free','mdat'].includes(String.fromCharCode(...b.slice(4,8)));}
const api={parse,plan,type,height,http,ts,mp4,LIMIT};root.OVDCore=api;
})(globalThis);

;
const api=globalThis.browser||chrome;
async function read(r,max){if(!r.body?.getReader)throw Error('Потоковое чтение недоступно');const reader=r.body.getReader(),parts=[];let n=0;try{for(;;){const {done,value}=await reader.read();if(done)break;n+=value.length;if(n>max)throw Error('Лимит ответа превышен');parts.push(value);}}finally{await reader.cancel().catch(()=>{});}const b=new Uint8Array(n);let i=0;for(const p of parts){b.set(p,i);i+=p.length;}return b;}
// Browser-owned downloads keep streaming directly; no file buffering or duplicate requests.
const ownDownloads=new Map();
function safeDownloadName(raw){let name=String(raw||'video.mp4').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'_').replace(/^[. ]+|[. ]+$/g,'');return name||'video.mp4';}
function pruneDownloadNames(){
 const now=Date.now();

 for(const [id,x] of ownDownloads)if(now-x.created>86400000)ownDownloads.delete(id);
 while(ownDownloads.size>=256)ownDownloads.delete(ownDownloads.keys().next().value);
}
function downloadSearch(id){const q={id};return globalThis.browser?api.downloads.search(q):new Promise((ok,no)=>api.downloads.search(q,r=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(r)));}
function nameMatches(actual,wanted){
 const base=String(actual||'').split(/[\\/]/).pop().normalize('NFC');
 if(base===wanted)return true;
 const i=wanted.lastIndexOf('.');if(i<=0)return false;
 const prefix=wanted.slice(0,i),ext=wanted.slice(i);
 // Browsers may append (1), (2), ... to avoid overwriting existing files.
 return base.startsWith(prefix+' (')&&base.endsWith(ext)&&/^ \(\d+\)$/.test(base.slice(prefix.length,-ext.length));
}
async function checkCompletedName(id,entry){
 if(entry.saveAs||!api.downloads?.search)return;
 try{const item=(await downloadSearch(id))?.[0];if(item?.state==='complete'&&item.filename&&!nameMatches(item.filename,entry.filename)){
 const message=api.tabs.sendMessage(entry.tabId,{kind:'ovdDownloadName',url:entry.url},{frameId:0});message?.catch?.(()=>{});
 }}catch{}
}
try{api.downloads?.onChanged?.addListener(delta=>{
 const entry=ownDownloads.get(delta.id);if(!entry)return;
 if(delta.state?.current==='complete'){ownDownloads.delete(delta.id);checkCompletedName(delta.id,entry);}
 else if(delta.state?.current==='interrupted')ownDownloads.delete(delta.id);
});}catch{}
async function nativeDownload(m,url,tabId){
 pruneDownloadNames();const entry={url,tabId,filename:safeDownloadName(m.filename),saveAs:m.saveAs===true,created:Date.now(),id:null};

 const opts={url,filename:entry.filename};if(entry.saveAs)opts.saveAs=true;
 const id=globalThis.browser?await api.downloads.download(opts):await new Promise((ok,no)=>api.downloads.download(opts,r=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(r)));
 if(id!=null){entry.id=id;ownDownloads.set(id,entry);checkCompletedName(id,entry);}return id;

}
// One streamed response per tab. Pull small blocks so WebKit never has to
// serialize an entire video through runtime.sendMessage.
const namedStreams=new Map();
const blockSize=384*1024;
function closeStream(job){
 if(namedStreams.get(job.tab)===job)namedStreams.delete(job.tab);
 clearTimeout(job.timer);
 job.controller.abort();
 job.reader?.cancel().catch(()=>{});
}
function keepStream(job){
 clearTimeout(job.timer);
 job.timer=setTimeout(()=>closeStream(job),24000);
}
async function namedBlock(m,sender){
 const tab=sender.tab.id;
 let job=namedStreams.get(tab);
 if(typeof m.key!=='string'||!m.key||m.key.length>100)throw Error('Неизвестный запрос');
 if(m.kind==='fileCancel'){
   if(job?.key===m.key)closeStream(job);
   return {cancelled:true};
 }
 if(m.offset===0){
   const url=OVDCore.http(m.url);
   if(job)closeStream(job);
   job={tab,url,key:m.key,controller:new AbortController(),offset:0,total:0};
   namedStreams.set(tab,job);
 }
 if(!job||job.key!==m.key||m.offset!==job.offset||job.busy)throw Error('Соединение прервано');
 job.busy=true;
 keepStream(job);
 try{
   if(!job.reader){
     const response=await fetch(job.url,{credentials:'include',signal:job.controller.signal});
     if(response.status!==200)throw Error('HTTP '+response.status);
     if(!response.body?.getReader)throw Error('Нет потокового чтения');
     const encoding=response.headers.get('content-encoding');
     if(!encoding||encoding==='identity')job.total=Number(response.headers.get('content-length'))||0;
     if(job.total>OVDCore.LIMIT)throw Error('Файл больше 192 МиБ');
     job.reader=response.body.getReader();
   }
   const buf=new Uint8Array(blockSize);
   let count=0,done=false;
   while(count<blockSize){
     if(!job.tail?.length){
       const chunk=await job.reader.read();
       if(chunk.done){done=true;break;}
       job.tail=chunk.value;
     }
     const size=Math.min(job.tail.length,blockSize-count);
     if(job.offset+count+size>OVDCore.LIMIT)throw Error('Файл больше 192 МиБ');
     buf.set(job.tail.subarray(0,size),count);
     job.tail=job.tail.subarray(size);
     count+=size;
   }
   if(job.controller.signal.aborted)throw Error('Время ожидания истекло');
   job.offset+=count;
   if(job.total&&(job.offset>job.total||(done&&job.offset!==job.total)))throw Error('Неполный ответ сервера');
   let str='';
   for(let i=0;i<count;i+=16384)str+=String.fromCharCode(...buf.subarray(i,Math.min(count,i+16384)));
   const result={base64:btoa(str),done,total:job.total,offset:job.offset};
   if(done)closeStream(job);else keepStream(job);
   return result;
 }catch(e){closeStream(job);throw e;}
 finally{job.busy=false;}
}
api.runtime.onMessage.addListener((m,s,reply)=>{
 if(!s.tab)return;
 if(m.kind==='fileBlock'||m.kind==='fileCancel'){
   if(s.frameId>0)return;
   namedBlock(m,s).then(reply,e=>reply({error:String(e.message||e)}));
   return true;
 }
 if(m.kind==='frameMedia'){
   if(s.frameId===0||m.data?.ovd!==1)return;
   const packet={kind:'ovdFrame',data:m.data,frameUrl:s.url};
   // Some Orion versions omit frameId or lack targeted messaging.
   const deliver=async()=>{
     try{await api.tabs.sendMessage(s.tab.id,packet,{frameId:0});}
     catch{await api.tabs.sendMessage(s.tab.id,packet);}
   };
   deliver().then(()=>reply(true),()=>reply(false));
   return true;
 }
 if(!['manifest','segment','download','downloadState','metadataRange'].includes(m.kind))return;(async()=>{try{if(m.kind==='downloadState'){const q={id:m.id};const a=globalThis.browser?await api.downloads.search(q):await new Promise((ok,no)=>api.downloads.search(q,r=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(r)));reply({item:a[0]});return;}const url=OVDCore.http(m.url);if(m.kind==='download'){const id=await nativeDownload(m,url,s.tab.id);reply({id});return;}if(m.kind==='metadataRange'){const {start,end}=m.range||{};if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end-start>=2*1024*1024)throw Error('Недопустимый диапазон метаданных');const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),3500);try{const r=await fetch(url,{credentials:'include',headers:{Range:`bytes=${start}-${end}`},signal:ac.signal});const x=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range')||'');if(r.status!==206||!x||+x[1]!==start||+x[2]!==Math.min(end,+x[3]-1)){r.body?.cancel().catch(()=>{});throw Error('Сервер не подтвердил диапазон');}const bytes=await read(r,end-start+1);if(bytes.length!==+x[2]-start+1)throw Error('Неполный диапазон');let str='';for(let i=0;i<bytes.length;i+=16384)str+=String.fromCharCode(...bytes.subarray(i,i+16384));reply({base64:btoa(str),total:+x[3]});return;}finally{clearTimeout(timer);}}const headers={};if(m.range){const {start,end}=m.range;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end-start>=12*1024*1024)throw Error('Недопустимый диапазон');headers.Range=`bytes=${start}-${end}`;}const ac=new AbortController(),timer=setTimeout(()=>ac.abort(),25000);try{const r=await fetch(url,{credentials:'include',headers,signal:ac.signal});if(!r.ok)throw Error('HTTP '+r.status);if(m.range&&(r.status!==206||!r.headers.get('content-range')?.startsWith(`bytes ${m.range.start}-${m.range.end}/`)))throw Error('Сервер не подтвердил диапазон');const b=await read(r,m.kind==='manifest'?2*1024*1024:12*1024*1024);if(m.kind==='manifest'){const text=new TextDecoder().decode(b);if(!/^\s*#EXTM3U|<MPD[\s>]/i.test(text))throw Error('Ответ не является манифестом');reply({text,url:r.url});}else{if(m.range&&b.length!==m.range.end-m.range.start+1)throw Error('Неполный диапазон');let str='';for(let i=0;i<b.length;i+=16384)str+=String.fromCharCode(...b.subarray(i,i+16384));reply({base64:btoa(str)});}}finally{clearTimeout(timer);}}catch(e){reply({error:String(e.message||e)});}})();return true;});
