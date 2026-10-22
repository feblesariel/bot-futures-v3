Implementación en disco: transporte individual y supervisión compacta

Se recuperó el transporte raw de `7685743` (`4e9f966^`): heartbeat, cierre seguro y aislamiento por símbolo. El adaptador actual reúne las velas 5m/1m de un mismo contrato en su socket; nunca agrupa contratos distintos. Se eliminó `shared-streams.js`, su redistribución, compactación y controles de configuración.

Los marks financieros conservan sockets propios, recuperación prioritaria con backoff y cobertura fuera del Watch. También se conservan los observadores auxiliares existentes. Con 30 contratos y shadow habilitado hay 30 conexiones estratégicas, hasta 30 conexiones auxiliares de profundidad y los marks necesarios; Mercados informa el total físico abierto, no un número estimado a partir del Watch.

Scanner y Active Watch

- Nuevos valores predeterminados: 30 contratos, 250 candidatos, escaneo cada 3 minutos y residencia de 10 minutos. No se escribieron estos valores en la configuración activa.
- Watch configurable de 1 a 50. La selección y las suscripciones estratégicas tienen límite defensivo de 50; guardar/iniciar con valores inválidos se rechaza.
- `ALL_ELIGIBLE` respeta los límites de candidatos y Watch, igual que TOP N. Se usa el ranking y la política de permanencia existentes, sin modificar sus fórmulas, filtros ni promociones.
- Las oportunidades fuera del Watch conservan su evidencia y vencimiento, pero no amplían las suscripciones ni habilitan entradas fuera del alcance. Posiciones y ejecuciones pendientes siempre conservan sus datos.
- El presupuesto REST y los cuatro trabajadores del scanner permanecen vigentes.

Supervisión

- La consola muestra un resumen inicial y mensajes breves. Omite entregas Telegram exitosas/deshabilitadas, escaneos y evaluaciones normales. Deduplica mensajes; los incidentes breves recuperados no generan una secuencia de WARN/OK.
- Telegram espera una pérdida sostenida de 60 segundos para un contrato del Watch sin posición; las alertas financieras y globales conservan su prioridad. Recuperar ese socket tras el primer backoff no manda alerta ni recuperación innecesaria.
- Conserva avisos por pérdidas sostenidas o recurrentes de cobertura, errores de ejecución/protección/persistencia, MySQL y degradación del motor. Un mark financiero ausente es CRITICAL en health y se supervisa con prioridad; una pérdida sostenida utiliza el outbox de incidentes existente de Telegram, una vez por episodio.
- `/health` usa memoria: motor, modo, estado general, scanner, conexiones reales, frescura, protección, Risk observado, MySQL, CPU/RAM/event loop, uptime y hasta ocho incidentes activos con contador total. No autentica MySQL, consulta posiciones, calcula finanzas ni escribe.
- `/health?detail=1` conserva la respuesta detallada anterior y su comportamiento. `/api/technical/observability` sigue disponible con autenticación; `DEBUG=1` habilita logs detallados. El archivo JSONL operativo y la auditoría financiera/outbox se conservan.
- No se encontraron consumidores productivos del cuerpo de `/health` en frontend o recuperación; el proxy permanece compatible. Las pruebas del contrato anterior consultan detalle explícito.

Archivos de implementación modificados o creados

- Backend: `src/server.js`.
- Transporte y alcance: `src/services/binance.js`, `candle-stream.js`, `contract-streams.js` (nuevo), `market.js`, `engine.js`, `exit.js`, `scanner-scope.js`, `scanner.js`, `policy.js`, `policy-validation.js`, `market-counters.js`; eliminado `shared-streams.js`.
- Supervisión: `src/services/health-summary.js` y `operational-console.js` (nuevos), `operational-logging.js`, `technical-observability.js`, `events.js`, `portfolio.js` (sólo conserva la observación Risk ya calculada).
- Notificaciones: `src/services/notification-delivery.js`, `operational-notifications.js`, `notification-formatters.js`. No cambian aperturas, parciales, BE, cierres ni el protocolo del outbox.
- Frontend: `src/components/settings.jsx`, `src/components/futures.jsx`, `src/settings-schema.js`. Sin reemplazar componentes o pantallas ni cambiar CSS.
- Pruebas backend: `test/active-universe.test.js`, `dynamic-streams.test.js`, `health-console.test.js` (nuevo), `startup.test.js`, `strategic-update.test.js`, `technical-recovery.test.js`, `engine-recovery.test.js`.
- Pruebas frontend: `test/scanner-settings.test.mjs`, `markets-layout.test.mjs`.

Validación y límites de la entrega

Pruebas aisladas con persistencia, exchange y Telegram simulados: Watch 30/40/50, ciclo real del scanner con 250 candidatos, límites, residencia/rotación, aislamiento y reconexión, quorum de 29/30, protección fuera del Watch, marks silenciosos/construcción fallida/backoff, alertas y health. El flujo PAPER completo recorre detector, Score, Risk, fill, SL/TP, parcial, BE confirmado, cierre, contabilidad y Telegram simulado. Se verifican además los contratos financieros de gestión de posiciones y la fiabilidad del outbox.

Las pruebas de navegador conservan los diseños de Scanner y Mercados, límites, guardado/recarga, adaptación a distintos tamaños y ausencia de excepciones. Build de producción validado en carpeta temporal, sin instalar la nueva versión.

La batería histórica completa no está certificada: se reprodujeron fallos existentes en HEAD, entre ellos expectativas antiguas de Score en startup, una fixture de Breakout y episodios obsoletos en los tests de despacho de ejecución. No se modificaron reglas financieras para hacer pasar esas pruebas.

El primer build escribió la salida predeterminada `frontend/dist`; se repuso allí un build de HEAD. El build de la entrega quedó aislado fuera de la aplicación. No se reinició ni detuvo el proceso activo; no se ejecutó LIVE, no se modificaron MySQL/configuración activa y no se hicieron commits, push ni resets PAPER.

Para la próxima PAPER falta autorización para aplicar/reiniciar la versión, guardar 30/250/3/10 en STOP y resetear la medición. Después corresponde iniciar explícitamente PAPER y comprobar cobertura/precios/protección frescos; queda pendiente la prueba sostenida con Binance real durante días.
