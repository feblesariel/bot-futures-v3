# Scanner de mercado

`UniverseService` consulta exchange info, tickers 24 h, bid/ask y premium/funding públicos USD-M. Selecciona exclusivamente perpetuos TRADING cuyo `quoteAsset` y `marginAsset` coinciden con la stablecoin global elegida (USDC o USDT), además de volumen mínimo y spread máximo configurables. Nunca mezcla ambos portfolios y no usa el sufijo como fuente de verdad. Blacklist/whitelist opcionales viven en la política avanzada.

Stage A ordena por actividad y analiza `topN` (30 por defecto) con velas 5m/15m/1h/4h vía REST. Calcula régimen, features y proximidad a setup. Stage B calcula `watchPriorityScore`: liquidez 20%, spread 15%, volatilidad adecuada 15%, claridad de régimen 20%, proximidad a setup 20%, funding 5% y actividad 5%. No es probabilidad de ganar.

`watchN` (8 por defecto, máximo 10) recibe updates 5m por WS. La selección se recalcula cada ciclo, usa residencia mínima e histéresis de ocho puntos para evitar thrashing. Un contrato con mayor potencial puede desplazar a otro aunque tenga menos volumen. Cada timeframe guarda `lastUpdated`; uno stale invalida oportunidades nuevas. El timer real usa `policy.scanMinutes` (default 5, mínimo 1 minuto), sin depender de la variable histórica SCAN_INTERVAL_MS. Régimen 1h/4h utiliza velas cerradas; timing 5m/15m puede incluir vela en formación. La correlación de returns 1h se alinea por timestamp compartido, no por posición en un array.

El spread se calcula `(ask-bid)/mid × 100`; funding y próximo funding se registran como contexto. La profundidad es un proxy de top-of-book (`bidQty/askQty` y nocional visible), no un libro completo. Esto limita la precisión del costo esperado en instrumentos con profundidad irregular.

## Observabilidad en Mercados

Watch Score en tabla y chips Active Watch, spread y funding se presentan con dos decimales fijos. Spread/funding conservan la unidad porcentual; funding convierte tasa decimal×100. Ausencia de dato muestra —. Este formato de presentación no modifica valores, filtros ni ranking del motor.

Watch Score conserva escalas fijas spread0,12% y abs funding0,002. Los filtros configurables gobiernan elegibilidad; cambiar esos filtros no redefine la escala histórica del ranking. `referenceScales` en /api/scanner publica esa distinción. Se eligió conservar comparabilidad y documentar la separación, sin alterar ranking a partir de pérdidas recientes. Active Watch sigue con residencia/histéresis actuales.

Recall Top20/30/50 requiere observación ampliada contemporánea Top50 con detector independiente, lifecycle completo y tiempos medidos. [scannerRecall en Research](../research/backtesting.md) devuelve INSUFFICIENT_DATA si falta el panel o está incompleto; previews aislados no prueban oportunidades perdidas. El costo informado suma tiempos de análisis, no latencia concurrente. No cambia automáticamente topN ni watchN, ni añade streams. La adquisición del panel y la performance requieren medición operativa separada.

`GET /api/scanner` expone `analyzed` con los scores y desgloses que el motor ya
guardó en `MarketSnapshot`, filtrados por modo, stablecoin y `cycleId` vigente.
No vuelve a calcular prioridades ni selecciona contratos. Las lecturas de un
ciclo finalizado se reutilizan en memoria; durante un ciclo en curso pueden
aparecer resultados parciales, identificados con `inProgress`.

La tabla distingue Active Watch (selección real del motor), Analizado (análisis
amplio sin Active Watch) y Elegible (sin análisis amplio en este ciclo). Un
contrato fuera del nuevo Top N no conserva su score anterior. El orden opcional
por Watch Score sólo ordena la presentación y deja valores sin score al final;
no altera residencia, histéresis, ranking ni operaciones. No se muestra un rank
numérico: los snapshots no guardan el orden canónico de desempate del scanner.

Un cambio de API requiere cargar el backend actualizado en una ventana operativa
preparada. Compilar el frontend no reemplaza el proceso Node en ejecución.

## V3 Pro y medición de recall

Top N, Active Watch, residencia e histéresis no se cambian automáticamente. Con V3 Pro seleccionado, preview utiliza evidencia de pullback, estructura, compresión, expansión y cuerpo; no avanza lifecycle ni consume señales. V3 mantiene previews compatibles.

Research ofrece Capturar observación Top20/30/50 (POST /api/research/scanner-recall). Un collector independiente lee datos públicos de Top50, sin alterar Universe/Market operativos ni crear WS. Conserva lifecycle separado V3 Base / V3 Pro, cuenta episodios de setup válido por timestamp/volumen y persiste panel en BacktestRun. Capturas repetidas dentro de30s se reutilizan; gaps>5min reinician lifecycle. No es adquisición automática del dashboard.

Recall mide setups observados frente a Top50, no admisión de portafolio, recall intratick ni universo completo. Los reads ocurren dentro de una ventana, no simultáneamente. Panel incompleto implica INSUFFICIENT_DATA; sin señales recall=null, nunca100% inventado. Los tiempos son sumas de análisis/captura, no latencia concurrente. Aún se necesita medición prolongada para decidir Top N.

---

[Volver al índice](../README.md)
