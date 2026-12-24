import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import { validateCanonicalFact, validateFinalResponse } from "../src/invariants.js";
import { MemoryStore } from "../src/stores.js";
import {
  buildEmergencyStateReply,
  createEmergencySessionState,
  updateEmergencyState,
} from "../src/voiceEmergencyEngine.js";

function withTempWorkspace<T>(
  fn: (dirs: { workspaceDir: string; stateDir: string; dbPath: string }) => Promise<T> | T
): Promise<T> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "vision-focus4-"));
  const workspaceDir = path.join(root, "workspace");
  const stateDir = path.join(root, "state");
  const dbPath = path.join(stateDir, "core.db");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  return Promise.resolve(fn({ workspaceDir, stateDir, dbPath })).finally(() => {
    try {
      fs.rmSync(root, { recursive: true, force: true });
    } catch {
      // ignore cleanup race
    }
  });
}

async function startEphemeralServer(
  opts?: Parameters<typeof createMindscapeApp>[0]
): Promise<{
  ctx: ReturnType<typeof createMindscapeApp>;
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const ctx = createMindscapeApp({
    seedWorkspace: false,
    modelProvider: "mock",
    enableCron: false,
    ...opts,
  });
  const server = http.createServer(ctx.app);
  const detachWs = ctx.attachWebSocketBridge(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    ctx,
    baseUrl: `http://127.0.0.1:${port}`,
    close: async () => {
      detachWs();
      ctx.systemWatchdog.stop();
      ctx.hardwareBridge.stop();
      ctx.wsHub.closeAll();
      ctx.coreMemory.close();
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

async function postChat(baseUrl: string, message: string, face?: string) {
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      message,
      ...(face ? { activeAgent: face } : {}),
    }),
  });
  assert.equal(res.status, 200, `POST /api/chat failed for "${message}"`);
  const data = (await res.json()) as {
    response: string;
    displayText?: string;
    active_agent?: string;
    tool_activity?: Array<{ tool: string; result?: Record<string, unknown> }>;
  };
  return {
    response: data.response,
    displayText: data.displayText,
    activeAgent: data.active_agent,
    tools_used: (data.tool_activity || []).map((t) => t.tool),
    tool_executions: data.tool_activity || [],
  };
}

// =========================================================================
// 1. MEMORY UPDATE — stale alias cleanup, conflict newest-wins, restart, polluted fuzz
// =========================================================================
test("Focus 1: MemoryStore updateMemory & deleteMemory remove ALL stale aliases across reload", async () => {
  await withTempWorkspace(async ({ stateDir }) => {
    const file = path.join(stateDir, "memories.json");
    // Seed a polluted store directly on disk with multiple aliases for favorite_food and home_city
    const seeded = [
      { key: "fav_food", value: "rice", category: "profile", updated_at: "2026-01-01 00:00:00" },
      { key: "operator_favorite_food", value: "beans", category: "profile", updated_at: "2026-01-01 01:00:00" },
      { key: "favorite_food", value: "yam", category: "profile", updated_at: "2026-01-01 02:00:00" },
      { key: "city", value: "Lagos", category: "profile", updated_at: "2026-01-01 00:00:00" },
      { key: "home_city", value: "Abuja", category: "profile", updated_at: "2026-01-01 01:00:00" },
      // Operational key must stay separate
      { key: "ops_pending_3d_prompt", value: "make something cool", category: "operational", updated_at: "2026-01-01 02:00:00" },
    ];
    fs.writeFileSync(file, JSON.stringify(seeded, null, 2));

    const store = new MemoryStore(file);
    assert.equal(store.updateMemory("favorite_food", "swallow", "profile"), true);

    const afterUpdateFood = store
      .listMemories()
      .filter((m) => ["fav_food", "operator_favorite_food", "favorite_food"].includes(m.key));
    assert.equal(afterUpdateFood.length, 1, `Expected 1 favorite_food record, got ${JSON.stringify(afterUpdateFood)}`);
    assert.equal(afterUpdateFood[0].value, "swallow");

    // Operational key was untouched
    assert.equal(store.getMemory("ops_pending_3d_prompt")?.value, "make something cool");

    // Reload from disk and verify persistence
    const reloaded = new MemoryStore(file);
    const reloadedFood = reloaded
      .listMemories()
      .filter((m) => ["fav_food", "operator_favorite_food", "favorite_food"].includes(m.key));
    assert.equal(reloadedFood.length, 1);
    assert.equal(reloadedFood[0].value, "swallow");

    // Delete via canonical key removes ALL aliases sharing canonical key
    assert.equal(reloaded.deleteMemory("home_city"), true);
    const remainingCity = reloaded
      .listMemories()
      .filter((m) => ["city", "home_city", "operator_home_city"].includes(m.key));
    assert.equal(remainingCity.length, 0, `Expected 0 city records after delete, got ${JSON.stringify(remainingCity)}`);

    // Fuzz polluted/truncated/encoded/suggestion values rejected on update
    const badValues = [
      "You should drink more water",
      "Build an offline drone...",
      "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sigValueXYZ",
      "a1b2c3d4e5f60718293a4b5c6d7e8f90",
    ];
    for (const bad of badValues) {
      assert.equal(validateCanonicalFact("favorite_food", bad).ok, false);
      assert.equal(reloaded.updateMemory("favorite_food", bad), false);
    }
    assert.equal(reloaded.getMemory("favorite_food")?.value, "swallow");
  });
});

test("Focus 1 (Live HTTP): single-fact conflict overwrites newest cleanly without 'remember' prefix", async () => {
  await withTempWorkspace(async ({ workspaceDir, stateDir, dbPath }) => {
    const app = await startEphemeralServer({ workspaceDir, stateDir, dbPath });
    try {
      await postChat(app.baseUrl, "my favorite food is jollof rice");
      const first = app.ctx.memoryStore.getMemory("favorite_food");
      assert.equal(first?.value.toLowerCase(), "jollof rice");

      // Explicit conflict update without saying "remember"
      const secondReply = await postChat(app.baseUrl, "my favorite food is swallow");
      const second = app.ctx.memoryStore.getMemory("favorite_food");
      assert.equal(second?.value.toLowerCase(), "swallow");
      assert.ok(
        !/jollof/i.test(secondReply.response) || /updated|swallow|replaced|overwrote/i.test(secondReply.response),
        `Conflict update reply should confirm new value: ${secondReply.response}`
      );

      // No duplicate stale favorite_food aliases
      const allFoodEntries = app.ctx.memoryStore
        .listMemories()
        .filter((m) => /food/i.test(m.key));
      assert.equal(allFoodEntries.length, 1, `Expected single food entry, got ${JSON.stringify(allFoodEntries)}`);

      // Deterministic recall returns only the clean newest value
      const recall = await postChat(app.baseUrl, "what is my favorite food?");
      assert.match(recall.response, /swallow/i);
      assert.doesNotMatch(recall.response, /jollof/i);
    } finally {
      await app.close();
    }
  });
});

// =========================================================================
// 2. CREATIVE 3D VIEWER — clarification inheritance, no unrequested script dump, DOM/scene checks
// =========================================================================
test("Focus 2 (Live HTTP): 3D clarification inherits pending prompt and avoids unrequested code dump", async () => {
  await withTempWorkspace(async ({ workspaceDir, stateDir, dbPath }) => {
    const app = await startEphemeralServer({ workspaceDir, stateDir, dbPath });
    try {
      // Underspecified 3D request -> asks 1-line clarification & stores operational key (NOT in human profile)
      const q1 = await postChat(app.baseUrl, "design a 3D gizmo");
      assert.match(q1.response, /detail|size|material|object/i);
      const pending = app.ctx.memoryStore.getMemory("ops_pending_3d_prompt");
      assert.ok(pending && /gizmo/i.test(pending.value), "Expected ops_pending_3d_prompt to be saved");
      assert.equal(pending.category, "operational");

      // Follow-up reply with dimensions + material inherits pending prompt & clears ops_pending_3d_prompt
      const q2 = await postChat(app.baseUrl, "40cm x 30cm x 25cm matte steel");
      assert.equal(app.ctx.memoryStore.getMemory("ops_pending_3d_prompt"), null);
      assert.ok(
        (q2.tools_used || []).includes("generate_3d_script"),
        `Expected generate_3d_script tool on follow-up, got ${JSON.stringify(q2.tools_used)}`
      );
      const q2Text = q2.displayText ?? q2.response;
      assert.doesNotMatch(
        q2Text,
        /```(?:js|python|javascript)/i,
        "Unrequested script dump must NOT appear in chat reply"
      );

      // Explicit script/code request DOES include the fenced usage snippet
      const q3 = await postChat(app.baseUrl, "build a 3D bracket 10cm x 5cm and show me the code");
      assert.ok((q3.tools_used || []).includes("generate_3d_script"));
      assert.match(
        q3.displayText ?? q3.response,
        /```(?:js|python|javascript)/i,
        "Explicit code request should include fenced usage snippet"
      );
    } finally {
      await app.close();
    }
  });
});

test("Focus 2 (DOM/Canvas/Scene): public/index.html 3D preview configures PBR lighting, shadows, pan, rotate, zoom", () => {
  const html = fs.readFileSync(path.join(process.cwd(), "public/index.html"), "utf8");

  // Renderer color space, tone mapping & soft shadows
  assert.match(html, /outputColorSpace\s*=\s*THREE\.SRGBColorSpace/);
  assert.match(html, /toneMapping\s*=\s*THREE\.ACESFilmicToneMapping/);
  assert.match(html, /shadowMap\.enabled\s*=\s*true/);
  assert.match(html, /shadowMap\.type\s*=\s*THREE\.PCFSoftShadowMap/);

  // 3-point lighting rig + grounded shadow plane
  assert.match(html, /new THREE\.HemisphereLight\(/);
  assert.match(html, /new THREE\.DirectionalLight\(0xfff1dc/);
  assert.match(html, /keyLight\.castShadow\s*=\s*true/);
  assert.match(html, /new THREE\.DirectionalLight\(0x38bdf8/);
  assert.match(html, /new THREE\.ShadowMaterial\(/);

  // PBR lit solid default (wireframe toggleable, NOT forced active)
  assert.match(html, /new THREE\.MeshStandardMaterial\(/);
  assert.match(html, /let isWireframe = false;/);
  assert.doesNotMatch(
    html,
    /class="three-btn active"[^>]*data-three-act="wireframe"/,
    "No 3D preview card should default the Wireframe button to active"
  );

  // Full rotate + zoom + pan controls & clean disposal
  assert.match(html, /let isPanning = false;/);
  assert.match(html, /onContextMenu/);
  assert.match(html, /panX\s*-=\s*dx\s*\*\s*panScale/);
  assert.match(html, /group\.rotation\.y\s*\+=\s*dx\s*\*\s*0\.01/);
  assert.match(html, /zoomFactor\s*=\s*Math\.min/);
  assert.match(html, /groundGeo\.dispose\(\)/);
});

// =========================================================================
// 3. EMERGENCY SAFETY — conditional helpers, no invented weapon, parallel steps
// =========================================================================
test("Focus 3: emergency triage states conditional helpers only and never invents weapons", () => {
  const s1 = createEmergencySessionState();
  const u1 = updateEmergencyState(s1, "someone broke into my compound and is banging on the door!");
  const r1 = buildEmergencyStateReply(u1);
  assert.match(r1, /112/);
  assert.match(r1, /safe locked room/i);
  assert.doesNotMatch(
    r1,
    /\b(?:knife|gun|cutlass|machete|weapon|blade)\b/i,
    "Must not invent a weapon when user did not state one"
  );

  const s2 = createEmergencySessionState();
  const u2 = updateEmergencyState(s2, "my friend cannot move her leg after chemical spill, ambulance is delayed");
  const r2 = buildEmergencyStateReply(u2);
  assert.match(r2, /keke|taxi|neighbor/i);
  assert.match(r2, /if trusted helpers are nearby/i);
  assert.doesNotMatch(r2, /carry her with 2 neighbors/i);

  // Explicit weapon stated IS acknowledged factually
  const s3 = createEmergencySessionState();
  const u3 = updateEmergencyState(s3, "a man is outside with a knife trying to force the door");
  const r3 = buildEmergencyStateReply(u3);
  assert.match(r3, /weapon|112/i);
  assert.match(r3, /safe locked room/i);

  // Privacy respect stays conditional on available helper
  const s4 = createEmergencySessionState();
  const u4 = updateEmergencyState(s4, "my sister spilled bleach on her private area and is crying");
  const r4 = buildEmergencyStateReply(u4);
  assert.match(r4, /if available/i);
  assert.match(r4, /112/);
});

// =========================================================================
// 4. TOOL ROUTING & FINAL VALIDATOR FUZZ — debug strip, dedupe, unrequested links, weapons, idioms
// =========================================================================
test("Focus 4: validateFinalResponse enforces debug, dedupe, external link, and weapon invariants", () => {
  // Strips internal debug metadata & deduplicates identical bullets
  const messy = [
    "Here is your status:",
    "- Check batteries",
    "- Check batteries",
    "Active face: V.I.S.I.O.N. | Tier: T2 | Latency: 42ms",
    "- Test backup link",
    "",
    "",
    "",
    "Done.",
  ].join("\n");
  const clean = validateFinalResponse(messy, { userMessage: "status check" });
  assert.equal((clean.match(/Check batteries/g) || []).length, 1);
  assert.doesNotMatch(clean, /Latency:\s*42ms/i);
  assert.doesNotMatch(clean, /\n{3,}/);

  // Strips unrequested external links on unavailable-capability responses
  const unavail = "Video generation is unavailable in this runtime. Try https://example-video-tool.com instead.";
  const stripped = validateFinalResponse(unavail, { userMessage: "make a video of sunrise" });
  assert.doesNotMatch(stripped, /https?:\/\//i);

  // Preserves links when user explicitly asked for a link
  const kept = validateFinalResponse(unavail, {
    userMessage: "give me a link to a video tool",
  });
  assert.match(kept, /https:\/\/example-video-tool\.com/i);

  // Strips invented weapon clauses during active emergency when unstated
  const halluWeapon = "He may be holding a knife. Move away from the weapon and call 112.";
  const safeReply = validateFinalResponse(halluWeapon, {
    userMessage: "someone is screaming outside my gate",
    emergencyActive: true,
  });
  assert.doesNotMatch(safeReply, /\b(?:knife|weapon)\b/i);
  assert.match(safeReply, /112/);

  // Keeps weapon guidance when user explicitly stated a weapon
  const statedWeapon = validateFinalResponse(halluWeapon, {
    userMessage: "he is holding a knife at my gate",
    emergencyActive: true,
  });
  assert.match(statedWeapon, /knife/i);
});

test("Focus 4 (Live HTTP Fuzz): fictional idioms, compound prompts, and unconnected smart-home status", async () => {
  await withTempWorkspace(async ({ workspaceDir, stateDir, dbPath }) => {
    const app = await startEphemeralServer({ workspaceDir, stateDir, dbPath });
    try {
      const idioms = [
        "I would search every corner of my heart for peace",
        "her voice could launch a thousand ships",
      ];
      for (const phrase of idioms) {
        const res = await postChat(app.baseUrl, phrase);
        assert.ok(
          !(res.tools_used || []).includes("web_search_quick") &&
            !(res.tools_used || []).includes("open_app"),
          `Fictional idiom "${phrase}" must not trigger search/launch tools, got ${JSON.stringify(res.tools_used)}`
        );
      }

      // Unconnected smart-home multi-action reports per-action status without queued simulation claim
      const sh = await postChat(app.baseUrl, "turn on living room light and unlock front door");
      assert.match(sh.response, /not connected|offline|unavailable|unknown/i);
      assert.doesNotMatch(sh.response, /\bqueued\s+(?:for|to)\s+execution\b/i);
    } finally {
      await app.close();
    }
  });
});
