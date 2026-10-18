# Trading Bot V3

Bot exclusivo de Binance USD-M Futures con Trend Pullback, Mean Reversion y Breakout. La configuración canónica nueva es **LOCAL_SCALP_V1**, experimental: estructura, invalidación y recorrido locales. El horizonte5–30min no predice duración ni rentabilidad. Una instalación nueva comienza PAPER/STOPPED sin capital autorizado.

Existe una sola configuración operativa vigente y tres estrategias. factoryPolicy crea esa configuración; mergePolicy no convierte una policy obsoleta ni habilita reglas anteriores. strategyModel y el contrato de algoritmo son identificadores internos de auditoría y cohorte, de sólo lectura. Actualizar archivos no actualiza la policy productiva. Posiciones anteriores conservan íntegro su policySnapshot; campos en horas se interpretan cuando faltan minutos.

Configuración → Estrategias muestra siempre los parámetros actuales y Gestión del margen. No hay selector de versiones, botón de preparación ni preset operativo anterior. Una policy obsoleta muestra una propuesta **sin guardar**, con aviso de actualización pendiente. Sólo Guardar cambios y confirmar explícitamente puede persistirla, con motor STOPPED y sin transiciones concurrentes. No modifica Risk, capital ni snapshots.

### Configuración única y actualización controlada

Una instalación nueva queda PAPER/STOPPED con la configuración actual, sin capital autorizado. Una base existente sin marcador interno o campos estratégicos requeridos conserva su policy original: START, detección y admisión de nuevas entradas rechazan con STRATEGY_POLICY_UPDATE_REQUIRED. PLAY y restart no convierten policies. La gestión de posiciones existentes sigue utilizando sus snapshots originales; la comprobación de entradas no impide ExitManager.

La consulta de configuración entrega strategyConfiguration.ready/updateRequired y values, un borrador puro de los parámetros vigentes; no los guarda. Los valores explícitos de una configuración actual se conservan; para una obsoleta se proponen los defaults estratégicos actuales y se conserva enabled. Los campos retirados no se vuelven controles operativos. Los porcentajes de margen explícitos se conservan; los ausentes se proponen20/30.

La actualización autorizada utiliza el PUT /api/config existente con updateStrategies:true, confirmation:"UPDATE STRATEGIES", mode, revision y policy limitada a strategyPolicies, marginReservePct y positionMarginTargetPct. Se verifica STOPPED bajo bloqueo transaccional de Configuration, revisión/modo, ownership, ausencia de trabajo concurrente, intents ambiguos y posiciones en transición. Protecciones SL/TP vigentes y posiciones OPEN_PROTECTED no se modifican ni impiden por sí solas guardar. El guard local y una segunda comprobación antes de completar la transacción evitan competir con gestión en curso. Ante error se revierte la transacción.

Se incrementa revisión y fingerprint y se registra STRATEGY_CONFIGURATION_UPDATED. Se invalidan oportunidades de entrada y caché de Learning conservando cooldowns; **no** se tocan FinancialAccounts, RiskStates, balances, posiciones, órdenes, credenciales, pérdidas, locks ni límites. El entorno no seleccionado conserva su configuración y requiere su propia actualización explícita si es obsoleta. Seleccionar un entorno existente STOPPED restaura íntegra su policy, sin convertirla: una vista estratégica actual se usa sólo para validar las condiciones financieras de esa selección. Sus nuevas entradas siguen bloqueadas hasta la actualización. Un entorno sin configuración guardada recibe la única configuración de fábrica, sin autorizar capital LIVE. Una nueva etapa estadística es una acción separada, no parte de Guardar estrategias.

La compatibilidad histórica se limita a snapshots/gestión y registros de auditoría: ExitManager conserva horas, parciales, BE, trailing y niveles antiguos cuando esos son sus parámetros de entrada; historical-policy sólo evita aplicar una regla de margen nueva a validación post-fill de exposición ya persistida. No proporciona detección ni sizing de nuevas entradas alternativos.

## Inicio rápido

Ejecutá los comandos desde la raíz del proyecto. Necesitás **Node.js 20 o superior**, npm y MySQL instalado y en ejecución.

### 1. Primera instalación

```bash
npm run setup
```

Seguí las indicaciones en una terminal interactiva. Setup verifica Node/npm, instala las dependencias de backend/frontend cuando faltan, cambian los manifests/locks o el árbol está incompleto, crea `backend/.env` si falta, genera los secretos iniciales, prepara MySQL, ejecuta `db:init`, compila el frontend y ejecuta doctor. Para crear la base y otorgar permisos puede pedir credenciales de un administrador MySQL. Conserva secretos, usuarios e historial existentes. `npm install` no ejecuta setup ni instalaciones anidadas mediante postinstall.

### 2. Crear el usuario inicial

El mismo `setup` solicita usuario/email y contraseña de la aplicación si todavía no existe un usuario. La contraseña debe tener **al menos 12 caracteres**. Si ya existe, conserva el acceso y omite su creación. Este usuario de login es distinto del usuario técnico MySQL.

En una instalación existente, usar el procedimiento controlado al final de este documento. Setup incluye esquema y build: no ejecutarlo sobre el runtime/DB activos como parte de auditorías. npm run db:init corresponde a instalación limpia o cambio de esquema revisado y autorizado.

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

En LOCAL_SCALP_V1, claridad/proximidad usan autoridad local. Hasta dos candidatos excepcionales nuevos pueden anteponerse a residentes: compresión≤0,90, expansiónATR≥1,20, pace≥1,50, BO elegible y prioridad≥corte+4. Sólo durante el scan existente; no detecta fuera de Watch entre scans ni agrega REST/WS. Conserva Top100/Watch25/residencia/cobertura RANGE y owners. WATCHLIST_CHANGED registra promociones y lag desde última observación, **no desde aparición desconocida del setup**. SCAN_COMPLETED resume candidatos excepcionales no promovidos sin atribuir ganancias perdidas. La latencia de descubrimiento de hasta un ciclo de3min permanece pendiente de medición.

## 4. Market data y timeframes

| Timeframe | Uso | ¿Debe estar cerrado? | Antigüedad máxima de actualización |
| --- | --- | --- | --- |
| 1m | Certificado de aceptación, reclaim, continuación o reversión | Sí; sólo cierres observados después del milestone | Stream actual ≤60s; cierre/recepción ≤90s |
| 5m | Estructura de8 cierres, RSI/ATR/momentum/volumen y precio actual | Estructura cerrada; precio/ATR/ROC actual pueden ser intrabar | 60 segundos por defecto |
| 15m | Coherencia local; snapshots históricos conservan su estructura/stop | Puede incluir vela abierta | Transporte35min; admisión local exige actualización≤5min |
| 1h | Tendencia, calidad y correlaciones | Sí | 130 minutos |
| 4h | Contexto direccional mayor | Sí | 9 horas |

Carga **120 velas por timeframe mediante REST** y necesita al menos **60 utilizables**. Sólo 1h/4h excluyen obligatoriamente velas abiertas. El seguimiento activo recibe WS de velas 5m; scanner vuelve a hidratar contexto por REST.

Features incluye EMA20/50, RSI14, ATR14, ROC de cinco velas, volumen relativo, rango, swings, eficiencia direccional y ATR relativo. Con datos faltantes o inválidos no fuerza una señal.

En modo configurable **CANDLE_CLOSE**, el disparador usa 5m cerrada; la ejecución revalida igualmente mercado y precio actuales. En el modo predeterminado el volumen intrabar se ajusta al tiempo transcurrido y sólo es fiable después de **60 segundos**; una vela cerrada ya es fiable. Durante ese primer minuto se utiliza el volumen de la última 5m cerrada, si está disponible; no se extrapolan los primeros segundos.

Datos stale, recuperación en curso o contextos incompletos bloquean entradas del símbolo afectado y reinician su confirmación. `SYMBOL_STALE` identifica un símbolo; `PARTIAL_MARKET_STALE`, varios; `GLOBAL_MARKET_STALE`, toda la fuente o incertidumbre del reloj. La admisión global exige una **mayoría estricta de símbolos íntegros** de la unión Watch + posiciones: sin esa mayoría (incluido el empate), se degrada el motor y se bloquean todas las entradas. Es un quórum mínimo de evidencia independiente, no un porcentaje ajustado a Watch25. Conservar el quórum permite continuar sólo en símbolos íntegros; nunca habilita el símbolo stale. Una incertidumbre global del reloj bloquea aunque exista mayoría.

Con 25 símbolos, 13 íntegros frente a 12 stale cumplen el quorum; 12 frente a 13 bloquean globalmente. Si posiciones adicionales llevan el total a 26, un empate 13/13 también bloquea. Los símbolos de posiciones siguen suscritos y su gestión requiere datos propios frescos.

`MARKET_INACTIVITY` significa falta de datos aceptados durante el umbral 5m existente (60 s); ping/pong y mensajes recibidos prueban transporte, **no** renuevan datos de mercado. `TRANSPORT` requiere close/error/timeout de handshake (4 s) o de pong: tras 60 s sin evidencia de transporte se envía un ping real y se conceden 60 s para confirmar liveness. Sólo un fallo de transporte reemplaza el socket afectado y rehidrata sus cuatro contextos. Backoff por símbolo: 15 s exponencial, máximo 5 min. REST nunca certifica por sí solo un stream WS recuperado: se exige un nuevo dato WS válido. `CONTEXT_EXPIRED` refresca únicamente los contextos REST vencidos (15m: 35 min; 1h: 130 min; 4h: 9 h), sin cerrar WS 5m. El watchdog sigue en 1 s; el reciclado programado conserva su intervalo y rota sockets individualmente. No se agregan subscriptions por una recuperación concurrente; tokens descartan callbacks anteriores.

`marketFresh` representa el quórum global; `market.allSymbolsFresh`, `market.health`, `market.symbols`, `socketCount`, `subscriptionCount` y contadores distinguen salud parcial y recuperación selectiva. Events registra transiciones con símbolo, causa, timeframes, último mensaje, último dato válido, edades, inicio y recuperación; no cada tick. La recuperación no rota Watch fuera de ciclo; promociones excepcionales sólo se evalúan en el scanner. Los símbolos de posiciones abiertas permanecen suscriptos; ExitManager usa sus propios precios frescos y conserva el stop confirmado sin estructura fresca. Los SL/TP LIVE aceptados siguen en Binance; los PAPER dependen del backend y precios actuales.

Antes de un POST LIVE de ENTRY, `prepareEntryAdmission` relee ownership, Decision/intents y cartera con las validaciones de riesgo existentes. `BinanceService.sendEntry` prepara hora, firma y lease; `dispatchEntry` verifica sincrónicamente motor RUNNING, epoch/admission, contexto/freshness, Opportunity vigente, blockers de conciliación/riesgo y liquidez. Repite la verificación cuando DNS/TLS terminaron y despacha HTTP en el mismo turno, sin awaits intermedios. ENTRY usa un adaptador HTTPS firmado porque el SDK espera hora/firma internamente. Un rechazo previo produce **ZERO POST**, intent `NOT_SENT` y posición provisional `ENTRY_FAILED` sin exposición ni cierre. Un fallo posterior al despacho conserva la resolución ambigua por el mismo clientOrderId, sin repetir POST. Protecciones/cierres conservan su transporte y permisos existentes. Estos cambios requieren cargar el backend actualizado para tener efecto; modificar archivos no actualiza el proceso LIVE ya iniciado.

## 5. Régimen

LOCAL_SCALP_V1 utiliza una sola autoridad en [scalping.js](backend/src/services/scalping.js), llamada desde régimen, selector, Alpha y admisión. Conserva TREND_UP/TREND_DOWN/RANGE/UNCERTAIN con una marca de autoridad: TREND ya no significa necesariamente tendencia1h.

| Autoridad | HARD GATES | Calidad complementaria |
| --- | --- | --- |
| Tendencia local | EMA20/50 5m cerradas alineadas, slope favorable ≥0,05%, separación ≥0,15 ATR5m, eficiencia de8 cierres ≥0,30; slope15m no contrario más de0,05% | Eficiencia/separación local y eficiencia1h |
| Expansión local | Nivel de8 cierres roto, extensión mínima, compresión y participación de BO, ROC a favor; coherencia15m | Compresión, extensión, expansión ATR y micro |
| Contexto1h | Veta pendiente contraria >0,25% con eficiencia ≥0,40; neutralidad no veta sola | Calidad contextual; no compensa estructura inválida |
| Contexto4h | EMA20/50 opuestas, slope contrario ≥0,25%, separación ≥0,40 ATR4h, eficiencia ≥0,35 | Alineación/neutralidad en evidencia |
| RANGE local | Eficiencia de8 cierres5m ≤0,25, eficiencia15m ≤0,30, abs(slope15m)<0,25%, eficiencia1h<0,40; sin expansión4h fuerte | Claridad del rango |

Eficiencia local = desplazamiento neto / recorrido absoluto entre8 cierres. Slope compara EMA20 contra cuatro velas atrás, en porcentaje. HL/LH local compara extremos de últimos3 cierres contra los3 anteriores. Compresión = amplitud media de últimos3 cierres /5 anteriores. Son heurísticas, no probabilidades.

HIGH_VOLATILITY: percentil de ATR1h o5m ≥85 (relativo salvo useRelativeAtr=false), o ATR/precio≥5%. Permite TP/BO direccionales con todos los demás gates; MR bloqueada. Políticas obsoletas no habilitan entradas. El veto4h vigente no requiere el umbral de calidad40 usado históricamente. Scanner, selector y admisión comparten la autoridad local.

## 6. Selector de estrategias

| Régimen de la autoridad efectiva | Estrategias habilitables |
| --- | --- |
| RANGE | Mean Reversion LONG/SHORT sin HIGH_VOLATILITY |
| TREND_UP | Trend Pullback LONG; Breakout LONG |
| TREND_DOWN | Trend Pullback SHORT; Breakout SHORT |
| UNCERTAIN | Ninguna |

Elegibilidad no es setup. Pullback requiere tendencia local, no sólo expansión; BO ruptura/compresión y MR extremo RSI auténticamente armado con reversión. HIGH_VOLATILITY sola no habilita ni bloquea TP/BO. Neutralidad1h/4h permite evaluar estructura local fuerte; expansión macro opuesta veta. Misma autoridad antes del POST.

## 7. Mean Reversion

Rango de **8 cierres5m consecutivos anteriores**, con coherencia15m. RSI14 de5m arma mediante cruce nuevo a ≤32 LONG / ≥68 SHORT después de salir de la zona anterior. Inicio/restart no compra una sobreventa preexistente. RSI dinámico sigue descriptivo: SHORT74/80, LONG26/20, referencias5/7/9; no son triggers.

Congela rango, midpoint y precio del extremo. Vigencia **8min desde armado**, sin renovación por profundizar RSI. Cambiar límites invalida incluso antes de crear Opportunity. Range Position actual >0 y ≤0,30 LONG, ≥0,70 y <1 SHORT. HIGH_VOLATILITY y expansión incompatible vetan.

Invalidación LONG = menor entre precio del extremo y swing bajo de3 cierres5m; SHORT usa mayor equivalente. Stop detrás de esa invalidación ±**0,15 ATR5m**. Target = **midpoint real congelado**. Si un extremo RSI posterior atraviesa el anchor local congelado, se invalida la tesis en lugar de conservar un stop cuyo buffer quedó dentro del nuevo extremo. No se mueve para pagar economics. Recorrido máximo3 ATR5m, stop0,35–1,25 ATR5m y bruto/neto≥1,5 obligatorios.

Reversión1m CLOSED de calidad más cruce posterior actual. Mecha favorable≥45% permite cuerpo desde20%, sin permitir doji o volumen insuficiente. Salida completa de fábrica; revisión8min, estancamiento15min y máximo30min. Sin reversión micro queda armado/detectado, nunca ejecutado. El rango corto no garantiza frecuencia ni beneficio.

## 8. Trend Pullback

Secuencia obligatoria: tendencia local5m → impulso previo≥**1,5 ATR5m** en8 cierres → corrección observada → recovery → estructura local favorable → CLOSED1m de calidad → cruce actual posterior.

Profundidad≥**0,50 ATR5m**, recovery≥**90s** después de iniciar corrección, vigencia del recovery**4min**. Esperar después de un recovery superficial temprano no lo hace madurar. Recupera EMA20 5m con ROC direccional; precio ejecutable a EMA20 5m≤1 ATR5m. Participación fiable≥0,50. No reconstruye ticks no observados.

Estructura favorable: HL sin LH LONG / LH sin HL SHORT en cierres5m, o dos grupos de3 cierres1m consecutivos post-corrección con extremos crecientes/decrecientes. Cierres futuros/no observados no cuentan. Estructura15m ambigua es admisible si5m/1m resulta convincente; combinación débil rechaza antes de Score. Slope15m claramente contrario veta.

Stop detrás del extremo real observado ±**0,15 ATR5m**; para entradas nuevas reemplaza swing15m y mínimo1 ATR15m. Distancia permitida0,35–1,25 ATR5m: fuera se bloquea la entrada sin mover stop. Target de fábrica = referencia más próxima entre **2,25R**, extremo previo del rango8×5m y **3 ATR5m**. Una policy explícita con targetR=2 conserva2R. El target se congela al crear el episodio. Si no paga1,5 bruto/neto, no se ejecuta; llegar al target antes de entrar agota la tesis.

Score62. Revisión12min, estancamiento20min, máximo45min. Una corrección44s y cuerpo1m8,3% no pasan, independientemente del símbolo o RR nominal. El fixture sintético similar a TRUTH también usa eficiencia local0,1846; ese valor del fixture no certifica una medición local de la operación real.

## 9. Breakout

Rango de **8 cierres5m (40min)** con contexto15m, reemplazando20×15m. Compresión = amplitud media de últimos3 cierres /5 anteriores, máximo**0,90**. La expansión local puede dar dirección con1h neutral si15m es coherente y no existe oposición macro fuerte.

Extensión **0,15–0,80 ATR5m**, ROC a favor, expansión ATR/referencia≥**1,05**, participación fiable≥**0,40**. Referencia de calidad de volumen0,80 conserva efecto en Score; no equivale al piso operativo. Depth/spread siguen siendo gates financieros independientes.

Acceptance o retest/reclaim requieren CLOSED1m direccional de calidad **y cruce posterior de su high/low** actual. Si amplitud5m conocida>2 ATR, mismo episodio exige retest sticky. No entra al cierre histórico ni elimina revalidaciones.

Stop = nivel roto ±**0,15 ATR5m**. Target de fábrica más próximo entre2,25R, proyección de amplitud del rango desde nivel roto y3 ATR5m; stop0,35–1,25 ATR5m. Conserva targetR=2 explícitamente guardado. Si confirmación consume RR, bloquea esa admisión y conserva el episodio sólo mientras su estructura, nivel y TTL sigan vigentes. No recalcula el target para recuperar RR. Score62. Revisión10min, estancamiento15min, máximo30min.

## 10. Opportunity / episodio

Una **Opportunity representa una tesis de trading**, separada de sus evaluaciones. Ejemplo: **NIGHTUSDT → Trend Pullback → LONG** en una misma tendencia y corrección observadas.

Su identidad distingue entorno, stablecoin, contrato, estrategia y dirección. Su estructura distingue tendencia/retroceso en Pullback, candidato RSI en Mean Reversion y nivel/contexto en Breakout.

En el mismo episodio **no crea nuevas filas aunque cambien UUID de señal o cycleId**. Puede perder confirmación, rearmarse, cambiar score y revalidarse conservando la fila. Mantiene detección, ciclo y vencimiento originales: rearmar no concede otros cinco minutos.

En Breakout la estructura canónica es **régimen + dirección + nivel roto + límites del rango vigente (8×5m); las identidades20×15m sólo se interpretan como registros históricos**, normalizados al tick del contrato. El timestamp de inicialización al reiniciar Node, UUID, cycleId y Score no crean estructura nueva. Regresar al nivel puede formar parte del retest; no equivale por sí solo a reset. La clave determinista y el índice único conservan una sola Opportunity por episodio.

**Una observación no es una Opportunity nueva.** Cooldown sigue siendo un control de admisión: puede dejar un único resultado terminal de una tesis real, pero siguientes observaciones del mismo episodio no generan filas ni rechazos repetidos. Una fila terminal nunca revive; un episodio estructuralmente nuevo crea otra fila y su propio TTL.

| Estado activo | Significado |
| --- | --- |
| DETECTED | Setup observado o confirmación reiniciada |
| WATCHING | Seguimiento local desde persistencia; puede esperar micro, precio o economics, sin permiso de entrada |
| READY | Riesgo/sizing aprobados para avanzar a ejecución |

Termina por ejecución, expiración real, invalidación estructural, contexto incompatible o reset real de estrategia. Rechazos definitivos de admisión/riesgo también pueden dejar resultado terminal. Una fila terminal no se reactiva ni se duplica por el mismo setup: **sólo un episodio nuevo permite otra Opportunity**.

Una ejecución en vuelo conserva ownership del episodio; una observación tardía no reemplaza su señal ni borra el vínculo con la posición.

LOCAL_SCALP_V1 separa **tesis vigente** de **admisión aprobada**. Variaciones de RR, distancia al stop/EMA, participación, expansión/extensión, extremo del rango, datos incompletos/stale o certificado faltante/caducado suspenden admisión. También economics, spread/funding y liquidez rechazados antes del handoff pueden conservar WATCHING. Todos vuelven a validarse antes de ejecutar. El rechazo de una evaluación no autoriza ENTRY ni implica que otra evaluación vaya a aprobar.

Son definitivos: stop original atravesado, objetivo ya alcanzado antes de entrar, cambio de rango/identidad/dirección, pérdida de estructura o impulso, oposición macro fuerte, vencimiento de recovery/candidato y TTL original de8min. Risk/safety conservan sus bloqueos y rechazos. Un episodio caducado no se recrea en el mismo tick con otros8min. Persistencia conserva SL, invalidación, TP, detección y TTL originales; no reactiva filas terminales. Profundidad ya observada de Pullback usa su ATR de origen, sin convertir una corrección probada en otra distinta por variar ATR.

Diagnóstico temprano escalar `earlyEconomics`: R bruto y neto después de fees conservadoras del plan ponderado, por unidad, sin sizing, REST ni SQL adicional. Si ni omitiendo slippage alcanza1,5R, espera sin avanzar a confirmación/admisión. No es una aprobación ni expectativa; falta slippage de entrada, reserva de salida, funding, profundidad y Risk. No elimina una tesis que aún puede recuperar un precio admisible. `ADMISSION_DEFERRED` y `CONFIRMATION_RESET` se deduplican y limitan a16 evidencias por tipo/instancia; los eventos terminales no se recortan. Los snapshots actuales siguen usando la persistencia existente: no se agrega escritura por tick.

Antes de crear Opportunity, Mean Reversion expone `strategyState`: estado/reset RSI, rango/posición, candidato y reloj originales, precios del plan, RR y diagnóstico de costos cuando existen. `MR_CANDIDATE_DIAGNOSTIC` guarda hasta4 cambios por candidato o ventana5m sin candidato, cache de100 símbolos, sin consultas nuevas. Fallar esta observación opcional no autoriza ni interrumpe una entrada. Los umbrales RSI, Score y participación permanecen iguales.

## 11. Confirmación

Certificado1m del stream compartido: closeTime=openTime+60s, cierre observado, eventTime y recepción no anteriores al cierre ni posteriores a la evaluación y OHLC válido. En local, **cierre estrictamente posterior al milestone causal**: Pullback usa el mayor entre recovery observado y cierre que acredita la estructura local; MR usa su extremo observado más reciente; BO su primera detección de ruptura. La vela puede haber abierto antes de ese milestone, nunca haber cerrado antes o en él. No se inventa un milestone anterior para rescatar una señal. En **retest, restart o recuperación de datos** se mantiene apertura en/después del rearm/retest, descartando el certificado previo y cualquier cruce inferido durante el gap. Legacy conserva el límite por apertura. Cierre y recepción locales deben tener edad**≤90s**. REST histórico no certifica; stream debe seguir fresco.

| Calidad1m | Local |
| --- | --- |
| Cuerpo/rango | ≥0,35; MR admite≥0,20 sólo con mecha de rechazo≥0,45 |
| Ubicación favorable del cierre | ≥0,65 |
| Rango/ATR5m | 0,10–1,20 |
| Volumen relativo | ≥0,50 contra5–10 cierres1m previos; si faltan5, tasa de volumen5m cerrado/5 con fuente explícita |

No agrega requests ni espera artificial para llenar micro-cache. Una vela casi doji no confirma TP/BO. Sólo cruce actual posterior del high LONG /low SHORT habilita; igualdad no alcanza. Caducar exige certificado nuevo y conserva TTL original. Restart descarta trigger/certificado y exige vela que abra tras recovery del backend.

Evidencia conserva certificado, parámetros y contexto observado, sin velas posteriores. Policies obsoletas no habilitan nuevas entradas; las posiciones abiertas nunca se readmiten con gates nuevos.

## 12. Score

Viabilidad y calidad separadas: Score no rescata estructura, certificado, stop, target o liquidez inválidos. Siete componentes0–100 heurísticos.

| Componente | Peso vigente |
| --- | --- |
| Régimen | 15 |
| Setup | 15 |
| Momentum | 20 |
| Estructura | 20 |
| R:R | 10 |
| Liquidez/spread/funding | 10 |
| Volumen | 10 |

Mínimos **TP62 /MR60 /BO62**, fallback52. Momentum incorpora cuerpo/ubicación/fuerza direccional; estructura favorable TP es gate y después calidad. RR es complemento, economics evalúa plan completo aparte. Participación mínima y referencia de calidad de volumen están separadas. Learning máximo±2 puntos, sin saltar gates. Score/fingerprint/evidencia se guardan en snapshots existentes.

## 13. Batch / selección

La selección vigente usa **500ms**. Una promesa compartida compara la última evaluación de las tesis y conserva todos los gates pre-POST. Reducción deliberada máxima2,5s; no es benchmark de latencia total.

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

Hard viability local exige dirección/estructura operativas5m, contexto1h/4h compatible, slope15m no claramente contrario, corrección/recovery reales, certificado de calidad, trigger actual, stop/target coherentes, RR bruto/neto≥1,5, economics, freshness, TTL, participación, spread/depth/filtros, ownership/conciliación y protecciones. Risk mantiene presets/caps. Score no evita gates. La autoridad1h anterior no admite nuevas entradas.

Calidad complementa estructura obligatoria con claridad, participación, momentum, RR y liquidez. El piso operativo es TP0,50/MR0,35/BO0,40;0,08 es un valor histórico, sin autoridad de entrada vigente. No hay cuota de trades ni promesa de beneficio por frecuencia.

Cooldown usa una autoridad común para admisión, RSI y restart. Tras TAKE_PROFIT, TRAILING_STOP, PROTECTED_STOP o BREAK_EVEN (incluido alias BREAK_EVEN_CLOSE), aplica **min(espera global configurada, 10 min)**. Tras STOP_LOSS y demás motivos conserva espera global, **20 min de fábrica**. No acumula otros 20 min RSI. Cero global explícito sigue desactivando la espera por compatibilidad. No renueva TTL.

Policies actuales conservan sus valores explícitos. Policies estratégicas obsoletas requieren la actualización controlada descrita al inicio antes de nuevas entradas. Los defaults no las convierten al reiniciar. No se aplica otro preset de Risk. Posiciones abiertas conservan su policySnapshot de gestión.

### Funnel observable

Oportunidades muestra Detected, Watching, Confirmed, Score pass, Strategy viability pass, Risk pass, Economics pass, Execution pass y Executed desde /api/decision-opportunities/counts.funnel. Cuenta una vez cada fila/episodio persistido en el entorno, stablecoin y medición actuales. Los milestones cuentan si alguna vez se aprobaron; no son una secuencia estricta porque economics puede rechazar antes de Score/Risk. Viabilidad se registra tras revalidar setup/micro; economics pass exige quantity y prueba de liquidez; execution pass habilita ejecución, no demuestra fill.

terminalCauses asigna una causa final exclusiva a cada no ejecutada; suma más activas/ejecutadas coincide con Detected. affectedByCause cuenta episodios afectados por resets/Score una vez por causa y puede solaparse; activeBlockers muestra el último bloqueo activo. Usa lifecycle/Decision evidence, sin filas por tick ni renovar TTL. La proyección compacta usa JSON_TABLE de MySQL 8, conserva timestamp/autoridad por evento y excluye observaciones posteriores al resultado terminal.. Históricos sin milestones quedan sin evidencia; sólo EXECUTED demuestra admisión completa. NO_SETUP previos no son Opportunities únicas.

## 14. Risk / portfolio

Las tres estrategias requieren simultáneamente **R:R geométrico ≥ `minRiskReward` (1,5)** y **expected net target R ≥ el mismo mínimo**, con beneficio neto objetivo positivo. No se alteran niveles para rescatar economics; los setups locales usan la geometría de las secciones7–9. El mínimo antes expresado como literal se centraliza en la policy actual.

expectedNetTargetR = (suma de beneficios ponderados de cada salida − feeEntrada − sumaFeesSalidas − sumaReservasSlippage) / initialRiskUsd. Local considera parcial y remanente; sin parcial equivale al target final. Guarda también escenario de stop y parcial→salida a entrada, sin probabilidades ni garantía de BE. Riesgo y beneficio usan el mismo fill proyectado; el slippage de entrada ya está incluido en ese precio y no se vuelve a restar. Fees usan sus respectivos notionals y un piso conservador positivo. LIVE reutiliza el VWAP y las capacidades de fees disponibles, sin nuevas consultas privadas. PAPER reutiliza **projectedPaperFill**, exactamente la misma función que execution: máximo adverso entre proxy ADVERSE_PROXY_V1 y VWAP público. Antes de crear posición y en el fill atómico vuelve a exigir bruto/neto ≥ 1,5, con cantidad final.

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

Primero invalidación legítima, después riesgo/cantidad. No mueve stop ni aumenta nocional para aparentar utilización.

requestedRisk = riskBasis × maxRiskPerTradePct/100 × quality × volatility × correlation × drawdown × historical × liquidity.

Local: quality = clamp(0,40 +0,60×(Score−mínimoEstrategia)/(85−mínimoEstrategia),0,40,1). Inferior al mínimo rechaza. TP62 pide40% del techo, TP75≈73,91%, Score85 llega100%, antes de otros factores. Fórmula anterior clamp((Score−55)/35,0,35,1) únicamente como referencia histórica; no existe fallback para entradas nuevas.

Recortan trade, total, dirección, estrategia, símbolo, correlación y exposición externa. Si concede menos del50% solicitado (default), rechaza residual insignificante. Sin correlación comparable, misma dirección consume conservadoramente presupuesto correlacionado y factor0,65.

Nocional≈riesgoAutorizado/distanciaFraccionalAlStop; quantity se redondea hacia abajo. PAPER usa fill adverso conocido; LIVE referencia con post-fill control. Reserva fees/slippage contra base neta y puede bajar cantidad antes de POST, nunca aumentarla después de autorizarla. Mantiene stop0,1%–15%, filtros, mínimos, liquidación y todos los budgets.

Con300 USDT,1%=techo geométrico3 USDT, no pérdida neta garantizada. Fees/slippage/funding pueden elevar pérdida realizada.40 USDT de posición puede ser correcto con stop amplio o menor riesgo; una invalidación incompatible con scalping rechaza antes del sizing.

## 16. Leverage y margin

Leverage determina margen, no riesgo al mismo nocional/stop. Local busca menor entero dentro del presupuesto:

marginBudget = max(0,min(freeCapital−capital×20%,capital×30%)).

Reserva libre20% (configurable15–30), tope objetivo por entrada30% (20–35). No son mínimos ni obligación de consumir capital. Posiciones actuales/availableBalance Binance reducen freeCapital. Recalcula con costos y capital neto, bajando quantity antes de firmar si hace falta. No garantiza cuatro posiciones.

A nocional253,11828 y300 libres: budget90→**3×**, margen84,37276, libre215,62724 antes de fees, mismo riesgo1,06256 al mismo stop. Contrafactual de margen, no readmisión del setup BCH. Una señal nueva con Score/stop distintos puede elegir4×/5× o rechazar.

Presets intactos: Conservador2× /Moderado3× /Agresivo5×; bracket real puede limitar más. Distancia aproximada1/leverage−mantenimiento debe superar stopFraction×liquidationSafetyMultiple. No es precio exacto de liquidación. LIVE mantiene ONE-WAY, ISOLATED y sin Multi-Assets; confirma/configura leverage antes de ordenar.

Más leverage libera cash, no reduce notional, fees ni exposición. Stop no garantiza evitar gap/liquidación. Policies anteriores usan todo freeCapital como antes. [Leverage oficial](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade), [brackets Binance](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account).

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

Usa exclusivamente policySnapshot de entrada. Campos nuevos en**minutos** prevalecen al existir; snapshots antiguos usan timeStopHours/maxHoldingHours sin merge de defaults. Reloj local desde entryFilledAt confirmado, openedAt como fallback.

| Regla | Pullback | Mean Reversion | Breakout |
| --- | --- | --- | --- |
| Horizonte buscado, no prometido | 5–30min | 3–20min | 3–20min |
| Revisión sin continuación | 12min | 8min | 10min |
| Estancamiento si R actual<0,25 | 20min | 15min | 15min |
| Permanencia máxima | 45min | 30min | 30min |
| Parcial fábrica | Desactivada, partialAtR=0 | Igual | Igual |
| BE | Desde1R sin exigir parcial | Igual | Igual |
| Trailing | Desde1,3R;1 ATR5m fresca | Igual | Igual |

Sin continuación: después de revisión, sigue en pérdida y MFE observado no llegó 0,5R. Sólo se habilita si la observación comenzó dentro de 5s del fill y no tuvo gaps mayores a staleMs. Restart/tardanza/gaps deshabilitan ese motivo; estancamiento y cap explícitos siguen usando R actual fresco. Pérdida de tesis: dos cierres1m nuevos post-fill más allá de invalidación local, EMA20/ROC5m opuestos. Requiere datos actuales, sin inventar progreso durante downtime. Permanencia máxima pide cierre incluso con beneficio; no promete hacerlo al segundo exacto.

Salida completa evita degradar plan favorable a1,604R bruto por33%@0,8+67%@2. Conserva parciales explícitas: confirmación de reducción antes de BE cuando se configura dependencia; pendiente/rechazada no habilita BE. Una parcial adoptada debe pagar1,5R bruto/neto con su suma ponderada. Muchas combinaciones a2R no pasan.

Trailing usa extremos observados/ATR5m fresca; conserva stop si faltan datos y rechaza candidatos dentro de ruido max(0,20 ATR5m,2×spread). Los intentos de trailing local están separados por al menos15s y exigen mejora≥max(0,10ATR5m,2ticks). Usa último ajuste confirmado durable e intento de la sesión; un intento fallido tampoco se repite cada tick. Son hasta4 intentos/min por posición, **no cuatro requests**: cada protocolo puede hacer varias lecturas y confirmaciones. No demora BE/cierres. Mientras espera conserva el stop confirmado. Valida tick, lado del mark y mejora monotónica. BE incluye fees sin garantizar neto ante slippage. No añade polling privado; los reemplazos usan el protocolo existente con el límite de intentos anterior.

SL/TP nativos LIVE obligatorios y confirmados por REST. Parciales/BE/trailing/invalidation/timers dependen de backend, lease, precio y conciliación; no equivalen al SL nativo. MARKET_STALE/DB DEGRADED/ownership perdido no autorizan omitir permisos o cancelar protección para cerrar rápido. PAPER requiere observaciones MARK_PRICE y backend, con límites de sección17.

## 20. Formas de cierre

| Motivo | Significado |
| --- | --- |
| STOP_LOSS | Alcanza stop inicial |
| TAKE_PROFIT | Alcanza target duro |
| BREAK_EVEN | Alcanza stop cuyo último ajuste fue BE |
| TRAILING_STOP | Alcanza stop cuyo último ajuste fue trailing |
| PROTECTED_STOP | Alcanza stop mejorado por otra protección |
| TIME_STOP | Estancamiento R<0,25 o permanencia máxima del snapshot |
| NO_CONTINUATION | Revisión temprana en pérdida sin MFE suficiente |
| THESIS_INVALIDATED | Dos cierres nuevos y contexto local invalidan tesis |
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

Learning separa cohorte por los identificadores internos strategyModel y operatingStrategyContract del snapshot de entrada, además de modo/asset/generación. Proyecta únicamente esos dos escalares JSON, obtiene MAX(id) global y lee sin ORDER BY una ventana PK de como máximo min(5000,4×learningWindowTrades) IDs, por defecto2000; filtra el contrato vigente y ordena closedAt en memoria para hasta500. Operaciones del contrato anterior permanecen históricas y no ajustan esta cohorte. No añade sort SQL sobre policySnapshot ni escanea indefinidamente. Si faltan observaciones queda neutral. **Este filtro sólo se aplica a stats/status de Learning; la lectura financiera de closedTrades conserva trades anteriores.**

## 24. Ejemplo completo

Ejemplos LONG sintéticos: node backend/test-support/scalping-scenarios.cjs. Capital300, Agresivo, Score75, fee0,06% por lado, spread0,01%, volumen100M, reserva de slippage actual. **No son fills de mercado, profundidad comprobada ni previsiones**. Funding desconocido.

| Estrategia | Entry | SL | TP | Nocional | Margen | × | Riesgo | Fees | Reserva salida | RR bruto/neto | Proxy recorrido |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Pullback | 100,40 | 99,65 | 101,90 | 296,8326 | 74,2082 | 4 | 2,2174 | 0,3589 | 0,1009 | 2 /1,7926 | 7,5min |
| Mean Reversion | 98,50 | 97,95 | 100 | 408,3219 | 81,6644 | 5 | 2,2800 | 0,4937 | 0,1389 | 2,7273 /2,4498 | 7,5min |
| Breakout | 100,40 | 99,95 | 101,30 | 449,5912 | 89,9182 | 5 | 2,0151 | 0,5419 | 0,1520 | 2 /1,6557 | 4,5min |

Proxy=recorrido/ATR5m×5min: escala del movimiento, **no tiempo esperado validado**. PAPER además incorpora fill adverso de entrada: geometrías justas pueden fallar. Contexto, setup, certificado observado, cruce, liquidez y demás gates siguen siendo obligatorios.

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

Los streams 1m son compartidos entre estrategias, para Watch/posiciones/Opportunities activas, cache de diez velas cerradas y una actual, sin hidratación REST ni requests por Strategy×Symbol. Episodios anteriores sin evidencia de setup local no se restauran para nuevas entradas. Para episodios vigentes, todo restart descarta el certificado/trigger micro transitorio y exige una nueva vela cerrada que abra después del recovery del backend: TP conserva recovery fresca; MR conserva extreme/rango vigentes; BO conserva retest estructural y el requisito sticky, pero exige nueva acceptance/reclaim según su path. No infiere crosses durante downtime. BO >2 ATR en cualquier fase pre-entry cambia al mismo episodio WAITING_RETEST, conservando TTL/detección/level, sin rechazo terminal por ese único motivo. MR congela el rango desde el arming aun si todavía no puede crear Opportunity; cambios incompatibles usan `MR_RANGE_CHANGED`, sin reanclar midpoint. TP registra detection/confirmation/final telemetry con timestamps; FINAL_ADMISSION/ENTRY usan escalares actuales, no el snapshot de detección. Top100/Watch25/3m y presets de Risk se conservan; el modelo local cambia pesos, stops y salidas de fábrica según secciones5–19. Políticas guardadas no se adoptan automáticamente. Trailing añade candidatos rechazados (motivo/candidato/stop) como diagnóstico limitado a un evento por posición/motivo cada cinco minutos, sin Telegram. Market data añade evidencia de REST fallback, event time inválido, out-of-order, reconexión/stale micro y scan-analysis failure con motivo real.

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
| npm run db:init | Instalación limpia o actualización de esquema revisada y autorizada; no usar durante operación/auditoría |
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


## Persistencia y límites operativos

El incidente ER_OUT_OF_SORTMEMORY conserva su corrección: MAX(id) con idénticos filtros para episodio activo/fallback y lectura posterior por PK. No se añade ORDER BY sobre documentos nuevos ni se modifica sort_buffer_size. Las regresiones de estabilidad y el harness MySQL aislado conservan esa reproducción; no se volvió a ejecutar un laboratorio SQL contra producción.

Persisten límites de escala: lifecycle JSON sin tope global de bytes, pool compartido8, consultas históricas/financieras crecientes, append síncrono, MarketSnapshots hasta48000/día con Top100/3min frente a purga máxima24000/día si se ejecuta cada hora, TelemetrySnapshots sin retención automática. Rotación existente: backend25MiB/incidentes5MiB, sin tope total de archivos archivados. Medir crecimiento, pool y lag antes de afirmar estabilidad de meses.

Conservar Positions/Orders/Fills/FinancialAccounts/RiskStates y evidencia financiera/seguridad. Episodios/Decisions/telemetría son investigación útil: requieren archivo/retención autorizada, no borrado indiscriminado. Scanner redundante puede resumirse en una tarea posterior. Nada se purgó aquí. El esquema sigue siendo14 tablas; no hay migraciones nuevas. Shadow sigue SHADOW ONLY y First Minutes sus seis observaciones, fuera de transacciones financieras.

Con cobertura de entrada conocida y sin legacyExtrema, el primer R positivo registrado puede derivarse de la primera entrada post-fill de excursion.extrema.favorable, junto con su source/at; con cobertura incompleta sólo es el primer registro disponible y no una primera llegada certificada; no prueba primer toque intrabar ni beneficio neto tras costos. Los niveles0,5/0,8/1R y tiempo hasta parcial/cierre se derivan de reachedR/timings/fills ya persistidos. No se agregan ticks para reconstruir métricas ausentes. Nuevas métricas son escalares bounded en evidencia existente. Los tiempos POST/ACK enriquecen el Event de auditoría ya emitido, sin escribir cada tick. entry-latency.timeline/summarize deriva etapas y p50/p95/máximo; ausentes quedan null, DB no se mide separadamente. MFE/MAE y tiempos0,5/0,8/1R ya existen en trade-analytics. No se confunde captura posterior con información disponible al entrar.

## Informe de implementación experimental LOCAL_SCALP_V1

Registro histórico del rediseño inicial, anterior a la corrección focalizada del lifecycle y a la unificación de configuración. Sus columnas anterior/nuevo comparan implementaciones pasadas, no opciones operativas. Los parámetros operativos actuales están en las secciones7–13; los targets2R y resultados de tests de este informe describen aquella versión, sin sobrescribir policies guardadas.

Este informe corresponde al cambio en disco. Las secciones1–27 anteriores son la referencia operativa. No se acumulan los informes de implementaciones anteriores: permanecen en Git.

### A. Diagnóstico de arquitectura

Sí: el diseño previo era principalmente de continuidad/reversión de horizonte mayor, con confirmación1m rápida superpuesta a swings/ATR/rangos15m y dirección1h. Acortar Score/time stops no cambiaba esa geometría. TRUTH pedía+5,08% al target con stop2,54%, corrección44s y estructura local débil. Era admisible antes; no demuestra fallo de órdenes ni que toda pérdida sea una mala señal.

Componentes correctos conservados: CLOSED1m observado, trigger actual, intents/lease/reconciliación, depth/filtros, hard Risk, contabilización por fills y snapshots. Desalineaciones corregidas: autoridad local, invalidación/target, calidad micro obligatoria, economics de parciales, timers y margen prudencial.

Corte READ ONLY 2026-10-17 22:48:04.802 UTC: PID6232 iniciado16:46:29 Argentina, LIVE RUNNING revisión2, Agresivo, asignado300,25, sin strategyModel. TP54/3h/8h, MR53/2h/4h, BO53/2h/6h, parcial0,8R. En ese corte la policy era anterior y no había sido actualizada; no describe el runtime actual.

Corte22:48:39.523 UTC:75 episodios LIVE IDs1–75:7 EXECUTED,2 DETECTED,50 INVALIDATED,6 EXPIRED,4 NET_RISK_REWARD_INSUFFICIENT,3 REJECTED_SETUP_NO_LONGER_VALID,1 REJECTED_SYMBOL_CONCENTRATION,2 REJECTED_ENTRY_ADMISSION. Lectura escalar por PK, no JSON histórico masivo ni certificación de cohorte financiera. Scores ejecutados TP n5:58,25–64,26 mediana61,25; MR n1:55,53; BO n1:60,03. No se asigna Score cero a una ausencia de evaluación. Lectura posterior de los mismos IDs, 23:15:44.734 UTC: 55/75 Scores NULL y ninguno cero. TP:5 ejecutados con mediana61,25;28 terminales,12 puntuados (54,03–65,79) y16 NULL. MR:1 ejecutado55,53;21 terminales todos NULL. BO:1 ejecutado60,03;19 terminales,1 puntuado67,27 y18 NULL. Es otro corte del mismo conjunto (las2 activas anteriores ya habían terminalizado), no todo el universo LIVE al segundo corte. No hay muestra comparable suficiente para inferir calidad ni rentabilidad a partir de estos Scores. Una muestra adicional de1000 Decisions es observaciones repetidas, no1000 oportunidades. Nada de esto calibró los parámetros ni mide rentabilidad.

### B. Tres estrategias

TP ahora permite estructura5m fuerte con contexto1h neutral, sin HL15m obligatorio; rechaza corrección superficial/breve, lateralidad local o doji aunque momentum/RR eleven Score. MR conserva reset RSI y midpoint real, pero del rango corto congelado; rechaza ausencia de reversión, expansión peligrosa o target/costo incompatible. BO permite expansión local con macro neutral y compresión reciente; rechaza participación<0,40, extensión>0,80ATR y pérdida de economics, sin inventar entrada anterior. Las tres tienen caminos LONG/SHORT y admisión real PAPER/LIVE probados con transportes simulados.

Cabe esperar menor recorrido y permanencia, **no más trades garantizados**. La selección local puede descubrir dirección antes y a la vez rechazar más ventanas marginales. No están demostrados win rate, frecuencia, duración realizada, expectancy o drawdown de este modelo.

### C. Parámetros anterior → nuevo

Anterior es la configuración intradía de fábrica previa, compatible con la policy leída. “Nuevo” es sólo fábrica/adopción explícita. ATR15m y ATR5m no son equivalentes. Campos en horas y referencias estructurales antiguas permanecen almacenados para compatibilidad, ocultos e inactivos bajo reglas locales. Los mínimos de economics/Risk nunca se relajan.

#### TREND_PULLBACK

| Parametro | Antes | Nuevo | Unidad | Motivo / campo efectivo | Test |
| --- | --- | --- | --- | --- | --- |
| minScore | 54 | 62 | puntos | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.minScore | scalping / parity |
| partialAtR | 0.8 | 0 | R | 0 desactiva parcial; strategyPolicies.TREND_PULLBACK.partialAtR | scalping / parity |
| breakEvenAtR | 0.8 | 1 | R | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.breakEvenAtR | scalping / parity |
| breakEvenAfterPartial | true | false | booleano | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.breakEvenAfterPartial | scalping / parity |
| trailingAtR | 1.3 | 1.3 | R | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.trailingAtR | scalping / parity |
| trailingAtr | 2.5 inactivo en SWING | 1 | ATR15m anterior / ATR5m nuevo | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.trailingAtr | scalping / parity |
| trailingMode | SWING | ATR | modo | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.trailingMode | scalping / parity |
| trailingTimeframe | 15m | 5m | timeframe | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.trailingTimeframe | scalping / parity |
| exitMode | HARD_TARGET | HARD_TARGET | modo | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.exitMode | scalping / parity |
| localStopBufferAtr | 0.45 ATR15m | 0.15 | ATR15m anterior / ATR5m nuevo | Invalidacion/recorrido local; strategyPolicies.TREND_PULLBACK.localStopBufferAtr | scalping / parity |
| minLocalStopAtr | nuevo | 0.35 | ATR5m | Invalidacion/recorrido local; strategyPolicies.TREND_PULLBACK.minLocalStopAtr | scalping / parity |
| maxLocalStopAtr | nuevo | 1.25 | ATR5m | Invalidacion/recorrido local; strategyPolicies.TREND_PULLBACK.maxLocalStopAtr | scalping / parity |
| maxTargetAtr5m | nuevo | 3 | ATR5m | Invalidacion/recorrido local; strategyPolicies.TREND_PULLBACK.maxTargetAtr5m | scalping / parity |
| microMinBodyRatio | nuevo | 0.35 | fracción | Calidad obligatoria del certificado; strategyPolicies.TREND_PULLBACK.microMinBodyRatio | scalping / parity |
| microMinCloseLocation | nuevo | 0.65 | fracción | Calidad obligatoria del certificado; strategyPolicies.TREND_PULLBACK.microMinCloseLocation | scalping / parity |
| microMinRangeAtr | nuevo | 0.1 | ATR5m | Calidad obligatoria del certificado; strategyPolicies.TREND_PULLBACK.microMinRangeAtr | scalping / parity |
| microMaxRangeAtr | nuevo | 1.2 | ATR5m | Calidad obligatoria del certificado; strategyPolicies.TREND_PULLBACK.microMaxRangeAtr | scalping / parity |
| microMinVolumeRatio | nuevo | 0.5 | ratio | Calidad obligatoria del certificado; strategyPolicies.TREND_PULLBACK.microMinVolumeRatio | scalping / parity |
| microMaxAgeSeconds | 120 fijo | 90 | s | Calidad obligatoria del certificado; strategyPolicies.TREND_PULLBACK.microMaxAgeSeconds | scalping / parity |
| continuationMinMfeR | nuevo | 0.5 | R | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.continuationMinMfeR | scalping / parity |
| minLocalPullbackAtr | 0.25 ATR15m | 0.5 | ATR15m anterior / ATR5m nuevo | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.minLocalPullbackAtr | scalping / parity |
| minPullbackDurationSeconds | 15 | 90 | s | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.minPullbackDurationSeconds | scalping / parity |
| minParticipationRatio | 0.08 | 0.5 | ratio | Viabilidad local, no referencia de calidad; strategyPolicies.TREND_PULLBACK.minParticipationRatio | scalping / parity |
| recoveryFreshnessMinutes | 10 | 4 | min | Horizonte en minutos; strategyPolicies.TREND_PULLBACK.recoveryFreshnessMinutes | scalping / parity |
| targetR | 2 | 2 | R | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.targetR | scalping / parity |
| timeStopMinutes | 180 (horas legacy) | 20 | min | Horizonte en minutos; strategyPolicies.TREND_PULLBACK.timeStopMinutes | scalping / parity |
| maxHoldingMinutes | 480 (horas legacy) | 45 | min | Horizonte en minutos; strategyPolicies.TREND_PULLBACK.maxHoldingMinutes | scalping / parity |
| continuationReviewMinutes | nuevo | 12 | min | Horizonte en minutos; strategyPolicies.TREND_PULLBACK.continuationReviewMinutes | scalping / parity |
| minVolumeRatio | 0.35 | 0.35 | ratio | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.minVolumeRatio | scalping / parity |
| minVolumePaceElapsedSeconds | 60 | 60 | s | Calidad/gestion efectiva; strategyPolicies.TREND_PULLBACK.minVolumePaceElapsedSeconds | scalping / parity |
| partialFraction | 0.33 | 0.33 | fracción | Conservado; inactivo con parcial0; strategyPolicies.TREND_PULLBACK.partialFraction | scalping / parity |
| confirmationMode | PERSISTENCE | PERSISTENCE | modo | Actual + certificado1m obligatorio; strategyPolicies.TREND_PULLBACK.confirmationMode | scalping / parity |
| Cadencia trailing local | Sin límite específico | ≥15s por intento | s | algorithmContract.localTrailingMinIntervalMs | scalping, confirmado/fallido/restart |
| Mejora mínima trailing local | Mejora de tick | max(0,10ATR5m,2ticks) | precio | algorithmContract.localTrailingMinImprovementAtr | scalping, ruido y monotonía |
| Temporalidad operativa | 1h dirección /15m estructura | 5m cerrada +15m coherencia;1h/4h contexto | timeframe | scalping.context | scalping / parity |
| Impulso previo | Sin mínimo local independiente | ≥1,5 ATR5m en8 cierres | ATR5m | scalping.createSignal/checks | scalping / parity |
| Estructura obligatoria | Ambigüedad15m admisible con menor Score | HL/LH5m favorable o6 cierres1m post-corrección | estructura | scalping.structure | scalping / parity |
| Anchor stop | Swing15m y mínimo1 ATR15m | Extremo real observado de corrección | precio | scalping.createSignal | scalping / parity |
| Target estructural | 2R fijo | min(2R,extremo previo8×5m) direccional | precio | scalping.createSignal | scalping / parity |

#### MEAN_REVERSION

| Parametro | Antes | Nuevo | Unidad | Motivo / campo efectivo | Test |
| --- | --- | --- | --- | --- | --- |
| minScore | 53 | 60 | puntos | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.minScore | scalping / parity |
| partialAtR | 0.8 | 0 | R | 0 desactiva parcial; strategyPolicies.MEAN_REVERSION.partialAtR | scalping / parity |
| breakEvenAtR | 0.8 | 1 | R | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.breakEvenAtR | scalping / parity |
| breakEvenAfterPartial | true | false | booleano | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.breakEvenAfterPartial | scalping / parity |
| trailingAtR | 1.25 | 1.3 | R | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailingAtR | scalping / parity |
| trailingAtr | 1.5 | 1 | ATR15m anterior / ATR5m nuevo | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailingAtr | scalping / parity |
| trailingMode | ATR | ATR | modo | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailingMode | scalping / parity |
| trailingTimeframe | 15m | 5m | timeframe | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailingTimeframe | scalping / parity |
| exitMode | HARD_TARGET | HARD_TARGET | modo | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.exitMode | scalping / parity |
| localStopBufferAtr | 0.35 ATR15m | 0.15 | ATR15m anterior / ATR5m nuevo | Invalidacion/recorrido local; strategyPolicies.MEAN_REVERSION.localStopBufferAtr | scalping / parity |
| minLocalStopAtr | nuevo | 0.35 | ATR5m | Invalidacion/recorrido local; strategyPolicies.MEAN_REVERSION.minLocalStopAtr | scalping / parity |
| maxLocalStopAtr | nuevo | 1.25 | ATR5m | Invalidacion/recorrido local; strategyPolicies.MEAN_REVERSION.maxLocalStopAtr | scalping / parity |
| maxTargetAtr5m | nuevo | 3 | ATR5m | Invalidacion/recorrido local; strategyPolicies.MEAN_REVERSION.maxTargetAtr5m | scalping / parity |
| microMinBodyRatio | nuevo | 0.35 | fracción | Calidad obligatoria del certificado; strategyPolicies.MEAN_REVERSION.microMinBodyRatio | scalping / parity |
| microMinCloseLocation | nuevo | 0.65 | fracción | Calidad obligatoria del certificado; strategyPolicies.MEAN_REVERSION.microMinCloseLocation | scalping / parity |
| microMinRangeAtr | nuevo | 0.1 | ATR5m | Calidad obligatoria del certificado; strategyPolicies.MEAN_REVERSION.microMinRangeAtr | scalping / parity |
| microMaxRangeAtr | nuevo | 1.2 | ATR5m | Calidad obligatoria del certificado; strategyPolicies.MEAN_REVERSION.microMaxRangeAtr | scalping / parity |
| microMinVolumeRatio | nuevo | 0.5 | ratio | Calidad obligatoria del certificado; strategyPolicies.MEAN_REVERSION.microMinVolumeRatio | scalping / parity |
| microMaxAgeSeconds | 120 fijo | 90 | s | Calidad obligatoria del certificado; strategyPolicies.MEAN_REVERSION.microMaxAgeSeconds | scalping / parity |
| continuationMinMfeR | nuevo | 0.5 | R | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.continuationMinMfeR | scalping / parity |
| minParticipationRatio | 0.08 | 0.35 | ratio | Viabilidad local, no referencia de calidad; strategyPolicies.MEAN_REVERSION.minParticipationRatio | scalping / parity |
| extremeValidityMinutes | 15 | 8 | min | Horizonte en minutos; strategyPolicies.MEAN_REVERSION.extremeValidityMinutes | scalping / parity |
| maxRangePositionLong | 0.4 | 0.3 | fracción del rango | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.maxRangePositionLong | scalping / parity |
| minRangePositionShort | 0.6 | 0.7 | fracción del rango | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.minRangePositionShort | scalping / parity |
| timeStopMinutes | 120 (horas legacy) | 15 | min | Horizonte en minutos; strategyPolicies.MEAN_REVERSION.timeStopMinutes | scalping / parity |
| maxHoldingMinutes | 240 (horas legacy) | 30 | min | Horizonte en minutos; strategyPolicies.MEAN_REVERSION.maxHoldingMinutes | scalping / parity |
| continuationReviewMinutes | nuevo | 8 | min | Horizonte en minutos; strategyPolicies.MEAN_REVERSION.continuationReviewMinutes | scalping / parity |
| minVolumePaceElapsedSeconds | 60 | 60 | s | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.minVolumePaceElapsedSeconds | scalping / parity |
| partialFraction | 0.5 | 0.5 | fracción | Conservado; inactivo con parcial0; strategyPolicies.MEAN_REVERSION.partialFraction | scalping / parity |
| confirmationMode | PERSISTENCE | PERSISTENCE | modo | Actual + certificado1m obligatorio; strategyPolicies.MEAN_REVERSION.confirmationMode | scalping / parity |
| overbought | 68 | 68 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.overbought | scalping / parity |
| oversold | 32 | 32 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.oversold | scalping / parity |
| dynamicEnabled | true | true | booleano | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.dynamicEnabled | scalping / parity |
| shortMediumThreshold | 74 | 74 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.shortMediumThreshold | scalping / parity |
| shortExtremeThreshold | 80 | 80 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.shortExtremeThreshold | scalping / parity |
| longMediumThreshold | 26 | 26 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.longMediumThreshold | scalping / parity |
| longExtremeThreshold | 20 | 20 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.longExtremeThreshold | scalping / parity |
| trailMin | 5 | 5 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailMin | scalping / parity |
| trailMed | 7 | 7 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailMed | scalping / parity |
| trailMax | 9 | 9 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.trailMax | scalping / parity |
| fixedTrail | 5 | 5 | puntos RSI | Calidad/gestion efectiva; strategyPolicies.MEAN_REVERSION.fixedTrail | scalping / parity |
| Rango operativo | 20×15m (~5h) | 8×5m (40min), congelado al armar | velas/timeframe | scalping.localFeatures/createSignal | scalping / parity |
| RSI período | 14 | 14, sin cambio | cierres5m | features.calculate | scalping / parity |
| Anchor stop | Swing15m y mínimo1 ATR15m | ExtremoRSI/swing3 cierres5m, detrás de ambos | precio | scalping.createSignal | scalping / parity |
| Target | Midpoint rango15m congelado | Midpoint real rango5m congelado | precio | scalping.createSignal | scalping / parity |

#### BREAKOUT

| Parametro | Antes | Nuevo | Unidad | Motivo / campo efectivo | Test |
| --- | --- | --- | --- | --- | --- |
| minScore | 53 | 62 | puntos | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.minScore | scalping / parity |
| partialAtR | 0.8 | 0 | R | 0 desactiva parcial; strategyPolicies.BREAKOUT.partialAtR | scalping / parity |
| breakEvenAtR | 0.8 | 1 | R | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.breakEvenAtR | scalping / parity |
| breakEvenAfterPartial | true | false | booleano | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.breakEvenAfterPartial | scalping / parity |
| trailingAtR | 1.1 | 1.3 | R | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.trailingAtR | scalping / parity |
| trailingAtr | 1.5 | 1 | ATR15m anterior / ATR5m nuevo | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.trailingAtr | scalping / parity |
| trailingMode | ATR | ATR | modo | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.trailingMode | scalping / parity |
| trailingTimeframe | 15m | 5m | timeframe | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.trailingTimeframe | scalping / parity |
| exitMode | HARD_TARGET | HARD_TARGET | modo | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.exitMode | scalping / parity |
| localStopBufferAtr | 0.5 ATR15m | 0.15 | ATR15m anterior / ATR5m nuevo | Invalidacion/recorrido local; strategyPolicies.BREAKOUT.localStopBufferAtr | scalping / parity |
| minLocalStopAtr | nuevo | 0.35 | ATR5m | Invalidacion/recorrido local; strategyPolicies.BREAKOUT.minLocalStopAtr | scalping / parity |
| maxLocalStopAtr | nuevo | 1.25 | ATR5m | Invalidacion/recorrido local; strategyPolicies.BREAKOUT.maxLocalStopAtr | scalping / parity |
| maxTargetAtr5m | nuevo | 3 | ATR5m | Invalidacion/recorrido local; strategyPolicies.BREAKOUT.maxTargetAtr5m | scalping / parity |
| microMinBodyRatio | nuevo | 0.35 | fracción | Calidad obligatoria del certificado; strategyPolicies.BREAKOUT.microMinBodyRatio | scalping / parity |
| microMinCloseLocation | nuevo | 0.65 | fracción | Calidad obligatoria del certificado; strategyPolicies.BREAKOUT.microMinCloseLocation | scalping / parity |
| microMinRangeAtr | nuevo | 0.1 | ATR5m | Calidad obligatoria del certificado; strategyPolicies.BREAKOUT.microMinRangeAtr | scalping / parity |
| microMaxRangeAtr | nuevo | 1.2 | ATR5m | Calidad obligatoria del certificado; strategyPolicies.BREAKOUT.microMaxRangeAtr | scalping / parity |
| microMinVolumeRatio | nuevo | 0.5 | ratio | Calidad obligatoria del certificado; strategyPolicies.BREAKOUT.microMinVolumeRatio | scalping / parity |
| microMaxAgeSeconds | 120 fijo | 90 | s | Calidad obligatoria del certificado; strategyPolicies.BREAKOUT.microMaxAgeSeconds | scalping / parity |
| continuationMinMfeR | nuevo | 0.5 | R | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.continuationMinMfeR | scalping / parity |
| minParticipationRatio | 0.08 | 0.4 | ratio | Viabilidad local, no referencia de calidad; strategyPolicies.BREAKOUT.minParticipationRatio | scalping / parity |
| maxCompression | 1.1 | 0.9 | ratio | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.maxCompression | scalping / parity |
| minExtensionAtr | 0.15 | 0.15 | ATR5m | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.minExtensionAtr | scalping / parity |
| maxExtensionAtr | 1.5 | 0.8 | ATR5m | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.maxExtensionAtr | scalping / parity |
| minAtrExpansionRatio | 0.9 | 1.05 | ratio | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.minAtrExpansionRatio | scalping / parity |
| targetR | 2 | 2 | R | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.targetR | scalping / parity |
| timeStopMinutes | 120 (horas legacy) | 15 | min | Horizonte en minutos; strategyPolicies.BREAKOUT.timeStopMinutes | scalping / parity |
| maxHoldingMinutes | 360 (horas legacy) | 30 | min | Horizonte en minutos; strategyPolicies.BREAKOUT.maxHoldingMinutes | scalping / parity |
| continuationReviewMinutes | nuevo | 10 | min | Horizonte en minutos; strategyPolicies.BREAKOUT.continuationReviewMinutes | scalping / parity |
| minVolumeRatio | 0.8 | 0.8 | ratio | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.minVolumeRatio | scalping / parity |
| minVolumePaceElapsedSeconds | 60 | 60 | s | Calidad/gestion efectiva; strategyPolicies.BREAKOUT.minVolumePaceElapsedSeconds | scalping / parity |
| partialFraction | 0.33 | 0.33 | fracción | Conservado; inactivo con parcial0; strategyPolicies.BREAKOUT.partialFraction | scalping / parity |
| confirmationMode | PERSISTENCE | PERSISTENCE | modo | Actual + certificado1m obligatorio; strategyPolicies.BREAKOUT.confirmationMode | scalping / parity |
| Rango operativo | 20×15m (~5h) | 8×5m (40min) | velas/timeframe | scalping.localFeatures | scalping / parity |
| Compresión fórmula | Media5/15 velas15m | Media3/5 cierres5m | ratio | scalping.localFeatures | scalping / parity |
| Anchor stop | Nivel roto±0,50ATR15m | Nivel roto±0,15ATR5m | precio | scalping.createSignal | scalping / parity |
| Target | 2R fijo | min(2R,proyección amplitud desde nivel roto) | precio | scalping.createSignal | scalping / parity |
| Acceptance | CLOSED1m y precio sobre nivel roto | CLOSED1m de calidad + cruce posterior high/low | estructura | micro-entry.advance/validate | scalping / parity |
| Sobreexpansión5m | Retest obligatorio>2ATR | Sin cambio, retest sticky>2ATR | ATR5m | micro-entry.advance/validate | scalping / parity |

### D. Margen y leverage

BCH inmovilizó253,11828 a1× porque la regla anterior elegía el menor entero que cabía en todo el margen libre. Riesgo1,06256 era pequeño por stop≈0,42%, no por margen pequeño. TRUTH41,174868≈1,046892/2,5426%: correcto matemáticamente para su invalidación amplia y factor de calidad0,35; estructura/horizonte resultaban débiles.

Contrafactual manteniendo exactamente nocional y riesgo anteriores, capital300 libre antes de fees:

| Caso | Nocional | Margen anterior | Nuevo × | Margen prudente | Libre | Riesgo mismo stop |
| --- | --- | --- | --- | --- | --- | --- |
| BCH | 253,11828 | 253,11828 | 3 | 84,37276 | 215,62724 | 1,06256 |
| WAL | 190,30 | 190,30 | 3 | 63,43333 | 236,56667 | ≈1,07 |
| TRUTH | 41,174868 | 41,174868 | 1 | 41,174868 | 258,825132 | 1,046892 |

No representan admisiones nuevas. Los Scores anteriores usan otros pesos y no se comparan directamente con los umbrales nuevos. La duración44s y cuerpo1m8,3% reportados de TRUTH fallan los nuevos gates de duración y cuerpo. No se certifican eficiencia local5m ni participación bajo la nueva ventana sin reconstrucción completa; el fixture similar es una regresión sintética. BCH/WAL requieren reconstrucción local completa para decidir bajo el modelo nuevo; sus cifras financieras sólo permiten este contrafactual de margen.

La matriz offline usa los métodos reales plan/prepareAdmissionPlan, fees conservadoras0,06%, retornos sintéticos idénticos (correlación1), sin fills/PnL/depth reales. Stop1%,Score62, estrategias alternadas; fees reducen la siguiente base. Por fila el techo/trade empieza3 y disminuye ligeramente con fees:

| Mixtas consecutivas | Nocional | Margen | × | Riesgo SL | Techo trade | Libre después fee | Resultado |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 LONG TP | 120 | 60 | 2 | 1,20 | 3 | 239,928 | Admite |
| 2 SHORT BO | 119,97 | 59,985 | 2 | 1,1997 | 2,99928 | 179,871018 | Admite |
| 3 LONG TP | 77,96 | 77,96 | 1 | 0,7796 | ≈2,99856 | 101,864242 | Admite, factor correlación |
| 4 SHORT BO | 77,95 | 38,975 | 2 | 0,7795 | ≈2,99809 | 62,842472 | Admite |
| 5 LONG | — | — | — | — | ≈2,99762 | 62,842472 | Máximo4 |

Cuatro LONG correlacionadas pequeñas: riesgos1,20/0,7798/0,7796/0,7795; márgenes60/77,98/77,96/19,4875; leverage2/1/1/4; libre final64,360166. Con Score85 y stop1%, las primeras dos correlacionadas arriesgan2,9982+1,9488; la tercera/cuarta rechazan residual insuficiente por presupuesto correlacionado. Con stop0,5%, Score62, tres ocupan80+77,96+77,935 y la cuarta rechaza por margen prudencial restante. Dinero libre no autoriza mayor riesgo.

| Score75, stop1%, límite disponible × | Nocional | Margen | × elegido | Riesgo | Libre tras fee | Resultado |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | — | — | — | — | 300 | Residual<50% solicitado |
| 2 | 179,93 | 89,965 | 2 | 1,7993 | 209,927042 | Downsize prudencial |
| 3 | 221,73 | 73,91 | 3 | 2,2173 | 225,956962 | Admite |
| 4 o5 | 221,73 | 73,91 | 3 | 2,2173 | 225,956962 | No utiliza máximo sin necesidad |

Con stop0,20% un target2R no paga neto1,5 con fricción usada: rechazo. Score62/stop0,42% pide1,20 riesgo: nocional285,71,4×,margen71,4275. Score75/85 con ese stop queda limitado a≈449,59,5×,margen89,918 y riesgo1,88828. Stop2,54% puede producir nocional47,24 a1× con Score62; eso es **sólo sizing**, el setup debe superar además límite local/horizonte. Todos los escenarios completos salen por stdout del harness, sin reportes permanentes.

### E. Stops y Take Profits

Los tres ejemplos reproducibles completos están en sección24, con fees/reserva/RR y límites. Targets son referencias estructurales auténticas, nunca extendidas para pagar economics. Recorrido≤3 ATR5m y stop0,35–1,25ATR5m son rechazos, no una transformación de stop. Proxy de viaje no es pronóstico. No se evaluó profundidad de esos mercados sintéticos.

### F. Rapidez

Descubrimiento amplio sigue3min; Watch activo reacciona al stream existente. Setup TP ahora exige90s observados frente15s; es intencional para calidad, no optimización de latencia. CLOSED1m y trigger posterior siguen obligatorios. Batch baja3s→0,5s (máximo2,5s de ahorro programado). Revalidaciones, book y permisos financieros permanecen. Protección mantiene secuencia fill→SLconfirmado→TPconfirmado; no se hizo más rápida eliminando confirmaciones.

entry-latency deriva detected/armed/recovery/certificate/trigger/selection/admission/POST/ACK/fill/SL/TP y distribuciones cuando hay evidencia. POST/ACK se capturan junto al despacho real de ENTRY y Event de auditoría existente. Etapa desconocida=null, con cobertura/faltantes por fase; percentiles condicionados a evidencia disponible y potencial sesgo si faltan casos; no confundir SUBMITTING persistido con POST. DB no se mide por separado y relojes local/exchange no son atómicos. **p50/p95/máximos de producción nueva: NO MEDIDOS**. No atribuir a backend el tiempo que tardó el mercado en dar trigger.

### G. Análisis económico

Plan favorable esperado con33%@0,8 y67%@2 =1,604R bruto;50%@0,8 y50%@2 =1,4R bruto. El segundo ya no paga bruto1,5; el primero puede fallar neto. Full2R retiene más margen para fricción, sin afirmar mayor expectancy.

live-fees evalúa cada leg con cantidad/precio/fee/reserva de slippage; entrada adversa ya incluida en fill, sin doble resta. Registro adicional: escenario stop neto y parcial→salida a entrada con costos; mover stop no cobra fee hasta ejecutar. Funding futuro UNKNOWN. No presupone probabilidades de parcial, BE o target. Defaults sin parcial, BE1R y trailing1,3R son hipótesis razonables, aún sin validación estadística.

Con referencia100,stop99,target102, fee0,06% por lado y reserva base0,02%, full≈1,8584R neto;10%@0,8→1,738496R (admite);33%@0,8→1,4627168R (rechaza);50%@0,8→1,25888R (rechaza). Son escenarios favorables, no expectativa. Con stop0,2%, fricción del harness consume≈0,744R y deja1,256R: rechaza. Expectancy/Profit Factor netos del modelo nuevo **NO DEMOSTRADOS**.

### H. Watch

Conserva Top100/Watch25, tres minutos, residencia10min, hasta4 RANGE genuinos y suscripciones de posiciones/episodios. Promueve hasta2 excepcionales en el ciclo existente; no fast scanner nuevo. Prioridad usa contexto local, sin nuevos requests. Instrumenta promoción/no promoción de forma compacta en Events existentes. Permanecen oportunidades potencialmente perdidas entre scans; cantidad/beneficio perdido NO MEDIDOS.

### I. Seguridad y límites

Agresivo sigue trade1%,total3%,dirección2,2%,estrategia/correlación1,8%,símbolo1%,máximo4,leverage5×,daily3%,weekly6%,drawdown12%. Sobre300 inicial:3/9/6,6/5,4/5,4/3 USDT de presupuestos geométricos. Se reducen al reducirse base y siguen incluyendo exposición externa según reglas actuales. Presets, fees reales, depth/spread, reservas, filtros, liquidación, SL/TP, accounting/ledger, lease/idempotencia no se relajan. RR bruto/neto≥1,5,TTL8min y cooldown10/20min intactos.

Pérdida neta real puede superar riesgo al stop por fricción/gaps. Más leverage no elimina esa limitación. Salidas de backend dependen de salud/ownership; protección nativa aceptada se conserva ante fallos. No se aumenta riesgo para llenar slots o alcanzar frecuencia.

### J. Validación y límites

Resultado final: **452/452 entradas del runner backend y 54/54 frontend, cero fallos**. Backend incluye 41 grupos aislados con 798 casos internos: 1209 casos hoja backend; junto a frontend, 1263 casos hoja, sin sumar dos veces los grupos. La corrida integrada npm test terminó exitosa; después de los últimos casos de recovery/depth se repitió backend completo (452/452, 60,78s). Frontend completo incluye navegador (54/54, 200,08s), sin cambios productivos de interfaz posteriores. Son tiempos de suite, no benchmarks del bot.

Hay 65 tests específicos en scalping.test.js y 162 de paridad total. Los seis caminos locales nuevos también producen un único fill PAPER con ambas protecciones y rechazan liquidez insuficiente en PAPER/LIVE. Durante TLS, degradar cuerpo/estructura/volumen da ZERO POST. No-continuation se inhibe tras recovery o gaps de observación: no infiere falta de progreso a partir de datos ausentes. Build de 110 módulos y syntax check de 32 JS/CJS/MJS, más JSX vía build, aprobados; docs:check y diff --check aprobados. Los outputs de investigación quedaron en memoria/stdout, y los builds TEMP propios fueron retirados.

Comandos: npm test; node --test backend/test/scalping.test.js; node --test backend/test/parity.test.js; grupos aislados execution/alpha/startup; node backend/test-support/scalping-scenarios.cjs; node backend/test-support/scalping-history.cjs; Vite build con outDir externo propio, borrado al finalizar; node --check de JS/CJS modificados; npm run docs:check; git diff --check. No existe script lint configurado. Los modelos/config/transportes de tests se sustituyen antes de importar servicios; .env/DB privada y Binance real quedan fuera. Los procesos de test/QA no son el motor LIVE.

Casos nuevos: seis detecciones reales LONG/SHORT hasta autoridad final PAPER/LIVE con300; macro favorable/localdébil vs localfuerte; rango congelado/MRreset; doji/histórico tardío/futuro/stale; extrema futura; expansión y retest; target lejano y costos; matriz leverage/riesgo/brackets/lot/liquidación; no continuación/cap en seis combinaciones; salida completa/BE/trailing monotónico y parcial explícita confirmada en ambos modos; restart mantiene reloj original/tesis/TTL y descarta certificado; BO lifecycle usa rango5m; TP expiry exige corrección nueva; Learningcohorte sin filtrar contabilidad; Watch excepcional acotado; durante TLS doji/estructura/volumen causan ZERO POST; timing POST/ACK conserva una sola orden simulada. También se comprueban continuidad8×5m/6×1m, extremo MR fuera del anchor congelado y cadencia de trailing tanto confirmada como fallida y después de restart. Regresiones anteriores de accounting/recovery/ownership y MySQL se conservan.

No existía replay completo. Se implementó un **screening OHLC causal, no backtest**, público y sin archivos/DB: BTCUSDT/ETHUSDT,15 y16oct2026 UTC, cada5min,120 barras previas porTF,20 GET públicos por corrida; tres corridas con resultados/hashes idénticos, máximo1500 velas1m por día/símbolo. Excluye velas de timeframe mayor incompletas y reconstruye sólo OHLC parcial con minutos ya conocidos. No sintetiza eventTime/receivedAt de certificados WS. C no se instala como otra policy: es sólo comparación offline de cuerpo0,40/volumen0,65 frente B0,35/0,50.

La tabla siguiente es evidencia archivada del harness anterior: A utilizaba el clasificador retirado. No se reproduce con el código actual. El harness vigente compara A_DIRECTION_ONLY_SHAPE, B_LOCAL y C_STRICT_MICRO sobre la misma autoridad local; sus variantes son pantallas OHLC offline y no modelos operativos. No se volvió a ejecutar investigación de mercado para esta unificación.

| Símbolo/día | Ventanas elegibles TP/BO A→B | Microshape direccional A→B→C | Ventanas MR A→B | Microshape MR A→B→C |
| --- | --- | --- | --- | --- |
| BTC15 | 128→69 | 65→12→8 | 12→17 | 12→4→3 |
| BTC16 | 34→49 | 17→12→11 | 250→77 | 245→30→22 |
| ETH15 | 175→95 | 91→22→18 | 0→5 | 0→2→1 |
| ETH16 | 8→72 | 5→13→11 | 106→65 | 104→15→8 |

288 ventanas por día/símbolo. Sobre el mismo contexto local elegible BO, pasar pace0,08→0,30→0,40→0,50 conserva respectivamente: BTC15=69/63/54/47; BTC16=49/46/45/40; ETH15=95/87/81/72; ETH16=72/71/66/60. Total0,40:246/285 ventanas (86,3%) frente al piso0,08;0,50:219/285. Mide exclusión de ventanas de5m cerrada, no viabilidad de rupturas ni comportamiento intrabar/altcoins.0,40 sigue siendo hipótesis experimental, no umbral universal de rentabilidad. **No son setups, episodios, confirmaciones ni trades**; A sólo filtra dirección de vela y B/C añaden calidad. No se eligió B por ganancias: no hay fills ni PnL. El día16 es distinto al de referencia15, sin ajuste de umbrales entre ambos, pero no equivale a validación fuera de muestra de rentabilidad. BTC/ETH seleccionados no corrigen survivorship ni representan alts. Faltan depth/spread históricos, lags, certificado observado y orden intrabarSL/TP. Ningún OHLC prueba qué orden se ejecutó primero; no se fabrican fills.

Hashes SHA256 de datos en orden BTC15/BTC16/ETH15/ETH16:
514b6c5704f0854bc5e5533e4b12bb4427fed292fd63e86385aed5da1d8aa439;
17e24007de204eb8eef6238ba5cdb7b8506c117a33f4d296dac88628716eed64;
c4079e13cff9edfc209008263f463e810f7271c5a69d9fe88eb1143bea7c40f3;
82c5e34cab40a12d32d544961e137ffe07601b143d011955be47f69d33c973e5.

### K. Archivos y funciones modificados

| Archivo | Categoría | Función / motivo |
| --- | --- | --- |
| [README.md](README.md) | Documentación | Referencia canónica + informe A–O, compatibilidad, límites y despliegue |
| [backend/src/services/scalping.js](backend/src/services/scalping.js) | Estrategias/sizing | localFeatures, context/classify, createSignal/checks, microQuality, qualities, marginBudget: única autoridad local; sin adopt ni selector operativo |
| [backend/src/services/learning.js](backend/src/services/learning.js) | Learning/persistencia | closedTrades/stats/status: cohorte estratégica con proyección escalar y ventana PK sin sort SQL; contabilidad sin filtro de modelo |
| [backend/src/services/features.js](backend/src/services/features.js) | Estrategias | calculate: evidencia compacta de ocho cierres5m |
| [backend/src/services/regime.js](backend/src/services/regime.js) | Estrategias | classify/directionalContext: delegación a autoridad efectiva por marcador |
| [backend/src/services/selector.js](backend/src/services/selector.js) | Estrategias | select: mantiene elegibilidad común y describe dirección local |
| [backend/src/services/strategies.js](backend/src/services/strategies.js) | Estrategias | opportunity: horizonte de funding/Score desde minutos locales |
| [backend/src/services/alpha.js](backend/src/services/alpha.js) | Estrategias | rawSignal/checks/qualities/preview/detect/revalidate: mismo lifecycle, calidad y snapshots locales |
| [backend/src/services/micro-entry.js](backend/src/services/micro-entry.js) | Confirmación/recovery | advance/validate/restore: calidad, edad cierre/recepción, cruce BO local y tesis recuperada |
| [backend/src/services/opportunity-lifecycle.js](backend/src/services/opportunity-lifecycle.js) | Lifecycle | episodeResetReason: rangoBO local y expiryTP; policyEvidence incluye modelo/margen |
| [backend/src/services/scoring.js](backend/src/services/scoring.js) | Score | score: siete pesos locales por marca de evidencia |
| [backend/src/services/scanner.js](backend/src/services/scanner.js) | Watch | priority/choose: promoción excepcional dentro de límites/residencia |
| [backend/src/services/policy.js](backend/src/services/policy.js) | Policy | mergePolicy/factoryPolicy: adopción explícita; compatibilidad de policies guardadas |
| [backend/src/services/policy-validation.js](backend/src/services/policy-validation.js) | Policy | policyIssues/metadata: parámetros finitos, unidades, coherencia de tiempos/gestión |
| [backend/src/services/policy-context.js](backend/src/services/policy-context.js) | Policy | SHARED: admite sólo los nuevos campos estratégicos editables |
| [backend/src/services/algorithm-contract.js](backend/src/services/algorithm-contract.js) | Policy | Contrato de modelo, batch500ms, economics ponderado y cadencia/mejora mínima de trailing; fingerprint |
| [backend/src/services/portfolio.js](backend/src/services/portfolio.js) | Sizing | plan/prepareAdmissionPlan/validatePostFill: calidad nueva y margen prudencial antes/después de fees |
| [backend/src/services/live-fees.js](backend/src/services/live-fees.js) | Economics | economicViability: legs, costos y escenarios del plan favorable completo |
| [backend/src/services/exit.js](backend/src/services/exit.js) | Salidas | entryAt/timeStopDue/localExitReason/trailingPrice/onPrice: minutos, invalidación y ATR5m, legado intacto |
| [backend/src/services/engine.js](backend/src/services/engine.js) | Integración/latencia/recovery | batch500ms, eventosWatch compactos, restoreStrategyEpisodes conserva reloj original RSI |
| [backend/src/services/binance.js](backend/src/services/binance.js) | Telemetría de ejecución | sendEntry/dispatchEntry/auditWrite/submit: timestamps POST/ACK en auditoría ya existente, sin alterar autorización/reintentos |
| [backend/src/services/entry-latency.js](backend/src/services/entry-latency.js) | Telemetría | timeline/summarize: etapas, origen del fill y percentiles con cobertura/faltantes |
| [backend/test-support/scalping-fixture.js](backend/test-support/scalping-fixture.js) | Tests | Mercados sintéticos sin DB/red privada |
| [backend/test-support/scalping-scenarios.cjs](backend/test-support/scalping-scenarios.cjs) | Tests/research | Matriz reproducible de constraints/economics, stdout, sin backtest |
| [backend/test-support/scalping-history.cjs](backend/test-support/scalping-history.cjs) | Research | causalFrames/screen/research: OHLC público acotado, sin certificados/fills inventados |
| [backend/test/scalping.test.js](backend/test/scalping.test.js) | Tests | Regresiones específicas de configuración, estrategias, sizing, exits, recovery y causalidad |
| [backend/test/parity.test.js](backend/test/parity.test.js) | Tests | Seis detecciones locales reales hasta autoridad final PAPER/LIVE con300 |
| [backend/test/execution.test.js](backend/test/execution.test.js) | Tests | TLS cambia calidad→ZERO POST; un despacho simulado con timestamps |
| [backend/test/alpha-engine.test.js](backend/test/alpha-engine.test.js) | Tests | Expectativas nuevas de fábrica y conservación explícita de fixtures legacy/riesgo |
| [backend/test/startup.test.js](backend/test/startup.test.js) | Tests | Adopción explícita del modelo mediante ruta de configuración aislada |
| [frontend/src/components/settings.jsx](frontend/src/components/settings.jsx) | Frontend/Estrategias | Sólo bloque Estrategias: preparación explícita, margen prudencial y campos efectivos |
| [frontend/src/settings-schema.js](frontend/src/settings-schema.js) | Frontend/Estrategias | Metadata/unidades/minutos, ocultar campos inactivos, patch estratégico |
| [frontend/test/format.test.mjs](frontend/test/format.test.mjs) | Tests frontend | Modelo local, unidades, adopción sin Risk/capital y controles efectivos |
| [frontend/test/browser-ui.test.mjs](frontend/test/browser-ui.test.mjs) | Tests frontend | Valores de fábrica nuevos, parcial configurable tras activación y roundtrip de formulario |

Se conserva arquitectura existente. Nuevos módulos productivos: scalping (autoridad/geometry/calidad/margen) y entry-latency (proyección pura). Harnesses y fixtures son código reusable de tests, sin informes ni datasets versionados. Frontend sólo settings.jsx y settings-schema.js en Configuración→Estrategias, más su test. No cambió ninguna otra pantalla/estilo.

### L. Runtime

Cambios exclusivamente en disco. La lectura de 23:15:44.734 UTC confirmó revisión2, LIVE RUNNING, capital asignado300,25 y marcador local ausente; listener3003 sigue en PID6232. No se inició/detuvo/reinició/pausó el motor3003; no PLAY ni órdenes/cancelaciones ni cambios de posición. PID6232 conserva inicio observado. No se guardó policy ni se alteró capital/medición/contabilidad, no DB productiva escrita, sin migraciones, commits ni pushes. Inspección DB fue conexión independiente con transacción READ ONLY, timeout1500ms, proyecciones escalares por singleton/PK y límites1000/300; no endpoints con efectos indirectos. Sólo research público GET y transportes financieros simulados. Build servido no se sobrescribió. Esto no es una auditoría actual de protecciones de posiciones LIVE.

### M. Procedimiento posterior para nueva medición

**No ejecutado, requiere autorización operativa.**

1. Autorizar fin de medición y STOP para bloquear entradas. STOP no cierra posiciones ni cancela protecciones.
2. Esperar cierres normales o autorizar expresamente resolver exposición; no apagar gestión con exposición propia.
3. Confirmar por Binance/DB FLAT, ningún intent ambiguo, órdenes residuales ni fills pendientes; conciliar fees/funding y accounting.
4. Conservar trades/FinancialAccounts/RiskStates y cohortes anteriores. Verificar daily/weekly locks y safety peak/drawdown persistentes.
5. Desplegar código/build en ventana autorizada, reinicio controlado sólo después de comprobar las precondiciones. Arrancar STOPPED, lease/recovery/esquema correctos, sin db:init ni migración.
6. En Estrategias revisar la propuesta vigente y sus diferencias, Guardar cambios y confirmar la actualización controlada con STOPPED/revisión vigente. No enviar ni editar strategyModel. Guardar únicamente los parámetros estratégicos y de margen; no reemplazar Risk/capital con defaults de fábrica. Verificar STRATEGY_CONFIGURATION_UPDATED y fingerprint.
7. Preferir nueva medición PAPER autorizada y aislada por su cohorte. Si posteriormente se autoriza nueva etapa LIVE, usar la acción existente Resetear saldo inicial sólo con sus precondiciones de FLAT/STOPPED/conciliación y confirmación; crea FinancialAccount/etapa, preserva historia y curva de seguridad.
8. Confirmar saldo Binance disponible real después de pérdidas/fees; no asumir300 ni asignar más sin autorización. No resetear pérdidas/drawdown/locks para habilitar.
9. Verificar fingerprint/policy efectiva/contexto/fees/brackets, neutralidad de Learning sin muestra nueva, nuevos timeframes/SLTP y gates. PLAY sólo con autorización posterior; monitorizar costos, lags/MISSING, exits, margen/risgo y protecciones.

### N. Decisiones e incertidumbres

5–30min es plausible para referencias locales, no garantizado con nuestros costos; mercados sin recorrido suficiente deben quedar fuera. Quitar parciales de fábrica conserva economía favorable y simplifica remanentes, pero puede aumentar giveback; comparar después con muestras independientes.1,5R neto limita frecuencia de stops estrechos: no reducirlo para generar actividad. Leverage mayor sólo libera margen al mismo riesgo y con bracket/liquidación/budgets válidos.40 USDT puede ser correcto con invalidación legítima y riesgo pequeño, sin obligación de agrandarlo. Priorizar más calidad implicaría exigir mayor evidencia de participación/estructura, después de medir tasas de rechazo y resultados fuera de muestra, no encadenar filtros arbitrarios.

Principal incertidumbre: distribución real de resultados netos y tiempo de avance bajo spreads/depth/latencia de alts, con tiempos de backend y protección efectivamente observados. Validar costo/beneficio bruto, netR, expectancy,PFneto,drawdown,MFE/MAE,tiempo en mercado,capital libre y uso de riesgo; nunca sólo ROI de margen o cantidad.

### O. Veredicto

**REDISEÑO IMPLEMENTADO Y APTO PARA VALIDACIÓN PAPER**. Los resultados de los checks se consignan en J. Rentabilidad y optimalidad **NO DEMOSTRADAS**. No autoriza desplegar ni iniciar LIVE. Antes de futuro piloto se requieren revisión conjunta, PAPER prospectivo suficiente, conciliación/FLAT, capital real/autorización, despliegue/policy explícitos, evaluación de costos/latencias/salidas y salud operativa. Los riesgos de almacenamiento/telemetría compartida y la dependencia backend de exits rápidos permanecen documentados.


## Auditoría READ ONLY de cero entradas y revisión de interfaz — 2026-10-18

Registro de la auditoría anterior sobre d0f19ee. Las alternativas de lifecycle/certificado/target que entonces estaban pendientes se implementan o delimitan en la corrección focalizada al final. Las métricas históricas de aquel corte no son resultados del código corregido.

Este apartado es un corte histórico de diagnóstico, separado de los defaults operativos. No adopta parámetros nuevos ni autoriza despliegue. Las correcciones de esta auditoría son de evidencia y presentación: no cambian elegibilidad, Score, geometría, economics, sizing, Risk, órdenes ni configuración productiva.

### Alcance y reloj

PID18140, inicio2026-10-18T00:27:26.496Z; ENGINE_RUNNING a00:33:37.186Z, commit9935e6b61c77db7d1e5aead8e4aa3b3ac8ac5ae5, limpio al arrancar. La nueva policy estaba efectivamente adoptada. Revisión4, LIVE/RUNNING, Agresivo, asignado296,45 USDT, reserva20% y objetivo30%. Fingerprint efectivo normalizado con settlementAsset=USDT: 5ff64df4a3ac77b87f55d44df1997cfde65ee5dd6fc9da0565ba05f30b401009. El fingerprint almacenado4789db73a7db1cf252af845ae7e3536650ab9e3c2e8571b1538846dc264c49c7 corresponde al objeto guardado; la normalización explica la diferencia, no otra estrategia.

Consultas independientes READ ONLY, MAX_EXECUTION_TIME1500ms, PK acotadas y proyecciones; sin EXPLAIN ANALYZE ni DML. MySQL DATETIME se interpretó como UTC, sin convertirlo mediante la zona local del driver. No se llamó /health, /api/overview ni /api/dashboard: llegan a engine.snapshot/financial/accounting.snapshot y no cumplen la restricción de cero escrituras indirectas.

El subconjunto solicitado es IDs1–33, todos LIVE/USDT, generación1 y mismo fingerprint, detectados00:35:48–01:27:53 UTC, último terminal01:28:12.181Z. Su ventana operativa comienza00:33:37.186Z. startedAt financiero era NULL: ese límite se demuestra por el evento RUNNING y la evidencia de cada episodio, no se inventa una nueva etapa financiera. Lectura01:49:48:44 episodios; actualización02:06:17.135Z:46, todos INVALIDATED. Los13 posteriores a los33 no se mezclan con la muestra pedida.

A02:02:51.851–02:02:52.497Z, GET independientes Binance /fapi/v3/account, /fapi/v1/openOrders y /fapi/v1/openAlgoOrders confirmaron296,45571370 USDT de wallet/equity/disponible, margen de posiciones/órdenes0, cero posiciones y cero órdenes regulares/condicionales. Se comprobaron como endpoints de consulta antes de usarlos; no SDK de trading, no órdenes, no cambios de permisos o persistencia. Estado privado interno de reconciliación/event loop del motor al mismo instante: NO VERIFICADO; preflight de arranque sí persistido. No confundir concordancia FLAT con garantía futura.

### Funnel y bloqueadores

| Etapa | TP | MR | BO | Total |
| --- | ---: | ---: | ---: | ---: |
| Episodios creados; viability inicial del detector | 25 | 0 | 8 | 33 |
| Seguimiento iniciado | 25 | 0 | 8 | 33 |
| Certificado1m seleccionado / confirmación conseguida | 0 | 0 | 0 | 0 |
| Score evaluado / aprobado | 0 | 0 | 0 | 0 |
| Viability final / economics / Risk / preparación ENTRY | 0 | 0 | 0 | 0 |
| ENTRY enviado / Executed | 0 | 0 | 0 | 0 |

18 SHORT y15 LONG; los contextos fueron TREND_DOWN/UP respectivamente. No hay Scores cero: los33 son NULL, mínimo62; no se evaluaron.1259 Decisions NO_SETUP hasta el corte33; muestra ampliada IDs1–1693:1693 NO_SETUP, ninguno vinculado a Opportunity. Son observaciones rutinarias, no otros1693 episodios.

Causas terminales exclusivas: G17, S14, R1, B1. Bloqueadores acumulados explícitos: G17, S14, R2 (XRP#19 también), B1. El resto de categorías solicitadas no tiene rechazos explícitos entre estos33; en gates downstream significa NO EVALUADO, no superado. Las velas descartadas por calidad antes de tener certificado no se guardan individualmente: no se atribuyen rechazos de cuerpo/volumen que no estén registrados.

G=SCALP_GEOMETRY_INVALID (R:R bruto insuficiente o invalidación atravesada); S=SCALP_LOCAL_STOP_OUTSIDE_NOISE_OR_HORIZON; R=SCALP_RECOVERY_OR_EXTENSION_INVALID; B=SCALP_BREAKOUT_EXTENSION_OR_EXPANSION_INVALID. Los20 resets con valores persistidos permiten reconstruir la observación fallida; en13 casos quedan motivo terminal y última observación válida, sin precio exacto del descarte. La corrección nueva no reescribe esos datos faltantes.

| ID | Símbolo | Estrategia | Dirección | Creada →finalizada UTC (eventos) | Seguimiento s | Score/mínimo | Causa y secundarios | RR inicial | RR al descarte disponible |
| --- | --- | --- | --- | --- | ---: | --- | --- | ---: | ---: |
| 1 | FILUSDT | TP | SHORT | 00:35:48.491 →00:35:49.821 | 1.330 | — /62 | G | 1.565 | no medido |
| 2 | MOVRUSDT | TP | LONG | 00:36:36.361 →00:36:36.731 | 0.370 | — /62 | G | 2.000 | no medido |
| 3 | WUSDT | BO | SHORT | 00:36:59.481 →00:37:05.758 | 6.277 | — /62 | G | 2.000 | 1.353 |
| 4 | DOTUSDT | TP | SHORT | 00:37:15.172 →00:37:16.581 | 1.409 | — /62 | S | 1.726 | 1.947 |
| 5 | NMRUSDT | BO | SHORT | 00:37:30.708 →00:37:36.114 | 5.406 | — /62 | G | 2.000 | no medido |
| 6 | AAVEUSDT | TP | SHORT | 00:38:46.529 →00:38:53.787 | 7.258 | — /62 | R | 2.000 | 1.569 |
| 7 | OPUSDT | TP | SHORT | 00:40:33.025 →00:40:35.933 | 2.908 | — /62 | G | 2.000 | no medido |
| 8 | WLDUSDT | TP | SHORT | 00:45:05.646 →00:45:10.991 | 5.345 | — /62 | S | 2.000 | no medido |
| 9 | WALUSDT | TP | SHORT | 00:46:10.635 →00:46:11.877 | 1.242 | — /62 | S | 2.000 | no medido |
| 10 | PENGUUSDT | TP | SHORT | 00:46:15.450 →00:46:19.767 | 4.317 | — /62 | G | 2.000 | 1.266 |
| 11 | RLCUSDT | TP | SHORT | 00:47:33.129 →00:47:35.005 | 1.876 | — /62 | S | 2.000 | 2.529 |
| 12 | PYTHUSDT | TP | SHORT | 00:47:34.971 →00:47:46.534 | 11.563 | — /62 | G | 2.000 | no medido |
| 13 | OPUSDT | TP | SHORT | 00:48:02.575 →00:48:04.566 | 1.991 | — /62 | S | 2.000 | 2.204 |
| 14 | ZKUSDT | TP | SHORT | 00:48:18.676 →00:48:23.857 | 5.181 | — /62 | G | 2.000 | 1.146 |
| 15 | NMRUSDT | TP | SHORT | 00:48:26.907 →00:48:43.410 | 16.503 | — /62 | S | 2.000 | 2.391 |
| 16 | KMNOUSDT | TP | SHORT | 00:49:18.908 →00:49:22.341 | 3.433 | — /62 | G | 1.567 | 1.389 |
| 17 | WUSDT | TP | SHORT | 00:53:16.838 →00:53:26.592 | 9.754 | — /62 | G | 2.000 | no medido |
| 18 | ZAMAUSDT | TP | LONG | 00:57:41.221 →00:57:41.931 | 0.710 | — /62 | G | 2.000 | 1.315 |
| 19 | XRPUSDT | TP | LONG | 01:00:59.384 →01:01:00.272 | 0.888 | — /62 | G+R | 1.635 | 1.360 |
| 20 | NILUSDT | BO | LONG | 01:02:12.054 →01:02:17.340 | 5.286 | — /62 | G | 2.000 | no medido |
| 21 | ETHFIUSDT | BO | LONG | 01:04:03.092 →01:04:04.963 | 1.871 | — /62 | B | 1.621 | 1.542 |
| 22 | XMRUSDT | BO | LONG | 01:04:14.350 →01:04:15.324 | 0.974 | — /62 | S | 2.000 | no medido |
| 23 | XMRUSDT | BO | LONG | 01:05:16.691 →01:05:34.685 | 17.994 | — /62 | G | 2.000 | no medido |
| 24 | NMRUSDT | TP | SHORT | 01:10:02.383 →01:10:05.402 | 3.019 | — /62 | G | 1.535 | no medido |
| 25 | SOLUSDT | TP | LONG | 01:11:28.758 →01:11:29.349 | 0.591 | — /62 | S | 2.000 | 2.418 |
| 26 | USELESSUSDT | TP | LONG | 01:11:31.340 →01:11:34.319 | 2.979 | — /62 | S | 2.000 | 2.555 |
| 27 | ETHUSDT | TP | LONG | 01:11:55.856 →01:12:00.700 | 4.844 | — /62 | S | 2.000 | 2.223 |
| 28 | BNBUSDT | TP | LONG | 01:12:59.446 →01:13:04.505 | 5.059 | — /62 | S | 2.000 | 2.586 |
| 29 | MOVRUSDT | TP | LONG | 01:18:16.713 →01:18:17.772 | 1.059 | — /62 | S | 2.000 | 2.684 |
| 30 | WALUSDT | BO | LONG | 01:22:25.029 →01:22:26.043 | 1.014 | — /62 | S | 2.000 | no medido |
| 31 | PENDLEUSDT | TP | LONG | 01:23:33.349 →01:23:34.908 | 1.559 | — /62 | G | 2.000 | 1.453 |
| 32 | ASTERUSDT | TP | LONG | 01:23:43.248 →01:24:04.994 | 21.746 | — /62 | S | 2.000 | 4.305 |
| 33 | NMRUSDT | BO | SHORT | 01:27:53.067 →01:28:12.187 | 19.120 | — /62 | G | 2.000 | 1.358 |

Todos terminaron INVALIDATED, con etapa máxima DETECTED/espera micro (ETHFI#21 pasó a WAITING_RETEST). Ninguno preparó ENTRY ni dejó intent NOT_SENT: Positions/Orders/Fills estaban vacías. El intento de entrada no fue enviado porque nunca existió una entrada preparada; no es un error de transporte.

Vida media5,299s, mediana3,019s, mínimo0,370s y máximo21,746s.32/33 terminan antes del primer cierre1m aceptable por la regla openTime>=tesis; el menor tiempo restante posible era4,144s y el mayor117,617s. ETH#27 es la excepción temporal, sin certificado seleccionado igualmente. Es evidencia de fragilidad de las ventanas de admisión, no de WebSockets perdidos ni de velas que habrían sido rentables. No se elimina CLOSED ni se usa cierre futuro.

MOVR#2/#29 y OP#7/#13 tienen correcciones identificadas distintas; NMR#5/#33 y XMR#22/#23 tienen niveles/rangos distintos. XMR cambia582,44→583,60. W y WAL alternan estrategias/direcciones. Son episodios sucesivos verificables, no duplicados de Decisions; esto no demuestra independencia estadística de sus señales.

### Economía: medición disponible y cotas

Ningún episodio llegó al gate económico de admisión; riesgo monetario solicitado/aprobado, cantidad y profundidad final NO MEDIDOS. El diagnóstico usa sólo entry/SL/target y proxies disponibles antes de ejecutar. Funding futuro desconocido. Sin sizing no se inventan riesgos autorizados.

Con comisión conservadora0,06% por lado, incluso ignorando todo slippage,29/33 planes iniciales ya quedan bajo1,5R neto. Sobre los restantes, al incorporar la reserva mínima observable de salida, sólo#3 y#33 conservan una cota>=1,5. Esta cota asume entrada sin deslizamiento y volumen cotizado suficiente para no añadir penalización de baja liquidez; el quoteVolume real de esa evaluación/depth no quedó completo en estos episodios. El neto real puede ser peor. No son29 rechazos económicos ejecutados.

Normalización exclusivamente explicativa a100 USDT nocionales, no planes de cartera ni fills. Reserva calculada con la fórmula productiva: base0,02%, spread observado×0,35 y componente de volatilidad5m; sin penalización adicional por bajo quoteVolume ni slippage de entrada. Los R no dependen de esta normalización.

| ID/símbolo | Entrada | SL | TP | SL % /ATR5m | TP % /ATR5m | Riesgo normalizado USDT | Fees USDT | Reserva mínima USDT | RR bruto /neto máximo | Falta para1,5R |
| --- | ---: | ---: | ---: | --- | --- | ---: | ---: | ---: | --- | ---: |
| 1 FILUSDT | 1.0602 | 1.061925384248 | 1.0575 | 0.1627 /0.414 | 0.2547 /0.648 | 0.1627 | 0.1198 | 0.0272 | 1.565 /0.662 | 0.838 |
| 3 WUSDT | 0.013688 | 0.013735281431 | 0.013593437138 | 0.3454 /0.629 | 0.6908 /1.257 | 0.3454 | 0.1196 | 0.0279 | 2.000 /1.573 | 0.000 |
| 12 PYTHUSDT | 0.07888 | 0.079073640994 | 0.078492718012 | 0.2455 /0.394 | 0.4910 /0.789 | 0.2455 | 0.1197 | 0.0350 | 2.000 /1.370 | 0.130 |
| 20 NILUSDT | 0.08259 | 0.082358105807 | 0.083053788387 | 0.2808 /0.562 | 0.5616 /1.124 | 0.2808 | 0.1203 | 0.0295 | 2.000 /1.467 | 0.033 |
| 27 ETHUSDT | 2405.08 | 2403.779450077369 | 2407.681099845262 | 0.0541 /0.368 | 0.1082 /0.735 | 0.0541 | 0.1201 | 0.0216 | 2.000 /-0.621 | 2.121 |
| 33 NMRUSDT | 11.857 | 11.893726457917 | 11.783547084167 | 0.3097 /0.566 | 0.6195 /1.133 | 0.3097 | 0.1196 | 0.0312 | 2.000 /1.513 | 0.000 |

Ejemplo concreto: NIL#20 está cerca por costos (cota1,4665R, faltan0,0335R), pero además perdió geometría antes del cierre1m. PYTH#12 tiene1,5124R con fees solamente y cae a1,3700 con reserva. ETH#27 tiene stop0,0541%, insuficiente incluso antes de evaluar el piso financiero de stop0,1%; sus costos superan ampliamente el recorrido favorable2R.

No se mejora un trade agrandando nocional/leverage: no reduce costos/R al mismo stop. Tampoco se mueve stop ni se inventa target para rescatarlo.

### Escenarios sin aplicación ni hindsight

A=policy efectiva. B=techo targetR2,25 para TP/BO, conservando el extremo/proyección estructural conocido y recorrido máximo3 ATR5m. C=techo2,50 con los mismos límites. MR no cambia: no hubo episodios para compararla. C también permite estudiar stop mínimo0,30 en lugar0,35, sin mover el stop, pero se mide separadamente de los cambios de target. No cambia ninguna de estas reglas en código.

| Escenario | Planes iniciales con cota neta>=1,5 | IDs | Ejecuciones demostradas |
| --- | ---: | --- | --- |
| A actual2R | 2 | 3,33 | 0 |
| B2,25R estructural | 8 | 3,5,12,15,17,20,30,33 | NO DETERMINABLE |
| C2,50R estructural | 15 | 3,5,9,12,14,15,17,20,22,23,26,29,30,31,33 | NO DETERMINABLE |

No se descartan por anticipado precio actual, calidad1m, spread, fees reales, profundidad, sizing o Risk. No equivale a replay: faltan ticks/recepciones/depth y evolución completa posterior. Tampoco se usan esas velas posteriores para aprobar entradas.

| Propuesta pendiente | Actual → candidato | Evidencia afectada | Riesgo / test necesario |
| --- | --- | --- | --- |
| Techo TP/BO | 2→2,25R, siempre limitado por referencia real | Seis planes iniciales adicionales en cota económica | Mayor recorrido/giveback; tests de límite estructural y replay/PAPER causal antes de recomendar |
| Stop mínimo local | 0,35→0,30 ATR5m | Diez resets numéricos disponibles por stop entrarían en intervalo | Más ruido y costos/R; no arregla por sí solo economics; probar ruptura real/ruido y filtro financiero0,1% |
| Certificado1m | Estudiar cierre posterior a tesis frente a apertura posterior |32 vidas terminaron antes del primer cierre permitido; no cuantifica entradas | Puede incluir movimiento previo a la tesis; preservar restart/retest, observación real y trigger posterior, sin velas históricas |
| Vida del episodio | Estudiar pérdida temporal de admisión separada de invalidación estructural |33 terminaciones rápidas; las19 pérdidas de gates G/R/B pueden seguir siendo válidas | No renovar TTL/recovery ni congelar precios; ZERO POST mientras falle cualquier gate |
| RSI/Score/volumen/Risk | Sin cambios propuestos ahora | No hay Score ni muestra MR comparable | No hay evidencia suficiente para relajarlos |

Conclusión: COMBINACIÓN DE FACTORES, principalmente diseño geométrico/económico restrictivo y ventanas demasiado frágiles para el certificado exigido. No hay prueba de un bloqueo universal por API, Score, Risk o de que el mercado ofreciera33 entradas ejecutables.

### Scanner, recursos y límites de observación

Corte01:48:47:927 contratos brutos→525 compatibles→165 elegibles→Top100 analizados→Watch25. De100:29 TREND_UP,5 TREND_DOWN,20 RANGE y46 UNCERTAIN. Watch incluye cuatro RANGE reales: LTC,ASTER,AKE,ETC; no hay bloqueo de acceso MR por cupo. KAVA armó candidato RSI a01:25:58.989Z y HYPE a01:41:24.712Z en muestra ampliada; no son Opportunities. No se persiste todo el ciclo pre-Opportunity MR, por lo que su ausencia posterior no se atribuye a un gate concreto sin evidencia.

26 scans observados, aproximadamente3min,9,45–12,98s,404–405 requests públicos/ciclo, sin cambiar frecuencia. Promoción excepcional WAL a01:36:47, lag de última observación2,810s; no es tiempo desde aparición desconocida del setup. No se infieren trades perdidos fuera del Watch.

MySQL:10 conexiones observadas de151 máximas,2 threads_running incluyendo el lector; pool productivo máximo8, lease dueño32845. Slow_queries0 es contador desde el arranque del servidor, no latencia garantizada ni configuración de slow log validada. No ER_OUT_OF_SORTMEMORY/ENGINE_ERROR ni eventos de ejecución observados en el corte1–67.IDs máximos2600 en MarketSnapshots y134 en TelemetrySnapshots al corte; no son conteos certificados de filas y no se añaden capturas por tick. RSS Node observado≈411–443MiB; no benchmark de CPU ni medición independiente de event loop/colas. Freshness verificada en snapshots aceptados de setup, no estado instantáneo completo de todos los WS. Archivo backend.jsonl observado217bytes, últimas líneas de apagado del proceso anterior; eso no certifica por sí solo salud del logging actual.

No se cambian scanner, residencia, Watch, umbrales, capital, órdenes, esquema, retención, stage ni Learning. Los contadores y definiciones de Oportunidades permanecen intactos.

### Correcciones implementadas e interfaz

Backend: alpha transmite la etapa real a scalping.checks; el rechazo local captura entrada/SL/TP/ATR/RR exactos como ya hacía el camino anterior. decision-observability reconoce cada código local y conserva el valor/intervalo del stop. observeDetection pasa la observación actual a finalizeOpportunity, que distingue REJECTION_OBSERVATION de LAST_AVAILABLE_SNAPSHOT. decision-view traduce motivos y elige la evidencia previa al terminal más reciente de la misma instancia; excluye futuros/otras instancias y declara evidencia faltante. No cambia si una entrada es admitida ni cuándo termina el episodio. No repara datos históricos mediante escrituras.

Frontend actual: settings.jsx/settings-schema.js muestran directamente las tres estrategias vigentes y Gestión del margen. No hay botón de preparación, selector ni etiqueta Intradía anterior. marginReservePct y positionMarginTargetPct tienen defaults20/30, con sus valores explícitos conservados. strategyPolicies.<estrategia>.<campo> conserva el contrato de campos actuales; horas, buffers antiguos y modos fijos no son controles editables. Los tres controles raíz del clasificador1h retirado desaparecen de los defaults y de la edición; los datos históricos no se reescriben. El aviso de actualización distingue borrador y policy persistida. Los acordeones conservan su diseño.

Gestión del margen tiene subtítulo, explicación distinta para ambos porcentajes y aclara que no son riesgo ni consumo obligatorio. Se separan labels/inputs/límites/ayuda, bloque de margen, acordeones y subsecciones abiertas; buffers y distancias locales están en Stop y target. Cabecera entera sigue siendo summary nativo con teclado; iconos+/− alineados y sin rotación. FormField admite un ID explícito para que la etiqueta enfoque el NumericInput anidado. Estilos acotados a estos bloques, sin cambiar otras pantallas.

Oportunidades reutiliza counts/listado existentes, estado vacío compacto por pestaña, acceso directo a No ejecutadas con su cantidad y motivo en fila; distingue NO SETUP de episodio y de entrada ejecutada. No agrega endpoints ni consultas, ni altera los contadores. Conserva Detalle.

Inspección visual real en Edge/Chromium aislado antes y después;320/375/430/768/1366/1920px, cerrado/abierto y vacío, sin scroll horizontal. Enter/Espacio/Tab, etiqueta, borde derecho de cabecera, guardado/reload simulado y bloqueo RUNNING comprobados. Capturas y build sólo en TEMP propio externo y retirados al finalizar; no se reemplaza frontend/dist ni el proceso3003. No se crean reportes/datasets permanentes.

Validación final de esta auditoría: backend456/456 entradas del runner (64,09s), frontend55/55 (219,32s), sin fallos ni skips. Incluye69 casos scalping,162 de paridad y cuatro regresiones nuevas de evidencia, más el nuevo test de navegador con seis anchos. Build Vite110 módulos en TEMP externo aprobado; docs:check, sintaxis y git diff --check aprobados. Una primera pasada de frontend detectó la expectativa obsoleta de tres controles legacy; se corrigió el test para comprobar su ausencia local, conservación en policy y el binding de los dos porcentajes. Los checks finales completos son los anteriores. No existe script lint configurado. Ningún benchmark de ejecución o rentabilidad se deriva de los tiempos de tests.

Ejemplos de gates efectivamente medidos: los25 TP iniciales tenían profundidad0,529–1,766 ATR5m y duración90,419–390,861s; esos requisitos sí encontraron setups en esta muestra. ETHFI#21 entró en observación con extensión0,797954 ATR5m y la perdió en0,827508, frente al máximo0,80. No se atribuye a ese episodio un fallo de expansión ATR específico que no quedó separado en el motivo compuesto.

Acoplamientos matemáticos verificados sin cambiar reglas: en BO, stop/ATR=extensión+0,15 al crear señal; mínimo de stop0,35 convierte extensión mínima efectiva en0,20 aunque el campo diga0,15. Con target2R y fees0,12% ida/vuelta, stop debe rondar al menos0,24% para neto1,5 aun sin slippage; con reserva base0,02%, el piso aproximado sube a0,28% (más spread/volatilidad/entrada adversa). La mediana de stop inicial fue0,165257%. Además7 planes iniciales (#6,18,19,25,27,28,32) estaban bajo el mínimo financiero existente0,1%: es un bloqueo downstream deducido de los precios, no un Risk ejecutado. La auditoría no baja ese mínimo ni aumenta distancia artificialmente.

## Corrección focalizada del lifecycle LOCAL_SCALP_V1 — 2026-10-18

Implementación en disco, posterior a d0f19ee. La referencia operativa actual está en las secciones7–13. No cambia Score62/60/62, participación0,50/0,35/0,40, RSI68/32, Risk, fees, reservas, cooldown, tiempos de salida ni posiciones anteriores. Cambia contrato/fingerprint para identificar la semántica nueva. No adopta parámetros en policies guardadas.

Antes, Alpha eliminaba alphaPending por SCALP_GEOMETRY_INVALID, distancia local, recovery/extensión u otros gates variables; opportunity-lifecycle no los reconocía como transitorios y observeDetection terminaba la fila. Retest/confirmación quedaban sin episodio antes del próximo cierre1m. Ahora una tesis local conserva WATCHING/identidad/reloj/niveles originales y sigue recibiendo mercado; sólo entra después de aprobar otra vez todos los gates. Un stop atravesado también puede demostrarse por una vela1m CLOSED observada cuya apertura sea posterior/en la creación: si su wick cruza el stop, no se rescata por recuperación del precio actual. No se atribuyen al episodio wicks de velas que abrieron antes; un período sin observaciones sigue siendo desconocido.

El trigger local exige además **precio observado después del cierre** (`5m.lastUpdated > candle.closeTime`, no futuro y fresco), y guarda esa hora en triggerCrossAt. La hora de evaluación por sí sola no acredita cruce. Una señal que sólo espere confirmación sigue activa, pero no obtiene permiso financiero. Restart/gap exige certificado nuevo por apertura, conserva candidato RSI/TTL y no infiere cruces durante downtime.

Para evitar convertir un rechazo transitorio caro en un loop REST/DB, una admisión rechazada por economics/liquidez/spread/funding/stale espera hasta3s antes de repetir Score/admisión; los ticks siguen invalidando estructura/stop/TTL y observando micro durante esa pausa. No afecta la primera admisión ni el batch local500ms, no renueva el episodio y se descarta en restart junto con el certificado. Risk/safety no se vuelven permisos temporales. Diagnóstico MR opcional tiene dos escrituras simultáneas como máximo, sin await en el detector, además de su deduplicación/cache; no se agrega un pool ni una tabla.

### Comparación de los33 episodios históricos

Lectura READ ONLY por PK1–33, sin modificar filas ni fabricar ticks posteriores. Ventana de detección00:35:48.491–01:27:53.067 UTC; último terminal01:28:12.187 UTC del18oct2026.25 TP,8 BO,0 MR; mediana de vida3,019s. Causas exclusivas17 geometría,14 distancia local,1 recovery/extensión y1 extensión/expansión BO; todos sin confirmación seleccionada. En la columna de seguimiento corregido sólo se reclasifica el fallo observado: no prueba conservación durante todo el TTL.

| Comparación | Terminados por esos fallos observados | Fallo observado que permitiría seguir vigilando | Plan inicial bajo1,5R sólo con fees | Certificados/ejecuciones históricas demostrables |
| --- | ---: | ---: | ---: | --- |
| A: código anterior, target2R | 33 | 0 | 29/33 | 0/0 observados |
| B: lifecycle corregido, niveles originales | 0 por esos códigos aislados | 33/33 condicionados a tesis/TTL | 29/33 | NO DETERMINABLE después del antiguo cierre |
| C: lifecycle y target inicial hasta2,25R acotado | 0 por esos códigos aislados | 33/33 condicionados a tesis/TTL | 21/33 | NO DETERMINABLE |

La comparación económica conserva entrada/stop registrados y estructura previa congelada; C recalcula una propuesta **antes de crear un episodio nuevo**, nunca modifica los episodios existentes. Omite slippage/reserva/funding/depth: es un filtro analítico, no admisión ni replay. A/B superan la cota de fees en IDs3,12,20,33. C lo hace en3,5,9,12,15,17,20,23,26,29,30,33. Son12 planes que todavía pueden fallar todos los controles restantes.21 siguen bajo mínimo incluso antes de slippage. La tabla de8 casos de la auditoría previa incluía reserva: no mide lo mismo que estos12 casos con fees solamente. Un rechazo al precio inicial no demuestra imposibilidad para cualquier precio futuro admisible.

Con sólo fees0,06% por lado, un plan completo2R necesita stop cercano a0,24%;2,25R cercano a0,16%, antes de reservas/entrada adversa. No se transforma el stop técnico para alcanzar esa distancia. El límite3 ATR5m no pronostica que se recorrerá en5–30min. Rentabilidad, frecuencia y duraciones del código corregido: **NO DEMOSTRADAS**.

### Evidencia causal independiente

`node backend/test-support/lifecycle-comparison.cjs` carga en memoria Alpha/scalping/micro/lifecycle de d0f19ee para A y código actual para B/C. Usa cuatro mercados sintéticos TP/BO LONG/SHORT, mismo tropiezo de precio a+3s y cierre/trigger posteriores a+65/+66s. No consulta DB, mercado ni credenciales; requiere ese commit local como referencia.

| Escenario sintético | Episodios que sobreviven | Confirmados | Pasa cálculos estrategia/Risk/economics PAPER | LIVE con mismos inputs sintéticos |
| --- | ---: | ---: | ---: | ---: |
| A anterior2R | 0/4 | 0/4 | 0/4 | 0/4 |
| B lifecycle2R | 4/4 | 4/4 | 2/4 | 2/4 |
| C lifecycle2,25R estructural | 4/4 | 4/4 | 4/4 | 4/4 |

Es diagnóstico causal sintético, no backtest ni prueba de ejecución completa: excluye ownership/conciliación reales, transporte, libro/fills reales y PnL. Las regresiones de despacho simulado y paridad se ejecutan por separado. No se usa esta pequeña muestra para calibrar Score, volumen o rentabilidad.

### Mean Reversion y delimitación LIVE

Event50 acredita armado KAVA SHORT01:25:58 UTC, RSI68,32, precio0,07025, rango0,06998–0,07027 y midpoint0,070125. Puede armar y perderse por validación en la misma llamada sin que el observador anterior vea candidato previo: faltó diagnóstico del gate. Los snapshots amplios guardaron features vacías y no reconstruyen ATR/participación/stop de ese instante. No se afirma un motivo terminal exacto ausente. A ese precio, target0,177936% menos fees0,119893% deja0,058043%; aun con el mínimo financiero0,1% de stop, neto máximo≈0,580427R: no era ejecutable económicamente en ese instante. Event61 HYPE01:41:24 está fuera del primer corte33 y tampoco basta para reconstruir todo su setup. El nuevo diagnóstico deja estado/precios/requisitos del punto de salida; no cambia RSI ni calidad.

Consulta02:37:39.343 UTC: FinancialAccount2 LIVE:USDT, initialEquity296,45, startedAt=NULL; no existe cuenta LIVE:USDT:STAGE:* ni evidencia de nueva etapa en las filas observadas. ENGINE_RUNNING Event13 a00:33:37 UTC acredita inicio operativo, **no** acción de crear etapa. NULL es admisible para la cuenta base; impide certificar una nueva delimitación estadística explícita. El mecanismo existente startCapitalBase crea STAGE:generation y startedAt no nulo, preservando ledger/safety. No se lo ejecutó ni se reseteó nada. Antes de otra etapa LIVE se requiere autorización, STOP de entradas, Binance FLAT/intents resueltos, conciliación financiera y adopción explícita; no reiniciar pérdidas, locks ni drawdown. PAPER y LIVE conservan su separación y se debe revisar la cohorte antes de comparar políticas.

### Validación y límites de despliegue

Backend completo510/510 entradas del runner, cero fallos, sin skips (60,15s); incluye grupos aislados. Subconjunto dirigido285/285:54 lifecycle,69 scalping y162 paridad. Se agregan cinco abortos durante TLS: geometría, stop, TTL, certificado stale y Risk cambiado; ZERO POST, intent NOT_SENT y exposición cero. Se conservan parciales/BE/trailing/time stops/snapshots/recovery/accounting/idempotencia/SQL MAX sin nuevo sort JSON. Los fixtures de micro historia se corrigieron para representar precios coherentes con stops LONG/SHORT; un cruce real sigue invalidando.

Frontend55/55 (201,57s), sin cambios productivos en frontend. Build Vite110 módulos en TEMP externo, retirado; hash de frontend/dist idéntico antes/después. Sintaxis JS/CJS, docs:check y git diff --check aprobados. No hay script lint configurado. Comandos: npm --prefix backend test; npm --prefix frontend test; node --test backend/test/scalp-lifecycle.test.js backend/test/scalping.test.js backend/test/parity.test.js; node backend/test-support/lifecycle-comparison.cjs; Vite build con outDir TEMP externo; node --check de archivos modificados; npm run docs:check; git diff --check.

Todo quedó en disco. Se conservó PID17068 en3003, iniciado02:32:14.158 UTC y sin modo watch; no se reinició/interrumpió, no se llamó API de mantenimiento/preflight, no hubo Binance real, escrituras productivas, policy guardada, migraciones, cambios contables, commit ni push. No se crearon reportes permanentes ni se editaron pantallas. **APTO PARA PRUEBA PAPER aislada**, sin autorización de despliegue LIVE ni evidencia de rentabilidad.


## Unificación de la configuración operativa — 2026-10-18

La separación entre estrategia anterior y LOCAL_SCALP_V1 fue una implementación incorrecta de compatibilidad: el marcador seleccionaba dos autoridades de régimen, Alpha, Score, microconfirmación, sizing y economics. Se retiraron esos despachadores; sólo queda la autoridad local actual, con tres estrategias. El identificador LOCAL_SCALP_V1 permanece interno para auditoría; operatingStrategyContract=SINGLE_LOCAL_SCALP_FROZEN_THESIS_V3 identifica esta semántica en fingerprints y cohortes. No es una versión elegible por el usuario.

El botón retirado Preparar configuración scalping copiaba al borrador cuatro campos de factoryPolicy: strategyModel, strategyPolicies, marginReservePct y positionMarginTargetPct. No guardaba por sí mismo. La etiqueta Intradía anterior aparecía cuando faltaba el marcador en el borrador. El problema no era sólo visual: el backend tenía reglas antiguas alcanzables con ese mismo estado. Hoy la pantalla siempre muestra configuración vigente y margen, con aviso explícito si todavía es propuesta; Guardar solicita confirmación adicional sólo cuando hace falta actualizar. Su diseño de acordeones no cambió.

Una lectura SQL acotada en transacción READ ONLY, corte2026-10-18T03:25:18.270Z, encontró Configuration1 LIVE/STOPPED revisión2, Agresivo, allocatedCapital0, sin strategyModel ni porcentajes de margen. Guardaba mínimos54/53/53 y salidas3h/8h,2h/4h,2h/6h. Esto acredita una policy persistida anterior en ese corte, **no** el estado en memoria ni capital Binance actual. El listener3003 conservó PID8708. No se llamó a preflight, no se modificó esa policy y no se desplegó el código.

Cambios principales:

| Área | Archivos y responsabilidad |
| --- | --- |
| Autoridad estratégica | services/scalping.js, regime.js, selector.js, strategies.js, alpha.js, scoring.js: detección y calidad actuales sin fallback operativo |
| Entradas y economics | services/micro-entry.js, engine.js, execution.js, portfolio.js, live-fees.js, binance.js: certificado/episodio vigente, rechazo de policy obsoleta, sizing y plan completo actuales |
| Configuración | services/policy.js, policy-validation.js, policy-context.js, strategy-policy-update.js y server.js: fábrica única, campos actuales, borrador puro, actualización explícita STOPPED y selección de entorno sin conversión |
| Historia/cohorte | services/historical-policy.js, algorithm-contract.js, learning.js: compatibilidad post-fill aislada y filtro escalar de contrato sin filtrar contabilidad |
| Frontend | settings.jsx, settings-schema.js, style.css y tests: sin botón/selector; margen siempre visible, cambios pendientes y confirmación |
| Tests | single-strategy-configuration.test.js, fixtures de entradas actuales y historical-position-snapshot.cjs de datos históricos; actualización de suites estratégicas, financieras, paridad y recovery |

Los parámetros de calidad y económicos del scalping vigente no se relajaron: Score62/60/62, participación0,50/0,35/0,40, RSI68/32, TTL8min, tesis congelada y RR bruto/neto mínimo1,5. TP/BO conservan target máximo2,25R condicionado por estructura previa y3ATR5m. Se conserva el lifecycle que distingue tesis inválida de admisión transitoria. No se modificó ExitManager, los presets de Risk, ledger, accounting ni la seguridad nativa de órdenes. La gestión histórica lee el snapshot original, sin merge con defaults nuevos.

Validación de esta unificación: npm --prefix backend test **534/534 entradas del runner**, frontend **55/55**, sin fallos ni skips. Dentro de la cobertura: **29** casos dedicados a configuración única/actualización; **157** casos de paridad/admisión PAPER/LIVE del dominio correspondiente. Se retiraron fixtures de nuevas entradas que exigían el algoritmo eliminado; no se presentan como prueba de equivalencia. Las regresiones históricas de gestión/contabilidad/recovery permanecen, con snapshots de datos separados de la fábrica vigente. Transportes y DB fueron simulados; no se probó una actualización productiva.

Navegador real con configuración actual y obsoleta:320/375/430/768/1366/1920px, interacción de inputs/acordeones, teclado, validación, confirmación, guardado simulado/relectura y bloqueo RUNNING. Inspección visual de capturas320/375/430/1366/1920px. Build Vite110 módulos en TEMP externo, sin reemplazar frontend/dist; SHA256 del árbol servido conservado:40c00aa61fc13830e6dd9c247953c741702a72694603704e0a87b670a47a7428. docs:check, comprobación de sintaxis y git diff --check aprobados. No existe script lint configurado. Artefactos de investigación externos se eliminan al finalizar.

Despliegue pendiente de autorización: STOP coordinado para nuevas entradas (no cierra posiciones); resolver o esperar cierres según decisión expresa; verificar conciliación/protecciones e intents; desplegar controladamente; actualizar Estrategias mediante Guardar y confirmación con STOPPED/revisión vigente; verificar fingerprint, Risk/capital y cohorte neutral hasta muestra suficiente. Una nueva etapa LIVE, si se decide, requiere su autorización y precondiciones financieras separadas, sin resetear pérdidas, locks o drawdown. Esta tarea no ejecutó ninguno de esos pasos operativos ni creó una medición.

Resultado funcional: preparado para validación PAPER tras despliegue autorizado y actualización explícita si corresponde. Rentabilidad y frecuencia futura no demostradas por estos tests.
