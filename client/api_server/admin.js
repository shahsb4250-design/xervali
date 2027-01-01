'use strict';
const {fail,str,integer,cents,publicUser,hash}=require('./security');
const {id,now,byId}=require('./commerce');
const DAY=86400000;
const sumMoney=orders=>orders.reduce((s,o)=>s+cents(o.totalPrice),0)/100;
function activity(d,actor,action,resource,description){
 if(!actor||actor.role!=='admin')return;
 (d.adminActivity??=[]).unshift({_id:id(),at:now(),actor:actor.name,actorId:actor._id,action,resource,description});
 d.adminActivity=d.adminActivity.slice(0,500);
}
function inventory(d){
 return {items:d.products.map(p=>({_id:p._id,name:p.name,category:p.category,brand:p.brand,stock:p.stock,image:p.images[0],price:p.price,featured:!!p.isFeatured})),movements:(d.stockMovements||[]).slice(0,100)};
}
function adjustStock(d,u,body){
 const changes=body.changes;
 if(!Array.isArray(changes)||!changes.length||changes.length>50)fail(400,'Enter 1–50 stock adjustments.');
 const reason=str(body.reason,'stock movement reason',2,200),operationKey=str(body.operationKey,'operation key',8,100),seen=new Set();
 const fingerprint=hash(JSON.stringify([changes.map(c=>[c?.productId,c?.delta]),reason]));
 const previous=(d.stockOperations||[]).find(x=>x.key===operationKey&&x.actorId===u._id);
 if(previous){if(previous.fingerprint!==fingerprint)fail(409,'Operation key was used for different adjustments.');return inventory(d);}
 const prepared=changes.map(c=>{
  if(!c||typeof c!=='object')fail(400,'Invalid stock adjustment.');
  const key=str(c.productId,'product ID',1,100),delta=integer(c.delta,'stock adjustment',-100000,100000);
  if(!delta||seen.has(key))fail(400,'Use one non-zero adjustment per product.');seen.add(key);
  const p=byId(d.products,key);if(!p)fail(404,'Product not found.');
  if(p.variants?.length)fail(400,'Adjust variant stock in the product editor.');const to=integer(p.stock+delta,'resulting stock',0,100000);
  return {p,delta,to};
 });
 for(const {p,delta,to} of prepared){
  const from=p.stock;p.stock=to;
  (d.stockMovements??=[]).unshift({_id:id(),at:now(),actor:u.name,productId:p._id,productName:p.name,delta,from,to,reason});
 }
 d.stockMovements=d.stockMovements.slice(0,500);
 (d.stockOperations??=[]).unshift({key:operationKey,actorId:u._id,fingerprint});d.stockOperations=d.stockOperations.slice(0,500);
 activity(d,u,'Inventory adjusted','Inventory',prepared.length+' product(s) · '+reason);
 return inventory(d);
}
function report(d,days=30,clock=Date.now()){
 if(![7,30,90,365].includes(days))fail(400,'Choose 7, 30, 90 or 365 days.');
 const today=Math.floor(clock/DAY)*DAY,end=today+DAY,from=end-days*DAY,prevFrom=from-days*DAY;
 const inside=(v,a,b)=>{const ms=Date.parse(v);return ms>=a&&ms<b;};
 const placed=d.orders.filter(o=>inside(o.createdAt,from,end)),paid=d.orders.filter(o=>o.isPaid&&!o.refundedAt&&inside(o.paidAt||o.createdAt,from,end));
 const previous=d.orders.filter(o=>o.isPaid&&!o.refundedAt&&inside(o.paidAt||o.createdAt,prevFrom,from));
 const revenue=sumMoney(paid),priorRevenue=sumMoney(previous),width=days===7?1:Math.ceil(days/10),series=[];
 for(let start=from;start<end;start+=width*DAY){
  const stop=Math.min(end,start+width*DAY),date=new Date(start).toISOString().slice(0,10);
  series.push({date,endDate:new Date(stop-DAY).toISOString().slice(0,10),revenue:sumMoney(paid.filter(o=>inside(o.paidAt||o.createdAt,start,stop))),orders:placed.filter(o=>inside(o.createdAt,start,stop)).length});
 }
 const top=new Map();
 for(const o of paid)for(const i of o.orderItems){const x=top.get(i.productId)||{productId:i.productId,name:i.name,units:0,grossCents:0};x.units+=i.qty;x.grossCents+=cents(i.price)*i.qty;top.set(i.productId,x);}
 const statuses=['Processing','Awaiting payment','Packed','Shipped','Delivered','Cancelled'].map(status=>({status,count:placed.filter(o=>o.status===status).length}));
 return {days,from:new Date(from).toISOString().slice(0,10),to:new Date(today).toISOString().slice(0,10),revenue,priorRevenue,orders:placed.length,paidOrders:paid.length,averageOrderValue:paid.length?Math.round(revenue*100/paid.length)/100:0,delivered:placed.filter(o=>o.status==='Delivered').length,pending:placed.filter(o=>['Processing','Awaiting payment','Packed','Shipped'].includes(o.status)).length,customers:d.users.filter(u=>u.role==='customer'&&inside(u.createdAt,from,end)).length,series,statuses,topProducts:[...top.values()].sort((a,b)=>b.units-a.units).slice(0,8).map(({grossCents,...x})=>({...x,grossSales:grossCents/100})),lowStock:d.products.filter(p=>p.stock<=5).map(p=>({_id:p._id,name:p.name,stock:p.stock})),totalUnits:d.products.reduce((s,p)=>s+p.stock,0)};
}
function customers(d){
 const totals=new Map();
 for(const o of d.orders){const x=totals.get(o.user._id)||{orders:0,paidOrders:0,paidCents:0};if(o.status!=='Cancelled')x.orders++;if(o.isPaid&&!o.refundedAt){x.paidOrders++;x.paidCents+=cents(o.totalPrice)}totals.set(o.user._id,x);}
 return d.users.map(u=>{const x=totals.get(u._id)||{orders:0,paidOrders:0,paidCents:0};return {...publicUser(u),orderCount:x.orders,paidOrders:x.paidOrders,lifetimeSpend:x.paidCents/100};});
}
function search(d,query){
 const q=str(query,'search query',1,100).toLowerCase(),matches=(...v)=>v.some(x=>String(x||'').toLowerCase().includes(q));
 const results=[];
 const add=(items,type,filter,display,sub)=>{for(const i of items.filter(filter).slice(0,8))results.push({type,id:i._id,title:display(i),subtitle:sub(i)});};
 add(d.products,'products',p=>matches(p.name,p.brand,p.category,p._id),p=>p.name,p=>p.category+' · '+p.stock+' in stock');
 add(d.orders,'orders',o=>matches(o.orderNumber,o.user.name,o.user.email,o._id),o=>o.orderNumber,o=>o.status+' · '+o.user.name);
 add(d.users,'customers',u=>matches(u.name,u.email,u._id),u=>u.name,u=>u.email+' · '+u.role);
 add(d.coupons,'coupons',c=>matches(c.code,c._id),c=>c.code,c=>c.isActive?'Enabled':'Disabled');
 return results;
}
function addNote(d,actor,order,text){
 const note={_id:id(),at:now(),actor:actor.name,text:str(text,'internal note',1,1000)};
 order.staffNotes??=[];if(order.staffNotes.length>=100)fail(409,'This order has reached its internal note limit.');
 order.staffNotes.unshift(note);
 activity(d,actor,'Order note added',order.orderNumber,'Internal staff note');
 return note;
}
module.exports={activity,inventory,adjustStock,report,customers,search,addNote};
