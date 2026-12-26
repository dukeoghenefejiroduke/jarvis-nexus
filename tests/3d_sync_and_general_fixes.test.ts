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

interface ChatJson {
  response: string;
  hologramMode?: string;
  hologramPayload?: {
    proceduralPrimitives?: Array<{ id?: string; label?: string; kind?: string; radius?: number }>;
  };
  tool_activity?: Array<{
    tool: string;
    result?: Record<string, unknown>;
  }>;
}

test("3D synchronization & accuracy: human, coffee mug, solar panel, car, vague gizmo, and guest mode", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-3d-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-3d-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl } = await listen(ctx);

  const ask = async (message: string, guestMode = false): Promise<ChatJson> => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, guest_mode: guestMode }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as ChatJson;
  };

  try {
    // 1. "Create a 3d of a human": builds immediately, anatomical parts (no visor), synchronized top HUD primitives
    const human = await ask("Create a 3d of a human", false);
    assert.doesNotMatch(human.response, /one quick detail before/i);
    assert.match(human.response, /\*\*human\*\*/i);
    assert.doesNotMatch(human.response, /visor/i);
    assert.equal(human.hologramMode, "PROCEDURAL_3D_CAD");
    const humanCad = human.tool_activity?.find((t) => t.tool === "generate_3d_script")?.result as
      | {
          object_type?: string;
          parts_summary?: string[];
          preview_primitives?: Array<{ id?: string; label?: string }>;
          printer_bed_split?: { fits_single_bed?: boolean; total_printable_parts?: number };
          usage_example?: string;
          code?: string;
        }
      | undefined;
    assert.equal(humanCad?.object_type, "human");
    assert.ok((humanCad?.parts_summary || []).some((p) => /torso|pelvis|arm|leg/i.test(p)));
    assert.ok(!(humanCad?.parts_summary || []).some((p) => /visor/i.test(p)));
    assert.ok((humanCad?.code || humanCad?.usage_example || "").includes("head"), "human script should build head/torso anatomy");
    assert.equal(humanCad?.printer_bed_split?.fits_single_bed, true);
    assert.equal(humanCad?.printer_bed_split?.total_printable_parts, 1);

    const hudPrims = human.hologramPayload?.proceduralPrimitives || [];
    const cardPrims = humanCad?.preview_primitives || [];
    assert.ok(hudPrims.length >= 10, `expected anatomical HUD primitives, got ${hudPrims.length}`);
    assert.equal(hudPrims.length, cardPrims.length, "Top HUD primitives and inline card primitives must match 1:1");
    assert.ok(hudPrims.some((p) => /chest|torso/i.test(String(p.label || p.id || ""))));
    assert.ok(!hudPrims.some((p) => /base_platen|visor/i.test(String(p.label || p.id || ""))));

    // 2. Concrete custom objects (coffee mug & solar panel) render directly instead of asking vague clarification
    const mug = await ask("Create a 3D coffee mug", false);
    assert.doesNotMatch(mug.response, /one quick detail before/i);
    assert.equal(mug.hologramMode, "PROCEDURAL_3D_CAD");
    const mugPrims = mug.hologramPayload?.proceduralPrimitives || [];
    assert.ok(mugPrims.some((p) => /mug|handle|cup/i.test(String(p.label || p.id || ""))));

    const solar = await ask("Make a 3d solar panel", false);
    assert.doesNotMatch(solar.response, /one quick detail before/i);
    assert.equal(solar.hologramMode, "PROCEDURAL_3D_CAD");
    const solarPrims = solar.hologramPayload?.proceduralPrimitives || [];
    assert.ok(solarPrims.length >= 6, `expected solar panel primitives, got ${solarPrims.length}`);
    assert.ok(solarPrims.some((p) => /pv|solar|panel|photovoltaic/i.test(String(p.label || p.id || ""))));

    // 3. "Create a 3D car": car body + wheels (NOT rover lidar_head) & synchronized
    const car = await ask("Create a 3D car", false);
    assert.equal(car.hologramMode, "PROCEDURAL_3D_CAD");
    const carPrims = car.hologramPayload?.proceduralPrimitives || [];
    assert.ok(carPrims.some((p) => /wheel/i.test(String(p.label || p.id || ""))));
    assert.ok(!carPrims.some((p) => /lidar_head|sensor_mast/i.test(String(p.label || p.id || ""))));

    // 4. Vague placeholder "design a 3D gizmo" asks clarification AND does NOT switch hologramMode to PROCEDURAL_3D_CAD
    const gizmo = await ask("design a 3D gizmo", false);
    assert.match(gizmo.response, /one quick detail/i);
    assert.notEqual(gizmo.hologramMode, "PROCEDURAL_3D_CAD");

    // Clear pending clarif topic so it doesn't leak
    await ask("clear topic", false);

    // 5. Guest Mode 3D request returns honest restriction (no "undefined", no PROCEDURAL_3D_CAD)
    const guestHuman = await ask("Create a 3d of a human", true);
    assert.match(guestHuman.response, /guest mode|unlock full/i);
    assert.doesNotMatch(guestHuman.response, /undefined/i);
    assert.notEqual(guestHuman.hologramMode, "PROCEDURAL_3D_CAD");
  } finally {
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("General fixes: time+weather split (no Ilorin hardcode), task complete/delete, file delete/summarize, note delete", async () => {
  const wsDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-gen-ws-"));
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-gen-st-"));
  const ctx = createMindscapeApp({ workspaceDir: wsDir, stateDir, modelProvider: "mock", enableCron: false });
  const { server, baseUrl } = await listen(ctx);

  const ask = async (message: string, guestMode = false): Promise<ChatJson> => {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message, guest_mode: guestMode }),
    });
    assert.equal(res.status, 200);
    return (await res.json()) as ChatJson;
  };

  try {
    // 1. Time + weather without city: must return time AND ask for location (never silently inject Ilorin)
    const timeWeather = await ask("what is the time and weather right now?", false);
    assert.match(timeWeather.response, /which city or location/i);
    assert.ok(timeWeather.tool_activity?.some((t) => t.tool === "get_time_context"));
    assert.doesNotMatch(timeWeather.response, /\bIlorin\b/);

    // 2. Task create -> complete by title -> missing complete/delete -> delete by title
    const created = await ask("create task Buy solar cables", false);
    assert.match(created.response, /Buy solar cables/i);

    const completed = await ask("complete task Buy solar cables", false);
    assert.match(completed.response, /completed/i);

    const missingTask = await ask("delete task Nonexistent XYZ", false);
    assert.match(missingTask.response, /no task matching|not found/i);

    const deletedTask = await ask("delete task Buy solar cables", false);
    assert.match(deletedTask.response, /deleted task/i);

    // 3. File summarize + delete (existing and missing, plus guest mode blocked)
    fs.writeFileSync(path.join(wsDir, "notes_demo.txt"), "Line 1: Inverter check passed\nLine 2: Battery at 94%\n");
    const sumOk = await ask("summarize notes_demo.txt", false);
    assert.match(sumOk.response, /Inverter check passed/i);

    const sumMissing = await ask("summarize missing_report.txt", false);
    assert.match(sumMissing.response, /not found|could not summarize/i);

    const delFileMissing = await ask("delete file missing_report.txt", false);
    assert.match(delFileMissing.response, /not found/i);

    const delFileGuest = await ask("delete file notes_demo.txt", true);
    assert.match(delFileGuest.response, /guest mode|unlock/i);
    assert.equal(fs.existsSync(path.join(wsDir, "notes_demo.txt")), true);

    const delFileOk = await ask("delete file notes_demo.txt", false);
    assert.match(delFileOk.response, /deleted workspace file/i);
    assert.equal(fs.existsSync(path.join(wsDir, "notes_demo.txt")), false);

    // 4. Note deletion by name (real store + honest not-found)
    ctx.mindscape.memoryStore.saveMemory("solar_plan", "Use 24V LiFePO4 pack", "note");
    const delNoteMissing = await ask("delete my note called unknown_memo", false);
    assert.match(delNoteMissing.response, /no saved note matching/i);

    const delNoteOk = await ask("delete my note called solar plan", false);
    assert.match(delNoteOk.response, /deleted note/i);
    assert.equal(ctx.mindscape.memoryStore.getMemory("solar_plan"), null);
  } finally {
    ctx.hardwareBridge.stop();
    server.closeAllConnections?.();
    await new Promise<void>((r) => server.close(() => r()));
    ctx.coreMemory.close();
    fs.rmSync(wsDir, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
