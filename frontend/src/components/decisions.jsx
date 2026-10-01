import React, { useEffect, useRef, useState } from 'react';
import { engineDisplayName } from '../product';
import { api } from '../api';
import { num, date, money } from '../format';
import { decisionHelp, decisionTabs, decisionsDataset, historyRequest, decisionPageAfterRefresh } from '../decision-help';
import { Card, Badge, Button, EmptyState, LoadingState, ErrorState, Pagination, Modal } from './ui';
import PositionDetail from './position-detail';

const available = value => value == null ? 'No disponible' : num(value, 2);
const time = value => value ? new Date(value).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' }) : '—';
export function ParameterHelp({ name }) {
  return decisionHelp[name] ? <span className="decision-help" tabIndex="0" aria-label={decisionHelp[name]}><span aria-hidden="true">i</span><span role="tooltip">{decisionHelp[name]}</span></span> : null;
}
function DecisionBadge({ item }) { return <Badge size="sm" tone={item.active ? 'warn' : item.status === 'EXECUTED' ? 'good' : ''}>{item.stage}</Badge>; }
export function EvaluationMetric({ dashboard, open }) {
  return <button type="button" className="metric evaluation-metric" onClick={open} title="Ver las mismas oportunidades en Decisiones"><span>Oportunidades en evaluación</span><strong>{dashboard.activeDecisions?.total ?? '—'}</strong></button>;
}
export function DecisionPosition({ id, close }) {
  const [position, setPosition] = useState(null), [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.get('/positions/' + id).then(value => { if (active) setPosition(value); }).catch(failure => { if (active) setError(failure.message); });
    return () => { active = false; };
  }, [id]);
  return position ? <PositionDetail position={position} close={close}/> : <Modal title="Posición vinculada" close={close}>{error ? <p role="alert">{error}</p> : <LoadingState/>}</Modal>;
}
export function DecisionsList({ dataset, filter = 'active', open }) {
  if (!dataset.rows.length) return <EmptyState>{filter === 'active' ? 'No hay oportunidades en evaluación.' : 'No hay decisiones para este filtro.'}</EmptyState>;
  return <div className="decision-list" role="region" aria-label="Decisiones"><div className="decision-columns" aria-hidden="true">{['Hora', 'Contrato', 'Estrategia', 'Dirección', 'Etapa', 'Score', 'Resultado'].map(label => <span key={label}>{label}</span>)}</div>{dataset.rows.map(item => <button type="button" className="decision-row" key={item.id} onClick={() => open(item)} aria-label={`Ver decisión de ${item.symbol}, ${item.stage}`}>
    <time className="decision-time" dateTime={item.detectedAt} title={date(item.detectedAt)}>{time(item.detectedAt)}</time><b className="decision-symbol">{item.symbol}</b><span className="decision-strategy">{item.strategyName}</span><span className={`decision-side ${item.direction === 'LONG' ? 'positive' : 'negative'}`}>{item.direction}</span><span className="decision-stage"><DecisionBadge item={item}/></span><span className="decision-score">{item.score == null ? '—' : num(item.score, 1)}<small className="mobile-only">Score</small></span><span className="decision-result">{item.humanReason}</span>
  </button>)}</div>;
}
const evidenceLabels = { extremeValue: 'RSI al armado', extremeRsi: 'RSI extremo', currentRsi: 'RSI actual', recovery: 'Recovery RSI', requiredTrail: 'Trail requerido', currentRequiredTrail: 'Trail requerido', previousValue: 'Valor anterior', currentValue: 'Valor observado', requiredValue: 'Valor requerido', threshold: 'Umbral', mode: 'Modo', requiredMs: 'Persistencia requerida (ms)', score: 'Score', minScore: 'Score mínimo', riskUsd: 'Riesgo autorizado', thresholdMinutes: 'Validez (min)', previousStatus: 'Estado anterior', lastKnownStage: 'Última etapa registrada', direction: 'Dirección', regime: 'Régimen', regimeConfidence: 'Confidence', compression: 'Compresión', atrExpansionRatio: 'Expansión ATR', level: 'Nivel de ruptura', volumePace: 'Volume pace', bodyToRange: 'Cuerpo / rango', closeLocation: 'Ubicación del cierre', depthAtr: 'Profundidad (ATR)', durationMs: 'Duración (ms)', candidateVolumeRatio: 'Volumen candidato', recoveryVolumeRatio: 'Volumen recovery' };
function Evidence({ data = {} }) {
  const entries = Object.entries(data).filter(([key]) => evidenceLabels[key]);
  return <>{entries.length > 0 && <dl className="decision-evidence">{entries.map(([key, value]) => <div key={key}><dt>{evidenceLabels[key]}</dt><dd>{value == null ? 'No disponible' : typeof value === 'object' ? JSON.stringify(value) : typeof value === 'number' ? num(value, 4) : String(value)}</dd></div>)}</dl>}{data.failures?.map((failure, index) => <div className="decision-failure" key={index}><p>{failure.reason}</p><Evidence data={failure}/><small>Código: {failure.code}</small></div>)}</>;
}
function DecisionChecks({ items }) {
  return <ul className="decision-checklist">{items.map(check => <li key={check.key} data-state={check.state}><span aria-hidden="true">{check.state === 'PASS' ? '✓' : check.state === 'FAIL' ? '✕' : '—'}</span><div><b>{check.label}</b> <ParameterHelp name={check.key}/><small>{check.state === 'PASS' ? 'Cumplió' : check.state === 'FAIL' ? check.reason : 'No evaluado / sin evidencia persistida'}{check.key === 'score' && check.value != null && ` · Último valor ${num(check.value)} / mínimo ${available(check.threshold)}`}</small></div></li>)}</ul>;
}
export function DecisionDetail({ item, close, viewPosition }) {
  const policy = item.policyValues, strategy = policy?.strategy;
  const evaluated = item.checklist.filter(check => check.state !== 'NOT_EVALUATED'), missing = item.checklist.filter(check => check.state === 'NOT_EVALUATED');
  const strategyParameters = {
    MEAN_REVERSION: [['dynamicEnabled', 'Dynamic RSI', 'trail'], ['longMediumThreshold', 'RSI LONG: trail medio', 'rsi'], ['longExtremeThreshold', 'RSI LONG: trail máximo', 'rsi'], ['shortMediumThreshold', 'RSI SHORT: trail medio', 'rsi'], ['shortExtremeThreshold', 'RSI SHORT: trail máximo', 'rsi'], ['extremeValidityMinutes', 'Validez candidato RSI (min)', 'ttl']],
    TREND_PULLBACK: [['pullbackAtr', 'Distancia máxima EMA (ATR)', 'ema'], ['minPullbackDepthAtr', 'Corrección mínima (ATR)', 'structure'], ['minPullbackDurationSeconds', 'Corrección mínima (s)', 'setup'], ['recoveryRsiLong', 'RSI recovery LONG', 'recovery'], ['recoveryRsiShort', 'RSI recovery SHORT', 'recovery'], ['minVolumeRatio', 'Volume pace mínimo', 'volume'], ['requireStructuralSwing', 'Swing estructural requerido', 'structure']],
    BREAKOUT: [['maxCompression', 'Compresión máxima', 'compression'], ['minAtrExpansionRatio', 'Expansión ATR mínima', 'atr'], ['maxExtensionAtr', 'Extensión máxima (ATR)', 'extension'], ['minVolumeRatio', 'Volume pace mínimo', 'volume'], ['minBodyToRange', 'Cuerpo / rango mínimo', 'candle'], ['minCloseLocation', 'Ubicación de cierre mínima', 'candle']],
  }[item.strategy] || [];
  const scoreParts = [['regime', 'Régimen'], ['setup', 'Setup'], ['structure', 'Estructura'], ['momentum', 'Momentum'], ['volume', 'Volumen'], ['volatility', 'Volatilidad'], ['liquidity', 'Liquidez'], ['rewardRisk', 'R:R'], ['spread', 'Spread'], ['funding', 'Funding'], ['correlation', 'Correlación'], ['historicalAdjustment', 'Learning']];
  return <Modal title={`${item.symbol} · ${item.strategyName}`} close={close} className="decision-detail"><p className="decision-conclusion">{item.conclusion}</p><div className="decision-identity"><DecisionBadge item={item}/><span>{item.direction} · {date(item.detectedAt)}</span>{item.strategyEngineVersion && <Badge size="sm">{engineDisplayName(item.strategyEngineVersion)}</Badge>}{item.positionId != null && <Button variant="small ghost" onClick={() => viewPosition(item.positionId)}>Ver posición</Button>}</div>
    <section><h3>Qué cumplió / qué faltó</h3>{evaluated.length ? <DecisionChecks items={evaluated}/> : <p className="hint">No disponible la evidencia de controles evaluados.</p>}{missing.length > 0 && <details><summary>No evaluado / sin evidencia ({missing.length})</summary><DecisionChecks items={missing}/></details>}</section>
    {item.score != null && <section className="decision-score-panel"><h3>Score <ParameterHelp name="score"/></h3><strong>{num(item.score)} / 100</strong><progress value={item.score} max="100" aria-label="Score de la oportunidad"/><p className="hint">Mínimo de la evaluación: {available(item.scoreMin)} / 100</p><details><summary>Ver desglose del score</summary><dl className="decision-evidence">{scoreParts.map(([key, label]) => <div key={key}><dt>{label} <ParameterHelp name={key}/></dt><dd>{available(item.scoreBreakdown?.[key])}</dd></div>)}</dl><p className="hint">Contribuciones ponderadas persistidas; no son probabilidades.</p></details></section>}
    <section><h3>Recorrido de la oportunidad</h3><ol className="decision-timeline">{item.timeline.map(event => <li key={event.key}><time dateTime={event.at}>{event.at ? new Date(event.at).toLocaleTimeString('es-AR') : 'No disponible'}</time><div><b>{event.title}</b>{event.reason && <p>{event.reason}</p>}<Evidence data={event.evidence}/></div></li>)}</ol>{item.missingEvidence?.map(text => <p className="hint" key={text}>{text}</p>)}</section>
    <details><summary>Parámetros de esta evaluación</summary><dl className="decision-evidence">{[['Régimen', item.regime?.name, 'regime'], ['Confidence', item.regime?.confidence, 'confidence'], ['Score mínimo', policy?.minScore, 'score'], ['Confirmación', strategy?.confirmationMode, 'confirmation'], ['Persistencia requerida (s)', strategy?.confirmationSeconds, 'confirmation'], ['Validez Opportunity (min)', policy?.opportunityTtlMinutes, 'ttl'], ['RSI sobreventa', strategy?.oversold, 'rsi'], ['RSI sobrecompra', strategy?.overbought, 'rsi'], ['Trail fijo RSI', strategy?.fixedTrail, 'trail'], ['Trail dinámico mínimo', strategy?.trailMin, 'trail'], ['Trail dinámico medio', strategy?.trailMed, 'trail'], ['Trail dinámico máximo', strategy?.trailMax, 'trail'], ['Spread máximo (%)', policy?.maxSpreadPct, 'spread'], ['Funding absoluto máximo', policy?.maxFundingAbs, 'funding'], ['Cooldown (min)', policy?.symbolCooldownMinutes, 'cooldown']].filter(([, value, key]) => !['rsi', 'trail'].includes(key) || item.strategy === 'MEAN_REVERSION').map(([label, value, help]) => <div key={label}><dt>{label} <ParameterHelp name={help}/></dt><dd>{value == null ? 'No disponible' : String(value)}</dd></div>)}</dl></details>
    <details><summary>Riesgo y capital evaluados</summary>{item.allocation ? <><dl className="decision-evidence"><div><dt>Riesgo autorizado <ParameterHelp name="risk"/></dt><dd>{item.allocation.plan?.riskUsd == null ? 'No disponible' : money(item.allocation.plan.riskUsd)}</dd></div><div><dt>Capital <ParameterHelp name="capital"/></dt><dd>{item.allocation.portfolio?.freeCapital == null && item.allocation.state?.freeCapital == null ? 'No disponible' : money(item.allocation.portfolio?.freeCapital ?? item.allocation.state?.freeCapital)}</dd></div></dl>{item.allocation.plan?.detail && <p>{item.allocation.plan.detail}</p>}</> : <p className="hint">No evaluado / sin evidencia persistida.</p>}</details>
    <details><summary>Filtros de la estrategia y límites de la evaluación</summary><dl className="decision-evidence">{strategyParameters.map(([key, label, help]) => <div key={key}><dt>{label} <ParameterHelp name={help}/></dt><dd>{strategy?.[key] == null ? 'No disponible' : typeof strategy[key] === 'boolean' ? strategy[key] ? 'Sí' : 'No' : String(strategy[key])}</dd></div>)}{[['maxOpenPositions', 'Máximo de posiciones', 'maxPositions'], ['maxRiskPerTradePct', 'Riesgo por operación (%)', 'risk'], ['maxTotalOpenRiskPct', 'Riesgo abierto máximo (%)', 'risk'], ['maxDirectionalRiskPct', 'Riesgo por dirección (%)', 'risk'], ['maxStrategyRiskPct', 'Riesgo por estrategia (%)', 'risk'], ['maxCorrelatedRiskPct', 'Riesgo correlacionado (%)', 'correlation'], ['correlationThreshold', 'Umbral de correlación', 'correlation'], ['minimumEffectiveRiskFraction', 'Fracción mínima de riesgo autorizado', 'risk'], ['maxLeverage', 'Leverage máximo', 'capital']].map(([key, label, help]) => <div key={key}><dt>{label} <ParameterHelp name={help}/></dt><dd>{policy?.[key] == null ? 'No disponible' : String(policy[key])}</dd></div>)}</dl></details>
    <details><summary>¿Qué significa?</summary><dl className="decision-glossary">{Object.entries(decisionHelp).map(([key, text]) => <div key={key}><dt>{scoreParts.find(([name]) => name === key)?.[1] || ({ confidence: 'Confidence', recovery: 'Recovery', risk: 'Riesgo autorizado', capital: 'Capital', cooldown: 'Cooldown', confirmation: 'Confirmación', revalidation: 'Revalidación', freshness: 'Frescura', ttl: 'Validez', rsi: 'RSI', trail: 'Trail', maxPositions: 'Máximo de posiciones', ema: 'EMA', atr: 'ATR', compression: 'Compresión', extension: 'Extensión', candle: 'Calidad de vela' })[key] || key}</dt><dd>{text}</dd></div>)}</dl></details>
    <details><summary>Detalle técnico</summary><dl className="decision-evidence"><div><dt>Código</dt><dd>{item.technical.code}</dd></div><div><dt>Opportunity ID</dt><dd>{item.id}</dd></div><div><dt>Decision IDs</dt><dd>{item.technical.decisionIds.join(', ') || 'No disponible'}</dd></div><div><dt>Candidate ID</dt><dd>{item.technical.candidateId || 'No disponible'}</dd></div><div><dt>Motivo persistido</dt><dd>{item.technical.reasons || 'No disponible'}</dd></div></dl></details>
  </Modal>;
}
export default function Decisions({ dashboard, viewPosition }) {
  const [filter, setFilter] = useState('active'), [page, setPage] = useState(1), [historical, setHistorical] = useState(null), [loading, setLoading] = useState(false), [error, setError] = useState(''), [selected, setSelected] = useState(null), [detailLoading, setDetailLoading] = useState(false), [detailError, setDetailError] = useState(''), [retry, setRetry] = useState(0);
  const request = useRef(0);
  useEffect(() => {
    const plan = historyRequest(filter, page);
    if (!plan) { setLoading(false); setError(''); return; }
    let active = true, inFlight = false, controller;
    setLoading(true); setHistorical(null); setError('');
    const load = async () => {
      if (inFlight) return;
      inFlight = true; controller = new AbortController();
      try { const value = await api.get(plan.url, { params: plan.params, signal: controller.signal }); if (active) { setHistorical(value); setError(''); } }
      catch (failure) { if (active) setError(failure.message); }
      finally { inFlight = false; if (active) setLoading(false); }
    };
    void load();
    const timer = setInterval(load, 10000);
    return () => { active = false; controller?.abort(); clearInterval(timer); };
  }, [filter, page, retry]);
  useEffect(() => () => { request.current++; }, []);
  const dataset = decisionsDataset(dashboard, filter, historical, page);
  useEffect(() => { const next = decisionPageAfterRefresh(filter, page, dataset.pages); if (next !== page) setPage(next); }, [filter, dataset.pages, page]);
  async function open(row) {
    const id = ++request.current; setSelected(row); setDetailLoading(true); setDetailError('');
    try { const value = await api.get('/decision-opportunities/' + row.id); if (id === request.current) setSelected(value); }
    catch (failure) { if (id === request.current) setDetailError(failure.message); }
    finally { if (id === request.current) setDetailLoading(false); }
  }
  const close = () => { request.current++; setSelected(null); };
  if (!dashboard.activeDecisions) return <Card title="Decisiones"><p className="hint" role="status">No disponible el seguimiento actual de oportunidades.</p></Card>;
  return <Card title="Decisiones" className="decisions-page"><p className="hint">Seguimiento de oportunidades actualmente evaluadas por el motor.</p><div className="decision-tabs" role="tablist" aria-label="Estado de las decisiones">{decisionTabs.map(([key, label]) => <button type="button" role="tab" aria-selected={filter === key} className={filter === key ? 'selected' : ''} key={key} onClick={() => { setFilter(key); setPage(1); setHistorical(null); }}>{label}{key === 'active' && <span>{dashboard.activeDecisions?.total ?? 0}</span>}</button>)}</div>
    {loading ? <LoadingState/> : error ? <ErrorState message={error} retry={() => setRetry(value => value + 1)}/> : <><DecisionsList dataset={dataset} filter={filter} open={open}/><Pagination page={page} pages={dataset.pages} setPage={setPage}/></>}
    {selected && (detailLoading || detailError ? <Modal title={`${selected.symbol} · Decisión`} close={close}>{detailLoading ? <LoadingState/> : <ErrorState message={detailError} retry={() => open(selected)}/>}</Modal> : <DecisionDetail item={selected} close={close} viewPosition={viewPosition}/>)}
  </Card>;
}
