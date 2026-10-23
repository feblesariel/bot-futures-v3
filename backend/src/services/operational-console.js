const criticalEvents=new Set(['UNPROTECTED_AUTO_CLOSE','UNPROTECTED_CLOSE_FAILED','LIVE_OWNERSHIP_CONFLICT',
  'LIVE_MANUAL_REVIEW_REQUIRED','LIVE_ORDER_ERROR','PROTECTION_FAILED','LEASE_LOST','LIVE_RECONCILIATION_TIMEOUT',
  'BINANCE_AUTH_FAILURE','POSITION_PERSISTENCE_INTERRUPTED','BREAK_EVEN_FAILED','SL_REPLACE_FAILED']);
const messages={DATABASE_UNAVAILABLE:'MySQL no disponible; entradas bloqueadas.',
  POSITION_MARK_PRICE_UNAVAILABLE:'Protección de una posición sin precio válido.',
  POSITION_PROTECTION_UNCONFIRMED:'Protección de una posición sin confirmar.',
  POSITION_PERSISTENCE_FAILURE:'No se pudo persistir el estado de una posición.',
  EXECUTION_UNCONFIRMED:'Ejecución pendiente de confirmación; requiere atención.',
  DECISION_PERSISTENCE_FAILURE:'Persistencia de decisiones degradada; entradas bloqueadas.',
  MARKET_COVERAGE_LOST:'Cobertura de mercado insuficiente; recuperando.',
  MARKET_PROCESSING_INCOMPLETE:'El procesamiento de mercado está incompleto.'};
class OperationalConsole {
  constructor(engine,{now=Date.now}={}){this.engine=engine;this.now=now;this.episodes=new Map();this.recurrence=new Map();this.coverageEstablished=false;}
  event(event){
    if(event.type==='ENGINE_STATE_CHANGED'){
      if(event.metadata?.to==='RUNNING')this.coverageEstablished=true;
      if(event.metadata?.to==='STARTING'&&['STOPPED','PAUSED'].includes(event.metadata.from)&&!this.episodes.get('MARKET_COVERAGE_LOST')?.reported)this.coverageEstablished=false;
    }
    if(criticalEvents.has(event.type)||['ERROR','CRITICAL'].includes(event.level))this.engine.logger?.error?.({type:event.type,symbol:event.metadata?.symbol,operational:true},event.message||event.type);
    else if(event.type==='ENGINE_STATE_CHANGED')this.engine.logger?.info?.({type:event.type,operational:true},`Motor: ${event.metadata?.to||event.message}`);
  }
  marketEvent(state,symbol,details){
    if(state!=='SYMBOL_STALE')return;
    const now=this.now(),previous=this.recurrence.get(symbol),since=details.startedAt;
    if(previous&&previous.since===since)return;
    const times=[...(previous?.times||[]).filter(at=>now-at<300000),now];
    this.recurrence.set(symbol,{since,times});if(this.recurrence.size>256)this.recurrence.delete(this.recurrence.keys().next().value);
    if(times.length===3)this.engine.logger?.warn?.({type:'RECURRENT_WS_COVERAGE_LOSS',symbol,operational:true},`Pérdida recurrente de cobertura de ${symbol}.`);
  }
  startupCoveragePending(now){
    if(this.coverageEstablished||!(this.engine.starting||this.engine.analysisBot?.state==='STARTING'))return false;
    const attempt=this.engine.startAttempt;
    if(['FAILED','RETRY_REQUIRED'].includes(attempt?.state)||attempt?.lastError)return false;
    const deadline=Date.parse(attempt?.marketDeadlineAt);
    // Observe the engine's existing budget; never grant a console-specific
    // recovery extension or change admission, health or protection controls.
    return !Number.isFinite(deadline)||now<deadline;
  }
  check(){
    const engine=this.engine,now=this.now(),summary=require('./health-summary').healthSummary(engine,{leaseReady:!engine.databaseBlocked});
    // Storage owns its alerts; a stalled monitor still needs supervision here.
    const storageStale=engine.storageHealth?.snapshot?.().reason==='STORAGE_CHECK_STALE';
    const active=new Map(summary.incidents.filter(i=>i.code!=='WATCH_COVERAGE_INCOMPLETE'&&i.code!=='RISK_UNCONFIRMED'&&(!i.code.startsWith('STORAGE_')||storageStale))
      .map(i=>[i.code,{...i,message:messages[i.code]||`Incidente operativo activo: ${i.code}.`}]));
    const globalLoss=active.has('MARKET_COVERAGE_LOST');
    const usableStartupCoverage=summary.engineState==='STARTING'&&summary.scanner.activeWatch>0&&summary.websocket.freshContracts>0&&!globalLoss;
    if(summary.engineState==='RUNNING'||engine.runningSince||usableStartupCoverage)this.coverageEstablished=true;
    const expectedStartup=this.startupCoveragePending(now);
    for(const [symbol,incident] of globalLoss?[]:engine.market.incidents||[])active.set('symbol:'+symbol,{code:'SYMBOL_STALE',severity:'WARNING',symbol,
      since:Date.parse(incident.startedAt),message:`WebSocket ${symbol} sin datos; recuperando.`});
    for(const [key,incident] of active){
      let episode=this.episodes.get(key);
      if(!episode){episode={since:incident.since||now,reported:false,...incident};this.episodes.set(key,episode);}
      if(episode.severity!==incident.severity){episode.reported=false;episode.severity=incident.severity;}
      const delay=incident.severity==='CRITICAL'?(incident.code==='POSITION_MARK_PRICE_UNAVAILABLE'?5000:0):30000;
      if(expectedStartup&&['MARKET_COVERAGE_LOST','SYMBOL_STALE'].includes(incident.code)){
        if(!episode.startupDiagnosticReported&&now-episode.since>=delay){
          this.engine.logger?.debug?.({type:incident.code,symbol:incident.symbol,expectedStartup:true},incident.message);
          episode.startupDiagnosticReported=true;
        }
        continue;
      }
      if(!episode.reported&&now-episode.since>=delay){
        this.engine.logger?.[incident.severity==='CRITICAL'?'error':'warn']?.({type:incident.code,symbol:incident.symbol,operational:true},incident.message);
        episode.reported=true;
      }
    }
    for(const [key,episode] of this.episodes)if(!active.has(key)){
      if(episode.reported)this.engine.logger?.info?.({type:episode.code+'_RECOVERED',symbol:episode.symbol,operational:true,recovered:true},
        episode.symbol?`Recuperación de ${episode.symbol} confirmada.`:`Recuperación confirmada: ${episode.code}.`);
      this.episodes.delete(key);
    }
  }
  start(){this.engine.events.onConsoleEvent=event=>this.event(event);this.timer=setInterval(()=>{try{this.check();}catch(error){this.engine.logger?.error?.({type:'OPERATIONAL_OBSERVABILITY_FAILED',code:error.code},'No se pudo supervisar el estado operativo.');}},5000);this.timer.unref?.();}
  close(){clearInterval(this.timer);this.engine.events.onConsoleEvent=null;}
}
module.exports=OperationalConsole;
