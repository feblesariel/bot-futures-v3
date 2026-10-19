# Trading Bot V3

Bot exclusivo de Binance USD-M Futures con Trend Pullback, Mean Reversion y Breakout. La configuración vigente es intradía activa y experimental, identificada internamente como **DYNAMIC_INTRADAY_V1**: contexto 1h/4h, estructura 15m/5m y trigger 1m. El horizonte orientativo de 15–90 min no predice duración ni rentabilidad. Una instalación nueva comienza PAPER/STOPPED sin capital autorizado.

Existe una sola configuración operativa vigente y tres estrategias. factoryPolicy crea esa configuración; mergePolicy no convierte una policy obsoleta ni habilita reglas anteriores. strategyModel y el contrato de algoritmo son identificadores internos de auditoría y cohorte, de sólo lectura. Actualizar archivos no actualiza la policy productiva. Posiciones anteriores conservan íntegro su policySnapshot; campos en horas se interpretan cuando faltan minutos.

Configuración → Estrategias muestra siempre los parámetros actuales y Gestión del margen. No hay selector de versiones, botón de preparación ni preset operativo anterior. Una policy obsoleta muestra una propuesta **sin guardar**, con aviso de actualización pendiente. Sólo Guardar cambios y confirmar explícitamente puede persistirla, con motor STOPPED y sin transiciones concurrentes. No modifica Risk, capital ni snapshots.

### Configuración única y actualización controlada

Una instalación nueva queda PAPER/STOPPED con la configuración actual, sin capital autorizado. Una base existente sin marcador interno o campos estratégicos requeridos conserva su policy original: START, detección y admisión de nuevas entradas rechazan con STRATEGY_POLICY_UPDATE_REQUIRED. PLAY y restart no convierten policies. La gestión de posiciones existentes sigue utilizando sus snapshots originales; la comprobación de entradas no impide ExitManager.

La consulta de configuración entrega strategyConfiguration.ready/updateRequired y values, un borrador puro de los parámetros vigentes; no los guarda. Los valores explícitos de una configuración actual se conservan; para una obsoleta se proponen los defaults estratégicos actuales y se conserva enabled. Los campos retirados no se vuelven controles operativos. Los porcentajes de margen explícitos se conservan; los ausentes se proponen20/30.

La actualización autorizada utiliza el PUT /api/config existente con updateStrategies:true, confirmation:"UPDATE STRATEGIES", mode, revision y policy limitada a strategyPolicies, marginReservePct y positionMarginTargetPct. Se verifica STOPPED bajo bloqueo transaccional de Configuration, revisión/modo, ownership, ausencia de trabajo concurrente, intents ambiguos y posiciones en transición. Protecciones SL/TP vigentes y posiciones OPEN_PROTECTED no se modifican ni impiden por sí solas guardar. El guard local y una segunda comprobación antes de completar la transacción evitan competir con gestión en curso. Ante error se revierte la transacción.

Se incrementa revisión y fingerprint y se registra STRATEGY_CONFIGURATION_UPDATED. Se invalidan oportunidades de entrada y caché de Learning conservando cooldowns; **no** se tocan FinancialAccounts, RiskStates, balances, posiciones, órdenes, credenciales, pérdidas, locks ni límites. El entorno no seleccionado conserva su configuración y requiere su propia actualización explícita si es obsoleta. Seleccionar un entorno existente STOPPED restaura íntegra su policy, sin convertirla: una vista estratégica actual se usa sólo para validar las condiciones financieras de esa selección. Sus nuevas entradas siguen bloqueadas hasta la actualización. Un entorno sin configuración guardada recibe la única configuración de fábrica, sin autorizar capital LIVE. Una nueva etapa estadística es una acción separada, no parte de Guardar estrategias.

La compatibilidad histórica se limita a snapshots/gestión y registros de auditoría: ExitManager conserva horas, parciales, BE, trailing y niveles antiguos cuando esos son sus parámetros de entrada; historical-policy sólo evita aplicar una regla de margen nueva a validación post-fill de exposición ya persistida. No proporciona detección ni sizing de nuevas entradas alternativos.

## Guía de lectura

- Arquitectura y arranque: Inicio rápido y secciones 1–2.
- Universo, Watch y datos: secciones 3–4.
- Estrategias y admisión: secciones 5–13; parámetros completos en la sección 28.
- Riesgo, sizing, margen y ejecución: secciones 14–20.
- Contabilidad, recuperación y Learning: secciones 21–23.
- Telemetría, esquema, diagnóstico y seguridad: mapa técnico y secciones 26–27.
- Mantenimiento y despliegue: secciones 29–30.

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

Execution liquidity: inmediatamente antes de una nueva entrada PAPER o LIVE se consulta un único order book de 20 niveles. Exige libro fresco y ordenado, spread dentro del mismo límite y orden ≤ 10% de la cantidad visible dentro de un deslizamiento adverso máximo de 0,12% (o el spread máximo configurado si es menor). La capacidad usa simultáneamente el límite desde el mejor precio y el peor precio permitido desde la referencia. Comprueba también el VWAP estimado y revalida la oportunidad después de la consulta. Este preflight estima ejecución; el libro puede cambiar antes del fill. No se consulta profundidad de todos los mercados ni se modifica gestión de posiciones abiertas.

Cuando el tamaño solicitado supera esa capacidad, el preflight puede proponer una cantidad menor usando **el mismo libro**. `PortfolioRiskEngine.plan` es la autoridad común para aplicar ese techo, cuantizar hacia abajo y volver a comprobar presupuestos, margen, leverage/brackets, liquidación y filtros. `prepareAdmissionPlan` reserva costos y vuelve a comprobar el riesgo. Se mantienen R:R bruto/neto≥1,5 y el mínimo residual del50% del riesgo solicitado: una reducción excesiva sigue rechazándose. No se mueven SL/TP, no se aumenta riesgo y no se agrega REST por tick. La admisión final sólo puede conservar o reducir esa cantidad y exige la prueba de profundidad todavía fresca; no reutiliza un libro vencido ni aumenta la cantidad contra su VWAP.

`DEPTH_SIZING` conserva escalares de cantidad solicitada, capacidad máxima, profundidad visible, cantidad candidata/final y causa. Se deduplica por resultado/episodio antes de SQL mediante un WeakMap ligado a la Opportunity activa, y también en el lifecycle: hasta8 diagnósticos más una aprobación. Un fallo de persistencia permite reintentar esa evidencia. No almacena el libro completo ni crea tablas. Los snapshots de posición conservan el plan y la prueba final. El identificador interno `algorithmContract.depthSizingModel=PUBLIC_DEPTH_CAPPED_QUANTITY_V1` modifica fingerprint/cohorte; no agrega un modelo seleccionable ni modifica policies almacenadas durante esta tarea.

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

En DYNAMIC_INTRADAY_V1, claridad/proximidad usan autoridad local. Hasta dos candidatos excepcionales nuevos pueden anteponerse a residentes: compresión≤0,90, expansiónATR≥1,20, pace≥1,50, BO elegible y prioridad≥corte+4. Sólo durante el scan existente; no detecta fuera de Watch entre scans ni agrega REST/WS. Conserva Top100/Watch25/residencia/cobertura RANGE y owners. WATCHLIST_CHANGED registra promociones y lag desde última observación, **no desde aparición desconocida del setup**. SCAN_COMPLETED resume candidatos excepcionales no promovidos sin atribuir ganancias perdidas. La latencia de descubrimiento de hasta un ciclo de3min permanece pendiente de medición.

## 4. Market data y timeframes

| Timeframe | Uso | ¿Debe estar cerrado? | Antigüedad máxima de actualización |
| --- | --- | --- | --- |
| 1m | Certificado de aceptación, reclaim, continuación o reversión | Sí; cierres observados posteriores al milestone causal | Stream actual ≤60s; cierre/recepción ≤90s |
| 5m | Estructura de12 cierres, RSI/ATR/momentum/volumen y precio actual | Estructura cerrada; precio/ATR/ROC actual pueden ser intrabar | 60 segundos por defecto |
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

Una autoridad en scalping.classify/context alimenta scanner, selector, Alpha y admisión. El nombre del archivo no representa un modelo seleccionable. Sólo se utilizan ventanas conocidas; la estructura local usa **12 cierres5m consecutivos**.

| Responsabilidad | Regla vigente |
| --- | --- |
| Contexto4h | Veto fuerte con EMA20/50 opuestas, slope contrario≥0,25%, separación≥0,40 ATR4h y eficiencia≥0,35 |
| Contexto1h | Veta slope contrario>0,25% con eficiencia≥0,40. Sesgo favorable: EMA20/50 a favor, slope≥0,02% y eficiencia≥0,20 |
| Dirección5m | EMA20/50 a favor, slope≥0,04%, separación≥0,15ATR5m. Eficiencia≥0,30 con macro neutral; puede ser≥0,22 con sesgo1h favorable |
| Coherencia15m | Slope firmado≥−0,08%; el contexto mayor no rescata una estructura local inválida |
| Expansión operativa | Ruptura real del rango previo, ROC y participación a favor; sus controles específicos se revalidan |
| RANGE principal | Eficiencia5m≤0,30 y15m≤0,40, abs(slope15m)<0,25%, sin expansión1h/4h peligrosa ni expansiónATR5m>1,50 |

rangeContext puede acreditar un rango corroborado aunque su tramo local tenga dirección: al menos2 contactos por borde entre12 cierres5m (tolerancia0,20ATR), eficiencia15m≤0,30, abs(slope15m)<0,15%, eficiencia1h<0,35 y abs(slope1h)<0,20%, expansiónATR5m≤1,25, contexto completo y sin oposición4h fuerte ni HIGH_VOLATILITY. El régimen principal no se reclasifica para cumplir un cupo. Ese certificado único sólo permite evaluar MR; no autoriza entradas.

Eficiencia=desplazamiento neto/recorrido absoluto. Slope compara EMA20 contra cuatro velas atrás, expresado en porcentaje. HL/LH compara últimos3 cierres5m con los3 anteriores. Compresión=amplitud media de últimos3 cierres/9 anteriores. Son heurísticas, no probabilidades.

HIGH_VOLATILITY: percentil ATR1h/5m≥85 (relativo salvo useRelativeAtr=false), o ATR/precio≥5%. TP/BO pueden evaluarse con todos sus gates. MR queda bloqueada. Datos incompletos nunca acreditan un rango.

## 6. Selector de estrategias

Existe una configuración editable y tres estrategias. Los identificadores internos de contrato/fingerprint no son opciones del producto.

| Evidencia | Estrategias habilitables |
| --- | --- |
| Tendencia/expansión compatible | TP/BO, según sus setups |
| RANGE principal válido | MR |
| Tramo direccional/UNCERTAIN con rangeContext válido | MR puede evaluar rechazo del extremo, conservando la etiqueta contextual original |
| HIGH_VOLATILITY | TP/BO direccionales; MR bloqueada |
| Oposición fuerte o información insuficiente | No admite la estrategia incompatible |

MR usa la misma función meanReversionEligible en selector, checks y gate final. La Opportunity MR se etiqueta RANGE y conserva el régimen contextual en localSetup.contextRegime. No hay otro clasificador dentro de Alpha. Top100, Watch25, residencia10min, hasta4 espacios RANGE genuinos y hasta2 promociones excepcionales se conservan. No se amplían streams ni REST.

## 7. Mean Reversion

Rango congelado elegido por estructura, antes de evaluar RSI o rentabilidad: usa ocho cierres15m consecutivos (120min) cuando acreditan eficiencia≤0,40 y al menos dos contactos en cada borde, con tolerancia0,20ATR15m. En ausencia de esa corroboración utiliza los 12 cierres5m (60min) existentes. No prueba ambos targets para elegir el más rentable. Mantiene coherencia15m/1h, Score57 y participación mínima0,20. El certificado rangeContext permite observar extremos durante un tramo local direccional si el rango mayor está corroborado; nunca contra expansión peligrosa.

RSI14 de5m observa un cruce nuevo a≤35 LONG/≥65 SHORT de fábrica, con reset previo. Policies explícitas con32/68 conservan esos valores hasta una adopción autorizada. Puede observar el cruce antes de coincidir RANGE y extremo del precio, pero sólo arma cuando ambos son válidos y RSI sigue en esa zona. El reloj de10min comienza en el cruce observado, no en esa coincidencia posterior; salir de la zona descarta la espera. Inicio/restart no compra una sobreventa preexistente. Opportunity sigue teniendo TTL8min desde detección. RSI dinámico74/80 SHORT y26/20 LONG, trails5/7/9, sigue descriptivo y no sustituye la reversión de precio.

Arming en extremo: posición del precio>0 y≤0,35 LONG, o<1 y≥0,65 SHORT. La entrada requiere reversión1m CLOSED de calidad y cruce posterior, con precio actual dentro del rango congelado. Un RSI extremo aislado no basta.

Stop detrás del borde real del rango congelado±0,20ATR5m. El midpoint real es la referencia máxima; un soporte/resistencia significativo conocido anterior limita el TP, nunca lo aleja ni modifica el midpoint guardado. El objetivo elegido se congela al crear el episodio. Si ese recorrido no paga costos, no se rescata con otro rango ni target. Un extremo posterior que atraviesa el anchor invalida la tesis. El simple desplazamiento de la ventana de cierres no cambia la identidad ni el midpoint; salir del rango original invalida el candidato. Distancia0,35–2ATR5m y recorrido≤5ATR5m son controles de admisión, no ajustes del stop. Se mantiene además el mínimo financiero0,1% y RR bruto/neto≥1,5.

No está demostrado que estos umbrales produzcan una frecuencia suficiente. Los casos sintéticos acreditan detección y admisión LONG/SHORT, incluido rangeContext y sus vetos; la frecuencia y rentabilidad requieren medición prospectiva.

## 8. Trend Pullback

Secuencia: dirección operativa compatible con contexto1h/4h → impulso previo≥**1,10ATR5m** → corrección observada≥**0,40ATR5m** → recuperación posterior tras≥**60s** → estructura local verificable → CLOSED1m de calidad → cruce posterior actual.

La recuperación se acredita por recross observado de EMA20 5m o reclaim1m realmente cerrado posterior a la corrección, con estructura favorable verificable. No vuelve a exigir simultáneamente EMA/ROC ni un límite adicional de1ATR respecto de EMA durante la admisión: esa evidencia no reemplaza estructura, contexto, stop ni ventana económica. ROC direccional modifica calidad, sin premiar momentum contrario por su valor absoluto. Impulso y corrección acreditados conservan su evidencia original. Vigencia8min desde recovery observado, sin renovar TTL. Participación mínima0,25 y Score58. No se reconstruyen ticks no observados.

Estructura favorable: HL sin LH LONG/LH sin HL SHORT en cierres5m; alternativamente dos grupos de3 cierres1m con extremos favorables, o dos cierres1m consecutivos post-corrección donde el segundo mejora el extremo y cierra más allá del high/low anterior (reclaim). Una estructura original acreditada puede conservarse ante ambigüedad posterior si la tesis sigue vigente; estructura exclusivamente contraria, oposición fuerte y stop atravesado invalidan. Un contexto local temporalmente neutral suspende admisión sin ejecutar ni renovar niveles/relojes.

Stop técnico: extremo de corrección observado y, si corresponde por posición/distancia, soporte/resistencia cerrado5m conocido, con buffer0,20ATR5m. No se elige ni se mueve para pagar fees. Distancia admisible0,35–2ATR5m; se diagnostica además el piso financiero0,1% sin desplazar el nivel.

Target congelado: máximo nominal**2,40R**, acotado por proyección del impulso previo desde el extremo observado, referencia15m conocida más cercana cuando está por delante y recorrido máximo**5ATR5m**. La proyección es una hipótesis de continuación, no garantía de romper cada extremo intermedio ni alcanzar beneficio en minutos. Referencias cortas/fees pueden volver inviable el trade: entonces no se ejecuta. No cambia TP durante el episodio.

El primer soporte/resistencia significativo confirmado5m/15m limita además ese target. La recuperación debe seguir siendo coherente con el extremo original: precio observado posterior al setup o una vela1m íntegramente posterior no pueden atravesarlo por más del buffer original `localStopBufferAtr × ATR5m de origen`. No utiliza el anchor más amplio del SL para rescatar una recuperación perdida. `PULLBACK_RECOVERY_INVALIDATED` termina la tesis; una cotización stale/futura no acredita esa invalidación. El intervalo de entrada incluye la misma frontera para el fill estimado. No modifica SL, TP, identidad ni TTL, y no añade otra secuencia de confirmación. Esta comprobación sólo afecta entradas, nunca reglas de posiciones abiertas.

Una corrección inferior a 60 s y una vela casi doji no cumplen el setup vigente. No se codifican símbolos ni se permite que Score o R:R rescaten contexto/estructura/certificado inválidos.

## 9. Breakout

Rango de **12 cierres5m (60min)** y referencias15m previas. Compresión máxima**1,05**, extensión**0,15–1,10ATR5m** y participación mínima**0,30** son condiciones operativas. ExpansiónATR/referencia**1,00** y ROC aportan calidad/contexto; no se exige de nuevo un cociente ATR14 que puede retrasarse respecto de una ruptura ya observada. Se mantiene dirección compatible, nivel realmente roto y aceptación causal. Referencia de calidad de volumen0,80 permanece separada del piso operativo. Score58.

Dos caminos alternativos: acceptance de ruptura o retest/reclaim. Ambos requieren CLOSED1m direccional de calidad y precio actual estrictamente más allá de su cierre aceptado, observado después del cierre. No exigen romper además la mecha de esa vela. Una amplitud5m conocida>2ATR hace obligatorio el retest sticky dentro del mismo episodio; no inventa una entrada al cierre anterior.

Stop detrás del mínimo LONG/máximo SHORT de las **tres últimas velas5m cerradas de la compresión**, con buffer0,20ATR5m. Es una invalidación estructural observada; no se utiliza el borde roto más un buffer diminuto como sustituto ni se busca otro stop para aprobar economics. `breakoutEvidence.stopAnchor/stopSource` acredita ese extremo; `localSetup.breakoutLevel` conserva por separado el nivel roto. Target congelado=mínimo recorrido válido entre**2,40R**, proyección de amplitud del rango **desde el nivel roto**, referencia15m conocida por delante y**5ATR5m**. El nuevo anchor no desplaza la proyección estructural. Distancia stop0,35–2ATR5m; si la compresión exige más, no se admite. Economics insuficiente bloquea admisión.

La compresión y los bordes se acreditan al formar la tesis. La misma autoridad contextual y la calidad del setup utilizan el nivel/compresión originales para su admisión posterior, sin exigir romper un rango móvil nuevo. Participación, extensión, macro y precio siguen siendo actuales; una dirección principal explícitamente opuesta no se reemplaza. Que la ventana móvil incorpore otro cierre no reemplaza automáticamente la estructura congelada. Nivel/identidad originales, stop, target y TTL no se reanclan; stop atravesado, cambio real de identidad, oposición fuerte, target ya alcanzado o TTL vencido siguen invalidando. Extensión, participación y economics se revalidan en cada admisión: conservar WATCHING no autoriza perseguir precio.

### Primer nivel significativo y recorrido del TP

[structural-references.js](backend/src/services/structural-references.js) usa como máximo60 velas ya cerradas por5m/15m. Un giro tiene dos velas a la izquierda y dos a la derecha; una sola posterior basta únicamente si su cierre ya acredita rechazo de≥1ATR. Es significativo con excursión mínima≥1ATR a ambos lados, o dos giros de≥0,5ATR en una zona de0,20ATR, separados por al menos tres velas. Un giro menor aislado no bloquea. Un cierre posterior que acepta el otro lado por>0,20ATR retira esa referencia. Usa el ATR conocido al evaluar; no son probabilidades calibradas ni identificación de liquidez garantizada.

Conserva hasta8 referencias por timeframe, con precio, lado, `knownAt`, timeframe, tests y prominencia. El constructor toma la primera por delante del precio y limita el TP de las tres estrategias, sin buscar otro stop ni aumentar objetivos. `localSetup.structuralObjective` acredita el objetivo previo, nivel y límite aplicado. Una referencia significativa nueva anterior al TP congelado —fuera de su propia zona de ruido— produce `STRUCTURAL_TARGET_OBSTRUCTED`: conserva WATCHING, sin retarget, hasta que desaparezca el obstáculo por aceptación cerrada o termine el episodio por sus reglas originales. Una cotización posterior al nivel no requiere otra confirmación adicional: siguen aplicándose el certificado y todos los gates finales existentes. Nuevos niveles detrás de la entrada no son obstáculos por delante.

El ATR, los umbrales de significancia y la proximidad son criterios técnicos experimentales, no una estimación validada de rechazo. Pueden excluir continuaciones que luego rompan el nivel. Si la referencia próxima vuelve inviable la geometría o el neto, rechazar es preferible a proyectar un TP a través de ella sin evidencia. El cálculo reutiliza velas en memoria: sin consultas, tablas, escrituras o polling nuevos.

## 10. Opportunity / episodio

Una **Opportunity representa una tesis de trading**, separada de sus evaluaciones. Ejemplo: **NIGHTUSDT → Trend Pullback → LONG** en una misma tendencia y corrección observadas.

### Ventana única de precio admisible

[entry-window.js](backend/src/services/entry-window.js), contrato interno `STRUCTURAL_COST_ENTRY_WINDOW_V2`, intersecta restricciones sobre el precio de fill con SL/TP técnicos congelados: distancia0,35–2ATR5m y0,1–15%, recorrido máximo5ATR5m, R bruto/neto mínimo de policy (nunca menor a1,5), fees conservadoras, reserva de slippage de salida y proyección adversa de entrada. Añade extensión original BO o posición en rango MR; TP acredita recuperación en su autoridad de setup, sin otro intervalo EMA independiente. Comparte con `live-fees.economicViability` los coeficientes de beneficios/costos del plan completo, incluidos parciales cuando estén habilitados; no calcula sólo el TP final.

Es una solución escalar de restricciones lineales, sin búsqueda de stops, targets o cantidades, sin REST/SQL y sin nuevas tablas. Expone intervalo de fill y de referencia, estado y bloqueadores compactos. `PRICE_FEASIBLE` significa sólo precio admisible: **`admission=false` siempre**. Faltan certificado causal, calidad/Score, datos frescos, profundidad ejecutable, cantidad/filtros, Risk, ownership y protección. Funding futuro sigue desconocido; el proxy no demuestra la liquidez futura del TP.

Detector y Alpha usan la misma autoridad antes de publicar una Opportunity. `INCOMPLETE` no presume costos cero. `NO_FEASIBLE_ENTRY` significa que ningún precio satisface las restricciones con esos niveles y los datos actuales: no se publica un plan vacío. Candidatos RSI y trazas mantienen sus relojes; una observación posterior puede volver a evaluar el setup. Esto no garantiza que el intervalo vaya a ser alcanzado. `WAITING_PRICE` con intervalo no vacío permite vigilancia aunque el precio actual no sea admisible, incluso si su R bruto actual es≤1: el constructor no añade un segundo mínimo de R para crear el objeto. Ninguna de esas condiciones autoriza ejecutar.

Para una Opportunity ya creada, Alpha reutiliza el plan original. Lifecycle interpreta sus bloqueadores comunes como transitorios mientras siga la tesis; un intervalo que se vacía por ATR/costos no renueva identidad, SL, TP ni TTL. El cálculo se repite en admisión con el precio esperado de la evaluación completa y la fee disponible; un precio final fuera de ventana deja rechazo antes de exposición. El spread/volumen se actualizan desde las observaciones de mercado existentes, sin consultas nuevas. Recovery conserva los escalares de costos disponibles, vuelve a exigir datos actuales y descarta el certificado anterior; ausencia de datos nunca equivale a costos cero. La ventana temporal conserva milestone causal, estructura conocida, rearm/retest y TTL, y `micro-entry` mantiene la comprobación real de CLOSED y cruce posterior.

Su identidad distingue entorno, stablecoin, contrato, estrategia y dirección. Su estructura distingue tendencia/retroceso en Pullback, candidato RSI en Mean Reversion y nivel/contexto en Breakout.

En el mismo episodio **no crea nuevas filas aunque cambien UUID de señal o cycleId**. Puede perder confirmación, rearmarse, cambiar score y revalidarse conservando la fila. Mantiene detección, ciclo y vencimiento originales: rearmar no concede otros ocho minutos.

En Breakout la estructura canónica es **régimen + dirección + nivel roto + límites del rango vigente (12×5m); las identidades20×15m sólo se interpretan como registros históricos**, normalizados al tick del contrato. El timestamp de inicialización al reiniciar Node, UUID, cycleId y Score no crean estructura nueva. Regresar al nivel puede formar parte del retest; no equivale por sí solo a reset. La clave determinista y el índice único conservan una sola Opportunity por episodio.

**Una observación no es una Opportunity nueva.** Cooldown sigue siendo un control de admisión: puede dejar un único resultado terminal de una tesis real, pero siguientes observaciones del mismo episodio no generan filas ni rechazos repetidos. Una fila terminal nunca revive; un episodio estructuralmente nuevo crea otra fila y su propio TTL.

| Estado activo | Significado |
| --- | --- |
| DETECTED | Setup observado o confirmación reiniciada |
| WATCHING | Seguimiento local desde persistencia; puede esperar micro, precio o economics, sin permiso de entrada |
| READY | Riesgo/sizing aprobados para avanzar a ejecución |

Termina por ejecución, expiración real, invalidación estructural, contexto incompatible o reset real de estrategia. Rechazos definitivos de admisión/riesgo también pueden dejar resultado terminal. Una fila terminal no se reactiva ni se duplica por el mismo setup: **sólo un episodio nuevo permite otra Opportunity**.

Una ejecución en vuelo conserva ownership del episodio; una observación tardía no reemplaza su señal ni borra el vínculo con la posición.

La configuración vigente separa **tesis vigente** de **admisión aprobada**. Variaciones de RR, distancia al stop/EMA, participación, expansión/extensión, extremo del rango, datos incompletos/stale o certificado faltante/caducado suspenden admisión. También economics, spread/funding y liquidez rechazados antes del handoff pueden conservar WATCHING. Todos vuelven a validarse antes de ejecutar. El rechazo de una evaluación no autoriza ENTRY ni implica que otra evaluación vaya a aprobar.

Son definitivos: stop original atravesado, objetivo ya alcanzado antes de entrar, ruptura del rango original/cambio real de identidad o dirección, pérdida de estructura o impulso, oposición macro fuerte, vencimiento de recovery/candidato y TTL original de8min. Risk/safety conservan sus bloqueos y rechazos. Un episodio caducado no se recrea en el mismo tick con otros8min. Persistencia conserva SL, invalidación, TP, detección y TTL originales; no reactiva filas terminales. Profundidad ya observada de Pullback usa su ATR de origen, sin convertir una corrección probada en otra distinta por variar ATR.

El piso financiero de stop0,1% se diagnostica antes de preparar ENTRY: no se altera la invalidación técnica. `earlyEconomics` permanece como diagnóstico de fees del plan ponderado, sin sizing, REST ni SQL; **ya no decide la viabilidad por separado**. La ventana común incorpora además slippage de entrada y reserva de salida y determina si existe un precio posible o si debe esperar. No es una aprobación ni expectativa; faltan funding conocido, profundidad y Risk. `ADMISSION_DEFERRED` y `CONFIRMATION_RESET` se deduplican y limitan a16 evidencias por tipo/instancia; los eventos terminales no se recortan. Los snapshots actuales siguen usando la persistencia existente: no se agrega escritura por tick.

Antes de crear Opportunity, Mean Reversion expone `strategyState`: estado/reset RSI, rango/posición, candidato y reloj originales, precios del plan, RR y diagnóstico de costos cuando existen. `MR_CANDIDATE_DIAGNOSTIC` guarda hasta4 cambios por candidato o ventana5m sin candidato, cache de100 símbolos, sin consultas nuevas. Fallar esta observación opcional no autoriza ni interrumpe una entrada. Este diagnóstico no modifica los umbrales RSI, Score ni participación.

## 11. Confirmación

Una vela1m realmente **CLOSED**, observada por stream, con cierre/recepción no futuros y precio actual fresco estrictamente más allá de su cierre aceptado después de ese cierre, es obligatoria para las tres estrategias. `triggerBasis=CLOSED_ACCEPTANCE_PRICE` identifica esa semántica; no es un fill al precio histórico de cierre. Certificados históricos con base high/low conservan su interpretación hasta rearmarse. REST/OHLC históricos no fabrican certificados ni cruces durante downtime.

Validez común de fábrica: cuerpo/rango≥**0,25**, ubicación direccional del cierre≥**0,60**, rango máximo**1,50ATR5m**, volumen observado positivo y edad máxima**90s**. MR puede admitir cuerpo≥0,20 con mecha de rechazo≥0,45 del rango; no admite cualquier doji. Rango mínimo de referencia**0,10ATR5m** y volumen relativo de referencia**0,35** modifican Score; no son otros dos vetos. Volumen compara al menos5 minutos previos observados o tasa de volumen de5m cerrado. Se conservan los pisos de participación5m del setup, independientes de esas referencias micro.

El certificado debe cerrar **después** del milestone causal: recovery TP, extremo RSI MR o ruptura BO. Para TP debe cerrar además en o después del cierre que acreditó su estructura. La misma vela que prueba un reclaim puede certificar continuación si cumple ambos relojes y luego hay cruce actual; no se exige otra vela por duplicar esas funciones. No se retrodata recovery.

La selección comprueba también que el cierre aceptado del certificado permita continuación hacia el intervalo de referencia admisible. Una vela de calidad cuyo trigger queda más allá del último precio financiable no habilita el episodio: puede seleccionarse otra vela realmente cerrada, causal y fresca. No se espera otro minuto por sistema ni se inventa un mejor trigger. El precio posterior sigue debiendo superar todos los gates actuales; un certificado elegible no garantiza economics.

Restart/gap/rearm exigen una vela nueva que abra después del límite correspondiente. Un retest observado en vivo puede ser acreditado por la propia vela que cierra después de ese contacto: no exige esperar otra apertura. Ambos conservan detección, tesis y TTL originales. Antes de ejecutar se vuelve a comprobar certificado, freshness, dirección, precio, estructura, economics, liquidez, Risk, ownership y autorización. Un cruce micro puede registrarse aunque otro gate bloquee la entrada: no equivale a CONFIRMATION_CONFIRMED global.

El funnel distingue microCertificate, microTrigger y confirmed global. BREAKOUT_TRIGGER_CONFIRMED registra una sola vez por certificado el cruce observado dentro de la evidencia existente; no modifica las reglas de órdenes ni sus timestamps.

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

Mínimos **TP58 /MR57 /BO58**, fallback52. Momentum incorpora cuerpo/ubicación/fuerza direccional; estructura favorable TP es gate y después calidad. RR es complemento, economics evalúa plan completo aparte. Participación mínima y referencia de calidad de volumen están separadas. Learning máximo±2 puntos, sin saltar gates. Score/fingerprint/evidencia se guardan en snapshots existentes.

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

Hard viability local exige dirección/estructura operativas5m, contexto1h/4h compatible, slope15m no claramente contrario, corrección/recovery reales, certificado de calidad, trigger actual, stop/target coherentes, RR bruto/neto≥1,5, economics, freshness, TTL, participación, spread/depth/filtros, ownership/conciliación y protecciones. Risk mantiene presets/caps. Score no evita gates. No existe una ruta alternativa de admisión basada sólo en la tendencia 1h.

Calidad complementa estructura obligatoria con claridad, participación, momentum, RR y liquidez. El piso operativo es TP0,25/MR0,20/BO0,30;0,08 es un valor histórico, sin autoridad de entrada vigente. No hay cuota de trades ni promesa de beneficio por frecuencia.

Cooldown usa una autoridad común para admisión, RSI y restart. Tras TAKE_PROFIT, TRAILING_STOP, PROTECTED_STOP o BREAK_EVEN (incluido alias BREAK_EVEN_CLOSE), aplica **min(espera global configurada, 10 min)**. Tras STOP_LOSS y demás motivos conserva espera global, **20 min de fábrica**. No acumula otros 20 min RSI. Cero global explícito sigue desactivando la espera por compatibilidad. No renueva TTL.

Policies actuales conservan sus valores explícitos. Policies estratégicas obsoletas requieren la actualización controlada descrita al inicio antes de nuevas entradas. Los defaults no las convierten al reiniciar. No se aplica otro preset de Risk. Posiciones abiertas conservan su policySnapshot de gestión.

### Funnel observable

Oportunidades muestra Detected, Watching, Confirmed, Score pass, Strategy viability pass, Risk pass, Economics pass, Execution pass y Executed desde /api/decision-opportunities/counts.funnel. Cuenta una vez cada fila/episodio persistido en el entorno, stablecoin y medición actuales. Los milestones cuentan si alguna vez se aprobaron; no son una secuencia estricta porque economics puede rechazar antes de Score/Risk. Viabilidad se registra tras revalidar setup/micro; economics pass exige quantity y prueba de liquidez; execution pass habilita ejecución, no demuestra fill.

terminalCauses asigna una causa final exclusiva a cada no ejecutada; suma más activas/ejecutadas coincide con Detected. affectedByCause cuenta episodios afectados por resets/Score una vez por causa y puede solaparse; activeBlockers muestra el último bloqueo activo. Usa lifecycle/Decision evidence, sin filas por tick ni renovar TTL. La proyección compacta usa JSON_TABLE de MySQL 8, conserva timestamp/autoridad por evento y excluye observaciones posteriores al resultado terminal.. Históricos sin milestones quedan sin evidencia; sólo EXECUTED demuestra admisión completa. NO_SETUP previos no son Opportunities únicas.

## 14. Risk / portfolio

Las tres estrategias requieren simultáneamente **R:R geométrico ≥ `minRiskReward` (1,5)** y **expected net target R ≥ el mismo mínimo**, con beneficio neto objetivo positivo. No se alteran niveles para rescatar economics; los setups locales usan la geometría de las secciones7–9. El mínimo antes expresado como literal se centraliza en la policy actual.

expectedNetTargetR = (suma de beneficios ponderados de cada salida − feeEntrada − sumaFeesSalidas − sumaReservasSlippage) / initialRiskUsd. Local considera parcial y remanente; sin parcial equivale al target final. Guarda también escenario de stop y parcial→salida a entrada, sin probabilidades ni garantía de BE. Riesgo y beneficio usan el mismo fill proyectado; el slippage de entrada ya está incluido en ese precio y no se vuelve a restar. Fees usan sus respectivos notionals y un piso conservador positivo. LIVE reutiliza el VWAP y las capacidades de fees disponibles, sin nuevas consultas privadas. PAPER reutiliza **projectedPaperFill**, exactamente la misma función que execution: máximo adverso entre proxy ADVERSE_PROXY_V1 y VWAP público. Antes de crear posición y en el fill atómico vuelve a exigir bruto/neto ≥ 1,5, con cantidad final.

`economicViability.netOutcomes` añade una lectura distinta: ganancia neta favorable estimada W, pérdida neta al SL estimada L (riesgo geométrico + fee de entrada + fee de salida al stop + reserva de salida), relación W/L y acierto de equilibrio condicional `100 × L / (W + L)`. `expectedNetTargetR` sigue siendo W/riesgo geométrico: no es W/L. El criterio operativo bruto/neto≥1,5 no cambia, tampoco los presupuestos Risk. La evidencia adicional no autoriza una orden. Incluye sensibilidades de5/10bp adversos de salida **adicionales** a la reserva y2bp extra de comisión por lado. Funding permanece desconocido y un gap puede exceder cualquier reserva fija. Con parciales, +W supone ejecutar todas las etapas favorables; −L supone stop antes de ellas. Otros caminos BE/parcial/trailing impiden interpretar esa fórmula como expectancy o probabilidad observada.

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

Local: quality = clamp(0,40 +0,60×(Score−mínimoEstrategia)/(85−mínimoEstrategia),0,40,1). Inferior al mínimo rechaza. TP58 pide40% del techo, TP75≈77,78%, Score85 llega100%, antes de otros factores. Fórmula anterior clamp((Score−55)/35,0,35,1) únicamente como referencia histórica; no existe fallback para entradas nuevas.

Recortan trade, total, dirección, estrategia, símbolo, correlación y exposición externa. Si concede menos del50% solicitado (default), rechaza residual insignificante. Sin correlación comparable, misma dirección consume conservadoramente presupuesto correlacionado y factor0,65.

Nocional≈riesgoAutorizado/distanciaFraccionalAlStop; quantity se redondea hacia abajo. PAPER usa fill adverso conocido; LIVE referencia con post-fill control. Reserva fees/slippage contra base neta y puede bajar cantidad antes de POST, nunca aumentarla después de autorizarla. Mantiene stop0,1%–15%, filtros, mínimos, liquidación y todos los budgets.

Con300 USDT,1%=techo geométrico3 USDT, no pérdida neta garantizada. Fees/slippage/funding pueden elevar pérdida realizada.40 USDT de posición puede ser correcto con stop amplio o menor riesgo; una invalidación incompatible con el setup intradía rechaza antes del sizing.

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

Usa exclusivamente el policySnapshot de entrada. Minutos prevalecen al existir; snapshots anteriores conservan horas o límites de scalping45/30min, sin merge con defaults. Reloj desde entryFilledAt confirmado, openedAt como fallback.

| Regla | Pullback | Mean Reversion | Breakout |
| --- | --- | --- | --- |
| Horizonte orientativo, no prometido | 20–90min | 10–60min | 10–60min |
| Revisión sin continuación | 25min | 20min | 20min |
| Estancamiento si R actual<0,25 | 60min | 40min | 40min |
| Permanencia objetivo | 120min | 90min | 90min |
| Extensión excepcional | hasta30min | hasta15min | hasta15min |
| Límite absoluto experimental | 150min | 105min | 105min |
| Parcial fábrica | Desactivada: partialAtR=0 | Igual | Igual |
| BE | Desde1R, sin exigir parcial | Igual | Igual |
| Trailing | Desde1,5R;1,2ATR5m fresca | Igual | Igual |

La extensión sólo se aplica con R actual≥1, posición OPEN_PROTECTED, BE ya aplicado y stop confirmado al menos en entry, precio/features5m≤60s, EMA20 y ROC a favor. No mueve entry, target o invalidación ni renueva el reloj; cesa al perder cualquiera de esas condiciones y nunca supera el límite absoluto. Sin los campos nuevos no hay extensión histórica.

NO_CONTINUATION requiere seguir en pérdida, MFE observado<0,5R y cobertura desde≤5s del fill sin gaps mayores que staleMs. Restart/tardanza/gaps no demuestran ausencia de progreso y deshabilitan ese motivo. Pérdida de tesis requiere dos cierres1m post-fill más allá de invalidación y EMA20/ROC5m opuestos. Estancamiento/cap utilizan precio actual, no MFE inventado.

Al haber alcanzado0,5R, NO_CONTINUATION deja de ser aplicable aunque después se devuelva el avance. Eso es el comportamiento vigente, no una protección de ganancias. La máquina de deterioro posterior descrita en las herramientas de investigación es exclusivamente offline: no modifica ExitManager, parciales, BE, trailing ni el reemplazo cancelación-antes-de-creación del SL. Este último conserva su intervalo residual sin stop durante el reemplazo y las salvaguardas/recovery documentadas.

Salida completa permanece de fábrica: no hay evidencia estadística para reactivar parciales. Una parcial explícita exige reducción confirmada antes de BE cuando así se configura, y plan ponderado bruto/neto≥1,5. El plan33%@0,8R+67%@2R sólo suma1,604R bruto antes de costos; no se evalúa como2R completo.

Trailing monotónico conserva el stop ante datos faltantes; rechaza ruido max(0,20ATR5m,2×spread), exige mejora≥max(0,10ATR5m,2ticks) y limita intentos a uno cada15s por posición. Un intento puede implicar varias lecturas/confirmaciones del protocolo existente. BE incluye fees, sin garantizar neto ante gaps/slippage.

SL/TP nativos LIVE siguen obligatorios y confirmados. Parciales, BE, trailing y timers dependen de backend, lease, exposición conocida, precio fresco y conciliación; no equivalen a una protección nativa garantizada ni autorizan cancelarla durante MARKET_STALE/DB DEGRADED. No se añadió polling privado. PAPER conserva su observación MARK_PRICE y límites de simulación.

**Reemplazo de SL solicitado por el usuario:** se conserva cancelar el SL anterior, confirmar su cancelación y después crear/confirmar el nuevo; no se intentan dos stops incompatibles. El protocolo prepara y valida antes de cancelar, persiste la transición y mantiene su cierre de seguridad/reconciliación ante fallo. Existe un intervalo residual sin SL nativo entre cancelación y aceptación del nuevo; caída del proceso, red o movimiento rápido pueden ampliarlo. El mecanismo de recuperación no elimina ese riesgo ni garantiza precio de cierre. Esta revisión no altera `stop-replacement.js`, Execution ni ExitManager.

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

Planes LONG sintéticos generados por el detector vigente: node backend/test-support/scalping-scenarios.cjs. Capital300, Agresivo, Score75 fijado para ilustrar sizing, fee conservadora0,06% por lado y reservas actuales. **No son ejecuciones: faltan profundidad real y certificado/trigger actual. Funding desconocido.**

| Estrategia | Entry | SL | TP | Nocional | Margen | Leverage | Riesgo USDT | Fees estimadas | Reserva salida | RR bruto/neto |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| TREND_PULLBACK | 100.2 | 99.6 | 101.64 | 389.65776 | 77.931552 | 5 | 2.33328 | 0.470949 | 0.132411 | 2.4 / 2.141411 |
| MEAN_REVERSION | 98.5 | 97.8 | 100 | 331.67905 | 82.919763 | 4 | 2.35711 | 0.401045 | 0.112805 | 2.142857 / 1.924857 |
| BREAKOUT | 100.4 | 99.6 | 102.2 | 292.82664 | 73.20666 | 4 | 2.33328 | 0.354542 | 0.099856 | 2.25 / 2.055254 |

El recorrido/ATR5m×5min es una escala del movimiento, no un tiempo de llegada validado. La duración15–90min requiere medición prospectiva; entradas válidas también pueden cerrar antes. PAPER incorpora fill adverso y puede rechazar un borde que LIVE autorice a su precio de referencia; con iguales precios/capacidades se conserva igualdad de sizing. En un límite entero puede variar también leverage por ese precio distinto, siempre bajo los mismos presupuestos.

El harness incluye1–4 posiciones mixtas/correlacionadas, quinta posición, Scores bajos/altos, stops0,20/0,42/1/2,54%, leverage1–5, brackets, lotes y liquidación. Son escenarios financieros deterministas, no backtests.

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

## Telemetría y mapa técnico

### Telemetría prospectiva e instalación limpia

La instalación sobre DB vacía crea `TelemetrySnapshots` mediante el esquema canónico (`models` + `schema.initialize`): clave única `snapshotKey`, kind/stage/status, scheduledAt/observedAt, contexto mode/settlement/paperGeneration/measurementStartedAt, Opportunity/Position y evidencia JSON. No hay migración ni backfill de mediciones anteriores. Los nuevos estados estratégicos se conservan en `Opportunity.features.microEntry` y su lifecycle; la evidencia final queda en `Position.thesis.strategyEntryEvidence`, economics y execution. Runtime registra packageVersion, build `MICRO_ENTRY_V1`, gitCommit/gitDirty o reason de indisponibilidad, fingerprint efectivo, `algorithmContract`, modo, asset y startedAt. El fingerprint incluye configuración de policy y reglas internas: paths BO y retest obligatorio >2 ATR, trigger micro TP/MR, midpoint congelado, rearm después de restart, proyección PAPER para sizing y método de reserva economics. Shadow-only no cambia este fingerprint.

Ownership de market data: Watch, posiciones abiertas y Opportunities pre-entry persistidas en `DETECTED`/`WATCHING`/`READY` conservan conjuntamente el símbolo, dentro de modo/asset/medición actuales. Salir del Watch no cierra 5m/1m/Shadow mientras exista otro owner; terminalizar un episodio libera sólo su referencia. La unión deduplicada se recupera desde DB al arrancar y se revisa al cambiar el Watch, en maintenance y después de transiciones terminales. Watch sigue teniendo 25 miembros; subscriptions adicionales no cambian ranking ni membresía. El reconnect/reciclado existente usa ese mismo conjunto.

MR conserva metadata de transición hasta Events: `RSI_EXTREME_ARMED` identifica el arming real una sola vez por candidate; `RSI_EXTREME_UPDATED` identifica un extremo más profundo, sin crear un nuevo arming ni cambiar sus reglas. Los eventos incluyen identidad, dirección, timestamps, RSI/precio y rango congelado. Recovery no reproduce el arming histórico. Los rechazos RR guardan en `Opportunity.decisionHistory.terminal.rejectionEvidence` y en el evento terminal del lifecycle los valores del cálculo que falló: entry/stop/target, RR, riesgo por unidad, ATR y observedAt. Net economics conserva además projected fill, quantity, fees y reserve. No reemplazan la evidencia de detection/confirmation; un projected fill aún no calculado queda null con reason. No requiere schema nuevo ni reescribe históricos.

**Whale / Order Flow es SHADOW ONLY:** no participa en estrategias, Score, ranking, Risk, sizing ni exits. Por símbolo suscripto utiliza dos conexiones públicas: `aggTrade`/`forceOrder` combinados y depth20 separado; no usa credenciales ni APIs privadas. Según Binance, buyer maker=true significa venta agresiva; false, compra agresiva. Agrega ventanas 10/30/60s de notionals, ratio, counts y máximos. P99 usa notionals de **aggregate trades**, mínimo 1000 observaciones (aproximadamente diez observaciones en la cola superior); menor muestra produce null. No identifica traders ni afirma observar cada trade individual.

Depth20 mide notional/imbalance, persistencia del signo y estado de secuencia de snapshots parciales; no reconstruye un book completo ni atribuye intención a una orden. Usa `wss://fstream.binance.com/public/stream` con `depth20@500ms`; aggTrade/forceOrder usan una conexión separada en `/market/stream`. Ambos transportes tienen retry/ownership propios: un fallo/reconnect/gap de depth invalida su book/persistencia sin inventar cobertura de aggressive flow ni afectar execution liquidity. `forceOrder` SELL representa liquidación LONG y BUY SHORT; Binance publica sólo el último evento por símbolo en su ventana de 1000ms, por lo que los agregados no son liquidaciones exhaustivas. OI público se intenta cada 120s/símbolo. Top trader position ratio está deshabilitado: `null / UNAVAILABLE_REQUIRES_API_KEY`; no usa credenciales, no consulta ese endpoint y no genera retries por su ausencia. Una cola secuencial global permite como máximo una consulta shadow cada 2s, timeout 4s y backoff 5min ante 418/429. Datos faltantes/stale quedan null con calidad/coverage explícitos. `TRADING_V3_SHADOW_FLOW=0` deshabilita captura shadow sin cambiar decisiones.

Buffers: máximo 10000 eventos por buffer/símbolo y cinco minutos; corte/truncamiento invalida cobertura completa. Cada ventana 10/30/60s registra `coverageStart`, `windowCoverageMs` y `continuityEpoch`: sólo es `OBSERVED_STREAM` al cubrir continuamente toda esa ventana. Cold start/reconnect/gap reinician cobertura; un socket caído es `UNAVAILABLE`. Cero eventos con cobertura parcial no significa cero flujo observado. Un gap también reinicia persistencia de depth. Se persisten agregados por milestones, no ticks: detección, comienzo de confirmación, acceptance/retest/reclaim, continuación/reversión, admisión y fill. Cola DB de 256 descriptores, batches de hasta 32, dedup por clave única; producer no bloquea y descarta nuevos snapshots al llenarse. Captura y DB se difieren con `setImmediate`, cediendo entre snapshots; `milestoneAt`, `snapshotObservedAt` y `captureLagMs` evitan presentarlos como datos históricos exactos del milestone. Drops/failures/persisted se cuentan; sin retries complejos. Los snapshots de +60s/+300s incluyen contexto shadow disponible. `prospectiveTelemetry` en overview expone estado, requests y counters. `ENGINE_RUNTIME_TRACE` vincula los metadatos de software al intento de START; la inspección Git es asíncrona y no bloquea los gates ni la gestión de precios.

**First minutes:** seis observaciones programadas desde entryFilledAt: +15/+30/+60/+120/+180/+300s. El commit financiero PAPER termina antes de encolar schedules; LIVE confirma SL/TP antes de notificar observadores. Ningún INSERT de telemetría pertenece a la transacción financiera. Scheduler independiente, fail-open e idempotente por `snapshotKey`: un barrido inicial paginado de hasta 100 posiciones por consulta, en la medición actual, recupera schedules incluso tras crash entre commit y enqueue o cierre rápido; después revisa cada 30s sólo posiciones modificadas desde el inicio del pase anterior, con un segundo de solapamiento y proyección compacta. No relee todo el historial cerrado cada 30s ni escribe Positions/Fills/accounting. Horizontes recuperados más de tres segundos tarde se insertan `MISSING / SCHEDULE_RECOVERED_TOO_LATE`, sin precio ni R; los futuros quedan PENDING. Guarda precio de contrato/mark observado, R bruto de precio, remanente, SL/TP y parcial/BE/trailing. Offline, tick stale/ausente o posición ya cerrada registra MISSING y reason, nunca interpola ni utiliza una vela futura. Las posiciones se leen juntas, sin N+1; un horario perdido o posición cerrada no calcula Shadow ni lee el mercado. Falla DB: backoff de 30s con cola acotada; el tiempo perdido se documenta como MISSING.

`TRADING_V3_SHADOW_FLOW=0` desactiva streams/OI y también los INSERT de hitos Shadow; First Minutes sigue independiente, sin adjuntar el bloque Shadow a +60/+300s. La persistencia Shadow tiene cola 256, lotes 32 y dedup cache 4096; tras error descarta explícitamente el trabajo opcional afectado y espera 30s, sin rellenar precios antiguos. `milestoneAt` conserva el instante del evento, `snapshotObservedAt` el de captura y `captureLagMs` la diferencia: una captura retrasada no es una observación disponible en la decisión original. Los errores no escapan a los commits financieros, pero los observers comparten CPU/event loop/pool MySQL: fail-open no garantiza cero interferencia bajo saturación.

Los streams 1m son compartidos entre estrategias, para Watch/posiciones/Opportunities activas, cache de diez velas cerradas y una actual, sin hidratación REST ni requests por Strategy×Symbol. Episodios anteriores sin evidencia de setup local no se restauran para nuevas entradas. Para episodios vigentes, todo restart descarta el certificado/trigger micro transitorio y exige una nueva vela cerrada que abra después del recovery del backend: TP conserva recovery fresca; MR conserva extreme/rango vigentes; BO conserva retest estructural y el requisito sticky, pero exige nueva acceptance/reclaim según su path. No infiere crosses durante downtime. BO >2 ATR en cualquier fase pre-entry cambia al mismo episodio WAITING_RETEST, conservando TTL/detección/level, sin rechazo terminal por ese único motivo. MR congela el rango desde el arming aun si todavía no puede crear Opportunity; cambios incompatibles usan `MR_RANGE_CHANGED`, sin reanclar midpoint. TP registra detection/confirmation/final telemetry con timestamps; FINAL_ADMISSION/ENTRY usan escalares actuales, no el snapshot de detección. Top100/Watch25/3m y presets de Risk se conservan; la configuración intradía vigente define pesos, stops y salidas de fábrica según las secciones 5–19. Políticas guardadas no se adoptan automáticamente. Trailing añade candidatos rechazados (motivo/candidato/stop) como diagnóstico limitado a un evento por posición/motivo cada cinco minutos, sin Telegram. Market data añade evidencia de REST fallback, event time inválido, out-of-order, reconexión/stale micro y scan-analysis failure con motivo real.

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

Las **14 tablas** son: Users, ExchangeCredentials, TelegramConfigurations, Configurations, FinancialAccounts, RiskStates, MarketSnapshots, Opportunities, Decisions, Positions, Orders, Fills, Events y TelemetrySnapshots. Órdenes/fills tienen FK a Positions y Decisions a Opportunities. `positionId/opportunityId` de TelemetrySnapshots son vínculos lógicos, sin FK declarada. Una instalación limpia crea TelemetrySnapshots y sus índices; una DB anterior puede carecer de ella. El arranque actual exige las 14 tablas, aunque la telemetría no es una dependencia de las transacciones financieras: si falta, `SCHEMA_TABLE_MISSING` identifica `telemetryOnly=true` y bloquea el arranque sin hacer DDL. Una actualización debe revisarse y autorizarse por separado; ninguna actualización de archivos crea esa tabla en una DB existente.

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

Conservar Positions/Orders/Fills/FinancialAccounts/RiskStates y evidencia financiera/seguridad. Episodios/Decisions/telemetría son investigación útil: requieren archivo/retención autorizada, no borrado indiscriminado. Scanner redundante puede resumirse en una tarea posterior. El esquema sigue siendo14 tablas; no hay migraciones nuevas. Shadow sigue SHADOW ONLY y First Minutes sus seis observaciones, fuera de transacciones financieras.

Con cobertura de entrada conocida y sin legacyExtrema, el primer R positivo registrado puede derivarse de la primera entrada post-fill de excursion.extrema.favorable, junto con su source/at; con cobertura incompleta sólo es el primer registro disponible y no una primera llegada certificada; no prueba primer toque intrabar ni beneficio neto tras costos. Los niveles0,5/0,8/1R y tiempo hasta parcial/cierre se derivan de reachedR/timings/fills ya persistidos. No se agregan ticks para reconstruir métricas ausentes. Nuevas métricas son escalares bounded en evidencia existente. Los tiempos POST/ACK enriquecen el Event de auditoría ya emitido, sin escribir cada tick. entry-latency.timeline/summarize deriva etapas y p50/p95/máximo; ausentes quedan null, DB no se mide separadamente. MFE/MAE y tiempos0,5/0,8/1R ya existen en trade-analytics. No se confunde captura posterior con información disponible al entrar.

## 28. Referencia de parámetros estratégicos vigentes

Valores de fábrica de la única configuración intradía activa. Fuente: [policy.js](backend/src/services/policy.js) y [scalping.js](backend/src/services/scalping.js). No son una lectura de la policy productiva. Los valores explícitamente guardados siguen siendo efectivos; su actualización requiere la acción controlada descrita en la sección 30. Ningún parámetro autoriza saltar los gates financieros.

Los marcadores internos DYNAMIC_INTRADAY_V1 y SINGLE_DYNAMIC_INTRADAY_STRUCTURAL_OBJECTIVE_V7 identifican reglas y cohortes, sin selector de modelos. El contrato de algoritmo cambia el fingerprint y la cohorte de Learning; no reescribe la policy guardada ni los snapshots históricos. La ventana principal es de12 cierres consecutivos5m; MR puede congelar el rango15m corroborado descrito en la sección7. Las fórmulas, HARD GATES y límites de interpretación están en las secciones 5–19. No cambiaron los defaults numéricos de entradas, gestión, margen o Risk en esta revisión focalizada.

### TREND_PULLBACK

Campos bajo `strategyPolicies.TREND_PULLBACK`.

| Campo | Valor de fábrica | Unidad |
| --- | --- | --- |
| `enabled` | true | booleano |
| `minVolumePaceElapsedSeconds` | 60 | s |
| `confirmationMode` | PERSISTENCE | opci?n |
| `partialFraction` | 0.33 | razón/fracción |
| `minVolumeRatio` | 0.35 | razón/fracción |
| `minScore` | 58 | puntos |
| `partialAtR` | 0 | R |
| `breakEvenAtR` | 1 | R |
| `breakEvenAfterPartial` | false | booleano |
| `trailingAtR` | 1.5 | R |
| `trailingAtr` | 1.2 | ATR5m |
| `trailingMode` | ATR | opci?n |
| `trailingTimeframe` | 5m | opci?n |
| `exitMode` | HARD_TARGET | opci?n |
| `localStopBufferAtr` | 0.2 | ATR5m |
| `minLocalStopAtr` | 0.35 | ATR5m |
| `maxLocalStopAtr` | 2 | ATR5m |
| `maxTargetAtr5m` | 5 | ATR5m |
| `microMinBodyRatio` | 0.25 | razón/fracción |
| `microMinCloseLocation` | 0.6 | razón/fracción |
| `microMinRangeAtr` | 0.1 | ATR5m |
| `microMaxRangeAtr` | 1.5 | ATR5m |
| `microMinVolumeRatio` | 0.35 | razón/fracción |
| `microMaxAgeSeconds` | 90 | s |
| `continuationMinMfeR` | 0.5 | opci?n |
| `minPriorImpulseAtr` | 1.1 | ATR5m |
| `minLocalPullbackAtr` | 0.4 | ATR5m |
| `minPullbackDurationSeconds` | 60 | s |
| `minParticipationRatio` | 0.25 | razón/fracción |
| `recoveryFreshnessMinutes` | 8 | min |
| `targetR` | 2.4 | R |
| `timeStopMinutes` | 60 | min |
| `maxHoldingMinutes` | 120 | min |
| `continuationReviewMinutes` | 25 | min |
| `continuationGraceMinutes` | 30 | min |

### MEAN_REVERSION

Campos bajo `strategyPolicies.MEAN_REVERSION`.

| Campo | Valor de fábrica | Unidad |
| --- | --- | --- |
| `enabled` | true | booleano |
| `minVolumePaceElapsedSeconds` | 60 | s |
| `confirmationMode` | PERSISTENCE | opci?n |
| `partialFraction` | 0.5 | razón/fracción |
| `overbought` | 65 | RSI |
| `oversold` | 35 | RSI |
| `dynamicEnabled` | true | booleano |
| `fixedTrail` | 5 | RSI |
| `shortMediumThreshold` | 74 | RSI |
| `shortExtremeThreshold` | 80 | RSI |
| `longMediumThreshold` | 26 | RSI |
| `longExtremeThreshold` | 20 | RSI |
| `trailMin` | 5 | RSI |
| `trailMed` | 7 | RSI |
| `trailMax` | 9 | RSI |
| `minScore` | 57 | puntos |
| `partialAtR` | 0 | R |
| `breakEvenAtR` | 1 | R |
| `breakEvenAfterPartial` | false | booleano |
| `trailingAtR` | 1.5 | R |
| `trailingAtr` | 1.2 | ATR5m |
| `trailingMode` | ATR | opci?n |
| `trailingTimeframe` | 5m | opci?n |
| `exitMode` | HARD_TARGET | opci?n |
| `localStopBufferAtr` | 0.2 | ATR5m |
| `minLocalStopAtr` | 0.35 | ATR5m |
| `maxLocalStopAtr` | 2 | ATR5m |
| `maxTargetAtr5m` | 5 | ATR5m |
| `microMinBodyRatio` | 0.25 | razón/fracción |
| `microMinCloseLocation` | 0.6 | razón/fracción |
| `microMinRangeAtr` | 0.1 | ATR5m |
| `microMaxRangeAtr` | 1.5 | ATR5m |
| `microMinVolumeRatio` | 0.35 | razón/fracción |
| `microMaxAgeSeconds` | 90 | s |
| `continuationMinMfeR` | 0.5 | opci?n |
| `minParticipationRatio` | 0.2 | razón/fracción |
| `extremeValidityMinutes` | 10 | min |
| `maxRangePositionLong` | 0.35 | razón/fracción |
| `minRangePositionShort` | 0.65 | razón/fracción |
| `timeStopMinutes` | 40 | min |
| `maxHoldingMinutes` | 90 | min |
| `continuationReviewMinutes` | 20 | min |
| `continuationGraceMinutes` | 15 | min |

### BREAKOUT

Campos bajo `strategyPolicies.BREAKOUT`.

| Campo | Valor de fábrica | Unidad |
| --- | --- | --- |
| `enabled` | true | booleano |
| `minVolumePaceElapsedSeconds` | 60 | s |
| `confirmationMode` | PERSISTENCE | opci?n |
| `partialFraction` | 0.33 | razón/fracción |
| `minVolumeRatio` | 0.8 | razón/fracción |
| `minScore` | 58 | puntos |
| `partialAtR` | 0 | R |
| `breakEvenAtR` | 1 | R |
| `breakEvenAfterPartial` | false | booleano |
| `trailingAtR` | 1.5 | R |
| `trailingAtr` | 1.2 | ATR5m |
| `trailingMode` | ATR | opci?n |
| `trailingTimeframe` | 5m | opci?n |
| `exitMode` | HARD_TARGET | opci?n |
| `localStopBufferAtr` | 0.2 | ATR5m |
| `minLocalStopAtr` | 0.35 | ATR5m |
| `maxLocalStopAtr` | 2 | ATR5m |
| `maxTargetAtr5m` | 5 | ATR5m |
| `microMinBodyRatio` | 0.25 | razón/fracción |
| `microMinCloseLocation` | 0.6 | razón/fracción |
| `microMinRangeAtr` | 0.1 | ATR5m |
| `microMaxRangeAtr` | 1.5 | ATR5m |
| `microMinVolumeRatio` | 0.35 | razón/fracción |
| `microMaxAgeSeconds` | 90 | s |
| `continuationMinMfeR` | 0.5 | opci?n |
| `minParticipationRatio` | 0.3 | razón/fracción |
| `maxCompression` | 1.05 | razón/fracción |
| `minExtensionAtr` | 0.15 | ATR5m |
| `maxExtensionAtr` | 1.1 | ATR5m |
| `minAtrExpansionRatio` | 1 | razón/fracción |
| `targetR` | 2.4 | R |
| `timeStopMinutes` | 40 | min |
| `maxHoldingMinutes` | 90 | min |
| `continuationReviewMinutes` | 20 | min |
| `continuationGraceMinutes` | 15 | min |

`partialAtR=0` desactiva parciales; `partialFraction` queda inactivo mientras esa condición se mantenga. MR no tiene un targetR editable: su referencia es el midpoint real del rango congelado, limitado por el primer obstáculo significativo conocido cuando existe. `confirmationMode=PERSISTENCE` no elimina el certificado CLOSED 1m ni su trigger posterior.

### Viabilidad económica y límites de evidencia

Con salida completa y comisión estimada de 0,06% por lado, la aproximación LONG es `Rnet = q − 0,0006 × (2 + q × d) / d`, donde d es la distancia fraccional al stop y q el R bruto. A 2,4R, exige aproximadamente d ≥ 0,1335% sólo para conservar 1,5R tras fees, todavía sin slippage ni funding. El piso financiero de stop de 0,1% no garantiza economics. El stop responde a invalidación técnica y nunca se desplaza para cumplir esa fórmula. El gate completo incorpora cantidad, costos y reserva de ejecución.

El R:R nominal no demuestra expectativa estadística. La frecuencia operativa, duración y rentabilidad no están demostradas. Un screening OHLC no reproduce certificados WS, precio posterior al cierre, profundidad, latencia ni fills; no debe presentarse como un backtest completo. La validación prospectiva debe separar cohorte, modo, estrategia y contexto, sin atribuir a la entrada información observada después.

`node backend/test-support/entry-plan-analysis.cjs` compara exclusivamente sensibilidad escalar de75 episodios auditados, con73 planes iniciales conocidos. Mantiene bruto≥1,5 y estudia neto1,5/1,35/1,25/1,15 **sólo offline**; ninguna opción de investigación entra por `entry-window.evaluate`. Faltan spread, volatilidad/volumen iniciales completos, EMA, certificados y ticks: utiliza una cota optimista con cero slippage de entrada y reserva mínima de salida, no supuestas observaciones. Sus intervalos son candidatos matemáticos, no operaciones, tasas de ejecución ni rentabilidad; tampoco reconstruye los nuevos anchors de compresión. El break-even de dos resultados netos +W/−L requiere p>L/(L+W), sin demostrar la probabilidad de esos resultados. Funding/gaps/otros caminos pueden empeorarlo.

### Validación pública aislada y límites

`public-market-capture.cjs` captura exclusivamente APIs y streams públicos, sin cargar `.env`, modelos SQL ni un cliente privado. Exige destino TEMP externo al checkout, hasta25 símbolos, duración5–60min, máximo64MiB,650 solicitudes REST y buffers limitados. Comparte una captura entre comparaciones; bookTicker usa `/public/ws` y kline/markPrice `/market/ws`. Registra recepción, tiempos de exchange, desconexiones y certificados realmente cerrados. Ejemplo desde la raíz: `node backend/test-support/public-market-capture.cjs BTCUSDT,ETHUSDT 25`; anuncia su destino TEMP, que debe conservarse sólo durante la investigación y limpiarse verificando pertenencia y ausencia de procesos lectores.

`public-market-validation.cjs follow <captura-jsonl> <salida-TEMP-json> current <inicio-ISO>` consume observaciones disponibles desde ese inicio. Usa StrategyEngine, admisión final, PortfolioRiskEngine, Execution PAPER y ExitManager reales con persistencia exclusivamente en memoria y transporte privado prohibido. Depth20 se consulta por GET público sólo al alcanzar admisión; no inventa profundidad. El adaptador aplica un intervalo mínimo de3s por candidato y un máximo de128 solicitudes de profundidad por sesión. Capital de300USDT es el escenario CLI; la API de investigación admite300 o10000USDT sin cambiar el saldo productivo. No verifica brackets privados LIVE ni todos los riesgos operativos del scheduler/persistencia real. No fuerza cierres al acabar la muestra ni convierte ausencia de trades en éxito. Cambios en el adaptador durante desarrollo requieren reiniciar esa comparación aislada desde un nuevo corte común.

El modo `replay <velas-json> <salida-TEMP-json>` utiliza únicamente velas históricas públicas ya cerradas disponibles en cada instante y parciales construidas con minutos pasados. La disponibilidad1s después del cierre, spread0,02%, volumen diario50M y filtros genéricos son **supuestos**, no mediciones históricas. Sólo un precio de minuto posterior puede cruzar el certificado modelado. Sin ticks, recepción WS, profundidad y secuencia intrabar, detiene el recorrido antes de ejecutar: `executions=null`, `pnl=null`. Es una comparación causal de señales sobre OHLC, no un backtest de ejecución. La carga opcional de fuentes archivadas es exclusivamente una herramienta offline de comparación; no crea un modelo operativo seleccionable.

`economic-sensitivity.cjs` calcula escenarios favorables y pérdida al stop con fees/reserva de salida, ponderación de parciales y stress adicional de5/10bp por lado. Normaliza el riesgo geométrico a1USDT y no descuenta dos veces el slippage ya incluido en el fill. Funding desconocido permanece null. Reporta sensibilidad de neto1,50/1,35/1,25/1,15 sin modificar el mínimo productivo1,50. El umbral de acierto de equilibrio es condicional a esos dos resultados, no una tasa observada ni una expectativa demostrada.

`exit-scenario-study.cjs` complementa ese replay con observaciones de barreras de precio y economía condicional: A target completo actual, B33% a0,8R y resto al target, C primer nivel significativo, D testigo de pérdida de continuidad mediante dos cierres adversos atravesando el swing5m original tras progreso de1R. B y D son análisis offline, **no salidas implementadas**. Observa MFE/MAE de precios durante un horizonte fijo, no excursiones de posiciones reales; excluye el minuto incompleto de decisión, marca ambigüedad SL/TP en la misma vela y censura al terminar datos. Las respuestas de continuación/rechazo de1ATR se observan después del minuto de toque, con horizonte10min y ambigüedades explícitas. No calcula fills, PnL, win rate de trades, Profit Factor ni drawdown. Los niveles se eligen con datos previos; los movimientos posteriores sólo etiquetan el resultado del estudio, nunca la decisión.

Reproducción: `node backend/test-support/exit-scenario-study.cjs <velas-publicas-de-un-dia.json> [directorio-de-servicios-archivados]`. Entrada máxima4MiB, un día, hasta1500 velas por timeframe; reutiliza el formato de `public-market-validation` y limita el análisis a128 candidatos distintos. Imprime JSON a stdout, sin crear reportes. Si se captura la salida, usar TEMP externo propio y limpiarlo al terminar. La comparación archivada es exclusivamente offline. `referencePopulation` observa también niveles fuera de las entradas para evitar limitar todo el estudio a seis trades o a candidatos admitidos; sus observaciones siguen correlacionadas y no representan muestras independientes.

`v7-focused-study.cjs` compara intervenciones separadas sin habilitar configuraciones alternativas en el producto. Ejemplo: `node backend/test-support/v7-focused-study.cjs replay <velas-publicas-de-un-dia.json> <servicios-V7-archivados> mr 300`. Las etiquetas `baseline`, `depth`, `continuation`, `mr`, `combined` pertenecen exclusivamente a esta herramienta offline. Primero se comparan intervenciones individuales; la combinación es exploratoria. El modo OHLC observa también caminos posteriores de Opportunities que no llegaron a admisión, marcados `reachedAdmission:false`: un toque de target en ellos no demuestra un ganador ejecutable. `executions` y `netPnl` permanecen null.

La variante de continuidad pasa de INITIAL a FAVORABLE con un precio observado≥0,5R; sólo estudia cierre después de devolución≥0,5R, pérdida del nivel aceptado, EMA/ROC5m contrarios y dos velas1m post-avance cerradas adversas y consecutivas. Verifica costos conservadores de salida y rechaza prueba stale/futura o cobertura perdida. No cierra por alcanzar0,5R, no activa BE/parcial y no reemplaza la gestión operativa. En OHLC se reconstruye5m causalmente con minutos ya cerrados; faltan los ticks y el orden intrabar. Las muestras de objetivos posteriormente alcanzados permiten observar posibles continuaciones recortadas, sin atribuir PnL de trades.

La variante MR conserva HIGH_VOLATILITY como etiqueta y sólo estudia una excepción si proviene del percentil **relativo**, ATR/precio de1h/5m<5%, expansión5m≤1,25, extremos locales repetidos y rango15m corroborado vigente, con neutralidad15m/1h y sin oposición4h peligrosa. RSI, rechazo1m, economics y Risk siguen siendo obligatorios. **El producto mantiene el veto actual de MR en HIGH_VOLATILITY** mientras no exista evidencia suficiente para adoptar la excepción.

El modo `observed <captura-jsonl> <servicios-V7-archivados> <variante> <300|10000> <depth-jsonl> <inicio-epoch-ms>` repite cotizaciones/certificados y respuestas de profundidad realmente capturadas, sin HTTP. Un libro sólo se vuelve disponible en su timestamp de recepción; no se renueva su fecha. Si falta una respuesta compatible se registra `unknownDepthRequests`, no se inventa un fill. Omite eventos de precio anteriores a una respuesta ya procesada, lo cual limita la reproducción de carreras durante REST. Las ejecuciones son simuladas con el modelo PAPER, no fills Binance. Al terminar conserva posiciones abiertas como censuradas y separa su flotante del neto cerrado. Puede continuarse una sesión en memoria con otra captura prospectiva; eso es recuperación de un laboratorio aislado, no una operación sobre la medición del servidor.

Resultados de investigación posteriores a V7,19/10/2026: el sizing adaptativo quedó implementado en disco; las variantes de continuidad y MR **no se activaron en servicios productivos**. No se cambiaron Score, RSI, R:R mínimo, límites Risk, stops/targets ni reemplazo de SL. Se analizaron8 contrato-días de BTC/DOT/CRV/PHA USDT en11/16 de octubre, y se replicaron18 inputs públicos previamente estudiados de AXL/BCH/BTC/SOL/TRX/ZEC en13/14/18 de octubre. Estos18 son una réplica, no un holdout nuevo. Las reglas se mantuvieron fijas; no se optimizaron contra los resultados. SHA256 del listado ordenado de nombres/hashes de los26 inputs: `4b3609721d2d5188ceca3bde467505c61583fb2d874f8469d635039e8a2d7b52`.

En ese modelo OHLC hubo279 Opportunities Pullback,35 Breakout y9 MR; llegaron a Risk4 Pullback y1 Breakout. La variante MR añadió67 observaciones de elegibilidad relativa, pero ninguna Opportunity o confirmación adicional. El testigo de deterioro apareció en3 de323 caminos de precios, todos sin admisión completa; no apareció en los5 candidatos que llegaron a Risk. Entre140 caminos que tocaron primero el target observado, ninguno fue recortado por ese testigo; no son140 trades ganadores. Sin profundidad/mark price/secuencia intrabar, no se calculan PnL, expectancy ni win rate de estas velas.

Se capturaron también ocho contratos públicos entre19:12:23 y19:41:29UTC. La primera comparación prospectiva abrió PHA LONG Breakout en ambas ramas y terminó con esa posición aún abierta. Para comparar entradas sobre exactamente el mismo libro se reconstruyó una sesión causal desde un corte común y se continuó prospectivamente en memoria:629 PHA, fill PAPER0,0633020313, SL0,0607, TP0,06849, margen39,817USDT a1x y riesgo1,63668USDT con capital300. Cerró normalmente por NO_CONTINUATION a los20min, neto aproximado−1,3184USDT, fees0,03526, MFE0,122R y MAE0,881R. Es un caso repetido entre variantes, no una muestra de operaciones independientes. La repetición con observaciones y libro idénticos produjo−1,31843936USDT y drawdown observado0,54690% en todas las variantes; no demostró mejora de rendimiento.

En el mismo libro había44.013 PHA dentro de los límites, con techo de participación4.401,3. Con capital10000 el techo dejaba aproximadamente21% del riesgo solicitado y la reducción siguió rechazándose por el mínimo residual50%. Cuatro reintentos posteriores no tenían profundidad archivada y quedan desconocidos, sin fills supuestos. Un ejercicio condicionado adicional con capital3000 sí admitió4.401 unidades frente a6.293 solicitadas, riesgo11,45154USDT y margen278,59224USDT: demuestra una reducción legítima con el mismo libro, no una operación adicional histórica ni permiso para usar ese capital. Las cinco candidatas rechazadas de la auditoría previa no conservan sus libros y no pueden declararse recuperadas.

Conclusión de esta investigación: capacidad de downsizing validada funcionalmente y una operación PAPER completa con datos públicos; **beneficio sobre frecuencia/expectativa no demostrado**. La excepción MR y la nueva máquina de continuidad requieren más evidencia antes de alterar la única configuración operativa. Todo experimento usa modelos SQL en memoria y transporte privado prohibido; no modifica mediciones, posiciones ni saldos del servidor. El siguiente paso admisible es una medición PAPER separada y autorizada con el sizing revisado, no despliegue LIVE basado en esta muestra.

Validación de esta revisión:675 tests backend y55 frontend aprobados, sin fallos; build frontend en TEMP externo, `docs:check` y `git diff --check` correctos. Las pruebas incluyen downsizing LONG/SHORT en las tres estrategias, rechazo residual en el gate final PAPER/LIVE, cuantización estricta contra la prueba de profundidad, libro stale/futuro, preservación de niveles, deduplicación SQL y fallo/reintento de telemetría opcional. Los tests no sustituyen la evidencia estadística pendiente.

Estado de evidencia de la revisión focalizada (19/10/2026): **635 tests backend y55 frontend aprobados**, build externo y `docs:check` correctos. Se compararon fuentes anterioresV6 con la revisiónV7 en36 contrato-días: BTC, BCH, SOL, TRX, AXL y ZEC USDT, fechas12/15/17 de octubre como referencia ya utilizada y13/14/18 como evaluación separada sin ajustar reglas contra sus resultados. Son51.840 minutos por variante y72 ejecuciones del harness, sin órdenes/DB. Huella SHA256 del listado ordenado de nombres/hashes de los36 inputs: `c8cb346e7afc457c24854d76f7f580a09349a9ed2dadf430687b5eab120ad344`.

| Muestra | Pullback confirmado / Risk, V6→V7 | Breakout confirmado / Risk, V6→V7 | MR detectadas / confirmadas, V6→V7 |
| --- | --- | --- | --- |
| Referencia,18 contrato-días | 10/9→4/4 | 2/2→1/1 | 2/0→2/0 |
| Evaluación separada,18 contrato-días | 7/7→4/4 | 2/2→1/1 | 5/0→5/0 |

La revisión reduce candidatos admitidos en este modelo OHLC; **no demuestra más operaciones ni mejor rentabilidad**. Sobre los9 candidatos de control que llegaron a Risk en las fechas separadas, un parcial hipotético33%@0,8R mantiene economics≥1,5 sólo en4; un objetivo al primer nivel significativo sólo en3. Las variantes no son trades. En2.037 observaciones correlacionadas de referencias de esas fechas hubo361 continuaciones de1ATR,241 rechazos de1ATR,481 sin resolución en10min,860 sin toque en90min,92 censuradas y2 ambiguas. No justifica interpretar un nivel como barrera cierta ni calibrar una probabilidad predictiva universal.

Faltan profundidad histórica, precios de marca y secuencia de ejecución: fills, win rate, expectancy, Profit Factor, drawdown y duración de trades nuevos son **NO MEDIDOS**. La captura prospectiva previa de9min48s correspondía aV6 y terminó sin entradas; no validaV7. MR continúa sin confirmaciones en esta muestra y necesita observación prospectiva específica. No se activaron parciales nuevos, BE anticipado ni la alternativaD. La salida completa al objetivo estructural es una corrección conservadora de coherencia; su ventaja económica debe demostrarse en PAPER antes de considerar LIVE.

## 29. Mantenimiento de archivos y herramientas

### Archivos que deben conservarse

- `backend/.env`, credenciales y secretos: privados, ignorados por Git; nunca limpiar ni regenerar como artefactos.
- `frontend/dist`: build regenerable, pero puede estar sirviéndose. No eliminarlo ni reemplazarlo durante operación o una auditoría.
- `backend/logs/backend.jsonl`, `backend/logs/process-incidents.jsonl` y sus archivos rotados: evidencia operativa privada. Rotación no equivale a autorización de borrado.
- `node_modules` y lockfiles: las dependencias son regenerables; los manifests y locks son necesarios para instalación reproducible. No eliminarlos sólo por tamaño.
- Tests, fixtures, mocks de órdenes y snapshots históricos: protegen recuperación, compatibilidad y contabilidad, aunque sus nombres mencionen intradía o scalping anteriores.
- `historical-policy.js`: compatibilidad exclusivamente post-fill de exposición persistida; no selecciona estrategias antiguas para entradas nuevas.

### Herramientas reproducibles

| Herramienta | Propósito y condiciones |
| --- | --- |
| [scalping-scenarios.cjs](backend/test-support/scalping-scenarios.cjs) | Escenarios sintéticos de sizing/margen/economics; sin órdenes, DB o resultado de mercado |
| [scalping-history.cjs](backend/test-support/scalping-history.cjs) | Descarga pública acotada y construcción causal de ventanas; no reproduce fills |
| [intraday-comparison.cjs](backend/test-support/intraday-comparison.cjs) | Investigación offline entre fuentes archivadas de Git y autoridad actual; requiere revisiones históricas presentes, no instala modelos alternativos |
| [entry-plan-analysis.cjs](backend/test-support/entry-plan-analysis.cjs) y [audited-entry-plans.cjs](backend/test-support/audited-entry-plans.cjs) | Sensibilidad reproducible de niveles iniciales preservados; sin DB/red, sin replay ni fills, con ausencias y supuestos explícitos |
| [v7-focused-study.cjs](backend/test-support/v7-focused-study.cjs) | Comparaciones offline de sizing sobre un mismo libro, continuidad y MR relativa; replay de observaciones con profundidad archivada, sin órdenes/DB reales ni variantes operativas seleccionables |
| [entry-window.test.js](backend/test/entry-window.test.js) y [entry-window-fixture.js](backend/test-support/entry-window-fixture.js) | Escenarios causales independientes de precio/costos y compresión LONG/SHORT; paridad usa el guard final real con transportes simulados |
| [mysql-sort-audit.cjs](backend/test-support/mysql-sort-audit.cjs) | Reproducción de planes SQL con MySQL propio y aislado; nunca apuntar a producción |
| [crash-order-probe.js](backend/test-support/crash-order-probe.js) y [fault-injection.js](backend/test-support/fault-injection.js) | Pruebas de crash, ACK ambiguo e idempotencia con venue/estado simulados |
| [historical-position-snapshot.cjs](backend/test-support/historical-position-snapshot.cjs) | Datos inmutables de posiciones anteriores para regresiones de exits y accounting |
| `scripts/setup.js`, `doctor.js`, `check-docs.js` | Instalación, diagnóstico y validación documental; respetar los efectos y precondiciones indicados en este README |

Los nombres heredados de herramientas o módulos no representan variantes operativas. La autoridad actual reside en scalping.js; los imports productivos no cargan código archivado de Git. La comparación histórica es investigación parcial, no evidencia de rentabilidad ni una calibración fuera de muestra garantizada.

### Temporales, pruebas y build aislado

Los tests de backend sustituyen modelos/config y transportes; no deben cargar el .env o cuenta productivos. Las pruebas de navegador crean servidores, perfiles y cachés propios en TEMP y los cierran/eliminan en finally. Requieren Edge/Chromium disponible: su ausencia es un fallo de validación, no una prueba visual aprobada.

Ejecutar `npm --prefix backend test`, `npm --prefix frontend test`, `npm run docs:check` y `git diff --check`. No hay script lint configurado. Para comprobar compilación sin reemplazar el frontend servido, crear una carpeta temporal propia fuera del checkout y ejecutar, desde frontend, `npm run build -- --outDir <carpeta-temporal-propia>`. Verificar y borrar únicamente esa carpeta una vez finalizada la comprobación. No iniciar el backend como parte del build.

No se generan reportes permanentes por defecto. `QA_SCREENSHOT_DIR` es opt-in: si se usa, debe apuntar al TEMP propio y sus capturas requieren limpieza explícita al terminar. No apuntarlo al repositorio. Una terminación abrupta puede dejar perfiles/cachés: comprobar pertenencia y ausencia de procesos antes de retirar cada carpeta. Un prefijo v3- por sí solo no demuestra que un archivo sea prescindible; evidencias financieras, incidentes y backups se conservan.

.gitignore cubre dependencias, dist, logs, cachés, temporales y carpetas usuales de reports/screenshots/artifacts. Ignorar un archivo no borra su contenido ni limita su crecimiento. Antes de limpiar, revisar `git status --short`, `git ls-files --others --exclude-standard` y `git ls-files --others --ignored --exclude-standard`; comprobar referencias estáticas, imports dinámicos, scripts npm y tests. No excluir globalmente JSON/CSV/TXT/Markdown: podrían ser fixtures o configuración necesarios.

### Rotación y crecimiento pendiente

La rotación implementada conserva archivos completos con nombres únicos: log normal 25 MiB e incidentes 5 MiB. Ante fallo de rename se conserva el append y se informa degradación. No hay borrado automático de archivos rotados ni límite total de archivo histórico. La política de archivo/retención de evidencia debe autorizarse por separado, cuidando concurrencia y Windows; no truncar ni borrar logs en uso. La escritura sigue siendo síncrona y un disco lento puede afectar el event loop.

La retención MySQL actual se describe en Persistencia y límites operativos. TelemetrySnapshots no tiene retención automática; el volumen de MarketSnapshots puede superar el ritmo de purga, y lifecycle JSON no tiene un límite global de bytes. Son riesgos de crecimiento pendientes de medición y una tarea separada: limpiar archivos del checkout no los resuelve ni autoriza DELETE, TRUNCATE o migraciones. No existen dumps automáticos configurados por los scripts npm; cualquier exportación manual debe tratarse como evidencia privada.

## 30. Despliegue controlado y nueva medición

1. Revisar el diff, pruebas backend/frontend, paridad PAPER/LIVE, build aislado y documentación antes de autorizar el despliegue. Los tests no prueban rentabilidad ni habilitan LIVE.
2. Coordinar autorización operativa. STOP sólo detiene nuevas entradas; no cierra posiciones. No apagar el backend ni cancelar protecciones mientras exista exposición sin un plan explícito de gestión.
3. Esperar cierres normales o autorizar expresamente su resolución. Verificar Binance FLAT, ausencia de intents ambiguos/órdenes pendientes y conciliación de fills, comisiones, funding y contabilidad. No asumir el capital disponible de una medición anterior.
4. Con exposición resuelta, desplegar código y build mediante una intervención controlada autorizada. Un proceso ya iniciado no adopta cambios de archivos. No usar setup/db:init como mecanismo de actualización ordinaria de la DB existente. Cualquier cambio de esquema requiere revisión y autorización separadas.
5. Con STOPPED, modo/revisión vigentes y sin transiciones concurrentes, revisar Configuración → Estrategias y guardar explícitamente los valores actuales. Una policy obsoleta bloquea nuevas entradas hasta esta adopción; restart o PLAY no la convierten. Guardar estrategias no crea una etapa financiera ni cambia Risk/capital/snapshots.
6. Verificar fingerprint, configuración efectiva, ownership, datos frescos, límites persistentes y capital real disponible. Realizar primero una validación PAPER prospectiva; cualquier paso LIVE requiere autorización independiente.
7. Si se autoriza una nueva etapa LIVE, utilizar la acción explícita Resetear saldo inicial y todas sus precondiciones. Verificar FinancialAccount/startedAt y generación o delimitación de cohorte efectivamente persistidos; un startedAt NULL no demuestra una nueva etapa explícita. Conservar operaciones anteriores accesibles como historial.
8. No resetear daily loss, weekly loss, drawdown, locks ni RiskStates para habilitar trading. Confirmar que la curva de seguridad y los límites financieros continúan desde su estado real. Sólo iniciar la nueva medición después de revisar preflight y sus efectos de persistencia, conciliación y autorización.

La nueva medición y el despliegue son acciones operativas separadas de la edición de código o documentación. Conservar los snapshots originales de posiciones históricas y no reescribir sus stops, targets, parciales ni reglas temporales.
