'use strict';
const crypto=require('node:crypto');
const {fail,str}=require('./security');
async function googleCredential(token,audience,request=fetch){
 if(!audience)fail(503,'Google sign-in has not been configured.');
 if(typeof token!=='string'||token.length>10000)fail(400,'Invalid Google credential.');
 try{
  const [head,body,sig,...rest]=token.split('.');if(!head||!body||!sig||rest.length)throw Error();
  const h=JSON.parse(Buffer.from(head,'base64url'));const p=JSON.parse(Buffer.from(body,'base64url'));
  if(h.alg!=='RS256'||typeof h.kid!=='string'||p.aud!==audience||!['accounts.google.com','https://accounts.google.com'].includes(p.iss)||!Number.isFinite(p.exp)||p.exp<=Date.now()/1000||p.email_verified!==true||typeof p.sub!=='string'||!p.sub)throw Error();
  const r=await request('https://www.googleapis.com/oauth2/v3/certs',{signal:AbortSignal.timeout(8000),redirect:'error'});if(!r.ok)throw Error();
  const {keys}=await r.json();const key=keys.find(k=>k.kid===h.kid&&k.kty==='RSA');if(!key||!crypto.verify('RSA-SHA256',Buffer.from(head+'.'+body),crypto.createPublicKey({key,format:'jwk'}),Buffer.from(sig,'base64url')))throw Error();
  return p;
 }catch{fail(401,'Google identity could not be verified.');}
}
async function stripeRequest(cfg,endpoint,params,key,request=fetch){
 const headers={Authorization:'Bearer '+cfg.stripeKey,'Content-Type':'application/x-www-form-urlencoded'};
 if(key)headers['Idempotency-Key']=key;
 try{
  const response=await request('https://api.stripe.com/v1/'+endpoint,{method:'POST',headers,body:new URLSearchParams(params),signal:AbortSignal.timeout(12000),redirect:'error'});
  const result=await response.json();
  if(!response.ok)throw Error();
  return result;
 }catch{fail(502,'Payment provider is unavailable. Retry using your existing order.');}
}
async function mailReset(cfg,to,token,request=fetch){
 const url=cfg.origin+'/#reset/'+token;
 try{const r=await request('https://api.resend.com/emails',{method:'POST',headers:{Authorization:'Bearer '+cfg.resendKey,'Content-Type':'application/json'},body:JSON.stringify({from:cfg.resetFrom,to:[to],subject:'XERVALI password reset',text:'Reset your password within 30 minutes: '+url+'\nIf you did not request a reset, ignore this message.'}),signal:AbortSignal.timeout(8000),redirect:'error'});if(!r.ok)throw Error();}catch{fail(502,'Email service is temporarily unavailable.');}
}
module.exports={googleCredential,stripeRequest,mailReset};
