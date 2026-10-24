const labels={regime:'Tendencia alineada',setup:'Retroceso confirmado',structure:'Estructura preservada',momentum:'Recuperación del impulso',volume:'Participación suficiente',recovery:'Reversión confirmada'};
export const humanSentence=value=>{const text=String(value||'').trim().replace(/;/g,'.').replace(/\bRecovery\b/gi,'Recuperación').replace(/\bMomentum\b/gi,'impulso').replace(/\bSetup\b/gi,'señal').replace(/\bPullback\b/gi,'retroceso');return text.replace(/(^|[.!?]\s+)([a-záéíóúñ])/g,(_,prefix,c)=>prefix+c.toUpperCase());};
export function opportunityPresentation(detail){
 const checks=new Map((detail.checklist||[]).map(x=>[x.key,x]));
 const keys=detail.strategy==='TREND_PULLBACK'?['regime','setup','structure','momentum','volume']:detail.strategy==='BREAKOUT'?['regime','setup','recovery','momentum','volume']:['regime','setup','recovery','volume'];
 const names={...labels,...(detail.strategy==='BREAKOUT'?{setup:'Rango comprimido',recovery:'Ruptura vigente'}:detail.strategy==='MEAN_REVERSION'?{regime:'Contexto lateral',setup:'Extremo observado'}:{})};
 const signal=keys.filter(key=>checks.has(key)).map(key=>({...checks.get(key),label:names[key]}));
 const confirmed=checks.get('confirmation')?.state==='PASS',setup=checks.get('setup')?.state==='PASS';
 const descriptions={TREND_PULLBACK:'Se observó un retroceso dentro de la tendencia, como posible continuación.',BREAKOUT:'Se observó una ruptura de un rango comprimido a favor de la tendencia.',MEAN_REVERSION:'Se observó una reversión desde un extremo dentro de un contexto lateral.'};
 let summary=setup?descriptions[detail.strategy]||'Se detectó una oportunidad de operación.': 'No se guardó información suficiente para describir esta señal.';
 if(detail.strategy==='TREND_PULLBACK'&&setup&&checks.get('momentum')?.state==='PASS'&&checks.get('structure')?.state==='PASS')summary='Se observó un retroceso dentro de la tendencia y el precio recuperó impulso sin invalidar la estructura.';
 const milestones={OPPORTUNITY_CREATED:'Detectada',WAITING_ACCEPTANCE:'Esperando confirmación de ruptura',WAITING_RETEST:'Esperando prueba del nivel',WAITING_RECLAIM:'Esperando recuperación del nivel',WAITING_MICRO_CONTINUATION:'Esperando continuación del movimiento',WAITING_REVERSAL:'Esperando cambio de dirección',ACCEPTANCE_CONFIRMED:'Ruptura confirmada',RECLAIM_CONFIRMED:'Nivel recuperado',MICRO_CONTINUATION_SELECTED:'Confirmación de continuación seleccionada',MICRO_CONTINUATION_CONFIRMED:'Continuación confirmada',PRICE_REJECTION_CONFIRMED:'Reacción del precio confirmada',REVERSAL_CONFIRMED:'Cambio de dirección confirmado',CONFIRMATION_CONFIRMED:'Confirmada',SCORE_APPROVED:'Calidad aprobada',RISK_APPROVED:'Riesgo aprobado',OPPORTUNITY_EXECUTED:'Entrada ejecutada',OPPORTUNITY_REJECTED:'Descartada',OPPORTUNITY_INVALIDATED:'Señal no vigente',OPPORTUNITY_EXPIRED:'Plazo vencido'};
 const latest=new Map();for(const event of detail.timeline||[])if(milestones[event.type]&&(event.type!=='OPPORTUNITY_CREATED'||!latest.has(event.type)))latest.set(event.type,event);
 const timeline=[...latest.values()].sort((a,b)=>new Date(a.at)-new Date(b.at)).map(e=>({...e,title:milestones[e.type]}));
 return {summary:confirmed&&setup?summary.replace('Se observó','Se confirmó'):summary,signal,timeline,reason:detail.active||detail.status==='EXECUTED'?null:humanSentence(detail.reasonItems?.[0]||detail.conclusion||detail.humanReason)};
}

const finite=value=>value!==null&&value!==undefined&&value!==''&&Number.isFinite(Number(value))?Number(value):null;
export const opportunityRatio=value=>finite(value)===null?'No disponible':Number(value).toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2});
const rejectionMessages={
 REJECTED_LOW_SCORE:'La puntuación de la señal no alcanzó el mínimo requerido.',
 REJECTED_LOW_RR:'El recorrido disponible y sus costos no cumplían el requisito económico registrado para esta entrada.',
 REJECTED_SETUP_NO_LONGER_VALID:'La señal dejó de cumplir las condiciones necesarias para entrar.',
 INVALIDATED:'La estructura o la confirmación de la señal dejó de ser válida antes de entrar.',
 REJECTED_SPREAD:'La diferencia entre el precio de compra y venta superó el límite permitido.',
 REJECTED_FUNDING:'El costo de financiación del contrato superó el límite permitido.',
 REJECTED_STALE:'Los datos de mercado no estaban suficientemente actualizados para autorizar la entrada.',
 REJECTED_REGIME:'El contexto de mercado dejó de ser compatible con esta estrategia.',
 COOLDOWN:'El contrato debía completar su período de espera antes de permitir otra entrada.',
 REJECTED_CAPITAL:'No había capital disponible suficiente para abrir esta operación.',
 REJECTED_INSUFFICIENT_CAPITAL:'No había capital disponible suficiente para abrir esta operación.',
 REJECTED_CORRELATION:'La entrada habría concentrado demasiado riesgo en movimientos similares.',
 REJECTED_MAX_POSITIONS:'Ya se había alcanzado el máximo de posiciones permitido.',
 REJECTED_EXECUTION_LIQUIDITY:'No había suficiente liquidez para ejecutar la cantidad prevista dentro de los límites permitidos.',
 REJECTED_EXCHANGE_FILTER:'La cantidad prevista no cumplía los límites del contrato.',
 REJECTED_EXTERNAL_POSITION_CONFLICT:'Ya existía una posición externa en este contrato.',
 REJECTED_SYMBOL_CONCENTRATION:'Ya existía una posición en este contrato.',
 REJECTED_RISK:'La entrada no cumplía los límites de riesgo autorizados.',
 REJECTED_RISK_BUDGET:'El presupuesto de riesgo disponible no alcanzaba para esta entrada.',
 REJECTED_INSUFFICIENT_MEANINGFUL_RISK:'La cantidad autorizada era demasiado pequeña respecto del riesgo solicitado.',
 REJECTED_DIRECTIONAL_RISK:'La entrada habría superado el límite de riesgo en esa dirección.',
 REJECTED_STRATEGY_RISK:'La entrada habría superado el límite de riesgo de la estrategia.',
 REJECTED_EXPOSURE:'La entrada habría superado los límites de exposición autorizados.',
 REJECTED_LIQUIDATION_SAFETY:'La operación no conservaba suficiente distancia de seguridad frente a la liquidación.',
 ECONOMIC_COST_EVIDENCE_INVALID:'No había información válida suficiente para estimar los costos del plan.',
 ECONOMIC_PARTIAL_QUANTITY_INVALID:'El parcial o la cantidad restante no cumplían los límites del contrato.',
 ECONOMIC_EXIT_PLAN_INVALID:'Los niveles o las cantidades de salida no permitían evaluar un plan válido.',
 ECONOMIC_GEOMETRY_INVALID:'Los precios registrados no permitían evaluar un recorrido válido entre entrada, stop y objetivo.',
 REJECTED_EXECUTION:'La entrada no pudo completarse. Revisá su estado de ejecución antes de volver a intentar.',
 REJECTED_ENTRY_NO_FILL:'La orden no llegó a ejecutarse.',
 REJECTED_ENTRY_GUARD:'La entrada no estaba autorizada por los controles de seguridad.',
};

// Copy and formatting only. All numbers come from the selected historical
// evaluation; this view never decides admission or uses current defaults.
export function opportunityOutcome(detail){
 const e=detail.economics||{},code=detail.status||detail.technical?.code||'',reason=e.reason||'',
  active=detail.active===true||['DETECTED','WATCHING','READY','CONFIRMING','SCORE_BELOW_THRESHOLD'].includes(code),
  executed=code==='EXECUTED',expired=code==='EXPIRED',
  partial=['ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL','TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL'].some(c=>code===c||reason===c),
  reached=['ECONOMIC_TARGET_ALREADY_REACHED','PLANNED_TARGET_AT_OR_BEHIND_FILL','QUANTIZED_TARGET_AT_OR_BEHIND_FILL'].some(c=>code===c||reason===c),
  insufficient=code==='NET_RISK_REWARD_INSUFFICIENT'||reason==='NET_GAIN_LOSS_BELOW_MINIMUM',
  belowScore=['REJECTED_LOW_SCORE','SCORE_BELOW_THRESHOLD'].includes(code),
  critical=['PROTECTION_FAILED','OPEN_UNPROTECTED','MANUAL_REVIEW_REQUIRED','ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN','REJECTED_POST_FILL_RISK'].includes(code),
  ratio=finite(e.ratio),minimum=finite(e.minimum),targetR=finite(e.targetGrossR),partialR=finite(e.partialAtR);
 const economicRejection=active||!code||code.startsWith('ECONOMIC_')||['NET_RISK_REWARD_INSUFFICIENT','REJECTED_LOW_RR','REJECTED_ENTRY_ADMISSION'].includes(code);
 let explanation=economicRejection?(partial?'El objetivo disponible está demasiado cerca para alcanzar primero el Take Profit parcial configurado.':
  reached?'Al evaluar la entrada, el precio ya había alcanzado o atravesado el objetivo disponible. Ya no quedaba recorrido hacia ese objetivo.':
  insufficient?'El beneficio neto proyectado no alcanzó el mínimo exigido frente a la pérdida estimada al stop.':null):null;
 if(belowScore)explanation=rejectionMessages.REJECTED_LOW_SCORE;
 let comparison=economicRejection&&partial&&targetR!==null&&partialR!==null?
  `Al evaluar la entrada, el objetivo ofrecía un recorrido de ${opportunityRatio(targetR)} R y el parcial estaba configurado a ${opportunityRatio(partialR)} R.`:
  economicRejection&&insufficient&&ratio!==null&&minimum!==null?`El ratio neto evaluado era ${opportunityRatio(ratio)} y el mínimo requerido era ${opportunityRatio(minimum)}.`:
  belowScore&&finite(detail.score)!==null&&finite(detail.scoreMin)!==null?`La puntuación registrada era ${opportunityRatio(detail.score)} y el mínimo requerido era ${opportunityRatio(detail.scoreMin)}.`:null;
 const raw=detail.reasonItems?.[0]||detail.humanReason;
 const fallback=raw&&!/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/.test(raw)?humanSentence(raw):'No se cumplieron todos los controles de entrada registrados.';
 let message=explanation||rejectionMessages[code]||fallback;
 if(executed){message='Se abrió una posición. Su gestión y resultado se pueden consultar en el detalle de posición.';comparison=null;}
 else if(expired){message='Venció el plazo de entrada sin abrir una posición.';comparison=null;}
 else if(active){message=explanation?`El bot sigue evaluando esta oportunidad. Última evaluación: ${explanation.charAt(0).toLowerCase()+explanation.slice(1)}`:'El bot sigue comprobando las condiciones de entrada. Todavía no se abrió una posición.';}
 else if(critical){message='Hay una incidencia de ejecución o protección que requiere revisión. Consultá el estado de la posición antes de continuar.';comparison=null;}
 const hasNet=ratio!==null,notCalculable=e.state==='NOT_CALCULABLE'||(!hasNet&&(partial||reached));
 const netExplanation=hasNet?'Beneficio neto proyectado frente a la pérdida neta estimada al stop, considerando parcial y costos.':
  partial?'El objetivo no permite completar el parcial; este plan no tiene un ratio neto válido.':
  reached?'La entrada ya alcanzó el objetivo; no hay recorrido favorable para calcular un ratio neto válido.':
  notCalculable?'Los datos registrados no permitieron calcular un ratio neto válido para este plan.':
  active?'Todavía no hay una evaluación económica completa registrada para esta oportunidad.':'No hay una evaluación económica histórica completa para este registro.';
 const economicLabel=({APPROVED:'Economía aprobada',REJECTED:'Economía no aprobada',NOT_CALCULABLE:'Plan sin ratio neto válido',NOT_AVAILABLE:'Evaluación económica no disponible'})[e.state]||'Evaluación económica no disponible';
 return {active,executed,expired,critical,title:executed?'Entrada ejecutada':expired?'Oportunidad expirada':active?'En evaluación':critical?'Revisión necesaria':'Operación descartada',
  statusLabel:executed?'Ejecutada':expired?'Expirada':active?'En evaluación':critical?'Incidencia de ejecución':'Descartada',
  tone:critical?'critical':executed?'approved':active||expired?'neutral':'caution',message,comparison,
  netValue:hasNet?opportunityRatio(ratio):notCalculable?'No calculable':'No disponible',netExplanation,economicLabel,partialR};
}
