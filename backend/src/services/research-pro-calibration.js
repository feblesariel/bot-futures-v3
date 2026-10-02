const { normalize } = require('./features');
const replay = require('./research-portfolio');
const { metrics, applyExit } = require('./research');
const { score } = require('./scoring');
const { mergePolicy } = require('./policy');
const { maintenance } = require('./research-pro-confirmation');
const { configurationFingerprint } = require('./research-analysis');
const DAY = 86400000;
function fold(previous, candle, period) {
  const slot = Math.floor(candle.openTime / period) * period;
  return previous?.openTime === slot ? { ...previous, high: Math.max(previous.high, candle.high), low: Math.min(previous.low, candle.low), close: candle.close, volume: previous.volume + candle.volume } : { ...candle, openTime: slot };
}
// Exact repeated closed frames reuse numeric indicators. Only clock-dependent
// fields are refreshed. No incremental/approximate EMA, RSI or ATR calculation.
function featureCalculator() {
  const cache = new Map();
  const exact = require('./research-features').calculator();
  return (symbol, rows, options) => {
    const last = rows.at(-1), key = `${symbol}:${options.durationMs}:${rows.length}:${rows[0].openTime}:${last.openTime}:${last.open}:${last.high}:${last.low}:${last.close}:${last.volume}`;
    let result = cache.get(key);
    if (!result) { result = exact(symbol, rows, options); cache.set(key, result); if (cache.size > 128) cache.delete(cache.keys().next().value); }
    const fraction = Math.max(0, Math.min(1, (options.now - last.openTime) / options.durationMs)), reliable = fraction === 1 || options.now - last.openTime >= 60000;
    return { ...result, observedAt: options.now, candleClosed: fraction === 1, elapsedFraction: fraction, volumePaceReliable: reliable, volumePaceNormalized: fraction === 1 ? result.volumeRatio : reliable ? result.volumeRatio / Math.max(fraction, .01) : null };
  };
}
function describe(values) {
  const sorted = [...values].sort((a,b)=>a-b), quantile = p => { const at=(sorted.length-1)*p, lo=Math.floor(at); return sorted[lo]+(sorted[Math.ceil(at)]-sorted[lo])*(at-lo); };
  return sorted.length ? { count: sorted.length, min: sorted[0], max: sorted.at(-1), mean: sorted.reduce((a,b)=>a+b,0)/sorted.length, median: quantile(.5), p25: quantile(.25), p75: quantile(.75), p90: quantile(.9), p95: quantile(.95), buckets: [sorted.filter(x=>x<60).length, sorted.filter(x=>x>=60&&x<65).length,sorted.filter(x=>x>=65&&x<70).length,sorted.filter(x=>x>=70&&x<75).length,sorted.filter(x=>x>=75).length] } : { count:0 };
}
function regimeMapping(trainQualities) {
  // Empirical train-only ranks with fixed anchors. Monotone context utility,
  // never a win probability. No OOS outcomes participate in fitting.
  const distribution=describe(trainQualities);
  if(distribution.count<50 || distribution.p90<=distribution.p25)return null;
  return { method:'TRAIN_QUANTILE_LINEAR', points:[[0,0],[distribution.p25,50],[distribution.median,65],[distribution.p75,80],[distribution.p90,90],[100,100]], sample:distribution.count };
}
function mapQuality(quality, mapping) {
  if(!mapping)return quality;
  const points=mapping.points;
  for(let i=1;i<points.length;i++)if(quality<=points[i][0]){const [x0,y0]=points[i-1],[x1,y1]=points[i];return y0+(quality-x0)/Math.max(1e-12,x1-x0)*(y1-y0);}
  return 100;
}
function variants(mapping) {
  return [ ...[60,62.5,65,67.5,70,72.5].map(minScore=>({name:minScore===70?'BASELINE':`MIN_${minScore}`,minScore})),
    ...(mapping ? [{name:'REGIME_TRAIN_QUANTILE',mapping}] : []),
    ...[.01,.03].map(volumeReleaseFraction=>({name:`VOLUME_RELEASE_${volumeReleaseFraction}`,maintenance:{volumeReleaseFraction}})),
    ...[.01,.03].map(emaAtrBand=>({name:`EMA_ATR_${emaAtrBand}`,maintenance:{emaAtrBand}})),
    ...[.01,.03].map(rocAtrBand=>({name:`ROC_ATR_${rocAtrBand}`,maintenance:{rocAtrBand}})),
    ...[10,20].map(seconds=>({name:`PERSISTENCE_${seconds}`,seconds})) ];
}
function runBatch(datasets, baseline, candidates, from, progress=()=>{}) {
  const timeline = new Map(), shared = new Map(), compute = featureCalculator();
  for(const data of datasets)for(const bar of normalize(data.rows)){if(!timeline.has(bar.openTime))timeline.set(bar.openTime,[]);timeline.get(bar.openTime).push({symbol:data.symbol,bar,data});}
  const orderedTimeline=[...timeline].sort(([a],[b])=>a-b);
  const states=candidates.map(candidate=>{
    const strategyPolicies = candidate.seconds == null ? baseline.strategyPolicies : Object.fromEntries(Object.entries(baseline.strategyPolicies).map(([k,v])=>[k,{...v,confirmationSeconds:candidate.seconds}]));
    const costMultiplier=candidate.costMultiplier??1;
    if(!Number.isFinite(costMultiplier)||costMultiplier<1)throw Error('Invalid adverse cost multiplier');
    const costs=costMultiplier===1?{}:{paperFeePct:baseline.paperFeePct*costMultiplier,researchCostMultiplier:costMultiplier};
    const policy=mergePolicy({...baseline,...costs,minScore:candidate.minScore??baseline.minScore,strategyPolicies,researchRules:candidate.maintenance?{proMaintenance:(result,op,regime,f,policy,now,previous)=>maintenance(result,op,regime,f,policy,now,candidate.maintenance,previous)}:{}});
    const first=new Map(), best=new Map(), confirmed=new Set(), started=new Set(), lost=[], recreated=[], lastLost=new Map();
    const qualities=[], scoreByStrategy={}, components={};
    const helpers={normalize,fold,applyExit,metrics,timeline,orderedTimeline,calculate:compute,features:(symbol,time,version,build)=>{const key=`${symbol}:${time}:${version}`;if(!shared.has(key))shared.set(key,build());return shared.get(key);},
      score:(op,options)=>{
        const evaluated=score(candidate.mapping?{...op,regimeConfidence:mapQuality(op.regimeConfidence,candidate.mapping)}:op,{...options,captureSnapshot:false});
        if(!first.has(op.id)){first.set(op.id,evaluated.score);qualities.push(op.regimeConfidence);(scoreByStrategy[op.strategy]||=[]).push(evaluated.score);for(const [key,value]of Object.entries(evaluated.scoreBreakdown))if(typeof value==='number'&&!['base','finalScore'].includes(key))(components[key]||=[]).push(value);}
        best.set(op.id,Math.max(best.get(op.id)||0,evaluated.score));return evaluated;
      },observeDetection:(result,engine,before,now)=>{
        for(const {raw}of before.values())if(![...(engine.alphaPending||[])].some(([,item])=>item.raw.id===raw.id)){lost.push({strategy:raw.strategy,symbol:raw.symbol,duration:now-raw.confirmation.conditionValidSince,reason:now>=raw.validUntil?'OPPORTUNITY_TTL_REACHED':result.outcomes.find(x=>x.strategy===raw.strategy)?.reason||'Selector'});lastLost.set(`${raw.symbol}:${raw.strategy}:${raw.direction}`,now);}
        for(const op of result.detected){started.add(op.id);const prior=lastLost.get(`${op.symbol}:${op.strategy}:${op.direction}`);if(prior!=null)recreated.push(now-prior);}
        for(const op of result.opportunities){started.add(op.id);confirmed.add(op.id);}
      }};
    const exactConfig={...baseline,...costs,minScore:candidate.minScore??baseline.minScore,strategyPolicies,...(candidate.maintenance?{researchMaintenance:candidate.maintenance}:{}),...(candidate.mapping?{researchRegimeMapping:candidate.mapping}:{})};
    return {candidate,configurationFingerprint:configurationFingerprint(exactConfig),first,best,qualities,scoreByStrategy,components,started,confirmed,lost,recreated,iterator:replay.steps(datasets,policy,'AUTO',from,helpers)};
  });
  let ticks=0,done=false;
  while(!done){done=true;for(const state of states){const next=state.iterator.next();if(!next.done)done=false;else state.result=next.value;}shared.clear();if(++ticks%10000===0)progress({ticks,total:timeline.size});}
  return states.map(s=>{
    const r=s.result, group=key=>Object.fromEntries([...new Set(r.trades.map(t=>t[key]))].map(value=>[value,metrics(r.trades.filter(t=>t[key]===value),baseline.allocatedCapital)]));
    const tradeRows=r.trades.map(t=>({symbol:t.symbol,strategy:t.strategy,regime:t.regime,side:t.side,openTime:t.openTime,exitAt:t.exitAt,netPnl:t.netPnl,r:t.r,score:t.score,fees:t.fees,funding:t.funding,mfe:t.mfe,mae:t.mae,riskUsd:t.riskUsd,volatility:t.opportunity?.volatility}));
    return { name:s.candidate.name,parameters:s.candidate,configurationFingerprint:s.configurationFingerprint,metrics:r.metrics,openAtEnd:r.openAtEnd,portfolio:r.portfolio,firstScore:describe([...s.first.values()]),firstScoreValues:[...s.first.values()],bestScore:describe([...s.best.values()]),bestScoreValues:[...s.best.values()],regimeQuality:describe(s.qualities),qualityValues:s.qualities,scoresByStrategy:Object.fromEntries(Object.entries(s.scoreByStrategy).map(([k,v])=>[k,describe(v)])),components:Object.fromEntries(Object.entries(s.components).map(([k,v])=>[k,describe(v)])),signals:s.started.size,confirmed:s.confirmed.size,losses:s.lost.length,lossReasons:s.lost.reduce((out,x)=>(out[x.reason]=(out[x.reason]||0)+1,out),{}),lostDuration:describe(s.lost.map(x=>x.duration)),recreations:describe(s.recreated),byStrategy:group('strategy'),bySymbol:group('symbol'),byRegime:group('regime'),byDirection:group('side'),rejections:r.decisions.reduce((out,x)=>(out[x.status]=(out[x.status]||0)+1,out),{}),trades:tradeRows,warnings:['OHLC_1M_NOT_INTRABAR_VALIDATION','FIXED_BOOK_PROXY','CURRENT_EXCHANGE_FILTERS',...(r.metrics.trades<baseline.minimumSampleSize?['INSUFFICIENT_OUTCOMES']:[])] };
  });
}
function windows(from,to,{trainDays=85,testDays=70,count=3}={}) {
  const result=Array.from({length:count},(_,i)=>({trainFrom:from+i*testDays*DAY,trainTo:from+(i*testDays+trainDays)*DAY,testFrom:from+(i*testDays+trainDays)*DAY,testTo:from+(i*testDays+trainDays+testDays)*DAY}));
  if(result.at(-1).testTo>=to)throw Error('Dataset insufficient for independent holdout.');
  return {windows:result,holdout:{from:result.at(-1).testTo,to}};
}
module.exports={DAY,fold,featureCalculator,describe,regimeMapping,mapQuality,variants,runBatch,windows};
