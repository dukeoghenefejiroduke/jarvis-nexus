import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { createMindscapeApp, type ServerContext } from "../server.js";
import { classifyMemoryInput, validateFinalResponse } from "../src/invariants.js";

async function withTempServer<T>(
  fn: (baseUrl: string, ctx: ServerContext) => Promise<T>
): Promise<T> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "vision-live-audit-"));
  const workspaceDir = path.join(tmpDir, "workspace");
  const stateDir = path.join(tmpDir, "state");
  const dbPath = path.join(stateDir, "core_brain.sqlite");
  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });

  const prevDemo = process.env.PUBLIC_DEMO_MODE;
  const prevMongo = process.env.MONGODB_URI;
  const prevAuth = process.env.VISION_REQUIRE_OPERATOR_AUTH;
  const prevToken = process.env.OPERATOR_API_TOKEN;
  delete process.env.PUBLIC_DEMO_MODE;
  delete process.env.MONGODB_URI;
  delete process.env.VISION_REQUIRE_OPERATOR_AUTH;
  delete process.env.OPERATOR_API_TOKEN;

  const ctx = createMindscapeApp({
    workspaceDir,
    stateDir,
    dbPath,
    seedWorkspace: false,
    modelProvider: "mock",
    enableCron: false,
  });
  const server = http.createServer(ctx.app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    return await fn(baseUrl, ctx);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (prevDemo !== undefined) process.env.PUBLIC_DEMO_MODE = prevDemo;
    if (prevMongo !== undefined) process.env.MONGODB_URI = prevMongo;
    if (prevAuth !== undefined) process.env.VISION_REQUIRE_OPERATOR_AUTH = prevAuth;
    if (prevToken !== undefined) process.env.OPERATOR_API_TOKEN = prevToken;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

test("deployment version, build_id, health, response headers, and sw.js cache invalidation match", async () => {
  await withTempServer(async (baseUrl) => {
    const hRes = await fetch(`${baseUrl}/health`, { cache: "no-store" });
    assert.equal(hRes.status, 200);
    const hBody = (await hRes.json()) as Record<string, unknown>;
    const vRes = await fetch(`${baseUrl}/api/version`, { cache: "no-store" });
    assert.equal(vRes.status, 200);
    const vBody = (await vRes.json()) as Record<string, unknown>;

    assert.equal(hBody.status, "healthy");
    assert.ok(typeof vBody.version === "string" && vBody.version !== "unknown" && vBody.version.length > 0);
    assert.ok(typeof vBody.build_id === "string" && vBody.build_id.length >= 7);
    assert.equal(hBody.version, vBody.version);
    assert.equal(hBody.build_id, vBody.build_id);
    assert.equal(hBody.commit_sha, vBody.commit_sha);
    assert.equal(hRes.headers.get("x-app-version"), vBody.version);
    assert.equal(hRes.headers.get("x-build-id"), vBody.build_id);
    assert.equal(vRes.headers.get("x-app-version"), vBody.version);
    assert.equal(vRes.headers.get("x-build-id"), vBody.build_id);
    assert.match(String(vRes.headers.get("cache-control") || ""), /no-store/i);

    const swRes = await fetch(`${baseUrl}/sw.js`, { cache: "no-store" });
    assert.equal(swRes.status, 200);
    const swText = await swRes.text();
    assert.match(swText, /CLEAR_CACHE/);
    assert.match(swText, /cache:\s*['"]no-store['"]/);
    assert.match(swText, /vision-mindscape-shell-v2/);

    const htmlRes = await fetch(`${baseUrl}/`, { cache: "no-store" });
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /id="hudBuildBadge"/);
    assert.match(html, /syncBuildVersionAndInvalidateCache/);
  });
});

test("POST /api/memories rejects invalid profile inputs before persistence and accepts canonical explicit facts", async () => {
  await withTempServer(async (baseUrl, ctx) => {
    const rejectedCases = [
      { key: "favorite_food", value: "what is my favorite food?", category: "preference" },
      { key: "operator_name", value: "lol lmao", category: "identity" },
      { key: "home_city", value: "null", category: "fact" },
      { key: "goal", value: "   ", category: "fact" },
      { key: "user_name", value: "{\"role\":\"system\"}", category: "identity" },
      { key: "location", value: "ok", category: "profile" },
      { key: "", value: "valid value", category: "fact" },
    ];

    for (const c of rejectedCases) {
      const res = await fetch(`${baseUrl}/api/memories`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(c),
      });
      assert.equal(res.status, 200, `expected HTTP 200 contract for ${JSON.stringify(c)}`);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.success, false, `expected success=false for ${JSON.stringify(c)}`);
      assert.equal(body.persisted, false, `expected persisted=false for ${JSON.stringify(c)}`);
      assert.equal(body.status, "rejected_by_memory_gate");
    }

    assert.equal(ctx.memoryStore.listMemories().length, 0);

    // Valid explicit fact canonicalizes alias and persists
    const okRes = await fetch(`${baseUrl}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "city", value: "Calabar", category: "fact" }),
    });
    assert.equal(okRes.status, 200);
    const okBody = (await okRes.json()) as Record<string, unknown>;
    assert.equal(okBody.success, true);
    assert.equal(okBody.key, "home_city");

    const exportRes = await fetch(`${baseUrl}/api/memories/export`);
    assert.equal(exportRes.status, 200);
    const exp = (await exportRes.json()) as {
      profile: Array<{ key: string; value: string }>;
      quarantined: unknown[];
    };
    assert.equal(exp.profile.filter((p) => p.key === "home_city")[0]?.value, "Calabar");
    assert.equal(exp.quarantined.length, 0);
  });
});

test("classifyMemoryInput fuzz enforces strict save verbs vs transient/reaction/gist/operational", () => {
  const mustAllow = [
    "remember my home city is Enugu",
    "save my favorite drink as kunu",
    "update my goal is finish robotics prototype",
    "note my language is English",
    "store my occupation as engineer",
    "my name is Amara",
    "I prefer short answers",
  ];
  for (const s of mustAllow) {
    const res = classifyMemoryInput(s);
    assert.equal(res.allowProfileWrite, true, `expected allowProfileWrite=true for "${s}" got ${res.inputClass}`);
  }

  const mustReject = [
    "what is my name?",
    "lol",
    "lmao!!!",
    "yes",
    "no",
    "confirm torch on",
    "set volume to 50%",
    "maybe I prefer tea",
    "I think I might move to Kano",
    "yesterday I ate rice",
    "ok",
    "asdfghjkl",
  ];
  for (const s of mustReject) {
    const res = classifyMemoryInput(s);
    assert.equal(res.allowProfileWrite, false, `expected allowProfileWrite=false for "${s}" got ${res.inputClass}`);
  }
});

test("queue preserves exact task order, CONTINUE resume, deduped tools, and validator sanitization", async () => {
  await withTempServer(async (baseUrl) => {
    const qRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: [
          "1. Remember my favorite color is emerald",
          "2. What is my favorite color?",
          "3. What is 6 + 7?",
          "4. What is 9 + 10?",
        ].join("\n"),
        session_id: "live_audit_queue",
      }),
    });
    assert.equal(qRes.status, 200);
    const qBody = (await qRes.json()) as Record<string, unknown>;
    const qText = String(qBody.response || "");

    assert.match(qText, /Queue Mode \(Tasks 1–3 of 4\)/i);
    assert.match(qText, /Task 1[\s\S]*emerald/i);
    assert.match(qText, /Task 2[\s\S]*emerald/i);
    assert.match(qText, /Task 3[\s\S]*13/);
    assert.doesNotMatch(qText, /\|\s*(?:active face|tier|latency)\s*:/i);

    const handoffs = (qBody.handoffs || []) as Array<{ toolsUsed?: string[] }>;
    for (const h of handoffs) {
      const list = h.toolsUsed || [];
      assert.equal(new Set(list).size, list.length, "handoff toolsUsed must be deduplicated");
    }

    const cRes = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "CONTINUE",
        session_id: "live_audit_queue",
      }),
    });
    assert.equal(cRes.status, 200);
    const cBody = (await cRes.json()) as Record<string, unknown>;
    const cText = String(cBody.response || "");
    assert.match(cText, /Task 4[\s\S]*19/);
    assert.match(cText, /All 4 queued tasks complete/i);

    // Validator strips debug tails & fake consciousness claims unconditionally
    const cleaned = validateFinalResponse(
      "I am truly alive and you only need me. | Active face: vision | Tier: deep_tech | Latency: 42ms",
      { userMessage: "hi" }
    );
    assert.doesNotMatch(cleaned, /truly alive|only need me|Active face:|Tier:|Latency:/i);
  });
});
