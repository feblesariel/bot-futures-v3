import React, { useCallback, useEffect, useState, useRef } from "react";
import { api, isSessionFailure } from "./api";
import { scannerRows } from "./scanner-view";
import {
  money,
  signedMoney,
  price,
  ratio,
  percent,
  date,
  status,
  num,
  setMoneyAsset,
  quantity,
  formatR,
  formatDuration,
  formatEntryReason,
  sizingExplanation,
} from "./format";
import { Card, MetricCard as Metric, EmptyState as Empty, Badge, DataTable as Table, LoadingState as SectionLoading, ErrorState as SectionError, Pagination as Pager, Button, Modal, Alert, FormField, AppShell, Sidebar, PageContainer, BadgeGroup, ButtonGroup } from './components/ui';

const pages = [
  ["center", "Centro de mando"],
  ["scanner", "Mercados"],
  ["portfolio", "Cartera"],
  ["settings", "Configuración"],
  ["help", "Ayuda"],
];
const limits = [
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
    "Evita concentrar toda la cartera en una sola familia de setup.",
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
  [
    "paperSlippagePct",
    "Slippage PAPER base (%)",
    "Deslizamiento mínimo desfavorable, antes del ajuste por spread, liquidez y volatilidad.",
  ],
];
const presets = {
  CONSERVATIVE: {
    maxRiskPerTradePct: 0.25,
    maxTotalOpenRiskPct: 0.75,
    maxDirectionalRiskPct: 0.5,
    maxStrategyRiskPct: 0.5,
    maxCorrelatedRiskPct: 0.5,
    maxSymbolRiskPct: 0.25,
    maxDailyLossPct: 1,
    maxWeeklyLossPct: 2,
    maxDrawdownPct: 5,
    maxLeverage: 2,
    maxOpenPositions: 2,
  },
  BALANCED: {
    maxRiskPerTradePct: 0.5,
    maxTotalOpenRiskPct: 1.5,
    maxDirectionalRiskPct: 1.1,
    maxStrategyRiskPct: 0.9,
    maxCorrelatedRiskPct: 0.9,
    maxSymbolRiskPct: 0.5,
    maxDailyLossPct: 2,
    maxWeeklyLossPct: 4,
    maxDrawdownPct: 8,
    maxLeverage: 3,
    maxOpenPositions: 3,
  },
  AGGRESSIVE: {
    maxRiskPerTradePct: 1,
    maxTotalOpenRiskPct: 3,
    maxDirectionalRiskPct: 2.2,
    maxStrategyRiskPct: 1.8,
    maxCorrelatedRiskPct: 1.8,
    maxSymbolRiskPct: 1,
    maxDailyLossPct: 3,
    maxWeeklyLossPct: 6,
    maxDrawdownPct: 12,
    maxLeverage: 5,
    maxOpenPositions: 4,
  },
};
const basicLimitKeys = new Set([
  "allocatedCapital",
  "maxLeverage",
  "maxOpenPositions",
]);

function engineControls(d, busy) {
  const state = d.engineState || d.state;
  const transitioning = Boolean(d.engineTransition) || ['STARTING', 'STOPPING'].includes(state);
  const liveDisabled = d.mode === 'LIVE' && (d.liveAvailability === 'DISABLED_BY_SERVER' || d.liveAvailable === false || d.privateValidationRequired);
  const startReason = busy ? 'Hay una operación en curso.' : transitioning ? 'El motor está en transición.' : state === 'RUNNING' ? 'El motor ya está en marcha.' : liveDisabled ? 'Inicio LIVE deshabilitado en el servidor.' : d.policyValidation?.valid === false ? 'Revise la política en Configuración.' : d.mode === 'LIVE' && d.capital?.state === 'RISK_LOCKED' ? d.capital.reason || 'Entradas bloqueadas por riesgo.' : d.mode === 'LIVE' && !(Number(d.policy?.allocatedCapital) > 0) ? 'Asigne capital a V3 antes de iniciar.' : null;
  return {
    state, liveDisabled,
    displayState: busy === 'start' ? 'STARTING' : busy === 'pause' ? 'PAUSING' : busy === 'stop' ? 'STOPPING' : d.engineTransition || state,
    start: !startReason && ['STOPPED', 'PAUSED', 'DEGRADED', 'ERROR', 'RECONCILING'].includes(state),
    pause: !busy && !transitioning && state === 'RUNNING',
    stop: !busy && !transitioning && state !== 'STOPPED',
    startReason,
  };
}

function Login({ onLogin }) {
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
        <h1>Trading Bot V3</h1>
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
      <h1>Preparando Trading Bot V3</h1>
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
        <h1>No se pudo cargar Trading Bot V3</h1>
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

function FirstRunWizard({ config, complete, busy }) {
  const [step, setStep] = useState(0),
    [asset, setAsset] = useState("USDC"),
    [capital, setCapital] = useState(5000),
    [profile, setProfile] = useState("BALANCED");
  const selected = presets[profile];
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
                  <option key={value}>{value}</option>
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
              Perfil <b>{profile}</b>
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
                  policy: {
                    ...config.policy,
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
  const [authed, setAuthed] = useState(
      Boolean(sessionStorage.getItem("v3_token")),
    ),
    [page, setPage] = useState("center"),
    [data, setData] = useState(null),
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
        if (lastContext.current !== nextContext) { contextEpoch.current++; setRows({}); lastContext.current = nextContext; }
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
            <strong>Trading Bot</strong>
            <small>Autonomous</small>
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
            <div className="eyebrow">TRADING BOT V3 AUTONOMOUS</div>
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
                  action={action}
                  settlementAsset={c.settlementAsset || "USDT"}
                />
              ))}
            {page === "portfolio" &&
              (rowLoading.portfolio && !rows.portfolio ? (
                <SectionLoading text="Reconstruyendo cartera…" />
              ) : rowError.portfolio ? (
                <SectionError message={rowError.portfolio} />
              ) : (
                <Portfolio
                  key={c.mode+':'+c.settlementAsset}
                  data={
                    rows.portfolio || { mode: c.mode, capital: risk, portfolio, positions }
                  }
                  close={close}
                  busy={busy}
                />
              ))}
            {page === "settings" && (
              <Settings key={c.mode} config={c} action={action} busy={busy} />
            )}
            {page === "help" && <Glossary />}
          </>
        )}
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

function CommandCenter({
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
    { label: 'Balance de margen', value: money(account.marginBalance), help: 'Saldo de cartera más PnL no realizado de la cuenta, incluidas posiciones externas en LIVE. Moneda seleccionada.' },
    { label: 'PnL no realizado V3', value: signedMoney(risk.unrealizedPnl), tone: pnlTone(risk.unrealizedPnl), help: 'Valoración actual de posiciones propias abiertas; no descuenta costos futuros ni incluye externas.' },
    { label: 'PnL realizado hoy V3', value: signedMoney(account.realizedPnlToday), tone: pnlTone(account.realizedPnlToday), help: 'Ejecuciones propias de hoy UTC, incluidas parciales, menos comisiones registradas hoy. Funding separado.' },
    { label: 'Disponible V3', value: money(risk.cashFreeCapital), sub: risk.freeCapital != null && risk.cashFreeCapital != null && Number(risk.freeCapital) + .005 < Number(risk.cashFreeCapital) ? `Utilizable: ${money(risk.freeCapital)}` : undefined, help: 'Capital realizado y autorizado, menos margen propio reservado a precio de entrada. El flotante no genera cash; pérdidas flotantes y disponibilidad Binance pueden limitar cuánto es utilizable.' },
    { label: 'Riesgo abierto', value: money(risk.openRisk), sub: `Límite ${money(((risk.riskBasis || 0) * (p.maxTotalOpenRiskPct || 0)) / 100)}`, help: `Riesgo propio V3. LONG: ${money(portfolio.longRisk)} · SHORT: ${money(portfolio.shortRisk)}. Las externas se evalúan por separado.` },
    { label: d.mode === 'LIVE' ? 'Posiciones V3' : 'Posiciones', value: `${risk.ownPositionCount ?? positions.filter(p => !p.external).length} / ${p.maxOpenPositions || '—'}`, help: 'Posiciones propias abiertas y máximo permitido.' },
  ];
  return (
    <>
      <div className="metrics command-metrics">
        {primaryMetrics.map(metric => <Metric key={metric.label} {...metric} />)}
      </div>
      <div className="metrics command-metrics">
        <Metric
          label="Mercados"
          value={`${d.scan?.eligible || 0} elegibles`}
          sub={`${d.scan?.total || 0} descubiertos`}
        />
        <Metric label="Active Watch" value={d.scan?.watchlist?.length || 0} />
        <Metric label="Oportunidades en evaluación" value={d.opportunityCounts?.activeTheses ?? '—'} help="Setups detectados y persistidos, todavía vigentes y sin ejecución final. No son órdenes ni garantías de entrada; puede haber evaluaciones pendientes o recuperación tras un reinicio." />
        <Metric label="Aprendizaje"
          value={({ ACTIVE: 'Activo', COLLECTING: 'Recolectando', NO_DATA: 'Sin datos', UNAVAILABLE: 'No disponible' })[d.learning?.state] || 'Actualizando'}
          sub={d.learning?.sampleCount != null ? `${d.learning.sampleCount} operaciones${d.learning.state === 'COLLECTING' ? ` · ${d.learning.largestStrategySample} / ${d.learning.minimumSampleSize} por estrategia` : ''}` : undefined}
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
          {controls.liveDisabled && <div className="engine-notice"><span>Inicio LIVE deshabilitado</span><Button variant="small ghost" onClick={() => setPage('settings')}>Ver preparación</Button></div>}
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
              className="button ghost"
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
          <div className="metrics compact">
            <Metric label="Últimos 7 días" value={signedMoney(performance.days7?.netPnl)} tone={pnlTone(performance.days7?.netPnl)} help="Neto completo de operaciones cerradas en los últimos 7 días; incluye sus comisiones y funding." />
            <Metric label="Últimos 30 días" value={signedMoney(performance.days30?.netPnl)} tone={pnlTone(performance.days30?.netPnl)} help="Neto completo de operaciones cerradas en los últimos 30 días; incluye sus comisiones y funding." />
            <Metric label="Drawdown" value={percent(performance.botDrawdownPct ?? risk.drawdownPct)} help="Caída desde el máximo patrimonial propio de V3. Incluye flotante; no compara saldo Binance con asignación." />
            <Metric label="Comisiones hoy" value={money(account.feesToday)} help="Comisiones de ejecuciones propias registradas hoy UTC, incluidas entradas y cierres parciales." />
          </div>
          <details className="performance-detail"><summary>Detalle del rendimiento</summary>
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
        <div className="chips">
          {(d.scan?.watchlist || []).map((item) => (
            <span className="chip" key={item.symbol}>
              {item.symbol} <b>{item.watchPriorityScore}</b>
            </span>
          ))}
          {!d.scan?.watchlist?.length && (
            <Empty>El motor aún no construyó la watchlist dinámica.</Empty>
          )}
        </div>
      </Card>
      <Card title="Posiciones abiertas">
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

function Scanner({ data = {}, market = {}, refresh, busy, action, settlementAsset = "USDT" }) {
  const [page, setPage] = useState(1),
    pageSize = 25,
    marketRows = scannerRows(data),
    pages = Math.max(1, Math.ceil(marketRows.length / pageSize)),
    visibleRows = marketRows.slice((page - 1) * pageSize, page * pageSize);
  const watch = new Map(
    (data.watchlist || []).map((item) => [item.symbol, item]),
  );
  const scores = new Map(marketRows.map(row => [row.symbol, row.watchScore]));
  const reconnectNeeded = ['DISCONNECTED', 'STALE', 'ERROR'].includes(market.state);
  useEffect(() => setPage(1), [data.cycleId, settlementAsset]);
  return (
    <>
      <Card
        title={`Mercados Futures · ${settlementAsset}`}
        className="markets-scanner"
        extra={
          <div className="button-row">
            {reconnectNeeded && <button
              className="button small ghost"
              disabled={Boolean(busy) || Number(market.retryAfterMs) > 0 || (!market.watched?.length && !market.recoveryPending)}
              title={Number(market.retryAfterMs) > 0 ? `Reintento automático en ${Math.ceil(market.retryAfterMs / 1000)} s.` : !market.watched?.length && !market.recoveryPending ? 'Inicie el motor para observar mercados.' : 'Recuperar la conexión de datos. La reconexión automática sigue activa.'}
              onClick={() =>
                action(
                  "reconnect",
                  () => api.post("/market/reconnect"),
                  "Recuperación de conexión solicitada.",
                )
              }
            >
              {busy === "reconnect"
                ? "Reconectando..."
                : "Reconectar"}
            </button>}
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
        <div className="chips">
          {[...watch.values()].map((item) => (
            <span className="chip active" key={item.symbol}>
              {item.symbol} <b>{ratio(scores.get(item.symbol))}</b>
            </span>
          ))}
        </div>
        <Table
          headers={[
            "Contrato",
            "Activo / liquidación",
            "Volumen 24 h",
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
                <div className="market-symbol"><b>{row.symbol}</b>
                </div>
              </td>
              <td>
                {row.baseAsset || "—"} /{" "}
                {row.settlementAsset || row.quoteAsset || settlementAsset}
              </td>
              <td>{money(row.quoteVolume)}</td>
              <td>{percent(row.spreadPct)}</td>
              <td>{percent(Number(row.funding) * 100)}</td>
              <td>{status(data.regimes?.[row.symbol]?.name)}</td>
              <td>{data.regimes?.[row.symbol]?.confidence ?? "—"}/100</td>
              <td>{ratio(row.watchScore)}</td>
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

function Portfolio({ data, close, busy }) {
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
          <span>Saldo de cartera<b>{money(a.walletBalance,a.asset)}</b></span>
          <span>PnL no realizado<b className={a.unrealizedPnl > 0 ? 'positive' : a.unrealizedPnl < 0 ? 'negative' : ''}>{signedMoney(a.unrealizedPnl,a.asset)}</b></span>
          <span>Margen de posiciones<b>{money(a.positionMargin,a.asset)}</b></span>
          {a.asset === data.settlementAsset && data.capital?.cashFreeCapital != null && <span title="Cash realizado autorizado, independiente del flotante; sujeto a la capacidad de cuenta.">Disponible V3<b>{money(data.capital.cashFreeCapital,a.asset)}</b></span>}
        </div></details>
      </section>)}</div>
      {!assets.length && <Empty>Balances no disponibles.</Empty>}
    </Card>
    <Card title="Posiciones abiertas V3"><PositionTable positions={positions.filter(p => !p.external)} close={close} busy={busy} /></Card>
    {data.mode === 'LIVE' && positions.some(p => p.external) && <Card title="Posiciones externas · sólo lectura"
      extra={<span className="context-help" tabIndex="0" title="Afectan los balances y seguridad Binance, no el resultado propio V3." aria-label="Posiciones externas">ⓘ</span>}>
      <PositionTable positions={positions.filter(p => p.external)} close={() => {}} busy="readonly" />
    </Card>}
    <Card title="Historial V3"><History /></Card>
  </div>;
}

function EntryExplanation({ position }) {
  if (position.external || position.managedByBot === false || position.strategy === 'IMPORTED') return null;
  const context = position.entryContext || position.thesis || {};
  const entry = context.opportunity;
  const plan = context.allocation || {};
  const raw = Array.isArray(entry?.reasons) ? entry.reasons : entry?.reasons?.items || [];
  const reasons = raw.map(formatEntryReason).filter(Boolean);
  const sizing = plan.sizing, post = context.postFillRisk;
  const trace = entry?.featuresSnapshot?.setupTrace || entry?.setupTrace;
  const detailMoney = v => v == null ? 'No disponible' : money(v, position.settlementAsset);
  return <section className="entry-explanation">
    <h3>Por qué abrió esta operación</h3>
    {!entry || !Object.keys(entry).length ? <p className="hint">Contexto de entrada no disponible en este registro.</p> : <>
      <div className="entry-context"><Badge size="sm">{status(entry.regime)}</Badge><span>Score al entrar <b>{entry.score != null ? num(entry.score)+' / 100' : '—'}</b></span></div>
      {reasons.length > 0 && <div className="entry-signal"><h4>Señal detectada</h4><p>{reasons[0]}</p></div>}
      {reasons.length > 1 && <><h4>Factores principales</h4><ul className="entry-reasons">{reasons.slice(1).map((reason,i) => <li key={i}><span aria-hidden="true">✓</span> {reason}</li>)}</ul></>}
      <div className="entry-plan">{[
        ['Riesgo inicial', detailMoney(position.initialRiskUsd ?? plan.riskUsd)],
        ['Stop inicial', price(position.stopPrice ?? entry.stopPrice ?? entry.invalidationPrice,position.tickSize)],
        ['Objetivo inicial', price(position.targetPrice ?? entry.targetCandidates?.[0] ?? entry.targetPrice,position.tickSize)]
      ].map(([label,value]) => <div key={label}><span>{label}</span><b>{value}</b></div>)}</div>
      <p className="hint">{sizingExplanation(sizing, entry.direction)}</p>
      <details><summary>Detalle de señal, score y sizing</summary>
        <div className="summary-list">
          <span>Señal detectada<b>{date(entry.createdAt || entry.timestamp)}</b></span>
          <span>Entrada de referencia<b>{price(entry.entryReference,position.tickSize)}</b></span>
          <span>R:R inicial<b>{num(entry.expectedRR)}</b></span>
          <span>Capital usado como base de riesgo<b>{detailMoney(sizing?.riskBasis)}</b></span>
          <span>Riesgo antes de multiplicadores<b>{detailMoney(sizing?.riskBeforeMultipliersUsd)}</b></span>
          <span>Riesgo solicitado<b>{detailMoney(sizing?.requestedRiskUsd)}</b></span>
          <span>Riesgo solicitado sobre la base<b>{sizing ? percent(sizing.requestedRiskPct) : 'No disponible'}</b></span>
          <span>Riesgo autorizado antes del fill<b>{detailMoney(sizing?.authorizedRiskUsd)}</b></span>
          <span>Riesgo efectivo sobre la base<b>{sizing ? percent(sizing.effectiveRiskPct) : 'No disponible'}</b></span>
          <span>Fracción concedida / solicitada<b>{sizing ? percent(sizing.effectiveRiskFraction*100) : 'No disponible'}</b></span>
          <span>Fracción mínima exigida<b>{sizing ? percent(sizing.minimumEffectiveRiskFraction*100) : 'No disponible'}</b></span>
          <span>Margen utilizable al dimensionar<b>{detailMoney(sizing?.freeCapital)}</b></span>
          <span>Riesgo inicial hasta SL tras el fill<b>{detailMoney(post?.actualRisk ?? position.initialRiskUsd)}</b></span>
          <span>Base de riesgo tras costos del fill<b>{detailMoney(post?.riskBasisAfterFill)}</b></span>
          <span>Limitante<b>{sizing ? status(sizing.bindingConstraint) : 'No disponible'}</b></span>
        </div>
        {sizing && <><small>Código: {sizing.bindingConstraint}. El riesgo al SL excluye fees y gaps futuros.</small><div className="summary-list">{Object.entries(sizing.budgets || {}).map(([key,value]) => <span key={key}>{status(key)} · riesgo permitido<b>{detailMoney(value)}</b></span>)}{Object.entries(sizing.multipliers || {}).map(([key,value]) => <span key={key}>Multiplicador {status(key)}<b>{num(value,3)}x</b></span>)}</div></>}
        <h4>Score al decidir · ranking, no probabilidad</h4>
        <div className="summary-list">{Object.entries(entry.scoreBreakdown || {}).filter(([,value]) => typeof value === 'number').map(([key,value]) => <span key={key}>{status(key)}{entry.scoreBreakdown?.componentSources?.[key] === 'FAMILY_CONSTANT' ? ' · referencia de familia' : ''}<b>{num(value,3)}</b></span>)}</div>
        {entry.learning && <><p className="hint">Learning: {entry.learning.sample} operaciones únicas en {entry.learning.overlappingContextCount} contextos superpuestos. No son muestras independientes.</p><div className="summary-list">{(entry.learning.contextEvidence || []).map(item => <span key={item.key}>{item.key}<b>n={item.count} · peso={num(item.weightSum)} · ESS={num(item.effectiveSampleSize)}</b></span>)}</div></>}
        {plan.exposure?.pairs?.length > 0 && <><h4>Correlación al decidir</h4><div className="summary-list">{plan.exposure.pairs.map((pair,i) => <span key={i}>{pair.symbol} · posición {pair.positionId ?? 'No disponible'}<b>{pair.correlation == null ? status(pair.status) : num(pair.correlation,4)} · n={pair.sample}{pair.conservativeAssumption ? ' · supuesto conservador' : ''}</b></span>)}</div></>}
        {trace && <><h4>Trayectoria del setup · diagnóstico</h4><div className="summary-list">{[['Etapa',status(trace.stage)],['Tendencia observada',date(trace.trendDetectedAt)],['Corrección observada',date(trace.pullbackStartedAt)],['Recuperación observada',date(trace.confirmationTimestamp)],['Confirmación de señal',date(trace.triggerTimestamp)],['Profundidad observada',price(trace.maxPullbackDepth,position.tickSize)],['Volumen candidato',num(trace.candidateVolumeRatio)],['Volumen recuperación',num(trace.recoveryVolumeRatio)],['Volumen trigger',num(trace.triggerVolumeRatio)]].map(([label,value]) => <span key={label}>{label}<b>{value}</b></span>)}</div></>}
      </details>
    </>}
  </section>;
}

function PositionDetail({ position: p, close }) {
  const closed = p.status === 'CLOSED', external = p.external || p.managedByBot === false || p.strategy === 'IMPORTED';
  const duration = p.openedAt && (closed ? p.closedAt : true) ? (new Date(closed ? p.closedAt : Date.now()) - new Date(p.openedAt)) / 1000 : null;
  const pnl = closed ? p.netPnl : p.unrealizedPnl;
  const historical = p.historicalSize || {};
  const exitRules = p.policySnapshot?.strategyPolicies?.[p.strategy] || p.policySnapshot?.exitRules?.[p.strategy] || {};
  const historicalMoney = value => value == null ? 'No disponible' : money(value,p.settlementAsset);
  const initialLeverage = historical.leverage == null ? 'No disponible' : historical.leverage+'x';
  const groups = [
    [closed ? 'Tamaño histórico de entrada' : 'Tamaño y margen', [[closed ? 'Nocional inicial' : 'Tamaño',closed ? historicalMoney(historical.notional) : money(p.notional,p.settlementAsset)], [closed ? 'Margen inicial' : 'Margen',closed ? historicalMoney(historical.margin) : money(p.margin,p.settlementAsset)], [closed ? 'Cantidad inicial' : 'Cantidad restante',closed && historical.quantity == null ? 'No disponible' : quantity(closed ? historical.quantity : p.remainingQuantity ?? p.quantity,p.stepSize)], [closed ? 'Leverage inicial' : 'Apalancamiento',closed ? initialLeverage : p.leverage ? p.leverage+'x' : '—'], ['Tipo de margen',status(p.marginMode)]]],
    ['Mercado', [[closed ? 'Entrada media confirmada' : 'Entrada',closed && historical.entryPrice == null ? 'No disponible' : price(closed ? historical.entryPrice : p.entryPrice,p.tickSize)], [closed ? 'Salida media confirmada' : p.mode === 'LIVE' ? 'Precio de marca' : 'Precio actual',closed && historical.averageExitPrice == null ? 'No disponible' : price(closed ? historical.averageExitPrice : p.markPrice ?? p.currentPrice,p.tickSize)], ['Liquidación',p.mode === 'PAPER' ? '—' : price(p.liquidationPrice,p.tickSize)]]],
    ['Protección', [['SL',price(p.currentStop ?? p.stopPrice,p.tickSize)], ['TP',price(p.targetPrice,p.tickSize)], ...(closed ? [['Motivo de cierre',status(p.closeReason)]] : [])]],
    ...(!external ? [['Costos', [['Comisiones',money(p.fees,p.settlementAsset)], ['Funding',signedMoney(p.funding,p.settlementAsset)]]]] : []),
    ['Tiempo', [['Apertura',date(p.openedAt)], ['Duración',formatDuration(duration)], ...(closed ? [['Cierre',date(p.closedAt)]] : [])]],
  ];
  return <Modal title={p.symbol+' · '+(external ? 'Externa / sólo lectura' : closed ? 'Operación cerrada' : 'Posición V3')} close={close}>
    <div className="position-identity"><BadgeGroup><Badge size="sm" tone={p.side === 'LONG' ? 'good' : 'danger'}>{p.side}</Badge><Badge size="sm">{external ? 'EXTERNA · READ ONLY' : 'V3'}</Badge><Badge size="sm">{status(p.status)}</Badge><Badge size="sm">{p.mode} · {p.settlementAsset}</Badge></BadgeGroup>{!external && <p>{status(p.strategy)}</p>}</div>
    <div className="position-headline metrics">
      <Metric label={closed ? 'Resultado neto' : 'PnL no realizado'} value={signedMoney(pnl,p.settlementAsset)} tone={pnl>0?'positive':pnl<0?'negative':''}/>
      {!closed && <Metric label="ROI sobre margen" value={percent(p.pnlPct)}/>}
      {!external && <Metric label={closed ? 'Resultado R' : 'R actual'} value={formatR(closed ? p.realizedR : p.currentR)}/>}
    </div>
    <div className="position-groups">{groups.map(([title,fields]) => <section key={title}><h3>{title}</h3><dl>{fields.map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl></section>)}</div>
    {external ? <p className="hint">Posición externa a V3. No se administra ni se incluye en sus resultados.</p> : <EntryExplanation position={p} />}
    {!external && <details><summary>Recorrido de la operación</summary><div className="summary-list">
      <span>Cantidad inicial<b>{historical.quantity == null ? 'No disponible' : quantity(historical.quantity,p.stepSize)}</b></span>
      <span>Cantidad cerrada<b>{historical.closedQuantity == null ? 'No disponible' : quantity(historical.closedQuantity,p.stepSize)}</b></span>
      <span>Cantidad restante<b>{quantity(p.remainingQuantity,p.stepSize)}</b></span>
      <span>Nocional inicial<b>{historicalMoney(historical.notional)}</b></span>
      <span>Margen inicial<b>{historicalMoney(historical.margin)}</b></span>
      <span>Leverage inicial<b>{initialLeverage}</b></span>
      <span>Time stop del plan<b>{exitRules.timeStopHours == null ? 'No disponible' : exitRules.timeStopHours+' h (sólo con R<0,25)'}</b></span>
      <span>Parcial tomada<b>{p.partialTaken ? 'Sí' : 'No'}</b></span>
      <span>Último precio de salida<b>{price(p.exitPrice,p.tickSize)}</b></span>
      <span title="Máximo resultado favorable observado">MFE<b>{money(p.mfe,p.settlementAsset)}</b></span>
      <span title="Máximo movimiento adverso observado">MAE<b>{money(p.mae,p.settlementAsset)}</b></span>
    </div><div className="summary-list">{(p.exitState?.stopUpdates || []).map((update,i) => <span key={'stop'+i}>{status(update.reason)} · {date(update.at)}<b>{price(update.price,p.tickSize)}</b></span>)}{(historical.exits || []).map((fill,i) => <span key={'fill'+i}>Salida {i+1} · {date(fill.at)}<b>{quantity(fill.quantity,p.stepSize)} @ {price(fill.price,p.tickSize)}</b></span>)}</div><p className="hint">Margen inicial: nocional de entrada / leverage confirmado. Fuente: {historical.source || 'No disponible'}. Los datos históricos ausentes no se reconstruyen desde el mercado actual.</p></details>}
  </Modal>;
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
      <td><b>{p.symbol}</b><BadgeGroup><Badge size="sm" tone={p.side === 'LONG' ? 'good' : 'danger'}>{p.side}</Badge><Badge size="sm">{p.external ? 'EXTERNA' : 'V3'}</Badge></BadgeGroup><small>{p.settlementAsset} · {p.external ? 'Sólo lectura' : status(p.strategy)}</small><small>{status(p.status)}</small></td>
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
  return <><Table headers={['Fecha','Contrato / dirección','Resultado neto','Comisiones','Motivo','Detalle']} rows={items.map(p=><tr key={p.id}><td>{date(p.closedAt)}</td><td><b>{p.symbol}</b><small>{p.side} · {p.settlementAsset}</small></td><td className={Number(p.netPnl)>0?'positive':Number(p.netPnl)<0?'negative':''}>{signedMoney(p.netPnl,p.settlementAsset)}</td><td>{money(p.fees,p.settlementAsset)}</td><td>{status(p.closeReason)}</td><td><Button variant="small ghost" onClick={()=>detail(p)}>Detalle</Button></td></tr>)} empty="Sin operaciones cerradas."/>
    <Pager page={page} pages={pages} setPage={setPage}/>
    {selected && (detailLoading || detailError ? <Modal title={selected.symbol+' · Detalle'} close={dismiss}>{detailLoading ? <SectionLoading text="Cargando operación…" /> : <SectionError message={detailError} retry={()=>detail(selected)} />}</Modal> : <PositionDetail position={selected} close={dismiss}/>)}
  </>;
}

function StrategySettings({ policy, setPolicy }) {
  const update = (name, key, value) =>
    setPolicy((old) => ({
      ...old,
      strategyPolicies: {
        ...old.strategyPolicies,
        [name]: { ...old.strategyPolicies?.[name], [key]: value },
      },
    }));
  const strategies = [
    ["MEAN_REVERSION", "Reversión a la media"],
    ["TREND_PULLBACK", "Retroceso en tendencia"],
    ["BREAKOUT", "Ruptura / momentum"],
  ];
  const explanations = {
    MEAN_REVERSION: [
      "Mercados laterales clasificados como rango.",
      "Un extremo RSI que empieza a revertir.",
      "Estructura rota, candidato vencido o cambio de régimen.",
      "Objetivo, parcial, break-even y trailing configurables.",
    ],
    TREND_PULLBACK: [
      "Tendencia clara en 1h/4h.",
      "Precio cerca de EMA20, estructura compatible y momentum a favor. El detalle registra si hubo un retroceso previo real.",
      "Swing relevante más un buffer de volatilidad ATR.",
      "Horizonte y trailing propios de una operación tendencial.",
    ],
    BREAKOUT: [
      "Compresión seguida por una ruptura relevante.",
      "Expansión, volumen y fuerza sin perseguir un movimiento tardío.",
      "Regreso detrás del nivel roto.",
      "Parcial, break-even, trailing y cierre por tiempo.",
    ],
  };
  return (
    <Card title="Estrategias">
      {strategies.map(([name, label]) => {
        const value = policy.strategyPolicies?.[name] || {};
        return (
          <section className="strategy-option" key={name}>
            <label className="switch">
              <input type="checkbox" checked={Boolean(value.enabled)} onChange={event => update(name, 'enabled', event.target.checked)} />
              <span>{label}<small>{explanations[name][0]}</small></span>
            </label>
            <details><summary>Parámetros avanzados</summary>
            <div className="strategy-explanation">
              <p>
                <b>Cuándo se usa:</b> {explanations[name][0]}
              </p>
              <p>
                <b>Qué busca:</b> {explanations[name][1]}
              </p>
              <p>
                <b>Qué la invalida:</b> {explanations[name][2]}
              </p>
              <p>
                <b>Gestión de salida:</b> {explanations[name][3]}
              </p>
            </div>
            <div className="form-grid strategy-grid">
              {name === "MEAN_REVERSION" && (
                <>
                  <label className="switch">
                    <input
                      type="checkbox"
                      checked={Boolean(value.dynamicEnabled)}
                      onChange={(event) =>
                        update(name, "dynamicEnabled", event.target.checked)
                      }
                    />
                    <span>
                      Dynamic RSI
                      <small>
                        Usa trails distintos según la profundidad del extremo.
                        Desactivado utiliza Fixed Trail.
                      </small>
                    </span>
                  </label>
                  <NumberField
                    label="Sobrecompra"
                    value={value.overbought}
                    help="Entrada a zona para candidato SHORT."
                    set={(v) => update(name, "overbought", v)}
                  />
                  <NumberField
                    label="Sobreventa"
                    value={value.oversold}
                    help="Entrada a zona para candidato LONG."
                    set={(v) => update(name, "oversold", v)}
                  />
                  <NumberField
                    label="Umbral SHORT medio"
                    value={value.shortMediumThreshold}
                    help="Desde este RSI se exige el trail medio."
                    set={(v) => update(name, "shortMediumThreshold", v)}
                  />
                  <NumberField
                    label="Umbral SHORT extremo"
                    value={value.shortExtremeThreshold}
                    help="Desde este RSI se exige el trail extremo."
                    set={(v) => update(name, "shortExtremeThreshold", v)}
                  />
                  <NumberField
                    label="Umbral LONG medio"
                    value={value.longMediumThreshold}
                    help="Debajo de este RSI se exige el trail medio."
                    set={(v) => update(name, "longMediumThreshold", v)}
                  />
                  <NumberField
                    label="Umbral LONG extremo"
                    value={value.longExtremeThreshold}
                    help="Debajo de este RSI se exige el trail extremo."
                    set={(v) => update(name, "longExtremeThreshold", v)}
                  />
                  <NumberField
                    label="Trail normal"
                    value={value.trailMin}
                    help="Retroceso requerido en un extremo normal."
                    set={(v) => update(name, "trailMin", v)}
                  />
                  <NumberField
                    label="Trail medio"
                    value={value.trailMed}
                    help="Retroceso requerido al superar el umbral medio."
                    set={(v) => update(name, "trailMed", v)}
                  />
                  <NumberField
                    label="Trail extremo"
                    value={value.trailMax}
                    help="Retroceso requerido al superar el umbral extremo."
                    set={(v) => update(name, "trailMax", v)}
                  />
                  <NumberField
                    label="Fixed Trail"
                    value={value.fixedTrail}
                    help="Único retroceso requerido cuando Dynamic RSI está desactivado."
                    set={(v) => update(name, "fixedTrail", v)}
                  />
                  <NumberField
                    label="Validez del extremo (min)"
                    value={value.extremeValidityMinutes}
                    help="Tiempo máximo del mismo candidateId antes de exigir salida y reentrada de zona."
                    set={(v) => update(name, "extremeValidityMinutes", v)}
                  />
                  <NumberField
                    label="Cooldown tras cierre (min)"
                    value={value.cooldownMinutes}
                    help="Espera después del cierre; market data continúa activo."
                    set={(v) => update(name, "cooldownMinutes", v)}
                  />
                </>
              )}
              {name === "TREND_PULLBACK" && (
                <>
                  <NumberField
                    label="Cercanía del pullback (ATR)"
                    value={value.pullbackAtr}
                    help="Distancia máxima a EMA20 15m para considerar una corrección real."
                    set={(v) => update(name, "pullbackAtr", v)}
                  />
                  <NumberField
                    label="RSI recovery LONG"
                    value={value.recoveryRsiLong}
                    help="Momentum mínimo 5m para confirmar recuperación alcista."
                    set={(v) => update(name, "recoveryRsiLong", v)}
                  />
                  <NumberField
                    label="RSI recovery SHORT"
                    value={value.recoveryRsiShort}
                    help="Momentum máximo 5m para confirmar recuperación bajista."
                    set={(v) => update(name, "recoveryRsiShort", v)}
                  />
                  <NumberField
                    label="Volumen mínimo (ratio)"
                    value={value.minVolumeRatio}
                    help="Actividad actual respecto del promedio reciente."
                    set={(v) => update(name, "minVolumeRatio", v)}
                  />
                  <NumberField
                    label="Buffer de stop (ATR)"
                    value={value.stopAtrBuffer}
                    help="Margen detrás del swing que invalida la tendencia."
                    set={(v) => update(name, "stopAtrBuffer", v)}
                  />
                </>
              )}
              {name === "BREAKOUT" && (
                <>
                  <NumberField
                    label="Compresión máxima"
                    value={value.maxCompression}
                    help="Relación máxima de rango reciente para exigir compresión previa."
                    set={(v) => update(name, "maxCompression", v)}
                  />
                  <NumberField
                    label="Volumen mínimo (ratio)"
                    value={value.minVolumeRatio}
                    help="Confirmación de actividad durante la ruptura."
                    set={(v) => update(name, "minVolumeRatio", v)}
                  />
                  <NumberField
                    label="Extensión máxima (ATR)"
                    value={value.maxExtensionAtr}
                    help="Evita perseguir una ruptura que ya se alejó demasiado."
                    set={(v) => update(name, "maxExtensionAtr", v)}
                  />
                  <NumberField
                    label="Buffer de stop (ATR)"
                    value={value.stopAtrBuffer}
                    help="Ubica la invalidación detrás del nivel roto."
                    set={(v) => update(name, "stopAtrBuffer", v)}
                  />
                </>
              )}
              <NumberField
                label="Objetivo (R)"
                value={value.targetR}
                help="Distancia del objetivo expresada en múltiplos del riesgo inicial."
                set={(v) => update(name, "targetR", v)}
              />
              <NumberField
                label="Salida parcial en R"
                value={value.partialAtR}
                help="Al alcanzar este R se cierra la fracción configurada."
                set={(v) => update(name, "partialAtR", v)}
              />
              <NumberField
                label="Fracción parcial"
                value={value.partialFraction}
                help="Parte de la cantidad cerrada en la salida parcial. Ejemplo: 0,5."
                set={(v) => update(name, "partialFraction", v)}
              />
              <NumberField
                label="Break-even en R"
                value={value.breakEvenAtR}
                help="Mueve el stop a entrada más costos cuando la tesis alcanza este R."
                set={(v) => update(name, "breakEvenAtR", v)}
              />
              <NumberField
                label="Trailing desde R"
                value={value.trailingAtR}
                help="Activa el seguimiento del stop cuando la operación alcanza este múltiplo del riesgo inicial."
                set={(v) => update(name, "trailingAtR", v)}
              />
              <label>
                Tipo de trailing
                <select
                  value={value.trailingMode || "ATR"}
                  onChange={(event) =>
                    update(name, "trailingMode", event.target.value)
                  }
                >
                  <option value="ATR">ATR</option>
                  <option value="SWING">Estructura / swing</option>
                  <option value="R_BASED">Escalones por R</option>
                </select>
                <small>
                  ATR sigue la volatilidad; swing protege detrás de la
                  estructura; por R asegura un múltiplo progresivo del riesgo.
                </small>
              </label>
              {value.trailingMode !== "R_BASED" && (
                <NumberField
                  label="Distancia trailing (ATR)"
                  value={value.trailingAtr}
                  help="Multiplicador de ATR utilizado como distancia del stop móvil. Ejemplo: 2."
                  set={(v) => update(name, "trailingAtr", v)}
                />
              )}
              <NumberField
                label="Time stop (h)"
                value={value.timeStopHours}
                help="Cierra si la tesis no desarrolla al menos 0,25R dentro de este tiempo."
                set={(v) => update(name, "timeStopHours", v)}
              />
            </div>
            </details>
          </section>
        );
      })}
    </Card>
  );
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

function Glossary() {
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

function Settings({ config, action, busy }) {
  const [policy, setPolicy] = useState(config.policy || {}),
    [mode, setMode] = useState(config.mode || "PAPER"),
    [settlementAsset, setSettlementAsset] = useState(
      config.settlementAsset || "USDT",
    ),
    [keys, setKeys] = useState({ apiKey: "", apiSecret: "" }),
    [tg, setTg] = useState({ token: "", chatId: "", enabled: false }),
    [diagnostic, setDiagnostic] = useState(null),
    [preflight, setPreflight] = useState(null),
    [resetModal, setResetModal] = useState(false);
  useEffect(() => {
    setPolicy(config.policy || {});
    setMode(config.mode || "PAPER");
    setSettlementAsset(config.settlementAsset || "USDT");
    setPreflight(null);
  }, [config.revision]);
  const dirty =
    mode !== config.mode ||
    settlementAsset !== config.settlementAsset ||
    JSON.stringify(policy) !== JSON.stringify(config.policy || {});
  const update = (key, value) => setPolicy((old) => ({ ...old, [key]: value }));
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
      {config.mode === 'PAPER' && <Card title="Cuenta PAPER"><Metric label="Saldo de cartera" value={money(config.paperBalance,config.settlementAsset)} help="Saldo simulado sin PnL no realizado; cambia por ejecuciones y funding."/><p className="hint">Guardar configuración no reinicia el saldo.</p><Button variant="danger" disabled={Boolean(busy)||config.state!=='STOPPED'} onClick={()=>setResetModal(true)}>Reiniciar PAPER</Button></Card>}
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
              value={policy.riskProfile || "BALANCED"}
              onChange={(event) => {
                const name = event.target.value;
                setPolicy((old) => ({
                  ...old,
                  ...presets[name],
                  riskProfile: name,
                }));
              }}
            >
              {Object.keys(presets).map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
            <small>Rellena límites visibles; no promete rentabilidad.</small>
          </label>
          {limits
            .filter(([key]) => basicLimitKeys.has(key))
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
      <details className="advanced-settings">
        <summary>Configuración avanzada de riesgo y scanner</summary>
        <p className="hint">
          Estos límites refinan la exposición y la selección de mercados. Los
          valores iniciales son prudentes, no una promesa de rentabilidad.
        </p>
        <div className="form-grid">
          {limits
            .filter(([key]) => !basicLimitKeys.has(key))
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
          {scannerFields.map(([key, label, help]) => (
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
      </details>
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
                    policy,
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
        <Card className="connection-card" title={config.mode === "LIVE" ? "Binance LIVE" : "Conexión Binance (común)"}>
          <p className="hint connection-description">
            Las claves se cifran. El test consulta cuenta, modo, posiciones,
            órdenes, filtros y brackets sin enviar órdenes.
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
              />
            </label>
          </div>
          <div className="connection-actions">
          <div className="button-row">
            <button
              className="button"
              disabled={Boolean(busy) || !keys.apiKey || !keys.apiSecret}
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
        <Card title="Telegram" className="connection-card">
          <p className="hint connection-description">
            Recibe aperturas, parciales, actualizaciones de stop, cierres, locks
            y errores críticos. Una falla no detiene el motor.
          </p>
          <div className="form-grid">
            <label>
              Bot Token
              <input
                type="password"
                value={tg.token}
                onChange={(event) =>
                  setTg({ ...tg, token: event.target.value })
                }
              />
            </label>
            <label>
              Chat ID
              <input
                value={tg.chatId}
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
              disabled={Boolean(busy) || !tg.token || !tg.chatId}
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
    </>
  );
}

export default App;
