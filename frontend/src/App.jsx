import React, { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { TradingProvider, useTrading } from "./trading-context";
import { groups, pageFromPath, pagePath } from "./navigation";
import {
  Button,
  Icon,
  Badge,
  LoadingState,
  ErrorState,
  Alert,
} from "./components/ui";
import { CommandCenter, Portfolio } from "./components/general";
import {
  Markets,
  FuturesOpportunities,
} from "./components/futures";
import { FuturesSettings } from "./components/settings";
import {MakerPanel,MakerMarkets,MakerActivity,MakerSettings} from './components/market-making';
import Connections from "./components/connections";
export function Login({ onLogin }) {
  const [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null);
  async function login(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await api.post("/login", { username, password });
      sessionStorage.setItem("v3_token", result.token);
      onLogin();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <div className="login-story">
        <div className="brand">
          <span className="brand-mark">V3</span>
          <span>Trading Bot V3</span>
        </div>
        <h1>
          Tu sistema de trading.
          <br />
          <span>Todo bajo control.</span>
        </h1>
        <p>
          Binance Futures y Market Making, con capital independiente,
          límites claros y trazabilidad de cada operación.
        </p>
        <div className="login-products">
          <div>
            <Icon name="market" />
            <strong>Futuros</strong>
            <span>Contratos perpetuos</span>
          </div>
          <div>
            <Icon name="market" />
            <strong>Market Making</strong>
            <span>Liquidez pasiva · SHADOW / PAPER</span>
          </div>
        </div>
        <small>Capital y controles independientes</small>
      </div>
      <div className="login-form-wrap">
        <form className="login-form" onSubmit={login}>
          <span className="eyebrow">Trading Bot V3</span>
          <h2>Iniciá sesión</h2>
          <p>Accedé a tu centro de mando.</p>
          <label>
            Usuario
            <input
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>
          <label>
            Contraseña
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
            />
          </label>
          {error && <ErrorState error={error} />}
          <Button variant="primary" type="submit" loading={busy}>
            Entrar
            <Icon name="arrow" />
          </Button>
        </form>
      </div>
    </div>
  );
}
function Workspace({ logout }) {
  const [page, setPage] = useState(() =>
      pageFromPath(window.location.pathname),
    ),
    [drawer, setDrawer] = useState(false),
    [connections, setConnections] = useState(false),
    { data, error, loading, refresh } = useTrading();
  function navigate(next, params) {
    const query = params ? "?" + new URLSearchParams(params) : "";
    window.history.pushState(null, "", pagePath(next) + query);
    setPage(next);
    setDrawer(false);
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  useEffect(() => {
    const pop = () => {
      setPage(pageFromPath(window.location.pathname));
      setDrawer(false);
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);
  const group = groups.find((g) => g.pages.some((p) => p.key === page)),
    active = group?.pages.find((p) => p.key === page);
  return (
    <div className="app-shell">
      {drawer && (
        <button
          className="sidebar-scrim"
          aria-label="Cerrar navegación"
          onClick={() => setDrawer(false)}
        />
      )}
      <aside className={"sidebar " + (drawer ? "open" : "")}>
        <a
          className="brand"
          href="/"
          onClick={(e) => {
            e.preventDefault();
            navigate("center");
          }}
        >
          <span className="brand-mark">V3</span>
          <span>
            Trading Bot<small>V3</small>
          </span>
        </a>
        <nav aria-label="Navegación principal">
          {groups.map((g) => (
            <div className="nav-group" key={g.label}>
              <span className="nav-group-label">{g.label}</span>
              {g.pages.map((p) => (
                <a
                  key={p.key}
                  className={"nav-item " + (page === p.key ? "active" : "")}
                  href={p.path}
                  aria-current={page === p.key ? "page" : undefined}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(p.key);
                  }}
                >
                  <Icon name={p.icon} />
                  <span>{p.label}</span>
                  {page === p.key && <i />}
                </a>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-footer">
          <span>
            <i className="status-dot good" />
            Sesión local segura
          </span>
          <Button variant="ghost small" onClick={logout}>
            <Icon name="logout" />
            Salir
          </Button>
        </div>
      </aside>
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-location">
            <Button
              variant="icon ghost mobile-menu"
              aria-label="Abrir navegación"
              onClick={() => setDrawer(true)}
            >
              <Icon name="menu" />
            </Button>
            <span>
              {group?.label}
              <b>/</b>
              {active?.label}
            </span>
          </div>
          <div className="topbar-tools">
            <Badge
              tone={data?.system.state === "OPERATIONAL" ? "good" : "warn"}
            >
              <i className="status-dot" />
              {error
                ? "Sistema: atención"
                : data?.system.state === "OPERATIONAL"
                  ? "Sistema: operativo"
                  : "Sistema: atención"}
            </Badge>
            <Button
              variant="icon ghost"
              title="Conexiones"
              aria-label="Conexiones"
              onClick={() => setConnections(true)}
            >
              <Icon name="settings" />
            </Button>
          </div>
        </header>
        <main className="content" key={page}>
          {loading && !data ? (
            <LoadingState text="Conectando con Trading Bot V3…" />
          ) : !data ? (
            <ErrorState error={error} retry={refresh} />
          ) : (
            <>
              {error && (
                <Alert>
                  No se pudo actualizar. Se conservan los últimos datos; el
                  sistema volverá a intentarlo.
                </Alert>
              )}
              {page === "center" && <CommandCenter navigate={navigate} />}{" "}
              {page === "portfolio" && <Portfolio navigate={navigate} />}{" "}
              {page === "scanner" && <Markets />}{" "}
              {page === "decisions" && <FuturesOpportunities />}{" "}
              {page === "settings" && (
                <FuturesSettings connections={() => setConnections(true)} />
              )}{" "}
              {page==='maker'&&<MakerPanel/>}
              {page==='makerMarkets'&&<MakerMarkets/>}
              {page==='makerActivity'&&<MakerActivity/>}
              {page==='makerSettings'&&<MakerSettings/>}

            </>
          )}
        </main>
      </div>
      {connections && <Connections close={() => setConnections(false)} />}
    </div>
  );
}
export default function App() {
  const [authed, setAuthed] = useState(
      () => !!sessionStorage.getItem("v3_token"),
    ),
    logout = useCallback(() => {
      sessionStorage.removeItem("v3_token");
      setAuthed(false);
    }, []);
  return authed ? (
    <TradingProvider onLogout={logout}>
      <Workspace logout={logout} />
    </TradingProvider>
  ) : (
    <Login onLogin={() => setAuthed(true)} />
  );
}
