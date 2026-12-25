import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createMindscapeApp } from "../server.js";
import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { validateSafePublicUrl } from "../src/webAndSelfHeal.js";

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

test("CoreBrainMemory migration backfills user_profiles into core_self without column errors and wipes phone/email/core_self", () => {
  const tmpDir = makeTempDir("vision-core-parity-");
  try {
    const core = new CoreBrainMemory({
      dbPath: path.join(tmpDir, "core.sqlite"),
      stateDir: tmpDir,
    });
    const created = core.createOrGetPermanentUser({
      username: "parity_owner",
      pin: "1234",
      display_name: "Ngozi",
    });
    core.updateUserProfile(created.user.user_id, {
      display_name: "Ngozi",
      home_city: "Owerri",
      phone: "+2348011223344",
      email: "ngozi@example.org",
    });
    // Ensure core_self has zero rows for this user, forcing migrateAndCleanLegacyMemories backfill INSERT
    const rawDb = (core as unknown as { db: { prepare: (s: string) => { run: (...a: unknown[]) => void } } }).db;
    rawDb.prepare("DELETE FROM core_self WHERE user_id = ?").run(created.user.user_id);

    core.migrateAndCleanLegacyMemories();
    const recalled = core.recallCoreMemories(created.user.user_id);
    assert.equal(recalled.find((m) => m.key === "operator_name")?.value, "Ngozi");
    assert.equal(recalled.find((m) => m.key === "home_city")?.value, "Owerri");
    assert.equal(recalled.find((m) => m.key === "operator_phone")?.value, "+2348011223344");
    assert.equal(recalled.find((m) => m.key === "operator_email")?.value, "ngozi@example.org");

    const wiped = core.wipeUserPersonalData(created.user.user_id);
    assert.equal(wiped.wiped, true);
    assert.ok(wiped.cleared_tables.includes("core_self"));
    const afterProfile = core.getUserProfile(created.user.user_id);
    assert.equal(afterProfile?.phone, "");
    assert.equal(afterProfile?.email, "");
    assert.equal(afterProfile?.display_name, "");
    assert.equal(core.recallCoreMemories(created.user.user_id).length, 0);
    core.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("validateSafePublicUrl blocks bracketed IPv6, IPv4-mapped IPv6, ULA/link-local, and CGNAT hosts", () => {
  const blocked = [
    "http://[::1]/secret",
    "http://[::]/",
    "http://[::ffff:127.0.0.1]/admin",
    "http://[::ffff:169.254.169.254]/latest/meta-data",
    "http://[::ffff:7f00:1]/internal",
    "http://[fe80::1]/",
    "http://[fc00::1]/",
    "http://[fd12:3456::1]/",
    "http://100.64.0.1/",
    "http://sub.localhost/",
    "http://metadata.google.internal/",
  ];
  for (const url of blocked) {
    assert.throws(() => validateSafePublicUrl(url), `Should block private/local URL: ${url}`);
  }
  assert.equal(validateSafePublicUrl("https://example.org/docs").hostname, "example.org");
});

test("HTTP DELETE /api/memories reconciles MemoryStore, CoreBrainMemory, CognitiveBond, and avoids wildcard CORS", async () => {
  const tmpDir = makeTempDir("vision-http-parity-");
  const ctxApp = createMindscapeApp({
    workspaceDir: tmpDir,
    stateDir: tmpDir,
    dbPath: path.join(tmpDir, "core.sqlite"),
    enableCron: false,
  });
  const { server, baseUrl } = await listenApp(ctxApp.app);
  try {
    // Disallowed cross-origin request must not receive wildcard CORS
    const corsRes = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "https://untrusted.example.net" },
    });
    assert.equal(corsRes.headers.get("access-control-allow-origin"), null);

    // Same-host loopback origin may be reflected safely
    const localOriginRes = await fetch(`${baseUrl}/health`, {
      headers: { Origin: "http://localhost:3000" },
    });
    assert.equal(localOriginRes.headers.get("access-control-allow-origin"), "http://localhost:3000");

    // Save phone and email via chat so they persist into both MemoryStore and CoreBrainMemory
    await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "remember my phone is +2348055566677" }),
    });
    await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "my email is owner@example.org" }),
    });

    // Delete both via DELETE /api/memories?key=...
    const delPhone = await fetch(`${baseUrl}/api/memories?key=operator_phone`, { method: "DELETE" }).then((r) => r.json());
    const delEmail = await fetch(`${baseUrl}/api/memories?key=operator_email`, { method: "DELETE" }).then((r) => r.json());
    assert.equal(delPhone.success, true);
    assert.equal(delEmail.success, true);

    const health = await fetch(`${baseUrl}/health`).then((r) => r.json());
    assert.equal(health.memory_count, 0);
    assert.equal(health.sqlite_memory_count, 0);
    assert.equal(health.store_memory_count, 0);

    // Bulk delete clears both MemoryStore and CoreBrainMemory
    await fetch(`${baseUrl}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "home_city", value: "Uyo", category: "fact" }),
    });
    const bulkDel = await fetch(`${baseUrl}/api/memories?all=true&confirm=true`, { method: "DELETE" }).then((r) => r.json());
    assert.equal(bulkDel.success, true);
    const healthAfterBulk = await fetch(`${baseUrl}/health`).then((r) => r.json());
    assert.equal(healthAfterBulk.memory_count, 0);
    assert.equal(healthAfterBulk.sqlite_memory_count, 0);
    assert.equal(healthAfterBulk.store_memory_count, 0);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("HTTP chat handles whitespace, clean reminder titles, task CRUD with telemetry keywords, post-wizey preference/favorite saves, and capabilities summary", async () => {
  const tmpDir = makeTempDir("vision-chat-regression-");
  const ctxApp = createMindscapeApp({
    workspaceDir: tmpDir,
    stateDir: tmpDir,
    dbPath: path.join(tmpDir, "core.sqlite"),
    enableCron: false,
  });
  const { server, baseUrl } = await listenApp(ctxApp.app);
  try {
    const post = async (message: string) =>
      fetch(`${baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message }),
      }).then((r) => r.json());

    const wsRes = await post("     ");
    assert.match(String(wsRes.error || wsRes.response || ""), /Please provide a message/i);

    const capsRes = await post("what can you do");
    assert.match(String(capsRes.response || ""), /- \*\*Registered Tools:\*\*/i);
    assert.doesNotMatch(String(capsRes.response || ""), /\|.*\|/);
    assert.doesNotMatch(String(capsRes.response || ""), /OFFLINE MODE ACTIVE/i);

    const torchRes = await post("turn on the flashlight");
    assert.equal(String(torchRes.response || "").trim(), "Hardware flashlight bridge is not connected. No action was executed.");

    const voiceRes = await post("when i say touch i mean torch");
    assert.match(String(voiceRes.response || ""), /rejected by the memory gate/i);
    const voiceMems = await fetch(`${baseUrl}/api/memories`).then((r) => r.json());
    assert.ok(!(voiceMems.memories || []).some((m: { key: string }) => m.key.startsWith("voice_correction_")));

    const reactRes = await post("didn't turn on");
    assert.match(String(reactRes.response || ""), /Nothing was saved/i);
    assert.doesNotMatch(String(reactRes.response || ""), /which saved detail|what should i update|new value/i);

    const reactClauseRes = await post("still off, that did not work");
    assert.match(String(reactClauseRes.response || ""), /Nothing was saved/i);
    const reactMems = await fetch(`${baseUrl}/api/memories`).then((r) => r.json());
    assert.ok(!(reactMems.memories || []).some((m: { key: string }) => m.key === "occupation"));

    const prefRes = await post("remember my room preference is cool and quiet");
    assert.doesNotMatch(String(prefRes.response || ""), /OFFLINE MODE ACTIVE/i);
    assert.match(String(prefRes.response || ""), /Saved: room preference is cool and quiet/i);

    const foodRes = await post("my favorite food is jollof rice");
    assert.doesNotMatch(String(foodRes.response || ""), /OFFLINE MODE ACTIVE/i);
    assert.match(String(foodRes.response || ""), /jollof rice/i);

    const memsRes = await fetch(`${baseUrl}/api/memories`).then((r) => r.json());
    const memKeys = (memsRes.memories || []).map((m: { key: string }) => m.key);
    assert.ok(memKeys.includes("room_preference"), `Expected room_preference, got ${memKeys.join(",")}`);
    assert.ok(!memKeys.includes("my_room_preference"), "Should not store my_room_preference");
    assert.ok(!memKeys.some((k: string) => k.startsWith("user_fact_my_room_preference")), "Should not duplicate as user_fact_my_*");

    const recallRoom = await post("what is my room preference");
    assert.match(String(recallRoom.response || ""), /your room preference is \*\*cool and quiet\*\*/i);

    const remRes = await post("remind me in 2 hours to check the inverter");
    assert.match(String(remRes.response || ""), /check the inverter/i);
    const politeRemRes = await post("can you remind me to calibrate sensor array");
    assert.match(String(politeRemRes.response || ""), /Reminder saved: \*\*calibrate sensor array\*\*/i);
    const remsList = await fetch(`${baseUrl}/api/reminders`).then((r) => r.json());
    assert.equal(remsList.reminders?.[0]?.title, "check the inverter");
    assert.equal(remsList.reminders?.[1]?.title, "calibrate sensor array");

    const taskRes = await post("add task test inverter battery");
    assert.match(String(taskRes.response || ""), /Task saved: \*\*test inverter battery\*\*/i);
    assert.doesNotMatch(String(taskRes.response || ""), /Telemetry — Power/i);
    const politeTaskRes = await post("please add a task to check battery telemetry tomorrow");
    assert.match(String(politeTaskRes.response || ""), /Task saved: \*\*check battery telemetry tomorrow\*\*/i);
    assert.doesNotMatch(String(politeTaskRes.response || ""), /Permission Confirmation Required/i);
    const tasksList = await fetch(`${baseUrl}/api/tasks`).then((r) => r.json());
    assert.equal(tasksList.tasks?.[0]?.title, "test inverter battery");
    assert.equal(tasksList.tasks?.[1]?.title, "check battery telemetry tomorrow");

    const selfCheckRes = await post("check app state and health");
    assert.match(String(selfCheckRes.response || ""), /- \*\*Mode:\*\*/i);
    assert.doesNotMatch(String(selfCheckRes.response || ""), /OFFLINE MODE ACTIVE|\|.*\|/i);

    const multiRes = await post("1. What is 2 + 2?\n2. What is 3 + 3?\n3. What is 4 + 4?\n4. What is 5 + 5?");
    assert.match(String(multiRes.response || ""), /\*\*Completed \(4\):\*\*\n\n\*\*Task 1/i);
    assert.match(String(multiRes.response || ""), /Task 4/i);
    assert.doesNotMatch(String(multiRes.response || ""), /CONTINUE/i);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

