// Research variants only. Neither function is imported by production services.
// No credentials, persistence, orders or automatic policy adoption.
function relativeRangeRegime(f,p,regime){
  if(regime.volatility!=='HIGH_VOLATILITY'||p.useRelativeAtr===false)return regime;
  const m=f['5m'],l=f['5mClosed']?.local,s=f['15m'],h=f['1h'],four=f['4h'],range=s?.closedRange,at=m?.lastUpdated;
  const values=[m?.atrPct,h?.atrPct,m?.relativeAtrPercentile,h?.relativeAtrPercentile,m?.atrExpansionRatio,
    l?.efficiency,l?.upperTouches,l?.lowerTouches,s?.directionalEfficiency,s?.ema20Slope,h?.directionalEfficiency,h?.ema20Slope,
    four?.ema20Slope,four?.emaSeparationAtr,four?.directionalEfficiency,range?.lastCloseAt,at];
  if(!values.every(Number.isFinite)||Math.max(m.atrPct,h.atrPct)>=5||Math.max(m.relativeAtrPercentile,h.relativeAtrPercentile)<85)return regime;
  const dangerous=Math.abs(four.ema20Slope)>=.25&&four.emaSeparationAtr>=.4&&four.directionalEfficiency>=.35;
  const valid=range.valid&&range.lastCloseAt<=at&&range.lastCloseAt>at-900000&&l.upperTouches>=2&&l.lowerTouches>=2&&
    l.efficiency<=.3&&s.directionalEfficiency<=.3&&Math.abs(s.ema20Slope)<.15&&h.directionalEfficiency<.35&&Math.abs(h.ema20Slope)<.2&&
    m.atrExpansionRatio<=1.25&&!dangerous;
  return valid?{...regime,rangeContext:{...regime.rangeContext,valid:true,quality:regime.rangeContext?.quality??regime.confidence,source:'RESEARCH_CORROBORATED_RELATIVE_ATR_ONLY'},
    relativeRangeException:{eligible:true,at,rangeClosedAt:range.lastCloseAt,scope:'RESEARCH_ONLY_NOT_ENTRY_AUTHORIZATION'}}:regime;
}
function continuation(state,position,rules,r,excursion,f,now){
  const filled=Date.parse(position.thesis?.entryFilledAt||position.openedAt),m=f?.['5m'],sign=position.side==='LONG'?1:-1;
  const output=(phase,reason=null,extra={})=>({state:{...state,phase,lastAt:now,...extra},reason});
  if(!Number.isFinite(filled)||now<filled||!Number.isFinite(r))return {state:state||{},reason:null};
  if(!state)state={phase:'INITIAL',lastAt:now,coverage:now-filled<=5000};
  if(now-state.lastAt>60000||now<state.lastAt)state={phase:'INITIAL',lastAt:now,coverage:false};
  if(!state.coverage||!m||!Number.isFinite(m.lastUpdated)||now-m.lastUpdated>60000||now<m.lastUpdated)return output('UNVERIFIED');
  if(state.phase==='INITIAL'&&r>=.5)state={...state,phase:'FAVORABLE',favorableAt:now,peakR:r};
  if(!state.favorableAt)return output('INITIAL');
  state={...state,peakR:Math.max(state.peakR,r)};
  const op=position.thesis.opportunity,level=op.strategy==='BREAKOUT'?op.breakoutEvidence?.level:op.microEntry?.triggerPrice;
  const candles=(f.microCandles||[]).filter(c=>c.closed===true&&c.openTime>=state.favorableAt&&c.closeTime===c.openTime+60000&&
    c.closeTime<=now&&c.eventTime>=c.closeTime&&c.eventTime<=now&&c.receivedAt>=c.closeTime&&c.receivedAt<=now&&now-c.receivedAt<=120000).slice(-2);
  const unit=Math.abs(Number(position.entryPrice)-Number(position.stopPrice));
  const fee=Number(position.policySnapshot?.paperFeePct??.045),slip=Number(position.policySnapshot?.paperSlippagePct??.02)+Number(position.policySnapshot?.paperAdaptiveSlippageMaxPct??.12);
  const estimatedExitCostR=Number(m.close)*(fee+slip)/100/unit;
  const deteriorated=Number.isFinite(level)&&(m.close-level)*sign<0&&(m.close-m.ema20)*sign<0&&m.roc5*sign<0&&
    state.peakR-r>=.5&&r<=.15;
  if(!deteriorated)return output('FAVORABLE');
  const confirmed=candles.length===2&&candles[1].openTime===candles[0].openTime+60000&&
    candles.every(c=>(c.close-level)*sign<0&&(c.close-c.open)*sign<0)&&
    Number.isFinite(estimatedExitCostR)&&1+r>estimatedExitCostR;
  return output(confirmed?'DEFENSIVE_CLOSE':'DETERIORATING',confirmed?'RESEARCH_CONTINUATION_LOST':null,{level,estimatedExitCostR});
}
function observer(){const states=new Map();return(position,...args)=>{
  if(states.size>=128&&!states.has(position.id))throw Error('RESEARCH_CONTINUATION_BOUND');
  const result=continuation(states.get(position.id),position,...args);states.set(position.id,result.state);return result;
};}
function continuationPath(op,data,at,horizonMinutes){
  // Observe prices only. No execution, MARK_PRICE trigger or intrabar ordering
  // can be established from these contract-minute bars.
  const {calculate}=require('../src/services/features'),sign=op.direction==='LONG'?1:-1,unit=Math.abs(op.entryReference-op.stopPrice);
  const position={id:1,side:op.direction,entryPrice:op.entryReference,stopPrice:op.stopPrice,openedAt:new Date(at).toISOString(),
    thesis:{entryFilledAt:new Date(at).toISOString(),opportunity:op}};
  const bars=data['1m'];
  let state,terminal=null,witness=null,mfeR=0,maeR=0;
  const path=bars.filter(b=>b.openTime>=at&&b.openTime<at+horizonMinutes*60000),history=[];
  for(const b of path){
    const stop=(sign>0?b.low<=op.stopPrice:b.high>=op.stopPrice),target=(sign>0?b.high>=op.referenceTarget:b.low<=op.referenceTarget);
    // Do not attribute later prices to an already terminated counterfactual.
    // The terminal minute has unknown intrabar order: its excursions are not
    // an executable MFE/MAE or a causal closed-minute defensive signal.
    if(stop||target){terminal={at:b.openTime,kind:stop&&target?'AMBIGUOUS_SAME_MINUTE':stop?'STOP_PRICE_FIRST':'TARGET_PRICE_FIRST'};break;}
    const r=(b.close-op.entryReference)*sign/unit;
    mfeR=Math.max(mfeR,(sign>0?b.high-op.entryReference:op.entryReference-b.low)/unit);
    maeR=Math.max(maeR,(sign>0?op.entryReference-b.low:b.high-op.entryReference)/unit);
    const now=b.openTime+60000;history.push({...b,closeTime:now,eventTime:now,receivedAt:now,closed:true});
    state ||= {phase:'INITIAL',lastAt:b.openTime,coverage:true}; // study starts at the first fully post-decision minute
    const openTime=Math.floor(b.openTime/300000)*300000,known=bars.filter(c=>c.openTime>=openTime&&c.openTime+60000<=now);
    const closed=data['5m'].filter(c=>c.openTime+300000<=now).slice(-120);
    const partial=known.length&&openTime+300000>now?{openTime,open:known[0].open,high:Math.max(...known.map(c=>c.high)),low:Math.min(...known.map(c=>c.low)),close:b.close,volume:known.reduce((s,c)=>s+c.volume,0)}:null;
    const observed=calculate([...closed,...(partial?[partial]:[])],{now,durationMs:300000});
    const f={'5m':{...observed,lastUpdated:now},microCandles:history.slice(-3)};
    const result=continuation(state,position,{},r,{maxMfeR:mfeR},f,now);state=result.state;
    if(!witness&&result.reason&&(!terminal||terminal.at>=now))witness={at:now,observedClose:b.close,r,scope:'CAUSAL_5M_SAMPLED_AT_MINUTE_CLOSE_NOT_FILL'};
  }
  return {terminal,witness,mfeR,maeR,cutsTargetWitness:Boolean(witness&&terminal?.kind==='TARGET_PRICE_FIRST'),
    executions:null,netPnl:null,excursionScope:'NONTERMINAL_POST_DECISION_MINUTES_ONLY_TERMINAL_INTRABAR_ORDER_UNKNOWN',scope:'CAUSAL_PRICE_OBSERVATIONS_NOT_TRADE_RESULTS'};
}
module.exports={relativeRangeRegime,continuation,observer,continuationPath};
function configure(variant,archive){
  if(!['baseline','depth','continuation','mr','combined'].includes(variant))throw Error('UNKNOWN_RESEARCH_VARIANT');
  const fs=require('node:fs'),path=require('node:path'),Module=require('node:module');
  const services=path.resolve(__dirname,'../src/services'),original=Module._extensions['.js'];
  Module._extensions['.js']=(m,file)=>{
    if(path.dirname(file)!==services)return original(m,file);
    const useArchive=['baseline','continuation','mr'].includes(variant),input=useArchive?path.join(archive,path.basename(file)):file;
    let source=fs.readFileSync(input,'utf8');
    if(['mr','combined'].includes(variant)&&path.basename(file)==='scalping.js'){
      source=source.replace('function classify(f,p){','function baseClassify(f,p){')
        .replace("regime.volatility!=='HIGH_VOLATILITY'&&(regime.name", "(regime.volatility!=='HIGH_VOLATILITY'||regime.relativeRangeException?.eligible===true)&&(regime.name")
        .replace('module.exports={',`function classify(f,p){return require(${JSON.stringify(__filename)}).relativeRangeRegime(f,p,baseClassify(f,p));}\nmodule.exports={`);
    }
    m._compile(source,file);
  };
}
module.exports.configure=configure;
async function observedReplay(file,depthFile,{capital=300,continuationStudy=null,from=0,onSession}={}){
  const fs=require('node:fs');if(fs.statSync(file).size>64*1024*1024||fs.statSync(depthFile).size>4*1024*1024)throw Error('OBSERVED_INPUT_BOUND');
  const records=fs.readFileSync(file,'utf8').trim().split('\n').map(JSON.parse),books=fs.readFileSync(depthFile,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
  if(books.length>128)throw Error('OBSERVED_DEPTH_BOUND');
  const RealDate=Date;let at=records[0].at,unknownDepth=0;const used=new Set();
  global.Date=class extends RealDate{constructor(...args){super(...(args.length?args:[at]));}static now(){return at;}};
  try{
    const {Session}=require('./public-market-validation.cjs');
    const session=new Session({execute:true,capital,from,continuationStudy,getDepth:async(_,params)=>{
      // A recorded response can complete a preflight initiated slightly earlier.
      // It becomes available only at its actual receive timestamp. No old book
      // is relabelled fresh and no new HTTP request is made during replay.
      const i=books.findIndex((b,i)=>!used.has(i)&&b.symbol===params.symbol&&b.at>=at&&b.at-at<=2000);
      if(i<0){unknownDepth++;return {T:0,bids:[],asks:[]};}used.add(i);at=books[i].at;return books[i].book;
    }});
    for(const r of records){
      if(r.kind==='header'){session.initialize(r);continue;}
      if(r.at<at)continue;at=r.at;
      if(r.kind==='context')session.context(r);if(r.kind==='closed1m')session.closed(r);
      if(r.kind==='gap')session.strategies.suspend(null,r.at);if(r.kind==='price')await session.point(r);
    }
    if(onSession)onSession(session);
    return {...session.summary(),scope:'OBSERVED_PUBLIC_STREAM_AND_RECORDED_DEPTH_SIMULATED_EXECUTION',from,
      unknownDepthRequests:unknownDepth,recordedBooksUsed:used.size,
      limitations:['SIMULATED_FILLS_NOT_BINANCE','NO_HISTORICAL_DEPTH_FOR_UNRECORDED_ATTEMPTS','IN_FLIGHT_PRICE_EVENTS_SKIPPED_AFTER_RECORDED_RESPONSE','OPEN_POSITIONS_RIGHT_CENSORED_NO_FORCED_CLOSE']};
  }finally{global.Date=RealDate;}
}
module.exports.observedReplay=observedReplay;
function compareDepthSizing(original,book,exchange,policy,{capitals=[300,10000],now=Number(book.T??book.E)}={}){
  // A conditional sizing experiment on identical, already observed inputs.
  // It never turns a different capital assumption into a historical trade.
  if(capitals.length>8||capitals.some(c=>!Number.isFinite(c)||c<=0||c>10000))throw Error('SIZING_STUDY_BOUND');
  if(Math.abs(Date.now()-now)>1000)throw Error('SIZING_STUDY_REQUIRES_OBSERVATION_CLOCK');
  require('../test/helpers');const {PortfolioRiskEngine}=require('../src/services/portfolio'),{assessDepth}=require('../src/services/binance');
  const risk=new PortfolioRiskEngine();return capitals.map(capital=>{
    const op=structuredClone(original);delete op.executionLiquidity;
    const p={...policy,allocatedCapital:capital},port={capital,botEquity:capital,accountEquity:capital,riskBasis:capital,freeCapital:capital,
      availableRisk:capital*p.maxTotalOpenRiskPct/100,usedMargin:0,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{},multiplier:1,externalExposure:{count:0}};
    const frames=new Map([[op.symbol,op.featuresSnapshot]]),metadata={...exchange,mode:'PAPER'};
    const requested=risk.plan(op,p,port,[],frames,metadata,now);
    if(!requested.accepted)return {capital,reason:requested.reason,accepted:false};
    const options={direction:op.direction,quantity:requested.quantity,referencePrice:op.entryReference,maxSpreadPct:p.maxSpreadPct,staleMs:60000,now};
    const oldDepth=assessDepth(book,options),depth=assessDepth(book,{...options,allowResize:true});op.executionLiquidity=depth;
    let plan=depth.accepted?risk.plan(op,p,port,[],frames,metadata,now):{accepted:false,reason:depth.reason};
    if(plan.accepted)plan=risk.prepareAdmissionPlan(op,plan,p,port,[],frames,metadata);
    const economics=require('../src/services/live-fees').economicViability(op,p,{mode:'PAPER',quantity:plan.quantity||depth.quantity||1,liquidity:depth,now});
    return {capital,scope:'CONDITIONAL_SIZING_NOT_AN_EXECUTED_TRADE',requestedQuantity:requested.quantity,maximumExecutableQuantity:depth.maximumExecutableQuantity,
      oldDepthAccepted:oldDepth.accepted,accepted:plan.accepted,reason:plan.accepted?'APPROVED':plan.reason,
      quantity:plan.quantity??plan.sizing?.quantity,notional:plan.notional,margin:plan.margin,leverage:plan.leverage,riskUsd:plan.riskUsd,
      requestedRiskUsd:requested.sizing.requestedRiskUsd,effectiveRiskFraction:plan.sizing?.effectiveRiskFraction,
      netR:economics.evidence.expectedNetTargetR,netGainLossRatio:economics.evidence.netOutcomes?.netGainLossRatio};
  });
}
module.exports.compareDepthSizing=compareDepthSizing;
if(require.main===module){
  const fs=require('node:fs'),[mode,input,archive,variant='depth',capitalArg='300']=process.argv.slice(2);
  configure(variant,archive);const harness=require('./public-market-validation.cjs'),capital=Number(capitalArg);
  if(mode==='observed'){
    const [depthFile,fromArg]=process.argv.slice(7);
    observedReplay(input,depthFile,{capital,from:Number(fromArg)||0,continuationStudy:['continuation','combined'].includes(variant)?observer():null})
      .then(result=>console.log(JSON.stringify({variant,capital,result}))).catch(e=>{console.error(e.stack);process.exitCode=1;});
  }else{
  if(mode!=='replay'||fs.statSync(input).size>4*1024*1024)throw Error('Use replay <one-day-public-data> <V7-services-archive> <baseline|depth|continuation|mr|combined> <300|10000>');
  const source=JSON.parse(fs.readFileSync(input)),paths=[];let omitted=0;
  if(!(source.end>source.start)||source.end-source.start>86400000||Object.values(source.data).some(b=>!Array.isArray(b)||b.length>1500))throw Error('RESEARCH_INPUT_BOUND');
  harness.replay(input,{capital,onDetectedCandidate:c=>{
    if(paths.length>=128){omitted++;return;}
    paths.push({id:c.op.id,strategy:c.op.strategy,direction:c.op.direction,at:c.at,reachedAdmission:false,
      ...continuationPath(c.op,source.data,c.at,90)});
  },onAdmissionCandidate:c=>{
    const existing=paths.find(p=>p.id===c.op.id);if(existing)Object.assign(existing,{reachedAdmission:true,netR:c.economics.expectedNetTargetR});
  }}).then(result=>console.log(JSON.stringify({variant,capital,result,paths,omitted,executions:null,netPnl:null})))
    .catch(e=>{console.error(e.stack);process.exitCode=1;});
  }
}
