const fs=require('fs');const {execFileSync:run}=require('node:child_process');const assert=require('node:assert/strict');
const path=require('node:path');
const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'orion-'));
let listener;
global.browser={runtime:{onMessage:{addListener(fn){listener=fn;}}}};
for(const name of ['background','mux','engine','ranges'])require(path.resolve(name+'.js'));
const request=(kind,id=8)=>new Promise(resolve=>listener({kind,key:'job',hls:true,width:12,url:'https://demo.example/master.m3u8'},{tab:{id},frameId:0},resolve));
async function check(format){
 const mp4=format==='fmp4';
 run('ffmpeg',['-loglevel','error','-f','lavfi','-i','testsrc2=s=160x90:r=15:d=12','-f','lavfi','-i','sine=d=12','-map','0:v','-map','1:a','-c:v','libx264','-g','15','-c:a','aac','-f','hls','-hls_list_size','0','-hls_segment_type',format,'-hls_time','1','-var_stream_map','v:0,agroup:sound a:0,agroup:sound,default:yes','-master_pl_name','master.m3u8','media_%v.m3u8'],{cwd:dir});
 if(mp4&&process.env.OVD_FIXTURE){
   for(const name of fs.readdirSync(dir))if(/\.(mp4|m4s|m3u8)$/.test(name))fs.copyFileSync(path.join(dir,name),path.join(process.env.OVD_FIXTURE,name));
 }
 let active=0,peak=0;
 global.fetch=async u=>{
   active++;peak=Math.max(active,peak);
   await new Promise(r=>setTimeout(r,u.endsWith('1.m4s')?40:10));active--;
   return new Response(fs.readFileSync(path.join(dir,new URL(u).pathname)));
 };
 assert.ok((await request('runVideo')).running);
 assert.equal(await request('videoStatus',9),null);
 // No progress polls or page activity while the background runs.
 await new Promise(r=>setTimeout(r,950));
 const result=await request('videoStatus');assert.ok(result.ready,JSON.stringify(result));
 assert.ok(peak>4&&peak<=12);
 const file=path.join(dir,mp4?'out.mp4':'out.ts');
 const blocks=[];
 for(let i=0;i<result.size;i+=1048576)blocks.push(Buffer.from((await new Promise(resolve=>listener({kind:'videoBytes',key:'job',offset:i},{tab:{id:8}},resolve))).base64,'base64'));
 fs.writeFileSync(file,Buffer.concat(blocks));
 await request('dropVideo');
 const streams=JSON.parse(run('ffprobe',['-v','error','-show_streams','-of','json',file])).streams;
 assert.deepEqual(streams.map(x=>x.codec_type).sort(),['audio','video']);
 assert.ok(Math.abs(streams[0].start_time-streams[1].start_time)<.08);
 for(const s of streams)assert.ok(Math.abs(s.duration-12)<.15);
 run('ffmpeg',['-v','error','-xerror','-i',file,'-f','null','-']);
 console.log('Verified background mux',format,peak,streams.map(x=>[x.codec_name,x.start_time,x.duration]));
}
async function testClip(){
 run('ffmpeg',['-v','error','-f','lavfi','-i','testsrc2=s=320x180:r=15:d=4','-f','lavfi','-i','sine=d=4','-c:v','libx264','-g','15','-c:a','aac','-f','mpegts','test.ts'],{cwd:dir});
 const file=path.join(dir,'clip.mp4');
 const clip=OVDMux.clip(fs.readFileSync(path.join(dir,'test.ts')),180);
 fs.writeFileSync(file,Buffer.from(await clip.arrayBuffer()));
 const streams=JSON.parse(run('ffprobe',['-v','error','-show_streams','-of','json',file])).streams;
 assert.deepEqual(streams.map(s=>s.codec_name).sort(),['aac','h264']);
 assert.ok(streams.every(s=>Math.abs(s.duration-4)<.15));
 run('ffmpeg',['-v','error','-xerror','-i',file,'-f','null','-']);
 console.log('Verified HLS TS preview MP4 with sound');
}
testClip().then(()=>check('fmp4')).then(()=>check('mpegts')).then(()=>fs.rmSync(dir,{recursive:true})).catch(e=>{console.error(e);process.exit(1);});
