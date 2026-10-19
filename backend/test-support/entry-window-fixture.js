// Independent causal compression, deliberately expensive for an edge-only SL.
// No IO. Every candle and price becomes available only at its supplied time.
require('../test/helpers');
const x=require('./scalping-fixture'),{StrategyEngine}=require('../src/services/strategies'),s=require('../src/services/scalping');
function breakout(side='LONG'){
  const policy=x.policy(),strategies=new StrategyEngine(),f=x.frames('BREAKOUT',side),long=side==='LONG',price=v=>long?v:200-v;
  Object.assign(f['5m'],{close:price(100.12),high:price(long?100.13:100.08),low:price(long?100.08:100.13),atr:.15,atrPct:.15});
  Object.assign(f['5mClosed'],{atr:.15,atrPct:.15});
  Object.assign(f['5mClosed'].local,{rangeHigh:long?100.09:100.7,rangeLow:long?99.3:99.91,swingLow:long?99.9:99.91,swingHigh:long?100.09:100.1});
  const regime=s.classify(f,policy),detected=strategies.detectDetailed('TESTUSDT',regime,f,x.market,policy,x.now);
  const original=detected.detected[0];
  const now=x.now+60001,candle={openTime:x.now,closeTime:x.now+60000,eventTime:x.now+60000,receivedAt:x.now+60000,closed:true,
    open:price(100.05),close:price(100.10),high:price(long?100.11:100.03),low:price(long?100.03:100.11),volume:30};
  f.microCandles.push(candle);for(const tf of ['5m','15m','1h','4h'])f[tf].lastUpdated=now;
  const op=strategies.detect('TESTUSDT',s.classify(f,policy),f,x.market,policy,now)[0];
  return {op:op&&structuredClone(op),f,policy,strategies,now,capital:300,original,detected,candle};
}
module.exports={breakout};
