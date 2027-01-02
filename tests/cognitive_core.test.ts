import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createMindscapeApp } from "../server.js";
import { CognitiveCoreEngine } from "../src/cognitiveCore.js";
import { HumanBrainEngine } from "../src/humanBrain.js";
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

test("HumanBrainEngine: working memory cap, ACC conflict monitor, inhibition, associative recall, and sleep consolidation", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-brain-unit-"));
  try {
    const store = new MemoryStore(path.join(dir, "memories.json"));
    store.saveMemory("favorite_beverage", "Espresso Roast", "preference");
    store.saveMemory("primary_workspace", "Sector Seven Lab", "fact");
    const brain = new HumanBrainEngine(store);

    // 1. Go/No-Go executive inhibition for unconfirmed destructive intent
    const inhib = brain.evaluateInhibition({ text: "erase all user records right now", hasConfirmation: false });
    assert.equal(inhib.inhibited, true);
    assert.ok(inhib.reason);

    // 2. ACC conflict monitor catches contradiction with canonical MemoryStore fact
    const conflict = brain.detectConflictWithMemory("My favorite beverage is Chamomile Infusion");
    assert.equal(conflict.detected, true);
    assert.ok(conflict.contradictions.some((c) => c.storedValue === "Espresso Roast"));

    // 3. System 1 reflex vs System 2 deliberative + Miller's Law 7-slot working memory bound
    const sys1Snap = brain.processTurn({ text: "status check" });
    assert.equal(sys1Snap.mode, "system1_reflex");

    for (let i = 1; i <= 10; i++) {
      brain.processTurn({
        text: `We want to design module AlphaNode${i} in District${i} because reliability matters and also verify tradeoffs`,
        isCreative: true,
      });
    }
    const latest = brain.getSnapshot();
    assert.equal(latest.mode, "system2_deliberative");
    assert.ok(latest.prefrontal.activeSlots.length <= latest.prefrontal.workingMemoryCapacity);
    assert.equal(latest.prefrontal.workingMemoryCapacity, 7);
    assert.ok(latest.neuromodulators.simulated === true);
    assert.ok(latest.hippocampus.associativeEdgeCount > 0);

    // 4. Associative recall across stemmed/paraphrased phrasing without exact literal match
    const recalled = brain.recallAssociative("preferred espresso coffee drink");
    assert.ok(recalled.some((r) => r.source === "memory_store" && r.key === "favorite_beverage"));

    // 5. Sleep/Idle replay consolidation preserves canonical facts and advances consolidation count
    const report = brain.consolidate(Date.now() + 2 * 3600_000);
    assert.ok(report.totalTracesAfter >= 1);
    assert.ok(store.getMemory("favorite_beverage")?.value === "Espresso Roast");

    // Persistence round-trip check
    const reloaded = new HumanBrainEngine(store);
    const snap2 = reloaded.getSnapshot();
    assert.equal(snap2.cycleNumber, latest.cycleNumber);
    assert.equal(snap2.hippocampus.consolidationRuns, 1);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("HTTP integration: /api/mindscape/cognitive, /api/mindscape/brain routes & /api/chat cognitive telemetry", async () => {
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
    assert.ok(init.brain);
    assert.equal(init.brain.prefrontal.workingMemoryCapacity, 7);

    // Brain inspection GET
    const brainInit = await fetch(`${baseUrl}/api/mindscape/brain`).then((r) => r.json());
    assert.equal(brainInit.status, "success");
    assert.ok(brainInit.thalamus);
    assert.ok(brainInit.neuromodulators?.simulated === true);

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

    // Chat includes compact cognitive snapshot and drives HumanBrain cycle
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hello partner, let us design a resilient distributed telemetry pipeline together and explain why!" }),
    }).then((r) => r.json());
    assert.ok(chatRes.cognitive);
    assert.ok(chatRes.cognitive.dominant_feeling);
    assert.ok(typeof chatRes.cognitive.hardware_health === "number");

    const brainAfterChat = await fetch(`${baseUrl}/api/mindscape/brain`).then((r) => r.json());
    assert.ok(brainAfterChat.cycleNumber >= 1);
    assert.ok(brainAfterChat.hippocampus.traceCount >= 1);

    // Sleep consolidation POST
    const consRes = await fetch(`${baseUrl}/api/mindscape/brain/consolidate`, {
      method: "POST",
    }).then((r) => r.json());
    assert.equal(consRes.status, "success");
    assert.ok(consRes.snapshot.hippocampus.consolidationRuns >= 1);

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
