// Presentation only: values are canonical accounting / execution evidence.
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));
const number = (value, max=2, min=0) => finite(value) ? new Intl.NumberFormat('es-AR',{maximumFractionDigits:max,minimumFractionDigits:min}).format(Number(value)===0?0:Number(value)) : null;
const signed = (value, text) => text == null ? null : `${Number(value)>0?'+':''}${text}`;
const asset = value => typeof value==='string' && /^[A-Z0-9]{1,16}$/.test(value) ? value : null;
const symbol = value => typeof value==='string' && value.trim() ? value.replace(/[\r\n\x00-\x1f]/g,' ').slice(0,48) : 'Contrato';
const strategies = {TREND_PULLBACK:'Trend Pullback',BREAKOUT:'Breakout',MEAN_REVERSION:'Mean Reversion',PAPER_TEST:'Prueba PAPER'};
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
reasons.MARK_PRICE_UNAVAILABLE='Una posición no dispone de mark price válido para su gestión';
const isKnownReason = code => Object.hasOwn(reasons,code);
const reason = code => reasons[code] || 'Incidente pendiente de confirmar';
const state = code => states[code] || 'Estado pendiente de confirmar';
const side = value => ['LONG','SHORT'].includes(value) ? value : null;
const strategy = p => [side(p.side) ? `${p.side==='SHORT'?'🔴':'🟢'} ${p.side}` : null,strategies[p.strategy]].filter(Boolean).join(' · ') || null;
const money = (value, currency, showSign=false) => {
 if(!finite(value)||!asset(currency))return null;
 const absolute=Math.abs(Number(value)),digits=showSign&&absolute>0&&absolute<.01?Math.min(8,Math.ceil(-Math.log10(absolute))+1):2;
 const text=`${number(value,digits,2)} ${currency}`;
 return showSign?signed(value,text).replace(/^-/,'−'):text;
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
  if(type==='TEST')return '🤖 Trading Bot V3\n\nTelegram conectado correctamente.';
  const p=data.position||data,mode=p.mode||data.mode;
  if(!['PAPER','LIVE'].includes(mode))return null;
  const modeLine=mode==='PAPER'?'🧪 Modo PAPER':'💵 Modo LIVE';
  const direction=p.side==='SHORT'?'🔴':'🟢';
  const contract=side(p.side)?direction+' '+symbol(p.symbol)+' · '+p.side:symbol(p.symbol);
  const resultIcon=value=>Number(value)>0?'🟢':Number(value)<0?'🔴':'⚪';
  const render=(title,...lines)=>join(bold(title),...lines.filter(v=>v!=null&&v!==false).map(escape));
  if(type==='START') {
    if(data.state && data.state!=='RUNNING')return null;
    return render('🚀 TRADING BOT V3 INICIADO',modeLine,'✅ Monitoreo y operación activos.');
  }
  if(type==='STOP')return render('🛑 TRADING BOT V3 DETENIDO',modeLine,'✅ Sin nuevas entradas.',
    Number(data.openPositions)>0?'🛡️ '+number(data.openPositions,0)+(Number(data.openPositions)===1?' posición abierta. ':' posiciones abiertas. ')+
      (data.managingPositions&&data.protectionsConfirmed===true?'La gestión continúa.':'Verificar su protección.'):null,
    data.pendingProtections===true?'⚠️ Hay protecciones pendientes de confirmar.':null);
  if(type==='ENTRY') {
    if(p.status!=='OPEN_PROTECTED'||!side(p.side))return null;
    const initial=p.initialExposure||p.thesis?.initialExecution||{};
    return render(direction+' NUEVA POSICIÓN '+p.side,'',
      (p.side==='SHORT'?'📉 ':'📈 ')+symbol(p.symbol),
      '🎯 Estrategia: '+(strategies[p.strategy]||'Estrategia del bot'),
      line('💰 Margen',money(initial.margin,p.settlementAsset)),
      line('⚡ Apalancamiento',finite(initial.leverage)?number(initial.leverage,2)+'x':null),
      line('💵 Nocional',money(initial.notional,p.settlementAsset)),'',modeLine);
  }
  if(type==='PARTIAL') {
    const d=data.partial||{},confirmed=d.accountingConfirmed===true&&d.valuationPending!==true&&finite(d.netPnl);
    return render('🎉 PARCIAL EJECUTADO','',contract,
      confirmed?resultIcon(d.netPnl)+' '+(Number(d.netPnl)>0?'Ganancia neta realizada en el parcial: ':'Resultado neto realizado en el parcial: ')+money(d.netPnl,p.settlementAsset,true):
        'Resultado neto del parcial: pendiente de confirmación.',
      d.beConfirmed===true?'🛡️✅ Stop movido a BE.':d.bePending===true?'🛡️ BE pendiente de confirmación.':null,'',modeLine);
  }
  if(type==='BREAK_EVEN') {
    if(data.confirmed!==true)return null;
    return render('🛡️✅ BREAK-EVEN CONFIRMADO','',contract,'Stop movido a BE.','',modeLine);
  }
  if(type==='CLOSE') {
    const result=p.realizedResult||p;
    if(p.status!=='CLOSED'||pending(p)||result.accountingComplete===false||result.fundingKnown===false||!finite(result.netPnl)||result.reconciles!==true||p.mode==='LIVE'&&result.source!=='POSITION_ACCOUNTING')return null;
    const friendly={BREAK_EVEN:'Break-even',BREAK_EVEN_CLOSE:'Break-even',MANUAL:'Cierre manual',MANUAL_CLOSE:'Cierre manual',MANUAL_BINANCE_CLOSE:'Cierre manual'};
    const motive=/^SAFETY_|PROTECTION_FAILED/.test(p.closeReason||'')?'Cierre de seguridad':friendly[p.closeReason]||reasons[p.closeReason]||'Cierre confirmado';
    return render('✅ POSICIÓN CERRADA','',contract,'🎯 Motivo: '+motive,
      resultIcon(result.netPnl)+' Resultado neto total: '+money(result.netPnl,p.settlementAsset,true),'',modeLine);
  }
  if(type==='RECOVERY')return render('✅ SISTEMA RECUPERADO',modeLine,
    /DATABASE|LEASE|PERSISTENCE/.test(data.reason||'')?'Conexión MySQL restablecida.':
      data.market?'Datos de mercado recuperados'+(data.symbol?' en '+symbol(data.symbol):'')+'.':'El problema operativo fue resuelto.',
    data.requiresManualStart===true?'Requiere reiniciar '+mode+' manualmente.':
      data.normalOperation===true?'✅ Nuevas entradas habilitadas.':'Se mantienen los controles de seguridad.');
  if(['DEGRADED','CRITICAL'].includes(type))return render('⚠️ PROBLEMA DETECTADO',modeLine,
    /DATABASE|PERSISTENCE/.test(data.reason||'')?'MySQL no responde.':
      data.market?'Datos de mercado desactualizados'+(data.symbol?' en '+symbol(data.symbol):'')+'.':reason(data.reason)+'.',
    data.protectionMark?'La gestión de la posición requiere recuperar un mark price válido.':
    data.market&&(data.symbol?!data.globalBlocked:data.globalBlocked===false)?(data.symbol?'🛡️ Nuevas entradas bloqueadas para este contrato.':'🛡️ Nuevas entradas bloqueadas para los contratos afectados.'):'🛡️ Nuevas entradas bloqueadas.',
    data.safetyCloseFailed===true?'⚠️ La protección requiere revisión inmediata.':
      data.protectionsConfirmed===true?'🛡️✅ Protección de la posición confirmada.':null);
  return null;
 }catch{return null;}
}
module.exports={formatNotification,number,money,price,percent,r,duration,reason,isKnownReason,state,side,reconciliationReasons,capitalReasons};
