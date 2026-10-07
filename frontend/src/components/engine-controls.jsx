import React, { useRef, useState } from "react";
import { api } from "../api";
import { useTrading } from "../trading-context";
import { money, num, date } from "../format";
import { executionSafetyError } from "../execution-safety.mjs";
import { presentError, presentStartError } from "../errors";
import { Button, Modal, Alert, ErrorState, Icon, DataTimestamp } from "./ui";
export function ExecutionSafetyNotice({ error }) {
  if (!error) return null;
  if (error.code === 'START_FAILURE_RESOLVED') return <Alert tone="good">{presentError(error).message}</Alert>;
  const orders = error.details?.orders || [];
  return <>
    <ErrorState error={error} />
    {orders.map(order => <dl className="compact-details" key={order.localOrderId || order.clientOrderId}>
      <div><dt>Orden pendiente</dt><dd>{order.symbol} · {order.operation} · {order.orderStatus}</dd></div>
      <div><dt>Identificador</dt><dd>{order.clientOrderId || 'Sin identificación confirmada'}</dd></div>
      <div><dt>Última consulta Binance</dt><dd>{date(order.lastLookup?.at)} · {order.lastLookup?.state || 'Sin registro'}</dd></div>
      <div><dt>Próximo intento</dt><dd>{date(order.nextRetryAt)}</dd></div>
    </dl>)}
  </>;
}
export function EngineControls({ navigate, compact = false }) {
  const { data, refresh, stale } = useTrading(),
    f = data,
    c = f.capital || {},
    [modal, setModal] = useState(false),
    [busy, setBusy] = useState(false),
    [accepted, setAccepted] = useState(false),
    [error, setError] = useState(null),
    flight = useRef(false);
  const visibleError = error ? executionSafetyError(f, error) : null;
  const startError = visibleError ? presentStartError(visibleError) : null;
  async function useMaximumCapital() {
    if(flight.current)return;
    flight.current=true;setBusy(true);setError(null);
    try {
      const config=await api.get('/config'),available=config.capitalAvailability;
      if (config.mode!=='LIVE' || config.state!=='STOPPED' || config.configurationAccess?.editable===false ||
          available?.settlementAsset!==f.settlementAsset || !(available.maxAssignableCapital>0))
        throw Object.assign(Error('No se confirmó el capital utilizable. Revisá Configuración.'),{code:'LIVE_ACCOUNT_UNAVAILABLE'});
      await api.put('/config',{revision:config.revision,policy:{allocatedCapital:available.maxAssignableCapital},capitalBaseMode:'CONTINUE'});
      setAccepted(false);await refresh();
    }catch(e){setError(e);}finally{flight.current=false;setBusy(false);}
  }
  async function perform(start) {
    if(flight.current)return;
    flight.current=true;
    setBusy(true);
    setError(null);
    try {
      await api.post(start ? "/engine/start" : "/engine/stop", {
        confirmLive: f.mode === "LIVE" && accepted,
      }, start ? {timeout:240000} : undefined);
      setModal(false);
      await refresh();
    } catch (e) {
      setError(e);
      await refresh().catch(() => {});
    } finally {
      flight.current=false;
      setBusy(false);
    }
  }
  return (
    <>
      <div className="button-group">
        {f.state === "RUNNING" ? (
          <Button variant="stop" disabled={stale} loading={busy} onClick={() => perform(false)}>
            <Icon name="stop" />
            STOP
          </Button>
        ) : f.configured ? (
          <Button
            variant="primary"
            disabled={stale || busy || ["STARTING", "STOPPING"].includes(f.state)}
            onClick={() => {
              setAccepted(false);
              setError(null);
              setModal(true);
            }}
          >
            <Icon name="play" />
            PLAY{!compact ? " Futuros" : ""}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => navigate("settings")}>
            Configurar Futuros
          </Button>
        )}
      </div>
      {visibleError && !modal && <ExecutionSafetyNotice error={visibleError} />}{" "}
      {modal && (
        <Modal
          title={f.mode === "LIVE" ? "Iniciar Futures LIVE" : "Iniciar Futuros " + f.mode}
          className={f.mode === "LIVE" ? "live-start-modal" : ""}
          close={() => !busy && setModal(false)}
        >
          <p className="hint">
            {f.mode === "LIVE"
              ? "El bot comenzará a operar con fondos reales según la configuración actual."
              : "Futuros buscará oportunidades y administrará sus posiciones de forma autónoma dentro de los límites configurados."}
          </p>
          <div className="confirmation-summary">
            {(f.mode === "LIVE" ? [
              ["Capital", f.policy.allocatedCapital],
            ] : [
              ["Capital asignado", f.policy.allocatedCapital, "Autorización base configurada; no es el saldo actual ni un depósito."],
              ["Capital autorizado actual", c.authorizedCapital, "Autorización base más ganancias realizadas cuya reinversión permite la política."],
              [c.botEquityEstimated ? "Patrimonio actual del bot (estimado)" : "Patrimonio actual del bot", c.botEquity, "Patrimonio propio realizado y flotante; incluye pérdidas, comisiones y funding."],
              ["Capital operativo actual", c.operatingCapital, "Capital limitado por autorización, patrimonio propio y respaldo de cuenta. No descuenta el margen reservado."],
              ["Base actual de riesgo", c.riskBasis, "Base financiera de los porcentajes de riesgo; con reinversión OFF tampoco supera el capital inicial."],
              ["Margen reservado", c.reservedMargin, "Compromiso de posiciones propias abiertas; no es una pérdida."],
              ["Margen disponible para entradas", c.availableCapital, "Capacidad tras reservas, margen utilizado y restricciones del patrimonio y Binance."],
            ]).map(([label, value, help]) => (
              <div key={label}>
                <span title={help}>{label}</span>
                <strong>{money(value, f.settlementAsset)}</strong>
              </div>
            ))}
            <div>
              <span>Perfil de riesgo</span>
              <strong>{({ CONSERVATIVE: "Conservador", BALANCED: "Moderado", AGGRESSIVE: "Agresivo" })[f.policy.riskProfile] || "Personalizado"}</strong>
            </div>
            <div>
              <span>{f.mode === "LIVE" ? "Riesgo por operación" : "Riesgo máximo por operación"}</span>
              <strong>{num(f.policy.maxRiskPerTradePct, 2, 2)} %</strong>
            </div>
          </div>
          {f.mode !== "LIVE" && <>
          <DataTimestamp timestamp={c.asOf || f.asOf} />
          <p className="hint">
            {c.reinvestmentMode === "AUTOMATIC"
              ? "Reinversión ON: las ganancias netas realizadas y confirmadas amplían la autorización. Las ganancias flotantes no la amplían."
              : c.reinvestmentMode === "OFF"
                ? "Reinversión OFF: las ganancias permanecen en el patrimonio, sin ampliar la autorización ni la base de riesgo."
                : "La política de reinversión está pendiente de validación."}
            {" "}STOP, PLAY y reiniciar el backend conservan el patrimonio y el historial financiero.
          </p>
          {(!f.capital || c.botEquityEstimated) && (
            <Alert>El patrimonio exacto está pendiente de validación. Los importes ausentes no se reemplazan por el capital asignado; el inicio comprobará el estado financiero.</Alert>
          )}
          </>}
          {f.mode === "LIVE" && (
            <>
              <Alert>
                Se utilizarán fondos reales de Binance Futures.
              </Alert>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />
                Entiendo que se realizarán operaciones de Futures reales.
              </label>
            </>
          )}
          {visibleError && (f.mode === "LIVE" ? (
            <div className="start-error" role="alert">
              <strong>{startError.title}</strong>
              <p>{startError.message}</p>
              {startError.capital && <>
                <dl className="start-capital-details">
                  <div><dt>Capital configurado</dt><dd>{money(startError.capital.allocatedCapital,f.settlementAsset)}</dd></div>
                  <div><dt>Máximo disponible ahora</dt><dd>{money(startError.capital.maxAssignableCapital,f.settlementAsset)}</dd></div>
                </dl>
                {startError.capital.maxAssignableCapital>0 && <Button variant="ghost" disabled={busy || stale || f.state!=='STOPPED'} onClick={useMaximumCapital}>Usar máximo disponible</Button>}
              </>}
              <details className="technical">
                <summary>Ver detalle</summary>
                <p><code>{startError.code}</code></p>
              </details>
            </div>
          ) : <ExecutionSafetyNotice error={visibleError} />)}
          {busy && <p role="status">Iniciando Futures {f.mode}…<br />Preparando datos de mercado y verificando seguridad…</p>}
          <div className="modal-actions">
            <Button
              variant="ghost"
              onClick={() => setModal(false)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={stale || (f.mode === "LIVE" && !accepted)}
              onClick={() => perform(true)}
            >
              {busy ? "Iniciando…" : f.mode === "LIVE" ? "Iniciar LIVE" : "Iniciar Futuros " + f.mode}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
