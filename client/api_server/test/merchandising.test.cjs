'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),X=require('../advanced'),C=require('../commerce');
test('Real merchandising rankings ignore unpaid, refunded, cancelled and out-of-stock products; never expose shopper data',()=>{
 const now=Date.parse('2027-01-01T00:00:00Z'),p=(id,fields={})=>({_id:id,stock:4,price:10,originalPrice:10,rating:0,numReviews:0,...fields});
 const d={settings:{},products:[p('a'),p('b',{rating:5,numReviews:2,createdAt:'2026-12-31'}),p('c',{originalPrice:20,rating:4.5,numReviews:10}),p('out',{stock:0}),p('fake',{rating:5})],users:[{role:'customer',email:'private@example.test',wishlist:['c','c']}],orders:[
  {isPaid:true,paidAt:'2026-12-31',orderItems:[{productId:'a',qty:3},{productId:'out',qty:100}]},
  {isPaid:true,paidAt:'2026-10-01',orderItems:[{productId:'b',qty:6}]},
  {isPaid:false,orderItems:[{productId:'c',qty:99}]},
  {isPaid:true,refundedAt:'2026-12-31',orderItems:[{productId:'c',qty:99}]},
  {isPaid:true,status:'Cancelled',orderItems:[{productId:'c',qty:99}]}]};
 const r=X.merchandising(d,now);assert.deepEqual(r.rankings['top-selling'],['b','a']);assert.deepEqual(r.rankings.trending,['a','c']);assert.deepEqual(r.rankings.offers,['c']);assert.deepEqual(r.rankings['top-rated'],['b','c']);assert.equal(r.rankings['new-arrivals'][0],'b');assert.doesNotMatch(JSON.stringify(r),/private@example|qty|wishlist/);
 assert.deepEqual(X.merchandising({...d,orders:[],users:[]},now).rankings['top-selling'],[]);
});
test('Homepage layout writes only complete valid configuration and persists order without altering other settings',()=>{
 const d={settings:{announcement:'Keep'}};const defaults=X.homeLayout(d);const sections=[...defaults.sections].reverse().map(x=>({...x,title:x.key==='offers'?'Deals':x.title,enabled:x.key!=='top-rated',limit:3}));
 const saved=X.saveHomeLayout(d,{sections,heroOrder:['hero3','hero1','hero2']});assert.deepEqual(saved.sections,sections);assert.equal(d.settings.announcement,'Keep');
 assert.throws(()=>X.saveHomeLayout(d,{sections:[sections[0],...sections.slice(0,7)],heroOrder:['hero1','hero2','hero3']}));assert.throws(()=>X.saveHomeLayout(d,{sections,heroOrder:['hero1','hero1','hero3']}));assert.throws(()=>X.saveHomeLayout(d,{sections:sections.map(x=>({...x,limit:99})),heroOrder:['hero1','hero2','hero3']}));assert.deepEqual(X.homeLayout(d),saved);
});
test('New product creation records date and editing preserves original creation date',()=>{
 const d={products:[],categories:[{name:'Test'}],orders:[]};const data={name:'Test product',category:'Test',price:10,stock:1,description:'Test',images:[]};const first=C.productInput(d,data);assert.ok(Number.isFinite(Date.parse(first.createdAt)));const saved={...first,createdAt:'2026-01-01T00:00:00.000Z'};assert.equal(C.productInput(d,{...data,name:'Updated product'},saved).createdAt,saved.createdAt);
});
