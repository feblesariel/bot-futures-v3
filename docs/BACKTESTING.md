# Research: cartera histórica compartida

`ResearchService.run` utiliza `simulatePortfolio` en `research-portfolio.js`. Todos los símbolos comparten un timeline cronológico, saldo, posiciones concurrentes, riesgo y límites. El cálculo pesado se ejecuta en un worker thread: no bloquea API ni callbacks de gestión. Al apagar servidor se cancela/espera Research antes de cerrar Sequelize; una ejecución interrumpida queda ERROR recuperable al reiniciar. Primero se administran posiciones existentes, luego se rankean candidatos de ese timestamp y se valida el presupuesto actualizado después de cada fill. NO se dimensionan operaciones aisladas para filtrarlas al final. `portfolioize` queda sólo como compatibilidad de pruebas antiguas, fuera del flujo productivo.

Se reutilizan FeatureEngine, RegimeClassifier, StrategySelector, detectores, scoring, PortfolioRiskEngine.plan/validatePostFill, fill PAPER adaptativo y cálculo de salidas. Se reproducen max positions, riesgo total, direccional, por estrategia/símbolo, correlación por timestamps, capital/margen, pérdidas diarias/semanales y drawdown. Los locks no detienen salidas de posiciones existentes.

Velas históricas 1m se agregan progresivamente a 5m/15m/1h/4h. Contextos 1h/4h usan únicamente velas cerradas, igual que producción; timing 5m/15m admite la vela en formación. Warm-up: diez días para las 60 velas 4h. No se usan datos futuros. Si SL/TP coinciden en una vela 1m gana el Stop, criterio conservador. Se calculan fees, slippage, funding histórico disponible, parcial, break-even, trailing, time stop, R/MFE/MAE y drawdown mark-to-market; `closedTradeDrawdownPct` conserva aparte la métrica de cierres.

## Walk-forward

Train, test OOS y step son configurables. Cada ventana ejecuta IS y OOS independientes con warm-up y misma configuración versionada; no hay fit automático ni minería de parámetros. Se rechaza `step < test` para evitar OOS superpuestos. Se muestran métricas por ventana y agregado exclusivamente OOS. Menos de tres ventanas, OOS menor a 30 trades o train positivo/OOS negativo producen advertencias. El drawdown agregado de trades OOS es de cierres; cada ventana además contiene DD mark-to-market. El capital se reinicializa por ventana, no es una única trayectoria económica continua.

## Sensibilidad local

La opción de Trend Pullback ejecuta once variantes de un solo factor: baseline, exigir pullback previo, exigir higherLow/lowerHigh, eliminar fallback EMA50, volumen mínimo 0,50/0,75/1,00, recovery LONG RSI 46/50 y distancia pullback 0,935/1,265 ATR alrededor del actual 1,1. Se separa 70% IS y 30% OOS, sin heredar posiciones. No cambia configuración productiva ni promociona Challenger. Muestras menores a 30 outcomes OOS se etiquetan INSUFFICIENT_DATA.

## Límites honestos de paridad

- OHLC 1m no reconstruye el orden de ticks intraminuto ni ejecuciones intravela exactas.
- Spread y profundidad históricos no están en las velas. Si no se suministra book histórico se usan proxies explícitos; el dataset real incorpora filtros ExchangeInfo actuales, no reconstruye todos sus cambios históricos.
- Funding depende de eventos descargados de Binance; no se inventan pagos faltantes. Score de funding futuro no puede reconstruir un nextFundingTime histórico ausente.
- Research usa scoring base y no reentrena Learning contextual en cada evento. Batch temporal por minuto no es idéntico a los tres segundos del WS productivo.
- Leverage/liquidación es el modelo conservador del sizing, no una emulación exacta del liquidation engine de Binance.

Las pruebas sintéticas validan mecánica y ausencia de lookahead; no prueban rentabilidad ni autorizan LIVE. Consulte [consolidación de producto](PRODUCT_CONSOLIDATION.md) y [pruebas reproducibles](REPOSITORY_MAINTENANCE.md).
