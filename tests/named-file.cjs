const pathUtil=require('node:path');
const mediaDir=require('node:fs').mkdtempSync(pathUtil.join(require('node:os').tmpdir(),'ovd-recovery-'));
process.on('exit',()=>require('node:fs').rmSync(mediaDir,{recursive:true,force:true}));
require('node:child_process').execFileSync(process.execPath,['tests/mux.cjs'],{stdio:'inherit',env:{...process.env,OVD_FIXTURE:mediaDir}});
require('node:child_process').execFileSync('ffmpeg',['-v','error','-y','-f','lavfi','-i','testsrc2=s=320x180:r=15:d=6','-f','lavfi','-i','sine=d=6','-c:v','libx264','-g','15','-c:a','aac','-f','dash','-seg_duration','1','demo.mpd'],{cwd:mediaDir});
const {firefox,webkit}=require('playwright');
const background=require('./file-stream.cjs');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 for(const engine of [firefox,webkit]){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',viewport:{width:390,height:844}});
  page.setDefaultTimeout(12000);
  const bytes=fs.readFileSync('demo-output/ep.webm');
  const media='https://media.example/s01e06/ep.webm';
  let calls=0;
  const deliver=background(async url=>{
   assert.equal(url,media);
   if(++calls===1)throw TypeError('Load failed');
   return new Response(bytes,{headers:{'content-type':'video/webm','content-disposition':'attachment; filename="ep.webm"'}});
  });
  await page.exposeFunction('deliverBlock',m=>deliver(m));
  await page.route('**/*',r=>{
   const url=r.request().url();
   if(url==='https://demo.example/')return r.fulfill({contentType:'text/html; charset=utf-8',body:'<!doctype html><meta charset="utf-8"><title>Горные маршруты</title><h1>Горные маршруты</h1><video title="Горные маршруты — Сезон 1 Серия 6" src="https://media.example/s01e06/ep.webm"></video>'});
   if(url===media&&r.request().resourceType()==='fetch')return r.abort('failed');
   if(url.endsWith('/ep.webm'))return r.fulfill({contentType:'video/webm',headers:{'content-disposition':'attachment; filename="ep.webm"'},body:bytes});
   return r.abort();
  });
  await page.addInitScript(()=>{
   globalThis.nativeCount=0;
   globalThis.browser={runtime:{getURL:n=>'https://demo.example/'+n,onMessage:{addListener(){}},sendMessage:async m=>{if(m.kind==='download')nativeCount++;
   if(m.kind==='fileBlock'||m.kind==='fileCancel')return window.deliverBlock(m);
   return null;}}};
   const old=Element.prototype.attachShadow;
   Element.prototype.attachShadow=function(o){return old.call(this,{...o,mode:'open'});};
   Object.defineProperty(navigator,'canShare',{value:({files})=>files[0] instanceof File});
   Object.defineProperty(navigator,'share',{value:async({files})=>{if(!globalThis.cancelled){globalThis.cancelled=true;throw new DOMException('Cancel','AbortError');}
   globalThis.shared=files[0];}});
  });
  await page.goto('https://demo.example/',{waitUntil:'domcontentloaded'});
  console.log(engine.name(),'test page title',await page.title(),await page.locator('h1').textContent());
  await page.addScriptTag({path:'ranges.js'});
  await page.addScriptTag({path:'content.js'});
  await page.locator('#float').click();
  await page.locator('article button.primary').first().click();
  await page.getByRole('button',{name:'Повторить с именем',exact:true}).click();
  await page.getByRole('button',{name:'В Файлы',exact:true}).click();
  await page.getByText('Сохранение отменено.',{exact:false}).waitFor();
  await page.getByRole('button',{name:'В Файлы',exact:true}).click();
  const result=await page.evaluate(async()=>({name:shared.name,type:shared.type,bytes:[...new Uint8Array(await shared.arrayBuffer())],nativeCount}));
  assert.match(result.name,/Горные маршруты.*серия 6.*\.webm$/i);
  assert.equal(result.type,'video/webm');
  assert.equal(result.nativeCount,0);
  assert.equal(calls,2);
  assert.deepEqual(Buffer.from(result.bytes),bytes);
  console.log(engine.name(),'Verified cross-origin failure, retry and unchanged named file:',result.name);
  await page.getByRole('button',{name:'В Файлы',exact:true}).click();
  assert.equal(calls,2);
  assert.equal(page.url(),'https://demo.example/');
  await page.locator('.ovd-menu summary').first().click();
  await page.getByRole('button',{name:'Освободить память'}).click();
  await page.unroute('**/*');
  await page.route('**/*',r=>r.request().url()===media?r.fulfill({contentType:'video/webm',headers:{'access-control-allow-origin':'https://demo.example','access-control-allow-credentials':'true'},body:bytes}):r.abort());
  await page.evaluate(()=>{
    const send=browser.runtime.sendMessage;
    browser.runtime.sendMessage=async m=>{
      if(m.kind==='runVideo'||m.kind==='videoStatus')return {running:true};
      if(m.kind==='dropVideo'){globalThis.stalledStopped=true;return true;}
      return send(m);
    };
  });
  const began=Date.now();
  await page.locator('article button.primary').first().click();
  await page.getByRole('button',{name:'В Файлы',exact:true}).click();
  assert.ok(await page.evaluate(()=>globalThis.stalledStopped));
  assert.ok(Date.now()-began<6000);
  console.log('Verified stalled background switch',engine.name(),Date.now()-began,'ms');
  assert.equal(calls,2);
  assert.equal(await page.evaluate(()=>nativeCount),0);
  // Simulate WebKit ignoring the download attribute and following the URL.
  await page.evaluate(()=>{
    HTMLAnchorElement.prototype.click=function(){
      const target=[...this.getRootNode().querySelectorAll('iframe')].find(f=>f.name===this.target);
      if(!target||!this.target||this.target.startsWith('_'))throw Error('Missing isolated target');
      target.srcdoc='<p>video</p>';
    };
  });
  await page.getByRole('button',{name:'Сохранить',exact:true}).click();
  await page.getByText('Браузер открыл видео',{exact:false}).waitFor();
  assert.equal(page.url(),'https://demo.example/');
  await page.getByRole('button',{name:'В Файлы',exact:true}).click();
  assert.equal(calls,2);
  console.log('Verified cancelled share, repeated save and isolated navigation',engine.name());
  // Switch discovery off and back on, then present split HLS as a single card.
  const hls=await browser.newPage();
  hls.setDefaultTimeout(10000);
  await hls.route('**/*',r=>r.request().url()==='https://demo.example/'?
    r.fulfill({contentType:'text/html',body:'<!doctype html><title>Fixture</title><video></video>'}):r.abort());
  await hls.goto('https://demo.example/');
  await hls.evaluate(()=>{
    globalThis.browser={runtime:{getURL:n=>'https://demo.example/'+n,sendMessage:async()=>null,onMessage:{addListener(){}}},
      storage:{local:{get:async()=>({enabled:true})},onChanged:{addListener(fn){globalThis.toggle=value=>fn({enabled:{newValue:value}},'local');}}}};
    const original=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(o){return original.call(this,{...o,mode:'open'});};
  });
  await hls.addScriptTag({path:'mux.js'});
  await hls.addScriptTag({path:'engine.js'});
  await hls.addScriptTag({path:'content.js'});
  await hls.locator('#float').waitFor();
  await hls.evaluate(()=>toggle(false));
  await hls.locator('#float').waitFor({state:'detached'});
  await hls.evaluate(()=>{
    toggle(true);
    function announce(name,manifest){
      dispatchEvent(new CustomEvent('ovd-media',{detail:JSON.stringify({url:'https://demo.example/1080p/dash01/'+name+'.m3u8',type:'application/vnd.apple.mpegurl',origin:'player',manifest})}));
    }
    announce('media_1','#EXTM3U\n#EXTINF:954,\na.ts\n#EXT-X-ENDLIST');
    announce('media_0','#EXTM3U\n#EXTINF:954,\nv.ts\n#EXT-X-ENDLIST');
    announce('master','#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",URI="media_1.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1829000,RESOLUTION=1920x1080,AUDIO="sound"\nmedia_0.m3u8');
  });
  await hls.locator('#float').click();
  await hls.getByText('Видео + звук',{exact:false}).first().waitFor();
  assert.equal(await hls.locator('article').count(),1);
  assert.match(await hls.locator('article').first().innerText(),/media_0/);
  console.log('Verified switch and HLS audio grouping',engine.name());
  await hls.route('**/dash01/*',r=>{
    const name=pathUtil.basename(new URL(r.request().url()).pathname);
    // The grouping-only manifests above deliberately have no media fixture.
    // Preview may probe them before the real download fetches the fMP4
    // manifests below. Model an actual HTTP failure instead of throwing
    // an unhandled ENOENT from Playwright's asynchronous route handler.
    if(name==='v.ts'||name==='a.ts')return r.fulfill({status:404,body:'Grouping-only fixture'});
    return r.fulfill({path:pathUtil.join(mediaDir,name)});
  });
  await hls.evaluate(()=>{
    browser.runtime.sendMessage=async m=>m.kind==='runVideo'?{error:'Fetch is aborted',network:true}:null;
    const original=window.fetch;
    globalThis.retries=0;
    window.fetch=(url,options)=>{
      if(String(url).endsWith('media_10.m4s')&&++globalThis.retries<=3)return Promise.reject(new DOMException('Fetch is aborted','AbortError'));
      return original.call(window,url,options);
    };
  });
  await hls.getByRole('button',{name:'Скачать с именем',exact:true}).click();
  const ready=hls.getByRole('button',{name:'Сохранить',exact:true});
  await ready.waitFor();
  assert.equal(await hls.evaluate(()=>globalThis.retries),4);
  const [file]=await Promise.all([hls.waitForEvent('download'),ready.click()]);
  const streams=JSON.parse(require('node:child_process').execFileSync('ffprobe',['-v','error','-show_streams','-of','json',await file.path()])).streams;
  assert.deepEqual(streams.map(s=>s.codec_type).sort(),['audio','video']);
  console.log('Verified aborted background, three interrupted audio requests and combined output',engine.name());
  // Synthetic DASH only. All requests are fulfilled from generated fixtures.
  const dp=await browser.newPage();
  dp.setDefaultTimeout(15000);
  await dp.route('**/*',r=>{
    const url=new URL(r.request().url());
    if(url.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Orion Stream</title><video></video>'});
    const f=pathUtil.join(mediaDir,pathUtil.basename(url.pathname));
    return fs.existsSync(f)&&f.endsWith('.m4s')?r.fulfill({path:f}):r.abort();
  });
  await dp.goto('https://demo.example/');
  await dp.evaluate(()=>{
    globalThis.browser={runtime:{getURL:n=>location.origin+'/'+n,onMessage:{addListener(){}},sendMessage:async()=>null}};
    const orig=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(o){return orig.call(this,{...o,mode:'open'});};
  });
  for(const path of ['mux.js','engine.js','content.js'])await dp.addScriptTag({path});
  const xml=fs.readFileSync(pathUtil.join(mediaDir,'demo.mpd'),'utf8');
  const results=await dp.evaluate(async text=>{
    const url='https://demo.example/?type=8&quality=auto';
    const parse=(xml,h)=>OVDEngine.dash(xml,url,h);
    const d=parse(text);
    const errors=[];
    for(const bad of [text.replace('type="static"','type="dynamic"'),text.replace('<Period ','<ContentProtection/><Period '),text.replace('r="5"','r="9999999"')]){
      try{parse(bad);}catch{errors.push(true);}
    }
    const list='<MPD><Period><AdaptationSet mimeType="video/mp4"><SegmentList><Initialization range="0-99"/><SegmentURL mediaRange="100-200"/></SegmentList><Representation height="720"><BaseURL>first.mp4</BaseURL></Representation><Representation height="480"><BaseURL>second.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>';
    const low=parse(list,480);
    const base=list.replace(/<SegmentList>.*?<\/SegmentList>/,'<SegmentBase indexRange="100-143"><Initialization range="0-99"/></SegmentBase>');
    const spans=[];
    await OVDEngine.assemble({dash:{url,text:base},width:1,read:async p=>{
      spans.push([p.range.start,p.range.end]);
      if(p.range.start===100){
        const index=new DataView(new ArrayBuffer(44));
        index.setUint32(0,44);index.setUint32(4,0x73696478);index.setUint16(30,1);index.setUint32(32,60);
        return {data:new Uint8Array(index.buffer)};
      }
      return {data:new Uint8Array([0,0,0,8,102,116,121,112])};
    }},new AbortController().signal,()=>{});
    dispatchEvent(new CustomEvent('ovd-media',{detail:JSON.stringify({url,type:'application/dash+xml',manifest:text,origin:'player'})}));
    return [d.video.parts.length,d.audio.parts.length,errors.length,low.video.parts[1].url,spans];
  },xml);
  assert.deepEqual(results,[7,8,3,'https://demo.example/second.mp4',[[100,143],[0,99],[144,203]]]);
  await dp.locator('#float').click();
  await dp.getByText('Видео + звук',{exact:false}).first().waitFor();
  await dp.locator('article .ovd-thumb').first().click();
  await dp.waitForFunction(()=>document.querySelector("html > div[style*='2147483647']").shadowRoot.querySelector('.ovd-preview video')?.src.startsWith('blob:'));
  await dp.getByRole('button',{name:'Закрыть просмотр'}).click();
  await dp.getByRole('button',{name:'Скачать с именем',exact:true}).click();
  const [dashFile]=await Promise.all([dp.waitForEvent('download'),dp.getByRole('button',{name:'Сохранить',exact:true}).click()]);
  const dashPath=await dashFile.path();
  const exec=require('node:child_process').execFileSync;
  const tracks=JSON.parse(exec('ffprobe',['-v','error','-show_streams','-of','json',dashPath])).streams;
  assert.deepEqual(tracks.map(x=>x.codec_type).sort(),['audio','video']);
  assert.ok(tracks.every(x=>Math.abs(Number(x.duration)-6)<.2));
  exec('ffmpeg',['-v','error','-xerror','-i',dashPath,'-f','null','-']);
  console.log('Verified DASH preview blob, index ranges, resolution and decoded MP4 with sound',engine.name());
  await dp.close();
  const yt=await browser.newPage();
  let probeRequests=0;
  await yt.route('**/*',r=>{
    if(r.request().url().endsWith('probe.js'))probeRequests++;
    return r.fulfill({contentType:'text/html',body:'<!doctype html><title>Player</title><video muted playsinline loop></video>'});
  });
  await yt.goto('https://www.youtube.com/watch?v=fixture');
  await yt.evaluate(()=>{
    globalThis.browser={runtime:{getURL:n=>location.origin+'/'+n,onMessage:{addListener(){}},sendMessage:async()=>null}};
    globalThis.refs=()=>[fetch,XMLHttpRequest.prototype.open,URL.createObjectURL,Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype,'src').set];
    globalThis.before=refs();
    Object.defineProperty(window,'MediaSource',{value:undefined,configurable:true});
  });
  await yt.addScriptTag({path:'content.js'});
  await yt.waitForSelector("html > div[style*='2147483647']",{state:'attached',timeout:6000});
  assert.equal(probeRequests,0);
  assert.ok(await yt.evaluate(()=>refs().every((fn,i)=>fn===before[i])));
  await yt.addScriptTag({path:'probe.js'});
  assert.ok(await yt.evaluate(()=>{
    const url=URL.createObjectURL(new Blob(['test'],{type:'video/webm'}));
    URL.revokeObjectURL(url);
    return refs().slice(2).every((fn,i)=>fn===before[i+2]);
  }));
  await yt.route('**/repeat.m3u8',r=>r.fulfill({contentType:'application/vnd.apple.mpegurl',body:'#EXTM3U\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST'}));
  const counts=await yt.evaluate(async()=>{
    const xhr=new XMLHttpRequest();
    let seen=0;
    window.addEventListener('ovd-media',e=>{if(JSON.parse(e.detail).manifest)seen++;});
    for(let i=0;i<20;i++){xhr.open('GET','/cancelled');xhr.abort();}
    const request=()=>new Promise((resolve,reject)=>{
      xhr.open('GET','/repeat.m3u8');
      xhr.onload=()=>resolve(xhr.responseText.startsWith('#EXTM3U'));
      xhr.onerror=()=>reject(Error('XHR failed'));xhr.send();
    });
    const first=await request();
    const before=seen;
    window.dispatchEvent(new Event('ovd-disable'));
    const second=await request();
    return [first,before,second,seen];
  });
  assert.deepEqual(counts,[true,1,true,1]);
  console.log('Verified reused XHR, native response and disabled probe',engine.name());
  console.log('Verified passive YouTube fixture and media APIs without MediaSource',engine.name());
 }finally{await browser.close();}
 }
})().catch(e=>{console.error(e);process.exit(1)});
