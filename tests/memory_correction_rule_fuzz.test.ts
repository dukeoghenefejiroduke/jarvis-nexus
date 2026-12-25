import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import {
  detectCorrectionSemantics,
  resolveCorrectionTargetKey,
  type StoredFactSnapshot,
} from "../src/invariants.js";
import { MemoryStore } from "../src/stores.js";

function withTempWorkspace<T>(
  fn: (dirs: { workspaceDir: string; stateDir: string; dbPath: string }) => Promise<T> | T
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vision-memcorr-"));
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
    tool_activity?: Array<{ tool: string; result?: Record<string, unknown> }>;
  };
}

// =========================================================================
// 1. UNIT FUZZ: 6 semantic classes + typo/locale tolerance + key resolution
// =========================================================================
test("Memory Correction Rule (Unit Fuzz): all 6 semantic classes + Nigerian Pidgin + typos resolve cleanly", () => {
  const stored: StoredFactSnapshot[] = [
    { key: "home_city", value: "Lagos", category: "fact", updated_at: "2026-01-01 00:00:00" },
    { key: "favorite_food", value: "jollof rice", category: "preference", updated_at: "2026-01-01 01:00:00" },
    { key: "operator_name", value: "Ada", category: "identity", updated_at: "2026-01-01 02:00:00" },
    { key: "goal", value: "build robot", category: "fact", updated_at: "2026-01-01 03:00:00" },
  ];

  const cases: Array<{ input: string; expectedKey: string; expectedValue: string; lastFactKey?: string }> = [
    // Asserted replacement
    { input: "my home city is now Abuja", expectedKey: "home_city", expectedValue: "Abuja" },
    { input: "I moved from Lagos to Kano", expectedKey: "home_city", expectedValue: "Kano" },
    // Negated prior value
    { input: "not jollof rice, swallow", expectedKey: "favorite_food", expectedValue: "swallow" },
    { input: "instead of jollof rice, yam porridge", expectedKey: "favorite_food", expectedValue: "yam porridge" },
    { input: "no be Lagos, na Ilorin", expectedKey: "home_city", expectedValue: "Ilorin" },
    // Actuality marker + typos
    { input: "actully my goal is ship v2", expectedKey: "goal", expectedValue: "ship v2" },
    { input: "in fact my fav food is amala", expectedKey: "favorite_food", expectedValue: "amala" },
    // Explicit correction marker + typo
    { input: "corection: my city is Enugu", expectedKey: "home_city", expectedValue: "Enugu" },
    { input: "I ment Abuja, not Lagos", expectedKey: "home_city", expectedValue: "Abuja" },
    { input: "repalce Lagos with Kaduna", expectedKey: "home_city", expectedValue: "Kaduna" },
    // Redo / repeat marker
    { input: "I alredy said pounded yam", expectedKey: "favorite_food", expectedValue: "pounded yam", lastFactKey: "favorite_food" },
    { input: "let me say it again: my city is Ibadan", expectedKey: "home_city", expectedValue: "Ibadan" },
    // Prior-value-wrong statement + Pidgin
    { input: "that's wrng — it's Warri", expectedKey: "home_city", expectedValue: "Warri", lastFactKey: "home_city" },
    { input: "e no correct, na Jos", expectedKey: "home_city", expectedValue: "Jos", lastFactKey: "home_city" },
  ];

  for (const c of cases) {
    const parsed = detectCorrectionSemantics(c.input);
    assert.equal(parsed.isCorrection, true, `Expected correction detection for "${c.input}"`);
    const resolved = resolveCorrectionTargetKey(parsed, stored, { lastFactKey: c.lastFactKey || null });
    assert.equal(resolved.status, "resolved", `Expected resolved for "${c.input}", got ${JSON.stringify(resolved)}`);
    assert.equal(resolved.key, c.expectedKey, `Key mismatch for "${c.input}"`);
    assert.equal(
      resolved.newValue?.toLowerCase(),
      c.expectedValue.toLowerCase(),
      `Value mismatch for "${c.input}": got "${resolved.newValue}"`
    );
  }
});

// =========================================================================
// 2. LIVE HTTP: canonical correction beats aux voice learning, no stale aliases
// =========================================================================
test("Memory Correction Rule (Live HTTP): correction beats aux voice learning and verifies read-back", async () => {
  await withTempWorkspace(async (dirs) => {
    const app = await startEphemeralServer(dirs);
    try {
      // Seed polluted stale aliases + core memory
      app.ctx.memoryStore.saveMemory("home_city", "Lagos", "fact");
      app.ctx.memoryStore.saveMemory("favorite_food", "rice", "preference");
      app.ctx.coreMemory.recordCoreMemory("primary", { key: "home_city", value: "Lagos", source_face: "V.I.S.I.O.N." });
      app.ctx.coreMemory.recordCoreMemory("primary", { key: "favorite_food", value: "rice", source_face: "V.I.S.I.O.N." });

      // "I meant Abuja, not Lagos" MUST update canonical home_city — NOT aux voice_correction only!
      const r1 = await postChat(app.baseUrl, "I meant Abuja, not Lagos");
      assert.match(r1.response, /updated and verified/i);
      assert.match(r1.response, /home city/i);
      assert.match(r1.response, /Abuja/i);
      assert.equal(app.ctx.memoryStore.getMemory("home_city")?.value, "Abuja");
      assert.equal(app.ctx.memoryStore.getMemory("voice_correction_lagos"), null);
      assert.equal(
        app.ctx.coreMemory.recallCoreMemories("primary", "home_city")[0]?.value,
        "Abuja"
      );

      // Pidgin negated-prior replacement without naming the key
      const r2 = await postChat(app.baseUrl, "no be rice, na beans");
      assert.match(r2.response, /updated and verified/i);
      assert.match(r2.response, /favorite food/i);
      assert.match(r2.response, /beans/i);
      assert.equal(app.ctx.memoryStore.getMemory("favorite_food")?.value, "beans");

      // Typo + redo/repeat correction
      const r3 = await postChat(app.baseUrl, "actully I alredy said swallow");
      assert.match(r3.response, /updated and verified/i);
      assert.match(r3.response, /swallow/i);
      assert.equal(app.ctx.memoryStore.getMemory("favorite_food")?.value, "swallow");

      // Verify recall shows ONLY new values, stale nowhere
      const recallCity = await postChat(app.baseUrl, "where do I live?");
      assert.match(recallCity.response, /Abuja/i);
      assert.doesNotMatch(recallCity.response, /Lagos/i);

      const recallFood = await postChat(app.baseUrl, "what is my favorite food?");
      assert.match(recallFood.response, /swallow/i);
      assert.doesNotMatch(recallFood.response, /\b(?:rice|beans)\b/i);

      // Voice correction statements must be rejected with zero writes to any store
      const rVoice = await postChat(app.baseUrl, "I said check my tasks not tax");
      assert.match(rVoice.response, /rejected by the memory gate|not saved/i);
      assert.equal(app.ctx.memoryStore.getMemory("voice_correction_tax"), null);
    } finally {
      await app.close();
    }
  });
});

// =========================================================================
// 3. LIVE HTTP: ambiguous correction asks ONE short clarification, no false update
// =========================================================================
test("Memory Correction Rule (Live HTTP): ambiguous correction clarifies once with no false update claim", async () => {
  await withTempWorkspace(async (dirs) => {
    const app = await startEphemeralServer(dirs);
    try {
      app.ctx.memoryStore.saveMemory("home_city", "Lagos", "fact");
      app.ctx.memoryStore.saveMemory("favorite_food", "yam", "preference");

      // Missing new value ("change my city")
      const c1 = await postChat(app.baseUrl, "change my city");
      assert.match(c1.response, /what should i update|new value/i);
      assert.doesNotMatch(c1.response, /updated and verified/i);
      assert.equal(app.ctx.memoryStore.getMemory("home_city")?.value, "Lagos");

      // Follow-up reply completes & verifies the canonical update
      const c2 = await postChat(app.baseUrl, "Calabar");
      assert.match(c2.response, /updated and verified/i);
      assert.match(c2.response, /Calabar/i);
      assert.equal(app.ctx.memoryStore.getMemory("home_city")?.value, "Calabar");
      assert.equal(app.ctx.memoryStore.getMemory("ops_pending_correction_key"), null);

      // Reaction rejected with zero write and no profile correction prompt
      const c3 = await postChat(app.baseUrl, "that's wrong");
      assert.match(c3.response, /nothing was saved/i);
      assert.doesNotMatch(c3.response, /which saved detail|what is the new value|updated and verified/i);
    } finally {
      await app.close();
    }
  });
});

// =========================================================================
// 4. LIVE HTTP: compound sequential state + restart persistence + polluted aliases
// =========================================================================
test("Memory Correction Rule (Live HTTP): compound turn sees corrected value immediately & survives restart", async () => {
  await withTempWorkspace(async (dirs) => {
    const app1 = await startEphemeralServer(dirs);
    try {
      // Seed polluted legacy JSON aliases on disk
      const memFile = path.join(dirs.stateDir, "memories.json");
      fs.writeFileSync(
        memFile,
        JSON.stringify(
          [
            { key: "fav_food", value: "pasta", category: "preference", updated_at: "2026-01-01 00:00:00" },
            { key: "operator_favorite_food", value: "rice", category: "preference", updated_at: "2026-01-01 01:00:00" },
            { key: "city", value: "Lagos", category: "fact", updated_at: "2026-01-01 00:00:00" },
          ],
          null,
          2
        )
      );
      app1.ctx.memoryStore.reloadFromDisk?.();
    } finally {
      await app1.close();
    }

    // Restart server from the polluted disk state
    const app2 = await startEphemeralServer(dirs);
    try {
      // Compound turn: correction FIRST, recall in the SAME turn MUST show the NEW value!
      const comp1 = await postChat(app2.baseUrl, "Actually my favorite food is amala; what is my favorite food?");
      assert.match(comp1.response, /amala/i);
      assert.doesNotMatch(comp1.response, /\b(?:pasta|rice)\b/i);

      const comp2 = await postChat(app2.baseUrl, "no be Lagos, na Abuja; where do I live?");
      assert.match(comp2.response, /Abuja/i);
      assert.doesNotMatch(comp2.response, /Lagos/i);

      // Verify zero stale aliases remain in MemoryStore
      const foodRows = app2.ctx.memoryStore.listMemories().filter((m) => /food/i.test(m.key));
      const cityRows = app2.ctx.memoryStore.listMemories().filter((m) => /city/i.test(m.key));
      assert.equal(foodRows.length, 1, `Expected 1 food entry, got ${JSON.stringify(foodRows)}`);
      assert.equal(foodRows[0].value, "amala");
      assert.equal(cityRows.length, 1, `Expected 1 city entry, got ${JSON.stringify(cityRows)}`);
      assert.equal(cityRows[0].value, "Abuja");
    } finally {
      await app2.close();
    }

    // Reopen raw MemoryStore after shutdown to confirm durable disk persistence
    const reloaded = new MemoryStore(path.join(dirs.stateDir, "memories.json"));
    assert.equal(reloaded.getMemory("favorite_food")?.value, "amala");
    assert.equal(reloaded.getMemory("home_city")?.value, "Abuja");
    assert.equal(reloaded.getMemory("fav_food")?.value, "amala"); // alias lookup resolves to canonical
    assert.equal(reloaded.listMemories().filter((m) => /food/i.test(m.key)).length, 1);
    assert.equal(reloaded.listMemories().filter((m) => /city/i.test(m.key)).length, 1);
  });
});
