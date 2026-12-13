import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Collection, Db, MongoClient } from "mongodb";
import type { MemoryRecord, ReminderRecord, TaskRecord } from "./stores.js";

export type PermissionScope =
  | "camera"
  | "mic"
  | "location"
  | "torch"
  | "smart_home"
  | "drone"
  | "file_scan";

export const ALL_PERMISSION_SCOPES: readonly PermissionScope[] = [
  "camera",
  "mic",
  "location",
  "torch",
  "smart_home",
  "drone",
  "file_scan",
];

export interface FamilyOptInRecord {
  member_id: string;
  label: string;
  opted_in: boolean;
  opt_in_phrase: string;
  opted_in_at: string | null;
}

export interface ProjectBuildRecord {
  project_name: string;
  object_type: string;
  framework?: string;
  filename: string;
  dimensions: string;
  normalized_dimensions_m?: Record<string, unknown> | null;
  bom_total_usd?: number | null;
  bom_total_ngn?: number | null;
  next_steps: string[];
  updated_at: string;
}

export interface OwnerAccountState {
  account_id: "owner_primary";
  owner_name: string;
  team: string;
  university: string;
  location: string;
  single_account_locked: true;
  created_at: string;
  last_login_at: string;
  active_browsers: Array<{
    browser_id: string;
    label: string;
    last_seen: string;
  }>;
  permissions: Record<PermissionScope, boolean>;
  family_opt_ins: Record<string, FamilyOptInRecord>;
  synced_memories: MemoryRecord[];
  synced_tasks: TaskRecord[];
  synced_reminders: ReminderRecord[];
  synced_projects: ProjectBuildRecord[];
  last_synced_at: string | null;
}

export interface StoreSyncSnapshot {
  memories: MemoryRecord[];
  tasks: TaskRecord[];
  reminders: ReminderRecord[];
  projects?: ProjectBuildRecord[];
}

function defaultPermissions(): Record<PermissionScope, boolean> {
  return {
    camera: false,
    mic: false,
    location: false,
    torch: false,
    smart_home: false,
    drone: false,
    file_scan: false,
  };
}

function createInitialAccountState(): OwnerAccountState {
  const now = new Date().toISOString();
  return {
    account_id: "owner_primary",
    owner_name: "Duke Oghenefejiro Duke",
    team: "Team Polygon",
    university: "Federal University Otuoke",
    location: "Bayelsa State, Nigeria",
    single_account_locked: true,
    created_at: now,
    last_login_at: now,
    active_browsers: [],
    permissions: defaultPermissions(),
    family_opt_ins: {},
    synced_memories: [],
    synced_tasks: [],
    synced_reminders: [],
    synced_projects: [],
    last_synced_at: null,
  };
}

/**
 * Reject MongoDB operator keys (`$...`) or dotted property paths from untrusted payloads.
 */
export function assertSafeMongoValue(value: unknown, depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return;
  if (typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeMongoValue(item, depth + 1);
    }
    return;
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (k.startsWith("$") || k.includes(".")) {
      throw new Error(`Security Error: Unsafe key '${k}' rejected.`);
    }
    assertSafeMongoValue(v, depth + 1);
  }
}

export function isValidMongoUri(uri?: string): boolean {
  const clean = (uri || "").trim();
  return clean.startsWith("mongodb://") || clean.startsWith("mongodb+srv://");
}

export class MongoPersistenceManager {
  private readonly persistPath: string;
  private readonly sessionSecret: Buffer;
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private collection: Collection<OwnerAccountState> | null = null;
  private state: OwnerAccountState;
  private mongoConnected = false;
  private mongoLastError: string | null = null;
  private connectPromise: Promise<void> | null = null;

  constructor(
    stateDir: string,
    private readonly mongoUri = (process.env.MONGODB_URI || "").trim()
  ) {
    this.persistPath = path.join(stateDir, "account.json");
    const envSecret = (process.env.MINDSCAPE_SESSION_SECRET || "").trim();
    this.sessionSecret = envSecret
      ? crypto.createHash("sha256").update(envSecret).digest()
      : crypto.randomBytes(32);
    this.state = this.loadLocalAccount();
  }

  private loadLocalAccount(): OwnerAccountState {
    try {
      if (fs.existsSync(this.persistPath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.persistPath, "utf-8")
        ) as Partial<OwnerAccountState>;
        return {
          ...createInitialAccountState(),
          ...parsed,
          account_id: "owner_primary",
          single_account_locked: true,
          permissions: {
            ...defaultPermissions(),
            ...(parsed.permissions || {}),
          },
          family_opt_ins: parsed.family_opt_ins || {},
          active_browsers: Array.isArray(parsed.active_browsers)
            ? parsed.active_browsers.slice(-12)
            : [],
          synced_memories: Array.isArray(parsed.synced_memories)
            ? parsed.synced_memories
            : [],
          synced_tasks: Array.isArray(parsed.synced_tasks)
            ? parsed.synced_tasks
            : [],
          synced_reminders: Array.isArray(parsed.synced_reminders)
            ? parsed.synced_reminders
            : [],
          synced_projects: Array.isArray(parsed.synced_projects)
            ? parsed.synced_projects.slice(0, 30)
            : [],
        };
      }
    } catch {
      // fall through to fresh account state
    }
    const fresh = createInitialAccountState();
    this.saveLocalAccount(fresh);
    return fresh;
  }

  private saveLocalAccount(next: OwnerAccountState): void {
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      fs.writeFileSync(this.persistPath, JSON.stringify(next, null, 2), "utf-8");
    } catch {
      // ignore disk write errors in read-only sandboxes
    }
  }

  async init(): Promise<{ mode: "mongodb" | "local_fallback"; error?: string }> {
    if (!isValidMongoUri(this.mongoUri)) {
      this.mongoConnected = false;
      return { mode: "local_fallback" };
    }
    if (this.mongoConnected && this.collection) {
      return { mode: "mongodb" };
    }
    if (!this.connectPromise) {
      this.connectPromise = (async () => {
        try {
          const client = new MongoClient(this.mongoUri, {
            serverSelectionTimeoutMS: 3500,
            connectTimeoutMS: 3500,
          });
          await client.connect();
          const dbName =
            (process.env.MONGODB_DB_NAME || "").trim() || "vision_mindscape";
          const db = client.db(dbName);
          const col = db.collection<OwnerAccountState>("mindscape_owner");
          const existing = await col.findOne({ account_id: "owner_primary" });
          if (existing) {
            const { _id: _ignored, ...rest } = existing as OwnerAccountState & {
              _id?: unknown;
            };
            this.state = {
              ...createInitialAccountState(),
              ...rest,
              account_id: "owner_primary",
              single_account_locked: true,
              permissions: {
                ...defaultPermissions(),
                ...(rest.permissions || {}),
              },
              synced_memories: Array.isArray(rest.synced_memories) ? rest.synced_memories : [],
              synced_tasks: Array.isArray(rest.synced_tasks) ? rest.synced_tasks : [],
              synced_reminders: Array.isArray(rest.synced_reminders) ? rest.synced_reminders : [],
              synced_projects: Array.isArray(rest.synced_projects) ? rest.synced_projects.slice(0, 30) : [],
            };
            this.saveLocalAccount(this.state);
          } else {
            await col.updateOne(
              { account_id: "owner_primary" },
              { $set: this.state },
              { upsert: true }
            );
          }
          this.client = client;
          this.db = db;
          this.collection = col;
          this.mongoConnected = true;
          this.mongoLastError = null;
        } catch (err) {
          this.mongoConnected = false;
          this.mongoLastError = err instanceof Error ? err.message : String(err);
        } finally {
          this.connectPromise = null;
        }
      })();
    }
    await this.connectPromise;
    return this.mongoConnected
      ? { mode: "mongodb" }
      : { mode: "local_fallback", error: this.mongoLastError || undefined };
  }

  private async persist(): Promise<void> {
    this.saveLocalAccount(this.state);
    if (this.mongoConnected && this.collection) {
      try {
        await this.collection.updateOne(
          { account_id: "owner_primary" },
          { $set: this.state },
          { upsert: true }
        );
      } catch (err) {
        this.mongoConnected = false;
        this.mongoLastError = err instanceof Error ? err.message : String(err);
      }
    }
  }

  issueSessionToken(browserId: string): string {
    const cleanBrowser = (browserId || "primary_browser")
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 48);
    const payload = Buffer.from(
      JSON.stringify({
        sub: "owner_primary",
        browser: cleanBrowser,
        iat: Date.now(),
      })
    ).toString("base64url");
    const sig = crypto
      .createHmac("sha256", this.sessionSecret)
      .update(payload)
      .digest("base64url");
    return `${payload}.${sig}`;
  }

  verifySessionToken(token?: string | null): boolean {
    if (!token || typeof token !== "string") return false;
    const parts = token.trim().split(".");
    if (parts.length !== 2) return false;
    const [payload, sig] = parts;
    if (!payload || !sig) return false;
    const expected = crypto
      .createHmac("sha256", this.sessionSecret)
      .update(payload)
      .digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length) return false;
    if (!crypto.timingSafeEqual(a, b)) return false;
    try {
      const decoded = JSON.parse(
        Buffer.from(payload, "base64url").toString("utf-8")
      ) as { sub?: string };
      return decoded.sub === "owner_primary";
    } catch {
      return false;
    }
  }

  getPersistenceMode(): "mongodb" | "local_fallback" {
    return this.mongoConnected ? "mongodb" : "local_fallback";
  }

  getPublicStatus(): Record<string, unknown> {
    return {
      status: "success",
      account_id: this.state.account_id,
      owner_name: this.state.owner_name,
      team: this.state.team,
      single_account_locked: true,
      persistence_mode: this.getPersistenceMode(),
      mongodb_configured: isValidMongoUri(this.mongoUri),
      active_browser_count: this.state.active_browsers.length,
      permissions: { ...this.state.permissions },
      family_opt_in_count: Object.values(this.state.family_opt_ins).filter(
        (f) => f.opted_in
      ).length,
      synced_memory_count: this.state.synced_memories.length,
      synced_task_count: this.state.synced_tasks.length,
      synced_reminder_count: this.state.synced_reminders.length,
      synced_project_count: this.state.synced_projects.length,
      last_login_at: this.state.last_login_at,
      last_synced_at: this.state.last_synced_at,
      ...(this.mongoLastError ? { sync_note: "Local persistence active." } : {}),
    };
  }

  async autoLoginOwner(input?: {
    browser_id?: string;
    label?: string;
  }): Promise<Record<string, unknown>> {
    await this.init();
    const browserId = ((input?.browser_id || "").trim() || `browser_${crypto.randomBytes(4).toString("hex")}`)
      .replace(/[^a-zA-Z0-9_-]/g, "_")
      .slice(0, 48);
    const label = ((input?.label || "").trim() || "Mindscape Browser Session").slice(0, 64);
    const now = new Date().toISOString();

    const filtered = this.state.active_browsers.filter(
      (b) => b.browser_id !== browserId
    );
    filtered.push({ browser_id: browserId, label, last_seen: now });
    this.state.active_browsers = filtered.slice(-8);
    this.state.last_login_at = now;
    await this.persist();

    const token = this.issueSessionToken(browserId);
    return {
      status: "success",
      auto_logged_in: true,
      single_account_locked: true,
      persistence_mode: this.getPersistenceMode(),
      browser_id: browserId,
      token,
      account: this.getPublicStatus(),
    };
  }

  rejectDuplicateAccountCreation(requestedUsername?: string): Record<string, unknown> {
    const cleanName = (requestedUsername || "").trim().slice(0, 48);
    return {
      status: "error",
      code: "SINGLE_ACCOUNT_ENFORCED",
      single_account_locked: true,
      owner_name: this.state.owner_name,
      message: cleanName
        ? `Duplicate account creation for '${cleanName}' rejected: V.I.S.I.O.N. Mindscape allows strictly one owner account (${this.state.owner_name}).`
        : `Duplicate account creation rejected: V.I.S.I.O.N. Mindscape allows strictly one owner account (${this.state.owner_name}).`,
    };
  }

  getPermissions(): {
    permissions: Record<PermissionScope, boolean>;
    family_opt_ins: FamilyOptInRecord[];
  } {
    return {
      permissions: { ...this.state.permissions },
      family_opt_ins: Object.values(this.state.family_opt_ins).map((f) => ({ ...f })),
    };
  }

  async setPermissions(
    updates: Partial<Record<PermissionScope, boolean>>
  ): Promise<Record<string, unknown>> {
    assertSafeMongoValue(updates);
    for (const scope of ALL_PERMISSION_SCOPES) {
      if (typeof updates[scope] === "boolean") {
        this.state.permissions[scope] = Boolean(updates[scope]);
      }
    }
    await this.persist();
    return {
      status: "success",
      persistence_mode: this.getPersistenceMode(),
      permissions: { ...this.state.permissions },
    };
  }

  async setFamilyMemberOptIn(input: {
    member_id: string;
    label?: string;
    phrase?: string;
    opted_in: boolean;
  }): Promise<Record<string, unknown>> {
    assertSafeMongoValue(input);
    const id = (input.member_id || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .slice(0, 40);
    if (!id) {
      return { status: "error", message: "member_id is required." };
    }
    const phrase = (input.phrase || "").trim();
    if (input.opted_in && !/\bi\s+opt\s+in\b/i.test(phrase)) {
      return {
        status: "error",
        code: "EXPLICIT_OPT_IN_REQUIRED",
        message: "Family tracking requires the person to explicitly confirm with 'I opt in'.",
      };
    }
    const now = new Date().toISOString();
    const record: FamilyOptInRecord = {
      member_id: id,
      label: ((input.label || id).trim() || id).slice(0, 48),
      opted_in: Boolean(input.opted_in),
      opt_in_phrase: input.opted_in ? phrase : "",
      opted_in_at: input.opted_in ? now : null,
    };
    this.state.family_opt_ins[id] = record;
    await this.persist();
    return {
      status: "success",
      record,
      family_opt_ins: Object.values(this.state.family_opt_ins),
    };
  }

  async revokeAllPermissions(): Promise<Record<string, unknown>> {
    this.state.permissions = defaultPermissions();
    for (const rec of Object.values(this.state.family_opt_ins)) {
      rec.opted_in = false;
      rec.opted_in_at = null;
      rec.opt_in_phrase = "";
    }
    await this.persist();
    return {
      status: "success",
      revoked_all: true,
      permissions: { ...this.state.permissions },
      family_opt_ins: Object.values(this.state.family_opt_ins),
      message: "All owner device permissions and opt-in tracking grants have been revoked.",
    };
  }

  listSavedProjects(): ProjectBuildRecord[] {
    return this.state.synced_projects.map((p) => ({
      ...p,
      next_steps: Array.isArray(p.next_steps) ? [...p.next_steps] : [],
    }));
  }

  async recordProjectBuild(project: ProjectBuildRecord): Promise<Record<string, unknown>> {
    assertSafeMongoValue(project);
    const deduped = this.state.synced_projects.filter(
      (p) =>
        !(
          p.filename === project.filename &&
          p.project_name.toLowerCase() === project.project_name.toLowerCase()
        )
    );
    this.state.synced_projects = [project, ...deduped].slice(0, 30);
    this.state.last_synced_at = new Date().toISOString();
    await this.persist();
    return {
      status: "success",
      persistence_mode: this.getPersistenceMode(),
      project_count: this.state.synced_projects.length,
    };
  }

  async syncStores(snapshot: StoreSyncSnapshot): Promise<Record<string, unknown>> {
    assertSafeMongoValue(snapshot);
    this.state.synced_memories = snapshot.memories.slice(0, 400);
    this.state.synced_tasks = snapshot.tasks.slice(0, 400);
    this.state.synced_reminders = snapshot.reminders.slice(0, 400);
    if (Array.isArray(snapshot.projects)) {
      const merged = new Map<string, ProjectBuildRecord>();
      for (const proj of [...snapshot.projects, ...this.state.synced_projects]) {
        if (!proj || typeof proj !== "object") continue;
        const key = `${String(proj.filename || "")}::${String(proj.project_name || "").toLowerCase()}`;
        if (!merged.has(key)) merged.set(key, proj);
      }
      this.state.synced_projects = Array.from(merged.values()).slice(0, 30);
    }
    this.state.last_synced_at = new Date().toISOString();
    await this.persist();
    return {
      status: "success",
      persistence_mode: this.getPersistenceMode(),
      last_synced_at: this.state.last_synced_at,
      counts: {
        memories: this.state.synced_memories.length,
        tasks: this.state.synced_tasks.length,
        reminders: this.state.synced_reminders.length,
        projects: this.state.synced_projects.length,
      },
    };
  }

  getSyncedSnapshot(): StoreSyncSnapshot {
    return {
      memories: this.state.synced_memories.map((m) => ({ ...m })),
      tasks: this.state.synced_tasks.map((t) => ({ ...t })),
      reminders: this.state.synced_reminders.map((r) => ({ ...r })),
      projects: this.state.synced_projects.map((p) => ({
        ...p,
        next_steps: Array.isArray(p.next_steps) ? [...p.next_steps] : [],
      })),
    };
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
      this.db = null;
      this.collection = null;
      this.mongoConnected = false;
    }
  }
}
