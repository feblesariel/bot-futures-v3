# Trading Bot V3

Sistema exclusivo de Binance USD-M Futures: contexto válido, setup real, trigger simple, calidad medible y riesgo duro. LIVE real se utiliza como fase experimental, sin afirmar rentabilidad ni aumentar riesgo o leverage. Una instalación nueva comienza PAPER/STOPPED y requiere autorización explícita para LIVE.

El producto tiene una sola policy estratégica actual. `npm run setup` / `npm run db:init` crean directamente los defaults documentados aquí; no hay versiones estratégicas seleccionables ni pasos de migración. En Configuración → Estrategias se editan los parámetros de Retroceso en tendencia, Reversión a la media y Ruptura de rango mediante **Guardar cambios**. Cada posición conserva su `policySnapshot` efectivo y su fingerprint: modificar la configuración no altera retroactivamente las posiciones abiertas. Historial y Learning conservan sus contextos de medición, estrategia, régimen, dirección y PAPER/LIVE.

Configuración muestra metadata explícita y unidades para cada campo visible. Los flags estructurales TP, confirmationSeconds y cooldownMinutes RSI legacy se conservan por compatibilidad, pero se ocultan como controles: estructura/slope débiles puntúan, CLOSED 1m con trigger actual confirma y el cooldown es compartido por símbolo. MR usa midpoint congelado. El algorithm contract identifica las reglas obligatorias; no agrega controles Shadow.

## Inicio rápido

Ejecutá los comandos desde la raíz del proyecto. Necesitás **Node.js 20 o superior**, npm y MySQL instalado y en ejecución.

### 1. Primera instalación / después de actualizar

```bash
npm run setup
```

Seguí las indicaciones en una terminal interactiva. Setup verifica Node/npm, instala las dependencias de backend/frontend cuando faltan, cambian los manifests/locks o el árbol está incompleto, crea `backend/.env` si falta, genera los secretos iniciales, prepara MySQL, ejecuta `db:init`, compila el frontend y ejecuta doctor. Para crear la base y otorgar permisos puede pedir credenciales de un administrador MySQL. Conserva secretos, usuarios e historial existentes. `npm install` no ejecuta setup ni instalaciones anidadas mediante postinstall.

### 2. Crear el usuario inicial

El mismo `setup` solicita usuario/email y contraseña de la aplicación si todavía no existe un usuario. La contraseña debe tener **al menos 12 caracteres**. Si ya existe, conserva el acceso y omite su creación. Este usuario de login es distinto del usuario técnico MySQL.

El comando habitual después de actualizar sigue siendo:

```bash
npm run setup
```

### 3. Iniciar Trading Bot V3

```bash
npm start
```

Dejá esa terminal abierta. El servidor sirve la API y la interfaz compilada; iniciar el servidor no activa nuevas entradas de trading. Para operar, iniciá sesión, configurá Futuros y utilizá PLAY.


### 4. Abrir la aplicación

Abrí **http://localhost:3003** e iniciá sesión con el usuario creado. Si cambiaste `PORT` en `backend/.env`, utilizá ese puerto.

La navegación principal es: **Centro de mando → Mercados → Oportunidades → Historial → Configuración → Conexiones**. Historial concentra las operaciones propias cerradas del contexto actual; permite buscar contrato y filtrar estrategia, dirección, motivo de cierre y fecha/período UTC. Consulta 20 filas por página, con los cierres más recientes primero y el mismo detalle de posición. Su resumen visual muestra Operaciones, Ganadas, Perdidas y Win rate sobre todas las operaciones filtradas, no sólo la página. Ganadas usa `netPnl > 0` y Perdidas `netPnl < 0`; la API conserva `breakeven` para `netPnl = 0` exacto, independientemente del motivo de cierre, pero Historial no muestra ese contador. Win rate = ganadas / (ganadas + perdidas) × 100; sin operaciones decisivas muestra «—». Los netos faltantes cuentan en el total pero quedan sin clasificar. El `summary` de `/api/history` comparte filtros, contexto de medición y corte REPEATABLE READ con las filas.

### 5. Ejecutar checks básicos

Desde otra terminal en la raíz:

```bash
npm run doctor
npm run docs:check
git diff --check
```

`doctor` comprueba configuración, conexión MySQL, esquema, usuario inicial y build del frontend. Los otros dos comandos verifican documentación y formato del diff.

### 6. Detener el servidor

Presioná **Ctrl+C** en la terminal donde ejecutaste `npm start`. Si el bot está operando, detené primero nuevas entradas con STOP y verificá las posiciones abiertas: apagar el servidor no equivale a cerrarlas y suspende la gestión que depende del backend.

## 1. Qué hace

Trading Bot V3 analiza contratos perpetuos Binance USD-M Futures y decide automáticamente si existe una oportunidad válida LONG o SHORT. Después administra las posiciones propias, confirma sus cierres y registra el resultado.

**Universo → Scanner → Mercado/Features → Régimen → Estrategia → Confirmación → Opportunity → Score → Selección → Riesgo → Ejecución → Gestión → Cierre → Contabilidad/Learning.**

Cada etapa puede terminar en **NO TRADE**. Encontrar un contrato interesante, un setup o una señal confirmada no obliga a ejecutar.

Documentación canónica del flujo productivo de Futuros. Las tablas muestran **valores de fábrica del código actual**: la configuración guardada puede reemplazarlos. Una instalación nueva comienza en PAPER, detenida y sin capital asignado. Cada decisión y posición conserva evidencia de la política utilizada.

## 2. Arranque del bot

**PAPER** usa mercado real y fondos simulados; **LIVE** envía órdenes reales a Binance. Entorno y capital autorizado se configuran antes de iniciar. PAPER no necesita credenciales privadas.

**Paridad de admisión:** con mercado, Opportunity, policy, Learning, estado financiero y capacidades de contrato/cuenta equivalentes, ambos entornos atraviesan la misma lógica estratégica y `prepareEntryAdmission`. Comparten revalidación, Score, viabilidad bruta/neta, Risk, sizing, leverage, filtros públicos, depth y cantidad final autorizada. `prepareAdmissionPlan` reserva los mismos costos conservadores; no existe una preparación de quantity exclusiva de PAPER. La bifurcación financiera ocurre después del último check: POST Binance en LIVE o escritura atómica del fill simulado en PAPER. Cada adaptador puede preparar su transporte/intent antes de ese check, pero no adquirir exposición.

Las ramas previas que permanecen son restricciones propias de cuenta: saldo/ledger de cada entorno, separación de Learning, credenciales y habilitación LIVE, exposición externa, conciliación/órdenes reales pendientes y brackets autenticados. Los brackets y una fee conocida superior al piso son inputs de capacidades, consumidos por la misma autoridad; PAPER no consulta una cuenta privada para inventarlos. Sin esos inputs equivalentes no se promete igualdad de límites de cuenta. La suite `backend/test/parity.test.js` normaliza estos inputs y compara decisiones completas, incluyendo rechazos. Esto no garantiza igualdad de fills ni rentabilidad.

La stablecoin de liquidación puede ser **USDT o USDC**, con USDT como referencia predeterminada. Sólo se buscan contratos cotizados y marginados en la moneda elegida. Cambiar de stablecoin no garantiza que existan contratos elegibles.

Al arrancar el backend carga la configuración y recupera posiciones propias persistidas. En LIVE intenta conciliar la cuenta por REST; en PAPER retoma el seguimiento de posiciones abiertas. Restaura cooldowns desde cierres guardados. **El proceso arranca detenido para nuevas entradas**, aunque sigue gestionando posiciones protegidas cuando dispone de datos actuales.

Al pulsar PLAY verifica autorización y policy, pasa a STARTING y prepara scanner, REST y WS de Active Watch y posiciones abiertas. Espera el mismo quorum de contextos frescos que exige runtime (mayoría estricta), luego prepara/espera conciliación confirmada y valida Binance privado, capital y riesgo. Reutiliza el intento de conciliación en curso; si faltan fills históricos reintenta con la cadencia existente dentro del presupuesto del watchdog (180 segundos), sin pases concurrentes ni autorización de entradas. Un bloqueo real conserva su evidencia y un timeout no libera un intento todavía en curso. Sólo RUNNING admite entradas; cada símbolo debe pasar además sus propios controles de frescura y el gate final pre-POST.

El **lease** garantiza que un solo proceso tenga ownership operativo de la base. Perderlo bloquea acciones financieras; recuperar una conexión no prueba que siga siendo dueño. Una posición externa tampoco se convierte automáticamente en posición administrada.

STOP detiene nuevas entradas; **no cierra por sí mismo las posiciones existentes**.

**Seleccionar entorno no equivale a PLAY.** Configuración usa `PUT /api/config` con modo, revisión y confirmación explícita al seleccionar LIVE. Requiere STOPPED, ninguna transición concurrente y ninguna posición propia abierta o pendiente en el entorno que se abandona; se revalida dentro de la transacción antes de persistir. Las posiciones del entorno destino se conservan. Se seleccionan su policy y stablecoin guardadas, sin copiar capital, crear/resetear cuentas o mediciones, borrar historia, conciliar Binance ni autorizar de nuevo la asignación existente. Editar capital es una acción separada y conserva su validación Binance; iniciar LIVE conserva todos los gates de PLAY, credenciales, conciliación, capital y Risk. Un bloqueo Risk del entorno destino no se elimina por seleccionarlo.

Los modales **Iniciar Futures PAPER/LIVE** comparten `FuturesStartSummary`, con la estructura compacta canónica de PLAY LIVE: sólo Capital, Perfil de riesgo y Riesgo por operación, tomados de la policy del entorno activo. Comparten el contenedor histórico `live-start-modal`, grid, espaciados, footer y responsive; PAPER no agrega detalles financieros, timestamp ni reinversión en este modal. LIVE conserva su advertencia, acknowledgement y copy de inicio históricos. El modal **Cambiar Futures a PAPER/LIVE** confirma sólo la selección y muestra errores estructurados propios, sin alterar los mensajes de inicio LIVE ni iniciar el motor.

### Cambios de perfil con posiciones abiertas

Para cambiar el perfil de riesgo, usá **STOP → Configuración → elegir perfil → Guardar → PLAY**. Guardar policy requiere **STOPPED (Detenido)** y ninguna transición en curso; **PAUSED (Pausado) no alcanza**. PAUSE suspende entradas y conserva scanner/seguimiento; STOP detiene el scanner periódico, descarta oportunidades runtime y mantiene suscritos los símbolos de posiciones propias protegidas. Ambos mantienen su gestión con mercado fresco y ownership válido; no cierran posiciones por sí mismos. STOP no apaga el servidor.

Cada posición conserva en DB su **`policySnapshot` de entrada**, también tras un restart. Cambiar el perfil no recalcula entrada, cantidad inicial/restante, nocional, margen, leverage, riesgo inicial, `plannedRiskUsd`/riesgo actual, SL inicial/actual ni TP. ExitManager usa el snapshot de esa posición para parcial, break-even, trailing y time stop, no la policy global nueva. Estos valores pueden seguir evolucionando por la gestión normal y los precios recibidos mientras el motor está detenido; no se congelan hasta PLAY.

El nuevo perfil define admisión, sizing y techo de leverage de **futuras entradas**, que guardan su propio snapshot. Las posiciones existentes siguen contando frente a los límites actuales: cantidad, margen y riesgo abierto (`plannedRiskUsd`, actualizado por parciales/protección; no se vuelve a calcular como porcentaje del nuevo preset).

- **Moderado → Agresivo:** tres posiciones conservan sus condiciones y pasan a consumir capacidad bajo el máximo de cuatro posiciones y riesgo total del 3% (antes tres y 1,5%). Puede admitirse una cuarta sólo si cumple todos los controles; PLAY no la crea automáticamente ni fuerza leverage 5×.
- **Agresivo → Moderado:** no se liquidan, redimensionan ni mueven stops automáticamente para cumplir el nuevo perfil. Si el riesgo total alcanza/supera el nuevo presupuesto, Risk bloquea todas las nuevas entradas. El máximo de posiciones también impide agregar otra al alcanzarlo. Dirección, estrategia y correlación se comprueban **para cada candidata**: bloquean entradas que consuman un presupuesto agotado, sin imponer necesariamente un bloqueo global a otros grupos con capacidad. Un perfil más restrictivo también puede activar límites de pérdidas/drawdown.

En **PAPER**, PLAY puede dejar el motor RUNNING con entradas bloqueadas por Risk, manteniendo la gestión existente. En **LIVE**, un bloqueo global `RISK_LOCKED` hace fallar el preflight de PLAY (`RISK_UNLOCKED`); las posiciones protegidas siguen gestionadas con el backend activo, aunque el motor continúe detenido para entradas. Cambiar perfil y reiniciar el proceso son operaciones distintas: el recovery conserva snapshots y aplica las precauciones de downtime descritas en la sección 22.

## 3. Universo y scanner

El universo incluye contratos **PERPETUAL**, en estado **TRADING**, cuyo quote asset y margin asset coincidan con la stablecoin elegida. El volumen es el volumen cotizado de las últimas 24 horas.

Los identificadores de contrato se validan por pertenencia exacta al metadata oficial `exchangeInfo`, reutilizando el cache de filtros que carga el scanner. Se admiten símbolos Unicode sin transliterarlos ni normalizarlos; los parámetros REST y segmentos de WebSocket se codifican para transporte. Símbolos desconocidos, controles o delimitadores inseguros se rechazan antes de consultar el contrato. Esta validación es común a PAPER/LIVE y no sustituye ni relaja los gates de depth, economics o filtros del contrato.

| Parámetro | Valor de fábrica | Función |
| --- | --- | --- |
| Stablecoin | USDT; admite USDC | Define contratos y liquidación |
| Top N | 100 | Máximo de elegibles para análisis amplio, por prioridad técnica; configurable hasta 100 |
| Active Watch / Watch N | 25 | Máximo seleccionado para seguimiento activo; configurable hasta 25 y nunca mayor que Top N |
| Intervalo de scanner | 3 minutos | Renueva universo/ranking; mínimo operativo 1 minuto |
| Volumen mínimo 24 h | 5.000.000 de la stablecoin | Piso configurable desde 5M; filtro barato del universo |
| Spread máximo | 0,12% | Diferencia bid/ask respecto de su punto medio |
| Residencia en Watch | 10 minutos | Reduce rotación innecesaria |
| Blacklist / whitelist | Vacías | Blacklist excluye; whitelist no vacía restringe símbolos |

Blacklist tiene prioridad sobre whitelist. Universe liquidity exige volumen cotizado 24 h ≥ 5M, spread ≤ 0,12%, funding absoluto ≤ 0,002, precios/cantidades válidos, timestamps frescos y filtros Binance utilizables. El volumen diario no demuestra profundidad ejecutable. Se obtienen datos en batch, sin consultas por símbolo para este filtro.

| Etapa | Significado |
| --- | --- |
| **Universo** | Todos los perpetuos activos de la stablecoin |
| **Elegibles** | Cumplen datos/filtros, volumen, spread, funding y listas |
| **Top N** | Elegibles ordenados por prioridad técnica barata, hasta el máximo configurado |
| **Analizados** | Contratos del Top N con datos suficientes para calcular contexto/prioridad |
| **Seguimiento activo** | Hasta Watch N seleccionados para evaluar setups con actualizaciones de mercado |
| **Oportunidades** | Tesis con condiciones de setup que comienzan evaluación; no equivalen a trades |

Los contratos con posiciones abiertas siguen suscritos para gestión; el total de suscripciones puede superar Watch N.

La selección previa de Top100 usa spread (40%), actividad por cantidad de trades 24 h (20%), rango de precio 24 h útil (25%) y liquidez suficiente (15%). El volumen deja de aportar prioridad por encima de 20M; el desempate es por símbolo. Es un ranking técnico de atención, separado del Strategy Score. Tras hidratar cuatro timeframes, Active Watch considera régimen, proximidad al setup, ATR y actividad actuales. Mantiene residencia 10 minutos y permite reemplazo si el residente queda más de ocho puntos por debajo del corte.

Active Watch reserva hasta **4 de 25** lugares para RANGE genuinos con Mean Reversion elegible y cuatro timeframes completos. Para Watch menor usa `ceil(WatchN × 4 / 25)`, limitado por candidatos disponibles. Selecciona esa cobertura por ranking y residencia dentro de RANGE; completa todos los lugares restantes por ranking/residencia general. Los espacios no usados vuelven al pool general y RANGE puede ganar lugares adicionales por mérito. La residencia y tolerancia de ocho puntos se aplican dentro de cada pool: al introducir la cobertura puede desplazar residentes TREND, sin ampliar Watch25. No reclasifica regímenes ni cambia filtros. Contratos explícitamente inelegibles o sin estrategias elegibles quedan fuera. Las posiciones y episodios activos conservan sus suscripciones independientes.

Execution liquidity: inmediatamente antes de una nueva entrada PAPER o LIVE se consulta un único order book de 20 niveles. Exige libro fresco y ordenado, spread dentro del mismo límite y orden ≤ 10% de la profundidad visible dentro de un deslizamiento adverso máximo de 0,12% (o el spread máximo configurado si es menor). Comprueba también el VWAP estimado frente al precio de referencia y revalida la oportunidad después de la consulta. Cantidad, minNotional, tickSize, stepSize y controles post-fill siguen usando los filtros/riesgo existentes. Este preflight estima ejecución; el libro puede cambiar antes del fill. No se consulta profundidad de todos los mercados ni se modifica gestión de posiciones abiertas.

GET /api/scanner y el evento estructurado SCAN_COMPLETED exponen descartes por status/settlement, datos, volumen, spread, funding y listas, además de duración, CPU/memoria y análisis fallidos. Los descartes principales son mutuamente excluyentes por primer gate fallido; cada mercado conserva todos sus motivos en exclusionReasons. Analizados cuenta únicamente evaluaciones con datos válidos, no intentos fallidos. Los ciclos se serializan, sin solaparse.

La hidratación conserva cuatro workers de símbolos y cuatro timeframes por símbolo: Top100 requiere 400 consultas de 120 velas, con hasta 16 requests REST simultáneas. El seguimiento mantiene hasta 25 streams de mercado, más los contratos de posiciones abiertas que no estén ya en Watch. Ampliar cobertura no aumenta los límites de riesgo ni garantiza más operaciones.

**Watch Priority** suma componentes normalizados entre 0 y 100, con estos pesos:

| Componente | Peso | Referencia actual |
| --- | --- | --- |
| Liquidez | 20% | Calidad 75–100 entre 5M y 20M/día; saturada en 20M |
| Spread | 15% | `100 × (1 − spreadPct / 0,12)`, acotado a 0–100 |
| Volatilidad | 15% | ATR5m > 0,08% y < 3%: 90; fuera de esa banda y < 5%: 55; resto: 15 |
| Claridad de régimen | 20% | Confidence |
| Proximidad al setup | 20% | Cercanía a condiciones de estrategias habilitadas |
| Funding | 5% | `100 × (1 − abs(funding) / 0,002)`, acotado a 0–100 |
| Actividad de volumen | 5% | `volumeRatio 5m × 60`, acotado a 0–100 |

Se ordena por suma ponderada y desempata por símbolo. Durante la residencia conserva contratos que queden a no más de **8 puntos** del corte; completa lugares por ranking. Las escalas de spread/funding de Watch son fijas aunque cambien los filtros.

**Watch Score no es probabilidad de ganar ni es el Score de entrada.** Decide dónde prestar atención.

## 4. Market data y timeframes

| Timeframe | Uso | ¿Debe estar cerrado? | Antigüedad máxima de actualización |
| --- | --- | --- | --- |
| 1m | Certificado de aceptación, reclaim, continuación o reversión | Sí; sólo cierres observados después del milestone | Stream actual ≤ 60s; certificado recibido ≤ 120s |
| 5m | RSI, momentum, volumen, rango conocido y precio actual de gestión/entrada | No en PERSISTENCE; puede ser intrabar | 60 segundos por defecto |
| 15m | Estructura, rango, ATR y stop | No; puede incluir vela abierta | 35 minutos |
| 1h | Tendencia, calidad y correlaciones | Sí | 130 minutos |
| 4h | Contexto direccional mayor | Sí | 9 horas |

Carga **120 velas por timeframe mediante REST** y necesita al menos **60 utilizables**. Sólo 1h/4h excluyen obligatoriamente velas abiertas. El seguimiento activo recibe WS de velas 5m; scanner vuelve a hidratar contexto por REST.

Features incluye EMA20/50, RSI14, ATR14, ROC de cinco velas, volumen relativo, rango, swings, eficiencia direccional y ATR relativo. Con datos faltantes o inválidos no fuerza una señal.

En modo configurable **CANDLE_CLOSE**, el disparador usa 5m cerrada; la ejecución revalida igualmente mercado y precio actuales. En el modo predeterminado el volumen intrabar se ajusta al tiempo transcurrido y sólo es fiable después de **60 segundos**; una vela cerrada ya es fiable. Durante ese primer minuto se utiliza el volumen de la última 5m cerrada, si está disponible; no se extrapolan los primeros segundos.

Datos stale, recuperación en curso o contextos incompletos bloquean entradas del símbolo afectado y reinician su confirmación. `SYMBOL_STALE` identifica un símbolo; `PARTIAL_MARKET_STALE`, varios; `GLOBAL_MARKET_STALE`, toda la fuente o incertidumbre del reloj. La admisión global exige una **mayoría estricta de símbolos íntegros** de la unión Watch + posiciones: sin esa mayoría (incluido el empate), se degrada el motor y se bloquean todas las entradas. Es un quórum mínimo de evidencia independiente, no un porcentaje ajustado a Watch25. Conservar el quórum permite continuar sólo en símbolos íntegros; nunca habilita el símbolo stale. Una incertidumbre global del reloj bloquea aunque exista mayoría.

Con 25 símbolos, 13 íntegros frente a 12 stale cumplen el quorum; 12 frente a 13 bloquean globalmente. Si posiciones adicionales llevan el total a 26, un empate 13/13 también bloquea. Los símbolos de posiciones siguen suscritos y su gestión requiere datos propios frescos.

`MARKET_INACTIVITY` significa falta de datos aceptados durante el umbral 5m existente (60 s); ping/pong y mensajes recibidos prueban transporte, **no** renuevan datos de mercado. `TRANSPORT` requiere close/error/timeout de handshake (4 s) o de pong: tras 60 s sin evidencia de transporte se envía un ping real y se conceden 60 s para confirmar liveness. Sólo un fallo de transporte reemplaza el socket afectado y rehidrata sus cuatro contextos. Backoff por símbolo: 15 s exponencial, máximo 5 min. REST nunca certifica por sí solo un stream WS recuperado: se exige un nuevo dato WS válido. `CONTEXT_EXPIRED` refresca únicamente los contextos REST vencidos (15m: 35 min; 1h: 130 min; 4h: 9 h), sin cerrar WS 5m. El watchdog sigue en 1 s; el reciclado programado conserva su intervalo y rota sockets individualmente. No se agregan subscriptions por una recuperación concurrente; tokens descartan callbacks anteriores.

`marketFresh` representa el quórum global; `market.allSymbolsFresh`, `market.health`, `market.symbols`, `socketCount`, `subscriptionCount` y contadores distinguen salud parcial y recuperación selectiva. Events registra transiciones con símbolo, causa, timeframes, último mensaje, último dato válido, edades, inicio y recuperación; no cada tick. No se agrega rotación extraordinaria del Watch. Los símbolos de posiciones abiertas permanecen suscriptos; ExitManager usa sus propios precios frescos y conserva el stop confirmado sin estructura fresca. Los SL/TP LIVE aceptados siguen en Binance; los PAPER dependen del backend y precios actuales.

Antes de un POST LIVE de ENTRY, `prepareEntryAdmission` relee ownership, Decision/intents y cartera con las validaciones de riesgo existentes. `BinanceService.sendEntry` prepara hora, firma y lease; `dispatchEntry` verifica sincrónicamente motor RUNNING, epoch/admission, contexto/freshness, Opportunity vigente, blockers de conciliación/riesgo y liquidez. Repite la verificación cuando DNS/TLS terminaron y despacha HTTP en el mismo turno, sin awaits intermedios. ENTRY usa un adaptador HTTPS firmado porque el SDK espera hora/firma internamente. Un rechazo previo produce **ZERO POST**, intent `NOT_SENT` y posición provisional `ENTRY_FAILED` sin exposición ni cierre. Un fallo posterior al despacho conserva la resolución ambigua por el mismo clientOrderId, sin repetir POST. Protecciones/cierres conservan su transporte y permisos existentes. Estos cambios requieren cargar el backend actualizado para tener efecto; modificar archivos no actualiza el proceso LIVE ya iniciado.

## 5. Régimen

| Régimen | Condiciones actuales |
| --- | --- |
| TREND_UP | EMA20 > EMA50 y slope positivo en 1h, separación/eficiencia principal suficientes, sin oposición fuerte 4h |
| TREND_DOWN | EMA20 < EMA50 y slope negativo en 1h, separación/eficiencia principal suficientes, sin oposición fuerte 4h |
| RANGE | Sin tendencia principal válida ni veto fuerte, pendientes absolutas < 0,25% en 1h y < 0,5% en 4h, percentil ATR < 85 |
| UNCERTAIN | Contexto incompleto, dirección principal débil fuera de RANGE u oposición fuerte 4h |

La pendiente compara EMA20 actual con cuatro velas atrás. La claridad actual usa:

`separaciónTF = abs(EMA20 − EMA50) / ATR del timeframe`

`eficienciaTF = desplazamiento neto / suma de movimientos absolutos de cierre en 21 velas`

`calidadTF = 50 × separaciónTF / (1 + separaciónTF) + 50 × eficienciaTF`

La dirección principal **1h** requiere separación ≥ **0,20 ATR**, eficiencia ≥ **max(0,20 de régimen; 0,10 del piso principal)** y slope con signo favorable. Las features 1h/4h deben seguir completas y frescas. En TREND, regimeQuality = 0,80 × calidad1h + 0,20 × contexto4h: contexto4h usa su calidad si EMA/slope acompañan, o 25 si es neutral/débil/incierto sin oposición fuerte. RANGE/UNCERTAIN usan la media de ambas calidades; UNCERTAIN limita confidence a 40, e incompleto vale 0.

Para LONG, 4h veta sólo si EMA20 < EMA50, slope ≤ −0,25%, separación ≥ 0,40 ATR, eficiencia ≥ 0,35 y calidad4h ≥ 40 simultáneamente. SHORT aplica el espejo. Son referencias obligatorias del algorithm contract, reutilizando indicadores existentes. 4h neutral/débil/incierta sin ese veto permite evaluar y reduce calidad. Clasificación y admisión final comparten esta autoridad. regimeMinTimeframeEfficiency conserva su nombre por compatibilidad, pero se aplica a **1h**.

**Confidence mide claridad/calidad del contexto; no es probabilidad de ganar.**

| Volatilidad | Umbral sobre 1h |
| --- | --- |
| HIGH / HIGH_VOLATILITY | Percentil ATR ≥ 85 o ATR/precio ≥ 5% |
| LOW / LOW_VOLATILITY | Percentil ATR ≤ 20, si no cumple HIGH |
| NORMAL | Resto |

Por defecto el percentil compara **ATR relativo (ATR/precio)** actual con hasta 60 observaciones relativas de su historia. Desactivar esa opción utiliza el percentil alternativo del cálculo de features.

## 6. Selector de estrategias

| Régimen | Estrategias habilitables |
| --- | --- |
| RANGE | Mean Reversion LONG o SHORT según RSI |
| TREND_UP | Trend Pullback LONG; Breakout LONG |
| TREND_DOWN | Trend Pullback SHORT; Breakout SHORT |
| UNCERTAIN | Ninguna |

Cada estrategia debe estar habilitada. **HIGH_VOLATILITY permite Trend Pullback y Breakout** con dirección 1h válida y sin veto fuerte 4h. Continúan setup, micro, stop, RR, economics, Score, Risk y ejecución. La volatilidad influye en calidad y conserva el multiplicador financiero existente. Mean Reversion permanece bloqueada en HIGH_VOLATILITY, evitando reversión contra expansión direccional. UNCERTAIN no habilita estrategias.

## 7. Mean Reversion

RSI detecta el extremo y arma un episodio; el precio dispara la entrada. Flujo: RANGE → EXTREME_ARMED → WAITING_REVERSAL → rechazo direccional 1m cerrado → ruptura de su high (LONG) o low (SHORT) → revalidación final. HIGH_VOLATILITY bloquea nuevas entradas. La recuperación RSI es evidencia descriptiva, nunca confirmación suficiente ni requisito final.

| Parámetro | Valor de fábrica |
| --- | --- |
| RSI | Período 14 sobre 5m |
| Sobrecompra / sobreventa | ≥ 68 / ≤ 32 |
| RSI dinámico | Activado |
| SHORT medio / extremo | ≥ 74 / ≥ 80 |
| LONG medio / extremo | ≤ 26 / ≤ 20 |
| Recuperación normal / media / extrema | 5 / 7 / 9 puntos de RSI |
| Recuperación fija si dinámico está desactivado | 5 puntos de RSI |
| Vigencia del extremo | 15 minutos desde armado |
| Cooldown compartido | 10 min tras TP/trailing/BE/protegido; STOP_LOSS y TIME_STOP 20 min de fábrica |
| Buffer de stop | 0,35 × ATR15m |
| Target | Midpoint del rango válido: `(rangeLow + rangeHigh) / 2` |

En LONG guarda RSI mínimo; en SHORT, máximo. Un extremo más profundo actualiza evidencia sin renovar la vigencia original. Los trails dinámicos 5/7/9 se conservan para descripción/calidad; no autorizan una operación.

Después del extremo espera una vela 1m completamente cerrada cuya apertura sea posterior o igual al armado. Debe ser alcista LONG o bajista SHORT. Guarda su high/low; sólo un precio ejecutable actual que supere/perfore ese trigger puede avanzar. No se exige otra espera temporal después de esa confirmación. La vigencia RSI original es distinta del TTL de Opportunity.

Mean Reversion exige además `rangePosition = (precio5m actual − rangeLow15m) / (rangeHigh15m − rangeLow15m)`. Rango y números deben ser válidos, con amplitud positiva. **LONG ≤ 0,40; SHORT ≥ 0,60**; el precio debe permanecer dentro del rango. Es un HARD viability gate, no otra penalización de Score. Se recalcula inmediatamente antes de ejecutar y guarda `rangeLow`, `rangeHigh`, `rangePosition` y timestamp en la evidencia final, conservando el timestamp original del candidato RSI.

Con extremos recientes de las cinco velas 15m anteriores a la última:

`stop LONG = min(mínimo reciente − 0,35 × ATR15m, entrada − ATR15m)`

`stop SHORT = max(máximo reciente + 0,35 × ATR15m, entrada + ATR15m)`

`target = (rangeLow + rangeHigh) / 2`

El midpoint debe quedar del lado correcto de la entrada y pagar R:R bruto y neto ≥ 1,5. Si no, se rechaza: no aleja el target ni acerca el stop para fabricar RR. Un cambio de los límites del rango invalida el episodio. El antiguo control targetR de MR deja de formar parte de la policy canónica.

| Estado del ciclo RSI | Significado |
| --- | --- |
| WAITING_RESET | Espera salir de zona; no arma un extremo ya existente al iniciar |
| IDLE | Listo para un nuevo cruce hacia sobrecompra/sobreventa |
| EXTREME_ARMED | Guarda el extremo y espera rechazo de precio |
| WAITING_REVERSAL / REVERSAL_CONFIRMED | Subestado persistido del episodio: vela cerrada y cruce de trigger |
| EXTREME_EXPIRED_WAITING_RESET | Venció; debe salir de su zona antes de rearmar |
| POSITION_OPEN | Posición propia abierta; no reutiliza candidato |
| COOLDOWN | Espera tras cierre; luego exige reset |

Régimen incompatible, rango nuevo, invalidación estructural o expiración terminan el episodio. Un restart recupera la evidencia persistida, pero exige observación nueva y fresca para ejecutar; no infiere confirmaciones durante downtime. Una operación consume el candidato.

## 8. Trend Pullback

La admisión conserva tendencia → corrección → recuperación → continuación. Estructura 15m **favorable exclusiva** (HL LONG sin LH; LH SHORT sin HL) aporta bonus fuerte de Score. **Ambos flags o ninguno** son ambigüedad no contraria y permiten continuar con menor calidad; un **swing exclusivamente contrario** rechaza (PULLBACK_STRUCTURE_CONTRARY). No se exige fallback EMA50.

Slope EMA20 15m favorable fuerte mejora calidad; débil, cero o apenas adverso penaliza momentum. Se rechaza si slope × signoDirección < −0,05%, o si no es numérico (PULLBACK_LOCAL_MOMENTUM_CONTRARY). Se verifica en detección y admisión final con features frescas. viabilityEvidence.setup conserva slope, ambos flags, exclusividad, oposición y rol de calidad. Los cuatro flags TP legacy no reactivan los gates anteriores ni modifican snapshots de posiciones abiertas.

La detección inicial usa el contexto 15m correspondiente. En aprobación y revalidaciones pre-entry, incluida la última comprobación antes del POST LIVE, la distancia se calcula como `abs(currentExecutablePrice - EMA20_15m) / ATR15m`, usando la referencia actual 5m que también actualiza `entryReference`. EMA20 y ATR se conservan tal como fueron calculados en el contexto 15m hidratado: no se proyectan con un precio aislado. Si la distancia supera 1,00 ATR, se rechaza con `REJECTED_SETUP_NO_LONGER_VALID` y no se envía el POST.

La evidencia existente `viabilityEvidence.setup` registra `currentExecutablePrice`, `distancePriceReference`, `priceSource`, `ema20_15m`, `atr15m`, `emaDistanceAtr15m` y `emaDistanceResult` (PASS/FAIL del gate de distancia). Distingue `contextReceivedAt` (recepción real del contexto 15m, `lastUpdated`), `recomputedAt` (recomputación de features, `observedAt`) y `evaluatedAt` (validación). Recomponer features no rejuvenece la recepción del contexto ni cambia el límite de freshness existente.

Busca corrección y recuperación a favor de tendencia. **Sí exige un retroceso histórico observado por el bot**: cercanía a EMA20 no alcanza.

| Condición | Regla de fábrica |
| --- | --- |
| Tendencia principal 1h | TREND_UP LONG; TREND_DOWN SHORT; 4h como contexto/veto fuerte |
| Estructura 15m | Favorable suma calidad; ambigua penaliza; exclusivamente contraria rechaza |
| Distancia absoluta pre-entry del precio ejecutable a EMA20 15m | ≤ 1,00 × ATR15m |
| Profundidad observada de corrección | ≥ 0,25 × ATR15m |
| Duración hasta recuperación | ≥ 15 segundos; recuperación posterior al inicio |
| Vigencia de recuperación | Máximo 10 minutos desde el evento real |
| Slope EMA20 15m | Débil penaliza calidad; claramente contrario rechaza |
| Precio 5m frente a EMA20 5m | Por encima LONG; por debajo SHORT |
| ROC5 | Positivo LONG; negativo SHORT |
| RSI14 5m | Referencia de calidad: 48 LONG / 52 SHORT; no bloquea por sí solo |
| Volume pace 5m | Piso 0,08; referencia de calidad 0,35 |
| Stop | Extremo reciente 15m con buffer 0,45 ATR; al menos 1 ATR desde entrada |
| Target | 2,0R |

Higher Low compara mínimos de las cinco velas anteriores a la última con las cinco precedentes; Lower High compara máximos. El cierre 15m debe seguir del lado válido del extremo reciente. Stop estructural, proximidad máxima y recovery son hard viability; ausencia de swing perfecto sólo reduce calidad.

Mide corrección desde un extremo local observado y exige recuperación posterior de precio/momentum. Descarta traza ante gap de observación > 5 minutos o al cumplir 4 horas desde inicio de corrección. Una profundización nueva exige una recuperación posterior válida.

`stop LONG = min(mínimo reciente − 0,45 × ATR15m, entrada − ATR15m)`

`stop SHORT = max(máximo reciente + 0,45 × ATR15m, entrada + ATR15m)`

Después de RECOVERY_VALID, Trend Pullback espera una vela 1m CLOSED direccional posterior a recovery y guarda high LONG / low SHORT. Sólo la ruptura con precio ejecutable actual confirma MICRO_CONTINUATION. Revalida dirección/eficiencia/separación 1h, veto 4h, oposición 15m, pullback, distancia EMA, ROC, Score, economics, liquidez y Risk. EMA20 slope5m es exclusivamente telemetría: no es hard gate.

Persiste vela/trigger/cruce, recovery→micro/fill, slope5m, distancia EMA20_5m, volume pace, rango 5m conocido/ATR y margen HL/LH normalizado por ATR15m cuando hay estructura suficiente. Stop, target 2R y gestión TP se conservan.

El recovery de Trend Pullback conserva el timestamp del evento observado, también al reconstruir evidencia. Después de 10 minutos se invalida la tesis con `PULLBACK_RECOVERY_EXPIRED`: una continuación del mismo episodio no crea otra Opportunity. Una corrección y recuperación nuevas permiten un episodio fresco; no se modifican posiciones abiertas.

## 9. Breakout

Rompe un rango comprimido **a favor de la dirección principal 1h, con 4h como contexto/veto fuerte**, con participación y momentum direccional; evita perseguir una ruptura excesivamente extendida. Expansión ATR y cuerpo siguen graduando calidad sin nuevos pisos duros. El cierre favorable conserva el piso viable 0,25 y la referencia de calidad 0,60.

| Parámetro | Regla de fábrica |
| --- | --- |
| Rango 15m | Máximo/mínimo de 20 velas anteriores a la última |
| Compresión | Media high−low de últimas 5 del rango / media de las 15 anteriores ≤ 1,10 |
| Dirección | LONG rompe máximo; SHORT rompe mínimo, compatibles con régimen |
| Volume pace 5m | Piso 0,08; referencia de calidad 0,80 |
| Expansión ATR 5m | Referencia de calidad: ATR14 / media de 20 ATR anteriores = 0,90 |
| Cuerpo de vela 5m / rango de vela | Referencia de calidad 0,40 |
| Ubicación direccional del cierre | HARD floor ≥ 0,25; referencia de calidad 0,60: LONG cerca de máximo; SHORT cerca de mínimo |
| ROC5 | Acompaña dirección |
| Extensión desde nivel roto | HARD floor ≥ 0,15 y máximo ≤ 1,50 × ATR5m |
| Stop | Nivel roto ∓ 0,50 × ATR15m |
| Target | 2,0R |

El episodio espera ACCEPTANCE o RETEST_RECLAIM. Acceptance requiere una vela 1m completamente cerrada posterior a detección, direccional y con cierre más allá del nivel. Retest reutiliza la extensión mínima existente: regreso a ≤ 0,15 ATR5m o cruce breve del nivel; no crea una tesis nueva. Luego espera vela 1m de reclaim más allá del nivel y ruptura actual de su high LONG / low SHORT. Nunca ejecuta al close histórico de confirmación.

Si el **high−low conocido de la vela 5m actual / ATR5m > 2**, bloquea acceptance directa con `BREAKOUT_OVEREXPANDED_RETEST_REQUIRED`. Sólo retest/reclaim puede entrar. Recalcula inmediatamente antes de admisión; no usa extremos finales futuros ni aplica esta regla a TP/MR. Acceptance CLOSED 1m válida y trigger actual no requieren retest ni otra espera si no hay sobreexpansión. Conserva TTL, dedup, Score, Risk, stop, target 2R y todos los exits BO.

Un nuevo rango/nivel, stop atravesado, contexto incompatible o TTL invalidan/expiran el episodio. Un regreso al nivel es parte posible del retest. Participation/ROC/close-location se vuelven a exigir antes de entry; una pérdida transitoria mientras espera no genera otro UUID del mismo episodio.

## 10. Opportunity / episodio

Una **Opportunity representa una tesis de trading**, separada de sus evaluaciones. Ejemplo: **NIGHTUSDT → Trend Pullback → LONG** en una misma tendencia y corrección observadas.

Su identidad distingue entorno, stablecoin, contrato, estrategia y dirección. Su estructura distingue tendencia/retroceso en Pullback, candidato RSI en Mean Reversion y nivel/contexto en Breakout.

En el mismo episodio **no crea nuevas filas aunque cambien UUID de señal o cycleId**. Puede perder confirmación, rearmarse, cambiar score y revalidarse conservando la fila. Mantiene detección, ciclo y vencimiento originales: rearmar no concede otros cinco minutos.

En Breakout la estructura canónica es **régimen + dirección + nivel roto + límites del rango 15m**, normalizados al tick del contrato. El timestamp de inicialización al reiniciar Node, UUID, cycleId y Score no crean estructura nueva. Regresar al nivel puede formar parte del retest; no equivale por sí solo a reset. La clave determinista y el índice único conservan una sola Opportunity por episodio.

**Una observación no es una Opportunity nueva.** Cooldown sigue siendo un control de admisión: puede dejar un único resultado terminal de una tesis real, pero siguientes observaciones del mismo episodio no generan filas ni rechazos repetidos. Una fila terminal nunca revive; un episodio estructuralmente nuevo crea otra fila y su propio TTL.

| Estado activo | Significado |
| --- | --- |
| DETECTED | Setup observado o confirmación reiniciada |
| WATCHING | Evaluación, incluso con score insuficiente mientras siga vigente |
| READY | Riesgo/sizing aprobados para avanzar a ejecución |

Termina por ejecución, expiración real, invalidación estructural, contexto incompatible o reset real de estrategia. Rechazos definitivos de admisión/riesgo también pueden dejar resultado terminal. Una fila terminal no se reactiva ni se duplica por el mismo setup: **sólo un episodio nuevo permite otra Opportunity**.

Una ejecución en vuelo conserva ownership del episodio; una observación tardía no reemplaza su señal ni borra el vínculo con la posición.

## 11. Confirmación

La confirmación es **una estructura 1m CLOSED válida → trigger actual → admisión final → ENTRY**. Se elimina el debounce adicional como gate. confirmationSeconds permanece legible en policies antiguas, sin otra espera. confirmationMode=CANDLE_CLOSE sigue eligiendo la fuente 5m del setup; esa vela no sustituye micro 1m. La micro debe cerrar en el exchange, abrir después o al milestone, recibirse y no ser futura; una recepción de más de 120 segundos o stream 1m stale no autorizan. Freshness, ownership, stop, economics y Risk después de awaits siguen obligatorios.

| Estrategia | Qué debe mantenerse |
| --- | --- |
| Mean Reversion | RANGE, extremo vigente, rechazo 1m cerrado y cruce de reversal trigger; midpoint viable |
| Trend Pullback | Tendencia, corrección/recuperación demostradas, estructura no contraria/distancia, momentum y volumen fiable |
| Breakout | Nivel vigente, ruptura sin exceso de extensión, compresión, participación mínima y momentum direccional |

Todas requieren features numéricas válidas, régimen compatible, stop no atravesado y R:R actual ≥ 1,5. HIGH_VOLATILITY veta Mean Reversion; Pullback y Breakout conservan su admisión direccional y el multiplicador financiero existente.

El piso de participación 0,08 es una salvaguarda operativa contra ausencia de actividad; no representa un umbral de rentabilidad validado. Su efecto se mide en la fase experimental LIVE, separado de las referencias de calidad de cada estrategia.

**Confirmación perdida no significa necesariamente episodio terminado.** Conserva fila, timestamps y TTL; nunca renueva la medición. Trigger, certificado 1m, freshness y todo el contexto se revalidan en el camino común PAPER/LIVE. Score alto no puede suplir estructura inválida.

Los modos previos pueden seleccionar evidencia 5m de contexto/calidad, pero ninguno omite el trigger 1m. El certificado canónico de entrada es `CLOSED_1M_STRUCTURE`. Una propuesta retenida por batch pierde autorización si su confirmación desapareció o se reinició.

## 12. Score

El score mide calidad heurística entre 0 y 100. **No es probabilidad de ganar.** Se calcula una vez por evaluación con evidencia persistida y se recalcula antes de ejecutar.

| Componente | Máximo |
| --- | ---: |
| Contexto / régimen | 10 |
| Setup | 15 |
| Trigger / momentum | 30 |
| Estructura | 10 |
| R:R | 20 |
| Liquidez / costos | 10 |
| Volumen | 5 |
| **Total** | **100** |

Contexto combina 85% claridad del régimen y 15% adecuación de volatilidad. Liquidez/costos combina 50% liquidez, 30% spread y 20% funding esperado según dirección y horizonte. R:R satura a 3R. Funding favorable no genera un premio ilimitado. Volumen utiliza una saturación gradual sobre su referencia de calidad. Learning ajusta como máximo −2 a +2 puntos y el resultado final se acota a 0–100. Correlación se controla en PortfolioRisk, sin otra penalización en score.

**minScore global fallback = 52**; por estrategia: **Trend Pullback 54, Mean Reversion 53, Breakout 53**. Se aplica el umbral de la estrategia tanto en admisión como antes de ejecutar. Por debajo, la misma Opportunity puede seguir en evaluación mientras conserve su tesis y TTL. Superar el mínimo no evita controles de riesgo ni ejecución. Los pesos son una decisión experimental de producto, no una probabilidad calibrada ni evidencia de rentabilidad.

## 13. Batch / selección

Continúa el **batch de 3 segundos** desde la primera señal confirmada que programa decisión. Compara la última evaluación de cada tesis; no ejecuta necesariamente la primera que llega.

1. Score mayor.
2. R:R mayor.
3. Calidad estructural mayor.
4. Liquidez mayor, con proxy volumen/spread.
5. Spread menor.
6. Funding absoluto menor.
7. Símbolo y estrategia como desempates deterministas.

Antes de planificar y justo antes de ejecutar revalida frescura, elegibilidad, régimen, confirmación vigente, precio, stop, target, spread, funding y TTL; recalcula score/sizing. Conserva niveles de stop/target de la propuesta durante revalidación, pero actualiza referencia de entrada. LIVE vuelve a conciliar cartera/disponible. Entradas posteriores respetan presupuestos restantes.

**TTL = 8 minutos** desde detección original. Rearmar no lo renueva. Ranking/candidatos quedan registrados; una revalidación posterior puede rechazar al mejor candidato.

### Hard viability, calidad y frecuencia intradía

Hard viability conserva dirección 1h, veto fuerte 4h, estructura/slope claramente contrarios, corrección/recovery reales, límites del setup, trigger actual, stop, RR mínimo 1,5 bruto/neto, economics, freshness real, TTL, participation mínima, spread, depth, filtros Binance, ownership, conciliación y protecciones. Risk/sizing mantienen presets, caps y multiplicadores. Score nunca evita esos controles.

Quality/Score incluye alineación imperfecta 4h sin veto, estructura 15m ambigua, slope 15m débil, régimen intermedio, volumen normal, calidad de cierre/cuerpo, expansión y proximidad ideal. Volumen fuerte mejora calidad; piso operativo sigue 0,08. No hay cuota de trades por hora ni promesa de profit por mayor frecuencia.

Cooldown usa una autoridad común para admisión, RSI y restart. Tras TAKE_PROFIT, TRAILING_STOP, PROTECTED_STOP o BREAK_EVEN (incluido alias BREAK_EVEN_CLOSE), aplica **min(espera global configurada, 10 min)**. Tras STOP_LOSS y demás motivos conserva espera global, **20 min de fábrica**. No acumula otros 20 min RSI. Cero global explícito sigue desactivando la espera por compatibilidad. No renueva TTL.

Policies existentes siguen válidas: valores numéricos explícitos conservan su configuración; defaults nuevos completan fábrica/campos ausentes. Aplicar valores experimentales a una policy guardada requiere guardar esos campos estratégicos en Configuración. No aplica otro preset de Risk. Posiciones abiertas conservan su policySnapshot de gestión.

### Funnel observable

Oportunidades muestra Detected, Watching, Confirmed, Score pass, Strategy viability pass, Risk pass, Economics pass, Execution pass y Executed desde /api/decision-opportunities/counts.funnel. Cuenta una vez cada fila/episodio persistido en el entorno, stablecoin y medición actuales. Los milestones cuentan si alguna vez se aprobaron; no son una secuencia estricta porque economics puede rechazar antes de Score/Risk. Viabilidad se registra tras revalidar setup/micro; economics pass exige quantity y prueba de liquidez; execution pass habilita ejecución, no demuestra fill.

terminalCauses asigna una causa final exclusiva a cada no ejecutada; suma más activas/ejecutadas coincide con Detected. affectedByCause cuenta episodios afectados por resets/Score una vez por causa y puede solaparse; activeBlockers muestra el último bloqueo activo. Usa lifecycle/Decision evidence, sin filas por tick ni renovar TTL. La proyección compacta usa JSON_TABLE de MySQL 8, conserva timestamp/autoridad por evento y excluye observaciones posteriores al resultado terminal.. Históricos sin milestones quedan sin evidencia; sólo EXECUTED demuestra admisión completa. NO_SETUP previos no son Opportunities únicas.

## 14. Risk / portfolio

Las tres estrategias requieren simultáneamente **R:R geométrico ≥ `minRiskReward` (1,5)** y **expected net target R ≥ el mismo mínimo**, con beneficio neto objetivo positivo. No se alteran targets ni fórmulas de stops. El mínimo antes expresado como literal se centraliza en la policy actual.

`expectedNetTargetR = ((target − projectedFill) × direction × finalQuantity − entryFee − exitFee − exitSlippageReserve) / initialRiskUsd`. Riesgo y beneficio usan el mismo fill proyectado; el slippage de entrada ya está incluido en ese precio y no se vuelve a restar. Fees usan sus respectivos notionals y un piso conservador positivo. LIVE reutiliza el VWAP y las capacidades de fees disponibles, sin nuevas consultas privadas. PAPER reutiliza **projectedPaperFill**, exactamente la misma función que execution: máximo adverso entre proxy ADVERSE_PROXY_V1 y VWAP público. Antes de crear posición y en el fill atómico vuelve a exigir bruto/neto ≥ 1,5, con cantidad final.

El book futuro al target es desconocido. `exitSlippageReserve` es una **reserva**, no una predicción: aplica el proxy adverso actual al target, sin ajustar parámetros retrospectivamente. Persiste método `CURRENT_ADVERSE_PROXY_RESERVE_V1`, importe, spread, volumen cotizado, volatilidad, base/adaptive, freshness y reason. Funding futuro permanece `null/UNKNOWN` con `FUTURE_FUNDING_NO_RELIABLE_ESTIMATOR`. El net R no garantiza el resultado. La evidencia conserva referencia, projected/final fill, cantidad, fees/reserva, bruto/neto, depth, ATR5m/15m, rango conocido y Score/breakdown. Después de un fill LIVE confirmado registra `POST_FILL_ECONOMICS_DEGRADED` si net target < 1,5, con magnitud y timestamp. No ordena un market-close por esa razón; Risk y protección continúan según su contrato existente.

Moderado es el preset de fábrica. Modificar campos del preset produce una política Personalizada. Riesgos de posición se calculan sobre base operativa autorizada, no todo el wallet ni ganancias flotantes.

| Límite | Conservador | Moderado | Agresivo |
| --- | --- | --- | --- |
| Riesgo/trade | 0,25% | 0,50% | 1,00% |
| Riesgo total abierto | 0,75% | 1,50% | 3,00% |
| Riesgo por dirección | 0,50% | 1,10% | 2,20% |
| Riesgo por estrategia | 0,50% | 0,90% | 1,80% |
| Riesgo correlacionado | 0,50% | 0,90% | 1,80% |
| Riesgo por símbolo | 0,25% | 0,50% | 1,00% |
| Pérdida diaria | 1% | 2% | 3% |
| Pérdida semanal | 2% | 4% | 6% |
| Drawdown | 5% | 8% | 12% |
| Posiciones propias máximas | 2 | 3 | 4 |
| Leverage máximo | 2× | 3× | 5× |

**Son HARD LIMITS de la política efectiva.** Score/Learning nunca autorizan excederlos. Se vuelven a controlar después de cuantizar y con fill real/simulado. Riesgo al stop es estimado: gaps, slippage, fees y funding pueden producir pérdida realizada mayor.

Una sola posición por símbolo; una externa en el contrato bloquea entrada. Exposición externa permanece read-only, pero consume capacidad real y puede bloquear entradas propias.

Correlación usa hasta 60 retornos logarítmicos 1h alineados por fecha, mínimo 20 pares. Posiciones en la misma dirección con correlación ≥ **0,70** entran al presupuesto correlacionado. Sin datos comparables se asume conservadoramente correlación para esa dirección.

Pérdida diaria/semanal se mide contra equity propio al inicio del período e incluye efecto de valuación actual. Día/semana contables son UTC; semana comienza lunes. Bloqueos diarios/semanales quedan retenidos durante su período. Drawdown se mide contra máximo de equity propio. Llegar al límite bloquea entradas y conserva gestión existente.

Otros filtros duros: funding absoluto ≤ **0,002** (tasa 0,20% por evento), spread permitido, R:R ≥ **1,5**, distancia al stop entre **0,1% y 15%**, filtros Binance y seguridad de liquidación. Cooldown de símbolo: **10 minutos** tras beneficio/protección, **20 minutos** de fábrica tras STOP_LOSS y demás cierres (ver sección 13).

## 15. Sizing

1. Calcula stop y distancia de invalidación.
2. Determina capital autorizado y pérdida permitida.
3. Aplica multiplicadores y presupuestos restantes.
4. Convierte riesgo en nocional/cantidad.
5. Cuantiza hacia abajo por lote Binance y recalcula riesgo, margen y leverage.

`riskUSD = capitalBase × riskPct` — aquí 0,5% se expresa como 0,005.

`stopDistanceFraction = abs(entrada − stop) / entrada`

`notional ≈ riskUSD / stopDistanceFraction`

`cantidad ≈ notional / entrada`

| Multiplicador | Regla actual |
| --- | --- |
| Calidad | `(Score − 55) / 35`, acotado a 0,35–1 |
| Volatilidad | ATR5m > 2%: 0,70; < 0,05%: 0,75; resto: 1 |
| Correlación | 0,65 si exposición correlacionada máxima alcanza umbral; resto: 1 |
| Drawdown | Desde 40% del límite: 0,75; desde 75%: 0,50; al límite: bloqueo |
| Learning | 0,80–1,05; neutro 1 sin evidencia suficiente |
| Liquidez | 0,80 si spread > 65% del máximo permitido; resto: 1 |

Sizing admite técnicamente multiplicador histórico hasta 1,10, pero **Learning actual produce como máximo 1,05**. Todo aumento queda recortado por hard limits.

Riesgo solicitado = máximo por trade × todos los multiplicadores. Luego recorta contra límites, margen y brackets. Si riesgo efectivo < **50% del solicitado**, rechaza por presupuesto insuficiente para una entrada significativa. Comprueba también esa fracción tras cuantización y reserva de costos de admisión común.

Capital operativo está limitado por autorización, patrimonio propio y capacidad de cuenta. Reinversión automática de fábrica puede autorizar ganancias **realizadas y confirmadas**; ganancias abiertas no amplían presupuesto. Con reinversión desactivada, la base de riesgo tampoco crece por beneficios.

## 16. Leverage y margin

**Leverage no define el riesgo.** La pérdida prevista depende de cantidad y distancia al stop; leverage define margen ocupado.

Busca el **menor leverage entero necesario** dentro del margen, máximo de perfil y brackets. Después de cuantizar verifica si basta uno menor. Si reduce nocional, el riesgo restante debe seguir siendo admisible.

Máximos: **Conservador 2×, Moderado 3×, Agresivo 5×**. Política personalizada admite hasta 20× por validación, sin omitir controles restantes.

LIVE autónomo exige **ONE-WAY, ISOLATED y margen por stablecoin sin Multi-Assets Margin**. HEDGE no habilita entradas autónomas. Verifica/configura nuevamente margen y leverage antes de ordenar.

Control preventivo: `distancia al stop × 1,5` debe ser menor que la distancia aproximada de liquidación calculada con leverage y mantenimiento del bracket. No garantiza un precio exacto de liquidación.

## 17. Ejecución PAPER

Usa mercado/filtros públicos Binance, simulando saldo, órdenes, fills y protecciones. Controla lotes, mínimos/máximos, notional y niveles de precio. Reserva costos previsibles en el tamaño y valida post-fill risk con su precio simulado.

| Costo | Valor de fábrica |
| --- | --- |
| Fee por fill | 0,045% del nocional, en entrada y salidas |
| Slippage base | 0,02% adverso por entrada/salida |
| Slippage adaptativo | Adicional por spread, liquidez y ATR5m; techo adicional 0,12% |

Adicional: 35% del spread, más 0,03 puntos porcentuales si volumen < 50 millones, más componente de volatilidad hasta 0,05 puntos; suma recortada al techo adaptativo. Compra más caro y vende más barato; salidas también tienen costo adverso.

El intent ENTRY es durable antes del fill. Tras awaits y locks, PAPER ejecuta el mismo check final que LIVE inmediatamente antes de escribir exposición: TTL, ownership, confirmación, freshness, setup, Score, Risk, economics, protección y quantity. Un fallo deja NOT_SENT/ENTRY_FAILED sin fill ni exposición. Ambos adaptadores usan settleFinalAdmission para estabilizar un downsize antes de adquirir exposición, con las mismas cuatro comprobaciones máximas y sin reintentar ejecuciones ambiguas. La quantity final y sus steps ya están persistidos; nunca se recalcula una cantidad PAPER diferente después de admission. Fill, fees, saldo y protecciones se confirman en una sola transacción.

La referencia de fill PAPER es explícita: precio de contrato actual con el proxy adverso documentado, nunca mejor que el VWAP público usado en admisión. No usa datos futuros ni simula colas, latencias o partial fills reales. Los costos realizados siguen siendo simulados y pueden diferir de los costos conservadores de admisión; el control post-fill común conserva el cierre de seguridad si el resultado excede límites.

SL/TP PAPER disparan exclusivamente por observaciones públicas **MARK_PRICE**, igual clase de referencia que las protecciones nativas LIVE. Un stream de 1 segundo por símbolo con posición propia mantiene timestamps, descarta datos stale/pre-boundary/fuera de orden y reconecta con heartbeat; no agrega streams de mark al Watch completo. Cada toque aceptado se procesa sin coalescing y persiste `exitState.protectionTrigger` si debe esperar precio de contrato fresco para el fill simulado. Una reversión no borra ese trigger. No se ejecuta ficticiamente al nivel exacto del stop/target ni se infiere secuencia intrabar. Limitación: muestreo discreto, latencia o downtime pueden perder movimientos que Binance sí haya observado; ausencia de observación no demuestra un fill.

Funding PAPER usa tasa de entrada constante, cantidad restante, precio observado e intervalo informado (8 h si falta metadata); se identifica como estimación. Backend apagado no genera ticks/fills que nunca observó.

## 18. Ejecución LIVE

1. **Preflight:** habilitación del servidor, consentimiento PLAY, cuenta compatible, lease, conciliación, capital, fees, filtros y brackets.
2. **Intent persistido:** guarda posición pendiente y orden SUBMITTING antes de envío.
3. **clientOrderId propio:** identifica la orden y permite consultarla sin duplicar.
4. **Entry MARKET:** comprueba ausencia de posición previa y envía cantidad validada.
5. **Fill confirmado:** consulta REST por estado, precio medio y cantidad; parcial/ambigüedad requieren resolución.
6. **Post-fill risk:** recalcula riesgo, R:R, margen y filtros con fill y niveles cuantizados.
7. **Stop Loss:** envía STOP_MARKET y confirma que quedó activo por REST.
8. **Take Profit:** sólo después del SL confirmado envía TAKE_PROFIT_MARKET y confirma ambas protecciones.

SL/TP cierran posición ONE-WAY y disparan por **MARK_PRICE**. Sólo con ambas confirmadas declara OPEN_PROTECTED. Luego confirma fills/comisiones reales y presupuesto neto; no demora el hard stop esperando contabilidad.

La revalidación final puede reducir la quantity preparada si la nueva cantidad conserva filtros Binance, tamaño significativo, Risk, margen, leverage, R:R bruto/neto, liquidez y vigencia de la Opportunity. Compara cantidades en unidades discretas de `stepSize`, conservando equivalencia ante representación flotante; nunca aumenta la autorización anterior. Antes del POST persiste transaccionalmente la cantidad canónica en el intent y la posición pendiente, con evidencia `thesis.finalQuantity` (cantidades/steps preparados y finales, diferencia y motivo `FINAL_QUANTITY_DOWNSIZED`). Revalida otra vez después de esa escritura y de DNS/TLS, firma la cantidad final y libera el POST sin awaits después del último gate. Si la cantidad sigue cambiando y no se estabiliza en cuatro comprobaciones previas al envío, aborta con `FINAL_QUANTITY_UNSTABLE`: no es un retry de órdenes. Una reducción inválida produce ZERO POST y conserva el motivo real. El `clientOrderId` y la resolución de respuestas ambiguas permanecen iguales.

**No hay blind retry.** Ante timeout/respuesta ambigua consulta identidad original, órdenes y fills. Una orden persistida no resuelta no se reenvía ciegamente. Incertidumbre, fills faltantes o contabilidad pendiente bloquean entradas.

Protección obligatoria: fill fuera de límites o protección no confirmada disparan intento de cierre de seguridad de exposición propia conocida. Si tampoco confirma cierre, conserva incidente para conciliación; no presume flat.

Reconciliación compara posiciones, órdenes, fills y movimientos con Binance: intervalo de fábrica **30 segundos**, más comprobaciones al iniciar/ejecutar. Posiciones externas son **read-only**: no ajusta stops, no las cierra ni incorpora como autorización propia.

## 19. Exit manager

Los milestones de gestión usan precios del contrato, conservando la semántica existente; SL/TP duros LIVE siguen usando MARK_PRICE. Cada actualización de kline WS aceptada lleva timestamp del exchange y de recepción. ExitManager acumula precios de cierre y extremos favorables OHLC válidos **antes de que Engine coalesce la cola**, sólo para posiciones propias conocidas después del fill confirmado. LONG conserva el máximo y SHORT el mínimo; un high/low observado adquiere elegibilidad aunque el close no cruce el umbral y revierta antes del ciclo de gestión. La ejecución usa el precio actual y las sagas existentes, no un fill ficticio al extremo.

Sólo se usa high/low cuando la vela completa comenzó después del fill y del inicio de la sesión de observación. Una vela que contiene el fill o el restart aporta únicamente su close fresco: sus extremos acumulados no demuestran procedencia post-entry/post-recovery. No se reconstruyen ticks de downtime. Observaciones stale, fuera de orden o anteriores al comienzo confirmado de observación se ignoran. Extremos, timestamps y milestones se guardan con los checkpoints existentes y antes de gestionar el parcial; el restart conserva evidencia ya persistida y sólo acepta nuevas observaciones. La evidencia OHLC conserva `source`, `candleOpenTime` y `observedAt`; el timestamp del milestone identifica cuándo se observó el extremo, no inventa la hora exacta del trade intrabar. En filas antiguas sin timestamp preciso de fill, la nueva colección comienza al recuperar la posición. Elegibilidad, parcial ejecutado y BE confirmado siguen siendo estados distintos: **partial→BE permanece intacto** y cada posición conserva los thresholds de su `policySnapshot` original.

Cada posición conserva su policy de entrada; cambiar configuración no reescribe automáticamente una posición abierta.

| Estrategia | Target final | Parcial | Break-even | Trailing | Time stop |
| --- | --- | --- | --- | --- | --- |
| Mean Reversion | Midpoint del rango | A 0,8R, 50% | Desde 0,8R y parcial confirmada | Desde 1,25R; ATR15m × 1,5 | > 2 h y R actual < 0,25 |
| Trend Pullback | 2,0R | A 0,8R, 33% | Desde 0,8R y parcial confirmada | Desde 1,3R; swing 15m con buffer 0,25 ATR | > 3 h y R actual < 0,25 |
| Breakout | 2,0R | A 0,8R, 33% | Desde 0,8R y parcial confirmada | Desde 1,1R; ATR15m × 1,5 | > 2 h y R actual < 0,25 |

**Permanencia máxima de fábrica:** Pullback > 8 h, Mean Reversion > 4 h y Breakout > 6 h, incluso si R actual ≥ 0,25. `maxHoldingHours = 0` desactiva el límite. Usa `TIME_STOP` y los mecanismos de cierre existentes, después de SL/TP PAPER y antes de intentar parcial/BE/trailing; un reintento de BE no retrasa el límite. No promete un fill exacto a esa hora: requiere mercado fresco, ownership y ejecución/conciliación confirmadas. Una posición RECONCILING continúa bajo las restricciones existentes. En downtime PAPER un máximo vencido exige revisión conservadora; nunca reconstruye un cierre histórico.

`breakEvenAfterPartial = true` exige `partialTaken` confirmado, incluso si el precio ya alcanzó 0,8R. Un parcial rechazado/no ejecutable no habilita BE; uno ambiguo conserva el tratamiento de seguridad existente. Snapshots antiguos sin el campo conservan su semántica anterior. Una policy guardada con `timeStopHours` pero sin `maxHoldingHours` recibe 0; si tiene `breakEvenAtR` pero no `breakEvenAfterPartial`, conserva false. La adopción en configuraciones existentes es explícita y no cambia snapshots abiertos.

**R** de gestión es movimiento favorable dividido por distancia inicial entrada–stop. Entrada 100 y stop 98: 1R = 2 unidades de precio; precio 103 = 1,5R. R contable realizado es PnL neto dividido por riesgo monetario inicial.

Parcial ocurre una sola vez respetando filtros. La secuencia global para las tres estrategias es **parcial confirmado → cantidad restante y milestone/eligibilidad BE persistidos → BE en el mismo ciclo → STOP confirmado**. No requiere otro tick ni volver a alcanzar el umbral después de revertir. Si Node reinicia entre parcial y BE, retoma la protección y no repite el parcial confirmado, usando la saga existente. Si el precio ya cruzó el candidato BE antes de cancelar, mantiene el STOP anterior y la elegibilidad pendiente; no inventa una protección aplicada. Fallos ambiguos o pérdida del hard STOP conservan el emergency path y bloqueos existentes. BE lleva stop hacia entrada más buffer de fees: ambos usan la comisión de entrada conocida por unidad restante más la estimación conservadora de salida guardada; sin comisión conocida usan ida/vuelta conservadora. No garantiza neto cero ante slippage/funding.

Trailing ATR sigue máximo favorable LONG o mínimo SHORT con ATR15m. SWING requiere estructura **actual** y buffer 0,25 ATR; sin ella mantiene stop. También existe R_BASED configurable para proteger escalones de R.

Ambos adaptadores comparten cuantización SL/TP por PRICE_FILTER y reducciones por MARKET_LOT_SIZE/LOT_SIZE. Por ejemplo, 33% de 0,863 con step 0,001 reduce 0,284 y deja 0,579. La validación compartida de BE/trailing exige mejora real, tick válido y candidato no cruzado por el MARK_PRICE actual; un candidato cruzado conserva el stop anterior y la elegibilidad para reintentar. Sólo después de la protección confirmada/aplicada se registra BE aplicado.

BE y trailing comparan el precio cuantizado al `tickSize` antes de mover protección: sólo sube en LONG o baja en SHORT. Un mismo tick no actualiza posición/orden ni emite eventos. BE aplicado queda persistido en `exitState` (también se reconoce la evidencia anterior en `stopUpdates`) y no se repite tras restart. PAPER revalida la posición bajo bloqueo transaccional; los checkpoints comparten la cola de persistencia para conservar los ajustes concurrentes. El detalle omite los movimientos históricos sin mejora real, conservando su evidencia original en DB.

**Stop sólo mejora, nunca empeora:** sube LONG, baja SHORT. Binance no admite dos STOP close-position del mismo tipo. LIVE valida y cuantiza el reemplazo completo, confirma ownership/cantidad/trigger MARK_PRICE y persiste identidades estables antes de cancelar exclusivamente el STOP propio anterior. Confirma su cancelación por identidad, envía el nuevo STOP y verifica que esté activo. Una cancelación incierta conserva el mismo intent y bloquea otras mutaciones.

Si el STOP anterior ya no está activo y el nuevo es rechazado o no puede confirmarse, inicia inmediatamente un cierre MARKET reduce-only de la cantidad propia restante. No restaura el STOP anterior ni repite un POST ambiguo. El transporte de seguridad tiene un límite de 3 segundos por solicitud y la resolución del mismo identificador un presupuesto total de 3 segundos (derivado del backoff existente 500/1000/1500 ms); la ventana total también incluye persistencia, firma y verificación. Auditoría registra `protectionGapMs`: no es una garantía de latencia bajo fallas de DB/red. Si no puede demostrar fill y flat, queda `MANUAL_REVIEW_REQUIRED`, bloquea entradas y solicita intervención.

Los estados persistentes son PREPARED → OLD_STOP_CANCEL_PENDING → OLD_STOP_CANCELLED → NEW_STOP_SUBMITTING → NEW_STOP_CONFIRMED; fallos pasan por EMERGENCY_CLOSE_REQUIRED → EMERGENCY_CLOSE_SUBMITTING → EMERGENCY_CLOSE_CONFIRMED o MANUAL_REVIEW_REQUIRED. Reconciliation y ejecución comparten un gate exclusivo. Un restart consulta las mismas identidades, nunca repite intents SUBMITTING; si encuentra exposición propia sin hard STOP confirmado prioriza el cierre. `OPEN_PROTECTED` requiere conciliación de posición, STOP, TP y accounting. Health expone `stopReplacements`, la ausencia temporal de STOP y los intents pendientes. Eventos/Actividad conservan ajustes; Telegram informa fallos importantes sin payloads sensibles.

Modo de fábrica **HARD_TARGET**: TP final. PAPER lo comprueba antes de parcial/BE/trailing; Mean Reversion conserva trailing desde 1,25R y su target es el midpoint natural del rango.

Pullback/Breakout admiten **PARTIAL_RUNNER** configurable: TP duro de seguridad **8R** por defecto; target de referencia para R:R sigue siendo estratégico. Trailing requiere parcial realizada y stop al menos en entrada. Mean Reversion no admite runner. Llegar al TP puede cerrar sin recorrer todos los pasos.

## 20. Formas de cierre

| Motivo | Significado |
| --- | --- |
| STOP_LOSS | Alcanza stop inicial |
| TAKE_PROFIT | Alcanza target duro |
| BREAK_EVEN | Alcanza stop cuyo último ajuste fue BE |
| TRAILING_STOP | Alcanza stop cuyo último ajuste fue trailing |
| PROTECTED_STOP | Alcanza stop mejorado por otra protección |
| TIME_STOP | Superó duración y permanece por debajo de 0,25R |
| MANUAL | Cierre solicitado sobre posición propia |
| PARTIAL_TAKE_PROFIT | Salida parcial; normalmente no termina posición |
| SAFETY_FLATTEN_POST_FILL_RISK | Seguridad por riesgo posterior al fill |
| SAFETY_FLATTEN_PROTECTION_UNCONFIRMED | Seguridad por protección sin confirmar |
| BINANCE_CONFIRMED_CLOSE / BINANCE_FLAT | Cierre/ausencia de exposición detectados; puede faltar causa específica inicial |
| ENTRY_NO_FILL | Entrada resuelta sin fill; no inventa resultado de trade |

En LIVE estar flat no alcanza para reconstruir un trade: confirma órdenes/fills. Si evidencia identifica TP/SL, obtiene causa específica; último ajuste distingue BE/trailing. Historial puede presentar BREAK_EVEN_CLOSE como evento de cierre BE.

## 21. Contabilidad

Guarda entrada esperada/real, salida, cantidad inicial/restante, nocional, margen, leverage, stop inicial/actual, target y riesgo inicial. Conserva tesis, features, Score/desglose, policy, ranking y decisiones, vinculando Opportunity, posición, órdenes y fills.

Registra stop updates, parcial, precios/cantidades de fills, fees, funding, PnL bruto/neto realizado, R, MFE, MAE y close reason. MFE es máxima excursión favorable; MAE, adversa. Se observan únicamente con exposición propia restante, conservan timestamps de extremos y se congelan al fill final confirmado. El cierre filtra observaciones posteriores a su timestamp y considera el precio de cierre confirmado; un checkpoint tardío no sobrescribe el freeze. Los snapshots antiguos sin timestamps no inventan precisión histórica. El muestreo sigue sin reconstruir perfectamente cada movimiento intratick; los cruces favorables observados conservan la elegibilidad de gestión descrita arriba, sin cambiar umbrales ni inferir fills.

`PnL neto = PnL bruto realizado − comisiones + funding firmado`

`R realizado = PnL neto / riesgo monetario inicial`

PAPER usa fills/costos simulados. LIVE concilia fills y movimientos reales deduplicados; conserva comisiones nativas y valuación en stablecoin. Si falta fill o conversión de fee, neto/R quedan pendientes, sin asumir costo cero. Funding LIVE usa movimientos confirmados dentro del período de posición.

Flotante se muestra separado de realizado. Margen reservado/libre son partes del patrimonio, no ganancias adicionales. PAPER/LIVE mantienen resultados separados.

La única consulta Spot pertenece a la valoración contable de comisiones LIVE en otro activo: exchangeInfo público para identificar el par y klines históricas de 1 minuto (directas o mediante un activo puente). Se consulta a demanda, con caché; no usa cuenta, órdenes, libros ni WebSocket Spot. Una comisión ya expresada en la stablecoin no necesita conversión.

### Métricas financieras: fuente y corte temporal

El Centro de mando obtiene **un solo corte financiero** de `/api/overview` (equivalente a `/api/dashboard`), cada **4 segundos**, con `asOf`. AccountingService lee configuración, posiciones y fills en una transacción **REPEATABLE READ sin locks de escritura**; Engine congela una sola valoración por posición y reutiliza esas mismas filas para resumen y detalle de exposición. Las cotizaciones no ocurren simultáneamente en el exchange: cada fila conserva `priceAsOf` cuando está disponible. `asOf` identifica el corte lógico, no un precio histórico reconstruido. Posiciones, comisiones y funding usan ese mismo payload. Los campos financieros de `/api/portfolio` también provienen de ese corte. La pantalla Historial consulta `/api/history` con filtros y paginación; su total y filas comparten una lectura REPEATABLE READ y `asOf` propios. Se actualiza al recibir un nuevo corte del overview, igual que el modal de posición. Sin conexión, se conserva e identifica el último corte conocido.

Los indicadores de última actualización usan el componente `DataTimestamp`: **Actualizado HH:mm:ss**, con hora local del navegador; si falta un timestamp válido no inventan una hora. Capital usa `asOf`; Scanner, Mercados y Conexiones conservan la hora real de su último escaneo o verificación, identificada en el tooltip. Las fechas de entrada, cierre y eventos del historial conservan sus labels de negocio. “Neto hoy · UTC” mantiene su período contable UTC.

**Alcance:** posiciones propias, excluyendo IMPORTED/externas, del entorno y stablecoin elegidos; en PAPER, **sólo la generación actual**. Los costos de posiciones todavía abiertas y los parciales también son realizados. Historial muestra únicamente posiciones cerradas; no equivale al total realizado. Resultados por estrategia usa su ventana declarada de operaciones cerradas elegibles para estadísticas, no todo el ledger financiero; se consulta al abrir y al cambiar el número de cierres. No se suma esa tabla nuevamente al patrimonio.

Sean `I` el capital inicial del bot, `N` el neto realizado de todas sus posiciones y `U` su flotante restante. Las identidades son **patrimonio = I + N + U**, **patrimonio realizado = I + N** y **PnL acumulado = N + U**. `Fill.realizedPnl` es **bruto**, nunca neto: una entrada aporta cero bruto y su comisión es un costo realizado. `Position.netPnl = Σ Fill.realizedPnl − Σ comisiones + funding firmado`, incluyendo entradas, parciales y cierre. Un cierre suma sólo el nuevo movimiento a PAPER balance, no vuelve a sumar el neto histórico de la posición. Abrir Futuros no descuenta nocional ni margen del saldo: sólo comisión. Funding se registra una vez por identidad y se suma con su signo.

| Métrica / label UI | Definición exacta | Incluye / excluye | Campo API y fuente DB/servicio | Actualización |
| --- | --- | --- | --- | --- |
| Capital inicial | `I = FinancialAccounts.initialEquity` | Base del experimento; excluye reinversión y flotante | `capital.initialEquity`; AccountingService.snapshot | Corte 4 s; base persistida |
| Patrimonio del bot | `I + N + U` | Propio realizado y flotante; excluye exposición externa | `capital.botEquity`; FinancialAccount + Positions.netPnl + positionMetrics | Corte 4 s |
| Patrimonio realizado | `I + N` | Neto de abiertas y cerradas, sin flotante | `capital.realizedBotEquity`; AccountingService.financialMetrics | Corte 4 s |
| Capital asignado | Techo configurado | Autorización, no depósito/PnL | `policy.allocatedCapital` / `capital.allocatedCapital`; Configurations.policy | Corte 4 s; cambia al guardar |
| Capital autorizado | Asignado + reinversión permitida de ganancias netas realizadas | Nunca ganancias flotantes | `capital.authorizedCapital`; reinvestmentMetrics + policy/ledger | Corte 4 s |
| Capital realizado | `max(0, min(autorizado, I+N, wallet realizado))` | Fondos realizados dentro de autorización; puede ser menor que patrimonio realizado | `capital.realizedCapital`; financialMetrics, Configurations.paperBalance o wallet Binance | Corte 4 s |
| Margen reservado | `Σ entryPrice × remainingQuantity / leverage` | Compromiso propio restante; no es costo/PnL | `capital.reservedMargin`; Positions, AccountingService.snapshot | Corte 4 s |
| Capital disponible | `max(0, capital realizado − margen reservado)` | Cash autorizado libre; no aumenta por flotante | `capital.cashFreeCapital`; financialMetrics | Corte 4 s |
| Margen disponible | `max(0, min(cash libre, capital operativo − margen usado, disponible de cuenta))` | Restricciones de flotante negativo y cuenta/exchange | `capital.availableCapital`; financialMetrics | Corte 4 s |
| Capital operativo | `max(0, min(capital realizado, patrimonio bot, equity cuenta))` | Base conservadora usada por Risk; distinto de cash disponible | `capital.capital` / `operatingCapital`; financialMetrics | Corte 4 s |
| PnL no realizado | `Σ (precio − entry) × remaining × signo` | Sólo remanente abierto; excluye fees/funding realizados y cantidades cerradas | `capital.unrealizedPnl` = suma `positions[].unrealizedPnl`; positionMetrics; LIVE usa mark/PnL REST persistido | Corte 4 s; WS PAPER / reconciliation LIVE |
| PnL bruto realizado | `Σ Fill.realizedPnl` = `Σ Position.grossPnl` | Salidas/parciales, antes de costos; entradas bruto cero | `capital.grossRealizedPnl`; Fills/Positions, execution/syncLiveAccounting | Corte 4 s; movimientos transaccionales |
| Resultado realizado | `N = bruto − comisiones + funding` | Medición actual, incluidos parciales y costos de posiciones abiertas; sin flotante | `capital.netPnl` / `realizedPnl`; suma Positions.netPnl de la generación PAPER/etapa LIVE | Corte 4 s |
| Resultado total | `N + U` | Neto realizado y flotante de las mismas filas/marks; porcentaje de retorno sobre capital inicial | `capital.accumulatedPnl`; AccountingService.snapshot | Mismo corte 4 s |
| Drawdown actual | `D = patrimonio actual − peak`; `D / peak × 100` | Cero en el máximo observado de la medición, negativo debajo; incluye flotante, no usa capital inicial como denominador | `capital.currentDrawdownUsd` (moneda de liquidación), `currentDrawdownPct`, `peakBotEquity`; FinancialAccounts.peakEquity de la medición actual | Mismo corte 4 s; peak persistido |
| Neto hoy · UTC | Bruto de fills de hoy UTC − sus comisiones | Entradas, parciales y salidas ejecutadas hoy; **excluye funding y flotante** | `finances.selected.realizedPnlToday`; Fills.executedAt/realizedPnl/commission + Orders.kind; AccountingService.presentation | Mismo corte 4 s |
| Variación patrimonial diaria / semanal | Equity actual − daily/weekly start | Realizado + flotante + funding; no es neto de fills del día | `capital.dailyPnl` / `weeklyPnl`; FinancialAccounts.dailyStartEquity/weeklyStartEquity | Corte 4 s |
| Pérdida patrimonial diaria / semanal | `max(0, −variación) / start × 100` | Variación patrimonial; límites/locks vigentes | `capital.dailyLossPct` / `weeklyLossPct` y riskMetrics; accounting/portfolio | Corte 4 s |
| Comisiones acumuladas | `Σ Position.fees` = comisiones de todos los fills propios | Entrada + parcial + cierre, abiertas + cerradas del alcance; no se restan otra vez al neto | `capital.feesAccumulated` / `costs.fees`; Positions.fees/Fills.commission | Mismo corte 4 s |
| Funding acumulado | `Σ Position.funding` | Pagos/cobros registrados con signo; ya incluidos en neto | `capital.fundingAccumulated` / `costs.funding`; Positions.funding/fundingState.events | Mismo corte 4 s; eventos de funding |
| Riesgo abierto | `Σ plannedRiskUsd` ≈ `Σ max(0, (entry − currentStop) × signo) × remaining` | Riesgo hasta stop actual; excluye margen, nocional y pérdida flotante | `capital.openRisk`; Positions.plannedRiskUsd; PortfolioRiskEngine.positionRisk | Corte 4 s; cambia con parcial/stop |
| Riesgo disponible | `max(0, riskBasis × maxTotalOpenRiskPct / 100 − openRisk)` | Capacidad; no garantiza una nueva entrada | `capital.availableRisk`; PortfolioRiskEngine.state | Corte 4 s |
| Riesgo LONG / SHORT | Suma de riesgo abierto propio por direction | Bruto por dirección, no se netean LONG/SHORT para admitir | `capital.longRisk` / `shortRisk`; Positions.side/plannedRiskUsd | Corte 4 s |
| Riesgo por estrategia / símbolo | Suma de riesgo abierto por grupo | Propio del grupo | `capital.strategyRisk`, `portfolio.byStrategy/bySymbol`; PortfolioRiskEngine/engine.portfolioDetails | Corte 4 s |
| Riesgo correlacionado | Suma de riesgo de posiciones del mismo lado correlacionadas con la candidata | Usa retornos 1h alineados; sin datos, supuesto conservador para mismo lado | `Decisions.portfolio.plan.exposure` / `sizing.budgets`; PortfolioRiskEngine.exposure; `portfolio.correlations` muestra pares actuales | Cada evaluación; pares en corte 4 s |
| Posiciones propias / máximo | Cantidad activa propia / límite global vigente | Excluye externas/IMPORTED | `capital.ownPositionCount`, `positions`, `policy.maxOpenPositions`; PortfolioRiskEngine | Corte 4 s |
| Apalancamiento máximo | Techo de policy actual | Sólo admisión; no modifica leverage de posiciones existentes | `policy.maxLeverage`; Configurations.policy | Corte 4 s; guardar policy |
| Drawdown / límite | `(peak observado − patrimonio actual) / peak × 100`, mínimo cero | Curva original de seguridad con flotante; independiente del drawdown de la medición cuando LIVE inicia otra etapa | `capital.drawdownPct`; FinancialAccounts.peakEquity de seguridad, financialMetrics | Corte contable; peak persistido |

Drawdown actual reutiliza el peak observado persistido: `PAPER:<moneda>` para la generación vigente, `LIVE:<moneda>` para la primera medición y `LIVE:<moneda>:STAGE:<generación>` para etapas posteriores. STOP/restart conservan esa referencia; sólo el reset explícito de la medición inicia otra. No se muestra máximo drawdown histórico: no hay serie patrimonial completa ni mayor caída persistida para esta curva; el drawdown de Learning basado en cierres mide otro concepto. Si la valoración LIVE está pendiente, el drawdown exacto queda en `null`. `capital.closedNetPnlToday` y `capital.dailyPnl` siguen disponibles por compatibilidad, pero no se muestran en esta fila. Ambos resultados conservan su retorno porcentual sobre capital inicial; drawdown usa exclusivamente el peak.

La base `riskBasis` es capital operativo cuando reinversión está ON; con OFF se limita además por capital inicial. Los presets, filtros y sizing no se modifican por esta presentación. Si falta `plannedRiskUsd`, PortfolioRiskEngine conserva su fallback histórico conservador del **5% del nocional**; una posición sin stop confirmado no se presenta como riesgo cero ni habilita entradas. Protección/parciales reducen riesgo sin contabilizar por sí mismos un PnL realizado.

**Capital asignado, PLAY y continuidad financiera:** `allocatedCapital` es la autorización base guardada en `Configurations.policy`, no el patrimonio actual ni un depósito. `authorizedCapital` es esa base más la reinversión permitida de ganancias netas realizadas y confirmadas. La política de fábrica es reinversión **ON (`AUTOMATIC`)**; `OFF` mantiene el techo asignado y limita además la base de riesgo por el capital inicial. `initialBotEquity` no es un campo de la API: su equivalente real es `capital.initialEquity`, persistido en `FinancialAccounts.initialEquity`.

Con capital inicial/asignado **98** y resultado neto **−3**, patrimonio realizado y operativo son **95**, si la cuenta respalda ese importe y no hay flotante. El máximo por operación del **0,50%** se calcula sobre 95: **0,475 USDT**, antes de multiplicadores y límites de admisión. Los presupuestos propios total, direccional, estrategia, símbolo y correlación usan esa misma `riskBasis`; sizing convierte el riesgo autorizado y la distancia al stop en nocional/cantidad, y elige el leverage mínimo compatible con margen disponible y límites. Daily/weekly usan el patrimonio al comienzo del período UTC y drawdown el peak observado, persistidos: no se reemplazan por 95 al pulsar PLAY. Si los −3 ocurrieron en el mismo día iniciado en 98, la pérdida diaria es **3,0612%** y supera el límite Moderado de **2%**: ese lock legítimo impide entradas/PLAY aunque exista capital operativo. La exposición externa tiene límites adicionales sobre el patrimonio de la cuenta completa.

Si el resultado neto realizado sube a **+7**, el patrimonio es **105**: con ON la autorización y el capital operativo pueden llegar a **105**; con OFF siguen limitados a **98**. Si esos +7 son únicamente flotantes, no amplían la autorización ni el capital realizado. Con patrimonio/operativo **95** y margen reservado/utilizado **20**, el cash libre y margen disponible son **75**, siempre que Binance no imponga un límite menor. `cashFreeCapital` y `availableCapital` son distintos: el primero es capital realizado menos reservas; el segundo aplica también pérdidas flotantes, margen utilizado y disponibilidad de cuenta.

El modal PLAY LIVE muestra capital asignado, perfil y riesgo por operación, advertencia de fondos reales y confirmación. Mientras START prepara datos y verifica seguridad muestra progreso con el botón deshabilitado. Un fallo usa una sola alerta compacta con código técnico opcional.

**Configuración y runtime LIVE:** SAVE y Resetear saldo inicial validan el capital contra `min(wallet, equity, disponible + margen propio confirmado)`, truncado hacia abajo a centavos, con evidencia Binance fresca. La edición de capital consulta nuevamente ese máximo; «Usar máximo disponible» carga un borrador seguro y SAVE vuelve a verificarlo. Una vez guardada, la asignación es una autorización máxima: PLAY y recovery exigen una configuración positiva y capital operativo/riskBasis positivos, sin exigir conservar el saldo asignado original. Pérdidas, comisiones y funding propios reducen automáticamente el capital efectivo. `ALLOCATED_CAPITAL` sólo indica autorización ausente/inválida; `OPERATING_CAPITAL` indica falta real de capital utilizable. El sizing conserva minNotional, margen, leverage y límites duros; daily/weekly loss y drawdown siguen bloqueando cuando corresponde.

El patrimonio/PnL propio se calcula con fills y funding identificados del bot; retiros, depósitos y trading externo no se contabilizan como su resultado. Un retiro limita el capital por el respaldo Binance actual. Un depósito no aumenta por sí solo la autorización ni el patrimonio del bot. Los cambios de exposición, ownership, margen/leverage de posiciones propias y evidencia incompleta mantienen los gates de conciliación existentes. Conciliación describe ownership/exposure; sus estados no se reemplazan por blockers de capital, mercado o recovery del motor. Estos permanecen en `recoveryBlocker` y `currentSafety`.

**STOP → PLAY y backend restart → PLAY** conservan la etapa financiera activa, los baselines de seguridad, peaks, reinversión y locks; recuperan el neto, fees y funding desde las posiciones propias persistidas. Reservas y disponibilidad se recalculan desde posiciones restantes y el saldo actual de cuenta. No borran pérdidas ni crean otra generación. Guardar otra asignación sólo cambia autorización. «Resetear saldo inicial» LIVE requiere una acción separada y confirmación explícita; conserva el historial y la curva de seguridad. El reset PAPER es una acción distinta.

| Posición / Historial | Campo y fórmula / DB | Fuente UI y frecuencia |
| --- | --- | --- |
| Entry, quantity inicial / restante | Positions.entryPrice, quantity, remainingQuantity; entrada confirmada y salidas deducidas | `positions[]`; mismo corte 4 s; detalle `/api/positions/:id` con corte propio |
| Current / flotante | Último precio PAPER recibido; LIVE exchangeSnapshot.markPrice/unrealizedPnl de REST. Flotante sólo restante | `currentPrice`, `unrealizedPnl`, `priceAsOf`; mismo corte de filas/resumen |
| Nocional / margen | PAPER `entry × remaining`, dividido por leverage para margen; LIVE REST usa nocional/margen actuales. Tamaño inicial separado en thesis.initialExecution | `notional`, `margin`, `initialExposure` / `currentExposure`; corte 4 s |
| Riesgo USD / SL / TP / leverage | plannedRiskUsd/currentStop/stopPrice/targetPrice/leverage persistidos; SL inicial separado del actual | Filas y detalle; corte 4 s / gestión confirmada |
| R actual mostrado | `(Position.netPnl + flotante) / initialRiskUsd` | `currentR`; **resultado económico con costos/parciales**, no R de activación de gestión |
| R de gestión | Movimiento favorable del precio / distancia inicial entry–stop | ExitManager; reglas del snapshot de entrada, cada tick fresco; sin cambios de estrategia |
| ROI abierto / histórico | Abierto: `pnlPct = unrealizedPnl / margin × 100`. Cerrado: `realizedResult.roiPct = netPnl / margen inicial confirmado × 100`; utiliza la evidencia de entrada, no el margen restante ni el nocional. Se omite el ROI histórico si falta margen inicial o neto canónico | Proyecciones READ ONLY de posiciones e historial; sin cambios de accounting ni trading |
| Historial: resultado / R | Position.netPnl; `netPnl / initialRiskUsd` persistido. Resultado neto agrupa USDT, ROI cuando existe y realizedR; Dirección agrupa lado y leverage; Entrada / Salida agrupa ambos precios | `/api/history`, 20 filas por página y filtros en DB; refresco por corte del overview, con asOf propio |
| Historial: entry / exit | Entrada confirmada; salida final. Media ponderada de salidas/parciales disponible por separado en detalle | Positions.entryPrice/exitPrice, Fills.price/quantity; filas cerradas |
| Historial: fees / funding / motivo / leverage | Totales de toda la posición, closeReason normalizado según último stop; leverage inicial de thesis.initialExecution cuando disponible | Detalle `/api/positions/:id`: mismo corte DB para Position/Orders/Fills/Events; se refresca cada corte del overview |

**Día UTC y semana:** día comienza 00:00 UTC; semana, lunes 00:00 UTC. En rollover se toma **el último patrimonio observado** como baseline, no se inventa una cotización exacta de medianoche durante downtime. Peak es máximo observado por accounting, no máximo intratick garantizado. Locks diarios/semanales se conservan hasta su rollover; un reset PAPER explícito inicia otra generación. En LIVE, las cifras de cuenta incluyen externas mientras patrimonio/capacidad propios se separan; USDT/USDC agregados en la vista de cuenta son aproximación USD 1:1. Comisiones en otros activos conservan moneda nativa y conversión auditable; si faltan fills/valuación, el neto exacto queda pendiente, sin tratar costo desconocido como cero.

**Precisión:** se calcula con Number sin redondear importes a centavos; Position/Fill monetarios se persisten como DECIMAL(30,12), balances/FinancialAccounts con 8 decimales y R realizado con 8. `toFixed` de cantidades/filtros sirve para cuantizar ejecución, no para acumular PnL a 2 decimales. La UI redondea dinero a 2 decimales: sumar filas ya redondeadas puede diferir del total redondeado hasta aproximadamente `0,005 × número de filas` más el redondeo del total. El checker de desarrollo `accounting-invariants.assertAccountingInvariants()` usa un corte PAPER congelado, tolerancia monetaria mínima **0,000001 USDT** (o el presupuesto acumulado de almacenamiento de balance, `0,000000005 × movimientos`, si es mayor) y tolerancia adicional `remainingQuantity × 10^-12` al reconstruir riesgo/margen desde precios DECIMAL. Detecta doble fee/fill/funding, diferencias de neto, cash, flotante, reservas y riesgo; no corre en cada tick, no repara DB.

En LIVE, guardar capital asignado cambia la autorización y conserva el rendimiento. Configuración → Capital ofrece una acción separada **Resetear saldo inicial**; permite elegir el importe y confirmar **Comenzar desde este saldo**. Requiere STOPPED, ausencia de posiciones propias y entradas pendientes, conciliación y accounting confirmados, ownership válido y capital respaldado por wallet, equity y disponible Binance.

Cada etapa utiliza un registro `FinancialAccounts` separado (`LIVE:<moneda>:STAGE:<generación>`) y un evento `CAPITAL_BASE_STARTED`; no requiere migración del esquema. Las nuevas posiciones guardan `thesis.accountingPeriod`; las posiciones históricas sin esa metadata pertenecen a la etapa 1. El dashboard muestra capital inicial, PnL y costos de la etapa actual; Historial conserva todas las operaciones y `capital.lifetime` permite consultar los totales. La curva financiera original sigue gobernando daily/weekly loss y drawdown: crear una etapa no reinicia sus baselines, peaks ni locks. Cambiar el perfil tampoco reinicia accounting ni modifica policySnapshots existentes.

## 22. Restart / recovery

| Estado al reiniciar | Comportamiento actual |
| --- | --- |
| Opportunity activa | Fila/historial permanecen; confirmación runtime no vuelve como ejecutable. Mantenimiento aplica TTL; nuevas observaciones comprueban estructura/reset |
| Episodios BO/TP/MR | Recupera microEntry, recovery/extremo/rango, retest y vela/trigger persistidos; requiere nueva observación fresca y certificado CLOSED 1m, sin inferir cruces durante downtime |
| Posición propia abierta | Recupera y sigue símbolo; LIVE contrasta Binance, PAPER retoma con precio fresco |
| SL/TP LIVE | Siguen en Binance; verifica identidad/protección; ausencia/ambigüedad bloquean entradas |
| SL/TP PAPER | Conserva registros simulados; el primer precio fresco no genera fills. Sólo retoma automáticamente si la evidencia del intervalo descarta SL/TP, parcial, BE, trailing y time stop; de lo contrario requiere revisión |
| Trailing / parcial / BE | Retoma stop, ajustes, parcial y extremos persistidos; SWING necesita estructura fresca |
| Cooldown | Restaura desde cierres/policy; además controla cooldown general al decidir |
| Execution intent | Consulta órdenes/fills por identidad; no reemplaza incertidumbre con otra entrada |

Vuelve **STOPPED para entradas**, requiere PLAY. Posiciones propias protegidas siguen bajo gestión. Checkpoints de excursiones se guardan normalmente cada 30 segundos; corte abrupto puede perder observaciones aún no persistidas.

Un PENDING_ENTRY PAPER se resuelve antes de recuperar posiciones: sin fill durable ni quantity ejecutada se terminaliza como ENTRY_FAILED/NOT_SENT, liberando riesgo, margen y cupo sin modificar saldo. Si fills ENTRY y protecciones MARK_PRICE durables son coherentes, restaura la posición y su timestamp real sin reaplicar cash/fees. Evidencia contradictoria queda MANUAL_REVIEW_REQUIRED, sin inventar exposición ni ejecutar una nueva entrada. Para entradas nuevas, la transacción atómica de fill reduce esta ventana: crash previo deja intent sin fill; commit confirmado deja OPEN_PROTECTED.

En PAPER se restauran cantidad restante, stop actual, target, parcial, BE/trailing y MFE/MAE persistidos antes de suscribirse a los símbolos. El primer precio WS fresco no produce cierres, parciales, ajustes ni funding retroactivo. Estar dentro de los niveles al regresar no basta: `paper-recovery` verifica cobertura desde `exitState.lastObservedAt`, con velas públicas **Futures CONTRACT_PRICE de 1 minuto cerradas** y el rango acumulado de la vela WS fresca de 5 minutos para milestones de gestión. SL/TP requieren por separado cobertura pública **MARK_PRICE de 1 minuto** y un mark actual fresco; OHLC de contrato no demuestra que una protección MARK_PRICE estuvo a salvo. Esos rangos son cotas conservadoras: pueden incluir precios anteriores al intervalo, pero nunca se usan para inventar orden intrabar ni precios de ejecución. Sólo una prueba de **ningún nivel relevante alcanzado** permite retomar desde el siguiente precio fresco. Si hay cruces posibles, timestamps/velas ausentes, cobertura incompleta, error REST o más de 24 horas de historial requerido, mantiene `MANUAL_REVIEW_REQUIRED` en `exitState.recovery`. Reevalúa a lo sumo una vez por minuto; no genera un evento o UPDATE por tick. También detecta gaps de observaciones mayores que el umbral de frescura WS, aunque Node no haya reiniciado.

**Resolver revisión PAPER:** el detalle y la tabla ofrecen una acción explícita. **Continuar desde el estado actual** conserva cantidad, SL/TP y snapshot de entrada; registra la decisión y retoma con el próximo tick fresco, sin fills ni funding retroactivos. **Cerrar posición ahora** usa un único cierre PAPER, con precio fresco y el modelo normal de costos/slippage, identificado como `PAPER_RECOVERY_MANUAL`. Cada acción exige sesión autenticada, ownership de DB, identidad de la revisión y precio fresco; se serializa por símbolo. Los períodos de funding vencidos durante la interrupción se registran como omitidos, sin valuarlos con el precio actual.

Una revisión PAPER pausa **sólo la posición afectada**: sigue visible como `OPEN_PROTECTED`, consume margen, riesgo y cupo; el símbolo permanece ocupado y no admite otra entrada. No agrega un bloqueo global de entradas: las restantes oportunidades siguen sujetas al estado del motor y a los límites actuales de cartera. Las otras posiciones continúan gestionándose. La lógica de conciliación/resolución LIVE no utiliza este mecanismo; Binance conserva su papel de fuente de verdad.

El transporte de velas usa el socket `ws` con timeout de handshake y listener de error conservado hasta cerrar; watchdog/reconnect pertenecen a MarketService. Los errores de transporte y payload se manejan localmente; fallos inesperados de aplicación conservan su diagnóstico. Una excepción global o rejection sin boundary registra clase, mensaje y stack sanitizados, contexto de mercado/ownership y último estado financiero disponible; inicia un único shutdown con salida de error. No se continúa ejecución financiera después de ese fallo.

`backend/logs/backend.jsonl` conserva logs del proceso; `backend/logs/process-incidents.jsonl` registra fallos globales de manera síncrona sin depender de MySQL. `/health` incluye `processStartedAt`, `uptimeSeconds` y el último incidente de proceso anterior, además de engine, mercado, DB, lease, accounting, execution y posiciones. Los logs no reconstruyen incidentes anteriores a su activación.

`decisionPersistence` distingue conectividad MySQL de persistencia de trazabilidad. Un fallo de lectura/transición autoritativa de Opportunity o Decision marca `DEGRADED` inmediatamente; no se crea una tesis usando un caché como reemplazo de una lectura fallida. Un fallo aislado de timeline opcional marca `WARNING`; otra escritura fallida antes de recuperarse demuestra indisponibilidad y marca `DEGRADED`. La observación fallida impide nuevas entradas de ese símbolo en esa evaluación; la gestión de posiciones continúa. Cada operación sólo se recupera al completarse correctamente en el mismo contexto. El primer error registra excepción/stack, entidad, operación, símbolo, estrategia, ID, código DB y retryability; repeticiones equivalentes se cuentan con un resumen cada 30 segundos y una recuperación explícita, sin imprimir SQL ni payloads completos. `systemHealth` y el resumen de sistema exponen la degradación aunque MySQL siga `CONNECTED` y Engine `RUNNING`.

Si la actualización del dashboard falla o pasan 15 segundos sin respuesta válida, el frontend conserva los últimos datos pero muestra **Sin conexión / Estado desconocido**, último estado conocido y hora de actualización. Bloquea controles y solicitudes operativas hasta recuperar una respuesta actual, sin asumir RUNNING ni STOPPED.

Recuperar datos/base no prueba ejecución LIVE resuelta: exige ownership, cuenta, fills, protección y contabilidad confirmados. Incidentes financieros pueden requerir intervención y nuevo inicio manual.

## 23. Learning

Usa **posiciones propias cerradas de las tres estrategias**, con PnL/R no nulos. Separa entorno, stablecoin, generación PAPER y etapa LIVE actual suministrada por el motor. Excluye externas/PAPER_TEST y salidas técnicas `SAFETY_*`, `POST_FILL_RISK`, `ENTRY_NOT_SENT`, `PAPER_RECOVERY_MANUAL`; rechaza estados explícitos desconocidos/pendientes/inconsistentes de fees, fills o funding. Los cierres manuales de una estrategia propia todavía pueden formar parte de la muestra: deben segmentarse en investigación. Los registros legacy sin marca de estado no se reescriben ni se certifican retrospectivamente como auditados.

El motor comparte una sola lectura de estadísticas ante misses concurrentes y cachea el resultado hasta cinco minutos, invalidando tras cierres/cambios de contexto. La consulta está limitada a 500 candidatos por defecto y proyecta sólo campos usados por Learning, sin traer los snapshots completos de `thesis`. Los descartes posteriores por evidencia incompleta pueden reducir la muestra útil por debajo de 500; no se promete rellenarla recorriendo más historial. El reporte diario/semanal/mensual es otro camino: conserva lecturas sobre posiciones y todavía debe vigilarse al aumentar el historial.

| Parámetro | Valor de fábrica |
| --- | --- |
| Muestra mínima por grupo | 50 trades |
| Ventana | Últimos 500 trades elegibles |
| Vida media del peso | 90 días |
| Bloques símbolo/día mínimos con confianza | 10 |
| Tamaño efectivo mínimo | 20 |
| Intervalo de confianza | 95%, remuestreo por bloques símbolo/día |
| Ajuste efectivo Score | −2 a +2 puntos |
| Multiplicador sizing | 0,80 a 1,05 |

Prioriza estrategia+régimen+dirección, después estrategia+régimen y estrategia. Con confianza activada, intervalo de expectativa debe excluir cero para ajustar; si inconcluso, es neutro. Grupos solapados no suman trades independientes.

Puede mejorar/reducir modestamente Score y tamaño. **No modifica régimen, disparadores, stop, target ni límites duros. Learning nunca salta hard risk limits.** Desactivar confianza usa expectativa de grupos con muestra suficiente, dentro de los mismos topes.

## 24. Ejemplo completo

Ejemplo **ilustrativo** de ETHUSDT; valores redondeados, sin representar un trade real ni garantizar todos los pasos.

1. ETHUSDT cumple universo, volumen/spread y entra Top N.
2. Watch Priority lo lleva a Active Watch.
3. Contexto 1h/4h indica TREND_UP, volatilidad NORMAL.
4. Corrección real y recuperación cumplen Trend Pullback LONG, estructura, momentum y volumen.
5. La recuperación sucede al menos 15 segundos después del inicio de la corrección. Una vela 1m CLOSED posterior y el cruce de su trigger actual confirman; Opportunity conserva episodio. **Score ilustrativo 74**.
6. Batch/revalidación/cooldown/Risk aprueban. Capital **1.000 USDT**, stop **2%**, techo riesgo **0,5% = 5 USDT**.
7. Sin multiplicadores, nocional aproximado `5 / 0,02 = 250 USDT`. Con Score 74, calidad `(74 − 55) / 35 ≈ 0,543`: si los demás factores son 1, solicita **2,71 USDT de riesgo** y **135,71 USDT de nocional** antes de presupuestos, costos y cuantización.
8. A entrada **2.000 USDT**, cantidad antes de cuantizar ≈ **0,0679 ETH**. Margen suficiente a 1×; no usa necesariamente máximo 3× del perfil Moderado.
9. Confirma fill/post-fill risk; SL alrededor de **1.960**, TP de **2.080** (2,0R), sujetos a filtros/niveles reales.
10. A **2.032** (0,8R) intenta parcial 33% y, una vez confirmada, BE con buffer. Desde **2.052** (1,3R) un swing fresco puede mejorar trailing.
11. Remanente cierra por trailing o TP. Guarda fills, fees, funding, PnL neto, R y causa; entra cooldown y aporta muestra a Learning.

Los 5 USDT eran un techo, no necesariamente riesgo concedido. Cualquier control puede terminar en NO TRADE; una salida también puede ocurrir antes de parcial o directamente por target.

## 25. Resumen visual

**Universo → Elegible → Top N → Active Watch → Setup → Confirmación → Opportunity → Score → Ranking → Risk → Sizing → Entry → Protection → Position Management → Exit → Accounting.**

La fila Opportunity comienza a guardarse durante confirmación; la línea muestra el recorrido conceptual hacia evaluación completa.

**En cualquier punto puede terminar en NO TRADE.**

### Estructura y suite canónica

```text
backend/
  src/{config,models,services,utils}/
  test/                 # ejecución, contabilidad, estrategia/risk, recovery, arranque
  test-support/         # mocks financieros y probes de crash reutilizables
  scripts/db-init.js
frontend/
  src/components/
  test/                 # core y navegador
  test-support/
shared/product.json
scripts/{setup,setup-helpers,doctor,check-docs}.js
README.md
package.json / package-lock.json
```

Los grupos backend se ejecutan en procesos separados por dominio: reemplazan el cache CommonJS de modelos/config y necesitan aislamiento para impedir que los mocks financieros se mezclen. Las regresiones transversales de estabilidad están en `backend/test/stability-audit.test.js`; `backend/test-support/mysql-sort-audit.cjs` es un harness explícito para una instancia TEMP de MySQL propia y aislada. Frontend conserva core y navegador. Los tests reutilizables permanecen versionados; resultados, dumps y research temporal usan TEMP fuera del checkout y se eliminan al finalizar.

## Referencia técnica opcional

### Telemetría prospectiva e instalación limpia

La instalación sobre DB vacía crea `TelemetrySnapshots` mediante el esquema canónico (`models` + `schema.initialize`): clave única `snapshotKey`, kind/stage/status, scheduledAt/observedAt, contexto mode/settlement/paperGeneration/measurementStartedAt, Opportunity/Position y evidencia JSON. No hay migración ni backfill de mediciones anteriores. Los nuevos estados estratégicos se conservan en `Opportunity.features.microEntry` y su lifecycle; la evidencia final queda en `Position.thesis.strategyEntryEvidence`, economics y execution. Runtime registra packageVersion, build `MICRO_ENTRY_V1`, gitCommit/gitDirty o reason de indisponibilidad, fingerprint efectivo, `algorithmContract`, modo, asset y startedAt. El fingerprint incluye configuración de policy y reglas internas: paths BO y retest obligatorio >2 ATR, trigger micro TP/MR, midpoint congelado, rearm después de restart, proyección PAPER para sizing y método de reserva economics. Shadow-only no cambia este fingerprint.

Ownership de market data: Watch, posiciones abiertas y Opportunities pre-entry persistidas en `DETECTED`/`WATCHING`/`READY` conservan conjuntamente el símbolo, dentro de modo/asset/medición actuales. Salir del Watch no cierra 5m/1m/Shadow mientras exista otro owner; terminalizar un episodio libera sólo su referencia. La unión deduplicada se recupera desde DB al arrancar y se revisa al cambiar el Watch, en maintenance y después de transiciones terminales. Watch sigue teniendo 25 miembros; subscriptions adicionales no cambian ranking ni membresía. El reconnect/reciclado existente usa ese mismo conjunto.

MR conserva metadata de transición hasta Events: `RSI_EXTREME_ARMED` identifica el arming real una sola vez por candidate; `RSI_EXTREME_UPDATED` identifica un extremo más profundo, sin crear un nuevo arming ni cambiar sus reglas. Los eventos incluyen identidad, dirección, timestamps, RSI/precio y rango congelado. Recovery no reproduce el arming histórico. Los rechazos RR guardan en `Opportunity.decisionHistory.terminal.rejectionEvidence` y en el evento terminal del lifecycle los valores del cálculo que falló: entry/stop/target, RR, riesgo por unidad, ATR y observedAt. Net economics conserva además projected fill, quantity, fees y reserve. No reemplazan la evidencia de detection/confirmation; un projected fill aún no calculado queda null con reason. No requiere schema nuevo ni reescribe históricos.

**Whale / Order Flow es SHADOW ONLY:** no participa en estrategias, Score, ranking, Risk, sizing ni exits. Por símbolo suscripto utiliza dos conexiones públicas: `aggTrade`/`forceOrder` combinados y depth20 separado; no usa credenciales ni APIs privadas. Según Binance, buyer maker=true significa venta agresiva; false, compra agresiva. Agrega ventanas 10/30/60s de notionals, ratio, counts y máximos. P99 usa notionals de **aggregate trades**, mínimo 1000 observaciones (aproximadamente diez observaciones en la cola superior); menor muestra produce null. No identifica traders ni afirma observar cada trade individual.

Depth20 mide notional/imbalance, persistencia del signo y estado de secuencia de snapshots parciales; no reconstruye un book completo ni atribuye intención a una orden. Usa `wss://fstream.binance.com/public/stream` con `depth20@500ms`; aggTrade/forceOrder usan una conexión separada en `/market/stream`. Ambos transportes tienen retry/ownership propios: un fallo/reconnect/gap de depth invalida su book/persistencia sin inventar cobertura de aggressive flow ni afectar execution liquidity. `forceOrder` SELL representa liquidación LONG y BUY SHORT; Binance publica sólo el último evento por símbolo en su ventana de 1000ms, por lo que los agregados no son liquidaciones exhaustivas. OI público se intenta cada 120s/símbolo. Top trader position ratio está deshabilitado: `null / UNAVAILABLE_REQUIRES_API_KEY`; no usa credenciales, no consulta ese endpoint y no genera retries por su ausencia. Una cola secuencial global permite como máximo una consulta shadow cada 2s, timeout 4s y backoff 5min ante 418/429. Datos faltantes/stale quedan null con calidad/coverage explícitos. `TRADING_V3_SHADOW_FLOW=0` deshabilita captura shadow sin cambiar decisiones.

Buffers: máximo 10000 eventos por buffer/símbolo y cinco minutos; corte/truncamiento invalida cobertura completa. Cada ventana 10/30/60s registra `coverageStart`, `windowCoverageMs` y `continuityEpoch`: sólo es `OBSERVED_STREAM` al cubrir continuamente toda esa ventana. Cold start/reconnect/gap reinician cobertura; un socket caído es `UNAVAILABLE`. Cero eventos con cobertura parcial no significa cero flujo observado. Un gap también reinicia persistencia de depth. Se persisten agregados por milestones, no ticks: detección, comienzo de confirmación, acceptance/retest/reclaim, continuación/reversión, admisión y fill. Cola DB de 256 descriptores, batches de hasta 32, dedup por clave única; producer no bloquea y descarta nuevos snapshots al llenarse. Captura y DB se difieren con `setImmediate`, cediendo entre snapshots; `milestoneAt`, `snapshotObservedAt` y `captureLagMs` evitan presentarlos como datos históricos exactos del milestone. Drops/failures/persisted se cuentan; sin retries complejos. Los snapshots de +60s/+300s incluyen contexto shadow disponible. `prospectiveTelemetry` en overview expone estado, requests y counters. `ENGINE_RUNTIME_TRACE` vincula los metadatos de software al intento de START; la inspección Git es asíncrona y no bloquea los gates ni la gestión de precios.

**First minutes:** seis observaciones programadas desde entryFilledAt: +15/+30/+60/+120/+180/+300s. El commit financiero PAPER termina antes de encolar schedules; LIVE confirma SL/TP antes de notificar observadores. Ningún INSERT de telemetría pertenece a la transacción financiera. Scheduler independiente, fail-open e idempotente por `snapshotKey`: un barrido inicial paginado de hasta 100 posiciones por consulta, en la medición actual, recupera schedules incluso tras crash entre commit y enqueue o cierre rápido; después revisa cada 30s sólo posiciones modificadas desde el inicio del pase anterior, con un segundo de solapamiento y proyección compacta. No relee todo el historial cerrado cada 30s ni escribe Positions/Fills/accounting. Horizontes recuperados más de tres segundos tarde se insertan `MISSING / SCHEDULE_RECOVERED_TOO_LATE`, sin precio ni R; los futuros quedan PENDING. Guarda precio de contrato/mark observado, R bruto de precio, remanente, SL/TP y parcial/BE/trailing. Offline, tick stale/ausente o posición ya cerrada registra MISSING y reason, nunca interpola ni utiliza una vela futura. Las posiciones se leen juntas, sin N+1; un horario perdido o posición cerrada no calcula Shadow ni lee el mercado. Falla DB: backoff de 30s con cola acotada; el tiempo perdido se documenta como MISSING.

`TRADING_V3_SHADOW_FLOW=0` desactiva streams/OI y también los INSERT de hitos Shadow; First Minutes sigue independiente, sin adjuntar el bloque Shadow a +60/+300s. La persistencia Shadow tiene cola 256, lotes 32 y dedup cache 4096; tras error descarta explícitamente el trabajo opcional afectado y espera 30s, sin rellenar precios antiguos. `milestoneAt` conserva el instante del evento, `snapshotObservedAt` el de captura y `captureLagMs` la diferencia: una captura retrasada no es una observación disponible en la decisión original. Los errores no escapan a los commits financieros, pero los observers comparten CPU/event loop/pool MySQL: fail-open no garantiza cero interferencia bajo saturación.

Los streams 1m son compartidos entre estrategias, para Watch/posiciones/Opportunities activas, cache de diez velas cerradas y una actual, sin hidratación REST ni requests por Strategy×Symbol. Todo restart descarta el certificado/trigger micro transitorio y exige una nueva vela cerrada que abra después del recovery del backend: TP conserva recovery fresca; MR conserva extreme/rango vigentes; BO conserva retest estructural y el requisito sticky, pero exige nueva acceptance/reclaim según su path. No infiere crosses durante downtime. BO >2 ATR en cualquier fase pre-entry cambia al mismo episodio WAITING_RETEST, conservando TTL/detección/level, sin rechazo terminal por ese único motivo. MR congela el rango desde el arming aun si todavía no puede crear Opportunity; cambios incompatibles usan `MR_RANGE_CHANGED`, sin reanclar midpoint. TP registra detection/confirmation/final telemetry con timestamps; FINAL_ADMISSION/ENTRY usan escalares actuales, no el snapshot de detección. Scanner Top100/Watch25/3m, Risk BALANCED, pesos y exits TP/BO se conservan; los nuevos minScore se describen en la sección 12. Trailing añade candidatos rechazados (motivo/candidato/stop) como diagnóstico limitado a un evento por posición/motivo cada cinco minutos, sin Telegram. Market data añade evidencia de REST fallback, event time inválido, out-of-order, reconexión/stale micro y scan-analysis failure con motivo real.

Sizing PAPER, economics y fill usan `projectedPaperFill`: stop distance, riesgo y margen se calculan con esa misma proyección adversa. Depth adquirido para una quantity mayor puede reutilizarse conservadoramente al bajar quantity; settlement final conserva hasta cuatro pasadas y nunca aumenta quantity después de autorización. La reserva economics conserva su fórmula y registra por separado timestamps/freshness de spread, liquidez, volatilidad y depth; un timestamp desconocido queda null.

Funding PAPER actualiza funding/netPnl/realizedR y cash en la misma transacción; con initialRiskUsd > 0, `realizedR = netPnl / initialRiskUsd`, también después de un parcial. No cambia la definición monetaria de netPnl.

Fuentes públicas: [Binance WebSocket market streams](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/ws-streams/market), [Binance Futures market data](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data). Estos datos permiten estudiar asociaciones futuras; no constituyen evidencia de edge validado.

| Tema | Fuentes productivas |
| --- | --- |
| Arranque, batch, revalidación y recovery | [engine.js](backend/src/services/engine.js) |
| Defaults / configuración / perfiles | [policy.js](backend/src/services/policy.js), [policy-validation.js](backend/src/services/policy-validation.js), [risk-profiles.js](backend/src/services/risk-profiles.js) |
| Universo / Watch | [universe.js](backend/src/services/universe.js), [scanner.js](backend/src/services/scanner.js) |
| Datos / features / régimen | [market.js](backend/src/services/market.js), [features.js](backend/src/services/features.js), [regime.js](backend/src/services/regime.js) |
| Estrategias / confirmación | [selector.js](backend/src/services/selector.js), [strategies.js](backend/src/services/strategies.js), [alpha.js](backend/src/services/alpha.js), [rsi-state.js](backend/src/services/rsi-state.js), [pullback-trace.js](backend/src/services/pullback-trace.js) |
| Episodios / evidencia | [opportunity-lifecycle.js](backend/src/services/opportunity-lifecycle.js), [score-snapshot.js](backend/src/services/score-snapshot.js) |
| Score / riesgo / capital | [scoring.js](backend/src/services/scoring.js), [portfolio.js](backend/src/services/portfolio.js), [reinvestment.js](backend/src/services/reinvestment.js) |
| Ejecución / salidas | [execution.js](backend/src/services/execution.js), [exit.js](backend/src/services/exit.js), [paper-costs.js](backend/src/services/paper-costs.js), [binance.js](backend/src/services/binance.js) |
| Contabilidad / historial | [accounting.js](backend/src/services/accounting.js), [position-history.js](backend/src/services/position-history.js) |
| Learning | [learning.js](backend/src/services/learning.js), [learning-confidence.js](backend/src/services/learning-confidence.js) |

Checks documentales: `npm run docs:check` y `git diff --check`. Las posiciones conservan su policySnapshot efectivo y su fingerprint; producto: Trading Bot V3.

## Base de datos y credenciales

Hay un único mecanismo canónico: **npm run db:init**. Crea las tablas e índices finales y una configuración PAPER detenida; ejecutarlo de nuevo es idempotente. No elimina datos ni transforma silenciosamente esquemas incompatibles. El arranque verifica el esquema: no lo altera. El usuario inicial se crea mediante **npm run setup**; si existe, conserva su acceso.

Las **14 tablas** son: Users, ExchangeCredentials, TelegramConfigurations, Configurations, FinancialAccounts, RiskStates, MarketSnapshots, Opportunities, Decisions, Positions, Orders, Fills, Events y TelemetrySnapshots. Órdenes/fills tienen FK a Positions y Decisions a Opportunities. `positionId/opportunityId` de TelemetrySnapshots son vínculos lógicos, sin FK declarada. Una instalación limpia crea TelemetrySnapshots y sus índices; una DB anterior puede carecer de ella. El arranque actual exige las 14 tablas, aunque la telemetría no es una dependencia de las transacciones financieras: si falta, `SCHEMA_TABLE_MISSING` identifica `telemetryOnly=true` y bloquea el arranque sin hacer DDL. Una actualización debe revisarse y autorizarse por separado; esta auditoría no crea tablas en la DB existente.

Los importes financieros usan DECIMAL y la contabilidad modifica saldos en transacciones. No se guarda cada tick. MFE/MAE son extremos observados; pueden perder el último tramo antes de un fill nativo. Los timestamps de máximos no existen en registros antiguos y un crossing time no es el tiempo hasta el máximo. OHLC no demuestra orden intrabar. Cierres manuales y trades con incidentes deben separarse de outcomes autónomos al evaluar la estrategia, conservando todos en accounting.

Binance y Telegram se configuran en **Conexiones**. Las claves se cifran con AES-256-GCM usando APP_MASTER_KEY; el navegador recibe únicamente máscara y estado. No se devuelve el secreto guardado. Cambiar o eliminar Binance exige motor detenido y ausencia de exposición LIVE; probar conexión sólo lee Binance. LIVE exige su autorización explícita y controles de cuenta. La sesión usa cookie HttpOnly, SameSite=Strict y Secure cuando se sirve por HTTPS; las escrituras verifican origen y cabecera de aplicación.

No cambies APP_MASTER_KEY de una instalación existente: impediría descifrar sus credenciales. Conservá los secretos fuera del repositorio. Telegram admite selección de eventos importantes y nunca notifica cada tick.

## Responsabilidad de cada pantalla

- **Centro de mando:** estado, PLAY/STOP, capital operativo, riesgo, scanner, posiciones y salud.
- **Mercados:** universo, elegibles, analizados, Active Watch y evidencia de contexto. El badge «Volatilidad Watch · X/Y alta» usa exclusivamente la clasificación `HIGH_VOLATILITY` existente, agregada en `scan.watchVolatility` del `/api/overview` ya consultado. Comparte un `asOf` con sus contextos y muestra carga/datos desactualizados explícitamente. Es observabilidad, sin nuevos gates, scans, llamadas Binance ni polling adicional; alta volatilidad puede reducir oportunidades junto con otros filtros.
- **Oportunidades:** una fila por tesis; calidad, setup, plan, cronología y vínculo a posición.
- **Historial:** posiciones propias cerradas, filtros, detalle y resultados netos. Capital/riesgo están en Centro de mando y Configuración; no existe una pantalla separada «Portafolio» en la navegación actual.
- **Configuración:** motor, scanner, calidad, riesgo, ejecución y una sección por estrategia con entrada, confirmación, stop/target y gestión.
- **Conexiones:** acceso Binance y Telegram. Tener claves guardadas no activa LIVE.

Los detalles muestran cantidad, nocional, margen y leverage disponibles; antes de la asignación financiera indican “Pendiente de sizing”. Un dato no registrado se muestra como no disponible, sin reconstruir evidencia ficticia.

## Comandos y troubleshooting

| Comando | Uso |
| --- | --- |
| npm install | Sólo dependencias root si existen; sin postinstall |
| npm run setup | Configuración inicial, DB, propietario, build y doctor |
| npm run db:init | Esquema final sobre una DB vacía o compatible |
| npm start / npm run dev | Backend y frontend previamente compilado |
| npm run build | Compilar cambios del frontend |
| npm test | Backend y frontend, incluyendo navegador local para QA |
| npm run doctor | Configuración, DB, esquema, acceso y build |
| npm run docs:check | Documento canónico y enlaces |

Después de modificar frontend ejecutá build y recargá la aplicación. Los cambios de backend requieren reiniciar. Un reinicio no sustituye build.

**PLAY tarda:** está preparando universo, velas y WS; no admite entradas con datos incompletos. Consultá scanner y salud. **NO TRADE:** revisá contexto/setup, score y motivo principal de rechazo; no relajes riesgo para forzar actividad. **Datos stale:** bloquea entradas y recupera datos; posiciones protegidas conservan su SL en Binance. **DB incompatible:** ejecutá doctor; db:init no borra ni repara columnas a ciegas. **Sesión vencida:** iniciá sesión nuevamente. **Sin historial:** una base nueva comienza sin resultados; hace falta observación PAPER suficiente.

La evaluación posterior debe separar estrategia, dirección, régimen y score; considerar costos, R:R, MFE/MAE, expectancy R, Profit Factor y drawdown. La cantidad de trades por sí sola no mide éxito. No hay promoción automática a LIVE.

## 26. Resiliencia operativa LIVE

La ejecución conserva un intent durable con identidad propia antes de enviar cada orden. MySQL y Binance no comparten una transacción atómica: una orden puede completarse después de un timeout. El backend consulta esa identidad y sus fills antes de resolver o reintentar; un timeout no habilita un nuevo POST equivalente.

### Protección y recuperación

Una posición OPEN_PROTECTED requiere SL y TP nativos propios confirmados. Estas órdenes permanecen en Binance al cerrar la UI o perder Node/Internet. Parciales, BE, trailing y time stop requieren backend, mercado fresco y ownership. Durante downtime no se inventan acciones ni fills.

El reemplazo de stop persiste su saga y confirma cancelación/protección. Nunca adopta protecciones externas ni empeora un SL confirmado. Falta de hard stop exige resolución o cierre reduce-only cuando lado, cantidad y fills prueban exposición propia. Una exposición contradictoria conserva el bloqueo para revisión.

El named lock MySQL identifica al único proceso operativo. Heartbeat y verificación antes de las mutaciones impiden actuar sin ownership confirmado. Perder DB/lease bloquea acciones financieras y exige START manual después de recuperar autoridad. Un POST ya enviado no puede retirarse por perder el lock.

La recuperación se serializa con ejecución y conciliación. Antes de RUNNING exige policy válida, mercado fresco, accounting resuelto, ausencia de intents inciertos y protecciones propias verificadas. El arranque conserva STOPPED para nuevas entradas; gestión y protecciones no equivalen a autorización para abrir trades nuevos.

### Errores y diagnóstico

| Estado | Comportamiento / acción operativa |
| --- | --- |
| DEGRADED | Entradas bloqueadas; consultar componente y currentSafety. Mantener DB e identidades; no usar PLAY repetidamente como reparación |
| RECONCILING | Verificación Binance/DB serializada. Esperar retry; revisar timeout o contradicciones |
| ORDER_UNCERTAIN | Lookup del clientOrderId original y fills. No repetir ENTRY/CLOSE ni cancelar a ciegas |
| DB DOWN / LEASE_LOST | Sin autoridad financiera. Restaurar DB y lease antes de START |
| MARKET STALE | Invalida señales, reconecta/hidrata y exige frescura, además de CONNECTED |
| POSITION_UNPROTECTED / SAFETY_CLOSE_FAILED | Prioriza protección/resolución propia; revisar exposición real y acceso al exchange |
| COMMISSION_VALUATION_PENDING | Conserva comisiones nativas y reserva provisional; bloquea resultados/admisión que requieren accounting confirmado |
| Startup.lastError histórico, currentSafety confirmado | El error histórico no es un blocker actual; guiarse por la evidencia actual |

429/418 y cooldown Binance impiden hammering. Los errores definitivos se distinguen de resultados POST desconocidos. El SDK binance-api-node puede omitir HTTP status/headers; sin evidencia suficiente se conserva uncertainty y un cooldown conservador. Retry-After sólo se usa si está disponible.

/health expone PID, inicio, uptime, DB/lease, mercado/frescura, accounting, execution, currentSafety, retry y salud de logging. Una falla de log no se transforma en incertidumbre de órdenes. Logs y journal locales están en backend/logs, ignorados por Git; se redactan campos sensibles conocidos y URLs/secretos en excepciones, sin prometer que cualquier texto arbitrario de un driver esté libre de datos sensibles. Tratar esos archivos como evidencia privada.

Rotación local: `backend.jsonl` rota antes de superar 25 MiB y `process-incidents.jsonl` antes de 5 MiB, conservando cada archivo completo bajo un nombre único timestamp/PID/secuencia. No se borran ni sobrescriben archivos históricos. Una línea individual mayor al umbral puede superarlo; un rename temporalmente denegado en Windows conserva el append y reporta degradación. Un fallo de escritura no sale hacia la lógica financiera. El journal lee hasta 64 KiB finales y puede recuperar el último archivo rotado si el append nuevo falló; un registro individual mayor que esa lectura puede requerir inspección manual. La rotación limita archivos activos, **no el total de archivos archivados**: la retención/exportación de incidentes necesita una política operativa autorizada. La escritura sigue siendo síncrona; un disco lento puede retrasar el event loop.

GET /api/live/preflight no envía reemplazos, cierres de seguridad ni cancelaciones Binance. Puede persistir evidencia contable: su readOnly se refiere al exchange, **no** a una transacción SQL de sólo lectura. Para investigar DB sin escrituras se requiere una conexión/transacción MySQL READ ONLY independiente.

### Operación y regresiones

Mantener MySQL, conectividad y backend activos para gestión local. Sleep/hibernación, cortes de red y caída de proceso interrumpen esa gestión. Un supervisor y un monitor externo de health son decisiones de despliegue: el producto no los instala automáticamente.

La suite canónica se ejecuta con npm test. Conserva inyección determinista de fallos, venue simulado, accounting y procesos Node que terminan antes de POST, después de aceptación y después del ACK. Los datos temporales se crean fuera del repo y se eliminan. Estas pruebas verifican lógica e identidad durable; no certifican cortes eléctricos, disponibilidad del exchange ni todos los interleavings de una DB real.

Referencias operativas: [General Info USD-M](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/general-info), [Trade USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade), [Account USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account) y [Market Data USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data).

## 27. Intervenciones manuales desde Binance

Una posición abierta por V3 sigue siendo propia si el usuario la reduce o cierra desde Binance. Eso no convierte una posición abierta externamente en propia. `MANUAL_BINANCE_CLOSE` / `MANUAL_BINANCE_PARTIAL` identifican ejecuciones externas verificadas sobre exposición propia; las órdenes observadas se guardan con su clientOrderId real y no se envían a Binance. El origen es `BINANCE_EXTERNAL`, mostrado como **Cierre manual en Binance** y **Binance externo/manual** en el detalle. Este nombre clasifica una intervención externa compatible: REST no identifica a la persona ni distingue universalmente la app de otro cliente autorizado.

La prueba exige ENTRY propia terminal con fills completos, identidad BOTV3 de esa Position, mismo symbol/positionSide, historial completo y órdenes externas consultables. Cada orden externa debe ser terminal y sus fills deben explicar executedQty y avgPrice. Los fills posteriores reducen de forma monotónica la exposición propia, sin aumento ni cruce de cero. Deben coincidir cantidad resultante y posición Binance; el cierre se revalida por REST antes de finalizar. Las ejecuciones anteriores a openedAt no se atribuyen. Intents financieros ambiguos, otra exposición superpuesta, referencias desconocidas, timestamps incompatibles, liquidación/ADL identificables o evidencia contradictoria mantienen el bloqueo. Binance flat por sí solo nunca prueba cierre.

| Intervención | Política |
| --- | --- |
| Cierre completo propio | Si la prueba es inequívoca, CLOSED, remaining/margin/notional/open risk cero; precio ponderado, PnL, fees y funding reales. No compensar ni reabrir |
| Reducción parcial propia | Si es inequívoca y la orden externa es terminal, contabilizar fills y conservar cantidad inicial histórica; actualizar restante, margen/risk y validar SL/TP para la exposición restante. No alterar el flag de parcial de estrategia por esta acción externa |
| Aumento manual | No adoptar la cantidad adicional. Bloquear por conflicto/evidencia; no sumar sus fills a la contabilidad propia |
| Reversal en un único fill que cruza cero | Bloquear. No separar por estimación fees/PnL entre cierre propio y apertura externa |
| Cierre propio demostrado y apertura opuesta posterior separada | Cerrar contablemente la posición propia; importar la nueva exposición como externa, sin sus fills en PnL propio. Mantener EXTERNAL_POSITION_CONFLICT mientras exista la exposición conflictiva |
| Reapertura manual en la misma dirección durante la verificación | Bloquear; no reutilizar la Position anterior como ownership de la nueva exposición |
| Cancelar/mover SL/TP desde Binance | No adoptar una protección ajena ni relajar la policy. Falta de protección propia válida activa conciliación/ruta de seguridad existente |

Las comisiones se registran desde cada userTrade y siguen el mecanismo canónico de valoración eventual. Funding viene del income nativo; no se suma nuevamente income REALIZED_PNL/COMMISSION además de los fills. Daily/weekly PnL, patrimonio y reinversión continúan usando el accounting existente. Si la evidencia está incompleta se conserva TRADES_OR_EXPOSURE_UNRESOLVED con manualInterventionGate específico.

En ONE-WAY/BOTH, un aumento manual se agrega a la misma posición del exchange: closePosition no separa unidades propias de V3 y unidades agregadas externamente. Este soporte no cambia esas protecciones para intentar separar una exposición conflictiva; bloquea gestión/entradas que requieren ownership demostrado. Una nueva contradicción conserva los fills, PnL y fees de reducciones manuales ya probadas, sin atribuirle los nuevos fills externos.

Los SL/TP pueden quedar terminales o abiertos después de una intervención: consultar sus identidades reales, no asumir cancelación automática. El cleanup autorizado sólo cancela protecciones con clientOrderId BOTV3 de esa Position **y** vínculo/ID persistido coincidente. Un prefijo sin registro suficiente bloquea; una orden externa nunca se cancela. El diagnóstico read-only no ejecuta cleanup y conserva LIVE_ORPHAN_PROTECTION_PENDING hasta que la gestión autorizada lo confirme. Órdenes externas que pueden abrir exposición mantienen conflicto, sin modificarlas.

Durante la consulta, health expone VERIFYING / EXTERNAL_POSITION_CHANGE. Al demostrar seguridad muestra CONFIRMED, blocker null y resolvedAs MANUAL_BINANCE_CLOSE/PARTIAL; resolvedAs conserva el último tipo de resolución mientras continúe confirmado, no constituye un permiso financiero. Position conserva origen, IDs y evidencia de intervención. Events registra detección y conciliación. Un cierre verificado no es un error de trading.

Una sesión previamente RUNNING puede recorrer RUNNING → RECONCILING → CONFIRMED → RUNNING mediante el recovery existente, sólo después del preflight común, accounting/execution/protecciones resueltos y todos los gates actuales PASS. No requiere PLAY únicamente por un cierre manual verificable. Después de restart se conserva la política STOPPED/PLAY explícito; no se crea una nueva autorización LIVE. Reconciliación nunca envía ENTRY para restaurar exposición.

Las regresiones de intervención manual, replay, parciales, aumento/reversal, accounting y recovery están en la suite canónica de ejecución. No utilizan DB ni órdenes LIVE productivas. El frontend verifica etiquetas y origen con navegador aislado.


PLAY/STOP y comunicaciones: START pasa a STARTING antes de preparar el scanner/REST y abrir o reutilizar los streams de Watch y posiciones. Espera hasta 30 segundos después de preparar las subscriptions por una mayoría estricta de contextos utilizables, igual que el quorum de runtime. Un empate o pérdida global bloquea. Un símbolo excluido continúa bloqueado por admisión y el gate final pre-POST. Después exige conciliación CONFIRMED, verifica Binance privado, capital y riesgo; sólo entonces RUNNING habilita entradas. STOP conserva el punto inicial, rendimiento, estadísticas, locks y gestión de posiciones; el timer mide únicamente la nueva ejecución.

«Resetear saldo inicial» requiere LIVE con entradas pausadas (STOPPED o PAUSED), ausencia de posiciones propias/exposición e intents pendientes (incluido histórico), conciliación y accounting confirmados, ownership y saldo Binance de hasta 30 segundos. Usa el máximo canónico min(wallet, equity, disponible más margen propio), truncado a centavos. Se envía en PUT /api/config con resetInitialBalance=true, confirmResetInitialBalance=true, revision y sólo policy.allocatedCapital; guardar normalmente nunca resetea. Reinicia el reporting, costos, neto del día y estadísticas de la medición. Conserva Positions/Orders/Fills/Events, el historial accesible y aprendizaje interno; daily/weekly loss, peak, drawdown y locks continúan sobre la curva original. ENTRY_FAILED sólo se admite con cero cantidad y NOT_SENT/NO_FILL_CONFIRMED definitivo. No existe reset destructivo LIVE.

La generación de reporting queda en `Position.thesis.accountingPeriod`, `Opportunity.decisionHistory.accountingPeriod` y `Decision.proposal.accountingPeriod`. Los registros históricos sin marca corresponden a generación 1. Dashboard, funnel, decisiones y estadísticas usan la medición actual; historial ofrece «Medición actual» y «Todo el historial» (`measurement=all`). Un nuevo período no reutiliza episodios anteriores ni modifica el aprendizaje estratégico. STOP pausa entradas y PLAY conserva saldo inicial, PnL, estadísticas, autorización y generación. El reset también exige que terminen las escrituras de observación pendientes; nunca borra registros ni libera locks de seguridad.

Centro de mando y PLAY seleccionan una sola alerta operativa: seguridad/incidente activo, fallo actual de START, warning y estado normal. «Ver detalle» expande el mismo componente sin otra caja roja, con código y texto alineados a la izquierda; STARTING normal muestra la fase de preparación/verificación. PAUSED/STOPPED sin exposición propia muestra mercado «En espera» y sistema en espera; una posición que necesita seguimiento o un incidente real conserva la advertencia. Conciliación utiliza su estado canónico, independiente de capital/salud global: «Verificada», «Verificando» o bloqueo pendiente. Los incidentes recuperados permanecen en Events/logs y no ocupan la tarjeta de salud. Cuando está sana, ésta muestra mercado, ownership, REST y conciliación, con una sola hora de actualización; los fallos de infraestructura siguen visibles.

Telegram informa inicio completado en RUNNING, pausa de entradas, apertura confirmada, cada parcial real, cierre contable confirmado, incidentes importantes y sus recuperaciones. La categoría engine controla inicio, pausa y recuperación; se conservan tokens, Chat ID y preferencias. Las plantillas usan capital operativo observado del motor o etiquetan expresamente capital asignado si no hay un corte operativo reciente; policy y conteos proceden del contexto persistido de la transición. Apertura usa exposición/fill inicial, SL/TP confirmados y score persistido. Cierre usa neto, bruto, comisiones, funding, R y motivo canónicos. El parcial omite PnL/R porque la fuente existente no distribuye canónicamente comisiones de entrada/funding por reducción. También se omite R:R inicial: el R:R previsto de la Opportunity no confirma el R:R posterior al fill. No se recalcula accounting para notificar.

**Funding y cierre final:** `funding = 0` es un importe conocido; `NULL` o `fundingState.accountingStatus = UNKNOWN/PENDING/INCONSISTENT` representan evidencia no resuelta, nunca un costo cero implícito LIVE. El fill PAPER inicializa funding en cero y los pagos simulados conservan su importe firmado. Para filas PAPER antiguas con NULL, la proyección sólo reconoce cero si entry/cierre y el calendario original prueban que cerró antes del próximo funding, sin pagos ni `lastAppliedTime`; evidencia ausente, contradictoria o un pago vencido mantienen `FUNDING_UNKNOWN`. No se actualiza el historial desde el notifier. La conciliación LIVE conserva sus movimientos confirmados; un NULL permanece desconocido incluso con un calendario favorable. La representación común `realizedResult` expone `fundingAmount`, `fundingKnown`, `accountingComplete`, `realizedR` y `blockingReason`. Sólo un resultado conciliado y completo habilita el cierre final; las fórmulas de PnL/R no cambian.

**Pending/retry y recovery:** `TELEGRAM_PENDING` guarda entorno, Position, motivo/fecha de cierre, evidencia contable, key final, bloqueo, cantidad de intentos HTTP (desconocida para claims antiguos sin evidencia de intento), última evaluación/intent y estado. `FUNDING_UNKNOWN`, `COMMISSION_VALUATION_PENDING`, `REALIZED_R_PENDING` y `ACCOUNTING_INCOMPLETE` conservan WAITING y se reevalúan cada 5 s; checkpoints sin cambios se limitan a 30 s. Fallos anteriores al claim conservan `NOTIFICATION_PREPARATION_FAILED` para retry. Recovery descubre cierres aunque precedan al arranque del notifier o haya faltado el pending. Se limita al entorno/stablecoin seleccionados, generación PAPER o etapa financiera LIVE actual y fecha de esa medición; para cierres sin pending existente utiliza además el último START durable completado antes de arrancar el notifier. El recovery inicial se encola inmediatamente, antes de procesar nuevos eventos START; éstos no desplazan su frontera. Sin una frontera verificable no reproduce históricos. Procesa hasta 25 filas por ciclo con cursor runtime; al reiniciar vuelve a descubrir ese alcance y deduplica. Pendientes durables de la misma medición siguen resolviéndose aunque precedan al último START. No recorre otras mediciones ni hace llamadas Binance/Telegram para reconstruir accounting.

**Idempotencia:** parcial usa `position:<id>:partial:<orderId>` y cierre `position:<id>:close`: un parcial nunca sustituye al final. El claim durable bajo lock del singleton precede al HTTP y conserva como máximo un POST por key. `SENT` termina el pending en DONE; `CLAIMED` tras crash o `DELIVERY_UNCONFIRMED` quedan en REVIEW_REQUIRED, con evidencia explícita y sin reenvío automático. Telegram no ofrece exactamente-once físico: una caída entre claim/HTTP/ACK persistido puede dejar una entrega no confirmable y requiere revisión; no se declara SENT/DONE ni se arriesga duplicarla. Preferencias deshabilitadas antes del claim conservan WAITING para reevaluación; un claim ya persistido, incluso deshabilitado/suprimido, no se reenvía automáticamente. Tests usan exclusivamente transporte y persistencia simulados.

No se envían IDs, UUIDs, JSON, scanner rutinario, oportunidades, decisiones, cálculos de score, conciliaciones normales ni ajustes internos de stop. Los problemas de mercado esperan 10 s; si se recuperan antes no avisan. Deduplicación durable por transición, posición, parcial/incidente, recuperación sólo de incidentes notificados y cooldown de 5 min para problemas no críticos repetidos. Los críticos son inmediatos. Un inicio pendiente espera a que finalice START; las transiciones antiguas no se reanuncian después de restart. Telegram no reintenta un POST ambiguo. Los cierres pendientes de contabilidad conservan su marca durable y un cierre entregado no se vuelve a enviar tras restart.

## Revisión intradía de las tres estrategias — 17/10/2026

Este informe corresponde a la implementación estratégica anterior. Sus tablas de parámetros siguen vigentes; los resultados de validación y hallazgos de estabilidad posteriores están en la auditoría siguiente. Las cifras de tests de cada informe identifican su propia corrida, no una única medición acumulada.

### A. Diagnóstico inicial

Esta revisión implementa una hipótesis funcional, no una optimización estadística. El objetivo experimental de 8–15 cierres diarios no es una cuota y no interviene en decisiones. Se inspeccionaron policy, régimen, selector, scanner/Active Watch, estrategias, Alpha, Score, microconfirmación, ExitManager y ejecución/admisión. No se consultó la base productiva ni el proceso del bot para obtener métricas. Los valores anteriores de las tablas son **defaults anteriores del código**, no una lectura de la policy guardada del usuario.

**Trend Pullback:** ya exigía dirección primaria 1h y veto fuerte 4h, corrección observada ≥ 0,30 ATR15m, recovery al menos 15 segundos posterior y vigente hasta 10 minutos, precio dentro de 1 ATR15m de EMA20, EMA20 5m/ROC favorables, participación y microcontinuación 1m real. Estructura/slope débiles puntuaban; sólo oposición clara vetaba. Stop estructural con buffer 0,45 ATR15m y mínimo 1 ATR. Score 56. Parcial 33% y BE a 1,25R, trailing swing desde 1,75R, target 2R. Time stop de 24 horas con R actual < 0,25, sin máximo absoluto: una posición con más progreso podía durar días. La profundidad, Score y protección tardía son limitantes plausibles; su impacto en frecuencia no se midió en mercado.

**Mean Reversion:** ya tenía extremo RSI, RANGE no HIGH_VOL, posición extrema del rango, vela 1m cerrada, cruce actual y midpoint congelado. RSI no autorizaba comprar/vender por sí solo. RSI14 y rango previo de 20 velas ya existían como constantes en `features.js`. RSI dinámico 5/7/9 era descriptivo: cambiar los extremos medios cambia esa referencia, no agrega un trigger RSI. Score 55, bandas 70/30. Parcial 50% a 0,8R, BE desde 0,8R, trailing 1,25R/1,5 ATR15m, estancamiento a 6 h. El ranking global no garantizaba cobertura RANGE: su claridad basada en separación/eficiencia suele ser menor que TREND. En el escenario sintético de 30 TREND + 6 RANGE igualmente líquidos, el selector anterior daba cero RANGE en Watch25 y el nuevo da cuatro. Eso demuestra el mecanismo de desplazamiento, **no** la distribución ni cantidad de rechazos del mercado real. No se alteró `regime.classify` para fabricar rangos.

**Breakout:** ya ofrecía acceptance CLOSED 1m o retest/reclaim, sin debounce adicional. Mantenía rango vigente, ROC, participación, dirección, anti-chase y retest obligatorio con vela 5m conocida > 2 ATR5m. Target 2R y stop nivel roto ± 0,50 ATR15m quedaban fijados al detectar; las revalidaciones actualizaban la entrada al precio actual. Con riesgo inicial por unidad `d` y avance adverso para la entrada `x`, el R:R bruto disponible pasa a `(2d − x)/(d + x)` y cae bajo 1,5 cuando `x > 0,2d`; economics neto puede rechazar antes. Es una limitación geométrica comprobable, no evidencia de su incidencia real. No se encontró otra espera temporal estratégica que pudiera eliminarse con seguridad. El batch compartido de 3 segundos se conserva; no se amplió target ni se inventó un fill histórico para salvar R:R.

**Hallazgos comunes:** TTL ya era 8 minutos desde detección original; no se renueva con confirmaciones. Cooldown ya era 10 minutos tras cierres protegidos y 20 tras stop loss. Score insuficiente puede mantener una tesis en observación; no evita TTL, viabilidad ni economics. No hay medición de cuánto aporta cada rechazo Score/setup/R:R/TTL/confirmación. El BE anterior podía habilitarse por R observado aun cuando el parcial no quedara confirmado. La nueva policy exige parcial confirmado, manteniendo la semántica de snapshots antiguos.

Precisión sobre cooldown: `symbol-cooldown.js` clasifica por motivo de cierre, no por signo del PnL. TP/trailing/BE/protegido usan hasta 10 minutos; TIME_STOP conserva 20 minutos de fábrica incluso si ese cierre resulta positivo. Se preservó esta regla más conservadora: no hay evidencia de que el cooldown sea el cuello de botella y no se lo redujo por introducir caps temporales.

**Discrepancias documentales corregidas:** el README decía en una regla general que HIGH_VOL vetaba a todas las estrategias, aunque el código ya sólo lo hacía con MR; el ejemplo describía persistencia temporal como confirmación, aunque la autoridad real era CLOSED 1m + trigger actual. `confirmationSeconds` es legacy sin espera efectiva. `trailingAtr = 2,5` de TP no controla SWING: su buffer efectivo sigue siendo 0,25 ATR15m en ExitManager. No se añadió un parámetro ficticio para eso.

### B. Configuración final implementada

Referencias de tests: **Alpha** = [alpha-engine.test.js](backend/test/alpha-engine.test.js); **Intradía** = [intraday-strategies.test.js](backend/test/intraday-strategies.test.js); **Parity** = [parity.test.js](backend/test/parity.test.js); **Exec** = [execution.test.js](backend/test/execution.test.js). Los campos de policy de estas tablas están en `backend/src/services/policy.js → strategyDefaults.<ESTRATEGIA>` salvo que se indique otro archivo. Los valores explícitos guardados tienen prioridad.

#### Trend Pullback

| Parámetro | Valor anterior | Valor nuevo | Archivo/campo | Justificación | Test |
| --- | --- | --- | --- | --- | --- |
| Habilitada | true | true | `enabled` | Mantener estrategia | Alpha/Parity |
| Score mínimo | 56 | 54 | `minScore` | Admitir calidad algo menor sin omitir gates | Alpha umbral; Parity |
| Profundidad mínima | 0,30 | 0,25 ATR15m | `minPullbackDepthAtr` | Correcciones menores realmente observadas | Alpha límites 0,249/0,25 LONG/SHORT |
| Duración mínima | 15 s | 15 s | `minPullbackDurationSeconds` | Recovery posterior real | Alpha 14999/15000 ms |
| Vigencia recovery | 10 min | 10 min | `recoveryFreshnessMinutes` | No reutilizar recovery viejo | Alpha expiración y nueva corrección |
| Distancia EMA20 15m | 1 ATR15m | 1 ATR15m | `pullbackAtr` | Anti-chase con precio actual | Alpha precio actual vs contexto |
| RSI de calidad LONG/SHORT | 48/52 | 48/52 | `recoveryRsiLong/Short` | Referencia de calidad, no gate | Alpha |
| Participación / calidad volumen | 0,08 / 0,35 | 0,08 / 0,35 | `minParticipationRatio`, `minVolumeRatio` | Mantener actividad ejecutable | Alpha/Parity |
| Volumen fiable | 60 s o última 5m cerrada | Igual | `minVolumePaceElapsedSeconds` | Evitar pace prematuro | Alpha |
| Fuente setup / espera legacy | PERSISTENCE / 15 s | Igual | `confirmationMode/Seconds` | Micro 1m sigue siendo autoridad | Alpha/Parity certificados inválidos |
| Contexto y momentum | 1h, veto 4h, EMA20 5m, ROC | Igual | `regime.js`, `alpha.js` | Preservar dirección y recuperación | Alpha/Parity |
| Flags estructurales legacy | false/false/false/true | Igual | `requireStructuralSwing`, `requireLocalMomentumAlignment`, `requireUnambiguousStructure`, `allowEma50StructureFallback` | Sólo oposición clara veta; no reactivar gates legacy | Alpha |
| Stop | Swing ± 0,45 ATR15m, mínimo 1 ATR | Igual | `stopAtrBuffer`, `alpha.rawSignal` | Stop técnico consistente | Alpha/Parity |
| Target / modo / safety inactivo | 2R / HARD_TARGET / 8R | Igual | `targetR`, `exitMode`, `safetyTargetR` | Conservar TP final y compatibilidad existente | Intradía/Parity |
| Parcial | 33% a 1,25R | 33% a 0,8R | `partialFraction`, `partialAtR` | Realizar parte antes | Intradía PAPER; Exec LIVE ambos lados |
| BE | 1,25R; podía habilitarse por precio | 0,8R después de parcial confirmada | `breakEvenAtR`, nuevo `breakEvenAfterPartial=true` | No dar por realizado un parcial fallido | Intradía/Exec parcial rechazado |
| Inicio trailing | 1,75R | 1,3R | `trailingAtR` | Proteger remanente antes del target | Intradía LONG/SHORT |
| Trailing efectivo | SWING 15m + buffer 0,25 ATR | Igual | `trailingMode`, `exit.trailingPrice` | Mantener estructura y monotonicidad | Intradía/Exec |
| Distancia ATR legacy | 2,5; inactiva en SWING | Igual, inactiva | `trailingAtr` | No simular un cambio sin efecto | Alpha/Exit |
| Estancamiento | >24 h, R actual <0,25 | >3 h, R actual <0,25 | `timeStopHours` | Liberar posiciones sin progreso | Intradía PAPER/LIVE |
| Permanencia máxima | Sin campo/límite | >8 h; 0 desactiva | Nuevo `maxHoldingHours` | Salida por ruta existente, sin tocar riesgo | Intradía cap antes de trailing/recovery |

#### Mean Reversion

| Parámetro | Valor anterior | Valor nuevo | Archivo/campo | Justificación | Test |
| --- | --- | --- | --- | --- | --- |
| Habilitada / contexto | true / RANGE no HIGH_VOL | Igual | `enabled`, `selector.js` | No operar contra tendencia | Alpha/Parity |
| Cobertura Watch | Ranking global, sin reserva | Hasta 4/25 adaptativos | `scanner.choose/rangeCandidate` | Acceso real a RANGE elegibles | Intradía scanner + suscripciones |
| Score mínimo | 55 | 53 | `minScore` | Mayor acceso sin saltar reversión | Alpha/Parity |
| RSI 5m | 14 | 14 | `features.calculateStructure` | Ya existía; sin nuevo control | Alpha indicadores/Parity |
| Sobrecompra / sobreventa | 70/30 | 68/32 | `overbought`, `oversold` | Armar extremos algo antes | Alpha e Intradía LONG/SHORT |
| Dinámico | true | true | `dynamicEnabled` | Evidencia descriptiva existente | Alpha |
| Extremo medio SHORT/LONG | 75/25 | 74/26 | `shortMediumThreshold`, `longMediumThreshold` | Alinear referencia intermedia | Alpha bandas dinámicas |
| Extremo fuerte SHORT/LONG | 80/20 | 80/20 | `shortExtremeThreshold`, `longExtremeThreshold` | Mantener extremos fuertes | Alpha |
| Recuperación descriptiva normal/media/fuerte | 5/7/9 | 5/7/9 puntos RSI | `trailMin/Med/Max` | No convertirla en trigger | Alpha |
| Recuperación fija descriptiva | 5 | 5 puntos RSI | `fixedTrail` | Compatibilidad si dinámico OFF | Alpha |
| Vigencia extremo | 15 min | 15 min | `extremeValidityMinutes` | No renovar al profundizar | Alpha/strategic-update |
| Range position LONG / SHORT | ≤0,40 / ≥0,60 | Igual | `maxRangePositionLong`, `minRangePositionShort` | Mantener entrada cerca del extremo | Alpha/Parity |
| Participación / observación volumen | 0,08 / 60 s o cerrada | Igual | `minParticipationRatio`, `minVolumePaceElapsedSeconds` | Actividad mínima real | Alpha/Parity |
| Fuente setup / espera legacy | PERSISTENCE / 15 s | Igual | `confirmationMode/Seconds` | Confirmar con 1m CLOSED y cruce actual | Intradía/Parity |
| Cooldown RSI legacy | 20 min | Igual, cooldown compartido | `cooldownMinutes` | No reducir indiscriminadamente | Alpha/episodios |
| Stop | Swing ±0,35 ATR15m, mínimo 1 ATR | Igual | `stopAtrBuffer`, `strategies.meanReversion` | Preservar invalidación técnica | Alpha/Parity |
| Target / modo | Midpoint congelado / HARD_TARGET | Igual | `rangeMid`, `alpha.exitPolicy`, `exitMode` | No mover midpoint para mejorar R:R | Intradía/Parity |
| Safety target legacy | 8R, inactivo | Igual, oculto en MR | `safetyTargetR` | MR no admite runner | Alpha/frontend |
| Parcial | 50% a 0,8R | Igual | `partialFraction`, `partialAtR` | Ya coincidía con objetivo | Intradía PAPER/Exec LIVE |
| BE | 0,8R por elegibilidad previa | 0,8R con parcial confirmada | `breakEvenAtR`, nuevo `breakEvenAfterPartial=true` | Evitar BE tras reducción fallida | Intradía/Exec |
| Trailing | ATR desde 1,25R; 1,5 ATR15m | Igual | `trailingMode`, `trailingAtR`, `trailingAtr` | Proteger sin cambiar distancia | Intradía/Exec |
| Estancamiento | >6 h, R actual <0,25 | >2 h, R actual <0,25 | `timeStopHours` | Gestión de pocas horas | Intradía PAPER/LIVE |
| Permanencia máxima | Sin campo/límite | >4 h; 0 desactiva | Nuevo `maxHoldingHours` | Ruta habitual de cierre | Intradía cap/recovery |

#### Breakout

| Parámetro | Valor anterior | Valor nuevo | Archivo/campo | Justificación | Test |
| --- | --- | --- | --- | --- | --- |
| Habilitada / contexto | true / dirección 1h, veto fuerte 4h | Igual | `enabled`, `regime.js`, `selector.js` | Mantener dirección segura | Alpha/Parity |
| Score mínimo | 55 | 53 | `minScore` | Aceptar calidad moderada válida | Alpha/Parity |
| Lookback rango 15m | 20 velas anteriores | Igual | `features.calculateStructure` | Ya implementado, no nuevo knob | Alpha |
| Compresión máxima | 1,05 | 1,10 | `maxCompression` | Permitir compresión algo menor | Alpha límite 1,101 |
| Extensión mínima / máxima | 0,15 / 1,80 ATR5m | 0,15 / 1,50 ATR5m | `minExtensionAtr`, `maxExtensionAtr` | Entrada menos extendida | Alpha límites simétricos |
| Participación mínima | 0,08 | 0,08 | `minParticipationRatio` | No relajar actividad operativa | Alpha/Parity |
| Referencia volumen Score | 1,00 | 0,80 | `minVolumeRatio` | Calidad menos exigente, no nuevo permiso | Alpha score/Parity |
| Observación volumen | 60 s o última 5m cerrada | Igual | `minVolumePaceElapsedSeconds` | Evitar pace no fiable | Alpha |
| Referencias expansión/cuerpo/cierre | 0,90 / 0,40 / 0,60 | Igual | `minAtrExpansionRatio`, `minBodyToRange`, `minCloseLocation` | Calidad, no gates adicionales | Alpha |
| Cierre viable direccional | ≥0,25 | Igual | `viabilityCloseLocation` | Mantener rechazo de cierre adverso | Alpha/Parity |
| ROC / rango vigente / aceptación o reclaim | Obligatorios | Igual | `alpha.checks`, `micro-entry.js` | No perseguir ruptura inválida | Alpha/strategic-update/Parity |
| Vela 5m sobreexpandida | >2 ATR5m exige retest | Igual | `algorithm-contract.breakoutOverexpansionAtr` | Mantener anti-chase | strategic-update/Parity |
| Fuente setup / espera legacy | PERSISTENCE / 10 s | Igual | `confirmationMode/Seconds` | Ya no agrega debounce; conservar 1m CLOSED | Alpha/Parity |
| Stop | Nivel roto ±0,50 ATR15m | Igual | `stopAtrBuffer`, `alpha.rawSignal` | Invalidación técnica original | Alpha/Parity |
| Target / modo / safety inactivo | 2R / HARD_TARGET / 8R | Igual | `targetR`, `exitMode`, `safetyTargetR` | No ampliar target para salvar economics | Intradía/Parity |
| Parcial | 33% a 0,8R | Igual | `partialFraction`, `partialAtR` | Ya coincidía con objetivo | Intradía PAPER/Exec LIVE |
| BE | 0,8R por elegibilidad previa | 0,8R con parcial confirmada | `breakEvenAtR`, nuevo `breakEvenAfterPartial=true` | Requiere reducción real | Intradía/Exec |
| Inicio trailing | 1,25R | 1,1R | `trailingAtR` | Proteger antes la ruptura | Intradía |
| Trailing | ATR ×1,75 | ATR ×1,50 de 15m | `trailingMode`, `trailingAtr` | Menor devolución de beneficio | Intradía/Exec |
| Estancamiento | >8 h, R actual <0,25 | >2 h, R actual <0,25 | `timeStopHours` | Cortar ruptura sin progreso | Intradía PAPER/LIVE |
| Permanencia máxima | Sin campo/límite | >6 h; 0 desactiva | Nuevo `maxHoldingHours` | Cierre existente antes de otros exits | Intradía cap/recovery |

**Compartidos conservados:** Score fallback 52, TTL 8 min, cooldown protegido 10/stop loss 20, R:R mínimo geométrico y neto 1,5, pesos de Score, todos los presets y presupuestos financieros, fees/reservas, depth/spread, filtros Binance, sizing, margen/leverage/liquidación, protecciones, reconciliación, ownership, lease, idempotencia, posiciones externas, ledger y persistencia de trades. Los valores estratégicos pedidos están implementados. Las precisiones operativas son: TIME_STOP mantiene cooldown 20 incluso con PnL positivo; los límites temporales son solicitudes seguras de salida, no garantía de cierre bajo caída de datos/infraestructura; `trailingAtr` TP permanece inactivo en SWING y RSI14/lookback20 siguen constantes efectivas.

### C. Cambios en código y alcance

| Grupo | Archivo / función | Motivo |
| --- | --- | --- |
| Estrategias / selección | `backend/src/services/scanner.js` — `rangeCandidate`, `MarketScanner.choose` | Cobertura RANGE, ranking/residencia por pool, devolución de capacidad, exclusión de inelegibles/sin estrategia; no cambia régimen ni suscripciones |
| Policy | `backend/src/services/policy.js` — `strategyDefaults`, `mergePolicy` | Nuevos valores y adopción explícita de campos nuevos en policies guardadas |
| Policy | `backend/src/services/policy-validation.js` — `strategyExitLimits`, `policyIssues` | Validar flag BE y máximo temporal 0–24 h, coherente con estancamiento |
| Contrato | `backend/src/services/algorithm-contract.js` | Identificar nueva selección y semántica de salida en fingerprints; no crea otra policy |
| Salidas | `backend/src/services/exit.js` — `retainBreakEven`, `timeStopDue`, `onPrice` | Revalidar parcial bajo lock, estancamiento/cap por snapshot, prioridad de protecciones y cap |
| Salidas | `backend/src/services/stop-improvement.js` — `breakEvenEligible` | BE condicionado a parcial confirmada sólo cuando lo exige ese snapshot |
| Recovery específico de salida | `backend/src/services/paper-recovery.js` — `recoveryLevels`, `possibleTriggers` | Incluir vencimiento absoluto en la revisión conservadora; no cambia reconciliación ni infiere fills |
| Frontend estratégico | `frontend/src/settings-schema.js` — metadata y `managementKeys` | Dos campos necesarios en Configuración → Estrategias: BE tras parcial y permanencia máxima; sin layout/componentes/navegación |
| Tests nuevos | `backend/test/intraday-strategies.test.js` | Scanner real con RANGE, gestión efectiva, monotonicidad, tiempos y compatibilidad |
| Tests ampliados | `backend/test/parity.test.js` | Matriz seis setups, rechazos en ambos adaptadores, commit PAPER real y replay sin duplicar |
| Tests ampliados | `backend/test/execution.test.js` | Parciales LIVE confirmados ambos lados con defaults nuevos, rechazo sin BE |
| Tests adaptados | `backend/test/alpha-engine.test.js` | Nuevos límites, score, bandas RSI y fixtures neutrales fuera de 68/32; conserva verificaciones anteriores |
| Tests adaptados | `backend/test/startup.test.js` | La API aislada conserva el nuevo Score 54 al rechazar un guardado con motor no detenido |
| Tests adaptados | `frontend/test/format.test.mjs` | Límite RSI de UI pasa de 30 a 32 y expectativas de Scores pasan a 54/53 |
| Tests adaptados | `frontend/test/browser-ui.test.mjs` | Expectativa de Scores en Estrategias pasa a 53/53/54; sin cambios de pantallas |
| Documentación | `README.md` | Tablas canónicas, discrepancias y este informe |

No se modificaron pantallas fuera de Estrategias ni estilos/componentes visuales. No se editaron implementación de ejecución, economics, riesgo, contabilidad, modelos, migraciones, servidor ni configuración productiva. El pequeño cambio de recovery es exclusivamente necesario para reconocer el nuevo plazo de salida y preservar su protección conservadora. Dependencias instaladas desde los locks con `npm ci --ignore-scripts`; manifests y locks sin cambios.

### D. Validación técnica

La suite usa `backend/test/helpers.js`: reemplaza modelos/config antes de importar servicios, prohíbe accesos de persistencia inesperados y emplea transportes inyectados. Tests de LIVE significan **adaptador LIVE con exchange simulado**, no órdenes reales. Los tests de navegador usan servidor/estado y perfil temporales.

Comandos de validación (logs de trabajo fuera del repositorio, en TEMP):

```text
npm --prefix backend ci --ignore-scripts --no-audit --no-fund
npm --prefix frontend ci --ignore-scripts --no-audit --no-fund
node --test --test-concurrency=1 backend/test/alpha-engine.test.js backend/test/parity.test.js backend/test/strategic-update.test.js
node --test --test-concurrency=1 backend/test/intraday-strategies.test.js backend/test/parity.test.js backend/test/execution.test.js
node --test --test-concurrency=1 backend/test/intraday-strategies.test.js backend/test/alpha-engine.test.js
node --test --test-concurrency=1 backend/test/intraday-strategies.test.js backend/test/alpha-engine.test.js backend/test/parity.test.js backend/test/execution.test.js
node --test frontend/test/format.test.mjs
npm test
npm --prefix frontend run build -- --outDir <directorio único en TEMP>
npm run docs:check
git diff --check
```

No hay script/configuración de lint en el proyecto; no se agregó uno. El build analiza el frontend y se comprueba sintaxis de archivos backend modificados con `node --check`. Se compararon además todos los defaults compartidos con `git show HEAD:backend/src/services/policy.js`: permanecen idénticos; `git diff --exit-code` confirmó intactas las autoridades de riesgo, economics, ejecución, protecciones, accounting, modelos, config y servidor. No se ejecutan `setup`, `doctor`, `db:init`, migraciones ni `npm start`: podrían acceder al runtime/DB y no hacen falta para estas pruebas.

Evidencia funcional específica:

- Los tres setups LONG/SHORT atraviesan `prepareEntryAdmission` real en PAPER y LIVE. La comparación verifica decisión, Score, stop/target, multiplicadores de sizing y cantidad autorizada según costos del modo. Con simulación adversa PAPER conocida y fill LIVE aún desconocido, cantidades no tienen por qué ser idénticas: se conserva la paridad existente, sin inventar paridad de fills.
- Para cada estrategia y lado se rechazan datos stale, TTL vencido, R:R bruto insuficiente, neto insuficiente con costos, depth insuficiente, pérdida de confirmación y certificados 1m no cerrados/históricos/viejos/futuros. Los tests anteriores conservan vetos de contexto 1h/4h, estructura, range position y anti-chase/retest.
- Los seis setups confirmados producen un commit PAPER real sobre persistencia simulada, con fee, cantidad final, intent FILLED y protecciones SL/TP MARK_PRICE. Repetir el commit no produce otro fill. MR y BO alcanzan así admisión **y ejecución simulada**, sin atajos estratégicos.
- `Intradía` ejecuta `Execution.closePaper`, toma fracción 33/50/33%, aplica BE después de la reducción y mejora trailing en ambos lados; reiniciar ExitManager no repite parcial ni empeora stop. HARD_TARGET cierra todo si se alcanza antes de gestionar parcial. `Exec` confirma la misma secuencia con parcial reduce-only LIVE simulado y conserva los escenarios de ambigüedad/recovery de stop.
- Time stops específicos 3/2/2 h: no cierran antes ni con R actual = 0,25; cierran después con R < 0,25 en ambos modos. Caps 8/4/6 h cierran una posición con progreso antes de intentar trailing, usando TIME_STOP. Snapshots históricos sin cap no lo adquieren.
- Scanner: 0/1/2/4/6 RANGE disponibles, devolución de espacios, ranking/residencia deterministas, mejora suficiente para reemplazar residente, cupo proporcional para Watch menor, máximo 25 y ausencia de duplicados. `Engine.scan` mantiene Watch25 y suscribe RANGE elegidos más posición propia fuera del Watch. Con esos símbolos MR confirma ambos lados, mantiene midpoint 100 en rango 90–110 y supera economics neto 1,5.
- Se conservan tests de ownership de episodios fuera del Watch, TTL/dedup/cooldowns, restart con nueva micro, sagas/protecciones, idempotencia, posiciones externas, accounting y recuperación. El diff no cambia sus autoridades productivas.

**`npm test` final: exit 0. Backend 349/349 pruebas/grupos y frontend 53/53, cero fallos y cero omitidos.** Los 41 dominios aislados del backend ejecutaron además 794 casos internos, todos aprobados. La corrida específica inicial de admisión/ejecución/gestión aprobó 192/192; scanner/salidas/Alpha aprobó 44/44. Después del último guard de cierre PAPER no aplicado se ejecutaron de nuevo todos los archivos de salidas, scanner, Alpha, admisión y ejecución: **199/199**, incluyendo 40 escenarios intradía y el caso que impide anunciar un cierre no aplicado. La comprobación aislada de metadata frontend aprobó 51/51 y luego la suite completa volvió a pasar. Build en TEMP, sintaxis de 12 archivos backend, `docs:check` y `git diff --check`: aprobados. Un fallo inicial por dependencias ausentes y los fallos intermedios de fixtures con bandas/valores anteriores se corrigieron; no se ocultan como pruebas omitidas.

### E. Impacto esperado en frecuencia y límites de medición

No existe en este repositorio una infraestructura confiable de replay de días de mercado con toda la evidencia requerida de 1m CLOSED, ticks posteriores, profundidad ejecutable, costos y timing. Los tests denominados replay simulan incidentes/idempotencia, no rentabilidad. No se usó el proceso activo ni su base para simular. No hay comparación histórica válida del funnel:

`Detected → Watching → Confirmed → Score → Viability → Economics → Execution → Executed → Closed`.

| Estrategia | Cambio esperable en el funnel | Qué se comprobó | Qué no se midió |
| --- | --- | --- | --- |
| Trend Pullback | Más correcciones pequeñas elegibles, menor umbral de Score; liberación más temprana de posiciones estancadas | Setup/confirmación/admisión/commit y salidas en ambos lados | Incremento de señales/cierres por día, duración real y resultado neto |
| Mean Reversion | Mayor acceso RANGE al Watch y arming desde 68/32 | Scanner real, micro real sintética, economics y commit ambos lados | Distribución de regímenes real, probabilidad de alcanzar midpoint y frecuencia |
| Breakout | Más compresiones moderadas, referencia de volumen menor; máximo de extensión más estricto puede reducir entradas tardías | Acceptance/reclaim, anti-chase, admisión/commit y rechazo por deterioro de R:R | Tasa real de rechazos económicos y oportunidad perdida por latencia |

Operaciones diarias, duración media/mediana, PnL neto, win rate, Profit Factor, expectancy R y drawdown: **no medidos**. No se extrapola un corte corto ni se promete 8–15 cierres. Los parciales tempranos reducen el resultado de un ganador que llegue al target: con 33% a 0,8R y remanente a 2R, el bruto teórico es 1,604R antes de costos; eso no es una expectativa estadística. MR depende del R real hasta midpoint. El filtro de economics original continúa evaluando la viabilidad al target, no garantiza que el resultado realizado con parciales/trailing sea ≥1,5R.

### F. Estado de despliegue y aplicación futura

Cambios exclusivamente en disco para revisión. No se aplicó policy por API/DB, no se tocaron posiciones abiertas, no se reinició/detuvo/pausó/activó el bot, no hubo órdenes Binance, migraciones ni cambios/resets de contabilidad. No hubo commit ni push. El build se escribió en TEMP y no reemplazó `frontend/dist`. En las inspecciones locales de procesos Node no apareció un servidor del bot; esto no certifica procesos de otra máquina. Las únicas ejecuciones nuevas autorizadas fueron instalación sin scripts, checks, pruebas aisladas y build.

Procedimiento futuro, **requiere autorización separada y no se ejecutó**:

1. Respaldar/exportar la configuración del entorno elegido y conservar sus valores de Risk/capital/costos, revisión, generación financiera y fingerprints; revisar el diff estratégico contra la policy efectiva de ese entorno. No usar restaurar defaults ni setup para adoptar estos parámetros.
2. Respetar que la API actual exige STOPPED y ausencia de transiciones para guardar policy; PAUSED no basta. Cuando se autorice, coordinar STOP para nuevas entradas conservando gestión de posiciones. El código backend requiere su procedimiento controlado de despliegue/recuperación; esta tarea no agregó hot reload ni cambia la política de restart seguro. No apagar gestión de posiciones sin un plan operativo y protecciones verificadas.
3. Guardar por la API existente con la revisión actual **sólo** el mapa estratégico revisado, preservando campos no solicitados de cada estrategia. Aplicar explícitamente los valores de las tablas, incluidos `maxHoldingHours` 8/4/6 y `breakEvenAfterPartial=true`; actualizar sólo defaults en disco no sustituye valores persistidos.
4. Verificar que las posiciones previas mantienen byte a byte sus `policySnapshot`, entrada, riesgo y salidas. Los cambios sólo se capturan en nuevas entradas. No resetear balances, ledger, baselines, picos, locks diarios/semanales/drawdown ni Learning.
5. Retomar PAPER con preflight/recovery existentes cuando se autorice y comparar cohortes por fingerprint/fecha de aplicación. El cambio de entorno conserva su gate de ausencia de posiciones propias y entradas pendientes en el entorno origen. Iniciar una ventana de observación etiquetada no requiere resetear ninguna medición financiera. Verificar cobertura RANGE, funnel por estrategia, causas de rechazo, duraciones y resultado neto después de costos antes de considerar LIVE.

### G. Evaluación crítica final

1. **¿Preparadas técnicamente para intradía corto?** Sí: entradas confirmadas, parciales tempranos, BE tras reducción, trailing monotónico y estancamiento/caps por estrategia. Los máximos dependen de infraestructura sana y nunca prevalecen sobre recovery/protecciones pendientes.
2. **¿Cuál aportaría más frecuencia?** Hipótesis: Pullback en jornadas tendenciales por la amplitud de su contexto y correcciones menores; MR debería aportar oportunidades complementarias durante rangos. No hay datos para afirmar cuál liderará realmente.
3. **¿MR mantiene bloqueo estructural?** Se eliminó la falta de cobertura garantizada dentro del Top N analizado cuando hay RANGE válidos. Sigue dependiendo de que existan en Top100, superen datos/filtros, salgan y reingresen en la zona RSI tras reset y tengan midpoint con R:R neto suficiente. La reserva no fuerza trades ni garantiza cubrir todos los rangos del universo.
4. **¿BO pierde excesivamente por R:R?** Se conserva el rechazo cuando el avance consume distancia al target original. Se probó que rupturas válidas llegan a admisión y fill simulado. Sin replay/mercado no puede determinarse si la pérdida es excesiva; no se declara resuelto estadísticamente ni se relaja economics.
5. **¿Riesgos de sobreoperación/costos?** Más candidatos de calidad moderada, salidas por ruido con trailing más cercano, más rotación y exposición acumulada a spread/slippage/funding y comisiones. Los parciales tempranos pueden recortar ganadores; los caps pueden cerrar operaciones aún encaminadas. Mantener Risk y cooldown no demuestra una expectancy positiva.
6. **¿Qué falta validar?** Frecuencia y rentabilidad, cambios de régimen, fills/slippage reales, estabilidad sobre días distintos, drawdown y resultado neto de parciales/BE/trailing. Los tests son evidencia funcional sobre escenarios sintéticos y fallos simulados.
7. **¿Nueva medición PAPER?** Recomendada después de revisar y autorizar despliegue/aplicación estratégica. No requiere reiniciar balances ni métricas financieras. La validación funcional debe quedar completamente aprobada antes de aplicar; rentabilidad y objetivo de frecuencia siguen sin demostrar.

## Auditoría integral de estabilidad, persistencia y almacenamiento — 17/10/2026

### A. Estado general y alcance de la evidencia

Se revisaron los productores y lectores de datos, SQL Sequelize, esquema, índices declarados, cronología de oportunidades, telemetría, Learning, mercado, mantenimiento y logging. Se conservan íntegramente los parámetros intradía, Risk, economics, sizing, protecciones y contabilidad. No se modificó frontend. Las correcciones son de selección/persistencia, recuperación y coste de observabilidad.

**La DB operativa no fue inspeccionada:** este checkout no tiene `backend/.env` ni variables DB/DOTENV en el entorno disponible. No se probaron credenciales implícitas ni se consultaron las otras instancias MySQL locales. Cantidades, tamaños, percentiles JSON, índices instalados, planes y actividad de producción quedan **no medidos**. Tampoco se observó una jornada de mercado ni tráfico Binance real. Dos instancias MySQL preexistentes se mantuvieron intactas.

Se creó una instancia MySQL 8.0.46 exclusivamente de testing en TEMP, enlazada a loopback y puerto dedicado, sin leer configuraciones de servidor existentes. Antes de cualquier escritura, el harness verifica que `@@datadir` coincide exactamente con su directorio temporal propio; rechaza puerto 3306 y directorios ajenos. Allí se probaron esquema limpio, SQL real y JSON grandes. Sus cifras describen la reproducción, no al bot operativo.

| Severidad | Hallazgo | Resultado |
| --- | --- | --- |
| Alta | Fallback de episodio y últimos Decisions/Events ordenaban evidencia JSON | Selección por MAX + PK, conservando predicados y transacciones; incidente reproducido en aislamiento |
| Alta | Listado activo del overview podía ordenar JSON leído sólo por el filtro de generación | Proyección escalar sin ORDER BY y orden idéntico en memoria para el conjunto activo ya leído completo |
| Alta, pendiente de escala | JSON de episodios no tiene tope global; hay lecturas históricas y purgas con subconsultas JSON | Conservada evidencia; propuesta de índices/normalización y medición real, sin migraciones ni borrados |
| Alta, pendiente de escala | MarketSnapshots puede ingresar más filas que las eliminadas por la retención actual; TelemetrySnapshots no tiene retención | Identificado y cuantificado bajo supuestos explícitos; no se aceleraron borrados de investigación |
| Media | First Minutes repetía barridos históricos y reintentaba inserciones continuamente ante error | Pase inicial + recuperación incremental, proyección compacta y backoff 30s |
| Media | Shadow OFF seguía permitiendo envelopes de hitos no disponibles; lag podía usar el instante de persistencia como milestone | OFF omite esos INSERT; timestamps del evento real y lag explícito; backoff acotado |
| Media | Cache misses concurrentes de Learning repetían consulta/cálculo; contexto LIVE no se transmitía completo | Una lectura compartida; etapa LIVE y proyección escalar; exclusión de estados explícitos incompletos/técnicos |
| Media | Logs activos sin rotación | Rotación sin borrar archivos, tolerante a fallos y restart; el total de archivos archivados sigue requiriendo retención operativa |
| Baja | Cantidad de tablas, sockets, barrido First Minutes y navegación desactualizados en README | Corregidos contra código y pruebas |

No apareció en las pruebas un defecto nuevo de ejecución financiera, pero eso no certifica la salud del despliegue existente ni estabilidad de meses. Bajo errores críticos de persistencia el sistema **puede y debe** mostrar DEGRADED; no se rebajó esa protección para esconder fallos.

### B. MySQL e incidente ER_OUT_OF_SORTMEMORY

**Veredicto del incidente:** la corrección activa `MAX(id)` ya estaba presente y era semánticamente correcta. El fallback todavía usaba `ORDER BY id DESC LIMIT 1`; ahora también usa MAX sobre su scope original. Se carga evidencia completa exclusivamente por PK después de elegir el ID. Un error SQL se propaga a `DecisionPersistenceHealth`; nunca se interpreta como un conjunto vacío que autorice otra Opportunity. La serialización por identidad, clave única de episodio, estados terminales, TTL, medición y handoff de ejecución siguen intactos.

SQL equivalente simplificado (los predicados reales conservan modo, stablecoin, símbolo, estrategia, dirección y generación cuando corresponde):

```sql
SELECT MAX(id) AS max FROM Opportunities
WHERE mode = :mode AND settlementAsset = :asset
  AND symbol = :symbol AND strategy = :strategy AND direction = :direction
  AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(decisionHistory,
      '$.accountingPeriod.generation')), 1) = :generation
  AND status IN ('DETECTED', 'WATCHING', 'READY');
-- Fallback: mismos predicados de identidad/medición, sin el filtro de status.
-- Después: SELECT ... FROM Opportunities WHERE id = :id;
```

La selección del último Decision y últimos Events de auditoría/Telegram usa el mismo patrón `latest-record.js`. Las lecturas transaccionales mantienen su transacción; no se modifican ownership, resolución de órdenes ni claims de notificación. No se introdujeron hints en producción ni se cambió `sort_buffer_size` del servidor existente.

**Reproducción real aislada:** 83 filas sintéticas, `JSON_STORAGE_SIZE(decisionHistory)=307.378 bytes` en la muestra grande, sort buffer 262.144 bytes. Se utilizó el SQL generado por los modelos Sequelize actuales e índices del inicializador canónico. `EXPLAIN FORMAT=JSON`, nunca EXPLAIN ANALYZE. El índice secundario se forzó **sólo en la reproducción** para recrear el plan vulnerable; el optimizador normal del laboratorio elegía PRIMARY en las consultas antiguas y no fallaba. Ese detalle explica por qué una corrida pequeña en verde no descartaba el incidente.

| Consulta del laboratorio | Plan normal | Con índice secundario forzado | Ejecución con JSON grande |
| --- | --- | --- | --- |
| MAX activo | Sin filesort; índice modo/detectedAt/id | Sin filesort; índice modo/status/validUntil | ID 80 correcto |
| MAX fallback | Sin filesort | Sin filesort | ID 83 terminal correcto |
| SELECT id + ORDER BY id DESC LIMIT 1 anterior | PRIMARY descendente, sin filesort | Using filesort | ER_OUT_OF_SORTMEMORY |
| SELECT completo + ORDER BY id DESC LIMIT 1 anterior | PRIMARY descendente, sin filesort | Using filesort | ER_OUT_OF_SORTMEMORY |

IDs más altos de otro modo/generación no fueron seleccionados. **Seleccionar sólo id no bastaba**: el motor podía transportar el JSON utilizado en WHERE al sort. Los MAX eliminaron esa dependencia del orden en los planes comprobados. No es un diagnóstico de RAM general insuficiente.

Otros puntos revisados: paginación histórica de Opportunities/Positions con generación JSON, detalle de Decisions y Events, reportes de Learning, `opportunitiesCounts` y lectura financiera de historial. Los IDs de páginas se hidratan separadamente, pero un predicado JSON puede seguir participando del plan; no se afirma ausencia universal de filesort. El activo del overview ahora evita el sort SQL; la paginación histórica y los detalles necesitan EXPLAIN y tamaños **del despliegue real** antes de certificarlos bajo histórico grande. Ordenar en MySQL no es por sí mismo un defecto: el riesgo concreto es combinar un plan de filesort con documentos grandes.

| Tabla | Registros operativos | Tamaño operativo / JSON medio y máximo | Uso | Riesgo de crecimiento | Problema encontrado | Solución / recomendación |
| --- | --- | --- | --- | --- | --- | --- |
| Opportunities | No medido | No medido | `Engine.persistOpportunityEpisode`, transiciones y evidencia; leen admisión/recovery, funnel y detalle | Una por episodio, JSON mutable de tamaño no acotado globalmente | Fallback ordenado; historial JSON puede crecer al rearmar | MAX + PK; conservar evidencia; estudiar normalización y generación escalar |
| Decisions | No medido | No medido | `Engine.journal`, calidad/rechazos/ejecución; leen observabilidad y reportes | Rutina por símbolo/slot y evaluaciones de tesis | Último proposal ordenado; proyecciones repetidas; sampling por runtime | Último por MAX + PK; mantener firmas/caps; índices de búsqueda propuestos |
| Events | No medido | No medido | `EventService`, auditoría, incidentes y notificaciones; leen recovery/health/detalle | Por transiciones, órdenes y fallos; no cada tick | Últimos JSON por clave; selección de conjuntos todavía requiere vigilancia | MAX para últimos; preservar seguridad/claims; revisar planes de conjuntos |
| MarketSnapshots | No medido | No medido | Scanner por contrato analizado/ciclo; diagnóstico de universo y régimen | Hasta 48.000 filas/día con Top100 y 3 min | Purga máxima actual 24.000/día por entorno: puede acumular backlog | No se amplió el borrado; definir resumen/archivo y medir backlog |
| TelemetrySnapshots | No medido | No medido | Hitos Shadow + seis schedules First Minutes; recovery y exportación prospectiva | Ligado a eventos/entradas, sin retención actual | Barridos repetidos, retry excesivo, OFF no suprimía envelopes | Incremental/proyección/backoff/OFF; plan de archivo sin borrar investigación |
| Positions | No medido | No medido | Execution/Exit/reconciliación; contabilidad, Risk, historial y Learning | Una por intento/posición; snapshots y checkpoints | Lecturas repetidas de snapshots completos por consumidores estadísticos | Learning/First Minutes compactos; autoridad contable intacta |
| Orders | No medido | Sin JSON en el modelo | Intents propios, SL/TP, reemplazos/reducciones/cierre; ejecución/recovery | Por operación y ajustes de protección | Ningún borrado/relajación aplicado | Conservar historial e identidad única clientOrderId |
| Fills | No medido | Sin JSON en el modelo | Fills/fees/slippage confirmados; ledger y conciliación | Por fill real, incluso múltiples fills por orden | Sin cambio funcional | Conservar; índices positionId/executedAt y dedup de trades |
| FinancialAccounts | No medido | Sin JSON en el modelo | Accounting/periodos/peaks/locks y reinversión; Risk/reporting | Por contexto y etapas autorizadas; updates frecuentes | No es una tabla de telemetría descartable | Conservar íntegra; accountKey único |
| RiskStates | No medido | Sin JSON en el modelo | Estado/razón/base/peak por modo | Cardinalidad pequeña; update ante cambios | Ningún cambio solicitado ni aplicado | Conservar íntegra; mode único |

Índices canónicos comprobados en el esquema aislado: Opportunity PK/id y clave única opportunityKey; `(mode,status,validUntil)` y `(mode,detectedAt,id)`; Decision FK opportunityId y `(mode,createdAt,opportunityId)`; Event `(mode,createdAt)`; MarketSnapshot `(mode,cycleId,symbol)` y createdAt; Position `(mode,status,symbol)` y `(mode,status,closedAt)`; Fill FK/tiempo y clave compuesta de dedup; Telemetry snapshotKey único, `(status,scheduledAt)`, `(positionId,kind,stage)`. Los índices instalados en la DB actual **no están medidos**. `schema.verify` verifica tablas/columnas, no certifica que todos los índices estén presentes.

Propuestas de esquema, **no ejecutadas**: medir primero compuestos de identidad de Opportunity + id, `(mode,settlementAsset,opportunityId,status,id)` en Decisions, `(mode,type,id)` en Events y `(kind,status,scheduledAt,id)` en Telemetry. Una generación escalar/indexable y una tabla de lifecycle referenciada evitarían parsear/reescribir documentos enormes, pero requieren diseño, backfill y migración autorizada. No se presentan como implementados.

### C. Persistencia, conservación y crecimiento

1. Universo/scanner guarda un MarketSnapshot compacto por análisis válido; el payload OHLC completo ya no se escribe allí. `NO_SETUP` sin tesis se limita por símbolo/slot de cinco minutos en Decisions.
2. Detección crea/reutiliza Opportunity con identidad de medición/estructura, timestamps y TTL originales. `features` conserva micro/trace y evidencia vigente; `decisionHistory` guarda política resumida, instancias, estados, lifecycle y resultado terminal. No es un ledger financiero.
3. Confirmación/Score/viabilidad/economics agregan evidencia. Los eventos Score intermedios tienen muestreo hasta 12 por instancia; Decisions intermedios tienen límite por clave/runtime y firma persistida del último registro. No son un límite global de bytes: nuevos rearms y evidencias finales pueden seguir ampliando un episodio. Los contadores de muestreo de Decisions no son una cuota durable que sobreviva cualquier restart.
4. Admisión aprobada conserva plan y snapshot; Execution persiste Position, intents/Orders, Fills y protecciones. Saldos/fees/funding y cierre usan las transacciones/conciliación existentes. Shadow y First Minutes se notifican después de los checkpoints financieros.
5. TelemetrySnapshot usa clave única: Shadow por instancia/hito, First Minutes por Position/offset. La dedup Shadow por instancia no equivale a una sola fila por episodio DB cuando hubo rearms; análisis debe agrupar por opportunityId y respetar los timestamps.

**A — Indispensable, conservar:** Positions, Orders, Fills, FinancialAccounts, RiskStates, ownership/ejecución/protecciones, referencias de Opportunity/Decision de operaciones, auditoría de seguridad, claims/notificaciones y contexto de medición. Nunca truncarlos como mantenimiento estadístico.

**B — Investigación, conservar o archivar con política explícita:** rechazos y funnel, lifecycle/Score muestreado, evolución de RSI/micro, regímenes, Shadow y First Minutes con sus MISSING/coverage/lag. Un dato ausente es evidencia de calidad de captura. No se borró ni resumió retrospectivamente ninguno en esta auditoría.

**C — Redundante/regenerable:** copias idénticas por tick, envelopes Shadow cuando está OFF, consultas repetidas del mismo cache miss, snapshots completos traídos para un consumidor que usa unos pocos escalares, builds/caches y salidas temporales de tests. Se redujeron productores/lectores redundantes; no se purgó contenido histórico.

Retención **existente**, sin ejecutar aquí ni ampliar: `pruneDiagnostics` trabaja como máximo una vez/hora por entorno, en batches de hasta 1000 filas por tabla. Decisions rutinarios no vinculados: 7 días; ciertos resultados terminales/Opportunities sin vínculos: 30 días; MarketSnapshots antiguos y fuera del ciclo actual: 14 días; Events elegibles sin positionId y fuera de su lista protegida: 180 días. Usa subconsultas para no eliminar referencias de posiciones; esas comprobaciones con JSON pueden ser costosas. La lista protegida de Events no equivale a una clasificación formal completa A/B: revisar esa política antes de aumentar purgas. TelemetrySnapshots no tiene purga automática. El valor `candleCache=90` está declarado, pero no existe una tabla de velas ni una limpieza MySQL que lo aplique.

Capacidad teórica, **supuestos, no actividad medida**: Top100 completo cada 3 min implica `100 × 1440 / 3 = 48.000` MarketSnapshots/día, 2000/h, 33,3/min; slots NO_SETUP de cinco minutos pueden producir hasta 28.800 Decisions/día con esos 100 símbolos, además de tesis. La purga máxima 1000/h equivale a 24.000/día **siempre que se ejecute cada hora en ese entorno y encuentre filas elegibles**. No asegura compensar la entrada. Por tanto no se certifica crecimiento estable durante meses con la política actual.

Para telemetría: `filas/día = S × E + 6 × T`, con E instancias observadas, S hitos únicos por instancia y T entradas; First Minutes sólo actualiza esas seis filas. Ejemplo explícito E=100, S=8 y T=15: 890 filas/día, 37,1/h y 0,62/min en promedio; no es una predicción de oportunidades. Un agregado Shadow sintético serializado con 10.000 aggTrades ocupó 2831 bytes; no es JSON_STORAGE_SIZE real ni incluye todos los envoltorios/índices, y no sirve para afirmar el tamaño de la DB operativa.

### D. Shadow, First Minutes y Learning

| Subsistema | Implementado | Habilitado | Guarda datos / dónde | Coste acotado y límites | Utilidad actual | Recomendación |
| --- | --- | --- | --- | --- | --- | --- |
| Whale/Order Flow | Sí: aggTrade, depth20, forceOrder, OI público; topTrader no | Default código ON salvo env=0; actividad/configuración efectiva no observadas | TelemetrySnapshots en hitos; ventanas en memoria; no persiste cada mensaje | 2 sockets/símbolo; buffers de hasta 10.000 trades y 10.000 liquidaciones/símbolo, poda 5 min; OI cada 120s/símbolo, global ≥2s y timeout 4s; cola 256/lotes32/dedup4096/backoff30s | Captura prospectiva; ningún módulo de decisiones ni análisis estadístico productivo consume esas filas como predictor | Mantener Shadow; medir coste ON/OFF en PAPER y analizar cobertura/lag antes de usarlo en research |
| First Minutes | Sí: 15/30/60/120/180/300s desde fill | Scheduler cuando el modelo canónico existe; no depende de Shadow ON | Seis TelemetrySnapshots/Position, actualizados PENDING→RECORDED/MISSING | Tick 1s sin solape, cola256/32 posiciones por tick, recuperación/pending paginados100, cache4096, backoff30s | Evidencia temprana para entradas intradía y calidad de ejecución; no decide salidas ni entradas | Conservar; medir tasa MISSING y latencia bajo carga |
| Learning | Sí: posiciones cerradas, grupos/contextos/decay/bootstrap | Según policy efectiva y muestra; actividad real no observada | Lee Positions y contexto Configuration/etapa; no aprende de TelemetrySnapshots | 500 candidatos, cache5min y una lectura concurrente; bootstrap1000 réplicas por grupo; reportes de overview siguen siendo un coste separado | Ajuste modesto de Score/sizing cuando hay evidencia suficiente | Conservar límites; separar análisis descriptivo de muestra válida, medir coste y segmentar cierres manuales/incidentes |

Cobertura Shadow real: epoch/reconnect/gaps/saturación invalidan continuidad; un book desconectado o viejo queda null. depth es snapshot parcial top20, no libro completo. aggTrades son agregados, no identidad de ballenas. forceOrder es muestreado, no un censo exhaustivo. OI no identifica participantes ni garantiza alineación temporal exacta con precio. `topTrader=null` significa no disponible, no cero ni ausencia de grandes participantes.

Los snapshots guardan `observedAt`, event times, coverage, faltantes y lag. El timestamp del milestone **no autoriza usar el snapshot posterior como feature conocida antes de entrar**. Para estudiar edge: cortes por símbolo/día y régimen, muestras fuera de entrenamiento, control de costos, multiple testing y comparación de cobertura/faltantes; ninguna selección automática de features/umbrales se implementó. El valor predictivo actual es **no demostrado**; su utilidad presente es diagnóstico y preparación de datos.

First Minutes es fail-open: no await de INSERT dentro de ENTRY/SL/TP y una falla no revierte el commit. Un horario perdido queda MISSING, incluso al recuperar después de restart; nunca se reconstruye con velas futuras. Posiciones cerradas no disparan lecturas Shadow innecesarias. El flag real `breakEven.applied` se reconoce separadamente de elegibilidad. No se marca como programada una entrada sin timestamp de fill confirmado.

Learning: mínimo 50 trades/grupo, ESS≥20 y ≥10 bloques símbolo/día con intervalo bootstrap95% que excluya cero cuando confianza está ON. Los bloques y grupos correlacionados no son observaciones independientes. `Learning.adjustment` puede producir puntos brutos hasta ±5; el efecto final se limita a **±2 en scoring.score**, y el multiplicador producido queda en **0,80–1,05**, sujeto a todos los hard limits. No cambia stop/target/reglas ni presupuestos. No se certificó la calidad de las estadísticas guardadas porque no se leyó producción.

### E. Inconsistencias documentales corregidas

| Sección | Afirmación anterior | Código real | Corrección |
| --- | --- | --- | --- |
| Confirmación / HIGH_VOLATILITY | La versión anterior original pedía ausencia de HIGH_VOL para todos | TP/BO direccionales admitidos; MR vetada | Ya corregida en revisión intradía; auditada nuevamente con selector, Alpha y admisión PAPER/LIVE |
| Base de datos | 13 tablas | 14 modelos/tablas, incluida TelemetrySnapshots | Enumeración, FK/vínculos lógicos y diagnóstico de tabla faltante |
| Shadow | Un socket combinado para los tres streams | Dos conexiones por símbolo | Descripción corregida sin confundir depth parcial con book completo |
| Shadow OFF | Deshabilita captura | Antes detenía transportes pero podía guardar envelopes vacíos | Código y documentación ahora omiten también INSERT Shadow; First Minutes continúa |
| First Minutes | Repite barrido cada30s | Antes recorría todo el histórico elegible | Código y descripción actualizados a pase inicial + incremental |
| Learning | Separación de medición y registros técnicos, sin detalles de proyección | Faltaba transmitir etapa LIVE y exclusiones explícitas adicionales | Contexto/proyección/exclusiones corregidos; límites efectivos explicados |
| Logs | Sólo rutas y afirmación absoluta de ausencia de secretos | Sin rotación; redacción limitada a campos conocidos | Rotación, fallo/restart, privacidad y total archivado sin límite explicitados |
| Navegación | Pantalla Portafolio | Seis rutas actuales; no hay Portafolio separado | Reemplazada por responsabilidades reales de Historial/centro/configuración |
| Tests | Cinco archivos de dominio y ninguna excepción | Suites por dominio, pruebas transversales y harness aislado reutilizable | Fuentes de regresión y separación de artefactos temporales |
| Informe estratégico A–G | Resultados de esa corrida | Evidencia histórica de implementación, no última auditoría | Etiqueta temporal; parámetros conservados y nueva evidencia en esta sección |

No existe veto accidental de HIGH_VOLATILITY para TP/BO en los caminos probados, incluida admisión final. Un contrato como BTWUSDT sigue necesitando metadata oficial, contexto, setup, anti-chase, stop, economics, liquidez, Risk y micro real; no se consultó ni certificó una oportunidad real de ese contrato.

### F. Filesystem, limpieza y logs

Inventario inicial en backend/frontend/scripts/shared, excluyendo dependencias: 149 archivos y 2.548.365 bytes; los más grandes eran código/tests requeridos. No había `backend/logs/backend.jsonl`, `backend/logs/process-incidents.jsonl`, dumps, reports, JSONL de investigación, capturas, builds dist ni artefactos untracked del usuario en este checkout. Eso no describe otro despliegue ni otros directorios fuera del proyecto.

Dependencias regenerables necesarias para validar: backend/node_modules 4750 archivos / 31.000.320 bytes; frontend/node_modules 2675 / 40.789.671 bytes. Se conservaron porque los tests/build las necesitan. `.env.example` se conservó como plantilla; no se creó .env. Git ignora node_modules, logs, dist, caches, reports, screenshots y outputs de tests. Los JSON de producto/locks son fuentes requeridas, no basura.

No se borró nada del checkout ni logs existentes, backups, secretos, historiales o datos financieros. El laboratorio MySQL, sus bases nuevas, build y resultados de esta auditoría se alojaron exclusivamente en un directorio TEMP propio; se cerraron sus conexiones y se apagó únicamente su proceso verificado. La revisión automática rechazó tanto la limpieza recursiva del laboratorio como la de los ocho archivos temporales propios, con el motivo «blocked by policy»; no se intentó eludir ese bloqueo. Queda pendiente retirar `C:\Users\Ariel\AppData\Local\Temp\trading-v3-audit-d086268647b849f897cd04adec4f9d6d` (200 archivos, 252.435.708 bytes), ya sin servidor, y los ocho archivos exteriores `trading-v3-audit-{root.txt,backend.log,focused.log,all-tests.log,backend-final.log,logging-final.log,projections-final.log}` y `trading-v3-mysql-audit.cjs` en TEMP. Sus rutas/propiedad y ausencia de reparse points se verificaron antes de solicitar la limpieza. Esto es un impedimento de limpieza del entorno, no datos operativos ni artefactos del checkout. Las únicas fuentes nuevas permanentes del proyecto son módulos necesarios y tests/harness reutilizables; no se creó una carpeta de reportes.

Rotación implementada en `log-rotation.js` y productores existentes: 25 MiB backend, 5 MiB journal; nombres únicos y archivos completos, sin borrar ni comprimir históricos. Se probaron writer nuevo después de restart, colisión de nombres, EPERM de rename, ENOSPC y recuperación desde archivo rotado tras append fallido. Sigue pendiente una política autorizada de archivo/retención total y vigilancia de espacio libre: rotar no elimina el crecimiento total.

### G. Performance y límites restantes

Mejoras comprobables por forma de trabajo: MAX evita el sort vulnerable; se elimina el sort SQL del listado activo; Learning lee proyecciones escalares y 25 llamadas simultáneas de prueba comparten **una** lectura; First Minutes deja de recorrer cerradas sin cambios, no calcula Shadow para MISSING y no dispara hasta32 retries de INSERT por segundo con DB caída; Shadow OFF no escribe envelopes y los fallos opcionales tienen backoff. No son benchmarks de CPU/latencia del bot operativo.

Scanner conserva Top100/Watch25, cuatro workers y cuatro timeframes por contrato. Cada hidratación completa implica hasta400 consultas REST; el seguimiento sano evita que una respuesta REST tardía sustituya WS vigente, pero no elimina toda consulta REST programada. La unión de Watch/posiciones/episodios evita sockets duplicados; suscripciones totales pueden superar25 para conservar ownership. Shadow añade dos sockets por símbolo de esa unión; micro1m y MARK_PRICE mantienen mecanismos separados obligatorios. No se recortó gestión para ahorrar conexiones.

Persisten riesgos medibles antes de escalar: pool Sequelize compartido (máximo8), dos workers opcionales que pueden competir por conexiones; serialización/bootstrap y append de logs síncronos en el event loop; historial completo en captura financiera del contexto; varias consultas solapadas de `Learning.report` para día/7d/30d; funnel con proyección de toda la medición; detalles/paginación históricos; purgas con NOT EXISTS/JSON; crecimiento de lifecycle, archivos archivados y telemetría sin retención. La cola Promise de `OperationalNotifications.enqueue` serializa entregas pero no tiene un máximo explícito de tareas: una tormenta de incidentes con transporte lento puede acumular trabajo; no se alteró el protocolo durable de avisos/claims sin un caso de carga y política de coalescing validados. No se prometen límites globales de memoria/DB ni estabilidad de meses por pasar tests. Se mantuvieron las autoridades financieras y se documentan propuestas en vez de introducir cachés contables o purgas nuevas sin validar.

Plan previo a escalar: obtener metadata y planes seguros del despliegue autorizado (`information_schema.tables`, SHOW INDEX y EXPLAIN, sin ANALYZE); para JSON, muestrear pocos IDs por PK y declarar que son muestras, sin AVG/MAX sobre todo el historial. Medir event-loop lag, tiempo/adquisición de pool, p95 de consultas, cola/drops/MISSING de telemetría, entradas por día y disco libre. Probar PAPER con Shadow ON/OFF y carga/histórico equivalentes. Después decidir índices/archivo/resúmenes mediante una tarea de migración separada.

Si falta TelemetrySnapshots: verificar backup y esquema real, reproducir instalación sobre una copia aislada, revisar CREATE TABLE/índices de ese modelo y autorizar una ventana de actualización de esquema. El arranque no hace DDL. No usar db:init sobre la DB existente como acción automática de esta auditoría ni resetear ninguna medición financiera.

### H. Pruebas y reproducibilidad

Comandos principales ejecutados, con outputs de trabajo en TEMP:

```text
npm test
npm --prefix backend test
node --test --test-concurrency=1 backend/test/stability-audit.test.js backend/test/engine-recovery.test.js
node --test --test-concurrency=1 backend/test/stability-audit.test.js backend/test/opportunity-funnel.test.js backend/test/strategic-update.test.js
node backend/test-support/mysql-sort-audit.cjs <TEMP propio con servidor aislado verificado> <puerto dedicado>
npm --prefix frontend run build -- --outDir <TEMP propio>/frontend-build
node --check <cada archivo JS/CJS modificado o añadido>
npm run docs:check
git diff --check
```

El servidor de laboratorio se inicializó con `mysqld --no-defaults --initialize-insecure` y datadir nuevo en TEMP; se arrancó oculto con bind loopback/puerto dedicado, sin binlog ni configuración externa. El harness no busca una DB productiva ni usa credenciales de aplicación. Ejecutó `schema.initialize/verify` **sólo en esa instancia nueva** y reprodujo cuatro consultas reales con JSON grande. No se ejecutó el comando db:init contra ninguna instalación existente.

Regresiones añadidas: MAX/PK con JSON350KB, error que no se convierte en ausencia, contexto/orden activo sin sort SQL, barrido inicial/incremental/cambio de contexto/paginación y fill tardío de ID viejo, cache no contaminado sin fillAt, First Minutes sin precio inventado y BE aplicado real, backoff/colas, Shadow OFF y lag real, cache misses coalescidos, etapa LIVE/exclusiones/proyección Learning, límites efectivos de influencia, rotación sin pérdidas y fallos Windows/disco, journal después de restart y diagnóstico de tabla de telemetría faltante. Los tests existentes conservan idempotencia, contabilidad, PAPER/LIVE, HIGH_VOL por estrategia y toda la gestión intradía anterior.

Resultados: `npm test` aprobó backend 365/365 y frontend 53/53; después de las últimas regresiones, la suite completa de backend aprobó **368/368**, cero fallos y cero omitidos, en 58,26s. Los 41 dominios aislados mantienen sus 794 casos internos aprobados. La corrida dirigida final de estabilidad/funnel/intradía aprobó 142/142; estabilidad/recovery aprobó 32/32. Se añadieron 19 casos transversales en stability-audit. Build frontend en TEMP: 110 módulos, aprobado; sintaxis de los 18 archivos JS/CJS modificados/añadidos, `docs:check` y `git diff --check`: aprobados. Los fallos intermedios de fixtures por el nuevo MAX/PK y backoff se corrigieron y se repitieron las suites; no se ocultaron mediante skips. No hubo datos de mercado real ni estadísticas de rentabilidad; las pruebas financieras utilizan modelos/adaptadores simulados. La integración MySQL fue real, pero exclusivamente sintética/aislada. No hay lint configurado; no se añadió otro sistema de tooling.

### I. Archivos modificados

| Tipo | Archivo | Funciones / motivo |
| --- | --- | --- |
| Persistencia/optimización | `backend/src/services/latest-record.js` | MAX sobre scope + PK; utilidad para último Decision/Event sin sort de JSON |
| Persistencia/optimización | `backend/src/services/engine.js` | Fallback MAX, últimos Decision/auditoría, cache Learning coalescido/contexto/invalidation, timestamps reales Shadow y omisión de su bloque al estar OFF |
| Persistencia/optimización | `backend/src/services/decision-view.js` | Orden escalar en memoria del listado activo ya no paginado; mantiene orden detectedAt/id |
| Persistencia/optimización | `backend/src/services/operational-notifications.js` | MAX para últimos registros de scope/incident/risk, conservando transacciones/claims |
| Telemetría | `backend/src/services/first-minutes.js` | Incremental, proyección, backoff, no lectura de MISSING/cerradas, fillAt y BE aplicado |
| Telemetría | `backend/src/services/prospective-telemetry.js` | OFF efectivo para persistencia y backoff/drop explícitos |
| Estadísticas | `backend/src/services/learning.js` | Etapa LIVE, R no nulo, proyección compacta y exclusiones explícitas de resultados incompletos/técnicos |
| Logs | `backend/src/services/log-rotation.js` | Rotación preservando archivos, recuperación ante colisiones/EPERM |
| Logs | `backend/src/services/operational-logging.js` | Destino existente utiliza rotación y reporta fallos sin escapar al caller |
| Logs | `backend/src/services/runtime-safety.js` | Journal rotado y último incidente recuperable desde archivo si append posterior falla |
| Diagnóstico de esquema | `backend/src/services/schema.js` | Error estructurado de tabla faltante, identificando telemetría; sin DDL en verify |
| Tests nuevos | `backend/test/stability-audit.test.js` | Regresiones transversales de persistencia, telemetría, Learning y logs |
| Tests MySQL | `backend/test-support/mysql-sort-audit.cjs` | Harness reutilizable y protegido para MySQL TEMP; no reporte permanente |
| Tests adaptados | `backend/test/engine-recovery.test.js` | Dos MAX sin orden; dialecto SQL y dobles Event/Decision adecuados al mismo contrato |
| Tests adaptados | `backend/test/alpha-engine.test.js` | Lookup activo/fallback con agregados, sin fallback ordenado |
| Tests adaptados | `backend/test/accounting-learning-history.test.js` | Dobles de persistencia para MAX/PK y evidencia de auditoría existente |
| Tests adaptados | `backend/test/strategic-update.test.js` | Retry de schedules respeta backoff y marca horario perdido MISSING |
| Tests adaptados | `backend/test-support/live-resilience-fixture.js` | Modelo Event simulado admite MAX/PK; transporte sigue aislado |
| Documentación | `README.md` | Contratos actuales, correcciones y esta auditoría con limitaciones |

No se modificaron archivos de frontend, modelos productivos, presets/estrategias/defaults intradía, Score, portfolio/Risk, economics, Execution, ExitManager, stop-replacement ni Accounting. El único cambio dentro del camino de reconciliación es cómo se selecciona el último Event existente, con la misma semántica. No hubo limpieza de fuentes o tests necesarios.

### J. Runtime y despliegue

No se inició, reinició, pausó, detuvo ni activó el bot. No se modificó policy persistida ni posiciones/órdenes reales; no hubo órdenes Binance ni escrituras en la DB productiva; contabilidad, capital, mediciones y generaciones operativas intactos. No hubo migraciones en la instalación existente, commits ni pushes. El MySQL iniciado fue únicamente el laboratorio propio, después cerrado; sus escrituras/bases son exclusivamente de testing. Build generado en TEMP, sin reemplazar frontend/dist. Cambios exclusivamente en disco para revisión y futura aplicación autorizada.

### K. Evaluación final

1. **¿Resuelto ER_OUT_OF_SORTMEMORY anterior?** Sí en el camino identificado de selección activa/fallback: MAX elimina el sort y la reproducción real lo verifica con el mismo buffer. Se extendió la solución a últimos Decision/Events. No equivale a certificar toda consulta histórica ni el plan instalado en producción.
2. **¿Otros riesgos MySQL?** Sí: histórico/funnel/reportes, JSON de lifecycle, purgas con subconsultas y pool compartido. Necesitan medición/planes del despliegue antes de garantizar meses de operación.
3. **¿Conservar permanentemente?** A financiero/ejecución/seguridad; B de investigación conservar o archivar con política revisada. C repetido/regenerable puede resumirse o no producirse. No se borró histórico existente.
4. **¿Ballenas agrega valor?** Diagnóstico y datos prospectivos sí; ventaja predictiva no demostrada y no hay consumidor de señal productivo. Cuesta CPU/memoria/sockets; medir antes de mantener captura extensa durante un piloto.
5. **¿First Minutes confiable?** Funcionalmente validado, idempotente y explícito respecto de faltantes. No garantiza las seis capturas bajo outage, latencia >3s o saturación; eso queda MISSING y debe medirse.
6. **¿Learning válido?** Filtros/contextos y límites efectivos validados; no se certificaron estadísticas operativas actuales. Muchos trades intradía no garantizan bloques independientes ni muestra suficiente. Cierres manuales requieren segmentación analítica.
7. **¿README alineado?** Actualizado contra código/tests/esquema limpio, con recomendaciones separadas de cambios implementados y mediciones operativas desconocidas explícitas.
8. **¿Archivos innecesarios?** No encontrados en el checkout auditado. Los logs futuros y su total archivado, dependencias/caches y resultados temporales tienen responsabilidades explícitas; no se eliminaron datos ajenos.
9. **¿Bloqueo HIGH_VOL accidental?** No en TP/BO; MR sigue vetada. Ninguna volatilidad autoriza por sí sola una operación.
10. **¿Tres estrategias intradía conservadas?** Sí: defaults, entradas, parciales, BE, trailing, time stops y snapshots anteriores siguen cubiertos por la suite, sin cambios estratégicos en esta tarea.
11. **¿Defecto que desaconseje otra PAPER?** No apareció un bloqueo funcional pendiente en los caminos validados. Preparar el despliegue/esquema/configuración reales y observar recursos; no usar PAPER como prueba de rentabilidad ni permiso LIVE.
12. **¿Antes de LIVE supervisado 300 USDT / Agresivo?** Autorización explícita separada; confirmar DB/esquema/índices/planes reales, capacidad de disco/pool y ausencia de incidentes; prueba prolongada PAPER y contraste de captura Shadow; credenciales/permisos/restricciones/capital real, hedge/margen/leverage/brackets/filtros/depth/economics y preflight; demostrar ownership/recovery/SL/TP, alertas e intervención supervisada. Aplicar la configuración sólo con revisión/autorización y preservar snapshots/ledger/baselines. No se verificó ese preflight real ni se autorizó el piloto.

**Veredicto: APTO PARA NUEVA MEDICIÓN PAPER**, como código funcionalmente validado, condicionado a despliegue autorizado y verificación del entorno existente. **Un piloto LIVE no está autorizado ni certificado por esta auditoría**: salud/capacidad/planes de la DB y capacidades de la cuenta real siguen sin medir. Los riesgos de escala descritos impiden afirmar estabilidad durante semanas o meses sin trabajo operativo adicional. Tests aprobados no demuestran rentabilidad.
