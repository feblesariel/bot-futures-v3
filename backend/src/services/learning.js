const db = require('../models');
const { Op } = require('sequelize');
const n = value => Number(value || 0);
function bucket(value, size = 10) { const start = Math.floor(n(value) / size) * size; return `${start}-${start + size - 1}`; }
function volatilityBucket(value) { return n(value) < .3 ? 'LOW' : n(value) > 1.5 ? 'HIGH' : 'NORMAL'; }
function summarize(key, items, minimumSampleSize, halfLifeDays, asOf=Date.now()) {
  let weight = 0, squaredWeight = 0, weightedR = 0, weightedNet = 0, wins = 0, losses = 0, grossWins = 0, grossLoss = 0;
  for (const p of items) {
    const age = Math.max(0, (asOf - new Date(p.closedAt).getTime()) / 86400000), w = Math.pow(.5, age / Math.max(1, halfLifeDays));
    weight += w; squaredWeight += w * w; weightedR += n(p.realizedR) * w; weightedNet += n(p.netPnl) * w;
    if (n(p.netPnl) > 0) { wins++; grossWins += n(p.netPnl); } else if(n(p.netPnl)<0) {losses++;grossLoss += Math.abs(n(p.netPnl));}
  }
  let curve = 0, peak = 0, maxDrawdown = 0;
  for (const p of [...items].sort((a, b) => new Date(a.closedAt) - new Date(b.closedAt))) { curve += n(p.netPnl); peak = Math.max(peak, curve); maxDrawdown = Math.max(maxDrawdown, peak - curve); }
  return { key, count: items.length, weightSum: Number(weight.toFixed(2)), effectiveSample: Number(weight.toFixed(2)), effectiveSampleSize: squaredWeight > 0 ? Number((weight * weight / squaredWeight).toFixed(2)) : 0, sampleMethod: 'KISH_DECAY_WEIGHTS_NOT_INDEPENDENCE', wins, averageWinner: wins ? grossWins/wins : null, averageLoser: losses ? -grossLoss/losses : null, winRate: items.length ? wins / items.length * 100 : 0, netPnl: items.reduce((s, p) => s + n(p.netPnl), 0), netR: items.reduce((s, p) => s + n(p.realizedR), 0), maxDrawdown, weightedNetPnl: weight ? weightedNet / weight : 0, expectancyR: items.length ? items.reduce((s, p) => s + n(p.realizedR), 0) / items.length : 0, weightedExpectancyR: weight ? weightedR / weight : 0, profitFactor: grossLoss ? grossWins / grossLoss : null, eligibleForAdjustment: items.length >= minimumSampleSize };
}
class LearningEngine {
  async closedTrades(policy = {}, filters = {}, attributes) {
    const mode = policy.mode || filters.environment || 'PAPER';
    // Technical PAPER_TEST/imported records may remain in financial history,
    // but cannot displace production-strategy observations in the sample window.
    const measurement=mode==='LIVE'&&policy.accountingPeriod?require('./measurement').measurementWhere({...policy,mode},'Position'):{};
    if(!policy.settlementAsset)delete measurement.settlementAsset;
    const where = { ...measurement, mode, status: 'CLOSED', netPnl:{[Op.ne]:null}, realizedR:{[Op.ne]:null}, managedByBot: true, strategy: { [Op.in]: Object.keys(require('./policy').strategyDefaults) } };
    if (mode === 'PAPER') { const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } }); where.paperGeneration = n(bot.paperGeneration); }
    if (policy.settlementAsset) where.settlementAsset = policy.settlementAsset;
    // A new execution/strategy design cannot inherit a historical edge from
    // trades sized and exited under a different model, even in one generation.
    const cohort=filters.strategyCohort===true;
    const requested=attributes?[...new Set([...attributes,'thesis','closeReason','fundingState'])]:attributes;
    // Score learning consumes these scalars, never the full entry/market/order
    // snapshots repeated in thesis. Keep the same nested shape for consumers.
    const projection=requested?.map(field=>field==='thesis'?[require('sequelize').literal("JSON_OBJECT('opportunity', JSON_OBJECT('regime', JSON_EXTRACT(`thesis`, '$.opportunity.regime'), 'score', JSON_EXTRACT(`thesis`, '$.opportunity.score'), 'volatility', JSON_EXTRACT(`thesis`, '$.opportunity.volatility')), 'commissionAccounting', JSON_OBJECT('status', JSON_EXTRACT(`thesis`, '$.commissionAccounting.status')))") ,'thesis']:field==='fundingState'?[require('sequelize').literal("JSON_OBJECT('accountingStatus', JSON_EXTRACT(`fundingState`, '$.accountingStatus'))"),'fundingState']:field);
    const window=n(policy.learningWindowTrades||500);
    // Cohort filtering belongs to Learning, never to financial accounting.
    // Project one scalar and read a bounded PK window: no JSON predicate plus
    // filesort, and no full policySnapshot in the learning sort buffer.
    const cohortProjection=cohort?[...(projection||['id','strategy','side','symbol','settlementAsset','closedAt','netPnl','realizedR','thesis','closeReason','fundingState']),
      [require('sequelize').literal("JSON_UNQUOTE(JSON_EXTRACT(`policySnapshot`, '$.strategyModel'))"),'strategyModel'],
      [require('sequelize').literal("JSON_UNQUOTE(JSON_EXTRACT(`policySnapshot`, '$.algorithmContract.operatingStrategyContract'))"),'strategyContract']]:projection;
    let rows;
    if(cohort){
      // A JSON generation predicate can make even ORDER BY id choose filesort.
      // MAX on the unfiltered PK is cheap; the following unordered ID interval
      // is bounded in rows independently of the optimizer's chosen access path.
      const ceiling=Number(await db.Position.max('id')),span=Math.min(5000,window*4);
      rows=ceiling>0?await db.Position.findAll({where:{...where,id:{[Op.between]:[Math.max(1,ceiling-span+1),ceiling]}},attributes:cohortProjection,limit:span}):[];
    }else rows=await db.Position.findAll({where,attributes:projection,order:[['closedAt','DESC']],limit:window});
    if(cohort)rows=rows.filter(p=>(p.get?.('strategyModel')??p.strategyModel)===require('./scalping').MODEL&&
      (p.get?.('strategyContract')??p.strategyContract)===require('./algorithm-contract').operatingStrategyContract).sort((a,b)=>new Date(b.closedAt)-new Date(a.closedAt)).slice(0,window);
    return rows.filter(p=>!['PENDING','FILL_UNKNOWN','UNKNOWN','INCONSISTENT'].includes(p.thesis?.commissionAccounting?.status)&&
      !['UNKNOWN','PENDING','INCONSISTENT'].includes(p.fundingState?.accountingStatus)&&
      !/^(SAFETY_|POST_FILL_RISK$|ENTRY_NOT_SENT$|PAPER_RECOVERY_MANUAL$)/.test(p.closeReason||''));
  }
  async status(policy = {}, statistics = null, analyzedAt = null) {
    if (statistics) {
      // Strategy groups partition the actual cached dataset; context groups
      // overlap, so adding their counts would inflate the learning sample.
      const groups = statistics.filter(item => item.key.startsWith('strategy:'));
      const sampleCount = groups.reduce((sum, item) => sum + item.count, 0);
      const largestStrategySample = Math.max(0, ...groups.map(item => item.count));
      const minimumSampleSize = Number(policy.minimumSampleSize ?? 50);
      return { state: !sampleCount ? 'NO_DATA' : groups.some(item => item.eligibleForAdjustment) ? 'ACTIVE' : 'COLLECTING', sampleCount, largestStrategySample, minimumSampleSize, windowTrades: n(policy.learningWindowTrades || 500), analyzedAt };
    }
    const rows = await this.closedTrades(policy, {strategyCohort:true}, ['strategy','closedAt']);
    const counts = new Map();
    for (const row of rows) counts.set(row.strategy, (counts.get(row.strategy) || 0) + 1);
    const largestStrategySample = Math.max(0, ...counts.values());
    const minimumSampleSize = Number(policy.minimumSampleSize ?? 50);
    return { state: !rows.length ? 'NO_DATA' : largestStrategySample >= minimumSampleSize ? 'ACTIVE' : 'COLLECTING', sampleCount: rows.length, largestStrategySample, minimumSampleSize, windowTrades: n(policy.learningWindowTrades || 500) };
  }
  async stats(minimumSampleSize = 50, policy = {}, filters = {}) {
    const rows = await this.closedTrades(policy, {...filters,strategyCohort:true}, ['strategy', 'side', 'symbol', 'settlementAsset', 'closedAt', 'netPnl', 'realizedR', 'thesis']);
    return this.statistics(rows,minimumSampleSize,policy,filters);
  }
  statistics(rows, minimumSampleSize = 50, policy = {}, filters = {}, asOf = Date.now()) {
    const groups = new Map();
    for (const p of rows) {
      if(p.mode&&p.mode!==(policy.mode||filters.environment||'PAPER'))continue;
      if(policy.settlementAsset&&p.settlementAsset&&p.settlementAsset!==policy.settlementAsset)continue;
      if((p.realizedR==null||!Number.isFinite(Number(p.realizedR))||new Date(p.closedAt).getTime()>asOf))continue;
      const op = p.thesis?.opportunity || {}, regime = op.regime || 'UNKNOWN', volatility = volatilityBucket(op.volatility), score = bucket(op.score), settlement = p.settlementAsset || op.settlementAsset || 'USDT';
      if (filters.direction && p.side !== filters.direction || filters.regime && regime !== filters.regime || filters.symbol && p.symbol !== filters.symbol || filters.scoreBucket && score !== filters.scoreBucket) continue;
      for (const key of [`strategy:${p.strategy}`, `regime:${regime}`, `symbol:${p.symbol}`, `settlement:${settlement}`, `direction:${p.side}`, `volatility:${volatility}`, `score:${score}`, `strategy_regime:${p.strategy}:${regime}`, `strategy_regime_direction:${p.strategy}:${regime}:${p.side}`]) { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(p); }
    }
    return [...groups].map(([key, items]) => ({...summarize(key,items,minimumSampleSize,n(policy.learningHalfLifeDays||90),asOf),...require('./learning-confidence').confidence(items,n(policy.learningHalfLifeDays||90),asOf),environment:policy.mode||filters.environment||'PAPER',settlementAsset:policy.settlementAsset,confidenceAware:policy.learningConfidenceAware!==false}));
  }
  adjustment(stats, op) {
    if(stats.some(item=>item.confidenceAware!==false)){
      const keys=[`strategy_regime_direction:${op.strategy}:${op.regime}:${op.direction}`,`strategy_regime:${op.strategy}:${op.regime}`,`strategy:${op.strategy}`];
      const evidence=keys.map(key=>stats.find(x=>x.key===key&&x.eligibleForAdjustment&&x.clusterCount>=10&&x.effectiveSampleSize>=20&&x.confidenceInterval)).find(Boolean);
      const interval=evidence?.confidenceInterval,robust=interval&&(interval[0]>0||interval[1]<0),expectancy=robust?evidence.weightedExpectancyR:0;
      return {points:Math.max(-5,Math.min(5,expectancy*3)),multiplier:Math.max(.8,Math.min(1.05,1+expectancy*.1)),contexts:evidence?[evidence.key]:[],sample:evidence?.count||0,confidenceInterval:interval||null,clusterCount:evidence?.clusterCount||0,independentSamples:false,method:'CONFIDENCE_AWARE_SYMBOL_DAY',robust:Boolean(robust)};
    }
    const keys = [`strategy_regime_direction:${op.strategy}:${op.regime}:${op.direction}`, `strategy_regime:${op.strategy}:${op.regime}` , `strategy:${op.strategy}`];
    const eligible = keys.map(key => stats.find(x => x.key === key && x.eligibleForAdjustment)).filter(Boolean), expectancy = eligible.length ? eligible.reduce((s, x) => s + n(x.weightedExpectancyR), 0) / eligible.length : 0;
    // These three groups are nested subsets of the same strategy dataset.
    // Their union has max(count), never sum(count); ESS is descriptive only.
    return { points: Math.max(-5, Math.min(5, Math.round(expectancy * 300) / 100)), multiplier: Math.max(.8, Math.min(1.05, 1 + expectancy * .1)), contexts: eligible.map(x => x.key), sample: Math.max(0, ...eligible.map(x => x.count)), overlappingContextCount: eligible.length, independentSamples: false, contextEvidence: eligible.map(x => ({ key: x.key, count: x.count, weightSum: x.weightSum, effectiveSampleSize: x.effectiveSampleSize })) };
  }
  async range(mode, since, financialWhere = {}) {
    const rows = await db.Position.findAll({ where: { mode, managedByBot: true, status: 'CLOSED', closedAt: { [Op.gte]: since }, ...financialWhere } }), net = rows.reduce((s, x) => s + n(x.netPnl), 0), wins = rows.filter(x => n(x.netPnl) > 0), losses = rows.filter(x => n(x.netPnl) < 0), grossWin = wins.reduce((s, x) => s + n(x.netPnl), 0), grossLoss = Math.abs(losses.reduce((s, x) => s + n(x.netPnl), 0));
    const analysis=require('./trade-analytics').closedTradeAnalysis(rows);
    const pending = rows.filter(x=>['PENDING','FILL_UNKNOWN'].includes(x.thesis?.commissionAccounting?.status));
    const liveBreakdown=mode==='LIVE'?{grossPnl:rows.reduce((sum,x)=>sum+n(x.grossPnl),0),nativeFees:require('./commissions').nativeTotals(rows.flatMap(x=>x.thesis?.commissionAccounting?.commissions||[])),settlementValuedFees:rows.reduce((sum,x)=>sum+(x.fees==null?n(x.thesis?.commissionAccounting?.knownConvertedTotal):n(x.fees)),0),pendingFees:pending.flatMap(x=>x.thesis?.commissionAccounting?.commissions?.filter(c=>c.status==='PENDING')||[])}:{};
    if (pending.length) return {analysis,...liveBreakdown,trades:rows.length,valuationPending:pending.length,wins:null,losses:null,netPnl:null,fees:null,r:null,profitFactor:null,funding:rows.reduce((sum,x)=>sum+n(x.funding),0)};
    return {analysis,...liveBreakdown,trades: rows.length, wins: wins.length, losses: losses.length, netPnl: net, fees: rows.reduce((s, x) => s + n(x.fees), 0), funding: rows.reduce((s, x) => s + n(x.funding), 0), slippage: rows.reduce((s, x) => s + n(x.actualSlippagePct), 0), r: rows.reduce((s, x) => s + n(x.realizedR), 0), profitFactor: grossLoss ? grossWin / grossLoss : null };
  }
  async report(mode, currentEquity = null) {
    const financial = currentEquity && typeof currentEquity === 'object' ? currentEquity : null;
    const bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
    const scope = { settlementAsset: bot.settlementAsset }; if (mode === 'PAPER') scope.paperGeneration = n(bot.paperGeneration);
    const now = Date.now(), today = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
    const [day, week, month, groups, opportunities, open, trades] = await Promise.all([
      this.range(mode, today, scope), this.range(mode, new Date(now - 7 * 86400000), scope), this.range(mode, new Date(now - 30 * 86400000), scope),
      db.Decision.findAll({ attributes: ['status', [db.sequelize.fn('COUNT', db.sequelize.col('id')), 'count']], where: { mode, settlementAsset: bot.settlementAsset, createdAt: { [Op.gte]: today } }, group: ['status'], raw: true }),
      // Repeated observations/rearms of a thesis are one opportunity, even
      // though their distinct Decisions remain available for score analysis.
      db.Decision.count({ distinct: true, col: 'opportunityId', where: { mode, settlementAsset: bot.settlementAsset, createdAt: { [Op.gte]: today }, opportunityId: { [Op.ne]: null } } }),
      db.Position.count({ where: { mode, managedByBot: true, status: 'OPEN_PROTECTED', ...scope } }),
      db.Position.findAll({ where: { mode, managedByBot: true, status: 'CLOSED', closedAt: { [Op.gte]: today }, ...scope }, order: [['closedAt', 'ASC']] }),
    ]);
    const endingEquity = financial ? n(financial.botEquity) : currentEquity !== null && Number.isFinite(Number(currentEquity)) ? n(currentEquity) : mode === 'PAPER' ? n(bot.paperBalance) : null;
    const startingEquity = financial ? n(financial.dailyStartBotEquity) : endingEquity === null || day.netPnl === null ? null : endingEquity - day.netPnl;
    let curve = startingEquity || 0, peak = curve, maxDrawdown = 0;
    const byStrategy = new Map();
    for (const trade of trades) { curve += n(trade.netPnl); peak = Math.max(peak, curve); maxDrawdown = Math.max(maxDrawdown, peak - curve); const key = trade.strategy || 'UNKNOWN', item = byStrategy.get(key) || { strategy: key, trades: 0, netPnl: 0, r: 0 }; item.trades++; item.netPnl += n(trade.netPnl); item.r += n(trade.realizedR); byStrategy.set(key, item); }
    const ranked = [...byStrategy.values()].sort((a, b) => b.netPnl - a.netPnl), decisions = Object.fromEntries(groups.map(row => [row.status, n(row.count)]));
    return { ...day, today: day, days7: week, days30: month, startingEquity, endingEquity, equityEstimated:Boolean(financial?.botEquityEstimated), financialDailyPnl: financial && !financial.botEquityEstimated ? n(financial.dailyPnl) : null, financialWeeklyPnl: financial && !financial.botEquityEstimated ? n(financial.weeklyPnl) : null, botDrawdownPct: financial ? n(financial.drawdownPct) : null, maxDrawdown:day.valuationPending?null:maxDrawdown, maxDrawdownPct: day.valuationPending?null:peak ? maxDrawdown / peak * 100 : 0, opportunities, executed: n(decisions.EXECUTED), rejected: Object.entries(decisions).filter(([status]) => status.startsWith('REJECTED')).reduce((sum, [, count]) => sum + n(count), 0), topStrategy: day.valuationPending?null:ranked[0] || null, worstStrategy: day.valuationPending?null:ranked.at(-1) || null, currentPositions: open };
  }
}
module.exports = LearningEngine;
module.exports.summarize = summarize;
