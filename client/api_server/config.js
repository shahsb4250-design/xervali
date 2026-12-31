'use strict';
const path=require('node:path'),fs=require('node:fs');
const publicOAuth=require('./data/oauth-config.json'),{OWNER_EMAIL}=require('./identity');
const root=path.resolve(__dirname,'../..'),envFile=path.join(root,'.env');
if(fs.existsSync(envFile))process.loadEnvFile(envFile);
function config(overrides={}){
 const vercel=process.env.VERCEL==='1';
 const production=process.env.NODE_ENV==='production'||vercel;
 const autoOrigin=vercel&&(process.env.VERCEL_ENV==='preview'?process.env.VERCEL_URL:process.env.VERCEL_PROJECT_PRODUCTION_URL||process.env.VERCEL_URL);
 const origin=process.env.PUBLIC_ORIGIN||(autoOrigin?'https://'+autoOrigin:'');
 const supabaseUrl=process.env.SUPABASE_URL||'',supabaseKey=process.env.SUPABASE_SECRET_KEY||'';
 if(production&&!/^https:\/\/[^/]+$/.test(origin))throw Error('Production requires an exact HTTPS PUBLIC_ORIGIN.');
 if(vercel&&(!supabaseUrl||!supabaseKey))throw Error('Vercel requires SUPABASE_URL and SUPABASE_SECRET_KEY for persistent data.');
 if(production&&!vercel&&!supabaseUrl&&!process.env.DATA_FILE)throw Error('Production requires a persistent DATA_FILE or Supabase configuration.');
 if(production&&!/^[a-f0-9]{64}$/i.test(process.env.APP_ENCRYPTION_KEY||''))throw Error('Production requires a random 32-byte APP_ENCRYPTION_KEY in hex.');
 const taxBps=Number(process.env.TAX_RATE_BPS||0);if(!Number.isInteger(taxBps)||taxBps<0||taxBps>10000)throw Error('Invalid TAX_RATE_BPS');
 return {vercel,production,origin,dataFile:process.env.DATA_FILE?path.resolve(root,process.env.DATA_FILE):path.join(root,'private','store.sqlite'),port:Number(process.env.PORT||3000),host:process.env.HOST||'127.0.0.1',taxBps,cod:production?process.env.COD_ENABLED==='true':process.env.COD_ENABLED!=='false',stripeKey:process.env.STRIPE_SECRET_KEY||'',stripeWebhook:process.env.STRIPE_WEBHOOK_SECRET||'',googleClientId:process.env.GOOGLE_CLIENT_ID??publicOAuth.googleClientId,gmailUser:process.env.GMAIL_USER||'',gmailAppPassword:(process.env.GMAIL_APP_PASSWORD||'').replace(/\s/g,''),resendKey:process.env.RESEND_API_KEY||'',resetFrom:process.env.RESET_FROM_EMAIL||'',openaiKey:process.env.OPENAI_API_KEY||'',openaiModel:process.env.OPENAI_MODEL||'',encryptionKey:process.env.APP_ENCRYPTION_KEY||'',ownerEmail:OWNER_EMAIL,ownerPassword:process.env.OWNER_PASSWORD||'',supabaseUrl,supabaseKey,root,...overrides};
}
module.exports={config};
