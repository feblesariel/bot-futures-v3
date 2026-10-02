# Documentación de V3 Trading Bot

Guías de uso y referencias técnicas. La documentación canónica conserva comportamiento y procedimientos; los resultados puntuales se comunican en la entrega, sin añadir informes de incidentes al repositorio.

## Cómo empezar

Para una instalación nueva, lea Instalación y Manual de uso. Para una cuenta operativa, revise Configuración, el modo activo y Diagnóstico. Para modificar código, consulte Arquitectura, la referencia del componente y Mantenimiento.

## Instalación y uso

| Documento | Contenido |
| --- | --- |
| [Instalación](getting-started/installation.md) | Requisitos, setup, secretos y desarrollo local |
| [Manual de uso](getting-started/user-manual.md) | Navegación, capital, posiciones y estados |

## Operación

| Documento | Contenido |
| --- | --- |
| [Configuración](operations/configuration.md) | Políticas, variables y clasificación por modo |
| [PAPER](operations/paper-mode.md) | Simulación de fills, costos y capital |
| [FX Engine](operations/fx-engine.md) | Capital Spot, PLAY/STOP, seguridad y rebalanceo |
| [LIVE](operations/live-mode.md) | Preflight, ownership y ejecución real |
| [Diagnóstico](operations/troubleshooting.md) | Síntomas, evidencia y recuperación |
| [Mantenimiento](operations/repository-maintenance.md) | Archivos, pruebas, actualizaciones y retención |

## Arquitectura

| Documento | Contenido |
| --- | --- |
| [Visión general](architecture/overview.md) | Componentes y fuentes de verdad |
| [Arquitectura FX](architecture/fx-engine.md) | Graph, books, ownership, ejecución y contabilidad Spot |
| [Motor autónomo](architecture/autonomous-engine.md) | Decisiones, estados y recuperación |

## Referencias técnicas y financieras

| Documento | Contenido |
| --- | --- |
| [Capital y contabilidad](reference/capital-management.md) | Equity, cash, margen, PnL y reinversión |
| [Riesgo de portafolio](reference/portfolio-risk.md) | Presupuestos, sizing y restricciones |
| [Comisiones LIVE](reference/live-commissions.md) | Evidencia nativa, conversión histórica y reservas |
| [Integración Binance](reference/binance-api.md) | Pipeline y endpoints |
| [Reconciliación de órdenes](reference/order-reconciliation.md) | Respuestas inciertas, no-fill e idempotencia |
| [Motor de decisiones](reference/decision-engine.md) | Fórmulas, reglas y trazabilidad |
| [Glosario](reference/glossary.md) | Definiciones y unidades |

## Mercado y estrategias

| Documento | Contenido |
| --- | --- |
| [Scanner](trading/market-scanner.md) | Universo, filtros y Active Watch |
| [Clasificación de régimen](trading/regime-classification.md) | Contexto y compatibilidad |
| [Estrategias](trading/strategies.md) | Mean Reversion, Trend Pullback y Breakout |
| [Score de oportunidades](trading/opportunity-scoring.md) | Calidad interna y ranking |

## Investigación

| Documento | Contenido |
| --- | --- |
| [Aprendizaje](research/learning-engine.md) | Muestras, contexto y Champion/Challenger |
| [Backtesting](research/backtesting.md) | Research, walk-forward y límites históricos |

## Convenciones editoriales

- Contenido en español; identificadores de código y APIs conservan su forma original.
- Archivos en inglés, minúsculas y `kebab-case`, agrupados por tema.
- Un título principal por documento y enlaces relativos.
- Una referencia principal por concepto; las guías enlazan fórmulas en lugar de duplicarlas.
- Ejemplos identificados, sin datos ni IDs de cuentas operativas.
- Fechas, conteos de tests y estados de runtime pertenecen a registros de validación, no a guías permanentes.

Ejecute `npm run docs:check` después de mover o editar documentos.
