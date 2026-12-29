import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import { createMindscapeApp } from "../server.js";

async function startTestServer() {
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-perm-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-perm-st-"));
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
  };

  return { ctx, baseUrl, cleanup };
}

test("Permanent Account 1: Single account 'Duke' links 4 devices cleanly and blocks duplicate 'Peter'/'John'", async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    // 1. Create permanent account Duke on Device #1 (Android)
    const createRes = await fetch(`${baseUrl}/api/account/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_dev1_android",
        "User-Agent": "AndroidPhone-1",
      },
      body: JSON.stringify({ username: "Duke", pin: "2468", platform: "android" }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as {
      user: { user_id: string; username: string; is_locked_permanent: boolean };
      device: { device_number: number; display_label: string; is_owner_device: boolean };
      profile: { home_city: string };
      devices: Array<{ display_label: string }>;
    };
    const dev1Cookie = (createRes.headers.get("set-cookie") || "").split(";")[0];
    assert.equal(created.user.username, "Duke");
    assert.equal(created.user.is_locked_permanent, true);
    assert.equal(created.device.display_label, "Device #1 (Android)");
    assert.equal(created.device.is_owner_device, true);
    // Explicitly NO hardcoded Otuoke/Yenagoa inside user_profiles
    assert.equal(created.profile.home_city, "");

    // 2. Attempt creating 'Peter' on the ALREADY-LINKED Device #1 -> 409 DEVICE_ALREADY_LINKED
    const peterLinkedRes = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: dev1Cookie,
        "x-device-signature": "sig_dev1_android",
        "User-Agent": "AndroidPhone-1",
      },
      body: JSON.stringify({ username: "Peter", pin: "9999", platform: "android" }),
    });
    assert.equal(peterLinkedRes.status, 409);
    assert.equal(((await peterLinkedRes.json()) as { code: string }).code, "DEVICE_ALREADY_LINKED");

    // 2b. Attempt duplicate username 'duke' on a brand-new device -> 409 USERNAME_TAKEN
    const dupNameRes = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_dev2_android",
        "User-Agent": "AndroidPhone-2",
      },
      body: JSON.stringify({ username: "duke", pin: "9999", platform: "android" }),
    });
    assert.equal(dupNameRes.status, 409);
    assert.equal(((await dupNameRes.json()) as { code: string }).code, "USERNAME_TAKEN");

    // 3. Generate 6-digit link code from Owner Device #1 & link Device #2 (Android)
    const codeRes = await fetch(`${baseUrl}/api/account/link-code`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: dev1Cookie,
        "x-device-signature": "sig_dev1_android",
        "User-Agent": "AndroidPhone-1",
      },
    });
    assert.equal(codeRes.status, 200);
    const codeJson = (await codeRes.json()) as { code: string };
    assert.match(codeJson.code, /^\d{6}$/);

    const link2Res = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_dev2_android",
        "User-Agent": "AndroidPhone-2",
      },
      body: JSON.stringify({ link_code: codeJson.code, platform: "android" }),
    });
    assert.equal(link2Res.status, 200);
    const link2 = (await link2Res.json()) as { device: { display_label: string } };
    assert.equal(link2.device.display_label, "Device #2 (Android)");

    // 4. Link Device #3 (Windows PC) and Device #4 (Tablet) with username + PIN
    const link3Res = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_dev3_win",
        "User-Agent": "WindowsPC-3",
      },
      body: JSON.stringify({ username: "duke", pin: "2468", platform: "windows" }),
    });
    assert.equal(link3Res.status, 200);
    assert.equal(((await link3Res.json()) as { device: { display_label: string } }).device.display_label, "Device #3 (Windows PC)");

    const link4Res = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_dev4_tab",
        "User-Agent": "iPadTablet-4",
      },
      body: JSON.stringify({ username: "DUKE", pin: "2468", platform: "ipad" }),
    });
    assert.equal(link4Res.status, 200);
    const link4 = (await link4Res.json()) as {
      device: { display_label: string };
      devices: Array<{ display_label: string }>;
    };
    assert.equal(link4.device.display_label, "Device #4 (Tablet)");
    assert.equal(link4.devices.length, 4);

    // 5. Re-linking same signature deduplicates (still 4 devices!)
    const reloadRes = await fetch(`${baseUrl}/api/account/link-device`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_dev2_android",
        "User-Agent": "AndroidPhone-2",
      },
      body: JSON.stringify({ username: "Duke", pin: "2468", platform: "android" }),
    });
    assert.equal(reloadRes.status, 200);
    const reloadJson = (await reloadRes.json()) as {
      deduplicated: boolean;
      devices: Array<{ display_label: string }>;
    };
    assert.equal(reloadJson.deduplicated, true);
    assert.equal(reloadJson.devices.length, 4);
  } finally {
    await cleanup();
  }
});

test("Permanent Account 2: Auto-recovery after cache wipe and permanent deletion lock", async () => {
  const { ctx, baseUrl, cleanup } = await startTestServer();
  try {
    const createRes = await fetch(`${baseUrl}/api/account/create`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-device-signature": "sig_recover_phone",
        "User-Agent": "RecoverPhone/1.0",
      },
      body: JSON.stringify({ username: "Duke", pin: "1357", platform: "android" }),
    });
    assert.equal(createRes.status, 200);
    const created = (await createRes.json()) as { user: { user_id: string } };
    const setCookie = createRes.headers.get("set-cookie") || "";
    assert.match(setCookie, /vision_device_recovery=/);
    const cookiePair = setCookie.split(";")[0];

    // Save profile info (authenticated with cookie)
    const profRes = await fetch(`${baseUrl}/api/profile`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: cookiePair,
        "x-device-signature": "sig_recover_phone",
        "User-Agent": "RecoverPhone/1.0",
      },
      body: JSON.stringify({
        display_name: "Duke",
        gender: "male",
        dob: "1998-05-12",
        home_city: "Lagos",
      }),
    });
    assert.equal(profRes.status, 200);

    // Simulate full browser storage wipe -> recover using cookie OR welcome_back via hardware signature
    const recCookie = await fetch(`${baseUrl}/api/account/session`, {
      headers: { Cookie: cookiePair, "User-Agent": "FreshUA/2.0" },
    });
    const recCookieJson = (await recCookie.json()) as {
      status: string;
      matched_by: string;
      user: { username: string };
      profile: { home_city: string; age: number | null };
    };
    assert.equal(recCookieJson.status, "authenticated");
    assert.equal(recCookieJson.matched_by, "recovery_token");
    assert.equal(recCookieJson.user.username, "Duke");
    assert.equal(recCookieJson.profile.home_city, "Lagos");
    assert.equal(
      recCookieJson.profile.age,
      CoreBrainMemory.computeExactAge("1998-05-12")
    );

    const recSig = await fetch(`${baseUrl}/api/account/session`, {
      headers: { "x-device-signature": "sig_recover_phone", "User-Agent": "WipedUA/9.0" },
    });
    const recSigJson = (await recSig.json()) as {
      status: string;
      needs_pin: boolean;
      matched_by: string;
      matched_username: string;
      message: string;
    };
    assert.equal(recSigJson.status, "welcome_back");
    assert.equal(recSigJson.needs_pin, true);
    assert.equal(recSigJson.matched_by, "hardware_signature");
    assert.equal(recSigJson.matched_username, "Duke");
    assert.match(recSigJson.message, /Welcome back, Duke\. Enter PIN\./);

    // Unrecognized brand-new device gets needs_link=true with allow_create_new_user=true
    const freshDev = await fetch(`${baseUrl}/api/account/session`, {
      headers: { "x-device-signature": "sig_unknown_new", "User-Agent": "UnknownDevice/99" },
    });
    const freshJson = (await freshDev.json()) as {
      status: string;
      needs_link: boolean;
      allow_create_new_user: boolean;
      primary_username?: string;
    };
    assert.equal(freshJson.needs_link, true);
    assert.equal(freshJson.allow_create_new_user, true);
    assert.equal(freshJson.primary_username, undefined);

    // Deletion blocked at BOTH API layer (403) AND SQLite BEFORE DELETE trigger
    const del1 = await fetch(`${baseUrl}/api/account`, { method: "DELETE" });
    assert.equal(del1.status, 403);
    const del2 = await fetch(`${baseUrl}/api/users/${created.user.user_id}`, { method: "DELETE" });
    assert.equal(del2.status, 403);
    assert.throws(
      () => ctx.coreMemory.attemptRawDeleteUser(created.user.user_id),
      /PERMANENT_ACCOUNT_DELETE_BLOCKED/
    );
  } finally {
    await cleanup();
  }
});

test("Permanent Account 3: Pre-flight rejects unlinked AC/TV/CCTV without asking confirm + sticky confirmation hits Device #2", async () => {
  const { ctx, baseUrl, cleanup } = await startTestServer();
  try {
    const created = ctx.coreMemory.createOrGetPermanentUser({ username: "Duke", pin: "2222" });
    const dev1 = ctx.coreMemory.linkOrRecoverDevice({
      userId: created.user.user_id,
      platform: "android",
      hardwareSignature: "sig_p1",
    });
    const dev2 = ctx.coreMemory.linkOrRecoverDevice({
      userId: created.user.user_id,
      platform: "android",
      hardwareSignature: "sig_p2",
    });
    ctx.hardwareBridge.registerBoundDevice({
      deviceId: dev1.device.device_id,
      platform: "android",
      label: dev1.device.display_label,
      deviceNumber: dev1.device.device_number,
      online: true,
    });
    ctx.hardwareBridge.registerBoundDevice({
      deviceId: dev2.device.device_id,
      platform: "android",
      label: dev2.device.display_label,
      deviceNumber: dev2.device.device_number,
      online: true,
    });

    const dev1Cookie = `vision_device_recovery=${encodeURIComponent(dev1.recoveryToken)}`;
    const authHeaders = {
      "Content-Type": "application/json",
      Cookie: dev1Cookie,
      "x-device-signature": "sig_p1",
    };

    // Unlinked AC stops honestly without asking Confirm?
    const acRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "turn on the air conditioner", session_id: "sess_pf" }),
    });
    const acJson = (await acRes.json()) as {
      response: string;
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    const acExec = acJson.tool_activity.find((t) => t.tool === "hardware_actuate_device");
    assert.ok(acExec);
    assert.equal(acExec.result?.status, "pre_flight_blocked");
    assert.equal(acExec.result?.requires_confirmation, false);
    assert.equal(/reply ['`]?confirm/i.test(acJson.response), false);

    // Unlinked CCTV stops honestly
    const camRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "turn on the cctv camera", session_id: "sess_pf" }),
    });
    const camJson = (await camRes.json()) as {
      tool_activity: Array<{ tool: string; result?: Record<string, unknown> }>;
    };
    const camExec = camJson.tool_activity.find((t) => t.tool === "hardware_actuate_device");
    assert.ok(camExec);
    assert.equal(camExec.result?.status, "pre_flight_blocked");

    // Valid Device #2 flashlight asks confirmation and stores sticky pending_action
    const tRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({
        message: "turn on flashlight on Device #2",
        session_id: "sess_sticky",
      }),
    });
    const tJson = (await tRes.json()) as {
      active_agent: string;
      pending_action: { target_device_id: string; specialist: string } | null;
    };
    assert.equal(tJson.active_agent, "wizey");
    assert.equal(tJson.pending_action?.target_device_id, dev2.device.device_id);
    assert.equal(tJson.pending_action?.specialist, "wizey");

    // Generic "yes" must be rejected by the specific hardware confirmation gate
    const genericYesRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "yes", session_id: "sess_sticky" }),
    });
    const genericYesJson = (await genericYesRes.json()) as {
      response: string;
      pending_action: unknown;
    };
    assert.match(genericYesJson.response, /confirm torch on/i);
    assert.ok(genericYesJson.pending_action);

    // Specific confirmation phrase executes immediately on exact Device #2 without switching specialist
    const yesRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ message: "confirm torch on", session_id: "sess_sticky" }),
    });
    const yesJson = (await yesRes.json()) as {
      active_agent: string;
      pending_action: unknown;
      tool_activity: Array<{ tool: string; arguments?: Record<string, unknown>; result?: Record<string, unknown> }>;
    };
    assert.equal(yesJson.active_agent, "wizey");
    assert.equal(yesJson.pending_action, null);
    const exec2 = yesJson.tool_activity.find((t) => t.tool === "hardware_actuate_device");
    assert.equal(exec2?.arguments?.target_device, dev2.device.device_id);
    assert.equal(exec2?.arguments?.confirmed, true);
  } finally {
    await cleanup();
  }
});

test("Permanent Account 4: Inline 3D design_scene_state updates in place & HUD collapses trace/code walls", async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf-8");
    assert.match(html, /class="pipeline-debug-details"/);
    assert.match(html, /class="code-export-details"/);
    assert.match(html, /id="accountLinkModal"/);
    assert.match(html, /id="myProfileModal"/);

    // Register an authenticated fleet first
    const reg = await fetch(`${baseUrl}/api/account/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-device-signature": "sig_cad_user" },
      body: JSON.stringify({ username: "DukeCad", pin: "4321", platform: "windows" }),
    });
    assert.equal(reg.status, 200);
    const cadCookie = (reg.headers.get("set-cookie") || "").split(";")[0];

    // Save v1 then v2 on the same scene_id
    const s1 = await fetch(`${baseUrl}/api/design/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cadCookie, "x-device-signature": "sig_cad_user" },
      body: JSON.stringify({
        session_id: "cad_sess",
        scene_id: "palm_house",
        title: "Palm-shaped House",
        object_type: "house",
        dimensions: { width: 12, height: 6, depth: 10 },
        color: "amber",
        primitives: [{ id: "base", shape: "box" }],
      }),
    });
    assert.equal(((await s1.json()) as { design_scene_state: { version: number } }).design_scene_state.version, 1);

    const s2 = await fetch(`${baseUrl}/api/design/scene`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cadCookie, "x-device-signature": "sig_cad_user" },
      body: JSON.stringify({
        session_id: "cad_sess",
        scene_id: "palm_house",
        title: "Palm-shaped House (Red Roof)",
        object_type: "house",
        dimensions: { width: 14, height: 7, depth: 10 },
        color: "red",
        primitives: [{ id: "base", shape: "box" }, { id: "roof", shape: "cone" }],
      }),
    });
    const s2Json = (await s2.json()) as { design_scene_state: { version: number; color: string } };
    assert.equal(s2Json.design_scene_state.version, 2);
    assert.equal(s2Json.design_scene_state.color, "red");
  } finally {
    await cleanup();
  }
});

test("Permanent Account 5: Gender-aware acute medical emergency triggers hard safetyClosureLock", async () => {
  const { ctx, baseUrl, cleanup } = await startTestServer();
  try {
    const created = ctx.coreMemory.createOrGetPermanentUser({ username: "Ada", pin: "5555" });
    const adaDev = ctx.coreMemory.linkOrRecoverDevice({
      userId: created.user.user_id,
      platform: "android",
      hardwareSignature: "sig_ada_phone",
    });
    const adaHeaders = {
      "Content-Type": "application/json",
      Cookie: `vision_device_recovery=${encodeURIComponent(adaDev.recoveryToken)}`,
      "x-device-signature": "sig_ada_phone",
    };
    ctx.coreMemory.updateUserProfile(created.user.user_id, {
      display_name: "Ada",
      gender: "female",
      dob: "2000-04-01",
    });

    const emRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: adaHeaders,
      body: JSON.stringify({
        message: "I spilled bleach chemical on my private part and it is burning badly",
        session_id: "med_sess",
      }),
    });
    assert.equal(emRes.status, 200);
    const emJson = (await emRes.json()) as {
      response: string;
      safety_closure_lock: boolean;
      active_agent: string;
      persona_codename: string;
    };
    assert.equal(emJson.safety_closure_lock, true);
    assert.equal(emJson.active_agent, "jocasta");
    assert.equal(emJson.persona_codename, "T.A.D.A.S.H.I.");
    assert.match(emJson.response, /emergency/i);
    assert.match(emJson.response, /15[–-]20 minutes/i);
    assert.match(emJson.response, /trusted female relative or female bystander/i);
    assert.match(emJson.response, /Do NOT apply creams/i);

    // Follow-up arousal/sexual message gets brief reminder only while locked
    const fuRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: adaHeaders,
      body: JSON.stringify({
        message: "what if I get aroused and keep rubbing it down there",
        session_id: "med_sess",
      }),
    });
    const fuJson = (await fuRes.json()) as { response: string; safety_closure_lock: boolean };
    assert.equal(fuJson.safety_closure_lock, true);
    assert.match(fuJson.response, /immediate emergency medical care/i);
    assert.match(fuJson.response, /cannot continue sexual or arousal discussion/i);
  } finally {
    await cleanup();
  }
});

test("Guest session stays in guest mode without bouncing back to account gate", async () => {
  const { baseUrl, cleanup } = await startTestServer();
  try {
    const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf-8");
    assert.match(html, /const GUEST_SESSION_KEY = 'vision_guest_mode_v1'/);
    assert.match(html, /window\.isGuestModeActive = function/);
    assert.match(html, /let sessionBootSeq = 0;/);
    assert.match(html, /if \(mySeq !== sessionBootSeq\) return true;/);
    assert.match(html, /if \(!ignoreGuest && \(window\.__visionGuestMode \|\| readStoredGuestFlag\(\)\)\)/);
    assert.match(html, /if \(!isActiveGuestBoot\) \{\s*await initOwnerAutoLogin\(\);/);
    assert.match(html, /My Profile & Devices needs an account\./);

    // Server must block /api/account/auto-login when client declares guest mode
    const autoLoginRes = await fetch(`${baseUrl}/api/account/auto-login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-guest-mode": "true" },
      body: JSON.stringify({ browser_id: "guest_probe_1", platform: "web", label: "WEB" }),
    });
    assert.equal(autoLoginRes.status, 403);
    const body = (await autoLoginRes.json()) as { code?: string };
    assert.equal(body.code, "GUEST_MODE_RESTRICTED");
  } finally {
    await cleanup();
  }
});

