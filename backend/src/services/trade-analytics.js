const levels=[.25,.5,.8,1,1.5,2,3,4];
function observeExcursion(previous,{price,entry,stop,openedAt,at,partial,target}){
 const state=structuredClone(previous||{maxMfeR:0,maxMaeR:0,reachedR:{},timings:{},source:'OBSERVED_PRICES'}),unit=Math.abs(entry-stop);
 if(state.frozenAt||!(unit>0&&at>=openedAt))return state;
 state.extrema??={favorable:[],adverse:[]};
 // Preserve monotonic extrema, rather than every tick, so confirmed fill times
 // can discard observations collected while REST still reported the row open.
 if(rangedLegacy(state)){state.legacyExtrema=true;state.legacyBaseline??={maxMfeR:state.maxMfeR,maxMaeR:state.maxMaeR};}
 const sign=entry>stop?1:-1,r=(price-entry)*sign/unit;
 if(r>state.maxMfeR){state.maxMfeAt=at;state.extrema.favorable.push({at,price,r});}
 if(-r>state.maxMaeR){state.maxMaeAt=at;state.extrema.adverse.push({at,price,r:-r});}
 state.maxMfeR=Math.max(state.maxMfeR,r);state.maxMaeR=Math.max(state.maxMaeR,-r);state.lastR=r;state.lastAt=at;
 for(const level of levels)if(r>=level&&!state.reachedR[level]){state.reachedR[level]=at;state.timings['timeTo'+level+'R']=(at-openedAt)/1000;}
 if(r>0&&state.maeBeforePositiveR==null)state.maeBeforePositiveR=state.maxMaeR;
 if(partial&&state.timings.timeToPartial==null)state.timings.timeToPartial=(at-openedAt)/1000;
 if(target>0&&(price-target)*sign>=0&&state.timings.timeToTarget==null)state.timings.timeToTarget=(at-openedAt)/1000;
 state.givebackR=Math.max(0,state.maxMfeR-r);return state;
}
function rangedLegacy(state){return (state.maxMfeR>0&&!state.extrema.favorable.length)||(state.maxMaeR>0&&!state.extrema.adverse.length);}
function freezePositionExcursion(position,closedAt,lastPrice,cached){
 const original=cached||position.exitState?.excursion,at=new Date(closedAt).getTime();
 if(!original?.extrema||original.frozenAt||!Number.isFinite(at))return {};
 const state=structuredClone(original),entry=Number(position.entryPrice),stop=Number(position.stopPrice),unit=Math.abs(entry-stop);
 for(const kind of ['favorable','adverse'])state.extrema[kind]=state.extrema[kind].filter(point=>point.at<=at);
 const favorable=state.extrema.favorable.at(-1),adverse=state.extrema.adverse.at(-1);
 state.maxMfeR=Math.max(0,favorable?.r||0,state.legacyBaseline?.maxMfeR||0);state.maxMaeR=Math.max(0,adverse?.r||0,state.legacyBaseline?.maxMaeR||0);
 state.maxMfeAt=favorable?.at??null;state.maxMaeAt=adverse?.at??null;
 // Pre-existing rows without timestamped extrema remain explicitly incomplete.
 if(state.legacyExtrema)state.exposureBounded=false;else state.exposureBounded=true;
 for(const [level,time]of Object.entries(state.reachedR||{}))if(time>at){delete state.reachedR[level];delete state.timings['timeTo'+level+'R'];}
 for(const field of ['timeToPartial','timeToTarget'])if(new Date(position.openedAt).getTime()+Number(state.timings[field])*1000>at)delete state.timings[field];
 if(!state.maxMfeR)delete state.maeBeforePositiveR;
 const endPrice=Number(lastPrice);
 const final=Number.isFinite(endPrice)&&endPrice>0?observeExcursion(state,{price:endPrice,entry,stop,openedAt:new Date(position.openedAt).getTime(),at,partial:false,target:Number(position.targetPrice)}):state;
 final.frozenAt=new Date(at).toISOString();
 const exitState={...position.exitState,excursion:final};
 if(Date.parse(exitState.lastObservedAt)>at){delete exitState.lastObservedAt;delete exitState.lastObservedPrice;}
 if(Number.isFinite(endPrice)&&endPrice>0){exitState.lastObservedAt=final.frozenAt;exitState.lastObservedPrice=endPrice;}
 if(state.legacyExtrema)return {exitState};
 return {exitState,mfe:final.maxMfeR*unit*Number(position.quantity),mae:final.maxMaeR*unit*Number(position.quantity),
   highestPrice:entry+(entry<stop?final.maxMaeR:final.maxMfeR)*unit,
   lowestPrice:entry-(entry<stop?final.maxMfeR:final.maxMaeR)*unit};
}
function marketFactorDiagnostics(featureMap,referenceSymbol='BTCUSDT'){
 const map=featureMap instanceof Map?featureMap:new Map(Object.entries(featureMap||{})),reference=map.get(referenceSymbol)?.['5m']?.returns;
 if(!reference)return {status:'INSUFFICIENT_DATA',referenceSymbol,rows:[]};
 const byTime=new Map(reference.map(r=>[r.time,r.value])),mean=a=>a.reduce((s,x)=>s+x,0)/Math.max(1,a.length),rows=[];
 for(const [symbol,features] of map){const pairs=(features['5m']?.returns||[]).filter(r=>byTime.has(r.time)).map(r=>[r.value,byTime.get(r.time),r.time]);
  if(pairs.length<20)continue;
  const x=pairs.map(p=>p[1]),y=pairs.map(p=>p[0]),mx=mean(x),my=mean(y),variance=mean(x.map(v=>(v-mx)**2)),covariance=mean(pairs.map(([a,b])=>(a-my)*(b-mx)));
  const beta=variance>0?covariance/variance:null,residual=beta==null?[]:pairs.map(([a,b,time])=>({time,value:a-beta*b}));
  rows.push({symbol,beta,marketFactor:mx,residualReturn:residual.length?mean(residual.map(r=>r.value)):null,residuals:residual,sample:pairs.length});
 }
 const correlation=(a,b)=>{const ma=mean(a),mb=mean(b),numerator=a.reduce((s,v,i)=>s+(v-ma)*(b[i]-mb),0),denominator=Math.sqrt(a.reduce((s,v)=>s+(v-ma)**2,0)*b.reduce((s,v)=>s+(v-mb)**2,0));return denominator?numerator/denominator:null;};
 const residualCorrelations=[];
 for(let i=0;i<rows.length;i++)for(let j=i+1;j<rows.length;j++){const other=new Map(rows[j].residuals.map(r=>[r.time,r.value])),pairs=rows[i].residuals.filter(r=>other.has(r.time));if(pairs.length>=20)residualCorrelations.push({a:rows[i].symbol,b:rows[j].symbol,sample:pairs.length,value:correlation(pairs.map(r=>r.value),pairs.map(r=>other.get(r.time)))});}
 return {status:rows.length?'DESCRIPTIVE_ONLY':'INSUFFICIENT_DATA',referenceSymbol,rows:rows.map(({residuals,...r})=>r),residualCorrelations,riskBudgetEffect:'NONE'};
}
function closedVersionAnalysis(positions){
 const result={};
 const version=p=>p.versionSnapshot?.strategyEngineVersion||p.policySnapshot?.strategyEngineVersion||'3';
 for(const key of [...new Set(positions.map(version))]){
  const rows=positions.filter(p=>version(p)===key),eligible=rows.filter(p=>p.netPnl!=null&&p.realizedR!=null&&!['PENDING','FILL_UNKNOWN'].includes(p.thesis?.commissionAccounting?.status));
  const trades=eligible.map(p=>{
   const entry=Number(p.entryPrice),stop=Number(p.stopPrice),quantity=Number(p.quantity),unit=Math.abs(entry-stop),basis=unit*quantity,exit=Number(p.exitPrice),recorded=p.exitState?.excursion;
   // Legacy records can support extrema, but never fabricated crossing times.
   let excursion=recorded?structuredClone(recorded):null;
   if(!excursion&&basis>0&&p.mfe!=null&&p.mae!=null)excursion={source:'RECORDED_MFE_MAE_NO_CROSSING_TIMES',maxMfeR:Number(p.mfe)/basis,maxMaeR:Number(p.mae)/basis,reachedR:{},timings:{}};
   if(excursion){
    excursion.reachedLevels=levels.filter(level=>excursion.maxMfeR>=level);
    excursion.maeBeforeWinnerR=Number(p.netPnl)>0?excursion.maxMaeR:null;
    excursion.givebackR=unit>0&&exit>0?Math.max(0,excursion.maxMfeR-(exit-entry)*(p.side==='LONG'?1:-1)/unit):null;
    excursion.exitReference='RECORDED_EXIT_PRICE';
   }
   return {strategyEngineVersion:key,symbol:p.symbol,strategy:p.strategy,regime:p.thesis?.opportunity?.regime,score:p.thesis?.opportunity?.score,opportunity:p.thesis?.opportunity,netPnl:Number(p.netPnl),r:Number(p.realizedR),mfe:p.mfe==null?null:Number(p.mfe),mae:p.mae==null?null:Number(p.mae),excursion,openTime:new Date(p.openedAt).getTime(),exitAt:new Date(p.closedAt).getTime(),reason:p.closeReason,partial:p.partialTaken};
  });
  result[key]={count:rows.length,eligibleCount:eligible.length,pendingOrIncompleteCount:rows.length-eligible.length,outcomeAnalysis:require('./outcome-analysis').outcomeAnalysis(trades,0)};
 }
 return result;
}
module.exports={observeExcursion,freezePositionExcursion,marketFactorDiagnostics,closedVersionAnalysis};
