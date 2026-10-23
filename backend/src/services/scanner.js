const n=value=>Number(value||0);
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
// Fixed ranking reference scales. Policy filters control eligibility separately.
const WATCH_REFERENCE_SCALES = Object.freeze({spreadPct:0.12,fundingAbs:0.002,source:'FIXED_COMPARABLE_SCALES'});
// Above 20M/day, more aggregate volume adds no attention priority.
const liquiditySuitability = volume => clamp(75 + 25 * (n(volume) - 5e6) / 15e6, 0, 100);
function rangeCandidate(row) {
  return row.eligible === true && require('./scalping').meanReversionEligible(row.regime) &&
    row.selector?.some(item => item.strategy === 'MEAN_REVERSION' && item.eligible === true) &&
    ['5m','15m','1h','4h'].every(tf => Number.isFinite(row.features?.[tf]?.close) && row.features[tf].close > 0 &&
      Number.isFinite(row.features[tf].atr) && row.features[tf].atr > 0) &&
    Number.isFinite(row.features['15m']?.rangeLow) && Number.isFinite(row.features['15m']?.rangeHigh) && row.features['15m'].rangeLow > 0 &&
    row.features['15m'].rangeHigh > row.features['15m'].rangeLow;
}
function universePriority(market) {
  const range = n(market.rangePct24h);
  const components = { liquidity: liquiditySuitability(market.quoteVolume) * .15,
    spread: clamp(100 * (1 - n(market.spreadPct) / WATCH_REFERENCE_SCALES.spreadPct), 0, 100) * .4,
    activity: clamp(Math.log10(1 + Math.max(0, n(market.trades))) / 5 * 100, 0, 100) * .2,
    range: clamp(range < 1 ? range * 100 : range <= 15 ? 100 : 100 - (range - 15) * 4, 15, 100) * .25 };
  return { universePriority: Number(Object.values(components).reduce((a,b)=>a+b,0).toFixed(2)), universePriorityBreakdown: components };
}
class MarketScanner{
  priority(market,features,regime,preview){
    const spread=clamp(100-n(market.spreadPct)/WATCH_REFERENCE_SCALES.spreadPct*100,0,100),liquidity=liquiditySuitability(market.quoteVolume),volatility=features['5m'].atrPct>.08&&features['5m'].atrPct<3?90:features['5m'].atrPct<5?55:15,funding=clamp(100-Math.abs(n(market.funding))/WATCH_REFERENCE_SCALES.fundingAbs*100,0,100),activity=clamp(n(features['5m'].volumeRatio)*60,0,100),clarity=n(regime.confidence),proximity=n(preview.proximity);
    const breakdown={liquidity:liquidity*.2,spread:spread*.2,volatility:volatility*.10,regimeClarity:clarity*.15,setupProximity:proximity*.3,funding:funding*.025,volumeActivity:activity*.025};
    const eventPromotion=features['15m']?.compression<=.9&&features['5m'].atrExpansionRatio>=1.2&&features['5m'].volumePaceNormalized>=1.5&&preview.selections?.some(x=>x.strategy==='BREAKOUT'&&x.eligible);
    return {eventPromotion,watchPriorityScore:Number(Object.values(breakdown).reduce((a,b)=>a+b,0).toFixed(2)),watchPriorityBreakdown:Object.fromEntries(Object.entries(breakdown).map(([k,v])=>[k,Number(v.toFixed(2))]))};
  }
  choose(rows,current,watchN,residenceMs,now=Date.now()){
    const capacity=Math.max(0,Math.min(50,Math.floor(watchN)||0));
    const byScore=[...new Map(rows.filter(row=>row.eligible!==false&&Number.isFinite(row.watchPriorityScore)).map(row=>[row.symbol,row])).values()]
      .sort((a,b)=>b.watchPriorityScore-a.watchPriorityScore||a.symbol.localeCompare(b.symbol));
    // Eligible residents keep their promised minimum residence. Ranking and
    // RANGE coverage allocate vacancies, never preempt an unexpired resident.
    const retained=byScore.filter(row=>current.has(row.symbol)&&now-current.get(row.symbol)<residenceMs).slice(0,capacity);
    const retainedSymbols=new Set(retained.map(row=>row.symbol));
    const available=byScore.filter(row=>!retainedSymbols.has(row.symbol));
    const pick=(pool,count)=>{
      if(count<=0)return [];
      const cutoff=pool[Math.min(count-1,pool.length-1)]?.watchPriorityScore||0;
      const residents=pool.filter(row=>current.has(row.symbol)&&now-current.get(row.symbol)<residenceMs&&row.watchPriorityScore>=cutoff-8);
      const fast=pool.filter(row=>row.eventPromotion&&!current.has(row.symbol)&&row.watchPriorityScore>=cutoff+4).slice(0,Math.min(2,count));
      const selected=[...fast,...residents].slice(0,count),symbols=new Set(selected.map(row=>row.symbol));
      for(const row of pool)if(selected.length<count&&!symbols.has(row.symbol)){selected.push(row);symbols.add(row.symbol);}
      return selected;
    };
    // Coverage, never fabricated regimes/setups: reserve up to 4/25 for valid MR
    // contexts. Unused capacity and any additional RANGE rows compete normally.
    const ranges=available.filter(rangeCandidate),reserved=pick(ranges,Math.max(0,Math.min(ranges.length,capacity-retained.length,Math.ceil(capacity*4/25)-retained.filter(rangeCandidate).length)));
    const symbols=new Set(reserved.map(row=>row.symbol));
    return [...retained,...reserved,...pick(available.filter(row=>!symbols.has(row.symbol)),capacity-retained.length-reserved.length)];
  }
}
module.exports=MarketScanner;
module.exports.WATCH_REFERENCE_SCALES=WATCH_REFERENCE_SCALES;
module.exports.universePriority=universePriority;
module.exports.liquiditySuitability=liquiditySuitability;
