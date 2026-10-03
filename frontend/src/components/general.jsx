import React, { useState } from "react";
import { useTrading, useApiResource } from "../trading-context";
import { systemStatusRows } from "../system-status.mjs";
import { money, signedMoney, percent, date } from "../format";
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
import { MakerSummary, MakerPortfolio } from "./market-making";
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
      <MakerSummary navigate={navigate} />
      <div className="summary-heading">
        <h2>Futuros · capital y riesgo</h2>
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
          <dl className="compact-details">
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
          "Margen inicial",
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
              {money(p.initialExposure?.margin ?? p.margin, p.settlementAsset)}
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
  return (
    <>
      <PageHeader
        title="Portafolio"
        description="Capital y resultados separados por operación. Los fondos reales y simulados no se suman."
      />
      <div className="summary-heading">
        <div>
          <h2>Futuros · patrimonio del bot</h2>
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
      <MakerPortfolio />
    </>
  );
}
