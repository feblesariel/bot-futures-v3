import React, { useState } from "react";
import { api } from "../api";
import { useTrading } from "../trading-context";
import { money, num } from "../format";
import { Button, Modal, Alert, ErrorState, Icon } from "./ui";
export function EngineControls({ navigate, compact = false }) {
  const { data, refresh, stale } = useTrading(),
    f = data,
    [modal, setModal] = useState(false),
    [busy, setBusy] = useState(false),
    [accepted, setAccepted] = useState(false),
    [error, setError] = useState(null);
  async function perform(start) {
    setBusy(true);
    setError(null);
    try {
      await api.post(start ? "/engine/start" : "/engine/stop", {
        confirmLive: f.mode === "LIVE" && accepted,
      });
      setModal(false);
      await refresh();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="button-group">
        {f.state === "RUNNING" ? (
          <Button variant="stop" disabled={stale} loading={busy} onClick={() => perform(false)}>
            <Icon name="stop" />
            STOP
          </Button>
        ) : f.configured ? (
          <Button
            variant="primary"
            disabled={stale || busy || ["STARTING", "STOPPING"].includes(f.state)}
            onClick={() => {
              setAccepted(false);
              setError(null);
              setModal(true);
            }}
          >
            <Icon name="play" />
            PLAY{!compact ? " Futuros" : ""}
          </Button>
        ) : (
          <Button variant="primary" onClick={() => navigate("settings")}>
            Configurar Futuros
          </Button>
        )}
      </div>
      {error && !modal && <ErrorState error={error} />}{" "}
      {modal && (
        <Modal
          title={"Iniciar Futuros " + f.mode}
          close={() => !busy && setModal(false)}
        >
          <p className="hint">
            Futuros buscará oportunidades y administrará sus posiciones de forma
            autónoma dentro de los límites configurados.
          </p>
          <div className="confirmation-summary">
            <div>
              <span>Capital autorizado</span>
              <strong>
                {money(f.policy.allocatedCapital, f.settlementAsset)}
              </strong>
            </div>
            <div>
              <span>Riesgo máximo por operación</span>
              <strong>{num(f.policy.maxRiskPerTradePct, 2, 2)} %</strong>
            </div>
          </div>
          {f.mode === "LIVE" && (
            <>
              <Alert>
                Se utilizarán fondos reales de Binance Futures. El inicio
                volverá a verificar capital, permisos y condiciones de
                seguridad.
              </Alert>
              <label className="check-field">
                <input
                  type="checkbox"
                  checked={accepted}
                  onChange={(e) => setAccepted(e.target.checked)}
                />
                Entiendo que se realizarán operaciones de Futuros reales.
              </label>
            </>
          )}
          {error && <ErrorState error={error} />}
          <div className="modal-actions">
            <Button
              variant="ghost"
              onClick={() => setModal(false)}
              disabled={busy}
            >
              Cancelar
            </Button>
            <Button
              variant="primary"
              loading={busy}
              disabled={stale || (f.mode === "LIVE" && !accepted)}
              onClick={() => perform(true)}
            >
              Iniciar Futuros {f.mode}
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
