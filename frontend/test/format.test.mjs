import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../src/format.js', import.meta.url), 'utf8');
const format = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);

test('mobile formatters preserve money and quantity units at exchange precision', () => {
  assert.match(format.money(603.539, 'USDT'), /603,54 USDT$/);
  assert.equal(format.quantity(39.27, '0.01'), '39,27');
  assert.equal(format.price(5.071757, '0.001'), '5,072');
  assert.equal(format.percent(32.8), '32,8%');
  assert.equal(format.compactNumber(50300000), '50.30M');
  assert.equal(format.compactNumber(1250000000), '1.25B');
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

test('regime confidence displays Spanish locale, exactly one decimal, and never clamps backend values',()=>{
 assert.equal(format.formatConfidence(9.391492797849),'9,4 / 100');
 assert.equal(format.formatConfidence(21.312345),'21,3 / 100');assert.equal(format.formatConfidence(33.5),'33,5 / 100');
 assert.equal(format.formatConfidence(33.94),'33,9 / 100');assert.equal(format.formatConfidence(34),'34,0 / 100');assert.equal(format.formatConfidence(0),'0,0 / 100');
 for(const value of [null,undefined,'',NaN])assert.equal(format.formatConfidence(value),'—');
 assert.equal(format.formatConfidence(121.3),'121,3 / 100');assert.equal(format.formatConfidence(-2.34),'-2,3 / 100');
});
