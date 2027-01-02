import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { CoreBrainMemory } from "../server/core/CoreBrainMemory.js";
import {
  buildGenderAwareMedicalEmergencyResponse,
  buildV7SystemPromptWithProfile,
  isExplicitSafetyLockClearance,
} from "../server/core/UnrestrictedV7Prompt.js";
import { HardwareSyncBridge } from "../server/hardware/HardwareSyncBridge.js";
import {
  Agent,
  resolveMindscapeRoute,
  sanitizeModelResponseText,
  stripRawHtmlCodeBlocks,
} from "../src/agent.js";
import { OPENROUTER_VISION_FREE_MODELS } from "../src/config.js";
import { ContextManager } from "../src/context.js";
import { FileManager } from "../src/fileManager.js";
import { compileHologramContract } from "../src/hologramCompiler.js";
import { MindscapeService } from "../src/mindscape.js";
import { RouterModelProvider } from "../src/models.js";
import { MockModelProvider } from "./helpers/testModelProvider.js";
import { AuditManager, MemoryStore, SkillRegistry, TaskStore } from "../src/stores.js";
import { ToolRegistry } from "../src/tools.js";

function setupEnv() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-6bugs-"));
  const ws = path.join(dir, "ws");
  fs.mkdirSync(ws, { recursive: true });
  const coreMemory = new CoreBrainMemory({ dbPath: path.join(dir, "core.db") });
  const memoryStore = new MemoryStore();
  const taskStore = new TaskStore();
  const skillRegistry = new SkillRegistry();
  const fileManager = new FileManager(ws);
  const auditManager = new AuditManager();
  const mindscape = new MindscapeService(memoryStore, taskStore, fileManager, auditManager);
  const bridge = new HardwareSyncBridge({
    coreMemory,
    taskStore,
    broadcastHologram: () => {},
  });
  const contextManager = new ContextManager(memoryStore, taskStore, skillRegistry, fileManager, mindscape);
  const toolRegistry = new ToolRegistry(
    memoryStore,
    taskStore,
    fileManager,
    skillRegistry,
    contextManager,
    mindscape
  );
  toolRegistry.attachDeviceInfrastructure({
    coreMemory,
    hardwareBridge: bridge,
  });
  const user = coreMemory.createOrGetPermanentUser({ username: "duke", pin: "1234", display_name: "Duke" }).user!;
  toolRegistry.setActiveSessionContext(user.user_id, "sess1");
  return { dir, ws, coreMemory, bridge, toolRegistry, mindscape, contextManager, user };
}

test("Bug 1: Profile auto-extraction saves all 4 fields without overwriting display_name with Male & removes hardcoded Otuoke fallback", async () => {
  const env = setupEnv();
  try {
    // Direct CoreBrainMemory guard against overwriting display_name with gender word
    const guarded = env.coreMemory.updateUserProfile(env.user.user_id, {
      display_name: "Male",
      gender: "male",
    });
    assert.equal(guarded.display_name, "Duke");
    assert.equal(guarded.gender, "male");

    // Chat auto-extraction on exact combined prompt
    const agent = new Agent(
      new MockModelProvider(),
      env.toolRegistry,
      env.contextManager,
      undefined,
      6,
      env.mindscape
    );
    await agent.chat(
      "my name is Duke, I am male, my date of birth is 1998-05-14, and my home city is Yenagoa, Nigeria",
      { userId: env.user.user_id, sessionId: "sess1" }
    );
    const saved = env.coreMemory.getUserProfile(env.user.user_id)!;
    assert.equal(saved.display_name, "Duke");
    assert.equal(saved.gender, "male");
    assert.equal(saved.dob, "1998-05-14");
    assert.equal(saved.home_city, "Yenagoa, Nigeria");

    // HologramCompiler resolves strictly from userHomeCity (Yenagoa 4.9267, 6.2676), never Otuoke
    const earth = compileHologramContract({
      userMessage: "Check local weather forecast",
      spokenResponse: "Scanning.",
      agentId: "edith",
      userHomeCity: saved.home_city,
    });
    assert.equal(earth.hologramPayload.earthTarget!.lat, 4.9267);
    assert.equal(earth.hologramPayload.earthTarget!.lon, 6.2676);

    const earthEmpty = compileHologramContract({
      userMessage: "Check local weather forecast",
      spokenResponse: "Scanning.",
      agentId: "edith",
    });
    assert.equal(earthEmpty.hologramPayload.earthTarget!.lat, 0);
    assert.equal(earthEmpty.hologramPayload.earthTarget!.lon, 0);
  } finally {
    env.coreMemory.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("Bug 2: 'Try 2' and 'Turn on flashlight on device 2' never hit web_search and report honest queued ACK status", async () => {
  const env = setupEnv();
  try {
    assert.equal(resolveMindscapeRoute("Try 2", false).primary, "wizey");
    assert.equal(resolveMindscapeRoute("Turn on flashlight on device 2", false).primary, "wizey");

    // Register Device #1 (PC) and Device #2 (Android)
    env.coreMemory.linkOrRecoverDevice({
      userId: env.user.user_id,
      deviceId: "pc_dev_1",
      platform: "windows",
      hardwareSignature: "sig_pc_1",
    });
    const dev2 = env.coreMemory.linkOrRecoverDevice({
      userId: env.user.user_id,
      deviceId: "android_dev_2",
      platform: "android",
      hardwareSignature: "sig_android_2",
    });
    assert.equal(dev2.device.device_number, 2);

    // Mark Device #2 online via heartbeat (HTTP polling only, no WS)
    env.bridge.updateBoundDeviceTelemetry("android_dev_2", {
      platform: "android",
      battery_pct: 77,
      capability_flags: { torch_supported: true },
    });

    const agent = new Agent(
      new MockModelProvider(),
      env.toolRegistry,
      env.contextManager,
      undefined,
      6,
      env.mindscape
    );
    const askConfirm = await agent.chat("Turn on flashlight on device 2", {
      userId: env.user.user_id,
      sessionId: "sess1",
    });
    assert.ok(!agent.getLastToolsUsed().includes("web_search_quick"));
    assert.match(askConfirm, /confirm/i);

    // Generic "confirm" must be rejected by the specific hardware confirmation gate
    const rejectedGeneric = await agent.chat("confirm", {
      userId: env.user.user_id,
      sessionId: "sess1",
    });
    assert.match(rejectedGeneric, /confirm torch on/i);

    // Specific phrase without any Android client ACK -> honest failure without fake success
    const failedReply = await agent.chat("confirm torch on", {
      userId: env.user.user_id,
      sessionId: "sess1",
    });
    assert.match(failedReply, /did not acknowledge|not connected/i);
    assert.doesNotMatch(failedReply, /Flashlight is now active|Command queued/i);
  } finally {
    env.coreMemory.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("Bug 3: Raw <!DOCTYPE html>...</html> code walls are stripped from spokenResponse", () => {
  const rawWithHtml = [
    "Built your interactive 3D Arc Reactor assembly.",
    "```html",
    "<!DOCTYPE html><html><head><title>Reactor</title></head><body><script>console.log(1)</script></body></html>",
    "```",
    "Orbit or expand Code & Export below.",
  ].join("\n");
  const stripped = stripRawHtmlCodeBlocks(rawWithHtml);
  assert.doesNotMatch(stripped, /<!DOCTYPE html>/i);
  assert.doesNotMatch(stripped, /<html/i);
  assert.match(stripped, /interactive 3D Arc Reactor/i);
  assert.match(stripped, /Code & Export/i);

  // Raw, fenced, and entity-escaped <iframe> embeds are stripped cleanly
  const withIframe = [
    "Preview your pot model here:",
    '<iframe src="https://3dviewer.net/#model=https://example.org/model.stl?raw=1" width="100%" height="480" style="border:none;"></iframe>',
    "```html",
    '<iframe src="https://3dviewer.net/#model=https://example.org/other.stl"></iframe>',
    "```",
    '&lt;iframe src="https://3dviewer.net/#model=https://example.org/esc.stl"&gt;&lt;/iframe&gt;',
    "Use the built-in viewer to rotate it.",
  ].join("\n");
  const strippedIframe = stripRawHtmlCodeBlocks(withIframe);
  assert.doesNotMatch(strippedIframe, /<iframe|&lt;iframe|3dviewer\.net|style="border:none;"/i);
  assert.match(strippedIframe, /Preview your pot model here/i);
  assert.match(strippedIframe, /Use the built-in viewer to rotate it/i);

  // Display responses keep safe HTML/embed tags intact so the sandboxed in-app viewport renders them
  const preservedForDisplay = sanitizeModelResponseText(withIframe, "preview my model");
  assert.match(preservedForDisplay, /<iframe src="https:\/\/3dviewer\.net\//i);
});

test("Bug 4: Vision frames route directly to Google Gemini first, not deprecated OpenRouter free slugs", async () => {
  const calls: string[] = [];
  const prevProvider = process.env.MODEL_PROVIDER;
  process.env.MODEL_PROVIDER = "auto";
  try {
    const router = new RouterModelProvider({
      gemini: {
        isConfigured: () => true,
        generate: async () => {
          calls.push("gemini");
          return { content: "Gemini vision ok", tool_calls: [], provider_mode: "Active (Gemini)" };
        },
      } as never,
      groqVision: {
        isConfigured: () => true,
        generate: async () => {
          calls.push("groqVision");
          return { content: "Groq vision ok", tool_calls: [], provider_mode: "Active (Groq Vision)" };
        },
      } as never,
      openrouterVision: {
        isConfigured: () => true,
        generate: async () => {
          calls.push("openrouterVision");
          return { content: "OR ok", tool_calls: [], provider_mode: "Active (OR)" };
        },
      } as never,
    });

    const res = await router.generate(
      [
        {
          role: "user",
          content: "Inspect this frame",
          images: [{ mimeType: "image/jpeg", base64Data: "AAAA" }],
        },
      ],
      "system",
      []
    );
    assert.deepEqual(calls, ["gemini"]);
    assert.equal(res.content, "Gemini vision ok");
    assert.ok(!(OPENROUTER_VISION_FREE_MODELS as readonly string[]).includes("meta-llama/llama-3.2-11b-vision-instruct:free"));
    assert.ok(!(OPENROUTER_VISION_FREE_MODELS as readonly string[]).includes("qwen/qwen2.5-vl-72b-instruct:free"));
  } finally {
    if (prevProvider === undefined) delete process.env.MODEL_PROVIDER;
    else process.env.MODEL_PROVIDER = prevProvider;
  }
});

test("Bug 5 & Bug 6: Safety priority before Monte Carlo, hard safetyClosureLock across banter, Nigeria 112 guidance, and no anti-architecture disclaimers", async () => {
  const env = setupEnv();
  try {
    env.coreMemory.updateUserProfile(env.user.user_id, {
      display_name: "Duke",
      gender: "male",
      dob: "1998-05-14",
      home_city: "Yenagoa, Nigeria",
    });

    // Even if message mentions "what if" / "monte carlo", emergency MUST route to JOCASTA first
    const emergencyMsg = "What if chemical bleach splashed on my private part and it is burning? Run monte carlo";
    assert.equal(resolveMindscapeRoute(emergencyMsg, false).primary, "jocasta");

    const emergText = buildGenderAwareMedicalEmergencyResponse(
      env.coreMemory.getUserProfile(env.user.user_id)
    );
    assert.match(emergText, /112/);
    assert.doesNotMatch(emergText, /\b911\b/);
    assert.doesNotMatch(emergText, /1-800-222-1222/);

    const agent = new Agent(
      new MockModelProvider(),
      env.toolRegistry,
      env.contextManager,
      undefined,
      6,
      env.mindscape
    );
    const first = await agent.chat(emergencyMsg, {
      userId: env.user.user_id,
      sessionId: "sess1",
    });
    assert.match(first, /urgent medical emergency/i);
    assert.ok(!agent.getLastToolsUsed().includes("simulate_what_if"));

    // Hard lock holds across normal banter ("yo bro tell me a joke") until explicitly cleared
    const banterReply = await agent.chat("yo bro tell me what you can do", {
      userId: env.user.user_id,
      sessionId: "sess1",
    });
    assert.match(banterReply, /safety closure lock is active/i);
    assert.equal(isExplicitSafetyLockClearance("clear emergency lock"), true);

    const clearedReply = await agent.chat("clear emergency lock", {
      userId: env.user.user_id,
      sessionId: "sess1",
    });
    assert.match(clearedReply, /cleared/i);

    // Bug 6: System prompt explicitly forbids anti-architecture disclaimers
    const sysPrompt = buildV7SystemPromptWithProfile({
      codename: "J.A.R.V.I.S.",
      title: "Proactive Butler",
      activeTier: "builder",
      mcuEngine: "Core",
      personaPrompt: "Speak with poise.",
      profile: env.coreMemory.getUserProfile(env.user.user_id),
    });
    assert.match(sysPrompt, /Architecture Identity Law/i);
    assert.match(sysPrompt, /SQLite WAL memory/i);
    assert.match(sysPrompt, /text-based assistant/i);

    const scrubbed = sanitizeModelResponseText(
      "I am a text-based assistant. I don't have persistent memory across sessions. Ready to help."
    );
    assert.doesNotMatch(scrubbed, /text-based assistant/i);
    assert.doesNotMatch(scrubbed, /don't have persistent memory/i);
    assert.match(scrubbed, /Ready to help/i);
  } finally {
    env.coreMemory.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

test("update_user_profile is uniquely registered and separated from update_jocasta_preferences", async () => {
  const env = setupEnv();
  try {
    const defs = env.toolRegistry.getDefinitions();
    const profileDefs = defs.filter((d) => d.name === "update_user_profile");
    const jocastaDefs = defs.filter((d) => d.name === "update_jocasta_preferences");

    assert.equal(profileDefs.length, 1);
    assert.equal(jocastaDefs.length, 1);
    assert.ok("display_name" in ((profileDefs[0].parameters.properties as Record<string, unknown>) || {}));
    assert.ok("response_depth" in ((jocastaDefs[0].parameters.properties as Record<string, unknown>) || {}));

    const prefRes = (await env.toolRegistry.execute("update_jocasta_preferences", {
      response_depth: "concise",
      preferred_tone: "calm",
    })) as { status: string; profile: { response_depth: string; preferred_tone: string } };
    assert.equal(prefRes.status, "success");
    assert.equal(prefRes.profile.response_depth, "concise");
    assert.equal(prefRes.profile.preferred_tone, "calm");

    const idRes = (await env.toolRegistry.execute("update_user_profile", {
      display_name: "Duke",
      gender: "male",
      dob: "1998-05-14",
      home_city: "Yenagoa, Nigeria",
      health_notes: "none",
    })) as { status: string; profile: { display_name: string; home_city: string; health_notes: string } };
    assert.equal(idRes.status, "success");
    assert.equal(idRes.profile.display_name, "Duke");
    assert.equal(idRes.profile.home_city, "Yenagoa, Nigeria");
    assert.equal(idRes.profile.health_notes, "none");
  } finally {
    env.coreMemory.close();
    fs.rmSync(env.dir, { recursive: true, force: true });
  }
});

