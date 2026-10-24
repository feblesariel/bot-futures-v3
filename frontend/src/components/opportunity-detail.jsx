import React from 'react';
import {Modal,MetricCard,Button,EventTimestamp} from './ui';
import ContractLink from './contract-link';
import {price,num,money,percent,status,opportunityScore} from '../format';
import {opportunityPresentation,opportunityOutcome,opportunityRatio,opportunityTradePlan} from '../opportunity-presentation.mjs';

export default function OpportunityDetail({detail,close,viewPosition}){
 const view=opportunityPresentation(detail),outcome=opportunityOutcome(detail),plan=opportunityTradePlan(detail),economics=detail.economics||{};
 const level=value=>price(value,detail.tickSize),asset=detail.settlementAsset;
 const levels=[['Entrada',level(plan.entry)],['Stop',level(plan.stop)],['Objetivo (TP)',level(plan.target)]];
 const sizing=detail.allocation?.plan?.sizing||detail.allocation?.sizing||{};
 const sized=[plan.quantity,sizing.quantity,plan.notional,plan.margin].some(value=>value!=null);
 const allocation=[['Cantidad',plan.quantity??sizing.quantity,value=>num(value,8)],
  ['Nocional',plan.notional??sizing.authorizedNotional,value=>money(value,asset)],
  ['Margen',plan.margin??sizing.margin,value=>money(value,asset)],
  ['Apalancamiento',plan.leverage??sizing.leverage,value=>value+'×'],
  [outcome.executed?'Riesgo inicial':'Riesgo dimensionado',plan.riskUsd??sizing.authorizedRiskUsd,value=>money(value,asset)+(plan.riskPct==null?'':' · '+percent(plan.riskPct))]]
  .filter(([,value])=>sized&&value!=null);
 const message=outcome.decisionComparison||outcome.message;
 const ratios=[
  ['R:R geométrico',plan.rewardRisk==null?'No disponible':opportunityRatio(plan.rewardRisk)+' R'],
  ['Ratio neto de admisión',outcome.netValue],
  ['Mínimo neto requerido',opportunityRatio(economics.minimum)],
 ];
 return <Modal title={<ContractLink symbol={detail.symbol}/>} className="opportunity-detail" close={close}
  footer={detail.status==='EXECUTED'&&detail.positionId?<Button variant="ghost" onClick={()=>viewPosition(detail.positionId)}>Ver posición</Button>:null}>
  <header className="position-identity opportunity-identity">
   <span className="opportunity-direction">{detail.direction}</span><span>{status(detail.strategy)}</span>
   <span className="opportunity-status">{outcome.statusLabel}</span><EventTimestamp label="Detectada" timestamp={detail.detectedAt}/>
  </header>
  <div className="position-headline metrics opportunity-quality">
   <MetricCard label="Puntuación" value={opportunityScore(detail,detail.scoreMin)}/>
   <MetricCard label="Confianza del contexto" value={detail.regime?.confidence==null?'—':num(detail.regime.confidence,1)+' / 100'}/>
   <MetricCard label="Contexto del mercado" value={status(detail.regime?.name)}/>
  </div>
  <div className="opportunity-context">
   <section className={'opportunity-decision opportunity-decision-'+outcome.tone} aria-label="Resultado de la oportunidad">
    <h3>{outcome.title}</h3><p>{message}</p>
   </section>
  </div>
  <div className="opportunity-columns">
   <section className="position-section opportunity-plan">
    <h3>Plan de operación</h3>
    {plan.basis==='REJECTION_EVALUATION'&&<p className="opportunity-plan-basis">Entrada estimada al descartar · <EventTimestamp timestamp={plan.at}/></p>}
    <dl className="position-fields opportunity-levels">{levels.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <dl className="opportunity-ratios">{ratios.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {(['APPROVED','REJECTED'].includes(economics.state)||economics.at)&&<div className="opportunity-economic-record">
     {economics.at&&plan.basis!=='REJECTION_EVALUATION'&&<p className="opportunity-economic-source">{economics.source==='POSITION_FINAL_ADMISSION'?'Evaluación antes de entrar':'Última evaluación guardada'} · <EventTimestamp timestamp={economics.at}/></p>}
    </div>}
    {(plan.historical||outcome.basisNote)&&<details className="opportunity-basis"><summary>Precios de referencia y evaluación</summary>
     {plan.historical?<>
      <p>Detección original · <EventTimestamp timestamp={plan.historical.at}/></p>
      <dl className="position-fields">{[['Entrada original',level(plan.historical.entry)],['Stop original',level(plan.historical.stop)],['Objetivo original',level(plan.historical.target)],['R:R de detección',plan.historical.rewardRisk==null?'No disponible':opportunityRatio(plan.historical.rewardRisk)+' R']].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      {plan.evaluationReference!=null&&<p>Referencia antes de costos: {level(plan.evaluationReference)} · <EventTimestamp timestamp={plan.at}/></p>}
     </>:<p>{outcome.basisNote}</p>}
    </details>}
    {allocation.length>0&&<div className="opportunity-allocation">
     <p className="opportunity-allocation-label">{outcome.executed?'Tamaño de entrada':'Dimensionamiento evaluado'}</p>
     <dl className="position-fields">{allocation.map(([label,value,format])=><div key={label}><dt>{label}</dt><dd>{format(value)}</dd></div>)}</dl>
    </div>}
   </section>
   <section className="position-section opportunity-signal">
    <h3>Señal</h3>
    {view.signal.length?<ul className="signal-checks">{view.signal.map(item=><li key={item.key}>
     <span className={item.state==='PASS'?'positive':item.state==='FAIL'?'opportunity-check-unmet':'muted'} aria-hidden="true">{item.state==='PASS'?'✓':item.state==='FAIL'?'×':'○'}</span>
     <span>{item.label}{(item.state==='NOT_EVALUATED'||item.key==='volume'&&detail.participation!=null)&&<small>{item.state==='NOT_EVALUATED'?'Sin datos guardados':num(detail.participation,2)+'×'}</small>}</span>
    </li>)}</ul>:<p className="hint">No se guardó el detalle de las condiciones técnicas de esta oportunidad.</p>}
   </section>
  </div>
  <details className="position-section opportunity-evolution"><summary>Evolución <span>{view.timeline.length} hitos</span></summary>
   {view.timeline.length?<ol className="position-timeline">{view.timeline.map((event,index)=><li key={event.key||index}><EventTimestamp timestamp={event.at} compact/><div className="timeline-event"><h4>{event.title}</h4></div></li>)}</ol>:<p className="hint">Sin hitos registrados.</p>}
  </details>
 </Modal>;
}
