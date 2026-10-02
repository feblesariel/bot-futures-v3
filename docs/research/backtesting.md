# Backtesting y walk-forward

`ResearchService.run` utiliza `simulatePortfolio` en `research-portfolio.js`. Todos los símbolos comparten un timeline cronológico, saldo, posiciones concurrentes, riesgo y límites. El cálculo pesado se ejecuta en un worker thread: no bloquea API ni callbacks de gestión. Al apagar servidor se cancela/espera Research antes de cerrar Sequelize; una ejecución interrumpida queda ERROR recuperable al reiniciar. Primero se administran posiciones existentes, luego se rankean candidatos de ese timestamp y se valida el presupuesto actualizado después de cada fill. NO se dimensionan operaciones aisladas para filtrarlas al final. `portfolioize` queda sólo como compatibilidad de pruebas antiguas, fuera del flujo productivo.

Se reutilizan FeatureEngine, RegimeClassifier, StrategySelector, detectores, scoring, PortfolioRiskEngine.plan/validatePostFill, fill PAPER adaptativo y cálculo de salidas. Se reproducen max positions, riesgo total, direccional, por estrategia/símbolo, correlación por timestamps, capital/margen, pérdidas diarias/semanales y drawdown. Los locks no detienen salidas de posiciones existentes.

Velas históricas 1m se agregan progresivamente a 5m/15m/1h/4h. Contextos 1h/4h usan únicamente velas cerradas, igual que producción; timing 5m/15m admite la vela en formación. Warm-up: diez días para las 60 velas 4h. No se usan datos futuros. Si SL/TP coinciden en una vela 1m gana el Stop, criterio conservador. Se calculan fees, slippage, funding histórico disponible, parcial, break-even, trailing, time stop, R/MFE/MAE y drawdown mark-to-market; `closedTradeDrawdownPct` conserva aparte la métrica de cierres.

## Walk-forward

El runner offline `backend/scripts/research-pro-calibration.js` permite reproducir la investigación Pro sin crear BacktestRuns ni modificar policy/estado. Acepta una carpeta temporal dedicada `v3-pro-calibration-*` y una copia saneada `baseline.json` de la policy activa, stablecoin y pesos Champion. Nunca recibe credenciales ni envía órdenes: sólo usa GET públicos de Binance. `prepare` descarga archivos mensuales oficiales 1m con SHA256 `.CHECKSUM`, valida OHLC, timestamps, continuidad y funding paginado; cada ejecución verifica el hash del dataset cacheado.

Su protocolo fijado antes de OOS usa BTC/ETH/SOL/XRP/AAVE/ZEC USDT, 2025-09-01 a 2026-09-01 UTC, más diez días de warm-up. Tres ventanas de train85/test70 días con step70 y holdout final independiente. `window 0`, `window 1`, `window 2` ejecutan train y OOS; `summary` agrega solamente OOS. El mapping monotónico de calidad usa cuantiles de señales scored en train de cada ventana, no outcomes ni features OOS. Se prueban por separado minScore60/62,5/65/67,5/70/72,5, mapping de régimen, release de volumen1%/3%, bandas EMA/ROC0,01/0,03ATR y persistencia10/20s frente a15s. Los callbacks de mantenimiento existen sólo en instancias Research; una señal nueva conserva los checks completos de entrada.

`final` repite baseline/candidatos explícitos con fees y slippage ×1/1,5/2; funding histórico permanece real. El cálculo de features compartido reutiliza prefijos EMA/ATR/RSI sin avanzar la vela en formación: tiene pruebas de igualdad numérica completa frente a FeatureEngine y de resultados frente al simulador existente. El servidor productivo no usa este optimizador ni la memoización de policy del proceso offline.

`stress` recibe la lista JSON de nombres diagnósticos y reproduce ×1/1,5/2 como cuentas independientes sobre el mismo timeline; agregar `holdout` utiliza solamente el período final y el mapping ya fijado en train3. No revaloriza una lista de trades congelada: los costos participan nuevamente en admisión, sizing y salidas. La paridad numérica del batch de costos se verifica contra el simulador independiente.

La selección exige muestra suficiente, consistencia entre ventanas, expectancy R neta, PF, DD, dispersión por símbolo/estrategia/régimen y costos adversos; nunca usa PnL bruto o win rate para activar cambios. El runner no promociona configuraciones. OHLC1m no valida persistencias10/15/20s, UNKNOWN durante los primeros60s ni churn<=3/15s. Estos contrastes pueden ser no identificables; resultados iguales no prueban equivalencia intraminuto. Spread/depth, liquidez y funding esperado del score usan proxies del framework; filtros actuales y una canasta fija no reconstruyen Active Watch histórico. Si falta evidencia robusta, el resultado es INSUFFICIENT_EVIDENCE y Pro productivo conserva sus parámetros. El holdout no participa en selección.

La baseline saneada de esta evaluación tiene fingerprint `2a864dae98c1fcb3242e108b66bf699577b9c2811040a9932f659c6a17f9f648`. Se reconstruye desde los defaults canónicos y overrides explícitos, sin conservar dumps ni credenciales:

```js
const { mergePolicy } = require('./backend/src/services/policy');
const { presets } = require('./backend/src/services/risk-profiles');
const baseline = {
  ...mergePolicy({
    allocatedCapital: 98, riskProfile: 'AGGRESSIVE', ...presets.AGGRESSIVE,
    topN: 50, watchN: 10, strategyEngineVersion: '3.1',
    strategyPolicies: { BREAKOUT: { maxCompression: 1 } },
  }),
  settlementAsset: 'USDT', scoringWeights: {},
};
```

Son los valores persistidos de ese contexto, no una recomendación de riesgo. El scanner operativo 50/10 se conserva; los factory defaults siguen 30/8. La canasta histórica fija no reproduce esa selección dinámica. Las tres estrategias usan HARD_TARGET y confirmación15s; se conservan todos los caps y salidas. Costos base: fee0,04%, slippage0,02% y techo adaptativo0,12%; ×1,5 lleva fee a0,06%, la estimación LIVE de esa policy. Spread fijo0,02%, liquidez proxy y funding esperado del score cero son limitaciones; el PnL sí incorpora los eventos de funding histórico.

### Evidencia de calibración Pro, 2026-10-01

Archivos oficiales: agosto2025–agosto2026, 78 ZIPs verificados, 3.240.000 velas1m (540.000 por símbolo), sin gaps, y 6.750 eventos de funding. Evaluación2025-09-01→2026-09-01 UTC más warm-up2025-08-22→2025-09-01; 365 días de evaluación es el máximo del marco Research existente. Septiembre2026 aún no tenía archivo mensual disponible al adquirir datos. Manifest SHA256: `24b05ba9749bfc74d4486830f5738282f60730f95878db39e9561fd5cc92f786`.

OOS disjunto: 2025-11-25→2026-02-03, 2026-02-03→2026-04-14 y 2026-04-14→2026-06-23; holdout2026-06-23→2026-09-01. Cada cuenta comienza con98USDT; PnL agregado suma experimentos independientes y DD es el máximo mark-to-market de una ventana, no una trayectoria continua de capital.

| Variante de un factor | Trades OOS | Expectancy neta R | PF | DD máximo ventana | Neto USDT |
|---|---:|---:|---:|---:|---:|
| minScore60 | 658 | -0,220 | 0,705 | 12,31% | -30,74 |
| minScore62,5 | 555 | -0,243 | 0,644 | 12,11% | -32,13 |
| minScore65 | 380 | -0,194 | 0,745 | 11,44% | -18,21 |
| minScore67,5 | 174 | -0,080 | 0,907 | 9,31% | -3,86 |
| Baseline70 | 43 | -0,231 | 0,681 | 4,88% | -4,57 |
| minScore72,5 | 4 | +1,198 | 5,112 | 1,10% | +2,43 |
| Mapping monotónico train-only | 259 | -0,070 | 0,905 | 9,29% | -6,38 |
| Release volumen1% / 3% | 43 cada una | -0,231 | 0,681 | 4,88% | -4,57 |
| EMA0,01 / 0,03ATR | 43 cada una | -0,231 | 0,681 | 4,88% | -4,57 |
| ROC0,01 / 0,03ATR | 43 cada una | -0,231 | 0,681 | 4,88% | -4,57 |
| Persistencia10s | 43 | -0,231 | 0,681 | 4,89% | -4,58 |
| Persistencia20s | 42 | -0,208 | 0,718 | 4,88% | -3,90 |

Resultado fijado antes de consultar holdout: `INSUFFICIENT_EVIDENCE` para promoción. Ninguna variante ofrece expectancy neta positiva y estable con muestra suficiente. El positivo72,5 depende de cuatro trades de la primera ventana y cero en las otras dos. Baseline tiene43 outcomes, inferior a minimumSampleSize50. No se construye un compuesto ni se modifica minScore70, quality/100×14, confirmación15s o checks productivos. Las bandas de volumen/EMA/ROC sólo modificaron ligeramente las señales observadas en 1m y dejaron idénticos los43 trades; esto no prueba su comportamiento a3s. UNKNOWN/HOLD no se evalúa como variante financiera porque los primeros60s de la vela no están representados.

La baseline observó10.942 señales,7.503 confirmadas y28 primeros scores>=70;48 UUIDs alcanzaron70 en alguna reevaluación. El score70 es alcanzable en este modelo, pero raro incluso con liquidez/spread favorables. No valida ese threshold para la sesión LIVE ni demuestra un edge. Las tres ventanas baseline tuvieron expectancy R +0,144 / -0,595 / -0,275. El intervalo descriptivo de bootstrap por semana/ventana (1.000 repeticiones, seed20261001) fue[-0,627; +0,167]R: pocas ventanas, selección y semanas sin trades limitan cualquier inferencia.

Stress real de cuentas para baseline y dos referencias diagnósticas fijadas antes de abrir holdout. Los descartados por resultados negativos a×1 o muestra insuficiente no se amplían a otra búsqueda. La repetición×1 reprodujo exactamente métricas, distribución del primer score y fingerprints originales de las tres ventanas.

| Referencia | Costos | Trades OOS | Expectancy neta R | PF | DD máximo ventana | Neto USDT |
|---|---:|---:|---:|---:|---:|---:|
| Baseline70 | ×1 | 43 | -0,231 | 0,681 | 4,88% | -4,57 |
| Baseline70 | ×1,5 | 43 | -0,303 | 0,597 | 5,26% | -6,14 |
| Baseline70 | ×2 | 43 | -0,370 | 0,542 | 5,56% | -7,38 |
| minScore67,5 | ×1 | 174 | -0,080 | 0,907 | 9,31% | -3,86 |
| minScore67,5 | ×1,5 | 171 | -0,160 | 0,816 | 9,84% | -7,95 |
| minScore67,5 | ×2 | 172 | -0,210 | 0,746 | 10,83% | -11,69 |
| Mapping train-only | ×1 | 259 | -0,070 | 0,905 | 9,29% | -6,38 |
| Mapping train-only | ×1,5 | 259 | -0,176 | 0,752 | 12,02% | -16,08 |
| Mapping train-only | ×2 | 245 | -0,229 | 0,699 | 12,21% | -18,70 |

La baseline tiene37 TP y6 BO; no hay MR admitidas. TP mantiene expectancy-0,295R; BO+0,161R con sólo6 trades. Mapping tiene237 TP (-0,119R),20 BO (+0,326R) y2 MR (+1,757R): los pequeños subconjuntos positivos no justifican una promoción por estrategia después de mirar OOS. minScore67,5 depende especialmente de ETH (+5,43USDT), mientras el agregado termina negativo. Las medias de score cambian también por Learning, cooldown y ocupación de posiciones propios de cada cuenta; son distribuciones de la simulación completa, no un cohort estático. No se modificaron estos mecanismos para favorecer resultados.

Holdout final independiente, sin refit: se verificó que el mapping conserva exactamente los puntos del train3. Ninguna cuenta terminó con posiciones abiertas; no hay censura de trades al final en estas referencias. El período fue favorable a baseline, pero22 trades y una ventana no demuestran rentabilidad general ni revierten la decisión OOS de no promoción.

| Referencia | Costos | Trades holdout | Expectancy neta R | PF | DD mark-to-market | Neto USDT |
|---|---:|---:|---:|---:|---:|---:|
| Baseline70 | ×1 | 22 | +0,439 | 1,884 | 1,81% | +4,46 |
| Baseline70 | ×1,5 | 22 | +0,378 | 1,716 | 1,94% | +3,87 |
| Baseline70 | ×2 | 22 | +0,305 | 1,549 | 2,12% | +3,17 |
| minScore67,5 | ×1 | 73 | +0,153 | 1,276 | 4,05% | +4,35 |
| minScore67,5 | ×1,5 | 73 | +0,008 | 1,000 | 5,34% | +0,0046 |
| minScore67,5 | ×2 | 73 | -0,057 | 0,926 | 5,89% | -1,32 |
| Mapping train-only | ×1 | 98 | +0,156 | 1,218 | 7,41% | +5,53 |
| Mapping train-only | ×1,5 | 100 | +0,044 | 1,033 | 8,54% | +0,91 |
| Mapping train-only | ×2 | 95 | -0,083 | 0,815 | 9,64% | -4,85 |

Resultado final: INSUFFICIENT_EVIDENCE para cambiar configuración financiera Pro; baseline permanece. Que mapping produzca más PnL bruto en una ventana no compensa menor expectancy, mayor DD y fragilidad de costos. No se promociona por win rate ni por un subconjunto favorable. La evaluación corrigió trazabilidad, no convirtió quality en probabilidad ni ajustó riesgo. Fuentes del dataset: [Binance Public Data](https://github.com/binance/binance-public-data) y [Funding Rate History](https://developers.binance.com/docs/derivatives/usds-margined-futures/market-data/rest-api/Get-Funding-Rate-History).

Train, test OOS y step son configurables. Cada ventana ejecuta IS y OOS independientes con warm-up y misma configuración versionada; no hay fit automático ni minería de parámetros. Se rechaza `step < test` para evitar OOS superpuestos. Se muestran métricas por ventana y agregado exclusivamente OOS. Menos de tres ventanas, OOS menor a 30 trades o train positivo/OOS negativo producen advertencias. El drawdown agregado de trades OOS es de cierres; cada ventana además contiene DD mark-to-market. El capital se reinicializa por ventana, no es una única trayectoria económica continua.

## Sensibilidad local

La opción de Trend Pullback ejecuta once variantes de un solo factor: baseline, exigir pullback previo, exigir higherLow/lowerHigh, eliminar fallback EMA50, volumen mínimo0,50/0,75/1,00, recovery RSI LONG±2 y SHORT∓2 desde la policy evaluada y distancia pullback×0,85/1,15. Se separa70% IS y30% OOS, sin heredar posiciones. No cambia configuración productiva ni promociona Challenger. Muestras menores a30 outcomes OOS se etiquetan INSUFFICIENT_DATA.

## Límites honestos de paridad

- OHLC 1m no reconstruye el orden de ticks intraminuto ni ejecuciones intravela exactas.
- Spread y profundidad históricos no están en las velas. Si no se suministra book histórico se usan proxies explícitos; el dataset real incorpora filtros ExchangeInfo actuales, no reconstruye todos sus cambios históricos.
- Funding depende de eventos descargados de Binance; no se inventan pagos faltantes. Score de funding futuro no puede reconstruir un nextFundingTime histórico ausente.
- Research V3 usa scoring base; V3 Pro alimenta Learning con cierres previos. Batch temporal por minuto no es idéntico a los tres segundos del WS productivo.
- Leverage/liquidación es el modelo conservador del sizing, no una emulación exacta del liquidation engine de Binance.

## Reproducibilidad y comparaciones

El timeline tiene fases explícitas: observar cierres1m/gestionar todas las posiciones → actualizar features de todos los símbolos → detectar → score/ranking → sizing/costos/post-fill con portafolio actualizada. `observedAt=openTime1m+60000`; una vela HTF se incorpora sólo si su cierre<=observedAt. El orden de datasets no cambia la correlación del mismo timestamp. Se omite 1m abierta al descargar. Cooldown RSI usa reloj del evento, no Date.now del host. Los trades completos se usan en métricas/OOS: no se corta silenciosamente la muestra a2.000 antes de agregar.

Stop con gap llena desde el peor entre open y stop según dirección, más costo adverso. Stop prevalece sobre target en vela ambigua. La vela de salida sólo aporta open/nivel de salida a MFE/MAE; el resto puede haber ocurrido después del fill. Esto es conservador, no reconstrucción exacta. Se guardan exitEvents/stopUpdates, retornos al rango de Breakout y excursiones etiquetadas. Se conserva capital compartido, funding, parcial, BE, trailing, time stop y DD mark-to-market.

`POST /api/backtests`, con sesión autenticada y contexto PAPER o LIVE de una PC preparada (siempre simulación, sin órdenes), admite `from/to` ISO explícitos o days; `useChallenger` selecciona configuración real. Ejemplo de payload reproducible (fechas/símbolos deben pertenecer al dataset disponible):

```json
{
  "symbols": ["BTCUSDT", "ETHUSDT"],
  "from": "2026-06-01T00:00:00Z",
  "to": "2026-09-01T00:00:00Z",
  "strategy": "AUTO",
  "walkForward": true,
  "trainDays": 30,
  "testDays": 10,
  "stepDays": 10,
  "sensitivity": true,
  "researchFamilies": ["TREND_PULLBACK", "MEAN_REVERSION", "BREAKOUT", "COSTS", "EXITS"],
  "useChallenger": false,
  "settlementAsset": "USDT"
}
```

La API responde al encolar; consultar GET /api/backtests hasta COMPLETED/ERROR. parameters conserva policy, versión evaluada, evaluationKind, hash SHA256 canónico y engineVersion. Un error descargando funding termina ERROR; no se sustituye por financiación cero silenciosa. Funding se pagina desde el último timestamp+1 hasta end exclusivo: no pierde eventos al superar limit1000 con intervalos más cortos que8h. Pesos scoring Champion/Challenger se aplican realmente. El endpoint no promociona ninguna variante.

Sensibilidad explícita, un factor por variante, baseline común, IS70%/OOS30% independientes:

| Familia | Variantes |
|---|---|
| TREND_PULLBACK | Pullback previo; HL/LH; sin fallback EMA50; volumen0,50/0,75/1; recovery RSI LONG±2 y SHORT∓2; distancia EMA/ATR×0,85/1,15 |
| MEAN_REVERSION | Sólo cierre5m; veto HIGH_VOLATILITY; resultados agrupados por cambio de régimen observado cerca de entrada |
| BREAKOUT | Compresión0,50/0,75; ATR actual/medio20 previo5m>=1/1,25 **además** del proxy original; volumen1,5/2; extensión×0,85/1,15 |
| COSTS | Todas las fees y slippage total adverso de entrada/salida×1,5/2, incluido componente adaptativo |
| EXITS | Sin parcial; sin BE; sin trailing; distancia ATR trailing×0,85/1,15 (no altera SWING/R_BASED) |

Estos valores son sondas diagnósticas, no recomendaciones ni tuning. Explorar muchas variantes contamina el holdout: la selección exige otro período no inspeccionado, walk-forward, robustez por símbolo/régimen y stress de costos. No cambiar producción por el mejor resultado local. En V3 baseline atrExpansionRatio es diagnóstica; V3 Pro la utiliza productivamente.

`outcomeAnalysis` y cada ventana OOS informan buckets70–74/75–79/80–84/85–89/90+, sample, win rate, expectancyR/neta, PF, DD de cierres, MAE/MFE; familias/régimen/cierre, +1R→target, BE, trailing y parciales. Win rate es frecuencia observada, no probabilidad calibrada por Score. Hay sesgo de selección por admisión y posiciones censuradas abiertas al final (`openAtEnd`). Un cierre BE no permite saber su target futuro: estudiar el contrafactual NO_BE en la misma portafolio cronológica.

Scanner `scannerPanel` acepta observaciones contemporáneas `{timestamp,complete,eligibleCount,rows:[{symbol,quoteVolume,analysisMs,relevantSetups}]}` de un detector/lifecycle independiente sobre Top50; timestamp es epoch ms finito y único. `scannerRecall` compara Top20/30/50 contra ese panel; incompleto/inválido devuelve INSUFFICIENT_DATA y ausente NOT_EVALUATED. No usa el Active Watch truncado para declarar recall100%. Su adquisición explícita está disponible en Research; no añade consultas al scanner operativo ni garantiza recall del universo entero. La integridad del collector suministrado no se puede demostrar desde los conteos del panel.

Promoción requiere el mismo hash completo del Challenger, versión, modo/asset, >=3 ventanas no superpuestas, minimumSampleSize cierres OOS y sin advertencias. Es un gate documental mínimo, no test estadístico de rentabilidad: sigue requiriendo revisión humana. Shadow hard SL/TP no sustituye evidencia de salidas avanzadas.

## Comparación productiva V3 Base / V3 Pro

POST /api/backtests acepta strategyEngineVersion=3/3.1 y compareVersions=true, independientemente de la versión operativa seleccionada. La infraestructura Research permite comparar mediante API autenticada sin cambiar configuración/activar trading; su pantalla no está expuesta actualmente. Mismo dataset/hash, capital, restricciones, timeframe y costos por nivel: filas V3 Base / V3 Pro para ×1, ×1,5 y ×2. Stress escala fees y slippage adverso, preservando funding histórico. Cada fila guarda fingerprints, PnL cerrado, expectancyR, PF, win rate, ganador/perdedor medios, DD mark-to-market, MFE/MAE, fees, tiempo acumulado de posiciones y contribución de ganadores >=3R.

Walk-forward por cada versión/costo conserva warm-up y OOS no superpuestos. OpenAtEnd identifica censura. Las advertencias incluyen muestra insuficiente y falta de robustez bajo costos adversos; no hay ganador automático ni autoactivación LIVE. V3 Pro usa confirmación/revalidación/snapshots y runner del core; el reloj de calculate es histórico, no Date.now del host. Learning V3 Pro consume únicamente cierres anteriores de su simulación, con bootstrap determinista.

Familias adicionales, sólo con V3 Pro: TP_REAL_PULLBACK, TP_STRUCTURE, TP_CONFIRMATION, TP_VOLUME; BREAKOUT_COMPRESSION, BREAKOUT_EXPANSION, BREAKOUT_VOLUME, BREAKOUT_CANDLE; REGIME_STRENGTH, RELATIVE_ATR, DYNAMIC_SCORE, RUNNER, TIME_STOP, LEARNING_CONFIDENCE. Cada variante cambia un factor conceptual, conserva caps/capital y usa holdout exploratorio. No modifica políticas operativas ni optimiza defaults por el mejor backtest. Las familias baseline siguen disponibles.

El collector Top50 ahora permite adquisición pública explícita desde la API Research. Panel/lifecycle se mantienen separados de Active Watch y se persisten en BacktestRun, sin archivos de evidencia ni operaciones. Capturas muestreadas no demuestran recall intratick; conteos se interpretan con disponibilidad/duración/gaps y nunca se completan con ceros ficticios.

## Disponibilidad de presentación

Research no está expuesto actualmente en la navegación normal del frontend; /research vuelve a Centro de mando (o al acceso seguro si no hay sesión). El componente de presentación queda aislado. Backend, worker, endpoints autenticados, backtesting, comparación V3 Base / V3 Pro, walk-forward/OOS, stress de costos, scanner recall y estadísticas Learning se conservan. No se inicia ningún experimento al navegar.

---

[Volver al índice](../README.md)
