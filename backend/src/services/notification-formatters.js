// Presentation only: consume confirmed backend values; never calculate PnL,
// fees, exposure, risk or triggers here. Unknowns are omitted or labelled.
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = (value, max=2, min=0) => finite(value) ? new Intl.NumberFormat('es-AR',{maximumFractionDigits:max,minimumFractionDigits:min}).format(Number(value)) : null;
const signed = (value, text) => text == null ? null : `${Number(value)>0?'+':''}${text}`;
const asset = value => typeof value==='string' && /^[A-Z0-9]{1,16}$/.test(value) ? value : null;
const symbol = value => typeof value==='string' && /^[A-Z0-9]{2,32}$/.test(value) ? value : 'Contrato';
const strategies = {TREND_PULLBACK:'Trend Pullback',BREAKOUT:'Breakout',MEAN_REVERSION:'Reversión a la media',PAPER_TEST:'Prueba PAPER'};
const reasons = {
  BREAK_EVEN:'Break-even',BREAK_EVEN_CLOSE:'Break-even',TRAILING_STOP:'Trailing Stop',ATR_TRAILING:'Trailing por ATR',SWING_TRAILING:'Trailing por estructura',R_BASED_TRAILING:'Trailing por R',
  STOP_LOSS:'Stop Loss',TAKE_PROFIT:'Take Profit',TIME_STOP:'Cierre por tiempo',MANUAL:'Cierre manual',MANUAL_CLOSE:'Cierre manual',PARTIAL_TAKE_PROFIT:'Take Profit parcial',
  SAFETY_FLATTEN_PROTECTION_UNCONFIRMED:'Cierre de seguridad: protección sin confirmar',SAFETY_FLATTEN_POST_FILL_RISK:'Cierre de seguridad: riesgo fuera de límites',PROTECTION_FAILED:'Protección sin confirmar',
  DAILY_LOSS:'Límite diario de pérdida',WEEKLY_LOSS:'Límite semanal de pérdida',MAX_DRAWDOWN:'Límite de drawdown',MAX_V3_OPEN_RISK:'Límite de riesgo abierto',
  MAX_TOTAL_OPEN_RISK:'Límite de riesgo abierto',MAX_POSITIONS:'Límite de posiciones',EXTERNAL_EXPOSURE:'Exposición externa incompatible',
  MARKET_WS_STALE:'Datos de mercado desactualizados',MARKET_NOT_READY:'Datos de mercado sin sincronizar',WS_RATE_LIMIT:'Límite temporal de datos de mercado',
  LEASE_LOST:'Control exclusivo de la base de datos perdido',DATABASE_LEASE_LOST:'Control exclusivo de la base de datos perdido',ENGINE_FAILURE:'Fallo del motor',
};
const states = {RECONCILING:'Reconciliando con Binance',DEGRADED:'Motor degradado',OPEN_PROTECTED:'Protección confirmada',MANUAL_REVIEW_REQUIRED:'Revisión manual requerida',PAUSED:'Entradas pausadas',STOPPED:'Motor detenido',RUNNING:'En marcha',RISK_LOCKED:'Entradas bloqueadas por riesgo'};
const reason = code => reasons[code] || 'Motivo pendiente de confirmar';
const state = code => states[code] || 'Estado pendiente de confirmar';
function money(value, currency, showSign=false) {
  if(!finite(value)||!asset(currency))return null;
  const text=`${number(value,2,2)} ${currency}`;
  return showSign?signed(value,text):text;
}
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
const percent = value => finite(value) ? `${number(value,1)}%` : null;
const r = value => finite(value) ? signed(value,`${number(value,2)} R`) : null;
function duration(seconds) {
  if(!finite(seconds)||Number(seconds)<0)return null;
  const s=Math.floor(Number(seconds)),m=Math.floor(s/60),h=Math.floor(m/60),d=Math.floor(h/24);
  return d?`${d} d ${h%24} h`:h?`${h} h ${m%60} min`:m?`${m} min ${s%60} s`:`${s} s`;
}
const line = (label, value) => value == null ? null : `${label}: ${value}`;
const join = (...lines) => lines.filter(value=>value!==null&&value!==undefined&&value!==false).join('\n');
const context = p => [p.mode==='LIVE'||p.mode==='PAPER'?p.mode:null,asset(p.settlementAsset)].filter(Boolean).join(' · ') || null;
const version = p => ['3','3.1'].includes(p.strategyEngineVersion||p.versionSnapshot?.strategyEngineVersion||p.policySnapshot?.strategyEngineVersion) ? `V${p.strategyEngineVersion||p.versionSnapshot?.strategyEngineVersion||p.policySnapshot?.strategyEngineVersion}` : null;
const strategy = p => [strategies[p.strategy],version(p)].filter(Boolean).join(' · ') || null;
const pending = p => ['PENDING','FILL_UNKNOWN'].includes(p.thesis?.commissionAccounting?.status||p.realizedResult?.commissionValuationStatus);
function render(type, data) {
  const p=data.position||data,currency=p.settlementAsset,op=p.thesis?.opportunity||{},tick=p.tickSize||p.exchangeSnapshot?.tick||op.featuresSnapshot?.exchangeFilters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize;
  const title=label=>`${label} · ${symbol(p.symbol)}`;
  if(type==='ENTRY'){
    const runner=(p.exitPolicy||p.exitState?.targetPolicy||op.exitPolicy)?.mode==='PARTIAL_RUNNER';
    const side=p.side==='SHORT'?'SHORT':p.side==='LONG'?'LONG':null;
    const quantity=number(p.quantity,precision(p.stepSize||p.exchangeSnapshot?.step,8));
    const base=asset(p.baseAsset||op.baseAsset);
    return join(title(`${side==='SHORT'?'🔴':'🟢'} APERTURA${side?' '+side:''}`),'',strategy(p),
      line('Entrada',price(p.entryPrice,tick)),line('Stop',price(p.currentStop??p.stopPrice,tick)),
      line(runner?'Runner · TP de seguridad':'Objetivo',price(p.targetPrice,tick)),
      line('Score',finite(op.score)?`${number(op.score,1)} / 100`:null),'',
      line('Cantidad',quantity?`${quantity}${base?' '+base:''}`:null),line('Riesgo',money(p.plannedRiskUsd,currency)),
      line('Leverage',finite(p.leverage)?`${number(p.leverage,1)}×`:null),line('Modo',context(p)));
  }
  if(type==='PARTIAL'){
    const partial=data.partial||{};
    return join(title('🟡 PARCIAL'),'',line('Cerrado',percent(partial.closedPct)),line('Precio',price(partial.price,tick)),
      line('Resultado parcial',partial.valuationPending?'Pendiente de valoración':money(partial.netPnl,currency,true)),
      line('Resultado R',partial.valuationPending?null:r(partial.realizedR)),line('Nivel alcanzado',partial.triggerR==null?null:r(partial.triggerR)),
      '',line('Posición restante',percent(partial.remainingPct)),line('Stop actual',price(p.currentStop,tick)),line('Modo',context(p)));
  }
  if(type==='STOP'){
    const update=data.update||{},trailing=String(update.reason||'').includes('TRAILING');
    return join(title(trailing?'🛡️ TRAILING':'🛡️ STOP ACTUALIZADO'),'',line('Motivo',reason(update.reason)),
      line('Anterior',price(update.previousStop,tick)),line('Nuevo',price(update.newStop,tick)),
      line('Máximo favorable',price(update.favorablePrice,tick)),update.confirmed===true?'\nProtección confirmada.':null,line('Modo',context(p)));
  }
  if(type==='CLOSE'){
    const result=p.realizedResult||p,net=result.netPnl,unknown=pending(p)||!finite(net);
    const seconds=data.durationSeconds??(p.closedAt&&p.openedAt?(new Date(p.closedAt)-new Date(p.openedAt))/1000:null);
    const fees=result.commissions??p.fees;
    return join(title(!unknown&&Number(net)<0?'🔻 CIERRE':'✅ CIERRE'),'',
      [strategy(p),p.side==='LONG'||p.side==='SHORT'?p.side:null].filter(Boolean).join(' · ')||null,'',
      line('Resultado neto',unknown?'Pendiente de valoración':money(net,currency,true)),line('Resultado',unknown?null:r(p.realizedR)),
      line('Duración',duration(seconds)),line('Comisiones',pending(p)?'Pendientes de valoración':money(fees,currency)),
      line('Motivo',reason(p.closeReason)),line('Modo',context(p)));
  }
  if(type==='RISK_LOCK')return join('⛔ NUEVAS ENTRADAS BLOQUEADAS','',line('Motivo',reason(data.reason)),
    data.managingPositions===true?'Las posiciones abiertas continúan gestionándose.':null,line('Estado',state(data.state)));
  if(type==='DEGRADED'||type==='CRITICAL')return join(type==='CRITICAL'?'🚨 ERROR CRÍTICO':'⚠️ MOTOR DEGRADADO','',
    line('Qué pasó',reason(data.reason)),asset(data.symbol)?line('Contrato',symbol(data.symbol)):null,
    data.safetyCloseRequested===true?'Acción de seguridad: cierre solicitado.':null,
    data.entriesBlocked===true?'No se abrirán nuevas posiciones.':null,
    data.protectionsConfirmed===true?'Las protecciones están confirmadas.':null,
    data.managingPositions===true?'Las posiciones abiertas continúan gestionándose.':null,
    line('Estado actual',state(data.state)),data.requiresManualStart===true?'Requiere revisión y reanudación manual.':null);
  if(type==='RSI_ARMED')return join(title('🔎 CANDIDATO RSI'),'',
    line('Dirección',data.direction==='LONG'||data.direction==='SHORT'?data.direction:null),line('RSI',number(data.extremeValue,1)),
    line('Retroceso requerido',number(data.currentRequiredTrail,1)),line('Validez',finite(data.validityMinutes)?`${number(data.validityMinutes,1)} min`:null),
    '\nAún no es una posición abierta.');
  if(type==='RSI_EXPIRED')return join(title('⌛ CANDIDATO RSI VENCIDO'),'','No se abrió una posición.',
    line('Validez',finite(data.validityMinutes)?`${number(data.validityMinutes,1)} min`:null),'Esperando salida de zona para habilitar otra señal.');
  if(type==='START')return join('▶️ MOTOR INICIADO','',line('Modo',context(data)),line('Motor estratégico',version(data)),line('Mercados elegibles',number(data.eligibleMarkets,0)));
  if(type==='TEST')return '✓ TELEGRAM CONECTADO\n\nTrading Bot V3 · mensaje de prueba.';
  return 'Trading Bot V3 · notificación no disponible.';
}
function formatNotification(type, data={}) {
  try{return render(type,data).slice(0,3500);}catch{return 'Trading Bot V3 · no se pudo presentar la notificación.';}
}
module.exports={formatNotification,number,money,price,percent,r,duration,reason,state};
