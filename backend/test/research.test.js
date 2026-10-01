const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service}=require('./helpers');
const {ResearchService,applyExit,simulatePortfolio,walkForwardPortfolio}=service('research');
const {mergePolicy}=service('policy');
const {StrategyEngine}=service('strategies');
const LegacyRsi=service('legacy-rsi');
const {paperExecutionPrice}=service('paper-costs');
const {configurationFingerprint,promotionEvidence,scoreBucket,scannerRecall}=service('research-analysis');
function position(){return {symbol:'TESTUSDT',side:'LONG',strategy:'MEAN_REVERSION',entry:100,initialStop:98,currentStop:98,target:104,quantity:1,remaining:1,riskUsd:2,high:100,low:100,fees:0,gross:0,net:0,funding:0,lastFunding:0,openTime:0,fee:0,costContext:{quoteVolume:1e9,spreadPct:0,volatility:0},exitEvents:[]};}
const zeroCosts=mergePolicy({paperFeePct:0,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0});
test('gap stop uses adverse open; stop wins ambiguous OHLC and ignores later high',()=>{
  const p=position(),events=applyExit(p,{openTime:60000,open:97,low:96,high:106,close:100},zeroCosts,[]);
  assert.equal(events[0].reason,'STOP_LOSS');assert.equal(events[0].exit,97);assert.equal(p.high,100);assert.equal(p.remaining,0);
});
test('partial changes remaining quantity; BE and trailing only improve stop',()=>{
  const p=position(),policy=mergePolicy({paperFeePct:0,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0}),features={'15m':{atr:0.1},'5m':{atrPct:0.1}};
  let events=applyExit(p,{openTime:60000,open:101,low:100.5,high:102.1,close:102},policy,[],features);
  assert.equal(events.length,1);assert.equal(events[0].qty,0.5);assert.equal(p.remaining,0.5);assert.equal(p.currentStop,100);assert.equal(p.partial,true);
  p.target=200;
  applyExit(p,{openTime:120000,open:102,low:101,high:105,close:104},policy,[],features);
  assert.equal(p.currentStop,104.8);const improved=p.currentStop;
  events=applyExit(p,{openTime:180000,open:105,low:104.9,high:105,close:105},policy,[],features);
  assert.equal(events.length,0);assert.ok(p.currentStop>=improved);assert.equal(p.remaining,0.5);
});
test('historical cooldown uses event clock, expiry and restart require zone reset',()=>{
  const s=new LegacyRsi(),then=Date.UTC(2020,0,1),until=then+1800000;
  s.setCooldown(until,then);assert.equal(s.status,'COOLDOWN');assert.equal(s.cooldownUntil,until);
  const policy=mergePolicy().strategyPolicies.MEAN_REVERSION,c={...policy,allowLong:true,allowShort:true,maxExtremeTimeMs:policy.extremeValidityMinutes*60000};
  assert.equal(s.evaluate({symbol:'TEST',rsi:80},c,then+60000).action,'NONE');
  s.evaluate({symbol:'TEST',rsi:80},c,until);assert.equal(s.status,'WAITING_RESET');
  s.evaluate({symbol:'TEST',rsi:70},c,until+1);s.evaluate({symbol:'TEST',rsi:76},c,until+2);assert.equal(s.status,'EXTREME_ARMED');
  s.evaluate({symbol:'TEST',rsi:76},c,until+2+c.maxExtremeTimeMs);assert.equal(s.status,'EXTREME_EXPIRED_WAITING_RESET');
  s.reset();s.evaluate({symbol:'TEST',rsi:76},c,until+9999999);assert.equal(s.status,'WAITING_RESET');
});
test('cost stress scales actual adverse entry and exit, including adaptive terms',()=>{
  const policy=mergePolicy(),context={spreadPct:0.1,quoteVolume:1e7,volatility:3};
  for(const kind of ['ENTRY','EXIT']){
    const base=paperExecutionPrice(100,'LONG',policy,context,kind),stress=paperExecutionPrice(100,'LONG',policy,{...context,costMultiplier:2},kind);
    assert.equal(stress.slippagePct,base.slippagePct*2);assert.ok(kind==='ENTRY'?stress.price>base.price:stress.price<base.price);
  }
  assert.equal(paperExecutionPrice(100,'LONG',{...policy,paperAdaptiveSlippageMaxPct:0},context).adaptivePct,0);
});
test('overlapping OOS is rejected before simulation',()=>{
  assert.throws(()=>walkForwardPortfolio([{symbol:'TEST',rows:[{openTime:1000}]}],mergePolicy(),'AUTO',{stepDays:5,testDays:10}),/step >= test/);
});
// Synthetic OHLC tests mechanics only. They are neither a profitable strategy
// fixture nor evidence that PAPER, DB or Binance works.
function dataset(symbol,from,count){return {symbol,rows:Array.from({length:count},(_,i)=>({openTime:from+i*60000,open:100,high:100.1,low:99.9,close:100,volume:100})),funding:[]};}
test('shared timeline is invariant to dataset order and future prices cannot size an earlier trade',()=>{
  const start=Date.UTC(2020,0,1),entryAt=start+(10*1440+10)*60000,count=10*1440+40;
  const data=[dataset('AAAUSDT',start,count),dataset('BBBUSDT',start,count)];
  const original=StrategyEngine.prototype.detect;
  StrategyEngine.prototype.detect=function(symbol,regime,f,market,policy,now){return now===entryAt?[{symbol,strategy:'TREND_PULLBACK',direction:'LONG',entryReference:100,stopPrice:98,invalidationPrice:98,targetCandidates:[104.4],expectedRR:2.2,featuresSnapshot:f,score:90,regimeConfidence:95,setupQuality:100,structureQuality:100,momentumQuality:100,volatilitySuitability:100,liquidity:1e9,liquidityQuality:100,spreadPct:0.02,funding:0,volatility:1,validUntil:now+300000}]:[];};
  try{
    const policy=mergePolicy({allocatedCapital:10000,maxOpenPositions:1}),first=simulatePortfolio(data,policy,'AUTO',entryAt);
    const reversed=simulatePortfolio([...data].reverse(),policy,'AUTO',entryAt);
    const executed=x=>x.decisions.filter(d=>d.status==='EXECUTED');
    assert.equal(executed(first).length,1);assert.equal(first.openAtEnd,1);assert.deepEqual(executed(first),executed(reversed));
    const future=data.map(d=>({...d,rows:d.rows.map(r=>r.openTime>=entryAt+60000?{...r,open:200,high:201,low:199,close:200}:r)}));
    const changed=simulatePortfolio(future,policy,'AUTO',entryAt);
    assert.equal(executed(first)[0].plan.quantity,executed(changed)[0].plan.quantity);
    assert.equal(executed(first)[0].plan.sizing.riskBasis,10000);
  }finally{StrategyEngine.prototype.detect=original;}
});
test('score buckets and missing scanner panel cannot manufacture recall',()=>{
  assert.deepEqual([70,74,75,79,80,85,90].map(scoreBucket),['70–74','70–74','75–79','75–79','80–84','85–89','90+']);
  assert.equal(scannerRecall(null).status,'INSUFFICIENT_DATA');
  assert.equal(scannerRecall({observations:[{complete:true}]}).status,'INSUFFICIENT_DATA');
  const result=scannerRecall({observations:[{timestamp:1000,complete:true,eligibleCount:50,rows:Array.from({length:50},(_,i)=>({symbol:'TEST'+i,quoteVolume:1000-i,analysisMs:1,relevantSetups:i===49?1:0}))}]});
  assert.equal(result.rows[0].missed,1);assert.equal(result.rows[2].recall,1);
});
test('funding pagination retains all events when a time range exceeds 1000 rows',async()=>{
  const calls=[],research=new ResearchService({async fundingHistory(symbol,start,end){calls.push({symbol,start,end});return start===1000?Array.from({length:1000},(_,i)=>({fundingTime:1000+i,fundingRate:.0001})):Array.from({length:3},(_,i)=>({fundingTime:2000+i,fundingRate:.0002}));}});
  const rows=await research.funding('TESTUSDT',1000,3000);
  assert.equal(rows.length,1003);assert.equal(rows.at(-1).fundingTime,2002);assert.deepEqual(calls.map(x=>x.start),[1000,2000]);assert.ok(calls.every(x=>x.end===2999));
});
test('promotion requires matching evaluated config and OOS, never IS count/version label alone',()=>{
  const policy=mergePolicy(),challenger={version:'c1',minScore:70,strategyPolicies:policy.strategyPolicies,scoringWeights:{}},evaluated={...policy,settlementAsset:'USDT',scoringWeights:{}};
  const isOnly={mode:'PAPER',settlementAsset:'USDT',parameters:{options:{configVersion:'c1'}},metrics:{trades:500}};
  assert.equal(promotionEvidence([isOnly],challenger,policy,'PAPER','USDT').eligible,false);
  const run={...isOnly,id:1,parameters:{configurationFingerprint:configurationFingerprint(evaluated),options:{configVersion:'c1',evaluationKind:'CHALLENGER'}},metrics:{sharedWalkForward:{aggregateOos:{trades:60},windows:[{},{},{}],warnings:[]}}};
  assert.equal(promotionEvidence([run],challenger,policy,'PAPER','USDT').eligible,true);
  assert.equal(promotionEvidence([run],{...challenger,minScore:75},policy,'PAPER','USDT').eligible,false);
});
test('paired V3/V3.1 comparison uses shared inputs, explicit stress and no automatic winner or activation',()=>{
 const {compareVersions}=service('research'),p=mergePolicy({settlementAsset:'USDC'}),data=[dataset('TESTUSDC',Date.UTC(2025,0,1),100)];
 const original=structuredClone({p,data}),r=compareVersions(data,p,'AUTO',data[0].rows[0].openTime,data[0].rows.at(-1).openTime);
 assert.deepEqual(r.rows.map(x=>[x.strategyEngineVersion,x.costMultiplier]),[['3',1],['3',1.5],['3',2],['3.1',1],['3.1',1.5],['3.1',2]]);
 assert.equal(r.automaticWinner,false);assert.equal(r.automaticActivation,false);assert.equal(r.capital,p.allocatedCapital);assert.equal(r.settlementAsset,'USDC');
 assert.ok(r.rows.every(x=>x.warnings.includes('Muestra insuficiente.')));assert.deepEqual({p,data},original);
 assert.equal(r.dataFingerprint,compareVersions(data,p,'AUTO',r.from,r.to).dataFingerprint);
});
test('V3.1 factor isolation changes only its named factor, never production or risk limits',()=>{
 const {researchSensitivity}=service('research'),p=mergePolicy({strategyEngineVersion:'3.1'}),data=[dataset('TESTUSDT',Date.UTC(2025,0,1),100)];
 const families=['TP_REAL_PULLBACK','TP_STRUCTURE','TP_CONFIRMATION','TP_VOLUME','BREAKOUT_COMPRESSION','BREAKOUT_EXPANSION','BREAKOUT_VOLUME','BREAKOUT_CANDLE','REGIME_STRENGTH','RELATIVE_ATR','DYNAMIC_SCORE','RUNNER','TIME_STOP','LEARNING_CONFIDENCE'];
 const r=researchSensitivity(data,p,'AUTO',data[0].rows[0].openTime,data[0].rows.at(-1).openTime,families);
 for(const family of families)assert.ok(r.rows.some(x=>x.name===family||x.name.startsWith(family+':')),family);
 assert.equal(r.productionChanged,false);assert.equal(r.automaticPromotion,false);assert.equal(r.method,'ONE_FACTOR_AT_A_TIME');
 assert.ok(r.rows.every(x=>!('maxRiskPerTradePct' in x.parameters)&&!('maxLeverage' in x.parameters)));
});
test('Research Alpha runner keeps distant safety target and gates trailing behind partial plus protection',()=>{
 const p=position();p.strategy='BREAKOUT';p.target=116;p.policySnapshot=mergePolicy({strategyEngineVersion:'3.1',paperFeePct:0,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0,strategyPolicies:{BREAKOUT:{exitMode:'PARTIAL_RUNNER',trailingAtr:1}}});
 applyExit(p,{openTime:60000,open:101,low:100.5,high:102.1,close:102},p.policySnapshot,[],{'15m':{atr:.5}});
 assert.equal(p.partial,true);assert.equal(p.currentStop,100);assert.equal(p.target,116);
 const events=applyExit(p,{openTime:120000,open:104,low:103,high:105,close:105},p.policySnapshot,[],{'15m':{atr:.5}});
 assert.equal(events.length,0);assert.ok(Math.abs(p.remaining-.67)<1e-12);assert.equal(p.currentStop,104.5);assert.equal(p.excursion.maxMfeR,2.5);
});
