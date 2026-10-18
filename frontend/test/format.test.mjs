import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataIsStale } from '../src/data-freshness.mjs';
import { readFile } from 'node:fs/promises';
import { executionSafetyError, operationalError } from '../src/execution-safety.mjs';
import {opportunityPresentation,humanSentence} from '../src/opportunity-presentation.mjs';
import {inputLimits,limitsText} from '../src/input-limits.mjs';
import { positionTimelineEvents } from '../src/position-timeline.mjs';
import { systemStatusRows, systemPresentation } from '../src/system-status.mjs';
import { createRequire } from 'node:module';

test('local strategy form exposes effective minute/micro controls and adopts only strategic fields',async()=>{
  const require=createRequire(import.meta.url);require('../../backend/test/helpers');
  const p=require('../../backend/src/services/policy').factoryPolicy(),old=require('../../backend/src/services/policy').mergePolicy({});
  const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8'),schema=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const keys=schema.strategyEntries('TREND_PULLBACK',p.strategyPolicies.TREND_PULLBACK).map(([key])=>key);
  for(const key of ['timeStopMinutes','maxHoldingMinutes','minLocalPullbackAtr','microMinBodyRatio'])assert.ok(keys.includes(key),key);
  for(const key of ['timeStopHours','maxHoldingHours','stopAtrBuffer','confirmationSeconds','trailingMode','recoveryRsiLong','partialFraction','breakEvenAfterPartial','trailingTimeframe'])assert.ok(!keys.includes(key),key);
  assert.equal(schema.strategyField('trailingAtr',1,'TREND_PULLBACK',true).unit,'ATR5m');
  assert.equal(schema.strategyField('maxHoldingMinutes',30).unit,'min');
  const draft={...old,strategyModel:p.strategyModel,marginReservePct:p.marginReservePct,positionMarginTargetPct:p.positionMarginTargetPct,strategyPolicies:p.strategyPolicies};
  assert.deepEqual(Object.keys(schema.policyPatch(draft,old)).sort(),['marginReservePct','positionMarginTargetPct','strategyModel','strategyPolicies']);
  assert.equal(draft.riskProfile,old.riskProfile);assert.equal(draft.allocatedCapital,old.allocatedCapital);
});

test('strategy timeline exposes structural confirmations without treating debounce as the trigger',()=>{
  const types=['WAITING_ACCEPTANCE','WAITING_RETEST','WAITING_RECLAIM','ACCEPTANCE_CONFIRMED','RECLAIM_CONFIRMED','MICRO_CONTINUATION_SELECTED','MICRO_CONTINUATION_CONFIRMED','PRICE_REJECTION_CONFIRMED','REVERSAL_CONFIRMED'];
  const result=opportunityPresentation({strategy:'BREAKOUT',active:true,timeline:types.map((type,i)=>({type,at:new Date(1000+i).toISOString()}))});
  assert.equal(result.timeline.length,types.length);assert.deepEqual(result.timeline.map(r=>r.type),types);assert.ok(result.timeline.every(r=>r.title!==r.type));
});

test('measurement returns use full canonical amounts and positive initial capital, with signed locale formatting',async()=>{
  const source=await readFile(new URL('../src/format.js',import.meta.url),'utf8');
  const {measurementReturnPct,signedNumber}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  for(const [amount,base,formatted] of [[19.95,2885,'+0,69%'],[28.22,2885,'+0,98%'],[-12.4,2885,'−0,43%'],[0,2885,'0,00%']]){
    const pct=measurementReturnPct(amount,base);assert.equal(pct,amount/base*100);assert.equal(signedNumber(pct,'%'),formatted);
  }
  assert.equal(measurementReturnPct('19.9549999','2885.0049'),19.9549999/2885.0049*100,'no rounding before division');
  for(const base of [null,undefined,'',' ',0,'0',-1,NaN,Infinity,'invalid',false,[],{}])
    assert.equal(measurementReturnPct(19.95,base),null,'missing/invalid initial capital is not a fallback');
  for(const amount of [null,undefined,'',' ',NaN,Infinity,'invalid',false,[],{}])assert.equal(measurementReturnPct(amount,2885),null);
  assert.equal(measurementReturnPct(Number.MAX_VALUE,Number.MIN_VALUE),null,'overflow is never shown');
});

test('drawdown display keeps signed two-decimal amounts, suppresses negative zero and never supplies missing accounting',async()=>{
  const source=await readFile(new URL('../src/format.js',import.meta.url),'utf8');
  const {drawdownDisplayValue,signedMoney,signedNumber,pnlTone}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  for(const raw of [0,-0,-.00001,-.0049,'-0.00001']){
    const value=drawdownDisplayValue(raw);assert.equal(Object.is(value,-0),false);
    assert.equal(signedMoney(value,'USDT'),'0,00 USDT');assert.equal(signedNumber(value,'%'),'0,00%');assert.equal(pnlTone(value),'');
  }
  for(const [raw,text] of [[-19,'−19,00 USDT'],[-12.45,'−12,45 USDT'],[-.005,'−0,01 USDT']]){
    const value=drawdownDisplayValue(raw);assert.equal(signedMoney(value,'USDT'),text);assert.equal(pnlTone(value),'negative');
  }
  assert.equal(signedNumber(drawdownDisplayValue(-19/2920*100),'%'),'−0,65%');
  for(const raw of [null,undefined,'',' ',NaN,Infinity,'invalid',false,[],{},1]){
    assert.equal(drawdownDisplayValue(raw),null);assert.equal(signedMoney(drawdownDisplayValue(raw)),'—');
  }
});

test('position ROI uses canonical committed margin for PAPER/LIVE, independently of current R',async()=>{
  const require=createRequire(import.meta.url);
  const {service}=require('../../backend/test/helpers');
  const {positionMetrics}=service('accounting');
  const source=await readFile(new URL('../src/format.js',import.meta.url),'utf8');
  const {signedNumber}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  for(const mode of ['PAPER','LIVE'])for(const leverage of [1,3])for(const mark of [103,97]){
    const row={mode,side:'LONG',entryPrice:100,quantity:1,remainingQuantity:1,notional:100,
      margin:100/leverage,leverage,initialRiskUsd:10,netPnl:1,exchangeSnapshot:{markPrice:mark,unrealizedPnl:mark-100}};
    const metrics=positionMetrics(row,mark,true);
    assert.equal(metrics.pnlPct,(mark-100)*leverage,'ROI is on margin, not notional, '+mode+' '+leverage+'x');
    assert.equal(metrics.currentR,(mark-100+1)/10,'R retains its separate initial-risk definition');
    assert.equal(signedNumber(metrics.pnlPct,'%'),`${mark>100?'+':'−'}${leverage*3},00%`);
  }
  assert.equal(positionMetrics({mode:'PAPER',entryPrice:100,quantity:1,side:'LONG',margin:0},103,true).pnlPct,null);
  for(const value of [null,undefined,'',NaN,Infinity])assert.equal(signedNumber(value,'%'),'—');
  assert.equal(signedNumber(0,'%'),'0,00%');
  assert.equal(signedNumber(.93,'R'),'+0,93R');
  assert.equal(signedNumber(-.25,'R'),'−0,25R');
});

test('environment failures preserve structured reasons without duplicate copy or internal error messages',async()=>{
  const source=await readFile(new URL('../src/errors.js',import.meta.url),'utf8');
  const {presentError,presentStartError}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  for(const mode of ['PAPER','LIVE']){
    const failure=presentError({code:'MANAGED_POSITION_OPEN',details:{mode,openPositions:1},message:'internal stack must not be rendered'});
    assert.equal(failure.code,'MANAGED_POSITION_OPEN');assert.ok(failure.message.includes(mode));assert.equal(failure.details.openPositions,1);
    assert.notEqual(failure.title,failure.message.replace(/\.$/,''));assert.ok(!failure.message.includes('internal'));
  }
  assert.ok(!presentError({code:'MANAGED_POSITION_OPEN'}).message.includes('entorno'),'shared code does not invent an environment action for capital reset');
  for(const code of ['CONTEXT_BUSY','LIVE_CONFIRMATION_REQUIRED','ENVIRONMENT_CHANGE_ONLY','ENVIRONMENT_MISMATCH','LIVE_ACCOUNT_UNAVAILABLE','CONFIG_CONTEXT_CHANGED','ENGINE_MUST_STOP']){
    const failure=presentError({code});assert.equal(failure.code,code);assert.notEqual(failure.title,'No se pudo completar la operación');
  }
  const unknown=presentError({code:'SERVER_ERROR',message:'TypeError: sensitive internal path'});
  assert.notEqual(unknown.title,unknown.message.replace(/\.$/,''));assert.ok(!unknown.message.includes('TypeError'));
  for(const code of ['MANAGED_POSITION_OPEN','CONTEXT_BUSY','LIVE_CONFIRMATION_REQUIRED','ENVIRONMENT_CHANGE_ONLY','ENVIRONMENT_MISMATCH']){
    assert.equal(presentStartError({code}).message,'No se pudo completar la operación.','LIVE retains its historical start copy: '+code);
    assert.notEqual(presentError({code}).title,'No se pudo completar la operación','environment selection retains its specific error: '+code);
  }
});

test('canonical strategy settings are editable without a load/restore preset',async()=>{
  const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
  const schema=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const require=createRequire(import.meta.url),{factoryPolicy}=require('../../backend/src/services/policy'),p=factoryPolicy();
  assert.equal(p.strategyPolicies.TREND_PULLBACK.minScore,62);assert.equal(p.strategyPolicies.MEAN_REVERSION.minScore,60);assert.equal(p.strategyPolicies.BREAKOUT.minExtensionAtr,.15);
  for(const key of ['viabilityCloseLocation','minExtensionAtr','maxRangePositionLong','minRangePositionShort'])assert.notEqual(schema.strategyField(key,.25).label,'Control de estrategia');
  assert.equal(Object.keys(schema).some(key=>/preset/i.test(key)),false);
});
test('scanner inputs share backend maxima and enforce Watch within Top without changing factory strategy',async()=>{
  const require=createRequire(import.meta.url),{factoryPolicy}=require('../../backend/src/services/policy'),{policyLimits}=require('../../backend/src/services/policy-validation'),p=factoryPolicy();
  const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8'),schema=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  assert.deepEqual([p.topN,p.watchN,p.scanMinutes,p.minQuoteVolume],[100,25,3,5e6]);
  assert.equal(inputLimits(policyLimits.topN,p).max,100);assert.equal(inputLimits(policyLimits.watchN,p).max,25);
  assert.equal(inputLimits(policyLimits.watchN,{...p,topN:10}).max,10);assert.equal(inputLimits(policyLimits.watchN,p).min,1);
  assert.equal(schema.futuresFields.topN.label,'Mercados a analizar');assert.equal(schema.futuresFields.watchN.label,'Seguimiento activo');
  assert.equal(schema.futuresFields.topN.range,'1 a 100');assert.equal(schema.futuresFields.watchN.range,'1 a 25; no mayor al universo');
});

test('every rendered canonical setting has explicit metadata, correct type, and one full policy path',async()=>{
  const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
  const schema=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const require=createRequire(import.meta.url),p=require('../../backend/src/services/policy').factoryPolicy();
  for(const mode of ['PAPER','LIVE']){
    const root=['allocatedCapital',...Object.entries(schema.rootSections).filter(([section])=>section!==(mode==='PAPER'?'live':'paper')).flatMap(([,keys])=>keys)];
    const fields=root.map(key=>({path:key,value:p[key],meta:schema.futuresFields[key]}));
    fields.push(...Object.entries(schema.generalFields).map(([key,meta])=>({path:key,value:key==='settlementAsset'?'USDT':p[key],meta})));
    for(const [name,policy] of Object.entries(p.strategyPolicies)){
      for(const [,include] of schema.strategySections){
        fields.push(...schema.strategyEntries(name,policy,include).map(([key,value])=>({path:`strategyPolicies.${name}.${key}`,value,meta:schema.strategyField(key,value,name)})));
      }
    }
    assert.equal(new Set(fields.map(f=>f.path)).size,fields.length,mode+' duplicate binding / React key / form name');
    for(const {path,value,meta} of fields){
      assert.ok(meta?.explicit,path+' missing metadata');
      assert.ok(meta.label.length>3,path);assert.ok(meta.description.length>20,path);assert.ok(meta.unit,path);
      assert.doesNotMatch(meta.label,/Control de estrategia/);assert.doesNotMatch(meta.description,/^Define |dentro de la estrategia\./);
      assert.equal(meta.type,typeof value==='string'?'enum':Array.isArray(value)?'list':typeof value,path+' type');
    }
    for(const [name,policy] of Object.entries(p.strategyPolicies))assert.equal(schema.strategyEntries(name,policy)[0][0],'enabled');
  }
  const a=schema.strategyField('requireLocalMomentumAlignment',true,'TREND_PULLBACK'),b=schema.strategyField('requireUnambiguousStructure',true,'TREND_PULLBACK');
  assert.equal(a.label,'Pendiente EMA20 15m como calidad');assert.match(a.description,/débil penaliza Score/);assert.match(a.description,/5m sólo es telemetría/);
  assert.equal(b.label,'Estructura HL/LH como calidad');assert.match(b.description,/exclusivo contrario bloquea/);assert.ok(a.readOnly&&b.readOnly);
  assert.equal(schema.strategyField('unexpected',true).explicit,false);assert.equal(schema.strategyField('unexpected',true).readOnly,true);
});

test('configuration copy and units describe the current algorithms without exposing algorithm knobs',async()=>{
  const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
  const s=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const require=createRequire(import.meta.url),p=require('../../backend/src/services/policy').factoryPolicy();
  assert.match(s.strategyFlowHelp.BREAKOUT,/acceptance 1m o retest\/reclaim/);assert.match(s.strategyFlowHelp.BREAKOUT,/supera 2 ATR, se exige retest/);
  assert.match(s.strategyField('confirmationSeconds',10).description,/por sí solo nunca autoriza/);
  assert.match(s.strategyFlowHelp.TREND_PULLBACK,/ruptura de su high\/low/);assert.match(s.strategyFlowHelp.MEAN_REVERSION,/RSI arma/);
  assert.match(s.strategyField('dynamicEnabled',true).description,/No cambia sobrecompra\/sobreventa/);
  assert.match(s.strategyField('trailMax',9).description,/no exige/);
  assert.equal(s.strategyEntries('MEAN_REVERSION',{...p.strategyPolicies.MEAN_REVERSION,targetR:1.6}).some(([key])=>['targetR','safetyTargetR'].includes(key)),false);
  for(const key of ['stopAtrBuffer','pullbackAtr','minPullbackDepthAtr','trailingAtr'])assert.equal(s.strategyField(key,1).unit,'ATR15m',key);
  for(const key of ['minExtensionAtr','maxExtensionAtr'])assert.equal(s.strategyField(key,1).unit,'ATR5m',key);
  for(const key of ['partialAtR','breakEvenAtR','trailingAtR','targetR','safetyTargetR'])assert.equal(s.strategyField(key,1).unit,'R',key);
  assert.equal(s.strategyField('minRangePositionShort',.65).unit,'fracción del rango');assert.equal(s.strategyField('trailMax',9).unit,'puntos RSI');
  assert.equal(s.strategyField('partialFraction',.33).scale,100);assert.equal(s.futuresFields.maxFundingAbs.scale,100);
  assert.match(s.futuresFields.paperAdaptiveSlippageMaxPct.description,/no limita el deslizamiento total/);
  assert.match(s.futuresFields.minQuoteVolume.description,/PAPER y LIVE/);
  assert.match(s.futuresFields.useRelativeAtr.description,/Puede cambiar la clasificación HIGH_VOL/);
  assert.match(s.strategyField('cooldownMinutes',20).description,/de cualquier estrategia/);
  const limits=require('../../backend/src/services/policy-validation');
  assert.deepEqual(inputLimits(limits.strategyLimits.partialFraction,{},100),{min:0,max:100,minExclusive:true,maxExclusive:true,integer:undefined});
  assert.equal(inputLimits(limits.rsiBounds.longMediumThreshold,p.strategyPolicies.MEAN_REVERSION).max,32);
  assert.equal(inputLimits(limits.rsiBounds.longMediumThreshold,p.strategyPolicies.MEAN_REVERSION).maxExclusive,true);
  assert.equal(Object.keys(s.generalFields).some(key=>key in p.algorithmContract||/shadow/i.test(key)),false);
});

test('settings payload preserves numbers, booleans and aliases without sending runtime/copy metadata',async()=>{
  const source=await readFile(new URL('../src/settings-schema.js',import.meta.url),'utf8');
  const s=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  const require=createRequire(import.meta.url),{factoryPolicy,mergePolicy,policyFingerprint}=require('../../backend/src/services/policy');
  const p=factoryPolicy(),before=structuredClone(p),draft=structuredClone(p);
  draft.maxFundingAbs=.00123456789;draft.dynamicScoreEnabled=false;draft.reinvestmentMode='OFF';draft.whitelist=['BTCUSDT'];
  draft.strategyPolicies.TREND_PULLBACK.minScore=61;draft.strategyPolicies.BREAKOUT.enabled=false;draft.strategyPolicies.TREND_PULLBACK.partialFraction=.34;
  const patch=JSON.parse(JSON.stringify(s.policyPatch(draft,p)));
  require('../../backend/src/services/policy-context').validatePolicyPayload({policy:patch},p,'PAPER');
  const reloaded=mergePolicy({...p,...patch});require('../../backend/src/services/policy-validation').validateRiskPolicy(reloaded);
  for(const key of Object.keys(patch))assert.deepEqual(reloaded[key],draft[key],key);
  assert.equal(typeof reloaded.dynamicScoreEnabled,'boolean');assert.equal(typeof reloaded.maxFundingAbs,'number');assert.equal(typeof reloaded.strategyPolicies.TREND_PULLBACK.partialFraction,'number');
  assert.equal('exitRules' in patch,false);assert.equal('algorithmContract' in patch,false);assert.equal('policyFingerprint' in patch,false);
  assert.deepEqual(s.policyPatch(reloaded,reloaded),{});assert.notEqual(reloaded.policyFingerprint,p.policyFingerprint);
  const fingerprint=policyFingerprint(p),originalLabel=s.futuresFields.maxFundingAbs.label;
  s.futuresFields.maxFundingAbs.label='Cambio de copy de prueba';assert.equal(policyFingerprint(p),fingerprint);s.futuresFields.maxFundingAbs.label=originalLabel;
  assert.deepEqual(factoryPolicy(),before,'UI metadata never changes defaults');assert.deepEqual(p,before);
});

// data-freshness
{
test('last known state becomes stale on failure or 15 seconds without a response, and clears on success', () => {
  assert.equal(dataIsStale(1000, false, 14999), false);
  assert.equal(dataIsStale(1000, false, 16000), true);
  assert.equal(dataIsStale(1000, true, 2000), true);
  assert.equal(dataIsStale(null, false, 2000), true);
  assert.equal(dataIsStale(20000, false, 20001), false);
});
}

// execution-safety-copy
{
const source=await readFile(new URL('../src/errors.js',import.meta.url),'utf8');
const {presentError}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
test('uncertain LIVE execution explains the safety pause without asking to retry an order',()=>{
  for(const code of ['ORDER_UNCERTAIN','EXECUTION_STATE_UNKNOWN']){
    const value=presentError({code});assert.equal(value.title,'Operación pausada por seguridad');
    assert.match(value.message,/Binance/);assert.match(value.message,/No realices un nuevo intento/);assert.doesNotMatch(value.message,/Reintentá/);assert.equal(value.code,code);
  }
});
test('resolved execution and failed STOP adjustment have distinct actionable copy',()=>{
  assert.match(presentError({code:'EXECUTION_RECONCILED'}).message,/iniciá nuevamente el motor/);
  const conflict=presentError({code:'STOP_REPLACEMENT_CONFLICT'});assert.match(conflict.message,/protección anterior/);assert.match(conflict.message,/requiere revisión/);
});
test('STOP replacement and safety close uncertainty explain the action without inviting another order',()=>{
  assert.match(presentError({code:'SL_REPLACE_ACTIVE'}).message,/Stop Loss/);
  assert.match(presentError({code:'STOP_REPLACE_FAILED'}).message,/cierre de emergencia/);
  const error=presentError({code:'SAFETY_CLOSE_FAILED'});assert.match(error.title,/Intervención/);assert.doesNotMatch(error.message,/Reintentá/);assert.match(error.message,/no repitas la orden/);
});

test('normal startup reconciliation and real LIVE blockers have distinct error messages', () => {
  const waiting = presentError({ code: 'RECONCILIATION_IN_PROGRESS' });
  assert.match(waiting.title, /Verificación de Binance pendiente/); assert.match(waiting.message, /verificando/);
  assert.doesNotMatch(waiting.message, /PLAY/); assert.doesNotMatch(waiting.title, /No se pudo completar/);
  const blocked = presentError({ code: 'LIVE_RECONCILIATION_REQUIRED' });
  assert.equal(blocked.title,waiting.title); assert.equal(blocked.message,waiting.message);
  assert.match(presentError({code:'RECONCILIATION_TIMEOUT'}).message,/plazo esperado/);
});
}

// execution-safety
{
test('actual uncertain, reconciling and resolved execution have distinct current messages', () => {
  const data = { state: 'DEGRADED', degradedReason: 'START_FAILED', startup: { lastError: { code: 'ORDER_UNCERTAIN' } },
    currentSafety: { state: 'BLOCKED', blocker: 'ORDER_UNCERTAIN' } };
  assert.equal(executionSafetyError(data).code, 'ORDER_UNCERTAIN');
  data.currentSafety.state = 'VERIFYING'; assert.equal(executionSafetyError(data).code, 'ORDER_RECONCILING');
  data.currentSafety = { state: 'CONFIRMED', blocker: null }; data.startup.resolution = { state: 'RESOLVED' };
  data.state = 'STOPPED'; assert.equal(executionSafetyError(data, { code: 'ORDER_UNCERTAIN' }).code, 'START_FAILURE_RESOLVED');
});

test('historical startup or request errors never claim that an order is currently pending', () => {
  for (const currentSafety of [undefined, { state: 'CONFIRMED', blocker: null }]) {
    const data = { state: 'DEGRADED', degradedReason: 'START_FAILED', executionState: 'CONFIRMED', executionIncidents: [],
      startup: { lastError: { code: 'ORDER_UNCERTAIN' } }, currentSafety };
    assert.equal(executionSafetyError(data).code, 'START_FAILED_HISTORY');
    assert.equal(executionSafetyError(data, { code: 'ORDER_UNCERTAIN' }).code, 'START_FAILED_HISTORY');
  }
});

test('real blockers retain priority and legacy pending evidence is still visible', () => {
  assert.equal(executionSafetyError({ currentSafety: { state: 'BLOCKED', blocker: 'BINANCE_FILL_UNKNOWN' } }, { code: 'ORDER_UNCERTAIN' }).code, 'BINANCE_FILL_UNKNOWN');
  assert.equal(executionSafetyError({ executionState: 'RECONCILIATION_REQUIRED', executionIncidents: [{ reconciliationPending: true }] }).code, 'ORDER_UNCERTAIN');
  assert.equal(executionSafetyError({ state: 'STOPPED', startup: { lastError: { code: 'ORDER_UNCERTAIN' } } }), null);
  assert.deepEqual(executionSafetyError({}, { code: 'DATABASE_LEASE_LOST' }), { code: 'DATABASE_LEASE_LOST' });
});

test('new uncertainty from a failed request survives an older overview until a newer safety snapshot resolves it', () => {
  const data = { state: 'DEGRADED', degradedReason: 'START_FAILED', currentSafety: {
    state: 'CONFIRMED', blocker: null, observedAt: '2026-10-05T18:34:09Z' } };
  const error = { code: 'ORDER_UNCERTAIN', details: { currentSafety: {
    state: 'BLOCKED', blocker: 'ORDER_UNCERTAIN', observedAt: '2026-10-05T18:34:14Z' } } };
  assert.equal(executionSafetyError(data, error).code, 'ORDER_UNCERTAIN');
  data.currentSafety.observedAt = '2026-10-05T18:34:36Z';
  assert.equal(executionSafetyError(data, error).code, 'START_FAILED_HISTORY');
});
}

// format
{
const source = await readFile(new URL('../src/format.js', import.meta.url), 'utf8');
const format = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('Binance interventions have explicit labels distinct from V3 manual close and TP', () => {
  assert.equal(format.status('MANUAL_BINANCE_CLOSE'), 'Cierre manual en Binance');
  assert.equal(format.status('MANUAL_BINANCE_PARTIAL'), 'Reducción manual en Binance');
  assert.notEqual(format.status('MANUAL_BINANCE_CLOSE'), format.status('MANUAL_CLOSE'));
  assert.notEqual(format.status('MANUAL_BINANCE_CLOSE'), format.status('TAKE_PROFIT'));
});

test('freshness timestamp uses HH:mm:ss locally, consistent timezone overrides and no invented date',()=>{
  const at='2026-10-04T05:03:24.000Z';
  assert.equal(format.dataTimestamp(at,'UTC'),'Actualizado 05:03:24');
  assert.equal(format.dataTimestamp(at,'America/Buenos_Aires'),'Actualizado 02:03:24');
  assert.equal(format.dataTimestamp(at),'Actualizado '+new Intl.DateTimeFormat('es-AR',{hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).format(new Date(at)));
  for(const value of [undefined,null,'','invalid'])assert.equal(format.dataTimestamp(value),null);
  for(const value of [undefined,null,'','invalid'])assert.equal(format.timestampDateTime(value),undefined);
  assert.equal(format.timestampDateTime('2026-10-04T05:03:24-03:00'),'2026-10-04T08:03:24.000Z');
});

test('opportunity score distinguishes pending active evaluation from finalized unscored signals', () => {
  assert.equal(format.opportunityScore({ active: true, score: null }), 'En evaluación');
  assert.equal(format.opportunityScore({ active: false, score: null }), 'No calculada');
  assert.equal(format.opportunityScore({ active: false, score: undefined }), 'No calculada');
  assert.equal(format.opportunityScore({ active: false, score: 62.13 }, 70), '62,13 / 70');
  assert.equal(format.opportunityScore({ active: true, score: 0 }), '0,00 / 100');
});

test('financial product formatting distinguishes loss, native capital, percentages, basis points and latency',()=>{
 assert.equal(format.money(100,'USDT'),'100,00 USDT');
 assert.equal(format.signedMoney(-.85,'USDT'),'−0,85 USDT');assert.equal(format.signedMoney(1.24,'USDT'),'+1,24 USDT');
 assert.equal(format.bps(20),'20 bps (0,20 %)');assert.equal(format.elapsed(230),'230 ms');assert.equal(format.elapsed(1800),'1,8 s');
 assert.equal(format.money(null),'—');assert.equal(format.bps(null),'—');
 for(const [code,copy]of [['TAKE_PROFIT','Objetivo de beneficio'],['STOP_LOSS','Límite de pérdida'],['BREAK_EVEN','Punto de equilibrio'],['BREAK_EVEN_CLOSE','Punto de equilibrio'],['TRAILING_STOP','Protección dinámica'],['TIME_STOP','Cierre por tiempo'],['MANUAL','Cierre manual'],['MANUAL_BINANCE_CLOSE','Cierre manual en Binance']])assert.equal(format.status(code),copy);
 for(const code of ['SAFETY_CLOSE_STOP_REPLACE','SAFETY_FLATTEN_PROTECTION_UNCONFIRMED','SAFETY_FLATTEN_POST_FILL_RISK'])assert.ok(format.status(code).startsWith('Cierre de seguridad'));
});
test('engine clock wraps hours into days while position durations retain compact wording',()=>{
  for(const [seconds,text] of [[1445,'00:24:05'],[86399,'23:59:59'],[86400,'1 d 00:00:00'],[98645,'1 d 03:24:05'],[14*86400+18*3600,'14 d 18:00:00']])assert.equal(format.formatRunningTime(seconds),text);
  assert.equal(format.formatRunningTime(0),'00:00:00');assert.equal(format.formatRunningTime(-1),'00:00:00');
  for(const value of [null,undefined,NaN,Infinity])assert.equal(format.formatRunningTime(value),'—');
  assert.equal(format.formatDuration(1445),'24 min 5 s');assert.equal(format.formatDuration(98645),'1 d 3 h');
});

test('mobile formatters preserve money and quantity units at exchange precision', () => {
  assert.match(format.money(603.539, 'USDT'), /603,54 USDT$/);
  assert.equal(format.quantity(39.27, '0.01'), '39,27');
  assert.equal(format.price(5.071757, '0.001'), '5,072');
  assert.equal(format.percent(32.8), '32,8 %');
  assert.equal(format.compactNumber(50300000), '50,30 M');
  assert.equal(format.compactNumber(1250000000), '1,25 B');
});

test('market rates keep four decimals and financial scales use Spanish locale', () => {
  assert.equal(format.compactMoney(15204451999.88, 'USDT'), '15,20 B USDT');
  assert.equal(format.compactMoney(971352677, 'USDT'), '971,35 M USDT');
  assert.equal(format.compactNumber(16200000), '16,20 M');
  assert.equal(format.compactNumber(1200), '1,20 K');
  assert.equal(format.compactNumber(1e12), '1,00 T');
  for (const [value, text] of [[0,'0,0000 %'], [.008,'0,0080 %'], [.001,'0,0010 %'], [.071,'0,0710 %'], [.0087,'0,0087 %'], [.01,'0,0100 %']])
    assert.equal(format.marketPercent(value), text);
  assert.equal(format.marketPercent(null), '—');
  assert.equal(format.status('REJECTED_SETUP_NO_LONGER_VALID'), 'Confirmación perdida');
  assert.equal(format.status('INTERNAL_NEW_CODE'), 'Estado no disponible');
});

test('native multi-asset commissions retain tiny amounts and label historical equivalents explicitly',()=>{
  assert.equal(format.nativeFeesText([{asset:'BNB',amount:'0.00000342'},{asset:'USDT',amount:'0.004'}]),'0,00000342 BNB + 0,004 USDT');
  assert.match(format.commissionValue(0.002628099,'USDT'),/^≈ 0,0026281 USDT$/);
  assert.equal(format.commissionValue(null,'USDT'),'Valoración pendiente');
});
test('timeline hours use complete compact 24-hour time without meridiem fragments',()=>{
 assert.equal(format.timelineTime('2026-09-30T22:01:54Z','UTC'),'22:01:54');
 assert.equal(format.timelineTime('2026-09-30T00:00:00Z','UTC'),'00:00:00');
 assert.match(format.timelineTime('2026-09-30T22:01:54Z'),/^\d{2}:\d{2}:\d{2}$/);
 assert.equal(format.timelineTime(null),'—');assert.equal(format.timelineTime('invalid'),'—');
});

test('canonical dates distinguish morning and evening with padded dates and local 24-hour time', () => {
  const zone = 'America/Argentina/Buenos_Aires';
  assert.equal(format.date('2026-10-01T21:39:57Z', zone), '01/10/2026 18:39:57');
  assert.equal(format.date('2026-10-01T09:39:57Z', zone), '01/10/2026 06:39:57');
  assert.equal(format.date('2026-10-02T03:00:00Z', zone), '02/10/2026 00:00:00');
  assert.equal(format.date('2026-10-01T02:59:59Z', zone), '30/09/2026 23:59:59');
  assert.equal(format.date('2026-10-01T21:39:57Z', 'UTC'), '01/10/2026 21:39:57');
  assert.equal(format.formatDateTime, format.date);
  for (const value of [null, undefined, '', 'invalid']) assert.equal(format.date(value), '—');
  assert.equal(format.timelineTime('2026-10-01T21:39:57Z', zone), '18:39:57');
  assert.equal(format.date('2026-10-01T21:39:57Z').split(' ')[1], format.timelineTime('2026-10-01T21:39:57Z'));
});

test('score presentation always has two decimals without altering the numeric value', () => {
  assert.equal(format.formatScore(57.331928), '57,33');
  assert.equal(format.formatScore(70), '70,00');
  assert.equal(format.formatScore(57.3), '57,30');
  assert.equal(format.formatScore(0), '0,00');
  for (const value of [null, undefined, '', NaN]) assert.equal(format.formatScore(value), '—');
});

test('regime confidence displays Spanish locale, exactly one decimal, and never clamps backend values',()=>{
 assert.equal(format.formatConfidence(9.391492797849),'9,4 / 100');
 assert.equal(format.formatConfidence(21.312345),'21,3 / 100');assert.equal(format.formatConfidence(33.5),'33,5 / 100');
 assert.equal(format.formatConfidence(33.94),'33,9 / 100');assert.equal(format.formatConfidence(34),'34,0 / 100');assert.equal(format.formatConfidence(0),'0,0 / 100');
 for(const value of [null,undefined,'',NaN])assert.equal(format.formatConfidence(value),'—');
 assert.equal(format.formatConfidence(121.3),'121,3 / 100');assert.equal(format.formatConfidence(-2.34),'-2,3 / 100');
});

test('canonical Futures prices use fixed tick precision, including fractional ticks',()=>{
 for(const [tick,values,expected] of [['0.10',[61250,61250.1],['61.250,00','61.250,10']],['0.01',[1307.94,1321,1280.17],['1.307,94','1.321,00','1.280,17']],['0.0001',[.4288,.42],['0,4288','0,4200']],['1e-8',[.00000001],['0,00000001']]])assert.deepEqual(values.map(v=>format.price(v,tick)),expected);
 assert.equal(format.price(null,'.01'),'—');assert.equal(format.price(.00000001),'0,00000001');
});
test('PnL colors distinguish gains, losses and neutral or missing results',()=>{assert.equal(format.pnlTone(1),'positive');assert.equal(format.pnlTone(-1),'negative');for(const value of [0,null,undefined,NaN])assert.equal(format.pnlTone(value),'');});
test('excursion presentation uses recorded MFE/MAE only, with the same semantics across modes and lifecycle states',()=>{
  for(const mode of ['PAPER','LIVE'])for(const status of ['OPEN_PROTECTED','CLOSED']){
    const p={mode,status,excursion:{maxMfeR:1.26,maxMaeR:.31,frozenAt:status==='CLOSED'?'2026-10-09T12:00:00Z':null},
      mfe:'5.02',mae:'1.24',entryPrice:100,currentPrice:200,currentR:99,unrealizedPnl:999,stopPrice:98,initialRiskUsd:100};
    const before=structuredClone(p);
    assert.deepEqual(format.positionExcursion(p),{mfeR:1.26,maeR:-.31,mfeAmount:5.02,maeAmount:-1.24});
    assert.deepEqual(p,before);
  }
  assert.deepEqual(format.positionExcursion({exitState:{excursion:{maxMfeR:0,maxMaeR:0}},mfe:0,mae:0}),{mfeR:0,maeR:0,mfeAmount:0,maeAmount:0});
  assert.deepEqual(format.positionExcursion({entryPrice:100,currentPrice:101,currentR:1,unrealizedPnl:20,stopPrice:99}),{mfeR:null,maeR:null,mfeAmount:null,maeAmount:null});
  assert.deepEqual(format.positionExcursion({mfe:5,mae:2}),{mfeR:null,maeR:null,mfeAmount:5,maeAmount:-2},'legacy amounts never fabricate R');
  for(const invalid of [null,undefined,'',NaN,Infinity,-1])assert.deepEqual(format.positionExcursion({excursion:{maxMfeR:invalid,maxMaeR:invalid},mfe:invalid,mae:invalid}),{mfeR:null,maeR:null,mfeAmount:null,maeAmount:null});
});
test('management presentation requires confirmed partial evidence and uses executed quantities, not a configured fraction',()=>{
  const base={initialExposure:{quantity:100},remainingQuantity:67,quantity:67,currentR:2,currentStop:110,unrealizedPnl:20,
    exitState:{breakEven:{eligible:true}},managementState:{partial:{state:'PENDING',configuredFraction:.5},breakEven:{state:'PENDING'},trailing:{state:'PENDING'}}};
  const before=structuredClone(base);
  assert.equal(format.positionManagement(base).partial.state,'PENDING');
  assert.equal(format.positionManagement(base).partial.actualPct,null);
  assert.equal(format.positionManagement(base).breakEven.state,'PENDING');
  const confirmed={...base,Orders:[{id:1,kind:'PARTIAL',status:'FILLED',filledQuantity:'33'},
    {id:1,kind:'PARTIAL',status:'FILLED',filledQuantity:'33'},{id:2,kind:'PARTIAL',status:'NOT_SENT',quantity:20,filledQuantity:0},
    {id:3,kind:'MANUAL_BINANCE_PARTIAL',filledQuantity:5}]};
  assert.equal(format.positionManagement(confirmed).partial.actualPct,33);
  assert.equal(format.positionManagement(confirmed).partial.actualQuantity,33);
  assert.equal(format.positionManagement(confirmed).partial.state,'COMPLETED');
  assert.equal(format.positionManagement({...base,partialTaken:true}).partial.actualPct,null,'no ratio inferred from remaining quantity');
  assert.equal(format.positionManagement({...base,managementState:{partial:{state:'COMPLETED',actualQuantity:50,actualPct:33}}}).partial.actualPct,50);
  assert.equal(format.positionManagement({...base,partialTaken:true,initialExposure:{quantity:null},Orders:[{id:1,kind:'PARTIAL',filledQuantity:33}]}).partial.actualPct,null);
  assert.equal(format.positionManagement({...confirmed,external:true}),null);
  assert.equal(format.positionManagement({...confirmed,managedByBot:false}),null);
  assert.equal(format.positionManagement({...confirmed,strategy:'IMPORTED'}),null);
  assert.deepEqual(base,before,'presentation never mutates persistence evidence');
});
test('management keeps applied BE and trailing separate from eligibility and handles quantized partial percentages',()=>{
  const p={initialExposure:{quantity:3995},Orders:[{id:4,kind:'PARTIAL',filledQuantity:1318}],
    exitState:{breakEven:{eligible:true,applied:false}},managementState:{breakEven:{state:'PENDING'},trailing:{state:'PENDING'}}};
  const pending=format.positionManagement(p);
  assert.equal(Math.round(pending.partial.actualPct),33);
  assert.equal(pending.breakEven.state,'PENDING');assert.equal(pending.trailing.state,'PENDING');
  const active=format.positionManagement({...p,managementState:{...p.managementState,breakEven:{state:'ACTIVE'},trailing:{state:'ACTIVE'}}});
  assert.equal(active.breakEven.state,'ACTIVE');assert.equal(active.trailing.state,'ACTIVE');
  assert.equal(format.positionManagement({...p,Orders:[{id:4,kind:'PARTIAL',filledQuantity:5000}]}).partial.actualPct,null,'inconsistent evidence never invents a percentage');
});
test('contract URL uses one escaped public Futures route',()=>{assert.equal(format.buildBinanceFuturesUrl('ZECUSDT'),'https://www.binance.com/es-AR/futures/ZECUSDT');assert.equal(format.buildBinanceFuturesUrl('X/Y'),'https://www.binance.com/es-AR/futures/X%2FY');});
}

// opportunity-presentation
{
test('presentation separates strategic checks from operations without inventing passes',()=>{const d={strategy:'TREND_PULLBACK',status:'EXECUTED',checklist:[{key:'setup',state:'PASS'},{key:'momentum',state:'FAIL'},{key:'capital',state:'PASS'}],timeline:[{type:'CONFIRMATION_RESET',reason:'technical'},{type:'OPPORTUNITY_EXECUTED',at:'now'}]};const before=structuredClone(d),v=opportunityPresentation(d);assert.equal(v.signal.length,2);assert.equal(v.signal[1].state,'FAIL');assert.equal(v.timeline.length,1);assert.equal(v.timeline[0].title,'Entrada ejecutada');assert.ok(!v.summary.includes('recuperó'));assert.deepEqual(d,before);assert.equal(humanSentence('retroceso real; máximo preservado.'),'Retroceso real. Máximo preservado.');});
test('numeric metadata resolves dependent limits, open bounds and display scaling',()=>{assert.deepEqual(inputLimits({exclusiveMinimum:0,max:10,maxField:'topN',integer:true},{topN:6}),{min:1,max:6,minExclusive:false,maxExclusive:false,integer:true});assert.equal(limitsText(inputLimits({min:.05,max:1},{},100),'%'),'Mínimo 5 % · Máximo 100 %');assert.equal(limitsText(inputLimits({exclusiveMinimum:0})),'Mayor que 0');assert.equal(inputLimits({maxField:'shortMediumThreshold',maxFieldExclusive:true},{shortMediumThreshold:80}).maxExclusive,true);});
}

// position-timeline
{
test('timeline replaces repeated identities within each refetch without mutating evidence',()=>{
  const be={id:'stop:2026-10-04T05:03:24Z:0.09049:BREAK_EVEN',type:'BREAK_EVEN_ACTIVATED',at:'2026-10-04T05:03:24Z',data:{newStop:.09049}};
  const payload=[be,{...be}],first=positionTimelineEvents(payload),refetched=positionTimelineEvents(payload);
  assert.equal(first.length,1); assert.deepEqual(refetched,first); assert.equal(payload.length,2);
  const trailing={...be,id:'stop:next',type:'STOP_MOVED',data:{newStop:.09050}};
  assert.equal(positionTimelineEvents([...payload,trailing]).length,2);
});

test('legacy events get a stable semantic key when ordering changes',()=>{
  const old={type:'POSITION_OPENED',at:'2026-10-04T05:03:24Z',orderId:7};
  assert.equal(positionTimelineEvents([old])[0].id,positionTimelineEvents([{id:'new'},old])[1].id);
  assert.deepEqual(positionTimelineEvents(),[]);
});
}

// system-status
{
test('paused flat is expected standby; canonical reconciliation outranks unrelated global health',()=>{
  const data={state:'PAUSED',systemHealth:'HEALTHY',positions:[],currentSafety:{state:'CONFIRMED'},market:{state:'DISCONNECTED'},
    reconciliation:{state:'NOT_REQUIRED'},system:{state:'ATTENTION',reconciliation:'PENDING'}};
  assert.equal(systemPresentation(data).systemText,'Sistema: en espera');assert.equal(systemPresentation(data).systemTone,'neutral');
  assert.equal(systemStatusRows(data).find(r=>r.label==='Precios de mercado · Futuros').text,'En espera');
  assert.equal(systemStatusRows(data).find(r=>r.label==='Conciliación').text,'Pendiente de inicio');
  assert.equal(operationalError(data),null);
  data.reconciliation.state='IN_PROGRESS';data.currentSafety={state:'VERIFYING',orders:[]};data.startup={lastError:{code:'ORDER_UNCERTAIN'}};
  assert.equal(operationalError(data),null,'routine verification does not reactivate a historical order error');
  assert.equal(systemPresentation(data).systemText,'Sistema: verificando');
  data.currentSafety={state:'CONFIRMED'};
  data.reconciliation.state='CONFIRMED';data.systemHealth='UNSAFE';
  assert.equal(systemStatusRows(data).find(r=>r.label==='Conciliación').text,'Verificada');assert.equal(systemPresentation(data).systemText,'Sistema: atención');
  data.positions=[{status:'OPEN_PROTECTED',managedByBot:true}];
  assert.equal(systemStatusRows(data).find(r=>r.label==='Precios de mercado · Futuros').text,'Sin conexión');
});
test('STARTING and reconciliation in progress are neutral, but real execution uncertainty remains visible',()=>{
  const data={state:'STARTING',startup:{phase:'WAITING_FOR_RECONCILIATION'},reconciliation:{state:'IN_PROGRESS'},
    currentSafety:{state:'VERIFYING',blocker:'RECONCILIATION_REQUIRED'},market:{state:'DISCONNECTED'},positions:[]};
  assert.equal(systemPresentation(data).systemText,'Sistema: verificando');assert.match(systemPresentation(data).progress,/Binance/);
  assert.equal(systemStatusRows(data).find(r=>r.label==='Conciliación').text,'Verificando');
  assert.equal(systemStatusRows(data).find(r=>r.label==='Precios de mercado · Futuros').tone,'neutral');
  assert.equal(operationalError(data,{code:'RECONCILIATION_REQUIRED'}),null);
  data.currentSafety={state:'BLOCKED',blocker:'ORDER_UNCERTAIN',orders:[{symbol:'JSTUSDT'}]};
  assert.equal(operationalError(data).code,'ORDER_UNCERTAIN');assert.equal(systemPresentation(data).systemText,'Sistema: atención');
  data.state='DEGRADED';data.reconciliation={state:'MANUAL_REVIEW_REQUIRED',blocker:'RECONCILIATION_TIMEOUT'};
  assert.equal(systemStatusRows(data).find(r=>r.label==='Conciliación').tone,'warn');
});
test('one operational error prioritizes current safety, active incident, START, warning and normal state',()=>{
  const data={state:'DEGRADED',systemHealth:'DEGRADED',currentSafety:{state:'CONFIRMED'},degradedReason:'START_FAILED',
    startup:{lastError:{code:'MARKET_NOT_READY',message:'Market WS no entregó datos multi-timeframe recientes.'}},
    activeIncident:{code:'START_FAILED',component:'START',state:'ACTIVE'},lastError:{code:'ENGINE_ERROR'},lastRecoveredIncident:{code:'OLD'}};
  assert.equal(operationalError(data,{code:'ENGINE_ERROR'}).code,'MARKET_NOT_READY');
  assert.equal(operationalError(data).start,true);
  data.currentSafety={state:'BLOCKED',blocker:'ORDER_UNCERTAIN'};
  assert.equal(operationalError(data,{code:'MARKET_NOT_READY'}).code,'ORDER_UNCERTAIN');
  data.currentSafety={state:'CONFIRMED'};delete data.activeIncident;delete data.degradedReason;
  data.state='STARTING';assert.equal(operationalError(data,{code:'MARKET_NOT_READY'}),null);
  data.state='RUNNING';assert.equal(operationalError(data),null,'historical startup and lastError do not become active failures');
  data.accountingWarnings=[{}];assert.equal(operationalError(data).tone,'warn');
  delete data.accountingWarnings;
  const request=Object.assign(new Error('Market WS no entregó datos multi-timeframe recientes.'),{code:'MARKET_NOT_READY',endpoint:'/engine/start'});
  assert.equal(operationalError(data,request).message,request.message,'native Error.message is non-enumerable and must survive selection');
});
test('recovered and active incidents stay out of the health card; active failures have one operational source',()=>{
  const data={state:'RUNNING',systemHealth:'HEALTHY',currentSafety:{state:'CONFIRMED'},executionIncidents:[],
    lastError:null,lastRecoveredIncident:{code:'REJECTED_POST_FILL_RISK',recoveredAt:'2026-10-06T16:44:36.772Z'}};
  assert.equal(systemStatusRows(data).find(row=>row.label==='Incidentes'),undefined);
  assert.equal(operationalError(data),null);
  assert.equal(systemStatusRows(data,true).find(row=>row.label==='Incidentes'),undefined);
  data.activeIncident={code:'ORDER_UNCERTAIN'};
  assert.equal(systemStatusRows(data).find(row=>row.label==='Incidentes'),undefined);
  assert.equal(operationalError(data).code,'ORDER_UNCERTAIN');
  delete data.activeIncident;data.systemHealth='UNSAFE';data.currentSafety={state:'BLOCKED',blocker:'ORDER_UNCERTAIN'};
  assert.equal(systemStatusRows(data).find(row=>row.label==='Incidentes'),undefined);
  assert.equal(executionSafetyError(data).code,'ORDER_UNCERTAIN');
});
test('STOPPED PLAY ignores historical pre-entry incidents and shows this action response without masking current safety',()=>{
  const data={state:'STOPPED',systemHealth:'HEALTHY',lastError:null,
    lastHistoricalIncident:{eventId:1529,state:'HISTORICAL',code:'REJECTED_EXECUTION_LIQUIDITY',message:'Contrato inválido.'}};
  assert.equal(operationalError(data),null,'opening PLAY has no action failure');
  data.activeIncident=data.lastHistoricalIncident;assert.equal(operationalError(data),null,'historical state is never an active error');
  data.activeIncident={...data.lastHistoricalIncident,state:'ACTIVE'};
  const error=Object.assign(Error('Metadata no disponible'),{code:'EXCHANGE_METADATA_NOT_READY',endpoint:'/engine/start'});
  assert.equal(operationalError(data,error).code,error.code);assert.equal(operationalError(data,error).message,error.message);
  assert.equal(operationalError(data,error).start,true);
  data.currentSafety={state:'BLOCKED',blocker:'ORDER_UNCERTAIN'};
  assert.equal(operationalError(data,error).code,'ORDER_UNCERTAIN','actual exposure safety still wins');
});
const fixture = (configured=false, mode='PAPER', market='NOT_INITIALIZED') => ({
  mode,market:{state:market},
  system:{backend:'CONNECTED',database:'CONNECTED',
    credentials:{credentialsConfigured:configured,credentialsState:configured?'CONFIGURED':'NOT_CONFIGURED'}},
});
test('idle market is neutral while public access remains available',()=>{
  const rows=systemStatusRows(fixture());
  assert.equal(rows[3].text,'En espera');assert.equal(rows[3].tone,'neutral');
  assert.equal(rows[2].text,'Datos públicos');
});
test('health rows never add redundant REST or incident timestamps',()=>{
  const data=fixture();data.asOf='2026-10-04T08:37:13Z';data.system.publicRest={ok:true,at:'2026-10-04T08:33:46Z'};
  const row=systemStatusRows(data).find(row=>row.label==='Binance Futures REST');
  assert.equal(row.eventTimestamp,undefined);
  assert.equal(row.text,'Última lectura correcta');
  assert.equal(systemStatusRows(data,true).find(row=>row.label==='Binance Futures REST').eventTimestamp,undefined);
});
test('configured credentials are green and identified for LIVE without claiming verification',()=>{
  const paper=systemStatusRows(fixture(true));
  assert.equal(paper[2].text,'Acceso configurado');assert.match(paper[2].detail,/PAPER utiliza datos públicos/);
  const live=systemStatusRows(fixture(true,'LIVE'));
  assert.match(live[2].detail,/uso LIVE/);assert.equal(live[2].tone,'good');
  assert.equal(systemStatusRows(fixture(false,'LIVE'))[2].text,'Datos públicos');
});
test('market prices use observed market freshness',()=>{
  const data=fixture(false,'PAPER','STALE');data.system.marketData='CONNECTED';
  assert.equal(systemStatusRows(data)[3].text,'Datos desactualizados');
  data.market.state='RECONNECTING';assert.equal(systemStatusRows(data)[3].text,'Reconectando');
  data.market.state='CONNECTED';assert.equal(systemStatusRows(data)[3].text,'Datos actuales');
});
test('stale overview labels every infrastructure value as last known and backend as offline', () => {
  const rows = systemStatusRows({ system: { backend: 'CONNECTED', database: 'CONNECTED' }, market: { state: 'CONNECTED' } }, true);
  assert.equal(rows.find(row => row.label === 'Backend').text, 'Sin conexión');
  assert.match(rows.find(row => row.label === 'Base de datos').text, /^Último dato:/);
  assert.ok(rows.every(row => row.tone === 'warn'));
});
}
