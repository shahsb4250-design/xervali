'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const I=require('../integrations');
const cfg={origin:'https://store.example.test',gmailUser:'store@example.test',gmailAppPassword:'abcdefghijklmnop'};
test('Gmail provider requires complete valid configuration; Resend remains supported',()=>{
 assert.equal(I.mailProvider(cfg),null);
 assert.equal(I.mailProvider({...cfg,gmailUser:'store@gmail.com'}),'gmail');
 assert.equal(I.mailProvider({...cfg,gmailUser:'store@gmail.com',gmailAppPassword:'short'}),null);
 assert.equal(I.mailProvider({...cfg,resendKey:'test',resetFrom:'store@example.test'}),'resend');
 assert.equal(I.mailProvider({...cfg,origin:'',gmailUser:'store@gmail.com'}),null);
});
test('Gmail sends reset and cart emails over TLS, closes transport, honors SMTP rejection and sanitizes errors',async()=>{
 const sent=[];let closed=0,reject=false;
 const config={...cfg,gmailUser:'store@gmail.com',gmailTransportFactory:opts=>{
  assert.equal(opts.host,'smtp.gmail.com');assert.equal(opts.port,465);assert.equal(opts.secure,true);assert.equal(opts.tls.minVersion,'TLSv1.2');assert.equal(opts.auth.user,'store@gmail.com');assert.equal(opts.auth.pass,cfg.gmailAppPassword);assert.equal(opts.debug,false);
  return {sendMail:async mail=>{sent.push(mail);return reject?{accepted:[],rejected:[mail.to.address]}:{accepted:[mail.to.address],rejected:[]};},close:()=>closed++};
 }};
 const noFetch=()=>assert.fail('Gmail must not call Resend');
 await I.mailReset(config,'buyer@example.test','012345',noFetch);
 assert.deepEqual(sent[0].from,{name:'XERVALI',address:'store@gmail.com'});
 assert.equal(sent[0].to.address,'buyer@example.test');assert.match(sent[0].text,/code is: 012345/);
 await I.sendCartReminder(config,'buyer@example.test','b'.repeat(64),noFetch);
 assert.match(sent[1].text,/#tools/);assert.match(sent[1].messageId,/xervali-cart-/);
 reject=true;await assert.rejects(I.mailReset(config,'buyer@example.test','012345',noFetch),e=>e.status===502&&!e.message.includes(cfg.gmailAppPassword));
 assert.equal(closed,3);
});
test('Gmail-backed recovery API enables recovery, sends a single-use link and revokes prior sessions',async()=>{
 Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:''});
 const {createApp}=require('../server');let sent;
 const app=createApp({dataFile:':memory:',recoveryResendMs:0,origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:cfg.gmailAppPassword,gmailTransportFactory:()=>({sendMail:async m=>{sent=m;return {accepted:[m.to.address],rejected:[]};},close(){}})});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port+'/api';
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Xervali-Request':'1'},body:JSON.stringify(body)});
 const email='buyer@example.test',password='Original-Password-123!',newPassword='Changed-Password-123!';
 try{
  const config=await (await fetch(base+'/config')).json();assert.equal(config.passwordRecovery,true);assert.equal(config.cartReminders,true);assert.ok(!JSON.stringify(config).includes(cfg.gmailAppPassword));
  const reg=await post('/auth/register',{name:'Test buyer',email,password});assert.equal(reg.status,201);
  const cookie=reg.headers.get('set-cookie').split(';')[0];await reg.json();
  const forgot=await post('/auth/forgot-password',{email});assert.equal(forgot.status,200);const {challenge}=await forgot.json();assert.equal(sent.to.address,email);
  const code=sent.text.match(/code is: (\d{6})/)[1];
  assert.equal((await post('/auth/reset-password',{challenge,code,password:newPassword})).status,200);
  assert.equal((await fetch(base+'/auth/profile',{headers:{Cookie:cookie}})).status,401);
  assert.equal((await post('/auth/reset-password',{challenge,code,password})).status,400);
  assert.equal((await post('/auth/login',{email,password:newPassword})).status,200);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});
test('SMTP retries on a pre-delivery connection failure only and requires STARTTLS',async()=>{
 const ports=[];let closed=0;
 const config={...cfg,gmailUser:'store@gmail.com',gmailTransportFactory:opts=>{
  ports.push(opts.port);
  if(opts.port===587){assert.equal(opts.requireTLS,true);assert.equal(opts.secure,false);}
  return {sendMail:async m=>{if(opts.port===465)throw Object.assign(Error('private details'),{code:'ETIMEDOUT',command:'CONN'});return {accepted:[m.to.address],rejected:[]};},close(){closed++;}};
 }};
 await I.mailReset(config,'buyer@example.test','012345');
 assert.deepEqual(ports,[465,587]);assert.equal(closed,2);
});
test('OTP wrong-code attempts are durable, expired and superseded credentials cannot reset passwords',async()=>{
 const {createApp}=require('../server');let sent;
 const app=createApp({dataFile:':memory:',recoveryResendMs:0,origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:cfg.gmailAppPassword,gmailTransportFactory:()=>({sendMail:async m=>{sent=m;return {accepted:[m.to.address],rejected:[]};},close(){}})});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port+'/api';
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Xervali-Request':'1'},body:JSON.stringify(body)});
 const email='otp@example.test',password='Original-Password-123!',next='New-Password-123!';
 const request=async()=>{const r=await post('/auth/forgot-password',{email});assert.equal(r.status,200);return {...await r.json(),code:sent.text.match(/code is: (\d{6})/)[1]}};
 try{
  assert.equal((await post('/auth/register',{name:'OTP buyer',email,password})).status,201);
  const a=await request();const wrong=a.code==='000000'?'111111':'000000';
  for(let i=0;i<5;i++)assert.equal((await post('/auth/reset-password',{challenge:a.challenge,code:wrong,password:next})).status,400);
  assert.equal(app.db.read().resets[0].attempts,5);
  assert.equal((await post('/auth/reset-password',{challenge:a.challenge,code:a.code,password:next})).status,400);
  const b=await request();app.db.update(d=>{d.resets.find(r=>r.attempts===0).expires=Date.now()-1;});
  assert.equal((await post('/auth/reset-password',{challenge:b.challenge,code:b.code,password:next})).status,400);
  const c=await request();assert.equal((await post('/auth/reset-password',{challenge:c.challenge,code:c.code,password:next})).status,200);
  assert.equal(app.db.read().resets.length,0);
  assert.equal((await post('/auth/login',{email,password:next})).status,200);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});
test('Recovery cooldown blocks repeat sends and successful resend retires earlier codes',async()=>{
 const {createApp}=require('../server');let sent=[],failSend=false;
 const app=createApp({dataFile:':memory:',recoveryResendMs:200,origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:cfg.gmailAppPassword,gmailTransportFactory:()=>({sendMail:async m=>{if(failSend)throw Object.assign(Error(),{code:'EAUTH'});sent.push(m);return {accepted:[m.to.address],rejected:[]};},close(){}})});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port+'/api';
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Xervali-Request':'1'},body:JSON.stringify(body)});
 const email='resend@example.test',password='Original-Password-123!',next='New-Password-123!';
 try{
  assert.equal((await post('/auth/register',{name:'Resend buyer',email,password})).status,201);
  const a=await (await post('/auth/forgot-password',{email})).json(),ac=sent[0].text.match(/code is: (\d{6})/)[1];
  assert.equal((await post('/auth/forgot-password',{email})).status,429);assert.equal(sent.length,1);
  await new Promise(r=>setTimeout(r,250));
  const b=await (await post('/auth/forgot-password',{email})).json(),bc=sent[1].text.match(/code is: (\d{6})/)[1];
  assert.equal(app.db.read().resets.length,1);assert.equal(app.db.read().resets[0].pending,false);
  assert.equal((await post('/auth/reset-password',{challenge:a.challenge,code:ac,password:next})).status,400);
  await new Promise(r=>setTimeout(r,250));failSend=true;
  assert.equal((await post('/auth/forgot-password',{email})).status,200);assert.equal(app.db.read().resets.length,1);
  assert.equal((await post('/auth/reset-password',{challenge:b.challenge,code:bc,password:next})).status,200);
  await new Promise(r=>setTimeout(r,250));assert.equal((await post('/auth/forgot-password',{email})).status,429);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});
test('Google-created Gmail customers can recover via email, keep Google sign-in and stay customers; other identities are protected',async()=>{
 const {createApp}=require('../server'),crypto=require('node:crypto'),S=require('../security');
 const {publicKey,privateKey}=crypto.generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk={...publicKey.export({format:'jwk'}),kid:'qa-key'};
 const clientId='qa-client.apps.googleusercontent.com',sent=[];
 const app=createApp({dataFile:':memory:',googleClientId:clientId,recoveryResendMs:0,origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:cfg.gmailAppPassword,fetch:async()=>Response.json({keys:[jwk]}),gmailTransportFactory:()=>({sendMail:async m=>{sent.push(m);return {accepted:[m.to.address],rejected:[]};},close(){}})});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port+'/api';
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Xervali-Request':'1'},body:JSON.stringify(body)});
 const credential=(email,sub)=>{const body=Buffer.from(JSON.stringify({iss:'https://accounts.google.com',aud:clientId,sub,email,email_verified:true,exp:Math.floor(Date.now()/1000)+600})).toString('base64url'),head=Buffer.from(JSON.stringify({alg:'RS256',kid:'qa-key'})).toString('base64url');return head+'.'+body+'.'+crypto.sign('RSA-SHA256',Buffer.from(head+'.'+body),privateKey).toString('base64url');};
 const email='google-buyer@gmail.com',other='external@example.test',pw='New-Test-Password-123!';
 try{
  const google=credential(email,'google-qa-1'),registered=await post('/auth/google',{credential:google});assert.equal(registered.status,200);
  const user=await registered.json(),session=registered.headers.get('set-cookie').split(';')[0];assert.equal(user.role,'customer');assert.equal(user.passwordSignIn,false);
  assert.equal((await post('/auth/google',{credential:credential(other,'google-qa-2')})).status,200);
  const ineligible=await (await post('/auth/forgot-password',{email:other})).json();assert.equal(sent.length,0);
  const unknown=await (await post('/auth/forgot-password',{email:'nobody@gmail.com'})).json();assert.equal(unknown.message,ineligible.message);
  const recovery=await (await post('/auth/forgot-password',{email})).json();assert.equal(recovery.message,unknown.message);assert.equal(sent.length,1);assert.equal(sent[0].to.address,email);
  const code=sent[0].text.match(/code is: (\d{6})/)[1];
  assert.equal((await post('/auth/reset-password',{challenge:recovery.challenge,code,password:pw})).status,200);
  assert.equal((await fetch(base+'/auth/profile',{headers:{Cookie:session}})).status,401);
  assert.equal((await post('/auth/reset-password',{challenge:recovery.challenge,code,password:pw})).status,400);
  const login=await post('/auth/login',{email,password:pw});assert.equal(login.status,200);assert.equal((await login.json())._id,user._id);
  const googleAgain=await post('/auth/google',{credential:google});assert.equal(googleAgain.status,200);assert.equal((await googleAgain.json())._id,user._id);
  assert.equal((await post('/auth/google',{credential:credential('syedismail12570@gmail.com','owner-google')})).status,403);
  const second='google-second@gmail.com';assert.equal((await post('/auth/google',{credential:credential(second,'google-qa-3')})).status,200);
  const challenge=await (await post('/auth/forgot-password',{email:second})).json(),newCode=sent[1].text.match(/code is: (\d{6})/)[1];
  app.db.update(d=>{d.users.find(u=>u.email===second).role='admin';});
  assert.equal((await post('/auth/reset-password',{challenge:challenge.challenge,code:newCode,password:pw})).status,400);
  assert.equal(app.db.read().users.find(u=>u.email===second).passwordHash,undefined);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});

test('temporary SMTP refusal retries once, ambiguous and permanent failures never retry',async()=>{
 for(const [status,expected] of [[451,2],[550,1],[undefined,1]]){
  let count=0;
  const config={...cfg,gmailUser:'store@gmail.com',gmailTransportFactory:()=>({sendMail:async m=>{
   if(++count===1)throw Object.assign(Error(),{code:status?'EMESSAGE':'ETIMEDOUT',command:'DATA',responseCode:status});
   return {accepted:[m.to.address],rejected:[]};
  },close(){}})};
  const attempt=I.mailReset(config,'buyer@example.test','012345');
  if(expected===2)await attempt;else await assert.rejects(attempt,e=>e.status===502);
  assert.equal(count,expected);
 }
});
test('recovery and shopping reminders reject recipient lists before provider submission',async()=>{
 const config={...cfg,resendKey:'test',resetFrom:'store@example.test'};
 let calls=0;const request=async()=>{calls++;return {ok:true}};
 for(const bad of ['a,b@example.test','x@example.test\r\nBcc: y@example.test','a@example.test;other@example.test']){
  await assert.rejects(I.mailReset(config,bad,'012345',request),e=>e.status===400);
  await assert.rejects(I.sendCartReminder(config,bad,'test',request),e=>e.status===400);
 }
 assert.equal(calls,0);
});
