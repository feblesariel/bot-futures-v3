const db=require('../models');
const {Op}=require('sequelize');
const {StrategyEngine}=require('./strategies');
const scoring=require('./scoring');
const {mergePolicy}=require('./policy');
const n=value=>Number(value||0);
class ShadowService{
  constructor(portfolio){this.portfolio=portfolio;this.open=new Map();this.strategies=new StrategyEngine();}
  async load(){const bot=await db.Configuration.findOne({where:{singletonKey:1}});this.open.clear();const decisions=await db.Decision.findAll({where:{mode:bot.mode,settlementAsset:bot.settlementAsset,status:'SHADOW_OPEN'}});for(const item of decisions)this.open.set(item.symbol,item);}
  async considerMarket({symbol,regime,features,market,bot,portfolio,positions,featureMap}){
    if(!bot.policy.shadowEnabled||!bot.challenger?.version||this.open.has(symbol))return [];
    const policy=mergePolicy({...bot.policy,settlementAsset:bot.settlementAsset||'USDT',strategyPolicies:bot.challenger.strategyPolicies||bot.policy.strategyPolicies,minScore:bot.challenger.minScore||bot.policy.minScore}),detected=this.strategies.detect(symbol,regime,features,market,policy),created=[];
    for(const raw of detected){const op=scoring.score(raw,{weights:bot.challenger.scoringWeights||{}});if(op.score<n(policy.minScore))continue;const recent=await db.Decision.findOne({where:{mode:bot.mode,symbol,strategy:op.strategy,status:'SHADOW_CLOSED',createdAt:{[Op.gte]:new Date(Date.now()-30*60000)}},order:[['id','DESC']]});if(recent)continue;const plan=this.portfolio.plan(op,policy,portfolio,positions,featureMap,market);if(!plan.accepted)continue;const slip=n(policy.paperSlippagePct)/100,entry=n(op.entryReference)*(op.direction==='LONG'?1+slip:1-slip),fee=entry*n(plan.quantity)*n(policy.paperFeePct)/100,record=await db.Decision.create({mode:bot.mode,cycleId:'SHADOW',symbol:op.symbol,settlementAsset:policy.settlementAsset,strategy:op.strategy,direction:op.direction,regime:op.regime,status:'SHADOW_OPEN',score:op.score,reasons:{items:['Thesis independiente del Challenger; cero órdenes Binance.']},features:op.featuresSnapshot,scoreBreakdown:op.scoreBreakdown,proposal:{entry,stop:op.stopPrice,target:op.targetCandidates[0],quantity:plan.quantity,riskUsd:plan.riskUsd,entryFee:fee,version:bot.challenger.version,opportunity:op},portfolio:{mode:'SHADOW',riskPct:plan.riskPct},validUntil:new Date(op.validUntil)});this.open.set(op.symbol,record);created.push(record);}
    return created;
  }
  async consider(){return null;}
  async onPrice(symbol,current){const record=this.open.get(symbol);if(!record)return;const plan=record.proposal||{},entry=n(plan.entry),stop=n(plan.stop),target=n(plan.target),long=record.direction==='LONG',stopHit=long?n(current)<=stop:n(current)>=stop,targetHit=long?n(current)>=target:n(current)<=target;if(!stopHit&&!targetHit)return;const policy=mergePolicy((await db.Configuration.findOne({where:{singletonKey:1}})).policy),slip=n(policy.paperSlippagePct)/100,exit=n(current)*(long?1-slip:1+slip),quantity=n(plan.quantity),gross=(exit-entry)*quantity*(long?1:-1),fees=n(plan.entryFee)+exit*quantity*n(policy.paperFeePct)/100,net=gross-fees;await record.update({status:'SHADOW_CLOSED',portfolio:{mode:'SHADOW',exitPrice:exit,closeReason:stopHit?'STOP_LOSS':'TAKE_PROFIT',netPnl:net,fees,realizedR:net/Math.max(.0000001,n(plan.riskUsd)),closedAt:new Date().toISOString(),ordersSent:0}});this.open.delete(symbol);}
  async summary(mode='PAPER'){const bot=await db.Configuration.findOne({where:{singletonKey:1}});const rows=await db.Decision.findAll({where:{mode,settlementAsset:bot.settlementAsset,status:'SHADOW_CLOSED'},order:[['id','DESC']],limit:500});return {open:this.open.size,closed:rows.length,netPnl:rows.reduce((sum,row)=>sum+n(row.portfolio?.netPnl),0),averageR:rows.length?rows.reduce((sum,row)=>sum+n(row.portfolio?.realizedR),0)/rows.length:0,ordersSent:0,livePositions:0};}
}
module.exports=ShadowService;
