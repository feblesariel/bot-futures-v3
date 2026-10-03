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
    const at=new Date().toISOString();
    const position={id:1,symbol:'BTCUSDT',mode:'PAPER',settlementAsset:'USDT',strategy:'TREND_PULLBACK',side:'LONG',status:'OPEN_PROTECTED',managedByBot:true,entryPrice:60000,currentPrice:60300,markPrice:60300,quantity:.01,remainingQuantity:.01,notional:600,margin:200,leverage:3,initialRiskUsd:12,plannedRiskUsd:12,stopPrice:58800,currentStop:58800,targetPrice:62640,unrealizedPnl:3,currentR:.25,fees:.27,funding:0,netPnl:-.27,openedAt:at,policySnapshot:p,thesis:{initialExecution:{entryPrice:60000,quantity:.01,notional:600,margin:200,leverage:3,riskUsd:12},opportunity:{strategy:'TREND_PULLBACK',regime:'TREND_UP',regimeConfidence:72,score:74,expectedRR:2.2,reasons:['Corrección observada y recuperación de momentum con estructura intacta.']}}};
    f.positions=[position];
    const op={id:7,symbol:'BTCUSDT',strategy:'TREND_PULLBACK',direction:'LONG',status:'EXECUTED',statusLabel:'Ejecutada',score:74,scoreMin:60,detectedAt:at,positionId:1,mode:'PAPER',settlementAsset:'USDT'};
    const opDetail={...op,conclusion:'Entrada ejecutada y protegida.',regime:{name:'TREND_UP',confidence:72},setupExplanation:position.thesis.opportunity.reasons,checklist:[{key:'structure',label:'Estructura intacta',state:'PASS'},{key:'confirmation',label:'Trigger confirmado',state:'PASS'}],tradePlan:{entry:60000,stop:58800,target:62640,rewardRisk:2.2,quantity:.01,notional:600,margin:200,leverage:3,riskUsd:12,riskPct:.24},timeline:[{key:'detected',title:'Tesis detectada',at},{key:'confirmed',title:'Confirmación conseguida',at},{key:'entry',title:'Entrada ejecutada',at}],technical:{code:'EXECUTED'}};
    const known=new Set(['/api/session','/api/overview','/api/config','/api/scanner','/api/decision-opportunities/counts','/api/decision-opportunities','/api/decision-opportunities/7','/api/positions/1','/api/portfolio','/api/history','/api/engine/start','/api/engine/stop']);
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
                if(!known.has(u.pathname)){res.statusCode=404;res.end('{}');return;}
                let value = { rows: [], total: 0, pages: 1 };
                if(u.pathname === '/api/positions/1') value={...position,...require('../../backend/src/services/position-history').projectPositionHistory(position,[],[],[])};
                if(u.pathname === '/api/decision-opportunities') value={rows:[op],total:1,pages:1};
                if(u.pathname === '/api/decision-opportunities/7') value=opDetail;
                if (u.pathname === "/api/session") value = {ok:true};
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
                    '<html lang="es"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module">import React from "react";import{createRoot}from"react-dom/client";import App from"/src/App.jsx";import"/src/style.css";createRoot(document.getElementById("root")).render(React.createElement(App));</script></html>',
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
        if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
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
        "/connections",
      ]) {
        await call("Page.navigate", { url: origin + route });
        await until('document.querySelectorAll(".sidebar nav a").length===6');
        await pause(500);
        if(['/configuration','/connections'].includes(route)) {
          await until('document.querySelectorAll("details").length>0');
          await evaluate('document.querySelectorAll("details").forEach(d=>d.open=true)');
        }
        await until('document.querySelectorAll(".sidebar nav a").length===6');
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
          if (['/','/opportunities'].includes(route)) {
            await until('[...document.querySelectorAll("button")].some(b=>b.textContent.trim()==="Detalle")');
            await evaluate('[...document.querySelectorAll("button")].find(b=>b.textContent.trim()==="Detalle").click()');
            await until('document.querySelector("[role=dialog]")?.innerText.includes("Apalancamiento")');
            assert.equal(await evaluate('document.querySelector("[role=dialog]").scrollWidth<=document.querySelector("[role=dialog]").clientWidth+2'),true,route+' detail overflow '+width);
            assert.equal(await evaluate('document.querySelector("[role=dialog]").innerText.includes("Apalancamiento")'),true,'leverage visible');
            if(process.env.QA_SCREENSHOT_DIR && [1440,390].includes(width)){const shot=await call('Page.captureScreenshot',{format:'png',captureBeyondViewport:true});await writeFile(path.join(process.env.QA_SCREENSHOT_DIR,(route==='/'?'position':'opportunity')+'-detail-'+width+'.png'),Buffer.from(shot.data,'base64'));}
            await evaluate('document.querySelector("[aria-label=Cerrar]").click()');
            await until('!document.querySelector("[role=dialog]")');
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
      assert.ok(requests.every(x=>known.has(x)),"No unknown API polling");
      console.log(
        "QA PASS: 6 pages x 6 widths, current configured mode, PAPER confirmation, public contract links",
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
