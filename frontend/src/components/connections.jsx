import React, { useState } from "react";
import { api } from "../api";
import { useApiResource } from "../product-context";
import {
  Modal,
  Card,
  Badge,
  Button,
  FormField,
  ErrorState,
  AdvancedSection,
  Alert,
} from "./ui";
export default function Connections({ close }) {
  const r = useApiResource("/config"),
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
    <Modal
      title="Conexiones"
      description="Servicios compartidos. Las autorizaciones financieras permanecen separadas."
      close={close}
    >
      <Card
        title="Binance"
        extra={
          <Badge
            tone={r.data?.binance?.credentialsConfigured ? "good" : "neutral"}
          >
            {r.data?.binance?.credentialsConfigured
              ? "Configurado"
              : "Sin configurar"}
          </Badge>
        }
      >
        <p className="hint">
          PAPER utiliza datos públicos y no necesita claves privadas. LIVE
          requiere permisos de lectura y trading del mercado correspondiente,
          sin retiro.
        </p>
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
      {error && <ErrorState error={error} />}{" "}
      {result && <Alert tone="good">{result}</Alert>}
    </Modal>
  );
}
