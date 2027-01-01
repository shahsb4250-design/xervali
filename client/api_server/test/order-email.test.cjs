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
  assert.ok(!('orderEmails' in first.data));assert.equal((await req('/orders','GET',null,a.cookie)).data[0].orderEmails.customer.status,'sent');
  await req('/orders','POST',body,b.cookie);assert.equal(sent.length,2);
  failCustomer=true;
  const failed=await req('/orders','POST',{...body,idempotencyKey:crypto.randomUUID()},b.cookie);assert.equal(failed.status,201);assert.equal(sent.length,4);
  const oid=failed.data._id;const list=await req('/orders','GET',null,a.cookie);assert.equal(list.data.find(o=>o._id===oid).orderEmails.customer.status,'failed');
  assert.equal(list.data.find(o=>o._id===oid).orderEmails.admin.status,'sent');
  assert.equal((await req('/orders/'+oid+'/email/customer/retry','POST',{},b.cookie)).status,403);
  assert.equal((await req('/orders/'+oid+'/email/customer/retry','POST',{},a.cookie)).status,409);
  app.db.update(d=>{d.orders.find(o=>o._id===oid).orderEmails.customer.finishedAt=Date.now()-61000;});
  failCustomer=false;const retry=await req('/orders/'+oid+'/email/customer/retry','POST',{},a.cookie);assert.equal(retry.status,200);assert.equal(retry.data.orderEmails.customer.status,'sent');assert.equal(sent.length,5);
  assert.equal((await req('/orders/'+oid+'/email/customer/retry','POST',{},a.cookie)).status,409);
  assert.equal(app.db.read().orders.length,2);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});
test('order mail selects an active administrator, never a demoted owner or unauthorized staff member',()=>{
 const d={users:[{email:owner,role:'customer'},{email:'content@example.test',role:'admin',staffPermissions:['content']},{email:'orders@example.test',role:'admin',staffPermissions:['orders']},{email:'full@example.test',role:'admin'}]};
 assert.equal(OE.adminRecipient(d,owner),'full@example.test');d.users.pop();assert.equal(OE.adminRecipient(d,owner),'orders@example.test');d.users.pop();assert.equal(OE.adminRecipient(d,owner),undefined);
});
test('Resend order emails use a stable order-specific idempotency key and reject recipient lists',async()=>{
 const cfg={origin:'https://store.example.test',resendKey:'test',resetFrom:'XERVALI <store@example.test>'};
 let n=0;const request=async(url,opts)=>{n++;assert.equal(opts.headers['Idempotency-Key'],'xervali-order-'+('b'.repeat(64)));assert.deepEqual(JSON.parse(opts.body).to,[buyer]);return {ok:true};};
 await I.sendOrderEmail(cfg,buyer,'Order received','Test','b'.repeat(64),request);
 await assert.rejects(I.sendOrderEmail(cfg,'buyer@example.test,other@example.test','Order','Test','b'.repeat(64),request),e=>e.status===400);assert.equal(n,1);
});
