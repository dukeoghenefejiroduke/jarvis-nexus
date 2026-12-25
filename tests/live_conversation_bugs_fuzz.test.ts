import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createMindscapeApp } from "../server.js";
import { answerCreatorOrSystemMetaQuestion } from "../src/creatorIdentity.js";
import { isFictionalOrIdiomaticPhrase } from "../src/invariants.js";

function withTempDir(fn: (dir: string) => Promise<void> | void): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-live-fuzz-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true }));
}

function startHttp(app: import("express").Express): Promise<{ baseUrl: string; close: () => Promise<void> }> {
  return new Promise((resolve) => {
    const server = http.createServer(app);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({
        baseUrl: `http://127.0.0.1:${addr.port}`,
        close: () => new Promise<void>((res) => server.close(() => res())),
      });
    });
  });
}

async function sendChat(baseUrl: string, message: string): Promise<{ displayText: string; tools_used?: string[] }> {
  return (await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message }),
  }).then((r) => r.json())) as { displayText: string; tools_used?: string[] };
}

test("LIVE-FUZZ-1: Unconnected smart-home multi-action reports per-action honesty with zero queued/simulation claims", async () => {
  await withTempDir(async (dir) => {
    const ctx = createMindscapeApp({
      workspaceDir: path.join(dir, "ws"),
      stateDir: path.join(dir, "state"),
      seedWorkspace: false,
      enableCron: false,
    });
    const srv = await startHttp(ctx.app);
    try {
      const welcome = await sendChat(srv.baseUrl, "welcome home");
      assert.doesNotMatch(welcome.displayText, /\bqueued\b/i, "Must NOT claim actions were queued when unlinked");
      assert.doesNotMatch(welcome.displayText, /simulation only/i, "Must NOT claim simulation only for unlinked smart-home");
      assert.match(welcome.displayText, /Lights.*Not connected — no action taken/i);
      assert.match(welcome.displayText, /AC.*Not connected — no action taken/i);
      assert.match(welcome.displayText, /Front Door.*Not connected — no action taken/i);
      assert.match(welcome.displayText, /confirmation phrase/i);

      const dualUnlock = await sendChat(srv.baseUrl, "unlock my front door and turn on the living room light");
      assert.doesNotMatch(dualUnlock.displayText, /\bqueued\b/i);
      assert.doesNotMatch(dualUnlock.displayText, /simulation only/i);
      assert.match(dualUnlock.displayText, /Front Door \(Unlock\).*Not connected — no action taken/i);
      assert.match(dualUnlock.displayText, /security risk|confirmation phrase/i);
      assert.match(dualUnlock.displayText, /Living Room Light \(ON\).*Not connected — no action taken/i);

      const dualLockOff = await sendChat(srv.baseUrl, "lock front door and turn off lights");
      assert.doesNotMatch(dualLockOff.displayText, /\bqueued\b/i);
      assert.match(dualLockOff.displayText, /Front Door \(Lock\).*Not connected — no action taken/i);
      assert.match(dualLockOff.displayText, /Living Room Light \(OFF\).*Not connected — no action taken/i);
    } finally {
      await srv.close();
    }
  });
});

test("LIVE-FUZZ-2: Canonical short creator/purpose/protocol, registry-truth capabilities, and video/image/audio truth", async () => {
  const creator = answerCreatorOrSystemMetaQuestion("Who created you?");
  assert.equal(creator.matched, true);
  assert.ok(creator.answer && creator.answer.length < 300, "Creator reply must stay canonical and concise");
  assert.match(creator.answer, /Duke Oghenefejiro Duke/);
  assert.match(creator.answer, /Federal University Otuoke/);
  assert.match(creator.answer, /Team Polygon/);

  const purpose = answerCreatorOrSystemMetaQuestion("What is your purpose?");
  assert.equal(purpose.matched, true);
  assert.ok(purpose.answer && purpose.answer.length < 280);
  assert.match(purpose.answer, /honest|consent/i);

  const protocol = answerCreatorOrSystemMetaQuestion("What protocols do you support?");
  assert.equal(protocol.matched, true);
  assert.ok(protocol.answer && protocol.answer.length < 280);
  assert.match(protocol.answer, /honesty|consent|safety/i);

  await withTempDir(async (dir) => {
    const ctx = createMindscapeApp({
      workspaceDir: path.join(dir, "ws"),
      stateDir: path.join(dir, "state"),
      seedWorkspace: false,
      enableCron: false,
    });
    const srv = await startHttp(ctx.app);
    try {
      const caps = await sendChat(srv.baseUrl, "what real tools do you have?");
      assert.match(caps.displayText, /- \*\*Registered Tools:\*\* \d+/i);
      assert.doesNotMatch(caps.displayText, /^\|.*\|$/m);
      assert.match(caps.displayText, /video/i);
      assert.doesNotMatch(caps.displayText, /text-only mode/i);

      const img = await sendChat(srv.baseUrl, "generate a cinematic portrait image of a robot");
      assert.match(img.displayText, /Image generation is unavailable/i);
      assert.doesNotMatch(img.displayText, /https?:\/\//i, "Must NOT substitute external links");

      const vid = await sendChat(srv.baseUrl, "create a short mp4 video clip of a sunset");
      assert.match(vid.displayText, /Video generation is unavailable/i);
      assert.doesNotMatch(vid.displayText, /https?:\/\//i, "Must NOT substitute external links");

      const aud = await sendChat(srv.baseUrl, "compose an mp3 song about rain");
      assert.match(aud.displayText, /Audio\/music file generation is unavailable/i);
      assert.doesNotMatch(aud.displayText, /https?:\/\//i, "Must NOT substitute external links");
    } finally {
      await srv.close();
    }
  });
});

test("LIVE-FUZZ-3: Unified pending/schedule queries dedupe, separate overdue, and never leak profile facts", async () => {
  await withTempDir(async (dir) => {
    const ctx = createMindscapeApp({
      workspaceDir: path.join(dir, "ws"),
      stateDir: path.join(dir, "state"),
      seedWorkspace: false,
      enableCron: false,
    });
    // Seed profile + duplicate task/reminder + overdue reminder + upcoming task
    ctx.mindscape.memoryStore.saveMemory("favorite_food", "Jollof rice", "preference");
    ctx.mindscape.memoryStore.saveMemory("home_city", "Ilorin", "fact");
    ctx.mindscape.taskStore.createTask("Submit solar report", "", "high", "pending", "2020-01-01T09:00:00Z");
    ctx.mindscape.reminderStore.createReminder("Submit solar report", "2020-01-01T09:00:00Z");
    ctx.mindscape.reminderStore.createReminder("Call supervisor", "2099-12-30T10:00:00Z");

    const srv = await startHttp(ctx.app);
    try {
      for (const query of ["what do I have pending?", "what's on my schedule?", "anything due?"]) {
        const res = await sendChat(srv.baseUrl, query);
        assert.match(res.displayText, /2\*\*? pending items/i, `Expected 2 deduped items for "${query}", got: ${res.displayText}`);
        assert.match(res.displayText, /Overdue/i);
        assert.match(res.displayText, /Submit solar report/);
        assert.match(res.displayText, /Call supervisor/);
        assert.doesNotMatch(res.displayText, /Jollof rice|Ilorin/i, "Schedule query must NEVER leak profile facts");
      }
    } finally {
      await srv.close();
    }
  });
});

test("LIVE-FUZZ-4: Unseen relocation/Pidgin/conflict paraphrases + read-back-verified profile deletion", async () => {
  await withTempDir(async (dir) => {
    const ctx = createMindscapeApp({
      workspaceDir: path.join(dir, "ws"),
      stateDir: path.join(dir, "state"),
      seedWorkspace: false,
      enableCron: false,
    });
    const srv = await startHttp(ctx.app);
    try {
      const save1 = await sendChat(srv.baseUrl, "my favorite food is rice, remember");
      assert.match(save1.displayText, /rice/i);

      const move1 = await sendChat(srv.baseUrl, "I moved from Lagos to Ilorin");
      assert.match(move1.displayText, /Ilorin/i);
      assert.doesNotMatch(move1.displayText, /Lagos/i);
      assert.equal(ctx.mindscape.memoryStore.getMemory("home_city")?.value, "Ilorin");

      const pidginMove = await sendChat(srv.baseUrl, "i dey stay Abuja now");
      assert.match(pidginMove.displayText, /Abuja/i);
      assert.doesNotMatch(pidginMove.displayText, /Abuja now/i);
      assert.equal(ctx.mindscape.memoryStore.getMemory("home_city")?.value, "Abuja");

      const conflict = await sendChat(srv.baseUrl, "not rice, my favorite food is now swallow");
      assert.match(conflict.displayText, /swallow/i);
      assert.equal(ctx.mindscape.memoryStore.getMemory("favorite_food")?.value, "swallow");

      // Read-back-verified deletion across BOTH stores
      const delFood = await sendChat(srv.baseUrl, "delete my favorite food");
      assert.match(delFood.displayText, /Deleted.*favorite food.*verified/i);
      assert.equal(ctx.mindscape.memoryStore.getMemory("favorite_food"), null);
      const delAgain = await sendChat(srv.baseUrl, "forget my favorite food");
      assert.match(delAgain.displayText, /didn't have.*favorite food/i);

      // Fictional idioms stay tool-free
      assert.equal(isFictionalOrIdiomaticPhrase("launch a thousand ships in my poem"), true);
      assert.equal(isFictionalOrIdiomaticPhrase("search every corner of my heart"), true);
    } finally {
      await srv.close();
    }
  });
});

test("LIVE-FUZZ-5: HUD card deduplication keys, collapsed pipeline debug, and no separate caption bar", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");
  assert.doesNotMatch(html, /id=["']voiceCaptionBar["']/, "Separate voice caption bar must stay removed");
  assert.match(html, /<details class="pipeline-debug-details"[^>]*>/, "Pipeline debug details must exist");
  assert.doesNotMatch(html, /<details class="pipeline-debug-details"[^>]*\bopen\b/, "Pipeline debug must start collapsed");
  for (const tool of ["web_search_quick", "list_tasks", "wizie_smart_home", "hardware_actuate_device", "delete_memory", "save_memory"]) {
    assert.ok(html.includes(`name === '${tool}'`), `buildToolCardDedupKey must dedupe ${tool}`);
  }
});
