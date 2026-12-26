import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";

async function startTestServer() {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-fleet-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-fleet-st-"));
  const ctx = createMindscapeApp({
    workspaceDir,
    stateDir,
    modelProvider: "mock",
    enableCron: false,
  });
  const server = http.createServer(ctx.app);
  const detachWs = ctx.attachWebSocketBridge(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr !== "string");
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const cleanup = async () => {
    detachWs();
    ctx.systemWatchdog.stop();
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    ctx.coreMemory.close();
    fs.rmSync(workspaceDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  };
  return { ctx, baseUrl, cleanup };
}

function extractCookie(res: Response): string {
  return (res.headers.get("set-cookie") || "").split(";")[0];
}

test("Multi-User Fleet: One Account Per Person, One Fleet = One Name, and Owner Device Lock", async () => {
  const { ctx, baseUrl, cleanup } = await startTestServer();
  try {
    // 1. Android creates Duke -> becomes Owner Device (Device #1)
    const dukeRes = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_duke_android",
      },
      body: JSON.stringify({ username: "Duke", pin: "2468", platform: "android" }),
    });
    assert.equal(dukeRes.status, 200);
    const dukeCookie = extractCookie(dukeRes);
    const dukeJson = (await dukeRes.json()) as {
      user: { user_id: string; username: string; owner_device_id: string };
      device: { device_id: string; is_owner_device: boolean; display_label: string };
    };
    assert.equal(dukeJson.user.username, "Duke");
    assert.equal(dukeJson.device.is_owner_device, true);
    assert.equal(dukeJson.user.owner_device_id, dukeJson.device.device_id);

    // 2. Owner Device generates Link Codes for PC, iOS, and Tablet
    const genCode = async () => {
      const r = await fetch(`${baseUrl}/api/account/link-code`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: dukeCookie, "x-device-signature": "sig_duke_android" },
      });
      assert.equal(r.status, 200);
      return ((await r.json()) as { code: string }).code;
    };

    const pcRes = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_pc" },
      body: JSON.stringify({ link_code: await genCode(), platform: "windows" }),
    });
    assert.equal(pcRes.status, 200);
    const pcCookie = extractCookie(pcRes);

    const iosRes = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_ios" },
      body: JSON.stringify({ link_code: await genCode(), platform: "ios" }),
    });
    assert.equal(iosRes.status, 200);
    const iosCookie = extractCookie(iosRes);

    const tabRes = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_tablet" },
      body: JSON.stringify({ link_code: await genCode(), platform: "tablet" }),
    });
    assert.equal(tabRes.status, 200);
    const tabCookie = extractCookie(tabRes);

    // All linked devices are full Owners — PC can also generate Link Codes (no 403 OWNER_DEVICE_ONLY)
    const pcCodeRes = await fetch(`${baseUrl}/api/account/link-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: pcCookie, "x-device-signature": "sig_duke_pc" },
    });
    assert.equal(pcCodeRes.status, 200);
    const pcGeneratedCode = ((await pcCodeRes.json()) as { code: string }).code;
    assert.match(pcGeneratedCode, /^\d{6}$/);

    // 3. PC cannot create John -> 409 DEVICE_ALREADY_LINKED
    const pcJohn = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: pcCookie, "x-device-signature": "sig_duke_pc" },
      body: JSON.stringify({ username: "John", pin: "1111", platform: "windows" }),
    });
    assert.equal(pcJohn.status, 409);
    assert.equal(((await pcJohn.json()) as { code: string }).code, "DEVICE_ALREADY_LINKED");

    // 4. iOS cannot sign in as John -> 409 DEVICE_ALREADY_LINKED
    const iosJohn = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: iosCookie, "x-device-signature": "sig_duke_ios" },
      body: JSON.stringify({ username: "John", pin: "1111", platform: "ios" }),
    });
    assert.equal(iosJohn.status, 409);
    assert.equal(((await iosJohn.json()) as { code: string }).code, "DEVICE_ALREADY_LINKED");

    // 5. Tablet cannot create Paul -> 409 DEVICE_ALREADY_LINKED
    const tabPaul = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: tabCookie, "x-device-signature": "sig_duke_tablet" },
      body: JSON.stringify({ username: "Paul", pin: "2222", platform: "tablet" }),
    });
    assert.equal(tabPaul.status, 409);
    assert.equal(((await tabPaul.json()) as { code: string }).code, "DEVICE_ALREADY_LINKED");

    // All 4 devices belong to Duke only
    const dukeDevices = ctx.coreMemory.listUserDevices(dukeJson.user.user_id);
    assert.equal(dukeDevices.length, 4);
    assert.ok(dukeDevices.every((d) => d.user_id === dukeJson.user.user_id));

    // Username is immutable at SQLite trigger level
    assert.throws(
      () => ctx.coreMemory.attemptRawUpdateUsername(dukeJson.user.user_id, "Johnny"),
      /USERNAME_IMMUTABLE/
    );

    // 6. Person 2 on a brand-new device CAN create Praise (and Praise is locked to Praise only)
    const praiseRes = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_praise_phone" },
      body: JSON.stringify({ username: "Praise", pin: "7777", platform: "android" }),
    });
    assert.equal(praiseRes.status, 200);
    const praiseCookie = extractCookie(praiseRes);
    const praiseJson = (await praiseRes.json()) as { user: { user_id: string; username: string } };
    assert.equal(praiseJson.user.username, "Praise");
    assert.notEqual(praiseJson.user.user_id, dukeJson.user.user_id);

    const praiseTryDuke = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: praiseCookie, "x-device-signature": "sig_praise_phone" },
      body: JSON.stringify({ username: "Paul", pin: "3333", platform: "android" }),
    });
    assert.equal(praiseTryDuke.status, 409);
    assert.equal(((await praiseTryDuke.json()) as { code: string }).code, "DEVICE_ALREADY_LINKED");

    // 7. Strict WHERE user_id = ? isolation (zero cross-user reads)
    ctx.coreMemory.recordConversationTurn({
      userId: dukeJson.user.user_id,
      sessionId: "shared_sid",
      agentId: "vision",
      selectedAI: "V.I.S.I.O.N.",
      activeEngine: "Core",
      role: "user",
      content: "Duke private secret note",
      hologramMode: "AI_CORE",
    });
    ctx.coreMemory.recordConversationTurn({
      userId: praiseJson.user.user_id,
      sessionId: "shared_sid",
      agentId: "vision",
      selectedAI: "V.I.S.I.O.N.",
      activeEngine: "Core",
      role: "user",
      content: "Praise private secret note",
      hologramMode: "AI_CORE",
    });
    ctx.coreMemory.upsertMyAppPermission({
      userId: dukeJson.user.user_id,
      appId: "calendar_app",
      appName: "Duke Calendar",
      accessLevel: "TRUSTED",
    });
    ctx.coreMemory.upsertMyAppPermission({
      userId: praiseJson.user.user_id,
      appId: "calendar_app",
      appName: "Praise Calendar",
      accessLevel: "READ_ONLY",
    });
    ctx.coreMemory.saveSpatialCoordinate({
      userId: dukeJson.user.user_id,
      sessionId: "shared_sid",
      agentId: "edith",
      locationName: "Duke HQ",
      lat: 6.5,
      lon: 3.3,
      zoomAltitude: 5,
      markers: [],
    });

    const dukeTurns = ctx.coreMemory.getSharedConversationHistory("shared_sid", 10, dukeJson.user.user_id);
    const praiseTurns = ctx.coreMemory.getSharedConversationHistory("shared_sid", 10, praiseJson.user.user_id);
    assert.equal(dukeTurns.length, 1);
    assert.equal(dukeTurns[0].content, "Duke private secret note");
    assert.equal(praiseTurns.length, 1);
    assert.equal(praiseTurns[0].content, "Praise private secret note");
    assert.equal(ctx.coreMemory.getMyAppPermission("calendar_app", dukeJson.user.user_id)?.access_level, "TRUSTED");
    assert.equal(ctx.coreMemory.getMyAppPermission("calendar_app", praiseJson.user.user_id)?.access_level, "READ_ONLY");
    assert.equal(ctx.coreMemory.getLatestSpatialCoordinate("shared_sid", praiseJson.user.user_id), null);
    assert.equal(ctx.coreMemory.getLatestSpatialCoordinate("shared_sid", dukeJson.user.user_id)?.location_name, "Duke HQ");

    // 8. Delete -> Reinstall -> "Welcome back, Duke. Enter PIN." -> unlock restores same user_id & data
    const reinstallRes = await fetch(`${baseUrl}/api/account/session`, {
      headers: { "x-device-signature": "sig_duke_android" },
    });
    const reinstallJson = (await reinstallRes.json()) as { status: string; needs_pin: boolean; message: string };
    assert.equal(reinstallJson.status, "welcome_back");
    assert.equal(reinstallJson.needs_pin, true);
    assert.equal(reinstallJson.message, "Welcome back, Duke. Enter PIN.");

    const badUnlock = await fetch(`${baseUrl}/api/account/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_android" },
      body: JSON.stringify({ pin: "0000" }),
    });
    assert.equal(badUnlock.status, 401);

    const goodUnlock = await fetch(`${baseUrl}/api/account/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_android" },
      body: JSON.stringify({ pin: "2468" }),
    });
    assert.equal(goodUnlock.status, 200);
    assert.equal(((await goodUnlock.json()) as { user: { user_id: string } }).user.user_id, dukeJson.user.user_id);

    // 9. Unlink requires PIN confirm; after unlink, Tablet can register a brand-new user cleanly
    const badUnlink = await fetch(`${baseUrl}/api/account/unlink`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: tabCookie, "x-device-signature": "sig_duke_tablet" },
      body: JSON.stringify({ pin: "9999" }),
    });
    assert.equal(badUnlink.status, 401);

    const okUnlink = await fetch(`${baseUrl}/api/account/unlink`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: tabCookie, "x-device-signature": "sig_duke_tablet" },
      body: JSON.stringify({ pin: "2468" }),
    });
    assert.equal(okUnlink.status, 200);
    assert.equal(ctx.coreMemory.listUserDevices(dukeJson.user.user_id).length, 3);

    const tabSwitchToPaul = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_tablet" },
      body: JSON.stringify({ username: "Paul", pin: "5555", platform: "tablet" }),
    });
    assert.equal(tabSwitchToPaul.status, 200);
    assert.equal(((await tabSwitchToPaul.json()) as { user: { username: string } }).user.username, "Paul");
  } finally {
    await cleanup();
  }
});

test("Account Recovery (12-word code rotation), PIN Lockout, Atomic Link Codes & Guest Mode Isolation", async () => {
  const { ctx, baseUrl, cleanup } = await startTestServer();
  try {
    // 1. Brand-new device allows Guest Mode (no account created)
    const guestSession = await fetch(`${baseUrl}/api/account/session`, {
      headers: { "x-device-signature": "sig_guest_fresh" },
    });
    const guestSessJson = (await guestSession.json()) as { allow_guest: boolean; device_is_linked: boolean };
    assert.equal(guestSessJson.allow_guest, true);
    assert.equal(guestSessJson.device_is_linked, false);

    // Guest can chat across faces without persisting anything to DB
    const guestChat = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_guest_fresh" },
      body: JSON.stringify({ message: "Calculate 17 * 23", face: "jarvis", guest_mode: true }),
    });
    assert.equal(guestChat.status, 200);
    const guestChatJson = (await guestChat.json()) as {
      guest_mode: boolean;
      connected_devices_count: number;
      guest_limits?: { max_messages_per_minute: number; max_message_chars: number; chat_only: boolean };
      core_brain_summary: { turns: number };
    };
    assert.equal(guestChatJson.guest_mode, true);
    assert.equal(guestChatJson.connected_devices_count, 0);
    assert.equal(guestChatJson.guest_limits?.chat_only, true);
    assert.equal(guestChatJson.guest_limits?.max_messages_per_minute, 20);
    assert.equal(guestChatJson.guest_limits?.max_message_chars, 1200);
    assert.equal(guestChatJson.core_brain_summary.turns, 0);
    assert.equal(ctx.coreMemory.listUsers().length, 0);

    // Oversized guest message is blocked server-side
    const tooLongGuest = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_guest_fresh" },
      body: JSON.stringify({ message: "a".repeat(1300), guest_mode: true }),
    });
    assert.equal(tooLongGuest.status, 400);
    assert.equal(((await tooLongGuest.json()) as { code: string }).code, "GUEST_MESSAGE_TOO_LONG");

    // Restricted REST endpoints return 403 GUEST_MODE_RESTRICTED for explicit guests
    for (const [ep, body] of [
      ["/api/memories", { key: "k", value: "v" }],
      ["/api/tasks", { title: "Guest task" }],
      ["/api/reminders", { title: "Guest rem" }],
      ["/api/files/create", { filename: "guest.txt", content: "hi" }],
      ["/api/home/control", { target: "light", action: "on", confirmed: true }],
      ["/api/vision/analyze", { prompt: "inspect" }],
    ] as const) {
      const r = await fetch(`${baseUrl}${ep}`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-device-signature": "sig_guest_fresh",
          "x-guest-mode": "true",
        },
        body: JSON.stringify(body),
      });
      assert.equal(r.status, 403, `${ep} must return 403 in guest mode`);
      assert.equal(((await r.json()) as { code: string }).code, "GUEST_MODE_RESTRICTED");
    }

    const guestFilesRes = await fetch(`${baseUrl}/api/files`, {
      headers: { "x-guest-mode": "true" },
    });
    assert.deepEqual(((await guestFilesRes.json()) as { files: unknown[] }).files, []);

    // Streaming chat enforces guest length limit too
    const guestStreamTooLong = await fetch(`${baseUrl}/api/chat/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-guest-mode": "true" },
      body: JSON.stringify({ message: "b".repeat(1300), guest_mode: true }),
    });
    const streamText = await guestStreamTooLong.text();
    assert.match(streamText, /GUEST_MESSAGE_TOO_LONG/);

    // Guest tool allowlist strictly blocks memory/hardware/profile tools server-side
    ctx.toolRegistry.setActiveSessionContext("", "guest_test", true);
    try {
      const blockedMem = (await ctx.toolRegistry.execute("save_memory", { key: "k", value: "v" })) as { code?: string };
      assert.equal(blockedMem.code, "GUEST_MODE_RESTRICTED");
      const blockedHw = (await ctx.toolRegistry.execute("hardware_actuate_device", { device: "torch" })) as { code?: string };
      assert.equal(blockedHw.code, "GUEST_MODE_RESTRICTED");
      const blockedProf = (await ctx.toolRegistry.execute("update_user_profile", { display_name: "Hacker" })) as { code?: string };
      assert.equal(blockedProf.code, "GUEST_MODE_RESTRICTED");
    } finally {
      ctx.toolRegistry.setActiveSessionContext("", "default", false);
    }

    // 2. Register Duke -> returns 12-word recovery_code once, disables guest on this device
    const regRes = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ username: "Duke", pin: "2468", platform: "android" }),
    });
    assert.equal(regRes.status, 200);
    const dukeCookie = extractCookie(regRes);
    const regJson = (await regRes.json()) as { recovery_code: string; allow_guest: boolean; device_is_linked: boolean };
    assert.equal(regJson.allow_guest, false);
    assert.equal(regJson.device_is_linked, true);
    assert.equal(regJson.recovery_code.split(/\s+/).length, 12);

    // Linked device cannot enter Guest Mode
    const blockedGuest = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ message: "hi", guest_mode: true }),
    });
    assert.equal(blockedGuest.status, 403);
    assert.equal(((await blockedGuest.json()) as { code: string }).code, "GUEST_DISABLED_ON_LINKED_DEVICE");

    // 3. Single-use atomic Link Code cannot be redeemed twice
    const lcRes = await fetch(`${baseUrl}/api/account/link-code`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: dukeCookie, "x-device-signature": "sig_duke_rec" },
    });
    const lcCode = ((await lcRes.json()) as { code: string }).code;
    const firstRedeem = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_dev2" },
      body: JSON.stringify({ link_code: lcCode, platform: "windows" }),
    });
    assert.equal(firstRedeem.status, 200);
    const secondRedeem = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_dev3" },
      body: JSON.stringify({ link_code: lcCode, platform: "ios" }),
    });
    assert.equal(secondRedeem.status, 401);

    // 4. Forgot PIN -> reset using 12-word recovery code rotates the code immediately
    const resetRes = await fetch(`${baseUrl}/api/account/reset-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ username: "Duke", recovery_code: regJson.recovery_code, new_pin: "9753" }),
    });
    assert.equal(resetRes.status, 200);
    const resetJson = (await resetRes.json()) as { new_recovery_code: string };
    assert.equal(resetJson.new_recovery_code.split(/\s+/).length, 12);
    assert.notEqual(resetJson.new_recovery_code, regJson.recovery_code);

    // Old recovery code is rejected after rotation
    const reuseOld = await fetch(`${baseUrl}/api/account/reset-pin`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ username: "Duke", recovery_code: regJson.recovery_code, new_pin: "1357" }),
    });
    assert.equal(reuseOld.status, 401);

    // New PIN works on unlock; old PIN fails
    const oldPinUnlock = await fetch(`${baseUrl}/api/account/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ pin: "2468" }),
    });
    assert.equal(oldPinUnlock.status, 401);
    const newPinUnlock = await fetch(`${baseUrl}/api/account/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ pin: "9753" }),
    });
    assert.equal(newPinUnlock.status, 200);

    // 5. Per-account PIN brute-force lockout triggers 429 on 5th consecutive wrong attempt
    for (let i = 0; i < 4; i++) {
      const fail = await fetch(`${baseUrl}/api/account/unlock`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
        body: JSON.stringify({ pin: "0000" }),
      });
      assert.equal(fail.status, 401);
    }
    const locked = await fetch(`${baseUrl}/api/account/unlock`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_duke_rec" },
      body: JSON.stringify({ pin: "0000" }),
    });
    assert.equal(locked.status, 429);
    assert.equal(((await locked.json()) as { code: string }).code, "PIN_LOCKED_OUT");
  } finally {
    await cleanup();
  }
});
