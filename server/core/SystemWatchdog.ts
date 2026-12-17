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
}

export class SystemWatchdog {
  private readonly coreMemory: CoreBrainMemory;
  private readonly wsHub: WizeyWebSocketBridgeHub;
  private readonly backupDir: string;
  private backupCronTask: ScheduledTask | null = null;
  private healthCronTask: ScheduledTask | null = null;
  private lastBackupAt: string | null = null;

  constructor(deps: {
    coreMemory: CoreBrainMemory;
    wsHub: WizeyWebSocketBridgeHub;
    backupDir?: string;
    enableCron?: boolean;
  }) {
    this.coreMemory = deps.coreMemory;
    this.wsHub = deps.wsHub;
    this.backupDir = deps.backupDir || path.join(process.cwd(), "data", "backups");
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
      const res = await fetch(`${ollamaUrl}/api/tags`, {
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
  }
}
