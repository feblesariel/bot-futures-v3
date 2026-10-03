# Trading Bot V3

Binance Futures y evaluación de Market Making Spot. Futuros mantiene su operación PAPER/LIVE. Market Making funciona exclusivamente en SHADOW/PAPER.

## Inicio rápido

Ejecutá los comandos desde la raíz del proyecto. Necesitás **Node.js 20 o superior**, npm y MySQL instalado y en ejecución.

### 1. Instalar dependencias

```bash
npm install
```

El comando instala también las dependencias de backend y frontend.

### 2. Preparar la base de datos y la configuración

```bash
npm run setup
```

Seguí las indicaciones en una terminal interactiva. Setup crea `backend/.env` si falta, genera los secretos iniciales, prepara la base y el usuario técnico MySQL, aplica las migraciones, compila el frontend y ejecuta la verificación final. Para crear la base y otorgar permisos puede pedir credenciales de un administrador MySQL.

### 3. Crear el usuario inicial

El mismo `setup` solicita usuario/email y contraseña de la aplicación si todavía no existe un usuario. La contraseña debe tener **al menos 12 caracteres**. Si ya existe, conserva el acceso y omite su creación. Este usuario de login es distinto del usuario técnico MySQL.

Si la instalación ya tiene configuración y usuario, podés aplicar el esquema y recompilar con:

```bash
npm run migrate
npm run build
```

### 4. Iniciar Trading Bot V3

```bash
npm start
```

Dejá esa terminal abierta. El servidor sirve la API y la interfaz compilada; iniciar el servidor no activa nuevas entradas de trading. Para operar, iniciá sesión, configurá Futuros y utilizá PLAY.

### 5. Abrir la aplicación

Abrí **http://localhost:3003** e iniciá sesión con el usuario creado. Si cambiaste `PORT` en `backend/.env`, utilizá ese puerto.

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

Documentación canónica del flujo productivo de Futuros, verificada contra el código el **2 de octubre de 2026**. Las tablas muestran **valores de fábrica del código actual**: la configuración guardada puede reemplazarlos. No se consultó una cuenta ni una base de datos operativa para afirmar sus valores particulares. Cada decisión y posición conserva evidencia de la política utilizada.

## 2. Arranque del bot

**PAPER** usa mercado real y fondos simulados; **LIVE** envía órdenes reales a Binance. Entorno y capital autorizado se configuran antes de iniciar. PAPER no necesita credenciales privadas.

La stablecoin de liquidación puede ser **USDT o USDC**, con USDT como referencia predeterminada. Sólo se buscan contratos cotizados y marginados en la moneda elegida. Cambiar de stablecoin no garantiza que existan contratos elegibles.

Al arrancar el backend carga la configuración y recupera posiciones propias persistidas. En LIVE intenta conciliar la cuenta por REST; en PAPER retoma el seguimiento de posiciones abiertas. Restaura cooldowns desde cierres guardados. **El proceso arranca detenido para nuevas entradas**, aunque sigue gestionando posiciones protegidas cuando dispone de datos actuales.

Al pulsar PLAY valida capital y policy, acceso exclusivo a la base, scanner y datos de los cuatro timeframes. Suscribe Active Watch y contratos con posiciones abiertas. Espera datos actuales de todos los contratos suscritos antes de pasar a RUNNING; si falta una validación, no admite entradas.

El **lease** garantiza que un solo proceso tenga ownership operativo de la base. Perderlo bloquea acciones financieras; recuperar una conexión no prueba que siga siendo dueño. Una posición externa tampoco se convierte automáticamente en posición administrada.

STOP detiene nuevas entradas; **no cierra por sí mismo las posiciones existentes**.

## 3. Universo y scanner

El universo incluye contratos **PERPETUAL**, en estado **TRADING**, cuyo quote asset y margin asset coincidan con la stablecoin elegida. El volumen es el volumen cotizado de las últimas 24 horas.

| Parámetro | Valor de fábrica | Función |
| --- | --- | --- |
| Stablecoin | USDT; admite USDC | Define contratos y liquidación |
| Top N | 30 | Máximo de elegibles para análisis amplio, por volumen; configurable hasta 50 |
| Active Watch / Watch N | 8 | Máximo seleccionado para seguimiento activo; configurable hasta 10 y nunca mayor que Top N |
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

En modo configurable **CANDLE_CLOSE**, el disparador usa 5m cerrada; la ejecución revalida igualmente mercado y precio actuales. En el modo predeterminado el volumen intrabar se ajusta al tiempo transcurrido y sólo es fiable después de **60 segundos**; una vela cerrada ya es fiable.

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

`target = entrada ± 2 × distancia al stop`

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
| RSI14 5m | ≥ 48 LONG; ≤ 52 SHORT |
| Volume pace 5m | ≥ 0,35 veces, ajustado al tiempo y fiable |
| Stop | Extremo reciente 15m con buffer 0,45 ATR; al menos 1 ATR desde entrada |
| Target | 2,2R |

Higher Low compara mínimos de las cinco velas anteriores a la última con las cinco precedentes; Lower High compara máximos. El cierre 15m debe seguir del lado válido del extremo reciente. Si se autoriza fallback y se desactiva exigir swing, EMA50 puede suplirlo estando del lado favorable.

Mide corrección desde un extremo local observado y exige recuperación posterior de precio/momentum. Descarta traza ante gap de observación > 5 minutos o al cumplir 4 horas desde inicio de corrección. Una profundización nueva exige una recuperación posterior válida.

`stop LONG = min(mínimo reciente − 0,45 × ATR15m, entrada − ATR15m)`

`stop SHORT = max(máximo reciente + 0,45 × ATR15m, entrada + ATR15m)`

Las condiciones deben persistir y se revalidan antes de ejecutar.

## 9. Breakout

Rompe un rango comprimido **a favor de tendencia 1h/4h**, con volumen, expansión ATR y vela convincente; evita perseguir una ruptura excesivamente extendida.

| Parámetro | Regla de fábrica |
| --- | --- |
| Rango 15m | Máximo/mínimo de 20 velas anteriores a la última |
| Compresión | Media high−low de últimas 5 del rango / media de las 15 anteriores ≤ 0,85 |
| Dirección | LONG rompe máximo; SHORT rompe mínimo, compatibles con régimen |
| Volume pace 5m | ≥ 1,25 veces, ajustado al tiempo y fiable |
| Expansión ATR 5m | ATR14 actual / media de 20 ATR anteriores ≥ 1,05 |
| Cuerpo de vela 5m / rango de vela | ≥ 0,50 |
| Ubicación direccional del cierre | ≥ 0,70: LONG cerca de máximo; SHORT cerca de mínimo |
| ROC5 | Acompaña dirección |
| Extensión desde nivel roto | > 0 y ≤ 1,80 × ATR5m |
| Stop | Nivel roto ∓ 0,60 × ATR15m |
| Target | 2,3R |

El nivel roto debe seguir vigente durante confirmación/revalidación. Volver dentro del rango o cambiar el nivel termina el episodio. Pérdidas transitorias de volumen, expansión ATR o fuerza de vela pueden reiniciar confirmación sin cerrar por sí solas la tesis, si conserva estructura.

## 10. Opportunity / episodio

Una **Opportunity representa una tesis de trading**, separada de sus evaluaciones. Ejemplo: **NIGHTUSDT → Trend Pullback → LONG** en una misma tendencia y corrección observadas.

Su identidad distingue entorno, stablecoin, contrato, estrategia y dirección. Su estructura distingue tendencia/retroceso en Pullback, candidato RSI en Mean Reversion y nivel/contexto en Breakout.

En el mismo episodio **no crea nuevas filas aunque cambien UUID de señal o cycleId**. Puede perder confirmación, rearmarse, cambiar score y revalidarse conservando la fila. Mantiene detección, ciclo y vencimiento originales: rearmar no concede otros cinco minutos.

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
| Breakout | Nivel vigente, ruptura sin exceso de extensión, compresión, expansión ATR, volumen y vela direccional |

Todas requieren features numéricas válidas, régimen compatible, ausencia de HIGH_VOLATILITY, stop no atravesado y R:R actual ≥ 1,5.

Pérdidas transitorias de momentum, volumen, expansión ATR, recuperación RSI o features reinician el reloj. **Confirmación perdida no significa necesariamente episodio terminado.** Si sobrevive la estructura y la estrategia puede rearmarse dentro del TTL, vuelve a evaluar la misma fila. Reset del candidato RSI, nuevo nivel de ruptura o pérdida real de contexto/estructura pueden terminarla.

Modos configurables: **CANDLE_CLOSE** usa 5m cerrada; **STRUCTURAL**, exclusivo de Pullback, exige estructura favorable y los segundos de persistencia configurados. Una propuesta retenida por batch pierde autorización si su confirmación desapareció o se reinició.

## 12. Score

El Score resume calidad operativa; se recalcula con condiciones actuales y se acota a 0–100.

| Componente | Peso / efecto actual | Evaluación |
| --- | --- | --- |
| Régimen | Hasta 14 puntos | Separación/eficiencia |
| Setup | Hasta 12 | Calidad específica de estrategia |
| Estructura | Hasta 12 | Swings, espacio y contexto |
| Momentum | Hasta 10 | Recuperación, ROC, RSI o fuerza de vela |
| Volumen | Hasta 8 | Ritmo frente a media |
| Liquidez | Hasta 9 | Volumen, notional del primer nivel y actividad |
| Volatilidad | Hasta 8 | ATR relativo y, en Breakout, expansión |
| R:R | Hasta 12 | R:R actual / 3, saturado al máximo |
| Spread | Hasta 7 | Escala fija: máximo a 0; cero desde 0,12% |
| Funding | Hasta 4 | Costo según dirección, horizonte e intervalo |
| Correlación | Penalización hasta 4 | Desde correlación absoluta 0,70, resta `abs(correlación) × 4` |
| Learning | −5 a +5 | Evidencia histórica del contexto |

Los diez componentes positivos tienen techo de **96 puntos**; correlación resta y Learning ajusta. No son doce porcentajes que sumen 100. Funding favorable conserva el máximo sin premio ilimitado. Liquidez del Score excluye spread; el proxy de desempate del ranking sí lo incorpora.

Por defecto las calidades son dinámicas: Pullback evalúa profundidad, duración, cercanía EMA, estructura y recuperación; Breakout, compresión, extensión y fuerza; Mean Reversion, extremo RSI, distancia EMA, espacio en rango y recuperación. Volumen usa saturación gradual. Si se desactiva score dinámico, setup/estructura/momentum/volumen/volatilidad se fijan en 70.

**minScore = 70 de fábrica. Score 70 no significa 70% de probabilidad de ganar.**

Por debajo no ejecuta. Puede permanecer WATCHING, registrar el motivo y mejorar mientras sobreviva el episodio y no venza. Superar 70 no salta confirmación, ranking ni riesgo.

## 13. Batch / selección

Continúa el **batch de 3 segundos** desde la primera señal confirmada que programa decisión. Compara la última evaluación de cada tesis; no ejecuta necesariamente la primera que llega.

1. Score mayor.
2. R:R mayor.
3. Liquidez mayor, con proxy volumen/spread.
4. Spread menor.
5. Funding absoluto menor.
6. Símbolo y estrategia como desempates deterministas.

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
| Fee por fill | 0,04% del nocional, en entrada y salidas |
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

**Stop sólo mejora, nunca empeora:** sube LONG, baja SHORT. LIVE confirma protección nueva antes de retirar anteriores.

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

## 22. Restart / recovery

| Estado al reiniciar | Comportamiento actual |
| --- | --- |
| Opportunity activa | Fila/historial permanecen; confirmación runtime no vuelve como ejecutable. Mantenimiento aplica TTL; nuevas observaciones comprueban estructura/reset |
| Candidato RSI / traza Pullback | Runtime: requiere nueva observación/reset/confirmación; no reconstruye retroceso válido sólo desde historial |
| Posición propia abierta | Recupera y sigue símbolo; LIVE contrasta Binance, PAPER retoma con precio fresco |
| SL/TP LIVE | Siguen en Binance; verifica identidad/protección; ausencia/ambigüedad bloquean entradas |
| SL/TP PAPER | Registros simulados; evalúa precios actuales, sin fills inventados del período apagado |
| Trailing / parcial / BE | Retoma stop, ajustes, parcial y extremos persistidos; SWING necesita estructura fresca |
| Cooldown | Restaura desde cierres/policy; además controla cooldown general al decidir |
| Execution intent | Consulta órdenes/fills por identidad; no reemplaza incertidumbre con otra entrada |

Vuelve **STOPPED para entradas**, requiere PLAY. Posiciones propias protegidas siguen bajo gestión. Checkpoints de excursiones se guardan normalmente cada 30 segundos; corte abrupto puede perder observaciones aún no persistidas.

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
| Ajuste Score | −5 a +5 puntos |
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

## Market Making

Proveedor **pasivo** de liquidez en Binance Spot. Busca cotizar por debajo y por encima de un fair value cuando el spread remunera fees, selección adversa e inventario. Puede permanecer en **NO QUOTE**; actividad y rentabilidad son cosas distintas.

### Modos y primeros pasos

- **SHADOW:** observa mercado real, genera quotes hipotéticas y mide touches, fills conservadores y resultados hipotéticos. Cero órdenes Binance.
- **PAPER:** simula ejecución, inventario y accounting propios. No toca capital, riesgo, posiciones ni Learning Futures.
- **LIVE:** fuera de esta versión. `MARKET_MAKING_LIVE_ENABLED=false` por defecto; cambiarlo a true tampoco implementa ni autoriza órdenes reales. No existe un cliente de escritura Spot en este módulo.

En **Market Making → Panel**, PLAY inicia descubrimiento y observación. En **Configuración**, seleccioná un mercado observado y un presupuesto simulado; detené el módulo antes de guardar. El presupuesto se expresa en USDT equivalentes y se convierte a la moneda quote sólo con una referencia pública fresca. El inventario inicial 50/50 es una dotación simulada, no una compra ni una conversión de activos personales.

El capital y mercado de una simulación ya inicializada quedan ligados a su inventario. No se reasignan ni se resetean al editar configuración. SHADOW y PAPER conservan balances separados. **STOP** bloquea nuevas quotes, cancela las simuladas y conserva el inventario; no lo liquida. Restart conserva fills y balances, cancela quotes anteriores y exige PLAY manual. No reproduce trades perdidos durante la desconexión.

### Mercado, fair value y confianza

El scanner filtra contratos Spot TRADING con LIMIT_MAKER y pares de stablecoin contra fiat u otra stablecoin. Los activos preferidos son configurables; ningún símbolo se presupone existente. Se realiza un prefiltro de hasta 32 pares y se observan hasta seis; V1 cotiza **un mercado seleccionado por vez**. La selección inicial considera spread y actividad; la evaluación continua utiliza mediana, P10/P90, profundidad, volatilidad y edge neto sostenible.

Feeds públicos WS: depth diff de 100 ms y aggTrade. REST se limita a metadata, prefiltro, snapshot inicial de 100 niveles y resync. El libro verifica secuencias, expone los mejores 20 niveles y se invalida ante gaps, cruces, stale o pérdida de cobertura. No hay polling REST continuo de books; detenido no mantiene conexiones ni timers de mercado.

Fair value combina referencias válidas: **mid directo peso 4**, **microprice peso 3**, **media de VWAP de cinco niveles por lado peso 1**, y **referencia sintética peso 4** cuando existe una referencia de dos precios fresca. Son pesos iniciales explicables: prioridad al precio directo y una referencia externa; microprice aporta presión local y profundidad tiene menor influencia para evitar que niveles lejanos dominen. La referencia sintética sólo valora precios: no ejecuta conversiones.

Confianza 0–100: base 35 + frescura hasta 20 + consistencia hasta 15 + profundidad hasta 10 + disponibilidad de referencias 5/10 + spread hasta 5, menos penalización de volatilidad hasta 15. Profundidad se normaliza contra 100 USDT equivalentes cuando hay valoración. **No es probabilidad de ganar.** Referencias divergentes, stale o confianza baja impiden cotizar.

### Quotes, inventario y riesgo

`edge neto = spread capturable − 2 × fee maker − costo inventario − buffer adverse selection − buffer ejecución`

También se exige edge positivo por lado tras cuantizar precio/cantidad. El P10 observado debe conservar el edge mínimo; un ensanchamiento fugaz no basta. Fair offset incorpora volatilidad y skew; JOIN acompaña el mejor nivel e IMPROVE permite sólo un tick con edge suficiente. Las quotes permanecen maker, sin cruce ni conversión automática a taker. Binance utiliza [LIMIT_MAKER para órdenes pasivas](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/trading-endpoints); esta versión sólo las simula.

| Factory V1 | Valor / finalidad |
|---|---|
| Presupuesto inicial / máximo | 0 / 1.000 USDT equivalentes; asignación explícita |
| Quote por lado | 2%, permitido 1–5%; reducción por inventario/cautela |
| Fees sin evidencia privada | mínimo 10 bps maker y 10 bps taker, estimadas |
| Edge neto / buffers | 3 / adverse 8 / ejecución 2 bps |
| Inventario objetivo / blando / duro | 50 / 60 / 70%; límite inferior simétrico |
| Desvío direccional máximo | 20 puntos porcentuales del objetivo |
| Órdenes abiertas | 2, sin leverage |
| Pérdida diaria / drawdown | 2% / 3%; hard limits propios |
| Confianza / dispersión | mínimo 65 / máximo 20 bps |
| Volatilidad cautelosa / pausa | 10 / 20 bps en ventana corta de 5 s |
| Markout adverso máximo | promedio de 5 s: −5 bps |
| Stale book / flujo trades | 3 s / 60 s |
| Observación previa | 60 s y al menos 20 muestras |
| Repricing | 3 ticks o fair 5 bps; mínimo 5 s; edad máxima 30 s |
| Reemplazos | máximo 12 por minuto; luego pausa |
| Cola / participación / reposo | 1,5 × cantidad delante / 25% del flujo / 1 s |
| Persistencia | eventos significativos y snapshot cada 60 s; no INSERT por tick |

Las fees se consultan una vez al iniciar el mercado seleccionado, con las credenciales compartidas, mediante GET de comisión por símbolo. Se suman componentes estándar, especiales e impuestos, usando el lado más caro y sin asumir descuento BNB. Si falla o faltan claves, rige la estimación conservadora; una fee configurada menor a 10 bps no reduce ese piso sin evidencia Binance. La evidencia queda asociada a cada quote.

Skew monotónico y acotado: neutral en 50%, mitad de skew en el límite blando y máximo en el duro. Exceso de base aleja BID y acerca ASK; déficit hace lo inverso. El límite duro y la exposición proyectada bloquean el lado que aumentaría riesgo. El tamaño también respeta saldo propio, fees, profundidad y filtros básicos de Binance. No hay martingale, DCA, aumento para recuperar pérdidas ni hedge Futures.

### Fills, markout y PnL

**Touch optimista no significa fill.** El modelo principal sobredimensiona la cola, no acredita cancelaciones delante, utiliza sólo flujo agresor compatible y una participación parcial conservadora. Respeta reposo y permite fills parciales. SHADOW muestra touches y fills conservadores; PAPER utiliza estos últimos para el ledger. Continúa siendo una aproximación: no conoce nuestra posición real en cola ni reproduce toda latencia/competencia y filtros de una ejecución LIVE.

Cada fill deduplicado registra fair, precio, cantidad, fee, flujo, cola y tiempo hasta fill. Markouts: **100 ms, 500 ms, 1 s, 5 s y 30 s**, con signo favorable positivo para el lado ejecutado. Se usa la primera referencia posterior suficientemente cercana: tolerancia máxima de 100 ms o 5% del horizonte. Sin evidencia temporal válida queda **sin datos**, no cero ni un precio inventado. La evaluación segmenta las últimas 500 ejecuciones por mercado, hora UTC, spread y volatilidad.

`PnL neto = spread capturado bruto − fees + PnL de inventario`

Spread capture marca cada fill contra fair contemporáneo; no equivale a un beneficio cerrado de ida/vuelta. Accounting registra además resultado realizado por costo promedio y no realizado del saldo base. Una subida del inventario nunca se presenta como mejora de spread capture. El portafolio muestra ambas áreas por separado y no suma fondos reales, PAPER e hipótesis SHADOW.

Quotes, fills y ledger se actualizan en transacciones; el runtime serializa decisiones y deduplica trades. Los estados operativos provienen del backend: detenido, observando, preparado, cotizando, cauteloso, pausado, recuperando o error. Cautela reduce tamaño y amplía distancia; pausa cancela y sigue observando. Telegram sólo informa inicio/stop y condiciones importantes.

**Evaluación inicial:** se necesita edge después de fees, markout aceptable, inventario controlado, drawdown contenido y muestra suficiente. Muchos fills no demuestran éxito; ninguna métrica promueve a LIVE automáticamente.

### Persistencia

Además de las 14 tablas de acceso/sistema y Futures, el baseline crea sólo cinco entidades nuevas: MarketMakingConfigurations, MarketMakingAccounts, MarketMakingQuotes, MarketMakingFills y MarketMakingObservations. Fuentes de fair, filtros, decisiones de riesgo y simulación viven en contexto JSON auditable; no se crean tablas por tick o por referencia.
