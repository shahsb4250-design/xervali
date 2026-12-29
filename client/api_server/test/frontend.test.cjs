'use strict';
// Override live environment configuration before loading application modules.
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0'});
// This harness executes the real storefront module and form/action handlers in an isolated
// JS VM with a minimal DOM adapter and a real HTTP server. It does NOT replace a browser.
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createApp}=require('../server'),S=require('../security'),C=require('../commerce');
const pass='FrontendOnly-Test-42!';
let app,base;
before(async()=>{app=createApp({dataFile:':memory:'});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;const pw=await S.hashPassword(pass);app.db.update(d=>d.users.push({_id:'frontadmin',name:'Frontend Owner',email:'owner@front.test',role:'admin',passwordHash:pw,loyaltyPoints:0,wishlist:[],createdAt:C.now()}));});
after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));});
function makeHarness(){
 let session='',html='';
 const el=(props={})=>({textContent:'',className:'',classList:{add(){},remove(){}},focus(){},scrollIntoView(){},...props});
 const container=el();Object.defineProperty(container,'innerHTML',{get(){return html},set(v){html=v}});const toast=el(),msg=el(),serial=el(),bag=el(),storage=()=>{const m=new Map();return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
 const doc={title:'',querySelector(s){return ({'#app':container,'#toast':toast,'#totp-field':el(),'#serial-result':serial,'.bag-count':bag})[s]||null},addEventListener(){},hidden:false};
 const context=vm.createContext({document:doc,window:{addEventListener(){},scrollTo(){}},location:{hash:'#home',assign(url){this.redirect=url}},localStorage:storage(),sessionStorage:storage(),crypto:crypto.webcrypto,TextEncoder,URLSearchParams,Intl,Date,URL,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,confirm:()=>true,FormData:class {constructor(f){this.values=f.values} *[Symbol.iterator](){yield* Object.entries(this.values)}},fetch:async(url,opts={})=>{const headers={...opts.headers};if(session)headers.Cookie=session;const response=await fetch(base+url,{...opts,headers});const cookie=response.headers.get('set-cookie');if(cookie)session=cookie.split(';')[0];return response;},console,encodeURIComponent,decodeURIComponent,HTMLImageElement:class{}});
 const source=fs.readFileSync(path.resolve(__dirname,'../../src/main.js'),'utf8').replace('refreshGlobal().then(render).catch','globalThis.__ready=refreshGlobal().then(render).catch');
 vm.runInContext(source+'\nglobalThis.__test={state,render,refreshGlobal,runForm,action,card,checkoutKey};',context);
 const t=context.__test;
 return {context,t,ready:context.__ready,view:()=>html,session:()=>session,msg,serial,toast,bag,async nav(hash){context.location.hash='#'+hash;await t.render();return html;},async form(type,values={},id=''){msg.textContent='';const f={dataset:{form:type,id},values,querySelector(s){return s==='[data-error]'?msg:s.includes('button')?el():null;},closest:()=>null};await t.runForm(f);return msg.textContent;},async click(action,id=''){await t.action({dataset:{action,id},disabled:false});}};
}
test('22 storefront JS loads and renders all public views against actual API',async()=>{
 const h=makeHarness();await h.ready;assert.match(h.view(),/Objects of<br>distinction/);assert.match(h.view(),/hero\.webp/);assert.equal((h.view().match(/class="product-card"/g)||[]).length,4);
 let view=await h.nav('shop');assert.equal((view.match(/class="product-card"/g)||[]).length,8);
 await h.form('filters',{search:'chronograph',category:'all',sort:'price-asc',minPrice:'',maxPrice:''});view=await h.nav(h.context.location.hash.slice(1));assert.equal((view.match(/class="product-card"/g)||[]).length,1);assert.match(view,/Chronograph Royal Edition/);
 assert.match(await h.nav('product/prod_1'),/Add to bag/);assert.match(await h.nav('about'),/A considered collection/);assert.match(await h.nav('serial'),/Verify authenticity/);assert.ok(await h.form('serial',{code:'no-such-code'}));assert.match(await h.nav('unknown'),/Page not found/);
 assert.match(await h.nav('account'),/Please sign in/);assert.match(await h.nav('admin'),/Please sign in/);
});
test('23 frontend customer forms: registration, wishlist, bag persistence, quantity, coupon, checkout, orders, message, logout',async()=>{
 const h=makeHarness();await h.ready;await h.nav('register');assert.equal(await h.form('register',{name:'Frontend Customer',email:'customer@front.test',password:pass}),'');assert.equal(h.t.state.user.role,'customer');assert.match(await h.nav('account'),/Hello, Frontend/);
 await h.nav('product/prod_1');await h.click('save','prod_1');assert.match(await h.nav('wishlist'),/Chronograph Royal Edition/);await h.click('save','prod_1');assert.match(await h.nav('wishlist'),/Nothing saved yet/);
 await h.nav('product/prod_1');assert.equal(await h.form('add-bag',{qty:'1'},'prod_1'),'');assert.match(h.context.localStorage.getItem('xervali-bag-v2'),/prod_1/);assert.match(await h.nav('bag'),/\$1,250\.00/);
 assert.equal(await h.form('bag-qty',{qty:'2'},'prod_1'),'');assert.match(h.view(),/\$2,500\.00/);
 assert.equal(await h.form('coupon',{code:'WELCOME10'}),'');assert.match(h.view(),/\$2,250\.00/);
 assert.ok(await h.form('coupon',{code:'INVALID'}));
 assert.match(await h.nav('checkout'),/Delivery details/);
 assert.equal(await h.form('place-order',{name:'Frontend Customer',phone:'0000000',address:'1 Test Street',city:'Test City',postalCode:'1234',country:'Test Country',paymentMethod:'Cash on delivery'}),'');
 assert.equal(h.t.state.bag.length,0);assert.match(await h.nav('orders'),/Unpaid/);assert.match(h.view(),/\$2,250\.00/);
 assert.match(await h.nav('concierge'),/Personal concierge/);assert.equal(await h.form('message',{text:'Frontend concierge test'}),'');assert.match(h.view(),/Frontend concierge test/);
 assert.match(await h.nav('security'),/Set up 2FA/);assert.match(await h.nav('admin'),/Access denied/);
 await h.click('logout');assert.equal(h.t.state.user,null);assert.match(await h.nav('orders'),/Please sign in/);
});
test('24 frontend admin routes and actual form actions, settings, order shipping, notifications, chat reply and safe text escaping',async()=>{
 const h=makeHarness();await h.ready;await h.nav('login');assert.equal(await h.form('login',{email:'owner@front.test',password:pass}),'');assert.equal(h.t.state.user.role,'admin');assert.match(await h.nav('admin'),/Paid revenue/);
 for(const [route,label] of [['products','Add product'],['categories','Add category'],['orders','Export CSV'],['customers','Customers &amp; staff'],['coupons','Create coupon'],['notifications','Notifications'],['chat','Concierge conversations'],['settings','Store settings']]){let v=await h.nav('admin/'+route);assert.ok(!v.includes('Unable to load this page'),route);if(route==='customers')assert.match(v,/Customers & staff/);else assert.ok(v.includes(label),route+' '+v.slice(0,200));}
 await h.nav('admin/categories');assert.equal(await h.form('admin-category',{name:'Frontend Category',description:'Category QA'}),'');assert.match(h.view(),/Frontend Category/);
 await h.nav('admin/products');assert.equal(await h.form('admin-product',{name:'<script>QA product</script>',category:'Frontend Category',brand:'Xervali',price:'12',originalPrice:'15',stock:'3',description:'Frontend test product',image:'/images/prod_1.webp',isFeatured:'on'}),'');assert.match(h.view(),/&lt;script&gt;QA product&lt;\/script&gt;/);assert.ok(!h.view().includes('<script>QA product</script>'));
 const p=h.t.state.products.find(p=>p.name.includes('QA product'));await h.click('edit-product',p._id);assert.match(h.view(),/Edit product/);
 assert.equal(await h.form('admin-product',{name:'Edited frontend product',category:'Frontend Category',brand:'Xervali',price:'11',originalPrice:'15',stock:'2',description:'Updated',image:'/images/prod_1.webp'},p._id),'');assert.match(h.view(),/Edited frontend product/);await h.click('delete-product',p._id);assert.ok(!h.view().includes('Edited frontend product'));
 await h.nav('admin/coupons');assert.equal(await h.form('admin-coupon',{code:'FRONT10',discountType:'percentage',discountValue:'10',minPurchase:'0',expiryDate:'2099-12-31'}),'');assert.match(h.view(),/FRONT10/);
 await h.nav('admin/orders');const o=app.db.read().orders[0];assert.equal(await h.form('ship',{trackingNumber:'FRONTTRACK'},o._id),'');assert.match(h.view(),/FRONTTRACK/);await h.click('delivered',o._id);await h.click('confirm-cod',o._id);assert.match(h.view(),/Paid/);await h.click('issue-serial',o._id);assert.match(h.view(),/Authenticity code/);
 await h.nav('admin/notifications');await h.click('read-all');assert.match(h.view(),/0 unread/);
 await h.nav('admin/chat');const uid=app.db.read().users.find(u=>u.email==='customer@front.test')._id;assert.equal(await h.form('admin-message',{text:'Frontend admin reply'},uid),'');assert.match(h.view(),/Frontend admin reply/);
 await h.nav('admin/settings');assert.equal(await h.form('settings',{announcement:'Frontend test announcement',bannerActive:'on',conciergeStatus:'Open to test enquiries'}),'');assert.match(h.view(),/Frontend test announcement/);
});
test('38 frontend role management and password change: self-removal, revoked admin UI, new administrator',async()=>{
 const h=makeHarness();await h.ready;await h.nav('login');assert.equal(await h.form('login',{email:'owner@front.test',password:pass}),'');
 const customer=app.db.read().users.find(u=>u.email==='customer@front.test');
 assert.match(await h.nav('admin/customers'),/Last administrator/);
 await h.click('edit-role',customer._id);assert.match(h.view(),/Grant administrator access/);
 assert.ok(await h.form('change-role',{role:'admin',password:'incorrect'},customer._id));
 assert.equal(await h.form('change-role',{role:'admin',password:pass},customer._id),'');assert.match(h.view(),/Remove admin access/);
 await h.click('edit-role','frontadmin');assert.match(h.view(),/Remove administrator access/);
 assert.equal(await h.form('change-role',{role:'customer',password:pass},'frontadmin'),'');assert.equal(h.t.state.user,null);
 await h.nav('login');await h.form('login',{email:'owner@front.test',password:pass});assert.equal(h.t.state.user.role,'customer');assert.match(await h.nav('admin'),/Access denied/);
 await h.nav('security');assert.match(h.view(),/Change password/);assert.equal(await h.form('change-password',{password:pass,newPassword:'Frontend-New-Password-42!'}),'');assert.equal(h.t.state.user,null);
 await h.nav('login');await h.form('login',{email:'customer@front.test',password:pass});assert.equal(h.t.state.user.role,'admin');assert.match(await h.nav('admin/customers'),/Role change history/);
});
