import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dataIsStale } from '../src/data-freshness.mjs';
test('last known state becomes stale on failure or 15 seconds without a response, and clears on success', () => {
  assert.equal(dataIsStale(1000, false, 14999), false);
  assert.equal(dataIsStale(1000, false, 16000), true);
  assert.equal(dataIsStale(1000, true, 2000), true);
  assert.equal(dataIsStale(null, false, 2000), true);
  assert.equal(dataIsStale(20000, false, 20001), false);
});
