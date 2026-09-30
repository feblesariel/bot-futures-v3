# Arquitectura V3

V3 vive en `V3/` y no modifica V2. Backend Node/Express/Sequelize/MySQL; frontend React/Vite servido por Express después de `npm run build`. `binance-api-node@0.13.10` continúa como cliente Futures; `BinanceService` encapsula endpoints públicos, firmados y WebSocket.

Pipeline: Universe (perpetuos USD-M USDT/USDC) → filtro volumen/spread → velas 5m/15m/1h/4h → features → régimen → setups → scoring → selección por score → cartera/riesgo → ejecución PAPER/LIVE → gestión de salidas → diario de decisiones y aprendizaje.

`MarketService` usa un WS de velas 5m por contrato vigilado, acotado por `watchN` (máximo 10, default 5). No abre cientos de sockets. Reconstruye velas por `openTime`, vigila staleness, descarga velas REST y reconecta con backoff. Una reconexión programada ocurre cada 180 min por defecto. Sólo un socket por contrato y un watchdog/recycle timer por proceso. El motor sólo declara RUNNING cuando todos los streams vigilados tienen precio y features actuales.

Binance REST es autoridad para cuenta, posiciones, órdenes y protecciones LIVE. WS nunca confirma un fill financiero. En PAPER sólo se usan endpoints públicos para datos de mercado; la ejecución y balances son locales. `ExecutionService` usa lock e IDs `BOTV3_<id>_<tipo>` y no reenvía a ciegas una orden de estado incierto. `RECONCILING` impide nuevas entradas.

Las protecciones USD-M se consultan mediante `GET /fapi/v1/openAlgoOrders` y se crean mediante `POST /fapi/v1/algoOrder`; las órdenes MARKET normales usan `/fapi/v1/order`. La reconciliación periódica consulta órdenes por símbolo abierto para evitar el peso alto de pedir todas las órdenes sin símbolo. En el preflight LIVE sí se consulta la lista completa una vez para detectar órdenes ajenas. Referencias: [Binance USD-M REST Trade](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/trade) y [binance-api-node](https://github.com/ccxt/binance-api-node).

`Configuration` es singleton; al abrir una posición se guardan política y oportunidad originales. Las ediciones de configuración requieren motor detenido. MySQL no se cierra con STOP/PAUSE. El servidor usa lock MySQL para impedir dos procesos V3 sobre la misma base. Shutdown deja intactas las órdenes protectoras Binance.

El modo LIVE autónomo está deshabilitado por defecto y no se probó con dinero real en este entorno. Consulte [LIVE_MODE](LIVE_MODE.md).

La auditoría agrega módulos pequeños: paper-costs (modelo adverso compartido), position-history (proyección financiera basada en evidencia) y research-analysis (buckets, recall/hash/gate OOS). Se reutilizan thesis/portfolio/scoreBreakdown/exitState JSON existentes, sin nuevas tablas/migraciones. allocation.sizing y thesis.initialExecution separan intención y fill confirmado de exposición remanente.

La suite backend/test usa Node test runner con modelos/config reemplazados antes de importar servicios; no abre DB, servidor ni cuenta. Requiere las dependencias normales ya instaladas para importar indicadores/librerías, pero no necesita una base. No se ejecutó aquí. Research mantiene worker/cartera compartida y fases de observación→features completos→detección→ranking→ejecución. ML/LLM permanece fuera del pipeline. [Estado/validación](REPOSITORY_MAINTENANCE.md).
## Incidentes DEGRADED

Configuration.state gobierna entradas; /health describe causa y recuperación. Mercado, DB transitoria y REST público pueden auto-recuperarse en PAPER tras las validaciones de AUTONOMOUS_ENGINE.md. Lease perdido, incertidumbre financiera o fallo desconocido exigen START. Exits PAPER continúan con DB y precios frescos. Event registra ENGINE_STATE_CHANGED sin repetir la misma transición. Un crash/reboot necesita arranque externo y después START manual.

## Proyección de auditoría de posiciones

`position-history.js` es el presenter financiero de detalle. Une Position, policy/thesis snapshots, Orders, Fills y eventos relacionados; React no reconstruye fórmulas financieras. La lista recibe un resumen liviano desde `positionView`; `/api/positions/:id` agrega toda la timeline. Se reutilizan JSON y tablas existentes, sin migración. Los nuevos pagos de funding se guardan como eventos discretos en `fundingState.events`.
# Flujo LIVE y fuentes de verdad

El mapa etapa por etapa, inventario de endpoints USD-M y límites de validación están en [LIVE_AUDIT_2026-09-30.md](LIVE_AUDIT_2026-09-30.md). `positionRisk`, órdenes, userTrades, income y account de Binance son autoridad para exposición, fills, funding realizado y balances; `Position`, `Order`, `Fill` y Events preservan intent, ownership e historia de V3. La valuación histórica de fees de otra moneda es un estado explícito, no una conversión implícita.
