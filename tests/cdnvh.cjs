const assert=require('node:assert/strict');
const {firefox,webkit}=require('playwright');
(async()=>{
 for(const engine of [firefox,webkit]){
  const browser=await engine.launch();
  try{
   const page=await browser.newPage();
   const packets=[];
   await page.exposeFunction('relay',m=>{if(m.kind==='frameMedia')packets.push(m.data)});
   await page.addInitScript(()=>{globalThis.browser={runtime:{getURL:n=>'https://shikimori.io/'+n,onMessage:{addListener(){}},sendMessage:m=>window.relay(m)}}});
   await page.route('**/*',r=>r.fulfill({contentType:'text/html',body:r.request().url().includes('shikimori.io/animes')?'<iframe src="https://player.cdnvideohub.com/frame/"></iframe>':'<body></body>'}));
   await page.goto('https://shikimori.io/animes/59130/watch');
   const frame=page.frames()[1];
   for(const path of ['ranges.js','content.js'])await frame.evaluate(require('node:fs').readFileSync(path,'utf8'));
   await page.evaluate(()=>frames[0].postMessage({type:'videoData',payload:JSON.stringify({season:'1',episode:'3',sources:{mpegHighUrl:'https://videos.example/get?id=1',hlsUrl:'https://videos.example/get?id=2',dashUrl:'https://videos.example/get?id=3',poster:'https://videos.example/skip',mpegLowUrl:'javascript:void(0)'}})},'*'));
   await page.waitForTimeout(500);
   const seen=new Map(packets.map(p=>[p.url,p]));
   assert.equal(seen.size,3);
   assert.equal(seen.get('https://videos.example/get?id=1').details.height,720);
   assert.match(seen.get('https://videos.example/get?id=2').type,/mpegurl/);
   assert.match(seen.get('https://videos.example/get?id=3').type,/dash/);
   assert([...seen.values()].every(p=>p.origin==='player'));
   console.log(engine.name(),'CDNVideoHub frame passed');
  }finally{await browser.close()}
 }
})().catch(e=>{console.error(e);process.exitCode=1});
