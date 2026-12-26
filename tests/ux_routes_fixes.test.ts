import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";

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

test("UX route fixes: DELETE /api/files lifecycle and path traversal protection", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-ux-files-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-ux-files-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl } = await listen(ctx);

  try {
    // Missing filename -> 400
    const missingRes = await fetch(`${baseUrl}/api/files`, { method: "DELETE" });
    assert.equal(missingRes.status, 400);

    // Nonexistent file -> 404
    const notFoundRes = await fetch(`${baseUrl}/api/files?filename=absent_item.txt`, { method: "DELETE" });
    assert.equal(notFoundRes.status, 404);

    // Path traversal -> rejected by sandboxed FileManager (400 or 404, never 200)
    const traversalRes = await fetch(`${baseUrl}/api/files?filename=${encodeURIComponent("../../etc/passwd")}`, {
      method: "DELETE",
    });
    assert.ok(traversalRes.status === 400 || traversalRes.status === 404, `Expected 400 or 404, got ${traversalRes.status}`);

    // Create -> list -> delete -> confirm gone
    const createRes = await fetch(`${baseUrl}/api/files/create`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ filename: "note_check.txt", content: "verify lifecycle" }),
    });
    assert.equal(createRes.status, 200);

    const deleteRes = await fetch(`${baseUrl}/api/files?filename=note_check.txt`, { method: "DELETE" });
    assert.equal(deleteRes.status, 200);
    const deleteJson = (await deleteRes.json()) as { success: boolean; filename: string };
    assert.equal(deleteJson.success, true);
    assert.equal(deleteJson.filename, "note_check.txt");

    const secondDelete = await fetch(`${baseUrl}/api/files?filename=note_check.txt`, { method: "DELETE" });
    assert.equal(secondDelete.status, 404);
  } finally {
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("UX route fixes: POST /api/myapps/permissions/confirm validates input and handles missing IDs", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-ux-perm-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-ux-perm-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl } = await listen(ctx);

  try {
    // Missing confirmation_id -> 400
    const badRes = await fetch(`${baseUrl}/api/myapps/permissions/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved: true }),
    });
    assert.equal(badRes.status, 400);

    // Unknown confirmation_id -> 404
    const notFoundRes = await fetch(`${baseUrl}/api/myapps/permissions/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation_id: "missing-id", approved: false }),
    });
    assert.equal(notFoundRes.status, 404);
  } finally {
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
