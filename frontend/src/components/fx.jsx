import React, { useState } from "react";
import { useProduct, useApiResource } from "../product-context";
import { api } from "../api";
import {
  assetAmount,
  money,
  signedMoney,
  weight,
  bps,
  edge,
  num,
  date,
  elapsed,
  status,
} from "../format";
import {
  PageHeader,
  Card,
  MetricCard,
  StatusBadge,
  Badge,
  Button,
  DataTable,
  ErrorState,
  LoadingState,
  Modal,
  AdvancedSection,
  ConfirmModal,
  HealthIndicator,
  Icon,
  Pagination,
} from "./ui";
import { FxControls } from "./product-controls";
import { feeAmount } from "./commissions";
const labels = {
  DETECTED: "Observada",
  ELIGIBLE: "Ejecutable",
  EXECUTION_STARTED: "En ejecución",
  EXECUTED: "Ejecutada",
  EXPIRED: "Vencida",
  REJECTED: "Descartada",
  INVALIDATED: "Invalidada",
  COMPLETED: "Completado",
  RECOVERED: "Recuperado",
  FAILED_SAFE: "Finalizado sin exposición",
  RECOVERY_REQUIRED: "Requiere recuperación",
  RECOVERING: "Recuperando",
  PLANNED: "Preparado",
  BOOTSTRAP: "Preparación",
  REBALANCE: "Rebalanceo",
  UNWIND: "Desarme",
  ARBITRAGE: "Arbitraje",
  FILLED: "Completada",
  PARTIALLY_FILLED: "Parcial",
  NEW: "Pendiente",
  CANCELED: "Cancelada",
  BLOCKED: "Pendiente",
  AUTOMATIC: "Ajuste automático",
  RUNNING: "En curso",
  NO_FILL: "Sin ejecución",
  INTENT: "Preparada",
  SUBMITTING: "Enviando",
};
export const fxStatus = (value) => {
  const key = String(value || "").toUpperCase();
  return labels[key] || (key.startsWith("LEG_") ? "En ejecución" : status(key));
};
export function InventoryTable({ inventory, expanded = false }) {
  return (
    <DataTable
      headers={
        expanded
          ? [
              "Activo",
              "Cantidad propia",
              "Valor equivalente",
              "Distribución",
              "Disponible",
              "Reservado",
              "Objetivo",
            ]
          : [
              "Activo",
              "Cantidad",
              "Valor equivalente",
              "Actual / objetivo",
              "Estado",
            ]
      }
      rows={(inventory?.items || []).map((i) => (
        <tr key={i.asset}>
          <td>
            <span className="asset-tag">{i.asset.slice(0, 1)}</span>
            <strong>{i.asset}</strong>
          </td>
          <td>{assetAmount(i.owned, i.asset)}</td>
          <td>{money(i.valueUSDT)}</td>
          <td>
            {Number(i.owned) > 0 ? inventory.valuationComplete === false ? "Valoración pendiente" : weight(i.pct) : "Sin asignar"}
            {!expanded && (
              <small>
                Objetivo {i.target ? weight(i.target) : "Transitorio"}
              </small>
            )}
          </td>
          {expanded ? (
            <>
              <td>{assetAmount(i.available, i.asset)}</td>
              <td>{assetAmount(i.reserved, i.asset)}</td>
              <td>{i.target ? weight(i.target) : "Transitorio"}</td>
            </>
          ) : (
            <td>
              <Badge
                tone={
                  Number(i.owned) === 0
                    ? "neutral"
                    : i.band === "NORMAL"
                      ? "good"
                      : "warn"
                }
              >
                {Number(i.owned) === 0
                  ? "Sin inventario"
                  : inventory.valuationComplete === false
                    ? "Esperando precios"
                    : i.band === "NORMAL"
                    ? "En rango"
                    : i.band === "TRANSIENT"
                      ? "Transitorio"
                      : "Necesita ajuste"}
              </Badge>
            </td>
          )}
        </tr>
      ))}
      empty="El inventario se prepara automáticamente al iniciar FX."
    />
  );
}
export function MarketReadiness({ health }) {
  const h = health || {};
  return (
    <div className="market-readiness">
      <HealthIndicator
        label="Mercado Spot"
        healthy={!!h.healthy}
        text={
          h.healthy
            ? "Operativo"
            : h.symbols
              ? `${h.fresh}/${h.symbols} actualizados`
              : "Inicializando"
        }
      />
      <p>Mercados monitoreados: {h.symbols ?? 0} · Actualizados: {h.fresh ?? 0} · Rutas operables: {h.readyRoutes ?? 0}</p>
      {!h.healthy && (
        <p>
          Esperando precios actualizados
          {h.symbols ? ` de ${Math.max(0, h.symbols - h.fresh)} mercados` : ""}.
          El sistema está confirmando sus libros.
        </p>
      )}
      {h.healthy && h.fresh < h.symbols && (
        <p>
          Las rutas disponibles tienen precios actuales. {h.symbols - h.fresh}{" "}
          mercados secundarios se están actualizando.
        </p>
      )}
    </div>
  );
}
export function OpportunitiesTable({ rows = [], details = false }) {
  const [selected, setSelected] = useState(null);
  return (
    <>
      <DataTable
        headers={[
          "Ruta",
          "Bruto",
          "Costos",
          "Neto",
          "Capital posible",
          "Ganancia estimada",
          "Estado",
          "Edad",
        ]}
        rows={rows.map((o) => {
          const e = o.evidence || {};
          return (
            <tr key={o.id}>
              <td>
                <button
                  className="text-button route-label"
                  onClick={() => setSelected(o)}
                >
                  {e.route?.join(" → ") || o.routeKey}
                </button>
              </td>
              <td>{edge(o.grossEdgeBps)}</td>
              <td>
                {edge(
                  Number(e.estimatedFeesBps || 0) +
                    Number(e.estimatedSlippageBps || 0) +
                    Number(e.executionBufferBps || 0),
                )}
              </td>
              <td className={Number(o.netEdgeBps) > 0 ? "positive" : ""}>
                {edge(o.netEdgeBps)}
              </td>
              <td>
                {e.sizeUSDT != null
                  ? money(e.sizeUSDT)
                  : assetAmount(o.size, e.route?.[0] || "USDT")}
              </td>
              <td>
                {e.expectedNetPnlUSDT != null
                  ? money(e.expectedNetPnlUSDT)
                  : assetAmount(o.expectedNetPnl, e.route?.[0] || "USDT")}
              </td>
              <td>
                <Badge tone={o.status === "ELIGIBLE" ? "good" : "neutral"}>
                  {fxStatus(o.status)}
                </Badge>
              </td>
              <td>
                {elapsed(
                  Date.now() -
                    new Date(o.lastMaterialAt || o.createdAt).getTime(),
                )}
                <small>Último cambio relevante</small>
              </td>
            </tr>
          );
        })}
        empty="No hay diferencias de precio elegibles. FX sigue esperando condiciones suficientes después de costos."
      />
      {selected && (
        <Modal title="Oportunidad FX" close={() => setSelected(null)}>
          <p className="route-heading">
            {selected.evidence?.route?.join(" → ")}
          </p>
          <div className="confirmation-summary">
            <div>
              <span>Ventaja neta esperada</span>
              <strong>{bps(selected.netEdgeBps)}</strong>
            </div>
            <div>
              <span>Ganancia estimada</span>
              <strong>
                {assetAmount(
                  selected.expectedNetPnl,
                  selected.evidence?.route?.[0],
                )}
              </strong>
            </div>
          </div>
          <p className="hint">
            Una estimación no es un beneficio realizado. Los libros y la ventaja se
            vuelven a comprobar antes de ejecutar.
          </p>
          <AdvancedSection title="Costos y evidencia">
            <dl className="compact-details">
              {[
                ["Comisiones", selected.evidence?.estimatedFeesBps],
                [
                  "Profundidad y redondeo",
                  selected.evidence?.estimatedSlippageBps,
                ],
                ["Margen de seguridad", selected.evidence?.executionBufferBps],
              ].map(([label, v]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{bps(v)}</dd>
                </div>
              ))}
            </dl>
          </AdvancedSection>
        </Modal>
      )}
    </>
  );
}
export function CycleDetail({ id, close }) {
  const r = useApiResource("/fx/cycles/" + id);
  if (!r.data)
    return (
      <Modal title="Detalle del ciclo" close={close}>
        {r.error ? (
          <ErrorState error={r.error} retry={r.reload} />
        ) : (
          <LoadingState />
        )}
      </Modal>
    );
  const { cycle: c, legs, fills } = r.data;
  return (
    <Modal
      title="Ciclo FX"
      description={c.route?.assets?.join(" → ")}
      close={close}
      className="detail-modal"
    >
      <div className="metrics three">
        <MetricCard
          label="Resultado esperado"
          value={money(c.expected?.netPnlUSDT)}
        />
        <MetricCard
          label="Resultado real"
          value={signedMoney(c.actual?.netPnlUSDT)}
        />
        <MetricCard label="Duración" value={elapsed(c.durationMs)} />
      </div>
      <dl className="compact-details">
        <div>
          <dt>Estado</dt>
          <dd>{fxStatus(c.status)}</dd>
        </div>
        <div>
          <dt>Capital inicial</dt>
          <dd>{assetAmount(c.startAmount, c.startAsset)}</dd>
        </div>
        <div>
          <dt>Comisiones reales</dt>
          <dd>{money(c.actual?.feesUSDT)}</dd>
        </div>
        <div>
          <dt>Costo de recuperación</dt>
          <dd>{money(c.actual?.recoveryCostUSDT)}</dd>
        </div>
      </dl>
      <Card title="Conversiones">
        <DataTable
          headers={["Mercado", "De", "A", "Resultado"]}
          rows={legs.map((l) => (
            <tr key={l.id}>
              <td>{l.symbol}</td>
              <td>{assetAmount(l.inputAmount, l.fromAsset)}</td>
              <td>{assetAmount(l.outputAmount, l.toAsset)}</td>
              <td>{l.recovery ? "Recuperación" : fxStatus(l.status)}</td>
            </tr>
          ))}
        />
      </Card>
      <AdvancedSection title="Ejecuciones y comisiones nativas">
        <DataTable
          headers={["Mercado", "Cantidad", "Precio", "Comisión"]}
          rows={fills.map((f) => (
            <tr key={f.id}>
              <td>{f.symbol}</td>
              <td>{num(f.quantity, 6)}</td>
              <td>{num(f.price, 5)}</td>
              <td title={String(f.commission) + " " + f.commissionAsset}>
                {feeAmount(f.commission, f.commissionAsset)}
              </td>
            </tr>
          ))}
        />
      </AdvancedSection>
    </Modal>
  );
}
function CyclesTable({ cycles }) {
  const [selected, setSelected] = useState(null);
  return (
    <>
      <DataTable
        headers={[
          "Ruta / tipo",
          "Capital",
          "Esperado",
          "Real",
          "Comisiones",
          "Resultado",
          "Duración",
        ]}
        rows={cycles.map((c) => (
          <tr key={c.id}>
            <td>
              <button
                className="text-button route-label"
                onClick={() => setSelected(c.id)}
              >
                {c.route?.assets?.join(" → ")}
              </button>
              <small>{fxStatus(c.kind)}</small>
            </td>
            <td>{assetAmount(c.startAmount, c.startAsset)}</td>
            <td>{money(c.expected?.netPnlUSDT)}</td>
            <td
              className={
                Number(c.actual?.netPnlUSDT) >= 0 ? "positive" : "negative"
              }
            >
              {signedMoney(c.actual?.netPnlUSDT)}
            </td>
            <td>{money(c.actual?.feesUSDT)}</td>
            <td>{fxStatus(c.status)}</td>
            <td>{elapsed(c.durationMs)}</td>
          </tr>
        ))}
        empty="Todavía no hay arbitrajes. Las preparaciones se muestran en Movimientos de inventario."
      />
      {selected && (
        <CycleDetail id={selected} close={() => setSelected(null)} />
      )}
    </>
  );
}
export function FxPanel({ navigate }) {
  const { data, refresh } = useProduct(),
    f = data.fx,
    v = data.consolidation.areas.fx,
    [unwind, setUnwind] = useState(null),
    [acknowledge, setAcknowledge] = useState(false),
    [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null);
  async function doReconcile(ack) {
    setBusy(true);
    try {
      await api.post("/fx/reconcile", {
        expectedMode: f.mode,
        ...(ack ? { confirmation: "RECONCILE FX" } : {}),
      });
      setAcknowledge(false);
      setError(null);
      await refresh();
    } catch (e) {
      if (e.code === "FX_MISMATCH_ACK_REQUIRED") {
        setAcknowledge(true);
        setError(null);
      } else setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function previewUnwind() {
    setBusy(true);
    try {
      setUnwind(await api.get("/fx/unwind-preview"));
      setAccepted(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function doUnwind() {
    setBusy(true);
    try {
      await api.post("/fx/unwind", {
        expectedMode: f.mode,
        confirmation: "UNWIND FX",
        requestId: crypto.randomUUID(),
        revision: unwind.revision,
        confirmLive: f.mode === "LIVE" && accepted,
      });
      setUnwind(null);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="FX"
        eyebrow="Binance Spot"
        description="Arbitraje relativo entre ARS, USDT y USDC. Inventario propio y capital separado."
      >
        <StatusBadge state={f.control?.state || f.state} configured={f.configured} />
        <Badge tone={f.mode === "LIVE" ? "live" : "paper"}>{f.mode}</Badge>
        <FxControls navigate={navigate} />
      </PageHeader>
      <div className="metrics five">
        <MetricCard
          label="Capital asignado"
          value={money(f.authorizedCapital)}
        />
        <MetricCard label="Patrimonio" value={money(v.equity)} />
        <MetricCard label="Disponible" value={money(v.available)} />
        <MetricCard
          label="PnL hoy"
          value={signedMoney(v.pnlToday)}
          sub="Resultado registrado · UTC"
        />
        <MetricCard
          label="PnL acumulado"
          value={signedMoney(v.pnlTotal)}
          sub="Patrimonio menos capital · incluye revalorización"
        />
      </div>
      <div className="fx-status-row">
        <MarketReadiness health={f.marketHealth} />
        <div className="fx-update">
          <span>Última actualización</span>
          <strong>{date(data.at)}</strong>
          {f.mode === "LIVE" && (
            <small>
              Cuenta Spot:{" "}
              {f.privateHealth === "CONNECTED"
                ? "Accesible"
                : "Pendiente de verificar"}
            </small>
          )}
        </div>
      </div>
      {f.state === "DEGRADED" && (
        <ErrorState error={{ code: f.reason || "FX_PREFLIGHT_BLOCKED" }} />
      )}
      {error && <ErrorState error={error} />}
      <Card
        title="Inventario"
        description="Los activos puente se utilizan de forma transitoria; no son un objetivo de inversión."
        extra={
          <Button variant="ghost small" onClick={() => navigate("fxSettings")}>
            Configurar
            <Icon name="arrow" />
          </Button>
        }
      >
        <InventoryTable inventory={f.inventory} />
      </Card>
      <Card
        title="Oportunidades recientes"
        extra={
          <Button
            variant="ghost small"
            onClick={() => navigate("fxOpportunities")}
          >
            Ver todas
            <Icon name="arrow" />
          </Button>
        }
      >
        <OpportunitiesTable rows={(f.opportunities || []).slice(0, 5)} />
      </Card>
      <Card title="Ciclos recientes">
        <CyclesTable cycles={(f.cycles || []).slice(0, 10)} />
      </Card>
      <AdvancedSection title="Movimientos de inventario">
        {(f.inventoryMovements || []).map(m => <div key={m.id}>
          <h3>{m.kind === "BOOTSTRAP" ? "Preparación inicial de capital" : fxStatus(m.kind)}</h3>
          <p>{date(m.createdAt)} · {fxStatus(m.status)} · Costo: {money(m.costUSDT)}</p>
          <CyclesTable cycles={m.operations || []} />
        </div>)}
        {!f.inventoryMovements?.length && <p className="hint">Todavía no hay movimientos de inventario.</p>}
      </AdvancedSection>
      <div className="bottom-grid fx-bottom-grid">
        <Card
          title="Referencia USD/ARS"
          description="Estimación obtenida comparando mercados relacionados. Es una referencia teórica y no implica que exista una oportunidad ejecutable."
        >
          {
            <div className="fair-values">
              {[
                ...["USDT", "USDC"].map(
                  (asset) =>
                    f.fairValue?.find((r) => r.asset === asset) || { asset },
                ),
                ...(f.fairValue || []).filter(
                  (r) => !["USDT", "USDC"].includes(r.asset),
                ),
              ].map((r) => (
                <div key={r.asset}>
                  <div>
                    <strong>
                      {r.asset === "USDT" ? "USDT/ARS directo" : r.asset === "USDC" ? "USDC/ARS ajustado" : r.asset + " implícito"}
                    </strong>
                    <small>
                      {r.sellARSPerUSDT == null
                        ? "Esperando precios actualizados"
                        : `Fuente: ${(r.symbols || []).join(" · ")} · Actualización: ${num(r.age / 1000, 1)} s`}
                    </small>
                  </div>
                  <span>
                    <strong>
                      {r.sellARSPerUSDT == null
                        ? "—"
                        : "$ " + num(r.sellARSPerUSDT, 2, 2)}
                    </strong>
                    {r.sellARSPerUSDT != null && (
                      <small>
                        $ {num(r.buyARSPerUSDT, 2, 2)} ·{" "}
                        Diferencia: {bps(r.differenceBps)}
                      </small>
                    )}
                  </span>
                </div>
              ))}
            </div>
          }
          <p className="info-caption">
            Estas referencias no representan una oportunidad ejecutable por sí
            solas. Cada ciclo se evalúa con profundidad y costos.
          </p>
        </Card>
        <div className="stack">
          {f.lastRebalance && (
            <Card title="Último ajuste de inventario">
              <dl className="compact-details">
                <div>
                  <dt>Motivo</dt>
                  <dd>{fxStatus(f.lastRebalance.kind)}</dd>
                </div>
                <div>
                  <dt>Resultado</dt>
                  <dd>{fxStatus(f.lastRebalance.status)}</dd>
                </div>
                <div>
                  <dt>Costo</dt>
                  <dd>{money(f.lastRebalance.costUSDT)}</dd>
                </div>
                <div>
                  <dt>Fecha</dt>
                  <dd>{date(f.lastRebalance.createdAt)}</dd>
                </div>
              </dl>
              <AdvancedSection title="Distribución antes y después">
                <DataTable
                  headers={["Activo", "Antes", "Después"]}
                  rows={(f.lastRebalance.after?.items || []).map((i) => (
                    <tr key={i.asset}>
                      <td>{i.asset}</td>
                      <td>
                        {assetAmount(
                          f.lastRebalance.before?.items?.find(
                            (b) => b.asset === i.asset,
                          )?.owned,
                          i.asset,
                        )}
                      </td>
                      <td>{assetAmount(i.owned, i.asset)}</td>
                    </tr>
                  ))}
                />
              </AdvancedSection>
            </Card>
          )}
          {Number(f.authorizedCapital) > 0 && f.state === "STOPPED" && (
            <Card title="Administrar capital">
              <p className="hint">
                STOP conserva el inventario. El desarme convierte únicamente los
                activos propios a USDT y registra su costo.
              </p>
              <Button variant="ghost" loading={busy} onClick={previewUnwind}>
                Desarmar capital FX
              </Button>
            </Card>
          )}
          {f.incidents?.some((i) => i.status === "OPEN") && (
            <Card title="Incidentes pendientes">
              <p>
                FX necesita revisar su ejecución o sus fondos antes de iniciar
                nuevas operaciones.
              </p>
              <Button
                variant="ghost"
                loading={busy}
                onClick={() => doReconcile(false)}
              >
                Conciliar operaciones
              </Button>
            </Card>
          )}
        </div>
      </div>
      {acknowledge && (
        <ConfirmModal
          title="Reconocer movimientos externos"
          close={() => setAcknowledge(false)}
          onConfirm={() => doReconcile(true)}
          confirmLabel="Reconocer y conciliar"
          loading={busy}
        >
          <p>
            Binance muestra cambios en activos externos. Se mantendra
            exactamente el inventario propio de FX; solo se registrara una nueva
            referencia de los fondos personales. Si falta respaldo propio, la
            conciliacion seguira bloqueada.
          </p>
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
      {unwind && (
        <ConfirmModal
          title="Desarmar capital FX"
          close={() => setUnwind(null)}
          onConfirm={doUnwind}
          loading={busy}
          confirmLabel="Convertir inventario propio a USDT"
          disabled={!unwind.ready || (f.mode === "LIVE" && !accepted)}
        >
          <p>
            Se convertirá el inventario propio que cumpla filtros y límites. Los
            fondos externos no se utilizan.
          </p>
          <InventoryTable inventory={unwind.inventory} />
          <p className="hint">
            Costo estimado: {money(unwind.estimatedCostUSDT)}
          </p>
          {!unwind.ready && (
            <ErrorState
              error={{
                code:
                  unwind.checks.find((c) => !c.ok)?.details?.reasonCode ||
                  "FX_PREFLIGHT_BLOCKED",
              }}
            />
          )}
          {f.mode === "LIVE" && (
            <label className="check-field">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              Entiendo que se realizarán conversiones Spot reales.
            </label>
          )}
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
    </>
  );
}
export function FxOpportunities() {
  const { data } = useProduct(),
    [filter, setFilter] = useState("ALL"),
    [page, setPage] = useState(1),
    resource = useApiResource(
      `/fx/opportunities?fxMode=${data.fx.mode}&filter=${filter}&page=${page}`,
    );
  return (
    <>
      <PageHeader
        title="Oportunidades FX"
        description="Diferencias relativas de precio evaluadas con profundidad, comisiones y límites."
      />
      <Card
        title="Rutas observadas"
        extra={
          <div className="segmented compact">
            {[
              ["ALL", "Todas"],
              ["ELIGIBLE", "Ejecutables"],
              ["TERMINAL", "Finalizadas"],
            ].map(([key, label]) => (
              <button
                key={key}
                className={filter === key ? "active" : ""}
                onClick={() => {
                  setFilter(key);
                  setPage(1);
                }}
              >
                {label} ({resource.data?.counts?.[key] ?? "—"})
              </button>
            ))}
          </div>
        }
      >
        {resource.error ? (
          <ErrorState error={resource.error} retry={resource.reload} />
        ) : resource.loading ? (
          <LoadingState />
        ) : (
          <>
            <OpportunitiesTable rows={resource.data?.rows || []} />
            <Pagination
              page={page}
              pages={Math.ceil((resource.data?.total || 0) / 20)}
              setPage={setPage}
            />
          </>
        )}
      </Card>
      <p className="info-caption">
        Se conservan cambios relevantes, no cada tick de mercado. La ganancia
        estimada no equivale a un resultado realizado.
      </p>
    </>
  );
}
