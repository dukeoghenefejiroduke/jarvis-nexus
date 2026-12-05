import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp } from "../server.js";
import { Agent, resolveMindscapeRoute } from "../src/agent.js";
import { ContextManager } from "../src/context.js";
import { FileManager } from "../src/fileManager.js";
import { GeminiProvider, parseDataUrlImage } from "../src/geminiProvider.js";
import { GroqProvider } from "../src/groqProvider.js";
import { MINDSCAPE_AGENTS, MindscapeService } from "../src/mindscape.js";
import {
  BaseModelProvider,
  MockModelProvider,
  RouterModelProvider,
} from "../src/models.js";
import { ProtocolEngine } from "../src/protocols.js";
import {
  AuditManager,
  MemoryStore,
  registerBuiltinSkills,
  SkillRegistry,
  TaskStore,
} from "../src/stores.js";
import { ToolRegistry } from "../src/tools.js";
import {
  generate3dScript,
  selfHealScript,
  validateSafePublicUrl,
  webFetchExtract,
} from "../src/webAndSelfHeal.js";

function makeTempWorkspace(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "vision-mindscape-test-"));
}

test("GroqProvider dispatches OpenAI-compatible chat + tool calls", async () => {
  let capturedUrl = "";
  let capturedAuth = "";
  let capturedModel = "";

  const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
    capturedUrl = String(url);
    const headers = (init?.headers || {}) as Record<string, string>;
    capturedAuth = headers.Authorization || "";
    const parsedBody = JSON.parse(String(init?.body || "{}"));
    capturedModel = parsedBody.model;

    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [
                {
                  id: "call_groq_1",
                  function: {
                    name: "calculator",
                    arguments: JSON.stringify({ expression: "6 * 7" }),
                  },
                },
              ],
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  }) as typeof fetch;

  const provider = new GroqProvider({
    apiKey: "gsk_test_mock_key_1234567890",
    baseUrl: "https://api.groq.com/openai/v1",
    model: "openai/gpt-oss-20b",
    fetchFn: mockFetch,
  });

  const res = await provider.generate(
    [{ role: "user", content: "Calculate 6 * 7" }],
    "System prompt",
    [{ name: "calculator", description: "Math", parameters: { type: "object" } }]
  );

  assert.equal(capturedUrl, "https://api.groq.com/openai/v1/chat/completions");
  assert.equal(capturedAuth, "Bearer gsk_test_mock_key_1234567890");
  assert.equal(capturedModel, "openai/gpt-oss-20b");
  assert.equal(res.tool_calls.length, 1);
  assert.equal(res.tool_calls[0].name, "calculator");
  assert.deepEqual(res.tool_calls[0].arguments, { expression: "6 * 7" });
});

test("GeminiProvider handles multimodal inlineData frames and tool declarations", async () => {
  let sentModel = "";
  let sentContents: { parts: Array<Record<string, unknown>> } = { parts: [] };
  let sentConfig: Record<string, unknown> = {};

  const fakeClient = {
    models: {
      generateContent: async (params: {
        model: string;
        contents: { parts: Array<Record<string, unknown>> };
        config: Record<string, unknown>;
      }) => {
        sentModel = params.model;
        sentContents = params.contents;
        sentConfig = params.config;
        return {
          text: "Detected UI toolbar and button alignment issue.",
          functionCalls: [],
        };
      },
    },
  };

  const provider = new GeminiProvider({
    apiKey: "AIzaTestGeminiMockKeyForUnitTestsOnly",
    model: "gemini-4-hydrogen",
    client: fakeClient as never,
  });

  const parsed = parseDataUrlImage("data:image/png;base64,iVBORw0KGgo=");
  assert.ok(parsed);

  const res = await provider.generate(
    [
      {
        role: "user",
        content: "Inspect this screenshot",
        images: [parsed],
      },
    ],
    "Vision system prompt",
    [{ name: "karen_hud_brief", description: "HUD brief", parameters: { type: "object" } }]
  );

  assert.equal(sentModel, "gemini-4-hydrogen");
  assert.ok(Array.isArray(sentContents.parts));
  assert.ok(sentContents.parts.some((p) => "inlineData" in p));
  assert.ok(Array.isArray(sentConfig.tools));
  assert.match(res.content || "", /Detected UI toolbar/);
});

test("RouterModelProvider routes vision turns to Gemini and text/tool turns to Groq with fallback", async () => {
  const groqStub = {
    isConfigured: () => true,
    generate: async () => ({
      content: "groq_text_response",
      tool_calls: [],
      provider_mode: "Active (Groq)",
    }),
  } as unknown as GroqProvider;

  const geminiStub = {
    isConfigured: () => true,
    generate: async () => ({
      content: "gemini_vision_response",
      tool_calls: [],
      provider_mode: "Active (Gemini)",
    }),
  } as unknown as GeminiProvider;

  const router = new RouterModelProvider({
    groq: groqStub,
    gemini: geminiStub,
    mock: new MockModelProvider(),
  });

  const textRes = await router.generate(
    [{ role: "user", content: "Run calculation" }],
    "sys"
  );
  assert.equal(textRes.content, "groq_text_response");

  const visionRes = await router.generate(
    [
      {
        role: "user",
        content: "Analyze screen",
        images: [{ mimeType: "image/png", base64Data: "AQID" }],
      },
    ],
    "sys"
  );
  assert.equal(visionRes.content, "gemini_vision_response");

  // Failure fallback to mock
  const failingGroq = {
    isConfigured: () => true,
    generate: async () => {
      throw new Error("429 Rate Limited");
    },
  } as unknown as GroqProvider;
  const fallbackRouter = new RouterModelProvider({
    groq: failingGroq,
    gemini: { isConfigured: () => false } as unknown as GeminiProvider,
    mock: new MockModelProvider(),
  });
  const fbRes = await fallbackRouter.generate(
    [{ role: "user", content: "Hello" }],
    "You are V.I.S.I.O.N."
  );
  assert.match(fbRes.provider_mode, /Fallback/i);
});

test("10-AI Mindscape Routing & Agent Summoning cover all entities", async () => {
  assert.equal(Object.keys(MINDSCAPE_AGENTS).length, 10);

  assert.equal(resolveMindscapeRoute("@ultron critique", false).primary, "ultron");
  assert.equal(resolveMindscapeRoute("@jarvis encrypt note", false).primary, "jarvis");
  assert.equal(resolveMindscapeRoute("@edith nash matrix", false).primary, "edith");
  assert.equal(resolveMindscapeRoute("@dume check kinematics", false).primary, "dume");
  assert.equal(resolveMindscapeRoute("@jocasta adjust pacing", false).primary, "jocasta");
  assert.equal(resolveMindscapeRoute("@karen tldr", false).primary, "karen");
  assert.equal(resolveMindscapeRoute("@veronica create snapshot", false).primary, "veronica");

  const visualRoute = resolveMindscapeRoute("What is on my screen?", true);
  assert.equal(visualRoute.primary, "u");
  assert.deepEqual(visualRoute.pipeline, ["u", "karen"]);

  const healRoute = resolveMindscapeRoute("self-heal this broken script", false);
  assert.deepEqual(healRoute.pipeline, ["veronica", "u", "ultron"]);
});

test("J.A.R.V.I.S. AES-256-GCM Vault, Secret Audit, E.D.I.T.H. Game Theory & Monte Carlo", () => {
  const ws = makeTempWorkspace();
  try {
    const mem = new MemoryStore();
    const tasks = new TaskStore();
    const fm = new FileManager(ws);
    const audit = new AuditManager();
    const ms = new MindscapeService(mem, tasks, fm, audit);

    // AES-256-GCM encryption/decryption
    const enc = ms.encryptSecret("top-secret-token-42", "stark-pass");
    assert.equal(enc.status, "success");
    const decOk = ms.decryptSecret(String(enc.token), "stark-pass");
    assert.equal(decOk.status, "success");
    assert.equal(decOk.plaintext, "top-secret-token-42");
    const decBad = ms.decryptSecret(String(enc.token), "wrong-pass");
    assert.equal(decBad.status, "error");

    // Secret leak scanner
    fm.writeFile("leaked.txt", "GROQ_API_KEY=gsk_1234567890abcdefghijklmno\n");
    const leakScan = ms.auditWorkspaceSecrets();
    assert.equal(leakScan.status, "warnings_found");
    assert.ok(Number(leakScan.findings_count) >= 1);

    // Prisoner's Dilemma payoff solver
    const gt = ms.solvePayoffMatrix({
      matrix: [
        [
          [3, 3],
          [0, 5],
        ],
        [
          [5, 0],
          [1, 1],
        ],
      ],
      row_strategies: ["Cooperate", "Defect"],
      col_strategies: ["Cooperate", "Defect"],
    });
    assert.equal(gt.dominant_row_strategy, "Defect");
    assert.equal(gt.dominant_col_strategy, "Defect");
    assert.deepEqual(
      (gt.pure_nash_equilibria as Array<{ row: string; col: string }>)[0],
      { row: "Defect", col: "Defect", payoff: [1, 1] }
    );

    // Matching Pennies mixed equilibrium (0.5, 0.5)
    const mixed = ms.solvePayoffMatrix({
      matrix: [
        [
          [1, -1],
          [-1, 1],
        ],
        [
          [-1, 1],
          [1, -1],
        ],
      ],
    });
    assert.deepEqual(mixed.mixed_nash_equilibrium, {
      row_prob_first: 0.5,
      col_prob_first: 0.5,
    });

    // Monte Carlo simulation
    const mc = ms.simulateWhatIf({
      base_value: 1000,
      mean_return: 0.1,
      volatility: 0.2,
      trials: 500,
      horizon_steps: 12,
    });
    assert.equal(mc.status, "success");
    assert.ok(Number(mc.p10_downside) <= Number(mc.p50_median));
    assert.ok(Number(mc.p50_median) <= Number(mc.p90_upside));
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("U. Defrag, D.U.M.-E. Watchdog/Kinematics, U.L.T.R.O.N., J.O.C.A.S.T.A., V.E.R.O.N.I.C.A. Rollback", () => {
  const ws = makeTempWorkspace();
  try {
    const mem = new MemoryStore();
    const tasks = new TaskStore();
    const fm = new FileManager(ws);
    const audit = new AuditManager();
    const ms = new MindscapeService(mem, tasks, fm, audit);

    mem.saveMemory("alpha", "1", "general");
    tasks.createTask("Baseline task", "Initial", "high");
    fm.writeFile("baseline.md", "# Baseline");

    // Snapshot & mutate & rollback
    const snap = ms.createSnapshot("pre_change");
    assert.equal(snap.status, "success");
    mem.saveMemory("alpha", "2", "general");
    mem.saveMemory("extra", "3", "general");
    tasks.createTask("Unwanted task", "Mutated", "low");
    fm.writeFile("mutated.txt", "should disappear after rollback");

    const rb = ms.rollbackSnapshot(String(snap.snapshot_id));
    assert.equal(rb.status, "success");
    assert.equal(mem.getMemory("alpha")?.value, "1");
    assert.equal(mem.getMemory("extra"), null);
    assert.equal(tasks.listTasks().length, 1);
    assert.equal(fm.readFile("mutated.txt").status, "error");
    assert.equal(fm.readFile("baseline.md").status, "success");

    // Watchdog circuit breaker & fire suppression recovery
    ms.watchdog.recordFailure("vision_router", "err1");
    ms.watchdog.recordFailure("vision_router", "err2");
    const trip = ms.watchdog.recordFailure("vision_router", "err3");
    assert.equal(trip.circuitState, "OPEN");
    const rec = ms.watchdog.suppressFireAndRecover("vision_router");
    assert.equal(rec.status, "recovered");
    const workers = rec.workers as Record<string, { circuitState: string }>;
    assert.equal(workers.vision_router.circuitState, "HALF_OPEN");

    // Virtual kinematics IK + FK verification
    const kin = ms.simulateKinematics({
      target_x: 1.2,
      target_y: 0.8,
      l1: 1.0,
      l2: 1.0,
      steps: 5,
    });
    assert.equal(kin.status, "success");
    const fk = kin.forward_kinematics_check as { x: number; y: number };
    assert.ok(Math.abs(fk.x - 1.2) < 0.01);
    assert.ok(Math.abs(fk.y - 0.8) < 0.01);

    const unreach = ms.simulateKinematics({
      target_x: 10,
      target_y: 10,
      l1: 1,
      l2: 1,
    });
    assert.equal(unreach.status, "unreachable");

    // J.O.C.A.S.T.A. & Defrag & Sandbox
    const prof = ms.updateUserProfile({
      response_depth: "deep",
      pacing: "rapid",
      cognitive_load: "high",
    });
    assert.equal(prof.response_depth, "deep");
    assert.equal(ms.getUserProfile().pacing, "rapid");

    const defrag = ms.defragOptimizeStore();
    assert.equal(defrag.status, "success");
    assert.equal(defrag.fragmentation_after_percent, 0);

    const sb = ms.sandboxExecute("return 6 * 7;");
    assert.equal(sb.status, "success");
    assert.equal(sb.result, 42);

    // U.L.T.R.O.N. redteam detects eval in workspace
    fm.writeFile("unsafe.js", "const x = eval('1+1');\n");
    const rt = ms.redteamAudit("workspace");
    assert.ok(Number(rt.finding_count) >= 1);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("SSRF guard, Web Extractor, 3D Codegen & Self-Healing Loop", async () => {
  const ws = makeTempWorkspace();
  try {
    assert.throws(() => validateSafePublicUrl("http://127.0.0.1:3000/secret"));
    assert.throws(() => validateSafePublicUrl("http://169.254.169.254/latest/meta-data"));
    assert.throws(() => validateSafePublicUrl("file:///etc/passwd"));

    const webRes = await webFetchExtract(
      "https://example.org/docs",
      (async () =>
        new Response(
          "<html><head><title>Mindscape Docs</title></head><body><h1>Overview</h1><p>Autonomous telemetry</p></body></html>",
          { status: 200, headers: { "content-type": "text/html" } }
        )) as typeof fetch
    );
    assert.equal(webRes.status, "success");
    assert.equal(webRes.title, "Mindscape Docs");

    const mem = new MemoryStore();
    const tasks = new TaskStore();
    const fm = new FileManager(ws);
    const audit = new AuditManager();
    const ms = new MindscapeService(mem, tasks, fm, audit);

    const cad = generate3dScript(fm, { framework: "build123d", shape: "arc_core", radius: 8 });
    assert.equal(cad.status, "success");
    assert.match(String(cad.code), /from build123d import/);
    assert.equal(fm.readFile(String(cad.filename)).status, "success");

    const healed = selfHealScript(ms, fm, {
      code: "const total = missingSignal + 1;\nreturn total;",
      filename: "auto_fix.js",
    });
    assert.equal(healed.status, "healed");
    assert.equal(healed.healed, true);
    assert.equal((healed.verification as { result: number }).result, 42);
    assert.equal(fm.readFile("auto_fix.js").status, "success");
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test("End-to-End Agent Tool Loop & HTTP Mindscape Endpoints", async () => {
  const ws = makeTempWorkspace();
  const { app } = createMindscapeApp({ workspaceDir: ws, seedWorkspace: true });

  const server = await new Promise<import("node:http").Server>((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const addr = server.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Health & Status
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(statusJson.status, "online");
    assert.equal(statusJson.service, "vision-mindscape");

    // Mindscape 10-AI roster metadata
    const rosterRes = await fetch(`${baseUrl}/api/mindscape/agents`);
    assert.equal(rosterRes.status, 200);
    const rosterJson = (await rosterRes.json()) as {
      agents: Array<Record<string, unknown>>;
    };
    assert.equal(rosterJson.agents.length, 10);
    assert.ok(rosterJson.agents.every((a) => a.designation && a.signatureShape && a.accentColor));

    // Multi-agent @edith Nash equilibrium chat
    const chatRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "@edith Solve a game theory Nash payoff matrix",
      }),
    });
    const chatJson = (await chatRes.json()) as Record<string, unknown>;
    assert.equal(chatJson.active_agent, "edith");
    assert.equal(chatJson.agent_codename, "E.D.I.T.H.");
    assert.equal(chatJson.agent_designation, "Augmented Tactical Optics");
    assert.equal(chatJson.signature_shape, "orbital");
    assert.equal(chatJson.accent_color, "#818cf8");
    assert.equal(typeof chatJson.voice_pitch, "number");
    assert.equal(typeof chatJson.voice_rate, "number");
    assert.equal(typeof chatJson.inference_latency_ms, "number");
    assert.ok(String(chatJson.turn_provider_mode || "").length > 0);
    assert.match(String(chatJson.response), /Defect/);

    // Vision analysis endpoint
    const visionRes = await fetch(`${baseUrl}/api/vision/analyze`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt: "Check frame",
        image_data: "data:image/png;base64,iVBORw0KGgo=",
      }),
    });
    const visionJson = (await visionRes.json()) as Record<string, unknown>;
    assert.equal(visionJson.status, "success");

    // Snapshots + rollback + encrypt + protocols
    const snapRes = await fetch(`${baseUrl}/api/mindscape/snapshots`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: "ci_test" }),
    });
    const snapJson = (await snapRes.json()) as Record<string, unknown>;
    assert.equal(snapJson.status, "success");

    const protoRes = await fetch(`${baseUrl}/api/protocols`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ protocol: "full_mindscape_audit" }),
    });
    const protoJson = (await protoRes.json()) as Record<string, unknown>;
    assert.equal(protoJson.status, "success");

    // Agent direct instance with ToolRegistry + ProtocolEngine
    const mem = new MemoryStore();
    const tasks = new TaskStore();
    const fm = new FileManager(ws);
    const skills = new SkillRegistry();
    registerBuiltinSkills(skills);
    const ctx = new ContextManager(mem, tasks, fm, skills);
    const reg = new ToolRegistry(mem, tasks, fm, skills, ctx);
    const ag = new Agent(
      new MockModelProvider() as BaseModelProvider,
      reg,
      ctx
    );
    const reply = await ag.chat("Calculate 12 * 12");
    assert.match(reply, /144/);

    const pe = new ProtocolEngine(mem, tasks, fm);
    const wg = await pe.executeProtocol("edith_wargame");
    assert.equal(wg.status, "success");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(`${ws}_state`, { recursive: true, force: true });
  }
});

test("Sequential Multi-Agent Chained Handoffs, Cross-Session Persistence & Pipeline Traces", async () => {
  const ws = makeTempWorkspace();
  const stateDir = makeTempWorkspace();

  const ctx1 = createMindscapeApp({
    workspaceDir: ws,
    stateDir,
    seedWorkspace: false,
  });

  const server1 = await new Promise<import("node:http").Server>((resolve) => {
    const s = ctx1.app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const addr1 = server1.address() as { port: number };
    const base1 = `http://127.0.0.1:${addr1.port}`;

    // Multi-agent @edith @ultron chained handoff in one turn
    const chainRes = await fetch(`${base1}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "@edith @ultron Solve a payoff matrix and redteam audit",
      }),
    });
    const chainJson = (await chainRes.json()) as {
      agent_pipeline: string[];
      handoffs: Array<{ agentId: string; codename: string; toolsUsed: string[] }>;
      response: string;
    };
    assert.deepEqual(chainJson.agent_pipeline, ["E.D.I.T.H.", "U.L.T.R.O.N."]);
    assert.equal(chainJson.handoffs.length, 2);
    assert.equal(chainJson.handoffs[0].agentId, "edith");
    assert.equal(chainJson.handoffs[1].agentId, "ultron");
    assert.match(chainJson.response, /Defect/);
    assert.match(chainJson.response, /U\.L\.T\.R\.O\.N\.|redteam/i);

    // Automatic self-heal sequential pipeline (veronica -> u -> ultron)
    const healRes = await fetch(`${base1}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "self-heal this broken script",
      }),
    });
    const healJson = (await healRes.json()) as {
      agent_pipeline: string[];
      handoffs: Array<{ agentId: string }>;
      response: string;
    };
    assert.deepEqual(healJson.agent_pipeline, ["V.E.R.O.N.I.C.A.", "U.", "U.L.T.R.O.N."]);
    assert.equal(healJson.handoffs.length, 3);
    assert.match(healJson.response, /42|healed/i);

    // Persist memory, J.O.C.A.S.T.A. calibration profile, and task
    await fetch(`${base1}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "architecture_decision",
        value: "groq_plus_gemini_hybrid",
        category: "project",
      }),
    });
    await fetch(`${base1}/api/mindscape/profile`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        response_depth: "deep",
        pacing: "rapid",
        cognitive_load: "high",
      }),
    });
    await fetch(`${base1}/api/tasks`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title: "Verify cross-session disk persistence",
        priority: "critical",
      }),
    });
  } finally {
    await new Promise<void>((resolve) => server1.close(() => resolve()));
  }

  // Boot a fresh second server instance sharing the exact same stateDir & workspaceDir
  const ctx2 = createMindscapeApp({
    workspaceDir: ws,
    stateDir,
    seedWorkspace: false,
  });
  const server2 = await new Promise<import("node:http").Server>((resolve) => {
    const s = ctx2.app.listen(0, "127.0.0.1", () => resolve(s));
  });

  try {
    const addr2 = server2.address() as { port: number };
    const base2 = `http://127.0.0.1:${addr2.port}`;

    const memRes = await fetch(`${base2}/api/memories?query=architecture_decision`);
    const memJson = (await memRes.json()) as { memories: Array<{ key: string; value: string }> };
    assert.ok(memJson.memories.some((m) => m.key === "architecture_decision" && m.value === "groq_plus_gemini_hybrid"));

    const profRes = await fetch(`${base2}/api/mindscape/profile`);
    const profJson = (await profRes.json()) as { profile: { response_depth: string; pacing: string } };
    assert.equal(profJson.profile.response_depth, "deep");
    assert.equal(profJson.profile.pacing, "rapid");

    const taskRes = await fetch(`${base2}/api/tasks`);
    const taskJson = (await taskRes.json()) as { tasks: Array<{ title: string }> };
    assert.ok(taskJson.tasks.some((t) => t.title === "Verify cross-session disk persistence"));

    const tracesRes = await fetch(`${base2}/api/mindscape/traces?limit=10`);
    assert.equal(tracesRes.status, 200);
    const tracesJson = (await tracesRes.json()) as {
      status: string;
      total_inspected: number;
      recent_events: Array<{ event_type: string; details?: { pipeline?: string[] } }>;
      system_status: { memories: number; tasks: number };
    };
    assert.equal(tracesJson.status, "success");
    assert.ok(tracesJson.total_inspected >= 2);
    assert.ok(tracesJson.recent_events.some((e) => e.event_type === "chat" && Array.isArray(e.details?.pipeline)));
    assert.ok(tracesJson.system_status.tasks >= 1);
  } finally {
    await new Promise<void>((resolve) => server2.close(() => resolve()));
    fs.rmSync(ws, { recursive: true, force: true });
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
