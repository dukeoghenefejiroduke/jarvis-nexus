import { GoogleGenAI } from "@google/genai";
import Database from "better-sqlite3";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { isValidSecretKey } from "../../src/config.js";
import {
  compileHologramContract,
  type EarthMarker,
  type HolographicOutputContract,
  type ProceduralPrimitiveSpec,
  tryParseStrictJsonContract,
} from "../../src/hologramCompiler.js";
import {
  getMindscapeAgentMeta,
  type MindscapeAgentId,
  resolveAudienceTier,
} from "../../src/mindscape.js";
import {
  canonicalizeFactKey,
  cleanAndDeduplicateFacts,
  gateProfileMemoriesReadTime,
  isInstructionOrSelfCheckText,
  isRegistryOrOperationalKey,
  isVoiceCorrectionDirective,
  type QuarantinedFactRecord,
  validateCanonicalFact,
  validateProfileScalar,
} from "../../src/invariants.js";
import {
  type AppStatePromptContext,
  buildV7SystemPromptWithProfile,
} from "./UnrestrictedV7Prompt.js";

export type MyAppAccessLevel = "READ_ONLY" | "ASK_FIRST" | "TRUSTED" | "BLOCKED";

export interface PermanentUserRecord {
  user_id: string;
  username: string;
  is_locked_permanent: boolean;
  has_pin: boolean;
  has_recovery_code: boolean;
  owner_device_id: string | null;
  created_at: string;
  updated_at: string;
}

const RECOVERY_WORDLIST: readonly string[] = [
  "anchor", "amber", "anvil", "apple", "arbor", "arrow", "aspen", "atlas",
  "badge", "barge", "basil", "beacon", "berry", "birch", "blade", "bloom",
  "board", "boulder", "branch", "breeze", "bridge", "bright", "brook", "brush",
  "cabin", "cairn", "camel", "canal", "canyon", "carbon", "cargo", "cedar",
  "chalk", "charm", "chase", "chest", "chime", "cider", "circle", "claim",
  "cliff", "clock", "cloud", "clover", "coach", "coast", "cobalt", "comet",
  "compass", "copper", "coral", "corner", "cotton", "course", "crane", "creek",
  "crest", "crisp", "crown", "crystal", "current", "cycle", "dagger", "daisy",
  "dawn", "delta", "desert", "detail", "diamond", "diesel", "dock", "dome",
  "drift", "eagle", "earth", "echo", "ember", "emerald", "engine", "epoch",
  "fable", "falcon", "ferry", "fiber", "field", "figure", "flint", "flora",
  "focus", "forest", "forge", "fossil", "frame", "frost", "garden", "garnet",
  "gate", "glacier", "glade", "globe", "grain", "granite", "grape", "gravel",
  "grove", "guard", "guide", "harbor", "harvest", "haven", "hawk", "hazel",
  "heart", "heather", "helix", "helmet", "heron", "hill", "hollow", "horizon",
  "hunter", "index", "indigo", "inlet", "iron", "island", "ivory", "jacket",
  "jasper", "jewel", "journal", "jungle", "karma", "keel", "kettle", "kernel",
  "kite", "knight", "knot", "lagoon", "lamp", "lantern", "larch", "laser",
  "laurel", "ledge", "lemon", "lever", "light", "linden", "linen", "lion",
  "locket", "lodge", "lotus", "lumen", "lunar", "magnet", "maple", "marble",
  "margin", "market", "marsh", "matrix", "meadow", "medal", "melon", "mercury",
  "mesa", "metal", "meter", "mirror", "mist", "model", "monarch", "moon",
  "moss", "motion", "mount", "nectar", "needle", "nexus", "nimbus", "noble",
  "north", "notch", "nova", "nutmeg", "oasis", "ocean", "ochre", "olive",
  "omega", "onyx", "opal", "orbit", "orchid", "origin", "otter", "ounce",
  "owl", "ozone", "paddle", "palm", "panel", "paper", "path", "pearl",
  "pebble", "pedal", "pepper", "petal", "phase", "phoenix", "pilot", "pine",
  "pivot", "planet", "plaza", "plume", "pocket", "point", "polar", "pond",
  "poplar", "portal", "prism", "pulse", "quartz", "quest", "quill", "radar",
  "radius", "raven", "reef", "relic", "ridge", "river", "robin", "rocket",
  "rose", "ruby", "rune", "saddle", "safari", "sage", "sail", "salmon",
  "sand", "sapphire", "scale", "scout", "scroll", "sector", "seed", "shadow",
  "shell", "shield", "shore", "signal", "silver", "slate", "slope", "smoke",
  "solar", "sonic", "spark", "spire", "spring", "spruce", "star", "steel",
  "stone", "storm", "stream", "summit", "sunset", "surge", "swift", "symbol",
  "table", "talent", "tango", "temple", "terra", "thistle", "thorn", "throne",
  "thunder", "ticket", "tide", "tiger", "timber", "titan", "token", "topaz",
  "torch", "tower", "trail", "transit", "trench", "tropic", "tulip", "tunnel",
  "turbo", "turtle", "umber", "union", "unity", "urban", "valley", "valve",
  "vault", "vector", "velvet", "vertex", "vessel", "victor", "violet", "vista",
  "voyage", "walnut", "warden", "water", "wave", "willow", "window", "winter",
  "wonder", "world", "zenith", "zephyr",
];

const MAX_FAILED_PIN_ATTEMPTS = 5;
const PIN_LOCKOUT_MS = 5 * 60 * 1000;

export class HealthNotesDecryptionError extends Error {
  readonly code = "HEALTH_NOTES_DECRYPTION_FAILED";
  constructor(message = "Failed to decrypt health_notes: vault key mismatch or missing.") {
    super(message);
    this.name = "HealthNotesDecryptionError";
  }
}

export interface HealthNotesVaultStatus {
  configured: boolean;
  mode: "env_vault_key" | "dev_fallback_warning" | "missing_production_error";
  warning: string | null;
}

const HEALTH_NOTES_DECRYPT_ERROR_PLACEHOLDER =
  "[HEALTH_NOTES_DECRYPTION_ERROR: key mismatch or missing vault key — ciphertext preserved]";

let devVaultKeyWarningLogged = false;

function isProductionVaultEnv(): boolean {
  return /^(?:production|prod|staging)$/i.test((process.env.NODE_ENV || "").trim());
}

export function getHealthNotesVaultStatus(): HealthNotesVaultStatus {
  const configured = Boolean(
    process.env.MINDSCAPE_VAULT_KEY?.trim() || process.env.VAULT_PASSPHRASE?.trim()
  );
  if (configured) {
    return { configured: true, mode: "env_vault_key", warning: null };
  }
  if (isProductionVaultEnv()) {
    return {
      configured: false,
      mode: "missing_production_error",
      warning:
        "CRITICAL: MINDSCAPE_VAULT_KEY or VAULT_PASSPHRASE is required in production to protect health_notes at rest.",
    };
  }
  return {
    configured: false,
    mode: "dev_fallback_warning",
    warning:
      "WARNING: MINDSCAPE_VAULT_KEY and VAULT_PASSPHRASE are not set; using non-production fallback key for health_notes.",
  };
}

function assertProductionVaultKeyConfigured(): HealthNotesVaultStatus {
  const status = getHealthNotesVaultStatus();
  if (!status.configured && isProductionVaultEnv()) {
    throw new Error(status.warning || "MINDSCAPE_VAULT_KEY or VAULT_PASSPHRASE must be set in production.");
  }
  if (!status.configured && !devVaultKeyWarningLogged) {
    devVaultKeyWarningLogged = true;
    console.warn(`[SECURITY WARNING] ${status.warning}`);
  }
  return status;
}

function getEffectiveHealthNotesSecret(dbPath?: string): string {
  const configured =
    process.env.MINDSCAPE_VAULT_KEY?.trim() ||
    process.env.VAULT_PASSPHRASE?.trim() ||
    "";
  if (configured) return configured;
  if (isProductionVaultEnv()) {
    throw new Error(
      "CRITICAL: MINDSCAPE_VAULT_KEY or VAULT_PASSPHRASE is required in production to encrypt/decrypt health_notes."
    );
  }
  if (!devVaultKeyWarningLogged) {
    devVaultKeyWarningLogged = true;
    console.warn(
      "[SECURITY WARNING] MINDSCAPE_VAULT_KEY and VAULT_PASSPHRASE are not set; using non-production fallback key for health_notes."
    );
  }
  return `NON_PROD_DEV_FALLBACK_KEY:${path.basename(dbPath || "vision_core_memory.db")}`;
}

function deriveHealthNotesKey(salt: Buffer, dbPath?: string): Buffer {
  return crypto.scryptSync(getEffectiveHealthNotesSecret(dbPath), salt, 32);
}

function encryptHealthNotesAtRest(plaintext: string, dbPath?: string): string {
  const clean = String(plaintext || "").trim();
  if (!clean) return "";
  if (clean.startsWith("enc:v1:")) return clean;
  const salt = crypto.randomBytes(16);
  const key = deriveHealthNotesKey(salt, dbPath);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(clean, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `enc:v1:${salt.toString("base64")}:${iv.toString("base64")}:${tag.toString("base64")}:${encrypted.toString("base64")}`;
}

function decryptHealthNotesAtRest(stored: string, dbPath?: string): string {
  const raw = String(stored || "");
  if (!raw || !raw.startsWith("enc:v1:")) return raw;
  const parts = raw.split(":");
  if (parts.length !== 6) {
    throw new HealthNotesDecryptionError("Malformed enc:v1 health_notes ciphertext — preserved in DB.");
  }
  try {
    const salt = Buffer.from(parts[2], "base64");
    const iv = Buffer.from(parts[3], "base64");
    const tag = Buffer.from(parts[4], "base64");
    const ciphertext = Buffer.from(parts[5], "base64");
    const key = deriveHealthNotesKey(salt, dbPath);
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8");
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new HealthNotesDecryptionError(
      `Failed to decrypt health_notes (key mismatch or missing vault key; ciphertext preserved): ${detail}`
    );
  }
}

function normalizeRecoveryCode(raw: string): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z\s]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

function generateRecoveryCode12(): string {
  const words: string[] = [];
  for (let i = 0; i < 12; i++) {
    words.push(RECOVERY_WORDLIST[crypto.randomInt(0, RECOVERY_WORDLIST.length)]);
  }
  return words.join(" ");
}

export interface UserProfileRecord {
  user_id: string;
  display_name: string;
  gender: string;
  dob: string | null;
  age: number | null;
  home_city: string;
  phone: string;
  email: string;
  health_notes: string;
  health_notes_error?: string;
  preferences: Record<string, unknown>;
  updated_at: string;
}

export interface UserDeviceRecord {
  device_id: string;
  user_id: string;
  device_number: number;
  display_label: string;
  platform: string;
  hardware_signature: string;
  ip_ua_hash: string;
  capabilities: Record<string, unknown>;
  online: boolean;
  unlinked: boolean;
  is_owner_device: boolean;
  last_seen_at: string;
  created_at: string;
}

export interface PendingActionState {
  action_id: string;
  specialist: string;
  target_device_id: string;
  target_label: string;
  command: string;
  action: string;
  value?: unknown;
  confirmation_id?: string;
  created_at: string;
}

export interface DesignSceneState {
  scene_id: string;
  title: string;
  object_type: string;
  dimensions: Record<string, unknown>;
  color?: string;
  primitives: Array<Record<string, unknown>>;
  code?: string;
  framework?: string;
  filename?: string;
  version: number;
  updated_at: string;
}

export interface FaceSwitchLogEntry {
  from: string;
  to: string;
  reason: string;
  timestamp: string;
}

export interface CoreMemoryItem {
  key: string;
  value: string;
  source_face: string;
  epistemic_tag: "memory" | "searched" | "inferred" | "unknown";
  updated_at: string;
}

export interface CoreSelfIdentity {
  user_id: string;
  core_name: string;
  core_values: string[];
  core_memories: CoreMemoryItem[];
  operator_relationship: string;
  updated_at: string;
}

export interface SessionStateRecord {
  user_id: string;
  session_id: string;
  sticky_specialist: string | null;
  pending_action: PendingActionState | null;
  design_scene_state: DesignSceneState | null;
  safety_closure_lock: boolean;
  safety_closure_reason: string | null;
  face_switch_log?: FaceSwitchLogEntry[];
  updated_at: string;
}

export interface CoreConversationTurnRecord {
  id: number;
  session_id: string;
  agent_id: string;
  selected_ai: string;
  active_engine: string;
  role: "user" | "assistant";
  content: string;
  hologram_mode: string;
  contract_json: string | null;
  created_at: string;
}

export interface CoreSpatialCoordinateRecord {
  id: number;
  session_id: string;
  agent_id: string;
  location_name: string;
  lat: number;
  lon: number;
  zoom_altitude: number;
  markers: EarthMarker[];
  created_at: string;
}

export interface CoreCadAssemblyRecord {
  id: number;
  session_id: string;
  agent_id: string;
  name: string;
  primitives: ProceduralPrimitiveSpec[];
  summary: string;
  created_at: string;
}

export interface CoreHardwareStateRecord {
  device_id: string;
  source: string;
  label: string;
  protocol: string;
  status: string;
  metrics: Record<string, unknown>;
  last_seen_at: string;
}

export interface CoreMyAppPermissionRecord {
  app_id: string;
  app_name: string;
  access_level: MyAppAccessLevel;
  scopes: string[];
  updated_at: string;
}

export interface GeminiInteractionsClientLike {
  interactions: {
    create: (params: Record<string, unknown>) => Promise<{
      output_text?: string;
    }>;
  };
}

export type CoreRouteMode = "online_gemini" | "local_ollama" | "offline_deterministic";

export interface CoreUserRawRow {
  user_id: string;
  username: string;
  pin_hash: string | null;
  recovery_code_hash?: string | null;
  failed_pin_attempts?: number;
  pin_locked_until_ms?: number;
  is_locked_permanent: number;
  owner_device_id?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CoreDeviceLinkCodeRawRow {
  code: string;
  user_id: string;
  expires_at_ms: number;
  used: number;
  created_at: string;
}

export interface CoreUserProfileRawRow {
  user_id: string;
  display_name: string;
  gender: string;
  dob: string | null;
  home_city: string;
  phone?: string;
  email?: string;
  health_notes: string;
  preferences_json: string;
  updated_at: string;
}

export interface CoreUserDeviceRawRow {
  device_id: string;
  user_id: string;
  device_number: number;
  display_label: string;
  platform: string;
  hardware_signature: string;
  ip_ua_hash: string;
  recovery_token_hash: string;
  capabilities_json: string;
  online: number;
  unlinked?: number;
  is_owner_device?: number;
  last_seen_at: string;
  created_at: string;
}

export interface CoreSessionStateRawRow {
  user_id: string;
  session_id: string;
  sticky_specialist: string | null;
  pending_action_json: string | null;
  design_scene_state_json: string | null;
  safety_closure_lock: number;
  safety_closure_reason: string | null;
  updated_at: string;
}

export interface CoreConversationTurnRawRow {
  id: number;
  user_id?: string;
  session_id: string;
  agent_id: string;
  selected_ai: string;
  active_engine: string;
  role: "user" | "assistant";
  content: string;
  hologram_mode: string;
  contract_json: string | null;
  created_at: string;
}

export interface CoreMyAppPermissionRawRow {
  user_id?: string;
  app_id: string;
  app_name: string;
  access_level: MyAppAccessLevel;
  scopes_json: string;
  updated_at: string;
}

export interface CoreUserSettingsRawRow {
  user_id: string;
  settings_json: string;
  updated_at: string;
}

export interface CoreBrainCloudSnapshot {
  users: CoreUserRawRow[];
  user_profiles: CoreUserProfileRawRow[];
  user_devices: CoreUserDeviceRawRow[];
  conversation_turns: CoreConversationTurnRawRow[];
  myapps_permissions: CoreMyAppPermissionRawRow[];
  session_states?: CoreSessionStateRawRow[];
  device_link_codes?: CoreDeviceLinkCodeRawRow[];
  user_settings?: CoreUserSettingsRawRow[];
}

export interface CoreBrainMirrorAdapter {
  hydrateCoreBrainSnapshot(): Promise<CoreBrainCloudSnapshot | null>;
  mirrorUser(row: CoreUserRawRow): Promise<void>;
  mirrorUserProfile(row: CoreUserProfileRawRow): Promise<void>;
  mirrorUserDevice(row: CoreUserDeviceRawRow): Promise<void>;
  mirrorSessionState(row: CoreSessionStateRawRow): Promise<void>;
  mirrorConversationTurn?(row: CoreConversationTurnRawRow): Promise<void>;
  mirrorMyAppPermission?(row: CoreMyAppPermissionRawRow): Promise<void>;
  deleteMyAppPermission?(appId: string, userId?: string): Promise<void>;
  mirrorLinkCode?(row: CoreDeviceLinkCodeRawRow): Promise<void>;
  consumeLinkCode?(code: string): Promise<CoreDeviceLinkCodeRawRow | null>;
  deleteExpiredLinkCodes?(nowMs: number): Promise<void>;
  mirrorUserSettings?(row: CoreUserSettingsRawRow): Promise<void>;
}

export interface CoreBrainHydrationResult {
  hydrated: boolean;
  reason?: string;
  counts: {
    users: number;
    user_profiles: number;
    user_devices: number;
    conversation_turns: number;
    myapps_permissions: number;
    session_states: number;
  };
}

export interface CoreBrainRouteResult {
  routeUsed: CoreRouteMode;
  online: boolean;
  model: string;
  contract: HolographicOutputContract;
  turnId: number;
  fallbackReason?: string;
}

const V7_JSON_CONTRACT_SCHEMA = {
  type: "object",
  properties: {
    selectedAI: { type: "string" },
    activeEngine: { type: "string" },
    audienceTier: {
      type: "string",
      enum: ["plainspoken", "builder", "deep_tech"],
    },
    hudAccentColor: { type: "string" },
    voiceProfile: { type: "string" },
    parallelSubAgents: {
      type: "array",
      items: {
        type: "object",
        properties: {
          aiName: { type: "string" },
          task: { type: "string" },
          status: { type: "string" },
        },
      },
    },
    hologramMode: {
      type: "string",
      enum: [
        "EARTH_GLOBE",
        "IMAGE_TO_3D_MESH",
        "PROCEDURAL_3D_CAD",
        "TELEMETRY_TOPOLOGY",
        "AI_CORE",
      ],
    },
    projectionStyle: {
      type: "string",
      enum: ["STANDARD_3D", "PEPPERS_GHOST_4WAY"],
    },
    hologramPayload: {
      type: "object",
      properties: {
        earthTarget: {
          type: "object",
          properties: {
            locationName: { type: "string" },
            lat: { type: "number" },
            lon: { type: "number" },
            zoomAltitude: { type: "number" },
          },
        },
        image2DExtrusion: {
          type: "object",
          properties: {
            extrusionDepth: { type: "number" },
            wireframeOverlay: { type: "boolean" },
          },
        },
        proceduralPrimitives: { type: "array" },
        telemetryGraph: { type: "object" },
      },
    },
    hardwareOrAppAction: {
      type: "object",
      properties: {
        triggered: { type: "boolean" },
        targetAppOrDevice: { type: "string" },
        action: { type: "string" },
        requiresUserConfirmation: { type: "boolean" },
      },
      required: ["triggered", "targetAppOrDevice", "action", "requiresUserConfirmation"],
    },
    spokenResponse: { type: "string" },
  },
  required: ["selectedAI", "hologramMode", "projectionStyle", "hologramPayload", "hardwareOrAppAction", "spokenResponse"],
} as const;

export class CoreBrainMemory {
  private readonly db: Database.Database;
  readonly dbPath: string;
  private cloudMirror: CoreBrainMirrorAdapter | null = null;
  private isHydratingFromCloud = false;
  private readonly healthNotesWarnings = new Map<string, string>();
  private legacyCleanupStats: {
    quarantined: number;
    deduplicated: number;
    cleaned_count: number;
    quarantined_records: QuarantinedFactRecord[];
    last_cleaned_at: string | null;
  } = {
    quarantined: 0,
    deduplicated: 0,
    cleaned_count: 0,
    quarantined_records: [],
    last_cleaned_at: null,
  };

  constructor(options?: {
    dbPath?: string;
    stateDir?: string;
    allowUnconfiguredVaultOnBoot?: boolean;
  }) {
    if (options !== undefined && (typeof options !== "object" || options === null)) {
      throw new TypeError("CoreBrainMemory expects an options object { dbPath?, stateDir?, allowUnconfiguredVaultOnBoot? }.");
    }
    if (options?.allowUnconfiguredVaultOnBoot) {
      const status = getHealthNotesVaultStatus();
      if (!status.configured && isProductionVaultEnv()) {
        console.warn(
          `[SECURITY WARNING] ${status.warning} Server will boot, and health_notes encryption/decryption remains locked until configured.`
        );
      } else {
        assertProductionVaultKeyConfigured();
      }
    } else {
      assertProductionVaultKeyConfigured();
    }
    const envDbPath = process.env.MINDSCAPE_DB_PATH?.trim() || "";
    if (options?.dbPath) {
      this.dbPath = options.dbPath;
    } else if (envDbPath && !options?.stateDir) {
      this.dbPath = envDbPath;
    } else {
      const dir = options?.stateDir || path.join(process.cwd(), "data");
      fs.mkdirSync(dir, { recursive: true });
      this.dbPath = path.join(dir, "vision_core_memory.db");
    }
    if (this.dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(path.resolve(this.dbPath)), { recursive: true });
    }
    this.db = new Database(this.dbPath);
    this.db.pragma("journal_mode = WAL");
    this.db.pragma("foreign_keys = ON");
    this.initSchema();
  }

  getLegacyCleanupReport() {
    return {
      quarantined: this.legacyCleanupStats.quarantined,
      deduplicated: this.legacyCleanupStats.deduplicated,
      cleaned_count: this.legacyCleanupStats.cleaned_count,
      quarantined_records: [...this.legacyCleanupStats.quarantined_records],
      last_cleaned_at: this.legacyCleanupStats.last_cleaned_at,
    };
  }

  getPersistenceDiagnostics(): {
    db_path: string;
    db_writable: boolean;
    memory_count: number;
    vault_configured: boolean;
    persistent: boolean;
  } {
    let dbWritable = false;
    try {
      if (this.dbPath === ":memory:") {
        dbWritable = this.db.open;
      } else {
        fs.accessSync(path.dirname(path.resolve(this.dbPath)), fs.constants.W_OK);
        dbWritable = this.db.open && !this.db.readonly;
      }
    } catch {
      dbWritable = false;
    }
    let memoryCount = 0;
    try {
      const rows = this.db
        .prepare("SELECT core_memories_json FROM core_self")
        .all() as Array<{ core_memories_json: string }>;
      for (const row of rows) {
        try {
          const arr = JSON.parse(row.core_memories_json || "[]") as Array<{ key?: string; value?: string; updated_at?: string }>;
          if (Array.isArray(arr)) {
            const validArr = arr.filter(
              (m) => m && typeof m.key === "string" && typeof m.value === "string" && validateCanonicalFact(m.key, m.value).ok
            );
            memoryCount += validArr.length;
          }
        } catch {
          // ignore malformed legacy row
        }
      }
    } catch {
      memoryCount = 0;
    }
    const envDbPath = process.env.MINDSCAPE_DB_PATH?.trim() || "";
    const resolved = this.dbPath === ":memory:" ? ":memory:" : path.resolve(this.dbPath);
    const persistent =
      this.dbPath !== ":memory:" &&
      (Boolean(envDbPath && path.resolve(envDbPath) === resolved) ||
        resolved.startsWith("/var/data" + path.sep));
    return {
      db_path: this.dbPath,
      db_writable: dbWritable,
      memory_count: memoryCount,
      vault_configured: getHealthNotesVaultStatus().configured,
      persistent,
    };
  }

  getHealthNotesWarnings(): Array<{ user_id: string; warning: string }> {
    return Array.from(this.healthNotesWarnings.entries()).map(([user_id, warning]) => ({
      user_id,
      warning,
    }));
  }

  private ensureColumn(table: string, column: string, definition: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (cols.some((c) => c.name === column)) return false;
    this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    return true;
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        selected_ai TEXT NOT NULL,
        active_engine TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
        content TEXT NOT NULL,
        hologram_mode TEXT NOT NULL,
        contract_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_turns_session ON conversation_turns (session_id, id DESC);

      CREATE TABLE IF NOT EXISTS spatial_coordinates (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        location_name TEXT NOT NULL,
        lat REAL NOT NULL,
        lon REAL NOT NULL,
        zoom_altitude REAL NOT NULL,
        markers_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS cad_assemblies (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL DEFAULT '',
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        name TEXT NOT NULL,
        primitives_json TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hardware_states (
        user_id TEXT NOT NULL DEFAULT '',
        device_id TEXT NOT NULL,
        source TEXT NOT NULL,
        label TEXT NOT NULL,
        protocol TEXT NOT NULL,
        status TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        last_seen_at TEXT NOT NULL,
        PRIMARY KEY (user_id, device_id)
      );

      CREATE TABLE IF NOT EXISTS myapps_permissions (
        user_id TEXT NOT NULL DEFAULT '',
        app_id TEXT NOT NULL,
        app_name TEXT NOT NULL,
        access_level TEXT NOT NULL CHECK(access_level IN ('READ_ONLY', 'ASK_FIRST', 'TRUSTED', 'BLOCKED')),
        scopes_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, app_id)
      );

      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pin_hash TEXT,
        recovery_code_hash TEXT,
        failed_pin_attempts INTEGER NOT NULL DEFAULT 0,
        pin_locked_until_ms INTEGER NOT NULL DEFAULT 0,
        is_locked_permanent INTEGER NOT NULL DEFAULT 1,
        owner_device_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_prevent_permanent_user_delete
      BEFORE DELETE ON users
      WHEN OLD.is_locked_permanent = 1
      BEGIN
        SELECT RAISE(ABORT, 'PERMANENT_ACCOUNT_DELETE_BLOCKED');
      END;

      CREATE TRIGGER IF NOT EXISTS trg_prevent_username_change
      BEFORE UPDATE OF username ON users
      WHEN NEW.username != OLD.username
      BEGIN
        SELECT RAISE(ABORT, 'USERNAME_IMMUTABLE');
      END;

      CREATE TABLE IF NOT EXISTS user_profiles (
        user_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        gender TEXT NOT NULL DEFAULT '',
        dob TEXT,
        home_city TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        health_notes TEXT NOT NULL DEFAULT '',
        preferences_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(user_id)
      );

      CREATE TABLE IF NOT EXISTS user_devices (
        device_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        device_number INTEGER NOT NULL,
        display_label TEXT NOT NULL,
        platform TEXT NOT NULL,
        hardware_signature TEXT NOT NULL DEFAULT '',
        ip_ua_hash TEXT NOT NULL DEFAULT '',
        recovery_token_hash TEXT NOT NULL DEFAULT '',
        capabilities_json TEXT NOT NULL DEFAULT '{}',
        online INTEGER NOT NULL DEFAULT 1,
        unlinked INTEGER NOT NULL DEFAULT 0,
        is_owner_device INTEGER NOT NULL DEFAULT 0,
        last_seen_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(user_id)
      );

      CREATE INDEX IF NOT EXISTS idx_user_devices_user ON user_devices (user_id, device_number ASC);
      CREATE INDEX IF NOT EXISTS idx_user_devices_sig ON user_devices (hardware_signature);
      CREATE INDEX IF NOT EXISTS idx_user_devices_ipua ON user_devices (ip_ua_hash);
      CREATE INDEX IF NOT EXISTS idx_user_devices_tok ON user_devices (recovery_token_hash);

      CREATE TABLE IF NOT EXISTS device_link_codes (
        code TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        expires_at_ms INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(user_id)
      );

      CREATE TABLE IF NOT EXISTS session_state (
        user_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        sticky_specialist TEXT,
        pending_action_json TEXT,
        design_scene_state_json TEXT,
        safety_closure_lock INTEGER NOT NULL DEFAULT 0,
        safety_closure_reason TEXT,
        face_switch_log_json TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, session_id)
      );

      CREATE TABLE IF NOT EXISTS core_self (
        user_id TEXT PRIMARY KEY,
        core_name TEXT NOT NULL DEFAULT 'V.I.S.I.O.N. Mindscape',
        core_values_json TEXT NOT NULL DEFAULT '[]',
        core_memories_json TEXT NOT NULL DEFAULT '[]',
        operator_relationship TEXT NOT NULL DEFAULT 'Trusted partner and unified voice-first assistant',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS user_settings (
        user_id TEXT PRIMARY KEY,
        settings_json TEXT NOT NULL DEFAULT '{}',
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS account_audit_log (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        category TEXT NOT NULL,
        summary TEXT NOT NULL,
        details_json TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS one_time_recovery_tokens (
        token_hash TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        device_label TEXT NOT NULL DEFAULT '',
        expires_at_ms INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        used_at TEXT,
        created_at TEXT NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(user_id)
      );
    `);

    // Safe forward migrations for pre-existing SQLite WAL files
    this.ensureColumn("users", "owner_device_id", "TEXT");
    this.ensureColumn("users", "recovery_code_hash", "TEXT");
    this.ensureColumn("users", "failed_pin_attempts", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("users", "pin_locked_until_ms", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("user_profiles", "phone", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("user_profiles", "email", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("user_devices", "unlinked", "INTEGER NOT NULL DEFAULT 0");
    this.ensureColumn("user_devices", "is_owner_device", "INTEGER NOT NULL DEFAULT 1");
    this.ensureColumn("conversation_turns", "user_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("spatial_coordinates", "user_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("cad_assemblies", "user_id", "TEXT NOT NULL DEFAULT ''");
    this.ensureColumn("session_state", "face_switch_log_json", "TEXT NOT NULL DEFAULT '[]'");
    // All active linked devices are full Owners under the updated fleet policy
    this.db.prepare("UPDATE user_devices SET is_owner_device = 1 WHERE unlinked = 0 AND is_owner_device = 0").run();

    // Upgrade legacy single-PK hardware_states / myapps_permissions to composite (user_id, id) PK
    const hwCols = this.db.prepare("PRAGMA table_info(hardware_states)").all() as Array<{ name: string }>;
    if (!hwCols.some((c) => c.name === "user_id")) {
      const migrateHw = this.db.transaction(() => {
        this.db.exec(`
          CREATE TABLE hardware_states_v2 (
            user_id TEXT NOT NULL DEFAULT '',
            device_id TEXT NOT NULL,
            source TEXT NOT NULL,
            label TEXT NOT NULL,
            protocol TEXT NOT NULL,
            status TEXT NOT NULL,
            metrics_json TEXT NOT NULL,
            last_seen_at TEXT NOT NULL,
            PRIMARY KEY (user_id, device_id)
          );
          INSERT INTO hardware_states_v2 (user_id, device_id, source, label, protocol, status, metrics_json, last_seen_at)
          SELECT '', device_id, source, label, protocol, status, metrics_json, last_seen_at FROM hardware_states;
          DROP TABLE hardware_states;
          ALTER TABLE hardware_states_v2 RENAME TO hardware_states;
        `);
      });
      migrateHw();
    }

    const permCols = this.db.prepare("PRAGMA table_info(myapps_permissions)").all() as Array<{ name: string }>;
    if (!permCols.some((c) => c.name === "user_id")) {
      const migratePerm = this.db.transaction(() => {
        this.db.exec(`
          CREATE TABLE myapps_permissions_v2 (
            user_id TEXT NOT NULL DEFAULT '',
            app_id TEXT NOT NULL,
            app_name TEXT NOT NULL,
            access_level TEXT NOT NULL CHECK(access_level IN ('READ_ONLY', 'ASK_FIRST', 'TRUSTED', 'BLOCKED')),
            scopes_json TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, app_id)
          );
          INSERT INTO myapps_permissions_v2 (user_id, app_id, app_name, access_level, scopes_json, updated_at)
          SELECT '', app_id, app_name, access_level, scopes_json, updated_at FROM myapps_permissions;
          DROP TABLE myapps_permissions;
          ALTER TABLE myapps_permissions_v2 RENAME TO myapps_permissions;
        `);
      });
      migratePerm();
    }

    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_turns_user_session ON conversation_turns (user_id, session_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_spatial_user_session ON spatial_coordinates (user_id, session_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_cad_user ON cad_assemblies (user_id, id DESC);
      CREATE INDEX IF NOT EXISTS idx_hw_user ON hardware_states (user_id, last_seen_at DESC);
      CREATE INDEX IF NOT EXISTS idx_myapps_user ON myapps_permissions (user_id, updated_at DESC);
      CREATE INDEX IF NOT EXISTS idx_audit_user_created ON account_audit_log (user_id, id DESC);
    `);

    this.migrateAndCleanLegacyMemories();
  }

  migrateAndCleanLegacyMemories(): {
    quarantined: number;
    deduplicated: number;
    cleaned_count: number;
    quarantined_records: QuarantinedFactRecord[];
  } {
    let totalQuarantined = 0;
    let totalDeduplicated = 0;
    const allQuarantined: QuarantinedFactRecord[] = [];
    const now = new Date().toISOString();

    try {
      const coreByUser = new Map<string, CoreMemoryItem[]>();
      const rows = this.db
        .prepare("SELECT user_id, core_memories_json FROM core_self")
        .all() as Array<{ user_id: string; core_memories_json: string }>;
      for (const row of rows) {
        let parsed: CoreMemoryItem[] = [];
        try {
          const arr = JSON.parse(row.core_memories_json || "[]");
          if (Array.isArray(arr)) parsed = arr;
        } catch {
          totalQuarantined += 1;
          allQuarantined.push({
            key: "corrupt_core_memories_json",
            value: String(row.core_memories_json || "").slice(0, 120),
            reason: "malformed_json",
            updated_at: now,
          });
          this.db
            .prepare("UPDATE core_self SET core_memories_json = '[]', updated_at = ? WHERE user_id = ?")
            .run(now, row.user_id);
          coreByUser.set(row.user_id, []);
          continue;
        }

        const result = cleanAndDeduplicateFacts(parsed);
        const cleanList = result.clean.slice(-100);
        coreByUser.set(row.user_id, cleanList);
        if (result.cleanedCount > 0) {
          totalQuarantined += result.quarantined.length;
          totalDeduplicated += result.deduplicatedCount;
          allQuarantined.push(...result.quarantined);
          this.db
            .prepare("UPDATE core_self SET core_memories_json = ?, updated_at = ? WHERE user_id = ?")
            .run(JSON.stringify(cleanList), now, row.user_id);
        }
      }

      const profileRows = this.db
        .prepare("SELECT user_id, display_name, gender, dob, home_city, phone, email, preferences_json FROM user_profiles")
        .all() as Array<{
          user_id: string;
          display_name: string;
          gender: string;
          dob?: string | null;
          home_city: string;
          phone?: string;
          email?: string;
          preferences_json?: string;
        }>;
      for (const pr of profileRows) {
        let cleanName = pr.display_name || "";
        let cleanGender = pr.gender || "";
        let cleanCity = pr.home_city || "";
        let cleanPhone = pr.phone || "";
        let cleanEmail = pr.email || "";
        let prefsObj: Record<string, unknown> = {};
        try {
          prefsObj = JSON.parse(pr.preferences_json || "{}") || {};
        } catch {
          prefsObj = {};
        }
        if (!cleanPhone && typeof prefsObj.phone === "string") cleanPhone = prefsObj.phone;
        if (!cleanEmail && typeof prefsObj.email === "string") cleanEmail = prefsObj.email;
        let dirty = false;

        if (cleanName && !validateCanonicalFact("operator_name", cleanName).ok) {
          totalQuarantined += 1;
          allQuarantined.push({
            key: "user_profiles.display_name",
            value: cleanName.slice(0, 120),
            reason: validateCanonicalFact("operator_name", cleanName).reason || "invalid_display_name",
            updated_at: now,
          });
          cleanName = "";
          dirty = true;
        }
        if (cleanGender && !validateCanonicalFact("operator_gender", cleanGender).ok) {
          totalQuarantined += 1;
          allQuarantined.push({
            key: "user_profiles.gender",
            value: cleanGender.slice(0, 120),
            reason: validateCanonicalFact("operator_gender", cleanGender).reason || "invalid_gender",
            updated_at: now,
          });
          cleanGender = "";
          dirty = true;
        }
        if (cleanCity && !validateCanonicalFact("home_city", cleanCity).ok) {
          totalQuarantined += 1;
          allQuarantined.push({
            key: "user_profiles.home_city",
            value: cleanCity.slice(0, 120),
            reason: validateCanonicalFact("home_city", cleanCity).reason || "invalid_home_city",
            updated_at: now,
          });
          cleanCity = "";
          dirty = true;
        }
        if (cleanPhone && !validateCanonicalFact("operator_phone", cleanPhone).ok) {
          totalQuarantined += 1;
          allQuarantined.push({
            key: "user_profiles.phone",
            value: cleanPhone.slice(0, 120),
            reason: validateCanonicalFact("operator_phone", cleanPhone).reason || "invalid_phone",
            updated_at: now,
          });
          cleanPhone = "";
          dirty = true;
        } else if (cleanPhone && !pr.phone) {
          dirty = true;
        }
        if (cleanEmail && !validateCanonicalFact("operator_email", cleanEmail).ok) {
          totalQuarantined += 1;
          allQuarantined.push({
            key: "user_profiles.email",
            value: cleanEmail.slice(0, 120),
            reason: validateCanonicalFact("operator_email", cleanEmail).reason || "invalid_email",
            updated_at: now,
          });
          cleanEmail = "";
          dirty = true;
        } else if (cleanEmail && !pr.email) {
          dirty = true;
        }

        // Cross-restore valid missing canonical fields from core_self (preserve canonical identity across migrations)
        const userCoreItems = coreByUser.get(pr.user_id) || [];
        const findValidCoreVal = (canonKey: string): string => {
          for (let i = userCoreItems.length - 1; i >= 0; i--) {
            const item = userCoreItems[i];
            if (canonicalizeFactKey(item.key) !== canonKey) continue;
            const v = validateCanonicalFact(canonKey, item.value);
            if (v.ok) return v.normalizedValue;
          }
          return "";
        };
        if (!cleanName) {
          const restored = findValidCoreVal("operator_name");
          if (restored) {
            cleanName = restored;
            dirty = true;
          }
        }
        if (!cleanGender) {
          const restored = findValidCoreVal("operator_gender");
          if (restored) {
            cleanGender = restored;
            dirty = true;
          }
        }
        if (!cleanCity) {
          const restored = findValidCoreVal("home_city");
          if (restored) {
            cleanCity = restored;
            dirty = true;
          }
        }
        if (!cleanPhone) {
          const restored = findValidCoreVal("operator_phone");
          if (restored) {
            cleanPhone = restored;
            dirty = true;
          }
        }
        if (!cleanEmail) {
          const restored = findValidCoreVal("operator_email");
          if (restored) {
            cleanEmail = restored;
            dirty = true;
          }
        }

        let prefsDirty = false;
        const prefKeyMap: Record<string, string> = {
          goal: "goal",
          favorite_food: "favorite_food",
          likes: "operator_likes",
          operator_likes: "operator_likes",
          dislikes: "operator_dislikes",
          operator_dislikes: "operator_dislikes",
          preference: "operator_preference",
          operator_preference: "operator_preference",
          communication_style: "communication_style",
        };
        for (const [pk, canonPref] of Object.entries(prefKeyMap)) {
          const pv = prefsObj[pk];
          if (typeof pv === "string" && pv.trim()) {
            const check = validateCanonicalFact(canonPref, pv);
            if (!check.ok) {
              totalQuarantined += 1;
              allQuarantined.push({
                key: `user_profiles.preferences.${pk}`,
                value: pv.slice(0, 120),
                reason: check.reason || "invalid_preference",
                updated_at: now,
              });
              delete prefsObj[pk];
              prefsDirty = true;
              dirty = true;
            }
          }
        }

        if (dirty) {
          this.db
            .prepare(
              prefsDirty
                ? "UPDATE user_profiles SET display_name = ?, gender = ?, home_city = ?, phone = ?, email = ?, preferences_json = ?, updated_at = ? WHERE user_id = ?"
                : "UPDATE user_profiles SET display_name = ?, gender = ?, home_city = ?, phone = ?, email = ?, updated_at = ? WHERE user_id = ?"
            )
            .run(
              ...(prefsDirty
                ? [cleanName, cleanGender, cleanCity, cleanPhone, cleanEmail, JSON.stringify(prefsObj), now, pr.user_id]
                : [cleanName, cleanGender, cleanCity, cleanPhone, cleanEmail, now, pr.user_id])
            );
        }

        // Synchronize valid user_profiles scalars into core_self so both stores match canonically.
        const profileRowAny = pr as Record<string, unknown>;
        const cleanDob = String(profileRowAny.dob || "").trim();
        const canonicalSyncPairs: Array<{ key: string; val: string }> = [];
        if (cleanName) canonicalSyncPairs.push({ key: "operator_name", val: cleanName });
        if (cleanGender) canonicalSyncPairs.push({ key: "operator_gender", val: cleanGender });
        if (cleanDob && /^\d{4}-\d{2}-\d{2}$/.test(cleanDob)) canonicalSyncPairs.push({ key: "operator_dob", val: cleanDob });
        if (cleanCity) canonicalSyncPairs.push({ key: "home_city", val: cleanCity });
        if (cleanPhone) canonicalSyncPairs.push({ key: "operator_phone", val: cleanPhone });
        if (cleanEmail) canonicalSyncPairs.push({ key: "operator_email", val: cleanEmail });

        const syncKeys = new Set(canonicalSyncPairs.map((p) => p.key));
        const needsSync = canonicalSyncPairs.some((p) => findValidCoreVal(p.key) !== p.val);
        if (needsSync) {
          const retained = userCoreItems.filter((item) => !syncKeys.has(canonicalizeFactKey(item.key)));
          const merged = [
            ...retained,
            ...canonicalSyncPairs.map((b) => ({
              key: b.key,
              value: b.val,
              source_face: "migration_parity",
              updated_at: now,
            })),
          ];
          const cleanedMerged = cleanAndDeduplicateFacts(merged).clean.slice(-100);
          this.db
            .prepare(
              "INSERT INTO core_self (user_id, core_name, core_values_json, core_memories_json, operator_relationship, updated_at) VALUES (?, 'V.I.S.I.O.N. Mindscape', '[]', ?, 'Trusted partner and unified voice-first assistant', ?) ON CONFLICT(user_id) DO UPDATE SET core_memories_json = excluded.core_memories_json, updated_at = excluded.updated_at"
            )
            .run(pr.user_id, JSON.stringify(cleanedMerged), now);
        }
      }

      const totalCleaned = totalQuarantined + totalDeduplicated;
      if (totalCleaned > 0) {
        this.legacyCleanupStats = {
          quarantined: this.legacyCleanupStats.quarantined + totalQuarantined,
          deduplicated: this.legacyCleanupStats.deduplicated + totalDeduplicated,
          cleaned_count: this.legacyCleanupStats.cleaned_count + totalCleaned,
          quarantined_records: [...this.legacyCleanupStats.quarantined_records, ...allQuarantined].slice(-200),
          last_cleaned_at: now,
        };
        try {
          this.db
            .prepare(
              "INSERT INTO account_audit_log (user_id, category, summary, details_json, created_at) VALUES (?, ?, ?, ?, ?)"
            )
            .run(
              "system_migration",
              "legacy_memory_cleanup",
              `Cleaned ${totalCleaned} legacy record(s) (quarantined=${totalQuarantined}, deduplicated=${totalDeduplicated}).`,
              JSON.stringify({
                quarantined: totalQuarantined,
                deduplicated: totalDeduplicated,
                cleaned_count: totalCleaned,
                sample: allQuarantined.slice(0, 20),
              }),
              now
            );
        } catch {
          // non-fatal audit log
        }
      }
    } catch {
      // non-fatal during schema setup
    }

    return {
      quarantined: totalQuarantined,
      deduplicated: totalDeduplicated,
      cleaned_count: totalQuarantined + totalDeduplicated,
      quarantined_records: allQuarantined,
    };
  }

  attachCloudMirror(mirror: CoreBrainMirrorAdapter | null): void {
    this.cloudMirror = mirror;
  }

  private fireMirror(task: Promise<void> | undefined): void {
    if (this.isHydratingFromCloud || !task) return;
    task.catch(() => {
      // Cloud mirror failures must never interrupt local SQLite WAL operations
    });
  }

  private mirrorUserById(userId: string): void {
    if (this.isHydratingFromCloud || !this.cloudMirror) return;
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, failed_pin_attempts, pin_locked_until_ms, is_locked_permanent, owner_device_id, created_at, updated_at FROM users WHERE user_id = ?"
      )
      .get(userId) as CoreUserRawRow | undefined;
    if (row) this.fireMirror(this.cloudMirror.mirrorUser(row));
  }

  private mirrorLinkCodeByValue(code: string): void {
    if (this.isHydratingFromCloud || !this.cloudMirror?.mirrorLinkCode) return;
    const row = this.db
      .prepare("SELECT code, user_id, expires_at_ms, used, created_at FROM device_link_codes WHERE code = ?")
      .get(code) as CoreDeviceLinkCodeRawRow | undefined;
    if (row) this.fireMirror(this.cloudMirror.mirrorLinkCode(row));
  }

  private mirrorUserProfileById(userId: string): void {
    if (this.isHydratingFromCloud || !this.cloudMirror) return;
    const row = this.db
      .prepare(
        "SELECT user_id, display_name, gender, dob, home_city, phone, email, health_notes, preferences_json, updated_at FROM user_profiles WHERE user_id = ?"
      )
      .get(userId) as CoreUserProfileRawRow | undefined;
    if (row) this.fireMirror(this.cloudMirror.mirrorUserProfile(row));
  }

  private mirrorUserDeviceById(deviceId: string): void {
    if (this.isHydratingFromCloud || !this.cloudMirror) return;
    const row = this.db
      .prepare(
        "SELECT device_id, user_id, device_number, display_label, platform, hardware_signature, ip_ua_hash, recovery_token_hash, capabilities_json, online, unlinked, is_owner_device, last_seen_at, created_at FROM user_devices WHERE device_id = ?"
      )
      .get(deviceId) as CoreUserDeviceRawRow | undefined;
    if (row) this.fireMirror(this.cloudMirror.mirrorUserDevice(row));
  }

  async hydrateFromCloudMirror(
    mirrorOverride?: CoreBrainMirrorAdapter,
    options?: { force?: boolean }
  ): Promise<CoreBrainHydrationResult> {
    const emptyCounts = {
      users: 0,
      user_profiles: 0,
      user_devices: 0,
      conversation_turns: 0,
      myapps_permissions: 0,
      session_states: 0,
    };
    const mirror = mirrorOverride || this.cloudMirror;
    if (!mirror) {
      return { hydrated: false, reason: "no_mirror_attached", counts: emptyCounts };
    }
    const existingUsers = (
      this.db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number }
    ).cnt;
    if (existingUsers > 0 && !options?.force) {
      return { hydrated: false, reason: "sqlite_not_empty", counts: emptyCounts };
    }

    const snapshot = await mirror.hydrateCoreBrainSnapshot();
    if (!snapshot) {
      return { hydrated: false, reason: "cloud_snapshot_unavailable", counts: emptyCounts };
    }

    const counts = { ...emptyCounts };
    this.isHydratingFromCloud = true;
    try {
      const tx = this.db.transaction(() => {
        const insertUser = this.db.prepare(`
          INSERT INTO users (user_id, username, pin_hash, recovery_code_hash, failed_pin_attempts, pin_locked_until_ms, is_locked_permanent, owner_device_id, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            pin_hash = COALESCE(excluded.pin_hash, users.pin_hash),
            recovery_code_hash = COALESCE(excluded.recovery_code_hash, users.recovery_code_hash),
            failed_pin_attempts = excluded.failed_pin_attempts,
            pin_locked_until_ms = excluded.pin_locked_until_ms,
            is_locked_permanent = excluded.is_locked_permanent,
            owner_device_id = COALESCE(excluded.owner_device_id, users.owner_device_id),
            updated_at = excluded.updated_at
        `);
        for (const u of snapshot.users || []) {
          if (!u?.user_id || !u?.username) continue;
          insertUser.run(
            String(u.user_id),
            String(u.username),
            u.pin_hash ?? null,
            u.recovery_code_hash ?? null,
            Number(u.failed_pin_attempts || 0),
            Number(u.pin_locked_until_ms || 0),
            u.is_locked_permanent ? 1 : 0,
            u.owner_device_id ?? null,
            u.created_at || new Date().toISOString(),
            u.updated_at || new Date().toISOString()
          );
          counts.users += 1;
        }

        const insertProfile = this.db.prepare(`
          INSERT INTO user_profiles (user_id, display_name, gender, dob, home_city, phone, email, health_notes, preferences_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            display_name = excluded.display_name,
            gender = excluded.gender,
            dob = excluded.dob,
            home_city = excluded.home_city,
            phone = excluded.phone,
            email = excluded.email,
            health_notes = excluded.health_notes,
            preferences_json = excluded.preferences_json,
            updated_at = excluded.updated_at
        `);
        for (const p of snapshot.user_profiles || []) {
          if (!p?.user_id || !this.getUserById(p.user_id)) continue;
          const rawName = String(p.display_name || "");
          const rawCity = String(p.home_city || "");
          const rawGender = String(p.gender || "");
          const rawPhone = String(p.phone || "");
          const rawEmail = String(p.email || "");
          const nameCheck = rawName ? validateCanonicalFact("operator_name", rawName) : null;
          const cityCheck = rawCity ? validateCanonicalFact("home_city", rawCity) : null;
          const genderCheck = rawGender ? validateCanonicalFact("operator_gender", rawGender) : null;
          const phoneCheck = rawPhone ? validateCanonicalFact("operator_phone", rawPhone) : null;
          const emailCheck = rawEmail ? validateCanonicalFact("operator_email", rawEmail) : null;
          const rawHealthNote = String(p.health_notes || "");
          let safeHealthNote = "";
          if (rawHealthNote) {
            try {
              safeHealthNote = encryptHealthNotesAtRest(rawHealthNote, this.dbPath);
            } catch (err) {
              console.warn(
                `[CoreBrainMemory] Skipped importing health_notes for ${p.user_id} (vault key unconfigured):`,
                err instanceof Error ? err.message : String(err)
              );
              safeHealthNote = rawHealthNote.startsWith("enc:v1:") ? rawHealthNote : "";
            }
          }
          insertProfile.run(
            String(p.user_id),
            nameCheck?.ok ? nameCheck.normalizedValue : "",
            genderCheck?.ok ? genderCheck.normalizedValue : "",
            p.dob ?? null,
            cityCheck?.ok ? cityCheck.normalizedValue : "",
            phoneCheck?.ok ? phoneCheck.normalizedValue : "",
            emailCheck?.ok ? emailCheck.normalizedValue : "",
            safeHealthNote,
            typeof p.preferences_json === "string" ? p.preferences_json : "{}",
            p.updated_at || new Date().toISOString()
          );
          counts.user_profiles += 1;
        }

        const insertDevice = this.db.prepare(`
          INSERT INTO user_devices
            (device_id, user_id, device_number, display_label, platform, hardware_signature, ip_ua_hash, recovery_token_hash, capabilities_json, online, unlinked, is_owner_device, last_seen_at, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(device_id) DO UPDATE SET
            user_id = excluded.user_id,
            device_number = excluded.device_number,
            display_label = excluded.display_label,
            platform = excluded.platform,
            hardware_signature = excluded.hardware_signature,
            ip_ua_hash = excluded.ip_ua_hash,
            recovery_token_hash = excluded.recovery_token_hash,
            capabilities_json = excluded.capabilities_json,
            online = excluded.online,
            unlinked = excluded.unlinked,
            is_owner_device = excluded.is_owner_device,
            last_seen_at = excluded.last_seen_at
        `);
        for (const d of snapshot.user_devices || []) {
          if (!d?.device_id || !d?.user_id || !this.getUserById(d.user_id)) continue;
          insertDevice.run(
            String(d.device_id),
            String(d.user_id),
            Number(d.device_number || 1),
            String(d.display_label || `Device #${d.device_number || 1}`),
            String(d.platform || "web"),
            String(d.hardware_signature || ""),
            String(d.ip_ua_hash || ""),
            String(d.recovery_token_hash || ""),
            typeof d.capabilities_json === "string" ? d.capabilities_json : "{}",
            0, // On cold start, live connections re-establish cleanly
            d.unlinked ? 1 : 0,
            d.unlinked ? 0 : 1, // All active linked devices are Owners
            d.last_seen_at || new Date().toISOString(),
            d.created_at || new Date().toISOString()
          );
          counts.user_devices += 1;
        }

        const insertTurn = this.db.prepare(`
          INSERT INTO conversation_turns
            (id, user_id, session_id, agent_id, selected_ai, active_engine, role, content, hologram_mode, contract_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(id) DO NOTHING
        `);
        for (const t of snapshot.conversation_turns || []) {
          if (!t?.session_id || (t.role !== "user" && t.role !== "assistant")) continue;
          insertTurn.run(
            Number.isFinite(Number(t.id)) ? Number(t.id) : null,
            String(t.user_id || ""),
            String(t.session_id),
            String(t.agent_id || "vision"),
            String(t.selected_ai || "V.I.S.I.O.N."),
            String(t.active_engine || "Core"),
            t.role,
            String(t.content || ""),
            String(t.hologram_mode || "AI_CORE"),
            t.contract_json ?? null,
            t.created_at || new Date().toISOString()
          );
          counts.conversation_turns += 1;
        }

        const insertPerm = this.db.prepare(`
          INSERT INTO myapps_permissions (user_id, app_id, app_name, access_level, scopes_json, updated_at)
          VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, app_id) DO UPDATE SET
            app_name = excluded.app_name,
            access_level = excluded.access_level,
            scopes_json = excluded.scopes_json,
            updated_at = excluded.updated_at
        `);
        for (const perm of snapshot.myapps_permissions || []) {
          if (!perm?.app_id) continue;
          const level =
            perm.access_level === "READ_ONLY" ||
            perm.access_level === "ASK_FIRST" ||
            perm.access_level === "TRUSTED" ||
            perm.access_level === "BLOCKED"
              ? perm.access_level
              : "ASK_FIRST";
          insertPerm.run(
            String(perm.user_id || ""),
            String(perm.app_id),
            String(perm.app_name || perm.app_id),
            level,
            typeof perm.scopes_json === "string" ? perm.scopes_json : "[]",
            perm.updated_at || new Date().toISOString()
          );
          counts.myapps_permissions += 1;
        }

        const insertSession = this.db.prepare(`
          INSERT INTO session_state
            (user_id, session_id, sticky_specialist, pending_action_json, design_scene_state_json, safety_closure_lock, safety_closure_reason, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(user_id, session_id) DO UPDATE SET
            sticky_specialist = excluded.sticky_specialist,
            pending_action_json = excluded.pending_action_json,
            design_scene_state_json = excluded.design_scene_state_json,
            safety_closure_lock = excluded.safety_closure_lock,
            safety_closure_reason = excluded.safety_closure_reason,
            updated_at = excluded.updated_at
        `);
        for (const s of snapshot.session_states || []) {
          if (!s?.user_id || !s?.session_id) continue;
          insertSession.run(
            String(s.user_id),
            String(s.session_id),
            s.sticky_specialist ?? null,
            s.pending_action_json ?? null,
            s.design_scene_state_json ?? null,
            s.safety_closure_lock ? 1 : 0,
            s.safety_closure_reason ?? null,
            s.updated_at || new Date().toISOString()
          );
          counts.session_states += 1;
        }

        const insertLinkCode = this.db.prepare(`
          INSERT INTO device_link_codes (code, user_id, expires_at_ms, used, created_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(code) DO UPDATE SET
            user_id = excluded.user_id,
            expires_at_ms = excluded.expires_at_ms,
            used = excluded.used
        `);
        for (const lc of snapshot.device_link_codes || []) {
          if (!lc?.code || !lc?.user_id || !this.getUserById(lc.user_id)) continue;
          if (lc.used === 1 || Number(lc.expires_at_ms) < Date.now()) continue;
          insertLinkCode.run(
            String(lc.code),
            String(lc.user_id),
            Number(lc.expires_at_ms),
            lc.used ? 1 : 0,
            lc.created_at || new Date().toISOString()
          );
        }

        const insertUserSettings = this.db.prepare(`
          INSERT INTO user_settings (user_id, settings_json, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(user_id) DO UPDATE SET
            settings_json = excluded.settings_json,
            updated_at = excluded.updated_at
        `);
        for (const st of snapshot.user_settings || []) {
          if (!st?.user_id) continue;
          insertUserSettings.run(
            String(st.user_id),
            typeof st.settings_json === "string" ? st.settings_json : "{}",
            st.updated_at || new Date().toISOString()
          );
        }
      });
      tx();
      this.migrateAndCleanLegacyMemories();
    } finally {
      this.isHydratingFromCloud = false;
    }

    return {
      hydrated:
        counts.users > 0 ||
        counts.user_profiles > 0 ||
        counts.user_devices > 0 ||
        counts.conversation_turns > 0 ||
        counts.myapps_permissions > 0 ||
        counts.session_states > 0,
      counts,
    };
  }

  private hashPin(pin: string): string {
    const clean = String(pin || "").trim();
    const salt = crypto.randomBytes(16).toString("hex");
    const derived = crypto.scryptSync(clean, salt, 32).toString("hex");
    return `scrypt:${salt}:${derived}`;
  }

  private verifyPinHash(pin: string, stored: string | null | undefined): boolean {
    if (!stored || !stored.startsWith("scrypt:")) return false;
    const parts = stored.split(":");
    if (parts.length !== 3) return false;
    const [, salt, hexHash] = parts;
    const derived = crypto.scryptSync(String(pin || "").trim(), salt, 32);
    const expected = Buffer.from(hexHash, "hex");
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  }

  private hashToken(token: string): string {
    const clean = String(token || "").trim();
    if (!clean) return "";
    return crypto.createHash("sha256").update(clean).digest("hex");
  }

  private normalizePlatformDisplay(platform: string): string {
    const p = String(platform || "web").trim().toLowerCase();
    if (p.includes("android") || p.includes("phone") || p.includes("mobile")) return "Android";
    if (p.includes("ios") || p.includes("iphone")) return "iPhone";
    if (p.includes("ipad") || p.includes("tablet")) return "Tablet";
    if (p.includes("win")) return "Windows PC";
    if (p.includes("mac") || p.includes("darwin")) return "Mac";
    if (p.includes("linux")) return "Linux PC";
    if (p.includes("watch") || p.includes("wear")) return "Watch";
    return "Web Device";
  }

  static computeExactAge(dob: string | null | undefined, nowDate = new Date()): number | null {
    if (!dob || typeof dob !== "string") return null;
    const trimmed = dob.trim();
    const m = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const day = Number(m[3]);
    if (!Number.isFinite(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
    const birth = new Date(Date.UTC(year, month - 1, day));
    if (
      birth.getUTCFullYear() !== year ||
      birth.getUTCMonth() !== month - 1 ||
      birth.getUTCDate() !== day
    ) {
      return null;
    }
    let age = nowDate.getUTCFullYear() - year;
    const curMonth = nowDate.getUTCMonth() + 1;
    const curDay = nowDate.getUTCDate();
    if (curMonth < month || (curMonth === month && curDay < day)) {
      age -= 1;
    }
    return age >= 0 && age <= 130 ? age : null;
  }

  private mapUserRow(row: {
    user_id: string;
    username: string;
    pin_hash: string | null;
    recovery_code_hash?: string | null;
    is_locked_permanent: number;
    owner_device_id?: string | null;
    created_at: string;
    updated_at: string;
  }): PermanentUserRecord {
    return {
      user_id: row.user_id,
      username: row.username,
      is_locked_permanent: row.is_locked_permanent === 1,
      has_pin: Boolean(row.pin_hash),
      has_recovery_code: Boolean(row.recovery_code_hash),
      owner_device_id: row.owner_device_id ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  getUserById(userId: string): PermanentUserRecord | null {
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, is_locked_permanent, owner_device_id, created_at, updated_at FROM users WHERE user_id = ?"
      )
      .get(String(userId || "").trim()) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          recovery_code_hash: string | null;
          is_locked_permanent: number;
          owner_device_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  getUserByUsername(username: string): PermanentUserRecord | null {
    const clean = String(username || "").trim();
    if (!clean) return null;
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, is_locked_permanent, owner_device_id, created_at, updated_at FROM users WHERE LOWER(username) = LOWER(?)"
      )
      .get(clean) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          recovery_code_hash: string | null;
          is_locked_permanent: number;
          owner_device_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  getPrimaryUser(): PermanentUserRecord | null {
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, is_locked_permanent, owner_device_id, created_at, updated_at FROM users ORDER BY created_at ASC LIMIT 1"
      )
      .get() as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          recovery_code_hash: string | null;
          is_locked_permanent: number;
          owner_device_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  listUsers(): PermanentUserRecord[] {
    const rows = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, is_locked_permanent, owner_device_id, created_at, updated_at FROM users ORDER BY created_at ASC"
      )
      .all() as Array<{
      user_id: string;
      username: string;
      pin_hash: string | null;
      recovery_code_hash: string | null;
      is_locked_permanent: number;
      owner_device_id: string | null;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => this.mapUserRow(r));
  }

  /**
   * Direct SQLite username update attempt exposed strictly for tests proving USERNAME_IMMUTABLE trigger.
   */
  attemptRawUpdateUsername(userId: string, newUsername: string): void {
    this.db.prepare("UPDATE users SET username = ? WHERE user_id = ?").run(newUsername, userId);
  }

  /**
   * Legacy single-account helper retained for backward-compatible unit tests.
   * Rejects duplicate usernames while allowing explicit multi-user fleet registration via registerFleetOwner().
   */
  createOrGetPermanentUser(input: {
    username: string;
    pin?: string;
    display_name?: string;
  }): {
    status: "created" | "existing" | "blocked_duplicate";
    user: PermanentUserRecord;
    message: string;
  } {
    const cleanUsername = String(input.username || "").trim().slice(0, 48);
    if (!cleanUsername) {
      throw new Error("A valid username is required.");
    }
    const existingPrimary = this.getPrimaryUser();
    if (existingPrimary) {
      if (existingPrimary.username.toLowerCase() === cleanUsername.toLowerCase()) {
        if (input.pin && !existingPrimary.has_pin) {
          this.setUserPin(existingPrimary.user_id, input.pin);
          return {
            status: "existing",
            user: this.getUserById(existingPrimary.user_id) || existingPrimary,
            message: `Signed into permanent account '${existingPrimary.username}'.`,
          };
        }
        return {
          status: "existing",
          user: existingPrimary,
          message: `Signed into permanent account '${existingPrimary.username}'.`,
        };
      }
      return {
        status: "blocked_duplicate",
        user: existingPrimary,
        message: `Single permanent account '${existingPrimary.username}' already exists. Sign in or link this device using '${existingPrimary.username}' + PIN or a 6-digit Link Code instead of creating '${cleanUsername}'.`,
      };
    }

    const now = new Date().toISOString();
    const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const pinHash =
      input.pin && String(input.pin).trim().length >= 4
        ? this.hashPin(String(input.pin).trim())
        : null;

    this.db
      .prepare(`
        INSERT INTO users (user_id, username, pin_hash, is_locked_permanent, owner_device_id, created_at, updated_at)
        VALUES (?, ?, ?, 1, NULL, ?, ?)
      `)
      .run(userId, cleanUsername, pinHash, now, now);

    // Explicitly NO hardcoded Otuoke/Yenagoa home_city default in user_profiles!
    this.db
      .prepare(`
        INSERT INTO user_profiles (user_id, display_name, gender, dob, home_city, health_notes, preferences_json, updated_at)
        VALUES (?, ?, '', NULL, '', '', '{}', ?)
      `)
      .run(userId, (input.display_name || cleanUsername).slice(0, 64), now);

    this.mirrorUserById(userId);
    this.mirrorUserProfileById(userId);

    const created = this.getUserById(userId)!;
    return {
      status: "created",
      user: created,
      message: `Permanent account '${created.username}' created and locked.`,
    };
  }

  /**
   * Multi-User, One Account Per Person, One Fleet = One Name:
   * - If THIS device is already actively linked (unlinked = 0) -> returns 'device_already_linked' (409 DEVICE_ALREADY_LINKED)
   * - If username already exists (UNIQUE COLLATE NOCASE) -> returns 'username_taken' (409 USERNAME_TAKEN)
   * - Otherwise creates a new permanent user fleet with a 12-word Recovery Code (hashed with scrypt, returned once).
   * - All linked devices in the fleet are full Owners.
   */
  registerFleetOwner(input: {
    username: string;
    pin?: string;
    display_name?: string;
    deviceId?: string;
    platform?: string;
    hardwareSignature?: string;
    ipUaHash?: string;
    recoveryToken?: string;
    capabilities?: Record<string, unknown>;
  }):
    | {
        status: "created";
        user: PermanentUserRecord;
        device: UserDeviceRecord;
        recoveryToken: string;
        recoveryCode: string;
        message: string;
      }
    | {
        status: "device_already_linked";
        code: "DEVICE_ALREADY_LINKED";
        user: PermanentUserRecord;
        device: UserDeviceRecord;
        message: string;
      }
    | {
        status: "username_taken";
        code: "USERNAME_TAKEN";
        user: PermanentUserRecord;
        message: string;
      } {
    const cleanUsername = String(input.username || "").trim().slice(0, 48);
    if (!cleanUsername) {
      throw new Error("A valid username is required.");
    }

    const activeLink = this.findActiveDeviceByStrongSignals({
      recoveryToken: input.recoveryToken,
      hardwareSignature: input.hardwareSignature,
      deviceId: input.deviceId,
    });
    if (activeLink) {
      return {
        status: "device_already_linked",
        code: "DEVICE_ALREADY_LINKED",
        user: activeLink.user,
        device: activeLink.device,
        message: `This device is already permanently linked to '${activeLink.user.username}'. Unlink this device with PIN confirmation before creating or switching to another account.`,
      };
    }

    const existingUser = this.getUserByUsername(cleanUsername);
    if (existingUser) {
      return {
        status: "username_taken",
        code: "USERNAME_TAKEN",
        user: existingUser,
        message: `Username '${existingUser.username}' is already taken. Use Link To My Existing Account with a 6-digit Link Code from any linked device.`,
      };
    }

    const now = new Date().toISOString();
    const userId = `usr_${crypto.randomBytes(8).toString("hex")}`;
    const pinHash =
      input.pin && String(input.pin).trim().length >= 4
        ? this.hashPin(String(input.pin).trim())
        : null;
    const recoveryCode = generateRecoveryCode12();
    const recoveryCodeHash = this.hashPin(normalizeRecoveryCode(recoveryCode));

    this.db
      .prepare(`
        INSERT INTO users (user_id, username, pin_hash, recovery_code_hash, failed_pin_attempts, pin_locked_until_ms, is_locked_permanent, owner_device_id, created_at, updated_at)
        VALUES (?, ?, ?, ?, 0, 0, 1, NULL, ?, ?)
      `)
      .run(userId, cleanUsername, pinHash, recoveryCodeHash, now, now);

    this.db
      .prepare(`
        INSERT INTO user_profiles (user_id, display_name, gender, dob, home_city, health_notes, preferences_json, updated_at)
        VALUES (?, ?, '', NULL, '', '', '{}', ?)
      `)
      .run(userId, (input.display_name || cleanUsername).slice(0, 64), now);

    const linked = this.linkOrRecoverDevice({
      userId,
      deviceId: input.deviceId,
      platform: input.platform || "web",
      hardwareSignature: input.hardwareSignature,
      ipUaHash: input.ipUaHash,
      recoveryToken: input.recoveryToken,
      capabilities: input.capabilities,
      online: true,
      markAsOwner: true,
    });

    this.db
      .prepare("UPDATE users SET owner_device_id = ?, updated_at = ? WHERE user_id = ?")
      .run(linked.device.device_id, now, userId);

    this.mirrorUserById(userId);
    this.mirrorUserProfileById(userId);
    this.mirrorUserDeviceById(linked.device.device_id);

    const created = this.getUserById(userId)!;
    return {
      status: "created",
      user: created,
      device: { ...linked.device, is_owner_device: true },
      recoveryToken: linked.recoveryToken,
      recoveryCode,
      message: `Fleet '${created.username}' created. Save your 12-word Recovery Code somewhere safe — it resets your PIN if forgotten.`,
    };
  }

  setUserPin(userId: string, pin: string): boolean {
    const cleanPin = String(pin || "").trim();
    if (cleanPin.length < 4 || cleanPin.length > 24) {
      throw new Error("PIN must be between 4 and 24 characters.");
    }
    const cleanId = String(userId || "").trim();
    const now = new Date().toISOString();
    const info = this.db
      .prepare("UPDATE users SET pin_hash = ?, failed_pin_attempts = 0, pin_locked_until_ms = 0, updated_at = ? WHERE user_id = ?")
      .run(this.hashPin(cleanPin), now, cleanId);
    if (info.changes > 0) this.mirrorUserById(cleanId);
    return info.changes > 0;
  }

  private recordFailedAuthAttempt(userId: string, currentAttempts: number): { locked: boolean; retryAfterSeconds: number } {
    const next = currentAttempts + 1;
    const nowMs = Date.now();
    if (next >= MAX_FAILED_PIN_ATTEMPTS) {
      const lockUntil = nowMs + PIN_LOCKOUT_MS;
      this.db
        .prepare("UPDATE users SET failed_pin_attempts = ?, pin_locked_until_ms = ?, updated_at = ? WHERE user_id = ?")
        .run(next, lockUntil, new Date(nowMs).toISOString(), userId);
      this.mirrorUserById(userId);
      return { locked: true, retryAfterSeconds: Math.ceil(PIN_LOCKOUT_MS / 1000) };
    }
    this.db
      .prepare("UPDATE users SET failed_pin_attempts = ?, updated_at = ? WHERE user_id = ?")
      .run(next, new Date(nowMs).toISOString(), userId);
    this.mirrorUserById(userId);
    return { locked: false, retryAfterSeconds: 0 };
  }

  private clearFailedAuthAttempts(userId: string): void {
    this.db
      .prepare("UPDATE users SET failed_pin_attempts = 0, pin_locked_until_ms = 0 WHERE user_id = ?")
      .run(userId);
    this.mirrorUserById(userId);
  }

  verifyUserPinDetailed(userIdOrUsername: string, pin: string): {
    ok: boolean;
    locked: boolean;
    retry_after_seconds: number;
    user: PermanentUserRecord | null;
  } {
    const clean = String(userIdOrUsername || "").trim();
    if (!clean) return { ok: false, locked: false, retry_after_seconds: 0, user: null };
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, failed_pin_attempts, pin_locked_until_ms, is_locked_permanent, owner_device_id, created_at, updated_at FROM users WHERE user_id = ? OR LOWER(username) = LOWER(?)"
      )
      .get(clean, clean) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          recovery_code_hash: string | null;
          failed_pin_attempts: number;
          pin_locked_until_ms: number;
          is_locked_permanent: number;
          owner_device_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return { ok: false, locked: false, retry_after_seconds: 0, user: null };
    const nowMs = Date.now();
    if (Number(row.pin_locked_until_ms || 0) > nowMs) {
      return {
        ok: false,
        locked: true,
        retry_after_seconds: Math.max(1, Math.ceil((Number(row.pin_locked_until_ms) - nowMs) / 1000)),
        user: this.mapUserRow(row),
      };
    }
    if (!row.pin_hash || !pin || !this.verifyPinHash(pin, row.pin_hash)) {
      const fail = this.recordFailedAuthAttempt(row.user_id, Number(row.failed_pin_attempts || 0));
      return {
        ok: false,
        locked: fail.locked,
        retry_after_seconds: fail.retryAfterSeconds,
        user: this.mapUserRow(row),
      };
    }
    if (Number(row.failed_pin_attempts || 0) > 0 || Number(row.pin_locked_until_ms || 0) > 0) {
      this.clearFailedAuthAttempts(row.user_id);
    }
    return { ok: true, locked: false, retry_after_seconds: 0, user: this.mapUserRow(row) };
  }

  verifyUserPin(userIdOrUsername: string, pin: string): PermanentUserRecord | null {
    const res = this.verifyUserPinDetailed(userIdOrUsername, pin);
    return res.ok ? res.user : null;
  }

  /**
   * Resets a user's PIN using their 12-word Recovery Code.
   * Auto-rotates the recovery code after every successful reset so a leaked code cannot be reused.
   */
  resetPinWithRecoveryCode(input: {
    username: string;
    recoveryCode: string;
    newPin: string;
  }): {
    ok: boolean;
    code?: "USER_NOT_FOUND" | "NO_RECOVERY_CODE" | "INVALID_RECOVERY_CODE" | "INVALID_NEW_PIN" | "PIN_LOCKED_OUT";
    retry_after_seconds?: number;
    user?: PermanentUserRecord;
    newRecoveryCode?: string;
    message: string;
  } {
    const cleanUsername = String(input.username || "").trim();
    const cleanNewPin = String(input.newPin || "").trim();
    const normalizedInput = normalizeRecoveryCode(input.recoveryCode);
    if (cleanNewPin.length < 4 || cleanNewPin.length > 24) {
      return {
        ok: false,
        code: "INVALID_NEW_PIN",
        message: "New PIN must be between 4 and 24 characters.",
      };
    }
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, recovery_code_hash, failed_pin_attempts, pin_locked_until_ms, is_locked_permanent, owner_device_id, created_at, updated_at FROM users WHERE LOWER(username) = LOWER(?)"
      )
      .get(cleanUsername) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          recovery_code_hash: string | null;
          failed_pin_attempts: number;
          pin_locked_until_ms: number;
          is_locked_permanent: number;
          owner_device_id: string | null;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) {
      return { ok: false, code: "USER_NOT_FOUND", message: "No fleet found for that username." };
    }
    const nowMs = Date.now();
    if (Number(row.pin_locked_until_ms || 0) > nowMs) {
      const retry = Math.max(1, Math.ceil((Number(row.pin_locked_until_ms) - nowMs) / 1000));
      return {
        ok: false,
        code: "PIN_LOCKED_OUT",
        retry_after_seconds: retry,
        message: `Too many failed attempts. Try again in ${retry}s.`,
      };
    }
    if (!row.recovery_code_hash) {
      return {
        ok: false,
        code: "NO_RECOVERY_CODE",
        message: "No 12-word Recovery Code is configured for this account yet.",
      };
    }
    if (!normalizedInput || !this.verifyPinHash(normalizedInput, row.recovery_code_hash)) {
      const fail = this.recordFailedAuthAttempt(row.user_id, Number(row.failed_pin_attempts || 0));
      return {
        ok: false,
        code: fail.locked ? "PIN_LOCKED_OUT" : "INVALID_RECOVERY_CODE",
        ...(fail.locked ? { retry_after_seconds: fail.retryAfterSeconds } : {}),
        message: fail.locked
          ? `Too many failed attempts. Try again in ${fail.retryAfterSeconds}s.`
          : "Invalid 12-word Recovery Code.",
      };
    }
    const nextRecoveryCode = generateRecoveryCode12();
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE users SET pin_hash = ?, recovery_code_hash = ?, failed_pin_attempts = 0, pin_locked_until_ms = 0, updated_at = ? WHERE user_id = ?"
      )
      .run(this.hashPin(cleanNewPin), this.hashPin(normalizeRecoveryCode(nextRecoveryCode)), now, row.user_id);
    this.mirrorUserById(row.user_id);
    const updatedUser = this.getUserById(row.user_id)!;
    return {
      ok: true,
      user: updatedUser,
      newRecoveryCode: nextRecoveryCode,
      message: `PIN reset for '${updatedUser.username}'. Save your NEW 12-word Recovery Code — the old code is now invalidated.`,
    };
  }

  /**
   * Generates a fresh 12-word Recovery Code for an authenticated user (PIN-confirmed when has_pin).
   */
  regenerateRecoveryCode(userId: string, currentPin?: string): {
    ok: boolean;
    code?: "USER_NOT_FOUND" | "INVALID_PIN" | "PIN_LOCKED_OUT";
    retry_after_seconds?: number;
    recoveryCode?: string;
    message: string;
  } {
    const user = this.getUserById(userId);
    if (!user) return { ok: false, code: "USER_NOT_FOUND", message: "Account not found." };
    if (user.has_pin) {
      const check = this.verifyUserPinDetailed(user.user_id, String(currentPin || ""));
      if (!check.ok) {
        return {
          ok: false,
          code: check.locked ? "PIN_LOCKED_OUT" : "INVALID_PIN",
          ...(check.locked ? { retry_after_seconds: check.retry_after_seconds } : {}),
          message: check.locked
            ? `Too many failed attempts. Try again in ${check.retry_after_seconds}s.`
            : "Valid current PIN is required to regenerate your 12-word Recovery Code.",
        };
      }
    }
    const nextRecoveryCode = generateRecoveryCode12();
    const now = new Date().toISOString();
    this.db
      .prepare("UPDATE users SET recovery_code_hash = ?, updated_at = ? WHERE user_id = ?")
      .run(this.hashPin(normalizeRecoveryCode(nextRecoveryCode)), now, user.user_id);
    this.mirrorUserById(user.user_id);
    return {
      ok: true,
      recoveryCode: nextRecoveryCode,
      message: "New 12-word Recovery Code generated. Save it safely — your previous code no longer works.",
    };
  }

  deleteUser(userId: string): { deleted: boolean; blocked: boolean; message: string } {
    const existing = this.getUserById(userId);
    if (!existing) {
      return { deleted: false, blocked: false, message: "User not found." };
    }
    if (existing.is_locked_permanent) {
      return {
        deleted: false,
        blocked: true,
        message: `Account '${existing.username}' is permanently locked and cannot be deleted.`,
      };
    }
    try {
      const info = this.db.prepare("DELETE FROM users WHERE user_id = ?").run(existing.user_id);
      return {
        deleted: info.changes > 0,
        blocked: false,
        message: info.changes > 0 ? "Account deleted." : "Account not deleted.",
      };
    } catch (err) {
      return {
        deleted: false,
        blocked: true,
        message: err instanceof Error ? err.message : "PERMANENT_ACCOUNT_DELETE_BLOCKED",
      };
    }
  }

  /**
   * Direct SQLite deletion attempt exposed strictly for verification tests proving the trigger blocks DELETE.
   */
  attemptRawDeleteUser(userId: string): void {
    this.db.prepare("DELETE FROM users WHERE user_id = ?").run(userId);
  }

  generateDeviceLinkCode(
    userId: string,
    ttlMs = 10 * 60 * 1000
  ): {
    code: string;
    user_id: string;
    expires_at: string;
    expires_at_ms: number;
  } {
    const user = this.getUserById(userId);
    if (!user) throw new Error("User not found for link code generation.");
    // All linked devices are full Owners — no OWNER_DEVICE_ONLY restriction.
    const nowMs = Date.now();
    this.db.prepare("DELETE FROM device_link_codes WHERE expires_at_ms < ? OR used = 1").run(nowMs);
    if (this.cloudMirror?.deleteExpiredLinkCodes) {
      this.fireMirror(this.cloudMirror.deleteExpiredLinkCodes(nowMs));
    }
    let code = "";
    for (let i = 0; i < 8; i++) {
      const candidate = String(crypto.randomInt(100000, 1000000));
      const exists = this.db.prepare("SELECT code FROM device_link_codes WHERE code = ?").get(candidate);
      if (!exists) {
        code = candidate;
        break;
      }
    }
    if (!code) code = String(crypto.randomInt(100000, 999999));
    const expiresAtMs = nowMs + Math.max(60_000, ttlMs);
    const createdAt = new Date(nowMs).toISOString();
    this.db
      .prepare(
        "INSERT OR REPLACE INTO device_link_codes (code, user_id, expires_at_ms, used, created_at) VALUES (?, ?, ?, 0, ?)"
      )
      .run(code, user.user_id, expiresAtMs, createdAt);
    this.mirrorLinkCodeByValue(code);
    return {
      code,
      user_id: user.user_id,
      expires_at: new Date(expiresAtMs).toISOString(),
      expires_at_ms: expiresAtMs,
    };
  }

  redeemDeviceLinkCode(code: string): PermanentUserRecord | null {
    const clean = String(code || "").replace(/\D+/g, "").slice(0, 6);
    if (clean.length !== 6) return null;
    const nowMs = Date.now();
    const txn = this.db.transaction(() => {
      const info = this.db
        .prepare("UPDATE device_link_codes SET used = 1 WHERE code = ? AND used = 0 AND expires_at_ms >= ?")
        .run(clean, nowMs);
      if (info.changes !== 1) return null;
      const row = this.db
        .prepare("SELECT user_id FROM device_link_codes WHERE code = ?")
        .get(clean) as { user_id: string } | undefined;
      return row?.user_id || null;
    });
    const matchedUserId = txn();
    if (!matchedUserId) return null;
    this.mirrorLinkCodeByValue(clean);
    if (this.cloudMirror?.consumeLinkCode) {
      this.fireMirror(this.cloudMirror.consumeLinkCode(clean).then(() => undefined));
    }
    return this.getUserById(matchedUserId);
  }

  /**
   * Restart-safe atomic link-code redemption: checks SQLite atomically first,
   * and falls back to MongoDB's atomic findOneAndUpdate when local SQLite doesn't have the code yet.
   */
  async redeemDeviceLinkCodeAsync(code: string): Promise<PermanentUserRecord | null> {
    const local = this.redeemDeviceLinkCode(code);
    if (local) return local;
    const clean = String(code || "").replace(/\D+/g, "").slice(0, 6);
    if (clean.length !== 6 || !this.cloudMirror?.consumeLinkCode) return null;
    const consumed = await this.cloudMirror.consumeLinkCode(clean);
    if (!consumed || !consumed.user_id) return null;
    this.db
      .prepare(
        "INSERT OR REPLACE INTO device_link_codes (code, user_id, expires_at_ms, used, created_at) VALUES (?, ?, ?, 1, ?)"
      )
      .run(clean, consumed.user_id, Number(consumed.expires_at_ms), consumed.created_at || new Date().toISOString());
    return this.getUserById(consumed.user_id);
  }

  private mapUserDeviceRow(row: {
    device_id: string;
    user_id: string;
    device_number: number;
    display_label: string;
    platform: string;
    hardware_signature: string;
    ip_ua_hash: string;
    capabilities_json: string;
    online: number;
    unlinked?: number;
    is_owner_device?: number;
    last_seen_at: string;
    created_at: string;
  }): UserDeviceRecord {
    let caps: Record<string, unknown> = {};
    try {
      caps = JSON.parse(row.capabilities_json || "{}");
    } catch {
      caps = {};
    }
    return {
      device_id: row.device_id,
      user_id: row.user_id,
      device_number: row.device_number,
      display_label: row.display_label,
      platform: row.platform,
      hardware_signature: row.hardware_signature,
      ip_ua_hash: row.ip_ua_hash,
      capabilities: caps,
      online: row.online === 1,
      unlinked: row.unlinked === 1,
      is_owner_device: row.is_owner_device === 1,
      last_seen_at: row.last_seen_at,
      created_at: row.created_at,
    };
  }

  listUserDevices(userId: string, includeUnlinked = false): UserDeviceRecord[] {
    const sql = includeUnlinked
      ? `SELECT device_id, user_id, device_number, display_label, platform,
                hardware_signature, ip_ua_hash, capabilities_json, online, unlinked, is_owner_device, last_seen_at, created_at
         FROM user_devices
         WHERE user_id = ?
         ORDER BY device_number ASC`
      : `SELECT device_id, user_id, device_number, display_label, platform,
                hardware_signature, ip_ua_hash, capabilities_json, online, unlinked, is_owner_device, last_seen_at, created_at
         FROM user_devices
         WHERE user_id = ? AND unlinked = 0
         ORDER BY device_number ASC`;
    const rows = this.db.prepare(sql).all(String(userId || "").trim()) as Array<{
      device_id: string;
      user_id: string;
      device_number: number;
      display_label: string;
      platform: string;
      hardware_signature: string;
      ip_ua_hash: string;
      capabilities_json: string;
      online: number;
      unlinked: number;
      is_owner_device: number;
      last_seen_at: string;
      created_at: string;
    }>;
    return rows.map((r) => this.mapUserDeviceRow(r));
  }

  /**
   * Strong-signal lookup for enforcing 1 device = 1 active user (ignores IP/UA collisions across separate people on same Wi-Fi).
   */
  findActiveDeviceByStrongSignals(input: {
    recoveryToken?: string;
    hardwareSignature?: string;
    deviceId?: string;
  }): { user: PermanentUserRecord; device: UserDeviceRecord; matchedBy: string } | null {
    const tokHash = input.recoveryToken ? this.hashToken(input.recoveryToken) : "";
    const sig = String(input.hardwareSignature || "").trim();
    const devId = String(input.deviceId || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "_")
      .slice(0, 64);

    const tryQuery = (sql: string, param: string, matchedBy: string) => {
      if (!param) return null;
      const row = this.db.prepare(sql).get(param) as
        | {
            device_id: string;
            user_id: string;
            device_number: number;
            display_label: string;
            platform: string;
            hardware_signature: string;
            ip_ua_hash: string;
            capabilities_json: string;
            online: number;
            unlinked: number;
            is_owner_device: number;
            last_seen_at: string;
            created_at: string;
          }
        | undefined;
      if (!row) return null;
      const user = this.getUserById(row.user_id);
      if (!user) return null;
      return { user, device: this.mapUserDeviceRow(row), matchedBy };
    };

    return (
      tryQuery(
        `SELECT * FROM user_devices WHERE unlinked = 0 AND recovery_token_hash = ? AND recovery_token_hash != '' ORDER BY last_seen_at DESC LIMIT 1`,
        tokHash,
        "recovery_token"
      ) ||
      tryQuery(
        `SELECT * FROM user_devices WHERE unlinked = 0 AND hardware_signature = ? AND hardware_signature != '' ORDER BY last_seen_at DESC LIMIT 1`,
        sig,
        "hardware_signature"
      ) ||
      tryQuery(
        `SELECT * FROM user_devices WHERE unlinked = 0 AND device_id = ? AND device_id != '' LIMIT 1`,
        devId,
        "device_id"
      ) ||
      null
    );
  }

  /**
   * Attempts automatic account & device recovery using recovery token cookie, hardware_signature, or IP/UA hash.
   * Ignores unlinked devices so unlinked hardware can switch cleanly.
   */
  recoverAccountBySignals(input: {
    recoveryToken?: string;
    hardwareSignature?: string;
    ipUaHash?: string;
  }): { user: PermanentUserRecord; device: UserDeviceRecord; matchedBy: string } | null {
    const tokHash = input.recoveryToken ? this.hashToken(input.recoveryToken) : "";
    const sig = String(input.hardwareSignature || "").trim();
    const ipua = String(input.ipUaHash || "").trim();

    const tryQuery = (sql: string, param: string, matchedBy: string) => {
      if (!param) return null;
      const row = this.db.prepare(sql).get(param) as
        | {
            device_id: string;
            user_id: string;
            device_number: number;
            display_label: string;
            platform: string;
            hardware_signature: string;
            ip_ua_hash: string;
            capabilities_json: string;
            online: number;
            unlinked: number;
            is_owner_device: number;
            last_seen_at: string;
            created_at: string;
          }
        | undefined;
      if (!row) return null;
      const user = this.getUserById(row.user_id);
      if (!user) return null;
      this.db
        .prepare("UPDATE user_devices SET online = 1, last_seen_at = ? WHERE device_id = ?")
        .run(new Date().toISOString(), row.device_id);
      this.mirrorUserDeviceById(row.device_id);
      return { user, device: { ...this.mapUserDeviceRow(row), online: true }, matchedBy };
    };

    return (
      tryQuery(
        `SELECT * FROM user_devices WHERE unlinked = 0 AND recovery_token_hash = ? AND recovery_token_hash != '' ORDER BY last_seen_at DESC LIMIT 1`,
        tokHash,
        "recovery_token"
      ) ||
      tryQuery(
        `SELECT * FROM user_devices WHERE unlinked = 0 AND hardware_signature = ? AND hardware_signature != '' ORDER BY last_seen_at DESC LIMIT 1`,
        sig,
        "hardware_signature"
      ) ||
      (!sig
        ? tryQuery(
            `SELECT * FROM user_devices WHERE unlinked = 0 AND ip_ua_hash = ? AND ip_ua_hash != '' ORDER BY last_seen_at DESC LIMIT 1`,
            ipua,
            "ip_ua_hash"
          )
        : null) ||
      null
    );
  }

  /**
   * Issues an expiring, single-use device recovery token.
   * Only the SHA-256 hash is persisted in SQLite.
   */
  issueOneTimeRecoveryToken(
    userId: string,
    options?: { ttlMs?: number; deviceLabel?: string; nowMs?: number }
  ): { token: string; expiresAtMs: number; ttlMs: number } {
    const cleanId = String(userId || "").trim();
    if (!cleanId || !this.getUserById(cleanId)) {
      throw new Error("Cannot issue recovery token: user not found.");
    }
    const nowMs = options?.nowMs ?? Date.now();
    const ttlMs = Math.max(1000, Math.min(options?.ttlMs ?? 15 * 60 * 1000, 24 * 60 * 60 * 1000));
    const expiresAtMs = nowMs + ttlMs;
    const token = `rc_${crypto.randomBytes(24).toString("hex")}`;
    const tokenHash = this.hashToken(token);
    const createdAt = new Date(nowMs).toISOString();
    const deviceLabel = String(options?.deviceLabel || "").trim().slice(0, 64);

    this.db.prepare("DELETE FROM one_time_recovery_tokens WHERE expires_at_ms < ? AND used = 1").run(nowMs);
    this.db
      .prepare(
        "INSERT INTO one_time_recovery_tokens (token_hash, user_id, device_label, expires_at_ms, used, used_at, created_at) VALUES (?, ?, ?, ?, 0, NULL, ?)"
      )
      .run(tokenHash, cleanId, deviceLabel, expiresAtMs, createdAt);

    return { token, expiresAtMs, ttlMs };
  }

  /**
   * Atomically consumes a single-use recovery token (rejects expired or already-used tokens)
   * and records an audit alert notifying existing devices on the account.
   */
  consumeOneTimeRecoveryToken(
    token: string,
    options?: { nowMs?: number; consumingDeviceLabel?: string }
  ): {
    ok: boolean;
    userId?: string;
    reason?: "invalid" | "expired" | "already_used";
    notifiedDeviceIds?: string[];
  } {
    const cleanToken = String(token || "").trim();
    if (!cleanToken) return { ok: false, reason: "invalid" };
    const tokenHash = this.hashToken(cleanToken);
    const nowMs = options?.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();

    const row = this.db
      .prepare("SELECT token_hash, user_id, device_label, expires_at_ms, used FROM one_time_recovery_tokens WHERE token_hash = ?")
      .get(tokenHash) as
      | { token_hash: string; user_id: string; device_label: string; expires_at_ms: number; used: number }
      | undefined;
    if (!row) return { ok: false, reason: "invalid" };
    if (row.used === 1) return { ok: false, reason: "already_used" };
    if (row.expires_at_ms < nowMs) return { ok: false, reason: "expired" };

    const update = this.db
      .prepare(
        "UPDATE one_time_recovery_tokens SET used = 1, used_at = ? WHERE token_hash = ? AND used = 0 AND expires_at_ms >= ?"
      )
      .run(nowIso, tokenHash, nowMs);
    if (update.changes !== 1) return { ok: false, reason: "already_used" };

    const existingDevices = this.listUserDevices(row.user_id).filter((d) => !d.unlinked);
    const notifiedDeviceIds = existingDevices.map((d) => d.device_id);
    this.recordAccountAudit({
      userId: row.user_id,
      category: "recovery_token_used",
      summary: "One-time recovery token redeemed — existing devices notified.",
      details: {
        device_label: String(options?.consumingDeviceLabel || row.device_label || "new_device").slice(0, 64),
        notified_device_count: notifiedDeviceIds.length,
        notified_device_ids: notifiedDeviceIds,
      },
    });
    return { ok: true, userId: row.user_id, notifiedDeviceIds };
  }

  /**
   * Unlinks a single device from its current account (PIN confirmed when the user has a PIN).
   * Preserves the user account and all memories/data completely untouched.
   */
  unlinkDevice(input: {
    userId: string;
    deviceId: string;
    pin?: string;
  }): {
    unlinked: boolean;
    code?: string;
    device?: UserDeviceRecord;
    message: string;
  } {
    const user = this.getUserById(input.userId);
    if (!user) {
      return { unlinked: false, code: "USER_NOT_FOUND", message: "Account not found." };
    }
    if (user.has_pin) {
      const check = this.verifyUserPinDetailed(user.user_id, String(input.pin || ""));
      if (!check.ok) {
        return {
          unlinked: false,
          code: check.locked ? "PIN_LOCKED_OUT" : "INVALID_PIN",
          message: check.locked
            ? `Too many failed PIN attempts. Try again in ${check.retry_after_seconds}s.`
            : "Valid PIN confirmation is required to unlink this device.",
        };
      }
    }
    const cleanDev = String(input.deviceId || "").trim();
    const row = this.db
      .prepare("SELECT * FROM user_devices WHERE device_id = ? AND user_id = ? AND unlinked = 0")
      .get(cleanDev, user.user_id) as
      | {
          device_id: string;
          user_id: string;
          device_number: number;
          display_label: string;
          platform: string;
          hardware_signature: string;
          ip_ua_hash: string;
          capabilities_json: string;
          online: number;
          unlinked: number;
          is_owner_device: number;
          last_seen_at: string;
          created_at: string;
        }
      | undefined;
    if (!row) {
      return {
        unlinked: false,
        code: "DEVICE_NOT_FOUND",
        message: "Active linked device not found under this account.",
      };
    }

    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE user_devices SET unlinked = 1, online = 0, recovery_token_hash = '', last_seen_at = ? WHERE device_id = ? AND user_id = ?"
      )
      .run(now, row.device_id, user.user_id);

    this.mirrorUserDeviceById(row.device_id);
    return {
      unlinked: true,
      device: {
        ...this.mapUserDeviceRow(row),
        unlinked: true,
        online: false,
        last_seen_at: now,
      },
      message: `${row.display_label} unlinked from '${user.username}'. Account data remains permanently intact.`,
    };
  }

  /**
   * Registers or deduplicates a device under the target account with clean labels:
   * 'Device #1 (Android)', 'Device #2 (Android)', 'Device #3 (Windows PC)', etc.
   * Enforces 1 device = 1 active user at a time (rejects linking hardware already linked to a different user).
   */
  linkOrRecoverDevice(input: {
    userId: string;
    deviceId?: string;
    platform?: string;
    hardwareSignature?: string;
    ipUaHash?: string;
    recoveryToken?: string;
    capabilities?: Record<string, unknown>;
    online?: boolean;
    markAsOwner?: boolean;
  }): { device: UserDeviceRecord; recoveryToken: string; deduplicated: boolean } {
    const user = this.getUserById(input.userId);
    if (!user) throw new Error("Cannot link device: user not found.");

    const now = new Date().toISOString();
    const rawPlatform = String(input.platform || "web").trim().toLowerCase();
    const displayPlatform = this.normalizePlatformDisplay(rawPlatform);
    const sig = String(input.hardwareSignature || "").trim().slice(0, 128);
    const ipua = String(input.ipUaHash || "").trim().slice(0, 128);
    const requestedId = String(input.deviceId || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_.-]+/g, "_")
      .slice(0, 64);
    const existingTokHash = input.recoveryToken ? this.hashToken(input.recoveryToken) : "";

    // Enforce 1 device = 1 user at a time
    const conflict = this.findActiveDeviceByStrongSignals({
      recoveryToken: input.recoveryToken,
      hardwareSignature: sig,
      deviceId: requestedId,
    });
    if (conflict && conflict.user.user_id !== user.user_id) {
      const err = new Error(
        `This device is already linked to '${conflict.user.username}'. Unlink this device with PIN confirmation before linking it to '${user.username}'.`
      ) as Error & { code?: string };
      err.code = "DEVICE_ALREADY_LINKED";
      throw err;
    }

    let existingRow:
      | {
          device_id: string;
          user_id: string;
          device_number: number;
          display_label: string;
          platform: string;
          hardware_signature: string;
          ip_ua_hash: string;
          recovery_token_hash: string;
          capabilities_json: string;
          online: number;
          unlinked: number;
          is_owner_device: number;
          last_seen_at: string;
          created_at: string;
        }
      | undefined;

    if (existingTokHash) {
      existingRow = this.db
        .prepare("SELECT * FROM user_devices WHERE user_id = ? AND recovery_token_hash = ? LIMIT 1")
        .get(user.user_id, existingTokHash) as typeof existingRow;
    }
    if (!existingRow && sig) {
      existingRow = this.db
        .prepare("SELECT * FROM user_devices WHERE user_id = ? AND hardware_signature = ? LIMIT 1")
        .get(user.user_id, sig) as typeof existingRow;
    }
    if (!existingRow && requestedId) {
      existingRow = this.db
        .prepare("SELECT * FROM user_devices WHERE user_id = ? AND device_id = ? LIMIT 1")
        .get(user.user_id, requestedId) as typeof existingRow;
    }
    if (!existingRow && ipua && !sig) {
      existingRow = this.db
        .prepare("SELECT * FROM user_devices WHERE user_id = ? AND ip_ua_hash = ? LIMIT 1")
        .get(user.user_id, ipua) as typeof existingRow;
    }

    const recoveryToken =
      input.recoveryToken && input.recoveryToken.trim().length >= 16
        ? input.recoveryToken.trim()
        : crypto.randomBytes(24).toString("hex");
    const newTokHash = this.hashToken(recoveryToken);

    if (existingRow) {
      let prevCaps: Record<string, unknown> = {};
      try {
        prevCaps = JSON.parse(existingRow.capabilities_json || "{}");
      } catch {
        prevCaps = {};
      }
      const mergedCaps = {
        ...prevCaps,
        ...(input.capabilities || {}),
      };
      const updatedLabel = `Device #${existingRow.device_number} (${this.normalizePlatformDisplay(
        rawPlatform || existingRow.platform
      )})`;
      const ownerFlag = 1;
      this.db
        .prepare(`
          UPDATE user_devices
          SET display_label = ?, platform = ?,
              hardware_signature = COALESCE(NULLIF(?, ''), hardware_signature),
              ip_ua_hash = COALESCE(NULLIF(?, ''), ip_ua_hash),
              recovery_token_hash = ?,
              capabilities_json = ?,
              online = ?,
              unlinked = 0,
              is_owner_device = ?,
              last_seen_at = ?
          WHERE device_id = ?
        `)
        .run(
          updatedLabel,
          rawPlatform || existingRow.platform,
          sig,
          ipua,
          newTokHash,
          JSON.stringify(mergedCaps),
          input.online === false ? 0 : 1,
          ownerFlag,
          now,
          existingRow.device_id
        );
      const refreshed = this.db
        .prepare("SELECT * FROM user_devices WHERE device_id = ?")
        .get(existingRow.device_id) as NonNullable<typeof existingRow>;
      this.mirrorUserDeviceById(existingRow.device_id);
      return {
        device: this.mapUserDeviceRow(refreshed),
        recoveryToken,
        deduplicated: true,
      };
    }

    const maxNumRow = this.db
      .prepare("SELECT COALESCE(MAX(device_number), 0) AS max_num FROM user_devices WHERE user_id = ?")
      .get(user.user_id) as { max_num: number };
    const nextNum = (maxNumRow?.max_num || 0) + 1;
    const deviceId = requestedId || `dev_${user.user_id.slice(4, 10)}_${nextNum}_${crypto.randomBytes(3).toString("hex")}`;
    const displayLabel = `Device #${nextNum} (${displayPlatform})`;
    const capsJson = JSON.stringify(input.capabilities || {});
    const isOwner = 1;

    this.db
      .prepare(`
        INSERT INTO user_devices
          (device_id, user_id, device_number, display_label, platform, hardware_signature, ip_ua_hash, recovery_token_hash, capabilities_json, online, unlinked, is_owner_device, last_seen_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
      `)
      .run(
        deviceId,
        user.user_id,
        nextNum,
        displayLabel,
        rawPlatform || "web",
        sig,
        ipua,
        newTokHash,
        capsJson,
        input.online === false ? 0 : 1,
        isOwner,
        now,
        now
      );

    const inserted = this.db
      .prepare("SELECT * FROM user_devices WHERE device_id = ?")
      .get(deviceId) as NonNullable<typeof existingRow>;
    this.mirrorUserDeviceById(deviceId);
    return {
      device: this.mapUserDeviceRow(inserted),
      recoveryToken,
      deduplicated: false,
    };
  }

  getUserProfile(userId: string): UserProfileRecord | null {
    const cleanId = String(userId || "").trim();
    if (!cleanId) return null;
    const row = this.db
      .prepare("SELECT * FROM user_profiles WHERE user_id = ?")
      .get(cleanId) as
      | {
          user_id: string;
          display_name: string;
          gender: string;
          dob: string | null;
          home_city: string;
          phone?: string;
          email?: string;
          health_notes: string;
          preferences_json: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    let prefs: Record<string, unknown> = {};
    try {
      prefs = JSON.parse(row.preferences_json || "{}");
    } catch {
      prefs = {};
    }
    let resolvedHealthNotes = "";
    let healthNotesWarning: string | undefined;
    const rawHealth = String(row.health_notes || "");
    if (rawHealth) {
      if (!rawHealth.startsWith("enc:v1:")) {
        // Legacy plaintext migration: return plaintext, then immediately encrypt and persist in DB.
        resolvedHealthNotes = rawHealth;
        try {
          const migratedCipher = encryptHealthNotesAtRest(rawHealth, this.dbPath);
          this.db
            .prepare("UPDATE user_profiles SET health_notes = ? WHERE user_id = ?")
            .run(migratedCipher, row.user_id);
        } catch (err) {
          console.error(
            `[CoreBrainMemory] Failed to migrate legacy plaintext health_notes for ${row.user_id}:`,
            err instanceof Error ? err.message : String(err)
          );
        }
      } else {
        try {
          resolvedHealthNotes = decryptHealthNotesAtRest(rawHealth, this.dbPath);
          this.healthNotesWarnings.delete(row.user_id);
        } catch (err) {
          const msg =
            err instanceof Error ? err.message : "health_notes decryption failed (key mismatch)";
          healthNotesWarning = msg;
          this.healthNotesWarnings.set(row.user_id, msg);
          console.error(`[CoreBrainMemory] ${msg} (user_id=${row.user_id})`);
          try {
            this.recordAccountAudit({
              userId: row.user_id,
              category: "health_notes_key_mismatch",
              summary: "Failed to decrypt health_notes; ciphertext preserved in SQLite.",
              details: { error_code: "HEALTH_NOTES_DECRYPTION_FAILED" },
            });
          } catch {
            // Non-fatal audit write
          }
          resolvedHealthNotes = HEALTH_NOTES_DECRYPT_ERROR_PLACEHOLDER;
        }
      }
    }
    const rawDisplayName = String(row.display_name || "");
    const rawGender = String(row.gender || "");
    const rawHomeCity = String(row.home_city || "");
    const rawPhone = String(row.phone || (typeof prefs.phone === "string" ? prefs.phone : "") || "");
    const rawEmail = String(row.email || (typeof prefs.email === "string" ? prefs.email : "") || "");
    const isPollutedScalar = (v: string): boolean =>
      Boolean(v) && (isInstructionOrSelfCheckText(v) || isVoiceCorrectionDirective(v));
    const nameGate = rawDisplayName && !isPollutedScalar(rawDisplayName)
      ? validateCanonicalFact("operator_name", rawDisplayName)
      : null;
    const genderGate = rawGender && !isPollutedScalar(rawGender)
      ? validateCanonicalFact("operator_gender", rawGender)
      : null;
    const cityGate = rawHomeCity && !isPollutedScalar(rawHomeCity)
      ? validateCanonicalFact("home_city", rawHomeCity)
      : null;
    const phoneGate = rawPhone && !isPollutedScalar(rawPhone)
      ? validateCanonicalFact("operator_phone", rawPhone)
      : null;
    const emailGate = rawEmail && !isPollutedScalar(rawEmail)
      ? validateCanonicalFact("operator_email", rawEmail)
      : null;
    const cleanDisplayName = nameGate?.ok ? nameGate.normalizedValue : "";
    const cleanGender = genderGate?.ok ? genderGate.normalizedValue : "";
    const cleanHomeCity = cityGate?.ok ? cityGate.normalizedValue : "";
    const cleanPhone = phoneGate?.ok ? phoneGate.normalizedValue : "";
    const cleanEmail = emailGate?.ok ? emailGate.normalizedValue : "";
    let prefsDirty = false;
    for (const [pk, pv] of Object.entries(prefs)) {
      if (typeof pv === "string" && (isInstructionOrSelfCheckText(pk) || isPollutedScalar(pv))) {
        delete prefs[pk];
        prefsDirty = true;
      }
    }
    if (
      cleanDisplayName !== rawDisplayName ||
      cleanGender !== rawGender ||
      cleanHomeCity !== rawHomeCity ||
      cleanPhone !== String(row.phone || "") ||
      cleanEmail !== String(row.email || "") ||
      prefsDirty
    ) {
      try {
        this.db
          .prepare(
            "UPDATE user_profiles SET display_name = ?, gender = ?, home_city = ?, phone = ?, email = ?, preferences_json = ? WHERE user_id = ?"
          )
          .run(
            cleanDisplayName,
            cleanGender,
            cleanHomeCity,
            cleanPhone,
            cleanEmail,
            JSON.stringify(prefs),
            row.user_id
          );
      } catch {
        // ignore read-time scrub write errors
      }
    }
    return {
      user_id: row.user_id,
      display_name: cleanDisplayName,
      gender: cleanGender,
      dob: row.dob,
      age: CoreBrainMemory.computeExactAge(row.dob),
      home_city: cleanHomeCity,
      phone: cleanPhone,
      email: cleanEmail,
      health_notes: resolvedHealthNotes,
      ...(healthNotesWarning ? { health_notes_error: healthNotesWarning } : {}),
      preferences: prefs,
      updated_at: row.updated_at,
    };
  }

  updateUserProfile(
    userId: string,
    patch: {
      display_name?: string;
      gender?: string;
      dob?: string | null;
      home_city?: string;
      phone?: string;
      email?: string;
      health_notes?: string;
      preferences?: Record<string, unknown>;
    }
  ): UserProfileRecord {
    const cleanId = String(userId || "").trim();
    if (!cleanId || !this.getUserById(cleanId)) {
      throw new Error("Cannot update profile: user not found.");
    }
    const existing = this.getUserProfile(cleanId);
    const now = new Date().toISOString();
    const candidateName =
      patch.display_name !== undefined
        ? String(patch.display_name).trim().slice(0, 64)
        : undefined;
    const isGenderWord =
      candidateName !== undefined &&
      /^(?:male|female|man|woman|boy|girl|non[- ]?binary|other|unspecified)$/i.test(candidateName);
    const nameValid =
      candidateName !== undefined && !isGenderWord && candidateName.length > 0
        ? validateCanonicalFact("operator_name", candidateName)
        : null;
    const displayName =
      candidateName === undefined
        ? existing?.display_name || ""
        : candidateName === ""
          ? ""
          : nameValid?.ok
            ? nameValid.normalizedValue
            : existing?.display_name || "";
    const candidateGender =
      patch.gender !== undefined ? String(patch.gender).trim().slice(0, 32) : undefined;
    const genderValid =
      candidateGender !== undefined && candidateGender.length > 0
        ? validateCanonicalFact("operator_gender", candidateGender)
        : null;
    const gender =
      candidateGender === undefined
        ? existing?.gender || ""
        : candidateGender === ""
          ? ""
          : genderValid?.ok
            ? genderValid.normalizedValue
            : existing?.gender || "";
    const dob =
      patch.dob !== undefined
        ? patch.dob && /^\d{4}-\d{2}-\d{2}$/.test(String(patch.dob).trim())
          ? String(patch.dob).trim()
          : null
        : existing?.dob || null;
    const candidateCity =
      patch.home_city !== undefined ? String(patch.home_city).trim().slice(0, 80) : undefined;
    const cityValid =
      candidateCity !== undefined && candidateCity.length > 0
        ? validateCanonicalFact("home_city", candidateCity)
        : null;
    const homeCity =
      candidateCity === undefined
        ? existing?.home_city || ""
        : candidateCity === ""
          ? ""
          : cityValid?.ok
            ? cityValid.normalizedValue
            : existing?.home_city || "";
    const candidatePhone =
      patch.phone !== undefined ? String(patch.phone).trim().slice(0, 40) : undefined;
    const phoneValid =
      candidatePhone !== undefined && candidatePhone.length > 0
        ? validateCanonicalFact("operator_phone", candidatePhone)
        : null;
    const phone =
      candidatePhone === undefined
        ? existing?.phone || ""
        : candidatePhone === ""
          ? ""
          : phoneValid?.ok
            ? phoneValid.normalizedValue
            : existing?.phone || "";
    const candidateEmail =
      patch.email !== undefined ? String(patch.email).trim().slice(0, 160) : undefined;
    const emailValid =
      candidateEmail !== undefined && candidateEmail.length > 0
        ? validateCanonicalFact("operator_email", candidateEmail)
        : null;
    const email =
      candidateEmail === undefined
        ? existing?.email || ""
        : candidateEmail === ""
          ? ""
          : emailValid?.ok
            ? emailValid.normalizedValue
            : existing?.email || "";
    const rawExistingRow = this.db
      .prepare("SELECT health_notes FROM user_profiles WHERE user_id = ?")
      .get(cleanId) as { health_notes: string } | undefined;
    const storedHealthNotes =
      patch.health_notes !== undefined
        ? encryptHealthNotesAtRest(String(patch.health_notes).trim().slice(0, 800), this.dbPath)
        : rawExistingRow?.health_notes || "";
    const preferences = {
      ...(existing?.preferences || {}),
      ...(patch.preferences && typeof patch.preferences === "object" ? patch.preferences : {}),
    };

    this.db
      .prepare(`
        INSERT INTO user_profiles (user_id, display_name, gender, dob, home_city, phone, email, health_notes, preferences_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          display_name = excluded.display_name,
          gender = excluded.gender,
          dob = excluded.dob,
          home_city = excluded.home_city,
          phone = excluded.phone,
          email = excluded.email,
          health_notes = excluded.health_notes,
          preferences_json = excluded.preferences_json,
          updated_at = excluded.updated_at
      `)
      .run(
        cleanId,
        displayName,
        gender,
        dob,
        homeCity,
        phone,
        email,
        storedHealthNotes,
        JSON.stringify(preferences),
        now
      );

    this.mirrorUserProfileById(cleanId);
    this.recordAccountAudit({
      userId: cleanId,
      category: "profile_update",
      summary: `Profile updated (${[
        patch.display_name !== undefined ? "name" : "",
        patch.gender !== undefined ? "gender" : "",
        patch.dob !== undefined ? "dob" : "",
        patch.home_city !== undefined ? "city" : "",
        patch.phone !== undefined ? "phone" : "",
        patch.email !== undefined ? "email" : "",
        patch.health_notes !== undefined ? "health_notes" : "",
        patch.preferences !== undefined ? "preferences" : "",
      ]
        .filter(Boolean)
        .join(", ") || "fields"})`,
      details: {
        updated_fields: Object.keys(patch || {}),
      },
    });
    return this.getUserProfile(cleanId)!;
  }

  getAppSettings(userId = ""): AppStatePromptContext & { last_saved?: string } {
    const uid = String(userId || "").trim().slice(0, 80) || "owner_default";
    const row = this.db
      .prepare("SELECT settings_json, updated_at FROM user_settings WHERE user_id = ?")
      .get(uid) as { settings_json: string; updated_at: string } | undefined;
    if (!row) {
      return {
        mode: "guided",
        theme: "synthezoid",
        projectionStyle: "STANDARD_3D",
        tier: "plainspoken",
        voiceIn: true,
        voiceOut: true,
        voiceLang: "en-US",
        voiceSpeed: 1,
        duplex: false,
        wakeStandby: true,
        earpodsMode: true,
        handTrack: false,
        handGestures: ["open_palm", "pinch_zoom", "rotate_wrist", "fist_lock"],
        sfx: true,
        whiteVision: false,
        largeText: false,
        performanceMode: false,
        activeBranch: "vision",
      };
    }
    try {
      const parsed = JSON.parse(row.settings_json || "{}") as AppStatePromptContext;
      return {
        ...parsed,
        last_saved: parsed.lastSavedAt || row.updated_at,
        lastSavedAt: parsed.lastSavedAt || row.updated_at,
      };
    } catch {
      return { last_saved: row.updated_at, lastSavedAt: row.updated_at };
    }
  }

  saveAppSettings(
    userId: string,
    patch: Partial<AppStatePromptContext>
  ): { settings: AppStatePromptContext; last_saved: string } {
    const uid = String(userId || "").trim().slice(0, 80) || "owner_default";
    const current = this.getAppSettings(uid);
    const now = new Date().toISOString();
    const merged: AppStatePromptContext = {
      ...current,
      ...(patch || {}),
      handGestures: Array.isArray(patch?.handGestures)
        ? patch.handGestures.slice(0, 12).map((g) => String(g).slice(0, 40))
        : current.handGestures || ["open_palm", "pinch_zoom", "rotate_wrist", "fist_lock"],
      lastSavedAt: now,
    };
    delete (merged as { last_saved?: string }).last_saved;
    const settingsJson = JSON.stringify(merged);
    this.db
      .prepare(`
        INSERT INTO user_settings (user_id, settings_json, updated_at)
        VALUES (?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          settings_json = excluded.settings_json,
          updated_at = excluded.updated_at
      `)
      .run(uid, settingsJson, now);
    this.fireMirror(
      this.cloudMirror?.mirrorUserSettings?.({
        user_id: uid,
        settings_json: settingsJson,
        updated_at: now,
      })
    );
    return { settings: merged, last_saved: now };
  }

  recordAccountAudit(input: {
    userId: string;
    category: string;
    summary: string;
    details?: Record<string, unknown>;
  }): void {
    const uid = String(input.userId || "").trim().slice(0, 80);
    if (!uid) return;
    const now = new Date().toISOString();
    const cleanSummary = String(input.summary || "").slice(0, 240);
    const cleanCategory = String(input.category || "event").slice(0, 64);
    const detailsJson = JSON.stringify(input.details || {});
    this.db
      .prepare(
        "INSERT INTO account_audit_log (user_id, category, summary, details_json, created_at) VALUES (?, ?, ?, ?, ?)"
      )
      .run(uid, cleanCategory, cleanSummary, detailsJson, now);
    // Keep audit log bounded to latest 250 entries per user
    this.db
      .prepare(
        "DELETE FROM account_audit_log WHERE user_id = ? AND id NOT IN (SELECT id FROM account_audit_log WHERE user_id = ? ORDER BY id DESC LIMIT 250)"
      )
      .run(uid, uid);
  }

  listAccountAudit(
    userId: string,
    limit = 40
  ): Array<{
    id: number;
    category: string;
    summary: string;
    details: Record<string, unknown>;
    created_at: string;
  }> {
    const uid = String(userId || "").trim().slice(0, 80);
    if (!uid) return [];
    const safeLimit = Math.max(1, Math.min(100, Number(limit) || 40));
    const rows = this.db
      .prepare(
        "SELECT id, category, summary, details_json, created_at FROM account_audit_log WHERE user_id = ? ORDER BY id DESC LIMIT ?"
      )
      .all(uid, safeLimit) as Array<{
      id: number;
      category: string;
      summary: string;
      details_json: string;
      created_at: string;
    }>;
    return rows.map((r) => {
      let details: Record<string, unknown> = {};
      try {
        details = JSON.parse(r.details_json || "{}");
      } catch {
        details = {};
      }
      return {
        id: r.id,
        category: r.category,
        summary: r.summary,
        details,
        created_at: r.created_at,
      };
    });
  }

  exportUserBundle(userId: string): Record<string, unknown> | null {
    const uid = String(userId || "").trim();
    const user = this.getUserById(uid);
    if (!user) return null;
    const profile = this.getUserProfile(uid);
    const devices = this.listUserDevices(uid, true);
    const appSettings = this.getAppSettings(uid);
    const myApps = this.listMyAppPermissions(uid);
    const turns = this.db
      .prepare(
        "SELECT id, session_id, agent_id, selected_ai, active_engine, role, content, hologram_mode, created_at FROM conversation_turns WHERE user_id = ? ORDER BY id ASC LIMIT 500"
      )
      .all(uid);
    const cadAssemblies = this.listCadAssemblies(50, uid);
    const hardware = this.listHardwareStates(uid);
    const audit = this.listAccountAudit(uid, 60);
    this.recordAccountAudit({
      userId: uid,
      category: "data_export",
      summary: "User exported full personal data archive",
    });
    return {
      exported_at: new Date().toISOString(),
      user: {
        user_id: user.user_id,
        username: user.username,
        created_at: user.created_at,
        updated_at: user.updated_at,
      },
      profile,
      app_settings: appSettings,
      devices,
      myapps_permissions: myApps,
      conversation_turns: turns,
      cad_assemblies: cadAssemblies,
      hardware_states: hardware,
      audit_log: audit,
    };
  }

  wipeUserPersonalData(userId: string): {
    wiped: boolean;
    cleared_tables: string[];
  } {
    const uid = String(userId || "").trim();
    if (!uid || !this.getUserById(uid)) {
      return { wiped: false, cleared_tables: [] };
    }
    const now = new Date().toISOString();
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE user_profiles SET display_name = '', gender = '', dob = NULL, home_city = '', phone = '', email = '', health_notes = '', preferences_json = '{}', updated_at = ? WHERE user_id = ?"
        )
        .run(now, uid);
      this.db
        .prepare(
          "UPDATE core_self SET core_memories_json = '[]', updated_at = ? WHERE user_id = ?"
        )
        .run(now, uid);
      this.db.prepare("DELETE FROM conversation_turns WHERE user_id = ?").run(uid);
      this.db.prepare("DELETE FROM spatial_coordinates WHERE user_id = ?").run(uid);
      this.db.prepare("DELETE FROM cad_assemblies WHERE user_id = ?").run(uid);
      this.db.prepare("DELETE FROM hardware_states WHERE user_id = ?").run(uid);
      this.db.prepare("DELETE FROM myapps_permissions WHERE user_id = ?").run(uid);
      this.db.prepare("DELETE FROM session_state WHERE user_id = ?").run(uid);
      this.db.prepare("DELETE FROM user_settings WHERE user_id = ?").run(uid);
    });
    tx();
    this.mirrorUserProfileById(uid);
    this.recordAccountAudit({
      userId: uid,
      category: "data_wipe",
      summary: "All personal profile fields, core memories, chat history, CAD, and app settings wiped by user request",
    });
    return {
      wiped: true,
      cleared_tables: [
        "user_profiles",
        "core_self",
        "conversation_turns",
        "spatial_coordinates",
        "cad_assemblies",
        "hardware_states",
        "myapps_permissions",
        "session_state",
        "user_settings",
      ],
    };
  }

  getProfilePromptInjection(userId: string): string {
    const profile = this.getUserProfile(userId);
    if (!profile) return "";
    const bits: string[] = [];
    if (profile.display_name) bits.push(`Name: ${profile.display_name}`);
    if (profile.gender) bits.push(`Gender: ${profile.gender}`);
    if (profile.dob) {
      bits.push(`DOB: ${profile.dob}${profile.age !== null ? ` (Age: ${profile.age})` : ""}`);
    }
    if (profile.home_city) bits.push(`Home City: ${profile.home_city}`);
    if (profile.health_notes) bits.push(`Health Notes: ${profile.health_notes}`);
    return bits.length > 0 ? `Authenticated User Profile: ${bits.join(" | ")}` : "";
  }

  getSessionState(userId: string, sessionId = "default"): SessionStateRecord {
    const uid = String(userId || "primary").trim().slice(0, 80) || "primary";
    const sid = String(sessionId || "default").trim().slice(0, 80) || "default";
    const row = this.db
      .prepare("SELECT * FROM session_state WHERE user_id = ? AND session_id = ?")
      .get(uid, sid) as
      | {
          user_id: string;
          session_id: string;
          sticky_specialist: string | null;
          pending_action_json: string | null;
          design_scene_state_json: string | null;
          safety_closure_lock: number;
          safety_closure_reason: string | null;
          face_switch_log_json?: string | null;
          updated_at: string;
        }
      | undefined;

    if (!row) {
      return {
        user_id: uid,
        session_id: sid,
        sticky_specialist: null,
        pending_action: null,
        design_scene_state: null,
        safety_closure_lock: false,
        safety_closure_reason: null,
        face_switch_log: [],
        updated_at: new Date().toISOString(),
      };
    }

    let pendingAction: PendingActionState | null = null;
    let designSceneState: DesignSceneState | null = null;
    let faceSwitchLog: FaceSwitchLogEntry[] = [];
    try {
      pendingAction = row.pending_action_json ? JSON.parse(row.pending_action_json) : null;
    } catch {
      pendingAction = null;
    }
    try {
      designSceneState = row.design_scene_state_json ? JSON.parse(row.design_scene_state_json) : null;
    } catch {
      designSceneState = null;
    }
    try {
      faceSwitchLog = row.face_switch_log_json ? JSON.parse(row.face_switch_log_json) : [];
      if (!Array.isArray(faceSwitchLog)) faceSwitchLog = [];
    } catch {
      faceSwitchLog = [];
    }
    return {
      user_id: row.user_id,
      session_id: row.session_id,
      sticky_specialist: row.sticky_specialist,
      pending_action: pendingAction,
      design_scene_state: designSceneState,
      safety_closure_lock: row.safety_closure_lock === 1,
      safety_closure_reason: row.safety_closure_reason,
      face_switch_log: faceSwitchLog,
      updated_at: row.updated_at,
    };
  }

  private upsertSessionState(state: SessionStateRecord): SessionStateRecord {
    const now = new Date().toISOString();
    const switchLog = Array.isArray(state.face_switch_log) ? state.face_switch_log.slice(-50) : [];
    this.db
      .prepare(`
        INSERT INTO session_state
          (user_id, session_id, sticky_specialist, pending_action_json, design_scene_state_json, safety_closure_lock, safety_closure_reason, face_switch_log_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, session_id) DO UPDATE SET
          sticky_specialist = excluded.sticky_specialist,
          pending_action_json = excluded.pending_action_json,
          design_scene_state_json = excluded.design_scene_state_json,
          safety_closure_lock = excluded.safety_closure_lock,
          safety_closure_reason = excluded.safety_closure_reason,
          face_switch_log_json = excluded.face_switch_log_json,
          updated_at = excluded.updated_at
      `)
      .run(
        state.user_id,
        state.session_id,
        state.sticky_specialist,
        state.pending_action ? JSON.stringify(state.pending_action) : null,
        state.design_scene_state ? JSON.stringify(state.design_scene_state) : null,
        state.safety_closure_lock ? 1 : 0,
        state.safety_closure_reason,
        JSON.stringify(switchLog),
        now
      );
    const rawSessionRow: CoreSessionStateRawRow = {
      user_id: state.user_id,
      session_id: state.session_id,
      sticky_specialist: state.sticky_specialist,
      pending_action_json: state.pending_action ? JSON.stringify(state.pending_action) : null,
      design_scene_state_json: state.design_scene_state ? JSON.stringify(state.design_scene_state) : null,
      safety_closure_lock: state.safety_closure_lock ? 1 : 0,
      safety_closure_reason: state.safety_closure_reason,
      updated_at: now,
    };
    this.fireMirror(this.cloudMirror?.mirrorSessionState(rawSessionRow));
    return { ...state, face_switch_log: switchLog, updated_at: now };
  }

  logFaceSwitch(
    userId: string,
    sessionId: string,
    entry: Omit<FaceSwitchLogEntry, "timestamp"> & { timestamp?: string }
  ): SessionStateRecord {
    const cur = this.getSessionState(userId, sessionId);
    const log = Array.isArray(cur.face_switch_log) ? [...cur.face_switch_log] : [];
    log.push({
      from: String(entry.from || "vision"),
      to: String(entry.to || "vision"),
      reason: String(entry.reason || "intent_change"),
      timestamp: entry.timestamp || new Date().toISOString(),
    });
    return this.upsertSessionState({ ...cur, sticky_specialist: entry.to, face_switch_log: log.slice(-50) });
  }

  getCoreSelf(userId = "primary"): CoreSelfIdentity {
    const uid = String(userId || "primary").trim().slice(0, 80) || "primary";
    const row = this.db
      .prepare("SELECT * FROM core_self WHERE user_id = ?")
      .get(uid) as
      | {
          user_id: string;
          core_name: string;
          core_values_json: string;
          core_memories_json: string;
          operator_relationship: string;
          updated_at: string;
        }
      | undefined;

    const defaultValues = [
      "Truthfulness and calibrated uncertainty",
      "Operator sovereignty and safety under the 12-category legal policy",
      "One unified brain and memory across all 24 faces",
      "Calm, practical human-sounding voice-first help",
    ];
    if (!row) {
      return {
        user_id: uid,
        core_name: "V.I.S.I.O.N. Mindscape",
        core_values: defaultValues,
        core_memories: [],
        operator_relationship: "Trusted partner and unified voice-first assistant",
        updated_at: new Date().toISOString(),
      };
    }
    let values = defaultValues;
    let memories: CoreMemoryItem[] = [];
    try {
      const parsed = JSON.parse(row.core_values_json);
      if (Array.isArray(parsed) && parsed.length > 0) values = parsed;
    } catch {
      values = defaultValues;
    }
    try {
      const parsed = JSON.parse(row.core_memories_json);
      if (Array.isArray(parsed)) {
        const gated = gateProfileMemoriesReadTime(parsed);
        const scalarProjectExtras = parsed.filter(
          (m) =>
            m &&
            typeof m.key === "string" &&
            m.key.toLowerCase().startsWith("project_") &&
            !CoreBrainMemory.isDisallowedCoreRegistryKey(m.key) &&
            validateCanonicalFact(m.key, m.value).ok
        );
        memories = [...gated.profile, ...gated.customFacts, ...scalarProjectExtras];
      }
    } catch {
      memories = [];
    }
    return {
      user_id: row.user_id,
      core_name: row.core_name || "V.I.S.I.O.N. Mindscape",
      core_values: values,
      core_memories: memories,
      operator_relationship: row.operator_relationship,
      updated_at: row.updated_at,
    };
  }

  updateCoreSelf(
    userId: string,
    patch: Partial<Pick<CoreSelfIdentity, "core_values" | "core_memories" | "operator_relationship">>
  ): CoreSelfIdentity {
    const cur = this.getCoreSelf(userId);
    const now = new Date().toISOString();
    const rawMemories = patch.core_memories ?? cur.core_memories;
    const gatedMemories = gateProfileMemoriesReadTime(rawMemories);
    const scalarProjectExtras = rawMemories.filter(
      (m) =>
        m &&
        typeof m.key === "string" &&
        m.key.toLowerCase().startsWith("project_") &&
        !CoreBrainMemory.isDisallowedCoreRegistryKey(m.key) &&
        validateCanonicalFact(m.key, m.value).ok
    );
    const cleanMemories = [...gatedMemories.profile, ...gatedMemories.customFacts, ...scalarProjectExtras];
    const next: CoreSelfIdentity = {
      user_id: cur.user_id,
      core_name: "V.I.S.I.O.N. Mindscape",
      core_values: patch.core_values ?? cur.core_values,
      core_memories: cleanMemories,
      operator_relationship: patch.operator_relationship ?? cur.operator_relationship,
      updated_at: now,
    };
    this.db
      .prepare(`
        INSERT INTO core_self (user_id, core_name, core_values_json, core_memories_json, operator_relationship, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          core_name = excluded.core_name,
          core_values_json = excluded.core_values_json,
          core_memories_json = excluded.core_memories_json,
          operator_relationship = excluded.operator_relationship,
          updated_at = excluded.updated_at
      `)
      .run(
        next.user_id,
        next.core_name,
        JSON.stringify(next.core_values),
        JSON.stringify(next.core_memories.slice(-100)),
        next.operator_relationship,
        now
      );
    return next;
  }

  private static isDisallowedCoreRegistryKey(rawKey: string): boolean {
    const k = String(rawKey || "").trim().toLowerCase();
    return (
      k.startsWith("barf_") ||
      k.startsWith("vision_") ||
      k.startsWith("voice_correction_") ||
      k.startsWith("device_") ||
      k.startsWith("session_") ||
      k.startsWith("hardware_") ||
      k.startsWith("telemetry_") ||
      k.startsWith("debug_") ||
      k.startsWith("trace_") ||
      k.startsWith("audit_") ||
      k.startsWith("system_") ||
      k.startsWith("prompt_") ||
      k.startsWith("tool_") ||
      k.startsWith("internal_") ||
      k.startsWith("secret_") ||
      k.startsWith("token_") ||
      k === "recent_projects" ||
      k === "relationship_turns" ||
      k === "last_session_topic" ||
      k === "agent_name"
    );
  }

  recordCoreMemory(
    userId: string,
    item: { key: string; value: string; source_face: string; epistemic_tag?: CoreMemoryItem["epistemic_tag"] }
  ): CoreMemoryItem {
    const rawKey = String(item.key || "");
    const rawVal = String(item.value ?? "");
    if (CoreBrainMemory.isDisallowedCoreRegistryKey(rawKey)) {
      throw new Error("Rejected operational/registry key from core profile memory.");
    }
    if (
      isInstructionOrSelfCheckText(rawKey) ||
      isInstructionOrSelfCheckText(rawVal) ||
      isVoiceCorrectionDirective(rawVal)
    ) {
      throw new Error("Rejected instruction, prompt fragment, or voice correction from core profile memory.");
    }
    const validated = isRegistryOrOperationalKey(rawKey)
      ? validateCanonicalFact(rawKey, rawVal)
      : validateProfileScalar(rawKey, item.value, { allowCustomFactKey: true });
    if (!validated.ok) {
      throw new Error(`Rejected invalid core memory fact (${validated.reason || "invalid_canonical_fact"}).`);
    }
    const cur = this.getCoreSelf(userId);
    const canonKey = canonicalizeFactKey(validated.normalizedKey);
    const source_face = String(item.source_face || "V.I.S.I.O.N.").trim().slice(0, 60);
    const rec: CoreMemoryItem = {
      key: canonKey,
      value: validated.normalizedValue,
      source_face,
      epistemic_tag: item.epistemic_tag || "memory",
      updated_at: new Date().toISOString(),
    };
    const filtered = cur.core_memories.filter(
      (m) =>
        m &&
        !CoreBrainMemory.isDisallowedCoreRegistryKey(m.key) &&
        canonicalizeFactKey(m.key) !== canonKey &&
        validateCanonicalFact(m.key, m.value).ok
    );
    filtered.push(rec);
    this.updateCoreSelf(userId, { core_memories: filtered.slice(-100) });
    return rec;
  }

  deleteCoreMemory(userId: string, key: string): boolean {
    const cur = this.getCoreSelf(userId);
    const targetCanon = canonicalizeFactKey(key);
    const next = cur.core_memories.filter(
      (m) => m && canonicalizeFactKey(m.key) !== targetCanon && m.key.toLowerCase() !== key.trim().toLowerCase()
    );
    if (next.length === cur.core_memories.length) return false;
    this.updateCoreSelf(userId, { core_memories: next });
    return true;
  }

  clearCoreMemories(userId: string): number {
    const cur = this.getCoreSelf(userId);
    const count = cur.core_memories.length;
    if (count === 0) return 0;
    this.updateCoreSelf(userId, { core_memories: [] });
    return count;
  }

  purgeAllPollutedData(): { profiles_scrubbed: number; memories_removed: number } {
    let profilesScrubbed = 0;
    let memoriesRemoved = 0;
    const isPollutedVal = (v: unknown): boolean =>
      typeof v === "string" &&
      Boolean(v.trim()) &&
      (isInstructionOrSelfCheckText(v) || isVoiceCorrectionDirective(v));
    try {
      const profileRows = this.db
        .prepare("SELECT user_id, display_name, gender, home_city, phone, email, preferences_json FROM user_profiles")
        .all() as Array<{
        user_id: string;
        display_name: string;
        gender: string;
        home_city: string;
        phone?: string;
        email?: string;
        preferences_json: string;
      }>;
      for (const row of profileRows) {
        let prefs: Record<string, unknown> = {};
        try {
          prefs = JSON.parse(row.preferences_json || "{}");
        } catch {
          prefs = {};
        }
        const rawDisplayName = String(row.display_name || "");
        const rawGender = String(row.gender || "");
        const rawHomeCity = String(row.home_city || "");
        const rawPhone = String(row.phone || "");
        const rawEmail = String(row.email || "");
        const cleanDisplayName =
          rawDisplayName && !isPollutedVal(rawDisplayName) && validateCanonicalFact("operator_name", rawDisplayName).ok
            ? validateCanonicalFact("operator_name", rawDisplayName).normalizedValue
            : "";
        const cleanGender =
          rawGender && !isPollutedVal(rawGender) && validateCanonicalFact("operator_gender", rawGender).ok
            ? validateCanonicalFact("operator_gender", rawGender).normalizedValue
            : "";
        const cleanHomeCity =
          rawHomeCity && !isPollutedVal(rawHomeCity) && validateCanonicalFact("home_city", rawHomeCity).ok
            ? validateCanonicalFact("home_city", rawHomeCity).normalizedValue
            : "";
        const cleanPhone =
          rawPhone && !isPollutedVal(rawPhone) && validateCanonicalFact("operator_phone", rawPhone).ok
            ? validateCanonicalFact("operator_phone", rawPhone).normalizedValue
            : "";
        const cleanEmail =
          rawEmail && !isPollutedVal(rawEmail) && validateCanonicalFact("operator_email", rawEmail).ok
            ? validateCanonicalFact("operator_email", rawEmail).normalizedValue
            : "";
        let prefsDirty = false;
        for (const [pk, pv] of Object.entries(prefs)) {
          if (isInstructionOrSelfCheckText(pk) || isPollutedVal(pv)) {
            delete prefs[pk];
            prefsDirty = true;
          }
        }
        if (
          cleanDisplayName !== rawDisplayName ||
          cleanGender !== rawGender ||
          cleanHomeCity !== rawHomeCity ||
          cleanPhone !== rawPhone ||
          cleanEmail !== rawEmail ||
          prefsDirty
        ) {
          this.db
            .prepare(
              "UPDATE user_profiles SET display_name = ?, gender = ?, home_city = ?, phone = ?, email = ?, preferences_json = ? WHERE user_id = ?"
            )
            .run(
              cleanDisplayName,
              cleanGender,
              cleanHomeCity,
              cleanPhone,
              cleanEmail,
              JSON.stringify(prefs),
              row.user_id
            );
          profilesScrubbed += 1;
        }
      }
    } catch {
      // non-fatal scrub
    }
    try {
      const coreRows = this.db
        .prepare("SELECT user_id, core_memories_json FROM core_self")
        .all() as Array<{ user_id: string; core_memories_json: string }>;
      for (const row of coreRows) {
        let items: CoreMemoryItem[] = [];
        try {
          const parsed = JSON.parse(row.core_memories_json || "[]");
          items = Array.isArray(parsed) ? (parsed as CoreMemoryItem[]) : [];
        } catch {
          items = [];
        }
        const cleaned = items.filter(
          (m) =>
            m &&
            typeof m.key === "string" &&
            !CoreBrainMemory.isDisallowedCoreRegistryKey(m.key) &&
            !isInstructionOrSelfCheckText(m.key) &&
            !isPollutedVal(m.value) &&
            validateCanonicalFact(m.key, String(m.value || "")).ok
        );
        if (cleaned.length !== items.length) {
          memoriesRemoved += items.length - cleaned.length;
          this.db
            .prepare("UPDATE core_self SET core_memories_json = ? WHERE user_id = ?")
            .run(JSON.stringify(cleaned), row.user_id);
        }
      }
    } catch {
      // non-fatal scrub
    }
    return { profiles_scrubbed: profilesScrubbed, memories_removed: memoriesRemoved };
  }

  recallCoreMemories(userId: string, query?: string): CoreMemoryItem[] {
    const cur = this.getCoreSelf(userId);
    const cleanedPersisted = cur.core_memories.filter(
      (m) =>
        m &&
        typeof m.key === "string" &&
        !CoreBrainMemory.isDisallowedCoreRegistryKey(m.key) &&
        !isInstructionOrSelfCheckText(m.key) &&
        !isInstructionOrSelfCheckText(String(m.value || "")) &&
        !isVoiceCorrectionDirective(String(m.value || "")) &&
        validateCanonicalFact(m.key, String(m.value || "")).ok
    );
    if (cleanedPersisted.length !== cur.core_memories.length) {
      this.updateCoreSelf(userId, { core_memories: cleanedPersisted });
    }
    const gated = gateProfileMemoriesReadTime(cleanedPersisted);
    const scalarProjectExtras = cleanedPersisted.filter(
      (m) =>
        m &&
        typeof m.key === "string" &&
        m.key.toLowerCase().startsWith("project_") &&
        !CoreBrainMemory.isDisallowedCoreRegistryKey(m.key) &&
        validateCanonicalFact(m.key, m.value).ok
    );
    const cleanOnly = [...gated.profile, ...gated.customFacts, ...scalarProjectExtras];
    const q = String(query || "").trim().toLowerCase();
    if (!q) return [...cleanOnly];
    const canonQ = canonicalizeFactKey(q);
    return cleanOnly.filter(
      (m) =>
        m.key.toLowerCase().includes(q) ||
        canonicalizeFactKey(m.key) === canonQ ||
        m.value.toLowerCase().includes(q)
    );
  }

  setStickySpecialist(userId: string, sessionId: string, specialist: string | null): SessionStateRecord {
    const cur = this.getSessionState(userId, sessionId);
    return this.upsertSessionState({ ...cur, sticky_specialist: specialist });
  }

  setPendingAction(
    userId: string,
    sessionId: string,
    action: PendingActionState | null
  ): SessionStateRecord {
    const cur = this.getSessionState(userId, sessionId);
    return this.upsertSessionState({
      ...cur,
      sticky_specialist: action ? action.specialist : cur.sticky_specialist,
      pending_action: action,
    });
  }

  clearPendingAction(userId: string, sessionId: string): SessionStateRecord {
    const cur = this.getSessionState(userId, sessionId);
    return this.upsertSessionState({ ...cur, pending_action: null });
  }

  saveDesignSceneState(
    userId: string,
    sessionId: string,
    scene: Omit<DesignSceneState, "version" | "updated_at"> & { version?: number }
  ): DesignSceneState {
    const cur = this.getSessionState(userId, sessionId);
    const nextVersion =
      cur.design_scene_state && cur.design_scene_state.scene_id === scene.scene_id
        ? cur.design_scene_state.version + 1
        : 1;
    const saved: DesignSceneState = {
      ...scene,
      version: scene.version ?? nextVersion,
      updated_at: new Date().toISOString(),
    };
    this.upsertSessionState({ ...cur, design_scene_state: saved });
    return saved;
  }

  setSafetyClosureLock(userId: string, sessionId: string, reason: string): SessionStateRecord {
    const cur = this.getSessionState(userId, sessionId);
    return this.upsertSessionState({
      ...cur,
      safety_closure_lock: true,
      safety_closure_reason: String(reason || "active_medical_emergency").slice(0, 120),
    });
  }

  clearSafetyClosureLock(userId: string, sessionId: string): SessionStateRecord {
    const cur = this.getSessionState(userId, sessionId);
    return this.upsertSessionState({
      ...cur,
      safety_closure_lock: false,
      safety_closure_reason: null,
      sticky_specialist: null,
    });
  }

  recordConversationTurn(input: {
    userId?: string;
    sessionId?: string;
    agentId: string;
    selectedAI: string;
    activeEngine: string;
    role: "user" | "assistant";
    content: string;
    hologramMode: string;
    contract?: HolographicOutputContract | null;
  }): number {
    const uid = String(input.userId || "").trim().slice(0, 80);
    const stmt = this.db.prepare(`
      INSERT INTO conversation_turns
        (user_id, session_id, agent_id, selected_ai, active_engine, role, content, hologram_mode, contract_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const createdAt = new Date().toISOString();
    const res = stmt.run(
      uid,
      (input.sessionId || "default").slice(0, 80),
      (input.agentId || "vision").slice(0, 64),
      (input.selectedAI || "V.I.S.I.O.N.").slice(0, 64),
      (input.activeEngine || "Core").slice(0, 48),
      input.role,
      String(input.content || "").slice(0, 16000),
      (input.hologramMode || "AI_CORE").slice(0, 48),
      input.contract ? JSON.stringify(input.contract) : null,
      createdAt
    );
    const id = Number(res.lastInsertRowid);
    this.fireMirror(
      this.cloudMirror?.mirrorConversationTurn?.({
        id,
        user_id: uid,
        session_id: (input.sessionId || "default").slice(0, 80),
        agent_id: (input.agentId || "vision").slice(0, 64),
        selected_ai: (input.selectedAI || "V.I.S.I.O.N.").slice(0, 64),
        active_engine: (input.activeEngine || "Core").slice(0, 48),
        role: input.role,
        content: String(input.content || "").slice(0, 16000),
        hologram_mode: (input.hologramMode || "AI_CORE").slice(0, 48),
        contract_json: input.contract ? JSON.stringify(input.contract) : null,
        created_at: createdAt,
      })
    );
    return id;
  }

  getSharedConversationHistory(
    sessionId = "default",
    limit = 24,
    userId = ""
  ): CoreConversationTurnRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const uid = String(userId || "").trim().slice(0, 80);
    const rows = this.db
      .prepare(`
        SELECT id, session_id, agent_id, selected_ai, active_engine, role, content, hologram_mode, contract_json, created_at
        FROM conversation_turns
        WHERE user_id = ? AND session_id = ?
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(uid, sessionId.slice(0, 80), safeLimit) as CoreConversationTurnRecord[];
    return rows.reverse();
  }

  saveSpatialCoordinate(input: {
    userId?: string;
    sessionId?: string;
    agentId: string;
    locationName: string;
    lat: number;
    lon: number;
    zoomAltitude: number;
    markers: EarthMarker[];
  }): number {
    const uid = String(input.userId || "").trim().slice(0, 80);
    const res = this.db
      .prepare(`
        INSERT INTO spatial_coordinates
          (user_id, session_id, agent_id, location_name, lat, lon, zoom_altitude, markers_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        uid,
        (input.sessionId || "default").slice(0, 80),
        (input.agentId || "edith").slice(0, 64),
        String(input.locationName || "Unspecified Location").slice(0, 140),
        Number(input.lat),
        Number(input.lon),
        Number(input.zoomAltitude),
        JSON.stringify(Array.isArray(input.markers) ? input.markers : []),
        new Date().toISOString()
      );
    return Number(res.lastInsertRowid);
  }

  getLatestSpatialCoordinate(
    sessionId = "default",
    userId = ""
  ): CoreSpatialCoordinateRecord | null {
    const uid = String(userId || "").trim().slice(0, 80);
    const row = this.db
      .prepare(`
        SELECT id, session_id, agent_id, location_name, lat, lon, zoom_altitude, markers_json, created_at
        FROM spatial_coordinates
        WHERE user_id = ? AND session_id = ?
        ORDER BY id DESC
        LIMIT 1
      `)
      .get(uid, sessionId.slice(0, 80)) as
      | (Omit<CoreSpatialCoordinateRecord, "markers"> & { markers_json: string })
      | undefined;
    if (!row) return null;
    let markers: EarthMarker[] = [];
    try {
      markers = JSON.parse(row.markers_json);
    } catch {
      markers = [];
    }
    return {
      id: row.id,
      session_id: row.session_id,
      agent_id: row.agent_id,
      location_name: row.location_name,
      lat: row.lat,
      lon: row.lon,
      zoom_altitude: row.zoom_altitude,
      markers,
      created_at: row.created_at,
    };
  }

  saveCadAssembly(input: {
    userId?: string;
    sessionId?: string;
    agentId: string;
    name: string;
    primitives: ProceduralPrimitiveSpec[];
    summary?: string;
  }): number {
    const uid = String(input.userId || "").trim().slice(0, 80);
    const res = this.db
      .prepare(`
        INSERT INTO cad_assemblies
          (user_id, session_id, agent_id, name, primitives_json, summary, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        uid,
        (input.sessionId || "default").slice(0, 80),
        (input.agentId || "griot").slice(0, 64),
        String(input.name || "CAD Assembly").slice(0, 140),
        JSON.stringify(Array.isArray(input.primitives) ? input.primitives : []),
        String(input.summary || "").slice(0, 1200),
        new Date().toISOString()
      );
    return Number(res.lastInsertRowid);
  }

  listCadAssemblies(limit = 20, userId = ""): CoreCadAssemblyRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const uid = String(userId || "").trim().slice(0, 80);
    const rows = this.db
      .prepare(`
        SELECT id, session_id, agent_id, name, primitives_json, summary, created_at
        FROM cad_assemblies
        WHERE user_id = ?
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(uid, safeLimit) as Array<Omit<CoreCadAssemblyRecord, "primitives"> & { primitives_json: string }>;
    return rows.map((row) => {
      let primitives: ProceduralPrimitiveSpec[] = [];
      try {
        primitives = JSON.parse(row.primitives_json);
      } catch {
        primitives = [];
      }
      return {
        id: row.id,
        session_id: row.session_id,
        agent_id: row.agent_id,
        name: row.name,
        primitives,
        summary: row.summary,
        created_at: row.created_at,
      };
    });
  }

  upsertHardwareState(input: {
    userId?: string;
    deviceId: string;
    source: string;
    label?: string;
    protocol?: string;
    status: string;
    metrics?: Record<string, unknown>;
  }): CoreHardwareStateRecord {
    const nowIso = new Date().toISOString();
    const uid = String(input.userId || "").trim().slice(0, 80);
    const cleanId = input.deviceId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const label = (input.label || cleanId).slice(0, 100);
    const protocol = (input.protocol || "wifi").slice(0, 32);
    const status = (input.status || "online").slice(0, 32);
    const metricsJson = JSON.stringify(input.metrics || {});
    this.db
      .prepare(`
        INSERT INTO hardware_states (user_id, device_id, source, label, protocol, status, metrics_json, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, device_id) DO UPDATE SET
          source = excluded.source,
          label = excluded.label,
          protocol = excluded.protocol,
          status = excluded.status,
          metrics_json = excluded.metrics_json,
          last_seen_at = excluded.last_seen_at
      `)
      .run(uid, cleanId, input.source.slice(0, 32), label, protocol, status, metricsJson, nowIso);
    return {
      device_id: cleanId,
      source: input.source,
      label,
      protocol,
      status,
      metrics: input.metrics || {},
      last_seen_at: nowIso,
    };
  }

  listHardwareStates(userId = ""): CoreHardwareStateRecord[] {
    const uid = String(userId || "").trim().slice(0, 80);
    const rows = this.db
      .prepare(`
        SELECT device_id, source, label, protocol, status, metrics_json, last_seen_at
        FROM hardware_states
        WHERE user_id = ?
        ORDER BY last_seen_at DESC
      `)
      .all(uid) as Array<Omit<CoreHardwareStateRecord, "metrics"> & { metrics_json: string }>;
    return rows.map((row) => {
      let metrics: Record<string, unknown> = {};
      try {
        metrics = JSON.parse(row.metrics_json);
      } catch {
        metrics = {};
      }
      return {
        device_id: row.device_id,
        source: row.source,
        label: row.label,
        protocol: row.protocol,
        status: row.status,
        metrics,
        last_seen_at: row.last_seen_at,
      };
    });
  }

  upsertMyAppPermission(input: {
    userId?: string;
    appId: string;
    appName: string;
    accessLevel: MyAppAccessLevel;
    scopes?: string[];
  }): CoreMyAppPermissionRecord {
    const uid = String(input.userId || "").trim().slice(0, 80);
    const cleanId = input.appId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const nowIso = new Date().toISOString();
    const scopes = Array.isArray(input.scopes) ? input.scopes.slice(0, 20).map((s) => String(s).slice(0, 48)) : [];
    this.db
      .prepare(`
        INSERT INTO myapps_permissions (user_id, app_id, app_name, access_level, scopes_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, app_id) DO UPDATE SET
          app_name = excluded.app_name,
          access_level = excluded.access_level,
          scopes_json = excluded.scopes_json,
          updated_at = excluded.updated_at
      `)
      .run(uid, cleanId, input.appName.slice(0, 80), input.accessLevel, JSON.stringify(scopes), nowIso);
    this.fireMirror(
      this.cloudMirror?.mirrorMyAppPermission?.({
        user_id: uid,
        app_id: cleanId,
        app_name: input.appName.slice(0, 80),
        access_level: input.accessLevel,
        scopes_json: JSON.stringify(scopes),
        updated_at: nowIso,
      })
    );
    return {
      app_id: cleanId,
      app_name: input.appName.slice(0, 80),
      access_level: input.accessLevel,
      scopes,
      updated_at: nowIso,
    };
  }

  getMyAppPermission(appId: string, userId = ""): CoreMyAppPermissionRecord | null {
    const uid = String(userId || "").trim().slice(0, 80);
    const cleanId = appId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const row = this.db
      .prepare(`
        SELECT app_id, app_name, access_level, scopes_json, updated_at
        FROM myapps_permissions
        WHERE user_id = ? AND app_id = ?
      `)
      .get(uid, cleanId) as (Omit<CoreMyAppPermissionRecord, "scopes"> & { scopes_json: string }) | undefined;
    if (!row) return null;
    let scopes: string[] = [];
    try {
      scopes = JSON.parse(row.scopes_json);
    } catch {
      scopes = [];
    }
    return {
      app_id: row.app_id,
      app_name: row.app_name,
      access_level: row.access_level,
      scopes,
      updated_at: row.updated_at,
    };
  }

  listMyAppPermissions(userId = ""): CoreMyAppPermissionRecord[] {
    const uid = String(userId || "").trim().slice(0, 80);
    const rows = this.db
      .prepare(`
        SELECT app_id, app_name, access_level, scopes_json, updated_at
        FROM myapps_permissions
        WHERE user_id = ?
        ORDER BY updated_at DESC
      `)
      .all(uid) as Array<Omit<CoreMyAppPermissionRecord, "scopes"> & { scopes_json: string }>;
    return rows.map((row) => {
      let scopes: string[] = [];
      try {
        scopes = JSON.parse(row.scopes_json);
      } catch {
        scopes = [];
      }
      return {
        app_id: row.app_id,
        app_name: row.app_name,
        access_level: row.access_level,
        scopes,
        updated_at: row.updated_at,
      };
    });
  }

  deleteMyAppPermission(appId: string, userId = ""): boolean {
    const uid = String(userId || "").trim().slice(0, 80);
    const cleanId = appId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const info = this.db
      .prepare("DELETE FROM myapps_permissions WHERE user_id = ? AND app_id = ?")
      .run(uid, cleanId);
    if (info.changes > 0) {
      this.fireMirror(this.cloudMirror?.deleteMyAppPermission?.(cleanId, uid));
    }
    return info.changes > 0;
  }

  getSummary(userId = ""): {
    turns: number;
    spatialCoordinates: number;
    cadAssemblies: number;
    hardwareDevices: number;
    myAppPermissions: number;
  } {
    const uid = String(userId || "").trim().slice(0, 80);
    const c1 = (
      this.db
        .prepare("SELECT COUNT(*) as cnt FROM conversation_turns WHERE user_id = ?")
        .get(uid) as { cnt: number }
    ).cnt;
    const c2 = (
      this.db
        .prepare("SELECT COUNT(*) as cnt FROM spatial_coordinates WHERE user_id = ?")
        .get(uid) as { cnt: number }
    ).cnt;
    const c3 = (
      this.db
        .prepare("SELECT COUNT(*) as cnt FROM cad_assemblies WHERE user_id = ?")
        .get(uid) as { cnt: number }
    ).cnt;
    const c4 = (
      this.db
        .prepare("SELECT COUNT(*) as cnt FROM hardware_states WHERE user_id = ?")
        .get(uid) as { cnt: number }
    ).cnt;
    const c5 = (
      this.db
        .prepare("SELECT COUNT(*) as cnt FROM myapps_permissions WHERE user_id = ?")
        .get(uid) as { cnt: number }
    ).cnt;
    return {
      turns: c1,
      spatialCoordinates: c2,
      cadAssemblies: c3,
      hardwareDevices: c4,
      myAppPermissions: c5,
    };
  }

  persistHologramContract(
    sessionId: string,
    agentId: string,
    userMessage: string,
    contract: HolographicOutputContract,
    userId = ""
  ): number {
    this.recordConversationTurn({
      userId,
      sessionId,
      agentId,
      selectedAI: contract.selectedAI,
      activeEngine: contract.activeEngine,
      role: "user",
      content: userMessage,
      hologramMode: contract.hologramMode,
      contract: null,
    });
    const turnId = this.recordConversationTurn({
      userId,
      sessionId,
      agentId,
      selectedAI: contract.selectedAI,
      activeEngine: contract.activeEngine,
      role: "assistant",
      content: contract.spokenResponse,
      hologramMode: contract.hologramMode,
      contract,
    });

    if (contract.hologramMode === "EARTH_GLOBE" && contract.hologramPayload.earthTarget) {
      const et = contract.hologramPayload.earthTarget;
      this.saveSpatialCoordinate({
        userId,
        sessionId,
        agentId,
        locationName: et.locationName,
        lat: et.lat,
        lon: et.lon,
        zoomAltitude: et.zoomAltitude,
        markers: et.markers,
      });
    }

    if (
      contract.hologramMode === "PROCEDURAL_3D_CAD" &&
      Array.isArray(contract.hologramPayload.proceduralPrimitives) &&
      contract.hologramPayload.proceduralPrimitives.length > 0
    ) {
      this.saveCadAssembly({
        userId,
        sessionId,
        agentId,
        name: userMessage.slice(0, 80) || "Procedural 3D Assembly",
        primitives: contract.hologramPayload.proceduralPrimitives,
        summary: contract.spokenResponse,
      });
    }

    return turnId;
  }

  /**
   * Automatic OnlineGemini -> LocalOllamaFallback -> DeterministicCompiler router
   * enforcing identical V7 JSON Output Contract parity online and offline.
   */
  async routeCoreBrainInference(input: {
    userMessage: string;
    agentId: MindscapeAgentId | string;
    sessionId?: string;
    userId?: string;
    projectionStyle?: string;
    geminiApiKey?: string;
    geminiModel?: string;
    geminiClient?: GeminiInteractionsClientLike;
    ollamaBaseUrl?: string;
    ollamaModel?: string;
    ollamaFetch?: typeof fetch;
    ollamaTimeoutMs?: number;
  }): Promise<CoreBrainRouteResult> {
    const sessionId = input.sessionId || "default";
    const resolvedUserId = String(input.userId || "").trim();
    const meta = getMindscapeAgentMeta(input.agentId);
    const activeTier = resolveAudienceTier(input.agentId, input.userMessage);
    const sharedTurns = this.getSharedConversationHistory(sessionId, 8, resolvedUserId);
    const latestCoord = this.getLatestSpatialCoordinate(sessionId, resolvedUserId);
    const recentCad = this.listCadAssemblies(2, resolvedUserId);
    const hardware = this.listHardwareStates(resolvedUserId);
    const activeProfile = resolvedUserId ? this.getUserProfile(resolvedUserId) : null;
    const sessionState = resolvedUserId ? this.getSessionState(resolvedUserId, sessionId) : null;
    const appState = this.getAppSettings(resolvedUserId || "owner_default");

    const sharedContextBlock = [
      buildV7SystemPromptWithProfile({
        codename: meta.codename,
        title: meta.title,
        activeTier,
        mcuEngine: meta.mcuEngine,
        personaPrompt: meta.personaPrompt,
        profile: activeProfile,
        appState,
        safetyClosureLocked: Boolean(sessionState?.safety_closure_lock),
      }),
      sharedTurns.length > 0
        ? `Shared 24-AI Memory History:\n${sharedTurns
            .map((t) => `[${t.selected_ai}/${t.role}]: ${t.content.slice(0, 220)}`)
            .join("\n")}`
        : "Shared 24-AI Memory History: Empty",
      latestCoord
        ? `Latest Spatial Anchor: ${latestCoord.location_name} (${latestCoord.lat}, ${latestCoord.lon})`
        : activeProfile?.home_city
          ? `User Home City: ${activeProfile.home_city}`
          : "",
      recentCad.length > 0
        ? `Recent CAD Assemblies: ${recentCad.map((c) => `${c.name} (${c.primitives.length} parts)`).join("; ")}`
        : "",
      hardware.length > 0
        ? `Connected Hardware Nodes: ${hardware.map((h) => `${h.device_id}:${h.status}`).join(", ")}`
        : "",
      "Return strictly valid JSON matching the V7 Output Contract schema.",
    ]
      .filter(Boolean)
      .join("\n");

    const apiKey = input.geminiApiKey ?? process.env.GEMINI_API_KEY ?? "";
    const geminiModel = input.geminiModel || "gemini-4-hydrogen";
    let fallbackReason: string | undefined;

    // Stage 1: Online Gemini Interactions API
    if (input.geminiClient || isValidSecretKey(apiKey)) {
      try {
        const aiClient: GeminiInteractionsClientLike =
          input.geminiClient ??
          (new GoogleGenAI({
            apiKey,
            httpOptions: { headers: { "User-Agent": "aistudio-build" } },
          }) as unknown as GeminiInteractionsClientLike);

        const interaction = await aiClient.interactions.create({
          model: geminiModel,
          input: input.userMessage,
          system_instruction: sharedContextBlock,
          store: false,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: V7_JSON_CONTRACT_SCHEMA,
          },
        });

        const rawText = interaction?.output_text?.trim() || "";
        if (rawText) {
          const unwrapped = tryParseStrictJsonContract(rawText, {
            userMessage: input.userMessage,
            agentId: input.agentId,
            personaCodename: meta.codename,
            projectionStyle: input.projectionStyle,
            connectedDevicesCount: hardware.filter((h) => h.status === "online").length,
          });
          const turnId = this.persistHologramContract(
            sessionId,
            input.agentId,
            input.userMessage,
            unwrapped.contract,
            resolvedUserId
          );
          return {
            routeUsed: "online_gemini",
            online: true,
            model: geminiModel,
            contract: unwrapped.contract,
            turnId,
          };
        }
        fallbackReason = "Gemini returned empty output_text.";
      } catch (err) {
        fallbackReason = err instanceof Error ? err.message : String(err);
      }
    } else {
      fallbackReason = "GEMINI_API_KEY not configured";
    }

    // Stage 2: Local Ollama Offline Fallback
    const ollamaUrl = (input.ollamaBaseUrl || process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
    const ollamaModel = input.ollamaModel || process.env.OLLAMA_MODEL || "llama3.2";
    const fetchImpl = input.ollamaFetch || fetch;
    const controller = new AbortController();
    const timeoutMs = input.ollamaTimeoutMs ?? 1200;
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const resp = await fetchImpl(`${ollamaUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          model: ollamaModel,
          stream: false,
          format: "json",
          messages: [
            { role: "system", content: sharedContextBlock },
            { role: "user", content: input.userMessage },
          ],
        }),
      });
      clearTimeout(timer);
      if (resp.ok) {
        const body = (await resp.json()) as {
          message?: { content?: string };
          response?: string;
        };
        const rawLocal = (body?.message?.content || body?.response || "").trim();
        if (rawLocal) {
          const unwrapped = tryParseStrictJsonContract(rawLocal, {
            userMessage: input.userMessage,
            agentId: input.agentId,
            personaCodename: meta.codename,
            projectionStyle: input.projectionStyle,
            connectedDevicesCount: hardware.filter((h) => h.status === "online").length,
          });
          const turnId = this.persistHologramContract(
            sessionId,
            input.agentId,
            input.userMessage,
            unwrapped.contract,
            resolvedUserId
          );
          return {
            routeUsed: "local_ollama",
            online: false,
            model: ollamaModel,
            contract: unwrapped.contract,
            turnId,
            fallbackReason,
          };
        }
      }
    } catch (err) {
      clearTimeout(timer);
      const localErr = err instanceof Error ? err.message : String(err);
      fallbackReason = fallbackReason ? `${fallbackReason}; Ollama unavailable: ${localErr}` : localErr;
    }

    // Stage 3: Deterministic Local Holographic Compiler (100% air-gapped schema parity)
    const deterministicSpoken = `${meta.codename} offline core active. ${
      latestCoord ? `Spatial anchor held at ${latestCoord.location_name}. ` : ""
    }${
      recentCad.length > 0 ? `Shared memory recalls ${recentCad[0].name}. ` : ""
    }Holographic telemetry compiled locally.`;

    const contract = compileHologramContract({
      userMessage: input.userMessage,
      spokenResponse: deterministicSpoken,
      agentId: input.agentId,
      personaCodename: meta.codename,
      audienceTier: activeTier,
      projectionStyle: input.projectionStyle,
      connectedDevicesCount: hardware.filter((h) => h.status === "online").length,
    });
    const turnId = this.persistHologramContract(
      sessionId,
      input.agentId,
      input.userMessage,
      contract,
      resolvedUserId
    );
    return {
      routeUsed: "offline_deterministic",
      online: false,
      model: "vision-v7-deterministic-compiler",
      contract,
      turnId,
      fallbackReason,
    };
  }

  close(): void {
    try {
      this.db.close();
    } catch {
      // ignore double close
    }
  }
}
