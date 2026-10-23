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
| `LIVE_AUTONOMOUS_ENABLED` | Sólo `true` permite habilitar LIVE en el servidor |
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
El mínimo de fábrica es 70 por estrategia. Antes de enviar una orden se vuelven
a comprobar vigencia, costos, profundidad ejecutable, exposición y Risk.

## 4. Gestión de posiciones

La apertura requiere ejecución confirmada y protección; cada posición conserva
su configuración de entrada. El SL nace de la invalidación de la señal.
**R** representa la distancia entre la entrada efectiva y el SL inicial.

| Estrategia | Parcial de fábrica | TP final / remanente | TIME_STOP |
| --- | --- | --- | --- |
| Trend Pullback | +0,75 R / 25% | hasta +2,50 R / 75% | 180 minutos |
| Mean Reversion | +0,60 R / 25% | hasta +2,50 R / 75% | 60 minutos |
| Breakout | +1 R / 25% | hasta +3 R / 75% | 120 minutos |

Los techos de R no fabrican objetivos. Trend Pullback congela el extremo previo
o una referencia de continuación conocida antes del retroceso; en continuación,
parcial y protección deben ser posibles antes de cruzar el extremo previo.
El borde opuesto del rango o la proyección de su amplitud limitan los otros
targets. Ninguno se extiende al fill ni renueva el TTL por buscar otra referencia.
El mínimo R:R de fábrica, 1,5, compara ganancia neta del recorrido favorable
(parcial más remanente) con pérdida neta al SL, incluyendo costos. Es admisión, no
una estimación de expectativa: BE, TIME_STOP y gaps pueden producir otros resultados.
Los perfiles y umbrales causales nuevos requieren validación PAPER prospectiva.
Las políticas anteriores bloquean nuevas entradas hasta guardar explícitamente
Estrategias con el motor detenido; sus posiciones conservan los snapshots.
BE está habilitado de fábrica:
mejora el stop tras confirmar el parcial, respetando costos, tick y precio válido.
TIME_STOP está activado de fábrica y puede desactivarse; su reloj parte del fill
inicial y no se reinicia con parciales o reinicios. Reemplazar SL exige cancelar
y confirmar el anterior, crear el nuevo y confirmar la protección.

Las posiciones se gestionan con mark price incluso fuera del Active Watch.
La interfaz permite supervisarlas y solicitar cierres manuales.

## 5. Riesgo y margen

La cantidad nace del riesgo autorizado y la distancia al SL, con los ajustes
existentes de Score, volatilidad, correlación, drawdown, historial y liquidez.
Se limita por profundidad ejecutable y filtros Binance.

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
node --test --test-concurrency=1 backend/test/causal-strategies.test.js backend/test/causal-runtime.test.js backend/test/stable-paper-flow.test.js
node --test --test-concurrency=1 backend/test/automatic-margin.test.js backend/test/depth-sizing.test.js backend/test/dynamic-streams.test.js backend/test/health-console.test.js backend/test/position-management.test.js backend/test/stable-paper-flow.test.js
node --test frontend/test/source-scope.test.mjs frontend/test/scanner-settings.test.mjs frontend/test/strategy-layout.test.mjs
npm run build
```

Las pruebas de navegador requieren Chrome, Chromium o Edge. `npm test` invoca las
suites completas; hay casos históricos pendientes de adaptar a los contratos
actuales. Setup y `npm run db:init` modifican el esquema; `npm run doctor` consulta
MySQL. Estos comandos no sustituyen los endpoints de supervisión.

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
