'use strict';
const {email,hashPassword,checkPassword,publicUser,fail,verifyTotp}=require('./security');
const {id,now,byId}=require('./commerce');
// This is the exact owner address requested. It is NOT a password or OAuth secret.
const LEGACY_OWNER_EMAIL='sysedismail12570@gmail.com';
const OWNER_EMAIL='syedismail12570@gmail.com';
// One-time correction requested by the store owner. Never merge accounts or change privileges.
function correctOwnerEmail(data){
 if(!data.ownerInitialized||data.ownerEmailCorrected)return 'not-needed';
 const old=data.users.find(u=>u.email===LEGACY_OWNER_EMAIL);if(!old)return 'not-needed';
 if(data.users.some(u=>u.email===OWNER_EMAIL))return 'conflict';
 old.email=OWNER_EMAIL;data.ownerEmailCorrected=true;
 data.sessions=data.sessions.filter(x=>x.userId!==old._id);data.resets=data.resets.filter(x=>x.userId!==old._id);
 return 'corrected';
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
