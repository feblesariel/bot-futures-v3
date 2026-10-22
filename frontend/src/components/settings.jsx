import {inputLimits,limitsText} from '../input-limits.mjs';
import React, { useEffect, useId, useRef, useState } from "react";
import { api } from "../api";
import { useApiResource, useTrading } from "../trading-context";
import { futuresFields, strategyField, strategyEntries, strategySections, strategyValuePatch, strategyExitDefaults, rootSections, generalFields, policyPatch } from "../settings-schema";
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
  ALL_ELIGIBLE: 'Todos los elegibles', TOP_N: 'Top N', MANUAL: 'Manual',
  OFF: "Desactivado",
  AUTOMATIC: "Reinversión automática",
  ISOLATED: "Aislado",
  CROSSED: "Cruzado",
};
const strategyNames = {
  MEAN_REVERSION: "Reversión a la media",
  TREND_PULLBACK: "Retroceso en tendencia",
  BREAKOUT: "Ruptura de rango",
};
const scannerGroups = [
  ['Alcance y WebSockets', ['activeScope', 'wsDistribution', 'watchN', 'topN', 'wsConnections']],
  ['Filtros de mercado', ['minQuoteVolume', 'maxSpreadPct', 'maxFundingAbs']],
  ['Funcionamiento del scanner', ['scanMinutes', 'watchMinResidenceMinutes', 'symbolCooldownMinutes', 'opportunityTtlMinutes']],
];
const scannerFieldCopy = {
  activeScope: {label:'Seguimiento activo', description:'Las posiciones siguen protegidas.'},
  wsDistribution: {label:'Distribución WebSocket', description:''},
  watchN: {label:'Contratos en seguimiento', description:'Los mejores N según el ranking.'},
  topN: {label:'Candidatos analizados', description:'Se analizan al menos N contratos.'},
  wsConnections: {label:'Conexiones WebSocket', description:'Cantidad solicitada; puede variar por seguridad.'},
  minQuoteVolume: {label:'Volumen mínimo', description:''},
  maxSpreadPct: {label:'Spread máximo', description:''},
  maxFundingAbs: {label:'Funding máximo absoluto', description:'Aplica a tasas positivas y negativas.'},
  scanMinutes: {label:'Intervalo de escaneo', description:'El motor aplica un mínimo de 1 min.'},
  watchMinResidenceMinutes: {label:'Permanencia mínima', description:''},
  symbolCooldownMinutes: {label:'Espera tras cierre', description:''},
  opportunityTtlMinutes: {label:'Vigencia de señal', description:'Se cuenta desde la detección.'},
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
  const controlId = useId();
  if (!meta) return null;
  const scale = meta.scale || 1,
    current =
      typeof value === "number" ? value * scale : value,
    def = typeof defaults === "number" ? defaults * scale : defaults;
  const bounds=inputLimits(limits,values,scale),range=limitsText(bounds,meta.unit);
  return (
    <FormField
      controlId={controlId}
      label={meta.label}
      description={meta.description}
      unit={meta.unit}
      defaultValue={shown(def, meta)}
      range={typeof value !== "boolean" && !options ? range : undefined}
      effect={meta.effect}
    >
      {name?.endsWith('.timeStopEnabled') ? (
        <select id={controlId} name={name} aria-label={meta.label} value={String(value)} disabled={disabled}
          onChange={e=>set(e.target.value==='true')}>
          <option value="true">Activado</option>
          <option value="false">Desactivado (sin límite de tiempo)</option>
        </select>
      ) : typeof value === "boolean" ? (
        <label className="switch-field">
          <input
            name={name}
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
          name={name}
          aria-label={meta.label}
          value={value}
          disabled={disabled}
          onChange={(e) => set(e.target.value)}
        >
          {options.map((o) => (
            <option key={o} value={o}>
              {name==='wsDistribution'&&o==='AUTOMATIC'?'Automática (recomendada)':optionLabels[o] || o}
            </option>
          ))}
        </select>
      ) : (
        <div className="input-unit">
          <NumericInput
            id={controlId}
            name={name}
            aria-label={meta.label}
            value={current ?? ""}
            disabled={disabled}
            min={bounds.min}
            max={bounds.max}
            minExclusive={bounds.minExclusive}
            maxExclusive={bounds.maxExclusive}
            integer={bounds.integer}
            precision={10}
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
export function StrategyParameters({name,policy,defaults={},limits={},rsiLimits={},disabled=false,onChange}) {
  return strategySections.map(([section,include])=>{
    const entries=strategyEntries(name,policy,include);
    if(!entries.length)return null;
    return <section className="strategy-parameter-section" key={section}>
    <h3>{section}</h3>
    {section.startsWith("Objetivos") && <p className="hint">BE requiere parcial confirmado. Trailing desactivado.</p>}
    <div className="form-grid">
      {entries.map(([key,value])=>{
        if(key==='maxHoldingMinutes'&&policy.timeStopEnabled===false)
          return <p key={key} className="hint">Sin límite de tiempo</p>;
        const meta=strategyField(key,value,name);
        return <PolicyField key={key} name={`strategyPolicies.${name}.${key}`} value={value}
          set={v=>onChange(key,v)} defaults={defaults[key]} meta={meta}
          limits={{...limits[key],...(policy.maxHoldingMinutes&&key==='minPullbackDurationSeconds'?{min:0}:{}),...(name==='MEAN_REVERSION'?rsiLimits[key]:{})}}
          values={policy} disabled={disabled||meta.readOnly}/>;
      })}
    </div>
  </section>;
  });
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
    [confirmStrategies, setConfirmStrategies] = useState(false),
    [switchTo, setSwitchTo] = useState(null),
    [accepted, setAccepted] = useState(false),
    [reset, setReset] = useState(false),
    [resetCapital, setResetCapital] = useState(100),
    [restore, setRestore] = useState(false),
    [resetQuote,setResetQuote] = useState(null),
    [confirmCapitalBase, setConfirmCapitalBase] = useState(false),
    [capitalAvailable,setCapitalAvailable]=useState(null);
  useEffect(() => {
    if (['allocatedCapital','riskProfile','maxRiskPerTradePct'].every(key => r.data?.policy?.[key]!=null)) {
      const context=JSON.stringify([r.data.mode,r.data.revision,r.data.settlementAsset,r.data.policy]);
      if (loadedContext.current!==context) {
        setDraft(structuredClone({...r.data.policy,...(r.data.strategyConfiguration?.values || {})}));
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
  if (r.error || !['allocatedCapital','riskProfile','maxRiskPerTradePct'].every(key =>
      r.data?.policy?.[key]!=null))
    return <>
      <PageHeader title="Configuración" description="Configuración pendiente de verificación" />
      {r.error && <ErrorState error={r.error} retry={r.reload} />}
      <Card title="Capital"><p>Capital asignado: —</p><p>Máximo asignable: Verificando…</p></Card>
      <Card title="Riesgo"><p>Perfil: —</p></Card>
    </>;
  if (!draft) return null;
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
        meta={scannerFieldCopy[key] ? {...futuresFields[key], ...scannerFieldCopy[key]} : futuresFields[key]}
        options={futuresFields[key]?.options}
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
  async function save(confirmed = false) {
    if(c.strategyConfiguration?.updateRequired && confirmed !== true){setConfirmStrategies(true);return;}
    setBusy(true);
    setError(null);
    try {
      const patch = policyPatch(draft, c.policy);
      await api.put("/config", {
        revision: c.revision,
        ...(c.strategyConfiguration?.updateRequired ? {updateStrategies:true,confirmation:'UPDATE STRATEGIES',mode:c.mode} : {settlementAsset:asset}),
        policy: patch,
      });
      setConfirmStrategies(false);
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
    setError(null);
    try {
      await api.put("/config", {
        mode: switchTo,
        confirmLive: switchTo === "LIVE" && accepted,
        revision: c.revision,
      });
      setSwitchTo(null);
      await r.reload();
      await refresh({afterCurrent:true});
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
              setError(null);
              setSwitchTo(m);
              setAccepted(false);
            }
          }}
        />
        <div className="form-grid">
          <FormField
            label={generalFields.settlementAsset.label}
            description={generalFields.settlementAsset.description}
          >
            <select
              name="settlementAsset"
              aria-label={generalFields.settlementAsset.label}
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
            label={generalFields.reinvestmentMode.label}
            description={generalFields.reinvestmentMode.description}
            unit="opción"
            defaultValue={optionLabels[strategicDefaults.reinvestmentMode]}
            effect="La reinversión automática amplía el capital operativo con beneficios realizados."
          >
            <select
              name="reinvestmentMode"
              aria-label={generalFields.reinvestmentMode.label}
              value={draft.reinvestmentMode || (draft.autoCompound===false ? 'OFF' : 'AUTOMATIC')}
              disabled={disabled}
              onChange={(e) => set("reinvestmentMode", e.target.value)}
            >
              {["OFF", "AUTOMATIC"].map((o) => (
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
          description="Para guardar el perfil, usá STOP y esperá a que el motor esté Detenido. Las posiciones abiertas conservan su policy de entrada: no se recalculan tamaño, leverage, SL/TP ni reglas de salida. El perfil nuevo se aplica a nuevas entradas y a los límites de exposición, contando las posiciones existentes."
          unit="perfil"
          defaultValue={c.riskProfileLabels?.[strategicDefaults.riskProfile]}
        >
          <select
            name="riskProfile"
            disabled={disabled}
            aria-label="Perfil de riesgo"
            value={Object.entries(c.riskProfiles || {}).find(([, values]) =>
              Object.entries(values).every(([k, v]) => Number(draft[k]) === v))?.[0] || "CUSTOM"}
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
          {rootSections.risk.map(field)}
        </div>
        <AdvancedSection
          title="Límites adicionales"
          description="Pérdidas, concentración y correlación"
        >
          <div className="form-grid">
            {rootSections.riskAdvanced.map(field)}
          </div>
        </AdvancedSection>
      </Card>
      <AdvancedSection
        title="Scanner"
        description="Seguimiento, filtros y frecuencia"
      >
        <div className="scanner-settings">
          {scannerGroups.map(([title,keys])=>(
            <section className="scanner-group" aria-label={title} key={title}>
              <h3>{title}</h3>
              <div className="form-grid scanner-grid">
                {keys.filter(key=>!(['topN','watchN'].includes(key)&&draft.activeScope!=='TOP_N')&&!(key==='wsConnections'&&draft.wsDistribution!=='MANUAL')).map(field)}
              </div>
            </section>
          ))}
          <section className="scanner-group" aria-label="Listas de contratos">
            <h3>Listas de contratos</h3>
            <div className="form-grid scanner-grid">
              {["whitelist", "blacklist"].map(key => (
                <FormField
                  key={key}
                  label={generalFields[key].label}
                  description={key==='whitelist' ? 'Vacío: todos los elegibles.' : undefined}
                >
                  <input
                    name={key}
                    aria-label={generalFields[key].label}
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
            <p className="scanner-note">Separá los símbolos con comas.</p>
          </section>
        </div>
      </AdvancedSection>
      <Card
        title="Estrategias"
        description="Activá las estrategias y revisá sus parámetros."
        className="strategy-settings-card"
      >
        <div className="configuration-note">
          <p>Perfil de salidas inicial para experimentar en PAPER. Las posiciones existentes conservan su configuración.</p>
          <Button variant="ghost" disabled={disabled || busy} onClick={()=>set('strategyPolicies',Object.fromEntries(
            Object.entries(draft.strategyPolicies).map(([name,policy])=>[name,strategyExitDefaults(policy,strategicDefaults.strategyPolicies[name])])
          ))}>Usar salidas predeterminadas</Button>
          <p>Carga solo las salidas en el borrador. Revisá los valores y usá Guardar cambios para aplicarlos a nuevas posiciones.</p>
        </div>
        <section className="strategy-margin" aria-labelledby="strategy-margin-title">
          <h3 id="strategy-margin-title">Gestión del margen</h3>
          <p className="strategy-margin-intro">Estos porcentajes distribuyen el margen; no fijan el riesgo de pérdida ni obligan a consumir capital.</p>
          <div className="form-grid">{[
            ['marginReservePct','Reserva libre prudencial',15,30,'Margen que se preserva para próximas oportunidades. En el último slot se libera la reserva futura, manteniendo un colchón operativo para costos.'],
            ['positionMarginTargetPct','Objetivo de margen por posición',20,35,'Asignación normal de margen. El último slot puede superarla si Risk, profundidad y capacidad real de la cuenta lo permiten. No obliga a consumir margen.'],
          ].map(([key,label,min,max,description])=><PolicyField key={key} name={key} value={draft[key]} set={v=>set(key,v)} defaults={c.factoryPolicy[key]} meta={{label,description,unit:'%'}} limits={{min,max}} disabled={disabled}/>)}</div>
        </section>
        <div className="strategy-list">
          {Object.entries(draft.strategyPolicies).map(([name, policy]) => (
            <AdvancedSection
              title={strategyNames[name]}
              description={policy.enabled ? "Habilitada" : "Desactivada"}
              key={name}
            >
              <StrategyParameters name={name} policy={policy} defaults={strategicDefaults.strategyPolicies[name]}
                limits={c.strategyLimits} rsiLimits={c.strategyRsiLimits} disabled={disabled}
                onChange={(key,value)=>set('strategyPolicies',{...draft.strategyPolicies,[name]:strategyValuePatch(policy,key,value)})}/>
            </AdvancedSection>
          ))}
        </div>
      </Card>
<AdvancedSection
        title="Evaluación y aprendizaje"
        description="Calidad mínima y evidencia histórica"
      >
        <div className="form-grid">
          {rootSections.learning.map(field)}
        </div>
        {c.factoryPolicy.scoreWeights && <p>Pesos de calidad: {Object.entries(c.factoryPolicy.scoreWeights).map(([name,weight]) => `${name} ${weight}`).join(" · ")}. Total 100.</p>}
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
            {rootSections.paper.map(field)}
          </div>
        ) : (
          <>
            <p>
              La conexión Binance se utiliza para Futures LIVE. No se necesitan permisos de retiro.
            </p>
            <div className="form-grid">{rootSections.live.map(field)}</div>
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
        <span>{Object.keys(policyPatch(draft,c.policy)).length ? 'Cambios pendientes de guardar. ' : ''}Guardar no inicia el motor.</span>
        <Button
          variant="primary"
          disabled={disabled}
          loading={busy}
          onClick={() => save()}
        >
          Guardar cambios
        </Button>
      </div>
      {confirmStrategies && <ConfirmModal title="Actualizar configuración estratégica" close={()=>!busy && setConfirmStrategies(false)}
        loading={busy} disabled={disabled || busy} confirmLabel="Guardar configuración vigente" onConfirm={()=>save(true)}>
        <p>Se guardarán los parámetros estratégicos mostrados. Risk, capital, contabilidad y snapshots de posiciones abiertas se conservan. Esta acción no inicia el motor ni una nueva medición.</p>
        <p>Guardá esta actualización separada de cambios de capital, Risk, entorno o moneda.</p>
        {error && <ErrorState error={error} />}
      </ConfirmModal>}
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
        description="Restablece parámetros sin borrar capital ni historia"
      >
        <p>
          Se conservarán fondos, credenciales, historial y la configuración del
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
          title="Restaurar configuración Futuros"
          close={() => setRestore(false)}
          loading={busy}
          confirmLabel="Restaurar parámetros"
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
            Los valores volverán a sus referencias operativas. El capital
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
          title={"Cambiar Futures a " + switchTo}
          close={() => {if(!busy){setSwitchTo(null);setError(null);}}}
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
