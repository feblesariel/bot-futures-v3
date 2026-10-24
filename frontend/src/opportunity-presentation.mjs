const labels={regime:'Tendencia a favor',setup:'Retroceso observado',structure:'Niveles de la señal intactos',momentum:'El precio recuperó fuerza',volume:'Volumen suficiente',recovery:'Vuelta del precio confirmada'};
export const humanSentence=value=>{const text=String(value||'').trim().replace(/;/g,'.').replace(/\bRecovery\b/gi,'Recuperación').replace(/\bMomentum\b/gi,'impulso').replace(/\bSetup\b/gi,'señal').replace(/\bPullback\b/gi,'retroceso');return text.replace(/(^|[.!?]\s+)([a-záéíóúñ])/g,(_,prefix,c)=>prefix+c.toUpperCase());};
export function opportunityPresentation(detail){
 const checks=new Map((detail.checklist||[]).map(x=>[x.key,x]));
 const keys=detail.strategy==='TREND_PULLBACK'?['regime','setup','structure','momentum','volume']:detail.strategy==='BREAKOUT'?['regime','setup','recovery','momentum','volume']:['regime','setup','recovery','volume'];
 const names={...labels,...(detail.strategy==='BREAKOUT'?{setup:'Rango de precio estrecho',recovery:'Ruptura todavía válida'}:detail.strategy==='MEAN_REVERSION'?{regime:'Mercado lateral',setup:'Precio en un extremo del rango'}:{})};
 const signal=keys.filter(key=>checks.has(key)).map(key=>({...checks.get(key),label:names[key]}));
 const setup=checks.get('setup')?.state==='PASS';
 const descriptions={TREND_PULLBACK:'El precio retrocedió dentro de una tendencia. El bot buscaba una posible continuación de esa tendencia.',BREAKOUT:'El precio salió de un rango estrecho siguiendo la dirección de la tendencia.',MEAN_REVERSION:'El precio llegó a un extremo dentro de un mercado lateral. El bot buscaba una vuelta hacia el interior del rango.'};
 let summary=setup?descriptions[detail.strategy]||'Se detectó una oportunidad de operación.': 'No se guardó información suficiente para describir esta señal.';
 if(detail.strategy==='TREND_PULLBACK'&&setup&&checks.get('momentum')?.state==='PASS'&&checks.get('structure')?.state==='PASS')summary='El precio retrocedió dentro de una tendencia y después volvió a moverse a su favor.';
 const milestones={OPPORTUNITY_CREATED:'Detectada',WAITING_ACCEPTANCE:'Esperando confirmación de ruptura',WAITING_RETEST:'Esperando prueba del nivel',WAITING_RECLAIM:'Esperando recuperación del nivel',WAITING_MICRO_CONTINUATION:'Esperando continuación del movimiento',WAITING_REVERSAL:'Esperando cambio de dirección',ACCEPTANCE_CONFIRMED:'Ruptura confirmada',RECLAIM_CONFIRMED:'Nivel recuperado',MICRO_CONTINUATION_SELECTED:'Confirmación de continuación seleccionada',MICRO_CONTINUATION_CONFIRMED:'Continuación confirmada',PRICE_REJECTION_CONFIRMED:'Reacción del precio confirmada',REVERSAL_CONFIRMED:'Cambio de dirección confirmado',CONFIRMATION_CONFIRMED:'Confirmada',SCORE_APPROVED:'Calidad aprobada',RISK_APPROVED:'Riesgo inicial aprobado',DEPTH_SIZING:'Dimensionamiento por profundidad',OPPORTUNITY_EXECUTED:'Entrada ejecutada',OPPORTUNITY_REJECTED:'Descartada',OPPORTUNITY_INVALIDATED:'Señal no vigente',OPPORTUNITY_EXPIRED:'Plazo vencido'};
 const latest=new Map();for(const event of detail.timeline||[])if(milestones[event.type]&&(event.type!=='OPPORTUNITY_CREATED'||!latest.has(event.type)))latest.set(event.type,event);
 const timeline=[...latest.values()].sort((a,b)=>new Date(a.at)-new Date(b.at)).map(e=>({...e,title:milestones[e.type]}));
 return {summary,signal,timeline,reason:detail.active||detail.status==='EXECUTED'?null:humanSentence(detail.reasonItems?.[0]||detail.conclusion||detail.humanReason)};
}

const finite=value=>(typeof value==='number'||typeof value==='string')&&String(value).trim()!==''&&Number.isFinite(Number(value))?Number(value):null;
 export const opportunityRatio=value=>finite(value)===null?'No disponible':Number(value).toLocaleString('es-AR',{minimumFractionDigits:2,maximumFractionDigits:2});
 const groups=[
  [['ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL'],['El objetivo de ganancia está demasiado cerca','La estrategia necesita más recorrido para hacer la primera toma de ganancias. Como el objetivo estaba antes de ese punto, el bot decidió no entrar.','profit']],
  [['ECONOMIC_TARGET_ALREADY_REACHED'],['El precio ya había llegado al objetivo','Cuando el bot evaluó la entrada, el precio previsto para entrar ya había llegado al objetivo de ganancia o lo había pasado. Ya no quedaba recorrido para esta operación.','profit']],
  [['NET_RISK_REWARD_INSUFFICIENT','REJECTED_LOW_RR'],['La ganancia prevista no alcanza','Después de los costos, la ganancia prevista era demasiado baja frente a lo que se podía perder si el precio llegaba al stop. Por eso el bot decidió no entrar.','profit']],
  [['REJECTED_LOW_SCORE','SCORE_BELOW_THRESHOLD'],['La puntuación de la señal era baja','La señal no llegó a la puntuación mínima que exige el bot. Por eso no se abrió la operación.','market']],
  [['REJECTED_SETUP_NO_LONGER_VALID','INVALIDATED','STRUCTURE_INVALIDATED','TREND_STRUCTURE_LOST','PULLBACK_EXTREME_BREACHED','PULLBACK_LOCAL_STRUCTURE_BREACHED','RSI_RECOVERY_LOST','BREAKOUT_LEVEL_LOST','RANGE_INVALIDATED'],['La señal dejó de ser válida','Las condiciones que habían generado la oportunidad cambiaron antes de abrir la operación. El bot decidió no entrar.','market']],
  [['PARTICIPATION_INSUFFICIENT','VOLUME_CONDITION_LOST','SCALP_PARTICIPATION_INSUFFICIENT'],['Faltó volumen para confirmar la señal','No hubo suficiente actividad de compra y venta para confirmar la entrada. El bot decidió esperar.','market']],
  [['CONTINUATION_MOMENTUM_LOST','MOMENTUM_LOST','PULLBACK_RECOVERY_LOST','PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED'],['El movimiento perdió fuerza','La recuperación del precio dejó de acompañar la señal. El bot decidió no entrar sin esa confirmación.','market']],
  [['REJECTED_REGIME','REGIME_NO_LONGER_ELIGIBLE','PRIMARY_DIRECTION_INVALID','HTF_STRONGLY_OPPOSED'],['El mercado ya no acompañaba la señal','La dirección o el comportamiento del mercado dejó de ser adecuado para esta estrategia. El bot decidió no entrar.','market']],
  [['STRUCTURAL_TARGET_OBSTRUCTED','PULLBACK_CONTINUATION_OBSTRUCTED','PULLBACK_PRIOR_EXTREME_CORROBORATED','PULLBACK_PROTECTION_BEFORE_EXTREME_REQUIRED'],['Había un obstáculo antes del objetivo','Una zona de precio intermedia impedía completar el plan de ganancias con las condiciones exigidas. El bot decidió no entrar.','profit']],
  [['PULLBACK_OBJECTIVE_REFERENCE_LOST','PULLBACK_OBJECTIVE_REFERENCE_INVALID'],['El objetivo ya no era válido','Ya no había un objetivo de ganancia válido para esta señal. El bot decidió no entrar.','profit']],
  [['ENTRY_OVEREXTENDED','SCALP_TARGET_TOO_DISTANT','BREAKOUT_EXTENSION_INVALID'],['El precio se alejó demasiado','El precio ya estaba fuera de la zona permitida para entrar. El bot decidió no perseguir el movimiento.','market']],
  [['FROZEN_STOP_NOISE_INSUFFICIENT','SCALP_STOP_BELOW_FINANCIAL_MINIMUM'],['El stop no dejaba suficiente margen','El stop quedaba demasiado cerca para absorber los movimientos normales del precio. El bot decidió no entrar.','market']],
  [['REJECTED_SPREAD'],['Comprar y vender resultaba demasiado caro','La diferencia entre el precio de compra y el de venta superó el límite permitido. El bot evitó entrar en esas condiciones.','market']],
  [['REJECTED_FUNDING'],['El costo de financiación era alto','Mantener la posición podía costar más de lo permitido por la configuración. El bot decidió no entrar.','market']],
  [['REJECTED_STALE','FEATURES_INCOMPLETE','SCALP_CONTEXT_STALE','CONTEXT_FEATURES_INCOMPLETE'],['Faltaban datos de mercado actualizados','El bot no tenía datos suficientemente recientes y completos para comprobar la señal. No abrió la operación.','market']],
  [['COOLDOWN'],['El contrato todavía estaba en espera','No había terminado el tiempo de espera después de la operación anterior en este contrato. El bot no podía abrir otra todavía.','risk']],
  [['REJECTED_CAPITAL','REJECTED_INSUFFICIENT_CAPITAL'],['No había capital disponible suficiente','El dinero disponible para nuevas operaciones no alcanzaba para este plan. El bot no abrió la posición.','risk']],
  [['REJECTED_CORRELATION'],['Ya había demasiado riesgo en movimientos similares','La nueva operación habría concentrado más riesgo en mercados que se mueven de forma parecida. El bot respetó el límite configurado.','risk']],
  [['REJECTED_MAX_POSITIONS'],['Ya estaba abierto el máximo de posiciones','El bot ya tenía tantas posiciones como permite la configuración de esta evaluación. No abrió otra.','risk']],
  [['REJECTED_EXECUTION_LIQUIDITY'],['Faltó liquidez para entrar','No había suficientes órdenes de compra o venta para ejecutar la cantidad prevista sin empeorar demasiado el precio. El bot decidió no entrar.','market']],
  [['REJECTED_EXCHANGE_FILTER','ECONOMIC_PARTIAL_QUANTITY_INVALID','EXCHANGE_FILTER'],['La cantidad no cumplía las reglas del contrato','La cantidad de entrada o de alguna salida no cumplía los mínimos o los incrementos permitidos por el mercado. El bot no forzó la operación.','risk']],
  [['REJECTED_EXTERNAL_POSITION_CONFLICT','REJECTED_SYMBOL_CONCENTRATION'],['Ya había una posición en este contrato','El bot no abre otra operación en el mismo contrato mientras exista una posición que impida esa entrada.','risk']],
  [['REJECTED_EXPOSURE'],['Se alcanzó el límite de exposición','La nueva operación habría superado la exposición permitida. El bot respetó ese límite y no abrió otra posición.','risk']],
  [['REJECTED_RISK','RISK_LOCKED','REJECTED_RISK_BUDGET','REJECTED_INSUFFICIENT_MEANINGFUL_RISK','REJECTED_PRE_ORDER_RISK'],['El límite de riesgo no permitía entrar','El riesgo disponible no alcanzaba para abrir este plan dentro de los límites elegidos. El bot no aumentó el riesgo para conseguir la entrada.','risk']],
  [['REJECTED_DIRECTIONAL_RISK'],['Ya había suficiente riesgo en esa dirección','La nueva entrada habría superado el riesgo permitido en operaciones que apuestan a la misma dirección del precio. El bot respetó ese límite.','risk']],
  [['REJECTED_STRATEGY_RISK'],['La estrategia ya había alcanzado su límite de riesgo','No quedaba suficiente riesgo disponible para otra operación de esta estrategia. El bot decidió no entrar.','risk']],
  [['REJECTED_LIQUIDATION_SAFETY'],['Faltaba margen de seguridad','La operación quedaba demasiado cerca de la liquidación para cumplir los controles de seguridad. El bot no abrió la posición.','risk']],
  [['ECONOMIC_COST_EVIDENCE_INVALID'],['No se pudieron comprobar los costos','Faltaban datos válidos para estimar cuánto costaría abrir y cerrar la operación. Sin esa comprobación, el bot no entró.','information']],
  [['ECONOMIC_EXIT_PLAN_INVALID','ECONOMIC_GEOMETRY_INVALID'],['No se pudo comprobar el plan de ganancias','Los precios o las cantidades guardadas no permitían comprobar un plan de entrada y salida válido. El bot no abrió la operación.','information']],
  [['PULLBACK_OBJECTIVE_CONTEXT_UNAVAILABLE','SETUP_EVIDENCE_MISSING'],['Faltaba información para confirmar la señal','No había información suficiente para comprobar la señal y su objetivo. El bot no completó esos datos con suposiciones.','information']],
  [['REJECTED_ENTRY_NO_FILL'],['La orden no llegó a ejecutarse','La orden de entrada no se completó. No se considera una operación abierta sólo por haber enviado una orden.','technical']],
  [['REJECTED_ENTRY_GUARD','OPPORTUNITY_MODE_MISMATCH','STRATEGY_POLICY_UPDATE_REQUIRED','OBSOLETE_STRATEGY_EPISODE'],['Un control de seguridad bloqueó la entrada','No se pudo confirmar que la entrada estuviera autorizada en el estado actual del bot. La operación quedó bloqueada.','risk']],
  [['REJECTED_EXECUTION','REJECTED_ENTRY_ADMISSION'],['La entrada no pudo completarse','Hubo un problema al intentar abrir la operación. Revisá su estado de ejecución antes de volver a intentar.','technical']],
  [['PROTECTION_FAILED','OPEN_UNPROTECTED','MANUAL_REVIEW_REQUIRED','ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN','REJECTED_POST_FILL_RISK'],['Hay un problema de ejecución o protección','El estado de la operación o de su protección necesita revisión. Consultá el detalle de la posición antes de continuar.','technical']],
 ];
 const rejectionCopy=Object.fromEntries(groups.flatMap(([codes,copy])=>codes.map(code=>[code,copy])));
 const aliases={TARGET_AT_OR_BEFORE_REQUIRED_PARTIAL:'ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',PLANNED_TARGET_AT_OR_BEHIND_FILL:'ECONOMIC_TARGET_ALREADY_REACHED',QUANTIZED_TARGET_AT_OR_BEHIND_FILL:'ECONOMIC_TARGET_ALREADY_REACHED',NET_GAIN_LOSS_BELOW_MINIMUM:'NET_RISK_REWARD_INSUFFICIENT'};
 const criticalCodes=new Set(['PROTECTION_FAILED','OPEN_UNPROTECTED','MANUAL_REVIEW_REQUIRED','ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN','REJECTED_POST_FILL_RISK']);
 const near=(a,b)=>finite(a)!==null&&finite(b)!==null&&Math.abs(Number(a)-Number(b))<=Math.max(1e-12,Math.abs(Number(a))*1e-12);
 function basisExplanation(detail){
  const e=detail.economics||{},plan=detail.tradePlan||{},p=e.pricing;
  if(finite(e.targetGrossR)===null||finite(plan.rewardRisk)===null||opportunityRatio(e.targetGrossR)===opportunityRatio(plan.rewardRisk))return null;
  const planR=opportunityRatio(plan.rewardRisk),evaluatedR=opportunityRatio(e.targetGrossR);
  if(p&&finite(p.evaluatedEntry)!==null&&near(p.stop,plan.stop)&&near(p.target,plan.target)){
   if(detail.status!=='EXECUTED'&&near(p.entryReference,plan.entry)&&!near(p.entryReference,p.evaluatedEntry)){
    return p.mode==='PAPER'&&finite(p.paperSlippagePct)!==null?
     `El plan muestra ${planR} R antes de simular la entrada. Con el precio de entrada estimado, quedaban ${evaluatedR} R.`:
     `El plan muestra ${planR} R desde el precio de referencia. Con el precio al que se esperaba entrar, quedaban ${evaluatedR} R.`;
   }
   if(detail.status==='EXECUTED'&&!near(p.evaluatedEntry,plan.entry))return `El plan muestra ${planR} R desde el precio ejecutado. La evaluación previa a la entrada había registrado ${evaluatedR} R.`;
  }
  return `El plan registra ${planR} R y la evaluación de entrada registra ${evaluatedR} R. No hay suficiente información guardada para comparar sus precios de partida.`;
 }
 // Presentation only. Source values and decisions stay exactly as recorded.
 export function opportunityOutcome(detail){
  const e=detail.economics||{},statusCode=detail.status||detail.technical?.code||'',active=detail.active===true||['DETECTED','WATCHING','READY','CONFIRMING','SCORE_BELOW_THRESHOLD'].includes(statusCode);
  const executed=statusCode==='EXECUTED',expired=statusCode==='EXPIRED';
  let causeCode=detail.technical?.code===statusCode&&detail.technical?.effectiveCode?detail.technical.effectiveCode:statusCode;
  const generic=['INVALIDATED','REJECTED_SETUP_NO_LONGER_VALID','REJECTED_ENTRY_GUARD','REJECTED_ENTRY_ADMISSION'];
  if(generic.includes(statusCode)){
   const terminal=typeof detail.technical?.reasons==='string'?detail.technical.reasons:'';
   const known=terminal.match(/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/g)?.find(code=>rejectionCopy[code]||aliases[code]);
   if(known)causeCode=aliases[known]||known;
  }
  const economicCause=aliases[e.reason]||e.reason;
  const economicStage=active||!statusCode||statusCode.startsWith('ECONOMIC_')||['NET_RISK_REWARD_INSUFFICIENT','REJECTED_LOW_RR'].includes(statusCode);
  if(economicStage&&rejectionCopy[economicCause])causeCode=economicCause;
  const partial=causeCode==='ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',reached=causeCode==='ECONOMIC_TARGET_ALREADY_REACHED',insufficient=['NET_RISK_REWARD_INSUFFICIENT','REJECTED_LOW_RR'].includes(causeCode),belowScore=['REJECTED_LOW_SCORE','SCORE_BELOW_THRESHOLD'].includes(causeCode);
  const critical=criticalCodes.has(statusCode)||criticalCodes.has(causeCode)||criticalCodes.has(detail.technical?.code);
  const ratio=finite(e.ratio),minimum=finite(e.minimum),targetR=finite(e.targetGrossR),partialR=finite(e.partialAtR);
  const raw=detail.reasonItems?.[0]||detail.humanReason;
  const fallback=raw&&!/[A-Z][A-Z0-9]+(?:_[A-Z0-9]+)+/.test(raw)?humanSentence(raw):'No hay suficiente información guardada para explicar el resultado de esta oportunidad.';
  let [title,message,category]=rejectionCopy[causeCode]||['No se completó la entrada',fallback,'information'],comparison=null;
  if(partial&&targetR!==null&&partialR!==null)message=`Para realizar la primera toma de ganancias, la estrategia necesita un recorrido de ${opportunityRatio(partialR)} R, pero esta oportunidad sólo ofrecía ${opportunityRatio(targetR)} R. ${active?'El bot sigue esperando antes de entrar.':'Por eso el bot decidió no entrar.'}`;
  if(insufficient&&ratio!==null&&minimum!==null)comparison=`La relación entre ganancia y pérdida prevista era de ${opportunityRatio(ratio)}; el bot necesitaba al menos ${opportunityRatio(minimum)}.`;
  if(belowScore&&finite(detail.score)!==null&&finite(detail.scoreMin)!==null)comparison=`La señal obtuvo ${opportunityRatio(detail.score)} puntos; necesitaba al menos ${opportunityRatio(detail.scoreMin)}.`;
  if(causeCode==='REJECTED_MAX_POSITIONS'&&finite(detail.policyValues?.maxOpenPositions)!==null)comparison=`El límite guardado para esta evaluación era de ${detail.policyValues.maxOpenPositions} posiciones abiertas.`;
  // An older approved sizing/depth plan cannot explain a later rejection.
  const savedPlan=detail.allocation?.plan||detail.allocation;
  const matchingPlan=savedPlan&&(savedPlan.reason===causeCode||savedPlan.reason===statusCode)?savedPlan:null;
  if(category==='risk'){
   const size=matchingPlan?.sizing;
   if(!comparison&&finite(size?.requestedRiskUsd)!==null&&finite(size?.authorizedRiskUsd)!==null){
    const asset=detail.settlementAsset?' '+detail.settlementAsset:'';
    comparison=`Riesgo solicitado: ${opportunityRatio(size.requestedRiskUsd)}${asset}. Riesgo autorizado: ${opportunityRatio(size.authorizedRiskUsd)}${asset}.`;
   }
   if(causeCode==='REJECTED_INSUFFICIENT_MEANINGFUL_RISK'&&size?.bindingConstraint==='EXECUTABLE_DEPTH'){
    title='La profundidad limitó el tamaño de entrada';
    if(finite(size.effectiveRiskFraction)!==null&&finite(size.minimumEffectiveRiskFraction)!==null){
     message=`La profundidad permitía cubrir el ${opportunityRatio(size.effectiveRiskFraction*100)}% del riesgo solicitado; se requería al menos el ${opportunityRatio(size.minimumEffectiveRiskFraction*100)}%.`;
     comparison=message;
    }
   }
  }
  if(causeCode==='REJECTED_EXECUTION_LIQUIDITY'){
   const depth=matchingPlan?.sizing?.depthSizing;
   if(finite(depth?.requestedQuantity)!==null&&finite(depth?.maximumExecutableQuantity)!==null)comparison=`Se necesitaban ${opportunityRatio(depth.requestedQuantity)} unidades, pero había liquidez para ${opportunityRatio(depth.maximumExecutableQuantity)} dentro de los límites permitidos.`;
  }
  if(executed){title='La operación se abrió';message='El bot abrió la operación. Podés consultar su seguimiento y resultado en el detalle de la posición.';comparison=e.state==='APPROVED'&&ratio!==null&&minimum!==null&&ratio>=minimum?`La evaluación de ganancias cumplió el mínimo: ${opportunityRatio(ratio)} frente a ${opportunityRatio(minimum)}.`:null;category='executed';}
  else if(expired){title='Se terminó el tiempo para entrar';message='La oportunidad venció antes de que el bot pudiera abrir la operación. No se abrió ninguna posición.';comparison=null;category='expired';}
  else if(active){
   if(partial){if(targetR===null||partialR===null)message='En la última revisión, el objetivo estaba demasiado cerca para realizar la primera toma de ganancias. El bot sigue evaluando la oportunidad.';}
   else if(insufficient)message='En la última revisión, la ganancia prevista después de costos todavía no alcanzaba el mínimo. El bot sigue evaluando la oportunidad.';
   else if(belowScore)message='La señal todavía no alcanza la puntuación mínima. El bot continúa evaluándola.';
   else{title='El bot sigue evaluando la oportunidad';message='Todavía no se abrió una operación. El bot está comprobando que se cumplan las condiciones de entrada.';}
   category='waiting';
  }
  else if(critical){[title,message]=rejectionCopy.PROTECTION_FAILED;comparison=null;category='technical';}
  const decisionComparison=comparison;
  const basisNote=critical?null:basisExplanation(detail);
  if(basisNote)comparison=comparison?comparison+' '+basisNote:basisNote;
  const netPartial=partial||economicCause==='ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL',netReached=reached||economicCause==='ECONOMIC_TARGET_ALREADY_REACHED';
  const hasNet=ratio!==null,notCalculable=e.state==='NOT_CALCULABLE'||(!hasNet&&(netPartial||netReached));
  const netExplanation=hasNet?'Compara la ganancia prevista, después de la primera toma de ganancias y los costos, con la pérdida prevista si se alcanza el stop.':
   netPartial?'El recorrido no alcanzaba para la primera toma de ganancias. Por eso no se pudo calcular este valor para el plan.':
   netReached?'El precio de entrada ya había llegado al objetivo. No quedaba recorrido de ganancia para evaluar.':
   notCalculable?'Los datos guardados no permitieron comprobar la ganancia y la pérdida previstas de este plan.':
   active?'El bot todavía no guardó una evaluación completa de la ganancia y la pérdida previstas.':'Este registro no conserva una evaluación completa de la ganancia y la pérdida previstas.';
  const economicLabel=({APPROVED:'El plan de ganancias cumplía el mínimo',REJECTED:'El plan de ganancias no cumplía el mínimo',NOT_CALCULABLE:'No se pudo evaluar el plan de ganancias',NOT_AVAILABLE:'Evaluación de ganancias no disponible'})[e.state]||'Evaluación de ganancias no disponible';
  const shortReason=executed?'Ejecutada':expired?'Señal vencida':active?'En evaluación':critical?'Incidencia de ejecución':
   causeCode==='REJECTED_INSUFFICIENT_MEANINGFUL_RISK'&&matchingPlan?.sizing?.bindingConstraint==='EXECUTABLE_DEPTH'?'Profundidad insuficiente':
   ({ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL:'Objetivo demasiado cercano',ECONOMIC_TARGET_ALREADY_REACHED:'Objetivo ya alcanzado',
     NET_RISK_REWARD_INSUFFICIENT:'Ganancia potencial insuficiente',REJECTED_LOW_RR:'Ganancia potencial insuficiente',
     REJECTED_LOW_SCORE:'Puntuación insuficiente',SCORE_BELOW_THRESHOLD:'Puntuación insuficiente',
     REJECTED_EXECUTION_LIQUIDITY:'Profundidad insuficiente',REJECTED_INSUFFICIENT_MEANINGFUL_RISK:'Tamaño efectivo insuficiente',
     REJECTED_RISK_BUDGET:'Presupuesto de riesgo insuficiente',REJECTED_RISK:'Límite de riesgo',RISK_LOCKED:'Riesgo bloqueado',
     REJECTED_EXCHANGE_FILTER:'Cantidad fuera de filtros',REJECTED_CORRELATION:'Límite de correlación',
     REJECTED_CAPITAL:'Capital insuficiente',REJECTED_INSUFFICIENT_CAPITAL:'Capital insuficiente',
     REJECTED_MAX_POSITIONS:'Máximo de posiciones',REJECTED_DIRECTIONAL_RISK:'Límite por dirección',REJECTED_STRATEGY_RISK:'Límite por estrategia',
     REJECTED_SPREAD:'Spread excesivo',REJECTED_FUNDING:'Funding excesivo',REJECTED_STALE:'Datos desactualizados',
     INVALIDATED:'Señal invalidada',REJECTED_SETUP_NO_LONGER_VALID:'Señal invalidada',COOLDOWN:'Contrato en espera',
     FROZEN_STOP_NOISE_INSUFFICIENT:'Stop sin margen suficiente',CONTINUATION_MOMENTUM_LOST:'Recuperación perdida',
     PARTICIPATION_INSUFFICIENT:'Volumen insuficiente',PULLBACK_LOCAL_STRUCTURE_BREACHED:'Estructura local perdida',
     REJECTED_EXECUTION:'Incidencia de ejecución',REJECTED_ENTRY_ADMISSION:'Entrada no completada'})[causeCode]||title;
  return {active,executed,expired,critical,title,message,comparison,decisionComparison,basisNote,category,causeCode,shortReason,
   statusLabel:executed?'Ejecutada':expired?'Expirada':active?'En evaluación':critical?'Incidencia de ejecución':'Descartada',
   tone:critical?'critical':executed?'approved':active||expired?'neutral':'caution',
   netValue:hasNet?opportunityRatio(ratio):notCalculable?'No calculable':'No disponible',netExplanation,economicLabel,partialR};
 }

// Prices and geometric R must share the evaluation's own timestamp and basis.
// Never complete a rejected historical plan with today's policy or market.
export function opportunityTradePlan(detail){
 const original=detail.tradePlan||{},e=detail.economics||{},p=e.pricing;
 const selected=detail.status!=='EXECUTED'&&!detail.active&&e.source==='TERMINAL_REJECTION';
 if(!selected)return {...original,basis:detail.status==='EXECUTED'?'EXECUTION':'REFERENCE',at:detail.detectedAt,historical:null};
 const entry=finite(p?.evaluatedEntry),stop=finite(p?.stop),target=finite(p?.target),q=detail.direction==='LONG'?1:detail.direction==='SHORT'?-1:0;
 const risk=entry!==null&&stop!==null?q*(entry-stop):null;
 const rewardRisk=risk>0&&target!==null?(target-entry)*q/risk:null;
 return {...original,entry,stop,target,rewardRisk,basis:'REJECTION_EVALUATION',at:e.at,
  evaluationReference:finite(p?.entryReference),historical:{...original,at:detail.detectedAt}};
}
