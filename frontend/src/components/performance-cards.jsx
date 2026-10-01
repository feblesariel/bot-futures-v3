import React from 'react';
import {MetricCard as Metric} from './ui';
import {pnlPresentation, percent} from '../format';
import {commissionSummary,commissionView,feeCardAmount} from './commissions';

export default function PerformanceCards({performance={},account={},risk={},mode,settlementAsset=account.asset||'USDT'}) {
  const fees=account.feesNativeToday || [];
  const summary=commissionSummary(account.commissionSummary,account.feesToday,fees,account.valuationPending,settlementAsset);
  const commission=commissionView(summary);
  const tone=value=>value==null?'':Number(value)>0?'positive':Number(value)<0?'negative':'';
  const range=(days,label)=><Metric label={label} {...pnlPresentation(days?.netPnl,Boolean(days?.valuationPending),days?.pendingFees)} tone={days?.valuationPending?'':tone(days?.netPnl)} help="Neto de operaciones cerradas; incluye comisiones y funding. Pendiente hasta valorar todas las fees."/>;
  return <div className="metrics compact performance-metrics">
    {range(performance.days7,'Últimos 7 días')}
    {range(performance.days30,'Últimos 30 días')}
    <Metric label="Drawdown" value={percent(performance.botDrawdownPct ?? risk.drawdownPct)} help="Caída desde el máximo patrimonial propio de V3."/>
    <Metric className="commission-metric" label="Comisiones hoy"
      value={feeCardAmount(commission.pending?summary.confirmedTotal:summary.total,summary.settlementAsset)} sub={commission.sub}
      help={commission.sub?`${commission.sub} · Ver detalle del rendimiento.`:'Total registrado hoy UTC en la moneda activa.'}/>
  </div>;
}
