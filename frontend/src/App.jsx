import React, { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import {
  money,
  price,
  ratio,
  percent,
  date,
  status,
  num,
  setMoneyAsset,
} from "./format";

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

function Card({ title, children, extra, className = "" }) {
  return (
    <section className={`card ${className}`}>
      <div className="card-head">
        <h2>{title}</h2>
        {extra}
      </div>
      {children}
    </section>
  );
}
function Metric({ label, value, sub, tone = "" }) {
  return (
    <div className={`metric ${tone}`}>
      <span>{label}</span>
      <strong>{value ?? "—"}</strong>
      {sub && <small>{sub}</small>}
    </div>
  );
}
function Empty({ children }) {
  return <div className="empty">{children}</div>;
}
function Badge({ children, tone = "" }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
function Table({ headers, rows, empty }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((header) => (
              <th key={header}>{header}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.length ? (
            rows
          ) : (
            <tr>
              <td colSpan={headers.length}>
                <Empty>{empty}</Empty>
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
function JsonBlock({ value }) {
  return <pre className="json">{JSON.stringify(value ?? {}, null, 2)}</pre>;
}
function SectionLoading({ text = "Cargando información…" }) {
  return (
    <div className="section-loading">
      <div className="spinner" />
      <span>{text}</span>
    </div>
  );
}
function SectionError({ message, retry = () => window.location.reload() }) {
  return (
    <div className="section-error">
      <h2>No se pudo cargar esta sección</h2>
      <p>{message || "Ocurrió un problema al consultar el servidor."}</p>
      <button className="button primary" onClick={retry}>
        Reintentar
      </button>
    </div>
  );
}
function Pager({ page, pages, setPage }) {
  if (pages <= 1) return null;
  return (
    <div className="pager">
      <button
        className="button small ghost"
        disabled={page <= 1}
        onClick={() => setPage(page - 1)}
      >
        Anterior
      </button>
      <span>
        Página {page} de {pages}
      </span>
      <button
        className="button small ghost"
        disabled={page >= pages}
        onClick={() => setPage(page + 1)}
      >
        Siguiente
      </button>
    </div>
  );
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
          <>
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
          </>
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
            Capital ficticio inicial ({asset})
            <input
              type="number"
              min="100"
              step="100"
              value={capital}
              onChange={(event) => setCapital(Number(event.target.value))}
            />
            <small>
              Capital máximo que el motor podrá administrar en PAPER. No es un
              objetivo de ganancias.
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
  const load = useCallback(async () => {
    if (!authed) return;
    setBootstrapError(null);
    try {
      const request = Promise.all([api.get("/dashboard"), api.get("/config")]);
      const [dashboard, configuration] = await Promise.race([
        request,
        new Promise((_, reject) =>
          setTimeout(() => {
            const failure = new Error(
              "El servidor tardó demasiado en recuperar el estado inicial.",
            );
            failure.code = "BOOTSTRAP_TIMEOUT";
            reject(failure);
          }, 15000),
        ),
      ]);
      setData(dashboard);
      setConfig(configuration);
      setLastRefresh(new Date());
      setError("");
    } catch (reason) {
      if (reason.message.includes("sesión")) {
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
      setLoading(false);
    }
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
    const endpoints = {
      scanner: "/scanner",
      opportunities: "/opportunities",
      portfolio: "/portfolio",
      decisions: "/decisions",
      learning: "/learning",
      research: "/backtests",
    };
    if (!authed || !endpoints[page]) return;
    let active = true;
    setRowLoading((old) => ({ ...old, [page]: true }));
    const refresh = () =>
      api
        .get(endpoints[page])
        .then((value) => {
          if (!active) return;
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
  }, [page, authed]);
  const action = async (key, fn, success) => {
    if (busy) return;
    setBusy(key);
    setError("");
    try {
      await fn();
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
    <div className="shell">
      <aside className="sidebar">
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
      </aside>
      <main className="main">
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
              {status(d.systemHealth)}
            </Badge>
            <Badge tone={d.mode === "LIVE" ? "danger" : "paper"}>
              {d.mode || "PAPER"}
            </Badge>
            <Badge>{d.settlementAsset || c.settlementAsset || "USDT"}</Badge>
            <Badge tone={d.state === "RUNNING" ? "good" : "warn"}>
              {status(d.state)}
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
              <CommandCenter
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
            {page === "center" && d.mode === "PAPER" && <LiveAccount />}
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
                  data={
                    rows.portfolio || { capital: risk, portfolio, positions }
                  }
                  close={close}
                  busy={busy}
                />
              ))}
            {page === "decisions" &&
              (rowLoading.decisions && !rows.decisions ? (
                <SectionLoading text="Cargando decisiones…" />
              ) : rowError.decisions ? (
                <SectionError message={rowError.decisions} />
              ) : (
                <Decisions
                  items={rows.decisions || []}
                  open={(id) => showDetail("decisions", id)}
                />
              ))}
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
              <Settings config={c} action={action} busy={busy} />
            )}
            {page === "help" && <Glossary />}
          </>
        )}
        {detail && (
          <DetailModal detail={detail} close={() => setDetail(null)} />
        )}
      </main>
    </div>
  );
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
  return (
    <>
      <div className="metrics">
        <Metric label="Capital asignado" value={money(p.allocatedCapital)} />
        <Metric label="Equity operativo" value={money(risk.equity)} />
        <Metric label="Capital libre" value={money(risk.freeCapital)} />
        <Metric
          label="Riesgo abierto"
          value={money(risk.openRisk)}
          sub={`Límite ${money(((risk.riskBasis || 0) * (p.maxTotalOpenRiskPct || 0)) / 100)}`}
        />
        <Metric
          label="Posiciones"
          value={`${positions.length} / ${p.maxOpenPositions || "—"}`}
        />
      </div>
      <div className="metrics">
        <Metric label="LONG risk" value={money(portfolio.longRisk)} />
        <Metric label="SHORT risk" value={money(portfolio.shortRisk)} />
        <Metric
          label="Mercados"
          value={`${d.scan?.eligible || 0} elegibles`}
          sub={`${d.scan?.total || 0} descubiertos`}
        />
        <Metric label="Active Watch" value={d.scan?.watchlist?.length || 0} />
        <Metric label="Oportunidades" value={ops.length} />
      </div>
      <div className="grid two">
        <Card
          title="Motor autónomo"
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
          {risk.reason && <div className="alert warn">{risk.reason}</div>}
          {d.privateValidationRequired && d.mode === "LIVE" && (
            <div className="alert danger">
              LIVE autónomo bloqueado: falta validación privada y habilitación
              explícita del servidor.
            </div>
          )}
          <div className="button-row">
            <button
              className="button primary"
              disabled={
                Boolean(busy) ||
                d.state === "RUNNING" ||
                (d.mode === "LIVE" && d.privateValidationRequired)
              }
              onClick={() =>
                action(
                  "start",
                  () =>
                    api.post("/engine/start", {
                      confirmLive:
                        d.mode === "LIVE" &&
                        window.confirm("LIVE utiliza dinero real. ¿Confirma?"),
                    }),
                  "Motor autónomo iniciado.",
                )
              }
            >
              {busy === "start" ? "Iniciando..." : "Iniciar autónomo"}
            </button>
            <button
              className="button secondary"
              disabled={Boolean(busy) || d.state !== "RUNNING"}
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
              disabled={Boolean(busy) || d.state === "STOPPED"}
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
        <Card title="Rendimiento neto">
          <div className="metrics compact">
            <Metric label="Hoy" value={money(performance.today?.netPnl)} />
            <Metric label="7 días" value={money(performance.days7?.netPnl)} />
            <Metric label="30 días" value={money(performance.days30?.netPnl)} />
            <Metric label="Fees hoy" value={money(performance.today?.fees)} />
          </div>
          <div className="inline-stats">
            <span>
              Equity inicial: <b>{money(performance.startingEquity)}</b>
            </span>
            <span>
              Equity actual: <b>{money(performance.endingEquity)}</b>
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
              Drawdown máximo: <b>{percent(performance.maxDrawdownPct)}</b>
            </span>
            <span>
              Funding: <b>{money(performance.today?.funding)}</b>
            </span>
            <span>
              Rechazadas: <b>{performance.rejected ?? 0}</b>
            </span>
          </div>
          {(performance.topStrategy || performance.worstStrategy) && (
            <p className="hint">
              Mejor estrategia: {performance.topStrategy?.strategy || "—"} ·
              Peor estrategia: {performance.worstStrategy?.strategy || "—"}
            </p>
          )}
          <p className="hint">
            Último escaneo: {date(d.scan?.last)} · Pantalla actualizada:{" "}
            {date(lastRefresh)}
          </p>
        </Card>
      </div>
      <Card title="Conexiones del sistema">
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
        <PositionTable positions={positions} close={close} busy={busy} />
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
    </>
  );
}

function Scanner({ data = {}, busy, action, settlementAsset = "USDT" }) {
  const [page, setPage] = useState(1),
    pageSize = 25,
    marketRows = data.rows || [],
    pages = Math.max(1, Math.ceil(marketRows.length / pageSize)),
    visibleRows = marketRows.slice((page - 1) * pageSize, page * pageSize);
  const watch = new Map(
    (data.watchlist || []).map((item) => [item.symbol, item]),
  );
  useEffect(() => setPage(1), [data.last, settlementAsset]);
  return (
    <>
      <Card
        title="Escaneo amplio y Active Watch"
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
        <div className="chips">
          {[...watch.values()].map((item) => (
            <span className="chip active" key={item.symbol}>
              {item.symbol} <b>{item.watchPriorityScore}</b>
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
                {row.symbol}
                {watch.has(row.symbol) && (
                  <Badge tone="paper">Active Watch</Badge>
                )}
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
              <td>{watch.get(row.symbol)?.watchPriorityScore ?? "—"}</td>
              <td>
                <Badge tone={row.eligible ? "good" : "warn"}>
                  {row.eligible ? "Elegible" : status(row.reason)}
                </Badge>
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

function Opportunities({ items, open }) {
  const [filter, setFilter] = useState(""),
    [page, setPage] = useState(1),
    pageSize = 25;
  const filtered = items.filter((item) => !filter || item.status === filter),
    pages = Math.max(1, Math.ceil(filtered.length / pageSize)),
    visible = filtered.slice((page - 1) * pageSize, page * pageSize);
  useEffect(() => setPage(1), [filter]);
  return (
    <Card title="Lifecycle de oportunidades">
      <p className="hint">
        Incluye setups detectados, listos, ejecutados, rechazados, vencidos e
        invalidados.
      </p>
      <div className="filter-bar">
        <label>
          Estado
          <select
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          >
            <option value="">Todos</option>
            {[...new Set(items.map((item) => item.status).filter(Boolean))].map(
              (value) => (
                <option key={value} value={value}>
                  {status(value)}
                </option>
              ),
            )}
          </select>
        </label>
        <span>{filtered.length} oportunidades</span>
      </div>
      <Table
        headers={[
          "Creada",
          "Contrato",
          "Régimen",
          "Conf.",
          "Estrategia",
          "Dirección",
          "Score",
          "Estado",
          "Entrada",
          "Stop",
          "R:R",
          "Riesgo",
          "Funding",
          "Spread",
          "Detalle",
        ]}
        rows={visible.map((item) => (
          <tr key={item.id}>
            <td>{date(item.detectedAt || item.createdAt)}</td>
            <td>{item.symbol}</td>
            <td>{status(item.regime)}</td>
            <td>{item.regimeConfidence}/100</td>
            <td>{status(item.strategy)}</td>
            <td>
              <Badge tone={item.direction === "LONG" ? "good" : "danger"}>
                {item.direction}
              </Badge>
            </td>
            <td>
              <b>{ratio(item.score)}</b>
            </td>
            <td>
              <Badge
                tone={
                  item.status === "EXECUTED"
                    ? "good"
                    : String(item.status).startsWith("REJECTED")
                      ? "warn"
                      : ""
                }
              >
                {status(item.status)}
              </Badge>
            </td>
            <td>{price(item.entryReference)}</td>
            <td>{price(item.stopPrice || item.invalidationPrice)}</td>
            <td>{ratio(item.expectedRR)}</td>
            <td>{money(item.riskUsd, item.settlementAsset)}</td>
            <td>{percent(Number(item.funding || 0) * 100)}</td>
            <td>{percent(item.spreadPct)}</td>
            <td>
              <button
                className="button small ghost"
                onClick={() => open(item.id)}
              >
                Abrir
              </button>
            </td>
          </tr>
        ))}
        empty="No hay oportunidades persistidas todavía. No operar es válido cuando ningún setup alcanza calidad suficiente."
      />
      <Pager page={Math.min(page, pages)} pages={pages} setPage={setPage} />
    </Card>
  );
}

function Portfolio({ data, close, busy }) {
  const risk = data.capital || {},
    detail = data.portfolio || {},
    positions = data.positions || [];
  return (
    <>
      <div className="metrics">
        <Metric label="Equity" value={money(risk.equity)} />
        <Metric label="Margen usado" value={money(risk.usedMargin)} />
        <Metric label="Open risk" value={money(risk.openRisk)} />
        <Metric
          label="LONG / SHORT"
          value={`${money(detail.longRisk)} / ${money(detail.shortRisk)}`}
        />
        <Metric label="Nocional" value={money(detail.totalNotional)} />
      </div>
      <Card title="Cartera activa">
        <PositionTable positions={positions} close={close} busy={busy} />
      </Card>
      <div className="grid two">
        <Card title="Concentración por estrategia">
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
        </Card>
        <Card title="Correlación entre posiciones">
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
        </Card>
      </div>
      <Card title="Historial de operaciones">
        <History />
      </Card>
    </>
  );
}

function Decisions({ items, open }) {
  const [filters, setFilters] = useState({
      symbol: "",
      strategy: "",
      outcome: "",
      regime: "",
      date: "",
    }),
    [page, setPage] = useState(1),
    pageSize = 25;
  const set = (key, value) => setFilters((old) => ({ ...old, [key]: value }));
  const filtered = items.filter(
    (item) =>
      (!filters.symbol ||
        String(item.symbol || "").includes(filters.symbol.toUpperCase())) &&
      (!filters.strategy || item.strategy === filters.strategy) &&
      (!filters.outcome || item.status === filters.outcome) &&
      (!filters.regime || item.regime === filters.regime) &&
      (!filters.date ||
        String(item.createdAt || "").slice(0, 10) >= filters.date),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / pageSize)),
    visible = filtered.slice((page - 1) * pageSize, page * pageSize);
  useEffect(
    () => setPage(1),
    [
      filters.symbol,
      filters.strategy,
      filters.outcome,
      filters.regime,
      filters.date,
    ],
  );
  return (
    <Card title="Diario de decisiones">
      <p className="hint">
        Cada ciclo explica por qué se ejecutó, rechazó o descartó un mercado.
        Los snapshots repetitivos se deduplican por ciclo.
      </p>
      <div className="filter-grid">
        <label>
          Contrato
          <input
            placeholder="Ej. SOL"
            value={filters.symbol}
            onChange={(event) => set("symbol", event.target.value)}
          />
        </label>
        <label>
          Estrategia
          <select
            value={filters.strategy}
            onChange={(event) => set("strategy", event.target.value)}
          >
            <option value="">Todas</option>
            {[
              ...new Set(items.map((item) => item.strategy).filter(Boolean)),
            ].map((value) => (
              <option key={value} value={value}>
                {status(value)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Resultado
          <select
            value={filters.outcome}
            onChange={(event) => set("outcome", event.target.value)}
          >
            <option value="">Todos</option>
            {[...new Set(items.map((item) => item.status).filter(Boolean))].map(
              (value) => (
                <option key={value} value={value}>
                  {status(value)}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          Régimen
          <select
            value={filters.regime}
            onChange={(event) => set("regime", event.target.value)}
          >
            <option value="">Todos</option>
            {[...new Set(items.map((item) => item.regime).filter(Boolean))].map(
              (value) => (
                <option key={value} value={value}>
                  {status(value)}
                </option>
              ),
            )}
          </select>
        </label>
        <label>
          Desde
          <input
            type="date"
            value={filters.date}
            onChange={(event) => set("date", event.target.value)}
          />
        </label>
      </div>
      <Table
        headers={[
          "Fecha",
          "Contrato",
          "Estrategia",
          "Dirección",
          "Régimen",
          "Score",
          "Resultado",
          "Razón",
          "Detalle",
        ]}
        rows={visible.map((item) => (
          <tr key={item.id}>
            <td>{date(item.createdAt)}</td>
            <td>{item.symbol}</td>
            <td>{status(item.strategy)}</td>
            <td>{item.direction || "—"}</td>
            <td>{status(item.regime)}</td>
            <td>{item.score ?? "—"}</td>
            <td>
              <Badge
                tone={
                  item.status === "EXECUTED"
                    ? "good"
                    : String(item.status).startsWith("REJECTED")
                      ? "warn"
                      : ""
                }
              >
                {status(item.status)}
              </Badge>
            </td>
            <td className="wide">{item.reasons?.items?.join(" · ") || "—"}</td>
            <td>
              <button
                className="button small ghost"
                onClick={() => open(item.id)}
              >
                Abrir
              </button>
            </td>
          </tr>
        ))}
        empty="Todavía no hay decisiones registradas."
      />
      <Pager page={Math.min(page, pages)} pages={pages} setPage={setPage} />
    </Card>
  );
}

function PositionTable({ positions, close, busy }) {
  return (
    <Table
      headers={[
        "Modo",
        "Contrato",
        "Lado",
        "Estrategia",
        "Entrada",
        "Cantidad",
        "Stop actual",
        "Objetivo",
        "Riesgo",
        "Margen",
        "Leverage",
        "Estado",
        "Acción",
      ]}
      rows={positions.map((position) => (
        <tr key={position.id}>
          <td>
            <Badge tone={position.mode === "LIVE" ? "danger" : "paper"}>
              {position.mode}
            </Badge>
          </td>
          <td>{position.symbol}</td>
          <td>{position.side}</td>
          <td>{status(position.strategy)}</td>
          <td>{price(position.entryPrice)}</td>
          <td>{price(position.remainingQuantity)}</td>
          <td>{price(position.currentStop || position.stopPrice)}</td>
          <td>{price(position.targetPrice)}</td>
          <td>{money(position.plannedRiskUsd, position.settlementAsset)}</td>
          <td>{money(position.margin, position.settlementAsset)}</td>
          <td>{position.leverage ? `${position.leverage}x` : "—"}</td>
          <td>
            <Badge
              tone={position.status === "OPEN_PROTECTED" ? "good" : "warn"}
            >
              {status(position.status)}
            </Badge>
          </td>
          <td>
            <button
              className="button small danger"
              disabled={
                Boolean(busy) ||
                !["OPEN_PROTECTED", "OPEN_UNPROTECTED"].includes(
                  position.status,
                ) ||
                position.managedByBot === false
              }
              title={
                position.managedByBot === false
                  ? "Posición importada: sólo lectura"
                  : ""
              }
              onClick={() =>
                window.confirm(
                  `¿Cerrar ${position.mode} ${position.symbol} ${position.side} a mercado?`,
                ) && close(position)
              }
            >
              Cerrar
            </button>
          </td>
        </tr>
      ))}
      empty="No hay posiciones abiertas. El motor espera una oportunidad válida."
    />
  );
}

function LiveAccount() {
  const [live, setLive] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const refresh = () =>
      api
        .get("/live-account")
        .then((value) => {
          if (active) {
            setLive(value);
            setError("");
          }
        })
        .catch((reason) => active && setError(reason.message));
    void refresh();
    const timer = setInterval(() => void refresh(), 30000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  return (
    <Card
      title="Cuenta real Binance · sólo lectura"
      extra={<Badge tone="danger">LIVE REAL</Badge>}
    >
      {error ? (
        <div className="alert warn">
          No se pudo consultar la cuenta real: {error}
        </div>
      ) : !live ? (
        <Empty>Consultando Binance...</Empty>
      ) : !live.configured ? (
        <Empty>
          Credenciales LIVE no configuradas. PAPER funciona sin ellas.
        </Empty>
      ) : (
        <>
          <p className="hint">
            Última sincronización: {date(live.account?.updatedAt)}. Las
            posiciones importadas nunca se modifican sin adopción explícita.
          </p>
          <PositionTable
            positions={live.positions || []}
            close={() => {}}
            busy="readonly"
          />
        </>
      )}
    </Card>
  );
}
function History() {
  const [items, setItems] = useState([]),
    [loading, setLoading] = useState(true),
    [error, setError] = useState(""),
    [page, setPage] = useState(1),
    pageSize = 25;
  const load = useCallback(() => {
    setLoading(true);
    setError("");
    api
      .get("/history")
      .then(setItems)
      .catch((reason) => setError(reason.message))
      .finally(() => setLoading(false));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  if (loading) return <SectionLoading text="Cargando historial…" />;
  if (error) return <SectionError message={error} retry={load} />;
  const pages = Math.max(1, Math.ceil(items.length / pageSize)),
    visible = items.slice((page - 1) * pageSize, page * pageSize);
  return (
    <><Table
      headers={[
        "Cierre",
        "Modo",
        "Contrato",
        "Lado",
        "Estrategia",
        "Entrada",
        "Salida",
        "Neto",
        "R",
        "MFE",
        "MAE",
        "Motivo",
      ]}
      rows={visible.map((item) => (
        <tr key={item.id}>
          <td>{date(item.closedAt)}</td>
          <td>{item.mode}</td>
          <td>{item.symbol}</td>
          <td>{item.side}</td>
          <td>{status(item.strategy)}</td>
          <td>{price(item.entryPrice)}</td>
          <td>{price(item.exitPrice)}</td>
          <td>{money(item.netPnl, item.settlementAsset)}</td>
          <td>{ratio(item.realizedR)}</td>
          <td>{money(item.mfe, item.settlementAsset)}</td>
          <td>{money(item.mae, item.settlementAsset)}</td>
          <td>{status(item.closeReason)}</td>
        </tr>
      ))}
      empty="Todavía no hay operaciones cerradas."
    /><Pager page={Math.min(page, pages)} pages={pages} setPage={setPage} /></>
  );
}

function Learning({ data, action, busy }) {
  const [minScore, setMinScore] = useState(75);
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
          <Metric label="Órdenes LIVE" value={data?.shadow?.ordersSent ?? 0} />
        </div>
      </Card>
      <Card title="Rendimiento por contexto">
        <Table
          headers={[
            "Contexto",
            "Muestra",
            "Muestra efectiva",
            "Neto",
            "Expectancy R",
            "Profit factor",
            "Ajuste",
          ]}
          rows={(data?.stats || []).map((item) => (
            <tr key={item.key}>
              <td>{item.key}</td>
              <td>{item.count}</td>
              <td>{item.effectiveSample}</td>
              <td>{money(item.netPnl)}</td>
              <td>{ratio(item.weightedExpectancyR)}</td>
              <td>{ratio(item.profitFactor)}</td>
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
    [trainDays, setTrain] = useState(30),
    [testDays, setTest] = useState(10),
    [stepDays, setStep] = useState(10);
  useEffect(
    () => setSymbols(`BTC${settlementAsset},ETH${settlementAsset}`),
    [settlementAsset],
  );
  return (
    <>
      <Card title="Backtest multi-símbolo y walk-forward">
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
        <Table
          headers={[
            "Fecha",
            "Contratos",
            "Estrategia",
            "Estado",
            "Trades",
            "Neto",
            "Expectancy R",
            "Drawdown",
            "Portfolio rejects",
            "Walk-forward",
            "Error",
          ]}
          rows={runs.map((run) => (
            <tr key={run.id}>
              <td>{date(run.createdAt)}</td>
              <td>{run.symbol}</td>
              <td>{status(run.strategy)}</td>
              <td>{status(run.status)}</td>
              <td>{run.metrics?.trades ?? "—"}</td>
              <td>{money(run.metrics?.netPnl, run.settlementAsset)}</td>
              <td>{ratio(run.metrics?.expectancyR)}</td>
              <td>{percent(run.metrics?.maxDrawdownPct)}</td>
              <td>{run.metrics?.rejectedByPortfolio ?? "—"}</td>
              <td>
                {run.metrics?.walkForward?.length
                  ? `${run.metrics.walkForward.length} símbolos`
                  : "—"}
              </td>
              <td>{run.error || "—"}</td>
            </tr>
          ))}
          empty="No se ejecutaron backtests."
        />
      </Card>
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
      "Mercados laterales o sin tendencia fuerte.",
      "Un extremo RSI que empieza a revertir.",
      "Estructura rota, candidato vencido o cambio de régimen.",
      "Objetivo, parcial, break-even y trailing configurables.",
    ],
    TREND_PULLBACK: [
      "Tendencia clara en 1h/4h.",
      "Corrección que conserva estructura y recupera momentum.",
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
function NumberField({ label, value, help, set }) {
  return (
    <label>
      {label}
      <input
        type="number"
        step="any"
        value={value ?? ""}
        onChange={(event) => set(Number(event.target.value))}
      />
      <small>{help}</small>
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
        "Ganancia bruta dividida por pérdida bruta. Requiere una muestra suficiente para ser útil.",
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

function Settings({ config, action, busy }) {
  const [policy, setPolicy] = useState(config.policy || {}),
    [mode, setMode] = useState(config.mode || "PAPER"),
    [settlementAsset, setSettlementAsset] = useState(
      config.settlementAsset || "USDT",
    ),
    [keys, setKeys] = useState({ apiKey: "", apiSecret: "" }),
    [tg, setTg] = useState({ token: "", chatId: "", enabled: false }),
    [diagnostic, setDiagnostic] = useState(null);
  useEffect(() => {
    setPolicy(config.policy || {});
    setMode(config.mode || "PAPER");
    setSettlementAsset(config.settlementAsset || "USDT");
  }, [config.revision]);
  const dirty =
    mode !== config.mode ||
    settlementAsset !== config.settlementAsset ||
    JSON.stringify(policy) !== JSON.stringify(config.policy || {});
  const update = (key, value) => setPolicy((old) => ({ ...old, [key]: value }));
  return (
    <>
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
        {config.privateValidationRequired && (
          <div className="alert warn">
            LIVE autónomo está deshabilitado por defecto. El diagnóstico privado
            es sólo lectura.
          </div>
        )}
        {dirty && (
          <div className="alert warn">
            Cambios sin guardar. Se aplican al próximo inicio.
          </div>
        )}
        <div className="form-grid">
          <label>
            Modo
            <select
              value={mode}
              onChange={(event) => setMode(event.target.value)}
            >
              <option>PAPER</option>
              <option disabled={!config.liveAvailable}>LIVE</option>
            </select>
            <small>
              PAPER usa mercado real y ejecución ficticia. LIVE requiere
              habilitación explícita del servidor.
            </small>
          </label>
          <label>
            Moneda de liquidación
            <select
              value={settlementAsset}
              disabled={config.state !== "STOPPED"}
              onChange={(event) => setSettlementAsset(event.target.value)}
            >
              <option value="USDC">USDC</option>
              <option value="USDT">USDT</option>
            </select>
            <small>
              Define el universo y la moneda de capital, margen, riesgo y PnL.
              Con USDC se incluyen, por ejemplo, BTCUSDC y ETHUSDC; sus pares
              USDT quedan fuera.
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
                label={label.replace("USDT", settlementAsset)}
                value={policy[key]}
                help={help}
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
                help={help}
                set={(value) => update(key, value)}
              />
            ))}
          {scannerFields.map(([key, label, help]) => (
            <NumberField
              key={key}
              label={label.replace("USDT", settlementAsset)}
              value={policy[key]}
              help={help}
              set={(value) => update(key, value)}
            />
          ))}
        </div>
        <div className="form-grid toggles">
          <label className="switch">
            <input
              type="checkbox"
              checked={Boolean(policy.autoCompound)}
              onChange={(event) => update("autoCompound", event.target.checked)}
            />
            <span>
              Capitalización automática
              <small>
                El tamaño sigue el equity sin aumentar el porcentaje de riesgo
                configurado.
              </small>
            </span>
          </label>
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
      <Card title="Guardar configuración">
        <div className="button-row">
          <button
            className="button primary"
            disabled={Boolean(busy) || config.state !== "STOPPED" || !dirty}
            onClick={() =>
              action(
                "config",
                () =>
                  api.put("/config", {
                    policy,
                    mode,
                    settlementAsset,
                    confirmLive:
                      mode === "LIVE" &&
                      window.confirm(
                        "¿Confirma configurar LIVE con dinero real?",
                      ),
                  }),
                "Configuración persistida.",
              )
            }
          >
            {busy === "config" ? "Guardando..." : "Guardar configuración"}
          </button>
          <span className="hint">El motor debe estar detenido.</span>
        </div>
      </Card>
      <div className="grid two">
        <Card title="Binance LIVE">
          <p className="hint">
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
          {diagnostic && <JsonBlock value={diagnostic} />}
        </Card>
        <Card title="Telegram">
          <p className="hint">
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
          <div className="button-row">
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
        </Card>
      </div>
    </>
  );
}

function DetailModal({ detail, close }) {
  const record = detail.opportunity || detail.decision;
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => event.target === event.currentTarget && close()}
    >
      <section className="modal">
        <div className="card-head">
          <h2>
            {detail.loading
              ? "Cargando..."
              : detail.opportunity
                ? "Detalle de oportunidad"
                : "Detalle de decisión"}
          </h2>
          <button className="button small ghost" onClick={close}>
            Cerrar
          </button>
        </div>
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
                <h3>Score breakdown</h3>
                <JsonBlock value={record.scoreBreakdown} />
                <h3>Impacto y asignación de cartera</h3>
                <JsonBlock value={record.portfolio} />
                <h3>Lifecycle</h3>
                <JsonBlock value={record.decisionHistory} />
              </>
            )}
            {detail.decision && (
              <>
                <h3>Contexto y razones</h3>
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
      </section>
    </div>
  );
}

export default App;
