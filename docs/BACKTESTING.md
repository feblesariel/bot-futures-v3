# Research, backtesting y walk-forward

Research descarga y cachea velas Futures 1m, las procesa cronológicamente y recompone 5m/15m/1h/4h sin usar datos futuros. Reutiliza `StrategyEngine`, clasificación de régimen, scoring, sizing y validación post-fill de `PortfolioRiskEngine`. Modela comisiones, slippage, funding histórico cuando Binance lo entrega, parcial, break-even, trailing y time stop. Si Stop y Target caben en la misma vela 1m se prioriza Stop, criterio conservador.

Puede evaluar hasta diez símbolos. Los trades se combinan cronológicamente como cartera y respetan posiciones máximas, riesgo total, riesgo direccional y concentración de estrategia. Resultados y operaciones quedan en `BacktestRun`. La paridad no equivale a ejecución tick-by-tick: el paso multi-símbolo combina resultados individuales y luego aplica límites de cartera; no reconstruye un libro de órdenes histórico.

Walk-forward acepta duración de train, test OOS y step. Cada ventana conserva métricas in-sample y out-of-sample separadas; el agregado utiliza exclusivamente trades OOS. Advierte por menos de tres ventanas, OOS inferior a 30 trades y train positivo con OOS negativo. No existe promoción automática ni búsqueda masiva de parámetros.

Limitaciones: OHLC 1m no conoce el orden intraminuto de ticks; funding depende de la cobertura devuelta por Binance; bid/ask y profundidad históricos no están en las velas; la correlación histórica de cartera es una aproximación. Estos resultados no demuestran rentabilidad ni habilitan LIVE por sí solos.
