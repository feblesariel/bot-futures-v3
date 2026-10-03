import React, { useState, useRef } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { api } from "../api";
import {
  money,
  signedMoney,
  num,
  price,
  percent,
  compactMoney,
  opportunityScore,
  date,
  status,
} from "../format";
import {
  PageHeader,
  Card,
  MetricCard,
  StatusBadge,
  Badge,
  ActivityStatus,
  Button,
  DataTable,
  ErrorState,
  LoadingState,
  Modal,
  ConfirmModal,
  Pagination,
  Icon,
} from "./ui";
import PositionDetail from "./position-detail";
export function PositionView({ id, close }) {
  const r = useApiResource("/positions/" + id);
  return r.data ? (
    <PositionDetail position={r.data} close={close} />
  ) : (
    <Modal title="Detalle de posición" close={close}>
      {r.error ? (
        <ErrorState error={r.error} retry={r.reload} />
      ) : (
        <LoadingState />
      )}
    </Modal>
  );
}
export function Positions({ positions = [] }) {
  const { refresh } = useTrading(),
    [selected, setSelected] = useState(null),
    [closing, setClosing] = useState(null),
    [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null);
  async function closePosition() {
    setBusy(true);
    try {
      await api.post("/positions/" + closing.id + "/close", {
        confirmLive: closing.mode === "LIVE" && accepted,
      });
      setClosing(null);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <DataTable
        headers={[
          "Contrato",
          "Dirección",
          "Exposición / Margen",
          "Entrada / Actual",
          "PnL no realizado",
          "Protección",
          "",
        ]}
        rows={positions.map((p) => (
          <tr key={p.id}>
            <td>
              <button
                className="text-button table-primary"
                onClick={() => setSelected(p.id)}
              >
                {p.symbol}
              </button>
              <small>
                {p.external ? "Externa · sólo lectura" : status(p.strategy)}
              </small>
            </td>
            <td>
              <Badge tone={p.side === "LONG" ? "good" : "danger"}>
                {p.side}
              </Badge>
            </td>
            <td><div className="financial-cell"><strong>{p.leverage != null ? p.leverage + "×" : "—"}</strong><small>{money(p.notional, p.settlementAsset)} nocional</small><small>{money(p.margin, p.settlementAsset)} margen</small><small>{num(p.remainingQuantity ?? p.quantity, 8)} cantidad</small></div></td>
            <td><div className="financial-cell">{price(p.entryPrice,p.tickSize)}<small>{price(p.markPrice ?? p.currentPrice,p.tickSize)}</small></div></td>
            <td
              className={Number(p.unrealizedPnl) >= 0 ? "positive" : "negative"}
            >
              <div className="financial-cell">{signedMoney(p.unrealizedPnl, p.settlementAsset)}<small>{num(p.currentR, 2)} R · Riesgo {money(p.currentRiskUsd ?? p.plannedRiskUsd, p.settlementAsset)}</small></div>
            </td>
            <td>
              <span className="table-primary">
                SL {price(p.currentStop ?? p.stopPrice, p.tickSize)}
              </span>
              <small>TP {price(p.targetPrice, p.tickSize)}</small>
            </td>
            <td>
              <div className="button-group">
                <Button variant="ghost small" onClick={() => setSelected(p.id)}>
                  Detalle
                </Button>
                {!p.external && (
                  <Button
                    variant="ghost small"
                    onClick={() => {
                      setClosing(p);
                      setAccepted(false);
                      setError(null);
                    }}
                  >
                    Cerrar
                  </Button>
                )}
              </div>
            </td>
          </tr>
        ))}
        empty="No hay posiciones abiertas. Las operaciones aparecerán cuando Futuros esté activo y encuentre una oportunidad elegible."
      />
      {selected && (
        <PositionView id={selected} close={() => setSelected(null)} />
      )}{" "}
      {closing && (
        <ConfirmModal
          title={"Cerrar " + closing.symbol}
          close={() => setClosing(null)}
          onConfirm={closePosition}
          confirmLabel="Cerrar posición"
          loading={busy}
          disabled={closing.mode === "LIVE" && !accepted}
        >
          <p>Esta acción cierra únicamente esta posición propia de Futuros.</p>
          {closing.mode === "LIVE" && (
            <label className="check-field">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              Confirmo el cierre de esta posición real.
            </label>
          )}
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
    </>
  );
}
export function CloseOwnedPositions() {
  const { data, refresh } = useTrading(),
    f = data,
    positions = (f.positions || []).filter(
      (p) =>
        !p.external &&
        !p.imported &&
        p.managedByBot !== false &&
        p.strategy !== "IMPORTED" &&
        p.mode === f.mode &&
        p.settlementAsset === f.settlementAsset,
    ),
    storageKey = `v3_close_${f.mode}_${f.settlementAsset}`,
    request = useRef(null),
    [open, setOpen] = useState(false),
    [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null),
    [result, setResult] = useState(null);
  if (!request.current) {
    try {
      request.current = JSON.parse(sessionStorage.getItem(storageKey));
    } catch {
      /* Invalid local UI state cannot authorize a financial action. */
    }
  }
  if (positions.length < 2 && !open && !request.current?.submitted) return null;
  async function perform() {
    setBusy(true);
    setError(null);
    const reconcileOnly = request.current.submitted;
    try {
      let value;
      if (request.current.submitted)
        value = await api.get("/positions/close-all/" + request.current.id);
      else {
        request.current.submitted = true;
        sessionStorage.setItem(storageKey, JSON.stringify(request.current));
        value = await api.post("/positions/close-all", {
          requestId: request.current.id,
          mode: f.mode,
          settlementAsset: f.settlementAsset,
          confirmLive: f.mode === "LIVE" && accepted,
        });
      }
      setResult(value);
      if (value.state === "COMPLETED") {
        sessionStorage.removeItem(storageKey);
        request.current = null;
      }
      await refresh();
    } catch (e) {
      if (
        !reconcileOnly &&
        request.current &&
        [
          "CONTEXT_CHANGED",
          "CONTEXT_BUSY",
          "CLOSE_ALL_BUSY",
          "LIVE_CONFIRMATION_REQUIRED",
          "DATABASE_LEASE_LOST",
          "INVALID_CLOSE_ALL_REQUEST",
        ].includes(e.code)
      ) {
        sessionStorage.removeItem(storageKey);
        request.current.submitted = false;
      }
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant="ghost small"
        onClick={() => {
          if (!request.current)
            request.current = { id: crypto.randomUUID(), submitted: false };
          setError(null);
          setResult(null);
          setAccepted(false);
          setOpen(true);
        }}
      >
        {request.current?.submitted
          ? "Consultar cierre pendiente"
          : "Cerrar posiciones propias"}
      </Button>
      {open && (
        <Modal
          title="Cerrar posiciones Futuros"
          close={() => !busy && setOpen(false)}
        >
          <p className="hint">
            Se cerrarán únicamente las posiciones propias del entorno {f.mode} y
            moneda {f.settlementAsset}. El bot pausará nuevas entradas.
          </p>
          <DataTable
            headers={["Contrato", "Dirección", "Margen"]}
            rows={positions.map((p) => (
              <tr key={p.id}>
                <td>{p.symbol}</td>
                <td>{p.side}</td>
                <td>{money(p.margin, p.settlementAsset)}</td>
              </tr>
            ))}
          />
          {f.mode === "LIVE" && !request.current?.submitted && !result && (
            <label className="check-field">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              Confirmo el cierre de estas posiciones reales.
            </label>
          )}
          {result && (
            <p className="hint">
              {result.state === "COMPLETED"
                ? "El cierre terminó. Futuros permanece en pausa hasta que decidas iniciar nuevamente."
                : "Hay cierres por confirmar. Consultá el estado antes de realizar otra acción."}
            </p>
          )}
          {error && <ErrorState error={error} />}
          <div className="modal-actions">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Cerrar ventana
            </Button>
            {result?.state !== "COMPLETED" && (
              <Button
                variant={request.current?.submitted ? "ghost" : "stop"}
                loading={busy}
                disabled={
                  !request.current?.submitted && f.mode === "LIVE" && !accepted
                }
                onClick={perform}
              >
                {request.current?.submitted
                  ? "Consultar estado"
                  : "Confirmar cierre"}
              </Button>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
export function Markets() {
  const { data } = useTrading(),
    r = useApiResource("/scanner"),
    [busy, setBusy] = useState(false),
    [query, setQuery] = useState(""),
    [page, setPage] = useState(1),
    [scanError, setScanError] = useState(null);
  async function scan() {
    setBusy(true);
    setPage(1);
    setScanError(null);
    try {
      await api.post("/scanner/refresh");
      await r.reload();
    } catch (e) {
      setScanError(e);
    } finally {
      setBusy(false);
    }
  }
  const matchedRows = (r.data?.rows || []).filter((row) =>
      row.symbol?.includes(query.toUpperCase()),
    ),
    rows = matchedRows.slice((page - 1) * 20, page * 20);
  return (
    <>
      <PageHeader
        title="Mercados"
        eyebrow="Futuros"
        description="Universo de contratos y condiciones observadas en el último escaneo."
      >
        <Button variant="ghost" loading={busy} onClick={scan}>
          Actualizar mercados
        </Button>
      </PageHeader>
      <div className="metrics four">
        <MetricCard
          label="Mercados del universo"
          value={r.data?.counters?.universe ?? "—"}
        />
        <MetricCard
          label="Elegibles"
          value={r.data?.counters?.eligible ?? "—"}
        />
        <MetricCard
          label="Analizados en el último escaneo"
          value={r.data?.counters?.analyzed ?? "—"}
          sub={date(r.data?.last)}
        />
        <MetricCard label="Seguimiento activo" value={r.data?.counters?.activeWatch ?? "—"} />
      </div>
      <Card
        title="Contratos"
        extra={
          <input
            className="search-input"
            aria-label="Buscar contrato"
            placeholder="Buscar contrato…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setPage(1);
            }}
          />
        }
      >
        <div className="markets-table"><DataTable
          headers={["Contrato", "Volumen", "Régimen", "Confianza", "Puntaje", "Estado"]}
          loading={r.loading}
          error={scanError || r.error}
          rows={rows.map((row) => (
            <tr key={row.symbol}>
              <td><a className="table-primary" href={`https://www.binance.com/es-AR/futures/${encodeURIComponent(row.symbol)}`}
                target="_blank" rel="noopener noreferrer">{row.symbol} <span aria-hidden="true">↗</span></a></td>
              <td title={money(row.quoteVolume, row.settlementAsset || data.settlementAsset)}>
                {compactMoney(
                  row.quoteVolume,
                  row.settlementAsset || data.settlementAsset,
                )}
              </td>
              <td>{r.data?.regimes?.[row.symbol]?.name ? status(r.data.regimes[row.symbol].name) : "—"}</td>
              <td>{row.confidence == null ? "—" : `${num(row.confidence, 2, 2)} / 100`}</td>
              <td>{row.score == null ? "—" : `${num(row.score, 2, 2)} / 100`}</td>
              <td>
                <Badge tone={row.eligible ? "good" : "neutral"}>
                  {row.eligible ? "Elegible" : "Fuera de filtros"}
                </Badge>
                {row.activeWatch && <> <Badge>En seguimiento</Badge></>}
              </td>
            </tr>
          ))}
          empty={
            r.data?.rows?.length
              ? "No hay contratos que coincidan con la búsqueda."
              : "Todavía no se consultaron los mercados. Actualizá el scanner para observar datos públicos; esta acción no inicia Futuros."
          }
        /></div>
        <Pagination
          page={page}
          pages={Math.ceil(matchedRows.length / 20)}
          setPage={setPage}
        />
      </Card>
    </>
  );
}
export function FuturesOpportunities() {
  const { data } = useTrading(),
    [filter, setFilter] = useState("active"),
    [page, setPage] = useState(1),
    [detail, setDetail] = useState(null),
    [positionId, setPositionId] = useState(null),
    [detailError, setDetailError] = useState(null),
    counts = useApiResource("/decision-opportunities/counts"),
    r = useApiResource(
      "/decision-opportunities?status=" +
        filter +
        "&page=" +
        page +
        "&pageSize=20",
    );
  async function open(id) {
    try {
      setDetail(await api.get("/decision-opportunities/" + id));
      setDetailError(null);
    } catch (e) {
      setDetailError(e);
    }
  }
  const rows = r.data?.rows || [];
  return (
    <>
      <PageHeader
        title="Oportunidades"
        eyebrow="Futuros"
        description="Señales observadas y el resultado de sus controles de entrada."
      />
      <Card
        title="Seguimiento"
        extra={
          <div className="segmented compact">
            {[
              ["active", "Activas"],
              ["executed", "Ejecutadas"],
              ["notExecuted", "No ejecutadas"],
            ].map(([key, label]) => (
              <button
                key={key}
                className={filter === key ? "active" : ""}
                onClick={() => {
                  setFilter(key);
                  setPage(1);
                }}
              >
                {label} ({counts.data?.[key] ?? "—"})
              </button>
            ))}
          </div>
        }
      >
        <DataTable
          headers={[
            "Contrato / estrategia",
            "Dirección",
            "Calidad",
            "Estado",
            "Detectada",
            "",
          ]}
          loading={filter !== "active" && r.loading}
          error={r.error}
          rows={rows.map((o) => (
            <tr key={o.id}>
              <td>
                <span className="table-primary">{o.symbol}</span>
                <small>{status(o.strategy)}</small>
              </td>
              <td>
                <Badge tone={o.direction === "LONG" ? "good" : "danger"}>
                  {o.direction}
                </Badge>
              </td>
              <td>
                {opportunityScore(o)}
              </td>
              <td>{o.statusLabel || status(o.status)}</td>
              <td>{date(o.detectedAt)}</td>
              <td>
                <Button variant="ghost small" onClick={() => open(o.id)}>
                  Detalle
                </Button>
              </td>
            </tr>
          ))}
          empty="No hay oportunidades en este estado. El sistema espera señales que cumplan sus reglas y límites."
        />
        <Pagination page={page} pages={r.data?.pages || 1} setPage={setPage} />
      </Card>
      {positionId && <PositionView id={positionId} close={() => setPositionId(null)} />}
      {detailError && <ErrorState error={detailError} />}{" "}
      {detail && (
        <Modal
          title={
            detail.symbol || detail.summary?.symbol || "Oportunidad Futuros"
          }
          close={() => setDetail(null)}
        >
          <div className="confirmation-summary">
            <div><span>Dirección · detectada</span><strong>{detail.direction} · {date(detail.detectedAt)}</strong></div>
            <div>
              <span>Estrategia</span>
              <strong>
                {status(detail.strategy || detail.summary?.strategy)}
              </strong>
            </div>
            <div>
              <span>Estado</span>
              <strong>{detail.statusLabel || status(detail.status || detail.summary?.status)}</strong>
            </div>
          </div>
          <p>
            {detail.conclusion ||
              detail.humanReason ||
              detail.summary?.reason ||
              "La operación depende de confirmación, calidad de la señal y límites de riesgo."}
          </p>
          {!!detail.reasonItems?.length && <><p>Motivos</p><ul>{detail.reasonItems.map(reason => <li key={reason}>{reason}</li>)}</ul></>}
          <p>{detail.active ? "Puntuación" : "Puntuación final"}: {opportunityScore(detail, detail.scoreMin)}</p>
          <Card title="Contexto y setup">
            <p>{status(detail.regime?.name)} · Confianza {num(detail.regime?.confidence, 1)} / 100</p>
            {(detail.setupExplanation || []).map((text,i) => <p key={i}>{text}</p>)}
            <dl className="compact-details">{(detail.checklist || []).filter(x => ["PASS", "FAIL"].includes(x.state)).map(item => <div key={item.key}><dt>{item.label}</dt><dd>{item.state === "PASS" ? "✓ Cumplida" : "No cumplida"}</dd></div>)}</dl>
          </Card>
          <Card title="Plan de operación">
            <dl className="compact-details">{[
              ["Entrada", price(detail.tradePlan?.entry)], ["Stop", price(detail.tradePlan?.stop)], ["Target", price(detail.tradePlan?.target)], ["R:R", num(detail.tradePlan?.rewardRisk,2)],
              ["Cantidad", detail.tradePlan?.quantity == null ? "Pendiente de sizing" : num(detail.tradePlan.quantity,8)],
              ["Nocional", money(detail.tradePlan?.notional, detail.settlementAsset)], ["Margen", money(detail.tradePlan?.margin, detail.settlementAsset)],
              ["Apalancamiento", detail.tradePlan?.leverage != null ? detail.tradePlan.leverage + "×" : "Pendiente de sizing"],
              ["Riesgo autorizado", money(detail.tradePlan?.riskUsd, detail.settlementAsset)],
              ["Riesgo %", percent(detail.tradePlan?.riskPct)],
            ].map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
            {detail.positionId && <Button onClick={() => {setPositionId(detail.positionId);setDetail(null);}}>Ver posición</Button>}
          </Card>
          <Card title="Evolución de la tesis"><ol className="activity-list">{(detail.timeline || []).filter(x => !["SCORE_RECALCULATED"].includes(x.type)).map((event,i) => <li key={event.key || i}><div><strong>{event.title}</strong><small>{date(event.at)}</small>{event.reason && <p>{event.reason}</p>}</div></li>)}</ol></Card>
          <details className="technical">
            <summary>Evidencia de evaluación</summary>
            <dl className="compact-details">{(detail.checklist || []).map(item =>
              <div key={item.key}><dt>{item.label}</dt><dd>{item.state === "PASS" ? "Aprobada" : item.state === "FAIL" ? "No cumplida" : "Sin evaluar"}</dd></div>)}</dl>
            <details><summary>Evidencia técnica</summary><pre>{JSON.stringify(detail.technical, null, 2)}</pre></details>
          </details>
        </Modal>
      )}
    </>
  );
}
