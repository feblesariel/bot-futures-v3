import React,{useEffect,useState} from 'react';
import {useTrading,useApiResource} from '../trading-context';
import {pnlTone,signedMoney,num,price,status} from '../format';
import {PageHeader,Card,Badge,Button,DataTable,Pagination,DataTimestamp,DataMetadata,EventTimestamp} from './ui';
import ContractLink from './contract-link';
import {PositionView} from './futures';

const emptyFilters={symbol:'',strategy:'',direction:'',closeReason:'',period:'all',from:'',to:''};
export default function HistoryPage(){
  const {data}=useTrading(),[filters,setFilters]=useState({...emptyFilters}),[symbol,setSymbol]=useState(''),[page,setPage]=useState(1),[options,setOptions]=useState({strategies:[],closeReasons:[]});
  useEffect(()=>{const timer=setTimeout(()=>{setFilters(previous=>({...previous,symbol:symbol.trim().toUpperCase()}));setPage(1);},250);return()=>clearTimeout(timer);},[symbol]);
  function update(key,value){setFilters(previous=>({...previous,[key]:value,...(key==='period'&&value!=='custom'?{from:'',to:''}:{})}));setPage(1);}
  function clear(){setSymbol('');setFilters({...emptyFilters});setPage(1);}
  const active=Boolean(symbol.trim()||filters.strategy||filters.direction||filters.closeReason||filters.period!=='all'||filters.from||filters.to);
  const query=new URLSearchParams({page:String(page),pageSize:'20',includeFilters:'1'});
  for(const [key,value]of Object.entries(filters))if(value)query.set(key,value);
  const url='/history?'+query.toString();
  return <>
    <PageHeader eyebrow="Historial" title="Historial" description="Operaciones cerradas y resultado de ejecución."/>
    <HistoryResults url={url} data={data} filtered={active} setPage={setPage} setOptions={setOptions}>
      <form className="history-filters" aria-label="Filtros de historial" onSubmit={event=>event.preventDefault()}>
        <label className="history-search"><span>Contrato</span><input aria-label="Buscar contrato" type="search" placeholder="Buscar contrato" maxLength={32} value={symbol} onChange={event=>setSymbol(event.target.value)}/></label>
        <label><span>Estrategia</span><select aria-label="Estrategia" value={filters.strategy} onChange={event=>update('strategy',event.target.value)}><option value="">Todas las estrategias</option>{options.strategies.map(value=><option key={value} value={value}>{status(value)}</option>)}</select></label>
        <label><span>Dirección</span><select aria-label="Dirección" value={filters.direction} onChange={event=>update('direction',event.target.value)}><option value="">Todas las direcciones</option><option>LONG</option><option>SHORT</option></select></label>
        <label><span>Motivo de cierre</span><select aria-label="Motivo de cierre" value={filters.closeReason} onChange={event=>update('closeReason',event.target.value)}><option value="">Todos los motivos</option>{options.closeReasons.map(value=><option key={value} value={value}>{status(value)}</option>)}</select></label>
        <label><span>Período · UTC</span><select aria-label="Período" value={filters.period} onChange={event=>update('period',event.target.value)}><option value="all">Todo el historial</option><option value="today">Hoy · UTC</option><option value="7d">Últimos 7 días · UTC</option><option value="30d">Últimos 30 días · UTC</option><option value="custom">Fechas personalizadas</option></select></label>
        {filters.period==='custom'&&<div className="history-date-range"><label><span>Desde · UTC</span><input aria-label="Desde" type="date" value={filters.from} onChange={event=>update('from',event.target.value)}/></label><label><span>Hasta · UTC</span><input aria-label="Hasta" type="date" min={filters.from||undefined} value={filters.to} onChange={event=>update('to',event.target.value)}/></label></div>}
        {active&&<Button type="button" variant="ghost small history-clear" onClick={clear}>Limpiar filtros</Button>}
      </form>
    </HistoryResults>
  </>;
}
function HistoryResults({url,data,filtered,setPage,setOptions,children}){
  const [selected,setSelected]=useState(null),resource=useApiResource(url,data.asOf),history=resource.dataUrl===url?resource.data:null;
  useEffect(()=>{if(history?.filterOptions)setOptions(history.filterOptions);},[history?.filterOptions,setOptions]);
  return <Card className="history-card" title="Operaciones cerradas" extra={<DataMetadata><Badge tone={data.mode==='LIVE'?'live':'paper'}>{data.mode}</Badge><DataTimestamp timestamp={history?.asOf}/></DataMetadata>}>
    <div className="history-overview">
      <div className="history-count"><strong>{history?.total??'—'}</strong><span>{filtered?'Cierres con los filtros actuales':'Operaciones cerradas'}</span></div>
      <p className="history-scope">{data.mode==='PAPER'?`Generación PAPER ${data.paperGeneration??'actual'}`:'Operaciones propias LIVE'} · {data.settlementAsset}<small>Resultado neto por operación · 20 filas por página</small></p>
    </div>
    {children}
    <DataTable headers={['Fecha de cierre','Contrato','Estrategia','Dirección','Entrada','Salida','Apalancamiento','Resultado','R','Motivo de cierre','']}
      loading={!history&&resource.loading} error={resource.error}
      empty={filtered?'No se encontraron operaciones con los filtros seleccionados.':'No hay operaciones cerradas.'}
      rows={(history?.rows||[]).map(position=><tr key={position.id}>
        <td><EventTimestamp timestamp={position.closedAt}/></td><td><ContractLink symbol={position.symbol}/></td><td>{status(position.strategy)}</td>
        <td><Badge tone={position.side==='LONG'?'good':'warn'}>{position.side}</Badge></td>
        <td>{price(position.entryPrice,position.tickSize)}</td><td>{price(position.exitPrice,position.tickSize)}</td><td>{position.initialExposure?.leverage??position.leverage??'—'}×</td>
        <td className={pnlTone(position.netPnl)}>{signedMoney(position.netPnl,position.settlementAsset)}</td><td>{num(position.realizedR,2)}</td><td>{status(position.closeReason)}</td>
        <td><Button variant="ghost small" onClick={()=>setSelected(position.id)}>Detalle</Button></td>
      </tr>)}/>
    <Pagination page={history?.page||1} pages={history?.pages||1} setPage={setPage}/>
    {selected&&<PositionView id={selected} close={()=>setSelected(null)}/>}
  </Card>;
}
