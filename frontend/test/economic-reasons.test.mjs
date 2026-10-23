import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';

test('economic rejection labels agree with backend for current and historical opportunities',async()=>{
 const require=createRequire(import.meta.url);require('../../backend/test/helpers');
 const {resultNames}=require('../../backend/src/services/decision-view');
 const source=await readFile(new URL('../src/format.js',import.meta.url),'utf8');
 const {status}=await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
 for(const code of ['ECONOMIC_TARGET_ALREADY_REACHED','ECONOMIC_TARGET_AT_OR_BEFORE_PARTIAL','ECONOMIC_GEOMETRY_INVALID',
  'ECONOMIC_EXIT_PLAN_INVALID','ECONOMIC_COST_EVIDENCE_INVALID','ECONOMIC_PARTIAL_QUANTITY_INVALID','NET_RISK_REWARD_INSUFFICIENT'])
  assert.equal(status(code),resultNames[code]);
});
