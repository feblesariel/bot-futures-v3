import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemStatusRows } from '../src/system-status.mjs';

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
test('REST attempt exposes the original business time separately from data freshness',()=>{
  const data=fixture();data.asOf='2026-10-04T08:37:13Z';data.system.publicRest={ok:true,at:'2026-10-04T08:33:46Z'};
  const row=systemStatusRows(data).find(row=>row.label==='Binance Futures REST');
  assert.deepEqual(row.eventTimestamp,{label:'Último intento',at:data.system.publicRest.at});
  assert.equal(row.detail,'Último intento');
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
