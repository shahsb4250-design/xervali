'use strict';
// Override live environment configuration before loading application modules.
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0'});
const {test,before,after}=require('node:test'),assert=require('node:assert/strict');
const {createApp}=require('../server'),{Store}=require('../store'),S=require('../security'),C=require('../commerce');
const {mkdtempSync,rmSync}=require('node:fs'),os=require('node:os'),path=require('node:path'),crypto=require('node:crypto');
const pwd='TestOnly-StrongPassword-42!';
const admin={email:'owner@example.test',password:pwd},alice={email:'alice@example.test',password:pwd,name:'Alice Test'},bob={email:'bob@example.test',password:pwd,name:'Bob Test'};
const shippingAddress={name:'Test Customer',phone:'0000000000',address:'1 Test Street',city:'Test City',postalCode:'12345',country:'Test Country'};
let app,base,a,b,staff,aliceId,bobId,orderId,serial,notification,category,product,coupon;
async function start(options={}){const x=createApp({dataFile:':memory:',port:0,...options});await new Promise(r=>x.server.listen(0,'127.0.0.1',r));return {app:x,base:'http://127.0.0.1:'+x.server.address().port};}
async function stop(x){x.server.closeAllConnections();await new Promise(r=>x.server.close(r));}
async function req(route,{method='GET',data,session,headers={},expected=200,raw,at=base}={}){
 const opts={method,headers:{...headers}};if(session)opts.headers.Cookie=session;
 if(method!=='GET'&&method!=='HEAD'){opts.headers['X-Xervali-Request']=headers['X-Xervali-Request']??'1';if(method!=='DELETE'){opts.headers['Content-Type']=headers['Content-Type']||'application/json';opts.body=raw??JSON.stringify(data||{});}}
 const r=await fetch(at+route,opts);const ct=r.headers.get('content-type')||'';const value=ct.includes('application/json')?await r.json():await r.text();
 assert.equal(r.status,expected,method+' '+route+' expected '+expected+', got '+r.status+' '+JSON.stringify(value).slice(0,300));
 return {data:value,cookie:r.headers.get('set-cookie')?.split(';')[0],headers:r.headers};
}
const api=(route,opts={})=>req('/api'+route,opts);
const create=(method='Cash on delivery',items=[{productId:'prod_1',qty:1}],key=crypto.randomUUID(),couponCode='')=>({orderItems:items,shippingAddress,paymentMethod:method,idempotencyKey:key,couponCode});
before(async()=>{({app,base}=await start());const passwordHash=await S.hashPassword(pwd);app.db.update(d=>d.users.push({_id:'staff',name:'Test Owner',email:admin.email,passwordHash,role:'admin',wishlist:[],loyaltyPoints:0,createdAt:C.now()}));});
after(async()=>stop(app));
test('01 health, configuration, HTML, stylesheet, scripts, images, security headers and private path isolation',async()=>{
 const health=await api('/health');assert.equal(health.data.database,'SQLite');
 const conf=await api('/config');assert.deepEqual(conf.data.paymentMethods,['Cash on delivery']);assert.equal(conf.data.passwordRecovery,false);
 const html=await req('/');assert.match(html.data,/XERVALI/);assert.match(html.headers.get('content-security-policy'),/frame-ancestors 'none'/);assert.equal(html.headers.get('x-content-type-options'),'nosniff');
 await req('/src/main.js');await req('/src/styles.css');await req('/robots.txt');for(let i=1;i<=8;i++)await req('/images/prod_'+i+'.webp');await req('/images/hero.webp');await req('/api_server/server.js',{expected:404});await req('/.env',{expected:404});await req('/src/%2e%2e%2fapi_server%2fserver.js',{expected:404});
});
test('02 valid registration, normalization, role injection blocked, private hashes, duplicates and validation',async()=>{
 const r=await api('/auth/register',{method:'POST',data:{...alice,email:'ALICE@example.test',role:'admin',isAdmin:true},expected:201});a=r.cookie;aliceId=r.data._id;assert.equal(r.data.role,'customer');assert.equal(r.data.email,alice.email);assert.ok(!JSON.stringify(r.data).includes('passwordHash'));assert.match(r.headers.get('set-cookie'),/HttpOnly; SameSite=Strict/);
 const s=await api('/auth/register',{method:'POST',data:bob,expected:201});b=s.cookie;bobId=s.data._id;
 await api('/auth/register',{method:'POST',data:alice,expected:409});await api('/auth/register',{method:'POST',data:{name:'T',email:'bad',password:'pass'},expected:400});await api('/auth/register',{method:'POST',data:{name:'Test',email:'valid@example.test',password:'weak'},expected:400});
});
test('03 login, logout, session rotation/revocation, anonymous and forged session rejection',async()=>{
 await api('/auth/login',{method:'POST',data:{email:alice.email,password:'wrong'},expected:401});const r=await api('/auth/login',{method:'POST',data:admin});staff=r.cookie;assert.equal(r.data.role,'admin');
 const x=await api('/auth/profile',{session:a});assert.equal(x.data._id,aliceId);assert.ok(!Object.hasOwn(x.data,'passwordHash'));
 await api('/auth/profile',{expected:401});await api('/auth/profile',{session:'xervali_session='+('a'.repeat(64)),expected:401});
 const tmp=await api('/auth/login',{method:'POST',data:alice});await api('/auth/logout',{method:'POST',session:tmp.cookie});await api('/auth/profile',{session:tmp.cookie,expected:401});
 await api('/auth/google',{method:'POST',data:{credential:'fake'},expected:503});await api('/auth/forgot-password',{method:'POST',data:{email:alice.email},expected:503});
});
test('04 CSRF, origin restriction, malformed JSON and non-JSON rejected',async()=>{
 await api('/wishlist',{method:'POST',session:a,data:{productId:'prod_1'},headers:{Origin:'https://malicious.example'},expected:403});
 await api('/wishlist',{method:'POST',session:a,data:{productId:'prod_1'},headers:{'X-Xervali-Request':'0'},expected:403});
 await api('/auth/login',{method:'POST',raw:'{',expected:400});await api('/auth/login',{method:'POST',headers:{'Content-Type':'text/plain'},raw:'test',expected:415});await api('/auth/login',{method:'POST',raw:'[]',expected:400});
});
test('05 catalog, search, category, sorting, pricing filters and absent products',async()=>{
 const {data:p}=await api('/products');assert.equal(p.length,8);assert.ok(p.every(x=>x.numReviews===0&&x.rating===0));
 const {data:search}=await api('/products?search=chronograph');assert.equal(search[0]._id,'prod_1');const {data:cat}=await api('/products?category=Timepieces&sort=price-desc');assert.equal(cat.length,2);assert.ok(cat[0].price>=cat[1].price);assert.ok((await api('/products?minPrice=300&maxPrice=500')).data.every(x=>x.price>=300&&x.price<=500));await api('/products?minPrice=bad',{expected:400});await api('/products/unknown',{expected:404});assert.equal((await api('/categories')).data.length,5);
});
test('06 customer cannot administer any protected endpoint',async()=>{
 for(const route of ['/auth/users','/orders','/analytics','/notifications','/coupons','/chat/conversations','/export/orders','/export/products'])await api(route,{session:a,expected:403});
 for(const [route,method] of [['/products','POST'],['/categories','POST'],['/coupons','POST'],['/settings','PUT'],['/loyalty/award','POST'],['/notifications/read-all','PUT'],['/orders/fake/status','PUT'],['/orders/fake/confirm-cod','POST'],['/orders/fake/serial','POST']])await api(route,{method,session:a,expected:403});
});
test('07 wishlist isolation, idempotent save, real product check and removal',async()=>{
 assert.equal((await api('/wishlist',{session:a})).data.length,0);
 await api('/wishlist',{method:'POST',session:a,data:{productId:'prod_1'}});await api('/wishlist',{method:'POST',session:a,data:{productId:'prod_1'}});assert.equal((await api('/wishlist',{session:a})).data.length,1);assert.equal((await api('/wishlist',{session:b})).data.length,0);
 await api('/wishlist',{method:'POST',session:a,data:{productId:'nope'},expected:404});await api('/wishlist/prod_1',{method:'DELETE',session:a});assert.equal((await api('/wishlist',{session:a})).data.length,0);
});
test('08 cart quote and server-side price, coupon minimum, shipping and invalid quantities',async()=>{
 const r=await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'prod_1',qty:1,price:0.01}],couponCode:'WELCOME10',totalPrice:0.01}});assert.equal(r.data.itemsPrice,1250);assert.equal(r.data.discountAmount,125);assert.equal(r.data.shippingPrice,1.81);assert.equal(r.data.totalPrice,1126.81);
 const cheap=await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'prod_6',qty:1}]}});assert.equal(cheap.data.totalPrice,196.81);
 await api('/coupons/validate',{method:'POST',data:{code:'WELCOME10',orderItems:[{productId:'prod_1',qty:1}]}});await api('/coupons/validate',{method:'POST',data:{code:'LUXE50',orderItems:[{productId:'prod_6',qty:1}]},expected:400});
 for(const qty of [-1,0,1.5,'1',100])await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'prod_1',qty}]},expected:400});await api('/orders/quote',{method:'POST',data:{orderItems:[]},expected:400});await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'prod_1',qty:99}]},expected:409});await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'missing',qty:1}]},expected:404});
});
test('09 real COD order, client payment/price manipulation ignored, duplicate key idempotency and private order access',async()=>{
 const start=(await api('/products/prod_1')).data.stock;
 const data={...create('Cash on delivery',undefined,'checkout-key-1','WELCOME10'),totalPrice:0,isPaid:true,paidAt:'2026-01-01',paymentResult:{status:'succeeded'},user:{_id:bobId}};
 const r=await api('/orders',{method:'POST',session:a,data,expected:201});orderId=r.data._id;assert.equal(r.data.totalPrice,1126.81);assert.equal(r.data.isPaid,false);assert.equal(r.data.paidAt,null);assert.equal(r.data.user._id,aliceId);assert.equal((await api('/products/prod_1')).data.stock,start-1);
 const again=await api('/orders',{method:'POST',session:a,data});assert.equal(again.data._id,orderId);assert.equal((await api('/products/prod_1')).data.stock,start-1);
 await api('/orders',{method:'POST',session:a,data:{...data,orderItems:[{productId:'prod_2',qty:1}]},expected:409});
 assert.equal((await api('/orders/my',{session:a})).data.length,1);assert.equal((await api('/orders/my',{session:b})).data.length,0);await api('/orders/'+orderId,{session:b,expected:404});await api('/orders/'+orderId,{session:a});await api('/orders/'+orderId,{session:staff});
 await api('/orders',{method:'POST',session:a,data:create('Stripe'),expected:400});await api('/orders',{method:'POST',session:a,data:{...create(),shippingAddress:{}},expected:400});
});
test('10 admin delivery transitions, verified payment confirmation, loyalty, serial and verified review',async()=>{
 await api('/orders/'+orderId+'/confirm-cod',{method:'POST',session:staff,expected:409});await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Delivered'},expected:409});
 await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Shipped'},expected:409});
 await api('/orders/'+orderId+'/status',{method:'PUT',session:a,data:{status:'Packed'},expected:403});
 const packed=(await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Packed'}})).data;assert.equal(packed.status,'Packed');assert.ok(packed.packedAt);
 await api('/orders/'+orderId+'/cancel',{method:'POST',session:a,expected:409});
 await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Processing'},expected:409});
 assert.equal((await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Packed'}})).data.packedAt,packed.packedAt);
 await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Shipped'},expected:400});await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Shipped',trackingNumber:'TRACK123'}});
 await api('/orders/'+orderId+'/cancel',{method:'POST',session:a,expected:409});await api('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Delivered'}});
 const r=await api('/orders/'+orderId+'/confirm-cod',{method:'POST',session:staff});assert.equal(r.data.isPaid,true);assert.ok(r.data.paidAt);const pts=(await api('/loyalty',{session:a})).data.points;assert.equal(pts,1126);await api('/orders/'+orderId+'/confirm-cod',{method:'POST',session:staff});assert.equal((await api('/loyalty',{session:a})).data.points,pts);
 const issued=await api('/orders/'+orderId+'/serial',{method:'POST',session:staff});serial=issued.data.serialCode;assert.ok(serial);assert.equal((await api('/serial/'+serial)).data.verified,true);await api('/serial/fake',{expected:404});
 await api('/products/prod_1/reviews',{method:'POST',session:b,data:{rating:5,comment:'Fake'},expected:403});await api('/products/prod_1/reviews',{method:'POST',session:a,data:{rating:6,comment:'Invalid'},expected:400});const p=await api('/products/prod_1/reviews',{method:'POST',session:a,data:{rating:5,comment:'Verified test review'},expected:201});assert.equal(p.data.rating,5);assert.equal(p.data.numReviews,1);await api('/products/prod_1/reviews',{method:'POST',session:a,data:{rating:4,comment:'Duplicate'},expected:409});
});
test('packed order cancellation lock is atomic; admin can cancel unpaid packed order and restore stock',async()=>{
 const initial=(await api('/products/prod_2')).data.stock;
 const o=(await api('/orders',{method:'POST',session:a,data:create('Cash on delivery',[{productId:'prod_2',qty:1}]),expected:201})).data;
 await api('/orders/'+o._id+'/status',{method:'PUT',session:staff,data:{status:'Packed'}});
 const report=(await api('/admin/reports?days=7',{session:staff})).data;assert.equal(report.statuses.find(x=>x.status==='Packed').count,1);assert.ok(report.pending>=1);
 await api('/orders/'+o._id+'/cancel',{method:'POST',session:a,expected:409});
 await api('/orders/'+o._id+'/cancel',{method:'POST',session:b,expected:404});
 assert.equal((await api('/products/prod_2')).data.stock,initial-1);
 await api('/products/prod_2',{method:'DELETE',session:staff,expected:409});
 await api('/orders/'+o._id+'/status',{method:'PUT',session:staff,data:{status:'Cancelled'}});
 await api('/orders/'+o._id+'/status',{method:'PUT',session:staff,data:{status:'Cancelled'}});
 assert.equal((await api('/products/prod_2')).data.stock,initial);
 const r=(await api('/orders',{method:'POST',session:a,data:create('Cash on delivery',[{productId:'prod_2',qty:1}]),expected:201})).data;
 const action=(path,method,session,data)=>fetch(base+'/api/orders/'+r._id+path,{method,headers:{Cookie:session,'X-Xervali-Request':'1','Content-Type':'application/json'},body:JSON.stringify(data||{})});
 const [pack,cancel]=await Promise.all([action('/status','PUT',staff,{status:'Packed'}),action('/cancel','POST',a)]);
 assert.deepEqual([pack.status,cancel.status].sort(),[200,409]);
 const final=(await api('/orders/'+r._id,{session:a})).data;assert.equal(final.status,pack.status===200?'Packed':'Cancelled');
 if(final.status==='Packed')await api('/orders/'+r._id+'/status',{method:'PUT',session:staff,data:{status:'Cancelled'}});
 assert.equal((await api('/products/prod_2')).data.stock,initial);
});
test('11 cancellation restores stock exactly once; competing orders cannot oversell',async()=>{
 const p=(await api('/products/prod_7')).data;await api('/products/prod_7',{method:'PUT',session:staff,data:{stock:1}});
 const buy=async session=>{const r=await fetch(base+'/api/orders',{method:'POST',headers:{Cookie:session,'X-Xervali-Request':'1','Content-Type':'application/json'},body:JSON.stringify(create('Cash on delivery',[{productId:'prod_7',qty:1}]))});return {status:r.status,data:await r.json(),session};};
 const results=await Promise.all([buy(a),buy(b)]);assert.deepEqual(results.map(r=>r.status).sort(),[201,409]);
 assert.equal((await api('/products/prod_7')).data.stock,0);
 const winner=results.find(r=>r.status===201),o=winner.data;await api('/orders/'+o._id+'/cancel',{method:'POST',session:winner.session});await api('/orders/'+o._id+'/cancel',{method:'POST',session:winner.session});assert.equal((await api('/products/prod_7')).data.stock,1);
 await api('/products/prod_7',{method:'PUT',session:staff,data:{stock:p.stock}});
});
test('12 admin categories and product CRUD, validation and active category integrity',async()=>{
 category=(await api('/categories',{method:'POST',session:staff,data:{name:'Quality Test',description:'Test only'},expected:201})).data;
 await api('/categories',{method:'POST',session:staff,data:{name:'quality test'},expected:409});
 const payload={name:'Quality Test Product',category:category.name,brand:'Xervali',description:'Test product',price:90,originalPrice:100,stock:5,images:['/images/prod_1.webp'],isFeatured:false};
 product=(await api('/products',{method:'POST',session:staff,data:payload,expected:201})).data;assert.equal(product.rating,0);assert.equal(product.stock,5);
 await api('/products/'+product._id,{method:'PUT',session:staff,data:{price:-1},expected:400});await api('/products/'+product._id,{method:'PUT',session:staff,data:{stock:1.5},expected:400});await api('/products/'+product._id,{method:'PUT',session:staff,data:{images:['javascript:alert(1)']},expected:400});await api('/products/'+product._id,{method:'PUT',session:staff,data:{stock:9,price:85},expected:200});
 assert.equal((await api('/products/'+product._id)).data.stock,9);await api('/categories/'+category._id,{method:'DELETE',session:staff,expected:409});await api('/products/'+product._id,{method:'DELETE',session:staff});await api('/products/'+product._id,{expected:404});await api('/categories/'+category._id,{method:'DELETE',session:staff});
});
test('13 coupon administration, invalid percentages and expiration, flat discount capped',async()=>{
 const payload={code:'QA100',discountType:'percentage',discountValue:100,minPurchase:0,expiryDate:'2099-12-31'};
 await api('/coupons',{method:'POST',session:staff,data:{...payload,discountValue:101},expected:400});await api('/coupons',{method:'POST',session:staff,data:{...payload,discountValue:-5},expected:400});await api('/coupons',{method:'POST',session:staff,data:{...payload,expiryDate:'2000-01-01'},expected:400});await api('/coupons',{method:'POST',session:staff,data:{...payload,expiryDate:'2099-02-30'},expected:400});
 coupon=(await api('/coupons',{method:'POST',session:staff,data:payload,expected:201})).data;assert.equal((await api('/coupons',{session:staff})).data.some(x=>x.code==='QA100'),true);
 const quote=(await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'prod_6',qty:1}],couponCode:'QA100'}})).data;assert.equal(quote.totalPrice,1.81);await api('/coupons/'+coupon._id,{method:'DELETE',session:staff});await api('/orders/quote',{method:'POST',data:{orderItems:[{productId:'prod_6',qty:1}],couponCode:'QA100'},expected:400});
});
test('14 chat conversation privacy, sender identity and moderator reply',async()=>{
 const msg=await api('/chat/send',{method:'POST',session:a,data:{text:'Test message',sender:'admin',targetUserId:bobId},expected:201});assert.equal(msg.data.sender,'customer');assert.equal(msg.data.userId,aliceId);
 await api('/chat/messages/'+aliceId,{session:b,expected:403});assert.equal((await api('/chat/my',{session:b})).data.length,0);await api('/chat/conversations',{session:staff});await api('/chat/send',{method:'POST',session:staff,data:{targetUserId:aliceId,text:'Test reply'},expected:201});assert.equal((await api('/chat/my',{session:a})).data.length,2);assert.equal((await api('/chat/messages/'+aliceId,{session:staff})).data.length,2);
});
test('15 notifications, reports, user list, safe CSV and store settings',async()=>{
 const r=await api('/notifications',{session:staff});assert.ok(r.data.unreadCount>=2);notification=r.data.notifications[0]._id;await api('/notifications/'+notification+'/read',{method:'PUT',session:staff});assert.equal((await api('/notifications/read-all',{method:'PUT',session:staff})).data.unreadCount,0);
 const stats=(await api('/analytics',{session:staff})).data;assert.equal(stats.revenue,1126.81);assert.equal(stats.paidOrders,1);
 const users=(await api('/auth/users',{session:staff})).data;assert.equal(users.length,3);assert.ok(users.every(u=>!Object.hasOwn(u,'passwordHash')));await api('/loyalty/award',{method:'POST',session:staff,data:{userId:bobId,points:10}});assert.equal((await api('/loyalty',{session:b})).data.points,10);
 const csv=await api('/export/orders',{session:staff});assert.match(csv.data,/Order.*Customer/);assert.match(csv.headers.get('content-disposition'),/attachment/);
 const inj=(await api('/products',{method:'POST',session:staff,data:{name:'=FORMULA()',category:'Timepieces',price:10,stock:1,description:'test'},expected:201})).data;assert.match((await api('/export/products',{session:staff})).data,/"'=FORMULA\(\)"/);await api('/products/'+inj._id,{method:'DELETE',session:staff});
 await api('/settings',{method:'PUT',session:staff,data:{announcement:'Quality assurance',bannerActive:false,unknown:'secret'}});const settings=(await api('/settings')).data;assert.equal(settings.announcement,'Quality assurance');assert.equal(settings.bannerActive,false);assert.ok(!Object.hasOwn(settings,'unknown'));
});
test('16 genuine TOTP enrollment, no secret exposure, MFA required, replay blocked and disable',async()=>{
 const setup=(await api('/2fa/setup',{method:'POST',session:staff,data:{password:pwd}})).data;assert.match(setup.secret,/^[A-Z2-7]{32}$/);assert.notEqual(app.db.read().users.find(u=>u._id==='staff').pendingTotp.secret,setup.secret);
 await api('/2fa/enable',{method:'POST',session:staff,data:{code:'wrong'},expected:400});
 const step=Math.floor(Date.now()/30000),code=S.totp(setup.secret,step-1);
 await api('/2fa/enable',{method:'POST',session:staff,data:{code}});await api('/auth/profile',{session:staff,expected:401});await api('/auth/login',{method:'POST',data:admin,expected:428});await api('/auth/login',{method:'POST',data:{...admin,code},expected:401});
 // Use the next permitted time window; no arbitrary demo code is accepted.
 const next=S.totp(setup.secret,step);staff=(await api('/auth/login',{method:'POST',data:{...admin,code:next}})).cookie;
 const status=(await api('/2fa/status',{session:staff})).data;assert.deepEqual(status,{enabled:true});await api('/2fa/disable',{method:'POST',session:staff,data:{password:pwd,code:next},expected:401});await api('/2fa/disable',{method:'POST',session:staff,data:{password:pwd,code:S.totp(setup.secret,step+1)}});await api('/auth/profile',{session:staff,expected:401});staff=(await api('/auth/login',{method:'POST',data:admin})).cookie;assert.equal((await api('/2fa/status',{session:staff})).data.enabled,false);
});
test('17 rate limiting rejects repeated login failures',async()=>{
 for(let i=0;i<8;i++)await api('/auth/login',{method:'POST',data:{email:'lockout@example.test',password:'wrong'},expected:401});await api('/auth/login',{method:'POST',data:{email:'lockout@example.test',password:'wrong'},expected:429});
});
test('18 durable SQLite state and transactional rollback',()=>{
 const dir=mkdtempSync(path.join(os.tmpdir(),'xervali-test-')),file=path.join(dir,'test.sqlite');try{let s=new Store(file);s.update(d=>{d.products[0].stock=3;});assert.throws(()=>s.update(d=>{d.products[0].stock=0;throw Error('rollback')}));s.close();s=new Store(file);assert.equal(s.read().products[0].stock,3);s.close();}finally{rmSync(dir,{recursive:true,force:true});}
});
test('19 Stripe configured sandbox mock: stable checkout, raw signature, amount matching, successful replay, expired order stock release',async()=>{
 const secret='test-webhook-secret',calls=[];const {app:x,base:at}=await start({stripeKey:'sk_test_fake',stripeWebhook:secret,origin:'https://store.example.test',fetch:async(url,opts)=>{calls.push({url,opts});return Response.json({id:'cs_test_'+calls.length,url:'https://checkout.stripe.com/c/pay/cs_test_'+calls.length});}});
 const ar=(route,opts={})=>api(route,{...opts,at});
 try{
  const t=await ar('/auth/register',{method:'POST',data:{...alice,email:'stripe@example.test'},expected:201});const session=t.cookie;
  const o=(await ar('/orders',{method:'POST',session,data:create('Stripe'),expected:201})).data;assert.equal(o.isPaid,false);assert.equal(o.status,'Awaiting payment');
  const first=(await ar('/orders/'+o._id+'/checkout',{method:'POST',session})).data;const second=(await ar('/orders/'+o._id+'/checkout',{method:'POST',session})).data;assert.equal(first.url,second.url);assert.equal(calls.length,1);assert.equal(calls[0].opts.body.get('line_items[0][price_data][unit_amount]'),'125181');
  await ar('/orders/'+o._id+'/cancel',{method:'POST',session,expected:409});
  const send=async(event,expected=200,valid=true)=>{const raw=JSON.stringify(event),t=Math.floor(Date.now()/1000),sig=crypto.createHmac('sha256',secret).update(t+'.'+raw).digest('hex');return ar('/payments/stripe/webhook',{method:'POST',raw,headers:{'stripe-signature':'t='+t+',v1='+(valid?sig:'bad')},expected});};
  const event={id:'evt_1',type:'checkout.session.completed',data:{object:{id:'cs_test_1',metadata:{order_id:o._id},currency:'usd',amount_total:125181,payment_status:'paid'}}};
  await send(event,400,false);await send({...event,data:{object:{...event.data.object,amount_total:1}}},409);
  assert.equal((await ar('/orders/'+o._id,{session})).data.isPaid,false);await send(event);await send(event);
  assert.equal((await ar('/orders/'+o._id,{session})).data.isPaid,true);assert.equal((await ar('/loyalty',{session})).data.points,1251);
  const stock=(await ar('/products/prod_1')).data.stock;const expired=(await ar('/orders',{method:'POST',session,data:create('Stripe'),expected:201})).data;await ar('/orders/'+expired._id+'/checkout',{method:'POST',session});await send({id:'evt_2',type:'checkout.session.expired',data:{object:{id:'cs_test_2',metadata:{order_id:expired._id},currency:'usd',amount_total:125181,payment_status:'unpaid'}}});assert.equal((await ar('/products/prod_1')).data.stock,stock);assert.equal((await ar('/orders/'+expired._id,{session})).data.status,'Cancelled');
 }finally{await stop(x);}
});
test('20 Google signature/audience verification with isolated generated key; rejects spoofing and account takeover',async()=>{
 const keys=crypto.generateKeyPairSync('rsa',{modulusLength:2048});const jwk=keys.publicKey.export({format:'jwk'});jwk.kid='test-key';
 const issue=(claims={})=>{const h=Buffer.from(JSON.stringify({alg:'RS256',kid:'test-key'})).toString('base64url'),p=Buffer.from(JSON.stringify({iss:'https://accounts.google.com',aud:'test-client',exp:Math.floor(Date.now()/1000)+600,email_verified:true,sub:'google-123',email:'google@example.test',name:'Google Test',...claims})).toString('base64url');return h+'.'+p+'.'+crypto.sign('RSA-SHA256',Buffer.from(h+'.'+p),keys.privateKey).toString('base64url');};
 const {app:x,base:at}=await start({googleClientId:'test-client',fetch:async()=>Response.json({keys:[jwk]})});
 try{const r=await api('/auth/google',{method:'POST',at,data:{credential:issue()}});assert.equal(r.data.role,'customer');await api('/auth/google',{method:'POST',at,data:{credential:issue({aud:'wrong'})},expected:401});await api('/auth/google',{method:'POST',at,data:{credential:issue({email_verified:false})},expected:401});await api('/auth/google',{method:'POST',at,data:{credential:issue({exp:1})},expected:401});await api('/auth/google',{method:'POST',at,data:{credential:issue().slice(0,-3)+'abc'},expected:401});await api('/auth/register',{method:'POST',at,data:alice,expected:201});await api('/auth/google',{method:'POST',at,data:{credential:issue({email:alice.email,sub:'different-id'})},expected:409});}finally{await stop(x);}
});
test('21 password recovery mock email provider, token one-time use and prior sessions revoked',async()=>{
 let mail;const {app:x,base:at}=await start({origin:'https://store.example.test',resendKey:'test-key',resetFrom:'test@example.test',fetch:async(url,opts)=>{mail=JSON.parse(opts.body);return Response.json({id:'email-test'});}});
 try{const u=await api('/auth/register',{method:'POST',at,data:alice,expected:201});const {data:{challenge}}=await api('/auth/forgot-password',{method:'POST',at,data:{email:alice.email}});assert.equal(mail.to[0],alice.email);const code=mail.text.match(/code is: (\d{6})/)[1];await api('/auth/reset-password',{method:'POST',at,data:{challenge,code,password:'NewTestPassword-123!'}});await api('/auth/profile',{at,session:u.cookie,expected:401});await api('/auth/reset-password',{method:'POST',at,data:{challenge,code,password:pwd},expected:400});await api('/auth/login',{method:'POST',at,data:alice,expected:401});await api('/auth/login',{method:'POST',at,data:{email:alice.email,password:'NewTestPassword-123!'}});}finally{await stop(x);}
});
test('25 oversized requests and invalid paths rejected without leaking server internals',async()=>{
 await api('/auth/login',{method:'POST',raw:JSON.stringify({data:'a'.repeat(70000)}),expected:413});
 await req('/src/%ZZ',{expected:400});
 const r=await api('/health');assert.equal(r.data.status,'online');
});
test('26 production build serves local assets, HSTS and secure session cookie',async()=>{
 const {app:x,base:at}=await start({production:true,origin:'https://store.example.test',cod:true,encryptionKey:crypto.randomBytes(32).toString('hex')});
 try{const r=await req('/',{at});assert.match(r.data,/XERVALI/);assert.equal(r.headers.get('strict-transport-security'),'max-age=31536000');await req('/src/main.js',{at});await req('/src/styles.css',{at});await req('/images/hero.webp',{at});const u=await api('/auth/register',{method:'POST',at,data:{...alice,email:'prod@example.test'},expected:201});assert.match(u.headers.get('set-cookie'),/Secure/);await api('/auth/register',{method:'POST',at,data:{...alice,email:'evil@example.test'},headers:{Origin:'http://store.example.test'},expected:403});}finally{await stop(x);}
});
test('27 HTTP concurrency smoke test: 60 parallel catalog/health reads return valid JSON',async()=>{
 const {app:x,base:at}=await start();try{
  const elapsed=await Promise.all(Array.from({length:60},async(_,i)=>{const t=performance.now();const r=await api(i%2?'/products':'/health',{at});assert.ok(i%2?Array.isArray(r.data):r.data.status==='online');return performance.now()-t;}));
  elapsed.sort((a,b)=>a-b);console.log('Local 60-request read concurrency p95: '+Math.round(elapsed[Math.ceil(elapsed.length*.95)-1])+' ms (smoke test, not a capacity benchmark).');
 }finally{await stop(x);}
});
test('28 failed Stripe provider request leaves unpaid reservation and safe retry with stable provider idempotency key',async()=>{
 let calls=0,keys=[];
 const {app:x,base:at}=await start({stripeKey:'sk_test_fake',stripeWebhook:'test_secret',origin:'https://store.example.test',fetch:async(url,opts)=>{keys.push(opts.headers['Idempotency-Key']);if(++calls===1)return Response.json({error:'temporary'},{status:503});return Response.json({id:'cs_test_retry',url:'https://checkout.stripe.com/c/pay/cs_test_retry'});}});
 try{
  const user=await api('/auth/register',{method:'POST',at,data:alice,expected:201}),session=user.cookie;
  const o=(await api('/orders',{method:'POST',at,session,data:create('Stripe'),expected:201})).data;
  await api('/orders/'+o._id+'/checkout',{method:'POST',at,session,expected:502});
  assert.equal((await api('/orders/'+o._id,{at,session})).data.isPaid,false);
  await api('/orders/'+o._id+'/checkout',{method:'POST',at,session});
  assert.equal(keys[0],keys[1]);assert.equal((await api('/orders/'+o._id,{at,session})).data.status,'Awaiting payment');
 }finally{await stop(x);}
});
test('29 TOTP RFC test vector, encryption integrity and stale webhook rejection',()=>{
 // RFC 6238 SHA-1 secret, 8-digit test vector reduced modulo 10^6.
 assert.equal(S.totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ',1),'287082');
 const k=crypto.randomBytes(32),secret=S.makeTotp(),encoded=S.encryptSecret(secret,k);assert.notEqual(encoded,secret);assert.equal(S.decryptSecret(encoded,k),secret);assert.throws(()=>S.decryptSecret(encoded,crypto.randomBytes(32)));
 const raw=Buffer.from('{}'),t=Math.floor(Date.now()/1000)-600,s='test-webhook';const sig=crypto.createHmac('sha256',s).update(t+'.').update(raw).digest('hex');assert.equal(S.verifyStripeSignature(raw,'t='+t+',v1='+sig,s),false);
});

test('30 owner Google client ID default reaches API; GIS headers and explicit disable verified',async()=>{
 const saved=process.env.GOOGLE_CLIENT_ID;delete process.env.GOOGLE_CLIENT_ID;
 try{
  const {app:x,base:at}=await start();
  try{
   const id=require('../data/oauth-config.json').googleClientId;
   assert.match(id,/^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/);
   assert.equal((await api('/config',{at})).data.googleClientId,id);
   const r=await req('/',{at});
   assert.equal(r.headers.get('cross-origin-opener-policy'),'same-origin-allow-popups');
   assert.equal(r.headers.get('referrer-policy'),'no-referrer-when-downgrade');
   assert.match(r.headers.get('content-security-policy'),/https:\/\/accounts\.google\.com\/gsi\/client/);
   await api('/auth/google',{at,method:'POST',data:{credential:'invalid-token'},expected:401});
  }finally{await stop(x);}
 }finally{process.env.GOOGLE_CLIENT_ID=saved;}
 const disabled=await api('/config');assert.equal(disabled.data.googleClientId,null);
});
test('62 recovery: generic responses, malformed token, delivery failure preserves previous valid link, throttling and session revocation',async()=>{
 let sent=[],failed=false;
 const {app:x,base:at}=await start({origin:'https://store.example.test',resendKey:'test-key',resetFrom:'qa@example.test',recoveryResendMs:0,fetch:async(url,opts)=>{assert.equal(url,'https://api.resend.com/emails');const mail=JSON.parse(opts.body);if(failed)return new Response('unavailable',{status:503});sent.push(mail);return Response.json({id:'email-test'});}});
 try{
  const reg=await api('/auth/register',{method:'POST',at,data:alice,expected:201});
  const unknown=await api('/auth/forgot-password',{method:'POST',at,data:{email:'not-registered@example.test'}});assert.equal(sent.length,0);
  const known=await api('/auth/forgot-password',{method:'POST',at,data:{email:alice.email}});assert.equal(known.data.message,unknown.data.message);assert.equal(known.data.expiresIn,unknown.data.expiresIn);assert.match(known.data.challenge,/^[a-f0-9]{64}$/);assert.match(unknown.data.challenge,/^[a-f0-9]{64}$/);assert.equal(sent.length,1);
  const challenge=known.data.challenge,code=sent[0].text.match(/code is: (\d{6})/)[1];assert.ok(!JSON.stringify(x.db.read().resets).includes(challenge));assert.equal(x.db.read().resets[0].hash.length,64);
  failed=true;await api('/auth/forgot-password',{method:'POST',at,data:{email:alice.email}});assert.equal(x.db.read().resets.length,1);
  await api('/auth/forgot-password',{method:'POST',at,data:{email:alice.email}});
  await api('/auth/forgot-password',{method:'POST',at,data:{email:alice.email},expected:429});
  await api('/auth/reset-password',{method:'POST',at,data:{token:'z'.repeat(64),password:pwd},expected:400});
  await api('/auth/reset-password',{method:'POST',at,data:{challenge,code,password:'weak'},expected:400});
  await api('/auth/reset-password',{method:'POST',at,data:{challenge,code,password:'New-Password-Only-Test!'}});
  assert.equal(x.db.read().resets.length,0);
  await api('/auth/profile',{at,session:reg.cookie,expected:401});
  await api('/auth/login',{method:'POST',at,data:{email:alice.email,password:'New-Password-Only-Test!'}});
 }finally{await stop(x);}
});
