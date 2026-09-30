# Trading Bot V3 Autonomous

V3 es una aplicación separada de V2 para investigar y operar oportunidades en Binance USD-M Futures perpetuos. Descubre contratos, filtra liquidez, calcula contexto multitemporal, compara tres familias de setups y limita cada decisión mediante una política de riesgo. El modo inicial es **PAPER**. No hay promesas de rentabilidad.

V3 reutiliza de V2 `binance-api-node@0.13.10`, velas Futures REST/WS, cifrado AES-256-GCM, confirmación financiera REST, cuenta PAPER, estado persistido en MySQL y notificaciones. V2 permanece intacta. V3 usa una base independiente (`trading_v3` por defecto).

## Instalación rápida

Requisitos: Node.js 20+, MySQL 8+ en ejecución. Desde `V3`:

```text
npm run setup
npm start
```

Abra `http://localhost:3003` (o el `PORT` indicado por setup). El asistente instala dependencias, crea `.env` y secretos, prepara base/usuario MySQL, aplica migraciones, crea el único usuario de login, compila el frontend y ejecuta doctor. En una base nueva, la primera sesión abre un asistente breve para elegir PAPER, USDC/USDT, capital y perfil de riesgo. La segunda ejecución de setup preserva claves y datos. Comandos adicionales: `npm run doctor`, `npm run migrate`, `npm run build`.

## Uso inicial seguro

Entre al panel, deje **PAPER**, revise Capital PAPER y límites, y pulse **Iniciar autónomo**. RUNNING requiere velas WS actuales para todos los contratos vigilados. Si Binance WS no entrega datos, el motor queda DEGRADED y **no abre** operaciones. El scanner usa endpoints públicos, por lo que PAPER no necesita API Key privada.

La moneda de liquidación seleccionada define el universo completo: USDC analiza solamente PERPETUAL con `quoteAsset=marginAsset=USDC`; USDT hace lo propio con USDT. La selección usa metadata de ExchangeInfo, no el sufijo del símbolo. El motor hace un escaneo amplio sobre esos contratos elegibles (`topN=20` por defecto) y construye una Active Watch dinámica por potencial de setup, claridad de régimen, liquidez, spread, volatilidad, funding y actividad. Respeta maxOpenPositions configurado (default tres). Capital, PnL, fees y riesgo se expresan en la stablecoin elegida.

LIVE autónomo queda **desactivado por defecto** mediante `LIVE_AUTONOMOUS_ENABLED=false`. Las posiciones externas detectadas se muestran exclusivamente en LIVE, en lectura, y consumen exposición/saldo disponible. Una externa en el mismo contrato bloquea esa entrada; un estado inseguro o presupuesto agotado bloquea nuevas entradas. Nunca se modifican automáticamente. No active LIVE sin validar credenciales, account mode, protecciones y política de riesgo en su propia cuenta; en este entorno no se hicieron operaciones reales.

## Arquitectura

`UniverseService → MarketService → FeatureEngine → RegimeClassifier → Strategies → Scoring → PortfolioRiskEngine → ExecutionService → ExitManager → Decision/Learning`.

Las velas 5m de candidatos llegan por WebSocket y actualizan RSI intravela. Las velas históricas y timeframes 15m/1h/4h se cargan por REST; el escaneo refresca periódicamente. Cuenta, posiciones, órdenes y confirmaciones se consultan por REST. MySQL registra snapshots, posiciones, órdenes, decisiones, métricas y research. Express sirve la API y el frontend compilado en un solo puerto.

Si el Market WS queda stale, el motor bloquea entradas, reconstruye velas por REST y reconecta una sola suscripción por contrato. Sólo vuelve automáticamente a RUNNING tras verificar datos recientes, features calculables, MySQL y, en LIVE, reconciliación segura. STOP no deja una posición PAPER sin seguimiento de precio.

Para validar una instalación, utilice `npm run doctor` y compruebe `/health` después de `npm start`. No ejecute pruebas que escriban posiciones contra una base de uso real.

Lea [arquitectura](docs/ARCHITECTURE.md), [configuración](docs/CONFIGURATION.md), [manual](docs/USER_MANUAL.md), [glosario](docs/GLOSSARY.md), [PAPER](docs/PAPER_MODE.md), [LIVE](docs/LIVE_MODE.md) y [backtesting/walk-forward](docs/BACKTESTING.md).

Estado del producto: [consolidación de producto](docs/PRODUCT_CONSOLIDATION.md). PAPER/LIVE conservan contextos independientes. **Reiniciar PAPER elimina toda la simulación** y requiere escribir RESET PAPER; no toca LIVE ni secretos. El intervalo del scanner visible gobierna su timer real. Research usa una cartera cronológica compartida en worker y contextos 1h/4h cerrados.

Referencias vigentes: [capital/DD](docs/CAPITAL_MANAGEMENT.md), [LIVE](docs/LIVE_MODE.md), [fórmulas exactas](docs/DECISION_ENGINE_AUDIT.md) y [mantenimiento del repositorio](docs/REPOSITORY_MAINTENANCE.md). Los resultados locales de diagnóstico pueden contener datos privados: `reports/` está excluido de Git.

La navegación principal contiene Centro de mando, Mercados, Cartera y Configuración. Learning aparece como indicador en el dashboard; cada posición explica su contexto de entrada persistido. Oportunidades, decisiones, Shadow y Research se conservan internamente, sin pantallas cuantitativas en el flujo normal.

Reinversión: ON/OFF, sólo con beneficio neto realizado propio. Aplique `npm run migrate` con el motor detenido en una instalación preparada: la migración existente 015 convierte MANUAL a OFF, sin modificar patrimonio ni historia. Después de pérdida del lease MySQL se exige START explícito; un 500/503 no elimina la sesión web.

La [auditoría vigente](docs/DECISION_ENGINE_AUDIT.md) distingue bugs, diseño e hipótesis. El sizing conserva Stop→riesgo→nocional→cantidad→leverage mínimo y rechaza remanentes inferiores a minimumEffectiveRiskFraction (default0,5 del riesgo solicitado). Detalle diferencia tamaño inicial confirmado de remanente y muestra No disponible cuando falta evidencia histórica. La [suite permanente y validación operativa](docs/REPOSITORY_MAINTENANCE.md) describe `npm test`, integración PAPER y revisión OOS. Esta auditoría se realizó sin dependencias, DB ni Binance: comportamiento, suite, build y UI están **NOT_TESTED_IN_THIS_ENVIRONMENT**. No certifica rentabilidad ni LIVE.
