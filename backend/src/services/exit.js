const db = require("../models");
const n = (value) => Number(value || 0);
class ExitManager {
  constructor(execution, events, onClosed = () => {}) {
    Object.assign(this, { execution, events, onClosed });
    this.busy = new Set();
  }
  async applyFunding(position, price, now) {
    const state = position.fundingState || {},
      next = n(state.nextFundingTime),
      rate = n(state.rate);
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
            nextFundingTime: next + 8 * 3600000,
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
  trailingPrice(position, rules, high, low, r) {
    const atr = n(
        position.thesis?.opportunity?.featuresSnapshot?.["15m"]?.atr ||
          position.thesis?.opportunity?.features?.["15m"]?.atr,
      ),
      long = position.side === "LONG",
      mode = rules.trailingMode || "ATR";
    if (mode === "SWING") {
      const buffer = atr * 0.25,
        level = long
          ? n(
              position.thesis?.opportunity?.featuresSnapshot?.["15m"]
                ?.recentLow,
            ) - buffer
          : n(
              position.thesis?.opportunity?.featuresSnapshot?.["15m"]
                ?.recentHigh,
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
  async onPrice(symbol, price, now = Date.now()) {
    if (this.busy.has(symbol)) return;
    this.busy.add(symbol);
    try {
      const positions = await db.Position.findAll({
        where: { symbol, status: "OPEN_PROTECTED", managedByBot: true },
      });
      for (let position of positions) {
        position = await this.applyFunding(position, price, now);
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
        await position.update({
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
        });
        const rules =
            position.policySnapshot?.strategyPolicies?.[position.strategy] ||
            position.policySnapshot?.exitRules?.[position.strategy] ||
            {},
          stop = n(position.currentStop) || n(position.stopPrice),
          target = n(position.targetPrice);
        if (position.mode === "PAPER") {
          if (long ? n(price) <= stop : n(price) >= stop) {
            await this.execution.closePaper(position, price, "STOP_LOSS");
            await this.onClosed(position, new Date());
            continue;
          }
          if (long ? n(price) >= target : n(price) <= target) {
            await this.execution.closePaper(position, price, "TAKE_PROFIT");
            await this.onClosed(position, new Date());
            continue;
          }
          if (
            rules.partialAtR &&
            r >= n(rules.partialAtR) &&
            !position.partialTaken
          ) {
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
            const next = this.trailingPrice(position, rules, high, low, r);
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
            await this.execution.closeLiveFraction(
              position,
              n(rules.partialFraction || 0.5),
              "PARTIAL_TAKE_PROFIT",
            );
            continue;
          }
          if (rules.breakEvenAtR && r >= n(rules.breakEvenAtR)) {
            const next = long ? entry : entry;
            if (long ? next > stop : next < stop)
              await this.execution.replaceLiveStop(position, next);
          }
          if (rules.trailingAtR && r >= n(rules.trailingAtR)) {
            const next = this.trailingPrice(position, rules, high, low, r);
            if (long ? next > stop : next < stop)
              await this.execution.replaceLiveStop(position, next);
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
