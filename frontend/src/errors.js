const messages = {
  SCANNER_BUSY: ['Escaneo en curso', 'El scanner está trabajando o terminando una evaluación. Esperá a que finalice; no es un fallo permanente.'],
  AUTO_RECOVERY_PENDING: ['Recuperación técnica en curso', 'El motor está verificando el incidente técnico. Esperá a que termine; las nuevas entradas siguen bloqueadas por seguridad.'],
  MANAGED_POSITION_OPEN: ['Hay posiciones propias abiertas', 'La acción requiere no tener posiciones propias abiertas o pendientes. No se cerraron posiciones automáticamente.'],
  CONTEXT_BUSY: ['Operación en curso', 'Esperá a que termine la transición o la operación actual del motor.'],
  LIVE_CONFIRMATION_REQUIRED: ['Confirmación LIVE pendiente', 'Confirmá explícitamente que LIVE utilizará fondos reales cuando lo inicies.'],
  ENVIRONMENT_CHANGE_ONLY: ['Seleccioná el entorno primero', 'El cambio de entorno se realiza por separado de los cambios de configuración y capital.'],
  ENVIRONMENT_MISMATCH: ['El entorno cambió', 'Actualizá la vista para consultar el entorno seleccionado actualmente.'],
  LIVE_ACCOUNT_UNAVAILABLE: ['Cuenta Futures pendiente de verificación', 'No se pudo confirmar el saldo real de Binance. Revisá la conexión y el estado de la cuenta.'],
  LIVE_ALLOCATION_EXCEEDS_AVAILABLE: ['Capital asignado demasiado alto', 'La autorización supera el capital utilizable confirmado por Binance. Actualizá el saldo y revisá el capital antes de guardarlo.'],
  CONFIGURATION_UNVERIFIED: ['Configuración pendiente de verificación', 'No se habilita la edición hasta confirmar los valores persistidos.'],
  BINANCE_CREDENTIALS_REQUIRED: ['Credenciales Binance pendientes', 'No hay credenciales Binance guardadas en esta instalación. No se pudo verificar el saldo ni la exposición.'],
  LIVE_RECONCILIATION_NOT_VERIFIED: ['Verificación de Binance pendiente', 'La cuenta LIVE todavía no fue verificada con Binance.'],
  MARKET_NOT_READY: ['Datos de mercado pendientes', 'Los datos de mercado todavía no están actualizados.'],
  EXCHANGE_METADATA_NOT_READY: ['Contratos pendientes de verificación', 'No se pudo completar la carga del metadata oficial de Binance Futures. El motor no inició nuevas entradas; revisá la conexión antes de volver a intentar.'],
  PRIVATE_VALIDATION_REQUIRED: ['Validación de Binance pendiente', 'Binance todavía está validando la conexión.'],
  RECONCILIATION_REQUIRED: ['Verificación de Binance pendiente', 'El estado de Binance todavía se está verificando.'],
  INSUFFICIENT_CAPITAL: ['Capital insuficiente', 'El capital disponible no alcanza para iniciar.'],
  LIVE_ACCOUNTING_INVALID: ['Estado financiero pendiente', 'La contabilidad todavía se está verificando.'],
  ORDER_RECONCILING: ['Verificando la orden con Binance', 'La conciliación está comprobando órdenes, fills y protecciones. Las nuevas entradas permanecen bloqueadas; no repitas la operación manualmente.'],
  START_FAILURE_RESOLVED: ['Verificación LIVE completada', 'La causa del último inicio fue resuelta. El motor queda listo para PLAY; el próximo inicio volverá a verificar las condiciones de seguridad.'],
  START_FAILED_HISTORY: ['Último inicio no completado', 'El último START falló. Consultá el estado actual de ejecución y conciliación para continuar de forma segura.'],
  START_FAILED: ['Último inicio no completado', 'Revisá el diagnóstico actual de ejecución y conciliación antes de iniciar.'],
  RECOVERY_TIMERS_NOT_READY: ['Recuperación de entradas pendiente', 'El ciclo de entradas todavía no tiene timers o mercados listos. Este diagnóstico no describe el resultado de una orden.'],
  RECONCILIATION_TIMER_NOT_READY: ['Gestión LIVE pendiente', 'El ciclo periódico de conciliación todavía no está disponible. Las nuevas entradas permanecen bloqueadas.'],
  RECONCILIATION_IN_PROGRESS: [
    'Verificación de Binance pendiente',
    'El estado de Binance todavía se está verificando.',
  ],
  LIVE_RECONCILIATION_REQUIRED: [
    'Verificación de Binance pendiente',
    'El estado de Binance todavía se está verificando.',
  ],
  RECONCILIATION_TIMEOUT: ['No se pudo verificar Binance','La verificación de Binance no terminó dentro del plazo esperado.'],
  ALLOCATED_CAPITAL: ['Capital sin configurar','Guardá una autorización de capital mayor que cero en Configuración.'],
  OPERATING_CAPITAL: ['Capital operativo insuficiente','El patrimonio propio y el saldo Binance actuales no permiten operar.'],
  SL_REPLACE_ACTIVE: ['Actualizando protección', 'El bot está verificando el reemplazo del Stop Loss con Binance. Nuevas entradas bloqueadas durante la operación.'],
  SAFETY_CLOSE_FAILED: ['Intervención requerida', 'No pudo confirmarse el cierre de seguridad. Se bloquearon nuevas operaciones hasta reconciliar Binance. Revisá la posición directamente en Binance; no repitas la orden.'],
  STOP_REPLACE_FAILED: ['Fallo al actualizar protección', 'No fue posible confirmar el nuevo Stop Loss. Trading Bot V3 inició un cierre de emergencia para evitar exposición sin protección.'],
  EXECUTION_STATE_UNKNOWN: [
    'Operación pausada por seguridad',
    'Verificando una ejecución con Binance. No se abrirán nuevas posiciones hasta confirmar órdenes, fills y protecciones. No realices un nuevo intento manual sobre la misma operación.',
  ],
  ORDER_UNCERTAIN: [
    'Operación pausada por seguridad',
    'Hay una orden pendiente de verificar con Binance. No realices un nuevo intento manual sobre la misma operación.',
  ],
  EXECUTION_RECONCILED: [
    'Estado financiero verificado',
    'Para continuar las entradas, iniciá nuevamente el motor. El inicio volverá a comprobar las condiciones de seguridad.',
  ],
  STOP_REPLACEMENT_CONFLICT: [
    'El reemplazo del STOP requiere atención',
    'Binance rechazó el reemplazo. Se conserva la protección anterior y se bloquean nuevas entradas. El ajuste del STOP requiere revisión.',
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
  const blockedMode=code==='MANAGED_POSITION_OPEN' && ['PAPER','LIVE'].includes(error?.details?.mode) ? error.details.mode : null;
  return {
    title: (blockedMode ? "No se puede cambiar de entorno" : match?.[0]) || "No se pudo completar la operación",
    message:
      (blockedMode ? `No se puede cambiar de entorno mientras existen posiciones ${blockedMode} propias abiertas o pendientes.` : match?.[1]) ||
      "La solicitud no pudo completarse. Revisá la conexión o el estado del sistema.",
    code: code || "UNKNOWN_ERROR",
    details: error?.details,
    technicalDetail: typeof error?.message==='string' ? error.message : null,
  };
}
export function presentStartError(error, mode = 'LIVE') {
  const code = String(error?.code || 'UNKNOWN_ERROR');
  const startMessages = {
    SCANNER_BUSY: 'El scanner está trabajando o terminando una evaluación. Esperá a que finalice antes de volver a intentar.',
    PRIVATE_VALIDATION_REQUIRED: 'Binance todavía está validando la conexión.',
    LIVE_TRADING_GUARD: 'El inicio LIVE está deshabilitado en el servidor.',
    BINANCE_CREDENTIALS_REQUIRED: 'Configurá las credenciales de Binance antes de iniciar.',
    '-2014': 'No se pudieron validar las credenciales de Binance.',
    '-2015': 'No se pudieron validar las credenciales o permisos de Binance.',
    BINANCE_AUTH_FAILURE: 'No se pudieron validar las credenciales o permisos de Binance.',
    BINANCE_READ_ERROR: 'No se pudo completar la validación de Binance. Revisá la conexión.',
    ETIMEDOUT: 'La validación de Binance no respondió a tiempo. Intentá nuevamente en unos segundos.',
    BINANCE_RATE_LIMIT: 'Binance limitó las consultas. Esperá unos segundos antes de reintentar.',
    RECONCILIATION_IN_PROGRESS: 'El estado de Binance todavía se está verificando.',
    LIVE_RECONCILIATION_REQUIRED: 'El estado de Binance todavía se está verificando.',
    RECONCILIATION_TIMEOUT: 'La verificación de Binance no terminó dentro del plazo esperado.',
    MARKET_NOT_READY: 'Los datos de mercado todavía no están actualizados.',
    BINANCE_PUBLIC_DATA_INVALID: 'Binance Futures devolvió datos incompletos o inválidos. Reintentá cuando se normalice la conexión.',
    NO_ELIGIBLE_SETTLEMENT_CONTRACTS: 'No se encontraron contratos elegibles con los filtros actuales.',
    RECONCILIATION_REQUIRED: 'El estado de Binance todavía se está verificando.',
    INSUFFICIENT_CAPITAL: 'El capital disponible no alcanza para iniciar.',
    MARKET_WS_STALE: 'Los datos de mercado todavía no están actualizados.',
    FUTURES_NOT_CONFIGURED: 'Asigná capital y revisá la configuración antes de iniciar.',
    LIVE_ACCOUNT_UNAVAILABLE: 'No se pudo confirmar el capital de Binance. Actualizá la cuenta antes de iniciar.',
    LIVE_ALLOCATION_EXCEEDS_AVAILABLE: 'El capital disponible no alcanza para iniciar con la configuración actual.',
    ENGINE_BUSY: 'Ya hay un inicio o una detención en curso.',
    ORDER_UNCERTAIN: 'Hay una orden pendiente de verificar con Binance.',
    ORDER_RECONCILING: 'Binance está verificando una orden pendiente.',
    DATABASE_LEASE_LOST: 'La conexión segura con la base de datos todavía no está disponible.',
  };
  const failed = error?.details?.checks || [];
  const allocation=failed.find(c=>c.code==='ALLOCATED_CAPITAL' && !c.ok)?.details ||
    (code==='LIVE_ALLOCATION_EXCEEDS_AVAILABLE' ? error.details : null);
  const capital=allocation && Number.isFinite(allocation.allocatedCapital) && Number.isFinite(allocation.maxAssignableCapital)
    ? allocation : null;
  const preflightMessage = code === 'LIVE_PREFLIGHT_FAILED'
    ? failed.some(c => c.code === 'ALLOCATED_CAPITAL' && !c.ok)
      ? 'Guardá una autorización de capital mayor que cero en Configuración.'
      : failed.some(c => c.code === 'OPERATING_CAPITAL' && !c.ok)
        ? 'El capital operativo actual no alcanza para operar.'
      : failed.some(c => ['ACCOUNT_TRADING','POSITION_MODE','SINGLE_ASSET_MODE','MARGIN_POLICY'].includes(c.code))
        ? 'La cuenta o sus permisos no cumplen las condiciones para iniciar Futures LIVE.'
        : 'La configuración o los límites de seguridad impiden iniciar LIVE.'
    : null;
  // Environment-selection copy must not change the historical LIVE start modal.
  // These codes retain their structured presentation through presentError.
  const environmentOnly=['MANAGED_POSITION_OPEN','CONTEXT_BUSY','LIVE_CONFIRMATION_REQUIRED','ENVIRONMENT_CHANGE_ONLY','ENVIRONMENT_MISMATCH'].includes(code);
  return {title:`No se pudo iniciar Futures ${mode === 'PAPER' ? 'PAPER' : 'LIVE'}`,message:capital ? 'Binance respalda un capital menor al configurado. Ajustalo antes de iniciar.' : startMessages[code] || preflightMessage || (!environmentOnly && messages[code]?.[1]) || 'No se pudo completar la operación.',code,capital,technicalDetail:typeof error?.message==='string'?error.message:null};
}
