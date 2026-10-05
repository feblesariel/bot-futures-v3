const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
const {service,resetModels}=require('./helpers');
const Binance=service('binance'),Market=service('market'),Lease=service('database-lease'),cfg=require('../src/config');
const {resilientDestination,resilientLogger}=service('operational-logging');
const {installProcessHandlers}=service('runtime-safety');
function binance(){const b=new Binance({},{});b.readWait=async()=>{};b.lookupWait=async()=>{};return b;}

for(const code of [500,502,503,504,'ENOTFOUND','ETIMEDOUT','ECONNRESET'])test(`${code}: GET retry is bounded; reads never become a financial POST`,async()=>{
  const b=binance();let calls=0;b.get=async()=>({futuresPositionRisk:async()=>{calls++;throw typeof code==='number'?Object.assign(Error('offline'),{status:code}):Object.assign(Error('offline'),{code});}});
  await assert.rejects(b.positions());assert.equal(calls,3);
});
for(const status of [429,418])test(`${status}: shared cooldown respects Retry-After and stops REST storms`,async()=>{
  const b=binance();let calls=0;b.get=async()=>({futuresAccountInfo:async()=>{calls++;throw Object.assign(Error('limited'),{response:{status,headers:{'retry-after':'1200'}}});}});
  await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});assert.ok(b.snapshot().retryAfterMs>1199000);
  await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});await assert.rejects(b.safetyRead('futuresPositionRisk'),{code:'BINANCE_RATE_LIMIT'});assert.equal(calls,1);
});
for(const code of [-2014,-2015])test(`${code}: auth failure is specific and never retried blindly`,async()=>{
  const b=binance();let calls=0;b.get=async()=>({futuresAccountInfo:async()=>{calls++;throw Object.assign(Error('auth'),{code});}});
  await assert.rejects(b.account(),{code:String(code)});assert.equal(calls,1);assert.equal(b.snapshot().lastFailure.code,String(code));
});

test('SDK-shaped JSON ban error without HTTP headers still preserves the explicit ban deadline',async()=>{
  const b=binance(),until=Date.now()+7200000;let calls=0;
  b.get=async()=>({futuresAccountInfo:async()=>{calls++;throw Object.assign(Error(`IP banned until ${until}.`),{code:-1003});}});
  await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});assert.ok(b.snapshot().retryAfterMs>7199000);
  await assert.rejects(b.account(),{code:'BINANCE_RATE_LIMIT'});assert.equal(calls,1);
});
test('timestamp rejection synchronizes server time with bounded retries',async()=>{
  const b=binance();let calls=0,syncs=0;b.syncTime=async()=>syncs++;
  b.get=async()=>({futuresAccountInfo:async()=>{if(++calls<3)throw Object.assign(Error('clock'),{code:-1021});return {};}});
  await b.account();assert.equal(calls,3);assert.equal(syncs,2);
});
test('clock jumps +5s, +30s and -30s resynchronize signed timestamps',async()=>{
  const b=binance(),original=Date.now;let wall=original(),syncs=0;Date.now=()=>wall;
  b.syncTime=async()=>{syncs++;b.timeSyncedAt=wall;b.timeOffset=0;};
  try{await b.signedTime();for(const jump of [5000,30000,-30000]){wall+=jump;assert.equal(await b.signedTime(),wall-250);}assert.equal(syncs,4);}finally{Date.now=original;}
});
test('history spanning 21 days uses complete windows shorter than 7 days',async()=>{
  const b=binance(),calls=[];b.read=async(method,args)=>{calls.push(args);assert.ok(args.endTime-args.startTime<7*86400000);return [{id:String(calls.length),symbol:'TESTUSDT'}];};
  const rows=await b.trades('TESTUSDT',{startTime:0,endTime:21*86400000});assert.equal(rows.length,4);assert.equal(rows.evidenceComplete,true);
});
test('full historical page is subdivided; 1000 in one millisecond fails closed',async()=>{
  const b=binance();let calls=0;b.read=async(_,a)=>{calls++;return a.endTime-a.startTime>1?Array.from({length:1000},(_,i)=>({id:i})):[];};
  const rows=await b.trades('TESTUSDT',{startTime:1,endTime:4});assert.equal(rows.evidenceComplete,true);assert.equal(calls,3);
  b.read=async()=>Array.from({length:1000},(_,id)=>({id}));await assert.rejects(b.trades('TESTUSDT',{startTime:1,endTime:1}),{code:'LIVE_HISTORY_INCOMPLETE'});
});

test('historical page deduplication cannot hide contradictory evidence for the same fill',async()=>{
  const b=binance(),fill={id:42,symbol:'TESTUSDT',orderId:7,side:'BUY',qty:'1',price:'100',
    commission:'.05',commissionAsset:'USDT',realizedPnl:'0',time:1};
  b.read=async()=>[fill,{...fill}];assert.equal((await b.trades('TESTUSDT',{startTime:0,endTime:2})).length,1);
  b.read=async()=>[fill,{...fill,qty:'2'}];await assert.rejects(b.trades('TESTUSDT',{startTime:0,endTime:2}),{code:'LIVE_ACCOUNTING_INVALID'});
});
test('income identity includes incomeType; duplicate funding counts once; conflicting evidence blocks',async()=>{
  const b=binance(),funding={tranId:42,incomeType:'FUNDING_FEE',income:'-.2',asset:'USDT',time:1,symbol:'TESTUSDT'};
  b.read=async()=>[{...funding,incomeType:'REALIZED_PNL',income:'1'},funding,{...funding}];
  const rows=await b.income({startTime:0});assert.equal(rows.length,2);assert.equal(rows.filter(r=>r.incomeType==='FUNDING_FEE').length,1);
  b.read=async()=>[funding,{...funding,income:'9'}];await assert.rejects(b.income(),{code:'LIVE_ACCOUNTING_INVALID'});
});
test('income pagination uses fixed snapshot/page, preserving records sharing the same millisecond',async()=>{
  const b=binance(),seen=[];b.read=async(_,a)=>{seen.push(a);return a.page===1?Array.from({length:1000},(_,i)=>({tranId:i,incomeType:'FUNDING_FEE',income:'1',time:1})):[];};
  assert.equal((await b.income({startTime:0,endTime:2})).length,1000);assert.equal(seen[1].startTime,0);assert.equal(seen[1].endTime,2);assert.equal(seen[1].page,2);
});
test('cached HALT contract rejects new orders and exchange-filter rejection invalidates cache',async()=>{
  const b=binance();b.filters.set('TESTUSDT',{status:'HALT'});b.filtersUpdatedAt=Date.now();await assert.rejects(b.exchange('TESTUSDT'),{code:'INVALID_SYMBOL'});
  b.responseFailure({code:-4014});assert.equal(b.filtersUpdatedAt,0);
});
test('non-TRADING metadata remains readable for reconciliation and owned reduce-only close, entry stays blocked',async()=>{
  const b=binance(),metadata={status:'HALT',contractType:'PERPETUAL',quoteAsset:'USDT',marginAsset:'USDT',step:'.1'};
  b.filters.set('TESTUSDT',metadata);b.filtersUpdatedAt=Date.now();
  assert.equal(await b.exchange('TESTUSDT',{requireTrading:false}),metadata);
  assert.equal(await b.qQty('TESTUSDT',1,{requireTrading:false}),'1.0');await assert.rejects(b.qQty('TESTUSDT',1),{code:'INVALID_SYMBOL'});
});
function leaseFixture(){let owner=1,seq=0;const connect=async()=>{const id=++seq,connection=new EventEmitter();connection.destroy=()=>{};connection.end=async()=>{};connection.query=async({sql})=>[[sql.includes('GET_LOCK')?{ok:owner===id?1:0,id,idleTimeout:28800}:{owner}]];return connection;};return {connect,setOwner:n=>owner=n};}
test('only one instance acquires named lease; old process cannot write after owner changes',async()=>{
  const f=leaseFixture(),a=new Lease({},'test',()=>{},f.connect),b=new Lease({},'test',()=>{},f.connect);
  await a.acquire();await assert.rejects(b.acquire(),{code:'DATABASE_LEASE_CONFLICT'});assert.equal(await a.verify(),true);f.setOwner(2);assert.equal(await a.verify(),false);assert.equal(a.ready,false);await a.stop();
});
test('lease query timeout loses authority instead of trusting cached HELD',async()=>{
  const f=leaseFixture(),a=new Lease({},'test',()=>{},f.connect);await a.acquire();a.connection.query=async()=>{throw Object.assign(Error('frozen'),{code:'PROTOCOL_SEQUENCE_TIMEOUT'});};assert.equal(await a.verify(),false);assert.equal(a.ready,false);await a.stop();
});
test('lease lost during async preparation prevents financial POST',async()=>{
  const b=binance();let posts=0;cfg.liveEnabled=true;cfg.databaseLeaseReady=true;cfg.verifyDatabaseLease=async()=>false;
  resetModels({Order:{findOne:async()=>({status:'SUBMITTING'})}});b.assertTrading=async()=>{};b.assertPositionExposure=async()=>{};b.orderByClientId=async()=>null;b.qQty=async()=>1;b.get=async()=>({futuresOrder:async()=>posts++});
  try{await assert.rejects(b.submit({symbol:'TESTUSDT',newClientOrderId:'BOTV3_1_ENTRY_x',type:'MARKET',quantity:1},{id:1,symbol:'TESTUSDT'}),{code:'DATABASE_LEASE_LOST'});assert.equal(posts,0);}finally{delete cfg.verifyDatabaseLease;}
});
test('disk full/logger throw cannot prevent fatal shutdown; shutdown remains single',async()=>{
  const io={mkdirSync(){},appendFileSync(){throw Object.assign(Error('full'),{code:'ENOSPC'});}},sink=resilientDestination('test.jsonl',io);
  sink.stream.write('evidence');assert.equal(sink.status.state,'DEGRADED');assert.equal(sink.status.lastErrorCode,'ENOSPC');
  const logger=resilientLogger({fatal(){throw Error('logger unavailable');}},sink.failed),target=new EventEmitter();let shutdowns=0;
  const remove=installProcessHandlers({target,logger,record(){throw Error('disk');},context(){throw Error('snapshot');},shutdown:async()=>shutdowns++});
  target.emit('unhandledRejection',Error('execution unknown'));target.emit('uncaughtException',Error('another'));
  await new Promise(r=>setImmediate(r));assert.equal(shutdowns,1);assert.equal(target.exitCode,1);remove();sink.stream.end();
});
test('WS duplicate/out-of-order frames cannot overwrite price or refresh freshness',async()=>{
  const m=new Market({},()=>{}),now=Date.now(),candle={startTime:now-300000,open:1,high:2,low:1,close:2,volume:1,eventTime:now-100};
  m.books.set('TESTUSDT',{'5m':[]});m.update('TESTUSDT',candle);const fresh=m.last.get('TESTUSDT');
  m.update('TESTUSDT',{...candle,close:999});m.update('TESTUSDT',{...candle,eventTime:now-200,close:999});assert.equal(m.books.get('TESTUSDT')['5m'][0].close,2);assert.equal(m.last.get('TESTUSDT'),fresh);
  m.last.set('TESTUSDT',now+30000);assert.equal(m.fresh('TESTUSDT'),false);m.stop();
});
test('rotating subscriptions release symbol caches and stop releases timers',async()=>{
  const m=new Market({candles:async()=>[],candlesWs:()=>()=>{}},()=>{});
  for(let i=0;i<40;i++)await m.watch(['SYM'+i]);assert.equal(m.books.size,1);assert.equal(m.frameUpdated.size,1);assert.equal(m.streams.size,1);
  m.stop();assert.equal(m.books.size,0);assert.equal(m.frameUpdated.size,0);assert.equal(m.watchdog,null);assert.equal(m.recycle,null);
});
test('authentication alert is safe, throttled and never causes a financial retry',async()=>{
  const b=binance(),events=[];b.events={add:async(...args)=>events.push(args)};
  for(let i=0;i<10;i++)b.responseFailure({code:-2015,message:'apiKey=not-to-be-exposed'});await new Promise(r=>setImmediate(r));
  assert.equal(events.length,1);assert.equal(events[0][0],'BINANCE_AUTH_FAILURE');assert.doesNotMatch(JSON.stringify(events),/not-to-be-exposed/);
});
test('lease/auth/stuck reconciliation generate specific critical notifications even without another engine transition',async()=>{
  const Notifications=service('operational-notifications'),sent=[],bot={mode:'LIVE',settlementAsset:'USDT',state:'DEGRADED'};
  resetModels({Position:{findAll:async()=>[]}});const n=new Notifications({config:async()=>bot,reconcileTimer:1},{});n.deliver=async(...args)=>sent.push(args);
  for(const type of ['LEASE_LOST','BINANCE_AUTH_FAILURE','LIVE_RECONCILIATION_TIMEOUT'])await n.onEvent({id:type,type,mode:'LIVE',metadata:{},createdAt:new Date()});
  assert.equal(sent.length,3);assert.deepEqual(sent.map(s=>s[2].reason),['LEASE_LOST','BINANCE_AUTH_FAILURE','RECONCILIATION_TIMEOUT']);assert.ok(sent.every(s=>s[1]==='CRITICAL'));
});
