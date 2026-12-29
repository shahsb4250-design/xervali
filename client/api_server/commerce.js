'use strict';
const {fail,str,integer,cents}=require('./security');
const id=()=>require('node:crypto').randomUUID();
const now=()=>new Date().toISOString();
const byId=(items,key)=>items.find(x=>x._id===key);
function couponFor(d,code,subtotal){
 if(!code)return {discount:0,coupon:null};
 const coupon=d.coupons.find(c=>c.code===str(code,'coupon',1,50).toUpperCase());
 if(!coupon||!coupon.isActive||Date.parse(coupon.expiryDate+'T23:59:59.999Z')<Date.now()||subtotal<cents(coupon.minPurchase))fail(400,'Coupon is invalid, expired, or below its minimum purchase.');
 const val=coupon.discountType==='percentage'?Math.round(subtotal*coupon.discountValue/100):cents(coupon.discountValue);
 return {discount:Math.min(subtotal,val),coupon};
}
function quote(d,items,code,taxBps=0){
 if(!Array.isArray(items)||!items.length||items.length>50)fail(400,'Add between 1 and 50 products to your bag.');
 const quantities=new Map();
 for(const item of items){if(!item||typeof item!=='object')fail(400,'Invalid order item.');const key=str(item.productId||item.product,'product ID',1,100);const qty=integer(item.qty,'quantity',1,99);quantities.set(key,(quantities.get(key)||0)+qty);}
 const orderItems=[...quantities].map(([key,qty])=>{
  const p=byId(d.products,key);if(!p)fail(404,'A product is no longer available.');
  if(qty>p.stock||qty>99)fail(409,`${p.name} has insufficient stock.`);
  return {productId:key,product:key,name:p.name,image:p.images[0],qty,price:p.price};
 });
 const subtotal=orderItems.reduce((s,i)=>s+cents(i.price)*i.qty,0);
 const {discount,coupon}=couponFor(d,code,subtotal);
 const shipping=subtotal>=50000?0:1500;
 const tax=Math.round((subtotal-discount)*taxBps/10000);
 const total=subtotal-discount+shipping+tax;
 if(total>100000000)fail(400,'Order exceeds maximum checkout total. Contact the concierge.');
 return {orderItems,itemsPrice:subtotal/100,shippingPrice:shipping/100,taxPrice:tax/100,discountAmount:discount/100,totalPrice:total/100,currency:'USD',couponCode:coupon?.code||null};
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
 x.images=images.map(i=>{const s=str(i,'image URL',1,1000);if(!/^\/images\/[a-zA-Z0-9_.-]+$/.test(s)&&!/^https:\/\/[a-zA-Z0-9.-]+(?::\d+)?\//.test(s))fail(400,'Use an HTTPS image URL or local image.');return s;});
 if(!x.images.length)x.images=['/images/placeholder.webp'];
 x.isFeatured=get('isFeatured')===true;
 return {...x,_id:old._id||id(),reviews:old.reviews||[],rating:old.rating||0,numReviews:old.numReviews||0};
}
function createOrder(d,u,body,taxBps,method){
 const key=str(body.idempotencyKey,'checkout key',8,100);
 const old=d.orders.find(o=>o.user._id===u._id&&o.idempotencyKey===key);
 const fingerprint=require('./security').hash(JSON.stringify([Array.isArray(body.orderItems)?body.orderItems.map(i=>[i?.productId||i?.product,i?.qty]):null,body.couponCode||null,body.shippingAddress,method]));
 if(old){if(old.requestFingerprint!==fingerprint)fail(409,'Checkout key was already used for different order details.');return {order:old,created:false};}
 const q=quote(d,body.orderItems,body.couponCode,taxBps);
 const a=address(body.shippingAddress);
 if(method==='Stripe'&&q.totalPrice<0.5)fail(400,'Card payment requires at least $0.50. Choose another method or contact the concierge.');
 const order={...q,_id:id(),orderNumber:'XV-'+id().slice(0,8).toUpperCase(),user:{_id:u._id,name:u.name,email:u.email},shippingAddress:a,idempotencyKey:key,requestFingerprint:fingerprint,paymentMethod:method,isPaid:false,paidAt:null,status:method==='Stripe'?'Awaiting payment':'Processing',trackingNumber:'',createdAt:now()};
 for(const i of q.orderItems)byId(d.products,i.productId).stock-=i.qty;
 d.orders.unshift(order);
 if(q.couponCode)d.coupons.find(c=>c.code===q.couponCode).usageCount++;
 d.notifications.unshift({_id:id(),type:'new_order',title:'New order',orderId:order._id,orderNumber:order.orderNumber,totalPrice:order.totalPrice,createdAt:now(),read:false});
 return {order,created:true};
}
function cancel(d,o){if(o.status==='Cancelled')return;if(o.isPaid||!['Processing','Awaiting payment'].includes(o.status))fail(409,'This order cannot be cancelled automatically.');for(const i of o.orderItems){const p=byId(d.products,i.productId);if(p)p.stock+=i.qty;}if(o.couponCode){const c=d.coupons.find(x=>x.code===o.couponCode);if(c)c.usageCount=Math.max(0,c.usageCount-1);}o.status='Cancelled';}
function markPaid(d,o){if(o.status==='Cancelled')fail(409,'Cancelled order requires reconciliation.');if(!o.isPaid){o.isPaid=true;o.paidAt=now();if(o.status==='Awaiting payment')o.status='Processing';const u=byId(d.users,o.user._id);if(u)u.loyaltyPoints=(u.loyaltyPoints||0)+Math.floor(o.totalPrice);}return o;}
module.exports={id,now,byId,quote,couponFor,address,productInput,createOrder,cancel,markPaid};
