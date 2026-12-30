const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {randomBytes}=require('node:crypto');

function background(fetch){
 let listener;
 const browser={runtime:{onMessage:{addListener(fn){listener=fn;}}}};
 const ctx={browser,fetch,URL,AbortController,btoa,TextDecoder,TextEncoder,setTimeout,clearTimeout};
 vm.runInNewContext(fs.readFileSync('background.js','utf8'),ctx);
 return (msg,id=5)=>new Promise((resolve,reject)=>{
  if(!listener(msg,{tab:{id},frameId:0},resolve))reject(Error('Missing handler'));
 });
}
module.exports=background;

async function test(){
 const url='https://media.example/s01e06/ep.webm';
 const source=fs.readFileSync('content.js','utf8');
 const ctx={URL,AbortController,atob,crypto:globalThis.crypto,Blob,location:{origin:'https://demo.example'},
  AbortController,setTimeout,clearTimeout,fetch:async()=>{throw TypeError('Load failed');}};
 vm.runInNewContext(fs.readFileSync('ranges.js','utf8'),ctx);
 vm.runInNewContext(source.slice(source.indexOf('const namedChoice='),source.indexOf('async function download(u,k)'))+';this.get=namedRequest',ctx);
 for(const size of [599,384*1024,1200007]){
  let count=0;
  const bytes=randomBytes(size);
  ctx.send=background(async u=>{
   assert.equal(u,url);count++;
   return new Response(bytes,{headers:size===599?{}:{'content-length':String(size)}});
  });
  const result=await ctx.get(url,new AbortController().signal,()=>{});
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),bytes);
  assert.equal(count,1);
 }
 // A complete cross-origin stream, including a non-aligned final block.
 const total=200*1024*1024+17;
 const chunk=Buffer.alloc(512*1024,73);
 let sent=0;
 ctx.send=background(async()=>new Response(new ReadableStream({
  pull(controller){
   if(sent===total){controller.close();return;}
   const b=chunk.subarray(0,Math.min(chunk.length,total-sent));
   controller.enqueue(b);sent+=b.length;
  }
 }),{headers:{'content-length':String(total)}}));
 const large=await ctx.get(url,new AbortController().signal,()=>{});
 assert.equal(large.blob.size,total);
 assert.equal(await large.blob.slice(-17).text(),'I'.repeat(17));
 console.log('Verified background fallback bytes',large.blob.size);
 const msg={key:'abc',kind:'fileBlock',url,offset:0};
 for(const [total,reason] of [[192*1024*1024+1,/Неполный/],[800,/Неполный/]]){
  const send=background(async()=>new Response(randomBytes(300),{headers:{'content-length':String(total)}}));
  assert.match((await send(msg)).error,reason);
 }
 const send=background(async()=>new Response(randomBytes(500000)));
 const first=await send(msg);
 assert.equal(first.done,false);
 const next={...msg,offset:first.offset};
 assert.ok((await send(next,22)).error);
 await send({...msg,kind:'fileCancel'});
 assert.ok((await send(next)).error);
 ctx.send=background(async()=>new Response(null,{status:403}));
 await assert.rejects(ctx.get(url,new AbortController().signal,()=>{}),/403/);
 let active=0,peak=0;
 const doc=ctx.document=new EventTarget();
 doc.hidden=true;
 const ctl=new AbortController();
 let callsWhileHidden=0;
 ctx.send=async()=>{callsWhileHidden++;return 'ready';};
 const pending=ctx.jobMessage({kind:'videoStatus'},ctl.signal,500);
 await new Promise(r=>setTimeout(r,20));
 assert.equal(callsWhileHidden,0);
 doc.hidden=false;doc.dispatchEvent(new Event('visibilitychange'));
 assert.equal(await pending,'ready');
 doc.hidden=true;
 const blocked=ctx.foreground(ctl.signal);
 ctl.abort();await assert.rejects(blocked,/Отменено/);
 delete ctx.document;
 console.log('Verified hidden tab handoff and cancellation');
 ctx.OVDCore={ts:()=>true};
 ctx.segment=async i=>{
   peak=Math.max(peak,++active);
   await new Promise(resolve=>setTimeout(resolve,i%3===0?20:2));
   active--;return Uint8Array.of(i);
 };
 const written=[];
 await ctx.saveSegments({parts:[0,1,2,3,4,5,6],ext:'ts'},new AbortController().signal,{write:b=>written.push(b[0])},()=>{},3);
 assert.deepEqual(written,[0,1,2,3,4,5,6]);
 assert.equal(peak,3);
 console.log('Verified ordered HLS window',peak);
 console.log('Stream fallback, byte equality, limits, cancellation and tab isolation passed');
}
if(require.main===module)test().then(rangesTest).then(directStartup).catch(e=>{console.error(e);process.exit(1)});

// Exercise the actual HTTP client against a local, per-connection throttled server.
async function rangesTest(){
 require('../ranges.js');
 const http=require('node:http');
 const data=randomBytes(16*1024*1024+57);
 let active=0,peak=0,mode='',calls=0,parts=0,broken=0;
 const server=http.createServer((req,res)=>{
   active++;calls++;if(req.headers.range)parts++;peak=Math.max(parts,peak);
   let pos=0,end=data.length-1;
   const range=req.headers.range;
   if(range&&mode!=='ignore'){
     assert.equal(req.headers['if-range'],'"file"');
     [,pos,end]=range.match(/bytes=(\d+)-(\d+)/).map(Number);
     res.statusCode=206;
     res.setHeader('content-range','bytes '+pos+'-'+end+'/'+data.length);
   }
   res.setHeader('accept-ranges','bytes');
   res.setHeader('etag',mode==='weak'?'W/"file"':range&&mode==='changed'?'"other"':'"file"');
   res.setHeader('content-length',end-pos+1);
   res.flushHeaders();
   const timer=setInterval(()=>{
     const next=Math.min(end+1,pos+128*1024);
     if(mode==='retry'&&range&&pos===4*1048576+131072&&!broken){broken++;res.destroy();return;}
     res.write(data.subarray(pos,next));pos=next;
     if(pos>end){clearInterval(timer);res.end();}
   },4);
   res.on('close',()=>{active--;if(range)parts--;clearInterval(timer);});
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
   for(const test of ['single','turbo','retry','ignore','weak','changed','abort']){
     mode=test;peak=0;calls=0;
     const reports=[],out=[],ac=new AbortController(),start=Date.now();
     const run=globalThis.ovdTransfer('http://127.0.0.1:'+server.address().port,'include',ac.signal,test==='single'?1:4,
       b=>out.push(b),(n,total,width)=>{reports.push(n);if(test==='abort'&&width>1)ac.abort();});
     if(test==='abort')await assert.rejects(run);
     else{
       assert.equal(await run,data.length);
       assert.ok(Buffer.concat(out).equals(data));
     }
     console.log(test,Date.now()-start,'ms, peak ranges',peak,'requests',calls);
     if(test==='turbo'||test==='retry'){
       assert.deepEqual(reports,[...reports].sort((a,b)=>a-b));
       assert.equal(reports.at(-1),data.length);
       assert.ok(reports.some(n=>n>0&&n<data.length&&n%2097152));
     }
     if(test==='turbo')assert.equal(peak,4);
     if(test==='retry'){assert.equal(broken,1);assert.equal(calls,10);}
     if(['single','weak'].includes(test))assert.equal(calls,1);
     if(['changed','ignore'].includes(test))assert.equal(calls,2);
     await new Promise(r=>setTimeout(r,60));
     assert.equal(active,0);
   }
 }finally{server.closeAllConnections();server.close();}
}
async function directStartup(){
 const saved=global.fetch;
 const data=randomBytes(28*1048576+271);
 const chunk=2097152;
 const url='https://media.example/ep.webm';
 for(const mode of ['background','cors','changed','small']){
   let active=0,peak=0,calls=0;
   const source=mode==='small'?data.subarray(0,821):data;
   global.fetch=async (u,opts)=>{
     const range=opts.headers?.Range;
     if(!calls&&mode!=='cors')assert.equal(range,'bytes=0-2097151');
     calls++;
     const headers={'accept-ranges':'bytes','last-modified':'Fri, 23 Oct 2026 09:37:38 GMT'};
     if(mode!=='cors')headers.etag='"file"';
     let start=0,end=source.length-1;
     if(range){
       [,start,end]=range.match(/bytes=(\d+)-(\d+)/).map(Number);
       end=Math.min(end,source.length-1);
       headers['content-range']='bytes '+start+'-'+end+'/'+source.length;
       if(start&&mode==='changed')headers.etag='"changed"';
       if(start&&mode!=='cors')assert.equal(opts.headers['If-Range'],'"file"');
       if(mode==='cors')assert.equal(Object.keys(opts.headers).length,1);
     }
     active++;peak=Math.max(active,peak);
     await new Promise(r=>setTimeout(r,10));active--;
     headers['content-length']=String(end-start+1);
     const response=new Response(source.subarray(start,end+1),{status:range?206:200,headers});
     if(mode==='cors')Object.defineProperty(response,'type',{value:'cors'});
     return response;
   };
   const parts=[];
   const run=ovdTransfer(url,'omit',new AbortController().signal,12,b=>parts.push(b),()=>{},mode!=='cors');
   if(mode==='changed')await assert.rejects(run,/диапазон/);
   else{
     assert.equal(await run,source.length);
     assert.ok(Buffer.concat(parts).equals(source));
     if(mode!=='small')assert.ok(peak>=10);
     assert.equal(calls,Math.ceil(source.length/chunk));
   }
   console.log('Verified direct startup',mode,peak,calls);
 }
 global.fetch=saved;
}
