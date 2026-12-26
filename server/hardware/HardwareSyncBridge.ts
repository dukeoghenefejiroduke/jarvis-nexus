import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import cron, { type ScheduledTask } from "node-cron";

import { engineHealthTracker } from "../../src/engineHealth.js";
import {
  compileHologramContract,
  type HolographicOutputContract,
} from "../../src/hologramCompiler.js";
import type { MongoPersistenceManager } from "../../src/mongoPersistence.js";
import { isPublicDemo } from "../../src/security.js";
import type { ReminderStore, TaskStore } from "../../src/stores.js";
import type { WizeyWebSocketBridgeHub } from "../../src/wsBridge.js";
import type {
  CoreBrainMemory,
  MyAppAccessLevel,
} from "../core/CoreBrainMemory.js";

export interface HubDeviceTelemetryItem {
  device_id: string;
  label?: string;
  protocol?: "wifi" | "zigbee" | "matter" | string;
  status?: string;
  power_w?: number;
  latency_ms?: number;
  anomaly_score?: number;
}

export interface HubTelemetryInput {
  hub_id?: string;
  protocol?: string;
  devices?: HubDeviceTelemetryItem[];
  network_anomaly?: boolean;
  packet_loss_pct?: number;
  anomaly_reason?: string;
}

export interface WearableSyncInput {
  device_id?: string;
  mode?: "bluetooth" | "lte_wifi_standalone" | string;
  heart_rate_bpm?: number;
  spo2_pct?: number;
  hrv_ms?: number;
  sleep_hours?: number;
  steps?: number;
  fatigue_score?: number;
  battery_pct?: number;
}

export interface PendingMyAppConfirmation {
  confirmation_id: string;
  app_id: string;
  app_name: string;
  action: string;
  payload: Record<string, unknown>;
  gatekeeper: "K.E.V.I.N.";
  created_at: string;
  status: "pending" | "approved" | "denied";
}

export interface ProactiveHologramAlert {
  alert_id: string;
  trigger: "network_anomaly" | "biometric_fatigue" | "scheduled_cron" | "myapps_ask_first";
  severity: "info" | "warning" | "critical";
  hologram: HolographicOutputContract;
  created_at: string;
}

export interface DeviceCapabilityFlags {
  torch_supported?: boolean;
  mqtt_entity_linked?: boolean;
  rtsp_configured?: boolean;
}

export interface PreFlightCheckResult {
  ready: boolean;
  reason: string;
  targetLabel: string;
  deviceId: string | null;
  bridgeSource: "websocket_bridge" | "http_polling_queue" | "smart_home_bridge" | "unlinked";
  missingCapability?: "torch_supported" | "mqtt_entity_linked" | "rtsp_configured" | "device_offline" | "device_unlinked";
}

export interface BoundDeviceTelemetryRecord {
  device_id: string;
  owner_id?: string;
  platform: string;
  label: string;
  device_number?: number;
  capabilities: string[];
  capability_flags?: DeviceCapabilityFlags;
  online: boolean;
  last_seen_at: string;
  battery: {
    level_pct: number | null;
    charging: boolean | null;
  };
  network: {
    online: boolean;
    effective_type: string;
    rtt_ms: number | null;
    downlink_mbps?: number | null;
  };
  storage: {
    quota_mb: number | null;
    usage_mb: number | null;
    pct_used: number | null;
  };
}

export interface QueuedDeviceCommand {
  request_id: string;
  type: "DEVICE_COMMAND";
  owner_id?: string;
  target: string;
  device_id: string;
  command: string;
  action: string;
  value?: unknown;
  params?: Record<string, unknown>;
  created_at: string;
  expires_at_ms: number;
  delivered: boolean;
}

export interface QueuedCommandAckResult {
  request_id: string;
  device_id: string;
  ok: boolean;
  message: string;
  data?: Record<string, unknown>;
  acked_at: string;
}

const FORBIDDEN_ASSISTANT_BRIDGE_RX = /\b(?:siri|google\s+gemini|gemini\s+assistant|amazon\s+alexa|alexa)\b/i;

function sanitizeDeviceKey(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/^bound_device[/:_-]+/i, "")
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 48);
}

function normalizePlatformAlias(raw?: string, fallback?: string): string {
  const hay = `${raw || ""} ${fallback || ""}`.toLowerCase();
  if (/\bandroid\b/.test(hay) || hay.startsWith("android")) return "android";
  if (/\b(?:ios|iphone|ipad)\b/.test(hay)) return hay.includes("ipad") ? "tablet" : "ios";
  if (/\b(?:windows|win32|win64|pc|desktop|laptop|workstation)\b/.test(hay)) return "windows";
  if (/\b(?:mac|macos|macbook|imac|darwin)\b/.test(hay)) return "mac";
  if (/\b(?:watch|wearos)\b/.test(hay)) return "watch";
  if (/\btablet\b/.test(hay)) return "tablet";
  if (/\bphone|mobile\b/.test(hay)) return "android";
  return sanitizeDeviceKey(raw || "web") || "web";
}

function clampPct(v: unknown): number | null {
  if (typeof v !== "number" || !Number.isFinite(v)) return null;
  return Math.max(0, Math.min(100, Math.round(v)));
}

function udevMatchByQuery<
  T extends { device_id: string; display_label: string; platform: string; device_number: number }
>(udevs: T[], query: string): T | null {
  const q = query.toLowerCase().trim();
  if (!q) return null;
  const exact = udevs.find(
    (d) => d.device_id.toLowerCase() === q || d.display_label.toLowerCase() === q
  );
  if (exact) return exact;
  if (/\b(?:android|phone|mobile)\b/.test(q)) {
    return udevs.find((d) => d.platform.toLowerCase().includes("android")) || null;
  }
  if (/\b(?:windows|pc|laptop|desktop)\b/.test(q)) {
    return udevs.find((d) => d.platform.toLowerCase().includes("win")) || null;
  }
  return udevs.find((d) => `${d.device_id} ${d.display_label} ${d.platform}`.toLowerCase().includes(q)) || null;
}

export class HardwareSyncBridge {
  private readonly coreMemory: CoreBrainMemory;
  private readonly wsHub: WizeyWebSocketBridgeHub;
  private readonly mongoPersistence: MongoPersistenceManager;
  private readonly taskStore?: TaskStore;
  private readonly reminderStore?: ReminderStore;
  private readonly broadcastSse?: (eventName: string, data: Record<string, unknown>) => void;
  private readonly pendingConfirmations = new Map<string, PendingMyAppConfirmation>();
  private readonly alertHistory: ProactiveHologramAlert[] = [];
  private readonly boundDevices = new Map<string, BoundDeviceTelemetryRecord>();
  private readonly commandQueue = new Map<string, QueuedDeviceCommand[]>();
  private readonly commandAckResults = new Map<string, QueuedCommandAckResult>();
  private readonly commandAckWaiters = new Map<
    string,
    { resolve: (res: QueuedCommandAckResult) => void; timer: NodeJS.Timeout }
  >();
  private cronTask: ScheduledTask | null = null;
  private latestHubTelemetry: Record<string, unknown> = { connected: false, devices: [] };
  private latestWearableSync: Record<string, unknown> = { connected: false };

  constructor(deps: {
    coreMemory: CoreBrainMemory;
    wsHub: WizeyWebSocketBridgeHub;
    mongoPersistence: MongoPersistenceManager;
    taskStore?: TaskStore;
    reminderStore?: ReminderStore;
    broadcastSse?: (eventName: string, data: Record<string, unknown>) => void;
    enableCronSchedule?: boolean;
    cronExpression?: string;
  }) {
    this.coreMemory = deps.coreMemory;
    this.wsHub = deps.wsHub;
    this.mongoPersistence = deps.mongoPersistence;
    this.taskStore = deps.taskStore;
    this.reminderStore = deps.reminderStore;
    this.broadcastSse = deps.broadcastSse;

    if (deps.enableCronSchedule) {
      const expr = deps.cronExpression || "*/15 * * * *";
      this.cronTask = cron.schedule(expr, () => {
        void this.triggerScheduledCronCheck("cron_interval");
      });
    }
  }

  getAlertHistory(limit = 20): ProactiveHologramAlert[] {
    return this.alertHistory.slice(-limit);
  }

  getPendingConfirmations(): PendingMyAppConfirmation[] {
    return Array.from(this.pendingConfirmations.values()).filter((p) => p.status === "pending");
  }

  getSnapshot(userId = "") {
    const cleanOwner = String(userId || "").trim() || undefined;
    return {
      hub: this.latestHubTelemetry,
      wearable: this.latestWearableSync,
      bound_devices: this.listBoundDevices(cleanOwner),
      hardware_states: this.coreMemory.listHardwareStates(userId),
      myapps_permissions: this.coreMemory.listMyAppPermissions(userId),
      pending_confirmations: this.getPendingConfirmations(),
      recent_alerts: this.getAlertHistory(10),
    };
  }

  private persistBoundDeviceRecord(rec: BoundDeviceTelemetryRecord): void {
    this.boundDevices.set(rec.device_id, rec);
    this.coreMemory.upsertHardwareState({
      deviceId: rec.device_id,
      source: "bound_device",
      label: rec.label,
      protocol: rec.platform,
      status: rec.online ? "online" : "offline",
      metrics: {
        ...(rec.owner_id ? { owner_id: rec.owner_id } : {}),
        platform: rec.platform,
        device_number: rec.device_number,
        battery: rec.battery,
        battery_pct: rec.battery.level_pct,
        charging: rec.battery.charging,
        network: rec.network,
        storage: rec.storage,
        capabilities: rec.capabilities,
        capability_flags: rec.capability_flags || {},
        last_seen_at: rec.last_seen_at,
      },
    });
  }

  listBoundDevices(ownerId?: string): BoundDeviceTelemetryRecord[] {
    const cleanOwner = ownerId ? String(ownerId).trim() : "";
    return Array.from(this.boundDevices.values())
      .filter((d) => (!cleanOwner ? true : d.owner_id === cleanOwner))
      .map((d) => ({
        ...d,
        capabilities: [...d.capabilities],
        ...(d.capability_flags ? { capability_flags: { ...d.capability_flags } } : {}),
        battery: { ...d.battery },
        network: { ...d.network },
        storage: { ...d.storage },
      }));
  }

  clearPendingCommandsForDevice(deviceId: string): number {
    const cleanId = sanitizeDeviceKey(deviceId);
    if (!cleanId) return 0;
    let cleared = 0;
    const direct = this.commandQueue.get(cleanId);
    if (direct) {
      cleared += direct.length;
      this.commandQueue.delete(cleanId);
    }
    for (const [key, list] of this.commandQueue.entries()) {
      const remaining = list.filter((c) => c.device_id !== cleanId);
      if (remaining.length !== list.length) {
        cleared += list.length - remaining.length;
        if (remaining.length === 0) this.commandQueue.delete(key);
        else this.commandQueue.set(key, remaining);
      }
    }
    return cleared;
  }

  registerBoundDevice(input: {
    deviceId: string;
    ownerId?: string;
    platform?: string;
    label?: string;
    deviceNumber?: number;
    capabilities?: string[];
    capabilityFlags?: DeviceCapabilityFlags;
    online?: boolean;
    telemetry?: Record<string, unknown>;
  }): BoundDeviceTelemetryRecord | null {
    const cleanId = sanitizeDeviceKey(input.deviceId);
    if (!cleanId) return null;
    const existing = this.boundDevices.get(cleanId);
    const ownerId = input.ownerId ? String(input.ownerId).trim() : existing?.owner_id;
    const platform = normalizePlatformAlias(input.platform || existing?.platform, `${cleanId} ${input.label || ""}`);
    const now = new Date().toISOString();
    if (existing && !existing.online && input.online !== false) {
      this.clearPendingCommandsForDevice(cleanId);
    }
    const record: BoundDeviceTelemetryRecord = {
      device_id: cleanId,
      ...(ownerId ? { owner_id: ownerId } : {}),
      platform,
      device_number: input.deviceNumber ?? existing?.device_number,
      label: (input.label || existing?.label || `${platform.toUpperCase()} (${cleanId})`).slice(0, 64),
      capabilities: Array.isArray(input.capabilities)
        ? input.capabilities.slice(0, 20).map((c) => String(c).slice(0, 32))
        : existing?.capabilities || [],
      capability_flags: {
        ...(existing?.capability_flags || {}),
        ...(input.capabilityFlags || {}),
      },
      online: input.online !== undefined ? Boolean(input.online) : true,
      last_seen_at: now,
      battery: existing?.battery || { level_pct: null, charging: null },
      network: existing?.network || { online: true, effective_type: "unknown", rtt_ms: null },
      storage: existing?.storage || { quota_mb: null, usage_mb: null, pct_used: null },
    };
    this.persistBoundDeviceRecord(record);
    if (input.telemetry && typeof input.telemetry === "object") {
      return this.updateBoundDeviceTelemetry(cleanId, {
        ...input.telemetry,
        ...(ownerId ? { owner_id: ownerId } : {}),
        platform,
        label: record.label,
      });
    }
    return record;
  }

  markBoundDeviceOffline(deviceId: string): void {
    const cleanId = sanitizeDeviceKey(deviceId);
    if (!cleanId) return;
    this.clearPendingCommandsForDevice(cleanId);
    const existing = this.boundDevices.get(cleanId);
    if (!existing) return;
    this.persistBoundDeviceRecord({
      ...existing,
      online: false,
      last_seen_at: new Date().toISOString(),
    });
  }

  updateBoundDeviceTelemetry(
    deviceId: string,
    payload: Record<string, unknown>
  ): BoundDeviceTelemetryRecord | null {
    const cleanId = sanitizeDeviceKey(deviceId);
    if (!cleanId) return null;
    const existing = this.boundDevices.get(cleanId);
    const platform = normalizePlatformAlias(
      typeof payload.platform === "string" ? payload.platform : existing?.platform,
      `${cleanId} ${typeof payload.label === "string" ? payload.label : existing?.label || ""}`
    );
    const battRaw = (payload.battery && typeof payload.battery === "object"
      ? payload.battery
      : null) as Record<string, unknown> | null;
    const levelCandidate =
      battRaw?.level_pct !== undefined
        ? battRaw.level_pct
        : payload.battery_pct !== undefined
          ? payload.battery_pct
          : undefined;
    const chargingCandidate =
      typeof battRaw?.charging === "boolean"
        ? battRaw.charging
        : typeof payload.charging === "boolean"
          ? payload.charging
          : undefined;

    const netRaw = (payload.network && typeof payload.network === "object"
      ? payload.network
      : null) as Record<string, unknown> | null;
    const storRaw = (payload.storage && typeof payload.storage === "object"
      ? payload.storage
      : null) as Record<string, unknown> | null;

    const levelPct =
      levelCandidate !== undefined
        ? clampPct(Number(levelCandidate))
        : existing?.battery.level_pct ?? null;
    const charging =
      chargingCandidate !== undefined ? chargingCandidate : existing?.battery.charging ?? null;

    const netOnline =
      typeof netRaw?.online === "boolean"
        ? netRaw.online
        : typeof payload.online === "boolean"
          ? payload.online
          : existing?.network.online ?? true;
    const effectiveType =
      typeof netRaw?.effective_type === "string"
        ? netRaw.effective_type.slice(0, 24)
        : typeof payload.effective_type === "string"
          ? payload.effective_type.slice(0, 24)
          : existing?.network.effective_type || "unknown";
    const rttRaw =
      typeof netRaw?.rtt_ms === "number" && Number.isFinite(netRaw.rtt_ms)
        ? Math.max(0, Math.round(netRaw.rtt_ms))
        : typeof payload.rtt_ms === "number" && Number.isFinite(payload.rtt_ms)
          ? Math.max(0, Math.round(payload.rtt_ms))
          : existing?.network.rtt_ms ?? null;
    const downlinkRaw =
      typeof netRaw?.downlink_mbps === "number" && Number.isFinite(netRaw.downlink_mbps)
        ? Math.round(netRaw.downlink_mbps * 10) / 10
        : existing?.network.downlink_mbps ?? null;

    const rawFlags = (payload.capability_flags && typeof payload.capability_flags === "object"
      ? payload.capability_flags
      : null) as Record<string, unknown> | null;
    const mergedFlags: DeviceCapabilityFlags = {
      ...(existing?.capability_flags || {}),
      ...(typeof rawFlags?.torch_supported === "boolean"
        ? { torch_supported: rawFlags.torch_supported }
        : typeof payload.torch_supported === "boolean"
          ? { torch_supported: payload.torch_supported }
          : {}),
      ...(typeof rawFlags?.mqtt_entity_linked === "boolean"
        ? { mqtt_entity_linked: rawFlags.mqtt_entity_linked }
        : typeof payload.mqtt_entity_linked === "boolean"
          ? { mqtt_entity_linked: payload.mqtt_entity_linked }
          : {}),
      ...(typeof rawFlags?.rtsp_configured === "boolean"
        ? { rtsp_configured: rawFlags.rtsp_configured }
        : typeof payload.rtsp_configured === "boolean"
          ? { rtsp_configured: payload.rtsp_configured }
          : {}),
    };

    const nextOwnerId =
      typeof payload.owner_id === "string" && payload.owner_id.trim()
        ? payload.owner_id.trim()
        : existing?.owner_id;
    const record: BoundDeviceTelemetryRecord = {
      device_id: cleanId,
      ...(nextOwnerId ? { owner_id: nextOwnerId } : {}),
      platform,
      device_number: existing?.device_number,
      label:
        typeof payload.label === "string" && payload.label.trim()
          ? payload.label.trim().slice(0, 64)
          : existing?.label || `${platform.toUpperCase()} (${cleanId})`,
      capabilities: Array.isArray(payload.capabilities)
        ? payload.capabilities.slice(0, 20).map((c) => String(c).slice(0, 32))
        : existing?.capabilities || [],
      capability_flags: mergedFlags,
      online: true,
      last_seen_at: new Date().toISOString(),
      battery: {
        level_pct: levelPct,
        charging,
      },
      network: {
        online: netOnline,
        effective_type: effectiveType,
        rtt_ms: rttRaw,
        downlink_mbps: downlinkRaw,
      },
      storage: {
        quota_mb:
          typeof storRaw?.quota_mb === "number" && Number.isFinite(storRaw.quota_mb)
            ? Math.round(storRaw.quota_mb)
            : existing?.storage.quota_mb ?? null,
        usage_mb:
          typeof storRaw?.usage_mb === "number" && Number.isFinite(storRaw.usage_mb)
            ? Math.round(storRaw.usage_mb * 10) / 10
            : existing?.storage.usage_mb ?? null,
        pct_used:
          typeof storRaw?.pct_used === "number" && Number.isFinite(storRaw.pct_used)
            ? Math.round(storRaw.pct_used * 10) / 10
            : existing?.storage.pct_used ?? null,
      },
    };
    this.persistBoundDeviceRecord(record);
    return record;
  }

  private matchesTargetAlias(rec: { device_id: string; platform: string; label: string }, targetQuery: string): boolean {
    const q = sanitizeDeviceKey(targetQuery);
    if (!q) return false;
    if (rec.device_id.toLowerCase() === q) return true;
    const hay = `${rec.device_id} ${rec.platform} ${rec.label}`.toLowerCase();
    if (q === "android" || q === "phone" || q === "mobile") {
      return rec.platform === "android" || /\b(android|phone|mobile)\b/.test(hay);
    }
    if (q === "ios" || q === "iphone") {
      return rec.platform === "ios" || /\b(ios|iphone)\b/.test(hay);
    }
    if (q === "pc" || q === "windows" || q === "desktop" || q === "laptop" || q === "computer") {
      return rec.platform === "windows" || rec.platform === "mac" || /\b(windows|pc|desktop|laptop|mac|workstation)\b/.test(hay);
    }
    if (q === "mac") return rec.platform === "mac" || /\bmac\b/.test(hay);
    if (q === "tablet" || q === "ipad") return rec.platform === "tablet" || /\b(tablet|ipad)\b/.test(hay);
    if (q === "watch") return rec.platform === "watch" || /\bwatch\b/.test(hay);
    return hay.includes(q);
  }

  getBoundDeviceTelemetry(targetQuery: string, ownerId?: string): BoundDeviceTelemetryRecord | null {
    const cleanOwner = ownerId ? String(ownerId).trim() : "";
    const candidates = Array.from(this.boundDevices.values())
      .filter((d) => (!cleanOwner ? true : d.owner_id === cleanOwner))
      .filter((d) => this.matchesTargetAlias(d, targetQuery))
      .sort((a, b) => {
        const aHasBatt = a.battery.level_pct !== null ? 1 : 0;
        const bHasBatt = b.battery.level_pct !== null ? 1 : 0;
        if (a.online !== b.online) return a.online ? -1 : 1;
        if (aHasBatt !== bHasBatt) return bHasBatt - aHasBatt;
        return b.last_seen_at.localeCompare(a.last_seen_at);
      });
    if (candidates[0]) return { ...candidates[0] };

    // Fallback to persisted CoreBrainMemory records (survives restarts)
    const persisted = this.coreMemory
      .listHardwareStates()
      .filter((h) => h.source === "bound_device")
      .map((h) => {
        const m = h.metrics || {};
        const batt = (m.battery && typeof m.battery === "object"
          ? m.battery
          : {}) as Record<string, unknown>;
        const net = (m.network && typeof m.network === "object"
          ? m.network
          : {}) as Record<string, unknown>;
        const stor = (m.storage && typeof m.storage === "object"
          ? m.storage
          : {}) as Record<string, unknown>;
        return {
          device_id: h.device_id,
          ...(typeof m.owner_id === "string" && m.owner_id ? { owner_id: m.owner_id } : {}),
          platform: String(m.platform || h.protocol || "web"),
          label: h.label,
          capabilities: Array.isArray(m.capabilities) ? m.capabilities.map(String) : [],
          online: h.status === "online",
          last_seen_at: String(m.last_seen_at || h.last_seen_at),
          battery: {
            level_pct:
              typeof batt.level_pct === "number"
                ? batt.level_pct
                : typeof m.battery_pct === "number"
                  ? m.battery_pct
                  : null,
            charging:
              typeof batt.charging === "boolean"
                ? batt.charging
                : typeof m.charging === "boolean"
                  ? m.charging
                  : null,
          },
          network: {
            online: typeof net.online === "boolean" ? net.online : true,
            effective_type: typeof net.effective_type === "string" ? net.effective_type : "unknown",
            rtt_ms: typeof net.rtt_ms === "number" ? net.rtt_ms : null,
            downlink_mbps: typeof net.downlink_mbps === "number" ? net.downlink_mbps : null,
          },
          storage: {
            quota_mb: typeof stor.quota_mb === "number" ? stor.quota_mb : null,
            usage_mb: typeof stor.usage_mb === "number" ? stor.usage_mb : null,
            pct_used: typeof stor.pct_used === "number" ? stor.pct_used : null,
          },
        } satisfies BoundDeviceTelemetryRecord;
      })
      .filter((d) => (!cleanOwner ? true : d.owner_id === cleanOwner))
      .filter((d) => this.matchesTargetAlias(d, targetQuery))
      .sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));

    return persisted[0] || null;
  }

  /**
   * Honest Pre-Flight Gate: Checks live WS/heartbeat status and real capability flags
   * (torch_supported, mqtt_entity_linked, rtsp_configured) BEFORE asking "Confirm?".
   * Returns ready=false with a crisp 1-2 sentence explanation when unlinked or offline.
   */
  runPreFlightCheck(input: {
    userId?: string;
    targetQuery: string;
    action: string;
    smartDeviceLinked?: boolean;
  }): PreFlightCheckResult {
    const q = String(input.targetQuery || "").trim();
    const act = String(input.action || "").trim();
    const hay = `${q} ${act}`.toLowerCase();

    const isTorchReq = /\b(?:torch|flashlight|flash\s*light)\b/.test(hay);
    const isCameraReq = /\b(?:cctv|camera|rtsp|nvr|security\s*cam|surveillance|doorbell\s*cam)\b/.test(hay);
    const isSmartHomeReq =
      /\b(?:ac|air\s*cond(?:itioner)?|thermostat|hvac|tv|television|smart\s*tv|light|lamp|bulb|fan|heater|plug|switch|lock|blinds|garage|curtain|fridge|freezer|socket)\b/.test(
        hay
      );

    // Check explicit Device #N reference if present
    const devNumMatch = q.match(/device\s*#?\s*(\d+)/i);
    let userDeviceMatch = null;
    if (input.userId) {
      const udevs = this.coreMemory.listUserDevices(input.userId);
      if (devNumMatch) {
        const num = Number(devNumMatch[1]);
        userDeviceMatch = udevs.find((d) => d.device_number === num) || null;
      }
      if (!userDeviceMatch) {
        userDeviceMatch =
          udevMatchByQuery(udevs, q) ||
          null;
      }
    }

    const boundMatch =
      (userDeviceMatch && this.boundDevices.get(userDeviceMatch.device_id)) ||
      this.getBoundDeviceTelemetry(userDeviceMatch?.device_id || q, input.userId);
    const wsMatch =
      (userDeviceMatch && this.wsHub?.findTargetDevice(userDeviceMatch.device_id, input.userId)) ||
      this.wsHub?.findTargetDevice(q, input.userId);

    const hwStates = this.coreMemory.listHardwareStates(input.userId || "");
    const hwMatch =
      hwStates.find((h) => h.device_id === userDeviceMatch?.device_id) ||
      hwStates.find((h) =>
        `${h.device_id} ${h.label} ${h.protocol}`.toLowerCase().includes(q.toLowerCase())
      ) ||
      null;

    const targetLabel =
      userDeviceMatch?.display_label ||
      boundMatch?.label ||
      wsMatch?.label ||
      hwMatch?.label ||
      (q || "requested device");
    const resolvedId = userDeviceMatch?.device_id || boundMatch?.device_id || wsMatch?.device_id || hwMatch?.device_id || null;

    if (isCameraReq) {
      const rtspOk =
        Boolean(boundMatch?.capability_flags?.rtsp_configured) ||
        Boolean(userDeviceMatch?.capabilities?.rtsp_configured) ||
        Boolean((hwMatch?.metrics as Record<string, unknown> | undefined)?.rtsp_configured);
      if (!rtspOk) {
        return {
          ready: false,
          reason: `No RTSP camera feed is configured for '${targetLabel}'. Link an RTSP/ONVIF stream in the Connected Hub before requesting camera actions.`,
          targetLabel,
          deviceId: resolvedId,
          bridgeSource: "unlinked",
          missingCapability: "rtsp_configured",
        };
      }
    }

    if (isSmartHomeReq && !isTorchReq) {
      const mqttOk =
        Boolean(input.smartDeviceLinked) ||
        Boolean(boundMatch?.capability_flags?.mqtt_entity_linked) ||
        Boolean(userDeviceMatch?.capabilities?.mqtt_entity_linked) ||
        Boolean((hwMatch?.metrics as Record<string, unknown> | undefined)?.mqtt_entity_linked) ||
        Boolean(wsMatch && wsMatch.capabilities?.includes("smart_home"));
      if (!mqttOk) {
        return {
          ready: false,
          reason: `'${targetLabel}' is not linked via Home Assistant, MQTT, Zigbee, or Matter yet. Connect the smart-home bridge in Connected Hub first so I can control real hardware.`,
          targetLabel,
          deviceId: resolvedId,
          bridgeSource: "unlinked",
          missingCapability: "mqtt_entity_linked",
        };
      }
    }

    if (isTorchReq) {
      const hasLiveLink = Boolean(
        wsMatch || boundMatch?.online || userDeviceMatch?.online
      );
      if (!hasLiveLink) {
        return {
          ready: false,
          reason: `'${targetLabel}' is currently offline or not linked to this session. Open V.I.S.I.O.N. on that phone and reconnect before toggling its flashlight.`,
          targetLabel,
          deviceId: resolvedId,
          bridgeSource: "unlinked",
          missingCapability: "device_offline",
        };
      }
      const explicitTorchFalse =
        boundMatch?.capability_flags?.torch_supported === false ||
        userDeviceMatch?.capabilities?.torch_supported === false;
      if (explicitTorchFalse) {
        return {
          ready: false,
          reason: `'${targetLabel}' reported that camera torch/flashlight control is not supported on this browser or device.`,
          targetLabel,
          deviceId: resolvedId,
          bridgeSource: wsMatch ? "websocket_bridge" : "http_polling_queue",
          missingCapability: "torch_supported",
        };
      }
      return {
        ready: true,
        reason: "Device online and ready for torch command.",
        targetLabel,
        deviceId: resolvedId || "android",
        bridgeSource: wsMatch ? "websocket_bridge" : "http_polling_queue",
      };
    }

    if (wsMatch) {
      return {
        ready: true,
        reason: "Live WebSocket bridge connected.",
        targetLabel,
        deviceId: wsMatch.device_id,
        bridgeSource: "websocket_bridge",
      };
    }

    if (boundMatch?.online || input.smartDeviceLinked || hwMatch?.status === "online") {
      return {
        ready: true,
        reason: "Device online and ready.",
        targetLabel,
        deviceId: resolvedId,
        bridgeSource: input.smartDeviceLinked ? "smart_home_bridge" : "http_polling_queue",
      };
    }

    return {
      ready: false,
      reason: `'${targetLabel}' is not linked or currently offline. Connect it in the Connected Hub before running '${act || "this command"}'.`,
      targetLabel,
      deviceId: resolvedId,
      bridgeSource: "unlinked",
      missingCapability: resolvedId ? "device_offline" : "device_unlinked",
    };
  }

  private pruneExpiredCommands(key: string): QueuedDeviceCommand[] {
    const now = Date.now();
    const list = (this.commandQueue.get(key) || []).filter(
      (c) => !c.delivered && c.expires_at_ms > now
    );
    if (list.length > 0) this.commandQueue.set(key, list);
    else this.commandQueue.delete(key);
    return list;
  }

  enqueueDeviceCommand(input: {
    target: string;
    ownerId?: string;
    deviceId?: string;
    command: string;
    value?: unknown;
    action?: string;
    params?: Record<string, unknown>;
    requestId?: string;
    ttlMs?: number;
  }): QueuedDeviceCommand {
    const targetNorm = normalizePlatformAlias(input.target);
    const key = sanitizeDeviceKey(input.deviceId || targetNorm) || targetNorm;
    const ownerId = input.ownerId ? String(input.ownerId).trim() : this.boundDevices.get(key)?.owner_id;
    const requestId =
      input.requestId || `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    const cmd: QueuedDeviceCommand = {
      request_id: requestId,
      type: "DEVICE_COMMAND",
      ...(ownerId ? { owner_id: ownerId } : {}),
      target: targetNorm,
      device_id: key,
      command: String(input.command || "").trim().slice(0, 48),
      action: String(input.action || input.command || "").trim().slice(0, 48),
      ...(input.value !== undefined ? { value: input.value } : {}),
      ...(input.params ? { params: input.params } : {}),
      created_at: new Date().toISOString(),
      expires_at_ms: Date.now() + (input.ttlMs ?? 120_000),
      delivered: false,
    };
    const existing = this.pruneExpiredCommands(key);
    existing.push(cmd);
    if (existing.length > 50) existing.splice(0, existing.length - 50);
    this.commandQueue.set(key, existing);
    return cmd;
  }

  pollDeviceCommands(deviceIdOrPlatform: string, ownerId?: string): QueuedDeviceCommand[] {
    const cleanId = sanitizeDeviceKey(deviceIdOrPlatform);
    if (!cleanId) return [];
    const devRec = this.boundDevices.get(cleanId);
    const callerOwner = ownerId ? String(ownerId).trim() : devRec?.owner_id || "";
    const out: QueuedDeviceCommand[] = [];
    const seen = new Set<string>();
    const now = Date.now();

    const keysToCheck = [cleanId];
    const platAlias = devRec?.platform ? normalizePlatformAlias(devRec.platform) : "";
    if (platAlias && !keysToCheck.includes(platAlias)) {
      keysToCheck.push(platAlias);
    }

    for (const qKey of keysToCheck) {
      const list = this.commandQueue.get(qKey) || [];
      const kept: QueuedDeviceCommand[] = [];
      for (const cmd of list) {
        if (cmd.delivered || cmd.expires_at_ms <= now) continue;
        if (callerOwner && cmd.owner_id && cmd.owner_id !== callerOwner) {
          kept.push(cmd);
          continue;
        }
        if (cmd.owner_id && !callerOwner) {
          kept.push(cmd);
          continue;
        }
        cmd.delivered = true;
        if (!seen.has(cmd.request_id)) {
          seen.add(cmd.request_id);
          out.push({ ...cmd });
        }
      }
      if (kept.length === 0) this.commandQueue.delete(qKey);
      else this.commandQueue.set(qKey, kept);
    }

    return out;
  }

  ackDeviceCommand(input: {
    request_id: string;
    device_id?: string;
    ok: boolean;
    message?: string;
    data?: Record<string, unknown>;
  }): QueuedCommandAckResult {
    const rec: QueuedCommandAckResult = {
      request_id: String(input.request_id || "").trim(),
      device_id: sanitizeDeviceKey(input.device_id || "unknown") || "unknown",
      ok: Boolean(input.ok),
      message: String(input.message || (input.ok ? "Command executed." : "Command failed.")).slice(0, 300),
      ...(input.data && typeof input.data === "object" ? { data: input.data } : {}),
      acked_at: new Date().toISOString(),
    };
    if (rec.request_id) {
      for (const [k, list] of this.commandQueue.entries()) {
        const remaining = list.filter((c) => c.request_id !== rec.request_id);
        if (remaining.length === 0) this.commandQueue.delete(k);
        else this.commandQueue.set(k, remaining);
      }
      this.commandAckResults.set(rec.request_id, rec);
      if (this.commandAckResults.size > 100) {
        const oldest = this.commandAckResults.keys().next().value;
        if (oldest) this.commandAckResults.delete(oldest);
      }
      const waiter = this.commandAckWaiters.get(rec.request_id);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.commandAckWaiters.delete(rec.request_id);
        waiter.resolve(rec);
      }
    }
    return rec;
  }

  waitForCommandAck(requestId: string, timeoutMs = 4000): Promise<QueuedCommandAckResult | null> {
    const existing = this.commandAckResults.get(requestId);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.commandAckWaiters.delete(requestId);
        resolve(null);
      }, timeoutMs);
      this.commandAckWaiters.set(requestId, { resolve, timer });
    });
  }

  async waitForCommandAckStatus(
    requestId: string,
    timeoutMs = 4000
  ): Promise<{ status: "acknowledged" | "unknown"; ack: QueuedCommandAckResult | null }> {
    const ack = await this.waitForCommandAck(requestId, timeoutMs);
    if (!ack) {
      return { status: "unknown", ack: null };
    }
    return { status: "acknowledged", ack };
  }

  pushProactiveHologramAlert(input: {
    trigger: ProactiveHologramAlert["trigger"];
    severity: ProactiveHologramAlert["severity"];
    agentId: "heimdall" | "ultron" | "tadashi" | "evie" | "miss_minutes" | "wizey";
    userMessage: string;
    spokenResponse: string;
    targetDevice?: string;
    actionName?: string;
    requiresConfirmation?: boolean;
  }): ProactiveHologramAlert {
    const hardwareCount = this.coreMemory.listHardwareStates().filter((h) => h.status === "online").length;
    const contract = compileHologramContract({
      userMessage: input.userMessage,
      spokenResponse: input.spokenResponse,
      agentId: input.agentId,
      hubConnected: Boolean(this.latestHubTelemetry.connected),
      wearableConnected: Boolean(this.latestWearableSync.connected),
      connectedDevicesCount: hardwareCount + (this.wsHub?.getConnectedDevices().length || 0),
    });

    contract.hologramMode = "TELEMETRY_TOPOLOGY";
    contract.hardwareOrAppAction = {
      triggered: true,
      targetAppOrDevice: input.targetDevice || "Local Hardware Mesh",
      action: input.actionName || input.trigger,
      requiresUserConfirmation: Boolean(input.requiresConfirmation),
    };

    const alert: ProactiveHologramAlert = {
      alert_id: `alert_${Date.now().toString(36)}_${crypto.randomBytes(3).toString("hex")}`,
      trigger: input.trigger,
      severity: input.severity,
      hologram: contract,
      created_at: new Date().toISOString(),
    };
    this.alertHistory.push(alert);
    if (this.alertHistory.length > 50) {
      this.alertHistory.splice(0, this.alertHistory.length - 50);
    }

    // Push unsolicited HologramState WebSocket packet + SSE mirror
    this.wsHub?.broadcastSyncEvent("hologram_state", {
      type: "HologramState",
      alert_id: alert.alert_id,
      trigger: alert.trigger,
      severity: alert.severity,
      hologram: contract,
    });
    this.broadcastSse?.("hologram_state", {
      alert_id: alert.alert_id,
      trigger: alert.trigger,
      severity: alert.severity,
      hologram: contract,
    });

    return alert;
  }

  async ingestHubTelemetry(payload: HubTelemetryInput): Promise<{
    hub_id: string;
    devices_updated: number;
    anomaly_detected: boolean;
    proactive_alert?: ProactiveHologramAlert;
  }> {
    const hubId = String(payload.hub_id || "pi5-local-hub").trim().slice(0, 64);
    const devices = Array.isArray(payload.devices) ? payload.devices.slice(0, 32) : [];

    let highAnomalyDevice: HubDeviceTelemetryItem | undefined;
    for (const dev of devices) {
      if (!dev || !dev.device_id) continue;
      this.coreMemory.upsertHardwareState({
        deviceId: dev.device_id,
        source: "local_hub",
        label: dev.label || dev.device_id,
        protocol: dev.protocol || payload.protocol || "zigbee",
        status: dev.status || "online",
        metrics: {
          power_w: dev.power_w ?? 0,
          latency_ms: dev.latency_ms ?? 12,
          anomaly_score: dev.anomaly_score ?? 0,
          hub_id: hubId,
        },
      });
      if ((dev.anomaly_score ?? 0) >= 0.7) {
        highAnomalyDevice = dev;
      }
    }

    this.coreMemory.upsertHardwareState({
      deviceId: hubId,
      source: "local_hub",
      label: `Local Hub (${hubId})`,
      protocol: payload.protocol || "wifi/zigbee/matter",
      status: "online",
      metrics: {
        device_count: devices.length,
        packet_loss_pct: payload.packet_loss_pct ?? 0,
        network_anomaly: Boolean(payload.network_anomaly),
      },
    });

    await this.mongoPersistence.setHubStatus({
      linked: true,
      platform: payload.protocol || "raspberry_pi_matter",
      host: hubId,
    });

    this.latestHubTelemetry = {
      connected: true,
      hub_id: hubId,
      device_count: devices.length,
      packet_loss_pct: payload.packet_loss_pct ?? 0,
      updated_at: new Date().toISOString(),
    };

    const anomalyDetected = Boolean(
      payload.network_anomaly ||
        (typeof payload.packet_loss_pct === "number" && payload.packet_loss_pct >= 20) ||
        highAnomalyDevice
    );

    let proactiveAlert: ProactiveHologramAlert | undefined;
    if (anomalyDetected) {
      const targetId = highAnomalyDevice?.device_id || hubId;
      const reason =
        payload.anomaly_reason ||
        (highAnomalyDevice
          ? `Abnormal anomaly score (${highAnomalyDevice.anomaly_score}) detected on ${targetId}`
          : `Network packet loss (${payload.packet_loss_pct ?? "elevated"}%) detected on ${hubId}`);

      const useUltron = Boolean(highAnomalyDevice && (highAnomalyDevice.anomaly_score ?? 0) >= 0.85);
      proactiveAlert = this.pushProactiveHologramAlert({
        trigger: "network_anomaly",
        severity: "critical",
        agentId: useUltron ? "ultron" : "heimdall",
        userMessage: `Inspect smart home hub network telemetry anomaly on ${targetId}`,
        spokenResponse: `${useUltron ? "U.L.T.R.O.N." : "H.E.I.M.D.A.L.L."} telemetry alert: ${reason}. Confirm quarantine or hub firewall isolation before changing device state.`,
        targetDevice: targetId,
        actionName: "quarantine_or_isolate_node",
        requiresConfirmation: true,
      });
    }

    return {
      hub_id: hubId,
      devices_updated: devices.length,
      anomaly_detected: anomalyDetected,
      proactive_alert: proactiveAlert,
    };
  }

  async ingestWearableSync(payload: WearableSyncInput): Promise<{
    device_id: string;
    fatigue_detected: boolean;
    proactive_alert?: ProactiveHologramAlert;
  }> {
    const devId = String(payload.device_id || "wearable-watch-earbuds").trim().slice(0, 64);
    engineHealthTracker.recordSuccess("wearable", 0);
    this.coreMemory.upsertHardwareState({
      deviceId: devId,
      source: "wearable",
      label: "Wearable Watch + Earbuds",
      protocol: payload.mode || "bluetooth",
      status: "online",
      metrics: {
        heart_rate_bpm: payload.heart_rate_bpm ?? null,
        spo2_pct: payload.spo2_pct ?? null,
        hrv_ms: payload.hrv_ms ?? null,
        sleep_hours: payload.sleep_hours ?? null,
        steps: payload.steps ?? 0,
        fatigue_score: payload.fatigue_score ?? 0,
        battery_pct: payload.battery_pct ?? 100,
      },
    });

    await this.mongoPersistence.setWearableStatus({
      connected: true,
      mode: payload.mode === "lte_wifi_standalone" ? "lte_wifi_standalone" : "bluetooth",
      devices: ["Earbuds", "Watch"],
    });

    this.latestWearableSync = {
      connected: true,
      device_id: devId,
      heart_rate_bpm: payload.heart_rate_bpm,
      spo2_pct: payload.spo2_pct,
      fatigue_score: payload.fatigue_score,
      updated_at: new Date().toISOString(),
    };

    const isAbnormalVitals =
      (typeof payload.spo2_pct === "number" && payload.spo2_pct < 92) ||
      (typeof payload.heart_rate_bpm === "number" && payload.heart_rate_bpm > 125);
    const isFatigue =
      (typeof payload.fatigue_score === "number" && payload.fatigue_score >= 0.75) ||
      (typeof payload.sleep_hours === "number" && payload.sleep_hours < 5) ||
      (typeof payload.hrv_ms === "number" && payload.hrv_ms < 25);

    let proactiveAlert: ProactiveHologramAlert | undefined;
    if (isAbnormalVitals || isFatigue) {
      const specialist = isAbnormalVitals ? "tadashi" : "evie";
      const spoken = isAbnormalVitals
        ? `Watch telemetry shows elevated fatigue/vital trend (HR ${payload.heart_rate_bpm ?? "--"} bpm, SpO2 ${payload.spo2_pct ?? "--"}%). Trend only, no diagnosis — see doctor if abnormal symptoms continue.`
        : `Heads up from wearable sync: fatigue trend detected (${payload.sleep_hours ?? "<5"}h sleep). Want me to lighten your upcoming sprint schedule?`;

      proactiveAlert = this.pushProactiveHologramAlert({
        trigger: "biometric_fatigue",
        severity: isAbnormalVitals ? "critical" : "warning",
        agentId: specialist,
        userMessage: "Analyze wearable biometric fatigue and watch vitals telemetry",
        spokenResponse: spoken,
        targetDevice: devId,
        actionName: "wearable_wellness_checkin",
        requiresConfirmation: false,
      });
    }

    return {
      device_id: devId,
      fatigue_detected: isAbnormalVitals || isFatigue,
      proactive_alert: proactiveAlert,
    };
  }

  evaluateMyAppExecution(input: {
    app_id: string;
    app_name?: string;
    action: string;
    is_write_or_actuation?: boolean;
    payload?: Record<string, unknown>;
  }):
    | {
        status: "allowed" | "blocked" | "confirmation_required";
        gatekeeper: "K.E.V.I.N.";
        app_id: string;
        access_level: MyAppAccessLevel;
        requiresUserConfirmation: boolean;
        confirmation_id?: string;
        message: string;
      } {
    const cleanId = input.app_id.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "_");
    const appLabel = input.app_name || cleanId;

    if (FORBIDDEN_ASSISTANT_BRIDGE_RX.test(appLabel) || FORBIDDEN_ASSISTANT_BRIDGE_RX.test(cleanId)) {
      return {
        status: "blocked",
        gatekeeper: "K.E.V.I.N.",
        app_id: cleanId,
        access_level: "BLOCKED",
        requiresUserConfirmation: true,
        message: `K.E.V.I.N. blocked external assistant bridge '${appLabel}'. MyApps allows owner-authorized apps only.`,
      };
    }

    const perm = this.coreMemory.getMyAppPermission(cleanId, "");
    const accessLevel: MyAppAccessLevel = perm?.access_level || "ASK_FIRST";
    const isWrite =
      input.is_write_or_actuation !== undefined
        ? input.is_write_or_actuation
        : /\b(?:write|delete|lock|unlock|send|turn|toggle|set|create|update|execute|run|dim|arm|disarm)\b/i.test(
            input.action
          );

    if (accessLevel === "BLOCKED") {
      return {
        status: "blocked",
        gatekeeper: "K.E.V.I.N.",
        app_id: cleanId,
        access_level: "BLOCKED",
        requiresUserConfirmation: true,
        message: `K.E.V.I.N. denied '${input.action}': app '${appLabel}' is marked BLOCKED.`,
      };
    }

    if (accessLevel === "READ_ONLY" && isWrite) {
      return {
        status: "blocked",
        gatekeeper: "K.E.V.I.N.",
        app_id: cleanId,
        access_level: "READ_ONLY",
        requiresUserConfirmation: true,
        message: `K.E.V.I.N. blocked write action '${input.action}' because '${appLabel}' is READ_ONLY.`,
      };
    }

    if (accessLevel === "ASK_FIRST" && isWrite) {
      const confirmationId = `conf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
      const record: PendingMyAppConfirmation = {
        confirmation_id: confirmationId,
        app_id: cleanId,
        app_name: appLabel,
        action: input.action,
        payload: input.payload || {},
        gatekeeper: "K.E.V.I.N.",
        created_at: new Date().toISOString(),
        status: "pending",
      };
      this.pendingConfirmations.set(confirmationId, record);

      this.pushProactiveHologramAlert({
        trigger: "myapps_ask_first",
        severity: "warning",
        agentId: "wizey",
        userMessage: `Confirm MyApps action ${input.action} on ${appLabel}`,
        spokenResponse: `K.E.V.I.N. MyApps Gate: '${appLabel}' requires explicit confirmation before executing '${input.action}'.`,
        targetDevice: appLabel,
        actionName: input.action,
        requiresConfirmation: true,
      });

      return {
        status: "confirmation_required",
        gatekeeper: "K.E.V.I.N.",
        app_id: cleanId,
        access_level: "ASK_FIRST",
        requiresUserConfirmation: true,
        confirmation_id: confirmationId,
        message: `K.E.V.I.N. paused '${input.action}' on '${appLabel}' (ASK_FIRST). Confirm on the HUD to proceed.`,
      };
    }

    return {
      status: "allowed",
      gatekeeper: "K.E.V.I.N.",
      app_id: cleanId,
      access_level: accessLevel,
      requiresUserConfirmation: false,
      message: `K.E.V.I.N. authorized '${input.action}' for '${appLabel}'.`,
    };
  }

  resolveMyAppConfirmation(confirmationId: string, approved: boolean): {
    found: boolean;
    record?: PendingMyAppConfirmation;
    message: string;
  } {
    const rec = this.pendingConfirmations.get(confirmationId);
    if (!rec) {
      return { found: false, message: `Confirmation '${confirmationId}' not found.` };
    }
    rec.status = approved ? "approved" : "denied";
    return {
      found: true,
      record: rec,
      message: approved
        ? `K.E.V.I.N. approved execution of '${rec.action}' on '${rec.app_name}'.`
        : `K.E.V.I.N. cancelled '${rec.action}' on '${rec.app_name}'.`,
    };
  }

  async triggerScheduledCronCheck(reason = "scheduled_timer"): Promise<ProactiveHologramAlert> {
    const pendingTasks = this.taskStore ? this.taskStore.listTasks("pending") : [];
    const activeReminders = this.reminderStore ? this.reminderStore.listReminders("pending") : [];
    const now = Date.now();
    const dueSoon = activeReminders.filter((r) => {
      if (!r.due_at) return false;
      const ts = new Date(r.due_at).getTime();
      return Number.isFinite(ts) && ts - now <= 60 * 60 * 1000 && ts >= now - 15 * 60 * 1000;
    });

    const summaryText =
      dueSoon.length > 0
        ? `Hey y'all! MISS MINUTES timer alert: ${dueSoon.length} reminder(s) due soon ("${dueSoon[0].title}") and ${pendingTasks.length} pending task(s).`
        : `Hey y'all! MISS MINUTES scheduled pulse (${reason}): ${pendingTasks.length} pending task(s) and ${activeReminders.length} active reminder(s) tracked.`;

    return this.pushProactiveHologramAlert({
      trigger: "scheduled_cron",
      severity: dueSoon.length > 0 ? "warning" : "info",
      agentId: "miss_minutes",
      userMessage: "Check scheduled tasks, reminders, and timeline pulse",
      spokenResponse: summaryText,
      targetDevice: "MISS MINUTES Timeline Cron",
      actionName: reason,
      requiresConfirmation: false,
    });
  }

  mountRoutes(app: Express): void {
    app.get("/api/hub/telemetry", (_req: Request, res: Response) => {
      res.json({
        status: "success",
        ...this.getSnapshot(),
      });
    });

    app.post("/api/hub/telemetry", async (req: Request, res: Response) => {
      try {
        const result = await this.ingestHubTelemetry((req.body || {}) as HubTelemetryInput);
        res.json({ status: "success", ...result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    app.get("/api/wearable/sync", (_req: Request, res: Response) => {
      res.json({
        status: "success",
        wearable: this.latestWearableSync,
        devices: this.coreMemory.listHardwareStates().filter((h) => h.source === "wearable"),
      });
    });

    app.post("/api/wearable/sync", async (req: Request, res: Response) => {
      try {
        const result = await this.ingestWearableSync((req.body || {}) as WearableSyncInput);
        res.json({ status: "success", ...result });
      } catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
      }
    });

    app.get("/api/myapps/permissions", (_req: Request, res: Response) => {
      res.json({
        status: "success",
        gatekeeper: "K.E.V.I.N.",
        permissions: this.coreMemory.listMyAppPermissions(),
        pending_confirmations: this.getPendingConfirmations(),
      });
    });

    app.post("/api/myapps/permissions", (req: Request, res: Response) => {
      const appId = String(req.body?.app_id || "").trim();
      const appName = String(req.body?.app_name || appId).trim();
      const rawLevel = String(req.body?.access_level || "ASK_FIRST").toUpperCase();
      if (!appId) {
        res.status(400).json({ error: "Missing app_id" });
        return;
      }
      if (FORBIDDEN_ASSISTANT_BRIDGE_RX.test(appName) || FORBIDDEN_ASSISTANT_BRIDGE_RX.test(appId)) {
        res.status(400).json({
          status: "blocked",
          gatekeeper: "K.E.V.I.N.",
          error: "MyApps permits owner-configured apps only (external assistant bridges blocked).",
        });
        return;
      }
      const validLevels: MyAppAccessLevel[] = ["READ_ONLY", "ASK_FIRST", "TRUSTED", "BLOCKED"];
      const accessLevel: MyAppAccessLevel = validLevels.includes(rawLevel as MyAppAccessLevel)
        ? (rawLevel as MyAppAccessLevel)
        : "ASK_FIRST";
      const saved = this.coreMemory.upsertMyAppPermission({
        appId,
        appName,
        accessLevel,
        scopes: Array.isArray(req.body?.scopes) ? req.body.scopes : [],
      });
      res.json({ status: "success", gatekeeper: "K.E.V.I.N.", permission: saved });
    });

    app.post("/api/myapps/permissions/execute", (req: Request, res: Response) => {
      const appId = String(req.body?.app_id || "").trim();
      const action = String(req.body?.action || "").trim();
      if (!appId || !action) {
        res.status(400).json({ error: "app_id and action are required" });
        return;
      }
      const decision = this.evaluateMyAppExecution({
        app_id: appId,
        app_name: req.body?.app_name ? String(req.body.app_name) : undefined,
        action,
        is_write_or_actuation:
          typeof req.body?.is_write === "boolean" ? req.body.is_write : undefined,
        payload: req.body?.payload && typeof req.body.payload === "object" ? req.body.payload : undefined,
      });
      const httpCode = decision.status === "blocked" ? 403 : decision.status === "confirmation_required" ? 202 : 200;
      res.status(httpCode).json(decision);
    });

    app.post("/api/myapps/permissions/confirm", (req: Request, res: Response) => {
      const confirmationId = String(req.body?.confirmation_id || "").trim();
      const approved = Boolean(req.body?.approved);
      if (!confirmationId) {
        res.status(400).json({ error: "confirmation_id is required" });
        return;
      }
      const out = this.resolveMyAppConfirmation(confirmationId, approved);
      if (!out.found) {
        res.status(404).json({ error: out.message });
        return;
      }
      res.json({ status: "success", ...out });
    });

    app.delete("/api/myapps/permissions/:appId", (req: Request, res: Response) => {
      const appId = String(req.params.appId || "").trim();
      const deleted = this.coreMemory.deleteMyAppPermission(appId);
      res.json({ status: "success", deleted, app_id: appId });
    });

    app.post("/api/core/route", async (req: Request, res: Response) => {
      const message = String(req.body?.message || "").trim();
      if (!message) {
        res.status(400).json({ error: "message is required" });
        return;
      }
      const agentId = String(req.body?.agent_id || "vision").trim();
      const sessionId = String(req.body?.session_id || "default").trim();
      const projectionStyle = req.body?.projection_style ? String(req.body.projection_style) : undefined;
      const routed = await this.coreMemory.routeCoreBrainInference({
        userMessage: message,
        agentId,
        sessionId,
        projectionStyle,
      });
      res.json({ status: "success", ...routed });
    });

    app.get("/api/devices/:deviceId/commands", (req: Request, res: Response) => {
      const deviceId = sanitizeDeviceKey(String(req.params.deviceId || ""));
      if (!deviceId) {
        res.status(400).json({ status: "error", message: "Valid deviceId is required." });
        return;
      }
      const commands = this.pollDeviceCommands(deviceId);
      res.json({
        status: "success",
        device_id: deviceId,
        commands,
        count: commands.length,
        timestamp: new Date().toISOString(),
      });
    });

    app.post("/api/devices/:deviceId/commands", (req: Request, res: Response) => {
      if (isPublicDemo()) {
        res.status(403).json({ status: "error", message: "Device commands are disabled in Public Demo mode." });
        return;
      }
      const deviceId = sanitizeDeviceKey(String(req.params.deviceId || ""));
      const command = String(req.body?.command || req.body?.action || "").trim();
      if (!deviceId || !command) {
        res.status(400).json({ status: "error", message: "deviceId and command are required." });
        return;
      }
      const queued = this.enqueueDeviceCommand({
        target: String(req.body?.target || deviceId),
        deviceId,
        command,
        action: req.body?.action ? String(req.body.action) : command,
        ...(req.body?.value !== undefined ? { value: req.body.value } : {}),
        ...(req.body?.params && typeof req.body.params === "object"
          ? { params: req.body.params as Record<string, unknown> }
          : {}),
        ...(typeof req.body?.request_id === "string" ? { requestId: req.body.request_id } : {}),
      });
      res.status(202).json({
        status: "queued",
        command: queued,
      });
    });

    app.post("/api/devices/:deviceId/commands/ack", (req: Request, res: Response) => {
      const deviceId = sanitizeDeviceKey(String(req.params.deviceId || ""));
      const requestId = String(req.body?.request_id || "").trim();
      if (!requestId) {
        res.status(400).json({ status: "error", message: "request_id is required." });
        return;
      }
      const ack = this.ackDeviceCommand({
        request_id: requestId,
        device_id: deviceId || String(req.body?.device_id || "unknown"),
        ok: req.body?.ok !== false && req.body?.status !== "error",
        message: typeof req.body?.message === "string" ? req.body.message : undefined,
        data: req.body?.data && typeof req.body.data === "object" ? (req.body.data as Record<string, unknown>) : undefined,
      });
      res.json({ status: "success", ack });
    });

    app.get("/api/devices/:deviceId/telemetry", (req: Request, res: Response) => {
      const deviceId = sanitizeDeviceKey(String(req.params.deviceId || ""));
      if (!deviceId) {
        res.status(400).json({ status: "error", message: "Valid deviceId is required." });
        return;
      }
      const rec = this.getBoundDeviceTelemetry(deviceId);
      if (!rec) {
        res.status(404).json({
          status: "not_found",
          device_id: deviceId,
          message: `No telemetry stored yet for device '${deviceId}'.`,
        });
        return;
      }
      res.json({ status: "success", device: rec });
    });

    app.post("/api/devices/:deviceId/telemetry", async (req: Request, res: Response) => {
      if (isPublicDemo()) {
        res.status(403).json({ status: "error", message: "Telemetry updates are disabled in Public Demo mode." });
        return;
      }
      const deviceId = sanitizeDeviceKey(String(req.params.deviceId || ""));
      if (!deviceId) {
        res.status(400).json({ status: "error", message: "Valid deviceId is required." });
        return;
      }
      const body = (req.body && typeof req.body === "object" ? req.body : {}) as Record<string, unknown>;
      const record = this.updateBoundDeviceTelemetry(deviceId, body);
      if (record) {
        void this.mongoPersistence
          .registerOrUpdateDevice({
            device_id: record.device_id,
            platform: record.platform,
            label: record.label,
            capabilities: record.capabilities,
            online: true,
            battery_pct: record.battery.level_pct,
            storage_free_gb: null,
          })
          .catch(() => undefined);
      }
      const pendingCommands = this.pollDeviceCommands(deviceId);
      res.json({
        status: "success",
        device: record,
        pending_commands: pendingCommands,
        timestamp: new Date().toISOString(),
      });
    });

    app.get("/api/core/memory", (req: Request, res: Response) => {
      const sessionId = String(req.query.session_id || "default").trim();
      const userId = String(req.headers["x-vision-user-id"] || req.query.user_id || "").trim();
      res.json({
        status: "success",
        summary: this.coreMemory.getSummary(userId),
        recent_turns: this.coreMemory.getSharedConversationHistory(sessionId, 16, userId),
        latest_coordinate: this.coreMemory.getLatestSpatialCoordinate(sessionId, userId),
        recent_cad: this.coreMemory.listCadAssemblies(10, userId),
        hardware_states: this.coreMemory.listHardwareStates(userId),
        myapps_permissions: this.coreMemory.listMyAppPermissions(userId),
      });
    });
  }

  stop(): void {
    if (this.cronTask) {
      this.cronTask.stop();
      this.cronTask = null;
    }
    for (const w of this.commandAckWaiters.values()) {
      clearTimeout(w.timer);
    }
    this.commandAckWaiters.clear();
  }
}
