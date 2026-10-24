// Canonical domain suite. Each case group has its own process because it replaces
// the CommonJS model/config cache; financial mocks must never leak between groups.
require('./helpers').runIsolatedSuites({
  "final-entry-dispatch-gate": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict'),{EventEmitter}=require('node:events');
    const {service,resetModels,row}=require('./helpers'),Binance=service('binance'),Engine=service('engine'),Execution=service('execution');
    const cfg=require('../src/config'),https=require('node:https'),crypto=require('node:crypto');
    function fixture(t) {
      cfg.liveEnabled=true;cfg.databaseLeaseReady=true;
      const bot=require('./helpers').currentConfiguration({mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',revision:1}),events=[],orders=[],positions=[],posts=[],lookup=[];
      const now=Date.now(),fresh=new Map(['ACEUSDT','BTCUSDT','ETHUSDT'].map(s=>[s,now])),revisions=new Map(),frames=new Map();
      const op={localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:bot.policy.strategyRevision,entryContract:require('../src/services/algorithm-contract').entryPlanConstruction},id:'op1',symbol:'ACEUSDT',strategy:'BREAKOUT',regimeConfidence:80,setupQuality:80,structureQuality:80,momentumQuality:80,liquidityQuality:80,volumeQuality:80,volatilitySuitability:80,expectedRR:2,spreadPct:.01,quoteVolume:1e9,volatility:1,direction:'LONG',entryReference:2,stopPrice:1.9,targetCandidates:[2.2],
        featuresSnapshot:{'5m':{volumeRatio:1,elapsedFraction:.5}},timestamp:now,referenceTarget:2.2,exitTargetConstraint:{price:2.2,knownAt:now,observedAt:now},validUntil:now+60000,settlementAsset:'USDT',executionLiquidity:{accepted:true,at:now,worstPrice:2,maxSlippagePct:.1,quantity:2}};
      const plan={accepted:true,quantity:2,leverage:5,margin:.8,notional:4,riskUsd:.2};
      let risk=true,persisted=row({id:42,status:'READY'}),mutation=()=>{},transportMutation=()=>{},postFailure=null;
      const b=new Binance({binance:async()=>assert.fail('production credentials forbidden')},{add:async(...args)=>events.push(args)});
      b.get=async()=>({futuresOrder:()=>assert.fail('ENTRY must use the guarded HTTP boundary')});
      b.writeKeys={apiKey:'offline-key',apiSecret:'offline-secret'};b.signedTime=async()=>{await Promise.resolve();mutation();return Date.now();};
      b.orderByClientId=async(_,id)=>{lookup.push(id);return null;};b.assertPositionExposure=async()=>{};b.qQty=async(_,q)=>String(q);
      const e=Object.create(Engine.prototype),execution=new Execution(b,{add:async(...args)=>events.push(args)},{send:async()=>{}});
      const market={symbolRevision:revisions,lock:false,fresh:s=>Date.now()-(fresh.get(s)||0)<60000,
        timeframeFresh:s=>!frames.has(s),features:()=>({'5m':{close:op.entryReference,atr:.05},'15m':{atr:.05}}),
        diagnose:s=>({fresh:market.fresh(s)&&market.timeframeFresh(s)}),
        snapshot:()=>({globalFresh:[...fresh.keys()].filter(s=>market.diagnose(s).fresh).length>fresh.size/2})};
      Object.assign(e,{market,execution,entryAdmissions:new Map(),entryAdmissionEpoch:0,stateEpoch:0,opportunityHandoffs:new Set([op.id]),
        config:async()=>bot,universe:new Map([[op.symbol,{spreadPct:.01}]]),liveAccount:{updatedAt:new Date(now)},lastReconciliation:new Date(now),financial:async()=>({}),
        portfolio:{exposure:()=>({maxCorrelation:0}),state:async()=>({riskBasis:100}),plan:()=>({...plan,accepted:risk}),validatePostFill:()=>({accepted:true})},features:new Map(),learning:new (service('learning'))(),persistenceHealth:()=>({snapshot:()=>({state:'HEALTHY'})}),
        validateOpportunity:proposal=>({valid:!proposal.lifecycleTerminal&&proposal.validUntil>Date.now(),status:'EXPIRED'}),
        liveRecoveryBlocker:()=>e.lastMismatchEventAt?{reason:'EXPOSURE_MISMATCH'}:null});
      const admission={op,plan,policy:require('./helpers').currentPolicy(),exchange:{step:'0.02',tick:'0.0001'},revision:1,stateEpoch:0,epoch:0,symbolRevision:0};e.entryAdmissions.set(op.id,admission);
      b.entryAdmission=(...args)=>e.prepareEntryAdmission(...args);
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>bot},Opportunity:{findByPk:async()=>persisted},
        Position:{findByPk:async id=>positions.find(p=>p.id===id),findAll:async()=>positions,count:async()=>0,
          create:async values=>{const p=row({id:1,managedByBot:true,...values});positions.push(p);return p;}},
        Order:{findAll:async()=>orders,findOne:async({where})=>orders.find(o=>o.clientOrderId===where.clientOrderId),
          findOrCreate:async({where,defaults})=>{const found=orders.find(o=>o.clientOrderId===where.clientOrderId);if(found)return[found,false];const o=row({...defaults,...where});orders.push(o);return[o,true];}}});
      t.mock.method(https,'request',(url,options,callback)=>{
        let query=new URL(url).searchParams;const request=new EventEmitter();
        request.setTimeout=()=>request;request.destroy=error=>request.emit('error',error);
        request.end=()=>{url=request.path?'https://fapi.binance.com'+request.path:url;query=new URL(url).searchParams;
          assert.equal(Number(query.get('quantity')),orders[0].quantity,'canonical intent is durable before POST');
          assert.equal(Number(query.get('quantity')),positions[0].quantity,'pending position agrees with intent');
          posts.push({url,options,query});queueMicrotask(()=>{
          if(postFailure){request.emit('error',postFailure);return;}
          const response=new EventEmitter();response.statusCode=200;response.headers={};callback(response);
          response.emit('data',JSON.stringify({symbol:op.symbol,clientOrderId:query.get('newClientOrderId'),orderId:'9007199254740993',status:'FILLED',executedQty:'2',avgPrice:'2'}));response.emit('end');
        });};queueMicrotask(()=>{const socket=new EventEmitter();socket.encrypted=true;socket.authorized=false;
          request.emit('socket',socket);transportMutation();socket.authorized=true;socket.emit('secureConnect');});return request;
      });
      execution.openLive=async p=>{await execution.order(p,'ENTRY',{type:'MARKET',side:op.direction==='LONG'?'BUY':'SELL',quantity:'2'});await p.update({status:'OPEN_PROTECTED'});};
      b.poll=async(_,orderId,id)=>({orderId,clientOrderId:id,status:'FILLED',executedQty:'2',avgPrice:'2'});
      const open=(entryPolicy={maxOpenPositions:15})=>{
        op.referenceTarget=op.targetCandidates[0];op.exitTargetConstraint={price:op.referenceTarget,knownAt:now,observedAt:Date.now()};
        return execution.open(op,plan,require('./helpers').currentPolicy(entryPolicy),'LIVE',{tick:'0.0001',step:'0.02'});
      };
      return {b,e,execution,op,plan,bot,market,fresh,revisions,frames,events,orders,positions,posts,lookup,open,
        mutate:fn=>mutation=fn,transportMutate:fn=>transportMutation=fn,postFail:error=>postFailure=error,risk:value=>risk=value,persist:value=>persisted=value};
    }
    test('scalping POST/ACK timing is attached to the existing audit with exactly one mocked POST',async t=>{
      const f=fixture(t);await f.open({maxOpenPositions:15,strategyModel:service('scalping').MODEL});
      assert.equal(f.posts.length,1);
      const audit=f.events.find(([type,,,meta])=>type==='BINANCE_REQUEST_AUDIT'&&meta.timing);
      assert.ok(audit);assert.ok(Number.isFinite(audit[3].timing.postSentAt));assert.ok(audit[3].timing.ackAt>=audit[3].timing.postSentAt);
    });
    for(const failure of ['LOCAL_MOMENTUM','LOCAL_STRUCTURE','PARTICIPATION','GEOMETRY','STOP_CROSSED','EXPIRED','EVIDENCE_STALE','RISK_RECHECK'])test(`causal quality changes during TLS: ${failure} causes ZERO POST`,async t=>{
      const f=pullbackFixture(t,'LONG'),x={f:f.features,p:f.policy};
      const initial=f.e.validateOpportunity(f.op,x.p,'LIVE');assert.equal(initial.valid,true,JSON.stringify(initial));
      let reachedTls=false;f.transportMutate(()=>{reachedTls=true;
        if(failure==='LOCAL_MOMENTUM')x.f['5m'].rsi=0;
        if(failure==='LOCAL_STRUCTURE')x.f['15m'].ema20Slope=-1;
        if(failure==='PARTICIPATION')x.f['5m'].volumeRatio=.001;
        if(failure==='GEOMETRY')x.f['5m'].close=(f.op.referenceTarget+1.2*f.op.stopPrice)/2.2;
        if(failure==='STOP_CROSSED')x.f['5m'].close=f.op.stopPrice-.01;
        if(failure==='EXPIRED')f.op.validUntil=Date.now()-1;
        if(failure==='EVIDENCE_STALE')x.f['5m'].lastUpdated=Date.now()-91000;
        if(failure==='RISK_RECHECK')f.risk(false);
      });
      let rejection;await assert.rejects(f.open(x.p),error=>{rejection=error;return error.postNotSent===true;});
      assert.equal(reachedTls,true,JSON.stringify({message:rejection?.message,reason:rejection?.admissionReason,code:rejection?.code}));assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.positions[0].remainingQuantity,0);
    });
    function pullbackFixture(t,direction){
      const f=fixture(t),now=Date.now(),x=require('../test-support/causal-fixture').pullback(new(service('strategies').StrategyEngine)(),direction,now),id=f.op.id,symbol=f.op.symbol;x.p=require('./helpers').currentPolicy();
      Object.assign(f.op,x.op,{id,symbol,score:75,signalStage:'CONFIRMED',confirmation:{...x.op.confirmation},executionLiquidity:{accepted:true,at:now,expectedPrice:x.op.entryReference,worstPrice:x.op.entryReference,maxSlippagePct:.1,quantity:2}});
      const strategies=new(service('strategies').StrategyEngine)();strategies.alphaPending=new Map([[symbol+':TREND_PULLBACK',{raw:structuredClone(f.op)}]]);
      Object.assign(f.e,{strategies,universe:new Map([[symbol,{eligible:true,spreadPct:.01,funding:0,quoteVolume:1e9,liquidityProxy:1e9}]]),validateOpportunity:Engine.prototype.validateOpportunity});
      f.market.features=()=>x.f;f.e.entryAdmissions.get(id).policy=x.p;Object.assign(f.plan,{notional:2*f.op.entryReference,margin:2*f.op.entryReference/5,riskUsd:2*Math.abs(f.op.entryReference-f.op.stopPrice)});
      return {...f,features:x.f,sign:direction==='LONG'?1:-1,policy:x.p};
    }
    for(const direction of ['LONG','SHORT']){
      test(`BTW regression ${direction}: local setup passes, current extension at dispatch produces ZERO POST with durable evidence`,async t=>{
        const f=pullbackFixture(t,direction);
        assert.equal(f.e.validateOpportunity(f.op,f.policy,'LIVE').valid,true,'initial admission passes all real gates');
        f.transportMutate(()=>{f.features['5m'].close=f.features['5m'].ema20+f.sign*f.features['5m'].atr*1.81;});
        await assert.rejects(f.open(),{postNotSent:true,admissionReason:'REJECTED_SETUP_NO_LONGER_VALID'});
        assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.orders[0].filledQuantity,0);
        assert.equal(f.positions[0].status,'ENTRY_FAILED');assert.equal(f.positions[0].remainingQuantity,0);assert.equal(f.positions[0].margin,0);
        assert.ok(f.positions[0].thesis.entryAdmissionEvidence.stopNoise.distance>0);
        assert.ok(f.events.some(([type,,,data])=>type==='ENTRY_ADMISSION_REJECTED'&&data.reason==='REJECTED_SETUP_NO_LONGER_VALID'&&data.postSent===false));
      });
      test(`TP ${direction}: fresh current-price gate preserves canonical downsize and net economics`,async t=>{
        const f=pullbackFixture(t,direction);f.transportMutate(()=>{f.plan.quantity=1.98;});
        await f.open();assert.equal(f.posts.length,1);assert.equal(f.posts[0].query.get('quantity'),'1.98');
        assert.equal(f.positions[0].thesis.finalQuantity.reasonCode,'FINAL_QUANTITY_DOWNSIZED');
        assert.ok(f.positions[0].thesis.economicViability.netOutcomes.netGainLossRatio>=1.2);
        assert.equal(service('strategy-conditions').stopNoise(f.op,f.features,f.policy).valid,true);
      });
      test(`TP ${direction}: stale 15m context keeps the existing stale rejection before distance`,t=>{
        const f=pullbackFixture(t,direction);f.features['5m'].close=2+f.sign*.028;
        f.frames.set(f.op.symbol,'15m');
        const result=f.e.validateOpportunity(f.op,f.policy,'LIVE');
        assert.equal(result.valid,false);assert.equal(result.status,'REJECTED_STALE');
      });
    }
    test('CRITICAL: initial freshness -> async preparation -> symbol stale before HTTP -> ZERO POST, NOT_SENT and no close',async t=>{
      const f=fixture(t);assert.equal(f.market.fresh('ACEUSDT'),true);
      f.mutate(()=>f.fresh.set('ACEUSDT',Date.now()-66844));
      await assert.rejects(f.open(),{code:'REJECTED_ENTRY_ADMISSION',admissionReason:'MARKET_NOT_FRESH',postNotSent:true});
      assert.equal(f.posts.length,0);assert.equal(f.orders.length,1);assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.orders[0].filledQuantity,0);
      assert.equal(f.positions[0].status,'ENTRY_FAILED');assert.equal(f.positions[0].remainingQuantity,0);assert.equal(f.positions[0].margin,0);
      assert.equal(f.positions[0].thesis.executionState.reconciliationPending,false);assert.equal(f.execution.lock,false);
      assert.equal(f.lookup.length,2,'only pre-POST identity reads, no ambiguous lookup or flatten after abort');
      assert.ok(f.events.some(([type,,,data])=>type==='ENTRY_ADMISSION_REJECTED'&&data.postSent===false));
      const reads=f.lookup.length;
      await assert.rejects(f.execution.order(f.positions[0],'ENTRY',{type:'MARKET',side:'BUY',quantity:'2'}),{code:'ORDER_UNCERTAIN'});
      assert.equal(f.posts.length,0,'same persisted intent cannot be resubmitted');assert.equal(f.lookup.length,reads+1);
    });
    test('fresh symbol executes with another isolated stale, preserving client ID, signature and exact order ID',async t=>{
      const f=fixture(t);f.fresh.set('BTCUSDT',Date.now()-66844);
      const p=await f.open();assert.equal(f.posts.length,1);assert.equal(p.status,'OPEN_PROTECTED');
      const {query,options,url}=f.posts[0];assert.equal(options.method,'POST');assert.equal(options.headers['X-MBX-APIKEY'],'offline-key');
      assert.equal(query.get('newClientOrderId'),f.orders[0].clientOrderId);assert.equal(query.get('newOrderRespType'),'RESULT');assert.match(url,/^https:\/\/fapi.binance.com\/fapi\/v1\/order\?/);
      const signature=query.get('signature');query.delete('signature');assert.equal(signature,crypto.createHmac('sha256','offline-secret').update(query.toString()).digest('hex'));
      assert.equal(f.orders[0].exchangeOrderId,'9007199254740993');
    });
    test('CRITICAL: freshness lost during DNS/TLS after initial dispatch admission causes ZERO HTTP POST',async t=>{
      const f=fixture(t);f.transportMutate(()=>f.fresh.set('ACEUSDT',Date.now()-66844));
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'MARKET_NOT_FRESH'});
      assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.positions[0].status,'ENTRY_FAILED');
    });
    for(const direction of ['LONG','SHORT'])test(`final liquidity economic deterioration ${direction}: ZERO POST, no exposure and costs persisted`,async t=>{
      const f=fixture(t),sign=direction==='LONG'?1:-1;
      Object.assign(f.op,{direction,entryReference:100,stopPrice:100-sign*2,targetCandidates:[100+sign*4],executionLiquidity:{accepted:true,at:Date.now(),expectedPrice:100,worstPrice:100,maxSlippagePct:1,source:'PUBLIC_DEPTH_20',quantity:2}});
      f.mutate(()=>{f.op.executionLiquidity.expectedPrice=100+sign*.6;});
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'NET_RISK_REWARD_INSUFFICIENT'});
      assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.positions[0].status,'ENTRY_FAILED');assert.equal(f.positions[0].remainingQuantity,0);
      assert.ok(f.positions[0].thesis.economicViability.netOutcomes.netGainLossRatio<1.3);
    });
    for(const direction of ['LONG','SHORT'])test(`local slope ${direction} changes after preparation: ZERO POST with gate reason`,async t=>{
      const f=fixture(t),sign=direction==='LONG'?1:-1;let slope=sign;
      f.e.validateOpportunity=()=>slope*sign>0?{valid:true}:{valid:false,status:'REJECTED_SETUP_NO_LONGER_VALID',reason:'PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED'};
      f.transportMutate(()=>{slope=-sign;});
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'PULLBACK_LOCAL_MOMENTUM_NOT_ALIGNED'});assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');
    });
    test('guarded HTTPS error after request.end remains ambiguous and resolves the original intent with exactly one POST',async t=>{
      const f=fixture(t);f.postFail(Object.assign(Error('response lost'),{code:'ECONNRESET'}));let reads=0;
      f.b.orderByClientId=async(_,id)=>++reads<=2?null:{symbol:'ACEUSDT',orderId:'123',clientOrderId:id,status:'FILLED',executedQty:'2',avgPrice:'2'};
      f.b.lookupWait=async()=>{};const p=await f.open();assert.equal(p.status,'OPEN_PROTECTED');
      assert.equal(f.posts.length,1);assert.equal(reads,3);assert.equal(f.orders[0].status,'FILLED');assert.equal(f.orders[0].exchangeOrderId,'123');
    });
    test('technically RUNNING with durable DAILY_LOSS fails real Risk admission and sends ZERO ENTRY POST',async t=>{
      const f=fixture(t),risk={state:'RISK_LOCKED',riskBasis:100,riskLockReason:'DAILY_LOSS',reason:'Límite diario alcanzado.'};
      f.op.localSetup.strategyRevision=f.bot.policy.strategyRevision;
      f.e.lastRecoveryAt=new Date();
      f.e.portfolio.state=async()=>risk;
      f.e.portfolio.plan=service('portfolio').PortfolioRiskEngine.prototype.plan;
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'RISK_LOCKED'});
      assert.equal(f.bot.state,'RUNNING');assert.equal(f.posts.length,0);
      assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.positions[0].remainingQuantity,0);
      assert.equal(risk.state,'RISK_LOCKED');assert.equal(risk.riskLockReason,'DAILY_LOSS');
    });
    const blockers={
      'global quorum lost':f=>{f.fresh.set('BTCUSDT',Date.now()-66844);f.fresh.set('ETHUSDT',Date.now()-66844);},
      'engine DEGRADED':f=>{f.bot.state='DEGRADED';f.e.entryAdmissionEpoch++;},
      'queued degradation before its DB update':f=>{f.e.transitionState=async()=>{};void f.e.setState('DEGRADED','test');},
      'opportunity expired':f=>f.op.validUntil=Date.now()-1,
      'opportunity invalidated':f=>f.op.lifecycleTerminal=true,
      'symbol recovered with a different token':f=>f.revisions.set('ACEUSDT',2),
      'REST 15m context expired':f=>f.frames.set('ACEUSDT','15m'),
      'reconciliation blocker appeared':f=>f.e.lastMismatchEventAt=new Date(),
      'reconciliation started':f=>f.e.liveReconciliationPromise=Promise.resolve(),
      'risk admission rejected':f=>f.risk(false),
      'execution ownership revision changed':f=>f.execution.revision++,
      'DB ownership lost':f=>cfg.databaseLeaseReady=false,
      'close-all admission revoked':f=>f.execution.entriesPausedByCloseAll=true,
      'liquidity expired':f=>f.op.executionLiquidity.at=Date.now()-60001,
      'liquidity timestamp invalid':f=>f.op.executionLiquidity.at=NaN,
      'provisional ownership lost':f=>f.positions[0].managedByBot=false,
      'intent invalidated':f=>f.orders[0].status='CANCELED',
      'unresolved foreign intent':f=>f.orders.push({kind:'ENTRY',status:'SUBMITTING',clientOrderId:'other'}),
    };
    for(const [name,mutate] of Object.entries(blockers))test(`final dispatch blocks ${name} after preparation with ZERO POST`,async t=>{
      const f=fixture(t);f.mutate(()=>mutate(f));try{await assert.rejects(f.open(),error=>error.postNotSent===true);assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');}
      finally{cfg.databaseLeaseReady=true;}
    });
    test('stale arising in the last asynchronous lease verification still produces ZERO POST',async t=>{
      const f=fixture(t);let checks=0;
      cfg.verifyDatabaseLease=async()=>{await Promise.resolve();if(++checks===2)f.fresh.set('ACEUSDT',Date.now()-60001);return true;};
      try{await assert.rejects(f.open(),{postNotSent:true,admissionReason:'MARKET_NOT_FRESH'});assert.equal(f.posts.length,0);assert.equal(checks,2);}
      finally{delete cfg.verifyDatabaseLease;}
    });
    test('terminal persisted decision and invalid ownership are rejected before POST without inventing ambiguity',async t=>{
      const f=fixture(t);f.op.dbId=42;f.persist(row({id:42,status:'EXECUTED'}));
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'DECISION_NOT_CURRENT'});assert.equal(f.posts.length,0);
    });
    test('persisted Decision must reference the same current instance and expiry at the final gate',async t=>{
      const f=fixture(t);f.op.dbId=42;f.persist(row({id:42,status:'READY',validUntil:f.op.validUntil,decisionHistory:{activeInstance:'replaced-instance'}}));
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'DECISION_NOT_CURRENT'});assert.equal(f.posts.length,0);
    });
    test('matching persisted Decision instance retains healthy admission',async t=>{
      const f=fixture(t);f.op.dbId=42;f.persist(row({id:42,status:'READY',validUntil:f.op.validUntil,decisionHistory:{activeInstance:f.op.id}}));
      await f.open();assert.equal(f.posts.length,1);
    });
    test('an absent final verifier fails closed with ZERO POST',async t=>{
      const f=fixture(t);delete f.b.entryAdmission;await assert.rejects(f.open(),{postNotSent:true,code:'REJECTED_ENTRY_ADMISSION'});assert.equal(f.posts.length,0);
    });
    for(const direction of ['LONG','SHORT'])test(`canonical final quantity ${direction}: 100 prepared steps -> 99 before dispatch, persisted then signed`,async t=>{
      const f=fixture(t);f.op.direction=direction;
      if(direction==='SHORT'){f.op.stopPrice=2.1;f.op.targetCandidates=[1.8];}
      f.transportMutate(()=>{f.plan.quantity=1.98;});
      await f.open();assert.equal(f.posts.length,1);assert.equal(f.posts[0].query.get('quantity'),'1.98');
      const trace=f.positions[0].thesis.finalQuantity;
      assert.equal(trace.preparedQuantitySteps,'100');assert.equal(trace.finalAuthorizedQuantitySteps,'99');
      assert.equal(trace.reasonCode,'FINAL_QUANTITY_DOWNSIZED');assert.equal(f.orders[0].quantity,1.98);
    });
    test('equivalent floating representations share 100 steps; an increased final plan never increases POST',async t=>{
      const f=fixture(t);f.plan.quantity=2.0000000000000004;
      f.transportMutate(()=>{f.plan.quantity=2.2;});
      await f.open();assert.equal(f.posts[0].query.get('quantity'),'2.00');
      assert.equal(f.positions[0].thesis.finalQuantity.finalAuthorizedQuantitySteps,'100');
    });
    for(const reason of ['INSUFFICIENT_MEANINGFUL_RISK','EXCHANGE_FILTER'])test(`downsize fails ${reason}: ZERO POST and specific reason`,async t=>{
      const f=fixture(t);f.e.portfolio.validatePostFill=({quantity})=>({accepted:quantity>=2,violations:[reason]});
      f.transportMutate(()=>{f.plan.quantity=1.4;});
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:reason});assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');
    });
    test('downsizing still rechecks net economics and rejects insufficient net gain/loss with ZERO POST',async t=>{
      const f=fixture(t);f.transportMutate(()=>{f.plan.quantity=1.98;f.op.executionLiquidity.expectedPrice=2.03;});
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'NET_RISK_REWARD_INSUFFICIENT'});assert.equal(f.posts.length,0);
    });
    test('a further downsize during durable handoff is persisted again before releasing one POST',async t=>{
      const f=fixture(t);let persisted=false,quantity=2;
      f.e.portfolio.plan=()=>({...f.plan,quantity});
      f.transportMutate(()=>{quantity=1.98;const update=f.positions[0].update.bind(f.positions[0]);
        f.positions[0].update=async values=>{const result=await update(values);if(!persisted){persisted=true;quantity=1.96;}return result;};});
      await f.open();assert.equal(f.posts.length,1);assert.equal(f.orders[0].quantity,1.96);assert.equal(f.posts[0].query.get('quantity'),'1.96');
    });
    test('downsize preserves original identity after an ambiguous POST and never retries it',async t=>{
      const f=fixture(t);f.transportMutate(()=>{f.plan.quantity=1.98;});f.postFail(Object.assign(Error('response lost'),{code:'ECONNRESET'}));
      let reads=0;f.b.orderByClientId=async(_,id)=>++reads<=2?null:{symbol:'ACEUSDT',orderId:'123',clientOrderId:id,status:'FILLED',executedQty:'1.98',avgPrice:'2'};
      f.b.lookupWait=async()=>{};await f.open();assert.equal(f.posts.length,1);assert.equal(f.orders[0].quantity,1.98);
      assert.equal(f.posts[0].query.get('newClientOrderId'),f.orders[0].clientOrderId);
      f.b.orderByClientId=async()=>null;
      await assert.rejects(f.execution.order(f.positions[0],'ENTRY',{type:'MARKET',side:'BUY',quantity:'1.98'}),{code:'ORDER_UNCERTAIN'});
      assert.equal(f.posts.length,1);
    });
    test('lot units normalize representation drift but reject genuinely fractional lots',()=>{
      const {lotQuantity}=service('live-orders');
      assert.equal(lotQuantity(2.3000000000000003,'0.1').steps,23n);
      assert.equal(lotQuantity(2.2999999999999998,'0.1').steps,23n);
      assert.equal(lotQuantity(.00000003,'0.00000001').steps,3n);
      assert.throws(()=>lotQuantity(2.39,'0.1'),{code:'EXCHANGE_FILTER'});
    });
    for(const failure of ['INSUFFICIENT_MEANINGFUL_RISK','EXCHANGE_FILTER'])test(`actual PortfolioRisk validates canonical downsize: ${failure} means ZERO POST`,async t=>{
      const f=fixture(t),risk=new (service('portfolio').PortfolioRiskEngine)(),admission=f.e.entryAdmissions.get(f.op.id);
      admission.policy={...({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).factoryPolicy(),maxLeverage:5};
      admission.exchange.filters=[{filterType:'MARKET_LOT_SIZE',stepSize:'0.02',minQty:'0.02',maxQty:'1000'},
        {filterType:'MIN_NOTIONAL',notional:failure==='EXCHANGE_FILTER'?'5.95':'1'}];
      f.e.portfolio.state=async()=>({state:'NORMAL',riskBasis:100,capital:100,freeCapital:100,botEquity:100,accountEquity:100,
        usedMargin:0,openRisk:0,longRisk:0,shortRisk:0,strategyRisk:{}});
      f.e.portfolio.validatePostFill=risk.validatePostFill.bind(risk);
      if(failure==='INSUFFICIENT_MEANINGFUL_RISK')f.plan.sizing={requestedRiskUsd:1};
      else Object.assign(f.op,{entryReference:3,stopPrice:2.9,targetCandidates:[3.2],executionLiquidity:{...f.op.executionLiquidity,worstPrice:3}});
      f.transportMutate(()=>{f.plan.quantity=failure==='EXCHANGE_FILTER'?1.98:1.4;});
      await assert.rejects(f.open(),{admissionReason:failure,postNotSent:true});
      assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');assert.equal(f.positions[0].remainingQuantity,0);
      assert.equal(f.positions[0].thesis.finalQuantity.rejectionReason,failure);
    });
    test('quantity changing on every checkpoint stops safely after four pre-POST checks, never an order retry',async t=>{
      const f=fixture(t);let quantity=2,checkpoints=0;
      f.e.portfolio.plan=()=>({...f.plan,quantity});
      f.transportMutate(()=>{const update=f.positions[0].update.bind(f.positions[0]);
        f.positions[0].update=async values=>{const result=await update(values);if(values.quantity>0&&values.thesis?.finalQuantity?.finalAuthorizedQuantity!=null){checkpoints++;quantity=Number((quantity-.02).toFixed(2));}return result;};});
      await assert.rejects(f.open(),{postNotSent:true,admissionReason:'FINAL_QUANTITY_UNSTABLE'});
      assert.equal(checkpoints,4);assert.equal(f.posts.length,0);assert.equal(f.orders[0].status,'NOT_SENT');
    });
  },
  "execution": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service,resetModels,row,noNetwork}=require('./helpers');
    const Execution=service('execution');
    const Engine=service('engine');
    const {mergePolicy}=({...service('policy'),mergePolicy:require('./helpers').currentPolicy});
    const events={async add(){}},telegram={async send(){}};
    const CloseAll=service('close-all'),{Op}=require('sequelize');
    const closeRequest={requestId:'11111111-1111-4111-8111-111111111111',mode:'PAPER',settlementAsset:'USDT'};
    function closeFixture(positions,mode='PAPER',onClose=null){
     const bot=row.configuration({policy:require('./helpers').currentPolicy(),mode,settlementAsset:'USDT',state:'RUNNING'}),jobs=[],calls=[],queries=[];
     const execution=new Execution(noNetwork,events,telegram);
     resetModels({sequelize:{json:key=>key,where:(key,value)=>({key,value})},Event:{
      async findOne({where}){return jobs.find(j=>j.mode===where.mode&&where[Op.and].every(c=>j.metadata[c.key.split('.').at(-1)]===c.value))||null;},
      async create(values){
       const job=row({id:jobs.length+1,...values}),stored=structuredClone({id:job.id,...values});jobs.push(stored);
       // Model JSON change detection, with durable reads independent of mutations.
       job.update=async next=>{const changed=JSON.stringify(job.metadata)!==JSON.stringify(next.metadata);Object.assign(job,next);if(changed)Object.assign(stored,structuredClone(next));return job;};
       return job;
      }
     },Position:{async findAll(query){queries.push(query);return positions.filter(p=>query.where.status.includes(p.status));},async findByPk(id){return positions.find(p=>p.id===id);}},Order:{async findOne(){return null;}}});
     const engine={execution,manualPositionActions:0,tickBusy:new Set(),config:async()=>bot,setState:async state=>bot.update({state}),market:{books:new Map(positions.map(p=>[p.symbol,{'5m':[{close:100}]}])),fresh:()=>true},exits:{flush:async()=>{}},positionClosed:async()=>{},reconcileLive:async()=>{}};
     const close=async(p,...args)=>{assert.equal(bot.state,'PAUSED');assert.equal(execution.entriesPausedByCloseAll,true);calls.push({id:p.id,args});if(onClose)return onClose(p,...args);await p.update({status:'CLOSED'});};
     execution.closePaper=close;execution.closeLive=close;engine.closeAll=new CloseAll(engine);
     return {bot,jobs,calls,queries,engine,service:engine.closeAll};
    }
    const closePosition=(id,values={})=>row({id,mode:'PAPER',settlementAsset:'USDT',symbol:`TEST${id}USDT`,side:'LONG',strategy:'TREND_PULLBACK',managedByBot:true,status:'OPEN_PROTECTED',remainingQuantity:1,thesis:{},...values});

    test('close-all snapshots only demonstrated own positions in active mode and settlement, and leaves entries paused',async()=>{
     const f=closeFixture([closePosition(1),closePosition(2,{managedByBot:false}),closePosition(3,{strategy:'IMPORTED'}),closePosition(4,{mode:'LIVE'}),closePosition(5,{settlementAsset:'USDC'}),closePosition(6,{managedByBot:null}),closePosition(7,{external:true})]);
     const result=await f.service.run(closeRequest);
     assert.deepEqual(f.calls.map(c=>c.id),[1]);assert.equal(result.state,'COMPLETED');assert.equal(f.bot.state,'PAUSED');assert.equal(f.queries[0].where.mode,'PAPER');assert.equal(f.queries[0].where.settlementAsset,'USDT');assert.equal(f.queries[0].where.managedByBot,true);
     assert.equal(f.engine.manualPositionActions,0);assert.equal(f.engine.execution.entriesPausedByCloseAll,false);
    });
    test('close-all blocks new entry immediately and START while draining an existing execution',async()=>{
     const positions=[closePosition(1)],f=closeFixture(positions);f.engine.execution.lock=true;
     const pending=f.service.run(closeRequest);
     assert.equal(f.service.busy,true);assert.equal(f.engine.execution.entriesPausedByCloseAll,true);
     const engine=Object.create(Engine.prototype);Object.assign(engine,{closeAll:f.service});
     await assert.rejects(engine.start(),{code:'ENGINE_BUSY'});
     await new Promise(resolve=>setTimeout(resolve,40));assert.equal(f.bot.state,'PAUSED');assert.equal(f.queries.length,0);assert.equal(f.calls.length,0);
     // An ENTRY already in flight finishes before the snapshot and is included.
     positions.push(closePosition(2));f.engine.market.books.set('TEST2USDT',{'5m':[{close:100}]});
     f.engine.execution.lock=false;
     await assert.rejects(f.engine.execution.open({localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:require('./helpers').currentPolicy().strategyRevision}}, {}, require('./helpers').currentPolicy(), 'PAPER', {}),{code:'REJECTED_ENTRY_GUARD'});
     await pending;assert.equal(f.bot.state,'PAUSED');assert.deepEqual(f.calls.map(call=>call.id),[1,2]);
    });
    test('LIVE close-all reuses actual manual MARKET reduce-only close with stable unique client identifier',async()=>{
     const p=closePosition(1,{mode:'LIVE'}),f=closeFixture([p],'LIVE');let exposed=true,orders=0;
     f.engine.execution.closeLive=Execution.prototype.closeLive;
     f.engine.execution.binance={assertTrading:async()=>{},positions:async()=>exposed?[{symbol:p.symbol,positionAmt:'1'}]:[],openOrders:async()=>[]};
     f.engine.execution.order=async(position,kind,params,unique)=>{orders++;assert.equal(position.id,1);assert.equal(kind,'CLOSE');assert.equal(params.type,'MARKET');assert.equal(params.reduceOnly,true);assert.equal(params.quantity,'1');assert.equal(unique,closeRequest.requestId);exposed=false;return {remote:{status:'FILLED'}};};
     f.engine.reconcileLive=async()=>p.update({status:'CLOSED'});
     const request={...closeRequest,mode:'LIVE',confirmLive:true};
     assert.equal((await f.service.run(request)).results[0].status,'CLOSED');
     await new CloseAll(f.engine).run(request);assert.equal(orders,1);
     const conflict=closeFixture([closePosition(8,{mode:'LIVE'})],'LIVE');conflict.engine.execution.closeLive=Execution.prototype.closeLive;
     conflict.engine.execution.binance={assertTrading:async()=>{},positions:async()=>[{symbol:'TEST8USDT',positionAmt:'2'}]};
     conflict.engine.execution.order=async()=>assert.fail('must never close external quantity');
     const blocked=await conflict.service.run(request);assert.equal(blocked.results[0].code,'LIVE_OWNERSHIP_CONFLICT');assert.equal(blocked.results[0].status,'ERROR');
    });
    test('partial close-all failure returns one result per symbol and never retries uncertain MARKET after reload or new request',async()=>{
     const positions=[closePosition(1,{mode:'LIVE'}),closePosition(2,{mode:'LIVE'}),closePosition(3,{mode:'LIVE'})];
     const f=closeFixture(positions,'LIVE',async p=>{assert.equal(f.jobs[0].metadata.results.find(r=>r.positionId===p.id).status,'RECONCILING');if(p.id===2)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});await p.update({status:'CLOSED'});});
     const request={...closeRequest,mode:'LIVE',confirmLive:true},result=await f.service.run(request);
     assert.deepEqual(result.results.map(r=>r.status),['CLOSED','RECONCILING','CLOSED']);assert.equal(result.state,'PARTIAL');assert.equal(f.bot.state,'PAUSED');
     const restored=new CloseAll(f.engine);await restored.get(request.requestId);await restored.run(request);
     await restored.run({...request,requestId:'22222222-2222-4222-8222-222222222222'});assert.deepEqual(f.calls.map(c=>c.id),[1,2,3]);
     await positions[1].update({status:'CLOSED'});const reconciled=await restored.get(request.requestId);
     assert.equal(reconciled.state,'COMPLETED');assert.deepEqual(reconciled.results.map(r=>r.status),['CLOSED','CLOSED','CLOSED']);assert.deepEqual(f.calls.map(c=>c.id),[1,2,3]);
    });
    test('interrupted durable close-all claim and prior CLOSE intent require reconciliation, never a new MARKET',async()=>{
     const p=closePosition(1,{mode:'LIVE',thesis:{closeAllAttempt:{state:'ATTEMPTING',requestId:closeRequest.requestId}}}),f=closeFixture([p,closePosition(2,{mode:'LIVE'})],'LIVE');
     resetModels({sequelize:{json:key=>key,where:(key,value)=>({key,value})},Event:{findOne:async()=>null,create:async v=>row(v)},Position:{findAll:async()=>[p,closePosition(2,{mode:'LIVE'})],findByPk:async id=>id===1?p:closePosition(2,{mode:'LIVE'})},Order:{findOne:async()=>({status:'SUBMITTING'})}});
     const result=await f.service.run({...closeRequest,mode:'LIVE',confirmLive:true});assert.deepEqual(result.results.map(r=>r.status),['RECONCILING','RECONCILING']);assert.equal(f.calls.length,0);
    });
    test('concurrent duplicate request shares the same operation and a different request cannot interfere',async()=>{
     const f=closeFixture([closePosition(1)]),first=f.service.run(closeRequest);
     assert.equal(f.service.run(closeRequest),first);assert.throws(()=>f.service.run({...closeRequest,requestId:'22222222-2222-4222-8222-222222222222'}),{code:'CLOSE_ALL_BUSY'});
     await first;assert.equal(f.calls.length,1);await f.service.run(closeRequest);assert.equal(f.calls.length,1);
    });
    test('empty snapshot closes nothing; wrong context and unconfirmed LIVE fail before pause or any close',async()=>{
     const f=closeFixture([]);assert.deepEqual((await f.service.run(closeRequest)).results,[]);assert.equal(f.calls.length,0);
     const live=closeFixture([closePosition(1,{mode:'LIVE'})],'LIVE');
     await assert.rejects(live.service.run(closeRequest),{code:'CONTEXT_CHANGED'});
     await assert.rejects(live.service.run({...closeRequest,mode:'LIVE'}),{code:'LIVE_CONFIRMATION_REQUIRED'});
     await assert.rejects(live.service.run({...closeRequest,mode:'LIVE',settlementAsset:'USDC',confirmLive:true}),{code:'CONTEXT_CHANGED'});
     assert.equal(live.calls.length,0);assert.equal(live.bot.state,'RUNNING');
    });
    test('decision guard is acquired before config await',async()=>{
      const engine=Object.create(Engine.prototype);let release,calls=0;
      engine.config=()=>{calls++;return new Promise(resolve=>{release=resolve;});};engine.decisionBusy=false;engine.market={lock:false};
      const first=engine.decide();await assert.rejects(engine.decide({symbol:'SECOND'}),{code:'DECISION_BUSY'});
      assert.equal(calls,1);release({state:'STOPPED'});await first;assert.equal(engine.decisionBusy,false);
    });
    test('concurrent entry paths cannot exceed configured max positions',async()=>{
      const positions=[];let release;
      const gate=new Promise(resolve=>{release=resolve;});
      resetModels({Position:{async count({where}){await gate;return positions.filter(p=>!where.symbol || where.symbol===p.symbol).length;},async create(values){const p=row({id:positions.length+1,...values});positions.push(p);return p;}},Configuration:{async findOne(){return {paperGeneration:1};}}});
      const execution=new Execution(noNetwork,events,telegram);
      execution.openPaper=async p=>p.update({status:'OPEN_PROTECTED'});
      const policy=mergePolicy({maxOpenPositions:1}),op={strategy:'BREAKOUT',localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision},symbol:'FIRSTUSDT',settlementAsset:'USDT',direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104],referenceTarget:104,exitTargetConstraint:{price:104,knownAt:0,observedAt:Date.now()},funding:0},plan={quantity:1,notional:100,margin:100,leverage:1,riskUsd:2};
      const first=execution.open(op,plan,policy,'PAPER',{tick:'0.00000001',step:'0.001'});
      await assert.rejects(execution.open({localSetup:{model:require('../src/services/scalping').MODEL},...op,symbol:'SECONDUSDT'},plan,policy,'PAPER',{}),{code:'EXECUTION_LOCKED'});
      release();await first;assert.equal(positions.length,1);
      await assert.rejects(execution.open({localSetup:{model:require('../src/services/scalping').MODEL},...op,symbol:'SECONDUSDT'},plan,policy,'PAPER',{}),{code:'REJECTED_MAX_POSITIONS'});
    });
    test('same episode concurrent and replayed entry cannot create two positions in PAPER or LIVE',async()=>{
      for(const mode of ['PAPER','LIVE']){
        const positions=[];let release,entries=0;
        const gate=new Promise(resolve=>{release=resolve;});
        resetModels({Order:{findAll:async()=>[]},Configuration:{findOne:async()=>({paperGeneration:1})},Position:{
          count:async({where})=>{await gate;return positions.filter(p=>p.mode===where.mode&&(!where.symbol||p.symbol===where.symbol)&&(!where.status||where.status.includes(p.status))).length;},
          create:async values=>{const p=row({id:positions.length+1,...values});positions.push(p);return p;},
        }});
        const execution=new Execution(noNetwork,events,telegram),policy=mergePolicy({maxOpenPositions:3});
        // Exercise actual admission/serialization with an offline fill boundary.
        execution.openPaper=execution.openLive=async p=>{entries++;await p.update({status:'OPEN_PROTECTED'});};
        const op={localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision},id:'episode-signal-A',dbId:1,symbol:'1000SHIBUSDT',strategy:'BREAKOUT',settlementAsset:'USDT',direction:'SHORT',
          entryReference:.005429,stopPrice:.00545,targetCandidates:[.00537],referenceTarget:.00537,exitTargetConstraint:{price:.00537,knownAt:0,observedAt:Date.now()},funding:0,quoteVolume:1e9};
        const plan={quantity:1000,notional:5.429,margin:5.429,leverage:1,riskUsd:.021};
        const first=execution.open(op,plan,policy,mode,{tick:'0.00000001',step:'0.001'});
        await assert.rejects(execution.open({localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision},...op,id:'episode-signal-B'},plan,policy,mode,{}),{code:'EXECUTION_LOCKED'});
        release();await first;
        await assert.rejects(execution.open({localSetup:{model:require('../src/services/scalping').MODEL,strategyRevision:policy.strategyRevision},...op,id:'episode-signal-C'},plan,policy,mode,{}),{code:'REJECTED_EXPOSURE'});
        assert.equal(positions.length,1);assert.equal(entries,1);
      }
    });
    test('PAPER balance is read under transaction lock, inside accounting queue',async()=>{
      let balance=1000,lockedReads=0,id=0;const orders=[],positions=[];
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne(options){assert.equal(options.lock,'UPDATE');lockedReads++;return {mode:'PAPER',state:'RUNNING',paperBalance:balance,async update(next){balance=next.paperBalance;}};}},
        Position:{findByPk:async id=>positions.find(p=>p.id===id)},Order:{create:async v=>{const o=row({id:++id,...v});orders.push(o);return o;},findOne:async({where})=>orders.find(o=>o.clientOrderId===where.clientOrderId)},Fill:{async create(){}}});
      const execution=new Execution(noNetwork,events,telegram),policy=mergePolicy({paperFeePct:.04,paperSlippagePct:0,paperAdaptiveSlippageMaxPct:0}),plan={quantity:1,leverage:1},op={strategy:'BREAKOUT',localSetup:{model:require('../src/services/scalping').MODEL},direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104],referenceTarget:104,exitTargetConstraint:{price:104,knownAt:0,observedAt:Date.now()}};
      execution.entryAdmission=async()=>Object.assign(()=>({}),{prepare:async()=>{}});
      for(const id of [1,2])positions.push(row({id,managedByBot:true,status:'PENDING_ENTRY',symbol:'TEST'+id,settlementAsset:'USDT',thesis:{}}));
      await Promise.all(positions.map(p=>execution.openPaper(p,op,plan,policy)));
      assert.equal(lockedReads,2);assert.ok(Math.abs(balance-999.92)<1e-9);
    });
    test('an uncertain persisted order is never POSTed again',async()=>{
      let sends=0;
      resetModels({Order:{async findOrCreate(){return [row({id:1}),false];}}});
      const execution=new Execution({async orderByClientId(){return null;},async submit(){sends++;}},events,telegram);
      await assert.rejects(execution.order({id:7,symbol:'TESTUSDT',quantity:1},'ENTRY',{side:'BUY',quantity:1}),{code:'ORDER_UNCERTAIN'});assert.equal(sends,0);
    });
    test('confirmed order can be recovered repeatedly with the same client id',async()=>{
      const ids=[];let sends=0;
      resetModels({Order:{async findOrCreate(){return [row({id:1}),false];}}});
      const remote={orderId:1,status:'FILLED',executedQty:1,avgPrice:100},execution=new Execution({async orderByClientId(symbol,id){ids.push(id);return remote;},async poll(){return remote;},async submit(){sends++;}},events,telegram);
      for(let i=0;i<2;i++)await execution.order({id:7,symbol:'TESTUSDT',quantity:1},'ENTRY',{side:'BUY',quantity:1});
      assert.equal(sends,0);assert.deepEqual(ids,['BOTV3_7_ENTRY','BOTV3_7_ENTRY']);
    });
    test('ownership guard rejects external PAPER close before persistence',async()=>{
      resetModels();const execution=new Execution(noNetwork,events,telegram);
      await assert.rejects(execution.closePaper({id:4,mode:'PAPER',managedByBot:false,strategy:'IMPORTED'},100),{code:'IMPORTED_READ_ONLY'});
    });
    test('STOP received before PAPER fill prevents all financial mutations',async()=>{
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{async findOne(){return {mode:'PAPER',state:'STOPPED'};}},Order:{create:async values=>row(values)}});
      const execution=new Execution(noNetwork,events,telegram);execution.entryAdmission=async()=>Object.assign(()=>({}),{prepare:async()=>{}});
      await assert.rejects(execution.openPaper(row({id:1,symbol:'TEST',thesis:{}}),{direction:'LONG',entryReference:100,stopPrice:98,targetCandidates:[104]},{quantity:1,leverage:1},mergePolicy()),{code:'REJECTED_ENTRY_ADMISSION',postNotSent:true,admissionReason:'ENGINE_OR_CONFIGURATION_CHANGED'});
    });
    test('a queued PAPER mutation is rejected if database ownership is lost',async()=>{
      const config=require('../src/config');let release,transactions=0;
      const gate=new Promise(resolve=>{release=resolve;});
      resetModels({sequelize:{transaction:async work=>{transactions++;return work({LOCK:{UPDATE:'UPDATE'}});}}});
      const execution=new Execution(noNetwork,events,telegram);execution.paperAccountingQueue=gate;
      config.databaseLeaseReady=true;
      const queued=execution.paperTransaction(async()=>assert.fail('must not mutate after lease loss'));
      config.databaseLeaseReady=false;release();
      try {await assert.rejects(queued,{code:'DATABASE_LEASE_LOST'});assert.equal(transactions,0);}
      finally {config.databaseLeaseReady=true;}
    });

  },
  "live-order-resolution": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {service,resetModels,row}=require('./helpers');
    const Binance=service('binance');
    const Engine=service('engine');
    const Execution=service('execution');
    const {exchangeQuantity}=service('portfolio');
    const {resolveEntry}=service('order-resolution');

    const base={remote:null,localStatus:'SUBMITTING',binanceCode:null,allOrders:[],allTrades:[],openOwnedOrders:[],flat:true,ageMs:30000,attempts:1};
    const state=change=>resolveEntry({...base,...change}).state;

    test('LITUSDT step 0.1 serializes the incident quantity as 2.3, never a floating-point tail',()=>{
      assert.equal(exchangeQuantity(2.3000000000000003,'0.1'),2.3);
      assert.equal(String(exchangeQuantity(2.3000000000000003,'0.1')),'2.3');
      assert.equal(exchangeQuantity(2.39,'0.1'),2.3);
    });

    test('flat current position alone never proves the history of a missing order',()=>{
      assert.equal(state({ageMs:30000}),'ORDER_NOT_FOUND_PENDING');
      assert.equal(state({ageMs:180000,attempts:6}),'ORDER_NOT_FOUND_PENDING');
      assert.equal(state({ageMs:600000,attempts:20}),'MANUAL_REVIEW_REQUIRED');
      assert.equal(state({flat:false}),'EXPOSURE_PRESENT');
    });

    test('later lookup resolves a timeout as FILLED, NEW, CANCELED or REJECTED without another POST',()=>{
      assert.equal(state({remote:{status:'FILLED',executedQty:'2.3'}}),'FILL_REQUIRES_TRADES');
      assert.equal(state({remote:{status:'NEW',executedQty:'0'}}),'ORDER_ACTIVE_OR_UNKNOWN');
      for(const status of ['CANCELED','REJECTED','EXPIRED'])assert.equal(state({remote:{status,executedQty:'0'}}),'NO_FILL_CONFIRMED');
      assert.equal(state({remote:{status:'PARTIALLY_FILLED',executedQty:'0.5'}}),'FILL_REQUIRES_TRADES');
    });

    test('no-fill from a missing order needs explicit -1111 rejection, two audits and complete flat history',()=>{
      const evidence={localStatus:'REJECTED',binanceCode:-1111,ageMs:61000,attempts:2};
      assert.equal(state(evidence),'NO_FILL_CONFIRMED');
      assert.equal(state({...evidence,attempts:1}),'ORDER_NOT_FOUND_PENDING');
      assert.equal(state({...evidence,ageMs:10000}),'ORDER_NOT_FOUND_PENDING');
      assert.equal(state({...evidence,allTrades:[{id:99}]}),'HISTORY_INCOMPLETE');
      assert.equal(state({...evidence,allOrders:new Array(1000)}),'HISTORY_INCOMPLETE');
      assert.equal(state({...evidence,openOwnedOrders:[{clientOrderId:'BOTV3_1_ENTRY'}]}),'HISTORY_INCOMPLETE');
    });

    test('terminal remote order with contradictory trade evidence remains unresolved',()=>{
      assert.equal(state({remote:{status:'CANCELED',executedQty:'0'},allTrades:[{id:7}]}),'ORDER_ACTIVE_OR_UNKNOWN');
    });

    function transport({postResult,lookups=[]}={}){
      const events=[],posts=[];let reads=0;
      resetModels({Order:{findOne:async()=>({id:1,status:'SUBMITTING'})}});
      const b=new Binance({}, {add:async(...args)=>events.push(args)});
      b.assertTrading=async()=>{};b.assertPositionExposure=async()=>{};b.qQty=async()=> '2.3';
      b.orderByClientId=async()=>lookups[reads++]||null;
      b.get=async()=>({futuresOrder:async params=>{posts.push(params);if(postResult instanceof Error)throw postResult;return postResult;}});
      b.writeKeys={apiKey:'offline-key',apiSecret:'offline-secret'};b.signedTime=async()=>Date.now();b.entryAdmission=async()=>()=>{};
      b.dispatchEntry=(query,_,check)=>{check();posts.push(Object.fromEntries(query));return postResult instanceof Error?Promise.reject(postResult):Promise.resolve(postResult);};
      return {b,events,posts,params:{symbol:'LITUSDT',type:'MARKET',side:'SELL',quantity:'2.3000000000000003',newClientOrderId:'BOTV3_1_ENTRY'},context:{id:1,mode:'LIVE',symbol:'LITUSDT',managedByBot:true}};
    }

    test('normal POST is sent once with canonical quantity and confirmed FILLED response',async()=>{
      const f=transport({postResult:{symbol:'LITUSDT',orderId:123,clientOrderId:'BOTV3_1_ENTRY',status:'FILLED',executedQty:'2.3',avgPrice:'3.95'}});
      const result=await f.b.submit(f.params,f.context);assert.equal(result.status,'FILLED');assert.equal(f.posts.length,1);assert.equal(f.posts[0].quantity,'2.3');
      assert.equal(f.events[0][3].quantity,'2.3');assert.equal(f.events.at(-1)[3].responseStatus,'FILLED');
    });

    test('timeout followed by lookup FILLED returns the original order after one POST',async()=>{
      const found={orderId:'123',clientOrderId:'BOTV3_1_ENTRY',status:'FILLED',executedQty:'2.3'};
      const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'}),lookups:[null,found]});
      const result=await f.b.submit(f.params,f.context);assert.equal(result.orderId,'123');assert.equal(f.posts.length,1);
    });

    test('timeout followed by lookup NEW preserves the accepted order without a second POST',async()=>{
      const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'}),lookups:[null,{orderId:'124',clientOrderId:'BOTV3_1_ENTRY',status:'NEW',executedQty:'0'}]});
      const result=await f.b.submit(f.params,f.context);assert.equal(result.status,'NEW');assert.equal(f.posts.length,1);
    });

    test('Binance -1111 is retained as definitive rejection with no order ID and no duplicate POST',async()=>{
      const f=transport({postResult:Object.assign(Error('Precision is over maximum'),{code:-1111})});
      await assert.rejects(f.b.submit(f.params,f.context),{code:'BINANCE_ORDER_REJECTED',binanceCode:-1111});
      assert.equal(f.posts.length,1);assert.equal(f.events.at(-1)[3].errorCode,'-1111');assert.equal(f.events.at(-1)[3].responseStatus,'REJECTED');
    });

    test('unknown timeout remains uncertain without inventing a rejection or resending ENTRY',async()=>{
      const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'})});
      await assert.rejects(f.b.submit(f.params,f.context),{code:'ORDER_UNCERTAIN'});
      assert.equal(f.posts.length,1);
    });

    test('failed post-timeout lookups retain original POST uncertainty and never resend',async()=>{
      const f=transport({postResult:Object.assign(Error('timeout'),{code:'ETIMEDOUT'})});let reads=0;
      f.b.orderByClientId=async()=>{if(reads++===0)return null;throw Object.assign(Error('read connection reset'),{code:'ECONNRESET'});};
      await assert.rejects(f.b.submit(f.params,f.context),{code:'ORDER_UNCERTAIN',binanceCode:'ETIMEDOUT'});
      assert.equal(f.posts.length,1);assert.equal(reads,4);assert.equal(f.events.at(-1)[3].errorCode,'ETIMEDOUT');
    });

    test('accepted ENTRY persists Binance order ID before fill polling can time out',async()=>{
      const local=row({id:1,status:'SUBMITTING',clientOrderId:'BOTV3_1_ENTRY'});
      resetModels({Order:{findOrCreate:async()=>[local,true]}});
      let posts=0;
      const e=new Execution({orderByClientId:async()=>null,submit:async()=>{posts++;return {orderId:123,status:'NEW',executedQty:'0'};},poll:async()=>{throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});}});
      await assert.rejects(e.order({id:1,symbol:'LITUSDT',quantity:2.3},'ENTRY',{type:'MARKET',side:'SELL',quantity:'2.3'}),{code:'ORDER_UNCERTAIN'});
      assert.equal(posts,1);assert.equal(local.exchangeOrderId,'123');assert.equal(local.status,'NEW');
    });

    test('definite Binance rejection persists a terminal local intent',async()=>{
      const local=row({id:1,status:'SUBMITTING',clientOrderId:'BOTV3_1_ENTRY'});
      resetModels({Order:{findOrCreate:async()=>[local,true]}});
      const e=new Execution({orderByClientId:async()=>null,submit:async()=>{throw Object.assign(Error('precision'),{code:'BINANCE_ORDER_REJECTED'});}});
      await assert.rejects(e.order({id:1,symbol:'LITUSDT',quantity:2.3},'ENTRY',{type:'MARKET',side:'SELL',quantity:'2.3'}),{code:'BINANCE_ORDER_REJECTED'});
      assert.equal(local.status,'REJECTED');assert.equal(local.filledQuantity,0);
    });

    test('concurrent reconciliation callers share one pass so an older callback cannot overwrite a resolved state',async()=>{
      const e=Object.create(Engine.prototype);let calls=0,release;
      const gate=new Promise(resolve=>{release=resolve;});e.reconcileLiveOnce=async()=>{calls++;await gate;return 'RESOLVED';};
      const first=e.reconcileLive(),second=e.reconcileLive();assert.equal(calls,1);release();
      assert.deepEqual(await Promise.all([first,second]),['RESOLVED','RESOLVED']);assert.equal(e.liveReconciliationPromise,null);
    });

    test('backend START preflight refuses MANUAL_REVIEW_REQUIRED even when Binance is flat',async()=>{
      const cfg=require('../src/config'),old=cfg.liveEnabled;cfg.liveEnabled=true;
      try{
        resetModels({Position:{count:async()=>1,findAll:async()=>[{managedByBot:true,status:'MANUAL_REVIEW_REQUIRED'}]},Order:{findAll:async()=>[]}});
        const e=Object.create(Engine.prototype);e.config=async()=>row.configuration({mode:'LIVE'});e.execution={};e.liveReadiness=async()=>({ready:true,checks:[]});e.reconcileLive=async()=>{};
        await assert.rejects(e.livePreflight(true,{marginMode:'ISOLATED'}),{code:'LIVE_RECONCILIATION_REQUIRED'});
      }finally{cfg.liveEnabled=old;}
    });

  },
  "live-reconciliation-health": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row } = require('./helpers');
    const Engine = service('engine'), Health = service('live-reconciliation-health'), cfg = require('../src/config');

    test('health preserves concrete mismatch, retry, resolution and sanitized error codes', () => {
      const health = new Health({ retryMs: 30000 }); health.begin();
      health.finish([{ reason: 'POSITION_UNPROTECTED', positionId: 14, symbol: 'BEAMXUSDT', stopConfirmed: false }]);
      const blocked = health.snapshot(); assert.equal(blocked.blocker, 'POSITION_UNPROTECTED');
      assert.ok(Date.parse(blocked.lastAttemptAt)); assert.ok(Date.parse(blocked.retryAt));
      health.begin(); health.fail(Object.assign(Error('secret=private'), { code: 'unsafe secret=private' }));
      assert.deepEqual(health.snapshot().lastError, { code: 'RECONCILIATION_FAILED' });
      assert.doesNotMatch(JSON.stringify(health.snapshot()), /private/);
      health.begin(); health.finish(); assert.equal(health.snapshot().blocker, null);
      assert.equal(health.snapshot().state, 'CONFIRMED'); assert.equal(health.snapshot().reason, null); assert.ok(health.snapshot().resolvedAt);
    });

    test('stalled promise reports timeout without releasing the execution gate or starting another pass', async () => {
      const e = Object.create(Engine.prototype); let release, calls = 0, timedOut = 0;
      e.execution = { closing: new Set() };
      e.liveReconciliationHealth = new Health({ timeoutMs: 5, onTimeout: () => { timedOut++; } });
      e.reconcileLiveOnce = async () => { calls++; await new Promise(resolve => { release = resolve; }); return {}; };
      const first = e.reconcileLive();
      await new Promise(resolve => setTimeout(resolve, 20));
      assert.equal(e.reconciliationStatus().blocker, 'RECONCILIATION_TIMEOUT');
      assert.equal(e.reconciliationStatus().state, 'MANUAL_REVIEW_REQUIRED'); assert.equal(timedOut, 1);
      assert.equal(e.execution.reconciling, true);
      const second = e.reconcileLive(); assert.equal(calls, 1);
      release(); await Promise.all([first, second]);
      assert.equal(e.execution.reconciling, false); assert.equal(e.reconciliationStatus().state, 'CONFIRMED');
    });

    test('failed pass clears mutex, exposes Binance error and allows the next retry', async () => {
      const e = Object.create(Engine.prototype); e.execution = { closing: new Set() };
      e.reconcileLiveOnce = async () => { throw Object.assign(Error('read timeout'), { code: 'ETIMEDOUT' }); };
      await assert.rejects(e.reconcileLive(), { code: 'ETIMEDOUT' });
      assert.equal(e.execution.reconciling, false); assert.equal(e.liveReconciliationPromise, null);
      assert.equal(e.reconciliationStatus().blocker, 'ETIMEDOUT');
      assert.equal(e.reconciliationStatus().state, 'RETRY_WAIT');
      e.reconcileLiveOnce = async () => ({}); await e.reconcileLive();
      assert.equal(e.reconciliationStatus().state, 'CONFIRMED');
    });

    test('historical TP race: stale exposure conflicting with terminal fills blocks action, then flat confirms closure', async () => {
      cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), state: 'RUNNING', mode: 'LIVE', settlementAsset: 'USDT', policy:require('./helpers').currentPolicy() }), events = [];
      const p = row({ id: 14, mode: 'LIVE', managedByBot: true, symbol: 'BEAMXUSDT', side: 'LONG',
        status: 'OPEN_PROTECTED', quantity: 2417, remainingQuantity: 1620, thesis: { commissionAccounting: { status: 'VALUED', commissions: [] } }, exchangeSnapshot: {} });
      resetModels({ Order: { findAll: async () => [] }, Position: { findAll: async () => [p] } });
      let remote = [{ symbol: p.symbol, positionAmt: '1620', entryPrice: '.002591', markPrice: '.00274', leverage: '3' }];
      const e = Object.create(Engine.prototype);
      Object.assign(e, { execution: { closing: new Set(), revision: 1, flattenUnprotected:()=>assert.fail('terminal fills and stale exposure cannot authorize another close') }, config: async () => bot, policy: () => ({}),
        stateEpoch: 0, events: { add: async (...args) => events.push(args) },
        binance: { account: async () => ({ assets: [] }), positions: async () => remote, openOrders: async () => [],
          exchange: async () => ({ marginAsset: 'USDT', step: '1', tick: '.000001' }) },
        syncLiveAccounting: async () => ({ trades: [{ side: 'BUY', qty: '2417' }, { side: 'SELL', qty: '797' }, { side: 'SELL', qty: '1620' }],
          intents: [], commissionAccounting: { status: 'VALUED' }, lastTradeAt: new Date('2026-10-05T11:48:01.066Z'), exitReason: 'TAKE_PROFIT' }),
        positionClosed: async () => {},
      });
      await e.reconcileLive(); assert.equal(bot.state, 'RECONCILING');
      assert.equal(e.reconciliationStatus(bot).blocker, 'LIVE_EXPOSURE_EVIDENCE_MISMATCH');
      const mismatch = events.find(([type]) => type === 'LIVE_RECONCILIATION_MISMATCH');
      assert.equal(mismatch[3].blockers[0].positionId, 14);
      assert.equal(mismatch[3].blockers[0].binanceQuantity, 1620);
      assert.equal(mismatch[3].blockers[0].ownedFillQuantity, 0);
      remote = []; await e.reconcileLive(); assert.equal(p.status, 'CLOSED');
      assert.equal(p.thesis.executionState.orderResolutionState, 'CLOSE_CONFIRMED');
      assert.equal(e.reconciliationHealth().snapshot().state, 'CONFIRMED');
      assert.equal(e.lastMismatchEventAt, null);
    });

    test('a real orphan protection on a flat contract stays blocked while LIVE cleanup is disabled', async () => {
      cfg.liveEnabled = false; cfg.databaseLeaseReady = true;
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), state: 'RUNNING', mode: 'LIVE', settlementAsset: 'USDT', policy:require('./helpers').currentPolicy() });
      const p = row({ id: 14, managedByBot: true, symbol: 'BEAMXUSDT', side: 'LONG', quantity: 10,
        status: 'OPEN_PROTECTED', thesis: {}, exchangeSnapshot: {} });
      const orphan = { symbol: p.symbol, orderId: 'owned-stop', clientOrderId: 'BOTV3_14_SL_REPLACE_orphan', status: 'NEW' };
      resetModels({ Order: { findAll: async () => [] }, Position: { findAll: async () => [p] } });
      const e = Object.create(Engine.prototype);
      Object.assign(e, { execution: { closing: new Set() }, config: async () => bot, policy: () => ({}), stateEpoch: 0,
        events: { add: async () => {} }, binance: { account: async () => ({}), positions: async () => [],
          openOrders: async () => [orphan], cancel: async () => assert.fail('disabled LIVE must not cancel') },
        syncLiveAccounting: async () => ({ trades: [{ side: 'BUY', qty: 10 }, { side: 'SELL', qty: 10 }],
          intents: [], commissionAccounting: { status: 'VALUED' } }) });
      await e.reconcileLive(); assert.equal(p.status, 'RECONCILING');
      assert.equal(bot.state, 'RECONCILING');
      assert.equal(e.reconciliationStatus(bot).blocker, 'LIVE_ORPHAN_PROTECTION_PENDING');
      assert.deepEqual(e.reconciliationStatus(bot).blockers[0].clientOrderIds, [orphan.clientOrderId]);
    });

    test('engine watchdog changes a stalled reconciliation to manual DEGRADED without releasing the gate', async () => {
      cfg.databaseLeaseReady = true;
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), state: 'RUNNING', mode: 'LIVE', settlementAsset: 'USDT', policy:require('./helpers').currentPolicy() });
      const e = Object.create(Engine.prototype); let release;
      Object.assign(e, { execution: { closing: new Set() }, config: async () => bot, policy: () => ({}),
        stateEpoch: 0, events: { add: async () => {} },
        reconcileLiveOnce: async () => { await new Promise(resolve => { release = resolve; }); return {}; } });
      e.reconciliationHealth().timeoutMs = 5;
      const pass = e.reconcileLive(); await new Promise(resolve => setTimeout(resolve, 25));
      assert.equal(bot.state, 'DEGRADED'); assert.equal(e.degradation.reason, 'RECONCILIATION_TIMEOUT');
      assert.equal(e.degradation.requiresManualStart, true); assert.equal(e.execution.reconciling, true);
      release(); await pass; assert.equal(e.execution.reconciling, false);
      assert.equal(bot.state, 'DEGRADED');
    });

    test('a delayed watchdog notification cannot degrade a completed pass', async () => {
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), state: 'RUNNING', mode: 'LIVE', policy:require('./helpers').currentPolicy() }); let release, report;
      const e = Object.create(Engine.prototype);
      Object.assign(e, { execution: { closing: new Set() }, config: async () => bot, policy: () => ({}), stateEpoch: 0,
        events: { add: async () => new Promise(resolve => { report = resolve; }) },
        reconcileLiveOnce: async () => { await new Promise(resolve => { release = resolve; }); return {}; } });
      e.reconciliationHealth().timeoutMs = 5;
      const pass = e.reconcileLive(); await new Promise(resolve => setTimeout(resolve, 20));
      release(); await pass; report(); await new Promise(resolve => setImmediate(resolve));
      assert.equal(bot.state, 'RUNNING'); assert.equal(e.degradation, undefined);
    });

  },
  "live-start-order-safety": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const Engine = service('engine'), { StopReplacement } = service('stop-replacement');
    const executionLedger = service('live-execution-state'), cfg = require('../src/config');

    const { fixture } = require('../test-support/live-resilience-fixture');

    test('exact incident: confirmed SL replacement reconciles raw pending flag, health and START from the same evidence', async () => {
      const f = fixture();
      try {
        await new StopReplacement({ events: f.e.events }).phase(f.p, 'NEW_STOP_CONFIRMED', {}, { status: 'RECONCILING' });
        assert.equal(f.p.thesis.executionState.reconciliationPending, true);
        await f.e.reconcileLive();
        assert.equal(f.p.status, 'OPEN_PROTECTED'); assert.equal(f.p.thesis.executionState.reconciliationPending, false);
        assert.equal(f.e.recoveryStatus(f.bot).executionState, 'CONFIRMED'); assert.equal(f.e.currentLiveSafety(f.bot).blocker, null);
        assert.equal((await f.e.canResumeLiveSafely(f.e.policy(f.bot))).ready, true);
        await f.e.start(true); assert.equal(f.bot.state, 'RUNNING');
        assert.equal(f.p.remainingQuantity, 8.4); assert.equal(f.protective.length, 2);
        assert.equal(f.events.filter(([type]) => type === 'EXECUTION_INTENT_RESOLVED').length, 1);
      } finally { f.cleanup(); }
    });

    test('real pending lookup during START resolves after failure: returns STOPPED without entry timers, retains historical error and protections', async () => {
      const f = fixture(), pending = f.pending();
      try {
        await assert.rejects(f.e.start(true), { code: 'ORDER_UNCERTAIN' });
        assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.e.scanTimer, undefined);
        const blocked = f.e.recoveryStatus(f.bot);
        assert.equal(blocked.currentSafety.blocker, 'ORDER_UNCERTAIN'); assert.equal(blocked.currentSafety.orders[0].localOrderId, 63);
        assert.match(blocked.currentSafety.orders[0].clientOrderId, /…/); assert.equal(blocked.currentSafety.orders[0].lastLookup.state, 'NOT_FOUND');
        assert.ok(blocked.currentSafety.orders[0].nextRetryAt);
        f.remotes.set(pending.clientOrderId, { orderId: 'canceled-close', status: 'CANCELED', executedQty: 0, avgPrice: 0 });
        await f.e.reconcileLive(); await f.e.recoverDegraded();
        assert.equal(f.bot.state, 'STOPPED'); const resolved = f.e.recoveryStatus(f.bot);
        assert.equal(resolved.currentSafety.blocker, null); assert.equal(resolved.lastError, null);
        assert.equal(resolved.startup.lastError.code, 'ORDER_UNCERTAIN'); assert.equal(resolved.startup.resolution.state, 'RESOLVED');
        assert.equal(f.p.status, 'OPEN_PROTECTED'); assert.equal(f.p.thesis.executionState.protectionsConfirmed, true);
        assert.equal(f.e.market.active, true); assert.equal(f.e.scanTimer, undefined);
        await f.e.start(true); assert.equal(f.bot.state, 'RUNNING');
      } finally { f.cleanup(); }
    });

    test('uncertainty still real never clears START_FAILED, and verifying differs from blocked', async () => {
      const f = fixture(); f.pending();
      try {
        await assert.rejects(f.e.start(true), { code: 'ORDER_UNCERTAIN' }); await f.e.recoverDegraded();
        assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.e.currentLiveSafety(f.bot).state, 'BLOCKED');
        f.e.liveReconciliationPromise = Promise.resolve(); assert.equal(f.e.currentLiveSafety(f.bot).state, 'VERIFYING');
        f.e.liveReconciliationPromise = null;
      } finally { f.cleanup(); }
    });

    test('health retains an incident whose protected exposure has not confirmed its fills', () => {
      const f = fixture();
      try {
        f.e.executionIncidents = [{ positionId: 15, symbol: 'FILUSDT', status: 'OPEN_PROTECTED',
          exposure: 'PROTECTED', protectionsConfirmed: true, fillConfirmed: false, commissionValuationStatus: 'VALUED' }];
        assert.equal(f.e.currentLiveSafety(f.bot).blocker, 'EXECUTION_STATE_UNKNOWN');
      } finally { f.cleanup(); }
    });

    test('missing fills, missing TP, quantity mismatch and manual review do not clear pending state', async () => {
      for (const change of [f => f.trades.splice(0, 1), f => f.protective.pop(), f => { f.trades[1].qty = '3.1'; },
        f => { f.p.thesis.executionState.orderResolutionState = 'MANUAL_REVIEW_REQUIRED'; }]) {
        const f = fixture();
        try { f.p.thesis.executionState.reconciliationPending = true; change(f); await f.e.reconcileLive();
          assert.equal(f.p.thesis.executionState.reconciliationPending, true);
          assert.notEqual(f.e.currentLiveSafety(f.bot).blocker, null);
        } finally { f.cleanup(); }
      }
    });

    test('restart with open protected position restores subscription and permits START without a degradation timestamp', async () => {
      const f = fixture();
      try { f.p.thesis.executionState.reconciliationPending = true; await f.e.initialize();
        assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.liveRecoveryBlocker([f.p], true), null);
        await f.e.start(true); assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.p.remainingQuantity, 8.4);
      } finally { f.cleanup(); }
    });

    test('protected position management runs in DEGRADED before new-entry state gate', async () => {
      const f = fixture(); let managed = 0;
      try { f.bot.state = 'DEGRADED'; f.e.exits.onPrice = async symbol => { assert.equal(symbol, 'FILUSDT'); managed++; };
        await f.e.onTick('FILUSDT', { close: 1.11 }); assert.equal(managed, 1); assert.equal(f.bot.state, 'DEGRADED');
      } finally { f.cleanup(); }
    });

    test('running-session recovery still requires scan timers; failed-start resolution cannot override STOP during preflight', async () => {
      const f = fixture();
      try {
        assert.equal(f.e.recoveryGateBlocker(f.bot), 'RECOVERY_TIMERS_NOT_READY');
        await f.e.setState('DEGRADED', 'failed start', { reason: 'START_FAILED', component: 'START', code: 'ORDER_UNCERTAIN' });
        const read = f.e.liveReadiness;
        f.e.liveReadiness = async () => { const result = await read(); await f.e.setState('STOPPED', 'operator stop'); return result; };
        await f.e.recoverDegraded(); assert.equal(f.bot.state, 'STOPPED');
        assert.equal(f.events.some(([type]) => type === 'ENGINE_START_FAILURE_RESOLVED'), false);
      } finally { f.cleanup(); }
    });

    test('failed-start resolution requires the management reconciliation timer and renewed lease', async () => {
      for (const change of [f => { f.e.reconcileTimer = null; }, f => {
        const read = f.e.liveReadiness;
        f.e.liveReadiness = async () => { const ready = await read(); cfg.databaseLeaseReady = false; return ready; };
      }]) {
        const f = fixture();
        try {
          await f.e.setState('DEGRADED', 'failed start', { reason: 'START_FAILED', component: 'START', code: 'ORDER_UNCERTAIN' });
          change(f); await f.e.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED');
          assert.equal(f.events.some(([type]) => type === 'ENGINE_START_FAILURE_RESOLVED'), false);
        } finally { cfg.databaseLeaseReady = true; f.cleanup(); }
      }
    });

    test('a current risk/account blocker prevents failed-start resolution and the last lookup preserves safe error diagnostics', async () => {
      const f = fixture();
      try {
        await f.e.setState('DEGRADED', 'failed start', { reason: 'START_FAILED', component: 'START', code: 'ORDER_UNCERTAIN' });
        f.e.liveReadiness = async () => ({ checks: [{ code: 'RISK_UNLOCKED', ok: false }] });
        await f.e.recoverDegraded(); assert.equal(f.bot.state, 'DEGRADED'); assert.equal(f.e.degradation.recoveryBlocker, 'RISK_UNLOCKED');
        f.e.binance.orderByClientId = async () => { throw Object.assign(Error('private detail'), { code: 'ETIMEDOUT' }); };
        await assert.rejects(f.e.lookupLiveIntent(f.p, f.orders[0]), { code: 'ETIMEDOUT' });
        assert.doesNotMatch(JSON.stringify([...f.e.orderLookupDiagnostics.values()]), /private detail/);
      } finally { f.cleanup(); }
    });

  },
  "live-start-reconciliation": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const Engine = service('engine'), cfg = require('../src/config');
    const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };

    function fixture() {
      cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), mode: 'LIVE', state: 'STOPPED', settlementAsset: 'USDT', revision: 3, policy:{...require('./helpers').currentPolicy(),allocatedCapital: 98 } });
      const positions = [], orders = [], events = [], e = Object.create(Engine.prototype);
      resetModels({ sequelize: { authenticate: async () => {} }, Position: { findAll: async () => positions,
        count: async ({ where }) => positions.filter(p => Array.isArray(where.status) ? where.status.includes(p.status) : where.status === p.status).length },
        Order: { findAll: async () => orders }, ExchangeCredential: { count: async () => 1 } });
      Object.assign(e, { config: async () => bot, stateEpoch: 0, execution: { closing: new Set(), revision: 0 },
        policy: () => ({ scanMinutes: 5, marginMode: 'ISOLATED', watchN: 1 }), validatePolicy: () => {},
        events: { add: async (...args) => events.push(args) }, binance: { exchangeWithBrackets: async () => ({}), submit: noNetwork },
        watchRows: [{ symbol: 'TESTUSDT' }], scan: async () => {}, snapshot: async () => ({ state: bot.state }),
        market: { active: false, connected: false, fresh: () => true, features: () => ({}),
          snapshot: () => ({ state: e.market.connected ? 'CONNECTED' : 'DISCONNECTED', watched: ['TESTUSDT'] }),
          watch: async () => { e.market.active = true; e.market.connected = true; },
          stop: () => { e.market.active = false; e.market.connected = false; } },
        reconcileLiveOnce: async () => { e.lastReconciliation = new Date(); e.liveAccount = { updatedAt: e.lastReconciliation }; return e.liveAccount; },
        liveReadiness: async () => { await e.reconcileLive(); return { ready: true, checks: [{ code: 'ACCOUNT_TRADING', ok: true }, { code: 'RISK_UNLOCKED', ok: true }] }; },
        expireOpportunities: async () => {}, pruneDiagnostics: async () => {},
      });
      const cleanup = () => { clearInterval(e.scanTimer); clearInterval(e.reconcileTimer); };
      return { e, bot, positions, orders, events, cleanup };
    }

    test('exact incident: periodic reconciliation overlaps market initialization; one PLAY continues to RUNNING', async () => {
      const f = fixture(), pass = deferred(), reachedWait = deferred(); let pending, start;
      const reconcile = f.e.reconcileLiveOnce;
      f.e.market.watch = async () => {
        f.e.market.connected = true;
        f.e.reconcileLiveOnce = async () => { await pass.promise; return reconcile(); };
        pending = f.e.reconcileLive();
      };
      const wait = f.e.waitForLiveStartReconciliation;
      f.e.waitForLiveStartReconciliation = async function(...args) {
        if (this.liveReconciliationPromise) reachedWait.resolve();
        return wait.apply(this, args);
      };
      try {
        start = f.e.start(true); await reachedWait.promise;
        assert.equal(f.bot.state, 'STARTING'); assert.equal(f.e.startAttempt.phase, 'WAITING_FOR_RECONCILIATION');
        pass.resolve(); await pending; await start;
        assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.e.execution.revision, 0);
        assert.ok(f.events.some(([type]) => type === 'ENGINE_START_RECONCILIATION_WAIT'));
        assert.ok(!f.events.some(([type]) => type === 'ENGINE_DEGRADED'));
      } finally { pass.resolve(); await start?.catch(() => {}); f.cleanup(); }
    });

    test('immediate PLAY during restart reconciliation and PLAY five seconds later both start safely', async () => {
      for (const immediate of [true, false]) {
        const f = fixture(), pass = deferred(), entered = deferred();
        const reconcile = f.e.reconcileLiveOnce;
        f.e.reconcileLiveOnce = async () => { entered.resolve(); await pass.promise; return reconcile(); };
        const pending = f.e.reconcileLive(); await entered.promise;
        try {
          if (!immediate) { pass.resolve(); await pending; await new Promise(resolve => setTimeout(resolve, 5000)); }
          const start = f.e.start(true);
          if (immediate) { await new Promise(resolve => setImmediate(resolve)); assert.equal(f.e.starting, true); pass.resolve(); }
          await start; assert.equal(f.bot.state, 'RUNNING'); assert.equal(f.e.degradation, null);
          assert.equal(f.e.execution.revision, 0); assert.equal(f.orders.length, 0);
        } finally { pass.resolve(); f.cleanup(); }
      }
    });

    test('bounded wait before preflight returns a retryable 409 without DEGRADED or clearing the gate', async () => {
      const f = fixture(), pass = deferred(); const reconcile = f.e.reconcileLiveOnce;
      f.e.reconcileLiveOnce = async () => { await pass.promise; return reconcile(); };
      const pending = f.e.reconcileLive();
      f.e.waitForLiveStartReconciliation = function() { return Engine.prototype.waitForLiveStartReconciliation.call(this, 5); };
      try {
        await assert.rejects(f.e.start(true), { code: 'RECONCILIATION_IN_PROGRESS', status: 409 });
        assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.degradation, undefined);
        assert.equal(f.e.execution.reconciling, true); assert.equal(f.e.starting, false);
        assert.equal(f.e.startAttempt.state, 'RETRY_REQUIRED'); assert.equal(f.e.market.connected, false);
        pass.resolve(); await pending; await f.e.start(true); assert.equal(f.bot.state, 'RUNNING');
      } finally { pass.resolve(); f.cleanup(); }
    });

    test('bounded wait after STARTING restores STOPPED, cleans its market and installs no scan timer', async () => {
      const f = fixture(), pass = deferred(); let pending; const reconcile = f.e.reconcileLiveOnce;
      f.e.market.watch = async () => { f.e.market.active = true; f.e.market.connected = true;
        f.e.reconcileLiveOnce = async () => { await pass.promise; return reconcile(); }; pending = f.e.reconcileLive(); };
      f.e.waitForLiveStartReconciliation = function() { return Engine.prototype.waitForLiveStartReconciliation.call(this, 5); };
      try {
        await assert.rejects(f.e.start(true), { code: 'RECONCILIATION_IN_PROGRESS' });
        assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.market.active, false); assert.equal(f.e.scanTimer, undefined);
        assert.ok(!f.events.some(([type]) => type === 'ENGINE_DEGRADED'));
        pass.resolve(); await pending;
      } finally { pass.resolve(); f.cleanup(); }
    });

    test('maintenance leaves reconciliation ownership with START while still doing other maintenance', async () => {
      const f = fixture(); let reconciles = 0, maintenance = 0;
      f.e.starting = true; f.e.reconcileLive = async () => { reconciles++; };
      f.e.expireOpportunities = async () => { maintenance++; };
      try { await f.e.performMaintenance(); assert.equal(reconciles, 0); assert.equal(maintenance, 1); }
      finally { f.cleanup(); }
    });

    test('historical fills unresolved after a completed pass are retried within START; one PLAY and ZERO POST',async()=>{
      const f=fixture(),first=deferred(),release=deferred();let passes=0,concurrent=0,maxConcurrent=0,posts=0;
      const reconcile=f.e.reconcileLiveOnce;
      f.e.reconciliationHealth().retryMs=5;f.e.startReconciliationTimeoutMs=1000;
      f.e.execution.open=async()=>{posts++;};
      f.e.reconcileLiveOnce=async()=>{
        maxConcurrent=Math.max(maxConcurrent,++concurrent);
        try {if(++passes===1){f.e.latestReconciliationBlockers=[{reason:'TRADES_OR_EXPOSURE_UNRESOLVED',symbol:'JSTUSDT',positionId:16}];first.resolve();}
          else if(passes===2)await release.promise;
          return reconcile();
        }finally{concurrent--;}
      };
      let starting;
      try{starting=f.e.start(true);await first.promise;await new Promise(resolve=>setTimeout(resolve,20));
        assert.equal(f.bot.state,'STARTING');assert.equal(f.e.startAttempt.phase,'WAITING_FOR_RECONCILIATION');
        assert.equal(f.e.reconciliationHealth().snapshot().state,'IN_PROGRESS');assert.equal(posts,0);
        await assert.rejects(f.e.start(true),{code:'ENGINE_BUSY'});
        release.resolve();await starting;assert.equal(f.bot.state,'RUNNING');assert.equal(maxConcurrent,1);assert.equal(posts,0);
        assert.equal(f.e.reconciliationHealth().snapshot().state,'CONFIRMED');assert.equal(f.events.filter(([type])=>type==='ENGINE_START_REQUESTED').length,1);
      }finally{release.resolve();await starting?.catch(()=>{});f.cleanup();}
    });
    test('transient reconciliation never confirming expires specifically, preserves its blocker and never enters RUNNING',async()=>{
      const f=fixture();f.e.reconciliationHealth().retryMs=5;f.e.startReconciliationTimeoutMs=20;
      const reconcile=f.e.reconcileLiveOnce;
      f.e.reconcileLiveOnce=async()=>{f.e.latestReconciliationBlockers=[{reason:'TRADES_OR_EXPOSURE_UNRESOLVED'}];return reconcile();};
      try{await assert.rejects(f.e.start(true),error=>error.code==='RECONCILIATION_TIMEOUT' && error.details.reconciliation.blocker==='TRADES_OR_EXPOSURE_UNRESOLVED');
        assert.equal(f.bot.state,'DEGRADED');assert.equal(f.e.scanTimer,undefined);assert.equal(f.e.execution.reconciling,false);
      }finally{f.cleanup();}
    });
    test('real reconciliation failure and manual blocker remain fail closed with specific evidence',async()=>{
      for(const code of ['BINANCE_AUTH_FAILURE','LIVE_OWNERSHIP_CONFLICT','BINANCE_FILL_UNKNOWN']){
        const f=fixture(),reconcile=f.e.reconcileLiveOnce;
        f.e.reconcileLiveOnce=async()=>{if(code==='BINANCE_AUTH_FAILURE')throw Object.assign(Error('Denied'),{code});
          f.e.latestReconciliationBlockers=[{reason:code,symbol:'TESTUSDT'}];return reconcile();};
        try{await assert.rejects(f.e.start(true),error=>['BINANCE_AUTH_FAILURE','BINANCE_FILL_UNKNOWN'].includes(code)?error.code===code:error.details.checks[0].code===code);
          assert.notEqual(f.bot.state,'RUNNING');assert.equal(f.e.scanTimer,undefined);
        }finally{f.cleanup();}
      }
    });

    for (const invariant of ['fill', 'intent', 'review', 'risk', 'lease', 'revision', 'market']) test(`START still refuses a real ${invariant} blocker`, async () => {
      const f = fixture();
      if (invariant === 'fill') f.e.accountingWarnings = [{ valuationStatus: 'FILL_UNKNOWN' }];
      if (invariant === 'intent') f.orders.push({ positionId: 2, kind: 'ENTRY', status: 'SUBMITTING' });
      if (invariant === 'review') f.positions.push({ managedByBot: true, status: 'MANUAL_REVIEW_REQUIRED' });
      if (invariant === 'risk') f.e.liveReadiness = async () => ({ checks: [{ code: 'RISK_UNLOCKED', ok: false }] });
      if (invariant === 'lease') cfg.databaseLeaseReady = false;
      if (invariant === 'revision') f.e.market.watch = async () => { f.e.market.connected = true; f.e.execution.revision++; };
      if (invariant === 'market') {f.e.market.fresh = () => false;f.e.startMarketTimeoutMs=5;}
      try { await assert.rejects(f.e.start(true)); assert.notEqual(f.bot.state, 'RUNNING'); }
      finally { f.cleanup(); }
    });

    test('STOP during the final check is never overwritten by a delayed START', async () => {
      const f = fixture(); const preflight = f.e.livePreflight; let calls = 0;
      f.e.livePreflight = async function(...args) { await preflight.apply(this, args);
        if (++calls === 2) await this.setState('STOPPED', 'operator stop'); };
      try { await f.e.start(true); assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.scanTimer, undefined); }
      finally { f.cleanup(); }
    });

    test('a policy guard that fails after market initialization also restores a clean prior state', async () => {
      const f = fixture(), readiness = f.e.liveReadiness;
      f.e.liveReadiness = async () => {
        const result = await readiness();
        if (f.e.market.connected) result.checks.push({ code: 'RISK_UNLOCKED', ok: false, message: 'Risk locked' });
        return result;
      };
      try {
        await assert.rejects(f.e.start(true), { code: 'LIVE_PREFLIGHT_FAILED', status: 409 });
        assert.equal(f.bot.state, 'STOPPED'); assert.equal(f.e.degradation, undefined);
        assert.equal(f.e.market.active, false); assert.equal(f.e.scanTimer, undefined);
      } finally { f.cleanup(); }
    });

  },
  "manual-binance-intervention": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row } = require('./helpers');
    const Engine = service('engine'), ledger = service('live-execution-state'), proof = service('manual-binance-intervention');
    const cfg = require('../src/config');

    function fixture() {
      cfg.liveEnabled = true; cfg.databaseLeaseReady = true;
      const entryAt = 1791238064466, closeAt = 1791244321580;
      const p = row({ id: 17, mode: 'LIVE', symbol: 'ZROUSDT', side: 'LONG', strategy: 'TEST', managedByBot: true,
        settlementAsset: 'USDT', status: 'OPEN_PROTECTED', quantity: 4.1, remainingQuantity: 4.1, entryPrice: 2.0969,
        initialRiskUsd: .17015, leverage: 1, currentStop: 2.0554, stopPrice: 2.0554, targetPrice: 2.1881,
        margin: 8.59729, partialTaken: false, openedAt: new Date(1791238061000), fundingState: { events: [] },
        thesis: { executionState: { fillConfirmed: true, exposure: 'PROTECTED', protectionsConfirmed: true },
          initialExecution: { quantity: 4.1, entryPrice: 2.0969, source: 'CONFIRMED_BINANCE_FILL' } },
        exchangeSnapshot: { positionSide: 'BOTH', step: '.1' } });
      const orders = [row({ id: 68, mode: 'LIVE', positionId: 17, symbol: p.symbol, kind: 'ENTRY', status: 'FILLED',
        clientOrderId: 'BOTV3_17_ENTRY_sanitized', exchangeOrderId: '7203285190', filledQuantity: 4.1 }),
        ...['SL','TP'].map((kind,i)=>row({ id:69+i,mode:'LIVE',positionId:17,symbol:p.symbol,kind,status:'NEW',
          clientOrderId:`BOTV3_17_${kind}_sanitized`,exchangeOrderId:String(2000001490725338+i) }))];
      const trades = [
        { id:431399999,orderId:7203285190,symbol:p.symbol,side:'BUY',positionSide:'BOTH',qty:'3.2',price:'2.0969',commission:'0.00335504',commissionAsset:'USDT',realizedPnl:'0',time:entryAt },
        { id:431400000,orderId:7203285190,symbol:p.symbol,side:'BUY',positionSide:'BOTH',qty:'0.9',price:'2.0969',commission:'0.00094360',commissionAsset:'USDT',realizedPnl:'0',time:entryAt },
        { id:431451667,orderId:7203860178,symbol:p.symbol,side:'SELL',positionSide:'BOTH',qty:'4.1',price:'2.1385',commission:'0.00438392',commissionAsset:'USDT',realizedPnl:'0.17056000',time:closeAt },
      ];
      const remote = [
        {orderId:'7203285190',symbol:p.symbol,clientOrderId:orders[0].clientOrderId,status:'FILLED',side:'BUY',positionSide:'BOTH',type:'MARKET',executedQty:'4.1',origQty:'4.1',avgPrice:'2.0969',time:entryAt,updateTime:entryAt},
        {orderId:'7203860178',symbol:p.symbol,clientOrderId:'aos_sanitized_external_close',status:'FILLED',side:'SELL',positionSide:'BOTH',type:'MARKET',reduceOnly:true,executedQty:'4.1',origQty:'4.1',avgPrice:'2.1385',time:closeAt,updateTime:closeAt},
      ];
      const positions = [p], fills = [], events = [], income = [], open = [], canceled = [];
      const bot=row.configuration({policy:require('./helpers').currentPolicy(), mode:'LIVE',state:'RUNNING',settlementAsset:'USDT',policy:{scanMinutes:5} });
      let quantity = 0, crash = null;
      const native = ()=>({symbol:p.symbol,positionAmt:String(quantity),positionSide:'BOTH',entryPrice:quantity? '2.0969':'0',markPrice:'2.14',leverage:'1',marginType:'isolated'});
      resetModels({ sequelize:{authenticate:async()=>{}},
        Position:{ findAll:async({where})=>positions.filter(r=>(!where.symbol||r.symbol===where.symbol)&&
          (!where.status||(Array.isArray(where.status)?where.status.includes(r.status):r.status===where.status))),
          create:async defaults=>{const created=row({id:18,...defaults,thesis:{}});positions.push(created);return created;}, count:async()=>0 },
        Order:{findAll:async({where})=>where.positionId?orders.filter(o=>o.positionId===where.positionId):orders.filter(ledger.unresolved),
          findOrCreate:async({where,defaults})=>{let o=orders.find(o=>o.clientOrderId===where.clientOrderId);if(!o){o=row({id:orders.length+68,...where,...defaults});orders.push(o);}if(crash==='ORDER'){crash=null;throw Error('SIMULATED_CRASH_AFTER_OBSERVATION');}return[o];},
          update:async(values,{where})=>{orders.filter(o=>o.clientOrderId===where.clientOrderId).forEach(o=>Object.assign(o,values));} },
        Fill:{findOrCreate:async({where,defaults})=>{if(crash==='FILL'){crash=null;throw Error('SIMULATED_DB_WRITE_FAILURE');}let f=fills.find(f=>f.exchangeTradeId===where.exchangeTradeId);if(!f){f=row({...where,...defaults});fills.push(f);}return[f];}},
        Event:{findOne:async()=>null,findAll:async()=>[]},ExchangeCredential:{count:async()=>1},
      });
      const e=Object.create(Engine.prototype);
      Object.assign(e,{config:async()=>bot,stateEpoch:0,events:{add:async(...args)=>{events.push(args);}},execution:{revision:0,closing:new Set()},
        binance:{account:async()=>({assets:[],positions:[]}),positions:async()=>[native()],openOrders:async()=>open,
          trades:async(symbol,args)=>trades.filter(t=>t.time>=args.startTime&&t.time<=args.endTime),income:async()=>income,allOrders:async()=>remote,
          exchange:async()=>({marginAsset:'USDT',step:'.1',tick:'.0001'}),
          orderByClientId:async(symbol,id)=>remote.find(r=>r.clientOrderId===id)||(ledger.protective(orders.find(o=>o.clientOrderId===id)?.kind)?{symbol,clientOrderId:id,status:'EXPIRED',orderId:orders.find(o=>o.clientOrderId===id)?.exchangeOrderId}:null),
          cancel:async order=>{canceled.push(order.clientOrderId);open.splice(open.indexOf(order),1);}},
        positionClosed:async()=>{},market:{snapshot:()=>({state:'CONNECTED',watched:['ZROUSDT']}),fresh:()=>true,features:()=>({'5m':{}})},
        scanTimer:1,reconcileTimer:1,lastScan:new Date(),watchRows:[{symbol:p.symbol}],policy:()=>({scanMinutes:5}),validatePolicy:()=>{},
        financial:async()=>({initialEquity:98}),portfolio:{state:async()=>({state:'NORMAL'})},
        liveReadiness:async()=>{await e.reconcileLive();return{checks:[{code:'ACCOUNT_TRADING',ok:!e.latestReconciliationBlockers.length},{code:'RISK_UNLOCKED',ok:true}]};},
      });
      return {e,p,orders,trades,remote,positions,fills,events,income,open,canceled,bot,
        quantity:value=>{quantity=value;}, crash:value=>{crash=value;},
        prove:()=>proof.proveReduction({position:p,ownedTrades:trades.slice(0,2),allTrades:trades,remoteOrders:remote,remoteQuantity:quantity,peers:positions})};
    }
    const near=(actual,expected)=>assert.ok(Math.abs(Number(actual)-expected)<1e-10,`${actual} != ${expected}`);

    test('exact sanitized incident: external 7203860178 closes 4.1 ZRO with native fees/PnL, no financial POST, recovery eligible',async()=>{
      const f=fixture();await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');near(f.p.remainingQuantity,0);near(f.p.margin,0);near(f.p.plannedRiskUsd,0);
      assert.equal(f.p.closeReason,'MANUAL_BINANCE_CLOSE');near(f.p.exitPrice,2.1385);near(f.p.grossPnl,.17056);near(f.p.fees,.00868256);near(f.p.netPnl,.16187744);
      assert.equal(f.p.closedAt.toISOString(),'2026-10-05T23:52:01.580Z');assert.equal(f.fills.length,3);assert.equal(f.orders.length,4);
      assert.equal(f.p.thesis.executionState.historicalFillState,'CONFIRMED');assert.equal(f.p.thesis.executionState.reconciliationPending,false);
      assert.deepEqual(f.e.latestReconciliationBlockers,[]);assert.equal(f.e.reconciliationHealth().snapshot().resolvedAs,'MANUAL_BINANCE_CLOSE');
      assert.equal(f.e.currentLiveSafety(f.bot).blocker,null);assert.equal(f.events.filter(e=>e[0]==='MANUAL_BINANCE_CLOSE').length,1);
      f.e.reconciliationHealth().fail({code:'READ_TIMEOUT'});
      assert.equal(f.e.reconciliationHealth().snapshot().resolvedAs,null,'historical resolution must not appear as current success during a new failure');
    });

    test('multiple fills use weighted exit; duplicate/out-of-order replay and restart remain idempotent',async()=>{
      const f=fixture(),t=f.trades.pop();f.trades.push({...t,qty:'2',price:'2.13',commission:'0.002',realizedPnl:'.0662'},
        {...t,id:t.id+1,qty:'2.1',price:'2.14',commission:'0.0021',realizedPnl:'.09051',time:t.time+1});
      f.remote[1].avgPrice=String((2*2.13+2.1*2.14)/4.1);f.remote[1].updateTime=t.time+1;
      f.trades.push({...f.trades[2]});f.trades.reverse();await f.e.reconcileLive();near(f.p.exitPrice,Number(f.remote[1].avgPrice));
      const fees=f.p.fees;await f.e.reconcileLive();assert.equal(f.p.thesis.manualBinanceIntervention.state,'CONFIRMED',JSON.stringify(f.p.thesis.manualBinanceIntervention));near(f.p.fees,fees);assert.equal(f.fills.length,4);assert.equal(f.orders.length,4);
    });

    test('confirmed LIVE close freezes cached excursions at the fill boundary without changing financial accounting',async()=>{
      const f=fixture(),analytics=service('trade-analytics'),ExitManager=service('exit'),at=f.trades.at(-1).time;
      const observe=(state,price,time)=>analytics.observeExcursion(state,{price,entry:Number(f.p.entryPrice),stop:Number(f.p.stopPrice),openedAt:new Date(f.p.openedAt).getTime(),at:time,partial:false});
      let excursion=observe(null,2.12,at-1000);excursion=observe(excursion,2.01,at+1000);
      f.e.exits={checkpoints:new Map([[f.p.id,{excursion}]]),closedObservations:ExitManager.prototype.closedObservations};
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');
      assert.equal(f.p.exitState.excursion.frozenAt,new Date(at).toISOString());
      near(f.p.mae,0);near(f.p.mfe,(2.1385-2.0969)*4.1);
      assert.equal(f.p.exitState.excursion.maxMfeAt,at);assert.equal(f.p.exitState.excursion.maxMaeAt,null);
      near(f.p.grossPnl,.17056);near(f.p.netPnl,.16187744);
      const before=structuredClone(f.p.exitState);await f.e.reconcileLive();assert.deepEqual(f.p.exitState,before);
    });
    test('manual partial reduction retains ownership of remainder and native closePosition protections',async()=>{
      const f=fixture();f.trades[2].qty='1.2';f.trades[2].commission='0.0012831';f.trades[2].realizedPnl='.04992';f.remote[1].executedQty=f.remote[1].origQty='1.2';f.quantity(2.9);
      f.open.length=0;f.open.push(...f.orders.filter(o=>ledger.protective(o.kind)).map(o=>({symbol:f.p.symbol,clientOrderId:o.clientOrderId,orderId:o.exchangeOrderId,type:o.kind==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET',stopPrice:o.kind==='SL'?'2.0554':'2.1881',side:'SELL',status:'NEW',closePosition:true,workingType:'MARK_PRICE',positionSide:'BOTH'})));
      await f.e.reconcileLive();assert.equal(f.p.status,'OPEN_PROTECTED');near(f.p.remainingQuantity,2.9);near(f.p.quantity,4.1);
      assert.equal(f.p.thesis.executionState.exposure,'PROTECTED');assert.equal(f.canceled.length,0);assert.equal(f.e.latestReconciliationBlockers.length,0);
      assert.equal(f.p.partialTaken,false,'external reduction must not change the strategy partial policy');
      await f.e.reconcileLive();assert.equal(f.events.filter(e=>e[0]==='MANUAL_BINANCE_PARTIAL').length,1);
    });

    for(const issue of ['ADD','REVERSAL_FILL','MISSING_FILL','OLD_FILL','UNKNOWN_ORDER','TIMESTAMP','AMBIGUOUS_INTENT','OTHER_POSITION'])test(`${issue}: no unsafe attribution`,async()=>{
      const f=fixture();
      if(issue==='ADD'){f.trades[2].side=f.remote[1].side='BUY';f.quantity(8.2);}
      if(issue==='REVERSAL_FILL'){f.trades[2].qty=f.remote[1].executedQty=f.remote[1].origQty='4.3';f.remote[1].reduceOnly=false;f.quantity(-.2);}
      if(issue==='MISSING_FILL')f.trades[2].qty='4';
      if(issue==='OLD_FILL')f.trades[2].time=Date.parse(f.p.openedAt)-1000;
      if(issue==='UNKNOWN_ORDER')f.remote.pop();
      if(issue==='TIMESTAMP')f.trades[2].time=f.trades[0].time;
      if(issue==='AMBIGUOUS_INTENT')f.orders.push(row({id:75,positionId:17,mode:'LIVE',symbol:f.p.symbol,kind:'CLOSE',status:'SUBMITTING',clientOrderId:'BOTV3_17_CLOSE_ambiguous'}));
      if(issue==='OTHER_POSITION')f.positions.push(row({id:19,symbol:f.p.symbol,side:'LONG',status:'OPEN_PROTECTED',managedByBot:false,exchangeSnapshot:{positionSide:'BOTH'}}));
      const accounting=await f.e.syncLiveAccounting(f.p,{remoteQuantity:issue==='ADD'?8.2:issue==='REVERSAL_FILL'?-.2:0,peers:f.positions});
      assert.notEqual(accounting.manualIntervention?.state,'CONFIRMED');assert.equal(f.orders.filter(o=>proof.observed(o.kind)).length,0);assert.equal(f.fills.length,2);
    });

    test('flat without any exit fill remains unresolved, entry evidence is not rewritten as close',async()=>{
      const f=fixture();f.trades.pop();await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.thesis.executionState.historicalFillState,'UNKNOWN');
      assert.equal(f.e.latestReconciliationBlockers[0].reason,'TRADES_OR_EXPOSURE_UNRESOLVED');assert.equal(f.p.closeReason,undefined);
    });

    test('separately proven close then opposite external entry: own CLOSED, opposite IMPORTED, recovery blocked',async()=>{
      const f=fixture(),at=f.trades[2].time+100;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,qty:'.2',realizedPnl:'0',commission:'0.00021',time:at});
      f.remote.push({...f.remote[1],orderId:'7203860179',clientOrderId:'external_short_entry',reduceOnly:false,executedQty:'.2',origQty:'.2',time:at,updateTime:at});f.quantity(-.2);
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.positions.find(p=>p.id===18).managedByBot,false);assert.equal(f.positions.find(p=>p.id===18).side,'SHORT');
      assert.equal(f.fills.length,3);assert.equal(f.p.thesis.executionState.exchangeCurrentlyFlat,false);assert.equal(f.e.latestReconciliationBlockers[0].reason,'EXTERNAL_POSITION_CONFLICT');
    });

    for(const boundary of ['ORDER','FILL'])test(`crash at ${boundary}: next pass reconstructs original observation without duplicates`,async()=>{
      const f=fixture();f.crash(boundary);await assert.rejects(f.e.reconcileLive());assert.equal(f.p.status,'OPEN_PROTECTED');
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.orders.length,4);assert.equal(f.fills.length,3);near(f.p.netPnl,.16187744);
    });

    test('flat own orphan cleanup checks persisted identity and never cancels unrelated external orders',async()=>{
      const f=fixture();f.open.push({symbol:f.p.symbol,orderId:f.orders[1].exchangeOrderId,clientOrderId:f.orders[1].clientOrderId,type:'STOP_MARKET',status:'NEW'},
        {symbol:f.p.symbol,orderId:'foreign-protection',clientOrderId:'external_unrelated',type:'STOP_MARKET',status:'NEW'});
      await f.e.reconcileLive({safetyActions:false});assert.equal(f.canceled.length,0);assert.equal(f.e.latestReconciliationBlockers[0].reason,'LIVE_ORPHAN_PROTECTION_PENDING');
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.deepEqual(f.canceled,[f.orders[1].clientOrderId]);assert.equal(f.open[0].clientOrderId,'external_unrelated');
    });

    test('funding evidence remains native and net includes entry/exit fees and real funding',async()=>{
      const f=fixture();f.income.push({incomeType:'FUNDING_FEE',tranId:1,time:f.trades[0].time+1000,income:'-.0001',asset:'USDT'});
      await f.e.reconcileLive();near(f.p.funding,-.0001);near(f.p.netPnl,.16177744);
    });

    test('resolved manual close resumes prior authorized RUNNING session only after shared safety gates pass',async()=>{
      const f=fixture();await f.e.setState('RECONCILING','manual change',{reason:'RECONCILIATION_REQUIRED',component:'LIVE_RECONCILIATION',autoRecoverable:true,positionIds:[17],expectedFrom:'RUNNING'});
      await f.e.reconcileLive();f.e.lastReconciliation=new Date();await f.e.recoverDegraded();assert.equal(f.bot.state,'RUNNING');assert.equal(f.e.degradation,null);
      assert.equal(f.e.reconciliationHealth().snapshot().resolvedAs,'MANUAL_BINANCE_CLOSE');
    });

    test('technical recovery after manual close preserves financial entry locks',async()=>{
      const f=fixture();await f.e.setState('RECONCILING','manual change',{reason:'RECONCILIATION_REQUIRED',component:'LIVE_RECONCILIATION',autoRecoverable:true,positionIds:[17],expectedFrom:'RUNNING'});
      await f.e.reconcileLive();const locked={state:'RISK_LOCKED',riskLockReason:'DAILY_LOSS'};f.e.portfolio.state=async()=>locked;
      f.e.liveReadiness=async()=>({checks:[{code:'RISK_UNLOCKED',ok:false}]});await f.e.recoverDegraded();assert.equal(f.bot.state,'RUNNING');
      await assert.rejects(f.e.assertStartRisk(f.bot),{code:'RISK_LOCKED'});assert.equal(locked.riskLockReason,'DAILY_LOSS');
      assert.equal(new(service('portfolio').PortfolioRiskEngine)().plan({},require('./helpers').currentPolicy(),locked,[],new Map()).reason,'RISK_LOCKED');
    });

    test('a bot-like prefix without durable order identity blocks cleanup and future entries',async()=>{
      const f=fixture();f.open.push({symbol:f.p.symbol,orderId:'unproved',clientOrderId:'BOTV3_17_SL_unproved',status:'NEW'});
      await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.canceled.length,0);
      assert.equal(f.e.latestReconciliationBlockers[0].identityUnproven,true);
    });

    test('liquidation-looking system orders are not labeled as voluntary manual close',async()=>{
      const f=fixture();f.remote[1].clientOrderId='autoclose-system';assert.equal(f.prove().state,'BLOCKED');
    });

    test('contradictory duplicate positionSide cannot hide evidence under the same fill ID',()=>{
      const f=fixture();f.trades.push({...f.trades[2],positionSide:'SHORT'});assert.throws(()=>f.prove(),{code:'LIVE_ACCOUNTING_INVALID'});
    });

    test('confirmed manual partial followed by owned TP preserves TAKE_PROFIT origin',async()=>{
      const f=fixture();f.trades[2].qty='1.2';f.remote[1].executedQty=f.remote[1].origQty='1.2';
      const at=f.trades[2].time+1000;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,qty:'2.9',time:at});
      f.e.binance.orderByClientId=async(symbol,id)=>id===f.orders[2].clientOrderId?{symbol,clientOrderId:id,status:'FINISHED',orderId:f.orders[2].exchangeOrderId,actualOrderId:'7203860179'}:
        f.remote.find(r=>r.clientOrderId===id)||{symbol,clientOrderId:id,status:'EXPIRED',orderId:f.orders[1].exchangeOrderId};
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.closeReason,'TAKE_PROFIT');
      assert.equal(f.events.filter(e=>e[0]==='MANUAL_BINANCE_CLOSE').length,0);
    });

    test('history/timeline expose real origin and preserve weighted fill evidence',async()=>{
      const f=fixture();await f.e.reconcileLive();const view=service('position-history').projectPositionHistory(f.p,f.orders,f.fills);
      assert.equal(view.closeOrigin,'BINANCE_EXTERNAL');assert.equal(view.closeReason,'MANUAL_BINANCE_CLOSE');
      assert.ok(view.managementTimeline.some(e=>e.type==='MANUAL_BINANCE_CLOSE'));near(view.initialExposure.quantity,4.1);
    });

    test('historical accounting after restart preserves millisecond fill cutoff despite SQL timestamp truncation',async()=>{
      const f=fixture();await f.e.reconcileLive();f.p.closedAt=new Date(Math.floor(f.p.closedAt.getTime()/1000)*1000);f.p.netPnl=null;
      const later=f.trades[2].time+1000;f.trades.push({...f.trades[2],id:431451669,orderId:999,side:'BUY',qty:'.2',time:later});
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');near(f.p.netPnl,.16187744);assert.equal(f.fills.length,3);
      assert.equal(f.p.thesis.executionState.closedFillAt,'2026-10-05T23:52:01.580Z');
    });

    test('exposure changes between history and final REST check: no finalization or management of unknown exposure',async()=>{
      const f=fixture();let calls=0;f.e.binance.positions=async()=>[{symbol:f.p.symbol,positionSide:'BOTH',positionAmt:++calls===1?'0':'4.1'}];
      await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.thesis.executionState.exposure,'UNKNOWN');
      assert.equal(f.p.thesis.executionState.reconciliationPending,true);assert.equal(f.canceled.length,0);
      assert.equal(f.e.latestReconciliationBlockers[0].manualInterventionGate,'EXPOSURE_CHANGED_DURING_VERIFICATION');
    });

    test('persisted manual fill with contradictory price/PnL cannot silently overwrite financial history',async()=>{
      const f=fixture();await f.e.reconcileLive();f.fills.find(r=>r.exchangeTradeId==='431451667').price=99;
      await assert.rejects(f.e.reconcileLive(),{code:'LIVE_ACCOUNTING_INVALID'});near(f.p.netPnl,.16187744);
    });

    test('external add then reduction back to original quantity remains blocked despite matching net exposure',async()=>{
      const f=fixture();f.trades[2].side=f.remote[1].side='BUY';f.remote[1].reduceOnly=false;
      const at=f.trades[2].time+100;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,side:'SELL',time:at});
      f.remote.push({...f.remote[1],orderId:'7203860179',clientOrderId:'external_undo_add',side:'SELL',reduceOnly:true,time:at,updateTime:at});f.quantity(4.1);
      await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.thesis.executionState.exposure,'UNKNOWN');
      assert.equal(f.e.latestReconciliationBlockers[0].manualInterventionGate,'EXTERNAL_ADD');assert.equal(f.orders.filter(o=>proof.observed(o.kind)).length,0);
    });

    test('unrelated external opening order survives cleanup and keeps the closed position under reconciliation watch',async()=>{
      const f=fixture();f.open.push({symbol:f.p.symbol,orderId:'external-opening',clientOrderId:'external_limit',side:'BUY',type:'LIMIT',status:'NEW',reduceOnly:false});
      await f.e.reconcileLive();assert.equal(f.p.status,'CLOSED');assert.equal(f.p.thesis.manualBinanceIntervention.externalOrdersState,'PENDING');
      await f.e.reconcileLive();assert.equal(f.e.latestReconciliationBlockers[0].reason,'EXTERNAL_POSITION_CONFLICT');assert.equal(f.canceled.length,0);
      f.open.length=0;await f.e.reconcileLive();assert.equal(f.p.thesis.manualBinanceIntervention.externalOrdersState,'RESOLVED');assert.deepEqual(f.e.latestReconciliationBlockers,[]);
    });

    test('a later manual add blocks ownership without erasing a previously reconciled manual partial or its fees',async()=>{
      const f=fixture();f.trades[2].qty=f.remote[1].executedQty=f.remote[1].origQty='1.2';f.trades[2].commission='0.0012831';f.trades[2].realizedPnl='0.04992';f.quantity(2.9);
      f.open.push(...f.orders.filter(o=>ledger.protective(o.kind)).map(o=>({symbol:f.p.symbol,clientOrderId:o.clientOrderId,orderId:o.exchangeOrderId,type:o.kind==='SL'?'STOP_MARKET':'TAKE_PROFIT_MARKET',stopPrice:o.kind==='SL'?'2.0554':'2.1881',side:'SELL',status:'NEW',closePosition:true,workingType:'MARK_PRICE',positionSide:'BOTH'})));
      await f.e.reconcileLive();const booked=f.p.netPnl,fees=f.p.fees;
      const at=f.trades[2].time+100;f.trades.push({...f.trades[2],id:431451668,orderId:7203860179,side:'BUY',qty:'.2',realizedPnl:'0',time:at});
      f.remote.push({...f.remote[1],orderId:'7203860179',clientOrderId:'external_add_after_partial',side:'BUY',reduceOnly:false,executedQty:'.2',origQty:'.2',time:at,updateTime:at});f.quantity(3.1);
      await f.e.reconcileLive();assert.equal(f.p.status,'RECONCILING');assert.equal(f.e.latestReconciliationBlockers[0].manualInterventionGate,'EXTERNAL_ADD');
      near(f.p.netPnl,booked);near(f.p.fees,fees);near(f.p.grossPnl,.04992);near(f.p.remainingQuantity,2.9);
    });

  },
  "partial-break-even": () => {
    const {test}=require('node:test'),assert=require('node:assert/strict');
    const {service,resetModels,row,noNetwork}=require('./helpers');
    const Execution=service('execution'),ExitManager=service('exit'),{StopReplacement}=service('stop-replacement');
    function fixture(strategy='BREAKOUT',side='LONG',legacy=false){
      const now=Date.now(),sign=side==='LONG'?1:-1,rules={partialAtR:.8,partialFraction:.33,breakEvenAtR:.8};
      const p=row({id:70,symbol:'TESTUSDT',mode:'LIVE',managedByBot:true,status:'OPEN_PROTECTED',strategy,side,
        entryPrice:100,stopPrice:100-sign*2,currentStop:100-sign*2,targetPrice:100+sign*20,
        quantity:10,remainingQuantity:10,partialTaken:false,openedAt:new Date(now-1000),highestPrice:100,lowestPrice:100,
        policySnapshot:legacy?{exitRules:{[strategy]:rules}}:{strategyPolicies:{[strategy]:rules}},
        thesis:{},exitState:{stopUpdates:[]},liveFeeEstimate:{ratePct:0}});
      const orders=[],calls=[],events={add:async()=>{}},e=new Execution(noNetwork,events,noNetwork);
      resetModels({sequelize:{transaction:async work=>work({LOCK:{UPDATE:'UPDATE'}})},Configuration:{findOne:async()=>({mode:'LIVE'})},
        Position:{findAll:async()=>['OPEN_PROTECTED','RECONCILING'].includes(p.status)?[p]:[],findByPk:async()=>p},
        Order:{findAll:async({where})=>orders.filter(o=>(!where.kind||o.kind===where.kind)&&(!where.status||typeof where.status!=='string'||o.status===where.status))}});
      e.binance={exchange:async()=>({step:'0.001',tick:'0.0001'}),qQty:async(_symbol,qty)=>String(qty)};
      e.order=async(_p,kind,params,identity)=>{assert.equal(kind,'PARTIAL');assert.equal(identity,'strategy-partial');calls.push('PARTIAL');
        const order=row({kind,status:'FILLED',filledQuantity:params.quantity,exchangeOrderId:'123'});orders.push(order);
        return {remote:{status:'FILLED',executedQty:params.quantity,orderId:'123'}};};
      let failStop=false;
      e.replaceLiveStop=async(_p,next,reason)=>{calls.push(reason);assert.equal(p.partialTaken,true);assert.ok(p.remainingQuantity<10);
        assert.equal(p.exitState.breakEven.eligible,true);
        if(failStop)throw Object.assign(Error('old stop remains protected'),{code:'INVALID_STOP_IMPROVEMENT',retryableBreakEven:true});
        await p.update({currentStop:next,exitState:{...p.exitState,breakEven:{...p.exitState.breakEven,applied:true},stopUpdates:[...p.exitState.stopUpdates,{reason,price:next}]}});return true;};
      return {p,e,orders,calls,now,sign,rules,manager:new ExitManager(e,events),fail:value=>failStop=value};
    }
    for(const strategy of ['BREAKOUT','TREND_PULLBACK','MEAN_REVERSION'])for(const side of ['LONG','SHORT'])
      test(`${strategy} ${side}: confirmed partial and BE occur in the same evaluation, once`,async()=>{
        const f=fixture(strategy,side);await f.manager.onPrice(f.p.symbol,100+f.sign*1.7,f.now);
        assert.deepEqual(f.calls,['PARTIAL','BREAK_EVEN']);assert.ok(Math.abs(f.p.remainingQuantity-6.7)<1e-10);
        assert.equal(f.p.exitState.breakEven.source,'PARTIAL_CONFIRMED');
        for(let i=0;i<5;i++)await f.manager.onPrice(f.p.symbol,100+f.sign*.1,f.now+i+1);
        assert.deepEqual(f.calls,['PARTIAL','BREAK_EVEN']);
      });
    for(const strategy of ['BREAKOUT','TREND_PULLBACK','MEAN_REVERSION'])test(`${strategy} reversal and restart retain BE eligibility without repeating the partial`,async()=>{
      const f=fixture(strategy);f.fail(true);await f.manager.onPrice(f.p.symbol,101.7,f.now);
      assert.equal(f.p.currentStop,98);assert.equal(f.p.exitState.breakEven.eligible,true);assert.ok(Math.abs(f.p.remainingQuantity-6.7)<1e-10);
      f.fail(false);const restarted=new ExitManager(f.e,{add:async()=>{}});
      await restarted.onPrice(f.p.symbol,100.1,f.now+1000);
      assert.deepEqual(f.calls,['PARTIAL','BREAK_EVEN','BREAK_EVEN']);assert.equal(f.orders.length,1);assert.ok(f.p.currentStop>100);
    });
    test('crash after durable FILLED intent but before Position update recovers quantity and does not send another partial',async()=>{
      const f=fixture();f.orders.push(row({kind:'PARTIAL',status:'FILLED',filledQuantity:3.3,exchangeOrderId:'123'}));
      await f.manager.onPrice(f.p.symbol,101.7,f.now);
      assert.deepEqual(f.calls,['BREAK_EVEN']);assert.equal(f.p.remainingQuantity,6.7);assert.equal(f.p.partialTaken,true);
    });
    test('ambiguous partial leaves the old stop and never claims the milestone',async()=>{
      const f=fixture();f.e.order=async()=>{throw Object.assign(Error('ambiguous'),{code:'ORDER_UNCERTAIN'});};
      await assert.rejects(f.manager.onPrice(f.p.symbol,101.7,f.now),{code:'ORDER_UNCERTAIN'});
      assert.equal(f.p.currentStop,98);assert.equal(f.p.partialTaken,false);assert.equal(f.p.exitState.breakEven,undefined);
    });
    test('ambiguous STOP replacement is not swallowed as a crossed BE level',async()=>{
      const f=fixture();f.e.replaceLiveStop=async()=>{throw Object.assign(Error('STOP identity unknown'),{code:'ORDER_UNCERTAIN'});};
      await assert.rejects(f.manager.onPrice(f.p.symbol,101.7,f.now),{code:'ORDER_UNCERTAIN'});
      assert.equal(f.p.exitState.breakEven.eligible,true);assert.equal(f.p.currentStop,98);assert.equal(f.orders.length,1);
    });
    test('older exitRules snapshot and confirmed partial recover BE below the price threshold',async()=>{
      const f=fixture('TREND_PULLBACK','SHORT',true);f.p.partialTaken=true;f.p.remainingQuantity=6.7;
      f.orders.push(row({kind:'PARTIAL',status:'FILLED',filledQuantity:3.3}));
      await f.manager.onPrice(f.p.symbol,99.9,f.now);assert.deepEqual(f.calls,['BREAK_EVEN']);assert.ok(f.p.currentStop<100);
    });
    test('a lower partial threshold does not grant a higher BE milestone',async()=>{
      const f=fixture();f.rules.breakEvenAtR=1.5;
      await f.manager.onPrice(f.p.symbol,101.7,f.now);assert.deepEqual(f.calls,['PARTIAL']);assert.equal(f.p.exitState.breakEven,undefined);
    });
    for(const strategy of ['BREAKOUT','TREND_PULLBACK','MEAN_REVERSION'])for(const side of ['LONG','SHORT'])
      test(`${strategy} ${side}: management honors the actual snapshot thresholds and fraction`,async()=>{
        const f=fixture(strategy,side),snapshot=require('../test-support/historical-position-snapshot.cjs')();
        f.p.policySnapshot=snapshot;
        const rules=snapshot.strategyPolicies[strategy];rules.trailingAtR=0;rules.timeStopHours=0;
        await f.manager.onPrice(f.p.symbol,100+f.sign*(2*Number(rules.partialAtR)+.01),f.now);
        assert.deepEqual(f.calls,['PARTIAL','BREAK_EVEN']);
        assert.ok(Math.abs(f.p.remainingQuantity-10*(1-Number(rules.partialFraction)))<1e-10);
        assert.equal(f.p.exitState.breakEven.triggerR,Number(rules.breakEvenAtR));
      });
    for(const strategy of ['BREAKOUT','TREND_PULLBACK','MEAN_REVERSION'])test(`${strategy}: rejected partial cannot enable BE under the new snapshot`,async()=>{
      const f=fixture(strategy);f.p.policySnapshot=({...service('policy'),mergePolicy:require('./helpers').currentPolicy}).mergePolicy();
      f.e.closeLiveFraction=async()=>false;
      await f.manager.onPrice(f.p.symbol,101.7,f.now);
      assert.equal(f.p.partialTaken,false);assert.equal(f.p.currentStop,98);
      assert.equal(f.p.exitState.breakEven,undefined);assert.deepEqual(f.calls,[]);
    });
    test('closed or flat remnant cannot acquire BE from a stale callback',async()=>{
      const f=fixture();f.p.status='CLOSED';f.p.remainingQuantity=0;
      await f.manager.onPrice(f.p.symbol,101.7,f.now);assert.deepEqual(f.calls,[]);
    });
    test('RECONCILING exception requires confirmed PARTIAL proof and only permits BE through the existing saga',async t=>{
      const f=fixture();f.p.partialTaken=true;f.p.remainingQuantity=6.7;f.p.status='RECONCILING';
      f.e.replaceLiveStop=Execution.prototype.replaceLiveStop;
      const saga=[];t.mock.method(StopReplacement.prototype,'replace',async(p,next,reason)=>{saga.push(reason);return true;});
      assert.equal(await f.e.replaceLiveStop(f.p,100.12,'BREAK_EVEN'),false);assert.deepEqual(saga,[]);
      f.orders.push(row({kind:'PARTIAL',status:'FILLED',filledQuantity:3.3}));
      assert.equal(await f.e.replaceLiveStop(f.p,100.12,'BREAK_EVEN'),true);
      assert.equal(await f.e.replaceLiveStop(f.p,101,'ATR_TRAILING'),false);assert.deepEqual(saga,['BREAK_EVEN']);
    });
    test('restart resumes the BE checkpoint through recovery without waiting for a market tick',async t=>{
      const f=fixture();f.p.partialTaken=true;f.p.remainingQuantity=6.7;f.p.status='RECONCILING';
      f.p.exitState.breakEven={eligible:true,source:'PARTIAL_CONFIRMED'};
      f.orders.push(row({kind:'PARTIAL',status:'FILLED',filledQuantity:3.3}));
      t.mock.method(StopReplacement.prototype,'replace',async(p,next,reason)=>{
        assert.equal(reason,'BREAK_EVEN');assert.ok(next>100);f.calls.push(reason);
        await p.update({exitState:{...p.exitState,breakEven:{...p.exitState.breakEven,applied:true}}});return true;
      });
      assert.deepEqual(await f.e.recoverStopReplacements(),[]);assert.deepEqual(f.calls,['BREAK_EVEN']);
      assert.deepEqual(await f.e.recoverStopReplacements(),[]);assert.deepEqual(f.calls,['BREAK_EVEN']);
    });
    test('late checkpoint flush cannot overwrite confirmed CLOSED excursions',async()=>{
      const f=fixture();f.p.status='CLOSED';f.p.remainingQuantity=0;f.p.exitState.excursion={frozenAt:new Date(f.now).toISOString(),maxMfeR:.5};
      const before=structuredClone(f.p.exitState);
      f.manager.checkpoints.set(f.p.id,{values:{mfe:999},excursion:{maxMfeR:99},at:f.now});
      await f.manager.flush(f.p);assert.deepEqual(f.p.exitState,before);assert.equal(f.p.mfe,undefined);assert.equal(f.manager.checkpoints.has(f.p.id),false);
    });
  },
  "stop-idempotency": () => {
    const { test } = require('node:test');
    const assert = require('node:assert/strict');
    const { service, resetModels, row, noNetwork } = require('./helpers');
    const ExitManager = service('exit'), Execution = service('execution');
    const { StopReplacement } = service('stop-replacement');
    const { projectPositionHistory } = service('position-history');

    function fixture(overrides = {}) {
      const now = Date.now(), events = [], writes = { position: 0, order: 0, reads: 0 };
      const stored = {
        id: 10, symbol: 'ZAMAUSDT', mode: 'PAPER', managedByBot: true, status: 'OPEN_PROTECTED',
        strategy: 'MEAN_REVERSION', side: 'LONG', entryPrice: '0.090404632403',
        stopPrice: '0.089423101254', currentStop: '0.089423101254', targetPrice: '0.2',
        quantity: 100, remainingQuantity: 50, partialTaken: true, highestPrice: .090404632403,
        lowestPrice: .090404632403, mfe: 0, mae: 0, openedAt: new Date(now),
        policySnapshot: { liveFeeEstimatePct:.045,paperFeePct: .045, strategyPolicies: { MEAN_REVERSION: { breakEvenAtR: 1 } } },
        exchangeSnapshot: { filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.00001000' }] },
        thesis: {}, exitState: {}, ...overrides,
      };
      const stopOrders=[];
      const makeOrder=values=>{const order=row(values),update=order.update.bind(order);order.update=async(next,options)=>{assert.ok(options?.transaction);writes.order++;return update(next);};stopOrders.push(order);return order;};
      makeOrder({mode:'PAPER',positionId:10,kind:'SL',status:'ACTIVE',clientOrderId:'BOTV3_10_SL',stopPrice:Number(stored.currentStop)});
      const read = () => {
        const p = row(structuredClone(stored));
        p.update = async (values, options) => {
          if (!values.exitState?.recovery) assert.equal(options?.transaction?.LOCK.UPDATE, 'UPDATE', 'stop/checkpoint writes occur in a transaction');
          writes.position++;
          const persisted = structuredClone(values);
          // Reproduce the incident: DECIMAL(30,12) rounds the float, JSON does not.
          if ('currentStop' in persisted) persisted.currentStop = Number(values.currentStop).toFixed(12);
          Object.assign(stored, persisted); Object.assign(p, structuredClone(persisted)); return p;
        };
        return p;
      };
      let transactions = Promise.resolve();
      resetModels({
        sequelize: { transaction: work => {
          const turn = transactions.then(() => work({ LOCK: { UPDATE: 'UPDATE' } }));
          transactions = turn.catch(() => {}); return turn;
        } },
        Configuration: { findOne: async () => ({ mode: 'PAPER' }) },
        Position: { findAll: async () => [read()], findByPk: async (_id, options) => {
          if (options) assert.equal(options.lock, 'UPDATE'); writes.reads++; return read();
        } },
        Order: {
          findOne:async({where})=>stopOrders.find(order=>Object.entries(where).every(([k,v])=>order[k]===v)),
          findOrCreate:async({where,defaults,transaction})=>{assert.ok(transaction);const old=stopOrders.find(order=>order.clientOrderId===where.clientOrderId);if(old)return[old,false];writes.order++;return[makeOrder({...defaults,...where}),true];},
          update: async (_values, options) => { assert.ok(options.transaction); writes.order++; } },
      });
      const eventService = { add: async (...args) => events.push(args) };
      const execution = new Execution(noNetwork, eventService, noNetwork);
      execution.closePaper = async () => assert.fail('No fills or closes in stop tests');
      const manager=new ExitManager(execution,eventService);manager.marks.set('ZAMAUSDT',{price:stored.side==='LONG'?.1:.08,eventTime:now,receivedAt:now});
      return { now, stored, read, events, writes, eventService, execution, manager };
    }

    test('ZAMA DECIMAL/JSON regression: BE emits once and 100 subsequent ticks write nothing', async () => {
      const f = fixture();
      await f.manager.onPrice('ZAMAUSDT', .0915, f.now);
      assert.equal(Number(f.stored.currentStop), .09049);
      assert.equal(f.stored.exitState.breakEven.applied, true);
      assert.equal(f.events.filter(e => e[0] === 'SL_REPLACE_STATE'&&e[3].state==='NEW_STOP_CONFIRMED').length, 1);
      const writes = { ...f.writes };
      for (let i = 1; i <= 100; i++) await f.manager.onPrice('ZAMAUSDT', .0915, f.now + i);
      assert.equal(f.writes.position, writes.position); assert.equal(f.writes.order, writes.order);
      assert.equal(f.stored.exitState.stopUpdates.length, 1); assert.equal(f.events.length, 4);
    });

    test('restart honors persisted BE, including old stopUpdates without the new marker', async () => {
      const f = fixture({ currentStop: '0.090485996572', exitState: { stopUpdates: [{ price: .09048599657216268, reason: 'BREAK_EVEN', at: new Date().toISOString() }] } });
      const restarted = new ExitManager(f.execution, f.eventService);
      restarted.restorePaper([f.read()]);
      await restarted.onPrice('ZAMAUSDT', .0915, f.now);
      await restarted.onPrice('ZAMAUSDT', .0915, f.now + 1000);
      assert.equal(f.stored.currentStop, '0.090485996572');
      assert.equal(f.writes.order, 0); assert.equal(f.events.filter(e => e[0] === 'STOP_UPDATED').length, 0);
      assert.equal(f.stored.exitState.stopUpdates.length, 1);
    });

    test('same tick and worse stops re-read authority without updates, order changes or audit events', async () => {
      const f = fixture({ currentStop: '0.090490000000' });
      for (const value of [.09049000000000001, .090491, .09048]) assert.equal(await f.manager.updatePaperStop(f.read(), value, 'ATR_TRAILING'), false);
      assert.deepEqual(f.writes, { position: 0, order: 0, reads: 3 }); assert.equal(f.events.length, 0);
    });

    for (const side of ['LONG', 'SHORT']) test(`${side} trailing improves exactly one tick once`, async () => {
      const f = fixture({ side, currentStop: '0.090500000000' });
      const next = side === 'LONG' ? .09051 : .09049;
      assert.equal(await f.manager.updatePaperStop(f.read(), next, 'ATR_TRAILING'), true);
      assert.equal(await f.manager.updatePaperStop(f.read(), next + (side === 'LONG' ? 1e-13 : -1e-13), 'ATR_TRAILING'), false);
      assert.equal(await f.manager.updatePaperStop(f.read(), .09050, 'ATR_TRAILING'), false);
      assert.equal(f.writes.position, 5); assert.equal(f.writes.order, 3); assert.equal(f.events.length, 4);
    });

    test('concurrent stale callbacks across managers re-read the locked position and emit one BE', async () => {
      const f = fixture();
      const other = new ExitManager(new Execution(noNetwork, f.eventService, noNetwork), f.eventService);
      other.marks.set('ZAMAUSDT',{price:.1,eventTime:f.now,receivedAt:f.now});
      const stale = Array.from({ length: 100 }, () => f.read());
      const results = await Promise.all(stale.map((p, i) => (i % 2 ? f.manager : other).updatePaperStop(p, .09048599657216268, 'BREAK_EVEN')));
      assert.equal(results.filter(Boolean).length, 1); assert.equal(f.writes.position, 5);
      assert.equal(f.writes.order, 3); assert.equal(f.events.length, 4);
    });

    test('a checkpoint cannot overwrite a concurrently persisted BE and unchanged flush writes nothing', async () => {
      const f = fixture();
      f.manager.checkpoints.set(10, { values: { highestPrice: .0915 }, observation: { lastObservedPrice: .0915, lastObservedAt: new Date(f.now).toISOString() }, at: f.now });
      await Promise.all([f.manager.updatePaperStop(f.read(), .09048599657216268, 'BREAK_EVEN'), f.manager.flush(f.read())]);
      assert.equal(f.stored.exitState.stopUpdates.length, 1); assert.equal(f.stored.exitState.breakEven.applied, true);
      const writes = f.writes.position; await f.manager.flush(f.read()); assert.equal(f.writes.position, writes);
    });

    test('closed positions cannot acquire a new protection from a stale callback', async () => {
      const f = fixture(), stale = f.read(); f.stored.status = 'CLOSED';
      assert.equal(await f.manager.updatePaperStop(stale, .09049, 'BREAK_EVEN'), false);
      assert.equal(f.writes.position, 0); assert.equal(f.events.length, 0);
    });

    test('historical projection presents one real tick change while preserving all 538 recorded updates', () => {
      const f = fixture();
      f.stored.exitState.stopUpdates = Array.from({ length: 538 }, (_, i) => ({ reason: 'BREAK_EVEN', price: .09048599657216268, at: new Date(f.now + i * 250).toISOString() }));
      const result = projectPositionHistory(f.stored);
      assert.equal(result.managementTimeline.filter(e => e.type === 'BREAK_EVEN_ACTIVATED').length, 1);
      assert.equal(result.stopEvolution.updates.length, 1); assert.equal(f.stored.exitState.stopUpdates.length, 538);
      assert.equal(projectPositionHistory(f.stored).managementTimeline.find(e => e.type === 'BREAK_EVEN_ACTIVATED').id, result.managementTimeline.find(e => e.type === 'BREAK_EVEN_ACTIVATED').id);
    });

    test('LIVE same tick is a no-op before cancel, order writes or safety replacement phases', async () => {
      resetModels({});
      const p = row({ symbol: 'TESTUSDT', side: 'LONG', currentStop: 100, exitState: {}, thesis: {} });
      const controller = new StopReplacement({ binance: { exchange: async () => ({ tick: '0.1' }) }, events: noNetwork });
      assert.equal(await controller.replace(p, 100.000000001, 'ATR_TRAILING'), false);
      p.exitState = { stopUpdates: [{ reason: 'BREAK_EVEN', price: 100 }] };
      assert.equal(await controller.replace(p, 101, 'BREAK_EVEN'), false);
    });

  },
  "stop-replacement": () => {
    const {test}=require('node:test');
    const assert=require('node:assert/strict');
    const {row,resetModels,service}=require('./helpers');
    const Execution=service('execution'),{StopReplacement,active}=service('stop-replacement');
    function fixture(options={}){
      const p=row({id:7,mode:'LIVE',managedByBot:true,symbol:'BNBUSDT',side:'LONG',status:'OPEN_PROTECTED',partialTaken:true,quantity:1,remainingQuantity:1,entryPrice:100,stopPrice:90,currentStop:90,thesis:{orderNamespace:'fixture'},exitState:{},exchangeSnapshot:{slOrderId:'old'}});
      const old={symbol:p.symbol,clientOrderId:'BOTV3_7_SL_original',orderId:'old',status:'NEW',type:'STOP_MARKET',side:'SELL',positionSide:'BOTH',closePosition:true,stopPrice:'90.0',workingType:'MARK_PRICE',algo:true};
      const orders=[row({mode:'LIVE',positionId:p.id,kind:'SL',clientOrderId:old.clientOrderId,status:'NEW'})],events=[],posts=[],cancels=[];
      let remotePosition={symbol:p.symbol,positionSide:'BOTH',positionAmt:'1',entryPrice:'100'};
      const remote=new Map([[old.clientOrderId,old]]),trades=[];
      const matches=(o,w)=>Object.entries(w||{}).every(([k,v])=>typeof v==='object'||o[k]===v);
      resetModels({Position:{findByPk:async()=>p,findAll:async()=>[p]},Order:{
        findAll:async({where}={})=>orders.filter(o=>matches(o,where)),findOne:async({where})=>orders.find(o=>matches(o,where)),
        findOrCreate:async({where,defaults})=>{const existing=orders.find(o=>matches(o,where));if(existing)return[existing,false];const o=row({...defaults,...where});orders.push(o);return[o,true];},
        update:async(values,{where})=>{for(const o of orders.filter(o=>matches(o,where)))await o.update(values);}
      }});
      const b={assertTrading:async()=>{},assertPositionExposure:async()=>{},get:async()=>({}),signedTime:async()=>Date.now(),qPrice:async(_s,v)=>Number(v).toFixed(1),exchange:async()=>({tick:'0.1',step:'0.001',filters:[{filterType:'PRICE_FILTER',minPrice:'0.1',maxPrice:'1000'}]}),markPrice:async()=>({markPrice:'110'}),positions:async()=>remotePosition?[remotePosition]:[],openOrders:async()=>[...remote.values()].filter(o=>o.status==='NEW'),
        safetyLookup:async(_s,id)=>remote.get(id)||null,
        safetyCancel:async o=>{cancels.push(o.clientOrderId);if(options.cancelError)throw Object.assign(Error('cancel'),{code:options.cancelError});remote.set(o.clientOrderId,{...o,status:'CANCELED'});if(options.cancelTimeout)throw Object.assign(Error('timeout'),{code:'ETIMEDOUT'});},
        safetyWrite:async(params,_p,purpose)=>{posts.push(params);assert.equal(orders.find(o=>o.clientOrderId===params.newClientOrderId).status,'SUBMITTING');
          if(purpose==='SL'){
            assert.equal(remote.get(old.clientOrderId).status,'CANCELED');assert.equal(p.status,'OPEN_UNPROTECTED');assert.equal(p.currentStop,null);
            assert.equal(p.thesis.executionState.protectionsConfirmed,false);assert.equal(p.thesis.executionState.exposure,'UNPROTECTED');
            if(options.rejectStop||options.rejectCount&&posts.filter(p=>p.type==='STOP_MARKET').length<=options.rejectCount||options.rejectNewOnly&&Number(params.stopPrice)!==90)throw Object.assign(Error('rejected'),{code:'BINANCE_ORDER_REJECTED',binanceCode:-2021});
            const o={...old,...params,clientOrderId:params.newClientOrderId,orderId:'new'};
            if(!options.stopAbsent)remote.set(o.clientOrderId,o);
            if(options.stopTimeout||options.stopAbsent)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});return o;
          }
          assert.equal(params.reduceOnly,true);assert.equal(params.positionSide,'BOTH');assert.equal(params.quantity,'1');
          if(options.closeAbsent)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});
          const o={...params,clientOrderId:params.newClientOrderId,orderId:'close',status:'FILLED',executedQty:'1',avgPrice:'108'};remote.set(o.clientOrderId,o);remotePosition=null;trades.push({id:1,symbol:p.symbol,orderId:'close',side:'SELL',qty:'1'});
          if(options.closeTimeout)throw Object.assign(Error('timeout'),{code:'ORDER_UNCERTAIN'});return o;
        },
        safetyRead:async method=>method==='futuresPositionRisk'?(remotePosition?[remotePosition]:[]):method==='futuresUserTrades'?trades:method==='futuresAllOrders'?[...remote.values()].filter(o=>o.orderId==='close'):method==='futuresOpenOrders'?[]:[...remote.values()].filter(o=>o.status==='NEW')};
      const e=new Execution(b,{add:async(...args)=>events.push(args)}),controller=new StopReplacement(e);
      // Transport/backoff is tested separately. Fixtures advance lookups without
      // wall-clock sleeps and cannot load credentials or the production database.
      controller.resolve=async(p,id,algo,accept)=>{let remote=null;for(let attempts=1;attempts<=3;attempts++){remote=await b.safetyLookup(p.symbol,id,algo);if(remote&&accept(remote))return {remote,attempts};}return {remote,attempts:3};};
      return {p,e,b,controller,orders,remote,events,posts,cancels,old,replace:()=>e.exclusive(()=>controller.replace(p,101,'BREAK_EVEN'))};
    }
    test('1: cancel, confirm, submit, confirm; never claims OPEN_PROTECTED before reconciliation',async()=>{
      const f=fixture();assert.equal(await f.replace(),true);assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');assert.equal(f.p.currentStop,'101.0');assert.equal(f.p.status,'RECONCILING');assert.equal(f.posts.length,1);assert.equal(f.cancels.length,1);
      assert.deepEqual(f.events.filter(e=>e[0]==='SL_REPLACE_STATE').map(e=>e[3].state),['OLD_STOP_CANCEL_PENDING','OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING','NEW_STOP_CONFIRMED']);assert.ok(f.p.thesis.stopReplacement.protectionGapMs>=0);
    });
    for(const rejectStop of [false,true])test(`confirmed partial in RECONCILING uses the actual saga and preserves emergency handling (reject=${rejectStop})`,async()=>{
      const f=fixture({rejectStop});Object.assign(f.p,{status:'RECONCILING',partialTaken:true,strategy:'BREAKOUT',quantity:2,
        policySnapshot:{strategyPolicies:{BREAKOUT:{partialAtR:.8,breakEvenAtR:.8}}},exitState:{breakEven:{eligible:true,source:'PARTIAL_CONFIRMED'}}});
      f.orders.push(row({mode:'LIVE',positionId:f.p.id,kind:'PARTIAL',status:'FILLED',filledQuantity:1,exchangeOrderId:'partial'}));
      const success=await f.e.replaceLiveStop(f.p,101,'BREAK_EVEN');
      assert.equal(success,!rejectStop);assert.equal(f.cancels.length,1);
      if(rejectStop){assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.p.remainingQuantity,0);assert.equal(f.posts.length,4);assert.equal(f.p.exitState.breakEven.applied,undefined);}
      else{assert.equal(f.p.thesis.stopReplacement.state,'NEW_STOP_CONFIRMED');assert.equal(f.p.currentStop,'101.0');assert.equal(f.posts.length,1);}
      const count=f.posts.length;assert.equal(await f.e.replaceLiveStop(f.p,101,'BREAK_EVEN'),false);assert.equal(f.posts.length,count);
    });
    test('crossed BE is retryable before cancel, but invalid market evidence remains a hard failure',async()=>{
      const f=fixture();f.b.markPrice=async()=>({markPrice:'100'});
      await assert.rejects(f.replace(),{code:'INVALID_STOP_IMPROVEMENT',retryableBreakEven:true});
      assert.equal(f.cancels.length,0);assert.equal(f.posts.length,0);assert.equal(f.p.currentStop,90);assert.equal(f.old.status,'NEW');
      f.b.markPrice=async()=>({markPrice:'NaN'});
      await assert.rejects(f.replace(),{code:'INVALID_STOP_IMPROVEMENT',retryableBreakEven:false});assert.equal(f.cancels.length,0);
    });
    for(const code of ['-2011','ETIMEDOUT'])test(`2/3: old cancellation ${code} retains old protection and never POSTs NEW`,async()=>{
      const f=fixture({cancelError:code});if(code==='-2011')assert.equal(await f.replace(),false);else await assert.rejects(f.replace(),{code:'ORDER_UNCERTAIN'});
      assert.equal(f.posts.length,0);assert.equal(f.p.currentStop,90);assert.equal(f.remote.get(f.old.clientOrderId).status,'NEW');
    });
    test('cancellation timeout resolved by original identity allows one replacement',async()=>{const f=fixture({cancelTimeout:true});assert.equal(await f.replace(),true);assert.equal(f.posts.length,1);});
    for(const options of [{rejectStop:true},{stopAbsent:true},{rejectStop:true,closeTimeout:true}])test(`4/6/7/8: safety close ${JSON.stringify(options)}`,async()=>{
      const f=fixture(options);assert.equal(await f.replace(),false);assert.equal(f.posts.length,options.rejectStop?4:2);assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.p.status,'RECONCILING');assert.equal(f.p.remainingQuantity,0);assert.equal(f.p.closeReason,'SAFETY_CLOSE_STOP_REPLACE');assert.equal(f.orders.filter(o=>o.kind==='CLOSE').length,1);
      await f.controller.recover(f.p);assert.equal(f.posts.length,options.rejectStop?4:2);
    });
    test('5: STOP response timeout with confirmed active same ID does not close',async()=>{const f=fixture({stopTimeout:true});assert.equal(await f.replace(),true);assert.equal(f.posts.length,1);});
    test('9/11: ambiguous emergency close not executed requires manual review; restart never repeats POST',async()=>{
      const f=fixture({rejectStop:true,closeAbsent:true});await assert.rejects(f.replace(),{code:'SAFETY_CLOSE_FAILED'});assert.equal(f.p.status,'MANUAL_REVIEW_REQUIRED');const id=f.p.thesis.stopReplacement.closeClientOrderId;
      await assert.rejects(f.controller.recover(f.p),{code:'SAFETY_CLOSE_FAILED'});assert.equal(f.posts.length,4);assert.equal(f.p.thesis.stopReplacement.closeClientOrderId,id);assert.equal(f.p.currentStop,null);
    });
    for(const phase of ['PREPARED','OLD_STOP_CANCEL_PENDING','OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'])test(`restart ${phase}`,async()=>{
      const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');await f.controller.phase(f.p,phase);
      if(['OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'].includes(phase))f.remote.set(f.old.clientOrderId,{...f.old,status:'CANCELED'});
      if(phase==='NEW_STOP_SUBMITTING')await f.orders.find(o=>o.kind==='SL_REPLACE').update({status:'SUBMITTING'});
      if(phase==='OLD_STOP_CANCEL_PENDING')await assert.rejects(f.controller.recover(f.p),{code:'ORDER_UNCERTAIN'});else await f.controller.recover(f.p);
      assert.equal(f.posts.filter(p=>p.type==='STOP_MARKET').length,0);assert.equal(f.posts.filter(p=>p.type==='MARKET').length,['OLD_STOP_CANCELLED','NEW_STOP_SUBMITTING'].includes(phase)?1:0);
    });
    test('restart STOP POST with active new ID verifies without repeating POST',async()=>{const f=fixture({stopTimeout:true});await f.replace();const intent=f.p.thesis.stopReplacement;await f.controller.phase(f.p,'NEW_STOP_SUBMITTING');await f.controller.recover(f.p);assert.equal(f.posts.length,1);assert.equal(f.p.thesis.stopReplacement.clientOrderId,intent.clientOrderId);});
    test('12/13: concurrent tick and reconciliation gate prohibit two mutations',async()=>{
      const f=fixture();let release;const gate=new Promise(r=>release=r);f.b.safetyCancel=async o=>{await gate;f.remote.set(o.clientOrderId,{...o,status:'CANCELED'});};
      const first=f.replace();await new Promise(r=>setImmediate(r));await assert.rejects(f.replace(),{code:'EXECUTION_LOCKED'});release();await first;assert.equal(f.posts.length,1);
      f.e.reconciling=true;await assert.rejects(f.e.closeLiveFraction(f.p,.5),{code:'EXECUTION_LOCKED'});
    });
    test('14/15: stale callback cannot revive old STOP or partially close during replacement',async()=>{
      const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');assert.equal(active(f.p.thesis.stopReplacement),true);assert.equal(await f.e.replaceLiveStop(f.p,102),false);assert.equal(await f.e.closeLiveFraction(f.p,.5),false);assert.equal(f.posts.length,0);
    });
    test('preparation rejects non-improving, wrong trigger and out-of-filter prices BEFORE cancel',async()=>{
      for(const price of [89,110,1001]){const f=fixture();await assert.rejects(f.controller.prepare(f.p,price,'TRAILING'),{code:'INVALID_STOP_IMPROVEMENT'});assert.equal(f.cancels.length,0);assert.equal(f.orders.length,1);}
    });
    test('audit logging failure cannot abandon the gap after cancelling STOP',async()=>{
      const f=fixture({rejectStop:true});f.controller.events={add:async()=>{throw Error('audit offline');}};
      await f.replace();assert.equal(f.p.thesis.stopReplacement.state,'EMERGENCY_CLOSE_CONFIRMED');assert.equal(f.posts.length,4);
    });
    test('safety transport uses current algo API identity and one POST on deterministic rejection',async()=>{
      const Binance=service('binance'),calls=[],b=new Binance({},null),p={id:7,symbol:'BNBUSDT',mode:'LIVE',side:'LONG',remainingQuantity:1};
      resetModels({Order:{findOne:async()=>({status:'SUBMITTING'})}});b.assertTrading=async()=>{};
      b.get=async()=>({futuresOrder:async params=>{calls.push(params);throw Object.assign(Error('trigger'),{code:-2021});},futuresCancelOrder:async params=>{calls.push(params);return {code:200};},futuresGetAlgoOrder:async({clientAlgoId})=>({algoId:'1',clientAlgoId,symbol:p.symbol,orderType:'STOP_MARKET',algoStatus:'NEW',triggerPrice:'101',closePosition:true,workingType:'MARK_PRICE',side:'SELL'})});
      await assert.rejects(b.safetyWrite({symbol:p.symbol,newClientOrderId:'BOTV3_7_SL_REPLACE_one',type:'STOP_MARKET',closePosition:true,positionSide:'BOTH',side:'SELL',workingType:'MARK_PRICE',stopPrice:'101'},p,'SL'),{code:'BINANCE_ORDER_REJECTED',binanceCode:-2021});
      assert.equal(calls.length,1);assert.equal(calls[0].clientAlgoId,'BOTV3_7_SL_REPLACE_one');
      await b.safetyCancel({symbol:p.symbol,clientOrderId:'BOTV3_7_SL_old',algo:true},p);assert.equal(calls[1].clientAlgoId,'BOTV3_7_SL_old');
      const order=await b.safetyLookup(p.symbol,'BOTV3_7_SL_REPLACE_one',true);assert.equal(order.status,'NEW');assert.equal(order.stopPrice,'101');
    });
    test('resolution window stays bounded and never posts when the identity remains absent',async()=>{
      const f=fixture();await f.controller.prepare(f.p,101,'BREAK_EVEN');const controller=new StopReplacement(f.e),started=Date.now();
      const result=await controller.resolve(f.p,'absent',true,()=>false);assert.equal(result.remote,null);assert.equal(result.attempts,3);assert.ok(Date.now()-started>=2900);assert.ok(Date.now()-started<4500);assert.equal(f.posts.length,0);
    });
    test('recovery failure on one position does not prevent reconciliation of others',async()=>{
      const f=fixture({rejectStop:true,closeAbsent:true});await assert.rejects(f.replace(),{code:'SAFETY_CLOSE_FAILED'});
      f.e.reconciling=true;const errors=await f.e.recoverStopReplacements();assert.equal(errors.length,1);assert.equal(errors[0].code,'SAFETY_CLOSE_FAILED');assert.equal(f.posts.length,4);
      assert.equal(f.events.filter(e=>e[0]==='UNPROTECTED_CLOSE_FAILED').length,1);
    });
    test('restart observes flat without claiming an emergency fill before accounting proves it',async()=>{
      const f=fixture({rejectStop:true,closeAbsent:true});await assert.rejects(f.replace(),{code:'SAFETY_CLOSE_FAILED'});
      const read=f.b.safetyRead;f.b.safetyRead=async(method,args)=>method==='futuresPositionRisk'?[]:read(method,args);
      await f.controller.recover(f.p);assert.equal(f.p.thesis.stopReplacement.state,'EXCHANGE_FLAT_ACCOUNTING_PENDING');assert.equal(f.p.thesis.stopReplacement.closeFillConfirmed,false);assert.equal(f.p.status,'RECONCILING');assert.equal(f.posts.length,4);
      assert.equal(f.p.closeReason,'SAFETY_CLOSE_STOP_REPLACE');
      assert.equal(f.events.filter(e=>e[0]==='SAFETY_POSITION_CLOSED').length,0);
    });
    test('two partial callbacks cannot submit concurrent orders or repeat a confirmed partial',async()=>{
      const f=fixture();f.p.partialTaken=false;let posts=0,release;const gate=new Promise(r=>release=r);f.b.qQty=async(_s,q)=>String(q);
      f.e.order=async()=>{posts++;await gate;return {remote:{status:'FILLED',executedQty:'.5'}};};
      const first=f.e.closeLiveFraction(f.p,.5);await new Promise(r=>setImmediate(r));await assert.rejects(f.e.closeLiveFraction(f.p,.5),{code:'EXECUTION_LOCKED'});release();await first;
      assert.equal(await f.e.closeLiveFraction(f.p,.5),false);assert.equal(posts,1);assert.equal(f.p.remainingQuantity,.5);
    });

    test('definitive rejection retries with a fresh identity; a second rejection can restore the old STOP',async()=>{
      let f=fixture({rejectCount:1});assert.equal(await f.replace(),true);assert.equal(f.posts.length,2);assert.equal(f.p.currentStop,'101.0');assert.notEqual(f.posts[0].newClientOrderId,f.posts[1].newClientOrderId);
      f=fixture({rejectNewOnly:true});assert.equal(await f.replace(),true);assert.equal(Number(f.p.currentStop),90);assert.equal(f.posts.length,3);assert.equal(f.p.thesis.stopReplacement.reason,'RESTORE_PREVIOUS_STOP');assert.equal(f.p.exitState.stopUpdates.some(u=>u.reason==='BREAK_EVEN'),false);
    });

    test('legacy positions without namespaces still use distinct repair identities',async()=>{
      const f=fixture({rejectNewOnly:true});delete f.p.thesis.orderNamespace;assert.equal(await f.replace(),true);assert.equal(new Set(f.posts.map(p=>p.newClientOrderId)).size,3);assert.equal(Number(f.p.currentStop),90);
    });

  },
});
