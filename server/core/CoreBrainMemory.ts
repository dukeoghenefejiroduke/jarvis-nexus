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
import { buildV7SystemPromptWithProfile } from "./UnrestrictedV7Prompt.js";

export type MyAppAccessLevel = "READ_ONLY" | "ASK_FIRST" | "TRUSTED" | "BLOCKED";

export interface PermanentUserRecord {
  user_id: string;
  username: string;
  is_locked_permanent: boolean;
  has_pin: boolean;
  created_at: string;
  updated_at: string;
}

export interface UserProfileRecord {
  user_id: string;
  display_name: string;
  gender: string;
  dob: string | null;
  age: number | null;
  home_city: string;
  health_notes: string;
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

export interface SessionStateRecord {
  user_id: string;
  session_id: string;
  sticky_specialist: string | null;
  pending_action: PendingActionState | null;
  design_scene_state: DesignSceneState | null;
  safety_closure_lock: boolean;
  safety_closure_reason: string | null;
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

export interface CoreBrainRouteResult {
  routeUsed: CoreRouteMode;
  online: boolean;
  model: string;
  contract: HolographicOutputContract;
  turnId: number;
  fallbackReason?: string;
}

export const V7_JSON_CONTRACT_SCHEMA = {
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

  constructor(options?: { dbPath?: string; stateDir?: string }) {
    if (options?.dbPath) {
      this.dbPath = options.dbPath;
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

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS conversation_turns (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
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
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        name TEXT NOT NULL,
        primitives_json TEXT NOT NULL,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS hardware_states (
        device_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        label TEXT NOT NULL,
        protocol TEXT NOT NULL,
        status TEXT NOT NULL,
        metrics_json TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS myapps_permissions (
        app_id TEXT PRIMARY KEY,
        app_name TEXT NOT NULL,
        access_level TEXT NOT NULL CHECK(access_level IN ('READ_ONLY', 'ASK_FIRST', 'TRUSTED', 'BLOCKED')),
        scopes_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS users (
        user_id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        pin_hash TEXT,
        is_locked_permanent INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TRIGGER IF NOT EXISTS trg_prevent_permanent_user_delete
      BEFORE DELETE ON users
      WHEN OLD.is_locked_permanent = 1
      BEGIN
        SELECT RAISE(ABORT, 'PERMANENT_ACCOUNT_DELETE_BLOCKED');
      END;

      CREATE TABLE IF NOT EXISTS user_profiles (
        user_id TEXT PRIMARY KEY,
        display_name TEXT NOT NULL DEFAULT '',
        gender TEXT NOT NULL DEFAULT '',
        dob TEXT,
        home_city TEXT NOT NULL DEFAULT '',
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
        updated_at TEXT NOT NULL,
        PRIMARY KEY (user_id, session_id)
      );
    `);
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
    is_locked_permanent: number;
    created_at: string;
    updated_at: string;
  }): PermanentUserRecord {
    return {
      user_id: row.user_id,
      username: row.username,
      is_locked_permanent: row.is_locked_permanent === 1,
      has_pin: Boolean(row.pin_hash),
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  getUserById(userId: string): PermanentUserRecord | null {
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, is_locked_permanent, created_at, updated_at FROM users WHERE user_id = ?"
      )
      .get(String(userId || "").trim()) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          is_locked_permanent: number;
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
        "SELECT user_id, username, pin_hash, is_locked_permanent, created_at, updated_at FROM users WHERE LOWER(username) = LOWER(?)"
      )
      .get(clean) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          is_locked_permanent: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  getPrimaryUser(): PermanentUserRecord | null {
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, is_locked_permanent, created_at, updated_at FROM users ORDER BY created_at ASC LIMIT 1"
      )
      .get() as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          is_locked_permanent: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  listUsers(): PermanentUserRecord[] {
    const rows = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, is_locked_permanent, created_at, updated_at FROM users ORDER BY created_at ASC"
      )
      .all() as Array<{
      user_id: string;
      username: string;
      pin_hash: string | null;
      is_locked_permanent: number;
      created_at: string;
      updated_at: string;
    }>;
    return rows.map((r) => this.mapUserRow(r));
  }

  /**
   * Enforces strictly ONE permanent account per installation/owner.
   * Rejects creation of duplicate split accounts ("Peter"/"John" when "Duke" exists).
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
        INSERT INTO users (user_id, username, pin_hash, is_locked_permanent, created_at, updated_at)
        VALUES (?, ?, ?, 1, ?, ?)
      `)
      .run(userId, cleanUsername, pinHash, now, now);

    // Explicitly NO hardcoded Otuoke/Yenagoa home_city default in user_profiles!
    this.db
      .prepare(`
        INSERT INTO user_profiles (user_id, display_name, gender, dob, home_city, health_notes, preferences_json, updated_at)
        VALUES (?, ?, '', NULL, '', '', '{}', ?)
      `)
      .run(userId, (input.display_name || cleanUsername).slice(0, 64), now);

    const created = this.getUserById(userId)!;
    return {
      status: "created",
      user: created,
      message: `Permanent account '${created.username}' created and locked.`,
    };
  }

  setUserPin(userId: string, pin: string): boolean {
    const cleanPin = String(pin || "").trim();
    if (cleanPin.length < 4 || cleanPin.length > 24) {
      throw new Error("PIN must be between 4 and 24 characters.");
    }
    const now = new Date().toISOString();
    const info = this.db
      .prepare("UPDATE users SET pin_hash = ?, updated_at = ? WHERE user_id = ?")
      .run(this.hashPin(cleanPin), now, String(userId || "").trim());
    return info.changes > 0;
  }

  verifyUserPin(userIdOrUsername: string, pin: string): PermanentUserRecord | null {
    const clean = String(userIdOrUsername || "").trim();
    if (!clean || !pin) return null;
    const row = this.db
      .prepare(
        "SELECT user_id, username, pin_hash, is_locked_permanent, created_at, updated_at FROM users WHERE user_id = ? OR LOWER(username) = LOWER(?)"
      )
      .get(clean, clean) as
      | {
          user_id: string;
          username: string;
          pin_hash: string | null;
          is_locked_permanent: number;
          created_at: string;
          updated_at: string;
        }
      | undefined;
    if (!row) return null;
    if (!row.pin_hash) return null;
    if (!this.verifyPinHash(pin, row.pin_hash)) return null;
    return this.mapUserRow(row);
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

  generateDeviceLinkCode(userId: string, ttlMs = 10 * 60 * 1000): {
    code: string;
    user_id: string;
    expires_at: string;
  } {
    const user = this.getUserById(userId);
    if (!user) throw new Error("User not found for link code generation.");
    const nowMs = Date.now();
    this.db.prepare("DELETE FROM device_link_codes WHERE expires_at_ms < ? OR used = 1").run(nowMs);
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
    this.db
      .prepare(
        "INSERT OR REPLACE INTO device_link_codes (code, user_id, expires_at_ms, used, created_at) VALUES (?, ?, ?, 0, ?)"
      )
      .run(code, user.user_id, expiresAtMs, new Date().toISOString());
    return {
      code,
      user_id: user.user_id,
      expires_at: new Date(expiresAtMs).toISOString(),
    };
  }

  redeemDeviceLinkCode(code: string): PermanentUserRecord | null {
    const clean = String(code || "").replace(/\D+/g, "").slice(0, 6);
    if (clean.length !== 6) return null;
    const row = this.db
      .prepare("SELECT code, user_id, expires_at_ms, used FROM device_link_codes WHERE code = ?")
      .get(clean) as
      | { code: string; user_id: string; expires_at_ms: number; used: number }
      | undefined;
    if (!row || row.used === 1 || row.expires_at_ms < Date.now()) {
      return null;
    }
    this.db.prepare("UPDATE device_link_codes SET used = 1 WHERE code = ?").run(clean);
    return this.getUserById(row.user_id);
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
      last_seen_at: row.last_seen_at,
      created_at: row.created_at,
    };
  }

  listUserDevices(userId: string): UserDeviceRecord[] {
    const rows = this.db
      .prepare(`
        SELECT device_id, user_id, device_number, display_label, platform,
               hardware_signature, ip_ua_hash, capabilities_json, online, last_seen_at, created_at
        FROM user_devices
        WHERE user_id = ?
        ORDER BY device_number ASC
      `)
      .all(String(userId || "").trim()) as Array<{
      device_id: string;
      user_id: string;
      device_number: number;
      display_label: string;
      platform: string;
      hardware_signature: string;
      ip_ua_hash: string;
      capabilities_json: string;
      online: number;
      last_seen_at: string;
      created_at: string;
    }>;
    return rows.map((r) => this.mapUserDeviceRow(r));
  }

  /**
   * Attempts automatic account & device recovery using recovery token cookie, hardware_signature, or IP/UA hash.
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
      return { user, device: { ...this.mapUserDeviceRow(row), online: true }, matchedBy };
    };

    return (
      tryQuery(
        `SELECT * FROM user_devices WHERE recovery_token_hash = ? AND recovery_token_hash != '' ORDER BY last_seen_at DESC LIMIT 1`,
        tokHash,
        "recovery_token"
      ) ||
      tryQuery(
        `SELECT * FROM user_devices WHERE hardware_signature = ? AND hardware_signature != '' ORDER BY last_seen_at DESC LIMIT 1`,
        sig,
        "hardware_signature"
      ) ||
      tryQuery(
        `SELECT * FROM user_devices WHERE ip_ua_hash = ? AND ip_ua_hash != '' ORDER BY last_seen_at DESC LIMIT 1`,
        ipua,
        "ip_ua_hash"
      ) ||
      null
    );
  }

  /**
   * Registers or deduplicates a device under the single permanent account with clean labels:
   * 'Device #1 (Android)', 'Device #2 (Android)', 'Device #3 (Windows PC)', etc.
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
      this.db
        .prepare(`
          UPDATE user_devices
          SET display_label = ?, platform = ?,
              hardware_signature = COALESCE(NULLIF(?, ''), hardware_signature),
              ip_ua_hash = COALESCE(NULLIF(?, ''), ip_ua_hash),
              recovery_token_hash = ?,
              capabilities_json = ?,
              online = ?,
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
          now,
          existingRow.device_id
        );
      const refreshed = this.db
        .prepare("SELECT * FROM user_devices WHERE device_id = ?")
        .get(existingRow.device_id) as NonNullable<typeof existingRow>;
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

    this.db
      .prepare(`
        INSERT INTO user_devices
          (device_id, user_id, device_number, display_label, platform, hardware_signature, ip_ua_hash, recovery_token_hash, capabilities_json, online, last_seen_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
        now,
        now
      );

    const inserted = this.db
      .prepare("SELECT * FROM user_devices WHERE device_id = ?")
      .get(deviceId) as NonNullable<typeof existingRow>;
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
    return {
      user_id: row.user_id,
      display_name: row.display_name,
      gender: row.gender,
      dob: row.dob,
      age: CoreBrainMemory.computeExactAge(row.dob),
      home_city: row.home_city,
      health_notes: row.health_notes,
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
    const displayName =
      candidateName !== undefined && !isGenderWord && candidateName.length > 0
        ? candidateName
        : existing?.display_name || "";
    const gender =
      patch.gender !== undefined
        ? String(patch.gender).trim().slice(0, 32)
        : existing?.gender || "";
    const dob =
      patch.dob !== undefined
        ? patch.dob && /^\d{4}-\d{2}-\d{2}$/.test(String(patch.dob).trim())
          ? String(patch.dob).trim()
          : null
        : existing?.dob || null;
    const homeCity =
      patch.home_city !== undefined
        ? String(patch.home_city).trim().slice(0, 80)
        : existing?.home_city || "";
    const healthNotes =
      patch.health_notes !== undefined
        ? String(patch.health_notes).trim().slice(0, 800)
        : existing?.health_notes || "";
    const preferences = {
      ...(existing?.preferences || {}),
      ...(patch.preferences && typeof patch.preferences === "object" ? patch.preferences : {}),
    };

    this.db
      .prepare(`
        INSERT INTO user_profiles (user_id, display_name, gender, dob, home_city, health_notes, preferences_json, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id) DO UPDATE SET
          display_name = excluded.display_name,
          gender = excluded.gender,
          dob = excluded.dob,
          home_city = excluded.home_city,
          health_notes = excluded.health_notes,
          preferences_json = excluded.preferences_json,
          updated_at = excluded.updated_at
      `)
      .run(cleanId, displayName, gender, dob, homeCity, healthNotes, JSON.stringify(preferences), now);

    return this.getUserProfile(cleanId)!;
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
        updated_at: new Date().toISOString(),
      };
    }

    let pendingAction: PendingActionState | null = null;
    let designSceneState: DesignSceneState | null = null;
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
    return {
      user_id: row.user_id,
      session_id: row.session_id,
      sticky_specialist: row.sticky_specialist,
      pending_action: pendingAction,
      design_scene_state: designSceneState,
      safety_closure_lock: row.safety_closure_lock === 1,
      safety_closure_reason: row.safety_closure_reason,
      updated_at: row.updated_at,
    };
  }

  private upsertSessionState(state: SessionStateRecord): SessionStateRecord {
    const now = new Date().toISOString();
    this.db
      .prepare(`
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
      `)
      .run(
        state.user_id,
        state.session_id,
        state.sticky_specialist,
        state.pending_action ? JSON.stringify(state.pending_action) : null,
        state.design_scene_state ? JSON.stringify(state.design_scene_state) : null,
        state.safety_closure_lock ? 1 : 0,
        state.safety_closure_reason,
        now
      );
    return { ...state, updated_at: now };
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
    });
  }

  recordConversationTurn(input: {
    sessionId?: string;
    agentId: string;
    selectedAI: string;
    activeEngine: string;
    role: "user" | "assistant";
    content: string;
    hologramMode: string;
    contract?: HolographicOutputContract | null;
  }): number {
    const stmt = this.db.prepare(`
      INSERT INTO conversation_turns
        (session_id, agent_id, selected_ai, active_engine, role, content, hologram_mode, contract_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const res = stmt.run(
      (input.sessionId || "default").slice(0, 80),
      (input.agentId || "vision").slice(0, 64),
      (input.selectedAI || "V.I.S.I.O.N.").slice(0, 64),
      (input.activeEngine || "Core").slice(0, 48),
      input.role,
      String(input.content || "").slice(0, 16000),
      (input.hologramMode || "AI_CORE").slice(0, 48),
      input.contract ? JSON.stringify(input.contract) : null,
      new Date().toISOString()
    );
    return Number(res.lastInsertRowid);
  }

  getSharedConversationHistory(sessionId = "default", limit = 24): CoreConversationTurnRecord[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = this.db
      .prepare(`
        SELECT id, session_id, agent_id, selected_ai, active_engine, role, content, hologram_mode, contract_json, created_at
        FROM conversation_turns
        WHERE session_id = ?
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(sessionId.slice(0, 80), safeLimit) as CoreConversationTurnRecord[];
    return rows.reverse();
  }

  saveSpatialCoordinate(input: {
    sessionId?: string;
    agentId: string;
    locationName: string;
    lat: number;
    lon: number;
    zoomAltitude: number;
    markers: EarthMarker[];
  }): number {
    const res = this.db
      .prepare(`
        INSERT INTO spatial_coordinates
          (session_id, agent_id, location_name, lat, lon, zoom_altitude, markers_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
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

  getLatestSpatialCoordinate(sessionId = "default"): CoreSpatialCoordinateRecord | null {
    const row = this.db
      .prepare(`
        SELECT id, session_id, agent_id, location_name, lat, lon, zoom_altitude, markers_json, created_at
        FROM spatial_coordinates
        WHERE session_id = ?
        ORDER BY id DESC
        LIMIT 1
      `)
      .get(sessionId.slice(0, 80)) as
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
    sessionId?: string;
    agentId: string;
    name: string;
    primitives: ProceduralPrimitiveSpec[];
    summary?: string;
  }): number {
    const res = this.db
      .prepare(`
        INSERT INTO cad_assemblies
          (session_id, agent_id, name, primitives_json, summary, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `)
      .run(
        (input.sessionId || "default").slice(0, 80),
        (input.agentId || "griot").slice(0, 64),
        String(input.name || "CAD Assembly").slice(0, 140),
        JSON.stringify(Array.isArray(input.primitives) ? input.primitives : []),
        String(input.summary || "").slice(0, 1200),
        new Date().toISOString()
      );
    return Number(res.lastInsertRowid);
  }

  listCadAssemblies(limit = 20): CoreCadAssemblyRecord[] {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
    const rows = this.db
      .prepare(`
        SELECT id, session_id, agent_id, name, primitives_json, summary, created_at
        FROM cad_assemblies
        ORDER BY id DESC
        LIMIT ?
      `)
      .all(safeLimit) as Array<Omit<CoreCadAssemblyRecord, "primitives"> & { primitives_json: string }>;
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
    deviceId: string;
    source: string;
    label?: string;
    protocol?: string;
    status: string;
    metrics?: Record<string, unknown>;
  }): CoreHardwareStateRecord {
    const nowIso = new Date().toISOString();
    const cleanId = input.deviceId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const label = (input.label || cleanId).slice(0, 100);
    const protocol = (input.protocol || "wifi").slice(0, 32);
    const status = (input.status || "online").slice(0, 32);
    const metricsJson = JSON.stringify(input.metrics || {});
    this.db
      .prepare(`
        INSERT INTO hardware_states (device_id, source, label, protocol, status, metrics_json, last_seen_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(device_id) DO UPDATE SET
          source = excluded.source,
          label = excluded.label,
          protocol = excluded.protocol,
          status = excluded.status,
          metrics_json = excluded.metrics_json,
          last_seen_at = excluded.last_seen_at
      `)
      .run(cleanId, input.source.slice(0, 32), label, protocol, status, metricsJson, nowIso);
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

  listHardwareStates(): CoreHardwareStateRecord[] {
    const rows = this.db
      .prepare(`
        SELECT device_id, source, label, protocol, status, metrics_json, last_seen_at
        FROM hardware_states
        ORDER BY last_seen_at DESC
      `)
      .all() as Array<Omit<CoreHardwareStateRecord, "metrics"> & { metrics_json: string }>;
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
    appId: string;
    appName: string;
    accessLevel: MyAppAccessLevel;
    scopes?: string[];
  }): CoreMyAppPermissionRecord {
    const cleanId = input.appId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const nowIso = new Date().toISOString();
    const scopes = Array.isArray(input.scopes) ? input.scopes.slice(0, 20).map((s) => String(s).slice(0, 48)) : [];
    this.db
      .prepare(`
        INSERT INTO myapps_permissions (app_id, app_name, access_level, scopes_json, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(app_id) DO UPDATE SET
          app_name = excluded.app_name,
          access_level = excluded.access_level,
          scopes_json = excluded.scopes_json,
          updated_at = excluded.updated_at
      `)
      .run(cleanId, input.appName.slice(0, 80), input.accessLevel, JSON.stringify(scopes), nowIso);
    return {
      app_id: cleanId,
      app_name: input.appName.slice(0, 80),
      access_level: input.accessLevel,
      scopes,
      updated_at: nowIso,
    };
  }

  getMyAppPermission(appId: string): CoreMyAppPermissionRecord | null {
    const cleanId = appId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const row = this.db
      .prepare(`
        SELECT app_id, app_name, access_level, scopes_json, updated_at
        FROM myapps_permissions
        WHERE app_id = ?
      `)
      .get(cleanId) as (Omit<CoreMyAppPermissionRecord, "scopes"> & { scopes_json: string }) | undefined;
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

  listMyAppPermissions(): CoreMyAppPermissionRecord[] {
    const rows = this.db
      .prepare(`
        SELECT app_id, app_name, access_level, scopes_json, updated_at
        FROM myapps_permissions
        ORDER BY updated_at DESC
      `)
      .all() as Array<Omit<CoreMyAppPermissionRecord, "scopes"> & { scopes_json: string }>;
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

  deleteMyAppPermission(appId: string): boolean {
    const cleanId = appId.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_").slice(0, 64);
    const info = this.db.prepare("DELETE FROM myapps_permissions WHERE app_id = ?").run(cleanId);
    return info.changes > 0;
  }

  getSummary(): {
    turns: number;
    spatialCoordinates: number;
    cadAssemblies: number;
    hardwareDevices: number;
    myAppPermissions: number;
  } {
    const c1 = (this.db.prepare("SELECT COUNT(*) as cnt FROM conversation_turns").get() as { cnt: number }).cnt;
    const c2 = (this.db.prepare("SELECT COUNT(*) as cnt FROM spatial_coordinates").get() as { cnt: number }).cnt;
    const c3 = (this.db.prepare("SELECT COUNT(*) as cnt FROM cad_assemblies").get() as { cnt: number }).cnt;
    const c4 = (this.db.prepare("SELECT COUNT(*) as cnt FROM hardware_states").get() as { cnt: number }).cnt;
    const c5 = (this.db.prepare("SELECT COUNT(*) as cnt FROM myapps_permissions").get() as { cnt: number }).cnt;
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
    contract: HolographicOutputContract
  ): number {
    this.recordConversationTurn({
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
    const meta = getMindscapeAgentMeta(input.agentId);
    const activeTier = resolveAudienceTier(input.agentId, input.userMessage);
    const sharedTurns = this.getSharedConversationHistory(sessionId, 8);
    const latestCoord = this.getLatestSpatialCoordinate(sessionId);
    const recentCad = this.listCadAssemblies(2);
    const hardware = this.listHardwareStates();
    const resolvedUserId = input.userId || this.getPrimaryUser()?.user_id || "";
    const activeProfile = resolvedUserId ? this.getUserProfile(resolvedUserId) : null;
    const sessionState = resolvedUserId ? this.getSessionState(resolvedUserId, sessionId) : null;

    const sharedContextBlock = [
      buildV7SystemPromptWithProfile({
        codename: meta.codename,
        title: meta.title,
        activeTier,
        mcuEngine: meta.mcuEngine,
        personaPrompt: meta.personaPrompt,
        profile: activeProfile,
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
            unwrapped.contract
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
            unwrapped.contract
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
    const turnId = this.persistHologramContract(sessionId, input.agentId, input.userMessage, contract);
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
