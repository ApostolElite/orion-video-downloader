const {firefox}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const browser=await firefox.launch();
 try{
  const page=await browser.newPage({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',viewport:{width:390,height:844}});
  page.setDefaultTimeout(12000);
  const bytes=fs.readFileSync('demo-output/ep.webm');
  await page.route('**/*',r=>{
   const url=r.request().url();
   if(url==='https://demo.example/')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><title>Горные маршруты</title><h1>Горные маршруты</h1><video title="Горные маршруты — Сезон 1 Серия 6" src="/s01e06/ep.webm"></video>'});
   if(url.endsWith('/ep.webm'))return r.fulfill({contentType:'video/webm',headers:{'content-disposition':'attachment; filename="ep.webm"'},body:bytes});
   return r.abort();
  });
  await page.addInitScript(()=>{
   globalThis.nativeCount=0;
   globalThis.browser={runtime:{getURL:n=>'https://demo.example/'+n,onMessage:{addListener(){}},sendMessage:async m=>{if(m.kind==='download')nativeCount++;return null;}}};
   const old=Element.prototype.attachShadow;
   Element.prototype.attachShadow=function(o){return old.call(this,{...o,mode:'open'});};
   Object.defineProperty(navigator,'canShare',{value:({files})=>files[0] instanceof File});
   Object.defineProperty(navigator,'share',{value:async({files})=>{globalThis.shared=files[0];}});
  });
  await page.goto('https://demo.example/');
  await page.addScriptTag({path:'content.js'});
  await page.locator('#float').click();
  await page.locator('article button.primary').first().click();
  await page.getByRole('button',{name:'В Файлы',exact:true}).click();
  const result=await page.evaluate(async()=>({name:shared.name,type:shared.type,bytes:[...new Uint8Array(await shared.arrayBuffer())],nativeCount}));
  assert.match(result.name,/Горные маршруты.*серия 6.*\.webm$/i);
  assert.equal(result.type,'video/webm');
  assert.equal(result.nativeCount,0);
  assert.deepEqual(Buffer.from(result.bytes),bytes);
  console.log('Verified named file and unchanged content:',result.name);
 }catch(e){throw e;}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1)});
