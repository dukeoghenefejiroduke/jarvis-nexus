import { fileURLToPath } from "node:url";
import path from "node:path";

export interface SmokeCheckResult {
  name: string;
  ok: boolean;
  status?: number;
  detail?: string;
}

export interface DeploySmokeReport {
  ok: boolean;
  baseUrl: string;
  checks: SmokeCheckResult[];
  duration_ms: number;
}

export async function runDeploySmoke(
  baseUrl: string,
  options?: { operatorToken?: string }
): Promise<DeploySmokeReport> {
  const started = Date.now();
  const base = baseUrl.replace(/\/+$/, "");
  const checks: SmokeCheckResult[] = [];
  let healthBuildId = "";
  let healthVersion = "";

  // 1. Health + Security + Build Headers
  try {
    const res = await fetch(`${base}/health`, { cache: "no-store" });
    const body = (await res.json()) as Record<string, unknown>;
    const xcto = res.headers.get("x-content-type-options");
    const xfo = res.headers.get("x-frame-options");
    const xVer = res.headers.get("x-app-version") || "";
    const xBuild = res.headers.get("x-build-id") || "";
    healthBuildId = String(body.build_id || "");
    healthVersion = String(body.version || "");
    const ok =
      res.ok &&
      body.status === "healthy" &&
      xcto === "nosniff" &&
      Boolean(healthVersion) &&
      Boolean(healthBuildId) &&
      xVer === healthVersion &&
      xBuild === healthBuildId;
    checks.push({
      name: "health_and_headers",
      ok,
      status: res.status,
      detail: `status=${String(body.status)}, version=${healthVersion}, build_id=${healthBuildId}, xcto=${xcto}, xfo=${xfo}`,
    });
  } catch (err) {
    checks.push({ name: "health_and_headers", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 2. Version / Release Metadata Parity with /health
  try {
    const res = await fetch(`${base}/api/version`, { cache: "no-store" });
    const body = (await res.json()) as Record<string, unknown>;
    const verMatch = !healthVersion || String(body.version || "") === healthVersion;
    const buildMatch = !healthBuildId || String(body.build_id || "") === healthBuildId;
    checks.push({
      name: "version_metadata",
      ok:
        res.ok &&
        body.service === "vision-mindscape" &&
        typeof body.version === "string" &&
        typeof body.build_id === "string" &&
        verMatch &&
        buildMatch,
      status: res.status,
      detail: `version=${String(body.version)}, build_id=${String(body.build_id)}, sha=${String(body.commit_sha)}`,
    });
  } catch (err) {
    checks.push({ name: "version_metadata", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 3. Operator Auth Gate on Sensitive Observability (returns 401 when unauthenticated)
  try {
    const res = await fetch(`${base}/api/metrics`);
    const detailRes = await fetch(`${base}/api/health/detail`);
    checks.push({
      name: "operator_auth_gate",
      ok: res.status === 401 && detailRes.status === 401,
      status: res.status,
      detail: `metrics=${res.status}, health_detail=${detailRes.status}`,
    });
  } catch (err) {
    checks.push({ name: "operator_auth_gate", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 4. Optional authenticated metrics check
  if (options?.operatorToken) {
    try {
      const res = await fetch(`${base}/api/metrics`, {
        headers: { "X-Operator-Token": options.operatorToken },
      });
      const body = (await res.json()) as Record<string, unknown>;
      checks.push({
        name: "authenticated_metrics",
        ok: res.ok && body.status === "success",
        status: res.status,
      });
    } catch (err) {
      checks.push({ name: "authenticated_metrics", ok: false, detail: err instanceof Error ? err.message : String(err) });
    }
  }

  // 5. Greeting deterministic round-trip
  try {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "Hello", session_id: "deploy_smoke_session" }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    const reply = String(body.response || "");
    const ok =
      res.ok &&
      reply.length > 0 &&
      typeof body.active_agent === "string" &&
      typeof body.turn_provider_mode === "string" &&
      !/Self-Knowledge|System Prompt|Offline Mode|\|\s*Active face:/i.test(reply);
    checks.push({
      name: "chat_greeting_smoke",
      ok,
      status: res.status,
      detail: `agent=${String(body.active_agent)}, reply=${reply.slice(0, 60)}`,
    });
  } catch (err) {
    checks.push({ name: "chat_greeting_smoke", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 6. Explicit Face Routing check
  try {
    const res = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "@griot who are you in one line?",
        session_id: "deploy_smoke_face",
      }),
    });
    const body = (await res.json()) as Record<string, unknown>;
    const reply = String(body.response || "");
    const ok =
      res.ok &&
      body.active_agent === "griot" &&
      reply.length > 0 &&
      !/Self-Knowledge|I don't know\s+Self-Knowledge/i.test(reply);
    checks.push({
      name: "face_routing_smoke",
      ok,
      status: res.status,
      detail: `active_agent=${String(body.active_agent)}, reply=${reply.slice(0, 80)}`,
    });
  } catch (err) {
    checks.push({ name: "face_routing_smoke", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 7. Queue multi-task + CONTINUE resume parity
  try {
    const qRes = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "1. What is 2 + 2?\n2. What is 3 + 3?\n3. What is 4 + 4?\n4. What is 5 + 5?",
        session_id: "deploy_smoke_queue",
      }),
    });
    const qBody = (await qRes.json()) as Record<string, unknown>;
    const qReply = String(qBody.response || "");
    const hasBatch1 =
      qRes.ok &&
      /Queue Mode \(Tasks 1–3 of 4\)/i.test(qReply) &&
      /Task 1/i.test(qReply) &&
      /Task 2/i.test(qReply) &&
      /Task 3/i.test(qReply);

    const cRes = await fetch(`${base}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "CONTINUE",
        session_id: "deploy_smoke_queue",
      }),
    });
    const cBody = (await cRes.json()) as Record<string, unknown>;
    const cReply = String(cBody.response || "");
    const hasBatch2 = cRes.ok && /Task 4/i.test(cReply) && /All 4 queued tasks complete/i.test(cReply);
    checks.push({
      name: "queue_and_continue_smoke",
      ok: hasBatch1 && hasBatch2,
      status: cRes.status,
      detail: `batch1=${hasBatch1}, batch2=${hasBatch2}`,
    });
  } catch (err) {
    checks.push({ name: "queue_and_continue_smoke", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 8. Memory gate rejects question/reaction/placeholder before persistence
  try {
    const badRes = await fetch(`${base}/api/memories`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: "favorite_food",
        value: "what is my favorite food?",
        category: "preference",
      }),
    });
    const badBody = (await badRes.json()) as Record<string, unknown>;
    const ok =
      badRes.ok &&
      badBody.success === false &&
      badBody.persisted === false &&
      badBody.status === "rejected_by_memory_gate";
    checks.push({
      name: "memory_gate_reject_smoke",
      ok,
      status: badRes.status,
      detail: `status=${String(badBody.status)}, reason=${String(badBody.reason || "")}`,
    });
  } catch (err) {
    checks.push({ name: "memory_gate_reject_smoke", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  return {
    ok: checks.every((c) => c.ok),
    baseUrl: base,
    checks,
    duration_ms: Date.now() - started,
  };
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  const target = process.argv[2] || process.env.SMOKE_URL || "http://127.0.0.1:3000";
  const token = (process.env.OPERATOR_API_TOKEN || "").trim() || undefined;
  runDeploySmoke(target, { operatorToken: token })
    .then((report) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(report.ok ? 0 : 1);
    })
    .catch((err) => {
      console.error("Deploy smoke failed:", err);
      process.exit(1);
    });
}
