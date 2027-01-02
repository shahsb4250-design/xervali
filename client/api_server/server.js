'use strict';
const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {Store,SupabaseStore}=require('./store'),{config}=require('./config');
const {AsyncLocalStorage}=require('node:async_hooks'),{OWNER_EMAIL,LEGACY_OWNER_EMAIL,correctOwnerEmail,initialOwner,roleChange}=require('./identity');
const S=require('./security'),C=require('./commerce'),I=require('./integrations'),A=require('./admin'),X=require('./advanced'),M=require('./media'),P=require('./payments'),Money=require('./money'),OE=require('./order-email');
const {fail,str,email,integer,cents,password,random,hash,hashPassword,checkPassword,publicUser,makeTotp,verifyTotp,verifyStripeSignature}=S;
const {id,now,byId,quote,productInput,createOrder,cancel,markPaid}=C;
const LIMIT=64*1024;
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png','.ico':'image/x-icon','.txt':'text/plain; charset=utf-8'};
async function rawBody(req,max=LIMIT){
 if(Number(req.headers['content-length']||0)>max){req.resume();fail(413,'Request is too large.');}
 return new Promise((resolve,reject)=>{const chunks=[];let size=0,tooLarge=false;req.on('data',chunk=>{size+=chunk.length;if(size>max){if(!tooLarge){tooLarge=true;reject(new S.HttpError(413,'Request is too large.'));}return;}if(!tooLarge)chunks.push(chunk);});req.on('end',()=>{if(!tooLarge)resolve(Buffer.concat(chunks));});req.on('error',reject);req.on('aborted',()=>reject(new S.HttpError(400,'Request interrupted.')));});
}
async function body(req,max=LIMIT){if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))fail(415,'Send application/json.');let b;try{b=JSON.parse(await rawBody(req,max));}catch(e){if(e.status)throw e;fail(400,'Malformed JSON.');}if(!b||typeof b!=='object'||Array.isArray(b))fail(400,'Expected a JSON object.');return b;}
function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify(data));}
function csvCell(v){let s=String(v??'');if(/^[\s]*[=+\-@\t\r\n]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function createApp(overrides={}){
 const cfg=config(overrides);const media=M.createMedia(cfg);
 let secretKey;
 if(cfg.encryptionKey){if(!/^[a-f0-9]{64}$/i.test(cfg.encryptionKey))throw Error('APP_ENCRYPTION_KEY must be 64 hex characters.');secretKey=Buffer.from(cfg.encryptionKey,'hex');}
 else if(cfg.production||cfg.supabaseUrl)throw Error('Hosted storage requires APP_ENCRYPTION_KEY.');
 else if(cfg.dataFile===':memory:')secretKey=crypto.randomBytes(32);
 else {const keyFile=cfg.dataFile+'.key';fs.mkdirSync(path.dirname(keyFile),{recursive:true,mode:0o700});try{fs.writeFileSync(keyFile,crypto.randomBytes(32),{flag:'wx',mode:0o600});}catch(err){if(err.code!=='EEXIST')throw err;}secretKey=fs.readFileSync(keyFile);if(secretKey.length!==32)throw Error('Invalid local encryption key.');}
 const hosted=!!cfg.supabaseUrl;
 if(cfg.vercel&&!hosted&&!cfg.store)throw Error('Vercel cannot use local SQLite storage.');
 const backend=cfg.store||(hosted?new SupabaseStore({url:cfg.supabaseUrl,key:cfg.supabaseKey,ownerFactory:()=>initialOwner(cfg.ownerPassword,cfg.ownerEmail),request:cfg.databaseFetch||fetch}):new Store(cfg.dataFile));
 const authContext=new AsyncLocalStorage();
 const permissions=['catalog','orders','customers','marketing','support','reports','content','procurement'];
 function can(u,group){return u.role==='admin'&&(!Array.isArray(u.staffPermissions)||(u.staffPermissions.includes(group)||group==='media'&&(u.staffPermissions.includes('content')||u.staffPermissions.includes('catalog'))));}
 function adminGroup(path){
 if(path==='/api/media/upload')return 'media';
 if(/^\/api\/(?:products|categories|admin\/products|admin\/inventory|export\/(?:products|inventory))/.test(path))return 'catalog';
 if(/^\/api\/(?:orders|admin\/orders|admin\/returns|export\/orders|notifications)/.test(path))return 'orders';
 if(/^\/api\/(?:admin\/customers|export\/customers|loyalty\/award)/.test(path))return 'customers';
 if(/^\/api\/(?:coupons|admin\/coupons|admin\/abandoned)/.test(path))return 'marketing';
 if(/^\/api\/(?:chat|admin\/tickets)/.test(path))return 'support';
 if(/^\/api\/(?:analytics|admin\/reports|admin\/finance|admin\/expenses)/.test(path))return 'reports';
 if(/^\/api\/(?:settings|admin\/banners|admin\/homepage|admin\/business)/.test(path))return 'content';
 if(/^\/api\/admin\/(?:suppliers|purchases)/.test(path))return 'procurement';
 return null;}
 function checkCurrent(data){
  const ctx=authContext.getStore();if(!ctx)return;
  const session=data.sessions.find(s=>s.hash===ctx.sessionHash&&s.expires>Date.now()&&s.userId===ctx.userId);
  const u=byId(data.users,ctx.userId);
  if(!session||!u||u.role!==ctx.role)fail(401,'Your permissions changed. Sign in again.');
  if(ctx.required==='admin'&&(!can(u,ctx.group)||Array.isArray(u.staffPermissions)&&!ctx.group))fail(403,'Administrator permission required.');
 }
 const db={
  async read(){const data=await backend.read();checkCurrent(data);return data;},
  async update(fn){const result=await backend.update(data=>{checkCurrent(data);return fn(data);});guestCache=null;return result;}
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
   if(cfg.ownerEmail===OWNER_EMAIL){
    const data=await backend.read();
    if(data.ownerInitialized&&!data.ownerEmailCorrected&&data.users.some(u=>u.email===LEGACY_OWNER_EMAIL)){
     const status=await backend.update(d=>correctOwnerEmail(d,{merge:true}));
     if(status==='merged')console.info('XERVALI approved owner account merge completed; original administrator retained and sessions revoked');
     else if(status==='corrected')console.info('XERVALI administrator email correction completed; existing sessions revoked');
     else if(status==='conflict'||status==='mfa-conflict')console.error('XERVALI administrator email correction needs manual resolution:',status);
    }
   }
  })().catch(e=>{initPromise=null;throw e;});
  return initPromise;
 }
 const seal=v=>S.encryptSecret(v,secretKey),unseal=v=>S.decryptSecret(v,secretKey);
 const stripeReady=!!(cfg.stripeKey&&cfg.stripeWebhook&&cfg.origin);
 const paymentConfig={cod:cfg.cod,stripeReady};
 const recoveryReady=!!I.mailProvider(cfg);
 const external=cfg.fetch||fetch;
 const routes=[];
 function route(method,pattern,auth,fn){routes.push({method,pattern:new RegExp('^/api'+pattern+'$'),auth,fn});}
 function cookie(res,value,maxAge){res.setHeader('Set-Cookie','xervali_session='+value+'; Path=/; HttpOnly; SameSite=Strict; Max-Age='+maxAge+(cfg.production?'; Secure':''));}
 function sessionToken(req){return (req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith('xervali_session='))?.slice(16)||'';}
 async function authenticate(req){const token=sessionToken(req);if(!/^[a-f0-9]{64}$/.test(token))return null;const d=(await db.read());const session=d.sessions.find(s=>s.hash===hash(token)&&s.expires>Date.now());return session?byId(d.users,session.userId):null;}
 async function login(res,user,req){const token=random();await db.update(d=>{const fresh=byId(d.users,user._id);if(!fresh||fresh.passwordHash!==user.passwordHash||fresh.totpSecret!==user.totpSecret||fresh.role!==user.role||JSON.stringify(fresh.staffPermissions)!==JSON.stringify(user.staffPermissions))fail(409,'Account security changed. Sign in again.');d.sessions=d.sessions.filter(s=>s.expires>Date.now());d.sessions.push({hash:hash(token),userId:user._id,expires:Date.now()+7*86400000,createdAt:now(),device:String(req?.headers?.['user-agent']||'').slice(0,200)});const device=String(req?.headers?.['user-agent']||'').slice(0,200);const prior=fresh.loginHistory||[];const newDevice=!!device&&prior.some(x=>x.device)&&!prior.some(x=>x.device===device);(fresh.loginHistory||=[]).unshift({at:now(),device,newDevice});fresh.loginHistory=fresh.loginHistory.slice(0,20);});cookie(res,token,7*86400);return publicUser(user);}
 const rate=new Map();
 const rateTimer=setInterval(()=>{for(const [k,v] of rate)if(v.until<=Date.now())rate.delete(k);},60000);rateTimer.unref();
 function ip(req){return cfg.vercel&&typeof req.headers['x-vercel-forwarded-for']==='string'?req.headers['x-vercel-forwarded-for'].split(',')[0].trim():req.socket.remoteAddress||'unknown';}
 async function limit(key,max,ms){if(backend.limit)return backend.limit(hash(key),max,ms);const t=Date.now();let v=rate.get(key);if(!v||v.until<=t){if(rate.size>20000)fail(503,'Please try again later.');v={count:0,until:t+ms};rate.set(key,v);}if(++v.count>max)fail(429,'Too many requests. Please wait and try again.');}
 function publicProduct(p){const {unitCost,...safe}=p;return {...safe,reviews:(p.reviews||[]).map(({userId,...review})=>review)};}
 function product(d,productId){const p=byId(d.products,productId);if(!p)fail(404,'Product not found.');return p;}
 function order(d,orderId,u){const o=d.orders.find(o=>o._id===orderId||o.orderNumber===orderId);if(!o||!can(u,'orders')&&o.user._id!==u._id)fail(404,'Order not found.');return o;}
 function orderView(o){const {idempotencyKey,requestFingerprint,stripeSessionId,staffNotes,orderEmails,...x}=o;return {...x,confirmationEmail:OE.customerView(o),orderItems:x.orderItems.map(({unitCost,...i})=>i)};}
 route('GET','/health',null,async ()=>{await db.read();return {status:'online',storeName:'XERVALI',database:hosted?'PostgreSQL (Supabase)':'SQLite'};});
 function storeConfig(s){const options=P.publicMethods(s,paymentConfig);return {googleClientId:cfg.googleClientId||null,passwordRecovery:recoveryReady,aiGuide:!!(cfg.openaiKey&&cfg.openaiModel),cartReminders:recoveryReady,paymentMethods:options.map(x=>x.id),paymentOptions:options,currency:P.currency(s),taxRateBps:cfg.taxBps};}
 route('GET','/config',null,async ()=>storeConfig((await db.read()).settings));
 route('POST','/auth/register',null,async ({b,res})=>{
  const e=email(b.email),name=str(b.name,'name',2,100),pw=await hashPassword(b.password);
  if(e===cfg.ownerEmail||(cfg.ownerEmail===OWNER_EMAIL&&e===LEGACY_OWNER_EMAIL))fail(409,'This address is reserved for the store owner.');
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
  return login(res,user,req);
 });
 route('POST','/auth/google',null,async ({b,res,req})=>{
  const p=await I.googleCredential(b.credential,cfg.googleClientId,external);const e=email(p.email);
  if(e===cfg.ownerEmail||(cfg.ownerEmail===OWNER_EMAIL&&e===LEGACY_OWNER_EMAIL))fail(403,'Use password sign-in for this account.');
  const u=await db.update(d=>{let u=d.users.find(u=>u.googleId===p.sub);if(u){if(u.role==='admin'||u.totpSecret)fail(403,'Use password and authenticator for this account.');return u;}if(d.users.some(u=>u.email===e))fail(409,'This email already has a password account. Sign in with your password.');u={_id:id(),name:str(p.name||e.split('@')[0],'name',1,100),email:e,googleId:p.sub,role:'customer',wishlist:[],loyaltyPoints:0,createdAt:now()};d.users.push(u);return u;});
  return login(res,u,req);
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
 route('PUT','/auth/staff/([^/]+)','admin',async ({p,b,u})=>{if(!await checkPassword(b.password,u.passwordHash))fail(401,'Confirm your current password.');return db.update(d=>{const target=byId(d.users,p[0]),actor=byId(d.users,u._id);if(!target||target.role!=='admin'||target._id===u._id)fail(400,'Choose another administrator.');if(actor.passwordHash!==u.passwordHash)fail(409,'Account changed.');if(actor.totpSecret){const step=verifyTotp(unseal(actor.totpSecret),b.code,actor.lastTotpStep);if(step===null)fail(401,'Enter a fresh authenticator code.');actor.lastTotpStep=step;}if(b.permissions===null)delete target.staffPermissions;else{if(!Array.isArray(b.permissions)||!b.permissions.length||b.permissions.some(x=>!permissions.includes(x)))fail(400,'Choose at least one valid staff permission.');target.staffPermissions=[...new Set(b.permissions)];}d.sessions=d.sessions.filter(x=>x.userId!==target._id);A.activity(d,u,'Staff permissions changed',target.name,target.staffPermissions?.join(', ')||'Full administrator');return publicUser(target);});});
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
 // Google previously omitted a password for new customers. Only verified consumer Gmail
 // identities may establish a store password by mailbox proof; never enable this for admins
 // or external Google account addresses which could have changed owners.
 const googleRecoveryEligible=u=>!!(u&&u.role==='customer'&&u.googleId&&!u.passwordHash&&!u.totpSecret&&/@gmail\.com$/.test(u.email)&&u.email!==cfg.ownerEmail&&u.email!==OWNER_EMAIL&&u.email!==LEGACY_OWNER_EMAIL);
 const recoveryEligible=u=>!!(u?.passwordHash||googleRecoveryEligible(u));
 const recoveryDigest=(challenge,code)=>crypto.createHmac('sha256',secretKey).update('xervali-password-otp-v1:'+challenge+':'+code).digest('hex');
 route('POST','/auth/forgot-password',null,async ({b,req})=>{
  if(!recoveryReady)fail(503,'Password recovery email has not been configured.');
  const e=email(b.email);
  await limit('reset-ip:'+ip(req),10,15*60000);
  const cooldownMs=cfg.recoveryResendMs??60000;
  if(cooldownMs>0){try{await limit('reset-cooldown:'+e,1,cooldownMs);}catch(error){if(error.status===429)fail(429,'Please wait 60 seconds before requesting another recovery code.');throw error;}}
  await limit('reset-email:'+e,3,30*60000);
  const challenge=random(),challengeHash=hash(challenge),code=String(crypto.randomInt(0,1000000)).padStart(6,'0'),digest=recoveryDigest(challenge,code);
  const u=(await db.read()).users.find(u=>u.email===e&&recoveryEligible(u));
  if(u){
   const saved=await db.update(d=>{const fresh=byId(d.users,u._id);if(!fresh||fresh.email!==e||fresh.passwordHash!==u.passwordHash||!recoveryEligible(fresh))return false;d.resets=d.resets.filter(r=>r.expires>Date.now());d.resets.push({kind:'otp',challengeHash,hash:digest,userId:u._id,emailHash:hash(e),...(googleRecoveryEligible(fresh)?{googleSetup:true,googleIdHash:hash(fresh.googleId)}:{}),attempts:0,pending:true,createdAt:Date.now(),expires:Date.now()+600000});return true;});
   if(saved){
    let accepted=false;
    try{await I.mailReset(cfg,e,code,external);accepted=true;}catch{}
    await db.update(d=>{
     const r=d.resets.find(x=>x.challengeHash===challengeHash);
     if(!r)return;
     // A failed send must not revoke a prior successfully sent code.
     if(!accepted){d.resets=d.resets.filter(x=>x.challengeHash!==challengeHash);return;}
     // Only the newest successful send remains valid, even if sends complete out of order.
     if(d.resets.some(x=>x.userId===u._id&&!x.pending&&(x.createdAt||0)>r.createdAt)){d.resets=d.resets.filter(x=>x!==r);return;}
     r.pending=false;r.expires=Date.now()+600000;
     d.resets=d.resets.filter(x=>x.userId!==u._id||x===r||x.pending&&(x.createdAt||0)>r.createdAt);
    });
   }
  }
  if(!u)console.info('XERVALI recovery request not eligible; no email sent');
  // Same response for an unknown address or unavailable account; never confirm account existence.
  return {challenge,expiresIn:600,resendAfter:Math.ceil(cooldownMs/1000),message:'If your account is eligible, an email containing a six-digit code will be sent.'};
 });
 route('POST','/auth/reset-password',null,async ({b,req,res})=>{
  await limit('reset-submit:'+ip(req),10,15*60000);
  if(b.challenge!==undefined||b.code!==undefined){
   const challenge=str(b.challenge,'recovery request',64,64),code=str(b.code,'six-digit code',6,6);
   if(!/^[a-f0-9]{64}$/.test(challenge)||!/^\d{6}$/.test(code))fail(400,'Enter a valid six-digit recovery code.');
   const challengeHash=hash(challenge),digest=recoveryDigest(challenge,code);
   await limit('reset-challenge:'+challengeHash,6,10*60000);
   const pw=await hashPassword(b.password);
   // Return rather than throw inside the transaction so incorrect attempts persist, including on Supabase.
   const changed=await db.update(d=>{
    const r=d.resets.find(x=>x.kind==='otp'&&!x.pending&&x.challengeHash===challengeHash&&x.expires>Date.now()&&(x.attempts||0)<5);
    if(!r)return false;
    if(!S.safeEqual(r.hash,digest)){r.attempts=(r.attempts||0)+1;return false;}
    const u=byId(d.users,r.userId);if(!u||r.emailHash&&r.emailHash!==hash(u.email))return false;
    if(r.googleSetup?(!googleRecoveryEligible(u)||r.googleIdHash!==hash(u.googleId)):!u.passwordHash)return false;
    u.passwordHash=pw;d.resets=d.resets.filter(x=>x.userId!==u._id);d.sessions=d.sessions.filter(x=>x.userId!==u._id);return true;
   });
   if(!changed)fail(400,'The code is incorrect or expired. Request a new code if needed.');
  }else{
   // Previously issued reset links remain usable until their original expiration.
   const token=str(b.token,'reset token',64,64);
   if(!/^[a-f0-9]{64}$/.test(token))fail(400,'Reset link is invalid or expired.');
   const digest=hash(token),candidate=(await db.read()).resets.find(r=>!r.kind&&r.hash===digest&&r.expires>Date.now());if(!candidate)fail(400,'Reset link is invalid or expired.');
   const pw=await hashPassword(b.password);
   await db.update(d=>{const r=d.resets.find(r=>!r.kind&&r.hash===digest&&r.expires>Date.now());if(!r)fail(400,'Reset link is invalid or expired.');const u=byId(d.users,r.userId);if(!u)fail(400,'Reset link is invalid.');u.passwordHash=pw;d.resets=d.resets.filter(x=>x.userId!==u._id);d.sessions=d.sessions.filter(x=>x.userId!==u._id);});
  }
  cookie(res,'',0);return {message:'Password changed. Please sign in.'};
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
 route('POST','/guide','user',async ({b,u})=>{if(!cfg.openaiKey||!cfg.openaiModel)fail(503,'AI guide is not configured.');await limit('shopping-guide:'+u._id,12,3600000);return I.shoppingGuide(cfg,str(b.question,'shopping question',1,300),(await db.read()).products,external);});
 route('GET','/merchandising',null,async ()=>X.merchandising(await db.read()));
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
 route('DELETE','/products/([^/]+)','admin',async ({p,u})=>await db.update(d=>{const removed=product(d,p[0]);if(d.orders.some(o=>['Processing','Awaiting payment','Packed','Shipped'].includes(o.status)&&o.orderItems.some(i=>i.productId===p[0])))fail(409,'Product is part of an active order.');d.products=d.products.filter(x=>x._id!==p[0]);for(const u of d.users)u.wishlist=(u.wishlist||[]).filter(i=>i!==p[0]);A.activity(d,u,'Product deleted',removed.name,'Catalogue updated');return {message:'Product removed.'};}));
 route('POST','/products/([^/]+)/reviews','user',async ({p,b,u})=>[201,await db.update(d=>{const x=product(d,p[0]);if(!d.orders.some(o=>o.user._id===u._id&&o.status==='Delivered'&&o.isPaid&&o.orderItems.some(i=>i.productId===p[0])))fail(403,'Reviews require a delivered purchase.');if(x.reviews.some(r=>r.userId===u._id))fail(409,'You already reviewed this item.');x.reviews.push({_id:id(),userId:u._id,user:u.name,rating:integer(b.rating,'rating',1,5),comment:str(b.comment,'review',2,1000),date:now(),media:(Array.isArray(b.media)?b.media:[]).slice(0,3).map(url=>{const asset=(d.reviewMedia||[]).find(a=>a.url===url&&a.userId===u._id&&a.productId===p[0]);if(!asset)fail(400,'Invalid review attachment.');return {url:asset.url,type:asset.type};})});x.numReviews=x.reviews.length;x.rating=Math.round(x.reviews.reduce((s,r)=>s+r.rating,0)/x.numReviews*10)/10;return publicProduct(x);})]);
 route('GET','/categories',null,async ()=>(await db.read()).categories);
 route('POST','/categories','admin',async ({b,u})=>[201,await db.update(d=>{const name=str(b.name,'category name',2,100);if(d.categories.some(c=>c.name.toLowerCase()===name.toLowerCase()))fail(409,'Category already exists.');const c={_id:id(),name,slug:name.toLowerCase().replace(/[^a-z0-9]+/g,'-'),description:str(b.description||name,'description',1,500)};d.categories.push(c);A.activity(d,u,'Category created',c.name,'Catalogue updated');return c;})]);
 route('DELETE','/categories/([^/]+)','admin',async ({p,u})=>await db.update(d=>{const c=byId(d.categories,p[0]);if(!c)fail(404,'Category not found.');if(d.products.some(x=>x.category===c.name))fail(409,'Move products before deleting this category.');d.categories=d.categories.filter(x=>x._id!==p[0]);A.activity(d,u,'Category deleted',c.name,'Catalogue updated');return {message:'Category removed.'};}));
 route('GET','/coupons','admin',async ()=>(await db.read()).coupons);
 route('POST','/coupons','admin',async ({b,u})=>[201,await db.update(d=>{const code=str(b.code,'code',2,50).toUpperCase();if(!/^[A-Z0-9_-]+$/.test(code))fail(400,'Invalid coupon code.');if(d.coupons.some(c=>c.code===code))fail(409,'Coupon already exists.');if(!['percentage','fixed'].includes(b.discountType))fail(400,'Invalid discount type.');const value=b.discountType==='percentage'?integer(b.discountValue,'percentage',1,100):cents(b.discountValue)/100;if(value<=0)fail(400,'Discount must be positive.');const expiry=str(b.expiryDate,'expiry date',10,10);if(!/^\d{4}-\d{2}-\d{2}$/.test(expiry)||!Number.isFinite(Date.parse(expiry))||new Date(expiry).toISOString().slice(0,10)!==expiry||Date.parse(expiry+'T23:59:59Z')<Date.now())fail(400,'Choose a valid future expiration.');if(b.startsAt&&(!Number.isFinite(Date.parse(b.startsAt))||Date.parse(b.startsAt)>Date.parse(expiry+'T23:59:59Z')))fail(400,'Invalid promotion schedule.');const c={_id:id(),code,discountType:b.discountType,discountValue:value,minPurchase:cents(b.minPurchase??0)/100,expiryDate:expiry,...(b.startsAt?{startsAt:new Date(str(b.startsAt,'start time',1,40)).toISOString()}:{}),isActive:true,usageCount:0};d.coupons.push(c);A.activity(d,u,'Coupon created',c.code,'Promotion created');return c;})]);
 route('DELETE','/coupons/([^/]+)','admin',async ({p,u})=>await db.update(d=>{const c=byId(d.coupons,p[0]);if(!c)fail(404,'Coupon not found.');d.coupons=d.coupons.filter(c=>c._id!==p[0]);A.activity(d,u,'Coupon deleted',c.code,'Promotion removed');return {message:'Coupon removed.'};}));
 route('POST','/coupons/validate',null,async ({b})=>{const q=quote((await db.read()),b.orderItems,b.code,cfg.taxBps);return {valid:true,discountAmount:q.discountAmount,totalPrice:q.totalPrice};});
 route('POST','/orders/quote',null,async ({b})=>{const d=await db.read(),q=quote(d,b.orderItems,b.couponCode,cfg.taxBps,b.shippingAddress);if(b.paymentMethod)Object.assign(q,P.payment(d.settings,paymentConfig,b.paymentMethod,q));q.orderItems=q.orderItems.map(({unitCost,...i})=>i);return q;});
 route('POST','/orders','user',async ({b,u})=>{
  const method=str(b.paymentMethod,'payment method',1,100);
  const result=await db.update(d=>{const r=createOrder(d,u,b,cfg.taxBps,method,paymentConfig);if(r.created){const x=byId(d.users,u._id);x.savedCart=[];OE.initialize(r.order);}return r;});
  try{
   await OE.dispatch(backend,cfg,result.order._id,external);
   if(recoveryReady)result.order=order(await db.read(),result.order._id,u);
  }catch{console.error('XERVALI order email bookkeeping unavailable');}
  return [result.created?201:200,orderView(result.order)];
 });
 route('GET','/orders/my','user',async ({u})=>(await db.read()).orders.filter(o=>o.user._id===u._id).map(orderView));
 route('GET','/orders','admin',async ()=>(await db.read()).orders.map(o=>({...orderView(o),staffNotes:o.staffNotes||[],orderEmails:OE.view(o),reviewFlag:o.totalPrice>=2000?'High-value order — verify before shipping':o.paymentMethod!=='Cash on delivery'&&!o.isPaid?'Payment verification pending':''})));
 route('POST','/orders/([^/]+)/email/(customer|admin)/retry','admin',async ({p,u,req})=>{
  await limit('order-email-retry:'+u._id,20,60000);
  const o=order(await db.read(),p[0],u);
  await OE.dispatch(db,cfg,o._id,external,p[1]);
  const fresh=order(await db.read(),o._id,u);
  return {orderEmails:OE.view(fresh)};
 });
 route('POST','/orders/([^/]+)/email/admin/resend','admin',async ({p,u})=>{
  await limit('admin-order-email:'+u._id,10,3600000);
  const o=order(await db.read(),p[0],u);
  if(!o.orderEmails)fail(409,'No previous administrator alert recorded.');
  await OE.dispatch(db,cfg,o._id,external,'admin',true);
  return {orderEmails:OE.view(order(await db.read(),o._id,u))};
 });
 route('POST','/orders/([^/]+)/email/customer/resend','user',async ({p,u})=>{
  const o=order(await db.read(),p[0],u);
  if(o.user._id!==u._id&&!can(u,'orders'))fail(404,'Order not found.');
  await limit('customer-order-email:'+u._id,10,3600000);
  await OE.dispatch(db,cfg,o._id,external,'customer',true);
  const fresh=order(await db.read(),o._id,u);
  return {confirmationEmail:OE.customerView(fresh)};
 });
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
 route('POST','/orders/([^/]+)/cancel','user',async ({p,u})=>await db.update(d=>{const o=order(d,p[0],u);if(o.user._id!==u._id)fail(404,'Order not found.');if(o.checkoutStarted&&o.status!=='Cancelled')fail(409,'Card checkout must expire before cancellation.');cancel(d,o);A.activity(d,u,'Order cancelled',o.orderNumber,'Stock restored if eligible');return orderView(o);}));
 route('PUT','/orders/([^/]+)/status','admin',async ({p,b,u})=>await db.update(d=>{
  const o=order(d,p[0],u);if(b.status==='Cancelled'){if(o.checkoutStarted&&o.status!=='Cancelled')fail(409,'Card checkout must expire before cancellation.');cancel(d,o,{allowPacked:true});A.activity(d,u,'Order cancelled',o.orderNumber,'Stock restored if eligible');return orderView(o);}
  const next={Processing:['Packed'],Packed:['Shipped'],Shipped:['Delivered'],Delivered:[],Cancelled:[]}[o.status]||[];
  if(o.status!==b.status&&!next.includes(b.status))fail(409,'Invalid order status transition.');
  if(o.paymentMethod!=='Cash on delivery'&&!o.isPaid)fail(409,'Cannot pack or ship an unpaid prepaid order.');
  if(b.status==='Packed')o.packedAt=o.packedAt||now();
  if(b.status==='Shipped'){o.trackingNumber=str(b.trackingNumber||o.trackingNumber,'tracking number',2,100);if(b.trackingUrl){const url=str(b.trackingUrl,'tracking URL',8,1000);if(!/^https:\/\//.test(url))fail(400,'Use HTTPS tracking URL.');o.trackingUrl=url;}}o.status=b.status;A.activity(d,u,'Order updated',o.orderNumber,o.status);return orderView(o);
 }));
 route('POST','/orders/([^/]+)/confirm-cod','admin',async ({p,u})=>await db.update(d=>{const o=order(d,p[0],u);if(o.paymentMethod!=='Cash on delivery'||o.status!=='Delivered')fail(409,'Only delivered cash-on-delivery orders can be confirmed.');if(!o.isPaid)A.activity(d,u,'Cash payment recorded',o.orderNumber,'COD confirmed');return orderView(markPaid(d,o));}));
 route('POST','/orders/([^/]+)/confirm-transfer','admin',async ({p,b,u})=>db.update(d=>{const o=order(d,p[0],u);if(!(o.paymentKind==='manual'||['Bank transfer','Easypaisa (manual)','JazzCash (manual)'].includes(o.paymentMethod))||o.status!=='Awaiting payment'||o.isPaid)fail(409,'Not awaiting a transfer.');const reference=str(b.reference,'verified transfer reference',3,150);if(d.orders.some(x=>x.transferReference===reference))fail(409,'Transfer reference already recorded.');o.transferReference=reference;A.activity(d,u,'Transfer payment recorded',o.orderNumber,'Manually verified');return orderView(markPaid(d,o));}));
 route('GET','/wishlist','user',async ({u})=>(await db.read()).products.filter(x=>(u.wishlist||[]).includes(x._id)).map(publicProduct));
 route('POST','/wishlist','user',async ({u,b})=>await db.update(d=>{const x=byId(d.users,u._id);product(d,str(b.productId,'product ID'));x.wishlist=[...new Set([...(x.wishlist||[]),b.productId])];return d.products.filter(p=>x.wishlist.includes(p._id)).map(publicProduct);}));
 route('DELETE','/wishlist/([^/]+)','user',async ({u,p})=>await db.update(d=>{const x=byId(d.users,u._id);x.wishlist=(x.wishlist||[]).filter(i=>i!==p[0]);return d.products.filter(p=>x.wishlist.includes(p._id)).map(publicProduct);}));
 route('GET','/loyalty','user',async ({u})=>({points:u.loyaltyPoints||0}));
 route('POST','/loyalty/award','admin',async ({b})=>await db.update(d=>{const u=byId(d.users,str(b.userId,'user ID'));if(!u)fail(404,'User not found.');u.loyaltyPoints=integer((u.loyaltyPoints||0)+integer(b.points,'points',1,10000),'total points',0,10000000);return {points:u.loyaltyPoints};}));
 route('GET','/chat/my','user',async ({u})=>(await db.read()).messages.filter(m=>m.userId===u._id));
 route('GET','/chat/messages/([^/]+)','user',async ({u,p})=>{if(u._id!==p[0]&&!can(u,'support'))fail(403,'Conversation access denied.');return (await db.read()).messages.filter(m=>m.userId===p[0]);});
 route('GET','/chat/conversations','admin',async ()=>{const d=(await db.read());return [...new Set(d.messages.map(m=>m.userId))].map(userId=>({userId,userName:byId(d.users,userId)?.name||'Customer',lastMessage:d.messages.filter(m=>m.userId===userId).at(-1)}));});
 route('POST','/chat/send','user',async ({b,u})=>[201,await db.update(d=>{const userId=can(u,'support')?str(b.targetUserId,'customer ID'):u._id;if(!byId(d.users,userId))fail(404,'Customer not found.');const message={_id:id(),userId,userName:u.name,sender:can(u,'support')?'admin':'customer',text:str(b.text,'message',1,2000),timestamp:now()};d.messages.push(message);return message;})]);
 route('GET','/notifications','admin',async ()=>{const n=(await db.read()).notifications;return {notifications:n,unreadCount:n.filter(x=>!x.read).length};});
 route('PUT','/notifications/read-all','admin',async ()=>await db.update(d=>{d.notifications.forEach(n=>n.read=true);return {notifications:d.notifications,unreadCount:0};}));
 route('PUT','/notifications/([^/]+)/read','admin',async ({p})=>await db.update(d=>{const n=byId(d.notifications,p[0]);if(!n)fail(404,'Notification not found.');n.read=true;return {notifications:d.notifications,unreadCount:d.notifications.filter(x=>!x.read).length};}));
 route('POST','/media/upload','admin',async ({b,u})=>{await limit('uploads:'+u._id,40,3600000);return [201,await media.upload(b)];});
 route('POST','/media/review/([^/]+)','user',async ({p,b,u})=>{await limit('review-upload:'+u._id,10,3600000);const d=await db.read();if(!d.orders.some(o=>o.user._id===u._id&&o.status==='Delivered'&&o.isPaid&&o.orderItems.some(i=>i.productId===p[0])))fail(403,'Attachments require a verified purchase.');const asset=await media.upload(b,true);await db.update(d=>{(d.reviewMedia||=[]).push({...asset,userId:u._id,productId:p[0]});});return [201,asset];});
 route('GET','/media/([^/]+)',null,async ({p,res})=>{const {bytes,type}=media.get(p[0]);res.writeHead(200,{'Content-Type':type,'Content-Length':bytes.length,'Cache-Control':'public,max-age=31536000,immutable','Content-Security-Policy':"default-src 'none'"});res.end(bytes);});
 route('GET','/admin/products','admin',async ()=> (await db.read()).products);
 route('POST','/admin/products/import','admin',async ({b,u})=>await db.update(d=>{const r=X.importProducts(d,b.items);A.activity(d,u,'Products imported','Catalogue',String(r.count));return r;}));
 route('PUT','/admin/homepage','admin',async ({b,u})=>await db.update(d=>{const r=X.saveHomeLayout(d,b);A.activity(d,u,'Homepage layout updated','Storefront','Sections and hero slide order');return r;}));
 route('PUT','/admin/banners','admin',async ({b,u})=>await db.update(d=>{const r=X.banner(d,b);A.activity(d,u,'Banner updated',b.slot,'Merchandising');return r;}));
 route('GET','/admin/payments','admin',async ()=>P.methods((await db.read()).settings,paymentConfig));
 route('PUT','/admin/payments','admin',async ({b,u})=>db.update(d=>{const p=P.saveMethod(d.settings,b,paymentConfig);A.activity(d,u,'Payment method updated',p.label,p.enabled?'Enabled':'Disabled');return p;}));
 route('PUT','/admin/business','admin',async ({b,u})=>await db.update(d=>{if(Array.isArray(u.staffPermissions)&&Object.hasOwn(b,'transferInstructions'))fail(403,'Only full administrators may change payment details.');const r=X.businessSettings(d,b);A.activity(d,u,'Business settings updated','Store','Currency, delivery and SEO');return r;}));
 route('GET','/admin/finance','admin',async ()=>X.finance(await db.read()));
 route('POST','/admin/expenses','admin',async ({b,u})=>await db.update(d=>{const x=X.expense(d,b);A.activity(d,u,'Expense recorded',x.description,'Finance');return x;}));
 route('GET','/admin/suppliers','admin',async ()=>{const d=await db.read();return {suppliers:d.suppliers||[],purchases:d.purchases||[]};});
 route('POST','/admin/suppliers','admin',async ({b,u})=>await db.update(d=>{const x=X.supplier(d,b);A.activity(d,u,'Supplier added',x.name,'Procurement');return x;}));
 route('POST','/admin/purchases','admin',async ({b,u})=>await db.update(d=>{const x=X.purchase(d,b);A.activity(d,u,'Stock received',x.product,'Procurement');return x;}));
 route('GET','/returns','user',async ({u})=>(await db.read()).returns?.filter(r=>r.userId===u._id)||[]);
 route('POST','/returns','user',async ({b,u})=>[201,await db.update(d=>X.requestReturn(d,u,b))]);
 route('GET','/admin/returns','admin',async ()=>(await db.read()).returns||[]);
 route('PUT','/admin/returns/([^/]+)','admin',async ({p,b,u})=>await db.update(d=>{const x=X.updateReturn(d,p[0],b);A.activity(d,u,'Return updated',x.orderNumber,x.status);return x;}));
 route('GET','/tickets','user',async ({u})=>(await db.read()).tickets?.filter(t=>t.userId===u._id)||[]);
 route('POST','/tickets','user',async ({b,u})=>[201,await db.update(d=>X.ticket(d,u,b))]);
 route('GET','/admin/tickets','admin',async ()=>(await db.read()).tickets||[]);
 route('POST','/tickets/([^/]+)/reply','user',async ({p,b,u})=>await db.update(d=>X.ticketReply(d,can(u,'support')?u:{...u,role:'customer'},p[0],b)));
 route('GET','/auth/sessions','user',async ({u,req})=>{const d=await db.read();return {sessions:d.sessions.filter(x=>x.userId===u._id&&x.expires>Date.now()).map(x=>({id:hash(x.hash),current:x.hash===hash(sessionToken(req)),expires:x.expires,createdAt:x.createdAt,device:x.device||'Unknown device'})),history:u.loginHistory||[]};});
 route('DELETE','/auth/sessions/([^/]+)','user',async ({p,u,req,res})=>{await db.update(d=>{const x=d.sessions.find(s=>s.userId===u._id&&hash(s.hash)===p[0]);if(!x)fail(404,'Session not found.');d.sessions=d.sessions.filter(s=>s!==x);if(x.hash===hash(sessionToken(req)))cookie(res,'',0);});return {message:'Session revoked.'};});
 route('GET','/admin/backup','admin',async ({res})=>{const d=await db.read();const backup={version:1,createdAt:now(),products:d.products.map(({reviews,...p})=>p),categories:d.categories,settings:d.settings,coupons:d.coupons};res.writeHead(200,{'Content-Type':'application/json','Content-Disposition':'attachment; filename="xervali-catalog-backup.json"','Cache-Control':'no-store'});res.end(JSON.stringify(backup,null,2));});
 route('POST','/admin/backup/restore','admin',async ({b,u})=>await db.update(d=>{if(!Array.isArray(b.products)||!Array.isArray(b.categories)||b.version!==1)fail(400,'Invalid catalog backup.');if(b.products.length>100||b.categories.length>100)fail(400,'Backup too large for catalog import.');const categories=b.categories.map(c=>({name:str(c.name,'category',2,100),description:str(c.description||c.name,'description',1,500),_id:id(),slug:str(c.name,'category').toLowerCase().replace(/[^a-z0-9]+/g,'-')}));for(const c of categories)if(!d.categories.some(x=>x.name.toLowerCase()===c.name.toLowerCase()))d.categories.push(c);const missing=b.products.filter(p=>!d.products.some(x=>x._id===p._id||x.name===p.name));const r=missing.length?X.importProducts(d,missing):{count:0};A.activity(d,u,'Catalog backup imported','Catalogue',String(r.count)+' products added');return r;}));
 route('GET','/restock','user',async ({u})=>{const d=await db.read();return (d.restock||[]).filter(x=>x.userId===u._id).map(x=>({...x,available:(byId(d.products,x.productId)?.stock||0)>0,name:byId(d.products,x.productId)?.name||'Removed product'}));});
 route('POST','/restock','user',async ({u,b})=>db.update(d=>{const p=product(d,str(b.productId,'product'));if(p.stock>0)fail(409,'Product is already available.');d.restock||=[];if(!d.restock.some(x=>x.userId===u._id&&x.productId===p._id))d.restock.push({userId:u._id,productId:p._id,createdAt:now()});return {message:'Restock alert saved. Check your account for availability.'};}));
 route('DELETE','/restock/([^/]+)','user',async ({u,p})=>db.update(d=>{d.restock=(d.restock||[]).filter(x=>x.userId!==u._id||x.productId!==p[0]);return {message:'Alert removed.'};}));
 route('GET','/cart/saved','user',async ({u})=>({items:u.savedCart||[],recovery:!!u.cartRecovery}));
 route('PUT','/cart/saved','user',async ({u,b})=>db.update(d=>{const x=byId(d.users,u._id);if(!Array.isArray(b.items)||b.items.length>50)fail(400,'Invalid saved bag.');x.savedCart=b.items.map(i=>({productId:product(d,str(i.productId,'product'))._id,qty:integer(i.qty,'quantity',1,99),...(i.variantId?{variantId:str(i.variantId,'variant')}: {})}));if(JSON.stringify(x.savedCart)!==JSON.stringify(u.savedCart||[])||x.cartRecovery!==(b.recovery===true))x.cartUpdatedAt=now();x.cartRecovery=b.recovery===true;return {message:'Bag saved.'};}));
 route('GET','/admin/abandoned','admin',async ()=>{const d=await db.read();return d.users.filter(u=>u.cartRecovery&&u.savedCart?.length&&Date.parse(u.cartUpdatedAt)<Date.now()-3600000).map(u=>({id:u._id,name:u.name,email:u.email,updatedAt:u.cartUpdatedAt,items:u.savedCart.length,reminded:u.cartRemindedAt===u.cartUpdatedAt}));});
 route('POST','/admin/abandoned/([^/]+)/remind','admin',async ({p,u})=>{
  if(!recoveryReady)fail(503,'Configure the transactional email service first.');
  await limit('cart-reminder:'+p[0],3,86400000);
  const claim=crypto.randomUUID();
  const target=await db.update(d=>{
   const x=byId(d.users,p[0]);
   if(!x?.cartRecovery||!x.savedCart?.length||!(Date.parse(x.cartUpdatedAt)<Date.now()-3600000)||x.cartRemindedAt===x.cartUpdatedAt||(x.reminderClaim?.stamp===x.cartUpdatedAt&&x.reminderClaim.until>Date.now()))fail(409,'This bag is not eligible for another reminder.');
   x.reminderClaim={claim,stamp:x.cartUpdatedAt,until:Date.now()+300000};
   return {id:x._id,stamp:x.cartUpdatedAt,email:x.email};
  });
  let accepted=false;
  try{await I.sendCartReminder(cfg,target.email,hash(target.id+target.stamp),external);accepted=true;}
  finally{await backend.update(d=>{
   const x=byId(d.users,target.id);
   if(x?.reminderClaim?.claim!==claim)return;
   delete x.reminderClaim;
   if(accepted){if(x.cartUpdatedAt===target.stamp)x.cartRemindedAt=target.stamp;A.activity(d,u,'Cart reminder accepted',target.id,'Opted-in shopping bag');}
  });}
  return {message:'Reminder accepted by email provider.'};
 });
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
 route('GET','/analytics','admin',async ()=>{const d=(await db.read());const paid=d.orders.filter(o=>o.isPaid&&!o.refundedAt);return {revenue:paid.reduce((s,o)=>s+cents(o.totalPrice),0)/100,totalOrders:d.orders.length,paidOrders:paid.length,customers:d.users.filter(u=>u.role==='customer').length,products:d.products.length,lowStock:d.products.filter(p=>p.stock<=5),recentOrders:d.orders.slice(0,5).map(orderView)};});
 function publicSettings({paymentOptions,...settings}){return {...settings,announcement:/^Complimentary shipping on orders of \$500 or more$/i.test(settings.announcement||'')?'Delivery fee shown at checkout':settings.announcement,rates:Money.rates(settings),shippingPolicy:Money.shippingPolicy(settings)};}
 route('GET','/settings',null,async ()=>publicSettings((await db.read()).settings));
 // Cache only sanitized public fields for two seconds per hosted instance.
 // Any authenticated bootstrap gets a fresh snapshot, never another visitor's session.
 let guestCache=null;
 function catalogue(d){
  return {config:storeConfig(d.settings),settings:publicSettings(d.settings),products:d.products.map(publicProduct),categories:d.categories,merchandising:X.merchandising(d)};
 }
 function guestCatalogue(){
  if(!hosted)return db.read().then(catalogue);
  if(guestCache&&guestCache.until>Date.now())return guestCache.pending;
  const entry={until:Infinity};
  entry.pending=db.read().then(d=>{const data=catalogue(d);entry.until=Date.now()+2000;return data;}).catch(err=>{
   if(guestCache===entry)guestCache=null;
   throw err;
  });
  guestCache=entry;
  return entry.pending;
 }
 route('GET','/storefront',null,async ({req,url})=>{
  const token=sessionToken(req);
  if(url.searchParams.get('catalog')==='1')return guestCatalogue();
  if(!/^[a-f0-9]{64}$/.test(token))return {...await guestCatalogue(),user:null,wishlist:[],recovery:false};
  const d=await db.read(),digest=hash(token);
  const session=d.sessions.find(s=>s.hash===digest&&s.expires>Date.now());
  const user=session&&byId(d.users,session.userId);
  const saved=new Set(user?.wishlist||[]);
  return {...catalogue(d),user:user?publicUser(user):null,wishlist:d.products.filter(p=>saved.has(p._id)).map(p=>p._id),recovery:!!user?.cartRecovery};
 });
 route('PUT','/settings','admin',async ({b,u})=>await db.update(d=>{if(Object.hasOwn(b,'announcement'))d.settings.announcement=str(b.announcement,'announcement',1,250);if(Object.hasOwn(b,'bannerActive')){if(typeof b.bannerActive!=='boolean')fail(400,'Invalid banner status.');d.settings.bannerActive=b.bannerActive;}if(Object.hasOwn(b,'conciergeStatus'))d.settings.conciergeStatus=str(b.conciergeStatus,'concierge status',1,250);for(const [field,label,max] of [['heroTitle','homepage headline',90],['heroSubtitle','homepage description',250],['heroLabel','homepage collection label',50]])if(Object.hasOwn(b,field))d.settings[field]=str(b[field],label,0,max);if(Object.hasOwn(b,'heroImage')){const image=str(b.heroImage,'homepage image',0,1000);if(image&&!M.isImage(image))fail(400,'Use an HTTPS image URL or local image.');d.settings.heroImage=image;}A.activity(d,u,'Store settings changed','Settings','Public storefront settings updated');return d.settings;}));
 route('GET','/serial/([^/]+)',null,async ({p})=>{const o=(await db.read()).orders.find(o=>o.serialCode===p[0]&&o.isPaid&&o.status==='Delivered');if(!o)fail(404,'No verified serial record found.');return {verified:true,products:o.orderItems.map(i=>i.name)};});
 route('POST','/orders/([^/]+)/serial','admin',async ({p,u})=>await db.update(d=>{const o=order(d,p[0],u);if(!o.isPaid||o.status!=='Delivered')fail(409,'Serials require a paid delivered order.');o.serialCode=o.serialCode||random().slice(0,24).toUpperCase();return orderView(o);}));
 route('GET','/export/(orders|products|customers|inventory)','admin',async ({p,res})=>{
  const d=(await db.read()),cur=Money.currency(d.settings),convert=v=>Money.round(v*Money.rates(d.settings)[cur]);
  const rows=p[0]==='orders'?[['Order','Customer','Original payment amount','Payment currency','Total '+cur+' (reporting)','Paid','Status'],...d.orders.map(o=>[o.orderNumber,o.user.email,o.paymentAmount??o.totalPrice,o.paymentCurrency||'USD',convert(o.totalPrice),o.isPaid,o.status])]:[['Name','Category','Price '+cur,'Stock'],...d.products.map(p=>[p.name,p.category,convert(p.price),p.stock])];
  if(p[0]==='customers')rows.splice(0,rows.length,['Name','Email','Role','Orders','Paid orders','Lifetime paid '+cur],...A.customers(d).map(u=>[u.name,u.email,u.role,u.orderCount,u.paidOrders,convert(u.lifetimeSpend)]));
  if(p[0]==='inventory')rows.splice(0,rows.length,['Product','Category','Stock','Price '+cur],...A.inventory(d).items.map(i=>[i.name,i.category,i.stock,convert(i.price)]));
  res.writeHead(200,{'Content-Type':'text/csv; charset=utf-8','Content-Disposition':'attachment; filename="xervali-'+p[0]+'.csv"','Cache-Control':'no-store'});res.end(rows.map(r=>r.map(csvCell).join(',')).join('\r\n'));return undefined;
 });
 async function handler(req,res){
  const start=Date.now();
  res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('X-Frame-Options','DENY');res.setHeader('Referrer-Policy',cfg.googleClientId?(cfg.production?'strict-origin-when-cross-origin':'no-referrer-when-downgrade'):'no-referrer');
  if(cfg.googleClientId)res.setHeader('Cross-Origin-Opener-Policy','same-origin-allow-popups');res.setHeader('Permissions-Policy','camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'"+(cfg.googleClientId?' https://accounts.google.com/gsi/client':'')+"; style-src 'self'"+(cfg.googleClientId?' https://accounts.google.com/gsi/style':'')+"; img-src 'self' https: data: blob:; media-src 'self' https: blob:; connect-src 'self'"+(cfg.googleClientId?' https://accounts.google.com/gsi/':'')+"; frame-src "+(cfg.googleClientId?'https://accounts.google.com/gsi/':"'none'")+"; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'");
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
    const u=match.auth?await authenticate(req):null;if(match.auth&&!u)fail(401,'Please sign in.');if(match.auth==='admin'&&(!can(u,adminGroup(pathname))||Array.isArray(u.staffPermissions)&&!adminGroup(pathname)))fail(403,'Administrator permission required.');
    const b=['POST','PUT','PATCH'].includes(req.method)?await body(req,pathname.startsWith('/api/media/')?4*1024*1024+1024:LIMIT):{};
    const ctx=match.auth?{userId:u._id,role:u.role,required:match.auth,group:adminGroup(pathname),sessionHash:hash(sessionToken(req))}:null;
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
