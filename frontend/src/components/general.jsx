import ContractLink from './contract-link';
import React, { useState } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { systemStatusRows } from "../system-status.mjs";
import { pnlTone, money, signedMoney, percent, num, price, status } from "../format";
import {
  PageHeader,
  Card,
  MetricCard,
  StatusBadge,
  Badge,
  ActivityStatus,
  Button,
  Icon,
  EmptyState,
  DataTable,
  Pagination,
  ErrorState,
  DataTimestamp,
  DataMetadata,
  EventTimestamp,
} from "./ui";
import { EngineControls } from "./engine-controls";
import { Positions, PositionView, CloseOwnedPositions } from "./futures";
function CapitalAndPerformance({ data }) {
  const c = data.capital || {}, asset = data.settlementAsset;
  const dayPnl = data.finances?.selected?.realizedPnlToday;
  const equity = money(c.botEquity, asset), unitAt = equity.lastIndexOf(' ');
  return (
    <Card
      title="Capital y rendimiento"
      className="financial-card"
      description={data.mode === "PAPER"
        ? `Estado financiero actual y resultado de la generación PAPER ${data.paperGeneration ?? 'actual'}.`
        : "Estado financiero actual y resultado propio de Trading Bot V3."}
      extra={<DataMetadata><Badge tone={data.mode === "LIVE" ? "live" : "paper"}>{data.mode}</Badge><DataTimestamp timestamp={data.asOf} /></DataMetadata>}
    >
      <div className="financial-overview">
        <MetricCard className={"financial-hero" + (equity.length > 20 ? " financial-hero-long" : "")} label="Patrimonio del bot"
          value={unitAt < 0 ? equity : <>{equity.slice(0, unitAt)}{" "}<span className="financial-unit">{equity.slice(unitAt + 1)}</span></>}
          sub="Neto realizado y flotante incluidos" help="Capital inicial más PnL neto realizado y PnL no realizado." />
        <section className="financial-operating" aria-labelledby="financial-operating-title">
          <h3 id="financial-operating-title">Capital operativo</h3>
          <div className="financial-operating-stats">
            <MetricCard label="Capital disponible" value={money(c.cashFreeCapital, asset)} help="Capital realizado autorizado menos margen reservado. No incluye ganancias flotantes." />
            <MetricCard label="Margen reservado" value={money(c.reservedMargin, asset)} help="Reserva de las posiciones propias abiertas. No es un costo ni una pérdida." />
            <MetricCard tone={pnlTone(c.unrealizedPnl)} label="PnL no realizado" value={signedMoney(c.unrealizedPnl, asset)} help="Resultado flotante de la exposición propia restante." />
          </div>
        </section>
      </div>
      <section className="financial-result" aria-labelledby="financial-result-title">
        <h3 id="financial-result-title">Resultado</h3>
        <dl className="financial-results">
          <div><dt title="Neto de toda la generación/historial propio: bruto menos comisiones más funding. Incluye parciales y costos de posiciones abiertas.">PnL neto realizado</dt><dd className={pnlTone(c.netPnl)}>{signedMoney(c.netPnl, asset)}</dd></div>
          <div><dt title="Neto realizado más PnL flotante del mismo corte financiero.">PnL acumulado</dt><dd className={pnlTone(c.accumulatedPnl)}>{signedMoney(c.accumulatedPnl, asset)}</dd></div>
          <div><dt title="Bruto de fills de hoy UTC menos sus comisiones. Incluye entradas, parciales y cierres; excluye funding y PnL flotante.">Neto hoy · UTC</dt><dd className={pnlTone(dayPnl)}>{signedMoney(dayPnl, asset)}</dd></div>
        </dl>
      </section>
      <footer className="financial-footer">
        <dl className="financial-secondary financial-base" aria-label="Base del capital">
        <div><dt title="Capital inicial registrado en la cuenta financiera del bot.">Capital inicial</dt><dd>{money(c.initialEquity, asset)}</dd></div>
        <div><dt title="Fondos realizados dentro del techo autorizado; menos margen reservado da Capital disponible.">Capital realizado</dt><dd>{money(c.realizedCapital, asset)}</dd></div>
        </dl>
        <dl className="financial-secondary financial-costs" aria-label="Costos acumulados">
        <div><dt title="Todas las comisiones de entrada, parciales y cierre de posiciones propias abiertas y cerradas del período indicado.">Comisiones acumuladas</dt><dd>{c.accountingStatus === 'PARTIALLY_VALUED' ? "Valoración pendiente" : money(c.feesAccumulated, asset)}</dd></div>
        <div><dt title="Pagos y cobros de funding registrados con su signo. Ya están incluidos en el PnL neto realizado.">Funding acumulado</dt><dd>{signedMoney(c.fundingAccumulated, asset)}</dd></div>
        </dl>
      </footer>
    </Card>
  );
}
export function CommandCenter({ navigate }) {
  const { data: f, error, stale } = useTrading(),
    c = f.capital || {},
    counters = f.scan?.counters || {};
  return (
    <>
      <PageHeader
        title="Trading Bot V3"
        eyebrow="Centro de mando"
        description="Operación, capital y control de Binance Futures."
      />
      <Card
        className="engine-card"
        title="Estado del motor"
        description="Contratos perpetuos · Binance USD-M Futures"
        extra={
          <div className="button-group">
            {stale ? <Badge tone="warn">Sin conexión</Badge> : <StatusBadge state={f.state} configured={f.configured} />}
            <Badge tone={f.mode === "LIVE" ? "live" : "paper"}>{f.mode}</Badge>
            <Badge>{f.settlementAsset}</Badge>
          </div>
        }
      >
        <div className="engine-operation">
          <ActivityStatus state={stale ? 'UNKNOWN' : f.state}>
            {stale ? 'Estado desconocido. Los datos mostrados son de la última actualización.' : f.activity?.[0]?.message ||
              (f.state === "RUNNING"
                ? "Buscando oportunidades dentro de los límites configurados."
                : "El motor está detenido. No busca nuevas entradas.")}
          </ActivityStatus>
          <EngineControls navigate={navigate} compact />
        </div>
        {stale && <p className="hint">Último estado conocido: {status(f.state)} · <DataTimestamp timestamp={f.asOf} /></p>}
        {!f.configured && (
          <p className="hint">
            Asigná capital y revisá la configuración antes de comenzar. PAPER
            utiliza datos públicos.
          </p>
        )}
        {f.stopReplacements?.length>0 && (
          <ErrorState error={{code:f.stopReplacements.some(p=>p.manualReview)?"SAFETY_CLOSE_FAILED":"SL_REPLACE_ACTIVE"}} />
        )}
        {(f.state === "DEGRADED" || f.executionState === "RECONCILIATION_REQUIRED") && !f.stopReplacements?.length && (
          <ErrorState error={{ code: f.recoveryBlocker || f.degradedReason || "MARKET_WS_STALE" }} />
        )}
      </Card>
      <CapitalAndPerformance data={f} />
      <div className="bottom-grid">
        <Card
          title="Capital y riesgo"
          description="Límites operativos y capacidad disponible."
        >
          <dl className="compact-details risk-details">
            {[
              ["Perfil", ({CONSERVATIVE:"Conservador",BALANCED:"Moderado",AGGRESSIVE:"Agresivo"})[f.policy?.riskProfile] || "Personalizado"],
              ["Apalancamiento máximo", f.policy?.maxLeverage != null ? f.policy.maxLeverage + "×" : "—"],
              ["Riesgo disponible", money(c.availableRisk, f.settlementAsset)],
              ["Riesgo LONG / SHORT", money(c.longRisk,f.settlementAsset)+" / "+money(c.shortRisk,f.settlementAsset)],
              ["Pérdida patrimonial diaria / límite", percent(c.riskMetrics?.dailyLossPct)+" / "+percent(f.policy?.maxDailyLossPct)],
              ["Pérdida patrimonial semanal / límite", percent(c.riskMetrics?.weeklyLossPct)+" / "+percent(f.policy?.maxWeeklyLossPct)],
              ["Drawdown / límite", percent(c.drawdownPct)+" / "+percent(f.policy?.maxDrawdownPct)],
            ].map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}

            <div>
              <dt>Capital asignado</dt>
              <dd>{money(f.policy?.allocatedCapital, f.settlementAsset)}</dd>
            </div>
            <div>
              <dt title="Capacidad efectiva tras pérdidas flotantes, margen utilizado y disponibilidad de cuenta. Puede ser menor que el capital disponible.">Margen disponible</dt>
              <dd>{money(c.availableCapital ?? c.freeCapital, f.settlementAsset)}</dd>
            </div>
            <div>
              <dt>Riesgo abierto</dt>
              <dd>
                {money(c.openRisk, f.settlementAsset)} · máximo{" "}
                {percent(f.policy?.maxTotalOpenRiskPct)}
              </dd>
            </div>
            <div>
              <dt>Posiciones propias</dt>
              <dd>
                {f.positions?.filter((p) => !p.external).length || 0} /{" "}
                {f.policy?.maxOpenPositions}
              </dd>
            </div>
          </dl>
        </Card>
        <Card
          title="Scanner"
          description="Del universo al seguimiento activo."
          extra={
            <Button variant="ghost small" onClick={() => navigate("scanner")}>
              Ver mercados
              <Icon name="arrow" />
            </Button>
          }
        >
          <div className="scanner-summary">
            {[
              ["Universo", "universe"],
              ["Elegibles", "eligible"],
              ["Analizados", "analyzed"],
              ["Seguimiento activo", "activeWatch"],
              ["Oportunidades", "opportunitiesInEvaluation"],
            ].map(([label, key]) => (
              <div key={key}>
                <span>{label}</span>
                <strong>{counters[key] ?? "—"}</strong>
              </div>
            ))}
          </div>
          <div className="scanner-last-scan">
            <DataTimestamp timestamp={f.scan?.last} source="Último escaneo completado" />
            <p className="metadata-caption">Fin del barrido de mercado. El capital se actualiza por separado.</p>
          </div>
        </Card>
      </div>
      <Card title="Posiciones abiertas" className="positions-card" extra={<CloseOwnedPositions />}>
        <Positions positions={f.positions || []} />
      </Card>
      <ResultsAndHistory key={f.mode + "_" + f.settlementAsset} data={f} />
      <div className="bottom-grid">
        <Card
          title="Actividad reciente"
          description="Operaciones y cambios relevantes del motor."
        >
          {f.activity?.length ? (
            <ol className="activity-list">
              {f.activity.map((e) => (
                <li key={e.id}>
                  <span className="activity-icon">
                    <Icon name="chart" />
                  </span>
                  <div>
                    <strong>{e.message}</strong>
                    <small>
                      <EventTimestamp timestamp={e.at} /> · {e.mode}
                    </small>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <EmptyState title="El sistema está en espera">
              Las operaciones y cambios de estado aparecerán acá.
            </EmptyState>
          )}
        </Card>
        <Card
          title="Estado del sistema"
          description="Disponibilidad técnica, acceso y datos de mercado."
          className="system-status-card"
          extra={error ? <Badge tone="warn">Sin actualizar</Badge> : null}
        >
          <p className="system-status-context">
            {f.mode} · El acceso configurado no implica autorización para
            operar.
          </p>
          {error && (
            <p className="system-status-warning" role="status">
              No se pudo actualizar el estado. Se conserva la última respuesta
              recibida.
            </p>
          )}
          <div className="system-status-list">
            {systemStatusRows(f, stale).map(({ label, text, detail, tone, eventTimestamp }) => (
              <div className="system-status-row" key={label}>
                <div>
                  <strong>{label}</strong>
                  <p>{eventTimestamp ? <DataTimestamp timestamp={eventTimestamp.at} source={eventTimestamp.label} /> : detail}</p>
                </div>
                <Badge tone={tone}>{text}</Badge>
              </div>
            ))}
          </div>
          <p className="system-status-footnote">
            <DataTimestamp timestamp={f.asOf} />
          </p>
        </Card>
      </div>
    </>
  );
}
function History({ data }) {
  const [selected, setSelected] = useState(null),
    [page, setPage] = useState(1),
    r = useApiResource("/history?page=" + page + "&pageSize=20", page > 1 ? data.asOf : null);
  const history = page === 1 && data.history ? data.history : r.data;
  return (
    <>
      <DataTable
        headers={["Fecha", "Contrato", "Estrategia", "Dirección", "Entrada", "Salida", "Apalancamiento", "Resultado", "R", "Motivo de cierre", ""]}
        loading={!history && r.loading}
        error={page === 1 && data.history ? null : r.error}
        rows={(history?.rows || []).map((p) => (
          <tr key={p.id}>
            <td><EventTimestamp timestamp={p.closedAt} /></td>
            <td><ContractLink symbol={p.symbol} /></td>
            <td>{status(p.strategy)}</td>
            <td><Badge tone={p.side === "LONG" ? "good" : "warn"}>{p.side}</Badge></td>
            <td>{price(p.entryPrice, p.tickSize)}</td>
            <td>{price(p.exitPrice, p.tickSize)}</td>
            <td>{p.initialExposure?.leverage ?? p.leverage ?? "—"}×</td>
            <td className={pnlTone(p.netPnl)}>{signedMoney(p.netPnl, p.settlementAsset)}</td>
            <td>{num(p.realizedR, 2)}</td>
            <td>{status(p.closeReason)}</td>
            <td><Button variant="ghost small" onClick={() => setSelected(p.id)}>Detalle</Button></td>
          </tr>
        ))}
        empty="Todavía no hay operaciones cerradas."
      />
      <Pagination page={page} pages={history?.pages || 1} setPage={setPage} />
      {selected && (
        <PositionView id={selected} close={() => setSelected(null)} />
      )}
    </>
  );
}
function ResultsAndHistory({ data }) {
  const report = useApiResource("/portfolio", data.capital?.closedPositionCount);
  return <>
      <Card title="Resultados por estrategia" description={"Ventana de hasta "+(data.policy?.learningWindowTrades ?? 500)+" operaciones cerradas. Estadísticas descriptivas; no prueban rentabilidad futura."}>
        <DataTable loading={report.loading} error={report.error} headers={["Estrategia","Muestra","PnL neto","Win rate","Profit Factor","Expectancy R","Ganadora media","Perdedora media"]} rows={(report.data?.statistics || []).filter(x=>x.key.startsWith("strategy:")).map(x=><tr key={x.key}><td>{status(x.key.split(":")[1])}</td><td>{x.count} operaciones<small>{x.eligibleForAdjustment ? "Muestra disponible" : "Muestra insuficiente"}</small></td><td className={pnlTone(x.netPnl)}>{signedMoney(x.netPnl,data.settlementAsset)}</td><td>{x.eligibleForAdjustment ? percent(x.winRate) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.profitFactor,2) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.expectancyR,2) : "—"}</td><td className={x.eligibleForAdjustment ? pnlTone(x.averageWinner) : ""}>{x.eligibleForAdjustment ? money(x.averageWinner,data.settlementAsset) : "—"}</td><td className={x.eligibleForAdjustment ? pnlTone(x.averageLoser) : ""}>{x.eligibleForAdjustment ? money(x.averageLoser,data.settlementAsset) : "—"}</td></tr>)} empty="Todavía no hay operaciones cerradas suficientes para evaluar resultados."/>
      </Card>
    <Card title="Historial" className="history-card" description={(data.history?.total ?? '—') + ' cierres · Resultados netos'}>
      <History data={data} />
    </Card>
  </>;
}
