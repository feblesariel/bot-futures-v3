# Arquitectura

V3 integra Node.js/Express, Sequelize/MySQL y React/Vite. Express sirve frontend y API. Futures V3 Pro utiliza Binance USD-M; FX Engine utiliza Binance Spot con capital, inventario, jobs y health propios. Spot público también proporciona precios para valorar comisiones Futures. [Arquitectura FX](fx-engine.md).

## Pipeline Futures

```text
Universe → Market → Features → Regime → Strategies → Scoring
    → Selection → PortfolioRisk → Execution → ExitManager
    → Reconciliation → Accounting → Learning
```

| Componente | Responsabilidad |
| --- | --- |
| Universe / Scanner | Contratos elegibles, filtros, ranking y Active Watch |
| Market / Features | Velas REST/WS, frescura y contexto multitemporal |
| Regime / Strategies / Scoring | Contexto, setups y calidad interna |
| PortfolioRisk | Presupuesto, cantidad y leverage dentro de límites |
| Execution / ExitManager | Entrada, protecciones y exposición propia |
| Reconciliation / Accounting | Estado exchange, fills, funding y contabilidad |
| Learning / Research | Aprendizaje e investigación separados de ejecución |

[Reglas de decisión](../reference/decision-engine.md) y [estados del motor](autonomous-engine.md).

## FX Engine

FX usa Spot público, books por update IDs, ledger propio, execution legs y recuperación. Tiene estado y capital separados de Futures; puede operar simultáneamente. El observador público inicia sin asignar fondos ni PLAY. [Arquitectura FX](fx-engine.md) y [operación](../operations/fx-engine.md).

## Fuentes de verdad

| Dato | PAPER | LIVE |
| --- | --- | --- |
| Mercado y filtros | Binance público | Binance público |
| Ejecución y balances | Simulador y ledger local | Binance REST |
| Fills, fees y funding realizado | Modelo PAPER | `userTrades` e `income` |
| Intent, ownership y contexto | MySQL V3 | MySQL V3 |
| Valoración multi-activo | No aplica a fees simuladas | Evidencia histórica Spot derivada |

El WebSocket de mercado no confirma fills financieros. Una Order local o un plan tampoco prueban ejecución Binance. [Pipeline y endpoints](../reference/binance-api.md).

## Mercado y concurrencia

Market mantiene una suscripción 5m por contrato vigilado, acotada por `watchN`. REST carga historia y timeframes superiores. El watchdog reconstruye velas por `openTime`, detecta staleness y reconecta con backoff sin duplicar sockets ni timers.

Los guards de decisión, la cola de ejecución y los cupos persistidos controlan concurrencia. El lease MySQL impide dos procesos propietarios sobre la misma base. Execution persiste intent y `clientOrderId` antes del POST; recovery consulta su resultado sin reenviar ENTRY.

`EngineActivity` proyecta actividad de las tareas reales del motor en el snapshot del dashboard. Sus marcas de scan/análisis/evaluación son observacionales y se limpian al terminar; no intervienen en trading ni generan persistencia o requests adicionales. El backend decide mensajes y prioridades; React presenta la proyección y retira información caducada. [Actividad y legibilidad](autonomous-engine.md#estados-degradados-y-recuperación).

## Persistencia y contextos

PAPER y LIVE conservan políticas, monedas, datasets y versiones de aprendizaje independientes. Cambiar contexto exige motor detenido, ninguna posición propia abierta y ningún Research en ejecución. Se esperan trabajos en vuelo, descartan respuestas antiguas y reconstruyen mercado y caches.

Position conserva policy, Opportunity y snapshots JSON. Orders/Fills preservan ejecución e IDs. `allocation.sizing` representa el plan; `thesis.initialExecution`, la exposición inicial confirmada. `remainingQuantity`, nocional y margen representan la exposición actual.

`position-history.js` proyecta el detalle financiero, incluido `unrealizedResult.accumulatedNetPnl`; `commissionPresentation` comparte el desglose de fees entre Accounting y posiciones. React sólo formatea estas proyecciones. El modal presenta resumen, gestión, timeline y motivos principales; la evidencia completa continúa en API y persistencia sin renderizar secciones avanzadas. Funding y cambios de stop tienen eventos discretos; MFE/MAE utiliza checkpoints en lugar de logs por tick. [Presentación contable](../reference/live-commissions.md#presentación-en-la-stablecoin-activa).

## Comisiones y seguridad

`commission-prices.js` sólo consulta datos públicos. `commissions.js` conserva nativos, evidencia y reservas por fill. Accounting separa confirmados de estimaciones; Learning espera netos completos. [Comisiones LIVE](../reference/live-commissions.md).

Incertidumbre de ejecución, protección u ownership bloquea entradas. Una valoración pendiente puede ser warning si ejecución y reserva son válidas. STOP/PAUSE no eliminan protecciones Binance; apagar Node interrumpe la gestión dinámica local.

## Validación

Tests permanentes usan modelos y transporte aislados, sin credenciales ni DB operativa. Research utiliza un worker y portafolio cronológica compartida. ML/LLM no forma parte del loop de trading. Build, doctor, tests, lecturas y órdenes reales tienen alcances distintos: [Mantenimiento](../operations/repository-maintenance.md).

## Motor estratégico V3 Pro

StrategyEngine ejecuta exclusivamente V3 Pro (alpha.js) en PAPER/LIVE. mergePolicy normaliza selecciones heredadas a 3.1; las versiones históricas permanecen crudas para presentación y estadísticas. No existe algoritmo ni factory productivo Base. La revalidación precede PortfolioRisk/Execution y se repite tras lecturas asíncronas.

FeatureEngine añade pace, ATR relativo por observación, separación EMA/ATR, eficiencia direccional y calidad de vela sin sustituir features V3. ExitManager utiliza exclusivamente snapshot de cada posición; PARTIAL_RUNNER conserva SL obligatorio y TP distante confirmado mediante las rutas LIVE existentes. trade-analytics.js proyecta hitos/extremos y beta/residuales descriptivos, sin modificar presupuestos de riesgo. Research usa el mismo core y mantiene ejecución histórica fuera del proceso operativo.

## Presentación de notificaciones y credenciales

notification-formatters.js centraliza idioma, números y plantillas Telegram a partir de datos confirmados; no calcula resultados financieros ni decide eventos. Los call sites existentes cambian sólo texto, manteniendo disparadores y envío no bloqueante. credential-status.js proyecta presencia de secretos sin descifrarlos ni serializarlos. Las conexiones distinguen configuración, activación y diagnóstico. Research permanece en backend y su presentación está fuera de navegación; la ruta anterior se normaliza a Centro de mando.

## Oportunidades y proyección de observabilidad

La pantalla Oportunidades proyecta Opportunities persistidas, una fila por oportunidad, y termina en la entrega de la entrada a Portafolio. `opportunity-lifecycle.js` define como activas `DETECTED`, `WATCHING` y `READY`; los estados terminales nunca cuentan. La vista no deduce estados desde el reloj: maintenance registra explícitamente el vencimiento. Centro de mando y el tab En evaluación comparten el mismo dataset `activeDecisions` del dashboard y su total, sin contadores independientes.

`GET /api/decision-opportunities` pagina por estado; `GET /api/decision-opportunities/:id` proyecta conclusión, timeline, checklist, score, política persistida y vínculo a posición. Las rutas anteriores de auditoría siguen disponibles. La vista activa reutiliza la actualización del dashboard; el histórico se consulta sólo al elegirlo. Ninguna de estas lecturas ejecuta scanner, estrategias, scoring, Research ni llamadas Binance.

La observabilidad adicional vive en los JSON existentes de Opportunity y Events RSI. Los writes de historia se serializan por Opportunity. Los resets se registran downstream; un fallo de esa telemetría no cambia health ni permisos de trading. No se agregan columnas, migraciones ni una nueva purga.

---

[Volver al índice](../README.md)
