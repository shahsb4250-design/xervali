'use strict';
const {fail,str,integer,cents}=require('./security'),{isImage}=require('./media'),Money=require('./money');
const id=()=>require('node:crypto').randomUUID();
const now=()=>new Date().toISOString();
const byId=(items,key)=>items.find(x=>x._id===key);
function couponFor(d,code,subtotal){
 if(!code)return {discount:0,coupon:null};
 const coupon=d.coupons.find(c=>c.code===str(code,'coupon',1,50).toUpperCase());
 if(!coupon||!coupon.isActive||(coupon.startsAt&&Date.parse(coupon.startsAt)>Date.now())||Date.parse(coupon.expiryDate+'T23:59:59.999Z')<Date.now()||subtotal<cents(coupon.minPurchase))fail(400,'Coupon is invalid, expired, or below its minimum purchase.');
 const val=coupon.discountType==='percentage'?Math.round(subtotal*coupon.discountValue/100):cents(coupon.discountValue);
 return {discount:Math.min(subtotal,val),coupon};
}
function quote(d,items,code,taxBps=0,shippingAddress){
 if(!Array.isArray(items)||!items.length||items.length>50)fail(400,'Add between 1 and 50 products to your bag.');
 const quantities=new Map();
 for(const item of items){if(!item||typeof item!=='object')fail(400,'Invalid order item.');const key=str(item.productId||item.product,'product ID',1,100);const qty=integer(item.qty,'quantity',1,99);const variant=item.variantId?str(item.variantId,'variant ID',1,100):'';const composite=key+'|'+variant;quantities.set(composite,(quantities.get(composite)||0)+qty);}
 const orderItems=[...quantities].map(([composite,qty])=>{const [key,variantId]=composite.split('|');
  const p=byId(d.products,key);if(!p)fail(404,'A product is no longer available.');
  const v=variantId?(p.variants||[]).find(v=>v._id===variantId):null;if((p.variants?.length&&!v)||variantId&&!v)fail(400,'Choose an available product variant.');
  if(qty>(v?v.stock:p.stock)||qty>99)fail(409,`${p.name} has insufficient stock.`);
  return {productId:key,product:key,name:p.name+(v?' — '+v.name:''),image:p.images[0],qty,price:v?v.price:p.price,...(v?{variantId:v._id}:{}),...(p.unitCost!=null?{unitCost:p.unitCost}:{})};
 });
 const subtotal=orderItems.reduce((s,i)=>s+cents(i.price)*i.qty,0);
 const {discount,coupon}=couponFor(d,code,subtotal);
 const city=(typeof shippingAddress?.city==='string'&&typeof shippingAddress?.country==='string'&&shippingAddress.country.trim().toLowerCase()==='pakistan')?(d.settings.deliveryCities||[]).find(c=>c.city.toLowerCase()===shippingAddress.city.trim().toLowerCase()):null;const delivery=Money.shipping(d.settings,subtotal/100,city),shipping=cents(delivery.shippingPrice);
 const tax=Math.round((subtotal-discount)*taxBps/10000);
 const total=subtotal-discount+shipping+tax;
 if(total>100000000)fail(400,'Order exceeds maximum checkout total. Contact the concierge.');
 return {orderItems,itemsPrice:subtotal/100,shippingPrice:shipping/100,shippingPkr:delivery.shippingPkr,taxPrice:tax/100,discountAmount:discount/100,totalPrice:total/100,currency:'USD',couponCode:coupon?.code||null};
}
function address(v){if(!v||typeof v!=='object')fail(400,'Shipping address is required.');return Object.fromEntries([['name',2,100],['address',3,200],['city',2,100],['postalCode',2,30],['country',2,100],['phone',5,40]].map(([k,min,max])=>[k,str(v[k],k,min,max)]));}
function productInput(d,v,old={}){
 const x={...old};
 const get=(k)=>Object.hasOwn(v,k)?v[k]:old[k];
 x.name=str(get('name'),'product name',2,120);
 x.category=str(get('category'),'category',1,100);
 if(!d.categories.some(c=>c.name===x.category))fail(400,'Choose an existing category.');
 x.price=cents(get('price'))/100;x.originalPrice=cents(get('originalPrice')??x.price)/100;
 if(x.originalPrice<x.price)fail(400,'Original price cannot be below sale price.');
 x.stock=integer(get('stock'),'stock',0,100000);
 x.brand=str(get('brand')||'XERVALI','brand',1,100);
 x.description=str(get('description'),'description',1,5000);
 const images=get('images')||[];
 if(!Array.isArray(images)||images.length>8)fail(400,'Invalid images.');
 x.images=images.map(i=>{const s=str(i,'image URL',1,1000);if(!isImage(s))fail(400,'Use an HTTPS image URL or local image.');return s;});
 if(!x.images.length)x.images=['/images/placeholder.webp'];
 x.isFeatured=get('isFeatured')===true;
 if(get('unitCost')!==undefined&&get('unitCost')!==null&&get('unitCost')!=='')x.unitCost=cents(get('unitCost'),'unit cost')/100;
 const variants=get('variants')||[];if(!Array.isArray(variants)||variants.length>30)fail(400,'Choose up to 30 variants.');
 x.variants=variants.map(v=>{const name=str(v.name,'variant name',1,100);const prior=(old.variants||[]).find(i=>i._id===v._id);return {_id:prior?prior._id:id(),name,stock:integer(v.stock,'variant stock',0,100000),price:cents(v.price,'variant price')/100};});
 if(new Set(x.variants.map(v=>v._id)).size!==x.variants.length||new Set(x.variants.map(v=>v.name.toLowerCase())).size!==x.variants.length)fail(400,'Variant names must be unique.');
 if(old._id&&d.orders.some(o=>['Processing','Awaiting payment','Packed','Shipped'].includes(o.status)&&o.orderItems.some(i=>i.productId===old._id&&((i.variantId&&!x.variants.some(v=>v._id===i.variantId))||(!i.variantId&&x.variants.length)))))fail(409,'An active order uses a removed variant.');
 if(x.variants.length){x.stock=x.variants.reduce((s,v)=>s+v.stock,0);if(x.stock>100000)fail(400,'Combined stock exceeds limit.');x.price=Math.min(...x.variants.map(v=>v.price));x.originalPrice=Math.max(x.price,x.originalPrice);}
 
 return {...x,_id:old._id||id(),...(!old._id?{createdAt:now()}:old.createdAt?{createdAt:old.createdAt}:{}),reviews:old.reviews||[],rating:old.rating||0,numReviews:old.numReviews||0};
}
function createOrder(d,u,body,taxBps,method,paymentConfig){
 const key=str(body.idempotencyKey,'checkout key',8,100);
 const old=d.orders.find(o=>o.user._id===u._id&&o.idempotencyKey===key);
 const fingerprint=require('./security').hash(JSON.stringify([Array.isArray(body.orderItems)?body.orderItems.map(i=>[i?.productId||i?.product,i?.qty,...(i?.variantId?[i.variantId]:[])]):null,body.couponCode||null,body.shippingAddress,method]));
 if(old){if(old.requestFingerprint!==fingerprint)fail(409,'Checkout key was already used for different order details.');return {order:old,created:false};}
 const a=address(body.shippingAddress);
 const q=quote(d,body.orderItems,body.couponCode,taxBps,a);
 if(body.expectedTotal!==undefined&&cents(body.expectedTotal)!==cents(q.totalPrice))fail(409,'Checkout total changed. Review your updated total before placing the order.');
 if(method==='Stripe'&&q.totalPrice<0.5)fail(400,'Card payment requires at least $0.50. Choose another method or contact the concierge.');
 const settlement=paymentConfig?require('./payments').payment(d.settings,paymentConfig,method,q):{};
 if(body.expectedPayment!==undefined&&body.expectedPayment!==settlement.paymentVersion)fail(409,'Payment details changed. Review checkout again.');
 if(settlement.paymentCurrency&&settlement.paymentCurrency!=='USD'&&!body.expectedPayment)fail(409,'Review the converted payment total before placing the order.');
 const order={...q,...settlement,_id:id(),orderNumber:'XV-'+id().slice(0,8).toUpperCase(),user:{_id:u._id,name:u.name,email:u.email},shippingAddress:a,idempotencyKey:key,requestFingerprint:fingerprint,paymentMethod:method,isPaid:false,paidAt:null,status:method==='Cash on delivery'?'Processing':'Awaiting payment',trackingNumber:'',createdAt:now()};
 for(const i of q.orderItems){const p=byId(d.products,i.productId);p.stock-=i.qty;if(i.variantId)p.variants.find(v=>v._id===i.variantId).stock-=i.qty;}
 d.orders.unshift(order);
 if(q.couponCode)d.coupons.find(c=>c.code===q.couponCode).usageCount++;
 d.notifications.unshift({_id:id(),type:'new_order',title:'New order',orderId:order._id,orderNumber:order.orderNumber,totalPrice:order.totalPrice,createdAt:now(),read:false});
 return {order,created:true};
}
function cancel(d,o,{allowPacked=false}={}){if(o.status==='Cancelled')return;if(o.status==='Packed'&&!allowPacked)fail(409,'Your order has been packed and can no longer be cancelled. Contact support.');if(o.isPaid||!['Processing','Awaiting payment',...(allowPacked?['Packed']:[])].includes(o.status))fail(409,'This order cannot be cancelled automatically.');for(const i of o.orderItems){const p=byId(d.products,i.productId);if(p){p.stock+=i.qty;if(i.variantId){const v=(p.variants||[]).find(v=>v._id===i.variantId);if(v)v.stock+=i.qty;}}}if(o.couponCode){const c=d.coupons.find(x=>x.code===o.couponCode);if(c)c.usageCount=Math.max(0,c.usageCount-1);}o.status='Cancelled';}
function markPaid(d,o){if(o.status==='Cancelled')fail(409,'Cancelled order requires reconciliation.');if(!o.isPaid){o.isPaid=true;o.paidAt=now();if(o.status==='Awaiting payment')o.status='Processing';const u=byId(d.users,o.user._id);if(u)u.loyaltyPoints=(u.loyaltyPoints||0)+Math.floor(o.totalPrice);}return o;}
module.exports={id,now,byId,quote,couponFor,address,productInput,createOrder,cancel,markPaid};
