# Trading Bot V3

Bot de Binance USD-M Futures con **Trend Pullback, Mean Reversion y Breakout**.
El sistema separa análisis de mercado, formación de señales, evaluación económica,
control de riesgo, ejecución y gestión de posiciones.

## 1. Arquitectura

Universo → scanner → Watch → setup → confirmación → Score → economics
→ Risk/sizing → admisión final → ejecución → protección → gestión y contabilidad.

- Backend Node.js/Express, Sequelize/MySQL, REST y WebSockets de Binance.
- Frontend React/Vite para visualizar mercados, oportunidades y posiciones.
- `universe.js`, `scanner.js` y `market.js` construyen el contexto de mercado.
- `selector.js` determina qué estrategias son elegibles en cada contexto.
- `intraday-setup.js`, `scalping.js`, `rsi-state.js` y `alpha.js` forman y
  revalidan señales. El nombre `scalping.js` es histórico.
- `scoring.js` ordena oportunidades; `live-fees.js` evalúa su viabilidad económica.
- `portfolio.js` gobierna presupuestos y sizing; `execution.js` ejecuta las entradas.
- `exit.js` gestiona salidas y protecciones; conciliación y contabilidad contrastan
  los registros locales con la exposición y los fills confirmados.

Una señal no autoriza una orden por sí sola. Cada etapa conserva su responsabilidad
y la admisión final comprueba datos, ownership, riesgo y estado de ejecución.

## 2. Datos de mercado y scanner

El universo utiliza contratos PERPETUAL en estado TRADING, con `quoteAsset` y
`marginAsset` compatibles con la moneda de liquidación. Aplica filtros de liquidez,
spread, funding, listas de símbolos y reglas oficiales de precio y cantidad.

El scanner analiza un conjunto amplio y selecciona una Watch de menor tamaño.
El ranking considera liquidez, spread, actividad, volatilidad, claridad de régimen
y proximidad del setup. La residencia limita rotaciones marginales; la cobertura
de rangos y las promociones de eventos participan en la selección.
La Watch requiere análisis válido y al menos una estrategia elegible.

REST hidrata el contexto y WebSocket aporta cotizaciones y timing observados.
Los timeframes 1h/4h utilizan velas cerradas; 5m/15m pueden incluir la vela actual.
El cálculo técnico exige historial suficiente y controla la frescura de cada
marco. Los fallos de transporte y cálculo se distinguen de un universo vacío.
Watch, posiciones y episodios activos comparten suscripciones sin duplicarlas.
Los cierres históricos sirven como contexto, no como fills ejecutables.

## 3. Trend Pullback

Fuentes: [intraday-setup.js](backend/src/services/intraday-setup.js),
[selector.js](backend/src/services/selector.js) y [scalping.js](backend/src/services/scalping.js).

Combina **dirección 1h/4h, estructura 15m y recuperación 5m**.
LONG requiere EMA20 sobre EMA50 y pendiente EMA20 positiva en 1h y 4h;
SHORT requiere la relación inversa y pendientes negativas.

En 15m, LONG exige precio sobre el mínimo reciente y un mínimo creciente o precio
sobre EMA50. SHORT exige precio bajo el máximo reciente y un máximo decreciente
o precio bajo EMA50. La proximidad a EMA20 se mide en ATR15m.

La recuperación LONG exige precio 5m sobre EMA20, ROC5 positivo y RSI ≥48;
SHORT exige precio bajo EMA20, ROC5 negativo y RSI ≤52. La participación utiliza
volumen relativo bruto, sin dividirlo por el tiempo transcurrido de la vela.
Tras la primera observación válida se exige otra cotización posterior que conserve
las condiciones. No se exige una recuperación cerrada 1m adicional.

El SL combina el swing reciente 15m con un buffer ATR15m y una separación mínima
de un ATR15m desde el precio de entrada de referencia:

- LONG: `min(mínimo reciente 15m − buffer × ATR15m, precio5m − ATR15m)`.
- SHORT: `max(máximo reciente 15m + buffer × ATR15m, precio5m + ATR15m)`.

El objetivo se proyecta desde la entrada y el riesgo inicial. La revalidación
conserva SL y objetivo y vuelve a comprobar las condiciones de Pullback.

## 4. Mean Reversion

Fuentes: [rsi-state.js](backend/src/services/rsi-state.js),
[scalping.js](backend/src/services/scalping.js) y [features.js](backend/src/services/features.js).

Combina **rango local 5m y recuperación RSI desde un extremo observado**.
La caja utiliza 16 cierres 5m contiguos, anteriores a la vela actual. Exige
eficiencia direccional ≤0,40 y dos contactos por extremo. Una expansión conjunta
de ATR y eficiencia direccional puede invalidar el contexto de rango.
La elegibilidad depende de ese contexto, aunque la etiqueta general del régimen
muestre una dirección de tendencia.

RSI14 Wilder incluye la vela 5m en formación observada. Después de un reset, un
cruce nuevo hacia RSI ≤25 arma LONG y un cruce hacia RSI ≥75 arma SHORT.
El estado conserva el mínimo o máximo observado y exige una recuperación dinámica:

| Dirección | Extremo observado | Recuperación RSI |
| --- | --- | --- |
| LONG | >20 / (15,20] / ≤15 | 5 / 8 / 10 puntos |
| SHORT | <80 / [80,85) / ≥85 | 5 / 8 / 10 puntos |

El candidato tiene vigencia limitada desde el cruce original; profundizar el
extremo no renueva ese reloj. Una señal consumida exige reset antes de un nuevo
cruce. El estado provisional no se reconstruye suponiendo señales durante un restart.

La caja se congela al armar el candidato. Al recuperarse el RSI, el precio debe
seguir dentro del rango: antes del punto medio para LONG y después para SHORT.
También se exige evidencia de extremo en el borde mediante `edgeObserved`.
El resumen compartido actual no produce ese campo; en ese recorrido, su ausencia
impide publicar la señal tras el trail.

El SL queda detrás del extremo de la caja congelada, con buffer ATR5m.
El TP se limita por el borde opuesto y por la referencia significativa más próxima
de 5m/15m. El detector no exige recuperar EMA/ROC ni neutralidad 4h después del trail.

## 5. Breakout

Fuentes: [intraday-setup.js](backend/src/services/intraday-setup.js),
[scalping.js](backend/src/services/scalping.js) y
[structural-references.js](backend/src/services/structural-references.js).

Combina **consolidación cerrada 5m, cruce observado y aceptación**.
La estructura operativa reutiliza el resumen de 16 cierres cuando está disponible;
recurre al resumen de 12 si el primero no puede construirse. La caja se congela
antes del cruce. Un precio ya fuera al hidratar no cuenta como una ruptura nueva.

Tras cruzar desde dentro hacia fuera, la dirección procede del borde roto,
incluidas rupturas desde RANGE. Hay dos rutas de confirmación:

- **Directa:** cotización posterior al cruce y al menos 15 segundos de aceptación.
  La ventana vence a los 90 segundos o al exceder la extensión admitida.
- **Retest:** retorno al nivel o hacia dentro de la caja y recuperación observada
  en una cotización posterior al retest. No repite la espera de la ruta directa.

La extensión se mide desde el borde roto en ATR5m. La participación usa volumen
relativo normalizado por la fracción transcurrida, con una vela cerrada o al menos
60 segundos observados de la vela en formación. La compresión y la continuidad
de las observaciones forman parte de la validez del episodio.

El ancla directa del SL procede de una de las tres últimas velas cerradas que
toque el borde, con distancia limitada en ATR. Un retest observado puede aportar
su propio extremo. El SL añade un buffer ATR5m al ancla correspondiente; el borde
opuesto no sustituye automáticamente el ancla del stop.

Breakout veta oposición corroborada de 15m/1h cuando coinciden EMA contraria,
pendiente en contra, separación suficiente en ATR y eficiencia direccional.
El TP nominal debe caber antes de la proyección de la caja y de la referencia
estructural significativa más próxima; si no hay espacio, se rechaza el plan.

## 6. Score, economics y Risk

La etiqueta de régimen utiliza EMA20/50 y pendiente 5m. La volatilidad se registra
por separado; HIGH_VOLATILITY no es por sí sola un veto universal de estrategias.
Cada detector y selector conserva sus condiciones específicas.

Score pondera régimen, setup, estructura, momentum, volumen, liquidez, volatilidad,
R:R, spread, funding y correlación. Learning aporta un ajuste acotado a partir
de muestras elegibles; no reemplaza una señal ni amplía el presupuesto de riesgo.

Economics evalúa el plan cuantizado de entrada, parcial y remanente, incorporando
fees, spread, slippage y funding conocido. Exige beneficio favorable neto positivo
y pérdida estimada al SL válida. Un lote mínimo incompatible invalida el tamaño;
los niveles técnicos no se mueven para rescatar el resultado económico.

Risk controla exposición propia y externa, presupuestos agregados, correlación,
liquidación, leverage y filtros Binance. Sizing obtiene la cantidad a partir del
riesgo disponible y la distancia al SL. La comprobación de profundidad y la
admisión final pueden reducir cantidad, sin aumentar riesgo ni alejar el stop.

Las oportunidades mantienen identidad, invalidación y vencimiento. Antes de
ejecutar se revalidan precio, contexto, niveles congelados, costos y riesgo;
no se renueva una tesis vencida para admitirla.

## 7. Ejecución y gestión de posiciones

PAPER simula fills adversos, comisiones, funding y protecciones con precios
observados. LIVE utiliza fills y comisiones confirmados, protecciones nativas
y conciliación con Binance. Ambos comparten las reglas de admisión y sizing;
la ejecución se separa según el modo de la posición.

El plan de salidas se define en
[strategy-profit-plan.js](backend/src/services/strategy-profit-plan.js):

| Estrategia | Parcial a +0,75R | TP final nominal | Remanente |
| --- | --- | --- | --- |
| Trend Pullback | 40% de cantidad inicial | +1,75R | 60% |
| Mean Reversion | 50% de cantidad inicial | +1,50R | 50% |
| Breakout | 30% de cantidad inicial | +2R | 70% |

R utiliza la entrada real y el SL inicial. Las cantidades se cuantizan hacia abajo.
MR puede limitar el objetivo por su caja y referencias estructurales; Breakout
rechaza el plan si el objetivo nominal no dispone de espacio estructural.

El parcial confirmado habilita evaluar break-even del remanente, incluyendo
costos de salida. Trailing permanece desactivado en el contrato actual.
Un MFE antiguo no habilita un parcial si el precio actual perdió el umbral.
Un salto directo al TP puede cerrar todo antes del parcial.

El límite de permanencia es de 180 minutos desde el fill inicial. Al vencer se
solicita cierre total reduce-only; parciales y restart no reinician el reloj.
Las posiciones existentes conservan las reglas de su snapshot original.

Intents durables y reconciliación evitan repetir órdenes ambiguas. El reemplazo
de SL cancela el anterior y crea y confirma el nuevo, con una ventana sin protección
que se gestiona mediante su saga de recuperación. SL/TP se conservan hasta
confirmar el cierre y resolver las órdenes asociadas.

## 8. Persistencia y observabilidad

MySQL conserva oportunidades, decisiones, eventos, posiciones, órdenes, fills,
cuentas financieras y estados de riesgo. Cada posición conserva su `policySnapshot`;
el fingerprint identifica las reglas con las que fue admitida y separa cohortes.

Ownership, lease e idempotencia delimitan qué proceso puede modificar exposición.
La conciliación compara exposición, órdenes e intents; la ambigüedad bloquea
nuevas entradas. Las posiciones externas se incorporan al análisis de capacidad
y permanecen fuera de la gestión propia.

PAPER/LIVE, generaciones y etapas contables mantienen sus ámbitos separados.
First Minutes y excursiones registran observaciones causales. Shadow/order flow
es una fuente de telemetría y no una autoridad adicional de entrada o sizing.
Eventos y diagnósticos distinguen fallos de mercado, análisis, admisión y ejecución.

## 9. Estructura del repositorio

- `backend/src/services/`: datos, estrategias, Score, Risk, ejecución, salidas y contabilidad.
- `backend/src/models/`: esquema de persistencia.
- `frontend/src/`: interfaz, visualización y presentación del estado del sistema.
- `shared/`: contratos comunes.
- `backend/test/`, `frontend/test/` y `backend/test-support/`: regresiones y herramientas offline.
- `scripts/` y `backend/scripts/`: utilidades de instalación, diagnóstico y documentación.
