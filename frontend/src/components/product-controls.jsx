import React, { useState } from "react";
import { api } from "../api";
import { useProduct } from "../product-context";
import { money, assetAmount, weight, bps, num } from "../format";
import { checkPresentation } from "../errors";
import {
  Button,
  Modal,
  FormField,
  Alert,
  ErrorState,
  Icon,
  NumericInput,
} from "./ui";
export function FuturesControls({ navigate, compact = false }) {
  const { data, refresh } = useProduct(),
    f = data.futures,
    [modal, setModal] = useState(false),
    [busy, setBusy] = useState(false),
    [accepted, setAccepted] = useState(false),
    [error, setError] = useState(null);
  async function perform(start) {
    setBusy(true);
    setError(null);
    try {
      await api.post(start ? "/engine/start" : "/engine/stop", {
        confirmLive: f.mode === "LIVE" && accepted,
      });
      setModal(false);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="button-group">
        {f.state === "RUNNING" ? (
          <Button variant="stop" loading={busy} onClick={() => perform(false)}>
            <Icon name="stop" />
            STOP
          </Button>
        ) : f.configured ? (
          <Button
            variant="primary"
            disabled={busy || ["STARTING", "STOPPING"].includes(f.state)}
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
          <Button variant="primary" onClick={() => navigate("futuresSettings")}>
            Configurar Futuros
          </Button>
        )}
      </div>
      {error && !modal && <ErrorState error={error} />}{" "}
      {modal && (
        <Modal
          title={"Iniciar Futuros " + f.mode}
          close={() => !busy && setModal(false)}
        >
          <p className="hint">
            Futuros buscará oportunidades y administrará sus posiciones de forma
            autónoma dentro de los límites configurados.
          </p>
          <div className="confirmation-summary">
            <div>
              <span>Capital autorizado</span>
              <strong>
                {money(f.policy.allocatedCapital, f.settlementAsset)}
              </strong>
            </div>
            <div>
              <span>Riesgo máximo por operación</span>
              <strong>{num(f.policy.maxRiskPerTradePct, 2, 2)} %</strong>
            </div>
          </div>
          {f.mode === "LIVE" && (
            <>
              <Alert>
                Se utilizarán fondos reales de Binance Futures. El inicio
                volverá a verificar capital, permisos y condiciones de
                seguridad.
              </Alert>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />
                Entiendo que se realizarán operaciones de Futuros reales.
              </label>
            </>
          )}
          {error && <ErrorState error={error} />}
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
              disabled={f.mode === "LIVE" && !accepted}
              onClick={() => perform(true)}
            >
              Iniciar Futuros {f.mode}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
function PreflightIssue({ check }) {
  const e = checkPresentation(check),
    d = check.details;
  return (
    <div className="preflight-issue">
      <h3>{e.title}</h3>
      <p>{e.message}</p>
      {d?.estimatedCostBps != null && (
        <dl className="compact-details">
          <div>
            <dt>Costo estimado</dt>
            <dd>{bps(d.estimatedCostBps)}</dd>
          </div>
          <div>
            <dt>Máximo permitido</dt>
            <dd>{bps(d.maximumCostBps)}</dd>
          </div>
        </dl>
      )}
      {d?.available != null && (
        <p className="hint">
          Disponible: {assetAmount(d.available, d.asset)} · Necesario:{" "}
          {assetAmount(d.required, d.asset)}
        </p>
      )}
      <details className="technical">
        <summary>Detalle técnico</summary>
        {d?.alternatives && (
          <ul>
            {d.alternatives.map((a, i) => (
              <li key={i}>
                {a.route?.join(" → ")} ·{" "}
                {a.costBps != null ? bps(a.costBps) : checkPresentation({code:a.reasonCode}).title}
              </li>
            ))}
          </ul>
        )}
      </details>
    </div>
  );
}
export function FxControls({ navigate, compact = false }) {
  const { data, refresh } = useProduct(),
    fx = data.fx,
    [open, setOpen] = useState(false),
    [step, setStep] = useState(1),
    [mode, setMode] = useState(fx.mode),
    [asset, setAsset] = useState(fx.policy?.fundingAsset || "USDT"),
    [amount, setAmount] = useState(fx.policy?.fundingAmount || 100),
    [preview, setPreview] = useState(null),
    [accepted, setAccepted] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null);
  async function prepare() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (fx.bootstrapState === "UNFUNDED" || mode !== fx.mode) await api.put("/fx/config", {
        expectedMode: fx.mode,
        mode,
        confirmLive: mode === "LIVE",
        policy: { fundingAsset: asset, fundingAmount: Number(amount) },
      });
      const result = await api.get("/fx/preview", { params: { fxMode: mode } });
      setPreview(result);
      setStep(2);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function start() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.post("/fx/start", {
        expectedMode: preview.mode,
        confirm: true,
        confirmLive: preview.mode === "LIVE" && accepted,
        revision: preview.revision,
        capitalUSDT: preview.capitalUSDT,
      });
      setOpen(false);
      await refresh();
    } catch (e) {
      setError(e);
      await refresh();
    } finally {
      setBusy(false);
    }
  }
  async function stop() {
    setBusy(true);
    setError(null);
    try {
      await api.post("/fx/stop", { expectedMode: fx.mode });
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  function show() {
    setMode(fx.mode);
    setAsset(fx.policy?.fundingAsset || "USDT");
    setAmount(fx.policy?.fundingAmount || 100);
    setStep(1);
    setPreview(null);
    setAccepted(false);
    setError(null);
    setOpen(true);
  }
  const blocked =
    preview?.checks.filter(
      (c) =>
        !c.ok &&
        !(
          c.code === "FX_BOOTSTRAP_INVENTORY" &&
          preview.checks.some(
            (i) => i.code.startsWith("FX_PREPARATION_") && !i.ok,
          )
        ),
    ) || [];
  return (
    <>
      <div className="button-group">
        {fx.control?.canStop ? (
          <Button variant="stop" loading={busy} onClick={stop}>
            <Icon name="stop" />
            STOP
          </Button>
        ) : fx.control?.canStart ? (
          <Button
            variant="primary"
            disabled={busy || ["STARTING", "STOPPING"].includes(fx.state)}
            onClick={show}
          >
            <Icon name="play" />
            PLAY{!compact ? " FX" : ""}
          </Button>
        ) : (
          <Button variant="ghost" disabled={!fx.control?.canReconcile || busy}
            onClick={() => navigate("fx")}>
            {fx.control?.recoveryRequired ? "Conciliación pendiente" : fx.state === "STARTING" ? "Preparando inventario…" : fx.state === "STOPPING" ? "Deteniendo…" : "Revisar FX"}
          </Button>
        )}
      </div>
      {error && !open && <ErrorState error={error} />}{" "}
      {open && (
        <Modal
          title={step === 1 ? "Iniciar FX" : "Preparación de FX " + mode}
          description={
            step === 1
              ? "Elegí el entorno y el capital que querés asignar."
              : preview?.warning
          }
          className="fx-start-modal"
          close={() => !busy && setOpen(false)}
        >
          {step === 1 ? (
            <>
              <FormField
                label="Entorno"
                description="PAPER utiliza precios reales con fondos simulados. LIVE utiliza tu saldo Spot real."
              >
                <div className="segmented">
                  {["PAPER", "LIVE"].map((m) => (
                    <button
                      key={m}
                      className={m === mode ? "active" : ""}
                      onClick={() => setMode(m)}
                    >
                      {m === "PAPER" ? "PAPER · Simulado" : "LIVE · Real"}
                    </button>
                  ))}
                </div>
              </FormField>
              <div className="capital-input-row">
                <FormField label="Capital inicial">
                  <NumericInput
                    disabled={fx.bootstrapState !== "UNFUNDED" && mode === fx.mode}
                    min="0.01"
                    value={amount}
                    onValueChange={setAmount}
                  />
                </FormField>
                <FormField label="Moneda">
                  <select
                    disabled={fx.bootstrapState !== "UNFUNDED" && mode === fx.mode}
                    value={asset}
                    onChange={(e) => setAsset(e.target.value)}
                  >
                    {["USDT", "USDC", "ARS"].map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                  </select>
                </FormField>
              </div>
              <div className="info-note">
                {fx.bootstrapState !== "UNFUNDED" && mode === fx.mode ? "Se utilizará el inventario existente. El capital ya fue acreditado y no se volverá a asignar." :
                <>
                FX prepara automáticamente un inventario aproximado de un tercio
                en ARS, USDT y USDC. No necesitás distribuirlo manualmente.
                </>}
              </div>
            </>
          ) : (
            <>
              <div className="confirmation-summary">
                <div>
                  <span>Capital autorizado</span>
                  <strong>
                    {assetAmount(preview.funding?.amount ?? amount, asset)}
                  </strong>
                  <small>≈ {money(preview.capitalUSDT)}</small>
                </div>
                <div>
                  <span>Costo de preparación estimado</span>
                  <strong>{money(preview.estimatedCostUSDT)}</strong>
                  {mode === "LIVE" && (
                    <small>
                      Saldo libre:{" "}
                      {preview.funding?.available != null
                        ? assetAmount(preview.funding.available, asset)
                        : "Consulta pendiente"}
                    </small>
                  )}
                </div>
              </div>
              <div className="target-preview">
                {preview.target.map((t) => (
                  <div key={t.asset}>
                    <span>{t.asset}</span>
                    <strong>{assetAmount(t.estimatedAmount, t.asset)}</strong>
                    <small>Objetivo {weight(t.target)}</small>
                  </div>
                ))}
              </div>
              {preview.markets.length > 0 && (
                <div className="preparation-routes">
                  <h3>Operaciones de preparación</h3>
                  {preview.markets.map((m, i) => (
                    <div key={i}>
                      <span>
                        {m.from} <span className="muted">→</span> {m.asset}
                        <small>{m.selected.join(" · ")}</small>
                      </span>
                      <span>{bps(m.estimatedCostBps)}</span>
                    </div>
                  ))}
                </div>
              )}
              {blocked.map((check, i) => (
                <PreflightIssue check={check} key={i} />
              ))}
              {preview.ready && (
                <p className="ready-note">
                  <i className="status-dot good" />
                  Condiciones de preparación verificadas
                </p>
              )}
              {mode === "LIVE" && (
                <>
                  <Alert>
                    Se ejecutarán operaciones Spot reales para preparar el
                    inventario y arbitrajes posteriores de forma autónoma.
                  </Alert>
                  <label className="check-field">
                    <input
                      type="checkbox"
                      checked={accepted}
                      onChange={(e) => setAccepted(e.target.checked)}
                    />
                    Entiendo que se realizarán operaciones Spot reales.
                  </label>
                </>
              )}
            </>
          )}
          {error && <ErrorState error={error} />}
          <div className="modal-actions">
            {step === 1 ? (
              <>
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
                  disabled={!(Number(amount) > 0)}
                  onClick={prepare}
                >
                  Revisar preparación
                  <Icon name="arrow" />
                </Button>
              </>
            ) : (
              <>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setStep(1)}
                >
                  Volver
                </Button>
                {!preview.ready ? (
                  <>
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setOpen(false);
                        navigate("fxSettings", { section: "execution" });
                      }}
                    >
                      Editar límites
                    </Button>
                    <Button variant="primary" loading={busy} onClick={prepare}>
                      Actualizar precios
                    </Button>
                  </>
                ) : (
                  <Button
                    variant="primary"
                    loading={busy}
                    disabled={mode === "LIVE" && !accepted}
                    onClick={start}
                  >
                    Iniciar FX {mode}
                  </Button>
                )}
              </>
            )}
          </div>
        </Modal>
      )}
    </>
  );
}
