const {currentPolicy}=require('../test/helpers');
const at=Date.UTC(2026,9,20,12),market={settlementAsset:'USDT',quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.01,funding:0,filters:[{filterType:'PRICE_FILTER',tickSize:'.0001'}]};
function frames(side='LONG',now=at){
 const m={close:103.6,open:102,high:104,low:101,ema20:103,ema50:100,ema20Slope:.3,atr:2,atrPct:2,roc5:1,rsi:60,volumeRatio:.75,elapsedFraction:.5,openTime:now-150000,observedAt:now,lastUpdated:now,averageVolume:100,rangeHigh:108,rangeLow:96,recentLow:101,recentHigh:108,higherLow:true,lowerHigh:false,compression:.5,atrExpansionRatio:1.3,referenceAtr:1.5,candleRange:3,closeLocation:.85,closedRange:{high:104,low:96,knownAt:now-60000,compression:.5}};
 const f=Object.fromEntries(['5m','15m','1h','4h','5mClosed'].map(tf=>[tf,structuredClone(m)]));
 Object.assign(f['15m'],{close:104,ema20:104});
 if(side==='SHORT')for(const x of Object.values(f)){
  for(const k of ['close','open','ema20','ema50','rangeHigh','rangeLow','recentHigh','recentLow'])x[k]=200-x[k];
  [x.rangeHigh,x.rangeLow]=[x.rangeLow,x.rangeHigh];[x.recentHigh,x.recentLow]=[x.recentLow,x.recentHigh];[x.high,x.low]=[200-x.low,200-x.high];
  x.roc5*=-1;x.ema20Slope*=-1;x.rsi=100-x.rsi;[x.higherLow,x.lowerHigh]=[x.lowerHigh,x.higherLow];x.closeLocation=1-x.closeLocation;
  x.closedRange={...x.closedRange,high:200-x.closedRange.low,low:200-x.closedRange.high};
 }
 return f;
}
function update(f,price,now){f['5m'].close=price;for(const x of Object.values(f)){x.lastUpdated=now;x.observedAt=now;}}
function pullback(engine,side='LONG',now=at,policy=currentPolicy(),symbol='TESTUSDT'){
 const f=frames(side,now),regime={name:side==='LONG'?'TREND_UP':'TREND_DOWN',confidence:90,volatility:'NORMAL'},q=side==='LONG'?1:-1;
 let result;
 for(const [price,ms]of [[108,-2000],[102.4,-1000],[103.6,0]]){update(f,q>0?price:200-price,now+ms);result=engine.detectDetailed(symbol,regime,f,market,policy,now+ms);}
 return {f,regime,op:result.opportunities.find(o=>o.strategy==='TREND_PULLBACK'),result};
}
module.exports={at,market,frames,update,pullback};
