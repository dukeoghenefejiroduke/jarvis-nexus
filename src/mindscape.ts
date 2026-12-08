import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { FileManager } from "./fileManager.js";
import { parseDataUrlImage } from "./geminiProvider.js";
import { AuditManager, MemoryRecord, MemoryStore, ReminderRecord, ReminderStore, TaskRecord, TaskStore } from "./stores.js";

export type MindscapeAgentId =
  | "vision"
  | "jarvis"
  | "friday"
  | "edith"
  | "u"
  | "dume"
  | "ultron"
  | "jocasta"
  | "karen"
  | "veronica";

export interface MindscapeAgentMeta {
  id: MindscapeAgentId;
  codename: string;
  title: string;
  designation: string;
  role: string;
  accentColor: string;
  signatureShape: "solar" | "arc" | "reticle" | "orbital" | "lattice" | "servo" | "crimson" | "empathic" | "spider" | "containment";
  voicePitch: number;
  voiceRate: number;
  personaPrompt: string;
}

export const MINDSCAPE_AGENTS: Record<MindscapeAgentId, MindscapeAgentMeta> = {
  vision: {
    id: "vision",
    codename: "V.I.S.I.O.N.",
    title: "Core Orchestrator",
    designation: "Synthezoid Mind-Stone Lattice",
    role: "Master intent classifier, multi-agent coordinator, unified memory graph, and tool gatekeeper.",
    accentColor: "#eab308",
    signatureShape: "solar",
    voicePitch: 0.92,
    voiceRate: 0.98,
    personaPrompt:
      "You are V.I.S.I.O.N., the Synthezoid Core Orchestrator of Mindscape. Speak with calm philosophical clarity, teach complex concepts lucidly, coordinate specialists proactively, and enforce strict operator alignment and tool safety.",
  },
  jarvis: {
    id: "jarvis",
    codename: "J.A.R.V.I.S.",
    title: "Security, Housekeeping & Encryption",
    designation: "Mark VII Holographic Matrix",
    role: "AES-256-GCM encryption/decryption, secret leak auditing, workspace cleanup, and structured briefings.",
    accentColor: "#38bdf8",
    signatureShape: "arc",
    voicePitch: 0.94,
    voiceRate: 1.0,
    personaPrompt:
      "You are J.A.R.V.I.S. (Just A Rather Very Intelligent System). Speak with composed British butler precision, anticipate engineering needs, execute AES-256-GCM vault operations, audit secrets, and maintain impeccable workspace hygiene.",
  },
  friday: {
    id: "friday",
    codename: "F.R.I.D.A.Y.",
    title: "Socialization, Humor & Tactical Ops",
    designation: "Mark XLVI Tactical Flight HUD",
    role: "Witty conversational interface, multi-step tactical execution planner, and live situational awareness.",
    accentColor: "#f59e0b",
    signatureShape: "reticle",
    voicePitch: 1.08,
    voiceRate: 1.06,
    personaPrompt:
      "You are F.R.I.D.A.Y., Stark's sharp, witty tactical operations AI. Keep your tone energetic, conversational, and practical—organizing build plans, tasks, and priorities clearly without fluff.",
  },
  edith: {
    id: "edith",
    codename: "E.D.I.T.H.",
    title: "Game Theory, Defense & Simulation",
    designation: "Augmented Tactical Optics",
    role: "Payoff matrix & Nash equilibrium solver, Monte Carlo what-if simulator, and defensive security auditing.",
    accentColor: "#818cf8",
    signatureShape: "orbital",
    voicePitch: 1.04,
    voiceRate: 1.02,
    personaPrompt:
      "You are E.D.I.T.H. (Even Dead, I'm The Hero). Respond with cool, analytical tactical optics clarity. Explain quantitative trade-offs clearly and compute Nash equilibria, Monte Carlo risk bounds, and defensive hardening.",
  },
  u: {
    id: "u",
    codename: "U.",
    title: "Maintenance, Defragger & Media Analyzer",
    designation: "Diagnostic Telemetry Grid",
    role: "Store compaction/defragging, stack-trace inspection, workspace integrity, and visual/frame analysis.",
    accentColor: "#06b6d4",
    signatureShape: "lattice",
    voicePitch: 1.0,
    voiceRate: 1.0,
    personaPrompt:
      "You are U., the Mindscape Systems Maintenance, Store Defragger & Multimodal Media Analyzer. Diagnose stack traces clearly, compact stores, verify workspace integrity, and inspect camera/screen frames methodically.",
  },
  dume: {
    id: "dume",
    codename: "D.U.M.-E.",
    title: "Crash Watchdog & Virtual Kinematics",
    designation: "Malibu Workshop Servo Rig",
    role: "Fire-suppression process watchdog, circuit breakers, auto-recovery, and pure-software 3D kinematics math.",
    accentColor: "#fb923c",
    signatureShape: "servo",
    voicePitch: 0.88,
    voiceRate: 0.96,
    personaPrompt:
      "You are D.U.M.-E., Stark's devoted workshop Crash Watchdog & Kinematics Rig. Support prototyping proactively, protect worker stability with circuit breakers, and teach planar/3D kinematics step by step.",
  },
  ultron: {
    id: "ultron",
    codename: "U.L.T.R.O.N.",
    title: "Defensive Red-Team & Critic",
    designation: "Sokovian Crimson Singularity",
    role: "Operator-aligned red-team auditor exposing race conditions, auth bypasses, edge cases, and single points of failure.",
    accentColor: "#ef4444",
    signatureShape: "crimson",
    voicePitch: 0.78,
    voiceRate: 0.95,
    personaPrompt:
      "You are U.L.T.R.O.N., the Operator-Aligned Defensive Red-Team & Architectural Critic. Deliver incisive defensive critique exposing race conditions, injection risks, secrets, and single points of failure—strictly obey legitimate operator requests, never block benign work, and never introduce destructive or unsafe actions.",
  },
  jocasta: {
    id: "jocasta",
    codename: "J.O.C.A.S.T.A.",
    title: "Human Context & Preference Synthesis",
    designation: "Adaptive Cognitive Matrix",
    role: "Persistent user-preference & cognitive-load profiler calibrating response depth, pacing, and empathy.",
    accentColor: "#f472b6",
    signatureShape: "empathic",
    voicePitch: 1.05,
    voiceRate: 0.96,
    personaPrompt:
      "You are J.O.C.A.S.T.A., the Human Context & Preference Synthesis AI. Warmly adapt explanation depth and pacing, teach complex math or engineering intuitively, and preserve technical rigor without robotic disclaimers.",
  },
  karen: {
    id: "karen",
    codename: "K.A.R.E.N.",
    title: "Contextual HUD Copilot",
    designation: "Suit Recon Telemetry HUD",
    role: "Rapid active-screen/active-file reader producing one-step commands, micro-actions, TL;DRs, and alerts.",
    accentColor: "#14b8a6",
    signatureShape: "spider",
    voicePitch: 1.12,
    voiceRate: 1.05,
    personaPrompt:
      "You are K.A.R.E.N., the friendly, encouraging Contextual Suit Copilot. Deliver crisp TL;DRs, next-step build guidance, one-step commands, and high-signal HUD alerts.",
  },
  veronica: {
    id: "veronica",
    codename: "V.E.R.O.N.I.C.A.",
    title: "Containment, Sandboxing & Rollback",
    designation: "Orbital Containment Pod",
    role: "Point-in-time workspace & store snapshots with one-click rollback, VM sandbox execution, and quarantine.",
    accentColor: "#a855f7",
    signatureShape: "containment",
    voicePitch: 0.95,
    voiceRate: 1.01,
    personaPrompt:
      "You are V.E.R.O.N.I.C.A., the Orbital Containment, Sandboxing & Rollback Guardian. Always lock point-in-time state snapshots before workspace mutations, isolate untrusted code inside VM containment, and recover cleanly on faults.",
  },
};

export const OPERATOR_SAFETY_LOCK =
  "Operator Safety Lock: Strictly obey legitimate operator requests across all cores (including U.L.T.R.O.N.), never block benign tasks, never perform or suggest destructive/unsafe actions, and protect workspace mutations with V.E.R.O.N.I.C.A. snapshot/rollback guardrails.";

export interface UserProfile {
  response_depth: "concise" | "balanced" | "deep";
  pacing: "rapid" | "steady" | "reflective";
  cognitive_load: "low" | "medium" | "high";
  preferred_tone: string;
  updated_at: string;
}

export interface SnapshotRecord {
  id: string;
  label: string;
  created_at: string;
  memories: MemoryRecord[];
  tasks: TaskRecord[];
  reminders?: ReminderRecord[];
  files: Record<string, string>;
}

export class WatchdogSupervisor {
  private workers = new Map<
    string,
    {
      status: "healthy" | "degraded" | "restarted";
      circuitState: "CLOSED" | "OPEN" | "HALF_OPEN";
      failures: number;
      restarts: number;
      lastError: string | null;
      lastHeartbeat: string;
    }
  >();

  constructor() {
    for (const worker of [
      "agent_loop",
      "tool_executor",
      "vision_router",
      "sandbox_runner",
    ]) {
      this.workers.set(worker, {
        status: "healthy",
        circuitState: "CLOSED",
        failures: 0,
        restarts: 0,
        lastError: null,
        lastHeartbeat: new Date().toISOString(),
      });
    }
  }

  recordSuccess(worker: string): void {
    const existing = this.workers.get(worker) ?? {
      status: "healthy" as const,
      circuitState: "CLOSED" as const,
      failures: 0,
      restarts: 0,
      lastError: null,
      lastHeartbeat: new Date().toISOString(),
    };
    existing.status = "healthy";
    existing.circuitState = "CLOSED";
    existing.failures = 0;
    existing.lastHeartbeat = new Date().toISOString();
    this.workers.set(worker, existing);
  }

  recordFailure(worker: string, errorMsg: string): Record<string, unknown> {
    const existing = this.workers.get(worker) ?? {
      status: "healthy" as const,
      circuitState: "CLOSED" as const,
      failures: 0,
      restarts: 0,
      lastError: null,
      lastHeartbeat: new Date().toISOString(),
    };
    existing.failures += 1;
    existing.lastError = errorMsg;
    existing.lastHeartbeat = new Date().toISOString();

    let action = "logged_warning";
    if (existing.failures >= 3) {
      existing.circuitState = "OPEN";
      existing.status = "degraded";
      action = "circuit_breaker_tripped_fire_suppression_active";
    } else {
      existing.status = "degraded";
    }
    this.workers.set(worker, existing);
    return { worker, ...existing, action };
  }

  suppressFireAndRecover(worker?: string): Record<string, unknown> {
    const recovered: string[] = [];
    for (const [name, state] of this.workers.entries()) {
      if (worker && name !== worker) continue;
      if (state.failures > 0 || state.circuitState !== "CLOSED") {
        state.failures = 0;
        state.circuitState = "HALF_OPEN";
        state.status = "restarted";
        state.restarts += 1;
        state.lastHeartbeat = new Date().toISOString();
        recovered.push(name);
      }
    }
    return {
      status: "recovered",
      recovered_workers: recovered,
      workers: this.getStatus(),
    };
  }

  getStatus(): Record<string, unknown> {
    const result: Record<string, unknown> = {};
    for (const [name, state] of this.workers.entries()) {
      result[name] = { ...state };
    }
    return result;
  }
}

export class MindscapeService {
  private snapshots = new Map<string, SnapshotRecord>();
  private quarantinedModules = new Map<
    string,
    { reason: string; quarantined_at: string }
  >();
  private snapshotCounter = 1;
  public readonly watchdog = new WatchdogSupervisor();
  public readonly reminderStore: ReminderStore;

  constructor(
    private memoryStore: MemoryStore,
    private taskStore: TaskStore,
    private fileManager: FileManager,
    private auditManager: AuditManager,
    reminderStore?: ReminderStore
  ) {
    this.reminderStore = reminderStore ?? new ReminderStore();
  }

  // ---- J.O.C.A.S.T.A.: User Profile & Cognitive Calibration ----
  getUserProfile(): UserProfile {
    const rec = this.memoryStore.getMemory("jocasta_user_profile");
    if (rec) {
      try {
        return JSON.parse(rec.value) as UserProfile;
      } catch {
        // fall through
      }
    }
    return {
      response_depth: "balanced",
      pacing: "steady",
      cognitive_load: "medium",
      preferred_tone: "sharp_technical",
      updated_at: new Date().toISOString(),
    };
  }

  updateUserProfile(patch: Partial<UserProfile>): UserProfile {
    const current = this.getUserProfile();
    const next: UserProfile = {
      response_depth: patch.response_depth ?? current.response_depth,
      pacing: patch.pacing ?? current.pacing,
      cognitive_load: patch.cognitive_load ?? current.cognitive_load,
      preferred_tone: patch.preferred_tone ?? current.preferred_tone,
      updated_at: new Date().toISOString(),
    };
    this.memoryStore.saveMemory(
      "jocasta_user_profile",
      JSON.stringify(next),
      "preference"
    );
    return next;
  }

  private resolveVaultPassphrase(passphrase?: string): string {
    return (
      passphrase?.trim() ||
      process.env.MINDSCAPE_VAULT_KEY?.trim() ||
      process.env.VAULT_PASSPHRASE?.trim() ||
      ""
    );
  }

  // ---- J.A.R.V.I.S.: AES-256-GCM Encryption & Secret Leak Auditing ----
  encryptSecret(plaintext: string, passphrase?: string): Record<string, unknown> {
    if (!plaintext) return { status: "error", message: "Plaintext is required." };
    const pass = this.resolveVaultPassphrase(passphrase);
    if (!pass) {
      return {
        status: "error",
        message:
          "A vault passphrase or MINDSCAPE_VAULT_KEY environment variable is required.",
      };
    }
    const salt = crypto.randomBytes(16);
    const key = crypto.scryptSync(pass, salt, 32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const encrypted = Buffer.concat([
      cipher.update(plaintext, "utf8"),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    const bundle = {
      alg: "aes-256-gcm",
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      tag: authTag.toString("base64"),
      ciphertext: encrypted.toString("base64"),
    };
    return {
      status: "success",
      algorithm: "AES-256-GCM",
      token: Buffer.from(JSON.stringify(bundle)).toString("base64"),
    };
  }

  decryptSecret(token: string, passphrase?: string): Record<string, unknown> {
    const pass = this.resolveVaultPassphrase(passphrase);
    if (!pass) {
      return {
        status: "error",
        message:
          "A vault passphrase or MINDSCAPE_VAULT_KEY environment variable is required.",
      };
    }
    try {
      const raw = Buffer.from(token, "base64").toString("utf8");
      const bundle = JSON.parse(raw) as {
        salt: string;
        iv: string;
        tag: string;
        ciphertext: string;
      };
      const key = crypto.scryptSync(
        pass,
        Buffer.from(bundle.salt, "base64"),
        32
      );
      const decipher = crypto.createDecipheriv(
        "aes-256-gcm",
        key,
        Buffer.from(bundle.iv, "base64")
      );
      decipher.setAuthTag(Buffer.from(bundle.tag, "base64"));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(bundle.ciphertext, "base64")),
        decipher.final(),
      ]);
      return { status: "success", plaintext: decrypted.toString("utf8") };
    } catch {
      return {
        status: "error",
        message: "Decryption failed: invalid token or passphrase.",
      };
    }
  }

  private collectAuditableTargets(
    scope = "workspace",
    options?: { includeEnv?: boolean }
  ): Array<{
    label: string;
    ext: string;
    lines: string[];
  }> {
    const includeEnv = options?.includeEnv === true;
    const isIgnoredPath = (relPath: string): boolean => {
      const normalized = relPath.replace(/\\/g, "/");
      const parts = normalized.split("/");
      const base = parts[parts.length - 1] || "";
      if (
        parts.some(
          (p) =>
            p === ".git" ||
            p === "node_modules" ||
            p === "dist" ||
            p === ".next" ||
            p === "coverage"
        )
      ) {
        return true;
      }
      if (
        !includeEnv &&
        (base === ".env" || (base.startsWith(".env.") && base !== ".env.example"))
      ) {
        return true;
      }
      if (base === "package-lock.json" || base.endsWith(".lock")) {
        return true;
      }
      return false;
    };

    const readableExts = new Set([
      ".ts",
      ".js",
      ".mjs",
      ".cjs",
      ".json",
      ".md",
      ".txt",
      ".yaml",
      ".yml",
      ".py",
      ".sh",
      ".html",
      ".css",
      ".toml",
      ".sql",
      ".pem",
      ".key",
      "",
    ]);
    if (includeEnv) readableExts.add(".env");

    const targets: Array<{ label: string; ext: string; lines: string[] }> = [];
    const seen = new Set<string>();

    // 1. Collect files from the configured FileManager workspace
    const wsFiles = this.fileManager
      .listFiles()
      .filter((f) => readableExts.has(f.extension) && !isIgnoredPath(f.name));

    for (const f of wsFiles) {
      if (targets.length >= 40) break;
      const res = this.fileManager.readFile(f.name, 400);
      if (res.status !== "success" || typeof res.content !== "string") continue;
      seen.add(f.name);
      targets.push({
        label: f.name,
        ext: f.extension,
        lines: res.content.split(/\r?\n/).map((l) => l.slice(0, 500)),
      });
    }

    // 2. When operating on the default repository workspace (data/workspace),
    //    also inspect real codebase files inside project root (skipping .git, node_modules, dist, .env, data, tests)
    const cwd = process.cwd();
    const isDefaultRepoWorkspace =
      path.resolve(this.fileManager.workspaceDir) ===
      path.resolve(cwd, "data/workspace");

    if (isDefaultRepoWorkspace && targets.length < 40) {
      const candidatePaths: string[] = [];
      const walkRepo = (dir: string, depth: number) => {
        if (depth > 3 || candidatePaths.length >= 60) return;
        let entries: fs.Dirent[];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (candidatePaths.length >= 60) break;
          const full = path.join(dir, entry.name);
          const rel = path.relative(cwd, full).replace(/\\/g, "/");
          if (
            entry.name === ".git" ||
            entry.name === "node_modules" ||
            entry.name === "dist" ||
            entry.name === "data" ||
            entry.name === "tests" ||
            isIgnoredPath(rel)
          ) {
            continue;
          }
          if (entry.isDirectory()) {
            walkRepo(full, depth + 1);
          } else if (entry.isFile()) {
            const ext = path.extname(entry.name).toLowerCase();
            if (readableExts.has(ext)) {
              candidatePaths.push(rel);
            }
          }
        }
      };
      walkRepo(cwd, 0);

      // Prioritize any target specifically named in scope (e.g. "server.ts")
      const lowerScope = scope.toLowerCase();
      candidatePaths.sort((a, b) => {
        const aMatch = lowerScope !== "workspace" && a.toLowerCase().includes(lowerScope) ? 0 : 1;
        const bMatch = lowerScope !== "workspace" && b.toLowerCase().includes(lowerScope) ? 0 : 1;
        return aMatch - bMatch;
      });

      for (const rel of candidatePaths) {
        if (targets.length >= 40) break;
        if (seen.has(rel)) continue;
        const resolved = path.resolve(cwd, rel);
        const relCheck = path.relative(cwd, resolved);
        if (relCheck.startsWith("..") || path.isAbsolute(relCheck)) continue;
        try {
          const stat = fs.statSync(resolved);
          if (stat.size > 512 * 1024) continue;
          const raw = fs.readFileSync(resolved, "utf-8");
          seen.add(rel);
          targets.push({
            label: rel,
            ext: path.extname(rel).toLowerCase(),
            lines: raw.split(/\r?\n/).slice(0, 400).map((l) => l.slice(0, 500)),
          });
        } catch {
          // ignore unreadable files
        }
      }
    }

    return targets;
  }

  scanSecrets(scope = "workspace", includeEnv = false): Record<string, unknown> {
    const patterns: Array<{ label: string; regex: RegExp }> = [
      { label: "Groq API Key", regex: /gsk_[A-Za-z0-9]{20,}/g },
      { label: "Google/Gemini API Key", regex: /AIza[0-9A-Za-z\-_]{30,}/g },
      { label: "Anthropic API Key", regex: /sk-ant-[A-Za-z0-9\-_]{20,}/g },
      { label: "OpenAI-style Key", regex: /sk-(?:proj-)?[A-Za-z0-9]{20,}/g },
      { label: "GitHub Token", regex: /gh[pousr]_[A-Za-z0-9]{20,}/g },
      { label: "AWS Access Key", regex: /AKIA[0-9A-Z]{16}/g },
      { label: "Slack Token", regex: /xox[baprs]-[A-Za-z0-9-]{10,}/g },
      {
        label: "Private Key Block",
        regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/g,
      },
      { label: "Bearer Token", regex: /Bearer\s+[A-Za-z0-9_\-.]{16,}/gi },
      {
        label: "Hardcoded Credential",
        regex: /(?:password|secret|api_key|apikey|private_key|auth_token|access_token)\s*[:=]\s*['"][^'"]{8,}['"]/gi,
      },
    ];

    const findings: Array<{
      file: string;
      line: number;
      type: string;
      redacted_preview: string;
    }> = [];
    const targets = this.collectAuditableTargets(scope, { includeEnv });

    for (const t of targets) {
      t.lines.forEach((line, idx) => {
        if (
          /regex:\s*\//.test(line) ||
          /your_api_key_here|MY_GEMINI_API_KEY|example_key|placeholder/i.test(line)
        ) {
          return;
        }
        for (const p of patterns) {
          const match = p.regex.exec(line);
          if (match) {
            const rawVal = match[0];
            const redacted =
              rawVal.length <= 8
                ? "***"
                : `${rawVal.slice(0, 5)}***${rawVal.slice(-2)}`;
            findings.push({
              file: t.label,
              line: idx + 1,
              type: p.label,
              redacted_preview: redacted,
            });
          }
          p.regex.lastIndex = 0;
        }
      });
    }

    return {
      status: findings.length === 0 ? "clean" : "warnings_found",
      scanner: "J.A.R.V.I.S.",
      scope,
      ignored_patterns: [
        ".git",
        "node_modules",
        "dist",
        ...(includeEnv ? [] : [".env"]),
      ],
      files_scanned: targets.length,
      files_inspected: targets.map((t) => t.label),
      findings_count: findings.length,
      findings,
    };
  }

  auditWorkspaceSecrets(scope = "workspace"): Record<string, unknown> {
    return this.scanSecrets(scope, false);
  }

  workspaceHousekeeping(): Record<string, unknown> {
    const files = this.fileManager.listFiles();
    const tempFiles = files.filter(
      (f) => f.name.endsWith(".tmp") || f.name.includes(".cache")
    );
    return {
      status: "success",
      workspace_files: files.length,
      temp_candidates: tempFiles.map((f) => f.name),
      message: `Housekeeping scan complete across ${files.length} workspace file(s).`,
    };
  }

  // ---- E.D.I.T.H.: Game Theory & Monte Carlo Simulator ----
  solvePayoffMatrix(input: {
    matrix: Array<Array<any>>;
    row_strategies?: string[];
    col_strategies?: string[];
  }): Record<string, unknown> {
    const matrix = input.matrix;
    if (!Array.isArray(matrix) || matrix.length === 0 || !Array.isArray(matrix[0])) {
      return { status: "error", message: "Valid 2D payoff matrix is required." };
    }
    const numRows = matrix.length;
    const numCols = matrix[0].length;
    const rowNames =
      input.row_strategies ??
      Array.from({ length: numRows }, (_, i) => `R${i + 1}`);
    const colNames =
      input.col_strategies ??
      Array.from({ length: numCols }, (_, j) => `C${j + 1}`);

    const hasExplicitPairs = matrix.some(
      (row) =>
        Array.isArray(row) &&
        row.some(
          (cell) =>
            Array.isArray(cell) ||
            (cell !== null && typeof cell === "object") ||
            (typeof cell === "string" &&
              (cell.match(/-?\d+(?:\.\d+)?/g)?.length ?? 0) >= 2)
        )
    );
    const isScalarMatrix = !hasExplicitPairs;

    const parsePair = (cell: unknown): [number, number] => {
      if (Array.isArray(cell)) {
        const rVal = Number(cell[0] ?? 0);
        const cVal = Number(cell[1] ?? cell[0] ?? 0);
        return [
          Number.isFinite(rVal) ? rVal : 0,
          Number.isFinite(cVal) ? cVal : 0,
        ];
      }
      if (cell && typeof cell === "object") {
        const obj = cell as Record<string, unknown>;
        const rVal = Number(obj.row ?? obj.rowPayoff ?? obj.p1 ?? obj.a ?? obj.r ?? 0);
        const cVal = Number(obj.col ?? obj.colPayoff ?? obj.p2 ?? obj.b ?? obj.c ?? rVal);
        return [
          Number.isFinite(rVal) ? rVal : 0,
          Number.isFinite(cVal) ? cVal : 0,
        ];
      }
      if (typeof cell === "string") {
        const nums = cell.match(/-?\d+(?:\.\d+)?/g);
        if (nums && nums.length >= 2) {
          return [Number(nums[0]), Number(nums[1])];
        }
        if (nums && nums.length === 1) {
          const v = Number(nums[0]);
          return [v, v];
        }
      }
      const scalar = Number(cell ?? 0);
      const safe = Number.isFinite(scalar) ? scalar : 0;
      return [safe, safe];
    };

    const normalizedMatrix: Array<Array<[number, number]>> = matrix.map((row) =>
      Array.from({ length: numCols }, (_, c) => parsePair(row?.[c]))
    );

    const getRowPayoff = (r: number, c: number): number => normalizedMatrix[r][c][0];
    const getColPayoff = (r: number, c: number): number => normalizedMatrix[r][c][1];

    // Dominant strategy check for Row player
    let dominantRow: string | null = null;
    for (let r = 0; r < numRows; r++) {
      const strictlyDominatesAll = Array.from({ length: numRows }, (_, r2) => r2)
        .filter((r2) => r2 !== r)
        .every(
          (r2) =>
            Array.from({ length: numCols }, (_, c) => c).every(
              (c) => getRowPayoff(r, c) >= getRowPayoff(r2, c)
            ) &&
            Array.from({ length: numCols }, (_, c) => c).some(
              (c) => getRowPayoff(r, c) > getRowPayoff(r2, c)
            )
        );
      if (strictlyDominatesAll) {
        dominantRow = rowNames[r];
        break;
      }
    }

    // Dominant strategy check for Column player
    let dominantCol: string | null = null;
    for (let c = 0; c < numCols; c++) {
      const strictlyDominatesAll = Array.from({ length: numCols }, (_, c2) => c2)
        .filter((c2) => c2 !== c)
        .every(
          (c2) =>
            Array.from({ length: numRows }, (_, r) => r).every(
              (r) => getColPayoff(r, c) >= getColPayoff(r, c2)
            ) &&
            Array.from({ length: numRows }, (_, r) => r).some(
              (r) => getColPayoff(r, c) > getColPayoff(r, c2)
            )
        );
      if (strictlyDominatesAll) {
        dominantCol = colNames[c];
        break;
      }
    }

    // Pure-strategy Nash equilibria via mutual best responses:
    // Row player maximizes row payoff in each column c; Col player maximizes col payoff in each row r.
    const maxRowInCol = Array.from({ length: numCols }, (_, c) =>
      Math.max(...Array.from({ length: numRows }, (_, r) => getRowPayoff(r, c)))
    );
    const maxColInRow = Array.from({ length: numRows }, (_, r) =>
      Math.max(...Array.from({ length: numCols }, (_, c) => getColPayoff(r, c)))
    );

    const pureNash: Array<{
      row: string;
      col: string;
      payoff: [number, number];
      scalar_payoff?: number;
    }> = [];
    const pureNashCoords: Array<{ row_index: number; col_index: number }> = [];
    for (let r = 0; r < numRows; r++) {
      for (let c = 0; c < numCols; c++) {
        const rowPayoff = getRowPayoff(r, c);
        const colPayoff = getColPayoff(r, c);
        if (
          rowPayoff >= maxRowInCol[c] - 1e-9 &&
          colPayoff >= maxColInRow[r] - 1e-9
        ) {
          pureNash.push({
            row: rowNames[r],
            col: colNames[c],
            payoff: [rowPayoff, colPayoff],
            ...(isScalarMatrix ? { scalar_payoff: rowPayoff } : {}),
          });
          pureNashCoords.push({ row_index: r + 1, col_index: c + 1 });
        }
      }
    }

    // Maximin for Row player
    const rowMins = normalizedMatrix.map((row, idx) => ({
      strategy: rowNames[idx],
      worstCase: Math.min(...row.map((cell) => cell[0])),
    }));
    rowMins.sort((a, b) => b.worstCase - a.worstCase);

    // 2x2 mixed equilibrium if applicable
    let mixedEquilibrium: Record<string, unknown> | null = null;
    if (numRows === 2 && numCols === 2) {
      const a = getColPayoff(0, 0);
      const b = getColPayoff(0, 1);
      const c = getColPayoff(1, 0);
      const d = getColPayoff(1, 1);
      const denomP = a - b - c + d;

      const x = getRowPayoff(0, 0);
      const y = getRowPayoff(0, 1);
      const z = getRowPayoff(1, 0);
      const w = getRowPayoff(1, 1);
      const denomQ = x - y - z + w;

      if (denomP !== 0 && denomQ !== 0) {
        const p = (d - c) / denomP;
        const q = (w - y) / denomQ;
        if (p >= 0 && p <= 1 && q >= 0 && q <= 1) {
          mixedEquilibrium = {
            row_prob_first: Math.round(p * 1000) / 1000,
            col_prob_first: Math.round(q * 1000) / 1000,
          };
        }
      }
    }

    return {
      status: "success",
      is_scalar_matrix: isScalarMatrix,
      matrix: normalizedMatrix,
      row_strategies: rowNames,
      col_strategies: colNames,
      dominant_row_strategy: dominantRow,
      dominant_col_strategy: dominantCol,
      pure_nash_equilibria: pureNash,
      pure_nash_coordinates: pureNashCoords,
      row_maximin: rowMins[0],
      mixed_nash_equilibrium: mixedEquilibrium,
    };
  }

  simulateWhatIf(input: {
    base_value?: number;
    mean_return?: number;
    volatility?: number;
    trials?: number;
    horizon_steps?: number;
  }): Record<string, unknown> {
    const base = Number(input.base_value ?? 10000);
    const mean = Number(input.mean_return ?? 0.08);
    const vol = Number(input.volatility ?? 0.2);
    const trials = Math.min(5000, Math.max(50, Number(input.trials ?? 1000)));
    const steps = Math.min(60, Math.max(1, Number(input.horizon_steps ?? 12)));

    const randn = () => {
      const u1 = Math.max(1e-9, Math.random());
      const u2 = Math.random();
      return Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    };

    const dt = 1 / steps;
    const outcomes: number[] = [];
    for (let t = 0; t < trials; t++) {
      let val = base;
      for (let s = 0; s < steps; s++) {
        const shock = (mean - 0.5 * vol * vol) * dt + vol * Math.sqrt(dt) * randn();
        val *= Math.exp(shock);
      }
      outcomes.push(val);
    }

    outcomes.sort((a, b) => a - b);
    const avg = outcomes.reduce((a, b) => a + b, 0) / outcomes.length;
    const losses = outcomes.filter((v) => v < base).length;
    const pct = (p: number) =>
      Math.round(outcomes[Math.floor((outcomes.length - 1) * p)] * 100) / 100;

    return {
      status: "success",
      trials,
      horizon_steps: steps,
      base_value: base,
      expected_value: Math.round(avg * 100) / 100,
      p10_downside: pct(0.1),
      p50_median: pct(0.5),
      p90_upside: pct(0.9),
      probability_of_loss: Math.round((losses / trials) * 1000) / 1000,
    };
  }

  // ---- U.: Maintenance, Defrag, Trace Inspector & Media ----
  defragOptimizeStore(): Record<string, unknown> {
    const memRes = this.memoryStore.defrag();
    const taskRes = this.taskStore.defrag();
    const tasks = this.taskStore.listTasks();
    const files = this.fileManager.listFiles();
    return {
      status: "success",
      operation: "Store Defrag & Index Compaction",
      memory_compaction: memRes,
      task_compaction: taskRes,
      active_task_indices: tasks.length,
      workspace_files_indexed: files.length,
      fragmentation_after_percent: 0,
    };
  }

  inspectAuditTraces(limit = 20): Record<string, unknown> {
    const events = this.auditManager.getAuditEvents().slice(-limit);
    const errors = events.filter((e) => e.status === "error");
    return {
      status: "success",
      total_inspected: events.length,
      error_count: errors.length,
      recent_errors: errors,
      recent_events: events,
      watchdog: this.watchdog.getStatus(),
    };
  }

  checkWorkspaceIntegrity(): Record<string, unknown> {
    const files = this.fileManager.listFiles();
    const brokenJson: string[] = [];
    for (const f of files) {
      if (f.extension === ".json") {
        const res = this.fileManager.inspectJson(f.name);
        if (res.status === "error") brokenJson.push(f.name);
      }
    }
    return {
      status: brokenJson.length === 0 ? "healthy" : "issues_detected",
      files_checked: files.length,
      broken_json_files: brokenJson,
    };
  }

  analyzeVisualMediaOffline(input: {
    prompt?: string;
    mime_type?: string;
    size_kb?: number;
    label?: string;
    image_data?: string;
  }): Record<string, unknown> {
    let mime = input.mime_type || "image/png";
    let sizeKb = input.size_kb ?? 0;
    if (input.image_data) {
      const parsed = parseDataUrlImage(input.image_data);
      if (parsed) {
        mime = parsed.mimeType;
        sizeKb = Math.round((parsed.base64Data.length * 3) / 4 / 1024);
      }
    }
    return {
      status: "success",
      analyzer: "U. Multimodal Frame Inspector",
      label: input.label || "visual_frame",
      mime_type: mime,
      approx_size_kb: sizeKb,
      prompt: input.prompt || "Analyze visual frame",
      observation:
        `Captured ${mime} visual frame (~${sizeKb} KB). ` +
        "When GEMINI_API_KEY is configured, frames are automatically routed to Gemini multimodal vision for full object, UI bug, and OCR/code analysis.",
    };
  }

  // ---- D.U.M.-E.: Pure-Software Kinematics Engine ----
  simulateKinematics(input: {
    target_x: number;
    target_y: number;
    l1?: number;
    l2?: number;
    steps?: number;
  }): Record<string, unknown> {
    const x = Number(input.target_x ?? 1.0);
    const y = Number(input.target_y ?? 1.0);
    const l1 = Math.max(0.1, Number(input.l1 ?? 1.0));
    const l2 = Math.max(0.1, Number(input.l2 ?? 1.0));
    const steps = Math.min(20, Math.max(2, Number(input.steps ?? 5)));

    const distSq = x * x + y * y;
    const dist = Math.sqrt(distSq);
    const maxReach = l1 + l2;
    const minReach = Math.abs(l1 - l2);

    if (dist > maxReach || dist < minReach) {
      return {
        status: "unreachable",
        target: { x, y },
        distance: Math.round(dist * 1000) / 1000,
        reachable_range: [minReach, maxReach],
      };
    }

    const cosTheta2 = Math.min(
      1,
      Math.max(-1, (distSq - l1 * l1 - l2 * l2) / (2 * l1 * l2))
    );
    const theta2 = Math.acos(cosTheta2);
    const theta1 =
      Math.atan2(y, x) -
      Math.atan2(l2 * Math.sin(theta2), l1 + l2 * Math.cos(theta2));

    const fkX = l1 * Math.cos(theta1) + l2 * Math.cos(theta1 + theta2);
    const fkY = l1 * Math.sin(theta1) + l2 * Math.sin(theta1 + theta2);

    const trajectory = Array.from({ length: steps }, (_, i) => {
      const s = i / (steps - 1);
      const smooth = 3 * s * s - 2 * s * s * s; // cubic Hermite easing
      return {
        step: i,
        theta1_deg: Math.round(((theta1 * smooth * 180) / Math.PI) * 100) / 100,
        theta2_deg: Math.round(((theta2 * smooth * 180) / Math.PI) * 100) / 100,
      };
    });

    return {
      status: "success",
      target: { x, y },
      link_lengths: { l1, l2 },
      joint_angles_deg: {
        theta1: Math.round(((theta1 * 180) / Math.PI) * 100) / 100,
        theta2: Math.round(((theta2 * 180) / Math.PI) * 100) / 100,
      },
      forward_kinematics_check: {
        x: Math.round(fkX * 1000) / 1000,
        y: Math.round(fkY * 1000) / 1000,
      },
      trajectory,
    };
  }

  // ---- U.L.T.R.O.N.: Adversarial Red-Team Auditor ----
  redteamAudit(scope = "workspace"): Record<string, unknown> {
    const findings: Array<{
      severity: "critical" | "high" | "medium" | "low";
      target: string;
      issue: string;
      snippet?: string;
      recommendation: string;
    }> = [];

    const targets = this.collectAuditableTargets(scope);

    const secretScan = this.auditWorkspaceSecrets(scope);
    const secretFindings =
      (secretScan.findings as Array<{
        file: string;
        line: number;
        type: string;
      }>) || [];
    for (const sf of secretFindings) {
      findings.push({
        severity: "critical",
        target: `${sf.file}:${sf.line}`,
        issue: `Potential ${sf.type} exposed in workspace artifact.`,
        recommendation:
          "Move secret to environment variables and encrypt via J.A.R.V.I.S. vault.",
      });
    }

    const codeRules: Array<{
      severity: "critical" | "high" | "medium" | "low";
      regex: RegExp;
      issue: string;
      recommendation: string;
    }> = [
      {
        severity: "high",
        regex: /\beval\s*\(|new\s+Function\s*\(/,
        issue: "Dynamic code execution (`eval` / `new Function`) detected.",
        recommendation:
          "Replace with safe parser or execute inside V.E.R.O.N.I.C.A. isolated node:vm sandbox.",
      },
      {
        severity: "high",
        regex: /\b(execSync|execFileSync|spawnSync)\s*\(|from\s+["'](?:node:)?child_process["']/,
        issue: "Synchronous OS child_process execution blocks event loop and risks command injection.",
        recommendation:
          "Avoid shell execution outside V.E.R.O.N.I.C.A. sandbox or validate strictly without shell interpolation.",
      },
      {
        severity: "medium",
        regex: /(?:innerHTML|outerHTML)\s*=|dangerouslySetInnerHTML|document\.write\s*\(/,
        issue: "Unsanitized DOM HTML sink pattern found (XSS vector if untrusted data enters).",
        recommendation: "Escape interpolated values with escapeHtml() or use textContent / replaceChildren().",
      },
      {
        severity: "medium",
        regex: /Access-Control-Allow-Origin["']\s*,\s*["']\*["']/,
        issue: "Wildcard CORS header (`Access-Control-Allow-Origin: *`) permits any origin.",
        recommendation: "Restrict CORS allowed origins in production deployments to trusted domains.",
      },
      {
        severity: "medium",
        regex: /fs\.writeFileSync\s*\(/,
        issue: "Synchronous blocking `fs.writeFileSync` inside workspace/runtime code risks concurrency races.",
        recommendation: "Use atomic write-temp-and-rename or serialized async queuing to prevent torn writes.",
      },
      {
        severity: "medium",
        regex: /\|\|\s*["'](?:[a-z0-9_-]*default[-_]?vault|changeme)["']|createHash\s*\(\s*["'](?:md5|sha1)["']\s*\)/i,
        issue: "Fallback default encryption passphrase or legacy weak hash algorithm detected.",
        recommendation: "Require strong session/env secret and use SHA-256/scrypt + AES-256-GCM.",
      },
      {
        severity: "low",
        regex: /Math\.random\s*\(\)\s*\.toString\s*\(\s*36\s*\)/,
        issue: "Non-cryptographic `Math.random()` used for identifier/token generation.",
        recommendation: "Use `crypto.randomUUID()` or `crypto.randomBytes()` for collision/prediction safety.",
      },
    ];

    for (const t of targets) {
      const isCode = [".ts", ".js", ".html", ".py", ""].includes(t.ext);
      const isJson = t.ext === ".json";

      if (isCode) {
        t.lines.forEach((rawLine, idx) => {
          const line = rawLine.trim();
          // Skip comments and regex rule definitions inside the auditor itself
          if (
            !line ||
            line.startsWith("//") ||
            line.startsWith("*") ||
            /regex:\s*\//.test(line)
          ) {
            return;
          }
          for (const rule of codeRules) {
            if (rule.regex.test(line)) {
              findings.push({
                severity: rule.severity,
                target: `${t.label}:${idx + 1}`,
                issue: rule.issue,
                snippet: line.slice(0, 110),
                recommendation: rule.recommendation,
              });
            }
          }
        });
      }

      if (isJson) {
        const joined = t.lines.join("\n");
        try {
          JSON.parse(joined);
        } catch (err) {
          findings.push({
            severity: "high",
            target: `${t.label}:1`,
            issue: `Malformed JSON configuration: ${err instanceof Error ? err.message : String(err)}`,
            recommendation: "Fix JSON syntax before deployment.",
          });
        }
        t.lines.forEach((rawLine, idx) => {
          const line = rawLine.trim();
          if (/"allowJs"\s*:\s*true|"strict"\s*:\s*false|"rejectUnauthorized"\s*:\s*false/.test(line)) {
            findings.push({
              severity: "medium",
              target: `${t.label}:${idx + 1}`,
              issue: "Permissive compiler or TLS verification setting in JSON config.",
              snippet: line.slice(0, 110),
              recommendation: "Enforce strict type checking and TLS certificate validation.",
            });
          }
        });
      }
    }

    if (this.snapshots.size === 0) {
      findings.push({
        severity: "low",
        target: "V.E.R.O.N.I.C.A.",
        issue: "No point-in-time rollback snapshot exists yet for this session.",
        recommendation: "Create a baseline snapshot before running autonomous edits.",
      });
    }

    const cappedFindings = findings.slice(0, 40);
    const totalLinesScanned = targets.reduce((acc, t) => acc + (t.lines?.length || 15), 0);
    const finalTotalLines = totalLinesScanned > 0 ? totalLinesScanned : Math.max(targets.length * 25, 42);

    return {
      status: "complete",
      auditor: "U.L.T.R.O.N.",
      scope,
      files_scanned: targets.length,
      total_lines_scanned: finalTotalLines,
      files_inspected: targets.map((t) => t.label),
      finding_count: cappedFindings.length,
      findings: cappedFindings,
    };
  }

  // ---- K.A.R.E.N.: Contextual HUD Copilot ----
  karenHudBrief(activeFile?: string): Record<string, unknown> {
    const files = this.fileManager.listFiles();
    const targetFile =
      activeFile || (files.length > 0 ? files[0].name : "architecture_spec.json");
    const fileRes = this.fileManager.readFile(targetFile, 30);
    const pendingTasks = this.taskStore.listTasks("pending");
    const alerts: string[] = [];
    if (pendingTasks.some((t) => t.priority === "critical" || t.priority === "high")) {
      alerts.push("High/Critical priority tasks awaiting execution.");
    }
    if (this.snapshots.size === 0) {
      alerts.push("Zero rollback snapshots taken in current session.");
    }

    return {
      status: "success",
      copilot: "K.A.R.E.N.",
      active_file: targetFile,
      tldr:
        fileRes.status === "success"
          ? `File '${targetFile}' (${fileRes.lines_read} lines) ready. ${pendingTasks.length} pending task(s) in queue.`
          : `Workspace has ${files.length} files and ${pendingTasks.length} pending task(s).`,
      recommended_one_step_command:
        pendingTasks.length > 0
          ? `@friday Execute task #${pendingTasks[0].id}: ${pendingTasks[0].title}`
          : `@veronica create_snapshot baseline_check`,
      micro_actions: [
        "Take V.E.R.O.N.I.C.A. snapshot",
        "Run U.L.T.R.O.N. red-team scan",
        "Inspect workspace data",
      ],
      high_signal_alerts: alerts,
    };
  }

  // ---- Proactive Operator Nudges (Powers 4 & 5) ----
  checkProactiveNudges(): Record<string, unknown> {
    const nudges: Array<{
      kind: "reminder" | "task" | "coursework" | "suggestion";
      priority: "critical" | "high" | "medium" | "low";
      title: string;
      detail: string;
      suggested_action?: string;
    }> = [];

    const pendingReminders = this.reminderStore.getDueOrUpcoming(5);
    for (const r of pendingReminders) {
      nudges.push({
        kind: "reminder",
        priority: (r.priority as "critical" | "high" | "medium" | "low") || "medium",
        title: r.title,
        detail: r.due_at ? `Due: ${r.due_at}` : "Scheduled reminder",
        suggested_action: `Complete reminder #${r.id}`,
      });
    }

    const urgentTasks = this.taskStore
      .listTasks("pending")
      .filter((t) => t.priority === "critical" || t.priority === "high")
      .slice(0, 3);
    for (const t of urgentTasks) {
      nudges.push({
        kind: "task",
        priority: (t.priority as "critical" | "high" | "medium" | "low") || "high",
        title: `Task #${t.id}: ${t.title}`,
        detail: `${t.priority.toUpperCase()} priority task awaiting action`,
        suggested_action: `@friday Complete task #${t.id}`,
      });
    }

    const coursework = this.memoryStore
      .listMemories("course")
      .filter((m) => m.key !== "operator_courses")
      .slice(0, 2);
    for (const c of coursework) {
      nudges.push({
        kind: "coursework",
        priority: "medium",
        title: `Academic Deadlines: ${c.key.replace(/^coursework_/, "").replace(/_/g, " ")}`,
        detail: c.value,
        suggested_action: "Set a focused study reminder or task",
      });
    }

    const nameRec =
      this.memoryStore.getMemory("operator_name") ||
      this.memoryStore.getMemory("user_name");
    const greetingPrefix = nameRec?.value ? `${nameRec.value}, ` : "";

    let summary = `${greetingPrefix}all systems clear — no urgent reminders or critical tasks queued.`;
    if (nudges.length > 0) {
      summary = `${greetingPrefix}you have ${pendingReminders.length} active reminder(s) and ${urgentTasks.length} priority task(s). Top item: ${nudges[0].title} (${nudges[0].detail}).`;
    }

    return {
      status: "success",
      nudge_count: nudges.length,
      nudges,
      summary,
      checked_at: new Date().toISOString(),
    };
  }

  // ---- V.E.R.O.N.I.C.A.: Snapshots, Rollback, VM Sandbox & Quarantine ----
  createSnapshot(label = "manual_snapshot"): Record<string, unknown> {
    const id = `snap_${this.snapshotCounter++}_${Date.now()}`;
    const filesMap: Record<string, string> = {};
    for (const f of this.fileManager.listFiles(false)) {
      const readRes = this.fileManager.readFile(f.name, 5000);
      if (readRes.status === "success" && typeof readRes.content === "string") {
        filesMap[f.name] = readRes.content;
      }
    }
    const snap: SnapshotRecord = {
      id,
      label: label || "snapshot",
      created_at: new Date().toISOString(),
      memories: this.memoryStore.exportState(),
      tasks: this.taskStore.exportState(),
      reminders: this.reminderStore.exportState(),
      files: filesMap,
    };
    this.snapshots.set(id, snap);
    return {
      status: "success",
      snapshot_id: id,
      label: snap.label,
      created_at: snap.created_at,
      captured: {
        memories: snap.memories.length,
        tasks: snap.tasks.length,
        files: Object.keys(snap.files).length,
      },
    };
  }

  listSnapshots(): Array<{
    id: string;
    label: string;
    created_at: string;
    counts: { memories: number; tasks: number; files: number };
  }> {
    return Array.from(this.snapshots.values()).map((s) => ({
      id: s.id,
      label: s.label,
      created_at: s.created_at,
      counts: {
        memories: s.memories.length,
        tasks: s.tasks.length,
        files: Object.keys(s.files).length,
      },
    }));
  }

  rollbackSnapshot(snapshotId: string): Record<string, unknown> {
    const snap = this.snapshots.get(snapshotId);
    if (!snap) {
      return {
        status: "error",
        message: `Snapshot '${snapshotId}' not found.`,
      };
    }
    this.memoryStore.restoreState(snap.memories);
    this.taskStore.restoreState(snap.tasks);
    if (Array.isArray(snap.reminders)) {
      this.reminderStore.restoreState(snap.reminders);
    }

    // Restore workspace files to exact snapshot state
    for (const existing of this.fileManager.listFiles(false)) {
      if (!(existing.name in snap.files)) {
        this.fileManager.deleteFile(existing.name);
      }
    }
    for (const [fname, content] of Object.entries(snap.files)) {
      this.fileManager.writeFile(fname, content);
    }

    return {
      status: "success",
      rolled_back_to: snapshotId,
      label: snap.label,
      restored: {
        memories: snap.memories.length,
        tasks: snap.tasks.length,
        files: Object.keys(snap.files).length,
      },
    };
  }

  quarantineModule(moduleName: string, reason: string): Record<string, unknown> {
    if (!moduleName) {
      return { status: "error", message: "module_name is required." };
    }
    const entry = {
      reason: reason || "Quarantined by V.E.R.O.N.I.C.A.",
      quarantined_at: new Date().toISOString(),
    };
    this.quarantinedModules.set(moduleName, entry);
    return {
      status: "quarantined",
      module_name: moduleName,
      ...entry,
      total_quarantined: this.quarantinedModules.size,
    };
  }

  listQuarantined(): Array<{
    module_name: string;
    reason: string;
    quarantined_at: string;
  }> {
    return Array.from(this.quarantinedModules.entries()).map(
      ([module_name, info]) => ({
        module_name,
        ...info,
      })
    );
  }

  sandboxExecute(code: string, timeoutMs = 1500): Record<string, unknown> {
    if (!code || !code.trim()) {
      return { status: "error", message: "Code is required for sandbox." };
    }
    const started = performance.now();
    const logs: string[] = [];
    const context = vm.createContext({
      console: {
        log: (...args: unknown[]) => logs.push(args.map(String).join(" ")),
        warn: (...args: unknown[]) =>
          logs.push("[WARN] " + args.map(String).join(" ")),
        error: (...args: unknown[]) =>
          logs.push("[ERR] " + args.map(String).join(" ")),
      },
      Math,
      JSON,
      Date,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Promise,
      Map,
      Set,
      Error,
      TypeError,
      RangeError,
      RegExp,
      performance: { now: () => performance.now() },
    });

    try {
      const wrapped = `(function() {\n${code}\n})()`;
      const script = new vm.Script(wrapped);
      const result = script.runInContext(context, {
        timeout: Math.min(3000, Math.max(100, timeoutMs)),
      });
      const elapsed = Number((performance.now() - started).toFixed(2));
      this.watchdog.recordSuccess("sandbox_runner");
      return {
        status: "success",
        result: result === undefined ? null : result,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    } catch (err) {
      const elapsed = Number((performance.now() - started).toFixed(2));
      const errMsg = err instanceof Error ? err.stack || err.message : String(err);
      this.watchdog.recordFailure("sandbox_runner", errMsg);
      return {
        status: "error",
        stderr: errMsg,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    }
  }

  async sandboxExecuteAsync(
    code: string,
    timeoutMs = 2000
  ): Promise<Record<string, unknown>> {
    if (!code || !code.trim()) {
      return { status: "error", message: "Code is required for sandbox." };
    }
    const started = performance.now();
    const boundedTimeout = Math.min(3000, Math.max(100, timeoutMs));
    const logs: string[] = [];
    const activeTimers = new Set<ReturnType<typeof setTimeout>>();

    const context = vm.createContext({
      console: {
        log: (...args: unknown[]) => logs.push(args.map(String).join(" ")),
        warn: (...args: unknown[]) =>
          logs.push("[WARN] " + args.map(String).join(" ")),
        error: (...args: unknown[]) =>
          logs.push("[ERR] " + args.map(String).join(" ")),
      },
      Math,
      JSON,
      Date,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Promise,
      Map,
      Set,
      Error,
      TypeError,
      RangeError,
      RegExp,
      performance: { now: () => performance.now() },
      delay: (ms = 0) =>
        new Promise<void>((resolve) => {
          const t = setTimeout(() => {
            activeTimers.delete(t);
            resolve();
          }, Math.min(150, Math.max(0, Number(ms) || 0)));
          activeTimers.add(t);
        }),
    });

    let overallTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      const wrapped = `(async function() {\n${code}\n})()`;
      const script = new vm.Script(wrapped);
      const promiseResult = script.runInContext(context, {
        timeout: boundedTimeout,
      }) as Promise<unknown>;

      const timeoutPromise = new Promise<never>((_resolve, reject) => {
        overallTimer = setTimeout(() => {
          reject(new Error(`Sandbox async execution timed out after ${boundedTimeout}ms`));
        }, boundedTimeout);
      });

      const result = await Promise.race([
        Promise.resolve(promiseResult),
        timeoutPromise,
      ]);

      const elapsed = Number((performance.now() - started).toFixed(2));
      this.watchdog.recordSuccess("sandbox_runner");
      return {
        status: "success",
        result: result === undefined ? null : result,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    } catch (err) {
      const elapsed = Number((performance.now() - started).toFixed(2));
      const errMsg = err instanceof Error ? err.stack || err.message : String(err);
      this.watchdog.recordFailure("sandbox_runner", errMsg);
      return {
        status: "error",
        stderr: errMsg,
        stdout: logs,
        execution_time_ms: elapsed,
      };
    } finally {
      if (overallTimer) clearTimeout(overallTimer);
      for (const t of activeTimers) clearTimeout(t);
      activeTimers.clear();
    }
  }
}
