const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service,resetModels,row}=require('./helpers');
const Prices=service('commission-prices');
const {valueCommissions,valuedFillCommission,commissionPresentation}=service('commissions');
const {AccountingService,riskNet,periodKeys}=service('accounting');
const {PortfolioRiskEngine}=service('portfolio');
const Engine=service('engine'),Learning=service('learning');
const {mergePolicy}=service('policy');
const at=Date.parse('2026-09-30T17:42:45.028Z'),minute=Math.floor(at/60000)*60000;
const fill=(id=1,asset='BNB',fee='0.00000297',time=at)=>({id,orderId:100,symbol:'LITUSDT',side:'SELL',qty:'1.3',price:'3.9047',commission:fee,commissionAsset:asset,realizedPnl:'0',time});
const market=(base,quote)=>({symbol:base+quote,baseAsset:base,quoteAsset:quote,status:'TRADING',isSpotTradingAllowed:true});
function provider(markets=[market('BNB','USDT')],rates={'BNBUSDT':768.45},change={}){
 const requests=[],now=change.now||(()=>at+600000);
 const prices=new Prices({now,request:async(endpoint,args)=>{requests.push({endpoint,args});if(change.fail)throw Object.assign(Error('temporary API failure'),{code:'ETIMEDOUT'});if(endpoint.includes('exchangeInfo'))return {symbols:markets};if(change.empty)return [];const price=String(typeof rates[args.symbol]==='function'?rates[args.symbol](args.startTime):rates[args.symbol]);return [[args.startTime,price,price,price,price,'10',args.startTime+59999,'100',5,'2','20','0']];}});
 return {prices,requests,resolve:r=>prices.resolve(r)};
}

test('USDT fee in USDT settlement uses native evidence with no price provider',async()=>{
 const v=await valueCommissions([fill(1,'USDT','0.004')],'USDT',{},()=>assert.fail('no FX'));
 assert.equal(v.convertedTotal,0.004);assert.equal(v.commissions[0].nativeAmount,'0.004');assert.equal(v.commissions[0].priceTimestamp,at);
});

test('commission presentation groups actual native assets and settlement equivalents without reserves',()=>{
 const rows=[{amount:'0.00001',asset:'BNB',convertedAmount:.0076},{amount:'0.00002',asset:'BNB',convertedAmount:.0153},{amount:'0.005',asset:'USDT',convertedAmount:.005},{amount:'0',asset:'XYZ',convertedAmount:0,provisionalAmount:100}];
 const summary=commissionPresentation(rows,'USDT');
 assert.equal(summary.valuationStatus,'VALUED');assert.ok(Math.abs(summary.total-.0279)<1e-12);assert.equal(summary.assets.length,2);
 assert.equal(summary.assets[0].nativeAmount,'0.00003');assert.ok(Math.abs(summary.assets[0].settlementEquivalent-.0229)<1e-12);
 const pending=commissionPresentation([...rows,{amount:'0.00000291',asset:'BNB',convertedAmount:null,provisionalAmount:999}],'USDT');
 assert.equal(pending.total,null);assert.equal(pending.confirmedTotal,summary.total);assert.equal(pending.assets[0].pendingNativeAmount,'0.00000291');
 const valued=commissionPresentation([...rows,{amount:'0.00000291',asset:'BNB',convertedAmount:.002}],'USDT');
 assert.ok(Math.abs(valued.total-.0299)<1e-12);assert.deepEqual(commissionPresentation(rows,'USDT'),summary);
 const usdc=commissionPresentation([{nativeAmount:'0.000028',nativeAsset:'BNB',convertedAmount:.0218}],'USDC');
 assert.equal(usdc.settlementAsset,'USDC');assert.equal(usdc.total,.0218);
 const unknown=commissionPresentation([],'USDT',false);assert.equal(unknown.total,null);assert.equal(unknown.confirmedTotal,null);
});
test('BNB to USDT direct uses a completed historical 1m close with full raw evidence',async()=>{
 const p=provider(),v=await valueCommissions([fill()],'USDT',{},p.resolve);
 assert.equal(v.convertedTotal,0.00000297*768.45);assert.equal(v.commissions[0].conversionPath[0].symbol,'BNBUSDT');assert.equal(v.commissions[0].priceTimestamp,minute+59999);assert.equal(v.commissions[0].fillTimestamp,at);assert.equal(v.commissions[0].evidence.conversionPath[0].candle[4],'768.45');assert.equal(p.requests[1].args.startTime,minute);
});
test('SQL second precision reuses the identified native trade millisecond evidence for daily PnL',async()=>{
 const p=provider(),accounting=await valueCommissions([fill()],'USDT',{},p.resolve),position={settlementAsset:'USDT',thesis:{commissionAccounting:accounting}};
 const persisted={exchangeTradeId:'1',commission:'0.000002970000',commissionAsset:'BNB',executedAt:new Date(Math.floor(at/1000)*1000)};
 assert.equal(valuedFillCommission(persisted,position),accounting.convertedTotal);
 assert.equal(valuedFillCommission({...persisted,executedAt:new Date(at+1000)},position),null);
 assert.equal(valuedFillCommission({...persisted,time:at+1},position),null);
 assert.equal(valuedFillCommission({...persisted,commission:'0.000003'},position),null);
});
test('BTW real fill timestamps wait for their UTC minute, then value the Binance candle once',async()=>{
 const times=[1790804776513,1790804776513,1790804781395],fees=['0.00000235','0.00000156','0.00000391'];
 const trades=times.map((time,i)=>({...fill(i+1,'BNB',fees[i],time),symbol:'BTWUSDT'}));
 let now=1790804799569;
 const requests=[],candle=[1790804760000,'767.62000000','767.62000000','767.61000000','767.62000000','6.37000000',1790804819999,'4889.73837000',35,'6.26700000','4810.67454000','0'];
 const prices=new Prices({now:()=>now,request:async(endpoint,params)=>{requests.push({endpoint,params});return endpoint.includes('exchangeInfo')?{symbols:[market('BNB','USDT')]}:[candle];}});
 const resolve=r=>prices.resolve(r);
 const pending=await valueCommissions(trades,'USDT',{},resolve,{now});
 assert.equal(requests.filter(r=>r.endpoint.includes('klines')).length,0);
 for(const c of pending.commissions){assert.equal(c.lastErrorCode,'COMMISSION_CANDLE_NOT_CLOSED');assert.equal(c.lastPriceError.requestSent,false);assert.equal(c.lastPriceError.params.startTime,1790804760000);assert.equal(c.lastPriceError.params.endTime,1790804819999);assert.ok(c.nextRetryAt>1790804819999);}
 now=pending.commissions[0].nextRetryAt;
 const valued=await valueCommissions(trades,'USDT',pending,resolve,{now});
 assert.equal(valued.status,'VALUED');assert.equal(valued.convertedTotal,0.0060027884);assert.equal(valued.provisionalReserve,0);
 assert.equal(requests.filter(r=>r.endpoint.includes('klines')).length,1);
 assert.deepEqual(valued.feesNative,[{asset:'BNB',amount:'0.00000782'}]);
 for(const c of valued.commissions){assert.equal(c.attempts,2);assert.equal(c.priceStatus,'AVAILABLE');assert.equal(c.lastErrorCode,null);assert.equal(c.conversionRate,767.62);}
 const replay=await valueCommissions(trades,'USDT',JSON.parse(JSON.stringify(valued)),()=>assert.fail('already valued'),{now:now+60000});
 assert.deepEqual(replay,valued);
});

test('empty or malformed Spot response records range and retries without caching failure',async()=>{
 for(const response of [[],{code:-1000},[null]]){
  let good=false;
  const prices=new Prices({now:()=>at+600000,request:async(endpoint,params)=>endpoint.includes('exchangeInfo')?{symbols:[market('BNB','USDT')]}:good?[[params.startTime,'768.45','768.45','768.45','768.45','10',params.endTime,'100',5]]:response});
  const resolve=r=>prices.resolve(r),pending=await valueCommissions([fill()],'USDT',{},resolve,{now:at+600000});
  assert.equal(pending.status,'PENDING');assert.equal(pending.commissions[0].lastErrorCode,'COMMISSION_PRICE_UNAVAILABLE');assert.equal(pending.commissions[0].lastPriceError.params.symbol,'BNBUSDT');
  good=true;
  const waiting=await valueCommissions([fill()],'USDT',pending,resolve,{now:at+600001});assert.equal(waiting.status,'PENDING');
  const valued=await valueCommissions([fill()],'USDT',waiting,resolve,{now:pending.commissions[0].nextRetryAt});assert.equal(valued.status,'VALUED');assert.equal(valued.commissions[0].attempts,2);
 }
});
test('BNB to USDC direct uses the actual USDC pair',async()=>{
 const p=provider([market('BNB','USDC')],{BNBUSDC:768.1});const v=await valueCommissions([fill()],'USDC',{},p.resolve);assert.equal(v.commissions[0].conversionRate,768.1);assert.equal(v.commissions[0].targetAsset,'USDC');
});
test('bridge BNB to USDT to USDC inverts USDCUSDT without assuming parity',async()=>{
 const p=provider([market('BNB','USDT'),market('USDC','USDT')],{BNBUSDT:768.45,USDCUSDT:0.9992});
 const v=await valueCommissions([fill()],'USDC',{},p.resolve),c=v.commissions[0];assert.equal(c.conversionPath.length,2);assert.equal(c.conversionPath[1].inverse,true);assert.equal(c.conversionRate,768.45/0.9992);assert.equal(c.conversionPath[0].priceTimestamp,c.conversionPath[1].priceTimestamp);
});
test('different fill minutes get independent historical prices; saved prices ignore later market changes',async()=>{
 const p=provider(undefined,{BNBUSDT:start=>start===minute?768.45:790});
 const trades=[fill(),fill(2,'BNB','0.00000045',at+60000)];const v=await valueCommissions(trades,'USDT',{},p.resolve);
 assert.equal(v.commissions[0].conversionRate,768.45);assert.equal(v.commissions[1].conversionRate,790);
 const later=provider(undefined,{BNBUSDT:9999});const replay=await valueCommissions(trades,'USDT',v,later.resolve);assert.deepEqual(replay,v);assert.equal(later.requests.length,0);
});
test('actual LITUSDT two-fill quantities produce native 0.00000342 BNB and historical 0.002628099 USDT',async()=>{
 const p=provider(),v=await valueCommissions([fill(),{...fill(2,'BNB','0.00000045'),qty:'0.2'}],'USDT',{},p.resolve);
 assert.deepEqual(v.feesNative,[{asset:'BNB',amount:'0.00000342'}]);assert.ok(Math.abs(v.convertedTotal-0.002628099)<1e-15);assert.equal(p.requests.filter(r=>r.endpoint.includes('klines')).length,1);
});
test('mixed fill assets each value independently and never sum native units',async()=>{
 const p=provider(),v=await valueCommissions([fill(),fill(2,'USDT','0.004'),fill(3,'BNB','0.00000045')],'USDT',{},p.resolve);
 assert.deepEqual(v.feesNative,[{asset:'BNB',amount:'0.00000342'},{asset:'USDT',amount:'0.004'}]);assert.ok(Math.abs(v.convertedTotal-(0.002628099+0.004))<1e-15);
});
test('no direct or bridge market keeps a verified native asset pending',async()=>{
 const p=provider([market('BNB','ETH')]);const v=await valueCommissions([fill()],'USDC',{},p.resolve);
 assert.equal(v.status,'PENDING');assert.equal(v.convertedTotal,null);assert.equal(v.commissions[0].assetVerified,true);assert.ok(v.provisionalReserve>0);
});
test('temporary price failure persists retry backoff and reserve; later retry replaces it exactly once',async()=>{
 const bad=provider(undefined,undefined,{fail:true});const initial=await valueCommissions([fill()],'USDT',{},bad.resolve,{now:at+100000});
 assert.equal(initial.commissions[0].attempts,1);const good=provider();
 const waiting=await valueCommissions([fill()],'USDT',initial,good.resolve,{now:at+100001});assert.equal(waiting.status,'PENDING');assert.equal(good.requests.length,0);
 const valued=await valueCommissions([fill()],'USDT',waiting,good.resolve,{now:initial.commissions[0].nextRetryAt});assert.equal(valued.status,'VALUED');assert.equal(valued.provisionalReserve,0);assert.equal(valued.riskConvertedTotal,valued.convertedTotal);assert.equal(valued.commissions[0].nativeAmount,'0.00000297');
});
test('restart JSON persistence retains native pending fee, retry schedule and later valuation',async()=>{
 const bad=provider(undefined,undefined,{empty:true});const initial=await valueCommissions([fill()],'USDT',{},bad.resolve,{now:at+100000});const durable=JSON.parse(JSON.stringify(initial));
 const fresh=provider();const restored=await valueCommissions([fill()],'USDT',durable,fresh.resolve,{now:durable.commissions[0].nextRetryAt});assert.equal(restored.status,'VALUED');assert.deepEqual(restored.feesNative,initial.feesNative);
});
test('unclosed, wrong-minute, empty and zero-volume historical candles cannot become valuation',async()=>{
 const tooEarly=provider(undefined,undefined,{now:()=>at});const value=await valueCommissions([fill()],'USDT',{},tooEarly.resolve);assert.equal(value.status,'PENDING');
 for(const candle of [[],[[minute+60000,'1','1','1','1','10',minute+119999,'10',1]],[[minute,'1','1','1','1','0',minute+59999,'0',0]]]){
  const p=new Prices({now:()=>at+600000,request:async endpoint=>endpoint.includes('exchangeInfo')?{symbols:[market('BNB','USDT')]}:candle});const v=await valueCommissions([fill()],'USDT',{},r=>p.resolve(r));assert.equal(v.status,'PENDING');
 }
});
test('unknown commission asset is a safety error; temporary metadata outage cannot validate an unknown token',async()=>{
 const p=provider();await assert.rejects(valueCommissions([fill(1,'UNKNOWN')],'USDT',{},p.resolve),{code:'COMMISSION_ASSET_UNKNOWN'});
 const outage=provider(undefined,undefined,{fail:true});const v=await valueCommissions([fill(1,'XYZ')],'USDT',{},outage.resolve);assert.equal(v.status,'PENDING');assert.throws(()=>riskNet({thesis:{commissionAccounting:v}}),{code:'COMMISSION_ASSET_UNKNOWN'});
});
test('other Binance assets and USDC commissions are supported by verified historical pairs',async()=>{
 const p=provider([market('XYZ','USDT'),market('USDC','USDT')],{XYZUSDT:5,USDCUSDT:0.9992});
 const v=await valueCommissions([fill(1,'XYZ','0.002'),fill(2,'USDC','0.004')],'USDT',{},p.resolve);
 assert.equal(v.status,'VALUED');assert.equal(v.commissions[0].assetVerified,true);assert.equal(v.convertedTotal,0.002*5+0.004*0.9992);
});
test('duplicate fee evidence is idempotent and conflicting native amounts block accounting',async()=>{
 const v=await valueCommissions([fill(),fill()],'USDT');assert.equal(v.commissions.length,1);
 await assert.rejects(valueCommissions([fill(),fill(1,'BNB','0.1')],'USDT'),{code:'LIVE_ACCOUNTING_INVALID'});
 await assert.rejects(valueCommissions([fill(1,'BNB','0.1')],'USDT',v),{code:'LIVE_ACCOUNTING_INVALID'});
});
test('risk reserve includes known settled fees and pending estimates once, while exact net remains absent',async()=>{
 const v=await valueCommissions([fill(),fill(2,'USDT','0.004')],'USDT');const pending=v.commissions.find(c=>c.status==='PENDING');
 assert.equal(v.riskConvertedTotal,0.004+pending.provisionalAmount);assert.equal(riskNet({grossPnl:0,funding:0,netPnl:null,thesis:{commissionAccounting:v}}),-v.riskConvertedTotal);
 assert.equal(riskNet({grossPnl:100,funding:0,thesis:{commissionAccounting:v}}),0);
});
test('a zero foreign fee needs no price and never records a fictitious 1:1 conversion',async()=>{
 const v=await valueCommissions([fill(1,'USDC','0')],'USDT',{},()=>assert.fail('zero fee needs no quote'));assert.equal(v.convertedTotal,0);assert.equal(v.commissions[0].conversionRate,null);assert.equal(v.commissions[0].sourceType,'ZERO_COMMISSION');
});
test('contradictory financial reserve blocks rather than counting estimate and valuation twice',async()=>{
 const v=await valueCommissions([fill()],'USDT');v.riskConvertedTotal*=2;
 assert.throws(()=>riskNet({grossPnl:0,thesis:{commissionAccounting:v}}),{code:'LIVE_ACCOUNTING_INVALID'});
});

function accountingFixture(history,now=new Date(at+600000)){
 const keys=periodKeys(now),ledger=row({id:1,initialEquity:100,peakEquity:100,lastEquity:100,dailyStartEquity:100,weeklyStartEquity:100,dailyKey:keys.dailyKey,weeklyKey:keys.weeklyKey,dailyLocked:false,weeklyLocked:false});ledger.reload=async()=>ledger;
 const risk=row({baseEquity:100,peakEquity:100,state:'NORMAL'});
 resetModels({Position:{findAll:async()=>history},FinancialAccount:{findOne:async()=>({id:1}),findOrCreate:async()=>[ledger,false]},RiskState:{findOrCreate:async()=>[risk,false]},sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})}});
 const bot={mode:'LIVE',settlementAsset:'USDT',policy:mergePolicy({allocatedCapital:100,settlementAsset:'USDT'})};
 const account={accountEquity:1000,accountAvailable:900,walletBalance:1000};
 return {bot,account,now,snapshot:()=>new AccountingService().snapshot(bot,account,[],now)};
}
test('pending native fee preserves Binance balances and portfolio risk using an explicit provisional estimate',async()=>{
 const v=await valueCommissions([fill()],'USDT');const p={id:1,grossPnl:0,funding:0,netPnl:null,openedAt:new Date(at),thesis:{commissionAccounting:v}};
 const f=accountingFixture([p]),financial=await f.snapshot();assert.equal(financial.accountEquity,1000);assert.equal(financial.accountAvailable,900);assert.equal(financial.netPnl,null);assert.equal(financial.realizedPnl,null);assert.equal(financial.botEquityEstimated,true);assert.equal(financial.commissionReserve,v.provisionalReserve);assert.equal(financial.botEquity,100-v.provisionalReserve);
 const risk=await new PortfolioRiskEngine().state('LIVE',f.bot.policy,financial,[{managedByBot:true,settlementAsset:'USDT',symbol:'LITUSDT',side:'SHORT',margin:5.85,plannedRiskUsd:0.4}]);assert.equal(risk.openRisk,0.4);assert.equal(risk.ownPositionCount,1);assert.ok(risk.freeCapital>0);assert.equal(risk.state,'NORMAL');
});
test('accounting replaces provisional reserve with actual valuation without adding both costs',async()=>{
 const pending=await valueCommissions([fill()],'USDT'),p={id:1,grossPnl:0,funding:0,netPnl:null,openedAt:new Date(at),thesis:{commissionAccounting:pending}};const f=accountingFixture([p]);const first=await f.snapshot();
 const providerFixture=provider(),valued=await valueCommissions([fill()],'USDT',pending,providerFixture.resolve,{now:at+600000});p.thesis.commissionAccounting=valued;p.netPnl=-valued.convertedTotal;
 const second=await f.snapshot();assert.equal(first.netPnl,null);assert.equal(second.botEquity,100-valued.convertedTotal);assert.equal(second.commissionReserve,0);assert.equal(second.netPnl,-valued.convertedTotal);
});
test('fill uncertainty continues to block finance even if protections and native fee are known',async()=>{
 const pending=await valueCommissions([fill()],'USDT');pending.status='FILL_UNKNOWN';const f=accountingFixture([{id:1,thesis:{commissionAccounting:pending}}]);await assert.rejects(f.snapshot(),{code:'BINANCE_FILL_UNKNOWN'});
});
test('financial presentation shows Binance margin and availability while net/fees settlement remain pending',async()=>{
 const pending=await valueCommissions([fill()],'USDT');const pos={id:1,settlementAsset:'USDT',thesis:{commissionAccounting:pending}};
 const executionFill={id:1,exchangeTradeId:'1',positionId:1,orderId:7,symbol:'LITUSDT',commissionAsset:'BNB',commission:'0.00000297',realizedPnl:'0',executedAt:new Date(at),Position:pos};
 resetModels({Position:{},Fill:{findAll:async()=>[executionFill]},Order:{findAll:async()=>[{id:7,kind:'ENTRY'}]}});
 const result=await new AccountingService().presentation({mode:'LIVE',settlementAsset:'USDT'},null,[{asset:'USDT',accountEquity:1000,availableBalance:900,usedMargin:5.85}],new Date(at+60000));
 assert.equal(result.selected.marginBalance,1000);assert.equal(result.selected.availableBalance,900);assert.equal(result.selected.feesToday,null);assert.equal(result.selected.realizedTradingPnlToday,0);assert.equal(result.selected.realizedPnlToday,null);assert.equal(result.summary.totalMarginBalance,1000);assert.deepEqual(result.selected.feesNativeToday,[{asset:'BNB',amount:'0.00000297'}]);
 assert.equal(result.selected.commissionSummary.total,null);assert.equal(result.selected.commissionSummary.confirmedTotal,0);assert.equal(result.selected.commissionSummary.assets[0].pendingNativeAmount,'0.00000297');
});
test('Learning excludes incomplete net valuation even if a legacy record has netPnl zero',async()=>{
 const pending={strategy:'TREND_PULLBACK',netPnl:0,thesis:{commissionAccounting:{status:'PENDING'}}},valued={strategy:'TREND_PULLBACK',netPnl:1,thesis:{commissionAccounting:{status:'VALUED'}}};
 resetModels({Position:{findAll:async()=>[pending,valued]}});assert.deepEqual(await new Learning().closedTrades({mode:'LIVE'}, {}, ['strategy']),[valued]);
});
test('valued LIVE performance exposes gross, native fees, valued fees, funding and exact net separately',async()=>{
 const p=provider(),v=await valueCommissions([fill()],'USDT',{},p.resolve);
 resetModels({Position:{findAll:async()=>[{netPnl:1-v.convertedTotal,grossPnl:1,fees:v.convertedTotal,funding:0,thesis:{commissionAccounting:v}}]}});
 const report=await new Learning().range('LIVE',new Date(at));assert.equal(report.grossPnl,1);assert.deepEqual(report.nativeFees,v.feesNative);assert.equal(report.settlementValuedFees,v.convertedTotal);assert.deepEqual(report.pendingFees,[]);assert.equal(report.netPnl,1-v.convertedTotal);
});
test('backend LIVE preflight permits protected pending valuation with valid readiness and reserves, without any POST',async()=>{
 const cfg=require('../src/config'),before=cfg.liveEnabled;cfg.liveEnabled=true;
 try{resetModels({Position:{count:async()=>0}});const engine=Object.create(Engine.prototype);Object.assign(engine,{liveReadiness:async()=>({ready:true}),reconcileLive:async()=>{},watchRows:[],accountingWarnings:[{valuationStatus:'PENDING',exposure:'PROTECTED'}]});await engine.livePreflight(true,{marginMode:'ISOLATED',watchN:1});}finally{cfg.liveEnabled=before;}
});
test('unconfirmed protections still refuse LIVE preflight independently of fee valuation',async()=>{
 const cfg=require('../src/config'),before=cfg.liveEnabled;cfg.liveEnabled=true;
 try{resetModels({Position:{count:async()=>1}});const engine=Object.create(Engine.prototype);Object.assign(engine,{liveReadiness:async()=>({ready:true}),reconcileLive:async()=>{},watchRows:[]});await assert.rejects(engine.livePreflight(true,{marginMode:'ISOLATED'}),{code:'LIVE_RECONCILIATION_REQUIRED'});}finally{cfg.liveEnabled=before;}
});
