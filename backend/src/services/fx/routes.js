const express = require("express");
const { fn, col } = require('sequelize');
const { fault } = require("./policy");
const { plain } = require("./store");
function opportunityCounts(groups) {
  const counts = { ALL: 0, ELIGIBLE: 0, TERMINAL: 0 };
  for (const row of groups) {
    const total = Number(row.total);
    counts.ALL += total;
    if (row.status === 'ELIGIBLE') counts.ELIGIBLE += total;
    if (['EXECUTED', 'EXPIRED', 'REJECTED', 'INVALIDATED'].includes(row.status)) counts.TERMINAL += total;
  }
  return counts;
}
function router(fx) {
  const app = express.Router(),
    wrap = (fn) => (req, res, next) =>
      Promise.resolve(fn(req, res, next)).catch(next);
  app.use(
    wrap(async (req, res, next) => {
      const expected = req.query.fxMode || req.body?.expectedMode;
      if (expected && expected !== fx.mode)
        throw fault(
          "FX_CONTEXT_CHANGED",
          "El contexto FX cambió. Actualice la pantalla.",
        );
      next();
    }),
  );
  app.get(
    "/status",
    wrap(async (req, res) => res.json(await fx.snapshot())),
  );
  app.get(
    "/config",
    wrap(async (req, res) => res.json(await fx.config())),
  );
  app.put(
    "/config",
    wrap(async (req, res) => res.json(await fx.save(req.body))),
  );
  app.get(
    "/preview",
    wrap(async (req, res) => res.json(await fx.preview())),
  );
  app.post(
    "/start",
    wrap(async (req, res) => res.json(await fx.start(req.body))),
  );
  app.post(
    "/stop",
    wrap(async (req, res) => res.json(await fx.stop())),
  );
  app.post(
    "/paper/reset",
    wrap(async (req, res) => res.json(await fx.resetPaper(req.body))),
  );
  app.post(
    "/reconcile",
    wrap(async (req, res) => res.json(await fx.reconcile(req.body))),
  );
  app.get(
    "/unwind-preview",
    wrap(async (req, res) => res.json(await fx.preview({ unwind: true }))),
  );
  app.post(
    "/unwind",
    wrap(async (req, res) => {
      if (!/^[a-f0-9-]{36}$/.test(req.body.requestId || ""))
        throw fault("FX_REQUEST_ID_REQUIRED");
      res.json(await fx.unwind(req.body));
    }),
  );
  app.get(
    "/cycles",
    wrap(async (req, res) => {
      const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1)),
        pageSize = 20,
        where = { mode: fx.mode, kind: "ARBITRAGE" };
      res.json({
        page,
        pageSize,
        total: await fx.db.FxCycle.count({ where }),
        rows: (
          await fx.store.rows("Cycle", where, {
            limit: pageSize,
            offset: (page - 1) * pageSize,
          })
        ).map(plain),
      });
    }),
  );
  app.get(
    "/cycles/:id",
    wrap(async (req, res) => {
      const cycle = await fx.store.get("Cycle", req.params.id);
      if (!cycle || cycle.mode !== fx.mode)
        throw fault("FX_RECORD_NOT_FOUND", "Ciclo FX no encontrado.", 404);
      const [legs, orders, ledger, incidents] = await Promise.all(
          ["Leg", "Order", "LedgerEvent", "Incident"].map((n) =>
            fx.store.rows(n, { cycleId: cycle.id }, { limit: 1000 }),
          ),
        ),
        fills = await fx.store.allFills(orders.map((o) => o.id));
      res.json({
        cycle: plain(cycle),
        legs: legs.map(plain),
        orders: orders.map(plain),
        fills: fills.map(plain),
        ledger: ledger.map(plain),
        incidents: incidents.map(plain),
      });
    }),
  );
  app.get(
    "/opportunities",
    wrap(async (req, res) => {
      const page = Math.max(
          1,
          Math.min(10000, Math.floor(Number(req.query.page) || 1)),
        ),
        pageSize = 20,
        where = { mode: fx.mode };
      if (req.query.filter === "ELIGIBLE") where.status = "ELIGIBLE";
      if (req.query.filter === "TERMINAL")
        where.status = ["EXECUTED", "EXPIRED", "REJECTED", "INVALIDATED"];
      const [groups, rows] = await Promise.all([
        fx.db.FxOpportunity.findAll({ attributes: ['status', [fn('COUNT', col('id')), 'total']],
          where: { mode: fx.mode }, group: ['status'], raw: true }),
        fx.store.rows("Opportunity", where, {
          limit: pageSize,
          offset: (page - 1) * pageSize,
        }),
      ]);
      const counts = opportunityCounts(groups);
      res.json({ page, pageSize, total: counts[req.query.filter] ?? counts.ALL, counts, rows: rows.map(plain) });
    }),
  );
  app.get(
    "/opportunities/:id",
    wrap(async (req, res) => {
      const row = await fx.store.get("Opportunity", req.params.id);
      if (!row || row.mode !== fx.mode)
        throw fault(
          "FX_RECORD_NOT_FOUND",
          "Oportunidad FX no encontrada.",
          404,
        );
      res.json(plain(row));
    }),
  );
  return app;
}
module.exports = router;
module.exports.opportunityCounts = opportunityCounts;
