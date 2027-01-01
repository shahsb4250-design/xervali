'use strict';
const {hash,fail}=require('./security');
const {id,now}=require('./commerce');
const {sendOrderEmail,mailProvider}=require('./integrations');
const kinds=['customer','admin'];
const staleMs=5*60*1000;
function initialize(order){order.orderEmails=Object.fromEntries(kinds.map(kind=>[kind,{status:'pending',attempts:0}]));}
function adminRecipient(d,ownerEmail){
 const admins=d.users.filter(u=>u.role==='admin'&&(!Array.isArray(u.staffPermissions)||u.staffPermissions.includes('orders')));
 return (admins.find(u=>u.email===ownerEmail)||admins.find(u=>!Array.isArray(u.staffPermissions))||admins[0])?.email;
}
function message(cfg,o,kind){
 const customer=kind==='customer',code=o.paymentCurrency||'USD',amount=o.paymentAmount??o.totalPrice;
 const fmt=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:code,currencyDisplay:'code',minimumFractionDigits:2,maximumFractionDigits:2}).format(n);
 const b=o.paymentBreakdown;
 const lines=[customer?'Hello '+o.user.name+',':'A new XERVALI order has been placed.', '',customer?'Thank you for shopping with XERVALI. We have received your order.':'Please review this order in the administrator dashboard.', '', 'Order: '+o.orderNumber,'Received: '+o.createdAt,'Status: '+o.status,'Payment method: '+(o.paymentLabel||o.paymentMethod),'Payment: '+(o.isPaid?'Paid':'Not yet paid'),...(!customer?['Customer: '+o.user.name,'Customer email: '+o.user.email]:[]),'','Items:',...o.orderItems.map(i=>i.qty+' × '+i.name), '', ...(b?['Subtotal: '+fmt(b.itemsPrice),'Shipping: '+fmt(b.shippingPrice),'Discount: '+fmt(b.discountAmount),'Tax: '+fmt(b.taxPrice)]:[]),'Total: '+fmt(amount),'',...(customer?[o.paymentKind==='cod'||o.paymentMethod==='Cash on delivery'?'Payment is due on delivery.':o.isPaid?'Your payment is recorded.':'Complete or verify payment as instructed on your order page.', 'View your order: '+cfg.origin+'/#orders']:['Review order: '+cfg.origin+'/#admin/orders?search='+encodeURIComponent(o.orderNumber)]),'','XERVALI'];
 return {subject:(customer?'Order received — ':'New order — ')+o.orderNumber,text:lines.join('\n')};
}
function eligible(slot,t=Date.now()){
 return !!slot&&slot.attempts<5&&(slot.status==='failed'&&t-(slot.finishedAt||0)>=60000||slot.status==='pending'||slot.status==='sending'&&t-(slot.startedAt||0)>=staleMs);
}
// A database claim is committed before calling the mail provider, including under
// Supabase compare-and-swap retries. Repeated checkout requests cannot resubmit
// a claimed email. Manual retries are explicit because SMTP acceptance can be ambiguous.
async function dispatch(db,cfg,orderId,request,manualKind){
 if(!mailProvider(cfg)){if(manualKind)fail(503,'Order email is not configured.');return;}
 const claim=await db.update(d=>{
  const o=d.orders.find(x=>x._id===orderId);
  if(!o?.orderEmails){if(manualKind)fail(409,'This order predates email notifications.');return [];}
  const selected=manualKind?[manualKind]:kinds;
  const jobs=[];
  for(const kind of selected){
   const slot=o.orderEmails[kind];
   if(!slot||(manualKind?!eligible(slot):slot.status!=='pending')){if(manualKind)fail(409,'Email is not eligible for retry yet. Refresh the order.');continue;}
   const to=kind==='customer'?o.user.email:adminRecipient(d,cfg.ownerEmail);
   if(!to){slot.status='failed';slot.finishedAt=Date.now();continue;}
   const attempt=id();Object.assign(slot,{status:'sending',attempts:slot.attempts+1,startedAt:Date.now(),attempt});
   jobs.push({kind,to,attempt,key:hash(o._id+':'+kind),...message(cfg,o,kind)});
  }
  return jobs;
 });
 await Promise.all(claim.map(async j=>{
  let status='sent';
  try{await sendOrderEmail(cfg,j.to,j.subject,j.text,j.key,request);}catch{status='failed';}
  await db.update(d=>{const slot=d.orders.find(x=>x._id===orderId)?.orderEmails?.[j.kind];if(slot?.attempt===j.attempt){slot.status=status;slot.finishedAt=Date.now();if(status==='sent')slot.sentAt=now();delete slot.attempt;}});
 }));
}
function view(o){
 if(!o.orderEmails)return null;
 return Object.fromEntries(kinds.map(kind=>{const slot=o.orderEmails[kind];return [kind,{status:slot.status,attempts:slot.attempts,sentAt:slot.sentAt||null,canRetry:eligible(slot)}];}));
}
module.exports={initialize,dispatch,view,message,adminRecipient,eligible};
