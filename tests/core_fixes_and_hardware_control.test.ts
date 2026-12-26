import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { WebSocket } from "ws";

import { createMindscapeApp } from "../server.js";
import { Agent } from "../src/agent.js";
import { ContextManager } from "../src/context.js";
import { FileManager } from "../src/fileManager.js";
import {
  isFullProfilePhrasing,
  parseNaturalReminderInput,
  validateCanonicalFact,
  validateStructuredMarkdown,
} from "../src/invariants.js";
import { MindscapeService } from "../src/mindscape.js";
import { MockModelProvider } from "./helpers/testModelProvider.js";
import {
  AuditManager,
  MemoryStore,
  registerBuiltinSkills,
  ReminderStore,
  SkillRegistry,
  TaskStore,
} from "../src/stores.js";
import { ToolRegistry } from "../src/tools.js";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function createIsolatedRuntime(tmpDir: string) {
  const audit = new AuditManager();
  const memStore = new MemoryStore(path.join(tmpDir, "memories.json"));
  const taskStore = new TaskStore(path.join(tmpDir, "tasks.json"));
  const remStore = new ReminderStore(path.join(tmpDir, "reminders.json"));
  const fileMgr = new FileManager(tmpDir);
  const skillReg = new SkillRegistry();
  registerBuiltinSkills(skillReg);
  const mindscape = new MindscapeService(memStore, taskStore, fileMgr, audit, remStore);
  const ctx = new ContextManager(memStore, taskStore, fileMgr, skillReg);
  const toolReg = new ToolRegistry(memStore, taskStore, fileMgr, skillReg, ctx, mindscape);
  const agent = new Agent(new MockModelProvider(), toolReg, ctx, undefined, 10, mindscape);
  return { memStore, taskStore, remStore, toolReg, agent };
}

function connectWsClient(
  wsUrl: string,
  registerPayload: Record<string, unknown>,
  onCommand: (msg: Record<string, unknown>, ws: WebSocket) => void
): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("WebSocket registration timeout"));
    }, 4000);
    ws.onopen = () => {
      ws.send(JSON.stringify(registerPayload));
    };
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
      if (msg.type === "registered") {
        clearTimeout(timer);
        resolve(ws);
      } else if (msg.type === "command") {
        onCommand(msg, ws);
      } else if (msg.type === "error") {
        clearTimeout(timer);
        ws.terminate();
        reject(new Error(String(msg.code || msg.message || "WS_ERROR")));
      }
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error("WebSocket transport error"));
    };
  });
}

function startIsolatedServer(tmpDir: string) {
  const wsDir = path.join(tmpDir, "workspace");
  const stateDir = path.join(tmpDir, "state");
  fs.mkdirSync(wsDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  const appCtx = createMindscapeApp({ workspaceDir: wsDir, stateDir, seedWorkspace: false });
  const server = http.createServer(appCtx.app);
  const detachBridge = appCtx.attachWebSocketBridge(server);
  return { appCtx, server, detachBridge };
}

test("default time tools return Africa/Lagos and chat time query bypasses safety screening", async () => {
  const prevTz = process.env.MINDSCAPE_TIMEZONE;
  const prevLocale = process.env.MINDSCAPE_LOCALE;
  delete process.env.MINDSCAPE_TIMEZONE;
  delete process.env.MINDSCAPE_LOCALE;
  const tmpDir = makeTempDir("vision-time-");
  try {
    const { toolReg, agent } = createIsolatedRuntime(tmpDir);
    const nowTool = (await toolReg.execute("get_current_time", {})) as Record<string, unknown>;
    assert.equal(nowTool.timezone, "Africa/Lagos");
    assert.equal(typeof nowTool.formatted, "string");
    assert.match(String(nowTool.formatted), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
    assert.ok(!String(nowTool.formatted).endsWith("Z"));

    const ctxTool = (await toolReg.execute("get_time_context", {})) as Record<string, unknown>;
    assert.equal(ctxTool.timezone, "Africa/Lagos");
    assert.equal(ctxTool.locale, "en-NG");

    const reply = await agent.chat("What time is it right now?", { userId: "owner_primary" });
    assert.match(reply, /Africa\/Lagos|WAT|Lagos/i);
    assert.doesNotMatch(reply, /cannot assist|safety filter|blocked by safety/i);
  } finally {
    if (prevTz !== undefined) process.env.MINDSCAPE_TIMEZONE = prevTz;
    if (prevLocale !== undefined) process.env.MINDSCAPE_LOCALE = prevLocale;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("canonical fact validation rejects test values, fragmented likes, and deduplicates repeated room preferences", () => {
  const testEmail = validateCanonicalFact("operator_email", "test@test.com");
  assert.equal(testEmail.ok, false);

  const testKey = validateCanonicalFact("test_profile_field", "placeholder");
  assert.equal(testKey.ok, false);

  const fragLikeStart = validateCanonicalFact("operator_likes", "and quiet rooms");
  assert.equal(fragLikeStart.ok, false);

  const fragLikeEnd = validateCanonicalFact("operator_likes", "warm lighting and");
  assert.equal(fragLikeEnd.ok, false);

  const repeatedPref = validateCanonicalFact(
    "operator_preference",
    "cool room, cool room, low lighting, low lighting"
  );
  assert.equal(repeatedPref.ok, true);
  assert.equal(repeatedPref.normalizedValue, "cool room, low lighting");

  assert.equal(isFullProfilePhrasing("What do you know about me?"), true);
  assert.equal(isFullProfilePhrasing("Show my full profile"), true);
  assert.equal(isFullProfilePhrasing("List my details"), true);
});

test("profile recall phrasings return identical untruncated canonical profile including email", async () => {
  const prevDb = process.env.MINDSCAPE_DB_PATH;
  const tmpDir = makeTempDir("vision-profile-");
  process.env.MINDSCAPE_DB_PATH = path.join(tmpDir, "core.db");
  try {
    const { server, detachBridge } = startIsolatedServer(tmpDir);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;
    try {
      const regRes = await fetch(`${base}/api/account/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: "owner_parity",
          passcode: "482913",
          pin: "482913",
          display_name: "Tunde Ade",
        }),
      });
      assert.equal(regRes.status, 200);
      const regCookie = regRes.headers.get("set-cookie") || "";
      const cookie = regCookie.split(";")[0];

      const saveRes = await fetch(`${base}/api/profile`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body: JSON.stringify({
          display_name: "Tunde Ade",
          email: "tunde.ade@domain.ng",
          home_city: "Ilorin",
          preferences: {
            goal: "Ship stable builds",
            favorite_food: "Amala",
            likes: "calm audio, cool room, cool room",
          },
        }),
      });
      assert.equal(saveRes.status, 200);

      const q1 = (await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify({ message: "What do you know about me?" }),
      }).then((r) => r.json())) as { response?: string; reply?: string };

      const q2 = (await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
        body: JSON.stringify({ message: "Show my profile" }),
      }).then((r) => r.json())) as { response?: string; reply?: string };

      const text1 = q1.response ?? q1.reply ?? "";
      const text2 = q2.response ?? q2.reply ?? "";
      assert.equal(text1, text2);
      assert.match(text1, /tunde\.ade@domain\.ng/i);
      assert.match(text1, /Tunde Ade/i);
      assert.match(text1, /Ilorin/i);
      assert.match(text1, /Ship stable builds/i);
      assert.match(text1, /Amala/i);
      assert.doesNotMatch(text1, /\.\.\.$/);
    } finally {
      detachBridge();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevDb !== undefined) process.env.MINDSCAPE_DB_PATH = prevDb;
    else delete process.env.MINDSCAPE_DB_PATH;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("voice correction and failed-action reaction perform zero writes to memory or tasks", async () => {
  const tmpDir = makeTempDir("vision-voice-gate-");
  try {
    const { memStore, taskStore, remStore, agent } = createIsolatedRuntime(tmpDir);
    const beforeMemCount = memStore.listMemories().length;
    const beforeTaskCount = taskStore.listTasks().length;
    const beforeRemCount = remStore.listReminders().length;

    const r1 = await agent.chat("Voice correction: when I say torch keep it lit", {
      userId: "owner_primary",
    });
    const r2 = await agent.chat("That failed again, it did not turn on the light", {
      userId: "owner_primary",
    });

    assert.equal(memStore.listMemories().length, beforeMemCount);
    assert.equal(taskStore.listTasks().length, beforeTaskCount);
    assert.equal(remStore.listReminders().length, beforeRemCount);
    assert.doesNotMatch(r1, /new value|which field|here are your tasks/i);
    assert.doesNotMatch(r2, /new value|which field|here are your tasks/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("task with hardware word creates task, reminder trims lead words, hardware command does not create task", async () => {
  const tmpDir = makeTempDir("vision-routing-");
  try {
    const { taskStore, remStore, agent } = createIsolatedRuntime(tmpDir);

    const taskReply = await agent.chat("Create a task to replace the battery pack on the flashlight", {
      userId: "owner_primary",
    });
    const tasks = taskStore.listTasks();
    assert.equal(tasks.length, 1);
    assert.match(tasks[0].title, /battery/i);
    assert.match(taskReply, /Task saved/i);
    assert.doesNotMatch(taskReply, /telemetry|assessment/i);

    const parsed = parseNaturalReminderInput("to inspect the power switch");
    assert.equal(parsed.title, "inspect the power switch");

    const remReply = await agent.chat("Set a reminder to inspect the power switch", {
      userId: "owner_primary",
    });
    const rems = remStore.listReminders();
    assert.equal(rems.length, 1);
    assert.equal(rems[0].title, "inspect the power switch");
    assert.match(remReply, /Reminder saved/i);

    const taskCountBeforeCmd = taskStore.listTasks().length;
    await agent.chat("Turn off the bedroom light", { userId: "owner_primary" });
    assert.equal(taskStore.listTasks().length, taskCountBeforeCmd);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("structured markdown validation enforces bold bullet lists and rejects tables and stray separators", async () => {
  assert.equal(validateStructuredMarkdown("- **Time**: Africa/Lagos\n- **Status**: ready").ok, true);
  assert.equal(validateStructuredMarkdown("| Col |\n| --- |\n| Val |").ok, false);
  assert.equal(validateStructuredMarkdown("- **Ok**: yes\n---\n- **Next**: no").ok, false);
  assert.equal(validateStructuredMarkdown("- **Empty**: ").ok, false);
  assert.equal(validateStructuredMarkdown("- plain text without bold").ok, false);

  const tmpDir = makeTempDir("vision-md-");
  try {
    const { agent } = createIsolatedRuntime(tmpDir);
    const selfCheck = await agent.chat("Run self-check", { userId: "owner_primary" });
    const capabilities = await agent.chat("What are your capabilities?", { userId: "owner_primary" });
    assert.equal(validateStructuredMarkdown(selfCheck).ok, true, `Self-check failed validation: ${selfCheck}`);
    assert.equal(validateStructuredMarkdown(capabilities).ok, true, `Capabilities failed validation: ${capabilities}`);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("multi-item request executes all items in one complete reply without continuation split", async () => {
  const tmpDir = makeTempDir("vision-queue-");
  try {
    const { taskStore, agent } = createIsolatedRuntime(tmpDir);
    const reply = await agent.chat(
      "Create a task alpha check; Create a task beta check; Create a task gamma check; Create a task delta check",
      { userId: "owner_primary" }
    );
    const titles = taskStore.listTasks().map((t) => t.title.toLowerCase());
    assert.ok(titles.some((t) => t.includes("alpha check")));
    assert.ok(titles.some((t) => t.includes("beta check")));
    assert.ok(titles.some((t) => t.includes("gamma check")));
    assert.ok(titles.some((t) => t.includes("delta check")));
    assert.doesNotMatch(reply, /reply\s+continue|batch\s+2|truncated/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("local device control fails closed when unlinked and returns real read-back state over WebSocket", async () => {
  const prevDb = process.env.MINDSCAPE_DB_PATH;
  const tmpDir = makeTempDir("vision-local-hw-");
  process.env.MINDSCAPE_DB_PATH = path.join(tmpDir, "core.db");
  try {
    const { server, detachBridge } = startIsolatedServer(tmpDir);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const baseHttp = `http://127.0.0.1:${addr.port}`;
    const baseWs = `ws://127.0.0.1:${addr.port}/ws/bridge`;

    try {
      const unlinkedRes = await fetch(`${baseHttp}/api/devices/local/control`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ owner_id: "owner_local", action: "flashlight_on" }),
      });
      assert.equal(unlinkedRes.status, 503);
      const unlinkedBody = (await unlinkedRes.json()) as {
        status: string;
        executed: boolean;
        verified_readback: boolean;
      };
      assert.equal(unlinkedBody.status, "bridge_not_connected");
      assert.equal(unlinkedBody.executed, false);
      assert.equal(unlinkedBody.verified_readback, false);

      const deviceState = { flashlight: false, volume: 40, brightness: 50, vibrated: false };
      const ws = await connectWsClient(
        baseWs,
        {
          type: "register",
          device_id: "local_handset_01",
          owner_id: "owner_local",
          name: "Primary Handset",
          device_role: "local_device",
          capabilities: ["flashlight_on", "flashlight_off", "set_volume", "set_brightness", "vibrate", "read_state"],
        },
        (msg, sock) => {
          const action = String(msg.action || "");
          if (action === "flashlight_on") deviceState.flashlight = true;
          else if (action === "flashlight_off") deviceState.flashlight = false;
          else if (action === "set_volume") deviceState.volume = Number(msg.value);
          else if (action === "set_brightness") deviceState.brightness = Number(msg.value);
          else if (action === "vibrate") deviceState.vibrated = true;
          sock.send(
            JSON.stringify({
              type: "ack",
              request_id: msg.request_id,
              device_id: "local_handset_01",
              action,
              ok: true,
              data: { state: { ...deviceState } },
              message: `${action} completed`,
            })
          );
        }
      );

      try {
        const torchOn = (await fetch(`${baseHttp}/api/devices/local/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner_id: "owner_local", action: "flashlight_on" }),
        }).then((r) => r.json())) as {
          status: string;
          executed: boolean;
          verified_readback: boolean;
          state: typeof deviceState;
        };
        assert.equal(torchOn.status, "executed");
        assert.equal(torchOn.verified_readback, true);
        assert.equal(torchOn.state.flashlight, true);

        const volRes = (await fetch(`${baseHttp}/api/devices/local/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner_id: "owner_local", action: "set_volume", value: 75 }),
        }).then((r) => r.json())) as { state: typeof deviceState };
        assert.equal(volRes.state.volume, 75);

        const brightRes = (await fetch(`${baseHttp}/api/devices/local/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner_id: "owner_local", action: "set_brightness", value: 85 }),
        }).then((r) => r.json())) as { state: typeof deviceState };
        assert.equal(brightRes.state.brightness, 85);

        const vibRes = (await fetch(`${baseHttp}/api/devices/local/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner_id: "owner_local", action: "vibrate" }),
        }).then((r) => r.json())) as { state: typeof deviceState };
        assert.equal(vibRes.state.vibrated, true);

        const torchOff = (await fetch(`${baseHttp}/api/devices/local/control`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ owner_id: "owner_local", action: "flashlight_off" }),
        }).then((r) => r.json())) as { state: typeof deviceState };
        assert.equal(torchOff.state.flashlight, false);
      } finally {
        ws.close();
      }
    } finally {
      detachBridge();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevDb !== undefined) process.env.MINDSCAPE_DB_PATH = prevDb;
    else delete process.env.MINDSCAPE_DB_PATH;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("remote devices enforce owner isolation and home hub enforces room targeting, gate confirmation, read-back, and reconnect sync", async () => {
  const prevDb = process.env.MINDSCAPE_DB_PATH;
  const tmpDir = makeTempDir("vision-mesh-");
  process.env.MINDSCAPE_DB_PATH = path.join(tmpDir, "core.db");
  try {
    const { server, detachBridge } = startIsolatedServer(tmpDir);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address() as { port: number };
    const baseHttp = `http://127.0.0.1:${addr.port}`;
    const baseWs = `ws://127.0.0.1:${addr.port}/ws/bridge`;

    try {
      const regA = await fetch(`${baseHttp}/api/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_id: "workstation_a",
          owner_id: "owner_alpha",
          name: "Workstation A",
          platform: "windows",
        }),
      });
      assert.equal(regA.status, 200);

      const hijackReg = await fetch(`${baseHttp}/api/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          device_id: "workstation_a",
          owner_id: "owner_beta",
          name: "Unauthorized",
          platform: "windows",
        }),
      });
      assert.equal(hijackReg.status, 403);

      const crossCmd = await fetch(`${baseHttp}/api/devices/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_beta",
          device: "workstation_a",
          action: "show",
          payload_text: "blocked",
        }),
      });
      assert.equal(crossCmd.status, 403);

      await fetch(`${baseHttp}/api/home/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          hub_device_id: "hub_alpha",
          device_id: "tv_lounge",
          name: "TV",
          type: "tv",
          room: "Lounge",
          state: { power: "off" },
          online: true,
        }),
      });
      await fetch(`${baseHttp}/api/home/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          hub_device_id: "hub_alpha",
          device_id: "ac_study",
          name: "AC",
          type: "ac",
          room: "Study",
          state: { power: "off", temperature: 24 },
          online: true,
        }),
      });
      await fetch(`${baseHttp}/api/home/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          hub_device_id: "hub_alpha",
          device_id: "gate_front",
          name: "Gate",
          type: "gate",
          room: "Driveway",
          state: { position: "closed" },
          online: true,
        }),
      });

      const unlinkedTv = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_1",
          name: "TV",
          room: "Lounge",
          action: "turn_on",
        }),
      });
      assert.equal(unlinkedTv.status, 503);
      const unlinkedTvBody = (await unlinkedTv.json()) as {
        status: string;
        executed: boolean;
        verified_readback: boolean;
      };
      assert.equal(unlinkedTvBody.status, "bridge_not_connected");
      assert.equal(unlinkedTvBody.executed, false);
      assert.equal(unlinkedTvBody.verified_readback, false);

      const hubStates: Record<string, Record<string, unknown>> = {
        tv_lounge: { power: "off" },
        ac_study: { power: "off", temperature: 24 },
        gate_front: { position: "closed" },
      };

      const hubHandler = (msg: Record<string, unknown>, sock: WebSocket) => {
        const action = String(msg.action || "");
        const params = (msg.params || {}) as Record<string, unknown>;
        const targetId = String(params.device_id || "");
        if (action === "home_control") {
          const subAction = String(params.action || "");
          const subParams = (params.params || {}) as Record<string, unknown>;
          if (targetId === "tv_lounge") {
            hubStates.tv_lounge.power = subAction === "turn_off" ? "off" : "on";
          } else if (targetId === "ac_study") {
            if (subAction === "set_temperature") {
              hubStates.ac_study.power = "on";
              hubStates.ac_study.temperature = Number(subParams.temperature ?? 20);
            }
          } else if (targetId === "gate_front") {
            hubStates.gate_front.position = subAction === "close" ? "closed" : "open";
          }
          sock.send(
            JSON.stringify({
              type: "ack",
              request_id: msg.request_id,
              device_id: "hub_alpha",
              action,
              ok: true,
              message: `${targetId} updated`,
            })
          );
        } else if (action === "home_read_state") {
          sock.send(
            JSON.stringify({
              type: "ack",
              request_id: msg.request_id,
              device_id: "hub_alpha",
              action,
              ok: true,
              data: { state: { ...(hubStates[targetId] || {}) } },
            })
          );
        }
      };

      let hubWs = await connectWsClient(
        baseWs,
        {
          type: "register",
          device_id: "hub_alpha",
          owner_id: "owner_alpha",
          name: "Primary Hub",
          device_role: "home_hub",
          capabilities: ["home_control", "home_read_state"],
        },
        hubHandler
      );

      const statusOnly = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_1",
          name: "TV",
          room: "Lounge",
          action: "status",
        }),
      });
      assert.equal(statusOnly.status, 200);
      const statusBody = (await statusOnly.json()) as { status: string; executed: boolean; state: { power: string } };
      assert.equal(statusBody.status, "read_only");
      assert.equal(statusBody.executed, false);
      assert.equal(statusBody.state.power, "off");

      const tvOn = (await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_1",
          name: "TV",
          room: "Lounge",
          action: "turn_on",
        }),
      }).then((r) => r.json())) as { status: string; verified_readback: boolean; state: { power: string } };
      assert.equal(tvOn.status, "executed");
      assert.equal(tvOn.verified_readback, true);
      assert.equal(tvOn.state.power, "on");

      const acSet = (await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_1",
          name: "AC",
          room: "Study",
          action: "set_temperature",
          params: { temperature: 21 },
        }),
      }).then((r) => r.json())) as { state: { temperature: number; power: string } };
      assert.equal(acSet.state.temperature, 21);
      assert.equal(acSet.state.power, "on");

      const gatePrompt = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_gate_1",
          name: "Gate",
          room: "Driveway",
          action: "open",
        }),
      });
      assert.equal(gatePrompt.status, 202);
      const gatePromptBody = (await gatePrompt.json()) as {
        status: string;
        confirmation_id: string;
        executed: boolean;
      };
      assert.equal(gatePromptBody.status, "confirmation_required");
      assert.equal(gatePromptBody.executed, false);

      const wrongSessionConfirm = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_other",
          name: "Gate",
          room: "Driveway",
          action: "open",
          confirmed: true,
          confirmation_id: gatePromptBody.confirmation_id,
        }),
      });
      assert.equal(wrongSessionConfirm.status, 202);

      const gateOpen = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_gate_1",
          name: "Gate",
          room: "Driveway",
          action: "open",
          confirmed: true,
          confirmation_id: gatePromptBody.confirmation_id,
        }),
      });
      assert.equal(gateOpen.status, 200);
      const gateOpenBody = (await gateOpen.json()) as { state: { position: string }; verified_readback: boolean };
      assert.equal(gateOpenBody.verified_readback, true);
      assert.equal(gateOpenBody.state.position, "open");

      const replayConfirm = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_gate_1",
          name: "Gate",
          room: "Driveway",
          action: "open",
          confirmed: true,
          confirmation_id: gatePromptBody.confirmation_id,
        }),
      });
      assert.equal(replayConfirm.status, 202);

      const crossOwnerHome = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_beta",
          session_id: "sess_beta",
          name: "TV",
          room: "Lounge",
          action: "turn_off",
        }),
      });
      assert.equal(crossOwnerHome.status, 403);

      await new Promise<void>((resolve) => {
        hubWs.once("close", () => resolve());
        hubWs.close();
      });
      await new Promise((r) => setTimeout(r, 80));

      const offlineCmd = await fetch(`${baseHttp}/api/home/hub/command`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          owner_id: "owner_alpha",
          session_id: "sess_1",
          name: "TV",
          room: "Lounge",
          action: "turn_off",
        }),
      });
      assert.equal(offlineCmd.status, 503);
      const offlineBody = (await offlineCmd.json()) as { status: string; executed: boolean };
      assert.equal(offlineBody.status, "offline");
      assert.equal(offlineBody.executed, false);

      hubWs = await connectWsClient(
        baseWs,
        {
          type: "register",
          device_id: "hub_alpha",
          owner_id: "owner_alpha",
          name: "Primary Hub",
          device_role: "home_hub",
          capabilities: ["home_control", "home_read_state"],
        },
        hubHandler
      );
      hubWs.send(
        JSON.stringify({
          type: "state_sync",
          device_id: "hub_alpha",
          owner_id: "owner_alpha",
          devices: [
            {
              device_id: "tv_lounge",
              name: "TV",
              type: "tv",
              room: "Lounge",
              state: { power: "off" },
              online: true,
            },
          ],
        })
      );
      await new Promise((r) => setTimeout(r, 80));

      const afterSync = (await fetch(`${baseHttp}/api/home/devices?owner_id=owner_alpha`).then((r) =>
        r.json()
      )) as { devices: Array<{ device_id: string; online: boolean; state: { power: string } }> };
      const tvSynced = afterSync.devices.find((d) => d.device_id === "tv_lounge");
      assert.ok(tvSynced);
      assert.equal(tvSynced.online, true);
      assert.equal(tvSynced.state.power, "off");

      hubWs.close();
    } finally {
      detachBridge();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    if (prevDb !== undefined) process.env.MINDSCAPE_DB_PATH = prevDb;
    else delete process.env.MINDSCAPE_DB_PATH;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Legacy startup scrub purges voice entries, polluted projects, and duplicate/polluted tasks and reminders", () => {
  const tmpDir = makeTempDir("vision-legacy-scrub-");
  try {
    const memPath = path.join(tmpDir, "memories.json");
    const taskPath = path.join(tmpDir, "tasks.json");
    const remPath = path.join(tmpDir, "reminders.json");
    const now = "2026-06-01 10:00:00";

    fs.writeFileSync(
      memPath,
      JSON.stringify([
        { key: "voice_correction_sample", value: "a => b", category: "voice", updated_at: now },
        { key: "recent_projects", value: JSON.stringify(["short", "valid_cad_model.js"]), category: "operational", updated_at: now },
        { key: "last_session_topic", value: "bad fragment >", category: "operational", updated_at: now },
        { key: "home_city", value: "Kano", category: "fact", updated_at: now },
      ])
    );
    fs.writeFileSync(
      taskPath,
      JSON.stringify([
        { id: 1, title: "Confirm that it creates a task in live chat", description: "", status: "pending", priority: "medium", created_at: now, updated_at: now, due_at: null, completed_at: null },
        { id: 2, title: "Inspect solar inverter", description: "", status: "pending", priority: "medium", created_at: now, updated_at: now, due_at: null, completed_at: null },
        { id: 3, title: "Inspect solar inverter", description: "", status: "pending", priority: "high", created_at: "2026-06-01 11:00:00", updated_at: "2026-06-01 11:00:00", due_at: null, completed_at: null },
      ])
    );
    fs.writeFileSync(
      remPath,
      JSON.stringify([
        { id: 1, title: "to check generator oil. >", due_at: null, priority: "medium", category: "general", status: "pending", created_at: now, completed_at: null },
        { id: 2, title: "Submit monthly report", due_at: null, priority: "medium", category: "general", status: "pending", created_at: now, completed_at: null },
        { id: 3, title: "Submit monthly report", due_at: null, priority: "medium", category: "general", status: "pending", created_at: "2026-06-01 11:00:00", completed_at: null },
      ])
    );

    const memStore = new MemoryStore(memPath);
    const taskStore = new TaskStore(taskPath);
    const remStore = new ReminderStore(remPath);

    assert.equal(memStore.listMemories().some((m) => m.key === "voice_correction_sample"), false);
    assert.equal(memStore.listMemories().some((m) => m.key === "last_session_topic"), false);
    assert.equal(memStore.getMemory("home_city")?.value, "Kano");
    assert.deepEqual(JSON.parse(memStore.getMemory("recent_projects")?.value || "[]"), ["valid_cad_model.js"]);

    assert.equal(taskStore.listTasks("pending").length, 1);
    assert.equal(taskStore.listTasks("pending")[0].title, "Inspect solar inverter");

    assert.equal(remStore.listReminders("pending").length, 1);
    assert.equal(remStore.listReminders("pending")[0].title, "Submit monthly report");

    const diskMems = JSON.parse(fs.readFileSync(memPath, "utf-8")) as Array<{ key: string }>;
    assert.equal(diskMems.some((m) => m.key === "voice_correction_sample"), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Single-turn profile save, profile phrasing parity, hardware-word task routing, and capabilities markdown", async () => {
  const tmpDir = makeTempDir("vision-parity-task-");
  try {
    const { agent, taskStore, memStore, remStore } = createIsolatedRuntime(tmpDir);

    const saveReply = await agent.chat("My name is Kola Ade. My email is kola.ade@example.test", {
      sessionId: "s_parity",
    });
    assert.match(saveReply, /Kola Ade/);
    assert.match(saveReply, /kola\.ade@example\.test/);
    assert.equal(memStore.getMemory("operator_name")?.value, "Kola Ade");
    assert.equal(memStore.getMemory("operator_email")?.value, "kola.ade@example.test");

    const p1 = await agent.chat("Show my profile", { sessionId: "s_parity" });
    const p2 = await agent.chat("What do you know about me?", { sessionId: "s_parity" });
    const p3 = await agent.chat("Who am I?", { sessionId: "s_parity" });
    assert.equal(p1, p2);
    assert.equal(p2, p3);

    const taskReply = await agent.chat("Create task to inspect flashlight and check battery", {
      sessionId: "s_parity",
    });
    assert.match(taskReply, /inspect flashlight and check battery/i);
    assert.equal(taskStore.listTasks("pending").length, 1);
    assert.equal(taskStore.listTasks("pending")[0].title, "inspect flashlight and check battery");

    const remReply = await agent.chat("Remind me to about for inspect breaker panel", {
      sessionId: "s_parity",
    });
    assert.match(remReply, /inspect breaker panel/i);
    assert.equal(remStore.listReminders("pending")[0].title, "inspect breaker panel");

    const voiceReject = await agent.chat("Voice correction: I said 'north', not 'fourth'", {
      sessionId: "s_parity",
    });
    assert.match(voiceReject, /rejected by the memory gate/i);
    assert.equal(memStore.listMemories().some((m) => m.key.startsWith("voice_correction")), false);

    const capsReply = await agent.chat("List what you can do", { sessionId: "s_parity" });
    assert.equal(validateStructuredMarkdown(capsReply).ok, true);
    assert.match(capsReply, /\*\*Registered Tools:\*\*/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Signed-out isolation, active task/reminder default filtering, and device/home rename and delete ownership", async () => {
  const wsDir = makeTempDir("vision-sec-ws-");
  const stDir = makeTempDir("vision-sec-st-");
  const prevDb = process.env.MINDSCAPE_DB_PATH;
  process.env.MINDSCAPE_DB_PATH = path.join(stDir, "core.db");
  try {
    const appCtx = createMindscapeApp({ workspaceDir: wsDir, stateDir: stDir, modelProvider: "mock", enableCron: false });
    const server = http.createServer(appCtx.app);
    const detach = appCtx.attachWebSocketBridge(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const addr = server.address();
    assert.ok(addr && typeof addr !== "string");
    const base = `http://127.0.0.1:${addr.port}`;

    try {
      const regRes = await fetch(`${base}/api/account/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ username: "OperatorOne", pin: "4321", platform: "android" }),
      });
      assert.equal(regRes.status, 200);
      const ownerCookie = (regRes.headers.get("set-cookie") || "").split(";")[0];

      await fetch(`${base}/api/memories`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ key: "home_city", value: "Kaduna", category: "fact" }),
      });
      const task1 = (await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ title: "Active item" }),
      }).then((r) => r.json())) as { task_id: number };
      const task2 = (await fetch(`${base}/api/tasks`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ title: "Done item" }),
      }).then((r) => r.json())) as { task_id: number };
      await fetch(`${base}/api/tasks/complete`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ id: task2.task_id }),
      });

      const activeTasks = (await fetch(`${base}/api/tasks`, {
        headers: { Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
      }).then((r) => r.json())) as { tasks: Array<{ id: number; status: string }> };
      assert.equal(activeTasks.tasks.length, 1);
      assert.equal(activeTasks.tasks[0].id, task1.task_id);

      // Signed-out caller receives empty user collections & isolated guest chat
      const anonMems = (await fetch(`${base}/api/memories`).then((r) => r.json())) as { memories: unknown[] };
      const anonTasks = (await fetch(`${base}/api/tasks`).then((r) => r.json())) as { tasks: unknown[] };
      const anonChat = (await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "What do you know about me?" }),
      }).then((r) => r.json())) as { response: string };
      assert.equal(anonMems.memories.length, 0);
      assert.equal(anonTasks.tasks.length, 0);
      assert.doesNotMatch(anonChat.response, /Kaduna/);

      // Linked device rename + remove with signed-out 401 and cross-owner 403 enforcement
      const regDevRes = await fetch(`${base}/api/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ device_id: "unit_alpha", name: "Unit Alpha", platform: "linux" }),
      });
      assert.equal(regDevRes.status, 200);
      const signedOutRename = await fetch(`${base}/api/devices/unit_alpha`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Unauthorized" }),
      });
      assert.equal(signedOutRename.status, 401);

      const crossRename = await fetch(`${base}/api/devices/unit_alpha`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ owner_id: "owner_b", name: "Hijacked" }),
      });
      assert.equal(crossRename.status, 403);
      const okRename = await fetch(`${base}/api/devices/unit_alpha`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ name: "Unit Alpha Pro" }),
      });
      assert.equal(okRename.status, 200);
      assert.equal(((await okRename.json()) as { device: { label: string } }).device.label, "Unit Alpha Pro");

      const okDelete = await fetch(`${base}/api/devices/unit_alpha`, {
        method: "DELETE",
        headers: { Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
      });
      assert.equal(okDelete.status, 200);

      // Home hub device rename + move room + delete with cross-owner enforcement
      await fetch(`${base}/api/home/devices/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ device_id: "lamp_hall", name: "Hall Lamp", type: "light", room: "Hall" }),
      });
      const crossHomeDel = await fetch(`${base}/api/home/devices/lamp_hall?owner_id=owner_b`, {
        method: "DELETE",
        headers: { Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
      });
      assert.equal(crossHomeDel.status, 403);
      const okHomePatch = await fetch(`${base}/api/home/devices/lamp_hall`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
        body: JSON.stringify({ name: "Studio Lamp", room: "Studio" }),
      });
      assert.equal(okHomePatch.status, 200);
      const patchedHome = (await okHomePatch.json()) as { device: { name: string; room: string } };
      assert.equal(patchedHome.device.name, "Studio Lamp");
      assert.equal(patchedHome.device.room, "Studio");
      const okHomeDel = await fetch(`${base}/api/home/devices/lamp_hall`, {
        method: "DELETE",
        headers: { Cookie: ownerCookie, "x-device-signature": "sig_owner_dev1" },
      });
      assert.equal(okHomeDel.status, 200);
    } finally {
      detach();
      appCtx.systemWatchdog.stop();
      appCtx.hardwareBridge.stop();
      server.closeAllConnections?.();
      await new Promise<void>((r) => server.close(() => r()));
      appCtx.coreMemory.close();
    }
  } finally {
    if (prevDb !== undefined) process.env.MINDSCAPE_DB_PATH = prevDb;
    else delete process.env.MINDSCAPE_DB_PATH;
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(stDir, { recursive: true, force: true });
  }
});

