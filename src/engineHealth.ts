export type EngineTier = 0 | 1 | 2;

export type EngineKey =
  | "memory"
  | "safety"
  | "voice"
  | "core"
  | "search"
  | "emergency"
  | "home"
  | "builder"
  | "wearable"
  | "hologram";

export interface EngineDefinition {
  key: EngineKey;
  label: string;
  tier: EngineTier;
  tierLabel: string;
  defaultEnabled: boolean;
}

export const ENGINE_DEFINITIONS: Record<EngineKey, EngineDefinition> = {
  memory: { key: "memory", label: "Memory", tier: 0, tierLabel: "Tier 0 — Core", defaultEnabled: true },
  safety: { key: "safety", label: "Safety", tier: 0, tierLabel: "Tier 0 — Core", defaultEnabled: true },
  voice: { key: "voice", label: "Voice", tier: 0, tierLabel: "Tier 0 — Core", defaultEnabled: true },
  core: { key: "core", label: "Core", tier: 0, tierLabel: "Tier 0 — Core", defaultEnabled: true },
  search: { key: "search", label: "Search", tier: 1, tierLabel: "Tier 1 — Priority", defaultEnabled: true },
  emergency: { key: "emergency", label: "Emergency", tier: 1, tierLabel: "Tier 1 — Priority", defaultEnabled: true },
  home: { key: "home", label: "Home", tier: 2, tierLabel: "Tier 2 — Isolated", defaultEnabled: true },
  builder: { key: "builder", label: "Builder/3D", tier: 2, tierLabel: "Tier 2 — Isolated", defaultEnabled: true },
  wearable: { key: "wearable", label: "Wearable", tier: 2, tierLabel: "Tier 2 — Isolated", defaultEnabled: true },
  hologram: { key: "hologram", label: "Hologram", tier: 2, tierLabel: "Tier 2 — Isolated", defaultEnabled: true },
};

export const ENGINE_TIERS: Record<EngineKey, EngineTier> = {
  memory: 0,
  safety: 0,
  voice: 0,
  core: 0,
  search: 1,
  emergency: 1,
  home: 2,
  builder: 2,
  wearable: 2,
  hologram: 2,
};

export interface EngineHealthRecord {
  engine: EngineKey;
  label: string;
  tier: EngineTier;
  tierLabel: string;
  enabled: boolean;
  totalCalls: number;
  errorCount: number;
  errorRate: number;
  avgLatencyMs: number;
  lastFailure: string | null;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
  status: "healthy" | "degraded" | "disabled";
}

interface InternalEngineState {
  enabled: boolean;
  totalCalls: number;
  errorCount: number;
  totalLatencyMs: number;
  lastFailure: string | null;
  lastFailureAt: string | null;
  lastSuccessAt: string | null;
}

export class EngineHealthTracker {
  private readonly state: Record<EngineKey, InternalEngineState>;

  constructor(initialFlags?: Partial<Record<EngineKey, boolean>>) {
    const entries = Object.values(ENGINE_DEFINITIONS).map((def) => {
      const envKey = `VISION_ENGINE_${def.key.toUpperCase()}_ENABLED`;
      const envVal = process.env[envKey];
      const envEnabled =
        typeof envVal === "string"
          ? !/^(?:0|false|off|no)$/i.test(envVal.trim())
          : def.defaultEnabled;
      const requested = initialFlags?.[def.key];
      // Tier 0 core engines stay enabled so Memory, Safety, Voice, and Core never turn off.
      const enabled = def.tier === 0 ? true : requested ?? envEnabled;
      return [
        def.key,
        {
          enabled,
          totalCalls: 0,
          errorCount: 0,
          totalLatencyMs: 0,
          lastFailure: null,
          lastFailureAt: null,
          lastSuccessAt: null,
        } satisfies InternalEngineState,
      ];
    });
    this.state = Object.fromEntries(entries) as Record<EngineKey, InternalEngineState>;
  }

  public isEnabled(engine: EngineKey): boolean {
    if (!ENGINE_DEFINITIONS[engine]) return true;
    if (ENGINE_DEFINITIONS[engine].tier === 0) return true;
    return Boolean(this.state[engine]?.enabled);
  }

  public setEnabled(engine: EngineKey, enabled: boolean): boolean {
    if (!ENGINE_DEFINITIONS[engine] || !this.state[engine]) return false;
    if (ENGINE_DEFINITIONS[engine].tier === 0 && !enabled) {
      // Protect Tier 0 engines from being disabled via feature flag.
      return false;
    }
    this.state[engine].enabled = enabled;
    return true;
  }

  public recordSuccess(engine: EngineKey, latencyMs = 0): void {
    const s = this.state[engine];
    if (!s) return;
    s.totalCalls += 1;
    s.totalLatencyMs += Math.max(0, latencyMs);
    s.lastSuccessAt = new Date().toISOString();
  }

  public recordFailure(engine: EngineKey, error: unknown, latencyMs = 0): void {
    const s = this.state[engine];
    if (!s) return;
    s.totalCalls += 1;
    s.errorCount += 1;
    s.totalLatencyMs += Math.max(0, latencyMs);
    s.lastFailure = error instanceof Error ? error.message : String(error || "Unknown error");
    s.lastFailureAt = new Date().toISOString();
  }

  /**
   * Executes an engine operation inside an isolated fault boundary.
   * For Tier 2 (and optional Tier 1) failures, the error is captured and logged
   * while returning a graceful fallback so the Core Brain keeps talking.
   */
  public async runIsolated<T>(
    engine: EngineKey,
    fn: () => Promise<T> | T,
    fallback: T
  ): Promise<{ ok: boolean; value: T; degraded: boolean; error?: string; latencyMs: number }> {
    if (!this.isEnabled(engine)) {
      return {
        ok: false,
        value: fallback,
        degraded: true,
        error: `${ENGINE_DEFINITIONS[engine].label} engine is disabled by feature flag.`,
        latencyMs: 0,
      };
    }

    const started = Date.now();
    try {
      const value = await fn();
      const latencyMs = Date.now() - started;
      this.recordSuccess(engine, latencyMs);
      return { ok: true, value, degraded: false, latencyMs };
    } catch (error) {
      const latencyMs = Date.now() - started;
      this.recordFailure(engine, error, latencyMs);
      const message = error instanceof Error ? error.message : String(error || "Engine failure");
      return {
        ok: false,
        value: fallback,
        degraded: true,
        error: message,
        latencyMs,
      };
    }
  }

  public getEngineHealth(engine: EngineKey): EngineHealthRecord {
    const def = ENGINE_DEFINITIONS[engine];
    const s = this.state[engine];
    const errorRate = s.totalCalls > 0 ? Number((s.errorCount / s.totalCalls).toFixed(4)) : 0;
    const avgLatencyMs = s.totalCalls > 0 ? Math.round(s.totalLatencyMs / s.totalCalls) : 0;
    const status: EngineHealthRecord["status"] = !s.enabled
      ? "disabled"
      : s.errorCount > 0 && errorRate >= 0.2
        ? "degraded"
        : "healthy";
    return {
      engine: def.key,
      label: def.label,
      tier: def.tier,
      tierLabel: def.tierLabel,
      enabled: s.enabled,
      totalCalls: s.totalCalls,
      errorCount: s.errorCount,
      errorRate,
      avgLatencyMs,
      lastFailure: s.lastFailure,
      lastFailureAt: s.lastFailureAt,
      lastSuccessAt: s.lastSuccessAt,
      status,
    };
  }

  public getSnapshot(): {
    generatedAt: string;
    engines: EngineHealthRecord[];
    summary: {
      total: number;
      healthy: number;
      degraded: number;
      disabled: number;
      tier0Healthy: boolean;
    };
  } {
    const engines = (Object.keys(ENGINE_DEFINITIONS) as EngineKey[]).map((key) =>
      this.getEngineHealth(key)
    );
    return {
      generatedAt: new Date().toISOString(),
      engines,
      summary: {
        total: engines.length,
        healthy: engines.filter((e) => e.status === "healthy").length,
        degraded: engines.filter((e) => e.status === "degraded").length,
        disabled: engines.filter((e) => e.status === "disabled").length,
        tier0Healthy: engines.filter((e) => e.tier === 0).every((e) => e.status === "healthy"),
      },
    };
  }
}

export const engineHealthTracker = new EngineHealthTracker();
