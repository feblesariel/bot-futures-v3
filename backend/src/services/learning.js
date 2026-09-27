const db=require('../models');
const {Op}=require('sequelize');
const n=value=>Number(value||0);
function bucket(value,size=10){const start=Math.floor(n(value)/size)*size;return `${start}-${start+size-1}`;}
function volatilityBucket(value){return n(value)<.3?'LOW':n(value)>1.5?'HIGH':'NORMAL';}
function summarize(key,items,minimumSampleSize,halfLifeDays){let weight=0,weightedR=0,weightedNet=0,wins=0,grossWins=0,grossLoss=0;const now=Date.now();for(const p of items){const age=Math.max(0,(now-new Date(p.closedAt).getTime())/86400000),w=Math.pow(.5,age/Math.max(1,halfLifeDays));weight+=w;weightedR+=n(p.realizedR)*w;weightedNet+=n(p.netPnl)*w;if(n(p.netPnl)>0){wins++;grossWins+=n(p.netPnl);}else grossLoss+=Math.abs(n(p.netPnl));}return {key,count:items.length,effectiveSample:Number(weight.toFixed(2)),wins,winRate:items.length?wins/items.length*100:0,netPnl:items.reduce((s,x)=>s+n(x.netPnl),0),weightedNetPnl:weight?weightedNet/weight:0,expectancyR:items.length?items.reduce((s,x)=>s+n(x.realizedR),0)/items.length:0,weightedExpectancyR:weight?weightedR/weight:0,profitFactor:grossLoss?grossWins/grossLoss:null,eligibleForAdjustment:items.length>=minimumSampleSize};}
class LearningEngine{
  async stats(minimumSampleSize=50,policy={}){const limit=n(policy.learningWindowTrades||500),halfLife=n(policy.learningHalfLifeDays||90),rows=await db.Position.findAll({where:{mode:'PAPER',status:'CLOSED'},order:[['closedAt','DESC']],limit}),groups=new Map();for(const p of rows){const op=p.thesis?.opportunity||{},regime=op.regime||'UNKNOWN',volatility=volatilityBucket(op.volatility),score=bucket(op.score),settlement=p.settlementAsset||op.settlementAsset||'USDT';for(const key of [`strategy:${p.strategy}`,`regime:${regime}`,`symbol:${p.symbol}`,`settlement:${settlement}`,`direction:${p.side}`,`volatility:${volatility}`,`score:${score}`,`strategy_regime:${p.strategy}:${regime}`,`strategy_regime_direction:${p.strategy}:${regime}:${p.side}`]){if(!groups.has(key))groups.set(key,[]);groups.get(key).push(p);}}return [...groups].map(([key,items])=>summarize(key,items,minimumSampleSize,halfLife));}
  adjustment(stats,op){const keys=[`strategy_regime_direction:${op.strategy}:${op.regime}:${op.direction}`,`strategy_regime:${op.strategy}:${op.regime}`,`strategy:${op.strategy}`],eligible=keys.map(key=>stats.find(x=>x.key===key&&x.eligibleForAdjustment)).filter(Boolean),expectancy=eligible.length?eligible.reduce((s,x)=>s+n(x.weightedExpectancyR),0)/eligible.length:0,points=Math.max(-5,Math.min(5,Math.round(expectancy*3*100)/100));return {points,multiplier:Math.max(.8,Math.min(1.05,1+expectancy*.1)),contexts:eligible.map(x=>x.key),sample:eligible.reduce((s,x)=>s+x.count,0)};}
  async range(mode,since){const rows=await db.Position.findAll({where:{mode,status:'CLOSED',closedAt:{[Op.gte]:since}}}),net=rows.reduce((s,x)=>s+n(x.netPnl),0),wins=rows.filter(x=>n(x.netPnl)>0),losses=rows.filter(x=>n(x.netPnl)<0),grossWin=wins.reduce((s,x)=>s+n(x.netPnl),0),grossLoss=Math.abs(losses.reduce((s,x)=>s+n(x.netPnl),0));return {trades:rows.length,wins:wins.length,losses:losses.length,netPnl:net,fees:rows.reduce((s,x)=>s+n(x.fees),0),funding:rows.reduce((s,x)=>s+n(x.funding),0),slippage:rows.reduce((s,x)=>s+n(x.actualSlippagePct),0),r:rows.reduce((s,x)=>s+n(x.realizedR),0),profitFactor:grossLoss?grossWin/grossLoss:null};}
  async report(mode,currentEquity=null){
    const now=Date.now(),today=new Date(new Date().toISOString().slice(0,10)+'T00:00:00Z');
    const [day,week,month,decisionGroups,opportunities,open,trades,bot]=await Promise.all([
      this.range(mode,today),this.range(mode,new Date(now-7*86400000)),this.range(mode,new Date(now-30*86400000)),
      db.Decision.findAll({
        attributes:['status',[db.sequelize.fn('COUNT',db.sequelize.col('id')),'count']],
        where:{createdAt:{[Op.gte]:today}},group:['status'],raw:true
      }),
      db.Decision.count({where:{createdAt:{[Op.gte]:today},opportunityId:{[Op.ne]:null}}}),
      db.Position.count({where:{mode,status:'OPEN_PROTECTED'}}),
      db.Position.findAll({where:{mode,status:'CLOSED',closedAt:{[Op.gte]:today}},order:[['closedAt','ASC']]}),
      db.Configuration.findOne()
    ]);
    const suppliedEquity=currentEquity!==null&&currentEquity!==undefined&&Number.isFinite(Number(currentEquity));
    const endingEquity=suppliedEquity?n(currentEquity):(mode==='PAPER'?n(bot?.paperBalance):null);
    const startingEquity=endingEquity===null?null:endingEquity-n(day.netPnl);
    let curve=startingEquity||0,peak=curve,maxDrawdown=0;
    const byStrategy=new Map();
    for(const trade of trades){
      curve+=n(trade.netPnl);peak=Math.max(peak,curve);maxDrawdown=Math.max(maxDrawdown,peak-curve);
      const key=trade.strategy||'UNKNOWN',item=byStrategy.get(key)||{strategy:key,trades:0,netPnl:0,r:0};
      item.trades++;item.netPnl+=n(trade.netPnl);item.r+=n(trade.realizedR);byStrategy.set(key,item);
    }
    const ranked=[...byStrategy.values()].sort((a,b)=>b.netPnl-a.netPnl);
    const decisions=Object.fromEntries(decisionGroups.map(row=>[row.status,n(row.count)]));
    return {...day,today:day,days7:week,days30:month,
      startingEquity,endingEquity,maxDrawdown,maxDrawdownPct:peak?maxDrawdown/peak*100:0,
      opportunities,
      executed:n(decisions.EXECUTED),
      rejected:Object.entries(decisions).filter(([status])=>status.startsWith('REJECTED')).reduce((sum,[,count])=>sum+n(count),0),
      topStrategy:ranked[0]||null,worstStrategy:ranked.length?ranked[ranked.length-1]:null,currentPositions:open};
  }
}
module.exports=LearningEngine;
