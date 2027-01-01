'use strict';
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0',OPENAI_API_KEY:'',OPENAI_MODEL:''});
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createApp}=require('../server'),S=require('../security'),C=require('../commerce'),M=require('../media'),I=require('../integrations');
const pw='V4-Test-Only-Password-42!',buyerEmail='buyer@v4.test',adminEmail='admin@v4.test';
let app,base,admin,buyer,customerId,variantProduct,orderId,returnId;
const file=fs.readFileSync(path.join(__dirname,'../../public/images/prod_1.webp')),data=file.toString('base64');
async function req(url,{method='GET',session,body,expected=200}={}){const r=await fetch(base+'/api'+url,{method,headers:{...(session?{Cookie:session}:{}),...(method==='GET'?{}:{'Content-Type':'application/json','X-Xervali-Request':'1'})},body:(method==='GET'||method==='DELETE')?undefined:JSON.stringify(body||{})});if(r.status!==expected){throw Error(method+' '+url+' expected '+expected+' got '+r.status+' '+await r.text())}const result=r.headers.get('content-type')?.includes('application/json')?await r.json():Buffer.from(await r.arrayBuffer());return {result,session:r.headers.get('set-cookie')?.split(';')[0],headers:r.headers};}
const addr={name:'QA Buyer',address:'1 Test Avenue',city:'Lahore',postalCode:'12345',country:'Pakistan',phone:'1234567'};
before(async()=>{app=createApp({dataFile:':memory:'});const passwordHash=await S.hashPassword(pw);app.db.update(d=>d.users.push({_id:'v4admin',name:'QA Administrator',email:adminEmail,passwordHash,role:'admin',wishlist:[],createdAt:C.now()}));await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;admin=(await req('/auth/login',{method:'POST',body:{email:adminEmail,password:pw}})).session;const u=await req('/auth/register',{method:'POST',body:{email:buyerEmail,name:'QA Buyer',password:pw},expected:201});buyer=u.session;customerId=u.result._id;});
after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));});
test('50 media upload: authenticated admin only, file signature validation, persistent reference and exact image bytes',async()=>{
 await req('/media/upload',{method:'POST',body:{data},expected:401});await req('/media/upload',{method:'POST',session:buyer,body:{data},expected:403});await req('/media/upload',{method:'POST',session:admin,body:{data:Buffer.from('<svg onload=alert(1)>').toString('base64')},expected:400});
 const a=(await req('/media/upload',{method:'POST',session:admin,body:{data},expected:201})).result;
 const image=await fetch(base+a.url);assert.equal(image.headers.get('content-type'),'image/webp');assert.deepEqual(Buffer.from(await image.arrayBuffer()),file);
 variantProduct=(await req('/products',{method:'POST',session:admin,expected:201,body:{name:'QA Variant Product',brand:'QA',category:'Timepieces',description:'Local upload demo',price:30,originalPrice:40,stock:0,images:[a.url],unitCost:10,variants:[{name:'Black / L',stock:2,price:30},{name:'Blue / XL',stock:3,price:40}]}})).result;assert.equal(variantProduct.images[0],a.url);assert.equal(variantProduct.stock,5);assert.equal(variantProduct.variants.length,2);
 const pub=(await req('/products/'+variantProduct._id)).result;assert.equal(pub.unitCost,undefined);
});
test('51 hosted Storage provisioning and binary object upload use server-only key and public asset URL',async()=>{
 let bucket=false,uploads=0;const hosted=M.createMedia({dataFile:':memory:',supabaseUrl:'https://example.supabase.co',supabaseKey:'sb_secret_only_test',mediaFetch:async(url,o)=>{
 assert.equal(o.headers.apikey,'sb_secret_only_test');assert.equal(o.headers.Authorization,undefined);assert.ok(url.startsWith('https://example.supabase.co/storage/v1/'));
 if(url.endsWith('/bucket/'+M.BUCKET)&&o.method==='GET')return Response.json({public:true},{status:bucket?200:404});
 if(url.endsWith('/bucket')&&o.method==='POST'){assert.equal(JSON.parse(o.body).public,true);bucket=true;return Response.json({name:M.BUCKET});}
 if(url.includes('/object/'+M.BUCKET+'/')){assert.equal(o.headers['Content-Type'],'image/webp');assert.deepEqual(o.body,file);uploads++;return Response.json({Key:'test'});}throw Error('Unexpected Storage request');}});
 const a=await hosted.upload({data});assert.match(a.url,/\/storage\/v1\/object\/public\/xervali-public-media\/.+\.webp$/);await hosted.upload({data});assert.equal(uploads,2);assert.ok(bucket);
});
test('52 all banner slots: validation, independent edits, schedule and public settings, no role escalation',async()=>{
 const b={slot:'hero2',title:'New hero two',label:'Holiday',description:'A new image',image:variantProduct.images[0],cta:'Shop',href:'shop',enabled:true};
 await req('/admin/banners',{method:'PUT',session:buyer,body:b,expected:403});
 await req('/admin/banners',{method:'PUT',session:admin,body:b});
 await req('/admin/banners',{method:'PUT',session:admin,body:{...b,slot:'collection-Timepieces',title:'New timepieces'}});
 await req('/admin/banners',{method:'PUT',session:admin,body:{...b,slot:'hero3',href:'javascript:alert(1)'},expected:400});
 await req('/admin/banners',{method:'PUT',session:admin,body:{...b,slot:'shop',startsAt:'2030-01-01',endsAt:'2029-01-01'},expected:400});
 const s=(await req('/settings')).result;assert.equal(s.banners.hero2.title,'New hero two');assert.equal(s.banners['collection-Timepieces'].title,'New timepieces');assert.equal(s.banners.hero3,undefined);
});
test('53 variants: require exact variant, independent stock and prices, reserve and cancel, reject stock inconsistencies',async()=>{
 const productId=variantProduct._id,variantId=variantProduct.variants[1]._id,items=[{productId,variantId,qty:2}];await req('/orders/quote',{method:'POST',body:{orderItems:[{productId,qty:1}]},expected:400});
 const q=(await req('/orders/quote',{method:'POST',body:{orderItems:items}})).result;assert.equal(q.itemsPrice,80);assert.equal(q.orderItems[0].unitCost,undefined);
 const o=(await req('/orders',{method:'POST',session:buyer,expected:201,body:{orderItems:items,shippingAddress:addr,paymentMethod:'Cash on delivery',idempotencyKey:crypto.randomUUID()}})).result;assert.equal(o.orderItems[0].name,'QA Variant Product — Blue / XL');assert.equal(o.orderItems[0].unitCost,undefined);
 let p=(await req('/products/'+productId)).result;assert.equal(p.stock,3);assert.equal(p.variants[1].stock,1);
 await req('/products/'+productId,{method:'PUT',session:admin,body:{variants:[]},expected:409});
 await req('/admin/inventory/adjust',{method:'POST',session:admin,body:{changes:[{productId,delta:1}],reason:'QA',operationKey:crypto.randomUUID()},expected:400});
 await req('/orders/'+o._id+'/cancel',{method:'POST',session:buyer});p=(await req('/products/'+productId)).result;assert.equal(p.stock,5);assert.equal(p.variants[1].stock,3);
});
test('54 business config: rates, city-specific quote, manual transfer enablement and verified settlement',async()=>{
 await req('/admin/business',{method:'PUT',session:buyer,body:{},expected:403});
 await req('/admin/business',{method:'PUT',session:admin,body:{rates:{PKR:280,EUR:.9},deliveryCities:[{city:'Lahore',fee:4}],whatsapp:'923001234567',seoTitle:'Xervali test',seoDescription:'Meta description',transferInstructions:'Test merchant payment instructions'}});
 const s=(await req('/settings')).result;assert.equal(s.rates.PKR,280);assert.equal(s.deliveryCities[0].fee,4);
 assert.ok((await req('/config')).result.paymentMethods.includes('JazzCash (manual)'));
 const items=[{productId:variantProduct._id,variantId:variantProduct.variants[0]._id,qty:1}];
 const q=(await req('/orders/quote',{method:'POST',body:{orderItems:items,shippingAddress:addr}})).result;assert.equal(q.totalPrice,34);
 await req('/orders',{method:'POST',session:buyer,body:{orderItems:items,shippingAddress:addr,paymentMethod:'Bank transfer',expectedTotal:45,idempotencyKey:crypto.randomUUID()},expected:409});
 const o=(await req('/orders',{method:'POST',session:buyer,body:{orderItems:items,shippingAddress:addr,paymentMethod:'Bank transfer',expectedTotal:34,idempotencyKey:crypto.randomUUID()},expected:201})).result;orderId=o._id;assert.equal(o.status,'Awaiting payment');assert.equal(o.isPaid,false);
 await req('/orders/'+orderId+'/confirm-transfer',{method:'POST',session:buyer,body:{reference:'QA-REF'},expected:403});
 await req('/orders/'+orderId+'/status',{method:'PUT',session:admin,body:{status:'Shipped',trackingNumber:'QA'},expected:409});
 await req('/orders/'+orderId+'/confirm-transfer',{method:'POST',session:admin,body:{reference:'QA-REF'}});
 await req('/orders/'+orderId+'/status',{method:'PUT',session:admin,body:{status:'Shipped',trackingNumber:'QA',trackingUrl:'https://courier.example/track'}});
 await req('/orders/'+orderId+'/status',{method:'PUT',session:admin,body:{status:'Delivered'}});
 const paid=(await req('/orders/'+orderId,{session:buyer})).result;assert.equal(paid.isPaid,true);assert.equal(paid.trackingUrl,'https://courier.example/track');
});
test('55 finance, expenses, suppliers and receiving stock: precise calculations and purchase history',async()=>{
 const f=(await req('/admin/finance',{session:admin})).result;assert.equal(f.revenue,30);assert.equal(f.knownCost,10);assert.equal(f.estimatedProfit,20);
 await req('/admin/expenses',{method:'POST',session:admin,body:{description:'Packaging',amount:3.5}});assert.equal((await req('/admin/finance',{session:admin})).result.estimatedProfit,16.5);
 const sup=(await req('/admin/suppliers',{method:'POST',session:admin,body:{name:'QA Supplier',contact:'test@example.test'}})).result;const stock=(await req('/products/prod_1')).result.stock;
 await req('/admin/purchases',{method:'POST',session:admin,body:{supplierId:sup._id,productId:'prod_1',qty:2,cost:20}});
 assert.equal((await req('/products/prod_1')).result.stock,stock+2);assert.equal((await req('/admin/suppliers',{session:admin})).result.purchases.length,1);
});
test('56 review attachments and return/refund workflow: verified purchase only and controlled transitions',async()=>{
 await req('/media/review/prod_1',{method:'POST',session:buyer,body:{data},expected:403});
 const a=(await req('/media/review/'+variantProduct._id,{method:'POST',session:buyer,body:{data},expected:201})).result;
 await req('/products/'+variantProduct._id+'/reviews',{method:'POST',session:buyer,body:{rating:5,comment:'Great',media:['https://invalid.example/test.webp']},expected:400});
 const p=(await req('/products/'+variantProduct._id+'/reviews',{method:'POST',session:buyer,body:{rating:5,comment:'Great',media:[a.url]},expected:201})).result;assert.equal(p.reviews[0].media[0].url,a.url);
 const r=(await req('/returns',{method:'POST',session:buyer,body:{orderId,reason:'Requesting QA return'},expected:201})).result;returnId=r._id;
 await req('/admin/returns/'+returnId,{method:'PUT',session:admin,body:{status:'Refund recorded',confirmed:true},expected:409});
 await req('/admin/returns/'+returnId,{method:'PUT',session:admin,body:{status:'Approved'}});
 await req('/admin/returns/'+returnId,{method:'PUT',session:admin,body:{status:'Received'}});
 await req('/admin/returns/'+returnId,{method:'PUT',session:admin,body:{status:'Refund recorded'},expected:400});
 await req('/admin/returns/'+returnId,{method:'PUT',session:admin,body:{status:'Refund recorded',confirmed:true}});
 assert.ok((await req('/orders/'+orderId,{session:buyer})).result.refundedAt);assert.equal((await req('/admin/finance',{session:admin})).result.revenue,0);
});
test('57 ticket threads, restock watchlist and cross-device cart remain isolated by account',async()=>{
 const t=(await req('/tickets',{method:'POST',session:buyer,body:{subject:'Support QA',text:'Need help'},expected:201})).result;
 const other=(await req('/auth/register',{method:'POST',body:{name:'Second Buyer',email:'other@v4.test',password:pw},expected:201})).session;
 await req('/tickets/'+t._id+'/reply',{method:'POST',session:other,body:{text:'Intruding'},expected:404});
 await req('/tickets/'+t._id+'/reply',{method:'POST',session:admin,body:{text:'We can help'}});
 assert.equal((await req('/tickets',{session:buyer})).result[0].messages.length,2);
 await req('/restock',{method:'POST',session:buyer,body:{productId:'prod_1'},expected:409});await req('/products/prod_1',{method:'PUT',session:admin,body:{stock:0}});
 await req('/restock',{method:'POST',session:buyer,body:{productId:'prod_1'}});assert.equal((await req('/restock',{session:buyer})).result[0].available,false);
 await req('/products/prod_1',{method:'PUT',session:admin,body:{stock:4}});assert.equal((await req('/restock',{session:buyer})).result[0].available,true);assert.equal((await req('/restock',{session:other})).result.length,0);
 await req('/cart/saved',{method:'PUT',session:buyer,body:{items:[{productId:'prod_1',qty:1}],recovery:true}});
 assert.equal((await req('/cart/saved',{session:buyer})).result.items.length,1);assert.equal((await req('/cart/saved',{session:other})).result.items.length,0);
 app.db.update(d=>{d.users.find(x=>x._id===customerId).cartUpdatedAt='2020-01-01T00:00:00Z'});
 assert.equal((await req('/admin/abandoned',{session:admin})).result.length,1);
 await req('/admin/abandoned/'+customerId+'/remind',{method:'POST',session:admin,expected:503});
});
test('58 restricted staff: permission grant, revocation, mixed-route restrictions, account sessions',async()=>{
 const other=(await req('/auth/register',{method:'POST',body:{name:'Catalog Staff',email:'staff@v4.test',password:pw},expected:201})).result;
 await req('/auth/users/'+other._id+'/role',{method:'PUT',session:admin,body:{role:'admin',password:pw}});
 let staff=(await req('/auth/login',{method:'POST',body:{email:'staff@v4.test',password:pw}})).session;
 await req('/auth/staff/'+other._id,{method:'PUT',session:admin,body:{password:pw,permissions:['catalog']}});
 await req('/admin/products',{session:staff,expected:401});
 staff=(await req('/auth/login',{method:'POST',body:{email:'staff@v4.test',password:pw}})).session;
 assert.deepEqual((await req('/auth/profile',{session:staff})).result.staffPermissions,['catalog']);
 await req('/admin/products',{session:staff});await req('/admin/finance',{session:staff,expected:403});await req('/auth/users',{session:staff,expected:403});await req('/orders/'+orderId,{session:staff,expected:404});
 await req('/auth/staff/v4admin',{method:'PUT',session:staff,body:{password:pw,permissions:['catalog']},expected:403});
 const sessions=(await req('/auth/sessions',{session:buyer})).result.sessions;assert.ok(sessions[0].id&&!Object.hasOwn(sessions[0],'hash'));
 const extra=(await req('/auth/login',{method:'POST',body:{email:buyerEmail,password:pw}})).session;const all=(await req('/auth/sessions',{session:buyer})).result.sessions;
 await req('/auth/sessions/'+all.find(x=>!x.current).id,{method:'DELETE',session:buyer});await req('/auth/profile',{session:extra,expected:401});
});
test('59 bulk import atomicity, backup safe data and non-destructive recovery, scheduled coupon',async()=>{
 const p={name:'QA Imported',category:'Timepieces',brand:'QA',description:'Import',price:25,stock:1};
 await req('/admin/products/import',{method:'POST',session:admin,body:{items:[p,{...p,price:-1}]},expected:400});assert.ok(!(await req('/products')).result.some(x=>x.name===p.name));
 await req('/admin/products/import',{method:'POST',session:admin,body:{items:[p]}});assert.equal((await req('/products')).result.filter(x=>x.name===p.name).length,1);
 const backup=(await req('/admin/backup',{session:admin})).result;assert.equal(backup.version,1);assert.equal(backup.users,undefined);assert.equal(backup.orders,undefined);
 const r=(await req('/admin/backup/restore',{method:'POST',session:admin,body:backup})).result;assert.equal(r.count,0);
 await req('/coupons',{method:'POST',session:admin,body:{code:'FUTUREQA',discountType:'percentage',discountValue:10,expiryDate:'2099-12-31',startsAt:'2099-01-01T00:00:00Z'},expected:201});
 await req('/orders/quote',{method:'POST',body:{orderItems:[{productId:'prod_1',qty:1}],couponCode:'FUTUREQA'},expected:400});
});
test('60 optional AI and email integration: simulated provider outputs and secret isolation',async()=>{
 const config={openaiModel:'test-model',openaiKey:'test-only',resendKey:'test-resend',resetFrom:'store@example.test',origin:'https://store.example.test'};
 const result=await I.shoppingGuide(config,'watch',[{_id:'x',name:'Watch',category:'Timepieces',price:30,stock:1,description:'QA'}],async(url,o)=>{assert.equal(url,'https://api.openai.com/v1/responses');assert.equal(o.headers.Authorization,'Bearer test-only');const input=JSON.parse(o.body);assert.equal(input.store,false);return Response.json({output:[{content:[{type:'output_text',text:JSON.stringify({ids:['x','made-up'],message:'A watch'})}]}]});});
 assert.deepEqual(result.ids,['x']);
 await I.sendCartReminder(config,'buyer@example.test','qa-id',async(url,o)=>{assert.equal(url,'https://api.resend.com/emails');assert.equal(o.headers['Idempotency-Key'],'xervali-cart-qa-id');return Response.json({id:'test'})});
 await req('/guide',{method:'POST',session:buyer,body:{question:'watch'},expected:503});
});
test('64 content staff can upload banner images, but cannot administer catalog; unrelated staff cannot upload',async()=>{
 const content=(await req('/auth/register',{method:'POST',body:{name:'Content QA',email:'content@v4.test',password:pw},expected:201})).result;
 await req('/auth/users/'+content._id+'/role',{method:'PUT',session:admin,body:{role:'admin',password:pw}});
 await req('/auth/staff/'+content._id,{method:'PUT',session:admin,body:{password:pw,permissions:['content']}});
 let staff=(await req('/auth/login',{method:'POST',body:{email:content.email,password:pw}})).session;
 const uploaded=(await req('/media/upload',{method:'POST',session:staff,body:{data},expected:201})).result;
 await req('/admin/banners',{method:'PUT',session:staff,body:{slot:'shop',enabled:true,title:'Content staff banner',image:uploaded.url}});
 await req('/admin/products',{session:staff,expected:403});
 await req('/auth/staff/'+content._id,{method:'PUT',session:admin,body:{password:pw,permissions:['support']}});
 staff=(await req('/auth/login',{method:'POST',body:{email:content.email,password:pw}})).session;
 await req('/media/upload',{method:'POST',session:staff,body:{data},expected:403});
});
test('81 admin payment methods and PKR: permission, precise quote, stale quote protection, immutable settlement and verification',async()=>{
 const business={rates:{PKR:280},defaultCurrency:'PKR',whatsapp:'923001234567',whatsappEnabled:true,whatsappMessage:'Hello <support>',deliveryCities:[]};
 await req('/admin/business',{method:'PUT',session:admin,body:{...business,rates:{}},expected:400});
 await req('/admin/business',{method:'PUT',session:admin,body:{...business,whatsapp:'01234567890'},expected:400});
 await req('/admin/business',{method:'PUT',session:admin,body:{...business,whatsapp:'03001234567'}});
 assert.equal((await req('/settings')).result.whatsapp,'923001234567');
 assert.equal((await req('/config')).result.currency,'PKR');
 assert.equal((await req('/settings')).result.whatsappEnabled,true);
 const method={label:'QA Wallet',instructions:'Test-only bank account',enabled:true};
 await req('/admin/payments',{expected:401});
 await req('/admin/payments',{method:'PUT',session:buyer,body:method,expected:403});
 await req('/admin/payments',{method:'PUT',session:admin,body:{...method,instructions:''},expected:400});
 const custom=(await req('/admin/payments',{method:'PUT',session:admin,body:method})).result;
 assert.ok((await req('/config')).result.paymentMethods.includes(custom.id));
 assert.equal((await req('/settings')).result.paymentOptions,undefined);
 const payload={orderItems:[{productId:'prod_1',qty:1}],shippingAddress:addr,paymentMethod:custom.id};
 const q=(await req('/orders/quote',{method:'POST',body:payload})).result;
 assert.equal(q.paymentCurrency,'PKR');assert.equal(q.paymentBreakdown.shippingPrice,500);assert.equal(q.paymentAmount,q.itemsPrice*280+500);
 await req('/orders',{method:'POST',session:buyer,body:{...payload,idempotencyKey:crypto.randomUUID()},expected:409});
 await req('/admin/payments',{method:'PUT',session:admin,body:{...method,id:custom.id,instructions:'Updated QA account'}});
 await req('/orders',{method:'POST',session:buyer,body:{...payload,idempotencyKey:crypto.randomUUID(),expectedPayment:q.paymentVersion},expected:409});
 const q2=(await req('/orders/quote',{method:'POST',body:payload})).result;
 const orderPayload={...payload,expectedPayment:q2.paymentVersion,expectedTotal:q2.totalPrice,idempotencyKey:crypto.randomUUID()};
 const o=(await req('/orders',{method:'POST',session:buyer,body:orderPayload,expected:201})).result;
 assert.equal(o.paymentAmount,q2.paymentAmount);assert.equal(o.paymentInstructions,'Updated QA account');assert.equal(o.status,'Awaiting payment');
 await req('/admin/payments',{method:'PUT',session:admin,body:{...method,id:custom.id,enabled:false}});
 await req('/admin/business',{method:'PUT',session:admin,body:{...business,defaultCurrency:'USD',rates:{PKR:300},whatsappEnabled:false}});
 const saved=(await req('/orders/'+o._id,{session:buyer})).result;
 assert.equal(saved.paymentCurrency,'PKR');assert.equal(saved.paymentAmount,q2.paymentAmount);assert.equal(saved.paymentInstructions,'Updated QA account');
 assert.equal((await req('/orders',{method:'POST',session:buyer,body:orderPayload})).result._id,o._id);
 await req('/orders/quote',{method:'POST',body:payload,expected:400});
 await req('/orders/'+o._id+'/status',{method:'PUT',session:admin,body:{status:'Shipped',trackingNumber:'QA'},expected:409});
 await req('/orders/'+o._id+'/confirm-transfer',{method:'POST',session:admin,body:{reference:'QA-WALLET-TEST'}});
 assert.equal((await req('/orders/'+o._id,{session:buyer})).result.isPaid,true);
 assert.equal((await req('/settings')).result.whatsappEnabled,false);
});
test('82 payment module: gateway readiness, independent instructions, fixed Stripe USD, validated custom name',()=>{
 const P=require('../payments'),s={rates:{USD:1,PKR:280},defaultCurrency:'PKR',transferInstructions:'legacy'};
 const cfg={cod:true,stripeReady:true};
 assert.equal(P.payment(s,cfg,'Stripe',10).paymentAmount,10);
 assert.equal(P.payment(s,cfg,'Cash on delivery',10).paymentAmount,2800);
 assert.throws(()=>P.payment(s,{cod:false,stripeReady:false},'Cash on delivery',10),/unavailable/);
 P.saveMethod(s,{id:'Bank transfer',label:'My bank',instructions:'QA bank',enabled:true},cfg);
 assert.equal(P.payment(s,cfg,'Bank transfer',10).paymentInstructions,'QA bank');
 assert.equal(P.payment(s,cfg,'JazzCash (manual)',10).paymentInstructions,'legacy');
 assert.throws(()=>P.saveMethod(s,{label:'My bank',enabled:true,instructions:'Another'},cfg),/unique/);
});
test('84 flat PKR delivery, optional free shipping, city overrides and multi-currency settlement',async()=>{
 const Money=require('../money'),C=require('../commerce');
 const d=require('../store').initialData();
 const cfg={cod:true,stripeReady:true};
 const items=[{productId:'prod_1',qty:1}];
 let q=C.quote(d,items,'',0);
 assert.equal(q.shippingPkr,500);assert.equal(q.shippingPrice,1.81);
 for(const cur of Money.currencies){
  d.settings.defaultCurrency=cur;
  const p=require('../payments').payment(d.settings,cfg,'Cash on delivery',q);
  assert.equal(p.paymentCurrency,cur);
  assert.equal(p.paymentBreakdown.totalPrice,p.paymentAmount);
  if(cur==='PKR')assert.equal(p.paymentBreakdown.shippingPrice,500);
 }
 d.settings.rates={PKR:285,EUR:.91};
 q=C.quote(d,items,'',0);assert.equal(q.shippingPkr,500);
 assert.equal(Money.amounts(d.settings,q,'PKR').shippingPrice,500);
 Money.saveShipping(d.settings,{feePkr:750,freeAbovePkr:null});
 assert.equal(C.quote(d,items,'',0).shippingPkr,750);
 Money.saveShipping(d.settings,{feePkr:500,freeAbovePkr:1000});
 assert.equal(C.quote(d,items,'',0).shippingPkr,0);
 d.settings.deliveryCities=[{city:'Lahore',fee:4}];
 assert.equal(C.quote(d,items,'',0,addr).shippingPrice,4);
 assert.throws(()=>Money.saveShipping(d.settings,{feePkr:-1}),/Invalid delivery fee/);
});
