import { redactSecrets } from "./security.js";

const PII_SENSITIVE_KEY_RX =
  /^(?:operator_?name|display_?name|home_?city|city|favorite_?food|goal|health_?notes|dob|pin|password|recovery_?token|recovery_?code|api_?key|token|secret|authorization|cookie|private_?key|message|transcript|user_?message|reply|response)$/i;

export function scrubPersonalAndSecretData(input: unknown, depth = 0): unknown {
  if (depth > 5 || input === null || input === undefined) return input;
  if (typeof input === "string") {
    return redactSecrets(input).slice(0, 240);
  }
  if (typeof input === "number" || typeof input === "boolean") {
    return input;
  }
  if (Array.isArray(input)) {
    return input.slice(0, 20).map((item) => scrubPersonalAndSecretData(item, depth + 1));
  }
  if (typeof input === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (PII_SENSITIVE_KEY_RX.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = scrubPersonalAndSecretData(v, depth + 1);
      }
    }
    return out;
  }
  return String(input).slice(0, 120);
}

export interface StructuredLogEntry {
  ts: string;
  level: "info" | "warn" | "error";
  event: string;
  fields: Record<string, unknown>;
}

export function formatStructuredLog(
  level: "info" | "warn" | "error",
  event: string,
  fields: Record<string, unknown> = {}
): StructuredLogEntry {
  return {
    ts: new Date().toISOString(),
    level,
    event: String(event || "app_event").slice(0, 64),
    fields: (scrubPersonalAndSecretData(fields) as Record<string, unknown>) || {},
  };
}

export class ObservabilityTracker {
  private readonly startedAtMs = Date.now();
  private totalRequests = 0;
  private errorRequests = 0;
  private readonly statusCounts: Record<string, number> = {};
  private readonly routeStats = new Map<string, { count: number; errors: number; totalMs: number }>();
  private readonly toolExecutions = new Map<string, number>();
  private readonly recentLogs: StructuredLogEntry[] = [];
  private providerFailovers = 0;

  recordHttpRequest(method: string, routePath: string, status: number, latencyMs: number): void {
    const safeRoute = String(routePath || "/").split("?")[0].slice(0, 80);
    const key = `${method.toUpperCase()} ${safeRoute}`;
    this.totalRequests += 1;
    if (status >= 400) this.errorRequests += 1;
    const bucket = `${Math.floor(status / 100)}xx`;
    this.statusCounts[bucket] = (this.statusCounts[bucket] || 0) + 1;
    const cur = this.routeStats.get(key) || { count: 0, errors: 0, totalMs: 0 };
    cur.count += 1;
    if (status >= 400) cur.errors += 1;
    cur.totalMs += Math.max(0, Math.round(latencyMs));
    this.routeStats.set(key, cur);
  }

  recordToolCall(toolName: string): void {
    const key = String(toolName || "unknown").slice(0, 64);
    this.toolExecutions.set(key, (this.toolExecutions.get(key) || 0) + 1);
  }

  recordProviderFailover(reason?: string): void {
    this.providerFailovers += 1;
    this.log("warn", "provider_failover", { reason: reason || "unspecified" });
  }

  log(level: "info" | "warn" | "error", event: string, fields: Record<string, unknown> = {}): StructuredLogEntry {
    const entry = formatStructuredLog(level, event, fields);
    this.recentLogs.push(entry);
    if (this.recentLogs.length > 120) {
      this.recentLogs.splice(0, this.recentLogs.length - 120);
    }
    return entry;
  }

  getMetricsSnapshot(): {
    uptime_seconds: number;
    total_requests: number;
    error_requests: number;
    status_buckets: Record<string, number>;
    provider_failovers: number;
    routes: Array<{ route: string; count: number; errors: number; avg_latency_ms: number }>;
    tools: Record<string, number>;
    recent_logs: StructuredLogEntry[];
  } {
    const routes = Array.from(this.routeStats.entries())
      .map(([route, s]) => ({
        route,
        count: s.count,
        errors: s.errors,
        avg_latency_ms: s.count > 0 ? Math.round(s.totalMs / s.count) : 0,
      }))
      .slice(0, 40);
    return {
      uptime_seconds: Math.round((Date.now() - this.startedAtMs) / 1000),
      total_requests: this.totalRequests,
      error_requests: this.errorRequests,
      status_buckets: { ...this.statusCounts },
      provider_failovers: this.providerFailovers,
      routes,
      tools: Object.fromEntries(this.toolExecutions.entries()),
      recent_logs: this.recentLogs.slice(-30),
    };
  }
}
