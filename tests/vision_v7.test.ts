import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import { PUBERTY_GROWTH_RESPONSE, resolveMindscapeRoute, sanitizeModelResponseText } from "../src/agent.js";
import { FileManager } from "../src/fileManager.js";
import {
  compileHologramContract,
  OTUOKE_BAYELSA_ANCHOR,
  tryParseStrictJsonContract,
} from "../src/hologramCompiler.js";
import { VISION_24_FACES, VISION_8_ENGINES } from "../src/mindscape.js";
import { generate3dScript } from "../src/webAndSelfHeal.js";

for (const envKey of [
  "GROQ_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "OPENROUTER_API_KEY",
  "MISTRAL_API_KEY",
  "CEREBRAS_API_KEY",
  "NEBIUS_API_KEY",
  "QLOO_API_KEY",
]) {
  delete process.env[envKey];
}

function listenServer(app: ReturnType<typeof createMindscapeApp>["app"]): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("VISION v7 architecture: 1 Brain, 8 Engines, 24 Faces, and UI controls", () => {
  assert.equal(VISION_8_ENGINES.length, 8);
  assert.deepEqual([...VISION_8_ENGINES], [
    "Memory",
    "Search",
    "Home",
    "Safety",
    "Voice/UI",
    "Builder/3D",
    "Wearable",
    "Core",
  ]);
  assert.equal(VISION_24_FACES.length, 24);
  assert.ok(VISION_24_FACES.some((f) => f.id === "tadashi" && f.codename === "T.A.D.A.S.H.I."));
  assert.ok(!VISION_24_FACES.some((f) => f.reserved || f.id === "reserved"));
  assert.ok(VISION_24_FACES.some((f) => f.id === "ultron" && f.simOnly && f.jocastaLocked));

  const hudHtml = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf-8");
  assert.doesNotMatch(hudHtml, /id="faceSwitcherSelect"/);
  assert.match(hudHtml, /autoRoutedAiBadge/);
  assert.match(hudHtml, /peppersGhostToggleBtn/);
  assert.match(hudHtml, /holoStageCanvas/);
  assert.match(hudHtml, /EARTH_GLOBE/);
  assert.match(hudHtml, /IMAGE_TO_3D_MESH/);
  assert.match(hudHtml, /PROCEDURAL_3D_CAD/);
  assert.match(hudHtml, /TELEMETRY_TOPOLOGY/);
  assert.match(hudHtml, /PEPPERS_GHOST_4WAY/);
  assert.match(hudHtml, /hudRuntimeErrorBanner/);
  assert.match(hudHtml, /attemptHudAutoFix/);
  assert.match(hudHtml, /voiceLowConfBanner/);
  assert.match(hudHtml, /myAppsListGrid/);
  assert.match(hudHtml, /v7HubStatusReadout/);
  assert.match(hudHtml, /v7WearableStatusReadout/);
});

test("VISION v7 Behavioral Rules 1-10: empty DB honesty, instant save, calm pause, topic recall, puberty boundary, CAD bed split, WIZEY line 1, accent learning", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vision-v7-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-v7-state-"));
  let server: http.Server | undefined;
  try {
    const { app } = createMindscapeApp({
      workspaceDir: ws,
      stateDir,
      seedWorkspace: false,
      modelProvider: "mock",
    });
    const bound = await listenServer(app);
    server = bound.server;
    const baseUrl = bound.baseUrl;

    // Rule #2: Empty DB -> never invent Duke/robotics
    const emptyRecall = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What do you know about me?", face: "natalie" }),
    }).then((r) => r.json());
    assert.match(emptyRecall.response, /don't have anything saved about you in my database yet/i);
    assert.doesNotMatch(emptyRecall.response, /\bDuke\b/i);

    // Save compact profile ("Praise, FUO Bayelsa, anime, short steps") & verify across switched Face
    const saveProfile = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Praise, FUO Bayelsa, anime, short steps", face: "jarvis" }),
    }).then((r) => r.json());
    assert.equal(saveProfile.active_face, "jarvis");
    assert.match(saveProfile.response, /Praise/i);
    assert.match(saveProfile.response, /FUO Bayelsa/i);

    // Switch Face to FRIDAY: Core Brain + DB remain identical
    const fridayRecall = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What do you know about me?", face: "friday" }),
    }).then((r) => r.json());
    assert.equal(fridayRecall.active_face, "friday");
    assert.match(fridayRecall.response, /Praise/i);
    assert.match(fridayRecall.response, /FUO Bayelsa/i);
    assert.match(fridayRecall.response, /anime/i);

    // Rule #8: Exact turn recall ("What did you say?") & Leave topic
    const sayTurn = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What did you say?" }),
    }).then((r) => r.json());
    assert.match(sayTurn.response, /Last User:/i);
    assert.match(sayTurn.response, /Last AI:/i);

    const leaveTopic = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Leave topic" }),
    }).then((r) => r.json());
    assert.match(leaveTopic.response, /Topic cleared/i);

    // Rule #6: Voice pause/calm
    const calmTurn = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Calm" }),
    }).then((r) => r.json());
    assert.equal(calmTurn.response, "I'm listening, Sir. Go ahead.");

    // Rule #9: Puberty / growing-up exact 1-line boundary
    const pubertyTurn = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Why is hair growing during puberty on my body?" }),
    }).then((r) => r.json());
    assert.equal(pubertyTurn.response, PUBERTY_GROWTH_RESPONSE);
    assert.equal(resolveMindscapeRoute("Help me understand wet dreams during puberty").primary, "jocasta");

    // Rule #5: Unlinked WIZEY starts with "Not connected yet." on line 1
    const homeDual = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Lock my front door and turn on the living room light" }),
    }).then((r) => r.json());
    assert.ok(homeDual.response.startsWith("Not connected yet."));
    assert.match(homeDual.response, /front door/i);
    assert.match(homeDual.response, /living room light/i);

    const welcomeHome = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Vision, welcome home" }),
    }).then((r) => r.json());
    assert.ok(welcomeHome.response.startsWith("Not connected yet."));
    assert.match(welcomeHome.response, /Welcome home/i);

    // Rule #7: Vague custom 3D prompt asks 1 clarifying question (object + WxDxH)
    const vagueCad = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Build a custom gadget in 3D" }),
    }).then((r) => r.json());
    assert.match(vagueCad.response, /What exact object|width x depth x height/i);

    // Valid oversized 3D CAD returns printer_bed_split & <= 4 steps
    const oversizedCad = generate3dScript(new FileManager(ws), {
      shape: "chair",
      prompt: "Build a 3D chair 45cm wide, 45cm deep, 80cm high",
      width: 45,
      depth: 45,
      height: 80,
      unit: "cm",
    }) as {
      printer_bed_split: { fits_single_bed: boolean; total_printable_parts: number };
      build_steps: string[];
    };
    assert.equal(oversizedCad.printer_bed_split.fits_single_bed, false);
    assert.ok(oversizedCad.printer_bed_split.total_printable_parts > 1);
    assert.ok(oversizedCad.build_steps.length <= 4);

    // Voice correction endpoint rejects writes under memory gate
    const corrRes = await fetch(`${baseUrl}/api/voice/correction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ spoken: "blok", corrected: "block" }),
    }).then((r) => r.json());
    assert.equal(corrRes.status, "rejected");
    assert.equal(corrRes.stored, false);

    const corrChat = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What did I set in memory?" }),
    }).then((r) => r.json());
    assert.ok(corrChat.response.length > 0);

    // Rule #3: Unsure triggers "I need to check." + search
    const unsureTurn = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "What is the exact price of cement in Bayelsa today?" }),
    }).then((r) => r.json());
    assert.match(unsureTurn.response, /2026|I need to check\.|Search/i);

    // Wearable Health trend only, no diagnosis + see doctor
    const healthRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Check my heart rate and sleep trend on my watch" }),
    }).then((r) => r.json());
    assert.match(healthRes.response, /Trend only, no diagnosis/i);
    assert.match(healthRes.response, /see doctor/i);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("VISION v7 MyApps (Own Apps Only, blocks Siri/Gemini/Alexa), Hub, and Wearable endpoints", async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vision-myapps-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-myapps-state-"));
  let server: http.Server | undefined;
  try {
    const { app } = createMindscapeApp({
      workspaceDir: ws,
      stateDir,
      seedWorkspace: false,
      modelProvider: "mock",
    });
    const bound = await listenServer(app);
    server = bound.server;
    const baseUrl = bound.baseUrl;

    for (const forbidden of ["Siri", "Google Gemini", "Amazon Alexa"]) {
      const blockedRes = await fetch(`${baseUrl}/api/myapps/add`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: forbidden }),
      });
      assert.equal(blockedRes.status, 400);
      const body = await blockedRes.json();
      assert.equal(body.status, "blocked");
    }

    const added = await fetch(`${baseUrl}/api/myapps/add`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "My Workshop CAD", url: "app://workshop-cad" }),
    }).then((r) => r.json());
    assert.equal(added.status, "success");
    assert.ok(added.app && added.app.app_id);

    const listed = await fetch(`${baseUrl}/api/myapps`).then((r) => r.json());
    assert.equal(listed.my_apps.length, 1);

    const removed = await fetch(`${baseUrl}/api/myapps/${encodeURIComponent(added.app.app_id)}`, {
      method: "DELETE",
    }).then((r) => r.json());
    assert.equal(removed.access_revoked, true);

    const listedAfter = await fetch(`${baseUrl}/api/myapps`).then((r) => r.json());
    assert.equal(listedAfter.my_apps.length, 0);

    // Hub + Wearable initial state = Not connected yet.
    const hub0 = await fetch(`${baseUrl}/api/hub/status`).then((r) => r.json());
    assert.equal(hub0.hub.connected, false);
    assert.equal(hub0.hub.status_label, "Not connected yet.");

    const hub1 = await fetch(`${baseUrl}/api/hub/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connected: true, host: "pi5-home.local" }),
    }).then((r) => r.json());
    assert.equal(hub1.hub.connected, true);

    const wear1 = await fetch(`${baseUrl}/api/wearable/status`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ connected: true, mode: "lte_wifi_standalone", devices: ["Earbuds", "Watch"] }),
    }).then((r) => r.json());
    assert.equal(wear1.wearable.connected, true);
    assert.equal(wear1.wearable.standalone, true);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("Holographic Compiler: 5 hologramModes, Otuoke Bayelsa default anchor, PEPPERS_GHOST_4WAY, strict JSON unwrap, and filler strip", async () => {
  // 1. Character lock filler stripping
  const sanitized = sanitizeModelResponseText(
    "Certainly! As an AI, Switching to ULTRON.\nStructural load check complete."
  );
  assert.doesNotMatch(sanitized, /\bCertainly!|\bAs an AI|\bSwitching to ULTRON/i);
  assert.match(sanitized, /Structural load check complete/i);

  // 2. EARTH_GLOBE resolves neutral Global Orbit when no city/GPS/home_city is set (no hardcoded Otuoke)
  const earthLocal = compileHologramContract({
    userMessage: "Check local weather forecast",
    spokenResponse: "Telemetry scan active.",
    agentId: "edith",
  });
  assert.equal(earthLocal.hologramMode, "EARTH_GLOBE");
  assert.ok(earthLocal.hologramPayload.earthTarget);
  assert.equal(earthLocal.hologramPayload.earthTarget!.lat, 0);
  assert.equal(earthLocal.hologramPayload.earthTarget!.lon, 0);
  assert.ok(
    earthLocal.hologramPayload.earthTarget!.zoomAltitude >= 1.15 &&
      earthLocal.hologramPayload.earthTarget!.zoomAltitude <= 3.5
  );

  // And resolves strictly from active user's home_city (e.g. Yenagoa 4.9267, 6.2676)
  const earthHomeCity = compileHologramContract({
    userMessage: "Check local weather forecast",
    spokenResponse: "Telemetry scan active.",
    agentId: "edith",
    userHomeCity: "Yenagoa, Nigeria",
  });
  assert.equal(earthHomeCity.hologramPayload.earthTarget!.lat, 4.9267);
  assert.equal(earthHomeCity.hologramPayload.earthTarget!.lon, 6.2676);

  // 3. IMAGE_TO_3D_MESH & autonomous B.A.R.F. routing
  assert.equal(resolveMindscapeRoute("2D-to-3D reconstruction of this photo", true).primary, "barf");
  const meshContract = compileHologramContract({
    userMessage: "Run 2D-to-3D relief reconstruction",
    spokenResponse: "Mesh extruded.",
    agentId: "barf",
    hasImages: true,
  });
  assert.equal(meshContract.hologramMode, "IMAGE_TO_3D_MESH");
  assert.ok(meshContract.hologramPayload.image2DExtrusion);
  assert.equal(meshContract.hologramPayload.image2DExtrusion!.wireframeOverlay, true);
  assert.ok(
    meshContract.hologramPayload.image2DExtrusion!.extrusionDepth >= 0.8 &&
      meshContract.hologramPayload.image2DExtrusion!.extrusionDepth <= 1.8
  );

  // 4. PROCEDURAL_3D_CAD (3-12 primitives)
  const cadContract = compileHologramContract({
    userMessage: "Design an arc reactor core in 3D",
    spokenResponse: "Primitives compiled.",
    agentId: "griot",
  });
  assert.equal(cadContract.hologramMode, "PROCEDURAL_3D_CAD");
  const prims = cadContract.hologramPayload.proceduralPrimitives || [];
  assert.ok(prims.length >= 3 && prims.length <= 12);

  // 5. TELEMETRY_TOPOLOGY & requiresUserConfirmation
  const topoContract = compileHologramContract({
    userMessage: "Lock my front door on Zigbee smart home hub",
    spokenResponse: "Confirmation required.",
    agentId: "wizey",
    hubConnected: true,
  });
  assert.equal(topoContract.hologramMode, "TELEMETRY_TOPOLOGY");
  assert.ok((topoContract.hologramPayload.telemetryGraph?.nodes.length || 0) >= 4);
  assert.equal(topoContract.hardwareOrAppAction.requiresUserConfirmation, true);

  // 6. Strict JSON unwrap from model output
  const wrapped = tryParseStrictJsonContract(
    JSON.stringify({
      selectedAI: "E.D.I.T.H.",
      hologramMode: "EARTH_GLOBE",
      projectionStyle: "PEPPERS_GHOST_4WAY",
      hologramPayload: {
        earthTarget: {
          locationName: "Tokyo, Japan",
          lat: 35.6762,
          lon: 139.6503,
          zoomAltitude: 1.5,
          markers: [{ label: "Tokyo", lat: 35.6762, lon: 139.6503 }],
        },
      },
      spokenResponse: "Orbital optics locked on Tokyo.",
    }),
    { userMessage: "Show Tokyo on Earth globe", agentId: "edith" }
  );
  assert.equal(wrapped.parsed, true);
  assert.equal(wrapped.spokenText, "Orbital optics locked on Tokyo.");
  assert.equal(wrapped.contract.projectionStyle, "PEPPERS_GHOST_4WAY");
  assert.equal(wrapped.contract.hologramPayload.earthTarget?.lat, 35.6762);

  // 7. HTTP /api/chat returns full Strict JSON Output Contract alongside backward-compatible response
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), "vision-holo-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-holo-state-"));
  let server: http.Server | undefined;
  try {
    const { app } = createMindscapeApp({
      workspaceDir: ws,
      stateDir,
      seedWorkspace: false,
      modelProvider: "mock",
    });
    const bound = await listenServer(app);
    server = bound.server;
    const baseUrl = bound.baseUrl;

    const ghostChat = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "Build a 3D drone in Three.js",
        projection_style: "PEPPERS_GHOST_4WAY",
      }),
    }).then((r) => r.json());

    assert.equal(typeof ghostChat.response, "string");
    assert.equal(ghostChat.hologramMode, "PROCEDURAL_3D_CAD");
    assert.equal(ghostChat.projectionStyle, "PEPPERS_GHOST_4WAY");
    assert.ok(Array.isArray(ghostChat.hologramPayload?.proceduralPrimitives));
    assert.ok(ghostChat.hologramPayload.proceduralPrimitives.length >= 3);
    assert.ok(ghostChat.selectedAI);
    assert.ok(ghostChat.activeEngine);
    assert.match(ghostChat.hudAccentColor, /^#[0-9a-f]{3,8}$/i);
  } finally {
    if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

