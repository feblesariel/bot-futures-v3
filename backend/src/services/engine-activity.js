// Read-only dashboard projection. It never authorizes or changes execution.
class EngineActivity {
  read(engine,bot,policy,positions,market,risk,now=Date.now()) {
    const own=positions.filter(p=>p.managedByBot===true&&p.strategy!=='IMPORTED'&&!p.external&&p.mode===bot.mode&&p.settlementAsset===bot.settlementAsset);
    const count=own.length;
    const marketReady=market.globalFresh??(market.state==='CONNECTED');
    const managing=count>0&&!engine.databaseBlocked&&require('../config').databaseLeaseReady===true&&engine.market.active&&marketReady&&own.every(p=>p.status==='OPEN_PROTECTED'&&engine.market.fresh(p.symbol));
    const management=managing?`Gestionando ${count} ${count===1?'posición abierta':'posiciones abiertas'}`:null;
    const nextActionAt=engine.scanTimer&&engine.nextScanAt>now?new Date(engine.nextScanAt).toISOString():null;
    const wait=nextActionAt?`Próximo escaneo en ~${Math.max(1,Math.ceil((engine.nextScanAt-now)/60000))} min`:null;
    let type,message,detail=null,symbol=null;
    if(engine.databaseBlocked||require('../config').databaseLeaseReady===false||bot.state==='DEGRADED'||bot.state==='ERROR'||(bot.state==='RUNNING'&&!marketReady)){
      type='DEGRADED';message='Funcionamiento degradado'; // Existing degradation notice retains its detailed cause.
    }else if(engine.closeAll?.busy||bot.state==='PAUSED'){
      type='PAUSED';message='Entradas pausadas';detail=managing?'Las posiciones abiertas continúan gestionándose':count?'Gestión pendiente de confirmar datos y protecciones':null;
    }else if(engine.stopping||bot.state==='STOPPED'){
      type='STOPPED';message='Motor detenido';detail=management||(marketReady?'Market Data conectado · esperando inicio':null);
    }else if(bot.state==='RECONCILING'||engine.liveReconciliationPromise||own.some(p=>['RECONCILING','MANUAL_REVIEW_REQUIRED','OPEN_UNPROTECTED'].includes(p.status))){
      type='RECONCILING';message=bot.mode==='LIVE'?'Reconciliando estado con Binance':'Verificando estado de las posiciones';
    }else if(bot.state!=='RUNNING'){
      type='STARTING';message='Preparando el motor';
    }else if(count>=Number(policy.maxOpenPositions)&&Number(policy.maxOpenPositions)>0){
      type='POSITION_LIMIT_REACHED';message='Límite de posiciones alcanzado';detail=management||`${count} posiciones propias ocupan los cupos`;
    }else if(!risk||risk.state!=='NORMAL'||engine.market.lock){
      type='RISK_LOCKED';message='Entradas bloqueadas';detail=risk?.reason||'Esperando condiciones operativas seguras';
    }else if(engine.decisionBusy&&engine.evaluatingOpportunity){
      type='EVALUATING_OPPORTUNITY';
      // A short-lived candidate is consolidated, never shown as another symbol.
      symbol=now-engine.evaluatingOpportunity.since>=3000?engine.evaluatingOpportunity.symbol:null;
      message=symbol?`Evaluando oportunidad en ${symbol}`:'Evaluando oportunidades';
    }else if(engine.scanPromise){
      type='SCANNING';message=engine.scanActivity==='ACTIVE_WATCH'?`Actualizando Active Watch · ${engine.watchRows.length} mercados`:'Actualizando mercados elegibles';
    }else if(engine.analysisBusy?.size){
      type='ANALYZING';message=engine.watchRows.length?`Analizando Active Watch · ${engine.watchRows.length} mercados`:'Analizando mercados elegibles';
    }else if(managing){
      type='MANAGING_POSITIONS';message=management;detail=wait;
    }else{
      type='WAITING_NEXT_SCAN';message='Esperando nuevas oportunidades';detail=wait;
    }
    const context=`${bot.mode}:${bot.settlementAsset}`,key=`${context}:${type}:${symbol||''}:${message}`;
    const since=this.last?.key===key?this.last.since:new Date(now).toISOString();
    this.last={key,since};
    return {type,message,detail,symbol,since,nextActionAt:bot.state==='RUNNING'?nextActionAt:null,updatedAt:new Date(now).toISOString(),validUntil:new Date(now+15000).toISOString()};
  }
}
module.exports=EngineActivity;
