import crypto from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer, type RawData } from "ws";

export interface LiveBridgeDeviceRegistration {
  device_id: string;
  owner_id?: string;
  name?: string;
  room?: string;
  label?: string;
  type?: string;
  device_role?: "local_device" | "remote_device" | "home_hub";
  platform?: string;
  capabilities?: string[];
  state?: Record<string, unknown>;
  permission_tier?: "read" | "confirm_required" | "owner_trusted";
  permission_granted?: boolean;
  bridge_type?: string;
}

export interface BridgeCommandResult {
  ok: boolean;
  device_id: string;
  action: string;
  dispatch_mode: string;
  message: string;
  data?: Record<string, unknown>;
}

export interface WizeyBridgeHooks {
  onDeviceOnline?: (reg: LiveBridgeDeviceRegistration) => void;
  onDeviceOffline?: (deviceId: string, ownerId?: string) => void;
  onDeviceTelemetry?: (deviceId: string, telemetry: Record<string, unknown>) => void;
  onStateSync?: (payload: {
    device_id: string;
    owner_id?: string;
    state?: Record<string, unknown>;
    devices?: Array<Record<string, unknown>>;
  }) => void;
}

interface ConnectedBridgeSocket {
  deviceId: string;
  registration: LiveBridgeDeviceRegistration;
  ws: WebSocket;
  connectedAt: string;
  lastHeartbeatAt: string;
  isAlive: boolean;
  sendJson: (payload: Record<string, unknown>) => void;
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

const SENSITIVE_BRIDGE_KEY_RE =
  /^(?:health_?notes|password|pin|pin_?hash|recovery_?token|recovery_?code|token|secret|api_?key|authorization|cookie|private_?key|access_?token|refresh_?token)$/i;

export function redactSensitiveBridgePayload(input: Record<string, unknown>): Record<string, unknown> {
  const walk = (value: unknown, depth: number): unknown => {
    if (depth > 6 || value === null || value === undefined) return value;
    if (Array.isArray(value)) return value.map((item) => walk(item, depth + 1));
    if (typeof value === "object") {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        out[k] = SENSITIVE_BRIDGE_KEY_RE.test(k) ? "[REDACTED]" : walk(v, depth + 1);
      }
      return out;
    }
    return value;
  };
  return walk(input, 0) as Record<string, unknown>;
}

function sendWsJson(ws: WebSocket, payload: Record<string, unknown>): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch {
    // ignore closed socket race
  }
}

export class WizeyWebSocketBridgeHub {
  private readonly clients = new Map<string, ConnectedBridgeSocket>();
  private readonly anonymousSockets = new Set<WebSocket>();
  private readonly pendingCommands = new Map<
    string,
    {
      deviceId: string;
      action: string;
      resolve: (res: BridgeCommandResult) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly hooks: WizeyBridgeHooks;
  private readonly requiredToken?: string;
  private readonly wss: WebSocketServer;
  private readonly keepaliveTimer: NodeJS.Timeout;
  private lastAckAt: string | null = null;
  private lastAckDeviceId: string | null = null;
  private duplicateAcksIgnored = 0;
  private replayedNoncesRejected = 0;
  private readonly seenNonces = new Map<string, number>();
  private readonly completedAckRequestIds = new Set<string>();

  constructor(options?: { hooks?: WizeyBridgeHooks; authToken?: string }) {
    this.hooks = options?.hooks || {};
    this.requiredToken = (options?.authToken || process.env.VISION_BRIDGE_TOKEN || "").trim() || undefined;
    this.wss = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: 1024 * 1024,
    });
    this.wss.on("error", () => {
      // suppress uncaught emitter errors during transient client disconnects
    });

    // Keep connections alive across Render/Cloudflare TLS reverse-proxy idle timeouts
    this.keepaliveTimer = setInterval(() => {
      for (const client of this.clients.values()) {
        if (client.ws.readyState !== WebSocket.OPEN) continue;
        if (!client.isAlive) {
          try {
            client.ws.terminate();
          } catch {
            // ignore
          }
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          // ignore
        }
      }
      for (const ws of this.anonymousSockets) {
        if (ws.readyState !== WebSocket.OPEN) {
          this.anonymousSockets.delete(ws);
          continue;
        }
        try {
          ws.ping();
        } catch {
          this.anonymousSockets.delete(ws);
        }
      }
    }, 25_000);
    this.keepaliveTimer.unref?.();
  }

  private cancelPendingCommandsForDevice(deviceId: string, reason: string): number {
    const norm = String(deviceId || "").trim().toLowerCase();
    if (!norm) return 0;
    let cancelled = 0;
    for (const [reqId, pending] of this.pendingCommands.entries()) {
      if (pending.deviceId !== norm) continue;
      clearTimeout(pending.timer);
      this.pendingCommands.delete(reqId);
      pending.resolve({
        ok: false,
        device_id: norm,
        action: pending.action,
        dispatch_mode: reason,
        message:
          reason === "device_reconnected"
            ? `Device '${norm}' reconnected; stale pending command was cancelled and requires fresh confirmation.`
            : `Device '${norm}' went offline before executing command; nothing was executed.`,
      });
      cancelled += 1;
    }
    return cancelled;
  }

  getConnectedDevices(ownerId?: string): Array<LiveBridgeDeviceRegistration & { online: boolean; connected_at: string; last_heartbeat_at: string }> {
    const cleanOwner = ownerId ? String(ownerId).trim() : "";
    const out: Array<LiveBridgeDeviceRegistration & { online: boolean; connected_at: string; last_heartbeat_at: string }> = [];
    for (const c of this.clients.values()) {
      if (c.ws.readyState !== WebSocket.OPEN && c.ws.readyState !== WebSocket.CONNECTING) continue;
      if (cleanOwner && !this.wsOwnerMatches(c.registration.owner_id, cleanOwner)) continue;
      out.push({
        ...c.registration,
        online: true,
        connected_at: c.connectedAt,
        last_heartbeat_at: c.lastHeartbeatAt,
      });
    }
    return out;
  }

  hasAnyConnectedDevice(): boolean {
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) return true;
    }
    return false;
  }

  getBridgeDiagnostics(): {
    connected: boolean;
    connected_count: number;
    last_ack_at: string | null;
    last_ack_device_id: string | null;
    pending_command_count: number;
    duplicate_acks_ignored: number;
    replayed_nonces_rejected: number;
    auth_token_env: "VISION_BRIDGE_TOKEN";
    auth_required: boolean;
    ws_path: "/ws/hologram";
    devices: Array<LiveBridgeDeviceRegistration & { online: boolean; connected_at: string; last_heartbeat_at: string }>;
  } {
    const devices = this.getConnectedDevices();
    return {
      connected: devices.some((d) => d.online),
      connected_count: devices.length,
      last_ack_at: this.lastAckAt,
      last_ack_device_id: this.lastAckDeviceId,
      pending_command_count: this.pendingCommands.size,
      duplicate_acks_ignored: this.duplicateAcksIgnored,
      replayed_nonces_rejected: this.replayedNoncesRejected,
      auth_token_env: "VISION_BRIDGE_TOKEN",
      auth_required: Boolean(this.requiredToken),
      ws_path: "/ws/hologram",
      devices,
    };
  }

  isDeviceConnected(deviceId: string, ownerId?: string): boolean {
    return Boolean(this.findTargetDevice(deviceId, ownerId));
  }

  findHomeHubForOwner(ownerId: string): LiveBridgeDeviceRegistration | null {
    const cleanOwner = String(ownerId || "").trim();
    if (!cleanOwner) return null;
    for (const c of this.clients.values()) {
      if (c.ws.readyState !== WebSocket.OPEN) continue;
      if (c.registration.owner_id !== cleanOwner) continue;
      const isHub =
        c.registration.device_role === "home_hub" ||
        (Array.isArray(c.registration.capabilities) && c.registration.capabilities.includes("home_hub")) ||
        c.registration.type === "home_hub";
      if (isHub) return c.registration;
    }
    return null;
  }

  private wsOwnerMatches(regOwner: string | undefined, requestedOwner: string | undefined): boolean {
    const r = String(regOwner || "").trim();
    const q = String(requestedOwner || "").trim();
    if (!q) return true;
    if (!r) return q === "owner_primary";
    return r === q;
  }

  findTargetDevice(query: string, ownerId?: string): LiveBridgeDeviceRegistration | null {
    const q = (query || "").trim().toLowerCase();
    const cleanOwner = ownerId ? String(ownerId).trim() : "";
    if (!q) return null;

    const ownerAllowed = (reg: LiveBridgeDeviceRegistration): boolean => {
      return this.wsOwnerMatches(reg.owner_id, cleanOwner);
    };

    const exact = this.clients.get(q);
    if (exact && exact.ws.readyState === WebSocket.OPEN && ownerAllowed(exact.registration)) {
      return exact.registration;
    }

    const matchNameExact = (reg: LiveBridgeDeviceRegistration): boolean => {
      const regName = String(reg.name || reg.label || "").trim().toLowerCase();
      return Boolean(regName) && regName === q;
    };

    const exactNameMatches: LiveBridgeDeviceRegistration[] = [];
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN && ownerAllowed(c.registration) && matchNameExact(c.registration)) {
        exactNameMatches.push(c.registration);
      }
    }
    if (exactNameMatches.length === 1) return exactNameMatches[0];
    if (exactNameMatches.length > 1) return null;

    const matchAlias = (reg: LiveBridgeDeviceRegistration): boolean => {
      const hay = `${reg.device_id} ${reg.name || ""} ${reg.label || ""} ${reg.type || ""} ${reg.platform || ""}`.toLowerCase();
      if (q === "pc" || q === "desktop" || q === "laptop" || q === "computer") {
        return /\b(pc|windows|mac|macos|linux|desktop|laptop|workstation)\b/i.test(hay);
      }
      if (q === "phone" || q === "mobile") {
        return /\b(phone|android|ios|iphone|mobile)\b/i.test(hay);
      }
      if (q === "tablet" || q === "ipad") {
        return /\b(tablet|ipad|tab)\b/i.test(hay);
      }
      if (q === "watch" || q === "smartwatch") {
        return /\b(watch|wearos|apple_watch)\b/i.test(hay);
      }
      if (q === "mac") {
        return /\b(mac|macos|macbook|imac)\b/i.test(hay);
      }
      if (q === "android") return hay.includes("android");
      if (q === "ios" || q === "iphone") return /\b(ios|iphone)\b/i.test(hay);
      return hay.includes(q);
    };

    const aliasMatches: LiveBridgeDeviceRegistration[] = [];
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN && ownerAllowed(c.registration) && matchAlias(c.registration)) {
        aliasMatches.push(c.registration);
      }
    }
    return aliasMatches.length === 1 ? aliasMatches[0] : null;
  }

  broadcastSyncEvent(eventName: string, data: Record<string, unknown>): number {
    let delivered = 0;
    const msg = {
      type: "sync_event",
      event: eventName,
      data: redactSensitiveBridgePayload(data),
      timestamp: new Date().toISOString(),
    };
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        c.sendJson(msg);
        delivered++;
      }
    }
    return delivered;
  }

  async sendCommand(input: {
    device_id: string;
    owner_id?: string;
    action: string;
    value?: number;
    params?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<BridgeCommandResult | null> {
    const rawTarget = input.device_id.trim().toLowerCase();
    const directClient = this.clients.get(rawTarget);
    if (
      input.owner_id &&
      directClient &&
      directClient.ws.readyState === WebSocket.OPEN &&
      !this.wsOwnerMatches(directClient.registration.owner_id, input.owner_id)
    ) {
      return {
        ok: false,
        device_id: rawTarget,
        action: input.action,
        dispatch_mode: "permission_denied",
        message: "Command rejected: target device belongs to a different owner.",
      };
    }

    const resolved = this.findTargetDevice(input.device_id, input.owner_id);
    const norm = resolved ? resolved.device_id.trim().toLowerCase() : rawTarget;
    const client = this.clients.get(norm);
    if (!client || client.ws.readyState !== WebSocket.OPEN) return null;

    if (input.owner_id && !this.wsOwnerMatches(client.registration.owner_id, input.owner_id)) {
      return {
        ok: false,
        device_id: norm,
        action: input.action,
        dispatch_mode: "permission_denied",
        message: "Command rejected: target device belongs to a different owner.",
      };
    }

    if (client.registration.permission_granted === false) {
      return {
        ok: false,
        device_id: norm,
        action: input.action,
        dispatch_mode: "permission_denied",
        message: `Hardware bridge not connected / permission not granted for device '${norm}'.`,
      };
    }

    const requestId = `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    return new Promise<BridgeCommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(requestId);
        resolve({
          ok: false,
          device_id: norm,
          action: input.action,
          dispatch_mode: "websocket_ack_timeout",
          message: `Live WebSocket bridge for '${norm}' did not acknowledge command within ${input.timeoutMs ?? 2500}ms.`,
        });
      }, input.timeoutMs ?? 2500);

      this.pendingCommands.set(requestId, { deviceId: norm, action: input.action, resolve, timer });
      client.sendJson({
        type: "command",
        request_id: requestId,
        device_id: norm,
        action: input.action,
        ...(input.value !== undefined ? { value: input.value } : {}),
        ...(input.params ? { params: redactSensitiveBridgePayload(input.params) } : {}),
        timestamp: new Date().toISOString(),
      });
    });
  }

  async sendDeviceCommand(input: {
    target: string;
    owner_id?: string;
    command: string;
    value?: unknown;
    action?: string;
    params?: Record<string, unknown>;
    requestId?: string;
    timeoutMs?: number;
  }): Promise<BridgeCommandResult | null> {
    const rawTarget = input.target.trim().toLowerCase();
    const directClient = this.clients.get(rawTarget);
    if (
      input.owner_id &&
      directClient &&
      directClient.ws.readyState === WebSocket.OPEN &&
      !this.wsOwnerMatches(directClient.registration.owner_id, input.owner_id)
    ) {
      return {
        ok: false,
        device_id: rawTarget,
        action: input.action || input.command,
        dispatch_mode: "permission_denied",
        message: "Command rejected: target device belongs to a different owner.",
      };
    }

    const resolved = this.findTargetDevice(input.target, input.owner_id);
    const norm = resolved ? resolved.device_id.trim().toLowerCase() : rawTarget;
    const client = this.clients.get(norm);
    if (!client || client.ws.readyState !== WebSocket.OPEN) return null;

    if (
      input.owner_id &&
      !this.wsOwnerMatches(client.registration.owner_id, input.owner_id)
    ) {
      return {
        ok: false,
        device_id: norm,
        action: input.action || input.command,
        dispatch_mode: "permission_denied",
        message: "Command rejected: target device belongs to a different owner.",
      };
    }

    if (client.registration.permission_granted === false) {
      return {
        ok: false,
        device_id: norm,
        action: input.action || input.command,
        dispatch_mode: "permission_denied",
        message: `Hardware bridge not connected / permission not granted for device '${norm}'.`,
      };
    }

    const requestId =
      input.requestId || `req_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
    return new Promise<BridgeCommandResult>((resolve) => {
      const timer = setTimeout(() => {
        this.pendingCommands.delete(requestId);
        resolve({
          ok: false,
          device_id: norm,
          action: input.action || input.command,
          dispatch_mode: "websocket_ack_timeout",
          message: `Live WebSocket bridge for '${norm}' did not acknowledge command within ${input.timeoutMs ?? 2500}ms.`,
        });
      }, input.timeoutMs ?? 2500);

      this.pendingCommands.set(requestId, { deviceId: norm, action: input.action || input.command, resolve, timer });
      client.sendJson({
        type: "DEVICE_COMMAND",
        target: input.target,
        command: input.command,
        ...(input.value !== undefined ? { value: input.value } : {}),
        request_id: requestId,
        device_id: norm,
        action: input.action || input.command,
        ...(input.params ? { params: redactSensitiveBridgePayload(input.params) } : {}),
        timestamp: new Date().toISOString(),
      });
    });
  }

  private attachWebSocketClient(ws: WebSocket, urlObj: URL): void {
    this.anonymousSockets.add(ws);
    const initialDeviceId = (urlObj.searchParams.get("device_id") || urlObj.searchParams.get("deviceId") || "")
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9_-]+/g, "_")
      .slice(0, 48);

    let activeDeviceId = initialDeviceId || "";
    const nowIso = new Date().toISOString();

    const registerClient = (reg: LiveBridgeDeviceRegistration) => {
      const cleanId = reg.device_id
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "_")
        .slice(0, 48);
      if (!cleanId) return;
      activeDeviceId = cleanId;
      this.anonymousSockets.delete(ws);
      const entry: ConnectedBridgeSocket = {
        deviceId: cleanId,
        registration: {
          ...reg,
          device_id: cleanId,
          platform: reg.platform || reg.type || "device",
          permission_granted: reg.permission_granted !== false,
        },
        ws,
        connectedAt: this.clients.get(cleanId)?.connectedAt || nowIso,
        lastHeartbeatAt: new Date().toISOString(),
        isAlive: true,
        sendJson: (payload) => sendWsJson(ws, payload),
      };
      this.cancelPendingCommandsForDevice(cleanId, "device_reconnected");
      this.clients.set(cleanId, entry);
      this.hooks.onDeviceOnline?.(entry.registration);
    };

    if (activeDeviceId) {
      const devPlatform = urlObj.searchParams.get("platform") || urlObj.searchParams.get("type") || "device";
      registerClient({
        device_id: activeDeviceId,
        label: (urlObj.searchParams.get("label") || "").slice(0, 64) || undefined,
        type: devPlatform,
        platform: devPlatform,
        capabilities: (urlObj.searchParams.get("capabilities") || "")
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        permission_tier: "confirm_required",
        permission_granted: urlObj.searchParams.get("permission_granted") !== "false",
        bridge_type: "websocket_live",
      });
    }

    const processMessageText = (text: string) => {
      if (!text || text.length > 65536) return;
      try {
        const msg = JSON.parse(text) as Record<string, unknown>;
        const msgType = String(msg.type || "").toLowerCase();

        // Replay protection for nonce-bearing or signed hub messages
        const nowMs = Date.now();
        if (typeof msg.nonce === "string" && msg.nonce.trim()) {
          const nonceKey = msg.nonce.trim();
          for (const [k, exp] of this.seenNonces.entries()) {
            if (exp <= nowMs) this.seenNonces.delete(k);
          }
          if (this.seenNonces.has(nonceKey)) {
            this.replayedNoncesRejected += 1;
            sendWsJson(ws, {
              type: "error",
              code: "REPLAY_DETECTED",
              message: "Duplicate WS frame nonce rejected (replay protection).",
            });
            return;
          }
          if (msg.timestamp !== undefined) {
            const tsMs =
              typeof msg.timestamp === "number"
                ? msg.timestamp
                : Date.parse(String(msg.timestamp));
            if (!Number.isFinite(tsMs) || Math.abs(nowMs - tsMs) > 5 * 60 * 1000) {
              this.replayedNoncesRejected += 1;
              sendWsJson(ws, {
                type: "error",
                code: "STALE_TIMESTAMP",
                message: "Stale or invalid timestamp rejected (replay protection).",
              });
              return;
            }
          }
          this.seenNonces.set(nonceKey, nowMs + 5 * 60 * 1000);
          if (this.seenNonces.size > 1000) {
            const firstKey = this.seenNonces.keys().next().value;
            if (firstKey) this.seenNonces.delete(firstKey);
          }
        }

        if (msgType === "register" && typeof msg.device_id === "string") {
          const cleanRegId = msg.device_id
            .trim()
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, "_")
            .slice(0, 48);
          const ownerId =
            typeof msg.owner_id === "string" && msg.owner_id.trim()
              ? msg.owner_id.trim().slice(0, 80)
              : undefined;
          const existingSocket = this.clients.get(cleanRegId);
          if (
            existingSocket &&
            existingSocket.ws !== ws &&
            existingSocket.ws.readyState === WebSocket.OPEN &&
            existingSocket.registration.owner_id &&
            ownerId &&
            existingSocket.registration.owner_id !== ownerId
          ) {
            sendWsJson(ws, {
              type: "error",
              code: "OWNER_MISMATCH",
              message: "Device ID is already registered to a different owner.",
            });
            return;
          }
          const devType =
            typeof msg.platform === "string"
              ? msg.platform.slice(0, 32)
              : typeof msg.device_type === "string"
                ? msg.device_type.slice(0, 32)
                : typeof msg.kind === "string"
                  ? msg.kind.slice(0, 32)
                  : "device";
          const deviceRole =
            msg.device_role === "local_device" ||
            msg.device_role === "remote_device" ||
            msg.device_role === "home_hub"
              ? msg.device_role
              : undefined;
          const reportedState =
            msg.state && typeof msg.state === "object" && !Array.isArray(msg.state)
              ? (msg.state as Record<string, unknown>)
              : undefined;
          registerClient({
            device_id: msg.device_id,
            ...(ownerId ? { owner_id: ownerId } : {}),
            ...(typeof msg.name === "string" && msg.name.trim() ? { name: msg.name.trim().slice(0, 64) } : {}),
            ...(typeof msg.room === "string" && msg.room.trim() ? { room: msg.room.trim().slice(0, 64) } : {}),
            label: typeof msg.label === "string" ? msg.label.slice(0, 64) : undefined,
            type: devType,
            ...(deviceRole ? { device_role: deviceRole } : {}),
            platform: devType,
            capabilities: Array.isArray(msg.capabilities)
              ? msg.capabilities.slice(0, 16).map((c) => String(c).slice(0, 32))
              : [],
            ...(reportedState ? { state: reportedState } : {}),
            permission_tier:
              msg.permission_tier === "read" ||
              msg.permission_tier === "owner_trusted" ||
              msg.permission_tier === "confirm_required"
                ? msg.permission_tier
                : "confirm_required",
            permission_granted: msg.permission_granted !== false,
            bridge_type: typeof msg.bridge_type === "string" ? msg.bridge_type.slice(0, 32) : "websocket_live",
          });
          if (activeDeviceId && msg.telemetry && typeof msg.telemetry === "object") {
            this.hooks.onDeviceTelemetry?.(activeDeviceId, {
              ...(msg.telemetry as Record<string, unknown>),
              platform: devType,
              label: typeof msg.label === "string" ? msg.label.slice(0, 64) : undefined,
            });
          }
          if (activeDeviceId && (reportedState || Array.isArray(msg.devices))) {
            this.hooks.onStateSync?.({
              device_id: activeDeviceId,
              owner_id: ownerId,
              state: reportedState,
              devices: Array.isArray(msg.devices)
                ? (msg.devices as Array<Record<string, unknown>>)
                : undefined,
            });
          }
          sendWsJson(ws, {
            type: "registered",
            ok: true,
            device_id: activeDeviceId,
            ...(ownerId ? { owner_id: ownerId } : {}),
            timestamp: new Date().toISOString(),
          });
          return;
        }

        if (msgType === "state_sync" && activeDeviceId) {
          const client = this.clients.get(activeDeviceId);
          const ownerId =
            typeof msg.owner_id === "string" && msg.owner_id.trim()
              ? msg.owner_id.trim().slice(0, 80)
              : client?.registration.owner_id;
          if (client && client.registration.owner_id && ownerId && client.registration.owner_id !== ownerId) {
            sendWsJson(ws, {
              type: "error",
              code: "OWNER_MISMATCH",
              message: "State sync rejected due to owner mismatch.",
            });
            return;
          }
          const syncedState =
            msg.state && typeof msg.state === "object" && !Array.isArray(msg.state)
              ? (msg.state as Record<string, unknown>)
              : undefined;
          if (client && syncedState) {
            client.registration.state = { ...(client.registration.state || {}), ...syncedState };
            client.lastHeartbeatAt = new Date().toISOString();
            client.isAlive = true;
          }
          this.hooks.onStateSync?.({
            device_id: activeDeviceId,
            owner_id: ownerId,
            state: syncedState,
            devices: Array.isArray(msg.devices)
              ? (msg.devices as Array<Record<string, unknown>>)
              : undefined,
          });
          sendWsJson(ws, {
            type: "state_sync_ack",
            ok: true,
            device_id: activeDeviceId,
            timestamp: new Date().toISOString(),
          });
          return;
        }

        if (msgType === "heartbeat" || msgType === "telemetry") {
          if (activeDeviceId && this.clients.has(activeDeviceId)) {
            const client = this.clients.get(activeDeviceId)!;
            client.lastHeartbeatAt = new Date().toISOString();
            client.isAlive = true;
          }
          if (activeDeviceId && msg.telemetry && typeof msg.telemetry === "object") {
            const clientReg = this.clients.get(activeDeviceId)?.registration;
            this.hooks.onDeviceTelemetry?.(
              activeDeviceId,
              redactSensitiveBridgePayload({
                ...(msg.telemetry as Record<string, unknown>),
                ...(clientReg?.platform ? { platform: clientReg.platform } : {}),
                ...(clientReg?.label ? { label: clientReg.label } : {}),
              })
            );
          }
          sendWsJson(ws, { type: "heartbeat_ack", timestamp: new Date().toISOString() });
          return;
        }

        if ((msgType === "ack" || msgType === "command_ack" || msgType === "command_result") && typeof msg.request_id === "string") {
          if (this.completedAckRequestIds.has(msg.request_id)) {
            this.duplicateAcksIgnored += 1;
            return;
          }
          this.completedAckRequestIds.add(msg.request_id);
          if (this.completedAckRequestIds.size > 500) {
            const oldest = this.completedAckRequestIds.values().next().value;
            if (oldest) this.completedAckRequestIds.delete(oldest);
          }
          this.lastAckAt = new Date().toISOString();
          this.lastAckDeviceId = activeDeviceId || String(msg.device_id || "unknown");
          const pending = this.pendingCommands.get(msg.request_id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingCommands.delete(msg.request_id);
            const ackStatus = String(msg.status || "").trim().toLowerCase();
            const nonExecutedStatus =
              /^(?:error|failed|failure|denied|blocked|unsupported|not_connected|disconnected|offline|queued|pending|timeout|unknown|unavailable|rejected)$/.test(
                ackStatus
              );
            pending.resolve({
              ok: msg.ok !== false && !nonExecutedStatus,
              device_id: activeDeviceId || String(msg.device_id || "unknown"),
              action: String(msg.action || "execute"),
              dispatch_mode: "websocket_bridge_executed",
              message:
                typeof msg.message === "string"
                  ? msg.message
                  : `Executed on connected WebSocket bridge '${activeDeviceId}'.`,
              ...(msg.data && typeof msg.data === "object"
                ? { data: msg.data as Record<string, unknown> }
                : {}),
            });
          } else {
            this.duplicateAcksIgnored += 1;
          }
          return;
        }
      } catch {
        // ignore malformed frames cleanly
      }
    };

    const cleanup = () => {
      this.anonymousSockets.delete(ws);
      if (activeDeviceId) {
        const current = this.clients.get(activeDeviceId);
        if (current && current.ws === ws) {
          const ownerId = current.registration.owner_id;
          this.clients.delete(activeDeviceId);
          this.cancelPendingCommandsForDevice(activeDeviceId, "device_offline");
          this.hooks.onDeviceOffline?.(activeDeviceId, ownerId);
        }
      }
    };

    ws.on("pong", () => {
      if (activeDeviceId && this.clients.has(activeDeviceId)) {
        this.clients.get(activeDeviceId)!.isAlive = true;
      }
    });
    ws.on("message", (data: RawData) => {
      const text =
        typeof data === "string"
          ? data
          : Array.isArray(data)
            ? Buffer.concat(data).toString("utf8")
            : Buffer.isBuffer(data)
              ? data.toString("utf8")
              : Buffer.from(data).toString("utf8");
      processMessageText(text);
    });
    ws.on("close", cleanup);
    ws.on("error", cleanup);

    sendWsJson(ws, {
      type: "welcome",
      bridge: "W.I.Z.E.Y.",
      path: urlObj.pathname,
      timestamp: nowIso,
    });
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const rawUrl = req.url || "/";
    const urlObj = new URL(rawUrl, "http://127.0.0.1");
    if (
      !urlObj.pathname.startsWith("/ws/bridge") &&
      !urlObj.pathname.startsWith("/ws/hologram")
    ) {
      return false;
    }

    socket.on("error", () => {
      try {
        socket.destroy();
      } catch {
        // ignore
      }
    });

    const wsKey = String(req.headers["sec-websocket-key"] || "").trim();
    if (!wsKey) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return true;
    }

    if (this.requiredToken) {
      const authHeader = String(req.headers.authorization || "");
      const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
      const qToken = (urlObj.searchParams.get("token") || "").trim();
      const supplied = bearer || qToken;
      if (!supplied || !safeTokenEquals(supplied, this.requiredToken)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return true;
      }
    }

    if ("setNoDelay" in socket && typeof (socket as { setNoDelay?: (b: boolean) => void }).setNoDelay === "function") {
      (socket as { setNoDelay: (b: boolean) => void }).setNoDelay(true);
    }
    if ("setTimeout" in socket && typeof (socket as { setTimeout?: (ms: number) => void }).setTimeout === "function") {
      (socket as { setTimeout: (ms: number) => void }).setTimeout(0);
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit("connection", ws, req);
      this.attachWebSocketClient(ws, urlObj);
    });
    return true;
  }

  renameConnectedDevice(deviceId: string, label: string, ownerId?: string): boolean {
    const clean = label.trim().slice(0, 64);
    if (!clean) return false;
    const key = deviceId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 48);
    const c = this.clients.get(key) || this.clients.get(deviceId.trim().toLowerCase());
    if (!c) return false;
    if (ownerId && !this.wsOwnerMatches(c.registration.owner_id, ownerId)) {
      return false;
    }
    c.registration.label = clean;
    c.registration.name = clean;
    return true;
  }

  removeConnectedDevice(deviceId: string, ownerId?: string): boolean {
    const key = deviceId.trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 48);
    const c = this.clients.get(key) || this.clients.get(deviceId.trim().toLowerCase());
    if (!c) return false;
    if (ownerId && !this.wsOwnerMatches(c.registration.owner_id, ownerId)) {
      return false;
    }
    this.clients.delete(c.deviceId);
    this.cancelPendingCommandsForDevice(c.deviceId, "device_offline");
    try {
      c.ws.close(1000, "device_removed");
    } catch {
      // ignore
    }
    return true;
  }

  closeAll(): void {
    clearInterval(this.keepaliveTimer);
    for (const p of this.pendingCommands.values()) {
      clearTimeout(p.timer);
    }
    this.pendingCommands.clear();
    for (const c of this.clients.values()) {
      try {
        c.ws.close();
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    for (const ws of this.anonymousSockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.anonymousSockets.clear();
    try {
      this.wss.close();
    } catch {
      // ignore
    }
  }
}

export function attachWizeyWebSocketBridge(
  server: HttpServer,
  hub: WizeyWebSocketBridgeHub
): () => void {
  const onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const handled = hub.handleUpgrade(req, socket, head);
    if (!handled) {
      socket.destroy();
    }
  };
  server.on("upgrade", onUpgrade);
  return () => {
    server.off("upgrade", onUpgrade);
    hub.closeAll();
  };
}
