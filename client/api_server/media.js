'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {fail}=require('./security');
const BUCKET='xervali-public-media',MAX_IMAGE=2*1024*1024,MAX_VIDEO=3*1024*1024;
const types={webp:'image/webp',jpg:'image/jpeg',png:'image/png',mp4:'video/mp4'};
function decodeMedia(b,video=false){
 if(!b||typeof b.data!=='string'||b.data.length>4*1024*1024+16||!/^[A-Za-z0-9+/]+={0,2}$/.test(b.data))fail(400,'Invalid upload.');
 const bytes=Buffer.from(b.data,'base64');if(bytes.toString('base64')!==b.data||bytes.length<12)fail(400,'Invalid image or video.');
 let ext;if(bytes.subarray(0,4).toString()==='RIFF'&&bytes.subarray(8,12).toString()==='WEBP')ext='webp';
 else if(bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes.at(-2)===255&&bytes.at(-1)===217)ext='jpg';
 else if(bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))ext='png';
 else if(video&&bytes.subarray(4,8).toString()==='ftyp')ext='mp4';
 else fail(400,'Select a JPEG, PNG, WebP image'+(video?' or MP4 video':'')+'.');
 if(bytes.length>(ext==='mp4'?MAX_VIDEO:MAX_IMAGE))fail(413,'File exceeds the upload limit.');
 return {bytes,ext,type:types[ext]};
}
function isImage(s){return typeof s==='string'&&s.length<=1000&&(/^\/images\/[\w.-]+$/.test(s)||/^\/api\/media\/[a-f0-9-]{36}\.(?:webp|jpg|png)$/.test(s)||/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\//.test(s));}
function createMedia(cfg){
 const memory=new Map(),dir=path.join(path.dirname(cfg.dataFile),'media'),base=cfg.supabaseUrl?new URL(cfg.supabaseUrl).origin+'/storage/v1/':'';
 let ready;
 async function request(url,method,body,type){const headers={apikey:cfg.supabaseKey};if(!cfg.supabaseKey.startsWith('sb_secret_'))headers.Authorization='Bearer '+cfg.supabaseKey;if(type)headers['Content-Type']=type;let r;try{r=await (cfg.mediaFetch||fetch)(base+url,{method,headers,body,redirect:'error',signal:AbortSignal.timeout(12000)});}catch{fail(503,'Image storage is temporarily unavailable.');}return r;}
 async function ensure(){if(!ready)ready=(async()=>{let r=await request('bucket/'+BUCKET,'GET');if(r.ok){const b=await r.json();if(!b.public)fail(503,'The product media bucket must be public.');return;}
 if(r.status!==404&&r.status!==400)fail(503,'Unable to access product media storage.');
 r=await request('bucket','POST',JSON.stringify({id:BUCKET,name:BUCKET,public:true,file_size_limit:MAX_VIDEO,allowed_mime_types:Object.values(types)}),'application/json');if(!r.ok){const check=await request('bucket/'+BUCKET,'GET');if(!check.ok||!(await check.json()).public)fail(503,'Unable to create product media storage.');}})().catch(e=>{ready=null;throw e;});return ready;}
 return {
 async upload(b,video=false){const {bytes,ext,type}=decodeMedia(b,video),name=crypto.randomUUID()+'.'+ext;
 if(base){await ensure();const r=await request('object/'+BUCKET+'/'+name,'POST',bytes,type);if(!r.ok)fail(503,'Upload failed. Check Supabase Storage configuration.');return {url:base+'object/public/'+BUCKET+'/'+name,type};}
 if(cfg.dataFile===':memory:')memory.set(name,bytes);else {fs.mkdirSync(dir,{recursive:true,mode:0o700});fs.writeFileSync(path.join(dir,name),bytes,{flag:'wx',mode:0o600});}return {url:'/api/media/'+name,type};},
 get(name){if(!/^[a-f0-9-]{36}\.(webp|jpg|png|mp4)$/.test(name)||base)fail(404,'Media not found.');let bytes=memory.get(name);if(!bytes&&cfg.dataFile!==':memory:'){const f=path.join(dir,name);if(fs.existsSync(f))bytes=fs.readFileSync(f);}if(!bytes)fail(404,'Media not found.');return {bytes,type:types[name.split('.').at(-1)]};}
 };
}
module.exports={createMedia,isImage,decodeMedia,BUCKET};
