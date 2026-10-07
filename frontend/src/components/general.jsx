import React from "react";
import { useTrading, useApiResource } from "../trading-context";
import { systemStatusRows } from "../system-status.mjs";
import { executionSafetyError } from "../execution-safety.mjs";
import { pnlTone, money, signedMoney, percent, num, status } from "../format";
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
  ErrorState,
  DataTimestamp,
  DataMetadata,
  EventTimestamp,
} from "./ui";
import { EngineControls, ExecutionSafetyNotice } from "./engine-controls";
import { Positions, CloseOwnedPositions } from "./futures";
function CapitalAndPerformance({ data }) {
  const c = data.capital || {}, asset = data.settlementAsset;
  const dayPnl = c.closedNetPnlToday;
  const equity = money(c.botEquity, asset), unitAt = equity.lastIndexOf(' ');
  return (
    <Card
      title="Capital y rendimiento"
      className="financial-card"
      description="Capital y resultado de la medición actual. El historial completo se conserva."
      extra={<DataMetadata><Badge tone={data.mode === "LIVE" ? "live" : "paper"}>{data.mode}</Badge><DataTimestamp timestamp={data.asOf} /></DataMetadata>}
    >
      <div className="financial-overview">
        <MetricCard className={"financial-hero" + (equity.length > 20 ? " financial-hero-long" : "")} label="Patrimonio del bot"
          value={unitAt < 0 ? equity : <>{equity.slice(0, unitAt)}{" "}<span className="financial-unit">{equity.slice(unitAt + 1)}</span></>}
          sub="Neto realizado y flotante incluidos" help="Capital inicial más PnL neto realizado y PnL no realizado." />
        <div className="financial-operating">
          <div className="financial-operating-stats">
            <MetricCard label="Capital disponible" value={money(c.cashFreeCapital, asset)} help="Capital realizado autorizado menos margen reservado. No incluye ganancias flotantes." />
            <MetricCard label="Margen reservado" value={money(c.reservedMargin, asset)} help="Reserva de las posiciones propias abiertas. No es un costo ni una pérdida." />
            <MetricCard tone={pnlTone(c.unrealizedPnl)} label="PnL no realizado" value={signedMoney(c.unrealizedPnl, asset)} help="Resultado flotante de la exposición propia restante." />
          </div>
        </div>
      </div>
      <section className="financial-result" aria-labelledby="financial-result-title">
        <h3 id="financial-result-title">Resultado</h3>
        <dl className="financial-results">
          <div><dt title="Neto de la medición actual: bruto menos comisiones más funding. Incluye parciales y costos de posiciones abiertas.">PnL neto realizado</dt><dd className={pnlTone(c.netPnl)}>{signedMoney(c.netPnl, asset)}</dd></div>
          <div><dt title="Neto realizado más PnL flotante del mismo corte financiero.">PnL acumulado</dt><dd className={pnlTone(c.accumulatedPnl)}>{signedMoney(c.accumulatedPnl, asset)}</dd></div>
          <div><dt title="PnL neto de operaciones de la medición actual cerradas hoy UTC. Incluye sus comisiones y funding; excluye posiciones abiertas y mediciones anteriores.">Neto hoy · UTC</dt><dd className={pnlTone(dayPnl)}>{signedMoney(dayPnl, asset)}</dd></div>
        </dl>
      </section>
      <footer className="financial-footer">
        <dl className="financial-secondary financial-base" aria-label="Base del capital">
        <div><dt title="Capital inicial de la medición actual. Cambiar la autorización no lo reinicia.">Capital inicial</dt><dd>{money(c.initialEquity, asset)}</dd></div>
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
  const { data: f, error, stale, now, lastUpdatedAt } = useTrading(),
    c = f.capital || {},
    counters = f.scan?.counters || {},
    safetyError = executionSafetyError(f);
  const startedAt = f.runningSince ? Date.parse(f.runningSince) : NaN;
  const serverNow = Date.parse(f.asOf) + Math.max(0, now - lastUpdatedAt);
  const runningSeconds = Math.max(0, Math.floor((serverNow - startedAt) / 1000));
  const runningTime = [Math.floor(runningSeconds / 3600), Math.floor(runningSeconds / 60) % 60, runningSeconds % 60]
    .map(value => String(value).padStart(2, "0")).join(":");
  return (
    <>
      <PageHeader
        title="Trading Bot V3"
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
          <div className="engine-status-summary">
          <ActivityStatus state={stale ? 'UNKNOWN' : f.state}>
            {stale ? 'Estado desconocido. Los datos mostrados son de la última actualización.' : f.activity?.[0]?.message ||
              (f.state === "RUNNING"
                ? "Buscando oportunidades dentro de los límites configurados."
                : "El motor está detenido. No busca nuevas entradas.")}
          </ActivityStatus>
          {!stale && f.state === "RUNNING" && Number.isFinite(startedAt) && Number.isFinite(serverNow) && (
            <p className="engine-runtime">Tiempo corriendo <strong>{runningTime}</strong></p>
          )}
          </div>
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
        {safetyError && !f.stopReplacements?.length && (
          <ExecutionSafetyNotice error={safetyError} />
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
          {f.scan?.last&&<div className="scanner-last-scan">
            <DataTimestamp timestamp={f.scan?.last} source="Último escaneo completado" />
          </div>}
        </Card>
      </div>
      <Card title="Posiciones abiertas" className="positions-card" extra={<CloseOwnedPositions />}>
        <Positions positions={f.positions || []} />
      </Card>
      <StrategyResults key={f.mode + "_" + f.settlementAsset} data={f} />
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
function StrategyResults({ data }) {
  const report = useApiResource("/portfolio", [data.mode,data.settlementAsset,data.capital?.accountingGeneration,data.capital?.closedPositionCount,
    data.capital?.netPnl,data.capital?.feesAccumulated,data.capital?.fundingAccumulated].join(':'));
  return <>
      <Card title="Resultados por estrategia" description={"Ventana de hasta "+(data.policy?.learningWindowTrades ?? 500)+" operaciones cerradas. Estadísticas descriptivas; no prueban rentabilidad futura."}>
        <DataTable loading={report.loading} error={report.error} headers={["Estrategia","Muestra","PnL neto","Win rate","Profit Factor","Expectancy R","Ganadora media","Perdedora media"]} rows={(report.data?.statistics || []).filter(x=>x.key.startsWith("strategy:")).map(x=><tr key={x.key}><td>{status(x.key.split(":")[1])}</td><td>{x.count} operaciones<small>{x.eligibleForAdjustment ? "Muestra disponible" : "Muestra insuficiente"}</small></td><td className={pnlTone(x.netPnl)}>{signedMoney(x.netPnl,data.settlementAsset)}</td><td>{x.eligibleForAdjustment ? percent(x.winRate) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.profitFactor,2) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.expectancyR,2) : "—"}</td><td className={x.eligibleForAdjustment ? pnlTone(x.averageWinner) : ""}>{x.eligibleForAdjustment ? money(x.averageWinner,data.settlementAsset) : "—"}</td><td className={x.eligibleForAdjustment ? pnlTone(x.averageLoser) : ""}>{x.eligibleForAdjustment ? money(x.averageLoser,data.settlementAsset) : "—"}</td></tr>)} empty="Todavía no hay operaciones cerradas suficientes para evaluar resultados."/>
      </Card>
  </>;
}
