module.exports = (sequelize, T) => {
  const json = () => ({ type: T.JSON, allowNull: false, defaultValue: {} }),
    amount = () => ({
      type: T.DECIMAL(36, 12),
      allowNull: false,
      defaultValue: 0,
    }),
    id = () => ({ type: T.STRING(64), primaryKey: true, allowNull: false }),
    mode = () => ({ type: T.STRING(8), allowNull: false });
  const define = (name, fields, indexes = []) =>
    sequelize.define(name, fields, { indexes });
  const FxConfiguration = define("FxConfiguration", {
    mode: { ...mode(), primaryKey: true },
    revision: { type: T.INTEGER, defaultValue: 0 },
    configured: { type: T.BOOLEAN, defaultValue: false },
    policy: json(),
  });
  const FxEngineState = define("FxEngineState", {
    mode: { ...mode(), primaryKey: true },
    selected: { type: T.BOOLEAN, defaultValue: false },
    state: { type: T.STRING(32), defaultValue: "STOPPED" },
    bootstrapState: { type: T.STRING(24), defaultValue: "UNFUNDED" },
    authorizedCapital: amount(),
    reason: T.STRING(128),
    accountBaseline: json(),
    startedAt: T.DATE,
  });
  const FxInventory = define(
    "FxInventory",
    {
      key: id(),
      mode: mode(),
      asset: { type: T.STRING(16), allowNull: false },
      owned: amount(),
      reserved: amount(),
      dust: amount(),
    },
    [{ unique: true, fields: ["mode", "asset"] }],
  );
  const FxOpportunity = define(
    "FxOpportunity",
    {
      id: id(),
      mode: mode(),
      routeKey: { type: T.STRING(255), allowNull: false },
      status: T.STRING(32),
      grossEdgeBps: T.DECIMAL(24, 8),
      netEdgeBps: T.DECIMAL(24, 8),
      size: amount(),
      expectedNetPnl: amount(),
      evidence: json(),
      lastMaterialAt: T.DATE,
      expiresAt: T.DATE,
      finalizedAt: T.DATE,
    },
    [
      { fields: ["mode", "status", "createdAt"] },
      { fields: ["mode", "routeKey", "status"] },
    ],
  );
  const FxCycle = define(
    "FxCycle",
    {
      id: id(),
      mode: mode(),
      kind: { type: T.STRING(24), allowNull: false },
      status: T.STRING(32),
      opportunityId: T.STRING(64),
      requestKey: { type: T.STRING(128), allowNull: false, unique: true },
      startAsset: T.STRING(16),
      startAmount: amount(),
      finalAsset: T.STRING(16),
      finalAmount: amount(),
      route: json(),
      policy: json(),
      expected: json(),
      actual: json(),
      holdings: json(),
      valuation: json(),
      recovery: json(),
      nextLeg: { type: T.INTEGER, defaultValue: 0 },
      startedAt: T.DATE,
      completedAt: T.DATE,
      durationMs: T.INTEGER,
    },
    [
      { fields: ["mode", "status", "createdAt"] },
      { fields: ["mode", "completedAt"] },
    ],
  );
  const FxLeg = define(
    "FxLeg",
    {
      id: id(),
      mode: mode(),
      cycleId: { type: T.STRING(64), allowNull: false },
      sequence: T.INTEGER,
      recovery: { type: T.BOOLEAN, defaultValue: false },
      status: T.STRING(32),
      symbol: T.STRING(32),
      fromAsset: T.STRING(16),
      toAsset: T.STRING(16),
      inputAmount: amount(),
      outputAmount: amount(),
      evidence: json(),
    },
    [{ unique: true, fields: ["cycleId", "sequence", "recovery"] }],
  );
  const FxOrder = define(
    "FxOrder",
    {
      id: id(),
      mode: mode(),
      venue: { type: T.STRING(24), defaultValue: "BINANCE_SPOT" },
      ownership: { type: T.STRING(16), defaultValue: "FX" },
      cycleId: { type: T.STRING(64), allowNull: false },
      legId: { type: T.STRING(64), allowNull: false },
      clientOrderId: { type: T.STRING(36), unique: true, allowNull: false },
      exchangeOrderId: T.STRING(96),
      status: T.STRING(32),
      intent: json(),
      result: json(),
      accounted: { type: T.BOOLEAN, defaultValue: false },
    },
    [{ fields: ["mode", "status", "createdAt"] }],
  );
  const FxFill = define(
    "FxFill",
    {
      id: id(),
      mode: mode(),
      orderId: { type: T.STRING(64), allowNull: false },
      symbol: T.STRING(32),
      exchangeTradeId: T.STRING(64),
      price: amount(),
      quantity: amount(),
      quoteQuantity: amount(),
      commission: amount(),
      commissionAsset: T.STRING(16),
      commissionUSDT: amount(),
      valuation: json(),
      executedAt: T.DATE,
    },
    [{ unique: true, fields: ["mode", "symbol", "exchangeTradeId"] }],
  );
  const FxLedgerEvent = define(
    "FxLedgerEvent",
    {
      id: id(),
      mode: mode(),
      cycleId: T.STRING(64),
      orderId: T.STRING(64),
      type: T.STRING(32),
      asset: T.STRING(16),
      deltaOwned: amount(),
      deltaReserved: amount(),
      ownedAfter: amount(),
      reservedAfter: amount(),
      evidence: json(),
    },
    [{ fields: ["mode", "createdAt"] }, { fields: ["cycleId", "createdAt"] }],
  );
  const FxRebalance = define(
    "FxRebalance",
    {
      id: id(),
      mode: mode(),
      kind: T.STRING(24),
      status: T.STRING(32),
      reason: T.STRING(128),
      before: json(),
      target: json(),
      after: json(),
      cycles: json(),
      costUSDT: amount(),
      costBps: T.DECIMAL(24, 8),
    },
    [{ fields: ["mode", "createdAt"] }],
  );
  const FxIncident = define(
    "FxIncident",
    {
      id: id(),
      mode: mode(),
      cycleId: T.STRING(64),
      code: T.STRING(128),
      severity: T.STRING(16),
      status: { type: T.STRING(16), defaultValue: "OPEN" },
      evidence: json(),
      resolvedAt: T.DATE,
    },
    [{ fields: ["mode", "status", "createdAt"] }],
  );
  const models = {
    FxConfiguration,
    FxEngineState,
    FxInventory,
    FxOpportunity,
    FxCycle,
    FxLeg,
    FxOrder,
    FxFill,
    FxLedgerEvent,
    FxRebalance,
    FxIncident,
  };
  for (const model of [FxLeg, FxOrder])
    model.belongsTo(FxCycle, { foreignKey: "cycleId", onDelete: "RESTRICT" });
  FxOrder.belongsTo(FxLeg, { foreignKey: "legId", onDelete: "RESTRICT" });
  FxFill.belongsTo(FxOrder, { foreignKey: "orderId", onDelete: "RESTRICT" });
  return models;
};
