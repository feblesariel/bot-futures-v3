# Trading Bot V3

Sistema exclusivo de Binance USD-M Futures: contexto válido, setup real, trigger simple, calidad medible y riesgo duro. PAPER es el punto de partida; no se afirma rentabilidad sin evidencia.

## Inicio rápido

Ejecutá los comandos desde la raíz del proyecto. Necesitás **Node.js 20 o superior**, npm y MySQL instalado y en ejecución.

### 1. Primera instalación / después de actualizar

```bash
npm run setup
```

Seguí las indicaciones en una terminal interactiva. Setup verifica Node/npm, instala las dependencias de backend/frontend cuando faltan, cambian los manifests/locks o el árbol está incompleto, crea `backend/.env` si falta, genera los secretos iniciales, prepara MySQL, ejecuta `db:init`, compila el frontend y ejecuta doctor. Para crear la base y otorgar permisos puede pedir credenciales de un administrador MySQL. Conserva secretos, usuarios e historial existentes. `npm install` no ejecuta setup ni instalaciones anidadas mediante postinstall.

### 3. Crear el usuario inicial

El mismo `setup` solicita usuario/email y contraseña de la aplicación si todavía no existe un usuario. La contraseña debe tener **al menos 12 caracteres**. Si ya existe, conserva el acceso y omite su creación. Este usuario de login es distinto del usuario técnico MySQL.

El comando habitual después de actualizar sigue siendo:

```bash
npm run setup
```

### 4. Iniciar Trading Bot V3

```bash
npm start
```

Dejá esa terminal abierta. El servidor sirve la API y la interfaz compilada; iniciar el servidor no activa nuevas entradas de trading. Para operar, iniciá sesión, configurá Futuros y utilizá PLAY.

### 5. Abrir la aplicación

Abrí **http://localhost:3003** e iniciá sesión con el usuario creado. Si cambiaste `PORT` en `backend/.env`, utilizá ese puerto.

La navegación principal es: **Centro de mando → Mercados → Oportunidades → Historial → Configuración → Conexiones**. Historial concentra las operaciones propias cerradas del contexto actual; permite buscar contrato y filtrar estrategia, dirección, motivo de cierre y fecha/período UTC. Consulta 20 filas por página, con los cierres más recientes primero y el mismo detalle de posición.

### 6. Ejecutar checks básicos

Desde otra terminal en la raíz:

```bash
npm run doctor
npm run docs:check
git diff --check
```

`doctor` comprueba configuración, conexión MySQL, esquema, usuario inicial y build del frontend. Los otros dos comandos verifican documentación y formato del diff.

### 7. Detener el servidor

Presioná **Ctrl+C** en la terminal donde ejecutaste `npm start`. Si el bot está operando, detené primero nuevas entradas con STOP y verificá las posiciones abiertas: apagar el servidor no equivale a cerrarlas y suspende la gestión que depende del backend.

## 1. Qué hace

Trading Bot V3 analiza contratos perpetuos Binance USD-M Futures y decide automáticamente si existe una oportunidad válida LONG o SHORT. Después administra las posiciones propias, confirma sus cierres y registra el resultado.

**Universo → Scanner → Mercado/Features → Régimen → Estrategia → Confirmación → Opportunity → Score → Selección → Riesgo → Ejecución → Gestión → Cierre → Contabilidad/Learning.**

Cada etapa puede terminar en **NO TRADE**. Encontrar un contrato interesante, un setup o una señal confirmada no obliga a ejecutar.

Documentación canónica del flujo productivo de Futuros, verificada contra el código el **3 de octubre de 2026**. Las tablas muestran **valores de fábrica del código actual**: la configuración guardada puede reemplazarlos. Una instalación nueva comienza en PAPER, detenida y sin capital asignado. Cada decisión y posición conserva evidencia de la política utilizada.

## 2. Arranque del bot

**PAPER** usa mercado real y fondos simulados; **LIVE** envía órdenes reales a Binance. Entorno y capital autorizado se configuran antes de iniciar. PAPER no necesita credenciales privadas.

La stablecoin de liquidación puede ser **USDT o USDC**, con USDT como referencia predeterminada. Sólo se buscan contratos cotizados y marginados en la moneda elegida. Cambiar de stablecoin no garantiza que existan contratos elegibles.

Al arrancar el backend carga la configuración y recupera posiciones propias persistidas. En LIVE intenta conciliar la cuenta por REST; en PAPER retoma el seguimiento de posiciones abiertas. Restaura cooldowns desde cierres guardados. **El proceso arranca detenido para nuevas entradas**, aunque sigue gestionando posiciones protegidas cuando dispone de datos actuales.

Al pulsar PLAY valida capital y policy, acceso exclusivo a la base, scanner y datos de los cuatro timeframes. Suscribe Active Watch y contratos con posiciones abiertas. Espera datos actuales de todos los contratos suscritos antes de pasar a RUNNING; si falta una validación, no admite entradas.

El **lease** garantiza que un solo proceso tenga ownership operativo de la base. Perderlo bloquea acciones financieras; recuperar una conexión no prueba que siga siendo dueño. Una posición externa tampoco se convierte automáticamente en posición administrada.

STOP detiene nuevas entradas; **no cierra por sí mismo las posiciones existentes**.

### Cambios de perfil con posiciones abiertas

Para cambiar el perfil de riesgo, usá **STOP → Configuración → elegir perfil → Guardar → PLAY**. Guardar policy requiere **STOPPED (Detenido)** y ninguna transición en curso; **PAUSED (Pausado) no alcanza**. PAUSE suspende entradas y conserva scanner/seguimiento; STOP detiene el scanner periódico, descarta oportunidades runtime y mantiene suscritos los símbolos de posiciones propias protegidas. Ambos mantienen su gestión con mercado fresco y ownership válido; no cierran posiciones por sí mismos. STOP no apaga el servidor.

Cada posición conserva en DB su **`policySnapshot` de entrada**, también tras un restart. Cambiar el perfil no recalcula entrada, cantidad inicial/restante, nocional, margen, leverage, riesgo inicial, `plannedRiskUsd`/riesgo actual, SL inicial/actual ni TP. ExitManager usa el snapshot de esa posición para parcial, break-even, trailing y time stop, no la policy global nueva. Estos valores pueden seguir evolucionando por la gestión normal y los precios recibidos mientras el motor está detenido; no se congelan hasta PLAY.

El nuevo perfil define admisión, sizing y techo de leverage de **futuras entradas**, que guardan su propio snapshot. Las posiciones existentes siguen contando frente a los límites actuales: cantidad, margen y riesgo abierto (`plannedRiskUsd`, actualizado por parciales/protección; no se vuelve a calcular como porcentaje del nuevo preset).

- **Moderado → Agresivo:** tres posiciones conservan sus condiciones y pasan a consumir capacidad bajo el máximo de cuatro posiciones y riesgo total del 3% (antes tres y 1,5%). Puede admitirse una cuarta sólo si cumple todos los controles; PLAY no la crea automáticamente ni fuerza leverage 5×.
- **Agresivo → Moderado:** no se liquidan, redimensionan ni mueven stops automáticamente para cumplir el nuevo perfil. Si el riesgo total alcanza/supera el nuevo presupuesto, Risk bloquea todas las nuevas entradas. El máximo de posiciones también impide agregar otra al alcanzarlo. Dirección, estrategia y correlación se comprueban **para cada candidata**: bloquean entradas que consuman un presupuesto agotado, sin imponer necesariamente un bloqueo global a otros grupos con capacidad. Un perfil más restrictivo también puede activar límites de pérdidas/drawdown.

En **PAPER**, PLAY puede dejar el motor RUNNING con entradas bloqueadas por Risk, manteniendo la gestión existente. En **LIVE**, un bloqueo global `RISK_LOCKED` hace fallar el preflight de PLAY (`RISK_UNLOCKED`); las posiciones protegidas siguen gestionadas con el backend activo, aunque el motor continúe detenido para entradas. Cambiar perfil y reiniciar el proceso son operaciones distintas: el recovery conserva snapshots y aplica las precauciones de downtime descritas en la sección 22.

## 3. Universo y scanner

El universo incluye contratos **PERPETUAL**, en estado **TRADING**, cuyo quote asset y margin asset coincidan con la stablecoin elegida. El volumen es el volumen cotizado de las últimas 24 horas.

| Parámetro | Valor de fábrica | Función |
| --- | --- | --- |
| Stablecoin | USDT; admite USDC | Define contratos y liquidación |
| Top N | 50 | Máximo de elegibles para análisis amplio, por volumen; configurable hasta 50 |
| Active Watch / Watch N | 10 | Máximo seleccionado para seguimiento activo; configurable hasta 10 y nunca mayor que Top N |
| Intervalo de scanner | 5 minutos | Renueva universo/ranking; mínimo operativo 1 minuto |
| Volumen mínimo 24 h | 10.000.000 de la stablecoin | Filtro de liquidez |
| Spread máximo | 0,12% | Diferencia bid/ask respecto de su punto medio |
| Residencia en Watch | 10 minutos | Reduce rotación innecesaria |
| Blacklist / whitelist | Vacías | Blacklist excluye; whitelist no vacía restringe símbolos |

Blacklist tiene prioridad sobre whitelist. Precio inválido o bid/ask inutilizables impiden elegibilidad. Funding se filtra más adelante, no en el universo inicial.

| Etapa | Significado |
| --- | --- |
| **Universo** | Todos los perpetuos activos de la stablecoin |
| **Elegibles** | Cumplen precio, volumen, spread y listas |
| **Top N** | Elegibles con mayor volumen, hasta el máximo configurado |
| **Analizados** | Contratos del Top N con datos suficientes para calcular contexto/prioridad |
| **Seguimiento activo** | Hasta Watch N seleccionados para evaluar setups con actualizaciones de mercado |
| **Oportunidades** | Tesis con condiciones de setup que comienzan evaluación; no equivalen a trades |

Los contratos con posiciones abiertas siguen suscritos para gestión; el total de suscripciones puede superar Watch N.

**Watch Priority** suma componentes normalizados entre 0 y 100, con estos pesos:

| Componente | Peso | Referencia actual |
| --- | --- | --- |
| Liquidez | 20% | `25 × log10(volumen / 1.000.000)`, acotado a 0–100 |
| Spread | 15% | `100 × (1 − spreadPct / 0,12)`, acotado a 0–100 |
| Volatilidad | 15% | ATR5m > 0,08% y < 3%: 90; fuera de esa banda y < 5%: 55; resto: 15 |
| Claridad de régimen | 20% | Confidence |
| Proximidad al setup | 20% | Cercanía a condiciones de estrategias habilitadas |
| Funding | 5% | `100 × (1 − abs(funding) / 0,002)`, acotado a 0–100 |
| Actividad de volumen | 5% | `volumeRatio 5m × 60`, acotado a 0–100 |

Se ordena por suma ponderada y desempata por volumen. Durante la residencia conserva contratos que queden a no más de **8 puntos** del corte; completa lugares por ranking. Las escalas de spread/funding de Watch son fijas aunque cambien los filtros.

**Watch Score no es probabilidad de ganar ni es el Score de entrada.** Decide dónde prestar atención.

## 4. Market data y timeframes

| Timeframe | Uso | ¿Debe estar cerrado? | Antigüedad máxima de actualización |
| --- | --- | --- | --- |
| 5m | Disparador, RSI, momentum, volumen y precio de gestión | No en PERSISTENCE; puede ser intrabar | 60 segundos por defecto |
| 15m | Estructura, rango, ATR y stop | No; puede incluir vela abierta | 35 minutos |
| 1h | Tendencia, calidad y correlaciones | Sí | 130 minutos |
| 4h | Contexto direccional mayor | Sí | 9 horas |

Carga **120 velas por timeframe mediante REST** y necesita al menos **60 utilizables**. Sólo 1h/4h excluyen obligatoriamente velas abiertas. El seguimiento activo recibe WS de velas 5m; scanner vuelve a hidratar contexto por REST.

Features incluye EMA20/50, RSI14, ATR14, ROC de cinco velas, volumen relativo, rango, swings, eficiencia direccional y ATR relativo. Con datos faltantes o inválidos no fuerza una señal.

En modo configurable **CANDLE_CLOSE**, el disparador usa 5m cerrada; la ejecución revalida igualmente mercado y precio actuales. En el modo predeterminado el volumen intrabar se ajusta al tiempo transcurrido y sólo es fiable después de **60 segundos**; una vela cerrada ya es fiable. Durante ese primer minuto se utiliza el volumen de la última 5m cerrada, si está disponible; no se extrapolan los primeros segundos.

Datos stale, reconexión en curso o timeframes incompletos bloquean entradas. Una reconexión reconstruye datos y exige nueva confirmación. Sin estructura fresca, trailing SWING conserva el stop confirmado. Los SL/TP LIVE aceptados siguen en Binance; los PAPER dependen del backend y precios actuales.

## 5. Régimen

| Régimen | Condiciones actuales |
| --- | --- |
| TREND_UP | EMA20 > EMA50 en 1h/4h, ambas pendientes EMA20 positivas y calidad suficiente |
| TREND_DOWN | EMA20 < EMA50 en 1h/4h, ambas pendientes negativas y calidad suficiente |
| RANGE | Sin tendencia alineada, pendientes absolutas < 0,25% en 1h y < 0,5% en 4h, percentil ATR < 85 |
| UNCERTAIN | Contexto incompleto/desalineado o tendencia con evidencia débil |

La pendiente compara EMA20 actual con cuatro velas atrás. La claridad actual usa:

`separación = promedio de abs(EMA20 − EMA50) / ATR en 1h y 4h`

`eficiencia = promedio de eficiencia direccional en 1h y 4h`

`calidad = 50 × separación / (1 + separación) + 50 × eficiencia`

La eficiencia es desplazamiento neto dividido por suma de movimientos absolutos de cierre sobre las últimas 21 velas. Calidad queda en 0–100. Una tendencia pasa a UNCERTAIN si separación < **0,20 ATR** o eficiencia < **0,20**. Confidence es esa calidad para contextos válidos; en UNCERTAIN se limita a 40 y con features incompletas vale 0.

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

Cada estrategia debe estar habilitada. HIGH_VOLATILITY bloquea Pullback/Breakout en el selector. Mean Reversion sólo se selecciona en RANGE y **su validación también rechaza HIGH_VOLATILITY**: ninguna de las tres puede ejecutar una nueva entrada en ese contexto.

## 7. Mean Reversion

Busca recuperación de un extremo RSI dentro de un rango. No compra sólo porque RSI esté bajo: observa salida de zona y nueva entrada, arma un extremo y espera recuperación.

| Parámetro | Valor de fábrica |
| --- | --- |
| RSI | Período 14 sobre 5m |
| Sobrecompra / sobreventa | ≥ 75 / ≤ 25 |
| RSI dinámico | Activado |
| SHORT medio / extremo | ≥ 80 / ≥ 85 |
| LONG medio / extremo | ≤ 20 / ≤ 15 |
| Recuperación normal / media / extrema | 5 / 8 / 10 puntos de RSI |
| Recuperación fija si dinámico está desactivado | 5 puntos de RSI |
| Vigencia del extremo | 15 minutos desde armado |
| Cooldown tras cierre | 30 minutos |
| Buffer de stop | 0,35 × ATR15m |
| Target | 2R |

En LONG guarda RSI mínimo; en SHORT, máximo. Un extremo más profundo dentro de zona actualiza extremo y trail dinámico, sin renovar los 15 minutos. Un LONG con mínimo RSI 14 debe recuperar 10 puntos, hasta al menos 24.

Después del disparador exige 15 segundos de persistencia: recuperación vigente, RANGE, precio dentro del rango 15m, stop intacto y R:R actual ≥ 1,5. La evidencia RSI debe seguir dentro de los 15 minutos originales; ese plazo es distinto del TTL de Opportunity.

Con extremos recientes de las cinco velas 15m anteriores a la última:

`stop LONG = min(mínimo reciente − 0,35 × ATR15m, entrada − ATR15m)`

`stop SHORT = max(máximo reciente + 0,35 × ATR15m, entrada + ATR15m)`

`target teórico = entrada ± 2 × distancia al stop`

En Mean Reversion el target se limita al interior del rango, descontando el buffer ATR. Requiere R:R actual ≥ 1,5 y una vela 5m con movimiento de precio a favor de la reversión (cierre sobre apertura LONG, bajo apertura SHORT). RSI solo no habilita una entrada.

| Estado del ciclo RSI | Significado |
| --- | --- |
| WAITING_RESET | Espera salir de zona; no arma un extremo ya existente al iniciar |
| IDLE | Listo para un nuevo cruce hacia sobrecompra/sobreventa |
| EXTREME_ARMED | Guarda el extremo y espera recuperación |
| SIGNAL_TRIGGERED | Cumplió trail RSI; falta confirmar y superar filtros |
| EXTREME_EXPIRED_WAITING_RESET | Venció; debe salir de su zona antes de rearmar |
| POSITION_OPEN | Posición propia abierta; no reutiliza candidato |
| COOLDOWN | Espera tras cierre; luego exige reset |

Régimen incompatible, reinicio o pérdida de contexto invalidan el estado runtime. Perder recuperación resetea confirmación; la continuidad del episodio depende también de conservar el candidato. Consumirlo y volver a espera/reset termina ese episodio.

## 8. Trend Pullback

Busca corrección y recuperación a favor de tendencia. **Sí exige un retroceso histórico observado por el bot**: cercanía a EMA20 no alcanza.

| Condición | Regla de fábrica |
| --- | --- |
| Tendencia 1h/4h | TREND_UP LONG; TREND_DOWN SHORT |
| Estructura 15m | Higher Low LONG; Lower High SHORT |
| Distancia absoluta cierre 15m a EMA20 | ≤ 1,10 × ATR15m |
| Profundidad observada de corrección | ≥ 0,35 × ATR15m |
| Duración hasta recuperación | ≥ 30 segundos; recuperación posterior al inicio |
| EMA50 como fallback estructural | Desactivado; swing estructural requerido |
| Precio 5m frente a EMA20 5m | Por encima LONG; por debajo SHORT |
| ROC5 | Positivo LONG; negativo SHORT |
| RSI14 5m | Referencia de calidad: 48 LONG / 52 SHORT; no bloquea por sí solo |
| Volume pace 5m | Piso 0,10; referencia de calidad 0,35 |
| Stop | Extremo reciente 15m con buffer 0,45 ATR; al menos 1 ATR desde entrada |
| Target | 2,2R |

Higher Low compara mínimos de las cinco velas anteriores a la última con las cinco precedentes; Lower High compara máximos. El cierre 15m debe seguir del lado válido del extremo reciente. Si se autoriza fallback y se desactiva exigir swing, EMA50 puede suplirlo estando del lado favorable.

Mide corrección desde un extremo local observado y exige recuperación posterior de precio/momentum. Descarta traza ante gap de observación > 5 minutos o al cumplir 4 horas desde inicio de corrección. Una profundización nueva exige una recuperación posterior válida.

`stop LONG = min(mínimo reciente − 0,45 × ATR15m, entrada − ATR15m)`

`stop SHORT = max(máximo reciente + 0,45 × ATR15m, entrada + ATR15m)`

Las condiciones deben persistir y se revalidan antes de ejecutar.

## 9. Breakout

Rompe un rango comprimido **a favor de tendencia 1h/4h**, con participación y momentum direccional; evita perseguir una ruptura excesivamente extendida. Expansión ATR, cuerpo y ubicación de cierre graduan calidad, sin constituir tres rechazos adicionales.

| Parámetro | Regla de fábrica |
| --- | --- |
| Rango 15m | Máximo/mínimo de 20 velas anteriores a la última |
| Compresión | Media high−low de últimas 5 del rango / media de las 15 anteriores ≤ 0,85 |
| Dirección | LONG rompe máximo; SHORT rompe mínimo, compatibles con régimen |
| Volume pace 5m | Piso 0,10; referencia de calidad 1,25 |
| Expansión ATR 5m | Referencia de calidad: ATR14 / media de 20 ATR anteriores = 1,05 |
| Cuerpo de vela 5m / rango de vela | Referencia de calidad 0,50 |
| Ubicación direccional del cierre | Referencia de calidad 0,70: LONG cerca de máximo; SHORT cerca de mínimo |
| ROC5 | Acompaña dirección |
| Extensión desde nivel roto | > 0 y ≤ 1,80 × ATR5m |
| Stop | Nivel roto ∓ 0,60 × ATR15m |
| Target | 2,3R |

El nivel roto debe seguir vigente durante confirmación/revalidación. Volver dentro del rango intrabar, perder participación/momentum o exceder la extensión permitida reinicia confirmación; no habilita una entrada mientras esas condiciones fallen y no termina por sí solo la tesis. Un rango/nivel nuevo, invalidación estructural o cierre 5m confirmado de regreso al rango después de la detección sí permiten terminar el episodio. Expansión ATR y fuerza de vela sólo modifican calidad si el trigger sigue vigente.

## 10. Opportunity / episodio

Una **Opportunity representa una tesis de trading**, separada de sus evaluaciones. Ejemplo: **NIGHTUSDT → Trend Pullback → LONG** en una misma tendencia y corrección observadas.

Su identidad distingue entorno, stablecoin, contrato, estrategia y dirección. Su estructura distingue tendencia/retroceso en Pullback, candidato RSI en Mean Reversion y nivel/contexto en Breakout.

En el mismo episodio **no crea nuevas filas aunque cambien UUID de señal o cycleId**. Puede perder confirmación, rearmarse, cambiar score y revalidarse conservando la fila. Mantiene detección, ciclo y vencimiento originales: rearmar no concede otros cinco minutos.

En Breakout la estructura canónica es **régimen + dirección + nivel roto + límites del rango 15m**, normalizados al tick del contrato. El timestamp de inicialización del régimen al reiniciar Node, UUID, cycleId y score no crean estructura nueva. Un cierre 5m de regreso al rango sólo prueba reset si su hora de cierre es posterior a la detección y ya ocurrió; una vela vieja o todavía abierta no sirve. La clave de episodio es determinista y usa el índice único existente, con serialización por tesis y por fila: reintentar un INSERT cuyo resultado fue incierto no genera otra Opportunity.

**Una observación no es una Opportunity nueva.** Cooldown sigue siendo un control de admisión: puede dejar un único resultado terminal de una tesis real, pero siguientes observaciones del mismo episodio no generan filas ni rechazos repetidos. Una fila terminal nunca revive; un episodio estructuralmente nuevo crea otra fila y su propio TTL.

| Estado activo | Significado |
| --- | --- |
| DETECTED | Setup observado o confirmación reiniciada |
| WATCHING | Evaluación, incluso con score insuficiente mientras siga vigente |
| READY | Riesgo/sizing aprobados para avanzar a ejecución |

Termina por ejecución, expiración real, invalidación estructural, contexto incompatible o reset real de estrategia. Rechazos definitivos de admisión/riesgo también pueden dejar resultado terminal. Una fila terminal no se reactiva ni se duplica por el mismo setup: **sólo un episodio nuevo permite otra Opportunity**.

Una ejecución en vuelo conserva ownership del episodio; una observación tardía no reemplaza su señal ni borra el vínculo con la posición.

## 11. Confirmación

Las tres estrategias usan **PERSISTENCE de 15 segundos** por defecto. El reloj comienza cuando el setup completo es válido.

| Estrategia | Qué debe mantenerse |
| --- | --- |
| Mean Reversion | RANGE, evidencia RSI vigente, recuperación, precio dentro del rango, stop válido y R:R ≥ 1,5 |
| Trend Pullback | Tendencia, corrección/recuperación demostradas, swing/distancia, momentum y volumen fiable |
| Breakout | Nivel vigente, ruptura sin exceso de extensión, compresión, participación mínima y momentum direccional |

Todas requieren features numéricas válidas, régimen compatible, ausencia de HIGH_VOLATILITY, stop no atravesado y R:R actual ≥ 1,5.

El piso de participación 0,10 es una salvaguarda operativa contra ausencia de actividad; no representa un umbral de rentabilidad validado. Su efecto debe medirse en PAPER, separado de las referencias de calidad de cada estrategia.

Pérdidas transitorias del trigger, participación bajo el piso, recuperación RSI o features inválidas reinician el reloj. Una variación de calidad que permanece por encima del piso no reinicia confirmación. **Confirmación perdida no significa necesariamente episodio terminado.** Si sobrevive la estructura y la estrategia puede rearmarse dentro del TTL, vuelve a evaluar la misma fila. Reset del candidato RSI, nuevo nivel de ruptura o pérdida real de contexto/estructura pueden terminarla.

Modos configurables: **CANDLE_CLOSE** usa 5m cerrada; **STRUCTURAL**, exclusivo de Pullback, exige estructura favorable y los segundos de persistencia configurados. Una propuesta retenida por batch pierde autorización si su confirmación desapareció o se reinició.

## 12. Score

El score mide calidad heurística entre 0 y 100. **No es probabilidad de ganar.** Se calcula una vez por evaluación con evidencia persistida y se recalcula antes de ejecutar.

| Componente | Máximo |
| --- | ---: |
| Contexto / régimen | 15 |
| Setup | 20 |
| Trigger / momentum | 20 |
| Estructura | 15 |
| R:R | 15 |
| Liquidez / costos | 10 |
| Volumen | 5 |
| **Total** | **100** |

Contexto combina 85% claridad del régimen y 15% adecuación de volatilidad. Liquidez/costos combina 50% liquidez, 30% spread y 20% funding esperado según dirección y horizonte. R:R satura a 3R. Funding favorable no genera un premio ilimitado. Volumen utiliza una saturación gradual sobre su referencia de calidad. Learning ajusta como máximo −2 a +2 puntos y el resultado final se acota a 0–100. Correlación se controla en PortfolioRisk, sin otra penalización en score.

**minScore = 60**. Por debajo, la misma Opportunity puede seguir en evaluación y mejorar mientras conserve su tesis y TTL. Superar el mínimo no evita controles de riesgo ni ejecución. Los pesos son una decisión de diseño, no un ajuste para fabricar operaciones o demostrar rentabilidad retrospectiva.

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

**TTL = 5 minutos** desde detección original. Rearmar no lo renueva. Ranking/candidatos quedan registrados; una revalidación posterior puede rechazar al mejor candidato.

## 14. Risk / portfolio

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

Otros filtros duros: funding absoluto ≤ **0,002** (tasa 0,20% por evento), spread permitido, R:R ≥ **1,5**, distancia al stop entre **0,1% y 15%**, filtros Binance y seguridad de liquidación. Cooldown general de símbolo: **30 minutos** tras cierre.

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

Riesgo solicitado = máximo por trade × todos los multiplicadores. Luego recorta contra límites, margen y brackets. Si riesgo efectivo < **50% del solicitado**, rechaza por presupuesto insuficiente para una entrada significativa. Comprueba también esa fracción tras cuantización y costos PAPER.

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

Fills, fees y saldo se persisten transaccionalmente. SL/TP simulados se evalúan con precios actuales; saltos de precio no presuponen fill perfecto en stop. El modelo usa proxies: no reproduce profundidad, colas o ejecución real con precisión perfecta.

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

**No hay blind retry.** Ante timeout/respuesta ambigua consulta identidad original, órdenes y fills. Una orden persistida no resuelta no se reenvía ciegamente. Incertidumbre, fills faltantes o contabilidad pendiente bloquean entradas.

Protección obligatoria: fill fuera de límites o protección no confirmada disparan intento de cierre de seguridad de exposición propia conocida. Si tampoco confirma cierre, conserva incidente para conciliación; no presume flat.

Reconciliación compara posiciones, órdenes, fills y movimientos con Binance: intervalo de fábrica **30 segundos**, más comprobaciones al iniciar/ejecutar. Posiciones externas son **read-only**: no ajusta stops, no las cierra ni incorpora como autorización propia.

## 19. Exit manager

Cada posición conserva su policy de entrada; cambiar configuración no reescribe automáticamente una posición abierta.

| Estrategia | Target final | Parcial | Break-even | Trailing | Time stop |
| --- | --- | --- | --- | --- | --- |
| Mean Reversion | 2R | A 1R, 50% | Desde 1R | Desde 2R; ATR15m × 2 | > 8 h y R actual < 0,25 |
| Trend Pullback | 2,2R | A 1,5R, 33% | Desde 1,5R | Desde 2R; swing 15m con buffer 0,25 ATR | > 36 h y R actual < 0,25 |
| Breakout | 2,3R | A 1R, 33% | Desde 1R | Desde 1,5R; ATR15m × 2 | > 12 h y R actual < 0,25 |

**R** de gestión es movimiento favorable dividido por distancia inicial entrada–stop. Entrada 100 y stop 98: 1R = 2 unidades de precio; precio 103 = 1,5R. R contable realizado es PnL neto dividido por riesgo monetario inicial.

Parcial ocurre una sola vez respetando filtros. BE lleva stop hacia entrada más buffer de fees: PAPER estima ida/vuelta; LIVE usa estimación conservadora guardada y comisiones conocidas. No garantiza neto cero ante slippage/funding.

Trailing ATR sigue máximo favorable LONG o mínimo SHORT con ATR15m. SWING requiere estructura **actual** y buffer 0,25 ATR; sin ella mantiene stop. También existe R_BASED configurable para proteger escalones de R.

BE y trailing comparan el precio cuantizado al `tickSize` antes de mover protección: sólo sube en LONG o baja en SHORT. Un mismo tick no actualiza posición/orden ni emite eventos. BE aplicado queda persistido en `exitState` (también se reconoce la evidencia anterior en `stopUpdates`) y no se repite tras restart. PAPER revalida la posición bajo bloqueo transaccional; los checkpoints comparten la cola de persistencia para conservar los ajustes concurrentes. El detalle omite los movimientos históricos sin mejora real, conservando su evidencia original en DB.

**Stop sólo mejora, nunca empeora:** sube LONG, baja SHORT. Binance no admite dos STOP close-position del mismo tipo. LIVE valida y cuantiza el reemplazo completo, confirma ownership/cantidad/trigger MARK_PRICE y persiste identidades estables antes de cancelar exclusivamente el STOP propio anterior. Confirma su cancelación por identidad, envía el nuevo STOP y verifica que esté activo. Una cancelación incierta conserva el mismo intent y bloquea otras mutaciones.

Si el STOP anterior ya no está activo y el nuevo es rechazado o no puede confirmarse, inicia inmediatamente un cierre MARKET reduce-only de la cantidad propia restante. No restaura el STOP anterior ni repite un POST ambiguo. El transporte de seguridad tiene un límite de 3 segundos por solicitud y la resolución del mismo identificador un presupuesto total de 3 segundos (derivado del backoff existente 500/1000/1500 ms); la ventana total también incluye persistencia, firma y verificación. Auditoría registra `protectionGapMs`: no es una garantía de latencia bajo fallas de DB/red. Si no puede demostrar fill y flat, queda `MANUAL_REVIEW_REQUIRED`, bloquea entradas y solicita intervención.

Los estados persistentes son PREPARED → OLD_STOP_CANCEL_PENDING → OLD_STOP_CANCELLED → NEW_STOP_SUBMITTING → NEW_STOP_CONFIRMED; fallos pasan por EMERGENCY_CLOSE_REQUIRED → EMERGENCY_CLOSE_SUBMITTING → EMERGENCY_CLOSE_CONFIRMED o MANUAL_REVIEW_REQUIRED. Reconciliation y ejecución comparten un gate exclusivo. Un restart consulta las mismas identidades, nunca repite intents SUBMITTING; si encuentra exposición propia sin hard STOP confirmado prioriza el cierre. `OPEN_PROTECTED` requiere conciliación de posición, STOP, TP y accounting. Health expone `stopReplacements`, la ausencia temporal de STOP y los intents pendientes. Eventos/Actividad y Telegram operativo informan ajustes y fallos sin payloads sensibles.

Modo de fábrica **HARD_TARGET**: TP final. PAPER lo comprueba antes de parcial/BE/trailing; Mean Reversion alcanza target y activación de trailing en 2R, por lo que normalmente cierra por target antes de activar ese trailing.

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

Registra stop updates, parcial, precios/cantidades de fills, fees, funding, PnL bruto/neto realizado, R, MFE, MAE y close reason. MFE es máxima excursión favorable; MAE, adversa. Se observan con precios recibidos y se persisten periódicamente: no reconstruyen perfectamente cada movimiento intratick.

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
| PnL neto realizado | `N = bruto − comisiones + funding` | Toda la generación PAPER/historial propio LIVE, incluidas abiertas | `capital.netPnl` / `realizedPnl`; suma Positions.netPnl | Corte 4 s |
| PnL acumulado | `N + U` | Neto realizado y flotante de las mismas filas/marks | `capital.accumulatedPnl`; AccountingService.snapshot | Mismo corte 4 s |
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
| Drawdown / límite | `(peak observado − patrimonio actual) / peak × 100`, mínimo cero | Curva patrimonial con flotante, no sólo cierres | `capital.drawdownPct`; FinancialAccounts.peakEquity, financialMetrics | Corte contable; peak persistido |

La base `riskBasis` es capital operativo cuando reinversión está ON; con OFF se limita además por capital inicial. Los presets, filtros y sizing no se modifican por esta presentación. Si falta `plannedRiskUsd`, PortfolioRiskEngine conserva su fallback histórico conservador del **5% del nocional**; una posición sin stop confirmado no se presenta como riesgo cero ni habilita entradas. Protección/parciales reducen riesgo sin contabilizar por sí mismos un PnL realizado.

**Capital asignado, PLAY y continuidad financiera:** `allocatedCapital` es la autorización base guardada en `Configurations.policy`, no el patrimonio actual ni un depósito. `authorizedCapital` es esa base más la reinversión permitida de ganancias netas realizadas y confirmadas. La política de fábrica es reinversión **ON (`AUTOMATIC`)**; `OFF` mantiene el techo asignado y limita además la base de riesgo por el capital inicial. `initialBotEquity` no es un campo de la API: su equivalente real es `capital.initialEquity`, persistido en `FinancialAccounts.initialEquity`.

Con capital inicial/asignado **98** y resultado neto **−3**, patrimonio realizado y operativo son **95**, si la cuenta respalda ese importe y no hay flotante. El máximo por operación del **0,50%** se calcula sobre 95: **0,475 USDT**, antes de multiplicadores y límites de admisión. Los presupuestos propios total, direccional, estrategia, símbolo y correlación usan esa misma `riskBasis`; sizing convierte el riesgo autorizado y la distancia al stop en nocional/cantidad, y elige el leverage mínimo compatible con margen disponible y límites. Daily/weekly usan el patrimonio al comienzo del período UTC y drawdown el peak observado, persistidos: no se reemplazan por 95 al pulsar PLAY. Si los −3 ocurrieron en el mismo día iniciado en 98, la pérdida diaria es **3,0612%** y supera el límite Moderado de **2%**: ese lock legítimo impide entradas/PLAY aunque exista capital operativo. La exposición externa tiene límites adicionales sobre el patrimonio de la cuenta completa.

Si el resultado neto realizado sube a **+7**, el patrimonio es **105**: con ON la autorización y el capital operativo pueden llegar a **105**; con OFF siguen limitados a **98**. Si esos +7 son únicamente flotantes, no amplían la autorización ni el capital realizado. Con patrimonio/operativo **95** y margen reservado/utilizado **20**, el cash libre y margen disponible son **75**, siempre que Binance no imponga un límite menor. `cashFreeCapital` y `availableCapital` son distintos: el primero es capital realizado menos reservas; el segundo aplica también pérdidas flotantes, margen utilizado y disponibilidad de cuenta.

El modal PLAY presenta capital asignado, autorizado actual, patrimonio propio, capital operativo, base de riesgo, margen reservado y margen disponible desde el mismo `capital` de `/api/overview`; no reconstruye esas cifras desde la configuración. Incluye la política de reinversión y fecha del corte. Si falta contabilidad o la valoración es provisional, muestra ausencia/estimación explícita. Son cifras del último corte: el preflight vuelve a verificar la seguridad al iniciar.

**Restricción adicional de PLAY LIVE vigente:** `liveReadiness` exige que el capital **asignado** completo esté respaldado por equity Binance y que `max(0, allocatedCapital − usedMargin)` no supere su disponible. Por eso, si la cuenta Binance completa baja de 98 a 95, PLAY puede bloquearse por `ALLOCATED_CAPITAL`, aunque la base operativa calculada sea 95. Si hay respaldo adicional suficiente en la cuenta, puede iniciar, pero Risk/sizing siguen limitados por el patrimonio propio. Este requisito de arranque no convierte la asignación en fondos propios ni fue cambiado por la corrección del modal.

**STOP → PLAY y backend restart → PLAY** conservan `FinancialAccounts.initialEquity`, peak, baselines UTC, reinversión y locks; recuperan el neto, fees y funding desde las posiciones propias persistidas. Reservas y disponibilidad se recalculan desde posiciones restantes y el saldo actual de cuenta. No borran pérdidas, no restauran 98, no crean otra generación. Guardar otra asignación sólo cambia autorización; tampoco resetea patrimonio. Un reset PAPER explícito sí inicia otra generación; no es parte de PLAY ni existe un reset LIVE equivalente en este flujo.

| Posición / Historial | Campo y fórmula / DB | Fuente UI y frecuencia |
| --- | --- | --- |
| Entry, quantity inicial / restante | Positions.entryPrice, quantity, remainingQuantity; entrada confirmada y salidas deducidas | `positions[]`; mismo corte 4 s; detalle `/api/positions/:id` con corte propio |
| Current / flotante | Último precio PAPER recibido; LIVE exchangeSnapshot.markPrice/unrealizedPnl de REST. Flotante sólo restante | `currentPrice`, `unrealizedPnl`, `priceAsOf`; mismo corte de filas/resumen |
| Nocional / margen | PAPER `entry × remaining`, dividido por leverage para margen; LIVE REST usa nocional/margen actuales. Tamaño inicial separado en thesis.initialExecution | `notional`, `margin`, `initialExposure` / `currentExposure`; corte 4 s |
| Riesgo USD / SL / TP / leverage | plannedRiskUsd/currentStop/stopPrice/targetPrice/leverage persistidos; SL inicial separado del actual | Filas y detalle; corte 4 s / gestión confirmada |
| R actual mostrado | `(Position.netPnl + flotante) / initialRiskUsd` | `currentR`; **resultado económico con costos/parciales**, no R de activación de gestión |
| R de gestión | Movimiento favorable del precio / distancia inicial entry–stop | ExitManager; reglas del snapshot de entrada, cada tick fresco; sin cambios de estrategia |
| Historial: resultado / R | Position.netPnl; `netPnl / initialRiskUsd` persistido | `/api/history`, 20 filas por página y filtros en DB; refresco por corte del overview, con asOf propio |
| Historial: entry / exit | Entrada confirmada; salida final. Media ponderada de salidas/parciales disponible por separado en detalle | Positions.entryPrice/exitPrice, Fills.price/quantity; filas cerradas |
| Historial: fees / funding / motivo / leverage | Totales de toda la posición, closeReason normalizado según último stop; leverage inicial de thesis.initialExecution cuando disponible | Detalle `/api/positions/:id`: mismo corte DB para Position/Orders/Fills/Events; se refresca cada corte del overview |

**Día UTC y semana:** día comienza 00:00 UTC; semana, lunes 00:00 UTC. En rollover se toma **el último patrimonio observado** como baseline, no se inventa una cotización exacta de medianoche durante downtime. Peak es máximo observado por accounting, no máximo intratick garantizado. Locks diarios/semanales se conservan hasta su rollover; un reset PAPER explícito inicia otra generación. En LIVE, las cifras de cuenta incluyen externas mientras patrimonio/capacidad propios se separan; USDT/USDC agregados en la vista de cuenta son aproximación USD 1:1. Comisiones en otros activos conservan moneda nativa y conversión auditable; si faltan fills/valuación, el neto exacto queda pendiente, sin tratar costo desconocido como cero.

**Precisión:** se calcula con Number sin redondear importes a centavos; Position/Fill monetarios se persisten como DECIMAL(30,12), balances/FinancialAccounts con 8 decimales y R realizado con 8. `toFixed` de cantidades/filtros sirve para cuantizar ejecución, no para acumular PnL a 2 decimales. La UI redondea dinero a 2 decimales: sumar filas ya redondeadas puede diferir del total redondeado hasta aproximadamente `0,005 × número de filas` más el redondeo del total. El checker de desarrollo `accounting-invariants.assertAccountingInvariants()` usa un corte PAPER congelado, tolerancia monetaria mínima **0,000001 USDT** (o el presupuesto acumulado de almacenamiento de balance, `0,000000005 × movimientos`, si es mayor) y tolerancia adicional `remainingQuantity × 10^-12` al reconstruir riesgo/margen desde precios DECIMAL. Detecta doble fee/fill/funding, diferencias de neto, cash, flotante, reservas y riesgo; no corre en cada tick, no repara DB.

## 22. Restart / recovery

| Estado al reiniciar | Comportamiento actual |
| --- | --- |
| Opportunity activa | Fila/historial permanecen; confirmación runtime no vuelve como ejecutable. Mantenimiento aplica TTL; nuevas observaciones comprueban estructura/reset |
| Candidato RSI / traza Pullback | Runtime: requiere nueva observación/reset/confirmación; no reconstruye retroceso válido sólo desde historial |
| Posición propia abierta | Recupera y sigue símbolo; LIVE contrasta Binance, PAPER retoma con precio fresco |
| SL/TP LIVE | Siguen en Binance; verifica identidad/protección; ausencia/ambigüedad bloquean entradas |
| SL/TP PAPER | Conserva registros simulados; el primer precio fresco no genera fills. Sólo retoma automáticamente si la evidencia del intervalo descarta SL/TP, parcial, BE, trailing y time stop; de lo contrario requiere revisión |
| Trailing / parcial / BE | Retoma stop, ajustes, parcial y extremos persistidos; SWING necesita estructura fresca |
| Cooldown | Restaura desde cierres/policy; además controla cooldown general al decidir |
| Execution intent | Consulta órdenes/fills por identidad; no reemplaza incertidumbre con otra entrada |

Vuelve **STOPPED para entradas**, requiere PLAY. Posiciones propias protegidas siguen bajo gestión. Checkpoints de excursiones se guardan normalmente cada 30 segundos; corte abrupto puede perder observaciones aún no persistidas.

En PAPER se restauran cantidad restante, stop actual, target, parcial, BE/trailing y MFE/MAE persistidos antes de suscribirse a los símbolos. El primer precio WS fresco no produce cierres, parciales, ajustes ni funding retroactivo. Estar dentro de los niveles al regresar no basta: `paper-recovery` verifica cobertura desde `exitState.lastObservedAt`, con velas públicas **Futures CONTRACT_PRICE de 1 minuto cerradas** y el rango acumulado de la vela WS fresca de 5 minutos para el extremo todavía abierto. Esos rangos son cotas conservadoras: pueden incluir precios anteriores al intervalo, pero nunca se usan para inventar orden intrabar ni precios de ejecución. Sólo una prueba de **ningún nivel relevante alcanzado** permite retomar desde el siguiente precio fresco. Si hay cruces posibles, timestamps/velas ausentes, cobertura incompleta, error REST o más de 24 horas de historial requerido, mantiene `MANUAL_REVIEW_REQUIRED` en `exitState.recovery`. Reevalúa a lo sumo una vez por minuto; no genera un evento o UPDATE por tick. También detecta gaps de observaciones mayores que el umbral de frescura WS, aunque Node no haya reiniciado.

**Resolver revisión PAPER:** el detalle y la tabla ofrecen una acción explícita. **Continuar desde el estado actual** conserva cantidad, SL/TP y snapshot de entrada; registra la decisión y retoma con el próximo tick fresco, sin fills ni funding retroactivos. **Cerrar posición ahora** usa un único cierre PAPER, con precio fresco y el modelo normal de costos/slippage, identificado como `PAPER_RECOVERY_MANUAL`. Cada acción exige sesión autenticada, ownership de DB, identidad de la revisión y precio fresco; se serializa por símbolo. Los períodos de funding vencidos durante la interrupción se registran como omitidos, sin valuarlos con el precio actual.

Una revisión PAPER pausa **sólo la posición afectada**: sigue visible como `OPEN_PROTECTED`, consume margen, riesgo y cupo; el símbolo permanece ocupado y no admite otra entrada. No agrega un bloqueo global de entradas: las restantes oportunidades siguen sujetas al estado del motor y a los límites actuales de cartera. Las otras posiciones continúan gestionándose. La lógica de conciliación/resolución LIVE no utiliza este mecanismo; Binance conserva su papel de fuente de verdad.

El transporte de velas usa el socket `ws` con timeout de handshake y listener de error conservado hasta cerrar; watchdog/reconnect pertenecen a MarketService. Los errores de transporte y payload se manejan localmente; fallos inesperados de aplicación conservan su diagnóstico. Una excepción global o rejection sin boundary registra clase, mensaje y stack sanitizados, contexto de mercado/ownership y último estado financiero disponible; inicia un único shutdown con salida de error. No se continúa ejecución financiera después de ese fallo.

`backend/logs/backend.jsonl` conserva logs del proceso; `backend/logs/process-incidents.jsonl` registra fallos globales de manera síncrona sin depender de MySQL. `/health` incluye `processStartedAt`, `uptimeSeconds` y el último incidente de proceso anterior, además de engine, mercado, DB, lease, accounting, execution y posiciones. Los logs no reconstruyen incidentes anteriores a su activación.

`decisionPersistence` distingue conectividad MySQL de persistencia de trazabilidad. Un fallo de lectura/transición autoritativa de Opportunity o Decision marca `DEGRADED` inmediatamente; no se crea una tesis usando un caché como reemplazo de una lectura fallida. Un fallo aislado de timeline opcional marca `WARNING`; otra escritura fallida antes de recuperarse demuestra indisponibilidad y marca `DEGRADED`. La observación fallida impide nuevas entradas de ese símbolo en esa evaluación; la gestión de posiciones continúa. Cada operación sólo se recupera al completarse correctamente en el mismo contexto. El primer error registra excepción/stack, entidad, operación, símbolo, estrategia, ID, código DB y retryability; repeticiones equivalentes se cuentan con un resumen cada 30 segundos y una recuperación explícita, sin imprimir SQL ni payloads completos. `systemHealth` y el resumen de sistema exponen la degradación aunque MySQL siga `CONNECTED` y Engine `RUNNING`.

Si la actualización del dashboard falla o pasan 15 segundos sin respuesta válida, el frontend conserva los últimos datos pero muestra **Sin conexión / Estado desconocido**, último estado conocido y hora de actualización. Bloquea controles y solicitudes operativas hasta recuperar una respuesta actual, sin asumir RUNNING ni STOPPED.

Recuperar datos/base no prueba ejecución LIVE resuelta: exige ownership, cuenta, fills, protección y contabilidad confirmados. Incidentes financieros pueden requerir intervención y nuevo inicio manual.

## 23. Learning

Usa **posiciones propias cerradas del motor actual**, con PnL/R válidos. Separa entorno, stablecoin y generación PAPER; excluye externas/trades técnicos como evidencia. LIVE excluye fees/fills pendientes.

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
5. Persiste 15 segundos y confirma; Opportunity conserva episodio. **Score 74**.
6. Batch/revalidación/cooldown/Risk aprueban. Capital **1.000 USDT**, stop **2%**, techo riesgo **0,5% = 5 USDT**.
7. Sin multiplicadores, nocional aproximado `5 / 0,02 = 250 USDT`. Con Score 74, calidad `(74 − 55) / 35 ≈ 0,543`: si los demás factores son 1, solicita **2,71 USDT de riesgo** y **135,71 USDT de nocional** antes de presupuestos, costos y cuantización.
8. A entrada **2.000 USDT**, cantidad antes de cuantizar ≈ **0,0679 ETH**. Margen suficiente a 1×; no usa necesariamente máximo 3× del perfil Moderado.
9. Confirma fill/post-fill risk; SL alrededor de **1.960**, TP de **2.088** (2,2R), sujetos a filtros/niveles reales.
10. A **2.060** (1,5R) intenta parcial 33% y BE con buffer. Desde **2.080** (2R) un swing fresco puede mejorar trailing.
11. Remanente cierra por trailing o TP. Guarda fills, fees, funding, PnL neto, R y causa; entra cooldown y aporta muestra a Learning.

Los 5 USDT eran un techo, no necesariamente riesgo concedido. Cualquier control puede terminar en NO TRADE; una salida también puede ocurrir antes de parcial o directamente por target.

## 25. Resumen visual

**Universo → Elegible → Top N → Active Watch → Setup → Confirmación → Opportunity → Score → Ranking → Risk → Sizing → Entry → Protection → Position Management → Exit → Accounting.**

La fila Opportunity comienza a guardarse durante confirmación; la línea muestra el recorrido conceptual hacia evaluación completa.

**En cualquier punto puede terminar en NO TRADE.**

## Referencia técnica opcional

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

Checks documentales: `npm run docs:check` y `git diff --check`. Identificador técnico persistido de estrategia: `3.1`; producto: Trading Bot V3.

## Base de datos y credenciales

Hay un único mecanismo canónico: **npm run db:init**. Crea las tablas e índices finales y una configuración PAPER detenida; ejecutarlo de nuevo es idempotente. No elimina datos ni transforma silenciosamente esquemas incompatibles. El arranque verifica el esquema: no lo altera. El usuario inicial se crea mediante **npm run setup**; si existe, conserva su acceso.

Las 13 tablas son: Users, ExchangeCredentials, TelegramConfigurations, Configurations, FinancialAccounts, RiskStates, MarketSnapshots, Opportunities, Decisions, Positions, Orders, Fills y Events. Órdenes/fills tienen relación con posiciones y decisiones con oportunidades. Los importes financieros usan DECIMAL y la contabilidad modifica saldos en transacciones. No se guarda cada tick.

Binance y Telegram se configuran en **Conexiones**. Las claves se cifran con AES-256-GCM usando APP_MASTER_KEY; el navegador recibe únicamente máscara y estado. No se devuelve el secreto guardado. Cambiar o eliminar Binance exige motor detenido y ausencia de exposición LIVE; probar conexión sólo lee Binance. LIVE exige su autorización explícita y controles de cuenta. La sesión usa cookie HttpOnly, SameSite=Strict y Secure cuando se sirve por HTTPS; las escrituras verifican origen y cabecera de aplicación.

No cambies APP_MASTER_KEY de una instalación existente: impediría descifrar sus credenciales. Conservá los secretos fuera del repositorio. Telegram admite selección de eventos importantes y nunca notifica cada tick.

## Responsabilidad de cada pantalla

- **Centro de mando:** estado, PLAY/STOP, capital operativo, riesgo, scanner, posiciones y salud.
- **Mercados:** universo, elegibles, analizados, Active Watch y evidencia de contexto.
- **Oportunidades:** una fila por tesis; calidad, setup, plan, cronología y vínculo a posición.
- **Portafolio:** capital y resultados del modo configurado, fees/funding, historial y resultados por estrategia. Las estadísticas con menos de 50 operaciones se identifican como muestra insuficiente.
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

El objetivo de seguridad es conservar evidencia y controlar la exposición ante fallos. Un test aprobado no garantiza disponibilidad de Binance, Internet, MySQL, Windows o hardware. Tampoco garantiza el precio de ejecución de un STOP. El orden de prioridad es protección, identidad única de operaciones, persistencia, conciliación y admisión de nuevas entradas. Los cambios de esta sección no cambian estrategias, Score, porcentajes de Risk, sizing ni políticas de SL/TP.

### Fuentes de verdad y fronteras de fallo

| Etapa | Verdad / persistencia | Runtime / operación Binance | Fallo antes, durante y después |
| --- | --- | --- | --- |
| Scanner y mercado | Datos públicos; MarketSnapshots para contexto, no fills | Universe, libros OHLC, frescura y suscripciones REST/WS | Antes: sin candidato; durante: no usar datos incompletos; después: revalidar frescura al decidir |
| Opportunity | Opportunity y su episodio/historial | Confirmación y mapas de tesis | Antes: no entrega; durante: fallo de persistencia bloquea esa evaluación; después: restart conserva historia y exige observación nueva |
| Decision | Decision y vínculo a Opportunity | Batch, score y handoff serializado | Antes: ningún intent; durante: no sustituir DB fallida por caché; después: no reutilizar una tesis terminal |
| Portfolio / sizing | FinancialAccounts, RiskStates, Positions y política canónica | Estado de cartera, plan y validación posterior al fill | Antes: rechazar plan; durante: revalidación final; después: cantidad/precio reales cambian el chequeo, no se inventan fills |
| ENTRY intent | Order con clientOrderId único antes de POST; Position provisional | Execution exclusivo; POST MARKET | Antes: DB falla, cero POST; durante: SUBMITTING ambiguo bloquea; después: consultar la identidad original, nunca reemitir a ciegas |
| ACK y fills | Binance order/userTrades; Order y Fill con identidad exchange | Lookup/poll, deduplicación de evidencia | Antes: ACK no prueba fill; durante: parcial sigue pendiente; después: replay no suma cantidad, fee o PnL dos veces |
| Position | Exposición Binance contrastada con fills propios y Position | Cantidad/lado/margen reales; OPEN_UNPROTECTED o OPEN_PROTECTED | Antes: no apropiarse de exposición externa; durante: incertidumbre bloquea entradas; después: status protegido requiere ambas protecciones y evidencia |
| SL / TP inicial | Order propia y protección nativa confirmada por REST | Algo STOP_MARKET / TAKE_PROFIT_MARKET closePosition, MARK_PRICE | Antes: ENTRY todavía puede dejar exposición; durante: ventana acotada de confirmación; después: ambos permanecen en Binance sin Node. La política actual exige ambos |
| Partial | Intent PARTIAL, fills y cantidad restante | MARKET reduceOnly; exclusivo por ejecución | Antes: verificar restante/estado; durante: ambigüedad bloquea repetición; después: fills confirmados restauran partialTaken aunque se haya perdido el UPDATE del flag |
| BE / trailing | Stop/exits/snapshot persistidos después de confirmar | ExitManager necesita ticks; reemplazo de STOP | Antes: conservar STOP anterior; durante: saga persistida; después: restart continúa con las identidades existentes |
| SL_REPLACE | Estados de saga y Orders propias | Cancelar y confirmar anterior; crear y confirmar nuevo | Antes: sin cancel confirmado no crear; durante: falta de nuevo hard STOP requiere cierre de seguridad; después: flat simultáneo termina sin crear STOP para exposición inexistente |
| Close / emergencia | Intent CLOSE y userTrades propios | MARKET reduceOnly; gate contra otro CLOSE activo | Antes: demostrar ownership y exposición; durante: resolver el mismo intent; después: flat solo no inventa fill, motivo o resultado financiero |
| Fees | Comisión nativa por Fill y evidencia histórica de conversión | Valoración eventual con reserva conservadora existente | Antes: no sumar monedas distintas; durante: conservar fee nativa; después: completar valoración sin duplicar el fill |
| Funding LIVE | Binance income + eventos confirmados persistidos | Consultas paginadas; identidad incomeType + tranId | Antes: no estimar pago LIVE; durante: no confirmar historial truncado; después: conservar pagos ya probados aunque REST deje de devolverlos |
| Accounting | Fórmulas de AccountingService / FinancialAccounts | Corte de presentación y límites de cartera | Antes: base canónica; durante: fallo impide entradas; después: equity = initial + net realizado + floating; net = gross - fees + funding |
| Reconciliation | REST firmado + Orders/Fills/Positions y evidencia durable | Una sola promise y gate de execution | Antes: no confiar sólo en estado runtime; durante: ninguna entrada contra snapshot viejo; después: resolver flags actuales, preservar lastError histórico |
| Restart / ownership | Named lock MySQL, intents y snapshots financieros | Heartbeat y verificación inmediata antes de cada mutación y de firma | Antes: segundo propietario no opera; durante: pérdida de autoridad bloquea; después: backend arranca STOPPED para entradas y recupera gestión propia |

No existe transacción atómica que abarque MySQL y Binance. Un POST ya enviado puede completarse después de un timeout o pérdida de lease. El mecanismo de seguridad es el intent durable y su resolución; clientOrderId por sí solo no es una garantía global de deduplicación para órdenes ya terminales. Tampoco se afirma fencing absoluto del exchange con un named lock SQL. La prueba real de dos procesos y conexiones congeladas requiere un entorno aislado adicional.

### Protecciones y límites offline

Una posición OPEN_PROTECTED debe tener STOP y TP nativos propios confirmados. Cerrar el navegador, perder Node o perder Internet no elimina esas órdenes del exchange. Esto no asegura que Binance pueda ejecutarlas durante un incidente del propio exchange. Trailing local, BE, partial dinámico y time stop dependen del backend y de información fresca. Al volver, se reconcilian órdenes, exposición y fills; no se reconstruyen acciones o fills imaginarios del intervalo.

La recuperación de una ENTRY desnuda confirmada solicita cierre reduce-only sólo cuando fills, lado y cantidad demuestran exposición propia y no existe ENTRY/PARTIAL/CLOSE ambiguo o actividad ajena. Una creación SL/TP incierta no impide ese cierre si no hay hard STOP confirmado: conserva la identidad de la protección pendiente y bloquea entradas hasta resolverla. Un CLOSE previo incierto conserva su identidad y bloquea otro MARKET. Si faltan fills/ownership, exige resolución; no cierra una exposición que podría ser ajena. Si Internet, DB o autoridad financiera desaparecen entre ENTRY y SL, no puede garantizarse un tiempo máximo físico hasta protección/cierre. Esta limitación impide declarar INV-4 como garantía absoluta. El margen ISOLATED reduce exposición de cuenta, sin eliminar ese riesgo.

Los cambios manuales observables de leverage/margin respecto del snapshot de entrada generan LIVE_POSITION_CONFIGURATION_CHANGED. Se conserva la protección y se bloquean entradas; conciliaciones posteriores no adoptan silenciosamente la nueva configuración como autorización. El contrato inactivo sigue pudiendo consultarse para conciliación; las nuevas ENTRY exigen TRADING. Que Binance permita un cierre durante HALT, mantenimiento o delisting depende de su estado real y no se certifica con mocks.

### Estados, retry y recuperación

```mermaid
stateDiagram-v2
  [*] --> STOPPED: backend / restart
  STOPPED --> STARTING: PLAY explícito / preflight
  PAUSED --> STARTING: PLAY explícito
  STARTING --> RUNNING: todos los gates actuales PASS
  STARTING --> STOPPED: guard esperado / estado previo STOPPED
  STARTING --> DEGRADED: fallo o incertidumbre real
  RUNNING --> PAUSED: pausa explícita
  RUNNING --> STOPPED: STOP explícito
  RUNNING --> DEGRADED: WS / ejecución / infraestructura
  RUNNING --> RECONCILING: mismatch o fallo de conciliación
  RECONCILING --> DEGRADED: blocker prolongado / timeout
  RECONCILING --> RUNNING: sesión autorizada + preflight completo seguro
  DEGRADED --> RUNNING: incidente auto elegible + preflight completo seguro
  DEGRADED --> STOPPED: START fallido reconciliado / PLAY manual pendiente
  DEGRADED --> PAUSED: ejecución histórica resuelta / PLAY pendiente
```

STARTING es un estado real del motor; PREFLIGHT/MARKET/FAILED son fases de startup. RECOVERING/RECOVERED son diagnósticos, no permisos independientes. MANUAL_REVIEW_REQUIRED se utiliza en posiciones/sagas y diagnóstico de conciliación. Un restart requiere PLAY manual según la política actual; recuperar un incidente transitorio de una sesión RUNNING previamente autorizada puede ser automático. STOP, cambio de contexto, lease perdido, auth inválida, contradicción financiera y ownership conflictivo no se convierten en autorización automática.

Durante PREFLIGHT, starting/startup identifica el intento, pero el estado persistido conserva el anterior. STARTING se persiste después de confirmar preflight, antes de cargar mercado. Si la espera normal de conciliación vence antes, conserva el estado previo sin crear DEGRADED por esa espera; desde STOPPED permanece STOPPED. Un guard esperado posterior también restaura el estado previo, que puede ser STOPPED, PAUSED o DEGRADED.

Los incidentes elegibles incluyen WS stale, ejecución temporal pendiente luego confirmada, conciliación transitoria, deadlock/lock-wait y fallos normales de conectividad/scanner. Siempre se comprueban nuevamente DB, lease, cuenta, modo, capital, Risk, execution, fills, protecciones, estado de mercado, revisión de ejecución y epoch de la sesión. La resolución de una orden tras START_FAILED puede devolver STOPPED listo para PLAY; no fuerza RUNNING ni necesita scanTimer de una sesión que nunca inició.

Frecuencias: mantenimiento configurable por POSITION_RECONCILIATION_MS (default 30 s), watchdog de mercado 1 s, handshake WS 4 s, frescura por MARKET_WS_STALE_MS (default 60 s), reconnect exponencial 15 s a 300 s y reciclado configurable (default 3 h). REST ordinario tiene tres intentos de lectura y deadline de 12 s; operaciones de la saga de seguridad utilizan presupuestos más cortos. Timeout de POST lleva a lookup, no a otro POST. Rate limit comparte cooldown entre consultas y escrituras; respeta Retry-After cuando existe y utiliza espera conservadora en ausencia de header. Una prohibición 418 puede durar más que ese fallback: no se presume que expiró.

La conciliación con promise bloqueada se identifica después de 180 s como RECONCILIATION_TIMEOUT y mantiene el gate. Liberarlo por timer permitiría operar mientras la tarea anterior todavía modifica evidencia. Si la dependencia nunca responde, corresponde intervención operativa, no recuperación ficticia. Los timers se serializan y los ticks pendientes se condensan por símbolo; wake-up no reproduce cientos de ticks históricos. Un salto de reloj hacia atrás invalida frescura; un salto significativo al firmar fuerza sincronización de tiempo.

### Matriz de fallos y evidencia

PASS significa que pasó la regresión aislada correspondiente, no que se interrumpió producción. NOT TESTED significa que falta el experimento indicado. La suite reproducible es npm run chaos. Archivo R: resilience-chaos.test.js; I: resilience-infrastructure.test.js; C: resilience-crash.test.js; O: live-operational-recovery.test.js; S: live-start-order-safety.test.js; SL: stop-replacement.test.js / stop-idempotency.test.js; A: accounting-invariants.test.js / live-commissions.test.js; P: process-crash.test.js / paper-recovery-evidence.test.js.

| Fallo / momento | Riesgo y antes de la auditoría | Comportamiento final / esperado | Test y resultado |
| --- | --- | --- | --- |
| Internet sin posición | Datos viejos / entrada insegura | Frescura y conciliación bloquean; recupera sesión autorizada al validar | I/O: PASS; corte real NOT TESTED |
| Internet con posición protegida | Gestión local ausente | Native SL/TP permanecen; no simular trailing/BE/partial | R/S/P: PASS de preservación; outage exchange NOT TESTED |
| Internet antes ENTRY / DB intent falla | Order sin evidencia | Cero POST antes del intent | R/C: PASS |
| Timeout después de ENTRY POST | Orden duplicada | Un POST; resolver mismo ID tras restart | R/C: PASS |
| Corte durante SL / TP | Exposición sin protección completa | Confirmación acotada; cierre de seguridad según evidencia/policy | R/A/SL: PASS; indisponibilidad física prolongada NOT TESTED |
| Corte durante SL_REPLACE | STOP antiguo cancelado | Nuevo STOP confirmado o cierre seguro; intent ambiguo no se repite | SL/C: PASS |
| Corte durante partial / close | Exceso de cierre / doble acción | ReduceOnly, cantidad real y mismo intent | R/C/SL: PASS |
| Corte conciliación / funding | Estado falso o pago perdido | Gates retenidos, retry y pagos durables preservados | R/I/O: PASS |
| Node muere antes POST | Intent pudo ser enviado | Mantiene incertidumbre sin rePOST a ciegas | C: PASS, Node real abrupto con ledger/venue fake |
| Node muere después aceptación / ACK | ACK perdido | Recupera identidad original sin nuevo POST | C: PASS para ENTRY/SL/TP/PARTIAL/CLOSE/SL_REPLACE |
| Restart ENTRY sin SL o entre SL y TP | Sólo identificaba OPEN_UNPROTECTED | Cierre seguro de exposición propia demostrada según policy existente que exige ambos; SL presente no se cancela antes del cierre | R: PASS |
| GET preflight / LIVE deshabilitado | Conciliación compartía recuperación con acciones financieras | Diagnóstico no inicia reemplazos, cierres ni cancelación de huérfanas; maintenance autorizado conserva acciones de seguridad | R: PASS |
| Restart después partial | Flag partialTaken podía faltar | Restaurar flag desde fills PARTIAL; no ejecutar otra parcial | R: PASS |
| Crash durante accounting | Sumas repetidas | Reconstrucción idempotente desde fills/fees/funding confirmados | R/A: PASS lógico; crash real InnoDB NOT TESTED |
| Power loss / reboot | Host y supervisor ausentes | Native protection; MySQL/backend supervisados; STOPPED tras restart | C/S: PASS lógico; host real NOT TESTED |
| Sleep / hibernación / reloj | Timers y datos atrasados | Frescura inválida, resync, coalescing y reconciliación | I/P: PASS parcial; Windows sleep real NOT TESTED |
| HTTP 500/502/503/504 | API inaccesible / resultado POST ambiguo | GET bounded retry; POST sólo resolución | I/R: PASS; variantes reales exchange NOT TESTED |
| 503 definitivo / -1008 / auth POST | Se convertían rechazos en uncertainty durable | Rechazo explícito persistido; validar ausencia con historia/fills; sólo rechazo transitorio puede recuperar sesión, auth exige intervención | R/O: PASS; HTTP status faltante conserva uncertainty |
| 429 / 418 / flapping | Cooldown de escrituras insuficiente | Cooldown común + Retry-After; sin tormenta de POST | I/O: PASS; ban real prolongado NOT TESTED |
| API key / permiso / IP / signature | Lectura/escritura denegada | Error específico, entradas bloqueadas y alerta auth acotada | I: PASS; permiso real de envío no certificado por GET |
| Clock +5/+30/-30 s / -1021 | Timestamp inválido | Sync server time, tres intentos acotados, sin retry storm | I: PASS |
| DNS REST / WS | Infraestructura ausente | Error recuperable; native protection preservada | I/P: PASS en mocks; DNS host real NOT TESTED |
| WS timeout / drop / payload inválido | Crash / pérdida de datos | Listener de error permanece, watchdog y REST hydrate | P/I: PASS |
| WS duplicado / fuera de orden / stale | Precio viejo aceptado como fresco | Rechazar E repetido/anterior; CONNECTED no basta | I: PASS |
| REST vs WS | Snapshot incompatible | WS sólo mercado; REST + fills propios para ejecución; gate único | O/R: PASS; matriz completa de latencias NOT TESTED |
| Fills 37 + 42 + 21 | FILLED prematuro / suma incorrecta | Estados parciales, dedupe, cantidad acumulada real | R/A: PASS; matching exchange real NOT TESTED |
| ENTRY termina después de restart / terminal parcial | Se comparaba cantidad antigua antes de fills; sólo FILLED permitía confirmar | Primero resolver fills propios y cantidad inicial; terminal EXPIRED/CANCELED con fill demostrado conserva estado real y confirma exposición protegida | R: PASS |
| Exposición difiere un lote | Tolerancia de stepSize y flags previos podían conservar CONFIRMED | Comparación con fills propios, tolerancia numérica; mismatch actual bloquea sin atribuir causa externa | R: PASS |
| Duplicate / out-of-order userTrades | DB dedup pero sumas duplicadas | Dedupe antes de qty/PnL/fees; contradicción bloquea | R/I: PASS |
| ACK repetido | Dos Orders | clientOrderId durable y unique local; resolver original | R/C: PASS |
| Order lookup NOT_FOUND | Confundir ausencia con no-fill | Más evidencia / espera / manual review; no rePOST | R/S/O: PASS |
| ENTRY filled + SL falla | Posición desnuda | Reintento/confirmación acotados y emergency close verificable | A/R: PASS condicional a infraestructura disponible |
| TP falla con SL | Severidad distinta de falta de SL | Mantener verdad: SL existe; policy actual exige ambos y ruta de seguridad | A/S: PASS; no se relajó policy |
| TP cierra durante SL_REPLACE | STOP para posición flat / error fantasma | Terminar CLOSED con evidencia; no nuevo STOP | SL: PASS |
| Partial simultánea con SL/TP | Sobre cierre | Gates + reduceOnly + exposición REST; no quantity negativa | SL/O: PASS aislado; todos los interleavings NOT TESTED |
| DB OPEN / Binance FLAT | Inventar motivo de cierre | Resolver órdenes y fills propios; manual si falta evidencia | A/S/R: PASS |
| Binance OPEN / DB CLOSED / externas | Apropiación o exposición ignorada | Exposure importada sólo lectura; bloquear conflictos | O/S: PASS de gates; escenarios nuevos exhaustivos NOT TESTED |
| Órdenes externas | Cancelación ajena | Identidad y vínculo local obligatorios; no cancel-all global | SL/O: PASS |
| MySQL down / pool exhausted / timeout | Estado financiero no persistible | Bloquear nuevas acciones, preservar órdenes nativas, conciliar al volver | R/I/O: PASS fake; MySQL real NOT TESTED |
| DB write después Binance | POST duplicado | Intent original precede POST; ACK perdido se recupera | R/C: PASS |
| Deadlock / lock wait | Retry financiero doble / recovery manual innecesario | Revalidar sesión automáticamente; nunca repetir POST por retry SQL | R/O: PASS fake; deadlock real NOT TESTED |
| Disk full / logger roto | Logger podía impedir shutdown | Logging no financiero tolerante; status DEGRADED y shutdown único | I/P: PASS; disco host real NOT TESTED |
| Disco DB lleno | No puede guardarse intent / protección | No admitir entradas; DB recovery antes de reautorizar | R: PASS lógico; disco InnoDB real NOT TESTED |
| RSS / heap / listeners / timers | Caches por símbolos retirados | Soltar caches y timers; muestras de memoria/handles/loop | I + soak corto: PASS; 24/72 h NOT TESTED |
| CPU pressure / event loop lag | Datos atrasados | Medir p95/p99, bloquear stale; no replay de ticks | Soak mide; presión CPU del host NOT TESTED |
| Unhandled exception / rejection / callback | Continuar en estado desconocido | Journal sanitizado, shutdown único y exit de error | P/I: PASS, child Node real |
| Lease expiry / viejo proceso revive | HELD runtime stale | Verificación SQL antes de mutación y firma; intents contra replay | I: PASS fake; fencing absoluto exchange no se promete |
| Dos backends | Doble autoridad | Uno obtiene named lock; otro no admite finanzas | I: PASS fake; dos backends MySQL reales NOT TESTED |
| Latencia 100/500 ms/2/10 s | Datos poco frescos / POST en vuelo | Deadline/frescura y resultado incierto; sin retry financiero ciego | I/O: PASS parcial; sweep completo NOT TESTED |
| Navegador cae / refresh / varias pestañas | UI como control financiero | Backend independiente; gates y exclusión en backend | S/SL: PASS de serialización; carga multitab prolongada NOT TESTED |
| Doble PLAY / CLOSE / CLOSE ALL | Doble intent / resultado global engañoso | START_BUSY y exclusivos; resultado CLOSE ALL por posición | S/SL: PASS de casos existentes; faults exhaustivos CLOSE ALL NOT TESTED |
| Rollover UTC diario/semanal / DST | Reset patrimonial incorrecto | Baselines UTC; hora local sólo presentación | A/P: PASS de contabilidad existente; soak cruzando todos los rollovers NOT TESTED |
| HALT / delisting / filters | Cache TRADING inválida / cantidad rechazada | Revalidar cache, TTL 5 min, invalidar por rechazo; leer inactivos para conciliar | I: PASS; delisting/HALT real NOT TESTED |
| Cambio manual leverage/margin | Adoptar configuración no autorizada | Blocker persistente respecto del snapshot inicial; native protections conservadas | R: PASS |
| Liquidation distance después de gestión | STOP/policy sin suficiente distancia | Chequeos existentes de plan/post-fill; no se modificó Risk | Tests de Risk: PASS; cambios dinámicos extremos NOT TESTED |
| Funding online/downtime/restart | tranId global podía omitir pago / history acortada borraba total | incomeType + tranId, paginación y suma de pagos durables | I/R: PASS |
| Fee USDT/BNB/otras | Mezclar monedas / perder accounting | Native fee intacta + conversión histórica/reserva existente | A: PASS |
| History >7 días / 1000 filas | Conciliación semanal podía fallar/truncarse | Ventanas <7 días, subdivisión y límite acotado; incompleto bloquea | I: PASS, intervalo 21 días |
| Blocker resuelto / error START histórico | Mensaje stale / dependencia imposible de timers | currentSafety separado; resolución sin forzar RUNNING | S/O + frontend: PASS |
| Alertas con DB o Internet caídos | Notificación puede no salir del host | No esperar Telegram en finanzas; monitor externo necesario | I: PASS eventos; entrega externa durante outage NOT TESTED |

### Invariantes y alcance de los tests

| Invariante | Evidencia reproducible | Límite de la afirmación |
| --- | --- | --- |
| INV-1 intents equivalentes | Gates de ejecución/CLOSE/saga; R/SL | Testear más interleavings y DB real |
| INV-2 no ENTRY incierta | pendingWhere, livePreflight, canResumeLiveSafely; S/O | Health no reemplaza gate del POST |
| INV-3 posición protegida o resolución | REST SL/TP + estados persistidos; A/R/SL | Sin API/DB no puede imponerse transición física |
| INV-4 no desnuda indefinidamente | Confirmación acotada y cierre recuperable; A/R/SL | Condicional a DB/lease/Binance accesibles; garantía absoluta FAIL |
| INV-5 fill único | Identidad única + uniqueTrades; R/I/A | Contradicción se bloquea, no se repara |
| INV-6 cantidad no negativa | Ledger restante y assertions; R/A/SL | No certificar exchange matching con fake venue |
| INV-7 no sobre cierre | reduceOnly + exposición actual; SL/R | Concurrency real exchange NOT TESTED |
| INV-8 SL sólo mejora | Saga/quantización/idempotencia existentes; SL | Policy de trailing no se modificó |
| INV-9 no apropiación externa | IDs propios, Position managedByBot y exposición; O/SL | Exposición contradictoria exige intervención |
| INV-10 accounting | assertAccountingInvariants PAPER; LIVE fees/fills/funding nativos; A/R | Checker PAPER no se presenta como checker LIVE universal |
| INV-11 un propietario | named lock y verify(); I | Dos procesos reales/fencing exchange NOT TESTED |
| INV-12 restart sin ENTRY | initialize STOPPED + preflight; C/S | Restart puede necesitar cierre de seguridad de exposición propia |
| INV-13 timeout no retry ciego | R/C para seis purposes | POST en vuelo no se puede cancelar sólo con Promise.race |
| INV-14 blocker resuelto no stale | currentSafety + historical startup; S/O | Snapshot tiene hora; no es autorización perpetua |
| INV-15 RUNNING y gates | Start/recovery comunes + validación final; S/O | Etiqueta RUNNING sola no autoriza una orden; nuevo fallo puede aparecer entre snapshots |

El harness usa FaultInjector con seed y puntos deterministas, FakeVenue stateful y servicios reales de ejecución/conciliación. Los faults disponibles son NETWORK_DOWN, REST_TIMEOUT, WS_DROP, DB_DOWN, DB_DEADLOCK, ORDER_TIMEOUT_AFTER_ACCEPT, PARTIAL_FILL, DUPLICATE_FILL, OUT_OF_ORDER_FILL, PROCESS_CRASH, RESTART, LEASE_LOSS, STALE_MARKET, RATE_LIMIT y AUTH_FAIL. La disponibilidad de un injector no prueba todas las combinaciones posibles. C ejecuta procesos Node que terminan abruptamente antes de POST, después de aceptación y después del ACK; el venue/ledger persiste fuera del repo. Esto prueba la identidad durable, no la durabilidad de InnoDB ante corte eléctrico.

### Chaos y soak sin acceso financiero productivo

```powershell
npm run chaos
npm run soak -- --hours=6
npm run soak -- --hours=24
npm run soak -- --hours=72
npm run soak:live-mock -- --hours=24 --seed=47
npm run soak:live-mock -- --hours=72 --seed=47
```

Los tres comandos escriben resultados en directorios nuevos del TEMP del sistema, fuera del repositorio; no cargan .env/credenciales productivas ni arrancan el servidor productivo. Soak PAPER usa velas públicas Binance reales, MarketService y openPaper/closePaper/assertAccountingInvariants con DB en memoria y probes sintéticos. No certifica el scanner completo ni el pool MySQL real. LIVE mock usa Execution/BinanceService, conciliación y venue simulado; no envía órdenes al exchange. El fault PROCESS_CRASH del loop mock simula pérdida de ACK; la salida abrupta real está en la suite C.

El resumen registra duración, checks, violaciones, RSS/heap min/max, CPU, handles, delay p95/p99, transiciones de salud, errores REST/WS y conciliaciones según el modo. samples.jsonl conserva evolución, no sólo un máximo. Sin tráfico o checks suficientes, indica NOT_TESTED; una violación genera FAIL. Los faults inyectados que se resuelven correctamente se cuentan como escenarios esperados. La DB en memoria y las operaciones sintéticas están identificadas expresamente. Un soak de minutos sólo habilita PASS_SHORT_SOAK. Antes de aprobación de semanas, hacen falta 24/72 h estables, rollovers UTC y pruebas reales de restart/DB/ownership en infraestructura aislada.

### Health, alertas y runbook

/health diferencia currentSafety, reconciliation y recoveryBlocker actuales de startup.lastError / lastStartError históricos. Incluye PID/start/uptime, DB/lease/ownership, mercado y frescura, accounting, execution, posiciones, timers/retry, Risk, cooldown Binance, logging y métricas de memoria/CPU/event loop/pool. Logging degradado puede coexistir con DB conectada: no se transforma un error de log en incertidumbre de órdenes. No expone claves, firmas, tokens o SQL.

GET /api/live/preflight usa conciliación sin acciones de seguridad Binance: no inicia reemplazos, emergency close ni cancelación de órdenes huérfanas. Puede persistir evidencia contable propia; readOnly describe operaciones del exchange, no una transacción SQL read-only. La gestión periódica ya autorizada puede continuar independientemente del diagnóstico. Con LIVE deshabilitado, estos pasos de recuperación no envían escrituras Binance.

| Lo que muestra | Qué hace el backend | Intervención correcta |
| --- | --- | --- |
| DEGRADED | Bloquea entradas; mantiene gestión propia y native protection cuando puede verificarla | Leer currentSafety y componente; preservar evidencia. No resetear DB ni usar PLAY repetidamente como reparación |
| RECONCILING | Consulta Binance/DB; gate único; retry o timeout explícito | Esperar retry si recuperable; intervenir si timeout/manual review/evidencia contradictoria |
| ORDER_UNCERTAIN | Busca el client ID original y fills; no nuevo intent equivalente | No repetir CLOSE/ENTRY ni cancelar a ciegas. Revisar símbolo/purpose/último lookup/próximo retry |
| Startup.lastError antiguo, currentSafety sin blocker | Error conservado como historia | Guiarse por estado actual; si STOPPED listo, PLAY explícito ejecuta preflight. No asumir que el error sigue activo |
| DB DOWN / LEASE_LOST | Sin autoridad financiera; native protections no se cancelan | Restaurar DB/ownership; nunca levantar otro proceso sin revisar lease. Lease recuperado requiere START manual |
| MARKET STALE | Invalida entradas, reconecta/hidrata y recupera sesión elegible | Revisar conectividad/retry; CONNECTED sin frescura no es evidencia suficiente |
| POSITION_UNPROTECTED / SAFETY_CLOSE_FAILED | Prioriza resolución/cierre seguro si hay evidencia; bloquea entradas | Incidente crítico: verificar posición/órdenes directamente en Binance y evidencia antes de cualquier acción manual |
| RECONCILIATION_TIMEOUT | Conserva el gate de una tarea que puede seguir ejecutándose | Diagnosticar dependencia atascada; no liberar flags manualmente |
| LIVE_POSITION_CONFIGURATION_CHANGED | Conserva snapshot autorizado y gestión/protección; bloquea nuevas entradas | Contrastar cambio manual en Binance con autorización original; no modificar DB para ocultarlo |
| LIVE_EXPOSURE_EVIDENCE_MISMATCH | Cantidad Binance no coincide con fills propios; conserva evidencia y bloquea gestión financiera sobre exposición no atribuida | Esperar conciliación si falta un fill reciente; si persiste, investigar órdenes propias/externas. Un stepSize completo no es tolerancia de redondeo |

Eventos críticos y transiciones notifican sin esperar Telegram en callbacks financieros. Auth y timeout de conciliación tienen motivos específicos; eventos repetidos de auth se limitan. El observer conserva idempotencia/throttle de mensajes. Telegram necesita red y sus configuración/evidencia en DB: si esas dependencias caen, no se promete entrega inmediata. Un monitor externo que observe el backend/host/DB es necesario para detectar caída total y alertar fuera del mismo dominio de fallo.

Límite del SDK binance-api-node 0.13.10: sendResult descarta HTTP status/headers en errores JSON. El adapter respeta Retry-After cuando está disponible y un plazo explícito de ban en el mensaje -1003; usa cooldown conservador si falta evidencia. Las variantes 503 se clasifican como rechazo definitivo sólo cuando HTTP 503 y el mensaje exacto están presentes. Sin status se conserva uncertainty. Los tests de headers inyectados no certifican que el SDK los conserve; preservar metadata HTTP completa sigue pendiente de una sustitución/adaptación de transporte verificada, sin monkey-patching global ni inferencia por snapshots concurrentes.

### Deployment y aceptación LIVE

La instalación Windows auditada tenía MySQL80 Running/Automatic, sin acciones de recuperación de servicio configuradas y sin servicio/tarea de supervisión identificada para Node. npm start no es un supervisor. Recomendación para este entorno: servicio Windows mediante WinSW, cuenta dedicada, dependencia de MySQL80 y reinicios demorados 30/60/120 s; MySQL con recuperación de servicio y backend esperando DB mediante el supervisor. Configurar arranque automático del backend conserva la política STOPPED/reconciliation/PLAY, nunca una nueva autorización LIVE. El frontend compilado se sirve desde el backend; no requiere mantener un navegador abierto. No se instaló ni cambió supervisión.

Revisar espacio libre, crecimiento de logs, backups y restore verificados de MySQL. El logger tolera fallo de escritura, pero no elimina la necesidad de capacidad/retención de disco. No se borra historia financiera para recuperar espacio. Soak largo no debe ejecutarse en producción con fault injection ni utilizar sus credenciales/DB.

Para declarar LIVE preparado: no P0 conocidos abiertos, P1 mitigados, invariantes y chaos aprobados, restart/ownership/DB probados, accounting consistente y soak 24/72 h estable. Faltando supervisor, monitor externo, pruebas de infraestructura o soak largo, el resultado es **NO CERTIFICADO PARA SEMANAS AUTÓNOMAS** aunque npm test/build/doctor/docs:check pasen. Doctor valida instalación, no certifica esta resiliencia. Los fixes de backend en disco requieren una ventana autorizada de despliegue; no quedan activos en un Node ya iniciado.

Referencias oficiales contrastadas: [General Info USD-M](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/general-info), [Trade USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade), [Account USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/account), [Market Data USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data), [Conexión WS USD-M](https://developers.binance.com/en/docs/products/derivatives-trading-usds-futures/websocket-market-streams/Connect), [WinSW configuración](https://github.com/winsw/winsw/blob/v3/docs/xml-config-file.md). Binance documenta resultados POST desconocidos; restricciones de closePosition/reduceOnly y retención/ventanas de historia; estas restricciones se contrastan con el SDK instalado y se reflejan en los gates y tests, sin certificar envío real con consultas GET.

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

Regresiones: `backend/test/manual-binance-intervention.test.js`, incluidas en `npm test` y `npm run chaos`, usan valores sanitizados del cierre ZROUSDT 17, replay/restart, fallos de persistencia, parciales, aumento, reversal, evidencia insuficiente, cleanup propio, accounting y recuperación con gates. No utilizan DB ni órdenes LIVE productivas. El frontend prueba etiquetas y origen en un navegador aislado. La documentación oficial de [Trade USD-M](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade) define userTrades/query order/algo orders y cancelación individual; no se presume que todas las protecciones desaparecen en todo tipo de cierre.
