import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { createMindscapeApp } from "../server.js";
import { resolveMindscapeRoute, stripLeadingWakeWord } from "../src/agent.js";

test("1. MINDSCAPE_DB_PATH persists memory across restart/reopen and /health reports boolean vault status", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-persist-db-"));
  const dbFile = path.join(tmpDir, "vision_core_memory.db");
  const prevDbPath = process.env.MINDSCAPE_DB_PATH;
  const prevVault = process.env.MINDSCAPE_VAULT_KEY;
  process.env.MINDSCAPE_DB_PATH = dbFile;
  process.env.MINDSCAPE_VAULT_KEY = "unit-test-vault-secret-value-never-log";

  let ctx1: ReturnType<typeof createMindscapeApp> | null = null;
  let ctx2: ReturnType<typeof createMindscapeApp> | null = null;
  let srv: http.Server | null = null;
  try {
    // Open via CoreBrainMemory directly using MINDSCAPE_DB_PATH
    const mem1 = new CoreBrainMemory();
    assert.equal(mem1.dbPath, dbFile);
    mem1.recordCoreMemory("primary", { key: "home_city", value: "Ilorin", source_face: "vision" });
    const d1 = mem1.getPersistenceDiagnostics();
    assert.equal(d1.db_path, dbFile);
    assert.equal(d1.db_writable, true);
    assert.equal(d1.persistent, true);
    assert.equal(d1.vault_configured, true);
    assert.ok(d1.memory_count >= 1);
    mem1.close();

    // Reopen fresh instance and verify persisted recall
    const mem2 = new CoreBrainMemory();
    const recalled = mem2.recallCoreMemories("primary", "home_city");
    assert.equal(recalled.length, 1);
    assert.equal(recalled[0].value, "Ilorin");
    mem2.close();

    // Verify /health exposes db_path, db_writable, memory_count, vault_configured boolean ONLY
    ctx1 = createMindscapeApp({ workspaceDir: tmpDir });
    srv = http.createServer(ctx1.app);
    await new Promise<void>((resolve) => srv!.listen(0, "127.0.0.1", () => resolve()));
    const port = (srv.address() as { port: number }).port;
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.db_path, dbFile);
    assert.equal(body.db_writable, true);
    assert.ok(Number(body.memory_count) >= 1);
    assert.equal(typeof body.vault_configured, "boolean");
    assert.equal(body.vault_configured, true);
    assert.ok(!JSON.stringify(body).includes("unit-test-vault-secret-value-never-log"));

    // Verify fresh server context reads same persisted memory count
    ctx1.systemWatchdog.stop();
    ctx1.hardwareBridge.stop();
    ctx1.coreMemory.close();
    ctx1 = null;

    ctx2 = createMindscapeApp({ workspaceDir: tmpDir });
    assert.ok(ctx2.coreMemory.recallCoreMemories("primary", "home_city")[0]?.value === "Ilorin");
  } finally {
    if (srv) await new Promise<void>((resolve) => srv!.close(() => resolve()));
    ctx1?.systemWatchdog.stop();
    ctx1?.hardwareBridge.stop();
    ctx1?.coreMemory.close();
    ctx2?.systemWatchdog.stop();
    ctx2?.hardwareBridge.stop();
    ctx2?.coreMemory.close();
    if (prevDbPath === undefined) delete process.env.MINDSCAPE_DB_PATH;
    else process.env.MINDSCAPE_DB_PATH = prevDbPath;
    if (prevVault === undefined) delete process.env.MINDSCAPE_VAULT_KEY;
    else process.env.MINDSCAPE_VAULT_KEY = prevVault;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("2. Greeting routing consistency: bare greetings stay on Vision, Natalie only on suit/forge/neuro-aesthetic or @natalie", () => {
  for (const greet of ["Hello", "Hi", "Hey", "How far"]) {
    assert.equal(resolveMindscapeRoute(greet, false).primary, "vision", `greeting "${greet}" should stay on vision`);
  }
  // Recall question must NOT route randomly to Natalie onboarding
  assert.equal(resolveMindscapeRoute("What do you know about me?", false).primary, "vision");

  // Natalie routes ONLY on clear suit/forge/neuro-aesthetic intent or explicit @natalie
  assert.equal(resolveMindscapeRoute("@natalie help me", false).primary, "natalie");
  assert.equal(resolveMindscapeRoute("design a neuro-aesthetic holographic suit", false).primary, "natalie");
  assert.equal(resolveMindscapeRoute("open the suit forge", false).primary, "natalie");
});

test("3. Voice STT diagnostics: wake words strip cleanly, Pidgin phrases route accurately, HUD has low-conf guard", async () => {
  // Wake word stripping
  assert.deepEqual(stripLeadingWakeWord("Vision, weather in Ilorin"), {
    wakeWord: "vision",
    cleaned: "weather in Ilorin",
  });
  assert.deepEqual(stripLeadingWakeWord("Hey Jarvis, check my tasks"), {
    wakeWord: "jarvis",
    cleaned: "check my tasks",
  });
  assert.deepEqual(stripLeadingWakeWord("Friday I dey fear no leave me"), {
    wakeWord: "friday",
    cleaned: "I dey fear no leave me",
  });

  // Wake word stripping must preserve deterministic stop commands
  assert.deepEqual(stripLeadingWakeWord("Vision stop"), {
    wakeWord: null,
    cleaned: "Vision stop",
  });

  // Pidgin & core voice commands route accurately after stripping wake word
  assert.equal(
    resolveMindscapeRoute(stripLeadingWakeWord("Vision I dey fear no leave me").cleaned, false).primary,
    "vision"
  );
  assert.equal(
    resolveMindscapeRoute(stripLeadingWakeWord("Hey Jarvis, check my tasks").cleaned, false).primary,
    "friday"
  );
  assert.equal(
    resolveMindscapeRoute(stripLeadingWakeWord("Friday, weather in Ilorin").cleaned, false).primary,
    "herbie"
  );

  // Wake word must NOT be stored as operator name fact & emotional Pidgin stays empathetic on Vision
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-wake-mem-"));
  const ctx = createMindscapeApp({ stateDir: tmpDir, workspaceDir: tmpDir });
  try {
    await ctx.agent.chat("Vision, call me Jarvis");
    assert.notEqual(ctx.memoryStore.getMemory("operator_name")?.value?.toLowerCase(), "jarvis");
    assert.notEqual(ctx.coreMemory.getUserProfile("primary")?.display_name?.toLowerCase(), "jarvis");

    const distressReply = await ctx.agent.chat("Vision, I dey fear no leave me");
    assert.match(distressReply, /I dey right here|no dey leave you|with you/i);
    assert.doesNotMatch(distressReply, /G\.R\.I\.O\.T\./i);
  } finally {
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    ctx.coreMemory.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // HUD exposes STT diagnostic bar + low-confidence/empty guard + wake-word strip
  const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.match(html, /id="voiceSttDiagBar"/);
  assert.match(html, /function updateVoiceSttDiag\(/);
  assert.match(html, /function stripHudWakeWord\(/);
  assert.match(html, /Didn't catch that — please repeat\./);
});

test("4. Hardware live readiness (mock ESP32 only): ack success, timeout unknown, offline honest, /api/hub/status enriched", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-hub-mock-"));
  const prevToken = process.env.VISION_BRIDGE_TOKEN;
  process.env.VISION_BRIDGE_TOKEN = "mock-bridge-token-test";
  const ctx = createMindscapeApp({ stateDir: tmpDir, workspaceDir: tmpDir });
  const srv = http.createServer(ctx.app);
  const detach = ctx.attachWebSocketBridge(srv);
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", () => resolve()));
  const port = (srv.address() as { port: number }).port;

  let ws: WebSocket | null = null;
  try {
    // Offline honest check
    const offlineRes = await ctx.wsHub.sendDeviceCommand({
      target: "esp32-lab-01",
      command: "led_on",
      timeoutMs: 120,
    });
    assert.equal(offlineRes, null);

    const statusOffline = await fetch(`http://127.0.0.1:${port}/api/hub/status`).then((r) => r.json()) as {
      bridge: { connected: boolean; last_ack_at: string | null; devices: unknown[]; auth_token_env: string };
      pending_confirmations: unknown[];
    };
    assert.equal(statusOffline.bridge.connected, false);
    assert.equal(statusOffline.bridge.last_ack_at, null);
    assert.equal(statusOffline.bridge.auth_token_env, "VISION_BRIDGE_TOKEN");
    assert.deepEqual(statusOffline.bridge.devices, []);
    assert.ok(Array.isArray(statusOffline.pending_confirmations));

    // Connect mock ESP32 client over WS
    ws = new WebSocket(`ws://127.0.0.1:${port}/ws/hologram?token=mock-bridge-token-test`);
    await new Promise<void>((resolve, reject) => {
      ws!.once("open", () => resolve());
      ws!.once("error", reject);
    });
    ws.send(
      JSON.stringify({
        type: "register",
        device_id: "esp32-lab-01",
        device_type: "esp32",
        label: "Mock ESP32 Bench",
        capabilities: ["gpio", "led"],
        permission_granted: true,
      })
    );
    await new Promise((r) => setTimeout(r, 80));

    // Ack success path
    ws.once("message", (raw) => {
      const msg = JSON.parse(String(raw));
      if (msg.type === "DEVICE_COMMAND" && msg.request_id) {
        ws!.send(
          JSON.stringify({
            type: "ack",
            request_id: msg.request_id,
            ok: true,
            action: msg.command,
            message: "Mock ESP32 GPIO toggled.",
          })
        );
      }
    });
    const ackOk = await ctx.wsHub.sendDeviceCommand({
      target: "esp32-lab-01",
      command: "led_on",
      timeoutMs: 500,
    });
    assert.equal(ackOk?.ok, true);
    assert.equal(ackOk?.dispatch_mode, "websocket_bridge_executed");

    // Verify /api/hub/status reports connected yes, last_ack_at set, and device listed
    const statusOnline = await fetch(`http://127.0.0.1:${port}/api/hub/status`).then((r) => r.json()) as {
      bridge: { connected: boolean; last_ack_at: string | null; last_ack_device_id: string | null; devices: Array<{ device_id: string }> };
    };
    assert.equal(statusOnline.bridge.connected, true);
    assert.ok(Boolean(statusOnline.bridge.last_ack_at));
    assert.equal(statusOnline.bridge.last_ack_device_id, "esp32-lab-01");
    assert.ok(statusOnline.bridge.devices.some((d) => d.device_id === "esp32-lab-01"));

    // Timeout path -> honest failure (no fake success)
    const ackTimeout = await ctx.wsHub.sendDeviceCommand({
      target: "esp32-lab-01",
      command: "relay_pulse",
      timeoutMs: 120,
    });
    assert.equal(ackTimeout?.ok, false);
    assert.equal(ackTimeout?.dispatch_mode, "websocket_ack_timeout");
  } finally {
    ws?.close();
    detach();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    ctx.coreMemory.close();
    if (prevToken === undefined) delete process.env.VISION_BRIDGE_TOKEN;
    else process.env.VISION_BRIDGE_TOKEN = prevToken;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
