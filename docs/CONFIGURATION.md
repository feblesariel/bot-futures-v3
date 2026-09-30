# Configuración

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
- **Fracción mínima de riesgo concedido** (avanzado): minimumEffectiveRiskFraction, default0,50 en `(0,1]`. Compara riesgo autorizado contra solicitado después de multiplicadores, incluyendo reducción por capital/step/costos PAPER. Rechaza remanentes con INSUFFICIENT_MEANINGFUL_RISK. No es mínimo fijo en dólares ni umbral optimizado. [Fundamento](PORTFOLIO_RISK.md#riesgo-significativo-y-trazabilidad).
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
  configurables. Desactivado, usa únicamente Fixed Trail. El check ocupa una
  fila independiente encima de los inputs, de modo que Sobrecompra/Sobreventa
  conservan su alineación en la grilla.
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
en `.env`. Consulte [PAPER](PAPER_MODE.md), [LIVE](LIVE_MODE.md) y
[riesgo de cartera](PORTFOLIO_RISK.md).

Leverage, posiciones, topN/watchN y conteos Learning deben ser enteros; no se admite maxPositions2,5 que pudiera permitir3. La policy publicada incluye estos bounds; defaults complementan JSON antiguos sin migración ni cambio de balances. Al actualizar se aplica la nueva regla de admisión a futuras entradas; posiciones existentes conservan policySnapshot. No cambió ningún default de estrategia/minScore ni habilitación LIVE. Suite/build/DB/UI operativa: **NOT_TESTED_IN_THIS_ENVIRONMENT**.
# Capital y preparación LIVE

En LIVE, Allocated Capital limita gasto; no cambia Account/Bot Equity, high-water mark ni PnL. PAPER utiliza un solo capital inicial para cuenta y presupuesto: se modifica mediante reset total confirmado, no mediante un campo Allocation independiente. First run inicializa la cuenta desde Capital inicial PAPER. Reiniciar PAPER es una acción aparte, confirmada, que elimina toda la simulación y fija saldo/asignación al nuevo capital. No toca LIVE. [Fórmulas](CAPITAL_MANAGEMENT.md).

LIVE continúa deshabilitado por defecto. Configuración → Preparación LIVE consulta credenciales/saldos/mode/filters/brackets y muestra cada bloqueo. Mantener allocation dentro del saldo realmente disponible, no del balance total. Para ejecución actual se requiere ONE-WAY, SINGLE-ASSET e ISOLATED. [Alcance LIVE](LIVE_MODE.md).
# Clasificación PAPER/LIVE auditada (30/09/2026)

La tabla de campo, entorno, fuente y editabilidad está en [la auditoría LIVE](LIVE_AUDIT_2026-09-30.md#configuración-por-contexto). `paperFeePct` y slippage PAPER no son tarifas de Binance ni parámetros LIVE. En LIVE, `liveFeeEstimatePct` es un piso conservador para costos futuros; la tasa taker se consulta por contrato cuando Binance responde y las comisiones cobradas vienen exclusivamente de `userTrades`. Los balances, filtros, tasas reales y funding realizado son datos de Binance de sólo lectura. El backend rechaza cambios a campos inaplicables o derivados, además de ocultarlos en la UI.
