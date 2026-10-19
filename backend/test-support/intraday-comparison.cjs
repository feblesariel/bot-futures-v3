// Research ONLY. Archived code is evaluated off-line, never installed as an
// operational strategy. Closed OHLC cannot prove WS certificates, depth or fills.
const path=require('node:path'),crypto=require('node:crypto'),Module=require('node:module'),cp=require('node:child_process');
const root=path.resolve(__dirname,'../..'),history=require('./scalping-history.cjs');
function archived(file,ref,{oldContext=false}={}){
 const source=cp.execFileSync('git',['show',ref+':backend/src/services/'+file],{cwd:root,encoding:'utf8',windowsHide:true,maxBuffer:1e6});
 const filename=path.join(root,'backend/src/services',file),m=new Module(filename,module);m.filename=filename;m.paths=Module._nodeModulePaths(path.dirname(filename));
 const resolve=m.require.bind(m);m.require=id=>oldContext&&id==='./scalping'?{enabled:()=>false}:resolve(id);
 m._compile(source,filename);return {api:m.exports,sourceSha256:crypto.createHash('sha256').update(source).digest('hex')};
}
function models(){
 const current=require('../src/services/scalping'),policy=require('../src/services/policy').factoryPolicy(),b=archived('scalping.js','106c28c'),a=archived('regime.js','9935e6b',{oldContext:true}),bp=structuredClone(policy);
 for(const [name,rules]of Object.entries(b.api.overrides))Object.assign(bp.strategyPolicies[name],rules);bp.strategyModel=b.api.MODEL;
 return [{name:'A_PRIOR_INTRADAY_CONTEXT_ONLY',api:a.api,policy:require('./historical-position-snapshot.cjs')(),contextOnly:true,sourceSha256:a.sourceSha256},
  {name:'B_LOCAL_SCALP_FROZEN_LIFECYCLE',api:b.api,policy:bp,sourceSha256:b.sourceSha256},
  {name:'C_DYNAMIC_INTRADAY',api:current,policy}];
}
function screen(data,{start,end,variants=models(),stepMs=60000}){
 if(!(end>start)||end-start>86400000||stepMs<60000||data['1m'].length>1500)throw Error('Bounded screen: at most one day and 1500 minute bars.');
 const {StrategyEngine}=require('../src/services/strategies'),result=Object.fromEntries(variants.map(v=>[v.name,{snapshots:0,regimes:{},eligibleWindows:{},preliminaryPlans:{},setupCheckPass:{},feeOnlyPlanPass:{},microShapeWindows:{},engines:new Map()}]));
 for(let at=start+stepMs;at<=end;at+=stepMs){
  const base=history.causalFrames(data,at),bar=data['1m'].filter(c=>c.openTime+60000<=at).at(-1);
  for(const variant of variants){const r=result[variant.name],p=variant.policy,f=structuredClone(base);r.snapshots++;
   if(variant.api.localFeatures){const closed=data['5m'].filter(c=>c.openTime+300000<=at).slice(-100);f['5mClosed'].local=variant.api.localFeatures(closed,f['5mClosed'].atr,at,300000);}
   const regime=variant.api.classify(f,p);r.regimes[regime.name]=(r.regimes[regime.name]||0)+1;
   const direction=regime.name==='TREND_UP'?'LONG':regime.name==='TREND_DOWN'?'SHORT':null;
   const names=direction?['TREND_PULLBACK','BREAKOUT']:[];if(variant.api.meanReversionEligible?variant.api.meanReversionEligible(regime):regime.name==='RANGE'&&regime.volatility!=='HIGH_VOLATILITY')names.push('MEAN_REVERSION');
   for(const name of names){r.eligibleWindows[name]=(r.eligibleWindows[name]||0)+1;
    if(bar&&(name!=='MEAN_REVERSION'&&direction?[direction]:['LONG','SHORT']).some(d=>(bar.close-bar.open)*(d==='LONG'?1:-1)>0&&(variant.contextOnly||variant.api.microQuality(bar,f,p.strategyPolicies[name],name).valid)))r.microShapeWindows[name]=(r.microShapeWindows[name]||0)+1;
    if(variant.contextOnly)continue;
    if(!r.engines.has(name))r.engines.set(name,new StrategyEngine());
    // Execution inputs are absent, not invented. No ranking, liquidity, Risk,
    // full economics or transport-admission function is called in this screen.
    const signal=variant.api.createSignal(r.engines.get(name),'OHLC_RESEARCH',{strategy:name,direction},regime,f,{settlementAsset:'USDT'},p,at),op=signal.opportunity;
    if(!op)continue;r.preliminaryPlans[name]=(r.preliminaryPlans[name]||0)+1;
    if(variant.api.checks(op,regime,f,p,at,require('../src/services/alpha').triggerVolume(f,p.strategyPolicies[name],at)).valid)r.setupCheckPass[name]=(r.setupCheckPass[name]||0)+1;
    if(variant.api.earlyEconomics(op,p,at).feeOnlyNetR>=1.5)r.feeOnlyPlanPass[name]=(r.feeOnlyPlanPass[name]||0)+1;
   }
  }
 }
 for(const r of Object.values(result))delete r.engines;
 return {kind:'CAUSAL_OHLC_SCREEN_NOT_BACKTEST',start:new Date(start).toISOString(),end:new Date(end).toISOString(),stepMs,variants:result,
  validationScope:'STRUCTURAL_FEE_SCREEN_ASSUMES_BAR_CLOSE_AVAILABLE_NOT_TRANSPORT_FRESHNESS_OR_ADMISSION',
  globalConfirmations:null,admissionPass:null,executions:null,pnl:null,limitations:['A_CONTEXT_ONLY_NOT_FULL_OLD_STRATEGY','ONE_MINUTE_OHLC_OBSERVATIONS_ARE_NOT_TICK_REPLAY','MICRO_SHAPE_NOT_WS_CERTIFICATE','NO_CURRENT_POST_CLOSE_TRIGGER','NO_SPREAD_DEPTH_FEES_FUNDING_OR_FILL_HISTORY','ELIGIBLE_WINDOWS_AND_PLANS_ARE_NOT_UNIQUE_EPISODES','BOTH_DAYS_INSPECTED_DURING_DESIGN_NOT_OUT_OF_SAMPLE','NO_SURVIVORSHIP_CORRECTION']};
}
async function research(){
 const variants=models(),out=[];
 for(const symbol of ['BTCUSDT','ETHUSDT','BCHUSDT','SOLUSDT'])for(const day of ['2026-10-15','2026-10-16']){
  const start=Date.parse(day+'T00:00:00Z'),end=start+86400000,data={},durations={'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
  for(const [interval,duration]of Object.entries(durations)){data[interval]=await history.publicKlines(symbol,interval,interval==='1m'?start:start-duration*120,end);await new Promise(r=>setTimeout(r,250));}
  if(Object.values(data).some(rows=>!rows.length))throw Error('PUBLIC_HISTORY_MISSING: no invented data.');
  out.push({symbol,role:day.endsWith('15')?'DIAGNOSTIC_REFERENCE':'SEPARATE_DAY_NOT_UNTOUCHED_HOLDOUT',inputSha256:crypto.createHash('sha256').update(JSON.stringify(data)).digest('hex'),...screen(data,{start,end,variants})});
 }
 return {sources:variants.map(({name,sourceSha256})=>({name,sourceSha256})),results:out};
}
module.exports={screen,models,research};
if(require.main===module){require('../test/helpers');research().then(x=>console.log(JSON.stringify(x))).catch(e=>{console.error(e.code||e.message);process.exitCode=1;});}
