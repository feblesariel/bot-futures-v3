import React from 'react';
import { num } from '../format';

export default function ActiveWatch({ items = [], settlementAsset = 'USDT', scores }) {
  return <div className="active-watch" aria-label="Active Watch">{items.map(item => {
    const short = item.symbol.endsWith(settlementAsset) ? item.symbol.slice(0, -settlementAsset.length) : item.symbol;
    const score = scores ? scores.get(item.symbol) : item.watchPriorityScore;
    return <span className="active-watch-chip" key={item.symbol} title={`${item.symbol} · Watch Score ${num(score, 2, 2)}`}><span>{short}</span><b>{num(score, 2, 2)}</b></span>;
  })}</div>;
}
