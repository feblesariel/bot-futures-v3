import React from "react";
import { num, money } from "../format";

export const feeAmount = (value, asset) =>
  value == null
    ? "Pendiente"
    : Number(value) !== 0 && Math.abs(Number(value)) < 0.000001
      ? `< 0,000001 ${asset}`
      : `${num(value, 6, 2)} ${asset}`;
export const feeCardAmount = (value, asset) =>
  value == null
    ? "Pendiente"
    : Number(value) > 0 && Number(value) < 0.01
      ? `< 0,01 ${asset}`
      : money(value, asset);
const nativeAmount = (row) => feeAmount(row.nativeAmount, row.asset);
export function commissionSummary(
  summary,
  total,
  native = [],
  pending = false,
  settlementAsset = "USDT",
) {
  return (
    summary || {
      settlementAsset,
      total: pending ? null : total,
      confirmedTotal: pending ? null : total,
      valuationStatus: pending ? "PENDING" : "VALUED",
      assets: native
        .filter((row) => Number(row.nativeAmount ?? row.amount) !== 0)
        .map((row) => ({
          asset: row.nativeAsset ?? row.asset,
          nativeAmount: row.nativeAmount ?? row.amount,
          settlementEquivalent: null,
          valuationStatus:
            pending && (row.nativeAsset ?? row.asset) !== settlementAsset
              ? "PENDING"
              : "VALUED",
          pendingNativeAmount: row.nativeAmount ?? row.amount,
        })),
    }
  );
}
export function commissionView(summary) {
  const asset = summary.settlementAsset,
    pending = summary.valuationStatus !== "VALUED";
  const rows = summary.assets || [],
    mixed = rows.some((row) => row.asset !== asset);
  const breakdown = rows.map((row) =>
    row.valuationStatus === "PENDING"
      ? `Pendiente: ${num(row.pendingNativeAmount ?? row.nativeAmount, 6, 2)} ${row.asset}`
      : row.asset === asset
        ? `${nativeAmount(row)} cobrados en ${asset}`
        : `${nativeAmount(row)}${row.settlementEquivalent == null ? "" : ` ≈ ${feeAmount(row.settlementEquivalent, asset)}`}`,
  );
  return {
    value: feeAmount(pending ? summary.confirmedTotal : summary.total, asset),
    sub: pending
      ? `${summary.confirmedTotal == null ? "" : "Confirmados · "}${breakdown.join(" · ") || "Valoración pendiente"}`
      : mixed
        ? breakdown.join(" · ")
        : undefined,
    pending,
  };
}
export function CommissionLine({ summary }) {
  const view = commissionView(summary);
  return (
    <div className="commission-line">
      <b>{view.value}</b>
      {view.sub && <span>{view.sub}</span>}
    </div>
  );
}
export function CommissionDetail({ summary, title = "Comisiones hoy" }) {
  const view = commissionView(summary),
    asset = summary.settlementAsset;
  return (
    <section className="commission-detail">
      <h4>{title}</h4>
      <p>
        {view.pending ? "Confirmado hasta ahora" : "Total"}: <b>{view.value}</b>
        {view.pending && " · total definitivo pendiente"}
      </p>
      {(summary.assets || []).map((row) => (
        <dl key={row.asset}>
          <div>
            <dt>Cobrado en {row.asset}</dt>
            <dd>{nativeAmount(row)}</dd>
          </div>
          {row.asset !== asset && (
            <div>
              <dt>Equivalente en {asset}</dt>
              <dd>{feeAmount(row.settlementEquivalent, asset)}</dd>
            </div>
          )}
          {row.valuationStatus === "PENDING" &&
            row.confirmedSettlementEquivalent != null && (
              <div>
                <dt>Equivalente confirmado</dt>
                <dd>{feeAmount(row.confirmedSettlementEquivalent, asset)}</dd>
              </div>
            )}
          {row.valuationStatus === "PENDING" && (
            <div>
              <dt>Pendiente de valoración</dt>
              <dd>
                {feeAmount(
                  row.pendingNativeAmount ?? row.nativeAmount,
                  row.asset,
                )}
              </dd>
            </div>
          )}
        </dl>
      ))}
    </section>
  );
}
