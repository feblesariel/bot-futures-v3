// Bounded, causal price references from bars already held in memory. A wick is
// not automatically an obstacle: require a confirmed turn of 1.5 ATR, or two
// separate half-ATR turns at the same zone. One following closed bar suffices
// only when its CLOSE already rejects the level by a full ATR.
const VERSION='CORROBORATED_TURNS_FIRST_REFERENCE_V2';
function extract(rows,atr,now,duration){
  const bars=rows.filter(c=>c.openTime+duration<=now).slice(-60);
  if(!(atr>0)||bars.length<5||bars.some((c,i)=>i&&c.openTime!==bars[i-1].openTime+duration))return [];
  const pivots=[];
  for(let i=2;i<bars.length-1;i++)for(const side of ['RESISTANCE','SUPPORT']){
    const high=side==='RESISTANCE',c=bars[i],left=bars.slice(i-2,i),right=bars.slice(i+1,i+3),price=high?c.high:c.low;
    const neighbors=[...left,...right];
    if(!neighbors.every(b=>high?price>=b.high:price<=b.low)||!neighbors.some(b=>high?price>b.high:price<b.low))continue;
    const excursion=list=>high?price-Math.min(...list.map(b=>b.low)):Math.max(...list.map(b=>b.high))-price;
    const prominenceAtr=Math.min(excursion(left),excursion(right))/atr;
    if(right.length<2&&!right.some(b=>(high?price-b.close:b.close-price)>=atr))continue;
    if(prominenceAtr<.5)continue;
    const knownAt=right.at(-1).openTime+duration,sign=high?1:-1;
    if(bars.filter(b=>b.openTime+duration>knownAt).some(b=>(b.close-price)*sign>.2*atr))continue; // accepted break; no stale obstacle
    pivots.push({side,price,pivotAt:c.openTime,knownAt,prominenceAtr});
  }
  const zones=[];
  for(const pivot of pivots){
    let zone=zones.find(z=>z.side===pivot.side&&Math.abs(z.price-pivot.price)<=.2*atr);
    if(!zone){zone={...pivot,tests:1};zones.push(zone);continue;}
    if(pivot.pivotAt-zone.pivotAt<3*duration)continue;
    zone.price=zone.side==='RESISTANCE'?Math.min(zone.price,pivot.price):Math.max(zone.price,pivot.price);
    zone.tests++;zone.knownAt=Math.max(zone.knownAt,pivot.knownAt);zone.pivotAt=pivot.pivotAt;zone.prominenceAtr=Math.max(zone.prominenceAtr,pivot.prominenceAtr);
  }
  return zones.filter(z=>z.tests>=2||z.prominenceAtr>=1.5).sort((a,b)=>Math.abs(a.price-bars.at(-1).close)-Math.abs(b.price-bars.at(-1).close)).slice(0,8)
    .map(z=>({...z,timeframe:duration===300000?'5m':'15m',source:VERSION}));
}
function nearest(features,direction,entry,now){
  const sign=direction==='LONG'?1:-1,side=sign>0?'RESISTANCE':'SUPPORT';
  return ['5mClosed','15m'].flatMap(tf=>features?.[tf]?.structuralReferences||[])
    .filter(r=>r.side===side&&Number.isFinite(r.price)&&Number.isFinite(r.knownAt)&&r.knownAt<=now&&(r.price-entry)*sign>0)
    .sort((a,b)=>(a.price-b.price)*sign)[0]||null;
}
function cap(features,direction,entry,target,now){
  const reference=nearest(features,direction,entry,now),sign=direction==='LONG'?1:-1;
  const capped=Boolean(reference&&(target-reference.price)*sign>0);
  return {version:VERSION,price:capped?reference.price:target,originalTarget:target,reference,capped,at:now};
}
// The original correction gets its existing ATR noise allowance, not the wider
// stop anchor of another swing. This applies to entry only, never open exits.
function recoveryBoundary(op){
  const e=op.localSetup||op.featuresSnapshot?.localSetup,t=op.setupTrace||op.featuresSnapshot?.setupTrace;
  if(op.strategy!=='TREND_PULLBACK'||!Number.isFinite(t?.pullbackExtreme)||!(e?.atr5m>0)||!(e.stopBufferAtr>=0))return null;
  const sign=op.direction==='LONG'?1:-1;
  return {price:t.pullbackExtreme-sign*e.atr5m*e.stopBufferAtr,extreme:t.pullbackExtreme,noise:e.atr5m*e.stopBufferAtr,source:'ORIGINAL_CORRECTION_EXISTING_ATR_NOISE'};
}
module.exports={VERSION,extract,nearest,cap,recoveryBoundary};
