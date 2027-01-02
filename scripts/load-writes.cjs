// Local contention model. Runs the actual transactional retry loop on one
// synthetic inventory counter. No remote connections or live customer records.
const {SupabaseStore}=require('../client/api_server/store');
const assert=require('node:assert/strict');
const count=Number(process.argv[2]||1000);
assert(Number.isInteger(count)&&count>0&&count<=1000);
let revision=0,stock=count,conflicts=0;
const instances=Number(process.argv[3]||1);
assert(Number.isInteger(instances)&&instances>=1&&instances<=100);
const stores=Array.from({length:instances},()=>new SupabaseStore({url:'https://example.supabase.co',key:'sb_secret_synthetic',request:async(url,opts)=>{
 await new Promise(resolve=>setTimeout(resolve,25));
 if(opts.method==='GET')return Response.json([{revision,data:{users:[],stock}}]);
 assert.equal(opts.method,'PATCH');
 const b=JSON.parse(opts.body);
 if(b.revision!==revision+1){conflicts++;return Response.json([]);}
 revision++;stock=b.data.stock;
 return Response.json([{revision}]);
}}));
(async()=>{
 await Promise.all(stores.map(db=>db.ready()));
 const started=performance.now();
 const outcomes=await Promise.allSettled(Array.from({length:count},(_,i)=>stores[i%instances].update(d=>--d.stock)));
 const errors=outcomes.filter(x=>x.status==='rejected');
 assert(errors.every(x=>x.reason.status===503&&x.reason.message.includes('busy')));
 assert.equal(stock,errors.length);
 console.log({instances,attempts:count,committed:count-stock,transactions:revision,busy:errors.length,conflicts,elapsedMs:Math.round(performance.now()-started)});
})();
