'use strict';
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0'});
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {createApp}=require('../server'),OE=require('../order-email'),I=require('../integrations');
const owner='owner@example.test',buyer='buyer@example.test',password='TestOnly-StrongPassword-42!';
const shippingAddress={name:'Buyer Test',phone:'0000000000',address:'1 Test Street',city:'Test City',postalCode:'12345',country:'Test Country'};
test('order received sends both emails once, preserves settlement currency, handles provider failure and authorized retry',async()=>{
 const sent=[];let failCustomer=false;
 const app=createApp({dataFile:':memory:',ownerEmail:owner,ownerPassword:password,origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:'abcdefghijklmnop',gmailTransportFactory:()=>({sendMail:async m=>{sent.push(m);await new Promise(r=>setTimeout(r,20));if(failCustomer&&m.to.address===buyer)throw Object.assign(Error(),{code:'EREJECTED'});return {accepted:[m.to.address],rejected:[]};},close(){}})});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port+'/api';
 const req=async(path,method='GET',body,cookie)=>{const r=await fetch(base+path,{method,headers:{...(cookie?{Cookie:cookie}:{}),...(method==='POST'?{'Content-Type':'application/json','X-Xervali-Request':'1'}:{})},...(method==='POST'?{body:JSON.stringify(body||{})}:{})});return {status:r.status,data:await r.json(),cookie:r.headers.get('set-cookie')?.split(';')[0]};};
 try{
  const a=await req('/auth/login','POST',{email:owner,password}),b=await req('/auth/register','POST',{email:buyer,password,name:'Buyer Test'});assert.equal(a.status,200);assert.equal(b.status,201);
  app.db.update(d=>{d.settings.defaultCurrency='PKR';d.settings.rates={USD:1,PKR:280};});
  const orderItems=[{productId:'prod_1',qty:1}],paymentMethod='Cash on delivery';
  const q=await req('/orders/quote','POST',{orderItems,shippingAddress,paymentMethod});
  const body={orderItems,shippingAddress,paymentMethod,idempotencyKey:crypto.randomUUID(),expectedPayment:q.data.paymentVersion};
  const invalid=await req('/orders','POST',{...body,shippingAddress:{}},b.cookie);assert.equal(invalid.status,400);assert.equal(sent.length,0);
  const [first,second]=await Promise.all([req('/orders','POST',body,b.cookie),req('/orders','POST',body,b.cookie)]);
  assert.deepEqual([first.status,second.status].sort(),[200,201]);assert.equal(first.data._id,second.data._id);
  assert.equal(sent.length,2);assert.deepEqual(sent.map(x=>x.to.address).sort(),[buyer,owner].sort());assert.ok(sent.every(x=>x.text.includes(first.data.orderNumber)&&x.text.includes('PKR')&&x.text.includes('500.00')&&x.text.includes('Not yet paid')));
  assert.match(sent.find(x=>x.to.address===buyer).text,/#orders/);assert.match(sent.find(x=>x.to.address===owner).text,/#admin\/orders\?search=/);
  assert.notEqual(sent[0].messageId,sent[1].messageId);
  assert.ok(sent.every(x=>x.html.includes('XERVALI')&&x.html.includes(first.data.orderNumber)&&x.html.includes('500.00')&&x.html.includes('#203c2d')));
  assert.ok(!('orderEmails' in first.data));assert.equal((await req('/orders','GET',null,a.cookie)).data[0].orderEmails.customer.status,'sent');
  await req('/orders','POST',body,b.cookie);assert.equal(sent.length,2);
  failCustomer=true;
  const failed=await req('/orders','POST',{...body,idempotencyKey:crypto.randomUUID()},b.cookie);assert.equal(failed.status,201);assert.equal(sent.length,4);
  assert.equal(failed.data.confirmationEmail.status,'failed');
  const oid=failed.data._id;const list=await req('/orders','GET',null,a.cookie);assert.equal(list.data.find(o=>o._id===oid).orderEmails.customer.status,'failed');
  assert.equal(list.data.find(o=>o._id===oid).orderEmails.admin.status,'sent');
  assert.equal((await req('/orders/'+oid+'/email/customer/retry','POST',{},b.cookie)).status,403);
  assert.equal((await req('/orders/'+oid+'/email/customer/retry','POST',{},a.cookie)).status,409);
  app.db.update(d=>{d.orders.find(o=>o._id===oid).orderEmails.customer.finishedAt=Date.now()-61000;});
  failCustomer=false;const retry=await req('/orders/'+oid+'/email/customer/retry','POST',{},a.cookie);assert.equal(retry.status,200);assert.equal(retry.data.orderEmails.customer.status,'sent');assert.equal(sent.length,5);
  assert.equal((await req('/orders/'+oid+'/email/customer/retry','POST',{},a.cookie)).status,409);
  assert.equal(app.db.read().orders.length,2);
  // Provider accepted the first copy; a customer can explicitly request a new
  // message ID after cooldown, but cannot send to another address or order.
  const firstId=first.data._id;
  const resendPath='/orders/'+firstId+'/email/customer/resend';
  assert.equal((await req(resendPath,'POST',{},b.cookie)).status,409);
  const other=await req('/auth/register','POST',{name:'Other Buyer',email:'other@example.test',password});
  assert.equal((await req(resendPath,'POST',{},other.cookie)).status,404);
  app.db.update(d=>{d.orders.find(o=>o._id===firstId).orderEmails.customer.finishedAt=Date.now()-61000;});
  const original=sent.find(m=>m.to.address===buyer);
  const again=await req(resendPath,'POST',{email:'attacker@example.test'},b.cookie);assert.equal(again.status,200);assert.equal(again.data.confirmationEmail.status,'sent');assert.equal(sent.length,6);
  assert.equal(sent.at(-1).to.address,buyer);assert.notEqual(sent.at(-1).messageId,original.messageId);
  assert.equal((await req(resendPath,'POST',{},a.cookie)).status,409);
  app.db.update(d=>{delete d.orders.find(o=>o._id===firstId).orderEmails;});
  const previous=await req(resendPath,'POST',{},a.cookie);assert.equal(previous.status,200);assert.equal(sent.at(-1).to.address,buyer);assert.equal(sent.length,7);
  assert.equal(app.db.read().orders.length,2);
  assert.equal(sent.at(-1).html,undefined);assert.doesNotMatch(sent.at(-1).text,/https?:/);assert.match(sent.at(-1).text,/PKR/);
  const adminPath='/orders/'+oid+'/email/admin/resend';
  assert.equal((await req(adminPath,'POST',{},b.cookie)).status,403);
  assert.equal((await req(adminPath,'POST',{},a.cookie)).status,409);
  app.db.update(d=>{d.orders.find(o=>o._id===oid).orderEmails.admin.finishedAt=Date.now()-61000;});
  const copy=await req(adminPath,'POST',{email:'other@example.test'},a.cookie);
  assert.equal(copy.status,200);assert.equal(copy.data.orderEmails.admin.status,'sent');
  assert.equal(sent.length,8);assert.equal(sent.at(-1).to.address,owner);assert.equal(sent.at(-1).html,undefined);
  assert.ok(sent.at(-1).text.includes(failed.data.orderNumber));assert.doesNotMatch(sent.at(-1).text,/https?:/);
  assert.equal((await req(adminPath,'POST',{},a.cookie)).status,409);
  const uid=app.db.read().users.find(x=>x.email===buyer)._id;
  app.db.update(d=>{const x=d.users.find(y=>y._id===uid);x.cartRecovery=true;x.savedCart=orderItems;x.cartUpdatedAt=new Date(Date.now()-7200000).toISOString();});
  const cartPath='/admin/abandoned/'+uid+'/remind';
  const reminders=await Promise.all([req(cartPath,'POST',{},a.cookie),req(cartPath,'POST',{},a.cookie)]);
  assert.deepEqual(reminders.map(x=>x.status).sort(),[200,409]);assert.equal(sent.length,9);
  assert.equal(sent.at(-1).to.address,buyer);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});
test('order mail selects an active administrator, never a demoted owner or unauthorized staff member',()=>{
 const d={users:[{email:owner,role:'customer'},{email:'content@example.test',role:'admin',staffPermissions:['content']},{email:'orders@example.test',role:'admin',staffPermissions:['orders']},{email:'full@example.test',role:'admin'}]};
 assert.equal(OE.adminRecipient(d,owner),'full@example.test');d.users.pop();assert.equal(OE.adminRecipient(d,owner),'orders@example.test');d.users.pop();assert.equal(OE.adminRecipient(d,owner),undefined);
});
test('Resend order emails use a stable order-specific idempotency key and reject recipient lists',async()=>{
 const cfg={origin:'https://store.example.test',resendKey:'test',resetFrom:'XERVALI <store@example.test>'};
 let n=0;const request=async(url,opts)=>{n++;assert.equal(opts.headers['Idempotency-Key'],'xervali-order-'+('b'.repeat(64)));assert.deepEqual(JSON.parse(opts.body).to,[buyer]);assert.equal(JSON.parse(opts.body).html,'<p>Beautiful receipt</p>');assert.equal(JSON.parse(opts.body).text,'Test');return {ok:true};};
 await I.sendOrderEmail(cfg,buyer,'Order received','Test','b'.repeat(64),request,'<p>Beautiful receipt</p>');
 await assert.rejects(I.sendOrderEmail(cfg,'buyer@example.test,other@example.test','Order','Test','b'.repeat(64),request),e=>e.status===400);assert.equal(n,1);
});

test('receipt HTML escapes customer and product text, retains actual order amount and payment state',()=>{
 const order={orderNumber:'XV-QA',createdAt:'2027-01-01',user:{name:'<img src=x onerror=alert(1)>',email:'buyer@example.test'},status:'Processing',paymentMethod:'Cash on delivery',paymentCurrency:'PKR',paymentAmount:3300,paymentBreakdown:{itemsPrice:2800,shippingPrice:500,discountAmount:0,taxPrice:0},orderItems:[{name:'A & B <script>',qty:1}]};
 const message=OE.message({origin:'https://store.example.test'},order,'customer');assert.match(message.html,/&lt;img src=x onerror=alert\(1\)&gt;/);assert.match(message.html,/A &amp; B &lt;script&gt;/);assert.doesNotMatch(message.html,/<script>|<img src=x/);assert.match(message.html,/PKR[^<]*3,300\.00/);assert.match(message.html,/Not yet paid/);assert.match(message.html,/https:\/\/store.example.test\/#orders/);assert.match(message.text,/Order: XV-QA/);
});

test('customer receipt prefers configured Resend without disrupting Gmail admin alerts, and does not double-send on failure',async()=>{
 const smtp=[],api=[];
 const cfg={origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:'abcdefghijklmnop',resendKey:'test',resetFrom:'XERVALI <store@example.test>',gmailTransportFactory:()=>({sendMail:async m=>{smtp.push(m);return {accepted:[m.to.address],rejected:[]};},close(){}})};
 const request=async(url,opts)=>{api.push({url,body:JSON.parse(opts.body)});return {ok:true};};
 assert.equal(I.mailProvider(cfg,'customer'),'resend');
 assert.equal(I.mailProvider(cfg,'admin'),'gmail');
 assert.equal(I.mailProvider({...cfg,resendKey:''},'customer'),'gmail');
 const key='a'.repeat(64);
 await I.sendOrderEmail(cfg,buyer,'Receipt','Text',key,request,'<p>Receipt</p>','customer');
 await I.sendOrderEmail(cfg,owner,'Alert','Text',key,request,'<p>Alert</p>','admin');
 assert.equal(api.length,1);assert.deepEqual(api[0].body.to,[buyer]);assert.equal(api[0].body.from,cfg.resetFrom);
 assert.equal(smtp.length,1);assert.equal(smtp[0].to.address,owner);
 await assert.rejects(I.sendOrderEmail(cfg,buyer,'Receipt','Text',key,async()=>({ok:false,status:503}),'<p>Receipt</p>','customer'),e=>e.status===502);
 assert.equal(smtp.length,1);
 await I.sendOrderEmail({...cfg,resendKey:''},buyer,'Receipt','Text',key,request,undefined,'customer');
 assert.equal(smtp.length,2);assert.equal(smtp[1].to.address,buyer);
});
