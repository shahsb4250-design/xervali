// Loopback only. Real HTTP handlers, synthetic Supabase data and latency. No live traffic.
'use strict';
const http=require('node:http'),assert=require('node:assert/strict');
const {createApp}=require('../client/api_server/server');
const {initialData}=require('../client/api_server/store');
const legacy=process.argv.includes('--legacy'),count=Number(process.argv[2]||1000);
assert(Number.isInteger(count)&&count>0&&count<=1000);
const state=initialData();state.ownerInitialized=true;
const body=JSON.stringify([{revision:1,data:state}]);
let reads=0,limits=0;
const app=createApp({origin:'https://store.example.test',vercel:true,production:true,ownerEmail:'owner@example.test',supabaseUrl:'https://example.supabase.co',supabaseKey:'sb_secret_test',encryptionKey:'1'.repeat(64),databaseFetch:async(url,opts)=>{
 const limit=url.endsWith('/rpc/xervali_rate_limit');
 if(limit)limits++;else{assert.equal(opts.method,'GET');reads++;}
 await new Promise(resolve=>setTimeout(resolve,25));
 return new Response(limit?'1':body);
}});
const agent=new http.Agent({keepAlive:true,maxSockets:6000});
function get(path,i){
 return new Promise((resolve,reject)=>{
  http.get({host:'127.0.0.1',port:app.server.address().port,path:'/api/'+path,agent,headers:{'X-Vercel-Forwarded-For':'192.0.'+Math.floor(i/250)+'.'+(i%250+1)}},res=>{
   let s='';res.on('data',chunk=>s+=chunk);res.on('end',()=>{try{
    assert.equal(res.statusCode,path==='auth/profile'?401:200);
    const data=JSON.parse(s);
    if(path==='storefront')assert.equal(data.products.length,state.products.length);
    if(path==='products')assert.equal(data.length,state.products.length);
    resolve();
   }catch(e){reject(e);}});
  }).on('error',reject).setTimeout(30000,function(){this.destroy(Error('timeout'));});
 });
}
async function visit(i){
 const t=performance.now();
 if(legacy){await Promise.all(['products','categories','config','settings','merchandising'].map(p=>get(p,i)));await get('auth/profile',i);}
 else await get('storefront',i);
 return Math.round(performance.now()-t);
}
app.server.listen({host:'127.0.0.1',port:0,backlog:8192},async()=>{
 try{
  await get('health',0);reads=limits=0;
  const start=performance.now(),run=await Promise.allSettled(Array.from({length:count},(_,i)=>visit(i)));
  const ms=run.filter(r=>r.status==='fulfilled').map(r=>r.value).sort((a,b)=>a-b);
  console.log({legacy,count,passed:ms.length,failed:count-ms.length,durationMs:Math.round(performance.now()-start),p50:ms[Math.ceil(ms.length*.5)-1],p95:ms[Math.ceil(ms.length*.95)-1],reads,limits});
  if(ms.length<count){console.error(run.find(r=>r.status==='rejected').reason);process.exitCode=1;}
 }finally{agent.destroy();app.server.closeAllConnections();app.server.close();}
});
