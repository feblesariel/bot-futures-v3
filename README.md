# Trading Bot V3

Bot para Binance USD-M Futures con backend Node.js/Express, Sequelize/MySQL
y frontend React/Vite. Opera en PAPER o LIVE con señales, riesgo, ejecución,
protecciones, historial y contabilidad separados por entorno.

Este documento describe el código del checkout. Los cambios en disco requieren build y despliegue controlado; no implican que el proceso activo esté actualizado.

Es la documentación canónica única del proyecto. Reúne arquitectura, configuración,
operación, estrategias, seguridad, persistencia, observabilidad y validación. Las
referencias a archivos apuntan al código que implementa cada responsabilidad.

### Arquitectura y flujo operativo

| Componente | Responsabilidad |
| --- | --- |
| Binance USD-M Futures | Metadatos, contexto REST, streams públicos, órdenes y fills LIVE |
| Universe / Scanner | Primer filtro de mercado, ranking y alcance de seguimiento |
| MarketService / SharedStreams | Suscripciones, frescura, contextos e indicadores |
| StrategyEngine / Alpha | Detectores, confirmación y seguimiento de señales |
| Score / PortfolioRiskEngine | Calidad, costos, exposición, sizing y admisión financiera |
| Execution / ExitManager | Entradas, protecciones, parciales, BE y gestión de cierres |
| MySQL / Accounting | Estado durable, historial, checkpoints y contabilidad |
| Express / React | API autenticada, controles operativos y presentación |
| Observabilidad / Telegram | Métricas técnicas y avisos operativos |

Flujo de entrada: dato de mercado → indicadores y régimen → detector → oportunidad
→ validación → Score / Risk → admisión final → ejecución y protección, con
persistencia durable de las transiciones.
La gestión de posiciones recibe observaciones de contrato y mark price sin depender
de que aparezcan oportunidades nuevas. Las estrategias se evalúan según su contexto;
estar monitoreado no significa tener señal ni permiso para operar.

## 1. Instalación y configuración

Requisitos: Node.js 20+, npm, MySQL con InnoDB y funciones JSON, y acceso HTTPS/WSS
a Binance Futures. Utilizar una base y un usuario MySQL dedicados al proyecto.

Desde la raíz, para una instalación nueva:

```sh
npm run setup
```

El asistente instala dependencias cuando corresponde, prepara `backend/.env`,
configura MySQL, inicializa el esquema, crea el usuario de acceso y compila la web.
En instalaciones existentes conserva las claves y comprueba su compatibilidad.
No utilizar setup o inicialización como procedimiento de recuperación financiera.

La plantilla de configuración es [backend/.env.example](backend/.env.example).

| Variables | Propósito |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conexión MySQL |
| `APP_MASTER_KEY`, `SESSION_SECRET` | Cifrado de credenciales y sesión |
| `PORT`, `FRONTEND_URL` | Servicio HTTP y origen del frontend |
| `LIVE_AUTONOMOUS_ENABLED` | Autorización del servidor para operar LIVE |
| `MARKET_WS_STALE_MS` | Umbral de obsolescencia de mercado; predeterminado 60000 ms |
| `MARKET_WS_RECYCLE_MS` | Renovación programada; predeterminado 10800000 ms, tres horas |
| `POSITION_RECONCILIATION_MS`, `ORDER_ACTIVE_POLL_MS` | Cadencias técnicas; predeterminados 30000 / 1000 ms |
| `MYSQL_STORAGE_PATH` | Ruta explícita para comprobar el volumen de almacenamiento cuando corresponda |

Conservar `APP_MASTER_KEY`: cambiarla impide descifrar credenciales existentes.
Las claves Binance y Telegram se administran desde la aplicación. No versionar
`.env`, secretos ni credenciales. La API Binance no necesita permisos de retiro.

Las preferencias operativas viven en `Configuration.policy` y sus contextos por
entorno, no en un segundo sistema de configuración. Guardar usa revisión y
validación del backend; la edición normal del Scanner requiere motor STOPPED.
Cada posición conserva la política efectiva de su entrada.

La sesión usa JWT en cookie HttpOnly, SameSite=Strict, con vencimiento de 12 horas;
la cookie es Secure cuando la petición es HTTPS. Las escrituras API verifican
origen y cabecera `X-Requested-With: TradingBotV3`. Las credenciales se almacenan
cifradas y las contraseñas de acceso como hash. Mantener TLS y acceso restringido
si se publica fuera del equipo local; no exponer secretos en logs o documentación.

## 2. Arranque y detención

```sh
npm start
```

El backend sirve API y `frontend/dist` en `http://localhost:3003` por defecto.
Una instalación nueva comienza en PAPER/STOPPED, sin capital autorizado.
PLAY/START inicia el motor en el entorno seleccionado tras sus comprobaciones.
STOP bloquea entradas y mantiene la gestión de posiciones; no las cierra.

Para detener el proceso de consola, usar `Ctrl+C` cuando ya sea seguro detenerlo;
el backend drena trabajo y checkpoints antes de cerrar recursos. Detener el proceso
interrumpe la gestión PAPER: para mantenimiento, esperar a que no existan posiciones
ni transiciones que la necesiten. Un reinicio requiere START para nuevas
entradas y puede reconciliar exposición existente antes de esa autorización.

| Estado | Interpretación operativa |
| --- | --- |
| STOPPED | Entradas detenidas; la exposición existente aún puede necesitar gestión |
| STARTING | Preflight, calentamiento y comprobación de mercado/cartera |
| RUNNING | Motor habilitado; cada entrada sigue requiriendo todos sus controles |
| PAUSED | Nuevas entradas pausadas; continúa la gestión de posiciones |
| RECONCILING | Estado financiero o de ejecución en verificación |
| DEGRADED | Incidencia o cobertura insuficiente; consultar componente, motivo y bloqueos |

El lease MySQL evita que dos motores asuman simultáneamente la propiedad operativa.
RUNNING y HEALTHY son conceptos distintos: un proceso puede estar vivo y presentar
cobertura incompleta o información no verificable.

Desarrollo local, en dos terminales:

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Vite utiliza el puerto 5174 y redirige API/health al backend 3003 por defecto.
El modo backend `dev` utiliza watch; los cambios de archivos pueden reiniciarlo.
No usar ese modo para mantener posiciones durante tareas de edición o mantenimiento.

## 3. Estrategias

Los detectores activos están en [strategies.js](backend/src/services/strategies.js).
El contexto principal utiliza 1h/4h; estructura y niveles, 15m; señal y momentum, 5m.

- **Trend Pullback:** tendencia EMA20/50 alineada en 1h/4h, estructura 15m,
  proximidad a EMA20 15m y recuperación de momentum, RSI y volumen en 5m.
- **Mean Reversion:** régimen RANGE de 1h/4h y cruce nuevo del RSI14 5m hacia
  extremo, seguido de recuperación. Requiere reset y respeta vencimiento/cooldown.
- **Breakout:** ruptura del rango de las 20 velas 15m anteriores, en dirección
  del contexto, con compresión, volumen y expansión, sin perseguir extensión excesiva.

Una señal no autoriza una orden: debe superar Score, costos, liquidez, Risk y
validación final con datos frescos. Los parámetros efectivos están en Configuración.

## 4. Gestión de posiciones

Configurar cada estrategia en **Objetivos y gestión de posición**. R representa
la distancia entre entrada efectiva y SL inicial; los filtros de tick/lot se respetan.

| Control | Predeterminado en las tres estrategias |
| --- | --- |
| TP parcial / porcentaje | +0,75 R / 35% |
| TP final / porcentaje restante | +1,25 R / 65% |
| Break-even | Habilitado, después del parcial confirmado |
| Cierre automático por tiempo | Activado, 180 minutos |

Los objetivos y porcentajes son individuales y configurables. Los porcentajes
suman 100%; el TP final supera al parcial. El SL nace de la estructura de la señal.
BE mejora el stop sólo tras confirmar el parcial, con el tratamiento actual de costos.

**Cierre automático por tiempo** permite Activado o Desactivado (sin límite de tiempo).
Activado muestra `maxHoldingMinutes`; desactivado conserva los minutos configurados
pero no ejecuta TIME_STOP. SL, TP, BE, Risk y cierre manual siguen vigentes. El reloj parte del fill inicial y no se reinicia por parciales ni reinicios del proceso.

Cada posición congela su policy y sus reglas: editar Configuración no cambia las
ya abiertas. Los snapshots históricos sin el flag conservan su comportamiento original.
El reemplazo del SL sigue: cancelar anterior → confirmar cancelación → crear nuevo
→ confirmar protección. Un fallo o estado incierto exige recuperación segura.

### Reintentos y métricas de break-even

La confirmación de un parcial PAPER notifica al ExitManager después del commit. BE puede reintentarse con un mark fresco sin depender de otro tick del contrato. Se reutilizan elegibilidad, buffer, tick, validación y reemplazo existentes. Si el nivel ya está cruzado se mantiene el stop anterior; no se fuerza un reemplazo inválido. Las suscripciones mark compartidas no se eliminan ante una caída de grupo: el administrador conserva su recuperación.

Se mantiene estrictamente cancelar stop → confirmar cancelación → crear nuevo stop → confirmar protección. No se cambian condiciones ni niveles de BE, SL/TP, parcial o TIME_STOP.

Las métricas separan `paperPartialConfirmation`, `partialRecordedToBeEnqueued`, `partialToBeQueue`, `breakEvenPriceValidation`, `paperStopCancellationConfirmed`, `paperStopPhase.*`, `breakEvenReplace`, `partialToBeProtectionConfirmed`. Las métricas sin muestra se interpretan como **no medidas**, nunca como cero. No se reconstruyó con certeza la causa completa de los 22 s históricos de XAUTUSDT; se elimina una dependencia evitable y se deja evidencia para la siguiente ejecución.

## 5. Riesgo y margen

El capital autorizado limita la operativa. Los perfiles Conservador, Moderado y
Agresivo establecen presupuestos por operación, exposición total, dirección,
estrategia, correlación y símbolo, además de límites diarios, semanales y drawdown.

El sizing calcula la cantidad desde el riesgo autorizado y la distancia al stop,
conservando score, ajustes de riesgo, liquidez ejecutable y filtros Binance.
No aplica reserva porcentual ni objetivo de margen por posición. Descuenta del
capital realmente disponible los costos de salida de las posiciones abiertas y
financia cada entrada con el menor apalancamiento entero permitido que cubra su
margen, comisión de entrada, pérdida adversa al fill y costos estimados de salida
y funding conocido a débito. Si no alcanza, reduce la cantidad o rechaza la entrada
respetando el riesgo efectivo mínimo y la seguridad de liquidación existentes.
Los campos antiguos se descartan al normalizar la política en memoria y al guardar
normalmente; esta compatibilidad no requiere migraciones ni modifica snapshots.
El beneficio flotante no aumenta por sí solo el capital autorizado ni el presupuesto.
Los límites efectivos y el máximo de posiciones se consultan en Configuración.

### Contabilidad, historial y Learning

La contabilidad distingue capital asignado, margen reservado, efectivo disponible,
PnL realizado y flotante, comisiones y funding. Los fills confirmados son evidencia
de ejecución; un dato contable desconocido o pendiente no se convierte en cero ni
en un beneficio utilizable. Las comisiones LIVE pueden requerir valoración de su
activo; una reserva prudencial de riesgo no equivale a una comisión ya contabilizada.

Los registros se separan por modo, moneda y generación/período de medición. La
presentación del historial no debe mezclar una nueva base con mediciones anteriores
ni cambiar fills o balances para corregir una incidencia técnica.

Learning resume operaciones cerradas compatibles con el modelo y contexto actuales,
con ventana acotada, ponderación temporal y controles de confianza. Los valores de
política de referencia son 50 operaciones de muestra mínima, ventana de 500 y
semivida de 90 días. Los ajustes están acotados por el código y no reescriben los
detectores ni sus umbrales. Una muestra escasa permanece en recopilación; una
estadística histórica no acredita rentabilidad futura.

## 6. Scanner

El universo valida contratos PERPETUAL/TRADING compatibles con la moneda de liquidación, volumen, spread, funding, listas y metadatos oficiales. USDT es la moneda predeterminada; la selección de moneda conserva sus controles existentes. Los valores 524 contratos y 192 elegibles son referencias de una medición, no cantidades fijas.

El ranking del modo limitado conserva liquidez, actividad, volatilidad, cercanía de setup, residencia y cobertura de RANGE. HIGH_VOLATILITY es informativo: el selector mantiene sus reglas de régimen y los controles financieros siguen siendo obligatorios.

### Alcance y configuración

Se reutiliza `Configuration.policy`, su revisión, validación, `PUT /api/config`, contextos PAPER/LIVE y adopción existente. La edición conserva la restricción actual de motor STOPPED.

- `activeScope: ALL_ELIGIBLE` es el nuevo valor predeterminado, también al leer una política anterior que no tenga este campo. Incluye exactamente el primer filtro de mercado existente, sin exigir elegibilidad de una estrategia. No hay recorte Top100/Watch25 en este modo.
- `activeScope: TOP_N` conserva ranking y residencia. `watchN` es N; `topN` conserva la amplitud de análisis. Se analizan al menos `max(topN, watchN)` para que un Top100 de análisis no impida solicitar un N superior. Ambos aceptan enteros de 1 a 2000.

Para la próxima medición PAPER de estabilidad se recomienda `activeScope: TOP_N`,
`watchN: 100` y distribución WS `AUTOMATIC`, conservando la amplitud de análisis
actual (`topN` al menos 150). No es una capacidad óptima demostrada ni un cambio de los defaults o preferencias
guardadas. Aplicarlo desde Configuraciones → Scanner, con el motor detenido y sin
posiciones ni órdenes pendientes; guardar y revisar antes del próximo START.
No cambiar volumen, spread, funding ni parámetros financieros para esta prueba.
Los propietarios de posiciones y oportunidades conservan sus streams fuera del
ranking. Comparar CPU de un núcleo, RSS/heap, event loop p95/p99, frescura,
evaluaciones/s, colas, latencia de protección y timeouts/reconexiones WS con 100 y
201 contratos en períodos comparables. No extrapolar linealmente CPU o conexiones.

La candidata de estabilización parte de `cc43be0`, con correcciones focalizadas;
no hay evidencia durable de una versión previa estable durante 12–24 h. No se
revierte el transporte compartido a conexiones por símbolo: perdería compatibilidad
con ownership, handover y streams prioritarios de las posiciones actuales. Se
conservan las correcciones financieras, políticas congeladas y persistencia.
El `ReferenceError` de Mercados era una referencia residual de una etiqueta de fila,
no de sus tarjetas. La prueba compilada ahora incluye HIGH_VOLATILITY, navegación,
refresco, configuración, estrategias y detalle de posiciones.
`npm --prefix frontend run lint` comprueba referencias de ámbito con el parser ya usado por React, sin
dependencias nuevas. No equivale a una auditoría de estilo o de tipos completa.

WS serializa un control por conexión hasta su ACK y reinicia el backoff sólo al
confirmar la suscripción deseada completa. Los rechazos de frames separan JSON,
envoltura y timestamps ausentes, futuros u obsoletos; el agregado histórico
`invalid` no permite reconstruir esas causas retrospectivamente. No se atribuye
a Binance/red cada timeout anterior ni se garantiza que desaparezcan con el parche.
Referencia de protocolo: [ACK de suscripción](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/Live-Subscribing-Unsubscribing-to-streams).

Validación posterior, siempre con autorización y sin iniciar automáticamente:

1. Esperar cero posiciones y cero órdenes/transiciones pendientes; STOP manual,
   verificar contabilidad/checkpoints y confirmar una ventana segura. Desplegar
   backend y assets sólo en esa ventana, conservando MySQL, configuración e historial.
2. Revisar TOP N 100 / WS Automático y amplitud del scanner; iniciar PAPER manualmente.
3. Observar 12 h y extender a 24 h: CPU de 1 y 5 min con margen sostenido respecto
   de un núcleo, heap tras GC y RSS sin crecimiento continuo después del calentamiento,
   event loop p95/p99, colas, evaluaciones y lecturas/escrituras MySQL sin acumulación.
4. Exigir cero excepciones JS, cero pérdidas contables/checkpoints, protección y
   gestión de toda posición. Certificar mark prices individualmente: cobertura
   100/100 del scanner por sí sola no demuestra frescura de marks.
5. Cada timeout/reconexión debe tener causa y recuperación trazables, sin pérdida
   de gestión; rechazar promoción con degradaciones persistentes o repetidas sin
   explicar. Comprobar ACK, ownership, rotaciones y ausencia de duplicados.
6. Conciliar fills, comisiones, funding, balances y notificaciones de apertura,
   parcial, BE y cierre; API Telegram aceptada no demuestra recepción en el dispositivo.

Un corte HEALTHY y las pruebas aisladas no certifican estabilidad sostenida. Las
suites históricas con contratos/fixtures obsoletos se informan por separado y no
se silencian ni se convierten en evidencia de aceptación. No alterar filtros,
Score mínimo, sizing, Risk o salidas para obtener resultados verdes.
- `wsDistribution: AUTOMATIC` es el valor predeterminado. `MANUAL` admite `wsConnections` de 2 a 16; el backend puede necesitar más grupos para respetar la capacidad máxima por conexión. El número mostrado corresponde a conexiones realmente abiertas, no al valor solicitado.
- Universo, elegibles, analizados en el último scan, objetivo de seguimiento, solicitudes, suscripciones confirmadas, frescos y evaluados recientemente son indicadores distintos. La cobertura queda incompleta durante una ampliación aunque los símbolos anteriores sigan frescos.

El scanner actualiza el universo periódicamente. Los símbolos admitidos continúan evaluándose por eventos 5m; el intervalo del scanner no limita su evaluación. Se conservan las reglas de velas abiertas/cerradas y las funciones históricas de Trend Pullback, Mean Reversion y Breakout. No se modifican Score, Risk, sizing, apalancamiento ni umbrales financieros.

La recuperación técnica valida persistencia, ownership, suscripciones confirmadas, frescura de todo el seguimiento y posiciones protegidas. Un `RISK_LOCKED`, incluido `DAILY_LOSS`, no retiene un incidente técnico ya resuelto: `RUNNING` permite observación y gestión, pero no autoriza entradas. Los eventos de recuperación incluyen `entryRisk` para distinguir ambos estados. START y la admisión final conservan su autorización financiera; los incidentes que requieren START manual mantienen ese requisito. Un proceso reiniciado recupera la gestión en STOPPED, sin resetear períodos financieros ni reanudar entradas automáticamente.

`websocket.control` en observabilidad expone contadores de solicitudes/ACK/timeouts, latencia de ACK, las últimas 64 trazas y el último fallo, con grupo, ruta, ID, método, antigüedad y una muestra acotada de streams. Los fallos de control se registran como `WS_CONTROL_FAILURE`, sin credenciales ni payloads de cuenta.

Las altas y bajas se serializan. Ante un ACK ausente se permite una sola consulta `LIST_SUBSCRIPTIONS` por ciclo para comprobar el estado real sin cerrar un grupo sano. Cada solicitud conserva el plazo de 10 s; si la verificación falla o el reintento sigue sin confirmarse, se conserva la reconexión con backoff. La lista confirma suscripciones, no frescura: los cambios de ownership y la admisión siguen exigiendo sus datos correspondientes. Un ACK tardío verificado no reaplica un estado anterior.

En Automático se conservan los grupos no vacíos; retirar streams auxiliares no fuerza compactaciones ni movimientos de propietarios sanos. Los grupos vacíos sí se retiran y la ampliación mantiene handover. `websocket.lifecycle` conserva 64 transiciones y el código de cierre remoto; `staleByType` distingue tipo, antigüedad y propietario con memoria acotada. `positionMarks` muestra observación y suscripción individual desde memoria, sin SQL ni escrituras. Estos datos nuevos no reconstruyen retrospectivamente los mensajes descartados ni certifican continuidad histórica PAPER.

La lista de suscripciones es la unión del seguimiento solicitado, posiciones y episodios todavía activos que requieren resolución, mediante el mecanismo existente `marketSubscriptionSymbols`/`subscriptionSymbols`. Un contrato que salga del filtro o de TOP N conserva la gestión que aún necesite. El mark price de posiciones se suscribe por separado dentro del mismo administrador compartido.

### Conexiones compartidas y renovación

Antes: transportes por símbolo para 5m, 1m, flujo auxiliar y profundidad, más mark prices de posiciones. La renovación cerraba el transporte antes del reemplazo.

Ahora: `SharedStreams` reparte streams públicos combinados entre grupos persistentes. Klines, mark price, aggTrade y forceOrder usan `wss://fstream.binance.com/market/stream`; profundidad usa `wss://fstream.binance.com/public/stream`. Son rutas de market data, independientes de user data. Referencia oficial: https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/Connect

Con los streams auxiliares actuales: 192 × (5m + 1m + aggTrade + forceOrder + depth) = 960 streams, más un mark por contrato con posición. La asignación inicial es **3 conexiones market + 1 public**. Durante una renovación se añade temporalmente una quinta conexión. Carga sostenida alta, otros propietarios o configuración manual pueden aumentar el número; cuatro es el dimensionamiento inicial, no una promesa fija.

La asignación automática considera streams (objetivos de 288 market / 256 public) e ingreso medido (referencia 1200 mensajes/s por grupo), con revisión cada 30 s. Se usa un techo conservador de 768 streams/socket, inferior al límite oficial de 1024. Los controles salen en lotes de hasta 128, separados 500 ms; las aperturas tienen separación mínima de 1 s y máximo interno de 60/5 min. `ws` responde automáticamente los pings del servidor. El backoff usa jitter y máximo 60 s.

SUBSCRIBE/UNSUBSCRIBE actualiza grupos existentes. Redistribuir requiere ACK y frescura para los streams críticos antes de retirar al propietario anterior. La renovación es gradual y make-before-break; nunca se renuevan todos los grupos a la vez. La sustituta necesita todos los ACK y 5m/mark recientes, con límite de 3 s para transferir. Si no lo logra en 15 s, se abandona el reemplazo y se conserva el transporte anterior, reintentando después. No se exige actividad de liquidaciones para renovar un grupo.

Durante el solapamiento se admiten observaciones de transportes confirmados por un único watermark por stream; esto conserva contactos transitorios y cierres sin esperar a que todo el grupo esté listo. El watermark sobrevive a reconexiones y evita señales duplicadas. La caída identifica propietarios afectados; los demás grupos pueden seguir con el quórum y las validaciones existentes. Un contrato stale no puede habilitar entradas.

### Procesamiento, indicadores y REST

`MarketWork` usa cuatro trabajadores, un trabajador por símbolo, orden FIFO por símbolo y turnos entre símbolos; posiciones tienen prioridad, con un turno de descubrimiento después de ocho admisiones prioritarias si ambos tipos siguen pendientes. Conserva todas las observaciones aceptadas, sin reducir artificialmente la frecuencia. Límite: 32 observaciones pendientes por símbolo y 2048 símbolos pendientes. Una saturación se cuenta, identifica símbolo/motivo y bloquea nuevas entradas mediante un incidente visible; no se simula cobertura completa. Se necesita resolver la causa y adoptar un contexto seguro antes de reanudar, no ampliar TTL. Las protecciones por mark tienen su vía independiente.

Los contextos se reutilizan por frescura y frontera temporal; solicitudes concurrentes del mismo símbolo/timeframe comparten una descarga. El caché de indicadores reutiliza solamente entradas idénticas, refresca los campos dependientes del tiempo y tiene límite de 16384 entradas. Una corrección de la última vela cerrada invalida el resultado correspondiente.

El presupuesto público REST limita concurrencia a cuatro y peso estimado a 1000/min; lecturas de mark y recuperación tienen prioridad, seguidas de profundidad ejecutable, por delante del calentamiento de contextos. Las consultas financieras privadas conservan su tratamiento. No se eleva ningún límite de Binance. El arranque frío de 192 símbolos necesita hasta 768 lecturas de contexto de 120 velas (peso estimado 1536), por lo que puede superar un minuto más latencia de red. La cobertura durante el calentamiento debe verse incompleta. El presupuesto es conservador local; no representa solicitudes de otros programas que compartan IP.

## 7. PAPER, LIVE y recuperación

PAPER simula ejecución, comisiones, slippage, funding y protecciones con evidencia
observada. Necesita backend, datos de mercado y MySQL disponibles para gestionarse.
LIVE utiliza órdenes nativas Binance y fills/comisiones confirmados. Requiere
`LIVE_AUTONOMOUS_ENABLED=true`, credenciales válidas y confirmación de fondos reales.

Antes de START, revisar entorno, capital, datos frescos, exposición propia/externa,
órdenes pendientes, protecciones y estado de reconciliación. Mantener separados ambos entornos.
No cambiar de entorno ni resetear PAPER como solución a una incidencia.

Los fallos persistentes de DB bloquean entradas. La recuperación exige pruebas
durables de escritura/lectura y reconciliación de checkpoints, no sólo un SELECT exitoso. PAPER detecta lagunas de gestión y señala posiciones para revisión sin inventar fills
ni alterar resultados históricos. Un reinicio no elimina una revisión pendiente.
Las operaciones y su interpretación se conservan en historial y contabilidad.

La ejecución identifica intenciones y órdenes propias mediante IDs durables para
reintentar y reconciliar sin duplicarlas. OPEN_PROTECTED debe estar respaldado por
protecciones confirmadas; OPEN_UNPROTECTED, CLOSING o RECONCILING requieren resolver
la transición y no autorizan a suponer que una orden incierta no existió. Las
posiciones externas/importadas se distinguen de las propias y se consideran en
los controles de exposición correspondientes.

Telegram informa inicio/stop confirmados, incidentes técnicos relevantes y recuperación,
aperturas, parciales, BE confirmado y cierres definitivos. No informa scanner, Score,
rankings ni cambios habituales de capacidad/riesgo. Cada mensaje identifica PAPER/LIVE.
La cola observadora no bloquea ejecución ni protección; sólo consulta evidencia durable.
Las preferencias y credenciales se administran en Conexiones.

Telegram puede activarse o desactivarse con PAPER/LIVE en marcha: cada envío y
reintento comprueba la configuración vigente. OFF es normal y no consume intentos
HTTP ni genera errores de conexión. El outbox conserva una marca terminal por
evento omitido, sin reintentos; no se recupera ese historial al activar Telegram.
`notificationPreferences._delivery.enabledAt` conserva la fecha de activación en
el JSON existente, sin migración, para excluir hechos anteriores aunque el
observador los descubra después. Las preferencias elegidas se conservan. Los
DATETIME financieros tienen precisión de segundo: un hecho de la misma fracción
de segundo que la activación puede omitirse de forma conservadora si no existe una
marca más precisa. No se reconstruye ni reenvía automáticamente ese borde ambiguo.
Los estados distinguen OFF, credenciales incompletas, rechazo de credenciales/chat,
problema temporal y aceptación operativa. Un POST que ya estaba en vuelo al pulsar
OFF no puede retirarse. Los incidentes de mercado se agrupan por episodio y entorno,
con una alerta y una recuperación cuando todos los símbolos seguidos están frescos;
los incidentes críticos de protección mantienen su identidad independiente.

[notification-delivery.js](backend/src/services/notification-delivery.js) reutiliza `Events`
como outbox, sin migración. Una clave estable distingue apertura, cada parcial, BE y cierre.
Registra intentos y un lease antes del POST; recupera pendientes nuevos tras un reinicio.
Hace hasta cuatro intentos con backoff de 1/4/16 segundos, más el tiempo de barrido;
429 respeta `retry_after` también después de reiniciar. Los rechazos permanentes no
se reintentan. `SENT` acredita aceptación por la API, no recepción en el dispositivo.
Un timeout o caída entre aceptación y persistencia puede duplicar un mensaje al reintentar:
Telegram no ofrece una clave idempotente para `sendMessage`. Se conserva el resultado ambiguo.
El estado de configuración posterior al POST no invalida una aceptación ya confirmada.

La primera activación establece `TELEGRAM_OUTBOX_EPOCH`, con precisión de segundo como
los DATETIME financieros; no recupera el historial anterior ni reenvía claims heredados.
Instalar con el motor plano y sin transiciones evita ambigüedad en ese segundo inicial.
No reenviar automáticamente el cierre histórico de VVVUSDT que quedó sin confirmar.
Si MySQL está completamente inaccesible, el outbox no puede registrar ni enviar hasta
recuperar persistencia; el log local deja el fallo del observador, sin credenciales.

El cierre muestra el neto canónico de toda la posición, con todos sus fills, comisiones
y funding, sin sumar nuevamente parciales. Exige conciliación y cantidades cerradas.
El neto presentado por parcial descuenta comisiones de salida y la proporción de la
comisión real de apertura según cantidad ejecutada; funding queda en el total final.
Esta asignación sólo presenta datos y no modifica contabilidad. Si faltan comisiones
confirmadas, muestra resultado pendiente. BE exige estado protegido y orden de stop
persistida coincidente; un reemplazo solicitado o fallido nunca se anuncia confirmado.
Un R derivado pendiente no bloquea un cierre cuyo importe monetario ya está confirmado.

Validación aislada (modelos y HTTP simulados, sin mensajes reales):

```powershell
node --test backend/test/telegram-reliability.test.js
node --test --test-name-pattern=telegram backend/test/engine-recovery.test.js
```

Para instalar únicamente estas correcciones Telegram, esperar a terminar la medición
y quedar plano, confirmar STOP/checkpoints y reiniciar el backend en una ventana controlada.
No requiere build frontend, cambios de configuración, migración, seeder ni reset.
Comprobar el snapshot técnico y los registros del outbox antes de iniciar otra medición
por acción del usuario. La copia de código en disco no actualiza el proceso que sigue activo.

## 8. MySQL y almacenamiento

La persistencia usa binds reales, formas SQL acotadas, parches JSON selectivos,
deduplicación y omisión de UPDATE sin cambios. Las transiciones críticas se persisten
inmediatamente y los checkpoints sólo se reconocen después de confirmar su durabilidad.

[database-options.js](backend/src/services/database-options.js) limita el pool a ocho
conexiones y la caché mysql2 a 256 sentencias por conexión. La expulsión libera
sentencias mediante el driver. No aumentar el límite global para ocultar una fuga.

La configuración de binlogs pertenece al servidor MySQL; el bot no la modifica.
Comprobar `@@GLOBAL.log_bin`, tamaño y retención según necesidades de replicación y
recuperación. No borrar binlogs manualmente ni cambiar parámetros globales compartidos.
Los parches JSON reducen escrituras de aplicación; no garantizan binlogs pequeños.

MYSQL_STORAGE_HEALTH mide espacio y crecimiento del volumen completo: no demuestra
por sí solo crecimiento de MySQL. Un estado crítico o no verificable bloquea entradas.
Los logs operativos tienen rotación; conservar los diarios de incidentes necesarios
para recuperación. La retención de telemetría no reemplaza una política de conservación financiera.
La rotación de referencia es de 25 MiB por archivo; los archivos rotados no se
eliminan automáticamente. Rotar no limita el tamaño acumulado del directorio.

### Entidades persistidas

El esquema se define en [modelos](backend/src/models/index.js) y se verifica en
[schema.js](backend/src/services/schema.js).

| Entidades | Información principal |
| --- | --- |
| User, ExchangeCredential, TelegramConfiguration | Acceso, credenciales cifradas y preferencias de conexión |
| Configuration | Modo, estado, revisión, políticas por entorno y generación PAPER |
| Opportunity, Decision | Episodios, validaciones, Score, motivos y vínculos con posiciones |
| Position | Cantidad restante, niveles, política congelada, checkpoints e integridad |
| Order, Fill | Intenciones, identificadores, estados y ejecuciones confirmadas |
| FinancialAccount, RiskState | Períodos contables y estado financiero/riesgo |
| MarketSnapshot, TelemetrySnapshot | Contexto de mercado y observaciones de auditoría |
| Event | Evidencia operativa y de transiciones |

Los campos financieros utilizan columnas DECIMAL; los documentos JSON conservan
evidencia y snapshots. La existencia de una fila no sustituye comprobar su estado,
pertenencia al entorno, generación y relaciones financieras.

### Lecturas y cachés consistentes

Las redundancias demostradas por inspección eran lecturas de configuración, consultas de episodios activos y recargas de JSON en la vía de observación por tick. La configuración confirmada se reutiliza sólo para descubrimiento; los episodios se cargan por scan y se invalidan/actualizan al persistir. Los eventos opcionales serializados reutilizan el registro conocido; una escritura fallida invalida el caché. Decisión financiera, admisión final, ejecución, protección y reconciliación conservan lecturas durables. El caché de registros opcionales tiene límite de 4096. No se cachea una autorización de Risk.

La instrumentación Sequelize agrupa conteos, errores y duración por operación/tabla, sin SQL ni valores sensibles y con muestras limitadas. Permite atribuir consultas en la próxima medición. No se afirma una reducción real de los 175 SELECT/s o 7,4 MB/s históricos: esa comparación requiere el nuevo motor desplegado con una carga equivalente.

Se mantienen SQL parametrizado, persistencia JSON selectiva, deduplicación, checkpoints y caché mysql2 de 256 por conexión. No se modifica `my.ini`, binlogs ni `max_prepared_stmt_count`.

### Observabilidad técnica de sólo lectura

`GET /api/technical/observability` conserva autenticación de sesión y responde desde memoria/OS y muestras de fondo. Está antes del middleware que lee configuración en MySQL. No invoca reconstrucción contable, Risk ni `engine.snapshot`, y funciona aunque MySQL esté degradado. El antiguo `/health` sigue siendo una ruta operativa heredada; para auditoría técnica usar la nueva ruta.

Incluye CPU como porcentaje equivalente de un núcleo e intervalo, RSS/heap, event loop p95/p99/máximo, pool, prepared statements y límites, persistencia, errores SQL agrupados, colas y latencias, suscripciones ACK, frescura, cobertura, evaluaciones, reconexiones/renovaciones y almacenamiento. SQL global se muestrea cada 30 s mediante lecturas; no se crean filas de métricas. Los percentiles de distribución usan un máximo de 2048 muestras recientes y sus máximos/conteos son acumulados; event loop es acumulado del proceso.

El almacenamiento reutiliza StorageHealth. Su crecimiento corresponde al **volumen completo**, no al directorio MySQL ni al bot exclusivamente. `suppliedBytes` y `statementValueBytes` siguen siendo contadores lógicos de persistencia, nunca bytes físicos. Crecimiento físico MySQL y proyecciones precisas siguen requiriendo muestras físicas comparables; no se inventan a partir de los payloads.

### Retención de datos descartables

`DisposableRetention` procesa sólo observaciones descartables, fuera de transacciones financieras: snapshots de mercado de más de 14 días y SHADOW_FLOW de más de 30 días, sin posición vinculada. FIRST_MINUTES, pendientes, oportunidades activas/ejecutadas, referencias a posiciones y ciclos usados por decisiones ejecutadas quedan protegidos. Si una comprobación de referencias falla o vence su timeout, el lote se conserva.

Cada 30 s se recorren como máximo dos lotes de 200 IDs por tabla mediante clave primaria; lecturas tienen MAX_EXECUTION_TIME(100). La capacidad teórica de recorrido es 48000 filas/h/tabla, superior a 3840 snapshots de mercado/h si se guardan 192 cada 3 min. El recorrido incluye filas protegidas: no equivale a eliminación garantizada ni a recuperación inmediata de espacio físico. A 3840/h serían 57600/92160/276480 filas nuevas a 15/24/72 h, antes de retención; esto es una estimación de filas, **no de bytes**. Los ciclos auditables retenidos pueden ocupar espacio adicional permanente y deben observarse al terminar la medición. No se ejecutó una purga sobre datos existentes.

## 9. Comandos de mantenimiento y verificación

Ejecutar desde la raíz, salvo indicación. Inicialización sólo con el motor detenido.

| Comando | Uso |
| --- | --- |
| `npm run setup` | Instalación asistida, esquema, usuario y build |
| `npm run db:init` | Crear esquema faltante; rechaza columnas incompatibles |
| `npm run doctor` | Verificar entorno, conexión, esquema, usuario y build |
| `npm run build` | Compilar frontend para servirlo desde el backend |
| `npm run docs:check` | Comprobar documentación y enlaces locales |
| `git diff --check` | Detectar errores de formato en cambios |

Pruebas focalizadas sin acceso productivo a DB ni transportes:

```sh
node --test --test-concurrency=1 backend/test/database-persistence.test.js backend/test/persistence-volume.test.js backend/test/storage-health.test.js
node --test --test-concurrency=1 backend/test/time-stop.test.js backend/test/position-management.test.js backend/test/intraday-management.test.js
npm --prefix frontend test -- test/time-stop.test.mjs test/position-management.test.mjs test/persistence-integrity.test.mjs
```

La integración `node backend/test-support/prepared-statements-integration.cjs` requiere
un `mysqld` de prueba (`TRADING_V3_TEST_MYSQLD`); crea una instancia temporal aislada.
No ejecutarla en una tarea que prohíba iniciar procesos. No es necesaria para arrancar el bot.
Los scripts `npm test` y `npm --prefix backend test` ejecutan suites amplias; seleccionar
archivos o grupos para verificaciones acotadas y revisar fallos antes de autorizar operación.

### Evidencia de validación y límites conocidos

Los tests unitarios sustituyen modelos, configuración y transportes; fallan ante acceso inesperado a DB/cuenta. La prueba de prepared statements usa un `mysqld` desechable con directorio temporal, puerto propio y skip-log-bin. La prueba UI usa Vite y navegador de prueba en puerto aleatorio, caché y perfil fuera del proyecto; no usa el backend productivo. El build se genera fuera de `frontend/dist`.

Validación registrada el **21 de octubre de 2026**, previa a esta consolidación documental. No se repitieron pruebas de carga ni se consultó producción para actualizar el documento.

Replay progresivo: tres procesos separados, 3 s medidos por tamaño, doce actualizaciones 5m por símbolo (4 Hz), 1m, cuatro aggTrades por actualización y profundidad a 2 Hz. Incluye generador, serialización y GC en el consumo. Se ejecutan MarketService, cola, indicadores y detectores reales, con red, SQL y ejecución financiera sustituidos. RANGE ejercita MR y otro contexto TREND ejercita TP/BO para **cada** símbolo; no se fuerza elegibilidad de estrategias fuera de sus contextos.

| Símbolos | Frescos | Evaluaciones en ventana | WS | CPU/núcleo | RSS MiB | Heap MiB | Event loop p95/p99 ms | Cola p99 ms |
|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 25 | 25 | 300 | 2 | 15,1% | 133,7 | 64,1 | 20,23 / 22,04 | 85,29 |
| 100 | 100 | 1200 | 3 | 69,2% | 181,3 | 105,0 | 21,79 / 33,36 | 229,15 |
| 192 | 192 | 2304 | 4 | 106,7% | 260,2 | 176,0 | 26,25 / 42,70 | 124,41 |

Además del calentamiento: MR 325/1300/2496 invocaciones, TP 25/100/192 y BO 25/100/192. Mensajes totales incluidos ACK y calentamiento: 2102/8405/16136. Sin saturación, errores ni observaciones perdidas en esta carga. Mayor espera de cola a 192: 477,97 ms, incluyendo calentamiento; p99 usa las últimas 2048 muestras. El ensayo de descubrimiento sin señales emitió cero consultas SQL mock por tick y cero journal calls; **no representa** un mercado con oportunidades activas y fills.

Resultado: cobertura funcional de 192 demostrada en replay; capacidad sostenida con Binance, MySQL real y muchas oportunidades **pendiente**. El consumo próximo a un núcleo requiere especial atención. No es una certificación de 15/24/48 h ni una medición de crecimiento de memoria prolongado. No se inició PAPER automáticamente.

Pruebas focalizadas: 61 casos backend pasan (universo compartido, admisión, TIME_STOP, persistencia y volumen), más 22 controles de shutdown, esquema, dependencias, dashboard y presentación. Siete pruebas frontend pasan, incluida UI Scanner: guardar ambos modos/distribuciones, reload y cinco anchos, además de TIME_STOP. Integración MySQL: 1000 variantes de valores usan dos formas SQL; ocho conexiones con caché 256 alcanzan 2048 statements, con 1757 cierres por evicción; rollback atómico y persistencia crítica tras reconectar pasan. No se alteraron límites del servidor vivo.

Comparación con el commit base `76857436c57ec90b9704761353e42a75e55af574` en checkout temporal: los mismos 12 fallos preexistentes entre 125 tests backend seleccionados (alpha 6, recuperación selectiva 1, persistencia de decisiones 1, recuperación LIVE 3, startup 1); los mismos cinco fallos preexistentes entre 52 tests de formato frontend. Esos grupos no están verdes y deben resolverse aparte de certificar despliegue. No se cambiaron reglas financieras para acomodar expectativas antiguas.

Comandos reproducibles de validación aislada, desde la raíz salvo indicación.
Usan recursos del equipo: elegir una ventana apropiada y no ejecutar carga durante
una medición que prohíba competir con el motor.

```powershell
node --test --test-reporter=spec backend/test/active-universe.test.js backend/test/watch-admission.test.js backend/test/time-stop.test.js backend/test/database-persistence.test.js backend/test/persistence-volume.test.js
node backend/test-support/active-universe-benchmark.cjs
# Desde frontend:
node --test test/scanner-settings.test.mjs
```

### Despliegue seguro y nueva medición PAPER

1. Verificar posiciones propias activas, entradas pendientes, protecciones y reconciliación con las vistas operativas existentes. Si necesitan gestión, mantener el proceso actual; esperar su resolución normal. No detener para instalar este cambio con posiciones pendientes.
2. Cuando esté plano y sin transiciones, detener de forma normal y confirmar checkpoints/cierre correcto. Descartar la medición anterior no autoriza a modificar posiciones ni contabilidad.
3. Desplegar backend y frontend juntos. No requiere migración, seeder, reset ni cambios MySQL. Generar el frontend definitivo sólo en esta ventana; el código fuente en disco aún no reemplazó el proceso actual ni su frontend servido.
4. Con motor STOPPED, revisar y guardar Scanner en el formulario existente. Las políticas antiguas sin campo adoptan ALL_ELIGIBLE; elegir TOP N explícitamente si se desea una primera comprobación limitada. Conservar todas las configuraciones financieras.
5. Mantener PAPER. Iniciar únicamente por acción del usuario una vez verificada la adopción y el estado seguro. No iniciar LIVE.
6. Validar progresivamente 25, 100 y todos los elegibles con la nueva ruta técnica. Esperar calentamiento, ACK, datos completos/frescos y evaluaciones para el objetivo real, incluidos contratos retenidos por posiciones. Verificar más de un reciclado, caída de un grupo y recuperación en entorno de validación, sin provocar fallos en el motor que proteja posiciones.
7. Antes de considerar habilitado el modo completo para una medición larga, medir CPU sostenida, cola/edad de señales, REST, SQL real por tabla y bytes enviados, latencias de aprobación/ejecución/BE y tamaños físicos con al menos dos muestras comparables. Si no alcanza, informar cobertura incompleta y usar TOP N; no declarar activos contratos sin evidencia.
8. Sólo después de esa validación, el usuario decide cuándo iniciar la nueva medición PAPER. No ejecutar purgas históricas ni recalcular fills/balances.

## 10. Estructura del proyecto

- `backend/src/`: API, configuración, modelos y servicios del motor.
- `backend/scripts/`: inicialización operativa del esquema.
- `backend/test/`, `backend/test-support/`: pruebas, fixtures y simulación aislada de fallos.
- `frontend/src/`: interfaz React; `frontend/test/` y `test-support/`: verificaciones de UI.
- `frontend/dist/`: build servido por el backend; generado y excluido de Git.
- `scripts/`: instalación, diagnóstico y validación documental.
- `shared/`: identidad compartida del producto.

El esquema está en modelos y `schema.js`, sin migraciones ni seeders separados.
`.env`, dependencias instaladas, logs y builds permanecen locales y fuera de Git.

### Mapa de servicios principales

| Área | Archivos de referencia |
| --- | --- |
| Motor, estados y coordinación | [engine.js](backend/src/services/engine.js), [database-lease.js](backend/src/services/database-lease.js) |
| Universo y seguimiento | [universe.js](backend/src/services/universe.js), [scanner.js](backend/src/services/scanner.js), [scanner-scope.js](backend/src/services/scanner-scope.js) |
| Mercado, conexiones y carga | [market.js](backend/src/services/market.js), [shared-streams.js](backend/src/services/shared-streams.js), [market-work.js](backend/src/services/market-work.js), [public-read-budget.js](backend/src/services/public-read-budget.js) |
| Contexto y detección | [features.js](backend/src/services/features.js), [feature-cache.js](backend/src/services/feature-cache.js), [regime.js](backend/src/services/regime.js), [strategies.js](backend/src/services/strategies.js), [alpha.js](backend/src/services/alpha.js) |
| Ciclo de oportunidades | [opportunity-lifecycle.js](backend/src/services/opportunity-lifecycle.js), [decision-observability.js](backend/src/services/decision-observability.js) |
| Score y riesgo | [scoring.js](backend/src/services/scoring.js), [portfolio.js](backend/src/services/portfolio.js), [policy-validation.js](backend/src/services/policy-validation.js) |
| Ejecución, salidas y recuperación | [execution.js](backend/src/services/execution.js), [exit.js](backend/src/services/exit.js), [paper-recovery.js](backend/src/services/paper-recovery.js), [stop-replacement.js](backend/src/services/stop-replacement.js), [paper-stop-replacement.js](backend/src/services/paper-stop-replacement.js) |
| Contabilidad e historial | [accounting.js](backend/src/services/accounting.js), [commissions.js](backend/src/services/commissions.js), [measurement.js](backend/src/services/measurement.js), [history.js](backend/src/services/history.js), [learning.js](backend/src/services/learning.js) |
| Persistencia y salud | [record-persistence.js](backend/src/services/record-persistence.js), [database-persistence-health.js](backend/src/services/database-persistence-health.js), [disposable-retention.js](backend/src/services/disposable-retention.js), [storage-health.js](backend/src/services/storage-health.js) |
| Métricas y avisos | [technical-observability.js](backend/src/services/technical-observability.js), [technical-metrics.js](backend/src/services/technical-metrics.js), [runtime-observability.js](backend/src/services/runtime-observability.js), [operational-notifications.js](backend/src/services/operational-notifications.js) |
| API, sesión y configuración | [server.js](backend/src/server.js), [session.js](backend/src/services/session.js), [policy.js](backend/src/services/policy.js), [policy-context.js](backend/src/services/policy-context.js) |

### Interfaz y API

| Vista | Uso |
| --- | --- |
| Centro de mando | Estado, capital, posiciones, gestión y controles START/PAUSE/STOP |
| Mercados | Universo, filtros, análisis, seguimiento y cobertura efectiva |
| Oportunidades | Episodios activos, ejecutados y no ejecutados; razones y validaciones |
| Historial | Operaciones cerradas, costos, resultados y evidencia de gestión |
| Configuración | Capital, riesgo, Scanner, estrategias y preferencias por entorno |
| Conexiones | Acceso Binance, Telegram y verificación de servicios |

La navegación se define en [navigation.js](frontend/src/navigation.js); el cliente
comparte sesión y contexto operativo mediante [trading-context.jsx](frontend/src/trading-context.jsx).
Los formularios utilizan [settings-schema.js](frontend/src/settings-schema.js) y
validaciones publicadas por el backend. La interfaz distingue datos obsoletos y
entornos; guardar configuración no inicia el motor.

Las rutas se implementan en [server.js](backend/src/server.js):

| Familia API | Responsabilidad y alcance |
| --- | --- |
| `/api/login`, `/api/session`, `/api/logout` | Sesión de usuario |
| `/api/config` | Lectura y guardado validado de la configuración existente |
| `/api/engine/start`, `/pause`, `/stop` | Acciones bajo el prefijo `/api/engine`; tienen efectos operativos |
| `/api/scanner`, `/api/scanner/refresh` | Proyección de mercados y actualización explícita mediante POST |
| `/api/decision-opportunities`, `/api/decisions` | Presentación de episodios y auditoría de decisiones |
| `/api/positions`, `/api/history`, `/api/portfolio` | Posiciones, historial y contexto financiero |
| `/api/binance`, `/api/telegram` | Administración y comprobaciones de conexiones |
| `/api/technical/observability` | Snapshot técnico autenticado de sólo lectura |

Las rutas de órdenes, cierres, resets y cambios de entorno son operaciones
controladas: no deben invocarse como sondeos de salud. **GET no garantiza ausencia
de efectos secundarios** en las proyecciones operativas heredadas; `/health` y las
rutas que reconstruyen contabilidad/riesgo no sustituyen el snapshot técnico puro.
Para una auditoría en caliente, usar la nueva ruta técnica y lecturas acotadas,
sin probar acciones financieras ni activar instrumentación invasiva.
