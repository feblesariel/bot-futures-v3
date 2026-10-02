import React, { useState, useEffect } from "react";
import { useProduct, useApiResource } from "../product-context";
import { api } from "../api";
import { systemStatusRows } from "../system-status.mjs";
import { money, signedMoney, weight, assetAmount, date } from "../format";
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
  Pagination,
} from "./ui";
import { FuturesControls, FxControls } from "./product-controls";
import { Positions, PositionView } from "./futures";
import { InventoryTable, CycleDetail } from "./fx";
function ContextChoice({ value, setValue }) {
  return (
    <div className="segmented compact" aria-label="Tipo de patrimonio">
      {["PAPER", "LIVE"].map((m) => (
        <button
          key={m}
          className={m === value ? "active" : ""}
          onClick={() => setValue(m)}
        >
          {m === "PAPER" ? "Simulado" : "Real"}
        </button>
      ))}
    </div>
  );
}
export function ProductCard({ area, navigate }) {
  const { data } = useProduct(),
    fut = area === "futures",
    item = fut ? data.futures : data.fx,
    values = data.consolidation.areas[area],
    title = fut ? "Futuros" : "FX",
    lastActivity = data.activity.find(
      (e) => e.area === (fut ? "FUTURES" : "FX"),
    );
  const metrics = fut
    ? [
        [
          "Capital asignado",
          money(item.policy?.allocatedCapital, item.settlementAsset),
        ],
        ["Disponible", money(values.available)],
        ["PnL hoy", signedMoney(values.pnlToday)],
        [
          "Posiciones abiertas",
          item.positions?.filter((p) => !p.external).length || 0,
        ],
        ["Riesgo abierto", money(item.capital?.openRisk, item.settlementAsset)],
      ]
    : [
        ["Capital asignado", money(item.authorizedCapital)],
        ["Patrimonio", money(values.equity)],
        ["Disponible", money(values.available)],
        ["PnL hoy", signedMoney(values.pnlToday)],
        ["Ciclos hoy", item.statistics?.arbitragesToday || 0],
      ];
  return (
    <Card className={"product-card " + area}>
      <div className="product-card-header">
        <div className="product-title">
          <span className="product-icon">
            <Icon name={fut ? "market" : "exchange"} size={24} />
          </span>
          <div>
            <h2>{title}</h2>
            <p>{fut ? "Contratos perpetuos" : "Arbitraje Binance Spot"}</p>
          </div>
        </div>
        <div className="product-state">
          <StatusBadge state={fut ? item.state : item.control?.state || item.state} configured={item.configured} />
          <Badge tone={item.mode === "LIVE" ? "live" : "paper"}>
            {item.mode}
          </Badge>
        </div>
      </div>
      <div className="product-metrics">
        {metrics.map(([label, value]) => (
          <div key={label}>
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      {!fut && (
        <div className="inventory-mini">
          {item.inventory?.items
            ?.filter((i) => ["ARS", "USDT", "USDC"].includes(i.asset))
            .map((i) => (
              <div key={i.asset}>
                <span>{i.asset}</span>
                <strong>
                  {Number(i.owned) > 0 ? weight(i.pct) : "Sin asignar"}
                </strong>
              </div>
            ))}
        </div>
      )}
      <ActivityStatus state={item.state}>
          {!item.configured
            ? "Definí el capital y los límites para comenzar."
            : item.state === "DEGRADED"
              ? "Hay una condición pendiente de revisión."
              : lastActivity
                ? lastActivity.message
                : fut
                  ? "Sin nuevas operaciones."
                  : item.state === "RUNNING"
                    ? "Buscando diferencias relativas de precio."
                    : "Inventario conservado. Sin nuevas operaciones."}
      </ActivityStatus>
      <footer className="product-card-footer">
        {fut ? (
          <FuturesControls compact navigate={navigate} />
        ) : (
          <FxControls compact navigate={navigate} />
        )}
        <Button
          variant="ghost"
          onClick={() =>
            navigate(
              !item.configured && !fut ? "fxSettings" : fut ? "futures" : "fx",
            )
          }
        >
          {item.configured || fut ? "Ver" : "Configurar"} {title}
          <Icon name="arrow" />
        </Button>
      </footer>
    </Card>
  );
}
export function CommandCenter({ navigate }) {
  const { data, error } = useProduct(),
    [context, setContext] = useState(data.consolidation.defaultContext),
    totals = data.consolidation.totals[context];
  return (
    <>
      <PageHeader
        title="Trading Bot V3"
        eyebrow="Centro de mando"
        description="Dos áreas autónomas. Una vista de todo tu sistema."
      />
      <div className="summary-heading">
        <div>
          <h2>Resumen global</h2>
          <span>
            {context === "PAPER"
              ? "Fondos simulados"
              : "Capital propio del bot"}{" "}
            · equivalente USDT
          </span>
        </div>
        <ContextChoice value={context} setValue={setContext} />
      </div>
      <div className="metrics four">
        <MetricCard
          label="Patrimonio total"
          value={money(totals.equity)}
          sub="Futuros + inventario FX"
        />
        <MetricCard
          label="PnL del día"
          value={signedMoney(totals.pnlToday)}
          tone={Number(totals.pnlToday) >= 0 ? "positive" : "negative"}
          sub="Resultado registrado · día UTC"
        />
        <MetricCard
          label="PnL acumulado"
          value={signedMoney(totals.pnlTotal)}
          sub="Incluye costos y revalorización del inventario FX"
        />
        <MetricCard
          label="Capital operativo"
          value={money(totals.available)}
          sub="Disponible para nuevas operaciones"
        />
      </div>
      {data.consolidation.mixedContexts && (
        <p className="context-note">
          Futuros y FX utilizan entornos distintos. Los fondos reales y
          simulados se muestran por separado.
        </p>
      )}
      <div className="product-grid">
        <ProductCard area="futures" navigate={navigate} />
        <ProductCard area="fx" navigate={navigate} />
      </div>
      <div className="bottom-grid">
        <Card
          title="Actividad reciente"
          description="Operaciones y cambios relevantes del sistema."
        >
          {data.activity.length ? (
            <ol className="activity-list">
              {data.activity.map((e) => (
                <li key={e.id}>
                  <span className={"activity-icon " + e.area.toLowerCase()}>
                    <Icon name={e.area === "FX" ? "exchange" : "chart"} />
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
              Las primeras operaciones y cambios de estado aparecerán acá.
            </EmptyState>
          )}
        </Card>
        <Card title="Estado del sistema" description="Disponibilidad técnica, acceso y datos de mercado." className="system-status-card" extra={error ? <Badge tone="warn">Sin actualizar</Badge> : null}>
          <p className="system-status-context">{data.futures.mode} · El acceso configurado no implica autorización para operar.</p>
          {error && <p className="system-status-warning" role="status">No se pudo actualizar el estado. Los indicadores muestran la última respuesta recibida.</p>}
          <div className="system-status-list">
            {systemStatusRows(data).map(({label, text, detail, tone}) => (
              <div className="system-status-row" key={label}>
                <div><strong>{label}</strong><p>{detail}</p></div>
                <Badge tone={tone}>{text}</Badge>
              </div>
            ))}
          </div>
          <p className="system-status-footnote">Última actualización: {date(data.at)}</p>
        </Card>
      </div>
    </>
  );
}
function History({ filter }) {
  const { data } = useProduct(),
    [selected, setSelected] = useState(null),
    [page, setPage] = useState(1),
    resource = useApiResource(
      "/general/history?area=" + filter + "&page=" + page + "&pageSize=20",
    );
  useEffect(() => {
    setPage(1);
  }, [filter]);
  const futures = (resource.data?.rows || [])
    .filter((p) => p.area === "FUTURES")
    .map((p) => ({
      id: p.id,
      area: "FUTURES",
      route: p.symbol + " " + p.side,
      capital: money(p.initialExposure?.margin ?? p.margin, p.settlementAsset),
      pnl: p.netPnl,
      at: p.closedAt,
      record: p,
    }));
  const fx = (resource.data?.rows || [])
    .filter((c) => c.area === "FX")
    .map((c) => ({
      id: c.id,
      area: "FX",
      route: c.route?.assets?.join(" → "),
      capital: assetAmount(c.startAmount, c.startAsset),
      pnl: c.actual?.netPnlUSDT,
      at: c.completedAt,
      record: c,
    }));
  const rows = [...futures, ...fx]
    .filter((r) => filter === "ALL" || r.area === filter)
    .sort((a, b) => new Date(b.at) - new Date(a.at));
  return (
    <>
      <DataTable
        headers={["Área / operación", "Capital", "Resultado", "Fecha", ""]}
        loading={resource.loading}
        error={resource.error}
        rows={rows.map((r) => (
          <tr key={r.area + r.id}>
            <td>
              <span className="table-primary">{r.route}</span>
              <small>
                {r.area === "FX" ? "FX" : "Futuros"} {r.record.mode}
              </small>
            </td>
            <td>{r.capital}</td>
            <td className={Number(r.pnl) >= 0 ? "positive" : "negative"}>
              {signedMoney(
                r.pnl,
                r.area === "FX" ? "USDT" : r.record.settlementAsset,
              )}
            </td>
            <td>{date(r.at)}</td>
            <td>
              <Button variant="ghost small" onClick={() => setSelected(r)}>
                Detalle
              </Button>
            </td>
          </tr>
        ))}
        empty="Todavía no hay operaciones cerradas."
      />
      <Pagination
        page={page}
        pages={resource.data?.pages || 1}
        setPage={setPage}
      />
      {selected?.area === "FUTURES" && (
        <PositionView id={selected.id} close={() => setSelected(null)} />
      )}{" "}
      {selected?.area === "FX" && (
        <CycleDetail id={selected.id} close={() => setSelected(null)} />
      )}
    </>
  );
}
export function Portfolio({ navigate }) {
  const { data } = useProduct(),
    context = data.futures.mode,
    activeFx = data.fx?.enabled !== false && data.fx?.mode === context,
    [filter, setFilter] = useState("ALL"),
    [external, setExternal] = useState(null),
    [externalError, setExternalError] = useState(null),
    [busy, setBusy] = useState(false),
    totals = data.consolidation.totals[context];
  async function readSpot() {
    setBusy(true);
    try {
      setExternal(await api.get("/general/spot-balances"));
      setExternalError(null);
    } catch (e) {
      setExternalError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader
        title="Portafolio"
        description="Tu capital, su distribución y sus resultados."
      />
      <div className="summary-heading">
        <div>
          <h2>Patrimonio del bot</h2>
          <span>{context === "LIVE" ? "Patrimonio real" : "Patrimonio simulado"} · Los activos personales no están incluidos.</span>
        </div>
        <Badge tone={context === "LIVE" ? "live" : "paper"}>{context}</Badge>
      </div>
      <div className="metrics four">
        <MetricCard label="Patrimonio total" value={money(totals.equity)} />
        <MetricCard
          label="Capital disponible"
          value={money(totals.available)}
        />
        <MetricCard
          label="Capital reservado"
          value={money(totals.reserved)}
          sub="Ya está incluido en el patrimonio"
        />
        <MetricCard label="PnL total" value={signedMoney(totals.pnlTotal)} />
      </div>
      <div className="allocation-grid">
        {["futures", ...(activeFx ? ["fx"] : [])].map((area) => {
          const v = data.consolidation.areas[area];
          return (
            <Card
              key={area}
              title={area === "fx" ? "Spot / FX" : "Futuros"}
              extra={<Badge>{v.mode}</Badge>}
            >
              <div className="balance-hero">
                <span>Patrimonio equivalente</span>
                <strong>{money(v.equity)}</strong>
              </div>
              <dl className="compact-details">
                <div>
                  <dt>Capital autorizado</dt>
                  <dd>{money(v.allocated)}</dd>
                </div>
                <div>
                  <dt>Disponible</dt>
                  <dd>{money(v.available)}</dd>
                </div>
                <div>
                  <dt>Reservado</dt>
                  <dd>{money(v.reserved)}</dd>
                </div>
                <div>
                  <dt>PnL acumulado</dt>
                  <dd>{signedMoney(v.pnlTotal)}</dd>
                </div>
              </dl>
              <Button
                variant="ghost"
                onClick={() => navigate(area === "fx" ? "fx" : "futures")}
              >
                Ver {area === "fx" ? "FX" : "Futuros"}
                <Icon name="arrow" />
              </Button>
            </Card>
          );
        })}
      </div>
      {activeFx && <Card
        title="Capital FX por activo"
        description="Únicamente inventario propio autorizado a FX."
      >
        <InventoryTable inventory={data.fx.inventory} expanded />
      </Card>}
      {activeFx && context === "LIVE" && <Card
        title="Activos externos en Binance Spot"
        description="Fondos personales o no asignados. Se muestran separados y FX no puede utilizarlos."
        extra={
          <Button variant="ghost small" loading={busy} onClick={readSpot}>
            Consultar saldos
          </Button>
        }
      >
        {externalError ? (
          <ErrorState error={externalError} retry={readSpot} />
        ) : external ? (
          <DataTable
            headers={["Activo", "Cantidad externa", "Valor de referencia"]}
            rows={external.assets.map((i) => (
              <tr key={i.asset}>
                <td>{i.asset}</td>
                <td>{assetAmount(i.external, i.asset)}</td>
                <td>{money(i.valueUSDT)}</td>
              </tr>
            ))}
            empty="No hay activos externos en esta consulta."
          />
        ) : (
          <p className="hint">
            La consulta es opcional y necesita una conexión privada Binance.
            PAPER funciona sin ella.
          </p>
        )}
      </Card>}
      <Card
        title="Posiciones Futuros"
        description={"Posiciones del entorno configurado: " + context + "."}
      >
        <Positions positions={data.futures.positions || []} />
      </Card>
      <Card
        title="Historial"
        extra={
          activeFx ? <div className="segmented compact">
            {[
              ["ALL", "Todos"],
              ["FUTURES", "Futuros"],
              ["FX", "FX"],
            ].map(([key, label]) => (
              <button
                key={key}
                className={filter === key ? "active" : ""}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div> : null
        }
      >
        <History key={context} filter={activeFx ? filter : "FUTURES"} />
      </Card>
    </>
  );
}
