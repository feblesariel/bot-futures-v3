import ContractLink from './contract-link';
import React, { useState } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { systemStatusRows } from "../system-status.mjs";
import { pnlTone, money, signedMoney, percent, date, num, price, status } from "../format";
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
} from "./ui";
import { EngineControls } from "./engine-controls";
import { Positions, PositionView, CloseOwnedPositions } from "./futures";
function CapitalMetrics({ data }) {
  const c = data.capital || {}, asset = data.settlementAsset;
  const dayPnl = data.finances?.selected?.realizedPnlToday ?? c.dayNet;
  return <div className="metrics five">
    <MetricCard label="Patrimonio del bot" value={money(c.botEquity, asset)} sub={data.mode === "PAPER" ? "Fondos simulados" : "Capital propio del bot"} />
    <MetricCard label="Capital disponible" value={money(c.cashFreeCapital ?? c.freeCapital, asset)} sub="Fondos realizados libres de reservas" help="Capital realizado autorizado menos margen reservado. No incluye ganancias flotantes." />
    <MetricCard label="Margen reservado" value={money(c.reservedMargin ?? c.usedMargin, asset)} sub="Incluido en el patrimonio" />
    <MetricCard tone={pnlTone(c.unrealizedPnl)} label="PnL no realizado" value={signedMoney(c.unrealizedPnl, asset)} />
    <MetricCard tone={pnlTone(dayPnl)} label="PnL del día" value={signedMoney(dayPnl, asset)} sub="Resultado registrado · día UTC" />
  </div>;
}
export function CommandCenter({ navigate }) {
  const { data: f, error, stale, lastUpdatedAt } = useTrading(),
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
        {stale && <p className="hint">Último estado conocido: {status(f.state)} · Última actualización: {lastUpdatedAt ? new Date(lastUpdatedAt).toLocaleTimeString('es-AR') : 'Sin datos'}</p>}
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
      <div className="summary-heading">
        <h2>Capital y resultado</h2>
        <Badge tone={f.mode === "LIVE" ? "live" : "paper"}>{f.mode}</Badge>
      </div>
      <CapitalMetrics data={f} />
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
              ["Pérdida diaria / límite", percent(c.riskMetrics?.dailyLossPct)+" / "+percent(f.policy?.maxDailyLossPct)],
              ["Pérdida semanal / límite", percent(c.riskMetrics?.weeklyLossPct)+" / "+percent(f.policy?.maxWeeklyLossPct)],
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
          <p className="hint scanner-last-scan">Último escaneo: {date(f.scan?.last)}</p>
        </Card>
      </div>
      <Card title="Posiciones abiertas" extra={<CloseOwnedPositions />}>
        <Positions positions={f.positions || []} />
      </Card>
      <Performance key={f.mode + "_" + f.settlementAsset} data={f} />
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
                      {date(e.at)} · {e.mode}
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
            {systemStatusRows(f, stale).map(({ label, text, detail, tone }) => (
              <div className="system-status-row" key={label}>
                <div>
                  <strong>{label}</strong>
                  <p>{detail}</p>
                </div>
                <Badge tone={tone}>{text}</Badge>
              </div>
            ))}
          </div>
          <p className="system-status-footnote">
            Última actualización: {date(f.at)}
          </p>
        </Card>
      </div>
    </>
  );
}
function History() {
  const [selected, setSelected] = useState(null),
    [page, setPage] = useState(1),
    r = useApiResource("/history?page=" + page + "&pageSize=20");
  return (
    <>
      <DataTable
        headers={["Fecha", "Contrato", "Estrategia", "Dirección", "Entrada", "Salida", "Apalancamiento", "Resultado", "R", "Motivo de cierre", ""]}
        loading={r.loading}
        error={r.error}
        rows={(r.data?.rows || []).map((p) => (
          <tr key={p.id}>
            <td>{date(p.closedAt)}</td>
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
      <Pagination page={page} pages={r.data?.pages || 1} setPage={setPage} />
      {selected && (
        <PositionView id={selected} close={() => setSelected(null)} />
      )}
    </>
  );
}
function Performance({ data }) {
  const report = useApiResource("/portfolio"), c = data.capital || {};
  return <>
    <Card title="Rendimiento" description="Resultados registrados y costos del entorno actual.">
      <dl className="performance-metrics">
        <div><dt>PnL realizado</dt><dd className={pnlTone(c.netPnl)}>{signedMoney(c.netPnl, data.settlementAsset)}</dd></div>
        <div><dt>PnL acumulado</dt><dd className={pnlTone(c.accumulatedPnl ?? c.netPnl)}>{signedMoney(c.accumulatedPnl ?? c.netPnl, data.settlementAsset)}</dd></div>
        <div><dt>Fees acumulados</dt><dd>{report.loading ? "Cargando…" : Number(report.data?.costs?.pending) > 0 ? "Valoración pendiente" : money(report.data?.costs?.fees, data.settlementAsset)}</dd></div>
        <div><dt>Funding acumulado</dt><dd className={pnlTone(report.data?.costs?.funding)}>{report.loading ? "Cargando…" : signedMoney(report.data?.costs?.funding, data.settlementAsset)}</dd></div>
      </dl>
    </Card>
      <Card title="Resultados por estrategia" description={"Ventana de hasta "+(data.policy?.learningWindowTrades ?? 500)+" operaciones cerradas. Estadísticas descriptivas; no prueban rentabilidad futura."}>
        <DataTable loading={report.loading} error={report.error} headers={["Estrategia","Muestra","PnL neto","Win rate","Profit Factor","Expectancy R","Ganadora media","Perdedora media"]} rows={(report.data?.statistics || []).filter(x=>x.key.startsWith("strategy:")).map(x=><tr key={x.key}><td>{status(x.key.split(":")[1])}</td><td>{x.count} operaciones<small>{x.eligibleForAdjustment ? "Muestra disponible" : "Muestra insuficiente"}</small></td><td className={pnlTone(x.netPnl)}>{signedMoney(x.netPnl,data.settlementAsset)}</td><td>{x.eligibleForAdjustment ? percent(x.winRate) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.profitFactor,2) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.expectancyR,2) : "—"}</td><td className={x.eligibleForAdjustment ? pnlTone(x.averageWinner) : ""}>{x.eligibleForAdjustment ? money(x.averageWinner,data.settlementAsset) : "—"}</td><td className={x.eligibleForAdjustment ? pnlTone(x.averageLoser) : ""}>{x.eligibleForAdjustment ? money(x.averageLoser,data.settlementAsset) : "—"}</td></tr>)} empty="Todavía no hay operaciones cerradas suficientes para evaluar resultados."/>
      </Card>
    <Card title="Historial" className="history-card" description="Operaciones cerradas del entorno actual, con costos y detalle de ejecución.">
      <History />
    </Card>
  </>;
}
