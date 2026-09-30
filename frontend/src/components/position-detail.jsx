import React from 'react';
import { money, signedMoney, price, percent, date, status, num, quantity, formatR, formatDuration, formatEntryReason, sizingExplanation, nativeFeesText, commissionValue } from '../format';
import { Modal, MetricCard as Metric, Badge, BadgeGroup } from './ui';

const available = (value, formatter) => value == null || value === '' ? 'No disponible' : formatter(value);

function DetailFields({ fields }) {
  return <dl>{fields.map(([label,value,help]) => <div key={label}><dt title={help}>{label}</dt><dd>{value}</dd></div>)}</dl>;
}

function EntryExplanation({ position }) {
  const context = position.entryContext || position.thesis || {}, entry = context.opportunity, plan = context.allocation || {};
  const raw = Array.isArray(entry?.reasons) ? entry.reasons : entry?.reasons?.items || [];
  const reasons = raw.map(formatEntryReason).filter(Boolean), sizing = plan.sizing;
  const detailMoney = value => value == null ? 'No disponible' : money(value, position.settlementAsset);
  return <section className="entry-explanation position-section">
    <h3>Por qué abrió esta operación</h3>
    {!entry || !Object.keys(entry).length ? <p className="hint">Contexto de entrada no disponible en este registro.</p> : <>
      <div className="entry-context"><Badge size="sm">{status(entry.regime)}</Badge><span>Score al entrar <b>{entry.score != null ? num(entry.score)+' / 100' : '—'}</b></span></div>
      {reasons.length > 0 && <div className="entry-signal"><h4>Señal detectada</h4><p>{reasons[0]}</p></div>}
      {reasons.length > 1 && <><h4>Factores principales</h4><ul className="entry-reasons">{reasons.slice(1).map((reason,index) => <li key={index}><span aria-hidden="true">✓</span> {reason}</li>)}</ul></>}
      <div className="entry-plan">{[
        ['Riesgo inicial',detailMoney(position.initialExposure?.riskUsd ?? position.initialRiskUsd ?? plan.riskUsd)],
        ['Stop inicial',price(position.initialExposure?.stopPrice ?? position.stopPrice ?? entry.stopPrice ?? entry.invalidationPrice,position.tickSize)],
        ['Objetivo inicial',price(position.initialExposure?.targetPrice ?? position.targetPrice ?? entry.targetCandidates?.[0] ?? entry.targetPrice,position.tickSize)],
      ].map(([label,value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>
      <p className="hint">{sizingExplanation(sizing, entry.direction)}</p>
    </>}
  </section>;
}

export function ManagementBadges({ management }) {
  if (!management) return null;
  return <BadgeGroup>
    {management.partial?.state === 'COMPLETED' && <Badge size="sm" tone="good">PARCIAL {management.partial.actualPct != null ? `${num(management.partial.actualPct,1)}% ` : ''}✓</Badge>}
    {management.breakEven?.state === 'ACTIVE' && <Badge size="sm" tone="good">BE ACTIVO</Badge>}
    {management.trailing?.state === 'ACTIVE' && <Badge size="sm" tone="paper">TRAILING ACTIVO</Badge>}
  </BadgeGroup>;
}

function AutomaticManagement({ position }) {
  const management = position.managementState;
  if (!management) return <p className="hint">Snapshot de gestión no disponible en este registro.</p>;
  const stateLabel = value => ({ COMPLETED:'Realizado ✓', ACTIVE:'Activo ✓', ACTIVATED:'Se activó ✓', PENDING:'Pendiente', TRIGGERED:'Ejecutado', NOT_TRIGGERED:'No activado · posición cerrada por otra causa', ELIGIBLE_IF_BELOW_0_25R:'Plazo cumplido; evalúa condición', NOT_CONFIGURED:'No configurado' })[value] || status(value);
  return <div className="management-grid">
    <div><span>Parcial</span><b>{stateLabel(management.partial?.state)}</b><small>{management.partial?.triggerR != null ? `${percent(Number(management.partial.configuredFraction) * 100)} en ${formatR(management.partial.triggerR)}` : 'Sin parcial configurado'}</small></div>
    <div><span>Break-even</span><b>{stateLabel(management.breakEven?.state)}</b><small>{['ACTIVE','ACTIVATED'].includes(management.breakEven?.state) ? `SL: ${price(management.breakEven.stopPrice,position.tickSize)}` : management.breakEven?.triggerR != null ? `Se activa desde ${formatR(management.breakEven.triggerR)}` : 'No configurado'}</small></div>
    <div><span>Trailing</span><b>{stateLabel(management.trailing?.state)}</b><small>{['ACTIVE','ACTIVATED'].includes(management.trailing?.state) ? `${status(management.trailing.mode)} · SL ${price(management.trailing.lastStop,position.tickSize)}` : management.trailing?.triggerR != null ? `Se activa desde ${formatR(management.trailing.triggerR)}` : 'No configurado'}</small></div>
    <div><span>Target</span><b>{price(management.target?.currentPrice,position.tickSize)}</b><small>{management.target?.changed ? `Inicial: ${price(management.target.initialPrice,position.tickSize)}` : 'Objetivo del snapshot de entrada'}</small></div>
    <div><span>Time stop</span><b>{management.timeStop?.hours != null ? `${num(management.timeStop.hours)} h` : 'No configurado'}</b><small>{management.timeStop?.remainingMs != null ? `Restan aprox. ${formatDuration(management.timeStop.remainingMs / 1000)}` : stateLabel(management.timeStop?.state)}</small></div>
  </div>;
}

function PositionTimeline({ position }) {
  const events = position.managementTimeline || [];
  const pendingNet=['PENDING','FILL_UNKNOWN'].includes(position.realizedResult?.commissionValuationStatus || position.thesis?.commissionAccounting?.status);
  const titles = {
    POSITION_OPENED:'Apertura', PARTIAL_EXIT:'Parcial ejecutado', BREAK_EVEN_ACTIVATED:'Stop movido a break-even', TRAILING_ACTIVATED:'Trailing activado', STOP_MOVED:'Stop actualizado', FUNDING_APPLIED:'Funding aplicado', TIME_STOP_TRIGGERED:'Time stop ejecutado', TAKE_PROFIT:'Take Profit ejecutado', STOP_LOSS:'Stop Loss ejecutado', TRAILING_STOP:'Trailing Stop ejecutado', BREAK_EVEN_CLOSE:'Cierre en break-even', MANUAL_CLOSE:'Cierre manual', POSITION_CLOSED:'Posición cerrada', RECOVERY_RECONCILIATION:'Recovery / reconciliación',
  };
  const eventFields = event => {
    const data = event.data || {};
    if (event.type === 'POSITION_OPENED') return [['Cantidad',available(data.quantity,value=>quantity(value,position.stepSize))],['Entrada',available(data.entryPrice,value=>price(value,position.tickSize))],['Margen',available(data.margin,value=>money(value,position.settlementAsset))],['SL',available(data.stopPrice,value=>price(value,position.tickSize))],['TP',available(data.targetPrice,value=>price(value,position.tickSize))],['Riesgo inicial',available(data.riskUsd,value=>money(value,position.settlementAsset))]];
    if (event.type === 'PARTIAL_EXIT') return [['Trigger',data.triggerR==null?'No disponible':formatR(data.triggerR)],['Cantidad cerrada',available(data.quantity,value=>quantity(value,position.stepSize))],['Porcentaje',available(data.percentage,percent)],['Precio de salida',available(data.price,value=>price(value,position.tickSize))],['PnL bruto',available(data.grossPnl,value=>signedMoney(value,position.settlementAsset))],['Comisión',available(data.commission,value=>`-${money(value,position.settlementAsset)}`)],['Funding atribuible','No disponible'],['PnL neto',available(data.netPnl,value=>signedMoney(value,position.settlementAsset))],['Cantidad restante',available(data.remainingQuantity,value=>quantity(value,position.stepSize))],['Margen antes',available(data.marginBefore,value=>money(value,position.settlementAsset))],['Margen después',available(data.marginAfter,value=>money(value,position.settlementAsset))],['Margen liberado',available(data.marginReleased,value=>money(value,position.settlementAsset))],['Riesgo reducido por cantidad',available(data.riskReduced,value=>money(value,position.settlementAsset))]];
    if (['BREAK_EVEN_ACTIVATED','TRAILING_ACTIVATED','STOP_MOVED'].includes(event.type)) return [['SL anterior',available(data.previousStop,value=>price(value,position.tickSize))],['SL nuevo',available(data.newStop,value=>price(value,position.tickSize))],['Motivo',status(event.reason)],...(data.triggerR != null?[['Trigger',formatR(data.triggerR)]]:[])];
    if (event.type === 'FUNDING_APPLIED') return [['Importe',available(data.amount,value=>signedMoney(value,data.asset||position.settlementAsset))],['Tasa',data.rate==null?'No disponible':percent(Number(data.rate)*100,4,4)],['Cantidad',available(data.quantity,value=>quantity(value,position.stepSize))]];
    if (event.type === 'POSITION_CLOSED' || event.isFinalClose) return [['Precio de salida',available(data.exitPrice,value=>price(value,position.tickSize))],['Cantidad restante',available(data.remainingQuantity,value=>quantity(value,position.stepSize))],['PnL realizado por precio',available(data.grossPnl,value=>signedMoney(value,position.settlementAsset))],['PnL neto definitivo',pendingNet?'Pendiente de valoración':available(data.netPnl,value=>signedMoney(value,position.settlementAsset))],['Motivo',status(event.reason)]];
    if (event.type === 'RECOVERY_RECONCILIATION') return [['Detalle',data.message || status(event.reason)]];
    return [['Cantidad cerrada',available(data.quantity,value=>quantity(value,position.stepSize))],['Precio',available(data.price,value=>price(value,position.tickSize))],['PnL neto',available(data.netPnl,value=>signedMoney(value,position.settlementAsset))],['Motivo',status(event.reason)]];
  };
  return events.length ? <ol className="position-timeline">{events.map(event => <li key={event.id}>
    <time>{date(event.at)}</time><div className="timeline-event"><h4>{titles[event.type] || status(event.type)}</h4>
      {event.type === 'PARTIAL_EXIT' && <p>Se cerró automáticamente una parte de la posición al alcanzar el trigger guardado.</p>}
      <DetailFields fields={eventFields(event)} /></div>
  </li>)}</ol> : <p className="hint">No hay eventos de gestión persistidos para este registro.</p>;
}

function ExternalDetail({ position }) {
  const groups = [
    ['Exposición actual',[['Tamaño',money(position.notional,position.settlementAsset)],['Margen',money(position.margin,position.settlementAsset)],['Cantidad',quantity(position.remainingQuantity ?? position.quantity,position.stepSize)],['Apalancamiento',position.leverage?position.leverage+'x':'—'],['Tipo de margen',status(position.marginMode)]]],
    ['Mercado',[['Entrada',price(position.entryPrice,position.tickSize)],[position.mode==='LIVE'?'Precio de marca':'Precio actual',price(position.markPrice ?? position.currentPrice,position.tickSize)],['SL',price(position.currentStop ?? position.stopPrice,position.tickSize)],['TP',price(position.targetPrice,position.tickSize)],['Liquidación',position.mode==='PAPER'?'—':price(position.liquidationPrice,position.tickSize)]]],
  ];
  return <><div className="position-groups">{groups.map(([title,fields])=><section key={title}><h3>{title}</h3><DetailFields fields={fields}/></section>)}</div><p className="hint">Posición externa a V3. No se administra ni se incluye en sus resultados.</p></>;
}

export default function PositionDetail({ position, close }) {
  const closed = position.status === 'CLOSED', external = position.external || position.managedByBot === false || position.strategy === 'IMPORTED';
  const duration = position.openedAt && (closed ? position.closedAt : true) ? (new Date(closed ? position.closedAt : Date.now()) - new Date(position.openedAt)) / 1000 : null;
  const initial = position.initialExposure || position.historicalSize || {}, current = position.currentExposure || {};
  const realized = position.realizedResult || { netPnl:position.netPnl, grossPnl:position.grossPnl, commissions:position.fees, funding:position.funding };
  const risk = position.riskEvolution || {}, stop = position.stopEvolution || {};
  const unrealized = position.unrealizedResult?.pnl ?? position.unrealizedPnl;
  const accumulated = realized.netPnl == null || unrealized == null ? null : Number(realized.netPnl) + Number(unrealized);
  const accounting=position.thesis?.commissionAccounting, valuationPending=['PENDING','FILL_UNKNOWN'].includes(accounting?.status || realized.commissionValuationStatus);
  const netValue=value=>valuationPending?'Pendiente de valoración':available(value,v=>signedMoney(v,position.settlementAsset));
  const reduced = Number(current.reductionPct) > 0;
  const reasonText = risk.reasons?.length === 2 ? 'Parcial realizado + Stop movido favorablemente.' : risk.reasons?.[0] === 'PARTIAL_EXIT' ? 'Reducción de cantidad por parcial.' : risk.reasons?.[0] === 'STOP_MOVED' ? 'Stop movido favorablemente.' : 'Sin reducción confirmada.';
  return <Modal title={`${position.symbol} · ${external?'Externa / sólo lectura':closed?'Operación cerrada':'Posición V3'}`} close={close}>
    <div className="position-identity"><BadgeGroup><Badge size="sm" tone={position.side==='LONG'?'good':'danger'}>{position.side}</Badge><Badge size="sm">{external?'EXTERNA · READ ONLY':'V3'}</Badge><Badge size="sm">{status(position.status)}</Badge><Badge size="sm">{position.mode} · {position.settlementAsset}</Badge></BadgeGroup>{!external&&<><p>{status(position.strategy)}</p><ManagementBadges management={position.managementState}/></>}</div>
    <div className="position-headline metrics">
      <Metric label={closed?'PnL neto definitivo':'Resultado neto acumulado'} value={valuationPending?'Pendiente':signedMoney(closed?realized.netPnl:accumulated,position.settlementAsset)} sub={valuationPending?'Comisión nativa por valorar':undefined} tone={valuationPending?'':Number(closed?realized.netPnl:accumulated)>0?'positive':Number(closed?realized.netPnl:accumulated)<0?'negative':''}/>
      {!closed&&<Metric label="PnL no realizado" value={signedMoney(unrealized,position.settlementAsset)} tone={Number(unrealized)>0?'positive':Number(unrealized)<0?'negative':''}/>} 
      {!external&&<Metric label={closed?'Resultado R':'R actual'} value={closed && valuationPending?'Pendiente':formatR(closed?position.realizedR:position.currentR)}/>}
    </div>
    {external ? <ExternalDetail position={position}/> : <>
      <section className="position-section"><h3>Estado actual</h3><div className="position-groups">
        <section><h4>Mercado</h4><DetailFields fields={[[closed?'Entrada media confirmada':'Entrada',available(initial.entryPrice,value=>price(value,position.tickSize))],[closed?'Salida media confirmada':position.mode==='LIVE'?'Precio de marca':'Precio actual',closed?available(position.historicalSize?.averageExitPrice,value=>price(value,position.tickSize)):price(position.markPrice??position.currentPrice,position.tickSize)],['Cantidad restante',available(current.quantity,value=>quantity(value,position.stepSize))],...(closed?[['Motivo de cierre',status(position.closeReason)]]:[])]}/></section>
        <section><h4>Protección</h4><DetailFields fields={[["SL inicial",available(stop.initialStop,value=>price(value,position.tickSize))],...(stop.breakEvenStop!=null?[["Break-even",price(stop.breakEvenStop,position.tickSize)]]:[]),["SL actual",available(stop.currentStop,value=>price(value,position.tickSize))],["Mejora",available(stop.improvement,value=>`${num(value,6)} · ${status(stop.lastReason)}`)],["Objetivo",available(current.targetPrice,value=>price(value,position.tickSize))]]}/></section>
      </div></section>
      <section className="position-section"><h3>Exposición</h3><div className="position-groups exposure-groups">
        <section><h4>{reduced?'Exposición inicial':'Exposición actual'}</h4><DetailFields fields={reduced?[["Tamaño inicial",available(initial.notional,value=>money(value,position.settlementAsset))],["Margen inicial",available(initial.margin,value=>money(value,position.settlementAsset))],["Cantidad inicial",available(initial.quantity,value=>quantity(value,position.stepSize))]]:[["Tamaño actual",available(current.notional,value=>money(value,position.settlementAsset))],["Margen actual",available(current.margin,value=>money(value,position.settlementAsset))],["Cantidad",available(current.quantity,value=>quantity(value,position.stepSize))]]}/>{!reduced&&<details><summary>Ver exposición inicial</summary><DetailFields fields={[["Tamaño inicial",available(initial.notional,value=>money(value,position.settlementAsset))],["Margen inicial",available(initial.margin,value=>money(value,position.settlementAsset))],["Cantidad inicial",available(initial.quantity,value=>quantity(value,position.stepSize))]]}/></details>}</section>
        {reduced&&<section><h4>Exposición actual</h4><DetailFields fields={[["Tamaño actual",available(current.notional,value=>money(value,position.settlementAsset))],["Margen actual",available(current.margin,value=>money(value,position.settlementAsset))],["Cantidad restante",available(current.quantity,value=>quantity(value,position.stepSize))],["Cantidad cerrada",available(current.closedQuantity,value=>quantity(value,position.stepSize))],["Reducción",available(current.reductionPct,percent)],["Margen liberado",available(current.marginReleased,value=>money(value,position.settlementAsset),'Capital que dejó de estar reservado; no es ganancia.')]]}/></section>}
        <section><h4>Condiciones</h4><DetailFields fields={[["Apalancamiento",available(initial.leverage,value=>`${num(value)}x`)],["Tipo de margen",status(position.marginMode||position.policySnapshot?.marginMode)]]}/></section>
      </div></section>
      <section className="position-section"><h3>Resultado hasta ahora</h3><div className="position-groups">
        <section><DetailFields fields={[["PnL realizado por precio",available(realized.grossPnl,value=>signedMoney(value,position.settlementAsset))],["PnL neto definitivo",netValue(realized.netPnl),'PnL bruto menos comisiones más funding.'],["PnL no realizado",closed?`0,00 ${position.settlementAsset}`:available(unrealized,value=>signedMoney(value,position.settlementAsset))],["Comisiones acumuladas",valuationPending?nativeFeesText(accounting?.feesNative||accounting?.commissions||realized.nativeFees||[]):available(realized.commissions,value=>position.mode==='LIVE'?commissionValue(value,position.settlementAsset):`-${money(value,position.settlementAsset)}`)],["Funding",available(realized.funding,value=>signedMoney(value,position.settlementAsset))],["Resultado neto acumulado",netValue(closed?realized.netPnl:accumulated)]]}/><p className="hint">Fórmula realizada: PnL bruto − comisiones + funding. El flotante usa sólo la cantidad restante.</p></section>
        <section><h4>Evolución del riesgo</h4><DetailFields fields={[["Riesgo inicial",available(risk.initialRiskUsd,value=>money(value,position.settlementAsset))],["Riesgo abierto actual",available(risk.currentRiskUsd,value=>money(value,position.settlementAsset))],["Riesgo reducido",available(risk.reductionUsd,value=>`${money(value,position.settlementAsset)} · ${percent(risk.reductionPct)}`)],["Motivo",reasonText]]}/><p className="hint">{risk.note}</p></section>
      </div></section>
      {position.mode==='LIVE'&&accounting&&<section className="position-section"><h3>Comisiones Binance</h3><p>{nativeFeesText(accounting?.feesNative||accounting?.commissions||realized.nativeFees||[])}</p><p>Total equivalente: {commissionValue(accounting.convertedTotal,position.settlementAsset)}</p>{valuationPending&&<p className="hint">Reserva provisional para riesgo: {commissionValue(accounting.provisionalReserve,position.settlementAsset)}. No se contabiliza como fee real.</p>}<details><summary>Fuente y valoración por fill</summary>{accounting.commissions.map(item=><p key={item.tradeId}>Trade {item.tradeId}: {nativeFeesText([item])} · {commissionValue(item.convertedAmount,position.settlementAsset)}{item.source&&<> · Fuente: {item.source} {item.symbol} · {new Date(item.priceTimestamp||item.executedAt).toISOString()} · Referencia: {item.reference}</>}{item.status==='PENDING'&&<> · Reintentos: {item.attempts||0}</>}</p>)}</details></section>}
      <section className="position-section"><h3>Gestión automática</h3><AutomaticManagement position={position}/></section>
      <section className="position-section"><h3>Gestión de la posición</h3><PositionTimeline position={position}/></section>
      <EntryExplanation position={position}/>
      <details className="advanced-position"><summary>Detalle financiero y técnico avanzado</summary><div className="position-groups">
        <section><h4>Contabilidad</h4><DetailFields fields={[["PnL bruto realizado",available(realized.grossPnl,value=>signedMoney(value,position.settlementAsset))],["C?digo de cierre",position.closeReason || "No disponible"],["Fuente",status(realized.source)],["Reconciliación de fórmula",realized.reconciles===false?'No coincide':realized.reconciles===true?'Correcta':'No disponible'],["MFE",available(position.mfe,value=>money(value,position.settlementAsset))],["MAE",available(position.mae,value=>money(value,position.settlementAsset))]]}/></section>
        <section><h4>Tiempo</h4><DetailFields fields={[["Apertura",date(position.openedAt)],["Duración",formatDuration(duration)],...(closed?[["Cierre",date(position.closedAt)]]:[])]}/></section>
      </div></details>
    </>}
  </Modal>;
}
