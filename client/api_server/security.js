'use strict';
const crypto=require('node:crypto');
class HttpError extends Error { constructor(status,message){super(message);this.status=status;} }
function fail(status,message){throw new HttpError(status,message)}
function str(value,label,min=1,max=200){
  if(typeof value!=='string'||value.trim().length<min||value.trim().length>max)fail(400,`Invalid ${label} (${min}–${max} characters).`);
  return value.trim();
}
function email(value){const e=str(value,'email',3,254).toLowerCase();if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))fail(400,'Enter a valid email address.');return e;}
function integer(v,label,min,max){if(typeof v!=='number'||!Number.isSafeInteger(v)||v<min||v>max)fail(400,`Invalid ${label}.`);return v;}
function cents(v,label='price'){if(typeof v!=='number'||!Number.isFinite(v)||v<0||v>1000000||Math.abs(v*100-Math.round(v*100))>0.00001)fail(400,`Invalid ${label}.`);return Math.round(v*100);}
function password(v){if(typeof v!=='string'||v.length<12||v.length>128)fail(400,'Password must contain 12–128 characters.');return v;}
const random=()=>crypto.randomBytes(32).toString('hex');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const safeEqual=(a,b)=>{const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);};
const derive=(p,s)=>new Promise((resolve,reject)=>crypto.scrypt(p,s,64,{N:32768,r:8,p:1,maxmem:64*1024*1024},(e,k)=>e?reject(e):resolve(k.toString('hex'))));
async function hashPassword(p){const salt=crypto.randomBytes(16).toString('hex');return salt+':'+await derive(password(p),salt);}
async function checkPassword(p,encoded){if(typeof p!=='string'||p.length>128||!encoded)return false;const [salt,value]=encoded.split(':');return !!salt&&!!value&&safeEqual(await derive(p,salt),value);}
function publicUser(u){return {_id:u._id,name:u.name,email:u.email,role:u.role,isAdmin:u.role==='admin',...(Array.isArray(u.staffPermissions)?{staffPermissions:u.staffPermissions}:{}),loyaltyPoints:u.loyaltyPoints||0,twoFactorEnabled:!!u.totpSecret,passwordSignIn:!!u.passwordHash,createdAt:u.createdAt};}
const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
function makeTotp(){const b=crypto.randomBytes(20);let bits=0,n=0,out='';for(const byte of b){n=(n<<8)|byte;bits+=8;while(bits>=5){out+=alphabet[(n>>>(bits-=5))&31];}}return out;}
function totp(secret,step){let n=0,bits=0,bytes=[];for(const c of secret){n=(n<<5)|alphabet.indexOf(c);bits+=5;if(bits>=8)bytes.push((n>>>(bits-=8))&255);}const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(step));const h=crypto.createHmac('sha1',Buffer.from(bytes)).update(counter).digest();const offset=h[19]&15;return String((h.readUInt32BE(offset)&0x7fffffff)%1000000).padStart(6,'0');}
function verifyTotp(secret,code,last=-1,now=Date.now()){if(typeof code!=='string'||!/^\d{6}$/.test(code))return null;const step=Math.floor(now/30000);for(const i of [step,step-1,step+1])if(i>last&&safeEqual(totp(secret,i),code))return i;return null;}
function verifyStripeSignature(raw,header,secret,now=Date.now()){
  if(typeof header!=='string'||!secret)return false;
  const pairs=header.split(',').map(x=>x.split('='));
  const t=pairs.find(x=>x[0]==='t')?.[1];
  if(!/^\d+$/.test(t||'')||Math.abs(now/1000-Number(t))>300)return false;
  const digest=crypto.createHmac('sha256',secret).update(t+'.').update(raw).digest('hex');
  return pairs.some(x=>x[0]==='v1'&&safeEqual(digest,x[1]));
}
function encryptSecret(secret,key){const iv=crypto.randomBytes(12);const cipher=crypto.createCipheriv('aes-256-gcm',key,iv);const body=Buffer.concat([cipher.update(secret,'utf8'),cipher.final()]);return [iv,cipher.getAuthTag(),body].map(x=>x.toString('hex')).join(':');}
function decryptSecret(value,key){const [iv,tag,body]=value.split(':').map(x=>Buffer.from(x,'hex'));const decipher=crypto.createDecipheriv('aes-256-gcm',key,iv);decipher.setAuthTag(tag);return Buffer.concat([decipher.update(body),decipher.final()]).toString('utf8');}
module.exports={encryptSecret,decryptSecret,HttpError,fail,str,email,integer,cents,password,random,hash,safeEqual,hashPassword,checkPassword,publicUser,makeTotp,totp,verifyTotp,verifyStripeSignature};
