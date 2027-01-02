'use strict';
const fs=require('node:fs'),path=require('node:path');
const {AsyncLocalStorage}=require('node:async_hooks');
const seed=require('./data/catalog.json');
const {fail}=require('./security');
function initialData(owner=null){
 return {...structuredClone(seed),users:owner?[owner]:[],orders:[],notifications:[],sessions:[],messages:[],resets:[],paymentEvents:[],roleHistory:[],ownerInitialized:!!owner};
}
class Store {
 constructor(file){
  const {DatabaseSync}=require('node:sqlite');
  if(file!==':memory:'){fs.mkdirSync(path.dirname(file),{recursive:true,mode:0o700});const fd=fs.openSync(file,'a',0o600);fs.closeSync(fd);if(process.platform!=='win32')fs.chmodSync(file,0o600);}
  this.db=new DatabaseSync(file);
  this.db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL; CREATE TABLE IF NOT EXISTS store (id INTEGER PRIMARY KEY CHECK(id=1),data TEXT NOT NULL)');
  this.db.prepare('INSERT OR IGNORE INTO store(id,data) VALUES(1,?)').run(JSON.stringify(initialData()));
 }
 read(){return JSON.parse(this.db.prepare('SELECT data FROM store WHERE id=1').get().data);}
 update(fn){
  this.db.exec('BEGIN IMMEDIATE');
  try{const data=this.read(),result=fn(data);if(result&&typeof result.then==='function')throw Error('Async transaction not allowed');this.db.prepare('UPDATE store SET data=? WHERE id=1').run(JSON.stringify(data));this.db.exec('COMMIT');return result;}
  catch(e){this.db.exec('ROLLBACK');throw e;}
 }
 close(){this.db.close();}
}
// Supabase PostgREST with versioned compare-and-swap. Each callback is synchronous
// and replayable; external side effects must occur only outside the callback.
class SupabaseStore {
 constructor({url,key,ownerFactory,request=fetch}){
  let parsed;try{parsed=new URL(url);}catch{throw Error('SUPABASE_URL is invalid.');}
  if(parsed.protocol!=='https:'||!parsed.hostname.endsWith('.supabase.co')||parsed.pathname!=='/'||parsed.search||parsed.hash||parsed.username||parsed.password)throw Error('Use the HTTPS Supabase project URL.');
  if(typeof key!=='string'||(!key.startsWith('sb_secret_')&&!/^eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)))throw Error('Set a server-only SUPABASE_SECRET_KEY (secret or legacy service_role key).');
  this.base=parsed.origin+'/rest/v1/';this.key=key;this.ownerFactory=ownerFactory;this.request=request;this.readyPromise=null;
 }
 async call(endpoint,method='GET',data,prefer){
  const headers={apikey:this.key,Accept:'application/json'};
  // Modern secret keys use the apikey header. Legacy service_role JWT also uses Authorization.
  if(!this.key.startsWith('sb_secret_'))headers.Authorization='Bearer '+this.key;
  if(data!==undefined)headers['Content-Type']='application/json';
  if(prefer)headers.Prefer=prefer;
  let r;
  try{r=await this.request(this.base+endpoint,{method,headers,body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(8000),redirect:'error'});}catch{fail(503,'Database is temporarily unavailable. Please retry.');}
  if(!r.ok)fail(503,'Database is unavailable or setup is incomplete. Check the database migration and server configuration.');
  let result;try{result=await r.json();}catch{fail(503,'Database returned an invalid response.');}
  return result;
 }
 async snapshot(){
  const rows=await this.call('xervali_state?id=eq.1&select=revision,data');
  if(!Array.isArray(rows)||rows.length>1)fail(503,'Invalid database state.');
  if(!rows.length)return null;
  const row=rows[0];if(!Number.isSafeInteger(Number(row.revision))||!row.data||!Array.isArray(row.data.users))fail(503,'Invalid database state.');
  return {revision:Number(row.revision),data:row.data};
 }
 async initialize(){
  const row=await this.snapshot();if(row)return;
  const owner=await this.ownerFactory();const data=initialData(owner);
  // Unique id guarantees exactly one seed wins across simultaneous cold starts.
  await this.call('xervali_state?on_conflict=id','POST',{id:1,revision:0,data},'resolution=ignore-duplicates,return=representation');
  if(!await this.snapshot())fail(503,'Store initialization failed.');
 }
 ready(){
  if(!this.readyPromise){this.readyPromise=this.initialize().catch(e=>{this.readyPromise=null;throw e;});}
  return this.readyPromise;
 }
 async read(){await this.ready();const snap=await this.snapshot();if(!snap)fail(503,'Database state is missing.');return snap.data;}
 // A short FIFO per warm instance prevents a burst of writes all competing
 // for the same revision. Each callback retains its request's auth context.
 writeQueue=[];
 draining=false;
 async update(fn){
  await this.ready();
  if(this.writeQueue.length>=1024)fail(503,'The store is busy. Please retry your request.');
  return new Promise((resolve,reject)=>{
   this.writeQueue.push({apply:AsyncLocalStorage.bind(fn),resolve,reject,queued:Date.now()});
   if(!this.draining)void this.drainWrites();
  });
 }
 async drainWrites(){
  this.draining=true;
  try{
   while(this.writeQueue.length){
    const batch=this.writeQueue.splice(0,16);
    try{
     if(Date.now()-batch[0].queued>10000)fail(503,'The store is busy. Please retry your request.');
     const results=await this.commitBatch(batch);
     for(const [index,outcome] of results.entries()){
      if(outcome.ok)batch[index].resolve(outcome.value);
      else batch[index].reject(outcome.error);
     }
    }catch(error){for(const task of batch)task.reject(error);}
   }
  }finally{this.draining=false;}
 }
 async commitBatch(batch){
  for(let attempt=0;attempt<10;attempt++){
   const snap=await this.snapshot();if(!snap)fail(503,'Database state is missing.');
   // Use isolated drafts so a failed transaction cannot change the next
   // customer's state. Replay the entire sequence if another instance won.
   const results=batch.map(task=>{
    try{
     const draft=batch.length===1?snap.data:structuredClone(snap.data);
     const value=task.apply(draft);
     if(value&&typeof value.then==='function')throw Error('Async transaction not allowed');
     snap.data=draft;
     return {ok:true,value};
    }catch(error){return {ok:false,error};}
   });
   if(!results.some(item=>item.ok))return results;
   const rows=await this.call('xervali_state?id=eq.1&revision=eq.'+snap.revision+'&select=revision','PATCH',{revision:snap.revision+1,data:snap.data},'return=representation');
   if(!Array.isArray(rows)||rows.length>1)fail(503,'Invalid database write response.');
   if(rows.length===1)return results;
   await new Promise(r=>setTimeout(r,Math.min(250,12*2**attempt)+Math.random()*20));
  }
  fail(503,'The store is busy. Please retry your request.');
 }
 async limit(key,max,ms){
  const count=await this.call('rpc/xervali_rate_limit','POST',{p_key:key,p_max:max,p_window_ms:ms});
  if(!Number.isSafeInteger(count))fail(503,'Rate limit service unavailable.');
  if(count>max)fail(429,'Too many requests. Please wait and try again.');
 }
 close(){}
}
module.exports={Store,SupabaseStore,initialData};
