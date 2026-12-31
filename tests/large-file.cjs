const {firefox,webkit}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const total=200*1024*1024+17;
async function test(engine,remote){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({acceptDownloads:true});
  page.setDefaultTimeout(90000);
  page.on('pageerror',e=>console.warn(e));
  await page.route('**/*',r=>{
   const url=new URL(r.request().url());
   if(url.pathname==='/')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta charset="utf-8"><title>Горные маршруты</title><h1>Горные маршруты</h1><video preload="none" title="Горные маршруты — Сезон 1 Серия 6" src="/s01e06/ep.webm"></video>'});
   if(['/spool.html','/spool.js','/ranges.js'].includes(url.pathname))return r.fulfill({path:url.pathname.slice(1)});
   return r.abort();
  });
  await page.addInitScript(({size,remote})=>{
   globalThis.browser={runtime:{getURL:n=>'https://demo.example/'+n,onMessage:{addListener(){}},
    sendMessage:async m=>m.kind==='writerTicket'?'fixture':m.kind==='claimWriter'?{mediaURL:remote?'https://media.example/s01e06/ep.webm':''}:null}};
   const original=Element.prototype.attachShadow;
   Element.prototype.attachShadow=function(o){return original.call(this,{...o,mode:'open'});};
   const real=window.fetch;
   window.fetch=(url,options)=>{
    if(!String(url).endsWith('/ep.webm'))return real(url,options);
    if(options?.headers?.Range){
      if(!options.headers['If-Range'])return real(url,options);
      const [,start,end]=options.headers.Range.match(/bytes=(\d+)-(\d+)/).map(Number);
      globalThis.rangeCount=(globalThis.rangeCount||0)+1;
      const bytes=new Uint8Array(end-start+1);
      for(let i=0;i<bytes.length;i+=1048576)bytes.fill((start+i)/1048576,i,i+1048576);
      return Promise.resolve(new Response(bytes,{status:206,headers:{etag:'"video"','content-range':'bytes '+start+'-'+end+'/'+size}}));
    }
    if(remote&&window===top)return Promise.reject(new TypeError('Load failed'));
    let offset=0;
    return Promise.resolve(new Response(new ReadableStream({
     pull(controller){
      if(offset===size){controller.close();return;}
      const bytes=new Uint8Array(Math.min(size-offset,1024*1024));
      bytes.fill(offset/1048576);
      if(!offset)bytes.set([26,69,223,163]);
      offset+=bytes.length;
      controller.enqueue(bytes);
     }
    }),{headers:{'content-type':'video/webm','content-length':String(size),etag:'"video"','accept-ranges':'bytes'}}));
   };
  },{size:total,remote});
  await page.goto('https://demo.example/',{waitUntil:'domcontentloaded'});
  await page.addScriptTag({path:'ranges.js'});
  await page.addScriptTag({path:'content.js'});
  await page.locator('#float').click();
  await page.locator('article button.primary').first().click();
  const ready=page.getByRole('button',{name:'Сохранить',exact:true});
  await page.locator('.ovd-message').first().waitFor();
  console.log('Prepared',engine.name(),await page.locator('.ovd-message').first().innerText());
  await ready.waitFor({timeout:4000});
  const frame=page.frames().find(f=>f.url().endsWith('/spool.html'));
  if(remote)assert.ok(frame);
  assert.equal(await (remote?frame:page).evaluate(()=>globalThis.rangeCount),100);
  // In page-fetch mode a failed optional disk writer is disposed asynchronously.
  // Its frame can vanish here while the valid Blob fallback is already ready.
  // Storage mode is diagnostic; keep all byte, filename and range assertions.
  let storageMode='blob';
  if(frame){
   try{storageMode=await frame.evaluate(()=>!!navigator.storage?.getDirectory)?'disk':'blob';}
   catch(e){if(remote||!frame.isDetached())throw e;storageMode='unknown (optional frame detached)';}
  }
  const [download]=await Promise.all([page.waitForEvent('download'),ready.click()]);
  assert.match(download.suggestedFilename(),/Горные маршруты.*серия 6.*\.webm$/i);
  const path=await download.path();
  assert.equal(fs.statSync(path).size,total);
  let pos=0;
  for await(const data of fs.createReadStream(path,{highWaterMark:1048576})){
   const expected=Buffer.alloc(data.length,pos/1048576);
   if(!pos)expected.set([26,69,223,163]);
   assert.ok(data.equals(expected),'bytes at '+pos);
   pos+=data.length;
  }
  assert.equal(pos,total);
  assert.equal(page.url(),'https://demo.example/');
  console.log('Verified large named download',engine.name(),remote?'frame fetch':'page fetch',storageMode,pos,download.suggestedFilename());
 }finally{await browser.close();}
}
(async()=>{for(const engine of [firefox,webkit]){await test(engine,false);await test(engine,true);}})().catch(e=>{console.error(e);process.exit(1)});
