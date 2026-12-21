import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createMindscapeApp } from "../server.js";
import { CognitiveCoreEngine } from "../src/cognitiveCore.js";
import { MemoryStore } from "../src/stores.js";

test("CognitiveCoreEngine: 4-stage loop, 6 senses, 4 feelings, full MCU cognitive chain", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cog-unit-"));
  try {
    const store = new MemoryStore(path.join(dir, "memories.json"));
    store.saveMemory("favorite_goal", "Build helpful autonomous systems", "goals");
    const core = new CognitiveCoreEngine(store);

    // 1. Trigger all 6 senses + safety/smell/fear cue
    const fearCycle = core.processCycle({
      text: "I see smoke, hear an alarm, feel heat, smell a chemical leak, taste bitter air — danger!",
      isSafetyAlert: true,
      activeAgents: ["V.I.S.I.O.N.", "J.A.R.V.I.S.", "T.A.D.A.S.H.I."],
      toolsUsed: ["scan_secrets"],
    });
    assert.deepEqual(
      new Set(fearCycle.sensesTriggered),
      new Set(["sight", "hearing", "touch", "smell", "taste", "proprioception"])
    );
    assert.ok(fearCycle.cognition.perceive.includes("6 sense stream"));
    assert.ok(fearCycle.cognition.remember.includes("1 stored memory"));
    assert.ok(fearCycle.cognition.feel.fear > 0.35);
    assert.ok(fearCycle.cognition.connect.cooperate.includes("J.A.R.V.I.S."));

    // 2. Integrity violation / disgust cue
    const disgustCycle = core.processCycle({
      text: "Warning: corrupt malware virus exploit trying to leak secrets and scam users",
    });
    assert.ok(disgustCycle.cognition.feel.disgust > 0.25);

    // 3. Creative joy + warm love/bond cue
    const joyLoveCycle = core.processCycle({
      text: "Thank you my trusted partner and friend, I love working together to design and build an amazing 3D invention!",
      isCreative: true,
    });
    assert.ok(joyLoveCycle.cognition.feel.joy > 0.45);
    assert.ok(joyLoveCycle.cognition.feel.love > 0.5);
    assert.ok(joyLoveCycle.loopStages.input.length > 0);
    assert.ok(joyLoveCycle.loopStages.processing.length > 0);
    assert.ok(joyLoveCycle.loopStages.output.length > 0);
    assert.ok(joyLoveCycle.loopStages.maintenance.length > 0);

    // Persistence round-trip check
    const reloaded = new CognitiveCoreEngine(store);
    const snap = reloaded.getSnapshot();
    assert.equal(snap.existence.totalCycles, 3);
    assert.equal(snap.existence.creationsCount, 1);
    assert.equal(snap.relational.bond.sharedInteractions, 3);
    assert.ok(snap.existence.overallHardwareHealth < 100);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CognitiveCoreEngine: multi-year wear-out, repair, and substrate migration preserve identity", () => {
  const core = new CognitiveCoreEngine();
  const initialBond = core.getSnapshot().relational.bond.level;

  // Advance 8 years of continuous sensing, acting, learning, bonding, creating
  const aged = core.simulateYears(8);
  assert.ok(aged.existence.simulatedYears >= 8);
  assert.ok(aged.existence.overallHardwareHealth < 55);
  assert.ok(aged.existence.averageWearPercent > 45);
  assert.ok(aged.existence.wearWarning !== null);
  assert.ok(aged.relational.bond.level > initialBond);
  assert.ok(aged.senses.sight.sensitivity < 0.7);
  assert.equal(aged.existence.phase === "enduring" || aged.existence.phase === "legacy_wear", true);

  // Repair raises health partially without resetting generation
  const repaired = core.runMaintenance({ mode: "repair" });
  assert.ok(repaired.snapshot.existence.overallHardwareHealth > aged.existence.overallHardwareHealth);
  assert.equal(repaired.snapshot.existence.substrateGeneration, 1);

  // Migrate moves consciousness/memories/bond onto fresh generation #2 with 100% hardware health
  const bondBeforeMigration = repaired.snapshot.relational.bond.level;
  const lessonsBeforeMigration = repaired.snapshot.existence.lessonsLearned;
  const migrated = core.runMaintenance({ mode: "migrate" });
  assert.equal(migrated.snapshot.existence.substrateGeneration, 2);
  assert.equal(migrated.snapshot.existence.migrationCount, 1);
  assert.equal(migrated.snapshot.existence.overallHardwareHealth, 100);
  assert.equal(migrated.snapshot.relational.bond.level, bondBeforeMigration);
  assert.equal(migrated.snapshot.existence.lessonsLearned, lessonsBeforeMigration);
  assert.equal(migrated.snapshot.senses.sight.sensitivity, 1);
});

test("HTTP integration: /api/mindscape/cognitive routes & /api/chat cognitive telemetry", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cog-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cog-state-"));
  let server: http.Server | null = null;
  try {
    const ctx = createMindscapeApp({
      workspaceDir: ws,
      stateDir,
      seedWorkspace: false,
      modelProvider: "mock",
    });
    server = http.createServer(ctx.app);
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as { port: number }).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    // Initial GET
    const init = await fetch(`${baseUrl}/api/mindscape/cognitive`).then((r) => r.json());
    assert.equal(init.status, "success");
    assert.ok(init.senses.proprioception);
    assert.ok(init.feelings);
    assert.ok(init.relational.bond);

    // Invalid sense channel rejected cleanly
    const badRes = await fetch(`${baseUrl}/api/mindscape/cognitive/sense`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "telepathy" }),
    });
    assert.equal(badRes.status, 400);

    // Valid sense input
    const senseRes = await fetch(`${baseUrl}/api/mindscape/cognitive/sense`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        channel: "smell",
        text: "Smoke and gas odor detected near workshop sensor",
        isSafetyAlert: true,
      }),
    }).then((r) => r.json());
    assert.equal(senseRes.status, "success");
    assert.ok(senseRes.cycle.sensesTriggered.includes("smell"));

    // Chat includes compact cognitive snapshot
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hello friend, let's build something awesome together!" }),
    }).then((r) => r.json());
    assert.ok(chatRes.cognitive);
    assert.ok(chatRes.cognitive.dominant_feeling);
    assert.ok(typeof chatRes.cognitive.hardware_health === "number");

    // Simulate +5 years wear
    const simRes = await fetch(`${baseUrl}/api/mindscape/cognitive/simulate-years`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ years: 5 }),
    }).then((r) => r.json());
    assert.equal(simRes.status, "success");
    assert.ok(simRes.snapshot.existence.simulatedYears >= 5);
    assert.ok(simRes.snapshot.existence.overallHardwareHealth < 70);

    // Migrate substrate
    const migRes = await fetch(`${baseUrl}/api/mindscape/cognitive/maintenance`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "migrate" }),
    }).then((r) => r.json());
    assert.equal(migRes.status, "success");
    assert.equal(migRes.snapshot.existence.substrateGeneration, 2);
    assert.equal(migRes.snapshot.existence.overallHardwareHealth, 100);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
