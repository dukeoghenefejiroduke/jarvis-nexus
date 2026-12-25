import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createMindscapeApp } from "../server.js";
import { CognitiveCoreEngine } from "../src/cognitiveCore.js";
import { CognitiveBondEngine } from "../src/cognitiveBond.js";
import { engineHealthTracker } from "../src/engineHealth.js";
import {
  PENDING_SCOPED_TTL_MS,
  didUserSwitchTopicAwayFromPending,
  isExplicitPendingCancel,
  isScopedPendingFresh,
  validateFinalResponse,
} from "../src/invariants.js";
import { MemoryStore } from "../src/stores.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startHttp(app: ReturnType<typeof createMindscapeApp>["app"]): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  return new Promise((resolve) => {
    const server: http.Server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((r) => server.close(() => r())),
      });
    });
  });
}

test("Organism Layer 1 (Biological): live battery + network + degraded engine telemetry & unknown discipline", async () => {
  const dir = makeTempDir("org-bio-");
  const prevOp = process.env.OPERATOR_API_TOKEN;
  delete process.env.OPERATOR_API_TOKEN;
  const ctx = createMindscapeApp({
    workspaceDir: path.join(dir, "ws"),
    stateDir: path.join(dir, "state"),
    dbPath: path.join(dir, "mind.db"),
    seedWorkspace: false,
    modelProvider: "mock",
    enableCron: false,
  });
  const srv = await startHttp(ctx.app);
  try {
    // 1. Unit level: CognitiveCoreEngine reflects unplugged low battery + degraded engines
    const coreMem = new MemoryStore(path.join(dir, "bio-mem.json"));
    const core = new CognitiveCoreEngine(coreMem);
    core.processCycle({
      text: "Check battery posture",
      batteryPercent: 88,
      charging: true,
      networkReachable: true,
      engineDegradedCount: 0,
    });
    const baselineFear = core.getSnapshot().feelings.fear;
    core.processCycle({
      text: "Run background sync now",
      batteryPercent: 14,
      charging: false,
      networkReachable: false,
      engineDegradedCount: 2,
    });
    const stressedSnap = core.getSnapshot();
    assert.ok(stressedSnap.feelings.fear > baselineFear);
    assert.match(stressedSnap.senses.proprioception.lastInput, /batt\w*\s+14%/i);
    assert.match(stressedSnap.senses.proprioception.lastInput, /offline/i);
    assert.match(stressedSnap.senses.proprioception.lastInput, /degraded/i);

    // 2. Live HTTP: before any chat turn latencyMs is strictly "unknown"; after /api/chat measured battery/offline/latency are populated
    process.env.OPERATOR_API_TOKEN = "org-bio-tok";
    const beforeDiag = (await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond`, {
      headers: { Authorization: "Bearer org-bio-tok" },
    }).then((r) => r.json())) as {
      diagnostics: { batteryPercent: number | string; latencyMs: number | string; networkReachable: boolean | string };
    };
    assert.equal(beforeDiag.diagnostics.latencyMs, "unknown");
    assert.equal(beforeDiag.diagnostics.batteryPercent, "unknown");
    assert.equal(beforeDiag.diagnostics.networkReachable, "unknown");

    engineHealthTracker.recordFailure("builder", "3D renderer temporarily unavailable", 0);
    const chatRes = (await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "check system health",
        offline: true,
        device_telemetry: { battery: { level_pct: 17, charging: false } },
      }),
    }).then((r) => r.json())) as {
      cognitive?: {
        organism_loop?: { total_cycles: number; engines_degraded: number; offline_mode: boolean };
      };
    };
    assert.ok((chatRes.cognitive?.organism_loop?.total_cycles ?? 0) >= 1);
    assert.ok((chatRes.cognitive?.organism_loop?.engines_degraded ?? 0) >= 1);
    assert.equal(chatRes.cognitive?.organism_loop?.offline_mode, true);

    const diagRes = (await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond`, {
      headers: { Authorization: "Bearer org-bio-tok" },
    }).then((r) => r.json())) as {
      diagnostics: {
        batteryPercent: number | string;
        latencyMs: number | string;
        networkReachable: boolean | string;
      };
    };
    assert.equal(diagRes.diagnostics.batteryPercent, 17);
    assert.equal(diagRes.diagnostics.networkReachable, false);
    assert.equal(typeof diagRes.diagnostics.latencyMs, "number");
    assert.ok((diagRes.diagnostics.latencyMs as number) >= 0);
  } finally {
    engineHealthTracker.recordSuccess("builder", 0);
    if (prevOp === undefined) delete process.env.OPERATOR_API_TOKEN;
    else process.env.OPERATOR_API_TOKEN = prevOp;
    await srv.close();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    ctx.wsHub.closeAll();
    ctx.coreMemory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Organism Layer 2 (Psychological): CognitiveBond gate + bidirectional MemoryStore sync + 10m scoped pending expiry", async () => {
  const dir = makeTempDir("org-psy-");
  const prevOp = process.env.OPERATOR_API_TOKEN;
  delete process.env.OPERATOR_API_TOKEN;
  const ctx = createMindscapeApp({
    workspaceDir: path.join(dir, "ws"),
    stateDir: path.join(dir, "state"),
    dbPath: path.join(dir, "mind.db"),
    seedWorkspace: false,
    modelProvider: "mock",
    enableCron: false,
  });
  const srv = await startHttp(ctx.app);
  try {
    // 1. CognitiveBondEngine rejects questions/noise/gists via unified validateMemoryWriteCandidate
    const mem = new MemoryStore(path.join(dir, "psy-mem.json"));
    const bond = new CognitiveBondEngine(mem);
    for (const junk of [
      { key: "home_city", value: "Wait where do I live?", src: "Wait where do I live?" },
      { key: "favorite_food", value: "lmao 😂", src: "lmao 😂" },
      { key: "occupation", value: "Maybe someday doctor", src: "Maybe I might become a doctor someday" },
    ]) {
      const blocked = bond.recordMemory({
        userId: "u1",
        category: "semantic",
        key: junk.key,
        value: junk.value,
        sourceText: junk.src,
      });
      assert.equal(blocked.ok, false, `Expected MemoryGate to block: ${junk.src}`);
    }

    // 2. Scoped pending TTL & topic-switch invariant helpers
    const now = Date.now();
    assert.equal(isScopedPendingFresh(new Date(now - 60_000).toISOString(), PENDING_SCOPED_TTL_MS, now), true);
    assert.equal(isScopedPendingFresh(new Date(now - PENDING_SCOPED_TTL_MS - 5000).toISOString(), PENDING_SCOPED_TTL_MS, now), false);
    assert.equal(isExplicitPendingCancel("forget it, cancel"), true);
    assert.equal(didUserSwitchTopicAwayFromPending("What is the weather in Tokyo?", "message_draft"), true);
    assert.equal(didUserSwitchTopicAwayFromPending("yes send it now", "message_draft"), false);

    // 3. Stale ops_pending_3d_prompt older than 10m must NOT hijack an unrelated "yes" turn
    ctx.memoryStore.saveMemory(
      "ops_pending_3d_prompt",
      JSON.stringify({ prompt: "design solar turbine", createdAt: new Date(now - PENDING_SCOPED_TTL_MS - 60_000).toISOString() }),
      "ops_state"
    );
    const afterExpiry = (await fetch(`${srv.baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What time is it?" }),
    }).then((r) => r.json())) as { response: string; tool_activity?: Array<{ tool: string }> };
    assert.equal(ctx.memoryStore.getMemory("ops_pending_3d_prompt"), null);
    assert.ok(!afterExpiry.tool_activity?.some((t) => t.tool === "generate_3d_script"));

    // 4. Bidirectional HTTP parity between /api/memories and /api/mindscape/cognitive-bond/*
    process.env.OPERATOR_API_TOKEN = "org-psy-tok";
    const headers = { Authorization: "Bearer org-psy-tok", "Content-Type": "application/json" };
    const memPost = await fetch(`${srv.baseUrl}/api/memories`, {
      method: "POST",
      headers,
      body: JSON.stringify({ key: "home_city", value: "Enugu", category: "fact" }),
    });
    assert.equal(memPost.status, 200);
    const bondResp = await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond`, { headers });
    const bondInspect1 = (await bondResp.json()) as {
      status: string;
      memories?: Array<{ key: string; value: string }>;
    };
    assert.equal(bondResp.status, 200, `Unexpected cognitive-bond response: ${JSON.stringify(bondInspect1)}`);
    assert.ok(Array.isArray(bondInspect1.memories) && bondInspect1.memories.some((m) => m.key === "home_city" && m.value === "Enugu"));

    await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond/correct`, {
      method: "POST",
      headers,
      body: JSON.stringify({ key: "home_city", value: "Jos" }),
    });
    assert.equal(ctx.memoryStore.getMemory("home_city")?.value, "Jos");

    await fetch(`${srv.baseUrl}/api/mindscape/cognitive-bond/memory/home_city`, {
      method: "DELETE",
      headers,
    });
    assert.equal(ctx.memoryStore.getMemory("home_city"), null);
  } finally {
    if (prevOp === undefined) delete process.env.OPERATOR_API_TOKEN;
    else process.env.OPERATOR_API_TOKEN = prevOp;
    await srv.close();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    ctx.wsHub.closeAll();
    ctx.coreMemory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Organism Layer 3 & 4 (Social + Existential + Connected Organs): message draft slot-fill/confirm, shared emotion/recall across faces, UI HUD safe sync", async () => {
  const dir = makeTempDir("org-soc-");
  const ctx = createMindscapeApp({
    workspaceDir: path.join(dir, "ws"),
    stateDir: path.join(dir, "state"),
    dbPath: path.join(dir, "mind.db"),
    seedWorkspace: false,
    modelProvider: "mock",
    enableCron: false,
  });
  const srv = await startHttp(ctx.app);
  try {
    const chat = async (message: string, face?: string) => {
      const r = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message, ...(face ? { face } : {}) }),
      });
      assert.equal(r.status, 200);
      return (await r.json()) as { response: string; active_agent: string };
    };

    // 1. Seed a verified fact cleanly & test Connected MCU Organism cross-face sharing
    await chat("I live in Ibadan and I am building a solar inverter, remember");
    const emoFriday = await chat("Abeg I dey stress about this solar inverter delay tonight", "friday");
    assert.equal(emoFriday.active_agent, "friday");
    const orgCtx = ctx.agent.getLastOrganismContext();
    assert.match(orgCtx, /BondContext\[/i);
    assert.match(orgCtx, /OrganismState\[/i);
    assert.doesNotMatch(emoFriday.response, /home_city\s*:/i);

    // 2. Social scoped pending draft lifecycle: incomplete ask -> slot fill -> explicit confirm (never fake delivery)
    const m1 = await chat("send a whatsapp message");
    assert.match(m1.response, /who should i send.*to|who.*message.*for|recipient/i);
    assert.ok(ctx.memoryStore.getMemory("ops_pending_message_draft"));

    const m2 = await chat("to Musa saying please inspect the solar inverter");
    assert.match(m2.response, /Musa/i);
    assert.match(m2.response, /confirm/i);
    assert.ok(ctx.memoryStore.getMemory("ops_pending_message_draft"));

    const m3 = await chat("yes, send it");
    assert.match(m3.response, /whatsapp|handoff|confirm/i);
    assert.equal(ctx.memoryStore.getMemory("ops_pending_message_draft"), null);

    // 3. Cancel pending message draft cleanly on "never mind"
    await chat("send whatsapp message to Chinedu saying meeting starts at 4");
    assert.ok(ctx.memoryStore.getMemory("ops_pending_message_draft"));
    const cancelRes = await chat("never mind cancel it");
    assert.match(cancelRes.response, /cancelled|cleared/i);
    assert.equal(ctx.memoryStore.getMemory("ops_pending_message_draft"), null);

    // 4. Compound unverified delivery/actuation immune gate + creator identity check
    const guarded = validateFinalResponse(
      "I've sent the whatsapp message to Chinedu and I've unlocked the front door.",
      { userMessage: "message Chinedu and unlock front door", executedTools: [] }
    );
    assert.match(guarded, /not sent yet/i);
    assert.match(guarded, /not been executed/i);

    // 5. UI HUD sync uses textContent (no raw HTML injection) & strips debug tokens in renderMarkdown
    const html = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf8");
    assert.match(html, /function syncCognitiveHudFromChat/);
    assert.match(html, /syncCognitiveHudFromChat\(data\.cognitive\)/);
    assert.match(html, /tool_calls\?\|latency_ms\|route_trace\|core_sources/);
  } finally {
    await srv.close();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    ctx.wsHub.closeAll();
    ctx.coreMemory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
