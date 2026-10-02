# Operación de FX Engine

V3 Trading Bot muestra Futures V3 Pro y FX Binance Spot como motores independientes en Centro de mando. FX Engine tiene su pantalla con estado, mercado, capital propio, inventario, Fair Value bid/ask, oportunidades, ciclos, rebalanceo e incidentes. Ambos pueden estar RUNNING con capital y controles separados.

## Preparación y PLAY

En FX ingrese capital USDT-equivalent y pulse PLAY. Los cambios de capital se guardan antes del preview, con el motor detenido. Para cambiar entorno o policy avanzada use Guardar FX. PLAY abre un modal con autorización, contexto, inventario objetivo y mercados disponibles. LIVE muestra que la preparación y las operaciones posteriores utilizan dinero Spot real. Confirmar autoriza bootstrap y búsqueda autónoma; no se pide aprobación por arbitraje.

PAPER usa Binance Spot público y fondos ficticios. LIVE necesita `FX_LIVE_ENABLED=true`, claves ya configuradas, permiso Spot, saldo USDT libre suficiente, fees disponibles, libros frescos, filters y ledger conciliado. No requiere permiso withdrawal. La habilitación Futures `LIVE_AUTONOMOUS_ENABLED` es independiente. Seleccionar LIVE no opera ni asigna fondos.

Bootstrap busca aproximadamente 1/3 ARS, USDT y USDC. No introduzca balances ni porcentajes manuales. Cantidades finales dependen de mercado, filtros y fees. Si falta una ruta o un libro está stale, PLAY queda bloqueado; no se sustituye con last price.

## Defaults operativos FX

| Control | Default |
| --- | --- |
| Capital | 100 USDT eq |
| Edge neto mínimo / buffer | 20 / 15 bps |
| Máximo ciclo / porcentaje capital | 20 USDT / 20% |
| Profit esperado mínimo | 0,05 USDT |
| Slippage / book age / cycle age | 15 bps / 2.000 ms / 3.000 ms |
| Plazo leg / concurrencia | 10.000 ms / un ciclo |
| Núcleo / target | ARS-USDT-USDC / 1/3 cada uno |
| Desviación blanda / dura | 8 / 18 puntos porcentuales |
| Costo máximo rebalanceo / cooldown | 40 bps / 60 segundos |
| Recovery costo / notional | 100 bps / 25 USDT |
| PAPER fee / latencia / slippage adverso | 10 bps / 100 ms / 2 bps |
| Puentes permitidos / legs | BTC, ETH, SOL si existen / 3 |
| Pérdida diaria máxima | 3 USDT |

Estos valores son defaults de seguridad, no valores óptimos ni una promesa de rentabilidad. Las opciones avanzadas permiten policy independiente. Un capital pequeño puede quedar bloqueado por lotes, notional, spread o beneficio mínimo; no se relajan filtros para producir operaciones.

## STOP, desarme y recuperación

STOP impide nuevas oportunidades y deja completar/recuperar el ciclo activo. Conserva inventario owned. Desarmar capital FX es una acción distinta, sólo detenida, con preview y confirmación: convierte activos propios a USDT con límites de costo; no vende holdings personales ni borra el ledger. Pueden quedar residuos inferiores a filtros. La autorización contable permanece asignada; no existe retiro/transferencia automática ni reasignación silenciosa.

Cambio PAPER/LIVE requiere STOPPED y ninguna ejecución/rebalanceo pendiente. Cada contexto conserva policy, ledger e historia. FX no usa Reset PAPER Futures y V1 no ofrece una purga FX por esa acción.

DEGRADED bloquea nuevas operaciones. Una orden UNKNOWN exige consulta/conciliación; no reenvíe manualmente la orden del bot. Reconciliar conserva reservas hasta conocer fills y exposición; no inicia PLAY. Si movimientos personales modificaron el piso externo, el operador puede reconocerlos explícitamente cuando owned continúa respaldado. Si faltan fondos owned, no se oculta mediante ajuste contable. Recovery bloqueado por límites queda pendiente para revisión segura.

Restart carga inventario, órdenes, fills y reservas. No inicia búsqueda autónoma nueva ni repite capital inicial. Recupera únicamente operaciones previamente autorizadas cuando mercado, ownership y lease permiten hacerlo. Reiniciar un proceso con Futures/FX activos puede interrumpir gestión local: revise posiciones, órdenes y tareas antes de hacerlo.

## API y actualización

API autenticada `/api/fx`: GET status, config, preview, unwind-preview, cycles, cycles/:id, opportunities/:id; PUT config; POST start, stop, reconcile, unwind. Mutaciones incluyen expectedMode; start exige confirmación y revisión/capital de preview; unwind exige `UNWIND FX`, requestId y confirmación LIVE. FX no hereda el query mode de Futures.

Para instalar el esquema nuevo en una base existente:

```sh
node backend/scripts/migrate-fx.js --dry-run
node backend/scripts/migrate-fx.js
npm test
npm run build
npm run docs:check
npm run doctor
```

El migrador dedicado agrega sólo FX; no normaliza ni resetea datos Futures. El código backend nuevo necesita reinicio en una ventana segura. Build por sí solo no recarga Node. Telegram anuncia estados, incidentes, recovery, rebalanceos importantes y ciclos LIVE confirmados; no envía cada tick u oportunidad.

`npm run fx:doctor` descubre mercados y verifica las rutas HTTP FX contra la DB local sin iniciar motores ni asignar capital. `npm run fx:doctor -- --private` agrega consultas GET de permisos, cuenta y comisiones con las credenciales existentes. No publica claves ni saldos personales; informa si están disponibles 100 USDT. Los permisos nativos `TRD_GRP_*` se contrastan con `permissionSets` de cada símbolo; no se presupone que toda cuenta devuelva el permiso literal SPOT.

[Arquitectura y contabilidad FX](../architecture/fx-engine.md) · [Volver al índice](../README.md)
