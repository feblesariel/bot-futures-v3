// Bounded, closed chronological structures. No DB, network or runtime config.
// Archived local-box data for older position/economics regressions only.
// No runtime detector is imported or executed by this fixture.
const setup={summary:(rows,atr,now,duration)=>({source:'PRIOR_16_CLOSED_5M',bars:16,
  lastCloseAt:rows.at(-1).openTime+duration,rangeLow:Math.min(...rows.map(c=>c.low)),
  rangeHigh:Math.max(...rows.map(c=>c.high)),valid:true,compression:1,lastBar:rows.at(-1)})};
function closed(now,kind='RANGE',side='LONG'){
  const rows=Array.from({length:16},(_,i)=>{
    const close=kind==='PULLBACK'?98+i*.16:100+Math.sin(i*Math.PI/2)*.5;
    return {openTime:now-(16-i)*300000,open:close-.1,high:close+.2,low:close-.2,close,volume:1000};
  });
  if(kind==='PULLBACK'){
    Object.assign(rows[13],{open:100,close:100.7,high:101,low:99.9});
    Object.assign(rows[14],{open:100.7,close:100.5,high:100.8,low:100.3});
    Object.assign(rows[15],{open:100.5,close:100.4,high:100.6,low:100.2});
  }
  if(side==='SHORT')for(const c of rows){const high=c.high;c.open=200-c.open;c.close=200-c.close;c.high=200-c.low;c.low=200-high;}
  return rows;
}
function features(now,strategy='MEAN_REVERSION',side='LONG',high=false){
  const sign=side==='LONG'?1:-1,rows=closed(now,strategy==='TREND_PULLBACK'?'PULLBACK':'RANGE',side);
  const local=setup.summary(rows,1,now,300000);
  const price=strategy==='MEAN_REVERSION'?100-sign*.45:strategy==='TREND_PULLBACK'?100+sign*.5:100+sign*.9;
  const m={close:price,open:price-sign*.1,low:price-.1,high:price+.1,ema20:100,ema50:strategy==='MEAN_REVERSION'?100:100-sign*.5,
    ema20Slope:strategy==='MEAN_REVERSION'?0:sign*.1,atr:1,atrPct:1,atrPercentile:high?99:50,roc5:sign,rsi:50,
    volumeRatio:2,volumePaceNormalized:2,volumePaceReliable:true,elapsedFraction:.5,atrExpansionRatio:1,directionalEfficiency:.2,
    lastUpdated:now,observedAt:now,openTime:now,local};
  if(strategy==='TREND_PULLBACK'){m.low=Math.min(price-.1,local.pullbackLong?.extreme??price-.1);m.high=Math.max(price+.1,local.pullbackShort?.extreme??price+.1);}
  const neutral={close:100,ema20:100,ema50:100,ema20Slope:0,atr:1,atrPct:1,atrPercentile:high?99:50,directionalEfficiency:.1,lastUpdated:now};
  return {'5m':m,'5mClosed':{...m,local},'15m':{...neutral},'1h':{...neutral},
    // Deliberately opposing 4h: it must not authorize or veto local entries.
    '4h':{...neutral,ema20:100-sign*2,ema50:100,ema20Slope:-sign}};
}
function update(f,now,delta=0){const m=f['5m'];m.close+=delta;for(const frame of Object.values(f)){frame.lastUpdated=now;frame.observedAt=now;}return f;}
module.exports={closed,features,update};
