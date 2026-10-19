// Pure synthetic markets; no server, credentials, sockets or persistence.
const {mergePolicy,factoryPolicy}=require('../src/services/policy'),scalp=require('../src/services/scalping');
const now=Date.UTC(2026,9,1,12),market={settlementAsset:'USDT',quoteVolume:1e8,spreadPct:.01,funding:0};
const policy=()=>mergePolicy({...factoryPolicy(),...require('../src/services/risk-profiles').presets.AGGRESSIVE,riskProfile:'AGGRESSIVE',allocatedCapital:300});
function frames(strategy='TREND_PULLBACK',side='LONG',at=now){
 const x={close:100.4,open:100,high:100.5,low:100,ema20:100,ema50:99,ema20Slope:.2,emaSeparationAtr:.5,directionalEfficiency:.6,
  atr:1,atrPct:1,rsi:58,roc5:.5,volumeRatio:1,volumeRatioRaw:1,volumePaceNormalized:1,volumePaceReliable:true,averageVolume:100,
  openTime:at-180000,lastUpdated:at,observedAt:at,relativeAtrPercentile:50,rangeHigh:103,rangeLow:97,recentLow:99.8,recentHigh:102,higherLow:false,lowerHigh:false,compression:.7,atrExpansionRatio:1.2,bodyToRange:.7,closeLocation:.8};
 const f=Object.fromEntries(['1h','4h','15m','5m','5mClosed'].map(k=>[k,{...x}]));
 const local={rangeHigh:102,rangeLow:98,swingLow:99.8,swingHigh:102,higherLow:true,lowerHigh:false,efficiency:.6,compression:.7,upperTouches:3,lowerTouches:3,impulseLongAtr:2,impulseShortAtr:2,lastCloseAt:at-180000};
 f['5mClosed'].local={...local};f['5m'].local={...local};
 if(strategy==='BREAKOUT'){f['5mClosed'].local.rangeHigh=100.1;f['5m'].local.rangeHigh=100.1;}
 if(strategy==='MEAN_REVERSION'){
  for(const k of ['5m','5mClosed','15m','1h','4h'])Object.assign(f[k],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0,directionalEfficiency:.1,rsi:28});
  f['5m'].close=98.5;Object.assign(f['5mClosed'].local,{efficiency:.1,higherLow:false,swingLow:98.1});
 }
 const microPrices=strategy==='BREAKOUT'?{open:100.1,close:100.2,high:100.25,low:100.05}:strategy==='MEAN_REVERSION'?{open:98.4,close:98.45,high:98.55,low:98.3}:{open:100,close:100.1,high:100.2,low:99.9};
 f.microCandles=Array.from({length:8},(_,i)=>({openTime:at-(10-i)*60000,closeTime:at-(9-i)*60000,eventTime:at-(9-i)*60000,receivedAt:at-(9-i)*60000,closed:true,...microPrices,volume:20}));
 f.microQuality={fresh:true};
 if(side==='SHORT'){
  for(const candle of f.microCandles){const old={...candle};Object.assign(candle,{open:200-old.open,close:200-old.close,high:200-old.low,low:200-old.high});}
  for(const k of ['1h','4h','15m','5m','5mClosed']){const a=f[k],old={...a};for(const p of ['close','open','ema20','ema50'])a[p]=200-old[p];a.high=200-old.low;a.low=200-old.high;a.ema20Slope=-old.ema20Slope;a.roc5=-old.roc5;a.rsi=100-old.rsi;
   if(a.local){const l={...a.local};Object.assign(a.local,{rangeLow:200-l.rangeHigh,rangeHigh:200-l.rangeLow,swingLow:200-l.swingHigh,swingHigh:200-l.swingLow,higherLow:l.lowerHigh,lowerHigh:l.higherLow});}}
 }
 return f;
}
function certificate(f,at=now,side='LONG',level){
 const long=side==='LONG',price=level??f['5m'].close-(long?.1:-.1),sign=long?1:-1;
 const open=price-sign*.25,close=price-sign*.05,high=long?price:open+.05,low=long?open-.05:price;
 const candle={openTime:at-120000,closeTime:at-60000,eventTime:at-59999,receivedAt:at-59990,closed:true,open,close,high,low,volume:30};
 const previous={...candle,openTime:candle.openTime-60000,closeTime:candle.openTime,eventTime:candle.openTime,receivedAt:candle.openTime,open:open-sign*.1,close:open,high:Math.max(open,open-sign*.1)+.01,low:Math.min(open,open-sign*.1)-.01};f.microCandles=f.microCandles.filter(c=>c.openTime!==previous.openTime&&c.openTime!==candle.openTime);f.microCandles.push(previous,candle);return candle;
}
function opportunity(strategy='TREND_PULLBACK',side='LONG',at=now){
 const p=policy(),f=frames(strategy,side,at),sign=side==='LONG'?1:-1,entry=f['5m'].close;
 const anchor=strategy==='MEAN_REVERSION'?(side==='LONG'?98.1:101.9):strategy==='BREAKOUT'?(side==='LONG'?100.1:99.9):(side==='LONG'?99.8:100.2);
 const stop=anchor-sign*(strategy==='MEAN_REVERSION'?.25:.6),target=strategy==='MEAN_REVERSION'?100:entry+sign*p.strategyPolicies[strategy].targetR*Math.abs(entry-stop),regime=require('../src/services/regime').classify(f,p);
 const op=require('../src/services/strategies').opportunity({symbol:'TESTUSDT',strategy,direction:side,regime,features:f,market,entry,stop,target,policy:p,now:at-180000});
 const l=f['5mClosed'].local;
 Object.assign(op,{regime:regime.name,localSetup:{model:scalp.MODEL,atr5m:1,entryPlanVersion:require('../src/services/entry-window').VERSION,invalidationLevel:anchor,rangeLow:l.rangeLow,rangeHigh:l.rangeHigh,structureSource:'CLOSED_5M_SWING'},referenceTarget:target,
  setupTrace:strategy==='TREND_PULLBACK'?{recoveryEventAt:at-180000,pullbackStartedAt:at-300000,pullbackDurationMs:120000,maxPullbackDepth:.7}:undefined,
  meanReversionEvidence:strategy==='MEAN_REVERSION'?{at:at-180000,extremePrice:entry,extremeRsi:side==='LONG'?28:72}:undefined,
  breakoutEvidence:strategy==='BREAKOUT'?{level:anchor,rangeLow:l.rangeLow,rangeHigh:l.rangeHigh,compression:l.compression}:undefined});
 op.featuresSnapshot.localSetup=op.localSetup;certificate(f,at,side);return {op,f,p,regime};
}
const portfolio=()=>({capital:300,botEquity:300,accountEquity:300,riskBasis:300,freeCapital:300,availableRisk:9,usedMargin:0,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,externalExposure:{count:0}});
const exchange={filters:[{filterType:'LOT_SIZE',stepSize:'0.0001',minQty:'0.0001',maxQty:'1000000'},{filterType:'MIN_NOTIONAL',notional:'5'}],brackets:[{notionalFloor:0,notionalCap:1000000,initialLeverage:5,maintMarginRatio:.005}]};
module.exports={now,market,policy,frames,certificate,opportunity,portfolio,exchange};
