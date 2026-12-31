// ==UserScript==
// @name Shikimori · CDNVideoHub без рекламных вставок
// @version 1.0.0
// @match https://shikimori.io/animes/*/watch*
// @match https://player.cdnvideohub.com/*
// @run-at document-start
// @grant none
// ==/UserScript==
(() => {
 'use strict';
 function playlist(url){
  try{
   const u=new URL(url,location.href);
   return u.hostname==='plapi.cdnvideohub.com'&&/^\/api\/v\d+\/player\/sv\/playlist\/?$/.test(u.pathname);
  }catch{return false}
 }
 function clean(data){
  if(!Array.isArray(data?.items))return data;
  for(const parent of [data,data.ads]){
   for(const config of [parent?.vast,parent?.yad]){
    if(!config)continue;
    for(const key of ['preroll','midroll','pauseroll','prerolls','midrolls','pauserolls']){
     if(key in config)config[key]=Array.isArray(config[key])?[]:null;
    }
   }
  }
  return data;
 }
 for(const key of ['response','responseText']){
  const proto=XMLHttpRequest.prototype,d=Object.getOwnPropertyDescriptor(proto,key);
  if(!d?.configurable||!d.get)continue;
  Object.defineProperty(proto,key,{...d,get(){
   const value=d.get.call(this);
   if(this.readyState!==4||!playlist(this.responseURL))return value;
   try{return typeof value==='string'?JSON.stringify(clean(JSON.parse(value))):clean(value)}catch{return value}
  }});
 }
 for(const key of ['json','text']){
  const original=Response.prototype[key];
  Response.prototype[key]=function(...args){
   const result=original.apply(this,args);
   if(!playlist(this.url))return result;
   return result.then(value=>{
    try{return key==='json'?clean(value):JSON.stringify(clean(JSON.parse(value)))}catch{return value}
   });
  };
 }
})();
