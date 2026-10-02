# V3 Trading Bot

Aplicación con dos motores financieros: Futures V3 Pro para contratos perpetuos USD-M y FX Engine para arbitraje relativo Binance Spot. Integra datos de mercado, selección de oportunidades, límites de portafolio, ejecución, gestión de posiciones y trazabilidad en MySQL. Express sirve la API y el frontend React en un solo puerto.

El modo inicial es **PAPER**. **LIVE utiliza dinero real**. Futures y FX tienen habilitaciones independientes, desactivadas por defecto: `LIVE_AUTONOMOUS_ENABLED=false` y `FX_LIVE_ENABLED=false`. V3 utiliza una base independiente de V2 y conserva contextos separados para PAPER y LIVE.

## Futures V3 Pro y FX Engine

Futures ejecuta exclusivamente V3 Pro. Configuraciones antiguas se normalizan a 3.1 sin reescribir historia; Legacy V3 Base es sólo una etiqueta histórica. FX tiene PAPER/LIVE, capital e inventario independientes y bootstrap autónomo tras PLAY confirmado. Ambos pueden estar RUNNING simultáneamente. [Arquitectura FX](docs/architecture/fx-engine.md) y [operación FX](docs/operations/fx-engine.md).

## Instalación

Requiere Node.js 20+ y MySQL 8+. Desde la raíz de este proyecto:

```sh
npm run setup
npm start
```

Abra `http://localhost:3003`, o el puerto configurado. Setup instala dependencias, prepara configuración y secretos, aplica migraciones, crea el usuario de acceso y compila el frontend. En una base nueva, el asistente inicial permite elegir moneda, capital PAPER y límites de riesgo.

Consulte [Instalación](docs/getting-started/installation.md) y [Mantenimiento](docs/operations/repository-maintenance.md) antes de actualizar una instalación existente.

## Lectura de resultados

Comisiones hoy muestra el total en USDT/USDC con dos decimales, o «< 0,01» si es positivo y menor a un centavo; el desglose conserva precisión. Una valoración incompleta separa subtotal confirmado y pendientes. El detalle de posición muestra resumen, gestión, timeline y motivos principales; la evidencia técnica permanece en API y persistencia. Cerrar todas pausa entradas y cierra sólo posiciones propias del contexto activo, sin reanudación automática. [Manual de uso](docs/getting-started/user-manual.md).

## Documentación

El [índice de documentación](docs/README.md) reúne las guías por tema:

- [Manual de uso](docs/getting-started/user-manual.md): panel, posiciones y estados operativos.
- [Configuración](docs/operations/configuration.md): políticas, fuentes y separación por modo.
- [PAPER](docs/operations/paper-mode.md) y [LIVE](docs/operations/live-mode.md): comportamiento y condiciones de operación.
- [Arquitectura](docs/architecture/overview.md): componentes y fuentes de datos.
- [Capital y contabilidad](docs/reference/capital-management.md), [comisiones LIVE](docs/reference/live-commissions.md) y [reconciliación](docs/reference/order-reconciliation.md).
- [Diagnóstico](docs/operations/troubleshooting.md): evidencia y recuperación segura.

## Comandos

| Comando | Uso |
| --- | --- |
| `npm run setup` | Preparar una instalación |
| `npm run install:all` | Instalar dependencias de backend y frontend |
| `npm start` | Iniciar el servidor |
| `npm test` | Ejecutar las pruebas aisladas |
| `npm run build` | Compilar el frontend |
| `npm run doctor` | Inspeccionar configuración, MySQL, esquema y build |
| `npm run docs:check` | Comprobar estructura y enlaces locales de documentación |
| `npm run fx:doctor -- --private` | Validar mercados, API FX, permisos y fees por lectura, sin operar |
| `npm run migrate` | Aplicar migraciones en una ventana operativa preparada |

Un build no carga cambios en el backend que ya está ejecutándose. Tests y consultas de lectura tampoco certifican ejecución LIVE segura; las órdenes reales requieren un procedimiento autorizado y supervisado.

No se versionan credenciales, dependencias, bundles, logs ni reportes privados. Las migraciones y los tests permanentes forman parte del sistema y se conservan.
