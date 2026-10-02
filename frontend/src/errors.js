const messages = {
  FX_MARKET_CLOCK_UNAVAILABLE: ["Esperando sincronización de precios", "No se pudo verificar la hora de Binance. El sistema espera una referencia de tiempo segura antes de utilizar actualizaciones del mercado."],
  FX_NO_RESERVATIONS: ["Hay fondos reservados", "Es necesario conciliar las reservas pendientes antes de iniciar FX."],
  FX_INVENTORY_UNVALUED: [
    "Esperando la valoración del inventario",
    "Se conservan las cantidades propias. Faltan precios recientes para decidir la distribución del capital; esperá la actualización y conciliá antes de continuar.",
  ],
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
    "Binance respondió, pero la cuenta no cumple alguna condición para utilizar Futuros. Revisá permisos, modo de posiciones y configuración de la cuenta. FX verifica sus propios requisitos Spot al preparar LIVE.",
  ],
  FX_LEASE: [
    "La base de datos no está lista para operar",
    "El sistema debe recuperar una conexión segura antes de utilizar capital. Intentará restablecerla automáticamente.",
  ],
  FX_ENABLED: [
    "El inicio de FX está deshabilitado",
    "Habilitá FX en su configuración antes de asignar fondos.",
  ],
  FX_STOPPED: [
    "FX tiene una operación en curso",
    "Esperá a que finalice la ejecución o recuperación antes de iniciar otra preparación.",
  ],
  FX_NO_PENDING: [
    "Hay una ejecución pendiente",
    "Revisá el incidente y conciliá las órdenes pendientes antes de continuar.",
  ],
  FX_NO_INCIDENTS: [
    "Hay un incidente por resolver",
    "FX no iniciará nuevas operaciones hasta resolver la condición que afecta sus fondos.",
  ],
  APPLICATION_SETUP_REQUIRED: [
    "Falta crear el usuario de acceso",
    "La instalación local no tiene un usuario registrado. Completá npm run setup para crear tu acceso; PAPER no necesita credenciales de Binance.",
  ],
  FX_BUSY: [
    "FX está completando una operación",
    "Esperá a que termine la preparación, ejecución o conciliación en curso.",
  ],
  FX_REBALANCE_RECOVERY_REQUIRED: [
    "Preparación pendiente de conciliación",
    "Una conversión requiere confirmar sus ejecuciones. Los fondos propios permanecen registrados; conciliá antes de continuar.",
  ],
  FX_ORDER_UNCERTAIN: [
    "Orden pendiente de confirmación",
    "El sistema consulta la orden original antes de ejecutar otra operación. No se reenvía una orden con resultado desconocido.",
  ],
  FX_FEE_VALUATION_PENDING: [
    "Comisión pendiente de valoración",
    "No se puede afirmar un resultado neto hasta valorar la comisión nativa con precios actuales.",
  ],
  FX_RESTART_RECOVERY_REQUIRED: [
    "Ejecución pendiente de recuperación",
    "Se recuperó el inventario guardado. Es necesario conciliar la ejecución anterior antes de iniciar otro ciclo.",
  ],
  FX_MISMATCH_ACK_REQUIRED: [
    "Movimientos externos por reconocer",
    "Los fondos personales cambiaron. Revisá y reconocé esos cambios sin modificar el inventario propio.",
  ],
  FX_INVALID_POLICY: [
    "Revisá los valores de FX",
    "Algún valor no está dentro del rango aceptado o es incompatible con los otros límites.",
  ],
  INVALID_POLICY: [
    "Revisá los límites de Futuros",
    "Algún valor no cumple su rango o es incompatible con el presupuesto de riesgo.",
  ],
  CONFIG_CONTEXT_CHANGED: [
    "La configuración cambió",
    "Recargá la configuración actual antes de guardar.",
  ],
  FX_API_KEY_REQUIRED: [
    "Falta conectar Binance Spot",
    "Configurá una API key con lectura y trading Spot para utilizar LIVE. PAPER no necesita credenciales.",
  ],
  FX_PREFLIGHT_BLOCKED: [
    "Todavía no se puede iniciar FX",
    "Revisá las condiciones pendientes de la preparación.",
  ],
  FX_BOOTSTRAP_COST_GUARD: [
    "Preparación demasiado costosa",
    "El costo actual de preparar el inventario supera el límite de seguridad. Podés esperar mejores precios o revisar el límite de preparación.",
  ],
  FX_REBALANCE_COST_GUARD: [
    "Rebalanceo en espera",
    "El costo actual de ajustar el inventario supera el límite configurado. El sistema conserva los fondos y espera mejores condiciones.",
  ],
  FX_REBALANCE_ROUTE_UNAVAILABLE: [
    "No hay una conversión disponible",
    "Faltan precios recientes, profundidad o cantidades compatibles con los mercados disponibles.",
  ],
  FX_BOOK_STALE: [
    "Esperando precios actualizados",
    "El sistema está confirmando los libros de mercado. Reintentá cuando termine la actualización.",
  ],
  MARKET_WS_STALE: [
    "Precios de mercado demorados",
    "El sistema intenta reconectar automáticamente. No abrirá operaciones con precios desactualizados.",
  ],
  FX_FUNDING_UNVALUED: [
    "No se puede valorar ese capital",
    "Esperá precios actualizados para convertir la moneda inicial a su equivalente USDT.",
  ],
  FX_MARKETS: [
    "Mercado Spot en preparación",
    "Se están obteniendo los precios necesarios para valorar ARS, USDT y USDC.",
  ],
  FX_BOOTSTRAP_INVENTORY: [
    "Inventario inicial pendiente",
    "La preparación todavía no puede distribuir el capital dentro de las bandas configuradas.",
  ],
  FX_LIVE_GATE: [
    "LIVE no está habilitado",
    "La ejecución Spot real está deshabilitada en la configuración del servidor. PAPER está disponible.",
  ],
  FX_LIVE_DISABLED_BY_SERVER: [
    "LIVE no está habilitado",
    "La ejecución Spot real está deshabilitada en el servidor.",
  ],
  FX_FUNDING_CAPITAL: [
    "Saldo disponible insuficiente",
    "La cuenta Spot no tiene suficiente saldo libre de la moneda autorizada.",
  ],
  FX_API_KEY_SPOT_PERMISSION: [
    "Revisá el permiso Spot",
    "La clave necesita lectura y trading Spot. No necesita permisos de retiro.",
  ],
  FX_SPOT_TRADING_PERMISSION: [
    "La cuenta Spot no permite operar",
    "Revisá los permisos de trading de la cuenta.",
  ],
  FX_EXTERNAL_DISCOUNT_ASSET: [
    "Comisiones en BNB externo",
    "El descuento de Binance utilizaría BNB personal. FX no autoriza utilizar activos externos para sus comisiones.",
  ],
  FX_LEDGER_MISMATCH: [
    "Diferencia en los fondos FX",
    "Los saldos de la cuenta no coinciden con el inventario propio registrado. Se suspendieron nuevas operaciones.",
  ],
  FX_OWNED_BALANCE_MISSING: [
    "Faltan fondos propios de FX",
    "La cuenta no respalda el inventario registrado. Se requiere revisión antes de operar.",
  ],
  FX_CAPITAL_ALREADY_ASSIGNED: [
    "El capital ya está asignado",
    "La autorización actual se conserva. En PAPER podés iniciar otra simulación desde la configuración, una vez detenido FX.",
  ],
  FX_MUST_STOP: [
    "Detené FX para continuar",
    "La configuración y el cambio de entorno requieren FX detenido y ninguna ejecución pendiente.",
  ],
  FX_PENDING_EXECUTION: [
    "Hay una ejecución por resolver",
    "Esperá la conciliación o revisá el incidente antes de cambiar el entorno.",
  ],
  FX_CRITICAL_INCIDENT_OPEN: [
    "Hay un incidente pendiente",
    "Revisá el detalle y conciliá los fondos antes de iniciar.",
  ],
  FX_DEPTH_INSUFFICIENT: [
    "Profundidad insuficiente",
    "El libro no permite convertir esa cantidad dentro del límite de precio.",
  ],
  FX_FILTER_REJECTED: [
    "Cantidad fuera de los límites del mercado",
    "El capital no cumple el lote o importe mínimo permitido por Binance.",
  ],
  FX_RATE_LIMIT: [
    "Consultas en pausa",
    "Binance limitó temporalmente las consultas. El sistema reintentará respetando la espera indicada.",
  ],
  FX_PREVIEW_CHANGED: [
    "La preparación cambió",
    "Actualizá el resumen antes de confirmar el inicio.",
  ],
  FX_CONTEXT_CHANGED: [
    "El entorno FX cambió",
    "Actualizá la pantalla antes de continuar.",
  ],
  FX_CONFIG_CHANGED: [
    "La configuración cambió",
    "Recargá los valores antes de guardar.",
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
export function checkPresentation(check) {
  const reason = check.details?.reasonCode || check.code;
  const result = presentError({ code: reason });
  if (!messages[reason])
    return {
      ...result,
      title:
        check.message && !check.message.includes("_")
          ? check.message
          : "Condición pendiente",
      message: "Esta condición debe resolverse antes de utilizar el capital.",
    };
  return result;
}
