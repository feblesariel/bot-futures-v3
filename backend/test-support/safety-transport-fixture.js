// Real BinanceService + StopReplacement. Only persistence and HTTP are fake.
// No secret, socket, account or SQL connection can be loaded by this fixture.
const assert=require('node:assert/strict');
const {service,resetModels,row,currentPolicy}=require('../test/helpers');
function fixture(options={}){
 const cfg=require('../src/config');cfg.liveEnabled=options.enabled!==false;cfg.databaseLeaseReady=true;delete cfg.verifyDatabaseLease;
 const policy=currentPolicy(),bot=row({mode:'LIVE',state:options.state||'RUNNING',policy,environmentPolicies:service('shared-strategy-policy').initial(policy)});
 const p=row({id:7,mode:'LIVE',managedByBot:true,strategy:'BREAKOUT',symbol:'TESTUSDT',side:'LONG',status:'OPEN_PROTECTED',partialTaken:true,
  quantity:1,remainingQuantity:1,entryPrice:100,stopPrice:90,currentStop:90,thesis:{orderNamespace:'isolated'},exitState:{},exchangeSnapshot:{slOrderId:'old'}});
 const old={symbol:p.symbol,clientOrderId:'BOTV3_7_SL_original',orderId:'old',status:'NEW',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',closePosition:true,stopPrice:'90',workingType:'MARK_PRICE',algo:true};
 const orders=[row({mode:'LIVE',positionId:7,symbol:p.symbol,kind:'SL',clientOrderId:old.clientOrderId,status:'NEW'})],remote=new Map([[old.clientOrderId,old]]),trace=[],events=[],trades=[];
 let amount=1,closedQty=0,lookupFailure=options.lookupFailure;
 const matches=(o,w)=>Object.entries(w||{}).every(([k,v])=>Array.isArray(v)?v.includes(o[k]):v&&typeof v==='object'?true:o[k]===v);
 resetModels({Configuration:{findOne:async()=>bot},Position:{findByPk:async()=>p,findAll:async()=>[p]},Order:{
  findOne:async({where})=>orders.find(o=>matches(o,where)),findAll:async({where}={})=>orders.filter(o=>matches(o,where)),
  findOrCreate:async({where,defaults})=>{const found=orders.find(o=>matches(o,where));if(found)return[found,false];const o=row({...defaults,...where});orders.push(o);return[o,true];},
  update:async(values,{where})=>{for(const o of orders.filter(o=>matches(o,where)))await o.update(values);}
 }});
 const error=kind=>kind==='429'||kind==='418'?Object.assign(Error('remote restriction'),{response:{status:Number(kind),headers:{'retry-after':String(options.retryAfter??60)}}}):Object.assign(Error(kind),{code:kind==='reject'?-2021:'ETIMEDOUT'});
 const b=new(service('binance'))({binance:async()=>assert.fail('real credentials forbidden')},{add:async(...args)=>events.push(args)});
 const position=()=>amount?[{symbol:p.symbol,positionSide:'BOTH',positionAmt:String(amount)}]:[];
 const client={
  futuresPositionRisk:async()=>{trace.push('POSITION');return position();},
  futuresGetAlgoOrder:async({clientAlgoId})=>{trace.push('LOOKUP '+clientAlgoId);if(lookupFailure){const e=lookupFailure;lookupFailure=null;throw error(e);}return remote.get(clientAlgoId)||null;},
  futuresGetOrder:async({origClientOrderId})=>remote.get(origClientOrderId)||null,
  futuresOpenOrders:async()=>[...remote.values()].filter(o=>!o.algo&&o.status==='NEW'),
  futuresGetOpenAlgoOrders:async()=>[...remote.values()].filter(o=>o.algo&&o.status==='NEW'),
  futuresAllOrders:async()=>[...remote.values()].filter(o=>!o.algo),futuresUserTrades:async()=>trades,
  futuresCancelOrder:async({clientAlgoId,origClientOrderId})=>{
   const id=clientAlgoId||origClientOrderId;trace.push('CANCEL '+id);
   if(options.cancel==='unknown')throw error('timeout');
   remote.set(id,{...remote.get(id),status:'CANCELED'});
   if(options.cancel==='timeout')throw error('timeout');return remote.get(id);
  },
  futuresOrder:async params=>{
   const id=params.newClientOrderId;trace.push('POST '+params.type+' '+id);
   if(params.type==='STOP_MARKET'){
    assert.equal(remote.get(old.clientOrderId).status,'CANCELED','old stop cancellation MUST be confirmed before creating');
    assert.ok(trace.slice(0,-1).includes('LOOKUP '+old.clientOrderId));
    if(options.stop&&options.stop!=='lost')throw error(options.stop);
    const order={...old,...params,clientOrderId:id,orderId:'new',stopPrice:params.stopPrice};remote.set(id,order);
    if(options.stop==='lost')throw error('timeout');return order;
   }
   assert.equal(params.type,'MARKET');assert.equal(params.reduceOnly,true);assert.equal(params.side,'SELL');
   if(options.close==='reject'||options.close==='unknown')throw error(options.close==='reject'?'reject':'timeout');
   const qty=options.close==='partial'?.5:amount;amount-=qty;closedQty+=qty;
   const order={...params,clientOrderId:id,orderId:'close',status:amount?'PARTIALLY_FILLED':'FILLED',executedQty:String(closedQty),avgPrice:'108'};
   remote.set(id,order);trades.push({id:trades.length+1,symbol:p.symbol,orderId:'close',side:'SELL',qty:String(qty)});
   if(options.close==='lost')throw error('timeout');return order;
  }
 };
 b.get=async()=>client;b.signedTime=async()=>Date.now();b.positions=()=>b.safetyRead('futuresPositionRisk');
 b.openOrders=async()=>[...(await b.safetyRead('futuresOpenOrders',{symbol:p.symbol})),...(await b.safetyRead('futuresGetOpenAlgoOrders',{symbol:p.symbol}))];
 b.exchange=async()=>({tick:'.1',step:'.001',filters:[{filterType:'PRICE_FILTER',minPrice:'.1',maxPrice:'1000'}]});
 b.qPrice=async(_s,v)=>Number(v).toFixed(1);b.markPrice=async()=>({markPrice:String(options.mark??110)});
 b.defensiveMarkPrice=b.markPrice;
 const e=new(service('execution'))(b,{add:async(...args)=>events.push(args)}),Controller=service('stop-replacement').StopReplacement;
 const controller=new Controller(e);controller.wait=async()=>{};
 const posts=()=>trace.filter(x=>x.startsWith('POST '));
 const recover=async()=>{p.thesis=JSON.parse(JSON.stringify(p.thesis));const c=new Controller(e);c.wait=async()=>{};return c.recover(p);};
 return {p,b,e,bot,old,orders,remote,trace,events,client,controller,options,posts,recover,amount:()=>amount,
  replace:()=>e.exclusive(()=>controller.replace(p,101,'BREAK_EVEN')),
  releaseRate:()=>{for(const r of b.safetyRestrictions||[])r.until=Date.now()-1;for(const r of p.thesis.stopReplacement?.safetyRestrictions||[])r.until=Date.now()-1;},
  completeClose:()=>{const o=[...remote.values()].find(o=>o.orderId==='close');trades.push({id:trades.length+1,symbol:p.symbol,orderId:'close',side:'SELL',qty:String(amount)});closedQty+=amount;amount=0;Object.assign(o,{status:'FILLED',executedQty:String(closedQty)});}};
}
module.exports={fixture};
