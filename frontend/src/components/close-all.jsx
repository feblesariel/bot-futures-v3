import React,{useState,useEffect,useRef} from 'react';
import {api} from '../api';
import {ownOpenPositions} from '../operation-ux';
import {Modal,Button,Alert,ButtonGroup} from './ui';

export function CloseAllConfirmation({positions,mode,asset,confirm,cancel,busy}){
  const quantity=positions.length,positionLabel=quantity===1?'posición':'posiciones';
  return <Modal title="Cerrar todas las posiciones V3" close={cancel} className="close-all-modal">
    <p>{quantity===1?'Se cerrará':'Se cerrarán'} {quantity} {positionLabel} {mode}{mode==='LIVE'?' mediante órdenes de mercado reduce-only':''} · {asset}.</p>
    <p>Las posiciones externas no serán modificadas. Las nuevas entradas quedarán pausadas.</p>
    <ul className="close-all-symbols">{positions.map(p=><li key={p.id}>{p.symbol}</li>)}</ul>
    <ButtonGroup><Button variant="ghost" disabled={busy} onClick={cancel}>Cancelar</Button><Button variant="danger" disabled={busy||!quantity} onClick={confirm}>Cerrar {quantity} {positionLabel}</Button></ButtonGroup>
  </Modal>;
}
export function CloseAllResults({operation}){
  return <><p>{operation.entriesPaused?'Entradas pausadas. Reanudar requiere una decisión del usuario.':'Consulte el estado actual del motor antes de reanudar.'}</p>
    <ul className="close-all-results">{(operation.results||[]).map(item=><li key={item.positionId}><b>{item.symbol}</b><span className={item.status==='CLOSED'?'positive':'warn'}>{item.status==='CLOSED'?'Cerrada ✓':item.status==='PENDING'?'Pendiente':`${item.message} ⚠`}</span></li>)}</ul>
    {['RUNNING','AWAITING_RECONCILIATION','UNKNOWN'].includes(operation.state)&&<Alert>Confirmación pendiente. No se reenviarán órdenes MARKET; V3 mantiene la reconciliación.</Alert>}
    {operation.errorCode&&<Alert>La operación no pudo completarse: {operation.errorCode}.</Alert>}
  </>;
}
export default function CloseAllButton({positions=[],mode,asset,busy,action}){
  const candidates=ownOpenPositions(positions,mode,asset),[selected,setSelected]=useState(null),[operation,setOperation]=useState(null),[open,setOpen]=useState(false),[requestId,setRequestId]=useState(null);
  const submitting=useRef(false),key=`v3-close-all:${mode}:${asset}`;
  useEffect(()=>{setSelected(null);setOperation(null);setOpen(false);setRequestId(localStorage.getItem(key)||null);},[key]);
  useEffect(()=>{
    if(!requestId)return;
    let active=true,timer;
    const read=async()=>{
      try{const result=await api.get(`/positions/close-all/${requestId}`);if(!active)return;setOperation(result);
        if(result.state!=='COMPLETED')setOpen(true);
        if(result.state==='RUNNING'||(result.results||[]).some(item=>item.status==='RECONCILING'))timer=setTimeout(read,result.state==='RUNNING'?2000:5000);
      }catch(error){if(active&&(submitting.current||![401,403,404].includes(error.status)))timer=setTimeout(read,5000);}
    };
    void read();return()=>{active=false;clearTimeout(timer);};
  },[requestId]);
  const execute=async()=>{
    if(submitting.current||busy)return;
    submitting.current=true;
    const id=crypto.randomUUID();localStorage.setItem(key,id);setRequestId(id);
    setOperation({requestId:id,state:'RUNNING',results:selected.map(p=>({positionId:p.id,symbol:p.symbol,status:'PENDING'}))});setSelected(null);
    try{await action('closeAll',async()=>{
      try{const result=await api.post('/positions/close-all',{requestId:id,mode,settlementAsset:asset,confirmLive:mode==='LIVE'});setOperation(result);}
      catch(error){setOperation(old=>({...old,state:'UNKNOWN',errorCode:error.code}));throw error;}
    },'Solicitud procesada. Revise el resultado por símbolo.');}finally{submitting.current=false;}
  };
  return <>{candidates.length>0&&<Button variant="small danger" disabled={Boolean(busy)||submitting.current} onClick={()=>{setSelected([...candidates]);setOperation(null);setOpen(true);}}>Cerrar todas</Button>}
    {open&&(selected?<CloseAllConfirmation positions={selected} mode={mode} asset={asset} confirm={execute} cancel={()=>{if(!submitting.current)setOpen(false);}} busy={Boolean(busy)||submitting.current}/>:operation&&<Modal title="Resultado del cierre conjunto" close={()=>setOpen(false)} className="close-all-modal"><CloseAllResults operation={operation}/><Button variant="ghost" onClick={()=>setOpen(false)}>Cerrar</Button></Modal>)}
  </>;
}
