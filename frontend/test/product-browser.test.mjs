import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import {
  browserBinary,
  devtools,
  protocol,
  pause,
  availablePort,
} from "../test-support/browser.mjs";
const require = createRequire(import.meta.url),
  WebSocket = require("../../backend/node_modules/ws");
test(
  "product: nine areas, seven widths, independent controls, PAPER/LIVE preview and human errors in a real browser",
  { timeout: 120000 },
  async () => {
    const binary = await browserBinary();
    assert.ok(binary, "Edge/Chromium is required for product QA");
    const dir = await mkdtemp(path.join(os.tmpdir(), "v3-product-qa-")),
      errors = [],
      requests = [];
    const p = require("../../backend/src/services/policy").factoryPolicy(),
      fp = require("../../backend/src/services/fx/policy").policy();
    const f = {
      mode: "PAPER",
      state: "STOPPED",
      configured: false,
      settlementAsset: "USDT",
      policy: { ...p, allocatedCapital: 0 },
      positions: [],
      capital: { botEquity: 0, allocatedCapital: 0, openRisk: 0 },
      scan: {},
      finances: { selected: {} },
      activeDecisions: { rows: [] },
    };
    const inventory = {
      rates: { ARS: 1 / 1622, USDT: 1, USDC: 1 },
      equityUSDT: 100,
      availableUSDT: 100,
      reservedUSDT: 0,
      valuationComplete: true,
      items: ["ARS", "USDT", "USDC"].map((asset, i) => ({
        asset,
        owned: i === 0 ? 54067 : 33.33,
        available: i === 0 ? 54067 : 33.33,
        reserved: 0,
        pct: 1 / 3,
        target: 1 / 3,
        band: "NORMAL",
        valueUSDT: 33.33,
      })),
    };
    const fx = {
      mode: "PAPER",
      state: "STOPPED",
      configured: true,
      bootstrapState: "UNFUNDED",
      authorizedCapital: 0,
      inventory,
      policy: fp,
      revision: 0,
      marketHealth: { healthy: true, symbols: 10, fresh: 8 },
      statistics: { arbitragesToday: 0 },
      accounting: { totalCapitalResultUSDT: 0 },
      opportunities: [
        {
          id: "op1",
          status: "ELIGIBLE",
          grossEdgeBps: 42,
          netEdgeBps: 24,
          size: 45000,
          expectedNetPnl: 110,
          createdAt: new Date(),
          evidence: {
            route: ["ARS", "USDC", "USDT", "ARS"],
            estimatedFeesBps: 10,
            estimatedSlippageBps: 3,
            executionBufferBps: 5,
            sizeUSDT: 45,
            expectedNetPnlUSDT: 0.11,
          },
        },
      ],
      cycles: [],
      fairValue: [
        {
          asset: "USDT",
          sellARSPerUSDT: 1622.2,
          buyARSPerUSDT: 1622.4,
          differenceBps: 0,
        },
      ],
    };
    Object.defineProperty(fx, 'control', { enumerable: true, get() {
      return require('../../backend/src/services/fx/state').operationalState(fx, {
        pending: fx.pendingCycles || 0, incidents: fx.incidents || [], market: fx.marketHealth || {},
      });
    }});
    const overview = {
      at: new Date(),
      futures: f,
      fx,
      activity: [],
      consolidation: {
        defaultContext: "PAPER",
        totals: {
          PAPER: {
            equity: 100,
            available: 100,
            reserved: 0,
            pnlToday: 0,
            pnlTotal: 0,
          },
          LIVE: {
            equity: 0,
            available: 0,
            reserved: 0,
            pnlToday: 0,
            pnlTotal: 0,
          },
        },
        areas: {
          futures: {
            mode: "PAPER",
            equity: 0,
            allocated: 0,
            available: 0,
            reserved: 0,
            pnlToday: 0,
            pnlTotal: 0,
          },
          fx: {
            mode: "PAPER",
            equity: 100,
            allocated: 100,
            available: 100,
            reserved: 0,
            pnlToday: 0,
            pnlTotal: 0,
          },
        },
      },
      system: {
        state: "OPERATIONAL",
        backend: "CONNECTED",
        database: "CONNECTED",
        futures: "PUBLIC_ONLY",
        spot: "CONNECTED",
        marketData: "CONNECTED",
      },
    };
    const config = {
      mode: "PAPER",
      state: "STOPPED",
      revision: 0,
      policy: f.policy,
      factoryPolicy: p,
      configurationAccess: { editable: true },
      policyLimits: require("../../backend/src/services/policy-validation")
        .policyLimits,
      binance: { credentialsConfigured: false },
      telegram: { credentialsConfigured: false },
    };
    let closeLookups = 0;
    let blocked = false,
      overviewError = false,
      overviewDelay = 0;
    const server = await createServer({
      root: fileURLToPath(new URL("../", import.meta.url)),
      configFile: false,
      plugins: [
        {
          name: "product-fixture",
          configureServer(s) {
            s.middlewares.use(async (req, res, next) => {
              const url = new URL(req.url, "http://fixture");
              if (url.pathname.startsWith("/api/")) {
                const record = { path: url.pathname, method: req.method };
                requests.push(record);
                let body;
                for await (const chunk of req) body = (body || "") + chunk;
                const input = body ? JSON.parse(body) : {};
                record.mode = input.mode || input.expectedMode;
                let value = { rows: [], pages: 1 };
                if (url.pathname === "/api/positions/close-all") {
                  f.state = "PAUSED";
                  res.statusCode = 504;
                  value = { code: "NETWORK_ERROR" };
                }
                if (url.pathname.startsWith("/api/positions/close-all/")) {
                  closeLookups++;
                  if (closeLookups === 1) {
                    res.statusCode = 503;
                    value = { code: "DATABASE_LEASE_LOST" };
                  } else value = { state: "COMPLETED", results: [] };
                }
                if (url.pathname === "/api/general/overview") {
                  if (overviewDelay) await pause(overviewDelay);
                  if (overviewError) {
                    res.statusCode = 503;
                    value = { code: "DATABASE_UNAVAILABLE" };
                  } else value = overview;
                }
                if (url.pathname === "/api/config") value = config;
                if (url.pathname === "/api/fx/opportunities")
                  value = {
                    rows: fx.opportunities,
                    total: fx.opportunities.length,
                    counts: { ALL: 84, ELIGIBLE: 25, TERMINAL: 52 },
                    page: 1,
                  };
                if (url.pathname === "/api/fx/config") {
                  if (req.method === "PUT") {
                    fx.mode = input.mode || fx.mode;
                    fx.policy = { ...fp, ...input.policy };
                    fx.revision++;
                  }
                  value = {
                    mode: fx.mode,
                    revision: fx.revision,
                    policy: fx.policy,
                    defaults: fp,
                    configured: true,
                    liveAvailable: true,
                  };
                }
                if (url.pathname === "/api/fx/preview")
                  value = {
                    mode: fx.mode,
                    capitalUSDT:
                      Number(fx.policy.fundingAmount) *
                      (fx.policy.fundingAsset === "ARS" ? 1 / 1622 : 1),
                    revision: fx.revision,
                    funding: {
                      asset: fx.policy.fundingAsset,
                      amount: fx.policy.fundingAmount,
                      available: 500,
                    },
                    target: ["ARS", "USDT", "USDC"].map((asset) => ({
                      asset,
                      target: 1 / 3,
                      estimatedAmount:
                        ((Number(fx.policy.fundingAmount) *
                          (fx.policy.fundingAsset === "ARS" ? 1 / 1622 : 1)) /
                          3) *
                        (asset === "ARS" ? 1622 : 1),
                    })),
                    markets: [
                      {
                        from: "USDT",
                        asset: "ARS",
                        selected: ["USDTARS"],
                        estimatedCostBps: 12,
                      },
                    ],
                    checks: blocked
                      ? [
                          {
                            ok: false,
                            code: "FX_PREPARATION_ARS",
                            details: {
                              reasonCode: "FX_BOOTSTRAP_COST_GUARD",
                              estimatedCostBps: 52,
                              maximumCostBps: 40,
                            },
                          },
                        ]
                      : [],
                    ready: !blocked,
                    estimatedCostUSDT: 0.08,
                    warning:
                      fx.mode === "LIVE"
                        ? "LIVE utilizará fondos reales de Binance Spot."
                        : "PAPER utiliza precios reales con fondos simulados.",
                  };
                if (url.pathname === "/api/fx/start") {
                  fx.state = "RUNNING";
                  value = fx;
                }
                if (url.pathname === "/api/fx/stop") {
                  fx.state = "STOPPED";
                  value = fx;
                }
                if (url.pathname === "/api/scanner")
                  value = {
                    rows: [
                      {
                        symbol: "BTCUSDT",
                        eligible: true,
                        quoteVolume: 100000000,
                        spreadPct: 0.02,
                        funding: 0.0001,
                        score: 65.5,
                        confidence: 45.6539281,
                        activeWatch: true,
                      },
                      { symbol: "ETHUSDT", eligible: true, quoteVolume: 50000000, score: null, confidence: null },
                    ],
                    last: new Date(),
                    regimes: { BTCUSDT: { name: 'TREND_UP' } },
                  };
                if (url.pathname === "/api/decision-opportunities/counts")
                  value = { active: 2, executed: 14, notExecuted: 38 };
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(value));
                return;
              }
              if (
                !url.searchParams.has("html-proxy") &&
                (!url.pathname.includes(".") ||
                  url.pathname === "/__product-test.html")
              ) {
                if (
                  url.pathname.startsWith("/@") ||
                  url.pathname.startsWith("/node_modules")
                )
                  return next();
                res.setHeader("Content-Type", "text/html");
                res.end(
                  await s.transformIndexHtml(
                    url.pathname,
                    '<html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from "react";import{createRoot}from"react-dom/client";import App from"/src/App.jsx";import"/src/style.css";sessionStorage.setItem("v3_token","fixture");createRoot(document.getElementById("root")).render(React.createElement(App));</script></html>',
                  ),
                );
                return;
              }
              next();
            });
          },
        },
      ],
      server: {
        host: "127.0.0.1",
        port: await availablePort(),
        hmr: false,
        ws: false,
      },
      optimizeDeps: { include: ["react", "react-dom/client", "axios"] },
      appType: "custom",
    });
    let browser, socket, call;
    try {
      await server.listen();
      const origin = "http://127.0.0.1:" + server.httpServer.address().port;
      browser = spawn(
        binary,
        [
          "--headless=new",
          "--disable-gpu",
          "--no-first-run",
          "--remote-debugging-port=0",
          "--user-data-dir=" + dir,
          origin + "/__product-test.html",
        ],
        { windowsHide: true, stdio: "ignore" },
      );
      const page = await devtools(dir);
      socket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r) => socket.once("open", r));
      call = protocol(socket);
      socket.on("message", (b) => {
        const m = JSON.parse(b);
        if (m.method === "Runtime.exceptionThrown")
          errors.push(
            m.params.exceptionDetails.exception?.description ||
              m.params.exceptionDetails.text,
          );
      });
      await call("Runtime.enable");
      await call("Page.enable");
      // The startup target can advertise its URL while its document is still
      // about:blank on Windows. Navigate after attaching instead of relying on it.
      const navigation = await call("Page.navigate", { url: origin + "/__product-test.html" });
      assert.equal(navigation.errorText, undefined, navigation.errorText);
      const evaluate = async (expression) => {
        const r = await call("Runtime.evaluate", {
          expression,
          returnByValue: true,
        });
        if (r.exceptionDetails)
          throw Error(
            r.exceptionDetails.exception?.description ||
              r.exceptionDetails.text,
          );
        return r.result.value;
      };
      const until = async (expression) => {
        for (let i = 0; i < 150; i++) {
          if (await evaluate(expression)) return;
          await pause(50);
        }
        const visible = await evaluate('({url:location.href,ready:document.readyState,body:document.body.innerText.slice(0,1000)})');
        throw Error("UI pending: " + expression + " " + errors.join("|") + " " + JSON.stringify(visible));
      };
      const click = async (text) => {
        await until(`[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===${JSON.stringify(text)}&&!b.disabled)`);
        return evaluate(
          `[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===${JSON.stringify(text)}).click()`,
        );
      };
      await until('!!document.querySelector(".sidebar nav")');
      for (const route of [
        "/",
        "/portfolio",
        "/futures",
        "/futures/markets",
        "/futures/opportunities",
        "/futures/configuration",
        "/fx",
        "/fx/opportunities",
        "/fx/configuration",
      ]) {
        await evaluate(
          `document.querySelector('.sidebar nav a[href="${route}"]').click()`,
        );
        await until(
          '!!document.querySelector(".page-header h1")&&!document.querySelector(".loading-state")',
        );
        if (route === "/futures/opportunities")
          await until(`['Activas (2)','Ejecutadas (14)','No ejecutadas (38)'].every(t=>[...document.querySelectorAll('.segmented button')].some(b=>b.textContent.trim()===t))`);
        if (route === "/fx/opportunities")
          await until(`['Todas (84)','Ejecutables (25)','Finalizadas (52)'].every(t=>[...document.querySelectorAll('.segmented button')].some(b=>b.textContent.trim()===t))`);
        if (route === "/futures/markets") {
          assert.equal(await evaluate(`document.querySelector('.markets-table a').href`),'https://www.binance.com/es-AR/futures/BTCUSDT');
          assert.equal(await evaluate(`['65,50 / 100','45,65 / 100','En seguimiento'].every(t=>document.querySelector('.markets-table').textContent.includes(t))`),true);
          assert.deepEqual(await evaluate(`[...document.querySelectorAll('.markets-table th')].map(h=>h.textContent)`),['Contrato','Volumen','Régimen','Confianza','Puntaje','Estado']);
          assert.equal(await evaluate(`document.querySelector('.markets-table').textContent.includes('Tendencia alcista')`),true);
          assert.equal(await evaluate(`[...document.querySelectorAll('.card h2')].some(h=>h.textContent==='Seguimiento activo')`),false);
        }
        if (route.endsWith('/configuration'))
          assert.equal(await evaluate(`document.querySelector('main').textContent.includes('Referencia del campo')`),false);
        for (const width of [1920, 1440, 1280, 1024, 768, 390, 360]) {
          await call("Emulation.setDeviceMetricsOverride", {
            width,
            height: 900,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await pause(180);
          if (route === "/futures/markets" && width === 1920)
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('.markets-table td')).display==='table-cell'&&getComputedStyle(document.querySelector('.markets-table tbody tr:first-child')).borderBottomWidth==='1px'`),true);
          if (route === "/futures/markets" && width >= 768)
            assert.equal(await evaluate(`(()=>{const widths=[...document.querySelectorAll('.markets-table th')].map(h=>h.getBoundingClientRect().width);return Math.max(...widths)-Math.min(...widths)<2;})()`),true);
          assert.equal(
            await evaluate("document.documentElement.scrollWidth>innerWidth"),
            false,
            route + " overflow " + width,
          );
          assert.equal(
            await evaluate(
              'document.querySelector("main").scrollWidth>document.querySelector("main").clientWidth',
            ),
            false,
            route + " main overflow " + width,
          );
        }
        assert.equal(
          await evaluate(
            '/0\\.333333|FX Engine|First Start|V3 Pro/.test(document.querySelector("main").textContent)',
          ),
          false,
        );
      }
      await call("Emulation.setDeviceMetricsOverride", {
        width: 1440,
        height: 900,
        deviceScaleFactor: 1,
        mobile: false,
      });
      await evaluate(
        "[...document.querySelectorAll('.sidebar nav a')].find(a=>a.pathname==='/futures/configuration').click()",
      );
      await until(
        '!!document.querySelector("input[aria-label=\\\"Riesgo máximo por operación\\\"]")',
      );
      assert.equal(
        await evaluate(
          "document.querySelector('input[aria-label=\"Riesgo máximo por operación\"]').value",
        ),
        "0,5",
      );
      await evaluate(
        `document.querySelector('.sidebar nav a[href="/fx"]').click()`,
      );
      await click("PLAY FX");
      await until('!!document.querySelector("[role=dialog]")');
      await evaluate(
        '(()=>{const e=document.querySelector(".capital-input-row input");Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(e,"100,25");e.dispatchEvent(new Event("input",{bubbles:true}));})()',
      );
      assert.equal(
        await evaluate(
          'document.querySelectorAll("[role=dialog] input[type=checkbox]").length',
        ),
        0,
      );
      await click("Revisar preparación");
      await until(
        'document.body.textContent.includes("Condiciones de preparación verificadas")',
      );
      assert.equal(
        fx.policy.fundingAmount,
        100.25,
        "Spanish decimal input must keep its numeric amount",
      );
      await click("Iniciar FX PAPER");
      await until('!document.querySelector("[role=dialog]")');
      assert.equal(fx.state, "RUNNING");
      assert.equal(f.state, "STOPPED");
      await click("STOP");
      await until(
        '[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="PLAY FX")',
      );
      assert.equal(fx.state, "STOPPED");
      await pause(100);
      await click("PLAY FX");
      await click("LIVE · Real");
      await click("Revisar preparación");
      await until(
        'document.body.textContent.includes("Preparación de FX LIVE")',
      );
      assert.equal(
        await evaluate(
          '[...document.querySelectorAll("[role=dialog] button")].find(b=>b.textContent==="Iniciar FX LIVE").disabled',
        ),
        true,
      );
      for (const width of [1440, 768, 390, 360]) {
        await call("Emulation.setDeviceMetricsOverride", {
          width,
          height: 800,
          deviceScaleFactor: 1,
          mobile: width < 600,
        });
        await pause(180);
        assert.equal(
          await evaluate("document.documentElement.scrollWidth>innerWidth"),
          false,
        );
        assert.ok(
          await evaluate(
            'document.querySelector(".modal").getBoundingClientRect().bottom<=innerHeight',
          ),
        );
        assert.ok(
          await evaluate(
            'document.querySelector(".target-preview").getBoundingClientRect().height >= 90',
          ),
          "Inventory preview must not collapse inside the modal at " +
            width +
            ": " +
            (await evaluate(
              'JSON.stringify({target:document.querySelector(".target-preview").getBoundingClientRect().toJSON(),cells:[...document.querySelectorAll(".target-preview>div")].map(e=>e.getBoundingClientRect().toJSON())})',
            )),
        );
        assert.equal(
          await evaluate(
            '[...document.querySelectorAll(".target-preview > div")].filter(e=>e.getBoundingClientRect().height>=70).length',
          ),
          3,
        );
        if (process.env.QA_SCREENSHOT_DIR && [1440, 390].includes(width)) {
          const shot = await call("Page.captureScreenshot", { format: "png" });
          await writeFile(
            path.join(
              process.env.QA_SCREENSHOT_DIR,
              `live-preview-${width}.png`,
            ),
            Buffer.from(shot.data, "base64"),
          );
        }
      }
      await call("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      await until('!document.querySelector("[role=dialog]")');
      await evaluate('document.querySelector(".mobile-menu").click()');
      await until(
        'document.querySelector(".sidebar.open").getBoundingClientRect().left === 0',
      );
      assert.ok(
        await evaluate(
          'document.querySelector(".sidebar.open").getBoundingClientRect().left === 0',
        ),
      );
      await evaluate(
        "[...document.querySelectorAll('.sidebar nav a')].find(a=>a.pathname==='/portfolio').click()",
      );
      await until('!document.querySelector(".sidebar.open")');
      await evaluate(
        "[...document.querySelectorAll('.sidebar nav a')].find(a=>a.pathname==='/fx').click()",
      );
      blocked = true;
      await click("PLAY FX");
      await click("PAPER · Simulado");
      await click("Revisar preparación");
      await until('!!document.querySelector(".preflight-issue")');
      assert.match(
        await evaluate(
          'document.querySelector(".preflight-issue").textContent',
        ),
        /52 bps|52,00 bps/,
      );
      assert.ok(
        await evaluate(
          'document.querySelector(".preflight-issue h3").textContent.includes("costo")',
        ),
      );
      if (process.env.QA_SCREENSHOT_DIR) {
        const shot = await call("Page.captureScreenshot", { format: "png" });
        await writeFile(
          path.join(process.env.QA_SCREENSHOT_DIR, "blocked-preview-360.png"),
          Buffer.from(shot.data, "base64"),
        );
      }
      assert.equal(
        requests.filter((r) => r.path === "/api/engine/start").length,
        0,
      );
      assert.equal(
        requests.filter((r) => r.path === "/api/fx/start").length,
        1,
      );
      fx.state = "DEGRADED";
      fx.reason = "FX_LEDGER_MISMATCH";
      await call("Page.navigate", { url: origin + "/fx" });
      await until('!!document.querySelector(".error-state")');
      assert.ok(
        await evaluate(
          'document.querySelector(".error-state").textContent.includes("inventario propio")',
        ),
      );
      overviewError = true;
      await call("Page.navigate", { url: origin + "/" });
      await until('!!document.querySelector(".error-state")');
      assert.ok(
        await evaluate(
          'document.querySelector(".error-state").textContent.includes("base de datos")',
        ),
      );
      overviewError = false;
      overviewDelay = 1000;
      fx.state = "STOPPED";
      delete fx.reason;
      await call("Page.navigate", { url: origin + "/" });
      await until('!!document.querySelector(".loading-state")');
      await until('!!document.querySelector(".page-header")');
      overviewDelay = 0;
      f.mode = "LIVE";
      f.configured = true;
      f.positions = [1, 2, 3].map((id) => ({
        id,
        mode: "LIVE",
        settlementAsset: "USDT",
        managedByBot: id !== 3,
        external: id === 3,
        symbol: id === 3 ? "OUTSIDEUSDT" : "TEST" + id + "USDT",
        side: "LONG",
        margin: 10,
        strategy: id === 3 ? "IMPORTED" : "MEAN_REVERSION",
      }));
      await call("Page.navigate", { url: origin + "/futures" });
      await until('!!document.querySelector(".page-header")');
      await click("Cerrar posiciones propias");
      assert.equal(
        await evaluate('document.querySelectorAll(".modal tbody tr").length'),
        2,
      );
      assert.equal(
        await evaluate(
          '[...document.querySelectorAll(".modal button")].find(b=>b.textContent==="Confirmar cierre").disabled',
        ),
        true,
      );
      await click("Cerrar ventana");
      f.mode = "PAPER";
      f.positions = f.positions.map((p) => ({ ...p, mode: "PAPER" }));
      await call("Page.navigate", { url: origin + "/futures" });
      await until('!!document.querySelector(".page-header")');
      await click("Cerrar posiciones propias");
      await click("Confirmar cierre");
      await until('!!document.querySelector(".modal .error-state")');
      await click("Consultar estado");
      await until(
        'document.querySelector(".modal .error-state")?.textContent.includes("conexión segura")',
      );
      await click("Consultar estado");
      await until(
        'document.querySelector(".modal").textContent.includes("El cierre terminó")',
      );
      assert.equal(
        requests.filter(
          (r) => r.path === "/api/positions/close-all" && r.method === "POST",
        ).length,
        1,
      );
      assert.equal(
        requests.filter(
          (r) =>
            r.method === "POST" &&
            r.mode === "LIVE" &&
            [
              "/api/engine/start",
              "/api/fx/start",
              "/api/positions/close-all",
            ].includes(r.path),
        ).length,
        0,
      );
      await click("Cerrar ventana");
      f.state = "STOPPED";
      f.positions = [];
      f.configured = false;
      await evaluate(
        'document.querySelector("button[aria-label=\\\"Conexiones\\\"]").click()',
      );
      await until('!!document.querySelector("[role=dialog]")');
      assert.equal(
        await evaluate(
          '[...document.querySelectorAll(".modal button")].find(b=>b.textContent==="Enviar mensaje de prueba").disabled',
        ),
        true,
      );
      await call("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Escape",
        code: "Escape",
        windowsVirtualKeyCode: 27,
      });
      assert.deepEqual(errors, []);
      if (process.env.QA_SCREENSHOT_DIR) {
        for (const route of ["/", "/portfolio", "/fx", "/fx/configuration"]) {
          await call("Page.navigate", { url: origin + route });
          await until('!!document.querySelector(".page-header h1")');
          for (const width of [1440, 390]) {
            await call("Emulation.setDeviceMetricsOverride", {
              width,
              height: 1000,
              deviceScaleFactor: 1,
              mobile: width < 600,
            });
            await pause(250);
            const shot = await call("Page.captureScreenshot", {
              format: "png",
              captureBeyondViewport: true,
            });
            await writeFile(
              path.join(
                process.env.QA_SCREENSHOT_DIR,
                (route.replaceAll("/", "-") || "home") + "-" + width + ".png",
              ),
              Buffer.from(shot.data, "base64"),
            );
          }
        }
      }
    } finally {
      if (call) await call("Browser.close").catch(() => {});
      socket?.close();
      await server.close();
      if (browser?.exitCode == null)
        await Promise.race([
          new Promise((r) => browser.once("exit", r)),
          pause(10000),
        ]);
      assert.equal(path.dirname(path.resolve(dir)), path.resolve(os.tmpdir()));
      await rm(dir, {
        recursive: true,
        force: true,
        maxRetries: 10,
        retryDelay: 500,
      });
    }
  },
);
