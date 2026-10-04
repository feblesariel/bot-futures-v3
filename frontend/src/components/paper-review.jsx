import React, {useRef,useState} from 'react';
import {api} from '../api';
import {useTrading} from '../trading-context';
import {price,quantity} from '../format';
import {Modal,Badge,Button,ErrorState,EventTimestamp,DataTimestamp} from './ui';

export const paperReviewDescription='No fue posible determinar con certeza qué habría ocurrido con esta posición mientras el bot estuvo desconectado. La gestión automática quedó pausada para evitar simular ejecuciones inexistentes.';
export default function PaperReviewModal({position,close,resolved}) {
  const {stale}=useTrading(),[action,setAction]=useState('CONTINUE'),[busy,setBusy]=useState(false),[error,setError]=useState(null),flight=useRef(false);
  const review=position.exitState?.recovery||{},levels=position.paperRecoveryLevels||review.evidence?.levels||[];
  const fmt=value=>price(value,position.tickSize),level=kind=>levels.find(row=>row.kind===kind);
  const pending=position.mode==='PAPER'&&review.status==='MANUAL_REVIEW_REQUIRED';
  async function submit(){
    if(flight.current||stale||!pending)return;
    flight.current=true;setBusy(true);setError(null);
    try {await api.post(`/positions/${position.id}/paper-review`,{action,expectedRecoveryAt:review.at});await resolved();close();}
    catch(e){setError(e);}finally{flight.current=false;setBusy(false);}
  }
  const facts=[
    ['Último precio conocido',fmt(review.lastKnownPrice??position.exitState?.lastObservedPrice)],
    ['Observado',<EventTimestamp timestamp={review.lastKnownAt??position.exitState?.lastObservedAt}/>],
    ['Primer precio recuperado',fmt(review.firstFreshPrice??review.price)],
    ['Recuperado',<EventTimestamp timestamp={review.firstFreshAt??review.at}/>],
    ['Precio actual',fmt(position.currentPrice??position.markPrice)],
    ['Cantidad restante',quantity(position.remainingQuantity,position.stepSize)],
    ['Stop Loss actual',fmt(position.currentStop??position.stopPrice)],['Take Profit',fmt(position.targetPrice)],
    ['Parcial',position.partialTaken?'Ya ejecutado':level('PARTIAL')?`Pendiente desde ${fmt(level('PARTIAL').price)}`:'Sin acción pendiente'],
    ['Break-even',level('BREAK_EVEN')?`Pendiente desde ${fmt(level('BREAK_EVEN').price)}`:'Sin acción pendiente'],
    ['Trailing',level('TRAILING')?`Elegible desde ${fmt(level('TRAILING').price)}`:'Sin acción pendiente'],
  ];
  return <Modal className="paper-review-modal" title={`Resolver revisión · ${position.symbol}`} close={()=>{if(!flight.current)close();}}>
    <div className="data-metadata"><Badge tone="paper">PAPER</Badge><DataTimestamp timestamp={position.asOf}/></div>
    <p className="paper-review-intro">{paperReviewDescription}</p>
    <dl className="compact-details paper-review-facts">{facts.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
    {!pending?<p className="hint">Esta revisión ya no está pendiente. Actualizá el detalle.</p>:<fieldset className="paper-review-options" disabled={busy||stale}>
      <legend>Elegí cómo continuar</legend>
      <label><input type="radio" name="paper-review-action" value="CONTINUE" checked={action==='CONTINUE'} onChange={()=>setAction('CONTINUE')}/><span><strong>Continuar desde el estado actual</strong><small>Conserva cantidad y SL/TP. Retoma con el próximo precio fresco, sin fills retroactivos.</small></span></label>
      <label><input type="radio" name="paper-review-action" value="CLOSE" checked={action==='CLOSE'} onChange={()=>setAction('CLOSE')}/><span><strong>Cerrar posición ahora</strong><small>Un cierre PAPER al precio fresco actual, con el modelo normal de comisiones y slippage.</small></span></label>
    </fieldset>}
    {error&&<ErrorState error={error}/>}
    <div className="modal-actions"><Button variant="ghost" disabled={busy} onClick={close}>Cancelar</Button><Button variant={action==='CLOSE'?'danger':'primary'} disabled={!pending||stale} loading={busy} onClick={submit}>{action==='CLOSE'?'Confirmar cierre PAPER':'Confirmar y continuar'}</Button></div>
  </Modal>;
}
