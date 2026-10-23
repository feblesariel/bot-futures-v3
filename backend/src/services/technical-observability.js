const {metrics,Distribution}=require('./technical-metrics');
class TechnicalObservability {
  constructor(engine,runtime,sequelize){Object.assign(this,{engine,runtime,sequelize});this.database={state:'NOT_SAMPLED',sampledAt:null};}
  async sampleDatabase(){if(this.sampling||!this.sequelize?.query)return;this.sampling=true;
    try{
      const [rows]=await this.sequelize.query("SHOW GLOBAL STATUS WHERE Variable_name IN ('Prepared_stmt_count','Com_stmt_prepare','Com_stmt_close','Threads_connected','Threads_running','Slow_queries','Innodb_row_lock_current_waits')");
      if(this.closed)return;
      const [limits]=await this.sequelize.query('SELECT /*+ MAX_EXECUTION_TIME(1000) */ @@max_prepared_stmt_count AS maxPreparedStatements,@@log_bin AS logBin');
      this.database={state:'AVAILABLE',sampledAt:new Date().toISOString(),scope:'MYSQL_SERVER',values:Object.fromEntries(rows.map(r=>[r.Variable_name,Number(r.Value)])),limits:limits[0]};
    }catch(error){this.database={state:'UNAVAILABLE',sampledAt:new Date().toISOString(),code:error.original?.code||error.code||'METRICS_READ_FAILED'};}
    finally{this.sampling=false;}
  }
  start(){this.timer=setInterval(()=>void this.sampleDatabase(),30000);this.timer.unref?.();void this.sampleDatabase();}
  close(){this.closed=true;clearInterval(this.timer);}
  snapshot(){
    const engine=this.engine,market=engine.market.snapshot(),bot=engine.analysisBot||{},now=Date.now(),rows=Object.values(market.symbols||{}),ages=new Distribution();
    for(const row of rows)ages.observe(row.eventAgeMs);
    const requested=engine.watchRows?.map(r=>r.symbol)||[],fresh=requested.filter(s=>market.symbols?.[s]?.fresh===true);
    const counters=require('./market-counters').marketCounters(engine),ws=market.individualStreams;
    const streamsReady=requested.every(s=>engine.market.transport(s).subscribed!==false);
    const evaluationReady=!engine.evaluatedSymbols||counters.evaluated===requested.length;
    const runtime=this.runtime.snapshot(this.sequelize?.connectionManager?.pool);
    const storage=engine.storageHealth?.snapshot();const {path:ignored,volumePath:ignoredVolume,...safeStorage}=storage||{};
    // Only existing in-memory observations; no price fetch, reconciliation,
    // financial state calculation or persistence is performed by this read.
    const positionMarks=[...(engine.exits?.observedPositions?.values()||[])].filter(point=>point.position?.status!=='CLOSED').map(point=>{
      const p=point.position,mark=engine.exits.marks?.get(p.symbol),fresh=engine.exits.markObservation?.(p.symbol,now),transport=engine.exits.markStreams?.get(p.symbol)?.diagnostics?.();
      return {positionId:p.id,symbol:p.symbol,mode:p.mode,status:p.status,coverage:point.markCoverage?{...point.markCoverage,currentGapMs:point.markCoverage.lastReceivedAt==null?null:Math.max(0,now-point.markCoverage.lastReceivedAt),awaitingFirstMs:point.markCoverage.firstValidAt==null?Math.max(0,now-point.markCoverage.requestedAt):null}:null,
        mark:{state:!mark?'MISSING':!fresh?'STALE':transport?.subscribed===true?'FRESH':'UNCONFIRMED',price:mark?.price??null,
          eventAt:mark?.eventTime??null,receivedAt:mark?.receivedAt??null,eventAgeMs:mark?now-mark.eventTime:null,receivedAgeMs:mark?now-mark.receivedAt:null},
        transport:transport?{state:transport.state,groupId:transport.groupId,subscribed:transport.subscribed}:null,
        lastContractObservationAt:point.lastAt||null,lastDurableContractObservationAt:engine.exits.durableObservations?.get(p.id)||null,
        persistenceInterrupted:engine.exits.persistenceFailures?.has(p.id)||false};
    });
    return {asOf:new Date(now).toISOString(),readOnly:true,scope:'TECHNICAL_NO_FINANCIAL_RECONSTRUCTION',mode:bot.mode||null,engineState:bot.state||'UNKNOWN',
      systemHealth:bot.state==='STOPPED'?'READY':bot.state==='RUNNING'&&counters.coverage==='COMPLETE'&&market.globalFresh&&fresh.length===requested.length&&streamsReady&&evaluationReady&&!engine.marketProcessingIncident&&!engine.dbPersistence?.blocked?'HEALTHY':'DEGRADED',
      runtime,database:this.database,persistenceWrites:structuredClone(require('./record-persistence').metrics),
      persistence:engine.dbPersistence?.snapshot()||null,retention:engine.disposableRetention?.snapshot()||null,metrics:metrics.snapshot(),storage:safeStorage,
      breakout:require('./breakout-observation').breakoutObservation.snapshot(now),
      scanner:{...counters,requested:requested.length,effective:fresh.length,staleSymbols:requested.filter(s=>!fresh.includes(s)),dataAgeMs:ages.snapshot()},
      websocket:market.individualStreams||null,positionMarks,market:{state:market.state,health:market.health,globalFresh:market.globalFresh,staleSymbols:market.staleSymbols},
      queues:{market:engine.tickScheduler?.snapshot()||null,publicRest:engine.binance.publicBudget?.snapshot()||null,
        observationJobs:engine.observationJobs?.size||0,opportunityWrites:engine.opportunityWrites?.size||0,pendingDecisions:engine.opportunities?.size||0,
        breakEven:engine.exits?.pendingBreakEven?.size||0,telemetry:engine.telemetry?.queue.length||0},
      indicatorCache:engine.market?.featureCache?{hits:engine.market.featureCache.hits,misses:engine.market.featureCache.misses}:null,lastScan:engine.lastScan||null,lastError:engine.lastError?{present:true}:null,processingIncident:engine.marketProcessingIncident||null};
  }
}
module.exports=TechnicalObservability;
