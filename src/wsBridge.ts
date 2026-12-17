import crypto from "node:crypto";
import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

export interface LiveBridgeDeviceRegistration {
  device_id: string;
  label?: string;
  type?: string;
  platform?: string;
  capabilities?: string[];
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
  onDeviceOffline?: (deviceId: string) => void;
  onDeviceTelemetry?: (deviceId: string, telemetry: Record<string, unknown>) => void;
}

interface ConnectedBridgeSocket {
  deviceId: string;
  registration: LiveBridgeDeviceRegistration;
  socket: Duplex;
  connectedAt: string;
  lastHeartbeatAt: string;
  sendJson: (payload: Record<string, unknown>) => void;
}

function encodeWsFrame(opcode: number, payload: Buffer): Buffer {
  const len = payload.length;
  let header: Buffer;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, payload]);
}

function sendWsText(socket: Duplex, text: string): void {
  if (socket.destroyed || !socket.writable) return;
  socket.write(encodeWsFrame(0x1, Buffer.from(text, "utf8")));
}

function sendWsPong(socket: Duplex, payload: Buffer): void {
  if (socket.destroyed || !socket.writable) return;
  socket.write(encodeWsFrame(0xA, payload.subarray(0, 125)));
}

function sendWsClose(socket: Duplex): void {
  if (socket.destroyed || !socket.writable) return;
  try {
    socket.write(encodeWsFrame(0x8, Buffer.alloc(0)));
  } catch {
    // ignore close write errors
  }
  socket.end();
}

function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class WizeyWebSocketBridgeHub {
  private readonly clients = new Map<string, ConnectedBridgeSocket>();
  private readonly pendingCommands = new Map<
    string,
    {
      resolve: (res: BridgeCommandResult) => void;
      timer: NodeJS.Timeout;
    }
  >();
  private readonly hooks: WizeyBridgeHooks;
  private readonly requiredToken?: string;

  constructor(options?: { hooks?: WizeyBridgeHooks; authToken?: string }) {
    this.hooks = options?.hooks || {};
    this.requiredToken = (options?.authToken || process.env.VISION_BRIDGE_TOKEN || "").trim() || undefined;
  }

  getConnectedDevices(): Array<LiveBridgeDeviceRegistration & { online: boolean; connected_at: string; last_heartbeat_at: string }> {
    const out: Array<LiveBridgeDeviceRegistration & { online: boolean; connected_at: string; last_heartbeat_at: string }> = [];
    for (const c of this.clients.values()) {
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
      if (!c.socket.destroyed) return true;
    }
    return false;
  }

  isDeviceConnected(deviceId: string): boolean {
    return Boolean(this.findTargetDevice(deviceId));
  }

  findTargetDevice(query: string): LiveBridgeDeviceRegistration | null {
    const q = (query || "").trim().toLowerCase();
    if (!q) return null;

    const exact = this.clients.get(q);
    if (exact && !exact.socket.destroyed) return exact.registration;

    const matchAlias = (reg: LiveBridgeDeviceRegistration): boolean => {
      const hay = `${reg.device_id} ${reg.label || ""} ${reg.type || ""} ${reg.platform || ""}`.toLowerCase();
      if (hay.includes(q)) return true;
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
      return false;
    };

    for (const c of this.clients.values()) {
      if (!c.socket.destroyed && matchAlias(c.registration)) {
        return c.registration;
      }
    }
    return null;
  }

  broadcastSyncEvent(eventName: string, data: Record<string, unknown>): number {
    let delivered = 0;
    const msg = {
      type: "sync_event",
      event: eventName,
      data,
      timestamp: new Date().toISOString(),
    };
    for (const c of this.clients.values()) {
      if (!c.socket.destroyed) {
        c.sendJson(msg);
        delivered++;
      }
    }
    return delivered;
  }

  async sendCommand(input: {
    device_id: string;
    action: string;
    value?: number;
    params?: Record<string, unknown>;
    timeoutMs?: number;
  }): Promise<BridgeCommandResult | null> {
    const resolved = this.findTargetDevice(input.device_id);
    const norm = resolved ? resolved.device_id.trim().toLowerCase() : input.device_id.trim().toLowerCase();
    const client = this.clients.get(norm);
    if (!client || client.socket.destroyed) return null;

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

      this.pendingCommands.set(requestId, { resolve, timer });
      client.sendJson({
        type: "command",
        request_id: requestId,
        device_id: norm,
        action: input.action,
        ...(input.value !== undefined ? { value: input.value } : {}),
        ...(input.params ? { params: input.params } : {}),
        timestamp: new Date().toISOString(),
      });
    });
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const urlObj = new URL(req.url || "/", "http://127.0.0.1");
    if (urlObj.pathname !== "/ws/bridge" && urlObj.pathname !== "/ws/hologram") {
      return false;
    }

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

    const accept = crypto
      .createHash("sha1")
      .update(wsKey + WS_GUID)
      .digest("base64");

    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n")
    );

    const initialDeviceId = (urlObj.searchParams.get("device_id") || "")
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
      const entry: ConnectedBridgeSocket = {
        deviceId: cleanId,
        registration: {
          ...reg,
          device_id: cleanId,
          platform: reg.platform || reg.type || "device",
          permission_granted: reg.permission_granted !== false,
        },
        socket,
        connectedAt: this.clients.get(cleanId)?.connectedAt || nowIso,
        lastHeartbeatAt: new Date().toISOString(),
        sendJson: (payload) => sendWsText(socket, JSON.stringify(payload)),
      };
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

    let recvBuffer = head && head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

    const processMessageText = (text: string) => {
      if (!text || text.length > 65536) return;
      try {
        const msg = JSON.parse(text) as Record<string, unknown>;
        const msgType = String(msg.type || "").toLowerCase();

        if (msgType === "register" && typeof msg.device_id === "string") {
          const devType =
            typeof msg.platform === "string"
              ? msg.platform.slice(0, 32)
              : typeof msg.device_type === "string"
                ? msg.device_type.slice(0, 32)
                : typeof msg.kind === "string"
                  ? msg.kind.slice(0, 32)
                  : "device";
          registerClient({
            device_id: msg.device_id,
            label: typeof msg.label === "string" ? msg.label.slice(0, 64) : undefined,
            type: devType,
            platform: devType,
            capabilities: Array.isArray(msg.capabilities)
              ? msg.capabilities.slice(0, 16).map((c) => String(c).slice(0, 32))
              : [],
            permission_tier:
              msg.permission_tier === "read" ||
              msg.permission_tier === "owner_trusted" ||
              msg.permission_tier === "confirm_required"
                ? msg.permission_tier
                : "confirm_required",
            permission_granted: msg.permission_granted !== false,
            bridge_type: typeof msg.bridge_type === "string" ? msg.bridge_type.slice(0, 32) : "websocket_live",
          });
          sendWsText(
            socket,
            JSON.stringify({
              type: "registered",
              ok: true,
              device_id: activeDeviceId,
              timestamp: new Date().toISOString(),
            })
          );
          return;
        }

        if (msgType === "heartbeat") {
          if (activeDeviceId && this.clients.has(activeDeviceId)) {
            this.clients.get(activeDeviceId)!.lastHeartbeatAt = new Date().toISOString();
          }
          if (activeDeviceId && msg.telemetry && typeof msg.telemetry === "object") {
            this.hooks.onDeviceTelemetry?.(activeDeviceId, msg.telemetry as Record<string, unknown>);
          }
          sendWsText(socket, JSON.stringify({ type: "heartbeat_ack", timestamp: new Date().toISOString() }));
          return;
        }

        if ((msgType === "ack" || msgType === "command_result") && typeof msg.request_id === "string") {
          const pending = this.pendingCommands.get(msg.request_id);
          if (pending) {
            clearTimeout(pending.timer);
            this.pendingCommands.delete(msg.request_id);
            pending.resolve({
              ok: msg.ok !== false && msg.status !== "error",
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
          }
          return;
        }
      } catch {
        // ignore malformed frames cleanly
      }
    };

    const parseFrames = () => {
      while (recvBuffer.length >= 2) {
        const b0 = recvBuffer[0];
        const b1 = recvBuffer[1];
        const opcode = b0 & 0x0f;
        const masked = (b1 & 0x80) !== 0;
        let payloadLen = b1 & 0x7f;
        let offset = 2;

        if (payloadLen === 126) {
          if (recvBuffer.length < 4) return;
          payloadLen = recvBuffer.readUInt16BE(2);
          offset = 4;
        } else if (payloadLen === 127) {
          if (recvBuffer.length < 10) return;
          const bigLen = recvBuffer.readBigUInt64BE(2);
          if (bigLen > BigInt(1024 * 1024)) {
            sendWsClose(socket);
            return;
          }
          payloadLen = Number(bigLen);
          offset = 10;
        }

        const maskBytes = masked ? 4 : 0;
        const totalLen = offset + maskBytes + payloadLen;
        if (recvBuffer.length < totalLen) return;

        const payload = Buffer.alloc(payloadLen);
        if (masked) {
          const maskKey = recvBuffer.subarray(offset, offset + 4);
          const rawData = recvBuffer.subarray(offset + 4, totalLen);
          for (let i = 0; i < payloadLen; i++) {
            payload[i] = rawData[i] ^ maskKey[i % 4];
          }
        } else {
          recvBuffer.copy(payload, 0, offset, totalLen);
        }

        recvBuffer = recvBuffer.subarray(totalLen);

        if (opcode === 0x8) {
          sendWsClose(socket);
          return;
        }
        if (opcode === 0x9) {
          sendWsPong(socket, payload);
          continue;
        }
        if (opcode === 0x1) {
          processMessageText(payload.toString("utf8"));
        }
      }
    };

    const cleanup = () => {
      if (activeDeviceId) {
        const current = this.clients.get(activeDeviceId);
        if (current && current.socket === socket) {
          this.clients.delete(activeDeviceId);
          this.hooks.onDeviceOffline?.(activeDeviceId);
        }
      }
    };

    socket.on("data", (chunk: Buffer) => {
      recvBuffer = Buffer.concat([recvBuffer, chunk]);
      parseFrames();
    });
    socket.on("close", cleanup);
    socket.on("end", cleanup);
    socket.on("error", cleanup);

    sendWsText(
      socket,
      JSON.stringify({
        type: "welcome",
        bridge: "W.I.Z.E.Y.",
        path: "/ws/bridge",
        timestamp: nowIso,
      })
    );
    return true;
  }

  closeAll(): void {
    for (const p of this.pendingCommands.values()) {
      clearTimeout(p.timer);
    }
    this.pendingCommands.clear();
    for (const c of this.clients.values()) {
      sendWsClose(c.socket);
    }
    this.clients.clear();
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
