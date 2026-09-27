const assert = require("assert");
const UniverseService = require("../src/services/universe");

const symbols = [
  {
    symbol: "BTCUSDC",
    baseAsset: "BTC",
    quoteAsset: "USDC",
    marginAsset: "USDC",
    contractType: "PERPETUAL",
    status: "TRADING",
    filters: [],
  },
  {
    symbol: "ETHUSD_PERP",
    baseAsset: "ETH",
    quoteAsset: "USDC",
    marginAsset: "USDC",
    contractType: "PERPETUAL",
    status: "TRADING",
    filters: [],
  },
  {
    symbol: "BTCUSDT",
    baseAsset: "BTC",
    quoteAsset: "USDT",
    marginAsset: "USDT",
    contractType: "PERPETUAL",
    status: "TRADING",
    filters: [],
  },
  {
    symbol: "FAKEUSDC",
    baseAsset: "FAKE",
    quoteAsset: "USDT",
    marginAsset: "USDT",
    contractType: "PERPETUAL",
    status: "TRADING",
    filters: [],
  },
  {
    symbol: "OLDUSDC",
    baseAsset: "OLD",
    quoteAsset: "USDC",
    marginAsset: "USDC",
    contractType: "PERPETUAL",
    status: "BREAK",
    filters: [],
  },
  {
    symbol: "QUARTERUSDC",
    baseAsset: "Q",
    quoteAsset: "USDC",
    marginAsset: "USDC",
    contractType: "CURRENT_QUARTER",
    status: "TRADING",
    filters: [],
  },
];
const ticker = symbols.map((row) => ({
  symbol: row.symbol,
  lastPrice: "100",
  quoteVolume: "50000000",
  count: "1000",
}));
const books = symbols.map((row) => ({
  symbol: row.symbol,
  bidPrice: "99.99",
  askPrice: "100.01",
  bidQty: "10",
  askQty: "10",
}));
const funding = symbols.map((row) => ({
  symbol: row.symbol,
  lastFundingRate: "0.0001",
  nextFundingTime: Date.now() + 3600000,
}));
const binance = {
  exchangeInfo: async () => ({ symbols }),
  tickerBulk: async () => ticker,
  bookBulk: async () => books,
  fundingBulk: async () => funding,
};
const policy = {
  minQuoteVolume: 1000000,
  maxSpreadPct: 0.1,
  topN: 20,
  blacklist: [],
  whitelist: [],
};

(async () => {
  const universe = new UniverseService(binance);
  const usdc = await universe.refresh({ ...policy, settlementAsset: "USDC" });
  assert.deepStrictEqual(
    usdc.map((row) => row.symbol),
    ["BTCUSDC", "ETHUSD_PERP"],
  );
  assert(
    usdc.every(
      (row) => row.quoteAsset === "USDC" && row.marginAsset === "USDC",
    ),
  );
  assert(
    usdc.some((row) => !row.symbol.endsWith("USDC")),
    "The filter must trust metadata, not the symbol suffix",
  );
  assert(
    !usdc.some((row) => row.symbol === "FAKEUSDC"),
    "A misleading suffix must not bypass ExchangeInfo metadata",
  );

  universe.clear();
  assert.strictEqual(universe.rows.length, 0);
  assert.strictEqual(universe.total, 0);

  const usdt = await universe.refresh({ ...policy, settlementAsset: "USDT" });
  assert.deepStrictEqual(
    usdt.map((row) => row.symbol),
    ["BTCUSDT", "FAKEUSDC"],
  );
  assert(
    usdt.every(
      (row) => row.quoteAsset === "USDT" && row.marginAsset === "USDT",
    ),
  );

  await assert.rejects(
    () => universe.refresh({ ...policy, settlementAsset: "BUSD" }),
    /Stablecoin/,
  );
  console.log(
    "PASS stablecoin metadata filtering: USDC and USDT universes are isolated using ExchangeInfo fields.",
  );
})().catch((error) => {
  console.error("FAIL stablecoin smoke:", error);
  process.exitCode = 1;
});
