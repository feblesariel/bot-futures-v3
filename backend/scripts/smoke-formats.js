const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
(async () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../../frontend/src/format.js'), 'utf8');
  const f = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
  assert.equal(f.money(4870.33333, 'USDC'), '4.870,33 USDC');
  assert.equal(f.money(25.44, 'USDT'), '25,44 USDT');
  assert.equal(f.price(120.960000, '0.0100'), '120,96');
  assert.equal(f.quantity(20.640000, '0.01'), '20,64');
  assert.equal(f.quantity(1.123456789, '0.00001'), '1,12346');
  assert.equal(f.price(1.25, '.25'), '1,25');
  assert.equal(f.quantity(.000001, '1e-6'), '0,000001');
  assert.equal(f.formatDuration(819), '13 min 39 s');
  assert.equal(f.formatContextLabel('strategy_regime_direction:TREND_PULLBACK:TREND_UP:LONG'), 'Estrategia, régimen y dirección: Retroceso en tendencia · Tendencia alcista · LONG');
  for (const fn of [f.money, f.price, f.quantity, f.percent, f.formatR]) for (const bad of [null, undefined, NaN, '']) assert.equal(fn(bad), '—');
  console.log('PASS formats: money / tick / step / duration / missing values');
})().catch(e => { console.error(e.message); process.exitCode = 1; });
