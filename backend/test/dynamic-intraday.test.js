const {test}=require('node:test'),assert=require('node:assert/strict');
const {service}=require('./helpers'),x=require('../test-support/scalping-fixture'),s=service('scalping');
const strategy=()=>new(service('strategies').StrategyEngine)();
test('current contract is unique; an old scalping policy needs explicit adoption without snapshot conversion',()=>{
 const p=x.policy(),old=structuredClone(p);old.strategyModel='LOCAL_SCALP_V1';
 const before=JSON.stringify(old),u=service('strategy-policy-update');assert.equal(u.readiness(old).ready,false);
 assert.equal(u.configuration(old).strategyPolicies.TREND_PULLBACK.minScore,52);assert.equal(JSON.stringify(old),before);
 assert.equal(u.updatedPolicy(old).strategyModel,s.MODEL);assert.equal(p.marginReservePct,20);assert.equal(p.positionMarginTargetPct,30);
});
for(const side of ['LONG','SHORT'])test(`${side}: macro bias supports a moderate closed local trend, never a lateral market or strong opposition`,()=>{
 const {f,p}=x.opportunity('TREND_PULLBACK',side);f['5mClosed'].local.efficiency=.24;
 assert.equal(s.context(f,p,side).valid,true);f['5mClosed'].local.efficiency=.18;assert.equal(s.context(f,p,side).valid,false);
 f['5mClosed'].local.efficiency=.6;const sign=side==='LONG'?1:-1;f['1h'].ema20Slope=-sign*.4;f['1h'].directionalEfficiency=.6;
 assert.equal(s.context(f,p,side).valid,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: observed 60s correction with legitimate support is allowed; old 90s/0.5/1.5 constraints reject it`,()=>{
 const e=strategy(),p=x.policy(),f=x.frames('TREND_PULLBACK',side),sign=side==='LONG'?1:-1;
 f['5mClosed'].local[side==='LONG'?'swingLow':'swingHigh']=100+sign*.3;
 f['5mClosed'].local[side==='LONG'?'impulseLongAtr':'impulseShortAtr']=1.2;
 const selected={strategy:'TREND_PULLBACK',direction:side},at=x.now,price=n=>{f['5m'].close=100+sign*n;};
 price(1);s.createSignal(e,'INDEPENDENTUSDT',selected,s.classify(f,p),f,x.market,p,at);
 price(-.1);assert.equal(s.createSignal(e,'INDEPENDENTUSDT',selected,s.classify(f,p),f,x.market,p,at+30000).opportunity,undefined);
 x.certificate(f,at+120000,side,100+sign*.55);
 price(.501);const r=s.createSignal(e,'INDEPENDENTUSDT',selected,s.classify(f,p),f,x.market,p,at+90000);
 assert.ok(r.opportunity,r.reason);assert.equal(r.setupTrace.pullbackDurationMs,60000);assert.ok(r.setupTrace.depthAtr>=.4);
 assert.ok(r.setupTrace.pullbackDurationMs<90000);assert.ok(r.setupTrace.depthAtr<=1.4);assert.ok(1.2<1.5);
 assert.equal(r.opportunity.localSetup.invalidationLevel,100-sign*.1);
 assert.ok(service('live-fees').economicViability(r.opportunity,p,{now:at+90000}).accepted);
});
for(const side of ['LONG','SHORT'])test(`${side}: a two-close reclaim replaces a missing perfect 5m swing; missing causality still rejects`,()=>{
 const f=x.frames('TREND_PULLBACK',side),sign=side==='LONG'?1:-1;f['5mClosed'].local.higherLow=false;f['5mClosed'].local.lowerHigh=false;
 const mirror=(open,high,low,close)=>sign>0?{open,high,low,close}:{open:200-open,high:200-low,low:200-high,close:200-close};
 f.microCandles=[{...mirror(100,100.4,99.8,100.2),openTime:x.now-120000,closeTime:x.now-60000,eventTime:x.now-60000,receivedAt:x.now-60000,closed:true},
 {...mirror(100.3,100.8,100,100.6),openTime:x.now-60000,closeTime:x.now,eventTime:x.now,receivedAt:x.now,closed:true}];
 assert.equal(s.structure(f,side,x.now-180000,x.now),'CLOSED_1M_RECLAIM');
 f.microCandles[1].receivedAt=x.now+1;assert.equal(s.structure(f,side,x.now-180000,x.now),null);
});
for(const name of ['TREND_PULLBACK','MEAN_REVERSION','BREAKOUT'])test(`${name}: moderate micro body/volume passes current quality; a doji still fails`,()=>{
 const f=x.frames(name),c=x.policy().strategyPolicies[name],bar={open:100,close:100.28,low:99.63,high:100.63,volume:8,openTime:x.now-60000,closeTime:x.now,eventTime:x.now,receivedAt:x.now,closed:true};
 assert.equal(s.microQuality(bar,f,c,name).valid,true);assert.equal(s.microQuality(bar,f,{...c,microMinBodyRatio:.35,microMinVolumeRatio:.5},name).valid,false);
 assert.equal(s.microQuality({...bar,close:100.001},f,c,name).valid,false);
});
for(const side of ['LONG','SHORT'])test(`${side}: credible recent breakout passes moderate participation/compression; old scalping thresholds reject`,()=>{
 const mature=require('../test-support/entry-window-fixture').breakout(side),f=mature.f,p=mature.policy,e=strategy(),now=mature.now;Object.assign(f['5mClosed'].local,{compression:1.02});
 f['5m'].atrExpansionRatio=1;f['5m'].volumeRatioRaw=.21;f['5m'].volumePaceNormalized=.35;
 const op=s.createSignal(e,'COMPRESSEDUSDT',{strategy:'BREAKOUT',direction:side},s.classify(f,p),f,x.market,p,now).opportunity;assert.ok(op);
 const volume=service('alpha').triggerVolume(f,p.strategyPolicies.BREAKOUT,now),r=s.checks(op,s.classify(f,p),f,p,now,volume);assert.equal(r.valid,true,r.reasons.join(','));
 const old=structuredClone(p);Object.assign(old.strategyPolicies.BREAKOUT,{maxCompression:.9,minParticipationRatio:.4,minAtrExpansionRatio:1.05,maxExtensionAtr:.8});
 assert.equal(s.checks(op,s.classify(f,old),f,old,now,volume).valid,false);
 const levels=[op.stopPrice,op.referenceTarget,op.validUntil,op.id];f['5mClosed'].local.rangeHigh+=.1;f['5mClosed'].local.compression=1.4;
 assert.equal(s.checks(op,s.classify(f,p),f,p,now,volume).valid,true,'rolling window is not a replacement of the frozen plan');assert.deepEqual([op.stopPrice,op.referenceTarget,op.validUntil,op.id],levels);
 f['5m'].close=op.stopPrice-(side==='LONG'?.01:-.01);assert.deepEqual(s.checks(op,s.classify(f,p),f,p,x.now,volume).reasons,['SCALP_STOP_INVALIDATED']);
});
for(const side of ['LONG','SHORT'])test(`${side}: mean reversion uses the frozen genuine range edge, with sufficient economics`,()=>{
 const f=x.frames('MEAN_REVERSION',side),p=x.policy(),e=strategy(),selected={strategy:'MEAN_REVERSION',direction:null};
 f['5m'].rsi=50;s.createSignal(e,'RANGEUSDT',selected,s.classify(f,p),f,x.market,p,x.now);f['5m'].rsi=side==='LONG'?28:72;
 const r=s.createSignal(e,'RANGEUSDT',selected,s.classify(f,p),f,x.market,p,x.now+1000),op=r.opportunity;assert.ok(op);
 const edge=side==='LONG'?op.localSetup.rangeLow:op.localSetup.rangeHigh;assert.equal(op.localSetup.invalidationLevel,edge);
 assert.equal(op.referenceTarget,(op.localSetup.rangeLow+op.localSetup.rangeHigh)/2);assert.ok(service('live-fees').economicViability(op,p).accepted);
 assert.equal(p.strategyPolicies.MEAN_REVERSION.overbought,58);assert.equal(p.strategyPolicies.MEAN_REVERSION.oversold,42);
});
for(const side of ['LONG','SHORT'])test(`${side}: an existing breakout does not need to break a newly rolled range to revalidate`,()=>{
 const {op,f,p}=x.opportunity('BREAKOUT',side),sign=side==='LONG'?1:-1;
 Object.assign(f['5mClosed'],{ema20:100,ema50:100,ema20Slope:0,emaSeparationAtr:0});Object.assign(f['5mClosed'].local,{efficiency:.1,compression:1.4,rangeHigh:105,rangeLow:95});
 f['1h'].ema20Slope=0;f['1h'].directionalEfficiency=.1;f['15m'].directionalEfficiency=.1;
 const global=s.classify(f,p);assert.equal(s.context(f,p,side).valid,false);const effective=s.regimeForOpportunity(global,f,p,op);
 assert.equal(effective.name,side==='LONG'?'TREND_UP':'TREND_DOWN');assert.equal(effective.frozenBreakout.level,op.breakoutEvidence.level);
 assert.equal(new(service('selector'))().select({regime:effective,features:f,policy:p}).find(x=>x.strategy==='BREAKOUT').eligible,true);
 const micro=service('micro-entry');op.microEntry=micro.advance(op,f,p,x.now);op.signalStage='CONFIRMED';op.confirmation={confirmationAt:x.now};
 const checked=service('alpha').revalidate(op,global,f,p,x.now);assert.equal(checked.valid,true);assert.equal(checked.opportunity.featuresSnapshot.viabilityEvidence.context.valid,true);assert.equal(checked.opportunity.featuresSnapshot.viabilityEvidence.context.reference,'FROZEN_LEVEL_AND_COMPRESSION');
 f['1h'].ema20Slope=-sign*.4;f['1h'].directionalEfficiency=.6;assert.equal(service('alpha').revalidate(op,s.classify(f,p),f,p,x.now).valid,false);
});
for(const mode of ['PAPER','LIVE'])for(const side of ['LONG','SHORT'])test(`${mode} ${side}: bounded grace requires confirmed protection, progress and fresh continuity`,()=>{
 const e=new(service('exit'))({},{}),rules=x.policy().strategyPolicies.TREND_PULLBACK,at=x.now+(rules.maxHoldingMinutes+1)*60000,sign=side==='LONG'?1:-1;
 const p={mode,side,status:'OPEN_PROTECTED',openedAt:new Date(x.now),thesis:{entryFilledAt:new Date(x.now).toISOString()},entryPrice:100,currentStop:100+sign*.2,exitState:{breakEven:{applied:true}}},f=x.frames('TREND_PULLBACK',side,at);
 assert.equal(e.holdingDue(p,rules,1.2,at,f),false);assert.equal(e.holdingDue(p,rules,.5,at,f),true);
 p.exitState.breakEven.applied=false;assert.equal(e.holdingDue(p,rules,1.2,at,f),true);p.exitState.breakEven.applied=true;
 f['5m'].lastUpdated=at-61000;assert.equal(e.holdingDue(p,rules,1.2,at,f),true);f['5m'].lastUpdated=at;
 assert.equal(e.holdingDue(p,rules,1.2,x.now+(rules.maxHoldingMinutes+rules.continuationGraceMinutes+1)*60000,f),true);
 assert.equal(e.holdingDue(p,{maxHoldingHours:8},1.2,x.now+9*3600000,f),true,'old snapshots never acquire a new grace');
});
test('financial floor diagnostic rejects admission without moving a valid structural stop',()=>{
 const {op,f,p,regime}=x.opportunity();f.microCandles=[];op.stopPrice=f['5m'].close-.05;const stop=op.stopPrice,r=s.checks(op,regime,f,p,x.now,service('alpha').triggerVolume(f,p.strategyPolicies.TREND_PULLBACK,x.now));
 assert.ok(r.reasons.includes('SCALP_STOP_BELOW_FINANCIAL_MINIMUM'));assert.equal(op.stopPrice,stop);
 assert.equal(service('opportunity-funnel').cause('INVALIDATED','Confirmación perdida: SCALP_STOP_INVALIDATED'),'structure');
});
test('the closed minute proving a reclaim may also certify continuation; no extra minute is required',()=>{
 const {op,f,p}=x.opportunity(),micro=service('micro-entry'),c=f.microCandles.at(-1);
 op.setupTrace.recoveryEventAt=c.closeTime-1000;op.localSetup.structureClosedAt=c.closeTime;op.localSetup.structureSource='CLOSED_1M_RECLAIM';
 op.microEntry=micro.advance(op,f,p,x.now);assert.equal(op.microEntry.ready,true);assert.equal(op.microEntry.candle.closeTime,c.closeTime);assert.equal(micro.validate(op,f,p,x.now).valid,true);
 op.localSetup.structureClosedAt=c.closeTime+1;assert.equal(micro.validate(op,f,p,x.now).valid,false);
 delete op.microEntry;op.setupTrace.recoveryEventAt=c.closeTime+1;assert.equal(micro.advance(op,f,p,x.now).ready,false,'a candle preceding observed recovery cannot certify it');
});
test('a neutral local interval holds an existing Pullback, but cannot execute until direction recovers',()=>{
 const {op,f,p}=x.opportunity(),e=strategy(),key=op.symbol+':TREND_PULLBACK';
 for(const [name,c]of Object.entries(p.strategyPolicies))c.enabled=name==='TREND_PULLBACK';
 op.confirmation={conditionValidSince:op.timestamp,confirmationAt:null};e.alphaPending=new Map([[key,{since:op.timestamp,raw:op}]]);e.pullbackTrace.states.set(op.symbol,{...op.setupTrace,direction:'LONG'});
 const original=[op.id,op.stopPrice,op.referenceTarget,op.validUntil];f['5mClosed'].local.efficiency=.19;
 let r=e.detectDetailed(op.symbol,s.classify(f,p),f,x.market,p,x.now);assert.equal(r.opportunities.length,0);assert.ok(e.alphaPending.has(key));assert.deepEqual([op.id,op.stopPrice,op.referenceTarget,op.validUntil],original);
 f['5mClosed'].local.efficiency=.6;r=e.detectDetailed(op.symbol,s.classify(f,p),f,x.market,p,x.now+1);assert.equal(r.opportunities.length,1);
 f['1h'].ema20Slope=-.4;f['1h'].directionalEfficiency=.6;r=e.detectDetailed(op.symbol,s.classify(f,p),f,x.market,p,x.now+2);assert.equal(r.opportunities.length,0);assert.equal(e.alphaPending.has(key),false);
});
test('the comparative screen ignores future OHLC and never reports executions or PnL',()=>{
 const start=x.now,data={},durations={'1m':60000,'5m':300000,'15m':900000,'1h':3600000,'4h':14400000};
 for(const [tf,ms]of Object.entries(durations))data[tf]=Array.from({length:110},(_,i)=>({openTime:start+(i-100)*ms,open:100,close:100+(i%7)*.01,high:101,low:99,volume:100}));
 const comparison=require('../test-support/intraday-comparison.cjs'),options={start,end:start+120000,variants:[{name:'CURRENT',api:s,policy:x.policy()}]},a=comparison.screen(data,options),future=structuredClone(data);
 for(const [tf,ms]of Object.entries(durations))for(const row of future[tf])if(row.openTime+ms>options.end)Object.assign(row,{high:1e8,close:1e7});
 assert.deepEqual(comparison.screen(future,options),a);assert.equal(a.executions,null);assert.equal(a.pnl,null);assert.equal(a.admissionPass,null);
});
for(const side of ['LONG','SHORT'])test(`${side}: a verified larger range admits MR during a local directional leg without relabelling that leg`,()=>{
 const {f,p}=x.opportunity('MEAN_REVERSION',side),m=f['5mClosed'],sign=side==='LONG'?1:-1;
 Object.assign(m,{ema20:100+sign,ema50:100-sign,ema20Slope:sign*.1,emaSeparationAtr:.5});Object.assign(m.local,{efficiency:.55,upperTouches:3,lowerTouches:3});f['15m'].closedRange={valid:true,rangeLow:98,rangeHigh:102,rangeSource:'CORROBORATED_8_CLOSED_15M',efficiency:.1,lowerTouches:3,upperTouches:3,lastCloseAt:x.now};
 const regime=s.classify(f,p);assert.equal(regime.name,side==='LONG'?'TREND_UP':'TREND_DOWN');assert.equal(regime.rangeContext.valid,true);
 const selector=new(service('selector'))();assert.equal(selector.select({regime,features:f,policy:p}).find(x=>x.strategy==='MEAN_REVERSION').eligible,true);
 const e=strategy(),selected={strategy:'MEAN_REVERSION',direction:null};f['5m'].rsi=50;s.createSignal(e,'OSCILLATINGUSDT',selected,regime,f,x.market,p,x.now);f['5m'].rsi=side==='LONG'?28:72;
 const op=s.createSignal(e,'OSCILLATINGUSDT',selected,regime,f,x.market,p,x.now+1).opportunity;assert.ok(op);assert.equal(op.regime,'RANGE');assert.equal(op.localSetup.contextRegime,regime.name);
 f['5m'].atrExpansionRatio=1.8;const unsafe=s.classify(f,p);assert.equal(s.meanReversionEligible(unsafe),false);assert.ok(s.checks(op,unsafe,f,p,x.now+2,service('alpha').triggerVolume(f,p.strategyPolicies.MEAN_REVERSION,x.now+2)).reasons.includes('SCALP_RANGE_CONTEXT_INVALID'));
 delete f['4h'];assert.equal(s.meanReversionEligible(s.classify(f,p)),false);
});
