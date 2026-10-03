const axios = require("axios"),
  { createHmac } = require("node:crypto");
const { observe } = require("../connection-diagnostics");
// Read-only account commission query. Discounts are not assumed because
// funding the discount asset is outside this simulation's ownership.
async function commission(
  secrets,
  symbol,
  { get = axios.get, now = Date.now } = {},
) {
  const keys = await secrets.binance(),
    start = now();
  const time = await get("https://api.binance.com/api/v3/time", {
    timeout: 8000,
  });
  const offset = Number(time.data.serverTime) - (start + now()) / 2;
  const params = {
      symbol,
      recvWindow: 5000,
      timestamp: Math.floor(now() + offset - 250),
    },
    query = new URLSearchParams(params).toString();
  params.signature = createHmac("sha256", keys.apiSecret)
    .update(query)
    .digest("hex");
  const response = await observe(
    "binance-spot-public",
    "market-making:commission",
    "api.binance.com",
    () =>
      get("https://api.binance.com/api/v3/account/commission", {
        params,
        headers: { "X-MBX-APIKEY": keys.apiKey },
        timeout: 8000,
      }),
  );
  const groups = [
    "standardCommission",
    "specialCommission",
    "taxCommission",
  ].map((k) => response.data[k]);
  if (response.data.symbol !== symbol || groups.some((x) => !x))
    throw Error("Incomplete commission evidence");
  const rate = (role, side) =>
    groups.reduce((sum, g) => sum + Number(g[role]) + Number(g[side]), 0) *
    10000;
  const makerFeeBps = Math.max(rate("maker", "buyer"), rate("maker", "seller")),
    takerFeeBps = Math.max(rate("taker", "buyer"), rate("taker", "seller"));
  if (
    ![makerFeeBps, takerFeeBps].every(
      (x) => Number.isFinite(x) && x >= 0 && x <= 100,
    )
  )
    throw Error("Invalid commission rates");
  return {
    makerFeeBps,
    takerFeeBps,
    estimated: false,
    source: "BINANCE_ACCOUNT_COMMISSION",
    at: now(),
    discountApplied: false,
  };
}
module.exports = { commission };
