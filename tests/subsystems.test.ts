import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import WebSocket from "ws";

import {
  computeNormalizedPinchDistance,
  isHandOpenPose,
  mapHandGestureToOrbitZoom,
  normalizeVoiceTranscriptForChat,
  type Point3D,
} from "../src/client/hud/MultimodalHUDController.js";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { createMindscapeApp } from "../server.js";
import { compileHologramContract } from "../src/hologramCompiler.js";

function listenServer(
  app: ReturnType<typeof createMindscapeApp>["app"]
): Promise<{ server: http.Server; baseUrl: string; port: number }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}`, port });
    });
  });
}

function makeHandLandmarks(opts: { wrist: Point3D; pinchDist?: number; openPalm?: boolean }): Point3D[] {
  const { wrist, pinchDist = 0.14, openPalm = true } = opts;
  const lm: Point3D[] = Array.from({ length: 21 }, () => ({ x: wrist.x, y: wrist.y, z: 0 }));
  lm[0] = { ...wrist };
  // Thumb tip (4) & Index PIP/Tip (6, 8)
  lm[4] = { x: wrist.x - 0.05, y: wrist.y - 0.12, z: 0 };
  lm[6] = { x: wrist.x, y: wrist.y - 0.08, z: 0 };
  lm[8] = { x: lm[4].x + pinchDist, y: lm[4].y, z: 0 };

  const extMult = openPalm ? 0.22 : 0.04;
  // Middle (10->12), Ring (14->16), Pinky (18->20)
  lm[10] = { x: wrist.x + 0.02, y: wrist.y - 0.08, z: 0 };
  lm[12] = { x: wrist.x + 0.02, y: wrist.y - extMult, z: 0 };
  lm[14] = { x: wrist.x + 0.05, y: wrist.y - 0.07, z: 0 };
  lm[16] = { x: wrist.x + 0.05, y: wrist.y - extMult, z: 0 };
  lm[18] = { x: wrist.x + 0.08, y: wrist.y - 0.06, z: 0 };
  lm[20] = { x: wrist.x + 0.08, y: wrist.y - extMult, z: 0 };
  return lm;
}

test("CoreBrainMemory: SQLite shared state across 24 AIs and injection-safe queries", () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-sqlite-"));
  const mem = new CoreBrainMemory({ stateDir });
  try {
    const cadContract = compileHologramContract({
      userMessage: "Design a dual-servo drone bracket 20cm wide",
      spokenResponse: "B.A.R.F. compiled the dual-servo drone bracket assembly.",
      agentId: "barf",
    });
    mem.persistHologramContract(
      "session-alpha",
      "barf",
      "Design a dual-servo drone bracket 20cm wide",
      cadContract
    );

    const earthContract = compileHologramContract({
      userMessage: "Pin FUO Otuoke Bayelsa coordinates",
      spokenResponse: "V.I.S.I.O.N. locked FUO Otuoke Bayelsa on the globe.",
      agentId: "vision",
    });
    mem.persistHologramContract(
      "session-alpha",
      "vision",
      "Pin FUO Otuoke Bayelsa coordinates",
      earthContract
    );

    // Another specialist (Griot) reads the exact shared context
    const sharedTurns = mem.getSharedConversationHistory("session-alpha", 10);
    assert.ok(sharedTurns.length >= 4);
    assert.ok(sharedTurns.some((t) => t.selected_ai === "B.A.R.F."));
    assert.ok(sharedTurns.some((t) => t.selected_ai === "V.I.S.I.O.N."));

    const latestCoord = mem.getLatestSpatialCoordinate("session-alpha");
    assert.ok(latestCoord);
    assert.match(latestCoord.location_name, /Otuoke|Bayelsa/i);

    const cadList = mem.listCadAssemblies(5);
    assert.equal(cadList.length, 1);
    assert.ok(cadList[0].primitives.length > 0);

    // Parameterized SQLite injection attempt does not corrupt tables
    const sqliSession = "'; DROP TABLE conversation_turns; --";
    mem.recordConversationTurn({
      sessionId: sqliSession,
      agentId: "jarvis",
      selectedAI: "J.A.R.V.I.S.",
      activeEngine: "Core",
      role: "user",
      content: "Check perimeter diagnostics",
      hologramMode: "AI_CORE",
    });
    const summary = mem.getSummary();
    assert.ok(summary.turns >= 5);
    assert.equal(mem.getSharedConversationHistory(sqliSession, 5).length, 1);
  } finally {
    mem.close();
  }
});

test("CoreBrainMemory router: OnlineGemini -> LocalOllamaFallback -> OfflineDeterministic maintain V7 JSON parity", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-route-"));
  const mem = new CoreBrainMemory({ stateDir });
  try {
    // 1. Online Gemini Interactions mock
    const mockGeminiResponse = compileHologramContract({
      userMessage: "Analyze Otuoke weather globe telemetry",
      spokenResponse: "J.A.R.V.I.S. online telemetry synchronized for Otuoke.",
      agentId: "jarvis",
    });
    const onlineRes = await mem.routeCoreBrainInference({
      userMessage: "Analyze Otuoke weather globe telemetry",
      agentId: "jarvis",
      sessionId: "parity-session",
      geminiClient: {
        interactions: {
          create: async () => ({ output_text: JSON.stringify(mockGeminiResponse) }),
        },
      },
    });
    assert.equal(onlineRes.routeUsed, "online_gemini");
    assert.equal(onlineRes.online, true);
    assert.ok(onlineRes.contract.hologramMode);
    assert.ok(onlineRes.contract.spokenResponse);

    // 2. Online throws -> Local Ollama Fallback returns exact schema parity
    const mockOllamaContract = compileHologramContract({
      userMessage: "Build a 3D CAD titanium cube housing",
      spokenResponse: "B.A.R.F. compiled titanium cube housing offline via Ollama.",
      agentId: "barf",
    });
    const ollamaRes = await mem.routeCoreBrainInference({
      userMessage: "Build a 3d model titanium cube housing",
      agentId: "barf",
      sessionId: "parity-session",
      geminiClient: {
        interactions: {
          create: async () => {
            throw new Error("Simulated WAN disconnect");
          },
        },
      },
      ollamaFetch: (async () =>
        new Response(JSON.stringify({ message: { content: JSON.stringify(mockOllamaContract) } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })) as typeof fetch,
    });
    assert.equal(ollamaRes.routeUsed, "local_ollama");
    assert.equal(ollamaRes.online, false);
    assert.equal(ollamaRes.contract.hologramMode, "PROCEDURAL_3D_CAD");
    assert.deepEqual(
      Object.keys(onlineRes.contract).sort(),
      Object.keys(ollamaRes.contract).sort()
    );

    // 3. Both Gemini and Ollama offline -> deterministic fallback preserves identical contract keys
    const detRes = await mem.routeCoreBrainInference({
      userMessage: "Locate Lagos harbor coordinates",
      agentId: "heimdall",
      sessionId: "parity-session",
      geminiClient: {
        interactions: {
          create: async () => {
            throw new Error("Gemini offline");
          },
        },
      },
      ollamaFetch: (async () => {
        throw new Error("Local Ollama stopped");
      }) as typeof fetch,
    });
    assert.equal(detRes.routeUsed, "offline_deterministic");
    assert.equal(detRes.online, false);
    assert.deepEqual(
      Object.keys(onlineRes.contract).sort(),
      Object.keys(detRes.contract).sort()
    );
  } finally {
    mem.close();
  }
});

test("HardwareSyncBridge + WS /ws/hologram: Hub anomalies, Wearable fatigue, Cron alerts, and K.E.V.I.N. ASK_FIRST gate", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-hw-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-hw-state-"));
  const ctx = createMindscapeApp({
    workspaceDir: wsDir,
    stateDir,
    modelProvider: "mock",
    enableCron: false,
  });

  const { server, baseUrl, port } = await listenServer(ctx.app);
  const detachWs = ctx.attachWebSocketBridge(server);
  const wsClient = new WebSocket(`ws://127.0.0.1:${port}/ws/hologram`);

  const receivedEvents: Array<{ type?: string; event?: string; data?: Record<string, unknown> }> = [];
  await new Promise<void>((resolve, reject) => {
    wsClient.on("open", () => {
      wsClient.send(
        JSON.stringify({
          type: "register",
          device_id: "hud-test-display",
          platform: "web",
          label: "Test HUD",
          capabilities: ["hud_overlay"],
          permission_granted: true,
        })
      );
      resolve();
    });
    wsClient.on("error", reject);
  });
  wsClient.on("message", (raw) => {
    try {
      receivedEvents.push(JSON.parse(raw.toString()));
    } catch {
      // ignore non-json
    }
  });

  try {
    // 1. Hub anomaly triggers unsolicited U.L.T.R.O.N. WS hologram packet
    const hubRes = await fetch(`${baseUrl}/api/hub/telemetry`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        hub_id: "pi-workshop-hub",
        protocol: "matter",
        network_anomaly: true,
        packet_loss_pct: 42,
        devices: [
          {
            device_id: "zigbee-relay-02",
            label: "Workshop Breaker Relay",
            protocol: "zigbee",
            status: "online",
            anomaly_score: 0.94,
          },
        ],
      }),
    });
    assert.equal(hubRes.status, 200);
    const hubBody = (await hubRes.json()) as {
      anomaly_detected: boolean;
      proactive_alert: { hologram: { selectedAI: string } };
    };
    assert.equal(hubBody.anomaly_detected, true);
    assert.equal(hubBody.proactive_alert.hologram.selectedAI, "U.L.T.R.O.N.");

    // 2. Wearable SpO2/fatigue triggers T.A.D.A.S.H.I. proactive WS push
    const wearRes = await fetch(`${baseUrl}/api/wearable/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: "watch-series-test",
        mode: "lte_wifi_standalone",
        heart_rate_bpm: 132,
        spo2_pct: 89,
        fatigue_score: 0.85,
      }),
    });
    assert.equal(wearRes.status, 200);
    const wearBody = (await wearRes.json()) as {
      fatigue_detected: boolean;
      proactive_alert: { hologram: { selectedAI: string; spokenResponse: string } };
    };
    assert.equal(wearBody.fatigue_detected, true);
    assert.equal(wearBody.proactive_alert.hologram.selectedAI, "T.A.D.A.S.H.I.");
    assert.match(wearBody.proactive_alert.hologram.spokenResponse, /doctor/i);

    // 3. Scheduled cron tick pushes MISS MINUTES HologramState WS packet
    const cronAlert = await ctx.hardwareBridge.triggerScheduledCronCheck("unit_test_tick");
    assert.equal(cronAlert.hologram.selectedAI, "MISS MINUTES");

    // Give WS frames a brief tick to settle
    await new Promise((r) => setTimeout(r, 60));

    const hologramPushes = receivedEvents.filter(
      (e) => e.type === "sync_event" && e.event === "hologram_state"
    );
    assert.ok(hologramPushes.length >= 3);
    assert.ok(hologramPushes.some((p) => p.data?.trigger === "network_anomaly"));
    assert.ok(hologramPushes.some((p) => p.data?.trigger === "biometric_fatigue"));
    assert.ok(hologramPushes.some((p) => p.data?.trigger === "scheduled_cron"));

    // 4. K.E.V.I.N. MyApps permission gating
    const blockedBridge = await fetch(`${baseUrl}/api/myapps/permissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: "siri_bridge", app_name: "Siri", access_level: "TRUSTED" }),
    });
    assert.equal(blockedBridge.status, 400);

    await fetch(`${baseUrl}/api/myapps/permissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: "printer_node",
        app_name: "Workshop 3D Printer",
        access_level: "READ_ONLY",
      }),
    });
    const deniedWrite = await fetch(`${baseUrl}/api/myapps/permissions/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: "printer_node", action: "execute print job" }),
    });
    assert.equal(deniedWrite.status, 403);

    await fetch(`${baseUrl}/api/myapps/permissions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: "home_thermostat",
        app_name: "Living Room Thermostat",
        access_level: "ASK_FIRST",
      }),
    });
    const pausedExec = await fetch(`${baseUrl}/api/myapps/permissions/execute`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: "home_thermostat", action: "set temperature 22C" }),
    });
    assert.equal(pausedExec.status, 202);
    const pausedData = (await pausedExec.json()) as {
      status: string;
      confirmation_id: string;
      requiresUserConfirmation: boolean;
    };
    assert.equal(pausedData.status, "confirmation_required");
    assert.equal(pausedData.requiresUserConfirmation, true);

    const confirmRes = await fetch(`${baseUrl}/api/myapps/permissions/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation_id: pausedData.confirmation_id, approved: true }),
    });
    assert.equal(confirmRes.status, 200);
    const confirmBody = (await confirmRes.json()) as { record: { status: string } };
    assert.equal(confirmBody.record.status, "approved");

    // 5. /api/status + /api/core/memory expose live subsystem telemetry
    const statusRes = await fetch(`${baseUrl}/api/status`);
    const statusJson = (await statusRes.json()) as {
      hub_connected: boolean;
      wearable_connected: boolean;
      core_brain_mode: string;
    };
    assert.equal(statusJson.hub_connected, true);
    assert.equal(statusJson.wearable_connected, true);
    assert.ok(statusJson.core_brain_mode.length > 0);
  } finally {
    wsClient.close();
    detachWs();
    ctx.hardwareBridge.stop();
    ctx.coreMemory.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("MultimodalHUDController gesture math, voice normalization, and HUD telemetry DOM hooks", () => {
  // Pinch zoom delta
  const closePinch = makeHandLandmarks({ wrist: { x: 0.5, y: 0.6 }, pinchDist: 0.03, openPalm: false });
  assert.ok(computeNormalizedPinchDistance(closePinch) < 0.04);
  const zoomDelta = mapHandGestureToOrbitZoom({
    landmarks: closePinch,
    previousPinchDistance: 0.06,
  });
  assert.equal(zoomDelta.gesture, "pinch_zoom");
  assert.ok(zoomDelta.deltaZoom > 0);

  // Open hand orbit rotation
  const frame1 = makeHandLandmarks({ wrist: { x: 0.4, y: 0.5 }, pinchDist: 0.16, openPalm: true });
  const frame2 = makeHandLandmarks({ wrist: { x: 0.46, y: 0.47 }, pinchDist: 0.16, openPalm: true });
  assert.equal(isHandOpenPose(frame2), true);
  const orbitDelta = mapHandGestureToOrbitZoom({
    landmarks: frame2,
    previousWrist: frame1[0],
  });
  assert.equal(orbitDelta.gesture, "open_orbit");
  assert.notEqual(orbitDelta.deltaYaw, 0);
  assert.notEqual(orbitDelta.deltaPitch, 0);

  // Voice transcript normalizer targets /api/chat cleanly
  const voiceNorm = normalizeVoiceTranscriptForChat("  Zoom   Otuoke   Bayelsa  ");
  assert.equal(voiceNorm.submitText, "Zoom Otuoke Bayelsa");
  assert.equal(voiceNorm.isEmpty, false);
  assert.equal(voiceNorm.targetRoute, "/api/chat");

  // Verify live HUD markup wires all subsystem telemetry overlays and WS handler
  const hudHtml = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf-8");
  assert.match(hudHtml, /coreBrainHudBadge/);
  assert.match(hudHtml, /hubWearableHudBadge/);
  assert.match(hudHtml, /handGestureToggleBtn/);
  assert.match(hudHtml, /kevinConfirmBanner/);
  assert.match(hudHtml, /adjustCamera\(/);
  assert.match(hudHtml, /\/ws\/bridge/);
});
