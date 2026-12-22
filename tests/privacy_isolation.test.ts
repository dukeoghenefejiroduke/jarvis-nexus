import Database from "better-sqlite3";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { redactSensitiveBridgePayload } from "../src/wsBridge.js";

test("Task 6: Strict multi-user SQLite isolation prevents cross-user data leakage", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-privacy-iso-"));
  const dbPath = path.join(tmpDir, "test.db");
  const mem = new CoreBrainMemory({ dbPath });

  const alice = mem.registerFleetOwner({
    username: "alice",
    pin: "1234",
    deviceId: "dev_alice_1",
    platform: "web",
  });
  const bob = mem.registerFleetOwner({
    username: "bob",
    pin: "5678",
    deviceId: "dev_bob_1",
    platform: "android",
  });
  assert.equal(alice.status, "created");
  assert.equal(bob.status, "created");

  mem.updateUserProfile(alice.user.user_id, {
    display_name: "Alice",
    home_city: "Lagos",
    health_notes: "Severe peanut allergy",
    preferences: { theme: "dark" },
  });
  mem.updateUserProfile(bob.user.user_id, {
    display_name: "Bob",
    home_city: "Abuja",
    health_notes: "Asthma inhaler",
    preferences: { theme: "light" },
  });

  const aliceProfile = mem.getUserProfile(alice.user.user_id);
  const bobProfile = mem.getUserProfile(bob.user.user_id);
  assert.equal(aliceProfile?.home_city, "Lagos");
  assert.equal(aliceProfile?.health_notes, "Severe peanut allergy");
  assert.equal(bobProfile?.home_city, "Abuja");
  assert.equal(bobProfile?.health_notes, "Asthma inhaler");

  // Conversation history isolation
  mem.recordConversationTurn({
    userId: alice.user.user_id,
    sessionId: "shared_sess_id",
    agentId: "jarvis",
    selectedAI: "J.A.R.V.I.S.",
    activeEngine: "Core",
    role: "user",
    content: "Alice secret note",
  });
  mem.recordConversationTurn({
    userId: bob.user.user_id,
    sessionId: "shared_sess_id",
    agentId: "jarvis",
    selectedAI: "J.A.R.V.I.S.",
    activeEngine: "Core",
    role: "user",
    content: "Bob private note",
  });

  const aliceExport = mem.exportUserBundle(alice.user.user_id);
  const bobExport = mem.exportUserBundle(bob.user.user_id);
  assert.ok(JSON.stringify(aliceExport).includes("Alice secret note"));
  assert.ok(!JSON.stringify(aliceExport).includes("Bob private note"));
  assert.ok(JSON.stringify(bobExport).includes("Bob private note"));
  assert.ok(!JSON.stringify(bobExport).includes("Alice secret note"));

  // Health notes encrypted at rest in raw SQLite row
  const rawDb = new Database(dbPath, { readonly: true });
  const rawAlice = rawDb
    .prepare("SELECT health_notes FROM user_profiles WHERE user_id = ?")
    .get(alice.user.user_id) as { health_notes: string };
  rawDb.close();
  assert.ok(rawAlice.health_notes.startsWith("enc:v1:"), "health_notes must be encrypted at rest");
  assert.ok(!rawAlice.health_notes.includes("peanut"), "plaintext health_notes must not appear in SQLite");

  // Audit log must not leak plaintext health_notes
  const aliceAudits = mem.listAccountAudit(alice.user.user_id, 20);
  assert.ok(!JSON.stringify(aliceAudits).includes("peanut"));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Task 6: One-time recovery tokens expire, block reuse, and notify existing devices", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-privacy-tok-"));
  const dbPath = path.join(tmpDir, "test.db");
  const mem = new CoreBrainMemory({ dbPath });

  const owner = mem.registerFleetOwner({
    username: "owner_tok",
    pin: "2468",
    deviceId: "dev_owner_1",
    platform: "web",
  });

  const baseNow = Date.now();
  const issued = mem.issueOneTimeRecoveryToken(owner.user.user_id, {
    ttlMs: 60_000,
    deviceLabel: "New Laptop",
    nowMs: baseNow,
  });

  // First valid use succeeds and notifies existing devices
  const firstUse = mem.consumeOneTimeRecoveryToken(issued.token, { nowMs: baseNow + 1000 });
  assert.equal(firstUse.ok, true);
  assert.equal(firstUse.userId, owner.user.user_id);
  assert.ok((firstUse.notifiedDeviceIds || []).includes("dev_owner_1"));

  // Reuse MUST fail
  const reuse = mem.consumeOneTimeRecoveryToken(issued.token, { nowMs: baseNow + 2000 });
  assert.equal(reuse.ok, false);
  assert.equal(reuse.reason, "already_used");

  // Expired token MUST fail
  const expired = mem.issueOneTimeRecoveryToken(owner.user.user_id, {
    ttlMs: 5_000,
    nowMs: baseNow,
  });
  const afterExpiry = mem.consumeOneTimeRecoveryToken(expired.token, { nowMs: baseNow + 10_000 });
  assert.equal(afterExpiry.ok, false);
  assert.equal(afterExpiry.reason, "expired");

  // Audit records notification event
  const audits = mem.listAccountAudit(owner.user.user_id, 20);
  assert.ok(audits.some((a) => a.category === "recovery_token_used"));

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("Task 6: WebSocket bridge redacts secrets and health_notes while preserving telemetry", () => {
  const redacted = redactSensitiveBridgePayload({
    device_id: "android_1",
    battery: 82,
    health_notes: "Diabetes medication",
    api_key: "sk-fake-example",
    nested: {
      pin: "1234",
      recovery_token: "rc_secret",
      status: "online",
    },
  });
  assert.equal(redacted.device_id, "android_1");
  assert.equal(redacted.battery, 82);
  assert.equal(redacted.health_notes, "[REDACTED]");
  assert.equal(redacted.api_key, "[REDACTED]");
  const nested = redacted.nested as Record<string, unknown>;
  assert.equal(nested.pin, "[REDACTED]");
  assert.equal(nested.recovery_token, "[REDACTED]");
  assert.equal(nested.status, "online");
});
