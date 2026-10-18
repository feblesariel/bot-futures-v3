// Synthetic causal paths, NOT historical replay or profitability measurement.
// Uses the immutable pre-correction source for A; no credentials, DB or network.
require('../test/helpers');
const {execFileSync}=require('node:child_process'),Module=require('node:module'),path=require('node:path');
const x=require('./scalping-fixture'),current=require('../src/services/alpha'),scalp=require('../src/services/scalping');
function baseline(revision='d0f19ee'){
 const names=['alpha','scalping','micro-entry','opportunity-lifecycle'],registry={};
 for(const name of names){
  const filename=path.resolve(__dirname,'../src/services',name+'.js'),m=new Module(filename);
  m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
  const native=Module.createRequire(filename);m.require=request=>request.startsWith('./')&&registry[request.slice(2)]?registry[request.slice(2)].exports:native(request);
  registry[name]=m;
 }
 for(const name of names){const source=execFileSync('git',['show',`${revision}:backend/src/services/${name}.js`],{cwd:path.resolve(__dirname,'../..'),encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});registry[name]._compile(source,registry[name].filename);}
 return registry.alpha.exports;
}
function run(){
 const before=baseline(),rows=[];
 for(const variant of ['A_BASELINE','B_LIFECYCLE','C_LIFECYCLE_225'])for(const strategy of ['TREND_PULLBACK','BREAKOUT'])for(const direction of ['LONG','SHORT']){
  const {op,f,p}=x.opportunity(strategy,direction),sign=direction==='LONG'?1:-1,e=new(require('../src/services/strategies').StrategyEngine)(),entry=op.entryReference;
  for(const[name,c]of Object.entries(p.strategyPolicies))c.enabled=name===strategy;
  p.strategyPolicies[strategy].targetR=variant==='C_LIFECYCLE_225'?2.25:2;
  Object.assign(op,{timestamp:x.now,createdAt:new Date(x.now).toISOString(),validUntil:x.now+480000,referenceTarget:entry+sign*p.strategyPolicies[strategy].targetR*Math.abs(entry-op.stopPrice)});op.targetCandidates=[op.referenceTarget];
  if(op.setupTrace){Object.assign(op.setupTrace,{recoveryEventAt:x.now-1500,pullbackStartedAt:x.now-121500});e.pullbackTrace.states.set(op.symbol,{...op.setupTrace,direction});}
  f.microCandles=[];op.microEntry=require('../src/services/micro-entry').advance(op,f,p,x.now);op.confirmation={mode:'CLOSED_1M_STRUCTURE',conditionValidSince:x.now,confirmationAt:null};e.alphaPending=new Map([[op.symbol+':'+strategy,{since:x.now,raw:op}]]);
  const detector=variant==='A_BASELINE'?before:current;
  f['5m'].close=(op.referenceTarget+1.2*op.stopPrice)/2.2;f['5m'].lastUpdated=f['15m'].lastUpdated=x.now+3000;
  detector.detect(e,op.symbol,scalp.classify(f,p),f,x.market,p,x.now+3000);
  const survives=e.alphaPending.has(op.symbol+':'+strategy);
  let confirmed=null;
  if(survives){f['5m'].close=entry;x.certificate(f,x.now+125000,direction);f['5m'].lastUpdated=f['15m'].lastUpdated=x.now+66000;confirmed=detector.detect(e,op.symbol,scalp.classify(f,p),f,x.market,p,x.now+66000).opportunities.find(v=>v.strategy===strategy);}
  const financial={};
  for(const mode of ['PAPER','LIVE']){
   let accepted=false,reason=confirmed?'NOT_EVALUATED':'NO_CONFIRMED_EPISODE';
   if(confirmed){
    const checked=current.revalidate(confirmed,scalp.classify(f,p),f,p,x.now+66001);
    if(checked.valid){
     const candidate={...checked.opportunity,score:75},plan=new(require('../src/services/portfolio').PortfolioRiskEngine)().plan(candidate,p,x.portfolio(),[],new Map(),{...x.exchange,mode},x.now+66001);
     if(plan.accepted){
      // Identical synthetic adverse book price in both modes. No historical fill.
      const price=require('../src/services/paper-costs').projectedPaperFill(candidate,p).entry;
      const economic=require('../src/services/live-fees').economicViability(candidate,p,{mode,quantity:plan.quantity,liquidity:{accepted:true,expectedPrice:price,source:'SYNTHETIC_BOOK',at:x.now+66001},now:x.now+66001});accepted=economic.accepted;reason=economic.reason||'CALCULATION_GATES_PASSED';
     }else reason=plan.reason;
    }else reason=checked.reason;
   }
   financial[mode]={accepted,reason};
  }
  rows.push({variant,strategy,direction,survives,confirmed:Boolean(confirmed),financial});
 }
 return {kind:'SYNTHETIC_CAUSAL_DIAGNOSTIC_NOT_REPLAY',baseline:'d0f19ee',rows,summary:Object.fromEntries(['A_BASELINE','B_LIFECYCLE','C_LIFECYCLE_225'].map(v=>{const r=rows.filter(row=>row.variant===v);return[v,{episodes:r.length,survives:r.filter(row=>row.survives).length,confirmed:r.filter(row=>row.confirmed).length,calculationGatesPaper:r.filter(row=>row.financial.PAPER.accepted).length,calculationGatesLive:r.filter(row=>row.financial.LIVE.accepted).length}];})),postCount:0,executions:null,pnl:null,omissions:['REAL_STREAM','REAL_DEPTH','OWNERSHIP','RECONCILIATION','TRANSPORT','REAL_FILLS']};
}
if(require.main===module)console.log(JSON.stringify(run(),null,2));
module.exports={run};
