import React from 'react';
import {money,signedMoney,price,percent,date,status,num,quantity,formatR,formatDuration,formatEntryReason} from '../format';
import {Modal,MetricCard as Metric,Badge,BadgeGroup} from './ui';
import {CommissionLine,CommissionDetail,commissionSummary} from './commissions';

const available=(value,formatter)=>value==null||value===''?'No disponible':formatter(value);
const tone=value=>value==null?'':Number(value)>0?'positive':Number(value)<0?'negative':'';
function DetailFields({fields}) {
  return <dl className="position-fields">{fields.map(([label,value,help])=><div key={label}><dt title={help}>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

// Preserve every API field without putting serialized JSON in the reading flow.
function Evidence({value}) {
  if(value==null)return <span className="hint">No disponible</span>;
  if(typeof value!=='object')return <span>{String(value)}</span>;
  return <div className="position-evidence">{Object.entries(value).map(([key,item])=>item!=null&&typeof item==='object'
    ? <details key={key}><summary>{key}</summary><Evidence value={item}/></details>
    : <dl key={key}><dt>{key}</dt><dd>{item==null?'No disponible':String(item)}</dd></dl>)}</div>;
}
function EntryExplanation({position}) {
  const context=position.entryContext||position.thesis||{},entry=context.opportunity;
  const raw=Array.isArray(entry?.reasons)?entry.reasons:entry?.reasons?.items||[];
  const reasons=raw.map(formatEntryReason).filter(Boolean);
  return <section className="position-section entry-explanation"><h3>Por qué entró</h3>
    <p className="entry-context">{status(position.strategy)}{entry?.score!=null&&<span>Score <b>{num(entry.score)} / 100</b></span>}</p>
    {reasons.length?<ul className="entry-reasons">{reasons.slice(0,3).map((reason,index)=><li key={index}><span aria-hidden="true">✓</span> {reason}</li>)}</ul>:<p className="hint">Razones de entrada no disponibles en este registro.</p>}
    <details><summary>Ver análisis completo</summary><Evidence value={context}/></details>
  </section>;
}
export function ManagementBadges({management}) {
  if(!management)return null;
  return <BadgeGroup>
    {management.partial?.state==='COMPLETED'&&<Badge size="sm" tone="good">PARCIAL {management.partial.actualPct!=null?`${num(management.partial.actualPct,1)}% `:''}✓</Badge>}
    {management.breakEven?.state==='ACTIVE'&&<Badge size="sm" tone="good">BE ACTIVO</Badge>}
    {management.trailing?.state==='ACTIVE'&&<Badge size="sm" tone="paper">TRAILING ACTIVO</Badge>}
  </BadgeGroup>;
}
function AutomaticManagement({position}) {
  const m=position.managementState;
  if(!m)return <p className="hint">Gestión histórica no disponible.</p>;
  const state=(value,trigger)=>({COMPLETED:'✓ Realizado',ACTIVE:'✓ Activo',ACTIVATED:'✓ Se activó',PENDING:position.status==='CLOSED'?'No activado':trigger!=null?`Pendiente · desde ${formatR(trigger)}`:'Pendiente',TRIGGERED:'Ejecutado',NOT_TRIGGERED:'No activado',ELIGIBLE_IF_BELOW_0_25R:'Plazo cumplido · evalúa condición',NOT_CONFIGURED:'No configurado'})[value]||'No disponible';
  return <section className="position-section"><h3>Gestión automática</h3><dl className="management-strip">
    {[['Parcial',state(m.partial?.state,m.partial?.triggerR)],['Break-even',state(m.breakEven?.state,m.breakEven?.triggerR)],['Trailing',state(m.trailing?.state,m.trailing?.triggerR)],['Time stop',`${state(m.timeStop?.state)}${m.timeStop?.hours!=null?` · ${num(m.timeStop.hours)} h`:''}`]].map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}
  </dl>{m.timeStop?.state==='NOT_TRIGGERED'&&<p className="hint">Posición cerrada antes de activar el time stop.</p>}</section>;
}
const titles={POSITION_OPENED:'Abrió',PARTIAL_EXIT:'Cerró un parcial',BREAK_EVEN_ACTIVATED:'Movió Stop a break-even',TRAILING_ACTIVATED:'Trailing activado',STOP_MOVED:'Stop actualizado',FUNDING_APPLIED:'Funding aplicado',TIME_STOP_TRIGGERED:'Cierre por tiempo',TAKE_PROFIT:'Take Profit',STOP_LOSS:'Stop Loss',TRAILING_STOP:'Trailing Stop',BREAK_EVEN_CLOSE:'Cierre en break-even',MANUAL_CLOSE:'Cierre manual',POSITION_CLOSED:'Posición cerrada',RECOVERY_RECONCILIATION:'Estado recuperado y verificado'};
function PositionTimeline({position,pending}) {
  const events=(position.managementTimeline||[]).filter(event=>titles[event.type]);
  const cash=value=>available(value,v=>signedMoney(v,position.settlementAsset)),level=value=>available(value,v=>price(v,position.tickSize));
  const text=event=>{
    const d=event.data||{};
    if(event.type==='POSITION_OPENED')return `Entrada ${level(d.entryPrice)}`;
    if(event.type==='PARTIAL_EXIT')return `${d.percentage==null?'Parcial':percent(d.percentage)}${d.triggerR!=null?` al alcanzar ${formatR(d.triggerR)}`:''} · ${d.netPnl==null?`PnL por precio ${cash(d.grossPnl)} · fee por valorar`:`${cash(d.netPnl)} realizados`}`;
    if(['BREAK_EVEN_ACTIVATED','TRAILING_ACTIVATED','STOP_MOVED'].includes(event.type))return `${level(d.previousStop)} → ${level(d.newStop)}`;
    if(event.type==='FUNDING_APPLIED')return available(d.amount,v=>signedMoney(v,d.asset||position.settlementAsset));
    if(event.type==='RECOVERY_RECONCILIATION')return 'V3 recuperó y verificó el estado de la posición.';
    return `Salida ${level(d.exitPrice??d.price)} · ${pending?'Neto pendiente de valoración':cash(d.netPnl)}`;
  };
  return events.length?<ol className="position-timeline">{events.map((event,index)=><li key={event.id||index}>
    <time title={date(event.at)} dateTime={event.at||undefined}>{event.at?new Date(event.at).toLocaleTimeString('es-AR',{hour:'2-digit',minute:'2-digit',second:'2-digit'}):'—'}</time>
    <div className="timeline-event"><h4>{String(event.reason||'').startsWith('SAFETY_FLATTEN')?'Cierre de seguridad':event.type==='POSITION_OPENED'?`Abrió ${position.side}`:titles[event.type]}</h4><p>{text(event)}</p></div>
  </li>)}</ol>:<p className="hint">No hay eventos de gestión confirmados en este registro.</p>;
}
export default function PositionDetail({position,close}) {
  const closed=position.status==='CLOSED',external=position.external||position.managedByBot===false||position.strategy==='IMPORTED';
  const asset=position.settlementAsset,initial=position.initialExposure||position.historicalSize||{},current=position.currentExposure||{};
  const realized=position.realizedResult||{netPnl:position.netPnl,grossPnl:position.grossPnl,commissions:position.fees,funding:position.funding};
  const accounting=position.thesis?.commissionAccounting;
  const pending=['PENDING','FILL_UNKNOWN'].includes(accounting?.status||realized.commissionValuationStatus);
  const summary=commissionSummary(realized.commissionSummary,realized.commissions,accounting?.feesNative||realized.nativeFees||realized.nativeCommissions||[],pending,asset);
  const duration=position.openedAt&&(closed?position.closedAt:true)?(new Date(closed?position.closedAt:Date.now())-new Date(position.openedAt))/1000:null;
  const unrealized=position.unrealizedResult?.pnl??position.unrealizedPnl;
  const accumulated=position.unrealizedResult?.accumulatedNetPnl;
  const result=closed?realized.netPnl:accumulated??unrealized;
  const resultPending=closed&&pending;
  const cash=value=>available(value,v=>money(v,asset)),level=value=>available(value,v=>price(v,position.tickSize)),qty=value=>available(value,v=>quantity(v,position.stepSize));
  const risk=position.riskEvolution||{},stop=position.stopEvolution||{};
  const changed=(a,b)=>a!=null&&b!=null&&Number(a)!==Number(b);
  const sameMargin=(current.notional??position.notional)!=null && (current.margin??position.margin)!=null && Number(current.notional??position.notional)===Number(current.margin??position.margin);
  const exposureChanges=!closed?[['Cantidad',initial.quantity,current.quantity,qty],['Margen',initial.margin,current.margin,cash],['Riesgo',risk.initialRiskUsd,risk.currentRiskUsd,cash]].filter(([,a,b])=>changed(a,b)):[];
  const safety=String(position.closeReason||'').startsWith('SAFETY_FLATTEN')||position.closeReason==='PROTECTION_FAILED';
  const main=closed?[
    ['Entrada → Salida',`${level(initial.entryPrice??position.entryPrice)} → ${level(position.historicalSize?.averageExitPrice??position.exitPrice)}`],
    ['Cantidad inicial',qty(initial.quantity??position.quantity)],
    ['Comisiones',<CommissionLine summary={summary}/>],
    ['Funding',available(realized.funding,v=>signedMoney(v,asset))],
  ]:[
    ['Entrada',level(initial.entryPrice??position.entryPrice)],
    [position.mode==='LIVE'?'Actual · marca Binance':'Actual',level(position.markPrice??position.currentPrice)],
    [sameMargin?'Tamaño / Margen':'Tamaño actual',cash(current.notional??position.notional)],
    ...(sameMargin?[]:[['Margen',cash(current.margin??position.margin)]]),
    ['SL',level(current.stopPrice??stop.currentStop??position.currentStop??position.stopPrice)],
    ['TP',level(current.targetPrice??position.targetPrice)],
    ['Riesgo actual',cash(risk.currentRiskUsd??position.plannedRiskUsd)],
  ];
  return <Modal title={position.symbol} className="position-detail" close={close}>
    <header className="position-identity"><Badge size="sm" tone={position.side==='LONG'?'good':'danger'}>{position.side}</Badge>
      <span>{external?'Externa · sólo lectura':status(position.strategy)}</span><span>{position.mode} · {asset}</span><span className="position-state" data-state={position.status}>{status(position.status)}</span>
    </header>
    <div className="position-headline metrics">
      <Metric label={closed?'Resultado final':accumulated!=null?'PnL acumulado':'PnL no realizado'} value={resultPending?'Pendiente':available(result,v=>signedMoney(v,asset))} sub={resultPending?'Comisión nativa por valorar':undefined} tone={resultPending?'':tone(result)}/>
      {!external&&<Metric label={closed?'Resultado R':'R actual'} value={closed&&pending?'Pendiente':formatR(closed?position.realizedR:position.currentR)}/>}
      <Metric label="Duración" value={formatDuration(duration)}/>
    </div>
    {closed&&<div className={safety?'position-close-reason safety':'position-close-reason'}><b>{safety?'Cierre de seguridad':'Motivo de cierre'}</b><p>{position.closeReason==='SAFETY_FLATTEN_PROTECTION_UNCONFIRMED'?'No se pudo confirmar la protección en Binance y V3 cerró la posición para evitar exposición sin Stop.':status(position.closeReason)}</p></div>}
    <section className="position-section"><h3>{closed?'Operación cerrada':'Posición'}</h3><DetailFields fields={main}/>
      {external&&<p className="hint">Posición externa a V3. No se administra ni se incluye en sus resultados.</p>}
    </section>
    {!external&&<>
      {exposureChanges.length>0&&<section className="position-section exposure-changes"><h3>Inicial → Actual</h3><DetailFields fields={exposureChanges.map(([label,a,b,format])=>[label,`${format(a)} → ${format(b)}`])}/>
        {position.managementState?.partial?.state==='COMPLETED'&&<p className="hint">Se cerró automáticamente {position.managementState.partial.actualPct!=null?`el ${percent(position.managementState.partial.actualPct)}`:'un parcial'}{position.managementState.partial.triggerR!=null?` al alcanzar ${formatR(position.managementState.partial.triggerR)}`:''}.</p>}
      </section>}
      <AutomaticManagement position={position}/>
      <section className="position-section"><h3>Qué fue haciendo</h3><PositionTimeline position={position} pending={pending}/></section>
      {!closed&&<section className="position-section position-costs"><h3>Comisiones</h3><CommissionLine summary={summary}/></section>}
      <EntryExplanation position={position}/>
    </>}
    <details className="advanced-position"><summary>Detalle técnico y financiero</summary>
      {!external&&<><DetailFields fields={[
        ['PnL realizado por precio',available(realized.grossPnl,v=>signedMoney(v,asset))],
        ['PnL neto definitivo',pending?'Pendiente de valoración':available(realized.netPnl,v=>signedMoney(v,asset))],
        ['PnL no realizado',available(unrealized,v=>signedMoney(v,asset))],
        ['Funding',available(realized.funding,v=>signedMoney(v,asset))],
        ['Código de cierre',position.closeReason||'No disponible'],
        ['Apertura',date(position.openedAt)],...(closed?[['Cierre',date(position.closedAt)]]:[]),
        ['MFE',cash(position.mfe)],['MAE',cash(position.mae)],
      ]}/><CommissionDetail summary={summary} title="Comisiones de la operación"/></>}
      <details><summary>Registro completo · exposiciones, gestión, órdenes y fills</summary><Evidence value={position}/></details>
    </details>
  </Modal>;
}
