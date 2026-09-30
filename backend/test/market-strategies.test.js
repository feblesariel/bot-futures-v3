const {test}=require('node:test');
const assert=require('node:assert/strict');
const {service}=require('./helpers');
const Market=service('market'),PullbackTrace=service('pullback-trace');
const {StrategyEngine}=service('strategies');
const {mergePolicy}=service('policy');
test('open HTF candles are excluded at the exact closing boundary',()=>{
  const rows=[{openTime:3600000},{openTime:7200000}];
  assert.deepEqual(Market.closedContextCandles(rows,'1h',7200000),[rows[0]]);
  assert.equal(Market.closedContextCandles(rows,'4h',7200000).length,0);assert.equal(Market.closedContextCandles(rows,'5m',7200000).length,2);
});
test('stale market cannot validate an otherwise valid opportunity',()=>{
  const Engine=service('engine'),engine=Object.create(Engine.prototype);
  engine.market={fresh:()=>false,timeframeFresh:()=>true};
  const result=engine.validateOpportunity({validUntil:Date.now()+60000,symbol:'TEST'},mergePolicy());assert.equal(result.status,'REJECTED_STALE');
});
test('pullback trace is bounded, intrabar replaces slots and an observation gap resets proof',()=>{
  const trace=new PullbackTrace(),f=price=>({'5m':{openTime:1000,close:price,rsi:50,roc5:0.1,volumeRatio:1,averageVolume:100},'15m':{close:price,ema20:100,atr:1,higherLow:true}});
  trace.observe('TEST','LONG',f(101),1000,true,true);
  let state=trace.observe('TEST','LONG',f(100),2000,true,false);assert.equal(state.samples.length,1);assert.equal(state.stage,'REAL_PULLBACK_OCCURRED');
  state=trace.observe('TEST','LONG',f(100.5),3000,true,true);assert.equal(state.stage,'RECOVERY_CONFIRMED');
  state=trace.observe('TEST','LONG',f(100.5),304000,true,true);assert.equal(state.pullbackStartedAt,undefined);
  for(let i=0;i<60;i++){const features=f(100);features['5m'].openTime=304000+i*300000;state=trace.observe('TEST','LONG',features,304000+i*300000,true,false);}
  assert.ok(state.samples.length<=48);
});
test('MR extreme cannot survive RANGE to incompatible regime and rearm inside zone',()=>{
  const engine=new StrategyEngine(),policy=mergePolicy(),f={'5m':{rsi:70,close:100,openTime:1000},'15m':{atr:1}};
  engine.detectDetailed('TEST',{name:'RANGE',confidence:65,volatility:'NORMAL'},f,{},policy,1000);
  f['5m'].rsi=76;engine.detectDetailed('TEST',{name:'RANGE',confidence:65,volatility:'NORMAL'},f,{},policy,2000);assert.equal(engine.context('TEST').status,'EXTREME_ARMED');
  engine.detectDetailed('TEST',{name:'UNCERTAIN',confidence:40},f,{},policy,3000);assert.equal(engine.context('TEST').status,'WAITING_RESET');
  engine.detectDetailed('TEST',{name:'RANGE',confidence:65,volatility:'NORMAL'},f,{},policy,4000);assert.equal(engine.context('TEST').status,'WAITING_RESET');
});
