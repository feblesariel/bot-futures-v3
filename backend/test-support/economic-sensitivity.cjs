// Research only. Normalized +W/-L scenarios, not measured win rates/expectancy.
// Does not modify policy or authorize an order; funding remains unknown.
function observation(op,policy,point,{stressBps=0,riskUsd=1}={}){
  const sign=op.direction==='LONG'?1:-1,entry=point.projectedEntry*(1+sign*stressBps/10000),stop=Number(op.stopPrice),target=Number(op.referenceTarget),risk=(entry-stop)*sign;
  if(!(risk>0)||![entry,stop,target,point.feeRatePct,point.exitReservePct].every(Number.isFinite))return null;
  const fee=point.feeRatePct/100,exit=point.exitReservePct/100+stressBps/10000;
  const coefficients=require('../src/services/live-fees').exitPlanCoefficients(policy.strategyPolicies[op.strategy],sign,stop,target,fee,exit),qty=riskUsd/risk;
  const gross=(coefficients.grossA*entry+coefficients.grossB)*qty,net=(coefficients.netA*entry+coefficients.netB)*qty;
  const weightedExit=coefficients.exitA*entry+coefficients.exitB,entryFee=entry*qty*fee,exitFee=weightedExit*qty*fee,reserve=weightedExit*qty*exit;
  const loss=riskUsd+entryFee+stop*qty*(fee+exit);
  return {analysisOnly:true,admission:false,strategy:op.strategy,direction:op.direction,stressBps,riskUsd,entry,stop,target,
    grossR:gross/riskUsd,netR:net/riskUsd,favorableNetUsd:net,stopLossIncludingCostsUsd:loss,entryFeeUsd:entryFee,exitFeeUsd:exitFee,exitReserveUsd:reserve,
    entrySlippageUsd:Math.max(0,(entry-point.reference)*sign)*qty,entrySlippageAccounting:'ALREADY_IN_FILL_NOT_DEDUCTED_TWICE',funding:null,
    breakEvenWinRate:net>0?loss/(loss+net):null,minimumProductiveNetR:policy.minRiskReward};
}
function summarize(records,policy){
  const thresholds=[1.5,1.35,1.25,1.15],out=[];
  for(const strategy of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])for(const stressBps of [0,5,10]){
    const rows=records.filter(r=>r.op.strategy===strategy).map(r=>({id:r.id,value:observation(r.op,policy,r.point,{stressBps})})).filter(r=>r.value);
    for(const threshold of thresholds){const admitted=rows.filter(r=>r.value.grossR>=1.5&&r.value.netR>=threshold),rates=admitted.map(r=>r.value.breakEvenWinRate).sort((a,b)=>a-b);
      out.push({strategy,stressBps,threshold,known:rows.length,economicallyPossibleAtObservedPrice:admitted.length,ids:admitted.map(r=>r.id),
        medianConditionalBreakEvenWinRate:rates.length?rates[Math.floor(rates.length/2)]:null,analysisOnly:true,admissions:null,executions:null});
    }
  }
  return out;
}
module.exports={observation,summarize};
