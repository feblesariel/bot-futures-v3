const {calculate}=require('./features');
// Cache only identical candle inputs and identical closed-bar membership.
// Time-dependent fields are refreshed on every call; no indicator is approximated.
class FeatureCache {
  constructor({limit=16384}={}){this.limit=limit;this.rows=new Map();this.hits=0;this.misses=0;}
  get(key,candles,durationMs,now){
    const last=candles.at(-1),boundary=Math.floor(now/durationMs),signature=[candles.length,candles[0]?.openTime,last?.openTime,last?.open,last?.high,last?.low,last?.close,last?.volume,boundary].join(':');
    let entry=this.rows.get(key);
    if(!entry||entry.candles!==candles||entry.signature!==signature){entry={candles,signature,value:calculate(candles,{now,durationMs,previousContinuationStructure:entry?.value.continuationStructure})};this.rows.set(key,entry);if(this.rows.size>this.limit)this.rows.delete(this.rows.keys().next().value);this.misses++;}else this.hits++;
    const base=entry.value,elapsedFraction=Math.max(0,Math.min(1,(now-last.openTime)/durationMs));
    return {...base,observedAt:now,elapsedFraction,candleClosed:elapsedFraction===1,volumePaceReliable:elapsedFraction===1||now-last.openTime>=60000,
      volumePaceNormalized:elapsedFraction===1?base.volumeRatio:now-last.openTime>=60000?base.volumeRatio/Math.max(elapsedFraction,.01):null};
  }
  forget(symbol){for(const key of this.rows.keys())if(key.startsWith(symbol+':'))this.rows.delete(key);}
}
module.exports=FeatureCache;
