# Trading Bot V3 Autonomous

V3 es una aplicación separada de V2 para investigar y operar oportunidades en Binance USD-M Futures perpetuos. Descubre contratos, filtra liquidez, calcula contexto multitemporal, compara tres familias de setups y limita cada decisión mediante una política de riesgo. El modo inicial es **PAPER**. No hay promesas de rentabilidad.

V3 reutiliza de V2 `binance-api-node@0.13.10`, velas Futures REST/WS, cifrado AES-256-GCM, confirmación financiera REST, cuenta PAPER, estado persistido en MySQL y notificaciones. V2 permanece intacta. V3 usa una base independiente (`trading_v3` por defecto).

## Instalación rápida

Requisitos: Node.js 20+, MySQL 8+ en ejecución. Desde `V3`:

```text
npm run setup
npm start
```

Abra `http://localhost:3003` (o el `PORT` indicado por setup). El asistente instala dependencias, crea `.env` y secretos, prepara base/usuario MySQL, aplica migraciones, crea el único usuario de login, compila el frontend y ejecuta doctor. En una base nueva, la primera sesión abre un asistente breve para elegir PAPER, USDC/USDT, capital y perfil de riesgo. La segunda ejecución de setup preserva claves y datos. Comandos adicionales: `npm run doctor`, `npm run migrate`, `npm run build`, `npm run smoke`.

## Uso inicial seguro

Entre al panel, deje **PAPER**, revise Capital PAPER y límites, y pulse **Iniciar autónomo**. RUNNING requiere velas WS actuales para todos los contratos vigilados. Si Binance WS no entrega datos, el motor queda DEGRADED y **no abre** operaciones. El scanner usa endpoints públicos, por lo que PAPER no necesita API Key privada.

La moneda de liquidación seleccionada define el universo completo: USDC analiza solamente PERPETUAL con `quoteAsset=marginAsset=USDC`; USDT hace lo propio con USDT. La selección usa metadata de ExchangeInfo, no el sufijo del símbolo. El motor hace un escaneo amplio sobre esos contratos elegibles (`topN=20` por defecto) y construye una Active Watch dinámica por potencial de setup, claridad de régimen, liquidez, spread, volatilidad, funding y actividad. Puede abrir hasta tres posiciones PAPER independientes. Capital, PnL, fees y riesgo se expresan en la stablecoin elegida.

LIVE autónomo queda **desactivado por defecto** mediante `LIVE_AUTONOMOUS_ENABLED=false`. Las posiciones externas detectadas se muestran exclusivamente en LIVE, en lectura, y consumen exposición/saldo disponible. Una externa en el mismo contrato bloquea esa entrada; un estado inseguro o presupuesto agotado bloquea nuevas entradas. Nunca se modifican automáticamente. No active LIVE sin validar credenciales, account mode, protecciones y política de riesgo en su propia cuenta; en este entorno no se hicieron operaciones reales.

## Arquitectura

`UniverseService → MarketService → FeatureEngine → RegimeClassifier → Strategies → Scoring → PortfolioRiskEngine → ExecutionService → ExitManager → Decision/Learning`.

Las velas 5m de candidatos llegan por WebSocket y actualizan RSI intravela. Las velas históricas y timeframes 15m/1h/4h se cargan por REST; el escaneo refresca periódicamente. Cuenta, posiciones, órdenes y confirmaciones se consultan por REST. MySQL registra snapshots, posiciones, órdenes, decisiones, métricas y research. Express sirve la API y el frontend compilado en un solo puerto.

Si el Market WS queda stale, el motor bloquea entradas, reconstruye velas por REST y reconecta una sola suscripción por contrato. Sólo vuelve automáticamente a RUNNING tras verificar datos recientes, features calculables, MySQL y, en LIVE, reconciliación segura. STOP no deja una posición PAPER sin seguimiento de precio.

Validación local relevante: `npm run smoke`, `npm run smoke:autonomous`, `npm run smoke:market`, `npm run smoke:shadow` y `npm run smoke:research`. Los smokes que escriben posiciones requieren `SMOKE_ALLOW_PAPER_DB=1` y una base descartable.

Lea [arquitectura](docs/ARCHITECTURE.md), [configuración](docs/CONFIGURATION.md), [manual](docs/USER_MANUAL.md), [glosario](docs/GLOSSARY.md), [PAPER](docs/PAPER_MODE.md), [LIVE](docs/LIVE_MODE.md) y [backtesting/walk-forward](docs/BACKTESTING.md).

Estado del producto: [consolidación de producto](docs/PRODUCT_CONSOLIDATION.md). PAPER/LIVE conservan contextos independientes. **Reiniciar PAPER elimina toda la simulación** y requiere escribir RESET PAPER; no toca LIVE ni secretos. El intervalo del scanner visible gobierna su timer real. Research usa una cartera cronológica compartida en worker y contextos 1h/4h cerrados.

Pruebas aisladas: `npm run smoke:isolated`, `npm run smoke:product`, `npm run smoke:first-run-isolated`, `npm run smoke:research-portfolio`, `npm run smoke:research-worker`. Los runners crean bases/usuarios de prueba separados y los eliminan en `finally`, incluso al fallar; no resetean la cuenta del usuario. `npm run smoke:test-cleanup` verifica esa protección. QA visual opcional: `npm run qa:install`, luego `npm run smoke:visual` o `npm run smoke:visual-first-run`. Usa Edge/Chrome instalado (o `QA_BROWSER_EXECUTABLE`); tooling y resultados no se versionan. Los scripts visuales usan fixtures, no credenciales reales.

Referencias vigentes: [capital/DD](docs/CAPITAL_MANAGEMENT.md), [LIVE](docs/LIVE_MODE.md), [fórmulas exactas](docs/DECISION_ENGINE_AUDIT.md) y [mantenimiento del repositorio](docs/REPOSITORY_MAINTENANCE.md). Los resultados locales de diagnóstico pueden contener datos privados: `reports/` está excluido de Git.
