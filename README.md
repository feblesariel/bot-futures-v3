# Binance Futures Trading Bot V3

Aplicación para investigar y operar contratos perpetuos de Binance USD-M Futures. Integra datos de mercado, selección de oportunidades, límites de portafolio, ejecución, gestión de posiciones y trazabilidad en MySQL. Express sirve la API y el frontend React en un solo puerto.

El modo inicial es **PAPER**. **LIVE utiliza dinero real** y está deshabilitado por defecto mediante `LIVE_AUTONOMOUS_ENABLED=false`. V3 utiliza una base independiente de V2 y conserva contextos separados para PAPER y LIVE.

## V3 Base y V3 Pro

V3 Base y V3 Pro son versiones productivas de un único motor estratégico determinista, disponibles en PAPER y LIVE con selección independiente por contexto. El código nuevo no activa V3 Pro ni cambia la selección LIVE. Configuración exige motor detenido y sin posiciones propias abiertas para cambiar versión; cada posición conserva su policy/version snapshot. PAPER simula ejecución/costos; LIVE confirma Binance. [Estrategias](docs/trading/strategies.md), [configuración](docs/operations/configuration.md) y [comparación Research](docs/research/backtesting.md).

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
| `npm run migrate` | Aplicar migraciones en una ventana operativa preparada |

Un build no carga cambios en el backend que ya está ejecutándose. Tests y consultas de lectura tampoco certifican ejecución LIVE segura; las órdenes reales requieren un procedimiento autorizado y supervisado.

No se versionan credenciales, dependencias, bundles, logs ni reportes privados. Las migraciones y los tests permanentes forman parte del sistema y se conservan.
