'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Store,SupabaseStore}=require('./store'),{config}=require('./config');
const {AsyncLocalStorage}=require('node:async_hooks'),{initialOwner,roleChange}=require('./identity');
const S=require('./security'),C=require('./commerce'),I=require('./integrations'),A=require('./admin');
const {fail,str,email,integer,cents,password,random,hash,hashPassword,checkPassword,publicUser,makeTotp,verifyTotp,verifyStripeSignature}=S;
const {id,now,byId,quote,productInput,createOrder,cancel,markPaid}=C;
const LIMIT=64*1024;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png','.ico':'image/x-icon','.txt':'text/plain; charset=utf-8'};
async function rawBody(req){
 if(Number(req.headers['content-length']||0)>LIMIT){req.resume();fail(413,'Request is too large.');}
 return new Promise((resolve,reject)=>{const chunks=[];let size=0,tooLarge=false;req.on('data',chunk=>{size+=chunk.length;if(size>LIMIT){if(!tooLarge){tooLarge=true;reject(new S.HttpError(413,'Request is too large.'));}return;}if(!tooLarge)chunks.push(chunk);});req.on('end',()=>{if(!tooLarge)resolve(Buffer.concat(chunks));});req.on('error',reject);req.on('aborted',()=>reject(new S.HttpError(400,'Request interrupted.')));});
}
async function body(req){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))fail(415,'Send application/json.');let b;try{b=JSON.parse(await rawBody(req));}catch(e){if(e.status)throw e;fail(400,'Malformed JSON.');}if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'Expected a JSON object.');return b;}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
function csvCell(v){let s=String(v??'');if(/^[\s]*[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function createApp(overrides={}){
 const cfg=config(overrides);
 let secretKey;
 if(cfg.encryptionKey){if(!/^[a-f0-9]{64}$/i.test(cfg.encryptionKey))throw Error('APP_ENCRYPTION_KEY must be 64 hex characters.');secretKey=Buffer.from(cfg.encryptionKey,'hex');}
 else if(cfg.production||cfg.supabaseUrl)throw Error('Hosted storage requires APP_ENCRYPTION_KEY.');
 else if(cfg.dataFile===':memory:')secretKey=crypto.randomBytes(32);
 else {const keyFile=cfg.dataFile+'.key';fs.mkdirSync(path.dirname(keyFile),{recursive:true,mode:0o700});try{fs.writeFileSync(keyFile,crypto.randomBytes(32),{flag:'wx',mode:0o600});}catch(err){if(err.code!=='EEXIST')throw err;}secretKey=fs.readFileSync(keyFile);if(secretKey.length!==32)throw Error('Invalid local encryption key.');}
 const hosted=!!cfg.supabaseUrl;
 if(cfg.vercel&&!hosted&&!cfg.store)throw Error('Vercel cannot use local SQLite storage.');
 const backend=cfg.store||(hosted?new SupabaseStore({url:cfg.supabaseUrl,key:cfg.supabaseKey,ownerFactory:()=>initialOwner(cfg.ownerPassword,cfg.ownerEmail),request:cfg.databaseFetch||fetch}):new Store(cfg.dataFile));
 const authContext=new AsyncLocalStorage();
 function checkCurrent(data){
  const ctx=authContext.getStore();if(!ctx)return;
  const session=data.sessions.find(s=>s.hash===ctx.sessionHash&&s.expires>Date.now()&&s.userId===ctx.userId);
  const u=byId(data.users,ctx.userId);
  if(!session||!u||u.role!==ctx.role)fail(401,'Your permissions changed. Sign in again.');
  if(ctx.required==='admin'&&u.role!=='admin')fail(403,'Administrator access required.');
 }
 const db={
  async read(){const data=await backend.read();checkCurrent(data);return data;},
  async update(fn){return backend.update(data=>{checkCurrent(data);return fn(data);});}
 };
 let initPromise;
 function ready(){
  if(!initPromise)initPromise=(async()=>{
   if(backend.ready)await backend.ready();
   else {
    const old=await backend.read();
    if(!old.ownerInitialized&&!old.users.length){
     if(!cfg.ownerPassword){if(cfg.dataFile!==':memory:')fail(503,'Configure OWNER_PASSWORD before starting a new store.');return;}
     const owner=await initialOwner(cfg.ownerPassword,cfg.ownerEmail);
     await backend.update(d=>{if(!d.ownerInitialized&&!d.users.length){d.users.push(owner);d.ownerInitialized=true;}});
    }
   }
  })().catch(e=>{initPromise=null;throw e;});
  return initPromise;
 }
 const seal=v=>S.encryptSecret(v,secretKey),unseal=v=>S.decryptSecret(v,secretKey);
 const stripeReady=!!(cfg.stripeKey&&cfg.stripeWebhook&&cfg.origin);
 const recoveryReady=!!(cfg.resendKey&&cfg.resetFrom&&cfg.origin);
 const external=cfg.fetch||fetch;
 const routes=[];
 function route(method,pattern,auth,fn){routes.push({method,pattern:new RegExp('^/api'+pattern+'$'),auth,fn});}
 function cookie(res,value,maxAge){res.setHeader('Set-Cookie','xervali_session='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(cfg.production?'; Secure':''));}
 function sessionToken(req){return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('xervali_session='))?.slice(16)||'';}
 async function authenticate(req){const token=sessionToken(req);if(!/^[a-f0-9]{64}$/.test(token))return null;const d=(await db.read());const session=d.sessions.find(s=>s.hash===hash(token)&&s.expires>Date.now());return session?byId(d.users,session.userId):null;}
 async function login(res,user){const token=random();await db.update(d=>{const fresh=byId(d.users,user._id);if(!fresh||fresh.passwordHash!==user.passwordHash||fresh.totpSecret!==user.totpSecret||fresh.role!==user.role)fail(409,'Account security changed. Sign in again.');d.sessions=d.sessions.filter(s=>s.expires>Date.now());d.sessions.push({hash:hash(token),userId:user._id,expires:Date.now()+7*86400000});});cookie(res,token,7*86400);return publicUser(user);}
 const rate=new Map();
 const rateTimer=setInterval(()=>{for(const [k,v] of rate)if(v.until<=Date.now())rate.delete(k);},60000);rateTimer.unref();
 function ip(req){return cfg.vercel&&typeof req.headers['x-vercel-forwarded-for']==='string'?req.headers['x-vercel-forwarded-for'].split(',')[0].trim():req.socket.remoteAddress||'unknown';}
 async function limit(key,max,ms){if(backend.limit)return backend.limit(hash(key),max,ms);const t=Date.now();let v=rate.get(key);if(!v||v.until<=t){if(rate.size>20000)fail(503,'Please try again later.');v={count:0,until:t+ms};rate.set(key,v);}if(++v.count>max)fail(429,'Too many requests. Please wait and try again.');}
 function publicProduct(p){return {...p,reviews:(p.reviews||[]).map(({userId,...review})=>review)};}
 function product(d,productId){const p=byId(d.products,productId);if(!p)fail(404,'Product not found.');return p;}
 function order(d,orderId,u){const o=d.orders.find(o=>o._id===orderId||o.orderNumber===orderId);if(!o||u.role!=='admin'&&o.user._id!==u._id)fail(404,'Order not found.');return o;}
 function orderView(o){const {idempotencyKey,requestFingerprint,stripeSessionId,staffNotes,...x}=o;return x;}
 route('GET','/health',null,async ()=>{await db.read();return {status:'online',storeName:'XERVALI',database:hosted?'PostgreSQL (Supabase)':'SQLite'};});
 route('GET','/config',null,async ()=>({googleClientId:cfg.googleClientId||null,passwordRecovery:recoveryReady,paymentMethods:[...(cfg.cod?['Cash on delivery']:[]),...(stripeReady?['Stripe']:[])],currency:'USD',taxRateBps:cfg.taxBps}));
 route('POST','/auth/register',null,async ({b,res})=>{
  const e=email(b.email),name=str(b.name,'name',2,100),pw=await hashPassword(b.password);
  if(e===cfg.ownerEmail)fail(409,'This address is reserved for the store owner.');
  const u=await db.update(d=>{if(d.users.some(u=>u.email===e))fail(409,'An account already exists for this email.');const u={_id:id(),email:e,name,passwordHash:pw,role:'customer',loyaltyPoints:0,wishlist:[],createdAt:now()};d.users.push(u);return u;});
  return [201,await login(res,u)];
 });
 // Equal-cost password check for unknown accounts.
 const fakeHashPromise=hashPassword(random()+random().slice(0,16));
 route('POST','/auth/login',null,async ({b,req,res})=>{
  const e=email(b.email);await limit('login:'+ip(req)+':'+e,8,15*60000);
  const user=(await db.read()).users.find(u=>u.email===e);
  const valid=await checkPassword(b.password,user?.passwordHash||await fakeHashPromise);
  if(!user||!user.passwordHash||!valid)fail(401,'Invalid email or password.');
  if(user.totpSecret){
   if(!b.code)fail(428,'Enter the code from your authenticator.');
   await db.update(d=>{const u=byId(d.users,user._id);if(!u||u.passwordHash!==user.passwordHash||u.totpSecret!==user.totpSecret||u.role!==user.role)fail(409,'Account security changed. Sign in again.');const step=verifyTotp(unseal(u.totpSecret),b.code,u.lastTotpStep);if(step===null)fail(401,'Invalid or previously used authenticator code.');u.lastTotpStep=step;});
  }
  return login(res,user);
 });
 route('POST','/auth/google',null,async ({b,res})=>{
  const p=await I.googleCredential(b.credential,cfg.googleClientId,external);const e=email(p.email);
  if(e===cfg.ownerEmail)fail(403,'Use password sign-in for this account.');
  const u=await db.update(d=>{let u=d.users.find(u=>u.googleId===p.sub);if(u){if(u.role==='admin'||u.totpSecret)fail(403,'Use password and authenticator for this account.');return u;}if(d.users.some(u=>u.email===e))fail(409,'This email already has a password account. Sign in with your password.');u={_id:id(),name:str(p.name||e.split('@')[0],'name',1,100),email:e,googleId:p.sub,role:'customer',wishlist:[],loyaltyPoints:0,createdAt:now()};d.users.push(u);return u;});
  return login(res,u);
 });
 route('GET','/auth/profile','user',async ({u})=>publicUser(u));
 route('GET','/auth/users','admin',async ()=>(await db.read()).users.map(publicUser));
 route('PUT','/auth/users/([^/]+)/role','admin',async ({u,p,b,req,res})=>{
  await limit('role:'+u._id,12,15*60000);
  if(!await checkPassword(b.password,u.passwordHash))fail(401,'Confirm your current password.');
  const result=await db.update(d=>{const result=roleChange(d,u._id,p[0],b.role,u.passwordHash,b.code,unseal);if(result.changed)A.activity(d,u,'Role changed',result.user.name,result.user.role);return result;});
  if(result.self&&result.changed)cookie(res,'',0);
  return result;
 });
 route('GET','/auth/role-history','admin',async ()=>((await db.read()).roleHistory||[]).slice(0,100));
 route('POST','/auth/change-password','user',async ({u,b,res})=>{
  if(!await checkPassword(b.password,u.passwordHash))fail(401,'Confirm your current password.');
  if(b.password===b.newPassword)fail(400,'Choose a different password.');
  const pw=await hashPassword(b.newPassword);
  await db.update(d=>{const x=byId(d.users,u._id);if(x.passwordHash!==u.passwordHash)fail(409,'Password changed. Sign in again.');
   if(x.totpSecret){const step=verifyTotp(unseal(x.totpSecret),b.code,x.lastTotpStep);if(step===null)fail(401,'Enter a fresh authenticator code.');x.lastTotpStep=step;}
   x.passwordHash=pw;d.sessions=d.sessions.filter(s=>s.userId!==x._id);d.resets=d.resets.filter(r=>r.userId!==x._id);
  });cookie(res,'',0);return {message:'Password changed. Sign in again.'};
 });
 route('POST','/auth/logout',null,async ({req,res})=>{const t=sessionToken(req);if(t)await db.update(d=>{d.sessions=d.sessions.filter(s=>s.hash!==hash(t));});cookie(res,'',0);return {message:'Signed out.'};});
 route('POST','/auth/forgot-password',null,async ({b})=>{
  if(!recoveryReady)fail(503,'Password recovery email has not been configured.');
  const e=email(b.email);const u=(await db.read()).users.find(u=>u.email===e&&u.passwordHash);if(u){const token=random();await db.update(d=>{d.resets=d.resets.filter(r=>r.userId!==u._id&&r.expires>Date.now());d.resets.push({hash:hash(token),userId:u._id,expires:Date.now()+1800000});});try{await I.mailReset(cfg,e,token,external);}catch{console.error('Password recovery email delivery failed. Check email provider configuration.');}}
  return {message:'If an eligible account exists, a reset email will be sent.'};
 });
 route('POST','/auth/reset-password',null,async ({b})=>{
  const token=str(b.token,'reset token',64,64),pw=await hashPassword(b.password);
  await db.update(d=>{const r=d.resets.find(r=>r.hash===hash(token)&&r.expires>Date.now());if(!r)fail(400,'Reset link is invalid or expired.');const u=byId(d.users,r.userId);if(!u)fail(400,'Reset link is invalid.');u.passwordHash=pw;d.resets=d.resets.filter(x=>x.userId!==u._id);d.sessions=d.sessions.filter(x=>x.userId!==u._id);});return {message:'Password changed. Please sign in.'};
 });
 route('GET','/2fa/status','user',async ({u})=>({enabled:!!u.totpSecret}));
 route('POST','/2fa/setup','user',async ({u,b})=>{
  if(!await checkPassword(b.password,u.passwordHash))fail(401,'Password confirmation failed.');
  if(u.totpSecret)fail(409,'Two-factor authentication is already enabled.');
  const secret=makeTotp();await db.update(d=>{const x=byId(d.users,u._id);if(x.totpSecret)fail(409,'Already enabled.');x.pendingTotp={secret:seal(secret),expires:Date.now()+600000};});
  return {secret,uri:'otpauth://totp/'+encodeURIComponent('XERVALI:'+u.email)+'?secret='+secret+'&issuer=XERVALI'};
 });
 route('POST','/2fa/enable','user',async ({u,b})=>await db.update(d=>{
  const x=byId(d.users,u._id);if(x.totpSecret||!x.pendingTotp||x.pendingTotp.expires<Date.now())fail(400,'Start a new setup.');
  const step=verifyTotp(unseal(x.pendingTotp.secret),b.code);if(step===null)fail(400,'Invalid authenticator code.');
  x.totpSecret=x.pendingTotp.secret;x.lastTotpStep=step;delete x.pendingTotp;
  // Other active sessions must sign in again with 2FA.
  d.sessions=d.sessions.filter(s=>s.userId!==u._id);return {enabled:true,message:'Two-factor enabled. Sign in again.'};
 }));
 route('POST','/2fa/disable','user',async ({u,b})=>{
  if(!await checkPassword(b.password,u.passwordHash))fail(401,'Password confirmation failed.');
  return await db.update(d=>{const x=byId(d.users,u._id);if(!x.totpSecret||verifyTotp(unseal(x.totpSecret),b.code,x.lastTotpStep)===null)fail(401,'Invalid authenticator code.');delete x.totpSecret;delete x.lastTotpStep;d.sessions=d.sessions.filter(s=>s.userId!==u._id);return {enabled:false};});
 });
 route('GET','/products',null,async ({url})=>{
  const q=url.searchParams;let p=(await db.read()).products;
  const search=(q.get('search')||'').slice(0,120).toLowerCase();if(search)p=p.filter(x=>[x.name,x.brand,x.category,x.description].some(v=>v.toLowerCase().includes(search)));
  const cat=q.get('category');if(cat&&cat!=='all')p=p.filter(x=>x.category===cat);
  if(q.get('featured')==='true')p=p.filter(x=>x.isFeatured);
  if(q.get('inStock')==='true')p=p.filter(x=>x.stock>0);if(q.get('sale')==='true')p=p.filter(x=>x.originalPrice>x.price);
  for(const [key,fn] of [['minPrice',(p,v)=>p.price>=v],['maxPrice',(p,v)=>p.price<=v]])if(q.has(key)){const v=Number(q.get(key));if(!Number.isFinite(v)||v<0)fail(400,'Invalid price filter.');p=p.filter(x=>fn(x,v));}
  if(q.get('sort')==='price-asc')p.sort((a,b)=>a.price-b.price);else if(q.get('sort')==='price-desc')p.sort((a,b)=>b.price-a.price);else if(q.get('sort')==='name')p.sort((a,b)=>a.name.localeCompare(b.name));
  return p.map(publicProduct);
 });
 route('GET','/products/([^/]+)',null,async ({p})=>publicProduct(product((await db.read()),p[0])));
 route('POST','/products','admin',async ({b,u})=>[201,await db.update(d=>{const p=productInput(d,b);d.products.push(p);A.activity(d,u,'Product created',p.name,'Catalogue updated');return p;})]);
 route('PUT','/products/([^/]+)','admin',async ({p,b,u})=>await db.update(d=>{const old=product(d,p[0]);const x=productInput(d,b,old);d.products[d.products.indexOf(old)]=x;A.activity(d,u,'Product edited',x.name,old.stock===x.stock?'Catalogue updated':'Stock '+old.stock+' → '+x.stock);return x;}));
 route('DELETE','/products/([^/]+)','admin',async ({p,u})=>await db.update(d=>{const removed=product(d,p[0]);if(d.orders.some(o=>['Processing','Awaiting payment','Shipped'].includes(o.status)&&o.orderItems.some(i=>i.productId===p[0])))fail(409,'Product is part of an active order.');d.products=d.products.filter(x=>x._id!==p[0]);for(const u of d.users)u.wishlist=(u.wishlist||[]).filter(i=>i!==p[0]);A.activity(d,u,'Product deleted',removed.name,'Catalogue updated');return {message:'Product removed.'};}));
 route('POST','/products/([^/]+)/reviews','user',async ({p,b,u})=>[201,await db.update(d=>{const x=product(d,p[0]);if(!d.orders.some(o=>o.user._id===u._id&&o.status==='Delivered'&&o.isPaid&&o.orderItems.some(i=>i.productId===p[0])))fail(403,'Reviews require a delivered purchase.');if(x.reviews.some(r=>r.userId===u._id))fail(409,'You already reviewed this item.');x.reviews.push({_id:id(),userId:u._id,user:u.name,rating:integer(b.rating,'rating',1,5),comment:str(b.comment,'review',2,1000),date:now()});x.numReviews=x.reviews.length;x.rating=Math.round(x.reviews.reduce((s,r)=>s+r.rating,0)/x.numReviews*10)/10;return publicProduct(x);})]);
 route('GET','/categories',null,async ()=>(await db.read()).categories);
 route('POST','/categories','admin',async ({b,u})=>[201,await db.update(d=>{const name=str(b.name,'category name',2,100);if(d.categories.some(c=>c.name.toLowerCase()===name.toLowerCase()))fail(409,'Category already exists.');const c={_id:id(),name,slug:name.toLowerCase().replace(/[^a-z0-9]+/g,'-'),description:str(b.description||name,'description',1,500)};d.categories.push(c);A.activity(d,u,'Category created',c.name,'Catalogue updated');return c;})]);
 route('DELETE','/categories/([^/]+)','admin',async ({p,u})=>await db.update(d=>{const c=byId(d.categories,p[0]);if(!c)fail(404,'Category not found.');if(d.products.some(x=>x.category===c.name))fail(409,'Move products before deleting this category.');d.categories=d.categories.filter(x=>x._id!==p[0]);A.activity(d,u,'Category deleted',c.name,'Catalogue updated');return {message:'Category removed.'};}));
 route('GET','/coupons','admin',async ()=>(await db.read()).coupons);
 route('POST','/coupons','admin',async ({b,u})=>[201,await db.update(d=>{const code=str(b.code,'code',2,50).toUpperCase();if(!/^[A-Z0-9_-]+$/.test(code))fail(400,'Invalid coupon code.');if(d.coupons.some(c=>c.code===code))fail(409,'Coupon already exists.');if(!['percentage','fixed'].includes(b.discountType))fail(400,'Invalid discount type.');const value=b.discountType==='percentage'?integer(b.discountValue,'percentage',1,100):cents(b.discountValue)/100;if(value<=0)fail(400,'Discount must be positive.');const expiry=str(b.expiryDate,'expiry date',10,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(expiry)||!Number.isFinite(Date.parse(expiry))||new Date(expiry).toISOString().slice(0,10)!==expiry||Date.parse(expiry+'T23:59:59Z')<Date.now())fail(400,'Choose a valid future expiration.');const c={_id:id(),code,discountType:b.discountType,discountValue:value,minPurchase:cents(b.minPurchase??0)/100,expiryDate:expiry,isActive:true,usageCount:0};d.coupons.push(c);A.activity(d,u,'Coupon created',c.code,'Promotion created');return c;})]);
 route('DELETE','/coupons/([^/]+)','admin',async ({p,u})=>await db.update(d=>{const c=byId(d.coupons,p[0]);if(!c)fail(404,'Coupon not found.');d.coupons=d.coupons.filter(c=>c._id!==p[0]);A.activity(d,u,'Coupon deleted',c.code,'Promotion removed');return {message:'Coupon removed.'};}));
 route('POST','/coupons/validate',null,async ({b})=>{const q=quote((await db.read()),b.orderItems,b.code,cfg.taxBps);return {valid:true,discountAmount:q.discountAmount,totalPrice:q.totalPrice};});
 route('POST','/orders/quote',null,async ({b})=>quote((await db.read()),b.orderItems,b.couponCode,cfg.taxBps));
 route('POST','/orders','user',async ({b,u})=>{
  const method=b.paymentMethod;if(!(method==='Cash on delivery'&&cfg.cod)&&!(method==='Stripe'&&stripeReady))fail(400,'Selected payment method is unavailable.');
  const result=await db.update(d=>createOrder(d,u,b,cfg.taxBps,method));return [result.created?201:200,orderView(result.order)];
 });
 route('GET','/orders/my','user',async ({u})=>(await db.read()).orders.filter(o=>o.user._id===u._id).map(orderView));
 route('GET','/orders','admin',async ()=>(await db.read()).orders.map(o=>({...orderView(o),staffNotes:o.staffNotes||[]})));
 route('GET','/orders/([^/]+)','user',async ({p,u})=>orderView(order((await db.read()),p[0],u)));
 route('POST','/orders/([^/]+)/checkout','user',async ({p,u})=>{
  if(!stripeReady)fail(503,'Card payments are not configured.');
  let o=order((await db.read()),p[0],u);if(o.user._id!==u._id||o.paymentMethod!=='Stripe'||o.isPaid||o.status!=='Awaiting payment')fail(409,'Order is not awaiting card payment.');
  if(o.checkoutUrl)return {url:o.checkoutUrl};
  // Record initiation before provider call, preventing a concurrent local cancellation.
  await db.update(d=>{const x=order(d,p[0],u);if(x.status!=='Awaiting payment')fail(409,'Order is no longer awaiting payment.');if(x.checkoutStarted&&Date.now()-x.checkoutStarted>=20*3600000)fail(409,'Checkout requires administrator reconciliation.');x.checkoutStarted=x.checkoutStarted||Date.now();});
  const session=await I.stripeRequest(cfg,'checkout/sessions',{mode:'payment','payment_method_types[0]':'card','line_items[0][price_data][currency]':'usd','line_items[0][price_data][product_data][name]':'XERVALI order '+o.orderNumber,'line_items[0][price_data][unit_amount]':String(cents(o.totalPrice)),'line_items[0][quantity]':'1','metadata[order_id]':o._id,success_url:cfg.origin+'/#orders',cancel_url:cfg.origin+'/#orders',client_reference_id:o._id},'xervali-'+o._id,external);
  if(typeof session.id!=='string'||typeof session.url!=='string'||!session.url.startsWith('https://checkout.stripe.com/'))fail(502,'Invalid provider response.');
  await db.update(d=>{const x=order(d,p[0],u);x.stripeSessionId=session.id;x.checkoutUrl=session.url;});return {url:session.url};
 });
 route('POST','/orders/([^/]+)/cancel','user',async ({p,u})=>await db.update(d=>{const o=order(d,p[0],u);if(o.checkoutStarted&&o.status!=='Cancelled')fail(409,'Card checkout must expire before cancellation.');cancel(d,o);A.activity(d,u,'Order cancelled',o.orderNumber,'Stock restored if eligible');return orderView(o);}));
 route('PUT','/orders/([^/]+)/status','admin',async ({p,b,u})=>await db.update(d=>{
  const o=order(d,p[0],u);if(b.status==='Cancelled'){if(o.checkoutStarted&&o.status!=='Cancelled')fail(409,'Card checkout must expire before cancellation.');cancel(d,o);A.activity(d,u,'Order cancelled',o.orderNumber,'Stock restored if eligible');return orderView(o);}
  const next={Processing:['Shipped'],Shipped:['Delivered'],Delivered:[],Cancelled:[]}[o.status]||[];
  if(o.status!==b.status&&!next.includes(b.status))fail(409,'Invalid order status transition.');
  if(o.paymentMethod==='Stripe'&&!o.isPaid)fail(409,'Cannot ship an unpaid card order.');
  if(b.status==='Shipped')o.trackingNumber=str(b.trackingNumber||o.trackingNumber,'tracking number',2,100);o.status=b.status;A.activity(d,u,'Order updated',o.orderNumber,o.status);return orderView(o);
 }));
 route('POST','/orders/([^/]+)/confirm-cod','admin',async ({p,u})=>await db.update(d=>{const o=order(d,p[0],u);if(o.paymentMethod!=='Cash on delivery'||o.status!=='Delivered')fail(409,'Only delivered cash-on-delivery orders can be confirmed.');if(!o.isPaid)A.activity(d,u,'Cash payment recorded',o.orderNumber,'COD confirmed');return orderView(markPaid(d,o));}));
 route('GET','/wishlist','user',async ({u})=>(await db.read()).products.filter(x=>(u.wishlist||[]).includes(x._id)).map(publicProduct));
 route('POST','/wishlist','user',async ({u,b})=>await db.update(d=>{const x=byId(d.users,u._id);product(d,str(b.productId,'product ID'));x.wishlist=[...new Set([...(x.wishlist||[]),b.productId])];return d.products.filter(p=>x.wishlist.includes(p._id)).map(publicProduct);}));
 route('DELETE','/wishlist/([^/]+)','user',async ({u,p})=>await db.update(d=>{const x=byId(d.users,u._id);x.wishlist=(x.wishlist||[]).filter(i=>i!==p[0]);return d.products.filter(p=>x.wishlist.includes(p._id)).map(publicProduct);}));
 route('GET','/loyalty','user',async ({u})=>({points:u.loyaltyPoints||0}));
 route('POST','/loyalty/award','admin',async ({b})=>await db.update(d=>{const u=byId(d.users,str(b.userId,'user ID'));if(!u)fail(404,'User not found.');u.loyaltyPoints=integer((u.loyaltyPoints||0)+integer(b.points,'points',1,10000),'total points',0,10000000);return {points:u.loyaltyPoints};}));
 route('GET','/chat/my','user',async ({u})=>(await db.read()).messages.filter(m=>m.userId===u._id));
 route('GET','/chat/messages/([^/]+)','user',async ({u,p})=>{if(u._id!==p[0]&&u.role!=='admin')fail(403,'Conversation access denied.');return (await db.read()).messages.filter(m=>m.userId===p[0]);});
 route('GET','/chat/conversations','admin',async ()=>{const d=(await db.read());return [...new Set(d.messages.map(m=>m.userId))].map(userId=>({userId,userName:byId(d.users,userId)?.name||'Customer',lastMessage:d.messages.filter(m=>m.userId===userId).at(-1)}));});
 route('POST','/chat/send','user',async ({b,u})=>[201,await db.update(d=>{const userId=u.role==='admin'?str(b.targetUserId,'customer ID'):u._id;if(!byId(d.users,userId))fail(404,'Customer not found.');const message={_id:id(),userId,userName:u.name,sender:u.role,text:str(b.text,'message',1,2000),timestamp:now()};d.messages.push(message);return message;})]);
 route('GET','/notifications','admin',async ()=>{const n=(await db.read()).notifications;return {notifications:n,unreadCount:n.filter(x=>!x.read).length};});
 route('PUT','/notifications/read-all','admin',async ()=>await db.update(d=>{d.notifications.forEach(n=>n.read=true);return {notifications:d.notifications,unreadCount:0};}));
 route('PUT','/notifications/([^/]+)/read','admin',async ({p})=>await db.update(d=>{const n=byId(d.notifications,p[0]);if(!n)fail(404,'Notification not found.');n.read=true;return {notifications:d.notifications,unreadCount:d.notifications.filter(x=>!x.read).length};}));
 route('GET','/admin/reports','admin',async ({url})=>A.report(await db.read(),Number(url.searchParams.get('days')||30)));
 route('GET','/admin/inventory','admin',async ()=>A.inventory(await db.read()));
 route('POST','/admin/inventory/adjust','admin',async ({u,b})=>await db.update(d=>A.adjustStock(d,u,b)));
 route('GET','/admin/customers','admin',async ()=>A.customers(await db.read()));
 route('GET','/admin/search','admin',async ({url})=>A.search(await db.read(),url.searchParams.get('q')));
 route('GET','/admin/activity','admin',async ()=>((await db.read()).adminActivity||[]).slice(0,200));
 route('POST','/admin/orders/([^/]+)/notes','admin',async ({p,u,b})=>[201,await db.update(d=>A.addNote(d,u,order(d,p[0],u),b.text))]);
 route('PUT','/admin/coupons/([^/]+)/active','admin',async ({p,u,b})=>await db.update(d=>{
  const c=byId(d.coupons,p[0]);if(!c)fail(404,'Coupon not found.');if(typeof b.active!=='boolean')fail(400,'Invalid coupon status.');
  if(c.isActive!==b.active){c.isActive=b.active;A.activity(d,u,b.active?'Coupon enabled':'Coupon paused',c.code,'Promotion updated');}return c;
 }));
 route('GET','/analytics','admin',async ()=>{const d=(await db.read());const paid=d.orders.filter(o=>o.isPaid);return {revenue:paid.reduce((s,o)=>s+cents(o.totalPrice),0)/100,totalOrders:d.orders.length,paidOrders:paid.length,customers:d.users.filter(u=>u.role==='customer').length,products:d.products.length,lowStock:d.products.filter(p=>p.stock<=5),recentOrders:d.orders.slice(0,5).map(orderView)};});
 route('GET','/settings',null,async ()=>(await db.read()).settings);
 route('PUT','/settings','admin',async ({b,u})=>await db.update(d=>{if(Object.hasOwn(b,'announcement'))d.settings.announcement=str(b.announcement,'announcement',1,250);if(Object.hasOwn(b,'bannerActive')){if(typeof b.bannerActive!=='boolean')fail(400,'Invalid banner status.');d.settings.bannerActive=b.bannerActive;}if(Object.hasOwn(b,'conciergeStatus'))d.settings.conciergeStatus=str(b.conciergeStatus,'concierge status',1,250);for(const [field,label,max] of [['heroTitle','homepage headline',90],['heroSubtitle','homepage description',250],['heroLabel','homepage collection label',50]])if(Object.hasOwn(b,field))d.settings[field]=str(b[field],label,0,max);if(Object.hasOwn(b,'heroImage')){const image=str(b.heroImage,'homepage image',0,1000);if(image&&!/^\/images\/[a-zA-Z0-9_.-]+$/.test(image)&&!/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\//.test(image))fail(400,'Use an HTTPS image URL or local image.');d.settings.heroImage=image;}A.activity(d,u,'Store settings changed','Settings','Public storefront settings updated');return d.settings;}));
 route('GET','/serial/([^/]+)',null,async ({p})=>{const o=(await db.read()).orders.find(o=>o.serialCode===p[0]&&o.isPaid&&o.status==='Delivered');if(!o)fail(404,'No verified serial record found.');return {verified:true,products:o.orderItems.map(i=>i.name)};});
 route('POST','/orders/([^/]+)/serial','admin',async ({p,u})=>await db.update(d=>{const o=order(d,p[0],u);if(!o.isPaid||o.status!=='Delivered')fail(409,'Serials require a paid delivered order.');o.serialCode=o.serialCode||random().slice(0,24).toUpperCase();return orderView(o);}));
 route('GET','/export/(orders|products|customers|inventory)','admin',async ({p,res})=>{
  const d=(await db.read()),rows=p[0]==='orders'?[['Order','Customer','Total USD','Paid','Status'],...d.orders.map(o=>[o.orderNumber,o.user.email,o.totalPrice,o.isPaid,o.status])]:[['Name','Category','Price USD','Stock'],...d.products.map(p=>[p.name,p.category,p.price,p.stock])];
  if(p[0]==='customers')rows.splice(0,rows.length,['Name','Email','Role','Orders','Paid orders','Lifetime paid USD'],...A.customers(d).map(u=>[u.name,u.email,u.role,u.orderCount,u.paidOrders,u.lifetimeSpend]));
  if(p[0]==='inventory')rows.splice(0,rows.length,['Product','Category','Stock','Price USD'],...A.inventory(d).items.map(i=>[i.name,i.category,i.stock,i.price]));
  res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="xervali-'+p[0]+'.csv"','Cache-Control':'no-store'});res.end(rows.map(r=>r.map(csvCell).join(',')).join('\r\n'));return undefined;
 });
 async function handler(req,res){
  const start=Date.now();
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy',cfg.googleClientId?(cfg.production?'strict-origin-when-cross-origin':'no-referrer-when-downgrade'):'no-referrer');
  if(cfg.googleClientId)res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'"+(cfg.googleClientId?' https://accounts.google.com/gsi/client':'')+"; style-src 'self'"+(cfg.googleClientId?' https://accounts.google.com/gsi/style':'')+"; img-src 'self' https: data:; connect-src 'self'"+(cfg.googleClientId?' https://accounts.google.com/gsi/':'')+"; frame-src "+(cfg.googleClientId?'https://accounts.google.com/gsi/':"'none'")+"; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
  if(cfg.production)res.setHeader('Strict-Transport-Security','max-age=31536000');
  try{
   const url=new URL(req.url,'http://localhost');let pathname;try{pathname=decodeURIComponent(url.pathname);}catch{fail(400,'Invalid request path.');}
   if(pathname.startsWith('/api/')){
    await ready();
    await limit('api:'+ip(req),600,60000);
    if(pathname==='/api/payments/stripe/webhook'&&req.method==='POST'){
     if(!stripeReady)fail(503,'Card payments unavailable.');
     const raw=await rawBody(req);if(!verifyStripeSignature(raw,req.headers['stripe-signature'],cfg.stripeWebhook))fail(400,'Invalid webhook signature.');
     let event;try{event=JSON.parse(raw);}catch{fail(400,'Invalid webhook payload.');}
     const eventId=str(event.id,'event ID',1,200);
     const supported=['checkout.session.completed','checkout.session.async_payment_succeeded','checkout.session.expired','checkout.session.async_payment_failed'];
     if(!supported.includes(event.type))return json(res,200,{received:true});
     await db.update(d=>{
      if(d.paymentEvents.includes(eventId))return;
      const s=event.data?.object;const o=s&&byId(d.orders,s.metadata?.order_id);if(!o||o.paymentMethod!=='Stripe')fail(409,'Unknown payment order.');
      if(!o.stripeSessionId||s.id!==o.stripeSessionId)fail(409,'Payment session mismatch; retry after order reconciliation.');
      if(s.currency!=='usd'||s.amount_total!==cents(o.totalPrice))fail(409,'Payment amount mismatch.');
      if(event.type==='checkout.session.expired'||event.type==='checkout.session.async_payment_failed'){if(!o.isPaid&&o.status==='Awaiting payment')cancel(d,o);}
      else if(s.payment_status==='paid'){markPaid(d,o);}
      d.paymentEvents.push(eventId);
     });return json(res,200,{received:true});
    }
    const mutating=['POST','PUT','DELETE','PATCH'].includes(req.method);
    if(mutating){
     const expected=cfg.origin||'http://'+req.headers.host;
     if(req.headers.origin&&req.headers.origin!==expected)fail(403,'Cross-origin request refused.');
     if(req.headers['x-xervali-request']!=='1')fail(403,'Missing request protection header.');
    }
    if((pathname.startsWith('/api/auth/')||pathname.startsWith('/api/2fa/'))&&mutating)await limit('auth:'+ip(req),40,15*60000);
    const match=routes.find(r=>r.method===req.method&&r.pattern.test(pathname));if(!match)fail(404,'API endpoint not found.');
    const u=match.auth?await authenticate(req):null;if(match.auth&&!u)fail(401,'Please sign in.');if(match.auth==='admin'&&u.role!=='admin')fail(403,'Administrator access required.');
    const b=['POST','PUT','PATCH'].includes(req.method)?await body(req):{};
    const ctx=match.auth?{userId:u._id,role:u.role,required:match.auth,sessionHash:hash(sessionToken(req))}:null;
    const result=await authContext.run(ctx,()=>match.fn({req,res,url,b,u,p:pathname.match(match.pattern).slice(1)}));
    if(!res.writableEnded){if(Array.isArray(result)&&result.length===2&&typeof result[0]==='number')json(res,result[0],result[1]);else json(res,200,result);}
    return;
   }
   if(!['GET','HEAD'].includes(req.method))fail(405,'Method not allowed.');
   const client=path.join(cfg.root,'client');const dist=path.join(client,'dist');
   const base=cfg.production?dist:client;
   let file;
   if(pathname==='/'||pathname==='/index.html')file=path.join(base,'index.html');
   else if(/^\/src\/[A-Za-z0-9_.-]+$/.test(pathname))file=path.join(base,pathname);
   else if(/^\/images\/[A-Za-z0-9_.-]+$/.test(pathname))file=path.join(cfg.production?base:path.join(base,'public'),pathname);
   else if(pathname==='/robots.txt')file=path.join(cfg.production?base:path.join(base,'public'),'robots.txt');
   else fail(404,'Page not found.');
   if(!fs.existsSync(file)||!fs.statSync(file).isFile())fail(404,'File not found.');
   res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Content-Length':fs.statSync(file).size,'Cache-Control':pathname.startsWith('/images/')?'public, max-age=86400':'no-cache'});
   if(req.method==='HEAD')res.end();else fs.createReadStream(file).pipe(res);
  }catch(err){if(!res.headersSent){const status=err.status||500;if(status===500)console.error('Server error',err.message);json(res,status,{message:status===500?'Internal server error.':err.message});}else res.end();}
 }
 const server=http.createServer({requestTimeout:30000,headersTimeout:15000,maxHeaderSize:16384},handler);
 server.on('close',()=>{clearInterval(rateTimer);backend.close();});
 return {server,handler,db:backend,cfg};
}
if(require.main===module){const {server,cfg}=createApp();server.listen(cfg.port,cfg.host,()=>console.log('XERVALI running at http://'+cfg.host+':'+cfg.port));}
module.exports={createApp};
