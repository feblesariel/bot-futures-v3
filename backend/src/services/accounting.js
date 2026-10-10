const db = require('../models');
const { Op } = require('sequelize');
const n = value => Number(value || 0);
const fault = (message, code) => Object.assign(Error(message), { code, status: 409 });
const {valuedFillCommission,nativeTotals,commissionPresentation} = require('./commissions');

// Funding zero is an amount, not a substitute for missing reconciliation.
// Legacy PAPER rows can prove zero from their original funding schedule only.
function fundingResult(position) {
  const p=position?.toJSON ? position.toJSON() : position, state=p.fundingState || {};
  const finite=value=>value!==null && value!==undefined && value!=='' && Number.isFinite(Number(value));
  const unknown=reason=>({fundingAmount:null,fundingKnown:false,fundingSource:reason});
  if(['UNKNOWN','PENDING','INCONSISTENT'].includes(state.accountingStatus))return unknown(state.accountingStatus);
  const events=state.events ?? [];
  if(!Array.isArray(events) || events.some(e=>!finite(e.amount)))return unknown('INCONSISTENT_EVENTS');
  const amount=finite(p.funding)?Number(p.funding):null;
  if(p.mode==='PAPER'){
    const end=p.closedAt==null?NaN:new Date(p.closedAt).getTime(),next=Number(state.nextFundingTime);
    if(p.status==='CLOSED' && next>0 && Number.isFinite(end) && next<=end)return unknown('PAPER_FUNDING_OVERDUE');
    if(events.length && (amount===null || Math.abs(events.reduce((sum,e)=>sum+Number(e.amount),0)-amount)>1e-8))return unknown('INCONSISTENT_EVENTS');
    if(amount===null){
      const entry=p.thesis?.entryFilledAt || p.openedAt;
      const entryTime=entry==null?NaN:new Date(entry).getTime();
      if(p.status==='CLOSED' && Number.isFinite(entryTime) && Number.isFinite(end) && end>=entryTime &&
        finite(state.nextFundingTime) && next>end && state.lastAppliedTime==null && events.length===0)
        return {fundingAmount:0,fundingKnown:true,fundingSource:'PAPER_NO_PAYMENT_DUE'};
      return unknown('PAPER_FUNDING_EVIDENCE_MISSING');
    }
  }
  return amount===null ? unknown('FUNDING_UNKNOWN') : {fundingAmount:amount,fundingKnown:true,fundingSource:state.accountingSource || 'PERSISTED_ACCOUNTING'};
}

function riskNet(position) {
  const accounting=position.thesis?.commissionAccounting;
  if(accounting?.status==='FILL_UNKNOWN')throw fault('Fills LIVE incompletos; no se confirma riesgo financiero.','BINANCE_FILL_UNKNOWN');
  if(accounting?.status!=='PENDING')return n(position.netPnl);
  if(position.thesis?.accountingRiskUnsafe)throw fault('Reserva de comisión post-fill fuera de límites.','ACCOUNTING_RISK_UNSAFE');
  if(accounting.commissions?.some(item=>item.status==='PENDING'&&item.assetVerified!==true))throw fault('Activo de comisión aún no validado.','COMMISSION_ASSET_UNKNOWN');
  const reserve=accounting.riskConvertedTotal;
  if(reserve==null||!Number.isFinite(Number(reserve))||Number(reserve)<0)throw fault('Comisión pendiente sin reserva financiera verificable.','ACCOUNTING_RESERVE_UNAVAILABLE');
  const fees=accounting.commissions||[],pending=fees.filter(item=>item.status==='PENDING');
  if(!pending.length || new Set(fees.map(item=>item.tradeId)).size!==fees.length || fees.some(item=>!/^[A-Z0-9]{2,20}$/.test(item.asset||'')||!Number.isFinite(Number(item.amount))||Number(item.amount)<0||!['PENDING','VALUED'].includes(item.status)||(item.status==='PENDING'&&(item.provisionalAmount==null||!(Number(item.provisionalAmount)>0)))))throw fault('Evidencia de comisiones inconsistente.','LIVE_ACCOUNTING_INVALID');
  const reconstructed=fees.reduce((sum,item)=>sum+Number(item.status==='PENDING'?item.provisionalAmount:item.convertedAmount),0);
  if(!Number.isFinite(reconstructed)||Math.abs(reconstructed-Number(reserve))>1e-10)throw fault('La reserva duplica o no coincide con las comisiones.','LIVE_ACCOUNTING_INVALID');
  // Pending profit cannot authorize reinvestment. This is a risk reserve,
  // never a booked fee, exact net result or a Binance balance adjustment.
  return Math.min(0,n(position.grossPnl)+n(position.funding)-Number(reserve));
}

function periodKeys(now = new Date()) {
  const day = new Date(`${now.toISOString().slice(0, 10)}T00:00:00Z`);
  const week = new Date(day);
  week.setUTCDate(week.getUTCDate() - (week.getUTCDay() + 6) % 7);
  return { dailyKey: day.toISOString().slice(0, 10), weeklyKey: week.toISOString().slice(0, 10), day, week };
}

const stagePrefix = bot => `${bot.mode}:${bot.settlementAsset || 'USDT'}:STAGE:`;
const stageGeneration = ledger => Number(String(ledger?.accountKey || '').split(':').at(-1)) || 1;
async function capitalStage(bot, transaction) {
  if (bot.mode !== 'LIVE') return null;
  const stage = await db.FinancialAccount.findOne({ where: { accountKey: { [Op.like]: `${stagePrefix(bot)}%` } }, order: [['id','DESC']], transaction });
  return stage?.accountKey?.startsWith(stagePrefix(bot)) ? stage : null;
}
// Truncate decimal text rather than adding an epsilon or rounding authorization up.
function capitalFloor(value) {
  const match=String(value).match(/^(\d+)(?:\.(\d*))?(?:e([+-]?\d+))?$/i);
  if (!match) throw fault('No se confirmó el capital real de Binance.', 'LIVE_ACCOUNT_UNAVAILABLE');
  const digits=match[1]+(match[2]||''), end=match[1].length+Number(match[3]||0)+2;
  return end<=0 ? 0 : Number(BigInt(digits.padEnd(end,'0').slice(0,end)))/100;
}
function capitalAvailability(account, ownedReservedMargin=0) {
  const values = [account.walletBalance, account.accountEquity, account.accountAvailable].map(Number);
  if ([account.walletBalance,account.accountEquity,account.accountAvailable].some(v=>v==null || v==='') || values.some(v=>!Number.isFinite(v) || v<0))
    throw fault('No se confirmó el capital real de Binance.', 'LIVE_ACCOUNT_UNAVAILABLE');
  const margin=Number(ownedReservedMargin);
  if (!Number.isFinite(margin) || margin<0) throw fault('No se confirmó el margen propio reservado.', 'LIVE_ACCOUNT_UNAVAILABLE');
  const realLimit=Math.min(values[0],values[1],values[2]+margin);
  return {walletBalance:values[0],accountEquity:values[1],accountAvailable:values[2],ownedReservedMargin:margin,
    realLimit,maxAssignableCapital:capitalFloor(realLimit),precision:2,observedAt:account.observedAt || null};
}
function allocationMargin(positions,asset) {
  return positions.filter(p=>p.mode==='LIVE' && p.managedByBot!==false && p.strategy!=='IMPORTED' &&
    p.settlementAsset===asset && p.status==='OPEN_PROTECTED').reduce((sum,p)=>{
      const entry=Number(p.entryPrice),quantity=Number(p.remainingQuantity),leverage=Number(p.leverage);
      return sum+(entry>0 && quantity>0 && leverage>0 && [entry,quantity,leverage].every(Number.isFinite) ? entry*quantity/leverage : 0);
    },0);
}
function validateCapitalAllocation(amount,account,ownedReservedMargin=0) {
  const availability=capitalAvailability(account,ownedReservedMargin),allocated=Number(amount);
  if (!Number.isFinite(allocated) || allocated<=0 || allocated>availability.maxAssignableCapital)
    throw Object.assign(fault('El capital asignado supera el máximo utilizable de Binance. Actualice el capital antes de guardar.', 'LIVE_ALLOCATION_EXCEEDS_AVAILABLE'),
      {details:{...availability,allocatedCapital:allocated,settlementAsset:account.settlementAsset || null}});
  return availability;
}
function capitalBaseLimit(account) { return capitalAvailability(account).maxAssignableCapital; }
async function reportingStatistics(learning,snapshot) {
  const policy={...snapshot.policy,mode:snapshot.mode,settlementAsset:snapshot.settlementAsset};
  if (snapshot.mode!=='LIVE' || !(snapshot.capital?.accountingGeneration>1)) return learning.stats(policy.minimumSampleSize,policy);
  const rows=await learning.closedTrades(policy);
  // Presentation only: trading's learning cache / score adjustments retain
  // their canonical historical sample and are never reset by this action.
  return learning.statistics(rows.filter(p=>Number(p.thesis?.accountingPeriod?.generation || 1)===Number(snapshot.capital.accountingGeneration)),policy.minimumSampleSize,policy);
}

// Separate reporting ledgers reuse the existing schema. The original ledger
// remains the safety curve: no daily/weekly baselines, peaks or locks are reset.
async function validateCapitalBaseReset(bot, account, safety, transaction) {
  if (bot.mode !== 'LIVE' || !['STOPPED','PAUSED'].includes(bot.state)) throw fault('Pausá las nuevas entradas antes de resetear el saldo inicial.', 'CAPITAL_BASE_REQUIRES_STOPPED');
  if (safety?.transitioning || safety?.pendingOperation) throw fault('Hay una operación pendiente. Esperá a que termine antes de resetear.', 'CONTEXT_BUSY');
  if (require('../config').databaseLeaseReady !== true) throw fault('No se confirmó ownership de la base.', 'DATABASE_LEASE_LOST');
  const history=await db.Position.findAll({where:{mode:'LIVE',managedByBot:true,strategy:{[Op.ne]:'IMPORTED'}},transaction});
  const open=history.filter(p=>!['CLOSED','ENTRY_FAILED'].includes(p.status) || n(p.remainingQuantity)!==0);
  if (open.length) throw fault(`Hay ${open.length} ${open.length===1?'posición propia abierta':'posiciones propias abiertas'}. Cerrá las posiciones antes de resetear.`, 'MANAGED_POSITION_OPEN');
  const intents=require('./live-execution-state');
  if ((await db.Order.findAll({where:intents.pendingWhere,transaction})).some(intents.unresolved))
    throw fault('Hay órdenes o entradas pendientes de confirmar.', 'ORDER_UNCERTAIN');
  if (history.some(p=>p.status==='ENTRY_FAILED' && (n(p.quantity)>0 || !['NOT_SENT','NO_FILL_CONFIRMED'].includes(p.thesis?.executionState?.orderResolutionState))))
    throw fault('Hay una entrada pendiente de conciliación.', 'MANAGED_POSITION_OPEN');
  if (['NOT_REQUIRED','NOT_VERIFIED'].includes(safety?.reconciliationState))
    throw fault('La cuenta LIVE todavía no fue verificada con Binance.', 'LIVE_RECONCILIATION_NOT_VERIFIED');
  if (safety?.reconciliationState !== 'CONFIRMED') throw fault('Hay una operación pendiente de conciliación.', 'LIVE_RECONCILIATION_REQUIRED');
  if (safety?.accountingWarnings?.length) throw fault('El estado financiero todavía se está verificando.', 'LIVE_ACCOUNTING_INVALID');
  if (safety?.state !== 'CONFIRMED') throw fault('El estado financiero o el ownership todavía se están verificando.', safety?.blocker || 'LIVE_RECONCILIATION_REQUIRED');
  if (safety?.recoveryPending) throw fault('Hay una recuperación de seguridad pendiente.', 'RECOVERY_PENDING');
  if (safety?.riskState==='RISK_LOCKED') throw fault(`Hay un bloqueo financiero activo${safety.riskReason ? ': '+safety.riskReason : '.'}`, 'RISK_LOCKED');
  if (history.some(p=>['PENDING','FILL_UNKNOWN'].includes(p.thesis?.commissionAccounting?.status)))
    throw fault('La valoración de los fills debe estar confirmada.', 'LIVE_ACCOUNTING_INVALID');
  if (history.filter(p=>p.status==='CLOSED').some(p=>['grossPnl','netPnl','fees','funding'].some(key=>p[key]==null || !Number.isFinite(Number(p[key]))) ||
      Math.abs(n(p.netPnl)-(n(p.grossPnl)-n(p.fees)+n(p.funding)))>1e-8))
    throw fault('El historial financiero debe estar completo antes de resetear el saldo inicial.', 'LIVE_ACCOUNTING_INVALID');
  const age=Date.now()-Date.parse(account?.observedAt);
  if (!Number.isFinite(age) || age<0 || age>30000) throw fault('Actualizá el saldo Binance antes de confirmar.', 'LIVE_ACCOUNT_UNAVAILABLE');
  if (!(capitalAvailability(account).maxAssignableCapital>0)) throw fault('Binance no informa saldo disponible para iniciar una nueva medición.', 'LIVE_ALLOCATION_EXCEEDS_AVAILABLE');
  return history;
}
async function startCapitalBase(bot, account, safety, transaction) {
  const history=await validateCapitalBaseReset(bot,account,safety,transaction);
  const amount=Number(bot.policy.allocatedCapital), availability=validateCapitalAllocation(amount,account),limit=availability.maxAssignableCapital;
  const previous=await capitalStage(bot,transaction), generation=stageGeneration(previous)+1, startedAt=new Date();
  const original=await db.FinancialAccount.findOne({where:{accountKey:`LIVE:${bot.settlementAsset}`},transaction});
  const previousHistory=history.filter(p=>p.settlementAsset===bot.settlementAsset && (!previous || p.thesis?.accountingPeriod?.generation===stageGeneration(previous)));
  if (!transaction || require('../config').databaseLeaseReady !== true || Date.now()-Date.parse(account.observedAt)>30000)
    throw fault('No se confirmó ownership o frescura para guardar el saldo inicial.', 'CAPITAL_BASE_CONFIRMATION_EXPIRED');
  const ledger=await db.FinancialAccount.create({accountKey:`${stagePrefix(bot)}${generation}`,mode:'LIVE',settlementAsset:bot.settlementAsset,
    initialEquity:amount,startedAt,peakEquity:amount,lastEquity:amount}, {transaction});
  await db.Event.create({mode:'LIVE',type:'CAPITAL_BASE_STARTED',level:'INFO',message:`Saldo inicial actualizado: ${amount} ${bot.settlementAsset}.`,
    metadata:{generation,startedAt:startedAt.toISOString(),initialEquity:amount,previousGeneration:stageGeneration(previous),
      previousInitialEquity:previous?.initialEquity ?? original?.initialEquity ?? null,
      previousNetPnl:previousHistory.reduce((sum,p)=>sum+n(p.netPnl),0),account,limit,historyPreserved:true,safetyReset:false}}, {transaction});
  return {generation,initialEquity:n(ledger.initialEquity),startedAt};
}

// Allocation is a spending ceiling, not a cash flow. It never changes the
// performance curve or its high-water mark. Starting a reporting stage is an
// explicit, separate action. The total-reset endpoint only deletes PAPER data.
function financialMetrics({ accountEquity, accountAvailable, walletBalance, allocatedCapital, authorizedCapital = allocatedCapital, initialEquity, netPnl = 0, unrealizedPnl = 0, usedMargin = 0, reservedMargin = usedMargin, peakEquity, dailyStartEquity, weeklyStartEquity }) {
  const botEquity = n(initialEquity) + n(netPnl) + n(unrealizedPnl);
  const peakBotEquity = Math.max(n(peakEquity), botEquity);
  // Signed performance of this measurement; Risk retains its positive loss %.
  const currentDrawdownUsd = peakBotEquity > 0 ? Math.min(0, botEquity - peakBotEquity) || 0 : null;
  const currentDrawdownPct = currentDrawdownUsd === null ? null : currentDrawdownUsd / peakBotEquity * 100;
  const realizedBotEquity = n(initialEquity) + n(netPnl);
  // Realized cash is not mark-to-market. LIVE supplies the whole account wallet
  // so external floating PnL can never grant additional V3 authorization.
  const realizedAccountBalance = walletBalance == null ? n(accountEquity) - n(unrealizedPnl) : n(walletBalance);
  const realizedCapital = Math.max(0, Math.min(n(authorizedCapital), realizedBotEquity, realizedAccountBalance));
  const cashFreeCapital = Math.max(0, realizedCapital - n(reservedMargin));
  // Floating losses and exchange availability remain safety constraints, not
  // cash events. Profits that are still open cannot expand capital or margin.
  const capital = Math.max(0, Math.min(realizedCapital, botEquity, n(accountEquity)));
  const availableCapital = Math.max(0, Math.min(cashFreeCapital, capital - n(usedMargin), n(accountAvailable)));
  const dailyPnl = botEquity - n(dailyStartEquity);
  const weeklyPnl = botEquity - n(weeklyStartEquity);
  return { accountEquity: n(accountEquity), accountAvailable: n(accountAvailable), walletBalance: realizedAccountBalance, allocatedCapital: n(allocatedCapital), realizedBotEquity, realizedCapital, cashFreeCapital, botEquity, equity: n(accountEquity), initialEquity: n(initialEquity), peakBotEquity, currentDrawdownUsd, currentDrawdownPct, capital, availableCapital, freeCapital: availableCapital, netPnl: n(netPnl), unrealizedPnl: n(unrealizedPnl), usedMargin: n(usedMargin), reservedMargin: n(reservedMargin), dailyStartBotEquity: n(dailyStartEquity), weeklyStartBotEquity: n(weeklyStartEquity), dailyPnl, weeklyPnl, dailyLossPct: n(dailyStartEquity) > 0 ? Math.max(0, -dailyPnl) / n(dailyStartEquity) * 100 : 0, weeklyLossPct: n(weeklyStartEquity) > 0 ? Math.max(0, -weeklyPnl) / n(weeklyStartEquity) * 100 : 0, drawdownPct: peakBotEquity > 0 ? Math.max(0, peakBotEquity - botEquity) / peakBotEquity * 100 : 0 };
}

async function hasPaperActivity(transaction) {
  const opts = { where: { mode: 'PAPER' }, transaction };
  return (await db.Position.count(opts)) > 0 || (await db.Order.count(opts)) > 0 || (await db.Fill.count(opts)) > 0;
}

async function initializePaper(bot, capital, transaction, reset = false) {
  if (!Number.isFinite(Number(capital)) || Number(capital) <= 0) throw fault('El capital inicial PAPER debe ser mayor que cero.', 'INVALID_PAPER_CAPITAL');
  if (!reset && (bot.paperInitialEquity !== null && bot.paperInitialEquity !== undefined || await hasPaperActivity(transaction)))
    throw fault('Esta cuenta PAPER ya tiene actividad. Use Restablecer cuenta PAPER para iniciar otro período.', 'PAPER_ACCOUNT_ALREADY_INITIALIZED');
  const startedAt = new Date();
  const botInitial = Math.min(Number(capital), n(bot.policy?.allocatedCapital ?? capital));
  await bot.update({ paperInitialEquity: capital, paperBalance: capital, paperAccountStartedAt: startedAt, paperGeneration: n(bot.paperGeneration) + 1 }, { transaction });
  const keys = periodKeys(startedAt);
  const [ledger] = await db.FinancialAccount.findOrCreate({ where: { accountKey: `PAPER:${bot.settlementAsset}` }, defaults: { mode: 'PAPER', settlementAsset: bot.settlementAsset }, transaction });
  await ledger.update({ manualReinvestedProfit: 0, initialEquity: botInitial, startedAt, peakEquity: botInitial, lastEquity: botInitial, dailyKey: keys.dailyKey, weeklyKey: keys.weeklyKey, dailyStartEquity: botInitial, weeklyStartEquity: botInitial, dailyLocked: false, weeklyLocked: false }, { transaction });
  await db.RiskState.upsert({ mode: 'PAPER', baseEquity: botInitial, peakEquity: botInitial, state: 'NORMAL', reason: '' }, { transaction });
}

class AccountingService {
  async presentationInput() {
    // Non-locking consistent DB read. Financial mutations continue normally;
    // marks are frozen once by the caller after this transaction completes.
    return db.sequelize.transaction({ isolationLevel: 'REPEATABLE READ', readOnly: true }, async transaction => {
      const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction });
      const scope = { mode: bot.mode, settlementAsset: bot.settlementAsset, ...(bot.mode === 'PAPER' ? { paperGeneration: n(bot.paperGeneration) } : {}) };
      const positions = await db.Position.findAll({ where: { ...scope, status: ['PENDING_ENTRY','OPEN_UNPROTECTED','OPEN_PROTECTED','CLOSING','RECONCILING','MANUAL_REVIEW_REQUIRED'] }, include: [{ model:db.Order,where:{mode:bot.mode},required:false }], order: [['id','DESC']], transaction });
      const history = await db.Position.findAll({ where: { ...scope, managedByBot: true, strategy: { [Op.ne]: 'IMPORTED' } }, transaction });
      const now = new Date(), { day } = periodKeys(now);
      const fills = await db.Fill.findAll({ where: { mode: bot.mode, executedAt: { [Op.gte]: day, [Op.lte]: now } },
        include: [{ model: db.Position, attributes: ['id','symbol','settlementAsset','closeReason','thesis'], required: true,
          where: { mode: bot.mode, managedByBot: true, strategy: { [Op.ne]: 'IMPORTED' }, ...(bot.mode === 'PAPER' ? { paperGeneration: n(bot.paperGeneration) } : {}) } }],
        order: [['executedAt','ASC'],['id','ASC']], transaction });
      const ids = [...new Set(fills.map(f => f.orderId).filter(Boolean))];
      const orders = ids.length ? await db.Order.findAll({ where: { id: { [Op.in]: ids }, mode: bot.mode }, attributes: ['id','kind'], transaction }) : [];
      return { bot, positions, history, fills, orders, now };
    });
  }
  // Read-only UI semantics, independent of sizing, risk baselines and Learning.
  // Realized today = execution PnL - commissions booked today, UTC; includes
  // entry costs and partial exits. Funding is separate because historical PAPER
  // funding has no durable, exact per-payment timestamp/amount ledger.
  async presentation(bot, financial, assets, now = new Date(), frozen = {}) {
    const { day } = periodKeys(now);
    const own = { mode: bot.mode, managedByBot: true, strategy: { [Op.ne]: 'IMPORTED' } };
    if (bot.mode === 'PAPER') own.paperGeneration = n(bot.paperGeneration);
    const fills = frozen.fills ?? await db.Fill.findAll({
      attributes: ['id', 'positionId', 'orderId', 'symbol', 'exchangeTradeId', 'commissionAsset', 'realizedPnl', 'commission', 'executedAt'],
      where: { mode: bot.mode, executedAt: { [Op.gte]: day, [Op.lte]: now } },
      include: [{ model: db.Position, attributes: ['id', 'symbol', 'settlementAsset', 'closeReason','thesis'], required: true, where: own }],
      order: [['executedAt', 'ASC'], ['id', 'ASC']],
    });
    const orderIds = [...new Set(fills.map(fill => fill.orderId).filter(Boolean))];
    const orders = frozen.orders ?? (orderIds.length ? await db.Order.findAll({ where: { id: { [Op.in]: orderIds }, mode: bot.mode }, attributes: ['id', 'kind'] }) : []);
    const kinds = new Map(orders.map(order => [String(order.id), order.kind]));
    const daily = new Map();
    const grouped = new Map();
    for (const model of fills) {
      const fill = model.toJSON ? model.toJSON() : model;
      const position = fill.Position || model.Position || {};
      // Performance today belongs to the selected measurement. Exchange
      // balances and the continuous safety ledger keep their original scope.
      if (bot.mode==='LIVE' && financial?.accountingGeneration>1 &&
          Number(position.thesis?.accountingPeriod?.generation || 1)!==Number(financial.accountingGeneration)) continue;
      const asset = position.settlementAsset;
      if (!asset) continue;
      const key = `${fill.positionId}:${fill.orderId || fill.id}`;
      const movement = grouped.get(key) || {
        id: key, positionId: fill.positionId, symbol: position.symbol || fill.symbol,
        asset, orderKind: kinds.get(String(fill.orderId)) || 'UNKNOWN', closeReason: position.closeReason || null,
        at: fill.executedAt, grossPnl: 0, commissions: 0, commissionAssetsValid: true,
      };
      movement.grossPnl += n(fill.realizedPnl);
      const converted = valuedFillCommission(fill,position);
      movement.commissions += converted ?? 0;
      if (converted === null) movement.commissionAssetsValid = false;
      (movement.nativeCommissions ||= []).push({amount:String(fill.commission),asset:fill.commissionAsset,convertedAmount:converted});
      if (new Date(fill.executedAt) > new Date(movement.at)) movement.at = fill.executedAt;
      grouped.set(key, movement);
    }
    for (const movement of grouped.values()) {
      movement.type = ['MANUAL_BINANCE_CLOSE','MANUAL_BINANCE_PARTIAL'].includes(movement.orderKind) ? movement.orderKind : movement.orderKind === 'PARTIAL' ? 'PARTIAL_EXIT'
        : movement.orderKind === 'ENTRY' ? 'ENTRY_COMMISSION'
          : movement.orderKind === 'CLOSE' ? movement.closeReason || 'POSITION_CLOSE' : 'EXECUTION';
      movement.netPnl = movement.commissionAssetsValid ? movement.grossPnl - movement.commissions : null;
      const item = daily.get(movement.asset) || { grossPnl: 0, fees: 0, valid: true, movements: [] };
      item.grossPnl += movement.grossPnl;
      item.fees += movement.commissions;
      item.valid &&= movement.commissionAssetsValid;
      item.movements.push(movement);
      daily.set(movement.asset, item);
      if (!movement.commissionAssetsValid) movement.commissions = null;
    }
    const balances = assets.filter(a => ['USDT', 'USDC'].includes(a.asset)).map(a => {
      const realized = daily.get(a.asset) || { grossPnl: 0, fees: 0, valid: true, movements: [] };
      return { ...a, marginBalance: a.accountEquity, positionMargin: a.usedMargin,
        orderMargin: n(a.orderMargin),
        realizedTradingPnlToday: realized.grossPnl, feesToday: realized.valid ? realized.fees : null,
        realizedPnlToday: realized.valid ? realized.grossPnl - realized.fees : null,
        feesNativeToday:nativeTotals(realized.movements.flatMap(m=>m.nativeCommissions||[])),
        commissionSummary:commissionPresentation(realized.movements.flatMap(m=>m.nativeCommissions||[]),a.asset),
        valuationPending:!realized.valid,realizedMovementsToday: realized.movements };
    });
    const selected = balances.find(a => a.asset === bot.settlementAsset) || null;
    return { assets: balances, selected, timezone: 'UTC', asOf: now.toISOString(),
      fundingAccumulated: financial?.fundingAccumulated ?? null,
      summary: { unit: 'USD', estimated: bot.mode === 'LIVE',
        // Supported stablecoins only; this is a stated 1:1 approximation.
        totalMarginBalance: balances.length ? balances.reduce((sum, a) => sum + n(a.marginBalance), 0) : null,
        realizedPnlToday: financial && balances.length && balances.every(a => a.realizedPnlToday !== null)
          ? balances.reduce((sum, a) => sum + a.realizedPnlToday, 0) : null,
        realizedMovementsToday: balances.flatMap(a => a.realizedMovementsToday || []).sort((a, b) => new Date(a.at) - new Date(b.at)) },
    };
  }
  async snapshot(bot, account, positions, now = new Date(), frozen = {}) {
    const asset = bot.settlementAsset || 'USDT';
    const managed = positions.filter(p => p.managedByBot !== false && p.strategy !== 'IMPORTED' && p.settlementAsset === asset);
    const unrealized = managed.reduce((sum, p) => sum + n(p.unrealizedPnl), 0);
    const usedMargin = managed.reduce((sum, p) => sum + n(p.margin), 0);
    // Binance's positionInitialMargin can change with mark. Reserve V3 cash
    // against confirmed entry notional instead; quantity/leverage changes are
    // real commitment events. Keep native margin as an independent safety cap.
    const reservedMargin = managed.reduce((sum, p) => {
      const entry = n(p.entryPrice), quantity = n(p.remainingQuantity ?? p.quantity), leverage = n(p.leverage);
      return sum + (entry > 0 && quantity >= 0 && leverage > 0 ? entry * quantity / leverage : n(p.margin));
    }, 0);
    const where = { mode: bot.mode, settlementAsset: asset, managedByBot: true, strategy: { [Op.ne]: 'IMPORTED' } };
    if (bot.mode === 'PAPER') where.paperGeneration = n(bot.paperGeneration);
    const history = frozen.history ?? await db.Position.findAll({ where, attributes: ['id', 'status', 'netPnl', 'grossPnl', 'fees', 'funding', 'closedAt', 'openedAt','thesis'] });
    const pending = history.filter(p=>['PENDING','FILL_UNKNOWN'].includes(p.thesis?.commissionAccounting?.status));
    const valuationPending=bot.mode==='LIVE'&&pending.length>0;
    const netPnl = history.reduce((sum, p) => sum + (bot.mode==='LIVE'?riskNet(p):n(p.netPnl)), 0);
    const confirmedNetPnl=history.filter(p=>p.thesis?.commissionAccounting?.status!=='PENDING').reduce((sum,p)=>sum+n(p.netPnl),0);
    const feeReserve=pending.reduce((sum,p)=>sum+n(p.thesis?.commissionAccounting?.provisionalReserve),0);
    // Account starting balance and the bot's authorized starting budget can
    // differ (for example, explicit reset of a larger PAPER wallet).
    const initialRecord = [...history].sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt))[0];
    const existingLedger = await db.FinancialAccount.findOne({ where: { accountKey: `${bot.mode}:${asset}` }, attributes: ['id'] });
    const earliest = !existingLedger && initialRecord ? await db.Position.findByPk(initialRecord.id, { attributes: ['policySnapshot'] }) : null;
    const initialAllocation = n(earliest?.policySnapshot?.allocatedCapital ?? bot.policy.allocatedCapital);
    const initialPaperBotEquity = Math.min(initialAllocation, n(bot.paperInitialEquity ?? Math.max(0, n(bot.paperBalance) - netPnl)));
    const keys = periodKeys(now);
    return db.sequelize.transaction(async transaction => {
      const [ledger] = await db.FinancialAccount.findOrCreate({ where: { accountKey: `${bot.mode}:${asset}` }, defaults: { mode: bot.mode, settlementAsset: asset, initialEquity: bot.mode === 'PAPER' ? initialPaperBotEquity : Math.min(n(bot.policy.allocatedCapital), n(account.accountAvailable), n(account.accountEquity)), peakEquity: 0 }, transaction });
      await ledger.reload({ transaction, lock: transaction.LOCK.UPDATE });
      if (bot.mode === 'LIVE' && !history.length && n(ledger.initialEquity) === 0 && n(bot.policy.allocatedCapital) > 0) {
        const initial = Math.min(n(bot.policy.allocatedCapital), n(account.accountAvailable), n(account.accountEquity));
        await ledger.update({ initialEquity: initial, peakEquity: initial, lastEquity: initial, dailyStartEquity: initial, weeklyStartEquity: initial, dailyKey: keys.dailyKey, weeklyKey: keys.weeklyKey }, { transaction });
      }
      const initial = n(ledger.initialEquity);
      const botEquity = initial + netPnl + unrealized;
      const changes = { peakEquity: Math.max(initial, n(ledger.peakEquity), botEquity), lastEquity: botEquity };
      // On first ledger initialization, reconstruct the closed-trade part of the current period.
      // Subsequent rollovers use the last observed bot equity (UTC boundaries).
      if (ledger.dailyKey !== keys.dailyKey) Object.assign(changes, { dailyKey: keys.dailyKey, dailyLocked: false, dailyStartEquity: ledger.dailyKey ? n(ledger.lastEquity) : botEquity - history.filter(p => p.closedAt && new Date(p.closedAt) >= keys.day).reduce((sum, p) => sum + n(p.netPnl), 0) });
      if (ledger.weeklyKey !== keys.weeklyKey) Object.assign(changes, { weeklyKey: keys.weeklyKey, weeklyLocked: false, weeklyStartEquity: ledger.weeklyKey ? n(ledger.lastEquity) : botEquity - history.filter(p => p.closedAt && new Date(p.closedAt) >= keys.week).reduce((sum, p) => sum + n(p.netPnl), 0) });
      const reinvestment = require('./reinvestment').reinvestmentMetrics(bot.policy, Math.min(netPnl,confirmedNetPnl), ledger.manualReinvestedProfit);
      const metrics = financialMetrics({ ...account, authorizedCapital: reinvestment.authorizedCapital, allocatedCapital: bot.policy.allocatedCapital, initialEquity: initial, netPnl, unrealizedPnl: unrealized, usedMargin, reservedMargin, peakEquity: changes.peakEquity, dailyStartEquity: changes.dailyStartEquity ?? ledger.dailyStartEquity, weeklyStartEquity: changes.weeklyStartEquity ?? ledger.weeklyStartEquity });
      changes.dailyLocked = Boolean(changes.dailyLocked ?? ledger.dailyLocked) || metrics.dailyLossPct >= n(bot.policy.maxDailyLossPct);
      changes.weeklyLocked = Boolean(changes.weeklyLocked ?? ledger.weeklyLocked) || metrics.weeklyLossPct >= n(bot.policy.maxWeeklyLossPct);
      await ledger.update(changes, { transaction });
      const stage=await capitalStage(bot,transaction), generation=stageGeneration(stage);
      const reportHistory=stage ? history.filter(p=>p.thesis?.accountingPeriod?.generation === generation) : history;
      // Performance uses this stage's closed trades, not the account-wide daily fills or safety curve.
      const closedToday=reportHistory.filter(p=>p.status==='CLOSED' && p.closedAt && new Date(p.closedAt)>=keys.day && new Date(p.closedAt)<=now);
      const reportNet=reportHistory.reduce((sum,p)=>sum+(bot.mode==='LIVE'?riskNet(p):n(p.netPnl)),0);
      const reportConfirmed=reportHistory.filter(p=>p.thesis?.commissionAccounting?.status!=='PENDING').reduce((sum,p)=>sum+n(p.netPnl),0);
      const reportReinvestment=stage ? require('./reinvestment').reinvestmentMetrics(bot.policy,Math.min(reportNet,reportConfirmed),0) : reinvestment;
      let reportMetrics=metrics;
      if (stage) {
        await stage.reload({transaction,lock:transaction.LOCK.UPDATE});
        reportMetrics=financialMetrics({...account,allocatedCapital:bot.policy.allocatedCapital,authorizedCapital:reportReinvestment.authorizedCapital,
          initialEquity:n(stage.initialEquity),netPnl:reportNet,unrealizedPnl:unrealized,usedMargin,reservedMargin,peakEquity:n(stage.peakEquity)});
        await stage.update({peakEquity:reportMetrics.peakBotEquity,lastEquity:reportMetrics.botEquity},{transaction});
      }
      return { ...reportMetrics, ...reportReinvestment,
        currentDrawdownUsd:valuationPending?null:reportMetrics.currentDrawdownUsd,
        currentDrawdownPct:valuationPending?null:reportMetrics.currentDrawdownPct,
        // Safety follows the continuous original curve even when reporting starts over.
        dailyPnl:metrics.dailyPnl,weeklyPnl:metrics.weeklyPnl,dailyLossPct:metrics.dailyLossPct,weeklyLossPct:metrics.weeklyLossPct,
        dailyStartBotEquity:metrics.dailyStartBotEquity,weeklyStartBotEquity:metrics.weeklyStartBotEquity,drawdownPct:metrics.drawdownPct,
        safetyBotEquity:metrics.botEquity,safetyPeakBotEquity:metrics.peakBotEquity,
        accountingGeneration:generation,accountingStartedAt:stage?.startedAt || ledger.startedAt || null,
        closedNetPnlToday:valuationPending?null:closedToday.reduce((sum,p)=>sum+n(p.netPnl),0),
        lifetime:{initialEquity:initial,netPnl:valuationPending?null:netPnl,grossPnl:history.reduce((s,p)=>s+n(p.grossPnl),0),fees:valuationPending?null:history.reduce((s,p)=>s+n(p.fees),0),funding:history.reduce((s,p)=>s+n(p.funding),0)},
        asOf: now.toISOString(), grossRealizedPnl: reportHistory.reduce((sum,p)=>sum+n(p.grossPnl),0), feesAccumulated: valuationPending ? null : reportHistory.reduce((sum,p)=>sum+n(p.fees),0), closedNetPnl: valuationPending ? null : reportHistory.filter(p=>p.closedAt).reduce((sum,p)=>sum+n(p.netPnl),0), openNetPnl: valuationPending ? null : reportHistory.filter(p=>!p.closedAt).reduce((sum,p)=>sum+n(p.netPnl),0), closedPositionCount: reportHistory.filter(p=>p.status==='CLOSED' && p.closedAt).length, accountingStatus:valuationPending?'PARTIALLY_VALUED':'VALUED',botEquityEstimated:valuationPending,exactBotEquity:valuationPending?null:reportMetrics.botEquity,estimatedNetPnl:valuationPending?reportNet:null,commissionReserve:feeReserve,pendingCommissionPositions:pending.map(p=>p.id),netPnl:valuationPending?null:reportNet,fundingAccumulated: reportHistory.reduce((sum, p) => sum + n(p.funding), 0), operatingCapital: reportMetrics.capital, realizedPnl: valuationPending?null:reportNet, accumulatedPnl: valuationPending?null:reportNet + unrealized, dailyLocked: changes.dailyLocked, weeklyLocked: changes.weeklyLocked, settlementAsset: asset, dailyKey: keys.dailyKey, weeklyKey: keys.weeklyKey };
    });
  }
}

// A stopped, flat PAPER wallet changes denomination at a fictitious 1:1 rate.
// Preserve its economic curve and period locks; never reuse an old empty ledger.
async function transferPaperSettlement(bot, previousAsset, transaction) {
  if (bot.mode !== 'PAPER' || bot.paperInitialEquity == null) return;
  const previous = await db.FinancialAccount.findOne({ where: { accountKey: `PAPER:${previousAsset}` }, transaction, lock: transaction.LOCK.UPDATE });
  const rows = await db.Position.findAll({ where: { mode: 'PAPER', settlementAsset: bot.settlementAsset, paperGeneration: n(bot.paperGeneration), managedByBot: true, strategy: { [Op.ne]: 'IMPORTED' } }, transaction });
  const net = rows.reduce((sum, p) => sum + n(p.netPnl), 0);
  const previousRows = await db.Position.findAll({ where: { mode: 'PAPER', settlementAsset: previousAsset, paperGeneration: n(bot.paperGeneration), managedByBot: true, strategy: { [Op.ne]: 'IMPORTED' } }, transaction });
  const previousNet = previousRows.reduce((sum, p) => sum + n(p.netPnl), 0);
  const equity = n(previous?.initialEquity ?? Math.min(n(bot.policy.allocatedCapital), n(bot.paperInitialEquity))) + previousNet;
  const keys = periodKeys();
  const [next] = await db.FinancialAccount.findOrCreate({ where: { accountKey: `PAPER:${bot.settlementAsset}` }, defaults: { mode: 'PAPER', settlementAsset: bot.settlementAsset }, transaction });
  await next.update({ manualReinvestedProfit: n(previous?.manualReinvestedProfit), initialEquity: equity - net, startedAt: bot.paperAccountStartedAt, peakEquity: Math.max(equity, n(previous?.peakEquity)), lastEquity: equity, dailyKey: previous?.dailyKey || keys.dailyKey, weeklyKey: previous?.weeklyKey || keys.weeklyKey, dailyStartEquity: previous?.dailyStartEquity ?? equity, weeklyStartEquity: previous?.weeklyStartEquity ?? equity, dailyLocked: previous?.dailyLocked || false, weeklyLocked: previous?.weeklyLocked || false }, { transaction });
  await db.Event.create({ type: 'PAPER_SETTLEMENT_CHANGE', level: 'INFO', message: `Cuenta PAPER expresada en ${bot.settlementAsset}; saldo y rendimiento conservados.`, metadata: { from: previousAsset, to: bot.settlementAsset, paperConversionRate: 1, accountEquity: n(bot.paperBalance), botEquity: equity, changesPerformance: false } }, { transaction });
}

function positionMetrics(position, marketPrice = null, fresh = false) {
  const p = typeof position.toJSON === 'function' ? position.toJSON() : position;
  const live = p.mode === 'LIVE';
  const mark = live ? Number(p.exchangeSnapshot?.markPrice) : Number(marketPrice);
  const valid = Number.isFinite(mark) && mark > 0;
  const qty = n(p.remainingQuantity ?? p.quantity);
  const unrealizedPnl = valid ? (live && p.exchangeSnapshot?.unrealizedPnl !== undefined ? n(p.exchangeSnapshot.unrealizedPnl) : (mark - n(p.entryPrice)) * qty * (p.side === 'LONG' ? 1 : -1)) : null;
  const filters = p.exchangeSnapshot?.filters || [];
  return { ...p, currentPrice: valid ? mark : null, markPrice: valid ? mark : null, unrealizedPnl, pnlPct: unrealizedPnl !== null && n(p.margin) > 0 ? unrealizedPnl / n(p.margin) * 100 : null, currentR: p.managedByBot !== false && unrealizedPnl !== null && n(p.initialRiskUsd) > 0 ? (unrealizedPnl + n(p.netPnl)) / n(p.initialRiskUsd) : null, marketFresh: live ? Date.now() - n(p.exchangeSnapshot?.lastSync) < 60000 : fresh, tickSize: p.exchangeSnapshot?.tick || filters.find(f => f.filterType === 'PRICE_FILTER')?.tickSize, stepSize: p.exchangeSnapshot?.step || filters.find(f => f.filterType === 'MARKET_LOT_SIZE')?.stepSize || filters.find(f => f.filterType === 'LOT_SIZE')?.stepSize, external: p.managedByBot === false, liquidationPrice: p.exchangeSnapshot?.liquidationPrice, marginMode: p.exchangeSnapshot?.marginType || p.policySnapshot?.marginMode };
}

module.exports = { AccountingService, financialMetrics, initializePaper, hasPaperActivity, periodKeys, positionMetrics, transferPaperSettlement,riskNet,capitalStage,startCapitalBase,validateCapitalBaseReset,capitalBaseLimit,capitalAvailability,allocationMargin,validateCapitalAllocation,reportingStatistics,fundingResult };
