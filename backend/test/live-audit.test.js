const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service}=require('./helpers');
const Binance=service('binance');
const {normalizeOrder}=require('../src/services/binance');
const {validatePolicyPayload,category}=service('policy-context');
const {mergePolicy}=service('policy');
const {liveFeeEstimate,breakEvenBuffer}=service('live-fees');

const exchangeInfo={symbols:[{symbol:'SOLUSDC',status:'TRADING',contractType:'PERPETUAL',quoteAsset:'USDC',marginAsset:'USDC',pricePrecision:2,quantityPrecision:2,filters:[
  {filterType:'PRICE_FILTER',minPrice:'0.01',maxPrice:'100000',tickSize:'0.01'},
  {filterType:'LOT_SIZE',minQty:'0.01',maxQty:'1000',stepSize:'0.01'},
  {filterType:'MARKET_LOT_SIZE',minQty:'0.1',maxQty:'100',stepSize:'0.1'},
  {filterType:'MIN_NOTIONAL',notional:'5'},
]}]};

test('LIVE exchange constraints come from MARKET_LOT_SIZE and Binance settlement metadata',async()=>{
  const b=new Binance({},{});b.read=async()=>exchangeInfo;
  const e=await b.exchange('SOLUSDC');assert.equal(e.step,'0.1');assert.equal(e.minQty,0.1);assert.equal(e.marginAsset,'USDC');
  assert.equal(await b.qQty('SOLUSDC',0.39),'0.3');assert.equal(await b.qPrice('SOLUSDC',122.264),'122.26');
  await assert.rejects(b.validate('SOLUSDC',0.05,120),{code:'EXCHANGE_FILTER'});
  await assert.rejects(b.validate('SOLUSDC',0.2,20),{code:'EXCHANGE_FILTER'});
  await assert.rejects(b.validate('SOLUSDC',0.21,120),{code:'EXCHANGE_FILTER'});
  await b.validate('SOLUSDC',0.3,120);
});

test('untradable, nonperpetual and wrong settlement symbols cannot pass LIVE exchange preflight',async()=>{
  for(const change of [{status:'BREAK'},{contractType:'CURRENT_QUARTER'},{marginAsset:'USDT'}]){
    const b=new Binance({},{});b.read=async()=>({symbols:[{...exchangeInfo.symbols[0],...change}]});
    await assert.rejects(b.exchange('SOLUSDC'),{code:'INVALID_SYMBOL'});
  }
});

test('policy classification rejects PAPER simulation edits in LIVE and Binance-derived overrides',()=>{
  const policy=mergePolicy({});
  assert.equal(category('paperFeePct'),'PAPER_ONLY');assert.equal(category('liveFeeEstimatePct'),'LIVE_ONLY');
  assert.equal(category('riskProfile'),'SHARED');assert.equal(category('tickSize'),'LIVE_API_DERIVED');
  assert.throws(()=>validatePolicyPayload({policy:{paperFeePct:.1}},policy,'LIVE'),{code:'POLICY_MODE_MISMATCH'});
  assert.throws(()=>validatePolicyPayload({policy:{liveFeeEstimatePct:.2}},policy,'PAPER'),{code:'POLICY_MODE_MISMATCH'});
  assert.throws(()=>validatePolicyPayload({policy:{commissionAsset:'BNB'}},policy,'LIVE'),{code:'POLICY_FIELD_READ_ONLY'});
  assert.throws(()=>validatePolicyPayload({policy:{unknownKnob:1}},policy,'LIVE'),{code:'UNKNOWN_POLICY_FIELD'});
  validatePolicyPayload({policy:{riskProfile:'CONSERVATIVE',liveFeeEstimatePct:.08}},policy,'LIVE');
});

test('LIVE future fee estimate is explicit and does not use PAPER fee',()=>{
  const rate=liveFeeEstimate({takerCommissionRate:'0.0004'},.06,0);
  assert.equal(rate.ratePct,.06);assert.equal(rate.binanceTakerRatePct,.04);assert.equal(rate.source,'BINANCE_COMMISSION_RATE_WITH_V3_FLOOR');
  const p={entryPrice:100,quantity:1,remainingQuantity:1,entryFee:null,policySnapshot:{paperFeePct:5},thesis:{liveFeeEstimate:rate}};
  assert.equal(breakEvenBuffer(p),.12);
  assert.equal(liveFeeEstimate(null,.08).source,'V3_CONSERVATIVE_FALLBACK');
});

test('funding pagination retains distinct transactions at an identical boundary timestamp',async()=>{
  const b=new Binance({},{}),first=Array.from({length:1000},(_,i)=>({tranId:i+1,time:i<999?1000:2000,asset:'USDC',income:'0.1'}));
  let calls=0;b.read=async(method,args)=>{assert.equal(method,'futuresIncome');calls++;return calls===1?first:[first[999],{tranId:1001,time:2000,asset:'USDC',income:'0.2'}];};
  const rows=await b.income({symbol:'SOLUSDC',startTime:1000});assert.equal(rows.length,1001);assert.equal(calls,2);
});

test('funding pagination fails closed when Binance cannot advance beyond a full timestamp page',async()=>{
  const b=new Binance({},{}),page=Array.from({length:1000},(_,i)=>({tranId:i+1,time:1000,asset:'USDC',income:'0.1'}));
  b.read=async()=>page;
  await assert.rejects(b.income({symbol:'SOLUSDC',startTime:1000}),{code:'INCOME_INCOMPLETE'});
});

test('USD-M algo response keeps algoId/clientAlgoId distinct from ordinary order ids',()=>{
  const item=normalizeOrder({algoId:2000001477720082,clientAlgoId:'BOTV3_5_SL',orderType:'STOP_MARKET',algoStatus:'NEW',triggerPrice:'122.26',closePosition:true,positionSide:'BOTH'},true);
  assert.equal(item.orderId,'2000001477720082');assert.equal(item.clientOrderId,'BOTV3_5_SL');assert.equal(item.stopPrice,'122.26');assert.equal(item.status,'NEW');assert.equal(item.algo,true);
});
test('incident replay: account-wide clientAlgoId cannot return an expired LIT order for PUMP',async()=>{
 const b=new Binance({},{});b.read=async()=>({algoId:'2000001478449951',clientAlgoId:'BOTV3_1_SL',symbol:'LITUSDT',algoStatus:'EXPIRED'});
 await assert.rejects(b.orderByClientId('PUMPUSDT','BOTV3_1_SL',true),{code:'BINANCE_ORDER_IDENTITY_MISMATCH',responseSymbol:'LITUSDT'});
 const {orderClientId,protectiveOrders}=service('live-orders');
 const p={id:1,thesis:{orderNamespace:'first-position'}};
 const id=orderClientId(p,'SL');assert.ok(id.length<=36);assert.equal(orderClientId(p,'SL'),id);assert.notEqual(orderClientId({...p,thesis:{orderNamespace:'after-db-reset'}},'SL'),id);
 assert.equal(protectiveOrders({symbol:'PUMPUSDT',positionAmt:'6484'},[{symbol:'PUMPUSDT',side:'SELL',closePosition:true,stopPrice:0.005789,type:'STOP_MARKET',status:'EXPIRED'}],{managedByBot:false}).stop,null);
});

test('signed read resynchronizes one timestamp error and pauses on rate limit',async()=>{
  const b=new Binance({},{});let calls=0,sync=0;
  b.get=async()=>({futuresAccountInfo:async()=>{calls++;if(calls===1)throw Object.assign(Error('timestamp'),{code:-1021});return {canTrade:true};}});
  b.syncTime=async()=>{sync++;};
  assert.equal((await b.account()).canTrade,true);assert.equal(sync,1);assert.equal(calls,2);
  const limited=new Binance({},{});limited.get=async()=>({futuresAccountInfo:async()=>{throw Object.assign(Error('rate limit'),{code:-1003,status:429});}});
  await assert.rejects(limited.account(),{code:'BINANCE_RATE_LIMIT'});assert.ok(limited.cooldownUntil>Date.now());
});

test('entry preflight refuses any existing exposure, including an external position',async()=>{
  const b=new Binance({},{});b.positions=async()=>[{symbol:'SOLUSDC',positionAmt:'0.4',positionSide:'BOTH'}];
  await assert.rejects(b.assertPositionExposure({id:5,symbol:'SOLUSDC'},'ENTRY'),{code:'EXTERNAL_POSITION_CONFLICT'});
});

test('margin/leverage configuration does not write when Binance already matches',async()=>{
  const b=new Binance({},{}),writes=[];
  b.assertTrading=async()=>{};b.positions=async()=>[{symbol:'SOLUSDC',positionAmt:'0',positionSide:'BOTH',marginType:'isolated',leverage:'1'}];
  b.get=async()=>({futuresMarginType:async()=>writes.push('margin'),futuresLeverage:async()=>writes.push('leverage')});
  await b.configure('SOLUSDC',{marginMode:'ISOLATED',leverage:1},{symbol:'SOLUSDC'});assert.deepEqual(writes,[]);
  b.positions=async()=>[{symbol:'SOLUSDC',positionAmt:'0.1',positionSide:'BOTH',marginType:'isolated',leverage:'1'}];
  await assert.rejects(b.configure('SOLUSDC',{marginMode:'ISOLATED',leverage:2},{symbol:'SOLUSDC'}),{code:'EXTERNAL_POSITION_CONFLICT'});
  assert.deepEqual(writes,[]);
});
