const db = require("../models");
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
  }
  async applyFunding(position, price, now) {
    const state = position.fundingState || {},
      next = n(state.nextFundingTime),
      rate = n(state.rate),
      intervalHours = Math.max(1, n(state.intervalHours || position.thesis?.opportunity?.fundingIntervalHours || 8));
    if (
      position.mode !== "PAPER" ||
      !next ||
      next > now ||
      state.lastAppliedTime === next
    )
      return position;
    const payment =
        n(position.remainingQuantity) *
        n(price) *
        rate *
        (position.side === "LONG" ? -1 : 1),
      bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
    await this.execution.paperTransaction(async (transaction) => {
      await position.update(
        {
          funding: n(position.funding) + payment,
          netPnl: n(position.netPnl) + payment,
          fundingState: {
            ...state,
            lastAppliedTime: next,
            intervalHours,
            nextFundingTime: next + intervalHours * 3600000,
          },
        },
        { transaction },
      );
      await bot.update(
        { paperBalance: n(bot.paperBalance) + payment },
        { transaction },
      );
    });
    await this.events.add(
      "PAPER_FUNDING",
      `${position.symbol}: funding simulado ${payment.toFixed(4)}.`,
      Math.abs(payment) > 0 ? "INFO" : "DEBUG",
      { positionId: position.id },
    );
    return db.Position.findByPk(position.id);
  }
  async updatePaperStop(position, next, reason) {
    const stop = n(position.currentStop) || n(position.stopPrice),
      better = position.side === "LONG" ? next > stop : next < stop;
    if (!better) return false;
    const updates = [
      ...((position.exitState || {}).stopUpdates || []),
      { price: next, reason, at: new Date().toISOString() },
    ];
    await position.update({
      currentStop: next,
      plannedRiskUsd: Math.max(0, (n(position.entryPrice)-next)*(position.side==='LONG'?1:-1))*n(position.remainingQuantity),
      exitState: { ...(position.exitState || {}), stopUpdates: updates },
    });
    await db.Order.update(
      { stopPrice: next },
      { where: { positionId: position.id, kind: "SL", status: "ACTIVE" } },
    );
    await this.events.add(
      "STOP_UPDATED",
      `${position.symbol}: stop PAPER actualizado por ${reason}.`,
      "INFO",
      { positionId: position.id },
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
    await position.update(point.values);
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
  async onPrice(symbol, price, now = Date.now(), currentFeatures = null) {
    if (this.busy.has(symbol)) return;
    this.busy.add(symbol);
    try {
      const positions = await db.Position.findAll({
        where: { mode: (await db.Configuration.findOne({ where: { singletonKey: 1 }, attributes: ["mode"] })).mode, symbol, status: "OPEN_PROTECTED", managedByBot: true },
      });
      for (let position of positions) {
        position = await this.applyFunding(position, price, now);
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
        this.checkpoints.set(position.id, { values, at: cached?.at || now });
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
            await this.execution.closePaper(position, price, stopCloseReason(position));
            await this.onClosed(position, new Date());
            continue;
          }
          if (long ? n(price) >= target : n(price) <= target) {
            await this.flush(position);
            await this.execution.closePaper(position, price, "TAKE_PROFIT");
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
            );
            position = await db.Position.findByPk(position.id);
          }
          if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR)) {
            const buffer =
                ((entry * n(position.policySnapshot?.paperFeePct)) / 100) * 2,
              next = long ? entry + buffer : entry - buffer;
            await this.updatePaperStop(position, next, "BREAK_EVEN");
          }
          if (rules.trailingAtR && r >= n(rules.trailingAtR)) {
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
            await this.execution.closePaper(position, price, "TIME_STOP");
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
            continue;
          }
          if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR)) {
            const buffer = entry * n(position.policySnapshot?.paperFeePct) / 100 * 2;
            const next = long ? entry + buffer : entry - buffer;
            if (long ? next > stop : next < stop)
              await this.execution.replaceLiveStop(position, next, 'BREAK_EVEN');
          }
          if (rules.trailingAtR && r >= n(rules.trailingAtR)) {
            const next = this.trailingPrice(position, rules, high, low, r, currentFeatures);
            if (long ? next > stop : next < stop)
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
