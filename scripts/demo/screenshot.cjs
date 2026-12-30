const {firefox}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
(async()=>{
 const browser=await firefox.launch({headless:true});
 const context=await browser.newContext({viewport:{width:390,height:844},deviceScaleFactor:1,colorScheme:'dark',reducedMotion:'reduce'});
 const page=await context.newPage();
 page.on('pageerror',e=>console.log('pageerror',e.message));
 const urls=[1080,1080,720,1080].map((h,i)=>'https://demo.example/media/mountain-trails-s01e0'+(i+1)+'-'+h+'p.mp4');
 const title='Горные маршруты';
 const markup=`<!doctype html><html lang="ru"><meta charset="utf-8"><title>${title}</title><style>body{margin:0;background:#252730;color:#d0d5df;font:16px system-ui}header{padding:18px 16px 8px}small{color:#919aa8}main{padding:0 16px}video{display:none}video:first-child{display:block;width:100%;border-radius:8px;max-height:160px}h1{font-size:21px;margin:6px 0}</style><header><small>ДЕМОНСТРАЦИОННАЯ СТРАНИЦА</small><h1>${title}</h1></header><main>${urls.map((u,i)=>`<video preload="metadata" title="${title} — Сезон 1 Серия ${i+1}" src="${u}" poster="https://demo.example/poster${i+1}.png"></video>`).join('')}</main></html>`;
 await page.route('**/*',async r=>{
  const u=r.request().url();
  if(u==='https://demo.example/')return r.fulfill({contentType:'text/html; charset=utf-8',body:markup});
  if(u==='https://demo.example/probe.js')return r.fulfill({contentType:'application/javascript',body:fs.readFileSync('probe.js')});
  if(u.endsWith('.woff2'))return r.fulfill({contentType:'font/woff2',body:fs.readFileSync('fonts/JetBrainsMono-Regular.woff2')});
  if(u.endsWith('/icons/96.png'))return r.fulfill({contentType:'image/png',body:fs.readFileSync('icons/96.png')});
  const i=urls.indexOf(u);
  if(i>=0){const data=fs.readFileSync('demo-output/ep'+(i+1)+'.mp4'),range=r.request().headers().range;let start=0,end=data.length-1;
   if(range){const m=/bytes=(\d+)-(\d*)/.exec(range);if(m){start=+m[1];end=m[2]?Math.min(+m[2],end):end;}return r.fulfill({status:206,headers:{'content-type':'video/mp4','accept-ranges':'bytes','content-range':`bytes ${start}-${end}/${data.length}`,'access-control-allow-origin':'*'},body:data.subarray(start,end+1)});}
   return r.fulfill({contentType:'video/mp4',headers:{'accept-ranges':'bytes','access-control-allow-origin':'*'},body:data});}
  const p=/^https:\/\/demo\.example\/poster(\d)\.png$/.exec(u);if(p)return r.fulfill({contentType:'image/png',body:fs.readFileSync('demo-output/poster'+p[1]+'.png')});
  return r.abort();
 });
 await page.addInitScript(()=>{globalThis.browser={runtime:{getURL:n=>'https://demo.example/'+n,sendMessage:async m=>{if(m.kind==='download'){(globalThis.testDownloads??=[]).push(m);return {id:globalThis.testDownloads.length};}return null;},onMessage:{addListener(){}}}};const old=Element.prototype.attachShadow;Element.prototype.attachShadow=function(o){return old.call(this,{...o,mode:'open'});};});
 await page.goto('https://demo.example/');
 await page.addScriptTag({path:'ranges.js'});
 await page.addScriptTag({path:'content.js'});
 await page.locator('#float').waitFor();
 await page.waitForFunction(()=>[...document.querySelectorAll('div')].some(x=>x.shadowRoot?.querySelector('#float img')?.naturalWidth===96));
 await page.locator('#float').click();
 assert.equal(await page.locator('.ovd-logo img').evaluate(img=>img.naturalWidth),96);
 await page.waitForFunction(()=>document.querySelectorAll('div').length>0 && [...document.querySelectorAll('div')].some(x=>x.shadowRoot?.querySelectorAll('article').length===4),{},{timeout:20000});
 await page.waitForTimeout(3000);
 console.log(await page.locator('article').count(),await page.locator('.ovd-title').allTextContents(),await page.locator('.ovd-quality').allTextContents());
 await page.locator('section[aria-label="Загрузчик видео"]').screenshot({path:'demo-output/interface-demo.png',animations:'disabled'});
 const titles=await page.locator('.ovd-title').allTextContents();
 for(let i=0;i<4;i++)assert.match(titles[i],new RegExp('серия\\s+'+(i+1),'i'));
 const cards=page.locator('article');
 for(let i=0;i<4;i++){
   await cards.nth(i).getByRole('button',{name:'Скачать с именем',exact:true}).click();
   const ready=cards.nth(i).getByRole('button',{name:'Сохранить',exact:true});
   await ready.waitFor();
   const event=page.waitForEvent('download');
   await ready.click();
   const download=await event;
   assert.equal(download.suggestedFilename(),'Горные маршруты — Сезон 1, серия '+(i+1)+' - '+[1080,1080,720,1080][i]+'p.mp4');
   assert.deepEqual(fs.readFileSync(await download.path()),fs.readFileSync('demo-output/ep'+(i+1)+'.mp4'));
   await cards.nth(i).locator('.ovd-menu summary').click();
   await cards.nth(i).getByRole('button',{name:'Освободить память'}).click();
 }
 assert.equal(await page.evaluate(()=>globalThis.testDownloads?.length||0),0);
 console.log('Verified four saved videos with exact episode filenames and original contents');
 await browser.close();
})().catch(e=>{console.error(e);process.exit(1)});
