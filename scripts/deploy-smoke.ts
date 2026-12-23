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

  // 1. Health + Security Headers
  try {
    const res = await fetch(`${base}/health`);
    const body = (await res.json()) as Record<string, unknown>;
    const xcto = res.headers.get("x-content-type-options");
    const xfo = res.headers.get("x-frame-options");
    const ok = res.ok && body.status === "healthy" && xcto === "nosniff";
    checks.push({
      name: "health_and_headers",
      ok,
      status: res.status,
      detail: `status=${String(body.status)}, xcto=${xcto}, xfo=${xfo}`,
    });
  } catch (err) {
    checks.push({ name: "health_and_headers", ok: false, detail: err instanceof Error ? err.message : String(err) });
  }

  // 2. Version / Release Metadata
  try {
    const res = await fetch(`${base}/api/version`);
    const body = (await res.json()) as Record<string, unknown>;
    checks.push({
      name: "version_metadata",
      ok: res.ok && body.service === "vision-mindscape" && typeof body.version === "string",
      status: res.status,
      detail: `version=${String(body.version)}, sha=${String(body.commit_sha)}`,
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
    const ok = res.ok && reply.length > 0 && !/Self-Knowledge|System Prompt|Offline Mode/i.test(reply);
    checks.push({
      name: "chat_greeting_smoke",
      ok,
      status: res.status,
      detail: reply.slice(0, 80),
    });
  } catch (err) {
    checks.push({ name: "chat_greeting_smoke", ok: false, detail: err instanceof Error ? err.message : String(err) });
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
