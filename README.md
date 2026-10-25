# Trading Bot V3

Bot para Binance USD-M Futures con ejecución PAPER y LIVE, interfaz React/Vite,
API Node.js/Express y persistencia Sequelize/MySQL. El scanner analiza mercados;
Active Watch mantiene datos frescos; las estrategias proponen señales y el motor
revalida Score, economía, liquidez, Risk y protección antes de admitir entradas.

Este README describe el código en disco. El proceso activo y sus políticas
persistidas pueden corresponder a otra versión. Ganancias PAPER o tests con mocks
no demuestran rentabilidad estadística ni certifican ejecución real.

## 1. Instalación y configuración

Requisitos: Node.js 20+, npm, MySQL con InnoDB/JSON y conectividad HTTPS/WSS.
Usar base y usuario dedicados. Para una instalación nueva:

```sh
npm run setup
```

El asistente instala dependencias, prepara `backend/.env`, inicializa el esquema,
crea el acceso web y compila el frontend. Modifica archivos y MySQL: no ejecutarlo
sobre una medición activa. Plantilla: [backend/.env.example](backend/.env.example).

| Variables | Función |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | MySQL; puerto predeterminado 3306 |
| `APP_MASTER_KEY`, `SESSION_SECRET` | Cifrado y sesiones; conservar las claves para recuperación |
| `PORT`, `FRONTEND_URL` | Backend 3003; origen de desarrollo `http://localhost:5174` |
| `LIVE_AUTONOMOUS_ENABLED` | `false` bloquea nuevas entradas LIVE, conserva defensa propia existente |
| `MARKET_WS_STALE_MS`, `MARKET_WS_RECYCLE_MS` | Frescura 60000 ms; reciclado 10800000 ms |
| `POSITION_RECONCILIATION_MS`, `ORDER_ACTIVE_POLL_MS` | Reconciliación 30000 ms; seguimiento 1000 ms |
| `MYSQL_STORAGE_PATH` | Volumen local de datos para control de espacio; vacío usa el del backend |
| `DEBUG`, `DISABLE_NOTIFICATIONS` | Detalle de logs; `true` deshabilita envíos Telegram |

No versionar secretos ni cambiar `APP_MASTER_KEY` después de cifrar credenciales.
Binance/Telegram se configuran desde Conexiones. Capital, perfil y parámetros se
guardan en MySQL; no se sustituyen editando variables de entorno.

## 2. Arranque y detención

```sh
npm start
```

Sirve API y `frontend/dist` en `http://localhost:3003`. Una instalación nueva
comienza PAPER/STOPPED con capital autorizado cero. START verifica configuración,
ownership y condiciones operativas. PAUSE y STOP bloquean entradas y conservan
la gestión de exposición existente; STOP no cierra todas las posiciones.
Terminar el proceso sí interrumpe su gestión.

Desarrollo, en terminales separadas:

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Vite usa 5174 y proxy al backend. `backend dev` reinicia al editar; no usarlo para
una medición congelada. `npm run build` sustituye el frontend servido: reservarlo
para mantenimiento autorizado. Para validar sin sustituirlo usar `build:validate`.

## 3. Estrategias

PAPER y LIVE comparten detectores, confirmación, Score, objetivos, stops,
revalidación y algoritmos de Risk/sizing. Contexto 1h/4h, estructura 15m, señal 5m.

| Estrategia | Score | Parcial | Techo inicial | TIME_STOP |
| --- | ---: | --- | ---: | ---: |
| Trend Pullback | 70 | 25% a 0,75 R | 2,5 R | 180 min |
| Mean Reversion | 68 | 10% a 0,60 R | 2,5 R | 60 min |
| Breakout | 70 | 25% a 1 R | 3 R | 120 min |

Mínimo común de ratio neto: **1,20**. Son valores de fábrica; la política efectiva
seleccionada y su fingerprint identifican cada medición. No completar históricos
con defaults actuales.

**Pullback:** tendencia superior EMA20/50, retroceso observado significativo,
estructura preservada y recuperación de precio/momentum/participación. Profundidad
mínima max(0,5 ATR5m; 0,2 ATR15m; 8 ticks; 2 spreads); recuperación mínima
max(0,25 ATR5m; 20% de profundidad; 3 ticks; spread). La vía clásica usa EMA20,
RSI 48/52 y ROC. La vía local exige rebote, retest y reclaim observados en orden
dentro de la misma vela 5m, RSI/ROC mejorando respecto del retest y contexto intacto.
Evita condiciones clásicas redundantes; nunca reconstruye continuidad perdida
durante un reinicio. Un pivote de retest confirmado puede aportar invalidación
con buffer max(0,45 ATR5m; 2 ticks; spread) y distancia contra ruido; de lo contrario
conserva el extremo original. No deriva stops de un R:R deseado.

La primera recuperación sin economía suficiente permanece como candidato de
diagnóstico: no congela un episodio ni impide observar un retest posterior.
Sólo un plan con ratio neto preliminar ≥1,20 crea una oportunidad; luego repite
Score, economía con cantidad definitiva, Risk y preflight. El plazo comienza en
el primer retroceso significativo y los reintentos no lo renuevan. Se registran
profundidad, recuperación consumida, recorrido, stop y ratio de cada evaluación.

El objetivo de retorno sólo se sustituye por continuación corroborada cuando hay
evidencia independiente y recorrido admisible, sin saltar obstáculos reales.
La viabilidad de esta estrategia sigue siendo experimental: generar oportunidades
no demuestra ventaja estadística. El replay de observaciones históricas escasas
no reconstruye movimientos intrabar faltantes ni demuestra operaciones futuras.

**Mean Reversion:** RANGE, cruce nuevo RSI14 de 5m hacia 25/75, extremo, trail y
recuperación causal configurados, vencimiento/reset/cooldown. No fuerza señales
si falta la secuencia o se agota el recorrido del rango.

**Breakout:** rango de las 20 velas anteriores de 15m, compresión, ruptura a favor
del contexto, volumen y expansión mínima **1,05**. Limita extensión de entrada.
Identidad por símbolo/dirección/anclajes normalizados al tick y cohorte: cambiar
UUID, reloj de ventana o liberar candidato no crea estructura ni renueva TTL.
Anclajes nuevos y conocimiento posterior permiten otro episodio; terminales
persistidos evitan duplicados A → B → A. Detección y revalidación comparten reglas.

## 4. Gestión de posiciones

Entrada confirmada instala SL y TP; parcial confirmado habilita BE. No basta el
envío de una orden. Los tamaños parciales respetan lotes y remanente mínimo.
TIME_STOP cuenta desde el fill original y sobrevive a parcial/reinicio; si está
habilitado, cierra el remanente al límite configurado. Una posición conserva su
snapshot: cambios posteriores de configuración no reinterpretan sus salidas.

El stop usa **MARK_PRICE**. El mark dispara; el precio de contrato/fill determina
la ejecución y puede diferir. PAPER necesita observación mark y referencia de
contrato fresca; no inventa fills durante desconexiones. BE incluye el buffer de
costos modelado; gaps, funding y ejecución real pueden producir pérdida neta.

## 5. Riesgo y margen

| Perfil | Techo por operación |
| --- | ---: |
| Conservador | 0,25% |
| Moderado | 0,50% |
| Agresivo | 1,00% |
| CUSTOM | Configuración validada del usuario |

No existe techo fijo PAPER de 0,5%. El porcentaje es un máximo: calidad/Score,
volatilidad, correlación, historial, drawdown y liquidez pueden reducir lo pedido.
Se conservan límites agregados, dirección, estrategia, símbolo, correlación,
pérdidas y drawdown, además de capital, margen, liquidación y filtros del exchange.

Riesgo geométrico = cantidad × distancia entrada-stop. Nocional = cantidad ×
precio; margen = nocional/apalancamiento. Son magnitudes diferentes. El asignador
elige apalancamiento entero admisible y reserva costos operativos; no aumenta
apalancamiento para suplir profundidad. La cuantización por lote tiene una causa
distinta de capital insuficiente y no puede hacer crecer la cantidad autorizada.
Los pasos decimales `.001`, `0.001` y `1e-3` representan el mismo lote; el parser
exacto rechaza fracciones de lote sin recurrir a tolerancias de punto flotante.

La profundidad pública de **20 niveles** usa asks para LONG y bids para SHORT,
datos frescos, spread, banda de slippage y participación máxima **10%**. La suma
visible es Σ(precio × cantidad), no volumen diario. El VWAP del tamaño definitivo
y la participación limitan cantidad. Más niveles fuera de la banda no aportan
capacidad ejecutable. No se presume profundidad histórica que no fue conservada.

El riesgo ejecutable debe alcanzar **15% del solicitado tras multiplicadores**,
además de mínimos de cantidad/nocional, margen, liquidez y economía final. Superar
15% no garantiza ejecución. No se elevan límites para forzar operaciones.
Faltan datos vigentes de spread, volumen o funding: se bloquean nuevas entradas;
el modelo conservador de costos para exposición existente permanece disponible.

R:R geométrico = recorrido objetivo/distancia stop. El ratio neto de admisión
compara ganancia ponderada de parciales/objetivo después de costos con pérdida
neta al stop; su mínimo es 1,20. Resultado realizado en R usa el riesgo inicial
de la operación. No intercambiar estos denominadores. Comisiones, funding,
slippage adverso, redondeos y costos de salida se incluyen según datos efectivos
o reservas conservadoras. PAPER no garantiza fills equivalentes en LIVE.

## 6. Scanner

El scanner rota contratos elegibles; Active Watch mantiene el conjunto estratégico
y las posiciones conservan sus streams de protección. Revisar cobertura fresca,
timestamps por timeframe y reconexiones durante toda la ventana. Transporte abierto
no prueba datos frescos. Una falta de contexto REST invalida ese análisis; no
autoriza completar velas ni usar información futura.

Oportunidades conserva episodios, snapshots y evolución; llamadas repetidas al
detector y NO_SETUP no equivalen a oportunidades ejecutables. Tabla y modal usan
motivo terminal compartido. El detalle prioriza los precios de la evaluación que
rechazó la entrada; referencias originales quedan separadas. Si no hay evidencia,
muestra No disponible. No mezcla ratio inicial con fill posterior ni riesgo
preliminar aprobado con rechazo final. Sizing sólo aparece cuando existe.
La evidencia terminal se congela por valor antes de persistirse: posteriores
cambios en objetos de Score/economía no reinterpretan el motivo histórico.

## 7. PAPER, LIVE y recuperación

STOP → guardar perfil → PLAY conserva la validación de revisión, contrato y Risk.
STOP bloquea entradas de inmediato y conserva la transición hasta que terminen
los trabajos previos; el scanner cancela su publicación pendiente antes de que
SAVE/PLAY puedan reutilizar el contexto anterior. Las posiciones siguen gestionadas.
La reconstrucción REST puede cargar primero 15m/1h/4h: los callbacks de mercado
y las consultas de indicadores esperan el historial 5m antes de consumirlo.
Ese contexto parcial no acredita frescura ni autoriza entradas. Un fallo esperado
o capturado durante START se informa sin cerrar HTTP y conserva el estado seguro;
las excepciones globales inesperadas mantienen su cierre seguro y stack durable
en `backend/logs/process-incidents.jsonl`.

Las lecturas REST reintentan como máximo tres veces los timeouts `ETIMEDOUT`
y `ECONNABORTED` de Axios, con esperas de 400/800 ms y límite de 12 s por intento.
Un fallo público del scanner se clasifica `PUBLIC_REST_UNAVAILABLE`, bloquea
entradas tras agotar intentos y exige un escaneo exitoso posterior al incidente.
La recuperación automática conserva la autorización de la sesión y verifica
ownership, persistencia, cobertura, configuración, contabilidad y protecciones;
LIVE además exige conciliación y preflight vigentes. Risk mantiene sus bloqueos.
Un STOP explícito, reinicio del proceso o incidente que exige intervención no
autoriza RUNNING automáticamente. Los errores públicos no acreditan un problema
de permisos privados. La causa sanitizada conserva método, intentos y estado HTTP
sin credenciales ni URL firmada. Esta política no reintenta órdenes a ciegas.

PAPER simula ejecución/contabilidad; LIVE usa estado, fills y costos reales y
protecciones adicionales de Binance. Las mismas reglas no aseguran el mismo
resultado. Deshabilitar entradas LIVE no deshabilita defensa propia autorizada.

**Reemplazo obligatorio de SL:** identificar stop propio → cancelar → confirmar
cancelación real → crear nuevo → confirmar identidad, estado y cobertura.
Nunca instalar primero otro SL ni cancelar órdenes ajenas.

La saga persistida conserva posición, cantidad, IDs viejo/nuevo/cierre y fases
`PREPARED`, `OLD_STOP_CANCEL_PENDING`, `OLD_STOP_CANCELLED`, `NEW_STOP_SUBMITTING`,
`NEW_STOP_CONFIRMED`, recuperación/cierre de emergencia y `MANUAL_REVIEW_REQUIRED`.
`protectionKnowledge` distingue confirmado, ausente y desconocido. Se mide desde
cancelación confirmada hasta nueva protección confirmada; no hay garantía de
tiempo máximo ante caída externa. La confirmación de SL deja reconciliación
pendiente del resto de protecciones y contabilidad antes de `OPEN_PROTECTED`.

Cada mutación tiene identidad e intent durable antes del POST. Timeout/UNKNOWN
exige consultar el ID original, órdenes y fills antes de otra acción; un lookup
negativo aislado no demuestra ausencia. Sólo rechazo definitivo permite reparar
con intentos controlados. Un cierre de emergencia MARKET reduce-only tiene ID
persistido; ACK y fill parcial no prueban exposición cero. Sólo después de
reconciliar flat se limpian protectores sobrantes propios. Contabilidad incompleta
con cuenta flat queda `EXCHANGE_FLAT_ACCOUNTING_PENDING`, sin inventar fills.

La pausa interna de entradas se separa de los límites reales de Binance. HTTP 429
respeta alcance, `Retry-After`, backoff y presupuesto; 418/IP/cuenta puede impedir
también defensa. No hay bypass de restricciones remotas. Un límite de órdenes
puede permitir consultas/cancelación; no se extrapola a cualquier 429 la excepción
reduce-only de sobrecarga `-1008`. La resolución limita consultas a tres intentos
en 3 s y no reintenta POST a ciegas. El transporte conserva HTTP/headers que el SDK
puede perder. Referencia: [Binance General Info](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/general-info).

Fallo de MySQL/lease detiene la siguiente mutación. Tras crash, recuperar fase
durable y reconciliar exchange antes de decidir. Si no puede consultar/proteger/
cerrar: estado crítico persistido, entradas bloqueadas y alerta urgente. Verificar
por canal independiente posición, órdenes y fills; resolver según autorización
operativa y reconciliar. No reiniciar para borrar un incidente ni repetir cierres
desconocidos. `reconcileLive({safetyActions:false})` permanece de sólo lectura.

## 8. MySQL y almacenamiento

`npm run db:init` aplica el esquema mediante `services/schema`; requiere respaldo
y ventana autorizada. No ejecutar setup, migraciones ni pruebas contra la base
activa durante una medición. Conservar respaldos, claves y snapshots necesarios.

Las políticas nuevas instalan contrato compartido; guardado/restauración/cambio
de modo/START/preflight verifican paridad y revisión. Divergencias antiguas bloquean
activación: las lecturas no sobrescriben LIVE. Snapshots históricos son inmutables.
Precios de pivotes usan representación canónica compatible con `DECIMAL(30,12)`
y tick, conservando evidencia causal. El margen de redondeo de un cálculo derivado
no permite aceptar otro pivote ni estrechar stops existentes.

Mantenimiento, únicamente autorizado, sin posiciones ni órdenes pendientes propias
de ambos modos y con STOPPED:

1. Preservar cohorte, evidencia y respaldo; revisar diff, tests y configuración.
2. Sustituir proceso/compilar frontend; mantener LIVE deshabilitado.
3. Consultar `GET /api/config/shared-strategies-preview` autenticado. Revisar diffs,
   `mode`, `revision`, `sourceFingerprint` y `reviewFingerprint`. Si el contrato de
   entrada es antiguo, actualizarlo explícitamente en STOPPED antes del preview.
4. Aplicar sólo el preview revisado mediante `PUT /api/config`,
   `syncSharedStrategies:true`, `confirmation:"SYNC SHARED STRATEGIES"` y los cuatro
   campos exactos. Header habitual: `X-Requested-With: TradingBotV3`. Comprueba
   lease/revisión/huellas bajo transacción; no resetea capital ni históricos.
5. Verificar PID, versión cargada, fingerprint efectivo, PAPER y perfil. Nueva
   generación únicamente autorizada; registrar inicio exacto y política congelada.

## 9. Comandos de mantenimiento y verificación

```sh
npm run test:live-safety
npm --prefix backend test
npm --prefix frontend test
npm --prefix frontend run lint
npm --prefix frontend run build:validate
npm run docs:check
```

`test:live-safety` es una selección explícita, no reemplaza la suite global.
Transportes simulados, modelos aislados y credenciales ficticias validan 429/418,
UNKNOWN, fill parcial, crash, persistencia y propiedad. Los antiguos certificados
1m/ventanas sintéticas fueron sustituidos en `entry-window`, `parity`,
`intraday-management`, `intraday-net-outcome` y `structural-objectives` por entradas
causales, ecuaciones independientes, escenarios negativos y despacho real aislado.
No se relajan estrategias para satisfacer contratos retirados. Deuda global que
permanezca fallida debe inventariarse; no equivale a validación completada.

Contratos retirados en las suites históricas y garantías actuales equivalentes:

| Retirado para nuevas entradas | Garantía vigente comprobada |
| --- | --- |
| Certificado/corrección de 1m, constructor LOCAL_SCALP | Secuencia observada 5m, contexto, profundidad, ruido y evidencia causal |
| RSI de microestructura 42/58 | Cruce nuevo 25/75, trail configurado, RANGE e invalidación |
| Salida completa a 2 R y gracia de continuación | Parcial configurado, BE tras reducción confirmada y TIME_STOP estricto |
| Restaurar una autorización antigua como señal nueva | Snapshot histórico inmutable; adopción explícita y revalidación actual |

Las pruebas mantienen los casos de transporte, contabilidad y recuperación
histórica pertinentes. `backend/test-support/pullback-replay.cjs snapshot.json.gz`
compara el bloqueo anterior y la elegibilidad nueva sin acceder a cuentas ni DB;
utiliza exclusivamente observaciones conservadas, sin interpolar precios o fills.

Browser tests necesitan Chrome/Chromium/Edge; `build:validate` escribe en
`.tmp/frontend-build`. No sustituye `frontend/dist`. Backend CommonJS se verifica
con `node --check`; las integraciones cubren ciclo PAPER, API y recuperación LIVE
simulada, sin conectividad privada real. `npm run doctor` consulta infraestructura
y `setup`/`db:init` escriben: no usarlos como consultas inocuas.

Logs con rotación: `backend/logs/backend.jsonl`; Telegram usa outbox según su
configuración. `/health` lee resumen en memoria y
`/api/technical/observability` es consulta técnica autenticada. `/api/overview` y
`/health?detail=1` pueden reconciliar/persistir; no son endpoints de auditoría pura.

Antes de LIVE: resolver garantías críticas y deuda pertinente de Risk, ejecución,
protección y recuperación; nueva PAPER de 12–24 h sin cambios; reconciliación privada,
permisos mínimos, filtros/costos efectivos, alertas y recuperación verificables.
No hay GO con exposición desconocida, SL no confirmado o recuperación sin validar.
Un piloto requiere autorización posterior, límites adicionales de exposición,
supervisión y protocolo de salida. Su éxito operativo no prueba ventaja estadística.
Antes del piloto faltan comprobar con autorización permisos y conectividad privada,
modo de cuenta/margen, filtros y comisiones efectivos, conciliación de órdenes y
alertas independientes. Los mocks no certifican estas condiciones de Binance.

## 10. Estructura del proyecto

| Ruta | Responsabilidad |
| --- | --- |
| `backend/src` | API, modelos y servicios de motor/mercado/ejecución |
| `backend/scripts` | Inicialización de esquema y validación crítica |
| `backend/test`, `backend/test-support` | Garantías y fixtures causales/históricos mínimos |
| `frontend/src`, `frontend/test` | Interfaz y pruebas de presentación/navegador |
| `shared` | Contratos compartidos con la interfaz |
| `scripts` | Instalación, diagnóstico y documentación |

Conservar fuentes, fixtures, recuperación, despliegue y pruebas válidas. Builds,
logs, capturas y resultados regenerables no se versionan. No limpiar archivos
servidos, logs abiertos ni evidencia indispensable durante una sesión activa.
