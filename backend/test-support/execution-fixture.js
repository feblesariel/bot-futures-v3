const assert=require('node:assert/strict');
const {service,resetModels,row}=require('../test/helpers');
const {FaultInjector,FakeVenue}=require('./fault-injection');
const Execution=service('execution'),Binance=service('binance'),cfg=require('../src/config');
function executionFixture(faults=new FaultInjector()){
  cfg.liveEnabled=true;cfg.databaseLeaseReady=true;
  const venue=new FakeVenue(faults),p=row({id:1,mode:'LIVE',symbol:'TESTUSDT',managedByBot:true,strategy:'TEST',side:'LONG',remainingQuantity:100,quantity:100}),orders=[];
  resetModels({Configuration:{findOne:async()=>({mode:'LIVE',state:'RUNNING'})},Position:{findByPk:async()=>p},Order:{
    findOne:async({where})=>orders.find(o=>Object.entries(where).every(([k,v])=>o[k]===v)),
    findOrCreate:async({where,defaults})=>{faults.check('intent');const found=orders.find(o=>o.clientOrderId===where.clientOrderId);if(found)return[found,false];
      const o=row({...defaults,...where,id:orders.length+1}),update=o.update;o.update=async v=>{faults.check('ackWrite');return update.call(o,v);};orders.push(o);return[o,true];}}});
  const b=new Binance({binance:()=>assert.fail('real credentials forbidden')},{add:async()=>{}});
  b.get=async()=>({futuresOrder:params=>venue.post(params)});b.orderByClientId=async(_,id)=>venue.lookup(id);b.lookupWait=async()=>{};
  b.writeKeys={apiKey:'offline-key',apiSecret:'offline-secret'};b.signedTime=async()=>Date.now();b.entryAdmission=async()=>()=>{};
  b.dispatchEntry=async(query,_,check)=>{const client=await b.get(true);check();return client.futuresOrder(Object.fromEntries(query));};
  b.positions=()=>venue.positions();b.qQty=async(_,q)=>String(q);b.auditWrite=async()=>{};b.poll=async(_,__,id)=>venue.lookup(id);
  const e=new Execution(b,{add:async()=>{}},{send:async()=>{}});
  return {venue,p,orders,b,e};
}
module.exports={executionFixture};
