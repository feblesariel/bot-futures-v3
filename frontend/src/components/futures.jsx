import ContractLink from './contract-link';
import OpportunityDetail from './opportunity-detail';
import React, { useState, useRef } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { api } from "../api";
import {
  pnlTone,
  buildBinanceFuturesUrl,
  money,
  signedMoney,
  signedNumber,
  num,
  price,
  compactMoney,
  opportunityScore,
  status,
  positionManagement,
} from "../format";
import {
  PageHeader,
  Card,
  MetricCard,
  Badge,
  DirectionBadge,
  Button,
  DataTable,
  ErrorState,
  LoadingState,
  Modal,
  ConfirmModal,
  Pagination,
  EventTimestamp,
  DataTimestamp,
} from "./ui";
import PositionDetail, { ManagementBadges } from "./position-detail";
import PaperReviewModal from './paper-review';
import { dataIsStale } from '../data-freshness.mjs';
export function PositionView({ id, close }) {
  const { data,refresh } = useTrading(),[reviewing,setReviewing]=useState(false);
  const r = useApiResource("/positions/" + id, data?.asOf);
  return r.data ? (
    reviewing?<PaperReviewModal position={r.data} close={()=>setReviewing(false)} resolved={async()=>{await refresh();await r.reload({background:true});}}/>:<PositionDetail position={r.data} close={close} onReview={()=>setReviewing(true)}/>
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
      <div className="open-positions-table"><DataTable
        headers={[
          "Contrato",
          "Dirección",
          "Exposición / Margen",
          "Entrada / Actual",
          "PnL / ROI",
          "Protección",
          "Gestión",
          "",
        ]}
        rows={positions.map((p) => (
          <tr key={p.id}>
            <td>
              <ContractLink symbol={p.symbol} />
              <small>
                {p.external ? "Externa · sólo lectura" : status(p.strategy)}
              </small>
            </td>
            <td>
              <DirectionBadge side={p.side} />
            </td>
            <td><div className="financial-cell">
              <div className="position-exposure-line"><strong>{money(p.notional, p.settlementAsset)}</strong><span>· {p.leverage != null ? p.leverage + "×" : "—"}</span></div>
              <small>Margen {money(p.margin, p.settlementAsset)}</small>
            </div></td>
            <td><div className="financial-cell">{price(p.entryPrice,p.tickSize)}<small>{price(p.markPrice ?? p.currentPrice,p.tickSize)}</small></div></td>
            <td
              className={pnlTone(p.unrealizedPnl)}
            >
              <div className="financial-cell">
                <div className="position-pnl-line">
                  <span>{signedMoney(p.unrealizedPnl, p.settlementAsset)}</span>
                  <span className="position-roi" title="Flotante actual sobre el margen de la posición">· ROI {signedNumber(p.pnlPct, "%")}</span>
                </div>
                <small>{signedNumber(p.currentR, "R")} · Riesgo restante {money(p.riskEvolution?.currentRiskUsd ?? p.currentRiskUsd ?? p.plannedRiskUsd, p.settlementAsset)}</small>
              </div>
            </td>
            <td>
              <span className="table-primary">
                SL {price(p.currentStop ?? p.stopPrice, p.tickSize)}
              </span>
              <small>TP {price(p.targetPrice, p.tickSize)}</small>
              <div className="position-management-mobile"><ManagementBadges management={positionManagement(p)} /></div>
              {p.mode==='PAPER'&&p.exitState?.recovery?.status === 'MANUAL_REVIEW_REQUIRED' && <small className="system-status-warning position-review-warning" title="Revisión requerida después de una desconexión">Revisión requerida · gestión pausada</small>}
            </td>
            <td className="position-management-cell">
              <ManagementBadges management={positionManagement(p)} empty />
            </td>
            <td className="position-actions-cell">
              <div className="button-group position-actions">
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
                    {p.mode==='PAPER'&&p.exitState?.recovery?.status==='MANUAL_REVIEW_REQUIRED'?'Resolver revisión':'Cerrar'}
                  </Button>
                )}
              </div>
            </td>
          </tr>
        ))}
        empty="No hay posiciones abiertas. Las operaciones aparecerán cuando Futuros esté activo y encuentre una oportunidad elegible."
      /></div>
      {selected && (
        <PositionView id={selected} close={() => setSelected(null)} />
      )}{" "}
      {closing?.mode==='PAPER'&&closing?.exitState?.recovery?.status==='MANUAL_REVIEW_REQUIRED'?<PaperReviewView position={closing} close={()=>setClosing(null)} resolved={refresh}/>:closing && (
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
function PaperReviewView({position,close,resolved}) {
  const {data}=useTrading(),resource=useApiResource(`/positions/${position.id}`,data?.asOf);
  return resource.data?<PaperReviewModal position={resource.data} close={close} resolved={resolved}/>:<Modal title="Resolver revisión PAPER" close={close}>{resource.error?<ErrorState error={resource.error} retry={resource.reload}/>:<LoadingState/>}</Modal>;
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
  const { data, stale, now } = useTrading(),
    r = useApiResource("/scanner", data?.scan?.last),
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
  const volatility=data?.scan?.watchVolatility,
    volatilityStale=volatility&&(stale||volatility.status==='STALE'||dataIsStale(Date.parse(volatility.asOf),false,now)),
    volatilityLoading=!volatility||volatility.status==='CALCULATING',
    volatilityText=volatilityLoading?'Volatilidad: calculando…':volatilityStale?'Volatilidad: desactualizada':`Alta volatilidad: ${volatility.highVolatilityWatchCount}`,
    volatilityHelp=volatilityLoading?'Esperando contextos válidos de los mercados en seguimiento.':
      volatilityStale?'El último estado de volatilidad está desactualizado. Esperando datos actuales.':
      `${volatility.highVolatilityWatchCount} de los ${volatility.watchCount} mercados en seguimiento presentan volatilidad alta. La volatilidad alta es uno de los motivos que puede reducir las oportunidades y descartar nuevas entradas aunque la tendencia sea clara.`,
    watchedContexts=new Map((volatility?.symbols||[]).map(s=>[s.symbol,s])),
    analyzedSymbols=new Set((r.data?.analyzed||[]).map(s=>s.symbol));
  const matchedRows = (r.data?.rows || []).filter((row) =>
      row.symbol?.includes(query.toUpperCase()),
    ),
    rows = matchedRows.slice((page - 1) * 20, page * 20);
  return (
    <>
      <PageHeader
        title="Mercados"
        description="Universo de contratos y condiciones observadas en el último escaneo."
      >
        <Button variant="ghost" loading={busy} onClick={scan}>
          Actualizar
        </Button>
      </PageHeader>
      <div className="metrics four markets-metrics">
        <MetricCard
          label="Universo"
          value={r.data?.counters?.universe ?? "—"}
        />
        <MetricCard
          label="Elegibles"
          value={r.data?.counters?.eligible ?? "—"}
        />
        <MetricCard
          label="Analizados"
          value={r.data?.counters?.analyzed ?? "—"}
          sub={<><span>Último scan</span><DataTimestamp timestamp={r.data?.last} source="Último escaneo completado" compact /></>}
        />
        <MetricCard label="Seguimiento" value={volatility?.watchCount ?? r.data?.counters?.activeWatch ?? "—"}
          sub={<><span className="watch-volatility" title={volatilityHelp} tabIndex={0} aria-label={`${volatilityText}. ${volatilityHelp}`}>
            {volatilityText}
          </span><DataTimestamp timestamp={volatility?.asOf} source="Corte del estado de seguimiento" compact /></>} />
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
          headers={["Contrato", "Volumen", "Régimen", "Claridad", "Prioridad", "Estado"]}
          loading={r.loading}
          error={scanError || r.error}
          rows={rows.map((row) => (
            <tr key={row.symbol}>
              <td><a className="table-primary" href={buildBinanceFuturesUrl(row.symbol)}
                target="_blank" rel="noopener noreferrer">{row.symbol} <span aria-hidden="true">↗</span></a></td>
              <td title={money(row.quoteVolume, row.settlementAsset || data.settlementAsset)}>
                {compactMoney(
                  row.quoteVolume,
                  row.settlementAsset || data.settlementAsset,
                )}
              </td>
              <td>{status(watchedContexts.get(row.symbol)?.name||r.data?.regimes?.[row.symbol]?.name||'—')}</td>
              <td title="Claridad del régimen observado; no representa una probabilidad de ganar.">{row.confidence == null ? "—" : `${num(row.confidence, 0)} / 100`}</td>
              <td title="Watch Priority: prioridad de seguimiento, independiente del Score de una Opportunity.">{row.score == null ? "—" : `${num(row.score, 1, 1)} / 100`}</td>
              <td>
                <div className="market-status">
                  {row.activeWatch ? <Badge tone="good" size="sm">Watch activo</Badge> : analyzedSymbols.has(row.symbol) && <Badge size="sm">Seguimiento</Badge>}
                  {(watchedContexts.get(row.symbol)?.volatility||r.data?.regimes?.[row.symbol]?.volatility)==='HIGH_VOLATILITY'&&
                    <span className="market-volatility" title={`HIGH_VOLATILITY · clasificación de volatilidad existente; puede limitar nuevas entradas.${watchedContexts.has(row.symbol)&&(volatilityStale||!watchedContexts.get(row.symbol).fresh)?' Dato desactualizado.':''}`}>Alta volatilidad</span>
                  }
                </div>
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
const funnelCauseNames={regime:'Régimen',volatility:'Volatilidad',score:'Score',structure:'Estructura',momentum:'Momentum',recovery:'Recuperación',microConfirmation:'Confirmación 1m',rewardRisk:'R:R',economics:'Economics',risk:'Risk',executionLiquidity:'Liquidez de ejecución',ttl:'TTL',cooldown:'Cooldown',freshness:'Datos desactualizados',spread:'Spread',exchangeFilters:'Filtros Binance',participation:'Participación',closeQuality:'Cierre de ruptura',other:'Otros'};
const opportunityFlowStages = [
  ["detected", "Detectadas"],
  ["confirmed", "Confirmadas"],
  ["scorePass", "Score"],
  ["strategyViabilityPass", "Viables"],
  ["riskPass", "Risk"],
  ["economicsPass", "Economics"],
  ["executionPass", "Ejecución"],
  ["executed", "Ejecutadas"],
];
function OpportunityFlow({ funnel }) {
  const causes = [
    ["terminal", "Resultado final", "Cada oportunidad tiene un único motivo final.", funnel.terminalCauses],
    ["affected", "Durante el seguimiento", "Una oportunidad puede tener varios motivos; cada motivo la cuenta una sola vez.", funnel.affectedByCause],
  ].map(([key, title, description, values]) => ({
    key, title, description,
    entries: Object.entries(values || {}).filter(([, value]) => value > 0).sort((a, b) => b[1] - a[1]),
  })).filter(({ entries }) => entries.length);
  return (
    <Card
      title="Flujo de oportunidades"
      className="opportunity-flow"
      extra={
        <span className="opportunity-flow-watching" title="Oportunidades que iniciaron seguimiento en esta medición. Las actuales se muestran en Activas.">
          En seguimiento <strong>{funnel.stages.watching ?? 0}</strong>
        </span>
      }
    >
      <dl className="opportunity-flow-stages" aria-label="Etapas del flujo" title="Oportunidades únicas de la medición actual. Cada etapa cuenta las que alguna vez la superaron; las evaluaciones repetidas no suman.">
        {opportunityFlowStages.map(([key, label]) => (
          <div key={key} data-stage={key}>
            <dt>{label}</dt>
            <dd>{funnel.stages[key] ?? 0}</dd>
          </div>
        ))}
      </dl>
      {causes.length > 0 && (
        <details className="opportunity-flow-reasons">
          <summary>Motivos de descarte</summary>
          <p className="hint">Oportunidades únicas de la medición actual. Los motivos durante el seguimiento pueden solaparse y no equivalen a descartes finales.</p>
          <div className="opportunity-flow-causes">
            {causes.map(({ key, title, description, entries }) => (
              <section key={key} data-causes={key}>
                <h3>{title}</h3>
                <p className="hint">{description}</p>
                <dl>
                  {entries.map(([cause, value]) => (
                    <div key={cause}><dt>{funnelCauseNames[cause] || cause}</dt><dd>{value}</dd></div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </details>
      )}
    </Card>
  );
}
export function FuturesOpportunities() {
  const { data } = useTrading(),
    [filter, setFilter] = useState("active"),
    [page, setPage] = useState(1),
    [detail, setDetail] = useState(null),
    [positionId, setPositionId] = useState(null),
    [detailError, setDetailError] = useState(null),
    counts = useApiResource("/decision-opportunities/counts", data?.asOf),
    r = useApiResource(
      "/decision-opportunities?status=" +
        filter +
        "&page=" +
        page +
        "&pageSize=20",
      data?.asOf,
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
        description="Señales observadas y el resultado de sus controles de entrada."
      />
      {counts.data?.funnel && <OpportunityFlow funnel={counts.data.funnel} />}
      <Card
        title="Seguimiento"
        className="opportunities-card"
        extra={
          <div className="segmented compact" role="group" aria-label="Estado de oportunidades">
            {[
              ["active", "Activas"],
              ["executed", "Ejecutadas"],
              ["notExecuted", "No ejecutadas"],
            ].map(([key, label]) => (
              <button
                key={key}
                className={filter === key ? "active" : ""}
                aria-pressed={filter === key}
                onClick={() => {
                  setFilter(key);
                  setPage(1);
                }}
              >
                <span>{label}</span> <span className="opportunity-tab-count">({counts.data?.[key] ?? "—"})</span>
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
            "Detalle",
          ]}
          loading={filter !== "active" && r.loading}
          error={r.error}
          rows={rows.map((o) => (
            <tr key={o.id}>
              <td>
                <ContractLink symbol={o.symbol} />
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
              <td><EventTimestamp timestamp={o.detectedAt} /></td>
              <td className="opportunity-actions-cell">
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
      {detail && <OpportunityDetail detail={detail} close={() => setDetail(null)} viewPosition={id => {setPositionId(id);setDetail(null);}}/>}
    </>
  );
}
