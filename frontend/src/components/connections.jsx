import React, { useState } from "react";
import { api } from "../api";
import { useApiResource } from "../trading-context";
import {
  PageHeader,
  Card,
  Badge,
  Button,
  FormField,
  ErrorState,
  AdvancedSection,
  Alert,
  ConfirmModal,
} from "./ui";
export default function Connections() {
  const r = useApiResource("/config"),
    [deleting, setDeleting] = useState(null),
    [key, setKey] = useState(""),
    [secret, setSecret] = useState(""),
    [token, setToken] = useState(""),
    [chat, setChat] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(null),
    [result, setResult] = useState(null);
  async function run(job, message = "Solicitud completada.") {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const value = await job();
      if (value?.ok === false)
        setError({ code: "BINANCE_CONNECTION_CHECK_FAILED" });
      else setResult(message);
      await r.reload();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageHeader title="Conexiones" description="Acceso a Binance Futures y notificaciones. Las claves se almacenan cifradas." />
      <Card
        title="Binance"
        extra={
          <Badge
            tone={r.data?.binance?.status === "ERROR" ? "danger" : r.data?.binance?.credentialsConfigured ? "good" : "neutral"}
          >
            {r.data?.binance?.status === "ERROR" ? "Error de conexión" : r.data?.binance?.credentialsConfigured
              ? r.data?.binance?.status === "CONNECTED" ? "Conectado" : "Configurado"
              : "Sin configurar"}
          </Badge>
        }
      >
        <p className="hint">API key: {r.data?.binance?.apiKeyMasked || "Sin configurar"}</p>
        <p className="hint">
          PAPER utiliza datos públicos y no necesita claves privadas. LIVE
          requiere permisos de lectura y trading de Binance Futures,
          sin retiro.
        </p>
        <dl className="compact-details">{[
          ["Estado", r.data?.binance?.status === "ERROR" ? "Error en la última verificación" : r.data?.binance?.status === "CONNECTED" ? "Conectado" : r.data?.binance?.credentialsConfigured ? "Configurado · pendiente de verificar" : "No configurado"],
          ["Permiso de trading", r.data?.binance?.verification?.canTrade == null ? "Sin verificar" : r.data.binance.verification.canTrade ? "Disponible · sólo para LIVE" : "No autorizado"],
          ["Modo de posición", r.data?.binance?.verification?.positionMode === "ONE_WAY" ? "Unidireccional" : r.data?.binance?.verification?.positionMode === "HEDGE" ? "Cobertura" : "Sin verificar"],
          ["Margen requerido", "Aislado por contrato · verificado antes de LIVE"],
          ["Stablecoins", (r.data?.binance?.verification?.assets || []).join(" · ") || "Sin verificar"],
          ["Última verificación", r.data?.binance?.lastVerifiedAt ? new Date(r.data.binance.lastVerifiedAt).toLocaleString("es-AR") : "Sin verificar"],
        ].map(([label,value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <Button
          variant="ghost"
          loading={busy}
          disabled={!r.data?.binance?.credentialsConfigured}
          onClick={() =>
            run(
              () => api.post("/binance/test"),
              "Conexión de Futuros verificada en lectura.",
            )
          }
        >
          Verificar Futuros · sólo lectura
        </Button>
        <AdvancedSection title="Actualizar credenciales">
          <FormField label="API key">
            <input
              value={key}
              onChange={(e) => setKey(e.target.value)}
              autoComplete="off"
            />
          </FormField>
          <FormField label="API secret">
            <input
              type="password"
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              autoComplete="off"
            />
          </FormField>
          <Button
            variant="primary"
            disabled={!key || !secret}
            loading={busy}
            onClick={() =>
              run(async () => {
                const v = await api.post("/binance", {
                  apiKey: key,
                  apiSecret: secret,
                });
                setKey("");
                setSecret("");
                return v;
              })
            }
          >
            Guardar credenciales
          </Button>
        </AdvancedSection>
        <Button variant="ghost" disabled={busy || !r.data?.binance?.credentialsConfigured} onClick={() => setDeleting("binance")}>Eliminar credenciales</Button>
      </Card>
      <Card
        title="Telegram"
        extra={
          <Badge>{r.data?.telegram?.enabled ? "Activo" : "Desactivado"}</Badge>
        }
      >
        <p className="hint">
          Notificaciones de estados, ejecuciones confirmadas e incidentes. No se
          envía cada oportunidad ni cada cambio de precio.
        </p>
        <p className="hint">Bot: {r.data?.telegram?.credentialsConfigured ? "Configurado" : "Sin configurar"} · Chat: {r.data?.telegram?.chatIdMasked || "Sin configurar"}</p>
        <p className="hint">Última prueba: {r.data?.telegram?.lastVerifiedAt ? new Date(r.data.telegram.lastVerifiedAt).toLocaleString("es-AR") : "Sin prueba registrada"}</p>
        <div className="button-group">
          <Button
            variant="ghost"
            loading={busy}
            disabled={
              !r.data?.telegram?.credentialsConfigured ||
              !r.data?.telegram?.enabled
            }
            onClick={() =>
              run(
                () => api.post("/telegram/test"),
                "Mensaje de prueba enviado.",
              )
            }
          >
            Enviar mensaje de prueba
          </Button>
          {r.data?.telegram?.credentialsConfigured && (
            <Button
              variant="ghost"
              loading={busy}
              onClick={() =>
                run(
                  () =>
                    api.post("/telegram", {
                      enabled: !r.data.telegram.enabled,
                    }),
                  r.data.telegram.enabled
                    ? "Notificaciones desactivadas."
                    : "Notificaciones activadas.",
                )
              }
            >
              {r.data.telegram.enabled ? "Desactivar" : "Activar"}
            </Button>
          )}
        </div>
        <AdvancedSection title="Notificaciones importantes">
          {Object.entries({engine:"Inicio, detención y recuperación",entry:"Posición abierta",partial:"Parcial realizada",protection:"Stop y protección",close:"Posición cerrada",risk:"Bloqueo de riesgo",incident:"Incidentes importantes"}).map(([key,label]) => <label className="check-field" key={key}><input type="checkbox" disabled={busy || !r.data?.telegram?.credentialsConfigured} checked={r.data?.telegram?.notificationPreferences?.[key] !== false} onChange={e => run(() => api.put("/telegram/preferences",{[key]:e.target.checked}))}/>{label}</label>)}
        </AdvancedSection>
        <Button variant="ghost" disabled={busy || !r.data?.telegram?.credentialsConfigured} onClick={() => setDeleting("telegram")}>Eliminar Telegram</Button>
        <AdvancedSection title="Configurar Telegram">
          <FormField label="Token del bot">
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="off"
            />
          </FormField>
          <FormField label="Chat de destino">
            <input value={chat} onChange={(e) => setChat(e.target.value)} />
          </FormField>
          <Button
            variant="primary"
            disabled={!token || !chat}
            loading={busy}
            onClick={() =>
              run(async () => {
                const v = await api.post("/telegram", {
                  token,
                  chatId: chat,
                  enabled: true,
                });
                setToken("");
                setChat("");
                return v;
              })
            }
          >
            Guardar Telegram
          </Button>
        </AdvancedSection>
      </Card>
      {deleting && <ConfirmModal title="Eliminar conexión" close={() => setDeleting(null)} onConfirm={() => run(async () => {const result=await api.delete('/'+deleting);setDeleting(null);return result;})} loading={busy} confirmLabel="Eliminar"><p>Se eliminarán las credenciales guardadas de {deleting === 'binance' ? 'Binance' : 'Telegram'}. Binance requiere motor detenido y ninguna exposición LIVE.</p></ConfirmModal>}
      {error && <ErrorState error={error} />}{" "}
      {result && <Alert tone="good">{result}</Alert>}
    </>
  );
}
