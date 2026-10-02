const { CORE } = require("./policy");
const { d, str } = require("./decimal");
function view(rows, rates, p, external = {}) {
  const map = new Map(rows.map((r) => [r.asset, r])),
    all = [...new Set([...CORE, ...map.keys()])];
  const equity = all.reduce(
    (s, a) =>
      rates[a] == null ? s : s.add(d(map.get(a)?.owned || 0).mul(rates[a])),
    d(0),
  );
  const items = all.map((asset) => {
    const row = map.get(asset) || {},
      owned = d(row.owned || 0),
      reserved = d(row.reserved || 0),
      value = rates[asset] == null ? null : owned.mul(rates[asset]),
      pct = equity.gt(0) && value ? value.div(equity).toNumber() : 0,
      target = p.inventoryTargets[asset] || 0,
      deviation = pct - target;
    return {
      asset,
      owned: str(owned),
      reserved: str(reserved),
      available: str(owned.sub(reserved)),
      inFlight: str(reserved),
      pending: str(reserved),
      dust: str(row.dust || 0),
      external:
        external[asset] == null
          ? null
          : str(d(external[asset]).sub(owned).clamp(0, "1e30")),
      valueUSDT: value ? str(value) : null,
      pct,
      target,
      deviation,
      softBand: p.softBand,
      hardBand: p.hardBand,
      band: !CORE.includes(asset)
        ? "TRANSIENT"
        : Math.abs(deviation) >= p.hardBand
          ? "HARD"
          : Math.abs(deviation) >= p.softBand
            ? "SOFT"
            : "NORMAL",
    };
  });
  return {
    items,
    equityUSDT: str(equity),
    valuationComplete: all.every(
      (a) => d(map.get(a)?.owned || 0).isZero() || rates[a] != null,
    ),
    reservedUSDT: str(
      items.reduce(
        (s, i) => s.add(d(i.reserved).mul(rates[i.asset] || 0)),
        d(0),
      ),
    ),
    availableUSDT: str(
      items.reduce(
        (s, i) => s.add(d(i.available).mul(rates[i.asset] || 0)),
        d(0),
      ),
    ),
  };
}
function mismatch(rows, balances, baseline, p, rates) {
  const incidents = [];
  const all = [
    ...new Set([...rows.map((r) => r.asset), ...Object.keys(baseline || {})]),
  ];
  for (const asset of all) {
    const row = rows.find((r) => r.asset === asset) || { asset, owned: 0 },
      actual = d(balances[row.asset]?.total || 0),
      owned = d(row.owned);
    if (
      actual.lt(owned) &&
      owned
        .sub(actual)
        .mul(rates[row.asset] || 1)
        .gt(p.mismatchToleranceUSDT)
    )
      incidents.push({
        asset: row.asset,
        code: "FX_OWNED_BALANCE_MISSING",
        owned: str(owned),
        actual: str(actual),
      });
    // Preserve external holdings present at allocation. Any debit outside the ledger is a material account discrepancy.
    const expected = owned.add(baseline[row.asset] || 0),
      deficit = expected.sub(actual);
    if (
      deficit.gt(0) &&
      deficit.mul(rates[row.asset] || 1).gt(p.mismatchToleranceUSDT)
    )
      incidents.push({
        asset: row.asset,
        code: "FX_EXTERNAL_BALANCE_CHANGED",
        expected: str(expected),
        actual: str(actual),
        externalFloor: baseline[row.asset],
      });
  }
  return incidents;
}
function allowsCycle(inventory, op, p) {
  const start = inventory.items.find((i) => i.asset === op.route.assets[0]);
  if (!start || !op.eligible || Number(op.expectedNetPnl) <= 0) return false;
  const equity = Number(inventory.equityUSDT),
    profit =
      (Number(op.expectedNetPnl) * Number(start.valueUSDT)) /
      Math.max(Number(start.owned), 1e-20);
  return inventory.items
    .filter((i) => CORE.includes(i.asset))
    .every((i) => {
      const projected =
        (Number(i.valueUSDT) + (i.asset === start.asset ? profit : 0)) /
          (equity + profit) -
        i.target;
      return (
        Math.abs(projected) < p.hardBand ||
        Math.abs(projected) <= Math.abs(i.deviation) + 1e-10
      );
    });
}
function preference(inventory, op) {
  if (!op.eligible || Number(op.expectedNetPnl) <= 0) return -Infinity;
  return -(
    inventory.items.find((i) => i.asset === op.route.assets[0])?.deviation || 0
  );
}
function rebalancePlan(inventory, p, { bootstrap = false } = {}) {
  // Missing prices are not zero-valued holdings and must never authorize a transfer.
  if (inventory.valuationComplete === false) return null;
  if (
    !bootstrap &&
    !inventory.items.some((i) => i.band === "SOFT" || i.band === "HARD")
  )
    return null;
  const cores = inventory.items.filter((i) => CORE.includes(i.asset)),
    from = [...cores].sort((a, b) => b.deviation - a.deviation)[0],
    to = [...cores].sort((a, b) => a.deviation - b.deviation)[0];
  if (
    !from ||
    !to ||
    from.asset === to.asset ||
    from.deviation <= 0 ||
    to.deviation >= 0
  )
    return null;
  const amountUSDT = Math.min(
    Number(from.valueUSDT || 0) - Number(inventory.equityUSDT) * from.target,
    Number(inventory.equityUSDT) * to.target - Number(to.valueUSDT || 0),
  );
  return {
    from: from.asset,
    to: to.asset,
    amountUSDT,
    reason: bootstrap
      ? "BOOTSTRAP_NEUTRAL"
      : cores.some((i) => i.band === "HARD")
        ? "HARD_BAND"
        : "SOFT_BAND",
  };
}
function bootstrapReady(inventory, p) {
  return inventory.valuationComplete !== false && CORE.every(asset => {
    const item = inventory.items.find(i => i.asset === asset);
    return item && Number(item.owned) > 0 && Math.abs(item.deviation) <= p.softBand;
  });
}
module.exports = { view, mismatch, allowsCycle, preference, rebalancePlan, bootstrapReady };
