function activityMessage(event) {
  if (
    ["ENGINE_STATE_CHANGED", "ENGINE_DEGRADATION_ESCALATED"].includes(
      event.type,
    )
  ) {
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
  const [snapshot,credentials,events]=await Promise.all([engine.snapshot(),db.ExchangeCredential.findOne({attributes:[...credentialFields('binance'),'status','lastVerifiedAt','verification']}),db.Event.findAll({where:{type:['POSITION_OPENED','POSITION_CLOSED','ENGINE_STATE_CHANGED','ENGINE_DEGRADATION_ESCALATED','LIVE_POSITION_OPENED','LIVE_POSITION_CLOSED']},attributes:['id','type','message','metadata','createdAt','mode'],order:[['id','DESC']],limit:6})]);
  return {...snapshot,at:new Date().toISOString(),activity:events.map(e=>({id:e.id,at:e.createdAt,message:activityMessage(e),mode:e.mode})),system:{state:['DEGRADED','RECONCILING','ERROR'].includes(snapshot.state)?'ATTENTION':'OPERATIONAL',backend:'CONNECTED',database:'CONNECTED',credentials:credentialView(credentials,'binance'),marketData:snapshot.market?.state||'NOT_INITIALIZED',lease,publicRest:engine.binance?.publicReadHealth||null,reconciliation:snapshot.mode==='PAPER'?'NOT_REQUIRED':snapshot.systemHealth==='UNSAFE'||snapshot.state==='RECONCILING'?'PENDING':snapshot.lastReconciliation?'VERIFIED':'NOT_VERIFIED'}};
}
module.exports={overview,activityMessage};
