// Mozilla Add-ons API v5. No dependencies, redirects or logging of credentials.
import {createHmac,randomUUID} from 'node:crypto';
import {readFileSync as read} from 'node:fs';
import {setTimeout as wait} from 'node:timers/promises';

const manifest=JSON.parse(read('manifest.json','utf8'));
const id=manifest.browser_specific_settings.gecko.id;
const version=manifest.version;
const base='https://addons.mozilla.org/api/v5/addons/';
const addon='addon/'+encodeURIComponent(id)+'/';
const repo='https://github.com/ApostolElite/orion-video-downloader';
const issuer=process.env.AMO_JWT_ISSUER?.trim();
const secret=process.env.AMO_JWT_SECRET?.trim();
if(!issuer||!secret)throw Error('Missing AMO_JWT_ISSUER or AMO_JWT_SECRET in Actions secrets');
const encode=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
function token(){
  const iat=Math.floor(Date.now()/1000);
  const payload=encode({alg:'HS256',typ:'JWT'})+'.'+encode({iss:issuer,jti:randomUUID(),iat,exp:iat+120});
  return payload+'.'+createHmac('sha256',secret).update(payload).digest('base64url');
}
async function request(path,method='GET',body,optional=false){
  const headers={Authorization:'JWT '+token(),Accept:'application/json'};
  if(body&&!(body instanceof FormData)){
    headers['Content-Type']='application/json';
    body=JSON.stringify(body);
  }
  const r=await fetch(base+path,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(60000)});
  if(optional&&r.status===404)return null;
  if(!r.ok){
    const err=await r.json().catch(()=>({detail:r.statusText}));
    throw Error('Mozilla returned '+r.status+' during '+method+' '+path+': '+JSON.stringify(err).slice(0,1200));
  }
  return r.status===204?null:r.json();
}
function archive(field,path){
  const form=new FormData();
  form.set(field,new Blob([read(path)],{type:'application/zip'}),path.split('/').pop());
  return form;
}
const current=await request(addon,'GET',undefined,true);
if(current&&(!current.channels||current.guid!==id))throw Error('Check AMO ownership of this add-on ID');
async function setIcon(){
  const form=new FormData();
  form.set('icon',new Blob([read('icons/128.png')],{type:'image/png'}),'icon.png');
  await request(addon,'PATCH',form);
  console.log('Mozilla accepted the 128px listing icon');
}
if(current)await setIcon();
let item=current?.latest_listed_version;
if(item?.version!==version){
  const upload=archive('upload','dist/OrionVideoDownloader-Firefox-v'+version+'.zip');
  upload.set('channel','listed');
  let result=await request('upload/','POST',upload);
  for(let n=0;!result.processed&&n<90;n++){
    await wait(4000);
    result=await request('upload/'+encodeURIComponent(result.uuid)+'/');
  }
  if(!result.processed)throw Error('Mozilla validation timed out');
  if(!result.valid)throw Error('Validation failed: '+JSON.stringify(result.validation?.messages??[]).slice(0,1300));
  console.log('Mozilla accepted the ZIP for submission');
  const approval_notes=read('FIREFOX.md','utf8').split('## Notes for reviewers')[1].split('## ')[0].trim();
  const data={license:'GPL-3.0-only',upload:result.uuid,approval_notes};
  if(current){
    item=await request(addon+'versions/','POST',data);
  }else{
    const description=read('FIREFOX.md','utf8').split('## Текст карточки')[1].split('[Поддержка]')[0].split('**Orion Video Downloader**')[1].trim();
    const created=await request('addon/','POST',{
      version:data,default_locale:'ru',name:{ru:manifest.name},summary:{ru:manifest.description},
      description:{ru:description+'\n\nПолитика конфиденциальности: '+repo+'/blob/main/PRIVACY.md'},
      categories:{firefox:['download-management']},homepage:{ru:repo},support_url:{ru:repo+'/issues'}
    });
    item=created.latest_listed_version;
    await setIcon();
  }
  console.log('Listed submission created for '+version);
}else console.log('Version already submitted; no duplicate upload');
const status=await request(addon);
item=status.latest_listed_version??item;
if(!item?.id||item.version!==version)throw Error('Unable to verify version in Developer Hub');
if(!item.source){
  await request(addon+'versions/'+item.id+'/','PATCH',archive('source','source.zip'));
}
await request(addon+'eula_policy/','PATCH',{privacy_policy:{ru:read('PRIVACY.md','utf8')}});
console.log('AMO version',item.version,'ID',item.id,'status',item.file?.status??status.status,'slug',status.slug);
console.log('See https://addons.mozilla.org/developers/addon/'+status.slug+'/versions');
