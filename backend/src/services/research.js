const db = require("../models");
const {Worker}=require('node:worker_threads');
const path=require('node:path');
function computeResearch(input,onWorker=()=>{}) {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(path.join(__dirname,'research-worker.js'),{workerData:input});
    onWorker(worker);
    let settled=false;
    const finish=(error,result)=>{if(settled)return;settled=true;worker.terminate().catch(()=>{});error?reject(error):resolve(result);};
    worker.once('message',result=>finish(result.error?Object.assign(Error(result.error.message),{stack:result.error.stack}):null,result));
    worker.once('error',error=>finish(error));
    worker.once('exit',code=>{if(!settled)finish(Error(`El proceso de Research terminó sin resultado (${code}).`));});
  });
}
const { Op } = require("sequelize");
const { calculate, normalize } = require("./features");
const { classify } = require("./regime");
const { StrategyEngine } = require("./strategies");
const { PortfolioRiskEngine, correlation } = require("./portfolio");
const { score } = require("./scoring");
const { mergePolicy } = require("./policy");
const ExitManager = require('./exit');
const exitCalculator = new ExitManager(null, null);
const { paperExecutionPrice } = require('./paper-costs');
const intervals = {
    "5m": 300000,
    "15m": 900000,
    "1h": 3600000,
    "4h": 14400000,
  },
  n = (value) => Number(value || 0);
function fold(previous, candle, period) {
  const slot = Math.floor(candle.openTime / period) * period;
  if (previous?.openTime === slot)
    return {
      ...previous,
      high: Math.max(previous.high, candle.high),
      low: Math.min(previous.low, candle.low),
      close: candle.close,
      volume: previous.volume + candle.volume,
    };
  return {
    openTime: slot,
    open: candle.open,
    high: candle.high,
    low: candle.low,
    close: candle.close,
    volume: candle.volume,
  };
}
function metrics(trades, initial) {
  const net = trades.reduce((s, t) => s + t.netPnl, 0),
    wins = trades.filter((t) => t.netPnl > 0),
    losses = trades.filter((t) => t.netPnl < 0),
    profit = wins.reduce((s, t) => s + t.netPnl, 0),
    loss = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  let equity = initial,
    peak = initial,
    drawdown = 0,
    longest = 0,
    start = null;
  for (const t of [...trades].sort((a, b) => a.exitAt - b.exitAt)) {
    equity += t.netPnl;
    peak = Math.max(peak, equity);
    const dd = ((peak - equity) / Math.max(1, peak)) * 100;
    drawdown = Math.max(drawdown, dd);
    if (dd > 0 && !start) start = t.exitAt;
    if (dd === 0 && start) {
      longest = Math.max(longest, t.exitAt - start);
      start = null;
    }
  }
  if (start !== null && trades.length) longest = Math.max(longest, Math.max(...trades.map(t => t.exitAt)) - start);
  return {
    trades: trades.length,
    netPnl: net,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? (wins.length / trades.length) * 100 : 0,
    profitFactor: loss ? profit / loss : null,
    expectancy: trades.length ? net / trades.length : 0,
    expectancyR: trades.length
      ? trades.reduce((s, t) => s + t.r, 0) / trades.length
      : 0,
    averageR: trades.length
      ? trades.reduce((s, t) => s + t.r, 0) / trades.length
      : 0,
    maxDrawdownPct: drawdown,
    fees: trades.reduce((s, t) => s + t.fees, 0),
    funding: trades.reduce((s, t) => s + n(t.funding), 0),
    averageWin: wins.length ? profit / wins.length : 0,
    averageLoss: losses.length ? -loss / losses.length : 0,
    averageMfe: trades.length
      ? trades.reduce((s, t) => s + t.mfe, 0) / trades.length
      : 0,
    averageMae: trades.length
      ? trades.reduce((s, t) => s + t.mae, 0) / trades.length
      : 0,
    longestDrawdownMs: longest,
    longTrades: trades.filter((t) => t.side === "LONG").length,
    shortTrades: trades.filter((t) => t.side === "SHORT").length,
    timeInMarketMs:trades.reduce((sum,t)=>sum+Math.max(0,t.exitAt-t.openTime),0),
    tailContribution:profit?trades.filter(t=>t.r>=3&&t.netPnl>0).reduce((sum,t)=>sum+t.netPnl,0)/profit:null,
  };
}
function applyExit(position, bar, policy, fundingRows, currentFeatures = null) {
  const long = position.side === "LONG",
    unit = Math.abs(position.entry - position.initialStop),
    rules = (position.policySnapshot||policy).strategyPolicies[position.strategy] || {},
    events = [];
  for (const funding of fundingRows || [])
    if (
      funding.fundingTime > position.lastFunding &&
      funding.fundingTime <= bar.openTime
    ) {
      const payment =
        position.remaining *
        bar.open *
        n(funding.fundingRate) *
        (long ? -1 : 1);
      position.funding += payment;
      position.net += payment;
      position.lastFunding = funding.fundingTime;
    }
  const favorable = (bar.close - position.entry) * (long ? 1 : -1),
    r = unit ? favorable / unit : 0,
    stopHit = long
      ? bar.low <= position.currentStop
      : bar.high >= position.currentStop,
    targetHit = long ? bar.high >= position.target : bar.low <= position.target;
  const close = (rawPrice, fraction, reason) => {
    const cost = paperExecutionPrice(rawPrice, position.side, policy, { ...(position.costContext || {}), volatility: currentFeatures?.['5m']?.atrPct ?? position.costContext?.volatility }, 'EXIT');
    const qty = position.remaining * fraction,
      exit = cost.price,
      gross = (exit - position.entry) * qty * (long ? 1 : -1),
      fee = exit * qty * position.fee;
    position.remaining -= qty;
    position.gross += gross;
    position.fees += fee;
    position.net += gross - fee;
    const event = { qty, exit, reason, fee, gross, cost, time: bar.openTime + 60000 };
    events.push(event);
    (position.exitEvents ||= []).push(event);
  };
  const observe=price=>{if((position.policySnapshot||policy).strategyEngineVersion==='3.1')position.excursion=require('./trade-analytics').observeExcursion(position.excursion,{price,entry:position.entry,stop:position.initialStop,openedAt:position.openTime,at:bar.openTime+60000,partial:position.partial,target:position.target});};
  if (stopHit || targetHit) {
    // A gap through the stop cannot be executed at the better stop price.
    const raw = stopHit ? (long ? Math.min(bar.open, position.currentStop) : Math.max(bar.open, position.currentStop)) : position.target;
    // The rest of an exit bar may be AFTER the fill. Do not attribute those
    // future extrema to a position already closed. Tick order remains unknown.
    position.high = Math.max(position.high, bar.open, raw);
    position.low = Math.min(position.low, bar.open, raw);
    observe(raw);
    close(
      raw,
      1,
      stopHit ? (position.stopReason || 'STOP_LOSS') : "TAKE_PROFIT",
    );
    return events;
  }
  position.high = Math.max(position.high, bar.high);
  position.low = Math.min(position.low, bar.low);
  const initialRange=position.opportunity?.featuresSnapshot?.['15m'];
  if(position.strategy==='BREAKOUT' && initialRange && (long ? bar.close<initialRange.rangeHigh : bar.close>initialRange.rangeLow))position.returnedInsideRange=true;
  if (unit > 0 && (long ? position.high - position.entry : position.entry - position.low) >= unit) position.reachedOneR = true;
  if (rules.partialAtR && r >= n(rules.partialAtR) && !position.partial) {
    close(bar.close, n(rules.partialFraction || 0.5), "PARTIAL_TAKE_PROFIT");
    position.partial = true;
  }
  if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR)) {
    const buffer = position.entry * position.fee * 2,
      next = long ? position.entry + buffer : position.entry - buffer;
    if (long ? next > position.currentStop : next < position.currentStop) {
      position.currentStop = next;
      position.stopReason = 'BREAK_EVEN';
      (position.stopUpdates ||= []).push({ time: bar.openTime+60000, price: next, reason: 'BREAK_EVEN' });
    }
  }
  const runnerReady=exitCalculator.runnerReady({policySnapshot:position.policySnapshot||policy,partialTaken:position.partial,side:position.side,currentStop:position.currentStop,entryPrice:position.entry},rules);
  if (rules.trailingAtR && r >= n(rules.trailingAtR) && runnerReady) {
    const next = exitCalculator.trailingPrice({ side: position.side, entryPrice: position.entry, stopPrice: position.initialStop, currentStop: position.currentStop, thesis: { opportunity: { featuresSnapshot: { '15m': { atr: position.atr } } } } }, rules, position.high, position.low, r, currentFeatures);
    if (long ? next > position.currentStop : next < position.currentStop) {
      position.currentStop = next;
      position.stopReason = 'TRAILING_STOP';
      (position.stopUpdates ||= []).push({ time: bar.openTime+60000, price: next, reason: 'TRAILING_STOP' });
    }
  }
  if (
    rules.timeStopHours &&
    bar.openTime - position.openTime > n(rules.timeStopHours) * 3600000 &&
    r < 0.25
  )
    close(bar.close, 1, "TIME_STOP");
  observe(bar.close);
  return events;
}
function simulatePortfolio(datasets, policy, selection = 'AUTO', evaluationFrom = null) {
  return require('./research-portfolio')(datasets, policy, selection, evaluationFrom, { normalize, fold, applyExit, metrics });
}
function simulate(symbol, raw, policy, selection = 'AUTO', evaluationFrom = null, fundingRows = []) {
  return simulatePortfolio([{ symbol, rows: raw, funding: fundingRows }], policy, selection, evaluationFrom);
}
function walkForwardPortfolio(datasets, policy, strategy, options = {}) {
  const start=Math.min(...datasets.map(x=>n(x.rows[0]?.openTime))), end=Math.max(...datasets.map(x=>n(x.rows.at(-1)?.openTime)))+60000;
  const train=n(options.trainDays||30)*86400000,test=n(options.testDays||10)*86400000,step=n(options.stepDays||10)*86400000,windows=[];
  if(!(train>0&&test>0&&step>=test))throw Error('Walk-forward requiere ventanas positivas y step >= test para no duplicar OOS.');
  for(let cursor=start+10*86400000;cursor+train+test<=end;cursor+=step){
    const trainEnd=cursor+train,testEnd=trainEnd+test;
    const slice=(from,to)=>datasets.map(d=>({...d,rows:d.rows.filter(r=>r.openTime>=from-10*86400000&&r.openTime<to)}));
    const inside=simulatePortfolio(slice(cursor,trainEnd),policy,strategy,cursor),outside=simulatePortfolio(slice(trainEnd,testEnd),policy,strategy,trainEnd);
    windows.push({trainStart:cursor,trainEnd,testEnd,inSample:inside.metrics,outOfSample:outside.metrics,outOfSampleTrades:outside.trades,outOfSampleAnalysis:require('./research-analysis').outcomeAnalysis(outside.trades,n(policy.allocatedCapital)),openAtEnd:outside.openAtEnd});
  }
  const aggregateOos=metrics(windows.flatMap(x=>x.outOfSampleTrades),n(policy.allocatedCapital));
  const warnings=[];
  if(aggregateOos.trades<30)warnings.push('Menos de 30 operaciones OOS; evidencia insuficiente.');
  if(windows.length<3)warnings.push('Muestra walk-forward pequeña: menos de 3 ventanas.');
  if(windows.reduce((s,w)=>s+w.inSample.netPnl,0)>0 && aggregateOos.netPnl<0)warnings.push('IS positivo/OOS negativo: riesgo de sobreajuste.');
  return {windows:windows.map(({outOfSampleTrades,...x})=>x),aggregateOos,aggregateOosAnalysis:require('./research-analysis').outcomeAnalysis(windows.flatMap(x=>x.outOfSampleTrades),n(policy.allocatedCapital)),warnings,configVersion:'research-shared-v3.5'};
}
function portfolioize(results, policy) {
  const all = results
      .flatMap((x) => x.trades)
      .sort((a, b) => a.openTime - b.openTime),
    accepted = [],
    rejected = [];
  for (const trade of all) {
    const active = accepted.filter((x) => x.exitAt > trade.openTime),
      openRisk = active.reduce((s, x) => s + n(x.riskUsd), 0),
      sameDirection = active
        .filter((x) => x.side === trade.side)
        .reduce((s, x) => s + n(x.riskUsd), 0),
      sameStrategy = active
        .filter((x) => x.strategy === trade.strategy)
        .reduce((s, x) => s + n(x.riskUsd), 0),
      maxTotal =
        (n(policy.allocatedCapital) * n(policy.maxTotalOpenRiskPct)) / 100,
      maxDirection =
        (n(policy.allocatedCapital) * n(policy.maxDirectionalRiskPct)) / 100,
      maxStrategy =
        (n(policy.allocatedCapital) * n(policy.maxStrategyRiskPct)) / 100;
    if (
      active.length >= n(policy.maxOpenPositions) ||
      openRisk + n(trade.riskUsd) > maxTotal ||
      sameDirection + n(trade.riskUsd) > maxDirection ||
      sameStrategy + n(trade.riskUsd) > maxStrategy
    )
      rejected.push({ ...trade, rejected: "PORTFOLIO_LIMIT" });
    else accepted.push(trade);
  }
  return {
    trades: accepted,
    rejected,
    metrics: metrics(accepted, n(policy.allocatedCapital)),
  };
}
function walkForward(
  symbol,
  rows,
  policy,
  strategy,
  options = {},
  funding = [],
) {
  const trainDays = n(options.trainDays || 30),
    testDays = n(options.testDays || 10),
    stepDays = n(options.stepDays || 10),
    day = 86400000,
    start = rows[0]?.openTime,
    end = rows.at(-1)?.openTime,
    windows = [];
  if (!(trainDays > 0 && testDays > 0 && stepDays >= testDays)) throw Error('Walk-forward requiere ventanas positivas y step >= test para no duplicar OOS.');
  for (
    let trainStart = start;
    trainStart + trainDays * day + testDays * day <= end;
    trainStart += stepDays * day
  ) {
    const trainEnd = trainStart + trainDays * day,
      testEnd = trainEnd + testDays * day,
      trainRows = rows.filter(
        (x) => x.openTime >= trainStart - 10 * day && x.openTime < trainEnd,
      ),
      testRows = rows.filter(
        (x) => x.openTime >= trainEnd - 10 * day && x.openTime < testEnd,
      ),
      train = simulate(
        symbol,
        trainRows,
        policy,
        strategy,
        trainStart,
        funding,
      ),
      test = simulate(symbol, testRows, policy, strategy, trainEnd, funding);
    windows.push({
      trainStart,
      trainEnd,
      testEnd,
      inSample: train.metrics,
      outOfSample: test.metrics,
      outOfSampleTrades: test.trades,
    });
  }
  const oos = windows.flatMap((x) => x.outOfSampleTrades),
    aggregate = metrics(oos, n(policy.allocatedCapital)),
    warnings = [];
  if (windows.length < 3)
    warnings.push("Muestra walk-forward pequeña: menos de 3 ventanas.");
  const trainNet = windows.reduce((s, x) => s + n(x.inSample.netPnl), 0),
    testNet = windows.reduce((s, x) => s + n(x.outOfSample.netPnl), 0);
  if (trainNet > 0 && testNet < 0)
    warnings.push(
      "Buen resultado in-sample y resultado negativo out-of-sample: riesgo de sobreajuste.",
    );
  if (aggregate.trades < 30)
    warnings.push("Menos de 30 operaciones OOS; evidencia insuficiente.");
  return {
    windows: windows.map(({ outOfSampleTrades, ...rest }) => rest),
    aggregateOos: aggregate,
    warnings,
    configVersion: "research-v3.3",
  };
}
function localSensitivity(datasets, policy, strategy, from, to) {
  return researchSensitivity(datasets,policy,strategy,from,to,['TREND_PULLBACK']);
}
function researchSensitivity(datasets, rawPolicy, strategy, from, to, families) {
  const policy=mergePolicy(rawPolicy),split=from+Math.floor((to-from)*.7),variants=[{name:'BASELINE',patch:{}}];
  const add=(name,patch)=>variants.push({name,patch});
  const strategyPatch=(family,patch)=>({strategyPolicies:{...policy.strategyPolicies,[family]:{...policy.strategyPolicies[family],...patch}}});
  if(families.includes('TREND_PULLBACK')) {
    const current=policy.strategyPolicies.TREND_PULLBACK;
    for(const [key,values] of Object.entries({requirePriorPullback:[true],requireHigherLow:[true],allowEma50Fallback:[false],minVolumeRatio:[.5,.75,1],pullbackAtr:[current.pullbackAtr*.85,current.pullbackAtr*1.15]}))
      for(const value of values)add('TP:'+key+'='+value,strategyPatch('TREND_PULLBACK',{[key]:value}));
    for(const delta of [-2,2])add('TP:RSI_RECOVERY_DELTA='+delta,strategyPatch('TREND_PULLBACK',{recoveryRsiLong:current.recoveryRsiLong+delta,recoveryRsiShort:current.recoveryRsiShort-delta}));
  }
  if(families.includes('MEAN_REVERSION')) {
    add('MR:CANDLE_CLOSE',{researchRules:{meanReversionCandleClose:true}});
    add('MR:HIGH_VOLATILITY_VETO',{researchRules:{meanReversionHighVolatilityVeto:true}});
  }
  if(families.includes('BREAKOUT')) {
    for(const value of [.5,.75])add('BO:COMPRESSION='+value,strategyPatch('BREAKOUT',{maxCompression:value}));
    for(const value of [1,1.25])add('BO:TEMPORAL_ATR_RATIO='+value,{researchRules:{breakoutTemporalAtrRatio:value}});
    for(const value of [1.5,2])add('BO:VOLUME='+value,strategyPatch('BREAKOUT',{minVolumeRatio:value}));
    for(const value of [policy.strategyPolicies.BREAKOUT.maxExtensionAtr*.85,policy.strategyPolicies.BREAKOUT.maxExtensionAtr*1.15])add('BO:MAX_EXTENSION='+value,strategyPatch('BREAKOUT',{maxExtensionAtr:value}));
  }
  const alpha=policy.strategyEngineVersion==='3.1';
  if(alpha){
    const factors={
      TP_REAL_PULLBACK:['TREND_PULLBACK',{minPullbackDepthAtr:.5}],
      TP_STRUCTURE:['TREND_PULLBACK',{requireStructuralSwing:false,allowEma50StructureFallback:true}],
      TP_CONFIRMATION:['TREND_PULLBACK',{confirmationSeconds:30}],
      TP_VOLUME:['TREND_PULLBACK',{minVolumeRatio:policy.strategyPolicies.TREND_PULLBACK.minVolumeRatio*1.5}],
      BREAKOUT_COMPRESSION:['BREAKOUT',{maxCompression:.65}],
      BREAKOUT_EXPANSION:['BREAKOUT',{minAtrExpansionRatio:1.25}],
      BREAKOUT_VOLUME:['BREAKOUT',{minVolumeRatio:1.75}],
      BREAKOUT_CANDLE:['BREAKOUT',{minBodyToRange:.65}],
    };
    for(const [family,[strategy,patch]] of Object.entries(factors))if(families.includes(family))add(family,strategyPatch(strategy,patch));
    if(families.includes('REGIME_STRENGTH'))add('REGIME_STRENGTH',{regimeMinEfficiency:.35});
    if(families.includes('RELATIVE_ATR'))add('RELATIVE_ATR',{useRelativeAtr:false});
    if(families.includes('DYNAMIC_SCORE'))add('DYNAMIC_SCORE',{dynamicScoreEnabled:false});
    if(families.includes('LEARNING_CONFIDENCE'))add('LEARNING_CONFIDENCE',{learningConfidenceAware:false});
    if(families.includes('RUNNER'))for(const name of ['TREND_PULLBACK','BREAKOUT'])add('RUNNER:'+name,strategyPatch(name,{exitMode:'PARTIAL_RUNNER'}));
    if(families.includes('TIME_STOP'))for(const name of ['TREND_PULLBACK','BREAKOUT','MEAN_REVERSION'])add('TIME_STOP:'+name,strategyPatch(name,{timeStopHours:policy.strategyPolicies[name].timeStopHours*1.25}));
  }
  if(families.includes('COSTS'))for(const multiplier of [1.5,2])add('COSTS:x'+multiplier,{paperFeePct:policy.paperFeePct*multiplier,researchCostMultiplier:multiplier});
  if(families.includes('EXITS'))for(const [name,key] of [['NO_PARTIAL','partialAtR'],['NO_BREAK_EVEN','breakEvenAtR'],['NO_TRAILING','trailingAtR']])add('EXITS:'+name,{strategyPolicies:Object.fromEntries(Object.entries(policy.strategyPolicies).map(([family,rules])=>[family,{...rules,[key]:0}]))});
  if(families.includes('EXITS'))for(const multiplier of [.85,1.15])add('EXITS:TRAILING_DISTANCE_x'+multiplier,{strategyPolicies:Object.fromEntries(Object.entries(policy.strategyPolicies).map(([family,rules])=>[family,{...rules,trailingAtr:rules.trailingAtr*multiplier}]))});
  const {outcomeAnalysis,configurationFingerprint}=require('./research-analysis');
  return {productionChanged:false,automaticPromotion:false,families,configurationsTested:variants.length,method:'ONE_FACTOR_AT_A_TIME',split,
    caveat:'Holdout exploratorio 70/30: examinar variantes contamina ese holdout; validar selección en otro OOS temporal/walk-forward, costos stress y muestra suficiente.',
    rows:variants.map(v=>{
      const candidate=mergePolicy({...policy,...v.patch});
      const inside=simulatePortfolio(datasets.map(d=>({...d,rows:d.rows.filter(r=>r.openTime<split)})),candidate,strategy,from);
      const outside=simulatePortfolio(datasets.map(d=>({...d,rows:d.rows.filter(r=>r.openTime>=split-10*86400000&&r.openTime<to)})),candidate,strategy,split);
      return {name:v.name,parameters:v.patch,configurationFingerprint:configurationFingerprint(candidate),inSample:inside.metrics,outOfSample:outside.metrics,outOfSampleAnalysis:outcomeAnalysis(outside.trades,policy.allocatedCapital),openAtEnd:outside.openAtEnd,confidence:outside.metrics.trades<30?'INSUFFICIENT_DATA':'DESCRIPTIVE_ONLY'};
    })};
}
function compareVersions(datasets,rawPolicy,strategy,from,to,options={}){
  const {configurationFingerprint,outcomeAnalysis}=require('./research-analysis'),{createHash}=require('node:crypto');
  const dataFingerprint=createHash('sha256').update(JSON.stringify(datasets)).digest('hex');
  const rows=[];
  for(const strategyEngineVersion of ['3','3.1'])for(const costMultiplier of [1,1.5,2]){
    const policy=mergePolicy({...rawPolicy,strategyEngineVersion,paperFeePct:rawPolicy.paperFeePct*costMultiplier,researchCostMultiplier:costMultiplier});
    const result=simulatePortfolio(datasets,policy,strategy,from);
    const oos=options.walkForward?walkForwardPortfolio(datasets,policy,strategy,options):null;
    rows.push({strategyEngineVersion,costMultiplier,configurationFingerprint:configurationFingerprint(policy),metrics:result.metrics,outcomeAnalysis:outcomeAnalysis(result.trades,policy.allocatedCapital),openAtEnd:result.openAtEnd,walkForward:oos,warnings:[...(oos?.warnings||[]),...(result.metrics.trades<30?['Muestra insuficiente.']:[]),...(costMultiplier>1&&(result.metrics.expectancyR<=0||result.metrics.profitFactor==null||result.metrics.profitFactor<1)?['No demuestra robustez bajo costos adversos.']:[]) ]});
  }
  return {method:'PAIRED_SHARED_DATA_PORTFOLIO',dataFingerprint,from,to,capital:rawPolicy.allocatedCapital,settlementAsset:rawPolicy.settlementAsset,automaticWinner:false,automaticActivation:false,rows,caveats:['Mismo dataset, capital, límites y costos por cada nivel de stress.','Funding histórico preservado; stress escala fees y slippage adverso.','La comparación no demuestra rentabilidad futura ni autoriza LIVE.']};
}
class ResearchService {
  constructor(binance) {
    this.binance = binance;
    this.running = false;
    this.stopping = false;
    this.worker = null;
  }
  async shutdown() {
    this.stopping=true;
    await this.worker?.terminate();
    while(this.running)await new Promise(resolve=>setTimeout(resolve,50));
  }
  async observeScannerRecall(rawPolicy,mode){
    if(this.running||this.stopping)throw Object.assign(Error('Research ocupado.'),{code:'RESEARCH_BUSY',status:409});
    this.running=true;
    try {
      this.recallCollector ||= new (require('./scanner-recall'))(this.binance);
      const result=await this.recallCollector.observe({...rawPolicy,mode});
      const fingerprint=require('./research-analysis').configurationFingerprint({...rawPolicy,mode});
      if(!this.recallRecord||this.recallRecord.parameters.configurationFingerprint!==fingerprint)this.recallRecord=await db.BacktestRun.create({mode,settlementAsset:rawPolicy.settlementAsset,symbol:'TOP50',strategy:'AUTO',status:'COMPLETED',parameters:{kind:'SCANNER_RECALL',policy:rawPolicy,configurationFingerprint:fingerprint},metrics:{}});
      await this.recallRecord.update({metrics:{scannerRecallVersions:result.versions,scannerRecallCapture:result}});
      return this.recallRecord;
    }finally{this.running=false;}
  }
  async candles(symbol, from, to) {
    const rows = await db.CandleCache.findAll({
        where: {
          symbol,
          interval: "1m",
          openTime: { [Op.gte]: from, [Op.lt]: to },
        },
        order: [["openTime", "ASC"]],
      }),
      cache = new Map(rows.map((row) => [n(row.openTime), row.toJSON()]));
    for (let cursor = from; cursor < to; cursor += 1500 * 60000) {
      if(this.stopping)throw Error('Research interrumpido por cierre del servidor.');
      const end = Math.min(to, cursor + 1500 * 60000);
      if (
        [...cache.keys()].filter((time) => time >= cursor && time < end)
          .length >=
        Math.floor((end - cursor) / 60000) - 2
      )
        continue;
      const batch = normalize(
        await this.binance.candles({
          symbol,
          interval: "1m",
          startTime: cursor,
          endTime: end - 1,
          limit: 1500,
        }),
      );
      await db.CandleCache.bulkCreate(
        batch.map((item) => ({ symbol, interval: "1m", ...item })),
        { ignoreDuplicates: true },
      );
      for (const item of batch) cache.set(item.openTime, item);
    }
    return [...cache.values()].sort((a, b) => n(a.openTime) - n(b.openTime));
  }
  async funding(symbol, from, to) {
    const rows = [];
    // Page by the last returned event, not by 300 days. With funding intervals
    // shorter than 8h, a fixed time chunk can exceed the REST limit of 1000.
    for (let cursor = from; cursor < to;) {
      if(this.stopping)throw Error('Research interrumpido por cierre del servidor.');
      const batch = await this.binance.fundingHistory(
        symbol,
        cursor,
        to - 1,
      );
      if(!Array.isArray(batch) || batch.some(x=>!Number.isFinite(Number(x.fundingTime)) || !Number.isFinite(Number(x.fundingRate))))throw Error('Historial funding inválido.');
      if(!batch.length)break;
      const last=Math.max(...batch.map(x=>Number(x.fundingTime)));
      if(last<cursor)throw Error('Paginación funding no avanzó.');
      rows.push(...batch);
      if(batch.length<1000)break;
      cursor=last+1;
    }
    const unique = new Map(rows.map((x) => [n(x.fundingTime), {
      fundingTime: n(x.fundingTime),
      fundingRate: n(x.fundingRate),
    }]));
    return [...unique.values()].filter(x=>x.fundingTime>=from && x.fundingTime<to).sort((a,b)=>a.fundingTime-b.fundingTime);
  }
  async run(symbolInput, from, to, rawPolicy, strategy = "AUTO", options = {}) {
    to = Math.floor(to / 60000) * 60000;
    from = Math.ceil(from / 60000) * 60000;
    if(this.stopping)throw Error('El servidor está cerrando Research.');
    if (this.running) throw Error("Ya hay un backtest en curso.");
    const symbols = (
      Array.isArray(symbolInput) ? symbolInput : String(symbolInput).split(",")
    )
      .map((x) => x.trim().toUpperCase())
      .filter(Boolean);
    if(new Set(symbols).size!==symbols.length)throw Error('Símbolos duplicados en Research.');
    if (
      !symbols.length ||
      symbols.length > 10 ||
      symbols.some((x) => !/^[A-Z0-9]{5,20}$/.test(x)) ||
      !["AUTO", "MEAN_REVERSION", "TREND_PULLBACK", "BREAKOUT"].includes(
        strategy,
      ) ||
      to - from > 365 * 86400000 ||
      to - from < 3 * 86400000
    )
      throw Error(
        "Símbolos, estrategia o período inválido (3 a 365 días; máximo 10 contratos).",
      );
    const settlementAsset = String(
      options.settlementAsset || rawPolicy.settlementAsset || "USDT",
    ).toUpperCase();
    if (!["USDT", "USDC"].includes(settlementAsset))
      throw Error("Stablecoin de research inválida.");
    this.running = true;
    let record;
    try {
    const exchangeInfo = await this.binance.exchangeInfo();
    const allowed = new Set(
      exchangeInfo.symbols
        .filter(
          (item) =>
            item.status === "TRADING" &&
            item.contractType === "PERPETUAL" &&
            item.quoteAsset === settlementAsset &&
            item.marginAsset === settlementAsset,
        )
        .map((item) => item.symbol),
    );
    const invalid = symbols.filter((symbol) => !allowed.has(symbol));
    if (invalid.length)
      throw Error(
        `${invalid.join(", ")} no pertenece al universo ${settlementAsset} USD-M PERPETUAL.`,
      );
      const policy = mergePolicy(rawPolicy);
      record = await db.BacktestRun.create({
        mode: options.mode || "PAPER",
        symbol: symbols.join(","),
        settlementAsset,
        strategy,
        status: "RUNNING",
        parameters: { from, to, settlementAsset, policy, options, configurationFingerprint: require('./research-analysis').configurationFingerprint(policy), engineVersion:'research-shared-v3.1',strategyEngineVersion:policy.strategyEngineVersion },
      });
      const datasets = [];
      for (const symbol of symbols) {
        const [rows, funding] = await Promise.all([
            this.candles(symbol, from - 10 * 86400000, to),
            this.funding(symbol, from, to),
          ]);
        datasets.push({symbol,rows,funding,market:{quoteVolume:1e9,liquidityProxy:1e9,spreadPct:.02,funding:0,settlementAsset,filters:exchangeInfo.symbols.find(x=>x.symbol===symbol)?.filters || []}});
      }
      const {createHash}=require('node:crypto');
      const dataFingerprints=datasets.map(data=>({symbol:data.symbol,rows:data.rows.length,from:data.rows[0]?.openTime,to:data.rows.at(-1)?.openTime,
        hash:createHash('sha256').update(JSON.stringify({rows:normalize(data.rows),funding:data.funding,filters:data.market.filters})).digest('hex'),
        marketSource:'FIXED_HISTORICAL_BOOK_PROXY_CURRENT_FILTERS',fundingSource:'PUBLIC_HISTORY'}));
      await record.update({parameters:{...record.parameters,dataFingerprints}});
      if(this.stopping)throw Error('Research interrumpido por cierre del servidor.');
      const computed=await computeResearch({datasets,policy,strategy,from,to,options},worker=>{this.worker=worker;});
      await record.update({
        status: "COMPLETED",
        metrics: computed.metrics,
        trades: computed.trades,
      });
      return record;
    } catch (error) {
      if (record)
        await record
          .update({ status: "ERROR", error: error.message })
          .catch(() => {});
      throw error;
    } finally {
      this.worker = null;
      this.running = false;
    }
  }
}
module.exports = {
  ResearchService,
  simulate,
  simulatePortfolio,
  walkForwardPortfolio,
  localSensitivity,
  researchSensitivity,
  metrics,
  walkForward,
  portfolioize,
  applyExit,
  computeResearch,
  compareVersions,
};
