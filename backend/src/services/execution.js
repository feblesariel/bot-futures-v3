const db = require("../models");
const { quantize } = require("./binance");
const active = [
  "PENDING_ENTRY",
  "OPEN_UNPROTECTED",
  "OPEN_PROTECTED",
  "CLOSING",
];
const n = (value) => Number(value || 0);
class ExecutionService {
  constructor(binance, events, telegram, portfolio = null) {
    Object.assign(this, { binance, events, telegram, portfolio });
    this.lock = false;
    this.closing = new Set();
    this.paperAccountingQueue = Promise.resolve();
  }
  paperTransaction(work) {
    const turn = this.paperAccountingQueue.then(
      () => db.sequelize.transaction(work),
      () => db.sequelize.transaction(work),
    );
    this.paperAccountingQueue = turn.catch(() => {});
    return turn;
  }
  async exclusive(fn) {
    if (this.lock)
      throw Object.assign(Error("Existe una ejecución en curso."), {
        code: "EXECUTION_LOCKED",
        status: 409,
      });
    this.lock = true;
    try {
      return await fn();
    } finally {
      this.lock = false;
    }
  }
  async order(position, kind, params, unique = "") {
    const clientOrderId =
        `BOTV3_${position.id}_${kind}${unique ? `_${unique}` : ""}`.slice(
          0,
          36,
        ),
      algo = kind.startsWith("SL") || kind.startsWith("TP");
    let [local, created] = await db.Order.findOrCreate({
      where: { clientOrderId },
      defaults: {
        positionId: position.id,
        mode: "LIVE",
        symbol: position.symbol,
        kind,
        status: "SUBMITTING",
        side: params.side,
        quantity: params.quantity || position.quantity,
        stopPrice: params.stopPrice,
        workingType: params.workingType,
      },
    });
    let remote = await this.binance.orderByClientId(
      position.symbol,
      clientOrderId,
      algo,
    );
    if (!remote && !created)
      throw Object.assign(
        Error(
          "Orden de estado incierto. Reconciliación requerida; no se reenvía.",
        ),
        { code: "ORDER_UNCERTAIN" },
      );
    if (!remote)
      remote = await this.binance.submit(
        { ...params, symbol: position.symbol, newClientOrderId: clientOrderId },
        position,
        kind.startsWith("SL")
          ? "SL"
          : kind.startsWith("TP")
            ? "TP"
            : kind.startsWith("CLOSE") || kind.startsWith("PARTIAL")
              ? "CLOSE"
              : "ENTRY",
      );
    remote = await this.binance.poll(
      position.symbol,
      remote.orderId,
      clientOrderId,
      algo,
    );
    await local.update({
      exchangeOrderId: remote.orderId,
      status: remote.status,
      filledQuantity: remote.executedQty,
      averagePrice: remote.avgPrice,
    });
    return { remote, local };
  }
  paperFill(op, policy) {
    const spread = n(op.spreadPct) / 100,
      adaptive = Math.min(
        n(policy.paperAdaptiveSlippageMaxPct || 0.12) / 100,
        spread * 0.35 +
          (n(op.liquidity) < 5e7 ? 0.0003 : 0) +
          Math.min(0.0005, n(op.volatility) / 10000),
      ),
      slip = n(policy.paperSlippagePct) / 100 + adaptive,
      entry =
        n(op.entryReference) * (op.direction === "LONG" ? 1 + slip : 1 - slip);
    return { entry, slippagePct: slip * 100 };
  }
  async open(op, plan, policy, mode, exchange, riskContext = {}) {
    return this.exclusive(async () => {
      if (
        await db.Position.count({
          where: { mode, symbol: op.symbol, status: active },
        })
      )
        throw Object.assign(Error("Ya existe una posición en este símbolo."), {
          code: "REJECTED_EXPOSURE",
        });
      let paperFill = null;
      if (mode === "PAPER") {
        paperFill = this.paperFill(op, policy);
        const risk = this.portfolio?.validatePostFill({
          ...riskContext,
          op,
          fillPrice: paperFill.entry,
          entryCommission: paperFill.entry * n(plan.quantity) * n(policy.paperFeePct) / 100,
          quantity: plan.quantity,
          leverage: plan.leverage,
          policy,
          exchange,
        });
        if (risk && !risk.accepted)
          throw Object.assign(
            Error(
              `Fill PAPER rechazado por límites: ${risk.violations.join(", ")}.`,
            ),
            { code: "REJECTED_POST_FILL_RISK", risk },
          );
        paperFill.risk = risk;
      }
      const position = await db.Position.create({
        mode,
        paperGeneration: mode === 'PAPER' ? n((await db.Configuration.findOne({ where: { singletonKey: 1 } })).paperGeneration) : 0,
        symbol: op.symbol,
        settlementAsset: op.settlementAsset || policy.settlementAsset || "USDT",
        side: op.direction,
        strategy: op.strategy,
        status: "PENDING_ENTRY",
        entryPrice: op.entryReference,
        expectedEntryPrice: op.entryReference,
        quantity: plan.quantity,
        remainingQuantity: plan.quantity,
        notional: plan.notional,
        margin: plan.margin,
        leverage: plan.leverage,
        stopPrice: op.stopPrice,
        currentStop: op.stopPrice,
        targetPrice: op.targetCandidates[0],
        plannedRiskUsd: plan.riskUsd,
        initialRiskUsd: plan.riskUsd,
        openedAt: new Date(),
        thesis: { opportunity: op, allocation: plan },
        policySnapshot: policy,
        versionSnapshot: {
          app: "3.3.0",
          strategy: "2.0",
          risk: "2.1",
          scoring: "2.1",
          exit: "2.1",
          regime: "1.1",
        },
        exitState: { partialTaken: false, stopUpdates: [] },
        fundingState: {
          lastAppliedTime: null,
          nextFundingTime: op.nextFundingTime,
          rate: op.funding,
          intervalHours: op.fundingIntervalHours || 8,
          intervalSource: op.fundingIntervalSource || 'ESTIMATED_8H',
        },
        exchangeSnapshot: mode === 'PAPER' ? { filters: exchange.filters || [], tick: exchange.tick, step: exchange.step } : {},
      });
      try {
        if (mode === "PAPER")
          await this.openPaper(position, op, plan, policy, paperFill);
        else await this.openLive(position, op, plan, exchange, riskContext);
        await this.events.add(
          "POSITION_OPENED",
          `${mode} ${op.symbol} ${op.direction} · ${op.strategy}`,
          "INFO",
          { positionId: position.id },
        );
        void this.telegram
          .send(
            `${mode} ${op.symbol} ${op.direction} abierta. Riesgo ${n(position.plannedRiskUsd).toFixed(2)}; protección ${mode === "PAPER" ? "simulada" : "confirmada en Binance"}.`,
          )
          .catch(() => {});
        return position;
      } catch (error) {
        if (mode === "LIVE") {
          const entry = await this.binance
            .orderByClientId(position.symbol, `BOTV3_${position.id}_ENTRY`)
            .catch(() => null);
          if (
            position.status === "OPEN_UNPROTECTED" ||
            entry?.status === "FILLED"
          )
            try {
              await this.flattenUnprotected(position);
            } catch (closeError) {
              await this.events
                .add(
                  "UNPROTECTED_CLOSE_FAILED",
                  `${position.symbol}: ${closeError.message}`,
                  "CRITICAL",
                )
                .catch(() => {});
            }
        }
        await position.update({
          status: mode === "LIVE" ? "RECONCILING" : "ERROR",
        });
        throw error;
      }
    });
  }
  async openPaper(position, op, plan, policy, fill) {
    const entry = n(fill.entry),
      qty = n(plan.quantity),
      fee = (entry * qty * n(policy.paperFeePct)) / 100,
      risk = Math.abs(entry - n(op.stopPrice)) * qty,
      bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
    await this.paperTransaction(async (transaction) => {
      await position.update(
        {
          entryPrice: entry,
          actualSlippagePct: fill.slippagePct,
          notional: entry * qty,
          margin: (entry * qty) / n(plan.leverage),
          plannedRiskUsd: risk,
          initialRiskUsd: risk,
          entryFee: fee,
          fees: fee,
          netPnl: -fee,
          highestPrice: entry,
          lowestPrice: entry,
          status: "OPEN_PROTECTED",
          thesis: { ...position.thesis, postFillRisk: fill.risk },
        },
        { transaction },
      );
      await bot.update(
        { paperBalance: n(bot.paperBalance) - fee },
        { transaction },
      );
      let entryOrder;
      for (const [kind, price, status] of [
        ["ENTRY", entry, "FILLED"],
        ["SL", op.stopPrice, "ACTIVE"],
        ["TP", op.targetCandidates[0], "ACTIVE"],
      ]) {
        const order = await db.Order.create(
          {
            positionId: position.id,
            mode: "PAPER",
            symbol: position.symbol,
            kind,
            clientOrderId: `BOTV3_${position.id}_${kind}`,
            status,
            side: op.direction,
            quantity: qty,
            filledQuantity: kind === "ENTRY" ? qty : 0,
            averagePrice: kind === "ENTRY" ? entry : null,
            stopPrice: kind === "ENTRY" ? null : price,
            workingType: "CONTRACT_PRICE",
          },
          { transaction },
        );
        if (kind === "ENTRY") entryOrder = order;
      }
      await db.Fill.create(
        {
          positionId: position.id,
          orderId: entryOrder.id,
          mode: "PAPER",
          symbol: position.symbol,
          side: op.direction,
          quantity: qty,
          price: entry,
          commission: fee,
          commissionAsset: position.settlementAsset || "USDT",
          expectedPrice: op.entryReference,
          slippagePct: fill.slippagePct,
          executedAt: new Date(),
        },
        { transaction },
      );
    });
  }
  async openLive(position, op, plan, exchange, riskContext) {
    await this.binance.assertTrading(position);
    const remoteBefore = (await this.binance.positions()).filter(p => Math.abs(n(p.positionAmt)) > 0);
    if (remoteBefore.some(p => p.symbol === position.symbol)) throw Object.assign(Error('Binance tiene una posición previa en el contrato; la entrada se cancela.'), { code: 'REJECTED_EXTERNAL_POSITION_CONFLICT' });
    const asset = (await this.binance.account()).assets?.find(a => a.asset === position.settlementAsset);
    if (!asset || n(asset.availableBalance) < n(plan.margin)) throw Object.assign(Error('El margen disponible real cambió antes de la orden.'), { code: 'INSUFFICIENT_CAPITAL' });
    const preOrder = this.portfolio.validatePostFill({ ...riskContext, opportunity: op, fillPrice: op.entryReference, quantity: plan.quantity, leverage: plan.leverage, policy: position.policySnapshot, exchange });
    if (!preOrder.accepted) throw Object.assign(Error(`Validación final previa a la orden: ${preOrder.violations.join(', ')}.`), { code: 'REJECTED_PRE_ORDER_RISK', risk: preOrder });
    const mode = await this.binance.positionMode();
    if (mode.dualSidePosition === true || mode.dualSidePosition === "true")
      throw Error(
        "LIVE autónomo requiere ONE-WAY; HEDGE permanece sólo lectura.",
      );
    await this.binance.configure(
      position.symbol,
      {
        marginMode: position.policySnapshot.marginMode || "ISOLATED",
        leverage: plan.leverage,
      },
      position,
    );
    await this.binance.validate(
      position.symbol,
      plan.quantity,
      op.entryReference,
    );
    const long = op.direction === "LONG",
      entry = (
        await this.order(position, "ENTRY", {
          type: "MARKET",
          side: long ? "BUY" : "SELL",
          quantity: String(plan.quantity),
        })
      ).remote;
    if (
      entry.status !== "FILLED" ||
      n(entry.avgPrice) <= 0 ||
      n(entry.executedQty) <= 0
    )
      throw Error("Entrada LIVE no confirmada por REST.");
    const actual = n(entry.avgPrice),
      qty = n(entry.executedQty),
      tick =
        (exchange.filters || []).find((x) => x.filterType === "PRICE_FILTER")
          ?.tickSize || ".01",
      stop = quantize(op.stopPrice, tick, "round"),
      target = quantize(op.targetCandidates[0], tick, "round"),
      checked = this.portfolio?.validatePostFill({
        ...riskContext,
        op: { ...op, stopPrice: stop },
        fillPrice: actual,
        quantity: qty,
        leverage: plan.leverage,
        policy: position.policySnapshot,
        exchange,
      });
    await position.update({
      entryPrice: actual,
      actualSlippagePct:
        (actual / n(op.entryReference) - 1) * (long ? 100 : -100),
      quantity: qty,
      remainingQuantity: qty,
      status: "OPEN_UNPROTECTED",
      thesis: { ...position.thesis, postFillRisk: checked },
    });
    if (checked && !checked.accepted) {
      await this.flattenUnprotected(position);
      throw Object.assign(
        Error(`Fill LIVE fuera de límites: ${checked.violations.join(", ")}.`),
        { code: "REJECTED_POST_FILL_RISK", risk: checked },
      );
    }
    const risk = Math.abs(actual - n(stop)) * qty;
    await position.update({
      notional: actual * qty,
      margin: (actual * qty) / n(plan.leverage),
      plannedRiskUsd: risk,
      initialRiskUsd: risk,
      stopPrice: stop,
      currentStop: stop,
      targetPrice: target,
    });
    await this.order(position, "SL", {
      type: "STOP_MARKET",
      side: long ? "SELL" : "BUY",
      positionSide: "BOTH",
      closePosition: true,
      stopPrice: stop,
      workingType: "MARK_PRICE",
    });
    const stopRow = (await this.binance.positions()).find(row => row.symbol === position.symbol && Math.abs(n(row.positionAmt)) > 0);
    const confirmedStop = require('./live-orders').protectiveOrders(stopRow || {}, await this.binance.openOrders(position.symbol), position).stop;
    if (!confirmedStop || confirmedStop.clientOrderId !== `BOTV3_${position.id}_SL`) throw Error('Hard Stop no confirmado por REST; no se continúa a Take Profit.');
    await this.order(position, "TP", {
      type: "TAKE_PROFIT_MARKET",
      side: long ? "SELL" : "BUY",
      positionSide: "BOTH",
      closePosition: true,
      stopPrice: target,
      workingType: "MARK_PRICE",
    });
    const open = await this.binance.openOrders(position.symbol),
      protection = require('./live-orders').protectiveOrders(stopRow, open, position);
    if (
      protection.stop?.clientOrderId !== `BOTV3_${position.id}_SL` ||
      protection.target?.clientOrderId !== `BOTV3_${position.id}_TP`
    )
      throw Error("Posición LIVE sin SL/TP confirmados en Binance.");
    // Do not delay the hard stop for accounting. Once protected, confirm actual
    // entry commissions and recheck the net budget before OPEN_PROTECTED.
    const fills = (await this.binance.trades(position.symbol, new Date(position.openedAt).getTime() - 60000)).filter(fill => String(fill.orderId) === String(entry.orderId));
    if (Math.abs(fills.reduce((sum, fill) => sum + n(fill.qty), 0) - qty) > 1e-8) throw Object.assign(Error('Comisiones/fills de entrada pendientes de confirmar.'), { code: 'LIVE_ENTRY_ACCOUNTING_PENDING' });
    if (fills.some(fill => n(fill.commission) !== 0 && fill.commissionAsset !== position.settlementAsset)) throw Object.assign(Error('Comisión en otra moneda: requiere conversión confirmada.'), { code: 'COMMISSION_CONVERSION_REQUIRED' });
    const commission = fills.reduce((sum, fill) => sum + n(fill.commission), 0);
    const netChecked = this.portfolio.validatePostFill({ ...riskContext, op: { ...op, stopPrice: stop, entryReference: n(stopRow.markPrice) || op.entryReference }, fillPrice: actual, quantity: qty, leverage: plan.leverage, policy: position.policySnapshot, exchange, entryCommission: commission });
    await position.update({ entryFee: commission, fees: commission, netPnl: -commission, thesis: { ...position.thesis, postFillRisk: netChecked } });
    if (!netChecked.accepted) throw Object.assign(Error('Riesgo neto LIVE post-comisión fuera de límites.'), { code: 'REJECTED_POST_FILL_RISK', risk: netChecked });
    await position.update({ status: "OPEN_PROTECTED" });
  }
  async flattenUnprotected(position) {
    const remote = (await this.binance.positions()).find(
      (row) =>
        row.symbol === position.symbol && Math.abs(n(row.positionAmt)) > 0,
    );
    if (!remote) return;
    if (Math.abs(n(remote.positionAmt)) > n(position.remainingQuantity) + 1e-8 || (n(remote.positionAmt) > 0) !== (position.side === 'LONG')) throw Object.assign(Error('La posición Binance no coincide con la cantidad/lado propios. Requiere revisión manual; no se modifica exposición externa.'), { code: 'LIVE_OWNERSHIP_CONFLICT' });
    await this.events.add(
      "UNPROTECTED_AUTO_CLOSE",
      `${position.symbol}: cierre reduce-only por riesgo post-fill o protección incompleta.`,
      "CRITICAL",
    );
    const close = (
      await this.order(
        position,
        "CLOSE",
        {
          type: "MARKET",
          side: position.side === "LONG" ? "SELL" : "BUY",
          quantity: String(Math.abs(n(remote.positionAmt))),
          reduceOnly: true,
        },
        String(Date.now()),
      )
    ).remote;
    if (close.status !== "FILLED")
      throw Error("Cierre automático no confirmado por REST.");
  }
  async closePaper(position, price, reason = "MANUAL", fraction = 1) {
    if (this.closing.has(position.id)) return false;
    this.closing.add(position.id);
    try {
      const current = await db.Position.findByPk(position.id);
      if (current.status !== "OPEN_PROTECTED") return false;
      const remaining = n(current.remainingQuantity),
        qty = Math.min(
          remaining,
          remaining * Math.max(0, Math.min(1, fraction)),
        );
      if (qty <= 0) return false;
      const policy = current.policySnapshot || {},
        slip = n(policy.paperSlippagePct) / 100,
        fill = n(price) * (current.side === "LONG" ? 1 - slip : 1 + slip),
        fee = (fill * qty * n(policy.paperFeePct)) / 100,
        gross =
          (fill - n(current.entryPrice)) *
          qty *
          (current.side === "LONG" ? 1 : -1),
        final = remaining - qty < 1e-10,
        bot = await db.Configuration.findOne({ where: { singletonKey: 1 } });
      await this.paperTransaction(async (transaction) => {
        const nextNet = n(current.netPnl) + gross - fee,
          nextGross = n(current.grossPnl) + gross,
          nextFees = n(current.fees) + fee,
          nextQty = final ? 0 : remaining - qty,
          nextRisk = final
            ? 0
            : (n(current.plannedRiskUsd) * nextQty) / remaining,
          order = await db.Order.create(
            {
              positionId: current.id,
              mode: "PAPER",
              symbol: current.symbol,
              kind: final ? "CLOSE" : "PARTIAL",
              clientOrderId: `BOTV3_${current.id}_${final ? "CLOSE" : `PARTIAL_${Date.now()}`}`,
              status: "FILLED",
              side: current.side === "LONG" ? "SELL" : "BUY",
              quantity: qty,
              filledQuantity: qty,
              averagePrice: fill,
            },
            { transaction },
          );
        await current.update(
          {
            remainingQuantity: nextQty,
            plannedRiskUsd: nextRisk,
            margin: final ? 0 : n(current.margin)*nextQty/remaining,
            notional: final ? 0 : n(current.notional)*nextQty/remaining,
            grossPnl: nextGross,
            fees: nextFees,
            netPnl: nextNet,
            realizedR: nextNet / Math.max(1e-12, n(current.initialRiskUsd)),
            partialTaken: !final || current.partialTaken,
            exitPrice: final ? fill : current.exitPrice,
            status: final ? "CLOSED" : "OPEN_PROTECTED",
            closedAt: final ? new Date() : null,
            closeReason: final ? reason : null,
            exitState: {
              ...(current.exitState || {}),
              partialTaken: !final || current.partialTaken,
              lastExitReason: reason,
              lastExitAt: new Date().toISOString(),
            },
          },
          { transaction },
        );
        await bot.update(
          { paperBalance: n(bot.paperBalance) + gross - fee },
          { transaction },
        );
        await db.Fill.create(
          {
            positionId: current.id,
            orderId: order.id,
            mode: "PAPER",
            symbol: current.symbol,
            side: order.side,
            quantity: qty,
            price: fill,
            commission: fee,
            commissionAsset: current.settlementAsset || "USDT",
            realizedPnl: gross,
            expectedPrice: price,
            slippagePct: slip * 100,
            executedAt: new Date(),
          },
          { transaction },
        );
        if (final)
          await db.Order.update(
            { status: "CANCELED" },
            {
              where: { positionId: current.id, status: "ACTIVE" },
              transaction,
            },
          );
      });
      if (final) {
        await this.events.add(
          "POSITION_CLOSED",
          `${current.symbol} ${reason} · ${n(current.netPnl).toFixed(2)}`,
          "INFO",
          { positionId: current.id },
        );
        void this.telegram
          .send(
            `PAPER ${current.symbol} ${current.side} cerrada por ${reason}.`,
          )
          .catch(() => {});
      } else
        await this.events.add(
          "POSITION_PARTIAL",
          `${current.symbol}: salida parcial ${qty}.`,
          "INFO",
          { positionId: current.id },
        );
      return true;
    } finally {
      this.closing.delete(position.id);
    }
  }
  async replaceLiveStop(position, newStop, reason = 'PROTECTED_STOP') {
    return this.exclusive(async () => {
      const current = await db.Position.findByPk(position.id);
      if (!current?.managedByBot)
        throw Error("Posición importada: sólo lectura.");
      if (current.status !== 'OPEN_PROTECTED') return false;
      newStop = await this.binance.qPrice(current.symbol, newStop);
      const revision = Date.now().toString(36),
        long = current.side === "LONG";
      await this.order(
        current,
        "SL_REPLACE",
        {
          type: "STOP_MARKET",
          side: long ? "SELL" : "BUY",
          positionSide: "BOTH",
          closePosition: true,
          stopPrice: newStop,
          workingType: "MARK_PRICE",
        },
        revision,
      );
      const open = await this.binance.openOrders(current.symbol),
        replacement = open.find(
          (x) =>
            x.clientOrderId ===
            `BOTV3_${current.id}_SL_REPLACE_${revision}`.slice(0, 36),
        );
      if (!replacement)
        throw Error(
          "El stop reemplazante no fue confirmado; se conserva el anterior.",
        );
      const row = (await this.binance.positions()).find(p => p.symbol === current.symbol && Math.abs(n(p.positionAmt)) > 0);
      if (!require('./live-orders').protectiveOrders(row || {}, [replacement], current).stop) throw Error('El nuevo stop no cubre la posición. Se conserva la protección anterior.');
      for (const old of open.filter(
        (x) =>
          x.clientOrderId?.startsWith(`BOTV3_${current.id}_SL`) &&
          x.clientOrderId !== replacement.clientOrderId,
      ))
        await this.binance.cancel(old, current);
      await current.update({
        currentStop: newStop,
        plannedRiskUsd: Math.max(0, (n(current.entryPrice) - newStop) * (long ? 1 : -1)) * n(current.remainingQuantity),
        exitState: {
          ...(current.exitState || {}),
          stopUpdates: [
            ...((current.exitState || {}).stopUpdates || []),
            { price: newStop, reason, at: new Date().toISOString() },
          ],
        },
      });
      return true;
    });
  }
  async closeLiveFraction(position, fraction, reason = "PARTIAL") {
    return this.exclusive(async () => {
      const current = await db.Position.findByPk(position.id);
      if (!current?.managedByBot)
        throw Error("Posición importada: sólo lectura.");
      if (current.partialTaken || current.status !== 'OPEN_PROTECTED') return false;
      const qty = await this.binance.qQty(
        current.symbol,
        n(current.remainingQuantity) * fraction,
      );
      if (n(qty) <= 0) throw Error("Cantidad parcial inválida.");
      const result = (
        await this.order(
          current,
          "PARTIAL",
          {
            type: "MARKET",
            side: current.side === "LONG" ? "SELL" : "BUY",
            quantity: qty,
            reduceOnly: true,
          },
          Date.now().toString(36),
        )
      ).remote;
      if (result.status !== "FILLED")
        throw Error("Salida parcial LIVE no confirmada.");
      await current.update({
        status: "RECONCILING",
        partialTaken: true,
        remainingQuantity: Math.max(0, n(current.remainingQuantity) - n(result.executedQty)),
        exitState: { ...(current.exitState || {}), lastExitReason: reason },
      });
      return result;
    });
  }
  async closeLive(position, reason = "MANUAL") {
    return this.exclusive(async () => {
      if (!position.managedByBot)
        throw Error("Posición importada: sólo lectura.");
      await this.binance.assertTrading(position, "CLOSE");
      const remote = (await this.binance.positions()).find(
        (x) => x.symbol === position.symbol && Math.abs(n(x.positionAmt)) > 0,
      );
      if (!remote)
        throw Error(
          "Binance informa posición flat; reconcilie antes de cerrar.",
        );
      if (Math.abs(n(remote.positionAmt)) > n(position.remainingQuantity) + 1e-8 || (n(remote.positionAmt) > 0) !== (position.side === 'LONG')) throw Object.assign(Error('La exposición Binance cambió fuera de V3. No se cerrará una cantidad ajena.'), { code: 'LIVE_OWNERSHIP_CONFLICT' });
      const result = (
        await this.order(
          position,
          "CLOSE",
          {
            type: "MARKET",
            side: position.side === "LONG" ? "SELL" : "BUY",
            quantity: String(Math.abs(n(remote.positionAmt))),
            reduceOnly: true,
          },
          Date.now().toString(36),
        )
      ).remote;
      if (result.status !== "FILLED") throw Error("Cierre no confirmado.");
      const still = (await this.binance.positions()).some(
        (x) => x.symbol === position.symbol && Math.abs(n(x.positionAmt)) > 0,
      );
      if (still) throw Error("Binance sigue informando posición abierta.");
      for (const item of (
        await this.binance.openOrders(position.symbol)
      ).filter((x) => x.clientOrderId?.startsWith(`BOTV3_${position.id}_`)))
        await this.binance.cancel(item, position);
      await position.update({ status: "RECONCILING", closeReason: reason });
      return true;
    });
  }
}
module.exports = ExecutionService;
