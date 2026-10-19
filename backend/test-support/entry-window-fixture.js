// Independent causal compression, deliberately expensive for an edge-only SL.
// No IO. Every candle and price becomes available only at its supplied time.
require('../test/helpers');
const x=require('./scalping-fixture'),{StrategyEngine}=require('../src/services/strategies'),s=require('../src/services/scalping');
function breakout(side='LONG'){
  const policy=x.policy(),strategies=new StrategyEngine(),f=x.frames('BREAKOUT',side),long=side==='LONG',price=v=>long?v:200-v;
  Object.assign(f['5m'],{close:price(100.16),high:price(long?100.17:100.08),low:price(long?100.08:100.17),atr:.5,atrPct:.5});
  Object.assign(f['5mClosed'],{atr:.5,atrPct:.5});
  Object.assign(f['5mClosed'].local,{rangeHigh:long?100.09:102.5,rangeLow:long?97.5:99.91,swingLow:long?99.4:99.91,swingHigh:long?100.09:100.6});
  const regime=s.classify(f,policy),detected=strategies.detectDetailed('TESTUSDT',regime,f,x.market,policy,x.now);
  let original;
  const now=x.now+60001,candle={openTime:x.now,closeTime:x.now+60000,eventTime:x.now+60000,receivedAt:x.now+60000,closed:true,
    open:price(99.7),close:price(100.15),high:price(long?100.17:99.55),low:price(long?99.55:100.17),volume:30};
  f.microCandles.push(candle);for(const tf of ['5m','15m','1h','4h'])f[tf].lastUpdated=now;
  if(long)f['5m'].low=99.55;else f['5m'].high=100.45;
  f['5m'].close=price(100.15);f['5m'].lastUpdated=now-1;
  original=strategies.detectDetailed('TESTUSDT',s.classify(f,policy),f,x.market,policy,now-1).detected.find(o=>o.strategy==='BREAKOUT');
  f['5m'].close=price(100.16);f['5m'].lastUpdated=now;
  const op=strategies.detect('TESTUSDT',s.classify(f,policy),f,x.market,policy,now)[0];
  return {op:op&&structuredClone(op),f,policy,strategies,now,capital:300,original,detected,candle};
}
module.exports={breakout};
