export function systemPresentation(data) {
  const state=data.databasePersistence?.blockNewEntries?'DEGRADED':data.engineTransition==='STARTING'?'STARTING':data.state;
  const paused=['PAUSED','STOPPED'].includes(state);
  const ownsExposure=data.positions?.some(p=>p.managedByBot!==false && !['CLOSED','ENTRY_FAILED'].includes(p.status));
  const marketIdle=paused && !ownsExposure && !data.currentSafety?.orders?.length;
  const recon=data.reconciliation?.state || data.system?.reconciliation;
  const verifying=['IN_PROGRESS','VERIFYING'].includes(recon);
  const attention=(data.storage && data.storage.state !== 'OK') || ['DEGRADED','ERROR','RECONCILING'].includes(state) || ['DEGRADED','UNSAFE'].includes(data.systemHealth) ||
    data.activeIncident && data.activeIncident.state!=='RECOVERED' || data.currentSafety?.state==='BLOCKED' ||
    ['BLOCKED','RETRY_WAIT','MANUAL_REVIEW_REQUIRED'].includes(recon) || data.system?.backend==='DISCONNECTED' || data.system?.database==='DISCONNECTED';
  const phase=data.startup?.phase;
  const progress=phase==='WAITING_FOR_RECONCILIATION'?'Verificando estado de Binance…':phase==='VALIDATING'?'Validando Binance y condiciones de inicio…':phase==='COMMIT'?'Finalizando el inicio…':'Preparando datos de mercado…';
  const critical=data.currentSafety?.orders?.length || data.currentSafety?.position || data.activeIncident && data.activeIncident.state!=='RECOVERED' && data.activeIncident.component!=='START' ||
    data.currentSafety?.blocker && !['RECONCILIATION_REQUIRED','RECONCILIATION_IN_PROGRESS'].includes(data.currentSafety.blocker) || data.systemHealth==='UNSAFE';
  const showAttention=attention && (state!=='STARTING' || critical);
  return {state,marketIdle,progress,systemText:showAttention?'Sistema: atención':state==='STARTING'||verifying?'Sistema: verificando':paused?'Sistema: en espera':'Sistema: operativo',
    systemTone:showAttention?'warn':state==='STARTING'||paused||verifying?'neutral':'good'};
}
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
  const presentation=systemPresentation(data);
  const market = presentation.marketIdle && ['DISCONNECTED','NOT_INITIALIZED'].includes(marketState)
    ? ['En espera','El mercado se prepara con PLAY; no hay posiciones propias que requieran seguimiento.','neutral'] : presentation.state==='STARTING' && ['DISCONNECTED','NOT_INITIALIZED'].includes(marketState)
    ? ['Preparando datos','El inicio está preparando el mercado.','neutral'] : {
    CONNECTED: ['Datos actuales', 'Los contratos suscritos tienen WS y timeframes recientes.', 'good'],
    CONNECTING: ['Preparando datos', 'Esperando los primeros datos de Futuros.', presentation.state==='STARTING'?'neutral':'warn'],
    RECONNECTING: ['Reconectando', 'Se está recuperando la conexión de precios.', 'warn'],
    STALE: ['Datos desactualizados', 'Las nuevas entradas necesitan datos recientes.', 'warn'],
    DISCONNECTED: ['Sin conexión', 'El seguimiento de precios está detenido.', 'warn'],
    NOT_INITIALIZED: ['En espera', 'El mercado se prepara al iniciar Futuros o recuperar posiciones.', 'neutral'],
  }[marketState] || ['Sin información', 'No se recibió un estado de mercado reconocido.', 'neutral'];
  const infrastructure = (state, detail) => state === 'CONNECTED'
    ? ['Disponible', detail, 'good']
    : ['Requiere atención', 'No se confirmó disponibilidad en esta actualización.', 'warn'];
  const recon=data.reconciliation?.state || system.reconciliation;
  const reconciliation={
    NOT_REQUIRED:data.mode==='PAPER'?['PAPER · sin cuenta real','Contabilidad simulada independiente.','neutral']:['Pendiente de inicio','Binance se verificará durante START.','neutral'],
    NOT_VERIFIED:presentation.marketIdle?['Pendiente de inicio','Binance se verificará durante START.','neutral']:['Pendiente','No se confirmó la conciliación.','warn'],
    CONFIRMED:['Verificada','Órdenes, fills y protecciones propias.','good'],VERIFIED:['Verificada','Órdenes, fills y protecciones propias.','good'],
    IN_PROGRESS:['Verificando','Verificando el estado de Binance.','neutral'],VERIFYING:['Verificando','Verificando el estado de Binance.','neutral'],
  }[recon] || ['Pendiente',data.reconciliation?.blocker?'La conciliación tiene un bloqueo pendiente.':'Órdenes, fills y protecciones propias.','warn'];
  return [
    ...(data.databasePersistence ? [['Persistencia', data.databasePersistence.blockNewEntries ? 'Entradas bloqueadas' : 'Verificada',
      data.databasePersistence.blockNewEntries ? 'Se requieren escrituras confirmadas y conciliación antes de recuperar el motor.' : 'No hay una recuperación de persistencia pendiente.',
      data.databasePersistence.blockNewEntries ? 'warn' : 'good']] : []),
    ...(data.paperIntegrity?.state === 'REVIEW_REQUIRED' ? [['Medición PAPER', 'Requiere revisión',
      'Hay intervalos sin gestión comprobada. Posiciones: ' + data.paperIntegrity.affectedPositions.map(p => '#' + p.positionId + ' ' + p.symbol).join(', ') + '. Los resultados registrados se conservan.', 'warn']] : []),
    ...(data.storage ? [['Disco MySQL', data.storage.state === 'OK' ? 'Disponible' : data.storage.blockNewEntries ? 'Entradas bloqueadas' : 'Atención',
      data.storage.freeBytes != null ? `${(data.storage.freeBytes / 1024 ** 3).toFixed(2)} GiB libres.${data.storage.fastGrowth ? ' Crecimiento elevado del volumen completo; puede provenir de otros procesos, no sólo de MySQL.' : ''} La gestión requiere backend y base de datos disponibles.` : 'No se pudo comprobar el almacenamiento. La protección PAPER requiere backend y base de datos disponibles.',
      data.storage.state === 'OK' ? 'good' : 'warn']] : []),
    ['Backend', ...infrastructure(system.backend, 'La API respondió a esta actualización.')],
    ['Base de datos', ...infrastructure(system.database, 'El backend pudo consultar la base de datos.')],
    ['Binance Futures · acceso', ...access],
    ['Precios de mercado · Futuros', ...market],
    ...(system.lease ? [['Ownership de la base',system.lease.status === 'HELD' ? 'Confirmado' : 'Sin confirmar','Sólo un proceso puede admitir entradas.',system.lease.status === 'HELD' ? 'good' : 'warn']] : []),
    ...(system.publicRest ? [['Binance Futures REST',system.publicRest.ok ? 'Última lectura correcta' : 'Error de lectura','Acceso público a Binance Futures.',system.publicRest.ok ? 'good' : 'warn']] : []),
    ...(recon ? [['Conciliación',...reconciliation]] : []),
  ].map(([label, text, detail, tone, eventTimestamp]) => stale ? ({ label, text: label === 'Backend' ? 'Sin conexión' : `Último dato: ${text}`, detail: 'Estado actual desconocido. Se conserva la última respuesta.', tone: 'warn' }) : ({label, text, detail, tone,...(eventTimestamp ? {eventTimestamp} : {})}));
}
