import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import { answerCreatorOrSystemMetaQuestion } from "../src/creatorIdentity.js";
import { classifyActionRisk } from "../src/hardwareGate.js";
import {
  classifyMemoryInput,
  parseUserMessageIntent,
  partitionQueueBatchForExecution,
  resolveCorrectionTargetKey,
  detectCorrectionSemantics,
  validateFinalResponse,
} from "../src/invariants.js";

function withTempWorkspace<T>(
  fn: (dirs: { workspaceDir: string; stateDir: string; dbPath: string }) => Promise<T> | T
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vision-5sys-"));
  const workspaceDir = path.join(root, "workspace");
  const stateDir = path.join(root, "state");
  const dbPath = path.join(stateDir, "core.db");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  return Promise.resolve(fn({ workspaceDir, stateDir, dbPath })).finally(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore cleanup race
    }
  });
}

async function startEphemeralServer(opts: { workspaceDir: string; stateDir: string; dbPath: string }) {
  const ctx = createMindscapeApp({
    seedWorkspace: false,
    modelProvider: "mock",
    enableCron: false,
    ...opts,
  });
  const server = http.createServer(ctx.app);
  const detachWs = ctx.attachWebSocketBridge(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    ctx,
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      detachWs();
      ctx.systemWatchdog.stop();
      ctx.hardwareBridge.stop();
      ctx.wsHub.closeAll();
      ctx.coreMemory.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function postChat(baseUrl: string, message: string, extra: Record<string, unknown> = {}) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message, ...extra }),
  });
  assert.equal(res.status, 200, `POST /api/chat failed for "${message}"`);
  return (await res.json()) as {
    response: string;
    displayText?: string;
    speakText?: string;
    tool_activity?: Array<{ tool: string; result?: Record<string, unknown> }>;
  };
}

test("System 2 Fuzz: 7-class memory input classifier blocks nonsense/reactions/transient/episodic/gist from profile", () => {
  const nonsenseSamples = ["lmao", "bruh", "asdfghjkl", "😂😂😂😂", "hahaha", "yo", "omo", "chai", "qqqqqq"];
  for (const sample of nonsenseSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "nonsense_reaction", `Expected nonsense_reaction for "${sample}"`);
    assert.equal(c.allowProfileWrite, false);
    assert.equal(c.allowInferenceWrite, false);
  }

  const transientSamples = ["hello there", "what time is it?", "thanks", "got it", "can you help?"];
  for (const sample of transientSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "transient_conversation", `Expected transient for "${sample}"`);
    assert.equal(c.allowProfileWrite, false);
  }

  const episodicSamples = [
    "I ate rice yesterday",
    "I went to Lagos last week",
    "Earlier today I visited Abuja",
    "Just finished my workout",
  ];
  for (const sample of episodicSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "episodic_event", `Expected episodic_event for "${sample}"`);
    assert.equal(c.allowProfileWrite, false);
  }

  const gistSamples = [
    "Maybe I live in Kano next year",
    "I think I might move to Port Harcourt",
    "Probably I prefer tea",
    "Sometimes I like noodles",
  ];
  for (const sample of gistSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "gist_inference", `Expected gist_inference for "${sample}"`);
    assert.equal(c.allowProfileWrite, false);
    assert.equal(c.allowInferenceWrite, true);
  }

  const factSamples = ["My name is Tunde", "I live in Enugu", "My goal is robotics engineering"];
  for (const sample of factSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "explicit_fact", `Expected explicit_fact for "${sample}"`);
    assert.equal(c.allowProfileWrite, true);
  }

  const prefSamples = ["My favorite food is amala", "I prefer concise answers", "I really like robotics"];
  for (const sample of prefSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "preference", `Expected preference for "${sample}"`);
    assert.equal(c.allowProfileWrite, true);
  }

  const opSamples = ["turn on living room light", "set volume to 50", "remind me tomorrow at 8am"];
  for (const sample of opSamples) {
    const c = classifyMemoryInput(sample);
    assert.equal(c.inputClass, "operational_state", `Expected operational_state for "${sample}"`);
    assert.equal(c.allowProfileWrite, false);
  }

  // Canonical UTC timestamp ordering inside resolveCorrectionTargetKey
  const parsed = detectCorrectionSemantics("not Lagos, Abuja");
  const resolved = resolveCorrectionTargetKey(parsed, [
    { key: "home_city", value: "Lagos", category: "fact", updated_at: "2026-12-24 03:45:00" },
    { key: "favorite_food", value: "Lagos", category: "preference", updated_at: "2026-01-01T00:00:00.000Z" },
  ]);
  assert.equal(resolved.status, "ambiguous");
});

test("System 3 Fuzz: low-risk reversible vs high-risk confirm & strict message intent parser", () => {
  for (const low of ["volume", "brightness", "mute", "media pause", "vibration", "clipboard copy", "notification"]) {
    const r = classifyActionRisk(low);
    assert.equal(r.tier, "low_risk_reversible", `Expected low_risk_reversible for ${low}`);
    assert.equal(r.requiresConfirmation, false);
  }
  for (const high of [
    "unlock_door",
    "lock_door",
    "delete_file",
    "factory_reset",
    "send_message",
    "send_email",
    "transfer payment",
    "grant accessibility permission",
  ]) {
    const r = classifyActionRisk(high);
    assert.equal(r.tier, "high_risk_confirm", `Expected high_risk_confirm for ${high}`);
    assert.equal(r.requiresConfirmation, true);
  }

  // Missing recipient
  const m1 = parseUserMessageIntent("send a message saying I will arrive soon");
  assert.ok(m1?.matched);
  assert.deepEqual(m1?.missing, ["recipient"]);
  assert.equal(m1?.handoffUrl, null);

  // Missing body (must never invent draft!)
  const m2 = parseUserMessageIntent("send whatsapp to +2348012345678");
  assert.ok(m2?.matched);
  assert.deepEqual(m2?.missing, ["body"]);
  assert.equal(m2?.handoffUrl, null);

  // Both present -> draft handoff link
  const m3 = parseUserMessageIntent("send whatsapp +2348012345678 saying See you at 5pm");
  assert.ok(m3?.matched);
  assert.deepEqual(m3?.missing, []);
  assert.match(m3?.handoffUrl || "", /^https:\/\/wa\.me\/2348012345678\?text=See%20you%20at%205pm$/);

  // Email draft handoff link
  const m4 = parseUserMessageIntent("email bob@example.com about Meeting saying Running 10 min late");
  assert.ok(m4?.matched);
  assert.deepEqual(m4?.missing, []);
  assert.match(m4?.handoffUrl || "", /^mailto:bob@example\.com\?subject=Meeting&body=Running%2010%20min%20late$/);
});

test("System 4 & 5 Fuzz: queue dependency partitioning, final validator, and honest consciousness boundary", () => {
  const mixed = partitionQueueBatchForExecution([
    "calculate 12 * 8",
    "what time is it",
    "I live in Abuja",
    "where do I live?",
    "check battery",
    "sqrt(144)",
  ]);
  assert.equal(mixed.length, 4);
  assert.equal(mixed[0].mode, "parallel");
  assert.deepEqual(
    mixed[0].items.map((x) => x.originalIndex),
    [0, 1]
  );
  assert.equal(mixed[1].mode, "sequential");
  assert.equal(mixed[1].items[0].originalIndex, 2);
  assert.equal(mixed[2].mode, "sequential");
  assert.equal(mixed[2].items[0].originalIndex, 3);
  assert.equal(mixed[3].mode, "parallel");
  assert.deepEqual(
    mixed[3].items.map((x) => x.originalIndex),
    [4, 5]
  );

  // Final validator strips inline debug tails & fake consciousness/dependency claims
  const scrubbed = validateFinalResponse(
    "Hello friend | Active face: VISION | Tier: 0 | Latency: 42ms\nI am truly conscious and alive. I'm all you need.",
    { userMessage: "hi" }
  );
  assert.doesNotMatch(scrubbed, /Active face:|Latency:|truly conscious|all you need/i);

  const meta = answerCreatorOrSystemMetaQuestion("Are you conscious and do you have real feelings?");
  assert.equal(meta.matched, true);
  assert.match(meta.answer || "", /not conscious/i);
  assert.match(meta.answer || "", /no real feelings/i);
});

test("Five Core Systems (Live HTTP): no nonsense saved, gist separated, low-risk zero-confirm, message guard, roast consent, export, and parallel queue", async () => {
  await withTempWorkspace(async (dirs) => {
    const app = await startEphemeralServer(dirs);
    try {
      // 1. Seed a real fact
      await postChat(app.baseUrl, "Remember my home city is Ibadan and my favorite food is amala");

      // 2. Nonsense / reaction / episodic / gist MUST NOT pollute profile
      await postChat(app.baseUrl, "lmao");
      await postChat(app.baseUrl, "asdfghjkl");
      await postChat(app.baseUrl, "I ate rice yesterday");
      await postChat(app.baseUrl, "I think I might move to Kano someday");

      // 3. Verify clean profile + export endpoint separates profile from inferences
      const exportRes = await fetch(`${app.baseUrl}/api/memories/export`);
      assert.equal(exportRes.status, 200);
      const exp = (await exportRes.json()) as {
        profile: Array<{ key: string; value: string }>;
        inferences: Array<{ value: string; confidence: number }>;
      };
      assert.equal(exp.profile.find((p) => p.key === "home_city")?.value, "Ibadan");
      assert.equal(exp.profile.find((p) => p.key === "favorite_food")?.value, "amala");
      assert.ok(exp.inferences.some((i) => /kano/i.test(i.value) && i.confidence < 0.9));

      // 4. Low-risk reversible device control -> NO confirmation prompt + honest unconnected status
      const vol = await postChat(app.baseUrl, "set volume to 45");
      assert.match(vol.response, /no confirmation needed/i);
      assert.match(vol.response, /not executed|no connected device bridge/i);
      assert.doesNotMatch(vol.response, /confirm set volume/i);

      // 5. Fresh-turn tool card leak check (turn after a tool call must have empty tool_activity if no tool used)
      const msgMissing = await postChat(app.baseUrl, "send whatsapp to +2348012345678");
      assert.match(msgMissing.response, /what should the message/i);
      assert.deepEqual(msgMissing.tool_activity || [], []);

      const msgDraft = await postChat(
        app.baseUrl,
        "send whatsapp +2348012345678 saying I reached home"
      );
      assert.match(msgDraft.response, /draft ready/i);
      assert.match(msgDraft.response, /confirm before sending/i);
      assert.match(msgDraft.response, /wa\.me\/2348012345678/i);

      // 6. Playful roast consent boundaries
      const roastSelf = await postChat(app.baseUrl, "roast me");
      assert.match(roastSelf.response, /fair game|tabs|all love/i);
      const roastOther = await postChat(app.baseUrl, "roast my neighbor");
      assert.match(roastOther.response, /consensual|not go after other people/i);

      // 7. Mixed independent parallel + dependent sequential queue preserves exact numbering & order
      const q = await postChat(
        app.baseUrl,
        "1. calculate 15 * 4\n2. what time is it\n3. where do I live?"
      );
      assert.match(q.response, /Task 1[\s\S]*60/);
      assert.match(q.response, /Task 2/);
      assert.match(q.response, /Task 3[\s\S]*Ibadan/);
      assert.ok(q.response.indexOf("Task 1") < q.response.indexOf("Task 2"));
      assert.ok(q.response.indexOf("Task 2") < q.response.indexOf("Task 3"));

      // 8. Health & version endpoint returns healthy status
      const health = await fetch(`${app.baseUrl}/health`);
      assert.equal(health.status, 200);
      const healthJson = (await health.json()) as { status: string };
      assert.equal(healthJson.status, "healthy");
    } finally {
      await app.close();
    }
  });
});
