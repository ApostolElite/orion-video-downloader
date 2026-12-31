(() => {
'use strict';
// An unavailable optional module must not interrupt the video downloader.
if(!globalThis.OVDScripts)return;
const {storage,matches}=globalThis.OVDScripts;
function exec(s){
 const node=document.createElement('script');
 node.textContent=OVDScripts.program(s);
 document.documentElement.append(node);node.remove();
}
Promise.resolve().then(()=>storage('get','ovdUserscripts')).then(({ovdUserscripts=[]})=>{
 for(const s of ovdUserscripts){
  if(!s.enabled||!matches(s.meta,location.href,window!==top))continue;
  const run=()=>{try{exec(s)}catch(e){console.warn(s.meta.name,e)}};
  if(s.meta.when==='document-start'){
   if(document.documentElement)run();
   else {const ob=new MutationObserver(()=>{if(document.documentElement){ob.disconnect();run()}});ob.observe(document,{childList:true})}
  }else if(s.meta.when==='document-idle'&&document.readyState!=='complete')window.addEventListener('load',run,{once:true});
  else if(document.readyState==='loading')document.addEventListener('DOMContentLoaded',run,{once:true});
  else run();
 }
}).catch(console.warn);
})();
