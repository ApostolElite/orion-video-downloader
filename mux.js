// ISO BMFF: combine single-track initialization sections. Keep media payloads,
// sample durations and decode timestamps intact; only rewrite fragment IDs.
globalThis.OVDMux=(()=>{
 const invalid=()=>{throw Error('Несовместимые дорожки fMP4');};
 const view=b=>new DataView(b.buffer,b.byteOffset,b.length);
 const u=(b,i)=>view(b).getUint32(i);
 const put=(b,i,n)=>view(b).setUint32(i,n);
 const tag=(b,i)=>String.fromCharCode(...b.subarray(i,i+4));
 function list(b,p=0){
   const out=[];
   while(p<b.length){
     if(p+8>b.length||out.length>=10000)invalid();
     const n=u(b,p)||b.length-p;
     if(n<8||n>b.length-p)invalid();
     out.push(b.subarray(p,p+n));p+=n;
   }
   return out;
 }
 const kind=b=>tag(b,4);
 function one(children,type){
   const hits=children.filter(x=>kind(x)===type);
   if(hits.length!==1)invalid();
   return hits[0];
 }
 const child=(b,t)=>one(list(b,8),t);
 function join(parts){
   const out=new Uint8Array(parts.reduce((n,x)=>n+x.length,0));
   let p=0;for(const x of parts){out.set(x,p);p+=x.length;}
   return out;
 }
 function box(t,parts){
   const b=join([new Uint8Array(8),...parts]);
   put(b,0,b.length);b.set([...t].map(c=>c.charCodeAt(0)),4);return b;
 }
 function init(bytes){
   const root=list(bytes.slice()),moov=one(root,'moov'),trak=child(moov,'trak');
   const mdia=child(trak,'mdia'),mdhd=child(mdia,'mdhd'),tk=child(trak,'tkhd'),mv=child(moov,'mvhd');
   const role=tag(child(mdia,'hdlr'),16),scale=u(mdhd,mdhd[8]?28:20);
   const idPos=tk[8]?28:20,id=u(tk,idPos),trex=child(child(moov,'mvex'),'trex');
   if(!scale||!id||id!==u(trex,12)||!['soun','vide'].includes(role))invalid();
   const stsd=child(child(child(mdia,'minf'),'stbl'),'stsd');
   if(['enca','encv'].includes(tag(stsd,20)))throw Error('Защищённые дорожки');
   return {role,scale,id,idPos,tk,trex,trak,moov,mv,root};
 }
 function pair(video,audio){
   const v=init(video),a=init(audio);
   if(v.role!=='vide'||a.role!=='soun'||u(v.mv,v.mv[8]?28:20)!==u(a.mv,a.mv[8]?28:20))invalid();
   const aid=v.id===1?2:1;
   put(a.tk,a.idPos,aid);put(a.trex,12,aid);
   put(v.mv,v.mv.length-4,Math.max(v.id,aid)+1);
   const parts=[];
   for(const c of list(v.moov,8)){
     if(kind(c)==='mvex')parts.push(box('mvex',[...list(c,8),a.trex]));
     else parts.push(c);
     if(kind(c)==='trak')parts.push(a.trak);
   }
   let sequence=1;
   function fragment(bytes,isAudio){
     const track=isAudio?a:v,output=[];
     let time;
     for(const part of list(bytes)){
       if(kind(part)==='moof'){
         const traf=child(part,'traf'),tf=child(traf,'tfhd'),dt=child(traf,'tfdt');
         if(u(tf,12)!==track.id||(u(tf,8)&1))invalid();
         put(tf,12,isAudio?aid:v.id);
         const t=(dt[8]?u(dt,12)*4294967296+u(dt,16):u(dt,12))/track.scale;
         time??=t;
         output.push(part);
       }else if(kind(part)==='mdat')output.push(part);
     }
     if(time===undefined||!output.some(x=>kind(x)==='mdat'))invalid();
     return {time,emit(){
       for(const p of output)if(kind(p)==='moof')put(child(p,'mfhd'),12,sequence++);
       return new Blob(output);
     }};
   }
   return {header:new Blob([one(v.root,'ftyp'),box('moov',parts)]),fragment};
 }
 // MPEG-TS with separate single-program transport streams. Preserve PTS/DTS
 // and PCR. Reuse the video PAT and add a distinct audio PID to its PMT.
 const pid=(b,i)=>((b[i+1]&31)<<8)|b[i+2];
 function payload(b,i){
   if(b[i]!==71||(b[i+1]&128)||(b[i+3]&192))invalid();
   if(!(b[i+3]&16))return i+188;
   return i+4+((b[i+3]&32)?1+b[i+4]:0);
 }
 function program(b){
   if(!b.length||b.length%188)invalid();
   let pmt=-1;
   for(let i=0;i<b.length;i+=188){
     const id=pid(b,i);
     if((id!==0&&id!==pmt)||!(b[i+1]&64))continue;
     let j=payload(b,i);j+=1+b[j];
     const end=j+3+(((b[j+1]&15)<<8)|b[j+2])-4;
     if(end+4>i+188||end<j+12)continue;
     if(!id&&b[j]===0){pmt=pid(b,j+9);continue;}
     if(b[j]!==2)continue;
     let k=j+12+(((b[j+10]&15)<<8)|b[j+11]);
     const streams=[];
     while(k<end){
       const n=5+(((b[k+3]&15)<<8)|b[k+4]);
       if(k+n>end)invalid();
       streams.push({type:b[k],id:pid(b,k),entry:b.slice(k,k+n)});k+=n;
     }
     return {pmt,streams};
   }
   invalid();
 }
 function tsPair(){
   let audio,outputPID,video,cc=0;
   function fragment(b,sound){
     const {pmt,streams}=program(b);
     const role=streams.filter(x=>(sound?[3,4,15,17,129,135]:[2,27,36]).includes(x.type));
     if(role.length!==1||streams.length!==1)throw Error('Нужны одиночные дорожки TS');
     const stream=role[0];
     if(sound)audio=stream;
     else{video=stream;outputPID=[257,258,259].find(n=>n!==pmt&&n!==video.id);}
     let time;
     for(let i=0;i<b.length;i+=188){
       if(pid(b,i)!==stream.id||!(b[i+1]&64))continue;
       const s=payload(b,i),p=s+9;
       if(p+5>i+188||b[s+2]!==1||!(b[s+7]&128))continue;
       time=((b[p]&14)*536870912+b[p+1]*4194304+(b[p+2]>>1)*32768+b[p+3]*128+(b[p+4]>>1))/90000;
       break;
     }
     if(time===undefined)invalid();
     return {time,emit(){
       let pos=0;
       for(let i=0;i<b.length;i+=188){
         const id=pid(b,i);
         if(sound){
           if(id!==stream.id)continue;
           b[i+1]=(b[i+1]&224)|(outputPID>>8);b[i+2]=outputPID&255;
           b[i+3]=(b[i+3]&240)|cc;
           if(b[i+3]&16)cc=(cc+1)&15;
         }else if(id===pmt){
           let j=payload(b,i);j+=1+b[j];
           const len=((b[j+1]&15)<<8)|b[j+2],end=j+3+len-4;
           const extra=audio.entry.slice();
           if(b[j]!==2||end+extra.length+4>i+188)invalid();
           extra[1]=224|(outputPID>>8);extra[2]=outputPID&255;
           b.set(extra,end);b[j+2]=len+extra.length;
           let crc=-1;
           for(let k=j;k<end+extra.length;k++){
             crc^=b[k]<<24;
             for(let n=0;n<8;n++)crc=(crc<<1)^((crc<0)?0x04c11db7:0);
           }
           put(b,end+extra.length,crc);
         }
         if(pos!==i)b.copyWithin(pos,i,i+188);
         pos+=188;
       }
       return new Blob([b.subarray(0,pos)]);
     }};
   }
   return {fragment};
 }
 return {pair,init,tsPair,program};
})();
