// Descriptive uncertainty: resample complete calendar-week blocks inside
// each OOS window, preserving simultaneous symbols. Not a profitability test.
function interval(trades, iterations=1000) {
  const windows=new Map();
  for(const trade of trades){const d=new Date(trade.openTime),day=Date.UTC(d.getUTCFullYear(),d.getUTCMonth(),d.getUTCDate()),week=day-((d.getUTCDay()+6)%7)*86400000,w=trade.window??0;if(!windows.has(w))windows.set(w,new Map());const blocks=windows.get(w);if(!blocks.has(week))blocks.set(week,[]);blocks.get(week).push(trade);}
  const groups=[...windows.values()].map(x=>[...x.values()]),values=[];let seed=20261001;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  for(let i=0;i<iterations;i++){let r=0,n=0;for(const blocks of groups)for(let j=0;j<blocks.length;j++)for(const trade of blocks[Math.floor(random()*blocks.length)]){r+=trade.r;n++;}if(n)values.push(r/n);}
  values.sort((a,b)=>a-b);const q=p=>{const at=(values.length-1)*p,lo=Math.floor(at);return values[lo]+(values[Math.ceil(at)]-values[lo])*(at-lo);};
  return {method:'STRATIFIED_WEEK_BLOCK_BOOTSTRAP',seed:20261001,iterations,blocks:groups.reduce((s,x)=>s+x.length,0),low:values.length?q(.025):null,high:values.length?q(.975):null,caveat:'Descriptivo; pocas ventanas, sesgo de selección y semanas sin operaciones limitan la inferencia.'};
}
function exposure(trades, durationMs){
  const intervals=trades.map(t=>[t.openTime,t.exitAt]).sort((a,b)=>a[0]-b[0]);let union=0,start=null,end=null;
  for(const [a,b]of intervals){if(start==null){start=a;end=b;}else if(a<=end)end=Math.max(end,b);else{union+=end-start;start=a;end=b;}}
  if(start!=null)union+=end-start;
  const total=trades.reduce((s,t)=>s+t.exitAt-t.openTime,0);
  return {positionHours:total/3600000,averageDurationMinutes:trades.length?total/trades.length/60000:null,anyPositionPct:durationMs?union/durationMs*100:null};
}
module.exports={interval,exposure};
