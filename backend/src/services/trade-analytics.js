const levels=[.25,.5,1,1.5,2,3,4];
function observeExcursion(previous,{price,entry,stop,openedAt,at,partial,target}){
 const state=structuredClone(previous||{maxMfeR:0,maxMaeR:0,reachedR:{},timings:{},source:'OBSERVED_PRICES'}),unit=Math.abs(entry-stop);
 if(!(unit>0&&at>=openedAt))return state;
 const sign=entry>stop?1:-1,r=(price-entry)*sign/unit;
 state.maxMfeR=Math.max(state.maxMfeR,r);state.maxMaeR=Math.max(state.maxMaeR,-r);state.lastR=r;
 for(const level of levels)if(r>=level&&!state.reachedR[level]){state.reachedR[level]=at;state.timings['timeTo'+level+'R']=(at-openedAt)/1000;}
 if(r>0&&state.maeBeforePositiveR==null)state.maeBeforePositiveR=state.maxMaeR;
 if(partial&&state.timings.timeToPartial==null)state.timings.timeToPartial=(at-openedAt)/1000;
 if(target>0&&(price-target)*sign>=0&&state.timings.timeToTarget==null)state.timings.timeToTarget=(at-openedAt)/1000;
 state.givebackR=Math.max(0,state.maxMfeR-r);return state;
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
  result[key]={count:rows.length,eligibleCount:eligible.length,pendingOrIncompleteCount:rows.length-eligible.length,outcomeAnalysis:require('./research-analysis').outcomeAnalysis(trades,0)};
 }
 return result;
}
module.exports={observeExcursion,marketFactorDiagnostics,closedVersionAnalysis};
