const assert=require('node:assert/strict');
const {uniqueTrades}=require('../src/services/live-trades');
const ledger=require('../src/services/live-execution-state');
function assertLiveInvariants({positions=[],orders=[],fills=[],financial,initialEquity=98,owners=1,now=Date.now(),protectionWindowMs=30000}) {
  const keys=new Set();
  for(const o of orders.filter(ledger.unresolved)) { const key=`${o.positionId}:${o.kind}`;assert.ok(!keys.has(key),'INV-1 equivalent pending financial intents');keys.add(key); }
  assert.equal(uniqueTrades(fills).length,fills.length,'INV-5 duplicate fills');
  for(const p of positions){assert.ok(Number(p.remainingQuantity)>=0,'INV-6 negative quantity');
    if(p.managedByBot&&Number(p.remainingQuantity)>0){
      if(p.status==='OPEN_PROTECTED')assert.ok(p.exchangeSnapshot?.slOrderId&&p.exchangeSnapshot?.tpOrderId,'INV-3 protected position lacks native IDs');
      else assert.ok(['OPEN_UNPROTECTED','PENDING_ENTRY','RECONCILING','CLOSING','MANUAL_REVIEW_REQUIRED'].includes(p.status),'INV-3 unknown exposure state');
      if(p.status==='OPEN_UNPROTECTED')assert.ok(now-new Date(p.thesis?.safetyClose?.at||p.openedAt).getTime()<=protectionWindowMs,'INV-4 protection deadline expired');
    }
    const updates=p.exitState?.stopUpdates||[];for(let i=1;i<updates.length;i++)assert.ok((Number(updates[i].price)-Number(updates[i-1].price))*(p.side==='LONG'?1:-1)>=0,'INV-8 stop worsened');
    if(!p.managedByBot)assert.ok(!orders.some(o=>o.positionId===p.id),'INV-9 external exposure acquired financial intents');
  }
  assert.ok(owners<=1,'INV-11 split brain');
  if(financial){const net=positions.filter(p=>p.managedByBot).reduce((s,p)=>s+Number(p.netPnl||0),0),floating=positions.filter(p=>p.managedByBot).reduce((s,p)=>s+Number(p.unrealizedPnl||0),0);
    assert.ok(Math.abs(Number(financial.botEquity)-(initialEquity+net+floating))<1e-8,'INV-10 equity does not reconcile');}
  return true;
}
module.exports={assertLiveInvariants};
