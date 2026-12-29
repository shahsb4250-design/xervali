import server from '../client/api_server/server.js';
const {createApp}=server;
let app;
export function resolveApiUrl(raw){
 const u=new URL(raw,'http://localhost');
 if(u.pathname==='/api/index'||u.pathname==='/api/index.mjs'){
  const route=u.searchParams.get('__xervali_route');
  if(!route||!(/^[A-Za-z0-9_./-]+$/.test(route))||route.split('/').some(x=>x==='..'||x==='.'))return '/api/invalid-route';
  u.pathname='/api/'+route.replace(/^\/+/, '');
 }
 u.searchParams.delete('__xervali_route');
 return u.pathname+u.search;
}
export function createHandler(appFactory=createApp){
 let instance;
 return async function handler(req,res){
  try{
   if(!instance)instance=appFactory();
   req.url=resolveApiUrl(req.url);
   await instance.handler(req,res);
  }catch(err){
   // Never return provider credentials or internal stack traces.
   console.error('XERVALI deployment initialization failed:',err.message);
   if(!res.headersSent){res.writeHead(503,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'});res.end(JSON.stringify({message:'Store setup is incomplete or temporarily unavailable. Contact store support.'}));}else res.end();
  }
 };
}
export default createHandler();
