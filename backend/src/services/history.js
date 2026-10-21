const db = require('../models');
const {literal,fn,col,Op,where:sqlWhere}=require('sequelize');
// Same presentation classification as ExitManager.stopCloseReason; only used
// for read filters so a displayed BE/trailing close can be found by its label.
const lastStopReason="JSON_UNQUOTE(JSON_EXTRACT(`exitState`, '$.stopUpdates[last].reason'))";
const closeReasonSql=`CASE WHEN \`closeReason\` = 'STOP_LOSS' THEN CASE WHEN ${lastStopReason} LIKE '%TRAILING%' THEN 'TRAILING_STOP' WHEN ${lastStopReason} = 'BREAK_EVEN' THEN 'BREAK_EVEN' WHEN COALESCE(\`currentStop\`,0) <> COALESCE(\`stopPrice\`,0) THEN 'PROTECTED_STOP' ELSE 'STOP_LOSS' END ELSE \`closeReason\` END`;
const invalid=message=>Object.assign(Error(message),{code:'INVALID_HISTORY_FILTER',status:400});
function historyWhere(bot,query={},now=Date.now()) {
  const base={...require('./measurement').measurementWhere(bot,'Position',query.measurement==='all'),managedByBot:true,status:'CLOSED'};
  const filtered={...base},symbol=String(query.symbol||'').trim().toUpperCase();
  if(symbol){if(!/^[A-Z0-9]{1,32}$/.test(symbol))throw invalid('Ingrese un contrato válido.');filtered.symbol={[Op.like]:`%${symbol}%`};}
  if(query.strategy){if(!/^[A-Z0-9_]{1,64}$/.test(query.strategy))throw invalid('Seleccione una estrategia válida.');filtered.strategy=query.strategy;}
  if(query.direction){if(!['LONG','SHORT'].includes(query.direction))throw invalid('Seleccione una dirección válida.');filtered.side=query.direction;}
  if(query.closeReason){if(!/^[A-Z0-9_]{1,64}$/.test(query.closeReason))throw invalid('Seleccione un motivo válido.');filtered[Op.and]=[...(filtered[Op.and]||[]),sqlWhere(literal(closeReasonSql),query.closeReason)];}
  const period=query.period||'all';
  if(!['all','today','7d','30d','custom'].includes(period))throw invalid('Seleccione un período válido.');
  let from=query.from,to=query.to;
  if(['today','7d','30d'].includes(period)) {
    const end=new Date(now);end.setUTCHours(0,0,0,0);const start=new Date(end);
    start.setUTCDate(start.getUTCDate()-({today:0,'7d':6,'30d':29})[period]);
    from=start.toISOString().slice(0,10);to=end.toISOString().slice(0,10);
  }
  const parse=value=>{const date=new Date(`${value}T00:00:00Z`);if(!/^\d{4}-\d{2}-\d{2}$/.test(value)||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==value)throw invalid('Seleccione fechas válidas.');return date;};
  const start=from?parse(from):null,end=to?parse(to):null;
  if(start&&end&&start>end)throw invalid('La fecha inicial no puede ser posterior a la final.');
  if(start||end){if(end)end.setUTCDate(end.getUTCDate()+1);filtered.closedAt={...(start?{[Op.gte]:start}:{}),...(end?{[Op.lt]:end}:{})};}
  return {base,filtered};
}

// Sort only narrow IDs, never position JSON blobs or a join product of fills
// and orders. Details are loaded on demand by /positions/:id.
async function historyPage(bot, query = {}) {
  return db.sequelize.transaction({ isolationLevel: 'REPEATABLE READ', readOnly: true }, transaction => historyPageRead(bot, query, transaction));
}
async function historyPageRead(bot, query, transaction) {
  bot = await require('./measurement').measurementContext(bot, transaction);
  const asOf = new Date().toISOString();
  const requestedPage = Math.max(1, parseInt(query.page, 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(query.pageSize, 10) || 20));
  const {base,filtered:where}=historyWhere(bot,query,new Date(asOf).getTime());
  // Same filtered universe and snapshot as the page, without loading its rows.
  // netPnl is DECIMAL: classify its exact economic sign, never the close reason.
  const [counts] = await db.Position.findAll({ attributes: [[fn('COUNT',col('id')),'total'],
    ...[['> 0','wins'],['< 0','losses'],['= 0','breakeven'],['IS NULL','unclassified']]
      .map(([condition,key])=>[fn('SUM',literal(`CASE WHEN \`netPnl\` ${condition} THEN 1 ELSE 0 END`)),key])],
    where, raw:true, transaction });
  const summary=Object.fromEntries(['total','wins','losses','breakeven','unclassified'].map(key=>[key,Number(counts?.[key] || 0)]));
  const decisive=summary.wins+summary.losses;
  summary.winRate=decisive ? summary.wins/decisive*100 : null;
  const total = summary.total;
  const pages=Math.max(1,Math.ceil(total/pageSize)),page=Math.min(requestedPage,pages);
  const ids = await db.Position.findAll({ attributes: ['id'], where, order: [['closedAt', 'DESC'], ['id', 'DESC']], offset: (page - 1) * pageSize, limit: pageSize, raw: true, transaction });
  const found = ids.length ? await db.Position.findAll({ where: { ...where, id: ids.map(p => p.id) }, attributes: { exclude: ['thesis', 'policySnapshot', 'exchangeSnapshot', 'fundingState'], include: [...['margin','notional','quantity'].map(field=>[literal("JSON_UNQUOTE(JSON_EXTRACT(`thesis`, '$.initialExecution."+field+"'))"),'initial'+field[0].toUpperCase()+field.slice(1)])] }, transaction }) : [];
  const byId = new Map(found.map(p => [p.id, p]));
  let filterOptions;
  if(query.includeFilters==='1'){
    const strategies=await db.Position.findAll({attributes:['strategy'],where:base,group:['strategy'],order:[['strategy','ASC']],raw:true,transaction});
    const reasons=await db.Position.findAll({attributes:[[literal(closeReasonSql),'reason']],where:base,group:[literal(closeReasonSql)],raw:true,transaction});
    filterOptions={strategies:strategies.map(p=>p.strategy).filter(Boolean),closeReasons:reasons.map(p=>p.reason).filter(Boolean).sort()};
  }
  const rows = ids.map(p => byId.get(p.id)).filter(Boolean);
  const paperIntegrity = await require('./paper-integrity').read(db,
    query.measurement === 'all' ? { ...bot, paperAccountStartedAt: new Date(0) } : bot, rows, transaction);
  return { rows, total, summary, page, pageSize, pages, asOf, paperIntegrity, ...(filterOptions?{filterOptions}:{}) };
}
module.exports = { historyPage,historyWhere };
