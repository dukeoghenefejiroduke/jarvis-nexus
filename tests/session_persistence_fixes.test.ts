import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";

test("session persistence: cold-start hydration gate, iframe cookie flags, and sliding refresh", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "vision-auth-persist-"));
  const srvCtx = createMindscapeApp({
    stateDir: tmp,
    dbPath: path.join(tmp, "core.db"),
    modelProvider: "mock",
  });
  let resolveGate!: () => void;
  const gate = new Promise<void>((r) => {
    resolveGate = r;
  });
  srvCtx.setCloudHydrationPromise(gate);
  const server = http.createServer(srvCtx.app);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  try {
    const sessionPromise = fetch(`${base}/api/account/session`, {
      headers: { Origin: base, "X-Forwarded-Proto": "https" },
    });
    setTimeout(() => {
      srvCtx.coreMemory.registerFleetOwner({
        username: "persist_acct",
        pin: "4321",
        deviceId: "dev_p1",
        hardwareSignature: "sig_p1",
        platform: "web",
      });
      resolveGate();
    }, 120);

    const sRes = await sessionPromise;
    const sJson = (await sRes.json()) as Record<string, unknown>;
    assert.equal(sRes.headers.get("x-frame-options"), null);
    assert.equal(sRes.headers.get("access-control-allow-credentials"), "true");
    assert.equal(sJson.status, "needs_link");

    const uRes = await fetch(`${base}/api/account/unlock`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Forwarded-Proto": "https",
        "x-device-signature": "sig_p1",
        "x-device-id": "dev_p1",
      },
      body: JSON.stringify({
        username: "persist_acct",
        pin: "4321",
        device_id: "dev_p1",
        platform: "web",
      }),
    });
    const setCookie = uRes.headers.get("set-cookie") || "";
    assert.match(setCookie, /vision_device_recovery=/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=None/i);
    assert.match(setCookie, /Secure/i);
    assert.match(setCookie, /Partitioned/i);
    const cookiePair = setCookie.split(";")[0];

    const reloadRes = await fetch(`${base}/api/account/session`, {
      headers: {
        Cookie: cookiePair,
        "X-Forwarded-Proto": "https",
        "x-device-signature": "sig_p1",
        "x-device-id": "dev_p1",
      },
    });
    const reloadJson = (await reloadRes.json()) as Record<string, unknown>;
    assert.equal(reloadJson.status, "authenticated");
    assert.equal(reloadJson.matched_by, "recovery_token");
    assert.match(reloadRes.headers.get("set-cookie") || "", /Max-Age=31536000/);

    // Non-empty PIN-less account stays authenticated via device signature/id without cookie
    const noPinTmp = fs.mkdtempSync(path.join(os.tmpdir(), "vision-auth-nopin-"));
    const noPinCtx = createMindscapeApp({
      stateDir: noPinTmp,
      dbPath: path.join(noPinTmp, "core.db"),
      modelProvider: "mock",
    });
    const noPinServer = http.createServer(noPinCtx.app);
    await new Promise<void>((r) => noPinServer.listen(0, "127.0.0.1", r));
    try {
      const nAddr = noPinServer.address() as { port: number };
      const nBase = `http://127.0.0.1:${nAddr.port}`;
      const regRes = await fetch(`${nBase}/api/account/register`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-device-signature": "sig_np1",
          "x-device-id": "dev_np1",
        },
        body: JSON.stringify({ username: "nopin_acct", device_id: "dev_np1", platform: "web" }),
      });
      assert.equal(regRes.status, 200);
      const reloadNoCookie = await fetch(`${nBase}/api/account/session`, {
        headers: { "x-device-signature": "sig_np1", "x-device-id": "dev_np1" },
      });
      const reloadNoCookieJson = (await reloadNoCookie.json()) as Record<string, unknown>;
      assert.equal(reloadNoCookieJson.status, "authenticated");
    } finally {
      noPinServer.close();
      noPinCtx.coreMemory.close();
      fs.rmSync(noPinTmp, { recursive: true, force: true });
    }
  } finally {
    server.close();
    srvCtx.coreMemory.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
