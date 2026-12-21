import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  CoreBrainMemory,
  type CoreBrainCloudSnapshot,
  type CoreBrainMirrorAdapter,
  type CoreConversationTurnRawRow,
  type CoreMyAppPermissionRawRow,
  type CoreSessionStateRawRow,
  type CoreUserDeviceRawRow,
  type CoreUserProfileRawRow,
  type CoreUserRawRow,
} from "../server/core/CoreBrainMemory.js";
import {
  normalizeKeepAliveHealthUrl,
  SystemWatchdog,
} from "../server/core/SystemWatchdog.js";
import { createMindscapeApp } from "../server.js";
import { WizeyWebSocketBridgeHub } from "../src/wsBridge.js";

function createInMemoryCloudMirror(): {
  adapter: CoreBrainMirrorAdapter;
  users: Map<string, CoreUserRawRow>;
  profiles: Map<string, CoreUserProfileRawRow>;
  devices: Map<string, CoreUserDeviceRawRow>;
  sessions: Map<string, CoreSessionStateRawRow>;
  turns: Map<number, CoreConversationTurnRawRow>;
  perms: Map<string, CoreMyAppPermissionRawRow>;
  writeCount: () => number;
} {
  const users = new Map<string, CoreUserRawRow>();
  const profiles = new Map<string, CoreUserProfileRawRow>();
  const devices = new Map<string, CoreUserDeviceRawRow>();
  const sessions = new Map<string, CoreSessionStateRawRow>();
  const turns = new Map<number, CoreConversationTurnRawRow>();
  const perms = new Map<string, CoreMyAppPermissionRawRow>();
  let writes = 0;

  const adapter: CoreBrainMirrorAdapter = {
    async hydrateCoreBrainSnapshot(): Promise<CoreBrainCloudSnapshot> {
      return {
        users: Array.from(users.values()),
        user_profiles: Array.from(profiles.values()),
        user_devices: Array.from(devices.values()),
        conversation_turns: Array.from(turns.values()).sort((a, b) => a.id - b.id),
        myapps_permissions: Array.from(perms.values()),
        session_states: Array.from(sessions.values()),
      };
    },
    async mirrorUser(row) {
      writes += 1;
      users.set(row.user_id, { ...row });
    },
    async mirrorUserProfile(row) {
      writes += 1;
      profiles.set(row.user_id, { ...row });
    },
    async mirrorUserDevice(row) {
      writes += 1;
      devices.set(row.device_id, { ...row });
    },
    async mirrorSessionState(row) {
      writes += 1;
      sessions.set(`${row.user_id}::${row.session_id}`, { ...row });
    },
    async mirrorConversationTurn(row) {
      writes += 1;
      turns.set(row.id, { ...row });
    },
    async mirrorMyAppPermission(row) {
      writes += 1;
      perms.set(row.app_id, { ...row });
    },
    async deleteMyAppPermission(appId) {
      writes += 1;
      perms.delete(appId);
    },
  };

  return {
    adapter,
    users,
    profiles,
    devices,
    sessions,
    turns,
    perms,
    writeCount: () => writes,
  };
}

test("Cloud survival: SQLite writes mirror to mock MongoDB and hydrate a fresh empty DB after restart", async () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cloud-src-"));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "vision-cloud-dst-"));
  const mockCloud = createInMemoryCloudMirror();

  const srcDb = new CoreBrainMemory({ stateDir: dir1 });
  const dstDb = new CoreBrainMemory({ stateDir: dir2 });

  try {
    srcDb.attachCloudMirror(mockCloud.adapter);
    const created = srcDb.createOrGetPermanentUser({
      username: "Duke",
      pin: "4321",
      display_name: "Duke",
    });
    assert.equal(created.status, "created");

    srcDb.updateUserProfile(created.user.user_id, {
      display_name: "Duke",
      gender: "male",
      dob: "1998-05-14",
      home_city: "Yenagoa, Nigeria",
    });

    for (let i = 1; i <= 4; i++) {
      srcDb.linkOrRecoverDevice({
        userId: created.user.user_id,
        deviceId: `dev_cloud_${i}`,
        platform: i <= 2 ? "android" : "windows",
        hardwareSignature: `hw_sig_${i}`,
      });
    }

    srcDb.setStickySpecialist(created.user.user_id, "sess_main", "wizey");
    srcDb.upsertMyAppPermission({
      appId: "home_relay",
      appName: "Home Relay",
      accessLevel: "ASK_FIRST",
      scopes: ["lights"],
    });
    srcDb.recordConversationTurn({
      sessionId: "sess_main",
      agentId: "jarvis",
      selectedAI: "J.A.R.V.I.S.",
      activeEngine: "Core",
      role: "user",
      content: "Check all four devices",
      hologramMode: "AI_CORE",
    });

    // Wait one microtask tick for async mirror promises
    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.equal(mockCloud.users.size, 1);
    assert.equal(mockCloud.profiles.size, 1);
    assert.equal(mockCloud.devices.size, 4);
    assert.equal(mockCloud.sessions.size, 1);
    assert.equal(mockCloud.perms.size, 1);
    assert.equal(mockCloud.turns.size, 1);

    // Simulate Render ephemeral container wipe -> fresh empty SQLite DB hydrates from cloud mirror
    const writesBeforeHydrate = mockCloud.writeCount();
    dstDb.attachCloudMirror(mockCloud.adapter);
    const hydrated = await dstDb.hydrateFromCloudMirror();
    assert.equal(hydrated.hydrated, true);
    assert.equal(hydrated.counts.users, 1);
    assert.equal(hydrated.counts.user_profiles, 1);
    assert.equal(hydrated.counts.user_devices, 4);
    assert.equal(hydrated.counts.conversation_turns, 1);
    assert.equal(hydrated.counts.myapps_permissions, 1);
    assert.equal(hydrated.counts.session_states, 1);
    // Hydration must NOT echo writes back to MongoDB
    assert.equal(mockCloud.writeCount(), writesBeforeHydrate);

    const restoredUser = dstDb.getPrimaryUser();
    assert.ok(restoredUser);
    assert.equal(restoredUser.username, "Duke");
    assert.equal(restoredUser.is_locked_permanent, true);
    assert.ok(dstDb.verifyUserPin("Duke", "4321"));

    const restoredProfile = dstDb.getUserProfile(restoredUser.user_id)!;
    assert.equal(restoredProfile.home_city, "Yenagoa, Nigeria");
    assert.equal(restoredProfile.dob, "1998-05-14");

    const restoredDevices = dstDb.listUserDevices(restoredUser.user_id);
    assert.equal(restoredDevices.length, 4);
    assert.ok(restoredDevices.every((d) => d.online === false));

    const restoredSession = dstDb.getSessionState(restoredUser.user_id, "sess_main");
    assert.equal(restoredSession.sticky_specialist, "wizey");
    assert.equal(dstDb.listMyAppPermissions().length, 1);
    assert.equal(dstDb.getSharedConversationHistory("sess_main", 5).length, 1);
  } finally {
    srcDb.close();
    dstDb.close();
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
  }
});

test("SystemWatchdog keep-alive URL normalization and /health self-ping", async () => {
  assert.equal(
    normalizeKeepAliveHealthUrl("https://jarvis-nexus-8cz7.onrender.com"),
    "https://jarvis-nexus-8cz7.onrender.com/health"
  );
  assert.equal(
    normalizeKeepAliveHealthUrl("https://jarvis-nexus-8cz7.onrender.com/health/"),
    "https://jarvis-nexus-8cz7.onrender.com/health"
  );
  // Blocks unsafe schemes and private/loopback addresses by default
  assert.equal(normalizeKeepAliveHealthUrl("file:///etc/passwd"), null);
  assert.equal(normalizeKeepAliveHealthUrl("http://127.0.0.1:3000"), null);
  assert.equal(normalizeKeepAliveHealthUrl("http://169.254.169.254/latest/meta-data"), null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-watchdog-ka-"));
  const coreMemory = new CoreBrainMemory({ stateDir: dir });
  const wsHub = new WizeyWebSocketBridgeHub();
  const calledUrls: string[] = [];
  const watchdog = new SystemWatchdog({
    coreMemory,
    wsHub,
    backupDir: path.join(dir, "backups"),
    enableCron: false,
    keepAliveUrl: "https://example.onrender.com",
    fetchImpl: (async (url: string | URL | Request) => {
      calledUrls.push(String(url));
      return new Response(JSON.stringify({ status: "healthy" }), { status: 200 });
    }) as typeof fetch,
  });

  try {
    const pingRes = await watchdog.pingKeepAlive();
    assert.equal(pingRes.ok, true);
    assert.equal(pingRes.status, 200);
    assert.deepEqual(calledUrls, ["https://example.onrender.com/health"]);
    const status = watchdog.getKeepAliveStatus();
    assert.equal(status.configured, true);
    assert.equal(status.lastOk, true);
  } finally {
    watchdog.stop();
    coreMemory.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("GET /api/setup/summary exposes live readiness without leaking secrets and cold-start / Android configs are wired", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-setup-api-"));
  const ws = path.join(dir, "ws");
  fs.mkdirSync(ws, { recursive: true });
  const prevMongo = process.env.MONGODB_URI;
  const prevGemini = process.env.GEMINI_API_KEY;
  process.env.MONGODB_URI = "";
  process.env.GEMINI_API_KEY = "test_secret_never_leak_xyz";

  const bundle = createMindscapeApp({ stateDir: dir, workspaceDir: ws, enableCron: false });
  const created = bundle.coreMemory.createOrGetPermanentUser({ username: "Duke", pin: "9999" });
  bundle.coreMemory.linkOrRecoverDevice({
    userId: created.user.user_id,
    deviceId: "android_phone_1",
    platform: "android",
    hardwareSignature: "sig_test_1",
  });

  const server = http.createServer(bundle.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const addr = server.address() as { port: number };

  try {
    const resp = await fetch(`http://127.0.0.1:${addr.port}/api/setup/summary`);
    assert.equal(resp.status, 200);
    const bodyText = await resp.text();
    assert.ok(!bodyText.includes("test_secret_never_leak_xyz"));
    assert.ok(!bodyText.includes("pin_hash"));

    const json = JSON.parse(bodyText) as {
      status: string;
      providers: { gemini: { configured: boolean }; groq: { configured: boolean } };
      mongodb: { configured: boolean; mode: string };
      ws_bridge: { path: string };
      devices: Array<{ display_label: string }>;
      snippets: { curl_command_poll: string; tasker_action: string; android_gradle_build: string };
    };
    assert.equal(json.status, "success");
    assert.equal(json.providers.gemini.configured, true);
    assert.equal(json.mongodb.configured, false);
    assert.equal(json.mongodb.mode, "local_fallback");
    assert.equal(json.ws_bridge.path, "/ws/bridge");
    assert.equal(json.devices.length, 1);
    assert.match(json.devices[0].display_label, /Device #1 \(Android\)/);
    assert.match(json.snippets.curl_command_poll, /x-device-signature/);
    assert.match(json.snippets.tasker_action, /\/api\/devices\/android_phone_1\/commands/);
    assert.match(json.snippets.android_gradle_build, /VISION_HUD_URL/);

    // Verify cold-start banner & setup modal in public/index.html
    const html = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf-8");
    assert.match(html, /Waking Core Brain on Render\.\.\./);
    assert.match(html, /id="setupSummaryModal"/);
    assert.match(html, /\/api\/setup\/summary/);

    // Verify Android companion config & polling wiring
    const gradle = fs.readFileSync(path.join(process.cwd(), "android-assistant", "app", "build.gradle.kts"), "utf-8");
    assert.match(gradle, /https:\/\/onrender\.com/);
    const bridgeKt = fs.readFileSync(
      path.join(process.cwd(), "android-assistant", "app", "src", "main", "java", "com", "vision", "mindscape", "assistant", "DeviceBridgeController.kt"),
      "utf-8"
    );
    assert.match(bridgeKt, /x-device-signature/);
    assert.match(bridgeKt, /android_torch_on/);
    assert.match(bridgeKt, /\/api\/devices\/.*\/commands/);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    bundle.systemWatchdog.stop();
    bundle.hardwareBridge.stop();
    bundle.coreMemory.close();
    if (prevMongo === undefined) delete process.env.MONGODB_URI;
    else process.env.MONGODB_URI = prevMongo;
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGemini;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
