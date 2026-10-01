// Presentation only. Risk, fills, fees and realized R come from their owners.
const { PRODUCT_DISPLAY_NAME, engineDisplayName } = require('./product');
const { labels, profileName } = require('./risk-profiles');
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = (value, max=2, min=0) => finite(value) ? new Intl.NumberFormat('es-AR',{maximumFractionDigits:max,minimumFractionDigits:min}).format(Number(value)) : null;
const signed = (value, text) => text == null ? null : `${Number(value)>0?'+':''}${text}`;
const asset = value => typeof value==='string' && /^[A-Z0-9]{1,16}$/.test(value) ? value : null;
const symbol = value => typeof value==='string' && /^[A-Z0-9]{2,32}$/.test(value) ? value : 'Contrato';
const strategies = {TREND_PULLBACK:'Trend Pullback',BREAKOUT:'Breakout',MEAN_REVERSION:'Mean Reversion',PAPER_TEST:'Prueba PAPER'};
const reasons = {
 BREAK_EVEN:'Break-even',BREAK_EVEN_CLOSE:'Break-even',TRAILING_STOP:'Trailing Stop',ATR_TRAILING:'Trailing por ATR',SWING_TRAILING:'Trailing por estructura',R_BASED_TRAILING:'Trailing por R',PROTECTED_STOP:'Stop protegido',
 STOP_LOSS:'Stop Loss',TAKE_PROFIT:'Take Profit',TIME_STOP:'Cierre por tiempo',MANUAL:'Cierre manual',MANUAL_CLOSE:'Cierre manual',PARTIAL_TAKE_PROFIT:'Take Profit parcial',
 SAFETY_FLATTEN_PROTECTION_UNCONFIRMED:'Protección inicial sin confirmar',SAFETY_FLATTEN_POST_FILL_RISK:'Riesgo posterior al fill fuera de límites',PROTECTION_FAILED:'Protección sin confirmar',
 DAILY_LOSS:'Límite diario de pérdida alcanzado',WEEKLY_LOSS:'Límite semanal de pérdida alcanzado',MAX_DRAWDOWN:'Límite de drawdown alcanzado',MAX_V3_OPEN_RISK:'Límite de riesgo abierto alcanzado',MAX_TOTAL_OPEN_RISK:'Límite de riesgo abierto',MAX_POSITIONS:'Límite de posiciones',EXTERNAL_EXPOSURE:'Exposición externa incompatible',INSUFFICIENT_BINANCE_AVAILABLE:'Margen disponible insuficiente',INSUFFICIENT_CAPITAL:'Capital disponible insuficiente',
 MARKET_WS_STALE:'Datos de mercado temporalmente desactualizados',MARKET_NOT_READY:'Datos de mercado sin sincronizar',WS_RATE_LIMIT:'Límite temporal de datos de mercado',LEASE_LOST:'Control exclusivo de la base de datos perdido',DATABASE_LEASE_LOST:'Control exclusivo de la base de datos perdido',ENGINE_FAILURE:'Fallo del motor',START_FAILED:'No se pudo completar el inicio',
 RECONCILIATION_FAILED:'No se pudo completar la reconciliación LIVE',EXECUTION_STATE_UNKNOWN:'Estado de ejecución pendiente de confirmar',ORDER_UNCERTAIN:'Orden pendiente de confirmación',BINANCE_FILL_UNKNOWN:'Fills Binance pendientes de confirmación',EXECUTION_FAILED:'Incidente de ejecución',TRANSIENT_DATABASE_ERROR:'Interrupción temporal de base de datos',LIVE_OWNERSHIP_CONFLICT:'Exposición Binance incompatible con la posición propia'
};
const states = {RECONCILING:'Reconciliando con Binance',DEGRADED:'Motor degradado',OPEN_PROTECTED:'Protección confirmada',MANUAL_REVIEW_REQUIRED:'Revisión manual requerida',PAUSED:'Entradas pausadas',STOPPED:'Motor detenido',RUNNING:'En marcha',RISK_LOCKED:'Entradas bloqueadas por riesgo'};
reasons.SAFETY_CLOSE_FAILED='No se pudo confirmar el cierre de seguridad';
reasons.PROTECTION_UNCONFIRMED='No se pudo confirmar la protección inicial';
reasons.PROTECTION_CONFIRMATION_TIMEOUT='La confirmación de protección excedió el tiempo permitido';
reasons.BINANCE_ORDER_REJECTED='Binance rechazó la orden';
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
function entryExplanation(p, history) {
 const op=p.thesis?.opportunity||{},events=history?.lifecycle||[],instance=history?.activeInstance;
 const relevant=events.filter(e=>!instance||e.instance===instance);
 const passed=new Set(relevant.flatMap(e=>e.checks||[]));
 // Legacy Base snapshots keep evidence as generated reasons. Translate only
 // known forms; never echo arbitrary user/source text into Telegram.
 const sourceReasons=op.reasons||[];
 if(sourceReasons.includes('Tendencia 1h/4h alineada.'))passed.add('regime');
 if(sourceReasons.includes('Régimen RANGE confirmado.'))passed.add('regime');
 if(sourceReasons.some(text=>/^Pullback 15m a \d+(?:\.\d+)? ATR de EMA20 preservó estructura\.$/.test(text))){passed.add('setup');passed.add('structure');}
 if(sourceReasons.some(text=>/^Momentum 5m recuperó (LONG|SHORT)\.$/.test(text)))passed.add('momentum');
 if(sourceReasons.includes('Ruptura de rango 15m a favor de tendencia.')){passed.add('regime');passed.add('recovery');}
 if(sourceReasons.some(text=>/^Volumen \d+(?:\.\d+)?x y expansión de ATR confirmados\.$/.test(text)))passed.add('volume');
 const names={regime:op.regime==='RANGE'?'Mercado lateral':op.regime==='TREND_UP'?'Tendencia alcista':op.regime==='TREND_DOWN'?'Tendencia bajista':null,setup:p.strategy==='BREAKOUT'?'Rango y setup válidos':p.strategy==='TREND_PULLBACK'?'Pullback válido':null,recovery:p.strategy==='BREAKOUT'?'Ruptura confirmada':p.strategy==='MEAN_REVERSION'?'Recuperación RSI confirmada':'Momentum recuperado',structure:'Estructura preservada',momentum:'Momentum 5m recuperado',volume:'Volumen compatible',candleMomentum:'Vela y momentum válidos',revalidation:'Setup revalidado antes de ejecutar'};
 const lines=Object.entries(names).filter(([key,label])=>label&&passed.has(key)).map(([,label])=>`✓ ${label}`);
 if(sourceReasons.includes('Tendencia 1h/4h alineada.'))lines.push(`✓ Tendencia ${p.side==='SHORT'?'bajista':'alcista'} 1h / 4h`);
 if(sourceReasons.includes('Compresión y ruptura de rango confirmadas.'))lines.push('✓ Rango comprimido y ruptura confirmada');
 if(sourceReasons.some(text=>/^Expansión ATR temporal \d+(?:\.\d+)?x\.$/.test(text)))lines.push('✓ Expansión de volatilidad confirmada');
 for(const text of sourceReasons){const mr=text.match(/^RSI revirtió (\d+(?:\.\d+)?) puntos desde (\d+(?:\.\d+)?)\.$/);if(mr)lines.push(`✓ RSI ${p.side==='SHORT'?'máximo':'mínimo'} ${number(mr[2],1)} · recuperación ${number(mr[1],1)}`);}
 const mr=op.meanReversionEvidence||op.featuresSnapshot?.meanReversionEvidence||relevant.find(e=>e.evidence?.meanReversion)?.evidence.meanReversion;
 if(p.strategy==='MEAN_REVERSION'&&mr){
  if(finite(mr.extremeRsi))lines.push(`✓ RSI ${p.side==='SHORT'?'máximo':'mínimo'} ${number(mr.extremeRsi,1)}`);
  const current=op.featuresSnapshot?.['5m']?.rsi;
  if(finite(current)&&finite(mr.extremeRsi)&&passed.has('recovery'))lines.push(`✓ Recuperación RSI ${number(Math.abs(Number(current)-Number(mr.extremeRsi)),1)}`);
 }
 const c=relevant.filter(e=>e.type==='CONFIRMATION_CONFIRMED').at(-1)?.evidence||op.signalConfirmation;
 if(c?.confirmationAt&&finite(c.conditionValidSince))lines.push(`✓ Confirmación mantenida ${duration((Number(c.confirmationAt)-Number(c.conditionValidSince))/1000)}`);
 const min=relevant.filter(e=>e.type==='EVALUATION_STARTED').at(-1)?.evidence?.policySnapshot?.minScore??p.policySnapshot?.minScore;
 if(finite(op.score))lines.push(`✓ Score ${number(op.score,1)}${finite(min)?` / ${number(min,1)}`:''}`);
 return lines.length?join('¿Por qué entró?',...lines):null;
}
function management(p) {
 const rules=p.policySnapshot?.strategyPolicies?.[p.strategy]||p.policySnapshot?.exitRules?.[p.strategy];if(!rules)return null;
 const runner=(p.exitPolicy||p.exitState?.targetPolicy||p.thesis?.opportunity?.exitPolicy)?.mode==='PARTIAL_RUNNER';
 return join('Gestión esperada',line('Parcial',finite(rules.partialFraction)&&finite(rules.partialAtR)?`${percent(Number(rules.partialFraction)*100)} en ${r(rules.partialAtR)}`:null),line('Break-even',r(rules.breakEvenAtR)),line('Trailing',finite(rules.trailingAtR)?`desde ${r(rules.trailingAtR)}`:null),line('Target',runner?'Runner':r(rules.targetR)),line('Time stop',finite(rules.timeStopHours)?`${number(rules.timeStopHours)} h si no progresa`:null));
}
function render(type, data) {
 const p=data.position||data,currency=p.settlementAsset,op=p.thesis?.opportunity||{},tick=p.tickSize||p.exchangeSnapshot?.tick||op.featuresSnapshot?.exchangeFilters?.find(f=>f.filterType==='PRICE_FILTER')?.tickSize;
 const title=label=>`${label} · ${symbol(p.symbol)}`;
 if(type==='ENTRY')return join(title(`${p.side==='SHORT'?'🔴':'🟢'} ${side(p.side)||'POSICIÓN'} ABIERTO`),'',strategy(p),'',entryExplanation(p,data.decisionHistory),'',line('Entrada',price(p.entryPrice,tick)),line('Stop',price(p.stopPrice??p.currentStop,tick)),line('R:R planificado',number(op.expectedRR,2)),line('Riesgo',money(p.initialRiskUsd??p.plannedRiskUsd,currency)),line('Riesgo autorizado (%)',percent(p.thesis?.postFillRisk?.actualRiskPct??p.thesis?.allocation?.sizing?.effectiveRiskPct)),line('Tamaño',finite(p.quantity)?`${number(p.quantity,precision(p.stepSize||p.exchangeSnapshot?.step,8))}${asset(p.baseAsset||op.baseAsset)?' '+asset(p.baseAsset||op.baseAsset):''}`:null),line('Leverage',finite(p.leverage)?`${number(p.leverage,1)}×`:null),'',management(p),'',context(p));
 if(type==='PARTIAL'){
  const partial=data.partial||{};
  return join(title('🟡 PARCIAL EJECUTADO'),'',strategy(p),line('Cerrado',percent(partial.closedPct)),line('Precio',price(partial.price,tick)),line('Resultado parcial',partial.valuationPending?'Pendiente de valoración':money(partial.netPnl,currency,true)),line('Resultado R',partial.valuationPending?null:r(partial.realizedR)),line('Nivel alcanzado',r(partial.triggerR)),line('Posición restante',percent(partial.remainingPct??remaining(p))),line('Stop actual',price(p.currentStop,tick)),line('Próximo paso',p.managementState?.breakEven?.state==='PENDING'?'Break-even según policy':p.managementState?.trailing?.state==='PENDING'?'Trailing según policy':null),line('Comisiones',partial.valuationPending?'Pendientes de valoración':money(partial.commission,currency)),context(p));
 }
 if(type==='STOP'){
  const update=data.update||{},trailing=String(update.reason||'').includes('TRAILING');if(update.confirmed!==true)return null;
  return join(title(update.reason==='BREAK_EVEN'?'🛡️ BREAK-EVEN ACTIVADO':trailing?'🛡️ TRAILING ACTUALIZADO':'🛡️ STOP ACTUALIZADO'),'',strategy(p),line('Entrada',price(p.entryPrice,tick)),line('Anterior',price(update.previousStop,tick)),line('Nuevo',price(update.newStop,tick)),line('Precio actual',price(p.exchangeSnapshot?.markPrice??p.currentPrice,tick)),line('R actual',r(p.currentR)),line('Posición restante',percent(remaining(p))),line('Motivo',reason(update.reason)),'Protección confirmada.',context(p));
 }
 if(type==='CLOSE'){
  const result=p.realizedResult||p,unknown=pending(p)||!finite(result.netPnl),seconds=data.durationSeconds??(p.closedAt&&p.openedAt?(new Date(p.closedAt)-new Date(p.openedAt))/1000:null);
  const done=[p.managementState?.partial?.state==='COMPLETED'&&'✓ Parcial',['ACTIVE','ACTIVATED'].includes(p.managementState?.breakEven?.state)&&'✓ Break-even',['ACTIVE','ACTIVATED'].includes(p.managementState?.trailing?.state)&&'✓ Trailing'].filter(Boolean);
  return join(title(!unknown&&Number(result.netPnl)<0?'🔴 POSICIÓN CERRADA':'✅ POSICIÓN CERRADA'),'',strategy(p),'',line('Resultado neto',unknown?'Pendiente de valoración':money(result.netPnl,currency,true)),line('Resultado',unknown?null:r(p.realizedR)),line('Entrada',price(p.initialExposure?.entryPrice??p.entryPrice,tick)),line('Salida media',price(p.exitPrice,tick)),line('Duración',duration(seconds)),line('Comisiones',pending(p)?'Pendientes de valoración':money(result.commissions??p.fees,currency)),line('Funding',money(result.funding??p.funding,currency,true)),line('Motivo',reason(p.closeReason)),done.length?'Gestión realizada':null,...done,context(p));
 }
 if(type==='START')return join('▶️ MOTOR INICIADO','',PRODUCT_DISPLAY_NAME,[context(data),version(data)].filter(Boolean).join(' · '),line('Perfil',data.policy?labels[profileName(data.policy)]:null),line('Capital V3',money(data.capital,currency)),line('Mercados analizados',number(data.analyzedMarkets,0)),line('Active Watch',number(data.activeWatch,0)),line('Máx. posiciones',number(data.policy?.maxOpenPositions,0)),data.healthy===true?'Estado: Saludable':null);
 if(type==='PAUSE'||type==='STOPPED')return join(type==='PAUSE'?'⏸️ MOTOR PAUSADO':'⏹️ MOTOR DETENIDO','',context(data),'Nuevas entradas bloqueadas.',line('Posiciones propias abiertas',number(data.openPositions,0)),data.managingPositions===true?'La gestión de posiciones existentes continúa.':null,line('Estado',state(data.state)));
 if(type==='RECOVERY')return join('✅ MOTOR RECUPERADO','',data.reason==='MARKET_WS_STALE'?'Market Data actualizado nuevamente.':'Interrupción resuelta.','Nuevas entradas: Habilitadas automáticamente.',line('Posiciones abiertas',number(data.openPositions,0)),line('Interrupción',duration(data.durationSeconds)),data.healthy===true?'Estado: Saludable':null,context(data));
 if(type==='RISK_LOCK')return join('⛔ NUEVAS ENTRADAS BLOQUEADAS','',line('Motivo',reason(data.reason)),line('Pérdida diaria',money(data.dailyLoss,currency)),line('Límite diario',money(data.dailyLimit,currency)),line('Pérdida semanal',money(data.weeklyLoss,currency)),line('Límite semanal',money(data.weeklyLimit,currency)),line('Posiciones abiertas',number(data.openPositions,0)),data.managingPositions===true?'La gestión de posiciones existentes continúa.':null,line('Estado',state(data.state)),context(data));
 if(type==='DEGRADED'||type==='CRITICAL')return join(type==='CRITICAL'?'🚨 INCIDENTE DE EJECUCIÓN':'⚠️ MOTOR DEGRADADO','',line('Problema',reason(data.reason)),asset(data.symbol)?line('Contrato',symbol(data.symbol)):null,line('Acción automática',data.safetyCloseFailed===true?'Cierre de seguridad intentado; pendiente de confirmar. Nuevas entradas bloqueadas.':data.safetyCloseRequested===true?'Cierre de seguridad solicitado.':data.entriesBlocked===true?'Nuevas entradas bloqueadas temporalmente.':null),line('Posiciones abiertas',number(data.openPositions,0)),data.protectionsConfirmed===true?'Posiciones propias con protección confirmada.':null,data.managingPositions===true?(type==='CRITICAL'?'La reconciliación automática supervisa órdenes y protecciones pendientes.':'La gestión de posiciones existentes continúa.'):null,line('Recuperación',data.autoRecoverable===true?'Automática':data.requiresManualStart===true?'Revisión y reanudación manual.':null),line('Estado actual',state(data.state)),line('Código',Object.hasOwn(reasons,data.reason)?data.reason:null),line('Hora',data.at&&Number.isFinite(new Date(data.at).getTime())?new Date(data.at).toLocaleTimeString('es-AR',{timeZone:'America/Argentina/Buenos_Aires'}):null),context(data));
 if(type==='TEST')return `✓ TELEGRAM CONECTADO\n\n${PRODUCT_DISPLAY_NAME} · mensaje de prueba.`;
 return null;
}
function formatNotification(type,data={}) {try{return render(type,data)?.slice(0,3500)||null;}catch{return null;}}
module.exports={formatNotification,entryExplanation,management,number,money,price,percent,r,duration,reason,isKnownReason,state,side,version};
