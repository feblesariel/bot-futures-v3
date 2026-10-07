// Presentation only: values are canonical accounting / execution evidence.
const { engineDisplayName } = require('./product');
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = (value, max=2, min=0) => finite(value) ? new Intl.NumberFormat('es-AR',{maximumFractionDigits:max,minimumFractionDigits:min}).format(Number(value)) : null;
const signed = (value, text) => text == null ? null : `${Number(value)>0?'+':''}${text}`;
const asset = value => typeof value==='string' && /^[A-Z0-9]{1,16}$/.test(value) ? value : null;
const symbol = value => typeof value==='string' && /^[A-Z0-9]{2,32}$/.test(value) ? value : 'Contrato';
const strategies = {TREND_PULLBACK:'Retroceso en tendencia',BREAKOUT:'Ruptura de rango',MEAN_REVERSION:'Reversión a la media',PAPER_TEST:'Prueba PAPER'};
const reasons = {
 BREAK_EVEN:'Punto de equilibrio',BREAK_EVEN_CLOSE:'Punto de equilibrio',TRAILING_STOP:'Trailing Stop',ATR_TRAILING:'Trailing por ATR',SWING_TRAILING:'Trailing por estructura',R_BASED_TRAILING:'Trailing por R',PROTECTED_STOP:'Stop protegido',
 STOP_LOSS:'Stop Loss',TAKE_PROFIT:'Take Profit',TIME_STOP:'Cierre por tiempo',MANUAL:'Cierre manual',MANUAL_CLOSE:'Cierre manual',PARTIAL_TAKE_PROFIT:'Take Profit parcial',
 SAFETY_FLATTEN_PROTECTION_UNCONFIRMED:'Protección inicial sin confirmar',SAFETY_FLATTEN_POST_FILL_RISK:'Riesgo posterior al fill fuera de límites',PROTECTION_FAILED:'Protección sin confirmar',
 DAILY_LOSS:'Límite diario de pérdida alcanzado',WEEKLY_LOSS:'Límite semanal de pérdida alcanzado',MAX_DRAWDOWN:'Límite de drawdown alcanzado',MAX_V3_OPEN_RISK:'Límite de riesgo abierto alcanzado',MAX_TOTAL_OPEN_RISK:'Límite de riesgo abierto',MAX_POSITIONS:'Límite de posiciones',EXTERNAL_EXPOSURE:'Exposición externa incompatible',INSUFFICIENT_BINANCE_AVAILABLE:'Margen disponible insuficiente',INSUFFICIENT_CAPITAL:'Capital disponible insuficiente',
 MARKET_WS_STALE:'Datos de mercado temporalmente desactualizados',MARKET_NOT_READY:'Datos de mercado sin sincronizar',WS_RATE_LIMIT:'Límite temporal de datos de mercado',LEASE_LOST:'Control exclusivo de la base de datos perdido',DATABASE_LEASE_LOST:'Control exclusivo de la base de datos perdido',ENGINE_FAILURE:'Fallo del motor',START_FAILED:'No se pudo completar el inicio',
 RECONCILIATION_FAILED:'No se pudo completar la reconciliación LIVE',EXECUTION_STATE_UNKNOWN:'Estado de ejecución pendiente de confirmar',ORDER_UNCERTAIN:'Orden pendiente de confirmación',BINANCE_FILL_UNKNOWN:'Fills Binance pendientes de confirmación',EXECUTION_FAILED:'Incidente de ejecución',TRANSIENT_DATABASE_ERROR:'Interrupción temporal de base de datos',LIVE_OWNERSHIP_CONFLICT:'Exposición Binance incompatible con la posición propia'
};
const states = {RECONCILING:'Reconciliando con Binance',DEGRADED:'Motor degradado',OPEN_PROTECTED:'Protección confirmada',MANUAL_REVIEW_REQUIRED:'Revisión manual requerida',PAUSED:'Entradas pausadas',STOPPED:'Motor detenido',RUNNING:'En marcha',RISK_LOCKED:'Entradas bloqueadas por riesgo'};
reasons.STOP_REPLACE_FAILED='No pudo confirmarse el nuevo Stop Loss; cierre de emergencia iniciado';
reasons.SAFETY_CLOSE_STOP_REPLACE='Cierre de seguridad por fallo de reemplazo del Stop Loss';
reasons.SAFETY_CLOSE_FAILED='No se pudo confirmar el cierre de seguridad';
reasons.PROTECTION_UNCONFIRMED='No se pudo confirmar la protección inicial';
reasons.PROTECTION_CONFIRMATION_TIMEOUT='La confirmación de protección excedió el tiempo permitido';
reasons.BINANCE_ORDER_REJECTED='Binance rechazó la orden';
reasons.BINANCE_AUTH_FAILURE='Binance rechazó autenticación o permisos Futures';
reasons.RECONCILIATION_TIMEOUT='Conciliación excedió el plazo; requiere revisión manual';
reasons.ACCOUNTING_RISK_UNSAFE='El riesgo posterior al fill no cumple los límites autorizados';
const isKnownReason = code => Object.hasOwn(reasons,code);
const reason = code => reasons[code] || 'Incidente pendiente de confirmar';
const state = code => states[code] || 'Estado pendiente de confirmar';
const side = value => ['LONG','SHORT'].includes(value) ? value : null;
const version = p => engineDisplayName(p.strategyEngineVersion||p.versionSnapshot?.strategyEngineVersion||p.policySnapshot?.strategyEngineVersion);
const strategy = p => [strategies[p.strategy],side(p.side),version(p)].filter(Boolean).join(' · ') || null;
const money = (value, currency, showSign=false) => !finite(value)||!asset(currency) ? null : showSign ? signed(value,`${number(value,2,2)} ${currency}`) : `${number(value,2,2)} ${currency}`;
function precision(step, fallback) {
 if(!finite(step)||Number(step)<=0)return fallback;
 const [coefficient,exponent='0']=String(Number(step)).toLowerCase().split('e');
 return Math.min(10,Math.max(0,(coefficient.split('.')[1]||'').length-Number(exponent)));
}
const price = (value, tick) => {
 if(!finite(value)||Number(value)<=0)return null;
 const digits=precision(tick,Number(value)<1?6:Number(value)<100?4:2);
 return number(value,digits,Number(value)>=100?Math.min(2,digits):0);
};
const percent = value => finite(value) ? `${number(value,2)}%` : null;
const r = value => finite(value) ? signed(value,`${number(value,2)} R`) : null;
function duration(seconds) {
 if(!finite(seconds)||Number(seconds)<0)return null;
 const s=Math.floor(Number(seconds)),m=Math.floor(s/60),h=Math.floor(m/60),d=Math.floor(h/24);
 return d?`${d} d ${h%24} h`:h?`${h} h ${m%60} min`:m?`${m} min ${s%60} s`:`${s} s`;
}
const line = (label, value) => value == null ? null : `${label}: ${value}`;
const join = (...lines) => lines.filter(value=>value!==null&&value!==undefined&&value!==false).join('\n');
const context = p => [p.mode==='LIVE'||p.mode==='PAPER'?p.mode:null,asset(p.settlementAsset)].filter(Boolean).join(' · ') || null;
const pending = p => ['PENDING','FILL_UNKNOWN'].includes(p.thesis?.commissionAccounting?.status||p.realizedResult?.commissionValuationStatus);
const remaining = p => finite(p.currentExposure?.reductionPct) ? 100-Number(p.currentExposure.reductionPct) : null;
const profile = value => ({CONSERVATIVE:'Conservador',BALANCED:'Moderado',AGGRESSIVE:'Agresivo',CUSTOM:'Personalizado'})[value];
const prices = (...values) => values.filter(Boolean).join(' · ') || null;
const elapsed = (from,to) => Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to)) ? (Date.parse(to)-Date.parse(from))/1000 : null;
const safetyReasons = {INVALID_TARGET_OR_RR:'R:R fuera del mínimo permitido',MAX_RISK_PER_TRADE:'Riesgo por operación fuera del límite',PROTECTION_UNCONFIRMED:'Protección inicial sin confirmar'};

function formatNotification(type,data={}) {
 try {
  const p=data.position||data,currency=p.settlementAsset,tick=p.tickSize||p.exchangeSnapshot?.tick;
  if (['START','STOP'].includes(type) && !['LIVE','PAPER'].includes(data.mode)) return null;
  if(type==='START')return join('🟢 Trading Bot V3 · '+(data.mode==='LIVE'?'LIVE':'PAPER')+' iniciado','',
    line('Capital operativo',money(data.operatingCapital,data.settlementAsset)),
    !finite(data.operatingCapital)?line('Capital asignado',money(data.policy?.allocatedCapital,data.settlementAsset)):null,
    line('Perfil',profile(data.policy?.riskProfile)),line('Riesgo/trade',finite(data.policy?.maxRiskPerTradePct)?number(data.policy.maxRiskPerTradePct,2,2)+' %':null),
    prices(line('Scanner',number(data.analyzedMarkets,0)),line('Watch',number(data.activeWatch,0))), '', 'Operación automática activa.');
  if(type==='STOP')return join('⏸ Trading Bot V3 · Entradas pausadas','','No se abrirán nuevas posiciones.',
    data.openPositions===0?'':data.protectionsConfirmed===true&&data.managingPositions?'Las posiciones existentes continúan administradas y protegidas.':'La gestión de las posiciones existentes continúa sujeta a verificación de seguridad.',
    line(finite(data.operatingCapital)?'Capital':'Capital asignado',money(data.operatingCapital ?? data.policy?.allocatedCapital,data.settlementAsset)),line('Posiciones abiertas',number(data.openPositions,0)));
  if(type==='ENTRY') {
    const initial=p.initialExposure || p.thesis?.initialExecution || {};
    return join('🟢 '+symbol(p.symbol)+' · '+(side(p.side)||'Posición')+' abierto','',line('Estrategia',strategies[p.strategy]),
      line('Entrada',price(initial.entryPrice ?? p.entryPrice,tick)),line('SL',price(p.currentStop??p.stopPrice,tick)),line('TP',price(p.targetPrice??initial.targetPrice,tick)),'',
      line('Nocional',money(initial.notional,currency)),line('Margen',money(initial.margin,currency)),line('Apalancamiento',finite(initial.leverage)?number(initial.leverage,2)+'×':null),
      line('Riesgo',money(initial.riskUsd,currency)),line('Score',finite(p.thesis?.opportunity?.score)?number(p.thesis.opportunity.score,1,1)+' / 100':null));
  }
  if(type==='PARTIAL'){
    const d=data.partial||{};
    const confirmed=d.accountingConfirmed===true && !d.valuationPending;
    return join('🟡 '+symbol(p.symbol)+' · Cierre parcial','',line('Estrategia',strategies[p.strategy]),line('Cerrado',finite(d.closedPct)?number(d.closedPct,2)+' %':null),line('Precio',price(d.price,tick)),
      line('Resultado neto parcial',confirmed?money(d.netPnl,currency,true):null),line('R realizado',confirmed&&finite(d.realizedR)?signed(d.realizedR,number(d.realizedR,2)):null),'',
      line('Posición restante',finite(d.remainingPct)?number(d.remainingPct,2)+' %':null),line('Nocional',money(d.remainingExposure?.notional,currency)),line('Margen',money(d.remainingExposure?.margin,currency)),
      p.status==='OPEN_PROTECTED'?line('SL actual',price(p.currentStop,tick)):null,p.status==='OPEN_PROTECTED'?line('TP',price(p.targetPrice,tick)):null);
  }
  if(type==='CLOSE'){
    const result=p.realizedResult||p;
    if(pending(p)||!finite(result.netPnl)||result.reconciles===false || p.mode==='LIVE' && result.source!=='POSITION_ACCOUNTING')return null;
    const initial=p.initialExposure || {},be=['BREAK_EVEN','BREAK_EVEN_CLOSE'].includes(p.closeReason),manual=p.closeReason==='MANUAL_BINANCE_CLOSE',safety=/^(SAFETY_FLATTEN_|SAFETY_CLOSE_)/.test(p.closeReason || '');
    const icon=safety?'⚠️':manual?'🔵':be?'⚪':Number(result.netPnl)<0?'🔴':'✅';
    const cause=p.thesis?.postFillRisk?.violations?.map(v=>safetyReasons[v]).filter(Boolean).join(' · ');
    return join(icon+' '+symbol(p.symbol)+' · '+(safety?'Cierre de seguridad':manual?'Cierre manual en Binance':'Posición cerrada'),'',line('Estrategia',strategies[p.strategy]),
      safety?'La posición fue cerrada automáticamente al no cumplir los límites de seguridad.':line('Motivo',be?'Punto de equilibrio':manual?'Cierre manual':reasons[p.closeReason]||'Cierre confirmado'),
      safety?line('Motivo',cause || reason(p.closeReason)):null,'',prices(line('Entrada',price(initial.entryPrice??p.entryPrice,tick)),line('Salida',price(p.exitPrice,tick))),
      !be&&!manual&&!safety?prices(line('Nocional inicial',money(initial.notional,currency)),line('Apalancamiento',finite(initial.leverage)?number(initial.leverage,2)+'×':null)):null,
      !be&&!manual&&!safety?line('PnL bruto',money(result.grossPnl,currency,true)):null,
      !be&&!manual&&!safety?line('Comisiones',finite(result.commissions)?money(-Number(result.commissions),currency,true):null):null,
      !be&&!manual&&!safety?line('Funding',money(result.funding,currency,true)):null,
      line('Resultado neto',money(result.netPnl,currency,true)),line('R',finite(p.realizedR)?signed(p.realizedR,number(p.realizedR,2)):null),
      be?'Comisiones incluidas.':manual?'Origen: Binance manual':null,line('Duración',duration(elapsed(p.openedAt,p.thesis?.executionState?.closedFillAt || p.closedAt))));
  }
  if(type==='RECOVERY')return join('✅ '+(data.symbol?symbol(data.symbol)+' · Datos recuperados':'Trading Bot V3 · '+(data.normalOperation===true?'Operación normal restablecida':'Problema resuelto')),'',
    data.market?'Datos de mercado actualizados.':'Incidente resuelto.',data.symbol?'El contrato vuelve a estar habilitado para evaluación.':data.normalOperation===true?'Nuevas entradas nuevamente habilitadas.':'Las nuevas entradas siguen sujetas a los controles de seguridad.',line('Duración del incidente',duration(data.incidentSeconds)));
  if(['DEGRADED','CRITICAL','RISK_LOCK'].includes(type))return join('⚠️ '+(data.symbol?symbol(data.symbol)+(data.market?' · Datos no actualizados':' · Atención'):'Trading Bot V3 · Atención'),'',
    data.market?'Los datos de mercado no están suficientemente actualizados.':reason(data.reason)+'.','',
    data.market && data.symbol?'Se bloquean nuevas entradas para este contrato.':data.symbol?'Revisá el estado de la posición.':'Nuevas entradas bloqueadas temporalmente.',
    data.market && data.symbol?(data.globalBlocked?'El bot mantiene bloqueadas las nuevas entradas.':data.globalHealthy?'El resto del bot continúa operativo.':'Las demás entradas siguen sujetas a los controles de seguridad.'):null,
    data.symbol && data.protectionsConfirmed===true?'La posición mantiene sus protecciones nativas.':null,
    !data.symbol?line('Posiciones abiertas protegidas',number(data.protectedPositions,0)):null);
  if(type==='TEST')return '✅ Telegram conectado\n\nTrading Bot V3 · mensaje de prueba.';
  return null;
 }catch{return null;}
}
module.exports={formatNotification,number,money,price,percent,r,duration,reason,isKnownReason,state,side,version};
