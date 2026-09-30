import React from 'react';
import {MetricCard as Metric} from './ui';
import {pnlPresentation, nativeFeesText, commissionValue, money, percent} from '../format';

export default function PerformanceCards({performance={},account={},risk={},mode}) {
  const fees=account.feesNativeToday || [];
  const tone=value=>value==null?'':Number(value)>0?'positive':Number(value)<0?'negative':'';
  const range=(days,label)=><Metric label={label} {...pnlPresentation(days?.netPnl,Boolean(days?.valuationPending),days?.pendingFees)} tone={days?.valuationPending?'':tone(days?.netPnl)} help="Neto de operaciones cerradas; incluye comisiones y funding. Pendiente hasta valorar todas las fees."/>;
  return <div className="metrics compact performance-metrics">
    {range(performance.days7,'Últimos 7 días')}
    {range(performance.days30,'Últimos 30 días')}
    <Metric label="Drawdown" value={percent(performance.botDrawdownPct ?? risk.drawdownPct)} help="Caída desde el máximo patrimonial propio de V3."/>
    <Metric className="commission-metric" label={mode==='LIVE'?'Comisiones Binance hoy':'Comisiones hoy'}
      value={mode==='LIVE' && fees.length ? nativeFeesText(fees.slice(0,1)) : money(account.feesToday)}
      sub={mode==='LIVE' ? account.valuationPending?'Equivalente: pendiente':`Equivalente: ${commissionValue(account.feesToday)}` : undefined}
      help={mode==='LIVE'?`${nativeFeesText(fees)}${fees.length>1?' · Más activos en el detalle financiero.':''} · Equivalente con evidencia histórica Binance.`:'Comisiones simuladas registradas hoy UTC.'}/>
  </div>;
}
