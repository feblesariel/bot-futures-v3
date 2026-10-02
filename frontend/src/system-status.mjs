export function systemStatusRows(data) {
  const system = data.system || {}, futures = data.futures || {};
  const credentials = system.futuresCredentials;
  const access = credentials?.credentialsState === 'INCOMPLETE'
    ? ['Credenciales incompletas', 'Completá la conexión antes de utilizar LIVE.', 'warn']
    : credentials?.credentialsConfigured
      ? ['Credenciales guardadas', futures.mode === 'LIVE'
          ? 'Acceso privado configurado. Guardar claves no confirma permisos ni habilita entradas.'
          : 'PAPER usa datos públicos; las claves quedan disponibles para configurar LIVE.', 'neutral']
      : credentials ? ['Datos públicos', 'Sin claves privadas. PAPER puede funcionar; LIVE requiere configurar la conexión.', 'neutral']
        : ['Sin información', 'No se recibió el estado de las credenciales.', 'neutral'];
  const marketState = futures.market?.state || system.marketData;
  const market = {
    CONNECTED: ['Datos actuales', 'Los contratos suscritos tienen WS y timeframes recientes.', 'good'],
    CONNECTING: ['Conectando', 'Esperando los primeros datos de Futuros.', 'warn'],
    RECONNECTING: ['Reconectando', 'Se está recuperando la conexión de precios.', 'warn'],
    STALE: ['Datos desactualizados', 'Las nuevas entradas necesitan datos recientes.', 'warn'],
    DISCONNECTED: ['Sin conexión', 'El seguimiento de precios está detenido.', 'neutral'],
    NOT_INITIALIZED: ['En espera', 'El mercado se prepara al iniciar Futuros o recuperar posiciones.', 'neutral'],
  }[marketState] || ['Sin información', 'No se recibió un estado de mercado reconocido.', 'neutral'];
  const infrastructure = (state, detail) => state === 'CONNECTED'
    ? ['Disponible', detail, 'good']
    : ['Requiere atención', 'No se confirmó disponibilidad en esta actualización.', 'warn'];
  const spot = system.spot === 'DISABLED' || data.fx?.enabled === false
    ? ['Deshabilitado', 'FX no inicia mercados, WebSockets ni mantenimiento Spot.', 'neutral']
    : system.spot === 'CONNECTED'
      ? ['Datos actuales', 'Observador de mercados Spot de FX activo.', 'good']
      : ['En preparación', 'FX aún no confirmó datos actuales de Spot.', 'warn'];
  return [
    ['Backend', ...infrastructure(system.backend, 'La API respondió a esta actualización.')],
    ['Base de datos', ...infrastructure(system.database, 'El backend pudo consultar la base de datos.')],
    ['Binance Futures · acceso', ...access],
    ['Precios de mercado · Futuros', ...market],
    ['Binance Spot · FX', ...spot],
  ].map(([label, text, detail, tone]) => ({label, text, detail, tone}));
}
