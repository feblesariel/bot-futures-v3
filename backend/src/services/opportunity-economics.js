// Historical read projection. No current policy, market repricing or Score zero.
const {lifecycleEvents}=require('./opportunity-time');
const finite=v=>v!==null&&v!==undefined&&v!==''&&Number.isFinite(Number(v))?Number(v):null;
const iso=v=>v!=null&&Number.isFinite(new Date(v).getTime())?new Date(v).toISOString():null;
function project(op,position){
  const history=op.decisionHistory||{},events=lifecycleEvents(op,history.lifecycle||[]);
  const policy=events.filter(e=>e.type==='EVALUATION_STARTED').at(-1)?.evidence?.policySnapshot||history.policySnapshot;
  let value,source=null,stage=null,at=null,reason=null;
  if(op.status==='EXECUTED'&&position?.thesis?.finalAdmission?.economicViability){
    value=position.thesis.finalAdmission.economicViability;source='POSITION_FINAL_ADMISSION';stage='FINAL_ADMISSION';
    at=position.thesis.finalAdmission.at;
  }else if(op.status!=='EXECUTED'){
    const rejection=history.terminal?.rejectionEvidence;
    if(rejection?.economics){value=rejection.economics;source='TERMINAL_REJECTION';stage=rejection.stage;at=rejection.observedAt;reason=rejection.reason;}
    else {
      const candidates=events.map(e=>({event:e,value:e.evidence?.rejectionEvidence?.economics||e.evidence?.economicViability}))
        .filter(x=>x.value&&iso(x.value.at??x.event.at));
      candidates.sort((a,b)=>new Date(a.value.at??a.event.at)-new Date(b.value.at??b.event.at));
      const last=candidates.at(-1);
      if(last){value=last.value;source='OPPORTUNITY_LIFECYCLE';stage=last.event.type;at=value.at??last.event.at;
        reason=last.event.evidence?.rejectionEvidence?.reason;}
    }
  }
  const criterion=value?.admissionCriterion,kind=criterion?.kind||(policy?.strategyModel==='CAUSAL_STRATEGIES_V1'?'NET_GAIN_LOSS':null);
  const minimum=kind==='NET_GAIN_LOSS'?finite(criterion?.minimum??value?.minRiskReward??policy?.minRiskReward):null;
  const gain=finite(value?.netOutcomes?.estimatedNetTargetGainUsd),loss=finite(value?.netOutcomes?.estimatedNetStopLossUsd);
  const ratio=kind==='NET_GAIN_LOSS'&&gain!==null&&loss>0?finite(value.netOutcomes.netGainLossRatio)??gain/loss:null;
  reason=reason||value?.rejectionCause||null;
  const state=!value?'NOT_AVAILABLE':ratio===null?'NOT_CALCULABLE':minimum===null?'NOT_AVAILABLE':
    gain>0&&ratio>=minimum&&!value.rejectionCause?'APPROVED':'REJECTED';
  return {metric:'NET_GAIN_LOSS',ratio,minimum,state,reason,at:iso(at??value?.at),stage,source,
    // Presentation only: copy the selected historical evaluation, never reprice
    // the opportunity or substitute today's exit configuration.
    targetGrossR:finite(value?.finalTargetGrossR??value?.exitPlan?.finalTargetGrossR),
    partialAtR:finite(value?.partialAtR??value?.exitPlan?.partialAtR),
    pricing:value?{mode:value.mode??null,entryReference:finite(value.entryReference),
      evaluatedEntry:finite(value.expectedEntryPrice??value.projectedFill??value.finalFill),
      stop:finite(value.stopPrice),target:finite(value.targetPrice??value.plannedTarget),
      finalFill:finite(value.finalFill),paperSlippagePct:finite(value.projectedPaperCost?.slippagePct)}:null,
    quantity:finite(value?.quantity),projectedNetTargetR:finite(value?.expectedNetTargetR),
    policyFingerprint:policy?.policyFingerprint||position?.policySnapshot?.policyFingerprint||null};
}
module.exports={project};
