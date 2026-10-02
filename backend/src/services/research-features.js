// Exact bounded-window indicators for offline repeated forming candles.
// The production FeatureEngine is unchanged. Prefixes use the same library;
// one final observation applies its EMA/Wilder recurrence without advancing
// the cached prefix. Numeric parity is required before Research uses this.
const {EMA,ATR}=require('technicalindicators');
const {normalize,mean}=require('./features');
const last=xs=>xs.at(-1)||0;
function calculator(){
  const cache=new Map();
  return (symbol,raw,{now,durationMs})=>{
    const candles=normalize(raw).filter(c=>c.openTime<=now);
    if(candles.length<60)throw Error('Se requieren al menos 60 velas por timeframe.');
    const current=candles.at(-1),prefix=candles.slice(0,-1),tail=prefix.at(-1),key=`${symbol}:${durationMs}:${prefix.length}:${prefix[0].openTime}:${tail.openTime}:${tail.high}:${tail.low}:${tail.close}:${tail.volume}`;
    let p=cache.get(key);
    if(!p){
      const closes=prefix.map(c=>c.close),atr=ATR.calculate({high:prefix.map(c=>c.high),low:prefix.map(c=>c.low),close:closes,period:14}),ema20=EMA.calculate({values:closes,period:20}),ema50=EMA.calculate({values:closes,period:50});
      let gainSum=0,lossSum=0,gainAverage,lossAverage;
      for(let i=1;i<closes.length;i++){const change=closes[i]-closes[i-1],gain=Math.max(0,change),loss=Math.max(0,-change);if(gain>0)gainSum+=gain;if(loss>0)lossSum+=loss;if(i>=14){gainAverage=gainAverage===undefined?gainSum/14:(gainAverage*13+gain)/14;lossAverage=lossAverage===undefined?lossSum/14:(lossAverage*13+loss)/14;}}
      p={closes,atr,ema20,ema50,gainAverage,lossAverage};cache.set(key,p);if(cache.size>128)cache.delete(cache.keys().next().value);
    }
    const close=current.close,closes=[...p.closes,close],ema20=(close-last(p.ema20))*(2/21)+last(p.ema20),ema50=(close-last(p.ema50))*(2/51)+last(p.ema50),tr=Math.max(current.high-current.low,Math.abs(current.high-tail.close),Math.abs(current.low-tail.close)),currentAtr=(tr-last(p.atr))*(1/14)+last(p.atr),atr=[...p.atr,currentAtr];
    const change=close-tail.close,gain=(p.gainAverage*13+Math.max(0,change))/14,loss=(p.lossAverage*13+Math.max(0,-change))/14,rsi=loss===0?100:gain===0?0:parseFloat((100-100/(1+gain/loss)).toFixed(2));
    const range=candles.slice(-21,-1),ranges=range.map(c=>c.high-c.low),last61=candles.slice(-61),volumes=candles.map(c=>c.volume),averageVolume=mean(volumes.slice(-21,-1)),ratio=current.volume/Math.max(1,averageVolume),atrHistory=atr.slice(-60).map(x=>x/close);
    const referenceAtr=mean(atr.slice(-21,-1)),relativeATR=currentAtr/close,history=atr.map((v,i)=>v/candles[candles.length-atr.length+i].close).slice(-60),recent=candles.slice(-21),travel=recent.slice(1).reduce((sum,c,i)=>sum+Math.abs(c.close-recent[i].close),0),fraction=Math.max(0,Math.min(1,(now-current.openTime)/durationMs)),reliable=fraction===1||now-current.openTime>=60000,candleRange=current.high-current.low,candleBody=Math.abs(close-current.open);
    return {close,ema20,ema50,ema20Slope:p.ema20.length+1>4?(ema20/p.ema20.at(-4)-1)*100:0,rsi,atr:currentAtr,atrPct:currentAtr/close*100,atrExpansionRatio:currentAtr/Math.max(1e-12,referenceAtr),atrPercentile:atrHistory.length?Math.round(100*atrHistory.filter(x=>x<=currentAtr/close).length/atrHistory.length):50,roc5:(close/closes.at(-6)-1)*100,volume:current.volume,averageVolume,volumeRatio:ratio,rangeHigh:Math.max(...range.map(c=>c.high)),rangeLow:Math.min(...range.map(c=>c.low)),recentHigh:Math.max(...candles.slice(-6,-1).map(c=>c.high)),recentLow:Math.min(...candles.slice(-6,-1).map(c=>c.low)),compression:mean(ranges.slice(-5))/Math.max(.00000001,mean(ranges.slice(0,15))),higherLow:Math.min(...candles.slice(-6,-1).map(c=>c.low))>Math.min(...candles.slice(-11,-6).map(c=>c.low)),lowerHigh:Math.max(...candles.slice(-6,-1).map(c=>c.high))<Math.max(...candles.slice(-11,-6).map(c=>c.high)),returns:last61.slice(1).map((c,i)=>({time:c.openTime,value:Math.log(c.close/last61[i].close)})),openTime:current.openTime,featureVersion:'3.1-compatible',observedAt:now,candleDurationMs:durationMs,candleClosed:fraction===1,open:current.open,high:current.high,low:current.low,volumeRatioRaw:ratio,elapsedFraction:fraction,volumePaceReliable:reliable,volumePaceNormalized:fraction===1?ratio:reliable?ratio/Math.max(fraction,.01):null,referenceAtr,currentAtr,relativeATR,relativeAtrPercentile:history.length?100*history.filter(v=>v<=relativeATR).length/history.length:50,emaSeparationAtr:Math.abs(ema20-ema50)/Math.max(currentAtr,1e-12),directionalEfficiency:travel?Math.abs(close-recent[0].close)/travel:0,candleRange,candleBody,bodyToRange:candleRange?candleBody/candleRange:0,closeLocation:candleRange?(close-current.low)/candleRange:.5};
  };
}
module.exports={calculator};
