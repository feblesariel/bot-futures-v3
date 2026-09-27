# Diagnóstico

- `npm run doctor`: Node, `.env`, secretos, MySQL, esquema, frontend build. No revela secretos.
- Pantalla de carga o error inicial: use **Reintentar**. La vista indica si respondieron backend y MySQL; **Ver detalles técnicos** muestra endpoint/código sin reemplazar el mensaje humano. Una base vacía es válida y debe abrir el asistente de primera ejecución.
- Stablecoin sin contratos: revise que eligió USDC/USDT y que los filtros de volumen/spread no dejaron el universo vacío. V3 valida `contractType`, `status`, `quoteAsset` y `marginAsset` en ExchangeInfo. No inicie el motor hasta encontrar contratos elegibles.
- `DEGRADED` / WS sin datos: revise conectividad a `wss://fstream.binance.com`, firewall/proxy y `MARKET_WS_STALE_MS`. El scanner REST puede funcionar aunque el WS no entregue frames; V3 no abrirá entradas hasta recibirlos. El watchdog resincroniza candles y reconecta con backoff. `MARKET_WS_RECYCLE_MS=10800000` realiza recycle preventivo cada 180 min; `0` lo deshabilita.
- MySQL no disponible: no se abren entradas. Si la cuenta técnica existente funciona, `npm run setup` no pide nuevamente contraseña root. Si la base fue eliminada, setup solicita credenciales administrativas para recrearla sin tocar V2.
- Cambió `APP_MASTER_KEY`: restaure la clave original desde backup; no genere otra si ya hay credenciales cifradas. Nunca copie `.env` a repositorios públicos.
- `LIVE_DISABLED`: es deliberado; `LIVE_AUTONOMOUS_ENABLED=false` por defecto. No lo habilite sólo para silenciar el error. Primero valide conexión privada, posiciones importadas y protección en Binance.
- Posición externa: V3 la importa en lectura y bloquea LIVE autónomo. PAPER puede seguir funcionando. Si no detecta SL/TP correctamente, compare tipo, `positionSide`, side, cantidad y trigger en Binance; no permita entradas LIVE hasta resolverlo.
- `RISK_LOCKED`: revisar pérdida diaria/semanal, drawdown y posiciones abiertas; las posiciones continúan gestionadas.
- `REJECTED_POST_FILL_RISK`: el precio simulado/real o el redondeo volvió inseguro un plan que era válido antes del fill. Es un rechazo esperado; no aumente límites sólo para ocultarlo.
- Backtest y producción difieren: el simulador usa resolución 1m y no conoce orden intraminuto ni profundidad histórica. Funding se incorpora sólo donde Binance entrega datos. Consulte [BACKTESTING](BACKTESTING.md).

Para verificar en una base descartable: `npm run smoke`, `npm run smoke:autonomous`, `npm run smoke:market`, `npm run smoke:shadow`, `npm run smoke:research` y los smokes API. Los que usan `SMOKE_ALLOW_PAPER_DB=1` **escriben History PAPER** y nunca deben apuntar a la base habitual.
