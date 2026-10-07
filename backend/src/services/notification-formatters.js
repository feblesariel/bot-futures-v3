// Presentation only: values are canonical accounting / execution evidence.
const { engineDisplayName } = require('./product');
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = (value, max=2, min=0) => finite(value) ? new Intl.NumberFormat('es-AR',{maximumFractionDigits:max,minimumFractionDigits:min}).format(Number(value)===0?0:Number(value)) : null;
const signed = (value, text) => text == null ? null : `${Number(value)>0?'+':''}${text}`;
const asset = value => typeof value==='string' && /^[A-Z0-9]{1,16}$/.test(value) ? value : null;
const symbol = value => typeof value==='string' && /^[A-Z0-9]{2,32}$/.test(value) ? value : 'Contrato';
const strategies = {TREND_PULLBACK:'Retroceso en tendencia',BREAKOUT:'Ruptura de rango',MEAN_REVERSION:'Reversión a la media',PAPER_TEST:'Prueba PAPER'};
const reasons = {
 BREAK_EVEN:'Punto de equilibrio',BREAK_EVEN_CLOSE:'Punto de equilibrio',TRAILING_STOP:'Trailing Stop',ATR_TRAILING:'Trailing por ATR',SWING_TRAILING:'Trailing por estructura',R_BASED_TRAILING:'Trailing por R',PROTECTED_STOP:'Stop protegido',
 STOP_LOSS:'Stop Loss',TAKE_PROFIT:'Take Profit',TIME_STOP:'Cierre por tiempo',TRAILING:'Trailing Stop',MANUAL:'Cierre manual',MANUAL_CLOSE:'Cierre manual',MANUAL_BINANCE_CLOSE:'Cierre manual en Binance',PARTIAL_TAKE_PROFIT:'Take Profit parcial',
 SAFETY_FLATTEN_PROTECTION_UNCONFIRMED:'Protección inicial sin confirmar',SAFETY_FLATTEN_POST_FILL_RISK:'Riesgo posterior al fill fuera de límites',PROTECTION_FAILED:'Protección sin confirmar',
 DAILY_LOSS:'Límite diario de pérdida alcanzado',WEEKLY_LOSS:'Límite semanal de pérdida alcanzado',MAX_DRAWDOWN:'Límite de drawdown alcanzado',MAX_V3_OPEN_RISK:'Límite de riesgo abierto alcanzado',MAX_TOTAL_OPEN_RISK:'Límite de riesgo abierto',MAX_POSITIONS:'Límite de posiciones',EXTERNAL_EXPOSURE:'Exposición externa incompatible',INSUFFICIENT_BINANCE_AVAILABLE:'Margen disponible insuficiente',INSUFFICIENT_CAPITAL:'Capital disponible insuficiente',
 MARKET_WS_STALE:'Datos de mercado temporalmente desactualizados',MARKET_NOT_READY:'Datos de mercado sin sincronizar',WS_RATE_LIMIT:'Límite temporal de datos de mercado',LEASE_LOST:'Control exclusivo de la base de datos perdido',DATABASE_LEASE_LOST:'Control exclusivo de la base de datos perdido',ENGINE_FAILURE:'Fallo del motor',START_FAILED:'No se pudo completar el inicio',
 RECONCILIATION_FAILED:'El estado de una operación todavía no pudo confirmarse',RECONCILIATION_REQUIRED:'El estado de una operación todavía no pudo confirmarse',LIVE_RECONCILIATION_REQUIRED:'El estado de una operación todavía no pudo confirmarse',EXECUTION_STATE_UNKNOWN:'El estado de una operación todavía no pudo confirmarse',ORDER_UNCERTAIN:'El estado de una operación todavía no pudo confirmarse',BINANCE_FILL_UNKNOWN:'Faltan ejecuciones por confirmar en Binance',EXECUTION_FAILED:'No se pudo confirmar una operación',TRANSIENT_DATABASE_ERROR:'Conexión con la base de datos interrumpida',LIVE_OWNERSHIP_CONFLICT:'Una operación en Binance no coincide con los registros del bot',MANUAL_REVIEW_REQUIRED:'Una operación necesita revisión manual',LIVE_MANUAL_REVIEW_REQUIRED:'Una operación necesita revisión manual'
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
const strategy = p => [side(p.side) ? `${p.side==='SHORT'?'🔴':'🟢'} ${p.side}` : null,strategies[p.strategy]].filter(Boolean).join(' · ') || null;
const money = (value, currency, showSign=false) => {
 if(!finite(value)||!asset(currency))return null;
 const absolute=Math.abs(Number(value)),digits=showSign&&absolute>0&&absolute<.01?Math.min(8,Math.ceil(-Math.log10(absolute))+1):2;
 const text=`${number(value,digits,2)} ${currency}`;
 return showSign?signed(value,text):text;
};
function precision(step, fallback) {
 if(!finite(step)||Number(step)<=0)return fallback;
 const [coefficient,exponent='0']=String(Number(step)).toLowerCase().split('e');
 return Math.min(10,Math.max(0,(coefficient.split('.')[1]||'').length-Number(exponent)));
}
const price = (value, tick) => {
 if(!finite(value)||Number(value)<=0)return null;
 const digits=precision(tick,Number(value)<1?6:Number(value)<100?4:2);
 return number(value,digits,finite(tick)&&Number(tick)>0?digits:Number(value)>=1?Math.min(2,digits):0);
};
const percent = value => finite(value) ? `${number(value,2)} %` : null;
const r = value => finite(value) ? signed(value,number(value,2,2)) : null;
function duration(seconds) {
 if(!finite(seconds)||Number(seconds)<0)return null;
 const s=Math.floor(Number(seconds)),m=Math.floor(s/60),h=Math.floor(m/60),d=Math.floor(h/24);
 return d?`${d} d ${h%24} h`:h?`${h} h ${m%60} min`:m?`${m} min`:`${s} s`;
}
const line = (label, value) => value == null ? null : `${label}: ${value}`;
const join = (...lines) => lines.filter(value=>value!==null&&value!==undefined&&value!==false).join('\n');
const pending = p => {
 const status=p.thesis?.commissionAccounting?.status||p.realizedResult?.commissionValuationStatus;
 return status!=null && status!=='VALUED';
};
const profile = value => ({CONSERVATIVE:'Conservador',BALANCED:'Moderado',AGGRESSIVE:'Agresivo',CUSTOM:'Personalizado'})[value];
const prices = (...values) => values.filter(Boolean).join(' · ') || null;
const elapsed = (from,to) => Number.isFinite(Date.parse(from)) && Number.isFinite(Date.parse(to)) ? (Date.parse(to)-Date.parse(from))/1000 : null;
const safetyReasons = {INVALID_TARGET_OR_RR:'R:R fuera del mínimo permitido',MAX_RISK_PER_TRADE:'Riesgo por operación fuera del límite',PROTECTION_UNCONFIRMED:'Protección inicial sin confirmar'};
const escape = value => String(value).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
const bold = value => value==null?null:`<b>${escape(value)}</b>`;
const reconciliationReasons = new Set(['RECONCILIATION_REQUIRED','LIVE_RECONCILIATION_REQUIRED','RECONCILIATION_FAILED','RECONCILIATION_TIMEOUT','EXECUTION_STATE_UNKNOWN','ORDER_UNCERTAIN','BINANCE_FILL_UNKNOWN','LIVE_OWNERSHIP_CONFLICT','MANUAL_REVIEW_REQUIRED','LIVE_MANUAL_REVIEW_REQUIRED']);
const capitalReasons = new Set(['INSUFFICIENT_CAPITAL','INSUFFICIENT_BINANCE_AVAILABLE','OPERATING_CAPITAL']);
function initialRR(p,initial) {
 // Prefer a persisted actual ratio. Otherwise format the exact relationship
 // between confirmed entry/SL/TP; a scanner's planned expectedRR is not a fill.
 const stored=initial.actualRR ?? p.thesis?.initialExecution?.actualRR;
 if(finite(stored))return Number(stored);
 const entry=initial.entryPrice,stop=initial.stopPrice,target=initial.targetPrice;
 if(![entry,stop,target].every(finite)||!side(p.side))return null;
 const sign=p.side==='LONG'?1:-1,risk=(Number(entry)-Number(stop))*sign,reward=(Number(target)-Number(entry))*sign;
 return risk>0&&reward>0?reward/risk:null;
}

function formatNotification(type,data={}) {
 try {
  const p=data.position||data,currency=p.settlementAsset,tick=p.tickSize||p.exchangeSnapshot?.tick;
  if (['START','STOP'].includes(type) && !['LIVE','PAPER'].includes(data.mode)) return null;
  if(type==='START')return join(bold('▶️ Trading Bot V3 · '+data.mode+' ACTIVO'),
    line('Capital operativo',money(data.operatingCapital,data.settlementAsset)),line('Perfil',profile(data.policy?.riskProfile)),
    line('Riesgo/trade',finite(data.policy?.maxRiskPerTradePct)?number(data.policy.maxRiskPerTradePct,2,2)+' %':null),'',
    line('Scanner',finite(data.analyzedMarkets)?number(data.analyzedMarkets,0)+' mercados':null),line('Watch',number(data.activeWatch,0)),
    '', 'Buscando oportunidades.');
  if(type==='STOP')return join(bold('⏸️ Trading Bot V3 · PAUSADO'),'No se abrirán nuevas posiciones.','',
    line('Posiciones abiertas',number(data.openPositions,0)),line('Capital operativo',money(data.operatingCapital,data.settlementAsset)),
    Number(data.openPositions)>0 ? data.managingPositions&&data.protectionsConfirmed===true
      ? 'Las posiciones existentes continúan administradas.' : 'Las posiciones abiertas requieren verificar su protección.' : null);
  if(type==='ENTRY') {
    const initial=p.initialExposure || p.thesis?.initialExecution || {};
    const exposure={...initial,entryPrice:initial.entryPrice??p.entryPrice,stopPrice:initial.stopPrice??p.stopPrice,targetPrice:initial.targetPrice??p.targetPrice};
    return join(bold((p.side==='SHORT'?'🔴':p.side==='LONG'?'🟢':'⚪')+' '+symbol(p.symbol)+' · '+(side(p.side)||'POSICIÓN ABIERTA')),strategies[p.strategy]||null,'',
      line('Entrada',price(exposure.entryPrice,tick)),line('SL',price(p.currentStop??exposure.stopPrice,tick)),line('TP',price(p.targetPrice??exposure.targetPrice,tick)),'',
      line('Margen',money(initial.margin,currency)),line('Nocional',money(initial.notional,currency)),line('Apalancamiento',finite(initial.leverage)?number(initial.leverage,2)+'×':null),
      line('Riesgo',money(initial.riskUsd??p.initialRiskUsd,currency)),line('R:R',finite(initialRR(p,exposure))?number(initialRR(p,exposure),2,2):null));
  }
  if(type==='PARTIAL'){
    const d=data.partial||{},confirmed=d.accountingConfirmed===true && d.valuationPending!==true;
    const manual=d.manual===true;
    return join(bold('🟡 '+symbol(p.symbol)+' · Parcial'+(finite(d.closedPct)?' '+percent(d.closedPct):'')),strategy(p),
      manual?'Salida parcial realizada desde Binance.':null,'',line('Salida',price(d.price,tick)),
      bold(line('Resultado parcial',confirmed?money(d.netPnl,currency,true):null)),line('R realizado',confirmed?r(d.realizedR):null),
      line('Restante',percent(d.remainingPct)),
      prices(line('Nocional restante',money(d.remainingExposure?.notional,currency)),line('Margen restante',money(d.remainingExposure?.margin,currency))),
      p.status==='OPEN_PROTECTED'?line('SL actual',price(p.currentStop,tick)):null,p.status==='OPEN_PROTECTED'?line('TP',price(p.targetPrice,tick)):null);
  }
  if(type==='CLOSE'){
    const result=p.realizedResult||p;
    if(pending(p)||!finite(result.netPnl)||result.reconciles===false || p.mode==='LIVE' && result.source!=='POSITION_ACCOUNTING')return null;
    const initial=p.initialExposure || p.thesis?.initialExecution || {},be=['BREAK_EVEN','BREAK_EVEN_CLOSE'].includes(p.closeReason),
      manual=['MANUAL','MANUAL_CLOSE','MANUAL_BINANCE_CLOSE'].includes(p.closeReason),safety=/^(SAFETY_FLATTEN_|SAFETY_CLOSE_)/.test(p.closeReason || '');
    const net=Number(result.netPnl),icon=safety?'⚠️':manual?'🔵':be||net===0?'⚪':net<0?'❌':'✅';
    const title=safety?'CIERRE DE SEGURIDAD':manual?'CIERRE MANUAL':be||net===0?'CERRADA EN EQUILIBRIO':net<0?'CERRADA CON PÉRDIDA':'CERRADA CON GANANCIA';
    const cause=p.thesis?.postFillRisk?.violations?.map(v=>safetyReasons[v]).filter(Boolean).slice(0,2).join(' · ');
    return join(bold(icon+' '+symbol(p.symbol)+' · '+title),strategy(p),
      manual?p.closeReason==='MANUAL_BINANCE_CLOSE'?'Salida realizada desde Binance.':'Salida manual realizada desde la aplicación.':
      safety?p.closeReason==='SAFETY_FLATTEN_POST_FILL_RISK'?'La posición no cumplió los límites tras la entrada y fue cerrada automáticamente.':'La posición fue cerrada automáticamente para proteger el capital.':
      line('Motivo',reasons[p.closeReason]||'Cierre confirmado'),
      safety?line('Motivo',cause || reason(p.closeReason)):null,'',
      prices(line('Entrada',price(initial.entryPrice??p.entryPrice,tick)),line('Salida',price(p.exitPrice,tick))),
      bold(line('Neto',money(result.netPnl,currency,true))),line('R',r(p.realizedR)),
      !be&&!manual&&!safety?line('PnL bruto',money(result.grossPnl,currency,true)):null,
      !be&&!manual&&!safety?prices(line('Comisiones',finite(result.commissions)?money(-Number(result.commissions),currency,true):null),line('Funding',money(result.funding,currency,true))):null,
      line('Duración',duration(elapsed(p.openedAt,p.thesis?.executionState?.closedFillAt || p.closedAt))));
  }
  if(type==='RECOVERY')return join(bold('✅ '+(data.symbol?symbol(data.symbol)+' · DATOS RECUPERADOS':'Trading Bot V3 · '+(data.normalOperation===true?'OPERACIÓN NORMAL':'PROBLEMA RESUELTO'))),
    data.market?'Datos de mercado recuperados.':'El problema operativo fue resuelto.',
    data.symbol?'El contrato vuelve a estar habilitado para evaluación.':data.normalOperation===true?'Nuevas entradas habilitadas nuevamente.':'Las nuevas entradas siguen sujetas a los controles de seguridad.',
    line('Incidente',duration(data.incidentSeconds)));
  if(['DEGRADED','CRITICAL','RISK_LOCK'].includes(type)) {
    const checking=reconciliationReasons.has(data.reason),capital=capitalReasons.has(data.reason),risk=type==='RISK_LOCK'&&!capital;
    return join(bold('⚠️ '+(data.symbol&&!checking?symbol(data.symbol)+(data.market?' · DATOS NO ACTUALIZADOS':' · ATENCIÓN'):
      'Trading Bot V3 · '+(checking?'VERIFICANDO BINANCE':capital?'CAPITAL':risk?'LÍMITE DE RIESGO':'ATENCIÓN'))),
      data.market?(data.symbol?'Nuevas entradas bloqueadas para este contrato.':'Datos de mercado insuficientes.'):
        capital?'El capital operativo disponible no permite nuevas entradas.':(checking&&data.symbol?symbol(data.symbol)+': ':'')+reason(data.reason)+'.',
      data.market&&data.symbol?data.globalBlocked?'Nuevas entradas bloqueadas en todo el bot.':data.globalHealthy?'El resto del bot continúa operativo.':'Las demás entradas siguen sujetas a los controles de seguridad.':
        'Nuevas entradas bloqueadas temporalmente.',
      capital?line('Capital operativo',money(data.operatingCapital,data.settlementAsset)):null,
      data.symbol&&data.protectionsConfirmed===true?'La posición mantiene sus protecciones.':null,
      !data.symbol&&!capital?line('Posiciones abiertas protegidas',number(data.protectedPositions,0)):null);
  }
  if(type==='TEST')return '🤖 Trading Bot V3\n\nTelegram conectado correctamente.';
  return null;
 }catch{return null;}
}
module.exports={formatNotification,number,money,price,percent,r,duration,reason,isKnownReason,state,side,version,reconciliationReasons,capitalReasons};
