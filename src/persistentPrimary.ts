import fs from "node:fs";
import path from "node:path";
import type { Collection, Db } from "mongodb";
import {
  canonicalizeFactKey,
  gateProfileMemoriesReadTime,
  isEligibleProjectTopic,
  isPollutedScheduleTitle,
  isRegistryOrOperationalKey,
  type QuarantinedFactRecord,
  validateCanonicalFact,
} from "./invariants.js";
import { redactSecrets } from "./security.js";

export const PERSISTENT_STATE_TYPES = [
  "profile",
  "memory",
  "tasks",
  "reminders",
  "notes",
  "sessions",
  "emergency_state",
  "device_registry",
] as const;

export type PersistentStateType = (typeof PERSISTENT_STATE_TYPES)[number];

export interface PersistentRecord<T = Record<string, unknown>> {
  type: PersistentStateType;
  id: string;
  data: T;
  updated_at: string;
}

export interface PersistentOutboxEntry {
  op_id: string;
  op: "upsert" | "delete";
  type: PersistentStateType;
  id: string;
  data?: Record<string, unknown>;
  updated_at: string;
  attempts: number;
  last_error?: string;
}

export interface PersistentBackendAdapter {
  readonly name: string;
  connect(): Promise<boolean>;
  isConnected(): boolean;
  readAll(type: PersistentStateType): Promise<PersistentRecord[]>;
  upsert(record: PersistentRecord): Promise<void>;
  delete(type: PersistentStateType, id: string): Promise<void>;
  countAll(): Promise<number>;
  close?(): Promise<void>;
}

export interface PersistentWriteResult {
  ok: boolean;
  persisted: boolean;
  queued_offline: boolean;
  status: "persisted" | "queued_offline" | "write_failed" | "validation_rejected";
  primary_db: string;
  type: PersistentStateType;
  id: string;
  synced_at?: string;
  outbox_pending_count: number;
  fallback_active: boolean;
  warning?: string;
  error?: string;
  reason?: string;
}

export interface PersistentMigrationReport {
  connected: boolean;
  migrated: number;
  skipped_invalid: number;
  quarantined_count: number;
  deduplicated: number;
  cleaned_count: number;
  quarantined_records: QuarantinedFactRecord[];
  loaded_from_persistent: number;
  outbox_flushed: number;
  outbox_remaining: number;
  persistent_count: number | null;
  cache_count: number;
  last_sync: string | null;
  error?: string;
}

export interface PersistentHealthSnapshot {
  primary_db: "mongodb" | "sqlite_persistent" | "sqlite_ephemeral_fallback" | string;
  persistent_connected: boolean;
  persistent_count: number | null;
  cache_count: number;
  fallback_active: boolean;
  outbox_pending_count: number;
  last_sync: string | null;
  ephemeral_warning: string | null;
  fallback_warning: string | null;
  last_error: string | null;
}

interface PrimaryCacheFileShape {
  version: 1;
  saved_at: string;
  records: Record<PersistentStateType, PersistentRecord[]>;
}

interface MongoPrimaryDoc {
  key: string;
  type: PersistentStateType;
  id: string;
  data: Record<string, unknown>;
  updated_at: string;
}

function createEmptyBucketMap(): Record<PersistentStateType, Map<string, PersistentRecord>> {
  return {
    profile: new Map(),
    memory: new Map(),
    tasks: new Map(),
    reminders: new Map(),
    notes: new Map(),
    sessions: new Map(),
    emergency_state: new Map(),
    device_registry: new Map(),
  };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}

function normalizeRecordId(id: string): string {
  return String(id || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "_");
}

function isOperationalMemoryRecord(key: string, data: Record<string, unknown>): boolean {
  const k = String(key || "").trim().toLowerCase();
  const cat = String(data.category || "").trim().toLowerCase();
  if (cat === "voice" || cat === "voice_correction" || k.startsWith("voice_correction_")) {
    return false;
  }
  if (cat === "session" || cat === "project" || cat === "system" || cat === "vision" || cat === "smart_home") {
    return true;
  }
  return (
    k.startsWith("barf_") ||
    k.startsWith("vision_") ||
    k.startsWith("wizey_") ||
    k.startsWith("project_") ||
    k.startsWith("visual_") ||
    k === "recent_projects" ||
    k === "relationship_turns" ||
    k === "last_session_topic" ||
    k === "agent_name"
  );
}

function safeTimestamp(ts?: unknown): string {
  if (typeof ts === "string" && ts.trim()) {
    const parsed = Date.parse(ts);
    if (Number.isFinite(parsed)) return new Date(parsed).toISOString();
  }
  return new Date().toISOString();
}

function compareTimestampDesc(a: string, b: string): number {
  const ta = Date.parse(a || "");
  const tb = Date.parse(b || "");
  if (Number.isFinite(ta) && Number.isFinite(tb)) return tb - ta;
  return String(b || "").localeCompare(String(a || ""));
}

function deepClone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err || "Unknown persistence error");
  return redactSecrets(raw).slice(0, 260);
}

/**
 * MongoDB collection-backed adapter storing all 8 user state types in a single
 * indexed primary collection (`primary_state_records`).
 */
export class MongoCollectionBackendAdapter implements PersistentBackendAdapter {
  readonly name = "mongodb";
  private collection: Collection<MongoPrimaryDoc> | null = null;

  constructor(
    private readonly getDb: () => Db | null,
    private readonly ensureConnected: () => Promise<boolean>,
    private readonly collectionName = "primary_state_records"
  ) {}

  async connect(): Promise<boolean> {
    const ready = await this.ensureConnected();
    const db = this.getDb();
    if (!ready || !db) {
      this.collection = null;
      return false;
    }
    this.collection = db.collection<MongoPrimaryDoc>(this.collectionName);
    try {
      await this.collection.createIndex({ key: 1 }, { unique: true });
      await this.collection.createIndex({ type: 1 });
    } catch {
      // Index may already exist or role may disallow createIndex; CRUD still works
    }
    return true;
  }

  isConnected(): boolean {
    return Boolean(this.collection && this.getDb());
  }

  async readAll(type: PersistentStateType): Promise<PersistentRecord[]> {
    if (!this.collection) throw new Error("MongoDB primary adapter is not connected.");
    const docs = await this.collection.find({ type }).limit(2000).toArray();
    return docs.map((d) => ({
      type: d.type,
      id: d.id,
      data: isPlainObject(d.data) ? deepClone(d.data) : {},
      updated_at: safeTimestamp(d.updated_at),
    }));
  }

  async upsert(record: PersistentRecord): Promise<void> {
    if (!this.collection) throw new Error("MongoDB primary adapter is not connected.");
    const key = `${record.type}::${record.id}`;
    await this.collection.updateOne(
      { key },
      {
        $set: {
          key,
          type: record.type,
          id: record.id,
          data: deepClone(record.data),
          updated_at: record.updated_at,
        },
      },
      { upsert: true }
    );
  }

  async delete(type: PersistentStateType, id: string): Promise<void> {
    if (!this.collection) throw new Error("MongoDB primary adapter is not connected.");
    await this.collection.deleteOne({ key: `${type}::${id}` });
  }

  async countAll(): Promise<number> {
    if (!this.collection) throw new Error("MongoDB primary adapter is not connected.");
    return await this.collection.countDocuments({});
  }
}

/**
 * Deterministic in-memory persistent backend adapter for testing restart,
 * outage fallback, reconnect reconciliation, and write-failure honesty.
 */
export class InMemoryPersistentAdapter implements PersistentBackendAdapter {
  readonly name: string;
  private readonly store = createEmptyBucketMap();
  private connected = false;
  public online = true;
  public failWritesWith: string | null = null;
  public failConnectWith: string | null = null;
  public upsertCalls = 0;
  public deleteCalls = 0;

  constructor(name = "mongodb") {
    this.name = name;
  }

  async connect(): Promise<boolean> {
    if (this.failConnectWith) {
      this.connected = false;
      throw new Error(this.failConnectWith);
    }
    if (!this.online) {
      this.connected = false;
      return false;
    }
    this.connected = true;
    return true;
  }

  isConnected(): boolean {
    return this.connected && this.online;
  }

  setOnline(online: boolean): void {
    this.online = online;
    if (!online) this.connected = false;
  }

  async readAll(type: PersistentStateType): Promise<PersistentRecord[]> {
    if (!this.isConnected()) throw new Error("Persistent backend unavailable.");
    return Array.from(this.store[type].values()).map((r) => deepClone(r));
  }

  async upsert(record: PersistentRecord): Promise<void> {
    if (!this.isConnected()) throw new Error("Persistent backend unavailable.");
    if (this.failWritesWith) throw new Error(this.failWritesWith);
    this.upsertCalls += 1;
    this.store[record.type].set(record.id, deepClone(record));
  }

  async delete(type: PersistentStateType, id: string): Promise<void> {
    if (!this.isConnected()) throw new Error("Persistent backend unavailable.");
    if (this.failWritesWith) throw new Error(this.failWritesWith);
    this.deleteCalls += 1;
    this.store[type].delete(id);
  }

  async countAll(): Promise<number> {
    if (!this.isConnected()) throw new Error("Persistent backend unavailable.");
    let total = 0;
    for (const type of PERSISTENT_STATE_TYPES) {
      total += this.store[type].size;
    }
    return total;
  }
}

/**
 * Coordinates primary persistent storage across all 8 user state types.
 *
 * Invariants:
 * 1. Persistent DB is primary source of truth whenever configured & connected.
 * 2. Local cache is strictly fallback/cache with explicit `fallback_active` state.
 * 3. Every write goes persistent-first; acknowledged only after persistent success
 *    or explicit `queued_offline` outbox durability (never silent false success).
 * 4. Migration is idempotent, deduplicated, and validates memory facts structurally.
 */
export class PersistentPrimaryCoordinator {
  private readonly cachePath: string;
  private readonly outboxPath: string;
  private cache = createEmptyBucketMap();
  private outbox: PersistentOutboxEntry[] = [];
  private adapter: PersistentBackendAdapter | null;
  private adapterConfigured: boolean;
  private persistentConnected = false;
  private persistentCount: number | null = null;
  private lastSync: string | null = null;
  private lastError: string | null = null;
  private lastMigrationReport: PersistentMigrationReport | null = null;
  private opSeq = 1;

  constructor(
    stateDir: string,
    adapter: PersistentBackendAdapter | null = null,
    adapterConfigured = Boolean(adapter)
  ) {
    this.cachePath = path.join(stateDir, "primary_cache.json");
    this.outboxPath = path.join(stateDir, "primary_outbox.json");
    this.adapter = adapter;
    this.adapterConfigured = adapterConfigured;
    this.loadLocalCache();
    this.loadOutbox();
  }

  getLastMigrationReport(): PersistentMigrationReport | null {
    return this.lastMigrationReport ? { ...this.lastMigrationReport, quarantined_records: [...this.lastMigrationReport.quarantined_records] } : null;
  }

  setAdapter(adapter: PersistentBackendAdapter | null, configured = Boolean(adapter)): void {
    this.adapter = adapter;
    this.adapterConfigured = configured;
    if (!adapter) {
      this.persistentConnected = false;
      this.persistentCount = null;
    }
  }

  getAdapterName(): string | null {
    return this.adapter?.name || null;
  }

  private loadLocalCache(): void {
    try {
      if (!fs.existsSync(this.cachePath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.cachePath, "utf-8")) as Partial<PrimaryCacheFileShape>;
      const recs = parsed?.records;
      if (!recs || typeof recs !== "object") return;
      const next = createEmptyBucketMap();
      let dirty = false;
      for (const type of PERSISTENT_STATE_TYPES) {
        const list = recs[type];
        if (!Array.isArray(list)) continue;
        for (const item of list) {
          if (!item || typeof item.id !== "string" || !item.id.trim()) {
            dirty = true;
            continue;
          }
          const validated = this.normalizeAndValidateRecord(
            type,
            item.id,
            isPlainObject(item.data) ? item.data : {},
            item.updated_at,
            true
          );
          if (!validated.ok) {
            dirty = true;
            continue;
          }
          next[type].set(validated.record.id, validated.record);
        }
      }
      this.cache = next;
      if (dirty) {
        this.saveLocalCache();
      }
    } catch {
      // keep empty cache if malformed
    }
  }

  private saveLocalCache(): void {
    try {
      fs.mkdirSync(path.dirname(this.cachePath), { recursive: true });
      const records = {} as Record<PersistentStateType, PersistentRecord[]>;
      for (const type of PERSISTENT_STATE_TYPES) {
        records[type] = Array.from(this.cache[type].values());
      }
      const payload: PrimaryCacheFileShape = {
        version: 1,
        saved_at: new Date().toISOString(),
        records,
      };
      fs.writeFileSync(this.cachePath, JSON.stringify(payload, null, 2), "utf-8");
    } catch {
      // cache write errors are non-fatal when persistent primary is active
    }
  }

  private loadOutbox(): void {
    try {
      if (!fs.existsSync(this.outboxPath)) return;
      const parsed = JSON.parse(fs.readFileSync(this.outboxPath, "utf-8")) as unknown;
      if (Array.isArray(parsed)) {
        this.outbox = parsed.filter(
          (e): e is PersistentOutboxEntry =>
            Boolean(e) &&
            typeof e === "object" &&
            typeof (e as PersistentOutboxEntry).op_id === "string" &&
            ((e as PersistentOutboxEntry).op === "upsert" ||
              (e as PersistentOutboxEntry).op === "delete") &&
            PERSISTENT_STATE_TYPES.includes((e as PersistentOutboxEntry).type) &&
            typeof (e as PersistentOutboxEntry).id === "string"
        );
      }
    } catch {
      this.outbox = [];
    }
  }

  private saveOutbox(): void {
    try {
      fs.mkdirSync(path.dirname(this.outboxPath), { recursive: true });
      fs.writeFileSync(this.outboxPath, JSON.stringify(this.outbox, null, 2), "utf-8");
    } catch {
      // ignore disk errors
    }
  }

  private enqueueOutbox(entry: Omit<PersistentOutboxEntry, "op_id" | "attempts">): void {
    // Coalesce pending operations for the same (type, id) to keep outbox idempotent & compact
    this.outbox = this.outbox.filter((e) => !(e.type === entry.type && e.id === entry.id));
    this.outbox.push({
      ...entry,
      op_id: `op_${Date.now()}_${this.opSeq++}`,
      attempts: 0,
    });
    this.saveOutbox();
  }

  getCacheCount(type?: PersistentStateType): number {
    if (type) return this.cache[type].size;
    let total = 0;
    for (const t of PERSISTENT_STATE_TYPES) {
      total += this.cache[t].size;
    }
    return total;
  }

  getOutboxPendingCount(): number {
    return this.outbox.length;
  }

  readAll(type: PersistentStateType): PersistentRecord[] {
    const raw = Array.from(this.cache[type].values())
      .map((r) => deepClone(r))
      .sort((a, b) => compareTimestampDesc(a.updated_at, b.updated_at));
    if (type !== "memory") return raw;
    const candidates = raw.map((r) => {
      const k = typeof r.data?.key === "string" && r.data.key.trim() ? r.data.key : r.id;
      const v = r.data?.value ?? r.data?.content;
      const cat = typeof r.data?.category === "string" ? r.data.category : undefined;
      return { key: k, value: v as string, category: cat, updated_at: r.updated_at, __rec: r };
    });
    const gated = gateProfileMemoriesReadTime(candidates);
    return [
      ...gated.operational.map((x) => x.__rec),
      ...gated.profile.map((x) => x.__rec),
      ...gated.customFacts.map((x) => x.__rec),
    ].sort((a, b) => compareTimestampDesc(a.updated_at, b.updated_at));
  }

  getRecord(type: PersistentStateType, id: string): PersistentRecord | null {
    const direct = this.cache[type].get(normalizeRecordId(id));
    if (type !== "memory") {
      return direct ? deepClone(direct) : null;
    }
    const validateOne = (rec: PersistentRecord | undefined): PersistentRecord | null => {
      if (!rec) return null;
      const k = typeof rec.data?.key === "string" && rec.data.key.trim() ? rec.data.key : rec.id;
      const v = rec.data?.value ?? rec.data?.content;
      const cat = typeof rec.data?.category === "string" ? rec.data.category : undefined;
      if (isOperationalMemoryRecord(k, rec.data) || isRegistryOrOperationalKey(k, cat)) {
        return deepClone(rec);
      }
      if (typeof v !== "string") return null;
      return validateCanonicalFact(k, v).ok ? deepClone(rec) : null;
    };
    const directValid = validateOne(direct);
    if (directValid) return directValid;
    const canon = canonicalizeFactKey(id);
    if (canon) {
      const foundCanon = validateOne(this.cache.memory.get(canon));
      if (foundCanon) return foundCanon;
    }
    return null;
  }

  private normalizeAndValidateRecord(
    type: PersistentStateType,
    rawId: string,
    rawData: Record<string, unknown>,
    updatedAt?: string,
    validateMemory = true
  ): { ok: true; record: PersistentRecord } | { ok: false; reason: string } {
    const data = isPlainObject(rawData) ? deepClone(rawData) : {};
    if (type === "memory" && validateMemory) {
      const candidateKey = typeof data.key === "string" && data.key.trim() ? data.key : rawId;
      const candidateCat = typeof data.category === "string" ? data.category.trim().toLowerCase() : "";
      if (
        candidateCat === "voice" ||
        candidateCat === "voice_correction" ||
        candidateKey.trim().toLowerCase().startsWith("voice_correction_")
      ) {
        return { ok: false, reason: "voice_correction_rejected" };
      }
      const rawVal = data.value !== undefined ? data.value : data.content;
      if (isOperationalMemoryRecord(candidateKey, data)) {
        if (
          (candidateKey === "last_session_topic" || candidateKey === "project_topic") &&
          typeof rawVal === "string" &&
          !isEligibleProjectTopic(rawVal)
        ) {
          return { ok: false, reason: "ineligible_session_topic" };
        }
        const opId = normalizeRecordId(candidateKey || rawId);
        if (!opId) return { ok: false, reason: "empty_record_id" };
        data.key = candidateKey.trim();
        return {
          ok: true,
          record: {
            type,
            id: opId,
            data,
            updated_at: safeTimestamp(updatedAt ?? data.updated_at),
          },
        };
      }
      if (rawVal !== undefined && typeof rawVal !== "string") {
        return { ok: false, reason: "structured_blob" };
      }
      const candidateVal = typeof rawVal === "string" ? rawVal : "";
      const validation = validateCanonicalFact(candidateKey, candidateVal);
      if (!validation.ok) {
        return { ok: false, reason: validation.reason || "invalid_canonical_fact" };
      }
      const canonKey = canonicalizeFactKey(validation.normalizedKey);
      data.key = canonKey;
      data.value = validation.normalizedValue;
      return {
        ok: true,
        record: {
          type,
          id: canonKey,
          data,
          updated_at: safeTimestamp(updatedAt ?? data.updated_at),
        },
      };
    }

    if (type === "tasks" || type === "reminders") {
      const title = typeof data.title === "string" ? data.title.trim() : "";
      if (!title || isPollutedScheduleTitle(title)) {
        return { ok: false, reason: "polluted_schedule_title" };
      }
    }

    const id = normalizeRecordId(rawId);
    if (!id) {
      return { ok: false, reason: "empty_record_id" };
    }
    return {
      ok: true,
      record: {
        type,
        id,
        data,
        updated_at: safeTimestamp(updatedAt ?? data.updated_at),
      },
    };
  }

  /**
   * Connects to persistent primary backend, loads all 8 state types, flushes any
   * durable offline outbox entries, validates/quarantines/deletes polluted legacy records,
   * and runs idempotent deduplicated migration without overwriting newer persistent records.
   */
  async connectAndLoad(
    localSeed?: Partial<Record<PersistentStateType, Array<{ id: string; data: Record<string, unknown>; updated_at?: string }>>>
  ): Promise<PersistentMigrationReport> {
    if (!this.adapter) {
      this.persistentConnected = false;
      this.persistentCount = null;
      const report: PersistentMigrationReport = {
        connected: false,
        migrated: 0,
        skipped_invalid: 0,
        quarantined_count: 0,
        deduplicated: 0,
        cleaned_count: 0,
        quarantined_records: [],
        loaded_from_persistent: 0,
        outbox_flushed: 0,
        outbox_remaining: this.outbox.length,
        persistent_count: null,
        cache_count: this.getCacheCount(),
        last_sync: this.lastSync,
      };
      this.lastMigrationReport = report;
      return report;
    }

    try {
      const ok = await this.adapter.connect();
      this.persistentConnected = ok && this.adapter.isConnected();
      if (!this.persistentConnected) {
        this.persistentCount = null;
        this.lastError = "Persistent backend unavailable during startup.";
        const report: PersistentMigrationReport = {
          connected: false,
          migrated: 0,
          skipped_invalid: 0,
          quarantined_count: 0,
          deduplicated: 0,
          cleaned_count: 0,
          quarantined_records: [],
          loaded_from_persistent: 0,
          outbox_flushed: 0,
          outbox_remaining: this.outbox.length,
          persistent_count: null,
          cache_count: this.getCacheCount(),
          last_sync: this.lastSync,
          error: this.lastError,
        };
        this.lastMigrationReport = report;
        return report;
      }
      this.lastError = null;
    } catch (err) {
      this.persistentConnected = false;
      this.persistentCount = null;
      this.lastError = sanitizeErrorMessage(err);
      const report: PersistentMigrationReport = {
        connected: false,
        migrated: 0,
        skipped_invalid: 0,
        quarantined_count: 0,
        deduplicated: 0,
        cleaned_count: 0,
        quarantined_records: [],
        loaded_from_persistent: 0,
        outbox_flushed: 0,
        outbox_remaining: this.outbox.length,
        persistent_count: null,
        cache_count: this.getCacheCount(),
        last_sync: this.lastSync,
        error: this.lastError,
      };
      this.lastMigrationReport = report;
      return report;
    }

    // 1. Load persistent primary truth across all 8 state types, validating & scrubbing polluted legacy memory rows
    const remote = createEmptyBucketMap();
    let loadedFromPersistent = 0;
    let skippedInvalid = 0;
    let deduplicated = 0;
    const quarantinedRecords: QuarantinedFactRecord[] = [];
    const remoteDeletes: Array<{ id: string }> = [];
    const remoteRewrites: PersistentRecord[] = [];

    try {
      for (const type of PERSISTENT_STATE_TYPES) {
        const rows = await this.adapter.readAll(type);
        for (const row of rows) {
          loadedFromPersistent += 1;
          const rowData = isPlainObject(row.data) ? deepClone(row.data) : {};
          const rawId = String(row.id || "");
          if (type === "memory") {
            const validated = this.normalizeAndValidateRecord("memory", rawId, rowData, row.updated_at, true);
            if (!validated.ok) {
              skippedInvalid += 1;
              quarantinedRecords.push({
                key: typeof rowData.key === "string" ? rowData.key : rawId,
                value: String(rowData.value ?? rowData.content ?? "").slice(0, 120),
                reason: validated.reason,
                updated_at: safeTimestamp(row.updated_at),
              });
              if (rawId) remoteDeletes.push({ id: rawId });
              continue;
            }
            const cleanRec = validated.record;
            const existing = remote.memory.get(cleanRec.id);
            if (existing) {
              deduplicated += 1;
              if (rawId && rawId !== cleanRec.id) {
                remoteDeletes.push({ id: rawId });
              }
              if (compareTimestampDesc(cleanRec.updated_at, existing.updated_at) < 0) {
                remote.memory.set(cleanRec.id, cleanRec);
                remoteRewrites.push(cleanRec);
              }
            } else {
              remote.memory.set(cleanRec.id, cleanRec);
              if (rawId && rawId !== cleanRec.id) {
                remoteDeletes.push({ id: rawId });
                remoteRewrites.push(cleanRec);
              }
            }
          } else {
            const id = normalizeRecordId(rawId);
            if (!id) continue;
            remote[type].set(id, {
              type,
              id,
              data: rowData,
              updated_at: safeTimestamp(row.updated_at),
            });
          }
        }
      }

      // Apply quarantine deletes & canonical deduplication rewrites back to persistent DB
      for (const del of remoteDeletes) {
        await this.adapter.delete("memory", del.id).catch(() => undefined);
      }
      for (const rew of remoteRewrites) {
        if (remote.memory.get(rew.id) === rew) {
          await this.adapter.upsert(rew).catch(() => undefined);
        }
      }
    } catch (err) {
      this.persistentConnected = false;
      this.persistentCount = null;
      this.lastError = sanitizeErrorMessage(err);
      const report: PersistentMigrationReport = {
        connected: false,
        migrated: 0,
        skipped_invalid: 0,
        quarantined_count: 0,
        deduplicated: 0,
        cleaned_count: 0,
        quarantined_records: [],
        loaded_from_persistent: 0,
        outbox_flushed: 0,
        outbox_remaining: this.outbox.length,
        persistent_count: null,
        cache_count: this.getCacheCount(),
        last_sync: this.lastSync,
        error: this.lastError,
      };
      this.lastMigrationReport = report;
      return report;
    }

    // 2. Gather candidate local migration records (existing cache + optional seed)
    // Deduplicate by (type, normalizedId) keeping latest updated_at.
    let migrated = 0;
    const candidates = createEmptyBucketMap();

    const considerCandidate = (
      type: PersistentStateType,
      rawId: string,
      rawData: Record<string, unknown>,
      updatedAt?: string
    ) => {
      const validated = this.normalizeAndValidateRecord(type, rawId, rawData, updatedAt, true);
      if (!validated.ok) {
        skippedInvalid += 1;
        if (type === "memory") {
          quarantinedRecords.push({
            key: typeof rawData.key === "string" ? rawData.key : rawId,
            value: String(rawData.value ?? rawData.content ?? "").slice(0, 120),
            reason: validated.reason,
            updated_at: safeTimestamp(updatedAt),
          });
        }
        return;
      }
      const existing = candidates[type].get(validated.record.id);
      if (existing) {
        deduplicated += 1;
        if (compareTimestampDesc(validated.record.updated_at, existing.updated_at) < 0) {
          candidates[type].set(validated.record.id, validated.record);
        }
        return;
      }
      candidates[type].set(validated.record.id, validated.record);
    };

    for (const type of PERSISTENT_STATE_TYPES) {
      for (const localRec of this.cache[type].values()) {
        considerCandidate(type, localRec.id, localRec.data, localRec.updated_at);
      }
      const seeded = localSeed?.[type];
      if (Array.isArray(seeded)) {
        for (const seedRec of seeded) {
          if (!seedRec || typeof seedRec !== "object") continue;
          considerCandidate(type, seedRec.id, seedRec.data, seedRec.updated_at);
        }
      }
    }

    // 3. Idempotent migration: push to persistent only when absent or strictly newer than remote
    for (const type of PERSISTENT_STATE_TYPES) {
      for (const cand of candidates[type].values()) {
        const existingRemote = remote[type].get(cand.id);
        if (existingRemote) {
          const isLocalStrictlyNewer =
            Date.parse(cand.updated_at) > Date.parse(existingRemote.updated_at);
          if (!isLocalStrictlyNewer) {
            continue;
          }
          if (JSON.stringify(existingRemote.data) === JSON.stringify(cand.data)) {
            continue;
          }
        }
        try {
          await this.adapter.upsert(cand);
          remote[type].set(cand.id, cand);
          migrated += 1;
        } catch (err) {
          this.lastError = sanitizeErrorMessage(err);
          this.enqueueOutbox({
            op: "upsert",
            type: cand.type,
            id: cand.id,
            data: cand.data,
            updated_at: cand.updated_at,
          });
        }
      }
    }

    // 4. Adopt authoritative cleaned remote snapshot into local cache
    this.cache = remote;
    this.saveLocalCache();

    // 5. Reconcile any queued outbox operations
    const flushedRes = await this.reconcileOutbox(false);

    // 6. Refresh counts and sync timestamp
    try {
      this.persistentCount = await this.adapter.countAll();
      this.lastSync = new Date().toISOString();
    } catch (err) {
      this.persistentConnected = false;
      this.persistentCount = null;
      this.lastError = sanitizeErrorMessage(err);
    }

    const report: PersistentMigrationReport = {
      connected: this.persistentConnected,
      migrated,
      skipped_invalid: skippedInvalid,
      quarantined_count: quarantinedRecords.length,
      deduplicated,
      cleaned_count: quarantinedRecords.length + deduplicated,
      quarantined_records: quarantinedRecords.slice(-200),
      loaded_from_persistent: loadedFromPersistent,
      outbox_flushed: flushedRes.flushed,
      outbox_remaining: flushedRes.remaining,
      persistent_count: this.persistentCount,
      cache_count: this.getCacheCount(),
      last_sync: this.lastSync,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
    this.lastMigrationReport = report;
    return report;
  }

  /**
   * Write persistent FIRST. Only acknowledges `persisted: true` after backend
   * confirms write. Offline -> durable outbox (`queued_offline`). Write error ->
   * honest `write_failed` (never claims stored).
   */
  async write(
    type: PersistentStateType,
    id: string,
    data: Record<string, unknown>,
    options?: { updated_at?: string; validateMemory?: boolean; queueOnWriteError?: boolean }
  ): Promise<PersistentWriteResult> {
    const validated = this.normalizeAndValidateRecord(
      type,
      id,
      data,
      options?.updated_at,
      options?.validateMemory !== false
    );
    const primaryDb = this.getPrimaryLabel(false);
    if (!validated.ok) {
      return {
        ok: false,
        persisted: false,
        queued_offline: false,
        status: "validation_rejected",
        primary_db: primaryDb,
        type,
        id: normalizeRecordId(id),
        outbox_pending_count: this.outbox.length,
        fallback_active: this.isFallbackActive(),
        reason: validated.reason,
        error: `Rejected invalid ${type} record (${validated.reason}).`,
      };
    }

    const record = validated.record;

    // Attempt persistent write FIRST when backend is available
    if (this.adapter && this.adapter.isConnected() && this.persistentConnected) {
      try {
        await this.adapter.upsert(record);
        this.cache[type].set(record.id, deepClone(record));
        this.saveLocalCache();
        this.lastSync = new Date().toISOString();
        this.lastError = null;
        try {
          this.persistentCount = await this.adapter.countAll();
        } catch {
          // leave previous count if count call fails separately
        }
        return {
          ok: true,
          persisted: true,
          queued_offline: false,
          status: "persisted",
          primary_db: this.adapter.name,
          type,
          id: record.id,
          synced_at: this.lastSync,
          outbox_pending_count: this.outbox.length,
          fallback_active: this.isFallbackActive(),
        };
      } catch (err) {
        const msg = sanitizeErrorMessage(err);
        this.lastError = msg;
        if (options?.queueOnWriteError) {
          this.enqueueOutbox({
            op: "upsert",
            type: record.type,
            id: record.id,
            data: record.data,
            updated_at: record.updated_at,
          });
          this.cache[type].set(record.id, deepClone(record));
          this.saveLocalCache();
          return {
            ok: false,
            persisted: false,
            queued_offline: true,
            status: "queued_offline",
            primary_db: primaryDb,
            type,
            id: record.id,
            outbox_pending_count: this.outbox.length,
            fallback_active: true,
            warning: "Primary persistent write failed; queued offline for retry.",
            error: msg,
          };
        }
        return {
          ok: false,
          persisted: false,
          queued_offline: false,
          status: "write_failed",
          primary_db: this.adapter.name,
          type,
          id: record.id,
          outbox_pending_count: this.outbox.length,
          fallback_active: this.isFallbackActive(),
          warning: "Primary persistent DB write failed — record was NOT confirmed stored.",
          error: msg,
        };
      }
    }

    // Persistent unavailable -> write to transactional outbox + fallback cache honestly
    this.persistentConnected = false;
    this.persistentCount = null;
    this.enqueueOutbox({
      op: "upsert",
      type: record.type,
      id: record.id,
      data: record.data,
      updated_at: record.updated_at,
    });
    this.cache[type].set(record.id, deepClone(record));
    this.saveLocalCache();
    return {
      ok: true,
      persisted: false,
      queued_offline: true,
      status: "queued_offline",
      primary_db: this.getPrimaryLabel(false),
      type,
      id: record.id,
      outbox_pending_count: this.outbox.length,
      fallback_active: true,
      warning: this.adapterConfigured
        ? "Persistent DB unavailable; write queued offline in local cache and will sync on reconnect."
        : "No remote persistent DB configured; stored in local cache.",
    };
  }

  async delete(
    type: PersistentStateType,
    rawId: string
  ): Promise<PersistentWriteResult> {
    const id = normalizeRecordId(rawId);
    const now = new Date().toISOString();
    if (!id) {
      return {
        ok: false,
        persisted: false,
        queued_offline: false,
        status: "validation_rejected",
        primary_db: this.getPrimaryLabel(false),
        type,
        id: "",
        outbox_pending_count: this.outbox.length,
        fallback_active: this.isFallbackActive(),
        reason: "empty_record_id",
      };
    }

    if (this.adapter && this.adapter.isConnected() && this.persistentConnected) {
      try {
        await this.adapter.delete(type, id);
        this.cache[type].delete(id);
        this.saveLocalCache();
        this.lastSync = now;
        this.lastError = null;
        try {
          this.persistentCount = await this.adapter.countAll();
        } catch {
          // ignore secondary count error
        }
        return {
          ok: true,
          persisted: true,
          queued_offline: false,
          status: "persisted",
          primary_db: this.adapter.name,
          type,
          id,
          synced_at: now,
          outbox_pending_count: this.outbox.length,
          fallback_active: this.isFallbackActive(),
        };
      } catch (err) {
        const msg = sanitizeErrorMessage(err);
        this.lastError = msg;
        return {
          ok: false,
          persisted: false,
          queued_offline: false,
          status: "write_failed",
          primary_db: this.adapter.name,
          type,
          id,
          outbox_pending_count: this.outbox.length,
          fallback_active: this.isFallbackActive(),
          warning: "Primary persistent DB delete failed — record was NOT confirmed deleted.",
          error: msg,
        };
      }
    }

    this.enqueueOutbox({
      op: "delete",
      type,
      id,
      updated_at: now,
    });
    this.cache[type].delete(id);
    this.saveLocalCache();
    return {
      ok: true,
      persisted: false,
      queued_offline: true,
      status: "queued_offline",
      primary_db: this.getPrimaryLabel(false),
      type,
      id,
      outbox_pending_count: this.outbox.length,
      fallback_active: true,
      warning: "Persistent DB unavailable; delete queued offline for sync on reconnect.",
    };
  }

  async reconcileOutbox(reconnectIfNeeded = true): Promise<{
    connected: boolean;
    flushed: number;
    remaining: number;
    error?: string;
  }> {
    if (!this.adapter) {
      return { connected: false, flushed: 0, remaining: this.outbox.length };
    }
    if (reconnectIfNeeded && (!this.persistentConnected || !this.adapter.isConnected())) {
      try {
        const ok = await this.adapter.connect();
        this.persistentConnected = ok && this.adapter.isConnected();
        if (!this.persistentConnected) {
          this.persistentCount = null;
          return {
            connected: false,
            flushed: 0,
            remaining: this.outbox.length,
            error: "Persistent backend still unavailable.",
          };
        }
        this.lastError = null;
      } catch (err) {
        this.persistentConnected = false;
        this.persistentCount = null;
        this.lastError = sanitizeErrorMessage(err);
        return {
          connected: false,
          flushed: 0,
          remaining: this.outbox.length,
          error: this.lastError,
        };
      }
    }

    if (!this.persistentConnected || !this.adapter.isConnected()) {
      return { connected: false, flushed: 0, remaining: this.outbox.length };
    }

    let flushed = 0;
    const remaining: PersistentOutboxEntry[] = [];
    let flushError: string | undefined;

    for (let i = 0; i < this.outbox.length; i += 1) {
      const entry = this.outbox[i];
      if (flushError) {
        remaining.push(entry);
        continue;
      }
      try {
        if (entry.op === "upsert") {
          const validated = this.normalizeAndValidateRecord(
            entry.type,
            entry.id,
            isPlainObject(entry.data) ? entry.data : {},
            entry.updated_at,
            true
          );
          if (!validated.ok) {
            // Drop polluted outbox entry instead of replaying invalid data to primary DB
            continue;
          }
          const rec = validated.record;
          await this.adapter.upsert(rec);
          this.cache[entry.type].set(rec.id, rec);
        } else {
          await this.adapter.delete(entry.type, entry.id);
          this.cache[entry.type].delete(entry.id);
        }
        flushed += 1;
      } catch (err) {
        flushError = sanitizeErrorMessage(err);
        this.lastError = flushError;
        remaining.push({
          ...entry,
          attempts: entry.attempts + 1,
          last_error: flushError,
        });
      }
    }

    this.outbox = remaining;
    this.saveOutbox();
    this.saveLocalCache();

    if (!flushError) {
      try {
        this.persistentCount = await this.adapter.countAll();
        this.lastSync = new Date().toISOString();
      } catch {
        // leave previous count
      }
    }

    return {
      connected: this.persistentConnected,
      flushed,
      remaining: this.outbox.length,
      ...(flushError ? { error: flushError } : {}),
    };
  }

  private isFallbackActive(): boolean {
    if (this.outbox.length > 0) return true;
    if (this.adapterConfigured && !this.persistentConnected) return true;
    return !this.persistentConnected;
  }

  private getPrimaryLabel(sqlitePersistent: boolean): string {
    if (this.persistentConnected && this.adapter) return this.adapter.name;
    if (sqlitePersistent) return "sqlite_persistent";
    return "sqlite_ephemeral_fallback";
  }

  getHealthSnapshot(
    sqliteDiag: { persistent: boolean; memory_count: number },
    onRender: boolean
  ): PersistentHealthSnapshot {
    const adapterLive = Boolean(this.adapter && this.persistentConnected && this.adapter.isConnected());
    const primaryDb = adapterLive
      ? this.adapter!.name
      : sqliteDiag.persistent
        ? "sqlite_persistent"
        : "sqlite_ephemeral_fallback";
    const fallbackActive =
      this.outbox.length > 0 ||
      (this.adapterConfigured && !adapterLive) ||
      (!adapterLive && !sqliteDiag.persistent);

    // CRITICAL INVARIANT: Never emit misleading ephemeral disk warning when
    // a persistent primary DB (e.g. MongoDB or persistent SQLite disk) is connected/healthy.
    const ephemeralWarning =
      onRender && !adapterLive && !sqliteDiag.persistent
        ? "Free-tier Render disk is ephemeral — SQLite memory wipes on redeploy. Configure MONGODB_URI as primary persistent DB or attach a paid Persistent Disk at /var/data and set MINDSCAPE_DB_PATH=/var/data/vision_core_memory.db."
        : null;

    let fallbackWarning: string | null = null;
    if (this.adapterConfigured && !adapterLive) {
      fallbackWarning =
        this.outbox.length > 0
          ? `Persistent primary DB is disconnected; local fallback active with ${this.outbox.length} queued write(s) awaiting reconnect sync.`
          : "Persistent primary DB is disconnected; running in local fallback mode until reconnect.";
    } else if (this.outbox.length > 0) {
      fallbackWarning = `${this.outbox.length} queued write(s) awaiting persistent DB sync.`;
    }

    return {
      primary_db: primaryDb,
      persistent_connected: adapterLive || sqliteDiag.persistent,
      persistent_count: adapterLive
        ? this.persistentCount
        : sqliteDiag.persistent
          ? sqliteDiag.memory_count
          : null,
      cache_count: this.getCacheCount(),
      fallback_active: fallbackActive,
      outbox_pending_count: this.outbox.length,
      last_sync: this.lastSync,
      ephemeral_warning: ephemeralWarning,
      fallback_warning: fallbackWarning,
      last_error: this.lastError,
    };
  }
}
