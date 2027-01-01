'use strict';
const {fail,str,hash}=require('./security');
const Money=require('./money'),{currencies,currency}=Money;
const basic=[['Cash on delivery','cod'],['Stripe','stripe'],['Bank transfer','manual'],['Easypaisa (manual)','manual'],['JazzCash (manual)','manual']];

function methods(s,cfg){
 const configured=s.paymentOptions;
 const records=configured||basic.map(([id,kind])=>({id,kind,label:id,enabled:kind!=='manual'||!!s.transferInstructions,instructions:kind==='manual'?s.transferInstructions||'':''}));
 return records.map(p=>({...p,available:p.kind==='cod'?!!cfg.cod:p.kind==='stripe'?!!cfg.stripeReady:!!p.instructions}));
}
function saveMethod(s,b,cfg){
 const records=methods(s,cfg).map(({available,...p})=>p);
 const key=b.id||'manual-'+require('node:crypto').randomUUID();
 const existing=records.find(p=>p.id===key);
 if(b.id&&!existing)fail(404,'Payment method not found.');
 if(!existing&&records.length>=25)fail(400,'At most 25 payment methods are supported.');
 const label=str(b.label,'payment name',2,70),instructions=str(b.instructions||'','customer payment details',0,1500);
 if(typeof b.enabled!=='boolean')fail(400,'Invalid payment status.');
 const kind=existing?.kind||'manual';
 if(b.enabled&&kind==='manual'&&!instructions)fail(400,'Provide customer payment instructions before enabling.');
 if(records.some(p=>p.id!==key&&p.label.toLowerCase()===label.toLowerCase()))fail(400,'Payment names must be unique.');
 const result={id:key,kind,label,instructions,enabled:b.enabled};
 if(existing)records[records.indexOf(existing)]=result;else records.push(result);
 s.paymentOptions=records;return result;
}
function publicMethods(s,cfg){return methods(s,cfg).filter(p=>p.enabled&&p.available).map(({available,enabled,...p})=>p);}
function payment(s,cfg,method,total){
 const p=publicMethods(s,cfg).find(p=>p.id===method);
 if(!p)fail(400,'Selected payment method is unavailable.');
 const code=p.kind==='stripe'?'USD':currency(s),rate=Money.rates(s)[code];
 const q=typeof total==='object'?Money.amounts(s,total,code):null,base=typeof total==='object'?total.totalPrice:total;
 const amount=q?q.totalPrice:Money.round(base*rate);
 if(!Number.isSafeInteger(Math.round(amount*100))||(base>0&&amount<=0))fail(400,'Invalid converted payment amount.');
 const snapshot={paymentKind:p.kind,paymentLabel:p.label,paymentInstructions:p.instructions,paymentCurrency:code,paymentRate:rate,paymentAmount:amount,...(q?{paymentBreakdown:q}:{})};
 return {...snapshot,paymentVersion:hash(JSON.stringify(snapshot))};
}
module.exports={currencies,currency,methods,saveMethod,publicMethods,payment};
