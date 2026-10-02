import { test } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

test('automatic recovery disables START, explains the block, and clears the notice on RUNNING', async () => {
  const server = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), configFile: false,
    optimizeDeps: { noDiscovery: true, include: [] }, server: { middlewareMode: true, ws: false }, appType: 'custom' });
  try {
    const { engineControls, DegradedNotice } = await server.ssrLoadModule('/src/App.jsx');
    for (const mode of ['LIVE', 'PAPER']) {
      const dashboard = { mode, state: 'DEGRADED', engineState: 'DEGRADED', degradedReason: 'MARKET_WS_STALE',
        recoveryState: 'AUTO_RECOVERY_PENDING', recoveryPending: true, requiresManualStart: false,
        policy: { allocatedCapital: 100 }, capital: { state: 'NORMAL' }, liveAvailable: true };
      const controls = engineControls(dashboard, null);
      assert.equal(controls.start, false); assert.match(controls.startReason, /Recuperación automática/);
      const notice = renderToStaticMarkup(React.createElement(DegradedNotice, { dashboard }));
      assert.match(notice, /Recuperando automáticamente\. Nuevas entradas temporalmente bloqueadas\./);
      assert.doesNotMatch(notice, /Acción requerida/);
      const running = { ...dashboard, state: 'RUNNING', engineState: 'RUNNING', recoveryState: null,
        degradedReason: null, recoveryPending: false, infrastructureRecovered: true };
      assert.equal(renderToStaticMarkup(React.createElement(DegradedNotice, { dashboard: running })), '');
      assert.equal(engineControls(running, null).pause, true);
      const manual = { ...dashboard, recoveryState: 'WAITING_FOR_MANUAL_START', recoveryPending: false,
        requiresManualStart: true, degradedReason: 'EXECUTION_STATE_UNKNOWN' };
      assert.equal(engineControls(manual, null).start, true);
      assert.match(renderToStaticMarkup(React.createElement(DegradedNotice, { dashboard: manual })), /Acción requerida/);
    }
  } finally { await server.close(); }
});
