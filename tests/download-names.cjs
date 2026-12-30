const assert=require('node:assert/strict');
const fs=require('node:fs');const vm=require('node:vm');
const source=fs.readFileSync('content.js','utf8');
const start=source.indexOf('(()=>{const api=globalThis.browser');
const end=source.indexOf('function add(u,',start);
const line=name=>source.split('\n').find(x=>x.startsWith('function '+name+'('));
const window={};window.top=window;
const context={browser:{},window,URL,TextEncoder,document:{baseURI:'https://demo.example/'},OVDCore:{type(){}}};
vm.runInNewContext(source.slice(start,end)+line('mediaKey')+'\n'+line('quality')+'\n'+
 'globalThis.test={filename,mediaExtension,safeVideoStem,facts,episodeFacts,rememberFact,urlFacts,videoName,titleEvidence,found,meta,sourceMimes,setPage:f=>pageFacts=f};})();',context);
const t=context.test; t.setPage([{title:'Горные маршруты',role:'series',kind:'page',rank:8}]);
for(const [i,h,ext] of [[1,1080,'mp4'],[2,1080,'webm'],[3,720,'mp4'],[4,1080,'webm']]){
 const url='https://demo.example/media/mountain-trails-s01e0'+i+'-'+h+'p.'+ext;
 const label='Горные маршруты — Сезон 1 Серия '+i;
 t.found.set(url,'Видео'); t.rememberFact(url,t.facts(label,12,'dom'));
 for(const f of t.episodeFacts(label,13,'dom'))t.rememberFact(url,f);
 assert.equal(t.filename(url),'Горные маршруты — Сезон 1, серия '+i+' - '+h+'p.'+ext);
}
const webm='https://demo.example/ep.webm?episode=6&season=1&quality=720';
t.found.set(webm,'Видео');assert.equal(t.filename(webm),'Горные маршруты — Сезон 1, серия 6 - 720p.webm');
t.setPage([]);
context.document.title='Горные маршруты';
assert.equal(t.filename(webm),'Горные маршруты — Сезон 1, серия 6 - 720p.webm');
context.document.title='';
assert.doesNotMatch(t.filename(webm),/^Ep\b/i);
t.setPage([{title:'Горные маршруты',role:'series',kind:'page',rank:8}]);
const mimeURL='https://demo.example/watch?episode=7';t.sourceMimes.set(mimeURL,'video/webm; charset=utf-8');
assert.equal(t.filename(mimeURL),'Горные маршруты — Серия 7.webm');
const hls='https://demo.example/s01e08/index.m3u8';assert.equal(t.filename(hls,'ts'),'Горные маршруты — Сезон 1, серия 8.ts');
t.titleEvidence.set(webm,[{title:'Моё / имя: серия 6.webm',kind:'manual'}]);
assert.equal(t.filename(webm),'Моё _ имя_ серия 6 - 720p.webm');
const long='https://demo.example/ep.webm?episode=9';t.titleEvidence.set(long,[{title:'Длинное название '.repeat(50)+'— Серия 9',kind:'manual'}]);
assert.match(t.filename(long),/Серия 9\.webm$/);assert.ok(Buffer.byteLength(t.filename(long))<=220);
assert.equal(t.safeVideoStem(' .. '),'Видео');assert.equal(t.safeVideoStem('CON'),'_CON');

const event=()=>({addListener(fn){this.fn=fn;}});
async function checkBackground(){
 const onMessage=event(),notifications=[];
 const browser={runtime:{id:'orion-test',onMessage},tabs:{sendMessage:async(id,msg)=>notifications.push([id,msg])}};
 vm.runInNewContext(fs.readFileSync('background.js','utf8'),{browser,URL,TextEncoder,TextDecoder,setTimeout,clearTimeout,console});
 await new Promise(resolve=>onMessage.fn({kind:'frameMedia',data:{ovd:1,url:'https://demo.example/ep.webm'}},{tab:{id:5},frameId:2,url:'https://demo.example/player'},resolve));
 assert.equal(notifications[0][0],5);
 assert.equal(notifications.pop()[1].frameUrl,'https://demo.example/player');
 assert.equal(onMessage.fn({kind:'download',url:webm},{tab:{id:5}},()=>assert.fail()),undefined);
 assert.ok(JSON.parse(fs.readFileSync('manifest.json','utf8')).permissions.includes('downloads'));
 const sent=[];
 browser.downloads={download:async opts=>{sent.push(opts);return 0;}};
 const direct=(filename,frameId=0)=>new Promise(resolve=>onMessage.fn({kind:'browserVideo',url:webm,filename},{tab:{id:5},frameId},resolve));
 assert.equal((await direct('Серия 6.webm')).id,0);
 assert.equal(sent[0].filename,'Серия 6.webm');
 assert.equal(sent[0].url,webm);
 for(const name of ['../test.webm','video.exe','test.webm/1.webm'])assert.ok((await direct(name)).error);
 assert.ok((await direct('Серия 6.webm',3)).error);
 assert.equal(sent.length,1);
 assert.ok(!source.includes('имя сервера'));
}
checkBackground().then(()=>console.log('Download filename tests passed')).catch(e=>{console.error(e);process.exit(1)});
