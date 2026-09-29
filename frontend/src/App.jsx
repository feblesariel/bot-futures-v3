import React, { useCallback, useEffect, useState, useRef } from "react";
import { api, isSessionFailure } from "./api";
import { scannerRows } from "./scanner-view";
import {
  money,
  price,
  ratio,
  percent,
  date,
  status,
  num,
  setMoneyAsset,
  quantity,
  formatR,
  formatContextLabel,
} from "./format";
import { Card, MetricCard as Metric, EmptyState as Empty, Badge, DataTable as Table, LoadingState as SectionLoading, ErrorState as SectionError, Pagination as Pager, Button, Modal, Alert, FormField, AppShell, Sidebar, PageContainer, BadgeGroup, ButtonGroup } from './components/ui';

const pages = [
  ["center", "Centro de mando"],
  ["scanner", "Mercados"],
  ["opportunities", "Oportunidades"],
  ["portfolio", "Cartera"],
  ["decisions", "Decisiones"],
  ["learning", "Aprendizaje"],
  ["research", "Research"],
  ["settings", "Configuración"],
  ["help", "Ayuda"],
];
const limits = [
  [
    "allocatedCapital",
    "Capital asignado (USDT)",
    "Capital máximo administrable. El resto de la cuenta queda fuera del presupuesto.",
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
    start: !startReason && ['STOPPED', 'PAUSED', 'DEGRADED', 'ERROR', 'RECONCILING'].includes(state),
    pause: !busy && !transitioning && state === 'RUNNING',
    stop: !busy && !transitioning && state !== 'STOPPED',
    startReason,
  };
}

function JsonBlock({ value }) {
  return <pre className="json">{JSON.stringify(value ?? {}, null, 2)}</pre>;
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
    [lastRefresh, setLastRefresh] = useState(null),
    [detail, setDetail] = useState(null);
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
        if (lastContext.current !== nextContext) { contextEpoch.current++; setRows({}); setDetail(null); lastContext.current = nextContext; }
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
      opportunities: "/opportunities",
      portfolio: "/portfolio",

      learning: "/learning",
      research: "/backtests",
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
      if (contextChange) { contextEpoch.current++; setRows({}); setDetail(null); }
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
  const showDetail = async (kind, id) => {
    try {
      setDetail({ loading: true });
      setDetail(await api.get(`/${kind}/${id}`));
    } catch (reason) {
      setToast({ text: reason.message, tone: "danger" });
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
    ops = d.opportunities || [],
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
        <div className="side-foot">
          <Badge tone={d.mode === "LIVE" ? "danger" : "paper"}>
            {d.mode || "PAPER"}
          </Badge>
          <span>{status(d.state)}</span>
        </div>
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
              {d.engineBlockReason ? "Motor bloqueado" : d.state === "DEGRADED" ? "Motor degradado" : `Motor: ${status(d.state)}`}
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
                ops={ops}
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
                  busy={busy}
                  action={action}
                  settlementAsset={c.settlementAsset || "USDT"}
                />
              ))}
            {page === "opportunities" &&
              (rowLoading.opportunities && !rows.opportunities ? (
                <SectionLoading text="Cargando oportunidades…" />
              ) : rowError.opportunities ? (
                <SectionError message={rowError.opportunities} />
              ) : (
                <Opportunities
                  items={rows.opportunities || []}
                  open={(id) => showDetail("opportunities", id)}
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
            {page === "decisions" && <Decisions key={c.mode+':'+c.settlementAsset} mode={c.mode} open={(id) => showDetail("decisions", id)} />}
            {page === "learning" &&
              (rowLoading.learning && !rows.learning ? (
                <SectionLoading text="Calculando estadísticas…" />
              ) : rowError.learning ? (
                <SectionError message={rowError.learning} />
              ) : (
                <Learning data={rows.learning} action={action} busy={busy} />
              ))}
            {page === "research" &&
              (rowLoading.research && !rows.research ? (
                <SectionLoading text="Cargando investigaciones…" />
              ) : rowError.research ? (
                <SectionError message={rowError.research} />
              ) : (
                <Research
                  runs={rows.research || []}
                  action={action}
                  busy={busy}
                  settlementAsset={c.settlementAsset || "USDT"}
                />
              ))}
            {page === "settings" && (
              <Settings key={c.mode} config={c} capital={risk} action={action} busy={busy} />
            )}
            {page === "help" && <Glossary />}
          </>
        )}
        {detail && (
          <DetailModal detail={detail} close={() => setDetail(null)} />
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
  ops,
  performance,
  busy,
  action,
  close,
  setPage,
  lastRefresh,
}) {
  const [liveConfirmation, setLiveConfirmation] = useState(false), [liveAccepted, setLiveAccepted] = useState(false);
  const controls = engineControls(d, busy);
  const primaryMetrics = [
    { label: d.mode === 'PAPER' ? 'Capital PAPER' : 'Capital V3', value: money(d.mode === 'PAPER' ? risk.accountEquity : p.allocatedCapital), help: d.mode === 'PAPER' ? 'Saldo simulado actual, incluido el PnL flotante.' : 'Capital autorizado al bot. Los balances Binance se consultan en Cartera.' },
    { label: d.mode === 'PAPER' ? 'Disponible para operar' : 'Disponible V3', value: money(risk.freeCapital), help: 'Presupuesto V3 libre, limitado por margen propio y disponibilidad de la cuenta.' },
    { label: d.mode === 'PAPER' ? 'PnL total' : 'PnL V3', value: money(Number(risk.netPnl || 0) + Number(risk.unrealizedPnl || 0)), help: 'Resultado neto propio más PnL flotante. Excluye posiciones externas.' },
    { label: 'Riesgo abierto', value: money(risk.openRisk), sub: `Límite ${money(((risk.riskBasis || 0) * (p.maxTotalOpenRiskPct || 0)) / 100)}`, help: 'Pérdida planificada de las posiciones propias V3. Las externas se evalúan por separado.' },
    { label: d.mode === 'LIVE' ? 'Posiciones V3' : 'Posiciones', value: `${risk.ownPositionCount ?? positions.filter(p => !p.external).length} / ${p.maxOpenPositions || '—'}`, help: 'Posiciones propias abiertas y máximo permitido.' },
  ];
  return (
    <>
      <div className="metrics command-metrics">
        {primaryMetrics.map(metric => <Metric key={metric.label} {...metric} />)}
      </div>
      <div className="metrics command-metrics">
        <Metric label="Riesgo LONG" value={money(portfolio.longRisk)} />
        <Metric label="Riesgo SHORT" value={money(portfolio.shortRisk)} />
        <Metric
          label="Mercados"
          value={`${d.scan?.eligible || 0} elegibles`}
          sub={`${d.scan?.total || 0} descubiertos`}
        />
        <Metric label="Active Watch" value={d.scan?.watchlist?.length || 0} />
        <Metric label="Tesis activas" value={d.opportunityCounts?.activeTheses ?? '—'} help="Tesis persistidas de este entorno y moneda, aún vigentes. Los candidatos pendientes en memoria pueden ser varias actualizaciones de una misma tesis." />
      </div>
      <div className="command-overview">
        <Card
          title="Motor autónomo"
          className="command-engine"
          extra={
            <Badge tone={d.state === "RUNNING" ? "good" : "warn"}>
              {status(d.state)}
            </Badge>
          }
        >
          <div className="inline-stats">
            <span>
              Moneda de liquidación: <b>{d.settlementAsset || "USDT"}</b>
            </span>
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
        <Card title="Rendimiento neto" className="command-performance">
          <div className="metrics compact">
            <Metric label="PnL hoy" value={money(performance.financialDailyPnl ?? performance.today?.netPnl)} help="Incluye PnL realizado, flotante y costos atribuibles a V3." />
            <Metric label="Cierres de 7 días" value={money(performance.days7?.netPnl)} />
            <Metric label="Cierres de 30 días" value={money(performance.days30?.netPnl)} />
            <Metric label="Fees hoy" value={money(performance.today?.fees)} />
          </div>
          <div className="inline-stats">
            <span>
              Valor al iniciar el día: <b>{money(performance.startingEquity)}</b>
            </span>
            <span>
              Valor actual: <b>{money(performance.endingEquity)}</b>
            </span>
            <span>
              Trades: <b>{performance.today?.trades ?? 0}</b>
            </span>
            <span>
              R neto: <b>{num(performance.today?.r)}</b>
            </span>
            <span>
              Profit factor: <b>{num(performance.today?.profitFactor)}</b>
            </span>
            <span>
              Drawdown actual del bot: <b>{percent(performance.botDrawdownPct ?? risk.drawdownPct)}</b>
            </span>
            <span>
              Funding: <b>{money(performance.today?.funding)}</b>
            </span>
            <span>
              Rechazadas: <b>{performance.rejected ?? 0}</b>
            </span>
          </div>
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
      <Card title="Actividad reciente">
        <Table
          headers={["Fecha", "Nivel", "Evento", "Mensaje"]}
          rows={(d.recentEvents || []).map((event) => (
            <tr key={event.id}>
              <td>{date(event.createdAt)}</td>
              <td>
                <Badge
                  tone={
                    event.level === "ERROR" || event.level === "CRITICAL"
                      ? "danger"
                      : event.level === "WARN"
                        ? "warn"
                        : "good"
                  }
                >
                  {event.level}
                </Badge>
              </td>
              <td>{status(event.type)}</td>
              <td>{event.message || "—"}</td>
            </tr>
          ))}
          empty="No hay actividad reciente."
        />
      </Card>
      <footer className="hint">
        Último escaneo: {date(d.scan?.last)} · Pantalla actualizada:{" "}
        {date(lastRefresh)}
      </footer>
      {liveConfirmation && <Modal title="DINERO REAL — iniciar LIVE" close={() => setLiveConfirmation(false)}><Alert tone="danger">V3 enviará órdenes financieras reales al confirmar este inicio.</Alert><div className="summary-list"><span>Stablecoin <b>{d.settlementAsset}</b></span><span>Equity Binance <b>{money(risk.accountEquity)}</b></span><span>Capital asignado <b>{money(p.allocatedCapital)}</b></span><span>Riesgo por operación <b>{percent(p.maxRiskPerTradePct)}</b></span><span>Riesgo abierto máximo <b>{percent(p.maxTotalOpenRiskPct)}</b></span><span>Pérdida diaria <b>{percent(p.maxDailyLossPct)}</b></span><span>Drawdown máximo <b>{percent(p.maxDrawdownPct)}</b></span><span>Leverage / posiciones <b>{p.maxLeverage}x / {p.maxOpenPositions}</b></span></div><label className="switch"><input type="checkbox" checked={liveAccepted} onChange={e => setLiveAccepted(e.target.checked)} /><span>Comprendo que se utiliza dinero real y autorizo iniciar LIVE.</span></label><Button variant="danger" disabled={!liveAccepted || Boolean(busy)} onClick={() => { setLiveConfirmation(false); setLiveAccepted(false); action('start', () => api.post('/engine/start', { confirmLive: true }), 'Motor LIVE iniciado.'); }}>Confirmar inicio LIVE</Button></Modal>}
    </>
  );
}

function Scanner({ data = {}, busy, action, settlementAsset = "USDT" }) {
  const [page, setPage] = useState(1),
    [order, setOrder] = useState('universe'),
    pageSize = 25,
    marketRows = scannerRows(data, order),
    pages = Math.max(1, Math.ceil(marketRows.length / pageSize)),
    visibleRows = marketRows.slice((page - 1) * pageSize, page * pageSize);
  const watch = new Map(
    (data.watchlist || []).map((item) => [item.symbol, item]),
  );
  const scores = new Map(marketRows.map(row => [row.symbol, row.watchScore]));
  useEffect(() => setPage(1), [data.cycleId, data.last, settlementAsset, order]);
  return (
    <>
      <Card
        title="Escaneo amplio y Active Watch"
        className="markets-scanner"
        extra={
          <div className="button-row">
            <button
              className="button small ghost"
              disabled={Boolean(busy)}
              onClick={() =>
                action(
                  "reconnect",
                  () => api.post("/market/reconnect"),
                  "Reconexión segura iniciada.",
                )
              }
            >
              {busy === "reconnect"
                ? "Reconectando..."
                : "Reconectar Market Data"}
            </button>
            <button
              className="button small"
              disabled={Boolean(busy)}
              onClick={() =>
                action(
                  "scan",
                  () => api.post("/scanner/refresh"),
                  "Escaneo actualizado.",
                )
              }
            >
              {busy === "scan" ? "Escaneando..." : "Actualizar escaneo"}
            </button>
          </div>
        }
      >
        <div className="section-intro">
          <div>
            <b>Universo: Futures {settlementAsset}</b>
            <small>
              El scanner utiliza únicamente contratos PERPETUAL cotizados y
              marginados en {settlementAsset} según ExchangeInfo de Binance.
            </small>
          </div>
          <Badge>{settlementAsset}</Badge>
        </div>
        <p className="hint">
          El ranking previo combina liquidez, spread, volatilidad adecuada,
          claridad del régimen, proximidad al setup, funding y actividad. No es
          probabilidad de ganar.
        </p>
        <div className="filter-bar">
          <FormField label="Orden de la tabla">
            <select value={order} onChange={event => setOrder(event.target.value)}>
              <option value="universe">Orden del universo</option>
              <option value="score-desc">Watch score: mayor a menor</option>
              <option value="score-asc">Watch score: menor a mayor</option>
            </select>
          </FormField>
          <span className="hint">
            {marketRows.filter(row => row.watchScore !== null).length} con Watch Score · {watch.size} en Active Watch
            {data.inProgress && ' · Análisis amplio en curso'}
          </span>
        </div>
        <p className="hint">Analizado: recibió análisis amplio en el ciclo actual. Elegible: pasó los filtros iniciales, sin score en este ciclo. La residencia puede mantener Active Watch fuera del grupo de scores más altos.</p>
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
          empty="Inicie el motor o actualice el escaneo para descubrir contratos."
        />
        <Pager page={Math.min(page, pages)} pages={pages} setPage={setPage} />
      </Card>
    </>
  );
}

function Opportunities({items,open}){
  const [filter,setFilter]=useState('ACTIVE'),[page,setPage]=useState(1);
  const filtered=items.filter(i=>filter==='ACTIVE'?['DETECTED','WATCHING','READY'].includes(i.status)&&new Date(i.validUntil)>new Date():!filter||i.status===filter),pages=Math.max(1,Math.ceil(filtered.length/20));
  useEffect(()=>setPage(1),[filter]);
  return <Card title="Oportunidades"><p className="hint">Una fila por tesis. Abra el detalle para ver niveles, funding, spread, asignación y razones.</p>
    <div className="filter-bar"><FormField label="Estado"><select value={filter} onChange={e=>setFilter(e.target.value)}><option value="ACTIVE">Vigentes</option><option value="">Historial reciente · todos</option>{[...new Set(items.map(i=>i.status))].map(v=><option key={v} value={v}>{status(v)}</option>)}</select></FormField><span>{filtered.length} tesis en esta vista · últimos 200 registros</span></div>
    <Table headers={['Contrato / lado','Estrategia / régimen','Score','Entrada / stop','R:R','Estado','Detalle']} rows={filtered.slice((page-1)*20,page*20).map(i=><tr key={i.id}>
      <td><b>{i.symbol}</b><BadgeGroup><Badge tone={i.direction==='LONG'?'good':'danger'}>{i.direction}</Badge></BadgeGroup><small>{date(i.detectedAt||i.createdAt)}</small></td>
      <td>{status(i.strategy)}<small>{status(i.regime)} · {i.regimeConfidence}/100</small></td><td>{ratio(i.score)}</td><td>{price(i.entryReference,i.tickSize)}<small>Stop: {price(i.stopPrice,i.tickSize)}</small></td><td>{ratio(i.expectedRR)}</td><td><Badge size="sm" tone={i.status==='EXECUTED'?'good':''}>{status(i.status)}</Badge></td><td><Button variant="small ghost" onClick={()=>open(i.id)}>Abrir</Button></td>
    </tr>)} empty="En este momento no hay oportunidades registradas. No operar es válido cuando ningún setup alcanza calidad suficiente."/><Pager page={page} pages={pages} setPage={setPage}/>
  </Card>;
}

function Portfolio({ data, close, busy }) {
  const risk = data.capital || {},
    detail = data.portfolio || {},
    positions = data.positions || [];
  return (
    <div className="portfolio-page">
      <Card title={data.mode === 'LIVE' ? 'Balances Binance Futures' : 'Balance PAPER'} extra={<span className="context-help" tabIndex="0" title="Saldo: wallet. Patrimonio: saldo más PnL flotante. Disponible: margen utilizable de la cuenta. La asignación a V3 se configura por separado." aria-label="Definición de los balances">ⓘ</span>}>
        <Table headers={['Moneda', 'Saldo', 'Patrimonio', 'Disponible', 'Margen', 'PnL flotante']} rows={(data.assets || []).map(a => <tr key={a.asset}><td><b>{a.asset}</b></td><td>{money(a.walletBalance,a.asset)}</td><td>{money(a.accountEquity,a.asset)}</td><td>{money(a.availableBalance,a.asset)}</td><td>{money(a.usedMargin,a.asset)}</td><td className={Number(a.unrealizedPnl) >= 0 ? 'positive' : 'negative'}>{money(a.unrealizedPnl,a.asset)}</td></tr>)} empty="Balances aún no disponibles. Revise la conexión de cuenta en Configuración." />
      </Card>
      <Card title="Posiciones V3">
        <PositionTable positions={positions.filter(p => !p.external)} close={close} busy={busy} />
      </Card>
      {data.mode === 'LIVE' && positions.some(p => p.external) && <Card title="Posiciones externas · sólo lectura" extra={<span className="context-help" tabIndex="0" title="Afectan los balances Binance y la seguridad de cuenta. Su PnL no pertenece al resultado V3." aria-label="Tratamiento de posiciones externas">ⓘ</span>}><PositionTable positions={positions.filter(p => p.external)} close={() => {}} busy="readonly" /></Card>}
      <Card title="Exposición V3">
        <div className="summary-list exposure-summary">{[
          ['Riesgo abierto', money(risk.openRisk)], ['Riesgo LONG', money(detail.longRisk)], ['Riesgo SHORT', money(detail.shortRisk)],
          ['Nocional', money(detail.totalNotional)], ['Margen V3', money(risk.usedMargin)]
        ].map(([label, value]) => <span key={label}>{label}<b>{value}</b></span>)}</div>
        <details className="portfolio-exposure-detail"><summary>Concentración y correlación</summary>
        <div className="grid two portfolio-exposure-cards">
        <section>
          <h3>Concentración por estrategia</h3>
          <Table
            headers={["Estrategia", "Riesgo"]}
            rows={Object.entries(detail.byStrategy || {}).map(
              ([key, value]) => (
                <tr key={key}>
                  <td>{status(key)}</td>
                  <td>{money(value)}</td>
                </tr>
              ),
            )}
            empty="Sin exposición por estrategia."
          />
        </section>
        <section>
          <h3>Correlación entre posiciones</h3>
          <Table
            headers={["Par", "Correlación", "Dirección"]}
            rows={(detail.correlations || []).map((pair) => (
              <tr key={`${pair.left}-${pair.right}`}>
                <td>
                  {pair.left} / {pair.right}
                </td>
                <td>{ratio(pair.correlation)}</td>
                <td>{pair.sameDirection ? "Misma" : "Opuesta"}</td>
              </tr>
            ))}
            empty="Se necesitan al menos dos posiciones con historial suficiente."
          />
        </section>
        </div></details>
      </Card>
      <Card title="Resultado V3" extra={<span className="context-help" tabIndex="0" title="Resultado propio V3, neto de costos registrados. Las posiciones externas quedan fuera." aria-label="Definición de resultado V3">ⓘ</span>}>
        <div className="summary-list portfolio-result">{[
          ['Realizado neto', money(risk.realizedPnl)], ['PnL flotante V3', money(risk.unrealizedPnl)], ['Acumulado V3', money(risk.accumulatedPnl)]
        ].map(([label,value]) => <span key={label}>{label}<b>{value}</b></span>)}</div>
        <details><summary>Capital y reinversión</summary><div className="summary-list">{[
          ['Capital inicial V3', money(risk.initialEquity)], ['Capital asignado', money(risk.allocatedCapital)], ['Patrimonio V3', money(risk.botEquity)],
          ['Beneficio reinvertido', money(risk.reinvestedProfit)], ['Beneficio pendiente', money(risk.pendingReinvestment)],
          ['Capital operativo', money(risk.operatingCapital)], ['Base de riesgo', money(risk.riskBasis)], ['Disponible V3', money(risk.freeCapital)]
        ].map(([label,value]) => <span key={label}>{label}<b>{value}</b></span>)}</div></details>
      </Card>
      <Card title="Historial de operaciones">
        <History />
      </Card>
    </div>
  );
}

function Decisions({ mode, open }) {
  const [filters,setFilters]=useState({symbol:'',strategy:'',outcome:'IMPORTANT',regime:'',from:'',to:''}), [page,setPage]=useState(1), [result,setResult]=useState({rows:[],total:0,pages:1}), [loading,setLoading]=useState(true), [error,setError]=useState('');
  useEffect(()=>{
    let current=true;
    const refresh=()=>{setLoading(true);api.get('/decisions',{params:{...filters,mode,page,pageSize:20}}).then(x=>{if(current){setResult(x);setError('');}}).catch(e=>current&&setError(e.message)).finally(()=>current&&setLoading(false));};
    const debounce=setTimeout(refresh,250), timer=setInterval(refresh,10000);
    return()=>{current=false;clearTimeout(debounce);clearInterval(timer);};
  },[mode,page,filters]);
  const set=(key,value)=>{setPage(1);setFilters(x=>({...x,[key]:value}));};
  return <Card title="Diario de decisiones">
    <p className="hint">Decisiones del entorno {mode}. Los filtros consultan todo el historial, no sólo las últimas filas.</p>
    <div className="filter-grid">
      <FormField label="Contrato" help="Nombre completo del contrato."><input placeholder="SOLUSDC" value={filters.symbol} onChange={e=>set('symbol',e.target.value.toUpperCase())}/></FormField>
      <FormField label="Estrategia"><select value={filters.strategy} onChange={e=>set('strategy',e.target.value)}><option value="">Todas</option>{['MEAN_REVERSION','TREND_PULLBACK','BREAKOUT'].map(v=><option key={v} value={v}>{status(v)}</option>)}</select></FormField>
      <FormField label="Resultado"><select value={filters.outcome} onChange={e=>set('outcome',e.target.value)}><option value="IMPORTANT">Ejecuciones y resultados finales</option><option value="">Todos · incluye diagnóstico</option>{['NO_SETUP','WATCHING','EXECUTED','REJECTED_LOW_SCORE','REJECTED_RISK','REJECTED_CORRELATION','REJECTED_EXPOSURE','REJECTED_SPREAD','REJECTED_FUNDING','REJECTED_STALE','REJECTED_POST_FILL_RISK','EXPIRED','SHADOW_OPEN','SHADOW_CLOSED'].map(v=><option key={v} value={v}>{status(v)}</option>)}</select></FormField>
      <FormField label="Régimen"><select value={filters.regime} onChange={e=>set('regime',e.target.value)}><option value="">Todos</option>{['TREND_UP','TREND_DOWN','RANGE','UNCERTAIN'].map(v=><option key={v} value={v}>{status(v)}</option>)}</select></FormField>
      <FormField label="Desde (UTC)"><input type="date" value={filters.from} onChange={e=>set('from',e.target.value)}/></FormField>
      <FormField label="Hasta (UTC)"><input type="date" value={filters.to} onChange={e=>set('to',e.target.value)}/></FormField>
    </div>
    {error ? <SectionError message={error}/> : <><p className="hint">{result.total} decisiones · Página {page} de {result.pages}{loading?' · Actualizando…':''}</p>
    <Table headers={['Fecha','Mercado / contexto','Score','Resultado','Razón','Detalle']} rows={result.rows.map(item=><tr key={item.id}><td>{date(item.createdAt)}</td><td><b>{item.symbol}</b><small>{status(item.strategy)} · {item.direction||'—'} · {status(item.regime)}</small></td><td>{ratio(item.score)}</td><td><Badge tone={item.status==='EXECUTED'?'good':item.status.startsWith('REJECTED')?'warn':''}>{status(item.status)}</Badge></td><td>{item.reasons?.items?.join(' · ')||'—'}</td><td><Button variant="small ghost" onClick={()=>open(item.id)}>Abrir</Button></td></tr>)} empty={loading?'Cargando decisiones…':'El motor todavía no registró decisiones con estos filtros.'}/>
    <Pager page={page} pages={result.pages} setPage={setPage}/></>}
  </Card>;
}

function PositionTable({ positions, close, busy }) {
  const [selected, setSelected] = useState(null);
  useEffect(() => { if (selected) { const current = positions.find(p => p.id === selected.id); if (current) setSelected(current); } }, [positions, selected?.id]);
  return <><Table headers={['Contrato / lado','Entrada / mark','PnL vivo','Stop / objetivo','Leverage','Estado','Acciones']}
    rows={positions.map(p => <tr key={p.id}>
      <td><b>{p.symbol}</b><BadgeGroup><Badge size="sm" tone={p.side === 'LONG' ? 'good' : 'danger'}>{p.side}</Badge><Badge size="sm">{p.external ? 'EXTERNA' : 'V3'}</Badge></BadgeGroup><small>{p.settlementAsset} · {p.external ? 'Sólo lectura' : status(p.strategy)}</small></td>
      <td>{price(p.entryPrice,p.tickSize)}<small>Mark: {price(p.currentPrice,p.tickSize)}{!p.marketFresh && ' · último dato'}</small></td>
      <td className={Number(p.unrealizedPnl)>=0?'positive':'negative'}>{money(p.unrealizedPnl,p.settlementAsset)}<small>ROI {percent(p.pnlPct)}{!p.external && ` · ${formatR(p.currentR)}`}</small></td>
      <td>{price(p.currentStop||p.stopPrice,p.tickSize)}<small>TP: {price(p.targetPrice,p.tickSize)}</small></td>
      <td>{p.leverage ? p.leverage+'x' : '—'}{p.external && <small>Liq.: {price(p.liquidationPrice,p.tickSize)}</small>}</td>
      <td><Badge size="sm" tone={p.status==='OPEN_PROTECTED'?'good':'warn'}>{status(p.status)}</Badge></td>
      <td><ButtonGroup><Button variant="small ghost" onClick={()=>setSelected(p)}>Detalle</Button>{!p.external && <Button variant="small danger" disabled={Boolean(busy)||!['OPEN_PROTECTED','OPEN_UNPROTECTED'].includes(p.status)} onClick={()=>window.confirm('¿Cerrar '+p.mode+' '+p.symbol+' '+p.side+' a mercado?')&&close(p)}>Cerrar</Button>}</ButtonGroup></td>
    </tr>)} empty="No hay posiciones abiertas. El motor espera una oportunidad válida." />
    {selected && <Modal title={selected.symbol+' · '+(selected.external?'Externa / sólo lectura':'Detalle de posición')} close={()=>setSelected(null)}>
      <div className="summary-list">{[
        ['Liquidación / entorno',selected.settlementAsset+' · '+selected.mode],
        ['PnL no realizado',money(selected.unrealizedPnl,selected.settlementAsset)], ['ROI sobre margen',percent(selected.pnlPct)],
        ['Entrada',price(selected.entryPrice,selected.tickSize)], ['Mark',price(selected.markPrice,selected.tickSize)],
        ['Stop Loss',price(selected.currentStop||selected.stopPrice,selected.tickSize)], ['Take Profit',price(selected.targetPrice,selected.tickSize)],
        ['Leverage',selected.leverage ? selected.leverage+'x' : '—'],
        ['Cantidad',quantity(selected.remainingQuantity,selected.stepSize)],
        [selected.external ? 'Riesgo externo estimado' : 'Riesgo V3',money(selected.external ? selected.externalExposure?.estimatedRisk : selected.plannedRiskUsd,selected.settlementAsset)],
        ['Notional',money(selected.notional,selected.settlementAsset)],
        ['Margen',money(selected.margin,selected.settlementAsset)],['Modo de margen',status(selected.marginMode)],
        ['Liquidación',selected.mode==='PAPER'?'—':price(selected.liquidationPrice,selected.tickSize)],['R actual',formatR(selected.currentR)],
        ...(!selected.external ? [['MFE / MAE',money(selected.mfe)+' / '+money(selected.mae)],['Comisiones / funding',money(selected.fees)+' / '+money(selected.funding)]] : [['Distancia al stop verificado',percent(selected.externalExposure?.stopDistancePct)]]),
        ['Apertura',date(selected.openedAt)],['Protección',status(selected.status)]
      ].map(([label,value])=><span key={label}>{label}<b>{value}</b></span>)}</div>
      {selected.external && <><Alert tone="warn">Posición externa / sólo lectura. Su PnL pertenece a la cuenta Binance, no a V3. R propio V3 no aplica.</Alert><p className="hint">{selected.externalExposure?.availableImpact}</p>{selected.externalExposure?.warnings?.map(text=><p className="hint" key={text}>{text}</p>)}<p className="hint">Protecciones confirmadas por REST: {selected.exchangeSnapshot?.protectionOrders?.length || 0}. El detalle técnico muestra los identificadores, tipos y niveles verificados.</p></>}
      {!selected.external && <DecisionExplanation record={selected}/>}
      <details><summary>Datos técnicos y órdenes</summary><JsonBlock value={{orders:selected.Orders,thesis:selected.thesis,exits:selected.exitState,exchange:selected.exchangeSnapshot}}/></details>
    </Modal>}
  </>;
}

function History(){
  const [items,setItems]=useState([]),[pages,setPages]=useState(1),[error,setError]=useState(''),[loading,setLoading]=useState(true),[page,setPage]=useState(1),[selected,setSelected]=useState(null);
  useEffect(()=>{let current=true;setLoading(true);api.get('/history',{params:{page,pageSize:20}}).then(x=>{if(current){setItems(x.rows);setPages(x.pages);setError('');}}).catch(e=>current&&setError(e.message)).finally(()=>current&&setLoading(false));return()=>{current=false;};},[page]);
  const detail=async id=>{try{setSelected(await api.get('/positions/'+id));}catch(e){setError(e.message);}};
  if(loading)return <SectionLoading text="Cargando historial…"/>;if(error)return <SectionError message={error}/>;
  return <><Table headers={['Cierre','Contrato / lado','Estrategia','Entrada / salida','Neto / R','Motivo','Detalle']} rows={items.map(i=><tr key={i.id}><td>{date(i.closedAt)}</td><td><b>{i.symbol}</b><small>{i.side}</small></td><td>{status(i.strategy)}</td><td>{price(i.entryPrice,i.tickSize)}<small>Salida: {price(i.exitPrice,i.tickSize)}</small></td><td className={Number(i.netPnl)>=0?'positive':'negative'}>{money(i.netPnl,i.settlementAsset)}<small>{formatR(i.realizedR)}</small></td><td>{status(i.closeReason)}</td><td><Button variant="small ghost" onClick={()=>detail(i.id)}>Abrir</Button></td></tr>)} empty="Todavía no hay operaciones cerradas en este entorno."/><Pager page={page} pages={pages} setPage={setPage}/>
  {selected&&<Modal title={selected.symbol+' · Operación cerrada'} close={()=>setSelected(null)}><div className="summary-list">{[['MFE',money(selected.mfe)],['MAE',money(selected.mae)],['Comisiones',money(selected.fees)],['Funding',money(selected.funding)],['Resultado',money(selected.netPnl)],['R neto',formatR(selected.realizedR)],['Motivo',status(selected.closeReason)]].map(([label,value])=><span key={label}>{label}<b>{value}</b></span>)}</div><DecisionExplanation record={selected}/><details><summary>Órdenes y datos técnicos</summary><JsonBlock value={selected}/></details></Modal>}
  </>;
}

function Learning({ data, action, busy }) {
  const [minScore, setMinScore] = useState(75);
  const [filters, setFilters] = useState({ direction: '', regime: '', symbol: '', scoreBucket: '' }), [analytics, setAnalytics] = useState(null);
  useEffect(() => { let current = true; const query = new URLSearchParams(Object.entries(filters).filter(([, value]) => value)); api.get(`/learning?${query}`).then(result => { if (current) setAnalytics(result.stats); }).catch(() => { if (current) setAnalytics(null); }); return () => { current = false; }; }, [filters, data]);
  useEffect(() => {
    if (data?.challenger?.minScore) setMinScore(data.challenger.minScore);
  }, [data?.challenger?.minScore]);
  const gate = data?.promotionEligibility;
  return (
    <>
      <Card title="Champion / Challenger">
        <p>
          Los ajustes contextuales requieren al menos{" "}
          {data?.minimumSampleSize || 50} operaciones. Learning nunca cambia
          límites duros de riesgo.
        </p>
        <div className="grid two">
          <div className="subcard">
            Champion: <b>{data?.champion?.version || "v3.2"}</b> · Score{" "}
            {data?.champion?.minScore || 70}
          </div>
          <div className="subcard">
            Challenger: <b>{data?.challenger?.version || "Sin propuesta"}</b> ·
            Score {data?.challenger?.minScore || "—"}
          </div>
        </div>
        <div className={`alert ${gate?.eligible ? "good" : "warn"}`}>
          {gate?.eligible
            ? "Elegible para promoción con confirmación humana."
            : gate?.reasons?.join(" ") || "Falta evidencia shadow o backtest."}
        </div>
        <div className="form-grid">
          <label>
            Score mínimo challenger
            <input
              type="number"
              min="50"
              max="100"
              value={minScore}
              onChange={(event) => setMinScore(Number(event.target.value))}
            />
            <small>
              Versión candidata. No modifica Champion ni LIVE al guardarse.
            </small>
          </label>
        </div>
        <div className="button-row">
          <button
            className="button"
            disabled={Boolean(busy)}
            onClick={() =>
              action(
                "challenger",
                () => api.put("/challenger", { minScore }),
                "Challenger versionado guardado.",
              )
            }
          >
            Guardar challenger
          </button>
          <button
            className="button danger"
            disabled={Boolean(busy) || !gate?.eligible}
            onClick={() =>
              window.confirm(
                "¿Promover el Challenger con la evidencia indicada?",
              ) &&
              action(
                "promote",
                () =>
                  api.post("/challenger/promote", { confirmation: "PROMOVER" }),
                "Champion actualizado.",
              )
            }
          >
            Promover
          </button>
        </div>
      </Card>
      <Card title="Shadow independiente · cero órdenes">
        <div className="metrics compact">
          <Metric label="Abiertas" value={data?.shadow?.open ?? 0} />
          <Metric label="Cerradas" value={data?.shadow?.closed ?? 0} />
          <Metric label="Neto hipotético" value={money(data?.shadow?.netPnl)} />
          <Metric label="Órdenes enviadas" value={data?.shadow?.ordersSent ?? 0} />
        </div>
      </Card>
      <Card title="Rendimiento por contexto">
        <div className="filter-grid"><label>Dirección<select value={filters.direction} onChange={e => setFilters({ ...filters, direction: e.target.value })}><option value="">Todas</option><option>LONG</option><option>SHORT</option></select></label><label>Régimen<select value={filters.regime} onChange={e => setFilters({ ...filters, regime: e.target.value })}><option value="">Todos</option>{['TREND_UP', 'TREND_DOWN', 'RANGE', 'UNCERTAIN'].map(x => <option key={x} value={x}>{status(x)}</option>)}</select></label><label>Contrato<input value={filters.symbol} onChange={e => setFilters({ ...filters, symbol: e.target.value.toUpperCase() })} placeholder="Ej. SOLUSDC" /></label><label>Rango de score<input value={filters.scoreBucket} onChange={e => setFilters({ ...filters, scoreBucket: e.target.value })} placeholder="Ej. 70-79" /></label></div>
        <Table
          headers={[
            "Contexto",
            "Muestra",
            "Muestra efectiva",
            "Neto",
            "Expectancy R",
            "Profit factor",
            "Win rate",
            "R neto",
            "Drawdown monetario",
            "Ajuste",
          ]}
          rows={(analytics || data?.stats || []).map((item) => (
            <tr key={item.key}>
              <td>{formatContextLabel(item.key)}</td>
              <td>{item.count}</td>
              <td>{item.effectiveSample}</td>
              <td>{money(item.netPnl)}</td>
              <td>{ratio(item.weightedExpectancyR)}</td>
              <td>{ratio(item.profitFactor)}</td>
              <td>{percent(item.winRate)}</td>
              <td>{formatR(item.netR)}</td>
              <td>{money(item.maxDrawdown)}</td>
              <td>
                {item.eligibleForAdjustment ? "Permitido ±5" : "Sin muestra"}
              </td>
            </tr>
          ))}
          empty="Muestra insuficiente; no se modifica ningún peso."
        />
      </Card>
    </>
  );
}

function Research({ runs, action, busy, settlementAsset = "USDT" }) {
  const [symbols, setSymbols] = useState(
      `BTC${settlementAsset},ETH${settlementAsset}`,
    ),
    [days, setDays] = useState(45),
    [strategy, setStrategy] = useState("AUTO"),
    [walk, setWalk] = useState(false),
    [sensitivity,setSensitivity]=useState(false),
    [trainDays, setTrain] = useState(30),
    [testDays, setTest] = useState(10),
    [stepDays, setStep] = useState(10), [selectedRun, setSelectedRun] = useState(null);
  useEffect(
    () => setSymbols(`BTC${settlementAsset},ETH${settlementAsset}`),
    [settlementAsset],
  );
  return (
    <>
      <Card title="Backtest de cartera y walk-forward">
        <p className="hint">
          Usa velas 1m para aproximar señales intravela, fees, slippage, funding
          disponible y políticas de salida. Los resultados no garantizan
          rentabilidad.
        </p>
        <div className="form-grid">
          <label>
            Universo de liquidación
            <input value={settlementAsset} disabled />
            <small>
              Research sólo acepta contratos PERPETUAL cotizados y marginados en{" "}
              {settlementAsset}.
            </small>
          </label>
          <label>
            Contratos (separados por coma)
            <input
              value={symbols}
              onChange={(event) => setSymbols(event.target.value.toUpperCase())}
            />
            <small>
              Máximo 10 contratos. Se evalúan cronológicamente como cartera.
            </small>
          </label>
          <label>
            Días históricos
            <input
              type="number"
              min="3"
              max="365"
              value={days}
              onChange={(event) => setDays(Number(event.target.value))}
            />
          </label>
          <label>
            Estrategia
            <select
              value={strategy}
              onChange={(event) => setStrategy(event.target.value)}
            >
              {["AUTO", "MEAN_REVERSION", "TREND_PULLBACK", "BREAKOUT"].map(
                (value) => (
                  <option key={value}>{value}</option>
                ),
              )}
            </select>
          </label>
          <label className="switch">
            <input
              type="checkbox"
              checked={walk}
              onChange={(event) => setWalk(event.target.checked)}
            />
            <span>
              Walk-forward
              <small>
                Separa ventanas de calibración y evaluación fuera de muestra.
              </small>
            </span>
          </label>
          <label className="switch"><input type="checkbox" checked={sensitivity} onChange={e=>setSensitivity(e.target.checked)}/><span>Sensibilidad local de Trend Pullback<small>Una variante por vez: pullback previo, HL/LH, fallback EMA50, volumen, RSI y distancia ATR. Separa 70/30 IS/OOS; nunca cambia producción.</small></span></label>
          {walk && (
            <>
              <label>
                Train (días)
                <input
                  type="number"
                  value={trainDays}
                  onChange={(event) => setTrain(Number(event.target.value))}
                />
              </label>
              <label>
                Test OOS (días)
                <input
                  type="number"
                  value={testDays}
                  onChange={(event) => setTest(Number(event.target.value))}
                />
              </label>
              <label>
                Avance (días)
                <input
                  type="number"
                  value={stepDays}
                  onChange={(event) => setStep(Number(event.target.value))}
                />
              </label>
            </>
          )}
        </div>
        <button
          className="button primary"
          disabled={Boolean(busy)}
          onClick={() =>
            action(
              "backtest",
              () =>
                api.post("/backtests", {
                  symbols: symbols
                    .split(",")
                    .map((value) => value.trim())
                    .filter(Boolean),
                  days,
                  strategy,
                  walkForward: walk,
                  sensitivity,
                  trainDays,
                  testDays,
                  stepDays,
                  settlementAsset,
                }),
              "Research iniciado; el resultado aparecerá en esta página.",
            )
          }
        >
          {busy === "backtest" ? "Iniciando..." : "Ejecutar research"}
        </button>
      </Card>
      <Card title="Ejecuciones recientes">
        <Table headers={['Fecha / contratos','Estrategia / estado','Trades / rechazos','Neto / expectativa','Drawdown','Detalle']}
          rows={runs.map(run=><tr key={run.id}><td>{date(run.createdAt)}<small>{run.symbol}</small></td><td>{status(run.strategy)}<small>{status(run.status)}</small></td><td>{run.metrics?.trades ?? '—'}<small>Rechazos: {run.metrics?.rejectedByPortfolio ?? '—'}</small></td><td>{money(run.metrics?.netPnl,run.settlementAsset)}<small>{formatR(run.metrics?.expectancyR)} por trade</small></td><td>{percent(run.metrics?.maxDrawdownPct)}</td><td><Button variant="small ghost" onClick={()=>setSelectedRun(run)}>Ver resultados</Button></td></tr>)} empty="Todavía no se ejecutaron backtests en este entorno."/>
      </Card>
      {selectedRun && <Modal title="Research · resultados y evidencia" close={()=>setSelectedRun(null)}>
        {selectedRun.error && <Alert>{selectedRun.error}</Alert>}
        <p className="hint">Portfolio compartido en orden temporal. Los resultados sintéticos y de backtest no demuestran rentabilidad futura.</p>
        <div className="metrics compact"><Metric label="Operaciones" value={selectedRun.metrics?.trades}/><Metric label="Neto" value={money(selectedRun.metrics?.netPnl,selectedRun.settlementAsset)}/><Metric label="Expectativa R" value={formatR(selectedRun.metrics?.expectancyR)}/><Metric label="Drawdown" value={percent(selectedRun.metrics?.maxDrawdownPct)}/></div>
        {selectedRun.metrics?.sharedWalkForward && <Card title="Walk-forward: fuera de muestra">
          <p>Ventanas: {selectedRun.metrics.sharedWalkForward.windows?.length || 0}. Neto OOS: {money(selectedRun.metrics.sharedWalkForward.aggregateOos?.netPnl,selectedRun.settlementAsset)}.</p>
          {(selectedRun.metrics.sharedWalkForward.warnings || []).map(w=><Alert key={w}>{w}</Alert>)}
          <Table headers={['Ventana','Neto IS','Neto OOS','Trades OOS','Expectativa R OOS']} rows={(selectedRun.metrics.sharedWalkForward.windows || []).map((w,i)=><tr key={i}><td>{i+1}<small>{date(w.trainStart)}</small></td><td>{money(w.inSample.netPnl)}</td><td>{money(w.outOfSample.netPnl)}</td><td>{w.outOfSample.trades}</td><td>{formatR(w.outOfSample.expectancyR)}</td></tr>)} empty="El período no alcanza para formar ventanas."/>
        </Card>}
        {selectedRun.metrics?.sensitivity && <Card title="Sensibilidad local · sin modificar producción">
          <p className="hint">Una variable por vez; separación 70/30 IS/OOS. Una muestra pequeña no permite recomendar parámetros.</p>
          <Table headers={['Variante','Neto IS','Neto OOS','Trades OOS','Expectativa R','Evidencia']} rows={selectedRun.metrics.sensitivity.rows.map(v=><tr key={v.name}><td>{v.name}</td><td>{money(v.inSample.netPnl)}</td><td>{money(v.outOfSample.netPnl)}</td><td>{v.outOfSample.trades}</td><td>{formatR(v.outOfSample.expectancyR)}</td><td>{status(v.confidence)}</td></tr>)} empty="Sin variantes."/>
        </Card>}
        <details><summary>Configuración y métricas técnicas</summary><JsonBlock value={{parameters:selectedRun.parameters,metrics:selectedRun.metrics}}/></details>
      </Modal>}
    </>
  );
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
    <Card title="Políticas de estrategia">
      <p className="hint">
        El selector elige automáticamente. Estos límites describen cómo validar
        y administrar cada tesis.
      </p>
      {strategies.map(([name, label]) => {
        const value = policy.strategyPolicies?.[name] || {};
        return (
          <details key={name}>
            <summary>
              {label}{" "}
              <Badge tone={value.enabled ? "good" : "warn"}>
                {value.enabled ? "Activa" : "Desactivada"}
              </Badge>
            </summary>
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
              <label className="switch">
                <input
                  type="checkbox"
                  checked={Boolean(value.enabled)}
                  onChange={(event) =>
                    update(name, "enabled", event.target.checked)
                  }
                />
                <span>
                  Habilitada
                  <small>
                    Permite que StrategySelector considere esta familia cuando
                    el régimen es compatible.
                  </small>
                </span>
              </label>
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
        "Límite de pérdida realizada que bloquea nuevas entradas durante el período correspondiente.",
      ],
      [
        "Drawdown",
        "Caída del equity desde su máximo previo. El límite duro bloquea nuevas entradas.",
      ],
      [
        "Auto Compound",
        "Ajusta el tamaño al equity actual sin aumentar el porcentaje de riesgo.",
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
        "Espera una corrección dentro de una tendencia intacta y entra cuando el movimiento principal parece reanudarse.",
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
    <Alert tone="danger">Esta acción eliminará definitivamente toda la simulación PAPER actual. No modifica LIVE, credenciales ni el usuario.</Alert>
    <p>Se borran posiciones, operaciones, órdenes, fills, historial, decisiones, oportunidades, resultados de Research PAPER, Shadow y aprendizaje derivado. El motor debe estar detenido.</p>
    {error&&<Alert tone="danger">{error}</Alert>}
    {!preview?<SectionLoading text="Calculando datos que se eliminarán…"/>:<div className="summary-list">{Object.entries(preview.counts).map(([key,value])=><span key={key}>{({Position:'Posiciones',Order:'Órdenes',Fill:'Fills',Decision:'Decisiones',Opportunity:'Oportunidades',BacktestRun:'Research',MarketSnapshot:'Snapshots'})[key]||key}<b>{value}</b></span>)}</div>}
    <div className="form-grid"><FormField label="Nuevo capital PAPER" help="Inicia saldo y presupuesto con este importe; PnL y drawdown vuelven a cero."><input type="number" min="1" value={capital} onChange={e=>setCapital(Number(e.target.value))}/></FormField><FormField label="Stablecoin"><select value={asset} onChange={e=>setAsset(e.target.value)}><option>USDC</option><option>USDT</option></select></FormField></div>
    {preview?.openPositions>0&&<label className="switch"><input type="checkbox" checked={discard} onChange={e=>setDiscard(e.target.checked)}/><span>Confirmo descartar {preview.openPositions} posiciones PAPER abiertas, sin simular una orden de cierre.</span></label>}
    <FormField label="Escriba RESET PAPER" help="La eliminación del historial no se puede deshacer desde la aplicación."><input value={confirmation} onChange={e=>setConfirmation(e.target.value)} autoComplete="off"/></FormField>
    <Button variant="danger" disabled={Boolean(busy)||!preview||confirmation!=='RESET PAPER'||!(capital>0)||(preview.openPositions>0&&!discard)} onClick={()=>action('resetPaper',async()=>{await api.post('/paper/reset',{capital,settlementAsset:asset,confirmation,discardOpenPositions:discard});close();},'Simulación PAPER eliminada y reiniciada.')}>Eliminar simulación y reiniciar PAPER</Button>
  </Modal>;
}

function Settings({ config, capital, action, busy }) {
  const [reinvestmentAmount,setReinvestmentAmount]=useState('');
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
    return !Number.isFinite(value) || (bounds.exclusiveMinimum != null && value <= bounds.exclusiveMinimum) || (bounds.min != null && value < bounds.min) || (bounds.max != null && value > bounds.max);
  });
  const access = config.configurationAccess || {};
  const editable = access.editable ?? (config.state === 'STOPPED' && !config.engineTransition);
  const canChangeMode = access.canChangeMode ?? editable;
  const canChangeSettlement = access.canChangeSettlement ?? editable;
  const invalidLabels = invalidPolicyFields.map(key => [...limits, ...scannerFields].find(([field]) => field === key)?.[1].replace('USDT', settlementAsset) || key);
  const saveReason = busy ? 'Hay una operación en curso.' : !editable ? access.reason || 'Detenga el motor antes de editar la configuración.' : invalidPolicyFields.length ? `Revise los valores: ${invalidLabels.join(', ')}.` : !dirty ? 'No hay cambios pendientes.' : 'Listo para guardar. El inicio LIVE tiene sus propios requisitos.';
  return (
    <>
      {config.mode === 'PAPER' && <Card title="Cuenta PAPER"><Metric label="Capital PAPER actual" value={money(config.paperBalance,config.settlementAsset)}/><p className="hint">El saldo evoluciona con el resultado de las operaciones. Para comenzar otra simulación use el reset total; guardar riesgo no reinicia el saldo.</p><Button variant="danger" disabled={Boolean(busy)||config.state!=='STOPPED'} onClick={()=>setResetModal(true)}>Reiniciar PAPER</Button></Card>}
      {resetModal && <ResetPaperModal config={config} busy={busy} action={action} close={()=>setResetModal(false)}/>}
      {config.mode === 'LIVE' && <LivePreparation preflight={preflight} busy={busy} dirty={dirty} check={() => action('preflight', async () => setPreflight(await api.get('/live/preflight')), 'Comprobación LIVE completada.')} />}
      <fieldset className="configuration-fields" disabled={!editable || Boolean(busy)}>
      <Card
        title="Configuración básica"
        extra={
          <Badge tone={mode === "LIVE" ? "danger" : "paper"}>{mode}</Badge>
        }
      >
        <p className="hint">
          El motor decide contrato, estrategia, dirección, stop, tamaño y
          leverage. Usted fija límites que Learning no puede cambiar.
        </p>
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
                label={key === "allocatedCapital" && mode === "PAPER" ? `Capital PAPER (${settlementAsset})` : label.replace("USDT", settlementAsset)}
                value={policy[key]}
                bounds={fieldBounds(key)}
                help={key === "allocatedCapital" && mode === "PAPER" ? "Capital inicial de la simulación. Para cambiarlo reinicie PAPER; guardar riesgo no cambia el saldo." : help}
                disabled={key === "allocatedCapital" && mode === "PAPER"}
                set={(value) => update(key, value)}
              />
            ))}
        </div>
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
          <FormField label="Reinversión de beneficios" help="Autoriza usar beneficio neto realizado propio, sin modificar PnL ni porcentajes máximos de riesgo. El flotante no se reinvierte.">
            <select value={policy.reinvestmentMode || (policy.autoCompound === false ? 'OFF' : 'AUTOMATIC')} onChange={e=>setPolicy(old=>({...old,reinvestmentMode:e.target.value,autoCompound:e.target.value!=='OFF'}))}>
              <option value="OFF">OFF · no reinvertir ganancias</option><option value="AUTOMATIC">AUTOMATIC · beneficio neto positivo</option><option value="MANUAL">MANUAL · autorización explícita</option>
            </select>
          </FormField>
          <label className="switch">
            <input
              type="checkbox"
              checked={Boolean(policy.shadowEnabled)}
              onChange={(event) =>
                update("shadowEnabled", event.target.checked)
              }
            />
            <span>
              Shadow Challenger
              <small>
                Evalúa una configuración candidata sin enviar órdenes ni crear
                posiciones LIVE.
              </small>
            </span>
          </label>
        </div>
      </details>
      <StrategySettings policy={policy} setPolicy={setPolicy} />
      {(config.policy?.reinvestmentMode === 'MANUAL') && <Card title="Autorizar reinversión manual">
        <div className="summary-list"><span>Beneficio neto positivo<b>{money(capital?.accumulatedProfit)}</b></span><span>Reinvertido efectivo<b>{money(capital?.reinvestedProfit)}</b></span><span>Beneficio pendiente<b>{money(capital?.pendingReinvestment)}</b></span></div>
        <FormField label={`Importe adicional (${settlementAsset})`} help="Debe ser beneficio neto realizado disponible. La autorización no se registra como una ganancia ni cambia el patrimonio."><input type="number" min="0" step="0.01" value={reinvestmentAmount} onChange={e=>setReinvestmentAmount(e.target.value)}/></FormField>
        <Button disabled={Boolean(busy)||config.state!=='STOPPED'||!(Number(reinvestmentAmount)>0)||Number(reinvestmentAmount)>Number(capital?.pendingReinvestment)} onClick={()=>action('reinvest',()=>api.post('/portfolio/reinvest',{amount:Number(reinvestmentAmount)}),'Beneficio autorizado para reinversión.')}>Autorizar reinversión</Button>
      </Card>}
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
          {diagnostic && <details><summary>Resultado técnico del diagnóstico</summary><JsonBlock value={{ checks: diagnostic.checks, verified: diagnostic.verified, code: diagnostic.code }} /></details>}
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

function DecisionExplanation({ record }) {
  const proposal = record.proposal || record.thesis?.opportunity || record;
  const allocation = record.thesis?.allocation || record.portfolio?.plan || record.portfolio?.allocation || {};
  const reasons = Array.isArray(proposal.reasons) ? proposal.reasons : proposal.reasons?.items || record.reasons?.items || [];
  const trace = proposal.setupTrace || proposal.featuresSnapshot?.setupTrace || record.features?.setupTrace;
  return <><Card title="Por qué decidió"><div className="inline-stats"><span>Régimen: <b>{status(proposal.regime)}</b></span><span>Confianza: <b>{num(proposal.regimeConfidence)} / 100</b></span><span>Estrategia: <b>{status(proposal.strategy)}</b></span><span>Dirección: <b>{proposal.direction || record.side || '—'}</b></span><span>Score: <b>{num(proposal.score)}</b></span><span>Stop: <b>{price(proposal.stopPrice || proposal.invalidationPrice)}</b></span><span>R:R: <b>{num(proposal.expectedRR)}</b></span><span>Riesgo: <b>{money(allocation.riskUsd)}</b></span></div><ul>{reasons.map((reason, i) => <li key={i}>{reason}</li>)}</ul><Table headers={['Factor', 'Puntos']} rows={Object.entries(record.scoreBreakdown || proposal.scoreBreakdown || {}).filter(([,value]) => typeof value === 'number').map(([key, value]) => <tr key={key}><td>{status(key)}</td><td>{num(value, 3)}</td></tr>)} empty="El registro no contiene un desglose histórico." /></Card>
  {trace && <Card title="Trayectoria observada del retroceso"><p className="hint">Diagnóstico, no una nueva regla de entrada. Cerca de EMA no demuestra por sí solo que haya ocurrido una corrección.</p><div className="summary-list">{[['Etapa',status(trace.stage)],['Tendencia observada',date(trace.trendDetectedAt)],['Inicio de corrección',date(trace.pullbackStartedAt)],['Profundidad máxima',price(trace.maxPullbackDepth)],['Confirmación',date(trace.confirmationTimestamp)],['Volumen candidato / trigger',num(trace.candidateVolumeRatio)+' / '+num(trace.triggerVolumeRatio)]].map(([label,value])=><span key={label}>{label}<b>{value}</b></span>)}</div><details><summary>RSI, ROC, volumen y distancia EMA a lo largo del setup</summary><JsonBlock value={trace}/></details></Card>}</>;
}

function DetailModal({ detail, close }) {
  const record = detail.opportunity || detail.decision;
  return (
    <Modal title={detail.loading ? "Cargando..." : detail.opportunity ? "Detalle de oportunidad" : "Detalle de decisión"} close={close}>
        {detail.loading && <SectionLoading text="Cargando contexto y razones de la decisión…" />}
        {!detail.loading && (
          <>
            <div className="metrics compact">
              <Metric label="Contrato" value={record?.symbol} />
              <Metric label="Estrategia" value={status(record?.strategy)} />
              <Metric label="Estado" value={status(record?.status)} />
              <Metric label="Score" value={record?.score ?? "—"} />
            </div>
            {detail.opportunity && (
              <>
                <h3>Razones, riesgos y advertencias</h3>
                <ul>
                  {(record.reasons?.items || []).map((item, index) => (
                    <li key={`r${index}`}>{item}</li>
                  ))}
                  {(record.risks?.items || []).map((item, index) => (
                    <li key={`k${index}`}>{item}</li>
                  ))}
                  {(record.warnings?.items || []).map((item, index) => (
                    <li key={`w${index}`}>{item}</li>
                  ))}
                </ul>
                <h3>Desglose del score</h3>
                <DecisionExplanation record={record} />
                <JsonBlock value={record.scoreBreakdown} />
                <h3>Impacto y asignación de cartera</h3>
                <JsonBlock value={record.portfolio} />
                <h3>Historial de la oportunidad</h3>
                <JsonBlock value={record.decisionHistory} />
              </>
            )}
            {detail.decision && (
              <>
                <h3>Contexto y razones</h3>
                <DecisionExplanation record={record} />
                <JsonBlock
                  value={{
                    reasons: record.reasons,
                    scoreBreakdown: record.scoreBreakdown,
                    portfolio: record.portfolio,
                  }}
                />
                <h3>Propuesta</h3>
                <JsonBlock value={record.proposal} />
              </>
            )}
          </>
        )}
    </Modal>
  );
}

export default App;
