'use strict';
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0'});
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const A=require('../admin'),S=require('../security'),C=require('../commerce'),{initialData}=require('../store'),{createApp}=require('../server');
const password='Upgrade-QA-Only-Password-42!',admin={_id:'upgrade-admin',email:'admin@upgrade.test',name:'QA Admin',role:'admin',loyaltyPoints:0,wishlist:[],createdAt:C.now()};
let app,base,staff,user,userId,orderId,orderNumber;
async function req(path,{method='GET',session,data,expected=200}={}){
 const r=await fetch(base+'/api'+path,{method,headers:{...(session?{Cookie:session}:{}),...(method==='GET'?{}:{'X-Xervali-Request':'1','Content-Type':'application/json'})},body:method==='GET'||method==='DELETE'?undefined:JSON.stringify(data||{})});
 const value=(r.headers.get('content-type')||'').includes('application/json')?await r.json():await r.text();
 assert.equal(r.status,expected,method+' '+path+' '+JSON.stringify(value).slice(0,200));
 return {data:value,cookie:r.headers.get('set-cookie')?.split(';')[0]};
}
const operation=(changes,reason='QA stock adjustment',operationKey=crypto.randomUUID())=>({changes,reason,operationKey});
before(async()=>{
 app=createApp({dataFile:':memory:'});const passwordHash=await S.hashPassword(password);app.db.update(d=>d.users.push({...admin,passwordHash}));
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;
 staff=(await req('/auth/login',{method:'POST',data:{email:admin.email,password}})).cookie;
 const u=await req('/auth/register',{method:'POST',expected:201,data:{name:'QA Buyer',email:'buyer@upgrade.test',password}});user=u.cookie;userId=u.data._id;
});
after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));});
test('39 unit: period analytics use paid date, true totals, previous period, top items, zero state and invalid date ranges',()=>{
 const d=initialData(),clock=Date.parse('2026-12-31T12:00:00Z'),older='2026-12-20T12:00:00Z',recent='2026-12-30T12:00:00Z';
 d.orders.push(
  {createdAt:recent,paidAt:recent,isPaid:true,totalPrice:115,status:'Delivered',orderItems:[{productId:'a',name:'A',qty:2,price:50}]},
  {createdAt:older,paidAt:recent,isPaid:true,totalPrice:40,status:'Processing',orderItems:[{productId:'b',name:'B',qty:1,price:35}]},
  {createdAt:older,paidAt:older,isPaid:true,totalPrice:30,status:'Delivered',orderItems:[]},
  {createdAt:recent,isPaid:false,totalPrice:990,status:'Processing',orderItems:[]}
 );
 d.users.push({role:'customer',createdAt:recent},{role:'customer',createdAt:older},{role:'admin',createdAt:recent});
 const r=A.report(d,7,clock);assert.equal(r.revenue,155);assert.equal(r.priorRevenue,30);assert.equal(r.orders,2);assert.equal(r.paidOrders,2);assert.equal(r.averageOrderValue,77.5);assert.equal(r.customers,1);assert.equal(r.topProducts[0].units,2);assert.equal(r.topProducts[0].grossSales,100);assert.equal(r.statuses.reduce((s,x)=>s+x.count,0),2);assert.equal(r.series.reduce((s,x)=>s+x.revenue,0),155);assert.equal(r.from,'2026-12-25');assert.equal(r.to,'2026-12-31');
 assert.equal(A.report(initialData(),30,clock).averageOrderValue,0);assert.throws(()=>A.report(d,8,clock),e=>e.status===400);
});
test('40 unit: stock changes validate atomically, calculate signed deltas, track actor, retry idempotently',()=>{
 const d=initialData(),before=d.products[0].stock,key=d.products[0]._id,second=d.products[1]._id;
 const payload=operation([{productId:key,delta:3},{productId:second,delta:-1}]);
 A.adjustStock(d,admin,payload);A.adjustStock(d,admin,payload);
 assert.equal(d.products[0].stock,before+3);assert.equal(d.stockMovements.length,2);assert.equal(d.adminActivity[0].actor,'QA Admin');
 assert.throws(()=>A.adjustStock(d,admin,{...payload,reason:'A different reason'}),e=>e.status===409);
 const snapshot=structuredClone(d);
 assert.throws(()=>A.adjustStock(d,admin,operation([{productId:key,delta:1},{productId:second,delta:-100000}])),e=>e.status===400);assert.deepEqual(d,snapshot);
 assert.throws(()=>A.adjustStock(d,admin,operation([{productId:key,delta:1},{productId:key,delta:2}])),e=>e.status===400);
 assert.throws(()=>A.adjustStock(d,admin,operation([{productId:'missing',delta:1}])),e=>e.status===404);
});
test('41 integration: all new reads and writes reject anonymous and customer access; no secret exposure',async()=>{
 for(const path of ['/admin/reports','/admin/inventory','/admin/customers','/admin/search?q=watch','/admin/activity','/export/customers','/export/inventory']){
  await req(path,{expected:401});await req(path,{session:user,expected:403});
 }
 for(const [path,method] of [['/admin/inventory/adjust','POST'],['/admin/orders/x/notes','POST'],['/admin/coupons/x/active','PUT']]){
  await req(path,{method,expected:401});await req(path,{method,session:user,expected:403});
 }
 const {data:users}=await req('/admin/customers',{session:staff});assert.ok(users.some(u=>u._id===userId));assert.ok(users.every(u=>!u.passwordHash&&!u.totpSecret&&!u.googleId));
 const {data:search}=await req('/admin/search?q=buyer',{session:staff});assert.ok(search.some(x=>x.id===userId&&x.type==='customers'));await req('/admin/search?q=',{session:staff,expected:400});
});
test('42 integration: inventory batch, idempotent retry, invalid batch rollback and catalogue consistency',async()=>{
 const {data:initial}=await req('/admin/inventory',{session:staff});const first=initial.items[0],second=initial.items[1];
 const change=operation([{productId:first._id,delta:2},{productId:second._id,delta:3}]);
 const {data:updated}=await req('/admin/inventory/adjust',{method:'POST',session:staff,data:change});assert.equal(updated.items[0].stock,first.stock+2);assert.equal(updated.items[1].stock,second.stock+3);
 await req('/admin/inventory/adjust',{method:'POST',session:staff,data:change});assert.equal((await req('/products/'+first._id)).data.stock,first.stock+2);
 await req('/admin/inventory/adjust',{method:'POST',session:staff,data:operation([{productId:first._id,delta:1},{productId:second._id,delta:-100000}]),expected:400});
 assert.equal((await req('/products/'+first._id)).data.stock,first.stock+2);
 const {data:audit}=await req('/admin/activity',{session:staff});assert.equal(audit.filter(a=>a.action==='Inventory adjusted').length,1);
 const csv=(await req('/export/inventory',{session:staff})).data;assert.match(csv,/Product.*Category.*Stock/);
 const sales=await req('/products?sale=true&inStock=true');assert.ok(sales.data.every(p=>p.stock>0&&p.originalPrice>p.price));
});
test('43 integration: real checkout, internal notes isolated, order and customer search, paid report and CSV',async()=>{
 const address={name:'QA Buyer',address:'1 QA Road',city:'QA City',postalCode:'1234',country:'QA Country',phone:'0000000'};
 const {data:o}=await req('/orders',{method:'POST',session:user,expected:201,data:{orderItems:[{productId:'prod_1',qty:1}],shippingAddress:address,paymentMethod:'Cash on delivery',idempotencyKey:crypto.randomUUID()}});orderId=o._id;orderNumber=o.orderNumber;
 await req('/admin/orders/'+orderId+'/notes',{method:'POST',session:staff,expected:201,data:{text:'Private note for staff only <script>QA</script>'}});
 assert.match(JSON.stringify((await req('/orders',{session:staff})).data),/Private note/);
 assert.ok(!JSON.stringify((await req('/orders/my',{session:user})).data).includes('Private note'));
 assert.ok(!JSON.stringify((await req('/orders/'+orderId,{session:user})).data).includes('Private note'));
 await req('/admin/orders/'+orderId+'/notes',{method:'POST',session:user,expected:403,data:{text:'no'}});
 await req('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Packed'}});
 await req('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Shipped',trackingNumber:'QA-TRACK'}});
 await req('/orders/'+orderId+'/status',{method:'PUT',session:staff,data:{status:'Delivered'}});
 await req('/orders/'+orderId+'/confirm-cod',{method:'POST',session:staff});
 const report=(await req('/admin/reports?days=7',{session:staff})).data;assert.equal(report.revenue,o.totalPrice);assert.equal(report.paidOrders,1);assert.equal(report.topProducts[0].name,o.orderItems[0].name);
 const customers=(await req('/admin/customers',{session:staff})).data;assert.equal(customers.find(u=>u._id===userId).lifetimeSpend,o.totalPrice);
 const search=(await req('/admin/search?q='+orderNumber,{session:staff})).data;assert.equal(search[0].id,orderId);assert.match((await req('/export/customers',{session:staff})).data,/Lifetime paid USD/);
 await req('/admin/reports?days=0',{session:staff,expected:400});
});
test('44 integration: pause and re-enable coupons immediately changes price validation, audit records accurate',async()=>{
 const coupon=(await req('/coupons',{session:staff})).data.find(c=>c.code==='WELCOME10'),items={orderItems:[{productId:'prod_1',qty:1}],couponCode:coupon.code};
 const discount=(await req('/orders/quote',{method:'POST',data:items})).data.discountAmount;assert.ok(discount>0);
 await req('/admin/coupons/'+coupon._id+'/active',{method:'PUT',session:staff,data:{active:false}});
 await req('/orders/quote',{method:'POST',data:items,expected:400});
 await req('/admin/coupons/'+coupon._id+'/active',{method:'PUT',session:staff,data:{active:'true'},expected:400});
 await req('/admin/coupons/'+coupon._id+'/active',{method:'PUT',session:staff,data:{active:true}});
 assert.equal((await req('/orders/quote',{method:'POST',data:items})).data.discountAmount,discount);
 const log=(await req('/admin/activity',{session:staff})).data;assert.ok(log.some(x=>x.action==='Coupon paused'));assert.ok(log.some(x=>x.action==='Coupon enabled'));assert.ok(log.some(x=>x.action==='Order note added'));assert.ok(log.some(x=>x.action==='Cash payment recorded'));assert.ok(!JSON.stringify(log).includes('Private note for staff only'));
});
test('48 integration: editable merchandising settings validate URLs and preserve existing settings',async()=>{
 const initial=(await req('/settings')).data;
 await req('/settings',{method:'PUT',session:user,expected:403,data:{heroTitle:'Unauthorized'}});
 await req('/settings',{method:'PUT',session:staff,data:{heroTitle:'Winter collection',heroLabel:'New pieces',heroSubtitle:'Discover the latest selection.',heroImage:'/images/hero.webp'}});
 const s=(await req('/settings')).data;assert.equal(s.heroTitle,'Winter collection');assert.equal(s.heroImage,'/images/hero.webp');assert.equal(s.announcement,initial.announcement);
 await req('/settings',{method:'PUT',session:staff,expected:400,data:{heroTitle:'Invalid update',heroImage:'javascript:alert(1)'}});
 assert.equal((await req('/settings')).data.heroTitle,'Winter collection');
 await req('/settings',{method:'PUT',session:staff,data:{heroTitle:'',heroLabel:'',heroSubtitle:'',heroImage:''}});
 assert.equal((await req('/settings')).data.heroTitle,'');
});
