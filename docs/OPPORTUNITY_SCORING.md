# Score de oportunidades

`score()` es determinista para la misma oportunidad. El breakdown persistido contiene `base`, régimen, setup, estructura, momentum, volumen, liquidez, volatilidad, R:R, spread, funding, correlación, ajuste histórico y `finalScore`. El ajuste histórico queda limitado a ±5 y exige muestra suficiente.

El score total se acota a 0-100. `minScore=70` por defecto es un criterio de ranking, no una probabilidad ni un óptimo validado. Empates prefieren R:R, liquidez, menor spread/funding y menor concentración. Después del score aún pueden rechazar riesgo, correlación, capital, filtros, cooldown, oportunidad stale o salud del sistema. El lifecycle persistido usa DETECTED/WATCHING/READY/EXECUTED/REJECTED/EXPIRED/INVALIDATED.
