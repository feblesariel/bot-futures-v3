import React,{useEffect,useState} from 'react';
import {useTrading,useApiResource} from '../trading-context';
import {pnlTone,signedMoney,signedNumber,num,price,status} from '../format';
import {PageHeader,Card,Badge,DirectionBadge,Button,DataTable,Pagination,DataTimestamp,DataMetadata,EventTimestamp} from './ui';
import ContractLink from './contract-link';
import {PositionView} from './futures';

const emptyFilters={symbol:'',strategy:'',direction:'',closeReason:'',measurement:'current',period:'all',from:'',to:''};
export default function HistoryPage(){
  const {data}=useTrading(),[filters,setFilters]=useState({...emptyFilters}),[symbol,setSymbol]=useState(''),[page,setPage]=useState(1),[options,setOptions]=useState({strategies:[],closeReasons:[]});
  const showMeasurement=Number(data.mode==='LIVE'?data.capital?.accountingGeneration:data.paperGeneration)>1;
  const measurement=showMeasurement?filters.measurement:'current';
  useEffect(()=>{const timer=setTimeout(()=>{setFilters(previous=>({...previous,symbol:symbol.trim().toUpperCase()}));setPage(1);},250);return()=>clearTimeout(timer);},[symbol]);
  function update(key,value){setFilters(previous=>({...previous,[key]:value,...(key==='period'&&value!=='custom'?{from:'',to:''}:{})}));setPage(1);}
  function clear(){setSymbol('');setFilters({...emptyFilters});setPage(1);}
  const active=Boolean(symbol.trim()||filters.strategy||filters.direction||filters.closeReason||measurement!=='current'||filters.period!=='all'||filters.from||filters.to);
  const query=new URLSearchParams({page:String(page),pageSize:'20',includeFilters:'1'});
  for(const [key,value]of Object.entries({...filters,measurement}))if(value)query.set(key,value);
  const url='/history?'+query.toString();
  return <>
    <PageHeader title="Historial" description="Operaciones cerradas y resultado de ejecución."/>
    <HistoryResults key={data.mode+':'+data.settlementAsset+':'+(data.mode==='PAPER'?data.paperGeneration:data.capital?.accountingGeneration)} url={url} data={data} filtered={active} setPage={setPage} setOptions={setOptions}>
      <form className={'history-filters'+(showMeasurement?' has-measurements':'')} aria-label="Filtros de historial" onSubmit={event=>event.preventDefault()}>
        {showMeasurement&&<label><span>Medición</span><select aria-label="Medición" value={measurement} onChange={event=>update('measurement',event.target.value)}><option value="current">Medición actual</option><option value="all">Todo el historial</option></select></label>}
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
    {children}
    <HistorySummary summary={history?.summary}/>
    <DataTable headers={['Cierre','Contrato','Estrategia','Dirección','Entrada / Salida','Resultado neto','Motivo de cierre','']}
      loading={!history&&resource.loading} error={resource.error}
      empty={filtered?'No se encontraron operaciones con los filtros seleccionados.':'No hay operaciones cerradas.'}
      rows={(history?.rows||[]).map(position=><tr key={position.id}>
        <td><EventTimestamp timestamp={position.closedAt} stacked/></td><td><ContractLink symbol={position.symbol}/></td><td>{status(position.strategy)}</td>
        <td><div className="history-direction"><DirectionBadge side={position.side}/>{(position.initialExposure?.leverage??position.leverage)!=null&&<span>{num(position.initialExposure?.leverage??position.leverage)}×</span>}</div></td>
        <td><div className="financial-cell">{price(position.entryPrice,position.tickSize)}<small>{price(position.exitPrice,position.tickSize)}</small></div></td>
        <td className={pnlTone(position.netPnl)}><div className="financial-cell">
          <div className="position-pnl-line"><span>{signedMoney(position.netPnl,position.settlementAsset)}</span>{position.realizedResult?.roiPct!=null&&Number.isFinite(Number(position.realizedResult.roiPct))&&<span className="position-roi" title="Resultado neto final sobre el margen inicial confirmado">· ROI {signedNumber(position.realizedResult.roiPct,"%")}</span>}</div>
          <small className="position-result-r">{signedNumber(position.realizedR,"R")}</small>
        </div></td><td className="history-close-reason">{status(position.closeReason)}</td>
        <td><Button variant="ghost small" onClick={()=>setSelected(position.id)}>Detalle</Button></td>
      </tr>)}/>
    <Pagination page={history?.page||1} pages={history?.pages||1} setPage={setPage}/>
    {selected&&<PositionView id={selected} close={()=>setSelected(null)}/>}
  </Card>;
}

function HistorySummary({summary}){
  const pending=summary?.unclassified;
  return <dl className="history-summary" aria-label="Resumen de operaciones filtradas" aria-live="polite">
    <div><dt title={pending?`${pending} operaciones sin resultado neto confirmado.`:undefined}>Operaciones</dt><dd>{num(summary?.total)}</dd></div>
    <div><dt>Ganadas</dt><dd className="positive">{num(summary?.wins)}</dd></div>
    <div><dt>Perdidas</dt><dd className="negative">{num(summary?.losses)}</dd></div>
    <div><dt title="Resultado neto exactamente cero, independientemente del motivo de cierre.">BE</dt><dd>{num(summary?.breakeven)}</dd></div>
    <div><dt title="Ganadas / (ganadas + perdidas). Excluye BE y resultados netos sin confirmar.">Win rate</dt><dd>{summary?.winRate==null?'—':num(summary.winRate,1,1)+'%'}</dd></div>
  </dl>;
}
