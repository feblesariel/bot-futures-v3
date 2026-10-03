import React, { useState } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { systemStatusRows } from "../system-status.mjs";
import { money, signedMoney, percent, date, num, status } from "../format";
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
function CapitalMetrics({ data, portfolio = false }) {
  const c = data.capital || {},
    asset = data.settlementAsset;
  return (
    <div className="metrics four">
      <MetricCard
        label="Patrimonio del bot"
        value={money(c.botEquity, asset)}
        sub={
          data.mode === "PAPER" ? "Fondos simulados" : "Capital propio del bot"
        }
      />
      <MetricCard
        label="Capital disponible"
        value={money(c.cashFreeCapital ?? c.freeCapital, asset)}
        sub="Disponible para nuevas operaciones"
      />
      <MetricCard
        label="Margen reservado"
        value={money(c.reservedMargin ?? c.usedMargin, asset)}
        sub="Incluido en el patrimonio"
      />
      <MetricCard label="PnL no realizado" value={signedMoney(c.unrealizedPnl,asset)} />
      <MetricCard label="Margen disponible" value={money(c.availableCapital ?? c.freeCapital,asset)} sub="Sujeto a riesgo y filtros de ejecución" />
      <MetricCard label="PnL realizado" value={signedMoney(c.netPnl,asset)} />
      <MetricCard label="Drawdown" value={percent(c.drawdownPct)} />
      <MetricCard
        label={portfolio ? "PnL acumulado" : "PnL del día"}
        value={signedMoney(
          portfolio
            ? (c.accumulatedPnl ?? c.netPnl)
            : (data.finances?.selected?.realizedPnlToday ?? c.dayNet),
          asset,
        )}
        sub={
          portfolio
            ? "Resultado neto registrado"
            : "Resultado registrado · día UTC"
        }
      />
    </div>
  );
}
export function CommandCenter({ navigate }) {
  const { data: f, error } = useTrading(),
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
            <StatusBadge state={f.state} configured={f.configured} />
            <Badge tone={f.mode === "LIVE" ? "live" : "paper"}>{f.mode}</Badge>
            <Badge>{f.settlementAsset}</Badge>
          </div>
        }
      >
        <div className="engine-operation">
          <ActivityStatus state={f.state}>
            {f.activity?.[0]?.message ||
              (f.state === "RUNNING"
                ? "Buscando oportunidades dentro de los límites configurados."
                : "El motor está detenido. No busca nuevas entradas.")}
          </ActivityStatus>
          <EngineControls navigate={navigate} compact />
        </div>
        {!f.configured && (
          <p className="hint">
            Asigná capital y revisá la configuración antes de comenzar. PAPER
            utiliza datos públicos.
          </p>
        )}
        {f.state === "DEGRADED" && (
          <ErrorState error={{ code: f.degradedReason || "MARKET_WS_STALE" }} />
        )}
      </Card>
      <div className="summary-heading">
        <h2>Capital y riesgo</h2>
        <Badge tone={f.mode === "LIVE" ? "live" : "paper"}>{f.mode}</Badge>
      </div>
      <CapitalMetrics data={f} />
      <div className="bottom-grid">
        <Card
          title="Capital y riesgo"
          extra={
            <Button variant="ghost small" onClick={() => navigate("portfolio")}>
              Ver portafolio
              <Icon name="arrow" />
            </Button>
          }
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
              <dt>PnL acumulado</dt>
              <dd>
                {signedMoney(c.accumulatedPnl ?? c.netPnl, f.settlementAsset)}
              </dd>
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
              ["Oportunidades en evaluación", "opportunitiesInEvaluation"],
            ].map(([label, key]) => (
              <div key={key}>
                <span>{label}</span>
                <strong>{counters[key] ?? "—"}</strong>
              </div>
            ))}
          </div>
          <p className="hint">Último escaneo: {date(f.scan?.last)}</p>
        </Card>
      </div>
      <Card title="Posiciones abiertas" extra={<CloseOwnedPositions />}>
        <Positions positions={f.positions || []} />
      </Card>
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
            {systemStatusRows(f).map(({ label, text, detail, tone }) => (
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
        headers={[
          "Contrato / dirección",
          "Margen / Apalancamiento",
          "Resultado",
          "Fecha",
          "",
        ]}
        loading={r.loading}
        error={r.error}
        rows={(r.data?.rows || []).map((p) => (
          <tr key={p.id}>
            <td>
              <span className="table-primary">
                {p.symbol} {p.side}
              </span>
              <small>{p.mode}</small>
            </td>
            <td>
              {money(p.initialExposure?.margin ?? p.initialMargin, p.settlementAsset)}<small>{p.initialExposure?.leverage ?? p.leverage ?? "—"}×</small>
            </td>
            <td className={Number(p.netPnl) >= 0 ? "positive" : "negative"}>
              {signedMoney(p.netPnl, p.settlementAsset)}
            </td>
            <td>{date(p.closedAt)}</td>
            <td>
              <Button variant="ghost small" onClick={() => setSelected(p.id)}>
                Detalle
              </Button>
            </td>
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
export function Portfolio() {
  const { data } = useTrading();
  const report=useApiResource("/portfolio");
  return (
    <>
      <PageHeader
        title="Portafolio"
        description="Capital y resultados separados por operación. Los fondos reales y simulados no se suman."
      />
      <div className="summary-heading">
        <div>
          <h2>Patrimonio del bot</h2>
          <span>
            {data.mode === "LIVE" ? "Patrimonio real" : "Patrimonio simulado"} ·{" "}
            {data.settlementAsset} · Los activos personales no están incluidos.
          </span>
        </div>
        <Badge tone={data.mode === "LIVE" ? "live" : "paper"}>
          {data.mode}
        </Badge>
      </div>
      <CapitalMetrics data={data} portfolio />
      <div className="metrics four">
        <MetricCard label="Fees acumulados" value={Number(report.data?.costs?.pending)>0 ? "Valoración pendiente" : money(report.data?.costs?.fees,data.settlementAsset)} />
        <MetricCard label="Funding acumulado" value={signedMoney(report.data?.costs?.funding,data.settlementAsset)} />
        <MetricCard label="Riesgo abierto" value={money(data.capital?.openRisk,data.settlementAsset)} sub={"Disponible: "+money(data.capital?.availableRisk,data.settlementAsset)} />
        <MetricCard label="Riesgo LONG / SHORT" value={money(data.capital?.longRisk,data.settlementAsset)+" / "+money(data.capital?.shortRisk,data.settlementAsset)} />
      </div>
      <Card title="Resultados por estrategia" description={"Ventana de hasta "+(data.policy?.learningWindowTrades ?? 500)+" operaciones cerradas. Estadísticas descriptivas; no prueban rentabilidad futura."}>
        <DataTable headers={["Estrategia","Muestra","PnL neto","Win rate","Profit Factor","Expectancy R","Ganadora media","Perdedora media"]} rows={(report.data?.statistics || []).filter(x=>x.key.startsWith("strategy:")).map(x=><tr key={x.key}><td>{status(x.key.split(":")[1])}</td><td>{x.count} operaciones<small>{x.eligibleForAdjustment ? "Muestra disponible" : "Muestra insuficiente"}</small></td><td>{signedMoney(x.netPnl,data.settlementAsset)}</td><td>{x.eligibleForAdjustment ? percent(x.winRate) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.profitFactor,2) : "—"}</td><td>{x.eligibleForAdjustment ? num(x.expectancyR,2) : "—"}</td><td>{x.eligibleForAdjustment ? money(x.averageWinner,data.settlementAsset) : "—"}</td><td>{x.eligibleForAdjustment ? money(x.averageLoser,data.settlementAsset) : "—"}</td></tr>)} empty="Todavía no hay operaciones cerradas suficientes para evaluar resultados."/>
        {report.error && <ErrorState error={report.error}/>}
      </Card>
      <Card
        title="Posiciones abiertas"
        description={"Entorno configurado: " + data.mode + "."}
        extra={<CloseOwnedPositions />}
      >
        <Positions positions={data.positions || []} />
      </Card>
      <Card
        title="Historial"
        description="Resultados registrados con fees, funding y detalle de ejecución."
      >
        <History key={data.mode + "_" + data.settlementAsset} />
      </Card>
    </>
  );
}
