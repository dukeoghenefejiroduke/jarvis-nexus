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

test("Cross-device Fix 1 & 2: /ws/bridge?query registers in HardwareSyncBridge, HTTP 3s polling fallback syncs commands/telemetry, and 'my phone battery' returns bound_device/android instead of PC 0%", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-xdev1-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-xdev1-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl, port, detachWs } = await listenWithWs(ctx);

  let androidWs: WebSocket | null = null;
  try {
    // 1. Query-string /ws/bridge upgrade registers Android in HardwareSyncBridge
    androidWs = new WebSocket(`ws://127.0.0.1:${port}/ws/bridge?device_id=android_s24&platform=android&label=Galaxy+S24`);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("WS open timeout")), 3000);
      androidWs!.on("open", () => {
        clearTimeout(t);
        resolve();
      });
      androidWs!.on("error", (err) => {
        clearTimeout(t);
        reject(err);
      });
    });
    await new Promise((r) => setTimeout(r, 40));

    const wsBound = ctx.hardwareBridge.getBoundDeviceTelemetry("android");
    assert.ok(wsBound);
    assert.equal(wsBound.device_id, "android_s24");
    assert.equal(wsBound.platform, "android");
    assert.equal(wsBound.online, true);

    // 2. Android reports 82% charging battery via HTTP telemetry heartbeat
    const hbRes = await fetch(`${baseUrl}/api/devices/android_s24/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        platform: "android",
        label: "Galaxy S24",
        battery: { level_pct: 82, charging: true },
        network: { online: true, effective_type: "4g", rtt_ms: 48 },
      }),
    });
    assert.equal(hbRes.status, 200);

    // 3. Query from Windows PC reporting 0% battery -> must return Android 82%, NOT PC 0%
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "what is my android battery?",
        device_telemetry: {
          device_id: "win_pc_1",
          platform: "windows",
          battery: { level_pct: 0, charging: false },
          network: { online: true, effective_type: "wifi", rtt_ms: 15 },
        },
      }),
    });
    assert.equal(chatRes.status, 200);
    const json = (await chatRes.json()) as {
      active_agent: string;
      response: string;
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    assert.equal(json.active_agent, "jarvis");
    assert.match(json.response, /82%/);
    assert.match(json.response, /bound_device\/android/);
    assert.equal(/\b0%/.test(json.response), false);
    const telExec = json.tool_activity.find((t) => t.tool === "get_device_telemetry");
    assert.ok(telExec);
    assert.equal(telExec.result?.target_device, "bound_device/android");

    // 4. Verify HTTP-polling command queue fallback works end-to-end
    const enqueueRes = await fetch(`${baseUrl}/api/devices/android/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "android", command: "torch", value: true }),
    });
    assert.equal(enqueueRes.status, 202);
    const pollRes = await fetch(`${baseUrl}/api/devices/android_s24/commands`);
    assert.equal(pollRes.status, 200);
    const pollJson = (await pollRes.json()) as {
      commands: Array<{ request_id: string; type: string; command: string; value: boolean }>;
    };
    assert.equal(pollJson.commands.length, 1);
    assert.equal(pollJson.commands[0].type, "DEVICE_COMMAND");
    assert.equal(pollJson.commands[0].command, "torch");
    assert.equal(pollJson.commands[0].value, true);

    const ackRes = await fetch(`${baseUrl}/api/devices/android_s24/commands/ack`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ request_id: pollJson.commands[0].request_id, ok: true, message: "Torch ON" }),
    });
    assert.equal(ackRes.status, 200);
  } finally {
    androidWs?.terminate();
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
  }
});

test("Cross-device Fix 3 & 4: PC-to-Android flashlight routes to bound_device/android with DEVICE_COMMAND torch dispatch, and password inputs use semantic forms", async () => {
  const hudSrc = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.match(hudSrc, /<form onsubmit="return false">[\s\S]{0,400}id="vaultPassphrase"/);
  assert.match(hudSrc, /<form onsubmit="return false"[^>]*>[\s\S]{0,160}id="ownerPinInput"/);
  assert.match(hudSrc, /<form onsubmit="return false">[\s\S]{0,160}id="lockOverlayPinInput"/);
  assert.match(hudSrc, /async setRemoteTorch\(wantOn\)/);
  assert.match(hudSrc, /facingMode:\s*'environment'/);
  assert.match(hudSrc, /applyConstraints\(\{\s*advanced:\s*\[\{\s*torch:\s*true\s*\}\]\s*\}\)/);
  assert.match(hudSrc, /msg\.type === 'DEVICE_COMMAND'/);

  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-xdev2-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-xdev2-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl, port, detachWs } = await listenWithWs(ctx);

  const receivedWsCommands: Array<Record<string, unknown>> = [];
  let androidWs: WebSocket | null = null;
  try {
    // 1. Unconfirmed turn on android flashlight -> confirmation_required for bound_device/android (NEVER Workshop Ambient Lights)
    const gateRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "turn on my android flashlight" }),
    });
    assert.equal(gateRes.status, 200);
    const gateJson = (await gateRes.json()) as {
      active_agent: string;
      response: string;
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    assert.equal(gateJson.active_agent, "wizey");
    assert.equal(/Workshop Ambient Lights/i.test(gateJson.response), false);
    assert.match(gateJson.response, /bound_device\/android/);
    assert.match(gateJson.response, /android_torch_on/);
    const gateExec = gateJson.tool_activity.find((t) => t.tool === "hardware_actuate_device");
    assert.ok(gateExec);
    assert.equal(gateExec.result?.status, "confirmation_required");

    // 2. Connect live Android WS client listening for DEVICE_COMMAND
    androidWs = new WebSocket(`ws://127.0.0.1:${port}/ws/bridge`);
    const ws = androidWs;
    ws.on("message", (raw) => {
      const msg = JSON.parse(raw.toString()) as Record<string, unknown>;
      if (msg.type === "DEVICE_COMMAND") {
        receivedWsCommands.push(msg);
        ws.send(
          JSON.stringify({
            type: "ack",
            request_id: msg.request_id,
            device_id: "android_pixel",
            ok: true,
            message: `Android rear camera flashlight turned ${msg.value ? "ON" : "OFF"} on android_pixel.`,
          })
        );
      }
    });
    await new Promise<void>((resolve, reject) => {
      ws.on("open", () => {
        ws.send(
          JSON.stringify({
            type: "register",
            device_id: "android_pixel",
            platform: "android",
            label: "Pixel Android",
            capabilities: ["torch", "camera"],
            permission_granted: true,
          })
        );
        resolve();
      });
      ws.on("error", reject);
    });
    await new Promise((r) => setTimeout(r, 40));

    // 3. Confirmed turn on android flashlight dispatches exact DEVICE_COMMAND packet over WS
    const onRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "confirm turn on my android flashlight" }),
    });
    assert.equal(onRes.status, 200);
    const onJson = (await onRes.json()) as {
      response: string;
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    assert.equal(receivedWsCommands.length, 1);
    assert.equal(receivedWsCommands[0].type, "DEVICE_COMMAND");
    assert.equal(receivedWsCommands[0].target, "android");
    assert.equal(receivedWsCommands[0].command, "torch");
    assert.equal(receivedWsCommands[0].value, true);
    assert.match(onJson.response, /turned ON/i);

    // 4. Turn off android flashlight dispatches torch: false without friction
    const offRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "turn off my android flashlight" }),
    });
    assert.equal(offRes.status, 200);
    assert.equal(receivedWsCommands.length, 2);
    assert.equal(receivedWsCommands[1].type, "DEVICE_COMMAND");
    assert.equal(receivedWsCommands[1].command, "torch");
    assert.equal(receivedWsCommands[1].value, false);
  } finally {
    androidWs?.terminate();
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
  }
});

