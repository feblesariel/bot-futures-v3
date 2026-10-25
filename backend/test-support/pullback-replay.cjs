// Offline observations only. No HTTP, account, configuration or DB loading.
const {service,currentPolicy}=require('../test/helpers');
const {StrategyEngine}=service('strategies'),fees=service('live-fees'),score=service('scoring').score;
class FrozenBaseline extends StrategyEngine {
  trendPullback(...args) {
    const r=super.trendPullback(...args);
    // Reproduce the old freeze on the FIRST unfinanceable bounce. Cost rules,
    // target/stop construction and causal observations are otherwise identical.
    return r.candidate?{...r,opportunity:r.candidate}:r;
  }
}
function replay(observations,{baseline=false,policy=currentPolicy()}={}) {
  const engine=new (baseline?FrozenBaseline:StrategyEngine)(),rows=[],seen=new Set();
  let previous=-Infinity;
  for(const point of observations){
    const {at,symbol,features,market,regime}=point;
    if(!Number.isFinite(at)||at<previous)throw Error('Replay observations must be chronological');
    previous=at;
    if(['5m','15m','1h','4h'].some(tf=>!Number.isFinite(features?.[tf]?.lastUpdated)||features[tf].lastUpdated>at))throw Error('Missing or future observation');
    const r=engine.detectDetailed(symbol,regime,structuredClone(features),market,policy,at);
    for(const op of r.opportunities.filter(o=>o.strategy==='TREND_PULLBACK')){
      if(seen.has(op.id))continue;seen.add(op.id);
      const econ=fees.economicViability(op,policy,{mode:market.mode||'PAPER',now:at});
      rows.push({symbol,at,side:op.direction,entry:op.entryReference,stop:op.stopPrice,target:op.referenceTarget,
        path:op.setupEvidence.confirmationPath||'CLASSIC',geometry:op.expectedRR,economic: econ.accepted,
        ratio:econ.evidence.netOutcomes?.netGainLossRatio??null,score:score(op,{policy,economicResult:econ}).score,
        sensitivity:econ.evidence.netOutcomes?.sensitivity??[],reason:econ.reason||null});
    }
  }
  return {observations:observations.length,episodes:rows.length,financeable:rows.filter(r=>r.economic).length,rows};
}
module.exports={replay,FrozenBaseline};
if(require.main===module){
  const fs=require('node:fs'),z=require('node:zlib'),crypto=require('node:crypto'),file=process.argv[2];
  if(!file)throw Error('Usage: node backend/test-support/pullback-replay.cjs snapshot.json.gz');
  const buf=z.gunzipSync(fs.readFileSync(file)),s=JSON.parse(buf),points=[],seen=new Set();let incomplete=0;
  // WATCHING score inputs preserve contemporaneous market cost observations.
  // Terminal row fields can have later values and are deliberately not reused.
  for(const d of s.Decisions||[]){
    if(d.strategy!=='TREND_PULLBACK'||d.status!=='WATCHING')continue;
    const input=d.proposal?.scoreSnapshot?.input,f=d.features,at=f?.['5m']?.lastUpdated;
    if(!input||![at,input.spreadPct,input.funding,input.quoteVolume].every(Number.isFinite)){incomplete++;continue;}
    const key=d.symbol+':'+at;if(seen.has(key))continue;seen.add(key);
    if(['5m','15m','1h','4h'].some(tf=>!Number.isFinite(f[tf]?.lastUpdated)||f[tf].lastUpdated>at)){incomplete++;continue;}
    points.push({at,symbol:d.symbol,features:f,regime:{name:d.regime,confidence:input.regimeConfidence,volatility:'NORMAL'},
      market:{mode:'PAPER',symbol:d.symbol,eligible:true,settlementAsset:'USDT',spreadPct:input.spreadPct,funding:input.funding,
        quoteVolume:input.quoteVolume,filters:f.exchangeFilters||[]}});
  }
  points.sort((a,b)=>a.at-b.at||a.symbol.localeCompare(b.symbol));
  const summary=r=>({...r,rows:undefined});
  console.log(JSON.stringify({snapshotSha256:crypto.createHash('sha256').update(buf).digest('hex'),
    archivedPullbackOpportunities:s.Opportunities.filter(o=>o.strategy==='TREND_PULLBACK').length,
    retainedObservations:points.length,incomplete,
    before:summary(replay(points,{baseline:true})),after:summary(replay(points)),
    limits:['Sparse recorded opportunity observations only; no inferred missing prices, candles, legs, depth or fills.',
      'Current shared strategy rules on both branches; original executed version remains separate.',
      'NORMAL is used only as descriptive volatility metadata; current HTF checks still use recorded frames.',
      'No historical performance or new executable entries can be inferred from missing intrabar coverage.']},null,2));
}
