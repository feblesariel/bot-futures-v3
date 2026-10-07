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
    "Capital asignado",
    "Autorización base, no saldo ni depósito. Con reinversión ON se amplía con ganancias netas realizadas y confirmadas. Las pérdidas reducen el capital operativo; el resto del saldo de Binance no amplía el patrimonio propio.",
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
    "1 a 75",
    "Más mercados amplían la búsqueda y el costo de consultas; menos la acotan.",
  ),
  watchN: field(
    "Mercados en seguimiento",
    "Cantidad de contratos observados de forma continua después del ranking.",
    "contratos",
    "1 a 15; no mayor al universo",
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
    "Piso de volumen cotizado 24 h para observar un contrato: 5.000.000 por defecto. Spread, funding, datos y filtros siguen siendo obligatorios; LIVE valida además la profundidad para la orden.",
    "moneda / 24 h",
    "Desde 5.000.000",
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
    "Fallback global de calidad cuando una estrategia no define su propio umbral. No representa probabilidad de ganar.",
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
  regimeMinTimeframeEfficiency: field(
    "Eficiencia mínima por timeframe",
    "Piso individual de 1h y 4h para Retroceso en tendencia y Ruptura de rango en 3.3. La reversión a la media conserva su contexto RANGE.",
    "coeficiente", "0,10 a 1", "Aumentarlo exige más dirección en ambos timeframes.",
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
  minScore: "Score mínimo de la estrategia",
  recoveryFreshnessMinutes: "Vigencia máxima de recuperación",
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
  recoveryRsiLong: "Referencia RSI LONG",
  recoveryRsiShort: "Referencia RSI SHORT",
  minParticipationRatio: "Participación mínima",
  minVolumeRatio: "Referencia de calidad de volumen",
  requireStructuralSwing: "Exigir estructura del precio",
  allowEma50StructureFallback: "Permitir estructura alternativa EMA 50",
  minPullbackDepthAtr: "Profundidad mínima del retroceso",
  minPullbackDurationSeconds: "Duración mínima del retroceso",
  maxCompression: "Compresión máxima del rango",
  maxExtensionAtr: "Extensión máxima de ruptura",
  minExtensionAtr: "Extensión mínima de ruptura",
  viabilityCloseLocation: "Cierre mínimo viable de ruptura",
  maxRangePositionLong: "Posición máxima en rango LONG",
  minRangePositionShort: "Posición mínima en rango SHORT",
  minAtrExpansionRatio: "Referencia de expansión ATR",
  minBodyToRange: "Referencia de cuerpo de vela",
  minCloseLocation: "Referencia de ubicación de cierre",
};
const strategyHelp = {
  minScore: "Calidad mínima para admitir esta estrategia. Se revalida antes de ejecutar; los límites de riesgo y ejecución siguen siendo obligatorios.",
  recoveryFreshnessMinutes: "Edad máxima desde el evento real de recuperación del pullback. Vencerlo descarta esa tesis y exige una corrección y recuperación nuevas; no modifica posiciones abiertas.",
  minPullbackDurationSeconds: "Tiempo mínimo entre el inicio observado de la corrección y su recuperación posterior.",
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
  minParticipationRatio: "Piso de participación: por debajo no existe un trigger utilizable. No busca exigir volumen excepcional.",
  minVolumeRatio: "Por encima del mínimo de participación, el volumen modifica el score sin invalidar por sí solo el setup.",
  requireStructuralSwing:
    "Requiere una estructura de precio compatible con la entrada.",
  minCloseLocation:
    "Referencia de calidad del cierre favorable dentro de la vela; por encima del piso viable, modifica Score.",
  viabilityCloseLocation: "Piso de cierre favorable: LONG cerca de la parte superior, SHORT cerca de la inferior. No añade una penalización de Score.",
  minExtensionAtr: "Distancia mínima más allá del nivel roto, medida en ATR5m. Se verifica nuevamente con datos actuales antes de ejecutar.",
  maxRangePositionLong: "LONG debe originarse en la parte inferior del rango 15m vigente: (precio − mínimo) / amplitud. El centro no es un setup viable.",
  minRangePositionShort: "SHORT debe originarse en la parte superior del rango 15m vigente. Se recalcula con el precio y rango actuales antes de ejecutar.",
};
export function strategyField(key, value) {
  const unit =
    key === "minScore" ? "puntos / 100" : /Ratio|Compression|Location|BodyToRange/.test(key) ? "coeficiente" : key === "partialFraction"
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
              minScore: "1 a 100 puntos",
              recoveryFreshnessMinutes: "1 a 60 min",
              minAtrExpansionRatio: "0,1 a 5",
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
// Apply only strategic settings. A preset cannot replace financial authorization,
// risk, costs, Learning, scanner settings or connection credentials.
export function applyStrategyPreset(current, preset) {
  if (!preset || preset.strategyEngineVersion !== '3.3') return current;
  const keys=['strategyEngineVersion','minScore','regimeMinSeparationAtr','regimeMinEfficiency','regimeMinTimeframeEfficiency','dynamicScoreEnabled','useRelativeAtr','strategyPolicies'];
  const patch=Object.fromEntries(keys.filter(key=>preset[key]!==undefined).map(key=>[key,structuredClone(preset[key])]));
  return {...current,...patch};
}
