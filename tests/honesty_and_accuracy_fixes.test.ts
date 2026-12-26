import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import { sanitizeModelResponseText } from "../src/agent.js";
import { webSearchQuick } from "../src/webAndSelfHeal.js";

function listen(ctx: ReturnType<typeof createMindscapeApp>): Promise<{
  server: http.Server;
  baseUrl: string;
}> {
  const server = http.createServer(ctx.app);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("Honesty & accuracy fixes: sanitizer strips em-dash/colon filler and weather rejects punctuation-only cities", async () => {
  assert.equal(sanitizeModelResponseText("Sure thing—here is the real answer."), "here is the real answer.");
  assert.equal(sanitizeModelResponseText("certainly: check the breaker first."), "check the breaker first.");
  assert.equal(sanitizeModelResponseText("In summary, two items remain."), "two items remain.");

  const wRes = await webSearchQuick("what is the weather right now ?", async () => {
    throw new Error("should not call external geocoder for punctuation-only query");
  });
  assert.equal(wRes.status, "needs_location");
  assert.match(String(wRes.summary), /which city/i);
  assert.doesNotMatch(String(wRes.summary), /"\?"/);
});

test("Honesty & accuracy fixes: guest-mode notes/files/profile/messages/hardware replies never lie or contradict", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-honesty-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-honesty-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl } = await listen(ctx);

  const ask = async (message: string, guestMode: boolean) => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, guest_mode: guestMode }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as { response: string; tool_activity?: Array<{ tool: string }> };
  };

  try {
    // 1. Phone messages cannot be read from a folder
    const msgs = await ask("read my messages", true);
    assert.match(msgs.response, /can't read your sms|no messaging app is connected/i);
    assert.doesNotMatch(msgs.response, /which file or folder/i);

    // 2. Guest mode profile must NOT prepend contradictory "I remember,"
    const prof = await ask("who am i?", true);
    assert.match(prof.response, /signed-out guest session/i);
    assert.doesNotMatch(prof.response, /^I remember,/i);

    // 3. Guest mode list my notes / list my files are explicitly honest
    const gNotes = await ask("list my notes", true);
    assert.match(gNotes.response, /signed-out guest session/i);

    const gFiles = await ask("list my files", true);
    assert.match(gFiles.response, /signed-out guest session/i);
    assert.doesNotMatch(gFiles.response, /file system/i);

    // 4. Signed-in list my files uses real workspace tool & reports real file
    fs.writeFileSync(path.join(wsDir, "inverter_log.txt"), "ok");
    const sFiles = await ask("list my files", false);
    assert.match(sFiles.response, /inverter_log\.txt/);
    assert.ok(sFiles.tool_activity?.some((t) => t.tool === "list_files"));

    // 5. Blocked hardware actuation surfaces real reason instead of bare "(blocked)"
    const hw = await ask("turn on my bedroom light", true);
    assert.match(hw.response, /guest mode|sign in|create your account/i);
  } finally {
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
