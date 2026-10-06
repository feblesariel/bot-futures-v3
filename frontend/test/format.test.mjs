import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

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
test('contract URL uses one escaped public Futures route',()=>{assert.equal(format.buildBinanceFuturesUrl('ZECUSDT'),'https://www.binance.com/es-AR/futures/ZECUSDT');assert.equal(format.buildBinanceFuturesUrl('X/Y'),'https://www.binance.com/es-AR/futures/X%2FY');});
