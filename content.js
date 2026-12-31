/* Independent implementation: conservative HLS VOD parser and player-source validation. */
(function(root){'use strict';

function attrs(s){const out={};for(const m of s.matchAll(/([A-Z0-9-]+)=("[^"]*"|[^,]*)/g))out[m[1]]=m[2].replace(/^"|"$/g,'');return out;}
function http(raw,base){const u=new URL(raw,base);if(!/^https?:$/.test(u.protocol)||u.username||u.password)throw Error('Недопустимый URL потока');u.hash='';return u.href;}
function parse(text,base){const lines=text.replace(/^\uFEFF/,'').split(/\r?\n/).map(x=>x.trim()).filter(Boolean);if(lines[0]!=='#EXTM3U')throw Error('Ответ не является HLS-плейлистом');const variants=[],audio=new Map(),segments=[];let pending=null,range=null,map=null,duration=0,ended=false,protectedStream=false,discontinuity=false,gap=false,previous=null;
for(const line of lines.slice(1)){if(line.startsWith('#EXT-X-MEDIA:')){const a=attrs(line.slice(13));if(a.TYPE==='AUDIO'&&a.URI)if(!audio.has(a['GROUP-ID'])||a.DEFAULT==='YES')audio.set(a['GROUP-ID'],http(a.URI,base));}
else if(line.startsWith('#EXT-X-STREAM-INF:'))pending=attrs(line.slice(18));
else if(line.startsWith('#EXT-X-KEY:')||line.startsWith('#EXT-X-SESSION-KEY:')){if(attrs(line.slice(line.indexOf(':')+1)).METHOD!=='NONE')protectedStream=true;}
else if(line.startsWith('#EXT-X-MAP:')){const a=attrs(line.slice(11));map={url:http(a.URI,base),range:a.BYTERANGE?makeRange(a.BYTERANGE,null):null};}
else if(line.startsWith('#EXT-X-BYTERANGE:'))range=line.slice(17);
else if(line.startsWith('#EXTINF:'))duration+=Number(line.slice(8).split(',')[0])||0;
else if(line==='#EXT-X-ENDLIST')ended=true;
else if(line==='#EXT-X-DISCONTINUITY')discontinuity=true;
else if(line==='#EXT-X-GAP')gap=true;
else if(!line.startsWith('#')){const url=http(line,base);if(pending){variants.push({url,height:Number(pending.RESOLUTION?.split('x')[1])||0,bitrate:Number(pending['AVERAGE-BANDWIDTH']||pending.BANDWIDTH)||0,codecs:pending.CODECS||'',audio:pending.AUDIO||''});pending=null;}else{const r=range?makeRange(range,previous?.url===url?previous.range:null):null;segments.push({url,range:r,map});previous={url,range:r};range=null;}}}
for(const v of variants){v.audioURL=audio.get(v.audio);v.externalAudio=!!v.audioURL;}
return {variants,segments,duration,ended,protectedStream,discontinuity,gap};}
function makeRange(s,prev){const m=/^(\d+)(?:@(\d+))?$/.exec(s);if(!m)throw Error('Некорректный диапазон HLS');const len=Number(m[1]),start=m[2]!==undefined?Number(m[2]):prev?prev.end+1:NaN;const end=start+len-1;if(!Number.isSafeInteger(end)||!Number.isSafeInteger(start)||start<0||len<1)throw Error('Неизвестное смещение HLS');return {start,end};}
function plan(p){if(p.protectedStream)throw Error('Зашифрованный поток не поддерживается');if(p.variants.length)throw Error('Выберите конкретное качество');if(!p.ended)throw Error('Прямой эфир пока не поддерживается');if(p.gap||p.discontinuity)throw Error('Поток с разрывами пока не поддерживается');if(!p.segments.length||p.segments.length>12000)throw Error('Недопустимое число фрагментов');const first=p.segments[0].map;const key=x=>JSON.stringify(x||null);if(p.segments.some(s=>key(s.map)!==key(first)))throw Error('Несколько init-сегментов не поддерживаются');return {parts:[...(first?[first]:[]),...p.segments],ext:first?'mp4':'ts',mime:first?'video/mp4':'video/mp2t'};}
function type(u,t=''){if(typeof u!=='string')return null;if(u.startsWith('blob:'))return 'Blob';let p;try{p=new URL(u).pathname;}catch{return null;}if(/\.(?:m4s|ts|aac|m4a|vtt|srt|jpg|jpeg|png|gif|webp|svg|css|js|woff2?)$/i.test(p)||/mp2t|^audio\//i.test(t))return null;if(/\.m3u8$/i.test(p)||/mpegurl/i.test(t))return 'HLS';if(/\.mpd$/i.test(p)||/dash\+xml/i.test(t))return 'DASH';if(/\.(mp4|webm|mov|m4v|ogv)$/i.test(p)||/^video\/(mp4|webm|quicktime|ogg)/i.test(t))return 'Видео';return null;}
function height(v){const s=String(v??'').trim();return Number(s.match(/^(?:\d{2,5}x)?(\d{3,4})p?$/i)?.[1]||({hd:720,fullhd:1080,fhd:1080,uhd:2160,'4k':2160}[s.toLowerCase()])||0);}
function ts(b){return b.length>=188&&b[0]===0x47&&(b.length<376||b[188]===0x47);}
function mp4(b){return b.length>=8&&['ftyp','styp','moof','moov','sidx','emsg','free','mdat'].includes(String.fromCharCode(...b.slice(4,8)));}
const api={parse,plan,type,height,http,ts,mp4};root.OVDCore=api;
})(globalThis);

;
/* ISO BMFF metadata reader, no decoder. Reads top-level box headers and moov only. */
const OVD_FAST=(()=>{
 const MAX=2*1024*1024;
 function box(b,p,end=b.length){if(p+8>end)return null;const d=new DataView(b.buffer,b.byteOffset,b.byteLength);let size=d.getUint32(p),head=8;const type=String.fromCharCode(...b.subarray(p+4,p+8));if(size===1){if(p+16>end)return null;size=d.getUint32(p+8)*4294967296+d.getUint32(p+12);head=16;}if(size===0)size=end-p;if(!Number.isSafeInteger(size)||size<head)return null;return {type,size,head,start:p,end:p+size};}
 function children(b,start,end){const a=[];for(let p=start;p+8<=end&&a.length<10000;){const x=box(b,p,end);if(!x||x.end>end)break;a.push(x);p=x.end;}return a;}
 function readMoov(b){const root=box(b,0);if(!root||root.type!=='moov'||root.end>b.length)return null;const d=new DataView(b.buffer,b.byteOffset,b.byteLength);let best=null;for(const trak of children(b,root.head,root.end).filter(x=>x.type==='trak')){const t=children(b,trak.start+trak.head,trak.end),tk=t.find(x=>x.type==='tkhd'),md=t.find(x=>x.type==='mdia');if(!tk||!md)continue;const m=children(b,md.start+md.head,md.end),hd=m.find(x=>x.type==='hdlr');if(!hd||hd.start+hd.head+12>hd.end||String.fromCharCode(...b.subarray(hd.start+hd.head+8,hd.start+hd.head+12))!=='vide')continue;const p=tk.start+tk.head,version=b[p],offset=p+(version===1?88:76);if(![0,1].includes(version)||offset+8>tk.end)continue;let w=Math.round(d.getUint32(offset)/65536),h=Math.round(d.getUint32(offset+4)/65536);const matrix=offset-36;if(d.getInt32(matrix)===0&&d.getInt32(matrix+16)===0&&Math.abs(d.getInt32(matrix+4))===65536&&Math.abs(d.getInt32(matrix+12))===65536)[w,h]=[h,w];let duration=0;const mh=m.find(x=>x.type==='mdhd');if(mh){const p=mh.start+mh.head,v=b[p],q=p+(v===1?20:12);if((v===0||v===1)&&q+(v===1?12:8)<=mh.end){const scale=d.getUint32(q),n=v===1?d.getUint32(q+4)*4294967296+d.getUint32(q+8):d.getUint32(q+4);if(scale&&Number.isSafeInteger(n)&&n>0&&n!==4294967295)duration=n/scale;}}if(w>0&&h>0&&w<=16384&&h<=16384&&(!best||w*h>best.width*best.height))best={width:w,height:h,duration};}return best;}
 async function probe(read){let chunk=await read(0,65535),total=chunk.total,offset=0; if(!Number.isSafeInteger(total)||total<8)return null;for(let i=0;i<32&&offset+8<=total;i++){if(offset<chunk.start||offset+16>chunk.start+chunk.bytes.length&&offset+16<=total||offset+8>chunk.start+chunk.bytes.length)chunk=await read(offset,Math.min(total-1,offset+65535));const p=offset-chunk.start,b=chunk.bytes;const x=box(b,p);if(!x)return null;let size=x.size;if(new DataView(b.buffer,b.byteOffset,b.byteLength).getUint32(p)===0)size=total-offset;if(size< x.head||offset+size>total)return null;if(x.type==='moov'){if(size>MAX)return null;const data=p+size<=b.length?b.subarray(p,p+size):(await read(offset,offset+size-1)).bytes;if(data.length!==size)return null;return readMoov(data);}offset+=size;}return null;}
 // Build a small, independent MP4 with one sync sample from an ordinary
 // unencrypted AVC track. No whole-file download, no CDN URL modification.
 async function thumbnail(read){
   const bad=()=>{throw Error('Кадр MP4 недоступен');};
   const first=await read(0,65535),total=first.total;
   if(!Number.isSafeInteger(total)||total<8)bad();
   let chunk=first,offset=0,moov,ftyp;
   const exact=async(start,end)=>{
     if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end>=total||end<start||end-start>=MAX)bad();
     if(start>=chunk.start&&end<chunk.start+chunk.bytes.length)return chunk.bytes.slice(start-chunk.start,end-chunk.start+1);
     const r=await read(start,end);
     if(r.total!==total||r.start!==start||r.bytes.length!==end-start+1)bad();
     return r.bytes;
   };
   for(let i=0;i<32&&offset+8<=total;i++){
     if(offset<chunk.start||offset+Math.min(16,total-offset)>chunk.start+chunk.bytes.length)
       chunk={start:offset,bytes:await exact(offset,Math.min(total-1,offset+65535))};
     const p=offset-chunk.start,x=box(chunk.bytes,p);
     if(!x)bad();
     const zero=new DataView(chunk.bytes.buffer,chunk.bytes.byteOffset,chunk.bytes.byteLength).getUint32(p)===0;
     const size=zero?total-offset:x.size;
     if(size<x.head||offset+size>total)bad();
     if(x.type==='ftyp'&&size<=4096)ftyp=await exact(offset,offset+size-1);
     if(x.type==='moov'){if(size>MAX)bad();moov=await exact(offset,offset+size-1);if(ftyp)break;}
     offset+=size;
   }
   if(!moov||!ftyp)bad();
   const d=new DataView(moov.buffer,moov.byteOffset,moov.byteLength);
   const root=box(moov,0),kids=x=>children(moov,x.start+x.head,x.end);
   const one=(x,t)=>{const a=kids(x).filter(y=>y.type===t);if(a.length!==1)bad();return a[0];};
   const raw=x=>moov.slice(x.start,x.end);
   const p=x=>x.start+x.head;
   const get=(x,o)=>{if(p(x)+o+4>x.end)bad();return d.getUint32(p(x)+o);};
   const table=(x,stride)=>{const n=get(x,4);if(n>500000||p(x)+8+n*stride>x.end)bad();return n;};
   const traks=kids(root).filter(x=>x.type==='trak');
   const trak=traks.find(x=>{const h=one(one(x,'mdia'),'hdlr');return String.fromCharCode(...moov.subarray(p(h)+8,p(h)+12))==='vide';});
   if(!trak)bad();
   const mdia=one(trak,'mdia'),minf=one(mdia,'minf'),stbl=one(minf,'stbl'),stsd=one(stbl,'stsd'),stts=one(stbl,'stts'),stsc=one(stbl,'stsc'),stsz=one(stbl,'stsz'),mvhd=one(root,'mvhd'),tkhd=one(trak,'tkhd'),mdhd=one(mdia,'mdhd');
   if(get(stsd,4)!==1||!['avc1','avc3'].includes(String.fromCharCode(...moov.subarray(p(stsd)+12,p(stsd)+16))))bad();
   const count=get(stsz,8),fixed=get(stsz,4);
   if(!count||count>500000||(!fixed&&p(stsz)+12+count*4>stsz.end))bad();
   const sampleSize=i=>fixed||get(stsz,12+4*(i-1));
   const timing=table(stts,8);let duration=0,n=0;
   for(let i=0;i<timing;i++){const c=get(stts,8+i*8),dt=get(stts,12+i*8);duration+=c*dt;n+=c;}
   if(n!==count||!Number.isSafeInteger(duration)||!duration)bad();
   let target=1,clock=0;
   for(let i=0;i<timing;i++){const c=get(stts,8+i*8),dt=get(stts,12+i*8);if(!dt)bad();if(clock+c*dt>duration*.4){target+=Math.floor((duration*.4-clock)/dt);break;}clock+=c*dt;target+=c;}
   const sync=kids(stbl).find(x=>x.type==='stss');let sample=target;
   if(sync){sample=0;for(let i=0,n=table(sync,4);i<n;i++){const s=get(sync,8+i*4);if(s<1||s>count)bad();if(s>target)break;sample=s;}if(!sample)bad();}
   const offsets=kids(stbl).find(x=>x.type==='stco'||x.type==='co64');if(!offsets)bad();
   const stride=offsets.type==='co64'?8:4,chunks=table(offsets,stride),runs=table(stsc,12);
   let firstSample=1,start=-1;
   for(let i=0;i<runs;i++){
     const a=get(stsc,8+i*12),b=i+1<runs?get(stsc,8+(i+1)*12):chunks+1,per=get(stsc,12+i*12),desc=get(stsc,16+i*12);
     if(!per||desc!==1||a<1||b<=a||b>chunks+1||(i===0&&a!==1))bad();
     const num=(b-a)*per;
     if(sample<firstSample+num){
       const index=a+Math.floor((sample-firstSample)/per),base=firstSample+(index-a)*per;
       start=get(offsets,8+(index-1)*stride);
       if(stride===8)start=start*4294967296+get(offsets,12+(index-1)*stride);
       for(let s=base;s<sample;s++)start+=sampleSize(s);
       break;
     }
     firstSample+=num;
   }
   const size=sampleSize(sample);if(start<0||!size||size>MAX)bad();
   const data=await exact(start,start+size-1);
   const num=v=>{const a=new Uint8Array(4);new DataView(a.buffer).setUint32(0,v);return a;};
   const join=parts=>{const a=new Uint8Array(parts.reduce((n,b)=>n+b.length,0));let o=0;for(const b of parts){a.set(b,o);o+=b.length;}return a;};
   const make=(t,...parts)=>{const a=join([new Uint8Array(8),...parts]);new DataView(a.buffer).setUint32(0,a.length);a.set([...t].map(c=>c.charCodeAt(0)),4);return a;};
   const full=(t,...v)=>make(t,num(0),...v.map(num));
   const scale=x=>get(x,moov[p(x)]===1?20:12);
   const movieScale=scale(mvhd),mediaScale=scale(mdhd);if(!movieScale||!mediaScale)bad();
   function header(x,ticks,track=false){
     const a=raw(x),v=new DataView(a.buffer),ver=a[x.head],o=x.head+(track?(ver===1?28:20):(ver===1?24:16));
     if(![0,1].includes(ver)||o+(ver===1?8:4)>a.length)bad();
     if(ver===1){v.setUint32(o,0);v.setUint32(o+4,ticks);}else v.setUint32(o,ticks);
     return a;
   }
   // Some WebKit/GStreamer versions never present a one-sample MP4.
   // Repeat the independent sync sample at a normal frame rate. Reuse
   // Blob parts, rather than requesting or allocating more source ranges.
   const frames=12,delta=Math.max(1,Math.round(mediaScale/12));
   const mediaTicks=frames*delta,movieTicks=Math.max(1,Math.round(mediaTicks*movieScale/mediaScale));
   const syncSamples=Array.from({length:frames},(_,i)=>i+1);
   const buildMovie=where=>{
     const tableBox=make('stbl',raw(stsd),full('stts',1,frames,delta),full('stsc',1,1,frames,1),full('stsz',size,frames),full('stco',1,where),full('stss',frames,...syncSamples));
     const media=make('mdia',header(mdhd,mediaTicks),raw(one(mdia,'hdlr')),make('minf',raw(one(minf,'vmhd')),raw(one(minf,'dinf')),tableBox));
     return make('moov',header(mvhd,movieTicks),make('trak',header(tkhd,movieTicks,true),media));
   };
   const moovSize=buildMovie(0).length,movie=buildMovie(ftyp.length+moovSize+8);
   const mdat=new Uint8Array(8);new DataView(mdat.buffer).setUint32(0,8+size*frames);mdat.set([109,100,97,116],4);
   const sampleBlob=new Blob([data]);
   return new Blob([ftyp,movie,mdat,...Array(frames).fill(sampleBlob)],{type:'video/mp4'});
 }
 return {box,readMoov,probe,thumbnail};
})();

let preferNative=false;
let ovdEnabled=true,ovdSwitch,ovdStarted=false;
function setEnabled(value){
 ovdEnabled=value!==false;
 if(ovdEnabled&&!ovdStarted){ovdStarted=true;launchOrion();}
 else ovdSwitch?.(ovdEnabled);
}
const prefs=(globalThis.browser||chrome).storage;
if(prefs?.local){
 let changed=false;
 prefs.onChanged?.addListener((changes,area)=>{
   if(area==='local'&&changes.nativeVideo){preferNative=changes.nativeVideo.newValue===true;ovdSwitch?.(ovdEnabled,true);}
   if(area==='local'&&changes.enabled){changed=true;setEnabled(changes.enabled.newValue);}
 });
 const ready=r=>{preferNative=r?.nativeVideo===true;if(!changed)setEnabled(r?.enabled);};
 try{if(globalThis.browser)prefs.local.get(['enabled','nativeVideo']).then(ready,()=>ready());
 else prefs.local.get(['enabled','nativeVideo'],ready);}catch{ready();}
}else setEnabled(true);
function launchOrion(){
 // Embedded YouTube players and watch pages use only passive DOM discovery.
 const passivePlayer=/(^|\.)(youtube\.com|youtube-nocookie\.com|youtu\.be)$/i.test(location.hostname);
 if(passivePlayer&&window!==window.top)return;
(()=>{const api=globalThis.browser||chrome, topFrame=window===window.top, found=new Map();const names=new Map(), posters=new Map(), sourceMimes=new Map();const meta=new Map(), inspected=new Set(), messages=new Map();const evidence=new Map();let onlyPlayer=true,filter="complete", ready=false,host,shadow,panel,count,list,status,open=false;const classify=OVDCore.type;
// Title synthesis: keep independent evidence, never use a CDN identifier as a title.
const titleEvidence=new Map();let pageFacts=[],power='turbo';
try{power=localStorage.getItem('ovd-power-v084')||'turbo';}catch{}
let adaptiveSlots=8,adaptiveGood=0;function parallel(){return ({eco:4,normal:8,high:16,turbo:32,extreme:64,adaptive:adaptiveSlots,max:Infinity})[power]||32;}function feedback(ms,ok){if(power!=='adaptive')return;if(!ok||ms>4000){adaptiveSlots=Math.max(4,Math.floor(adaptiveSlots*.8));adaptiveGood=0;}else if(ms<1500&&++adaptiveGood>=4){adaptiveSlots=Math.min(32,adaptiveSlots+2);adaptiveGood=0;}}
function cleanName(v){if(typeof v!=='string')return '';v=v.replace(/\s+/g,' ').trim();return !v||/^(https?:|blob:|[\d.]+p?$|ep$|episode$|auto$|default$|video$|stream$|master$|index$|playlist$|manifest$|[a-f0-9-]{20,}$)/i.test(v)?'':v.slice(0,200);}
function facts(raw,rank=1,kind='text'){
 let t=String(raw||'');try{t=decodeURIComponent(t);}catch{}t=t.replace(/\+/g,' ').replace(/\.(?:mp4|webm|mov|m3u8|mpd|m4v|html?)$/i,'').replace(/_/g,' ').replace(/\s+/g,' ').trim();
 let season,episode;const pair=t.match(/\bS(\d{1,3})[ .-]*E(\d{1,4})\b/i)||t.match(/\b(\d{1,3})x(\d{1,4})\b/i);if(pair&&+pair[1]<=100){season=+pair[1];episode=+pair[2];}
 const se=t.match(/(?:season|сезон)\s*[-:№ ]*0*(\d{1,3})(?!\d)/i)||t.match(/(\d{1,3})\s*(?:сезон|season)/i);const ep=t.match(/(?:episode|серия|эпизод|серии)\s*[-:№ ]*0*(\d{1,4})(?!\d)/i)||t.match(/(\d{1,4})\s*(?:серия|эпизод|серии|episode)/i)||t.match(/\b(?:ep|e)[ -]?0*(\d{1,4})\b/i);if(se)season=+se[1];if(ep)episode=+ep[1];
 let title=t.replace(/\bS\d{1,3}[ .-]*E\d{1,4}\b|\b\d{1,3}x\d{1,4}\b/gi,' ').replace(/(?:season|сезон|episode|серия|эпизод|серии)\s*[-: ]*\d+|\d+\s*(?:сезон|серия|эпизод|episode|season)/gi,' ').replace(/\b(?:ep|e)[ -]?\d{1,4}\b/gi,' ').replace(/\b(?:2160|1440|1080|720|540|480|360|240)p\b|\b(?:4k|uhd|fullhd|hevc|h264|h265|x264|x265|web[- ]?dl|bluray)\b/gi,' ').replace(/(?:смотреть онлайн|смотреть бесплатно|watch online|full episode).*$/i,'').replace(/\s+[|•]\s+.*$/,'').replace(/^[\s:–—.-]+|[\s:–—.-]+$/g,'').replace(/\s+/g,' ');
 if(kind==='url')title=title.replace(/-/g,' ').replace(/\s+/g,' ');
 if(/^(?:episode|season|серия|сезон|эпизод|эпизоды|episodes|seasons)$/i.test(title)||!/\p{L}{2}/u.test(title)||/^(?:video|stream|file|media|source|master|index|playlist|manifest|chunk|segment|hls|dash|mp4|watch|embed|player|online|720p|1080p)(?:[\s\d-].*)?$/i.test(title)||/^[\da-f-]{12,}$/i.test(title)||/^[a-z0-9]{24,}$/i.test(title)||/^(?:https?:|blob:)/i.test(title))title='';
 return {title:cleanName(title),season,episode,rank,kind};
}
function episodeFacts(raw,rank=10,kind='local',numeric=false){
 let t=String(raw??'');try{t=decodeURIComponent(t);}catch{}t=t.normalize('NFKC').replace(/([a-zа-яё])([A-ZА-ЯЁ])/g,'$1 $2').replace(/[_./]+/g,' ').trim();
 const out=[]; const put=(k,v)=>{const n=Number(v);if(Number.isInteger(n)&&n>=0&&n<=9999)out.push({[k]:n,rank,kind});};
 const pair=t.match(/(?:^|[^a-z0-9])s\s*0*(\d{1,3})\s*[- ]*e\s*0*(\d{1,4})(?![a-z0-9])/i);if(pair){put('season',pair[1]);put('episode',pair[2]);return out;}
 const ep=t.match(/(?:^|[^\p{L}\d])(?:episodes?|episode\s*number|ep|e|серия|серии|серию|эпизод|выпуск|сер)\s*[-:#№= ]*(?:No\.?\s*)?0*(\d{1,4})(?![\p{L}\d])/iu)||t.match(/(?:^|\D)(\d{1,4})\s*(?:[- ]?(?:я|ая|й|ый))?\s*(?:серия|серии|эпизод|episode|выпуск)(?!\p{L})/iu);
 const se=t.match(/(?:^|[^\p{L}\d])(?:seasons?|сезон)\s*[-:#№= ]*(?:No\.?\s*)?0*(\d{1,3})(?!\d)/iu)||t.match(/(?:^|\D)(\d{1,3})\s*(?:[- ]?(?:й|ый))?\s*(?:сезон|season)(?!\p{L})/iu);
 if(ep)put('episode',ep[1]);if(se)put('season',se[1]);if(!ep&&numeric&&/^\s*(?:№|#|No\.?)?\s*\d{1,4}\s*$/.test(t))put('episode',t.match(/\d+/)[0]);return out;
}
// Recognize episode suffixes in dated CDN filenames, not arbitrary IDs or resolutions.
function decodeMediaText(v){let t=String(v??'');for(let i=0;i<2;i++){try{const d=decodeURIComponent(t);if(d===t)break;t=d;}catch{break;}}return t.normalize('NFKC');}
const heightCache=new Map();function urlHeight(raw){if(heightCache.has(raw))return heightCache.get(raw);const v=computeUrlHeight(raw);if(heightCache.size>=2000)heightCache.delete(heightCache.keys().next().value);heightCache.set(raw,v);return v;}
function computeUrlHeight(raw){try{const u=new URL(raw,document.baseURI);const h=v=>{const m=String(v).match(/^(?:\d{3,5}x)?(2160|1440|1080|900|720|576|540|480|360|240|144)p?$/i);return m?+m[1]:/^(4k|uhd)$/i.test(v)?2160:/^(fhd|fullhd)$/i.test(v)?1080:/^hd$/i.test(v)?720:0;};for(const [k,v] of u.searchParams)if(/^(quality|resolution|height|res|videoquality)$/i.test(k)&&h(v))return h(v);const t=decodeMediaText(u.pathname);const m=t.match(/(?:^|[^\d])(?:\d{3,5}x(2160|1440|1080|900|720|576|540|480|360|240|144)|(2160|1440|1080|900|720|576|540|480|360|240|144)p)(?![\da-z])/i);return m?+(m[1]||m[2]):0;}catch{return 0;}}
function filenameEpisodeFacts(path,rank=7){
 let leaf=decodeMediaText(String(path).split('/').pop()||'');if(!/\.(?:mp4|webm|mov|m4v|mkv|m3u8|mpd)$/i.test(leaf))return [];
 let stem=leaf.replace(/\.[^.]+$/,'').replace(/^\d{10,13}[_ .-]+/,'').replace(/^\d{4}[-_]\d{2}[-_]\d{2}[_ .-]+/,'');
 stem=stem.replace(/(?:[-_. ])(?=[a-f0-9]{7,64}$)(?=[a-f0-9]*[a-f])(?=[a-f0-9]*[0-9])[a-f0-9]+$/i,'');if(/(?:^|[-_. ])(?:hevc|avc|aac|x26[45]|h26[45]|av1|web|webrip)(?:[-_. ]|$)/i.test(stem))stem=stem.replace(/[-_. ][a-f0-9]{7,64}$/i,'');stem=stem.replace(/[_.]+/g,' ');
 const lang=stem.match(/(?:^|[\d_. -])(rus|russian|ru|eng|en|jpn|jap|ukr|sub|subs|dub|raw|vostfr)(?=$|[_. -])/i);const language=lang?.[1].toUpperCase();
 let t=stem.replace(/\b\d{3,5}x\d{3,5}\b/gi,' ').replace(/(?:^|[_. -])(?:2160|1440|1080|900|720|576|540|480|360|240|144)p(?=$|[_. -])/gi,' ').replace(/(?:^|[_. -])(?:4k|uhd|fhd|fullhd|hevc|avc|x26[45]|h26[45]|av1|aac|web[-_. ]?dl|web[-_. ]?rip|web|bluray|bdrip|hdrip|10bit|8bit|opus|ac3|eac3|av01|vp9)(?=$|[_. -])/gi,' ').replace(/[_.]+/g,' ').trim();
 let season,episode,explicit=false;const pair=t.match(/(?:^|[^\p{L}\d])s(?:eason)?[ -]*0*(\d{1,2})[ -]*e(?:p(?:isode)?)?[ -]*0*(\d{1,4})(?![\p{L}\d])/iu)||t.match(/(?:^|[^\d])(\d{1,2})x(\d{1,3})(?!\d)/i);if(pair){season=+pair[1];episode=+pair[2];explicit=true;t=t.replace(pair[0],' ');}else{const e=t.match(/(?:^|[^\p{L}\d])(?:ep(?:isode)?|e|серия|сер|эпизод|seriya|seria)[ -]*0*(\d{1,4})(?![\p{L}\d])/iu)||t.match(/(?:^|[ -])(\d{1,4})[ -]*(?:серия|серии|эпизод|episode)(?!\p{L})/iu);if(e){episode=+e[1];explicit=true;t=t.replace(e[0],' ');}const se=t.match(/(?:^|[^\p{L}\d])(?:season|s|сезон)[ -]*0*(\d{1,2})(?!\d)/iu);if(se){season=+se[1];t=t.replace(se[0],' ');}}
 if(episode==null){const m=t.match(/^(.*?)[ -]+(\d{1,3})[ -]*(rus|russian|ru|eng|en|jpn|jap|ukr|sub|subs|dub|raw|vostfr)(?:[ -]*)$/i)||t.match(/^(.*?)[ -]+(\d{1,3})[ -]*$/);if(m&&/\p{L}{2}/u.test(m[1])&&!/^(?:video|file|stream|segment|chunk|index|master|playlist|source|media|part|clip|track|preview|trailer|sample|movie|film|download|vod|asset|frag|init|render|output|encode|camera|rec|recording|[a-f0-9]{8,})$/i.test(m[1].trim())&&!/(?:^|[ -])(?:part|chunk|segment|frag|track|clip|preview|trailer|sample|version|ver|bitrate|kbps|fps|audio|codec)$/i.test(m[1].trim())&&![144,240,360,480,540,576,720,900].includes(+m[2])){episode=+m[2];t=m[1];explicit=!!m[3];}}
 t=t.replace(/(?:^|[ -])(?:rus|russian|ru|eng|en|jpn|jap|ukr|sub|subs|dub|raw|vostfr)(?=$|[ -])/gi,' ').replace(/[- ]+/g,' ').trim();const title=cleanName(t);const good=title&&/\p{L}{2}/u.test(title)&&! /^(?:video|file|stream|segment|chunk|index|master|playlist|source|media|part|clip|track|preview|trailer|sample|movie|film|download|vod|asset|frag|init)(?:\s|$)/i.test(title)&&! /^[a-f0-9]{12,}$/i.test(title);
 const out=[];if(episode!=null&&episode<=9999)out.push({episode,season,rank:rank+(explicit?6:3),kind:'filename'});else if(season!=null)out.push({season,rank:rank+4,kind:'filename'});if(good||language)out.push({title:good?title.charAt(0).toUpperCase()+title.slice(1):'',episode:explicit?episode:undefined,season,language,rank:rank+(explicit?4:1),kind:'filename'});return out;
}
const familyCache=new Map(), playerFamilies=new Set(), ownMediaRequests=new Map();
function markOwnRequest(u){if(ownMediaRequests.size>=10000)ownMediaRequests.clear();ownMediaRequests.set(u,Date.now()+18000);}
function sourceFamily(u){if(familyCache.has(u))return familyCache.get(u);let key=null;try{const x=new URL(u),fs=filenameEpisodeFacts(x.pathname,7),episode=fs.find(f=>Number.isInteger(f.episode)),title=fs.find(f=>f.title)?.title;if(episode&&title){const normalized=title.normalize('NFKC').toLowerCase().replace(/[^\p{L}\d]+/gu,' ').trim();if(normalized.length>=6&&normalized.split(' ').some(w=>w.length>=4))key=normalized;}}catch{}if(familyCache.size>10000)familyCache.clear();familyCache.set(u,key);return key;}
function registerPlayerFamily(u){const key=sourceFamily(u);if(key)playerFamilies.add(key);}
const urlFactsCache=new Map();function urlFacts(raw,rank=2){const key=rank+"|"+raw;if(urlFactsCache.has(key))return urlFactsCache.get(key);const v=computeUrlFacts(raw,rank);if(urlFactsCache.size>=2000)urlFactsCache.delete(urlFactsCache.keys().next().value);urlFactsCache.set(key,v);return v;}
function computeUrlFacts(raw,rank=2){const out=[];try{const u=new URL(raw,document.baseURI);if(!/^https?:$/.test(u.protocol))return out;const parts=u.pathname.split('/').filter(Boolean).map(decodeMediaText);const path=parts.join('/');out.push(...filenameEpisodeFacts(path,rank));out.push(...episodeFacts(parts.slice(0,-1).join('/'),rank+4,'url'));for(const [i,p] of parts.entries()){const next=parts[i+1]||'';if(/^(?:season|seasons|s|сезон)$/i.test(p)&&/^\d{1,2}$/.test(next))out.push({season:+next,rank:rank+6,kind:'url'});if(/^(?:episode|episodes|ep|e|seriya|seria|серия)$/i.test(p)&&/^\d{1,4}$/.test(next))out.push({episode:+next,rank:rank+6,kind:'url'});const pair=p.match(/^s(\d{1,2})e(\d{1,4})$/i)||p.match(/^(\d{1,2})x(\d{1,3})$/i);if(pair)out.push({season:+pair[1],episode:+pair[2],rank:rank+6,kind:'url'});if(/^(?:anime|show|series|serial|title|movie)$/i.test(p)&&/\p{L}{3}/u.test(next)&&! /^(?:watch|online|season|episode|video|player)$/i.test(next))out.push({title:next.replace(/[-_]+/g,' '),role:'series',rank:rank+2,kind:'url'});}
 for(const [key,value] of u.searchParams){const k=key.toLowerCase().replace(/[-_]/g,''),v=decodeMediaText(value);if(/^(episode|episodenumber|episodenum|episodeno|ep|e|seriya|seria|serialepisode|epnum)$/.test(k)&&/^\d{1,4}$/.test(v))out.push({episode:+v,rank:rank+8,kind:'url'});else if(/^(season|seasonnumber|seasonnum|seasonno|s)$/.test(k)&&/^\d{1,2}$/.test(v))out.push({season:+v,rank:rank+8,kind:'url'});else if(/^(title|name|movie|series|showtitle|animetitle|seriestitle|videotitle|filename)$/.test(k)){if(/\.(mp4|m3u8|mpd|webm|mkv)$/i.test(v))out.push(...filenameEpisodeFacts(v,rank+1));else if(/\p{L}{3}/u.test(v))out.push({...facts(v,rank+3,'url'),role:/series|show|anime|movie/.test(k)?'series':'title'});}else if(/^(lang|language|audio|audiolang|translation|dub|voice|voiceover)$/.test(k)&&/^[\p{L}\d _.-]{2,40}$/u.test(v))out.push({language:v.toUpperCase(),rank:rank+5,kind:'url'});}
 }catch{}return out;}
function rememberFact(u,f){u=mediaKey(u);if(f.title&&f.kind!=='manual'){for(const e of episodeFacts(f.title,f.rank,f.kind))rememberFact(u,e);}if(!f.title&&f.season==null&&f.episode==null&&!f.language)return;let a=titleEvidence.get(u);if(!a)titleEvidence.set(u,a=[]);const key=JSON.stringify(f);if(!a.some(x=>JSON.stringify(x)===key)){a.push(f);if(a.length>160){a.sort((x,y)=>y.rank-x.rank);a.length=160;}}}
function pageName(){
 const header=document.querySelector?.('h1')?.textContent;
 const raw=header||document.title||'';
 return facts(raw,1,'page').title||cleanName(raw);
}
function setName(u,n,rank=1){const f=facts(n,rank+3,'player');rememberFact(u,f);if(f.title&&(!names.has(u)||names.get(u).rank<rank))names.set(u,{n:f.title,rank});}
// Evidence tied to a specific source must never inherit an unrelated episode.
function resolveNumber(all,k){const valid=all.filter(f=>Number.isInteger(f[k])&&f[k]>=0&&f[k]<=9999);if(!valid.length)return undefined;const best=Math.max(...valid.map(f=>f.rank||0));const nums=[...new Set(valid.filter(f=>(f.rank||0)>=best-1).map(f=>f[k]))];return nums.length===1?nums[0]:undefined;}
function chooseTitle(all,fallback,global=[]){const local=all.filter(Boolean).sort((a,b)=>b.rank-a.rank);const common=global.filter(Boolean).sort((a,b)=>b.rank-a.rank);const episode=resolveNumber(local,'episode');const compatible=local.filter(f=>f.episode==null||f.episode===episode);const season=resolveNumber(compatible,'season');const title=compatible.find(f=>f.title&&f.role==='series'&&f.rank>=8)?.title||(episode!=null?common.find(f=>f.title&&f.role==='series')?.title:undefined)||compatible.find(f=>f.title&&f.rank>=8&&f.kind!=='filename')?.title||common.find(f=>f.title&&f.role==='series')?.title||common.find(f=>f.title)?.title||compatible.find(f=>f.title&&f.kind==='filename')?.title||compatible.find(f=>f.title)?.title||fallback;const language=compatible.find(f=>f.language)?.language;return title+(season!=null?' — Сезон '+season:'')+(episode!=null?(season!=null?', серия ':' — Серия ')+episode:'')+(language?' ('+language+')':'');}
function videoName(u){const manual=titleEvidence.get(u)?.find(f=>f.kind==='manual');if(manual)return manual.title;const parent=meta.get(u)?.parent;const frame=meta.get(u)?.episodeFrame||meta.get(parent)?.episodeFrame;return chooseTitle([...(titleEvidence.get(u)||[]),...(titleEvidence.get(parent)||[]),...urlFacts(u,7),...(parent?urlFacts(parent,7):[]),...(frame?titleEvidence.get(frame)||[]:[]),...(frame?urlFacts(frame,9):[])], 'Видео '+([...found.keys()].indexOf(u)+1),
 pageFacts.length?pageFacts:[{title:pageName(),role:'series',kind:'page',rank:1}]);}
function structuredFacts(o,rank){const a=[];for(const k of ['title','name','label','episodeTitle','episodeName','episodeLabel'])if(typeof o[k]==='string')a.push(...episodeFacts(o[k],rank+2,'structured',/episode/i.test(k)));for(const k of ['seriesTitle','showTitle','animeTitle','movieTitle','videoTitle','originalTitle','title','name','headline'])if(typeof o[k]==='string'){const series=/^(series|show|anime|movie)/.test(k);a.push({...facts(o[k],rank+(series?2:0),'structured'),role:series?'series':'title'});}for(const [k,keys] of [['season',['seasonNumber','season_number','season','season_num','seasonNum','seasonNo','season_no']],['episode',['episodeNumber','episode_number','episode','seriesNumber','episode_num','episodeNum','episodeNo','episode_no','ep','ep_num','seriya','seria']]])for(const key of keys){const v=o[key],n=typeof v==='object'?v?.[k+'Number']:v;if((typeof n==='number'||typeof n==='string')&&/^\d{1,4}$/.test(String(n)))a.push({[k]:+n,rank:rank+3,kind:'structured'});}if(o.partOfSeries?.name)a.push({...facts(o.partOfSeries.name,rank+4,'structured'),role:'series'});if(o.partOfSeason?.seasonNumber!=null&&/^\d+$/.test(String(o.partOfSeason.seasonNumber)))a.push({season:Number(o.partOfSeason.seasonNumber),rank:rank+3,kind:'structured'});return a;}
function sourceFacts(u,arr){try{u=mediaKey(u);for(const f of arr)rememberFact(u,f);}catch{}}
function nodeFacts(n,rank=10){const out=[];for(const k of ['data-title','data-name','data-video-title','aria-label','title']){const v=n.getAttribute(k);if(v)out.push(facts(v,rank,'dom'),...episodeFacts(v,rank+1,'dom'));}for(const [key,attrs] of [['episode',['data-episode','data-episode-number','data-ep','data-episode-num','data-episode-id-number','data-seriya','data-seria']],['season',['data-season','data-season-number']]])for(const a of attrs){const v=n.getAttribute(a);if(v&&/^\d{1,4}$/.test(v))out.push({[key]:+v,rank:rank+2,kind:'dom'});}return out;}
function scanEpisodeControls(){
 const selector='[data-episode],[data-episode-number],[data-ep],[data-episode-num],.episode,.episode-item,.episodes a,.episodes button,.episode-list a,.episode-list button,[class*="episode"] a,[class*="episode"] button,[id*="episode"] a,[id*="episode"] button';
 for(const n of document.querySelectorAll(selector)){const f=nodeFacts(n,13);const text=(n.textContent||'').trim();if(text.length<=100)f.push(...episodeFacts(text,14,'episode-control',true));if(!f.some(x=>x.episode!=null))continue;
 const targets=[n,...n.querySelectorAll('a[href],iframe[src],video[src],source[src],[data-url],[data-file],[data-src],[data-video],[data-hls],[data-mp4],[data-embed]')];
 for(const target of targets){for(const a of ['href','src','data-url','data-file','data-src','data-video','data-hls','data-mp4','data-embed','data-player-url']){const raw=target.getAttribute(a);if(!raw||raw.startsWith('#')||/^javascript:/i.test(raw))continue;try{const u=new URL(raw,document.baseURI);if(/^https?:$/.test(u.protocol)&&u.href!==location.href){sourceFacts(u.href,f);if(classify(u.href)&&classify(u.href)!=='Фрагмент')add(u.href,'',false,'player');}}catch{}}}
 }
}
function scanNames(){const pf=[];for(const [q,r] of [['meta[property="og:title"]',7],['meta[name="twitter:title"]',6],['h1',8],['title',4]])for(const n of [...document.querySelectorAll(q)].slice(0,3)){const f=facts(n.content||n.textContent,r,'page');if(f.title)pf.push({title:f.title,rank:r,kind:'page',role:'series'});}for(const n of document.querySelectorAll('script[type="application/ld+json"]')){try{const walk=(o,d=0)=>{if(!o||typeof o!=='object'||d>12)return;if(Array.isArray(o)){o.forEach(x=>walk(x,d+1));return;}const types=[o['@type']].flat();if(types.some(x=>['VideoObject','Movie','TVEpisode','TVSeries'].includes(x))){const f=structuredFacts(o,11);for(const raw of [o.contentUrl,o.embedUrl,o.video?.contentUrl,o.video?.embedUrl])if(typeof raw==='string'){const u=new URL(raw,document.baseURI).href;sourceFacts(u,f);if(o.thumbnailUrl)posters.set(u,[o.thumbnailUrl].flat()[0]);}if(types.includes('TVSeries')||types.includes('Movie'))pf.push(...f.filter(x=>x.title).map(x=>({title:x.title,rank:x.rank,kind:'page',role:'series'})));}Object.values(o).forEach(x=>walk(x,d+1));};walk(JSON.parse(n.textContent));}catch{}}pageFacts=pf.sort((a,b)=>b.rank-a.rank);
 for(const v of document.querySelectorAll('video,iframe')){const f=nodeFacts(v,12);let box=v.parentElement;for(let i=0;box&&i<6;i++,box=box.parentElement){if(box===document.body||box.querySelectorAll('video,iframe').length>1)break;f.push(...nodeFacts(box,11-i));if(box.matches('figure,article,li,[data-episode],[data-player],.episode,.episode-item,.player')){const h=box.querySelector('h2,h3,h4,figcaption,.episode-title');if(h)f.push(facts(h.textContent,10-i,'dom'));}}for(const u of [v.currentSrc,v.getAttribute('src')?v.src:'',...Array.from(v.querySelectorAll('source'),x=>x.src)].filter(Boolean)){sourceFacts(u,f);if(v.poster)posters.set(mediaKey(u),v.poster);}}
 for(const n of document.querySelectorAll('[data-episode],[data-episode-number],[data-ep]')){const f=nodeFacts(n,12);for(const a of ['data-src','data-url','data-file','data-video','data-hls','data-mp4','href']){const raw=n.getAttribute(a);if(raw)try{const u=new URL(raw,document.baseURI).href;if(classify(u))sourceFacts(u,f);}catch{}}}}
// Keep the resolved title, episode and real container; never use a CDN basename as the title.
const VIDEO_EXTENSIONS=/^(?:mp4|webm|mov|m4v|ogv|mkv|ts)$/i;
function mediaExtension(u,forced){
 if(VIDEO_EXTENSIONS.test(forced||''))return forced.toLowerCase();
 try{const ext=new URL(u).pathname.match(/\.([a-z0-9]+)$/i)?.[1];if(VIDEO_EXTENSIONS.test(ext||''))return ext.toLowerCase();}catch{}
 const mime=(sourceMimes.get(u)||'').split(';')[0].trim().toLowerCase();
 return ({'video/webm':'webm','video/quicktime':'mov','video/x-m4v':'m4v','video/ogg':'ogv','video/x-matroska':'mkv','video/mp2t':'ts'})[mime]||'mp4';
}
function safeVideoStem(raw,maxBytes=210){
 let s=String(raw||'').normalize('NFC').replace(/[\\/:*?"<>|\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'_').replace(/\s+/g,' ').replace(/^[. ]+|[. ]+$/g,'');
 if(!s)s='Видео';if(/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(s))s='_'+s;
 const bytes=v=>new TextEncoder().encode(v).length;if(bytes(s)<=maxBytes)return s;
 // Preserve episode/season/translation suffix even with a very long series title.
 const suffix=s.match(/\s[—–-]\s*(?:сезон|серия|эпизод|season|episode)\b.*$/iu)?.[0]||s.match(/\s[—–-]\s*(?:сезон|серия|эпизод|season|episode)\s+.*$/iu)?.[0]||'';
 const tail=suffix&&bytes(suffix)<maxBytes-12?suffix:'';
 let out='';for(const c of (tail?s.slice(0,-tail.length):s)){if(bytes(out+c+tail)>maxBytes)break;out+=c;}return (out.trimEnd()+tail).replace(/[. ]+$/g,'')||'Видео';
}
function filename(u,forced){
 const ext=mediaExtension(u,forced),q=meta.get(u)?.savedHeight||quality(u);
 let title=videoName(u).replace(/\.(?:mp4|webm|mov|m4v|ogv|mkv|ts)$/i,'');
 const suffix=q&&!new RegExp('(?:^|[^0-9])'+q+'p(?:$|[^a-z0-9])','i').test(title)?' - '+q+'p':'';
 return safeVideoStem(title,210-suffix.length)+suffix+'.'+ext;
}
function add(u,t='',force=false,origin='general'){if(!ovdEnabled)return;if(typeof u!=='string'||! /^(https?:|blob:)/i.test(u))return;if(!u.startsWith('blob:')){try{const x=new URL(u);x.hash='';u=x.href;if(/doubleclick|googlesyndication|google-analytics|\.(?:jpg|jpeg|png|gif|webp|svg|css|js|woff2?)(?:$|\?)/i.test(x.hostname+x.pathname))return;}catch{return;}}if(typeof t==='string'&&/^video\//i.test(t)){if(sourceMimes.size>=10000&&!sourceMimes.has(u))sourceMimes.delete(sourceMimes.keys().next().value);sourceMimes.set(u,t);}const kind=classify(u,t)||(force&&origin==='player'&&!/\.(?:html?|json|php|js|css|jpg|png|m4s|ts|aac|m4a|vtt|srt)$/i.test(new URL(u).pathname)?'Видео (источник)':null);if(!kind||kind==='Фрагмент')return;const old=evidence.get(u);if(origin==='network'&&(ownMediaRequests.get(u)||0)>Date.now()&&!['player','network'].includes(old))origin='general';if(origin==='player'||origin==='network')registerPlayerFamily(u);if(origin==='player'||!old||(origin==='network'&&old==='general'))evidence.set(u,origin); if(found.has(u)){if(topFrame){scheduleRender();if(old!==evidence.get(u))scheduleAnalysis();}if(!topFrame&&origin==='player'&&old!=='player')relayFrame({ovd:1,url:u,type:t,force,origin,name:names.get(u)?.n||'',titleFacts:[...(titleEvidence.get(u)||[]),...pageFacts.map(f=>({...f,rank:Math.min(5,f.rank),kind:'frame-page'}))],details:meta.get(u),poster:posters.get(u)});if((found.get(u)==='Видео (источник)'&&kind!=='Видео (источник)')||kind==='DASH'||kind==='HLS')found.set(u,kind);if(!topFrame&&(meta.has(u)||titleEvidence.has(u)||posters.has(u)))relayFrame({ovd:1,url:u,type:t,force,origin:evidence.get(u),name:names.get(u)?.n||'',titleFacts:[...(titleEvidence.get(u)||[]),...pageFacts.map(f=>({...f,rank:Math.min(5,f.rank),kind:'frame-page'}))],details:meta.get(u),poster:posters.get(u)});return;}if(origin==='general'&&found.size>=10000&&!isPlayer(u))return;found.set(u,kind);if(!fastStats.first)fastStats.first=Date.now()-startedAt;if(!topFrame)relayFrame({ovd:1,url:u,type:t,force,origin:evidence.get(u),name:names.get(u)?.n||'',titleFacts:[...(titleEvidence.get(u)||[]),...pageFacts.map(f=>({...f,rank:Math.min(5,f.rank),kind:'frame-page'}))],details:meta.get(u),poster:posters.get(u)});else {scheduleRender();scheduleAnalysis();}}
window.addEventListener('ovd-media',e=>{if(!ovdEnabled)return;try{const d=JSON.parse(e.detail);if(d.manifest){captureManifest(d.url,d.manifest);add(d.url,d.type,false,d.origin||'general');}else if(d.config)parseConfig(d.config,!!d.player);else add(d.url,d.type,!!d.force,d.origin||(d.force?'player':'general'));}catch{}});window.addEventListener('ovd-ready',()=>{ready=true;render();});
function inject(){if(passivePlayer){ready=true;return;}if(!document.documentElement)return setTimeout(inject,30);try{const s=document.createElement('script');s.src=api.runtime.getURL('probe.js');s.onload=()=>s.remove();s.onerror=()=>{s.remove();render();};document.documentElement.append(s);}catch{}}inject();
const previews=new Set();let signature='',lastDeep=0;
function discover(raw,origin='general'){if(!raw||typeof raw!=='string')return;raw=raw.slice(0,2000000).replace(/\\u002[fF]/g,'/').replace(/\\u003[dD]/g,'=').replace(/\\u0026/g,'&').replace(/\\\//g,'/').replace(/&amp;/g,'&');const re=/(?:https?:\/\/|\/\/|\/|\.\.?\/)?[\w%~.@+/-]+\.(?:m3u8|mpd|mp4|webm|mov|m4v|ogv)(?:\?[^\s"'<>`\\]*)?/gi;for(const m of raw.matchAll(re)){try{add(new URL(m[0],document.baseURI).href,'',false,origin);}catch{}}}
const configCache=new Map();
// CDNVideoHub sends the selected episode as a JSON string inside the player frame.
const cvhHeights={mpegTinyUrl:144,mpegLowestUrl:240,mpegLowUrl:360,mpegMediumUrl:480,
 mpegHighUrl:720,mpegFullHdUrl:1080,mpegQhdUrl:1440,mpeg4kUrl:2160,mpeg2kUrl:4320};
function cvhSources(o){
 if(!ovdEnabled||!o?.sources||typeof o.sources!=='object')return;
 const facts=structuredFacts(o,14);
 for(const [key,value] of Object.entries(o.sources)){
  const height=Object.hasOwn(cvhHeights,key)?cvhHeights[key]:0;
  const mime=height?'video/mp4':key==='hlsUrl'?'application/vnd.apple.mpegurl':key==='dashUrl'?'application/dash+xml':'';
  if(!mime||typeof value!=='string'||!/^https?:\/\//i.test(value))continue;
  try{
   const url=OVDCore.http(value,document.baseURI);
   if(height)meta.set(url,{...meta.get(url),height});
   for(const f of facts)rememberFact(url,f);
   if(typeof o.thumbUrl==='string'&&/^https:\/\//.test(o.thumbUrl))posters.set(url,o.thumbUrl);
   add(url,mime,true,'player');
  }catch{}
 }
}
if(!topFrame&&location.hostname==='player.cdnvideohub.com'){
 window.addEventListener('message',e=>{
  if(!ovdEnabled||e.source!==parent||!/^https?:\/\//.test(e.origin)||
     !['videoData','videoDataUpdate'].includes(e.data?.type))return;
  const body=e.data.payload;
  if(typeof body==='string'&&body.length>1000000)return;
  try{cvhSources(typeof body==='string'?JSON.parse(body):body)}catch{}
 });
}
function vkSources(o){
 if(!/(^|\.)(vkvideo\.ru|vk\.com|vk\.ru)$/i.test(location.hostname))return;
 const current=location.pathname.match(/video(-?\d+)_(\d+)/);
 const owner=o.oid??o.owner_id,vid=o.vid??o.video_id??(owner!=null?o.id:null);
 if(current&&((owner!=null&&String(owner)!==current[1])||(vid!=null&&String(vid)!==current[2])))return false;
 for(const [key,value] of Object.entries(o)){
   const h=/^(?:url|mp4)_?(144|240|360|480|720|1080|1440|2160)p?$/i.exec(key);
   const stream=/^(hls|dash)(?:_ondemand|_manifest|_url)?$/i.exec(key);
   if(!(h||stream)||typeof value!=='string'||! /^(https?:)?\/\//i.test(value))continue;
   try{
     const url=OVDCore.http(value,document.baseURI);
     if(!/(^|\.)(okcdn\.ru|vkuser(video|live)\.net|vkuser(video|live)\.ru|vk\.com|vkvideo\.ru|vk-cdn\.net|vkusercdn\.ru|userapi\.com|vk\.ru)$/i.test(new URL(url).hostname))continue;
     if(h)meta.set(url,{...meta.get(url),height:+h[1]});
     setName(url,o.md_title||o.title||o.name,7);
     add(url,h?'video/mp4':stream[1].toLowerCase()==='dash'?'application/dash+xml':'application/vnd.apple.mpegurl',true,'player');
   }catch{}
 }
}
function parseConfig(raw,explicit=false){try{if(typeof raw==='string'){const key=(explicit?'p:':'g:')+raw;if(Date.now()-(configCache.get(key)||0)<3000)return;if(configCache.size>=24)configCache.delete(configCache.keys().next().value);if(raw.length<=1000000)configCache.set(key,Date.now());}const root=typeof raw==='string'?JSON.parse(raw):raw;let budget=9000;function walk(o,ctx={},depth=0){if(!o||typeof o!=='object'||depth>16||--budget<0)return;if(Array.isArray(o)){for(const x of o){const child={...ctx,facts:(ctx.facts||[]).filter(f=>f.role==='series'||(f.season!=null&&f.episode==null))};if(typeof x==='string'&&(ctx.player||ctx.episodeList)){try{const u=OVDCore.http(x,document.baseURI);if(classify(u)&&classify(u)!=='Фрагмент'){for(const f of child.facts)rememberFact(u,f);add(u,'',false,'player');}}catch{}}else walk(x,child,depth+1);}return;}if(vkSources(o)===false)return;if(o.sources&&(explicit||location.hostname==='player.cdnvideohub.com'||location.hostname==='shikimori.io'||document.querySelector('video-player[data-publisher-id]')))cvhSources(o);const t=String(o.mimeType||o.type||o.format||'');const mediaType=/^(video\/|application\/(?:vnd\.apple\.mpegurl|x-mpegurl|dash\+xml)|mp4$|hls$|dash$)/i.test(t);const videoObject=[o['@type']].flat().includes('VideoObject');const ownPlayer=ctx.player||explicit||videoObject||mediaType||Object.keys(o).some(k=>/^(video[_-]?url|playback[_-]?url|stream[_-]?url|hls|mp4|manifest[_-]?url|sources|videoSources|fileSources|episodeList|playlist)$/i.test(k));const h=OVDCore.height(o.height||o.resolution||o.quality||o.label)||ctx.height||0;const c={player:ownPlayer,height:h,name:cleanName(o.videoTitle||o.name||o.title)||ctx.name,poster:o.poster||o.thumbnailUrl||ctx.poster,facts:[...(ctx.facts||[]).map(f=>({...f,rank:Math.max(1,f.rank-2)})),...structuredFacts(o,ownPlayer?11:7),...(ctx.episodeList?episodeFacts(o.episodeLabel??o.title??o.name??o.label,14,'playlist',true):[])]};for(const [k,v] of Object.entries(o)){if(typeof v==='string'&&(/^(file|src|url|content[_-]?url|video[_-]?url|playback[_-]?url|hls|mp4|manifest|manifest[_-]?url|stream[_-]?url|videoFile|videoSrc|downloadUrl)$/i.test(k)||/^\d{3,4}p?$/i.test(k))){try{if(!/^(https?:\/\/|\/\/|\/|\.\.?\/)/i.test(v)&&!/[.](mp4|m3u8|mpd|webm)(?:[?#]|$)/i.test(v))continue;const u=OVDCore.http(v,document.baseURI);const typed=classify(u,t);const specific=/^(video[_-]?url|playback[_-]?url|stream[_-]?url|hls|mp4|manifest[_-]?url|videoFile|videoSrc)$/i.test(k)||(videoObject&&k==='contentUrl');if(!typed&&!mediaType&&!specific)continue;if(!typed&&/\.(?:html?|json|php|js|css|jpg|png)$/i.test(new URL(u).pathname))continue;const player=ownPlayer&&(typed||mediaType||specific);meta.set(u,{...meta.get(u),height:meta.get(u)?.width?meta.get(u).height:(OVDCore.height(k)||h||meta.get(u)?.height||0),bitrate:Number(o.bitrate||o.bandwidth||0)||meta.get(u)?.bitrate||0,duration:Number(o.duration||0)||meta.get(u)?.duration||0});if(player){setName(u,c.name,4);c.facts.forEach(f=>rememberFact(u,f));if(typeof c.poster==='string')posters.set(u,c.poster);}add(u,t,!!player,player?'player':'general');}catch{}}else if(v&&typeof v==='object')walk(v,{...c,episodeList:/^(episodes|episodeList|episode_list|playlist)$/i.test(k),player:ownPlayer||/^(playerConfig|sources|videoSources|playback|streams|renditions|qualities|episodes|episodeList|episode_list|playlist)$/i.test(k)},depth+1);}}walk(root);}catch{}}
const playlistRelated=new Set();
function isPlayer(u){if(['player','network'].includes(evidence.get(u))||playlistRelated.has(u))return true;const k=sourceFamily(u);return !!k&&playerFamilies.has(k);}
function recoverPlaylistGroups(){
 const groupSelector='[data-playlist],[data-player],.playlist,.episode-list,.episodes,[class*="episode-list"],[class*="playlist"],[id*="playlist"],select';
 for(const group of document.querySelectorAll(groupSelector)){
  const urls=new Set();for(const n of [group,...group.querySelectorAll('a,button,option,video,source,[data-src],[data-file],[data-url],[data-video],[data-stream],[data-video-url]')]){
   for(const a of n.attributes){if(!/^(?:href|src|value|data-.*)$/i.test(a.name))continue;const raw=a.value;try{const u=mediaKey(new URL(raw,document.baseURI).href);if(found.has(u)&&classify(u)!=='Фрагмент')urls.add(u);}catch{}}
  }
  if(urls.size>1&&urls.size<=500&&[...urls].some(u=>['player','network'].includes(evidence.get(u))))for(const u of urls)playlistRelated.add(u);
 }
}

let fullRecoveryPass=false;
const legacyMediaSelector='script:not([src]),a[href],video,source,iframe,meta,object,embed,[data-src],[data-url],[data-video],[data-file],[data-config],[data-hls],[data-mp4]';
function legacyRecovery(){
 for(const n of document.querySelectorAll(legacyMediaSelector)){
  if(n.tagName==='SCRIPT'){const text=n.textContent;if(!text)continue;if(legacyScripts.get(n)!==text){legacyScripts.set(n,text);discover(text);parseConfig(text);}}
  for(const a of n.attributes){if(!/^(src|href|content|value|data|data-.*)$/i.test(a.name))continue;discover(a.value);if(a.name.startsWith('data-'))parseConfig(a.value);try{add(new URL(a.value,document.baseURI).href);}catch{}}
 }
}
const legacyScripts=new WeakMap(), extraAttrCache=new WeakMap();
function recoverExtraAttributes(nodes=document.querySelectorAll('*')){for(const n of nodes){if(!n.attributes?.length||n.matches(mediaSelector))continue;for(const a of n.attributes){if(!/^data-/i.test(a.name)||!/(?:\.(?:mp4|m3u8|mpd|webm|mov|m4v)|%2e(?:mp4|m3u8|mpd|webm))/i.test(a.value))continue;let prev=extraAttrCache.get(n);if(!prev)extraAttrCache.set(n,prev=new Map());if(prev.get(a.name)===a.value)continue;prev.set(a.name,a.value);let raw=a.value;try{if(/%2e(?:mp4|m3u8|mpd|webm)/i.test(raw))raw=decodeURIComponent(raw);}catch{}discover(raw);parseConfig(raw);}}}const scannedScripts=new WeakMap(),scannedAttributes=new WeakMap();const mediaSelector='script:not([src]),a[href],video,source,iframe,meta,object,embed,[data-src],[data-url],[data-video],[data-file],[data-config],[data-hls],[data-mp4],[data-playlist],[data-sources],[data-stream],[data-video-url],[data-player-url],[data-embed],[data-episode],[data-ep],[data-episode-number],[data-player],[data-options],[data-videos],[data-files],[data-quality],[data-qualities],button,option[value],input[value],textarea,[onclick],[data-episode-url],[data-playback-url],[data-video-src],[data-link]';
function discoverNamedConfig(text){
 if(/(^|\.)(vkvideo\.ru|vk\.com|vk\.ru)$/i.test(location.hostname)&&!/^\s*[\[{]/.test(text)&&!/"(?:oid|owner_id|vid|video_id)"\s*:/.test(text)){
   const fields=/"(url_?\d{3,4}|dash(?:_ondemand)?|hls(?:_ondemand)?)"\s*:\s*("(?:[^"\\]|\\.){1,8192}")/ig;
   for(const hit of text.slice(0,2000000).matchAll(fields)){
     try{vkSources({[hit[1]]:JSON.parse(hit[2])});}catch{}
   }
 }
 // Only inspect a bounded, balanced literal immediately after a named media configuration.
 const re=/(?:\b(?:playerConfig|videoConfig|playlist|videoSources|fileSources|sources|episodes|renditions|episodeList|videoList|videos|files|qualities)\b|["'](?:playlist|sources|episodes|videoSources|fileSources|episodeList|videoList|videos|files|qualities)["'])\s*[:=]\s*([\[{])/gi;
 for(const m of text.matchAll(re)){let at=m.index+m[0].length-1,depth=0,quote='',escape=false;const stack=[];for(let i=at;i<Math.min(text.length,at+500000);i++){const c=text[i];if(quote){if(escape)escape=false;else if(c==='\\')escape=true;else if(c===quote)quote='';continue;}if(c==='"'||c==="'"||c==='`'){quote=c;continue;}if(c==='['||c==='{')stack.push(c);else if(c===']'||c==='}'){if(stack.pop()!==(c===']'?'[':'{'))break;if(!stack.length){const literal=text.slice(at,i+1);const trusted=/player|playlist|sources|episodes|episodeList|renditions|qualities|videoList|videos/i.test(m[0]);parseConfig(literal,trusted);discover(literal,trusted?'player':'general');break;}}}}
}
function deepScan(nodes=document.querySelectorAll(mediaSelector)){for(const n of nodes){if(!n?.attributes)continue;if(n.tagName==='SCRIPT'){const text=n.textContent;if(scannedScripts.get(n)===text)continue;scannedScripts.set(n,text);discover(text);parseConfig(n.textContent);discoverNamedConfig(text);const match=n.textContent.match(/(?:__INITIAL_STATE__|__NEXT_DATA__|__PLAYER_CONFIG__|playerConfig)\s*=\s*([\s\S]+?)\s*;?\s*$/);if(match)parseConfig(match[1].replace(/;\s*$/,''));}const fingerprint=JSON.stringify(Array.from(n.attributes,a=>[a.name,a.value]));if(scannedAttributes.get(n)===fingerprint&&!fullRecoveryPass)continue;scannedAttributes.set(n,fingerprint);for(const a of n.attributes){if(/^(src|href|content|value|data|data-.*|onclick)$/i.test(a.name)){const player=n.matches('video,video source,[data-player],[data-episode],[data-episode-number],[data-ep]')||!!n.closest('video,video-js,.jwplayer,.plyr,[data-player],.episode,.episode-item,.episode-list');const explicitMedia=/^data-(?:playlist|sources|video-sources|video-url|video|file|stream|hls|mp4|videos|qualities|files)$/.test(a.name);const origin=player||explicitMedia?'player':'general';discover(a.value,origin);if(a.name.startsWith('data-'))parseConfig(a.value,player||explicitMedia);try{const u=new URL(a.value,document.baseURI);add(u.href,'',false,origin);}catch{}}}}}
// Actual frame thumbnails: at most two media loads at once, only near viewport.
const thumbs=new Map(), thumbFrames=new Map(), thumbFailures=new Map();let thumbObserver,thumbActive=0;
const THUMB_CACHE_LIMIT=120;
function rememberThumb(u,canvas){if(!canvas)return;thumbFrames.delete(u);thumbFrames.set(u,canvas);while(thumbFrames.size>THUMB_CACHE_LIMIT)thumbFrames.delete(thumbFrames.keys().next().value);}
function cachedThumb(u){const c=thumbFrames.get(u);if(c){thumbFrames.delete(u);thumbFrames.set(u,c);}return c;}
function thumbTime(d){return Number.isFinite(d)&&d>1?Math.max(.25,Math.min(d-.2,d*.4)):null;}
function validThumbTime(v,target){return target!=null&&v.readyState>=2&&v.videoWidth>0&&!v.seeking&&Math.abs(v.currentTime-target)<Math.max(.5,target*.005);}

function releaseVideo(v){if(!v)return;v.ovdStop?.();try{v.pause();v.removeAttribute('src');v.load();}catch{}v.remove();}
function mediaKey(u){try{const p=new URL(u,document.baseURI);p.hash='';return p.href;}catch{return u;}}
function matchingPlayer(u){return [...document.querySelectorAll('video')].find(v=>[v.currentSrc,v.getAttribute('src')?v.src:''].some(x=>x&&mediaKey(x)===u));}
// Independent, bounded resolution detection. Never start playback or seek.
const metadataChecks=new Map(), metadataActive=new Map();
function rememberMedia(u,v){
 const h=Number(v.videoHeight),w=Number(v.videoWidth),d=Number(v.duration);
 if(!Number.isFinite(h)||h<=0||!Number.isFinite(w)||w<=0)return false;
 const old=meta.get(u)||{}, next={...old,height:h,width:w,duration:Number.isFinite(d)&&d>0?d:old.duration||0};
 if(old.height!==next.height||old.width!==next.width||old.duration!==next.duration){meta.set(u,next);if(topFrame)scheduleRender();else relayFrame({ovd:1,url:u,type:'',force:true,origin:evidence.get(u)||'player',details:next});}
 return true;
}
function metadataEligible(u,k){
 if(!found.has(u)||meta.get(u)?.height||metadataActive.has(u)||(!onlyPlayer&&!topFrame))return false;
 if(onlyPlayer&&!isPlayer(u))return false;
 if(k==='DASH'||(k==='HLS'&&(!inspected.has(u)||[...meta.values()].some(m=>m.parent===u))))return false;
 if(!['Видео','Видео (источник)','HLS','Blob'].includes(k))return false;
 const c=metadataChecks.get(u);return !c||(c.tries<2&&c.next<=Date.now());
}
function qualityLabel(u){const h=quality(u),hs=meta.get(u)?.qualities;if(h)return h+'p';if(hs?.length)return hs.map(x=>x+'p').join(' / ');return metadataActive.has(u)?'Определяю качество…':'Качество неизвестно';}
// Prefer promising sources, but still process unknowns. Metadata with an explicit URL quality is already usable.
function analysisPriority(u,k){const m=meta.get(u)||{},h=quality(u)||0;const master=(k==='HLS'||k==='DASH')&&!m.parent;return (master?100000:0)+(h?h*10:5000)+(evidence.get(u)==='player'?500:evidence.get(u)==='network'?250:0)+(m.bitrate?Math.min(200,m.bitrate/100000):0)-(k==='Blob'?6000:0);}
let analysisTimer=null,renderTimer=null;const startedAt=Date.now();const fastStats={binary:0, fallback:0, manifests:0, reused:0, first:0};const manifestCache=new Map();
function captureManifest(u,text){if(!ovdEnabled)return;if(typeof u!=="string"||typeof text!=="string"||text.length>2*1024*1024||!/^https?:/i.test(u)||!(/^\s*#EXTM3U/.test(text)||/<MPD[\s>]/i.test(text)))return;u=mediaKey(u);if(manifestCache.size>=48)manifestCache.delete(manifestCache.keys().next().value);manifestCache.set(u,{text,url:u,time:Date.now()});
if(text.includes('#EXT-X-STREAM-INF:'))try{registerTracks(OVDCore.parse(text,u),u);}catch{}
if(inspected.has(u)&&!meta.get(u)?.height&&!meta.get(u)?.qualities?.length){/* already inspected or in flight */}scheduleAnalysis();}
function scheduleRender(){if(renderTimer!==null)return;renderTimer=setTimeout(()=>{renderTimer=null;render();},80);}
function scheduleAnalysis(){if(analysisTimer!==null)return;analysisTimer=setTimeout(()=>{analysisTimer=null;pumpInspections();pumpThumbs();},40);}
function analysisScope(){
 const parents=new Set([...meta.values()].map(m=>m.parent).filter(Boolean));
 const entries=[...found].filter(([u,k])=>(!onlyPlayer||isPlayer(u))&&k!=='Фрагмент'&&!parents.has(u)&&!meta.get(u)?.audioOnly);
 const plan=qualityPlan(entries,filter,true);return {entries,plan,selected:new Set(plan.visible.map(([u])=>u)),parents};
}
function analysisAllowed(u,k,scope){
 if(meta.get(u)?.audioOnly)return false;
 if(onlyPlayer&&!isPlayer(u))return false;
 const h=sourceHeights(u)[0]||0;
 // A missing resolution must still be resolved: it may be the best version of a series.
 // Master playlists without a known quality are discovery, not a lower-quality preview.
 if(!h)return true;
 if(scope.parents.has(u))return false;
 return scope.selected.has(u);
}
function pumpInspections(){if(!open||!topFrame||!shadow||jobs.size)return;const candidates=[],scope=analysisScope();for(const [u,k] of found){if(!analysisAllowed(u,k,scope))continue;if((k==='HLS'||k==='DASH')&&!inspected.has(u)&&(attempts.get(u)||0)<=Date.now())candidates.push({u,k,kind:'manifest',priority:analysisPriority(u,k)-(meta.get(u)?.parent?30000:0)});else if(!document.hidden&&metadataEligible(u,k))candidates.push({u,k,kind:'metadata',priority:analysisPriority(u,k)});}candidates.sort((a,b)=>b.priority-a.priority);for(const x of candidates){if(activeInspections+metadataActive.size>=parallel())break;if(x.kind==='manifest')inspect(x.u);else {const player=matchingPlayer(x.u);if(player&&rememberMedia(x.u,player))continue;startMetadata(x.u);}}scheduleRender();}
function pumpMetadata(){pumpInspections();}
function startMetadata(u){
 markOwnRequest(u);
 const k=found.get(u);if(k==='Видео'||k==='Видео (источник)'){
  const begin=Date.now(),ac=new AbortController();let cancelled=false;metadataActive.set(u,()=>{cancelled=true;ac.abort();metadataActive.delete(u);});
  const deadline=setTimeout(()=>ac.abort(),4500);
  fastMetadata(u,ac.signal).then(result=>{if(cancelled)return;clearTimeout(deadline);metadataActive.delete(u);if(result){feedback(Date.now()-begin,true);fastStats.binary++;const old=meta.get(u)||{};meta.set(u,{...old,...result,duration:result.duration||old.duration||0});metadataChecks.set(u,{tries:2,next:Infinity});scheduleRender();scheduleAnalysis();}else{feedback(Date.now()-begin,false);if(analysisAllowed(u,k,analysisScope())){fastStats.fallback++;startVideoMetadata(u);}else scheduleAnalysis();}}).catch(()=>{if(cancelled)return;clearTimeout(deadline);metadataActive.delete(u);if(analysisAllowed(u,k,analysisScope())){fastStats.fallback++;startVideoMetadata(u);}else scheduleAnalysis();});return;
 }startVideoMetadata(u);
}
function mediaRangeReader(u,signal){
 let useBackground=false,knownTotal=0;const checked=x=>{if(knownTotal&&x.total!==knownTotal)throw Error('Размер файла изменился');knownTotal=x.total;return x;};
 const read=async(start,end)=>{if(signal.aborted)throw Error('Таймаут метаданных');
  if(!useBackground){try{const r=await fetch(u,{credentials:'include',headers:{Range:`bytes=${start}-${end}`},signal});const m=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(r.headers.get('content-range')||'');if(r.status!==206||!m||+m[1]!==start||+m[2]!==Math.min(end,+m[3]-1)){r.body?.cancel().catch(()=>{});throw Error('Нет Range');}const b=new Uint8Array(await (await bounded(r,end-start+1,signal)).arrayBuffer());if(b.length!==+m[2]-start+1)throw Error('Неполный диапазон');return checked({start,total:+m[3],bytes:b});}catch(e){if(signal.aborted)throw e;useBackground=true;}}
  const r=await new Promise((ok,no)=>{const stop=()=>no(Error('Таймаут метаданных'));if(signal.aborted)return stop();signal.addEventListener('abort',stop,{once:true});send({kind:'metadataRange',url:u,range:{start,end}}).then(ok,no).finally(()=>signal.removeEventListener('abort',stop));});if(signal.aborted||!r?.base64)throw Error(r?.error||'Нет диапазона');const bytes=Uint8Array.from(atob(r.base64),c=>c.charCodeAt(0));if(!Number.isSafeInteger(r.total)||bytes.length!==Math.min(end,r.total-1)-start+1)throw Error('Неполный диапазон');return checked({start,total:r.total,bytes});};
 return read;
}
async function fastMetadata(u,signal){
 if(!/^https?:/i.test(u)||/\.(?:webm|ogv)(?:$|\?)/i.test(u))return null;
 return OVD_FAST.probe(mediaRangeReader(u,signal));
}
function startVideoMetadata(u){
 if(!shadow||!found.has(u)){scheduleAnalysis();return;}
 const v=el('video');v.muted=true;v.defaultMuted=true;v.playsInline=true;v.preload='metadata';v.setAttribute('playsinline','');v.setAttribute('aria-hidden','true');v.style.cssText='position:fixed;left:-10000px;top:0;width:1px;height:1px;opacity:0;pointer-events:none';
 const tries=(metadataChecks.get(u)?.tries||0)+1;let ended=false,timer;
 function finish(ok){if(ended)return;ended=true;clearTimeout(timer);v.removeEventListener('loadedmetadata',loaded);v.removeEventListener('loadeddata',loaded);v.removeEventListener('resize',loaded);v.removeEventListener('error',failed);metadataActive.delete(u);metadataChecks.set(u,{tries:ok?2:tries,next:Date.now()+30000});releaseVideo(v);scheduleRender();scheduleAnalysis();}
 function loaded(){if(rememberMedia(u,v))finish(true);}
 function failed(){finish(false);}
 metadataActive.set(u,failed);v.addEventListener('loadedmetadata',loaded);v.addEventListener('loadeddata',loaded);v.addEventListener('resize',loaded);v.addEventListener('error',failed);timer=setTimeout(failed,12000);
 try{shadow.append(v);v.src=u;v.load();}catch{failed();}
}
window.addEventListener('pagehide',event=>{if(event.persisted||[...prepared.values()].some(p=>p.sharing))return;for(const job of jobs.values())job.abort();for(const u of [...prepared.keys()])removePrepared(u);for(const stop of [...metadataActive.values()])stop();});
function frameImage(v){if(v.readyState<2||!v.videoWidth||!v.videoHeight)return null;try{const c=el('canvas');c.width=Math.min(480,v.videoWidth);c.height=Math.max(1,Math.round(c.width*v.videoHeight/v.videoWidth));const ctx=c.getContext('2d');if(!ctx)return null;ctx.drawImage(v,0,0,c.width,c.height);c.className='ovd-frame';c.setAttribute('role','img');c.setAttribute('aria-label','Кадр видео');return c;}catch{return null;}}
function posterFor(u){const p=posters.get(u)||posters.get(meta.get(u)?.parent)||matchingPlayer(u)?.poster;try{const url=new URL(p||'',document.baseURI);return p&&/^https?:$/.test(url.protocol)?url.href:'';}catch{return '';}}
function setThumbState(t,state){t.box.dataset.state=state;t.box.title=state==='failed'?'Кадр недоступен · нажмите для просмотра':state==='loading'?'Получение кадра':'Воспроизвести предпросмотр';t.box.classList.toggle('has-frame',!!t.visual);t.caption.textContent=state==='failed'?'Открыть видео':state==='loading'?'Загрузка кадра…':state==='ready'?'':'Предпросмотр';}
function fallbackThumb(t){if(t.visual)return;const p=posterFor(t.u);if(p&&t.poster!==p){t.poster=p;const img=el('img');img.className='ovd-frame';img.alt='Обложка видео';img.onload=()=>{if(thumbs.get(t.u)===t&&!t.visual){t.visual=img;t.box.prepend(img);setThumbState(t,t.loading?'loading':'ready');}};img.onerror=()=>{};img.src=p;}}
function frameIcon(){const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('width','30');s.setAttribute('height','30');s.setAttribute('aria-hidden','true');const p=document.createElementNS(s.namespaceURI,'path');p.setAttribute('d','M9 5l11 7-11 7z');p.setAttribute('fill','currentColor');s.append(p);return s;}
function getThumb(u,k){let t=thumbs.get(u);if(t){fallbackThumb(t);return t.box;}const box=btn('',()=>{previews.clear();previews.add(u);render();});box.className='ovd-thumb';box.setAttribute('aria-label','Воспроизвести предпросмотр');box.title='Воспроизвести предпросмотр';const icon=el('span');icon.className='ovd-play';icon.append(frameIcon());const caption=el('span');caption.className='ovd-thumb-caption';box.append(icon,caption);const cached=cachedThumb(u);const exhausted=(thumbFailures.get(u)?.tries||0)>=3;t={u,k,box,caption,visible:false,done:!!cached||exhausted,loading:false,visual:cached||null,poster:'',cancel:null};thumbs.set(u,t);if(cached)box.prepend(cached);else fallbackThumb(t);setThumbState(t,cached?'ready':exhausted?'failed':'idle');return box;}
function dropThumb(t){thumbObserver?.unobserve(t.box);t.visible=false;t.cancel?.();if(t.visual?.tagName==='VIDEO')releaseVideo(t.visual);thumbs.delete(t.u);}
function clearThumbs(){for(const t of [...thumbs.values()])dropThumb(t);thumbObserver?.disconnect();thumbObserver=null;signature='';if(list)for(const a of list.querySelectorAll('article'))delete a.dataset.key;}
function observeThumbs(visible){const keep=new Set(visible.filter(([u])=>!previews.has(u)).map(([u])=>u));for(const t of [...thumbs.values()])if(!keep.has(t.u))dropThumb(t);if(!thumbObserver&&typeof IntersectionObserver==='function'){thumbObserver=new IntersectionObserver(es=>{for(const e of es){const t=[...thumbs.values()].find(x=>x.box===e.target);if(t)t.visible=e.isIntersecting;}pumpThumbs();},{root:panel,rootMargin:'100px 0px',threshold:0});}let i=0;for(const t of thumbs.values()){if(thumbObserver)thumbObserver.observe(t.box);else t.visible=i++<4;}pumpThumbs();}
function pumpThumbs(){if(!open||document.hidden||jobs.size)return;const limit=Math.min(parallel(),power==='eco'?2:power==='normal'?4:power==='high'?6:12);const tasks=[...thumbs.values()].filter(t=>!t.done&&!t.loading&&t.box.isConnected&&!metadataActive.has(t.u)&&((thumbFailures.get(t.u)?.next||0)<=Date.now())&&((thumbFailures.get(t.u)?.tries||0)<3));tasks.sort((a,b)=>Number(b.visible)-Number(a.visible)|| (sourceHeights(b.u)[0]||0)-(sourceHeights(a.u)[0]||0));for(const t of tasks){if(thumbActive>=limit)break;loadThumb(t);}}
function loadThumb(t){
 markOwnRequest(t.u);const player=matchingPlayer(t.u);if(player)rememberMedia(t.u,player);
 const target=player?thumbTime(player.duration):null;
 const actual=player&&target!=null&&player.readyState>=2&&!player.seeking&&player.currentTime>=Math.min(30,player.duration*.20)&&frameImage(player);
 if(actual&&frameLooksUseful(actual)){t.visual?.remove();t.visual=actual;rememberThumb(t.u,actual);thumbFailures.delete(t.u);t.box.prepend(actual);t.done=true;setThumbState(t,'ready');return;}
 
 const previous=thumbFailures.get(t.u)?.tries||0;
 let v=el('video');v.className='ovd-frame ovd-loading';v.muted=true;v.defaultMuted=true;v.playsInline=true;v.preload='auto';v.setAttribute('playsinline','');v.setAttribute('webkit-playsinline','');v.setAttribute('muted','');v.setAttribute('aria-hidden','true');if(previous===1&&/^https?:/.test(t.u))v.crossOrigin='anonymous';t.box.prepend(v);t.loading=true;setThumbState(t,'loading');t.box.classList.add('is-loading');thumbActive++;scheduleRender();
 let finished=false,wanted=null,timer,pulse,frameRequest=null,tries=0,clipURL='',usingClip=false,clipStarted=false,clipPending=false;const clipAbort=new AbortController();
 const events=[['loadedmetadata',metadata],['durationchange',metadata],['loadeddata',capture],['seeked',capture],['canplay',capture],['timeupdate',capture],['error',failed]];
 function finish(image,cancelled=false){if(finished)return;finished=true;clipAbort.abort();clearTimeout(timer);clearInterval(pulse);if(frameRequest!=null&&v.cancelVideoFrameCallback)try{v.cancelVideoFrameCallback(frameRequest);}catch{}t.cancel=null;t.loading=false;t.box.classList.remove('is-loading');thumbActive--;for(const [e,f] of events)v.removeEventListener(e,f);if(!usingClip)rememberMedia(t.u,v);releaseVideo(v);if(clipURL)URL.revokeObjectURL(clipURL);if(image&&thumbs.get(t.u)===t){t.visual?.remove();t.visual=image;rememberThumb(t.u,image);thumbFailures.delete(t.u);t.box.prepend(image);t.done=true;setThumbState(t,'ready');}else if(!cancelled){const n=previous+1;const delay=n*2000;thumbFailures.set(t.u,{tries:n,next:Date.now()+delay});t.done=n>=3;fallbackThumb(t);setThumbState(t,t.visual?'ready':t.done?'failed':'idle');if(!t.done)setTimeout(pumpThumbs,delay+50);}else setThumbState(t,t.visual?'ready':'idle');scheduleRender();setTimeout(pumpThumbs,0);}
 function seek(fraction){const d=v.duration;if(!Number.isFinite(d)||d<=.3)return false;wanted=Math.max(.1,Math.min(d-.1,d*fraction));try{v.currentTime=wanted;return true;}catch{return false;}}
 function metadata(){if(clipPending)return;if(!usingClip)rememberMedia(t.u,v);if(wanted===null&&v.readyState>=1){if(usingClip&&['Видео','Видео (источник)'].includes(t.k))wanted=0;else seek(.4);}}
 function capture(){if(finished||clipPending)return;const single=usingClip&&['Видео','Видео (источник)'].includes(t.k);if(single?!(v.readyState>=2&&v.videoWidth>0&&!v.seeking):!validThumbTime(v,wanted))return;const image=frameImage(v);if(!image)return;if(!frameLooksUseful(image)){if(single)return;if(tries<3){tries++;if(seek([.58,.76,.25][tries-1]))return;}return;}finish(image);}
 function clipFallback(){
   if(finished||clipStarted)return finish(null);
   if(!['HLS','DASH','Видео','Видео (источник)'].includes(t.k)||!/^https?:/i.test(t.u))return finish(null);
   clipStarted=true;clipPending=true;clearTimeout(timer);
   for(const [e,f] of events)v.removeEventListener(e,f);
   if(frameRequest!=null&&v.cancelVideoFrameCallback)try{v.cancelVideoFrameCallback(frameRequest);}catch{}
   frameRequest=null;const fresh=v.cloneNode(false);fresh.removeAttribute('src');fresh.removeAttribute('crossorigin');fresh.muted=true;fresh.defaultMuted=true;fresh.playsInline=true;
   releaseVideo(v);v=fresh;t.box.prepend(v);for(const [e,f] of events)v.addEventListener(e,f);timer=setTimeout(()=>{t.box.dataset.failure='timeout-'+v.readyState+'-'+v.networkState+'-'+v.currentTime;finish(null);},20000);
   usingClip=true;wanted=null;tries=0;
   const task=t.k==='HLS'?hlsClip(t.u,clipAbort.signal):
     t.k==='DASH'?dashSource(t.u,clipAbort.signal).then(dash=>OVDEngine.assemble({dash,preview:true,width:3,read:readDash},clipAbort.signal,()=>{})).then(r=>r.blob):
     OVD_FAST.thumbnail(mediaRangeReader(t.u,clipAbort.signal));
   task.then(blob=>{
     if(finished)return;
     clipURL=URL.createObjectURL(blob);v.removeAttribute('crossorigin');v.style.opacity='1';v.src=clipURL;clipPending=false;v.load();
     // A local, bounded clip needs an actual decode on WebKit/iOS. Do not
     // autoplay the original remote player; stop this muted clip on capture.
     v.play().catch(()=>{});
   }).catch(e=>{t.box.dataset.failure='clip-'+String(e?.message||e).slice(0,120);finish(null);});
 }
 function failed(){if(clipPending)return;if(clipStarted){t.box.dataset.failure='media-'+(v.error?.code||0);finish(null);}else clipFallback();}
 for(const [e,f] of events)v.addEventListener(e,f);
 // WebKit can deliver seeked before a decoded frame is ready. Poll until the frame is available;
 // only the isolated, muted local clip may request playback.
 pulse=setInterval(()=>{if(finished||clipPending)return;if(wanted===null)metadata();capture();if(!finished&&frameRequest==null&&v.requestVideoFrameCallback){try{frameRequest=v.requestVideoFrameCallback(()=>{frameRequest=null;capture();});}catch{}}},300);
 t.cancel=()=>finish(null,true);if(t.k==='DASH'){clipFallback();return;}timer=setTimeout(()=>{capture();if(!finished)clipFallback();},previous?12000:8000);try{v.src=t.u;v.load();}catch{clipFallback();}
}
function frameLooksUseful(image){try{const data=image.getContext('2d').getImageData(0,0,image.width,image.height).data;let total=0,n=0;for(let i=0;i<data.length;i+=256){total+=(data[i]+data[i+1]+data[i+2])/3;n++;}return total/Math.max(1,n)>=18;}catch{return true;}}

async function hlsClip(u,signal){
 const stored=manifestCache.get(u);
 const item=stored&&Date.now()-stored.time<60000?stored:await manifest(u,signal);
 const list=OVDCore.parse(item.text,item.url||u);
 if(list.variants.length||list.protectedStream||!list.ended)throw Error('Нужен открытый HLS VOD');
 const plan=OVDCore.plan(list);
 if(plan.ext==='ts'){
   const part=plan.parts[Math.floor(plan.parts.length*.4)];
   let data;
   try{
     const r=await send({kind:'segment',url:part.url,range:part.range},8000);
     if(!r?.base64)throw Error('Фрагмент недоступен');
     data=Uint8Array.fromBase64?Uint8Array.fromBase64(r.base64):Uint8Array.from(atob(r.base64),c=>c.charCodeAt(0));
   }catch{data=await segment(part,signal,12*1024*1024);}
   if(signal.aborted)throw Error('Отменено');
   return OVDMux.clip(data,quality(u));
 }
 const cache=[{url:u,base:item.url||u,text:item.text}];
 const audio=meta.get(u)?.audioURL;
 if(audio){
   const sound=await manifest(audio,signal);
   cache.push({url:audio,base:sound.url||audio,text:sound.text});
 }
 const result=await OVDEngine.assemble({url:u,hls:true,cache,audio,preview:true,width:3,read:readDash},signal,()=>{});
 return result.blob;
}
function preview(u,k,a){markOwnRequest(u);const v=el('video');v.addEventListener('loadedmetadata',()=>{if(!v.src.startsWith('blob:'))rememberMedia(u,v);},{once:true});const cachePlayback=()=>{if(cachedThumb(u)||!Number.isFinite(v.duration)||v.currentTime<Math.min(30,v.duration*.2)||v.seeking)return;const c=frameImage(v);if(c&&frameLooksUseful(c)){rememberThumb(u,c);thumbFailures.delete(u);}};v.addEventListener('timeupdate',cachePlayback);v.addEventListener('seeked',cachePlayback);v.controls=true;v.playsInline=true;v.preload='metadata';v.style.cssText='width:100%;max-height:240px;background:#111;border-radius:10px';const buffer=el('div');buffer.className='ovd-preview-buffer';v.ovdBuffer=buffer;let waiting=true,failed=false;function paint(){if(v.hidden)return;let seconds=0;try{for(let i=0;i<v.buffered.length;i++){if(v.buffered.start(i)<=v.currentTime+.2&&v.buffered.end(i)>=v.currentTime)seconds=Math.max(seconds,v.buffered.end(i)-v.currentTime);}}catch{}const text=failed?'Предпросмотр недоступен':waiting?'Подгрузка видео…':seconds>0?'В буфере '+Math.round(seconds)+' с':v.readyState>=2?(v.src.startsWith('blob:')&&['DASH','HLS'].includes(k)?'Предпросмотр фрагмента':'Предпросмотр готов'):'Метаданные получены · нажмите Play';buffer.textContent=text;buffer.classList.toggle('busy',waiting&&!failed);}for(const name of ['loadstart','waiting','stalled','seeking'])v.addEventListener(name,()=>{waiting=true;paint();});for(const name of ['loadeddata','canplay','playing','seeked'])v.addEventListener(name,()=>{waiting=false;paint();});v.addEventListener('loadedmetadata',()=>{if(v.paused)waiting=false;paint();});for(const name of ['progress','timeupdate'])v.addEventListener(name,paint);v.addEventListener('error',()=>{failed=true;waiting=false;paint();});a.append(v,buffer);paint();
 if(k!=='DASH'&&k!=='HLS'){v.src=u;return;}
 const ac=new AbortController();
 let href;
 v.ovdStop=()=>{ac.abort();if(href)URL.revokeObjectURL(href);};
 if(k==='DASH')v.ovdHeight=dashHeight(u);
 const ready=prepared.get(u)?.file;
 const display=blob=>{
   if(ac.signal.aborted)return;
   href=URL.createObjectURL(blob);v.preload='auto';v.src=href;v.load();
 };
 if(ready&&ready.type==='video/mp4'){display(ready);return;}
 if(k==='HLS'){
   let attempted=false;
   const fallback=()=>{
     if(attempted||ac.signal.aborted)return;
     attempted=true;failed=false;waiting=true;paint();
     hlsClip(u,ac.signal).then(blob=>{failed=false;display(blob);}).catch(e=>{
       if(ac.signal.aborted)return;
       v.hidden=true;buffer.textContent='Предпросмотр HLS · '+transferError(e);buffer.classList.remove('busy');
     });
   };
   if(v.canPlayType('application/vnd.apple.mpegurl')){
     v.addEventListener('error',fallback,{once:true});v.src=u;
   }else fallback();
   return;
 }
 dashSource(u,ac.signal).then(dash=>OVDEngine.assemble({dash,preview:true,width:4,read:readDash},ac.signal,()=>{}))
   .then(r=>display(r.blob)).catch(e=>{
     if(ac.signal.aborted)return;
     v.hidden=true;buffer.textContent='Предпросмотр DASH · '+transferError(e);buffer.classList.remove('busy');
   });}
const seenResources=new Set();
let scanTimer=null,nameTimer=null,fullScan=true,lastFull=0,dirty=new Set();
function requestNames(){if(!ovdEnabled)return;if(nameTimer!==null)return;nameTimer=setTimeout(()=>{nameTimer=null;lastDeep=Date.now();scanNames();scanEpisodeControls();window.dispatchEvent(new Event('ovd-scan'));scheduleRender();},Math.max(0,200-(Date.now()-lastDeep)));}
function safetyScanInterval(){return ({eco:15000,normal:8000,high:4000,turbo:1500,extreme:1000,adaptive:2500,max:1000})[power]||4000;}
function requestScan(full=false){if(!ovdEnabled)return;if(full)fullScan=true;if(scanTimer!==null)return;scanTimer=setTimeout(()=>{scanTimer=null;scan();},35);}
function collectDirty(n){if(!ovdEnabled)return;if(n?.nodeType===3)n=n.parentElement;if(n?.nodeType!==1||n===host||host?.contains(n))return;dirty.add(n);if(dirty.size>500){dirty.clear();fullScan=true;}}
function scan(){if(!ovdEnabled)return;
 if(passivePlayer){
   if(host&&!host.isConnected&&document.documentElement)document.documentElement.append(host);
   if(!open)return;
   for(const v of document.querySelectorAll('video')){
     const url=v.currentSrc||v.src;
     if(/^https?:/i.test(url))add(url,'',true,'player');
   }
   scheduleRender();return;
 }if(host&&!host.isConnected&&document.documentElement)document.documentElement.append(host);const now=Date.now();const all=fullScan||!lastDeep||now-lastFull>=safetyScanInterval();const roots=[...dirty];dirty.clear();fullScan=false;if(all){lastFull=now;lastDeep=now;scanNames();scanEpisodeControls();fullRecoveryPass=true;try{deepScan();legacyRecovery();recoverExtraAttributes();}finally{fullRecoveryPass=false;}window.dispatchEvent(new Event('ovd-scan'));}else if(roots.length){const nodes=new Set();let nameDirty=false;for(const n of roots){if(!n.isConnected)continue;if(n.matches(mediaSelector))nodes.add(n);for(const x of n.querySelectorAll(mediaSelector))nodes.add(x);if(n.matches('video,source,iframe,script,meta,h1,h2,h3,title,[data-episode],[class*="episode"]')||n.closest('[data-episode],[class*="episode"]')||n.querySelector('video,iframe,script,meta,h1,[data-episode],[class*="episode"]'))nameDirty=true;}if(nameDirty)requestNames();deepScan(nodes);const extra=new Set();for(const n of roots){if(n.isConnected){extra.add(n);for(const x of n.querySelectorAll('*'))extra.add(x);}}recoverExtraAttributes(extra);}
 for(const v of document.querySelectorAll('video,video source'))for(const u of [v.currentSrc,v.getAttribute('src')?v.src:'']){if(u&&v.videoHeight&&mediaKey(v.currentSrc)===mediaKey(u))rememberMedia(mediaKey(u),v);add(u,v.getAttribute('type')||'',true,'player');}recoverPlaylistGroups();for(const r of performance.getEntriesByType('resource')){if(seenResources.has(r.name))continue;if(seenResources.size>=12000)seenResources.clear();seenResources.add(r.name);add(r.name,'',false,r.initiatorType==='video'?'network':'general');}scheduleAnalysis();scheduleRender();}
const mutations=new MutationObserver(records=>{let changed=false;for(const m of records){if(m.target===host||host?.contains(m.target))continue;if(m.type==='childList'){for(const n of m.addedNodes)collectDirty(n);if(m.target.nodeType===1&&m.target.matches('script,title,h1,h2,h3,[data-episode],[class*="episode"]'))collectDirty(m.target);if(host&&!host.isConnected)fullScan=true;}else collectDirty(m.target);changed=true;}if(changed&&(dirty.size||fullScan))requestScan();});
function watch(){if(passivePlayer)return;mutations.observe(document,{subtree:true,childList:true,attributes:true,characterData:true,attributeFilter:['src','href','poster','content','data-src','data-url','data-video','data-file','data-config','data-hls','data-mp4','data-episode','data-episode-number','data-ep','data-title','data-season','data-episode-num','data-embed','data-player-url','data-playlist','data-sources','data-stream','data-video-url','data-videos','data-files','data-qualities','data-options','value','data-name','data-video-title','data-season-number','aria-label','title','class','id']});}watch();
setInterval(()=>{if(!document.hidden)requestScan(Date.now()-lastFull>=safetyScanInterval());},1000);document.addEventListener('DOMContentLoaded',()=>requestScan(true),{once:true});document.addEventListener('play',()=>requestScan(),true);document.addEventListener('loadedmetadata',e=>{const v=e.target;if(v?.tagName==='VIDEO'&&v.currentSrc&&found.has(mediaKey(v.currentSrc)))rememberMedia(mediaKey(v.currentSrc),v);},true);document.addEventListener('visibilitychange',()=>{if(!document.hidden)pumpMetadata();});
function relayFrame(data){send({kind:'frameMedia',data}).catch(()=>{});}
function acceptFrame(e){if(!ovdEnabled)return;if(e.data?.ovd===1&&typeof e.data.url==='string'&&/^(https?:|blob:)/i.test(e.data.url)&&e.data.url.length<12000){const frame={src:e.frameUrl};if(frame&&frame.src){meta.set(e.data.url,{...meta.get(e.data.url),episodeFrame:mediaKey(frame.src)});for(const f of titleEvidence.get(mediaKey(frame.src))||[])rememberFact(e.data.url,f);for(const f of urlFacts(frame.src,9))rememberFact(e.data.url,f);}setName(e.data.url,e.data.name,2);if(Array.isArray(e.data.titleFacts))for(const f of e.data.titleFacts.slice(0,80)){if(f&&typeof f==='object')rememberFact(e.data.url,{title:cleanName(f.title),season:Number.isInteger(f.season)?f.season:undefined,episode:Number.isInteger(f.episode)?f.episode:undefined,rank:Math.min(10,Number(f.rank)||1),kind:f.kind==='frame-page'?'frame-page':'frame',role:f.role==='series'?'series':undefined});}if(e.data.details){const old=meta.get(e.data.url)||{},d=e.data.details;meta.set(e.data.url,{...old,...d,height:d.height||old.height||0,duration:d.duration||old.duration||0});}if(e.data.poster)posters.set(e.data.url,e.data.poster);add(e.data.url,e.data.type,e.data.force,e.data.origin);render();}}
function el(tag,txt){const e=document.createElement(tag);if(txt)e.textContent=txt;return e;}function btn(txt,fn){const b=el('button',txt);b.onclick=async()=>{try{await fn();}catch(e){notice(String(e.message||e));}};return b;}
function send(m,deadline=30000){return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Расширение не ответило')),deadline),ok=v=>{clearTimeout(timeout);resolve(v);},no=e=>{clearTimeout(timeout);reject(e);};try{if(globalThis.browser){Promise.resolve(api.runtime.sendMessage(m)).then(ok,no);}else api.runtime.sendMessage(m,r=>api.runtime.lastError?no(Error(api.runtime.lastError.message)):ok(r));}catch(e){no(e);}});}
function quality(u){const m=meta.get(u)||{};if(found.get(u)==='DASH'&&m.qualities?.length)return dashHeight(u);return (m.width&&m.height)||urlHeight(u)||m.height||0;}
let activeInspections=0;const attempts=new Map(),jobs=new Map(),prepared=new Map(),transfers=new Map();
async function bounded(r,max,signal,onProgress){if(!r.ok)throw Error('HTTP '+r.status);if(!r.body?.getReader)throw Error('Потоковое чтение недоступно');const rd=r.body.getReader(),parts=[];let n=0;try{while(true){if(signal?.aborted)throw Error('Отменено');const {done,value}=await rd.read();if(done)break;n+=value.length;if(n>max)throw Error('Лимит памяти превышен');parts.push(value);onProgress?.(n);}}finally{await rd.cancel().catch(()=>{});}return new Blob(parts);}
async function request(url,signal,range,max,onProgress,credentials='include'){const ac=new AbortController(),abort=()=>ac.abort();if(signal?.aborted)abort();signal?.addEventListener('abort',abort,{once:true});let timer;
function resetTimer(){clearTimeout(timer);timer=setTimeout(abort,30000);}
resetTimer();try{const headers=range?{Range:`bytes=${range.start}-${range.end}`}:{},r=await fetch(url,{credentials,headers,signal:ac.signal});if(!range&&r.status===206){await r.body?.cancel();throw Error('Неполный файл');}if(range&&(r.status!==206||!r.headers.get('content-range')?.startsWith(`bytes ${range.start}-${range.end}/`)))throw Error('Сервер не подтвердил диапазон');const total=(!r.headers.get('content-encoding')||r.headers.get('content-encoding')==='identity')?Number(r.headers.get('content-length'))||0:0;if(total>max){await r.body?.cancel();throw Error('Файл превышает лимит '+Math.floor(max/1048576)+' МиБ');}
const b=await bounded(r,max,ac.signal,n=>{resetTimer();onProgress?.(n,total);});
if(total&&r.ok&&b.size!==total)throw Error('Файл загружен не полностью');if(range&&b.size!==range.end-range.start+1)throw Error('Неполный диапазон');return {blob:b,url:r.url||url,mime:r.headers.get('content-type')||''};}finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);}}
async function manifest(u,signal){try{const r=await request(u,signal,null,2*1024*1024);return {text:await r.blob.text(),url:r.url};}catch(e){if(signal?.aborted)throw e;const r=await send({kind:'manifest',url:u});if(!r?.text)throw Error(r?.error||e.message);return r;}}
async function segment(part,signal,max){let error;for(let i=0;i<3;i++){if(signal.aborted)throw Error('Отменено');try{return new Uint8Array(await (await request(part.url,signal,part.range,Math.min(max,24*1024*1024))).blob.arrayBuffer());}catch(e){error=e;if(signal.aborted)throw e;try{const r=await send({kind:'segment',url:part.url,range:part.range});if(signal.aborted)throw Error('Отменено');if(!r?.base64)throw Error(r?.error||e.message);const b=Uint8Array.from(atob(r.base64),c=>c.charCodeAt(0));if(b.length>max)throw Error('Лимит памяти');return b;}catch(e2){error=e2;}}if(i<2)await new Promise(r=>setTimeout(r,500*(i+1)));}throw error;}
function registerTracks(p,parent){
 for(const v of p.variants){
   if(v.audioURL){
     meta.set(v.audioURL,{...meta.get(v.audioURL),audioOnly:true});
   }
   meta.set(v.url,{...meta.get(v.url),...v,parent,protected:p.protectedStream});
   if(posters.has(parent))posters.set(v.url,posters.get(parent));
   add(v.url,'mpegurl',false,evidence.get(parent)||'general');
 }
}
async function identifyTrack(u,p){
 const first=p.segments[0]?.map;
 if(!first||!globalThis.OVDMux||p.protectedStream||meta.get(u)?.externalAudio||meta.get(u)?.audioOnly)return;
 try{
   const data=await segment(first,new AbortController().signal,1024*1024);
   const role=OVDMux.init(data).role;
   const folder=new URL('.',u).href;
   const size=p.segments.every(s=>s.range)?p.segments.reduce((sum,s)=>sum+s.range.end-s.range.start+1,0):0;
   meta.set(u,{...meta.get(u),role,folder,size,audioOnly:role==='soun',count:p.segments.length});
   for(const [video,v] of meta){
     if(v.role!=='vide'||v.folder!==folder||v.audioURL&&!v.inferred)continue;
     const choices=[...meta].filter(([url,a])=>a.role==='soun'&&a.folder===folder&&
       (!a.size||!v.size||a.size<v.size)&&a.duration&&v.duration&&Math.abs(a.duration-v.duration)<Math.max(1,v.duration*.002)&&
       (!a.episodeFrame||!v.episodeFrame||a.episodeFrame===v.episodeFrame)&&
       Math.abs(a.count-v.count)<=Math.max(2,v.count*.05));
     const audioURL=choices.length===1?choices[0][0]:undefined;
     meta.set(video,{...v,audioURL,externalAudio:!!audioURL,inferred:true});
   }
 }catch{}
}
function transferError(e){
 const message=String(e?.message||e);
 return e?.name==='AbortError'||/fetch is aborted|operation was aborted|request was aborted/i.test(message)?
   'Браузер прервал запрос. Повторите загрузку.':message;
}
function dashHeight(u){
 const m=meta.get(u);
 return m?.qualities?.includes(+filter)?+filter:m?.qualities?.[0]||0;
}
async function dashSource(u,signal){
 let item=manifestCache.get(u);
 if(!item||Date.now()-item.time>60000)item=await manifest(u,signal);
 return {text:item.text,url:item.url||u,height:dashHeight(u)};
}
async function readDash(part,signal,max=24*1024*1024,onRetry,onRead){
 const data=await segment(part,signal,max);
 onRead?.(data.length);
 return {data};
}
async function inspect(u){if(inspected.has(u)||activeInspections>=parallel()||(attempts.get(u)||0)>Date.now())return;inspected.add(u);activeInspections++;const begin=Date.now();let ok=false;try{const cached=manifestCache.get(u);const {text:t,url:base}=cached&&Date.now()-cached.time<60000?(fastStats.reused++,cached):(fastStats.manifests++,await manifest(u));if(/<MPD[\s>]/i.test(t)){found.set(u,'DASH');ok=true;
 if(manifestCache.size>=48)manifestCache.delete(manifestCache.keys().next().value);
 manifestCache.set(u,{text:t,url:base,time:Date.now()});
 try{
   const d=OVDEngine.dash(t,base);
   meta.set(u,{...meta.get(u),qualities:d.qualities,externalAudio:!!d.audio,duration:d.duration,dashError:false});
   messages.delete(u);
 }catch(e){
   meta.set(u,{...meta.get(u),dashError:true});messages.set(u,e.message);
   previews.delete(u);
 }
 return;}const p=OVDCore.parse(t,base);ok=true;
if(p.ended&&t.length<262144){
 if(manifestCache.size>=48)manifestCache.delete(manifestCache.keys().next().value);
 manifestCache.set(u,{text:t,url:base,time:Date.now()});
}meta.set(u,{...meta.get(u),duration:p.duration||meta.get(u)?.duration||0,protected:p.protectedStream||meta.get(u)?.protected});registerTracks(p,u);if(!p.variants.length)await identifyTrack(u,p);if(p.protectedStream)messages.set(u,'Зашифрованный поток не поддерживается');else if(!p.variants.length)messages.delete(u);}catch(e){inspected.delete(u);attempts.set(u,Date.now()+30000);messages.set(u,'Плейлист: '+transferError(e));}finally{feedback(Date.now()-begin,ok);activeInspections--;scheduleRender();scheduleAnalysis();}}
function report(u,t){messages.set(u,t);render();}
function stage(u,b,ext,mime,release){
 if(!b.size)throw Error('Пустой файл');
 const name=filename(u,ext);
 // A native disk-backed File avoids an extra wrapper during the iOS share handoff.
 const file=b.name===name&&b instanceof File?b:new File([b],name,{type:mime||b.type});
 prepared.set(u,{file,ext,release});
 report(u,'Готово · '+file.name);
}
function currentPreparedFile(u,p){
 const name=filename(u,p.ext);
 if(name!==p.file.name)p.file=new File([p.file],name,{type:p.file.type});
 return p.file;
}
function canShareFile(file){
 try{return typeof navigator.share==='function'&&(!navigator.canShare||navigator.canShare({files:[file]}));}catch{return false;}
}
// Keep the current document intact even if WebKit treats download as navigation.
function downloadFile(u){
 const p=prepared.get(u);if(!p)return;
 const file=currentPreparedFile(u,p);
 const frame=el('iframe'),anchor=el('a');
 frame.name='ovd-'+crypto.getRandomValues(new Uint32Array(4)).join('-');
 frame.hidden=true;frame.setAttribute('aria-hidden','true');
 anchor.hidden=true;
 shadow.append(frame,anchor);
 const cleanup=()=>{anchor.remove();frame.remove();p.frames?.delete(cleanup);};
 try{
   if(p.linkFile!==file){
     if(p.url)URL.revokeObjectURL(p.url);
     p.url=URL.createObjectURL(file);p.linkFile=file;
   }
   anchor.href=p.url;anchor.download=file.name;anchor.target=frame.name;
   (p.frames??=new Set()).add(cleanup);
   frame.onload=()=>{
     if(prepared.get(u)!==p)return;
     try{if(frame.contentWindow.location.href==='about:blank')return;}catch{}
     cleanup();
     report(u,'Браузер открыл видео вместо загрузки. Файл остаётся в панели.'+(canShareFile(file)?' Используйте системное меню.':''));
   };
   p.release?.hold?.();anchor.click();anchor.remove();
   setTimeout(cleanup,60000);
   p.requested=true;
   report(u,'Проверьте «Загрузки» в браузере. Файл доступен для повтора.');
 }catch(e){cleanup();report(u,'Не удалось начать сохранение. Файл остаётся в панели.');}
}
async function share(u){
 const p=prepared.get(u);if(!p||p.sharing)return;
 const file=currentPreparedFile(u,p);
 if(!canShareFile(file))return report(u,'Системное меню не принимает этот файл.');
 p.sharing=true;p.release?.hold?.();
 try{
   await navigator.share({files:[file]});
   p.requested=true;
   if(prepared.get(u)===p)report(u,'Проверьте выбранную папку в «Файлах». Можно сохранить повторно.');
 }catch(e){
   if(prepared.get(u)===p)report(u,e.name==='AbortError'?'Сохранение отменено. Файл готов для повтора.':'Системное меню недоступно. Нажмите «Сохранить».');
 }finally{p.sharing=false;}
}
const namedChoice=new Set();
function storageError(message){
 const err=Error(message);err.storage=true;return err;
}
async function diskWriter(mediaURL,name,resultKey){
 if(typeof document==='undefined'||typeof MessageChannel==='undefined')return null;
 const frame=el('iframe');
 const {port1,port2}=new MessageChannel();
 frame.hidden=true;frame.setAttribute('aria-hidden','true');
 const url=new URL(api.runtime.getURL('spool.html'));
 const origin=url.protocol+'//'+url.host;
 function exchange(post,ms=30000,progress,signal){
   return new Promise((ok,no)=>{
     let timer;
     function cleanup(){clearTimeout(timer);signal?.removeEventListener('abort',abort);port1.onmessage=null;}
     function fail(e){cleanup();no(e);}
     function abort(){fail(Error('Отменено'));}
     function tick(){clearTimeout(timer);timer=setTimeout(()=>fail(storageError('Хранилище не ответило')),ms);}
     if(signal?.aborted)return abort();
     signal?.addEventListener('abort',abort,{once:true});
     tick();
     port1.onmessage=({data})=>{
       if(progress&&data.progress){tick();progress(data.progress,data.total,data.width);return;}
       cleanup();
       if(data.error)no(data.network?Error(data.error):storageError(data.error));else ok(data);
     };
     port1.onmessageerror=()=>fail(storageError('Ошибка передачи файла'));
     try{post();}catch(e){fail(e);}
   });
 }
 let keepUntil=0;
 function discard(){
   try{port1.postMessage('discard');}catch{}
   setTimeout(()=>{port1.close();frame.remove();},Math.max(250,keepUntil-Date.now()+500));
 }
 discard.hold=()=>{keepUntil=Date.now()+120000;try{port1.postMessage('hold');}catch{}};
 try{
   let timeout;
   const ticket=await Promise.race([send({kind:'writerTicket',mediaURL,resultKey}),new Promise(resolve=>{timeout=setTimeout(resolve,900);})]).finally(()=>clearTimeout(timeout));
   if(typeof ticket!=='string')throw Error();
   const ready=await exchange(()=>{
     frame.onload=()=>{try{frame.contentWindow.postMessage({kind:'ovdWriter',ticket,name,width:transferWidth()},origin,[port2]);}catch{}};
     frame.src=url.href;
     shadow.append(frame);
   },resultKey?5000:1200);
   if(resultKey&&ready.result)return {result:ready.result,discard};
   if(!ready.ok||ready.file?.size!==0)throw Error();
   return {
     async fetchFile(signal,progress){
       const data=await exchange(()=>port1.postMessage('fetch'),30000,progress,signal);
       if(!data.file?.size||data.file.size!==data.bytes)throw storageError('Неполный файл');
       return {blob:data.file,release:discard};
     },
     async write(bytes){await exchange(()=>port1.postMessage(bytes));},
     async finish(){return (await exchange(()=>port1.postMessage('finish'))).file;},
     discard
   };
 }catch{discard();return null;}
}
// Keep small chunks out of the JS heap. Once the buffer fills, prefer
// extension-owned disk storage. The fallback uses browser-managed Blob parts.
function videoSink(name,signal){
 let size=0,pending=0,attempted=false,disk=null,writing=null;
 let batch=[],parts=[];
 // One block may be in flight while the network fills the next one.
 async function drain(){
   if(writing){const failure=await writing;writing=null;if(failure)throw failure;}
 }
 async function flush(){
   if(!pending)return;
   const block=new Blob(batch);batch=[];pending=0;
   if(!disk){parts.push(block);return;}
   await drain();
   await foreground(signal);
   writing=disk.write(block).then(()=>null,e=>e);
 }
 return {
   async write(bytes){
     if(!bytes.byteLength)return;
     size+=bytes.byteLength;
     batch.push(bytes);pending+=bytes.byteLength;
     if(!attempted&&size>=8*1024*1024&&typeof document!=='undefined'&&!document.hidden){
       attempted=true;
       disk=await diskWriter(null,name);
       if(disk){
         batch=parts.concat(batch);parts=[];pending=size;
       }
     }
     if(pending>=2*1024*1024)await flush();
   },
   async finish(){
     await flush();await drain();
     if(disk)await foreground(signal);
     const blob=disk?await disk.finish():new Blob(parts);
     if(!blob||blob.size!==size)throw storageError('Не удалось записать файл целиком');
     const release=disk?.discard;
     disk=null;parts=[];
     return {blob,release};
   },
   discard(){disk?.discard();disk=null;batch=[];parts=[];}
 };
}
function transferWidth(){
 return typeof power==='undefined'?4:({eco:1,normal:4,high:8,turbo:12,extreme:16,max:16,adaptive:8})[power]||12;
}
async function namedPage(url,signal,progress,credentials,name){
 const sink=videoSink(name,signal);
 try{
   await globalThis.ovdTransfer(url,credentials,signal,transferWidth(),data=>sink.write(data),progress);
   return await sink.finish();
 }finally{sink.discard();}
}
async function readInBackground(url,signal,progress,name){
 const key=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
 const cancel=()=>send({kind:'fileCancel',key}).catch(()=>{});
 const sink=videoSink(name,signal);
 let offset=0,complete=false;
 if(signal.aborted)throw Error('Отменено');
 signal.addEventListener('abort',cancel,{once:true});
 try{
   while(!signal.aborted){
     await foreground(signal);
     const r=await send({kind:'fileBlock',url,key,offset});
     if(signal.aborted)throw Error('Отменено');
     if(!r||r.error)throw Error(r?.error||'Фоновый запрос недоступен');
     const data=typeof Uint8Array.fromBase64==='function'?Uint8Array.fromBase64(r.base64):atob(r.base64);
     if(r.offset!==offset+data.length||(!r.done&&!data.length))throw Error('Неполный блок видео');
     offset=r.offset;
     const bytes=typeof data==='string'?new Uint8Array(data.length):data;
     if(typeof data==='string')for(let i=0;i<data.length;i++)bytes[i]=data.charCodeAt(i);
     await sink.write(bytes);
     progress(offset,r.total);
     if(r.done){
       if(!offset||(r.total&&offset!==r.total))throw Error('Неполный файл');
       complete=true;
       return await sink.finish();
     }
   }
   throw Error('Отменено');
 }finally{
   sink.discard();signal.removeEventListener('abort',cancel);
   if(!complete&&!signal.aborted)cancel();
 }
}
async function namedRequest(u,signal,progress,name){
 try{return await namedPage(u,signal,progress,'include',name);}
 catch(first){
   if(signal.aborted||first.storage||!/^https?:/i.test(u))throw first;
   // The extension frame can write the response directly, avoiding base64 IPC.
   await foreground(signal);
   const writer=await diskWriter(u,name);
   if(writer){
     try{return await writer.fetchFile(signal,progress);}
     catch(error){writer.discard();if(signal.aborted||error.storage)throw error;}
   }
   if(signal.aborted)throw Error('Отменено');
   try{return await readInBackground(u,signal,progress,name);}
   catch(second){
     if(signal.aborted||second.storage)throw second;
     // A CDN with Access-Control-Allow-Origin: * may only allow anonymous requests.
     if(new URL(u).origin!==location.origin){
       try{return await namedPage(u,signal,progress,'omit',name);}
       catch(last){if(signal.aborted||last.storage)throw last;}
     }
     const status=[second,first].map(e=>e.message).find(msg=>/^HTTP \d+/.test(msg));
     throw Error(status?'Сервер отклонил запрос ('+status+')':'Не удалось прочитать видео со страницы и через расширение');
   }
 }
}
// Fixed sliding window, write in playlist order, never queue a whole season.
async function saveSegments(plan,signal,sink,progress,limit){
 const controller=new AbortController();
 const stop=()=>controller.abort();
 if(signal.aborted)throw Error('Отменено');
 signal.addEventListener('abort',stop,{once:true});
 const queue=[];
 let next=0,size=0;
 const fill=()=>{
   while(!controller.signal.aborted&&next<plan.parts.length&&queue.length<limit){
     const part=plan.parts[next++];
     queue.push(segment(part,controller.signal,24*1024*1024).then(bytes=>({bytes}),error=>({error})));
   }
 };
 try{
   fill();
   while(queue.length){
     const {bytes,error}=await queue.shift();
     if(signal.aborted)throw Error('Отменено');
     if(error)throw error;
     if(plan.ext==='ts'?!OVDCore.ts(bytes):!OVDCore.mp4(bytes))throw Error('Неожиданный формат фрагмента');
     fill();
     await sink.write(bytes);size+=bytes.length;progress(size);
   }
 }finally{stop();signal.removeEventListener('abort',stop);}
}
// Give the background a head start. A stalled extension request must not
// block a working CDN request from the page. Only the winner keeps reading.
async function startDirect(u,signal){
 if(!/^https?:/i.test(u))return null;
 const bg=new AbortController(),page=new AbortController();
 let timer,chosen=false,failed=0;
 const stop=()=>{clearTimeout(timer);bg.abort();page.abort();};
 if(signal.aborted)throw Error('Отменено');
 signal.addEventListener('abort',stop,{once:true});
 try{
   const winner=await new Promise((resolve,reject)=>{
     const abort=()=>reject(Error('Отменено'));
     signal.addEventListener('abort',abort,{once:true});
     let launched=false,waiting=false;
     function choose(controller,task){
       if(chosen||signal.aborted||controller.signal.aborted)return;
       chosen=true;clearTimeout(timer);signal.removeEventListener('abort',abort);
       (controller===bg?page:bg).abort();
       resolve(task);
     }
     function watch(controller,task){
       task.then(result=>{
         if(chosen){if(controller.signal.aborted)result?.release?.();return;}
         if(result)choose(controller,task);
         else miss(controller);
       },error=>{
         if(chosen||signal.aborted)return;
         if(error.storage)choose(controller,task);else miss(controller);
       });
     }
     function miss(controller){
       if(++failed===2){signal.removeEventListener('abort',abort);resolve(null);}
       else if(controller===bg)launch();
     }
     function launch(){
       if(launched||chosen||signal.aborted)return;
       if(document.hidden){
         if(!waiting){
           waiting=true;
           foreground(page.signal).then(()=>{waiting=false;launch();},()=>{});
         }
         return;
       }
       launched=true;
       const credentials=new URL(u).origin===location.origin?'include':'omit';
       const task=namedPage(u,page.signal,(bytes,total,width)=>{
         if(page.signal.aborted)return;
         choose(page,task);
         transferProgress(u,{bytes,total,width,route:'Вкладка'});
       },credentials,filename(u));
       watch(page,task);
     }
     timer=setTimeout(launch,900);
     const job=backgroundVideo(u,'Видео',bg.signal,()=>choose(bg,job));
     watch(bg,job);
   });
   return winner;
 }finally{signal.removeEventListener('abort',stop);stop();}
}
// The network job lives in the extension. Delay the file handoff until
// the tab is visible and WebKit can access its file handles again.
function foreground(signal){
 if(signal.aborted)return Promise.reject(Error('Отменено'));
 if(typeof document==='undefined'||!document.hidden)return Promise.resolve();
 return new Promise((ok,no)=>{
   function finish(){
     document.removeEventListener('visibilitychange',wake);
     signal.removeEventListener('abort',finish);
     if(signal.aborted)no(Error('Отменено'));else ok();
   }
   function wake(){if(!document.hidden)finish();}
   document.addEventListener('visibilitychange',wake);
   signal.addEventListener('abort',finish,{once:true});
 });
}
async function jobMessage(message,signal,timeout){
 await foreground(signal);
 try{return await send(message,timeout);}
 catch(e){
   if(signal.aborted)throw e;
   await foreground(signal);
   return send(message,timeout);
 }
}
async function backgroundVideo(u,k,signal,onStart=()=>{},dash){
 if(!/^https?:/i.test(u))return null;
 const key=Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-');
 const cancel=()=>send({kind:'dropVideo',key}).catch(()=>{});
 signal.addEventListener('abort',cancel,{once:true});
 let started=false;
 try{
   const info=meta.get(u),start=Date.now();
   const cache=[];
   if(k==='HLS')for(const url of [u,info?.audioURL]){
     const item=manifestCache.get(url);
     if(item&&start-item.time<60000&&item.text.length<262144&&item.text.includes('#EXT-X-ENDLIST'))cache.push({url,base:item.url,text:item.text});
   }
   let state=await jobMessage({kind:'runVideo',key,url:u,hls:k==='HLS',dash,cache,audio:info?.audioURL,width:transferWidth()},signal,3500);
   if(!state)return null;
   started=true;
   while(state?.running&&!signal.aborted){
     if(state.bytes){onStart();transferProgress(u,{...state,route:'Расширение'});}
     if(!state.bytes&&!document.hidden&&k!=='HLS'&&Date.now()-start>8500)return null;
     if(k==='HLS'&&!state.media&&!document.hidden&&Date.now()-start>4500)return null;
     await new Promise(resolve=>setTimeout(resolve,130));
     if(!signal.aborted)state=await jobMessage({kind:'videoStatus',key},signal,state.bytes?8000:3500);
   }
   if(signal.aborted)throw Error('Отменено');
   if(!state)return null;
   if(!state.ready){
     if(state.error&&!state.network&&!/^(Load failed|Failed to fetch|NetworkError|HTTP 40[13]|fetch failed|Fetch is aborted)/i.test(state.error))throw Error(state.error);
     return null;
   }
   onStart();
   await foreground(signal);
   let blob;
   if(state.bridge){
     const writer=await diskWriter(null,filename(u,state.ext),key);
     try{blob=writer?.result;}finally{writer?.discard();}
   }
   if(blob?.size!==state.size){
     const parts=[];
     let offset=0;
     while(offset<state.size){
       if(signal.aborted)throw Error('Отменено');
       const r=await jobMessage({kind:'videoBytes',key,offset},signal,15000);
       if(!r?.base64)throw Error('Ошибка передачи из фона');
       const bytes=Uint8Array.fromBase64?Uint8Array.fromBase64(r.base64):Uint8Array.from(atob(r.base64),c=>c.charCodeAt(0));
       offset+=bytes.length;parts.push(new Blob([bytes]));
       transferProgress(u,{bytes:offset,total:state.size,copying:true});
     }
     blob=new Blob(parts,{type:state.mime||''});
   }
   if(!blob.size||blob.size!==state.size)throw Error('Неполный файл');
   return {blob,ext:state.ext,mime:state.mime};
 }catch(e){if(!started)cancel();if(signal.aborted||started&&e.message!=='Расширение не ответило')throw e;return null;}
 finally{signal.removeEventListener('abort',cancel);if(started)cancel();}
}
async function download(u,k){
 for(const [prev,file] of prepared)if(prev!==u&&file.requested&&!file.sharing)removePrepared(prev);
 if(jobs.size||prepared.size){
   if(jobs.has(u)||prepared.has(u))return;
   throw Error('Сначала завершите сохранение предыдущего файла или освободите его через меню');
 }
 const ac=new AbortController();
 jobs.set(u,ac);messages.delete(u);namedChoice.add(u);
 const meter=setInterval(()=>paintProgress(u),150);
 for(const t of thumbs.values())t.cancel?.();
 for(const [url,stop] of [...metadataActive]){stop();metadataChecks.delete(url);}
 transfers.set(u,{text:'Загрузка…',start:Date.now(),local:true});scheduleRender();
 let result,sink;
 try{
   if(meta.get(u)?.protected)throw Error('Зашифрованный поток не поддерживается');

   let ext,mime;
   if(k==='DASH'){
     const dash=await dashSource(u,ac.signal);
     result=await backgroundVideo(u,k,ac.signal,undefined,dash);
     if(!result)result=await OVDEngine.assemble({dash,width:transferWidth(),read:readDash},ac.signal,
       (bytes,total,width,done,count)=>transferProgress(u,{bytes,total,width,done,count,route:'Вкладка'}));
     await foreground(ac.signal);
     meta.set(u,{...meta.get(u),savedHeight:dash.height});
     stage(u,result.blob,'mp4','video/mp4',result.release);result=null;return;
   }
   result=k==='HLS'?await backgroundVideo(u,k,ac.signal):await startDirect(u,ac.signal);
   if(k==='HLS'&&result){ext=result.ext;mime=result.mime;}
   else if(k==='HLS'&&globalThis.OVDEngine){
     transfers.set(u,{text:'Повтор через вкладку…',start:Date.now()});
     const label=Array.from(list.querySelectorAll('article')).find(a=>a.dataset.url===u)?.querySelector('.ovd-progress');
     if(label)label.textContent='Повтор через вкладку…';
     result=await OVDEngine.assemble({url:u,hls:true,audio:meta.get(u)?.audioURL,width:transferWidth()},
       ac.signal,(bytes,total,width,done,count)=>transferProgress(u,{bytes,total,width,done,count,route:'Вкладка'}));
     ext=result.ext;mime=result.mime;
   }else if(k==='HLS'){
     if(meta.get(u)?.externalAudio)throw Error('Нет доступа к дорожкам из фона');
     let m=await manifest(u,ac.signal),p=OVDCore.parse(m.text,m.url);
     if(p.variants.length){
       if(p.protectedStream)throw Error('Зашифрованный поток');
       const v=p.variants.sort((a,b)=>b.height-a.height||b.bitrate-a.bitrate)[0];
       if(v.externalAudio)throw Error('Нет доступа к дорожкам из фона');
       m=await manifest(v.url,ac.signal);p=OVDCore.parse(m.text,m.url);
     }
     const plan=OVDCore.plan(p);
     sink=videoSink(filename(u,plan.ext),ac.signal);
     const width=transferWidth();
     await saveSegments(plan,ac.signal,sink,bytes=>transferProgress(u,{bytes}),width);
     result=await sink.finish();ext=plan.ext;mime=plan.mime;
   }else{
     result??=await namedRequest(u,ac.signal,(bytes,total,width)=>transferProgress(u,{bytes,total,width,local:true}),filename(u));
     await foreground(ac.signal);
     const head=new Uint8Array(await result.blob.slice(0,512).arrayBuffer());
     if(OVDCore.mp4(head)){
       ext=['mov','m4v'].includes(mediaExtension(u))?mediaExtension(u):'mp4';
       mime=ext==='mov'?'video/quicktime':'video/mp4';
     }else if(head[0]===0x1a&&head[1]===0x45&&head[2]===0xdf&&head[3]===0xa3){
       ext=mediaExtension(u)==='mkv'?'mkv':'webm';mime=ext==='mkv'?'video/x-matroska':'video/webm';
     }else if(String.fromCharCode(...head.slice(0,4))==='OggS'){ext='ogv';mime='video/ogg';}
     else throw Error('Ответ не является поддерживаемым видеофайлом');
   }
   if(ac.signal.aborted)throw Error('Отменено');
   await foreground(ac.signal);
   stage(u,result.blob,ext,mime,result.release);result=null;
 }catch(e){report(u,ac.signal.aborted?'Отменено':transferError(e));}
 finally{clearInterval(meter);result?.release?.();sink?.discard();jobs.delete(u);transfers.delete(u);render();scheduleAnalysis();}
}
// Quality menu is derived exclusively from the currently eligible sources.
function sourceHeights(u){const h=quality(u);const values=meta.get(u)?.qualities||[];return [...new Set([h,...values].map(Number).filter(x=>Number.isFinite(x)&&x>0))].sort((a,b)=>b-a);}
// Sort quality groups first, then seasons and episodes numerically.
function episodeSortKey(title){const f=episodeFacts(title);const ep=resolveNumber(f,'episode');const season=resolveNumber(f,'season');return {episode:ep??Infinity,season:ep==null?Infinity:(season??1)};}
function sortVideoEntries(entries,mode){const rows=entries.map((entry,index)=>{const u=entry[0];return {entry,index,...episodeSortKey(videoName(u)),height:mode==='all'?(sourceHeights(u)[0]||0):0,bitrate:meta.get(u)?.bitrate||0};});return rows.sort((a,b)=>b.height-a.height||a.season-b.season||a.episode-b.episode||b.bitrate-a.bitrate||a.index-b.index).map(x=>x.entry);}
function episodeGroup(u){const title=videoName(u);const {episode,season}=episodeSortKey(title);if(!Number.isFinite(episode))return null;const core=title.normalize('NFKC').toLowerCase().replace(/\s*[—–-]\s*(?:сезон|серия).*$/i,'').replace(/\s*\([^)]*\)\s*$/,'').replace(/\s+/g,' ').trim();return (sourceFamily(u)||core)+'|'+season+'|'+episode;}
// A RUTUBE watch page may expose several signed playlists for the same
// player. Keep alternatives in the quality menu and scope the default card
// to the active recording only after matching an inspected VOD duration.
function rutubeBest(entries){
 if(!/(^|\.)rutube\.ru$/i.test(location.hostname)||!location.pathname.startsWith('/video/'))return null;
 const streams=entries.filter(([u,k])=>k==='HLS'&&!meta.get(u)?.protected&&quality(u));
 const players=Array.from(document.querySelectorAll('video')).filter(v=>Number.isFinite(v.duration)&&v.duration>0&&v.readyState);
 const current=players.find(v=>!v.paused)||players[0];
 if(!current)return null;
 const match=streams.filter(([u])=>Math.abs(meta.get(u)?.duration-current.duration)<.8);
 if(!match.length)return null;
 return match.sort(([a],[b])=>quality(b)-quality(a)||(meta.get(b)?.bitrate||0)-(meta.get(a)?.bitrate||0))[0];
}
function qualityPlan(entries,mode,analysis=false){const counts=new Map();for(const [u] of entries){const hs=sourceHeights(u);for(const h of hs.length?hs:[0])counts.set(h,(counts.get(h)||0)+1);}const heights=[...counts.keys()].sort((a,b)=>b-a);const best=heights.find(h=>h>0);const effective=mode==='maxquality'?(best===undefined?'all':String(best)):mode;let selected;if(mode==='auto'||mode==='complete'){const groups=new Map();for(const [u] of entries){const key=episodeGroup(u);if(key===null)continue;const h=sourceHeights(u)[0]||0;groups.set(key,Math.max(groups.get(key)||0,h));}selected=entries.filter(([u])=>{const key=episodeGroup(u),h=sourceHeights(u)[0]||0;return key===null?true:h===(groups.get(key)||0);});}else selected=entries.filter(([u])=>effective==='all'||(effective==='0'?sourceHeights(u).length===0:sourceHeights(u).includes(Number(effective))));if((mode==='auto'||mode==='complete')&&/(^|\.)rutube\.ru$/i.test(location.hostname)){
   const top=new Map();
   for(const [url] of entries){
     const key=meta.get(url)?.parent;
     if(key)top.set(key,Math.max(top.get(key)||0,quality(url)));
   }
   selected=selected.filter(([url])=>!meta.get(url)?.parent||quality(url)===top.get(meta.get(url).parent));
   const main=!analysis&&rutubeBest(entries);
   if(main)selected=[main];
 }
 const visible=sortVideoEntries(selected,effective);return {counts,heights,best,effective,visible};}
function syncQualityMenu(sel,plan,total){const opts=[['complete','Лучшее для каждой серии'],['maxquality','Только максимум'+(plan.best?' '+plan.best+'p':'')],['all','Все качества ('+total+')'],...plan.heights.map(h=>[String(h),(h?h+'p':'Неизвестно')+' ('+plan.counts.get(h)+')'])];if(!opts.some(x=>x[0]===filter))opts.push([filter,(filter==='0'?'Неизвестно':filter+'p')+' (0)']);const key=JSON.stringify(opts);if(sel.dataset.options!==key){sel.replaceChildren(...opts.map(([v,t])=>{const o=el('option',t);o.value=v;return o;}));sel.dataset.options=key;}sel.value=filter;}
function iconUI(name,size=20){const paths={download:'M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5',close:'M6 6l12 12M18 6 6 18',settings:'M4 7h16M4 17h16M9 4v6M15 14v6',refresh:'M20 11a8 8 0 1 0-2 6M20 4v7h-7',more:'M5 12h.01M12 12h.01M19 12h.01',copy:'M8 8h12v12H8zM16 8V4H4v12h4',link:'M10 13a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-2 2M14 11a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l2-2',film:'M3 4h18v16H3zM7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4',check:'M5 12l4 4L19 6',share:'M12 16V3m-5 5 5-5 5 5M5 12H3v9h18v-9h-2',edit:'M4 20l5-1L20 8l-5-5L4 14z',stop:'M7 7h10v10H7z'};const s=document.createElementNS('http://www.w3.org/2000/svg','svg');s.setAttribute('viewBox','0 0 24 24');s.setAttribute('width',size);s.setAttribute('height',size);s.setAttribute('aria-hidden','true');const p=document.createElementNS(s.namespaceURI,'path');p.setAttribute('d',paths[name]||paths.film);p.setAttribute('stroke','currentColor');p.setAttribute('stroke-width',name==='more'?'3':'1.8');p.setAttribute('stroke-linecap','round');p.setAttribute('stroke-linejoin','round');p.setAttribute('fill','none');s.append(p);return s;}
let uiToast,uiSummary,uiActivity,uiTask,uiFloat,uiSettings,uiRefresh,toastTimer,uiFilter;
function notice(text){if(!uiToast)return;uiToast.textContent=text;uiToast.hidden=false;clearTimeout(toastTimer);toastTimer=setTimeout(()=>{uiToast.hidden=true;},4500);}
function action(label,icon,fn,cls=''){const b=btn('',fn);b.type='button';b.className='ovd-action '+cls;if(icon)b.append(iconUI(icon,17));if(label)b.append(el('span',label));return b;}
function iconAction(label,icon,fn){const b=action('',icon,fn,'ovd-icon');b.title=label;b.setAttribute('aria-label',label);return b;}
async function copyText(u,label){try{await navigator.clipboard.writeText(u);}catch{const t=el('textarea');t.value=u;t.style.cssText='position:fixed;left:0;top:0;opacity:.01;width:1px;height:1px';shadow.append(t);t.focus();t.select();const ok=document.execCommand('copy');t.remove();if(!ok)throw Error('Не удалось скопировать. Выделите ссылку вручную.');}notice(label);}
function copyURL(u){return copyText(u,'Полная ссылка скопирована');}
function directLink(u,k){const line=el('div');line.className='ovd-link ovd-link-full';const a=el('a',u);a.href=u;a.title=u;a.target='_blank';a.rel='noopener noreferrer';line.append(a);return line;}
function humanBytes(n){if(!Number.isFinite(n)||n<0)return '';return n>=1048576?(n/1048576).toFixed(1)+' МБ':n>=1024?Math.round(n/1024)+' КБ':Math.round(n)+' Б';}
function humanDuration(n){if(!Number.isFinite(n)||n<=0)return '';n=Math.round(n);return Math.floor(n/60)+':'+String(n%60).padStart(2,'0');}
function transferProgress(u,p){
 if(!jobs.has(u)||!p.bytes)return;
 const prev=transfers.get(u)||{};
 const reset=p.bytes<(prev.bytes||0)||!!p.copying!==!!prev.copying;
 const now=Date.now();
 if(reset||!prev.samples){
   prev.samples=[[now,p.bytes]];
   prev.updated=0;
 }
 prev.bytes=p.bytes;prev.copying=p.copying;prev.progress=p;
 transfers.set(u,prev);
 if(!prev.updated||p.total===p.bytes)paintProgress(u);
}
function paintProgress(u){
 const t=transfers.get(u),p=t?.progress;
 if(!p||document.hidden)return;
 const now=Date.now();
 if(now-t.updated>4000&&t.updated)t.samples=[[now,p.bytes]];
 t.updated=now;
 const samples=t.samples;
 samples.push([now,p.bytes]);
 while(samples.length>2&&samples[1][0]<=now-1800)samples.shift();
 const ms=now-samples[0][0];
 const rate=ms>=250?(p.bytes-samples[0][1])*1000/ms:0;
 const speed=ms>=250?' · '+(rate/1048576).toFixed(2)+' МиБ/с':'';
 const text=p.copying?'Передача · '+Math.floor(100*p.bytes/p.total)+'%':p.total&&p.bytes===p.total?'Сохранение · '+humanBytes(p.bytes):
   (p.total?Math.floor(100*p.bytes/p.total)+'% · ':p.count?p.done+'/'+p.count+' · ':'')+humanBytes(p.bytes)+speed+(p.width>1?' · до '+p.width+'×':p.width===1?' · 1 поток':'')+(p.route?' · '+p.route:'');
 if(t.text===text)return;
 t.text=text;
 const label=Array.from(list.querySelectorAll('article')).find(a=>a.dataset.url===u)?.querySelector('.ovd-progress')||(!uiTask.hidden&&uiTask.querySelector('.ovd-progress'));
 if(label)label.textContent=text;
}
function downloadButtons(u,k,container){
 if(k==='DASH'&&meta.get(u)?.dashError&&!prepared.has(u)&&!jobs.has(u))return;
 if(jobs.has(u)){const progress=el('small',transfers.get(u)?.text||'Подключение…');progress.className='ovd-progress';container.append(progress,action('Отменить','stop',()=>jobs.get(u)?.abort(),'secondary'));return;}
 if(prepared.has(u)){
   const file=currentPreparedFile(u,prepared.get(u));
   container.append(action('Сохранить','download',()=>downloadFile(u),'primary'));
   if(canShareFile(file))container.append(action('В Файлы','share',()=>share(u),'secondary'));
   return;
 }
 if(preferNative&&canUseNative(u,k)){
   const direct=action('Скачать в Orion','download',()=>{},'primary');
   direct.onclick=e=>{if(e.isTrusted)browserVideo(u);};
   container.append(direct);return;
 }
 const caption=namedChoice.has(u)&&messages.has(u)?'Повторить с именем':'Скачать с именем';
 container.append(action(caption,'download',()=>download(u,k),'primary'));
}
function removePrepared(u){if(meta.get(u)?.savedHeight)delete meta.get(u).savedHeight;const p=prepared.get(u);if(p){for(const cleanup of p.frames||[])cleanup();if(p.url)URL.revokeObjectURL(p.url);p.release?.();}prepared.delete(u);messages.delete(u);transfers.delete(u);render();}
function canUseNative(u,k){
 return !meta.get(u)?.protected&&k!=='DASH'&&k!=='HLS'&&/^https?:/i.test(u);
}
const nativePending=new Set();
async function browserVideo(u){
 if(nativePending.has(u)||jobs.has(u))return;
 nativePending.add(u);
 try{
   const result=await send({kind:'browserVideo',url:u,filename:filename(u)});
   notice(Number.isInteger(result?.id)?'Проверьте загрузки Orion. Браузер может изменить имя.':'Orion не подтвердил запуск. Проверьте загрузки.');
 }catch{notice('Нет ответа Orion. Проверьте загрузки.');}
 finally{nativePending.delete(u);}
}
function menuFor(u,k,wasOpen){const d=el('details');d.className='ovd-menu';d.open=!!wasOpen;const s=el('summary');s.title='Дополнительные действия';s.setAttribute('aria-label','Дополнительные действия');s.append(iconUI('more',20));const inner=el('div');inner.className='ovd-menu-items';
if(!jobs.has(u)&&!prepared.has(u)&&canUseNative(u,k)){
 if(preferNative)inner.append(action('Скачать с именем','download',()=>{d.open=false;return download(u,k);},'secondary'));
 else{
 const direct=action('Сразу в Orion · имя может измениться','download',()=>{},'secondary');
 direct.onclick=e=>{if(e.isTrusted){d.open=false;browserVideo(u);}};
 inner.append(direct);}
}
inner.append(action('Копировать имя файла','copy',()=>{d.open=false;return copyText(filename(u,prepared.get(u)?.ext),'Имя файла скопировано');},'secondary'));inner.append(action('Обновить кадр','refresh',()=>{d.open=false;thumbFailures.delete(u);const t=thumbs.get(u);if(t){t.cancel?.();thumbFailures.delete(u);t.done=false;setThumbState(t,t.visual?'ready':'idle');pumpThumbs();}else render();},'secondary'));inner.append(action('Изменить название','edit',()=>{d.open=false;const n=prompt('Название видео',videoName(u));if(n&&n.trim()){titleEvidence.set(u,[{title:n.trim().slice(0,200),rank:100,kind:'manual'}]);render();}},'secondary'));if(prepared.has(u))inner.append(action('Освободить память','close',()=>removePrepared(u),'secondary'));d.append(s,inner);return d;}
function analysisSummary(entries,plan){const eligible=[...found].filter(([u])=>!meta.get(u)?.audioOnly&&(!onlyPlayer||isPlayer(u))),scope=analysisScope();let waiting=0,deferred=0;for(const [u,k] of eligible){if(!analysisAllowed(u,k,scope)){if(!scope.parents.has(u))deferred++;continue;}if((k==='HLS'||k==='DASH')&&!inspected.has(u)&&(attempts.get(u)||0)<=Date.now())waiting++;else if(metadataEligible(u,k))waiting++;}const active=activeInspections+metadataActive.size;const busy=active>0||waiting>0||thumbActive>0||scanTimer!==null;uiFloat.classList.toggle('busy',busy);uiSummary.textContent=entries.length?'Показано '+plan.visible.length+' из '+entries.length+(plan.best?' · максимум '+plan.best+'p':''):'Пока нет видео';const parts=[];if(active)parts.push('Проверка '+active);if(waiting)parts.push('В очереди '+waiting);if(thumbActive)parts.push('Кадры '+thumbActive);if(jobs.size)parts.push('Загрузка видео');if(!parts.length)parts.push(scanTimer!==null?'Поиск новых источников…':'Поиск активен');const text=parts.join(' · ');if(uiActivity.dataset.text!==text){uiActivity.dataset.text=text;uiActivity.textContent=text;}uiActivity.classList.toggle('busy',busy);status.textContent='Перехват: '+(ready?'активен':'не подтверждён')+' · всего '+found.size+' · после фильтра плеера '+entries.length+' · в выбранном качестве '+plan.visible.length+' · первая находка '+(fastStats.first||0)+' мс · MP4 '+fastStats.binary+' · резерв '+fastStats.fallback+' · кеш плейлистов '+fastStats.reused+' · отложено вариантов '+deferred;}

function updateTask(plan){const u=[...jobs.keys(),...prepared.keys()].find(u=>!plan.visible.some(([v])=>v===u));uiTask.hidden=!u;if(!u){uiTask.replaceChildren();uiTask.dataset.key='';return;}const key=JSON.stringify([u,jobs.has(u),prepared.has(u),transfers.get(u),messages.get(u)]);if(uiTask.dataset.key===key)return;uiTask.dataset.key=key;uiTask.replaceChildren(el('strong','Файл вне выбранного фильтра'),el('p',videoName(u)));if(!jobs.has(u)&&messages.has(u))uiTask.append(el('small',messages.get(u)));const actions=el('div');actions.className='ovd-actions';downloadButtons(u,found.get(u),actions);if(prepared.has(u))actions.append(action('Удалить','close',()=>removePrepared(u),'secondary'));uiTask.append(actions);}
function render(){if(!ovdEnabled)return;if(!count)return;const parents=new Set([...meta.values()].map(m=>m.parent).filter(Boolean));const entries=[...found].filter(x=>(!onlyPlayer||isPlayer(x[0]))&&x[1]!=='Фрагмент'&&!parents.has(x[0])&&!meta.get(x[0])?.audioOnly);count.textContent=String(entries.length);if(!open){uiFloat.classList.toggle('busy',activeInspections+metadataActive.size>0);return;}const plan=qualityPlan(entries,filter);syncQualityMenu(uiFilter,plan,entries.length);analysisSummary(entries,plan);updateTask(plan);const cards=new Map([...list.querySelectorAll('article')].map(a=>[a.dataset.url,a]));const visible=plan.visible,visibleKeys=new Set(visible.map(x=>x[0]));for(const [u,a] of cards)if(!visibleKeys.has(u)){releaseVideo(a.querySelector('video:not(.ovd-frame)'));previews.delete(u);a.remove();}for(const n of [...list.children])if(n.tagName!=='ARTICLE')n.remove();if(!visible.length){const empty=el('div');empty.className='ovd-empty';empty.append(iconUI('film',34),el('strong',entries.length?'Нет видео в этом качестве':'Ищем видео на странице'),el('p',entries.length?'Выберите другое разрешение или все качества.':'Источники появятся здесь автоматически. При необходимости запустите плеер.'));list.append(empty);}let pos=0;for(const [u,k] of visible){const m=meta.get(u)||{},title=videoName(u),q=qualityLabel(u),key=JSON.stringify([title,q,k,preferNative,evidence.get(u),m.bitrate,m.duration,m.externalAudio,posters.get(u),previews.has(u),jobs.has(u),prepared.has(u),messages.get(u)]);const previous=cards.get(u);if(previous?.dataset.key===key){if(list.children[pos]!==previous)list.insertBefore(previous,list.children[pos]||null);pos++;continue;}const oldVideo=previous?.querySelector('video:not(.ovd-frame)');if(oldVideo&&(!previews.has(u)||oldVideo.ovdHeight!==undefined&&oldVideo.ovdHeight!==dashHeight(u)))releaseVideo(oldVideo);const a=el('article');if(!previous)a.classList.add('ovd-new');a.dataset.key=key;a.dataset.url=u;const row=el('div');row.className='ovd-card-main';const info=el('div');info.className='ovd-info';const titleEl=el('strong',title.replace(/(серия|сезон) (\d+)/gi,'$1\u00a0$2'));titleEl.className='ovd-title';const tags=el('div');tags.className='ovd-tags';const qt=el('span',q);qt.className='ovd-quality'+(sourceHeights(u).length?' known':'');let format=k==='Видео'||k==='Видео (источник)'?(new URL(u).pathname.match(/\.(mp4|webm|mov|m4v|ogv)$/i)?.[1]?.toUpperCase()||'Видео'):k;tags.append(qt,el('span',format));const data=[humanDuration(m.duration),m.bitrate?Math.round(m.bitrate/1000)+' кбит/с':'',m.externalAudio?'Видео + звук':''].filter(Boolean);if(data.length){const detail=el('span',data.join(' · '));detail.className='ovd-meta-inline';tags.append(detail);}info.append(titleEl,tags);if(previews.has(u)){row.append(info);a.append(row);const holder=el('div');holder.className='ovd-preview';if(oldVideo?.parentNode){holder.append(oldVideo);if(oldVideo.ovdBuffer)holder.append(oldVideo.ovdBuffer);}else preview(u,k,holder);holder.append(action('Закрыть просмотр','close',()=>{previews.delete(u);releaseVideo(holder.querySelector('video'));render();},'secondary'));a.append(holder);}else{row.classList.add('ovd-media-row');if(k!=='DASH'||!m.dashError)row.append(getThumb(u,k));else info.style.gridColumn='1/-1';row.append(info);a.append(row);}a.append(directLink(u,k,previous?.querySelector("details.ovd-link")?.open));if(messages.has(u)&&!jobs.has(u)){const msg=el('small',messages.get(u));msg.className='ovd-message';a.append(msg);}const actions=el('div');actions.className='ovd-actions';downloadButtons(u,k,actions);actions.append(iconAction('Копировать полную ссылку','copy',()=>copyURL(u)),menuFor(u,k,previous?.querySelector('details.ovd-menu')?.open));if(!previews.has(u)&&!jobs.has(u)&&!prepared.has(u))info.append(actions);else a.append(actions);if(previous)previous.remove();list.insertBefore(a,list.children[pos]||null);pos++;}observeThumbs(visible);}
function closePanel(){open=false;for(const t of thumbs.values())t.cancel?.();panel.hidden=true;uiFloat.hidden=false;for(const u of previews){const a=[...list.querySelectorAll('article')].find(x=>x.dataset.url===u);if(a){releaseVideo(a.querySelector('video:not(.ovd-frame)'));delete a.dataset.key;}}previews.clear();}
function brandIcon(size){
 const img=el('img');
 img.alt='';img.width=img.height=size;img.draggable=false;
 img.style.cssText='display:block;pointer-events:none;flex:none';
 img.onerror=()=>img.replaceWith(iconUI('download',size-6));
 img.src=api.runtime.getURL('icons/96.png');
 return img;
}
function mount(){if(!ovdEnabled||!topFrame)return;if(!document.documentElement)return setTimeout(mount,50);host=el('div');host.style.cssText='all:initial!important;position:fixed!important;right:12px!important;bottom:calc(80px + env(safe-area-inset-bottom))!important;z-index:2147483647!important;';shadow=host.attachShadow({mode:'closed'});shadow.append(el('style',`

:host{color-scheme:light dark;--font:-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;--mono:'JetBrains Mono','SFMono-Regular',Menlo,Consolas,monospace;--bg:#fff;--card:#fff;--text:#20232b;--muted:#59616e;--line:#e4e6eb;--soft:#f0f2f5;--primary:#3548b8;--on:#fff;--quality:#e7ebff;--qtext:#35449c;--accent:#596ee5;--good:#16774e;--shadow:0 12px 45px #151b3130,0 1px 5px #10141c16;--header:#fff;--hover:#e6e9f1}
*,*::before,*::after{box-sizing:border-box}section,#float{font-family:var(--font)!important;font-size:15px;font-style:normal;font-weight:400;line-height:1.35;letter-spacing:normal;text-align:left;-webkit-text-size-adjust:100%;text-size-adjust:100%;font-variant-numeric:tabular-nums}section *,#float *{font-family:inherit!important}button,select,summary,input{font:inherit;touch-action:manipulation}button,summary{cursor:pointer}button{border:0;margin:0;color:inherit;background:transparent;-webkit-tap-highlight-color:transparent}button,summary,a,select{transition:background-color .15s ease,color .15s ease,opacity .15s ease,transform .15s ease}button:active,summary:active{transform:scale(.97)}button:focus-visible,summary:focus-visible,a:focus-visible,select:focus-visible{outline:2px solid var(--accent);outline-offset:1px}[hidden]{display:none!important}svg{display:block;flex:none}small{display:block;font-size:12px;color:var(--muted);overflow-wrap:anywhere}p{margin:0;overflow-wrap:anywhere}
#float{display:flex;align-items:center;gap:5px;min-height:44px;padding:3px 12px 3px 3px;border-radius:24px;background:linear-gradient(125deg,#45318b,#221744);color:#fff;box-shadow:inset 0 0 0 1px #ffffff38,0 4px 16px #21105250;font-weight:650;touch-action:none;animation:floatIn .22s ease-out}#float.busy:after{content:'';width:6px;height:6px;background:#d9d4ff;border-radius:50%;animation:pulse 1.6s infinite}
section{position:fixed;right:max(4px,env(safe-area-inset-right));bottom:calc(6px + env(safe-area-inset-bottom));width:min(460px,calc(100vw - 8px));max-height:calc(100vh - 26px);max-height:min(86dvh,calc(100dvh - 26px - env(safe-area-inset-top) - env(safe-area-inset-bottom)));overflow:auto;overscroll-behavior:contain;border:1px solid var(--line);border-radius:16px;background:var(--bg);color:var(--text);box-shadow:var(--shadow);scrollbar-width:thin;isolation:isolate;animation:panelIn .22s cubic-bezier(.2,.8,.2,1) both}section::-webkit-scrollbar{width:3px}section::-webkit-scrollbar-thumb{background:var(--line);border-radius:6px}
header{position:sticky;top:0;z-index:4;background:var(--header);border-bottom:1px solid var(--line);padding:4px 8px}header.settings-open{max-height:60dvh;overflow:auto}.ovd-head{display:flex;gap:4px;align-items:center}.ovd-logo{display:grid;place-items:center;margin-right:4px;flex:none}.ovd-heading{flex:1;min-width:0}.ovd-heading strong{font-size:17px;font-weight:700;display:block;letter-spacing:-.3px}.ovd-heading small{font-size:12px;line-height:1.25}.ovd-icon{width:44px;height:44px;min-height:44px;flex:none;display:inline-flex!important;align-items:center;justify-content:center;padding:0!important;border-radius:9px;background:transparent;color:var(--muted);box-shadow:none}.ovd-icon svg{width:19px;height:19px}.ovd-icon:active,.ovd-icon:hover{background:var(--soft);color:var(--text)}.ovd-icon[aria-expanded=true]{background:var(--quality);color:var(--qtext)}
.ovd-controls{display:flex;align-items:center;gap:3px;margin:0}.ovd-controls select{flex:1;min-width:0;font-size:15px;font-weight:500}select{font-size:15px;color:var(--text);background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:5px 8px;min-height:44px;width:100%}.ovd-activity{margin:0;font-size:11px;color:var(--muted);display:flex;gap:5px;align-items:center;min-height:15px;line-height:1.3}.ovd-activity:before{content:'';width:6px;height:6px;background:var(--good);border-radius:50%;flex:none}.ovd-activity.busy:before{background:var(--accent);animation:pulse 1.4s infinite}
.ovd-settings{margin:4px 0 0;padding:6px;border:1px solid var(--line);border-radius:8px;background:var(--bg);display:grid;gap:4px;animation:reveal .18s ease-out}.ovd-settings label{display:block;color:var(--text);font-size:14px}.ovd-settings label:first-child{display:flex;align-items:center;gap:6px;min-height:44px}.ovd-settings label input{width:22px;height:22px;flex:none;accent-color:var(--accent);margin:0}.ovd-settings select{margin-top:2px}
.ovd-list{padding:0;display:grid;gap:0}article{min-width:0;border-bottom:1px solid var(--line);background:var(--card);padding:6px 8px 4px;display:grid;gap:2px;overflow:hidden}article.ovd-new{animation:cardIn .18s ease-out}.ovd-card-main{display:grid;grid-template-columns:minmax(0,1fr);gap:0;min-width:0}.ovd-card-main.ovd-media-row{grid-template-columns:clamp(90px,29vw,124px) minmax(0,1fr);gap:7px;align-items:start}.ovd-info{min-width:0;display:grid;gap:3px;padding:0;align-content:start}.ovd-info .ovd-actions{margin-top:0;min-width:0}.ovd-info .ovd-actions .primary{min-width:0;padding:5px 5px;white-space:nowrap}.ovd-info .ovd-actions .primary svg{width:15px;height:15px}.ovd-info .ovd-actions .ovd-icon{background:var(--soft)}.ovd-info .ovd-menu-items .ovd-action{font-size:12px;white-space:normal;text-align:left}.ovd-title{font-size:16px;line-height:1.25;font-weight:650;overflow-wrap:anywhere;letter-spacing:-.1px}.ovd-tags{display:flex;gap:2px 6px;flex-wrap:wrap;align-items:center;color:var(--muted);font-size:12px;line-height:1.25}.ovd-quality,.ovd-meta-inline,.ovd-link-full a{font-family:var(--mono)!important}.ovd-quality{font-size:11px;font-weight:650;padding:2px 5px;border-radius:4px;background:var(--soft);color:var(--muted)}.ovd-quality.known{background:var(--quality);color:var(--qtext)}.ovd-meta-inline{min-width:0;overflow-wrap:anywhere}
.ovd-thumb,.ovd-thumb.has-frame,.ovd-thumb[data-state=loading]:not(.has-frame){position:relative;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:2px;width:100%;height:auto;aspect-ratio:16/9;min-height:0;max-height:70px;overflow:hidden;padding:0;background:var(--soft);color:var(--muted);border-radius:7px}.ovd-thumb[data-state=loading]:not(.has-frame){background:linear-gradient(105deg,var(--soft) 15%,var(--hover) 50%,var(--soft) 85%);background-size:230% 100%;animation:shimmer 1.6s ease infinite}.ovd-thumb.has-frame{background:#101116;color:white}.ovd-frame{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;pointer-events:none;background:#101116;animation:frameIn .22s ease-out}.ovd-loading{opacity:.035;object-fit:contain}.ovd-play{width:25px;height:25px;display:grid;place-items:center;border-radius:50%;background:#0007;color:white;pointer-events:none;flex:none}.ovd-play svg{width:15px;height:15px}.ovd-thumb.has-frame .ovd-play{position:absolute;z-index:2;left:50%;top:50%;transform:translate(-50%,-50%);width:29px;height:29px;background:#11111995;border:1px solid #ffffff50;-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px)}.ovd-thumb-caption{font-size:10px;line-height:1.1;z-index:1;text-align:center;padding:0 2px}.ovd-thumb.has-frame .ovd-thumb-caption{display:none}.ovd-thumb.is-loading:not(.has-frame):after{content:'';position:absolute;right:5px;top:5px;width:10px;height:10px;border:2px solid var(--line);border-top-color:var(--accent);border-radius:50%;animation:spin .85s linear infinite;z-index:2}
.ovd-link-full{display:block;padding:0;margin:0;min-width:0}.ovd-link-full a{display:block;min-width:0;max-width:100%;font-size:11px;font-weight:400;line-height:1.2;letter-spacing:-.2px;overflow-wrap:anywhere;word-break:break-all;white-space:normal;margin:0;padding:0;color:var(--muted);text-decoration:none;user-select:text;-webkit-user-select:text}.ovd-link-full a:hover{text-decoration:underline}
.ovd-actions{display:flex;align-items:center;gap:4px;flex-wrap:wrap}.ovd-progress{flex:1;font-size:12px;font-variant-numeric:tabular-nums;line-height:1.2}.ovd-action{display:inline-flex;align-items:center;justify-content:center;gap:6px;border-radius:8px;padding:5px 10px;min-height:44px;font-size:14px;font-weight:600;line-height:1.2}.ovd-action.primary{background:var(--primary);color:var(--on);flex:1;box-shadow:inset 0 1px 0 #ffffff12}.ovd-action.primary:active{filter:brightness(.9)}.ovd-action.secondary{background:var(--soft);color:var(--text);flex:1}.ovd-menu{flex:none;position:relative}.ovd-menu summary{list-style:none;background:var(--soft);color:var(--muted);border-radius:8px;width:44px;height:44px;display:grid;place-items:center}.ovd-menu summary::-webkit-details-marker{display:none}.ovd-menu[open]{flex:1 0 100%}.ovd-menu[open] summary{margin-left:auto;background:var(--quality);color:var(--qtext)}.ovd-menu-items{display:grid;gap:3px;margin-top:3px;animation:reveal .18s ease-out}.ovd-menu-items button{justify-content:flex-start}.ovd-preview{display:grid;gap:3px}.ovd-preview-buffer{font-size:12px;color:var(--muted)}.ovd-message{background:var(--soft);border-radius:5px;padding:4px}.ovd-empty{display:grid;place-items:center;text-align:center;gap:6px;padding:20px 10px;color:var(--muted)}.ovd-empty strong{color:var(--text)}.ovd-empty p{max-width:260px;font-size:14px}.ovd-task{margin:3px;padding:5px;border:1px solid var(--line);border-radius:8px;background:var(--card);display:grid;gap:4px}.ovd-toast{position:sticky;bottom:4px;z-index:5;margin:4px;padding:7px 9px;border-radius:8px;background:var(--text);color:var(--card);font-size:13px;box-shadow:0 3px 15px #0003;animation:reveal .18s ease-out}.ovd-diagnostics{margin:0 8px 4px;color:var(--muted);font-size:11px}.ovd-diagnostics summary{padding:6px 0}.ovd-diagnostics small{font-size:11px}
@keyframes pulse{50%{opacity:.35}}@keyframes spin{to{transform:rotate(360deg)}}@keyframes shimmer{to{background-position:-230% 0}}@keyframes panelIn{from{opacity:0;transform:translateY(8px) scale(.99)}to{opacity:1;transform:none}}@keyframes floatIn{from{opacity:0;transform:scale(.95)}to{opacity:1;transform:none}}@keyframes cardIn{from{opacity:0;transform:translateY(3px)}to{opacity:1;transform:none}}@keyframes frameIn{from{opacity:.25}to{opacity:1}}@keyframes reveal{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}}@media(prefers-color-scheme:dark){:host{--bg:#17191e;--card:#17191e;--text:#f2f3f5;--muted:#a9b0bc;--line:#30343c;--soft:#262a33;--primary:#4659cb;--quality:#2b345c;--qtext:#c7d2ff;--accent:#99a9ff;--good:#68c49a;--shadow:0 12px 45px #0009,0 1px 5px #0005;--header:#17191e;--hover:#343a45}}@media(max-width:350px){.ovd-info .ovd-actions .primary svg{display:none}.ovd-info .ovd-actions{gap:2px}.ovd-info .ovd-actions .primary{font-size:14px}}@media(max-height:500px){header.settings-open{position:relative;max-height:none;overflow:visible}}
`));panel=el('section');panel.hidden=true;panel.setAttribute('aria-label','Загрузчик видео');const head=el('header'),headRow=el('div');headRow.className='ovd-head';const logo=el('div');logo.className='ovd-logo';logo.append(brandIcon(34));const title=el('div');title.className='ovd-heading';uiSummary=el('small','Поиск видео…');title.append(el('strong','Найденные видео'),uiSummary);headRow.append(logo,title,iconAction('Настройки','settings',()=>{uiSettings.hidden=!uiSettings.hidden;head.classList.toggle('settings-open',!uiSettings.hidden);head.querySelector('[aria-label="Настройки"]').setAttribute('aria-expanded',String(!uiSettings.hidden));}),iconAction('Закрыть','close',closePanel));const controls=el('div');controls.className='ovd-controls';uiFilter=el('select');uiFilter.setAttribute('aria-label','Фильтр качества');uiFilter.onchange=()=>{filter=uiFilter.value;render();scheduleAnalysis();};uiRefresh=iconAction('Повторить поиск','refresh',()=>{lastDeep=0;fullScan=true;attempts.clear();metadataChecks.clear();thumbFailures.clear();for(const t of thumbs.values())if(!cachedThumb(t.u))t.done=false;configCache.clear();manifestCache.clear();inspected.clear();seenResources.clear();scan();notice('Поиск обновлён');});controls.append(uiFilter,uiRefresh);uiActivity=el('div','Поиск…');uiActivity.className='ovd-activity';uiActivity.setAttribute('role','status');uiSettings=el('div');uiSettings.className='ovd-settings';uiSettings.hidden=true;const mode=el('label');const check=el('input');check.type='checkbox';try{onlyPlayer=localStorage.getItem('ovd-only-player-v08')!=='false';}catch{}check.checked=onlyPlayer;check.onchange=()=>{onlyPlayer=check.checked;try{localStorage.setItem('ovd-only-player-v08',String(onlyPlayer));}catch{}scheduleAnalysis();render();};mode.append(check,el('span','Только из плеера и его серий'));const powerSelect=el('select');for(const [v,t] of [['eco','Экономный · 1 поток'],['normal','Обычный · 4 потока'],['high','Быстрый · 8 потоков'],['turbo','Турбо · 12 потоков'],['extreme','Экстремальный · 16 потоков'],['adaptive','Адаптивный · до 8 потоков'],['max','Максимум · 16 потоков']]){const o=el('option',t);o.value=v;powerSelect.append(o);}powerSelect.value=power;powerSelect.onchange=()=>{power=powerSelect.value;try{localStorage.setItem('ovd-power-v084',power);}catch{}lastDeep=0;metadataChecks.clear();scan();pumpThumbs();};const powerLabel=el('label','Производительность');powerLabel.append(powerSelect);uiSettings.append(mode,powerLabel,action('Сбросить позицию кнопки','refresh',()=>{for(const k of ['left','top'])host.style.removeProperty(k);host.style.setProperty('right','12px','important');host.style.setProperty('bottom','calc(80px + env(safe-area-inset-bottom))','important');try{localStorage.removeItem('ovd-position-v08');}catch{}notice('Позиция сброшена');},'secondary'));head.append(headRow,controls,uiActivity,uiSettings);list=el('div');list.className='ovd-list';uiTask=el('div');uiTask.className='ovd-task';uiTask.hidden=true;status=el('small');const diag=el('details');diag.className='ovd-diagnostics';diag.append(el('summary','Диагностика поиска'),status,el('small','Версия 1.6.5'));uiToast=el('div');uiToast.className='ovd-toast';uiToast.hidden=true;uiToast.setAttribute('role','status');panel.append(head,uiTask,list,diag,uiToast);let fontRequested=false;const floating=btn('',()=>{if(!fontRequested){
 fontRequested=true;
 try{
   const url=api.runtime.getURL('fonts/JetBrainsMono-Regular.woff2');
   new FontFace('JetBrains Mono','url("'+url+'")').load().then(font=>document.fonts.add(font)).catch(()=>{});
 }catch{}
 }
 open=true;scheduleAnalysis();panel.hidden=false;floating.hidden=true;fullScan=true;scan();render();});uiFloat=floating;floating.id='float';floating.style.touchAction='none';let drag=null,moved=false;floating.addEventListener('pointerdown',e=>{drag={x:e.clientX,y:e.clientY,r:host.getBoundingClientRect()};moved=false;floating.setPointerCapture?.(e.pointerId);});floating.addEventListener('pointermove',e=>{if(!drag)return;if(Math.abs(e.clientX-drag.x)+Math.abs(e.clientY-drag.y)<8&&!moved)return;moved=true;const x=Math.max(4,Math.min(innerWidth-65,drag.r.left+e.clientX-drag.x));const y=Math.max(4,Math.min(innerHeight-65,drag.r.top+e.clientY-drag.y));host.style.setProperty('left',x+'px','important');host.style.setProperty('top',y+'px','important');host.style.setProperty('right','auto','important');host.style.setProperty('bottom','auto','important');});floating.addEventListener('pointerup',()=>{drag=null;if(moved)try{localStorage.setItem('ovd-position-v08',JSON.stringify({x:host.getBoundingClientRect().left,y:host.getBoundingClientRect().top}));}catch{}});floating.addEventListener('pointercancel',()=>{drag=null;});floating.addEventListener('click',e=>{if(moved){e.stopImmediatePropagation();moved=false;}},true); floating.setAttribute('aria-label','Найденные видео');count=el('span','0');floating.append(brandIcon(38),count);shadow.append(panel,floating);document.documentElement.append(host);try{const p=JSON.parse(localStorage.getItem('ovd-position-v08'));if(p&&Number.isFinite(p.x)&&Number.isFinite(p.y)){host.style.setProperty('left',Math.max(4,Math.min(innerWidth-72,p.x))+'px','important');host.style.setProperty('top',Math.max(4,Math.min(innerHeight-65,p.y))+'px','important');host.style.setProperty('right','auto','important');host.style.setProperty('bottom','auto','important');}}catch{} scan();}
ovdSwitch=(enabled,refresh)=>{
 if(refresh){if(enabled)render();return;}
 window.dispatchEvent(new Event(enabled?'ovd-enable':'ovd-disable'));
 if(enabled){watch();if(!host&&topFrame)mount();if(host&&!host.isConnected)document.documentElement.append(host);requestScan(true);return;}
 mutations.disconnect();open=false;
 if(panel)panel.hidden=true;
 if(uiFloat)uiFloat.hidden=false;
 for(const t of thumbs.values())t.cancel?.();
 for(const cancel of [...metadataActive.values()])cancel();
 for(const video of shadow?.querySelectorAll('video')||[])releaseVideo(video);
 host?.remove();
};
mount();
api.runtime.onMessage.addListener(m=>{
 if(!topFrame)return;
 if(m?.kind==='ovdFrame')acceptFrame(m);
});
})();

}
