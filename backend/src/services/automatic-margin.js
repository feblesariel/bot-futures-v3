const finite=value=>value!=null&&Number.isFinite(Number(value));
const positive=value=>finite(value)?Math.max(0,Number(value)):0;
const MODEL='RISK_CAPACITY_AND_OPERATING_COSTS_V1';

function availableCapital(portfolio){
  if(![portfolio.capital,portfolio.freeCapital].every(finite))return 0;
  return Math.max(0,Math.min(Number(portfolio.freeCapital),Number(portfolio.capital)-positive(portfolio.usedMargin),
    ...['accountAvailable','availableCapital'].filter(key=>portfolio[key]!=null).map(key=>finite(portfolio[key])?Number(portfolio[key]):0)));
}
function feeRate(policy,exchange={}){
  try{
    const fee=require('./live-fees').liveFeeEstimate(null,policy.liveFeeEstimatePct??0.06).ratePct;
    return Math.max(fee,positive(exchange.accountCapabilities?.feeEstimate?.ratePct),positive(policy.paperFeePct));
  }catch{return NaN;}
}
// Reserve costs of this exposure, never a percentage of unused capital or a
// hypothetical future slot. Entry slippage is already in projected fill.
function exitCostPerQty(op,policy,price,rate,now=Date.now()){
  const sign=op.direction==='SHORT'?-1:1,stop=positive(op.stopPrice??op.invalidationPrice)||price;
  const target=positive(op.referenceTarget??op.targetCandidates?.[0])||price;
  const rules=policy.strategyPolicies?.[op.strategy]||{},fraction=positive(rules.partialAtR)?positive(rules.partialFraction):0;
  const cost=exitPrice=>exitPrice*rate/100+require('./paper-costs').exitSlippageReserve({...op,referenceTarget:exitPrice},policy,1,now).value;
  const partial=price+sign*Math.abs(price-stop)*positive(rules.partialAtR);
  const exit=Math.max(cost(stop),fraction>0&&fraction<1?fraction*cost(partial)+(1-fraction)*cost(target):cost(target));
  const next=Number(op.nextFundingTime),interval=Number(op.fundingIntervalHours)*3600000,minutes=Number(rules.maxHoldingMinutes);
  const events=op.funding!=null&&next>now&&interval>0&&minutes>0&&next<=now+minutes*60000?1+Math.floor((now+minutes*60000-next)/interval):0;
  return exit+price*Math.max(0,sign*Number(op.funding||0))*events;
}
function existingOperatingCosts(positions,policy,now){
  return positions.filter(p=>p.status!=='CLOSED').reduce((sum,p)=>{
    const qty=positive(p.remainingQuantity??p.quantity),price=positive(p.currentPrice??p.entryPrice);
    if(!qty||!price)return sum;
    const snapshot=p.policySnapshot||policy,op={...p.thesis?.opportunity,symbol:p.symbol,strategy:p.strategy,direction:p.side,
      stopPrice:p.currentStop??p.stopPrice,referenceTarget:p.targetPrice};
    const rate=Math.max(feeRate(snapshot),positive(p.thesis?.liveFeeEstimate?.ratePct),positive(p.thesis?.economicViability?.feeRatePct));
    return sum+qty*exitCostPerQty(op,snapshot,price,rate,now);
  },0);
}
function costContext(op,policy,portfolio,positions,exchange,{fillPrice,entryDebitPerQty,feeRatePct,now=Date.now()}={}){
  const price=positive(fillPrice)||positive(op.entryReference),rate=feeRatePct??feeRate(policy,exchange);
  const debit=entryDebitPerQty??price*rate/100+Math.max(0,(price-Number(op.entryReference))*(op.direction==='SHORT'?-1:1));
  const existing=existingOperatingCosts(positions,policy,now),available=availableCapital(portfolio);
  const exit=exitCostPerQty(op,policy,price,rate,now);
  return {model:MODEL,available,existingOperatingCosts:existing,budget:Math.max(0,available-existing),
    fillPrice:price,entryDebitPerQty:debit,exitCostPerQty:exit,technicalCostPerQty:debit+exit};
}
function allocate(op,policy,portfolio,positions,exchange,{quantity,price=op.entryReference,...options}){
  const costs=costContext(op,policy,portfolio,positions,exchange,options);
  if(![quantity,price,costs.fillPrice,costs.technicalCostPerQty,Number(policy.maxLeverage)].every(Number.isFinite)||quantity<=0||price<=0||costs.fillPrice<=0||costs.technicalCostPerQty<0||!Number.isInteger(Number(policy.maxLeverage))||Number(policy.maxLeverage)<1)
    return {...costs,accepted:false,reason:'REJECTED_INSUFFICIENT_CAPITAL'};
  const lot=exchange.filters?.find(f=>f.filterType==='MARKET_LOT_SIZE'&&Number(f.stepSize)>0)||exchange.filters?.find(f=>f.filterType==='LOT_SIZE');
  const step=lot?.stepSize||exchange.step||'0.001',floor=value=>{
    if(!(value>0))return 0;
    let qty=Number(require('./binance').quantize(value,step,'floor'));
    if(qty>value){const lower=Math.max(0,qty-Number(step));qty=lower>0?Number(require('./binance').quantize(lower,step,'floor')):0;}
    return qty;
  };
  const desired=floor(Math.min(quantity,positive(lot?.maxQty)||quantity));
  const brackets=exchange.brackets?.length?exchange.brackets:[{notionalFloor:0,notionalCap:Infinity,initialLeverage:policy.maxLeverage,maintMarginRatio:.005}];
  const stopPct=Math.abs(costs.fillPrice-Number(op.stopPrice??op.invalidationPrice))/costs.fillPrice;
  if(!Number.isFinite(stopPct))return {...costs,accepted:false,reason:'REJECTED_LIQUIDATION_SAFETY'};
  let best=null,safe=false;
  for(let leverage=1;leverage<=Number(policy.maxLeverage);leverage++)for(const bracket of brackets){
    if(leverage>Number(bracket.initialLeverage))continue;
    const maintenance=Number(bracket.maintMarginRatio??bracket.maintMarginRate??.005);
    if(stopPct*Number(policy.liquidationSafetyMultiple??1.5)>=Math.max(0,1/leverage-maintenance))continue;
    safe=true;
    // q <= min(qRisk, (available - existingExitCosts) /
    //   (fill / leverage + entryDebitPerQty + exitCostPerQty)).
    const unit=costs.fillPrice/leverage+costs.technicalCostPerQty;
    let qty=floor(Math.min(desired,costs.budget/unit,Number(bracket.notionalCap)/costs.fillPrice));
    if(qty*costs.fillPrice>=Number(bracket.notionalCap))qty=floor(Math.max(0,qty-Number(step)));
    if(qty<=0||qty*costs.fillPrice<Number(bracket.notionalFloor)||qty*unit>costs.budget+1e-8)continue;
    const result={...costs,accepted:true,quantity:qty,leverage,margin:qty*Number(price)/leverage,
      projectedMargin:qty*costs.fillPrice/leverage,technicalBuffer:qty*costs.technicalCostPerQty,
      bindingConstraint:qty<desired?'AVAILABLE_CAPITAL':null};
    if(!best||qty>best.quantity)best=result;
    // First integer financing the whole authorized quantity is the minimum.
    if(qty===desired)return result;
  }
  return best||{...costs,accepted:false,reason:safe?'REJECTED_INSUFFICIENT_CAPITAL':'REJECTED_LIQUIDATION_SAFETY'};
}
module.exports={MODEL,feeRate,availableCapital,exitCostPerQty,existingOperatingCosts,costContext,allocate};
