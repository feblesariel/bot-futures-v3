import React, { useEffect, useState } from "react";
import { api } from "../api";
import { useApiResource, useProduct } from "../product-context";
import { futuresFields, fxFields, strategyField } from "../settings-schema";
import { num, bps, elapsed } from "../format";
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
}) {
  if (!meta) return null;
  const scale = meta.scale || 1,
    current =
      typeof value === "number" ? Number((value * scale).toFixed(4)) : value,
    def = typeof defaults === "number" ? defaults * scale : defaults;
  const range =
    limits?.max != null
      ? (limits.min ?? limits.exclusiveMinimum ?? 0) +
        " a " +
        limits.max +
        " " +
        meta.unit
      : meta.range;
  return (
    <FormField
      label={meta.label}
      description={meta.description}
      unit={meta.unit}
      defaultValue={shown(def, meta)}
      range={range}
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
            min={limits?.min ?? limits?.exclusiveMinimum}
            max={limits?.max}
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
  const r = useApiResource("/config"),
    { refresh } = useProduct(),
    [draft, setDraft] = useState(null),
    [asset, setAsset] = useState("USDT"),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null),
    [saved, setSaved] = useState(false),
    [switchTo, setSwitchTo] = useState(null),
    [accepted, setAccepted] = useState(false),
    [reset, setReset] = useState(false),
    [resetCapital, setResetCapital] = useState(100),
    [restore, setRestore] = useState(false);
  useEffect(() => {
    if (r.data) {
      setDraft(structuredClone(r.data.policy));
      setAsset(r.data.settlementAsset);
    }
  }, [r.data]);
  if (r.loading && !r.data) return <LoadingState />;
  if (r.error && !r.data)
    return <ErrorState error={r.error} retry={r.reload} />;
  if (!draft) return null;
  const c = r.data,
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
        defaults={c.factoryPolicy[key]}
        meta={futuresFields[key]}
        limits={c.policyLimits?.[key]}
        disabled={disabled}
      />
    );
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
      await r.reload();
      await refresh();
      setSaved(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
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
        title="Configuración Futuros"
        description="Capital, límites y comportamiento de Futuros. Sus cambios requieren el área detenida."
      />
      {disabled && <Alert>{c.configurationAccess.reason}</Alert>}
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
            range="Desactivada, manual o automática"
            effect="La reinversión automática amplía el capital operativo con beneficios realizados."
          >
            <select
              value={draft.reinvestmentMode || "AUTOMATIC"}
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
                ? "La primera asignación crea una cuenta simulada. Una vez iniciada, cambiar su capital requiere reiniciar únicamente PAPER Futuros."
                : "Futuros utiliza únicamente capital autorizado y verifica saldo Futures disponible antes de iniciar."}
            </p>
          </div>
        </div>
      </Card>
      <Card title="Riesgo">
        <FormField
          label="Perfil de riesgo"
          description="Aplica los límites de un perfil operativo existente. Revisá los valores antes de guardar."
          unit="perfil"
          defaultValue="Moderado"
          range="Conservador, moderado, agresivo o personalizado"
          effect="Cambiarlo actualiza los límites de riesgo del perfil elegido."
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
              range="Símbolos Binance Futures"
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
        description="Activá las estrategias que Futuros puede utilizar y revisá sus controles."
      >
        <div className="strategy-list">
          {Object.entries(draft.strategyPolicies).map(([name, policy]) => (
            <AdvancedSection
              title={strategyNames[name]}
              description={policy.enabled ? "Habilitada" : "Desactivada"}
              key={name}
            >
              <div className="form-grid">
                {Object.entries(policy)
                  .filter(([key]) => !managementKeys.has(key))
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
                      defaults={c.factoryPolicy.strategyPolicies[name][key]}
                      meta={strategyField(key, value)}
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
              </div>
            </AdvancedSection>
          ))}
        </div>
      </Card>
      <Card
        title="Gestión de posiciones"
        description="Límites de pérdida, objetivos y administración de cada estrategia."
      >
        <div className="strategy-list">
          {Object.entries(draft.strategyPolicies).map(([name, policy]) => (
            <AdvancedSection key={name} title={strategyNames[name]}>
              <div className="form-grid">
                {Object.entries(policy)
                  .filter(([key]) => managementKeys.has(key))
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
                      defaults={c.factoryPolicy.strategyPolicies[name][key]}
                      meta={strategyField(key, value)}
                      disabled={disabled}
                      options={
                        typeof value === "string"
                          ? key === "exitMode"
                            ? name === "MEAN_REVERSION"
                              ? ["HARD_TARGET"]
                              : ["HARD_TARGET", "PARTIAL_RUNNER"]
                            : ["SWING", "ATR", "R_BASED"]
                          : undefined
                      }
                    />
                  ))}
              </div>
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
            "dynamicScoreEnabled",
            "useRelativeAtr",
            "learningConfidenceAware",
          ].map(field)}
        </div>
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
              La conexión Binance se comparte con FX; los fondos y las
              autorizaciones permanecen separados. No se necesitan permisos de
              retiro.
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
      {error && <ErrorState error={error} />}{" "}
      {saved && <Saved>Configuración Futuros guardada.</Saved>}
      <div className="save-bar">
        <span>Los cambios no inician Futuros.</span>
        <Button
          variant="primary"
          disabled={disabled}
          loading={busy}
          onClick={save}
        >
          Guardar Futuros
        </Button>
      </div>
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
          description="Acción limitada a PAPER Futuros"
        >
          <p>
            Reiniciar elimina la historia simulada de Futuros y crea otro
            capital inicial. FX y LIVE no se modifican.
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
            Se eliminarán los datos PAPER de Futuros. Esta acción no afecta FX
            ni fondos reales.
          </p>
          <FormField label="Nuevo capital simulado">
            <NumericInput
              value={resetCapital}
              min="1"
              onValueChange={setResetCapital}
            />
          </FormField>
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
    </>
  );
}
export function FxSettings({ connections }) {
  const r = useApiResource("/fx/config"),
    { data, refresh } = useProduct(),
    [draft, setDraft] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null),
    [saved, setSaved] = useState(false),
    [switchTo, setSwitchTo] = useState(null),
    [accepted, setAccepted] = useState(false),
    [reset, setReset] = useState(false);
  useEffect(() => {
    if (r.data) setDraft(structuredClone(r.data.policy));
  }, [r.data]);
  if (r.loading && !r.data) return <LoadingState />;
  if (r.error && !r.data)
    return <ErrorState error={r.error} retry={r.reload} />;
  if (!draft) return null;
  const c = r.data,
    disabled = !data.fx.control?.canConfigure,
    set = (key, v) => {
      setDraft((p) => ({ ...p, [key]: v }));
      setSaved(false);
    },
    field = (key) => (
      <PolicyField
        key={key}
        name={key}
        value={draft[key]}
        set={(v) => set(key, v)}
        defaults={c.defaults[key]}
        meta={fxFields[key]}
        disabled={disabled}
      />
    );
  async function save() {
    setBusy(true);
    setError(null);
    try {
      const patch = Object.fromEntries(
        Object.entries(draft).filter(
          ([k, v]) => JSON.stringify(v) !== JSON.stringify(c.policy[k]),
        ),
      );
      if (data.fx.bootstrapState === "UNFUNDED") {
        patch.fundingAmount = Number(draft.fundingAmount);
        patch.fundingAsset = draft.fundingAsset;
      }
      await api.put("/fx/config", {
        expectedMode: c.mode,
        revision: c.revision,
        policy: patch,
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
        title="Configuración FX"
        description="Capital, inventario y seguridad del arbitraje Spot. Los cambios requieren FX detenido."
      />
      {disabled && (
        <Alert>
          Detené FX y resolvé cualquier ejecución pendiente antes de modificar
          su configuración.
        </Alert>
      )}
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
        <label className="check-field">
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={disabled}
            onChange={(e) => set("enabled", e.target.checked)}
          />
          Permitir el inicio autónomo de FX
        </label>
      </Card>
      <Card
        title="Capital inicial"
        description="También podés elegirlo al pulsar PLAY FX."
      >
        <div className="capital-input-row">
          <FormField
            label="Capital"
            description="Cantidad de la moneda inicial autorizada a FX. Se convierte internamente a equivalente USDT."
            unit="moneda seleccionada"
            defaultValue="100 USDT"
            range="Positivo y hasta el equivalente de 1.000.000 USDT"
            effect="Aumentarlo amplía la autorización inicial; no incorpora automáticamente fondos personales."
          >
            <input
              type="number"
              aria-label="Capital FX"
              value={draft.fundingAmount}
              min="0.01"
              step="any"
              disabled={disabled || data.fx.bootstrapState !== "UNFUNDED"}
              onChange={(e) => set("fundingAmount", e.target.value)}
            />
          </FormField>
          <FormField label="Moneda">
            <select
              value={draft.fundingAsset}
              disabled={disabled || data.fx.bootstrapState !== "UNFUNDED"}
              onChange={(e) => set("fundingAsset", e.target.value)}
            >
              {["USDT", "USDC", "ARS"].map((a) => (
                <option key={a}>{a}</option>
              ))}
            </select>
          </FormField>
        </div>
        <p className="hint">
          FX busca mantener aproximadamente un tercio en ARS, USDT y USDC. Son
          pesos operativos, no una distribución económicamente óptima.
        </p>
      </Card>
      <AdvancedSection
        title="Inventario"
        description="Objetivos y bandas de protección"
      >
        <div className="form-grid">
          {["ARS", "USDT", "USDC"].map((a) => (
            <FormField
              key={a}
              label={"Objetivo " + a}
              description={
                a === "USDC"
                  ? "El remanente completa el 100 % automáticamente."
                  : "Porcentaje objetivo del patrimonio FX equivalente USDT."
              }
              unit="%"
              defaultValue="33,33 %"
              range="Mayor que 0 y menor que 100; suma 100"
              effect="Aumentarlo asigna más patrimonio objetivo a esta moneda."
            >
              <div className="input-unit">
                <NumericInput
                  aria-label={"Objetivo " + a}
                  value={Number((draft.inventoryTargets[a] * 100).toFixed(2))}
                  readOnly={a === "USDC"}
                  disabled={disabled}
                  precision={2}
                  onValueChange={(next) => {
                    const targets = {
                      ...draft.inventoryTargets,
                      [a]: Number(next) / 100,
                    };
                    targets.USDC = 1 - targets.ARS - targets.USDT;
                    set("inventoryTargets", targets);
                  }}
                />
                <span>%</span>
              </div>
            </FormField>
          ))}
        </div>
        <div className="form-grid">{["softBand", "hardBand"].map(field)}</div>
      </AdvancedSection>
      <AdvancedSection
        title="Oportunidades"
        description="Edge neto, capital y universo de rutas"
      >
        <div className="form-grid">
          {[
            "minNetEdgeBps",
            "executionBufferBps",
            "minimumExpectedProfit",
            "maxCycleNotional",
            "maxCapitalPctPerCycle",
            "maxRouteLegs",
            "autoDiscoverBridges",
            "maxBridgeAssets",
            "minBridgeVolumeUSDT",
          ].map(field)}
        </div>
        <FormField
          label="Activos puente permitidos"
          description="Sólo se utilizan si existen los mercados activos y líquidos necesarios. No forman parte del inventario objetivo."
          unit="símbolos separados por coma"
          defaultValue="BTC, ETH, SOL"
          range="Hasta 8 activos"
          effect="Agregar activos amplía rutas posibles, sin autorizar trading direccional."
        >
          <input
            value={draft.allowedBridgeAssets.join(", ")}
            disabled={disabled}
            onChange={(e) =>
              set(
                "allowedBridgeAssets",
                e.target.value
                  .split(",")
                  .map((v) => v.trim().toUpperCase())
                  .filter(Boolean),
              )
            }
          />
        </FormField>
        <p className="info-caption">
          V1 utiliza un solo ciclo simultáneo para proteger reservas e
          idempotencia.
        </p>
      </AdvancedSection>
      <AdvancedSection
        title="Ejecución y preparación"
        description="Precio protegido, frescura y costo del inventario inicial"
        open={
          new URLSearchParams(window.location.search).get("section") ===
          "execution"
        }
      >
        <div className="form-grid">
          {[
            "maxBootstrapCostBps",
            "maxSlippageBps",
            "maxBookAgeMs",
            "maxCycleAgeMs",
            "maxLegExecutionMs",
            "maxDailyLossUSDT",
            "maxRecoveryCostBps",
            "maxRecoveryNotional",
          ].map(field)}
        </div>
        <p className="info-caption">
          La preparación inicial y el rebalanceo usan límites distintos. Sus
          defaults permanecen en 40 bps; no se relajan automáticamente.
        </p>
      </AdvancedSection>
      <AdvancedSection
        title="Rebalanceo"
        description="Conversión automática de excedentes y déficits"
      >
        <div className="form-grid">
          {["maxRebalanceCostBps", "rebalanceCooldownMs"].map(field)}
        </div>
      </AdvancedSection>
      {c.mode === "PAPER" ? (
        <AdvancedSection
          title="PAPER"
          description="Costos y latencia simulados"
        >
          <div className="form-grid">
            {["paperFeeBps", "paperLatencyMs", "paperAdverseSlippageBps"].map(
              field,
            )}
          </div>
        </AdvancedSection>
      ) : (
        <AdvancedSection
          title="LIVE"
          description="Cuenta privada, ownership y conciliación"
        >
          <p>
            LIVE verifica permisos Spot, saldo libre de la moneda elegida y
            comisiones de cuenta. Sólo utiliza inventario propio; no requiere
            permisos de retiro.
          </p>
          <div className="form-grid">{field("mismatchToleranceUSDT")}</div>
          <Button variant="ghost" onClick={connections}>
            Ver conexiones
          </Button>
          {!c.liveAvailable && (
            <Alert>El servidor tiene deshabilitado el inicio FX LIVE.</Alert>
          )}
        </AdvancedSection>
      )}
      <AdvancedSection
        title="Registro de oportunidades"
        description="Persistencia acotada de cambios materiales"
      >
        <div className="form-grid">
          {[
            "opportunityMaterialBps",
            "opportunityMinIntervalMs",
            "opportunityCooldownMs",
          ].map(field)}
        </div>
      </AdvancedSection>
      {error && <ErrorState error={error} />}{" "}
      {saved && <Saved>Configuración FX guardada.</Saved>}
      <div className="save-bar">
        <span>Guardar no asigna fondos ni inicia FX.</span>
        <Button
          variant="primary"
          loading={busy}
          disabled={disabled}
          onClick={save}
        >
          Guardar FX
        </Button>
      </div>
      {c.mode === "PAPER" && (
        <AdvancedSection
          title="Administrar simulación"
          description="Acción limitada a FX PAPER"
        >
          <p>
            Elimina únicamente datos e inventario ficticios FX para probar otro
            capital inicial. Futuros y LIVE permanecen separados.
          </p>
          <Button
            variant="danger ghost"
            disabled={disabled}
            onClick={() => setReset(true)}
          >
            Reiniciar FX PAPER
          </Button>
        </AdvancedSection>
      )}
      {switchTo && (
        <ConfirmModal
          title={"Cambiar FX a " + switchTo}
          close={() => setSwitchTo(null)}
          confirmLabel="Cambiar entorno"
          loading={busy}
          disabled={switchTo === "LIVE" && !accepted}
          onConfirm={async () => {
            setBusy(true);
            try {
              await api.put("/fx/config", {
                expectedMode: c.mode,
                mode: switchTo,
                confirmLive: switchTo === "LIVE" && accepted,
              });
              setSwitchTo(null);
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
            Las configuraciones y fondos de cada entorno permanecen separados.
            Cambiar de entorno no inicia FX.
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
          title="Reiniciar FX PAPER"
          close={() => setReset(false)}
          confirmLabel="Eliminar simulación FX"
          loading={busy}
          onConfirm={async () => {
            setBusy(true);
            try {
              await api.post("/fx/paper/reset", {
                expectedMode: "PAPER",
                confirmation: "RESET FX PAPER",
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
            Se eliminarán los ciclos, inventario e historia simulada de FX.
            Ningún dato Futuros o LIVE se modifica.
          </p>
          {error && <ErrorState error={error} />}
        </ConfirmModal>
      )}
    </>
  );
}
