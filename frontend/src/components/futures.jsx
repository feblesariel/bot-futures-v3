import React, { useState, useRef } from "react";
import { useProduct, useApiResource } from "../product-context";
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
import { FuturesControls } from "./product-controls";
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
  const { refresh } = useProduct(),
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
          "Margen",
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
            <td>{money(p.margin, p.settlementAsset)}</td>
            <td
              className={Number(p.unrealizedPnl) >= 0 ? "positive" : "negative"}
            >
              {signedMoney(p.unrealizedPnl, p.settlementAsset)}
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
function CloseOwnedPositions() {
  const { data, refresh } = useProduct(),
    f = data.futures,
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
            moneda {f.settlementAsset}. Futuros pausará nuevas entradas; FX
            conserva su funcionamiento independiente.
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
export function FuturesPanel({ navigate }) {
  const { data } = useProduct(),
    f = data.futures,
    v = data.consolidation.areas.futures,
    cap = f.capital || {};
  return (
    <>
      <PageHeader
        title="Futuros"
        description="Contratos perpetuos de Binance. Capital y riesgo independientes de FX."
        eyebrow="Binance Futures"
      >
        <StatusBadge state={f.state} configured={f.configured} />
        <Badge tone={f.mode === "LIVE" ? "live" : "paper"}>{f.mode}</Badge>
        <FuturesControls navigate={navigate} />
      </PageHeader>
      {!f.configured && (
        <Card
          className="setup-card"
          title="Futuros todavía no está configurado"
        >
          <p>
            Asigná capital, elegí PAPER o LIVE y revisá los límites de riesgo.
            PAPER no necesita claves privadas Binance.
          </p>
          <Button variant="primary" onClick={() => navigate("futuresSettings")}>
            Configurar Futuros
            <Icon name="arrow" />
          </Button>
        </Card>
      )}
      {f.state === "DEGRADED" && (
        <ErrorState
          error={{
            code: f.degradedReason || f.error?.code || "MARKET_WS_STALE",
          }}
        />
      )}
      <div className="metrics four">
        <MetricCard
          label="Capital asignado"
          value={money(f.policy?.allocatedCapital, f.settlementAsset)}
        />
        <MetricCard label="Disponible" value={money(v.available)} />
        <MetricCard
          label="PnL hoy"
          value={signedMoney(v.pnlToday)}
          sub="Resultado registrado · UTC"
        />
        <MetricCard
          label="Riesgo abierto"
          value={money(cap.openRisk, f.settlementAsset)}
          sub={"Máximo " + percent(f.policy?.maxTotalOpenRiskPct)}
        />
      </div>
      <Card
        title="Posiciones abiertas"
        extra={
          <div className="button-group">
            <Badge>
              {f.positions?.filter((p) => !p.external).length || 0} propias
            </Badge>
            <CloseOwnedPositions />
          </div>
        }
      >
        <Positions positions={f.positions || []} />
      </Card>
      <div className="bottom-grid">
        <Card title="Última actividad">
          <ActivityStatus state={f.state}>
            {data.activity.find((e) => e.area === "FUTURES")?.message ||
              (f.state === "RUNNING"
                ? "Buscando señales dentro de los límites configurados."
                : f.state === "DEGRADED"
                  ? "Requiere atención antes de abrir nuevas operaciones."
                  : "Futuros está detenido. No busca nuevas entradas.")}
          </ActivityStatus>
          <dl className="compact-details">
            <div>
              <dt>Último escaneo</dt>
              <dd>{date(f.scan?.last)}</dd>
            </div>
            <div>
              <dt>Mercados del universo</dt>
              <dd>{f.scan?.counters?.universe ?? "—"}</dd>
            </div>
            <div><dt>Elegibles</dt><dd>{f.scan?.counters?.eligible ?? "—"}</dd></div>
            <div><dt>Analizados en el último escaneo</dt><dd>{f.scan?.counters?.analyzed ?? "—"}</dd></div>
            <div><dt>Seguimiento activo</dt><dd>{f.scan?.counters?.activeWatch ?? "—"}</dd></div>
            <div><dt>Oportunidades en evaluación</dt><dd>{f.scan?.counters?.opportunitiesInEvaluation ?? "—"}</dd></div>
            <div>
              <dt>Aprendizaje</dt>
              <dd>
                {f.learning?.state === "ACTIVE"
                  ? "Activo"
                  : f.learning?.sampleCount
                    ? "Reuniendo evidencia"
                    : "Sin operaciones suficientes"}
              </dd>
            </div>
          </dl>
          <Button variant="ghost" onClick={() => navigate("scanner")}>
            Ver mercados
            <Icon name="arrow" />
          </Button>
        </Card>
        <Card title="Capital y protección">
          <dl className="compact-details">
            <div>
              <dt>Patrimonio propio</dt>
              <dd>{money(v.equity)}</dd>
            </div>
            <div>
              <dt>Margen reservado</dt>
              <dd>{money(v.reserved)}</dd>
            </div>
            <div>
              <dt>PnL acumulado</dt>
              <dd>{signedMoney(v.pnlTotal)}</dd>
            </div>
            <div>
              <dt>Máximo de posiciones</dt>
              <dd>{f.policy?.maxOpenPositions}</dd>
            </div>
          </dl>
          <Button variant="ghost" onClick={() => navigate("futuresSettings")}>
            Revisar configuración
            <Icon name="arrow" />
          </Button>
        </Card>
      </div>
    </>
  );
}
export function Markets() {
  const { data } = useProduct(),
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
              <td title={money(row.quoteVolume, row.settlementAsset || data.futures.settlementAsset)}>
                {compactMoney(
                  row.quoteVolume,
                  row.settlementAsset || data.futures.settlementAsset,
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
  const { data } = useProduct(),
    [filter, setFilter] = useState("active"),
    [page, setPage] = useState(1),
    [detail, setDetail] = useState(null),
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
      {detailError && <ErrorState error={detailError} />}{" "}
      {detail && (
        <Modal
          title={
            detail.symbol || detail.summary?.symbol || "Oportunidad Futuros"
          }
          close={() => setDetail(null)}
        >
          <div className="confirmation-summary">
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
