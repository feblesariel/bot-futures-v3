const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const {simulatePortfolio, walkForwardPortfolio, localSensitivity} = require('../src/services/research');
const {mergePolicy} = require('../src/services/policy');
const start=Date.UTC(2026,0,1), days=20;
function fixture(symbol,sign,phase) {
  return {symbol,rows:Array.from({length:days*288},(_,i)=>{
    const price=j=>100+sign*j*.002+Math.sin(j/19+phase)*.3+Math.sin(j/97+phase)*.5;
    const close=price(i),open=price(i-1);
    return {openTime:start+i*300000,open,high:Math.max(open,close)+.08,low:Math.min(open,close)-.08,close,volume:1000*(1+Math.abs(Math.sin(i/17))*.7)};
  })};
}
const datasets=[fixture('SYNTHAUSDT',1,0),fixture('SYNTHBUSDT',-1,1.1)],policy=mergePolicy({allocatedCapital:1000});
const result=simulatePortfolio(datasets,policy);
assert.equal(result.engine,'SHARED_EVENT_DRIVEN_PORTFOLIO');
assert.ok(result.metrics.trades>0,'Fixture must exercise entries/exits, not only NO TRADE');
assert.equal(new Set(result.trades.map(t=>t.symbol)).size,2);
for(const d of result.decisions.filter(d=>d.status==='EXECUTED')) {
  assert.ok(d.portfolio.openPositionCount<=policy.maxOpenPositions);
  assert.ok(d.portfolio.openRisk<=d.portfolio.riskBasis*policy.maxTotalOpenRiskPct/100+1e-8);
  assert.ok(d.portfolio.longRisk<=d.portfolio.riskBasis*policy.maxDirectionalRiskPct/100+1e-8);
  assert.ok(d.portfolio.shortRisk<=d.portfolio.riskBasis*policy.maxDirectionalRiskPct/100+1e-8);
  assert.ok(d.plan.leverage<=policy.maxLeverage);
  assert.ok(d.portfolio.usedMargin<=d.portfolio.capital+1e-8);
}
const cutoff=start+16*86400000, truncated=simulatePortfolio(datasets.map(d=>({...d,rows:d.rows.filter(r=>r.openTime<cutoff)})),policy);
const trace=t=>({symbol:t.symbol,side:t.side,opened:t.openTime,closed:t.exitAt,entry:t.entry,quantity:t.quantity,net:t.netPnl,reason:t.reason});
assert.deepEqual(result.trades.filter(t=>t.exitAt<cutoff).map(trace),truncated.trades.map(trace),'No lookahead: future candles cannot alter earlier trades');
const losses=simulatePortfolio(datasets,mergePolicy({...policy,maxDailyLossPct:.01,maxWeeklyLossPct:.02,maxDrawdownPct:.05}));
assert.ok(losses.decisions.some(d=>d.status==='RISK_LOCKED'));
assert.equal(losses.portfolio.state,'RISK_LOCKED');
const walk=walkForwardPortfolio(datasets,policy,'AUTO',{trainDays:2,testDays:2,stepDays:2});
assert.ok(walk.windows.length>=3);
for(let i=1;i<walk.windows.length;i++) assert.ok(walk.windows[i].trainEnd>=walk.windows[i-1].testEnd,'OOS does not overlap');
assert.throws(()=>walkForwardPortfolio(datasets,policy,'AUTO',{trainDays:2,testDays:3,stepDays:1}));
const original=JSON.stringify(policy), sensitivity=localSensitivity(datasets,policy,'TREND_PULLBACK',start+10*86400000,start+days*86400000);
assert.equal(sensitivity.configurationsTested,11);assert.equal(sensitivity.productionChanged,false);assert.equal(JSON.stringify(policy),original);
const counts=result.decisions.reduce((a,d)=>(a[d.status]=(a[d.status]||0)+1,a),{});
const report={result:'PASS',data:'Synthetic 5m fixtures; not a real-market profitability test',pipeline:result.engine,symbols:datasets.map(d=>d.symbol),metrics:result.metrics,decisions:counts,noLookahead:true,hardLimits:true,riskLock:losses.portfolio.reason,walkForward:{windows:walk.windows.length,aggregateOos:walk.aggregateOos,warnings:walk.warnings},sensitivity,productionChanged:false};
const dir=path.resolve(__dirname,'../../reports/validation');fs.mkdirSync(dir,{recursive:true});fs.writeFileSync(path.join(dir,'research-shared-portfolio.json'),JSON.stringify(report,null,2));
console.log(JSON.stringify({...report,sensitivity:{variants:sensitivity.configurationsTested,method:sensitivity.method,productionChanged:false,rows:sensitivity.rows.map(x=>({name:x.name,oosTrades:x.outOfSample.trades,expectancyR:x.outOfSample.expectancyR,confidence:x.confidence}))}},null,2));
