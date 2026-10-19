// Offline price-path observations and conditional cash flows, NOT fills or a
// profit backtest. Contract OHLC cannot prove MARK_PRICE triggers, depth,
// sequence inside a minute, partial execution, BE replacement or trailing.
const refs=require('../src/services/structural-references');
function pathObservation(op,bars,at,horizonMinutes){
  const sign=op.direction==='LONG'?1:-1,entry=op.entryReference,risk=(entry-op.stopPrice)*sign;
  const future=bars.filter(b=>b.openTime>=at&&b.openTime<at+horizonMinutes*60000);
  let first=null,firstAt=null,mfeR=0,maeR=0;
  const reached={};
  for(const b of future){
    const favorable=(sign>0?b.high-entry:entry-b.low)/risk,adverse=(sign>0?entry-b.low:b.high-entry)/risk;
    mfeR=Math.max(mfeR,favorable);maeR=Math.max(maeR,adverse);
    for(const r of [.5,.8,1,1.5])if(favorable>=r&&reached[r]==null)reached[r]=(b.openTime-at)/1000;
    if(first)continue;
    const stop=adverse>=1,target=(sign>0?b.high>=op.referenceTarget:b.low<=op.referenceTarget);
    if(stop||target){first=stop&&target?'AMBIGUOUS_SAME_MINUTE':stop?'STOP_PRICE_FIRST':'TARGET_PRICE_FIRST';firstAt=b.openTime;}
  }
  return {first:first||'HORIZON_CENSORED',firstAt,observedMinutes:future.length,mfeR,maeR,thresholdFirstObservedSeconds:reached,
    scope:'PRICE_PATH_TO_FIXED_HORIZON_NOT_ACTUAL_POSITION_EXCURSION',executions:null,netPnl:null};
}
function referenceResponse(reference,bars,at,atr,direction){
  if(!reference)return {status:'NO_KNOWN_SIGNIFICANT_REFERENCE'};
  const sign=direction==='LONG'?1:-1,future=bars.filter(b=>b.openTime>=at).slice(0,90);
  const i=future.findIndex(b=>sign>0?b.high>=reference.price:b.low<=reference.price);
  if(i<0)return {status:future.length<90?'RIGHT_CENSORED_UNTOUCHED':'UNTOUCHED_WITHIN_90_MINUTES',reference};
  // Start AFTER the touch minute. Its unknown sequence is not guessed.
  for(const b of future.slice(i+1,i+11)){
    const continued=(sign>0?b.high-reference.price:reference.price-b.low)>=atr;
    const rejected=(sign>0?reference.price-b.low:b.high-reference.price)>=atr;
    if(continued||rejected)return {status:continued&&rejected?'AMBIGUOUS_MINUTE':continued?'CONTINUED_1_ATR':'REJECTED_1_ATR',reference,touchAt:future[i].openTime,responseAt:b.openTime};
  }
  return {status:future.slice(i+1,i+11).length<10?'RIGHT_CENSORED_AFTER_TOUCH':'NO_1_ATR_RESOLUTION_WITHIN_10_MINUTES',reference,touchAt:future[i].openTime};
}
function continuationWitness(op,local,bars,at,horizon){
  const sign=op.direction==='LONG'?1:-1,swing=sign>0?local.swingLow:local.swingHigh,terminal=pathObservation(op,bars,at,horizon).firstAt;
  const future=bars.filter(b=>b.openTime>=at&&b.openTime<at+horizon*60000&&(terminal==null||b.openTime<terminal));let progressed=false;
  for(let i=0;i<future.length;i++){
    const b=future[i],prev=future[i-1],wasProgressed=progressed;
    progressed ||= (sign>0?b.high-op.entryReference:op.entryReference-b.low)>=(op.entryReference-op.stopPrice)*sign;
    if(wasProgressed&&prev&&(b.close-b.open)*sign<0&&(prev.close-prev.open)*sign<0&&(b.close-swing)*sign<0)return {closeAt:b.openTime+60000,observedClose:b.close,swing};
  }
  return null;
}
function compare(candidate,source,policy){
  const {op,at}=candidate,fees=require('../src/services/live-fees'),f=structuredClone(op.featuresSnapshot),atr=f['5m'].atr;
  // Independently extract references for the archived control as well. Only
  // bars closed at the decision are used; response labels are evaluated later.
  for(const [tf,duration,key]of [['5m',300000,'5mClosed'],['15m',900000,'15m']])f[key].structuralReferences=refs.extract(source.data[tf],f[key].atr,at,duration);
  const objective=refs.cap(f,op.direction,op.entryReference,op.referenceTarget,at),reference=refs.nearest(f,op.direction,op.entryReference,at);
  const horizon=policy.strategyPolicies[op.strategy].maxHoldingMinutes,plans=[];
  for(const kind of ['A_CURRENT_FULL_TARGET','B_33_PERCENT_AT_0_8R_THEN_TARGET','C_FIRST_SIGNIFICANT_REFERENCE']){
    const p=structuredClone(policy),proposal=structuredClone(op);
    if(kind==='B_33_PERCENT_AT_0_8R_THEN_TARGET')Object.assign(p.strategyPolicies[op.strategy],{partialAtR:.8,partialFraction:.33});
    if(kind==='C_FIRST_SIGNIFICANT_REFERENCE'){proposal.referenceTarget=objective.price;proposal.targetCandidates=[objective.price];}
    const economics=fees.economicViability(proposal,p,{mode:'LIVE',quantity:1,fillPrice:op.entryReference,now:at});
    const e=economics.evidence,loss=-e.exitPlan?.stopScenarioNetR*e.initialRiskUsd,gain=e.expectedNetTargetProfitUsd;
    plans.push({kind,target:proposal.referenceTarget,passesUnchangedEconomics:economics.accepted,reason:economics.reason,
      favorableNetR:e.expectedNetTargetR,netOutcomes:e.netOutcomes??{estimatedNetTargetGainUsd:gain,estimatedNetStopLossUsd:loss,netGainLossRatio:gain/loss,breakEvenWinRatePct:gain>0?100*loss/(gain+loss):null},
      partialThenEntryNetR:economics.evidence.exitPlan?.partialThenEntryNetR,
      path:pathObservation(proposal,source.data['1m'],at,horizon)});
  }
  // D: observe a simple continuation-loss witness, not a new deployed exit:
  // two successive adverse minute closes after an observed +1R, with the second
  // crossing the original closed-5m swing. No hypothetical market fill is made.
  const witness=continuationWitness(op,f['5mClosed'].local,source.data['1m'],at,horizon);
  return {symbol:op.symbol,strategy:op.strategy,direction:op.direction,at,entryReference:op.entryReference,stop:op.stopPrice,target:op.referenceTarget,
    structuralObjective:objective,referenceResponse:referenceResponse(reference,source.data['1m'],at,atr,op.direction),plans,
    dynamicContinuation:{kind:'D_TWO_ADVERSE_CLOSES_THROUGH_ORIGINAL_5M_SWING_AFTER_1R',witness,fill:null,expectancy:null},
    funding:null,executions:null,analysisOnly:true,limitations:['CONTRACT_OHLC_NOT_MARK_TRIGGER','NO_DEPTH_OR_FILLS','NO_INTRABAR_SEQUENCE','NO_BE_TRAILING_OR_PARTIAL_EXECUTION_REPLAY','FIXED_HORIZON_EXCURSIONS_NOT_TRADE_MFE_MAE']};
}
function referencePopulation(source){
  if(!(source.end>source.start)||source.end-source.start>86400000||source.data['1m'].length>1500)throw Error('BOUNDED_ONE_DAY_REFERENCE_STUDY_REQUIRED');
  const {calculate}=require('../src/services/features'),seen=new Set(),responses={};
  for(let at=source.start+301000;at<=source.end;at+=300000)for(const [tf,duration]of [['5m',300000],['15m',900000]]){
    const closed=source.data[tf].filter(b=>b.openTime+duration<=at).slice(-120);if(closed.length<60)continue;
    const f=calculate(closed,{now:at,durationMs:duration});
    for(const reference of f.structuralReferences||refs.extract(closed,f.atr,at,duration)){
      const direction=reference.side==='RESISTANCE'?'LONG':'SHORT',sign=direction==='LONG'?1:-1,key=[tf,reference.side,reference.price,reference.pivotAt].join(':');
      if(seen.has(key)||(reference.price-f.close)*sign<=0)continue;seen.add(key);
      const response=referenceResponse(reference,source.data['1m'],at,f.atr,direction);responses[response.status]=(responses[response.status]||0)+1;
    }
  }
  return {symbol:source.symbol,day:source.day,levels:seen.size,responses,scope:'CORRELATED_REFERENCE_OBSERVATIONS_NOT_TRADES_OR_PREDICTIVE_PROBABILITIES'};
}
module.exports={pathObservation,referenceResponse,continuationWitness,compare,referencePopulation};
if(require.main===module){
  const fs=require('node:fs'),[file,archive]=process.argv.slice(2);
  async function run(){
    if(!file||fs.statSync(file).size>4*1024*1024)throw Error('Use exit-scenario-study.cjs <one-day-public-candles.json> [archived-services-directory]');
    const source=JSON.parse(fs.readFileSync(file));
    if(!(source.end>source.start)||source.end-source.start>86400000||Object.values(source.data).some(b=>!Array.isArray(b)||b.length>1500))throw Error('BOUNDED_ONE_DAY_REFERENCE_STUDY_REQUIRED');
    const harness=require('./public-market-validation.cjs');if(archive)harness.baseline(archive);
    const studies=[],seen=new Set();let omitted=0;
    const result=await harness.replay(file,{onAdmissionCandidate:c=>{
      if(seen.has(c.op.id))return;seen.add(c.op.id);if(studies.length>=128){omitted++;return;}
      studies.push(compare(c,source,require('../src/services/policy').factoryPolicy()));
    }});
    return {replay:result,studies,omittedByBound:omitted,referencePopulation:referencePopulation(source)};
  }
  run().then(result=>console.log(JSON.stringify(result))).catch(e=>{console.error(e.message);process.exitCode=1;});
}
