const n = value => Number(value);
// One admission criterion for new entries. Historical snapshots retain their
// original criterion; this is audit compatibility, never a selectable model.
// Stable snapshot family: actual exit values and algorithm fingerprint identify
// the adopted plan. Never reinterpret old positions using today's defaults.
const REVISION='SEPTEMBER_MANAGEMENT_075_125_180';
const netMinimums=require('./algorithm-contract').netOutcomeMinimums;
function criterion(policy,strategy){
  if(policy?.strategyModel===require('./scalping').MODEL)return {kind:'NET_GAIN_LOSS',minimum:Number(policy.minRiskReward??1.5)};
  if(policy?.strategyRevision===REVISION)return {kind:'WEIGHTED_EXIT_PLAN_POSITIVE_NET',minimum:0};
  if(policy?.strategyRevision==='SEPTEMBER_RULES_C54C5D7')return {kind:'SEPTEMBER_GEOMETRIC_COST_AWARE',minimum:Number(policy.minRiskReward??1.5)};
  // Compatibility for persisted exposure, never alternate new entries.
  return policy?.strategyRevision==='INTRADAY_NET_OUTCOME_V8'?{kind:'NET_GAIN_LOSS',minimum:netMinimums[strategy]}:{kind:'LEGACY_GEOMETRIC_NET_R',minimum:Number(policy?.minRiskReward??1.5)};
}
function outcomeCoefficients(sign,stop,feeRate,exitRate){
  return {lossA:sign+feeRate,lossB:(-sign+feeRate+exitRate)*stop};
}
// Weighted exit cash flows are affine in the actual entry price. The interval
// solver and full-quantity economics share these exact coefficients.
function exitPlanCoefficients(rules, sign, stop, target, feeRate, exitRate) {
  const partialR = n(rules.partialAtR || 0), fraction = partialR > 0 ? n(rules.partialFraction) : 0;
  const valid = [partialR, fraction, stop, target, feeRate, exitRate].every(Number.isFinite) &&
    partialR >= 0 && fraction >= 0 && fraction < 1 && [1, -1].includes(sign);
  const exitA = fraction * (1 + partialR), exitB = (1 - fraction) * target - fraction * partialR * stop;
  const grossA = sign * (exitA - 1), grossB = sign * exitB;
  return { valid, fraction, partialR, exitA, exitB, grossA, grossB,
    netA: grossA - feeRate - (feeRate + exitRate) * exitA, netB: grossB - (feeRate + exitRate) * exitB };
}
function liveFeeEstimate(rate, floorPct=0.06, at=Date.now()) {
  const floor=n(floorPct), taker=n(rate?.takerCommissionRate);
  if (!(Number.isFinite(floor) && floor > 0)) throw Object.assign(Error('Estimación de comisión LIVE inválida.'),{code:'LIVE_FEE_ESTIMATE_INVALID'});
  const valid=Number.isFinite(taker) && taker > 0 && taker < 0.01;
  return {ratePct:valid?Math.max(floor,taker*100):floor,binanceTakerRatePct:valid?taker*100:null,safetyFloorPct:floor,source:valid?'BINANCE_COMMISSION_RATE_WITH_V3_FLOOR':'V3_CONSERVATIVE_FALLBACK',at:new Date(at).toISOString(),estimated:true};
}
function breakEvenBuffer(position) {
  const entry=n(position.entryPrice),quantity=n(position.remainingQuantity ?? position.quantity);
  if (!(entry>0&&quantity>0)) return null;
  const estimated=n(position.thesis?.liveFeeEstimate?.ratePct ?? position.thesis?.economicViability?.feeRatePct ?? position.policySnapshot?.liveFeeEstimatePct ?? 0.06);
  if (!(estimated>0)) return null;
  const knownEntry=n(position.entryFee);
  if(position.policySnapshot?.strategyRevision===REVISION){
    const initial=n(position.quantity);if(!(initial>=quantity))return null;
    const allocatedFee=position.entryFee!=null&&Number.isFinite(knownEntry)&&knownEntry>=0?knownEntry/initial:entry*estimated/100;
    const context=position.thesis?.opportunity||{};
    const reserve=require('./paper-costs').exitSlippageReserve({...context,referenceTarget:entry,direction:position.side},position.policySnapshot,1,Date.now());
    const exitRate=estimated/100+reserve.ratePct/100,sign=position.side==='LONG'?1:-1;
    const protectionR=Number(position.policySnapshot?.strategyPolicies?.[position.strategy]?.breakEvenStopR??0);
    const initialUnit=Math.abs(entry-Number(position.stopPrice));
    return (allocatedFee+entry*exitRate)/(1-sign*exitRate) + (protectionR>0?protectionR*initialUnit:0);
  }
  return position.entryFee != null && Number.isFinite(knownEntry) && knownEntry >= 0
    ? knownEntry/quantity + entry*estimated/100
    : entry*estimated/100*2;
}
// Two conditional outcomes, not a forecast of win rate or expectancy. Entry
// adverse fill is already in entry/risk; do not subtract that slippage twice.
function netOutcomeComparison({gain,loss,entryNotional,targetNotional,stopNotional}) {
  const scenario=(name,exitBps=0,feeBps=0)=>{
    const netGain=gain-targetNotional*exitBps/10000-(entryNotional+targetNotional)*feeBps/10000;
    const netLoss=loss+stopNotional*exitBps/10000+(entryNotional+stopNotional)*feeBps/10000;
    return {name,additionalExitSlippageBps:exitBps,additionalFeeBpsPerSide:feeBps,estimatedNetTargetGainUsd:netGain,estimatedNetStopLossUsd:netLoss,
      netGainLossRatio:netLoss>0?netGain/netLoss:null,breakEvenWinRatePct:netGain>0&&netLoss>0?100*netLoss/(netGain+netLoss):null};
  };
  return {...scenario('BASE_RESERVE'),denominator:'ESTIMATED_STOP_LOSS_INCLUDING_ENTRY_EXIT_FEES_AND_EXIT_RESERVE',
    interpretation:'TWO_CONDITIONAL_PATHS_NOT_EXPECTANCY_PARTIAL_AND_BE_PATHS_MAY_DIFFER',funding:'UNKNOWN_NOT_INCLUDED',
    sensitivity:[scenario('EXTRA_EXIT_5_BPS',5),scenario('EXTRA_EXIT_10_BPS',10),scenario('EXTRA_FEE_2_BPS_EACH_SIDE',0,2)],
    gapRisk:'UNBOUNDED_PRICE_GAPS_NOT_COVERED_BY_A_FIXED_RESERVE'};
}
function fundingReserve(op,policy,notional,now){
  const unknown={value:0,estimated:null,status:'UNKNOWN',reason:'FUTURE_FUNDING_NO_RELIABLE_ESTIMATOR'};
  // A conservative current-quote allowance, not a prediction: debit only,
  // full initial notional through the holding cap, no assumed future credits.
  if(!require('./strategy-profit-plan').matches(policy))return unknown;
  const next=Number(op.nextFundingTime),interval=Number(op.fundingIntervalHours)*3600000,rate=Number(op.funding),minutes=Number(policy.strategyPolicies?.[op.strategy]?.maxHoldingMinutes);
  if(op.funding==null||![next,interval,rate,minutes].every(Number.isFinite)||!(next>now&&interval>0&&minutes>0))return unknown;
  const end=now+minutes*60000,events=next>end?0:1+Math.floor((end-next)/interval),sign=op.direction==='LONG'?1:-1;
  const value=notional*Math.max(0,sign*rate)*events;
  return {value,estimated:value,status:'CURRENT_QUOTE_MAX_HOLD_RESERVE',reason:'CURRENT_RATE_AND_SCHEDULE_NOT_FUTURE_FUNDING_CERTAINTY',quotedRate:rate,events,nextFundingTime:next,intervalMs:interval};
}
// Slippage is represented once through projected fill. Future funding is unknown.
function economicViability(op, policy, {mode='LIVE',quantity=1,liquidity,feeEstimate,fillPrice,entryCommission,exchange,now=Date.now()}={}) {
  const sign=op.direction==='LONG'?1:op.direction==='SHORT'?-1:0;
  const reference=n(op.entryReference),stop=n(op.stopPrice??op.invalidationPrice),plannedTarget=n(op.referenceTarget??op.targetCandidates?.[0]),qty=n(quantity),minimum=n(policy.minRiskReward??1.5);
  const diagnostic={at:now,mode,direction:op.direction,entryReference:reference,priceReference:reference,stopPrice:stop,plannedTarget,quantity:qty,minRiskReward:minimum};
  const reject=(reason,cause,evidence=diagnostic)=>({accepted:false,reason,evidence:{...evidence,rejectionCause:cause}});
  let fee;try{fee=liveFeeEstimate(null,policy.liveFeeEstimatePct,now);if(feeEstimate?.ratePct>fee.ratePct)fee={...fee,...feeEstimate};}catch{return reject('ECONOMIC_COST_EVIDENCE_INVALID','FEE_ESTIMATE_INVALID',{...diagnostic,configuredFeeRatePct:policy.liveFeeEstimatePct??0.06});}
  let projection;
  try{projection=mode==='PAPER'?require('./paper-costs').projectedPaperFill({...op,executionLiquidity:liquidity||op.executionLiquidity},policy):null;}
  catch{return reject('ECONOMIC_COST_EVIDENCE_INVALID','PAPER_COST_CONTEXT_INVALID');}
  if(projection&&![projection.entry,projection.slippagePct].every(Number.isFinite))return reject('ECONOMIC_COST_EVIDENCE_INVALID','PAPER_COST_CALCULATION_NON_FINITE');
  const entry=fillPrice??projection?.entry??(liquidity?.accepted&&Number.isFinite(liquidity.expectedPrice)&&liquidity.expectedPrice>0?liquidity.expectedPrice:reference);
  const contract=exchange||{filters:op.featuresSnapshot?.exchangeFilters||[]};
  const target=require('./live-orders').initialTarget(entry,stop,op.direction,policy,op.strategy,contract,plannedTarget,op.exitTargetConstraint??op.featuresSnapshot?.exitTargetConstraint);
  const unit=(entry-stop)*sign,initialRiskUsd=unit*qty;
  Object.assign(diagnostic,{expectedEntryPrice:entry,projectedFill:projection?.entry??entry,finalFill:fillPrice??null,targetPrice:Number.isFinite(target)?target:null,
    initialRiskPerUnit:unit,initialRiskUsd,feeRatePct:fee.ratePct,feeSource:fee.source,projectedPaperCost:projection?.cost??null,
    plannedTargetDistance:(plannedTarget-entry)*sign,targetDistance:Number.isFinite(target)?(target-entry)*sign:null,
    exitTargetConstraint:op.exitTargetConstraint??op.featuresSnapshot?.exitTargetConstraint??null});
  // These inputs were already rejected below. Classify them before attempting
  // to price impossible exit legs, without changing any admission threshold.
  if(!sign||![reference,entry,stop,qty,minimum].every(v=>Number.isFinite(v)&&v>0)||!(initialRiskUsd>0))
    return reject('ECONOMIC_GEOMETRY_INVALID','ENTRY_STOP_QUANTITY_OR_MINIMUM_INVALID');
  if(!Number.isFinite(target)&&Number.isFinite(plannedTarget)&&plannedTarget>0&&(plannedTarget-entry)*sign<=0)
    return reject('ECONOMIC_TARGET_ALREADY_REACHED','PLANNED_TARGET_AT_OR_BEHIND_FILL');
  if(!(Number.isFinite(target)&&target>0))return reject('ECONOMIC_GEOMETRY_INVALID','TARGET_RESOLUTION_INVALID');
  if((target-entry)*sign<=0)return reject('ECONOMIC_TARGET_ALREADY_REACHED','QUANTIZED_TARGET_AT_OR_BEHIND_FILL');
  let reserve=require('./paper-costs').exitSlippageReserve({...op,referenceTarget:target},policy,qty,now);
  const rules=policy.strategyPolicies?.[op.strategy]||{};let fraction=Number(rules.partialAtR)>0?Number(rules.partialFraction):0;
  Object.assign(diagnostic,{partialAtR:rules.partialAtR,partialFraction:fraction,partialPrice:entry+sign*unit*Number(rules.partialAtR||0)});
  if((!Number.isFinite(fraction)||fraction<0||fraction>=1))return reject('ECONOMIC_EXIT_PLAN_INVALID','PARTIAL_FRACTION_INVALID');
  let partialQuantity=qty*fraction,quantityBasis='ESTIMATED_FRACTION';
  if(Object.hasOwn(arguments[2]||{},'quantity')&&policy.strategyRevision===REVISION&&fraction>0&&(contract.step||contract.filters?.some(f=>['LOT_SIZE','MARKET_LOT_SIZE'].includes(f.filterType)))){
    try{partialQuantity=require('./live-orders').strategyPartialQuantity({quantity:qty,remainingQuantity:qty,exchangeSnapshot:contract},fraction).quantity;fraction=partialQuantity/qty;quantityBasis='QUANTIZED_INITIAL_QUANTITY';}
    catch{return reject('ECONOMIC_PARTIAL_QUANTITY_INVALID','PARTIAL_OR_REMAINDER_BELOW_EXCHANGE_LIMITS');}
  }
  const partialPrice=entry+sign*unit*Number(rules.partialAtR||0);
  Object.assign(diagnostic,{partialFraction:fraction,partialQuantity,finalQuantity:qty-partialQuantity,quantityBasis,partialPrice,
    targetMinusPartial:(target-partialPrice)*sign,finalTargetGrossR:(target-entry)*sign/unit});
  if(fraction>0&&(target-partialPrice)*sign<=0)return reject('ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL','TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL');
  const finalGrossTargetProfitUsd=(target-entry)*sign*qty;
  const exitLegs=[...(fraction>0?[{kind:'PARTIAL',price:partialPrice,quantity:qty*fraction}]:[]),{kind:'FINAL',price:target,quantity:qty*(1-fraction)}].map(leg=>({...leg,estimatedFeeUsd:leg.price*leg.quantity*n(fee.ratePct)/100,
    slippage:require('./paper-costs').exitSlippageReserve({...op,referenceTarget:leg.price},policy,leg.quantity,now)}));
  reserve={...reserve,value:exitLegs.reduce((s,leg)=>s+leg.slippage.value,0),allocation:'PER_LEG_PRICE_AND_QUANTITY'};
  const coefficients=exitPlanCoefficients({...rules,partialFraction:fraction},sign,stop,target,n(fee.ratePct)/100,reserve.ratePct/100);
  const grossTargetProfitUsd=(coefficients.grossA*entry+coefficients.grossB)*qty,grossRiskReward=grossTargetProfitUsd/initialRiskUsd;
  const expectedEntryFeeUsd=entryCommission??entry*qty*n(fee.ratePct)/100,expectedExitFeeUsd=(partialPrice*fraction+target*(1-fraction))*qty*n(fee.ratePct)/100;
  const expectedEntrySlippageUsd=Math.max(0,(entry-reference)*sign)*qty;
  const funding=fundingReserve(op,policy,entry*qty,now);
  const expectedRoundTripCostsUsd=expectedEntryFeeUsd+expectedExitFeeUsd+reserve.value+funding.value;
  const expectedNetTargetProfitUsd=grossTargetProfitUsd-expectedRoundTripCostsUsd,expectedNetTargetR=expectedNetTargetProfitUsd/initialRiskUsd;
  const evidence={at:now,mode,entryReference:reference,priceReference:reference,stopPrice:stop,plannedTarget,projectedFill:projection?.entry??entry,finalFill:fillPrice??null,expectedEntryPrice:entry,targetPrice:target,quantity:qty,finalQuantity:qty*(1-fraction),minRiskReward:minimum,grossRiskReward,grossTargetProfitUsd,initialRiskUsd,expectedEntryFeeUsd,expectedExitFeeUsd,expectedEntrySlippageUsd,entrySlippageAccounting:'INCLUDED_IN_PROJECTED_FILL_NOT_DEDUCTED_TWICE',projectedPaperCost:projection?.cost??null,exitSlippageReserve:reserve,expectedExitSlippageUsd:reserve.value,expectedFundingCostUsd:funding.estimated,fundingStatus:funding.status,fundingReason:funding.reason,fundingReserve:funding,expectedRoundTripCostsUsd,expectedNetTargetProfitUsd,expectedNetTargetR,feeRatePct:fee.ratePct,feeSource:fee.source,entrySlippageSource:projection?.cost.model??liquidity?.source??'REFERENCE_ONLY',exitSlippageSource:reserve.method,liquidityAt:liquidity?.at??null,omittedComponents:['ACTUAL_FUTURE_FUNDING_UNKNOWN']};
  {
    const stopReserve=require('./paper-costs').exitSlippageReserve({...op,referenceTarget:stop},policy,qty,now).value;
    const entryExitReserve=require('./paper-costs').exitSlippageReserve({...op,referenceTarget:entry},policy,qty*(1-fraction),now).value;
    evidence.netOutcomes=netOutcomeComparison({gain:expectedNetTargetProfitUsd,loss:initialRiskUsd+expectedEntryFeeUsd+stop*qty*n(fee.ratePct)/100+stopReserve+funding.value,
      entryNotional:entry*qty,targetNotional:(partialPrice*fraction+target*(1-fraction))*qty,stopNotional:stop*qty});
    evidence.netOutcomes.funding=funding.status;
    evidence.exitPlan={model:'FAVORABLE_PATH_NOT_EXPECTANCY',legs:exitLegs,partialFraction:fraction,partialQuantity,quantityBasis,partialAtR:rules.partialAtR,partialPrice:fraction?partialPrice:null,finalFraction:1-fraction,finalTargetGrossR:finalGrossTargetProfitUsd/initialRiskUsd,
      stopScenarioNetR:(-initialRiskUsd-expectedEntryFeeUsd-stop*qty*n(fee.ratePct)/100-stopReserve-funding.value)/initialRiskUsd,
      partialThenBreakEvenGrossR:fraction*Number(rules.partialAtR||0),partialThenEntryNetR:(fraction*Number(rules.partialAtR||0)*initialRiskUsd-expectedEntryFeeUsd-(partialPrice*fraction+entry*(1-fraction))*qty*n(fee.ratePct)/100-(exitLegs.find(leg=>leg.kind==='PARTIAL')?.slippage.value||0)-entryExitReserve-funding.value)/initialRiskUsd,
      partialThenOriginalStopNetR:(fraction*Number(rules.partialAtR||0)*initialRiskUsd-(1-fraction)*initialRiskUsd-expectedEntryFeeUsd-(partialPrice*fraction+stop*(1-fraction))*qty*n(fee.ratePct)/100-(exitLegs.find(leg=>leg.kind==='PARTIAL')?.slippage.value||0)-(1-fraction)*stopReserve-funding.value)/initialRiskUsd,
      alternativeScenario:'PARTIAL_THEN_EXIT_AT_ENTRY_NOT_GUARANTEED_BREAK_EVEN_FILL',stopChanges:'NO_FILL_FEE_UNTIL_EXECUTED',slippageAllocation:'PER_LEG_PRICE_AND_QUANTITY',funding:funding.status};
    evidence.exitPlan.breakEvenEnabled=rules.breakEvenEnabled!==false;
    evidence.exitPlan.breakEvenStopR=Number(rules.breakEvenStopR??0);
    if(fraction>0&&qty>0&&initialRiskUsd>0&&rules.breakEvenEnabled!==false){
      const buffer=breakEvenBuffer({strategy:op.strategy,stopPrice:stop,entryPrice:entry,quantity:qty,remainingQuantity:qty*(1-fraction),entryFee:expectedEntryFeeUsd,side:op.direction,policySnapshot:policy,thesis:{opportunity:op,liveFeeEstimate:fee}});
      if(buffer!=null){
        const raw=entry+sign*buffer,tick=contract.tick||contract.filters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize;
        const be=tick?Number(require('./binance').quantize(raw,tick,'round')):raw,q=qty*(1-fraction);
        const slip=require('./paper-costs').exitSlippageReserve({...op,referenceTarget:be},policy,q,now).value;
        evidence.exitPlan.costAdjustedBreakEvenPrice=be;
        evidence.exitPlan.partialThenProtectedBreakEvenNetR=(fraction*Number(rules.partialAtR)*initialRiskUsd+(be-entry)*sign*q-expectedEntryFeeUsd-exitLegs[0].estimatedFeeUsd-be*q*n(fee.ratePct)/100-exitLegs[0].slippage.value-slip-funding.value)/initialRiskUsd;
        evidence.exitPlan.breakEvenScenario='CONDITIONAL_ON_CONFIRMED_PARTIAL_AND_REPLACEMENT_NO_GAP_GUARANTEE';
      }
    }
  }
  if(![expectedRoundTripCostsUsd,expectedNetTargetR,grossRiskReward].every(Number.isFinite))return reject('ECONOMIC_COST_EVIDENCE_INVALID','COST_CALCULATION_NON_FINITE',evidence);
  const rule=criterion(policy,op.strategy);evidence.admissionCriterion=rule;
  if(rule.kind==='NET_GAIN_LOSS'){
    const outcomes=evidence.netOutcomes;
    if(!(rule.minimum>0&&outcomes.estimatedNetTargetGainUsd>0&&outcomes.estimatedNetStopLossUsd>0&&outcomes.netGainLossRatio>=rule.minimum))
      return reject('NET_RISK_REWARD_INSUFFICIENT','NET_GAIN_LOSS_BELOW_MINIMUM',evidence);
  }else if(rule.kind==='WEIGHTED_EXIT_PLAN_POSITIVE_NET'){
    if(!(expectedNetTargetProfitUsd>0&&evidence.netOutcomes.estimatedNetStopLossUsd>0))return {accepted:false,reason:'NET_RISK_REWARD_INSUFFICIENT',evidence};
  }else if(rule.kind==='SEPTEMBER_GEOMETRIC_COST_AWARE'){
    // September admitted the final geometric target, not a second 1.5 net R
    // or V8 W/L floor. Modern costs still evaluate every planned exit leg.
    evidence.finalTargetGrossRiskReward=finalGrossTargetProfitUsd/initialRiskUsd;
    if(evidence.finalTargetGrossRiskReward<minimum)return {accepted:false,reason:'REJECTED_LOW_RR',evidence};
    if(!(expectedNetTargetProfitUsd>0))return {accepted:false,reason:'NET_RISK_REWARD_INSUFFICIENT',evidence};
  }else{
    if(grossRiskReward<minimum)return {accepted:false,reason:'REJECTED_LOW_RR',evidence};
    if(!(expectedNetTargetProfitUsd>0)||expectedNetTargetR<minimum)return {accepted:false,reason:'NET_RISK_REWARD_INSUFFICIENT',evidence};
  }
  const protection=require('./pullback-objective').protection(op,evidence,policy,contract);
  if(!protection.valid)return reject(protection.reason,protection.reason,{...evidence,continuationProtection:protection});
  if(require('./pullback-objective').isContinuation(op))evidence.continuationProtection=protection;
  return {accepted:true,evidence};
}
module.exports={REVISION,netMinimums,criterion,outcomeCoefficients,liveFeeEstimate,breakEvenBuffer,economicViability,exitPlanCoefficients,netOutcomeComparison};
