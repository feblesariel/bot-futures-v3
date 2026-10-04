const db = require("../models");
const { improvedStop, breakEvenApplied } = require('./stop-improvement');
const n = (value) => Number(value || 0);
function stopCloseReason(position) {
  const last = position.exitState?.stopUpdates?.at(-1)?.reason || '';
  if (last.includes('TRAILING')) return 'TRAILING_STOP';
  if (last === 'BREAK_EVEN') return 'BREAK_EVEN';
  if (Number(position.currentStop) !== Number(position.stopPrice)) return 'PROTECTED_STOP';
  return 'STOP_LOSS';
}
class ExitManager {
  constructor(execution, events, onClosed = () => {}) {
    Object.assign(this, { execution, events, onClosed });
    this.busy = new Set();
    this.checkpoints = new Map();
    this.recovered = new Set();
  }
  restorePaper(positions) {
    for (const position of positions) if (position.mode === 'PAPER') this.recovered.add(position.id);
  }
  async recoveryGate(position, price, now) {
    if (position.mode !== 'PAPER') return false;
    if (position.exitState?.recovery?.status === 'MANUAL_REVIEW_REQUIRED') return true;
    if (!this.recovered.has(position.id)) return false;
    const entry = n(position.entryPrice), stop = n(position.currentStop) || n(position.stopPrice),
      target = n(position.targetPrice), long = position.side === 'LONG',
      rules = position.policySnapshot?.strategyPolicies?.[position.strategy] || position.policySnapshot?.exitRules?.[position.strategy] || {},
      unit = Math.abs(entry - n(position.stopPrice)), r = unit ? (price - entry) * (long ? 1 : -1) / unit : 0;
    const crossed = (long ? price <= stop || price >= target : price >= stop || price <= target) ||
      (rules.partialAtR && !position.partialTaken && r >= n(rules.partialAtR)) ||
      (rules.breakEvenAtR && r >= n(rules.breakEvenAtR) && (stop - entry) * (long ? 1 : -1) < 0) ||
      (rules.trailingAtR && r >= n(rules.trailingAtR)) ||
      (rules.timeStopHours && now - new Date(position.openedAt).getTime() > n(rules.timeStopHours) * 3600000 && r < 0.25);
    const recovery = { status: crossed ? 'MANUAL_REVIEW_REQUIRED' : 'RESUMED', reason: crossed ? 'DOWNTIME_SEQUENCE_UNKNOWN' : 'FRESH_PRICE_BASELINE',
      at: new Date(now).toISOString(), price, lastPersistedAt: position.updatedAt, fillsInferred: false };
    const funding = position.fundingState || {}, next = n(funding.nextFundingTime), interval = Math.max(1, n(funding.intervalHours || 8)) * 3600000;
    const fundingState = next && next <= now ? { ...funding, skippedDuringDowntime: { from: next, until: now }, nextFundingTime: next + (Math.floor((now - next) / interval) + 1) * interval } : funding;
    await position.update({ exitState: { ...position.exitState, recovery }, fundingState });
    this.recovered.delete(position.id);
    await this.events.add('PAPER_PRICE_RECOVERY', `${position.symbol}: ${recovery.reason}.`, crossed ? 'WARN' : 'INFO', { positionId: position.id, symbol: position.symbol, ...recovery });
    return true;
  }
  async applyFunding(position, price, now) {
    const state = position.fundingState || {},
      next = n(state.nextFundingTime);
    if (
      position.mode !== "PAPER" ||
      !next ||
      next > now ||
      state.lastAppliedTime === next
    )
      return position;
    let payment = 0;
    const applied = await this.execution.paperTransaction(async (transaction) => {
      const bot = await db.Configuration.findOne({ where: { singletonKey: 1 }, transaction, lock: transaction.LOCK.UPDATE });
      const current = await db.Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current || current.mode !== 'PAPER' || !current.managedByBot || current.status !== 'OPEN_PROTECTED') return false;
      const currentState = current.fundingState || {}, currentNext = n(currentState.nextFundingTime);
      if (!currentNext || currentNext > now || currentState.lastAppliedTime === currentNext) return false;
      const currentInterval = Math.max(1,n(currentState.intervalHours || current.thesis?.opportunity?.fundingIntervalHours || 8));
      payment = n(current.remainingQuantity) * n(price) * n(currentState.rate) * (current.side === 'LONG' ? -1 : 1);
      await current.update(
        {
          funding: n(current.funding) + payment,
          netPnl: n(current.netPnl) + payment,
          fundingState: {
            ...currentState,
            lastAppliedTime: currentNext,
            intervalHours: currentInterval,
            estimated: true,
            rateSource: 'ENTRY_RATE_HELD_CONSTANT',
            nextFundingTime: currentNext + currentInterval * 3600000,
            events: [
              ...(currentState.events || []),
              {
                id: `PAPER:${current.id}:${currentNext}`,
                at: new Date(currentNext).toISOString(),
                amount: payment,
                rate: n(currentState.rate),
                quantity: n(current.remainingQuantity),
                price: n(price),
                asset: current.settlementAsset,
                source: 'PAPER_ESTIMATE_ENTRY_RATE',
              },
            ],
          },
        },
        { transaction },
      );
      await bot.update(
        { paperBalance: n(bot.paperBalance) + payment },
        { transaction },
      );
      return true;
    });
    if (!applied) return db.Position.findByPk(position.id);
    await this.events.add(
      "PAPER_FUNDING",
      `${position.symbol}: funding simulado ${payment.toFixed(4)}.`,
      Math.abs(payment) > 0 ? "INFO" : "DEBUG",
      { positionId: position.id },
    );
    return db.Position.findByPk(position.id);
  }
  async updatePaperStop(position, next, reason) {
    if (reason === 'BREAK_EVEN' && breakEvenApplied(position)) return false;
    if (improvedStop(position, next) === null) return false;
    const change = await this.execution.paperTransaction(async transaction => {
      const current = await db.Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current || current.mode !== 'PAPER' || !current.managedByBot || current.status !== 'OPEN_PROTECTED') return null;
      if (reason === 'BREAK_EVEN' && breakEvenApplied(current)) return null;
      const price = improvedStop(current, next);
      if (price === null) return null;
      const previousStop = n(current.currentStop) || n(current.stopPrice);
      const at = new Date().toISOString(), values = {
        currentStop: price,
        plannedRiskUsd: Math.max(0, (n(current.entryPrice)-price)*(current.side==='LONG'?1:-1))*n(current.remainingQuantity),
        exitState: { ...current.exitState,
          ...(reason === 'BREAK_EVEN' ? { breakEven: { applied: true, stopPrice: price, at } } : {}),
          stopUpdates: [...(current.exitState?.stopUpdates || []), { price, reason, at }],
        },
      };
      await current.update(values, { transaction });
      await db.Order.update({ stopPrice: price }, { where: { positionId: current.id, kind: 'SL', status: 'ACTIVE' }, transaction });
      return { values, previousStop };
    });
    if (!change) return false;
    position.set(change.values);
    await this.events.add(
      "STOP_UPDATED",
      `${position.symbol}: stop PAPER actualizado por ${reason}.`,
      "INFO",
      { positionId: position.id, symbol: position.symbol, mode: 'PAPER', reason, previousStop: change.previousStop, price: change.values.currentStop },
    );
    return true;
  }
  trailingPrice(position, rules, high, low, r, currentFeatures = null) {
    const atr = n(
        currentFeatures?.['15m']?.atr || position.thesis?.opportunity?.featuresSnapshot?.["15m"]?.atr ||
          position.thesis?.opportunity?.features?.["15m"]?.atr,
      ),
      long = position.side === "LONG",
      mode = rules.trailingMode || "ATR";
    if (mode === "SWING") {
      // A swing at entry is not a live trailing reference. If fresh structure
      // is unavailable, keep the confirmed stop instead of inventing a level.
      if (!currentFeatures?.['15m']) return n(position.currentStop);
      const buffer = atr * 0.25,
        level = long
          ? n(
              currentFeatures['15m'].recentLow,
            ) - buffer
          : n(
              currentFeatures['15m'].recentHigh,
            ) + buffer;
      return level;
    }
    if (mode === "R_BASED") {
      const unit = Math.abs(n(position.entryPrice) - n(position.stopPrice)),
        locked = Math.max(0, Math.floor(r) - 1);
      return long
        ? n(position.entryPrice) + unit * locked
        : n(position.entryPrice) - unit * locked;
    }
    return long
      ? high - atr * n(rules.trailingAtr || 2)
      : low + atr * n(rules.trailingAtr || 2);
  }
  async flush(position) {
    const point = this.checkpoints.get(position.id);
    if (!point) return;
    const save = async (latest, options) => {
      if (!latest || !latest.managedByBot || latest.status !== 'OPEN_PROTECTED') return;
      const values = {...point.values,exitState:{...latest.exitState,...point.observation,...(point.excursion?{excursion:point.excursion}:{})}};
      if (Object.keys(point.values).some(key => n(latest[key]) !== n(point.values[key])) || JSON.stringify(latest.exitState) !== JSON.stringify(values.exitState)) await latest.update(values, options);
      position.set(values);
    };
    if (position.mode === 'PAPER') {
      await this.execution.paperTransaction(async transaction => {
        const latest = await db.Position.findByPk(position.id, { transaction, lock: transaction.LOCK.UPDATE });
        await save(latest, { transaction });
      });
    } else await save(await db.Position.findByPk(position.id));
    point.at = Date.now();
  }
  async flushAll() {
    if (require('../config').databaseLeaseReady === false) return;
    for (const id of this.checkpoints.keys()) {
      const position = await db.Position.findByPk(id);
      if (position && position.managedByBot && position.status === 'OPEN_PROTECTED') await this.flush(position);
      else this.checkpoints.delete(id);
    }
  }
  async observePartial(position,price,now){
    const point=this.checkpoints.get(position.id);if(!point?.excursion||!position.partialTaken)return;
    point.excursion=require('./trade-analytics').observeExcursion(point.excursion,{price:Number(price),entry:Number(position.entryPrice),stop:Number(position.stopPrice),openedAt:new Date(position.openedAt).getTime(),at:now,partial:true,target:Number(position.targetPrice)});
    await this.flush(position);
  }
  runnerReady(position,rules){
    if(position.policySnapshot?.strategyEngineVersion!=='3.1'||rules.exitMode!=='PARTIAL_RUNNER')return true;
    return position.partialTaken===true&&(Number(position.currentStop)-Number(position.entryPrice))*(position.side==='LONG'?1:-1)>=0;
  }
  async onPrice(symbol, price, now = Date.now(), currentFeatures = null, executionContext = null) {
    if (this.busy.has(symbol)) return;
    this.busy.add(symbol);
    try {
      const positions = await db.Position.findAll({
        where: { mode: (await db.Configuration.findOne({ where: { singletonKey: 1 }, attributes: ["mode"] })).mode, symbol, status: "OPEN_PROTECTED", managedByBot: true },
      });
      for (let position of positions) {
        if (await this.recoveryGate(position, n(price), now)) continue;
        position = await this.applyFunding(position, price, now);
        if (!position || position.status !== 'OPEN_PROTECTED') continue;
        const cached = this.checkpoints.get(position.id);
        if (cached) position.set(cached.values);
        const entry = n(position.entryPrice),
          unit = Math.abs(entry - n(position.stopPrice)),
          long = position.side === "LONG",
          favorable = (n(price) - entry) * (long ? 1 : -1),
          adverse = -favorable,
          r = unit > 0 ? favorable / unit : 0,
          high = Math.max(n(position.highestPrice), n(price)),
          low =
            n(position.lowestPrice) > 0
              ? Math.min(n(position.lowestPrice), n(price))
              : n(price);
        const values = {
          highestPrice: high,
          lowestPrice: low,
          mfe: Math.max(
            n(position.mfe),
            Math.max(0, favorable) * n(position.quantity),
          ),
          mae: Math.max(
            n(position.mae),
            Math.max(0, adverse) * n(position.quantity),
          ),
        };
        position.set(values);
        const excursion=position.policySnapshot?.strategyEngineVersion==='3.1'?require('./trade-analytics').observeExcursion(cached?.excursion||position.exitState?.excursion,{price:n(price),entry,stop:n(position.stopPrice),openedAt:new Date(position.openedAt).getTime(),at:now,partial:position.partialTaken,target:n(position.targetPrice)}):null;
        this.checkpoints.set(position.id, { values, excursion, observation: { lastObservedPrice: n(price), lastObservedAt: new Date(now).toISOString() }, at: cached?.at || now });
        if (!cached || now - cached.at >= 30000) await this.flush(position);
        const rules =
            position.policySnapshot?.strategyPolicies?.[position.strategy] ||
            position.policySnapshot?.exitRules?.[position.strategy] ||
            {},
          stop = n(position.currentStop) || n(position.stopPrice),
          target = n(position.targetPrice);
        if (position.mode === "PAPER") {
          if (long ? n(price) <= stop : n(price) >= stop) {
            await this.flush(position);
            await this.execution.closePaper(position, price, stopCloseReason(position), 1, executionContext);
            await this.onClosed(position, new Date());
            continue;
          }
          if (long ? n(price) >= target : n(price) <= target) {
            await this.flush(position);
            await this.execution.closePaper(position, price, "TAKE_PROFIT", 1, executionContext);
            await this.onClosed(position, new Date());
            continue;
          }
          if (
            rules.partialAtR &&
            r >= n(rules.partialAtR) &&
            !position.partialTaken
          ) {
            await this.flush(position);
            await this.execution.closePaper(
              position,
              price,
              "PARTIAL_TAKE_PROFIT",
              n(rules.partialFraction || 0.5),
              executionContext,
            );
            position = await db.Position.findByPk(position.id);
            await this.observePartial(position, price, now);
          }
          if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR) && !breakEvenApplied(position)) {
            const buffer =
                ((entry * n(position.policySnapshot?.paperFeePct)) / 100) * 2,
              next = long ? entry + buffer : entry - buffer;
            await this.updatePaperStop(position, next, "BREAK_EVEN");
          }
          if (rules.trailingAtR && r >= n(rules.trailingAtR) && this.runnerReady(position,rules)) {
            const next = this.trailingPrice(position, rules, high, low, r, currentFeatures);
            if (Number.isFinite(next))
              await this.updatePaperStop(
                position,
                next,
                `${rules.trailingMode || "ATR"}_TRAILING`,
              );
          }
          if (
            rules.timeStopHours &&
            now - new Date(position.openedAt).getTime() >
              n(rules.timeStopHours) * 3600000 &&
            r < 0.25
          ) {
            await this.flush(position);
            await this.execution.closePaper(position, price, "TIME_STOP", 1, executionContext);
            await this.onClosed(position, new Date());
          }
        } else {
          // Binance owns hard SL/TP. Advanced exits modify only positions created
          // by V3 and every action is confirmed through ExecutionService REST.
          if (
            rules.partialAtR &&
            r >= n(rules.partialAtR) &&
            !position.partialTaken
          ) {
            await this.flush(position);
            await this.execution.closeLiveFraction(
              position,
              n(rules.partialFraction || 0.5),
              "PARTIAL_TAKE_PROFIT",
            );
            position = await db.Position.findByPk(position.id);
            await this.observePartial(position, price, now);
            continue;
          }
          if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR) && !breakEvenApplied(position)) {
            const buffer = require('./live-fees').breakEvenBuffer(position);
            if (buffer === null) throw Object.assign(Error('No se puede estimar el buffer de comisiones LIVE.'),{code:'LIVE_FEE_ESTIMATE_INVALID'});
            const next = long ? entry + buffer : entry - buffer;
            if (long ? next > stop : next < stop)
              await this.execution.replaceLiveStop(position, next, 'BREAK_EVEN');
            if(position.policySnapshot?.strategyEngineVersion==='3.1')position=await db.Position.findByPk(position.id);
          }
          if (rules.trailingAtR && r >= n(rules.trailingAtR) && this.runnerReady(position,rules)) {
            const next = this.trailingPrice(position, rules, high, low, r, currentFeatures);
            const confirmedStop = position.policySnapshot?.strategyEngineVersion === '3.1' ? n(position.currentStop) : stop;
            if (long ? next > confirmedStop : next < confirmedStop)
              await this.execution.replaceLiveStop(position, next, `${rules.trailingMode || 'ATR'}_TRAILING`);
          }
          if (
            rules.timeStopHours &&
            now - new Date(position.openedAt).getTime() >
              n(rules.timeStopHours) * 3600000 &&
            r < 0.25
          )
            await this.execution.closeLive(position, "TIME_STOP");
        }
      }
    } finally {
      this.busy.delete(symbol);
    }
  }
}
module.exports = ExitManager;
module.exports.stopCloseReason = stopCloseReason;
