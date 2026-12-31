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
 await I.mailReset(config,'buyer@example.test','a'.repeat(64),noFetch);
 assert.deepEqual(sent[0].from,{name:'XERVALI',address:'store@gmail.com'});
 assert.equal(sent[0].to.address,'buyer@example.test');assert.match(sent[0].text,/#reset\/a{64}/);
 await I.sendCartReminder(config,'buyer@example.test','b'.repeat(64),noFetch);
 assert.match(sent[1].text,/#tools/);assert.match(sent[1].messageId,/xervali-cart-/);
 reject=true;await assert.rejects(I.mailReset(config,'buyer@example.test','a'.repeat(64),noFetch),e=>e.status===502&&!e.message.includes(cfg.gmailAppPassword));
 assert.equal(closed,3);
});
test('Gmail-backed recovery API enables recovery, sends a single-use link and revokes prior sessions',async()=>{
 Object.assign(process.env,{NODE_ENV:'test',VERCEL:'0',SUPABASE_URL:'',SUPABASE_SECRET_KEY:'',OWNER_PASSWORD:'',PUBLIC_ORIGIN:'',GMAIL_USER:'',GMAIL_APP_PASSWORD:'',RESEND_API_KEY:'',RESET_FROM_EMAIL:'',APP_ENCRYPTION_KEY:''});
 const {createApp}=require('../server');let sent;
 const app=createApp({dataFile:':memory:',origin:'https://store.example.test',gmailUser:'store@gmail.com',gmailAppPassword:cfg.gmailAppPassword,gmailTransportFactory:()=>({sendMail:async m=>{sent=m;return {accepted:[m.to.address],rejected:[]};},close(){}})});
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+app.server.address().port+'/api';
 const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json','X-Xervali-Request':'1'},body:JSON.stringify(body)});
 const email='buyer@example.test',password='Original-Password-123!',newPassword='Changed-Password-123!';
 try{
  const config=await (await fetch(base+'/config')).json();assert.equal(config.passwordRecovery,true);assert.equal(config.cartReminders,true);assert.ok(!JSON.stringify(config).includes(cfg.gmailAppPassword));
  const reg=await post('/auth/register',{name:'Test buyer',email,password});assert.equal(reg.status,201);
  const cookie=reg.headers.get('set-cookie').split(';')[0];await reg.json();
  const forgot=await post('/auth/forgot-password',{email});assert.equal(forgot.status,200);await forgot.json();assert.equal(sent.to.address,email);
  const token=sent.text.match(/#reset\/([a-f0-9]{64})/)[1];
  assert.equal((await post('/auth/reset-password',{token,password:newPassword})).status,200);
  assert.equal((await fetch(base+'/auth/profile',{headers:{Cookie:cookie}})).status,401);
  assert.equal((await post('/auth/reset-password',{token,password})).status,400);
  assert.equal((await post('/auth/login',{email,password:newPassword})).status,200);
 }finally{app.server.closeAllConnections();await new Promise(r=>app.server.close(r));}
});
