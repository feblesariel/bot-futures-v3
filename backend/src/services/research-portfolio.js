const { calculate } = require('./features');
const { classify } = require('./regime');
const { StrategyEngine } = require('./strategies');
const { PortfolioRiskEngine } = require('./portfolio');
const { score: productionScore } = require('./scoring');
const { financialMetrics, periodKeys } = require('./accounting');
const { reinvestmentMetrics, reinvestmentMode } = require('./reinvestment');
const { mergePolicy } = require('./policy');
const ExecutionService = require('./execution');
const n = x => Number(x || 0);
const periods = {'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};

// One chronological account for all symbols. Shared detectors/scoring/risk and
// exit calculator; no post-filtering of independently sized finished trades.
function* simulationSteps(datasets, rawPolicy, selection, evaluationFrom, helpers) {
  const score = helpers.score || productionScore;
  const { normalize, fold, applyExit, metrics } = helpers, policy = mergePolicy(rawPolicy), strategies = new StrategyEngine({researchRules: rawPolicy.researchRules || {}}), risk = new PortfolioRiskEngine(),learning=new (require('./learning'))();
  let learningCache={count:-1,stats:[]};
  const adjustment=(op,at)=>{if(policy.strategyEngineVersion!=='3.1')return {points:0,multiplier:1};if(learningCache.count!==trades.length){const rows=trades.slice(-policy.learningWindowTrades).map(t=>({symbol:t.symbol,strategy:t.strategy,side:t.side,settlementAsset:policy.settlementAsset,closedAt:new Date(t.exitAt),netPnl:t.netPnl,realizedR:t.r,versionSnapshot:{strategyEngineVersion:policy.strategyEngineVersion},thesis:{opportunity:t.opportunity}}));learningCache={count:trades.length,stats:learning.statistics(rows,policy.minimumSampleSize,{...policy,mode:rawPolicy.mode||'PAPER'},{},at)};}return learning.adjustment(learningCache.stats,op);};
  const initial = n(policy.allocatedCapital), fee = n(policy.paperFeePct)/100;
  let balance=initial, peak=initial, maxEquityDrawdownPct=0, lastEquity=initial, dailyBase=initial, weeklyBase=initial, keys=null, dailyLocked=false, weeklyLocked=false;
  const frames=new Map(), partial=new Map(), featureMap=new Map(), prices=new Map(), open=[], trades=[], decisions=[], timeline=helpers.timeline || new Map(), cooldown=new Map();
  for (const data of datasets) {
    frames.set(data.symbol,Object.fromEntries(Object.keys(periods).map(k=>[k,[]]))); partial.set(data.symbol,{});
    if (!helpers.timeline) for(const bar of normalize(data.rows)) { if(!timeline.has(bar.openTime))timeline.set(bar.openTime,[]);timeline.get(bar.openTime).push({symbol:data.symbol,bar,data}); }
  }
  const positionViews=()=>open.map(p=>({id:p.openTime+':'+p.symbol,symbol:p.symbol,side:p.side,strategy:p.strategy,plannedRiskUsd:Math.max(0,(p.side==='LONG'?p.entry-p.currentStop:p.currentStop-p.entry))*p.remaining,margin:p.remaining*p.entry/p.leverage,notional:p.remaining*(prices.get(p.symbol)||p.entry)}));
  const portfolioAt=time=>{
    const pos=positionViews(), unrealized=open.reduce((s,p)=>s+((prices.get(p.symbol)||p.entry)-p.entry)*p.remaining*(p.side==='LONG'?1:-1),0), equity=balance+unrealized, next=periodKeys(new Date(time));
    if(!keys||keys.dailyKey!==next.dailyKey){dailyBase=lastEquity;dailyLocked=false;}
    if(!keys||keys.weeklyKey!==next.weeklyKey){weeklyBase=lastEquity;weeklyLocked=false;}
    keys=next;peak=Math.max(peak,equity);
    // Research starts a new experiment: no manual authorizations are imported
    // from an unrelated live/paper ledger. AUTOMATIC uses realized net profit.
    const reinvestment=reinvestmentMetrics(policy,balance-initial,0);
    const margin=pos.reduce((s,p)=>s+p.margin,0), f=financialMetrics({accountEquity:equity,accountAvailable:equity-margin,allocatedCapital:initial,authorizedCapital:reinvestment.authorizedCapital,initialEquity:initial,netPnl:balance-initial,unrealizedPnl:unrealized,usedMargin:margin,peakEquity:peak,dailyStartEquity:dailyBase,weeklyStartEquity:weeklyBase});
    maxEquityDrawdownPct=Math.max(maxEquityDrawdownPct,f.drawdownPct);
    dailyLocked=dailyLocked||f.dailyLossPct>=policy.maxDailyLossPct;weeklyLocked=weeklyLocked||f.weeklyLossPct>=policy.maxWeeklyLossPct;
    const locked=dailyLocked?'DAILY_LOSS':weeklyLocked?'WEEKLY_LOSS':f.drawdownPct>=policy.maxDrawdownPct?'MAX_DRAWDOWN':null;
    const multiplier=locked?0:f.drawdownPct>=policy.maxDrawdownPct*.75?.5:f.drawdownPct>=policy.maxDrawdownPct*.4?.75:1;
    const riskBasis=reinvestmentMode(policy)!=='OFF'?f.capital:Math.min(initial,f.capital),openRisk=pos.reduce((s,p)=>s+p.plannedRiskUsd,0),strategyRisk={};
    for(const p of pos)strategyRisk[p.strategy]=(strategyRisk[p.strategy]||0)+p.plannedRiskUsd;
    lastEquity=equity;
    return {...f,riskBasis,openPositionCount:pos.length,openRisk,availableRisk:Math.max(0,riskBasis*policy.maxTotalOpenRiskPct/100-openRisk),longRisk:pos.filter(p=>p.side==='LONG').reduce((s,p)=>s+p.plannedRiskUsd,0),shortRisk:pos.filter(p=>p.side==='SHORT').reduce((s,p)=>s+p.plannedRiskUsd,0),strategyRisk,multiplier,state:locked?'RISK_LOCKED':multiplier<1?'REDUCED_RISK':'NORMAL',reason:locked,freeCapital:f.freeCapital};
  };
  for(const [time,entries] of helpers.orderedTimeline || [...timeline].sort(([a],[b])=>a-b)) {
    const candidates=[], observedAt=time+60000;
    // Each 1m OHLC is known at its close. Mark/manage the complete cross-section
    // before detecting/scoring: input ordering cannot shift correlation/capital.
    const ordered = [...entries].sort((a,b)=>a.symbol.localeCompare(b.symbol));
    for(const {symbol,bar,data} of ordered) {
      prices.set(symbol,bar.close);
      for(const p of [...open].filter(p=>p.symbol===symbol)) {
        const prior=p.funding, events=applyExit(p,bar,policy,data.funding||[],featureMap.get(symbol));
        balance+=p.funding-prior;
        for(const e of events)balance+=e.gross-e.fee;
        if(p.remaining<=1e-10) {
          const sign=p.side==='LONG'?1:-1;
          if(p.excursion){p.excursion.source='OHLC_1M_OBSERVED_CLOSES_AND_EXIT';p.excursion.maeBeforeWinnerR=p.net>0?p.excursion.maxMaeR:null;p.excursion.givebackR=Math.max(0,p.excursion.maxMfeR-((events.at(-1)?.exit||bar.close)-p.entry)*sign/Math.max(1e-12,Math.abs(p.entry-p.initialStop)));}
          trades.push({...p,exit:events.at(-1)?.exit||bar.close,exitAt:observedAt,reason:events.at(-1)?.reason||'EXIT',netPnl:p.net,r:p.net/Math.max(1e-12,p.riskUsd),mfe:Math.max(0,(p.side==='LONG'?p.high-p.entry:p.entry-p.low)*p.quantity),mae:Math.max(0,(p.side==='LONG'?p.entry-p.low:p.high-p.entry)*p.quantity),excursionSource:'OHLC_1M_CONSERVATIVE_EXIT_BAR'});
          open.splice(open.indexOf(p),1);cooldown.set(symbol,observedAt+n(policy.symbolCooldownMinutes)*60000);
          strategies.context(symbol).setCooldown(observedAt+n(policy.strategyPolicies.MEAN_REVERSION.cooldownMinutes)*60000,observedAt);
          strategies.pullbackTrace.states.delete(symbol);
        }
      }
      const book=frames.get(symbol), building=partial.get(symbol);
      for(const [key,period] of Object.entries(periods)){const previous=building[key],next=fold(previous,bar,period);if(previous&&previous.openTime!==next.openTime){book[key].push(previous);if(book[key].length>160)book[key].shift();}building[key]=next;}
      if(Object.values(book).some(x=>x.length<60))continue;
      const buildFeatures=()=>{
        const compute = (rows, options) => helpers.calculate ? helpers.calculate(symbol, rows, options) : calculate(rows, options);
        const result=Object.fromEntries(Object.keys(periods).map(key=>[key,compute(['5m','15m'].includes(key) || building[key].openTime+periods[key]<=observedAt ? [...book[key],building[key]] : book[key],{now:observedAt,durationMs:periods[key]})]));
        if(policy.strategyEngineVersion==='3.1'){const closed=building['5m'].openTime+periods['5m']<=observedAt?[...book['5m'],building['5m']]:book['5m'];if(closed.length>=60)result['5mClosed']=compute(closed,{now:observedAt,durationMs:periods['5m']});}
        return result;
      };
      const features=helpers.features ? helpers.features(symbol,observedAt,policy.strategyEngineVersion,buildFeatures) : buildFeatures();
      featureMap.set(symbol,features);
    }
    for(const {symbol,bar,data} of ordered) {
      if(observedAt<(evaluationFrom||0))continue;
      const features=featureMap.get(symbol);
      if(!features)continue;
      const regime=classify(features,policy), market=data.market||{settlementAsset:policy.settlementAsset,quoteVolume:1e9,topBookNotional:1e5,trades:1e5,liquidityProxy:1e9,spreadPct:.02,funding:0,filters:[{filterType:'MARKET_LOT_SIZE',stepSize:'.000001',minQty:'.000001',maxQty:'1000000000'},{filterType:'MIN_NOTIONAL',notional:'1'}]};
      if (helpers.observeDetection) {
        const before = new Map([...(strategies.alphaPending || [])].filter(([,item])=>item.raw.symbol===symbol));
        const result = strategies.detectDetailed(symbol,regime,features,market,policy,observedAt);
        helpers.observeDetection(result, strategies, before, observedAt);
        for(const op of result.opportunities.filter(x=>selection==='AUTO'||!selection||x.strategy===selection))candidates.push({op,market});
      } else for(const op of strategies.detect(symbol,regime,features,market,policy,observedAt).filter(x=>selection==='AUTO'||!selection||x.strategy===selection))candidates.push({op,market});
    }
    portfolioAt(observedAt); // Also observes equity/risk locks when there is no setup.
    const ranked=candidates.map(({op,market})=>({op:score({...op,historicalMultiplier:adjustment(op,observedAt).multiplier},{weights:policy.scoringWeights || {},historicalAdjustment:adjustment(op,observedAt).points,correlation:risk.exposure(op,policy,portfolioAt(observedAt),positionViews(),featureMap).maxCorrelation}),market})).sort((a,b)=>b.op.score-a.op.score||b.op.expectedRR-a.op.expectedRR||b.op.liquidity-a.op.liquidity||a.op.spreadPct-b.op.spreadPct||Math.abs(a.op.funding)-Math.abs(b.op.funding)||a.op.symbol.localeCompare(b.op.symbol)||a.op.strategy.localeCompare(b.op.strategy));
    for(const item of ranked){
      let {op}=item;const {market}=item;
      if(policy.strategyEngineVersion==='3.1'){const checked=strategies.revalidateOpportunity(op,classify(featureMap.get(op.symbol),policy),featureMap.get(op.symbol),policy,observedAt);if(!checked.valid){decisions.push({time:observedAt,symbol:op.symbol,status:checked.status,reason:checked.reason});continue;}op=score({...checked.opportunity,historicalMultiplier:adjustment(checked.opportunity,observedAt).multiplier},{weights:policy.scoringWeights||{},historicalAdjustment:adjustment(checked.opportunity,observedAt).points,correlation:risk.exposure(op,policy,portfolioAt(observedAt),positionViews(),featureMap).maxCorrelation});}
      const portfolio=portfolioAt(observedAt), positions=positionViews();
      let status=op.score<policy.minScore?'REJECTED_LOW_SCORE':observedAt<(cooldown.get(op.symbol)||0)?'COOLDOWN':null;
      let plan=status?null:risk.plan(op,policy,portfolio,positions,featureMap,market,observedAt);
      const costContext={...op,costMultiplier:policy.researchCostMultiplier ?? 1,source:'HISTORICAL_BOOK_PROXY'};
      if(plan?.accepted)plan=risk.preparePaperPlan(costContext,plan,policy,portfolio,positions,featureMap,market);
      if(!status&&!plan.accepted)status=plan.reason;
      if(status){
        const pending = strategies.alphaPending?.get(op.symbol+':'+op.strategy)?.raw;
        const observationStatus = policy.strategyEngineVersion==='3.1' && status==='REJECTED_LOW_SCORE' && pending?.id===op.id && pending.validUntil>observedAt ? 'SCORE_BELOW_THRESHOLD' : status;
        decisions.push({time:observedAt,symbol:op.symbol,status:observationStatus,reason:plan?.detail,score:op.score,plan});continue;
      }
      const entry=ExecutionService.prototype.paperFill(costContext,policy).entry, entryFee=entry*plan.quantity*fee, post=risk.validatePostFill({op,fillPrice:entry,entryCommission:entryFee,quantity:plan.quantity,leverage:plan.leverage,policy,portfolio,positions,featureMap,exchange:market,plan});
      if(!post.accepted){decisions.push({time,symbol:op.symbol,status:post.reason,violations:post.violations});continue;}
      balance-=entryFee;
      open.push({strategyEngineVersion:policy.strategyEngineVersion,policySnapshot:policy,exitPolicy:op.exitPolicy,symbol:op.symbol,side:op.direction,strategy:op.strategy,regime:op.regime,score:op.score,opportunity:op,openTime:observedAt,entry,initialStop:op.stopPrice,currentStop:op.stopPrice,target:op.targetCandidates[0],quantity:plan.quantity,remaining:plan.quantity,riskUsd:post.actualRisk,entryFee,fees:entryFee,gross:0,net:-entryFee,funding:0,lastFunding:observedAt,high:entry,low:entry,atr:(op.featuresSnapshot || op.features)['15m'].atr,fee,costContext,exitEvents:[],stopUpdates:[],margin:post.margin,notional:post.actualNotional,leverage:plan.leverage});
      strategies.context(op.symbol).holdPosition();
      strategies.alphaPending?.delete(op.symbol+':'+op.strategy);strategies.pullbackTrace.states.delete(op.symbol);
      decisions.push({time:observedAt,symbol:op.symbol,status:'EXECUTED',score:op.score,portfolio:portfolioAt(observedAt),plan,postFill:post});
    }
    yield observedAt;
  }
  const finalPortfolio=portfolioAt(([...timeline.keys()].sort((a,b)=>a-b).at(-1)||Date.now())+60000), closedMetrics=metrics(trades,initial);
  return {metrics:{...closedMetrics,closedTradeDrawdownPct:closedMetrics.maxDrawdownPct,maxDrawdownPct:maxEquityDrawdownPct},trades,openAtEnd:open.length,openPositions:open,decisions,portfolio:finalPortfolio,caveats:['Se usan velas 1m para aproximar decisiones intravela 5m.','Si Stop y Target ocurren en la misma vela 1m, se prioriza el Stop.','Funding sólo se incluye cuando Binance entrega el historial solicitado.','Liquidez y spread históricos son proxies si el dataset no incluye book histórico.'],engine:'SHARED_EVENT_DRIVEN_PORTFOLIO'};
}
function simulatePortfolio(...args) { const steps=simulationSteps(...args); let result; do { result=steps.next(); } while(!result.done); return result.value; }
simulatePortfolio.steps=simulationSteps;
module.exports=simulatePortfolio;
