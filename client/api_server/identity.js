'use strict';
const {email,hashPassword,checkPassword,publicUser,fail,verifyTotp}=require('./security');
const {id,now,byId}=require('./commerce');
// This is the exact owner address requested. It is NOT a password or OAuth secret.
const LEGACY_OWNER_EMAIL='sysedismail12570@gmail.com';
const OWNER_EMAIL='syedismail12570@gmail.com';
// One-time operator-approved correction. Preserve the original admin ID and credentials.
function correctOwnerEmail(data,{merge=false}={}){
 if(!data.ownerInitialized||data.ownerEmailCorrected)return 'not-needed';
 const old=data.users.find(u=>u.email===LEGACY_OWNER_EMAIL);if(!old)return 'not-needed';
 const duplicate=data.users.find(u=>u.email===OWNER_EMAIL);
 if(duplicate){
  if(!merge||old.role!=='admin'||Array.isArray(old.staffPermissions)||!old.passwordHash||duplicate.role!=='customer')return 'conflict';
  // The approved migration combines only the exact two identified accounts. Never grant admin
  // privileges to the duplicate's password or Google identity. All previous sessions are revoked.
  const from=duplicate._id,to=old._id;
  if(old.totpSecret&&duplicate.totpSecret&&old.totpSecret!==duplicate.totpSecret)return 'mfa-conflict';
  if(!old.totpSecret&&duplicate.totpSecret){old.totpSecret=duplicate.totpSecret;old.lastTotpStep=duplicate.lastTotpStep;}
  delete old.pendingTotp;
  old.wishlist=[...new Set([...(old.wishlist||[]),...(duplicate.wishlist||[])])];
  old.loyaltyPoints=(old.loyaltyPoints||0)+(duplicate.loyaltyPoints||0);
  const bag=new Map();
  for(const item of [...(old.savedCart||[]),...(duplicate.savedCart||[])]){
   const key=JSON.stringify([item.productId,item.variantId||'']),prior=bag.get(key);
   if(!prior||item.qty>prior.qty)bag.set(key,structuredClone(item));
  }
  const items=[...bag.values()];old.savedCart=items.slice(0,50);
  old.cartRecovery=false;old.cartUpdatedAt=now();delete old.cartRemindedAt;
  old.loginHistory=[...(old.loginHistory||[]),...(duplicate.loginHistory||[])].sort((a,b)=>String(b.at).localeCompare(String(a.at))).slice(0,20);
  for(const order of data.orders||[]){if(order.user?._id===from)order.user._id=to;if(order.user?._id===to)order.user.email=OWNER_EMAIL;}
  for(const key of ['messages','returns','tickets','reviewMedia','restock'])for(const row of data[key]||[])if(row.userId===from)row.userId=to;
  for(const product of data.products||[])for(const review of product.reviews||[])if(review.userId===from)review.userId=to;
  // Identical alerts can be represented by a single active subscription; retain other records.
  if(Array.isArray(data.restock)){const seen=new Set();data.restock=data.restock.filter(x=>{if(x.userId!==to)return true;const key=x.productId;if(seen.has(key))return false;seen.add(key);return true;});}
  data.sessions=(data.sessions||[]).filter(x=>x.userId!==from&&x.userId!==to);
  data.resets=(data.resets||[]).filter(x=>x.userId!==from&&x.userId!==to);
  // Keep non-secret audit metadata and any saved-cart overflow. Never archive credentials.
  data.ownerAccountMerge={at:now(),retiredUserId:from,retainedUserId:to,retiredName:duplicate.name,retiredCreatedAt:duplicate.createdAt,cartOverflow:items.slice(50)};
  data.users=data.users.filter(u=>u._id!==from);
 }
 old.email=OWNER_EMAIL;data.ownerEmailCorrected=true;
 data.sessions=(data.sessions||[]).filter(x=>x.userId!==old._id);data.resets=(data.resets||[]).filter(x=>x.userId!==old._id);
 return duplicate?'merged':'corrected';
}

async function initialOwner(password,ownerEmail=OWNER_EMAIL){
 const normalized=email(ownerEmail);
 if(typeof password!=='string'||password.length<12)fail(503,'Initial owner setup is incomplete. Configure OWNER_PASSWORD in your hosting environment.');
 return {_id:id(),email:normalized,name:'Store Owner',role:'admin',passwordHash:await hashPassword(password),wishlist:[],loyaltyPoints:0,createdAt:now()};
}
function roleChange(data,actorId,targetId,next,confirmedHash,code,unseal){
 const actor=byId(data.users,actorId);
 if(!actor||actor.role!=='admin')fail(403,'Administrator access required.');
 if(actor.passwordHash!==confirmedHash)fail(409,'Account security changed. Sign in again.');
 if(!['admin','customer'].includes(next))fail(400,'Invalid role.');
 const target=byId(data.users,targetId);if(!target)fail(404,'Account not found.');
 if(target.role===next)return {user:publicUser(target),changed:false};
 if(actor.totpSecret){const step=verifyTotp(unseal(actor.totpSecret),code,actor.lastTotpStep);if(step===null)fail(401,'Enter a fresh authenticator code.');actor.lastTotpStep=step;}
 if(next==='admin'&&!target.passwordHash)fail(409,'This account needs a password sign-in method before becoming an administrator.');
 if(next==='customer'&&target.role==='admin'&&!Array.isArray(target.staffPermissions)&&data.users.filter(u=>u.role==='admin'&&!Array.isArray(u.staffPermissions)).length<=1)fail(409,'Keep at least one administrator. Promote another account first.');
 const previous=target.role;target.role=next;delete target.staffPermissions;
 // All sessions of the affected user are revoked; new rights take effect on a fresh login.
 data.sessions=data.sessions.filter(s=>s.userId!==targetId);
 data.roleHistory=data.roleHistory||[];
 data.roleHistory.unshift({_id:id(),actorId,targetId,actorEmail:actor.email,targetEmail:target.email,previousRole:previous,newRole:next,at:now()});
 return {user:publicUser(target),changed:true,self:actorId===targetId};
}
module.exports={OWNER_EMAIL,LEGACY_OWNER_EMAIL,correctOwnerEmail,initialOwner,roleChange};
