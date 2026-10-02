import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemStatusRows } from '../src/system-status.mjs';

const fixture = (configured=false, mode='PAPER', market='NOT_INITIALIZED') => ({
  futures:{mode,market:{state:market}},fx:{enabled:false},
  system:{backend:'CONNECTED',database:'CONNECTED',spot:'DISABLED',
    futuresCredentials:{credentialsConfigured:configured,credentialsState:configured?'CONFIGURED':'NOT_CONFIGURED'}},
});
test('disabled FX and idle Futures are neutral, not updating or failing',()=>{
  const rows=systemStatusRows(fixture());
  assert.equal(rows[4].text,'Deshabilitado');assert.equal(rows[4].tone,'neutral');
  assert.equal(rows[3].text,'En espera');assert.equal(rows[3].tone,'neutral');
  assert.equal(rows[2].text,'Datos públicos');
});
test('saved credentials do not claim verified access and PAPER still uses public data',()=>{
  const paper=systemStatusRows(fixture(true));
  assert.equal(paper[2].text,'Credenciales guardadas');assert.match(paper[2].detail,/PAPER usa datos públicos/);
  const live=systemStatusRows(fixture(true,'LIVE'));
  assert.match(live[2].detail,/no confirma permisos/);assert.equal(live[2].tone,'neutral');
  assert.equal(systemStatusRows(fixture(false,'LIVE'))[2].text,'Datos públicos');
});
test('Futures prices use Futures state even if a Spot status says connected',()=>{
  const data=fixture(false,'PAPER','STALE');data.system.marketData='CONNECTED';
  assert.equal(systemStatusRows(data)[3].text,'Datos desactualizados');
  data.futures.market.state='RECONNECTING';assert.equal(systemStatusRows(data)[3].text,'Reconectando');
  data.futures.market.state='CONNECTED';assert.equal(systemStatusRows(data)[3].text,'Datos actuales');
});
