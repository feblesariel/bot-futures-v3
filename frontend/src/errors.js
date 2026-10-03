const messages = {
  DATABASE_LEASE_LOST: [
    "La conexión con la base necesita recuperarse",
    "Se bloquearon nuevas operaciones hasta confirmar una conexión segura. Las órdenes pendientes se conservan para su conciliación.",
  ],
  TELEGRAM_DISABLED_BY_SERVER: [
    "Telegram está deshabilitado en el servidor",
    "No se envió ningún mensaje. Revisá la habilitación del servidor antes de probar las notificaciones.",
  ],
  BINANCE_CONNECTION_CHECK_FAILED: [
    "La cuenta de Futuros requiere revisión",
    "Binance respondió, pero la cuenta no cumple alguna condición para utilizar Futuros. Revisá permisos, modo de posiciones y configuración de la cuenta.",
  ],
  APPLICATION_SETUP_REQUIRED: [
    "Falta crear el usuario de acceso",
    "La instalación local no tiene un usuario registrado. Completá npm run setup para crear tu acceso; PAPER no necesita credenciales de Binance.",
  ],
  INVALID_POLICY: [
    "Revisá los límites de Futuros",
    "Algún valor no cumple su rango o es incompatible con el presupuesto de riesgo.",
  ],
  CONFIG_CONTEXT_CHANGED: [
    "La configuración cambió",
    "Recargá la configuración actual antes de guardar.",
  ],
  MARKET_WS_STALE: [
    "Precios de mercado demorados",
    "El sistema intenta reconectar automáticamente. No abrirá operaciones con precios desactualizados.",
  ],
  ENGINE_MUST_STOP: [
    "Detené Futuros para configurar",
    "Las operaciones en curso deben finalizar antes de modificar sus límites.",
  ],
  FUTURES_NOT_CONFIGURED: [
    "Configurá Futuros",
    "Asigná capital y revisá sus límites antes de iniciar.",
  ],
  PAPER_CAPITAL_REQUIRES_RESET: [
    "La simulación ya tiene capital",
    "Para cambiar su capital inicial utilizá Reiniciar PAPER Futuros.",
  ],
  DATABASE_UNAVAILABLE: [
    "La base de datos está en recuperación",
    "El sistema conserva el estado y bloquea nuevas operaciones hasta recuperar la conexión.",
  ],
  NETWORK_ERROR: [
    "No se pudo conectar",
    "Revisá que el backend esté disponible. Se conservaron los últimos datos.",
  ],
  INVALID_CREDENTIALS: [
    "No se pudo iniciar sesión",
    "Revisá tu usuario y contraseña.",
  ],
  UNAUTHORIZED: [
    "La sesión venció",
    "Iniciá sesión nuevamente para continuar.",
  ],
};
export function presentError(error) {
  const code = typeof error === "string" ? error : error?.code;
  const match = messages[code];
  const safe =
    error?.message && !/[A-Z]{2,}_[A-Z_]+/.test(error.message)
      ? error.message
      : null;
  return {
    title: match?.[0] || "No se pudo completar la operación",
    message:
      match?.[1] ||
      safe ||
      "Reintentá en unos momentos. Si el problema continúa, revisá el detalle técnico.",
    code: code || "UNKNOWN_ERROR",
    details: error?.details,
  };
}
