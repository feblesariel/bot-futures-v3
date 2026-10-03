import { PRODUCT_DISPLAY_NAME } from "./product";
document.title = PRODUCT_DISPLAY_NAME;
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App.jsx";
import { api } from "./api";
import "./style.css";
class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error("V3 render error", error, info);
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="fatal-screen">
        <div className="fatal-card">
          <div className="eyebrow">TRADING BOT V3</div>
          <h1>No se pudo mostrar la aplicación</h1>
          <p>
            Ocurrió un error al preparar la interfaz. Recargá la pantalla para
            consultar el estado de Trading Bot V3.
          </p>
          <div className="button-row">
            <button
              className="button primary"
              onClick={() => {
                this.setState({ error: null });
                window.location.reload();
              }}
            >
              Reintentar
            </button>
            <button
              className="button ghost"
              onClick={() => {
                void api.post("/logout").finally(()=>window.location.reload());
              }}
            >
              Cerrar sesión
            </button>
          </div>
          <details>
            <summary>Ver detalles técnicos</summary>
            <pre className="json">
              {this.state.error?.stack || this.state.error?.message}
            </pre>
          </details>
        </div>
      </div>
    );
  }
}
createRoot(document.getElementById("root")).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
