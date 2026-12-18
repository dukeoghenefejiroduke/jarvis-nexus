import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";

import { createMindscapeApp } from "../server.js";
import { Agent, isStackTraceOrErrorLogPrompt, resolveMindscapeRoute } from "../src/agent.js";
import { BaseModelProvider, ChatMessage, ModelResponse, ToolDefinition } from "../src/models.js";

function listenWithWs(ctx: ReturnType<typeof createMindscapeApp>): Promise<{
  server: http.Server;
  baseUrl: string;
  port: number;
  detachWs: () => void;
}> {
  const server = http.createServer(ctx.app);
  const detachWs = ctx.attachWebSocketBridge(server);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, port, detachWs });
    });
  });
}

test("Production Bug 1: /ws/bridge attaches to httpServer, upgrades cleanly, returns 426 on HTTP GET, and HUD uses backoff capped at 5 failures", async () => {
  const serverSrc = fs.readFileSync(path.join(process.cwd(), "server.ts"), "utf8");
  const hudSrc = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");

  assert.match(serverSrc, /http\.createServer\(app\)/);
  assert.match(serverSrc, /attachWizeyWebSocketBridge\(httpServer,\s*wsHub\)/);
  assert.match(serverSrc, /httpServer\.listen\(/);
  assert.match(hudSrc, /Math\.min\(30000,\s*1000\s*\*\s*Math\.pow\(2,/);
  assert.match(hudSrc, /wsBridgeConsecutiveFailures\s*>=\s*5/);

  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug1-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug1-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl, port, detachWs } = await listenWithWs(ctx);

  let client: WebSocket | null = null;
  try {
    const httpGetRes = await fetch(`${baseUrl}/ws/bridge`);
    assert.equal(httpGetRes.status, 426);

    client = new WebSocket(`ws://127.0.0.1:${port}/ws/bridge`);
    const ws = client;
    const regAck = await new Promise<Record<string, unknown>>((resolve, reject) => {
      ws.on("open", () => {
        ws.send(
          JSON.stringify({
            type: "register",
            device_id: "browser-hud-1",
            platform: "web",
            label: "Primary Browser HUD",
            capabilities: ["hud_overlay"],
            permission_granted: true,
          })
        );
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
        if (msg.type === "registered") resolve(msg);
      });
      ws.on("error", reject);
    });
    assert.equal(regAck.device_id, "browser-hud-1");
  } finally {
    client?.terminate();
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
  }
});

test("Production Bug 2: MediaPipe Hand Tracking pins verified @0.10.21 CDN (no 0.10.22 404s) and serves /vendor/mediapipe fallback", async () => {
  const hudSrc = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  const ctrlSrc = fs.readFileSync(
    path.join(process.cwd(), "src/client/hud/MultimodalHUDController.tsx"),
    "utf8"
  );

  assert.equal(hudSrc.includes("@mediapipe/tasks-vision@0.10.22"), false);
  assert.equal(ctrlSrc.includes("@mediapipe/tasks-vision@0.10.22"), false);
  assert.ok(hudSrc.includes("@mediapipe/tasks-vision@0.10.21/vision_bundle.mjs"));
  assert.ok(hudSrc.includes("@mediapipe/tasks-vision@0.10.21/wasm"));
  assert.ok(ctrlSrc.includes("@mediapipe/tasks-vision@0.10.21/wasm"));

  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug2-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug2-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl, detachWs } = await listenWithWs(ctx);
  try {
    const bundleRes = await fetch(`${baseUrl}/vendor/mediapipe/vision_bundle.mjs`);
    assert.equal(bundleRes.status, 200);
  } finally {
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
  }
});

test("Production Bug 3: Stack traces / console errors never invoke web_fetch_extract and route directly to U. log forensics", async () => {
  const pastedConsoleError = [
    "WebSocket connection to 'wss://jarvis-nexus-8cz7.onrender.com/ws/bridge' failed:",
    "connectBrowserWsBridge @ (index):11564",
    "GET https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/+esm net::ERR_ABORTED 404 (Not Found)",
    "TypeError: Failed to fetch dynamically imported module: https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/+esm",
    "at toggleHandGestureTracking @ (index):12066",
  ].join("\n");

  assert.equal(isStackTraceOrErrorLogPrompt(pastedConsoleError), true);
  assert.equal(isStackTraceOrErrorLogPrompt("Fetch https://example.com and summarize it"), false);

  // Even though text contains 'tasks-vision' and 'jarvis-nexus', it must route to 'u' (not 'vision' or 'jarvis')
  const route = resolveMindscapeRoute(pastedConsoleError, false);
  assert.equal(route.primary, "u");

  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug3-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug3-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl, detachWs } = await listenWithWs(ctx);
  try {
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: pastedConsoleError }),
    });
    assert.equal(chatRes.status, 200);
    const body = (await chatRes.json()) as {
      active_agent: string;
      response: string;
      tool_activity: Array<{ tool: string }>;
    };
    assert.equal(body.active_agent, "u");
    const toolsUsed = body.tool_activity.map((t) => t.tool);
    assert.equal(toolsUsed.includes("web_fetch_extract"), false);
    assert.equal(toolsUsed.includes("web_workflow"), false);
    assert.equal(toolsUsed.includes("open_app_or_url"), false);
    assert.ok(toolsUsed.includes("zola_log_forensics"));
    assert.match(body.response, /Forensics|\/ws\/bridge|tasks-vision/i);

    // Also verify runtime guard blocks a misbehaving LLM that emits web_fetch_extract for a stack trace
    class RogueUrlProvider implements BaseModelProvider {
      private turns = 0;
      async generate(
        _messages: ChatMessage[],
        _systemPrompt: string,
        tools?: ToolDefinition[]
      ): Promise<ModelResponse> {
        this.turns++;
        // Verify web_fetch_extract is stripped from offered tools
        if (tools && tools.length > 0) {
          assert.equal(
            tools.some((t) => t.name === "web_fetch_extract"),
            false
          );
        }
        if (this.turns === 1) {
          return {
            content: null,
            tool_calls: [
              {
                id: "rogue_1",
                name: "web_fetch_extract",
                arguments: { url: "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22/+esm" },
              },
            ],
            provider_mode: "Test Rogue",
          };
        }
        return {
          content: "Analyzed the trace directly without fetching URLs.",
          tool_calls: [],
          provider_mode: "Test Rogue",
        };
      }
    }

    const rogueAgent = new Agent(new RogueUrlProvider(), ctx.toolRegistry, ctx.toolRegistry.contextManager, ctx.mindscape);
    const rogueOut = await rogueAgent.chat(pastedConsoleError);
    assert.match(rogueOut, /Analyzed the trace/i);
    assert.equal(
      rogueAgent.getLastToolExecutions().some((e) => e.tool === "web_fetch_extract"),
      false
    );
  } finally {
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
  }
});

test("Production Bug 4: Live Hub, Wearable, and WebSocket devices surface in 'how many devices are connected' and gate 'turn on my pc light'", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug4-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-bug4-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl, port, detachWs } = await listenWithWs(ctx);

  const pcWsClient = new WebSocket(`ws://127.0.0.1:${port}/ws/bridge`);
  pcWsClient.on("message", (raw) => {
    const msg = JSON.parse(raw.toString()) as { type?: string; request_id?: string; action?: string };
    if (msg.type === "command" && msg.request_id) {
      pcWsClient.send(
        JSON.stringify({
          type: "command_result",
          request_id: msg.request_id,
          ok: true,
          message: `PC Light Bridge switched '${msg.action}' successfully`,
        })
      );
    }
  });

  try {
    await new Promise<void>((resolve, reject) => {
      pcWsClient.on("open", () => {
        pcWsClient.send(
          JSON.stringify({
            type: "register",
            device_id: "pc_light",
            platform: "windows",
            label: "PC Desk Light Bridge",
            capabilities: ["turn_on", "turn_off"],
            permission_granted: true,
          })
        );
        resolve();
      });
      pcWsClient.on("error", reject);
    });
    await new Promise((r) => setTimeout(r, 40));

    // Seed Pi Hub Zigbee device + Wearable
    await fetch(`${baseUrl}/api/hub/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hub_id: "pi5-workshop-hub",
        protocol: "zigbee",
        devices: [{ device_id: "pc_desk_lamp", label: "PC Light", protocol: "zigbee", status: "online" }],
      }),
    });
    await fetch(`${baseUrl}/api/wearable/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ device_id: "watch-s9", mode: "bluetooth", heart_rate_bpm: 74, spo2_pct: 99 }),
    });

    // 1. Device inventory intent
    const countRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "how many devices are connected to u now?" }),
    });
    assert.equal(countRes.status, 200);
    const countJson = (await countRes.json()) as {
      active_agent: string;
      response: string;
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    assert.equal(countJson.active_agent, "mainframe");
    assert.equal(/don't have visibility|no visibility/i.test(countJson.response), false);
    assert.match(countJson.response, /PC Desk Light Bridge|pi5-workshop-hub|PC Light/i);
    const fleetExec = countJson.tool_activity.find((t) => t.tool === "mainframe_fleet_status");
    assert.ok(fleetExec);
    assert.ok(Number(fleetExec.result?.total_connected_devices ?? 0) >= 3);

    // 2. Unconfirmed hardware actuation triggers K.E.V.I.N. ASK_FIRST gate (never generic disclaimer)
    const lightRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "turn on my pc light" }),
    });
    assert.equal(lightRes.status, 200);
    const lightJson = (await lightRes.json()) as {
      active_agent: string;
      response: string;
      hardwareOrAppAction: { requiresUserConfirmation: boolean; triggered: boolean; targetAppOrDevice: string };
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    assert.equal(lightJson.active_agent, "wizey");
    assert.equal(lightJson.hardwareOrAppAction.requiresUserConfirmation, true);
    assert.equal(/don't have visibility/i.test(lightJson.response), false);
    const actExec = lightJson.tool_activity.find((t) => t.tool === "hardware_actuate_device");
    assert.ok(actExec);
    assert.equal(actExec.result?.status, "confirmation_required");

    // 3. Confirmed hardware actuation executes live over /ws/bridge
    const confirmLightRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "confirm turn on my pc light" }),
    });
    assert.equal(confirmLightRes.status, 200);
    const confirmJson = (await confirmLightRes.json()) as {
      response: string;
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    const confirmExec = confirmJson.tool_activity.find((t) => t.tool === "hardware_actuate_device");
    assert.ok(confirmExec);
    assert.equal(confirmExec.result?.bridge_executed, true);
    assert.match(confirmJson.response, /PC Light Bridge switched 'turn_on' successfully/i);
  } finally {
    pcWsClient.terminate();
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
  }
});
