import React from 'react';
import {Modal,Badge,MetricCard,Button,EventTimestamp} from './ui';
import ContractLink from './contract-link';
import {price,num,money,percent,status,opportunityScore} from '../format';
import {opportunityPresentation,humanSentence} from '../opportunity-presentation.mjs';
export default function OpportunityDetail({detail,close,viewPosition}){
 const view=opportunityPresentation(detail),plan=detail.tradePlan||{},level=v=>price(v,detail.tickSize),asset=detail.settlementAsset;
 return <Modal title={<ContractLink symbol={detail.symbol}/>} className="opportunity-detail" close={close}
   footer={detail.status==='EXECUTED'&&detail.positionId?<Button variant="ghost" onClick={()=>viewPosition(detail.positionId)}>Ver posición</Button>:null}>
 <header className="position-identity opportunity-identity"><Badge size="sm" tone={detail.direction==='LONG'?'good':'danger'}>{detail.direction}</Badge><span>{status(detail.strategy)}</span><Badge size="sm">{detail.statusLabel||status(detail.status)}</Badge><EventTimestamp label="Detectada" timestamp={detail.detectedAt}/></header>
 <div className="position-headline metrics opportunity-quality"><MetricCard label="Puntuación" value={opportunityScore(detail,detail.scoreMin)}/><MetricCard label="Confianza del contexto" value={detail.regime?.confidence==null?'—':num(detail.regime.confidence,1)+' / 100'}/><MetricCard label="Régimen" value={status(detail.regime?.name)}/></div>
 <div className="opportunity-context"><p className="opportunity-summary">{view.summary}</p>{view.reason&&<p className="opportunity-outcome">{view.reason}</p>}</div>
 <div className="opportunity-columns"><section className="position-section"><h3>Señal</h3><ul className="signal-checks">{view.signal.map(item=><li key={item.key}><span className={item.state==='PASS'?'positive':item.state==='FAIL'?'negative':'muted'}>{item.state==='PASS'?'✓':item.state==='FAIL'?'×':'○'}</span><span>{item.label}<small>{item.state==='NOT_EVALUATED'?'Sin evidencia registrada':item.state==='FAIL'?'Condición no cumplida':item.key==='volume'&&detail.participation!=null?num(detail.participation,2)+'×':null}</small></span></li>)}</ul></section>
 <section className="position-section"><h3>Plan de operación</h3><dl className="position-fields">{[['Entrada',level(plan.entry)],['Stop',level(plan.stop)],['Target',level(plan.target)],['R:R',num(plan.rewardRisk,2)],['Cantidad',plan.quantity==null?'Pendiente de sizing':num(plan.quantity,8)],['Nocional',money(plan.notional,asset)],['Margen',money(plan.margin,asset)],['Apalancamiento',plan.leverage==null?'Pendiente de sizing':plan.leverage+'×'],['Riesgo autorizado',plan.riskUsd==null?'Pendiente de sizing':money(plan.riskUsd,asset)+(plan.riskPct==null?'':' · '+percent(plan.riskPct))]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section></div>
 <section className="position-section opportunity-evolution"><h3>Evolución</h3>{view.timeline.length?<ol className="position-timeline">{view.timeline.map((e,i)=><li key={e.key||i}><EventTimestamp timestamp={e.at} compact/><div className="timeline-event"><h4>{e.title}</h4></div></li>)}</ol>:<p className="hint">Sin hitos registrados.</p>}</section>
 <details className="technical"><summary>Evidencia avanzada</summary><dl className="compact-details">{(detail.checklist||[]).map(c=><div key={c.key}><dt>{humanSentence(c.label)}</dt><dd>{c.state==='PASS'?'Aprobada':c.state==='FAIL'?'No cumplida':'Sin evaluar'}</dd></div>)}</dl><pre>{JSON.stringify(detail,null,2)}</pre></details>
 </Modal>;
}
