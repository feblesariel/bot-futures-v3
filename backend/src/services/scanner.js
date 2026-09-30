const n=value=>Number(value||0);
const clamp=(v,min,max)=>Math.max(min,Math.min(max,v));
// Fixed ranking reference scales. Policy filters control eligibility separately.
const WATCH_REFERENCE_SCALES = Object.freeze({spreadPct:0.12,fundingAbs:0.002,source:'FIXED_COMPARABLE_SCALES'});
class MarketScanner{
  priority(market,features,regime,preview){
    const spread=clamp(100-n(market.spreadPct)/WATCH_REFERENCE_SCALES.spreadPct*100,0,100),liquidity=clamp(Math.log10(Math.max(1,n(market.quoteVolume)/1e6))*25,0,100),volatility=features['5m'].atrPct>.08&&features['5m'].atrPct<3?90:features['5m'].atrPct<5?55:15,funding=clamp(100-Math.abs(n(market.funding))/WATCH_REFERENCE_SCALES.fundingAbs*100,0,100),activity=clamp(n(features['5m'].volumeRatio)*60,0,100),clarity=n(regime.confidence),proximity=n(preview.proximity);
    const breakdown={liquidity:liquidity*.2,spread:spread*.15,volatility:volatility*.15,regimeClarity:clarity*.2,setupProximity:proximity*.2,funding:funding*.05,volumeActivity:activity*.05};
    return {watchPriorityScore:Number(Object.values(breakdown).reduce((a,b)=>a+b,0).toFixed(2)),watchPriorityBreakdown:Object.fromEntries(Object.entries(breakdown).map(([k,v])=>[k,Number(v.toFixed(2))]))};
  }
  choose(rows,current,watchN,residenceMs,now=Date.now()){
    const byScore=[...rows].sort((a,b)=>b.watchPriorityScore-a.watchPriorityScore||b.quoteVolume-a.quoteVolume),cutoff=byScore[Math.min(watchN-1,byScore.length-1)]?.watchPriorityScore||0;
    const residents=byScore.filter(row=>current.has(row.symbol)&&now-current.get(row.symbol)<residenceMs&&row.watchPriorityScore>=cutoff-8);
    const selected=[...residents];for(const row of byScore)if(selected.length<watchN&&!selected.some(x=>x.symbol===row.symbol))selected.push(row);
    return selected.slice(0,watchN);
  }
}
module.exports=MarketScanner;
module.exports.WATCH_REFERENCE_SCALES=WATCH_REFERENCE_SCALES;
