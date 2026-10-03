import React, { useEffect, useState } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { api } from "../api";
import {
  money,
  signedMoney,
  num,
  price,
  quantity,
  bps,
  date,
  percent,
} from "../format";
import {
  PageHeader,
  Card,
  MetricCard,
  Badge,
  Button,
  Icon,
  Modal,
  ErrorState,
  LoadingState,
  DataTable,
  Pagination,
  AdvancedSection,
  FormField,
  NumericInput,
  EmptyState,
} from "./ui";
const stateLabels = {
  STOPPED: "Detenido",
  OBSERVING: "Observando",
  READY: "Preparado",
  QUOTING: "Cotizando",
  CAUTIOUS: "Cauteloso",
  PAUSED: "Pausado",
  RECOVERING: "Recuperando",
  ERROR: "Requiere atención",
};
const quoteLabels = {
  PLANNED: "Planificada",
  OPEN: "Cotizando",
  PARTIALLY_FILLED: "Parcial",
  FILLED: "Ejecutada",
  CANCEL_PENDING: "Cancelando",
  CANCELLED: "Cancelada",
  REPLACE_PENDING: "Reemplazando",
  REPLACED: "Reemplazada",
  RECONCILING: "Conciliando",
  FAILED_SAFE: "No enviada",
};
export function MakerState({ state }) {
  return (
    <Badge
      tone={
        ["QUOTING", "READY"].includes(state)
          ? "good"
          : ["ERROR", "PAUSED", "CAUTIOUS"].includes(state)
            ? "warn"
            : "neutral"
      }
    >
      {stateLabels[state] || "Sin información"}
    </Badge>
  );
}
export function MakerControls() {
  const { data, refresh } = useTrading(),
    m = data.marketMaking,
    [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null);
  async function perform(start) {
    setBusy(true);
    setError(null);
    try {
      await api.post("/market-making/" + (start ? "start" : "stop"), {});
      setOpen(false);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <Button
        variant={m.running ? "stop" : "primary"}
        loading={busy}
        disabled={m.transition}
        onClick={() => (m.running ? perform(false) : setOpen(true))}
      >
        <Icon name={m.running ? "stop" : "play"} />
        {m.running ? "STOP" : "PLAY"}
      </Button>
      {error && !open && <ErrorState error={error} />}{" "}
      {open && (
        <Modal
          title={"Iniciar Market Making " + m.mode}
          close={() => !busy && setOpen(false)}
        >
          <p className="hint">
            {m.mode === "SHADOW"
              ? "Observará mercado real y evaluará quotes e inventario hipotéticos."
              : "Simulará quotes, fills conservadores e inventario con datos públicos reales."}{" "}
            No se envían órdenes a Binance ni se utilizan fondos de Futuros.
          </p>
          <div className="confirmation-summary">
            <div>
              <span>Presupuesto simulado</span>
              <strong>{money(m.policy.capital, "USDT")} equivalentes</strong>
            </div>
            <div>
              <span>Mercado</span>
              <strong>{m.policy.symbol || "Sólo observación"}</strong>
            </div>
          </div>
          {error && <ErrorState error={error} />}
          <div className="modal-actions">
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => setOpen(false)}
            >
              Cancelar
            </Button>
            <Button
              variant="primary"
              loading={busy}
              onClick={() => perform(true)}
            >
              Iniciar {m.mode}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
export function MakerSummary({ navigate }) {
  const { data } = useTrading(),
    m = data.marketMaking;
  if (!m) return null;
  return (
    <Card
      title="Market Making"
      description="Liquidez pasiva Spot · evaluación SHADOW / PAPER"
      extra={
        <div className="button-group">
          <MakerState state={m.state} />
          <Badge tone="paper">{m.mode}</Badge>
          <MakerControls />
        </div>
      }
    >
      <div className="maker-summary">
        <div>
          <span>Capital simulado</span>
          <strong>
            {money(m.account?.capitalUSD ?? m.policy.capital, "USDT")}
          </strong>
        </div>
        <div>
          <span>PnL neto {m.account?.quoteAsset || ""}</span>
          <strong>
            {signedMoney(m.account?.netPnl, m.account?.quoteAsset || "USDT")}
          </strong>
        </div>
        <div>
          <span>Quotes activas</span>
          <strong>{m.quotes.length}</strong>
        </div>
        <div>
          <span>Mercado</span>
          <strong>{m.policy.symbol || "Sin seleccionar"}</strong>
        </div>
      </div>
      <p className="hint">
        {m.reasonText ||
          "Cotización pasiva con controles de inventario y edge."}
      </p>
      <Button variant="ghost small" onClick={() => navigate("maker")}>
        Ver Market Making
        <Icon name="arrow" />
      </Button>
    </Card>
  );
}
function AccountMetrics({ m }) {
  const a = m.account,
    asset = a?.quoteAsset || m.selected?.quote || "USDT";
  return (
    <div className="metrics four">
      <MetricCard
        label="Patrimonio simulado"
        value={money(a?.equity, asset)}
        sub={
          a?.valuationCurrent
            ? "Valoración actual"
            : "Última valoración disponible"
        }
      />
      <MetricCard
        label="Spread capturado bruto"
        value={signedMoney(a?.grossSpreadCapture, asset)}
        sub="Antes de fees e impacto del inventario"
      />
      <MetricCard
        label="PnL del inventario"
        value={signedMoney(a?.inventoryPnl, asset)}
        sub="Cambio de valor, separado del spread"
      />
      <MetricCard
        label="PnL neto"
        value={signedMoney(a?.netPnl, asset)}
        sub={"Fees: " + money(a?.fees, asset)}
      />
    </div>
  );
}
export function MakerPortfolio() {
  const { data } = useTrading(),
    m = data.marketMaking;
  if (!m) return null;
  return (
    <>
      <div className="summary-heading">
        <div>
          <h2>Market Making</h2>
          <span>
            {m.mode === "SHADOW" ? "Inventario hipotético" : "Simulación Spot"}{" "}
            · Capital separado de Futuros. No se suma a fondos reales.
          </span>
        </div>
        <Badge tone="paper">{m.mode}</Badge>
      </div>
      <AccountMetrics m={m} />
      {m.account && (
        <Card title="Capital e inventario simulado">
          <dl className="compact-details">
            <div>
              <dt>Disponible</dt>
              <dd>{money(m.account.available, m.account.quoteAsset)}</dd>
            </div>
            <div>
              <dt>Reservado por quotes</dt>
              <dd>{money(m.account.reserved, m.account.quoteAsset)}</dd>
            </div>
            <div>
              <dt>Inventario base</dt>
              <dd>
                {quantity(m.account.base)} {m.account.baseAsset}
              </dd>
            </div>
            <div>
              <dt>Saldo quote</dt>
              <dd>{money(m.account.quote, m.account.quoteAsset)}</dd>
            </div>
            <div>
              <dt>Resultado realizado</dt>
              <dd>
                {signedMoney(m.account.realizedPnl, m.account.quoteAsset)}
              </dd>
            </div>
            <div>
              <dt>Resultado no realizado</dt>
              <dd>
                {signedMoney(m.account.unrealizedPnl, m.account.quoteAsset)}
              </dd>
            </div>
          </dl>
        </Card>
      )}
    </>
  );
}
export function MakerPanel() {
  const evaluation = useApiResource("/market-making/metrics");
  const { data } = useTrading(),
    m = data.marketMaking,
    v = m.selected,
    a = m.account,
    edge = v?.plan?.edge,
    inventoryPct = v?.plan?.inventoryPct ?? (a?.equity > 0 && a?.lastFair > 0 ? a.base * a.lastFair / a.equity * 100 : 50),
    asset = v?.quote || a?.quoteAsset || "USDT",
    metrics = m.metrics;
  return (
    <>
      <PageHeader
        title="Market Making"
        description="Fair value, edge y control de inventario. LIVE no está habilitado."
        eyebrow="Binance Spot"
      >
        <MakerState state={m.state} />
        <Badge tone="paper">{m.mode}</Badge>
        <MakerControls />
      </PageHeader>
      <Card
        title={m.policy.symbol || "Observación del mercado"}
        description={
          m.reasonText || v?.reasonText || "Sin condiciones pendientes."
        }
        extra={
          <Badge tone={m.quotes.length ? "good" : "neutral"}>
            {m.quotes.length ? "Quotes activas" : "NO QUOTE"}
          </Badge>
        }
      >
        <p className="hint">
          {m.mode === "SHADOW"
            ? "Todas las cantidades y resultados son hipotéticos."
            : "Todos los fills y fondos son simulados."}{" "}
          No se envían órdenes reales. {m.discovery.observed} mercados
          observados de {m.discovery.candidates} candidatos.
        </p>
      </Card>
      <AccountMetrics m={m} />
      <div className="bottom-grid">
        <Card
          title="Precio y quotes"
          description="Referencia de precio y cotizaciones pasivas."
        >
          {v?.fair ? (
            <>
              <div className="maker-fair">
                <span>Fair value</span>
                <strong>
                  {price(v.fair.value, v.tick)} {asset}
                </strong>
                <Badge
                  tone={
                    v.fair.confidence >= m.policy.minFairConfidence
                      ? "good"
                      : "warn"
                  }
                >
                  Confianza {num(v.fair.confidence, 1)} / 100
                </Badge>
              </div>
              <dl className="compact-details">
                {[
                  ["Best ask", v.book.ask],
                  [
                    "Nuestro ask",
                    m.quotes.find((q) => q.side === "SELL")?.price,
                  ],
                  [
                    "Nuestro bid",
                    m.quotes.find((q) => q.side === "BUY")?.price,
                  ],
                  ["Best bid", v.book.bid],
                ].map(([label, value]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{price(value, v.tick)}</dd>
                  </div>
                ))}
              </dl>
              <AdvancedSection title="Fuentes de fair value">
                <p className="hint">
                  Confianza mide calidad de referencias, no probabilidad de
                  ganar. Dispersión: {bps(v.fair.dispersionBps)}.
                </p>
                <dl className="compact-details">
                  {v.fair.sources.map((s) => (
                    <div key={s.name}>
                      <dt>
                        {s.name} · peso {s.weight}
                      </dt>
                      <dd>
                        {price(s.value, v.tick)} · {date(s.at)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </AdvancedSection>
            </>
          ) : (
            <EmptyState title="Esperando referencias">
              Iniciá SHADOW para observar mercados y sincronizar libros.
            </EmptyState>
          )}
        </Card>
        <Card
          title="Edge estimado"
          description="El spread visual no garantiza beneficios."
        >
          <dl className="compact-details">
            {[
              ["Spread de mercado", edge?.grossEdgeBps],
              ["Fees maker · ida y vuelta", edge?.makerFeesBps],
              ["Costo de inventario", edge?.inventoryCostBps],
              ["Buffer selección adversa", edge?.adverseSelectionBufferBps],
              ["Buffer ejecución", edge?.executionBufferBps],
              ["Edge neto actual", edge?.expectedNetEdgeBps],
              ["Edge sostenible · percentil 10", edge?.sustainableNetEdgeBps],
            ].map(([label, value]) => (
              <div key={label}>
                <dt>{label}</dt>
                <dd>{bps(value)}</dd>
              </div>
            ))}
          </dl>
          <p className="hint">
            Fee maker efectiva:{" "}
            {bps(m.fees?.makerFeeBps ?? Math.max(10, m.policy.makerFeeBps))} por
            ejecución,{" "}
            {m.fees?.estimated === false
              ? "confirmada sin descuento"
              : "estimada"}
            . Edge mínimo: {bps(m.policy.minNetEdgeBps)}.
          </p>
        </Card>
      </div>
      <div className="bottom-grid">
        <Card
          title="Inventario"
          description="Sólo fondos expresamente asignados a esta simulación."
        >
          <div className="maker-inventory">
            <div>
              <strong>{num(inventoryPct, 1)}%</strong>
              <span>{v?.base || a?.baseAsset || "Base"}</span>
            </div>
            <div>
              <strong>{num(100 - inventoryPct, 1)}%</strong>
              <span>{asset}</span>
            </div>
          </div>
          <div
            className="maker-inventory-bar"
            role="img"
            aria-label={
              "Inventario base " + num(inventoryPct, 1) + " por ciento"
            }
          >
            <span
              style={{ width: Math.min(100, Math.max(0, inventoryPct)) + "%" }}
            />
          </div>
          <p className="hint">
            Objetivo 50 / 50 · Límite blando {m.policy.softInventoryPct}% ·
            Límite duro {m.policy.hardInventoryPct}%.
          </p>
          <p>
            {inventoryPct > 52
              ? "Favoreciendo ventas del activo base."
              : inventoryPct < 48
                ? "Favoreciendo compras del activo base."
                : "Inventario balanceado."}
          </p>
          {a && (
            <p className="hint">
              {quantity(a.base)} {a.baseAsset} · {money(a.quote, a.quoteAsset)}
            </p>
          )}
        </Card>
        <Card title="Calidad y protección">
          <dl className="compact-details">
            <div>
              <dt>Volatilidad corta</dt>
              <dd>{bps(v?.quality?.volatilityBps)}</dd>
            </div>
            <div>
              <dt>Toxicidad</dt>
              <dd>{num(v?.quality?.toxicity, 1)} / 100</dd>
            </div>
            <div>
              <dt>Markout reciente · 5 s</dt>
              <dd>{v?.quality?.markoutSamples ? bps(v.quality.averageMarkoutBps) : "Sin muestra"}</dd>
            </div>
            <div>
              <dt>Libro</dt>
              <dd>
                {m.health.book === "SYNCHRONIZED"
                  ? "Sincronizado"
                  : m.running
                    ? "Esperando datos"
                    : "Sin conexión requerida"}
              </dd>
            </div>
            <div>
              <dt>WebSocket público</dt>
              <dd>
                {m.health.public === "CONNECTED"
                  ? "Conectado"
                  : m.running
                    ? "Conectando / recuperando"
                    : "Detenido"}
              </dd>
            </div>
            <div>
              <dt>Drawdown simulado</dt>
              <dd>{percent(a?.maxDrawdownPct)}</dd>
            </div>
          </dl>
          {m.incident && <p className="hint">{m.incident.message}</p>}
        </Card>
      </div>
      <Card
        title="Evaluación de la simulación"
        description="Actividad no equivale a rentabilidad. Se necesita una muestra suficiente."
      >
        <div className="maker-summary">
          {[
            [
              "Tiempo observado",
              metrics ? num(metrics.observedMs / 60000, 1) + " min" : "—",
            ],
            [
              "Disponibilidad de quotes",
              metrics?.observedMs
                ? percent((metrics.quotedMs / metrics.observedMs) * 100)
                : "—",
            ],
            ["Fills conservadores", metrics?.conservativeFills ?? 0],
            ["Touches optimistas", metrics?.optimisticTouches ?? 0],
            ["Parciales", metrics?.partials ?? 0],
            ["Tiempo con quotes", metrics ? num(metrics.quotedMs / 60000,1) + " min" : "—"],
            ["Quotes con fill", metrics?.quotes ? percent(((metrics.filledQuotes || 0) / metrics.quotes) * 100) : "—"],
            ["Inventario máximo · base", metrics ? percent(metrics.maxInventoryPct) : "—"],
            ["Rotación de inventario", a?.initialCapital > 0 ? num(a.turnover / a.initialCapital,2) + " ×" : "—"],
            ["Spread capturado ponderado", a?.turnover > 0 ? bps(a.grossSpreadCapture / a.turnover * 10000) : "—"],
            ["PnL neto por fill", metrics?.fills ? signedMoney(a?.netPnl / metrics.fills,asset) : "—"],
            ["PnL neto por quote", metrics?.quotes ? signedMoney(a?.netPnl / metrics.quotes,asset) : "—"],
            ["PnL neto / hora de datos frescos", metrics?.observedMs > 0 ? signedMoney(a?.netPnl / (metrics.observedMs / 3600000),asset) : "—"],
            ["Cancelaciones / quotes", metrics?.quotes ? percent(metrics.cancels / metrics.quotes * 100) : "—"],
            ["Reemplazos / quotes", metrics?.quotes ? percent(metrics.replacements / metrics.quotes * 100) : "—"],
            ["Vida media de quote terminada", metrics?.quotes > m.quotes.length ? num(metrics.quoteLifetimeMs / (metrics.quotes - m.quotes.length) / 1000,1) + " s" : "—"],
            [
              "Cancelaciones / reemplazos",
              metrics ? metrics.cancels + " / " + metrics.replacements : "—",
            ],
          ].map(([label, value]) => (
            <div key={label}>
              <span>{label}</span>
              <strong>{value}</strong>
            </div>
          ))}
        </div>
        <p className="hint">
          El modelo principal utiliza cola y volumen agresor. Tocar el precio es
          sólo una medida optimista; no garantiza fill. Los markouts medidos
          aparecen en el detalle de cada ejecución. Los cocientes de PnL incluyen
          variación del inventario; no atribuyen ese resultado al spread ni permiten extrapolar rentabilidad.
        </p>
      </Card>
      <Card
        title="Markout después del fill"
        description="Muestra de las últimas 500 ejecuciones registradas del modo actual."
        extra={
          <Button variant="ghost small" onClick={evaluation.reload}>
            Actualizar
          </Button>
        }
      >
        <DataTable
          headers={[
            "Horizonte",
            "Muestra",
            "Promedio",
            "Mediana",
            "Fills adversos",
            "Sin datos",
          ]}
          loading={evaluation.loading}
          error={evaluation.error}
          rows={Object.entries(evaluation.data?.markouts || {}).map(
            ([h, x]) => (
              <tr key={h}>
                <td>
                  {Number(h) < 1000 ? h + " ms" : Number(h) / 1000 + " s"}
                </td>
                <td>{x.samples}</td>
                <td>{bps(x.meanBps)}</td>
                <td>{bps(x.medianBps)}</td>
                <td>{percent(x.adversePct)}</td>
                <td>{x.missing}</td>
              </tr>
            ),
          )}
          empty="No hay ejecuciones suficientes para evaluar selección adversa."
        />
        <AdvancedSection title="Segmentación técnica">
          <pre className="technical-json">
            {JSON.stringify(
              {
                porMercado: evaluation.data?.byMarket,
                porHoraUTC: evaluation.data?.byHourUTC,
                porSpread: evaluation.data?.bySpreadBucket,
                porVolatilidad: evaluation.data?.byVolatility,
              },
              null,
              2,
            )}
          </pre>
        </AdvancedSection>
      </Card>
    </>
  );
}
export function MakerMarkets() {
  const { data } = useTrading(),
    m = data.marketMaking;
  return (
    <>
      <PageHeader
        title="Mercados"
        eyebrow="Market Making"
        description="Selección por spread capturable, fees y calidad. Un mercado cotizado por vez."
      />
      <Card
        title="Mercados observados"
        description={
          m.discovery.observed +
          " observados · " +
          m.discovery.candidates +
          " candidatos encontrados"
        }
      >
        <DataTable
          headers={[
            "Mercado",
            "Spread mediano",
            "Profundidad",
            "Volatilidad",
            "Confianza",
            "Quotes con fill",
            "Markout · 5 s",
            "Edge neto",
            "Estado",
          ]}
          rows={m.markets.map((v) => (
            <tr key={v.symbol}>
              <td>
                <a
                  className="table-primary"
                  href={
                    "https://www.binance.com/es-AR/trade/" +
                    v.base +
                    "_" +
                    v.quote +
                    "?type=spot"
                  }
                  target="_blank"
                  rel="noreferrer"
                >
                  {v.symbol}
                </a>
                <small>
                  Maker · {v.base} / {v.quote}
                </small>
              </td>
              <td>
                {bps(v.spreadStatistics.median)}
                <small>
                  P10 {bps(v.spreadStatistics.p10)} · P90{" "}
                  {bps(v.spreadStatistics.p90)}
                </small>
              </td>
              <td>{money(v.fair?.depth, v.quote)}</td>
              <td>{bps(v.quality.volatilityBps)}</td>
              <td>{num(v.fair?.confidence, 1)} / 100</td>
              <td>{v.metrics?.quotes ? percent((v.metrics.filledQuotes || 0) / v.metrics.quotes * 100) : "Sin muestra"}</td>
              <td>{v.quality.markoutSamples ? bps(v.quality.averageMarkoutBps) : "Sin muestra"}</td>
              <td>
                {bps(
                  v.plan.edge.sustainableNetEdgeBps ??
                    v.plan.edge.expectedNetEdgeBps,
                )}
              </td>
              <td>
                <Badge tone={v.reason ? "neutral" : "good"}>
                  {!v.reason
                    ? "Apto"
                    : v.reason === "SPREAD_INSUFFICIENT"
                      ? "Spread insuficiente"
                      : v.reason === "TOXICITY"
                        ? "Volatilidad / toxicidad"
                        : "Observando"}
                </Badge>
                <small>{v.reasonText}</small>
              </td>
            </tr>
          ))}
          empty="Iniciá SHADOW para descubrir mercados y reunir datos reales."
        />
      </Card>
    </>
  );
}
export function MakerActivity() {
  const [page, setPage] = useState(1),
    [selected, setSelected] = useState(null),
    { data } = useTrading(),
    mode = data.marketMaking.mode,
    r = useApiResource("/market-making/activity?page=" + page);
  return (
    <>
      <PageHeader
        title="Quotes y actividad"
        eyebrow="Market Making"
        description="Tesis de cotización, fills simulados y selección adversa."
      />
      <Card
        title={"Actividad " + mode}
        extra={
          <Button variant="ghost small" onClick={r.reload}>
            Actualizar
          </Button>
        }
      >
        <DataTable
          headers={[
            "Hora / mercado",
            "Lado",
            "Precio / cantidad",
            "Fair / edge",
            "Estado",
            "Fill",
            "",
          ]}
          loading={r.loading}
          error={r.error}
          rows={(r.data?.rows || []).map((q) => (
            <tr key={q.id}>
              <td>
                {date(q.createdAt)}
                <small>{q.symbol}</small>
              </td>
              <td>
                <Badge tone={q.side === "BUY" ? "good" : "warn"}>
                  {q.side === "BUY" ? "BID · Compra" : "ASK · Venta"}
                </Badge>
              </td>
              <td>
                {price(q.price)}
                <small>{quantity(q.quantity)}</small>
              </td>
              <td>
                {price(q.context.fair.value)}
                <small>{bps(q.context.edge.expectedNetEdgeBps)}</small>
              </td>
              <td>{quoteLabels[q.status] || "Requiere revisión"}</td>
              <td>{quantity(q.filledQuantity)}</td>
              <td>
                <Button variant="ghost small" onClick={() => setSelected(q)}>
                  Detalle
                </Button>
              </td>
            </tr>
          ))}
          empty="Todavía no hay quotes persistidas. NO QUOTE es un resultado válido."
        />
        <Pagination page={page} pages={r.data?.pages || 1} setPage={setPage} />
      </Card>
      {selected && (
        <Modal
          title={"Quote " + selected.symbol}
          close={() => setSelected(null)}
        >
          <p className="hint">
            {quoteLabels[selected.status]} · {selected.mode} ·{" "}
            {date(selected.createdAt)}.
          </p>
          <dl className="compact-details">
            <div>
              <dt>Fair al crear</dt>
              <dd>{price(selected.context.fair.value)}</dd>
            </div>
            <div>
              <dt>Edge neto</dt>
              <dd>{bps(selected.context.edge.expectedNetEdgeBps)}</dd>
            </div>
            <div>
              <dt>Inventario base</dt>
              <dd>{percent(selected.context.inventoryPct)}</dd>
            </div>
            <div>
              <dt>Cola inicial estimada</dt>
              <dd>{quantity(selected.simulation.initialQueueAhead)}</dd>
            </div>
          </dl>
          <DataTable
            headers={["Fill", "Fee", "100 ms", "500 ms", "1 s", "5 s", "30 s"]}
            rows={(selected.fills || []).map((f) => (
              <tr key={f.id}>
                <td>
                  {quantity(f.quantity)}
                  <small>{date(f.executedAt)}</small>
                </td>
                <td>{money(f.fee, selected.context.quoteAsset)}</td>
                {[100, 500, 1000, 5000, 30000].map((h) => (
                  <td key={h}>{bps(f.markouts[h]?.bps)}</td>
                ))}
              </tr>
            ))}
            empty="Sin fills conservadores."
          />
          <p className="hint">
            Markout positivo: movimiento favorable. Negativo: selección adversa.
            Un guion indica que no hubo datos suficientemente cercanos al
            horizonte.
          </p>
          <AdvancedSection title="Evidencia técnica">
            <pre className="technical-json">
              {JSON.stringify(
                {
                  context: selected.context,
                  simulation: selected.simulation,
                  reason: selected.reason,
                  fills: selected.fills,
                },
                null,
                2,
              )}
            </pre>
          </AdvancedSection>
        </Modal>
      )}
    </>
  );
}
const fields = {
  capital: [
    "Capital simulado",
    "USDT equivalentes; no utiliza fondos Futures.",
    0,
    1000,
  ],
  quotePct: [
    "Tamaño por lado (%)",
    "Entre 1% y 5% del presupuesto; nunca todo el capital.",
    1,
    5,
  ],
  makerFeeBps: [
    "Fee maker (bps)",
    "Supuesto por ejecución. No se asume fee cero.",
    0,
    100,
  ],
  minNetEdgeBps: [
    "Edge neto mínimo (bps)",
    "Después de dos fees maker y buffers.",
    1,
    100,
  ],
  softInventoryPct: [
    "Límite blando base (%)",
    "Al cruzarlo se favorece la reducción de exposición.",
    51,
    69,
  ],
  hardInventoryPct: [
    "Límite duro base (%)",
    "Bloquea nuevas compras; el límite inferior bloquea ventas.",
    52,
    75,
  ],
  minFairConfidence: [
    "Confianza mínima",
    "Calidad de referencias, no probabilidad de ganar.",
    50,
    100,
  ],
  maxDailyLossPct: [
    "Pérdida diaria máxima (%)",
    "Límite sobre el patrimonio al comienzo del día UTC.",
    0.1,
    5,
  ],
  maxDrawdownPct: [
    "Drawdown máximo (%)",
    "Límite desde el máximo de patrimonio simulado.",
    0.1,
    10,
  ],
  adverseBufferBps: [
    "Buffer adverse selection (bps)",
    "Reserva por riesgo de fills adversos.",
    1,
    100,
  ],
  executionBufferBps: [
    "Buffer ejecución (bps)",
    "Margen conservador para la simulación.",
    1,
    100,
  ],
  maxDirectionalPct: [
    "Desvío máximo de inventario (%)",
    "Exposición permitida respecto del objetivo 50 / 50.",
    1,
    25,
  ],
  cautiousVolBps: [
    "Volatilidad cautelosa (bps)",
    "Reduce quotes y amplía offsets.",
    1,
    99,
  ],
  maxVolBps: [
    "Volatilidad máxima (bps)",
    "Cancela quotes y sigue observando.",
    2,
    100,
  ],
  maxAdverseMarkoutBps: [
    "Markout adverso máximo (bps)",
    "Límite sobre markouts recientes de 5 s.",
    1,
    100,
  ],
  maxReferenceDispersionBps: [
    "Dispersión máxima (bps)",
    "Divergencia tolerada entre referencias.",
    1,
    100,
  ],
  minObserveSeconds: [
    "Observación mínima (s)",
    "Muestra previa a cotizar.",
    30,
    3600,
  ],
  staleMs: ["Datos stale (ms)", "Al excederse se cancelan quotes.", 500, 5000],
  tradeStaleMs: [
    "Flujo de trades stale (ms)",
    "Sin trades recientes no se simulan nuevas quotes.",
    3000,
    120000,
  ],
  minReplaceMs: [
    "Tiempo mínimo entre cambios (ms)",
    "Evita perseguir cada cambio de precio.",
    1000,
    120000,
  ],
  maxQuoteAgeMs: [
    "Edad máxima de quote (ms)",
    "Revalida y reemplaza quotes antiguas.",
    1000,
    120000,
  ],
  repriceTicks: [
    "Ticks para repricing",
    "Cambio mínimo material de precio.",
    1,
    100,
  ],
  fairMoveBps: [
    "Cambio de fair para repricing (bps)",
    "Cambio material de referencia.",
    0.1,
    100,
  ],
  maxReplacementsPerMinute: [
    "Reemplazos máximos por minuto",
    "Pausa temporal por churn.",
    1,
    30,
  ],
  queueMultiplier: [
    "Multiplicador de cola",
    "Sobrestima cantidades delante; nunca descuenta cancelaciones.",
    1,
    10,
  ],
  fillParticipationPct: [
    "Participación en flujo (%)",
    "Sólo parte del volumen agresor se admite como posible fill.",
    1,
    50,
  ],
  minDepthMultiple: [
    "Profundidad / quote mínima",
    "Profundidad cercana respecto del tamaño propuesto.",
    2,
    100,
  ],
  maxMarkets: [
    "Mercados observados",
    "Universo acotado; sólo uno puede cotizar.",
    1,
    8,
  ],
};
export function MakerSettings() {
  const { data, refresh } = useTrading(),
    m = data.marketMaking,
    r = useApiResource("/market-making/config"),
    [draft, setDraft] = useState(null),
    [mode, setMode] = useState("SHADOW"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null),
    [saved, setSaved] = useState(false);
  useEffect(() => {
    if (r.data) {
      setDraft(structuredClone(r.data.policy));
      setMode(r.data.mode);
    }
  }, [r.data]);
  if (!draft)
    return r.error ? (
      <ErrorState error={r.error} retry={r.reload} />
    ) : (
      <LoadingState />
    );
  const disabled = m.running || m.transition || busy,
    set = (key, value) => {
      setDraft((p) => ({ ...p, [key]: value }));
      setSaved(false);
    };
  const field = (key) => {
    const [label, description, min, max] = fields[key];
    return (
      <FormField
        key={key}
        label={label}
        description={description}
        defaultValue={r.data.defaults[key]}
        range={min + " a " + max}
      >
        <NumericInput
          value={draft[key]}
          min={min}
          max={max}
          disabled={disabled}
          onValueChange={(value) => set(key, value)}
        />
      </FormField>
    );
  };
  async function save() {
    setBusy(true);
    setError(null);
    try {
      await api.put("/market-making/config", {
        mode,
        policy: draft,
        revision: r.data.revision,
      });
      await r.reload();
      await refresh();
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="Configuración"
        eyebrow="Market Making"
        description="Capital, quotes, inventario y simulación independientes de Futuros."
      />
      <Card title="Operación">
        <div className="environment-card">
          <div>
            <h3>Modo</h3>
            <p>
              SHADOW observa y calcula resultados hipotéticos. PAPER simula
              ejecución conservadora.
            </p>
          </div>
          <div className="segmented">
            {["SHADOW", "PAPER"].map((x) => (
              <button
                key={x}
                disabled={disabled}
                className={mode === x ? "active" : ""}
                onClick={() => setMode(x)}
              >
                {x}
              </button>
            ))}
            <button disabled title="LIVE no está implementado">
              LIVE · Bloqueado
            </button>
          </div>
        </div>
        <div className="form-grid">
          <FormField
            label="Mercado"
            description="Debe existir, estar TRADING y admitir LIMIT_MAKER. Dejá vacío para observar sin quotes."
          >
            <input
              value={draft.symbol}
              list="maker-markets"
              disabled={disabled}
              placeholder="Seleccioná un mercado observado"
              onChange={(e) => set("symbol", e.target.value.toUpperCase())}
            />
            <datalist id="maker-markets">
              {m.markets.map((v) => (
                <option key={v.symbol} value={v.symbol} />
              ))}
            </datalist>
          </FormField>
          {field("capital")}
        </div>
        <p className="hint">
          Capital máximo V1: 1.000 USDT equivalentes, sin leverage. El
          inventario inicial 50 / 50 es hipotético; no convierte activos
          personales.
        </p>
      </Card>
      <Card title="Quotes y costos">
        <div className="form-grid">
          {["quotePct", "makerFeeBps", "minNetEdgeBps"].map(field)}
          <FormField
            label="Colocación"
            description="FAIR OFFSET prioriza distancia al fair. JOIN acompaña el mejor nivel. IMPROVE mejora sólo un tick si conserva edge."
          >
            <select
              value={draft.placement}
              disabled={disabled}
              onChange={(e) => set("placement", e.target.value)}
            >
              <option value="FAIR_OFFSET">Distancia al fair</option>
              <option value="JOIN">Unirse al mejor nivel</option>
              <option value="IMPROVE">Mejorar un tick</option>
            </select>
          </FormField>
        </div>
      </Card>
      <Card title="Inventario y riesgo">
        <div className="form-grid">
          {[
            "softInventoryPct",
            "hardInventoryPct",
            "minFairConfidence",
            "maxDailyLossPct",
            "maxDrawdownPct",
          ].map(field)}
        </div>
        <p className="hint">
          Objetivo fijo V1: 50 / 50. STOP cancela quotes y conserva inventario;
          no lo liquida.
        </p>
      </Card>
      <AdvancedSection title="Controles avanzados y modelo de simulación">
        <div className="form-grid">
          {Object.keys(fields)
            .filter(
              (k) =>
                ![
                  "capital",
                  "quotePct",
                  "makerFeeBps",
                  "minNetEdgeBps",
                  "softInventoryPct",
                  "hardInventoryPct",
                  "minFairConfidence",
                  "maxDailyLossPct",
                  "maxDrawdownPct",
                ].includes(k),
            )
            .map(field)}
        </div>
      </AdvancedSection>
      {m.running && (
        <p className="hint">
          Detené Market Making para editar. Futuros puede continuar funcionando.
        </p>
      )}
      {error && <ErrorState error={error} />}{" "}
      {saved && (
        <p className="saved-note" role="status">
          Configuración guardada. No se inició el motor.
        </p>
      )}
      <div className="save-bar">
        <span>Guardar no asigna fondos reales ni inicia operaciones.</span>
        <Button
          variant="primary"
          disabled={disabled}
          loading={busy}
          onClick={save}
        >
          Guardar configuración
        </Button>
      </div>
    </>
  );
}
