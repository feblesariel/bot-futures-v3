import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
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
  assert.match(waiting.title, /conciliando/); assert.match(waiting.message, /validación/);
  assert.match(waiting.message, /PLAY/); assert.doesNotMatch(waiting.title, /No se pudo completar/);
  const blocked = presentError({ code: 'LIVE_RECONCILIATION_REQUIRED' });
  assert.match(blocked.title, /requiere validación/); assert.match(blocked.message, /diagnóstico/);
  assert.match(blocked.message, /no repitas órdenes/);
});
