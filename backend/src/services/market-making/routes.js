const router = require("express").Router;
module.exports = (engine) => {
  const r = router(),
    wrap = (fn) => (req, res, next) =>
      Promise.resolve(fn(req, res)).catch(next);
  r.get("/status", (req, res) => res.json(engine.snapshot()));
  r.get("/markets", (req, res) =>
    res.json({
      rows: engine.snapshot().markets,
      discovery: engine.snapshot().discovery,
    }),
  );
  r.get(
    "/activity",
    wrap(async (req, res) => res.json(await engine.activity(req.query))),
  );
  r.get(
    "/metrics",
    wrap(async (req, res) => res.json(await engine.evaluation())),
  );
  r.get("/config", (req, res) =>
    res.json({
      mode: engine.mode,
      policy: engine.p,
      revision: engine.config.revision,
      defaults: require("./policy").defaults,
      liveAvailable: false,
      editable: !engine.running && !engine.transition,
    }),
  );
  r.put(
    "/config",
    wrap(async (req, res) => res.json(await engine.configure(req.body))),
  );
  r.post(
    "/start",
    wrap(async (req, res) => res.json(await engine.start())),
  );
  r.post(
    "/stop",
    wrap(async (req, res) => res.json(await engine.stop())),
  );
  return r;
};
