'use strict';
const {Store}=require('./store'),{config}=require('./config'),{initialOwner}=require('./identity');
(async()=>{
 const cfg=config();if(cfg.vercel||cfg.supabaseUrl)throw Error('For Vercel, set OWNER_PASSWORD in server-only environment variables. Initial provisioning is automatic.');
 const owner=await initialOwner(cfg.ownerPassword,cfg.ownerEmail),db=new Store(cfg.dataFile);
 try{db.update(d=>{if(d.ownerInitialized||d.users.length)throw Error('Store already initialized. Use the authenticated administrator dashboard for role changes.');d.users.push(owner);d.ownerInitialized=true;});console.log('Initial owner created. Keep OWNER_PASSWORD private and enable 2FA.');}finally{db.close();}
})().catch(e=>{console.error(e.message);process.exitCode=1;});
