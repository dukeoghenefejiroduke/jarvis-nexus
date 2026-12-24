import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import {
  cleanAndDeduplicateFacts,
  gateProfileMemoriesReadTime,
  parseCanonicalTimestampMs,
} from "../src/invariants.js";
import { MemoryStore } from "../src/stores.js";

function withTempWorkspace<T>(
  fn: (dirs: { workspaceDir: string; stateDir: string; dbPath: string }) => Promise<T> | T
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vision-qbatch-"));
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

async function postChat(baseUrl: string, message: string) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  });
  assert.equal(res.status, 200, `POST /api/chat failed for "${message}"`);
  return (await res.json()) as {
    response: string;
    displayText?: string;
    tool_activity?: Array<{ tool: string; result?: Record<string, unknown> }>;
  };
}

test("Queue Persistence: UTC timestamp normalization prevents legacy space-format writes from losing to older ISO records", () => {
  const spaceTs = "2026-12-24 03:45:00";
  const olderIso = "2026-06-01T12:00:00.000Z";
  assert.ok(parseCanonicalTimestampMs(spaceTs) > parseCanonicalTimestampMs(olderIso));

  const gated = gateProfileMemoriesReadTime([
    { key: "home_city", value: "Lagos", category: "core_self", updated_at: olderIso },
    { key: "city", value: "Abuja", category: "fact", updated_at: spaceTs },
  ]);
  assert.equal(gated.profile.find((x) => x.key === "home_city")?.value, "Abuja");

  const cleaned = cleanAndDeduplicateFacts([
    { key: "favorite_food", value: "rice", updated_at: olderIso },
    { key: "fav_food", value: "swallow", updated_at: spaceTs },
  ]);
  assert.equal(cleaned.clean.find((x) => x.key === "favorite_food")?.value, "swallow");
});

test("Queue Persistence (Live HTTP): correction in Batch 1 persists across same batch, CONTINUE Batch 2, profile list, and restart", async () => {
  await withTempWorkspace(async (dirs) => {
    // Pre-seed polluted legacy JSON aliases + CoreBrainMemory + profile
    const memFile = path.join(dirs.stateDir, "memories.json");
    fs.writeFileSync(
      memFile,
      JSON.stringify(
        [
          { key: "fav_food", value: "rice", category: "preference", updated_at: "2026-01-01 00:00:00" },
          { key: "operator_favorite_food", value: "pasta", category: "preference", updated_at: "2026-01-01 01:00:00" },
          { key: "city", value: "Lagos", category: "fact", updated_at: "2026-01-01 00:00:00" },
          { key: "home_city", value: "Lagos", category: "fact", updated_at: "2026-01-01 02:00:00" },
          { key: "goal", value: "launch prototype", category: "fact", updated_at: "2026-01-01 02:00:00" },
        ],
        null,
        2
      )
    );

    const app1 = await startEphemeralServer(dirs);
    try {
      app1.ctx.coreMemory.recordCoreMemory("primary", {
        key: "home_city",
        value: "Lagos",
        source_face: "V.I.S.I.O.N.",
      });
      app1.ctx.coreMemory.recordCoreMemory("primary", {
        key: "favorite_food",
        value: "rice",
        source_face: "V.I.S.I.O.N.",
      });

      // Batch 1 (Tasks 1–3) with correction ("I said swallow, not rice" + Pidgin "no be Lagos, na Abuja") + same-batch recall
      const batch1Prompt = [
        "1. I said swallow, not rice",
        "2. no be Lagos, na Abuja",
        "3. what is my favorite food?",
        "4. where do I live?",
        "5. show my profile",
        "6. what is my goal?",
      ].join("\n");

      const b1 = await postChat(app1.baseUrl, batch1Prompt);
      assert.match(b1.response, /Queue Mode \(Tasks 1–3 of 6\)/i);
      assert.match(b1.response, /updated and verified/i);
      assert.doesNotMatch(b1.response, /Saved voice correction/i, "Aux voice message must NEVER replace fact confirmation");
      assert.match(b1.response, /swallow/i);
      assert.match(b1.response, /Abuja/i);
      assert.doesNotMatch(b1.response, /Your favorite food is \*\*rice\*\*/i);
      assert.match(b1.response, /CONTINUE/i);
      assert.ok(
        (b1.tool_activity || []).some((t) => t.tool === "save_memory"),
        `Expected save_memory propagated in tool_activity, got ${JSON.stringify(b1.tool_activity)}`
      );
      assert.equal(app1.ctx.memoryStore.getMemory("voice_correction_rice"), null);

      // Batch 2 via CONTINUE (Tasks 4–6) MUST read the NEW corrected values, stale nowhere
      const b2 = await postChat(app1.baseUrl, "CONTINUE");
      assert.match(b2.response, /Queue Mode \(Tasks 4–6 of 6\)/i);
      assert.match(b2.response, /Abuja/i);
      assert.doesNotMatch(b2.response, /Lagos/i);
      assert.match(b2.response, /swallow/i);
      assert.doesNotMatch(b2.response, /\b(?:rice|pasta)\b/i);
      assert.match(b2.response, /launch prototype/i);
      assert.doesNotMatch(
        b2.response,
        /vision_pending_queue|vision_queue_outcomes|ops_last_fact_key|voice_correction_/i,
        "Operational/queue/debug keys must never appear in profile output"
      );

      // Verify clean typed separation of Projects & Builds from human profile fields
      await postChat(app1.baseUrl, "build a 3D chair 45cm");
      const profWithBuild = await postChat(app1.baseUrl, "show my profile");
      assert.match(profWithBuild.response, /Abuja/i);
      assert.match(profWithBuild.response, /swallow/i);
      assert.match(profWithBuild.response, /\*\*Projects & Builds:\*\*/i);
      assert.doesNotMatch(profWithBuild.response, /Lagos|\brice\b|\bpasta\b/i);

      // Ambiguous short follow-up uses salient session context
      await postChat(app1.baseUrl, "what is my favorite food?");
      const followCorr = await postChat(app1.baseUrl, "that's wrong — it's amala");
      assert.match(followCorr.response, /updated and verified/i);
      assert.match(followCorr.response, /amala/i);
    } finally {
      await app1.close();
    }

    // Restart server from disk + SQLite and verify exact persisted values with zero stale aliases
    const app2 = await startEphemeralServer(dirs);
    try {
      const afterCity = await postChat(app2.baseUrl, "where do I live?");
      assert.match(afterCity.response, /Abuja/i);
      assert.doesNotMatch(afterCity.response, /Lagos/i);

      const afterFood = await postChat(app2.baseUrl, "what is my favorite food?");
      assert.match(afterFood.response, /amala/i);
      assert.doesNotMatch(afterFood.response, /\b(?:swallow|rice|pasta)\b/i);

      const afterProf = await postChat(app2.baseUrl, "show my profile");
      assert.match(afterProf.response, /Abuja/i);
      assert.match(afterProf.response, /amala/i);
      assert.doesNotMatch(afterProf.response, /Lagos|\bswallow\b|\brice\b|\bpasta\b/i);

      const foodRows = app2.ctx.memoryStore.listMemories().filter((m) => /food/i.test(m.key));
      const cityRows = app2.ctx.memoryStore.listMemories().filter((m) => /city/i.test(m.key));
      assert.equal(foodRows.length, 1);
      assert.equal(foodRows[0].value, "amala");
      assert.equal(cityRows.length, 1);
      assert.equal(cityRows[0].value, "Abuja");
      assert.match(foodRows[0].updated_at, /T.*Z$/, "MemoryStore timestamps must be UTC ISO-8601");
    } finally {
      await app2.close();
    }

    const diskCheck = new MemoryStore(path.join(dirs.stateDir, "memories.json"));
    assert.equal(diskCheck.getMemory("favorite_food")?.value, "amala");
    assert.equal(diskCheck.getMemory("home_city")?.value, "Abuja");
  });
});
