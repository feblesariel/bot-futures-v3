import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {executionSafetyError,operationalError} from '../src/execution-safety.mjs';
import {systemPresentation} from '../src/system-status.mjs';
const source=await readFile(new URL('../src/errors.js',import.meta.url),'utf8');
const {presentError,presentStartError}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const at=Date.now(),healthy=()=>({state:'RUNNING',systemHealth:'HEALTHY',asOf:new Date(at+1000).toISOString()});

test('scanner wait does not replace the real WS incident, and recovery clears the notice',()=>{
  const data={state:'DEGRADED',systemHealth:'DEGRADED',degradedReason:'MARKET_WS_STALE',recoveryBlocker:'SCANNER_BUSY',recoveryState:'AUTO_RECOVERY_PENDING'};
  assert.equal(executionSafetyError(data).code,'MARKET_WS_STALE');
  assert.equal(operationalError(data).code,'MARKET_WS_STALE');
  assert.equal(operationalError({...data,activeIncident:{state:'ACTIVE',component:'MARKET_WS',code:null}}).code,'MARKET_WS_STALE');
  assert.equal(systemPresentation(data).state,'DEGRADED','a real technical incident remains visible');
  assert.equal(operationalError(healthy()),null);
});

test('an otherwise unspecified scanner wait is a clear temporary notice',()=>{
  const error=operationalError({state:'DEGRADED',recoveryBlocker:'SCANNER_BUSY'});
  assert.equal(error.code,'SCANNER_BUSY');assert.equal(error.tone,'warn');
  assert.match(presentError(error).message,/scanner|escaneo/i);assert.match(presentStartError(error,'PAPER').message,/esper|termin/i);
  assert.match(presentStartError({code:'AUTO_RECOVERY_PENDING'},'PAPER').message,/incidente técnico/);
});

test('a newer healthy overview clears only the old transient scanner response',()=>{
  const error={code:'SCANNER_BUSY',endpoint:'/engine/start',observedAt:new Date(at).toISOString()};
  assert.equal(operationalError(healthy(),error),null);
  for(const data of [{...healthy(),asOf:new Date(at-1).toISOString()},{...healthy(),systemHealth:'DEGRADED'},
    {...healthy(),databasePersistence:{blockNewEntries:true}},{...healthy(),recoveryBlocker:'SCANNER_BUSY'}])assert.ok(operationalError(data,error));
  assert.equal(operationalError(healthy(),{...error,code:'MARKET_NOT_READY'}).code,'MARKET_NOT_READY');
});

test('scanner messages cannot hide position protection, persistence or actual incidents',()=>{
  const request={code:'SCANNER_BUSY',endpoint:'/engine/start',observedAt:new Date(at).toISOString()};
  const data={...healthy(),state:'DEGRADED',degradedReason:'MARKET_WS_STALE',recoveryBlocker:'SCANNER_BUSY',
    currentSafety:{state:'BLOCKED',blocker:'ORDER_UNCERTAIN',orders:[{id:1}]}};
  assert.equal(operationalError(data,request).code,'ORDER_UNCERTAIN');
  assert.equal(operationalError({...data,currentSafety:null,degradedReason:'DATABASE_PERSISTENCE_FAILURE'},request).code,'DATABASE_PERSISTENCE_FAILURE');
  assert.equal(operationalError({...data,currentSafety:null,degradedReason:'DATABASE_PERSISTENCE_FAILURE'}).code,'DATABASE_PERSISTENCE_FAILURE');
  for(const blocker of ['POSITION_UNPROTECTED','RISK_UNLOCKED'])assert.equal(operationalError({...data,currentSafety:{state:'BLOCKED',blocker}},request).code,blocker);
});
