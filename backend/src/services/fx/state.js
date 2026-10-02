// One operational projection shared by every FX API and product control.
function operationalState(row, { pending = 0, orphanReserve = false, incidents = [], transition = false, market = {} } = {}) {
  const recovery = orphanReserve || (!transition && pending > 0) || incidents.some(i => i.status === 'OPEN' && i.severity === 'CRITICAL');
  const changing = ['STARTING', 'STOPPING'].includes(row.state);
  const safe = !recovery && !transition && !changing;
  const state = changing ? row.state : recovery ? 'RECOVERY_REQUIRED'
    : row.state === 'STOPPED' ? row.bootstrapState === 'UNFUNDED' ? 'UNFUNDED'
      : row.bootstrapState === 'READY' ? 'READY' : 'STOPPED' : row.state;
  return {
    state, engineState: row.state, recoveryRequired: recovery,
    canStart: safe && row.state === 'STOPPED',
    canConfigure: safe && row.state === 'STOPPED',
    canStop: ['RUNNING', 'STARTING', 'DEGRADED'].includes(row.state) && !recovery,
    canReconcile: !transition && ['STOPPED', 'DEGRADED'].includes(row.state),
    activity: recovery ? 'RECOVERY_REQUIRED' : row.state === 'RUNNING'
      ? market.readyRoutes > 0 ? 'ANALYZING' : 'WAITING_FOR_MARKET' : state,
  };
}
module.exports = { operationalState };
