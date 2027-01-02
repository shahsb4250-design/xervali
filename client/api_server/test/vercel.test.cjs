'use strict';
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0'});
const {test}=require('node:test'),assert=require('node:assert/strict'),http=require('node:http'),crypto=require('node:crypto');
const {createApp}=require('../server'),{SupabaseStore,initialData}=require('../store'),{OWNER_EMAIL,LEGACY_OWNER_EMAIL,correctOwnerEmail,initialOwner,roleChange}=require('../identity'),S=require('../security'),C=require('../commerce');
const pw='Hosted-QA-Only-Strong-42!',newPw='New-QA-Only-Password-42!',secret=crypto.randomBytes(32).toString('hex');
const origin='https://test-store.example',url='https://test-project.supabase.co',key='sb_secret_test_only_not_real';
function mockDatabase(){
 let row=null,down=false,conflicts=0,initCount=0,requests=0,barrier=null;const rates=new Map();
 return {get row(){return structuredClone(row)},get conflicts(){return conflicts},get initCount(){return initCount},get requests(){return requests},set down(v){down=v},raceNextWrites(){let release;const wait=new Promise(r=>release=r);barrier={wait,release,n:0};},fetch:async(input,options)=>{
  requests++;assert.equal(options.headers.apikey,key);assert.equal(options.headers.Authorization,undefined);assert.equal(options.redirect,'error');
  if(down)throw Error('simulated network interruption');
  await new Promise(r=>setTimeout(r,2));const u=new URL(input),b=options.body?JSON.parse(options.body):null,method=options.method;
  assert.equal(u.origin,url);
  const json=(x,status=200)=>Response.json(structuredClone(x),{status});
  if(u.pathname.endsWith('/rpc/xervali_rate_limit')){const n=(rates.get(b.p_key)||0)+1;rates.set(b.p_key,n);return json(n);}
  assert.equal(u.pathname,'/rest/v1/xervali_state');
  if(method==='GET')return json(row?[row]:[]);
  if(method==='POST'){assert.match(options.headers.Prefer,/ignore-duplicates/);if(row)return json([]);row=structuredClone(b);initCount++;return json([row],201);}
  if(method==='PATCH'){if(barrier){const g=barrier;if(++g.n===2){barrier=null;g.release();}await g.wait;}assert.match(options.headers.Prefer,/return=representation/);const rev=Number(u.searchParams.get('revision').slice(3));if(rev!==row.revision){conflicts++;return json([]);}row={id:1,...structuredClone(b)};return json([row]);}
  return json({},400);
 }};
}
const settings=db=>({vercel:true,production:true,origin,dataFile:':memory:',ownerPassword:pw,encryptionKey:secret,supabaseUrl:url,supabaseKey:key,databaseFetch:db.fetch,cod:true});
async function host(db,overrides={}){
 const {createHandler}=await import('../../../api/index.mjs');let app;
 const server=http.createServer(createHandler(()=>app=createApp({...settings(db),...overrides})));
 await new Promise(r=>server.listen(0,'127.0.0.1',r));const base='http://127.0.0.1:'+server.address().port;
 return {base,stop:async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));if(app)app.server.close();}};
}
async function req(host,route,{method='GET',session,data,expected=200,rewrite=true,headers={}}={}){
 const [p,...q]=route.split('?');let target=rewrite?'/api/index?__xervali_route='+encodeURIComponent(p.replace(/^\//,''))+(q.length?'&'+q.join('?'):''):'/api'+route;
 const response=await fetch(host.base+target,{method,headers:{Origin:origin,'X-Xervali-Request':'1','X-Vercel-Forwarded-For':'192.0.2.42',...(session?{Cookie:session}:{}),...(data!==undefined?{'Content-Type':'application/json'}:{}),...headers},body:data===undefined?undefined:JSON.stringify(data)});
 const result=await response.json();assert.equal(response.status,expected,method+' '+route+': '+JSON.stringify(result).slice(0,200));return {data:result,cookie:response.headers.get('set-cookie')?.split(';')[0],headers:response.headers};
}
const login=(h,email,password=pw,expected=200)=>req(h,'/auth/login',{method:'POST',data:{email,password},expected});
const register=(h,email)=>req(h,'/auth/register',{method:'POST',data:{name:'QA Customer',email,password:pw,role:'admin'},expected:201});
const change=(h,session,id,role,password=pw,expected=200)=>req(h,'/auth/users/'+id+'/role',{method:'PUT',session,data:{role,password},expected});
const customer='qa-customer@example.test',other='qa-other@example.test';
test('31 unit: owner bootstrap hashes credentials, exact address, missing secret rejected',async()=>{
 const u=await initialOwner(pw);assert.equal(u.email,OWNER_EMAIL);assert.equal(OWNER_EMAIL,'syedismail12570@gmail.com');assert.equal(u.role,'admin');assert.notEqual(u.passwordHash,pw);assert.ok(await S.checkPassword(pw,u.passwordHash));assert.ok(!await S.checkPassword('wrong',u.passwordHash));await assert.rejects(initialOwner(''),e=>e.status===503);assert.ok(!Object.hasOwn(S.publicUser(u),'passwordHash'));
});
test('32 unit: roles enforce last admin, Google-only restriction, audit, session revocation, stale actor',async()=>{
 const owner=await initialOwner(pw),b={_id:'b',name:'B',email:customer,role:'customer',passwordHash:await S.hashPassword(pw)},g={_id:'g',name:'Google',email:other,role:'customer',googleId:'g'};
 const d=initialData(owner);d.users.push(b,g);d.sessions.push({userId:'b'},{userId:owner._id});
 const change=(actor,target,next,hash=owner.passwordHash)=>roleChange(d,actor,target,next,hash,'',()=>{throw Error('unexpected MFA')});
 assert.throws(()=>change(owner._id,owner._id,'customer'),e=>e.status===409);
 assert.throws(()=>change(owner._id,'g','admin'),e=>e.status===409);
 assert.throws(()=>change('b',owner._id,'customer'),e=>e.status===403);
 assert.throws(()=>change(owner._id,'b','root'),e=>e.status===400);
 assert.throws(()=>change(owner._id,'b','admin','stale'),e=>e.status===409);
 assert.equal(change(owner._id,'b','admin').changed,true);assert.equal(d.sessions.length,1);assert.equal(d.roleHistory.length,1);
 assert.equal(change(owner._id,'b','admin').changed,false);assert.equal(d.roleHistory.length,1);
 assert.equal(change(owner._id,owner._id,'customer').self,true);assert.equal(d.sessions.length,0);
 assert.throws(()=>change(owner._id,'b','customer'),e=>e.status===403);
});
test('33 unit: security validators and pure commerce quote, reservation, cancel, payment idempotency',()=>{
 assert.equal(S.email('ALICE@EXAMPLE.TEST'),'alice@example.test');assert.equal(S.cents(12.34),1234);assert.throws(()=>S.cents(-1),e=>e.status===400);assert.throws(()=>S.integer(1.25,'qty',1,9),e=>e.status===400);
 const d=initialData(),q=C.quote(d,[{productId:'prod_1',qty:2}],'WELCOME10',0);assert.equal(q.totalPrice,2251.81);assert.throws(()=>C.quote(d,[{productId:'prod_1',qty:100000}],'',0),e=>e.status===400||e.status===409);
 const u={_id:'unit',name:'Unit',email:customer,role:'customer',loyaltyPoints:0};d.users.push(u);const o={user:{_id:u._id},isPaid:false,status:'Awaiting payment',totalPrice:12.75};C.markPaid(d,o);C.markPaid(d,o);assert.equal(u.loyaltyPoints,12);assert.equal(o.status,'Processing');
 const p=d.products[0],stock=p.stock;const reserved={isPaid:false,status:'Processing',orderItems:[{productId:p._id,qty:1}]};p.stock--;C.cancel(d,reserved);C.cancel(d,reserved);assert.equal(p.stock,stock);
});
test('34 unit: remote storage rejects insecure URL and public key; optimistic concurrent writes and rollback',async()=>{
 const db=mockDatabase(),options={url,key,ownerFactory:()=>initialOwner(pw),request:db.fetch};
 assert.throws(()=>new SupabaseStore({...options,url:'http://test-project.supabase.co'}));assert.throws(()=>new SupabaseStore({...options,key:'sb_publishable_fake'}));
 const a=new SupabaseStore(options),b=new SupabaseStore(options);await Promise.all([a.ready(),b.ready()]);assert.equal(db.initCount,1);assert.equal((await a.read()).users.length,1);
 db.raceNextWrites();await Promise.all([a.update(d=>{d.counter=(d.counter||0)+1}),b.update(d=>{d.counter=(d.counter||0)+1})]);assert.equal((await a.read()).counter,2);assert.ok(db.conflicts>=1);
 await assert.rejects(a.update(d=>{d.counter=99;throw Error('rollback')}),/rollback/);assert.equal((await b.read()).counter,2);
 db.down=true;await assert.rejects(a.read(),e=>e.status===503);
});
test('35 unit: Vercel rewrite validates routing and preserves search; deployment configuration',async()=>{
 const {resolveApiUrl}=await import('../../../api/index.mjs');assert.equal(resolveApiUrl('/api/index?__xervali_route=products&category=Timepieces'),'/api/products?category=Timepieces');assert.equal(resolveApiUrl('/api/index?__xervali_route=auth%2Flogin'),'/api/auth/login');assert.equal(resolveApiUrl('/api/index?__xervali_route=..%2Fprivate'),'/api/invalid-route');assert.equal(resolveApiUrl('/api/health'),'/api/health');
 const v=require('../../../vercel.json');assert.equal(v.outputDirectory,'client/dist');assert.equal(v.buildCommand,'npm run build');assert.ok(v.rewrites.some(r=>r.source==='/api/:route*'));
 const sql=require('node:fs').readFileSync(require('node:path').resolve(__dirname,'../../..','database/supabase.sql'),'utf8');assert.match(sql,/enable row level security/i);assert.match(sql,/revoke all/i);assert.match(sql,/on conflict/i);
});
test('36 system: two cold starts, sole owner, promotion, demotion, persistent permission change, password change, admin race',async()=>{
 const db=mockDatabase(),a=await host(db),b=await host(db);let c;
 try{
  await Promise.all([req(a,'/health'),req(b,'/health')]);assert.equal(db.initCount,1);assert.equal(db.row.data.users.length,1);
  await login(a,OWNER_EMAIL,'wrong',401);
  const owner=await login(a,OWNER_EMAIL);assert.equal(owner.data.role,'admin');assert.match(owner.headers.get('set-cookie'),/Secure/);
  const existing=(await req(b,'/auth/users',{session:owner.cookie})).data;assert.equal(existing.length,1);assert.equal(existing[0].email,OWNER_EMAIL);
  await req(a,'/auth/register',{method:'POST',data:{name:'Attacker',email:OWNER_EMAIL,password:pw,role:'admin'},expected:409});
  const user=await register(b,customer);assert.equal(user.data.role,'customer');
  await req(a,'/auth/users',{session:user.cookie,expected:403});
  await change(b,user.cookie,owner.data._id,'customer',pw,403);
  await change(b,owner.cookie,owner.data._id,'customer',pw,409);
  await change(a,owner.cookie,user.data._id,'admin','wrong',401);
  await change(a,owner.cookie,user.data._id,'admin');await req(b,'/auth/profile',{session:user.cookie,expected:401});
  const admin=await login(b,customer);assert.equal(admin.data.role,'admin');
  const removed=await change(a,owner.cookie,owner.data._id,'customer');assert.equal(removed.data.self,true);assert.match(removed.headers.get('set-cookie'),/Max-Age=0/);await req(b,'/auth/users',{session:owner.cookie,expected:401});
  c=await host(db);const old=await login(c,OWNER_EMAIL);assert.equal(old.data.role,'customer');await req(c,'/auth/users',{session:old.cookie,expected:403});assert.equal(db.initCount,1);
  assert.equal((await req(c,'/auth/role-history',{session:admin.cookie})).data.length,2);
  await change(c,admin.cookie,admin.data._id,'customer',pw,409);
  await req(c,'/auth/change-password',{method:'POST',session:admin.cookie,data:{password:'bad',newPassword:newPw},expected:401});
  await req(c,'/auth/change-password',{method:'POST',session:admin.cookie,data:{password:pw,newPassword:newPw}});
  await req(a,'/auth/profile',{session:admin.cookie,expected:401});await login(b,customer,pw,401);
  const renewed=await login(a,customer,newPw);assert.equal(renewed.data.role,'admin');
  const third=await register(b,other);await change(b,renewed.cookie,third.data._id,'admin',newPw);const admin2=await login(c,other);
  const roles=await Promise.allSettled([change(a,renewed.cookie,admin2.data._id,'customer',newPw),change(b,admin2.cookie,renewed.data._id,'customer')]);
  assert.equal(roles.filter(x=>x.status==='fulfilled').length,1);assert.equal(db.row.data.users.filter(u=>u.role==='admin').length,1);
  db.down=true;await req(c,'/health',{expected:503});db.down=false;await req(c,'/health');
 }finally{await a.stop();await b.stop();if(c)await c.stop();}
});
test('37 system: hosted catalog, search, checkout, idempotency, wishlist, support, inventory race and staff tools',async()=>{
 const db=mockDatabase(),a=await host(db),b=await host(db);
 try{
  const staff=await login(a,OWNER_EMAIL),u=await register(b,customer),customer2=await register(a,other);
  const products=(await req(a,'/products?category=Timepieces')).data;assert.equal(products.length,2);assert.equal((await req(b,'/products?search=chronograph',{rewrite:false})).data[0]._id,'prod_1');
  await req(a,'/wishlist',{method:'POST',session:u.cookie,data:{productId:'prod_1'}});assert.equal((await req(b,'/wishlist',{session:u.cookie})).data.length,1);
  await req(a,'/chat/send',{method:'POST',session:u.cookie,data:{text:'Hosted support'},expected:201});assert.equal((await req(b,'/chat/conversations',{session:staff.cookie})).data.length,1);
  await req(b,'/chat/send',{method:'POST',session:staff.cookie,data:{text:'Hosted reply',targetUserId:u.data._id},expected:201});assert.equal((await req(a,'/chat/my',{session:u.cookie})).data.length,2);
  const address={name:'QA Customer',phone:'0000000000',address:'1 Test Street',city:'Test City',postalCode:'12345',country:'Test Country'};
  const order={orderItems:[{productId:'prod_1',qty:1}],shippingAddress:address,paymentMethod:'Cash on delivery',idempotencyKey:crypto.randomUUID(),couponCode:'WELCOME10'};
  const quote=(await req(a,'/orders/quote',{method:'POST',data:order})).data;assert.equal(quote.totalPrice,1126.81);
  const bought=await req(a,'/orders',{method:'POST',session:u.cookie,data:order,expected:201});const replay=await req(b,'/orders',{method:'POST',session:u.cookie,data:order,expected:200});assert.equal(bought.data._id,replay.data._id);
  await req(b,'/orders/'+bought.data._id,{session:customer2.cookie,expected:404});
  const initialStock=db.row.data.products.find(p=>p._id==='prod_1').stock;
  assert.equal(db.row.data.orders.length,1);assert.ok(initialStock>=0);
  await req(a,'/orders/'+bought.data._id+'/status',{method:'PUT',session:staff.cookie,data:{status:'Packed'}});
  await req(b,'/orders/'+bought.data._id+'/cancel',{method:'POST',session:u.cookie,data:{},expected:409});
  await req(a,'/orders/'+bought.data._id+'/status',{method:'PUT',session:staff.cookie,data:{status:'Shipped',trackingNumber:'HOSTED-QA'}});
  await req(b,'/orders/'+bought.data._id+'/status',{method:'PUT',session:staff.cookie,data:{status:'Delivered'}});
  await req(a,'/orders/'+bought.data._id+'/confirm-cod',{method:'POST',session:staff.cookie,data:{}});
  assert.equal((await req(b,'/analytics',{session:staff.cookie})).data.revenue,1126.81);
  assert.equal((await req(a,'/loyalty',{session:u.cookie})).data.points,1126);
  assert.equal((await req(a,'/notifications',{session:staff.cookie})).data.unreadCount,1);
  const product={name:'Race item',category:'Timepieces',brand:'QA',price:1,originalPrice:1,stock:1,description:'Race test item',image:'/images/prod_1.webp'};
  const p=(await req(b,'/products',{method:'POST',session:staff.cookie,data:product,expected:201})).data;
  const bids=await Promise.allSettled([req(a,'/orders',{method:'POST',session:u.cookie,data:{...order,orderItems:[{productId:p._id,qty:1}],couponCode:'',idempotencyKey:crypto.randomUUID()},expected:201}),req(b,'/orders',{method:'POST',session:customer2.cookie,data:{...order,orderItems:[{productId:p._id,qty:1}],couponCode:'',idempotencyKey:crypto.randomUUID()},expected:201})]);
  assert.equal(bids.filter(r=>r.status==='fulfilled').length,1);assert.equal(db.row.data.products.find(x=>x._id===p._id).stock,0);assert.equal(db.row.data.orders.filter(o=>o.orderItems[0].productId===p._id).length,1);assert.ok(db.conflicts>=1);
 }finally{await a.stop();await b.stop();}
});
test('47 hosted system: admin stock write concurrency and retry share atomic state without duplicate adjustments',async()=>{
 const db=mockDatabase(),a=await host(db),b=await host(db);
 try{
  const staff=await login(a,OWNER_EMAIL),product=(await req(a,'/admin/inventory',{session:staff.cookie})).data.items.find(p=>p._id==='prod_1');
  const payload={changes:[{productId:product._id,delta:2}],reason:'Hosted restock QA',operationKey:crypto.randomUUID()};
  db.raceNextWrites();await Promise.all([req(a,'/admin/inventory/adjust',{method:'POST',session:staff.cookie,data:payload}),req(b,'/admin/inventory/adjust',{method:'POST',session:staff.cookie,data:payload})]);
  assert.equal(db.row.data.products.find(p=>p._id==='prod_1').stock,product.stock+2);
  assert.equal(db.row.data.stockMovements.length,1);
  await Promise.all([req(a,'/admin/inventory/adjust',{method:'POST',session:staff.cookie,data:{...payload,operationKey:crypto.randomUUID()}}),req(b,'/admin/inventory/adjust',{method:'POST',session:staff.cookie,data:{...payload,operationKey:crypto.randomUUID()}})]);
  assert.equal(db.row.data.products.find(p=>p._id==='prod_1').stock,product.stock+6);
  assert.equal((await req(b,'/admin/activity',{session:staff.cookie})).data.filter(x=>x.action==='Inventory adjusted').length,3);
  const buyer=await register(a,customer);await req(b,'/admin/inventory',{session:buyer.cookie,expected:403});
  const report=(await req(a,'/admin/reports?days=30',{session:staff.cookie})).data;assert.equal(report.revenue,0);assert.ok(report.totalUnits>=product.stock+6);
  assert.equal(db.initCount,1);assert.ok(db.conflicts>=1);
 }finally{await a.stop();await b.stop();}
});

test('Owner address correction preserves account identity, privileges, password, sessions are revoked, and collision is rejected',async()=>{
 const owner=await initialOwner(pw,LEGACY_OWNER_EMAIL),d=initialData(owner);
 d.sessions.push({userId:owner._id},{userId:'other'});d.resets.push({userId:owner._id});
 const collision=structuredClone(d);collision.users.push({_id:'other',email:OWNER_EMAIL,role:'customer'});
 assert.equal(correctOwnerEmail(collision),'conflict');assert.equal(collision.users[0].email,LEGACY_OWNER_EMAIL);
 const demoted=structuredClone(d);demoted.users[0].role='customer';assert.equal(correctOwnerEmail(demoted),'corrected');assert.equal(demoted.users[0].role,'customer');
 assert.equal(correctOwnerEmail(d),'corrected');assert.equal(d.users[0]._id,owner._id);assert.equal(d.users[0].role,'admin');assert.equal(d.users[0].passwordHash,owner.passwordHash);assert.equal(d.users[0].email,OWNER_EMAIL);assert.equal(d.sessions.length,1);assert.equal(d.resets.length,0);assert.equal(correctOwnerEmail(d),'not-needed');
 const db=mockDatabase();const a=await host(db,{ownerEmail:LEGACY_OWNER_EMAIL});let b;
 try{const old=await login(a,LEGACY_OWNER_EMAIL);assert.equal(old.data.role,'admin');const existingId=old.data._id;await a.stop();b=await host(db);const corrected=await login(b,OWNER_EMAIL);assert.equal(corrected.data._id,existingId);assert.equal(corrected.data.role,'admin');assert.equal(db.row.data.users.length,1);await login(b,LEGACY_OWNER_EMAIL,pw,401);await req(b,'/auth/profile',{session:old.cookie,expected:401});await req(b,'/auth/register',{method:'POST',data:{name:'Legacy typo',email:LEGACY_OWNER_EMAIL,password:pw},expected:409});}
 finally{if(b)await b.stop();}
});

test('Approved exact owner merge preserves customer commerce data and only the original admin credentials',async()=>{
 const owner=await initialOwner(pw,LEGACY_OWNER_EMAIL),duplicate={_id:'customer-existing',email:OWNER_EMAIL,name:'Real customer',role:'customer',passwordHash:await S.hashPassword(newPw),googleId:'google-customer',wishlist:['prod_1','prod_2'],loyaltyPoints:30,savedCart:[{productId:'prod_2',qty:2}]};
 const d=initialData(owner);d.users.push(duplicate,{_id:'unrelated',email:'other@example.test',role:'customer'});owner.wishlist=['prod_1'];owner.loyaltyPoints=20;owner.savedCart=[{productId:'prod_1',qty:1}];
 d.orders=[{_id:'old-order',user:{_id:owner._id,email:LEGACY_OWNER_EMAIL}},{_id:'customer-order',user:{_id:duplicate._id,email:OWNER_EMAIL}},{_id:'unrelated-order',user:{_id:'unrelated',email:'other@example.test'}}];
 for(const k of ['messages','returns','tickets','reviewMedia','restock'])d[k]=[{_id:k,userId:duplicate._id,productId:'prod_1'}];
 d.products[0].reviews.push({_id:'customer-review',userId:duplicate._id,rating:5});
 d.sessions=[{userId:owner._id},{userId:duplicate._id},{userId:'unrelated'}];d.resets=[{userId:duplicate._id}];
 const passwordHash=owner.passwordHash;assert.equal(correctOwnerEmail(d,{merge:true}),'merged');
 assert.equal(d.users.length,2);assert.equal(owner.email,OWNER_EMAIL);assert.equal(owner.role,'admin');assert.equal(owner.passwordHash,passwordHash);assert.equal(owner.googleId,undefined);
 assert.equal(owner.loyaltyPoints,50);assert.deepEqual(owner.wishlist,['prod_1','prod_2']);assert.equal(owner.savedCart.length,2);
 assert.equal(d.orders[0].user.email,OWNER_EMAIL);assert.equal(d.orders[1].user._id,owner._id);assert.equal(d.orders[2].user._id,'unrelated');
 for(const k of ['messages','returns','tickets','reviewMedia','restock'])assert.equal(d[k][0].userId,owner._id);
 assert.equal(d.products[0].reviews.at(-1).userId,owner._id);assert.deepEqual(d.sessions,[{userId:'unrelated'}]);assert.equal(d.resets.length,0);
 assert.equal(correctOwnerEmail(d,{merge:true}),'not-needed');assert.equal(d.ownerAccountMerge.retiredUserId,duplicate._id);assert.ok(!JSON.stringify(d.ownerAccountMerge).includes(duplicate.passwordHash));
});
test('Hosted one-time owner merge prevents old customer credentials from granting admin access and preserves existing purchases',async()=>{
 const db=mockDatabase();const a=await host(db,{ownerEmail:LEGACY_OWNER_EMAIL});let b;
 try{
  const old=await login(a,LEGACY_OWNER_EMAIL);const originalId=old.data._id;
  const customer=await req(a,'/auth/register',{method:'POST',data:{name:'Existing customer',email:OWNER_EMAIL,password:newPw},expected:201});
  await req(a,'/wishlist',{method:'POST',session:customer.cookie,data:{productId:'prod_1'}});
  await a.stop();b=await host(db);
  const admin=await login(b,OWNER_EMAIL);assert.equal(admin.data._id,originalId);assert.equal(admin.data.role,'admin');assert.equal(db.row.data.users.length,1);
  assert.equal((await req(b,'/wishlist',{session:admin.cookie})).data.length,1);
  await login(b,OWNER_EMAIL,newPw,401);await req(b,'/auth/profile',{session:customer.cookie,expected:401});await req(b,'/auth/profile',{session:old.cookie,expected:401});
 }finally{if(b)await b.stop();}
});

test('Storefront shares only public catalogue data and isolates signed-in visitors',async()=>{
 const db=mockDatabase(),app=await host(db);
 try{
  const first=await req(app,'/storefront');
  assert.equal(first.headers.get('cache-control'),'no-store');
  assert.equal(first.data.user,null);
  const reads=db.requests;
  const catalog=await req(app,'/storefront?catalog=1');
  assert.equal(db.requests-reads,1); // only the per-IP rate check
  assert.deepEqual(Object.keys(catalog.data).sort(),['categories','config','merchandising','products','settings']);
  for(const name of Object.keys(catalog.data))assert.deepEqual(catalog.data[name],(await req(app,'/'+name)).data);
  const a=await register(app,customer),b=await register(app,other);
  const profile=await req(app,'/storefront',{session:a.cookie});
  assert.equal(profile.data.user.email,customer);
  assert.equal(profile.data.user.passwordHash,undefined);
  const publicResult=await req(app,'/storefront?catalog=1',{session:a.cookie});
  assert.equal(publicResult.data.user,undefined);
  const second=await req(app,'/storefront',{session:b.cookie});
  assert.equal(second.data.user.email,other);
  assert.equal((await req(app,'/storefront')).data.user,null);
  assert.ok(!JSON.stringify(publicResult.data).includes(customer));
  assert.ok(!JSON.stringify(second.data).includes(customer));
 }finally{await app.stop();}
});

test('Concurrent writes isolate request identity, rollback, return values and inventory across instances',async()=>{
 const {AsyncLocalStorage}=require('node:async_hooks'),scope=new AsyncLocalStorage();
 const db=mockDatabase(),options={url,key,ownerFactory:()=>initialOwner(pw),request:db.fetch};
 const stores=[new SupabaseStore(options),new SupabaseStore(options)];
 await Promise.all(stores.map(s=>s.ready()));
 await stores[0].update(d=>{d.remaining=40;d.buyers=[];});
 const results=await Promise.allSettled(Array.from({length:80},(_,i)=>scope.run(i,()=>stores[i%2].update(d=>{
  assert.equal(scope.getStore(),i);
  if(!d.remaining)throw Error('sold out');
  d.remaining--;d.buyers.push(i);
  if(i%5===0)throw Error('intentional rollback');
  return d.buyers;
 }))));
 const state=await stores[0].read();
 assert.equal(state.remaining,0);assert.equal(state.buyers.length,40);
 assert.equal(new Set(state.buyers).size,40);
 for(const [id,r] of results.entries()){
  if(r.status==='rejected'){assert.match(r.reason.message,/sold out|intentional rollback/);assert.ok(!state.buyers.includes(id));}
  else{assert.equal(r.value.at(-1),id);assert.ok(state.buyers.includes(id));assert.notEqual(id%5,0);}
 }
 db.down=true;
 const failures=await Promise.allSettled(Array.from({length:4},()=>stores[0].update(d=>d.remaining++)));
 assert.ok(failures.every(x=>x.status==='rejected'&&x.reason.status===503));
 db.down=false;assert.equal((await stores[0].read()).remaining,0);
});
