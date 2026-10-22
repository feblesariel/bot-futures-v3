// Memory projection only: never authenticate, query, reconcile or persist here.
function healthSummary(engine, {leaseReady=true, runtime={}, uptimeSeconds=Math.floor(process.uptime())}={}) {
  const bot=engine.analysisBot||{},policy=bot.policy||{},market=engine.market;
  const aggregate=market.aggregate?.(),watch=engine.watchRows||[];
  const running=['RUNNING','STARTING','DEGRADED','RECONCILING','ERROR'].includes(bot.state);
  const context=row=>row?.mode===bot.mode&&(row.settlementAsset||'USDT')===(bot.settlementAsset||'USDT');
  const cached=context(engine.healthPositions)?engine.healthPositions.positions:[];
  const positions=[...new Map([...cached,...[...(engine.exits?.observedPositions?.values()||[])].map(p=>p.position)]
    .filter(p=>context(p)&&p.status!=='CLOSED').map(p=>[p.id,p])).values()];
  const owned=positions.filter(p=>p.managedByBot!==false);
  const missing=owned.filter(p=>!engine.exits?.markObservation?.(p.symbol));
  const unsafe=owned.filter(p=>p.status!=='OPEN_PROTECTED'||p.mode==='LIVE'&&p.thesis?.executionState?.protectionsConfirmed!==true);
  const persistence=engine.dbPersistence,decision=engine.decisionPersistence;
  const databaseOk=leaseReady&&!engine.databaseBlocked&&!persistence?.blocked;
  const storage=engine.storageHealth?.snapshot?.();
  const risk=engine.portfolio?.lastObservation;
  const riskKnown=context(risk),riskLocked=!riskKnown||risk.state==='RISK_LOCKED';
  const incidents=[];
  const add=(code,severity,extra={})=>incidents.push({code,severity,...extra});
  if(!databaseOk)add('DATABASE_UNAVAILABLE','CRITICAL');
  if(unsafe.length)add('POSITION_PROTECTION_UNCONFIRMED','CRITICAL',{count:unsafe.length});
  if(missing.length)add('POSITION_MARK_PRICE_UNAVAILABLE','CRITICAL',{count:missing.length,symbol:missing[0].symbol});
  if(engine.exits?.persistenceFailures?.size)add('POSITION_PERSISTENCE_FAILURE','CRITICAL');
  if(engine.financialError)add(engine.financialError.code||'FINANCIAL_STATE_UNCONFIRMED','CRITICAL');
  if(engine.unresolvedExecutionOrders?.length)add('EXECUTION_UNCONFIRMED','CRITICAL');
  if(storage&&storage.state!=='OK')add('STORAGE_'+storage.state,storage.state==='CRITICAL'?'CRITICAL':'WARNING');
  if(decision?.snapshot?.().state==='DEGRADED')add('DECISION_PERSISTENCE_FAILURE','CRITICAL');
  if(engine.degradation)add(engine.degradation.reason||'ENGINE_DEGRADED',engine.degradation.autoRecoverable?'WARNING':'CRITICAL');
  if(engine.marketProcessingIncident)add('MARKET_PROCESSING_INCOMPLETE','WARNING');
  const fresh=watch.filter(row=>market.fresh?.(row.symbol)&&market.timeframeFresh?.(row.symbol)).length;
  if(running&&watch.length>fresh)add('WATCH_COVERAGE_INCOMPLETE','WARNING',{count:watch.length-fresh});
  if(running&&(!watch.length||aggregate?.globalFresh===false))add('MARKET_COVERAGE_LOST','WARNING');
  if(riskLocked)add(riskKnown?risk.riskLockReason||'RISK_LOCKED':'RISK_UNCONFIRMED','WARNING');
  if(!bot.state)add('ENGINE_NOT_INITIALIZED','WARNING');
  const systemHealth=incidents.some(i=>i.severity==='CRITICAL')?'CRITICAL':incidents.length?'WARNING':'HEALTHY';
  const degraded=!databaseOk||['DEGRADED','RECONCILING','ERROR'].includes(bot.state)||running&&aggregate?.globalFresh===false;
  return {api:'OK',engine:degraded?'DEGRADED':running?'RUNNING':'STOPPED',engineState:bot.state||'UNKNOWN',mode:bot.mode||null,
    systemHealth,db:databaseOk?'CONNECTED':'ERROR',
    scanner:{candidatesConfigured:policy.topN??250,analyzed:engine.lastAnalyzedCount||0,activeWatch:watch.length,
      target:require('./scanner-scope').capacity(policy),max:50},
    websocket:{...(engine.binance?.contractStreams?.snapshot()||require('./candle-stream').snapshot()),freshContracts:fresh},
    positions:{open:positions.length,protection:unsafe.length||missing.length?'CRITICAL':owned.length?'COVERED':'NOT_REQUIRED',
      protected:owned.length-unsafe.length,freshMarks:owned.length-missing.length},
    risk:{state:riskLocked?'LOCKED':'NORMAL',reason:riskLocked?(riskKnown?risk.riskLockReason||risk.reason:'UNCONFIRMED'):null,
      observedAt:riskKnown?risk.at:null},
    runtime:{cpuPct:runtime.cpu?.oneCorePct??null,ramMb:runtime.memory?Math.round(runtime.memory.rss/1048576):null,eventLoopP95Ms:runtime.eventLoop?.p95Ms??null},
    uptimeSeconds,incidents:incidents.slice(0,8),incidentCount:incidents.length};
}
module.exports={healthSummary};
