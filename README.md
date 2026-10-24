# Trading Bot V3

Bot para Binance USD-M Futures con interfaz React/Vite, backend Node.js/Express
y persistencia Sequelize/MySQL. Usa REST y WebSockets para detectar oportunidades,
evaluar Score y Risk, ejecutar entradas y gestionar posiciones en PAPER o LIVE.

Este documento describe el código en disco. Los valores de fábrica indicados no
sustituyen la configuración guardada ni acreditan la versión del proceso activo.

## 1. Instalación y configuración

Requisitos: Node.js 20+, npm, MySQL con InnoDB y soporte JSON, y acceso HTTPS/WSS
a Binance. Usar una base y un usuario MySQL dedicados al bot.

Desde la raíz, para una instalación nueva:

```sh
npm run setup
```

El asistente instala dependencias, prepara `backend/.env`, configura MySQL,
inicializa el esquema, crea el usuario de acceso y compila el frontend.
La plantilla es [backend/.env.example](backend/.env.example).

| Variables | Uso y valores predeterminados |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conexión MySQL; puerto 3306 |
| `APP_MASTER_KEY`, `SESSION_SECRET` | Cifrado y sesión; setup prepara las claves |
| `PORT`, `FRONTEND_URL` | HTTP 3003; origen permitido `http://localhost:5174` |
| `LIVE_AUTONOMOUS_ENABLED` | Sólo `true` permite nuevas entradas LIVE; deshabilitarlo conserva la defensa de exposición LIVE propia existente |
| `MARKET_WS_STALE_MS`, `MARKET_WS_RECYCLE_MS` | Frescura 60000 ms; reciclado 10800000 ms |
| `POSITION_RECONCILIATION_MS`, `ORDER_ACTIVE_POLL_MS` | Reconciliación 30000 ms; seguimiento de órdenes 1000 ms |
| `DEBUG`, `DISABLE_NOTIFICATIONS` | `DEBUG=1` muestra detalle; `DISABLE_NOTIFICATIONS=true` deshabilita envíos Telegram |

No versionar `.env` ni credenciales. Conservar `APP_MASTER_KEY` para poder descifrar
las credenciales guardadas. Binance y Telegram se configuran desde Conexiones;
los parámetros operativos viven en la configuración persistida por entorno.

## 2. Arranque y detención

Con el frontend compilado, iniciar desde la raíz:

```sh
npm start
```

El backend sirve API y `frontend/dist` en `http://localhost:3003` por defecto.
Una instalación nueva comienza en PAPER/STOPPED y con capital autorizado cero.
START en la web autoriza el motor tras sus comprobaciones. PAUSE y STOP bloquean
entradas y mantienen la gestión de posiciones; cerrar el proceso la interrumpe.

Para desarrollo, ejecutar en dos terminales:

```sh
npm --prefix backend run dev
npm --prefix frontend run dev
```

Vite usa 5174 y redirige `/api` y `/health` al backend 3003. El backend `dev`
se reinicia al editar archivos. `npm run build` compila producción y reemplaza
`frontend/dist`; ejecutarlo durante una ventana de mantenimiento adecuada.

## 3. Estrategias

El contexto usa 1h/4h, la estructura 15m y la señal 5m:

- **Trend Pullback:** tendencia EMA20/50 alineada, retroceso significativo observado
  y recuperación vigente de precio, momentum, RSI y participación en 5m,
  con estructura 15m coherente. Evalúa primero el retorno al extremo previo;
  sólo si no ofrece economía suficiente considera la referencia corroborada
  independiente más cercana de 15m/1h/4h, sin saltar obstáculos de 5m/15m/1h/4h.
  Es una única estrategia y configuración, sin selector de modelos.
- **Mean Reversion:** régimen RANGE, cruce nuevo de RSI14 de 5m hacia un extremo
  y recuperación posterior, con vencimiento y cooldown del candidato.
- **Breakout:** ruptura del rango de las 20 velas anteriores de 15m a favor de
  tendencia, con compresión, volumen y expansión, limitando la extensión de entrada.

La confirmación exige condiciones actuales observadas y datos frescos. El retroceso
mínimo es max(0,5 ATR5m; 0,2 ATR15m; 8 ticks; 2 spreads). La recuperación mínima
es max(0,25 ATR5m; 20% del retroceso; 3 ticks; un spread), observada después del
extremo. No se infieren señales durante reinicios ni se exige esperar un cierre.
El volumen se divide por max(fracción de vela transcurrida; 0,20). El Score
pondera contexto, setup, estructura, momentum, volumen, liquidez, volatilidad,
beneficio neto frente al riesgo, spread, funding, correlación y ajuste histórico.
Los mínimos de fábrica son **70 Trend Pullback, 68 Mean Reversion y 70 Breakout**,
comunes a PAPER y LIVE. Antes de enviar una orden se vuelven
a comprobar vigencia, costos, profundidad ejecutable, exposición y Risk.

En **ambos modos**, Trend Pullback también puede confirmar mediante el patrón local
ya observado: rebote posterior al extremo, retest que preserva la estructura y
reclaim del rebote por encima del ruido. RSI y ROC deben mejorar respecto del
retest, con EMA20/50 y pendiente local alineadas y contexto superior intacto.
Ese camino no vuelve a exigir precio al otro lado de EMA20 ni RSI absoluto
48/52 propios de la confirmación clásica. El retest local exige una separación
de al menos max(2 × ruido; 0,125 ATR5m observado), sin vincular su amplitud al
20% del retroceso completo. El rebote inicial conserva la recuperación mínima
del retroceso. Todas las observaciones pertenecen a la misma
vela 5m, con timestamps crecientes; no se reconstruyen de OHLC ni de velas futuras.
Al recuperar un episodio tras reinicio se conserva identidad/TTL/geometría,
pero no se presume continuidad local durante la interrupción: necesita las
condiciones clásicas vigentes. El mismo detector, Score y revalidación se usan
en PAPER y LIVE. No se reconstruyen rebotes/retests durante la interrupción.

Un retest recuperado puede aportar un HL/LH correctivo para el stop. Se conserva
buffer max(0,45 ATR5m; 2 ticks; spread) y distancia total mínima de buffer más
max(0,25 ATR5m; 3 ticks; spread). Si no tiene esa holgura, se mantiene el stop
del extremo original. Se congela la referencia con su prueba y timestamp;
cuantización, ruido actual y ruptura de la estructura vuelven a comprobarse.
El stop nunca se calcula desde un R:R deseado. El techo de target parte del
stop estructural elegido en detección; no se mueve después para rescatar economía.
Objetivos de retorno/continuación y obstáculos conservan sus reglas.

Breakout identifica cada episodio por símbolo, dirección y anclajes de precio
del rango cerrado, normalizados al tick. Cambiar UUID, contexto, reloj de la
ventana o liberar el candidato pendiente no crea otra estructura ni otro TTL.
El estado terminal se conserva y se consulta al recuperar; también bloquea
secuencias antiguas A → B → A. Un rango diferente debe aportar anclajes nuevos
y una fecha de conocimiento posterior al nacimiento del episodio anterior.
La identidad queda limitada al contexto de medición persistido; no reescribe
ni elimina duplicados históricos. Persisten el bloqueo por símbolo, la clave
única de episodio y el máximo de posiciones.

## 4. Gestión de posiciones

La apertura requiere ejecución confirmada y protección; cada posición conserva
su configuración de entrada. El SL nace de la invalidación de la señal.
**R** representa la distancia entre la entrada efectiva y el SL inicial.

| Estrategia | Parcial común PAPER/LIVE | Techo inicial TP / remanente | TIME_STOP |
| --- | --- | --- | --- |
| Trend Pullback | +0,75 R / 25% | 2,50 R / 75% | 180 minutos |
| Mean Reversion | +0,60 R / 10% | 2,50 R / 90% | 60 minutos |
| Breakout | +1 R / 25% | 3 R / 75% | 120 minutos |

Los techos de R no fabrican objetivos. Trend Pullback congela el extremo previo
o una referencia de continuación conocida antes del retroceso; en continuación,
parcial y protección deben ser posibles antes de cruzar el extremo previo.
El borde opuesto del rango o la proyección de su amplitud limitan los otros
targets. El techo inicial se calcula en la detección desde su entrada de referencia
y stop estructural original: `entrada ± targetR × abs(entrada − stop)`.
El objetivo queda congelado; revalidación, cuantización y fill pueden cambiar
el R:R calculado después desde el fill. Por eso un techo inicial de 3 R no
significa que todo R:R posterior deba ser ≤3. Ningún target se extiende al fill
ni renueva el TTL por buscar otra referencia.
El mínimo neto de fábrica, **1,20 en ambos modos**, es global para las tres
estrategias y compara ganancia neta del recorrido favorable
(parcial más remanente) con pérdida neta al SL, incluyendo costos. Es admisión, no
una estimación de expectativa: BE, TIME_STOP y gaps pueden producir otros resultados.
Los perfiles y umbrales causales nuevos requieren validación PAPER prospectiva.
Las políticas anteriores bloquean nuevas entradas hasta su adopción explícita
en mantenimiento; sus posiciones conservan los snapshots.
BE está habilitado de fábrica:
mejora el stop tras confirmar el parcial, respetando costos, tick y precio válido.
TIME_STOP está activado de fábrica y puede desactivarse; su reloj parte del fill
inicial y no se reinicia con parciales o reinicios. Reemplazar SL exige cancelar
y confirmar el anterior, crear el nuevo y confirmar la protección.

El detalle de oportunidad separa tres magnitudes:

- **R:R geométrico:** distancia direccional al TP / distancia al SL inicial,
  desde la referencia vigente o desde el fill si hubo ejecución vinculada.
- **Ratio neto de admisión:** ganancia neta ponderada del parcial y remanente /
  pérdida estimada al SL de la cantidad completa. Incluye comisiones de entrada
  y salida, reserva por salida y funding a débito cuando existe evidencia de su
  calendario; el slippage de entrada ya está en el fill proyectado y no se resta
  otra vez. Usa cantidad final y redondeo de lotes cuando están disponibles.
- **Mínimo neto requerido:** criterio guardado de esa evaluación histórica;
  sólo se compara con el ratio neto. Se indica economía aprobada/rechazada,
  etapa, momento y fuente. Ejecutadas usan `thesis.finalAdmission`; rechazadas,
  su evidencia terminal o última evaluación económica completa anterior al cierre.

Si el rechazo conserva una evaluación terminal, los precios principales del modal
son su entrada estimada, stop y objetivo; el R:R geométrico se presenta desde esos
mismos precios y con ese timestamp. Los niveles y R:R de detección quedan en
«Precios de referencia y evaluación». Una evaluación anterior no sustituye la
causa terminal. Tabla y modal comparten `opportunityOutcome`: motivo corto en
filas, explicación en el modal; errores de ejecución/protección conservan su
carácter técnico. No se reescriben códigos ni eventos para cambiar los textos.

Ejemplo congelado NEARUSDT #124: detección 4,615 / stop 4,628759689446 /
target 4,598 → **1,235493 R**; evaluación del descarte con referencia 4,612,
entrada estimada **4,610577877263155**, mismos SL/TP → **0,691783478 R**.
La evaluación es del 24/10/2026 **06:14:12,574 UTC** y no alcanza el parcial
0,75 R. El 1,24 original sigue accesible como histórico; no es el R del rechazo.
Sin precios históricos suficientes se muestra «No disponible».

Un target atravesado o anterior al parcial obligatorio no produce un ratio neto
válido: se muestra el motivo. Sin evidencia histórica suficiente se muestra
«No disponible», sin usar el umbral actual ni el componente económico del Score
censurado a cero. En posiciones se distingue R:R de referencia previo al fill
del R:R geométrico desde fill. El **R realizado** es PnL neto / riesgo inicial
monetario; usa fills y costos efectivamente registrados, no reservas proyectadas.
Ejemplo histórico OPUSDT: geometría desde fill **3,259909**, admisión neta
**1,820912** frente a **1,20**, resultado neto realizado **2,487686 R**.

Las posiciones se gestionan con mark price incluso fuera del Active Watch.
La interfaz permite supervisarlas y solicitar cierres manuales.

## 5. Riesgo y margen

La cantidad nace del riesgo autorizado y la distancia al SL, con los ajustes
existentes de Score, volatilidad, correlación, drawdown, historial y liquidez.
Se limita por profundidad ejecutable y filtros Binance.

El mínimo experimental de riesgo efectivo es **15% del riesgo solicitado**, común
a los dos modos. Se comprueba antes/después de profundidad, cuantización, reservas
de costos y validación final. Los porcentajes de perfil son techos; esta fracción
no obliga a utilizarlos completos. La capacidad usa como máximo 10% de la cantidad
visible en 20 niveles públicos dentro del deslizamiento máximo (hasta 0,12% y el
límite de spread configurado). No se aumenta participación ni leverage para pasar
la nueva fracción. Economía se recalcula sobre la cantidad definitiva, respetando
parcial/remanente, filtros Binance, exposición, margen y seguridad de liquidación.

Comprobación aritmética histórica: KMNO #4, 2,60186/28,90 = 9,00298%, sigue fuera;
KMNO #7, 6,79024731/35,30 = 19,23583%, y LA #63, 14,84277062/32,04 = 46,32575%,
superarían únicamente esta barrera del 15%. No prueba que habrían ejecutado:
faltan los siguientes controles contemporáneos y su autorización final.

La [gestión automática de margen](backend/src/services/automatic-margin.js) está
implementada en sizing, admisión y validación del fill. No aplica reservas
porcentuales ni objetivos manuales de margen por posición. Considera capital
libre real, margen usado, disponibilidad de cuenta y costos técnicos de la entrada
y posiciones abiertas: comisiones, slippage y funding conocido a débito.

Elige el menor apalancamiento entero permitido que financie la cantidad autorizada.
Si no alcanza, reduce o rechaza la entrada conservando el mínimo de riesgo efectivo.
No aumenta el nocional para consumir saldo. Los parámetros antiguos se ignoran al
normalizar la política; los snapshots históricos se conservan.

Permanecen los límites por operación, agregado, dirección, estrategia, símbolo y
correlación; máximo de posiciones, pérdidas diarias/semanales, drawdown,
apalancamiento y seguridad de liquidación. Los perfiles y valores efectivos están
en Configuraciones. La reinversión sigue su configuración y ganancias realizadas
confirmadas; el saldo de cuenta no amplía por sí solo el capital autorizado.

| Perfil | Riesgo máximo por operación | Riesgo abierto total | Direccional / estrategia / correlación | Símbolo | Pérdida diaria / semanal / drawdown | Posiciones / leverage máximo |
| --- | --- | --- | --- | --- | --- | --- |
| Conservador | 0,25% | 0,75% | 0,50% / 0,50% / 0,50% | 0,25% | 1% / 2% / 5% | 2 / 2x |
| Moderado | 0,50% | 1,50% | 1,10% / 0,90% / 0,90% | 0,50% | 2% / 4% / 8% | 3 / 3x |
| Agresivo | 1,00% | 3,00% | 2,20% / 1,80% / 1,80% | 1,00% | 3% / 6% / 12% | 4 / 5x |
| CUSTOM | Valores autorizados por el usuario | Configurado | Configurado | ≤ riesgo por operación | Configurado | Configurado |

No existe un techo adicional PAPER de 0,5% que anule Agresivo. Seleccionar un
perfil no obliga a usar su riesgo máximo: permanecen los multiplicadores y los
presupuestos efectivos. Restaurar defaults conserva capital autorizado y todos
los campos del perfil seleccionado, incluido CUSTOM; cambiar el perfil sigue
siendo una elección explícita. No se aumenta el perfil ni la exposición al
actualizar Estrategias.

## 6. Scanner

Filtra perpetuos compatibles por estado, moneda, datos válidos, volumen, spread,
funding y listas permitidas/excluidas. Analiza los elegibles disponibles bajo el
presupuesto REST y forma el ranking del Active Watch. La rotación combina ranking,
permanencia, promociones y cobertura de contextos RANGE. La permanencia mínima
protege a los contratos todavía elegibles; el ranking asigna las vacantes y rota
los residentes cuyo plazo ya venció. Bajar la capacidad puede retirar residentes.

| Control de Scanner | Valor de fábrica |
| --- | --- |
| Candidatos analizados (`topN`) | 250 |
| Contratos en seguimiento (`watchN`) | 30; configurable de 1 a 50 |
| Intervalo (`scanMinutes`) | 3 minutos |
| Permanencia (`watchMinResidenceMinutes`) | 10 minutos |
| Vigencia de señales (`opportunityTtlMinutes`) | 5 minutos |

TOP N y Todos los elegibles respetan la capacidad configurada y el máximo
estratégico de 50. Analizar 250 candidatos no mantiene 250 WebSockets.
Los controles están en Configuraciones → Scanner; Mercados muestra contratos
activos, frescura y conexiones físicas abiertas.

Cada contrato tiene un WebSocket propio de mercado para velas 5m/1m, heartbeat,
backoff y recuperación independiente, sin redistribución de grupos. La protección
usa conexiones mark independientes con prioridad, también fuera del Watch;
el límite estratégico de 50 no elimina esa cobertura. Los observadores auxiliares
pueden sumar conexiones al total del Watch.

## 7. PAPER, LIVE y recuperación

**PAPER** usa mercado real y simula fills, comisiones y slippage sin enviar órdenes
de trading a Binance. **LIVE** envía órdenes reales y exige permiso del servidor,
credenciales válidas, cuenta compatible, reconciliación y controles de seguridad.
Configuración y contabilidad se distinguen por entorno y moneda.

La fábrica común y `shared-strategy-parameters.js` definen expansión Breakout
**1,05**, RSI MR **25/75**, Score **70/68/70**, mínimo neto **1,20**, mínimo de riesgo
efectivo **15%** y confirmación local Pullback. Gestión, parciales, objetivos,
Score y algoritmos financieros son compartidos. Sizing usa una única autoridad
de precio proyectado: proxy adverso/VWAP para PAPER y evidencia ejecutable real
para LIVE. Costos, filtros, datos/capacidades de cuenta y fills pueden producir
cantidades distintas aunque las reglas sean las mismas. La reserva estimada de
comisión se comprueba también en el último control LIVE antes de enviar.

Permanecen las protecciones LIVE: autorización del servidor y usuario,
reconciliación, ownership, modo/moneda, órdenes inciertas, disponibilidad Binance,
leverage/brackets, SL/TP y confirmación de ejecución real. Una oportunidad PAPER
no puede atravesar validación/ejecución LIVE. El simulador no garantiza fills reales.

Tras una interrupción se verifican posiciones, órdenes y protecciones antes de
permitir nuevas entradas. Mark price ausente, ejecución incierta, exposición
incompatible o persistencia no confirmada pueden bloquear la operación.

Las pruebas aisladas usan exchange, persistencia y Telegram simulados. La
estabilidad durante días con Binance y el margen automático en una sesión real
siguen pendientes de validación operativa. PAPER no certifica ejecución LIVE.

## 8. MySQL y almacenamiento

MySQL conserva configuración, posiciones, órdenes, fills, contabilidad, eventos
y outbox. El esquema está en `backend/src/models` y
`backend/src/services/schema.js`, sin carpetas separadas de migraciones o seeders.
El lease evita dos motores simultáneos; fallas de persistencia u ownership
bloquean entradas hasta confirmar la recuperación.

La política principal es autoritativa para el modo seleccionado. Lecturas no
reparan ni guardan `environmentPolicies`. La adopción controlada instala
`environmentPolicies.sharedStrategies`: contiene las reglas comunes, sin capital,
perfil ni costos de cuenta. Desde entonces los guardados explícitos de esos campos
comunes se reflejan en PAPER y LIVE; capital, moneda, costos y perfil de cada entorno
se conservan. Sin adopción, las copias anteriores no se sincronizan al leer. El
fingerprint incluye el contrato del algoritmo y los parámetros efectivos;
los snapshots de oportunidades/posiciones anteriores nunca se normalizan con
defaults nuevos. Los campos de salida explícitos compatibles se preservan al
actualizar el modelo de entrada; sólo se completan complementos ausentes.
Esta intervención no requiere migración SQL ni modifica la base al desarrollar.

### Adopción en una ventana de mantenimiento autorizada

1. Terminar la medición vigente y conservar su evidencia. Antes de sustituir código,
   resolver posiciones/órdenes de ambos modos y confirmar STOPPED. No ejecutar este
   procedimiento sobre una medición en curso.
2. Revisar diff y pruebas; compilar `frontend/dist` y cargar el backend nuevo sólo
   durante la ventana. Las reglas antiguas quedan bloqueadas para nuevas entradas
   por el contrato de admisión V2. No activar LIVE.
3. Con la sesión autenticada, consultar **GET `/api/config/shared-strategies-preview`**.
   El preview comparte la estrategia PAPER seleccionada sin restablecer parámetros
   y devuelve diffs PAPER/LIVE, `mode`, `revision`, `sourceFingerprint` y
   `reviewFingerprint`. No escribe. Si el contrato de entrada es antiguo, primero
   revisarlo y actualizarlo explícitamente en STOPPED; después revisar este preview.
4. Revisar ambos diffs y preservar los perfiles/capital elegidos. Para aplicar el
   preview revisado usar **PUT `/api/config`** con `syncSharedStrategies:true`,
   `confirmation:"SYNC SHARED STRATEGIES"`, y sus `mode`, `revision`,
   `sourceFingerprint` y `reviewFingerprint` exactos; requiere además el header habitual
   `X-Requested-With: TradingBotV3`. No incluir claves Binance ni credenciales.
   La operación verifica STOPPED, ausencia de posiciones/órdenes propias pendientes
   de ambos modos, lease, revisión, fuente y huella de ambas políticas; persiste todo en una transacción y
   registra `SHARED_STRATEGIES_SYNCHRONIZED`, sin reset financiero ni reescritura
   de históricos. No se invoca automáticamente desde startup, reset o una lectura.
5. Verificar política efectiva y fingerprints, modo PAPER y perfil seleccionado.
   Iniciar una **nueva medición PAPER** mediante el control habitual, con decisión
   explícita sobre conservar o crear su período contable. Observar recuperación,
   economía final, profundidad, parciales y protección; no inferir resultados de los
   tests sintéticos. La adopción de parámetros no habilita operaciones LIVE.

El almacenamiento se comprueba al arrancar y cada cinco minutos, sin consultar
MySQL ni guardar muestras: WARNING con espacio libre ≤10% y CRITICAL con ≤5%.
Se mide el volumen del backend o el de `MYSQL_STORAGE_PATH`, si está definido
(configurarlo si los datos viven en otro volumen local). No calcula tendencias.
Los estados se recuperan al superar su umbral; los avisos se rearman por encima
del 11% para evitar mensajes repetidos cerca del límite. Un fallo de lectura se
informa como almacenamiento sin verificar. El resumen `/health` conserva sólo el
incidente activo; el detalle existente muestra la última medición.

## 9. Comandos de mantenimiento y verificación

Telegram notifica inicio, detención, aperturas, parciales, BE confirmado, cierres
e incidentes importantes según su configuración. Su outbox conserva trazabilidad,
deduplicación y reintentos; una entrega incierta no se considera confirmada.

La consola muestra un resumen inicial y eventos relevantes, suprime actividad
rutinaria y deduplica incidentes. Mantiene avisos por pérdida de precios de
protección, ejecución/SL/TP/BE, MySQL y degradación sostenida. El log con rotación
está en `backend/logs/backend.jsonl`; `DEBUG=1` permite detalle.

| Consulta | Uso |
| --- | --- |
| `/health` | Resumen liviano en memoria: motor, modo, salud, Scanner, WS, protección, Risk, MySQL observado, recursos, uptime e incidentes activos |
| `/health?detail=1` | Diagnóstico completo: consulta MySQL y construye el snapshot operativo; puede efectuar reconciliación y persistencia |
| `/api/technical/observability` | Snapshot técnico autenticado de sólo lectura, con métricas y diagnósticos existentes en memoria |

Pruebas principales desde la raíz:

```sh
npm run docs:check
npm run test:live-safety
npm --prefix backend run test:paper-intervention
node --test --test-concurrency=1 backend/test/automatic-margin.test.js backend/test/depth-sizing.test.js backend/test/dynamic-streams.test.js backend/test/health-console.test.js backend/test/position-management.test.js backend/test/stable-paper-flow.test.js
node --test --test-concurrency=1 frontend/test/opportunity-consistency.test.mjs frontend/test/opportunity-economics.test.mjs frontend/test/format.test.mjs frontend/test/source-scope.test.mjs frontend/test/strategy-management-settings.test.mjs frontend/test/scanner-settings.test.mjs frontend/test/strategy-layout.test.mjs frontend/test/exit-profiles.test.mjs
npm --prefix frontend run lint
npm --prefix frontend run build:validate
```

Las pruebas de navegador requieren Chrome, Chromium o Edge. `npm test` invoca las
suites completas; hay casos históricos pendientes de adaptar a los contratos
actuales. Setup y `npm run db:init` modifican el esquema; `npm run doctor` consulta
MySQL. Estos comandos no sustituyen los endpoints de supervisión.

`build:validate` escribe en `.tmp/frontend-build`, sin reemplazar el frontend
servido a la sesión vigente. Las suites usan persistencia y adaptadores aislados;
el fixture `paper-session-fa4070a.json` conserva sólo evidencia congelada al corte
2026-10-24 00:22:06 UTC. Reproduce 42 oportunidades Breakout / 17 estructuras,
las cuatro identidades contables (total neto 107,63268384 USDT) y OPUSDT.
Las 35 Pullback siguen con **0 admisiones** desde sus entradas observadas:
4 targets atravesados, 26 anteriores al parcial y 5 ratios insuficientes.
Sólo existe una prueba local histórica; no alcanza para demostrar cuántas
entradas anticipadas habría aportado el cambio. LONG/SHORT sintéticos prueban
el mecanismo y su integración completa, no rentabilidad ni frecuencia futura.

La auditoría del 24/10/2026 sobre `b73629b` registró 961/1467 casos raíz backend
aprobados y 633 fallos al expandir los grupos internos. Son datos de esa base,
no el resultado de la versión en disco. La selección `test:live-safety` ejecuta
los contratos vigentes de despacho final, protección, recuperación, comisiones,
capital, Risk, paridad y persistencia de pivotes. Utiliza transportes y modelos
aislados, bloquea credenciales reales y no sustituye la suite completa. Su script
se llama `validate-live-safety.cjs` para evitar que Node lo descubra y lo ejecute
otra vez dentro de la suite global. Cada entrega debe conservar los resultados
globales y su inventario de fallos, incluso cuando esta selección pasa.

Las pruebas de navegador verifican el timestamp compacto heredado de 11px de
Mercados y el estándar de 12px, sin alterar CSS. Conservan las comprobaciones de
tabla/modal, estados, referencias históricas y tamaños de pantalla desde 320px.
Las expectativas de parámetros y controles retirados se adaptan al contrato
vigente, sin restaurarlos en producción. Los fallos pendientes de la suite global
requieren clasificación y resolución; que existieran antes no equivale a que
estén resueltos. PAPER y mocks no certifican seguridad ni rentabilidad LIVE.

Validación del cierre técnico del 24/10/2026, desde `b73629b` sin commit ni
activación: selección crítica **751/751**, frontend completo **196/196**, lint,
comprobación sintáctica backend, build aislado y control documental aprobados.
Backend global **1080/1521**; al expandir grupos, **1774/2238**, con **464 fallos
pendientes (22 P0, 306 P1, 136 P2)** según prioridades de verificación heredadas
de la auditoría. Se resolvieron 169 fallos de casos internos y se agregaron 54
casos; no se eliminaron casos ni aparecieron nombres de fallos nuevos contra
esa base. Los 22 P0 restantes pertenecen al contrato anterior de `entry-window`;
la equivalencia o retirada formal de esas garantías sigue pendiente. Este estado
es **NO-GO para LIVE**, aunque la selección de contratos críticos vigentes pase.

`audited-admission-examples.json` conserva evidencia adicional de NEAR #124,
KMNO #4/#7, LA #63 e ICNT #17. ICNT tuvo Score terminal 68,30 y expiró; otra
evaluación contemporánea conservada, anterior al vencimiento, permite reproducir
Score **68,03** y ratio neto **1,2591581**. El mínimo 68 permite avanzar a Risk
sin alterar ese Score; faltan datos para reconstruir una ejecución histórica.
No se combinan el Score terminal y la economía de otro momento para inventar
una admisión. Las pruebas causales de Pullback demuestran funcionamiento bajo
sus condiciones, no una mejora de frecuencia o rentabilidad ya observada.

La activación requiere el procedimiento explícito de adopción de la sección 8,
con respaldo previo, diff de ambas políticas y nueva medición PAPER. El guardado
ordinario de Estrategias conserva preferencias compatibles y no sustituye esa
sincronización común. No usar reset PAPER para activar código ni borrar evidencia.
Registrar versión, inicio, política efectiva y muestras anteriores a cada
confirmación. LIVE requiere validación operativa adicional bajo autorización
separada; esta intervención no lo habilita.

## 10. Estructura del proyecto

- `backend/src/`: API, configuración, modelos y servicios del motor.
- `backend/scripts/`: inicialización del esquema.
- `backend/test/`, `backend/test-support/`: suites permanentes y fixtures.
- `frontend/src/`: interfaz; `frontend/test/` y `frontend/test-support/`: pruebas web.
- `frontend/dist/`: build generado que sirve el backend; excluido de Git.
- `scripts/`: instalación, diagnóstico y verificación documental.
- `shared/`: identidad del producto.

README.md es la referencia documental principal. Dependencias instaladas,
secretos, logs y builds permanecen locales y fuera de Git.

## 11. Protección LIVE y recuperación defensiva

El reemplazo conserva obligatoriamente **CANCELAR SL propio → CONFIRMAR su
cancelación en Binance → CREAR nuevo SL → CONFIRMAR identidad y protección**.
No coloca un segundo stop mientras el anterior sigue activo. Antes de cancelar
valida ownership, exposición, nivel, filtros, lease e identidad persistida.

El intento V2 en `Position.thesis.stopReplacement` conserva posición, símbolo,
dirección, cantidad, IDs viejo/nuevo/cierre, motivo y fases:
`PREPARED`, `OLD_STOP_CANCEL_PENDING`, `OLD_STOP_CANCELLED`,
`NEW_STOP_SUBMITTING`, `NEW_STOP_CONFIRMED`, `EMERGENCY_CLOSE_REQUIRED`,
`EMERGENCY_CLOSE_SUBMITTING` y `MANUAL_REVIEW_REQUIRED`. Las órdenes tienen su
propio intent persistido antes del POST. `protectionKnowledge` distingue
`OLD_CONFIRMED`, `KNOWN_ABSENT`, `UNKNOWN` y `NEW_CONFIRMED`. Una cancelación
incierta conserva el stop anterior como desconocido; no autoriza otro POST.

`cancelConfirmedAt` inicia la medición del intervalo observado sin SL;
`protectionGapMs` termina al verificar el nuevo stop y la exposición restante.
La confirmación del stop deja `RECONCILING`: no declara `OPEN_PROTECTED` hasta
reconciliar también las demás protecciones y la contabilidad. Mientras haya
exposición sin protección confirmada, reconciliación o revisión manual, se
bloquean nuevas entradas. Un fallo de persistencia suspende la siguiente mutación;
el reinicio debe recuperar la última fase durable y consultar Binance.

La pausa interna para entradas y las restricciones reales del exchange son
distintas. Las consultas privadas y acciones defensivas propias no quedan
inutilizadas por la pausa interna. HTTP 429 respeta `Retry-After` (segundos o fecha),
backoff y alcance demostrado de la restricción; sin un plazo explícito se utiliza
una espera conservadora. Un límite de cantidad de órdenes `-1015` puede permitir
consultas/cancelación, pero no otro envío. HTTP 418 o restricciones de IP/cuenta
bloquean las acciones afectadas, incluida la defensa. No se interpreta cualquier
429 como una exención reduce-only; la exención documentada de sobrecarga `-1008`
es otro caso. Se conserva el presupuesto público existente; la resolución
defensiva limita las consultas a tres intentos en una ventana de 3s y no introduce
reintentos automáticos de POST. Los límites activos figuran en el snapshot de
Binance y en el intento persistido. Consultar la
[documentación oficial de Binance](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/general-info).

El SDK instalado pierde estado HTTP y `Retry-After` en errores JSON. El adaptador
HTTP explícito conserva esos datos, firma los mismos endpoints privados y mantiene
las formas de respuesta de reloj, velas, cuenta y órdenes. No genera IDs aleatorios,
no reintenta POST ni sigue redirecciones; conserva IDs grandes como cadenas y
excluye credenciales/configuración de Axios de los errores persistibles. Las
pruebas HTTP de loopback reproducen la pérdida del SDK y verifican el reemplazo
completo con 429 JSON, además de 418, firma, identidad algo y cancelación. Ese
servidor simulado no conecta con una cuenta Binance.

Una respuesta perdida o timeout produce un resultado UNKNOWN: se consulta el
client order ID original, historial y fills; no se repite ciegamente la orden.
Sólo una negativa definitiva permite hasta dos intentos controlados de reparar
la protección, con identidades durables distintas y nivel todavía válido. Un
envío comprobablemente no realizado queda `NOT_SENT`. Si no puede confirmar
protección, se inicia un único cierre MARKET reduce-only del remanente propio,
con ID persistido. Un fill parcial conserva estado crítico; una disminución de
cantidad debe atribuirse a fills propios confirmados. No basta el ACK de cierre.
Exposición cero sin evidencia contable suficiente queda
`EXCHANGE_FLAT_ACCOUNTING_PENDING`; no se inventan fills. Sólo después de
reconciliar exposición cero se cancelan protectores sobrantes propios.

STOP y `LIVE_AUTONOMOUS_ENABLED=false` prohíben entradas; mantienen consultas y
acciones defensivas autorizadas sobre exposición propia LIVE. STOP no equivale
a cerrar todas las posiciones. `reconcileLive({safetyActions:false})` conserva
su semántica estricta de sólo lectura. El lease y las restricciones de ownership
siguen aplicándose; posiciones importadas no se gestionan automáticamente.

Si Binance o la red impiden consultar, proteger o cerrar, el bot conserva el
incidente crítico, bloquea entradas y emite alerta urgente deduplicada. No puede
garantizar un máximo absoluto sin protección durante una caída externa.
Intervención manual: verificar la cuenta y el contrato por un canal independiente,
comprobar posición, órdenes y fills reales, resolver la exposición en Binance
según autorización operativa y reconciliar antes de reanudar. No reiniciar para
borrar el incidente ni enviar cierres repetidos con resultado desconocido.

### Contrato de configuración y precisión

Las instalaciones nuevas crean ambas políticas y `sharedStrategies` con huella
común. Guardar propaga sólo los campos estratégicos compartidos, conserva capital,
perfil y costos por entorno y exige revisión exacta antes de guardar y bajo el
bloqueo transaccional. Restauración, cambio de entorno, START y preflight LIVE
rechazan divergencias; las lecturas no las reparan. Configuración antigua sin
contrato requiere la adopción explícita de la sección 8: nunca sobrescribir LIVE
silenciosamente ni modificar snapshots históricos.

Los stops de pivote local se validan con su evidencia causal y representación
decimal canónica a 12 decimales, compatible con `DECIMAL(30,12)`. Se conserva el
precio bruto en la referencia nueva; se admiten únicamente el nivel estructural
canónico o su cuantización explícita al tick. No se amplía una tolerancia para
aceptar otro pivote. La corrección no desplaza stops de posiciones existentes ni
demuestra que rechazos históricos hubieran superado la economía.

El riesgo geométrico es distancia entrada-stop por cantidad; la pérdida neta
incluye comisiones, funding, slippage y posibles gaps. Margen no equivale a riesgo.
El stop LIVE usa `MARK_PRICE`: el disparador mark puede diferir del precio de
contrato y del fill real. Los tests de transportes simulados prueban secuencia,
identidad y recuperación, no latencia WAN, liquidez ni conectividad privada real.

Antes de un piloto: selección crítica y escenarios pertinentes globales aprobados,
sin garantías P0 pendientes, reconciliación privada verificable, permisos mínimos,
filtros y límites efectivos revisados, alertas y recuperación operativas, política
adoptada explícitamente y nueva medición PAPER con versión/configuración registradas.
Cualquier fallo crítico, exposición desconocida, protección no confirmada o
evidencia insuficiente de recuperación mantiene **NO-GO**. La autorización para
operar dinero real y sus límites requieren una decisión posterior independiente.
