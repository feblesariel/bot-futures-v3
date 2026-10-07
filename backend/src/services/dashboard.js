function activityMessage(event) {
  if(event.type==='STOP_UPDATED')return `${event.metadata?.symbol||'Posición'}: Stop actualizado`;
  if(event.type==='UNPROTECTED_AUTO_CLOSE')return 'Fallo al actualizar protección; cierre de emergencia iniciado';
  if(event.type==='UNPROTECTED_CLOSE_FAILED')return 'Intervención requerida: cierre de seguridad sin confirmar';
  if(event.type==='SAFETY_POSITION_CLOSED')return `${event.metadata?.symbol||'Posición'} cerrada por seguridad`;
  if (
    ["ENGINE_STATE_CHANGED", "ENGINE_DEGRADATION_ESCALATED"].includes(
      event.type,
    )
  ) {
    if(event.metadata?.reason==='EXECUTION_STATE_UNKNOWN')return 'Motor pausado por verificación de ejecución';
    if(event.metadata?.reason==='STOP_REPLACEMENT_CONFLICT')return 'Reemplazo del STOP requiere revisión';
    if(event.metadata?.to==='RUNNING' && event.metadata?.reason==='AUTO_RECOVERY')return 'Motor reanudado';
    return (
      {
        RUNNING: "Futuros inició su operación",
        STOPPED: "Futuros se detuvo",
        STOPPING: "Futuros está completando las operaciones pendientes",
        DEGRADED: "Futuros necesita atención",
        RECONCILING: "Futuros está verificando sus operaciones",
      }[event.metadata?.to] || "Futuros actualizó su estado"
    );
  }
  if(event.type==='EXECUTION_RECONCILED')return 'Ejecución conciliada con Binance';
  if(event.type==='ENGINE_RECOVERED_WAITING_FOR_MANUAL_START')return 'Estado verificado; se requiere reinicio manual';
  const symbol = String(event.message || "").match(
    /\b[A-Z0-9]+(?:USDT|USDC)\b/,
  )?.[0];
  const side = String(event.message || "").match(/\b(?:LONG|SHORT)\b/)?.[0];
  if (event.type.endsWith("POSITION_OPENED")) {
    return ["Futuros abrió", symbol || "una posición", side]
      .filter(Boolean)
      .join(" ");
  }
  if (event.type.endsWith("POSITION_CLOSED")) {
    return "Futuros cerró " + (symbol || "una posición");
  }
  return "Futuros registró una actividad";
}
async function overview(db, engine, lease = null) {
  const {credentialView,credentialFields}=require('./credential-status');
  const [snapshot,credentials,events]=await Promise.all([engine.snapshot(),db.ExchangeCredential.findOne({attributes:[...credentialFields('binance'),'status','lastVerifiedAt','verification']}),db.Event.findAll({where:{type:['POSITION_OPENED','POSITION_CLOSED','ENGINE_STATE_CHANGED','ENGINE_DEGRADATION_ESCALATED','LIVE_POSITION_OPENED','LIVE_POSITION_CLOSED','EXECUTION_RECONCILED','ENGINE_RECOVERED_WAITING_FOR_MANUAL_START','STOP_UPDATED','UNPROTECTED_AUTO_CLOSE','UNPROTECTED_CLOSE_FAILED','SAFETY_POSITION_CLOSED']},attributes:['id','type','message','metadata','createdAt','mode'],order:[['id','DESC']],limit:6})]);
  const reconciliation=snapshot.reconciliation || engine.reconciliationStatus?.();
  return {...snapshot,at:new Date().toISOString(),activity:events.map(e=>({id:e.id,at:e.createdAt,message:activityMessage(e),mode:e.mode})),system:{state:['DEGRADED','RECONCILING','ERROR'].includes(snapshot.state)||['DEGRADED','UNSAFE'].includes(snapshot.systemHealth)?'ATTENTION':'OPERATIONAL',backend:'CONNECTED',database:'CONNECTED',credentials:credentialView(credentials,'binance'),marketData:snapshot.market?.state||'NOT_INITIALIZED',lease,publicRest:engine.binance?.publicReadHealth||null,reconciliation:snapshot.mode==='PAPER'?'NOT_REQUIRED':reconciliation?.state==='CONFIRMED'?'VERIFIED':reconciliation?.state || 'NOT_VERIFIED'}};
}
module.exports={overview,activityMessage};
