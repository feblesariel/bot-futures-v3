# Configuración

V3 separa los límites del usuario de las decisiones autónomas. El usuario fija
cuánto capital y riesgo autoriza; el motor elige mercado, estrategia, dirección,
stop, tamaño y leverage dentro de esos límites. PAPER es el modo inicial.

## Primera ejecución y stablecoin

Una instalación nueva abre un asistente de primera ejecución. PAPER está seleccionado por seguridad. La **moneda de liquidación** puede ser USDC o USDT y determina simultáneamente el universo Futures y la unidad de capital, margen, riesgo, fees, funding y resultados. Con USDC, por ejemplo, BTCUSDC puede ser elegible y BTCUSDT queda fuera.

El filtro utiliza `contractType`, `status`, `quoteAsset` y `marginAsset` de ExchangeInfo oficial. No confía únicamente en el nombre del contrato. Cambiar la stablecoin exige motor STOPPED y cero posiciones abiertas; luego se descartan oportunidades anteriores y se reconstruyen universe, broad scan y Active Watch. Las instalaciones existentes migran con USDT para preservar el comportamiento previo.

## Capital y riesgo

- **Capital asignado**: máximo de equity que V3 puede administrar. El resto de
  la cuenta no se considera capital disponible.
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
- **Auto Compound**: usa el equity PAPER actualizado para dimensionar, sin
  superar capital asignado ni cambiar el porcentaje de riesgo.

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

Exige tendencia de timeframes mayores, estructura intacta, corrección real y
recuperación de momentum. La invalidación queda detrás del swing relevante más
un buffer ATR.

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
- `SCAN_INTERVAL_MS`: intervalo del broad scan.
- `POSITION_RECONCILIATION_MS`: intervalo de reconciliación financiera REST.
- `LIVE_AUTONOMOUS_ENABLED`: interruptor técnico adicional. Su valor por defecto
  es `false`; LIVE exige además pre-flight y confirmación explícita.

Los tokens/API keys se guardan cifrados desde la interfaz, no como texto visible
en `.env`. Consulte [PAPER](PAPER_MODE.md), [LIVE](LIVE_MODE.md) y
[riesgo de cartera](PORTFOLIO_RISK.md).
