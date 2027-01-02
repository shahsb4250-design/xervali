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
const escape=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function message(cfg,o,kind){
 const customer=kind==='customer',code=o.paymentCurrency||'USD',amount=o.paymentAmount??o.totalPrice;
 const fmt=n=>new Intl.NumberFormat('en-US',{style:'currency',currency:code,currencyDisplay:'code',minimumFractionDigits:2,maximumFractionDigits:2}).format(n);
 const b=o.paymentBreakdown;
 const title=customer?'Thank you for your order.':'A new order has arrived.';
 const intro=customer?'We have received your order and will keep you updated as it moves through fulfilment.':'Review the new order in your store management dashboard.';
 const payment=o.isPaid?'Paid':o.paymentMethod==='Cash on delivery'?'Not yet paid — cash on delivery':'Not yet paid — awaiting payment';
 const link=cfg.origin+(customer?'/#orders':'/#admin/orders?search='+encodeURIComponent(o.orderNumber));
 const details=customer?(o.status==='Cancelled'?'This order has been cancelled. You can view its details in your account.':o.isPaid?'Your payment is recorded.':o.paymentKind==='cod'||o.paymentMethod==='Cash on delivery'?'Payment is due on delivery.':'Complete or verify payment as instructed on your order page.'):'Open the order to manage payment and fulfilment.';
 const totals=[...(b?[['Subtotal',fmt(b.itemsPrice)],['Shipping',fmt(b.shippingPrice)],['Discount',fmt(b.discountAmount)],['Tax',fmt(b.taxPrice)]]:[]),['Total',fmt(amount)]];
 const lines=[customer?'Hello '+o.user.name+',':'A new XERVALI order has been placed.', '',intro,'','Order: '+o.orderNumber,'Received: '+o.createdAt,'Status: '+o.status,'Payment method: '+(o.paymentLabel||o.paymentMethod),'Payment: '+payment,...(!customer?['Customer: '+o.user.name,'Customer email: '+o.user.email]:[]),'','Items:',...o.orderItems.map(i=>i.qty+' × '+i.name), '',...totals.map(([k,v])=>k+': '+v),'',details,(customer?'View your order: ':'Review order: ')+link,'','XERVALI'];
 const row=(label,value,bold=false)=>'<tr><td style="padding:9px 0;color:#5e665c;font-size:14px;'+(bold?'border-top:1px solid #dcded4;font-weight:bold;color:#203c2d;':'')+'">'+escape(label)+'</td><td align="right" style="padding:9px 0;font-size:'+(bold?'23':'14')+'px;color:#203c2d;'+(bold?'border-top:1px solid #dcded4;font-weight:bold;':'')+'">'+escape(value)+'</td></tr>';
 const html='<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+'</title></head><body style="margin:0;background:#f3f1eb;color:#202c23;font-family:Arial,Helvetica,sans-serif"><div style="display:none;max-height:0;overflow:hidden;opacity:0">'+escape('Order '+o.orderNumber+' · '+fmt(amount))+'</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f3f1eb"><tr><td align="center" style="padding:24px 12px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#ffffff;border:1px solid #e2ded3;border-radius:18px;overflow:hidden"><tr><td align="center" style="padding:27px 20px;background:#203c2d;color:#ffffff;border-bottom:4px solid #c4a875"><span style="font-family:Georgia,serif;font-size:28px;letter-spacing:5px">XERVALI</span></td></tr><tr><td style="padding:30px 26px"><div style="font-size:11px;letter-spacing:2px;text-transform:uppercase;color:#687a60;font-weight:bold">'+(customer?'ORDER RECEIVED':'NEW ORDER')+'</div><h1 style="font-family:Georgia,serif;font-weight:normal;font-size:32px;line-height:1.15;margin:12px 0 16px;color:#203c2d">'+escape(title)+'</h1><p style="font-size:15px;line-height:1.65;margin:0 0 20px">'+(customer?'Hello '+escape(o.user.name)+',<br>':'')+escape(intro)+'</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f4ee;border:1px solid #e0e5db;border-radius:10px"><tr><td style="padding:17px"><div style="font-size:11px;letter-spacing:1px;text-transform:uppercase;color:#64775e">Order number</div><strong style="font-size:19px;color:#203c2d">'+escape(o.orderNumber)+'</strong><p style="margin:12px 0 0;font-size:14px;line-height:1.6">Status: <strong>'+escape(o.status)+'</strong><br>Payment method: '+escape(o.paymentLabel||o.paymentMethod)+'<br>'+escape(payment)+(customer?'':'<br>Customer: '+escape(o.user.name)+'<br>'+escape(o.user.email))+'</p></td></tr></table><h2 style="font-family:Georgia,serif;font-size:21px;font-weight:normal;margin:25px 0 8px">Your order summary</h2><table role="presentation" width="100%" cellspacing="0" cellpadding="0">'+o.orderItems.map(i=>'<tr><td style="border-bottom:1px solid #e9e6dd;padding:13px 0;font-size:14px;line-height:1.5">'+escape(i.name)+'</td><td align="right" style="border-bottom:1px solid #e9e6dd;padding:13px 0;font-size:14px;white-space:nowrap">× '+escape(i.qty)+'</td></tr>').join('')+'</table><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin-top:15px">'+totals.map(([k,v],i)=>row(k,v,i===totals.length-1)).join('')+'</table><p style="font-size:13px;line-height:1.6;color:#5e665c;margin:16px 0 22px">'+escape(details)+'</p><table role="presentation" cellspacing="0" cellpadding="0" width="100%"><tr><td align="center" bgcolor="#203c2d" style="border-radius:8px"><a href="'+escape(link)+'" style="display:block;padding:15px 18px;color:#ffffff;text-decoration:none;font-size:15px;font-weight:bold">'+(customer?'View your order':'Manage order')+'</a></td></tr></table><p style="font-size:12px;line-height:1.6;color:#6c746c;margin:25px 0 0">Need assistance? Reply to this email or contact XERVALI through your account.</p></td></tr><tr><td align="center" style="padding:20px;background:#eeece4;border-top:1px solid #e0ddd2;font-family:Georgia,serif;font-size:14px;color:#39473b">XERVALI</td></tr></table><p style="font-size:11px;color:#757b72;margin:14px 0">This is a transactional email about your XERVALI order.</p></td></tr></table></body></html>';
 return {subject:(customer?'XERVALI | Order received ':'XERVALI | New order ')+o.orderNumber,text:lines.join('\n'),html};
}
function eligible(slot,t=Date.now(),resend=false){
 return !!slot&&slot.attempts<5&&(slot.status==='failed'&&t-(slot.finishedAt||0)>=60000||slot.status==='pending'||resend&&slot.status==='sent'&&t-(slot.finishedAt||0)>=60000||slot.status==='sending'&&t-(slot.startedAt||0)>=staleMs);
}
// A database claim is committed before calling the mail provider, including under
// Supabase compare-and-swap retries. Repeated checkout requests cannot resubmit
// a claimed email. Manual retries are explicit because SMTP acceptance can be ambiguous.
async function dispatch(db,cfg,orderId,request,manualKind,resend=false){
 if(!mailProvider(cfg)){if(manualKind)fail(503,'Order email is not configured.');return;}
 const claim=await db.update(d=>{
  const o=d.orders.find(x=>x._id===orderId);
  if(!o)return [];
  if(!o.orderEmails){if(manualKind&&resend)initialize(o);else {if(manualKind)fail(409,'This order predates email notifications.');return [];}}
  const selected=manualKind?[manualKind]:kinds;
  const jobs=[];
  for(const kind of selected){
   const slot=o.orderEmails[kind];
   if(!slot||(manualKind?!eligible(slot,Date.now(),resend):slot.status!=='pending')){if(manualKind)fail(409,'Email is not eligible for retry yet. Refresh the order.');continue;}
   const to=kind==='customer'?o.user.email:adminRecipient(d,cfg.ownerEmail);
   if(!to){slot.status='failed';slot.finishedAt=Date.now();continue;}
   if(slot.status==='sent')slot.generation=(slot.generation||0)+1;
   const attempt=id();Object.assign(slot,{status:'sending',attempts:slot.attempts+1,startedAt:Date.now(),attempt});
   jobs.push({kind,to,attempt,key:hash(o._id+':'+kind+(slot.generation?':'+slot.generation:'')),...message(cfg,o,kind)});
   if(manualKind&&resend){
    const job=jobs.at(-1);
    job.subject='XERVALI order summary '+o.orderNumber+(kind==='admin'?' (admin)':'');
    job.text=['XERVALI order '+o.orderNumber,'Status: '+o.status,'Total: '+new Intl.NumberFormat('en-US',{style:'currency',currency:o.paymentCurrency||'USD',currencyDisplay:'code'}).format(o.paymentAmount??o.totalPrice),'',kind==='admin'?'Open Orders in your administrator dashboard for details.':'Open My orders in your XERVALI account for the full receipt.'].join('\n');
    delete job.html;
   }
  }
  return jobs;
 });
 await Promise.all(claim.map(async j=>{
  let status='sent';
  try{await sendOrderEmail(cfg,j.to,j.subject,j.text,j.key,request,j.html,j.kind);}catch{status='failed';}
  console.info('XERVALI order email '+j.kind+' '+status+' for '+orderId);
  await db.update(d=>{const slot=d.orders.find(x=>x._id===orderId)?.orderEmails?.[j.kind];if(slot?.attempt===j.attempt){slot.status=status;slot.finishedAt=Date.now();if(status==='sent')slot.sentAt=now();delete slot.attempt;}});
 }));
}
function view(o){
 if(!o.orderEmails)return null;
 return Object.fromEntries(kinds.map(kind=>{const slot=o.orderEmails[kind];return [kind,{status:slot.status,attempts:slot.attempts,sentAt:slot.sentAt||null,canRetry:eligible(slot),canResend:eligible(slot,Date.now(),true)}];}));
}
function customerView(o){const slot=o.orderEmails?.customer;return slot?{status:slot.status,canResend:eligible(slot,Date.now(),true)}:{status:'not-sent',canResend:true};}
module.exports={initialize,dispatch,view,customerView,message,adminRecipient,eligible};
