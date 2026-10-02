const { randomUUID } = require("node:crypto");
const { d, str } = require("./decimal");
const { CORE, fault } = require("./policy");
const { identity, plain } = require("./store");
const math = require("./math");
const TERMINAL = new Set([
  "FILLED",
  "EXPIRED",
  "CANCELED",
  "REJECTED",
  "EXPIRED_IN_MATCH",
]);
const CLOSED = new Set(["COMPLETED", "RECOVERED", "FAILED_SAFE"]);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
class FxExecutor {
  constructor(
    store,
    adapter,
    market,
    {
      guard = async () => {},
      notify = async () => {},
      now = Date.now,
      sleep = wait,
    } = {},
  ) {
    Object.assign(this, { store, adapter, market, guard, notify, now, sleep });
    this.busy = false;
  }
  async execute({
    mode,
    route,
    input,
    kind = "ARBITRAGE",
    expected = {},
    policy,
    valuation,
    requestKey,
    opportunityId,
  }) {
    if (this.busy) throw fault("FX_EXECUTION_BUSY");
    this.busy = true;
    try {
      await this.guard(mode, policy, { kind, route, input, preflight: true });
      const cycle = await this.store.reserveCycle({
        id: randomUUID(),
        mode,
        route,
        kind,
        expected,
        policy,
        valuation,
        startAsset: route.assets[0],
        startAmount: str(input),
        requestKey,
        opportunityId,
      });
      if (CLOSED.has(cycle.status)) return cycle;
      return await this.run(cycle);
    } finally {
      this.busy = false;
    }
  }
  async run(cycle) {
    try {
      const { policy: p, route } = cycle;
      let input = cycle.nextLeg ? null : cycle.startAmount;
      if (cycle.nextLeg) {
        const prior = (
          await this.store.rows(
            "Leg",
            { cycleId: cycle.id, recovery: false },
            { limit: 10 },
          )
        ).find((l) => l.sequence === cycle.nextLeg - 1);
        input = prior?.outputAmount;
        if (input == null) throw fault("FX_RESTART_LEG_EVIDENCE_MISSING");
      }
      for (let i = cycle.nextLeg; i < route.legs.length; i++) {
        const edge = route.legs[i];
        if (cycle.kind === "ARBITRAGE" && i === 0) {
          const current = math.evaluate(
            route,
            cycle.startAmount,
            this.market.graph,
            this.market.views(),
            p,
            this.fees(modeOf(cycle), p),
            this.now(),
            cycle.mode,
          );
          if (
            !current.eligible ||
            Number(current.expectedNetPnl) *
              (cycle.valuation[cycle.startAsset] || 0) <
              p.minimumExpectedProfit
          )
            throw fault("FX_FINAL_PREFLIGHT_EDGE");
        }
        if (
          cycle.kind === "ARBITRAGE" &&
          i > 0 &&
          !this.tailSafe(cycle, i, input)
        )
          throw fault("FX_EDGE_LOST_AFTER_FILL");
        const result = await this.leg(cycle, edge, input, i, false);
        cycle = await this.store.get("Cycle", cycle.id);
        input = result.outputAmount;
        if (d(input).lte(0)) throw fault("FX_LEG_NO_FILL");
      }
      return await this.finish(cycle, "COMPLETED");
    } catch (error) {
      cycle = await this.store.get("Cycle", cycle.id);
      const orders = await this.store.rows(
        "Order",
        { cycleId: cycle.id },
        { limit: 30 },
      );
      if (orders.some((o) => !o.accounted && o.status !== "REJECTED")) {
        await cycle.update({
          status: "RECOVERY_REQUIRED",
          recovery: {
            ...cycle.recovery,
            reason: error.code || error.original?.code || "FX_EXECUTION_ERROR",
            uncertainOrder: true,
          },
        });
        await this.store.incident(
          cycle.mode,
          "FX_ORDER_UNCERTAIN",
          {
            code: error.code || error.original?.code || "FX_EXECUTION_ERROR",
            name: error.name,
          },
          cycle.id,
        );
        return cycle;
      }
      if (cycle.nextLeg === 0)
        return this.finish(cycle, "FAILED_SAFE", { reason: error.code });
      await cycle.update({
        status: "RECOVERY_REQUIRED",
        recovery: {
          ...cycle.recovery,
          reason: error.code || "FX_EXECUTION_ERROR",
        },
      });
      await this.store.incident(
        cycle.mode,
        "FX_CYCLE_INTERRUPTED",
        { reason: error.code },
        cycle.id,
        "WARNING",
      );
      return this.recover(cycle);
    }
  }
  fees(mode, p) {
    return mode === "PAPER"
      ? Object.fromEntries(
          [...this.market.graph.symbols.keys()].map((s) => [
            s,
            { BUY: p.paperFeeBps / 10000, SELL: p.paperFeeBps / 10000 },
          ]),
        )
      : this.feeCache || {};
  }
  tailSafe(cycle, at, input) {
    try {
      let value = d(input);
      for (const e of cycle.route.legs.slice(at)) {
        const leg = math.planLeg(
          e,
          value,
          this.market.graph.symbols.get(e.symbol),
          this.market.views().get(e.symbol),
          cycle.policy,
          this.fees(cycle.mode, cycle.policy)[e.symbol]?.[e.side],
          { now: this.now() },
        );
        if (!leg.full) return false;
        value = d(leg.output);
      }
      // Complete only while the current protected tail can still return at least the principal spent.
      return value
        .add(cycle.holdings[cycle.startAsset] || 0)
        .gte(cycle.startAmount);
    } catch {
      return false;
    }
  }
  async leg(cycle, edge, input, sequence, recovery) {
    const p = cycle.policy,
      id = identity(
        cycle.id + ":" + (recovery ? "recovery:" : "leg:") + sequence,
      ),
      orderId = identity(id + ":order");
    let leg = await this.store.get("Leg", id),
      order = await this.store.get("Order", orderId);
    if (order) {
      if (!order.accounted) {
        await this.reconcile(order, leg, cycle);
      }
      order = await this.store.get("Order", orderId);
      if (!order.accounted) throw fault("FX_ORDER_UNCERTAIN");
      return this.store.get("Leg", id);
    }
    if (
      (await this.store.rows("Order", { cycleId: cycle.id }, { limit: 30 }))
        .length >= 24
    )
      throw fault("FX_RECOVERY_ATTEMPT_LIMIT");
    const symbol = this.market.graph.symbols.get(edge.symbol);
    if (!symbol) throw fault("FX_SYMBOL_UNAVAILABLE");
    await this.market.ensureFresh?.([edge.symbol]);
    let plan = math.planLeg(
      edge,
      input,
      symbol,
      this.market.views().get(edge.symbol),
      p,
      this.fees(cycle.mode, p)[edge.symbol]?.[edge.side],
      { now: this.now() },
    );
    if (Number(plan.slippageBps) > p.maxSlippageBps)
      throw fault("FX_SLIPPAGE_GUARD");
    if (d(cycle.holdings[edge.from] || 0).lt(plan.reservedAmount))
      throw fault("FX_INSUFFICIENT_CYCLE_OWNED");
    await this.guard(cycle.mode, p, {
      kind: cycle.kind,
      route: { legs: [edge] },
      input,
      cycle,
      recovery,
    });
    if (cycle.mode === "LIVE") {
      const reference = await this.adapter.averagePrice(edge.symbol),
        filterData = await this.filters(edge.symbol),
        balances = this.balances || {};
      if (
        symbol.permissionSets?.some(
          (set) =>
            !set.some((permission) => this.permissions?.includes(permission)),
        )
      )
        throw fault("FX_SYMBOL_PERMISSION");
      if (
        symbol.allowedSelfTradePreventionModes &&
        !symbol.allowedSelfTradePreventionModes.includes("EXPIRE_TAKER")
      )
        throw fault("FX_SELF_TRADE_PROTECTION_UNAVAILABLE");
      const errors = math.checkFilters(symbol, plan.price, plan.quantity, {
        reference: { ...reference, side: edge.side },
        balances,
        accountFilters: [
          ...(filterData.symbolFilters || []),
          ...(filterData.assetFilters || []),
        ],
      });
      if (errors.length) throw fault("FX_FILTER_REJECTED", errors.join(", "));
      // Data and ownership can change across private reads. Re-plan after them, then validate that exact intent.
      plan = math.planLeg(
        edge,
        input,
        symbol,
        this.market.views().get(edge.symbol),
        p,
        this.fees(cycle.mode, p)[edge.symbol]?.[edge.side],
        { now: this.now() },
      );
      const finalErrors = math.checkFilters(symbol, plan.price, plan.quantity, {
        reference: { ...reference, side: edge.side },
        balances,
        accountFilters: [
          ...(filterData.symbolFilters || []),
          ...(filterData.assetFilters || []),
        ],
      });
      if (finalErrors.length)
        throw fault("FX_FILTER_REJECTED", finalErrors.join(", "));
    }
    if (d(cycle.holdings[edge.from] || 0).lt(plan.reservedAmount))
      throw fault("FX_INSUFFICIENT_CYCLE_OWNED");
    if (!recovery && cycle.kind === "ARBITRAGE" && sequence === 0) {
      if (this.now() - new Date(cycle.startedAt).getTime() > p.maxCycleAgeMs)
        throw fault("FX_CYCLE_EXPIRED");
      const final = math.evaluate(
        cycle.route,
        cycle.startAmount,
        this.market.graph,
        this.market.views(),
        p,
        this.fees(cycle.mode, p),
        this.now(),
        cycle.mode,
      );
      if (
        !final.eligible ||
        Number(final.expectedNetPnl) * cycle.valuation[cycle.startAsset] <
          p.minimumExpectedProfit
      )
        throw fault("FX_FINAL_PREFLIGHT_EDGE");
    }
    const recoveryRates = recovery
      ? math.rates(this.market.graph, this.market.views(), p, this.now())
      : null;
    if (
      recovery &&
      (recoveryRates[edge.from] == null || recoveryRates[edge.to] == null)
    )
      throw fault("FX_RECOVERY_UNVALUED");
    const intent = {
      symbol: edge.symbol,
      side: edge.side,
      type: "LIMIT",
      timeInForce: "IOC",
      quantity: plan.quantity,
      price: plan.price,
      newClientOrderId: "fx_" + identity(id).slice(0, 28),
    };
    await this.store.transaction(async (t) => {
      leg = await this.store.create(
        "Leg",
        {
          id,
          mode: cycle.mode,
          cycleId: cycle.id,
          sequence,
          recovery,
          status: "PLANNED",
          symbol: edge.symbol,
          fromAsset: edge.from,
          toAsset: edge.to,
          inputAmount: str(input),
          evidence: {
            ...(recovery
              ? {
                  recoveryValuation: {
                    from: recoveryRates[edge.from],
                    to: recoveryRates[edge.to],
                    at: this.now(),
                  },
                }
              : {}),
            plan: {
              price: plan.price,
              quantity: plan.quantity,
              bookId: plan.bookId,
              bookAt: plan.bookAt,
              referenceTop:
                edge.side === "BUY"
                  ? this.market.views().get(edge.symbol).asks[0][0]
                  : this.market.views().get(edge.symbol).bids[0][0],
              expectedOutput: plan.output,
            },
          },
        },
        t,
      );
      order = await this.store.create(
        "Order",
        {
          id: orderId,
          mode: cycle.mode,
          cycleId: cycle.id,
          legId: id,
          clientOrderId: intent.newClientOrderId,
          status: "INTENT",
          intent,
        },
        t,
      );
    });
    await cycle.update({
      status: recovery ? "RECOVERING" : `LEG_${sequence + 1}_SUBMITTED`,
    });
    await order.update({ status: "SUBMITTING" });
    if (cycle.mode === "PAPER") await this.paper(order, leg, cycle);
    else {
      // This is the only POST. A persisted ambiguous intent is always queried, never replayed.
      try {
        const response = await this.adapter.submit(intent);
        await order.update({
          exchangeOrderId: String(response.orderId),
          status: response.status,
          result: response,
        });
        await this.resolve(order, leg, cycle, response);
      } catch (error) {
        if (
          error.unknownResult === false &&
          error.httpStatus >= 400 &&
          error.httpStatus < 500 &&
          error.binanceCode !== -2010
        ) {
          await order.update({
            status: "REJECTED",
            result: { binanceCode: error.binanceCode },
          });
          throw fault("FX_ORDER_REJECTED");
        }
        await order.update({
          status: "UNKNOWN",
          result: { ...order.result, code: error.binanceCode || error.code },
        });
        await this.reconcile(order, leg, cycle);
      }
    }
    const settled = await this.store.get("Order", order.id);
    if (!settled.accounted) throw fault("FX_ORDER_UNCERTAIN");
    return this.store.get("Leg", leg.id);
  }
  async filters(symbol) {
    this.filterCache ||= new Map();
    let entry = this.filterCache.get(symbol);
    if (!entry || this.now() - entry.at > 60000) {
      entry = {
        value: await this.adapter.accountFilters(symbol),
        at: this.now(),
      };
      this.filterCache.set(symbol, entry);
    }
    return entry.value;
  }
  async paper(order, leg, cycle) {
    await this.sleep(cycle.policy.paperLatencyMs);
    await this.market.ensureFresh?.([leg.symbol]);
    const book = this.market.views().get(leg.symbol);
    if (!math.fresh(book, cycle.policy, this.now())) {
      await order.update({
        status: "REJECTED",
        result: { reason: "FX_BOOK_STALE" },
      });
      throw fault("FX_BOOK_STALE");
    }
    const edge = {
      from: leg.fromAsset,
      to: leg.toAsset,
      symbol: leg.symbol,
      side: order.intent.side,
    };
    const result = math.simulateQuantity(
      edge,
      order.intent.quantity,
      order.intent.price,
      book,
      cycle.policy.paperFeeBps / 10000,
      cycle.policy.paperAdverseSlippageBps,
    );
    const response = {
      symbol: leg.symbol,
      clientOrderId: order.clientOrderId,
      orderId: "paper_" + identity(order.id).slice(0, 28),
      status: result.full ? "FILLED" : "EXPIRED",
      executedQty: result.filledQuantity,
      cummulativeQuoteQty: result.quoteQuantity,
      transactTime: this.now(),
      fills: result.fills.map((f, i) => ({
        ...f,
        qty: f.quantity,
        tradeId: "paper_" + identity(order.id + ":" + i).slice(0, 28),
      })),
    };
    await order.update({ status: response.status, result: response });
    await this.settle(order, leg, cycle, response);
  }
  async resolve(order, leg, cycle, response) {
    this.orderIdentity(order, response);
    await order.update({ exchangeOrderId: String(response.orderId) });
    let remote = response,
      attempts = 0;
    const deadline = this.now() + cycle.policy.maxLegExecutionMs;
    while (
      !TERMINAL.has(remote.status) &&
      this.now() < deadline &&
      attempts++ < 10
    ) {
      await this.sleep(250);
      remote = await this.adapter.order(leg.symbol, order.clientOrderId);
    }
    if (!TERMINAL.has(remote.status)) {
      const cancelClientOrderId = order.clientOrderId + "_c";
      await order.update({ result: { ...order.result, cancelClientOrderId } });
      await this.adapter.cancel(
        leg.symbol,
        order.clientOrderId,
        cancelClientOrderId,
      );
      remote = await this.adapter.orderById(leg.symbol, remote.orderId);
      if (!TERMINAL.has(remote.status)) throw fault("FX_ORDER_UNCERTAIN");
    }
    this.orderIdentity(order, remote);
    const trades = d(remote.executedQty || 0).gt(0)
      ? await this.adapter.trades(leg.symbol, remote.orderId)
      : [];
    if (
      trades.some(
        (t) =>
          t.symbol !== leg.symbol ||
          String(t.orderId) !== String(remote.orderId),
      )
    )
      throw fault("FX_FILL_IDENTITY_MISMATCH");
    remote = {
      ...remote,
      fills: trades.map((t) => ({
        price: t.price,
        qty: t.qty,
        commission: t.commission,
        commissionAsset: t.commissionAsset,
        tradeId: t.id,
        time: t.time,
      })),
    };
    await this.settle(order, leg, cycle, remote);
  }
  async reconcile(order, leg, cycle) {
    if (order.accounted) return;
    if (cycle.mode !== "LIVE") {
      if (order.result?.executedQty != null)
        return this.settle(order, leg, cycle, order.result);
      if (["INTENT", "SUBMITTING"].includes(order.status)) {
        // No simulated result was persisted; there can be no exchange order.
        await order.update({ status: "REJECTED", result: { reason: "PROCESS_RESTART_BEFORE_SIMULATION" } });
        await leg.update({ status: "NO_FILL", outputAmount: "0" });
        return;
      }
      throw fault("FX_PAPER_INTENT_UNRESOLVED");
    }
    let remote;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        remote = order.exchangeOrderId
          ? await this.adapter.orderById(leg.symbol, order.exchangeOrderId)
          : await this.adapter.order(leg.symbol, order.clientOrderId);
        break;
      } catch (error) {
        if (error.binanceCode !== -2013) throw error;
        await this.sleep(250);
      }
    }
    if (!remote) {
      await order.update({ status: "UNKNOWN" });
      throw fault("FX_ORDER_NOT_FOUND_UNCERTAIN");
    }
    return this.resolve(order, leg, cycle, remote);
  }
  async settle(order, leg, cycle, remote) {
    this.orderIdentity(order, remote);
    const currentRates = math.rates(
      this.market.graph,
      this.market.views(),
      cycle.policy,
      this.now(),
    );
    const valuations = (remote.fills || []).map((f) => ({
      rate: d(f.commission).isZero() ? 0 : cycle.mode === "PAPER"
        ? cycle.valuation[f.commissionAsset] ?? currentRates[f.commissionAsset]
        : currentRates[f.commissionAsset],
      at: this.now(),
      source: cycle.mode === "PAPER" ? "PAPER_CYCLE_START_EXECUTABLE_RATES" : "SPOT_EXECUTABLE_BID_ASK",
    }));
    await this.store.applyOrder(order, leg, remote, valuations);
  }
  orderIdentity(order, remote) {
    if (
      remote.symbol !== order.intent.symbol ||
      ![order.clientOrderId, order.result?.cancelClientOrderId].includes(
        remote.clientOrderId,
      ) ||
      (order.exchangeOrderId &&
        String(remote.orderId) !== String(order.exchangeOrderId))
    )
      throw fault("FX_ORDER_IDENTITY_MISMATCH");
    if (
      !d(remote.executedQty || 0).isFinite() ||
      d(remote.executedQty || 0).lt(0) ||
      d(remote.executedQty || 0).gt(order.intent.quantity) ||
      !d(remote.cummulativeQuoteQty || 0).isFinite() ||
      d(remote.cummulativeQuoteQty || 0).lt(0)
    )
      throw fault("FX_FILL_EVIDENCE_INVALID");
    for (const fill of remote.fills || [])
      if (
        fill.qty == null ||
        fill.price == null ||
        fill.commission == null ||
        !d(fill.qty).isFinite() ||
        !d(fill.price).isFinite() ||
        !d(fill.commission).isFinite() ||
        !/^[A-Z0-9]{2,16}$/.test(fill.commissionAsset || "") ||
        d(fill.qty).lte(0) ||
        d(fill.price).lte(0) ||
        d(fill.commission).lt(0) ||
        (order.intent.side === "BUY" && d(fill.price).gt(order.intent.price)) ||
        (order.intent.side === "SELL" && d(fill.price).lt(order.intent.price))
      )
        throw fault("FX_FILL_EVIDENCE_INVALID");
  }
  async recover(cycle) {
    await cycle.update({ status: "RECOVERING" });
    let recoveryCost = await this.recoveryCost(cycle);
    const existing = await this.store.rows(
      "Leg",
      { cycleId: cycle.id, recovery: true },
      { limit: 30 },
    );
    let seq = Math.max(99, ...existing.map((l) => l.sequence)) + 1;
    try {
      for (const [asset, amount] of Object.entries(cycle.holdings)) {
        if (d(amount).lte(0) || asset === cycle.startAsset) continue;
        const rates = math.rates(
          this.market.graph,
          this.market.views(),
          cycle.policy,
          this.now(),
        );
        if (rates[asset] == null) throw fault("FX_RECOVERY_UNVALUED");
        if (d(amount).mul(rates[asset]).gt(cycle.policy.maxRecoveryNotional))
          throw fault("FX_RECOVERY_NOTIONAL_GUARD");
        const targets = CORE.includes(cycle.startAsset)
            ? [cycle.startAsset]
            : CORE,
          choices = [];
        for (const target of targets)
          for (const path of this.market.graph.paths(asset, target, 2)) {
            try {
              let quantity = d(amount);
              for (const edge of path) {
                const leg = math.planLeg(
                  edge,
                  quantity,
                  this.market.graph.symbols.get(edge.symbol),
                  this.market.views().get(edge.symbol),
                  cycle.policy,
                  this.fees(cycle.mode, cycle.policy)[edge.symbol]?.[edge.side],
                  { now: this.now() },
                );
                if (!leg.full) throw fault("FX_DEPTH_INSUFFICIENT");
                quantity = d(leg.output);
              }
              choices.push({
                path,
                target,
                output: quantity,
                value: quantity.mul(rates[target] || 0),
              });
            } catch {}
          }
        choices.sort((a, b) => b.value.cmp(a.value));
        const best = choices[0];
        if (!best) {
          if (this.isDust(asset, amount, cycle.policy)) {
            await this.markDust(cycle, asset, amount);
            continue;
          }
          throw fault("FX_RECOVERY_ROUTE_UNAVAILABLE");
        }
        const cost = d(amount).mul(rates[asset]).sub(best.value),
          costBps = cost.div(d(amount).mul(rates[asset])).mul(10000);
        if (costBps.gt(cycle.policy.maxRecoveryCostBps))
          throw fault("FX_RECOVERY_COST_GUARD");
        let input = amount;
        for (const edge of best.path) {
          const result = await this.leg(cycle, edge, input, seq++, true);
          input = result.outputAmount;
          cycle = await this.store.get("Cycle", cycle.id);
          if (d(input).lte(0)) throw fault("FX_RECOVERY_NO_FILL");
        }
        recoveryCost = await this.recoveryCost(cycle);
        await cycle.update({
          recovery: { ...cycle.recovery, costUSDT: str(recoveryCost) },
        });
      }
      for (const [asset, amount] of Object.entries(cycle.holdings))
        if (
          !CORE.includes(asset) &&
          d(amount).gt(0) &&
          !this.isDust(asset, amount, cycle.policy)
        )
          throw fault("FX_RESIDUAL_EXPOSURE");
      const completed = await this.finish(cycle, "RECOVERED");
      await this.notify("RECOVERY", completed);
      return completed;
    } catch (error) {
      await cycle.update({
        status: "RECOVERY_REQUIRED",
        recovery: {
          ...cycle.recovery,
          blockedBy: error.code || "FX_RECOVERY_ERROR",
          costUSDT: str(recoveryCost),
        },
      });
      await this.store.incident(
        cycle.mode,
        error.code || "FX_RECOVERY_ERROR",
        {},
        cycle.id,
      );
      return cycle;
    }
  }
  isDust(asset, amount, p) {
    const edges = (this.market.graph.edges.get(asset) || []).filter((e) =>
      CORE.includes(e.to),
    );
    return (
      edges.length > 0 &&
      edges.every((edge) => {
        if (!math.fresh(this.market.views().get(edge.symbol), p, this.now()))
          return false;
        try {
          math.planLeg(
            edge,
            amount,
            this.market.graph.symbols.get(edge.symbol),
            this.market.views().get(edge.symbol),
            p,
            0,
            { now: this.now() },
          );
          return false;
        } catch (error) {
          return error.code === "FX_FILTER_REJECTED";
        }
      })
    );
  }
  async markDust(cycle, asset, amount) {
    await this.store.transaction(async (t) => {
      const id = identity(cycle.id + ":dust:" + asset);
      if (await this.store.get("LedgerEvent", id, t)) return;
      const row = await this.store.inventory(cycle.mode, asset, t);
      await row.update(
        { dust: str(d(row.dust).add(amount)) },
        { transaction: t },
      );
      await this.store.create(
        "LedgerEvent",
        {
          id,
          mode: cycle.mode,
          cycleId: cycle.id,
          asset,
          type: "DUST_CLASSIFIED",
          ownedAfter: row.owned,
          reservedAfter: row.reserved,
          evidence: { amount: str(amount) },
        },
        t,
      );
    });
  }
  async recoveryCost(cycle, legs, orders) {
    legs ||= await this.store.rows(
      "Leg",
      { cycleId: cycle.id, recovery: true },
      { limit: 30 },
    );
    orders ||= await this.store.rows(
      "Order",
      { cycleId: cycle.id },
      { limit: 30 },
    );
    const ids = new Set(legs.filter((l) => l.recovery).map((l) => l.id)),
      fills = await this.store.allFills(
        orders.filter((o) => ids.has(o.legId)).map((o) => o.id),
      );
    return legs
      .filter((l) => l.recovery)
      .reduce((sum, leg) => {
        const order = orders.find((o) => o.legId === leg.id);
        if (!order?.accounted) return sum;
        const native = fills.filter((f) => f.orderId === order.id),
          fees = native.reduce((s, f) => s.add(f.commissionUSDT), d(0)),
          inputFee = native
            .filter((f) => f.commissionAsset === leg.fromAsset)
            .reduce((s, f) => s.add(f.commission), d(0)),
          rates = leg.evidence.recoveryValuation || {
            from: cycle.valuation[leg.fromAsset],
            to: cycle.valuation[leg.toAsset],
          };
        if (rates.from == null || rates.to == null)
          throw fault("FX_RECOVERY_COST_EVIDENCE_MISSING");
        return sum.add(
          d(leg.evidence.spent || 0)
            .add(inputFee)
            .mul(rates.from)
            .sub(d(leg.outputAmount).mul(rates.to))
            .sub(fees),
        );
      }, d(0));
  }
  async finish(cycle, status, extra = {}) {
    const orders = await this.store.rows(
      "Order",
      { cycleId: cycle.id },
      { limit: 30 },
    );
    if (orders.some((o) => !o.accounted && o.status !== "REJECTED"))
      throw fault("FX_ORDER_UNCERTAIN");
    cycle = await this.store.get("Cycle", cycle.id);
    if (cycle.completedAt) return cycle;
    const coreValue = Object.entries(cycle.holdings).reduce(
      (s, [asset, amount]) =>
        CORE.includes(asset)
          ? s.add(d(amount).mul(cycle.valuation[asset] || 0))
          : s,
      d(0),
    );
    const fees = (await this.store.allFills(orders.map((o) => o.id))).reduce(
      (s, f) => s.add(f.commissionUSDT),
      d(0),
    );
    const net = coreValue.sub(
      d(cycle.startAmount).mul(cycle.valuation[cycle.startAsset]),
    );
    const allLegs = await this.store.rows(
      "Leg",
      { cycleId: cycle.id },
      { limit: 30 },
    );
    let slippage = d(0);
    for (const leg of allLegs) {
      const order = orders.find((o) => o.legId === leg.id);
      if (!order?.accounted) continue;
      const qty = d(order.result.executedQty || 0),
        quote = d(order.result.cummulativeQuoteQty || 0),
        top = leg.evidence.plan.referenceTop;
      if (!top) continue;
      const cost =
        order.intent.side === "BUY"
          ? quote.sub(qty.mul(top))
          : qty.mul(top).sub(quote);
      slippage = slippage.add(
        cost.mul(
          cycle.valuation[
            order.intent.side === "BUY" ? leg.fromAsset : leg.toAsset
          ] || 0,
        ),
      );
    }
    const recovery = await this.recoveryCost(cycle, allLegs, orders),
      actual = {
        ...extra,
        finalAsset: cycle.route.assets.at(-1),
        finalAmount: cycle.holdings[cycle.route.assets.at(-1)] || "0",
        netPnlUSDT: str(net),
        grossPnlUSDT: str(net.add(fees).add(recovery)),
        feesUSDT: str(fees),
        slippageUSDT: str(slippage),
        recoveryCostUSDT: str(recovery),
        netPnl: str(net.div(cycle.valuation[cycle.startAsset])),
        netEdgeBps: d(cycle.startAmount).gt(0)
          ? net
              .div(d(cycle.startAmount).mul(cycle.valuation[cycle.startAsset]))
              .mul(10000)
              .toNumber()
          : 0,
        residuals: cycle.holdings,
        valuation: cycle.valuation,
        valuationMethod:
          "FIXED_AT_START_EXECUTABLE_RATES_NONCORE_DUST_EXCLUDED",
        realized: cycle.kind === "ARBITRAGE",
      };
    for (const [asset, amount] of Object.entries(cycle.holdings))
      if (!CORE.includes(asset) && d(amount).gt(0)) {
        if (!this.isDust(asset, amount, cycle.policy)) {
          await cycle.update({ status: "RECOVERY_REQUIRED" });
          return this.recover(cycle);
        }
        await this.markDust(cycle, asset, amount);
      }
    return this.store.finish(cycle, status, actual);
  }
  async restart(mode, { recover = true } = {}) {
    if (this.busy) throw fault("FX_EXECUTION_BUSY");
    this.busy = true;
    try {
      const cycles = await this.store.rows(
        "Cycle",
        { mode, completedAt: null },
        { limit: 1000 },
      );
      for (let cycle of cycles.filter((c) => !CLOSED.has(c.status))) {
        for (const order of await this.store.rows(
          "Order",
          { cycleId: cycle.id },
          { limit: 30 },
        ))
          if (!order.accounted && order.status !== "REJECTED") {
            const leg = await this.store.get("Leg", order.legId);
            try {
              await this.reconcile(order, leg, cycle);
            } catch (error) {
              await this.store.incident(
                mode,
                error.code || "FX_ORDER_UNCERTAIN",
                {},
                cycle.id,
              );
            }
          }
        cycle = await this.store.get("Cycle", cycle.id);
        const orders = await this.store.rows(
          "Order",
          { cycleId: cycle.id },
          { limit: 30 },
        );
        if (orders.some((o) => !o.accounted && o.status !== "REJECTED")) {
          await cycle.update({ status: "RECOVERY_REQUIRED" });
          continue;
        }
        if (!recover) {
          await cycle.update({ status: "RECOVERY_REQUIRED" });
          continue;
        }
        // Recovery only on restart. Never start new arbitrage or repeat allocation.
        if (cycle.nextLeg === 0)
          await this.finish(cycle, "FAILED_SAFE", {
            reason: "PROCESS_RESTART_BEFORE_FILL",
          });
        else if (cycle.nextLeg >= cycle.route.legs.length)
          await this.finish(cycle, "COMPLETED");
        else await this.recover(cycle);
      }
    } finally {
      this.busy = false;
    }
  }
}
const modeOf = (cycle) => cycle.mode;
module.exports = { FxExecutor, TERMINAL, CLOSED };
