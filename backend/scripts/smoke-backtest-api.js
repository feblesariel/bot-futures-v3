const assert=require('node:assert/strict');
const base=process.env.SMOKE_BASE_URL||'http://localhost:3003';
async function main(){
  if(process.env.SMOKE_ALLOW_PAPER_DB!=='1'||!process.env.SMOKE_ADMIN_EMAIL||!process.env.SMOKE_ADMIN_PASSWORD)throw Error('Requires explicit isolated test credentials.');
  const login=await(await fetch(base+'/api/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:process.env.SMOKE_ADMIN_EMAIL,password:process.env.SMOKE_ADMIN_PASSWORD})})).json();assert.ok(login.token);
  const headers={'content-type':'application/json',authorization:`Bearer ${login.token}`};
  const list=async()=>await(await fetch(base+'/api/backtests',{headers})).json();
  const before=await list(),latest=before[0]?.id||0;
  const config=await(await fetch(base+'/api/config',{headers})).json();
  const start=await fetch(base+'/api/backtests',{method:'POST',headers,body:JSON.stringify({symbol:`BTC${config.settlementAsset}`,days:3,strategy:'AUTO'})});
  if(start.status!==202)throw Error(`Backtest start ${start.status}: ${JSON.stringify(await start.json())}`);
  for(let i=0;i<120;i++){
    await new Promise(resolve=>setTimeout(resolve,3000));
    const healthStart=Date.now(),health=await fetch(base+'/health');assert.equal(health.status,200);assert.ok(Date.now()-healthStart<5000,'Research must not block the API main thread');
    const rows=await list(),run=rows.find(item=>item.id>latest);
    if(!run||run.status==='RUNNING')continue;
    assert.equal(run.status,'COMPLETED',run.error||'Backtest failed');
    assert.ok(Number.isFinite(Number(run.metrics?.netPnl)));
    assert.equal(run.metrics?.engine,'SHARED_EVENT_DRIVEN_PORTFOLIO');
    assert.ok(Number.isFinite(Number(run.metrics.fees)));
    assert.equal(run.mode,config.mode);
    assert.equal(run.settlementAsset,config.settlementAsset);
    console.log(JSON.stringify({id:run.id,status:run.status,engine:run.metrics.engine,mode:run.mode,settlementAsset:run.settlementAsset,trades:run.metrics.trades,netPnl:run.metrics.netPnl,fees:run.metrics.fees,finalPortfolio:run.metrics.finalPortfolio},null,2));return;
  }
  throw Error('Backtest did not finish within 6 minutes; inspect Research page.');
}
main().catch(error=>{console.error('Backtest smoke failed:',error.message);process.exitCode=1;});
