const {test}=require('node:test'),assert=require('node:assert/strict');
const {service,currentPolicy,resetModels}=require('./helpers'),fx=require('../test-support/causal-fixture'),fixture=require('../test-support/continuation-fixture');
const {datetimeOpportunities}=require('../test-support/datetime-opportunities');
const refs=service('structural-references'),objectives=service('pullback-objective'),fees=service('live-fees'),alpha=service('alpha');
const exchange={tick:'0.0001',step:'0.001',filters:[{filterType:'PRICE_FILTER',tickSize:'0.0001'},{filterType:'LOT_SIZE',stepSize:'0.001',minQty:'0.001',maxQty:'100000'}]};
const economic=(op,p,now,extra={})=>fees.economicViability(op,p,{mode:'PAPER',quantity:10,exchange,now,...extra});
for(const side of ['LONG','SHORT']){
 test(side+': return remains first choice even with a farther independent objective available',()=>{
  const engine=new(service('strategies').StrategyEngine)(),p=currentPolicy(),now=fx.at+120000;
  const f=fixture.frames(side,now),q=side==='LONG'?1:-1,regime={name:q>0?'TREND_UP':'TREND_DOWN',confidence:95};let op;
  for(const [i,price]of [108,102.4,103.6].entries()){fx.update(f,q>0?price:200-price,now-2000+i*1000);op=engine.detect('TESTUSDT',regime,f,fx.market,p,now-2000+i*1000).find(o=>o.strategy==='TREND_PULLBACK')||op;}
  assert.ok(op);assert.equal(op.targetSelection.basis,objectives.RETURN);assert.equal(op.referenceTarget,q>0?108:92);
  assert.equal(economic(op,p,now).accepted,true);assert.equal(op.targetSelection.returnAssessment.accepted,true);
 });
 for(const local of [false,true])test(side+': '+(local?'local reclaim':'classic ROC')+' selects a known continuation, keeps stop, costs and required net ratio',()=>{
  const x=fixture.setup(side,{local});assert.ok(x.op,JSON.stringify(x.result.outcomes));const o=x.op,e=o.setupEvidence,r=o.targetSelection.reference;
  assert.equal(o.strategy,'TREND_PULLBACK');assert.equal(o.targetSelection.basis,objectives.CONTINUATION);
  assert.equal(r.price,x.q>0?112.4:87.6);assert.equal(r.timeframe,'1h');assert.equal(r.source,refs.CONTINUATION_VERSION);
  assert.ok(r.knownAt<e.peakAt&&e.peakAt<e.extremeAt&&e.extremeAt<o.timestamp);
  assert.ok(r.prominenceAtr>=1.5||r.tests>=2);assert.equal(o.stopPrice,(local?e.recoveryProof.retest.price:e.extreme)-x.q*.45*e.atr5m);
  assert.equal(o.targetSelection.returnAssessment.accepted,false);assert.equal(o.targetSelection.continuationAssessment.accepted,true);
  assert.equal(alpha.revalidate(o,x.regime,x.f,x.policy,x.now).valid,true);
  const net=economic(o,x.policy,x.now);assert.equal(net.accepted,true,JSON.stringify(net.evidence));assert.ok(net.evidence.netOutcomes.netGainLossRatio>=1.5);
  assert.equal(net.evidence.continuationProtection.valid,true);assert.ok(x.q*(e.peak-net.evidence.exitPlan.partialPrice)>0);
  assert.ok(x.q*(e.peak-net.evidence.exitPlan.costAdjustedBreakEvenPrice)>0);
  const score=service('scoring').score(o,{policy:x.policy,mode:'PAPER',economicContext:{quantity:10,exchange,now:x.now}});
  assert.ok(score.score>=70,score.score);if(local)assert.equal(e.confirmationPath,'LOCAL_RETEST_RECLAIM');
  console.log(JSON.stringify({side,local,entry:o.entryReference,stop:o.stopPrice,target:o.referenceTarget,referenceTimeframe:r.timeframe,netRR:net.evidence.netOutcomes.netGainLossRatio,score:score.score}));
 });
 for(const tf of ['5m','15m','1h','4h'])test(side+': corroborated intermediate obstacle in '+tf+' cannot be skipped',()=>{
  const x=fixture.setup(side,{change(f,now){f[tf==='5m'?'5mClosed':tf]=fixture.frame(tf,side,now,{resistance:109});}});
  assert.ok(x.op);assert.equal(x.op.targetSelection.basis,objectives.RETURN);
  assert.equal(economic(x.op,x.policy,x.now).accepted,false);assert.ok(x.op.targetSelection.continuationAssessment.reason);
 });
 test(side+': corroborated previous peak/trough prevents continuation, including its zone',()=>{
  const x=fixture.setup(side,{change(f,now){f['5mClosed']=fixture.frame('5m',side,now,{resistance:108});}});
  assert.ok(x.op);assert.equal(x.op.targetSelection.continuationAssessment.reason,'PULLBACK_PRIOR_EXTREME_CORROBORATED');
  assert.equal(economic(x.op,x.policy,x.now).accepted,false);
 });
 test(side+': independent objective alone is insufficient when partial/protection would cross the previous extreme',()=>{
  const x=fixture.setup(side,{prices:[108,102.4,105.8]});assert.ok(x.op);
  assert.equal(x.op.targetSelection.basis,objectives.RETURN);assert.equal(x.op.targetSelection.status,'NO_ADMISSIBLE_TARGET');
  const original=x.op.targetSelection.continuationAssessment;
  assert.ok(['PULLBACK_PROTECTION_BEFORE_EXTREME_REQUIRED','NET_RISK_REWARD_INSUFFICIENT'].includes(original.reason),original.reason);
  // Force a structurally recorded, farther candidate through the shared cost
  // calculation to isolate the protection gate without weakening net R.
  const good=fixture.setup(side).op,shifted={...good,entryReference:x.q>0?105.7:94.3,referenceTarget:x.q>0?115.9:84.1};
  shifted.targetSelection={...good.targetSelection,reference:fixture.frame('1h',side,x.now,{resistance:115.9}).continuationStructure.references.find(r=>r.side===(x.q>0?'RESISTANCE':'SUPPORT'))};
  shifted.exitTargetConstraint={price:shifted.referenceTarget,knownAt:good.targetSelection.reference.knownAt,observedAt:x.now};
  const blocked=economic(shifted,x.policy,x.now);assert.equal(blocked.reason,'PULLBACK_PROTECTION_BEFORE_EXTREME_REQUIRED');
 });
 test(side+': first reference with insufficient net R cannot be replaced by a farther attractive reference',()=>{
  const x=fixture.setup(side,{change(f,now){f['1h']=fixture.frame('1h',side,now,{resistance:109.5});f['4h']=fixture.frame('4h',side,now,{resistance:112.4});}});
  assert.ok(x.op);assert.equal(x.op.targetSelection.basis,objectives.RETURN);
  assert.equal(x.op.targetSelection.continuationAssessment.reason,'NET_RISK_REWARD_INSUFFICIENT');
  assert.equal(x.op.targetSelection.continuationAssessment.reference.price,x.q>0?109.5:90.5);
 });
 test(side+': missing/future/unconfirmed references never provide an unobstructed path',()=>{
  for(const change of [
   f=>{delete f['4h'].continuationStructure;},
   f=>{f['1h'].continuationStructure.references[0].knownAt=fx.at+86400000;},
   f=>{const r=f['1h'].continuationStructure.references[0];r.prominenceAtr=.4;r.tests=1;},
   f=>{f['1h'].continuationStructure.references=[];},
  ]){
   const x=fixture.setup(side,{change(f,_at,i){if(i===2)change(f);}});assert.ok(x.op);
   assert.equal(x.op.targetSelection.basis,objectives.RETURN);assert.equal(economic(x.op,x.policy,x.now).accepted,false);
  }
 });
 test(side+': no target beyond the existing exit cap is manufactured or clipped to an unreferenced R price',()=>{
  const x=fixture.setup(side,{change(f,now){f['1h']=fixture.frame('1h',side,now,{resistance:118});}});
  assert.ok(x.op);assert.equal(x.op.targetSelection.continuationAssessment.reason,'PULLBACK_CONTINUATION_BEYOND_EXIT_CAP');
  assert.equal(x.op.referenceTarget,x.q>0?108:92);
 });
 test(side+': revalidation detects loss of reference, new obstacle, current recovery and volatility deterioration without moving geometry',()=>{
  const x=fixture.setup(side),o=x.op;assert.ok(o);const geometry=JSON.stringify({target:o.referenceTarget,stop:o.stopPrice,id:o.id,until:o.validUntil,selection:o.targetSelection});
  for(const [change,reason]of [
   [f=>{f['1h'].continuationStructure.references=[];},'PULLBACK_OBJECTIVE_REFERENCE_LOST'],
   [f=>{f['15m']=fixture.frame('15m',side,x.now,{resistance:109});},'PULLBACK_CONTINUATION_OBSTRUCTED'],
   [f=>{f['5m'].rsi=x.q>0?20:80;},'CONTINUATION_MOMENTUM_LOST'],
   [f=>{f['5m'].close=x.q>0?102.5:97.5;},'PULLBACK_RECOVERY_LOST'],
   [f=>{f['5m'].atr*=4;},'FROZEN_STOP_NOISE_INSUFFICIENT'],
  ]){
   const f=structuredClone(x.f);change(f);const result=alpha.revalidate(o,x.regime,f,x.policy,x.now);
   assert.equal(result.valid,false);assert.ok(result.reason.includes(reason),result.reason);
   if(reason==='PULLBACK_CONTINUATION_OBSTRUCTED'){
    assert.equal(result.viabilityEvidence.objective.obstacle.price,x.q>0?109:91);
    assert.equal(result.viabilityEvidence.objective.obstacle.timeframe,'15m');
   }
  }
  assert.equal(JSON.stringify({target:o.referenceTarget,stop:o.stopPrice,id:o.id,until:o.validUntil,selection:o.targetSelection}),geometry);
 });
 test(side+': no chase through the old extreme; exact quantity, adverse actual fill and costs retain their final gates',()=>{
  const x=fixture.setup(side),o=x.op;assert.ok(o);
  const f=structuredClone(x.f);f['5m'].close=o.setupEvidence.peak+x.q*.01;
  assert.equal(alpha.revalidate(o,x.regime,f,x.policy,x.now).valid,false);
  assert.equal(economic(o,x.policy,x.now,{quantity:.001}).accepted,false);
  assert.equal(economic(o,{...x.policy,liveFeeEstimatePct:2},x.now).accepted,false);
  assert.equal(economic(o,x.policy,x.now,{fillPrice:o.setupEvidence.peak-x.q*.01}).accepted,false);
  const protection=service('live-orders').entryProtection(o,exchange);
  assert.ok(x.q*(protection.targetPrice-o.targetSelection.reference.price)<=1e-10);
 });
 test(side+': missing/altered frozen continuation proof cannot masquerade as a return setup',()=>{
  const x=fixture.setup(side),o=x.op;
  for(const change of [
   copy=>{delete copy.targetSelection;delete copy.featuresSnapshot.targetSelection;},
   copy=>{copy.targetSelection.reference.knownAt=o.timestamp+1;},
   copy=>{copy.targetSelection.reference.timeframe='5m';},
   copy=>{copy.referenceTarget+=x.q;copy.exitTargetConstraint.price=copy.referenceTarget;},
  ]){
   const copy=structuredClone(o);change(copy);
   assert.equal(alpha.revalidate(copy,x.regime,x.f,x.policy,x.now).valid,false);
   assert.equal(economic(copy,x.policy,x.now).accepted,false);
  }
 });
 test(side+': an opposite-role zone ahead is still an obstacle, never assumed harmless after an intrabar crossing',()=>{
  const x=fixture.setup(side),rows=fixture.bars('15m','LONG',x.now);
  for(const c of rows)for(const k of ['open','high','low','close'])c[k]+=10;
  rows[108].low=109;
  const source=x.q>0?rows:rows.map(c=>({...c,open:200-c.open,close:200-c.close,high:200-c.low,low:200-c.high}));
  const structure=service('features').calculate(source,{now:x.now,durationMs:900000}).continuationStructure;
  const opposite=structure.references.find(r=>r.side===(x.q>0?'SUPPORT':'RESISTANCE')&&r.price===(x.q>0?109:91));assert.ok(opposite);
  x.f['15m'].continuationStructure=structure;
  const result=objectives.revalidate(x.op,x.f,x.policy,x.now);assert.equal(result.valid,false);assert.equal(result.reason,'PULLBACK_CONTINUATION_OBSTRUCTED');
  assert.equal(result.obstacle.side,opposite.side);
 });
 test(side+': a previously broken level remains a potential obstacle and cannot become a continuation objective',()=>{
  const x=fixture.setup(side),rows=fixture.bars('15m','LONG',x.now,{resistance:109,index:100});
  Object.assign(rows[110],{open:104,high:111,low:103,close:110.5});
  const source=x.q>0?rows:rows.map(c=>({...c,open:200-c.open,close:200-c.close,high:200-c.low,low:200-c.high}));
  const structure=service('features').calculate(source,{now:x.now,durationMs:900000}).continuationStructure;
  const broken=structure.references.find(r=>r.price===(x.q>0?109:91));assert.ok(broken?.brokenAt);
  x.f['15m'].continuationStructure=structure;
  const result=objectives.revalidate(x.op,x.f,x.policy,x.now);assert.equal(result.valid,false);assert.equal(result.reason,'PULLBACK_CONTINUATION_OBSTRUCTED');
  const a={...x.op,referenceTarget:x.op.setupEvidence.peak,targetCandidates:[x.op.setupEvidence.peak],exitTargetConstraint:{price:x.op.setupEvidence.peak,knownAt:x.now,observedAt:x.now}};
  delete a.targetSelection;a.featuresSnapshot={...a.featuresSnapshot,targetSelection:undefined};
  const selected=objectives.choose(a,x.f,fx.market,x.policy,x.now);
  assert.equal(selected.targetSelection.basis,objectives.RETURN);assert.equal(selected.targetSelection.continuationAssessment.reason,'PULLBACK_CONTINUATION_NOT_INDEPENDENT');
 });
}

for(const tf of ['5m','15m','1h','4h'])test(tf+': objective proof comes from closed OHLC; future bars/current candle cannot manufacture earlier confirmation',()=>{
 const now=fx.at+120000,rows=fixture.bars(tf,'LONG',now,{resistance:112.4}),duration=refs.durations[tf];
 const reference=service('features').calculate(rows,{now,durationMs:duration}).continuationStructure.references.find(r=>r.price===112.4);assert.ok(reference);
 assert.equal(reference.timeframe,tf);assert.ok(reference.knownAt<=now);
 const before=rows[109].openTime+duration-1;
 const partial=service('features').calculate(rows,{now:before,durationMs:duration}).continuationStructure;
 assert.equal(partial.references.some(r=>r.price===112.4),false);
 const future=[...rows,{openTime:Math.floor(now/duration)*duration,open:104,close:104,high:1000,low:1,volume:99999}];
 const after=service('features').calculate(future,{now,durationMs:duration}).continuationStructure;
 assert.deepEqual(after.references,service('features').calculate(rows,{now,durationMs:duration}).continuationStructure.references);
});

test('closed structural evidence is reused during intrabar indicator updates and never renewed by its reception time',()=>{
 const now=fx.at+120000,rows=fixture.bars('5m','LONG',now,{resistance:112.4}),open=Math.floor(now/300000)*300000;
 rows.push({openTime:open,open:104.8,close:104.8,high:105,low:104.5,volume:100});
 const cache=new(service('feature-cache'))(),a=cache.get('TEST:5m',rows,300000,now);
 rows.at(-1).close=104.9;const b=cache.get('TEST:5m',rows,300000,now+100);
 assert.equal(a.continuationStructure,b.continuationStructure);assert.equal(b.continuationStructure.lastClosedAt,open);
 assert.equal(JSON.stringify(a.continuationStructure).includes('closedSignature'),false);
});

test('a gap, duplicate or malformed closed bar cannot prove an empty path',()=>{
 const now=fx.at+120000,source=fixture.bars('1h','LONG',now,{resistance:112.4});
 for(const transform of [rows=>rows.filter((_,i)=>i!==70),rows=>[...rows,rows[70]],rows=>{rows[70].high=rows[70].low-1;return rows;}]){
  const f=service('features').calculate(transform(structuredClone(source)),{now,durationMs:3600000});
  assert.equal(f.continuationStructure.valid,false);
 }
});

test('a reference only confirmed during the correction is not an independent continuation objective',()=>{
 const x=fixture.setup(),o=structuredClone(x.op),f=structuredClone(x.f);
 const r=f['1h'].continuationStructure.references.find(r=>r.side==='RESISTANCE');r.knownAt=o.setupEvidence.peakAt+1;
 o.referenceTarget=o.setupEvidence.peak;o.targetCandidates=[o.referenceTarget];o.exitTargetConstraint={price:o.referenceTarget,knownAt:x.now,observedAt:x.now};
 delete o.targetSelection;delete o.featuresSnapshot.targetSelection;
 const result=objectives.choose(o,f,fx.market,x.policy,x.now);
 assert.equal(result.targetSelection.basis,objectives.RETURN);assert.equal(result.targetSelection.continuationAssessment.reason,'PULLBACK_CONTINUATION_NOT_INDEPENDENT');
});

test('temporary missing closed context pauses continuation and recovers without changing identity, objective or TTL',()=>{
 const x=fixture.setup('LONG',{now:fx.at+299000}),o=x.op;assert.ok(o);
 const later=x.now+2000;fx.update(x.f,x.f['5m'].close,later);
 const unavailable=alpha.checks(o,x.regime,x.f,x.policy,later);
 assert.equal(unavailable.valid,false);assert.equal(unavailable.transient,true);assert.ok(unavailable.reasons.includes('PULLBACK_OBJECTIVE_CONTEXT_UNAVAILABLE'));
 x.f['5mClosed']=fixture.frame('5m','LONG',later);
 const valid=alpha.revalidate(o,x.regime,x.f,x.policy,later);assert.equal(valid.valid,true,JSON.stringify(valid));
 assert.equal(valid.opportunity.id,o.id);assert.equal(valid.opportunity.referenceTarget,o.referenceTarget);assert.equal(valid.opportunity.validUntil,o.validUntil);
});

test('small prices and scientific ticks retain the independent objective and prohibit even one favorable tick beyond it',()=>{
 const x=fixture.setup(),o=structuredClone(x.op),scale=1e-5,tick='0.00000000001';
 for(const k of ['entryReference','stopPrice','invalidationPrice','referenceTarget'])o[k]*=scale;
 o.targetCandidates=o.targetCandidates.map(p=>p*scale);o.exitTargetConstraint.price*=scale;
 for(const k of ['peak','extreme','depth','minimumDepth','minimumRecovery','atr5m'])o.setupEvidence[k]*=scale;
 o.targetSelection.reference.price*=scale;o.targetSelection.reference.atrAtConfirmation*=scale;
 o.featuresSnapshot={...o.featuresSnapshot,setupEvidence:o.setupEvidence,targetSelection:o.targetSelection,exchangeFilters:[{filterType:'PRICE_FILTER',tickSize:tick}]};
 const contract={tick,step:'1',filters:[{filterType:'PRICE_FILTER',tickSize:tick},{filterType:'LOT_SIZE',stepSize:'1',minQty:'1'}]};
 const valid=fees.economicViability(o,x.policy,{mode:'PAPER',quantity:100000,exchange:contract,now:x.now});assert.equal(valid.accepted,true,JSON.stringify(valid.evidence));
 assert.ok(valid.evidence.targetPrice>0);assert.ok(valid.evidence.targetPrice<=o.targetSelection.reference.price);
 const wrong=structuredClone(o);wrong.referenceTarget+=Number(tick);wrong.exitTargetConstraint.price=wrong.referenceTarget;
 const blocked=fees.economicViability(wrong,x.policy,{mode:'PAPER',quantity:100000,exchange:contract,now:x.now});
 assert.equal(blocked.accepted,false);assert.equal(blocked.reason,'PULLBACK_OBJECTIVE_REFERENCE_INVALID');
});

function persisted(t,side='LONG'){
 let now=fx.at+120347;t.mock.method(Date,'now',()=>now);
 const x=fixture.setup(side,{now}),store=datetimeOpportunities(),bot={mode:'PAPER',state:'RUNNING',settlementAsset:'USDT',paperGeneration:1,revision:1,policy:x.policy};
 resetModels({Opportunity:store.model});const engine=Object.create(service('engine').prototype);
 Object.assign(engine,{strategies:x.engine,universe:new Map([[x.op.symbol,{...fx.market,eligible:true}]]),features:new Map([[x.op.symbol,x.f]]),config:async()=>bot,
  market:{books:new Map(),fresh:()=>true,timeframeFresh:()=>true,diagnose:()=>({fresh:true}),features:()=>x.f},
  opportunities:new Map(),opportunityHandoffs:new Set(),observationJobs:new Set(),logger:{error:()=>{}}});
 const op=service('scoring').score(x.op,{policy:x.policy,mode:'PAPER'});
 return {...x,op,store,bot,engine,advance(value){now=value;fx.update(x.f,x.f['5m'].close,now);}};
}

for(const side of ['LONG','SHORT']){
 test(side+': persisted objective proof survives DATETIME(0), restart, temporary loss and fresh revalidation',async t=>{
  const x=persisted(t,side),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
  const until=record.validUntil.getTime(),choice=structuredClone(x.op.targetSelection);
  assert.notEqual(record.detectedAt.getTime(),x.op.timestamp);assert.deepEqual(record.features.targetSelection,choice);
  const detail=service('decision-view').detail(record.toJSON());assert.equal(detail.strategy,'TREND_PULLBACK');
  assert.deepEqual(detail.timeline.find(e=>e.type==='OPPORTUNITY_CREATED').evidence.targetSelection,choice);
  x.advance(x.now+1000);x.engine.strategies=new(service('strategies').StrategyEngine)();
  await x.engine.restoreStrategyEpisodes(x.op.symbol,x.bot);
  const restored=x.engine.strategies.alphaPending.get(x.op.symbol+':TREND_PULLBACK').raw;
  assert.equal(restored.id,x.op.id);assert.equal(restored.validUntil,until);assert.deepEqual(restored.targetSelection,choice);
  const rsi=x.f['5m'].rsi;x.f['5m'].rsi=x.q>0?20:80;
  assert.equal(x.engine.strategies.detect(x.op.symbol,x.regime,x.f,fx.market,x.policy,Date.now()).some(o=>o.strategy==='TREND_PULLBACK'),false);
  x.f['5m'].rsi=rsi;x.advance(x.now+2000);
  const resumed=x.engine.strategies.detect(x.op.symbol,x.regime,x.f,fx.market,x.policy,Date.now()).find(o=>o.strategy==='TREND_PULLBACK');
  assert.ok(resumed);assert.equal(resumed.id,x.op.id);assert.deepEqual(resumed.targetSelection,choice);assert.equal(resumed.validUntil,until);
  assert.equal(x.engine.validateOpportunity(resumed,x.policy,'PAPER').valid,true);
  await x.engine.persistOpportunity(resumed,'WATCHING',x.bot);assert.equal(x.store.rows.length,1);
 });
 test(side+': a later candidate cannot switch an active return episode to continuation or change its frozen score evidence',async t=>{
  const x=persisted(t,side),f=structuredClone(x.f);delete f['4h'].continuationStructure;
  const raw={...x.op,referenceTarget:x.op.setupEvidence.peak,targetCandidates:[x.op.setupEvidence.peak],exitTargetConstraint:{price:x.op.setupEvidence.peak,knownAt:x.now,observedAt:x.now}};
  const a=objectives.choose(raw,f,fx.market,x.policy,x.now);
  assert.equal(a.targetSelection.basis,objectives.RETURN);
  const scored=service('scoring').score(a,{policy:x.policy,mode:'PAPER'}),record=await x.engine.persistOpportunity(scored,'WATCHING',x.bot);
  x.advance(x.now+1000);const next=structuredClone(x.op);next.id+=':recreated';next.validUntil+=1000;
  x.engine.strategies.alphaPending.set(x.op.symbol+':TREND_PULLBACK',{raw:next});
  await x.engine.persistOpportunity(next,'WATCHING',x.bot);
  assert.equal(next.dbId,record.id);assert.equal(x.store.rows.length,1);assert.equal(next.validUntil,record.validUntil.getTime());
  assert.equal(next.targetSelection.basis,objectives.RETURN);assert.equal(next.referenceTarget,x.op.setupEvidence.peak);
  assert.equal(next.scoreSnapshot.input.featuresSnapshot.targetSelection.basis,objectives.RETURN);
  assert.equal(next.scoreSnapshot.input.scoreEconomics.targetPrice,x.op.setupEvidence.peak);
  assert.equal(x.engine.strategies.alphaPending.get(x.op.symbol+':TREND_PULLBACK').raw.targetSelection.basis,objectives.RETURN);
 });
 test(side+': terminal/expired continuation cannot rearm with another target, variant or TTL on the same anchors',async t=>{
  const x=persisted(t,side),record=await x.engine.persistOpportunity(x.op,'WATCHING',x.bot);
  await x.engine.finalizeOpportunity(x.op,'INVALIDATED',{},null,'reference invalidated');
  for(const delta of [1000,301000]){
   x.advance(x.now+delta);const next=structuredClone(x.op);next.id+=':new';next.validUntil=Date.now()+300000;
   next.targetSelection.basis=objectives.RETURN;next.referenceTarget=x.op.setupEvidence.peak;
   await x.engine.persistOpportunity(next,'WATCHING',x.bot);
   assert.equal(next.lifecycleTerminal,true);assert.equal(x.store.rows.length,1);assert.equal(x.store.rows[0].validUntil.getTime(),record.validUntil.getTime());
  }
  assert.equal(alpha.restore(await x.store.model.findByPk(record.id),Date.now()),null);
 });
}

test('config, three strategy identities and all financial rules are unchanged by automatic objective selection',()=>{
 const p=currentPolicy(),before=structuredClone(p),x=fixture.setup();
 assert.equal(x.op.strategy,'TREND_PULLBACK');assert.deepEqual(currentPolicy(),before);
 assert.deepEqual(Object.keys(p.strategyPolicies).sort(),['BREAKOUT','MEAN_REVERSION','TREND_PULLBACK']);
 assert.equal(p.minScore,70);assert.equal(p.minRiskReward,1.2);
 assert.deepEqual(Object.fromEntries(['partialAtR','partialFraction','targetR','breakEvenAfterPartial','maxHoldingMinutes'].map(k=>[k,p.strategyPolicies.TREND_PULLBACK[k]])),
  {partialAtR:.75,partialFraction:.25,targetR:2.5,breakEvenAfterPartial:true,maxHoldingMinutes:180});
});

for(const side of ['LONG','SHORT'])for(const localRecovery of [false,true])test(side+' '+(localRecovery?'local':'classic')+': continuation reaches real PAPER Score/Risk/depth/fill/protection/partial/BE/close',async()=>{
 const result=await require('../test-support/stable-paper-flow').runPaperFlow({side,localRecovery,continuation:true,datetimeRoundTrip:true,decisionFlow:true});
 assert.equal(result.closedPosition.strategy,'TREND_PULLBACK');assert.equal(result.closedPosition.status,'CLOSED');
 assert.equal(result.openPosition.thesis.opportunity.targetSelection.basis,objectives.CONTINUATION);
});

for(const side of ['LONG','SHORT'])test(side+': an unfilled continuation target does not extend the 180-minute PAPER deadline',async()=>{
 const result=await require('../test-support/stable-paper-flow').runPaperFlow({side,continuation:true,datetimeRoundTrip:true,decisionFlow:true,timedExit:true});
 assert.equal(result.closedPosition.closeReason,'TIME_STOP');assert.equal(result.closedPosition.policySnapshot.strategyPolicies.TREND_PULLBACK.maxHoldingMinutes,180);
 assert.equal(result.closedPosition.targetPrice,result.openPosition.targetPrice);assert.equal(result.closedPosition.stopPrice,result.openPosition.stopPrice);
});
