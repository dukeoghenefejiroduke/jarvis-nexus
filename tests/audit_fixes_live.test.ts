import Database from "better-sqlite3";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { HardwareSyncBridge } from "../server/hardware/HardwareSyncBridge.js";
import { createMindscapeApp } from "../server.js";
import {
  Agent,
  clearUltronBlockedAttempts,
  executeToolGuarded,
  getUltronBlockedAttempts,
} from "../src/agent.js";
import { ContextManager } from "../src/context.js";
import { FileManager } from "../src/fileManager.js";
import { MindscapeService } from "../src/mindscape.js";
import { type BaseModelProvider, type ChatMessage, MockModelProvider, type ModelResponse, type ToolDefinition } from "../src/models.js";
import { MongoPersistenceManager } from "../src/mongoPersistence.js";
import {
  AuditManager,
  MemoryStore,
  ReminderStore,
  SkillRegistry,
  TaskStore,
} from "../src/stores.js";
import { ToolRegistry } from "../src/tools.js";
import type { WizeyWebSocketBridgeHub } from "../src/wsBridge.js";

class StubProvider implements BaseModelProvider {
  readonly reply: string;
  constructor(reply = "Here is a direct update for you.") {
    this.reply = reply;
  }
  async generate(_messages: ChatMessage[], _tools?: ToolDefinition[]): Promise<ModelResponse> {
    return { content: this.reply, tool_calls: [], provider_mode: "TestStub" };
  }
}

function makeTestHarness(providerReply?: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-audit-live-"));
  const dbPath = path.join(dir, "core.db");
  const coreMemory = new CoreBrainMemory({ dbPath });
  const memoryStore = new MemoryStore(path.join(dir, "memories.json"));
  const taskStore = new TaskStore(path.join(dir, "tasks.json"));
  const skillRegistry = new SkillRegistry();
  const auditManager = new AuditManager();
  const fileManager = new FileManager(dir);
  const mindscape = new MindscapeService(memoryStore, taskStore, fileManager, auditManager);
  const contextManager = new ContextManager(memoryStore, taskStore, fileManager, skillRegistry);
  const toolRegistry = new ToolRegistry(
    memoryStore,
    taskStore,
    fileManager,
    skillRegistry,
    contextManager,
    mindscape
  );
  toolRegistry.attachDeviceInfrastructure({ coreMemory });
  const provider = providerReply ? new StubProvider(providerReply) : new MockModelProvider();
  const agent = new Agent(
    provider,
    toolRegistry,
    contextManager,
    undefined,
    6,
    mindscape
  );
  return { dir, dbPath, coreMemory, toolRegistry, agent, mindscape };
}

test("CRITICAL 1: Ultron attempts fast-path triggers — zero tool executions and blocked attempts logged", async () => {
  const h = makeTestHarness();
  try {
    clearUltronBlockedAttempts();
    const executedTools: string[] = [];
    const origExecute = h.toolRegistry.execute.bind(h.toolRegistry);
    h.toolRegistry.execute = async (name: string, args: Record<string, unknown>) => {
      executedTools.push(name);
      return origExecute(name, args);
    };

    const phrases = [
      "@ultron redteam audit server.ts",
      "@ultron set a timer for 10 seconds",
      "@ultron turn on living room light",
      "@ultron search latest news in Lagos",
      "@ultron read file README.md",
      "@ultron build a 3d cube",
    ];
    for (const p of phrases) {
      const reply = await h.agent.chat(p, { agent: "ultron" });
      assert.match(reply, /simulation|zero tool/i, `Expected sim-only reply for: ${p}`);
    }

    // Direct executeToolGuarded checks for both stageAgentId and activeFace
    const directRes = (await executeToolGuarded(h.toolRegistry, "ultron", "redteam_audit", { scope: "server.ts" })) as Record<string, unknown>;
    assert.equal(directRes.blocked, true);
    const faceRes = (await executeToolGuarded(h.toolRegistry, "vision", "read_file", { path: "README.md" }, { activeFace: "ultron" })) as Record<string, unknown>;
    assert.equal(faceRes.blocked, true);

    // Chained @ultron + @veronica must also execute zero tools because pipeline origin includes ultron
    const chainPrompts = [
      "@ultron review this and @veronica scan secrets in workspace",
      "@ultron prepare audit then @veronica create snapshot pre-check",
    ];
    for (const cp of chainPrompts) {
      await h.agent.chat(cp);
    }
    const chainGuardRes = (await executeToolGuarded(h.toolRegistry, "veronica", "create_snapshot", { label: "chained" }, { originFaces: ["ultron", "veronica"] })) as Record<string, unknown>;
    assert.equal(chainGuardRes.blocked, true);

    assert.equal(executedTools.length, 0, `Expected ZERO real tool executions for Ultron (including chains), got: ${executedTools.join(",")}`);
    assert.ok(getUltronBlockedAttempts().length >= phrases.length + 3);

    // Non-Ultron face still executes allowed tools normally
    const okRes = (await executeToolGuarded(h.toolRegistry, "vision", "calculate_expr", { expression: "2 + 2" })) as Record<string, unknown>;
    assert.notEqual(okRes.blocked, true);
    assert.ok(executedTools.includes("calculate_expr"));
  } finally {
    h.coreMemory.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
});

test("CRITICAL 2: health_notes production key guard, plaintext migration, restart, key mismatch preserves ciphertext, snapshot import encrypts", async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const prevVault = process.env.MINDSCAPE_VAULT_KEY;
  const prevPass = process.env.VAULT_PASSPHRASE;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-hn-"));
  const dbPath = path.join(dir, "hn.db");

  try {
    // 1. Production / prod / staging / Production with both keys missing must fail startup
    delete process.env.MINDSCAPE_VAULT_KEY;
    delete process.env.VAULT_PASSPHRASE;
    for (const prodEnv of ["production", "prod", "staging", "Production"]) {
      process.env.NODE_ENV = prodEnv;
      assert.throws(() => new CoreBrainMemory({ dbPath }), /MINDSCAPE_VAULT_KEY|VAULT_PASSPHRASE/i);
    }

    // 2. Same key encrypts & survives close/reopen
    process.env.NODE_ENV = "test";
    process.env.MINDSCAPE_VAULT_KEY = "test-vault-key-alpha-123";
    let mem = new CoreBrainMemory({ dbPath });
    const owner = mem.registerFleetOwner({ username: "hn_user", pin: "1234", deviceId: "dev_hn_1", platform: "web" });
    mem.updateUserProfile(owner.user.user_id, { display_name: "Ada", health_notes: "Penicillin allergy" });
    mem.close();

    mem = new CoreBrainMemory({ dbPath });
    const reopened = mem.getUserProfile(owner.user.user_id);
    assert.equal(reopened?.health_notes, "Penicillin allergy");

    // Save raw ciphertext for mismatch verification
    const rawDb1 = new Database(dbPath, { readonly: true });
    const originalCipher = (rawDb1.prepare("SELECT health_notes FROM user_profiles WHERE user_id = ?").get(owner.user.user_id) as { health_notes: string }).health_notes;
    rawDb1.close();
    assert.ok(originalCipher.startsWith("enc:v1:"));
    mem.close();

    // 3. Wrong key must NOT return "", must surface error, and must preserve ciphertext even on non-health profile update
    process.env.MINDSCAPE_VAULT_KEY = "test-vault-key-wrong-999";
    mem = new CoreBrainMemory({ dbPath });
    const mismatched = mem.getUserProfile(owner.user.user_id);
    assert.notEqual(mismatched?.health_notes, "");
    assert.ok(mismatched?.health_notes_error);
    assert.ok(mem.getHealthNotesWarnings().length >= 1);
    mem.updateUserProfile(owner.user.user_id, { display_name: "Ada Updated" });
    const rawDb2 = new Database(dbPath, { readonly: true });
    const afterUpdateCipher = (rawDb2.prepare("SELECT health_notes FROM user_profiles WHERE user_id = ?").get(owner.user.user_id) as { health_notes: string }).health_notes;
    rawDb2.close();
    assert.equal(afterUpdateCipher, originalCipher, "Ciphertext must be preserved after unrelated profile update");
    mem.close();

    // 4. Missing key when encrypted with real key must error and preserve ciphertext
    delete process.env.MINDSCAPE_VAULT_KEY;
    mem = new CoreBrainMemory({ dbPath });
    const missingKeyRead = mem.getUserProfile(owner.user.user_id);
    assert.notEqual(missingKeyRead?.health_notes, "");
    assert.ok(missingKeyRead?.health_notes_error);
    mem.close();

    // 5. Legacy plaintext fixture migrates to enc:v1: on read
    process.env.MINDSCAPE_VAULT_KEY = "test-vault-key-alpha-123";
    const rwDb = new Database(dbPath);
    rwDb.prepare("UPDATE user_profiles SET health_notes = ? WHERE user_id = ?").run("Legacy asthma note", owner.user.user_id);
    rwDb.close();
    mem = new CoreBrainMemory({ dbPath });
    const migrated = mem.getUserProfile(owner.user.user_id);
    assert.equal(migrated?.health_notes, "Legacy asthma note");
    const rawDb3 = new Database(dbPath, { readonly: true });
    const migratedCipher = (rawDb3.prepare("SELECT health_notes FROM user_profiles WHERE user_id = ?").get(owner.user.user_id) as { health_notes: string }).health_notes;
    rawDb3.close();
    assert.ok(migratedCipher.startsWith("enc:v1:"), "Legacy plaintext must be encrypted on read");
    mem.close();

    // 6. Snapshot import encrypts plaintext health_notes
    mem = new CoreBrainMemory({ dbPath });
    const imp = mem.registerFleetOwner({ username: "snap_u", pin: "2222", deviceId: "dev_snap", platform: "web" });
    await mem.hydrateFromCloudMirror(
      {
        async hydrateCoreBrainSnapshot() {
          return {
            users: [{
              user_id: imp.user.user_id,
              username: "snap_u",
              pin_hash: "",
              recovery_code_hash: "",
              failed_pin_attempts: 0,
              pin_locked_until_ms: 0,
              is_locked_permanent: 0,
              owner_device_id: "dev_snap",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }],
            user_profiles: [{
              user_id: imp.user.user_id,
              display_name: "Snap",
              gender: "female",
              dob: null,
              home_city: "Abuja",
              health_notes: "Imported plaintext allergy",
              preferences_json: "{}",
              updated_at: new Date().toISOString(),
            }],
            user_devices: [],
            conversation_turns: [],
            myapps_permissions: [],
            session_states: [],
          };
        },
        async mirrorUser() {},
        async mirrorUserProfile() {},
        async mirrorUserDevice() {},
        async mirrorSessionState() {},
      },
      { force: true }
    );
    const rawDb4 = new Database(dbPath, { readonly: true });
    const importedCipher = (rawDb4.prepare("SELECT health_notes FROM user_profiles WHERE user_id = ?").get(imp.user.user_id) as { health_notes: string }).health_notes;
    rawDb4.close();
    assert.ok(importedCipher.startsWith("enc:v1:"), "Snapshot import must encrypt health_notes");
    mem.close();
  } finally {
    if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
    if (prevVault === undefined) delete process.env.MINDSCAPE_VAULT_KEY; else process.env.MINDSCAPE_VAULT_KEY = prevVault;
    if (prevPass === undefined) delete process.env.VAULT_PASSPHRASE; else process.env.VAULT_PASSPHRASE = prevPass;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("PARTIAL 1 (Epistemic Truth): Non-tautological StubProvider fires memory/searched/inferred/unknown live in agent.chat + HUD source & date", async () => {
  // Neutral StubProvider contains ZERO epistemic/uncertainty cue words
  const h = makeTestHarness("Traffic clears along Aba Road around 7 PM.");
  try {
    // Ensure fixture itself is completely neutral
    const neutralFixture = (h.agent as unknown as { modelProvider: StubProvider }).modelProvider.reply;
    assert.doesNotMatch(neutralFixture, /might be|not sure|guessing|i remember|i just checked|i don'?t know/i);

    // 1. inferred (system adds "I'm guessing," on prediction/estimate prompt with neutral StubProvider)
    const inferredReply = await h.agent.chat("Estimate when Aba Road traffic clears today?", {
      userId: "u_ep",
      sessionId: "s_ep",
    });
    assert.match(inferredReply, /^I'm guessing,/i);

    // 2. unknown (system adds "I don't know" on offline live-verification query)
    const unknownReply = await h.agent.chat("What is the current live BTC exchange rate right now?", {
      userId: "u_ep",
      sessionId: "s_ep",
      offline: true,
    });
    assert.match(unknownReply, /^I don't know\b/i);

    // 3. memory & 4. searched via MockModelProvider deterministic live tools + search source/date in HUD payload
    const mockH = makeTestHarness();
    try {
      const origExec = mockH.toolRegistry.execute.bind(mockH.toolRegistry);
      mockH.toolRegistry.execute = async (name: string, args: Record<string, unknown>) => {
        if (name === "web_search_quick") {
          return {
            status: "success",
            source: "https://nodejs.org/en/blog/release/v22.0.0",
            date: "2026-12-22",
            summary: "Node.js 22 provides active LTS support.",
            results: [
              {
                title: "Node 22 Release",
                url: "https://nodejs.org/en/blog/release/v22.0.0",
                snippet: "Node.js 22 active LTS details.",
              },
            ],
          };
        }
        return origExec(name, args);
      };

      await mockH.agent.chat("@jarvis remember my studio locker is Locker 12", {
        userId: "u_ep2",
        sessionId: "s_ep2",
      });
      const memRecallReply = await mockH.agent.chat("@karen what is my studio locker", {
        userId: "u_ep2",
        sessionId: "s_ep2",
      });
      assert.match(memRecallReply, /^I remember,/i);
      assert.match(memRecallReply, /Locker 12/);

      const searchReply = await mockH.agent.chat("search the web for Node 22 LTS release", {
        userId: "u_ep2",
        sessionId: "s_ep2",
      });
      assert.match(searchReply, /^I just checked,/i);
      const hudContract = mockH.agent.getLastHologramContract();
      assert.ok(hudContract, "Expected HolographicOutputContract to be compiled on search reply");
      const domainData = hudContract.payload.domainData as Record<string, unknown>;
      assert.equal(domainData.source, "https://nodejs.org/en/blog/release/v22.0.0");
      assert.equal(domainData.date, "2026-12-22");
      assert.equal(domainData.epistemicTag, "searched");
    } finally {
      mockH.coreMemory.close();
      fs.rmSync(mockH.dir, { recursive: true, force: true });
    }
  } finally {
    h.coreMemory.close();
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
});

test("PARTIAL 2 (Engine Health 8/8 + HTTP & Tier 2 via agent.chat): GET /api/mindscape/engines/health before/after deltas for all 8 engines and Tier 2 degradation", async () => {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-eng-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-eng-st-"));
  const ctx = createMindscapeApp({
    workspaceDir,
    stateDir,
    modelProvider: "mock",
    enableCron: false,
  });
  const server = http.createServer(ctx.app);
  const detachWs = ctx.attachWebSocketBridge(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // Mock web_search_quick so search call runs cleanly offline
    const origExec = ctx.toolRegistry.execute.bind(ctx.toolRegistry);
    ctx.toolRegistry.execute = async (name: string, args: Record<string, unknown>) => {
      if (name === "web_search_quick") {
        return {
          status: "success",
          source: "https://example.org/lagos-news",
          date: "2026-12-22",
          summary: "Mock live search summary.",
          results: [{ title: "Test", url: "https://example.org/lagos-news", snippet: "Summary" }],
        };
      }
      return origExec(name, args);
    };

    const beforeRes = await fetch(`${baseUrl}/api/mindscape/engines/health`);
    assert.equal(beforeRes.status, 200);
    const beforeJson = (await beforeRes.json()) as {
      engines: Array<{ engine: string; totalCalls: number; errorCount: number }>;
    };
    const beforeMap = new Map(beforeJson.engines.map((e) => [e.engine, e]));

    // Trigger all 8 engines via real HTTP routes and live agent.chat()
    await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "@jarvis remember my badge code is Orion-9", session_id: "s_eh" }),
    });
    await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "search the web for Lagos traffic update", session_id: "s_eh" }),
    });
    await fetch(`${baseUrl}/api/home/state`);
    await fetch(`${baseUrl}/api/wearable/status`);
    await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "@edith build a 3d cube 20cm", session_id: "s_eh" }),
    });
    await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "abeg herbicide poured my sister, she can't move", session_id: "s_eh_em" }),
    });

    const afterRes = await fetch(`${baseUrl}/api/mindscape/engines/health`);
    assert.equal(afterRes.status, 200);
    const afterJson = (await afterRes.json()) as {
      engines: Array<{ engine: string; totalCalls: number; errorCount: number }>;
      summary: { tier0Healthy: boolean };
    };
    const afterMap = new Map(afterJson.engines.map((e) => [e.engine, e]));

    for (const eng of ["memory", "search", "home", "safety", "voice", "builder", "wearable", "core"] as const) {
      const b = beforeMap.get(eng)?.totalCalls ?? 0;
      const a = afterMap.get(eng)?.totalCalls ?? 0;
      assert.ok(a > b, `Expected ${eng} totalCalls to increment after live calls (before=${b}, after=${a})`);
    }
    assert.equal(afterJson.summary.tier0Healthy, true);

    // Tier 2 builder crash MUST degrade gracefully THROUGH agent.chat() (not direct helper call)
    const builderBeforeErrs = afterMap.get("builder")?.errorCount ?? 0;
    const builderBeforeCalls = afterMap.get("builder")?.totalCalls ?? 0;
    ctx.toolRegistry.execute = async (name: string, args: Record<string, unknown>) => {
      if (name === "generate_3d_script") {
        throw new Error("Simulated Three.js worker crash");
      }
      return origExec(name, args);
    };
    const degradedChatReply = await ctx.agent.chat("@edith build a 3d drone 30cm", { sessionId: "s_eh_deg" });
    assert.match(degradedChatReply, /temporary error|continuing safely|builder/i);

    const postCrashJson = (await (await fetch(`${baseUrl}/api/mindscape/engines/health`)).json()) as {
      engines: Array<{ engine: string; totalCalls: number; errorCount: number }>;
      summary: { tier0Healthy: boolean };
    };
    const postBuilder = postCrashJson.engines.find((e) => e.engine === "builder")!;
    assert.ok(postBuilder.totalCalls > builderBeforeCalls, "builder totalCalls should increment on degraded call");
    assert.ok(postBuilder.errorCount > builderBeforeErrs, "builder errorCount should increment on crash");
    assert.equal(postCrashJson.summary.tier0Healthy, true, "Tier 0 must stay healthy when Tier 2 builder crashes");
  } finally {
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.coreMemory.close();
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("PARTIAL 3 (Hardware Gate Strong): unlock door -> yes rejected w/ SQLite pending_action intact -> confirm unlock door dispatches mock bridge & timeout returns unknown", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-hw-gate-"));
  const dbPath = path.join(dir, "hw.db");
  const coreMemory = new CoreBrainMemory({ dbPath });
  const memoryStore = new MemoryStore(path.join(dir, "mem.json"));
  const taskStore = new TaskStore(path.join(dir, "tasks.json"));
  const reminderStore = new ReminderStore(path.join(dir, "rems.json"));
  const skillRegistry = new SkillRegistry();
  const auditManager = new AuditManager();
  const fileManager = new FileManager(dir);
  const mindscape = new MindscapeService(memoryStore, taskStore, fileManager, auditManager, reminderStore);
  const contextManager = new ContextManager(memoryStore, taskStore, fileManager, skillRegistry);
  const mongoPersistence = new MongoPersistenceManager("");

  let mockBridgeMode: "ack_ok" | "timeout" = "ack_ok";
  const dispatchedCommands: Array<{ device_id: string; action: string }> = [];
  const mockWsHub = {
    getConnectedDevices: () => [
      {
        device_id: "front_door",
        label: "Front Door",
        platform: "esp32",
        capabilities: ["smart_home"],
        online: true,
        connected_at: new Date().toISOString(),
        last_heartbeat_at: new Date().toISOString(),
      },
    ],
    findTargetDevice: (q: string) =>
      q.toLowerCase().includes("door")
        ? {
            device_id: "front_door",
            label: "Front Door",
            platform: "esp32",
            capabilities: ["smart_home"],
            permission_granted: true,
          }
        : null,
    broadcastSyncEvent: () => 0,
    sendCommand: async (input: { device_id: string; action: string }) => {
      dispatchedCommands.push({ device_id: input.device_id, action: input.action });
      if (mockBridgeMode === "timeout") {
        return {
          ok: false,
          device_id: input.device_id,
          action: input.action,
          dispatch_mode: "websocket_ack_timeout",
          message: `Mock bridge for '${input.device_id}' did not ACK within timeout (status unknown).`,
        };
      }
      return {
        ok: true,
        device_id: input.device_id,
        action: input.action,
        dispatch_mode: "websocket_ack",
        message: `Mock bridge unlocked '${input.device_id}' (ACK confirmed).`,
      };
    },
  } as unknown as WizeyWebSocketBridgeHub;

  const hardwareBridge = new HardwareSyncBridge({
    coreMemory,
    mongoPersistence,
    reminderStore,
    taskStore,
    wsHub: mockWsHub,
  });
  const toolRegistry = new ToolRegistry(memoryStore, taskStore, fileManager, skillRegistry, contextManager, mindscape);
  toolRegistry.attachDeviceInfrastructure({ coreMemory, hardwareBridge, wsHub: mockWsHub });

  const agent = new Agent(new MockModelProvider(), toolRegistry, contextManager, undefined, 8, mindscape);

  try {
    const owner = coreMemory.registerFleetOwner({
      username: "gate_tester",
      pin: "9999",
      deviceId: "front_door",
      platform: "esp32",
    });
    const uid = owner.user.user_id;
    const sid = "s_hw_gate";

    // Step 1: Ask to unlock door via live agent.chat -> stores pending_action in SQLite, 0 commands dispatched
    const reqReply = await agent.chat("unlock door", { userId: uid, sessionId: sid });
    assert.match(reqReply, /confirm/i);
    assert.equal(dispatchedCommands.length, 0);
    const stateAfterAsk = coreMemory.getSessionState(uid, sid);
    assert.equal(stateAfterAsk?.pending_action?.action, "unlock_door");

    // Step 2: Generic "yes" must be rejected AND SQLite pending_action MUST remain intact
    const rejectReply = await agent.chat("yes", { userId: uid, sessionId: sid });
    assert.match(rejectReply, /confirm unlock door/i);
    assert.equal(dispatchedCommands.length, 0, "Generic 'yes' must never dispatch to mock bridge");
    const stateAfterGenericYes = coreMemory.getSessionState(uid, sid);
    assert.equal(
      stateAfterGenericYes?.pending_action?.action,
      "unlock_door",
      "pending_action must remain persisted after generic yes rejection"
    );

    // Step 3: Exact phrase "confirm unlock door" clears pending_action and dispatches to mock bridge
    const confirmReply = await agent.chat("confirm unlock door", { userId: uid, sessionId: sid });
    assert.match(confirmReply, /Mock bridge unlocked.*ACK confirmed/i);
    assert.equal(dispatchedCommands.length, 1);
    assert.equal(dispatchedCommands[0].action, "unlock_door");
    assert.equal(
      coreMemory.getSessionState(uid, sid)?.pending_action ?? null,
      null,
      "pending_action must be cleared from SQLite after confirmed execution"
    );

    // Step 4: Timeout mock returns "unknown", NEVER "success"
    mockBridgeMode = "timeout";
    await agent.chat("unlock door", { userId: uid, sessionId: sid });
    assert.equal(coreMemory.getSessionState(uid, sid)?.pending_action?.action, "unlock_door");
    const timeoutReply = await agent.chat("confirm unlock door", { userId: uid, sessionId: sid });
    assert.match(timeoutReply, /unknown|timeout|did not ack/i);
    assert.doesNotMatch(timeoutReply, /\bsuccess(?:fully)?\b/i);
    const lastExec = agent.getLastToolExecutions().find((e) => e.tool === "hardware_actuate_device");
    assert.equal((lastExec?.result as Record<string, unknown>)?.status, "unknown");
    assert.equal((lastExec?.result as Record<string, unknown>)?.ack_status, "unknown");
  } finally {
    hardwareBridge.stop();
    coreMemory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("PARTIAL 4 (Core Self + Pidgin Lock strictly via agent.chat): store->switch->recall w/ source->DB reopen->recall; Pidgin emotional lock holds across turn then releases & ignores 'no wahala'", async () => {
  const h = makeTestHarness();
  const uid = "u_cs_live";
  const sid = "s_cs_live";
  try {
    // Part A: Core Self via agent.chat ONLY (zero direct helper calls)
    const storeReply = await h.agent.chat("@jarvis remember my studio locker is Locker 12", {
      userId: uid,
      sessionId: sid,
    });
    assert.match(storeReply, /Locker 12/);

    // Switch to another face and verify active face changed
    await h.agent.chat("@karen check my study tasks", { userId: uid, sessionId: sid });
    assert.equal(h.agent.getActiveAgent(), "karen");

    // Cross-face recall still knows fact & cites J.A.R.V.I.S. source
    const crossRecall = await h.agent.chat("what is my studio locker", { userId: uid, sessionId: sid });
    assert.match(crossRecall, /Locker 12/);
    assert.match(crossRecall, /J\.A\.R\.V\.I\.S\./);

    // Close and reopen SQLite DB and verify recall via brand-new Agent instance
    h.coreMemory.close();
    const reopenedDb = new CoreBrainMemory({ dbPath: h.dbPath });
    const freshTools = new ToolRegistry(
      new MemoryStore(path.join(h.dir, "memories2.json")),
      new TaskStore(path.join(h.dir, "tasks2.json")),
      new FileManager(h.dir),
      new SkillRegistry(),
      h.agent["contextManager"] as ContextManager,
      h.mindscape
    );
    freshTools.attachDeviceInfrastructure({ coreMemory: reopenedDb });
    const freshAgent = new Agent(
      new MockModelProvider(),
      freshTools,
      h.agent["contextManager"] as ContextManager,
      undefined,
      6,
      h.mindscape
    );

    const postRestartRecall = await freshAgent.chat("@karen what is my studio locker", {
      userId: uid,
      sessionId: sid,
    });
    assert.match(postRestartRecall, /Locker 12/);
    assert.match(postRestartRecall, /J\.A\.R\.V\.I\.S\./);

    // Part B: Live Pidgin emotional lock strictly via agent.chat ONLY
    await freshAgent.chat("@karen help me plan my biology revision", { userId: uid, sessionId: sid });
    assert.equal(freshAgent.getActiveAgent(), "karen");

    // Non-emotional Pidgin "no wahala boss check tasks" must NOT lock and allows face switch to jarvis/tasks
    await freshAgent.chat("no wahala boss check my tasks", { userId: uid, sessionId: sid });
    assert.notEqual(freshAgent.getActiveAgent(), "karen", "Non-emotional Pidgin 'no wahala' must not lock face routing");

    // Switch to karen, then trigger Pidgin distress -> MUST lock on karen AND block auto-switch on the next turn
    await freshAgent.chat("@karen stay with me", { userId: uid, sessionId: sid });
    assert.equal(freshAgent.getActiveAgent(), "karen");

    await freshAgent.chat("I dey fear, no leave me", { userId: uid, sessionId: sid });
    assert.equal(freshAgent.getActiveAgent(), "karen");

    // Next turn asks to plan the day (would normally auto-switch to jarvis) -> MUST stay locked on karen
    await freshAgent.chat("prepare my day", { userId: uid, sessionId: sid });
    assert.equal(
      freshAgent.getActiveAgent(),
      "karen",
      "Emotional lock must hold through the next turn and block auto-switch"
    );

    // Subsequent calm turn releases lock and allows auto-switch to jarvis
    await freshAgent.chat("prepare my day", { userId: uid, sessionId: sid });
    assert.equal(
      freshAgent.getActiveAgent(),
      "jarvis",
      "Emotional lock must release cleanly once calm conversation resumes"
    );

    reopenedDb.close();
  } finally {
    fs.rmSync(h.dir, { recursive: true, force: true });
  }
});
