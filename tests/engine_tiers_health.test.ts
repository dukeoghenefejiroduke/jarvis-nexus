import assert from "node:assert/strict";
import test from "node:test";
import { ENGINE_TIERS, EngineHealthTracker } from "../src/engineHealth.js";

test("Task 5: Engine tiers protect Tier 0 Core engines and support Tier 2 feature flags", () => {
  assert.equal(ENGINE_TIERS.memory, 0);
  assert.equal(ENGINE_TIERS.safety, 0);
  assert.equal(ENGINE_TIERS.voice, 0);
  assert.equal(ENGINE_TIERS.core, 0);
  assert.equal(ENGINE_TIERS.search, 1);
  assert.equal(ENGINE_TIERS.emergency, 1);
  assert.equal(ENGINE_TIERS.home, 2);
  assert.equal(ENGINE_TIERS.builder, 2);
  assert.equal(ENGINE_TIERS.wearable, 2);
  assert.equal(ENGINE_TIERS.hologram, 2);

  const tracker = new EngineHealthTracker({ builder: true, home: true });
  // Tier 0 cannot be disabled
  assert.equal(tracker.setEnabled("safety", false), false);
  assert.equal(tracker.isEnabled("safety"), true);
  assert.equal(tracker.setEnabled("core", false), false);
  assert.equal(tracker.isEnabled("core"), true);

  // Tier 2 can be toggled off cleanly
  assert.equal(tracker.setEnabled("wearable", false), true);
  assert.equal(tracker.isEnabled("wearable"), false);
  assert.equal(tracker.getEngineHealth("wearable").status, "disabled");
});

test("Task 5: Isolated Builder and Home failures degrade gracefully while Core chat keeps working", async () => {
  const tracker = new EngineHealthTracker();

  const homeResult = await tracker.runIsolated(
    "home",
    async () => {
      throw new Error("ESP32 bridge timeout");
    },
    { status: "degraded", reply: "Home control is temporarily unavailable, but I'm still here." }
  );
  assert.equal(homeResult.ok, false);
  assert.equal(homeResult.degraded, true);
  assert.equal(homeResult.error, "ESP32 bridge timeout");
  assert.equal(homeResult.value.status, "degraded");

  const builderResult = await tracker.runIsolated(
    "builder",
    async () => {
      throw new Error("Three.js compiler crashed");
    },
    { status: "degraded", reply: "3D builder hit a snag, switching to text explanation." }
  );
  assert.equal(builderResult.ok, false);
  assert.equal(builderResult.degraded, true);

  // Core chat continues responding cleanly
  const coreResult = await tracker.runIsolated(
    "core",
    async () => ({ reply: "I'm still here and talking normally." }),
    { reply: "fallback" }
  );
  assert.equal(coreResult.ok, true);
  assert.equal(coreResult.value.reply, "I'm still here and talking normally.");

  const snapshot = tracker.getSnapshot();
  assert.equal(snapshot.summary.tier0Healthy, true);
  assert.equal(snapshot.summary.degraded, 2);

  const homeHealth = snapshot.engines.find((e) => e.engine === "home");
  assert.ok(homeHealth);
  assert.equal(homeHealth.errorCount, 1);
  assert.equal(homeHealth.totalCalls, 1);
  assert.equal(homeHealth.errorRate, 1);
  assert.equal(homeHealth.lastFailure, "ESP32 bridge timeout");
  assert.equal(homeHealth.status, "degraded");

  const builderHealth = snapshot.engines.find((e) => e.engine === "builder");
  assert.ok(builderHealth);
  assert.equal(builderHealth.lastFailure, "Three.js compiler crashed");
  assert.equal(builderHealth.status, "degraded");
});
