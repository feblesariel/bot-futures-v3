import { test } from 'node:test';
import assert from 'node:assert/strict';
import { systemPresentation, systemStatusRows } from '../src/system-status.mjs';
test('a connected database and stale RUNNING flag cannot override a persistence incident', () => {
  const data = { state: 'RUNNING', systemHealth: 'HEALTHY', databasePersistence: { blockNewEntries: true },
    system: { database: 'CONNECTED', backend: 'CONNECTED' } };
  assert.equal(systemPresentation(data).state, 'DEGRADED');
  assert.equal(systemPresentation(data).systemTone, 'warn');
  const persistence = systemStatusRows(data).find(r => r.label === 'Persistencia');
  assert.equal(persistence.text, 'Entradas bloqueadas');
});
test('the historical PAPER gap remains visible after infrastructure recovery', () => {
  const data = { state: 'DEGRADED', mode: 'PAPER', databasePersistence: { blockNewEntries: false },
    paperIntegrity: { state: 'REVIEW_REQUIRED', affectedPositions: [{ positionId: 7, symbol: 'WLDUSDT' }, { positionId: 8, symbol: 'ASTERUSDT' }] } };
  const row = systemStatusRows(data).find(r => r.label === 'Medición PAPER');
  assert.equal(row.tone, 'warn'); assert.match(row.detail, /#7 WLDUSDT, #8 ASTERUSDT/);
});
