import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";

import {
  executeParallelSubAgents,
  planParallelSecondaryTools,
  resolveMindscapeRoute,
  resolveSpecialistOverlay,
} from "../src/agent.js";
import { compileHologramContract } from "../src/hologramCompiler.js";
import {
  getMindscapeAgentMeta,
  TADASHI_FALLBACK_PERSONA,
  VISION_24_FACES,
} from "../src/mindscape.js";
import type { ToolRegistry } from "../src/tools.js";

test("Slot #24 is locked to T.A.D.A.S.H.I. with zero reserved placeholders", () => {
  assert.equal(VISION_24_FACES.length, 24);
  const slot24 = VISION_24_FACES[23];
  assert.equal(slot24.id, "tadashi");
  assert.equal(slot24.label, "T.A.D.A.S.H.I.");
  assert.equal(slot24.codename, "T.A.D.A.S.H.I.");
  assert.equal(slot24.reserved, undefined);
  assert.equal(VISION_24_FACES.some((f) => Boolean(f.reserved) || f.id === "reserved"), false);

  assert.equal(TADASHI_FALLBACK_PERSONA.id, "tadashi");
  assert.match(TADASHI_FALLBACK_PERSONA.role, /biometrics/i);
  assert.match(TADASHI_FALLBACK_PERSONA.role, /ergonomics/i);
  assert.match(TADASHI_FALLBACK_PERSONA.role, /wellness/i);
  assert.equal(getMindscapeAgentMeta("tadashi").codename, "T.A.D.A.S.H.I.");
  assert.equal(getMindscapeAgentMeta("reserved").codename, "T.A.D.A.S.H.I.");

  const ergonomicsOverlay = resolveSpecialistOverlay(
    "Check my workstation ergonomics and posture check after a long shift",
    "jarvis"
  );
  assert.equal(ergonomicsOverlay?.codename, "T.A.D.A.S.H.I.");

  const spo2Overlay = resolveSpecialistOverlay(
    "Run wearable biometrics and fatigue diagnostics for my SpO2 trend",
    "vision"
  );
  assert.equal(spo2Overlay?.codename, "T.A.D.A.S.H.I.");

  const explicitOverride = resolveSpecialistOverlay("@jarvis check heart rate telemetry", "jarvis");
  assert.equal(explicitOverride, null);
});

test("Camera and screen-share multimodal routing dispatches B.A.R.F./G.R.I.O.T. or E.D.I.T.H./J.O.C.A.S.T.A.", () => {
  // 2D-to-3D object reconstruction -> B.A.R.F. + IMAGE_TO_3D_MESH
  const barfRoute = resolveMindscapeRoute(
    "Turn this into a 3D object reconstruction from camera frame",
    true,
    "auto",
    undefined,
    undefined,
    "camera_frame (1024px JPEG)"
  );
  assert.equal(barfRoute.primary, "barf");
  assert.deepEqual(barfRoute.pipeline, ["barf"]);

  const barfGriotRoute = resolveMindscapeRoute(
    "Reconstruct this object into a 3D CAD STL for my printer bed",
    true,
    "auto",
    undefined,
    undefined,
    "camera_frame (1024px JPEG)"
  );
  assert.equal(barfGriotRoute.primary, "barf");
  assert.deepEqual(barfGriotRoute.pipeline, ["barf", "griot"]);

  const meshContract = compileHologramContract({
    userMessage: "Reconstruct this camera frame into 3D",
    spokenResponse: "Depth relief compiled.",
    agentId: "barf",
    hasImages: true,
    imageLabel: "camera_frame (1024px JPEG)",
  });
  assert.equal(meshContract.hologramMode, "IMAGE_TO_3D_MESH");

  // Circuit / code visual inspection -> E.D.I.T.H.
  const circuitRoute = resolveMindscapeRoute(
    "Inspect this PCB wiring and ESP32 pinout for issues",
    true,
    "auto",
    undefined,
    undefined,
    "camera_frame (1024px JPEG)"
  );
  assert.equal(circuitRoute.primary, "edith");
  assert.deepEqual(circuitRoute.pipeline, ["edith"]);

  // Screen-share tagged capture -> E.D.I.T.H.
  const screenRoute = resolveMindscapeRoute(
    "Analyze this frame",
    true,
    "auto",
    undefined,
    undefined,
    "screen_share (1024px JPEG)"
  );
  assert.equal(screenRoute.primary, "edith");
  assert.deepEqual(screenRoute.pipeline, ["edith"]);

  // Visual circuit + safety audit -> E.D.I.T.H. -> J.O.C.A.S.T.A.
  const safetyCircuitRoute = resolveMindscapeRoute(
    "Inspect this circuit board wiring and run a safety audit",
    true,
    "auto",
    undefined,
    undefined,
    "camera_frame (1024px JPEG)"
  );
  assert.equal(safetyCircuitRoute.primary, "edith");
  assert.deepEqual(safetyCircuitRoute.pipeline, ["edith", "jocasta"]);

  // Ensure existing generic screen check stays backwards-compatible
  const genericScreen = resolveMindscapeRoute("What is on my screen?", true);
  assert.equal(genericScreen.primary, "u");
  assert.deepEqual(genericScreen.pipeline, ["u", "karen"]);

  // Ensure HUD tags camera_frame and screen_share cleanly
  const hudHtml = fs.readFileSync(path.join(process.cwd(), "public", "index.html"), "utf-8");
  assert.match(hudHtml, /activeMediaSource = 'camera_frame'/);
  assert.match(hudHtml, /activeMediaSource = 'screen_share'/);
  assert.match(hudHtml, /sourceTag = activeMediaSource === 'screen_share' \? 'screen_share' : 'camera_frame'/);
});

test("Parallel sub-agent co-execution plans up to 2 read-only tools and merges concise summary", async () => {
  // Single-intent prompt should NOT trigger extra parallel tool overhead
  assert.deepEqual(planParallelSecondaryTools("Check my tasks", "evie", []), []);

  // Multi-part prompt should cap at 2 distinct secondary read-only tools excluding primary
  const plans = planParallelSecondaryTools(
    "Check my fleet hub devices online and run a secret scan, plus show my backup snapshots and tasks",
    "jarvis",
    ["list_tasks"]
  );
  assert.equal(plans.length, 2);
  assert.ok(!plans.some((p) => p.tool === "list_tasks"));
  assert.ok(!plans.some((p) => p.aiName === "J.A.R.V.I.S."));

  const started: string[] = [];
  const fakeRegistry = {
    async execute(name: string) {
      started.push(name);
      await new Promise((r) => setTimeout(r, 15));
      if (name === "mainframe_fleet_status") {
        return { online_count: 3 };
      }
      if (name === "scan_secrets") {
        return { findings: [] };
      }
      if (name === "tempad_timeline_status") {
        return { snapshot_count: 4 };
      }
      return { status: "ok" };
    },
  } as unknown as ToolRegistry;

  const outcome = await executeParallelSubAgents(plans, fakeRegistry);
  assert.equal(started.length, 2);
  assert.equal(outcome.subAgents.length, 2);
  assert.equal(outcome.executions.length, 2);
  assert.ok(outcome.subAgents.every((s) => s.status === "DONE"));
  assert.match(outcome.summaryLine, /^Parallel check — /);
  assert.match(outcome.summaryLine, /M\.A\.I\.N\.F\.R\.A\.M\.E\.:/);
  assert.match(outcome.summaryLine, /3 device\(s\) online/);
});
