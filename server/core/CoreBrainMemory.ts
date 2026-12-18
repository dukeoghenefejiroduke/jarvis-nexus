import { GoogleGenAI } from "@google/genai";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

import { isValidSecretKey } from "../../src/config.js";
import {
  compileHologramContract,
  type EarthMarker,
  HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE,
  type HolographicOutputContract,
  OTUOKE_BAYELSA_ANCHOR,
  type ProceduralPrimitiveSpec,
  tryParseStrictJsonContract,
} from "../../src/hologramCompiler.js";
import {
  getMindscapeAgentMeta,
  type MindscapeAgentId,
  resolveAudienceTier,
} from "../../src/mindscape.js";

export type MyAppAccessLevel = "READ_ONLY" | "ASK_FIRST" | "TRUSTED" | "BLOCKED";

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
    `);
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
        String(input.locationName || OTUOKE_BAYELSA_ANCHOR.locationName).slice(0, 140),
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

    const sharedContextBlock = [
      `Active Specialist: ${meta.codename} (${meta.title}) | Tier: ${activeTier} | Engine: ${meta.mcuEngine}`,
      meta.personaPrompt,
      HOLOGRAPHIC_OS_SYSTEM_DIRECTIVE,
      sharedTurns.length > 0
        ? `Shared 24-AI Memory History:\n${sharedTurns
            .map((t) => `[${t.selected_ai}/${t.role}]: ${t.content.slice(0, 220)}`)
            .join("\n")}`
        : "Shared 24-AI Memory History: Empty",
      latestCoord
        ? `Latest Spatial Anchor: ${latestCoord.location_name} (${latestCoord.lat}, ${latestCoord.lon})`
        : `Default Spatial Anchor: ${OTUOKE_BAYELSA_ANCHOR.locationName} (${OTUOKE_BAYELSA_ANCHOR.lat}, ${OTUOKE_BAYELSA_ANCHOR.lon})`,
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
