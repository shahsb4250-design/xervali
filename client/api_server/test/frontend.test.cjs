'use strict';
// Override live environment configuration before loading application modules.
Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',COD_ENABLED:'true',STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',GOOGLE_CLIENT_ID:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:'',TAX_RATE_BPS:'0'});
// This harness executes the real storefront module and form/action handlers in an isolated
// JS VM with a minimal DOM adapter and a real HTTP server. It does NOT replace a browser.
const {test,before,after}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {createApp}=require('../server'),S=require('../security'),C=require('../commerce');
const pass='FrontendOnly-Test-42!';
let app,base;
const googleClientId='frontend-qa.apps.googleusercontent.com',googleKeys=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
function googleToken(email){const head=Buffer.from(JSON.stringify({alg:'RS256',kid:'frontend-test'})).toString('base64url'),body=Buffer.from(JSON.stringify({aud:googleClientId,iss:'https://accounts.google.com',sub:'frontend-google-qa',email,email_verified:true,name:'Google Frontend Buyer',exp:Math.floor(Date.now()/1000)+600})).toString('base64url');return head+'.'+body+'.'+crypto.sign('RSA-SHA256',Buffer.from(head+'.'+body),googleKeys.privateKey).toString('base64url');}
before(async()=>{app=createApp({dataFile:':memory:',googleClientId,fetch:async url=>{assert.equal(url,'https://www.googleapis.com/oauth2/v3/certs');return Response.json({keys:[{...googleKeys.publicKey.export({format:'jwk'}),kid:'frontend-test'}]});}});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;const pw=await S.hashPassword(pass);app.db.update(d=>d.users.push({_id:'frontadmin',name:'Frontend Owner',email:'owner@front.test',role:'admin',passwordHash:pw,loyaltyPoints:0,wishlist:[],createdAt:C.now()}));});
after(async()=>{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));});
function makeHarness(){
 let session='',html='',googleCallback;
 const el=(props={})=>({textContent:'',className:'',classList:{add(){},remove(){}},focus(){},scrollIntoView(){},...props});
 const container=el();Object.defineProperty(container,'innerHTML',{get(){return html},set(v){html=v}});const toast=el(),msg=el(),serial=el(),bag=el(),cart=el(),googleTarget=el({isConnected:true,clientWidth:320}),storage=()=>{const m=new Map();return {getItem:k=>m.get(k)||null,setItem:(k,v)=>m.set(k,v),removeItem:k=>m.delete(k)}};
 const doc={title:'',querySelector(s){return ({'#app':container,'#toast':toast,'#totp-field':el(),'#serial-result':serial,'.bag-count':bag,'.cart-count':cart,'#google-signin':html.includes('id="google-signin"')?googleTarget:null})[s]||null},addEventListener(){},hidden:false};
 const context=vm.createContext({document:doc,window:{addEventListener(){},scrollTo(){},google:{accounts:{id:{initialize(options){googleCallback=options.callback;},renderButton(){}}}}},location:{hash:'#home',assign(url){this.redirect=url}},localStorage:storage(),sessionStorage:storage(),crypto:crypto.webcrypto,TextEncoder,URLSearchParams,Intl,Date,URL,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,confirm:()=>true,FormData:class {constructor(f){this.values=f.values} *[Symbol.iterator](){yield* Object.entries(this.values)}},fetch:async(url,opts={})=>{const headers={...opts.headers};if(session)headers.Cookie=session;const response=await fetch(base+url,{...opts,headers});const cookie=response.headers.get('set-cookie');if(cookie)session=cookie.split(';')[0];return response;},console,encodeURIComponent,decodeURIComponent,HTMLImageElement:class{}});
 const source=fs.readFileSync(path.resolve(__dirname,'../../src/main.js'),'utf8').replace('refreshGlobal().then(render).catch','globalThis.__ready=refreshGlobal().then(render).catch');
 vm.runInContext(source+'\nglobalThis.__test={state,render,refreshGlobal,runForm,action,card,checkoutKey};',context);
 const t=context.__test;
 return {context,t,ready:context.__ready,view:()=>html,session:()=>session,msg,serial,toast,bag,cart,async googleLogin(credential){await googleCallback({credential});},async nav(hash){context.location.hash='#'+hash;await t.render();return html;},async form(type,values={},id=''){msg.textContent='';const f={dataset:{form:type,id},values,querySelector(s){return s==='[data-error]'?msg:s.includes('button')?el():null;},closest:()=>null};await t.runForm(f);return msg.textContent;},async click(action,id=''){await t.action({dataset:{action,id},disabled:false});}};
}
test('22 storefront JS loads and renders all public views against actual API',async()=>{
 const h=makeHarness();await h.ready;assert.match(h.view(),/Objects of<br>distinction/);assert.match(h.view(),/hero\.webp/);assert.match(h.view(),/New arrivals/);assert.match(h.view(),/Special offers/);assert.doesNotMatch(h.view(),/data-home-section="top-selling"/);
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
 assert.equal(await h.form('coupon',{code:'WELCOME10'}),'');assert.match(h.view(),/\$2,251\.81/);
 assert.ok(await h.form('coupon',{code:'INVALID'}));
 h.t.state.config.passwordRecovery=true;assert.match(await h.nav('checkout'),/Delivery details/);assert.match(h.view(),/customer@front.test/);
 assert.equal(await h.form('place-order',{name:'Frontend Customer',phone:'0000000',address:'1 Test Street',city:'Test City',postalCode:'1234',country:'Test Country',paymentMethod:'Cash on delivery'}),'');
 assert.equal(h.t.state.bag.length,0);assert.match(await h.nav('orders'),/Unpaid/);assert.match(h.view(),/\$2,251\.81/);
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
 await h.nav('admin/orders');const o=app.db.read().orders[0];assert.match(h.view(),/Mark packed/);await h.click('pack-order',o._id);assert.match(h.view(),/Packed/);assert.equal(await h.form('ship',{trackingNumber:'FRONTTRACK'},o._id),'');assert.match(h.view(),/FRONTTRACK/);await h.click('delivered',o._id);await h.click('confirm-cod',o._id);assert.match(h.view(),/Paid/);await h.click('issue-serial',o._id);assert.match(h.view(),/Authenticity code/);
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
test('45 storefront carousel controls, quick add, filters, motion and reduced-motion styles',async()=>{
 const h=makeHarness();await h.ready;assert.match(h.view(),/Previous collection/);
 await h.click('hero-next');assert.match(h.view(),/Time, beautifully/);await h.click('hero-slide','2');assert.match(h.view(),/Tune into/);await h.click('hero-next');assert.match(h.view(),/Objects of<br>distinction/);
 await h.click('quick-add','prod_1');assert.equal(h.t.state.bag[0].qty,1);assert.match(h.context.localStorage.getItem('xervali-bag-v2'),/prod_1/);
 assert.match(await h.nav('shop?sale=true&inStock=true'),/In stock only/);
 const css=fs.readFileSync(path.resolve(__dirname,'../../src/styles.css'),'utf8');assert.match(css,/photo-enter/);assert.match(css,/will-reveal/);assert.match(css,/prefers-reduced-motion/);
});
test('46 admin studio exercises search, date reports, inventory adjustments, notes, filters and coupon toggle',async()=>{
 const h=makeHarness();await h.ready;await h.nav('login');assert.equal(await h.form('login',{email:'customer@front.test',password:pass}),'');assert.equal(h.t.state.user.role,'admin');
 assert.match(await h.nav('admin'),/Revenue trend/);await h.form('report-range',{days:'7'});assert.match(await h.nav('admin/overview?days=7'),/Last 7 days/);
 await h.nav('admin/inventory');assert.match(h.view(),/Adjust stock/);const before=app.db.read().products.find(p=>p._id==='prod_1').stock;
 assert.equal(await h.form('inventory-adjust',{'stock-prod_1':'2',reason:'Test restock'}),'');assert.equal(app.db.read().products.find(p=>p._id==='prod_1').stock,before+2);assert.match(h.view(),/Test restock/);
 await h.form('admin-search',{q:'Chronograph'});assert.match(await h.nav('admin/search?q=Chronograph'),/Chronograph Royal Edition/);
 assert.match(await h.nav('admin/customers?segment=admin'),/Lifetime paid/);
 const o=app.db.read().orders[0];assert.match(await h.nav('admin/orders?search='+o.orderNumber),/Internal notes/);assert.equal(await h.form('order-note',{text:'<script>Internal QA</script>'},o._id),'');assert.match(h.view(),/&lt;script&gt;Internal QA&lt;\/script&gt;/);assert.ok(!h.view().includes('<script>Internal QA</script>'));
 const coupon=app.db.read().coupons.find(c=>c.code==='FRONT10');await h.nav('admin/coupons');await h.click('pause-coupon',coupon._id);assert.equal(app.db.read().coupons.find(c=>c._id===coupon._id).isActive,false);await h.click('enable-coupon',coupon._id);assert.equal(app.db.read().coupons.find(c=>c._id===coupon._id).isActive,true);
 assert.match(await h.nav('admin/activity'),/Inventory adjusted/);
});
test('49 storefront merchandising settings take effect safely and reset to original headline',async()=>{
 const h=makeHarness();await h.ready;await h.nav('login');await h.form('login',{email:'customer@front.test',password:pass});
 await h.nav('admin/settings');assert.match(h.view(),/Homepage merchandising/);
 assert.equal(await h.form('settings',{announcement:'QA',bannerActive:'on',conciergeStatus:'Open',heroTitle:'New <script>QA</script>',heroLabel:'Winter edit',heroSubtitle:'A test description',heroImage:'/images/prod_2.webp'}),'');
 assert.match(await h.nav('home'),/New &lt;script&gt;QA&lt;\/script&gt;/);assert.ok(!h.view().includes('<script>QA</script>'));assert.match(h.view(),/Winter edit/);
 await h.nav('admin/settings');await h.form('settings',{announcement:'QA',bannerActive:'on',conciergeStatus:'Open',heroTitle:'',heroLabel:'',heroSubtitle:'',heroImage:''});assert.match(await h.nav('home'),/Objects of<br>distinction/);
});

test('61 v4 frontend: storefront guide, compare, recently viewed, support, invoice, account tools and new admin modules',async()=>{
 const h=makeHarness();await h.ready;
 assert.match(h.view(),/Quick view/);assert.match(h.view(),/Dark theme/);assert.match(h.view(),/Find your match/);
 await h.nav('shop');await h.click('compare','prod_1');assert.match(await h.nav('compare'),/Chronograph Royal Edition/);
 await h.nav('guide');assert.equal(await h.form('guide',{q:'headphones'}),'');assert.match(h.view(),/Acoustic One Wireless Studio Headphones/);
 await h.nav('product/prod_1');assert.match(await h.nav('home'),/Recently viewed/);
 await h.form('login',{email:'customer@front.test',password:pass});assert.match(await h.nav('tools'),/Saved shopping bag/);await h.nav('support');assert.equal(await h.form('ticket',{subject:'UI QA',text:'Question about the product.'}),'');assert.match(h.view(),/UI QA/);
 const o=app.db.read().orders.find(o=>o.user.email==='customer@front.test');assert.match(await h.nav('invoice/'+o._id),/Print \/ Save PDF/);
 await h.click('logout');assert.equal(await h.form('login',{email:'customer@front.test',password:pass}),'');
 for(const [route,label] of [['banners','Banner studio'],['finance','Finance & expenses'],['suppliers','Suppliers & purchases'],['returns','Returns & refunds'],['tickets','Customer support tickets'],['abandoned','Abandoned shopping bags'],['business','Business configuration'],['backup','Catalog backup & recovery']]){
   assert.ok((await h.nav('admin/'+route)).includes(label),route+' '+h.view().slice(-350));
 }
 await h.nav('admin/banners');assert.match(h.view(),/type="file"/);assert.match(h.view(),/Hero slide 3/);assert.equal(await h.form('banner',{title:'Test second hero',label:'Test',description:'Banner QA',image:'/images/prod_2.webp',cta:'Shop',href:'shop',enabled:'on'},'hero2'),'');await h.nav('home');await h.click('hero-slide','1');assert.match(h.view(),/Test second hero/);
 await h.nav('admin/products');assert.match(h.view(),/Choose images/);assert.match(h.view(),/Variants/);assert.match(h.view(),/Bulk product import/);
});
test('63 account menu, accessible sign-in and register tabs, recovery availability and password confirmation',async()=>{
 const h=makeHarness();await h.ready;
 assert.match(h.view(),/class="account-menu"/);assert.match(h.view(),/Forgot password\?/);
 let v=await h.nav('account');for(const label of ['Your orders','Wishlist','Shopping tools','Support tickets','Account security'])assert.ok(v.includes(label));
 v=await h.nav('login');assert.match(v,/class="auth-shell"/);assert.match(v,/data-password-toggle/);assert.match(v,/Forgot password\?/);assert.match(v,/data-form="login"/);
 v=await h.nav('register');assert.match(v,/Confirm password/);
 assert.match(await h.form('register',{name:'Mismatch',email:'mismatch@front.test',password:pass,confirmPassword:'wrong'}),/Passwords do not match/);
 assert.match(await h.nav('forgot'),/Email recovery is temporarily unavailable/);
 h.t.state.config.passwordRecovery=true;assert.match(await h.nav('forgot'),/Send recovery code/);
 h.t.state.recovery={email:'buyer@example.test',challenge:'a'.repeat(64)};assert.match(await h.nav('forgot'),/Enter your recovery code/);assert.match(h.view(),/6-digit recovery code/);assert.match(h.view(),/Send another code/);assert.match(await h.form('recovery-code',{code:'000000',password:pass,confirmPassword:'wrong'}),/Passwords do not match/);await h.click('recovery-change');assert.match(h.view(),/Send recovery code/);
 assert.match(await h.nav('reset/not-valid'),/Reset link is invalid/);
 assert.match(await h.nav('reset/'+'a'.repeat(64)),/Confirm password/);
 assert.match(await h.form('reset',{password:pass,confirmPassword:'wrong'}),/Passwords do not match/);
});
test('65 existing customer tab fetches newly published banner and catalog on storefront navigation',async()=>{
 const h=makeHarness();await h.ready;await h.nav('shop');
 app.db.update(d=>{d.settings.banners||={};d.settings.banners.hero1={enabled:true,title:'New customer-facing banner',image:'/images/prod_3.webp',label:'QA campaign',description:'Updated while guest page was open',cta:'Shop',href:'shop'};});
 const v=await h.nav('home');assert.match(v,/New customer-facing banner/);assert.match(v,/prod_3\.webp/);
});

test('Customer sign-in stays in storefront, shows success toast and persistent cart; Google callback shares behavior',async()=>{
 const h=makeHarness();await h.ready;
 assert.match(h.view(),/class="floating-cart" href="#bag"/);
 await h.nav('register');const email='navbar-customer@front.test';assert.equal(await h.form('register',{name:'Cart Buyer',email,password:pass}),'');
 assert.equal(h.context.location.hash,'#home');assert.match(h.toast.textContent,/Account created successfully/);await h.nav('home');assert.doesNotMatch(h.view(),/class="account-cards"/);
 await h.click('logout');await h.nav('login');
 assert.match(await h.form('login',{email,password:'wrong-password'}),/Invalid email or password/);assert.notEqual(h.toast.textContent,'Successfully logged in!');
 assert.equal(await h.form('login',{email,password:pass}),'');assert.equal(h.context.location.hash,'#home');assert.equal(h.toast.textContent,'Successfully logged in!');
 await h.nav('shop');await h.click('quick-add','prod_1');assert.equal(h.bag.textContent,1);assert.equal(h.cart.textContent,1);
 assert.match(await h.nav('shop'),/class="cart-count">1<\/span>/);
 assert.match(await h.nav('account'),/Hello, Cart/);assert.match(h.view(),/class="floating-cart"/);
 await h.click('logout');await h.nav('login');await h.googleLogin(googleToken('google-customer@front.test'));assert.equal(h.t.state.user.role,'customer');assert.equal(h.context.location.hash,'#home');assert.equal(h.toast.textContent,'Successfully logged in!');
 assert.match(await h.nav('home'),/class="cart-count">1<\/span>/);assert.doesNotMatch(h.view(),/class="account-cards"/);
 await h.click('logout');await h.nav('login');await h.form('login',{email:'customer@front.test',password:pass});assert.equal(h.context.location.hash,'#admin');assert.equal(h.toast.textContent,'Successfully logged in!');
 assert.doesNotMatch(await h.nav('admin'),/class="floating-cart"/);
});

test('Homepage merchandising UI publishes admin section order, labels, visibility, limits and hero order',async()=>{
 const admin=makeHarness();await admin.ready;await admin.nav('login');await admin.form('login',{email:'customer@front.test',password:pass});
 assert.match(await admin.nav('admin/homepage'),/Homepage layout/);
 const sections=admin.t.state.merchandising.sections;
 const fields={};sections.forEach((x,i)=>{fields['title-'+x.key]=x.key==='new-arrivals'?'Fresh finds <test>':x.title;fields['enabled-'+x.key]=x.key==='offers'?'':'on';fields['limit-'+x.key]='2';fields['position-'+x.key]=String(i===0?2:i===1?1:i+1)});
 Object.assign(fields,{'position-hero1':'2','position-hero2':'1','position-hero3':'3'});
 assert.equal(await admin.form('homepage-layout',fields),'');assert.equal(admin.toast.textContent,'Homepage layout published.');
 const guest=makeHarness();await guest.ready;assert.match(guest.view(),/Fresh finds &lt;test&gt;/);assert.doesNotMatch(guest.view(),/data-home-section="offers"/);
 assert.match(guest.view(),/Test second hero/);assert.ok(guest.view().indexOf('data-home-section="new-arrivals"')<guest.view().indexOf('data-home-section="categories"'));
 assert.equal((guest.view().split('data-home-section="new-arrivals"')[1].split('</section>')[0].match(/class="product-card"/g)||[]).length,2);
 const denied=await fetch(base+'/api/admin/homepage',{method:'PUT',headers:{'Content-Type':'application/json','X-Xervali-Request':'1'},body:JSON.stringify({sections,heroOrder:['hero1','hero2','hero3']})});assert.equal(denied.status,401);
 fields['position-hero1']='1';assert.match(await admin.form('homepage-layout',fields),/unique position/);
});
test('83 frontend business configuration, currency display, WhatsApp and custom payment details',async()=>{
 const priorApp=app,priorBase=base;app=createApp({dataFile:':memory:'});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;
 try{
 const passwordHash=await S.hashPassword(pass);app.db.update(d=>d.users.push({_id:'business-admin',name:'Business Admin',email:'customer@front.test',role:'admin',passwordHash,wishlist:[],createdAt:C.now()}));
 const a=makeHarness();await a.ready;await a.nav('login');await a.form('login',{email:'customer@front.test',password:pass});await a.nav('admin/business');
 assert.match(a.view(),/Default storefront and offline payment currency/);
 assert.equal(await a.form('business',{defaultCurrency:'PKR','rate-PKR':'280',whatsapp:'03001234567',whatsappEnabled:'on',whatsappMessage:'Hello & welcome',cities:''}),'');
 await a.nav('admin/payments');assert.match(a.view(),/Add manual payment method/);
 assert.equal(await a.form('payment-method',{label:'QA Custom Wallet',instructions:'QA wallet & reference',enabled:'on'}),'');
 const b=makeHarness();await b.ready;assert.match(b.view(),/floating-whatsapp/);assert.match(b.view(),/wa.me\/923001234567\?text=Hello%20%26%20welcome/);
 assert.match(await b.nav('shop'),/PKR/);
 await b.form('register',{name:'Currency Buyer',email:'currency@front.test',password:pass});await b.nav('product/prod_1');await b.form('add-bag',{qty:'1'},'prod_1');
 const checkout=await b.nav('checkout');assert.match(checkout,/QA Custom Wallet/);assert.match(checkout,/Amount due \(estimated\)/);assert.match(checkout,/PKR/);
 const id=b.t.state.config.paymentOptions.find(p=>p.label==='QA Custom Wallet').id;
 assert.equal(await b.form('place-order',{name:'Currency Buyer',phone:'0000000',address:'1 Test Street',city:'Test City',postalCode:'1234',country:'Pakistan',paymentMethod:id}),'');
 assert.match(await b.nav('orders'),/QA wallet &amp; reference/);assert.match(b.view(),/PKR/);
 const o=app.db.read().orders.find(o=>o.paymentMethod===id);assert.match(await b.nav('invoice/'+o._id),/Original payment amount:.*PKR/);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app=priorApp;base=priorBase;}
});
test('85 currency follows admin forms, customer checkout, reporting and historical invoices',async()=>{
 const priorApp=app,priorBase=base;app=createApp({dataFile:':memory:'});await new Promise(r=>app.server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+app.server.address().port;
 try{
 const passwordHash=await S.hashPassword(pass);app.db.update(d=>d.users.push({_id:'currency-admin',name:'Currency Admin',email:'currency-admin@front.test',role:'admin',passwordHash,wishlist:[],createdAt:C.now()}));
 const a=makeHarness();await a.ready;await a.nav('login');assert.equal(await a.form('login',{email:'currency-admin@front.test',password:pass}),'');
 await a.nav('admin/business');
 assert.equal(await a.form('business',{defaultCurrency:'PKR','rate-PKR':'280','rate-EUR':'0.9','rate-GBP':'0.8','rate-AED':'3.67',shippingFeePkr:'500',freeShippingPkr:'',whatsapp:'',cities:''}),'');
 assert.match(a.view(),/Flat delivery fee \(PKR\)/);
 assert.match(await a.nav('admin/products'),/Price \(PKR\)/);
 assert.equal(await a.form('admin-product',{name:'Currency QA product',category:'Timepieces',brand:'Xervali',price:'2800',originalPrice:'2800',stock:'5',description:'Currency test',image:'/images/prod_1.webp'}),'');
 const product=a.t.state.products.find(p=>p.name==='Currency QA product');assert.equal(product.price,10);
 assert.match(await a.nav('admin/finance'),/Amount \(PKR\)/);
 assert.match(await a.nav('admin/coupons'),/Minimum purchase \(PKR\)/);
 const b=makeHarness();await b.ready;await b.nav('register');assert.equal(await b.form('register',{name:'Currency Buyer',email:'currency-buyer@front.test',password:pass}),'');
 await b.nav('product/'+product._id);assert.match(b.view(),/PKR[^<]*2,800\.00/);
 await b.form('add-bag',{qty:'1'},product._id);
 assert.match(await b.nav('bag'),/Shipping<\/span><span>PKR[^<]*500\.00/);
 assert.match(await b.nav('checkout'),/Total<\/span><span>PKR[^<]*3,300\.00/);
 assert.equal(await b.form('place-order',{name:'Currency Buyer',phone:'0000000',address:'1 Test Street',city:'Test City',postalCode:'1234',country:'Pakistan',paymentMethod:'Cash on delivery'}),'');
 const o=app.db.read().orders.find(o=>o.orderItems.some(i=>i.productId===product._id));assert.equal(o.paymentAmount,3300);
 assert.match(await b.nav('invoice/'+o._id),/Shipping<\/span><span>PKR[^<]*500\.00/);
 await a.nav('admin/business');assert.equal(await a.form('business',{defaultCurrency:'EUR','rate-PKR':'280','rate-EUR':'0.9','rate-GBP':'0.8','rate-AED':'3.67',shippingFeePkr:'500',freeShippingPkr:'',whatsapp:'',cities:''}),'');
 await b.t.refreshGlobal();assert.match(await b.nav('product/'+product._id),/€9\.00/);
 assert.match(await b.nav('invoice/'+o._id),/PKR[^<]*3,300\.00/);
 assert.match(await a.nav('admin/products'),/Price \(EUR\)/);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));app=priorApp;base=priorBase;}
});
