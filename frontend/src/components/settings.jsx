import {inputLimits,limitsText} from '../input-limits.mjs';
import React, { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useApiResource, useTrading } from "../trading-context";
import { futuresFields, strategyField, applyStrategyPreset } from "../settings-schema";
import { num, bps, elapsed, money } from "../format";
import {
  PageHeader,
  Card,
  FormField,
  AdvancedSection,
  Button,
  ErrorState,
  LoadingState,
  Alert,
  ConfirmModal,
  NumericInput,
} from "./ui";
const optionLabels = {
  PERSISTENCE: "Persistencia de señal",
  CANDLE_CLOSE: "Cierre de vela",
  STRUCTURAL: "Estructura del precio",
  HARD_TARGET: "Objetivo fijo",
  PARTIAL_RUNNER: "Parcial y gestión del remanente",
  SWING: "Estructura del precio",
  ATR: "Volatilidad ATR",
  R_BASED: "Múltiplos del riesgo",
  OFF: "Desactivado",
  MANUAL: "Reinversión manual",
  AUTOMATIC: "Reinversión automática",
  ISOLATED: "Aislado",
  CROSSED: "Cruzado",
};
const managementKeys = new Set([
  "stopAtrBuffer",
  "targetR",
  "partialAtR",
  "partialFraction",
  "breakEvenAtR",
  "trailingMode",
  "trailingAtR",
  "trailingAtr",
  "timeStopHours",
  "exitMode",
  "safetyTargetR",
]);
const strategyNames = {
  MEAN_REVERSION: "Reversión a la media",
  TREND_PULLBACK: "Retroceso en tendencia",
  BREAKOUT: "Ruptura de rango",
};
function shown(value, meta) {
  if (typeof value === "boolean") return value ? "Activado" : "Desactivado";
  if (typeof value === "string") return optionLabels[value] || value;
  if (meta.unit === "bps") return bps(value);
  if (meta.unit === "s") return elapsed(Number(value) * 1000);
  return num(value, meta.unit === "%" ? 2 : 4) + " " + meta.unit;
}
export function PolicyField({
  name,
  value,
  set,
  defaults,
  meta,
  disabled = false,
  options,
  limits,
  values,
}) {
  if (!meta) return null;
  const scale = meta.scale || 1,
    current =
      typeof value === "number" ? Number((value * scale).toFixed(4)) : value,
    def = typeof defaults === "number" ? defaults * scale : defaults;
  const bounds=inputLimits(limits,values,scale),range=limitsText(bounds,meta.unit);
  return (
    <FormField
      label={meta.label}
      description={meta.description}
      unit={meta.unit}
      defaultValue={shown(def, meta)}
      range={typeof value !== "boolean" && !options ? range : undefined}
      effect={meta.effect}
    >
      {typeof value === "boolean" ? (
        <label className="switch-field">
          <input
            type="checkbox"
            checked={value}
            disabled={disabled}
            aria-label={meta.label}
            onChange={(e) => set(e.target.checked)}
          />
          <span>{value ? "Activado" : "Desactivado"}</span>
        </label>
      ) : options ? (
        <select
          aria-label={meta.label}
          value={value}
          disabled={disabled}
          onChange={(e) => set(e.target.value)}
        >
          {options.map((o) => (
            <option key={o} value={o}>
              {optionLabels[o] || o}
            </option>
          ))}
        </select>
      ) : (
        <div className="input-unit">
          <NumericInput
            aria-label={meta.label}
            value={current ?? ""}
            disabled={disabled}
            min={bounds.min}
            max={bounds.max}
            minExclusive={bounds.minExclusive}
            maxExclusive={bounds.maxExclusive}
            integer={bounds.integer}
            onValueChange={(next) => set(next === "" ? "" : next / scale)}
          />
          <span>{meta.unit}</span>
        </div>
      )}
      {meta.unit === "bps" && (
        <small className="unit-equivalent">
          {num(Number(value) / 100, 2, 2)} %
        </small>
      )}
    </FormField>
  );
}
function Environment({ mode, onChange, disabled = false }) {
  return (
    <div className="environment-card">
      <div>
        <h3>Entorno de operación</h3>
        <p>
          PAPER simula fondos con precios reales. LIVE utiliza capital real.
        </p>
      </div>
      <div className="segmented">
        {["PAPER", "LIVE"].map((m) => (
          <button
            key={m}
            disabled={disabled}
            className={m === mode ? "active" : ""}
            onClick={() => onChange(m)}
          >
            {m === "PAPER" ? "PAPER · Simulado" : "LIVE · Real"}
          </button>
        ))}
      </div>
    </div>
  );
}
function Saved({ children }) {
  return (
    <div className="saved-note" role="status">
      <i className="status-dot good" />
      {children}
    </div>
  );
}
export function FuturesSettings({ connections }) {
  const { refresh, lastUpdatedAt } = useTrading(),
    r = useApiResource("/config", lastUpdatedAt),
    loadedContext = useRef(null),
    [draft, setDraft] = useState(null),
    [asset, setAsset] = useState("USDT"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null),
    [saved, setSaved] = useState(false),
    [switchTo, setSwitchTo] = useState(null),
    [accepted, setAccepted] = useState(false),
    [reset, setReset] = useState(false),
    [resetCapital, setResetCapital] = useState(100),
    [restore, setRestore] = useState(false),
    [resetQuote,setResetQuote] = useState(null),
    [confirmCapitalBase, setConfirmCapitalBase] = useState(false),
    [capitalAvailable,setCapitalAvailable]=useState(null);
  useEffect(() => {
    if (['allocatedCapital','riskProfile','maxRiskPerTradePct','strategyEngineVersion'].every(key => r.data?.policy?.[key]!=null)) {
      const context=JSON.stringify([r.data.mode,r.data.revision,r.data.settlementAsset,r.data.policy]);
      if (loadedContext.current!==context) {
        setDraft(r.data.policy.strategyEngineVersion === '3.3'
          ? structuredClone(r.data.policy) : applyStrategyPreset(r.data.policy,r.data.strategyDefaults));
        setAsset(r.data.settlementAsset);
        loadedContext.current=context;
      }
      setCapitalAvailable(r.data.capitalAvailability || null);
    }
  }, [r.data]);
  useEffect(() => {
    if (r.data?.mode!=='LIVE' || draft?.allocatedCapital==null) return;
    let canceled=false;
    const timer=setTimeout(async()=>{
      try {
        const config=await api.get('/config');
        if (!canceled) setCapitalAvailable(config.mode==='LIVE' && config.capitalAvailability?.settlementAsset===asset ? config.capitalAvailability : null);
      } catch (failure) { if (!canceled) { setCapitalAvailable(null);setError(failure); } }
    },400);
    return ()=>{canceled=true;clearTimeout(timer);};
  },[draft?.allocatedCapital,asset,r.data?.mode]);
  if (r.loading && !r.data) return <LoadingState />;
  if (r.error || !['allocatedCapital','riskProfile','maxRiskPerTradePct','strategyEngineVersion'].every(key =>
      r.data?.policy?.[key]!=null))
    return <>
      <PageHeader title="Configuración" description="Configuración pendiente de verificación" />
      {r.error && <ErrorState error={r.error} retry={r.reload} />}
      <Card title="Capital"><p>Capital asignado: —</p><p>Máximo asignable: Verificando…</p></Card>
      <Card title="Riesgo"><p>Perfil: —</p></Card>
    </>;
  if (!draft) return null;
  if (draft.strategyEngineVersion !== '3.3') return <>
    <PageHeader title="Configuración" description="Strategy 3.3 — EXPERIMENTAL LIVE" />
    <Card title="Actualización del backend"><p>Cargá el backend actualizado para configurar Strategy 3.3.</p></Card>
  </>;
  const c = r.data,
    strategicDefaults = c.factoryPolicy,
    disabled = c.configurationAccess?.editable === false,
    set = (key, value) => {
      setDraft((p) => ({ ...p, [key]: value }));
      setSaved(false);
    },
    field = (key) => (
      <PolicyField
        key={key}
        name={key}
        value={draft[key]}
        set={(v) => set(key, v)}
        defaults={strategicDefaults[key]}
        meta={futuresFields[key]}
        limits={key==='allocatedCapital' && c.mode==='LIVE' && capitalAvailable?.settlementAsset===asset
          ? {...c.policyLimits?.[key],max:capitalAvailable.maxAssignableCapital} : c.policyLimits?.[key]}
        values={draft}
        disabled={disabled}
      />
    );
  async function loadMaximumCapital() {
    setBusy(true);setError(null);
    try {
      const config=await api.get('/config'),available=config.capitalAvailability;
      if (config.mode!=='LIVE' || config.state!=='STOPPED' || config.configurationAccess?.editable===false ||
          available?.settlementAsset!==asset || !(available.maxAssignableCapital>0))
        throw Object.assign(Error(config.capitalAvailabilityError?.message || 'No se confirmó un máximo utilizable. Actualizá la cuenta antes de guardar.'),{code:config.capitalAvailabilityError?.code || 'LIVE_ACCOUNT_UNAVAILABLE'});
      setCapitalAvailable(available);set('allocatedCapital',available.maxAssignableCapital);
    } catch(e){setError(e);}finally{setBusy(false);}
  }
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const patch = Object.fromEntries(
        Object.entries(draft).filter(
          ([k, v]) => JSON.stringify(v) !== JSON.stringify(c.policy[k]),
        ),
      );
      await api.put("/config", {
        revision: c.revision,
        settlementAsset: asset,
        policy: patch,
      });
      setConfirmCapitalBase(false);
      await r.reload();
      await refresh();
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  async function prepareInitialReset() {
    setBusy(true);setError(null);
    try {
      const quote=await api.get('/config');
      if (quote.resetInitialBalanceSupported!==true || !quote.capitalBaseAccess?.eligible || quote.capitalAvailability?.settlementAsset!==asset || !(quote.capitalAvailability?.maxAssignableCapital>0))
        throw Object.assign(Error(quote.capitalBaseAccess?.reason || 'Actualizá el saldo Binance y verificá las condiciones del reset.'),{code:quote.capitalBaseAccess?.reasonCode || 'LIVE_RECONCILIATION_REQUIRED'});
      setResetQuote(quote);setResetCapital(Math.min(Number(draft.allocatedCapital)||quote.capitalAvailability.maxAssignableCapital,quote.capitalAvailability.maxAssignableCapital));setConfirmCapitalBase(true);
    }catch(e){setError(e);}finally{setBusy(false);}
  }
  async function resetInitialBalance() {
    setBusy(true);setError(null);
    try {
      await api.put('/config',{revision:resetQuote.revision,settlementAsset:asset,policy:{allocatedCapital:Number(resetCapital)},resetInitialBalance:true,confirmResetInitialBalance:true});
      setConfirmCapitalBase(false);await r.reload();await refresh();setSaved(true);
    }catch(e){setError(e);}finally{setBusy(false);}
  }
  async function changeMode() {
    setBusy(true);
    try {
      await api.put("/config", {
        mode: switchTo,
        confirmLive: switchTo === "LIVE" && accepted,
        revision: c.revision,
      });
      setSwitchTo(null);
      await r.reload();
      await refresh();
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
        description="Capital, límites y comportamiento de Futuros. Los cambios requieren el motor detenido."
      />
      {disabled && c.state!=='PAUSED' && <Alert>{c.configurationAccess.reason}</Alert>}
      <Card title="General">
        <Environment
          mode={c.mode}
          disabled={disabled}
          onChange={(m) => {
            if (m !== c.mode) {
              setSwitchTo(m);
              setAccepted(false);
            }
          }}
        />
        <div className="form-grid">
          <FormField
            label="Moneda de liquidación"
            description="Moneda del capital y resultados de Futuros. El cambio requiere no tener posiciones propias abiertas."
          >
            <select
              disabled={
                disabled || c.configurationAccess?.canChangeSettlement === false
              }
              value={asset}
              onChange={(e) => setAsset(e.target.value)}
            >
              <option>USDT</option>
              <option>USDC</option>
            </select>
          </FormField>
          <FormField
            label="Reinversión de beneficios"
            description="Determina si los beneficios realizados amplían el capital operativo autorizado."
            unit="opción"
            defaultValue="Automática"
            effect="La reinversión automática amplía el capital operativo con beneficios realizados."
          >
            <select
              value={draft.reinvestmentMode || (draft.autoCompound===false ? 'OFF' : 'AUTOMATIC')}
              disabled={disabled}
              onChange={(e) => set("reinvestmentMode", e.target.value)}
            >
              {["OFF", "MANUAL", "AUTOMATIC"].map((o) => (
                <option key={o} value={o}>
                  {optionLabels[o]}
                </option>
              ))}
            </select>
          </FormField>
        </div>
      </Card>
      <Card title="Capital">
        <div className="form-grid">
          {field("allocatedCapital")}
          <div className="configuration-note">
            <h3>
              {c.mode === "PAPER" ? "Fondos simulados" : "Autorización propia"}
            </h3>
            <p>
              {c.mode === "PAPER"
                ? "La primera asignación establece el saldo inicial simulado. Cambiar el capital asignado conserva el rendimiento."
                : "Guardar capital o perfil conserva el saldo inicial, el resultado y las estadísticas. STOP y PLAY pausan y reanudan la misma medición."}
            </p>
          </div>
        </div>
        {c.mode==='LIVE' && <div className="capital-availability">
          <div>
            <p>Máximo asignable: <strong>{capitalAvailable?.settlementAsset===asset ? money(capitalAvailable.maxAssignableCapital,asset) : 'Verificando…'}</strong></p>
            {capitalAvailable?.settlementAsset===asset && <small>Disponible Binance: {num(capitalAvailable.accountAvailable,8,8)} {asset}. El máximo incluye el capital reservado por posiciones propias y se redondea hacia abajo.</small>}
            {c.capitalAvailabilityError && <small>{c.capitalAvailabilityError.message} ({c.capitalAvailabilityError.code})</small>}
          </div>
          <Button variant="ghost" disabled={disabled || busy || capitalAvailable?.settlementAsset!==asset || !(capitalAvailable?.maxAssignableCapital>0)} onClick={loadMaximumCapital}>Usar máximo disponible</Button>
        </div>}
        {c.mode==='LIVE' && <div className="configuration-note">
          <Button variant="stop" disabled={busy || c.resetInitialBalanceSupported!==true || !c.capitalBaseAccess?.eligible || asset!==c.settlementAsset} onClick={prepareInitialReset}>Resetear saldo inicial</Button>
          <p>Comienza una medición desde cero. Conserva el historial y los bloqueos de seguridad.</p>
          {c.capitalBaseAccess?.reason && <small>{c.capitalBaseAccess.reason}</small>}
        </div>}
      </Card>
      <Card title="Riesgo">
        <FormField
          label="Perfil de riesgo"
          description="Para guardar el perfil, usá STOP y esperá a que el motor esté Detenido; PAUSE no alcanza. Las posiciones abiertas conservan su policy de entrada: no se recalculan tamaño, leverage, SL/TP ni reglas de salida. El perfil nuevo se aplica a nuevas entradas y a los límites de exposición, contando las posiciones existentes."
          unit="perfil"
          defaultValue="Moderado"
        >
          <select
            disabled={disabled}
            aria-label="Perfil de riesgo"
            value={
              Object.entries(c.riskProfiles || {}).find(([key, values]) =>
                Object.entries(values).every(
                  ([k, v]) => Number(draft[k]) === v,
                ),
              )?.[0] || "CUSTOM"
            }
            onChange={(e) => {
              if (c.riskProfiles[e.target.value])
                setDraft({
                  ...draft,
                  ...c.riskProfiles[e.target.value],
                  riskProfile: e.target.value,
                });
              setSaved(false);
            }}
          >
            {Object.keys(c.riskProfiles || {}).map((key) => (
              <option key={key} value={key}>
                {c.riskProfileLabels[key]}
              </option>
            ))}
            <option value="CUSTOM">Personalizado</option>
          </select>
        </FormField>
        <div className="form-grid risk-fields">
          {[
            "maxRiskPerTradePct",
            "maxTotalOpenRiskPct",
            "maxOpenPositions",
            "maxLeverage",
          ].map(field)}
        </div>
        <AdvancedSection
          title="Límites adicionales"
          description="Pérdidas, concentración y correlación"
        >
          <div className="form-grid">
            {[
              "maxDailyLossPct",
              "maxWeeklyLossPct",
              "maxDrawdownPct",
              "maxDirectionalRiskPct",
              "maxStrategyRiskPct",
              "maxCorrelatedRiskPct",
              "maxSymbolRiskPct",
              "minimumEffectiveRiskFraction",
              "correlationThreshold",
              "liquidationSafetyMultiple",
            ].map(field)}
          </div>
        </AdvancedSection>
      </Card>
      <AdvancedSection
        title="Scanner"
        description="Universo de mercados y frecuencia de observación"
      >
        <div className="form-grid">
          {[
            "topN",
            "watchN",
            "minQuoteVolume",
            "maxSpreadPct",
            "maxFundingAbs",
            "scanMinutes",
            "watchMinResidenceMinutes",
            "symbolCooldownMinutes",
            "opportunityTtlMinutes",
          ].map(field)}
        </div>
        <div className="form-grid">
          {[
            [
              "whitelist",
              "Contratos permitidos",
              "Vacío permite todos los contratos que cumplan los filtros.",
            ],
            [
              "blacklist",
              "Contratos excluidos",
              "Contratos que nunca deben admitirse.",
            ],
          ].map(([key, label, help]) => (
            <FormField
              key={key}
              label={label}
              description={help}
              unit="símbolos separados por coma"
              defaultValue="Vacío"
              effect="La lista limita el universo; no genera nuevas operaciones."
            >
              <input
                aria-label={label}
                disabled={disabled}
                value={(draft[key] || []).join(", ")}
                placeholder="BTCUSDT, ETHUSDT"
                onChange={(e) =>
                  set(
                    key,
                    e.target.value
                      .split(",")
                      .map((v) => v.trim().toUpperCase())
                      .filter(Boolean),
                  )
                }
              />
            </FormField>
          ))}
        </div>
      </AdvancedSection>
      <Card
        title="Estrategias"
        description="Activá las estrategias y revisá sus parámetros."
      >
        <p>Strategy 3.3 — EXPERIMENTAL LIVE</p>
        <Button variant="ghost" disabled={disabled || busy || !c.strategyDefaults}
          onClick={() => { setDraft(p => applyStrategyPreset(p,c.strategyDefaults)); setSaved(false); }}>
          Restablecer parámetros estratégicos
        </Button>
        <p>Guardá los cambios para aplicar la configuración. Las posiciones abiertas conservan sus parámetros de entrada.</p>
        <div className="strategy-list">
          {Object.entries(draft.strategyPolicies).map(([name, policy]) => (
            <AdvancedSection
              title={strategyNames[name]}
              description={policy.enabled ? "Habilitada" : "Desactivada"}
              key={name}
            >
              {[
                ["Entrada y setup", key => !managementKeys.has(key) && !key.startsWith("confirmation")],
                ["Confirmación", key => key.startsWith("confirmation")],
                ["Stop y target", key => ["stopAtrBuffer", "targetR", "exitMode", "safetyTargetR"].includes(key)],
                ["Gestión de posición", key => managementKeys.has(key) && !["stopAtrBuffer", "targetR", "exitMode", "safetyTargetR"].includes(key)],
              ].map(([section, include]) => <section key={section}><h3>{section}</h3><div className="form-grid">
                {Object.entries(policy)
                  .filter(([key]) => include(key))
                  .sort(([, a], [, b]) => Number(typeof b === "boolean") - Number(typeof a === "boolean"))
                  .map(([key, value]) => (
                    <PolicyField
                      key={key}
                      name={key}
                      value={value}
                      set={(v) =>
                        set("strategyPolicies", {
                          ...draft.strategyPolicies,
                          [name]: { ...policy, [key]: v },
                        })
                      }
                      defaults={strategicDefaults.strategyPolicies[name][key]}
                      meta={strategyField(key, value)}
                      limits={{...c.strategyLimits?.[key],...(name==="MEAN_REVERSION"?c.strategyRsiLimits?.[key]:{}),...(policy.exitMode==="PARTIAL_RUNNER"?c.strategyRunnerLimits?.[key]:{})}}
                      values={policy}
                      disabled={disabled}
                      options={
                        typeof value === "string"
                          ? key === "confirmationMode"
                            ? name === "TREND_PULLBACK"
                              ? ["PERSISTENCE", "CANDLE_CLOSE", "STRUCTURAL"]
                              : ["PERSISTENCE", "CANDLE_CLOSE"]
                            : key === "exitMode"
                              ? name === "MEAN_REVERSION"
                                ? ["HARD_TARGET"]
                                : ["HARD_TARGET", "PARTIAL_RUNNER"]
                              : ["SWING", "ATR", "R_BASED"]
                          : undefined
                      }
                    />
                  ))}
              </div></section>)}
            </AdvancedSection>
          ))}
        </div>
      </Card>
<AdvancedSection
        title="Evaluación y aprendizaje"
        description="Calidad mínima y evidencia histórica"
      >
        <div className="form-grid">
          {[
            "minScore",
            "minimumSampleSize",
            "learningWindowTrades",
            "learningHalfLifeDays",
            "regimeMinSeparationAtr",
            "regimeMinEfficiency",
            ...(draft.strategyEngineVersion === '3.3' ? ['regimeMinTimeframeEfficiency'] : []),
            "dynamicScoreEnabled",
            "useRelativeAtr",
            "learningConfidenceAware",
          ].map(field)}
        </div>
        {(draft.strategyEngineVersion === c.factoryPolicy.strategyEngineVersion ? c.factoryPolicy.scoreWeights : c.policy.scoreWeights) && <p>Pesos de calidad: {Object.entries(draft.strategyEngineVersion === c.factoryPolicy.strategyEngineVersion ? c.factoryPolicy.scoreWeights : c.policy.scoreWeights).map(([name,weight]) => `${name} ${weight}`).join(" · ")}. Total 100.</p>}
      </AdvancedSection>
      <AdvancedSection
        title={c.mode === "PAPER" ? "Simulación PAPER" : "Conexión LIVE"}
        description={
          c.mode === "PAPER"
            ? "Costos de ejecución ficticios"
            : "Permisos y comisiones reales"
        }
      >
        {c.mode === "PAPER" ? (
          <div className="form-grid">
            {[
              "paperFeePct",
              "paperSlippagePct",
              "paperAdaptiveSlippageMaxPct",
            ].map(field)}
          </div>
        ) : (
          <>
            <p>
              La conexión Binance se utiliza para Futures LIVE. No se necesitan permisos de retiro.
            </p>
            <div className="form-grid">{field("liveFeeEstimatePct")}</div>
            <Button variant="ghost" onClick={connections}>
              Ver conexiones
            </Button>
            {!c.liveAvailable && (
              <Alert>
                El servidor tiene deshabilitado el inicio LIVE de Futuros.
              </Alert>
            )}
          </>
        )}
      </AdvancedSection>
      {error && !confirmCapitalBase && <ErrorState error={error} />}{" "}
      {saved && <Saved>Configuración Futuros guardada.</Saved>}
      <div className="save-bar">
        <span>Guardar no inicia el motor.</span>
        <Button
          variant="primary"
          disabled={disabled}
          loading={busy}
          onClick={save}
        >
          Guardar cambios
        </Button>
      </div>
      {confirmCapitalBase && <ConfirmModal title="Resetear saldo inicial" close={()=>!busy && setConfirmCapitalBase(false)}
        loading={busy} disabled={busy || !(Number(resetCapital)>0) || Number(resetCapital)>resetQuote?.capitalAvailability?.maxAssignableCapital} onConfirm={resetInitialBalance} confirmLabel="Comenzar desde este saldo">
        <p>Resultado, costos, estadísticas y contadores de esta medición comenzarán desde cero. El historial y los bloqueos financieros se conservan.</p>
        <p>Disponible Binance: {money(resetQuote?.capitalAvailability?.accountAvailable,asset)} · Máximo asignable: {money(resetQuote?.capitalAvailability?.maxAssignableCapital,asset)}</p>
        <FormField label="Capital inicial"><NumericInput aria-label="Capital inicial" value={resetCapital} min={0.01}
          max={resetQuote?.capitalAvailability?.maxAssignableCapital} disabled={busy} onValueChange={setResetCapital} /></FormField>
        {error && <ErrorState error={error} />}
      </ConfirmModal>}
      <AdvancedSection
        title="Restaurar referencias"
        description="Restablece parametros sin borrar capital ni historia"
      >
        <p>
          Se conservaran fondos, credenciales, historial y la configuracion del
          otro entorno.
        </p>
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={() => setRestore(true)}
        >
          Restaurar defaults Futuros
        </Button>
      </AdvancedSection>
      {restore && (
        <ConfirmModal
          title="Restaurar configuracion Futuros"
          close={() => setRestore(false)}
          loading={busy}
          confirmLabel="Restaurar parametros"
          onConfirm={async () => {
            setBusy(true);
            try {
              await api.post("/config/restore-defaults", {
                mode: c.mode,
                revision: c.revision,
                confirmation: "RESTORE DEFAULTS",
              });
              setRestore(false);
              await r.reload();
              await refresh();
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p>
            Los valores volveran a sus referencias operativas. El capital
            autorizado y los datos financieros se conservan.
          </p>
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
      {c.mode === "PAPER" && (
        <AdvancedSection
          title="Administrar simulación"
          description="Acción limitada a la simulación PAPER"
        >
          <p>
            Reiniciar elimina la historia simulada de Futuros y crea otro
            capital inicial. LIVE no se modifica.
          </p>
          <Button
            variant="danger ghost"
            disabled={disabled}
            onClick={() => setReset(true)}
          >
            Reiniciar PAPER Futuros
          </Button>
        </AdvancedSection>
      )}
      {switchTo && (
        <ConfirmModal
          title={"Cambiar Futuros a " + switchTo}
          close={() => setSwitchTo(null)}
          confirmLabel="Cambiar entorno"
          onConfirm={changeMode}
          loading={busy}
          disabled={switchTo === "LIVE" && !accepted}
        >
          <p>
            Cada entorno conserva su configuración y capital. Esta acción no
            inicia operaciones.
          </p>
          {switchTo === "LIVE" && (
            <label className="check-field">
              <input
                type="checkbox"
                checked={accepted}
                onChange={(e) => setAccepted(e.target.checked)}
              />
              Entiendo que LIVE utilizará fondos reales cuando lo inicie.
            </label>
          )}
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
      {reset && (
        <ConfirmModal
          title="Reiniciar PAPER Futuros"
          close={() => setReset(false)}
          confirmLabel="Eliminar simulación Futuros"
          loading={busy}
          onConfirm={async () => {
            setBusy(true);
            try {
              await api.post("/paper/reset", {
                confirmation: "RESET PAPER",
                capital: Number(resetCapital),
                settlementAsset: asset,
                discardOpenPositions: true,
              });
              setReset(false);
              await r.reload();
              await refresh();
            } catch (e) {
              setError(e);
            } finally {
              setBusy(false);
            }
          }}
        >
          <p>
            Se eliminarán los datos PAPER de Futuros. Esta acción no afecta fondos reales.
          </p>
          <FormField label="Nuevo capital simulado" range={limitsText(inputLimits(c.policyLimits?.allocatedCapital),asset)}>
            <NumericInput
              value={resetCapital}
              min={inputLimits(c.policyLimits?.allocatedCapital).min}
              minExclusive={inputLimits(c.policyLimits?.allocatedCapital).minExclusive}
              onValueChange={setResetCapital}
            />
          </FormField>
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
    </>
  );
}
