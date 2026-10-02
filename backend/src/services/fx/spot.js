const axios = require("axios");
const { createHmac } = require("node:crypto");
const { fault } = require("./policy");
class BinanceSpotAdapter {
  constructor(secrets, { transport = axios, now = Date.now } = {}) {
    Object.assign(this, { secrets, transport, now });
    this.tail = Promise.resolve();
    this.calls = [];
    this.blockedUntil = 0;
    this.clockOffset = 0;
    this.clockAt = 0;
    this.health = { public: "UNKNOWN", private: "NOT_CHECKED" };
  }
  async request(method, path, params = {}, signed = false, weight = 1, timed = false) {
    if (signed && this.now() - this.clockAt > 30000) {
      const t = await this.request("GET", "/api/v3/time");
      this.clockOffset = t.serverTime - this.now();
      this.clockAt = this.now();
    }
    const run = async () => {
      const now = this.now();
      this.calls = this.calls.filter((c) => now - c.at < 60000);
      if (
        now < this.blockedUntil ||
        this.calls.reduce((s, c) => s + c.weight, 0) + weight > 1800
      )
        throw fault(
          "FX_RATE_LIMIT",
          "Spot REST en espera por límite de consultas.",
        );
      this.calls.push({ at: now, weight });
      let body = { ...params },
        headers = {};
      if (signed) {
        const keys = await this.secrets.binance();
        body = {
          ...body,
          recvWindow: 5000,
          timestamp: this.now() + this.clockOffset,
        };
        headers["X-MBX-APIKEY"] = keys.apiKey;
        const query = new URLSearchParams(body).toString();
        body.signature = createHmac("sha256", keys.apiSecret)
          .update(query)
          .digest("hex");
      }
      try {
        const response = await this.transport.request({
          method,
          url:
            (signed
              ? "https://api.binance.com"
              : "https://data-api.binance.vision") + path,
          params: body,
          headers,
          timeout: 10000,
        });
        this.health[signed ? "private" : "public"] = "CONNECTED";
        if (Number(response.headers?.["x-mbx-used-weight-1m"] || 0) > 5000)
          this.blockedUntil = this.now() + 60000;
        return timed ? { ...response.data, requestedAt: now, receivedAt: this.now() } : response.data;
      } catch (error) {
        const status = error.response?.status,
          code = error.response?.data?.code;
        if ([418, 429].includes(status))
          this.blockedUntil =
            this.now() +
            Math.max(
              60000,
              Number(error.response.headers?.["retry-after"] || 60) * 1000,
            );
        this.health[signed ? "private" : "public"] = "DEGRADED";
        throw Object.assign(
          fault(
            "FX_SPOT_REQUEST_FAILED",
            `Binance Spot: ${code || status || error.code || "NETWORK_ERROR"}`,
          ),
          {
            binanceCode: code,
            httpStatus: status,
            unknownResult:
              method === "POST" &&
              (!status || status >= 500 || [-1006, -1007].includes(code)),
          },
        );
      }
    };
    const job = this.tail.catch(() => {}).then(run);
    this.tail = job.catch(() => {});
    return job;
  }
  exchangeInfo() {
    return this.request("GET", "/api/v3/exchangeInfo", {}, false, 20);
  }
  async synchronizeMarketClock() {
    const samples = [];
    for (let i = 0; i < 2; i++) {
      const sent = this.now();
      const result = await this.request("GET", "/api/v3/time");
      const received = this.now(), server = Number(result.serverTime);
      if (!Number.isFinite(server) || received < sent) throw fault("FX_MARKET_CLOCK_UNAVAILABLE");
      samples.push({ offsetMs: server - (sent + received) / 2,
        uncertaintyMs: (received - sent) / 2, at: received });
    }
    this.marketClock = samples.sort((a, b) => a.uncertaintyMs - b.uncertaintyMs)[0];
    return this.marketClock;
  }
  tickers() {
    return this.request(
      "GET",
      "/api/v3/ticker/24hr",
      { type: "MINI" },
      false,
      80,
    );
  }
  depth(symbol) {
    return this.request(
      "GET",
      "/api/v3/depth",
      { symbol, limit: 100 },
      false,
      5,
      true,
    );
  }
  averagePrice(symbol) {
    return this.request("GET", "/api/v3/avgPrice", { symbol }, false, 2);
  }
  account() {
    return this.request(
      "GET",
      "/api/v3/account",
      { omitZeroBalances: true },
      true,
      20,
    );
  }
  apiPermissions() {
    return this.request("GET", "/sapi/v1/account/apiRestrictions", {}, true, 1);
  }
  commission(symbol) {
    return this.request(
      "GET",
      "/api/v3/account/commission",
      { symbol },
      true,
      20,
    );
  }
  accountFilters(symbol) {
    return this.request("GET", "/api/v3/myFilters", { symbol }, true, 40);
  }
  order(symbol, clientOrderId) {
    return this.request(
      "GET",
      "/api/v3/order",
      { symbol, origClientOrderId: clientOrderId },
      true,
      4,
    );
  }
  orderById(symbol, orderId) {
    return this.request("GET", "/api/v3/order", { symbol, orderId }, true, 4);
  }
  async trades(symbol, orderId) {
    const result = [];
    let fromId = "0";
    for (let page = 0; page < 100; page++) {
      const rows = await this.request(
        "GET",
        "/api/v3/myTrades",
        { symbol, orderId, fromId, limit: 1000 },
        true,
        5,
      );
      result.push(...rows);
      if (rows.length < 1000) return result;
      const next = (BigInt(rows.at(-1).id) + 1n).toString();
      if (BigInt(next) <= BigInt(fromId))
        throw fault("FX_FILL_PAGINATION_INVALID");
      fromId = next;
    }
    throw fault("FX_FILL_PAGE_INCOMPLETE");
  }
  cancel(symbol, clientOrderId, newClientOrderId) {
    return this.request(
      "DELETE",
      "/api/v3/order",
      { symbol, origClientOrderId: clientOrderId, newClientOrderId },
      true,
      1,
    );
  }
  submit(intent, { emergency = false } = {}) {
    if (intent.type !== "LIMIT" && !(emergency && intent.type === "MARKET"))
      throw fault("FX_UNPROTECTED_ORDER");
    if (intent.type === "LIMIT" && intent.timeInForce !== "IOC")
      throw fault("FX_INVALID_TIME_IN_FORCE");
    if (!/^fx_[a-f0-9]{28}$/.test(intent.newClientOrderId))
      throw fault("FX_INVALID_CLIENT_ORDER_ID");
    return this.request(
      "POST",
      "/api/v3/order",
      {
        ...intent,
        newOrderRespType: "FULL",
        selfTradePreventionMode: "EXPIRE_TAKER",
      },
      true,
      1,
    );
  }
}
module.exports = BinanceSpotAdapter;
