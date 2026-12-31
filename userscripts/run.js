(() => {
'use strict';
const {storage,matches}=OVDScripts;
function exec(s){
 const node=document.createElement('script');
 const data=JSON.stringify({resources:s.resources,meta:s.meta});
 node.textContent=`(function(){
 const {resources,meta}=${data};
 const unsafeWindow=window,GM_info={script:{...meta,matches:meta.sites}},GM_getResourceText=k=>resources[k],
 GM_getResourceURL=k=>'data:text/plain;charset=utf-8,'+encodeURIComponent(resources[k]),
 GM_addStyle=css=>{const el=document.createElement('style');el.textContent=css;(document.head||document.documentElement).append(el);return el},
 GM={info:GM_info,addStyle:GM_addStyle,getResourceText:async k=>resources[k],getResourceUrl:async k=>GM_getResourceURL(k)};
 ${s.libs.join('\n;\n')}
 ;(function(){
 ${s.code}
 }).call(window)
 }).call(window)`;
 document.documentElement.append(node);node.remove();
}
storage('get','ovdUserscripts').then(({ovdUserscripts=[]})=>{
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
