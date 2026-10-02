const number = (value) =>
  Number(value || 0).toLocaleString("es-AR", { maximumFractionDigits: 4 });
function format(type, data) {
  const heading = `FX · ${data.mode}`;
  if (type === "CYCLE")
    return `${heading} · ${data.route.assets.join(" → ")}\nCapital utilizado: ${number(data.startAmount)} ${data.startAsset}\nEdge esperado: ${number(data.expected.netEdgeBps)} bps\nPnL real: ${number(data.actual.netPnlUSDT)} USDT\nFees: ${number(data.actual.feesUSDT)} USDT\nDuración: ${number(data.durationMs / 1000)} s\nInventario: ${(data.inventoryState || []).map((i) => `${i.asset} ${number(i.pct * 100)}% · ${i.band}`).join(" / ")}\nEstado: ${data.status}`;
  if (type === "REBALANCE")
    return `${heading} · Rebalanceo ${data.reason}\nCosto: ${number(data.costUSDT)} USDT\nEstado: ${data.status}`;
  if (type === "RECOVERY")
    return `${heading} · Recuperación de ejecución\nCosto: ${number(data.actual?.recoveryCostUSDT)} USDT\nPnL neto: ${number(data.actual?.netPnlUSDT)} USDT\nEstado: ${data.status}`;
  if (["START", "STOP", "DEGRADED", "RECOVERED"].includes(type))
    return `${heading} · ${type}${data.reason ? "\nMotivo: " + data.reason : ""}${data.capitalUSDT ? "\nCapital autorizado: " + number(data.capitalUSDT) + " USDT" : ""}`;
  return null;
}
module.exports = { format };
