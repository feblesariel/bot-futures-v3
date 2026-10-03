const { test } = require("node:test"),
  assert = require("node:assert/strict"),
  { EventEmitter } = require("node:events");
const { defaults, validate } = require("../src/services/market-making/policy");
const {
  fairValue,
  quality,
  plan,
  consume,
  applyFill,
} = require("../src/services/market-making/math");
const Book = require("../src/services/market-making/book");
const { MarketMaker } = require("../src/services/market-making/engine");
const now = 1700000000000,
  p = validate({ ...defaults, capital: 1000, symbol: "USDCUSDT" });
const market = {
  symbol: "USDCUSDT",
  base: "USDC",
  quote: "USDT",
  tick: 0.0001,
  step: 0.01,
  minQty: 1,
  maxQty: 100000,
  minNotional: 5,
  filters: [],
};
const book = {
  valid: true,
  bid: 0.997,
  ask: 1.003,
  bidQty: 1000,
  askQty: 1000,
  bids: [[0.997, 1000]],
  asks: [[1.003, 1000]],
  at: now,
  eventAt: now,
};
const balance = () => ({
  base: 500,
  quote: 500,
  averageCost: 1,
  initialCapital: 1000,
  initialCapitalUSD: 1000,
  fees: 0,
  grossSpreadCapture: 0,
  realizedPnl: 0,
  turnover: 0,
  peakEquity: 1000,
  day: new Date(now).toISOString().slice(0, 10),
  dayEquity: 1000,
  ownership: "BOT_OWNED_SIMULATED",
});
const normal = { state: "NORMAL", volatilityBps: 0, averageMarkoutBps: 0 };
test("fair uses auditable references; stale and divergent references never produce eligible quotes", () => {
  const f = fairValue(book, null, p, now);
  assert.equal(f.value, 1);
  assert.equal(f.sources.length, 3);
  assert.ok(f.confidence > p.minFairConfidence);
  assert.equal(fairValue({ ...book, valid: false }, null, p, now), null);
  const bad = fairValue(book, { value: 1.02, at: now }, p, now);
  assert.ok(bad.dispersionBps > p.maxReferenceDispersionBps);
  assert.ok(
    plan(market, book, bad, balance(), p, normal, now).reasons.includes(
      "FAIR_INCONSISTENT",
    ),
  );
});
test("both maker fees and buffers are paid before any quote; passive prices and filter quantization are enforced", () => {
  const f = fairValue(book, null, p, now),
    v = plan(market, book, f, balance(), p, normal, now);
  assert.equal(v.edge.makerFeesBps, 20);
  assert.equal(v.quotes.length, 2);
  for (const q of v.quotes) {
    assert.ok(q.side === "BUY" ? q.price < book.ask : q.price > book.bid);
    assert.ok(q.netEdgeBps >= p.minNetEdgeBps / 2);
    assert.ok(q.notional <= (p.capital * p.quotePct) / 100 + 1e-8);
  }
  const narrow = { ...book, bid: 0.9999, ask: 1.0001 };
  assert.ok(
    plan(
      market,
      narrow,
      fairValue(narrow, null, p, now),
      balance(),
      p,
      normal,
      now,
    ).reasons.includes("SPREAD_INSUFFICIENT"),
  );
});
test("inventory skew is monotonic, hard limits suppress increasing exposure and pending quantities fit budgets", () => {
  const fair = fairValue(book, null, p, now),
    neutral = plan(market, book, fair, balance(), p, normal, now),
    high = plan(
      market,
      book,
      fair,
      { ...balance(), base: 650, quote: 350 },
      p,
      normal,
      now,
    );
  assert.ok(high.skew > neutral.skew);
  assert.ok(
    high.quotes.find((q) => q.side === "BUY").price <
      neutral.quotes.find((q) => q.side === "BUY").price,
  );
  const hard = plan(
    market,
    book,
    fair,
    { ...balance(), base: 710, quote: 290 },
    p,
    normal,
    now,
  );
  assert.ok(!hard.quotes.some((q) => q.side === "BUY"));
  assert.ok(hard.quotes.some((q) => q.side === "SELL"));
  const low = plan(
    market,
    book,
    fair,
    { ...balance(), base: 290, quote: 710 },
    p,
    normal,
    now,
  );
  assert.ok(!low.quotes.some((q) => q.side === "SELL"));
  assert.ok(low.quotes.some((q) => q.side === "BUY"));
  for (const base of [305,695]) {
    const ledger={...balance(),base,quote:1000-base};
    const planned=plan(market,book,fair,ledger,p,normal,now);
    for(const quote of planned.quotes){
      const projected={...ledger};
      const fill=applyFill(projected,quote,quote.quantity,fair.value,p,now);
      const ratio=projected.base*fair.value/fill.equity*100;
      assert.ok(ratio<=p.hardInventoryPct+1e-8 && ratio>=100-p.hardInventoryPct-1e-8,'complete fill including fees respects hard inventory');
    }
  }
});
test("toxicity, volatility, missing capital and loss limits produce no quote", () => {
  const q = quality(
    [
      { at: now - 500, fair: 1 },
      { at: now, fair: 1.01 },
    ],
    book,
    p,
    now,
    [-8],
  );
  assert.equal(q.state, "PAUSED");
  assert.ok(
    plan(
      market,
      book,
      fairValue(book, null, p, now),
      balance(),
      p,
      q,
      now,
    ).reasons.includes("TOXICITY"),
  );
  assert.ok(
    plan(
      market,
      book,
      fairValue(book, null, p, now),
      { ...balance(), quote: 460 },
      p,
      normal,
      now,
    ).reasons.includes("DAILY_LOSS"),
  );
  assert.equal(
    plan(market, book, fairValue(book, null, p, now), null, p, normal, now)
      .quotes.length,
    0,
  );
  assert.throws(() => validate({ ...p, quotePct: 100 }));
  assert.throws(() => validate({ ...p, minReplaceMs: 0 }));
});
test("snapshot/diff sequence preserves duplicates and invalidates gaps, crossed books and stale data", () => {
  const b = new Book();
  b.snapshot(
    {
      lastUpdateId: 100,
      bids: [
        [0.997, 10],
        [0.996, 10],
      ],
      asks: [
        [1.003, 10],
        [1.004, 10],
      ],
    },
    now,
  );
  assert.ok(b.update({ U: 101, u: 102, b: [], a: [], E: now }, now));
  assert.equal(b.view(now, 3000).valid, true);
  assert.equal(b.update({ U: 101, u: 102, b: [], a: [], E: now }, now), false);
  assert.equal(b.view(now + 4000, 3000).valid, false);
  assert.equal(b.update({ U: 104, u: 105, b: [], a: [], E: now }, now), false);
  assert.equal(b.valid, false);
});
test("touch is not a fill; queue-adjusted aggressor flow supports partial fills with no queue improvement on cancellations", () => {
  const q = {
    side: "BUY",
    price: 1,
    quantity: 10,
    filledQuantity: 0,
    queueAhead: 2,
    createdAt: now,
  };
  assert.equal(
    consume(
      q,
      { m: true, price: 1, quantity: 4, at: now + 1000 },
      p,
      now + 1000,
    ).fill,
    0,
  );
  assert.equal(q.queueAhead, 1);
  const partial = consume(
    q,
    { m: true, price: 1, quantity: 12, at: now + 2000 },
    p,
    now + 2000,
  );
  assert.equal(partial.fill, 2);
  assert.equal(q.queueAhead, 0);
  assert.equal(
    consume(
      q,
      { m: false, price: 1, quantity: 100, at: now + 2000 },
      p,
      now + 2000,
    ).fill,
    0,
  );
});
test("accounting separates spread capture, fees and inventory mark changes without creating funds", () => {
  const a = balance(),
    q = { side: "BUY", price: 0.997 };
  applyFill(a, q, 10, 1, p, now);
  const before = a.quote + a.base * 1 - 1000;
  assert.ok(Math.abs(before - (a.grossSpreadCapture - a.fees)) < 1e-9);
  const v = applyFill(
    a,
    { side: "SELL", price: 1.003 },
    5,
    0.99,
    p,
    now + 1000,
  );
  assert.ok(
    Math.abs(v.netPnl - (a.grossSpreadCapture - a.fees + v.inventoryPnl)) <
      1e-9,
  );
  assert.ok(v.inventoryPnl < 0);
  assert.throws(() =>
    applyFill(a, { side: "SELL", price: 1 }, 10000, 1, p, now),
  );
});
function memory() {
  const records = {
    MarketMakingConfiguration: [
      {
        singletonKey: 1,
        mode: "PAPER",
        state: "STOPPED",
        revision: 1,
        policy: p,
      },
    ],
    MarketMakingAccount: [],
    MarketMakingQuote: [],
    MarketMakingFill: [],
    MarketMakingObservation: [],
  };
  const row = (x) =>
    Object.assign(x, {
      async update(v) {
        Object.assign(this, v);
        return this;
      },
      set(k, v) {
        this[k] = v;
      },
      toJSON() {
        const { ...v } = this;
        delete v.update;
        delete v.set;
        delete v.toJSON;
        return v;
      },
    });
  const match = (x, w = {}) =>
    Object.entries(w).every(([k, v]) =>
      Array.isArray(v) ? v.includes(x[k]) : x[k] === v,
    );
  const db = {
    sequelize: {
      async transaction(fn) {
        return fn({ LOCK: { UPDATE: "UPDATE" } });
      },
    },
  };
  for (const [name, list] of Object.entries(records)) {
    list.forEach(row);
    db[name] = {
      async findByPk() {
        return list[0];
      },
      async findOne({ where } = {}) {
        return list.find((x) => match(x, where)) || null;
      },
      async findAll({ where } = {}) {
        return list.filter((x) => match(x, where));
      },
      async count({ where } = {}) {
        return list.filter((x) => match(x, where)).length;
      },
      async create(v) {
        const x = row({ ...v });
        list.push(x);
        return x;
      },
      async findOrCreate({ where, defaults }) {
        const existing = list.find((x) => match(x, where));
        return existing
          ? [existing, false]
          : [await this.create({ ...where, ...defaults }), true];
      },
      async update(v, { where } = {}) {
        for (const x of list.filter((x) => match(x, where)))
          Object.assign(x, v);
      },
      async upsert(v) {
        let x = list.find(
          (x) => x.symbol === v.symbol && x.bucket === v.bucket,
        );
        if (x) Object.assign(x, v);
        else list.push(row({ ...v }));
      },
    };
  }
  return { db, records };
}
test("serialized PAPER lifecycle, duplicate trades, ownership, cancel/reprice and restart preserve Futures isolation", async () => {
  const { db, records } = memory();
  let clock = now;
  class Data extends EventEmitter {
    constructor() {
      super();
      this.markets = [market];
      this.state = "STOPPED";
      this.discoveredAt = clock;
      this.books = new Map([
        [
          market.symbol,
          { view: () => ({ ...book, at: clock, eventAt: clock }) },
        ],
      ]);
      this.tradesAt = new Map([[market.symbol, clock]]);
    }
    async start() {
      this.state = "CONNECTED";
    }
    stop() {
      this.state = "STOPPED";
    }
    async flush() {}
    reference() {
      return [];
    }
    synthetic() {
      return null;
    }
    value() {
      return { value: 1, at: clock };
    }
  }
  const data = new Data(),
    e = new MarketMaker(db, { data, now: () => clock });
  await e.initialize();
  await assert.rejects(e.configure({ mode: "LIVE", revision: 1 }), {
    code: "MM_LIVE_UNAVAILABLE",
  });
  assert.equal(e.state, "STOPPED");
  await e.start();
  clearInterval(e.timer);
  clock += 61000;
  e.startedAt = now;
  e.samples.set(
    market.symbol,
    Array.from({ length: 30 }, (_, i) => ({
      at: clock - 3000 + i * 100,
      fair: 1,
      spreadBps: 60,
    })),
  );
  data.tradesAt.set(market.symbol, clock);
  await e.tick();
  assert.equal(e.quotes.size, 2);
  assert.equal(records.MarketMakingAccount.length, 1);
  clock += 1500;
  data.tradesAt.set(market.symbol, clock);
  const trade = {
    symbol: market.symbol,
    id: "100",
    m: true,
    price: 0.997,
    quantity: 10000,
    at: clock,
  };
  await e.trade(trade);
  assert.equal(records.MarketMakingFill.length, 1);
  const base = records.MarketMakingAccount[0].ledger.base;
  await e.trade(trade);
  assert.equal(records.MarketMakingAccount[0].ledger.base, base);
  clock += 100;
  e.sample(market.symbol);
  await e.flushMarkouts();
  assert.ok(records.MarketMakingFill[0].markouts['100'].bps > 0, 'BUY markout uses future fair minus fill price');
  clock += 1000;
  data.books.set(market.symbol, { view: () => ({ ...book, valid: false }) });
  await e.tick();
  assert.equal(e.quotes.size, 0);
  await e.stop();
  assert.equal(records.MarketMakingFill[0].markouts['30000'],null,'missing market sample must not become a zero markout');
  const restored = new MarketMaker(db, { data: new Data(), now: () => clock });
  await restored.initialize();
  assert.equal(restored.accounts.get(market.symbol).ledger.base, base);
  assert.equal(records.MarketMakingFill.length, 1);
  assert.equal(restored.quotes.size, 0);
  assert.equal(restored.state, "STOPPED");
  restored.metrics.set(market.symbol,{observedMs:12345});
  assert.equal(restored.snapshot().metrics.observedMs,12345,'stopped runtime retains evaluation without a fresh book');
  await restored.configure({mode:'SHADOW',revision:restored.config.revision});
  assert.equal(restored.metrics.size,0,'PAPER counters must not leak into SHADOW');
  assert.equal(restored.accounts.size,0,'PAPER inventory must not be reused by SHADOW');
  await restored.shutdown();
  assert.ok(
    Object.keys(db).every(
      (k) => k === "sequelize" || k.startsWith("MarketMaking"),
    ),
  );
});

test('commission evidence uses signed GET only and ignores unowned discount assets',async()=>{
 const {commission}=require('../src/services/market-making/fees');const calls=[];
 const group={maker:'0.001',taker:'0.002',buyer:'0',seller:'0'};
 const result=await commission({binance:async()=>({apiKey:'test-key',apiSecret:'test-secret'})},'USDCUSDT',{now:()=>1000000,get:async(url,options)=>{calls.push({url,options});return url.endsWith('/time')?{data:{serverTime:1000000}}:{data:{symbol:'USDCUSDT',standardCommission:group,specialCommission:{...group,maker:'0',taker:'0'},taxCommission:{...group,maker:'0',taker:'0'},discount:{enabledForAccount:true,discount:'0.25'}}};}});
 assert.equal(result.makerFeeBps,10);assert.equal(result.takerFeeBps,20);assert.equal(result.discountApplied,false);assert.equal(result.estimated,false);
 assert.equal(calls.length,2);assert.match(calls[1].options.params.signature,/^[a-f0-9]{64}$/);assert.equal(calls[1].options.headers['X-MBX-APIKEY'],'test-key');
 await assert.rejects(commission({binance:async()=>({apiKey:'test-key',apiSecret:'test-secret'})},'USDCUSDT',{now:()=>1000000,get:async(url)=>({data:url.endsWith('/time')?{serverTime:1000000}:{symbol:'USDCUSDT'}})}),/Incomplete/);
});
