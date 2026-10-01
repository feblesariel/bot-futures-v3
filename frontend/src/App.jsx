import React, { useCallback, useEffect, useState, useRef } from "react";
import { api, isSessionFailure } from "./api";
import { scannerRows } from "./scanner-view";
import {
  money,
  nativeFeesText,
  commissionValue,
  pnlPresentation,
  signedMoney,
  price,
  percent,
  date,
  status,
  num,
  compactNumber,
  setMoneyAsset,
  quantity,
  formatR,
  formatDuration,
  formatConfidence,
} from "./format";
import { Card, MetricCard as Metric, EmptyState as Empty, Badge, DataTable as Table, LoadingState as SectionLoading, ErrorState as SectionError, Pagination as Pager, Button, Modal, Alert, FormField, AppShell, Sidebar, PageContainer, BadgeGroup, ButtonGroup } from './components/ui';
import PositionDetail, { ManagementBadges } from './components/position-detail';
import PerformanceCards from './components/performance-cards';
import EngineActivity from './components/engine-activity';
import CloseAllButton from './components/close-all';
import ContractLink from './components/contract-link';
import {pages,redirectResearch} from './navigation';
import CredentialStatus from './components/credential-status';
import StrategySettings from './components/strategy-settings';
import {availableCapitalView,capacityHelp} from './operation-ux';
import {CommissionDetail,commissionSummary} from './components/commissions';
import ActiveWatch from './components/active-watch';
import { PRODUCT_DISPLAY_NAME, engineDisplayName } from './product';
import Decisions, { EvaluationMetric, DecisionPosition } from './components/decisions';

const limits = [
  ['maxSymbolRiskPct', 'Riesgo por contrato (%)', 'Tope de concentración por símbolo; nunca supera el riesgo máximo por operación.'],
  ['correlationThreshold', 'Umbral de correlación (0–1)', 'Define cuándo dos exposiciones se consideran correlacionadas. No pertenece al preset de riesgo.'],
  ['minimumEffectiveRiskFraction', 'Fracción mínima de riesgo concedido (0–1)', 'Después de los multiplicadores, el tamaño debe conservar esta fracción del riesgo solicitado. Default 0,50; rechaza remanentes pequeños, sin mínimo fijo de nocional.'],
  [
    "allocatedCapital",
    "Capital a operar (USDT)",
    "Presupuesto base autorizado. Reinvertir ganancias puede ampliarlo con beneficio neto realizado propio.",
  ],
  [
    "maxRiskPerTradePct",
    "Riesgo máximo por operación (%)",
    "Pérdida máxima planificada si el precio alcanza el Stop Loss.",
  ],
  [
    "maxTotalOpenRiskPct",
    "Riesgo abierto total (%)",
    "Suma máxima del riesgo de todas las posiciones abiertas.",
  ],
  [
    "maxDirectionalRiskPct",
    "Riesgo por dirección (%)",
    "Limita la suma de riesgo LONG o SHORT para evitar exposición unilateral.",
  ],
  [
    "maxStrategyRiskPct",
    "Riesgo por estrategia (%)",
    "Evita concentrar todo el portafolio en una sola familia de setup.",
  ],
  [
    "maxCorrelatedRiskPct",
    "Riesgo correlacionado (%)",
    "Limita posiciones de igual dirección que se mueven de forma muy similar.",
  ],
  [
    "maxDailyLossPct",
    "Pérdida diaria máxima (%)",
    "Al alcanzarse, bloquea entradas nuevas hasta el siguiente día UTC.",
  ],
  [
    "maxWeeklyLossPct",
    "Pérdida semanal máxima (%)",
    "Al alcanzarse, bloquea entradas nuevas hasta la semana siguiente.",
  ],
  [
    "maxDrawdownPct",
    "Drawdown máximo (%)",
    "Caída máxima desde el pico de equity; al alcanzarse bloquea entradas.",
  ],
  [
    "maxLeverage",
    "Leverage máximo",
    "Tope absoluto. El motor utiliza el leverage entero más bajo que necesita.",
  ],
  [
    "maxOpenPositions",
    "Posiciones máximas",
    "Cantidad máxima de posiciones autónomas simultáneas.",
  ],
];
const scannerFields = [
  ['opportunityTtlMinutes', 'Validez de Opportunity (min)', 'Tiempo máximo para confirmar y evaluar una oportunidad.'],
  ["scanMinutes","Intervalo del scanner (min)","Tiempo entre análisis amplios. Este valor gobierna el timer real; mínimo 1 minuto."],
  [
    "topN",
    "Contratos del análisis amplio",
    "Contratos elegibles que reciben análisis 5m/15m/1h/4h en cada ciclo.",
  ],
  [
    "watchN",
    "Active Watch",
    "Contratos con mayor potencial que reciben actualización intravela por WebSocket.",
  ],
  [
    "watchMinResidenceMinutes",
    "Residencia mínima (min)",
    "Reduce cambios excesivos de la Active Watch cuando los scores son similares.",
  ],
  [
    "minQuoteVolume",
    "Volumen mínimo 24 h (USDT)",
    "Descarta contratos con actividad insuficiente.",
  ],
  [
    "maxSpreadPct",
    "Spread máximo (%)",
    "Descarta entradas cuyo costo bid/ask supera este límite.",
  ],
  [
    "maxFundingAbs",
    "Funding absoluto máximo",
    "Descarta oportunidades con funding extremo. Ejemplo: 0,002 equivale a 0,20%.",
  ],
  [
    "minScore",
    "Score mínimo",
    "Calidad mínima para evaluar riesgo. No representa probabilidad de ganar.",
  ],
  [
    "symbolCooldownMinutes",
    "Espera por contrato (min)",
    "Después de cerrar, evita reentrar inmediatamente en el mismo contrato.",
  ],
  [
    "paperFeePct",
    "Comisión PAPER (%)",
    "Comisión simulada en cada fill. Ejemplo: 0,04.",
  ],
  ["liveFeeEstimatePct", "Estimación de seguridad LIVE (%)", "Fuente: tasa taker de Binance por contrato cuando está disponible; este valor es un piso conservador para break-even. La comisión cobrada se obtiene exclusivamente de userTrades."],
  [
    "paperSlippagePct",
    "Slippage PAPER base (%)",
    "Deslizamiento mínimo desfavorable, antes del ajuste por spread, liquidez y volatilidad.",
  ],
];

const basicLimitKeys = new Set([
  "allocatedCapital",
]);

export function engineControls(d, busy) {
  const state = d.engineState || d.state;
  const transitioning = Boolean(d.engineTransition) || ['STARTING', 'STOPPING'].includes(state);
  const liveDisabled = d.mode === 'LIVE' && (d.liveAvailability === 'DISABLED_BY_SERVER' || d.liveAvailable === false || d.privateValidationRequired);
  const autoRecovery = d.recoveryState === 'AUTO_RECOVERY_PENDING' ||
    (state === 'DEGRADED' && d.recoveryPending && !d.requiresManualStart);
  const startReason = busy ? 'Hay una operación en curso.' : transitioning ? 'El motor está en transición.' : autoRecovery ? 'Recuperación automática en curso. Nuevas entradas temporalmente bloqueadas.' : state === 'RUNNING' ? 'El motor ya está en marcha.' : liveDisabled ? 'Inicio LIVE deshabilitado en el servidor.' : d.policyValidation?.valid === false ? 'Revise la política en Configuración.' : d.mode === 'LIVE' && d.capital?.state === 'RISK_LOCKED' ? d.capital.reason || 'Entradas bloqueadas por riesgo.' : d.mode === 'LIVE' && !(Number(d.policy?.allocatedCapital) > 0) ? 'Asigne capital a V3 antes de iniciar.' : null;
  return {
    state, liveDisabled,
    displayState: busy === 'start' ? 'STARTING' : busy === 'pause' ? 'PAUSING' : busy === 'stop' ? 'STOPPING' : d.engineTransition || state,
    start: !startReason && ['STOPPED', 'PAUSED', 'DEGRADED', 'ERROR', 'RECONCILING'].includes(state),
    pause: !busy && !transitioning && state === 'RUNNING',
    stop: !busy && !transitioning && state !== 'STOPPED',
    startReason,
  };
}

const degradedMessages = {
  MARKET_WS_STALE: 'Los datos de mercado quedaron temporalmente desactualizados.',
  TRANSIENT_DATABASE_ERROR: 'Una operación temporal de base de datos falló.',
  LEASE_LOST: 'Se perdió temporalmente el control exclusivo de la base de datos.',
  START_FAILED: 'El último inicio no pudo completarse.',
  ENGINE_FAILURE: 'Un componente del motor informó un error.',
  COMMISSION_VALUATION_PENDING: 'La comisión nativa Binance está confirmada y su valoración histórica está pendiente. El riesgo usa una reserva estimada; el resultado neto exacto sigue pendiente.',
  BINANCE_FILL_UNKNOWN: 'Binance confirmó una orden, pero V3 todavía no pudo verificar todos sus fills en userTrades. Nuevas entradas bloqueadas.',
  EXECUTION_STATE_UNKNOWN: 'No se pudo confirmar el estado de la orden en Binance. Se requiere reconciliación antes de volver a operar.',
  ORDER_UNCERTAIN: 'Hay una orden cuyo resultado no está confirmado. Se requiere revisión manual.',
  MANUAL_REVIEW_REQUIRED: 'Existe un estado de ejecución que requiere revisión manual.',
  POSITION_UNPROTECTED: 'Una posición propia no tiene sus protecciones confirmadas.',
  EXPOSURE_MISMATCH: 'La exposición propia no coincide con la evidencia confirmada en Binance.',
  LIVE_ACCOUNTING_INVALID: 'La contabilidad LIVE contiene una inconsistencia que bloquea nuevas entradas.',
  BINANCE_ORDER_REJECTED: 'Binance rechazó una orden por precisión de cantidad o precio. V3 verifica que no haya fills antes de liberar el intento.',
  RECONCILIATION_REQUIRED: 'Hay una reconciliación pendiente.',
  RECONCILIATION_FAILED: 'No se pudo completar la reconciliación.',
  UNKNOWN_PREVIOUS_INCIDENT: 'El incidente anterior no tiene un motivo registrado.',
};

export function DegradedNotice({ dashboard: d }) {
  if (!['DEGRADED', 'RECONCILING'].includes(d.engineState) && d.state !== 'DEGRADED') return d.accountingWarnings?.length ? <div className="engine-risk-notice"><b>Contabilidad pendiente de valuación.</b> Las comisiones nativas están confirmadas. Los balances Binance siguen disponibles; el riesgo utiliza una reserva estimada y los resultados netos exactos esperan valoración.{d.accountingWarnings.map(item=><div key={item.positionId}>{item.symbol}: comisión {nativeFeesText(item.commissions)}</div>)}</div> : null;
  const reason = d.degradedReason || 'UNKNOWN_PREVIOUS_INCIDENT';
  return <div className="engine-risk-notice">
    <div><b>Funcionamiento degradado.</b> {['COMMISSION_CONVERSION_REQUIRED','COMMISSION_VALUATION_PENDING'].includes(d.lastError?.code) ? degradedMessages.COMMISSION_VALUATION_PENDING : degradedMessages[d.lastError?.code] || degradedMessages[reason] || 'El motor detectó una condición que bloquea nuevas entradas.'}</div>
    {(d.executionIncidents || []).map(item=><div key={item.positionId}>{item.symbol}: {item.orderStatus === 'NOT_SENT' ? 'orden no enviada' : item.orderStatus === 'REJECTED' ? 'orden rechazada' : item.fillConfirmed ? 'fill confirmado' : 'resultado de la orden pendiente'} · {item.exchangeCurrentlyFlat || item.exchangeFlatConfirmed ? item.historicalFillState === 'NO_FILL' ? 'sin fill histórico y sin exposición actual en Binance' : 'Binance informa posición plana ahora; el resultado histórico de la entrada sigue en revisión' : item.exposure === 'PROTECTED' ? 'exposición con SL/TP confirmados' : 'exposición actual por verificar'}{item.status === 'MANUAL_REVIEW_REQUIRED' ? ' · requiere revisión manual' : ''}{item.commissionValuationStatus === 'PENDING' ? ' · comisión pendiente de valuación' : item.commissionValuationStatus === 'FILL_UNKNOWN' ? ' · fills pendientes de verificar' : ''}.</div>)}
    <div>Estado: {d.requiresManualStart ? d.infrastructureRecovered ? 'Conexión recuperada; esperando inicio manual.' : 'Esperando recuperación y revisión manual.' : 'Recuperando automáticamente. Nuevas entradas temporalmente bloqueadas.'}</div>
    {d.requiresManualStart && <div>Acción requerida: revise el motivo e inicie nuevamente el motor cuando la infraestructura esté sana.</div>}
    <div>Las posiciones existentes continúan gestionándose mientras haya datos frescos y base disponible.</div>
    <details><summary>Ver detalles técnicos</summary>
      <div>Motivo: {reason} · Componente: {d.degradedComponent || 'DESCONOCIDO'} · Desde: {date(d.degradedSince)}</div>
      <div>Lease: {d.leaseStatus || 'DESCONOCIDO'} · Mercado: {d.marketState || d.market?.state} · Base: {d.databaseState || 'DESCONOCIDO'}</div>
      {d.lastError?.code && <div>Error: {d.lastError.code}</div>}
    </details>
  </div>;
}

export function Login({ onLogin }) {
  const [username, setUser] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  async function submit(event) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await api.post("/login", { username, password });
      sessionStorage.setItem("v3_token", result.token);
      onLogin();
    } catch (reason) {
      setError(reason.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-screen">
      <form className="login card" onSubmit={submit}>
        <div className="eyebrow">BINANCE USD-M FUTURES</div>
        <h1>{PRODUCT_DISPLAY_NAME}</h1>
        <p>Motor autónomo, explicable y limitado por riesgo.</p>
        <label>
          Usuario o email
          <input
            value={username}
            onChange={(event) => setUser(event.target.value)}
            autoComplete="username"
            required
          />
        </label>
        <label>
          Contraseña
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            required
          />
        </label>
        {error && <div className="alert danger">{error}</div>}
        <button className="button primary" disabled={busy}>
          {busy ? "Ingresando..." : "Ingresar"}
        </button>
      </form>
    </div>
  );
}

function BootstrapScreen({ slow = false }) {
  return (
    <div className="bootstrap-screen">
      <div className="spinner" />
      <h1>Preparando {PRODUCT_DISPLAY_NAME}</h1>
      <p>
        {slow
          ? "Está tardando más de lo esperado. Verificando servidor y base de datos…"
          : "Cargando configuración y recuperando el estado del motor…"}
      </p>
    </div>
  );
}

function BootstrapError({ error, retry, logout, health }) {
  return (
    <div className="fatal-screen">
      <div className="fatal-card">
        <div className="eyebrow">TRADING BOT V3</div>
        <h1>No se pudo cargar {PRODUCT_DISPLAY_NAME}</h1>
        <p>{error?.message || "No fue posible recuperar el estado inicial."}</p>
        <div className="connection-list">
          <span>
            Backend <b>{health?.api || "Sin respuesta"}</b>
          </span>
          <span>
            Base de datos <b>{health?.db || "No disponible"}</b>
          </span>
        </div>
        <div className="button-row">
          <button className="button primary" onClick={retry}>
            Reintentar
          </button>
          <button className="button ghost" onClick={logout}>
            Cerrar sesión
          </button>
        </div>
        <details>
          <summary>Ver detalles técnicos</summary>
          <pre className="json">
            {JSON.stringify(
              {
                status: error?.status,
                code: error?.code,
                endpoint: error?.endpoint,
                message: error?.message,
              },
              null,
              2,
            )}
          </pre>
        </details>
      </div>
    </div>
  );
}

export function FirstRunWizard({ config, complete, busy }) {
  const [step, setStep] = useState(0),
    [asset, setAsset] = useState("USDC"),
    [capital, setCapital] = useState(config.factoryPolicy?.allocatedCapital ?? config.policy?.allocatedCapital ?? ''),
    [profile, setProfile] = useState(config.factoryPolicy?.riskProfile ?? config.policy?.riskProfile ?? '');
  const presets = config.riskProfiles || {};
  const selected = presets[profile] || {};
  const titles = [
    "Entorno seguro",
    "Moneda de liquidación",
    "Capital PAPER",
    "Perfil de riesgo",
    "Resumen",
  ];
  return (
    <div className="wizard-screen">
      <div className="wizard card">
        <div className="wizard-progress">
          {titles.map((title, index) => (
            <span key={title} className={index <= step ? "active" : ""}>
              {index + 1}
            </span>
          ))}
        </div>
        <div className="eyebrow">PRIMERA EJECUCIÓN</div>
        <p className="hint">{PRODUCT_DISPLAY_NAME}</p>
        <h1>{titles[step]}</h1>
        {step === 0 && (
          <div className="choice-stack">
            <div className="choice selected">
              <b>PAPER</b>
              <p>
                Utiliza precios reales del mercado, pero no envía órdenes
                financieras a Binance.
              </p>
            </div>
            <div className="choice disabled">
              <b>LIVE</b>
              <p>
                Permanece deshabilitado hasta completar una validación privada
                segura.
              </p>
            </div>
          </div>
        )}
        {step === 1 && (
          <>
            <p>
              Define qué contratos USD-M Futures analizará el bot y en qué
              moneda se expresarán capital, margen, riesgo y resultados.
            </p>
            <div className="choice-grid">
              {["USDC", "USDT"].map((value) => (
                <button
                  key={value}
                  className={`choice ${asset === value ? "selected" : ""}`}
                  onClick={() => setAsset(value)}
                >
                  <b>{value}</b>
                  <small>
                    Ejemplos: BTC{value}, ETH{value}, SOL{value}
                  </small>
                </button>
              ))}
            </div>
            <p className="hint">
              Las condiciones de comisión pueden variar según Binance, nivel de
              cuenta y promociones vigentes.
            </p>
          </>
        )}
        {step === 2 && (
          <label>
            Capital inicial PAPER ({asset})
            <input
              type="number"
              min="100"
              step="100"
              value={capital}
              onChange={(event) => setCapital(Number(event.target.value))}
            />
            <small>
              Saldo ficticio con el que comenzará la cuenta PAPER. En la primera configuración este mismo importe será asignado al motor autónomo.
            </small>
          </label>
        )}
        {step === 3 && (
          <>
            <label>
              Perfil de riesgo
              <select
                value={profile}
                onChange={(event) => setProfile(event.target.value)}
              >
                {Object.keys(presets).map((value) => (
                  <option key={value} value={value}>{config.riskProfileLabels?.[value] || value}</option>
                ))}
              </select>
              <small>
                Aggressive implica mayor exposición y variabilidad; no garantiza
                mayor rentabilidad.
              </small>
            </label>
            <div className="preset-summary">
              <span>
                Riesgo/operación <b>{selected.maxRiskPerTradePct}%</b>
              </span>
              <span>
                Riesgo total <b>{selected.maxTotalOpenRiskPct}%</b>
              </span>
              <span>
                Leverage máximo <b>{selected.maxLeverage}x</b>
              </span>
              <span>
                Posiciones <b>{selected.maxOpenPositions}</b>
              </span>
            </div>
          </>
        )}
        {step === 4 && (
          <div className="summary-list">
            <span>
              Entorno <b>PAPER</b>
            </span>
            <span>
              Stablecoin <b>{asset}</b>
            </span>
            <span>
              Capital <b>{money(capital, asset)}</b>
            </span>
            <span>
              Perfil <b>{config.riskProfileLabels?.[profile] || profile}</b>
            </span>
            <span>
              Leverage máximo <b>{selected.maxLeverage}x</b>
            </span>
          </div>
        )}
        <div className="button-row">
          {step > 0 && (
            <button
              className="button ghost"
              disabled={busy}
              onClick={() => setStep(step - 1)}
            >
              Atrás
            </button>
          )}
          {step < 4 ? (
            <button
              className="button primary"
              disabled={capital <= 0}
              onClick={() => setStep(step + 1)}
            >
              Continuar
            </button>
          ) : (
            <button
              className="button primary"
              disabled={busy}
              onClick={() =>
                complete({
                  mode: "PAPER",
                  settlementAsset: asset,
                  onboardingCompleted: true,
                  applyRiskProfile: profile,
                  policy: {
                    ...config.factoryPolicy,
                    ...selected,
                    riskProfile: profile,
                    allocatedCapital: capital,
                  },
                })
              }
            >
              {busy ? "Preparando universo…" : "Guardar y comenzar"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function App() {
  useEffect(() => {redirectResearch(window.location,window.history);}, []);
  const [authed, setAuthed] = useState(
      Boolean(sessionStorage.getItem("v3_token")),
    ),
    [page, setPage] = useState(() => window.location.pathname === '/decisions' ? 'decisions' : 'center'),
    [data, setData] = useState(null),
    [decisionPosition, setDecisionPosition] = useState(null),
    [config, setConfig] = useState(null),
    [rows, setRows] = useState({}),
    [rowLoading, setRowLoading] = useState({}),
    [rowError, setRowError] = useState({}),
    [loading, setLoading] = useState(true),
    [busy, setBusy] = useState(""),
    [toast, setToast] = useState(null),
    [error, setError] = useState(""),
    [lastRefresh, setLastRefresh] = useState(null);
  const [bootstrapError, setBootstrapError] = useState(null),
    [bootstrapSlow, setBootstrapSlow] = useState(false),
    [backendHealth, setBackendHealth] = useState(null);
  const contextEpoch = useRef(0), lastContext = useRef(null), loadFlight = useRef(null);
  useEffect(() => {
    if (page === 'decisions') window.history.replaceState(null, '', '/decisions');
    else if (window.location.pathname === '/decisions') window.history.replaceState(null, '', '/');
  }, [page]);
  const load = useCallback(() => {
    const epoch = contextEpoch.current;
    if (!authed) return Promise.resolve();
    // Polling and actions share a request per context. A slow account read must
    // not accumulate overlapping dashboard requests or publish stale errors.
    if (loadFlight.current?.epoch === epoch) return loadFlight.current.promise;
    const flight = { epoch, promise: null };
    flight.promise = (async () => {
      let deadline, accepted = false;
      const controller = new AbortController();
      setBootstrapError(null);
      try {
        const request = Promise.all([
          api.get("/dashboard", { signal: controller.signal }),
          api.get("/config", { signal: controller.signal }),
        ]);
        const [dashboard, configuration] = await Promise.race([
          request,
          new Promise((_, reject) => {
            deadline = setTimeout(() => {
              const failure = new Error(lastContext.current
                ? "No se pudo actualizar el estado a tiempo. Se conservan los últimos datos y se reintentará automáticamente."
                : "El servidor tardó demasiado en recuperar el estado inicial.");
              failure.code = "BOOTSTRAP_TIMEOUT";
              reject(failure);
            }, 15000);
          }),
        ]);
        if (epoch !== contextEpoch.current) return;
        if (dashboard.mode !== configuration.mode) return;
        const nextContext = configuration.mode+':'+configuration.settlementAsset;
        if (lastContext.current !== nextContext) { contextEpoch.current++; setRows({}); setDecisionPosition(null); lastContext.current = nextContext; }
        api.mode = configuration.mode;
        setData(dashboard);
        setConfig(configuration);
        setLastRefresh(new Date());
        setError("");
        accepted = true;
      } catch (reason) {
        if (epoch !== contextEpoch.current) return;
        if (isSessionFailure(reason)) {
          sessionStorage.removeItem("v3_token");
          setAuthed(false);
        } else {
          setError(reason.message);
          setBootstrapError(reason);
          fetch("/health")
            .then((value) => value.json())
            .then(setBackendHealth)
            .catch(() => setBackendHealth(null));
        }
      } finally {
        clearTimeout(deadline);
        controller.abort();
        if (accepted || epoch === contextEpoch.current) setLoading(false);
      }
    })().finally(() => { if (loadFlight.current === flight) loadFlight.current = null; });
    loadFlight.current = flight;
    return flight.promise;
  }, [authed]);
  useEffect(() => {
    setLoading(true);
    setBootstrapSlow(false);
    void load();
    if (!authed) return;
    const slow = setTimeout(() => setBootstrapSlow(true), 6000);
    const timer = setInterval(() => void load(), 4000);
    return () => {
      clearInterval(timer);
      clearTimeout(slow);
    };
  }, [authed, load]);
  useEffect(() => {
    if (!authed) return;
    // Active browser sessions renew before the JWT expires. Failed renewal
    // retains the token; only a verified authentication 401 clears it.
    const renew = () => api.post('/session/refresh').then(x => sessionStorage.setItem('v3_token', x.token)).catch(error => {
      if (isSessionFailure(error)) { sessionStorage.removeItem('v3_token'); setAuthed(false); }
    });
    const timer = setInterval(renew, 30 * 60000);
    return () => clearInterval(timer);
  }, [authed]);
  useEffect(() => {
    const endpoints = {
      scanner: "/scanner",
      portfolio: "/portfolio",
    };
    if (!authed || !endpoints[page]) return;
    let active = true;
    const epoch = contextEpoch.current;
    setRowLoading((old) => ({ ...old, [page]: true }));
    const refresh = () =>
      api
        .get(endpoints[page], { params: { mode: config?.mode } })
        .then((value) => {
          if (!active || epoch !== contextEpoch.current) return;
          setRows((old) => ({ ...old, [page]: value }));
          setRowError((old) => ({ ...old, [page]: "" }));
        })
        .catch((reason) => {
          if (active)
            setRowError((old) => ({ ...old, [page]: reason.message }));
        })
        .finally(
          () => active && setRowLoading((old) => ({ ...old, [page]: false })),
        );
    void refresh();
    const timer = setInterval(() => void refresh(), 10000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [page, authed, config?.mode, config?.settlementAsset, config?.revision]);
  const action = async (key, fn, success) => {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      const contextChange = ['config','resetPaper'].includes(key);
      if (contextChange) { contextEpoch.current++; setRows({}); }
      await fn();
      if (contextChange) { api.mode = null; setRows({}); setLoading(true); setData(null); }
      setToast({ text: success, tone: "success" });
      await load();
    } catch (reason) {
      setToast({ text: reason.message, tone: "danger" });
      setError(reason.message);
    } finally {
      setBusy("");
      setTimeout(() => setToast(null), 6000);
    }
  };
  if (!authed) return <Login onLogin={() => setAuthed(true)} />;
  if (loading) return <BootstrapScreen slow={bootstrapSlow} />;
  if (bootstrapError && (!data || !config))
    return (
      <BootstrapError
        error={bootstrapError}
        health={backendHealth}
        retry={() => {
          setLoading(true);
          void load();
        }}
        logout={() => {
          sessionStorage.removeItem("v3_token");
          setAuthed(false);
        }}
      />
    );
  const d = data || {},
    c = config || {},
    p = c.policy || {},
    risk = d.capital || {},
    portfolio = d.portfolio || {},
    market = d.market || {},
    positions = d.positions || [],
    performance = d.performance || {};
  setMoneyAsset(c.settlementAsset || d.settlementAsset || "USDT");
  if (config && config.onboardingCompleted === false)
    return (
      <FirstRunWizard
        config={config}
        busy={Boolean(busy)}
        complete={(payload) =>
          action(
            "onboarding",
            () => api.put("/config", payload),
            "Configuración inicial completada.",
          )
        }
      />
    );
  const close = (position) =>
    action(
      `close${position.id}`,
      () =>
        api.post(`/positions/${position.id}/close`, {
          confirmLive: position.mode === "LIVE",
        }),
      "Posición cerrada y contabilidad actualizada.",
    );
  return (
    <AppShell>
      <Sidebar>
        <div className="brand">
          <span className="brand-mark">V3</span>
          <span>
            <strong>{PRODUCT_DISPLAY_NAME}</strong>
            <small>Futures · PAPER / LIVE</small>
          </span>
        </div>
        <nav>
          {pages.map(([key, label]) => (
            <button
              key={key}
              className={page === key ? "selected" : ""}
              onClick={() => setPage(key)}
            >
              {label}
            </button>
          ))}
        </nav>
      </Sidebar>
      <PageContainer className="main page-container">
        <header className="top">
          <div>
            <div className="eyebrow">{PRODUCT_DISPLAY_NAME}</div>
            <h1>{pages.find((item) => item[0] === page)?.[1]}</h1>
          </div>
          <div className="top-actions">
            <Badge
              tone={
                d.systemHealth === "HEALTHY"
                  ? "good"
                  : d.systemHealth === "UNSAFE"
                    ? "danger"
                    : "warn"
              }
            >
              {d.systemHealth === "DEGRADED" ? "Sistema degradado" : status(d.systemHealth)}
            </Badge>
            <Badge tone={d.mode === "LIVE" ? "danger" : "paper"}>
              {d.mode || "PAPER"}
            </Badge>
            <Badge>{d.settlementAsset || c.settlementAsset || "USDT"}</Badge>
            <Badge>{engineDisplayName(p.strategyEngineVersion || '3')}</Badge>
            <Badge tone={d.state === "RUNNING" ? "good" : "warn"}>
              {busy || d.engineTransition ? `Motor: ${status(engineControls(d, busy).displayState)}` : d.engineBlockReason ? "Motor bloqueado" : d.state === "DEGRADED" ? "Motor degradado" : `Motor: ${status(d.engineState || d.state)}`}
            </Badge>
            <button
              className="button ghost"
              onClick={() => {
                sessionStorage.removeItem("v3_token");
                setAuthed(false);
              }}
            >
              Salir
            </button>
          </div>
        </header>
        {toast && (
          <div role="status" className={`toast ${toast.tone}`}>
            {toast.text}
          </div>
        )}
        {error && <div className="alert danger">{error}</div>}
        {loading ? (
          <div className="loading">Cargando estado persistido...</div>
        ) : (
          <>
            {page === "center" && (
              <CommandCenter key={c.mode+':'+c.settlementAsset}
                d={d}
                p={p}
                risk={risk}
                portfolio={portfolio}
                market={market}
                positions={positions}
                performance={performance}
                busy={busy}
                action={action}
                close={close}
                setPage={setPage}
                lastRefresh={lastRefresh}
              />
            )}

            {page === "scanner" &&
              (rowLoading.scanner && !rows.scanner ? (
                <SectionLoading text="Descubriendo mercados…" />
              ) : rowError.scanner ? (
                <SectionError
                  message={rowError.scanner}
                  retry={() =>
                    setPage("center") || setTimeout(() => setPage("scanner"), 0)
                  }
                />
              ) : (
                <Scanner
                  data={rows.scanner}
                  market={market}
                  refresh={() => action('marketRefresh', async () => {
                    const updated = await api.get('/scanner');
                    setRows(old => ({ ...old, scanner: updated }));
                  }, 'Mercados actualizados.')}
                  busy={busy}
                  settlementAsset={c.settlementAsset || "USDT"}
                />
              ))}
            {page === 'decisions' && <Decisions key={c.mode+':'+c.settlementAsset} dashboard={d} viewPosition={id => { setPage('portfolio'); setDecisionPosition(id); }}/>}
            {page === "portfolio" &&
              (rowLoading.portfolio && !rows.portfolio ? (
                <SectionLoading text="Reconstruyendo portafolio…" />
              ) : rowError.portfolio ? (
                <SectionError message={rowError.portfolio} />
              ) : (
                <Portfolio
                  key={c.mode+':'+c.settlementAsset}
                  data={
                    rows.portfolio || { mode: c.mode, settlementAsset:c.settlementAsset, capital: risk, portfolio, positions }
                  }
                  close={close}
                  busy={busy}
                  action={action}
                />
              ))}
            {page === "settings" && (
              <Settings key={c.mode} config={c} action={action} busy={busy} />
            )}
            {page === "help" && <Glossary />}
          </>
        )}
        {decisionPosition != null && <DecisionPosition key={c.mode+':'+c.settlementAsset+':'+decisionPosition} id={decisionPosition} close={() => setDecisionPosition(null)}/>}
      </PageContainer>
    </AppShell>
  );
}

function RiskLockDetail({ risk, policy }) {
  const m = risk.riskMetrics || {}, external = risk.externalExposure || {};
  const details = {
    DAILY_LOSS: `Pérdida diaria: ${money(m.dailyPnl)} (${percent(m.dailyLossPct)}). Límite: ${money(m.dailyLossLimit)} (${percent(policy.maxDailyLossPct)}).`,
    WEEKLY_LOSS: `Pérdida semanal: ${money(m.weeklyPnl)} (${percent(m.weeklyLossPct)}). Límite: ${money(m.weeklyLossLimit)} (${percent(policy.maxWeeklyLossPct)}).`,
    MAX_DRAWDOWN: `Drawdown: ${percent(risk.drawdownPct)}. Límite: ${percent(policy.maxDrawdownPct)}.`,
    MAX_V3_OPEN_RISK: `Riesgo propio V3: ${money(risk.openRisk)}. Límite propio: ${money(m.limits?.maxOpenRisk)}.`,
    EXTERNAL_EXPOSURE: `Riesgo externo estimado: ${money(external.estimatedRisk)}. Riesgo combinado de cuenta: ${money(external.accountRisk)} / ${money(external.limits?.totalRisk)}. No es riesgo propio V3.`,
    INSUFFICIENT_BINANCE_AVAILABLE: `Disponible Binance: ${money(risk.accountAvailable)}. Capital asignado V3: ${money(risk.allocatedCapital)}. Margen propio ya comprometido: ${money(risk.usedMargin)}.`
  };
  return risk.riskLockReason ? <p className="hint">{details[risk.riskLockReason] || status(risk.riskLockReason)}</p> : null;
}

const liveCheckNames = {
  SERVER_ENABLED: 'Habilitación LIVE', DATABASE: 'Conexión MySQL', RISK_POLICY: 'Política de riesgo',
  DATABASE_LEASE: 'Ownership de la base',
  BINANCE_REST: 'Binance Futures', ACCOUNT_TRADING: 'Cuenta habilitada para operar', POSITION_MODE: 'Modo de posiciones',
  SINGLE_ASSET_MODE: 'Contabilidad por stablecoin', MARGIN_POLICY: 'Política de margen', ALLOCATED_CAPITAL: 'Capital disponible',
  EXTERNAL_POSITIONS: 'Posiciones externas evaluadas', EXCHANGE_FILTERS: 'Reglas del contrato', LEVERAGE_BRACKETS: 'Límites de leverage',
  RECONCILIATION: 'Posiciones V3 protegidas', RISK_UNLOCKED: 'Presupuesto de riesgo', ACCOUNT_EVALUATION: 'Evaluación de cuenta'
};
function LivePreparation({ preflight, busy, check, dirty = false }) {
  return <Card title="Preparación LIVE" className="live-preparation">
    <p className="hint">Cuenta, capital y seguridad · consulta de sólo lectura.</p>
    <Button variant="ghost" disabled={Boolean(busy) || dirty} title={dirty ? 'Guarde los cambios antes de comprobar la preparación.' : undefined} onClick={check}>{busy === 'preflight' ? 'Comprobando…' : 'Comprobar preparación LIVE'}</Button>
    {dirty && <p className="hint">Guarde los cambios para comprobar la configuración actual.</p>}
    {preflight && <>
      <p className="preflight-summary"><b>{preflight.checks.filter(c => c.ok).length} de {preflight.checks.length} requisitos cumplidos</b></p>
      <div className="preflight-list">{preflight.checks.map(c => {
        const checkStatus = c.status === 'CORRECT' ? 'PASS' : c.status === 'PENDING' ? 'NOT_CHECKED' : c.status || (c.ok ? 'PASS' : 'BLOCKED');
        const passed = checkStatus === 'PASS', pending = ['WARNING', 'NOT_CHECKED'].includes(checkStatus), tone = passed ? 'good' : pending ? 'warn' : 'danger';
        return <div className={`preflight-row ${tone}`} key={c.code}>
          <span className="preflight-icon" aria-label={passed ? 'Correcto' : pending ? 'Pendiente' : 'Bloqueado'}>{passed ? '✓' : pending ? '!' : '×'}</span>
          <div className="preflight-content"><b>{liveCheckNames[c.code] || status(c.code)}</b><p>{c.reason || c.message}</p>
            {c.code === 'ALLOCATED_CAPITAL' && c.details && <div className="preflight-values"><span>Disponible Binance: <b>{money(c.details.binanceAvailable,c.details.settlementAsset)}</b></span><span>Capital solicitado V3: <b>{money(c.details.allocatedCapital,c.details.settlementAsset)}</b></span>{c.details.usedV3Margin > 0 && <span>Margen propio comprometido: <b>{money(c.details.usedV3Margin,c.details.settlementAsset)}</b></span>}</div>}
            {c.code === 'EXTERNAL_POSITIONS' && c.details?.count > 0 && <div className="preflight-values"><span>Posiciones externas: <b>{c.details.count}</b></span><span>Riesgo estimado externo: <b>{money(c.details.estimatedRisk)}</b></span><span>Límite de cuenta: <b>{money(c.details.accountRiskLimit)}</b></span></div>}
          </div>
          <Badge size="sm" tone={tone}>{passed ? 'Correcto' : checkStatus === 'WARNING' ? 'Advertencia' : pending ? 'Sin comprobar' : 'Bloqueado'}</Badge>
        </div>;
      })}</div>
      <Alert tone={preflight.ready ? 'good' : 'warn'}>{preflight.ready ? 'Preparación correcta. Iniciar LIVE requiere confirmación de dinero real y datos de mercado frescos.' : 'LIVE no puede iniciar hasta resolver los requisitos pendientes o bloqueados.'}</Alert>
      <p className="hint">El permiso de envío de órdenes debe confirmarse en la API Binance. No se verifica enviando una operación de prueba.</p>
    </>}
  </Card>;
}

export function CommandCenter({
  d,
  p,
  risk,
  portfolio,
  market,
  positions,
  performance,
  busy,
  action,
  close,
  setPage,
  lastRefresh,
}) {
  const [liveConfirmation, setLiveConfirmation] = useState(false), [liveAccepted, setLiveAccepted] = useState(false);
  const controls = engineControls(d, busy);
  const account = d.finances?.selected || {};
  const pnlTone = value => value == null ? '' : Number(value) > 0 ? 'positive' : Number(value) < 0 ? 'negative' : '';
  const primaryMetrics = [
    { label: 'Balance de margen', value: money(account.marginBalance), help: 'Saldo del portafolio más PnL no realizado de la cuenta, incluidas posiciones externas en LIVE. Moneda seleccionada.' },
    { label: 'PnL no realizado V3', value: signedMoney(risk.unrealizedPnl), tone: pnlTone(risk.unrealizedPnl), help: 'Valoración actual de posiciones propias abiertas; no descuenta costos futuros ni incluye externas.' },
    { label: 'PnL realizado hoy V3', ...pnlPresentation(account.realizedPnlToday,account.valuationPending,account.feesNativeToday), tone: account.valuationPending?'':pnlTone(account.realizedPnlToday), help: 'Ejecuciones propias de hoy UTC, incluidas parciales, menos comisiones registradas hoy. Funding separado.' },
    { label: 'Disponible V3', value: money(risk.cashFreeCapital), sub: availableCapitalView(risk,d.settlementAsset).sub ? <span tabIndex="0" title={capacityHelp}>{availableCapitalView(risk,d.settlementAsset).sub}</span> : undefined, help: 'Capital realizado y autorizado, menos margen propio reservado a precio de entrada. El flotante no genera cash; pérdidas flotantes y disponibilidad Binance pueden limitar la capacidad operativa.' },
    { label: 'Riesgo abierto', value: money(risk.openRisk), sub: `Límite ${money(((risk.riskBasis || 0) * (p.maxTotalOpenRiskPct || 0)) / 100)}`, help: `Riesgo propio V3. LONG: ${money(portfolio.longRisk)} · SHORT: ${money(portfolio.shortRisk)}. Las externas se evalúan por separado.` },
    { label: d.mode === 'LIVE' ? 'Posiciones V3' : 'Posiciones', value: `${risk.ownPositionCount ?? positions.filter(p => !p.external).length} / ${p.maxOpenPositions || '—'}`, help: 'Posiciones propias abiertas y máximo permitido.' },
  ];
  return (
    <>
      <div className="metrics command-metrics command-primary-metrics">
        {primaryMetrics.map(metric => <Metric key={metric.label} {...metric} />)}
      </div>
      <div className="metrics command-metrics command-context-metrics">
        <Metric
          label="Mercados"
          value={`${d.scan?.eligible || 0} elegibles`}
          sub={`${d.scan?.total || 0} descubiertos`}
        />
        <Metric label="Active Watch" value={d.scan?.watchlist?.length || 0} />
        <EvaluationMetric dashboard={d} open={() => setPage('decisions')}/>
        <Metric label="Aprendizaje"
          value={({ ACTIVE: 'Activo', COLLECTING: 'Recolectando', NO_DATA: 'Sin datos', UNAVAILABLE: 'No disponible' })[d.learning?.state] || 'Actualizando'}
          sub={d.learning?.sampleCount != null ? `${d.learning.sampleCount} operaciones${d.learning.state === 'COLLECTING' && d.learning.largestStrategySample != null && d.learning.minimumSampleSize != null ? ` · ${d.learning.largestStrategySample} / ${d.learning.minimumSampleSize} por estrategia` : ''}` : undefined}
          help="Utiliza operaciones cerradas propias del entorno y moneda actuales, dentro de su ventana de datos. Los ajustes se habilitan con muestra suficiente por estrategia/contexto; nunca modifica límites duros de riesgo." />
      </div>
      <div className="command-overview">
        <Card
          title="Motor autónomo"
          className="command-engine"
          extra={
            <Badge tone={d.state === "RUNNING" ? "good" : "warn"}>
              {status(controls.displayState)}
            </Badge>
          }
        >
          <div className="inline-stats">
            <span>
              Salud del sistema: <b>{status(d.systemHealth)}</b>
            </span>
            <span>
              Market Data: <b>{status(market.state)}</b>
            </span>
            <span>
              Riesgo: <b>{status(risk.state)}</b>
            </span>
            <span>
              Última sincronización: <b>{date(d.lastReconciliation)}</b>
            </span>
          </div>
          {risk.reason && <div className="engine-risk-notice"><span>{risk.reason}</span><details><summary>Ver límites</summary><RiskLockDetail risk={risk} policy={p} /></details></div>}
          <DegradedNotice dashboard={d} />
          {controls.liveDisabled && <div className="engine-notice"><span>Inicio LIVE deshabilitado</span><Button variant="small ghost" onClick={() => setPage('settings')}>Ver preparación</Button></div>}
          <EngineActivity activity={d.engineActivity}/>
          <div className="button-row">
            <button
              className="button primary"
              disabled={!controls.start}
              title={controls.startReason || undefined}
              onClick={() => d.mode === 'LIVE' ? setLiveConfirmation(true) :
                action(
                  "start",
                  () =>
                    api.post("/engine/start", {
                      confirmLive: false,
                    }),
                  "Motor autónomo iniciado.",
                )
              }
            >
              {busy === "start" ? "Iniciando..." : controls.state === 'PAUSED' ? 'Reanudar' : 'Iniciar autónomo'}
            </button>
            <button
              className="button secondary"
              disabled={!controls.pause}
              onClick={() =>
                action(
                  "pause",
                  () => api.post("/engine/pause"),
                  "Entradas pausadas; las posiciones continúan gestionadas.",
                )
              }
            >
              {busy === "pause" ? "Pausando..." : "Pausar"}
            </button>
            <button
              className="button danger"
              disabled={!controls.stop}
              onClick={() =>
                action(
                  "stop",
                  () => api.post("/engine/stop"),
                  "Motor detenido; las posiciones continúan gestionadas.",
                )
              }
            >
              {busy === "stop" ? "Deteniendo..." : "Detener"}
            </button>
          </div>
        </Card>
        <Card title="Rendimiento V3" className="command-performance">
          <PerformanceCards performance={performance} account={account} risk={risk} mode={d.mode} settlementAsset={d.settlementAsset}/>
          <details className="performance-detail"><summary>Detalle del rendimiento</summary>
            <CommissionDetail summary={commissionSummary(account.commissionSummary,account.feesToday,account.feesNativeToday,account.valuationPending,d.settlementAsset)}/>
            <div className="inline-stats">
              <span>Operaciones cerradas hoy: <b>{performance.today?.trades ?? 0}</b></span>
              <span>R neto de cierres hoy: <b>{formatR(performance.today?.r)}</b></span>
              <span title="Relación entre beneficios y pérdidas de operaciones cerradas hoy">Profit factor: <b>{num(performance.today?.profitFactor)}</b></span>
              <span title="Funding registrado en todas las operaciones propias del entorno y moneda actuales. No es sólo el de hoy.">Funding acumulado: <b>{signedMoney(d.finances?.fundingAccumulated)}</b></span>
              <span title="Variación de patrimonio V3 desde su base diaria UTC; incluye flotante y costos, no sólo ejecuciones de hoy.">Variación patrimonial hoy: <b>{signedMoney(performance.financialDailyPnl)}</b></span>
            </div>
          </details>
        </Card>
      </div>
      <Card title="Conexiones del sistema" className="command-connections">
        <div className="connection-grid">
          {[
            ["Backend", d.connections?.backend],
            ["Base de datos", d.connections?.database],
            ["Binance REST", d.connections?.binanceRest],
            ["Market WebSocket", d.connections?.marketWs || market.state],
            ["Motor autónomo", d.connections?.engine || d.state],
          ].map(([label, value]) => (
            <div className="connection-item" key={label}>
              <span>{label}</span>
              <Badge
                tone={
                  ["CONNECTED", "RUNNING", "CONFIGURED"].includes(value)
                    ? "good"
                    : value === "PUBLIC_ONLY" ||
                        value === "NOT_INITIALIZED" ||
                        value === "STOPPED"
                      ? "warn"
                      : "danger"
                }
              >
                {status(value)}
              </Badge>
            </div>
          ))}
        </div>
      </Card>
      <Card
        title="Active Watch"
        extra={
          <button
            className="button small ghost"
            onClick={() => setPage("scanner")}
          >
            Ver mercados
          </button>
        }
      >
        <ActiveWatch items={d.scan?.watchlist || []} settlementAsset={d.settlementAsset}/>
        {!d.scan?.watchlist?.length && <Empty>El motor aún no construyó la watchlist dinámica.</Empty>}
      </Card>
      <Card title="Posiciones abiertas" extra={<CloseAllButton positions={positions} mode={d.mode} asset={d.settlementAsset} busy={busy} action={action}/> }>
        <PositionTable positions={positions.filter(p => !p.external)} close={close} busy={busy} />
      </Card>
      <footer className="hint">
        Último escaneo: {date(d.scan?.last)} · Pantalla actualizada:{" "}
        {date(lastRefresh)}
      </footer>
      {liveConfirmation && <Modal title="DINERO REAL — iniciar LIVE" close={() => setLiveConfirmation(false)}><Alert tone="danger">V3 enviará órdenes financieras reales al confirmar este inicio.</Alert><div className="summary-list"><span>Stablecoin <b>{d.settlementAsset}</b></span><span>Equity Binance <b>{money(risk.accountEquity)}</b></span><span>Capital asignado <b>{money(p.allocatedCapital)}</b></span><span>Riesgo por operación <b>{percent(p.maxRiskPerTradePct)}</b></span><span>Riesgo abierto máximo <b>{percent(p.maxTotalOpenRiskPct)}</b></span><span>Pérdida diaria <b>{percent(p.maxDailyLossPct)}</b></span><span>Drawdown máximo <b>{percent(p.maxDrawdownPct)}</b></span><span>Leverage / posiciones <b>{p.maxLeverage}x / {p.maxOpenPositions}</b></span></div><label className="switch"><input type="checkbox" checked={liveAccepted} onChange={e => setLiveAccepted(e.target.checked)} /><span>Comprendo que se utiliza dinero real y autorizo iniciar LIVE.</span></label><Button variant="danger" disabled={!liveAccepted || Boolean(busy)} onClick={() => { setLiveConfirmation(false); setLiveAccepted(false); action('start', () => api.post('/engine/start', { confirmLive: true }), 'Motor LIVE iniciado.'); }}>Confirmar inicio LIVE</Button></Modal>}
    </>
  );
}

export function Scanner({ data = {}, market = {}, refresh, busy, settlementAsset = "USDT" }) {
  const [page, setPage] = useState(1),
    pageSize = 25,
    marketRows = scannerRows(data),
    pages = Math.max(1, Math.ceil(marketRows.length / pageSize)),
    visibleRows = marketRows.slice((page - 1) * pageSize, page * pageSize);
  const watch = new Map(
    (data.watchlist || []).map((item) => [item.symbol, item]),
  );
  useEffect(() => setPage(1), [data.cycleId, settlementAsset]);
  return (
    <>
      <Card
        title={`Mercados Futures · ${settlementAsset}`}
        className="markets-scanner"
        extra={
          <div className="button-row">

            <button
              className="button small"
              disabled={Boolean(busy)}
              onClick={refresh}
              title="Actualizar la vista. El scanner y los datos se actualizan automáticamente."
            >
              {busy === "marketRefresh" ? "Actualizando..." : "Actualizar"}
            </button>
          </div>
        }
      >
        <div className="page-toolbar market-summary">
          <span className="hint" title="Watch Score prioriza observación, no es probabilidad de ganar. La residencia puede mantener contratos en Active Watch aunque no tengan los mayores scores.">Score alto = mayor prioridad de observación.</span>
          <span className="hint" title="Analizado: recibió score en el ciclo vigente. Elegible: pasó los filtros iniciales sin análisis profundo en este ciclo.">
            {marketRows.filter(row => row.watchScore !== null).length} con Watch Score · {watch.size} en Active Watch
            {data.inProgress && ' · Análisis amplio en curso'}
          </span>
        </div>
        <Table
          headers={[
            "Contrato",
            `Volumen 24 (${settlementAsset})`,
            "Spread",
            "Funding",
            "Régimen",
            "Confianza",
            "Watch score",
            "Estado",
          ]}
          rows={visibleRows.map((row) => (
            <tr key={row.symbol}>
              <td>
                <div className="market-symbol"><ContractLink symbol={row.symbol}/>
                </div>
              </td>
              <td>{compactNumber(row.quoteVolume)}</td>
              <td>{percent(row.spreadPct, 2, 2)}</td>
              <td>{percent(row.funding == null || row.funding === '' ? null : Number(row.funding) * 100, 2, 2)}</td>
              <td>{status(data.regimes?.[row.symbol]?.name)}</td>
              <td className="confidence-cell"><span className="confidence-value">{formatConfidence(data.regimes?.[row.symbol]?.confidence)}</span></td>
              <td>{num(row.watchScore, 2, 2)}</td>
              <td>
                <span>
                <Badge size="sm" tone={row.watchStatus === 'ACTIVE_WATCH' ? 'paper' : row.watchStatus === 'ANALYZED' ? '' : row.eligible ? 'good' : 'warn'}>
                  {row.watchStatus === 'ACTIVE_WATCH' ? 'Active Watch' : row.watchStatus === 'ANALYZED' ? 'Analizado' : row.watchStatus === 'ELIGIBLE' ? 'Elegible' : status(row.reason)}
                </Badge>
                </span>
              </td>
            </tr>
          ))}
          empty="Sin contratos disponibles. Inicie el motor para analizar mercados."
        />
        <Pager page={Math.min(page, pages)} pages={pages} setPage={setPage} />
      </Card>
    </>
  );
}

export function Portfolio({ data, close, busy, action }) {
  const finances = data.finances || {}, positions = data.positions || [];
  const assets = finances.assets || [], summary = finances.summary || {};
  return <div className="portfolio-page">
    <div className="metrics wallet-summary">
      <Metric label={data.mode === 'LIVE' ? 'Valor total estimado' : 'Balance total'} value={money(summary.totalMarginBalance, data.mode === 'PAPER' ? data.settlementAsset : 'USD')}
        help={data.mode === 'LIVE' ? 'Balance de margen USDT + USDC, aproximados a 1 USD cada uno. Incluye posiciones externas; excluye activos no soportados. No es una cotización FX.' : 'Saldo simulado más PnL no realizado de la cuenta.'} />
      <Metric label="PnL realizado hoy V3" value={signedMoney(summary.realizedPnlToday, data.mode === 'PAPER' ? data.settlementAsset : 'USD')}
        tone={summary.realizedPnlToday > 0 ? 'positive' : summary.realizedPnlToday < 0 ? 'negative' : ''}
        help="Ejecuciones propias de hoy UTC, menos comisiones del día. Incluye parciales, excluye funding y posiciones externas. En LIVE suma USDT/USDC a 1:1." />
    </div>
    <Card title="Activos">
      <div className="wallet-assets">{assets.map(a => <section className="asset-balance" key={a.asset}>
        <h3>{a.asset}</h3>
        <div className="asset-values">
          <div><span>Balance de margen</span><strong>{money(a.marginBalance,a.asset)}</strong></div>
          <div><span>Saldo disponible</span><strong>{money(a.availableBalance,a.asset)}</strong></div>
        </div>
        <details><summary>Detalle del balance</summary><div className="summary-list">
          <span>Saldo del portafolio<b>{money(a.walletBalance,a.asset)}</b></span>
          <span>PnL no realizado<b className={a.unrealizedPnl > 0 ? 'positive' : a.unrealizedPnl < 0 ? 'negative' : ''}>{signedMoney(a.unrealizedPnl,a.asset)}</b></span>
          <span>Margen de posiciones<b>{money(a.positionMargin,a.asset)}</b></span>
          {a.asset === data.settlementAsset && data.capital?.cashFreeCapital != null && <span title="Cash realizado autorizado, independiente del flotante; sujeto a la capacidad de cuenta.">Disponible V3<b>{money(data.capital.cashFreeCapital,a.asset)}</b></span>}
        </div></details>
      </section>)}</div>
      {!assets.length && <Empty>Balances no disponibles.</Empty>}
    </Card>
    <Card title="Posiciones abiertas V3" extra={<CloseAllButton positions={positions} mode={data.mode} asset={data.settlementAsset} busy={busy} action={action}/> }><PositionTable positions={positions.filter(p => !p.external)} close={close} busy={busy} /></Card>
    {data.mode === 'LIVE' && positions.some(p => p.external) && <Card title="Posiciones externas · sólo lectura"
      extra={<span className="context-help" tabIndex="0" title="Afectan los balances y seguridad Binance, no el resultado propio V3." aria-label="Posiciones externas">ⓘ</span>}>
      <PositionTable positions={positions.filter(p => p.external)} close={() => {}} busy="readonly" />
    </Card>}
    <Card title="Historial V3"><History /></Card>
  </div>;
}

function PositionTable({ positions, close, busy }) {
  const [selected,setSelected] = useState(null), [detailLoading,setDetailLoading] = useState(false), [detailError,setDetailError] = useState('');
  const detailRequest = useRef(0);
  useEffect(() => () => { detailRequest.current++; }, []);
  useEffect(() => {
    if (!selected) return;
    const current = positions.find(p => p.id === selected.id);
    if (current) setSelected(old => ({ ...old, ...current, entryContext: old.entryContext }));
    else if (['OPEN_PROTECTED','OPEN_UNPROTECTED','CLOSING','RECONCILING','PENDING_ENTRY'].includes(selected.status)) dismiss();
  }, [positions, selected?.id]);
  function dismiss() { detailRequest.current++; setSelected(null); setDetailLoading(false); setDetailError(''); }
  async function detail(p) {
    const request = ++detailRequest.current;
    setSelected(p); setDetailLoading(true); setDetailError('');
    try { const loaded = await api.get('/positions/'+p.id); if (request === detailRequest.current) setSelected(loaded); }
    catch (error) { if (request === detailRequest.current) setDetailError(error.message); }
    finally { if (request === detailRequest.current) setDetailLoading(false); }
  }
  return <><Table headers={['Contrato / lado','Tamaño / margen','Entrada / actual','PnL / ROI','SL / TP','Apalancamiento','Acciones']}
    rows={positions.map(p => <tr key={p.id}>
      <td><ContractLink symbol={p.symbol}/><BadgeGroup><Badge size="sm" tone={p.side === 'LONG' ? 'good' : 'danger'}>{p.side}</Badge><Badge size="sm">{p.external ? 'EXTERNA' : engineDisplayName(p.versionSnapshot?.strategyEngineVersion || p.policySnapshot?.strategyEngineVersion || '3')}</Badge></BadgeGroup><small>{p.settlementAsset} · {p.external ? 'Sólo lectura' : status(p.strategy)}</small><small>{status(p.status)}</small>{!p.external&&<ManagementBadges management={p.managementState}/>}</td>
      <td>{money(p.notional,p.settlementAsset)}<small>Margen: {money(p.margin,p.settlementAsset)}</small></td>
      <td>{price(p.entryPrice,p.tickSize)}<small title={p.mode === 'PAPER' ? 'Último precio del stream de velas 5m; proxy de valoración PAPER, no mark oficial Binance.' : 'Precio de marca confirmado en Binance.'}>{p.mode === 'LIVE' ? 'Marca' : 'Actual'}: {price(p.currentPrice,p.tickSize)}{!p.marketFresh && ' · último dato'}</small></td>
      <td className={Number(p.unrealizedPnl)>0?'positive':Number(p.unrealizedPnl)<0?'negative':''}>{signedMoney(p.unrealizedPnl,p.settlementAsset)}<small>ROI {percent(p.pnlPct)}</small></td>
      <td>{price(p.currentStop ?? p.stopPrice,p.tickSize)}<small>TP: {price(p.targetPrice,p.tickSize)}</small></td>
      <td>{p.leverage ? p.leverage+'x' : '—'}<small>{status(p.marginMode)}</small>{p.mode === 'LIVE' && p.liquidationPrice && <small>Liq.: {price(p.liquidationPrice,p.tickSize)}</small>}</td>
      <td><ButtonGroup><Button variant="small ghost" onClick={()=>detail(p)}>Detalle</Button>{!p.external && <Button variant="small danger" disabled={Boolean(busy)||!['OPEN_PROTECTED','OPEN_UNPROTECTED'].includes(p.status)} onClick={()=>window.confirm('¿Cerrar '+p.mode+' '+p.symbol+' '+p.side+' a mercado?')&&close(p)}>Cerrar</Button>}</ButtonGroup></td>
    </tr>)} empty="Sin posiciones abiertas." />
    {selected && (detailLoading || detailError ? <Modal title={selected.symbol+' · Detalle'} close={dismiss}>
      {detailLoading ? <SectionLoading text="Cargando operación…" /> : <SectionError message={detailError} retry={()=>detail(selected)} />}
    </Modal> : <PositionDetail position={selected} close={dismiss} />)}
  </>;
}

function History() {
  const [items,setItems]=useState([]),[pages,setPages]=useState(1),[error,setError]=useState(''),[loading,setLoading]=useState(true),[page,setPage]=useState(1),[selected,setSelected]=useState(null),[detailError,setDetailError]=useState(''),[detailLoading,setDetailLoading]=useState(false),[refreshKey,setRefreshKey]=useState(0);
  const detailRequest = useRef(0);
  useEffect(() => () => { detailRequest.current++; }, []);
  useEffect(()=>{
    let current=true, inFlight=false;
    setLoading(true);
    const refresh=async()=>{
      if(inFlight)return; inFlight=true;
      try { const result=await api.get('/history',{params:{page,pageSize:20}}); if(current){setItems(result.rows);setPages(result.pages);setError('');} }
      catch(error){if(current)setError(error.message);}
      finally{inFlight=false;if(current)setLoading(false);}
    };
    void refresh(); const timer=setInterval(()=>void refresh(),10000);
    return()=>{current=false;clearInterval(timer);};
  },[page,refreshKey]);
  function dismiss() { detailRequest.current++; setSelected(null); setDetailLoading(false); setDetailError(''); }
  async function detail(p) {
    const request = ++detailRequest.current; setSelected(p); setDetailLoading(true); setDetailError('');
    try { const loaded = await api.get('/positions/'+p.id); if (request === detailRequest.current) setSelected(loaded); }
    catch (e) { if (request === detailRequest.current) setDetailError(e.message); }
    finally { if (request === detailRequest.current) setDetailLoading(false); }
  }
  if(loading)return <SectionLoading text="Cargando historial…"/>;
  if(error)return <SectionError message={error} retry={()=>setRefreshKey(key=>key+1)}/>;
  return <><Table headers={['Fecha','Contrato / dirección','Resultado neto','Comisiones','Motivo','Detalle']} rows={items.map(p=><tr key={p.id}><td>{date(p.closedAt)}</td><td><b>{p.symbol}</b><small>{p.side} · {p.settlementAsset}</small><Badge size="sm">{engineDisplayName(p.versionSnapshot?.strategyEngineVersion || p.policySnapshot?.strategyEngineVersion || '3')}</Badge></td><td className={Number(p.netPnl)>0?'positive':Number(p.netPnl)<0?'negative':''}>{signedMoney(p.netPnl,p.settlementAsset)}</td><td>{money(p.fees,p.settlementAsset)}</td><td>{status(p.closeReason)}</td><td><Button variant="small ghost" onClick={()=>detail(p)}>Detalle</Button></td></tr>)} empty="Sin operaciones cerradas."/>
    <Pager page={page} pages={pages} setPage={setPage}/>
    {selected && (detailLoading || detailError ? <Modal title={selected.symbol+' · Detalle'} close={dismiss}>{detailLoading ? <SectionLoading text="Cargando operación…" /> : <SectionError message={detailError} retry={()=>detail(selected)} />}</Modal> : <PositionDetail position={selected} close={dismiss}/>)}
  </>;
}

export function StrategyVersionField({policy,setPolicy}) {
  return <label>Motor estratégico<select value={policy.strategyEngineVersion||"3"} onChange={event=>setPolicy(old=>({...old,strategyEngineVersion:event.target.value}))}>
    <option value="3">V3 Base</option><option value="3.1">V3 Pro</option>
  </select><small>Selección independiente por entorno. Misma lógica estratégica en PAPER y LIVE; no inicia operaciones.</small></label>;
}

function NumberField({ label, value, help, set, disabled = false, bounds }) {
  return (
    <label>
      {label}
      <input
        type="number"
        step="any"
        min={bounds?.min ?? bounds?.exclusiveMinimum}
        max={bounds?.max}
        disabled={disabled}
        value={value ?? ""}
        onChange={(event) => set(Number(event.target.value))}
      />
      <small>{help}</small>
      {bounds && <small>{bounds.exclusiveMinimum != null ? `Mayor que ${bounds.exclusiveMinimum}` : `Mínimo ${bounds.min ?? 0}`}{bounds.max != null ? ` · Máximo ${bounds.max}` : ""}</small>}
    </label>
  );
}

const glossaryGroups = [
  ['Uso cotidiano', [
    ['Binance Futures Trading Bot V3', 'Seleccione PAPER o LIVE, stablecoin, capital autorizado, perfil de riesgo y V3 Base o V3 Pro. Iniciar requiere cumplir todas las protecciones del motor.'],
    ['V3 Base / V3 Pro', 'Nombres visibles de los motores 3 y 3.1. El nombre no migra políticas existentes ni reescribe snapshots históricos.'],
    ['Decisiones', 'Explica oportunidades evaluadas, confirmaciones perdidas, score y motivos de descarte.'],
    ['Portafolio', 'Muestra posiciones abiertas y su gestión. Historial contiene los resultados de posiciones cerradas.'],
    ['Telegram operativo', 'Informa inicio, pausa, detención, incidentes, recuperación automática, aperturas confirmadas, parciales, break-even, trailing, cierres y bloqueos de riesgo. Los candidatos y descartes se consultan en Decisiones.'],
    ['Restaurar configuración predeterminada', 'Restaura únicamente parámetros del contexto activo con el motor detenido y sin posiciones propias abiertas. Conserva capital operativo, balances, historial y credenciales. Factory scanner: Top N 30 / Active Watch 8.'],
    ['Personalizado', 'Un campo de riesgo modificado manualmente deja de coincidir con el perfil seleccionado. Volver a seleccionar un preset restaura todos sus límites; no modifica scanner, estrategias ni motor.'],
    ['Recuperación de Market Data', 'El watchdog detecta datos stale y reconecta automáticamente. LIVE vuelve a RUNNING sólo después de validar datos frescos, reconciliación y protecciones.'],
  ]],
  [
    "Trading",
    [
      [
        "Margen",
        "Capital inmovilizado como garantía para mantener una posición.",
      ],
      [
        "Nocional",
        "Valor total de la exposición de una posición; puede ser mayor que el margen por efecto del leverage.",
      ],
      [
        "Leverage",
        "Relación entre exposición y margen. Reduce el margen necesario, pero no cambia el riesgo definido por el Stop Loss.",
      ],
      ["Take Profit", "Nivel o política usada para tomar beneficios."],
      ["Stop Loss", "Nivel de invalidación que limita la pérdida planificada."],
      [
        "R:R",
        "Relación entre beneficio esperado y riesgo asumido. Un R:R de 2 busca dos unidades de beneficio por cada unidad arriesgada.",
      ],
      [
        "Funding",
        "Pago periódico entre participantes de Futures. Puede ser un costo o un ingreso y no lo fija la aplicación.",
      ],
      [
        "Spread",
        "Diferencia entre el mejor precio comprador y vendedor; aproxima el costo inmediato de entrar o salir.",
      ],
      [
        "Slippage",
        "Diferencia entre el precio esperado y el precio real o simulado de ejecución.",
      ],
      [
        "Maker / Taker",
        "Maker agrega liquidez con una orden; Taker consume liquidez existente. Binance puede cobrar tarifas diferentes.",
      ],
    ],
  ],
  [
    "Riesgo y capital",
    [
      [
        "Capital asignado",
        "Límite de capital que el bot puede administrar. El resto de la cuenta queda fuera de su presupuesto.",
      ],
      [
        "Equity",
        "Capital actualizado: balance realizado más el resultado no realizado de posiciones abiertas.",
      ],
      [
        "Capital disponible",
        "Parte del capital asignado que aún puede utilizarse respetando margen y límites de riesgo.",
      ],
      [
        "Riesgo por operación",
        "Pérdida máxima planificada si una posición alcanza su Stop Loss.",
      ],
      [
        "Riesgo abierto total",
        "Suma del riesgo planificado de todas las posiciones abiertas.",
      ],
      [
        "Pérdida diaria/semanal",
        "Límite de pérdida del equity propio, incluidas pérdidas flotantes y costos, que bloquea entradas nuevas durante el período UTC.",
      ],
      [
        "Drawdown",
        "Caída del equity desde su máximo previo. El límite duro bloquea nuevas entradas.",
      ],
      [
        "Auto Compound",
        "Autoriza reinvertir sólo beneficio neto realizado propio. El flotante no amplía el presupuesto.",
      ],
      [
        "Correlación",
        "Medida de cuánto tienden a moverse juntos dos mercados. El motor reduce concentración entre posiciones similares.",
      ],
      ["Exposición direccional", "Riesgo acumulado hacia LONG o SHORT."],
      [
        "Concentración por estrategia",
        "Porción del riesgo asignada a una misma familia de setup.",
      ],
    ],
  ],
  [
    "Mercado y scanner",
    [
      [
        "Top N",
        "Cantidad de contratos elegibles que reciben análisis amplio multi-timeframe.",
      ],
      [
        "Active Watch",
        "Subconjunto dinámico con mayor potencial que recibe seguimiento intravela por WebSocket.",
      ],
      [
        "Régimen",
        "Clasificación explicable del contexto: tendencia alcista, bajista, lateral o sin dirección clara.",
      ],
      [
        "Confianza del régimen",
        "Fuerza de la evidencia para esa clasificación. No es probabilidad de ganar.",
      ],
      [
        "Opportunity Score",
        "Puntuación comparativa y explicable de una oportunidad. No es una probabilidad de éxito.",
      ],
      [
        "RSI",
        "Indicador de momentum que compara movimientos recientes; se usa especialmente en reversión a la media.",
      ],
      [
        "EMA",
        "Promedio móvil que da más peso a precios recientes y ayuda a describir tendencia y distancia del precio.",
      ],
      [
        "ATR",
        "Medida de movimiento típico o volatilidad; ayuda a adaptar stops y extensiones al mercado.",
      ],
    ],
  ],
  [
    "Estrategias",
    [
      [
        "Reversión a la media",
        "Busca un mercado lateral que se alejó de su comportamiento normal y empieza a regresar.",
      ],
      [
        "Retroceso en tendencia",
        "Comprueba cercanía a EMA20, estructura compatible y momentum a favor de tendencia. La regla actual no exige una corrección previa real.",
      ],
      [
        "Ruptura / Momentum",
        "Busca una salida de rango o nivel relevante con fuerza, volumen y una invalidación clara.",
      ],
    ],
  ],
  [
    "Performance",
    [
      [
        "R",
        "Resultado neto dividido por el riesgo inicial. +2R significa ganar dos veces lo planificado como riesgo.",
      ],
      [
        "MFE",
        "Máximo avance favorable alcanzado por una operación mientras estuvo abierta.",
      ],
      [
        "MAE",
        "Máximo movimiento adverso sufrido por una operación mientras estuvo abierta.",
      ],
      [
        "Profit Factor",
        "Suma de resultados netos positivos dividida por el valor absoluto de los negativos. Incluye los costes registrados y requiere una muestra suficiente.",
      ],
      [
        "Expectancy",
        "Resultado promedio esperado por operación según la muestra histórica; no garantiza resultados futuros.",
      ],
    ],
  ],
  [
    "Research y aprendizaje",
    [
      ["Champion", "Configuración productiva vigente."],
      [
        "Challenger",
        "Configuración candidata que debe reunir evidencia antes de poder reemplazar al Champion.",
      ],
      [
        "Shadow",
        "Evaluación hipotética que genera decisiones sin enviar órdenes ni abrir posiciones LIVE.",
      ],
      [
        "Backtest",
        "Simulación histórica que reproduce reglas usando datos pasados, fees y slippage.",
      ],
      [
        "Walk-forward",
        "Evaluación por ventanas: calibra en un período y valida en otro posterior fuera de muestra.",
      ],
      [
        "Training window",
        "Ventana histórica usada para calibración o selección de configuración.",
      ],
      [
        "Out-of-sample",
        "Datos no usados durante la calibración, reservados para evaluar generalización.",
      ],
      [
        "Decay / Half-life",
        "Da gradualmente más peso a resultados recientes sin descartar de golpe los antiguos.",
      ],
    ],
  ],
];

export function Glossary() {
  const [query, setQuery] = useState("");
  const normalized = query.trim().toLocaleLowerCase("es");
  return (
    <>
      <Card title="Ayuda y glosario">
        <p className="hint">
          Definiciones orientadas al uso de la aplicación. Ninguna métrica
          aislada implica rentabilidad ni reemplaza los límites de riesgo.
        </p>
        <label className="glossary-search">
          Buscar concepto
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Ej. riesgo, ATR, walk-forward…"
          />
        </label>
      </Card>
      {glossaryGroups.map(([group, entries]) => {
        const visible = entries.filter(
          ([term, explanation]) =>
            !normalized ||
            `${term} ${explanation}`
              .toLocaleLowerCase("es")
              .includes(normalized),
        );
        if (!visible.length) return null;
        return (
          <Card title={group} key={group} className="glossary-group">
            <div className="glossary-grid">
              {visible.map(([term, explanation]) => (
                <article key={term}>
                  <h3>{term}</h3>
                  <p>{explanation}</p>
                </article>
              ))}
            </div>
          </Card>
        );
      })}
      {normalized &&
        !glossaryGroups.some(([, entries]) =>
          entries.some(([term, explanation]) =>
            `${term} ${explanation}`
              .toLocaleLowerCase("es")
              .includes(normalized),
          ),
        ) && (
          <Empty>
            No se encontró ese concepto. Pruebe con una palabra más corta.
          </Empty>
        )}
    </>
  );
}

function ResetPaperModal({ config, action, busy, close }) {
  const [capital,setCapital]=useState(Number(config.paperInitialEquity)||1000), [asset,setAsset]=useState(config.settlementAsset), [confirmation,setConfirmation]=useState(''), [discard,setDiscard]=useState(false), [preview,setPreview]=useState(null), [error,setError]=useState('');
  useEffect(()=>{let current=true;api.get('/paper/reset-preview').then(x=>current&&setPreview(x)).catch(e=>current&&setError(e.message));return()=>{current=false;};},[]);
  return <Modal title="Reiniciar PAPER · eliminación definitiva" close={close}>
    <Alert tone="danger">Se eliminarán definitivamente todas las operaciones, posiciones, historial y aprendizaje de esta simulación. LIVE no será afectado.</Alert>
    {error&&<Alert tone="danger">{error}</Alert>}
    {!preview?<SectionLoading text="Preparando confirmación…"/>:<p className="hint">El motor debe estar detenido. El usuario y las conexiones se conservan.</p>}
    <div className="form-grid"><FormField label="Nuevo capital PAPER" help="Inicia saldo y presupuesto con este importe; PnL y drawdown vuelven a cero."><input type="number" min="1" value={capital} onChange={e=>setCapital(Number(e.target.value))}/></FormField><FormField label="Stablecoin"><select value={asset} onChange={e=>setAsset(e.target.value)}><option>USDC</option><option>USDT</option></select></FormField></div>
    {preview?.openPositions>0&&<label className="switch"><input type="checkbox" checked={discard} onChange={e=>setDiscard(e.target.checked)}/><span>Confirmo descartar {preview.openPositions} posiciones PAPER abiertas, sin simular una orden de cierre.</span></label>}
    <FormField label="Escriba RESET PAPER" help="La eliminación del historial no se puede deshacer desde la aplicación."><input value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="off"/></FormField>
    <Button variant="danger" disabled={Boolean(busy)||!preview||confirmation!=='RESET PAPER'||!(capital>0)||(preview.openPositions>0&&!discard)} onClick={()=>action('resetPaper',async()=>{await api.post('/paper/reset',{capital,settlementAsset:asset,confirmation,discardOpenPositions:discard});close();},'Simulación PAPER eliminada y reiniciada.')}>Eliminar simulación y reiniciar PAPER</Button>
  </Modal>;
}

export function Settings({ config, action, busy }) {
  const presets = config.riskProfiles || {};
  const [policy, setPolicy] = useState(config.policy || {}),
    [mode, setMode] = useState(config.mode || "PAPER"),
    [settlementAsset, setSettlementAsset] = useState(
      config.settlementAsset || "USDT",
    ),
    [keys, setKeys] = useState({ apiKey: "", apiSecret: "" }),
    [tg, setTg] = useState({ token: "", chatId: "", enabled: config.telegram?.enabled === true }),
    [diagnostic, setDiagnostic] = useState(null),
    [preflight, setPreflight] = useState(null),
    [resetModal, setResetModal] = useState(false),
    [restoreModal, setRestoreModal] = useState(false);
  useEffect(() => {
    setPolicy(config.policy || {});
    setMode(config.mode || "PAPER");
    setSettlementAsset(config.settlementAsset || "USDT");
    setPreflight(null);
  }, [config.revision]);
  useEffect(() => {setTg(old => ({...old,enabled:config.telegram?.enabled === true}));}, [config.telegram?.enabled]);
  const displayedProfile = presets[policy.riskProfile] && Object.entries(presets[policy.riskProfile]).every(([key,value])=>Number(policy[key])===value) ? policy.riskProfile : "CUSTOM";
  const dirty =
    mode !== config.mode ||
    settlementAsset !== config.settlementAsset ||
    JSON.stringify(policy) !== JSON.stringify(config.policy || {});
  const update = (key, value) => setPolicy((old) => ({ ...old, [key]: value }));
  const applicable = key => {const category=config.policyFields?.[key]?.category;return category === 'PAPER_ONLY' ? mode === 'PAPER' : category === 'LIVE_ONLY' ? mode === 'LIVE' : true;};
  const fieldBounds = (key) => {
    const limit = config.policyLimits?.[key];
    if (!limit) return undefined;
    const maximum = Math.min(limit.max ?? Infinity, limit.maxField ? Number(policy[limit.maxField]) : Infinity);
    return { ...limit, max: Number.isFinite(maximum) ? maximum : undefined };
  };
  const invalidPolicyFields = Object.keys(config.policyLimits || {}).filter(key => {
    const bounds = fieldBounds(key), value = Number(policy[key] ?? 0);
    return !Number.isFinite(value) || (bounds.integer && !Number.isInteger(value)) || (bounds.exclusiveMinimum != null && value <= bounds.exclusiveMinimum) || (bounds.min != null && value < bounds.min) || (bounds.max != null && value > bounds.max);
  });
  const access = config.configurationAccess || {};
  const editable = access.editable ?? (config.state === 'STOPPED' && !config.engineTransition);
  const canChangeMode = access.canChangeMode ?? editable;
  const canChangeSettlement = access.canChangeSettlement ?? editable;
  const reinvestEnabled = policy.reinvestmentMode ? policy.reinvestmentMode === 'AUTOMATIC' : policy.autoCompound !== false;
  const invalidLabels = invalidPolicyFields.map(key => [...limits, ...scannerFields].find(([field]) => field === key)?.[1].replace('USDT', settlementAsset) || key);
  const saveReason = busy ? 'Hay una operación en curso.' : !editable ? access.reason || 'Detenga el motor antes de editar la configuración.' : invalidPolicyFields.length ? `Revise los valores: ${invalidLabels.join(', ')}.` : !dirty ? 'No hay cambios pendientes.' : 'Listo para guardar.';
  return (
    <>
      {resetModal && <ResetPaperModal config={config} busy={busy} action={action} close={()=>setResetModal(false)}/>}
      {config.mode === 'LIVE' && <LivePreparation preflight={preflight} busy={busy} dirty={dirty} check={() => action('preflight', async () => setPreflight(await api.get('/live/preflight')), 'Comprobación LIVE completada.')} />}
      <fieldset className="configuration-fields" disabled={!editable || Boolean(busy)}>
      <Card
        title="Configuración básica"
        extra={
          <Badge tone={mode === "LIVE" ? "danger" : "paper"}>{mode}</Badge>
        }
      >
        {!editable && <Alert>{access.reason || 'Detenga el motor para editar la configuración.'}</Alert>}
        {dirty && (
          <div className="alert warn">
            Cambios sin guardar. Se aplican al próximo inicio.
          </div>
        )}
        <div className="form-grid">
          <label>
            Modo
            <select
              aria-label="Modo"
              value={mode}
              disabled={!canChangeMode}
              title={!canChangeMode ? access.contextChangeReason : undefined}
              onChange={(event) => {
                const selected=event.target.value;
                if(selected===config.mode)return;
                if(selected==='LIVE'&&!window.confirm('Cambiar a contexto LIVE de sólo lectura. Esto no inicia el motor ni autoriza órdenes. ¿Continuar?'))return;
                action('config',()=>api.put('/config',{mode:selected,confirmLive:selected==='LIVE'}),'Entorno cambiado. Datos reconstruidos.');
              }}
            >
              <option>PAPER</option>
              <option>LIVE</option>
            </select>
            <small>
              {canChangeMode ? 'PAPER simula; LIVE consulta la cuenta real. Configurar LIVE no habilita órdenes.' : access.contextChangeReason || 'Detenga el motor antes de cambiar el entorno.'}
            </small>
          </label>
          <label>
            Moneda de liquidación
            <select
              value={settlementAsset}
              disabled={!canChangeSettlement}
              title={!canChangeSettlement ? access.contextChangeReason : undefined}
              onChange={(event) => setSettlementAsset(event.target.value)}
            >
              <option value="USDC">USDC</option>
              <option value="USDT">USDT</option>
            </select>
            <small>
              {canChangeSettlement ? 'Define los contratos y la moneda de capital, riesgo y PnL.' : access.contextChangeReason || 'Detenga el motor antes de cambiar la moneda.'}
            </small>
          </label>
          <label>
            Perfil
            <select
              value={displayedProfile}
              onChange={(event) => {
                const name = event.target.value;
                setPolicy((old) => ({
                  ...old,
                  ...presets[name],
                  riskProfile: name,
                }));
              }}
            >
              <option value="CUSTOM" disabled>Personalizado</option>
              {Object.keys(presets).map((value) => (
                <option key={value} value={value}>{config.riskProfileLabels?.[value] || value}</option>
              ))}
            </select>
            <small>Aplica todos los límites del preset. Los cambios manuales se muestran como Personalizado.</small>
          </label>
          <StrategyVersionField policy={policy} setPolicy={setPolicy}/>
          {limits
            .filter(([key]) => basicLimitKeys.has(key) && applicable(key))
            .map(([key, label, help]) => (
              <NumberField
                key={key}
                  label={key === "allocatedCapital" && mode === "PAPER" ? `Capital inicial PAPER (${settlementAsset})` : label.replace("USDT", settlementAsset)}
                value={policy[key]}
                bounds={fieldBounds(key)}
                help={key === "allocatedCapital" && mode === "PAPER" ? "Capital inicial de la simulación. Para cambiarlo reinicie PAPER; guardar riesgo no cambia el saldo." : help}
                disabled={key === "allocatedCapital" && mode === "PAPER"}
                set={(value) => update(key, value)}
              />
            ))}
        </div>
        <label className="switch reinvestment-toggle">
          <span>Reinvertir ganancias
            <small title="El PnL flotante no se reinvierte. OFF mantiene el presupuesto base; el patrimonio real siempre limita cuánto puede operar.">Reinvertir automáticamente el beneficio neto realizado.</small>
          </span>
          <span className="toggle-control">
            <input type="checkbox" role="switch" aria-label="Reinvertir ganancias"
              checked={reinvestEnabled} aria-checked={reinvestEnabled}
              onChange={event => setPolicy(old => ({ ...old, reinvestmentMode: event.target.checked ? 'AUTOMATIC' : 'OFF', autoCompound: event.target.checked }))} />
            <span className="toggle-track" aria-hidden="true" />
            <b aria-hidden="true">{reinvestEnabled ? 'ON' : 'OFF'}</b>
          </span>
        </label>
        <div className="preset-summary">
          <span>
            Riesgo/operación <b>{policy.maxRiskPerTradePct ?? "—"}%</b>
          </span>
          <span>
            Riesgo total <b>{policy.maxTotalOpenRiskPct ?? "—"}%</b>
          </span>
          <span>
            Pérdida diaria <b>{policy.maxDailyLossPct ?? "—"}%</b>
          </span>
          <span>
            Drawdown máximo <b>{policy.maxDrawdownPct ?? "—"}%</b>
          </span>
        </div>
      </Card>
      <Card title="Riesgo" className="risk-settings">
        <p className="hint">
          Límites de pérdida y concentración. El leverage reduce margen requerido; no aumenta el presupuesto de riesgo.
        </p>
        <div className="form-grid">
          {limits
            .filter(([key]) => !basicLimitKeys.has(key) && applicable(key))
            .map(([key, label, help]) => (
              <NumberField
                key={key}
                label={label.replace("USDT", settlementAsset)}
                value={policy[key]}
                bounds={fieldBounds(key)}
                help={help}
                set={(value) => update(key, value)}
              />
            ))}
        </div>
        <div className="form-grid toggles">
          <label className="switch">
            <input
              type="checkbox"
              checked={Boolean(policy.shadowEnabled)}
              onChange={(event) =>
                update("shadowEnabled", event.target.checked)
              }
            />
            <span>
              Evaluación paralela
              <small>
                Evalúa una configuración candidata sin enviar órdenes ni crear
                posiciones LIVE.
              </small>
            </span>
          </label>
        </div>
      </Card>
      <Card title="Scanner"><div className="form-grid">          {scannerFields.filter(([key])=>applicable(key)).map(([key, label, help]) => (
            <NumberField
              key={key}
              label={label.replace("USDT", settlementAsset)}
              value={policy[key]}
              bounds={fieldBounds(key)}
              help={help}
              set={(value) => update(key, value)}
            />
          ))}
</div></Card>
      <StrategySettings policy={policy} setPolicy={setPolicy} />
      <Card title="Guardar configuración">
        <div className="button-row">
          <button
            className="button primary"
            disabled={Boolean(busy) || !editable || !dirty || invalidPolicyFields.length > 0}
            title={saveReason}
            onClick={() =>
              action(
                "config",
                () =>
                  api.put("/config", {
                    applyRiskProfile: displayedProfile === "CUSTOM" ? undefined : displayedProfile,
                    policy: mode !== config.mode ? {} : Object.fromEntries(Object.entries(policy).filter(([key]) => { const kind=config.policyFields?.[key]?.category; return kind === 'SHARED' || kind === 'PAPER_ONLY' && mode === 'PAPER' || kind === 'LIVE_ONLY' && mode === 'LIVE'; })),
                    mode,
                    settlementAsset,
                    confirmLive:
                      mode === "LIVE" && mode !== config.mode &&
                      window.confirm(
                        "¿Cambiar al contexto LIVE de sólo lectura?",
                      ),
                  }),
                "Configuración persistida.",
              )
            }
          >
            {busy === "config" ? "Guardando..." : "Guardar configuración"}
          </button>
          <span className="hint" role="status">{saveReason}</span>
        </div>
      </Card>
      </fieldset>
      <div className="grid two connection-cards">
        <Card className="connection-card" title={config.mode === "LIVE" ? "Binance LIVE" : "Conexión Binance (común)"} extra={<CredentialStatus connection={config.binance}/>}>
          <p className="hint connection-description">
            Credenciales cifradas. El diagnóstico valida Binance sin enviar órdenes.
          </p>
          <div className="form-grid">
            <label>
              API Key
              <input
                value={keys.apiKey}
                onChange={(event) =>
                  setKeys({ ...keys, apiKey: event.target.value })
                }
                autoComplete="off"
                placeholder={config.binance?.credentialsConfigured ? 'Guardada · completar sólo para reemplazar' : undefined}
              />
            </label>
            <label>
              API Secret
              <input
                type="password"
                value={keys.apiSecret}
                onChange={(event) =>
                  setKeys({ ...keys, apiSecret: event.target.value })
                }
                autoComplete="off"
                placeholder={config.binance?.credentialsConfigured ? 'Guardado · completar sólo para reemplazar' : undefined}
              />
            </label>
          </div>
          <div className="connection-actions">
          <div className="button-row">
            <button
              className="button"
              disabled={Boolean(busy) || !keys.apiKey.trim() || !keys.apiSecret.trim() || config.state !== "STOPPED"}
              onClick={() =>
                action(
                  "keys",
                  () => api.post("/binance", keys),
                  "Credenciales cifradas y guardadas.",
                )
              }
            >
              Guardar claves
            </button>
            <button
              className="button ghost"
              disabled={Boolean(busy)}
              onClick={() =>
                action(
                  "testBinance",
                  async () => setDiagnostic(await api.post("/binance/test")),
                  "Diagnóstico privado de sólo lectura completado.",
                )
              }
            >
              Diagnóstico read-only
            </button>
          </div>
          {diagnostic && <details><summary>Resultado de conexión</summary><div className="summary-list">{(diagnostic.checks || []).map((check,i) => <span key={i}>{check.name}<b>{check.ok != null ? check.ok ? 'Correcto' : 'No disponible' : ({ ONE_WAY:'Una dirección', HEDGE:'Hedge', SINGLE_ASSET:'Margen por moneda', MULTI_ASSET:'Margen multiactivo' })[check.value] || 'Sin confirmar'}</b></span>)}</div></details>}
          </div>
        </Card>
        <Card title="Telegram" className="connection-card" extra={<CredentialStatus connection={config.telegram}/>}>
          <p className="hint connection-description">
            Envía aperturas, gestión, cierres y alertas del motor.
          </p>
          <div className="form-grid">
            <label>
              Bot Token
              <input
                type="password"
                value={tg.token}
                autoComplete="off"
                placeholder={config.telegram?.credentialsConfigured ? 'Guardado · dejar vacío para conservar' : undefined}
                onChange={(event) =>
                  setTg({ ...tg, token: event.target.value })
                }
              />
            </label>
            <label>
              Chat ID
              <input
                value={tg.chatId}
                autoComplete="off"
                placeholder={config.telegram?.credentialsConfigured ? 'Guardado · dejar vacío para conservar' : undefined}
                onChange={(event) =>
                  setTg({ ...tg, chatId: event.target.value })
                }
              />
            </label>
            <label className="switch">
              <input
                type="checkbox"
                checked={tg.enabled}
                onChange={(event) =>
                  setTg({ ...tg, enabled: event.target.checked })
                }
              />
              <span>Activado</span>
            </label>
          </div>
          <div className="connection-actions"><div className="button-row">
            <button
              className="button"
              disabled={Boolean(busy) || !((tg.token.trim() && tg.chatId.trim()) || (!tg.token.trim() && !tg.chatId.trim() && config.telegram?.credentialsConfigured))}
              onClick={() =>
                action(
                  "tg",
                  () => api.post("/telegram", tg),
                  "Telegram configurado.",
                )
              }
            >
              Guardar Telegram
            </button>
            <button
              className="button ghost"
              disabled={Boolean(busy)}
              onClick={() =>
                action(
                  "tgTest",
                  () => api.post("/telegram/test"),
                  "Mensaje de prueba enviado.",
                )
              }
            >
              Enviar prueba
            </button>
          </div>
          </div>
        </Card>
      </div>
      <Card title="Mantenimiento / Restauración">
        <p className="hint">Restaura parámetros del bot. No borra historial, balances ni credenciales.</p>
        <Button variant="secondary" disabled={Boolean(busy)||!editable||Boolean(access.managedOpenPositions)||dirty} onClick={()=>setRestoreModal(true)}>Restaurar configuración predeterminada</Button>
        {dirty && <p className="hint">Guarde o descarte los cambios pendientes antes de restaurar.</p>}
      </Card>
      {config.mode === 'PAPER' && <Card title="Cuenta PAPER"><Metric label="Saldo del portafolio" value={money(config.paperBalance,config.settlementAsset)} help="Saldo simulado sin PnL no realizado; cambia por ejecuciones y funding."/><p className="hint">Borra toda la simulación PAPER y comienza una nueva cuenta simulada.</p><Button variant="danger" disabled={Boolean(busy)||config.state!=='STOPPED'} onClick={()=>setResetModal(true)}>Reiniciar PAPER</Button></Card>}
      {restoreModal && <Modal title="Restaurar configuración predeterminada" close={()=>setRestoreModal(false)}>
        <p>Se restaurará la configuración {config.mode} a sus valores predeterminados. No se borrarán balances, historial, credenciales ni resultados.</p>
        <p className="hint">Se conserva el capital operativo. El motor debe estar detenido, sin posiciones propias abiertas ni trabajos incompatibles.</p>
        <Button disabled={Boolean(busy)} onClick={()=>action('restoreDefaults',async()=>{await api.post('/config/restore-defaults',{mode:config.mode,revision:config.revision,confirmation:'RESTORE DEFAULTS'});setRestoreModal(false);},'Configuración predeterminada restaurada.')}>Confirmar restauración {config.mode}</Button>
      </Modal>}
    </>
  );
}

export default App;
