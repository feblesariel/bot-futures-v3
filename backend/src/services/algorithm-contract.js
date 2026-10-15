// Decision rules that are deliberately not user-configurable. Shadow settings
// are excluded: they do not change strategy, sizing or execution decisions.
module.exports = Object.freeze({
  directionalContextModel: 'PRIMARY_1H_STRONG_4H_VETO_V2',
  htfOppositionMinSlopePct: .25,
  htfOppositionMinSeparationAtr: .4,
  htfOppositionMinEfficiency: .35,
  htfOppositionMinQuality: 40,
  pullbackContrarySlopePct: .05,
  strategicQualityModel: 'IMPERFECT_STRUCTURE_WEAK_SLOPE_SCORE_V2',
  confirmationModel: 'SINGLE_CLOSED_1M_CURRENT_TRIGGER_V2',
  protectedCloseCooldownMinutes: 10,
  microEntryModel: 'EXCHANGE_CLOSED_1M_POST_THESIS_V1',
  breakoutEntryPaths: 'ACCEPTANCE_OR_RETEST_RECLAIM_V1',
  breakoutOverexpansionAtr: 2,
  breakoutOverexpansionModel: 'STICKY_RETEST_REQUIRED_V1',
  trendPullbackTriggerModel: 'RECOVERY_DIRECTIONAL_1M_HIGH_LOW_BREAK_V1',
  meanReversionTriggerModel: 'RSI_EXTREME_PRICE_REVERSAL_V1',
  meanReversionTargetModel: 'EXTREME_FROZEN_RANGE_MIDPOINT_V1',
  restartMicroModel: 'NEW_POST_RESTART_CERTIFICATE_REQUIRED_V1',
  economicsReserveModel: 'CURRENT_ADVERSE_PROXY_RESERVE_V1',
  paperSizingModel: 'SHARED_ADVERSE_PROJECTION_MONOTONE_QUANTITY_V1',
});
