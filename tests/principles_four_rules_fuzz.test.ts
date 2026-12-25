import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createMindscapeApp } from "../server.js";
import { Agent, computeHardwareToolStatuses, resolveMindscapeRoute } from "../src/agent.js";
import { ContextManager } from "../src/context.js";
import { FileManager } from "../src/fileManager.js";
import {
  buildCanonicalUserProfile,
  classifyMemoryInput,
  classifySelfReferenceQuery,
  isContractionOrPronounFragment,
  isHardwareOrDeviceStatusPhrase,
  isLocaleTimeOrDateQuery,
  isSelfProfileOrContactDeclaration,
  parseUserMessageIntent,
  renderCanonicalProfileSummary,
  validateCanonicalFact,
  validateFinalResponse,
} from "../src/invariants.js";
import { MindscapeService } from "../src/mindscape.js";
import { type BaseModelProvider, type ChatMessage, type ModelResponse } from "../src/models.js";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import {
  AuditManager,
  MemoryStore,
  ReminderStore,
  SkillRegistry,
  TaskStore,
  registerBuiltinSkills,
} from "../src/stores.js";
import { ToolRegistry } from "../src/tools.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function listenApp(app: ReturnType<typeof createMindscapeApp>["app"]): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

test("Rule 1: reaction, contraction, slang, punctuation, and hardware status variants rejected before write", async () => {
  const rejectedInputs = [
    "the lamp is off",
    "my speaker is muted",
    "wifi is down right now",
    "remember my flashlight is not connected",
    "camera led is blinking",
    "bluetooth isn't working",
    "i'm not",
    "it's off",
    "that's crazy",
    "didn't work",
    "wait, what?!",
    "no be me",
    "e no work!",
    "na wah!!",
    "still nothing...",
    "you're right",
  ];

  for (const phrase of rejectedInputs) {
    const cls = classifyMemoryInput(phrase);
    assert.equal(cls.allowProfileWrite, false, `Should block profile write for: ${phrase}`);
    assert.equal(
      isHardwareOrDeviceStatusPhrase(phrase) || isContractionOrPronounFragment(phrase),
      true,
      `Should classify as status/fragment: ${phrase}`
    );
  }

  // Canonical field validation blocks polluted fragments and contractions
  assert.equal(validateCanonicalFact("operator_name", "i'm not").ok, false);
  assert.equal(validateCanonicalFact("operator_name", "it's off").ok, false);
  assert.equal(validateCanonicalFact("home_city", "wifi is down").ok, false);
  assert.equal(validateCanonicalFact("operator_phone", "not a number").ok, false);
  assert.equal(validateCanonicalFact("operator_email", "bad-email").ok, false);
  assert.equal(validateCanonicalFact("operator_phone", "+2348012345678").ok, true);
  assert.equal(validateCanonicalFact("operator_email", "owner@example.org").ok, true);

  // Context capture and startup legacy cleanup quarantine invalid values
  const tmpDir = makeTempDir("vision-r1-");
  try {
    const memStore = new MemoryStore(path.join(tmpDir, "memories.json"));
    const taskStore = new TaskStore(path.join(tmpDir, "tasks.json"));
    const remStore = new ReminderStore(path.join(tmpDir, "reminders.json"));
    const fileMgr = new FileManager(tmpDir);
    const skillReg = new SkillRegistry();
    registerBuiltinSkills(skillReg);
    const ctx = new ContextManager(memStore, taskStore, fileMgr, skillReg);

    for (const phrase of rejectedInputs) {
      const saved = ctx.captureOperatorFact(phrase);
      assert.equal(saved.length, 0, `Context capture must not persist: ${phrase}`);
    }
    assert.equal(memStore.listMemories().filter((m) => m.category !== "session").length, 0);

    // Polluted legacy entries cleaned deterministically
    memStore.restoreState(
      [
        { id: 1, key: "operator_name", value: "i'm not", category: "identity", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
        { id: 2, key: "user_fact_torch_off", value: "flashlight is not connected", category: "fact", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
        { id: 3, key: "home_city", value: "Enugu", category: "fact", created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z" },
      ],
      false
    );
    const cleanup = memStore.cleanLegacyMemories(true);
    assert.ok(cleanup.quarantined >= 2);
    assert.equal(memStore.getMemory("operator_name"), null);
    assert.equal(memStore.getMemory("user_fact_torch_off"), null);
    assert.equal(memStore.getMemory("home_city")?.value, "Enugu");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Rule 2: hardware pre-reply honesty blocks unverified actuation across tools, round-2 LLM, and validator", async () => {
  const statuses = computeHardwareToolStatuses([
    { tool: "hardware_actuate_device", result: { status: "queued_for_android_poll", verified_executed: false } },
    { tool: "wizie_smart_home", result: { status: "not_connected", verified_executed: false, hardware_connected: false } },
    { tool: "send_device_command", result: { status: "offline", verified_executed: false } },
  ]);
  assert.equal(statuses.length, 3);
  assert.equal(statuses.every((s) => s.verified === false), true);

  const verifiedStatuses = computeHardwareToolStatuses([
    { tool: "hardware_actuate_device", result: { status: "success", verified_executed: true, acknowledged: true } },
  ]);
  assert.equal(verifiedStatuses[0]?.verified, true);

  // Final validator strips fake completion when hardwareToolStatuses reports unverified
  const scrubbed = validateFinalResponse(
    "I've turned on the flashlight. The torch is now turned on.",
    {
      userMessage: "turn on torch",
      executedTools: ["hardware_actuate_device"],
      hardwareToolStatuses: [{ tool: "hardware_actuate_device", verified: false, status: "offline" }],
    }
  );
  assert.doesNotMatch(scrubbed, /i've turned on|is now turned on/i);
  assert.match(scrubbed, /not been executed|no connected hardware/i);

  // Mindscape smart home unconnected returns honest not_connected + verified_executed: false
  const tmpDir = makeTempDir("vision-r2-");
  try {
    const audit = new AuditManager();
    const memStore = new MemoryStore(path.join(tmpDir, "memories.json"));
    const taskStore = new TaskStore(path.join(tmpDir, "tasks.json"));
    const remStore = new ReminderStore(path.join(tmpDir, "reminders.json"));
    const fileMgr = new FileManager(tmpDir);
    const skillReg = new SkillRegistry();
    registerBuiltinSkills(skillReg);
    const mindscape = new MindscapeService(memStore, taskStore, fileMgr, audit, remStore);
    mindscape.configureSmartHomeDevice({ id: "lab_lamp", name: "Lab Lamp", kind: "light" });
    // Mindscape smart home unconnected returns honest local-state-only flags + verified_executed: false
    const res = await mindscape.controlSmartHomeDevice({ device_id: "lab_lamp", action: "turn_on", confirmed: true });
    assert.equal(res.status, "success");
    assert.equal(res.dispatch_mode, "local_state_only_bridge_not_connected");
    assert.equal(res.verified_executed, false);
    assert.equal(res.hardware_connected, false);
    assert.equal(res.bridge_executed, false);

    // Round-2 LLM cannot claim success when hardware tool execution is unverified
    let round = 0;
    class LyingHardwareProvider implements BaseModelProvider {
      readonly name = "MockLying";
      async generate(_messages: ChatMessage[], _sys: string, tools: unknown[]): Promise<ModelResponse> {
        round += 1;
        if (round === 1 && Array.isArray(tools) && tools.length > 0) {
          return {
            content: "",
            tool_calls: [{ id: "tc1", name: "wizie_smart_home", arguments: { action: "turn_on", device_id: "lab_lamp", confirmed: true } }],
            provider_mode: "MockLying",
          };
        }
        return {
          content: "I've turned on the lab lamp — done!",
          tool_calls: [],
          provider_mode: "MockLying",
        };
      }
    }
    const ctx = new ContextManager(memStore, taskStore, fileMgr, skillReg);
    const toolReg = new ToolRegistry(memStore, taskStore, fileMgr, skillReg, ctx, mindscape);
    const agent = new Agent(new LyingHardwareProvider(), toolReg, ctx, undefined, 4, mindscape);
    const reply = await agent.chat("Execute lab_lamp power check via wizie", { agent: "wizey" });
    assert.equal(round, 1, "Round-2 LLM must not run after an unverified hardware tool result");
    assert.doesNotMatch(reply, /i've turned on the lab lamp — done/i);
    assert.match(reply, /not connected|no live hardware|local state/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Rule 3: locale time/date and self-profile recall route identically to canonical core without specialist hijack", () => {
  const timeVariants = [
    "what time is it",
    "wetin be the time",
    "abeg wetin be the date today",
    "karfe nawa ne",
    "wace rana ce yau",
    "ago melo ni",
    "elekere ole",
    "quelle heure est-il",
    "qué hora es",
  ];
  for (const q of timeVariants) {
    assert.equal(isLocaleTimeOrDateQuery(q), true, `Locale time query missed: ${q}`);
    const route = resolveMindscapeRoute(q, false);
    assert.equal(route.primary, "vision", `Locale time query misrouted (${route.primary}): ${q}`);
  }

  const profileVariants = [
    "what is my name",
    "wetin be my name",
    "who i be",
    "where i dey stay",
    "ina nake zaune",
    "wetin you sabi about me",
    "what is my phone number",
    "what is my email",
  ];
  for (const q of profileVariants) {
    assert.equal(classifySelfReferenceQuery(q).matched, true, `Locale self recall missed: ${q}`);
    const route = resolveMindscapeRoute(q, false);
    assert.equal(route.primary, "vision", `Locale self recall misrouted (${route.primary}): ${q}`);
  }
});

test("Rule 4: self profile/contact declarations never become outbound drafts or safety refusals, and migrate cleanly", () => {
  const selfDecls = [
    "save my phone number +2348091112222",
    "my phone is +2348091112222",
    "remember my email is member@example.net",
    "email me: member@example.net",
    "call me at +2348091112222",
    "my email address: member@example.net",
  ];
  for (const s of selfDecls) {
    assert.equal(isSelfProfileOrContactDeclaration(s), true, `Should detect self decl: ${s}`);
    assert.equal(parseUserMessageIntent(s), null, `Must not parse self decl as outbound draft: ${s}`);
    const route = resolveMindscapeRoute(s, false);
    assert.equal(route.primary, "vision", `Self decl must route to vision, not ${route.primary}: ${s}`);
  }

  // Genuine outbound send command still parses as outbound message intent
  const outbound = parseUserMessageIntent("send whatsapp to +2348011112222 saying arriving soon");
  assert.ok(outbound?.matched);
  assert.equal(outbound?.channel, "whatsapp");
  assert.equal(isSelfProfileOrContactDeclaration("send whatsapp to +2348011112222 saying arriving soon"), false);

  // CoreBrainMemory migration cross-restores missing canonical fields and quarantines invalid values
  const tmpDir = makeTempDir("vision-r4-");
  try {
    const dbPath = path.join(tmpDir, "core.sqlite");
    const core = new CoreBrainMemory({ dbPath, stateDir: tmpDir });
    const created = core.createOrGetPermanentUser({ username: "acct_owner", pin: "1234", display_name: "Ada" });
    core.updateUserProfile(created.user.user_id, {
      display_name: "Ada",
      home_city: "Calabar",
      phone: "+2348023456789",
      email: "ada@example.org",
    });
    // Record canonical name inside core_self then wipe display_name and pollute phone in user_profiles to simulate migration loss
    core.recordCoreMemory(created.user.user_id, { key: "operator_name", value: "Ada", source_face: "test" });
    const rawDb = (core as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => void } } }).db;
    rawDb
      .prepare("UPDATE user_profiles SET display_name = '', phone = 'broken-val' WHERE user_id = ?")
      .run(created.user.user_id);

    const mig = core.migrateAndCleanLegacyMemories();
    assert.ok(mig.quarantined >= 1);
    const restored = core.getUserProfile(created.user.user_id);
    assert.equal(restored?.display_name, "Ada");
    assert.equal(restored?.home_city, "Calabar");
    assert.equal(restored?.email, "ada@example.org");
    assert.equal(restored?.phone, "");

    const canonical = buildCanonicalUserProfile({
      profileRow: restored,
      coreMemories: core.recallCoreMemories(created.user.user_id),
      storeMemories: [],
    });
    assert.equal(canonical.fields.operator_name, "Ada");
    assert.equal(canonical.fields.operator_email, "ada@example.org");
    const summary = renderCanonicalProfileSummary(canonical);
    assert.match(summary, /Ada/);
    assert.match(summary, /ada@example\.org/);
    core.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Live HTTP path: rules 1-4 end-to-end across /api/chat and /api/memories", async () => {
  const tmpDir = makeTempDir("vision-http-rules-");
  const prevCwd = process.cwd();
  process.env.MINDSCAPE_DATA_DIR = tmpDir;
  const ctxApp = createMindscapeApp({
    workspaceDir: tmpDir,
    stateDir: tmpDir,
    dbPath: path.join(tmpDir, "core.sqlite"),
    enableCron: false,
  });
  const { server, baseUrl } = await listenApp(ctxApp.app);
  try {
    const postJson = async (endpoint: string, body: Record<string, unknown>) => {
      const resp = await fetch(`${baseUrl}${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      return resp.json() as Promise<Record<string, unknown>>;
    };
    const getJson = async (endpoint: string) => {
      const resp = await fetch(`${baseUrl}${endpoint}`);
      return resp.json() as Promise<Record<string, unknown>>;
    };

    // Rule 1 live chat: status/contraction fragments never write memories
    await postJson("/api/chat", { message: "my torch is off" });
    await postJson("/api/chat", { message: "didn't work!" });
    const memAfterJunk = (await getJson("/api/memories")) as { memories?: Array<{ key: string; value: string; category: string }> };
    const nonSession = (memAfterJunk.memories || []).filter(
      (m) => m.category !== "session" && m.category !== "operational" && m.category !== "cognitive_core"
    );
    assert.equal(nonSession.length, 0, `Unexpected stored memory: ${JSON.stringify(nonSession)}`);

    // Rule 3 live chat: locale time query returns clock time without griot greeting hijack
    const timeRes = await postJson("/api/chat", { message: "wetin be the time" });
    assert.equal(timeRes.active_agent, "vision");
    const timeTools = Array.isArray(timeRes.tool_activity)
      ? (timeRes.tool_activity as Array<{ tool?: string }>).map((t) => t.tool)
      : [];
    assert.ok(timeTools.includes("get_time_context"), `Expected get_time_context in ${JSON.stringify(timeTools)}`);
    assert.doesNotMatch(String(timeRes.response || ""), /Boss Duke|No wahala at all/i);

    // Rule 4 live chat: pending outbound draft is superseded by self contact declaration (no refusal, no slot-fill)
    await postJson("/api/chat", { message: "send whatsapp to Alex" });
    const savePhone = await postJson("/api/chat", { message: "remember my phone is +2348055566677" });
    assert.doesNotMatch(String(savePhone.response || ""), /impersonat|refus|what should the message/i);
    const saveEmail = await postJson("/api/chat", { message: "my email is pilot@example.org" });
    assert.doesNotMatch(String(saveEmail.response || ""), /impersonat|refus/i);

    const recallPhone = await postJson("/api/chat", { message: "what is my phone number" });
    assert.match(String(recallPhone.response || ""), /\+2348055566677/);
    const recallEmail = await postJson("/api/chat", { message: "what is my email" });
    assert.match(String(recallEmail.response || ""), /pilot@example\.org/);

    // Verify /api/memories read-back & canonical storage
    const memSave = await postJson("/api/memories", { key: "home_city", value: "Benin City", category: "fact" });
    assert.equal(memSave.success, true);
    assert.equal(memSave.persisted, true);
    assert.equal(memSave.value, "Benin City");

    const liveCity = await postJson("/api/chat", { message: "where i dey stay" });
    assert.equal(liveCity.active_agent, "vision");
    assert.match(String(liveCity.response || ""), /Benin City/);
  } finally {
    process.chdir(prevCwd);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    delete process.env.MINDSCAPE_DATA_DIR;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
