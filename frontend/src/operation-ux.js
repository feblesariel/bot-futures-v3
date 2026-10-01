import {money} from './format';
export const ownOpenPositions=(positions,mode,asset)=>positions.filter(p=>p.managedByBot===true&&!p.external&&!p.imported&&p.strategy!=='IMPORTED'&&p.mode===mode&&p.settlementAsset===asset&&['PENDING_ENTRY','OPEN_PROTECTED','OPEN_UNPROTECTED','CLOSING','RECONCILING','MANUAL_REVIEW_REQUIRED'].includes(p.status));
// Binance's public market URL identifies the contract. No documented, reliable
// chart-interval parameter was found; API kline intervals are a different API.
export const binanceFuturesUrl=symbol=>/^[A-Z0-9]{2,26}(USDT|USDC)$/.test(symbol||'')?`https://www.binance.com/en/futures/${symbol}`:null;
export const capacityHelp='Máximo capital que V3 puede comprometer ahora considerando patrimonio y restricciones de seguridad. No modifica el cash disponible.';
export function availableCapitalView(risk,asset){
  const cash=Number(risk.cashFreeCapital),capacity=Number(risk.freeCapital);
  const material=risk.cashFreeCapital!=null&&risk.freeCapital!=null&&Number.isFinite(cash)&&Number.isFinite(capacity)&&capacity>=0&&cash-capacity>=Math.max(.01,cash*.005);
  return {value:money(risk.cashFreeCapital,asset),sub:material?`Capacidad operativa actual: ${money(capacity,asset)}`:undefined};
}
