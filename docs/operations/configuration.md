# Configuración

Futures utiliza exclusivamente V3 Pro. Esta guía describe sus controles; FX tiene capital, contexto y policy independientes en [Operación FX](fx-engine.md). Reset PAPER Futures nunca purga FX.

V3 separa los límites del usuario de las decisiones autónomas. El usuario fija
cuánto capital y riesgo autoriza; el motor elige mercado, estrategia, dirección,
stop, tamaño y leverage dentro de esos límites. PAPER es el modo inicial.

## Primera ejecución y stablecoin

Una instalación nueva abre un asistente de primera ejecución. PAPER está seleccionado por seguridad. La **moneda de liquidación** puede ser USDC o USDT y determina simultáneamente el universo Futures y la unidad de capital, margen, riesgo, fees, funding y resultados. Con USDC, por ejemplo, BTCUSDC puede ser elegible y BTCUSDT queda fuera.

El filtro utiliza `contractType`, `status`, `quoteAsset` y `marginAsset` de ExchangeInfo oficial. No confía únicamente en el nombre del contrato. Cambiar la stablecoin exige motor STOPPED y cero posiciones propias abiertas; luego se descartan oportunidades anteriores y se reconstruyen universe, broad scan y Active Watch. Las posiciones externas no se adoptan ni modifican. Las instalaciones existentes migran con USDT para preservar el comportamiento previo.

## Entornos independientes

El selector PAPER/LIVE cambia todo el contexto; exige STOPPED y ninguna posición propia abierta. Cada modo conserva política, stablecoin y versiones Champion/Challenger independientes. LIVE se puede consultar en sólo lectura aunque el interruptor de ejecución esté deshabilitado. Asignación LIVE nunca puede exceder availableBalance de Binance para la moneda seleccionada. En PAPER el capital se fija con el asistente o Reiniciar PAPER, no guardando los límites de riesgo.

## Capital y riesgo

- **Capital asignado**: máximo de equity que V3 puede administrar. El resto de
  la cuenta no se considera capital disponible, salvo beneficios propios cuya reinversión se autorice.
- **Riesgo máximo por operación**: pérdida máxima planificada si se ejecuta el
  stop. Es un techo; calidad, volatilidad, correlación y drawdown sólo pueden
  reducirlo.
- **Riesgo abierto máximo**: suma máxima del riesgo inicial restante de todas
  las posiciones.
- **Pérdida diaria/semanal y drawdown**: bloquean entradas nuevas al alcanzar
  el límite. La gestión de posiciones abiertas continúa.
- **Leverage máximo**: techo absoluto. V3 elige el menor entero suficiente para
  el notional aprobado; leverage no aumenta el presupuesto de riesgo.
- **Posiciones máximas**: límite concurrente. También se aplican límites por
  símbolo, dirección, estrategia y grupo correlacionado.
- **Fracción mínima de riesgo concedido** (avanzado): minimumEffectiveRiskFraction, default 0,50 en `(0,1]`. Compara riesgo autorizado contra solicitado después de multiplicadores, incluyendo reducción por capital/step/costos PAPER. Rechaza remanentes con INSUFFICIENT_MEANINGFUL_RISK. No es mínimo fijo en dólares ni umbral optimizado. [Fundamento](../reference/portfolio-risk.md#riesgo-significativo-y-trazabilidad).
- **Reinvertir ganancias ON/OFF**: ON incorpora todo el beneficio neto realizado propio al presupuesto base; OFF no lo incorpora. Ambos respetan patrimonio, margen disponible y límites duros. El flotante y resultados externos no se reinvierten. MANUAL se migra a OFF conservando historia.

## Scanner y selección

- **Top N**: contratos elegibles que reciben análisis multitemporal profundo.
- **Active Watch N**: contratos seguidos intravela por WebSocket. Se eligen por
  potencial de setup, régimen, liquidez, spread, volatilidad, funding y volumen,
  no sólo por volumen nominal.
- **Volumen mínimo / spread máximo / funding máximo**: filtros previos de costo
  y ejecutabilidad.
- **Score mínimo**: calidad mínima interna para considerar una oportunidad. El
  score no es probabilidad de éxito.
- **Validez de oportunidad**: tiempo máximo antes de volver a validar mercado,
  estructura, spread, funding y riesgo.

## Políticas por estrategia

Cada estrategia puede activarse o desactivarse. Los parámetros se guardan en el
snapshot de la posición para que una edición posterior no cambie una operación
ya abierta.

### Mean Reversion

- **Sobrecompra / sobreventa**: cruce que arma un candidato SHORT/LONG sólo en
  un régimen compatible.
- **Dynamic RSI**: usa trails normal, medio y extremo, con thresholds
  configurables. Desactivado, usa únicamente Fixed Trail.
- **Validez del extremo**: tiempo desde la entrada a la zona. Al vencer exige
  salir y volver a entrar; no rearma dentro de la misma zona.
- **Cooldown**: espera posterior al cierre antes de permitir otro candidato del
  símbolo. Precio, RSI y gestión de posiciones siguen activos.

### Trend Pullback

Verifica tendencia alineada, estructura o fallback EMA50, proximidad a EMA20 y momentum vigente. La regla productiva NO exige una corrección previa demostrada. El Decision Trace distingue TREND_OBSERVED, NEAR_EMA, REAL_PULLBACK_OCCURRED y RECOVERY_CONFIRMED y archiva la trayectoria para investigar esa diferencia sin cambiar los thresholds. La etiqueta de corrección registra movimiento adverso observado; no certifica un swing estructural. El volumen candidato se guarda al primer acercamiento a EMA y el volumen trigger sólo después de superar todos los filtros del setup. La invalidación queda detrás del swing relevante más un buffer ATR.

### Breakout / Momentum

Exige rango/compresión, ruptura, expansión y actividad suficientes. La extensión
máxima evita perseguir movimientos tardíos; el stop queda detrás del nivel roto
con buffer ATR.

### Salidas

- **Objetivo (R)**: Take Profit expresado en múltiplos del riesgo inicial.
- **Salida parcial / fracción**: nivel R y parte de la cantidad que se reduce.
- **Break-even**: nivel R que mueve el stop a entrada más costos.
- **Trailing desde R**: nivel que inicia el seguimiento.
- **Tipo de trailing**: ATR, estructura/swing o escalones por R. Sólo una política
  se aplica por estrategia.
- **Time Stop**: cierra una tesis que no progresa dentro de su horizonte.

## Variables de entorno

`npm run setup` prepara `backend/.env`. No exponga este archivo ni regenere
`APP_MASTER_KEY` después de guardar credenciales.

- `PORT`: puerto único de API y frontend compilado.
- `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD`: conexión técnica
  MySQL. La contraseña administrativa usada por setup no se guarda.
- `APP_MASTER_KEY`: clave AES para secretos Binance/Telegram. **No cambiarla.**
- `SESSION_SECRET`: firma de sesión.
- `MARKET_WS_STALE_MS`: tiempo sin ticks antes de bloquear entradas y reconectar.
- `MARKET_WS_RECYCLE_MS`: reciclado preventivo del WS; no detiene servidor ni DB.
- El intervalo del broad scan se guarda como `policy.scanMinutes` desde Configuración (mínimo 1 minuto, máximo 1.440). Esa política gobierna el timer real. `SCAN_INTERVAL_MS` es una variable antigua ignorada; no hay dos intervalos contradictorios.
- `POSITION_RECONCILIATION_MS`: intervalo de reconciliación financiera REST.
- `LIVE_AUTONOMOUS_ENABLED`: interruptor técnico adicional. Su valor por defecto
  es `false`; LIVE exige además pre-flight y confirmación explícita.

Los tokens/API keys se guardan cifrados desde la interfaz, no como texto visible
en `.env`. Consulte [PAPER](paper-mode.md), [LIVE](live-mode.md) y
[riesgo de portafolio](../reference/portfolio-risk.md).

Leverage, posiciones, topN/watchN y conteos Learning deben ser enteros. La policy publicada incluye sus bounds; defaults complementan JSON antiguos sin modificar balances. Las posiciones existentes conservan policySnapshot.

## Estimaciones y preparación LIVE

`paperFeePct` sigue siendo PAPER_ONLY. `liveFeeEstimatePct` es un piso de seguridad para costos futuros y reservas de fees conocidas pendientes; no es la comisión que Binance cobra. No existe un “BNB fee %” configurable. Fuente Spot, vela UTC 1m y backoff son defaults internos; importe real, evidencia y conversiones son readonly. [Convención y fuentes](../reference/live-commissions.md). La stablecoin activa fija la moneda principal de comisiones y resultados; no existe una moneda de presentación separada. `liveFeeEstimatePct` nunca se muestra como comisión pagada.

En LIVE, Allocated Capital limita gasto; no cambia Account/Bot Equity, high-water mark ni PnL. PAPER utiliza un solo capital inicial para cuenta y presupuesto: se modifica mediante reset total confirmado, no mediante un campo Allocation independiente. First run inicializa la cuenta desde Capital inicial PAPER. Reiniciar PAPER es una acción aparte, confirmada, que elimina toda la simulación y fija saldo/asignación al nuevo capital. No toca LIVE. [Fórmulas](../reference/capital-management.md).

LIVE continúa deshabilitado por defecto. Configuración → Preparación LIVE consulta credenciales/saldos/mode/filters/brackets y muestra cada bloqueo. Mantener allocation dentro del saldo realmente disponible, no del balance total. Para ejecución actual se requiere ONE-WAY, SINGLE-ASSET e ISOLATED. [Alcance LIVE](live-mode.md).

## Clasificación por modo y fuente

GET /api/config publica policyFields con categoría, fuente y editabilidad. PUT /api/config rechaza campos desconocidos, derivados e inaplicables al modo activo. El frontend refleja la misma clasificación.

| Campo o grupo | PAPER | LIVE | Fuente | Editable | Uso |
| --- | --- | --- | --- | --- | --- |
| paperFeePct, paperSlippagePct, paperAdaptiveSlippageMaxPct | PAPER_ONLY | Inaplicable | Policy PAPER | Sólo PAPER | Costos simulados |
| Capital inicial y reset PAPER | Simulación | Inaplicable | Ledger PAPER | Onboarding/reset confirmado | Cuenta ficticia |
| liveFeeEstimatePct | Inaplicable | LIVE_ONLY | Policy LIVE y commissionRate | Sólo LIVE | Estimación de seguridad, no fee cobrada |
| Capital asignado LIVE | Presupuesto PAPER separado | LIVE_ONLY | Autorización V3 | Con motor detenido | Techo operativo |
| Risk/trade, total, dirección, estrategia, símbolo, correlación | SHARED | SHARED | Policy V3 | Con motor detenido | Límites de portafolio |
| Max positions/leverage, scanner, score, cooldown, estrategias, salidas | SHARED | SHARED | Policy V3 | Con motor detenido | Políticas; Binance puede restringir más |
| Balances, exposición, fees y funding realizados | Simulados | LIVE_API_DERIVED | Binance | No | Evidencia y safety |
| Tick/step/minQty/notional y brackets | Datos de mercado | LIVE_API_DERIVED | Binance | No | Validación de órdenes |
| Estado engine, health, Orders/Fills/Events | READ_ONLY_RUNTIME | READ_ONLY_RUNTIME | V3 | No por configuración | Observabilidad |

Las policies guardadas son independientes por modo. Cambiar contexto restaura la del destino sin trasladar controles de simulación. Fuente, importe real y evidencia no son parámetros editables. [Endpoints](../reference/binance-api.md) y [Comisiones](../reference/live-commissions.md).

## Motor Futures

Motor Futures informa V3 Pro sin dropdown. La versión productiva es siempre 3.1; API/config heredada Base se normaliza. Guardar no inicia motores ni modifica posiciones históricas. FX tiene configuración y contexto separados: capital normal, policy avanzada colapsada y PLAY con preview. [Configuración FX](fx-engine.md).

Los defaults estratégicos nuevos se completan al guardar V3 Pro. Los parámetros comunes explícitos se preservan: no se cambian caps, leverage, cupos ni Top N. En Parámetros avanzados aparecen confirmación/persistencia, mínimo de tiempo para pace, estructura/fallback TP y calidad BO. TP/BO permiten HARD_TARGET o PARTIAL_RUNNER con parcial/BE/trailing y TP de seguridad. MR conserva salida tradicional. Runner inválido, sin parcial/protección/trailing o target seguro, se rechaza.

## Presentación de estrategias y conexiones

La activación de cada estrategia permanece visible; los parámetros conservan sus valores bajo Parámetros avanzados. MR agrupa RSI/extremos, recovery/trail, validez/cooldown y salidas; TP agrupa pullback, estructura, recovery/confirmación, volumen y salidas; Breakout agrupa rango/expansión, vela, extensión/confirmación, volumen y salidas. La grilla usa dos columnas en desktop y una en tablet/móvil. Reorganizar campos no altera policy ni defaults.

Binance y Telegram muestran Configurado cuando están almacenados ambos secretos con sus datos de cifrado, Incompleto si faltan partes y Sin configurar si no hay credenciales. Configurado no significa conexión validada ni permisos de trading; tampoco equivale a Telegram Activado. GET /api/config expone sólo credentialsConfigured, credentialsState, status y, para Telegram, enabled; nunca devuelve contenido cifrado ni secretos.

Para reemplazar credenciales se completa el par entero. Binance rechaza campos vacíos; no borra las claves guardadas. Telegram permite guardar sólo Activado dejando ambos campos vacíos si el par ya está completo; conserva token/chat cifrados. Una sustitución parcial se rechaza. Cambiar claves Binance conserva la restricción de motor detenido.

---

## Restaurar configuración predeterminada

La acción administrativa POST /api/config/restore-defaults requiere confirmación RESTORE DEFAULTS, contexto y revisión vigentes, motor STOPPED, cero posiciones propias abiertas o en reconciliación, sin transición, ejecución ni Research incompatible. La UI presenta un modal explícito PAPER o LIVE.

Restaura exclusivamente la policy activa: preset factory Moderado con sus 11 límites exactos, V3 Pro (ID 3.1), reinversión AUTOMATIC, scanner y políticas de estrategias de la definición canónica factoryPolicy del backend. Primera ejecución y restauración usan esa misma definición. Top N = 30 y Active Watch = 8. No reemplaza políticas persistidas al arrancar: una configuración 50/10 conserva esos valores.

Conserva allocatedCapital operativo, modo, stablecoin, saldos, Bot Equity, FinancialAccount, Positions, Orders, Fills, Decisions, Opportunities, historia, Learning, generación PAPER, Champion/Challenger, credenciales Binance y Telegram. No llama a resetPaper ni a reconciliación. Conserva los costos del otro modo embebidos en la policy y no modifica environmentPolicies. Sólo escribe policy, revision y un evento administrativo en una transacción.

Reiniciar PAPER es otra acción: borra toda la simulación PAPER y comienza una nueva cuenta simulada. Se presenta con estilo de peligro y su propia confirmación. Restore Defaults no elimina datos financieros.

## Presets de riesgo y Personalizado

El backend publica los presets canónicos y sus etiquetas. Seleccionar Conservador, Moderado o Agresivo reaplica todos los campos que controla. Un override manual que deja de coincidir se muestra como Personalizado; el backend verifica esa coincidencia al guardar. Reelección del preset recupera todos sus límites. No modifica motor, estrategias, RSI/EMA, scanner, score, Top N, Watch N, capital, stablecoin, reinversión, Learning ni Telegram.

[Volver al índice](../README.md)
