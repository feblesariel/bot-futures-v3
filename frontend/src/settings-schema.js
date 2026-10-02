const field = (label, description, unit, range, effect, scale = 1) => ({
  label,
  description,
  unit,
  range,
  effect,
  scale,
});
const limitEffect =
  "Aumentarlo permite más exposición; reducirlo limita las operaciones admitidas. No garantiza un mejor resultado.";
export const futuresFields = {
  allocatedCapital: field(
    "Capital autorizado",
    "Fondos que Futuros puede utilizar. El resto del saldo de Binance no amplía esta autorización.",
    "moneda seleccionada",
    "Mayor que 0",
    limitEffect,
  ),
  maxRiskPerTradePct: field(
    "Riesgo máximo por operación",
    "Porcentaje máximo del capital operativo que puede perderse si el precio alcanza el Stop Loss.",
    "%",
    "Mayor que 0 y hasta el riesgo total",
    limitEffect,
  ),
  maxTotalOpenRiskPct: field(
    "Riesgo total abierto",
    "Máxima pérdida planificada sumando las posiciones propias abiertas.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxDirectionalRiskPct: field(
    "Riesgo por dirección",
    "Límite agregado para posiciones LONG o SHORT.",
    "%",
    "Hasta el riesgo total",
    limitEffect,
  ),
  maxStrategyRiskPct: field(
    "Riesgo por estrategia",
    "Máximo riesgo simultáneo dentro de una estrategia.",
    "%",
    "Hasta el riesgo total",
    limitEffect,
  ),
  maxCorrelatedRiskPct: field(
    "Riesgo correlacionado",
    "Limita la exposición a contratos que se mueven de forma similar.",
    "%",
    "Hasta el riesgo total",
    limitEffect,
  ),
  maxSymbolRiskPct: field(
    "Riesgo por contrato",
    "Riesgo máximo propio en un mismo contrato.",
    "%",
    "Hasta el riesgo por operación",
    limitEffect,
  ),
  maxDailyLossPct: field(
    "Pérdida máxima diaria",
    "Pausa nuevas entradas cuando el resultado del día contable alcanza este límite.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxWeeklyLossPct: field(
    "Pérdida máxima semanal",
    "Límite de pérdida durante la semana contable.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxDrawdownPct: field(
    "Caída máxima del patrimonio",
    "Caída tolerada desde el máximo de patrimonio propio registrado.",
    "%",
    "Mayor que 0",
    limitEffect,
  ),
  maxLeverage: field(
    "Apalancamiento máximo",
    "Techo de apalancamiento; el tamaño también respeta capital, riesgo y límites de Binance.",
    "veces",
    "1 a 20",
    limitEffect,
  ),
  maxOpenPositions: field(
    "Posiciones simultáneas",
    "Máximo de posiciones propias abiertas al mismo tiempo.",
    "posiciones",
    "1 a 10",
    limitEffect,
  ),
  topN: field(
    "Mercados a analizar",
    "Cantidad máxima de contratos líquidos evaluados en cada escaneo.",
    "contratos",
    "1 a 50",
    "Más mercados amplían la búsqueda y el costo de consultas; menos la acotan.",
  ),
  watchN: field(
    "Mercados en seguimiento",
    "Cantidad de contratos observados de forma continua después del ranking.",
    "contratos",
    "1 a 10; no mayor al universo",
    "Más contratos amplían el seguimiento; menos reducen las suscripciones.",
  ),
  watchMinResidenceMinutes: field(
    "Permanencia mínima en seguimiento",
    "Evita cambios frecuentes del conjunto de contratos observados.",
    "min",
    "Mayor o igual que 0",
    "Un valor mayor conserva los contratos por más tiempo.",
  ),
  minQuoteVolume: field(
    "Volumen diario mínimo",
    "Liquidez mínima en moneda de cotización para admitir un contrato.",
    "moneda / 24 h",
    "Mayor que 0",
    "Aumentarlo exige más liquidez y reduce el universo.",
  ),
  maxSpreadPct: field(
    "Spread máximo",
    "Diferencia máxima admitida entre compra y venta.",
    "%",
    "Mayor que 0",
    "Reducirlo exige precios de compra y venta más cercanos.",
  ),
  maxFundingAbs: field(
    "Funding máximo absoluto",
    "Máximo costo de funding admitido al evaluar entradas.",
    "%",
    "Mayor o igual que 0",
    "Reducirlo excluye contratos con funding más alto.",
    100,
  ),
  minScore: field(
    "Calidad mínima de la señal",
    "Umbral de admisión del sistema de evaluación de Futuros. FX no utiliza esta escala.",
    "puntos / 100",
    "Mayor que 0 y hasta 100",
    "Aumentarlo exige más calidad antes de entrar; reducirlo admite más señales.",
  ),
  scanMinutes: field(
    "Intervalo de escaneo",
    "Tiempo entre actualizaciones del universo de contratos.",
    "min",
    "Mayor que 0 y hasta 1.440",
    "Un intervalo mayor reduce consultas; uno menor actualiza más seguido.",
  ),
  symbolCooldownMinutes: field(
    "Espera entre operaciones",
    "Tiempo de espera antes de volver a operar el mismo contrato.",
    "min",
    "Mayor o igual que 0",
    "Aumentarlo espacia las entradas sobre un mismo contrato.",
  ),
  opportunityTtlMinutes: field(
    "Vigencia de una señal",
    "Tiempo máximo de una oportunidad antes de volver a exigir evidencia nueva.",
    "min",
    "Mayor que 0",
    "Una vigencia mayor conserva señales más tiempo, siempre con revalidación.",
  ),
  paperFeePct: field(
    "Comisión simulada",
    "Costo de comisión aplicado a cada ejecución PAPER.",
    "%",
    "Mayor o igual que 0",
    "Aumentarlo eleva el costo de la simulación; no modifica las comisiones LIVE.",
  ),
  paperSlippagePct: field(
    "Deslizamiento simulado",
    "Cambio adverso de precio aplicado a las ejecuciones PAPER.",
    "%",
    "Mayor o igual que 0",
    "Aumentarlo vuelve la simulación más exigente.",
  ),
  paperAdaptiveSlippageMaxPct: field(
    "Deslizamiento adaptativo máximo",
    "Límite de deslizamiento simulado según condiciones del mercado.",
    "%",
    "Mayor o igual que 0",
    "Un techo mayor admite más costo adverso en PAPER.",
  ),
  liveFeeEstimatePct: field(
    "Reserva estimada para comisiones",
    "Estimación preventiva del tamaño LIVE; la contabilidad utiliza comisiones reales confirmadas.",
    "%",
    "Mayor que 0 y hasta 1",
    "Aumentarlo reserva más capital antes de conocer las ejecuciones.",
  ),
  correlationThreshold: field(
    "Umbral de correlación",
    "Similitud de movimiento a partir de la cual se limita el riesgo conjunto.",
    "coeficiente",
    "0 a 1",
    "Reducirlo considera correlacionados más contratos.",
  ),
  minimumEffectiveRiskFraction: field(
    "Tamaño mínimo útil",
    "Fracción del riesgo solicitado que debe sobrevivir a los límites del portafolio.",
    "%",
    "Mayor que 0 y hasta 100",
    "Aumentarlo rechaza operaciones demasiado reducidas por los límites.",
    100,
  ),
  liquidationSafetyMultiple: field(
    "Distancia de seguridad a liquidación",
    "Margen exigido entre Stop Loss y liquidación según el riesgo de la operación.",
    "veces",
    "Mayor que 0",
    "Aumentarlo exige mayor distancia de seguridad.",
  ),
  minimumSampleSize: field(
    "Muestra mínima para aprendizaje",
    "Operaciones suficientes antes de habilitar ajustes respaldados por evidencia.",
    "operaciones",
    "Entero mayor que 0",
    "Aumentarlo exige más evidencia antes de ajustar.",
  ),
  learningWindowTrades: field(
    "Ventana de aprendizaje",
    "Máximo de operaciones recientes utilizadas para aprender.",
    "operaciones",
    "Entero mayor que 0",
    "Aumentarlo incluye más historia; reducirlo enfatiza datos recientes.",
  ),
  learningHalfLifeDays: field(
    "Peso de la evidencia reciente",
    "Tiempo para reducir a la mitad el peso de una observación histórica.",
    "días",
    "Mayor que 0",
    "Aumentarlo conserva más peso en datos antiguos.",
  ),
  regimeMinSeparationAtr: field(
    "Separación mínima de tendencia",
    "Separación mínima normalizada por volatilidad para validar el contexto.",
    "ATR",
    "0 a 1",
    "Aumentarlo exige una tendencia más definida.",
  ),
  regimeMinEfficiency: field(
    "Eficiencia mínima de tendencia",
    "Consistencia del movimiento necesaria para considerar un contexto de tendencia.",
    "coeficiente",
    "0 a 1",
    "Aumentarlo exige movimientos menos erráticos.",
  ),
  dynamicScoreEnabled: field(
    "Evaluación adaptativa",
    "Utiliza la evaluación productiva de calidad de señal según su contexto.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo permite la evaluación contextual existente.",
  ),
  useRelativeAtr: field(
    "Volatilidad relativa",
    "Compara la volatilidad con el comportamiento reciente del contrato.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo utiliza la comparación contextual de volatilidad.",
  ),
  learningConfidenceAware: field(
    "Aprendizaje con confianza estadística",
    "Exige evidencia suficiente antes de aplicar los ajustes del aprendizaje.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo mantiene los controles de confianza de la lógica productiva.",
  ),
};
const strategyLabels = {
  enabled: "Estrategia habilitada",
  overbought: "RSI de sobrecompra",
  oversold: "RSI de sobreventa",
  dynamicEnabled: "Umbrales adaptativos",
  fixedTrail: "Confirmación RSI fija",
  shortMediumThreshold: "Umbral RSI intermedio SHORT",
  shortExtremeThreshold: "Umbral RSI extremo SHORT",
  longMediumThreshold: "Umbral RSI intermedio LONG",
  longExtremeThreshold: "Umbral RSI extremo LONG",
  trailMin: "Confirmación RSI mínima",
  trailMed: "Confirmación RSI intermedia",
  trailMax: "Confirmación RSI máxima",
  extremeValidityMinutes: "Vigencia del extremo RSI",
  cooldownMinutes: "Espera entre señales",
  stopAtrBuffer: "Margen del Stop Loss",
  targetR: "Objetivo de beneficio",
  partialAtR: "Nivel de cierre parcial",
  partialFraction: "Porción del cierre parcial",
  breakEvenAtR: "Nivel para proteger la entrada",
  trailingMode: "Tipo de Stop dinámico",
  trailingAtR: "Nivel para activar Stop dinámico",
  trailingAtr: "Distancia del Stop dinámico",
  timeStopHours: "Tiempo máximo de operación",
  confirmationMode: "Confirmación de la señal",
  confirmationSeconds: "Tiempo de confirmación",
  minVolumePaceElapsedSeconds: "Observación mínima del volumen",
  exitMode: "Gestión de salida",
  safetyTargetR: "Objetivo de seguridad",
  pullbackAtr: "Distancia máxima del retroceso",
  recoveryRsiLong: "RSI de recuperación LONG",
  recoveryRsiShort: "RSI de recuperación SHORT",
  minVolumeRatio: "Volumen relativo mínimo",
  requireStructuralSwing: "Exigir estructura del precio",
  allowEma50StructureFallback: "Permitir estructura alternativa EMA 50",
  minPullbackDepthAtr: "Profundidad mínima del retroceso",
  minPullbackDurationSeconds: "Duración mínima del retroceso",
  maxCompression: "Compresión máxima del rango",
  maxExtensionAtr: "Extensión máxima de ruptura",
  minAtrExpansionRatio: "Expansión mínima de volatilidad",
  minBodyToRange: "Cuerpo mínimo de la vela",
  minCloseLocation: "Ubicación mínima del cierre",
};
const strategyHelp = {
  targetR:
    "Beneficio objetivo como múltiplo de la pérdida planificada al Stop.",
  partialFraction:
    "Porción de la posición que se cierra al alcanzar el nivel parcial.",
  stopAtrBuffer: "Distancia adicional del Stop medida en volatilidad ATR.",
  exitMode:
    "Objetivo fijo o cierre parcial seguido de gestión de la parte restante.",
  confirmationMode: "Evidencia necesaria antes de admitir una entrada.",
  safetyTargetR:
    "Objetivo protector de la parte restante cuando se utiliza gestión parcial.",
  minVolumeRatio: "Volumen observado respecto de su referencia reciente.",
  requireStructuralSwing:
    "Requiere una estructura de precio compatible con la entrada.",
  minCloseLocation:
    "Ubicación del cierre dentro del rango de la vela de ruptura.",
};
export function strategyField(key, value) {
  const unit =
    key === "partialFraction"
      ? "%"
      : key.endsWith("Seconds")
        ? "s"
        : key.endsWith("Minutes")
          ? "min"
          : key.endsWith("Hours")
            ? "h"
            : /AtR|TargetR|targetR/.test(key)
              ? "R"
              : /Atr|atr/i.test(key)
                ? "ATR"
                : typeof value === "boolean"
                  ? "activado / desactivado"
                  : /Rsi|Threshold|Trail|overbought|oversold/i.test(key)
                    ? "RSI"
                    : typeof value === "number"
                      ? "coeficiente"
                      : "opción";
  return field(
    strategyLabels[key] || "Control de estrategia",
    strategyHelp[key] ||
      `Define ${String(strategyLabels[key] || "este control").toLowerCase()} dentro de la estrategia.`,
    unit,
    unit === "%"
      ? "Mayor que 0 y menor que 100"
      : typeof value === "boolean"
        ? "Dos opciones"
        : typeof value === "string"
          ? "Opciones disponibles"
          : {
              confirmationSeconds: "1 a 300 s",
              minVolumePaceElapsedSeconds: "30 a 300 s",
              minPullbackDepthAtr: "0,1 a 5 ATR",
              minPullbackDurationSeconds: "1 a 3.600 s",
              minAtrExpansionRatio: "1 a 5",
              minBodyToRange: "0,1 a 1",
              minCloseLocation: "0,5 a 1",
              safetyTargetR: "Desde el objetivo hasta 20 R",
            }[key] ||
            "Valor numérico; se valida su coherencia con la gestión de salida",
    typeof value === "number"
      ? "Aumentarlo eleva este umbral o distancia; reducirlo lo disminuye. Se conservan los demás controles de entrada y riesgo."
      : "La selección modifica únicamente este comportamiento de la estrategia.",
    key === "partialFraction" ? 100 : 1,
  );
}
export const fxFields = {
  minNetEdgeBps: field(
    "Edge neto mínimo",
    "Ganancia mínima estimada después de comisiones, profundidad, redondeo y margen de seguridad para considerar una ruta.",
    "bps",
    "0 a 1.000",
    "Aumentarlo exige una diferencia económica mayor antes de operar.",
  ),
  executionBufferBps: field(
    "Margen de seguridad",
    "Reserva preventiva para cambios de precio entre la detección y la ejecución.",
    "bps",
    "0 a 1.000",
    "Aumentarlo hace más exigente la admisión de oportunidades.",
  ),
  maxCycleNotional: field(
    "Capital máximo por ciclo",
    "Máximo equivalente USDT utilizado en un arbitraje.",
    "USDT",
    "Mayor que 0",
    "Aumentarlo permite ciclos mayores, siempre sujetos a profundidad y propiedad.",
  ),
  maxCapitalPctPerCycle: field(
    "Porción máxima por ciclo",
    "Máximo porcentaje del capital autorizado utilizado en un arbitraje.",
    "%",
    "Mayor que 0 y hasta 100",
    "Aumentarlo compromete más capital en cada ciclo.",
  ),
  minimumExpectedProfit: field(
    "Ganancia esperada mínima",
    "Beneficio neto mínimo equivalente USDT para admitir una oportunidad.",
    "USDT",
    "Mayor o igual que 0",
    "Aumentarlo descarta diferencias económicamente pequeñas.",
  ),
  maxSlippageBps: field(
    "Deslizamiento máximo",
    "Límite de precio protegido para cada conversión.",
    "bps",
    "0 a 100",
    "Aumentarlo permite precios más alejados del mejor bid/ask.",
  ),
  maxBookAgeMs: field(
    "Antigüedad máxima de precios",
    "Edad máxima del libro utilizado para decidir y ejecutar.",
    "s",
    "0,1 a 10",
    "Reducirlo exige datos más recientes.",
    0.001,
  ),
  maxCycleAgeMs: field(
    "Vigencia máxima del ciclo",
    "Tiempo máximo de una evaluación antes de exigir una nueva comprobación.",
    "s",
    "Mayor que 0",
    "Reducirlo exige una evaluación más reciente.",
    0.001,
  ),
  maxLegExecutionMs: field(
    "Plazo de cada conversión",
    "Tiempo máximo de espera antes de tratar una orden como incierta y conciliar.",
    "s",
    "1 a 30",
    "Aumentarlo permite esperar más; no habilita reintentos ciegos.",
    0.001,
  ),
  maxBootstrapCostBps: field(
    "Costo máximo de preparación",
    "Máximo costo aceptado para construir el inventario inicial. Se evalúa aparte del rebalanceo posterior.",
    "bps",
    "0 a 1.000",
    "Aumentarlo autoriza una preparación más costosa. No modifica el límite de rebalanceo.",
  ),
  softBand: field(
    "Banda de ajuste automático",
    "Desviación del objetivo que activa un rebalanceo cuando el costo es aceptable.",
    "puntos porcentuales",
    "Mayor que 0 y menor que la banda dura",
    "Reducirla provoca ajustes con desviaciones menores.",
    100,
  ),
  hardBand: field(
    "Banda de protección",
    "Desviación a partir de la cual se impiden operaciones que empeoren el inventario.",
    "puntos porcentuales",
    "Mayor que la banda blanda y menor que 50",
    "Reducirla restringe antes las operaciones que aumentan un desbalance.",
    100,
  ),
  maxRebalanceCostBps: field(
    "Costo máximo de rebalanceo",
    "Máximo costo de convertir excedentes hacia activos deficitarios después del bootstrap.",
    "bps",
    "Mayor o igual que 0",
    "Aumentarlo autoriza ajustes más costosos; reducirlo espera mejores condiciones.",
  ),
  rebalanceCooldownMs: field(
    "Espera entre ajustes",
    "Tiempo mínimo entre intentos automáticos de rebalanceo.",
    "s",
    "Desde 10",
    "Aumentarlo espacia los intentos de ajuste.",
    0.001,
  ),
  paperFeeBps: field(
    "Comisión simulada",
    "Comisión aplicada a cada conversión PAPER. LIVE utiliza comisiones de la cuenta y ejecuciones reales.",
    "bps",
    "0 a 100",
    "Aumentarlo eleva el costo simulado.",
  ),
  paperLatencyMs: field(
    "Latencia simulada",
    "Espera antes de volver a consultar el libro de cada leg PAPER.",
    "s",
    "0 a 5",
    "Aumentarlo permite más cambios de precio durante la simulación.",
    0.001,
  ),
  paperAdverseSlippageBps: field(
    "Cambio adverso simulado",
    "Movimiento adverso de precio aplicado a la ejecución PAPER dentro del límite protegido.",
    "bps",
    "0 hasta el deslizamiento máximo",
    "Aumentarlo hace más exigentes las ejecuciones simuladas.",
  ),
  maxRecoveryCostBps: field(
    "Costo máximo de recuperación",
    "Máximo costo de volver a un activo núcleo después de una ejecución incompleta.",
    "bps",
    "0 a 1.000",
    "Aumentarlo admite una recuperación más costosa; no elimina su pérdida contable.",
  ),
  maxRecoveryNotional: field(
    "Capital máximo de recuperación",
    "Importe máximo equivalente USDT de una conversión de recuperación.",
    "USDT",
    "Mayor que 0 y hasta 1.000.000",
    "Aumentarlo permite recuperar exposiciones mayores automáticamente.",
  ),
  maxDailyLossUSDT: field(
    "Pérdida diaria máxima",
    "Límite de resultado realizado del día UTC incluyendo costos de conversiones.",
    "USDT",
    "Mayor que 0",
    "Aumentarlo permite más pérdida antes de bloquear nuevos ciclos.",
  ),
  mismatchToleranceUSDT: field(
    "Tolerancia de conciliación",
    "Diferencia material entre saldos reales y ledger a partir de la cual se bloquea FX.",
    "USDT",
    "Mayor o igual que 0",
    "Reducirla detecta diferencias más pequeñas.",
  ),
  minBridgeVolumeUSDT: field(
    "Liquidez mínima de puentes",
    "Volumen diario mínimo para admitir un activo puente.",
    "USDT / 24 h",
    "Mayor o igual que 0",
    "Aumentarlo exige más liquidez y reduce los puentes disponibles.",
  ),
  maxBridgeAssets: field(
    "Máximo de activos puente",
    "Acota el universo de puentes descubiertos.",
    "activos",
    "0 a 8",
    "Aumentarlo amplía el universo dentro del límite de búsqueda.",
  ),
  autoDiscoverBridges: field(
    "Descubrir puentes automáticamente",
    "Admite puentes que cumplan mercados activos y liquidez, dentro del máximo configurado.",
    "activado / desactivado",
    "Dos opciones",
    "Activarlo amplía la búsqueda sin incorporar puentes al inventario objetivo.",
  ),
  maxRouteLegs: field(
    "Conversiones por ruta",
    "Cantidad máxima de conversiones de un ciclo simple.",
    "conversiones",
    "3 o 4",
    "Cuatro permite rutas adicionales y agrega riesgo de ejecución.",
  ),
  opportunityMaterialBps: field(
    "Cambio relevante de edge",
    "Diferencia mínima para registrar otra observación material de una ruta.",
    "bps",
    "Mayor que 0",
    "Aumentarlo reduce actualizaciones equivalentes en la DB.",
  ),
  opportunityMinIntervalMs: field(
    "Intervalo entre observaciones",
    "Espera mínima para persistir otro cambio de una oportunidad.",
    "s",
    "Desde 1",
    "Aumentarlo reduce la frecuencia de escritura.",
    0.001,
  ),
  opportunityCooldownMs: field(
    "Espera para registrar otra oportunidad",
    "Espera tras una oportunidad finalizada antes de crear otra equivalente.",
    "s",
    "Desde 1",
    "Aumentarlo limita registros repetitivos.",
    0.001,
  ),
};
