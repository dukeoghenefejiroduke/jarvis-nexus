import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Collection, Db, MongoClient } from "mongodb";
import type { MemoryRecord, ReminderRecord, TaskRecord } from "./stores.js";
import {
  isOperationalMemoryKey,
  isPollutedScheduleTitle,
  validateCanonicalFact,
} from "./invariants.js";
import type {
  CoreBrainCloudSnapshot,
  CoreBrainMirrorAdapter,
  CoreConversationTurnRawRow,
  CoreDeviceLinkCodeRawRow,
  CoreMyAppPermissionRawRow,
  CoreSessionStateRawRow,
  CoreUserDeviceRawRow,
  CoreUserProfileRawRow,
  CoreUserRawRow,
  CoreUserSettingsRawRow,
} from "../server/core/CoreBrainMemory.js";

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

export type DevicePlatform =
  | "android"
  | "ios"
  | "windows"
  | "mac"
  | "tablet"
  | "watch"
  | "other";

export type ConnectedAppId =
  | "google"
  | "gmail"
  | "whatsapp"
  | "spotify"
  | "google_home"
  | "alexa"
  | "smart_life"
  | "google_fit"
  | "apple_health"
  | "maps"
  | "drive";

export interface BoundDeviceRecord {
  device_id: string;
  account_id: string;
  platform: DevicePlatform;
  label: string;
  capabilities: string[];
  online: boolean;
  permission_granted: boolean;
  battery_pct?: number | null;
  storage_free_gb?: number | null;
  registered_at: string;
  last_seen: string;
}

export interface ConnectedAppRecord {
  app_id: ConnectedAppId;
  label: string;
  category: "communication" | "media" | "smart_home" | "health" | "navigation" | "cloud";
  connected: boolean;
  mode: "oauth_token" | "not_connected";
  status_label: string;
  account_label?: string;
  masked_hint?: string;
  scopes: string[];
  linked_at: string | null;
}

export interface HealthVitalsRecord {
  heart_rate_bpm: number | null;
  spo2_pct: number | null;
  steps: number | null;
  sleep_hours: number | null;
  temp_c: number | null;
  emergency_contact: string;
  emergency_phone: string;
  non_diagnostic_note: string;
  updated_at: string | null;
}

export interface HomeControlSlot {
  state: string;
  mode: "connected_bridge" | "not_connected";
  status_label: string;
  requires_pin: boolean;
  updated_at: string | null;
  last_note: string;
}

export interface HomeAutomationState {
  welcome_home_enabled: boolean;
  home_wifi_ssid: string;
  home_lat: number | null;
  home_lon: number | null;
  inverter_status: "online" | "charging" | "discharging" | "not_connected";
  inverter_pct: number | null;
  last_welcome_home_at: string | null;
  controls: {
    door: HomeControlSlot;
    light: HomeControlSlot;
    ac: HomeControlSlot;
    garage: HomeControlSlot;
    camera: HomeControlSlot;
  };
}

export interface SyncedChatRecord {
  id: string;
  role: "user" | "assistant";
  content: string;
  persona?: string;
  device_id?: string;
  created_at: string;
}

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

export interface CustomMyAppRecord {
  app_id: string;
  name: string;
  category: string;
  endpoint?: string;
  connected: boolean;
  added_at: string;
}

export interface HubDeviceStatus {
  linked: boolean;
  platform: string;
  protocols: string[];
  host?: string;
  last_seen: string | null;
}

export interface WearableLinkStatus {
  connected: boolean;
  mode: "bluetooth" | "lte_wifi_standalone" | "disconnected";
  no_phone_needed: boolean;
  devices: string[];
  last_seen: string | null;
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
  owner_pin_hash?: string;
  owner_pin_salt?: string;
  pin_configured?: boolean;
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
  synced_chats: SyncedChatRecord[];
  connected_apps: Record<ConnectedAppId, ConnectedAppRecord>;
  my_apps: CustomMyAppRecord[];
  hub_status: HubDeviceStatus;
  wearable_status: WearableLinkStatus;
  health_vitals: HealthVitalsRecord;
  home_automation: HomeAutomationState;
  last_synced_at: string | null;
}

export interface StoreSyncSnapshot {
  memories: MemoryRecord[];
  tasks: TaskRecord[];
  reminders: ReminderRecord[];
  projects?: ProjectBuildRecord[];
  chats?: SyncedChatRecord[];
}

export const CONNECTED_APP_CATALOG: Array<{
  app_id: ConnectedAppId;
  label: string;
  category: ConnectedAppRecord["category"];
  default_scopes: string[];
}> = [
  { app_id: "google", label: "Google Account", category: "cloud", default_scopes: ["profile", "calendar"] },
  { app_id: "gmail", label: "Gmail", category: "communication", default_scopes: ["gmail.readonly", "gmail.compose"] },
  { app_id: "whatsapp", label: "WhatsApp", category: "communication", default_scopes: ["messages.draft", "contacts.approved"] },
  { app_id: "spotify", label: "Spotify", category: "media", default_scopes: ["playback.control"] },
  { app_id: "google_home", label: "Google Home", category: "smart_home", default_scopes: ["home.devices.control"] },
  { app_id: "alexa", label: "Amazon Alexa", category: "smart_home", default_scopes: ["alexa.smart_home"] },
  { app_id: "smart_life", label: "Smart Life / Tuya", category: "smart_home", default_scopes: ["switches.control", "sensors.read"] },
  { app_id: "google_fit", label: "Google Fit", category: "health", default_scopes: ["activity.read", "heart_rate.read"] },
  { app_id: "apple_health", label: "Apple Health", category: "health", default_scopes: ["vitals.export_sync"] },
  { app_id: "maps", label: "Google Maps", category: "navigation", default_scopes: ["maps.links"] },
  { app_id: "drive", label: "Google Drive", category: "cloud", default_scopes: ["drive.backups"] },
];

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

function defaultConnectedApps(): Record<ConnectedAppId, ConnectedAppRecord> {
  const out = {} as Record<ConnectedAppId, ConnectedAppRecord>;
  for (const item of CONNECTED_APP_CATALOG) {
    out[item.app_id] = {
      app_id: item.app_id,
      label: item.label,
      category: item.category,
      connected: false,
      mode: "not_connected",
      status_label: "Not connected",
      scopes: [],
      linked_at: null,
    };
  }
  return out;
}

function defaultHealthVitals(): HealthVitalsRecord {
  return {
    heart_rate_bpm: null,
    spo2_pct: null,
    steps: null,
    sleep_hours: null,
    temp_c: null,
    emergency_contact: "",
    emergency_phone: "",
    non_diagnostic_note:
      "Software wellness log only — NOT a medical diagnosis. Consult a qualified clinician for symptoms or emergencies.",
    updated_at: null,
  };
}

function defaultHomeControlSlot(state: string, requiresPin: boolean): HomeControlSlot {
  return {
    state,
    mode: "not_connected",
    status_label: "Not connected",
    requires_pin: requiresPin,
    updated_at: null,
    last_note: "No Home Hub linked to this account yet. No action was executed.",
  };
}

function defaultHomeAutomation(): HomeAutomationState {
  return {
    welcome_home_enabled: true,
    home_wifi_ssid: "",
    home_lat: null,
    home_lon: null,
    inverter_status: "not_connected",
    inverter_pct: null,
    last_welcome_home_at: null,
    controls: {
      door: defaultHomeControlSlot("locked", true),
      light: defaultHomeControlSlot("off", false),
      ac: defaultHomeControlSlot("off", false),
      garage: defaultHomeControlSlot("closed", true),
      camera: defaultHomeControlSlot("standby", true),
    },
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
    pin_configured: false,
    active_browsers: [],
    permissions: defaultPermissions(),
    family_opt_ins: {},
    synced_memories: [],
    synced_tasks: [],
    synced_reminders: [],
    synced_projects: [],
    synced_chats: [],
    connected_apps: defaultConnectedApps(),
    my_apps: [],
    hub_status: {
      linked: false,
      platform: "Raspberry Pi / Mini-PC",
      protocols: ["WiFi", "Zigbee", "Matter"],
      last_seen: null,
    },
    wearable_status: {
      connected: false,
      mode: "disconnected",
      no_phone_needed: true,
      devices: [],
      last_seen: null,
    },
    health_vitals: defaultHealthVitals(),
    home_automation: defaultHomeAutomation(),
    last_synced_at: null,
  };
}

export function normalizeDevicePlatform(raw?: string): DevicePlatform {
  const low = (raw || "").toLowerCase();
  if (/(android|pixel|samsung|galaxy|xiaomi|redmi|tecno|infinix)/i.test(low)) return "android";
  if (/(ios|iphone|ipad.*phone|apple_phone)/i.test(low)) return "ios";
  if (/(tablet|ipad|tab\b)/i.test(low)) return "tablet";
  if (/(watch|wearos|apple\s*watch)/i.test(low)) return "watch";
  if (/(mac|macos|macbook|darwin|imac)/i.test(low)) return "mac";
  if (/(win|windows|pc|desktop|laptop|linux)/i.test(low)) return "windows";
  return "other";
}

function hashPin(pin: string, saltHex: string): string {
  return crypto.scryptSync(pin, saltHex, 32).toString("hex");
}

function verifyPinHash(pin: string, saltHex: string, expectedHex: string): boolean {
  const derived = Buffer.from(hashPin(pin, saltHex), "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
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

export class MongoPersistenceManager implements CoreBrainMirrorAdapter {
  private readonly persistPath: string;
  private readonly devicesPersistPath: string;
  private readonly sessionSecret: Buffer;
  private client: MongoClient | null = null;
  private db: Db | null = null;
  private collection: Collection<OwnerAccountState> | null = null;
  private devicesCollection: Collection<BoundDeviceRecord> | null = null;
  private coreUsersCol: Collection<CoreUserRawRow> | null = null;
  private coreProfilesCol: Collection<CoreUserProfileRawRow> | null = null;
  private coreDevicesCol: Collection<CoreUserDeviceRawRow> | null = null;
  private coreTurnsCol: Collection<CoreConversationTurnRawRow> | null = null;
  private coreMyAppsCol: Collection<CoreMyAppPermissionRawRow> | null = null;
  private coreSessionStateCol: Collection<CoreSessionStateRawRow> | null = null;
  private coreLinkCodesCol: Collection<CoreDeviceLinkCodeRawRow> | null = null;
  private coreUserSettingsCol: Collection<CoreUserSettingsRawRow> | null = null;
  private lastMirrorAt: string | null = null;
  private lastHydrateAt: string | null = null;
  private state: OwnerAccountState;
  private devicesMap = new Map<string, BoundDeviceRecord>();
  private mongoConnected = false;
  private mongoLastError: string | null = null;
  private connectPromise: Promise<void> | null = null;
  private readonly suiteQueuePath: string;
  private suiteWriteQueue: Array<{
    op: "upsert" | "delete";
    collection: string;
    key: string;
    doc?: Record<string, unknown>;
    queued_at: string;
  }> = [];

  constructor(
    stateDir: string,
    private readonly mongoUri = (process.env.MONGODB_URI || "").trim()
  ) {
    this.persistPath = path.join(stateDir, "account.json");
    this.devicesPersistPath = path.join(stateDir, "devices.json");
    this.suiteQueuePath = path.join(stateDir, "mongo_suite_queue.json");
    this.loadSuiteQueue();
    const envSecret = (process.env.MINDSCAPE_SESSION_SECRET || "").trim();
    this.sessionSecret = envSecret
      ? crypto.createHash("sha256").update(envSecret).digest()
      : crypto.randomBytes(32);
    this.state = this.loadLocalAccount();
    this.loadLocalDevices();
    const envPin = (process.env.MINDSCAPE_OWNER_PIN || "").trim();
    if (envPin && !this.state.pin_configured) {
      const salt = crypto.randomBytes(16).toString("hex");
      this.state.owner_pin_salt = salt;
      this.state.owner_pin_hash = hashPin(envPin, salt);
      this.state.pin_configured = true;
    }
  }

  private mergeState(parsed?: Partial<OwnerAccountState>): OwnerAccountState {
    const base = createInitialAccountState();
    const mergedApps = { ...base.connected_apps };
    if (parsed?.connected_apps && typeof parsed.connected_apps === "object") {
      for (const app of CONNECTED_APP_CATALOG) {
        const incoming = parsed.connected_apps[app.app_id];
        if (incoming && typeof incoming === "object") {
          mergedApps[app.app_id] = {
            ...mergedApps[app.app_id],
            ...incoming,
            app_id: app.app_id,
          };
        }
      }
    }
    const baseHome = base.home_automation;
    const incHome = parsed?.home_automation;
    return {
      ...base,
      ...(parsed || {}),
      account_id: "owner_primary",
      single_account_locked: true,
      permissions: {
        ...defaultPermissions(),
        ...(parsed?.permissions || {}),
      },
      family_opt_ins: parsed?.family_opt_ins || {},
      active_browsers: Array.isArray(parsed?.active_browsers)
        ? parsed.active_browsers.slice(-12)
        : [],
      synced_memories: Array.isArray(parsed?.synced_memories)
        ? parsed.synced_memories.filter((m) => {
            if (!m || typeof m.key !== "string") return false;
            const kLow = m.key.trim().toLowerCase();
            const catLow = String(m.category || "").trim().toLowerCase();
            if (catLow === "voice" || catLow === "voice_correction" || kLow.startsWith("voice_correction_")) {
              return false;
            }
            if (isOperationalMemoryKey(m.key, m.category)) return true;
            return validateCanonicalFact(m.key, m.value).ok;
          })
        : [],
      synced_tasks: Array.isArray(parsed?.synced_tasks)
        ? parsed.synced_tasks.filter((t) => t && typeof t.title === "string" && !isPollutedScheduleTitle(t.title))
        : [],
      synced_reminders: Array.isArray(parsed?.synced_reminders)
        ? parsed.synced_reminders.filter((r) => r && typeof r.title === "string" && !isPollutedScheduleTitle(r.title))
        : [],
      synced_projects: Array.isArray(parsed?.synced_projects)
        ? parsed.synced_projects.slice(0, 30)
        : [],
      synced_chats: Array.isArray(parsed?.synced_chats)
        ? parsed.synced_chats.slice(-80)
        : [],
      connected_apps: mergedApps,
      my_apps: Array.isArray(parsed?.my_apps) ? parsed.my_apps.slice(0, 40) : [],
      hub_status: {
        ...base.hub_status,
        ...(parsed?.hub_status || {}),
        protocols: Array.isArray(parsed?.hub_status?.protocols)
          ? parsed.hub_status.protocols
          : base.hub_status.protocols,
      },
      wearable_status: {
        ...base.wearable_status,
        ...(parsed?.wearable_status || {}),
        devices: Array.isArray(parsed?.wearable_status?.devices)
          ? parsed.wearable_status.devices
          : [],
      },
      health_vitals: {
        ...base.health_vitals,
        ...(parsed?.health_vitals || {}),
      },
      home_automation: {
        ...baseHome,
        ...(incHome || {}),
        controls: {
          door: { ...baseHome.controls.door, ...(incHome?.controls?.door || {}) },
          light: { ...baseHome.controls.light, ...(incHome?.controls?.light || {}) },
          ac: { ...baseHome.controls.ac, ...(incHome?.controls?.ac || {}) },
          garage: { ...baseHome.controls.garage, ...(incHome?.controls?.garage || {}) },
          camera: { ...baseHome.controls.camera, ...(incHome?.controls?.camera || {}) },
        },
      },
    };
  }

  private loadLocalAccount(): OwnerAccountState {
    try {
      if (fs.existsSync(this.persistPath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.persistPath, "utf-8")
        ) as Partial<OwnerAccountState>;
        return this.mergeState(parsed);
      }
    } catch {
      // fall through to fresh account state
    }
    const fresh = createInitialAccountState();
    this.saveLocalAccount(fresh);
    return fresh;
  }

  private loadLocalDevices(): void {
    try {
      if (fs.existsSync(this.devicesPersistPath)) {
        const parsed = JSON.parse(
          fs.readFileSync(this.devicesPersistPath, "utf-8")
        ) as BoundDeviceRecord[];
        if (Array.isArray(parsed)) {
          for (const d of parsed) {
            if (d && typeof d.device_id === "string" && d.device_id.trim()) {
              this.devicesMap.set(d.device_id.toLowerCase(), {
                ...d,
                online: false, // On cold start, WS sessions must re-connect cleanly
              });
            }
          }
        }
      }
    } catch {
      // ignore malformed devices cache
    }
  }

  private saveLocalAccount(next: OwnerAccountState): void {
    try {
      fs.mkdirSync(path.dirname(this.persistPath), { recursive: true });
      fs.writeFileSync(this.persistPath, JSON.stringify(next, null, 2), "utf-8");
    } catch {
      // ignore disk write errors
    }
  }

  private saveLocalDevices(): void {
    try {
      fs.mkdirSync(path.dirname(this.devicesPersistPath), { recursive: true });
      const list = Array.from(this.devicesMap.values());
      fs.writeFileSync(this.devicesPersistPath, JSON.stringify(list, null, 2), "utf-8");
    } catch {
      // ignore disk write errors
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
          const devCol = db.collection<BoundDeviceRecord>("devices");
          const existing = await col.findOne({ account_id: "owner_primary" });
          if (existing) {
            const { _id: _ignored, ...rest } = existing as OwnerAccountState & {
              _id?: unknown;
            };
            this.state = this.mergeState(rest);
            this.saveLocalAccount(this.state);
          } else {
            await col.updateOne(
              { account_id: "owner_primary" },
              { $set: this.state },
              { upsert: true }
            );
          }
          const existingDevices = await devCol.find({ account_id: "owner_primary" }).limit(50).toArray();
          for (const d of existingDevices) {
            const { _id: _ignoredDev, ...restDev } = d as BoundDeviceRecord & { _id?: unknown };
            if (restDev.device_id) {
              this.devicesMap.set(restDev.device_id.toLowerCase(), {
                ...restDev,
                online: false,
              });
            }
          }
          this.saveLocalDevices();
          this.client = client;
          this.db = db;
          this.collection = col;
          this.devicesCollection = devCol;
          this.coreUsersCol = db.collection<CoreUserRawRow>("core_users");
          this.coreProfilesCol = db.collection<CoreUserProfileRawRow>("core_user_profiles");
          this.coreDevicesCol = db.collection<CoreUserDeviceRawRow>("core_user_devices");
          this.coreTurnsCol = db.collection<CoreConversationTurnRawRow>("core_conversation_turns");
          this.coreMyAppsCol = db.collection<CoreMyAppPermissionRawRow>("core_myapps_permissions");
          this.coreSessionStateCol = db.collection<CoreSessionStateRawRow>("core_session_state");
          this.coreLinkCodesCol = db.collection<CoreDeviceLinkCodeRawRow>("core_device_link_codes");
          this.coreUserSettingsCol = db.collection<CoreUserSettingsRawRow>("core_user_settings");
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

  private async persistDevice(record: BoundDeviceRecord): Promise<void> {
    this.devicesMap.set(record.device_id.toLowerCase(), record);
    this.saveLocalDevices();
    if (this.mongoConnected && this.devicesCollection) {
      try {
        await this.devicesCollection.updateOne(
          { device_id: record.device_id, account_id: record.account_id },
          { $set: record },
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

  hasCustomPin(): boolean {
    return Boolean(this.state.pin_configured && this.state.owner_pin_hash && this.state.owner_pin_salt);
  }

  async setOwnerPin(pin: string): Promise<Record<string, unknown>> {
    const clean = (pin || "").trim();
    if (clean.length < 4 || clean.length > 32) {
      return {
        status: "error",
        message: "Owner PIN must be between 4 and 32 characters.",
      };
    }
    const salt = crypto.randomBytes(16).toString("hex");
    this.state.owner_pin_salt = salt;
    this.state.owner_pin_hash = hashPin(clean, salt);
    this.state.pin_configured = true;
    await this.persist();
    return {
      status: "success",
      pin_configured: true,
      message: "Owner PIN configured securely (scrypt hashed).",
    };
  }

  verifyOwnerPin(pin?: string | null): boolean {
    if (!this.hasCustomPin()) return true;
    const clean = (pin || "").trim();
    if (!clean) return false;
    return verifyPinHash(clean, this.state.owner_pin_salt!, this.state.owner_pin_hash!);
  }

  async loginWithPin(input: {
    pin?: string;
    browser_id?: string;
    label?: string;
    platform?: string;
  }): Promise<Record<string, unknown>> {
    await this.init();
    if (this.hasCustomPin() && !this.verifyOwnerPin(input.pin)) {
      return {
        status: "error",
        code: "INVALID_PIN",
        message: "Invalid owner PIN. Access denied.",
      };
    }
    const res = await this.autoLoginOwner({
      browser_id: input.browser_id,
      label: input.label,
      platform: input.platform,
    });
    return {
      ...res,
      pin_verified: this.hasCustomPin(),
    };
  }

  getPersistenceMode(): "mongodb" | "local_fallback" {
    return this.mongoConnected ? "mongodb" : "local_fallback";
  }

  getCloudBackupStatus(): {
    configured: boolean;
    connected: boolean;
    mode: "mongodb" | "local_fallback";
    last_mirror_at: string | null;
    last_hydrate_at: string | null;
    error_present: boolean;
  } {
    return {
      configured: isValidMongoUri(this.mongoUri),
      connected: this.mongoConnected,
      mode: this.getPersistenceMode(),
      last_mirror_at: this.lastMirrorAt,
      last_hydrate_at: this.lastHydrateAt,
      error_present: Boolean(this.mongoLastError),
    };
  }

  getDb(): Db | null {
    return this.mongoConnected ? this.db : null;
  }

  isMongoConnected(): boolean {
    return this.mongoConnected && Boolean(this.db);
  }

  async ensureMongoReady(): Promise<boolean> {
    if (!isValidMongoUri(this.mongoUri)) return false;
    if (this.mongoConnected && this.db) return true;
    const res = await this.init();
    return res.mode === "mongodb" && Boolean(this.db);
  }

  private stripMongoId<T extends object>(doc: T & { _id?: unknown }): T {
    const { _id: _ignored, ...rest } = doc;
    return rest as T;
  }

  async hydrateCoreBrainSnapshot(): Promise<CoreBrainCloudSnapshot | null> {
    if (!isValidMongoUri(this.mongoUri)) return null;
    const initRes = await this.init();
    if (
      initRes.mode !== "mongodb" ||
      !this.coreUsersCol ||
      !this.coreProfilesCol ||
      !this.coreDevicesCol ||
      !this.coreTurnsCol ||
      !this.coreMyAppsCol ||
      !this.coreSessionStateCol
    ) {
      return null;
    }
    try {
      const [users, user_profiles, user_devices, conversation_turns, myapps_permissions, session_states, device_link_codes, user_settings] =
        await Promise.all([
          this.coreUsersCol.find({}).limit(20).toArray(),
          this.coreProfilesCol.find({}).limit(20).toArray(),
          this.coreDevicesCol.find({}).limit(100).toArray(),
          this.coreTurnsCol.find({}).sort({ id: -1 }).limit(300).toArray(),
          this.coreMyAppsCol.find({}).limit(100).toArray(),
          this.coreSessionStateCol.find({}).limit(100).toArray(),
          this.coreLinkCodesCol
            ? this.coreLinkCodesCol.find({ used: 0, expires_at_ms: { $gte: Date.now() } }).limit(100).toArray()
            : Promise.resolve([]),
          this.coreUserSettingsCol ? this.coreUserSettingsCol.find({}).limit(50).toArray() : Promise.resolve([]),
        ]);
      this.lastHydrateAt = new Date().toISOString();
      return {
        users: users.map((u) => this.stripMongoId(u)),
        user_profiles: user_profiles.map((p) => this.stripMongoId(p)),
        user_devices: user_devices.map((d) => this.stripMongoId(d)),
        conversation_turns: conversation_turns.reverse().map((t) => this.stripMongoId(t)),
        myapps_permissions: myapps_permissions.map((m) => this.stripMongoId(m)),
        session_states: session_states.map((s) => this.stripMongoId(s)),
        device_link_codes: device_link_codes.map((lc) => this.stripMongoId(lc)),
        user_settings: user_settings.map((st) => this.stripMongoId(st)),
      };
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  private async ensureCoreMongoReady(): Promise<boolean> {
    if (!isValidMongoUri(this.mongoUri)) return false;
    if (this.mongoConnected && this.coreUsersCol) return true;
    const res = await this.init();
    return res.mode === "mongodb" && Boolean(this.coreUsersCol);
  }

  async mirrorUser(row: CoreUserRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreUsersCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreUsersCol.updateOne(
        { user_id: row.user_id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorUserProfile(row: CoreUserProfileRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreProfilesCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreProfilesCol.updateOne(
        { user_id: row.user_id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorUserDevice(row: CoreUserDeviceRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreDevicesCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreDevicesCol.updateOne(
        { device_id: row.device_id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorSessionState(row: CoreSessionStateRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreSessionStateCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreSessionStateCol.updateOne(
        { user_id: row.user_id, session_id: row.session_id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorConversationTurn(row: CoreConversationTurnRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreTurnsCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreTurnsCol.updateOne(
        { id: row.id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorMyAppPermission(row: CoreMyAppPermissionRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreMyAppsCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreMyAppsCol.updateOne(
        { user_id: String(row.user_id || ""), app_id: row.app_id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async deleteMyAppPermission(appId: string, userId = ""): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreMyAppsCol) return;
    try {
      await this.coreMyAppsCol.deleteOne({ user_id: String(userId || ""), app_id: String(appId) });
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorLinkCode(row: CoreDeviceLinkCodeRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreLinkCodesCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreLinkCodesCol.updateOne(
        { code: row.code },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async consumeLinkCode(code: string): Promise<CoreDeviceLinkCodeRawRow | null> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreLinkCodesCol) return null;
    try {
      const clean = String(code || "").replace(/\D+/g, "").slice(0, 6);
      if (clean.length !== 6) return null;
      const doc = await this.coreLinkCodesCol.findOneAndUpdate(
        { code: clean, used: 0, expires_at_ms: { $gte: Date.now() } },
        { $set: { used: 1 } },
        { returnDocument: "after" }
      );
      this.lastMirrorAt = new Date().toISOString();
      return doc ? this.stripMongoId(doc) : null;
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  async deleteExpiredLinkCodes(nowMs: number): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreLinkCodesCol) return;
    try {
      await this.coreLinkCodesCol.deleteMany({
        $or: [{ expires_at_ms: { $lt: nowMs } }, { used: 1 }],
      });
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async mirrorUserSettings(row: CoreUserSettingsRawRow): Promise<void> {
    if (!(await this.ensureCoreMongoReady()) || !this.coreUserSettingsCol) return;
    try {
      assertSafeMongoValue(row);
      await this.coreUserSettingsCol.updateOne(
        { user_id: row.user_id },
        { $set: row },
        { upsert: true }
      );
      this.lastMirrorAt = new Date().toISOString();
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  getPublicStatus(): Record<string, unknown> {
    const devices = this.listDevices();
    return {
      status: "success",
      account_id: this.state.account_id,
      owner_name: this.state.owner_name,
      team: this.state.team,
      single_account_locked: true,
      pin_configured: this.hasCustomPin(),
      persistence_mode: this.getPersistenceMode(),
      mongodb_configured: isValidMongoUri(this.mongoUri),
      devices_collection: "devices",
      active_browser_count: this.state.active_browsers.length,
      bound_device_count: devices.length,
      online_device_count: devices.filter((d) => d.online).length,
      permissions: { ...this.state.permissions },
      family_opt_in_count: Object.values(this.state.family_opt_ins).filter(
        (f) => f.opted_in
      ).length,
      synced_memory_count: this.state.synced_memories.length,
      synced_task_count: this.state.synced_tasks.length,
      synced_reminder_count: this.state.synced_reminders.length,
      synced_project_count: this.state.synced_projects.length,
      synced_chat_count: this.state.synced_chats.length,
      connected_app_count: Object.values(this.state.connected_apps).filter((a) => a.connected).length,
      last_login_at: this.state.last_login_at,
      last_synced_at: this.state.last_synced_at,
      mongodb_status: this.getMongoSetupStatus(),
      ...(this.mongoLastError ? { sync_note: "Local cache active; MongoDB unreachable." } : {}),
    };
  }

  private loadSuiteQueue(): void {
    if (!fs.existsSync(this.suiteQueuePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.suiteQueuePath, "utf-8"));
      if (Array.isArray(parsed)) {
        this.suiteWriteQueue = parsed.slice(-5000);
      }
    } catch {
      this.suiteWriteQueue = [];
    }
  }

  private saveSuiteQueue(): void {
    try {
      fs.mkdirSync(path.dirname(this.suiteQueuePath), { recursive: true });
      fs.writeFileSync(this.suiteQueuePath, JSON.stringify(this.suiteWriteQueue, null, 2), "utf-8");
    } catch {
      // ignore local queue write errors
    }
  }

  getMongoSetupStatus(): {
    status: "connected" | "missing_uri" | "unreachable";
    uri_configured: boolean;
    queued_suite_writes: number;
    last_error: string | null;
    setup_hint: string | null;
  } {
    const uriOk = isValidMongoUri(this.mongoUri);
    if (this.mongoConnected && this.db) {
      return {
        status: "connected",
        uri_configured: true,
        queued_suite_writes: this.suiteWriteQueue.length,
        last_error: null,
        setup_hint: null,
      };
    }
    if (!uriOk) {
      return {
        status: "missing_uri",
        uri_configured: false,
        queued_suite_writes: this.suiteWriteQueue.length,
        last_error: this.mongoLastError,
        setup_hint:
          "Set MONGODB_URI (mongodb+srv://... or mongodb://...) in environment variables (and optionally MONGODB_DB_NAME) to enable MongoDB as primary durable persistence.",
      };
    }
    return {
      status: "unreachable",
      uri_configured: true,
      queued_suite_writes: this.suiteWriteQueue.length,
      last_error: this.mongoLastError || "Connection not established.",
      setup_hint:
        "Verify MONGODB_URI credentials, network allowlist, and cluster availability. Writes are queued locally and will sync once reachable.",
    };
  }

  async nextMongoSequence(counterName: string, minFloor = 0): Promise<number | null> {
    if (!this.mongoConnected || !this.db) return null;
    try {
      const countersCol = this.db.collection<{ _id: string; seq: number }>("counters");
      if (minFloor > 0) {
        await countersCol.updateOne(
          { _id: counterName },
          { $max: { seq: Math.floor(minFloor) } },
          { upsert: true }
        );
      }
      const res = await countersCol.findOneAndUpdate(
        { _id: counterName },
        { $inc: { seq: 1 } },
        { upsert: true, returnDocument: "after" }
      );
      const val = Number((res as { seq?: number } | null)?.seq);
      return Number.isFinite(val) && val > 0 ? val : null;
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
      return null;
    }
  }

  async setMongoSequenceFloor(counterName: string, floor: number): Promise<void> {
    if (!this.mongoConnected || !this.db || !Number.isFinite(floor) || floor <= 0) return;
    try {
      const countersCol = this.db.collection<{ _id: string; seq: number }>("counters");
      await countersCol.updateOne(
        { _id: counterName },
        { $max: { seq: Math.floor(floor) } },
        { upsert: true }
      );
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
    }
  }

  async readAllMongoCounters(): Promise<Record<string, number>> {
    if (!this.mongoConnected || !this.db) return {};
    try {
      const rows = await this.db
        .collection<{ _id: string; seq: number }>("counters")
        .find({})
        .toArray();
      const out: Record<string, number> = {};
      for (const r of rows) {
        if (r?._id && Number.isFinite(Number(r.seq))) {
          out[String(r._id)] = Number(r.seq);
        }
      }
      return out;
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
      return {};
    }
  }

  async upsertSuiteDoc(collectionName: string, key: string, doc: Record<string, unknown>): Promise<boolean> {
    const cleanCol = collectionName.replace(/[^a-zA-Z0-9_]/g, "");
    const cleanKey = String(key || "").trim();
    if (!cleanCol || !cleanKey) return false;
    const payload = { ...doc, _suite_key: cleanKey, _synced_at: new Date().toISOString() };
    if (this.mongoConnected && this.db) {
      try {
        await this.db.collection(cleanCol).updateOne(
          { _suite_key: cleanKey },
          { $set: payload },
          { upsert: true }
        );
        return true;
      } catch (err) {
        this.mongoConnected = false;
        this.mongoLastError = err instanceof Error ? err.message : String(err);
      }
    }
    this.suiteWriteQueue.push({
      op: "upsert",
      collection: cleanCol,
      key: cleanKey,
      doc: payload,
      queued_at: new Date().toISOString(),
    });
    if (this.suiteWriteQueue.length > 5000) this.suiteWriteQueue = this.suiteWriteQueue.slice(-5000);
    this.saveSuiteQueue();
    return false;
  }

  async deleteSuiteDoc(collectionName: string, key: string): Promise<boolean> {
    const cleanCol = collectionName.replace(/[^a-zA-Z0-9_]/g, "");
    const cleanKey = String(key || "").trim();
    if (!cleanCol || !cleanKey) return false;
    if (this.mongoConnected && this.db) {
      try {
        await this.db.collection(cleanCol).deleteOne({ _suite_key: cleanKey });
        return true;
      } catch (err) {
        this.mongoConnected = false;
        this.mongoLastError = err instanceof Error ? err.message : String(err);
      }
    }
    this.suiteWriteQueue.push({
      op: "delete",
      collection: cleanCol,
      key: cleanKey,
      queued_at: new Date().toISOString(),
    });
    if (this.suiteWriteQueue.length > 5000) this.suiteWriteQueue = this.suiteWriteQueue.slice(-5000);
    this.saveSuiteQueue();
    return false;
  }

  async readSuiteCollection(collectionName: string): Promise<Array<Record<string, unknown>>> {
    if (!this.mongoConnected || !this.db) return [];
    const cleanCol = collectionName.replace(/[^a-zA-Z0-9_]/g, "");
    if (!cleanCol) return [];
    try {
      const docs = await this.db.collection(cleanCol).find({}).limit(5000).toArray();
      return docs.map((d) => {
        const { _id: _ignoredId, _suite_key: _ignoredKey, _synced_at: _ignoredTs, ...rest } = d as Record<string, unknown>;
        return rest;
      });
    } catch (err) {
      this.mongoLastError = err instanceof Error ? err.message : String(err);
      return [];
    }
  }

  async flushSuiteQueue(): Promise<{ flushed: number; remaining: number; connected: boolean }> {
    if (this.suiteWriteQueue.length === 0) {
      return { flushed: 0, remaining: 0, connected: this.mongoConnected && Boolean(this.db) };
    }
    if (!this.mongoConnected || !this.db) {
      await this.init();
    }
    if (!this.mongoConnected || !this.db) {
      return { flushed: 0, remaining: this.suiteWriteQueue.length, connected: false };
    }
    let flushed = 0;
    const failed: typeof this.suiteWriteQueue = [];
    for (const item of this.suiteWriteQueue) {
      try {
        if (item.op === "upsert" && item.doc) {
          await this.db.collection(item.collection).updateOne(
            { _suite_key: item.key },
            { $set: item.doc },
            { upsert: true }
          );
        } else if (item.op === "delete") {
          await this.db.collection(item.collection).deleteOne({ _suite_key: item.key });
        }
        flushed++;
      } catch (err) {
        this.mongoLastError = err instanceof Error ? err.message : String(err);
        failed.push(item);
      }
    }
    this.suiteWriteQueue = failed;
    this.saveSuiteQueue();
    return { flushed, remaining: failed.length, connected: this.mongoConnected };
  }

  async autoLoginOwner(input?: {
    browser_id?: string;
    label?: string;
    platform?: string;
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

    if (input?.platform || input?.browser_id) {
      await this.registerOrUpdateDevice({
        device_id: browserId,
        platform: normalizeDevicePlatform(input?.platform || label),
        label,
        capabilities: ["camera", "mic", "audio_output", "hud_overlay", "indexeddb_mirror"],
        online: true,
        permission_granted: true,
      });
    }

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

  async registerOrUpdateDevice(input: {
    device_id: string;
    owner_id?: string;
    platform?: string;
    label?: string;
    capabilities?: string[];
    online?: boolean;
    permission_granted?: boolean;
    battery_pct?: number | null;
    storage_free_gb?: number | null;
  }): Promise<BoundDeviceRecord> {
    assertSafeMongoValue(input);
    const cleanId = input.device_id
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .slice(0, 48);
    const now = new Date().toISOString();
    const existing = this.devicesMap.get(cleanId);
    const requestedOwner = input.owner_id ? String(input.owner_id).trim().slice(0, 80) : "";
    if (
      existing &&
      requestedOwner &&
      existing.account_id &&
      existing.account_id !== "owner_primary" &&
      existing.account_id !== requestedOwner
    ) {
      throw new Error("Device ID is already registered to a different owner.");
    }
    const resolvedOwner = requestedOwner || existing?.account_id || "owner_primary";
    const record: BoundDeviceRecord = {
      device_id: cleanId || `device_${crypto.randomBytes(3).toString("hex")}`,
      account_id: resolvedOwner,
      platform: normalizeDevicePlatform(input.platform || existing?.platform || input.label),
      label: ((input.label || existing?.label || cleanId).trim() || cleanId).slice(0, 64),
      capabilities: Array.isArray(input.capabilities)
        ? input.capabilities.slice(0, 20).map((c) => String(c).slice(0, 40))
        : existing?.capabilities || [],
      online: input.online !== undefined ? Boolean(input.online) : existing?.online ?? true,
      permission_granted:
        input.permission_granted !== undefined
          ? Boolean(input.permission_granted)
          : existing?.permission_granted ?? true,
      battery_pct:
        typeof input.battery_pct === "number"
          ? Math.max(0, Math.min(100, Math.round(input.battery_pct)))
          : existing?.battery_pct ?? null,
      storage_free_gb:
        typeof input.storage_free_gb === "number"
          ? Number(input.storage_free_gb.toFixed(2))
          : existing?.storage_free_gb ?? null,
      registered_at: existing?.registered_at || now,
      last_seen: now,
    };
    await this.persistDevice(record);
    return record;
  }

  async markDeviceOffline(deviceId: string): Promise<void> {
    const key = deviceId.trim().toLowerCase();
    const existing = this.devicesMap.get(key);
    if (!existing) return;
    await this.persistDevice({
      ...existing,
      online: false,
      last_seen: new Date().toISOString(),
    });
  }

  listDevices(): BoundDeviceRecord[] {
    return Array.from(this.devicesMap.values()).map((d) => ({
      ...d,
      capabilities: [...d.capabilities],
    }));
  }

  async renameDevice(
    deviceId: string,
    ownerId: string,
    newLabel: string
  ): Promise<{ ok: boolean; device?: BoundDeviceRecord; error?: string; statusCode?: number }> {
    assertSafeMongoValue({ deviceId, ownerId, newLabel });
    const key = deviceId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 48);
    const existing = this.devicesMap.get(key);
    if (!existing) {
      return { ok: false, statusCode: 404, error: `Device '${key}' not found.` };
    }
    if (
      existing.account_id &&
      existing.account_id !== "owner_primary" &&
      ownerId &&
      existing.account_id !== ownerId
    ) {
      return { ok: false, statusCode: 403, error: "Access denied: device belongs to another owner." };
    }
    const cleanLabel = newLabel.trim().slice(0, 64);
    if (!cleanLabel) {
      return { ok: false, statusCode: 400, error: "New device label/name is required." };
    }
    const updated: BoundDeviceRecord = {
      ...existing,
      label: cleanLabel,
      last_seen: new Date().toISOString(),
    };
    await this.persistDevice(updated);
    return { ok: true, device: updated };
  }

  async removeDevice(
    deviceId: string,
    ownerId: string
  ): Promise<{ ok: boolean; removed?: BoundDeviceRecord; error?: string; statusCode?: number }> {
    assertSafeMongoValue({ deviceId, ownerId });
    const key = deviceId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 48);
    const existing = this.devicesMap.get(key);
    if (!existing) {
      return { ok: false, statusCode: 404, error: `Device '${key}' not found.` };
    }
    if (
      existing.account_id &&
      existing.account_id !== "owner_primary" &&
      ownerId &&
      existing.account_id !== ownerId
    ) {
      return { ok: false, statusCode: 403, error: "Access denied: device belongs to another owner." };
    }
    this.devicesMap.delete(key);
    this.saveLocalDevices();
    if (this.mongoConnected && this.devicesCollection) {
      try {
        await this.devicesCollection.deleteOne({ device_id: existing.device_id });
      } catch (err) {
        this.mongoConnected = false;
        this.mongoLastError = err instanceof Error ? err.message : String(err);
      }
    }
    return { ok: true, removed: existing };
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

  getConnectedApps(): ConnectedAppRecord[] {
    return CONNECTED_APP_CATALOG.map((c) => ({
      ...this.state.connected_apps[c.app_id],
      scopes: [...(this.state.connected_apps[c.app_id]?.scopes || [])],
    }));
  }

  isAppConnected(appId: ConnectedAppId): boolean {
    return Boolean(this.state.connected_apps[appId]?.connected);
  }

  async connectApp(input: {
    app_id: string;
    account_label?: string;
    token?: string;
    scopes?: string[];
  }): Promise<Record<string, unknown>> {
    assertSafeMongoValue(input);
    const norm = input.app_id.trim().toLowerCase() as ConnectedAppId;
    const catalogItem = CONNECTED_APP_CATALOG.find((c) => c.app_id === norm);
    if (!catalogItem) {
      return { status: "error", message: `Unsupported connected app '${input.app_id}'.` };
    }
    const rawToken = (input.token || "").trim();
    const maskedHint = rawToken
      ? `tok_***${rawToken.slice(-4)}`
      : `oauth_${crypto.randomBytes(2).toString("hex")}_verified`;
    const now = new Date().toISOString();
    const record: ConnectedAppRecord = {
      app_id: norm,
      label: catalogItem.label,
      category: catalogItem.category,
      connected: true,
      mode: "oauth_token",
      status_label: "Connected (Owner Authorized)",
      account_label: (input.account_label || this.state.owner_name).trim().slice(0, 64),
      masked_hint: maskedHint,
      scopes:
        Array.isArray(input.scopes) && input.scopes.length > 0
          ? input.scopes.slice(0, 12).map((s) => String(s).slice(0, 48))
          : [...catalogItem.default_scopes],
      linked_at: now,
    };
    this.state.connected_apps[norm] = record;
    await this.persist();
    return {
      status: "success",
      app: record,
      apps: this.getConnectedApps(),
    };
  }

  async disconnectApp(appId: string): Promise<Record<string, unknown>> {
    const norm = appId.trim().toLowerCase() as ConnectedAppId;
    const catalogItem = CONNECTED_APP_CATALOG.find((c) => c.app_id === norm);
    if (!catalogItem) {
      return { status: "error", message: `Unsupported connected app '${appId}'.` };
    }
    this.state.connected_apps[norm] = {
      app_id: norm,
      label: catalogItem.label,
      category: catalogItem.category,
      connected: false,
      mode: "not_connected",
      status_label: "Not connected",
      scopes: [],
      linked_at: null,
    };
    await this.persist();
    return {
      status: "success",
      app: this.state.connected_apps[norm],
      apps: this.getConnectedApps(),
    };
  }

  listMyApps(): CustomMyAppRecord[] {
    return (this.state.my_apps || []).map((a) => ({ ...a }));
  }

  async addMyApp(input: {
    name: string;
    category?: string;
    endpoint?: string;
  }): Promise<Record<string, unknown>> {
    assertSafeMongoValue(input);
    const rawName = String(input.name || "").trim().slice(0, 64);
    if (!rawName) {
      return { status: "error", message: "App name is required." };
    }
    if (/\b(?:siri|gemini|alexa|google\s+assistant|cortana|bixby)\b/i.test(rawName)) {
      return {
        status: "blocked",
        code: "DISALLOWED_ASSISTANT_APP",
        message: "MyApps only accepts user-owned apps — Siri, Gemini, and Alexa cannot be added or delegated.",
      };
    }
    const appId =
      rawName.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "") ||
      `app_${crypto.randomBytes(2).toString("hex")}`;
    const existing = this.state.my_apps.find((a) => a.app_id === appId);
    const rec: CustomMyAppRecord = {
      app_id: appId,
      name: rawName,
      category: String(input.category || "custom").trim().slice(0, 32) || "custom",
      ...(input.endpoint ? { endpoint: String(input.endpoint).trim().slice(0, 180) } : {}),
      connected: true,
      added_at: existing?.added_at || new Date().toISOString(),
    };
    this.state.my_apps = [rec, ...this.state.my_apps.filter((a) => a.app_id !== appId)].slice(0, 40);
    await this.persist();
    return {
      status: "success",
      app: rec,
      my_apps: this.listMyApps(),
    };
  }

  async removeMyApp(appIdOrName: string): Promise<Record<string, unknown>> {
    const clean = String(appIdOrName || "").trim().toLowerCase();
    const before = this.state.my_apps.length;
    this.state.my_apps = this.state.my_apps.filter(
      (a) => a.app_id.toLowerCase() !== clean && a.name.toLowerCase() !== clean
    );
    const removed = this.state.my_apps.length < before;
    if (removed) {
      await this.persist();
    }
    return {
      status: removed ? "success" : "not_found",
      access_revoked: removed,
      removed_id: clean,
      my_apps: this.listMyApps(),
      message: removed
        ? `Removed '${appIdOrName}' from MyApps — access revoked immediately.`
        : `No custom app matched '${appIdOrName}'.`,
    };
  }

  getHubStatus(): HubDeviceStatus & { connected: boolean; status_label: string } {
    const linked = Boolean(this.state.hub_status?.linked);
    return {
      ...this.state.hub_status,
      connected: linked,
      status_label: linked ? `Connected (${this.state.hub_status?.platform || "Raspberry Pi / Mini-PC"})` : "Not connected yet.",
      protocols: [...(this.state.hub_status?.protocols || ["WiFi", "Zigbee", "Matter"])],
    };
  }

  async setHubStatus(input: {
    linked: boolean;
    platform?: string;
    host?: string;
  }): Promise<HubDeviceStatus & { connected: boolean; status_label: string }> {
    assertSafeMongoValue(input);
    this.state.hub_status = {
      ...this.state.hub_status,
      linked: Boolean(input.linked),
      platform: (input.platform || this.state.hub_status.platform || "Raspberry Pi / Mini-PC").trim().slice(0, 48),
      host: input.host ? input.host.trim().slice(0, 120) : this.state.hub_status.host,
      last_seen: input.linked ? new Date().toISOString() : null,
    };
    await this.persist();
    return this.getHubStatus();
  }

  getWearableStatus(): WearableLinkStatus & { standalone: boolean; status_label: string } {
    const connected = Boolean(this.state.wearable_status?.connected);
    return {
      ...this.state.wearable_status,
      standalone: true,
      status_label: connected
        ? `Connected (${this.state.wearable_status?.mode || "bluetooth"})`
        : "Not connected yet.",
      devices: [...(this.state.wearable_status?.devices || [])],
    };
  }

  async setWearableStatus(input: {
    connected: boolean;
    mode?: "bluetooth" | "lte_wifi_standalone" | "disconnected";
    devices?: string[];
  }): Promise<WearableLinkStatus & { standalone: boolean; status_label: string }> {
    assertSafeMongoValue(input);
    const mode = input.connected
      ? input.mode && input.mode !== "disconnected"
        ? input.mode
        : "bluetooth"
      : "disconnected";
    this.state.wearable_status = {
      connected: Boolean(input.connected),
      mode,
      no_phone_needed: true,
      devices: Array.isArray(input.devices) ? input.devices.slice(0, 8).map(String) : this.state.wearable_status.devices,
      last_seen: input.connected ? new Date().toISOString() : null,
    };
    await this.persist();
    return this.getWearableStatus();
  }

  getVitals(): HealthVitalsRecord & { warnings: string[] } {
    const v = { ...this.state.health_vitals };
    const warnings: string[] = [];
    if (typeof v.heart_rate_bpm === "number" && (v.heart_rate_bpm > 120 || v.heart_rate_bpm < 45)) {
      warnings.push(`Heart rate trend (${v.heart_rate_bpm} bpm) is outside typical resting range (45–120 bpm). Trend note only (no diagnosis) — please see doctor.`);
    }
    if (typeof v.spo2_pct === "number" && v.spo2_pct < 92) {
      warnings.push(`SpO2 trend (${v.spo2_pct}%) is low (<92%). Trend note only (no diagnosis) — re-check sensor fit and see doctor promptly.`);
    }
    if (typeof v.temp_c === "number" && (v.temp_c >= 38.0 || v.temp_c <= 35.0)) {
      warnings.push(`Body temperature trend (${v.temp_c}°C) is outside normal baseline (35.1–37.9°C). Trend note only (no diagnosis) — see doctor if persistent.`);
    }
    return { ...v, warnings };
  }

  async updateVitals(input: Partial<HealthVitalsRecord>): Promise<HealthVitalsRecord & { warnings: string[] }> {
    assertSafeMongoValue(input);
    const cur = this.state.health_vitals;
    this.state.health_vitals = {
      ...cur,
      heart_rate_bpm: typeof input.heart_rate_bpm === "number" ? input.heart_rate_bpm : cur.heart_rate_bpm,
      spo2_pct: typeof input.spo2_pct === "number" ? input.spo2_pct : cur.spo2_pct,
      steps: typeof input.steps === "number" ? input.steps : cur.steps,
      sleep_hours: typeof input.sleep_hours === "number" ? input.sleep_hours : cur.sleep_hours,
      temp_c: typeof input.temp_c === "number" ? input.temp_c : cur.temp_c,
      emergency_contact:
        typeof input.emergency_contact === "string"
          ? input.emergency_contact.trim().slice(0, 64)
          : cur.emergency_contact,
      emergency_phone:
        typeof input.emergency_phone === "string"
          ? input.emergency_phone.trim().slice(0, 32)
          : cur.emergency_phone,
      non_diagnostic_note: cur.non_diagnostic_note,
      updated_at: new Date().toISOString(),
    };
    await this.persist();
    return this.getVitals();
  }

  getHomeSimulation(hasLiveSmartHomeBridge = false): HomeAutomationState & {
    linked_smart_home_apps: string[];
    aggregate_battery_pct: number | null;
  } {
    const linkedApps = (["google_home", "alexa", "smart_life"] as ConnectedAppId[])
      .filter((id) => this.isAppConnected(id))
      .map((id) => this.state.connected_apps[id].label);
    const devicesWithBattery = this.listDevices().filter(
      (d) => typeof d.battery_pct === "number"
    );
    const aggBattery =
      devicesWithBattery.length > 0
        ? Math.round(
            devicesWithBattery.reduce((sum, d) => sum + (d.battery_pct || 0), 0) /
              devicesWithBattery.length
          )
        : null;
    const h = this.state.home_automation;
    return {
      ...h,
      controls: {
        door: { ...h.controls.door },
        light: { ...h.controls.light },
        ac: { ...h.controls.ac },
        garage: { ...h.controls.garage },
        camera: { ...h.controls.camera },
      },
      inverter_status:
        linkedApps.length > 0 || hasLiveSmartHomeBridge ? h.inverter_status : "not_connected",
      linked_smart_home_apps: linkedApps,
      aggregate_battery_pct: aggBattery,
    };
  }

  async controlHomeSlot(input: {
    target: "door" | "light" | "ac" | "garage" | "camera" | "welcome_home" | "inverter";
    action: string;
    confirmed?: boolean;
    pin?: string;
    has_live_bridge?: boolean;
    wifi_ssid?: string;
    distance_m?: number;
  }): Promise<Record<string, unknown>> {
    assertSafeMongoValue(input);
    const linkedSmartHome =
      Boolean(input.has_live_bridge) ||
      Boolean(this.state.hub_status?.linked) ||
      this.isAppConnected("google_home") ||
      this.isAppConnected("alexa") ||
      this.isAppConnected("smart_life");

    const mode: "connected_bridge" | "not_connected" = linkedSmartHome
      ? "connected_bridge"
      : "not_connected";
    const honestyBadge = linkedSmartHome
      ? "Executed via connected smart home integration"
      : "Not connected";
    const now = new Date().toISOString();

    if (input.target === "welcome_home") {
      this.state.home_automation.last_welcome_home_at = now;
      if (input.wifi_ssid) {
        this.state.home_automation.home_wifi_ssid = input.wifi_ssid.trim().slice(0, 48);
      }
      const distSuffix = typeof input.distance_m === "number" ? ` (within ${Math.round(input.distance_m)}m)` : "";
      this.state.home_automation.controls.light = {
        ...this.state.home_automation.controls.light,
        state: linkedSmartHome ? "on" : "off",
        mode,
        status_label: honestyBadge,
        updated_at: now,
        last_note: `${honestyBadge}: Welcome Home lights -> on${distSuffix}.`,
      };
      this.state.home_automation.controls.ac = {
        ...this.state.home_automation.controls.ac,
        state: linkedSmartHome ? "on" : "off",
        mode,
        status_label: honestyBadge,
        updated_at: now,
        last_note: `${honestyBadge}: Welcome Home AC -> on${distSuffix}.`,
      };
      const pinValid = !this.hasCustomPin() || this.verifyOwnerPin(input.pin);
      const canUnlockDoor = Boolean(input.confirmed) && pinValid && linkedSmartHome;
      if (canUnlockDoor) {
        this.state.home_automation.controls.door = {
          ...this.state.home_automation.controls.door,
          state: "unlocked",
          mode,
          status_label: honestyBadge,
          updated_at: now,
          last_note: `${honestyBadge}: Welcome Home front door unlocked (PIN + voice confirmed).`,
        };
      }
      await this.persist();
      const firstLine = linkedSmartHome
        ? "Connected Hub active: Welcome home Sir — lights ON, AC ON" +
          (canUnlockDoor ? ", door UNLOCKED." : " (door unlock awaits PIN + voice confirm).")
        : "Not connected yet. Link a Pi/Mini-PC Hub or Smart Home integration first before physical lights, AC, or door unlock can execute.";
      return {
        status: linkedSmartHome ? "success" : "not_connected",
        target: "welcome_home",
        mode,
        hardware_connected: linkedSmartHome,
        status_label: honestyBadge,
        actions_requested: ["lights:on", "ac:on", "door:unlock"],
        door_unlocked: canUnlockDoor,
        requires_pin_and_voice_confirm: !canUnlockDoor,
        message: firstLine,
        home: this.getHomeSimulation(linkedSmartHome),
      };
    }

    if (input.target === "inverter") {
      const pctMatch = input.action.match(/\d{1,3}/);
      if (pctMatch) {
        this.state.home_automation.inverter_pct = Math.max(0, Math.min(100, Number(pctMatch[0])));
      }
      this.state.home_automation.inverter_status = linkedSmartHome ? "online" : "not_connected";
      await this.persist();
      return {
        status: "success",
        target: "inverter",
        mode,
        status_label: honestyBadge,
        message: `${honestyBadge}: Inverter power manager updated.`,
        home: this.getHomeSimulation(linkedSmartHome),
      };
    }

    const slot = this.state.home_automation.controls[input.target];
    if (!slot) {
      return { status: "error", message: `Unknown home control target '${input.target}'.` };
    }

    if (slot.requires_pin) {
      if (!input.confirmed) {
        return {
          status: "confirmation_required",
          requires_confirmation: true,
          target: input.target,
          mode,
          status_label: honestyBadge,
          message: `Confirmation & PIN check required before changing '${input.target}' (${honestyBadge}).`,
        };
      }
      if (this.hasCustomPin() && !this.verifyOwnerPin(input.pin)) {
        return {
          status: "error",
          code: "INVALID_PIN",
          message: `Owner PIN verification failed for '${input.target}'.`,
        };
      }
    }

    const cleanAction = (input.action || "toggle").trim().toLowerCase().slice(0, 32);
    this.state.home_automation.controls[input.target] = {
      ...slot,
      state: cleanAction,
      mode,
      status_label: honestyBadge,
      updated_at: now,
      last_note: `${honestyBadge}: ${input.target} set to '${cleanAction}'.`,
    };
    await this.persist();
    return {
      status: "success",
      target: input.target,
      state: cleanAction,
      mode,
      status_label: honestyBadge,
      message: `${honestyBadge}: ${input.target} -> ${cleanAction}.`,
      home: this.getHomeSimulation(linkedSmartHome),
    };
  }

  async appendSyncedChat(entry: Omit<SyncedChatRecord, "id" | "created_at"> & { id?: string; created_at?: string }): Promise<SyncedChatRecord> {
    assertSafeMongoValue(entry);
    const rec: SyncedChatRecord = {
      id: entry.id || `chat_${Date.now().toString(36)}_${crypto.randomBytes(2).toString("hex")}`,
      role: entry.role,
      content: String(entry.content || "").slice(0, 4000),
      ...(entry.persona ? { persona: entry.persona } : {}),
      ...(entry.device_id ? { device_id: entry.device_id } : {}),
      created_at: entry.created_at || new Date().toISOString(),
    };
    this.state.synced_chats = [...this.state.synced_chats, rec].slice(-80);
    this.state.last_synced_at = rec.created_at;
    await this.persist();
    return rec;
  }

  getSyncedChats(): SyncedChatRecord[] {
    return this.state.synced_chats.map((c) => ({ ...c }));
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
    this.state.synced_memories = snapshot.memories
      .filter((m) => {
        if (!m || !m.key || String(m.category || "") === "voice" || String(m.category || "") === "voice_correction" || String(m.key).startsWith("voice_correction_")) {
          return false;
        }
        if (isOperationalMemoryKey(m.key, m.category)) return true;
        return validateCanonicalFact(m.key, m.value).ok;
      })
      .slice(0, 400);
    this.state.synced_tasks = snapshot.tasks
      .filter((t) => t && !isPollutedScheduleTitle(t.title || ""))
      .slice(0, 400);
    this.state.synced_reminders = snapshot.reminders
      .filter((r) => r && !isPollutedScheduleTitle(r.title || ""))
      .slice(0, 400);
    if (Array.isArray(snapshot.projects)) {
      const merged = new Map<string, ProjectBuildRecord>();
      for (const proj of [...snapshot.projects, ...this.state.synced_projects]) {
        if (!proj || typeof proj !== "object") continue;
        const key = `${String(proj.filename || "")}::${String(proj.project_name || "").toLowerCase()}`;
        if (!merged.has(key)) merged.set(key, proj);
      }
      this.state.synced_projects = Array.from(merged.values()).slice(0, 30);
    }
    if (Array.isArray(snapshot.chats)) {
      this.state.synced_chats = snapshot.chats.slice(-80);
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
        chats: this.state.synced_chats.length,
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
      chats: this.state.synced_chats.map((c) => ({ ...c })),
    };
  }

  async close(): Promise<void> {
    if (this.client) {
      await this.client.close().catch(() => {});
      this.client = null;
      this.db = null;
      this.collection = null;
      this.devicesCollection = null;
      this.coreUsersCol = null;
      this.coreProfilesCol = null;
      this.coreDevicesCol = null;
      this.coreTurnsCol = null;
      this.coreMyAppsCol = null;
      this.coreSessionStateCol = null;
      this.coreLinkCodesCol = null;
      this.coreUserSettingsCol = null;
      this.mongoConnected = false;
    }
  }
}
