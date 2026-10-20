# Trading Bot V3

Sistema automatizado de Binance USD-M Futures con Trend Pullback, Mean Reversion
y Breakout. Separa señales, evaluación económica, riesgo, ejecución y contabilidad.
Las estrategias activas proceden del commit
`c54c5d7b0117cb97e7cda32bd8d743147acf516b` del 28/09/2026.
La infraestructura actual se conserva; las salidas son configurables por estrategia.

## 1. Arquitectura

Universo → scanner → Watch → detector → Score → economics → Risk/sizing
→ admisión final → ejecución → protección → gestión y contabilidad.

- Backend Node.js/Express, Sequelize/MySQL y transportes REST/WebSocket de Binance.
- Frontend React/Vite con configuración, oportunidades, posiciones e historial.
- `universe.js`, `scanner.js`, `market.js`: universo, ranking y contexto fresco.
- `regime.js`, `selector.js`, `strategies.js`: régimen y tres detectores históricos.
- `rsi-state.js`, `pullback-trace.js`: estado RSI y trazas de Pullback.
- `alpha.js`: adapta las señales al ciclo actual de oportunidades e idempotencia.
- `scalping.js`: defaults históricos y funciones compartidas de margen; el nombre
  del archivo no implica un detector alternativo de scalping.
- `live-fees.js`, `portfolio.js`: costos, presupuestos y sizing.
- `execution.js`, `exit.js`: órdenes, fills, salidas y gestión de protecciones.

Una señal es una propuesta. Score, costos, Risk y admisión financiera siguen
siendo obligatorios antes de ejecutar.

## 2. Instalación y entorno

Requiere Node.js 20+, npm, MySQL y acceso a Binance Futures.
En una instalación nueva, desde la raíz:

```sh
npm run setup
npm start
```

Setup prepara dependencias, entorno, esquema, usuario y frontend.
`npm run db:init` corresponde a inicialización de esquema; no se usa para adoptar
estrategias ni debe ejecutarse sobre una medición activa.
`npm run doctor` es diagnóstico de instalación, fuera del ciclo de trading.

Usar `backend/.env.example` como referencia; `.env` no se versiona.

| Variables | Función |
| --- | --- |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | Conexión MySQL |
| `APP_MASTER_KEY`, `SESSION_SECRET` | Cifrado y sesión; conservar la clave de cifrado existente |
| `PORT`, `FRONTEND_URL`, `NODE_ENV` | Servicio HTTP y entorno |
| `MARKET_WS_STALE_MS`, `MARKET_WS_RECYCLE_MS` | Frescura y ciclo del transporte de mercado |
| `POSITION_RECONCILIATION_MS`, `ORDER_ACTIVE_POLL_MS` | Conciliación y seguimiento de órdenes |
| `LIVE_AUTONOMOUS_ENABLED` | Autorización de servidor para LIVE |

Las credenciales de Binance se administran desde la aplicación, sin permiso de retiro.
No publicar secretos, archivos de entorno ni respaldos con credenciales.

## 3. Inicio, detención y modos

La instalación nueva comienza PAPER/STOPPED sin capital autorizado.
El proceso HTTP y el motor son estados distintos: iniciar el servicio no equivale
a autorizar entradas. PLAY inicia el motor en el modo guardado.
STOP impide nuevas entradas y conserva la gestión de posiciones existentes.
No equivale a cerrar las posiciones ni a cancelar sus protecciones.

PAPER simula fills adversos, comisiones, slippage, funding y protecciones con datos
observados. LIVE utiliza fills y comisiones confirmados y órdenes nativas Binance.
Ambos comparten análisis, costos y límites de riesgo; sus registros permanecen separados.
LIVE exige autorización de servidor y confirmación explícita de fondos reales.

## 4. Universo y scanner

Contratos PERPETUAL en TRADING con quote y margen compatibles con la liquidación
USDT o USDC. Se validan liquidez, spread, funding, listas, filtros oficiales y frescura.
Top100 y Watch25 son límites de capacidad; no cantidades garantizadas.

El ranking conserva liquidez, spread, actividad, volatilidad, proximidad de setup,
residencia y cobertura de RANGE. La Watch requiere análisis válido y una estrategia elegible.
La cobertura usa contexto 15m compatible con los detectores históricos.

REST hidrata contexto; WebSocket aporta observaciones de precio y timing.
1h/4h usan cierres; 5m/15m pueden incluir la vela actual observada.
Watch, posiciones y episodios comparten suscripciones sin duplicarlas.
Una consulta fallida o un error de cálculo no representan un universo vacío.

## 5. Estrategias históricas

Los tres detectores y su preview están en
[strategies.js](backend/src/services/strategies.js). El régimen y selector recuperan
las reglas del commit de referencia; no hay un segundo detector experimental activo.
Los valores siguientes son los iniciales de referencia; los parámetros compatibles
personalizados se conservan en la policy adoptada.

### Régimen y elegibilidad

TREND_UP requiere EMA20 > EMA50 y pendientes EMA20 positivas en 1h y 4h;
TREND_DOWN aplica el espejo. Sin alineación, RANGE exige pendientes débiles
(|pendiente1h| <0,25 y |pendiente4h| <0,50).
Los demás casos son UNCERTAIN.

HIGH_VOLATILITY corresponde a percentil ATR1h ≥85 o ATR/precio1h ≥5%.
La etiqueta es informativa: no sustituye el régimen ni veta entradas por sí sola.
El selector habilita MR sólo en RANGE; Pullback y Breakout requieren TREND_UP/DOWN.
UNCERTAIN no habilita estrategias. Watch admite contratos independientemente de
la elegibilidad estratégica; los controles de ATR, costos y Risk siguen vigentes.

### Trend Pullback

- Dirección EMA20/50 y pendientes alineadas en 1h/4h.
- Estructura 15m: precio sobre mínimo reciente y mínimo creciente o soporte EMA50
  para LONG; condiciones simétricas para SHORT.
- Proximidad a EMA20 15m de hasta 1,10 ATR15m.
- Momentum 5m: precio respecto de EMA20, ROC direccional y RSI ≥48 LONG / ≤52 SHORT.
- Volumen relativo bruto 5m ≥0,35, sin normalización temporal adicional.
- SL LONG: `min(swingLow15m − 0,45×ATR15m, entrada − ATR15m)`;
  SHORT: `max(swingHigh15m + 0,45×ATR15m, entrada + ATR15m)`.

La señal surge cuando coinciden esas condiciones. No exige una nueva cotización
posterior, un impulso/corrección 5m adicional ni un certificado 1m.
La traza registra el proceso sin agregar gates ausentes en los defaults históricos.

### Mean Reversion

- Contexto RANGE original de 1h/4h, sin caja local de 16 cierres 5m.
- RSI14 Wilder 5m, incluyendo la vela en formación observada.
- Reset obligatorio y cruce nuevo hacia ≤25 LONG o ≥75 SHORT.
- Conserva el extremo y confirma por recuperación dinámica:

| Dirección | Extremo RSI observado | Recuperación |
| --- | --- | --- |
| LONG | >20 / (15,20] / ≤15 | 5 / 8 / 10 puntos |
| SHORT | <80 / [80,85) / ≥85 | 5 / 8 / 10 puntos |

El candidato vence desde el cruce original; profundizar el extremo no renueva
el reloj. Una señal consumida exige reset. Cooldown y vencimiento conservan
sus reglas; un restart no inventa cruces durante el período no observado.

El SL utiliza swing reciente 15m y buffer 0,35 ATR15m, con separación mínima
de un ATR15m desde la entrada. El objetivo utiliza el R configurado.
No requiere evidencia `edgeObserved`, mitad de caja 5m ni confirmación posterior al trail.

### Breakout

- Dirección del régimen EMA 1h/4h.
- Rango de las 20 velas 15m anteriores a la actual, aproximadamente cinco horas.
- Compresión 15m ≤1, volumen relativo bruto 5m ≥1,25.
- Precio 5m rompe el borde 15m en dirección de la tendencia.
- ATR porcentual 5m ≥0,45 del ATR porcentual 1h.
- Extensión máxima desde el borde: 1,80 ATR5m.
- SL LONG: borde roto −0,60 ATR15m; SHORT: borde roto +0,60 ATR15m.

No exige caja 12×5m, cruce nuevo observado, espera de 15 segundos, ventana de 90
segundos ni retest. El objetivo usa el R configurado, sin un cap local 5m añadido.

Las oportunidades conservan niveles, identidad y vencimiento. Su validación
revisa régimen, elegibilidad, precio fresco e invalidación, además de los controles
financieros actuales. No repite el detector RSI para confirmar una señal ya emitida.

## 6. Objetivos y break-even configurables

Configuración → Estrategias → **Objetivos y gestión de posición** contiene controles
independientes para cada estrategia. Se guardan dentro de `strategyPolicies[nombre]`.

| Propiedad | Valor inicial en las tres estrategias |
| --- | --- |
| `partialAtR` | 0,75 R |
| `partialFraction` | 0,35, mostrado como 35% |
| `targetR` | 1,25 R |
| `remainingFraction` | 0,65, mostrado como 65% |
| `breakEvenEnabled` | `true` |
| `breakEvenAtR` | 0,75 R; umbral independiente de activación |
| `breakEvenStopR` | 0 R de protección desde entrada, más tratamiento de costos |
| `breakEvenAfterPartial` | `true`; condición de seguridad obligatoria |
| `trailingAtR` | 0; trailing desactivado |

Ambos porcentajes son editables y complementarios. Deben sumar 100%, con parcial
y remanente positivos. El TP final debe superar el parcial. BE sólo puede activarse
tras un parcial confirmado; su umbral debe ser al menos el parcial y anterior al TP.
El nivel protegido debe ser menor que el umbral de BE y no negativo.

R se calcula con entrada efectiva y SL inicial. Los precios respetan tick size;
las cantidades, step size y mínimos. El parcial usa cantidad inicial; el TP protector
cubre la cantidad restante real, que puede diferir del porcentaje por cuantización.

La protección BE incluye el tratamiento actual de fees/slippage y el nivel R
solicitado. No promete neto cero frente a gaps o funding. Un stop cruzado o que no
mejora el existente no se envía. El límite actual de permanencia conserva 180 min
desde el fill inicial, sin reinicio por parciales o restart.

## 7. Costos, Risk y sizing

Score mínimo vigente, aprendizaje acotado, costos y Risk siguen independientes
del detector. Economics pondera las dos ejecuciones y reserva fees, slippage
y funding conocido. El riesgo autorizado no se amplía para forzar una operación.

Sizing parte de presupuesto y distancia al SL, verifica leverage, liquidación,
brackets y lotes. La profundidad y la admisión final sólo pueden reducir cantidad.
Se conservan límites por operación, exposición total, dirección, estrategia,
símbolo y correlación, así como reservas de margen y estados de bloqueo.
La exposición externa consume capacidad y permanece fuera de la gestión propia.

## 8. Protección y reemplazo del STOP

LIVE utiliza [stop-replacement.js](backend/src/services/stop-replacement.js),
`StopReplacement.replace()`; PAPER,
[paper-stop-replacement.js](backend/src/services/paper-stop-replacement.js).

1. Identificar la protección activa y validar el nuevo precio.
2. Persistir la intención y solicitar cancelación del STOP anterior.
3. Confirmar la cancelación por su identidad antes de crear el nuevo STOP.
4. Marcar y exponer el intervalo sin protección.
5. Crear y confirmar la nueva protección; LIVE requiere conciliación posterior.

Locks e intents impiden reemplazos concurrentes. Una orden ambigua es consultable
por su identidad y no se reenvía. Ante rechazo definitivo se intenta reposición
controlada y, si sigue siendo válido, restauración del STOP anterior.
LIVE conserva cierre reduce-only de seguridad y escalamiento cuando no confirma
protección; PAPER reproduce fases y fallos sin transportes reales.
No se declara una posición protegida por una mera solicitud de reemplazo.

## 9. Historial y contabilidad

Cada entrada congela su `policySnapshot`. Cambiar objetivos no altera posiciones
abiertas ni históricas. Los modales obtienen plan, cantidades y estados desde
ese snapshot y los fills/órdenes; separan previsto de ejecutado.

MySQL conserva oportunidades, decisiones, órdenes, fills, cuentas y estados de riesgo.
Conciliación, lease, ownership e idempotencia verifican exposición y protecciones.
PAPER/LIVE y etapas contables mantienen su separación. Excursiones, MFE/MAE,
comisiones y motivos de cierre se presentan con su evidencia persistida.

## 10. Carpetas esenciales

- `backend/src/services/`: datos, señales, riesgo, ejecución, salidas y contabilidad.
- `backend/src/models/`: persistencia MySQL.
- `frontend/src/`: interfaz actual y presentación de estados.
- `shared/`: contratos comunes.
- `backend/test/`, `frontend/test/`, `backend/test-support/`: regresiones y fixtures.
- `scripts/`, `backend/scripts/`: instalación, diagnóstico y documentación.

Los fixtures de cajas 5m anteriores se conservan para regresiones de posiciones
antiguas; no son detectores del runtime. No eliminar evidencia financiera o backups.

## 11. Verificaciones focalizadas

```sh
node --test backend/test/historical-restoration.test.js backend/test/position-management.test.js
node --test frontend/test/strategy-management-settings.test.mjs frontend/test/position-management.test.mjs
npm run docs:check
git diff --check
```

El grupo `stop-replacement` y el grupo `partial-break-even` de
`backend/test/execution.test.js` se seleccionan con `TRADING_V3_TEST_CASE`.
Usan DB y transportes simulados. El test de navegador sirve una aplicación aislada;
no se conecta al proceso productivo ni envía órdenes reales.

## 12. Adopción controlada y PAPER

La adopción utiliza `strategy-policy-update.js`, mediante el guardado explícito
de Estrategias, sin migración SQL ni actualización automática al consultar.

1. Con la medición detenida manualmente y sin transiciones, cargar el nuevo código
   y frontend mediante un despliegue/reinicio manual autorizado.
2. Abrir Configuración → Estrategias. La vista previa propone los detectores
   históricos y sustituye los planes fijos anteriores conocidos por 35/65 y
   0,75R/1,25R. Conserva objetivos personalizados para revisión.
   Conserva Score, RSI y parámetros de Pullback identificados como compatibles.
   Los buffers y umbrales del detector experimental 5m se restituyen a sus
   referencias históricas; no se reinterpretan silenciosamente como ATR15m.
3. Revisar y confirmar Guardar cambios en el entorno PAPER seleccionado.
   Capital, Risk y snapshots de posiciones se conservan.
4. Recargar y comprobar valores persistidos, moneda y salud del scanner/mercado.
5. Iniciar PAPER manualmente. La adopción en LIVE es independiente y explícita.

El modo, revisión y estado STOPPED se validan antes de guardar. Una configuración
anterior incompatible bloquea entradas hasta la adopción; no se convierte al leerla.
No se reinician pérdidas, contabilidad, locks ni históricos para habilitar entradas.

## 13. Limitaciones

Las regresiones no prueban rentabilidad ni certifican ejecución real futura.
La protección depende de transporte, backend y conciliación; gaps pueden superar
la pérdida planificada. PAPER no demuestra la liquidez ni secuencia intrabar futura.

Un fallo de datos o una Watch vacía debe diagnosticarse por separado. Las pruebas
sin START no certifican el inicio operativo ni la desaparición de un bloqueo
`NO_ELIGIBLE_SETTLEMENT_CONTRACTS` en un proceso todavía no desplegado.
