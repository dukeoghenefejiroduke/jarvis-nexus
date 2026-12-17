import crypto from "node:crypto";
import type { Express, Request, Response } from "express";
import cron, { type ScheduledTask } from "node-cron";

import {
  compileHologramContract,
  type HolographicOutputContract,
} from "../../src/hologramCompiler.js";
import type { MongoPersistenceManager } from "../../src/mongoPersistence.js";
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

const FORBIDDEN_ASSISTANT_BRIDGE_RX = /\b(?:siri|google\s+gemini|gemini\s+assistant|amazon\s+alexa|alexa)\b/i;

export class HardwareSyncBridge {
  private readonly coreMemory: CoreBrainMemory;
  private readonly wsHub: WizeyWebSocketBridgeHub;
  private readonly mongoPersistence: MongoPersistenceManager;
  private readonly taskStore?: TaskStore;
  private readonly reminderStore?: ReminderStore;
  private readonly broadcastSse?: (eventName: string, data: Record<string, unknown>) => void;
  private readonly pendingConfirmations = new Map<string, PendingMyAppConfirmation>();
  private readonly alertHistory: ProactiveHologramAlert[] = [];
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

  getSnapshot() {
    return {
      hub: this.latestHubTelemetry,
      wearable: this.latestWearableSync,
      hardware_states: this.coreMemory.listHardwareStates(),
      myapps_permissions: this.coreMemory.listMyAppPermissions(),
      pending_confirmations: this.getPendingConfirmations(),
      recent_alerts: this.getAlertHistory(10),
    };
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
      connectedDevicesCount: hardwareCount + this.wsHub.getConnectedDevices().length,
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
    this.wsHub.broadcastSyncEvent("hologram_state", {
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

    const perm = this.coreMemory.getMyAppPermission(cleanId);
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

    app.get("/api/core/memory", (req: Request, res: Response) => {
      const sessionId = String(req.query.session_id || "default").trim();
      res.json({
        status: "success",
        summary: this.coreMemory.getSummary(),
        recent_turns: this.coreMemory.getSharedConversationHistory(sessionId, 16),
        latest_coordinate: this.coreMemory.getLatestSpatialCoordinate(sessionId),
        recent_cad: this.coreMemory.listCadAssemblies(10),
        hardware_states: this.coreMemory.listHardwareStates(),
        myapps_permissions: this.coreMemory.listMyAppPermissions(),
      });
    });
  }

  stop(): void {
    if (this.cronTask) {
      this.cronTask.stop();
      this.cronTask = null;
    }
  }
}
