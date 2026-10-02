const { randomUUID, createHash } = require("node:crypto");
const { d, str } = require("./decimal");
const { fault } = require("./policy");
const identity = (value) => createHash("sha256").update(value).digest("hex");
const plain = (row) => (row?.toJSON ? row.toJSON() : row);
class FxStore {
  constructor(db) {
    this.db = db;
  }
  async get(name, id, transaction) {
    return this.db["Fx" + name].findByPk(id, {
      transaction,
      ...(transaction ? { lock: transaction.LOCK.UPDATE } : {}),
    });
  }
  async rows(name, where = {}, extra = {}) {
    return this.db["Fx" + name].findAll({
      where,
      order: [["createdAt", "DESC"]],
      limit: 50,
      ...extra,
    });
  }
  async create(name, values, transaction) {
    return this.db["Fx" + name].create(values, { transaction });
  }
  async patch(name, id, values, transaction) {
    const row = await this.get(name, id, transaction);
    if (!row) throw fault("FX_RECORD_NOT_FOUND");
    return row.update(values, { transaction });
  }
  transaction(fn) {
    return this.db.sequelize.transaction(fn);
  }
  async allFills(orderIds) {
    if (!orderIds.length) return [];
    const result = [];
    for (let offset = 0; offset < 100000; offset += 1000) {
      const rows = await this.rows(
        "Fill",
        { orderId: orderIds },
        {
          limit: 1000,
          offset,
          order: [
            ["createdAt", "ASC"],
            ["id", "ASC"],
          ],
        },
      );
      result.push(...rows);
      if (rows.length < 1000) return result;
    }
    throw fault("FX_FILL_EVIDENCE_TOO_LARGE");
  }
  async statistics(mode, now = Date.now()) {
    const { QueryTypes } = require("sequelize"),
      day = new Date(now);
    day.setUTCHours(0, 0, 0, 0);
    const [row] = await this.db.sequelize.query(
      `SELECT COUNT(*) AS closedCycles,
      COALESCE(SUM(kind='ARBITRAGE' AND status='COMPLETED'),0) AS completedArbitrages,
      COALESCE(SUM(kind='ARBITRAGE' AND status='COMPLETED' AND completedAt >= :day),0) AS arbitragesToday,
      COALESCE(SUM(CASE WHEN kind='ARBITRAGE' THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(actual,'$.netPnlUSDT')) AS DECIMAL(36,12)) ELSE 0 END),0) AS netPnlUSDT,
      COALESCE(SUM(CASE WHEN completedAt >= :day THEN CAST(JSON_UNQUOTE(JSON_EXTRACT(actual,'$.netPnlUSDT')) AS DECIMAL(36,12)) ELSE 0 END),0) AS dailyCapitalResultUSDT
      FROM FxCycles WHERE mode=:mode AND completedAt IS NOT NULL`,
      { replacements: { mode, day }, type: QueryTypes.SELECT },
    );
    return row;
  }
  async inventory(mode, asset, t) {
    const key = mode + ":" + asset;
    let row = await this.get("Inventory", key, t);
    if (!row) {
      await this.create(
        "Inventory",
        { key, mode, asset, owned: 0, reserved: 0, dust: 0 },
        t,
      );
      row = await this.get("Inventory", key, t);
    }
    return row;
  }
  async ledger(
    mode,
    asset,
    owned,
    reserved,
    { id = randomUUID(), type, cycleId, orderId, evidence = {} } = {},
    t,
  ) {
    const duplicate = await this.get("LedgerEvent", id, t);
    if (duplicate) return duplicate;
    const row = await this.inventory(mode, asset, t),
      next = d(row.owned).add(owned),
      held = d(row.reserved).add(reserved);
    if (next.lt(0) || held.lt(0) || held.gt(next))
      throw fault("FX_OWNERSHIP_VIOLATION");
    await row.update(
      { owned: str(next), reserved: str(held) },
      { transaction: t },
    );
    return this.create(
      "LedgerEvent",
      {
        id,
        mode,
        asset,
        cycleId,
        orderId,
        type,
        deltaOwned: str(owned),
        deltaReserved: str(reserved),
        ownedAfter: str(next),
        reservedAfter: str(held),
        evidence,
      },
      t,
    );
  }
  async fund(
    mode,
    capital,
    baseline = {},
    funding = { asset: "USDT", amount: capital },
  ) {
    return this.transaction(async (t) => {
      const state = await this.get("EngineState", mode, t);
      if (state.bootstrapState !== "UNFUNDED") return state;
      await this.ledger(
        mode,
        funding.asset,
        funding.amount,
        0,
        {
          id: identity(mode + ":allocation:" + state.createdAt),
          type: "CAPITAL_AUTHORIZED",
          evidence: {
            capitalUSDT: capital,
            asset: funding.asset,
            amount: funding.amount,
          },
        },
        t,
      );
      return state.update(
        {
          authorizedCapital: str(capital),
          bootstrapState: "PREPARING",
          accountBaseline: baseline,
        },
        { transaction: t },
      );
    });
  }
  async reserveCycle(values) {
    return this.transaction(async (t) => {
      const prior = await this.db.FxCycle.findOne({
        where: { requestKey: values.requestKey },
        transaction: t,
        lock: t.LOCK.UPDATE,
      });
      if (prior) return prior;
      const row = await this.inventory(values.mode, values.startAsset, t);
      if (d(row.owned).sub(row.reserved).lt(values.startAmount))
        throw fault("FX_INSUFFICIENT_OWNED");
      await this.ledger(
        values.mode,
        values.startAsset,
        0,
        values.startAmount,
        {
          id: identity(values.id + ":reserve"),
          type: "RESERVATION",
          cycleId: values.id,
        },
        t,
      );
      return this.create(
        "Cycle",
        {
          ...values,
          holdings: { [values.startAsset]: str(values.startAmount) },
          status: "PLANNED",
          nextLeg: 0,
          startedAt: new Date(),
        },
        t,
      );
    });
  }
  async applyOrder(order, leg, result, feeValuations) {
    return this.transaction(async (t) => {
      const current = await this.get("Order", order.id, t);
      if (current.accounted) return this.get("Cycle", current.cycleId, t);
      const cycle = await this.get("Cycle", order.cycleId, t),
        holdings = { ...cycle.holdings };
      const symbol = order.intent.symbol,
        buy = order.intent.side === "BUY",
        base = d(result.executedQty),
        quote = d(result.cummulativeQuoteQty),
        input = buy ? quote : base,
        output = buy ? base : quote;
      const fills = result.fills || [],
        totalQty = fills.reduce((s, f) => s.add(f.qty), d(0)),
        totalQuote = fills.reduce((s, f) => s.add(d(f.qty).mul(f.price)), d(0));
      if (!totalQty.eq(base) || !totalQuote.sub(quote).abs().lte("0.00000002"))
        throw fault("FX_FILL_EVIDENCE_INCOMPLETE");
      const deltas = { [leg.fromAsset]: input.neg(), [leg.toAsset]: output };
      for (let i = 0; i < fills.length; i++) {
        const f = fills[i],
          value = feeValuations[i];
        if (!value || value.rate == null)
          throw fault("FX_FEE_VALUATION_PENDING");
        deltas[f.commissionAsset] = d(deltas[f.commissionAsset] || 0).sub(
          f.commission,
        );
        await this.create(
          "Fill",
          {
            id: identity(order.id + ":" + f.tradeId),
            mode: cycle.mode,
            orderId: order.id,
            symbol,
            exchangeTradeId: String(f.tradeId),
            price: f.price,
            quantity: f.qty,
            quoteQuantity: str(d(f.price).mul(f.qty)),
            commission: f.commission,
            commissionAsset: f.commissionAsset,
            commissionUSDT: str(d(f.commission).mul(value.rate)),
            valuation: value,
            executedAt: new Date(f.time || result.transactTime || Date.now()),
          },
          t,
        );
      }
      for (const asset of Object.keys(deltas).sort()) {
        const delta = d(deltas[asset]);
        if (
          delta.lt(0) &&
          d(holdings[asset] || 0)
            .add(delta)
            .lt(0)
        )
          throw fault("FX_EXTERNAL_FEE_OR_BALANCE");
        holdings[asset] = str(d(holdings[asset] || 0).add(delta));
        await this.ledger(
          cycle.mode,
          asset,
          delta,
          delta,
          {
            id: identity(order.id + ":settle:" + asset),
            type: "ORDER_SETTLEMENT",
            cycleId: cycle.id,
            orderId: order.id,
            evidence: { fills: fills.length },
          },
          t,
        );
      }
      const compactResult = { ...result, fillCount: fills.length };
      delete compactResult.fills;
      await current.update(
        {
          status: result.status,
          result: compactResult,
          accounted: true,
          exchangeOrderId: String(result.orderId),
        },
        { transaction: t },
      );
      const netOutput = d(output).sub(
        fills
          .filter((f) => f.commissionAsset === leg.toAsset)
          .reduce((s, f) => s.add(f.commission), d(0)),
      );
      await this.patch(
        "Leg",
        leg.id,
        {
          status: base.gt(0) ? "FILLED" : "NO_FILL",
          outputAmount: str(netOutput),
          evidence: {
            ...leg.evidence,
            spent: str(input),
            netOutput: str(netOutput),
            actualFeeUSDT: str(
              feeValuations.reduce(
                (s, v, i) => s.add(d(fills[i].commission).mul(v.rate)),
                d(0),
              ),
            ),
            partial: !base.eq(order.intent.quantity),
          },
        },
        t,
      );
      return cycle.update(
        {
          holdings,
          nextLeg: leg.recovery ? cycle.nextLeg : leg.sequence + 1,
          status: `LEG_${leg.sequence + 1}_FILLED`,
        },
        { transaction: t },
      );
    });
  }
  async finish(cycle, status, actual) {
    return this.transaction(async (t) => {
      const current = await this.get("Cycle", cycle.id, t);
      if (current.completedAt) return current;
      for (const asset of Object.keys(current.holdings).sort())
        if (d(current.holdings[asset]).gt(0))
          await this.ledger(
            current.mode,
            asset,
            0,
            d(current.holdings[asset]).neg(),
            {
              id: identity(cycle.id + ":release:" + asset),
              type: "RESERVATION_RELEASE",
              cycleId: cycle.id,
            },
            t,
          );
      return current.update(
        {
          status,
          actual,
          finalAsset: actual.finalAsset,
          finalAmount: actual.finalAmount,
          completedAt: new Date(),
          durationMs: Date.now() - new Date(current.startedAt).getTime(),
        },
        { transaction: t },
      );
    });
  }
  async incident(
    mode,
    code,
    evidence = {},
    cycleId = null,
    severity = "CRITICAL",
  ) {
    const existing = await this.db.FxIncident.findOne({
      where: { mode, code, status: "OPEN", cycleId },
    });
    return (
      existing ||
      this.create("Incident", {
        id: randomUUID(),
        mode,
        code,
        severity,
        status: "OPEN",
        cycleId,
        evidence,
      })
    );
  }
}
module.exports = { FxStore, plain, identity };
