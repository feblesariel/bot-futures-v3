import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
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
  "navigation, market presentation, controls and responsive layouts",
  { timeout: 120000 },
  async () => {
    const binary = await browserBinary();
    assert.ok(binary, "Local Edge/Chromium required");
    const dir = await mkdtemp(path.join(os.tmpdir(), "v3-ui-")),
      errors = [],
      requests = [];
    const p = require("../../backend/src/services/policy").factoryPolicy();
    const f = {
      mode: "PAPER",
      state: "STOPPED",
      configured: true,
      settlementAsset: "USDT",
      policy: { ...p, allocatedCapital: 1000 },
      capital: {
        botEquity: 1000,
        cashFreeCapital: 1000,
        reservedMargin: 0,
        openRisk: 0,
        accumulatedPnl: 0,
        dayNet: 0,
      },
      positions: [],
      finances: { selected: {} },
      scan: {
        counters: {
          universe: 600,
          eligible: 142,
          analyzed: 50,
          activeWatch: 10,
          opportunitiesInEvaluation: 2,
        },
      },
      market: { state: "NOT_INITIALIZED" },
      activity: [],
      system: {
        state: "OPERATIONAL",
        backend: "CONNECTED",
        database: "CONNECTED",
        credentials: {
          credentialsConfigured: false,
          credentialsState: "NOT_CONFIGURED",
        },
      },
    };
    const mp =
      require("../../backend/src/services/market-making/policy").defaults;
    const mm = {
      mode: "SHADOW",
      state: "STOPPED",
      running: false,
      policy: mp,
      revision: 1,
      incident: null,
      account: null,
      selected: null,
      quotes: [],
      markets: [],
      discovery: { observed: 0, candidates: 0 },
      health: { public: "STOPPED", book: "NOT_REQUIRED" },
    };
    f.marketMaking = mm;
    const mb = {
      valid: true,
      bid: 0.997,
      ask: 1.003,
      bidQty: 1000,
      askQty: 1000,
      bids: [[0.997, 1000]],
      asks: [[1.003, 1000]],
      at: Date.now(),
      eventAt: Date.now(),
    };
    const math = require("../../backend/src/services/market-making/math");
    const mf = math.fairValue(mb, null, mp, Date.now());
    mm.selected = {
      symbol: "USDCUSDT",
      base: "USDC",
      quote: "USDT",
      tick: 0.0001,
      step: 0.01,
      book: mb,
      fair: mf,
      quality: { volatilityBps: 1, toxicity: 5, averageMarkoutBps: -0.1 },
      plan: {
        edge: {
          grossEdgeBps: 60,
          makerFeesBps: 20,
          inventoryCostBps: 0,
          adverseSelectionBufferBps: 8,
          executionBufferBps: 2,
          expectedNetEdgeBps: 30,
          sustainableNetEdgeBps: 28,
        },
        inventoryPct: 50,
        skew: 0,
      },
      spreadStatistics: { median: 60, p10: 58, p90: 65 },
      reason: null,
    };
    mm.markets = [mm.selected];
    mm.account = {
      base: 500,
      quote: 460,
      baseAsset: "USDC",
      quoteAsset: "USDT",
      equity: 960,
      capitalUSD: 1000,
      netPnl: -40,
      grossSpreadCapture: 50,
      inventoryPnl: -80,
      fees: 10,
      reserved: 20,
      available: 940,
      valuationCurrent: true,
      maxDrawdownPct: 4,
    };
    mm.metrics = {
      observedMs: 120000,
      quotedMs: 60000,
      conservativeFills: 3,
      optimisticTouches: 8,
      partials: 1,
      cancels: 2,
      replacements: 2,
    };
    mm.discovery = { observed: 1, candidates: 14 };
    const quoteFixture={id:'qa-quote',mode:'SHADOW',symbol:'USDCUSDT',side:'BUY',status:'PARTIALLY_FILLED',price:.997,quantity:10,filledQuantity:2,createdAt:new Date().toISOString(),context:{fair:mf,edge:mm.selected.plan.edge,quoteAsset:'USDT',inventoryPct:50},simulation:{initialQueueAhead:1500},fills:[{id:'qa-fill',quantity:2,fee:.002,executedAt:new Date().toISOString(),markouts:{100:{bps:1},500:null,1000:{bps:-1},5000:{bps:2},30000:null}}]};
    const server = await createServer({
      root: path.resolve(import.meta.dirname, ".."),
      configFile: false,
      plugins: [
        (await import("@vitejs/plugin-react")).default(),
        {
          name: "fixture",
          configureServer(s) {
            s.middlewares.use(async (req, res, next) => {
              const u = new URL(req.url, "http://local");
              if (u.pathname.startsWith("/api/")) {
                requests.push(u.pathname);
                let value = { rows: [], total: 0, pages: 1 };
                if (u.pathname === "/api/market-making/config")
                  value = {
                    mode: mm.mode,
                    policy: mp,
                    revision: 1,
                    defaults: mp,
                    liveAvailable: false,
                  };
                if (u.pathname === "/api/market-making/metrics")
                  value = { markouts: {} };
                if (u.pathname === "/api/market-making/activity")
                  value={mode:mm.mode,rows:[quoteFixture],total:1,pages:1};
                if (u.pathname === "/api/overview")
                  value = { ...f, at: new Date().toISOString() };
                if (u.pathname === "/api/config")
                  value = {
                    mode: f.mode,
                    state: f.state,
                    settlementAsset: "USDT",
                    policy: f.policy,
                    factoryPolicy: p,
                    liveAvailable: false,
                    riskProfiles:
                      require("../../backend/src/services/risk-profiles")
                        .presets,
                    riskProfileLabels:
                      require("../../backend/src/services/risk-profiles")
                        .labels,
                  };
                if (u.pathname === "/api/scanner")
                  value = {
                    counters: f.scan.counters,
                    last: new Date(),
                    regimes: { BTCUSDT: { name: "TREND_UP" } },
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
                    ],
                  };
                if (u.pathname === "/api/decision-opportunities/counts")
                  value = { active: 2, executed: 14, notExecuted: 38 };
                if (u.pathname === "/api/engine/start") {
                  f.state = "RUNNING";
                  value = { state: f.state };
                }
                if (u.pathname === "/api/engine/stop") {
                  f.state = "STOPPED";
                  value = { state: f.state };
                }
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify(value));
                return;
              }
              if (
                !u.searchParams.has("html-proxy") &&
                (!u.pathname.includes(".") ||
                  u.pathname === "/__product-test.html")
              ) {
                if (
                  u.pathname.startsWith("/@") ||
                  u.pathname.startsWith("/node_modules")
                )
                  return next();
                res.setHeader("Content-Type", "text/html");
                res.end(
                  await s.transformIndexHtml(
                    u.pathname,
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
      const evaluate = async (expression) => {
        const r = await call("Runtime.evaluate", {
          expression,
          returnByValue: true,
        });
        if (r.exceptionDetails) throw Error(r.exceptionDetails.text);
        return r.result.value;
      };
      const until = async (expression) => {
        for (let i = 0; i < 150; i++) {
          if (await evaluate(expression)) return;
          await pause(50);
        }
        throw Error(
          "UI pending " +
            expression +
            " " +
            errors.join("|") +
            " " +
            (await evaluate("document.body.innerText.slice(0,1200)")),
        );
      };
      for (const route of [
        "/",
        "/portfolio",
        "/markets",
        "/opportunities",
        "/configuration",
        "/market-making",
        "/market-making/markets",
        "/market-making/activity",
        "/market-making/configuration",
      ]) {
        await call("Page.navigate", { url: origin + route });
        await until('document.querySelectorAll(".sidebar nav a").length===9');
        await pause(500);
        await until('document.querySelectorAll(".sidebar nav a").length===9');
        for (const width of [1920, 1440, 1280, 1024, 768, 390]) {
          await call("Emulation.setDeviceMetricsOverride", {
            width,
            height: 1000,
            deviceScaleFactor: 1,
            mobile: width < 600,
          });
          await pause(70);
          assert.equal(
            await evaluate(
              "document.documentElement.scrollWidth<=innerWidth+2",
            ),
            true,
            route + " overflow " + width,
          );
          assert.equal(
            await evaluate(
              'document.querySelector("main").scrollWidth<=document.querySelector("main").clientWidth+2',
            ),
            true,
            route + " main overflow " + width,
          );
          if (width === 390) {
            await evaluate(
              'document.querySelector(".mobile-menu").click()',
            );
            await pause(250);
            assert.equal(
              await evaluate(
                'document.querySelector(".sidebar").getBoundingClientRect().right<=innerWidth',
              ),
              true,
            );
            await evaluate(
              'document.querySelector(".sidebar-scrim").click()',
            );
            await pause(250);
            assert.equal(await evaluate('document.querySelector(".sidebar").getBoundingClientRect().right<=1'),true,'mobile drawer closes');
          }
          if (process.env.QA_SCREENSHOT_DIR && [1440, 390].includes(width)) {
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
        if (route === "/market-making/activity" || route === "/market-making") {
          await evaluate(route.endsWith('/activity') ? '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Detalle").click()' : '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="PLAY").click()');
          await until('!!document.querySelector("[role=dialog]")');
          assert.equal(await evaluate('document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth+2'),true,'Market Making modal fits mobile');
          await evaluate('document.querySelector("[aria-label=\\"Cerrar\\"]").click()');
          await until('!document.querySelector("[role=dialog]")');
        }
        if (route === "/market-making/configuration")
          assert.equal(
            await evaluate(
              '[...document.querySelectorAll("button")].find(b=>b.textContent.includes("LIVE · Bloqueado")).disabled',
            ),
            true,
          );
        if (route === "/markets")
          assert.equal(
            await evaluate('document.querySelector(".markets-table a").href'),
            "https://www.binance.com/es-AR/futures/BTCUSDT",
          );
      }
      await call("Page.navigate", { url: origin + "/" });
      await until('!!document.querySelector(".engine-card")');
      await evaluate(
        '[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="PLAY").click()',
      );
      await until('!!document.querySelector("[role=dialog]")');
      assert.equal(
        await evaluate(
          'document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth+2',
        ),
        true,
      );
      assert.deepEqual(errors, []);
      assert.ok(requests.includes("/api/scanner"));
      console.log(
        "QA PASS: 9 pages x 6 widths, independent modes, PAPER confirmation, public contract links",
      );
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
