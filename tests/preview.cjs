const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const vm=require('node:vm');
const {execFileSync}=require('node:child_process');
const {firefox,webkit}=require('playwright');
const source=fs.readFileSync('content.js','utf8');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ovd-preview-'));
const input=path.join(dir,'source.mp4'),front=path.join(dir,'fast.mp4');
execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=640x360:r=15:d=12','-c:v','libx264','-threads','2','-g','15','-pix_fmt','yuv420p',input]);
execFileSync('ffmpeg',['-v','error','-i',input,'-c','copy','-movflags','+faststart',front]);
const context=vm.createContext({Blob,Uint8Array,DataView});
vm.runInContext(source.slice(0,source.indexOf('let preferNative=false'))+';globalThis.fast=OVD_FAST;',context);
async function verifySample(file){
 const bytes=fs.readFileSync(file);
 let transferred=0;
 const clip=await context.fast.thumbnail(async(start,end)=>{
   const b=bytes.subarray(start,Math.min(end+1,bytes.length));
   transferred+=b.length;
   return {start,total:bytes.length,bytes:new Uint8Array(b)};
 });
 assert(transferred<bytes.length,'must not download whole file');
 const dst=path.join(dir,'frame.mp4');
 fs.writeFileSync(dst,Buffer.from(await clip.arrayBuffer()));
 const result=JSON.parse(execFileSync('ffprobe',['-v','error','-show_streams','-of','json',dst],{encoding:'utf8'}));
 assert.equal(result.streams.length,1);
 assert.equal(result.streams[0].codec_name,'h264');
 assert.equal(result.streams[0].width,640);
 assert.equal(result.streams[0].height,360);
 execFileSync('ffmpeg',['-v','error','-i',dst,'-frames:v','1','-f','null','-']);
 console.log('Verified bounded MP4 sync sample',path.basename(file),transferred,bytes.length);
}
async function browserTest(engine){
 const browser=await engine.launch();
 try{
  const page=await browser.newPage({viewport:{width:390,height:844},isMobile:engine===webkit,hasTouch:true});
  page.setDefaultTimeout(35000);
  const bytes=fs.readFileSync(input);
  const media='https://media.example/?id=123&sig=fixture';
  let transferred=0,requests=0;
  await page.exposeFunction('getRange',({url,range:{start,end}})=>{
    assert.equal(url,media);
    const b=bytes.subarray(start,Math.min(end+1,bytes.length));
    transferred+=b.length;requests++;
    return {base64:b.toString('base64'),total:bytes.length};
  });
  await page.route('**/*',r=>r.request().url()==='https://demo.example/'?
    r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><title>Fixture</title><h1>Fixture</h1>'}):r.abort());
  await page.addInitScript(()=>{
    globalThis.browser={runtime:{getURL:n=>'https://demo.example/'+n,sendMessage:m=>m.kind==='metadataRange'?getRange(m):Promise.resolve(null),onMessage:{addListener:fn=>{globalThis.receive=fn;}}}};
    const original=Element.prototype.attachShadow;
    Element.prototype.attachShadow=function(o){return original.call(this,{...o,mode:'open'});};
  });
  await page.goto('https://demo.example/');
  await page.addScriptTag({path:'ranges.js'});
  await page.addScriptTag({path:'mux.js'});
  await page.addScriptTag({path:'engine.js'});
  await page.addScriptTag({path:'content.js'});
  await page.locator('#float').waitFor();
  await page.evaluate(media=>receive({kind:'ovdFrame',frameUrl:'https://player.example/episode/2',data:{ovd:1,url:media,type:'video/mp4',force:true,origin:'player',details:{height:360,width:640,duration:12},name:'Fixture',titleFacts:[{episode:2,season:1,rank:9}]}}),media);
  await page.locator('#float').click();
  try{await page.locator('.ovd-thumb[data-state=ready] canvas').waitFor();}catch(e){console.error(engine.name(),'thumbnail failure',await page.locator('.ovd-thumb').evaluateAll(nodes=>nodes.map(n=>({state:n.dataset.state,html:n.innerHTML.slice(0,250),video:[...n.querySelectorAll('video')].map(v=>({ready:v.readyState,network:v.networkState,paused:v.paused,time:v.currentTime,duration:v.duration,width:v.videoWidth,error:v.error?.message,blob:v.src.startsWith('blob:')}))}))),{requests,transferred});throw e;}
  const stats=await page.locator('.ovd-thumb canvas').evaluate(c=>{
   const d=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
   let min=255,max=0,opaque=0;
   for(let i=0;i<d.length;i+=4){min=Math.min(min,d[i],d[i+1],d[i+2]);max=Math.max(max,d[i],d[i+1],d[i+2]);if(d[i+3])opaque++;}
   return {min,max,opaque,width:c.width};
  });
  assert(stats.width>0&&stats.max-stats.min>40&&stats.opaque>100,'decoded pixels, not placeholder');
  assert.match(await page.locator('article').first().innerText(),/0:12|00:12|12 с/);
  assert(requests>0&&transferred<bytes.length);
  console.log(engine.name(),'Verified actual decoded thumbnail for extensionless cross-origin media',stats,transferred);
  await page.locator('.ovd-menu summary').first().click();
  await page.getByRole('button',{name:'Обновить кадр'}).click();
  await page.locator('.ovd-thumb[data-state=ready] canvas').waitFor();
 }finally{await browser.close();}
}
(async()=>{try{await verifySample(input);await verifySample(front);for(const engine of [firefox,webkit])await browserTest(engine);}finally{fs.rmSync(dir,{recursive:true,force:true});}})().catch(e=>{console.error(e);process.exitCode=1;});
