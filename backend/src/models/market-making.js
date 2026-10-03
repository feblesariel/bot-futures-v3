module.exports = (sequelize, T) => {
  const MarketMakingConfiguration = sequelize.define(
    "MarketMakingConfiguration",
    {
      singletonKey: { type: T.INTEGER, primaryKey: true },
      mode: {
        type: T.ENUM("SHADOW", "PAPER"),
        defaultValue: "SHADOW",
        allowNull: false,
      },
      state: { type: T.STRING, defaultValue: "STOPPED", allowNull: false },
      revision: { type: T.INTEGER, defaultValue: 1, allowNull: false },
      policy: { type: T.JSON, allowNull: false },
      incident: { type: T.JSON },
    },
  );
  const MarketMakingAccount = sequelize.define(
    "MarketMakingAccount",
    {
      mode: { type: T.ENUM("SHADOW", "PAPER"), allowNull: false },
      symbol: { type: T.STRING, allowNull: false },
      baseAsset: { type: T.STRING, allowNull: false },
      quoteAsset: { type: T.STRING, allowNull: false },
      ledger: { type: T.JSON, allowNull: false },
    },
    {
      indexes: [
        {
          name: "mm_account_context",
          unique: true,
          fields: ["mode", "symbol"],
        },
      ],
    },
  );
  const MarketMakingQuote = sequelize.define(
    "MarketMakingQuote",
    {
      id: { type: T.UUID, primaryKey: true, defaultValue: T.UUIDV4 },
      mode: { type: T.ENUM("SHADOW", "PAPER"), allowNull: false },
      symbol: { type: T.STRING, allowNull: false },
      side: { type: T.ENUM("BUY", "SELL"), allowNull: false },
      status: { type: T.STRING, allowNull: false },
      price: { type: T.DECIMAL(30, 12), allowNull: false },
      quantity: { type: T.DECIMAL(30, 12), allowNull: false },
      filledQuantity: {
        type: T.DECIMAL(30, 12),
        defaultValue: 0,
        allowNull: false,
      },
      context: { type: T.JSON, allowNull: false },
      simulation: { type: T.JSON, allowNull: false },
      closedAt: { type: T.DATE },
      reason: { type: T.STRING },
    },
    {
      indexes: [
        { name: "mm_quote_status", fields: ["mode", "symbol", "status"] },
      ],
    },
  );
  const MarketMakingFill = sequelize.define(
    "MarketMakingFill",
    {
      id: { type: T.UUID, primaryKey: true, defaultValue: T.UUIDV4 },
      quoteId: { type: T.UUID, allowNull: false },
      tradeId: { type: T.STRING, allowNull: false },
      mode: { type: T.ENUM("SHADOW", "PAPER"), allowNull: false },
      symbol: { type: T.STRING, allowNull: false },
      side: { type: T.ENUM("BUY", "SELL"), allowNull: false },
      price: { type: T.DECIMAL(30, 12), allowNull: false },
      quantity: { type: T.DECIMAL(30, 12), allowNull: false },
      fee: { type: T.DECIMAL(30, 12), allowNull: false },
      executedAt: { type: T.DATE, allowNull: false },
      evidence: { type: T.JSON, allowNull: false },
      markouts: { type: T.JSON, allowNull: false },
    },
    {
      indexes: [
        {
          name: "mm_fill_identity",
          unique: true,
          fields: ["quoteId", "tradeId"],
        },
        { name: "mm_fill_context", fields: ["mode", "symbol", "executedAt"] },
      ],
    },
  );
  const MarketMakingObservation = sequelize.define(
    "MarketMakingObservation",
    {
      mode: { type: T.ENUM("SHADOW", "PAPER"), allowNull: false },
      symbol: { type: T.STRING, allowNull: false },
      bucket: { type: T.BIGINT, allowNull: false },
      snapshot: { type: T.JSON, allowNull: false },
      metrics: { type: T.JSON, allowNull: false },
    },
    {
      indexes: [
        {
          name: "mm_observation_bucket",
          unique: true,
          fields: ["mode", "symbol", "bucket"],
        },
      ],
    },
  );
  MarketMakingQuote.hasMany(MarketMakingFill, { foreignKey: "quoteId" });
  MarketMakingFill.belongsTo(MarketMakingQuote, { foreignKey: "quoteId" });
  return {
    MarketMakingConfiguration,
    MarketMakingAccount,
    MarketMakingQuote,
    MarketMakingFill,
    MarketMakingObservation,
  };
};
