'use strict';
const {fail,cents}=require('./security');
// Initial indicative rates from SBP weighted average bank customer selling rates,
// 31 December 2026. Merchant-entered rates always take precedence.
const defaultRates={USD:1,PKR:276.1965,EUR:0.944366,GBP:0.787663,AED:3.6730};
const currencies=Object.keys(defaultRates);
function rates(s){return {...defaultRates,...s.rates,USD:1};}
function currency(s){return currencies.includes(s.defaultCurrency)&&rates(s)[s.defaultCurrency]>0?s.defaultCurrency:'USD';}
function round(v){return Math.round((v+Number.EPSILON)*100)/100;}
function shippingPolicy(s){return s.shippingPolicy||{feePkr:500,freeAbovePkr:null};}
function saveShipping(s,b){const feePkr=cents(b.feePkr,'delivery fee')/100;const freeAbovePkr=b.freeAbovePkr==null?null:cents(b.freeAbovePkr,'free shipping minimum')/100;if(freeAbovePkr===0)fail(400,'Free delivery minimum must be positive.');s.shippingPolicy={feePkr,freeAbovePkr};return s.shippingPolicy;}
function shipping(s,subtotal,city){
 const policy=shippingPolicy(s),r=rates(s).PKR;
 // Existing explicit per-city rates are USD ledger values, retained as overrides.
 if(city)return {shippingPrice:city.fee,shippingPkr:round(city.fee*r)};
 const pkr=policy.freeAbovePkr!=null&&subtotal*r>=policy.freeAbovePkr?0:policy.feePkr;
 return {shippingPrice:round(pkr/r),shippingPkr:pkr};
}
function amounts(s,q,code=currency(s)){
 const r=rates(s),rate=r[code];
 if(!currencies.includes(code)||!rate)fail(400,'Currency is not available.');
 const itemsPrice=round(q.itemsPrice*rate),discountAmount=round(q.discountAmount*rate),taxPrice=round(q.taxPrice*rate);
 const shippingPrice=code==='USD'?q.shippingPrice:q.shippingPkr!=null?round(q.shippingPkr*rate/r.PKR):round(q.shippingPrice*rate);
 return {itemsPrice,discountAmount,taxPrice,shippingPrice,totalPrice:round(itemsPrice-discountAmount+taxPrice+shippingPrice),currency:code};
}
module.exports={defaultRates,currencies,rates,currency,round,shippingPolicy,saveShipping,shipping,amounts};
