# Backtesting y walk-forward

`ResearchService.run` utiliza `simulatePortfolio` en `research-portfolio.js`. Todos los símbolos comparten un timeline cronológico, saldo, posiciones concurrentes, riesgo y límites. El cálculo pesado se ejecuta en un worker thread: no bloquea API ni callbacks de gestión. Al apagar servidor se cancela/espera Research antes de cerrar Sequelize; una ejecución interrumpida queda ERROR recuperable al reiniciar. Primero se administran posiciones existentes, luego se rankean candidatos de ese timestamp y se valida el presupuesto actualizado después de cada fill. NO se dimensionan operaciones aisladas para filtrarlas al final. `portfolioize` queda sólo como compatibilidad de pruebas antiguas, fuera del flujo productivo.

Se reutilizan FeatureEngine, RegimeClassifier, StrategySelector, detectores, scoring, PortfolioRiskEngine.plan/validatePostFill, fill PAPER adaptativo y cálculo de salidas. Se reproducen max positions, riesgo total, direccional, por estrategia/símbolo, correlación por timestamps, capital/margen, pérdidas diarias/semanales y drawdown. Los locks no detienen salidas de posiciones existentes.

Velas históricas 1m se agregan progresivamente a 5m/15m/1h/4h. Contextos 1h/4h usan únicamente velas cerradas, igual que producción; timing 5m/15m admite la vela en formación. Warm-up: diez días para las 60 velas 4h. No se usan datos futuros. Si SL/TP coinciden en una vela 1m gana el Stop, criterio conservador. Se calculan fees, slippage, funding histórico disponible, parcial, break-even, trailing, time stop, R/MFE/MAE y drawdown mark-to-market; `closedTradeDrawdownPct` conserva aparte la métrica de cierres.

## Walk-forward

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
