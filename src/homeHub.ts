import crypto from "node:crypto";
import type { MemoryStore } from "./stores.js";
import type { WizeyWebSocketBridgeHub } from "./wsBridge.js";

export interface HomeHubDeviceRecord {
  device_id: string;
  owner_id: string;
  hub_device_id?: string;
  name: string;
  type: string;
  room: string;
  state: Record<string, unknown>;
  online: boolean;
  last_seen_at: string;
  updated_at: string;
}

export interface PendingHomeConfirmation {
  confirmation_id: string;
  owner_id: string;
  session_id: string;
  device_id: string;
  name: string;
  room: string;
  type: string;
  action: string;
  params: Record<string, unknown>;
  created_at_ms: number;
  expires_at_ms: number;
}

export interface HomeCommandOutcome {
  ok: boolean;
  status:
    | "executed"
    | "confirmation_required"
    | "bridge_not_connected"
    | "offline"
    | "not_found"
    | "ambiguous"
    | "forbidden"
    | "failed"
    | "read_only";
  executed: boolean;
  verified_readback: boolean;
  confirmation_id?: string;
  device?: HomeHubDeviceRecord;
  state?: Record<string, unknown>;
  message: string;
}

const STORAGE_KEY = "vision_home_hub_devices";
const CONFIRM_TTL_MS = 5 * 60 * 1000;
const SECURITY_APERTURE_RE = /\b(?:gate|door|lock|garage)\b/i;

function normKey(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ");
}

function slugId(raw: string): string {
  return String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
}

export function isSecurityApertureDevice(device: { type: string; name: string }): boolean {
  return SECURITY_APERTURE_RE.test(device.type) || SECURITY_APERTURE_RE.test(device.name);
}

export class HomeHubRegistry {
  private readonly memoryStore: MemoryStore;
  private readonly wsHub: WizeyWebSocketBridgeHub;
  private readonly pendingConfirmations = new Map<string, PendingHomeConfirmation>();

  constructor(deps: { memoryStore: MemoryStore; wsHub: WizeyWebSocketBridgeHub }) {
    this.memoryStore = deps.memoryStore;
    this.wsHub = deps.wsHub;
  }

  private loadAll(): HomeHubDeviceRecord[] {
    const rec = this.memoryStore.getMemory(STORAGE_KEY);
    if (!rec?.value) return [];
    try {
      const parsed = JSON.parse(rec.value);
      return Array.isArray(parsed) ? (parsed as HomeHubDeviceRecord[]) : [];
    } catch {
      return [];
    }
  }

  private saveAll(devices: HomeHubDeviceRecord[]): void {
    this.memoryStore.saveMemory(STORAGE_KEY, JSON.stringify(devices), "smart_home");
  }

  private pruneConfirmations(): void {
    const now = Date.now();
    for (const [id, item] of this.pendingConfirmations.entries()) {
      if (item.expires_at_ms <= now) {
        this.pendingConfirmations.delete(id);
      }
    }
  }

  listDevices(ownerId: string): HomeHubDeviceRecord[] {
    const cleanOwner = String(ownerId || "").trim();
    if (!cleanOwner) return [];
    return this.loadAll()
      .filter((d) => d.owner_id === cleanOwner)
      .map((d) => {
        const hubLive = d.hub_device_id
          ? this.wsHub.isDeviceConnected(d.hub_device_id, cleanOwner)
          : this.wsHub.findHomeHubForOwner(cleanOwner) !== null;
        return {
          ...d,
          online: Boolean(d.online && hubLive),
        };
      });
  }

  registerDevice(input: {
    owner_id: string;
    hub_device_id?: string;
    device_id?: string;
    name: string;
    type: string;
    room: string;
    state?: Record<string, unknown>;
    online?: boolean;
  }): { ok: boolean; device?: HomeHubDeviceRecord; error?: string; statusCode?: number } {
    const ownerId = String(input.owner_id || "").trim();
    const name = String(input.name || "").trim().slice(0, 64);
    const type = String(input.type || "").trim().toLowerCase().slice(0, 40);
    const room = String(input.room || "").trim().slice(0, 64);
    if (!ownerId || !name || !type || !room) {
      return {
        ok: false,
        statusCode: 400,
        error: "owner_id, name, type, and room are required.",
      };
    }
    const id =
      slugId(input.device_id || "") ||
      slugId(`${room}_${name}_${type}`) ||
      `home_${crypto.randomBytes(4).toString("hex")}`;
    const all = this.loadAll();
    const existingIdx = all.findIndex((d) => d.device_id === id);
    if (existingIdx >= 0 && all[existingIdx].owner_id !== ownerId) {
      return {
        ok: false,
        statusCode: 403,
        error: "Device is registered to a different owner.",
      };
    }
    const now = new Date().toISOString();
    const nextState =
      input.state && typeof input.state === "object" && !Array.isArray(input.state)
        ? { ...input.state }
        : existingIdx >= 0
          ? { ...all[existingIdx].state }
          : { power: "off" };
    const record: HomeHubDeviceRecord = {
      device_id: id,
      owner_id: ownerId,
      ...(input.hub_device_id ? { hub_device_id: slugId(input.hub_device_id) } : existingIdx >= 0 && all[existingIdx].hub_device_id ? { hub_device_id: all[existingIdx].hub_device_id } : {}),
      name,
      type,
      room,
      state: nextState,
      online: input.online !== undefined ? Boolean(input.online) : true,
      last_seen_at: now,
      updated_at: now,
    };
    if (existingIdx >= 0) all[existingIdx] = record;
    else all.push(record);
    this.saveAll(all);
    return { ok: true, device: record };
  }

  reconcileHubStateSync(input: {
    owner_id: string;
    hub_device_id: string;
    devices: Array<{
      device_id?: string;
      name?: string;
      type?: string;
      room?: string;
      state?: Record<string, unknown>;
      online?: boolean;
    }>;
  }): HomeHubDeviceRecord[] {
    const ownerId = String(input.owner_id || "").trim();
    const hubId = slugId(input.hub_device_id);
    if (!ownerId || !hubId || !Array.isArray(input.devices)) return [];
    const synced: HomeHubDeviceRecord[] = [];
    for (const item of input.devices) {
      if (!item || !item.name || !item.type || !item.room) continue;
      const res = this.registerDevice({
        owner_id: ownerId,
        hub_device_id: hubId,
        device_id: item.device_id,
        name: item.name,
        type: item.type,
        room: item.room,
        state: item.state && typeof item.state === "object" ? item.state : {},
        online: item.online !== false,
      });
      if (res.ok && res.device) synced.push(res.device);
    }
    return synced;
  }

  markHubOffline(hubDeviceId: string, ownerId?: string): void {
    const cleanHub = slugId(hubDeviceId);
    if (!cleanHub) return;
    const all = this.loadAll();
    let changed = false;
    const now = new Date().toISOString();
    for (const d of all) {
      if (d.hub_device_id === cleanHub && (!ownerId || d.owner_id === ownerId)) {
        d.online = false;
        d.updated_at = now;
        changed = true;
      }
    }
    if (changed) this.saveAll(all);
  }

  updateDevice(input: {
    owner_id: string;
    device_id: string;
    name?: string;
    room?: string;
    type?: string;
  }): { ok: boolean; device?: HomeHubDeviceRecord; error?: string; statusCode?: number } {
    const ownerId = String(input.owner_id || "").trim();
    const targetId = slugId(input.device_id || "");
    if (!ownerId || !targetId) {
      return { ok: false, statusCode: 400, error: "owner_id and device_id are required." };
    }
    const all = this.loadAll();
    const idx = all.findIndex((d) => d.device_id === targetId);
    if (idx < 0) {
      return { ok: false, statusCode: 404, error: `Home device '${targetId}' not found.` };
    }
    if (all[idx].owner_id !== ownerId) {
      return { ok: false, statusCode: 403, error: "Access denied: device belongs to another owner." };
    }
    const nextName = input.name !== undefined ? String(input.name).trim().slice(0, 64) : all[idx].name;
    const nextRoom = input.room !== undefined ? String(input.room).trim().slice(0, 64) : all[idx].room;
    const nextType = input.type !== undefined ? String(input.type).trim().toLowerCase().slice(0, 40) : all[idx].type;
    if (!nextName || !nextRoom || !nextType) {
      return { ok: false, statusCode: 400, error: "name, room, and type cannot be empty." };
    }
    const updated: HomeHubDeviceRecord = {
      ...all[idx],
      name: nextName,
      room: nextRoom,
      type: nextType,
      updated_at: new Date().toISOString(),
    };
    all[idx] = updated;
    this.saveAll(all);
    return { ok: true, device: updated };
  }

  removeDevice(input: {
    owner_id: string;
    device_id: string;
  }): { ok: boolean; removed?: HomeHubDeviceRecord; error?: string; statusCode?: number } {
    const ownerId = String(input.owner_id || "").trim();
    const targetId = slugId(input.device_id || "");
    if (!ownerId || !targetId) {
      return { ok: false, statusCode: 400, error: "owner_id and device_id are required." };
    }
    const all = this.loadAll();
    const idx = all.findIndex((d) => d.device_id === targetId);
    if (idx < 0) {
      return { ok: false, statusCode: 404, error: `Home device '${targetId}' not found.` };
    }
    if (all[idx].owner_id !== ownerId) {
      return { ok: false, statusCode: 403, error: "Access denied: device belongs to another owner." };
    }
    const [removed] = all.splice(idx, 1);
    this.saveAll(all);
    for (const [confId, item] of this.pendingConfirmations.entries()) {
      if (item.device_id === targetId) this.pendingConfirmations.delete(confId);
    }
    return { ok: true, removed };
  }

  private resolveTarget(
    ownerId: string,
    query: { name?: string; room?: string; device_id?: string }
  ): { device?: HomeHubDeviceRecord; status?: "not_found" | "ambiguous" | "forbidden"; message?: string } {
    const all = this.loadAll();
    if (query.device_id) {
      const targetId = slugId(query.device_id);
      const exactAny = all.find((d) => d.device_id === targetId);
      if (exactAny && exactAny.owner_id !== ownerId) {
        return { status: "forbidden", message: "Access denied: device belongs to another owner." };
      }
      if (exactAny) return { device: exactAny };
    }

    const qName = normKey(query.name || "");
    const qRoom = normKey(query.room || "");
    if (!qName) {
      return { status: "not_found", message: "Device name and room are required." };
    }
    const owned = all.filter((d) => d.owner_id === ownerId);
    const matching = owned.filter((d) => {
      const nameMatch = normKey(d.name) === qName || normKey(d.type) === qName;
      if (!nameMatch) return false;
      if (!qRoom) return true;
      return normKey(d.room) === qRoom;
    });
    if (matching.length === 0) {
      const crossOwner = all.some(
        (d) => d.owner_id !== ownerId && normKey(d.name) === qName && (!qRoom || normKey(d.room) === qRoom)
      );
      if (crossOwner) {
        return { status: "forbidden", message: "Access denied: device belongs to another owner." };
      }
      return {
        status: "not_found",
        message: qRoom
          ? `No registered home device named '${query.name}' in room '${query.room}'.`
          : `No registered home device named '${query.name}'.`,
      };
    }
    if (matching.length > 1) {
      return {
        status: "ambiguous",
        message: `Multiple home devices match '${query.name}'. Specify the exact room.`,
      };
    }
    return { device: matching[0] };
  }

  getDeviceState(input: {
    owner_id: string;
    name?: string;
    room?: string;
    device_id?: string;
  }): HomeCommandOutcome {
    const resolved = this.resolveTarget(input.owner_id, input);
    if (!resolved.device) {
      return {
        ok: false,
        status: resolved.status || "not_found",
        executed: false,
        verified_readback: false,
        message: resolved.message || "Device not found.",
      };
    }
    const dev = resolved.device;
    const hub = dev.hub_device_id
      ? this.wsHub.findTargetDevice(dev.hub_device_id, input.owner_id)
      : this.wsHub.findHomeHubForOwner(input.owner_id);
    const liveOnline = Boolean(dev.online && hub);
    const snapshot: HomeHubDeviceRecord = { ...dev, online: liveOnline };
    return {
      ok: true,
      status: liveOnline ? "read_only" : "offline",
      executed: false,
      verified_readback: false,
      device: snapshot,
      state: { ...dev.state },
      message: liveOnline
        ? `${dev.name} in ${dev.room} is online.`
        : `${dev.name} in ${dev.room} is offline.`,
    };
  }

  async executeCommand(input: {
    owner_id: string;
    session_id: string;
    name?: string;
    room?: string;
    device_id?: string;
    action: string;
    params?: Record<string, unknown>;
    confirmed?: boolean;
    confirmation_id?: string;
    timeoutMs?: number;
  }): Promise<HomeCommandOutcome> {
    this.pruneConfirmations();
    const ownerId = String(input.owner_id || "").trim();
    const sessionId = String(input.session_id || "").trim();
    const action = String(input.action || "").trim().toLowerCase();
    const params = input.params && typeof input.params === "object" ? { ...input.params } : {};

    if (!ownerId || !sessionId || !action) {
      return {
        ok: false,
        status: "failed",
        executed: false,
        verified_readback: false,
        message: "owner_id, session_id, and action are required.",
      };
    }

    if (action === "status" || action === "read" || action === "get_state") {
      return this.getDeviceState({
        owner_id: ownerId,
        name: input.name,
        room: input.room,
        device_id: input.device_id,
      });
    }

    const resolved = this.resolveTarget(ownerId, input);
    if (!resolved.device) {
      return {
        ok: false,
        status: resolved.status || "not_found",
        executed: false,
        verified_readback: false,
        message: resolved.message || "Device not found.",
      };
    }
    const dev = resolved.device;

    const hub = dev.hub_device_id
      ? this.wsHub.findTargetDevice(dev.hub_device_id, ownerId)
      : this.wsHub.findHomeHubForOwner(ownerId);
    if (!hub) {
      return {
        ok: false,
        status: dev.online === false ? "offline" : "bridge_not_connected",
        executed: false,
        verified_readback: false,
        device: { ...dev, online: false },
        message:
          dev.online === false
            ? `${dev.name} in ${dev.room} is offline. No action was executed.`
            : `No home hub bridge is connected for ${dev.name} in ${dev.room}. No action was executed.`,
      };
    }
    if (!dev.online) {
      return {
        ok: false,
        status: "offline",
        executed: false,
        verified_readback: false,
        device: { ...dev, online: false },
        message: `${dev.name} in ${dev.room} is offline. No action was executed.`,
      };
    }

    if (isSecurityApertureDevice(dev)) {
      let approved = false;
      const canonicalizeParams = (obj: Record<string, unknown>): string => {
        const sorted: Record<string, unknown> = {};
        for (const k of Object.keys(obj).sort()) {
          sorted[k] = obj[k];
        }
        return JSON.stringify(sorted);
      };
      if (input.confirmed && input.confirmation_id) {
        const pending = this.pendingConfirmations.get(input.confirmation_id);
        if (
          pending &&
          pending.owner_id === ownerId &&
          pending.session_id === sessionId &&
          pending.device_id === dev.device_id &&
          pending.action === action &&
          canonicalizeParams(pending.params) === canonicalizeParams(params)
        ) {
          approved = true;
          this.pendingConfirmations.delete(input.confirmation_id);
        }
      }
      if (!approved) {
        const confId = `hconf_${Date.now().toString(36)}_${crypto.randomBytes(4).toString("hex")}`;
        const nowMs = Date.now();
        this.pendingConfirmations.set(confId, {
          confirmation_id: confId,
          owner_id: ownerId,
          session_id: sessionId,
          device_id: dev.device_id,
          name: dev.name,
          room: dev.room,
          type: dev.type,
          action,
          params,
          created_at_ms: nowMs,
          expires_at_ms: nowMs + CONFIRM_TTL_MS,
        });
        return {
          ok: false,
          status: "confirmation_required",
          executed: false,
          verified_readback: false,
          confirmation_id: confId,
          device: dev,
          message: `Explicit confirmation in this same conversation is required before executing '${action}' on '${dev.name}' in '${dev.room}'.`,
        };
      }
    }

    const execRes = await this.wsHub.sendCommand({
      device_id: hub.device_id,
      owner_id: ownerId,
      action: "home_control",
      params: {
        device_id: dev.device_id,
        name: dev.name,
        type: dev.type,
        room: dev.room,
        action,
        params,
      },
      timeoutMs: input.timeoutMs ?? 4000,
    });

    if (!execRes || !execRes.ok) {
      return {
        ok: false,
        status: execRes?.dispatch_mode === "permission_denied" ? "forbidden" : "failed",
        executed: false,
        verified_readback: false,
        device: dev,
        message: execRes?.message || `Home hub did not acknowledge '${action}' for ${dev.name} in ${dev.room}.`,
      };
    }

    const readRes = await this.wsHub.sendCommand({
      device_id: hub.device_id,
      owner_id: ownerId,
      action: "home_read_state",
      params: {
        device_id: dev.device_id,
        name: dev.name,
        type: dev.type,
        room: dev.room,
      },
      timeoutMs: input.timeoutMs ?? 4000,
    });

    if (!readRes || !readRes.ok || !readRes.data || typeof readRes.data !== "object") {
      return {
        ok: false,
        status: "failed",
        executed: true,
        verified_readback: false,
        device: dev,
        message: `Command dispatched to ${dev.name} in ${dev.room}, but state read-back failed.`,
      };
    }

    const reportedState =
      readRes.data.state && typeof readRes.data.state === "object" && !Array.isArray(readRes.data.state)
        ? (readRes.data.state as Record<string, unknown>)
        : (readRes.data as Record<string, unknown>);
    const all = this.loadAll();
    const idx = all.findIndex((d) => d.device_id === dev.device_id && d.owner_id === ownerId);
    const now = new Date().toISOString();
    const updated: HomeHubDeviceRecord = {
      ...dev,
      state: { ...reportedState },
      online: true,
      last_seen_at: now,
      updated_at: now,
    };
    if (idx >= 0) {
      all[idx] = updated;
      this.saveAll(all);
    }

    return {
      ok: true,
      status: "executed",
      executed: true,
      verified_readback: true,
      device: updated,
      state: updated.state,
      message: `${updated.name} in ${updated.room} executed '${action}' and state was read back from the hub.`,
    };
  }
}
