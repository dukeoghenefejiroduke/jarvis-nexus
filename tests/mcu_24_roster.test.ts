import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  deriveParallelSubAgents,
  resolveMindscapeRoute,
  resolveSpecialistOverlay,
} from "../src/agent.js";
import { compileHologramContract, resolveVoiceProfileId } from "../src/hologramCompiler.js";
import {
  getMindscapeAgentMeta,
  MCU_24_AI_ROSTER,
  resolveAudienceTier,
  VISION_8_ENGINES,
  VISION_24_FACES,
} from "../src/mindscape.js";
import { createMindscapeApp } from "../server.js";

function listenServer(
  app: ReturnType<typeof createMindscapeApp>["app"]
): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("MCU_24_AI_ROSTER and HUD DEFAULT_AGENTS define all 24 specialists with valid tiers, Piper models, and 8 engines", () => {
  assert.equal(VISION_8_ENGINES.length, 8);
  assert.equal(VISION_24_FACES.length, 24);
  assert.equal(MCU_24_AI_ROSTER.length, 24);

  const ids = new Set(MCU_24_AI_ROSTER.map((a) => a.id));
  const codenames = new Set(MCU_24_AI_ROSTER.map((a) => a.codename));
  assert.equal(ids.size, 24);
  assert.equal(codenames.size, 24);

  for (const ai of MCU_24_AI_ROSTER) {
    assert.match(ai.accentColor, /^#[0-9a-f]{6}$/i);
    assert.ok(["plainspoken", "builder", "deep_tech"].includes(ai.audienceTier));
    assert.ok(ai.voiceTag.length >= 4);
    assert.match(ai.piperModel, /\.onnx$/);
  }

  const hudHtml = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf8");
  for (const ai of MCU_24_AI_ROSTER) {
    assert.ok(
      hudHtml.includes(`id: '${ai.id}'`),
      `Expected public/index.html DEFAULT_AGENTS to include ${ai.id}`
    );
    assert.ok(
      hudHtml.includes(`piperModel: '${ai.piperModel}'`),
      `Expected public/index.html to include Piper model ${ai.piperModel} for ${ai.id}`
    );
  }
});

test("Audience Tiers auto-calibrate per specialist and obey plainspoken/deep_tech overrides", () => {
  assert.equal(resolveAudienceTier("evie", "Check my reminder status"), "plainspoken");
  assert.equal(resolveAudienceTier("jarvis", "Inspect backup count"), "builder");
  assert.equal(resolveAudienceTier("ultron", "Audit auth boundaries"), "deep_tech");
  assert.equal(resolveAudienceTier("tempad", "Check WAL timeline"), "deep_tech");
  assert.equal(resolveAudienceTier("worldmind", "Evaluate physics stress"), "deep_tech");

  assert.equal(resolveAudienceTier("ultron", "Run audit, keep it simple"), "plainspoken");
  assert.equal(resolveAudienceTier("vision", "Show me raw logs and exact ports"), "deep_tech");
  assert.equal(resolveAudienceTier("evie", "Give me full code for this script"), "deep_tech");
});

test("Specialist routing, T.E.M.P.A.D./W.O.R.L.D.M.I.N.D. overlays, parallelSubAgents (max 2), and K.E.V.I.N. gating", () => {
  const tempadRoute = resolveMindscapeRoute("Check TEMPAD WAL checkpoint and backup rotation", false);
  const tempadOverlay = resolveSpecialistOverlay("Check TEMPAD WAL checkpoint and backup rotation", tempadRoute.primary);
  assert.ok(tempadOverlay);
  assert.equal(tempadOverlay.codename, "T.E.M.P.A.D.");
  assert.equal(resolveVoiceProfileId("tempad"), "en-US-Digital :: piper:en_US-norman-medium.onnx");

  const worldmindRoute = resolveMindscapeRoute("WORLDMIND compare multi-variable thruster trade-offs", false);
  const worldmindOverlay = resolveSpecialistOverlay("WORLDMIND compare multi-variable thruster trade-offs", worldmindRoute.primary);
  assert.ok(worldmindOverlay);
  assert.equal(worldmindOverlay.codename, "W.O.R.L.D.M.I.N.D.");
  assert.equal(getMindscapeAgentMeta("W.O.R.L.D.M.I.N.D.").id, "worldmind");

  const subs = deriveParallelSubAgents(
    "Design a 3D rover CAD assembly and create a task",
    "G.R.I.O.T.",
    ["generate_3d_script", "create_task", "web_search_quick"],
    []
  );
  assert.ok(subs.length <= 2 && subs.length >= 1);
  assert.ok(subs.every((s) => s.status === "DONE"));

  const readOnlyContract = compileHologramContract({
    userMessage: "Check Otuoke Bayelsa weather telemetry",
    spokenResponse: "Telemetry nominal.",
    agentId: "edith",
    parallelSubAgents: subs,
  });
  assert.equal(readOnlyContract.hardwareOrAppAction.requiresUserConfirmation, false);
  assert.equal(readOnlyContract.parallelSubAgents.length, subs.length);
  assert.ok(readOnlyContract.payload.domainData);

  const actuationContract = compileHologramContract({
    userMessage: "Lock the front door",
    spokenResponse: "Confirm lock command first.",
    agentId: "wizey",
    toolsUsed: ["wizie_smart_home"],
  });
  assert.equal(actuationContract.hardwareOrAppAction.requiresUserConfirmation, true);
});

test("API endpoints: /health, /api/config/hud (Pi vs Workstation), /api/roster, /api/tts, and /api/chat", async () => {
  const prevLowPower = process.env.JARVIS_LOW_POWER_MODE;
  const prevParticles = process.env.VISION_HUD_PARTICLES;
  const prevVisonParticles = process.env.VISON_HUD_PARTICLES;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-roster-api-"));

  const { app, coreMemory } = createMindscapeApp({ stateDir });
  const { server, baseUrl } = await listenServer(app);

  try {
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const health = (await healthRes.json()) as {
      sqlite_wal: boolean;
      roster_count: number;
      engines_count: number;
    };
    assert.equal(health.sqlite_wal, true);
    assert.equal(health.roster_count, 24);
    assert.equal(health.engines_count, 8);

    const rosterRes = await fetch(`${baseUrl}/api/roster`);
    assert.equal(rosterRes.status, 200);
    const roster = (await rosterRes.json()) as { mcu_24_roster: unknown[]; roster_count: number };
    assert.equal(roster.roster_count, 24);
    assert.equal(roster.mcu_24_roster.length, 24);

    process.env.JARVIS_LOW_POWER_MODE = "true";
    delete process.env.VISION_HUD_PARTICLES;
    delete process.env.VISON_HUD_PARTICLES;
    const piCfgRes = await fetch(`${baseUrl}/api/config/hud`);
    const piCfg = (await piCfgRes.json()) as {
      particleCount: number;
      hardwareProfile: string;
      ollamaModel: string;
    };
    assert.equal(piCfg.particleCount, 2500);
    assert.equal(piCfg.hardwareProfile, "raspberry_pi");
    assert.equal(piCfg.ollamaModel, "qwen2.5:1.5b");

    process.env.JARVIS_LOW_POWER_MODE = "false";
    const pcCfgRes = await fetch(`${baseUrl}/api/config/hud`);
    const pcCfg = (await pcCfgRes.json()) as {
      particleCount: number;
      hardwareProfile: string;
      ollamaModel: string;
    };
    assert.equal(pcCfg.particleCount, 6000);
    assert.equal(pcCfg.hardwareProfile, "workstation");
    assert.equal(pcCfg.ollamaModel, "qwen2.5:7b");

    const ttsRes = await fetch(`${baseUrl}/api/tts`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: "Systems online.", agentId: "tempad" }),
    });
    assert.equal(ttsRes.status, 200);
    const ttsBody = (await ttsRes.json()) as {
      piperModel: string;
      voiceTag: string;
      selectedAI: string;
      engine: string;
      audio_base64?: string;
    };
    assert.equal(ttsBody.selectedAI, "T.E.M.P.A.D.");
    assert.equal(ttsBody.voiceTag, "en-US-Digital");
    assert.equal(ttsBody.piperModel, "en_US-norman-medium.onnx");
    assert.ok(
      ttsBody.engine === "web_speech_fallback" ||
        (ttsBody.engine === "gemini_tts" && Boolean(ttsBody.audio_base64)),
      `Unexpected TTS engine: ${ttsBody.engine}`
    );

    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Give me status, raw logs please", session_id: "roster-test" }),
    });
    assert.equal(chatRes.status, 200);
    const chatBody = (await chatRes.json()) as {
      audienceTier: string;
      voice_tag: string;
      piper_model: string;
      parallelSubAgents: unknown[];
    };
    assert.equal(chatBody.audienceTier, "deep_tech");
    assert.ok(chatBody.voice_tag);
    assert.match(chatBody.piper_model, /\.onnx$/);
    assert.ok(Array.isArray(chatBody.parallelSubAgents));
  } finally {
    if (prevLowPower === undefined) delete process.env.JARVIS_LOW_POWER_MODE;
    else process.env.JARVIS_LOW_POWER_MODE = prevLowPower;
    if (prevParticles === undefined) delete process.env.VISION_HUD_PARTICLES;
    else process.env.VISION_HUD_PARTICLES = prevParticles;
    if (prevVisonParticles === undefined) delete process.env.VISON_HUD_PARTICLES;
    else process.env.VISON_HUD_PARTICLES = prevVisonParticles;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    coreMemory.close();
  }
});
