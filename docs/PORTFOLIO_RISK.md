# Riesgo de cartera

Política hard: capital asignado, riesgo máximo/trade, riesgo total, riesgo LONG/SHORT, concentración por estrategia/símbolo/correlación, pérdida diaria/semanal, drawdown, leverage y posiciones máximas. El sizing define stop antes que cantidad: `riskUSD = riskBasis × risk%`, `notional = riskUSD / distanciaStop`; luego cuantiza por filtros Binance y recalcula riesgo. Leverage es el entero mínimo que cabe en margen/bracket, con buffer de liquidación respecto del stop. ISOLATED es el modo LIVE autónomo permitido.

El riesgo máximo se multiplica sólo hacia abajo por calidad, volatilidad, correlación, liquidez, drawdown y evidencia histórica suficiente. La correlación Pearson usa retornos rolling 1h; sin muestra suficiente se asume alta por seguridad. El fill se revalida contra todos los hard limits. Límites diarios/semanales y drawdown bloquean **nuevas entradas**, no el manejo de posiciones. Estados: NORMAL, REDUCED_RISK, CAPITAL_PRESERVATION, RISK_LOCKED.

Una posición LIVE externa bloquea por ahora el inicio autónomo LIVE: se muestra sólo lectura y no se infiere un riesgo de stop confiable. PAPER permanece independiente y utilizable. Nunca se usa martingale, averaging down ni aumento de leverage para recuperar pérdidas.
