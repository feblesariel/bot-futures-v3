export function systemStatusRows(data) {
  const system = data.system || {}, futures = data;
  const credentials = system.credentials;
  const access = credentials?.credentialsState === 'INCOMPLETE'
    ? ['Credenciales incompletas', 'Completá la conexión antes de utilizar LIVE.', 'warn']
    : credentials?.credentialsConfigured
      ? ['Acceso configurado', 'Credenciales para uso LIVE. PAPER utiliza datos públicos.', 'good']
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
  return [
    ['Backend', ...infrastructure(system.backend, 'La API respondió a esta actualización.')],
    ['Base de datos', ...infrastructure(system.database, 'El backend pudo consultar la base de datos.')],
    ['Binance Futures · acceso', ...access],
    ['Precios de mercado · Futuros', ...market],
    ...(data.marketMaking ? [['Binance Spot · Market Making', ...(data.marketMaking.state === 'STOPPED'
      ? ['En espera', 'Sin conexión requerida mientras Market Making está detenido.', 'neutral']
      : data.marketMaking.health?.public === 'CONNECTED'
        ? ['Conectado', 'Datos públicos Spot. SHADOW y PAPER no envían órdenes reales.', 'good']
        : ['Verificando datos', 'Las quotes requieren un libro sincronizado y referencias recientes.', 'warn'])]] : []),
  ].map(([label, text, detail, tone]) => ({label, text, detail, tone}));
}
