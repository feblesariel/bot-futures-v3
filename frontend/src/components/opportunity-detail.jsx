import React from 'react';
import {Modal,MetricCard,Button,EventTimestamp} from './ui';
import ContractLink from './contract-link';
import {price,num,money,percent,status,opportunityScore} from '../format';
import {opportunityPresentation,opportunityOutcome,opportunityRatio} from '../opportunity-presentation.mjs';

export default function OpportunityDetail({detail,close,viewPosition}){
 const view=opportunityPresentation(detail),outcome=opportunityOutcome(detail),plan=detail.tradePlan||{},economics=detail.economics||{};
 const level=value=>price(value,detail.tickSize),asset=detail.settlementAsset;
 const levels=[['Entrada',level(plan.entry)],['Stop',level(plan.stop)],['Objetivo (TP)',level(plan.target)]];
 const allocation=[['Cantidad',plan.quantity==null?'Pendiente':num(plan.quantity,8)],['Nocional',money(plan.notional,asset)],
  ['Margen',money(plan.margin,asset)],['Apalancamiento',plan.leverage==null?'Pendiente':plan.leverage+'×'],
  ['Riesgo autorizado',plan.riskUsd==null?'Pendiente':money(plan.riskUsd,asset)+(plan.riskPct==null?'':' · '+percent(plan.riskPct))]];
 const ratios=[
  ['R:R geométrico',plan.rewardRisk==null?'No disponible':opportunityRatio(plan.rewardRisk)+' R','Recorrido hasta el objetivo frente a la distancia al stop, con los precios guardados en el plan.'],
  ...(outcome.partialR==null?[]:[['Primera toma de ganancias',opportunityRatio(outcome.partialR)+' R','Recorrido que necesitaba la estrategia para su primera toma de ganancias en esta evaluación.']]),
  ['Ratio neto de admisión',outcome.netValue,outcome.netExplanation],
  ['Mínimo neto requerido',opportunityRatio(economics.minimum),'Relación mínima entre ganancia y pérdida que necesita el bot para entrar. Se compara con el ratio neto, no con el R:R geométrico.'],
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
   <p className="opportunity-summary">{view.summary}</p>
   <section className={'opportunity-decision opportunity-decision-'+outcome.tone} aria-label="Resultado de la oportunidad">
    <h3>{outcome.title}</h3><p>{outcome.message}</p>
    {outcome.comparison&&<p className="opportunity-comparison">{outcome.comparison}</p>}
   </section>
  </div>
  <div className="opportunity-columns">
   <section className="position-section opportunity-plan">
    <h3>Plan de operación</h3>
    <dl className="position-fields opportunity-levels">{levels.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    <dl className="opportunity-ratios">{ratios.map(([label,value,description])=><div key={label}><dt>{label}</dt><dd>{value}</dd><dd className="opportunity-metric-description">{description}</dd></div>)}</dl>
    {(['APPROVED','REJECTED'].includes(economics.state)||economics.at)&&<div className="opportunity-economic-record">
     {['APPROVED','REJECTED'].includes(economics.state)&&<p className={'opportunity-economic-state '+(economics.state==='APPROVED'?'positive':'muted')}>{outcome.economicLabel}</p>}
     {economics.at&&<p className="opportunity-economic-source">{economics.source==='POSITION_FINAL_ADMISSION'?'Evaluación antes de entrar':economics.source==='TERMINAL_REJECTION'?'Evaluación del descarte':'Última evaluación guardada'} · <EventTimestamp timestamp={economics.at}/></p>}
    </div>}
    <dl className="position-fields opportunity-allocation">{allocation.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
   </section>
   <section className="position-section opportunity-signal">
    <h3>Señal</h3>
    {view.signal.length?<ul className="signal-checks">{view.signal.map(item=><li key={item.key}>
     <span className={item.state==='PASS'?'positive':item.state==='FAIL'?'opportunity-check-unmet':'muted'} aria-hidden="true">{item.state==='PASS'?'✓':item.state==='FAIL'?'×':'○'}</span>
     <span>{item.label}<small>{item.state==='NOT_EVALUATED'?'Sin datos guardados':item.state==='FAIL'?'Condición no cumplida':item.key==='volume'&&detail.participation!=null?num(detail.participation,2)+'×':null}</small></span>
    </li>)}</ul>:<p className="hint">No se guardó el detalle de las condiciones técnicas de esta oportunidad.</p>}
   </section>
  </div>
  <section className="position-section opportunity-evolution"><h3>Evolución</h3>
   {view.timeline.length?<ol className="position-timeline">{view.timeline.map((event,index)=><li key={event.key||index}><EventTimestamp timestamp={event.at} compact/><div className="timeline-event"><h4>{event.title}</h4></div></li>)}</ol>:<p className="hint">Sin hitos registrados.</p>}
  </section>
 </Modal>;
}
