(()=>{'use strict';let active=true;window.addEventListener('ovd-disable',()=>active=false);window.addEventListener('ovd-enable',()=>active=true);const emit=d=>{if(!active)return;try{window.dispatchEvent(new CustomEvent('ovd-media',{detail:JSON.stringify(d)}));}catch{}};const url=(u,type='',force=false,origin='general')=>{try{emit({url:new URL(u,location.href).href,type,force,origin});}catch{}};const playerMedia=t=>/mpegurl|dash\+xml|^video\/(mp4|webm|quicktime)/i.test(t);const hasPlayer=()=>!!document.querySelector('video,video-js,.jwplayer,.plyr,[data-player]');function manifest(u,t,text){if(!active)return;if(typeof text==='string'&&text.length<=2097152&&(/^\s*#EXTM3U/.test(text)||/<MPD[\s>]/i.test(text)))emit({url:u,type:/^\s*#EXTM3U/.test(text)?'application/vnd.apple.mpegurl':'application/dash+xml',manifest:text,origin:hasPlayer()?'network':'general'});}function response(u,t){url(u,t,false,playerMedia(t)&&hasPlayer()?'network':'general');}const configSeen=new Map();function config(v,player=false){if(!active)return;try{const s=typeof v==='string'?v:JSON.stringify(v);if(!s||s.length>=1000000)return;const key=(player?'p:':'g:')+s;if(Date.now()-(configSeen.get(key)||0)<3000)return;if(configSeen.size>=32)configSeen.delete(configSeen.keys().next().value);configSeen.set(key,Date.now());emit({config:s,player});}catch{}}async function readText(r,limit){if(Number(r.headers.get('content-length')||0)>limit)return '';const copy=r.clone();const rd=copy.body?.getReader?.();if(!rd){const text=await copy.text();return text.length<=limit?text:'';}let n=0,s='',d=new TextDecoder();try{for(;;){const {done,value}=await rd.read();if(done)return s+d.decode();n+=value.length;if(n>limit)return '';s+=d.decode(value,{stream:true});}}finally{void rd.cancel().catch(()=>{});}}const f=window.fetch;if(f)try{window.fetch=function(...a){const result=f.apply(this,a);if(!active)return result;result.then(r=>{if(!active)return;const t=r.headers.get('content-type')||'';response(r.url,t);if(/mpegurl|dash\+xml/i.test(t)||/\.(m3u8|mpd)(?:$|\?)/i.test(r.url))readText(r,2097152).then(x=>manifest(r.url,t,x)).catch(()=>{});else if(/json/i.test(t)&&Number(r.headers.get('content-length')||0)<1000000)readText(r,1000000).then(x=>config(x)).catch(()=>{});}).catch(()=>{});return result;};}catch{}
// Players can reopen an XHR without firing load or even loadend for the previous request.
// Keep one pair of listeners per object. Never touch responseType, body or player handlers.
const watched=new WeakSet();
function inspectHeaders(){
 if(!active||this.readyState!==2)return;
 try{response(this.responseURL,this.getResponseHeader('content-type')||'');}catch{}
}
function inspectLoad(){
 if(!active)return;
 try{
   const t=this.getResponseHeader('content-type')||'';
   response(this.responseURL,t);
   if(/mpegurl|dash\+xml/i.test(t)||/\.(m3u8|mpd)(?:$|\?)/i.test(this.responseURL)){
     if(this.responseType===''||this.responseType==='text')manifest(this.responseURL,t,this.responseText);
   }else if(/json/i.test(t)){
     if(this.responseType==='json')config(this.response);
     else if(this.responseType===''||this.responseType==='text')config(this.responseText);
   }
 }catch{}
}
const open=XMLHttpRequest.prototype.open;
try{
 XMLHttpRequest.prototype.open=function(...args){
   if(active&&!watched.has(this)){
     try{
       this.addEventListener('readystatechange',inspectHeaders);
       this.addEventListener('load',inspectLoad);
       watched.add(this);
     }catch{}
   }
   return open.apply(this,args);
 };
}catch{}
try{new PerformanceObserver(l=>l.getEntries().forEach(e=>url(e.name,'',false,e.initiatorType==='video'?'network':'general'))).observe({type:'resource',buffered:true});}catch{};
const hooked=new WeakSet();function attachHls(p){if(!p||typeof p.on!=='function'||hooked.has(p))return;hooked.add(p);const cb=()=>{try{const sources=(p.levels||[]).flatMap(l=>[l.url].flat().filter(u=>typeof u==='string').map(file=>({file,height:l.height,bitrate:l.bitrate,type:'application/vnd.apple.mpegurl'})));if(sources.length)config({sources},true);}catch{}};try{p.on(window.Hls?.Events?.MANIFEST_PARSED||'hlsManifestParsed',cb);cb();}catch{}}function configs(){if(!active)return;for(const k of ['shakaPlayer','dashPlayer','dashjsPlayer','mediaPlayer'])try{const p=window[k];const u=p?.getAssetUri?.()||p?.getSource?.();if(typeof u==='string'&&/^(https?:|\/)/i.test(u))config({manifestUrl:u},true);}catch{}for(const k of ['hls','hlsPlayer','hlsInstance','playerHls'])try{attachHls(window[k]);}catch{}for(const k of ['__INITIAL_STATE__','__NEXT_DATA__','__NUXT__','__PLAYER_CONFIG__','playerConfig','videoConfig','flashvars','playerVars']){try{const v=window[k];if(v&&typeof v==='object')config(v,/player|videoConfig|flashvars/i.test(k));}catch{}}
try{for(const p of Object.values(window.videojs?.getPlayers?.()||{}).slice(0,20)){const sources=[...(p.currentSources?.()||[]),...(p.options_?.sources||[])];config({sources,title:p.options_?.title,poster:p.poster?.()},true);try{const items=typeof p.playlist==='function'?p.playlist():null;if(Array.isArray(items)&&items.length)config({playlist:items},true);}catch{}}}catch{}
try{if(typeof window.jwplayer==='function')for(let i=0;i<8;i++){const p=window.jwplayer(i);if(!p?.getPlaylist)break;const items=p.getPlaylist();if(items)config({playlist:items},true);}}catch{}
try{for(const e of document.querySelectorAll('video')){const p=e.plyr;if(p?.source)config(p.source,true);attachHls(e.hls);attachHls(p?.hls);}}catch{}}
document.addEventListener('DOMContentLoaded',configs);window.addEventListener('ovd-scan',configs);setTimeout(configs,500);setTimeout(configs,2000);setTimeout(configs,6000);window.dispatchEvent(new Event('ovd-ready'));})();
