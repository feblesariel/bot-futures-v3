const { improvedStop } = require('./stop-improvement');
const finite = value => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
const positive = value => finite(value) > 0 ? Number(value) : null;
const iso = value => value && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : null;
const sum = (rows, field) => rows.reduce((total, row) => total + Number(row[field] || 0), 0);

function plain(value) { return value?.toJSON ? value.toJSON() : value; }

// Historical exposure uses only confirmed execution evidence. A planned entry
// is never promoted to a fill and remaining=0 never replaces the original size.
function historicalSize(position, orders = [], fills = []) {
  const p = plain(position);
  if (p.managedByBot === false || p.strategy === 'IMPORTED') return null;
  orders = orders.map(plain); fills = fills.map(plain);
  const initial = p.thesis?.initialExecution;
  const entryIds = new Set(orders.filter(o => o.kind === 'ENTRY').map(o => String(o.id)));
  const entries = fills.filter(f => entryIds.has(String(f.orderId)));
  const fillQuantity = sum(entries, 'quantity');
  const fillNotional = entries.reduce((total, fill) => total + Number(fill.quantity || 0) * Number(fill.price || 0), 0);
  const post = p.thesis?.postFillRisk;
  const confirmedPost = post?.accepted === true && positive(post.actualEntry) && positive(post.actualNotional);
  let quantity = positive(initial?.quantity), entryPrice = positive(initial?.entryPrice), leverage = positive(initial?.leverage), source = initial ? initial.source : null;
  if (!quantity && fillQuantity > 0 && fillNotional > 0) { quantity = fillQuantity; entryPrice = fillNotional / fillQuantity; source = 'OWNED_ENTRY_FILLS'; }
  if (!quantity && confirmedPost) { quantity = post.actualNotional / post.actualEntry; entryPrice = Number(post.actualEntry); source = 'CONFIRMED_POST_FILL'; }
  if (!leverage && confirmedPost) leverage = positive(post.leverage);
  // PAPER has always kept quantity/leverage as the initial values. Historical
  // LIVE rows were mutable, so the same fallback would invent their history.
  if (p.mode === 'PAPER') {
    quantity ??= positive(p.quantity); entryPrice ??= positive(p.entryPrice); leverage ??= positive(p.leverage);
    source ||= quantity && entryPrice ? 'PERSISTED_PAPER_ENTRY' : null;
  }
  const notional = positive(initial?.notional) ?? (quantity && entryPrice ? quantity * entryPrice : null);
  const margin = positive(initial?.margin) ?? (notional && leverage ? notional / leverage : null);
  const closingSide = p.side === 'LONG' ? 'SELL' : 'BUY';
  const exits = fills.filter(f => !entryIds.has(String(f.orderId)) && f.side === closingSide);
  const closedQuantity = sum(exits, 'quantity');
  const averageExitPrice = closedQuantity > 0 ? exits.reduce((total, fill) => total + Number(fill.quantity || 0) * Number(fill.price || 0), 0) / closedQuantity : null;
  return {
    quantity, notional, margin, leverage, entryPrice, source,
    closedQuantity: exits.length ? closedQuantity : null,
    remainingQuantity: finite(p.remainingQuantity),
    averageExitPrice,
    exits: exits.map(f => ({ quantity: finite(f.quantity), price: finite(f.price), realizedPnl: finite(f.realizedPnl), commission: finite(f.commission), commissionAsset: f.commissionAsset || null, at: iso(f.executedAt), orderId: f.orderId })),
  };
}

function closeEventType(reason) {
  return ({
    TAKE_PROFIT: 'TAKE_PROFIT', STOP_LOSS: 'STOP_LOSS', TRAILING_STOP: 'TRAILING_STOP',
    BREAK_EVEN: 'BREAK_EVEN_CLOSE', BREAK_EVEN_CLOSE: 'BREAK_EVEN_CLOSE',
    MANUAL: 'MANUAL_CLOSE', MANUAL_CLOSE: 'MANUAL_CLOSE', TIME_STOP: 'TIME_STOP_TRIGGERED',
    MANUAL_BINANCE_CLOSE: 'MANUAL_BINANCE_CLOSE',
  })[reason] || 'POSITION_CLOSED';
}
function resolvedCloseReason(position, events=[]) {
  const p=plain(position);
  if(p.closeReason && p.closeReason!=='BINANCE_CONFIRMED_CLOSE')return p.closeReason;
  if(p.thesis?.safetyClose?.reason)return p.thesis.safetyClose.reason;
  const safety=events.map(plain).find(e=>e.type==='UNPROTECTED_AUTO_CLOSE' && Number(e.metadata?.positionId)===Number(p.id));
  if(safety?.metadata?.reason)return safety.metadata.reason;
  if(safety && p.thesis?.executionFailure?.message==='Hard Stop no confirmado por REST; no se continúa a Take Profit.')return 'SAFETY_FLATTEN_PROTECTION_UNCONFIRMED';
  return p.closeReason || null;
}

function projectPositionHistory(position, orders = [], fills = [], operationalEvents = [], now = new Date()) {
  const p = {...plain(position),closeReason:resolvedCloseReason(position,operationalEvents),
    closedAt:position.thesis?.executionState?.closedFillAt || position.closedAt};
  const unique = rows => [...new Map(rows.map((row, i) => [row.id ?? row.clientOrderId ?? `row:${i}`, row])).values()];
  orders = unique((orders.length ? orders : p.Orders || []).map(plain));
  fills = unique((fills.length ? fills : p.Fills || []).map(plain)); operationalEvents = operationalEvents.map(plain);
  if (p.managedByBot === false || p.strategy === 'IMPORTED') return null;
  const historical = historicalSize(p, orders, fills) || {};
  const entryOrders = orders.filter(order => order.kind === 'ENTRY');
  const entryIds = new Set(entryOrders.map(order => String(order.id)));
  const entryFills = fills.filter(fill => entryIds.has(String(fill.orderId)));
  const exitFills = fills.filter(fill => !entryIds.has(String(fill.orderId)));
  const remainingQuantity = finite(p.remainingQuantity);
  const initialStop = positive(p.stopPrice) ?? positive(p.thesis?.opportunity?.stopPrice);
  const initialTargetOrder = orders.find(order => order.kind === 'TP' && positive(order.stopPrice) &&
    ['ACTIVE','NEW','WORKING','FILLED','CANCELED','EXPIRED'].includes(order.status));
  // A pre-fill proposal can differ from the target recalculated at the actual
  // fill. New HARD_TARGET snapshots never move that final target afterwards.
  const frozenTarget = p.policySnapshot?.strategyRevision === require('./live-fees').REVISION ? positive(p.targetPrice) : null;
  const initialTarget = positive(p.thesis?.initialExecution?.targetPrice) ?? positive(initialTargetOrder?.stopPrice) ?? frozenTarget ?? positive(p.thesis?.opportunity?.targetCandidates?.[0]) ?? positive(p.targetPrice);
  const initialRisk = positive(p.thesis?.initialExecution?.riskUsd) ?? positive(p.initialRiskUsd);
  const currentStop = p.status==='OPEN_UNPROTECTED'?null:positive(p.currentStop) ?? initialStop;
  const currentTarget = positive(p.targetPrice) ?? initialTarget;
  const currentNotional = finite(p.notional);
  const currentMargin = finite(p.margin);
  const closedQuantity = historical.quantity != null && remainingQuantity != null
    ? Math.max(0, historical.quantity - remainingQuantity)
    : historical.closedQuantity;
  const reductionPct = historical.quantity > 0 && closedQuantity != null ? Math.min(100, Math.max(0, closedQuantity / historical.quantity * 100)) : null;
  const marginReleased = historical.margin != null && currentMargin != null ? Math.max(0, historical.margin - currentMargin) : null;
  const initialExposure = {
    quantity: historical.quantity, notional: historical.notional, margin: historical.margin,
    leverage: historical.leverage, entryPrice: historical.entryPrice, stopPrice: initialStop,
    targetPrice: initialTarget, riskUsd: initialRisk, source: historical.source,
  };
  const currentExposure = {
    quantity: remainingQuantity, closedQuantity, notional: currentNotional, margin: currentMargin,
    reservedMargin: historical.entryPrice != null && remainingQuantity != null && historical.leverage > 0
      ? historical.entryPrice * remainingQuantity / historical.leverage : null,
    leverage: positive(p.leverage) ?? historical.leverage, stopPrice: currentStop, targetPrice: currentTarget,
    reductionPct, marginReleased,
  };

  const convertedFees = fills.map(fill=>require('./commissions').valuedFillCommission(fill,p));
  const fillFees = fills.length && convertedFees.every(value=>value !== null) ? convertedFees.reduce((total,value)=>total+value,0) : null;
  const fillGross = exitFills.length ? sum(exitFills, 'realizedPnl') : null;
  const valuationPending=p.thesis?.commissionAccounting?.status && p.thesis.commissionAccounting.status!=='VALUED' || convertedFees.some(value=>value===null);
  const fees = valuationPending ? null : finite(p.fees) ?? fillFees;
  const gross = finite(p.grossPnl) ?? fillGross ?? (entryFills.length ? 0 : null);
  const fundingEvidence = require('./accounting').fundingResult(p);
  const funding = fundingEvidence.fundingAmount;
  const commissionAssetsValid = convertedFees.every(value=>value !== null);
  const calculatedNet = gross != null && fees != null && commissionAssetsValid && fundingEvidence.fundingKnown ? gross - fees + funding : null;
  const feeEvidence=fills.length
    ? fills.map((fill,index)=>({amount:fill.commission??0,asset:fill.commissionAsset||p.settlementAsset,convertedAmount:convertedFees[index]}))
    : p.thesis?.commissionAccounting?.commissions || [];
  const commissionSummary=require('./commissions').commissionPresentation(feeEvidence,p.settlementAsset,
    p.thesis?.commissionAccounting?.status!=='FILL_UNKNOWN' && feeEvidence.length>0);
  // A legacy aggregate is not evidence of which asset Binance actually charged.
  if(!feeEvidence.length && fees!=null && !valuationPending)
    Object.assign(commissionSummary,{total:fees,confirmedTotal:fees,valuationStatus:'VALUED'});
  const realizedResult = {
    commissionSummary,
    grossPnl: gross, commissions: fees, funding,
    nativeFees:p.thesis?.commissionAccounting?.feesNative||[],valuationStatus:p.thesis?.commissionAccounting?.status||'VALUED',pendingFees:p.thesis?.commissionAccounting?.commissions?.filter(item=>item.status==='PENDING')||[],
    netPnl: valuationPending || !fundingEvidence.fundingKnown ? null : finite(p.netPnl) ?? calculatedNet,
    formula: 'grossRealizedPnl - commissions + funding',
    source: valuationPending || !fundingEvidence.fundingKnown ? 'UNAVAILABLE' : finite(p.netPnl) != null ? 'POSITION_ACCOUNTING' : calculatedNet != null ? 'PERSISTED_FILLS' : 'UNAVAILABLE',
    commissionAssetsValid,
    commissionValuationStatus:p.thesis?.commissionAccounting?.status || (commissionAssetsValid?'VALUED':'PENDING'),
    nativeCommissions:fills.map(fill=>({amount:fill.commission,asset:fill.commissionAsset})),
    reconciles: calculatedNet == null || finite(p.netPnl) == null ? null : Math.abs(calculatedNet - finite(p.netPnl)) < 1e-8,
  };
  Object.assign(realizedResult,fundingEvidence,{realizedR:finite(p.realizedR)});
  realizedResult.blockingReason = !fundingEvidence.fundingKnown ? 'FUNDING_UNKNOWN' : valuationPending || !commissionAssetsValid ? 'COMMISSION_VALUATION_PENDING' :
    [gross,fees,realizedResult.netPnl].some(v=>v===null) || realizedResult.reconciles!==true || p.status==='CLOSED' && remainingQuantity!==0 ? 'ACCOUNTING_INCOMPLETE' :
    p.status==='CLOSED' && finite(p.realizedR)===null ? 'REALIZED_R_PENDING' :
    p.mode==='LIVE' && p.status==='CLOSED' && (p.thesis?.commissionAccounting?.status!=='VALUED' ||
      p.thesis?.executionState?.exchangeFlatConfirmed!==true || p.thesis?.executionState?.orderResolutionState!=='CLOSE_CONFIRMED' ||
      p.thesis?.executionState?.historicalFillState!=='CONFIRMED' || p.thesis?.executionState?.reconciliationPending) ? 'ACCOUNTING_INCOMPLETE' : null;
  realizedResult.accountingComplete = realizedResult.blockingReason===null;
  // Read-only return on the confirmed original margin. The paginated history
  // query exposes the same entry evidence as initialMargin without its JSON.
  // Never use remaining/closed margin or floating pnlPct for a final return.
  const roiMargin = positive(p.initialMargin) ?? positive(historical.margin);
  realizedResult.roiPct = p.status==='CLOSED' && roiMargin!==null && finite(p.netPnl)!==null && realizedResult.netPnl!==null
    ? realizedResult.netPnl / roiMargin * 100 : null;
  const unrealizedResult = {
    accumulatedNetPnl: realizedResult.netPnl!=null && finite(p.unrealizedPnl)!=null ? realizedResult.netPnl+finite(p.unrealizedPnl) : null,
    pnl: finite(p.unrealizedPnl), quantity: remainingQuantity,
    formula: p.mode === 'LIVE' ? 'Binance mark PnL for remaining quantity' : '(currentPrice - entryPrice) x remainingQuantity x side',
  };

  const recordedUpdates = [...new Map([...(p.exitState?.stopUpdates || [])]
    .filter(update => positive(update.price) && iso(update.at))
    .map(update => [`${iso(update.at)}:${Number(update.price)}:${update.reason || ''}`, update])).values()]
    .sort((a, b) => new Date(a.at) - new Date(b.at));
  // Keep historical evidence untouched in DB; the management timeline describes
  // actual tick improvements, not repeated no-op writes from older runtimes.
  const protection = { ...p, currentStop: initialStop };
  const stopUpdates = recordedUpdates.filter(update => {
    if (Number(protection.currentStop) > 0 && improvedStop(protection, update.price) === null) return false;
    protection.currentStop = Number(update.price);
    return true;
  });
  const quantityReduced = p.partialTaken === true || orders.some(order => order.kind === 'PARTIAL' &&
    (positive(order.filledQuantity) || exitFills.some(fill => String(fill.orderId) === String(order.id) && positive(fill.quantity))));
  const stopImproved = initialStop != null && currentStop != null && (p.side === 'LONG' ? currentStop > initialStop : currentStop < initialStop);
  const calculatedCurrentRisk = historical.entryPrice != null && currentStop != null && remainingQuantity != null
    ? Math.max(0, (historical.entryPrice - currentStop) * (p.side === 'LONG' ? 1 : -1)) * remainingQuantity : null;
  const currentRisk = finite(p.plannedRiskUsd) ?? calculatedCurrentRisk;
  const riskReduction = initialRisk != null && currentRisk != null ? Math.max(0, initialRisk - currentRisk) : null;
  const riskEvolution = {
    initialRiskUsd: initialRisk, currentRiskUsd: currentRisk, reductionUsd: riskReduction,
    reductionPct: initialRisk > 0 && riskReduction != null ? Math.min(100, riskReduction / initialRisk * 100) : null,
    reasons: [quantityReduced && 'PARTIAL_EXIT', stopImproved && 'STOP_MOVED'].filter(Boolean),
    note: 'El riesgo al stop no incluye slippage, gaps, comisiones ni funding futuros.',
  };

  const rules = p.policySnapshot?.strategyPolicies?.[p.strategy] || p.policySnapshot?.exitRules?.[p.strategy] || {};
  const partialOrders = [...new Map(orders.filter(order => order.kind === 'PARTIAL')
    .map(order => [order.id ?? order.clientOrderId, order])).values()];
  const partialQuantity = partialOrders.reduce((total, order) => {
    const related = exitFills.filter(fill => String(fill.orderId) === String(order.id));
    return total + (related.length ? sum(related, 'quantity') : Number(order.filledQuantity || 0));
  }, 0);
  const breakEvenUpdate = stopUpdates.find(update => update.reason === 'BREAK_EVEN') || null;
  const trailingUpdates = stopUpdates.filter(update => String(update.reason || '').includes('TRAILING'));
  const closed = p.status === 'CLOSED';
  const configuredState = key => finite(rules[key]) === null ? 'UNAVAILABLE' : positive(rules[key]) ? closed ? 'NOT_TRIGGERED' : 'PENDING' : 'DISABLED';
  const partialConfirmed = p.partialTaken === true;
  const partialCompleted = partialConfirmed || partialOrders.some(order => order.status === 'FILLED' && positive(order.filledQuantity));
  const sign = p.side === 'LONG' ? 1 : p.side === 'SHORT' ? -1 : null;
  const initialUnit = historical.entryPrice && initialStop && sign ? (historical.entryPrice - initialStop) * sign : null;
  const rawPartialPrice = initialUnit > 0 && positive(rules.partialAtR) ? historical.entryPrice + sign * initialUnit * Number(rules.partialAtR) : null;
  // Same initial-R threshold as ExitManager, displayed at the first executable
  // price tick that reaches it. This is a trigger, never a promised fill.
  const contract = p.exchangeSnapshot || {};
  const tick = positive(contract.tick) ?? positive(contract.filters?.find(f => f.filterType === 'PRICE_FILTER')?.tickSize);
  let partialPrice = null, plannedPartialQuantity = null, plannedFinalQuantity = null;
  if (rawPartialPrice > 0 && tick) partialPrice = Number(((sign > 0 ? Math.ceil(rawPartialPrice / tick - 1e-9) : Math.floor(rawPartialPrice / tick + 1e-9)) * tick).toPrecision(15));
  if (positive(rules.partialAtR) && positive(rules.partialFraction) && historical.quantity > 0) {
    try {
      const size = { ...p, quantity: historical.quantity, remainingQuantity:historical.quantity, exchangeSnapshot: contract };
      const reduction = p.policySnapshot?.strategyRevision === require('./live-fees').REVISION
        ? require('./live-orders').strategyPartialQuantity(size, Number(rules.partialFraction))
        : require('./live-orders').reductionQuantity(size, Number(rules.partialFraction));
      plannedPartialQuantity = reduction.quantity; plannedFinalQuantity = reduction.remainingQuantity;
    } catch { /* Missing/invalid lot metadata is unavailable, never guessed. */ }
  }
  const hasMinutes = Object.hasOwn(rules, 'maxHoldingMinutes');
  const timeDisabled = rules.timeStopEnabled === false;
  const holdingMinutes = timeDisabled ? null : hasMinutes ? positive(rules.maxHoldingMinutes) : positive(rules.maxHoldingHours) ? Number(rules.maxHoldingHours) * 60 : null;
  const stagnationMinutes = timeDisabled || rules.timeStopEnabled === true ? null : Object.hasOwn(rules, 'timeStopMinutes') ? positive(rules.timeStopMinutes) : positive(rules.timeStopHours) ? Number(rules.timeStopHours) * 60 : null;
  const durationMinutes = holdingMinutes ?? stagnationMinutes;
  // Match ExitManager's fill boundary and minute/hour precedence. Never merge
  // today's factory defaults into the immutable snapshot of this position.
  const startedAt = iso(hasMinutes ? p.thesis?.entryFilledAt || p.openedAt : p.openedAt);
  const expiresAt = durationMinutes && startedAt ? new Date(Date.parse(startedAt) + durationMinutes * 60000).toISOString() : null;
  const strict = holdingMinutes != null && rules.strictHoldingLimit === true;
  const due = expiresAt && Date.parse(expiresAt) <= new Date(now).getTime();
  const hasTimeRule = ['maxHoldingMinutes','maxHoldingHours','timeStopMinutes','timeStopHours'].some(key => finite(rules[key]) !== null);
  const timeState = timeDisabled ? 'DISABLED' : closed && p.closeReason === 'TIME_STOP' ? 'TRIGGERED' : closed && durationMinutes ? 'NOT_TRIGGERED' :
    !durationMinutes ? hasTimeRule ? 'DISABLED' : 'UNAVAILABLE' : !expiresAt ? 'UNAVAILABLE' :
      due ? strict ? 'DUE' : holdingMinutes ? 'EVALUATION_DUE' : 'ELIGIBLE_IF_BELOW_0_25R' : 'PENDING';
  const beApplied = Boolean(breakEvenUpdate || p.exitState?.breakEven?.applied === true);
  const beAllowed = rules.breakEvenEnabled !== false && partialConfirmed;
  const finalOrders = orders.filter(order => order.kind !== 'PARTIAL' && (String(order.kind).startsWith('TP') || closed && p.closeReason === 'TAKE_PROFIT' && order.kind === 'CLOSE'));
  const finalQuantity = finalOrders.reduce((total, order) => {
    const related = exitFills.filter(fill => String(fill.orderId) === String(order.id));
    return total + (related.length ? sum(related, 'quantity') : Number(order.filledQuantity || 0));
  }, 0);
  const newest=rows=>[...rows].sort((a,b)=>Date.parse(a.updatedAt||a.createdAt||0)-Date.parse(b.updatedAt||b.createdAt||0)||Number(a.id||0)-Number(b.id||0)).at(-1);
  const liveStatus=o=>['ACTIVE','NEW','WORKING','PARTIALLY_FILLED'].includes(o.status);
  const lastPartial=newest(partialOrders),lastTarget=newest(finalOrders.filter(liveStatus))??newest(finalOrders);
  const failedStatus=status=>['REJECTED','ERROR','FAILED'].includes(status);
  const partialState=partialCompleted?'COMPLETED':partialQuantity>0?'PARTIAL':
    failedStatus(lastPartial?.status)?'FAILED':['CANCELED','CANCELLED','EXPIRED'].includes(lastPartial?.status)?'CANCELED':
    ['PREPARED','SUBMITTING','NEW','PARTIALLY_FILLED'].includes(lastPartial?.status)?'EXECUTING':configuredState('partialAtR');
  const stopOrders=orders.filter(o=>String(o.kind).startsWith('SL'));
  const stopOrder=newest(stopOrders.filter(o=>liveStatus(o)&&Number(o.stopPrice)===currentStop))??newest(stopOrders);
  const replacing=require('./stop-replacement').active(p.thesis?.stopReplacement);
  const replacement=p.thesis?.stopReplacement;
  const beReplacement=replacement?.reason==='BREAK_EVEN'||replacement?.originalReason==='BREAK_EVEN';
  const beFailure=beReplacement&&(replacement.restoring===true||replacement.reason==='RESTORE_PREVIOUS_STOP'||
    ['MANUAL_REVIEW_REQUIRED','REPLACE_REJECTED','EMERGENCY_CLOSE_CONFIRMED','EXCHANGE_FLAT_ACCOUNTING_PENDING'].includes(replacement.state));
  const managementState = {
    source: 'POSITION_SNAPSHOT_AND_CONFIRMED_EXECUTION', asOf: iso(now),
    partial: {
      state: partialState,
      triggerR: positive(rules.partialAtR), configuredFraction: finite(rules.partialFraction),
      thresholdPrice: rawPartialPrice, price: partialPrice, plannedQuantity: plannedPartialQuantity,
      actualQuantity: partialQuantity || null,
      actualPct: historical.quantity > 0 && partialQuantity > 0 ? partialQuantity / historical.quantity * 100 : null,
    },
    breakEven: {
      state: rules.breakEvenEnabled===false?'DISABLED':beFailure?'FAILED':replacing&&beReplacement?'EXECUTING':
        beApplied ? beAllowed ? closed ? p.closeReason === 'BREAK_EVEN' ? 'TRIGGERED' : 'ACTIVATED' : 'ACTIVE' : 'UNAVAILABLE' : configuredState('breakEvenAtR'),
      errorCode:beFailure?replacement.errorCode??'STOP_REPLACEMENT_FAILED':null,
      enabled:rules.breakEvenEnabled??positive(rules.breakEvenAtR)!==null,
      protectionR:finite(rules.breakEvenStopR),
      triggerR: positive(rules.breakEvenAtR), stopPrice: breakEvenUpdate ? Number(breakEvenUpdate.price) : null,
      requiresPartialConfirmation: positive(rules.breakEvenAtR)!==null, partialConfirmed,
      eligible: beAllowed && p.exitState?.breakEven?.eligible === true,
    },
    trailing: {
      state: trailingUpdates.length ? closed ? 'ACTIVATED' : 'ACTIVE' : configuredState('trailingAtR'),
      triggerR: positive(rules.trailingAtR), mode: rules.trailingMode || null,
      lastStop: trailingUpdates.length ? Number(trailingUpdates.at(-1).price) : null,
    },
    target: { initialPrice: initialTarget, currentPrice: currentTarget,
      state: closed ? p.closeReason === 'TAKE_PROFIT' ? 'TRIGGERED' : 'NOT_TRIGGERED' :
        failedStatus(lastTarget?.status)?'FAILED':['CANCELED','CANCELLED','EXPIRED'].includes(lastTarget?.status)?'CANCELED':
        lastTarget?.status==='PARTIALLY_FILLED'?'PARTIAL':['PREPARED','SUBMITTING'].includes(lastTarget?.status)?'EXECUTING':currentTarget ? 'PENDING' : 'UNAVAILABLE',
      orderStatus:lastTarget?.status??null,configuredFraction:finite(rules.remainingFraction)??(finite(rules.partialFraction)!==null?1-Number(rules.partialFraction):null),
      triggerR: positive(rules.targetR), effectiveR: initialUnit > 0 && currentTarget ? (currentTarget - historical.entryPrice) * sign / initialUnit : null,
      remainingQuantity, plannedQuantity: plannedFinalQuantity,
      actualQuantity: finalQuantity || null,
      changed: initialTarget != null && currentTarget != null ? Math.abs(initialTarget - currentTarget) > Math.max(1e-12, Math.abs(initialTarget) * 1e-10) : null },
    stop:{initialPrice:initialStop,currentPrice:currentStop,orderStatus:stopOrder?.status??null,
      state:closed?'CLOSED':replacing?'REPLACING':p.status==='OPEN_UNPROTECTED'?'UNPROTECTED':failedStatus(stopOrder?.status)?'FAILED':
        ['CANCELED','CANCELLED','EXPIRED'].includes(stopOrder?.status)?'CANCELED':
        ['ACTIVE','NEW','WORKING'].includes(stopOrder?.status)?'PROTECTED':closed?'CLOSED':'UNAVAILABLE'},
    timeStop: {
      enabled: timeDisabled ? false : durationMinutes != null ? true : null,
      minutes: durationMinutes, hours: durationMinutes ? durationMinutes / 60 : null,
      strict, kind: holdingMinutes ? 'MAX_HOLDING' : stagnationMinutes ? 'STAGNATION' : null,
      source: holdingMinutes ? hasMinutes ? 'maxHoldingMinutes' : 'maxHoldingHours' : Object.hasOwn(rules,'timeStopMinutes') ? 'timeStopMinutes' : stagnationMinutes ? 'timeStopHours' : null,
      startedAt, expiresAt, stagnationMinutes,
      continuationGraceMinutes: holdingMinutes && !strict ? finite(rules.continuationGraceMinutes) : null,
      remainingMs: !closed && expiresAt ? Math.max(0, new Date(expiresAt).getTime() - new Date(now).getTime()) : null,
      state: timeState,
    },
  };

  const timeline = [];
  const thesis=p.thesis?.opportunity;
  const detected=iso(thesis?.timestamp ?? thesis?.createdAt),confirmed=iso(thesis?.confirmation?.confirmationAt ?? thesis?.featuresSnapshot?.signalConfirmation?.confirmationAt);
  if(detected)timeline.push({id:'detected:'+p.id,type:'OPPORTUNITY_DETECTED',at:detected,data:{strategy:p.strategy}});
  if(confirmed)timeline.push({id:'confirmed:'+p.id,type:'OPPORTUNITY_CONFIRMED',at:confirmed,data:{}});
  const openedAt = entryFills.map(fill => iso(fill.executedAt)).filter(Boolean).sort()[0] || iso(p.openedAt) || iso(p.createdAt);
  timeline.push({
    id: `opened:${p.id}`, type: 'POSITION_OPENED', at: openedAt,
    reason: 'CONFIRMED_ENTRY',
    data: { side: p.side, symbol: p.symbol, quantity: historical.quantity, entryPrice: historical.entryPrice, notional: historical.notional, margin: historical.margin, stopPrice: initialStop, targetPrice: initialTarget, riskUsd: initialRisk },
  });

  let beforeQuantity = historical.quantity;
  const filledExitOrders = orders
    .filter(order => ['PARTIAL', 'CLOSE', 'MANUAL_BINANCE_CLOSE', 'MANUAL_BINANCE_PARTIAL'].includes(order.kind) || String(order.kind || '').startsWith('SL') || String(order.kind || '').startsWith('TP'))
    .sort((a, b) => new Date(a.createdAt || 0) - new Date(b.createdAt || 0));
  for (const order of filledExitOrders) {
    const related = exitFills.filter(fill => String(fill.orderId) === String(order.id));
    if (!related.length && !positive(order.filledQuantity)) continue;
    const quantity = related.length ? sum(related, 'quantity') : Number(order.filledQuantity);
    const price = related.length && quantity > 0 ? related.reduce((total, fill) => total + Number(fill.quantity || 0) * Number(fill.price || 0), 0) / quantity : finite(order.averagePrice);
    const grossPnl = related.length ? sum(related, 'realizedPnl') : null;
    const converted = related.map(fill=>require('./commissions').valuedFillCommission(fill,p));
    const commission = related.length && converted.every(value=>value !== null) ? converted.reduce((sum,value)=>sum+value,0) : null;
    const netPnl = grossPnl != null && commission != null ? grossPnl - commission : null;
    const afterQuantity = beforeQuantity != null ? Math.max(0, beforeQuantity - quantity) : null;
    const marginBefore = historical.margin != null && historical.quantity > 0 && beforeQuantity != null ? historical.margin * beforeQuantity / historical.quantity : null;
    const marginAfter = historical.margin != null && historical.quantity > 0 && afterQuantity != null ? historical.margin * afterQuantity / historical.quantity : null;
    const riskBefore = initialRisk != null && historical.quantity > 0 && beforeQuantity != null ? initialRisk * beforeQuantity / historical.quantity : null;
    const riskAfter = initialRisk != null && historical.quantity > 0 && afterQuantity != null ? initialRisk * afterQuantity / historical.quantity : null;
    const eventAt = related.map(fill => iso(fill.executedAt)).filter(Boolean).sort().at(-1) || iso(order.updatedAt) || iso(order.createdAt);
    const reason = order.kind.startsWith('MANUAL_BINANCE_') ? order.kind : order.kind === 'PARTIAL' ? 'PARTIAL_TAKE_PROFIT' : String(order.kind).startsWith('TP') ? 'TAKE_PROFIT' : p.closeReason || p.exitState?.lastExitReason || (String(order.kind).startsWith('SL') ? 'STOP_LOSS' : 'CLOSE');
    timeline.push({
      id: `exit:${order.id}`, type: order.kind === 'MANUAL_BINANCE_PARTIAL' ? 'MANUAL_BINANCE_PARTIAL' : order.kind === 'PARTIAL' ? 'PARTIAL_EXIT' : closeEventType(reason), at: eventAt,
      reason, orderId: order.id,
      data: {
        triggerR: order.kind === 'PARTIAL' ? positive(rules.partialAtR) : null,
        quantity, percentage: historical.quantity > 0 ? quantity / historical.quantity * 100 : null,
        price, grossPnl, commission, funding: null, netPnl,
        remainingQuantity: afterQuantity, marginBefore, marginAfter,
        marginReleased: marginBefore != null && marginAfter != null ? marginBefore - marginAfter : null,
        riskBefore, riskAfter, riskReduced: riskBefore != null && riskAfter != null ? riskBefore - riskAfter : null,
      },
    });
    beforeQuantity = afterQuantity;
  }

  let previousStop = initialStop;
  let trailingActivated = false;
  for (let index = 0; index < stopUpdates.length; index++) {
    const update = stopUpdates[index], trailing = String(update.reason || '').includes('TRAILING');
    const type = update.reason === 'BREAK_EVEN' ? 'BREAK_EVEN_ACTIVATED' : trailing && !trailingActivated ? 'TRAILING_ACTIVATED' : 'STOP_MOVED';
    timeline.push({
      id: `stop:${iso(update.at)}:${Number(update.price)}:${update.reason || 'STOP_MOVED'}`, type, at: iso(update.at), reason: update.reason || 'STOP_MOVED',
      data: { previousStop, newStop: Number(update.price), triggerR: update.reason === 'BREAK_EVEN' ? positive(rules.breakEvenAtR) : trailing ? positive(rules.trailingAtR) : null },
    });
    previousStop = Number(update.price);
    trailingActivated ||= trailing;
  }

  for (const [index, fundingEvent] of (p.fundingState?.events || []).entries()) {
    timeline.push({
      id: `funding:${fundingEvent.id || index}`, type: 'FUNDING_APPLIED', at: iso(fundingEvent.at || fundingEvent.time), reason: fundingEvent.source || 'FUNDING',
      data: { amount: finite(fundingEvent.amount), rate: finite(fundingEvent.rate), quantity: finite(fundingEvent.quantity), price: finite(fundingEvent.price), asset: fundingEvent.asset || p.settlementAsset },
    });
  }

  for (const event of operationalEvents) {
    if (!/(RECOVER|RECONCIL)/.test(String(event.type || ''))) continue;
    timeline.push({ id: `event:${event.id}`, type: 'RECOVERY_RECONCILIATION', at: iso(event.createdAt), reason: event.type, data: { message: event.message || null } });
  }
  const finalExit=closed ? timeline.filter(e=>e.orderId && e.type!=='PARTIAL_EXIT' && e.data?.remainingQuantity===0).at(-1) : null;
  if(finalExit) {
    finalExit.isFinalClose=true;
    finalExit.closeIdentifier=`${p.id}:${finalExit.orderId}`;
    Object.assign(finalExit.data,{exitPrice:finalExit.data.price ?? positive(p.exitPrice) ?? historical.averageExitPrice,grossPnl:gross,commissions:fees,funding,netPnl:realizedResult.netPnl});
  }
  if (closed && !finalExit) timeline.push({
    id: `closed:${p.id}`, type: 'POSITION_CLOSED', at: iso(p.closedAt) || iso(p.updatedAt), reason: p.closeReason || p.exitState?.lastExitReason || null,
    data: { exitPrice: positive(p.exitPrice) ?? historical.averageExitPrice, remainingQuantity: remainingQuantity ?? 0, grossPnl: gross, commissions: fees, funding, netPnl: realizedResult.netPnl },
  });
  const uniqueEvents = new Map();
  for (const event of timeline.filter(event => event.at)) uniqueEvents.set(`${event.type}:${event.at}:${event.orderId || ''}:${event.data?.newStop || ''}`, event);
  const eventPriority = event => event.type === 'POSITION_CLOSED' ? 100 : ['TAKE_PROFIT','STOP_LOSS','TRAILING_STOP','BREAK_EVEN_CLOSE','MANUAL_CLOSE','TIME_STOP_TRIGGERED'].includes(event.type) ? 90 : 0;
  const managementTimeline = [...uniqueEvents.values()].sort((a, b) => new Date(a.at) - new Date(b.at) || eventPriority(a) - eventPriority(b) || String(a.id).localeCompare(String(b.id)));
  const lastStopUpdate = stopUpdates.at(-1) || null;
  const stopEvolution = {
    initialStop, breakEvenStop: breakEvenUpdate ? Number(breakEvenUpdate.price) : null, currentStop,
    improvement: initialStop != null && currentStop != null ? (currentStop - initialStop) * (p.side === 'LONG' ? 1 : -1) : null,
    lastReason: lastStopUpdate?.reason || (initialStop === currentStop ? 'INITIAL_STOP' : null),
    updates: stopUpdates.map(update => ({ at: iso(update.at), price: Number(update.price), reason: update.reason || null })),
  };
  return { accountingGeneration:p.mode==='LIVE' ? p.thesis?.accountingPeriod?.generation || 1 : p.paperGeneration || 0,
    exitPolicy:p.exitState?.targetPolicy||p.thesis?.opportunity?.exitPolicy||{mode:'HARD_TARGET',hardStopRequired:true,hardTargetRole:'FINAL'},excursion:p.exitState?.excursion||null,closeReason:p.closeReason,closeOrigin:p.closeReason==='MANUAL_BINANCE_CLOSE'?'BINANCE_EXTERNAL':null,initialExposure, currentExposure, realizedResult, unrealizedResult, riskEvolution, stopEvolution, managementState, managementTimeline };
}

module.exports = { historicalSize, projectPositionHistory, resolvedCloseReason };
