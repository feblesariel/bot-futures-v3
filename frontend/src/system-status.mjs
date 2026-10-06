export function systemStatusRows(data, stale = false) {
  const system = data.system || {}, futures = data;
  const credentials = system.credentials;
  const access = credentials?.status === 'ERROR' ? ['Verificación fallida','Revisá la conexión antes de utilizar LIVE.','warn'] : credentials?.credentialsState === 'INCOMPLETE'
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
    ...(system.lease ? [['Ownership de la base',system.lease.status === 'HELD' ? 'Confirmado' : 'Sin confirmar','Sólo un proceso puede admitir entradas.',system.lease.status === 'HELD' ? 'good' : 'warn']] : []),
    ...(system.publicRest ? [['Binance Futures REST',system.publicRest.ok ? 'Última lectura correcta' : 'Error de lectura','Último intento',system.publicRest.ok ? 'good' : 'warn',{label:'Último intento',at:system.publicRest.at}]] : []),
    ...(system.reconciliation ? [['Conciliación',system.reconciliation==='NOT_REQUIRED'?'PAPER · sin cuenta real':system.reconciliation==='VERIFIED'?'Verificada':'Pendiente',system.reconciliation==='NOT_REQUIRED'?'Contabilidad simulada independiente.':'Órdenes, fills y protecciones propias.',system.reconciliation==='NOT_REQUIRED'?'neutral':system.reconciliation==='VERIFIED'?'good':'warn']] : []),
    ...(futures.activeIncident ? [['Incidentes','Incidente activo','Revisá el estado de ejecución y conciliación.','warn']] :
      futures.lastRecoveredIncident && futures.systemHealth==='HEALTHY' ? [['Incidentes','Incidente recuperado','La evidencia confirma la resolución del último incidente.','neutral',{label:'Recuperado',at:futures.lastRecoveredIncident.recoveredAt}]] : []),
  ].map(([label, text, detail, tone, eventTimestamp]) => stale ? ({ label, text: label === 'Backend' ? 'Sin conexión' : `Último dato: ${text}`, detail: 'Estado actual desconocido. Se conserva la última respuesta.', tone: 'warn' }) : ({label, text, detail, tone,...(eventTimestamp ? {eventTimestamp} : {})}));
}
