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
  DataTimestamp,
} from "./components/ui";
import { CommandCenter } from "./components/general";
import HistoryPage from './components/history';
import {
  Markets,
  FuturesOpportunities,
} from "./components/futures";
import { FuturesSettings } from "./components/settings";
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
      await api.post("/login", { username, password });

      onLogin();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="login-page">
      <div className="login-form-wrap">
        <form className="login-form" onSubmit={login}>
          <div className="brand login-brand"><span className="brand-mark">V3</span><span>Trading Bot V3</span></div>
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

    { data, error, loading, refresh, stale } = useTrading();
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
              tone={!stale && data?.system.state === "OPERATIONAL" ? "good" : "warn"}
            >
              <i className="status-dot" />
              {stale
                ? "Sin conexión · Estado desconocido"
                : data?.system.state === "OPERATIONAL"
                  ? "Sistema: operativo"
                  : "Sistema: atención"}
            </Badge>

          </div>
        </header>
        <main className="content" key={page}>
          {loading && !data ? (
            <LoadingState text="Conectando con Trading Bot V3…" />
          ) : !data ? (
            <ErrorState error={error} retry={refresh} />
          ) : (
            <>
              {stale && (
                <Alert>
                  No se pudo actualizar. Se conservan los últimos datos; el
                  sistema volverá a intentarlo.
                  {' '}<DataTimestamp timestamp={data.asOf} />{' '}Acciones operativas deshabilitadas.
                </Alert>
              )}
              <fieldset className="workspace-data" disabled={stale}>
              {page === "center" && <CommandCenter navigate={navigate} />}{" "}
              {page === "connections" && <Connections />}
              {page === "scanner" && <Markets />}{" "}
              {page === "decisions" && <FuturesOpportunities />}{" "}
              {page === "history" && <HistoryPage key={data.mode+'_'+data.settlementAsset+'_'+data.paperGeneration} />}
              {page === "settings" && (
                <FuturesSettings connections={() => navigate("connections")} />
              )}{" "}
              </fieldset>

            </>
          )}
        </main>
      </div>

    </div>
  );
}
export default function App() {
  const [authed, setAuthed] = useState(
      null,
    ),
    logout = useCallback(() => {
      void api.post("/logout").catch(()=>{});
      setAuthed(false);
    }, []);
  useEffect(()=>{api.get("/session").then(()=>setAuthed(true)).catch(()=>setAuthed(false));},[]);
  if(authed===null)return <LoadingState text="Verificando sesión…"/>;
  return authed ? (
    <TradingProvider onLogout={logout}>
      <Workspace logout={logout} />
    </TradingProvider>
  ) : (
    <Login onLogin={() => setAuthed(true)} />
  );
}
