import React from 'react';
import {binanceFuturesUrl} from '../operation-ux';
export default function ContractLink({symbol}){
  const href=binanceFuturesUrl(symbol);
  return href?<a className="contract-link" href={href} target="_blank" rel="noopener noreferrer" title={`Abrir ${symbol} en Binance`} aria-label={`Abrir ${symbol} en Binance`} onClick={event=>event.stopPropagation()}>{symbol} <span aria-hidden="true">↗</span></a>:<b>{symbol}</b>;
}
