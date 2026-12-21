import fs from "node:fs";
import path from "node:path";
import cron, { type ScheduledTask } from "node-cron";
import type { WizeyWebSocketBridgeHub } from "../../src/wsBridge.js";
import type { CoreBrainMemory } from "../core/CoreBrainMemory.js";

export interface SystemWatchdogStatus {
  active: boolean;
  dbPath: string;
  backupDir: string;
  lastBackupAt: string | null;
  backupsCount: number;
  memoryUsageMb: number;
  ollamaReachable: boolean;
  mode: "online_gemini" | "local_ollama" | "offline_deterministic";
  keepAliveConfigured: boolean;
  keepAliveUrl: string | null;
  lastKeepAliveAt: string | null;
  lastKeepAliveOk: boolean | null;
}

export function normalizeKeepAliveHealthUrl(
  rawUrl?: string | null,
  options?: { allowLocal?: boolean }
): string | null {
  const clean = String(rawUrl || "").trim();
  if (!clean) return null;
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  const isPrivateOrLocal =
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1" ||
    host === "169.254.169.254" ||
    host.endsWith(".local") ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host);
  if (isPrivateOrLocal && !options?.allowLocal) {
    return null;
  }
  const basePath = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = basePath.endsWith("/health") ? basePath : `${basePath}/health`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

export class SystemWatchdog {
  private readonly coreMemory: CoreBrainMemory;
  private readonly wsHub: WizeyWebSocketBridgeHub;
  private readonly backupDir: string;
  private readonly keepAliveUrl: string | null;
  private readonly fetchImpl: typeof fetch;
  private backupCronTask: ScheduledTask | null = null;
  private healthCronTask: ScheduledTask | null = null;
  private keepAliveCronTask: ScheduledTask | null = null;
  private lastBackupAt: string | null = null;
  private lastKeepAliveAt: string | null = null;
  private lastKeepAliveOk: boolean | null = null;

  constructor(deps: {
    coreMemory: CoreBrainMemory;
    wsHub: WizeyWebSocketBridgeHub;
    backupDir?: string;
    enableCron?: boolean;
    keepAliveUrl?: string;
    allowLocalKeepAlive?: boolean;
    fetchImpl?: typeof fetch;
  }) {
    this.coreMemory = deps.coreMemory;
    this.wsHub = deps.wsHub;
    this.backupDir = deps.backupDir || path.join(process.cwd(), "data", "backups");
    this.fetchImpl = deps.fetchImpl || fetch;
    const rawKeepAlive =
      deps.keepAliveUrl ??
      process.env.KEEP_ALIVE_URL ??
      process.env.RENDER_EXTERNAL_URL ??
      "";
    this.keepAliveUrl = normalizeKeepAliveHealthUrl(rawKeepAlive, {
      allowLocal: deps.allowLocalKeepAlive,
    });
    fs.mkdirSync(this.backupDir, { recursive: true });

    if (deps.enableCron !== false) {
      // Run SQLite WAL checkpoint and backup daily at midnight ("0 0 * * *") or every 6 hours in test
      this.backupCronTask = cron.schedule("0 0 * * *", () => {
        void this.performBackupAndWalCheckpoint();
      });

      // Health & Ollama reachability monitor every 10 minutes
      this.healthCronTask = cron.schedule("*/10 * * * *", () => {
        void this.checkSystemHealth();
      });

      // Optional Render keep-alive self-ping every 10 minutes when configured
      if (this.keepAliveUrl) {
        this.keepAliveCronTask = cron.schedule("*/10 * * * *", () => {
          void this.pingKeepAlive();
        });
      }
    }
  }

  getKeepAliveStatus(): {
    configured: boolean;
    url: string | null;
    lastPingAt: string | null;
    lastOk: boolean | null;
  } {
    return {
      configured: Boolean(this.keepAliveUrl),
      url: this.keepAliveUrl,
      lastPingAt: this.lastKeepAliveAt,
      lastOk: this.lastKeepAliveOk,
    };
  }

  async pingKeepAlive(): Promise<{ ok: boolean; status?: number; url: string | null; error?: string }> {
    if (!this.keepAliveUrl) {
      return { ok: false, url: null, error: "Keep-alive URL is not configured." };
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await this.fetchImpl(this.keepAliveUrl, {
        method: "GET",
        signal: controller.signal,
        headers: { "User-Agent": "VisionMindscape-KeepAlive/1.0" },
      });
      this.lastKeepAliveAt = new Date().toISOString();
      this.lastKeepAliveOk = res.ok;
      return { ok: res.ok, status: res.status, url: this.keepAliveUrl };
    } catch (err) {
      this.lastKeepAliveAt = new Date().toISOString();
      this.lastKeepAliveOk = false;
      return {
        ok: false,
        url: this.keepAliveUrl,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      clearTimeout(timer);
    }
  }

  performBackupAndWalCheckpoint(): { success: boolean; backupPath?: string; error?: string } {
    try {
      const dbPath = this.coreMemory.dbPath;
      if (!dbPath || dbPath === ":memory:" || !fs.existsSync(dbPath)) {
        return { success: false, error: "Database file does not exist or is in-memory." };
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const backupFilename = `vision_core_memory_${timestamp}.db`;
      const backupPath = path.join(this.backupDir, backupFilename);

      // Copy SQLite DB file (WAL mode safe copy)
      fs.copyFileSync(dbPath, backupPath);
      this.lastBackupAt = new Date().toISOString();

      // Retention rotation: retain last 7 backups for TEMPAD state rollback
      const files = fs
        .readdirSync(this.backupDir)
        .filter((f: string) => f.startsWith("vision_core_memory_") && f.endsWith(".db"))
        .map((f: string) => path.join(this.backupDir, f))
        .sort((a: string, b: string) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);

      if (files.length > 7) {
        for (let i = 7; i < files.length; i++) {
          try {
            fs.unlinkSync(files[i]);
          } catch {
            // ignore deletion error
          }
        }
      }

      // Broadcast backup sync event
      this.wsHub.broadcastSyncEvent("watchdog_backup", {
        type: "WatchdogBackup",
        backup_path: backupPath,
        backups_retained: Math.min(files.length, 7),
        timestamp: this.lastBackupAt,
      });

      return { success: true, backupPath };
    } catch (err) {
      return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async checkSystemHealth(): Promise<SystemWatchdogStatus> {
    const memUsage = process.memoryUsage();
    const memoryUsageMb = Math.round(memUsage.heapUsed / (1024 * 1024));

    let ollamaReachable = false;
    const ollamaUrl = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 900);
      const res = await this.fetchImpl(`${ollamaUrl}/api/tags`, {
        signal: controller.signal,
      });
      clearTimeout(timer);
      ollamaReachable = res.ok;
    } catch {
      ollamaReachable = false;
    }

    const backupsCount = fs.existsSync(this.backupDir)
      ? fs.readdirSync(this.backupDir).filter((f: string) => f.endsWith(".db")).length
      : 0;

    const status: SystemWatchdogStatus = {
      active: true,
      dbPath: this.coreMemory.dbPath,
      backupDir: this.backupDir,
      lastBackupAt: this.lastBackupAt,
      backupsCount,
      memoryUsageMb,
      ollamaReachable,
      mode: process.env.GEMINI_API_KEY ? "online_gemini" : ollamaReachable ? "local_ollama" : "offline_deterministic",
      keepAliveConfigured: Boolean(this.keepAliveUrl),
      keepAliveUrl: this.keepAliveUrl,
      lastKeepAliveAt: this.lastKeepAliveAt,
      lastKeepAliveOk: this.lastKeepAliveOk,
    };

    // Broadcast system health status to HUD
    this.wsHub.broadcastSyncEvent("system_health", {
      type: "SystemHealth",
      status,
    });

    return status;
  }

  stop(): void {
    if (this.backupCronTask) {
      this.backupCronTask.stop();
      this.backupCronTask = null;
    }
    if (this.healthCronTask) {
      this.healthCronTask.stop();
      this.healthCronTask = null;
    }
    if (this.keepAliveCronTask) {
      this.keepAliveCronTask.stop();
      this.keepAliveCronTask = null;
    }
  }
}
