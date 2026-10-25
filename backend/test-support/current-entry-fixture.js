// Current causal entry contract, through the real detector. No retired micro
// constructor, synthetic certificate, account, database or transport.
const assert=require('node:assert/strict'),{service,currentPolicy}=require('../test/helpers'),fx=require('./causal-fixture');
const start=Date.UTC(2026,9,9,0,1),market={...fx.market,eligible:true,filters:[{filterType:'PRICE_FILTER',tickSize:'.0001'}]};
function signal(strategy='TREND_PULLBACK',side='LONG',options={}){
 const capital=options==='SCALP'?300:Number(options.capital||1000),policy=currentPolicy({allocatedCapital:capital}),strategies=new(service('strategies').StrategyEngine)(),q=side==='LONG'?1:-1;
 let f,op,regime,now=start;
 if(strategy==='TREND_PULLBACK'){
  const x=fx.pullback(strategies,side,start,policy);({f,op,regime}=x);
 }else{
  f=fx.frames(side,start);
  if(strategy==='MEAN_REVERSION'){
   for(const tf of ['1h','4h'])Object.assign(f[tf],{ema20:100,ema50:100,ema20Slope:0});
   for(const frame of Object.values(f))frame.closedRange={low:side==='LONG'?96:88,high:side==='LONG'?112:104,knownAt:start-60000,compression:.5};
   f['5m'].close=side==='LONG'?97:103;regime=service('regime').classify(f);
   for(const [i,rsi]of [50,side==='LONG'?24:76,side==='LONG'?29:71].entries()){
    now=start+i*1000;fx.update(f,f['5m'].close,now);f['5m'].rsi=rsi;
    op=strategies.detectDetailed('TESTUSDT',regime,f,market,policy,now).opportunities.find(o=>o.strategy===strategy)||op;
   }
  }else{
   regime=service('regime').classify(f);f['5m'].volumeRatio=1.5;
   fx.update(f,side==='LONG'?98:102,start-1000);strategies.detectDetailed('TESTUSDT',regime,f,market,policy,start-1000);
   fx.update(f,side==='LONG'?104.5:95.5,start);op=strategies.detectDetailed('TESTUSDT',regime,f,market,policy,start).opportunities.find(o=>o.strategy===strategy);
  }
 }
 assert.ok(op,'actual '+strategy+' '+side+' detector must confirm');
 for(const tf of ['1h','4h'])Object.assign(f[tf],strategy==='MEAN_REVERSION'?{ema20:100,ema50:100,ema20Slope:0}:{ema20:side==='LONG'?102:98,ema50:100,ema20Slope:q*2});
 strategies.alphaPending.set('TESTUSDT:'+strategy,{raw:structuredClone(op)});
 if(options.rangeLeg){f['5m'].ema20Slope=-q*.3;f['5m'].ema20=f['5m'].close-q;f['5m'].ema50=f['5m'].close+q;}
 if(options.rollBreakout){f['5mClosed'].rangeHigh+=1;f['5mClosed'].rangeLow-=1;}
 return {op,f,policy,strategies,regime:service('regime').classify(f),now,sign:q,capital,market,options};
}
module.exports={signal,start,market};
