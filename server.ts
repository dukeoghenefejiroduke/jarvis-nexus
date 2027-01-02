import express, { Express, NextFunction, Request, Response } from "express";
import crypto from "node:crypto";
import fs from "node:fs";
import http, { type Server as HttpServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Agent, executeToolGuarded, resolveMindscapeRoute } from "./src/agent.js";
import {
  Config,
  GEMINI_FLASH_MODELS,
  getActiveOptionalProviders,
  GROQ_GUARD_MODELS,
  GROQ_VISION_MODEL,
  GROQ_WHISPER_MODELS,
  isValidSecretKey,
  OPENROUTER_FREE_MODELS,
  OPENROUTER_VISION_FREE_MODELS,
} from "./src/config.js";
import { ContextManager } from "./src/context.js";
import { engineHealthTracker } from "./src/engineHealth.js";
import { FileManager } from "./src/fileManager.js";
import {
  GeminiProvider,
  generateImageWithGemini,
  type ImageAttachment,
  mapAgentToGeminiVoice,
  parseDataUrlImage,
  synthesizeSpeechWithGemini,
  transcribeAudioWithGemini,
} from "./src/geminiProvider.js";
import { compileHologramContract } from "./src/hologramCompiler.js";
import {
  GroqProvider,
  transcribeAudioWithGroq,
  type GroqFetchFn,
} from "./src/groqProvider.js";
import {
  buildCanonicalUserProfile,
  buildSpeakText,
  canonicalizeFactKey,
  cleanAndDeduplicateFacts,
  evaluateEnvHealth,
  gateProfileMemoriesReadTime,
  isOperationalMemoryKey,
  isPollutedScheduleTitle,
  isValidMongoUri,
  renderCanonicalProfileSummary,
  validateCanonicalFact,
  validateMemoryWriteCandidate,
} from "./src/invariants.js";
import { HomeHubRegistry } from "./src/homeHub.js";
import { LocalAssistantSuite } from "./src/localAssistantSuite.js";
import { ObservabilityTracker } from "./src/observability.js";
import { routeSuiteChatCommand } from "./src/suiteChatRouter.js";
import {
  getMindscapeAgentMeta,
  MCU_24_AI_ROSTER,
  MINDSCAPE_AGENTS,
  MindscapeService,
  UserProfile,
  VISION_8_ENGINES,
  VISION_24_FACES,
} from "./src/mindscape.js";
import { type BaseModelProvider, getModelProvider, RouterModelProvider } from "./src/models.js";
import {
  MongoPersistenceManager,
  type PermissionScope,
  type ProjectBuildRecord,
  assertSafeMongoValue,
} from "./src/mongoPersistence.js";
import {
  MongoCollectionBackendAdapter,
  type PersistentBackendAdapter,
  PersistentPrimaryCoordinator,
  type PersistentStateType,
  type PersistentWriteResult,
} from "./src/persistentPrimary.js";
import { ProtocolEngine } from "./src/protocols.js";
import {
  handleCulturalCompare,
  handleCulturalFavoritesDelete,
  handleCulturalFavoritesGet,
  handleCulturalFavoritesPost,
  handleCulturalGeographic,
  handleCulturalRecommend,
  handleCulturalTrending,
} from "./src/qloo.js";
import {
  isPublicDemo,
  parseAllowedOrigins,
  redactSecrets,
  safeExceptionMessage,
} from "./src/security.js";
import {
  AuditManager,
  MemoryStore,
  registerBuiltinSkills,
  ReminderStore,
  SkillRegistry,
  TaskStore,
  TelemetryManager,
  TimerStore,
} from "./src/stores.js";
import { ToolRegistry } from "./src/tools.js";
import {
  checkPublicLinkStatus,
  generate3dScript,
  selfHealScript,
  validateAndAnnotateLinksInResponse,
  webFetchExtract,
  webWorkflow,
} from "./src/webAndSelfHeal.js";
import { CoreBrainMemory, getHealthNotesVaultStatus } from "./server/core/CoreBrainMemory.js";
import { type AppStatePromptContext } from "./server/core/UnrestrictedV7Prompt.js";
import { SystemWatchdog } from "./server/core/SystemWatchdog.js";
import { HardwareSyncBridge } from "./server/hardware/HardwareSyncBridge.js";
import {
  dispatchWithHonestAckTimeout,
  resolveHardwareActionKind,
  verifySpecificConfirmationPhrase,
} from "./src/hardwareGate.js";
import {
  attachWizeyWebSocketBridge,
  WizeyWebSocketBridgeHub,
} from "./src/wsBridge.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

class RateLimiter {
  private requests = new Map<string, number[]>();
  constructor(
    private maxRequests = 40,
    private windowSeconds = 60
  ) {}

  isAllowed(clientIp: string): boolean {
    const now = Date.now() / 1000;
    const windowStart = now - this.windowSeconds;
    const recent = (this.requests.get(clientIp) || []).filter(
      (t) => t > windowStart
    );
    if (recent.length >= this.maxRequests) {
      this.requests.set(clientIp, recent);
      return false;
    }
    recent.push(now);
    this.requests.set(clientIp, recent);
    return true;
  }
}

function validCommitSha(val?: string): string | null {
  const candidate = (val || "").trim();
  if (/^[0-9a-fA-F]{7,64}$/.test(candidate)) return candidate;
  return null;
}

const PKG_VERSION: string = (() => {
  try {
    const pkgPath = path.resolve(__dirname, "..", "package.json");
    const directPkgPath = path.resolve(__dirname, "package.json");
    const target = fs.existsSync(directPkgPath) ? directPkgPath : pkgPath;
    if (fs.existsSync(target)) {
      const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { version?: string };
      if (parsed.version && typeof parsed.version === "string") {
        return parsed.version.trim();
      }
    }
  } catch {
    // ignore package.json read errors
  }
  return "1.0.0";
})();

const SERVER_STARTED_AT = new Date().toISOString();
const SERVER_BOOT_BUILD_TOKEN = crypto
  .createHash("sha256")
  .update(`${PKG_VERSION}:${SERVER_STARTED_AT}:${process.pid}`)
  .digest("hex")
  .slice(0, 10);

function getDeploymentInfo(): {
  version: string;
  commit_sha: string;
  commit_source: string;
  build_id: string;
  started_at: string;
  deployment_platform: "render" | "local";
  deployment_identity_available: boolean;
} {
  const version = (process.env.APP_VERSION || "").trim() || PKG_VERSION || "unknown";
  const onRender =
    (process.env.RENDER || "").trim().toLowerCase() === "true" ||
    "RENDER_GIT_COMMIT" in process.env;

  const sha = onRender
    ? validCommitSha(process.env.RENDER_GIT_COMMIT)
    : validCommitSha(process.env.APP_COMMIT_SHA);
  const source = onRender ? "RENDER_GIT_COMMIT" : "APP_COMMIT_SHA";
  const explicitBuildId = (process.env.APP_BUILD_ID || "").trim();
  const build_id = explicitBuildId || sha || `${version}-${SERVER_BOOT_BUILD_TOKEN}`;

  return {
    version,
    commit_sha: sha || "unknown",
    commit_source: sha ? source : "unavailable",
    build_id,
    started_at: SERVER_STARTED_AT,
    deployment_platform: onRender ? "render" : "local",
    deployment_identity_available: sha !== null,
  };
}

function getProviderMode(): string {
  const groqOk = isValidSecretKey(Config.GROQ_API_KEY);
  const mistralOk = isValidSecretKey(Config.MISTRAL_API_KEY);
  const cerebrasOk = isValidSecretKey(Config.CEREBRAS_API_KEY);
  const openrouterOk = isValidSecretKey(Config.OPENROUTER_API_KEY);
  const nebiusConfigured = isValidSecretKey(Config.NEBIUS_API_KEY);

  if (Config.MODEL_PROVIDER === "groq") {
    return groqOk
      ? `Groq: active (${Config.GROQ_MODEL})`
      : "Offline Mode Active (Missing GROQ_API_KEY — Local Tools Only)";
  }
  if (Config.MODEL_PROVIDER === "mistral") {
    return mistralOk
      ? `Mistral: active (${Config.MISTRAL_MODEL})`
      : "Offline Fallback (Missing MISTRAL_API_KEY)";
  }
  if (Config.MODEL_PROVIDER === "cerebras") {
    return cerebrasOk
      ? `Cerebras: active (${Config.CEREBRAS_MODEL})`
      : "Offline Fallback (Missing CEREBRAS_API_KEY)";
  }
  if (Config.MODEL_PROVIDER === "openrouter") {
    return openrouterOk
      ? `OpenRouter: active (${Config.OPENROUTER_MODEL})`
      : "Offline Fallback (Missing OPENROUTER_API_KEY)";
  }
  if (Config.MODEL_PROVIDER === "nebius") {
    return nebiusConfigured
      ? "Active (Nebius Token Factory / NVIDIA Nemotron)"
      : "Offline Fallback (Missing NEBIUS_API_KEY)";
  }

  // Auto-router summary
  const activeProviders: string[] = [];
  if (groqOk) activeProviders.push(`Groq: active (${Config.GROQ_MODEL})`);
  if (isValidSecretKey(Config.GEMINI_API_KEY)) activeProviders.push(`Gemini: active (${Config.GEMINI_MODEL})`);
  if (openrouterOk) activeProviders.push(`OpenRouter: active (${Config.OPENROUTER_MODEL})`);
  if (mistralOk) activeProviders.push(`Mistral: active (${Config.MISTRAL_MODEL})`);
  if (cerebrasOk) activeProviders.push(`Cerebras: active (${Config.CEREBRAS_MODEL})`);
  if (nebiusConfigured) activeProviders.push("Nebius: active");

  if (activeProviders.length > 0) {
    return activeProviders.join(" · ");
  }
  return groqOk
    ? `Groq: active (${Config.GROQ_MODEL})`
    : "Offline Mode Active (Missing Cloud API Keys — Local Tools Only)";
}

export interface ServerContext {
  app: Express;
  memoryStore: MemoryStore;
  taskStore: TaskStore;
  reminderStore: ReminderStore;
  fileManager: FileManager;
  auditManager: AuditManager;
  skillRegistry: SkillRegistry;
  contextManager: ContextManager;
  mindscape: MindscapeService;
  toolRegistry: ToolRegistry;
  agent: Agent;
  protocolEngine: ProtocolEngine;
  telemetryManager: TelemetryManager;
  mongoPersistence: MongoPersistenceManager;
  persistentCoordinator: PersistentPrimaryCoordinator;
  wsHub: WizeyWebSocketBridgeHub;
  coreMemory: CoreBrainMemory;
  hardwareBridge: HardwareSyncBridge;
  systemWatchdog: SystemWatchdog;
  assistantSuite: LocalAssistantSuite;
  initPersistence: () => Promise<void>;
  hydrateCloudState: () => ReturnType<CoreBrainMemory["hydrateFromCloudMirror"]>;
  setCloudHydrationPromise: (p: Promise<unknown>) => void;
  attachWebSocketBridge: (server: HttpServer) => () => void;
}

export function createMindscapeApp(options?: {
  workspaceDir?: string;
  stateDir?: string;
  dataDir?: string;
  dbPath?: string;
  seedWorkspace?: boolean;
  whisperFetchFn?: GroqFetchFn;
  visionRouter?: RouterModelProvider;
  modelProvider?: string;
  provider?: BaseModelProvider;
  enableCron?: boolean;
  persistentAdapter?: PersistentBackendAdapter;
  allowUnconfiguredVaultOnBoot?: boolean;
}): ServerContext {
  const generalRateMax = Number(process.env.RATE_LIMIT_MAX_PER_MIN || 360) || 360;
  const rateLimiter = new RateLimiter(isPublicDemo() ? 40 : generalRateMax, 60);
  const guestRateLimiter = new RateLimiter(20, 60);
  const authRateLimiter = new RateLimiter(12, 60);
  const observability = new ObservabilityTracker();
  const allowedCorsOrigins = parseAllowedOrigins();

  let cloudHydrationPromise: Promise<unknown> | null = null;
  const setCloudHydrationPromise = (p: Promise<unknown>) => {
    cloudHydrationPromise = p;
  };
  const waitForCloudReady = async (): Promise<void> => {
    if (!cloudHydrationPromise) return;
    try {
      await Promise.race([
        cloudHydrationPromise,
        new Promise((resolve) => setTimeout(resolve, 4500)),
      ]);
    } catch {
      // Proceed with local SQLite if cloud hydration fails or times out
    }
  };

  function getClientIp(req: Request): string {
    let ip = req.socket.remoteAddress || "unknown";
    if (
      ["true", "1", "yes"].includes(
        (process.env.JARVIS_TRUST_PROXY || "true").toLowerCase()
      )
    ) {
      const xff = req.headers["x-forwarded-for"];
      if (typeof xff === "string" && xff.trim()) {
        ip = xff.split(",")[0].trim();
      }
    }
    return ip;
  }

  const fileManager = new FileManager(
    options?.workspaceDir || process.env.JARVIS_WORKSPACE
  );
  const resolvedStateDir =
    options?.stateDir ||
    options?.dataDir ||
    (options?.workspaceDir
      ? path.join(path.dirname(fileManager.workspaceDir), `${path.basename(fileManager.workspaceDir)}_state`)
      : path.join(path.dirname(fileManager.workspaceDir), "state"));

  const memoryStore = new MemoryStore(path.join(resolvedStateDir, "memories.json"));
  const taskStore = new TaskStore(path.join(resolvedStateDir, "tasks.json"));
  const reminderStore = new ReminderStore(
    path.join(resolvedStateDir, "reminders.json")
  );
  const timerStore = new TimerStore(path.join(resolvedStateDir, "timers.json"));
  const redactedErrorLog: Array<{
    id: number;
    timestamp: string;
    source: string;
    message: string;
    status_code?: number;
  }> = [];
  let nextErrorLogId = 1;
  const pushRedactedError = (source: string, rawMsg: string, statusCode?: number) => {
    redactedErrorLog.push({
      id: nextErrorLogId++,
      timestamp: new Date().toISOString(),
      source: String(source || "server").slice(0, 48),
      message: redactSecrets(String(rawMsg || "Unknown error")).slice(0, 320),
      ...(statusCode !== undefined ? { status_code: statusCode } : {}),
    });
    if (redactedErrorLog.length > 100) {
      redactedErrorLog.splice(0, redactedErrorLog.length - 100);
    }
  };
  const auditManager = new AuditManager(path.join(resolvedStateDir, "audit.json"));
  const skillRegistry = new SkillRegistry();
  registerBuiltinSkills(skillRegistry);
  const contextManager = new ContextManager(
    memoryStore,
    taskStore,
    fileManager,
    skillRegistry
  );
  const mindscape = new MindscapeService(
    memoryStore,
    taskStore,
    fileManager,
    auditManager,
    reminderStore
  );
  const mongoPersistence = new MongoPersistenceManager(resolvedStateDir);
  const mongoUriConfigured = isValidMongoUri(process.env.MONGODB_URI);
  const primaryAdapter: PersistentBackendAdapter | null =
    options?.persistentAdapter ??
    (mongoUriConfigured
      ? new MongoCollectionBackendAdapter(
          () => mongoPersistence.getDb(),
          () => mongoPersistence.ensureMongoReady()
        )
      : null);
  const persistentCoordinator = new PersistentPrimaryCoordinator(
    resolvedStateDir,
    primaryAdapter,
    Boolean(options?.persistentAdapter || mongoUriConfigured)
  );
  const sseClients = new Set<Response>();
  let wsHub!: WizeyWebSocketBridgeHub;
  let homeHub!: HomeHubRegistry;
  let hardwareBridge!: HardwareSyncBridge;

  const broadcastSync = (eventName: string, payload: Record<string, unknown>) => {
    const packet = `event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const client of sseClients) {
      try {
        client.write(packet);
      } catch {
        sseClients.delete(client);
      }
    }
    try {
      wsHub?.broadcastSyncEvent(eventName, payload);
    } catch {
      // ignore ws broadcast failure
    }
  };

  wsHub = new WizeyWebSocketBridgeHub({
    hooks: {
      onDeviceOnline: (reg) => {
        mindscape.registerLiveBridgeDevice(reg);
        hardwareBridge?.registerBoundDevice({
          deviceId: reg.device_id,
          ...(reg.owner_id ? { ownerId: reg.owner_id } : {}),
          platform: reg.platform,
          label: reg.label,
          capabilities: reg.capabilities,
          online: true,
        });
        void mongoPersistence
          .registerOrUpdateDevice({
            device_id: reg.device_id,
            ...(reg.owner_id ? { owner_id: reg.owner_id } : {}),
            platform: reg.platform,
            label: reg.name || reg.label,
            capabilities: reg.capabilities,
            online: true,
            permission_granted: reg.permission_granted,
          })
          .then((device) => broadcastSync("devices_update", { device }))
          .catch(() => undefined);
      },
      onDeviceOffline: (deviceId, ownerId) => {
        mindscape.markLiveBridgeDeviceOffline(deviceId);
        hardwareBridge?.markBoundDeviceOffline(deviceId);
        homeHub?.markHubOffline(deviceId, ownerId);
        void mongoPersistence
          .markDeviceOffline(deviceId)
          .then(() => broadcastSync("devices_update", { device_id: deviceId, online: false }))
          .catch(() => undefined);
      },
      onDeviceTelemetry: (deviceId, telemetry) => {
        mindscape.updateDeviceTelemetry(telemetry);
        const rec = deviceId
          ? hardwareBridge?.updateBoundDeviceTelemetry(deviceId, telemetry) || null
          : null;
        const battPct =
          rec?.battery.level_pct !== null && rec?.battery.level_pct !== undefined
            ? rec.battery.level_pct
            : typeof telemetry.battery_pct === "number"
              ? telemetry.battery_pct
              : undefined;
        const storageGb =
          typeof telemetry.storage_free_gb === "number"
            ? telemetry.storage_free_gb
            : undefined;
        if (deviceId && (battPct !== undefined || storageGb !== undefined)) {
          void mongoPersistence
            .registerOrUpdateDevice({
              device_id: deviceId,
              platform: rec?.platform,
              battery_pct: battPct ?? undefined,
              storage_free_gb: storageGb,
              online: true,
            })
            .catch(() => undefined);
        }
      },
      onStateSync: (payload) => {
        if (payload.owner_id && Array.isArray(payload.devices)) {
          homeHub?.reconcileHubStateSync({
            owner_id: payload.owner_id,
            hub_device_id: payload.device_id,
            devices: payload.devices.map((d) => ({
              device_id: typeof d.device_id === "string" ? d.device_id : undefined,
              name: typeof d.name === "string" ? d.name : undefined,
              type: typeof d.type === "string" ? d.type : undefined,
              room: typeof d.room === "string" ? d.room : undefined,
              state:
                d.state && typeof d.state === "object" && !Array.isArray(d.state)
                  ? (d.state as Record<string, unknown>)
                  : {},
              online: d.online !== false,
            })),
          });
        }
      },
    },
  });
  homeHub = new HomeHubRegistry({ memoryStore, wsHub });
  mindscape.attachBridgeHub(wsHub);
  const toolRegistry = new ToolRegistry(
    memoryStore,
    taskStore,
    fileManager,
    skillRegistry,
    contextManager,
    mindscape,
    timerStore
  );
  toolRegistry.attachDeviceInfrastructure({ wsHub, mongoPersistence, timerStore });
  const agent = new Agent(
    options?.provider ??
      (options?.modelProvider ? getModelProvider(options.modelProvider) : getModelProvider()),
    toolRegistry,
    contextManager,
    undefined,
    10,
    mindscape
  );
  const protocolEngine = new ProtocolEngine(
    memoryStore,
    taskStore,
    fileManager,
    mindscape
  );
  const telemetryManager = new TelemetryManager();
  const resolvedCoreDbPath =
    options?.dbPath ||
    (!options?.stateDir ? process.env.MINDSCAPE_DB_PATH?.trim() : "") ||
    undefined;
  const coreMemory = new CoreBrainMemory({
    ...(resolvedCoreDbPath ? { dbPath: resolvedCoreDbPath } : { stateDir: resolvedStateDir }),
    ...(options?.allowUnconfiguredVaultOnBoot ? { allowUnconfiguredVaultOnBoot: true } : {}),
  });
  coreMemory.attachCloudMirror(mongoPersistence);
  coreMemory.purgeAllPollutedData();
  memoryStore.cleanLegacyMemories(true);
  taskStore.cleanLegacyTasks(true);
  reminderStore.cleanLegacyReminders(true);
  hardwareBridge = new HardwareSyncBridge({
    coreMemory,
    wsHub,
    mongoPersistence,
    taskStore,
    reminderStore,
    broadcastSse: broadcastSync,
    enableCronSchedule: Boolean(options?.enableCron),
  });
  toolRegistry.attachDeviceInfrastructure({
    wsHub,
    mongoPersistence,
    coreMemory,
    hardwareBridge,
  });
  const systemWatchdog = new SystemWatchdog({
    coreMemory,
    wsHub,
    backupDir: path.join(resolvedStateDir, "backups"),
    enableCron: Boolean(options?.enableCron),
  });
  let assistantSuite!: LocalAssistantSuite;
  assistantSuite = new LocalAssistantSuite({
    stateDir: resolvedStateDir,
    taskStore,
    reminderStore,
    broadcastSse: broadcastSync,
    enableScheduler: Boolean(options?.enableCron),
    defaultTimezone: "Africa/Lagos",
    onRoutineTrigger: async (routine, action) => {
      const savedCity = memoryStore.getMemory("home_city")?.value || memoryStore.getMemory("city")?.value || null;
      const result = await routeSuiteChatCommand({
        message: action,
        ownerId: routine.owner_id,
        isGuest: false,
        suite: assistantSuite,
        fileManager,
        timerStore,
        savedCity,
        timezone: routine.timezone,
      });
      if (result.handled && result.response) {
        broadcastSync("routine_result", {
          routine_id: routine.id,
          owner_id: routine.owner_id,
          name: routine.name,
          action,
          response: result.response,
          suite_action: result.suite_action || null,
          ran_at: new Date().toISOString(),
        });
      }
    },
  });
  assistantSuite.attachMongoMirror({
    isConnected: () => mongoPersistence.getPersistenceMode() === "mongodb",
    upsertSuiteDoc: (col, key, doc) => mongoPersistence.upsertSuiteDoc(col, key, doc),
    deleteSuiteDoc: (col, key) => mongoPersistence.deleteSuiteDoc(col, key),
    readSuiteCollection: (col) => mongoPersistence.readSuiteCollection(col),
    setMongoSequenceFloor: (name, floor) => mongoPersistence.setMongoSequenceFloor(name, floor),
    readAllMongoCounters: () => mongoPersistence.readAllMongoCounters(),
  });

  const extractProjectsFromMemoryStore = (): ProjectBuildRecord[] => {
    const out: ProjectBuildRecord[] = [];
    const pushParsed = (obj: unknown) => {
      if (!obj || typeof obj !== "object") return;
      const rec = obj as Record<string, unknown>;
      if (!rec.filename && !rec.project_name) return;
      out.push({
        project_name: String(rec.project_name || rec.filename || "Saved Project"),
        object_type: String(rec.object_type || "custom"),
        ...(typeof rec.framework === "string" ? { framework: rec.framework } : {}),
        filename: String(rec.filename || ""),
        dimensions: String(rec.dimensions || "default proportions"),
        normalized_dimensions_m:
          rec.normalized_dimensions_m && typeof rec.normalized_dimensions_m === "object"
            ? (rec.normalized_dimensions_m as Record<string, unknown>)
            : null,
        bom_total_usd: typeof rec.bom_total_usd === "number" ? rec.bom_total_usd : null,
        bom_total_ngn: typeof rec.bom_total_ngn === "number" ? rec.bom_total_ngn : null,
        next_steps: Array.isArray(rec.next_steps) ? rec.next_steps.map(String) : [],
        updated_at: String(rec.updated_at || new Date().toISOString()),
      });
    };
    const histRec = memoryStore.getMemory("barf_project_history");
    if (histRec?.value) {
      try {
        const arr = JSON.parse(histRec.value);
        if (Array.isArray(arr)) arr.forEach(pushParsed);
      } catch {
        // ignore invalid json
      }
    }
    const lastRec = memoryStore.getMemory("barf_last_project");
    if (lastRec?.value) {
      try {
        pushParsed(JSON.parse(lastRec.value));
      } catch {
        // ignore invalid json
      }
    }
    return out;
  };

  const hydrateStoresFromPersistence = () => {
    const synced = mongoPersistence.getSyncedSnapshot();
    if (memoryStore.listMemories().length === 0 && synced.memories.length > 0) {
      memoryStore.restoreState(synced.memories, true);
    } else if (synced.memories.length > 0) {
      for (const mem of synced.memories) {
        const existing = memoryStore.getMemory(mem.key);
        if (
          !existing ||
          (mem.updated_at && existing.updated_at && mem.updated_at > existing.updated_at)
        ) {
          memoryStore.saveMemory(mem.key, mem.value, mem.category);
        }
      }
    }
    if (taskStore.listTasks().length === 0 && synced.tasks.length > 0) {
      taskStore.restoreState(synced.tasks, true);
    }
    if (reminderStore.listReminders().length === 0 && synced.reminders.length > 0) {
      reminderStore.restoreState(synced.reminders, true);
    }
    if (
      Array.isArray(synced.projects) &&
      synced.projects.length > 0 &&
      !memoryStore.getMemory("barf_last_project")
    ) {
      memoryStore.saveMemory(
        "barf_last_project",
        JSON.stringify(synced.projects[0]),
        "project"
      );
      memoryStore.saveMemory(
        "barf_project_history",
        JSON.stringify(synced.projects),
        "project"
      );
    }
  };

  const buildLocalMigrationSeed = (): Partial<
    Record<PersistentStateType, Array<{ id: string; data: Record<string, unknown>; updated_at?: string }>>
  > => {
    const memories = memoryStore.exportState().map((m) => ({
      id: m.key,
      data: { ...m } as unknown as Record<string, unknown>,
      updated_at: m.updated_at,
    }));
    const tasks = taskStore.exportState().map((t) => ({
      id: `task_${t.id}`,
      data: { ...t } as unknown as Record<string, unknown>,
      updated_at: t.updated_at,
    }));
    const reminders = reminderStore.exportState().map((r) => ({
      id: `rem_${r.id}`,
      data: { ...r } as unknown as Record<string, unknown>,
      updated_at: r.created_at,
    }));
    const devices = mongoPersistence.listDevices().map((d) => ({
      id: d.device_id,
      data: { ...d } as unknown as Record<string, unknown>,
      updated_at: d.last_seen,
    }));
    return {
      memory: memories,
      tasks,
      reminders,
      device_registry: devices,
    };
  };

  const applyPrimaryRecordsToStores = () => {
    const primaryMemories = persistentCoordinator.readAll("memory");
    if (primaryMemories.length > 0) {
      const memRecords = primaryMemories
        .map((rec, idx) => {
          const d = rec.data as Record<string, unknown>;
          const key = typeof d.key === "string" && d.key.trim() ? d.key : rec.id;
          const value = typeof d.value === "string" ? d.value : "";
          const category = typeof d.category === "string" ? d.category : "general";
          return {
            id: typeof d.id === "number" && Number.isFinite(d.id) ? d.id : idx + 1,
            key,
            value,
            category,
            created_at: typeof d.created_at === "string" ? d.created_at : rec.updated_at,
            updated_at: typeof d.updated_at === "string" ? d.updated_at : rec.updated_at,
          };
        })
        .filter((m) => m.key && m.value);
      if (memRecords.length > 0) {
        memoryStore.restoreState(memRecords, true);
      }
    }
    memoryStore.cleanLegacyMemories(true);

    const primaryTasks = persistentCoordinator.readAll("tasks");
    if (primaryTasks.length > 0) {
      const taskRecords = primaryTasks
        .map((rec, idx) => {
          const d = rec.data as Record<string, unknown>;
          return {
            id: typeof d.id === "number" && Number.isFinite(d.id) ? d.id : idx + 1,
            title: String(d.title || ""),
            description: String(d.description || ""),
            status: String(d.status || "pending"),
            priority: String(d.priority || "medium"),
            created_at: String(d.created_at || rec.updated_at),
            updated_at: String(d.updated_at || rec.updated_at),
            due_at: typeof d.due_at === "string" ? d.due_at : null,
            completed_at: typeof d.completed_at === "string" ? d.completed_at : null,
          };
        })
        .filter((t) => t.title.trim().length > 0 && !isPollutedScheduleTitle(t.title));
      if (taskRecords.length > 0) {
        taskStore.restoreState(taskRecords, true);
      }
    }
    taskStore.cleanLegacyTasks(true);

    const primaryReminders = persistentCoordinator.readAll("reminders");
    if (primaryReminders.length > 0) {
      const remRecords = primaryReminders
        .map((rec, idx) => {
          const d = rec.data as Record<string, unknown>;
          return {
            id: typeof d.id === "number" && Number.isFinite(d.id) ? d.id : idx + 1,
            title: String(d.title || ""),
            due_at: typeof d.due_at === "string" ? d.due_at : null,
            priority: String(d.priority || "medium"),
            category: String(d.category || "general"),
            status: d.status === "completed" ? ("completed" as const) : ("pending" as const),
            created_at: String(d.created_at || rec.updated_at),
            updated_at: String(d.updated_at || d.created_at || rec.updated_at),
            completed_at: typeof d.completed_at === "string" ? d.completed_at : null,
          };
        })
        .filter((r) => r.title.trim().length > 0 && !isPollutedScheduleTitle(r.title));
      if (remRecords.length > 0) {
        reminderStore.restoreState(remRecords, true);
      }
    }
    reminderStore.cleanLegacyReminders(true);
    coreMemory.purgeAllPollutedData();
  };

  let persistenceReadyPromise: Promise<void> | null = null;

  const migrateLegacyNotesIntoSuite = (): void => {
    const legacyRows = memoryStore
      .listMemories()
      .filter((m) => {
        const cat = String(m.category || "").trim().toLowerCase();
        const key = String(m.key || "").trim().toLowerCase();
        return (
          cat === "note" ||
          cat === "notes" ||
          cat === "idea" ||
          cat === "memo" ||
          key.startsWith("note_") ||
          key.startsWith("idea_") ||
          key.startsWith("memo_")
        );
      })
      .map((m) => String(m.value || "").trim())
      .filter(Boolean);
    if (legacyRows.length > 0) {
      try {
        assistantSuite.migrateLegacyNotes("primary", legacyRows);
      } catch {
        // Non-fatal one-time deduplicated note migration
      }
    }
  };

  const initPersistence = async (): Promise<void> => {
    if (primaryAdapter) {
      const report = await persistentCoordinator.connectAndLoad(buildLocalMigrationSeed());
      if (report.connected) {
        applyPrimaryRecordsToStores();
      }
    }
    const mongoInit = await mongoPersistence.init().catch(() => ({ mode: "local_fallback" as const }));
    if (mongoInit.mode === "mongodb") {
      const counters = await mongoPersistence.readAllMongoCounters().catch(() => ({} as Record<string, number>));
      if (typeof counters.memories === "number") memoryStore.bumpSequenceFloor(counters.memories);
      if (typeof counters.tasks === "number") taskStore.bumpSequenceFloor(counters.tasks);
      if (typeof counters.reminders === "number") reminderStore.bumpSequenceFloor(counters.reminders);
      if (typeof counters.timers === "number") timerStore.bumpSequenceFloor(counters.timers);
      await mongoPersistence.flushSuiteQueue().catch(() => undefined);
      await assistantSuite.rehydrateFromMongo().catch(() => undefined);
    }
    migrateLegacyNotesIntoSuite();
  };

  const syncStoresToPersistence = async () => {
    if (isPublicDemo()) return null;
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    if (mongoPersistence.getPersistenceMode() === "mongodb") {
      await Promise.all([
        mongoPersistence.setMongoSequenceFloor("memories", memoryStore.getSequenceFloor()).catch(() => undefined),
        mongoPersistence.setMongoSequenceFloor("tasks", taskStore.getSequenceFloor()).catch(() => undefined),
        mongoPersistence.setMongoSequenceFloor("reminders", reminderStore.getSequenceFloor()).catch(() => undefined),
        mongoPersistence.setMongoSequenceFloor("timers", timerStore.getSequenceFloor()).catch(() => undefined),
      ]);
    }
    const res = await mongoPersistence.syncStores({
      memories: memoryStore.exportState(),
      tasks: taskStore.exportState(),
      reminders: reminderStore.exportState(),
      projects: extractProjectsFromMemoryStore(),
    });
    broadcastSync("sync", {
      synced_at: new Date().toISOString(),
      memory_count: memoryStore.listMemories().length,
      task_count: taskStore.listTasks().length,
      reminder_count: reminderStore.listReminders().length,
    });
    return res;
  };

  const writePrimarySafe = async (
    type: PersistentStateType,
    id: string,
    data: Record<string, unknown>,
    opts?: { validateMemory?: boolean }
  ): Promise<PersistentWriteResult | null> => {
    if (!primaryAdapter) return null;
    return await persistentCoordinator.write(type, id, data, opts);
  };

  // Hydrate initial local account state (and connect to persistent primary when configured)
  hydrateStoresFromPersistence();
  migrateLegacyNotesIntoSuite();
  if (primaryAdapter) {
    persistenceReadyPromise = initPersistence().catch(() => undefined);
  }

  if (options?.seedWorkspace !== false) {
    try {
      fs.mkdirSync(fileManager.workspaceDir, { recursive: true });
      fileManager.writeFile(
        "notes.md",
        "# V.I.S.I.O.N. Mindscape Notes\n- Milestone: 10-AI Autonomous Mesh & Multimodal HUD\n"
      );
      fileManager.writeFile(
        "sales.csv",
        "product,price,units_sold\nGPU,1200.0,50\nCPU,450.0,120\n"
      );
      fileManager.writeFile(
        "project.json",
        JSON.stringify(
          { project: "V.I.S.I.O.N. Mindscape", version: "2.0.0" },
          null,
          2
        )
      );
      fileManager.writeFile(
        "financial_data.csv",
        "quarter,revenue,expenses,profit\nQ1,150000,90000,60000\nQ2,180000,105000,75000\nQ3,210000,120000,90000\nQ4,250000,135000,115000\n"
      );
      fileManager.writeFile(
        "sample_project.md",
        "# V.I.S.I.O.N. Mindscape Project Notes\n\n- 10-AI Multi-Agent Orchestrator Active\n- Groq + Gemini Multimodal Routing Ready\n- V.E.R.O.N.I.C.A. Snapshot & Rollback Guard Active\n"
      );
      fileManager.writeFile(
        "architecture_spec.json",
        JSON.stringify(
          {
            system: "V.I.S.I.O.N. Mindscape",
            version: "2.0.0",
            entities: Object.keys(MINDSCAPE_AGENTS),
            routing: {
              text_tools: Config.GROQ_MODEL,
              vision_multimodal: Config.GEMINI_MODEL,
            },
          },
          null,
          2
        )
      );
    } catch {
      // ignore seed error
    }
  }

  const app = express();
  if (["true", "1", "yes"].includes((process.env.JARVIS_TRUST_PROXY || "true").toLowerCase())) {
    app.set("trust proxy", true);
  }

  app.use((req: Request, res: Response, next: NextFunction) => {
    const reqOrigin = String(req.headers.origin || "").trim();
    if (allowedCorsOrigins.length > 0) {
      res.setHeader("Vary", "Origin");
      if (reqOrigin && allowedCorsOrigins.includes(reqOrigin)) {
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
      } else if (reqOrigin) {
        const host = String(req.headers["x-forwarded-host"] || req.get("host") || "")
          .split(",")[0]
          .trim()
          .toLowerCase();
        let sameHost = false;
        try {
          sameHost = Boolean(host && new URL(reqOrigin).host.toLowerCase() === host);
        } catch {
          sameHost = false;
        }
        if (sameHost) {
          res.setHeader("Access-Control-Allow-Origin", reqOrigin);
          res.setHeader("Access-Control-Allow-Credentials", "true");
        } else if (req.method !== "GET" && req.method !== "HEAD") {
          res.status(403).json({ status: "error", error: "CORS origin not allowed." });
          return;
        }
      }
    } else if (reqOrigin) {
      const host = String(req.headers["x-forwarded-host"] || req.get("host") || "")
        .split(",")[0]
        .trim()
        .toLowerCase();
      let allowReflected = false;
      try {
        const parsedOrigin = new URL(reqOrigin);
        const originHost = parsedOrigin.host.toLowerCase();
        const originHostname = parsedOrigin.hostname.toLowerCase();
        allowReflected = Boolean(
          (host && originHost === host) ||
          originHostname === "localhost" ||
          originHostname === "127.0.0.1"
        );
      } catch {
        allowReflected = false;
      }
      if (allowReflected) {
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Origin", reqOrigin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
      }
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Operator-Token, X-Device-Signature, X-Device-Id, X-Session-Token, X-Guest-Mode"
    );
    const deployMeta = getDeploymentInfo();
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    res.setHeader("X-App-Version", deployMeta.version);
    res.setHeader("X-Build-Id", deployMeta.build_id);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Permissions-Policy", "geolocation=(), camera=(self), microphone=(self)");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
    res.setHeader("X-DNS-Prefetch-Control", "off");
    res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    if (req.method === "OPTIONS") {
      res.status(200).end();
      return;
    }
    next();
  });

  app.use(express.json({ limit: "8mb" }));

  const isStrictOperatorAuthEnabled = (): boolean =>
    Boolean((process.env.OPERATOR_API_TOKEN || process.env.VISION_OPERATOR_TOKEN || "").trim()) ||
    String(process.env.VISION_REQUIRE_OPERATOR_AUTH || "").trim().toLowerCase() === "true";

  const constantTimeEqual = (a: string, b: string): boolean => {
    const ba = Buffer.from(a, "utf8");
    const bb = Buffer.from(b, "utf8");
    if (ba.length !== bb.length || ba.length === 0) return false;
    return crypto.timingSafeEqual(ba, bb);
  };

  const hasOperatorBearerOrHeader = (req: Request): boolean => {
    const configuredToken = (
      process.env.OPERATOR_API_TOKEN ||
      process.env.VISION_OPERATOR_TOKEN ||
      ""
    ).trim();
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : "";
    const headerToken = String(req.headers["x-operator-token"] || "").trim();
    if (configuredToken) {
      if (bearer && constantTimeEqual(bearer, configuredToken)) return true;
      if (headerToken && constantTimeEqual(headerToken, configuredToken)) return true;
    }
    if (bearer && mongoPersistence.verifySessionToken(bearer)) return true;
    return false;
  };

  const isSensitiveAuthPath = (p: string): boolean =>
    p === "/api/account/login" ||
    p === "/api/account/link-device" ||
    p === "/api/account/pin" ||
    p === "/api/account/wipe-data" ||
    p === "/api/account/restore";

  const isStrictProtectedPath = (p: string): boolean =>
    p.startsWith("/api/memories") ||
    p === "/api/profile" ||
    p.startsWith("/api/mindscape/profile") ||
    p.startsWith("/api/tasks") ||
    p.startsWith("/api/reminders") ||
    p.startsWith("/api/devices") ||
    p.startsWith("/api/mindscape/wizey") ||
    p.startsWith("/api/hub") ||
    p.startsWith("/api/watchdog") ||
    p.startsWith("/api/persistence") ||
    p.startsWith("/api/debug") ||
    p.startsWith("/api/mindscape/watchdog") ||
    p.startsWith("/api/mindscape/secrets");

  app.use("/api", (req: Request, res: Response, next: NextFunction) => {
    const startMs = Date.now();
    const reqPath = String(req.path ? `/api${req.path}` : req.originalUrl || "/api");
    res.on("finish", () => {
      observability.recordHttpRequest(req.method, reqPath, res.statusCode, Date.now() - startMs);
    });

    const ip = getClientIp(req);
    if (isSensitiveAuthPath(reqPath) && !authRateLimiter.isAllowed(`auth:${ip}`)) {
      res.status(429).json({
        status: "error",
        code: "AUTH_RATE_LIMITED",
        error: "Too many sensitive auth/recovery attempts. Please wait a minute and retry.",
      });
      return;
    }
    if (!rateLimiter.isAllowed(ip)) {
      res.status(429).json({
        error: isPublicDemo()
          ? "Rate limit exceeded (max 40 requests per minute). Please try again later."
          : "Rate limit exceeded. Please try again shortly.",
      });
      return;
    }
    if (isStrictOperatorAuthEnabled() && isStrictProtectedPath(reqPath)) {
      const resolved = resolveActiveUserForRequest(req);
      const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
      if (!authed) {
        res.status(401).json({
          status: "error",
          code: "OPERATOR_AUTH_REQUIRED",
          error: "Operator authentication required for protected endpoint.",
        });
        return;
      }
    }
    next();
  });

  const hasRegisteredLockedOwner = (): boolean => {
    const primary = coreMemory.getPrimaryUser();
    if (!primary) return false;
    return Boolean(
      primary.has_pin ||
        primary.owner_device_id ||
        coreMemory.listUserDevices(primary.user_id).length > 0
    );
  };

  const isSignedOutWhenRegisteredExists = (req: Request): boolean => {
    if (isPublicDemo()) return false;
    if (!hasRegisteredLockedOwner()) return false;
    const resolved = resolveActiveUserForRequest(req);
    if (isFullyAuthenticatedSession(resolved) || hasOperatorBearerOrHeader(req)) {
      return false;
    }
    return true;
  };

  const GUEST_MAX_MESSAGES_PER_MIN = 20;
  const GUEST_MAX_MESSAGE_CHARS = 1200;

  const isExplicitGuestRequest = (req: Request): boolean => {
    const headerVal = String(req.headers["x-guest-mode"] || "").trim().toLowerCase();
    return (
      headerVal === "true" ||
      headerVal === "1" ||
      req.body?.guest_mode === true ||
      req.body?.guest === true
    );
  };

  const isGuestAccess = (req: Request): boolean => {
    if (isPublicDemo()) return false;
    if (isExplicitGuestRequest(req)) return true;
    return isSignedOutWhenRegisteredExists(req);
  };

  const rejectIfGuestSession = (req: Request, res: Response, featureLabel: string): boolean => {
    if (!isGuestAccess(req)) return false;
    res.status(403).json({
      status: "error",
      code: "GUEST_MODE_RESTRICTED",
      error: `${featureLabel} is disabled in Guest Mode. Sign in or create an account to continue.`,
      message: `${featureLabel} is disabled in Guest Mode. Sign in or create an account to continue.`,
    });
    return true;
  };

  const publicDir = fs.existsSync(path.join(__dirname, "public"))
    ? path.join(__dirname, "public")
    : path.resolve(__dirname, "..", "public");
  const indexPath = path.join(publicDir, "index.html");

  app.get(["/", "/index.html"], (_req: Request, res: Response) => {
    res.sendFile(indexPath);
  });

  app.get("/manifest.json", (_req: Request, res: Response) => {
    res.type("application/manifest+json");
    res.sendFile(path.join(publicDir, "manifest.json"));
  });

  app.get("/sw.js", (_req: Request, res: Response) => {
    res.setHeader("Content-Type", "application/javascript; charset=utf-8");
    res.setHeader("Service-Worker-Allowed", "/");
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.sendFile(path.join(publicDir, "sw.js"));
  });

  app.use(express.static(publicDir, { index: false }));

  const mediapipeVendorDir = fs.existsSync(path.join(process.cwd(), "node_modules/@mediapipe/tasks-vision"))
    ? path.join(process.cwd(), "node_modules/@mediapipe/tasks-vision")
    : path.resolve(__dirname, "..", "node_modules/@mediapipe/tasks-vision");
  if (fs.existsSync(mediapipeVendorDir)) {
    app.use("/vendor/mediapipe", express.static(mediapipeVendorDir, { index: false }));
  }

  app.get(["/ws/bridge", "/ws/hologram"], (_req: Request, res: Response) => {
    res.status(426).json({
      error: "Upgrade Required: connect using WebSocket (ws:// or wss://).",
      ws_bridge_path: "/ws/bridge",
      ws_hologram_path: "/ws/hologram",
    });
  });

  const buildHealthPayload = () => {
    const dbDiag = coreMemory.getPersistenceDiagnostics();
    const envHealth = evaluateEnvHealth();
    const mongoStatus = mongoPersistence.getCloudBackupStatus();
    const onRender = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_HOSTNAME);
    const pHealth = persistentCoordinator.getHealthSnapshot(dbDiag, onRender);
    const mongoConnectedLive =
      mongoStatus.connected ||
      (pHealth.primary_db === "mongodb" && pHealth.persistent_connected);

    const storeGated = gateProfileMemoriesReadTime(
      memoryStore.listMemories().map((m) => ({
        key: m.key,
        value: m.value,
        category: m.category,
        updated_at: m.updated_at,
      }))
    );
    const storeCleanKeys = new Set<string>([
      ...storeGated.profile.map((m) => canonicalizeFactKey(m.key)),
      ...storeGated.customFacts.map((m) => canonicalizeFactKey(m.key)),
    ]);
    const sqliteGated = gateProfileMemoriesReadTime(
      coreMemory.recallCoreMemories("primary").map((cm) => ({
        key: cm.key,
        value: cm.value,
        updated_at: cm.updated_at,
      }))
    );
    const sqliteCleanKeys = new Set<string>([
      ...sqliteGated.profile.map((cm) => canonicalizeFactKey(cm.key)),
      ...sqliteGated.customFacts.map((cm) => canonicalizeFactKey(cm.key)),
    ]);
    const persistentGated = gateProfileMemoriesReadTime(
      persistentCoordinator.readAll("memory").map((pr) => ({
        key: typeof pr.data?.key === "string" && pr.data.key.trim() ? pr.data.key : pr.id,
        value: (pr.data?.value ?? pr.data?.content) as string,
        category: typeof pr.data?.category === "string" ? pr.data.category : undefined,
        updated_at: pr.updated_at,
      }))
    );
    const persistentCleanKeys = new Set<string>([
      ...persistentGated.profile.map((p) => canonicalizeFactKey(p.key)),
      ...persistentGated.customFacts.map((p) => canonicalizeFactKey(p.key)),
    ]);
    const reconciledKeys = new Set<string>([
      ...storeCleanKeys,
      ...sqliteCleanKeys,
      ...persistentCleanKeys,
    ]);
    const reconciledMemoryCount = Math.max(reconciledKeys.size, dbDiag.memory_count > 0 ? sqliteCleanKeys.size : 0);

    const persistentMigration = persistentCoordinator.getLastMigrationReport();
    const storeCleanup = memoryStore.getCleanupStats();
    const sqliteCleanup = coreMemory.getLegacyCleanupReport();
    const quarantinedLegacyCount =
      (persistentMigration?.quarantined_count ?? 0) +
      storeCleanup.quarantined +
      sqliteCleanup.quarantined;
    const cleanedLegacyCount =
      (persistentMigration?.cleaned_count ?? 0) +
      storeCleanup.cleaned_count +
      sqliteCleanup.cleaned_count;

    return {
      status: "healthy",
      service: "vision-mindscape",
      sqlite_wal: true,
      db_path: dbDiag.db_path,
      db_writable: dbDiag.db_writable,
      db_persistent: dbDiag.persistent,
      primary_db: pHealth.primary_db,
      persistent_connected: pHealth.persistent_connected,
      persistent_count: pHealth.persistent_count,
      cache_count: pHealth.cache_count,
      fallback_active: pHealth.fallback_active,
      outbox_pending_count: pHealth.outbox_pending_count,
      last_sync: pHealth.last_sync,
      ephemeral_warning: pHealth.ephemeral_warning,
      fallback_warning: pHealth.fallback_warning,
      persistence_last_error: pHealth.last_error,
      memory_count: reconciledMemoryCount,
      sqlite_memory_count: dbDiag.memory_count,
      store_memory_count: storeCleanKeys.size,
      persistent_memory_count: persistentCleanKeys.size,
      cache_memory_count: persistentCleanKeys.size,
      cleaned_legacy_count: cleanedLegacyCount,
      quarantined_legacy_count: quarantinedLegacyCount,
      count_definition: {
        memory_count: "deduplicated_canonical_facts_union",
        persistent_count: "primary_db_all_8_state_types",
        cache_count: "local_cache_all_8_state_types",
      },
      counts_reconciled: true,
      vault_configured: dbDiag.vault_configured,
      providers_configured: envHealth.providers_configured,
      mongodb_configured: envHealth.mongodb_configured,
      mongodb_status: mongoConnectedLive
        ? "connected"
        : envHealth.mongodb_configured
          ? envHealth.mongodb_valid_format
            ? "configured_disconnected"
            : "invalid_uri"
          : "not_configured",
      provider_status: envHealth.provider_status,
      active_providers: envHealth.active_providers,
      fallback_reason: envHealth.fallback_reason,
      env_warnings: envHealth.env_warnings,
      search_providers_configured: {
        brave: Boolean(process.env.BRAVE_SEARCH_API_KEY?.trim()),
        tavily: Boolean(process.env.TAVILY_API_KEY?.trim()),
        serpapi: Boolean(process.env.SERPAPI_KEY?.trim()),
        rss_fallback: true,
      },
      roster_count: MCU_24_AI_ROSTER.length,
      engines_count: VISION_8_ENGINES.length,
      ...getDeploymentInfo(),
    };
  };

  app.get("/health", (_req: Request, res: Response) => {
    const full = buildHealthPayload();
    const minimalMode =
      isStrictOperatorAuthEnabled() ||
      String(process.env.VISION_MINIMAL_PUBLIC_HEALTH || "").trim().toLowerCase() === "true";
    if (minimalMode) {
      res.json({
        status: full.status,
        service: full.service,
        version: full.version,
        commit_sha: full.commit_sha,
        build_id: full.build_id,
        started_at: full.started_at,
        db_writable: full.db_writable,
        vault_configured: full.vault_configured,
        primary_db: full.primary_db,
        persistent_connected: full.persistent_connected,
        fallback_active: full.fallback_active,
        provider_status: full.provider_status,
        operator_auth_required: true,
      });
      return;
    }
    res.json(full);
  });

  app.get("/api/version", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      service: "vision-mindscape",
      ...getDeploymentInfo(),
    });
  });

  app.get("/api/health/detail", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({
        status: "error",
        code: "OPERATOR_AUTH_REQUIRED",
        error: "Operator or linked-device authentication required for detailed health diagnostics.",
      });
      return;
    }
    res.json({
      ...buildHealthPayload(),
      observability: observability.getMetricsSnapshot(),
    });
  });

  app.get("/api/metrics", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({
        status: "error",
        code: "OPERATOR_AUTH_REQUIRED",
        error: "Operator or linked-device authentication required for metrics.",
      });
      return;
    }
    res.json({
      status: "success",
      ...observability.getMetricsSnapshot(),
      ...getDeploymentInfo(),
    });
  });

  app.get("/api/config/hud", (_req: Request, res: Response) => {
    const lowPower =
      String(process.env.JARVIS_LOW_POWER_MODE || "").toLowerCase() === "true";
    const envParticlesRaw =
      process.env.VISION_HUD_PARTICLES || process.env.VISON_HUD_PARTICLES;
    const parsedParticles = Number(envParticlesRaw);
    const particleCount =
      Number.isFinite(parsedParticles) && parsedParticles >= 500 && parsedParticles <= 20000
        ? Math.round(parsedParticles)
        : lowPower
          ? 2500
          : 6000;
    const meshResRaw = Number(process.env.RELIEF_MESH_RES);
    const reliefMeshRes =
      Number.isFinite(meshResRaw) && meshResRaw >= 32 && meshResRaw <= 512
        ? Math.round(meshResRaw)
        : lowPower
          ? 128
          : 256;
    res.json({
      particleCount,
      hardwareProfile: lowPower || particleCount <= 3000 ? "raspberry_pi" : "workstation",
      lowPowerMode: lowPower,
      webglPrecision: process.env.WEBGL_PRECISION || (lowPower ? "mediump" : "highp"),
      reliefMeshRes,
      piperTtsCaching: String(process.env.PIPER_TTS_CACHING || "true").toLowerCase() === "true",
      ollamaModel: process.env.OLLAMA_MODEL || (lowPower ? "qwen2.5:1.5b" : "qwen2.5:7b"),
    });
  });

  app.post("/api/tts", async (req: Request, res: Response) => {
    const text = String(req.body?.text || "").trim().slice(0, 1200);
    const agentKey = String(req.body?.agentId || req.body?.selectedAI || "vision").trim();
    const meta = getMindscapeAgentMeta(agentKey);
    const modelsDir = path.resolve(
      process.cwd(),
      String(process.env.PIPER_MODELS_DIR || "piper-models").replace(/\.\./g, "")
    );
    const safeModelFile = path.basename(meta.piperModel);
    const modelPath = path.join(modelsDir, safeModelFile);
    const piperBin = process.env.PIPER_BIN || "piper";
    const modelExists = fs.existsSync(modelPath);

    if (!text) {
      res.status(400).json({ error: "Missing 'text' for TTS synthesis." });
      return;
    }

    if (req.body?.force_browser !== true && isValidSecretKey(Config.GEMINI_API_KEY)) {
      const voiceName = mapAgentToGeminiVoice(agentKey, meta.voiceHint);
      const gemTts = await synthesizeSpeechWithGemini({
        text,
        voiceName,
        apiKey: Config.GEMINI_API_KEY,
      });
      if (gemTts.ok && gemTts.audioBase64) {
        res.json({
          status: "gemini_ready",
          engine: "gemini_tts",
          model: "gemini-3.8-flash-lite-tts",
          voiceName: gemTts.voiceName || voiceName,
          mimeType: gemTts.mimeType || "audio/wav",
          audio_base64: gemTts.audioBase64,
          piperInstalled: modelExists,
          piperModel: safeModelFile,
          voiceTag: meta.voiceTag,
          voicePitch: meta.voicePitch,
          voiceRate: meta.voiceRate,
          voiceHint: meta.voiceHint,
          selectedAI: meta.codename,
        });
        return;
      }
    }

    if (modelExists && process.env.PIPER_BIN) {
      res.json({
        status: "piper_ready",
        engine: "piper_onnx",
        piperBin,
        modelPath,
        piperModel: safeModelFile,
        voiceTag: meta.voiceTag,
        voicePitch: meta.voicePitch,
        voiceRate: meta.voiceRate,
        voiceHint: meta.voiceHint,
        selectedAI: meta.codename,
      });
      return;
    }

    res.json({
      status: "browser_fallback",
      engine: "web_speech_fallback",
      piperInstalled: modelExists,
      piperModel: safeModelFile,
      voiceTag: meta.voiceTag,
      voicePitch: meta.voicePitch,
      voiceRate: meta.voiceRate,
      voiceHint: meta.voiceHint,
      selectedAI: meta.codename,
    });
  });

  app.post("/api/images/generate", async (req: Request, res: Response) => {
    const prompt = String(req.body?.prompt || "").trim();
    const aspectRatio = String(req.body?.aspect_ratio || "1:1") as
      | "1:1"
      | "16:9"
      | "9:16"
      | "4:3"
      | "3:4";
    if (!prompt) {
      res.status(400).json({ status: "error", error: "Image prompt is required." });
      return;
    }
    const imgOut = await generateImageWithGemini({ prompt, aspectRatio });
    if (!imgOut.ok || !imgOut.dataUrl) {
      res.status(isValidSecretKey(Config.GEMINI_API_KEY) ? 502 : 503).json({
        status: "error",
        error: imgOut.error || "Image generation failed.",
      });
      return;
    }
    res.json({
      status: "success",
      provider: "google_gemini",
      model: "gemini-3.1-flash-lite-image",
      prompt,
      aspect_ratio: aspectRatio,
      mime_type: imgOut.mimeType || "image/png",
      image_data_url: imgOut.dataUrl,
    });
  });

  app.get("/api/status", (_req: Request, res: Response) => {
    const groqConfigured = isValidSecretKey(Config.GROQ_API_KEY);
    const mistralConfigured = isValidSecretKey(Config.MISTRAL_API_KEY);
    const cerebrasConfigured = isValidSecretKey(Config.CEREBRAS_API_KEY);
    const openrouterConfigured = isValidSecretKey(Config.OPENROUTER_API_KEY);
    const geminiConfigured = isValidSecretKey(Config.GEMINI_API_KEY);
    const qlooConfigured = isValidSecretKey(Config.QLOO_API_KEY);

    const activeSummaryList: string[] = [];
    if (groqConfigured) activeSummaryList.push("Groq: active");
    if (openrouterConfigured) activeSummaryList.push("OpenRouter: active");
    if (geminiConfigured) activeSummaryList.push("Gemini: active");
    if (mistralConfigured) activeSummaryList.push("Mistral: active");
    if (cerebrasConfigured) activeSummaryList.push("Cerebras: active");

    res.json({
      status: "online",
      service: "vision-mindscape",
      provider: Config.MODEL_PROVIDER,
      provider_mode: getProviderMode(),
      groq_configured: groqConfigured,
      groq_status: groqConfigured ? "Groq: active" : "Groq: missing",
      groq_model: Config.GROQ_MODEL,
      groq_models: Config.GROQ_MODELS,
      vision_model: GROQ_VISION_MODEL,
      whisper_models: GROQ_WHISPER_MODELS,
      whisper_ready: groqConfigured,
      guard_models: GROQ_GUARD_MODELS,
      model_cascade: Config.GROQ_MODELS.map((model, idx) => ({
        model,
        priority: idx + 1,
        status: groqConfigured ? "ready" : "standby",
      })),
      active_optional_providers: getActiveOptionalProviders(),
      mistral_configured: mistralConfigured,
      mistral_status: mistralConfigured ? "Mistral: active" : "Mistral: optional (inactive)",
      mistral_model: Config.MISTRAL_MODEL,
      cerebras_configured: cerebrasConfigured,
      cerebras_status: cerebrasConfigured ? "Cerebras: active" : "Cerebras: optional (inactive)",
      cerebras_model: Config.CEREBRAS_MODEL,
      openrouter_configured: openrouterConfigured,
      openrouter_status: openrouterConfigured ? "OpenRouter: active" : "OpenRouter: optional (inactive)",
      openrouter_model: Config.OPENROUTER_MODEL,
      openrouter_free_models: OPENROUTER_FREE_MODELS,
      openrouter_vision_free_models: OPENROUTER_VISION_FREE_MODELS,
      gemini_configured: geminiConfigured,
      gemini_status: geminiConfigured ? "Gemini: active" : "Gemini: optional (inactive)",
      gemini_model: Config.GEMINI_MODEL,
      gemini_flash_models: GEMINI_FLASH_MODELS,
      live_providers_summary:
        activeSummaryList.length > 0
          ? activeSummaryList.join(" · ")
          : "Local Tactical Mode",
      qloo_configured: qlooConfigured,
      qloo_mode: qlooConfigured
        ? "Live Qloo API Active"
        : "Inactive (optional)",
      memories: memoryStore.listMemories().length,
      tasks: taskStore.listTasks("pending").length + taskStore.listTasks("in_progress").length,
      reminders: reminderStore.listReminders("pending").length,
      files: fileManager.listFiles().length,
      snapshots: mindscape.listSnapshots().length,
      active_agent: agent.getActiveAgent(),
      core_brain_online: geminiConfigured,
      core_brain_mode: geminiConfigured
        ? `Online Gemini (${Config.GEMINI_MODEL})`
        : process.env.OLLAMA_BASE_URL
          ? `Local Ollama Fallback (${process.env.OLLAMA_MODEL || "llama3.2"})`
          : "Local Deterministic Fallback",
      core_sqlite_turns: coreMemory.getSummary().turns,
      hub_connected: Boolean(mongoPersistence.getHubStatus()?.connected || hardwareBridge.getSnapshot().hub?.connected),
      wearable_connected: Boolean(mongoPersistence.getWearableStatus()?.connected || hardwareBridge.getSnapshot().wearable?.connected),
      pending_myapps_confirmations: hardwareBridge.getPendingConfirmations().length,
      ...getDeploymentInfo(),
    });
  });

  app.post(
    "/api/transcribe",
    express.raw({
      type: ["audio/*", "application/octet-stream"],
      limit: "8mb",
    }),
    async (req: Request, res: Response) => {
      try {
        let audioBuffer: Buffer | null = null;
        let mimeType = "audio/webm";
        let filename = "voice_capture.webm";
        let language: string | undefined;

        if (Buffer.isBuffer(req.body) && req.body.length > 0) {
          audioBuffer = req.body;
          mimeType = String(req.headers["content-type"] || "audio/webm");
          if (typeof req.query.filename === "string" && req.query.filename) {
            filename = req.query.filename;
          }
          if (typeof req.query.language === "string" && req.query.language) {
            language = req.query.language;
          }
        } else if (req.body && typeof req.body === "object") {
          const b = req.body as {
            audio_base64?: string;
            mime_type?: string;
            filename?: string;
            language?: string;
          };
          const rawB64 = String(b.audio_base64 || "").trim();
          const cleanedB64 = rawB64.replace(/^data:[^;]+;base64,/i, "");
          if (cleanedB64) {
            audioBuffer = Buffer.from(cleanedB64, "base64");
          }
          if (b.mime_type) mimeType = String(b.mime_type);
          if (b.filename) filename = String(b.filename);
          if (b.language) language = String(b.language);
        }

        if (!audioBuffer || audioBuffer.length === 0) {
          res.status(400).json({
            ok: false,
            text: "",
            error: "No audio payload provided.",
          });
          return;
        }

        let result = await transcribeAudioWithGroq({
          audioBuffer,
          mimeType,
          filename,
          language,
          fetchFn: options?.whisperFetchFn,
        });

        if (!result.ok && !options?.whisperFetchFn && isValidSecretKey(Config.GEMINI_API_KEY)) {
          const gemRes = await transcribeAudioWithGemini({
            audioBuffer,
            mimeType,
            language,
            apiKey: Config.GEMINI_API_KEY,
          });
          if (gemRes.ok && gemRes.text) {
            result = {
              ok: true,
              text: gemRes.text,
              model: gemRes.model,
            };
          }
        }

        if (result.rate_limited) {
          res.status(429).json(result);
          return;
        }
        if (!result.ok) {
          res.status(
            isValidSecretKey(Config.GROQ_API_KEY) || isValidSecretKey(Config.GEMINI_API_KEY) ? 502 : 503
          ).json(result);
          return;
        }
        res.json(result);
      } catch (err) {
        res.status(500).json({
          ok: false,
          text: "",
          error: safeExceptionMessage(err),
        });
      }
    }
  );

  app.get("/api/telemetry", (_req: Request, res: Response) => {
    res.json(telemetryManager.getTelemetry());
  });

  app.get("/api/audit/export", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({
        error: "Audit export is disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Audit export")) return;
    const fmt = String(req.query.format || "json").trim().toLowerCase();
    if (fmt === "json") {
      res.type("application/json").send(auditManager.exportJson());
    } else if (fmt === "markdown" || fmt === "md") {
      res.type("text/markdown").send(auditManager.exportMarkdown());
    } else {
      res.status(400).json({
        error: `Invalid format '${fmt}'. Supported formats: json, markdown`,
      });
    }
  });

  app.get("/api/memories", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({ memories: [] });
      return;
    }
    const q = String(req.query.query || "");
    const memories = q
      ? memoryStore.searchMemory(q)
      : memoryStore.listMemories();
    res.json({ memories });
  });

  app.get("/api/memories/export", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({
        status: "success",
        exported_at: new Date().toISOString(),
        profile: [],
        custom_facts: [],
        operational: [],
        inferences: [],
        quarantined: [],
        counts: {
          profile: 0,
          custom_facts: 0,
          operational: 0,
          inferences: 0,
          quarantined: 0,
        },
      });
      return;
    }
    const gated = gateProfileMemoriesReadTime(
      memoryStore.listMemories().map((m) => ({
        key: m.key,
        value: m.value,
        category: m.category,
        updated_at: m.updated_at,
      }))
    );
    const bondKnowledge = agent.getCognitiveBond().inspectUserKnowledge("primary");
    res.json({
      status: "success",
      exported_at: new Date().toISOString(),
      profile: gated.profile,
      custom_facts: gated.customFacts,
      operational: gated.operational,
      inferences: bondKnowledge.inferences,
      quarantined: gated.quarantined,
      counts: {
        profile: gated.profile.length,
        custom_facts: gated.customFacts.length,
        operational: gated.operational.length,
        inferences: bondKnowledge.inferences.length,
        quarantined: gated.quarantined.length,
      },
    });
  });

  app.post("/api/memories", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Saving notes or memories")) return;
    const rawKey = String(req.body?.key || "").trim();
    const rawValue = req.body?.value ?? "";
    const category = String(req.body?.category || "general").trim() || "general";
    if (!rawKey) {
      res.json({
        success: false,
        persisted: false,
        status: "rejected_by_memory_gate",
        error: "Memory key is required.",
      });
      return;
    }
    const gate = validateMemoryWriteCandidate({
      key: rawKey,
      value: rawValue,
      category,
      allowShortCounter: true,
    });
    if (!gate.ok) {
      res.json({
        success: false,
        persisted: false,
        status: "rejected_by_memory_gate",
        reason: gate.reason || "invalid_fact",
        error: `Rejected by memory gate (${gate.reason || "invalid_fact"}). Only explicit, clean canonical facts may be saved.`,
      });
      return;
    }
    const targetKey = gate.normalizedKey;
    const targetValue = gate.normalizedValue;
    const memUser = resolveActiveUserForRequest(req);
    const uid = memUser.user?.user_id || "primary";
    for (const alias of gate.supersededAliases) {
      memoryStore.deleteMemory(alias);
      coreMemory.deleteCoreMemory(uid, alias);
      if (uid !== "primary") coreMemory.deleteCoreMemory("primary", alias);
      agent.getCognitiveBond().deleteMemory(uid, alias);
      if (uid !== "primary") agent.getCognitiveBond().deleteMemory("primary", alias);
    }
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    const primaryRes = await writePrimarySafe("memory", targetKey, {
      key: targetKey,
      value: targetValue,
      category,
      updated_at: new Date().toISOString(),
    });
    if (primaryRes && !primaryRes.ok) {
      res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
        success: false,
        persisted: false,
        status: primaryRes.status,
        error: primaryRes.error || primaryRes.warning || "Memory write failed.",
        persistence: primaryRes,
      });
      return;
    }
    const ok = memoryStore.saveMemory(targetKey, targetValue, category);
    const verifiedMem = memoryStore.getMemory(targetKey);
    const readBackOk = Boolean(ok && verifiedMem && verifiedMem.value === targetValue);
    if (readBackOk) {
      agent.getCognitiveBond().syncCanonicalFact({
        userId: uid,
        key: targetKey,
        value: targetValue,
        category,
      });
      try {
        coreMemory.recordCoreMemory(uid, {
          key: targetKey,
          value: targetValue,
          source_face: "api_memories",
        });
      } catch {
        // Non-fatal if key is excluded from core_self (e.g. operational keys)
      }
      if (memUser.user && coreMemory.getUserById(memUser.user.user_id)) {
        const canon = canonicalizeFactKey(targetKey);
        if (canon === "operator_name") coreMemory.updateUserProfile(memUser.user.user_id, { display_name: targetValue });
        else if (canon === "home_city") coreMemory.updateUserProfile(memUser.user.user_id, { home_city: targetValue });
        else if (canon === "operator_gender") coreMemory.updateUserProfile(memUser.user.user_id, { gender: targetValue });
        else if (canon === "operator_dob") coreMemory.updateUserProfile(memUser.user.user_id, { dob: targetValue });
        else if (canon === "operator_phone") coreMemory.updateUserProfile(memUser.user.user_id, { phone: targetValue });
        else if (canon === "operator_email") coreMemory.updateUserProfile(memUser.user.user_id, { email: targetValue });
      }
      await syncStoresToPersistence();
    }
    res.json({
      success: readBackOk,
      persisted: readBackOk,
      key: targetKey,
      value: verifiedMem?.value ?? null,
      ...(primaryRes ? { persistence: primaryRes } : {}),
    });
  });

  app.delete("/api/memories", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({
        success: false,
        error: "State modification is disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Deleting notes or memories")) return;
    const allFlag = String(req.query.all || req.body?.all || "").toLowerCase() === "true";
    if (allFlag) {
      const confirmed =
        req.body?.confirm === true ||
        String(req.query.confirm || "").toLowerCase() === "true";
      if (!confirmed) {
        res.status(400).json({
          success: false,
          status: "confirmation_required",
          error: "Explicit confirm=true is required to delete all memories.",
        });
        return;
      }
      const memUser = resolveActiveUserForRequest(req);
      const uid = memUser.user?.user_id || "primary";
      const deletedCount = memoryStore.listMemories().length;
      const coreCleared =
        coreMemory.clearCoreMemories(uid) +
        (uid !== "primary" ? coreMemory.clearCoreMemories("primary") : 0);
      const bondCleared =
        agent.getCognitiveBond().clearUserMemories(uid) +
        (uid !== "primary" ? agent.getCognitiveBond().clearUserMemories("primary") : 0);
      if (memUser.user && coreMemory.getUserById(memUser.user.user_id)) {
        coreMemory.updateUserProfile(memUser.user.user_id, {
          display_name: "",
          gender: "",
          dob: null,
          home_city: "",
          phone: "",
          email: "",
        });
      }
      memoryStore.clearAll();
      await syncStoresToPersistence();
      auditManager.recordEvent("security_governance", "memory_bulk_delete", {
        cleared: deletedCount,
        core_cleared: coreCleared,
        bond_cleared: bondCleared,
        confirmed: true,
      });
      res.json({ success: true, cleared: deletedCount, core_cleared: coreCleared, bond_cleared: bondCleared });
      return;
    }
    const key = String(req.query.key || "").trim();
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    const deleteEverywhere = (targetKey: string): boolean => {
      const memUser = resolveActiveUserForRequest(req);
      const uid = memUser.user?.user_id || "primary";
      const canon = canonicalizeFactKey(targetKey);
      let anyDeleted = memoryStore.deleteMemory(targetKey);
      if (canon && canon !== targetKey) {
        anyDeleted = memoryStore.deleteMemory(canon) || anyDeleted;
      }
      anyDeleted = coreMemory.deleteCoreMemory(uid, targetKey) || anyDeleted;
      if (uid !== "primary") {
        anyDeleted = coreMemory.deleteCoreMemory("primary", targetKey) || anyDeleted;
      }
      anyDeleted = agent.getCognitiveBond().deleteMemory(uid, targetKey) || anyDeleted;
      if (uid !== "primary") {
        anyDeleted = agent.getCognitiveBond().deleteMemory("primary", targetKey) || anyDeleted;
      }
      if (memUser.user && coreMemory.getUserById(memUser.user.user_id)) {
        if (canon === "operator_name") coreMemory.updateUserProfile(memUser.user.user_id, { display_name: "" });
        else if (canon === "home_city") coreMemory.updateUserProfile(memUser.user.user_id, { home_city: "" });
        else if (canon === "operator_gender") coreMemory.updateUserProfile(memUser.user.user_id, { gender: "" });
        else if (canon === "operator_dob") coreMemory.updateUserProfile(memUser.user.user_id, { dob: null });
        else if (canon === "operator_phone") coreMemory.updateUserProfile(memUser.user.user_id, { phone: "" });
        else if (canon === "operator_email") coreMemory.updateUserProfile(memUser.user.user_id, { email: "" });
      }
      return anyDeleted;
    };
    if (key && primaryAdapter) {
      const delRes = await persistentCoordinator.delete("memory", key);
      if (!delRes.ok) {
        res.status(delRes.status === "write_failed" ? 503 : 400).json({
          success: false,
          persisted: false,
          status: delRes.status,
          error: delRes.error || delRes.warning || "Memory delete failed.",
          persistence: delRes,
        });
        return;
      }
      const ok = deleteEverywhere(key);
      if (ok) await syncStoresToPersistence();
      res.json({ success: ok, persistence: delRes });
      return;
    }
    const ok = key ? deleteEverywhere(key) : false;
    if (ok) await syncStoresToPersistence();
    res.json({ success: ok });
  });

  app.get("/api/tasks", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({ tasks: [] });
      return;
    }
    const rawStatus = req.query.status ? String(req.query.status).trim().toLowerCase() : "";
    if (rawStatus === "all") {
      res.json({ tasks: taskStore.listTasks() });
      return;
    }
    if (rawStatus) {
      res.json({ tasks: taskStore.listTasks(rawStatus) });
      return;
    }
    res.json({
      tasks: [
        ...taskStore.listTasks("pending"),
        ...taskStore.listTasks("in_progress"),
      ],
    });
  });

  app.post("/api/tasks", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Creating tasks")) return;
    const title = String(req.body?.title || "").trim();
    const description = String(req.body?.description || "");
    const priority = String(req.body?.priority || "medium");
    const status = String(req.body?.status || "pending");
    if (!title) {
      res.status(400).json({ error: "Task title is required." });
      return;
    }
    if (isPollutedScheduleTitle(title)) {
      res.status(400).json({
        status: "rejected_by_memory_gate",
        error: "Rejected task title by the memory gate; nothing was saved.",
      });
      return;
    }
    const existing = [
      ...taskStore.listTasks("pending"),
      ...taskStore.listTasks("in_progress"),
    ];
    if (existing.some((t) => t.title.trim().toLowerCase() === title.toLowerCase())) {
      res.json({
        error: `A task with title '${title}' already exists (duplicate prevention).`,
      });
      return;
    }
    try {
      if (persistenceReadyPromise) {
        await persistenceReadyPromise.catch(() => undefined);
      }
      const nextPreviewId = Math.max(0, ...taskStore.listTasks().map((t) => t.id)) + 1;
      const primaryRes = await writePrimarySafe("tasks", `task_${nextPreviewId}`, {
        id: nextPreviewId,
        title,
        description,
        priority,
        status,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      });
      if (primaryRes && !primaryRes.ok) {
        res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
          error: primaryRes.error || primaryRes.warning || "Task write failed.",
          persisted: false,
          status: primaryRes.status,
          persistence: primaryRes,
        });
        return;
      }
      const taskId = taskStore.createTask(title, description, priority, status);
      await syncStoresToPersistence();
      res.json({ task_id: taskId, ...(primaryRes ? { persistence: primaryRes } : {}) });
    } catch (err) {
      res.status(500).json({ persisted: false, error: safeExceptionMessage(err) });
    }
  });

  app.post("/api/tasks/complete", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Updating tasks")) return;
    const id = Number(req.body?.id);
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    if (id && primaryAdapter) {
      const existingTask = taskStore.listTasks().find((t) => t.id === id);
      if (existingTask) {
        const primaryRes = await writePrimarySafe("tasks", `task_${id}`, {
          ...existingTask,
          status: "completed",
          completed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        });
        if (primaryRes && !primaryRes.ok) {
          res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
            success: false,
            persisted: false,
            error: primaryRes.error || "Task completion write failed.",
            persistence: primaryRes,
          });
          return;
        }
        const ok = taskStore.completeTask(id);
        if (ok) await syncStoresToPersistence();
        res.json({ success: ok, ...(primaryRes ? { persistence: primaryRes } : {}) });
        return;
      }
    }
    const ok = id ? taskStore.completeTask(id) : false;
    if (ok) await syncStoresToPersistence();
    res.json({ success: ok });
  });

  app.delete("/api/tasks", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({
        success: false,
        error: "State modification is disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Deleting tasks")) return;
    const id = Number(req.query.id);
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    if (id && primaryAdapter) {
      const delRes = await persistentCoordinator.delete("tasks", `task_${id}`);
      if (!delRes.ok) {
        res.status(delRes.status === "write_failed" ? 503 : 400).json({
          success: false,
          persisted: false,
          error: delRes.error || "Task delete failed.",
          persistence: delRes,
        });
        return;
      }
      const ok = taskStore.deleteTask(id);
      if (ok) await syncStoresToPersistence();
      res.json({ success: ok, persistence: delRes });
      return;
    }
    const ok = id ? taskStore.deleteTask(id) : false;
    if (ok) await syncStoresToPersistence();
    res.json({ success: ok });
  });

  // ---- Reminders & Proactive Nudges ----
  app.get("/api/reminders", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({ reminders: [] });
      return;
    }
    const status = req.query.status ? String(req.query.status).trim() : "pending";
    res.json({ reminders: reminderStore.listReminders(status) });
  });

  app.post("/api/reminders", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Creating reminders")) return;
    const title = String(req.body?.title || "").trim();
    if (!title) {
      res.status(400).json({ error: "Reminder title is required." });
      return;
    }
    if (isPollutedScheduleTitle(title)) {
      res.status(400).json({
        status: "rejected_by_memory_gate",
        error: "Rejected reminder title by the memory gate; nothing was saved.",
      });
      return;
    }
    try {
      if (persistenceReadyPromise) {
        await persistenceReadyPromise.catch(() => undefined);
      }
      const dueAt = req.body?.due_at ? String(req.body.due_at) : null;
      const priority = req.body?.priority ? String(req.body.priority) : "medium";
      const category = req.body?.category ? String(req.body.category) : "general";
      const nextRemId = reminderStore.peekNextId();
      const primaryRes = await writePrimarySafe("reminders", `rem_${nextRemId}`, {
        id: nextRemId,
        title,
        due_at: dueAt,
        priority,
        category,
        status: "pending",
        created_at: new Date().toISOString(),
      });
      if (primaryRes && !primaryRes.ok) {
        res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
          status: primaryRes.status,
          persisted: false,
          error: primaryRes.error || primaryRes.warning || "Reminder write failed.",
          persistence: primaryRes,
        });
        return;
      }
      const reminder = reminderStore.createReminder(title, dueAt, priority, category);
      await syncStoresToPersistence();
      res.json({ status: "success", reminder, ...(primaryRes ? { persistence: primaryRes } : {}) });
    } catch (err) {
      res.status(500).json({ persisted: false, error: safeExceptionMessage(err) });
    }
  });

  app.post("/api/reminders/complete", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Updating reminders")) return;
    const id = Number(req.body?.id);
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    if (id && primaryAdapter) {
      const existingRem = reminderStore.listReminders().find((r) => r.id === id);
      if (existingRem) {
        const primaryRes = await writePrimarySafe("reminders", `rem_${id}`, {
          ...existingRem,
          status: "completed",
          completed_at: new Date().toISOString(),
        });
        if (primaryRes && !primaryRes.ok) {
          res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
            status: primaryRes.status,
            success: false,
            persisted: false,
            error: primaryRes.error || "Reminder completion write failed.",
            persistence: primaryRes,
          });
          return;
        }
        const updated = reminderStore.completeReminder(id);
        if (updated) await syncStoresToPersistence();
        res.json({
          status: updated ? "success" : "error",
          success: Boolean(updated),
          reminder: updated,
          ...(primaryRes ? { persistence: primaryRes } : {}),
        });
        return;
      }
    }
    const updated = id ? reminderStore.completeReminder(id) : null;
    if (updated) await syncStoresToPersistence();
    res.json({
      status: updated ? "success" : "error",
      success: Boolean(updated),
      reminder: updated,
    });
  });

  app.delete("/api/reminders", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({
        success: false,
        error: "State modification is disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Deleting reminders")) return;
    const id = Number(req.query.id);
    if (persistenceReadyPromise) {
      await persistenceReadyPromise.catch(() => undefined);
    }
    if (id && primaryAdapter) {
      const delRes = await persistentCoordinator.delete("reminders", `rem_${id}`);
      if (!delRes.ok) {
        res.status(delRes.status === "write_failed" ? 503 : 400).json({
          success: false,
          persisted: false,
          error: delRes.error || "Reminder delete failed.",
          persistence: delRes,
        });
        return;
      }
      const ok = reminderStore.deleteReminder(id);
      if (ok) await syncStoresToPersistence();
      res.json({ success: ok, persistence: delRes });
      return;
    }
    const ok = id ? reminderStore.deleteReminder(id) : false;
    if (ok) await syncStoresToPersistence();
    res.json({ success: ok });
  });

  app.post("/api/reminders/cleanup-expired", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "State modification disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Managing reminders")) return;
    const maxHours = req.body?.max_overdue_hours !== undefined ? Number(req.body.max_overdue_hours) : 24;
    const result = reminderStore.expireOldReminders(maxHours);
    if (result.expired_count > 0) await syncStoresToPersistence();
    res.json({ status: "success", ...result });
  });

  app.get("/api/timers", (_req: Request, res: Response) => {
    res.json({ status: "success", timers: timerStore.listTimers() });
  });

  app.post("/api/timers", (req: Request, res: Response) => {
    const secs = Number(req.body?.seconds || 60);
    const label = String(req.body?.label || "Timer");
    const timer = timerStore.setTimer(secs, label);
    res.json({ status: "success", timer });
  });

  app.delete("/api/timers/:id", (req: Request, res: Response) => {
    const cancelled = timerStore.cancelTimer(Number(req.params.id));
    res.json({ status: cancelled ? "success" : "not_found", timer: cancelled });
  });

  app.get("/api/mindscape/nudges", (_req: Request, res: Response) => {
    res.json(mindscape.checkProactiveNudges());
  });

  // ==================== LOCAL ASSISTANT SUITE ROUTES (18 FEATURES) ====================
  const resolveSuiteOwnerId = (req: Request): string => {
    const resolved = resolveActiveUserForRequest(req);
    if (isFullyAuthenticatedSession(resolved) && resolved.user?.user_id) {
      return resolved.user.user_id;
    }
    return "primary";
  };

  // 1. Routines / Automations
  app.get("/api/suite/routines", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Viewing routines")) return;
    res.json({ status: "success", routines: assistantSuite.listRoutines(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/routines", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Creating routines")) return;
    try {
      const actions = Array.isArray(req.body?.actions)
        ? req.body.actions.map((x: unknown) => String(x))
        : String(req.body?.action || "").split(/\s*;\s*/).filter(Boolean);
      const routine = assistantSuite.createRoutine({
        owner_id: resolveSuiteOwnerId(req),
        name: String(req.body?.name || ""),
        trigger_time: String(req.body?.trigger_time || ""),
        actions,
        timezone: req.body?.timezone ? String(req.body.timezone) : undefined,
      });
      res.json({ status: "success", routine });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid routine" });
    }
  });
  app.patch("/api/suite/routines/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Updating routines")) return;
    const updated = assistantSuite.setRoutineEnabled(
      resolveSuiteOwnerId(req),
      Number(req.params.id),
      Boolean(req.body?.enabled)
    );
    res.status(updated ? 200 : 404).json({ status: updated ? "success" : "not_found", routine: updated });
  });
  app.delete("/api/suite/routines/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Deleting routines")) return;
    const ok = assistantSuite.deleteRoutine(resolveSuiteOwnerId(req), Number(req.params.id));
    res.status(ok ? 200 : 404).json({ status: ok ? "success" : "not_found" });
  });

  // 2. Proactive Daily Check-in
  app.get("/api/suite/checkin", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Daily check-in")) return;
    const owner = resolveSuiteOwnerId(req);
    res.json({ status: "success", config: assistantSuite.getCheckInConfig(owner), preview: assistantSuite.buildCheckInMessage(owner) });
  });
  app.put("/api/suite/checkin", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Daily check-in")) return;
    const config = assistantSuite.setCheckInConfig(resolveSuiteOwnerId(req), {
      enabled: typeof req.body?.enabled === "boolean" ? req.body.enabled : undefined,
      time: typeof req.body?.time === "string" ? req.body.time : undefined,
      timezone: typeof req.body?.timezone === "string" ? req.body.timezone : undefined,
    });
    res.json({ status: "success", config });
  });

  // 3. Calendar + ICS + CalDAV
  app.get("/api/suite/calendar", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Calendar")) return;
    const upcomingOnly = String(req.query.upcoming || "") === "true";
    res.json({ status: "success", events: assistantSuite.listCalendarEvents(resolveSuiteOwnerId(req), upcomingOnly) });
  });
  app.post("/api/suite/calendar", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Calendar")) return;
    try {
      const event = assistantSuite.createCalendarEvent({
        owner_id: resolveSuiteOwnerId(req),
        title: String(req.body?.title || ""),
        start_at: String(req.body?.start_at || ""),
        end_at: req.body?.end_at ? String(req.body.end_at) : null,
        location: req.body?.location ? String(req.body.location) : null,
        notes: req.body?.notes ? String(req.body.notes) : null,
      });
      res.json({ status: "success", event });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid event" });
    }
  });
  app.delete("/api/suite/calendar/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Calendar")) return;
    const ok = assistantSuite.deleteCalendarEvent(resolveSuiteOwnerId(req), Number(req.params.id));
    res.status(ok ? 200 : 404).json({ status: ok ? "success" : "not_found" });
  });
  app.post("/api/suite/calendar/import-ics", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Calendar import")) return;
    try {
      const out = assistantSuite.importIcsText(resolveSuiteOwnerId(req), String(req.body?.ics || ""));
      res.json({ status: "success", ...out });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "ICS import failed" });
    }
  });
  app.post("/api/suite/calendar/sync-caldav", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "CalDAV sync")) return;
    try {
      const out = await assistantSuite.syncCalDavUrl(resolveSuiteOwnerId(req), String(req.body?.url || ""));
      res.json({ status: "success", ...out });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "CalDAV sync failed" });
    }
  });
  app.get("/api/suite/calendar/export.ics", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Calendar export")) return;
    res.setHeader("Content-Type", "text/calendar; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="vision-calendar.ics"');
    res.send(assistantSuite.exportIcsText(resolveSuiteOwnerId(req)));
  });

  // 4. Email Reader (IMAP, no password leaked)
  app.get("/api/suite/email/config", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Email Reader")) return;
    res.json({ status: "success", ...assistantSuite.getEmailConfigSummary(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/email/config", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Email Reader")) return;
    try {
      const summary = assistantSuite.saveEmailConfig({
        owner_id: resolveSuiteOwnerId(req),
        host: String(req.body?.host || ""),
        port: req.body?.port ? Number(req.body.port) : 993,
        user: String(req.body?.user || ""),
        pass: String(req.body?.pass || ""),
        tls: req.body?.tls !== false,
      });
      res.json({ status: "success", ...summary });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid IMAP config" });
    }
  });
  app.get("/api/suite/email/unread", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Email Reader")) return;
    const limit = Math.max(1, Math.min(25, Number(req.query.limit || 10)));
    const result = await assistantSuite.listUnreadEmails(resolveSuiteOwnerId(req), limit);
    res.json({ status: result.error && !result.configured ? "unconfigured" : result.error ? "error" : "success", ...result });
  });
  app.get("/api/suite/email/:uid", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Email Reader")) return;
    const result = await assistantSuite.readEmailByUid(resolveSuiteOwnerId(req), Number(req.params.uid));
    res.status(result.ok ? 200 : 400).json(result);
  });

  // 5. News Briefing (public no-key RSS)
  app.get("/api/suite/news", async (req: Request, res: Response) => {
    const owner = isGuestAccess(req) ? "primary" : resolveSuiteOwnerId(req);
    const topicParam = String(req.query.topics || "").trim();
    const topics = topicParam ? topicParam.split(",").map((s) => s.trim()).filter(Boolean) : undefined;
    const briefing = await assistantSuite.getNewsBriefing(owner, topics, 8);
    res.json({ ...briefing, available_topics: assistantSuite.getAvailableNewsTopics() });
  });
  app.put("/api/suite/news/topics", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Saving news topics")) return;
    const topics = Array.isArray(req.body?.topics) ? req.body.topics.map((x: unknown) => String(x)) : [];
    res.json({ status: "success", topics: assistantSuite.setNewsTopics(resolveSuiteOwnerId(req), topics) });
  });

  // 6. Weather Briefing (Open-Meteo, no API key)
  app.get("/api/suite/weather", async (req: Request, res: Response) => {
    const owner = isGuestAccess(req) ? undefined : resolveSuiteOwnerId(req);
    const cityParam = String(req.query.city || "").trim();
    const lat = req.query.lat !== undefined ? Number(req.query.lat) : undefined;
    const lon = req.query.lon !== undefined ? Number(req.query.lon) : undefined;
    const coords =
      typeof lat === "number" && typeof lon === "number" && Number.isFinite(lat) && Number.isFinite(lon)
        ? { lat, lon, timezone: req.query.timezone ? String(req.query.timezone) : undefined }
        : undefined;
    const city = cityParam || (!coords && owner ? assistantSuite.getLastWeatherCity(owner) || "" : "");
    res.json(await assistantSuite.getWeatherBriefing(city, coords, owner));
  });

  // 7. Music Search (Audius + Radio Browser + YT embed)
  app.get("/api/suite/music/search", async (req: Request, res: Response) => {
    const q = String(req.query.q || "").trim();
    res.json(await assistantSuite.searchPlayableMusic(q));
  });

  // 7b. In-App Video Search (Internet Archive direct MP4/WebM + YT embed fallback)
  app.get("/api/suite/video/search", async (req: Request, res: Response) => {
    const q = String(req.query.q || "").trim();
    res.json(await assistantSuite.searchPlayableVideo(q));
  });

  // 8. Translate
  app.post("/api/suite/translate", async (req: Request, res: Response) => {
    const text = String(req.body?.text || "");
    const target = String(req.body?.target || "");
    const source = String(req.body?.source || "en");
    res.json(await assistantSuite.translateText(text, target, source));
  });

  // 9. Unit / Currency / Fast Math
  app.get("/api/suite/convert", async (req: Request, res: Response) => {
    const value = Number(req.query.value);
    const from = String(req.query.from || "");
    const to = String(req.query.to || "");
    const unitRes = assistantSuite.convertUnits(value, from, to);
    if (unitRes.status === "success") {
      res.json({ ...unitRes, kind: "unit" });
      return;
    }
    const curRes = await assistantSuite.convertCurrency(value, from, to);
    res.json({ ...curRes, kind: "currency" });
  });

  // 10. Notes / Ideas (separate from profile)
  app.get("/api/suite/notes", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Notes")) return;
    res.json({ status: "success", notes: assistantSuite.listNotes(resolveSuiteOwnerId(req), String(req.query.q || "")) });
  });
  app.post("/api/suite/notes", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Notes")) return;
    try {
      const note = assistantSuite.saveNote(
        resolveSuiteOwnerId(req),
        String(req.body?.content || ""),
        req.body?.title ? String(req.body.title) : undefined,
        Array.isArray(req.body?.tags) ? req.body.tags.map((x: unknown) => String(x)) : []
      );
      res.json({ status: "success", note });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid note" });
    }
  });
  app.delete("/api/suite/notes/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Notes")) return;
    const ok = assistantSuite.deleteNote(resolveSuiteOwnerId(req), Number(req.params.id));
    res.status(ok ? 200 : 404).json({ status: ok ? "success" : "not_found" });
  });

  // 11. Alarms
  app.get("/api/suite/alarms", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Alarms")) return;
    res.json({ status: "success", alarms: assistantSuite.listAlarms(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/alarms", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Alarms")) return;
    try {
      const alarm = assistantSuite.createAlarm(
        resolveSuiteOwnerId(req),
        String(req.body?.time || ""),
        String(req.body?.label || "Alarm"),
        Array.isArray(req.body?.repeat_days) ? req.body.repeat_days.map((x: unknown) => String(x)) : []
      );
      res.json({ status: "success", alarm });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid alarm" });
    }
  });
  app.post("/api/suite/alarms/:id/snooze", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Alarms")) return;
    const alarm = assistantSuite.snoozeAlarm(resolveSuiteOwnerId(req), Number(req.params.id), Number(req.body?.minutes || 5));
    res.status(alarm ? 200 : 404).json({ status: alarm ? "success" : "not_found", alarm });
  });
  app.delete("/api/suite/alarms/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Alarms")) return;
    const ok = assistantSuite.cancelAlarm(resolveSuiteOwnerId(req), Number(req.params.id));
    res.status(ok ? 200 : 404).json({ status: ok ? "success" : "not_found" });
  });

  // 13. Local Photos
  app.get("/api/suite/photos", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Photos")) return;
    res.json({ status: "success", photos: assistantSuite.listPhotos(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/photos", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Photos")) return;
    try {
      const photo = assistantSuite.savePhotoDataUrl(
        resolveSuiteOwnerId(req),
        String(req.body?.data_url || ""),
        req.body?.description ? String(req.body.description) : undefined
      );
      res.json({ status: "success", photo });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid photo" });
    }
  });
  app.get("/api/suite/photos/:id/file", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Photos")) return;
    const file = assistantSuite.getPhotoFilePath(resolveSuiteOwnerId(req), Number(req.params.id));
    if (!file) {
      res.status(404).json({ status: "not_found" });
      return;
    }
    res.setHeader("Content-Type", file.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(file.fullPath);
  });
  app.delete("/api/suite/photos/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Photos")) return;
    const ok = assistantSuite.deletePhoto(resolveSuiteOwnerId(req), Number(req.params.id));
    res.status(ok ? 200 : 404).json({ status: ok ? "success" : "not_found" });
  });

  // 14. Navigation (OpenStreetMap Nominatim + OSRM)
  app.post("/api/suite/navigate", async (req: Request, res: Response) => {
    const dest = String(req.body?.destination || "");
    const origin =
      req.body?.origin_coords &&
      typeof req.body.origin_coords.lat === "number" &&
      typeof req.body.origin_coords.lon === "number"
        ? { lat: req.body.origin_coords.lat, lon: req.body.origin_coords.lon }
        : String(req.body?.origin || "");
    const profile =
      req.body?.profile === "walking" || req.body?.profile === "cycling" ? req.body.profile : "driving";
    res.json(await assistantSuite.getNavigationRoute(origin, dest, profile));
  });

  // 15. Focus Mode
  app.get("/api/suite/focus", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Focus Mode")) return;
    res.json({ status: "success", session: assistantSuite.getActiveFocusSession(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/focus/start", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Focus Mode")) return;
    const session = assistantSuite.startFocusSession(
      resolveSuiteOwnerId(req),
      Number(req.body?.minutes || 25),
      String(req.body?.label || "Focus session")
    );
    res.json({ status: "success", session });
  });
  app.post("/api/suite/focus/stop", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Focus Mode")) return;
    res.json({ status: "success", stopped: assistantSuite.stopFocusSession(resolveSuiteOwnerId(req)) });
  });

  // 16. Multi-Device Conversation Handoff
  app.get("/api/suite/handoff", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Conversation handoff")) return;
    const limit = Math.max(1, Math.min(200, Number(req.query.limit || 40)));
    res.json({ status: "success", messages: assistantSuite.getHandoffHistory(resolveSuiteOwnerId(req), limit) });
  });

  // 17. Voice Shortcuts
  app.get("/api/suite/shortcuts", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Voice shortcuts")) return;
    res.json({ status: "success", shortcuts: assistantSuite.listVoiceShortcuts(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/shortcuts", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Voice shortcuts")) return;
    try {
      const actions = Array.isArray(req.body?.actions)
        ? req.body.actions.map((x: unknown) => String(x))
        : String(req.body?.action || "").split(/\s*;\s*/).filter(Boolean);
      const shortcut = assistantSuite.saveVoiceShortcut(
        resolveSuiteOwnerId(req),
        String(req.body?.trigger_phrase || ""),
        actions
      );
      res.json({ status: "success", shortcut });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid shortcut" });
    }
  });
  app.delete("/api/suite/shortcuts/:id", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Voice shortcuts")) return;
    const ok = assistantSuite.deleteVoiceShortcut(resolveSuiteOwnerId(req), Number(req.params.id));
    res.status(ok ? 200 : 404).json({ status: ok ? "success" : "not_found" });
  });

  // 18. Emergency SOS (ntfy, confirmation-gated)
  app.get("/api/suite/emergency/config", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Emergency SOS config")) return;
    res.json({ status: "success", config: assistantSuite.getEmergencyConfig(resolveSuiteOwnerId(req)) });
  });
  app.post("/api/suite/emergency/config", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Emergency SOS config")) return;
    try {
      const config = assistantSuite.saveEmergencyConfig({
        owner_id: resolveSuiteOwnerId(req),
        contact_label: String(req.body?.contact_label || ""),
        ntfy_topic: String(req.body?.ntfy_topic || ""),
        ntfy_server: req.body?.ntfy_server ? String(req.body.ntfy_server) : undefined,
        include_location: req.body?.include_location !== false,
      });
      res.json({ status: "success", config });
    } catch (err) {
      res.status(400).json({ status: "error", error: err instanceof Error ? err.message : "Invalid emergency config" });
    }
  });
  app.post("/api/suite/emergency/sos", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Emergency SOS")) return;
    const owner = resolveSuiteOwnerId(req);
    const loc =
      req.body?.location && typeof req.body.location.lat === "number" && typeof req.body.location.lon === "number"
        ? { lat: req.body.location.lat, lon: req.body.location.lon }
        : null;
    if (req.body?.confirm === true || req.body?.immediate === true) {
      const sent = await assistantSuite.sendSosAlert({
        owner_id: owner,
        message: req.body?.message ? String(req.body.message) : undefined,
        location: loc,
        fromPendingConfirmation: req.body?.confirm === true && !req.body?.immediate,
      });
      res.status(sent.ok ? 200 : 400).json(sent);
      return;
    }
    const conf = assistantSuite.requestSosConfirmation(owner, String(req.body?.message || "Owner requested SOS."), loc);
    res.json({ status: "confirmation_required", ...conf });
  });

  app.get("/api/files", (req: Request, res: Response) => {
    if (isGuestAccess(req)) {
      res.json({ files: [] });
      return;
    }
    res.json({ files: fileManager.listFiles() });
  });

  app.post("/api/files/read", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Reading workspace files")) return;
    res.json(fileManager.readFile(String(req.body?.filename || "")));
  });

  app.post("/api/files/inspect_csv", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Inspecting workspace CSV files")) return;
    res.json(fileManager.inspectCsv(String(req.body?.filename || "")));
  });

  app.post("/api/files/inspect_json", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Inspecting workspace JSON files")) return;
    res.json(fileManager.inspectJson(String(req.body?.filename || "")));
  });

  app.post("/api/files/create", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({
        error: "File writing and audit export are disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Creating workspace files")) return;
    const filename = String(req.body?.filename || "").trim();
    const content = String(req.body?.content || "");
    if (!filename) {
      res.json({ status: "error", message: "Filename is required." });
      return;
    }
    try {
      const existing = fileManager
        .listFiles(false)
        .some((f) => f.name.toLowerCase() === filename.toLowerCase());
      let guardrailSnapshotId: string | undefined;
      if (mindscape.listSnapshots().length === 0 || existing) {
        const snap = mindscape.createSnapshot(`pre_file_write_${filename}`);
        if (typeof snap.snapshot_id === "string") {
          guardrailSnapshotId = snap.snapshot_id;
        }
      }
      const success = fileManager.writeFile(filename, content);
      if (success) {
        res.json({
          status: "success",
          filename,
          ...(guardrailSnapshotId ? { snapshot_id: guardrailSnapshotId } : {}),
        });
      } else {
        res.json({ status: "error", message: "Failed to write file." });
      }
    } catch (err) {
      res.json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/files/upload", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({
        error: "File uploading is disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Uploading files")) return;
    try {
      const filename = String(req.body?.filename || "").trim();
      if (!filename) {
        res.status(400).json({ status: "error", message: "Filename is required." });
        return;
      }
      const b64 = String(req.body?.content_base64 || "").trim();
      const rawText = req.body?.content !== undefined ? String(req.body.content) : null;
      let buf: Buffer;
      if (b64) {
        const cleaned = b64.replace(/^data:[^;]+;base64,/i, "");
        buf = Buffer.from(cleaned, "base64");
      } else if (rawText !== null) {
        buf = Buffer.from(rawText, "utf-8");
      } else {
        res.status(400).json({
          status: "error",
          message: "Provide content_base64 or text content.",
        });
        return;
      }
      const saved = fileManager.writeUploadedBuffer(filename, buf);
      const readResult = fileManager.readFile(saved.filename, 120);
      res.json({
        status: "success",
        filename: saved.filename,
        size_bytes: saved.size_bytes,
        extension: saved.extension,
        extracted_preview: readResult.status === "success" ? String(readResult.content || "") : "",
        lines_read: readResult.lines_read ?? 0,
        total_lines: readResult.total_lines ?? 0,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.delete("/api/files", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({
        success: false,
        error: "File deletion is disabled in Public Demo mode.",
      });
      return;
    }
    if (rejectIfGuestSession(req, res, "Deleting files")) return;
    const filename = String(req.query.filename || req.body?.filename || "").trim();
    if (!filename) {
      res.status(400).json({ success: false, error: "Filename is required." });
      return;
    }
    try {
      const ok = fileManager.deleteFile(filename);
      if (!ok) {
        res.status(404).json({ success: false, error: `File '${filename}' not found.` });
        return;
      }
      res.json({ success: true, filename });
    } catch (err) {
      res.status(400).json({ success: false, error: safeExceptionMessage(err) });
    }
  });

  // ---- Single-Owner Account Auto-Login, MongoDB Sync & Global Permissions ----
  const requireOwnerAuth = (req: Request, res: Response): boolean => {
    const authHeader = String(req.headers.authorization || "");
    const bearer = authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (!mongoPersistence.verifySessionToken(bearer)) {
      res.status(401).json({
        status: "error",
        error: "Valid owner session Bearer token required.",
      });
      return false;
    }
    return true;
  };

  app.get("/api/account/status", async (_req: Request, res: Response) => {
    await waitForCloudReady();
    res.json(mongoPersistence.getPublicStatus());
  });

  app.get("/api/projects", (_req: Request, res: Response) => {
    const fromMemory = extractProjectsFromMemoryStore();
    const persisted = mongoPersistence.listSavedProjects();
    const dedup = new Map<string, ProjectBuildRecord>();
    for (const p of [...fromMemory, ...persisted]) {
      const key = `${p.filename}::${p.project_name.toLowerCase()}`;
      if (!dedup.has(key)) dedup.set(key, p);
    }
    res.json({
      status: "success",
      persistence_mode: mongoPersistence.getPersistenceMode(),
      projects: Array.from(dedup.values()).slice(0, 30),
    });
  });

  // ---- Permanent Single-Account-Per-User (SQLite WAL + Auto-Recovery + Multi-Device Link) ----
  const RECOVERY_COOKIE_NAME = "vision_device_recovery";

  const parseCookies = (req: Request): Record<string, string> => {
    const out: Record<string, string> = {};
    const raw = String(req.headers.cookie || "");
    if (!raw) return out;
    for (const pair of raw.split(";")) {
      const idx = pair.indexOf("=");
      if (idx === -1) continue;
      const k = pair.slice(0, idx).trim();
      const v = pair.slice(idx + 1).trim();
      try {
        out[k] = decodeURIComponent(v);
      } catch {
        out[k] = v;
      }
    }
    return out;
  };

  const setRecoveryCookie = (req: Request, res: Response, token: string): void => {
    const isHttps =
      req.secure || String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");
    const attrs = [
      `${RECOVERY_COOKIE_NAME}=${encodeURIComponent(token)}`,
      "Path=/",
      "Max-Age=31536000",
      "HttpOnly",
      isHttps ? "SameSite=None" : "SameSite=Lax",
      ...(isHttps ? ["Secure", "Partitioned"] : []),
    ];
    res.append("Set-Cookie", attrs.join("; "));
  };

  const clearRecoveryCookie = (req: Request, res: Response): void => {
    const isHttps =
      req.secure ||
      String(req.headers["x-forwarded-proto"] || "").toLowerCase().includes("https");
    const attrs = [
      `${RECOVERY_COOKIE_NAME}=`,
      "Path=/",
      "Max-Age=0",
      "HttpOnly",
      `SameSite=${isHttps ? "None" : "Lax"}`,
      ...(isHttps ? ["Secure", "Partitioned"] : []),
    ];
    res.append("Set-Cookie", attrs.join("; "));
  };

  const computeIpUaHash = (req: Request): string => {
    const ipRaw = String(req.headers["x-forwarded-for"] || req.ip || req.socket.remoteAddress || "")
      .split(",")[0]
      .trim();
    // Use subnet prefix (/24 IPv4 or /64 IPv6) + User-Agent so minor DHCP changes still recover cleanly
    const subnet = ipRaw.includes(".")
      ? ipRaw.split(".").slice(0, 3).join(".")
      : ipRaw.split(":").slice(0, 4).join(":");
    const ua = String(req.headers["user-agent"] || "").trim().slice(0, 160);
    if (!subnet && !ua) return "";
    return crypto.createHash("sha256").update(`${subnet}|${ua}`).digest("hex");
  };

  const isValidMutationOrigin = (req: Request): boolean => {
    const origin = String(req.headers.origin || "").trim();
    if (!origin) return true;
    const forwardedHost = String(req.headers["x-forwarded-host"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const directHost = String(req.get("host") || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const host = forwardedHost || directHost;
    if (!host) return true;
    try {
      const parsed = new URL(origin);
      const originHost = parsed.host.toLowerCase();
      if (originHost === host || (directHost && originHost === directHost)) return true;
      // Behind HTTPS reverse proxies, forwarded Host may omit/add standard port or rewrite host for preview iframe
      if (forwardedHost && parsed.hostname.toLowerCase() === forwardedHost.split(":")[0]) return true;
      return false;
    } catch {
      return false;
    }
  };

  const resolveActiveUserForRequest = (req: Request) => {
    const cookies = parseCookies(req);
    const headerSessionToken = String(req.headers["x-session-token"] || "").trim();
    const recoveryToken = cookies[RECOVERY_COOKIE_NAME] || headerSessionToken || "";
    const hardwareSignature = String(
      req.headers["x-device-signature"] || req.body?.hardware_signature || ""
    ).trim();
    const deviceId = String(
      req.headers["x-device-id"] || req.body?.device_id || ""
    ).trim();
    const ipUaHash = computeIpUaHash(req);
    const strong = coreMemory.findActiveDeviceByStrongSignals({
      recoveryToken,
      hardwareSignature,
      deviceId,
    });
    if (strong) {
      return {
        ...strong,
        recoveryToken,
        hardwareSignature,
        deviceId,
        ipUaHash,
      };
    }
    return {
      user: null,
      device: null,
      matchedBy: null,
      recoveryToken,
      hardwareSignature,
      deviceId,
      ipUaHash,
    };
  };

  const isFullyAuthenticatedSession = (resolved: ReturnType<typeof resolveActiveUserForRequest>): boolean => {
    if (!resolved.user) return false;
    if (resolved.matchedBy === "recovery_token") return true;
    return !resolved.user.has_pin;
  };

  app.get("/api/account/session", async (req: Request, res: Response) => {
    await waitForCloudReady();
    const primary = coreMemory.getPrimaryUser();
    const resolved = resolveActiveUserForRequest(req);
    if (resolved.user && isFullyAuthenticatedSession(resolved)) {
      if (resolved.recoveryToken) {
        setRecoveryCookie(req, res, resolved.recoveryToken);
      }
      const profile = coreMemory.getUserProfile(resolved.user.user_id);
      const devices = coreMemory.listUserDevices(resolved.user.user_id);
      res.json({
        status: "authenticated",
        needs_link: false,
        needs_setup: false,
        needs_pin: false,
        device_is_linked: true,
        allow_guest: false,
        all_devices_are_owners: true,
        matched_by: resolved.matchedBy,
        is_owner_device: true,
        ...(resolved.recoveryToken ? { session_token: resolved.recoveryToken } : {}),
        user: resolved.user,
        device: resolved.device,
        profile,
        devices,
      });
      return;
    }
    if (resolved.user && !isFullyAuthenticatedSession(resolved)) {
      res.json({
        status: "welcome_back",
        needs_pin: true,
        needs_link: false,
        needs_setup: false,
        device_is_linked: true,
        allow_guest: false,
        all_devices_are_owners: true,
        matched_by: resolved.matchedBy,
        matched_username: resolved.user.username,
        user_id: resolved.user.user_id,
        device: resolved.device
          ? {
              device_id: resolved.device.device_id,
              display_label: resolved.device.display_label,
              platform: resolved.device.platform,
              is_owner_device: true,
            }
          : null,
        has_pin: resolved.user.has_pin,
        has_recovery_code: resolved.user.has_recovery_code,
        message: `Welcome back, ${resolved.user.username}. Enter PIN.`,
      });
      return;
    }
    if (primary) {
      res.json({
        status: "needs_link",
        needs_link: true,
        needs_setup: false,
        needs_pin: false,
        device_is_linked: false,
        allow_guest: true,
        allow_create_new_user: true,
        all_devices_are_owners: true,
        message:
          "Continue as Guest (chat-only across all 24 Faces), link to your existing account with a 6-digit Link Code, or create your own separate fleet.",
      });
      return;
    }
    res.json({
      status: "needs_setup",
      needs_link: false,
      needs_setup: true,
      needs_pin: false,
      device_is_linked: false,
      allow_guest: true,
      allow_create_new_user: true,
      all_devices_are_owners: true,
      message: "Continue as Guest or create your permanent V.I.S.I.O.N. fleet account.",
    });
  });

  const handleRegisterFleet = async (req: Request, res: Response): Promise<void> => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    await waitForCloudReady();
    try {
      assertSafeMongoValue(req.body || {});
      const cookies = parseCookies(req);
      const recoveryToken =
        cookies[RECOVERY_COOKIE_NAME] || String(req.headers["x-session-token"] || "").trim();
      const username = String(req.body?.username || "").trim();
      const pin = req.body?.pin ? String(req.body.pin).trim() : undefined;
      const platform = String(req.body?.platform || "web").trim();
      const hardwareSignature = String(
        req.headers["x-device-signature"] || req.body?.hardware_signature || ""
      ).trim();
      const deviceId = req.body?.device_id
        ? String(req.body.device_id)
        : req.headers["x-device-id"]
          ? String(req.headers["x-device-id"])
          : undefined;
      const ipUaHash = computeIpUaHash(req);
      if (!username) {
        res.status(400).json({ status: "error", error: "username is required." });
        return;
      }

      const registered = coreMemory.registerFleetOwner({
        username,
        pin,
        display_name: req.body?.display_name ? String(req.body.display_name) : username,
        deviceId,
        platform,
        hardwareSignature,
        ipUaHash,
        recoveryToken,
        capabilities:
          req.body?.capabilities && typeof req.body.capabilities === "object"
            ? (req.body.capabilities as Record<string, unknown>)
            : undefined,
      });

      if (registered.status === "device_already_linked") {
        res.status(409).json({
          status: "error",
          code: "DEVICE_ALREADY_LINKED",
          linked_username: registered.user.username,
          message: registered.message,
        });
        return;
      }
      if (registered.status === "username_taken") {
        res.status(409).json({
          status: "error",
          code: "USERNAME_TAKEN",
          needs_link: true,
          message: registered.message,
        });
        return;
      }

      hardwareBridge.registerBoundDevice({
        deviceId: registered.device.device_id,
        platform: registered.device.platform,
        label: registered.device.display_label,
        deviceNumber: registered.device.device_number,
        online: true,
      });
      setRecoveryCookie(req, res, registered.recoveryToken);
      void syncStoresToPersistence().catch(() => {});
      res.json({
        status: "success",
        account_status: "created",
        is_owner_device: true,
        allow_guest: false,
        device_is_linked: true,
        session_token: registered.recoveryToken,
        recovery_code: registered.recoveryCode,
        user: registered.user,
        device: registered.device,
        devices: coreMemory.listUserDevices(registered.user.user_id),
        profile: coreMemory.getUserProfile(registered.user.user_id),
        message: registered.message,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  };

  app.post("/api/account/register", handleRegisterFleet);
  app.post("/api/account/create", handleRegisterFleet);

  app.post("/api/account/unlock", async (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    await waitForCloudReady();
    try {
      assertSafeMongoValue(req.body || {});
      const pin = String(req.body?.pin || "").trim();
      const username = String(req.body?.username || "").trim();
      const resolved = resolveActiveUserForRequest(req);
      let targetUser = resolved.user;
      if (!targetUser && username) {
        targetUser = coreMemory.getUserByUsername(username);
      }
      if (!targetUser) {
        res.status(404).json({
          status: "error",
          code: "USER_NOT_FOUND",
          message: "No linked fleet found for this device.",
        });
        return;
      }
      if (targetUser.has_pin) {
        const check = coreMemory.verifyUserPinDetailed(targetUser.user_id, pin);
        if (!check.ok) {
          res.status(check.locked ? 429 : 401).json({
            status: "error",
            code: check.locked ? "PIN_LOCKED_OUT" : "INVALID_PIN",
            ...(check.locked ? { retry_after_seconds: check.retry_after_seconds } : {}),
            message: check.locked
              ? `Too many failed PIN attempts. Try again in ${check.retry_after_seconds}s.`
              : `Invalid PIN for '${targetUser.username}'.`,
          });
          return;
        }
      }
      const linked = coreMemory.linkOrRecoverDevice({
        userId: targetUser.user_id,
        deviceId: resolved.device?.device_id || (req.body?.device_id ? String(req.body.device_id) : undefined),
        platform: String(req.body?.platform || resolved.device?.platform || "web"),
        hardwareSignature: resolved.hardwareSignature,
        ipUaHash: resolved.ipUaHash,
        recoveryToken: resolved.recoveryToken,
        online: true,
      });
      setRecoveryCookie(req, res, linked.recoveryToken);
      void syncStoresToPersistence().catch(() => {});
      res.json({
        status: "success",
        is_owner_device: true,
        device_is_linked: true,
        allow_guest: false,
        session_token: linked.recoveryToken,
        user: targetUser,
        device: linked.device,
        devices: coreMemory.listUserDevices(targetUser.user_id),
        profile: coreMemory.getUserProfile(targetUser.user_id),
        message: `Welcome back, ${targetUser.username}. Your fleet and data are restored.`,
      });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      res.status(code === "DEVICE_ALREADY_LINKED" ? 409 : 400).json({
        status: "error",
        ...(code ? { code } : {}),
        message: safeExceptionMessage(err),
      });
    }
  });

  app.post("/api/account/reset-pin", async (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    await waitForCloudReady();
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const username = String(req.body?.username || resolved.user?.username || "").trim();
      const recoveryCode = String(req.body?.recovery_code || "").trim();
      const newPin = String(req.body?.new_pin || req.body?.pin || "").trim();
      if (!username || !recoveryCode || !newPin) {
        res.status(400).json({
          status: "error",
          message: "Username, 12-word recovery code, and new PIN are required.",
        });
        return;
      }
      const out = coreMemory.resetPinWithRecoveryCode({
        username,
        recoveryCode,
        newPin,
      });
      if (!out.ok || !out.user) {
        const status =
          out.code === "PIN_LOCKED_OUT"
            ? 429
            : out.code === "USER_NOT_FOUND"
              ? 404
              : out.code === "INVALID_NEW_PIN"
                ? 400
                : 401;
        res.status(status).json({
          status: "error",
          code: out.code || "RESET_FAILED",
          ...(out.retry_after_seconds ? { retry_after_seconds: out.retry_after_seconds } : {}),
          message: out.message,
        });
        return;
      }

      // If this device is unlinked or already belongs to this user, restore its authenticated session cookie.
      let restoredDevice = null;
      let restoredSessionToken: string | undefined;
      if (!resolved.device || resolved.user?.user_id === out.user.user_id) {
        const linked = coreMemory.linkOrRecoverDevice({
          userId: out.user.user_id,
          deviceId: resolved.device?.device_id || (req.body?.device_id ? String(req.body.device_id) : undefined),
          platform: String(req.body?.platform || resolved.device?.platform || "web"),
          hardwareSignature: resolved.hardwareSignature,
          ipUaHash: resolved.ipUaHash,
          recoveryToken: resolved.recoveryToken,
          online: true,
        });
        restoredDevice = linked.device;
        restoredSessionToken = linked.recoveryToken;
        setRecoveryCookie(req, res, linked.recoveryToken);
      }
      void syncStoresToPersistence().catch(() => {});

      res.json({
        status: "success",
        ...(restoredSessionToken ? { session_token: restoredSessionToken } : {}),
        user: out.user,
        device: restoredDevice,
        new_recovery_code: out.newRecoveryCode,
        message: out.message,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/account/recovery-code/regenerate", (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    const resolved = resolveActiveUserForRequest(req);
    if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
      res.status(401).json({
        status: "error",
        code: "AUTH_REQUIRED",
        message: "Sign in on a linked device to regenerate your 12-word Recovery Code.",
      });
      return;
    }
    const currentPin = String(req.body?.pin || "").trim();
    const out = coreMemory.regenerateRecoveryCode(resolved.user.user_id, currentPin);
    if (!out.ok) {
      res.status(out.code === "PIN_LOCKED_OUT" ? 429 : 401).json({
        status: "error",
        code: out.code || "INVALID_PIN",
        ...(out.retry_after_seconds ? { retry_after_seconds: out.retry_after_seconds } : {}),
        message: out.message,
      });
      return;
    }
    res.json({
      status: "success",
      recovery_code: out.recoveryCode,
      message: out.message,
    });
  });

  app.post("/api/account/unlink", (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      if (!resolved.user || !resolved.device) {
        res.status(404).json({
          status: "error",
          code: "DEVICE_NOT_LINKED",
          message: "This device is not currently linked to any account.",
        });
        return;
      }
      const targetDeviceId = String(req.body?.device_id || resolved.device.device_id).trim();
      const pin = String(req.body?.pin || "").trim();
      const out = coreMemory.unlinkDevice({
        userId: resolved.user.user_id,
        deviceId: targetDeviceId,
        pin,
      });
      if (!out.unlinked) {
        res.status(out.code === "PIN_LOCKED_OUT" ? 429 : out.code === "INVALID_PIN" ? 401 : 404).json({
          status: "error",
          code: out.code || "UNLINK_FAILED",
          message: out.message,
        });
        return;
      }
      wsHub.removeConnectedDevice(targetDeviceId, resolved.user.user_id);
      hardwareBridge.markBoundDeviceOffline(targetDeviceId);
      if (targetDeviceId === resolved.device.device_id) {
        clearRecoveryCookie(req, res);
      }
      res.json({
        status: "success",
        unlinked: true,
        device: out.device,
        message: out.message,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/account/link-code", (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    const resolved = resolveActiveUserForRequest(req);
    let targetUser = isFullyAuthenticatedSession(resolved) ? resolved.user : null;
    if (!targetUser) {
      const username = String(req.body?.username || "").trim();
      const pin = String(req.body?.pin || "").trim();
      if (username && pin) {
        const check = coreMemory.verifyUserPinDetailed(username, pin);
        if (check.locked) {
          res.status(429).json({
            status: "error",
            code: "PIN_LOCKED_OUT",
            retry_after_seconds: check.retry_after_seconds,
            message: `Too many failed PIN attempts. Try again in ${check.retry_after_seconds}s.`,
          });
          return;
        }
        targetUser = check.ok ? check.user : null;
      }
    }
    if (!targetUser) {
      res.status(401).json({
        status: "error",
        code: "AUTH_REQUIRED",
        message: "Sign in on any linked device (or supply your username + PIN) to generate a Link Code.",
      });
      return;
    }
    try {
      // All linked devices are Owners — no OWNER_DEVICE_ONLY restriction.
      const generated = coreMemory.generateDeviceLinkCode(targetUser.user_id, 10 * 60 * 1000);
      res.json({
        status: "success",
        ...generated,
        username: targetUser.username,
      });
    } catch (err) {
      res.status(400).json({
        status: "error",
        message: safeExceptionMessage(err),
      });
    }
  });

  app.post("/api/account/link-device", async (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    await waitForCloudReady();
    try {
      assertSafeMongoValue(req.body || {});
      const cookies = parseCookies(req);
      const recoveryToken =
        cookies[RECOVERY_COOKIE_NAME] || String(req.headers["x-session-token"] || "").trim();
      const linkCode = String(req.body?.link_code || req.body?.code || "").trim();
      const username = String(req.body?.username || "").trim();
      const pin = String(req.body?.pin || "").trim();
      const platform = String(req.body?.platform || "web").trim();
      const hardwareSignature = String(
        req.headers["x-device-signature"] || req.body?.hardware_signature || ""
      ).trim();
      const reqDeviceId = req.body?.device_id
        ? String(req.body.device_id)
        : req.headers["x-device-id"]
          ? String(req.headers["x-device-id"])
          : undefined;
      const ipUaHash = computeIpUaHash(req);

      // Enforce 1 device = 1 user BEFORE attempting sign-in or redeeming link code
      const existingActiveLink = coreMemory.findActiveDeviceByStrongSignals({
        recoveryToken,
        hardwareSignature,
        deviceId: reqDeviceId,
      });
      if (existingActiveLink) {
        const attemptingDifferentUser =
          (username && username.toLowerCase() !== existingActiveLink.user.username.toLowerCase()) ||
          Boolean(linkCode);
        if (attemptingDifferentUser) {
          res.status(409).json({
            status: "error",
            code: "DEVICE_ALREADY_LINKED",
            linked_username: existingActiveLink.user.username,
            message: `This device is already permanently linked to '${existingActiveLink.user.username}'. Unlink this device with PIN confirmation before signing in or linking another account.`,
          });
          return;
        }
      }

      let matchedUser = null;
      if (linkCode) {
        matchedUser = await coreMemory.redeemDeviceLinkCodeAsync(linkCode);
        if (!matchedUser) {
          res.status(401).json({ status: "error", message: "Invalid or expired 6-digit link code." });
          return;
        }
      } else if (username && pin) {
        const check = coreMemory.verifyUserPinDetailed(username, pin);
        if (check.locked) {
          res.status(429).json({
            status: "error",
            code: "PIN_LOCKED_OUT",
            retry_after_seconds: check.retry_after_seconds,
            message: `Too many failed PIN attempts. Try again in ${check.retry_after_seconds}s.`,
          });
          return;
        }
        matchedUser = check.ok ? check.user : null;
        if (!matchedUser) {
          res.status(401).json({ status: "error", message: "Invalid username or PIN." });
          return;
        }
      } else if (username) {
        const candidate = coreMemory.getUserByUsername(username);
        if (candidate && !candidate.has_pin) {
          matchedUser = candidate;
        } else {
          res.status(401).json({
            status: "error",
            message: "Provide your PIN or a 6-digit Link Code to attach this device.",
          });
          return;
        }
      } else {
        res.status(400).json({
          status: "error",
          message: "Provide a 6-digit link_code from the Owner Device or username + pin.",
        });
        return;
      }

      if (existingActiveLink && existingActiveLink.user.user_id !== matchedUser.user_id) {
        res.status(409).json({
          status: "error",
          code: "DEVICE_ALREADY_LINKED",
          linked_username: existingActiveLink.user.username,
          message: `This device is already linked to '${existingActiveLink.user.username}'. Unlink first with PIN confirmation.`,
        });
        return;
      }

      const linked = coreMemory.linkOrRecoverDevice({
        userId: matchedUser.user_id,
        deviceId: reqDeviceId,
        platform,
        hardwareSignature,
        ipUaHash,
        recoveryToken,
        capabilities:
          req.body?.capabilities && typeof req.body.capabilities === "object"
            ? (req.body.capabilities as Record<string, unknown>)
            : undefined,
      });
      hardwareBridge.registerBoundDevice({
        deviceId: linked.device.device_id,
        platform: linked.device.platform,
        label: linked.device.display_label,
        deviceNumber: linked.device.device_number,
        online: true,
      });
      setRecoveryCookie(req, res, linked.recoveryToken);
      void syncStoresToPersistence().catch(() => {});
      res.json({
        status: "success",
        is_owner_device: Boolean(linked.device.is_owner_device),
        session_token: linked.recoveryToken,
        user: matchedUser,
        device: linked.device,
        deduplicated: linked.deduplicated,
        devices: coreMemory.listUserDevices(matchedUser.user_id),
        profile: coreMemory.getUserProfile(matchedUser.user_id),
        message: `Linked ${linked.device.display_label} to permanent account '${matchedUser.username}'.`,
      });
    } catch (err) {
      const code = (err as { code?: string })?.code;
      res.status(code === "DEVICE_ALREADY_LINKED" ? 409 : 400).json({
        status: "error",
        ...(code ? { code } : {}),
        message: safeExceptionMessage(err),
      });
    }
  });

  app.delete("/api/account", (_req: Request, res: Response) => {
    res.status(403).json({
      status: "blocked",
      code: "PERMANENT_ACCOUNT_LOCKED",
      message: "Permanent accounts are locked and cannot be deleted.",
    });
  });

  app.delete("/api/users/:userId", (req: Request, res: Response) => {
    const out = coreMemory.deleteUser(String(req.params.userId || ""));
    res.status(out.blocked ? 403 : 404).json({
      status: out.blocked ? "blocked" : "not_found",
      code: out.blocked ? "PERMANENT_ACCOUNT_LOCKED" : "USER_NOT_FOUND",
      message: out.message,
    });
  });

  app.get("/api/profile", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
      res.json({ status: "success", profile: null, user: null, devices: [] });
      return;
    }
    const profileRow = coreMemory.getUserProfile(resolved.user.user_id);
    const coreMemories = coreMemory.recallCoreMemories(resolved.user.user_id);
    const storeMemories = memoryStore.listMemories();
    const appSettings = coreMemory.getAppSettings(resolved.user.user_id);
    const canonical = buildCanonicalUserProfile({
      profileRow,
      coreMemories,
      storeMemories,
      appSettings,
    });
    res.json({
      status: "success",
      user: resolved.user,
      device: resolved.device,
      profile: profileRow,
      canonical_profile: canonical,
      canonical_summary: renderCanonicalProfileSummary(canonical, { includeAppSettings: true }),
      devices: coreMemory.listUserDevices(resolved.user.user_id),
    });
  });

  app.post("/api/profile", async (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    try {
      const resolved = resolveActiveUserForRequest(req);
      if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
        res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
        return;
      }
      const existing = coreMemory.getUserProfile(resolved.user.user_id);
      if (req.body?.gender !== undefined && existing?.gender?.trim()) {
        const prevNorm = existing.gender.trim().toLowerCase().replace(/[^a-z-]/g, "");
        const nextRaw = String(req.body.gender).trim();
        const nextNorm = nextRaw.toLowerCase().replace(/[^a-z-]/g, "");
        const sameMeaning =
          prevNorm === nextNorm ||
          (prevNorm === "bigender" && nextNorm === "bi-gender") ||
          (prevNorm === "bi-gender" && nextNorm === "bigender");
        if (nextNorm && !sameMeaning && req.body?.confirm_overwrite !== true) {
          res.status(409).json({
            status: "conflict",
            conflict: true,
            field: "gender",
            existing_value: existing.gender,
            proposed_value: nextRaw,
            profile: existing,
            message: `Saved profile lists gender as '${existing.gender}', while you entered '${nextRaw}'. Which one should I keep?`,
          });
          return;
        }
      }
      const profilePatch = {
        ...(req.body?.display_name !== undefined ? { display_name: String(req.body.display_name) } : {}),
        ...(req.body?.gender !== undefined ? { gender: String(req.body.gender) } : {}),
        ...(req.body?.dob !== undefined ? { dob: req.body.dob ? String(req.body.dob) : null } : {}),
        ...(req.body?.home_city !== undefined ? { home_city: String(req.body.home_city) } : {}),
        ...(req.body?.phone !== undefined ? { phone: String(req.body.phone) } : {}),
        ...(req.body?.email !== undefined ? { email: String(req.body.email) } : {}),
        ...(req.body?.health_notes !== undefined ? { health_notes: String(req.body.health_notes) } : {}),
        ...(req.body?.preferences && typeof req.body.preferences === "object"
          ? { preferences: req.body.preferences as Record<string, unknown> }
          : {}),
      };
      if (persistenceReadyPromise) {
        await persistenceReadyPromise.catch(() => undefined);
      }
      const primaryRes = await writePrimarySafe("profile", resolved.user.user_id, {
        ...(existing || {}),
        ...profilePatch,
        user_id: resolved.user.user_id,
        updated_at: new Date().toISOString(),
      });
      if (primaryRes && !primaryRes.ok) {
        res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
          status: primaryRes.status,
          persisted: false,
          error: primaryRes.error || "Profile write failed.",
          persistence: primaryRes,
        });
        return;
      }
      const updated = coreMemory.updateUserProfile(resolved.user.user_id, profilePatch);
      const scalarMirrors: Array<[string, string | null | undefined, string, boolean]> = [
        ["operator_name", updated.display_name, "identity", req.body?.display_name !== undefined],
        ["operator_gender", updated.gender, "identity", req.body?.gender !== undefined],
        ["operator_dob", updated.dob, "identity", req.body?.dob !== undefined],
        ["home_city", updated.home_city, "fact", req.body?.home_city !== undefined],
        ["operator_phone", updated.phone, "identity", req.body?.phone !== undefined],
        ["operator_email", updated.email, "identity", req.body?.email !== undefined],
      ];
      for (const [mKey, mVal, mCat, wasPatched] of scalarMirrors) {
        if (mVal && String(mVal).trim()) {
          const cleanM = String(mVal).trim();
          memoryStore.saveMemory(mKey, cleanM, mCat);
          coreMemory.recordCoreMemory(resolved.user.user_id, {
            key: mKey,
            value: cleanM,
            source_face: "api_profile",
          });
        } else if (wasPatched) {
          memoryStore.deleteMemory(mKey);
          coreMemory.deleteCoreMemory(resolved.user.user_id, mKey);
          coreMemory.deleteCoreMemory("primary", mKey);
          agent.getCognitiveBond().deleteMemory(resolved.user.user_id, mKey);
          agent.getCognitiveBond().deleteMemory("primary", mKey);
        }
      }
      await syncStoresToPersistence();
      const verifiedProfile = coreMemory.getUserProfile(resolved.user.user_id) || updated;
      res.json({
        status: "success",
        verified: true,
        profile: verifiedProfile,
        canonical_profile: buildCanonicalUserProfile({
          profileRow: verifiedProfile,
          coreMemories: coreMemory.recallCoreMemories(resolved.user.user_id),
          storeMemories: memoryStore.listMemories(),
          appSettings: coreMemory.getAppSettings(resolved.user.user_id),
        }),
        ...(primaryRes ? { persistence: primaryRes } : {}),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/app-state", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const uid =
      resolved.user && isFullyAuthenticatedSession(resolved)
        ? resolved.user.user_id
        : "owner_default";
    const appState = coreMemory.getAppSettings(uid);
    res.json({
      status: "success",
      user_id: uid === "owner_default" ? null : uid,
      app_state: appState,
      last_saved: appState.last_saved || appState.lastSavedAt || null,
    });
  });

  app.put("/api/app-state", (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    try {
      const resolved = resolveActiveUserForRequest(req);
      const uid =
        resolved.user && isFullyAuthenticatedSession(resolved)
          ? resolved.user.user_id
          : "owner_default";
      const rawPatch =
        req.body?.app_state && typeof req.body.app_state === "object"
          ? (req.body.app_state as Partial<AppStatePromptContext>)
          : ((req.body || {}) as Partial<AppStatePromptContext>);
      assertSafeMongoValue(rawPatch);
      const saved = coreMemory.saveAppSettings(uid, rawPatch);
      if (uid !== "owner_default") {
        coreMemory.recordAccountAudit({
          userId: uid,
          category: "settings_update",
          summary: `App settings updated (${Object.keys(rawPatch).slice(0, 6).join(", ") || "state"})`,
        });
      }
      broadcastSync("app_state_update", {
        user_id: uid === "owner_default" ? null : uid,
        app_state: saved.settings,
        last_saved: saved.last_saved,
      });
      res.json({
        status: "success",
        app_state: saved.settings,
        last_saved: saved.last_saved,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/account/export", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const hasOpToken = hasOperatorBearerOrHeader(req);
    if (!hasOpToken && (!resolved.user || !isFullyAuthenticatedSession(resolved))) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device to export data." });
      return;
    }
    const targetUserId = resolved.user?.user_id || coreMemory.getPrimaryUser()?.user_id || "";
    const coreBundle = targetUserId ? coreMemory.exportUserBundle(targetUserId) : null;
    if (!coreBundle) {
      res.status(404).json({ status: "error", message: "User archive not found." });
      return;
    }
    auditManager.recordEvent("security_governance", "account_export", {
      memories: memoryStore.listMemories().length,
    });
    res.json({
      status: "success",
      ...coreBundle,
      local_stores: {
        memories: memoryStore.exportState(),
        tasks: taskStore.exportState(),
        reminders: reminderStore.exportState(),
        timers: timerStore.listTimers(),
      },
    });
  });

  app.post("/api/account/restore", async (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    const resolved = resolveActiveUserForRequest(req);
    const hasOpToken = hasOperatorBearerOrHeader(req);
    if (!hasOpToken && (!resolved.user || !isFullyAuthenticatedSession(resolved))) {
      res.status(401).json({
        status: "error",
        code: "OPERATOR_AUTH_REQUIRED",
        message: "Authenticate your linked device or supply operator token to restore backup.",
      });
      return;
    }
    if (req.body?.confirm !== true) {
      res.status(400).json({
        status: "confirmation_required",
        message: "Explicit confirm=true is required to restore an account archive.",
      });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const archive = (req.body?.archive && typeof req.body.archive === "object"
        ? req.body.archive
        : req.body) as Record<string, unknown>;
      const targetUserId = resolved.user?.user_id || coreMemory.getPrimaryUser()?.user_id || "primary";

      const localStores = (archive.local_stores && typeof archive.local_stores === "object"
        ? archive.local_stores
        : archive) as Record<string, unknown>;
      const rawMemories = Array.isArray(localStores.memories) ? localStores.memories : [];
      const cleaned = cleanAndDeduplicateFacts(
        rawMemories.map((m) => {
          const rec = (m || {}) as Record<string, unknown>;
          return {
            key: String(rec.key || ""),
            value: String(rec.value || ""),
            category: typeof rec.category === "string" ? rec.category : "general",
            updated_at: typeof rec.updated_at === "string" ? rec.updated_at : new Date().toISOString(),
            created_at: typeof rec.created_at === "string" ? rec.created_at : new Date().toISOString(),
          };
        })
      );

      let restoredMemories = 0;
      for (const item of cleaned.clean) {
        if (memoryStore.saveMemory(item.key, item.value, item.category || "general")) {
          restoredMemories += 1;
        }
      }

      if (archive.profile && typeof archive.profile === "object" && resolved.user) {
        const p = archive.profile as Record<string, unknown>;
        const patch: Record<string, unknown> = {};
        if (typeof p.display_name === "string" && p.display_name.trim()) {
          patch.display_name = p.display_name.trim();
        }
        if (typeof p.home_city === "string" && p.home_city.trim()) {
          patch.home_city = p.home_city.trim();
        }
        if (typeof p.health_notes === "string" && p.health_notes.trim()) {
          patch.health_notes = p.health_notes.trim();
        }
        if (Object.keys(patch).length > 0) {
          coreMemory.updateUserProfile(targetUserId, patch);
        }
      }

      if (resolved.user) {
        coreMemory.recordAccountAudit({
          userId: targetUserId,
          category: "data_restore",
          summary: `Restored ${restoredMemories} validated memory facts (quarantined ${cleaned.quarantined.length} invalid records).`,
        });
      }
      auditManager.recordEvent("security_governance", "account_restore", {
        restored_memories: restoredMemories,
        quarantined_rejected: cleaned.quarantined.length,
      });
      await syncStoresToPersistence();
      res.json({
        status: "success",
        restored_memories: restoredMemories,
        quarantined_rejected: cleaned.quarantined.length,
        quarantined_details: cleaned.quarantined,
        message: "Archive restored with semantic validation.",
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/account/wipe-data", async (req: Request, res: Response) => {
    if (!isValidMutationOrigin(req)) {
      res.status(403).json({ status: "error", error: "Origin mismatch." });
      return;
    }
    const resolved = resolveActiveUserForRequest(req);
    if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    if (req.body?.confirm !== true) {
      res.status(400).json({
        status: "confirmation_required",
        message: "Explicit confirm=true is required to wipe all personal data.",
      });
      return;
    }
    if (resolved.user.has_pin) {
      const check = coreMemory.verifyUserPinDetailed(resolved.user.user_id, String(req.body?.pin || ""));
      if (!check.ok) {
        res.status(401).json({
          status: "error",
          code: check.locked ? "PIN_LOCKED_OUT" : "INVALID_PIN",
          message: check.locked
            ? `Too many failed PIN attempts. Retry in ${check.retry_after_seconds}s.`
            : "Valid PIN is required before wiping personal data.",
        });
        return;
      }
    }
    const wipeRes = coreMemory.wipeUserPersonalData(resolved.user.user_id);
    coreMemory.clearCoreMemories("primary");
    agent.getCognitiveBond().clearUserMemories(resolved.user.user_id);
    if (resolved.user.user_id !== "primary") {
      agent.getCognitiveBond().clearUserMemories("primary");
    }
    memoryStore.clearAll();
    taskStore.clearAll();
    reminderStore.clearAll();
    timerStore.clearAll();
    agent.clearHistory();
    await syncStoresToPersistence();
    res.json({
      status: "success",
      ...wipeRes,
      message: "All personal profile data, memories, tasks, reminders, timers, and chat history cleared.",
    });
  });

  app.get("/api/security/audit", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    const limit = Number(req.query.limit || 40);
    res.json({
      status: "success",
      events: coreMemory.listAccountAudit(resolved.user.user_id, limit),
    });
  });

  app.get("/api/design/scene", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    const uid = resolved.user.user_id;
    const sessionId = String(req.query.session_id || "default").slice(0, 80);
    const state = coreMemory.getSessionState(uid, sessionId);
    res.json({
      status: "success",
      user_id: uid,
      session_id: sessionId,
      design_scene_state: state.design_scene_state,
    });
  });

  app.post("/api/design/scene", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    if (!resolved.user || !isFullyAuthenticatedSession(resolved)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    const uid = resolved.user.user_id;
    const sessionId = String(req.body?.session_id || "default").slice(0, 80);
    const raw = req.body?.scene && typeof req.body.scene === "object" ? req.body.scene : req.body;
    const saved = coreMemory.saveDesignSceneState(uid, sessionId, {
      scene_id: String(raw?.scene_id || "default_scene").slice(0, 64),
      title: String(raw?.title || "3D Design").slice(0, 120),
      object_type: String(raw?.object_type || "custom").slice(0, 64),
      dimensions: raw?.dimensions && typeof raw.dimensions === "object" ? raw.dimensions : {},
      color: raw?.color ? String(raw.color).slice(0, 32) : undefined,
      primitives: Array.isArray(raw?.primitives) ? raw.primitives : [],
      code: typeof raw?.code === "string" ? raw.code : undefined,
      framework: raw?.framework ? String(raw.framework) : undefined,
      filename: raw?.filename ? String(raw.filename) : undefined,
    });
    res.json({ status: "success", design_scene_state: saved });
  });

  app.post("/api/account/auto-login", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Owner auto-login")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const result = await mongoPersistence.autoLoginOwner({
        browser_id: req.body?.browser_id ? String(req.body.browser_id) : undefined,
        label: req.body?.label ? String(req.body.label) : undefined,
        platform: req.body?.platform ? String(req.body.platform) : undefined,
      });
      hydrateStoresFromPersistence();
      broadcastSync("devices_update", { devices: mongoPersistence.listDevices() });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/account/pin", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "PIN configuration is disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      if (
        mongoPersistence.hasCustomPin() &&
        !mongoPersistence.verifyOwnerPin(req.body?.current_pin ? String(req.body.current_pin) : "") &&
        !requireOwnerAuth(req, res)
      ) {
        return;
      }
      const pin = String(req.body?.pin || "");
      const result = await mongoPersistence.setOwnerPin(pin);
      if (result.status === "error") {
        res.status(400).json(result);
        return;
      }
      const primary = coreMemory.getPrimaryUser();
      if (primary) {
        try {
          coreMemory.setUserPin(primary.user_id, pin);
        } catch {
          // ignore if pin format mismatch
        }
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/account/login", async (req: Request, res: Response) => {
    try {
      assertSafeMongoValue(req.body || {});
      const result = await mongoPersistence.loginWithPin({
        pin: req.body?.pin ? String(req.body.pin) : undefined,
        browser_id: req.body?.browser_id ? String(req.body.browser_id) : undefined,
        label: req.body?.label ? String(req.body.label) : undefined,
        platform: req.body?.platform ? String(req.body.platform) : undefined,
      });
      if (result.status === "error") {
        res.status(401).json(result);
        return;
      }
      hydrateStoresFromPersistence();
      broadcastSync("devices_update", { devices: mongoPersistence.listDevices() });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/account/sync", async (req: Request, res: Response) => {
    if (!requireOwnerAuth(req, res)) return;
    if (isPublicDemo()) {
      res.status(403).json({ error: "Sync is disabled in Public Demo mode." });
      return;
    }
    try {
      const result = await syncStoresToPersistence();
      res.json(result);
    } catch (err) {
      res.status(500).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/sync/snapshot", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({
        status: "success",
        persistence_mode: mongoPersistence.getPersistenceMode(),
        account: { registered: false, signed_in: false },
        memories: [],
        tasks: [],
        reminders: [],
        projects: [],
        chats: [],
        devices: [],
        apps: [],
        my_apps: [],
        hub_status: { connected: false },
        wearable_status: { connected: false },
        vitals: null,
        home: null,
        synced_at: new Date().toISOString(),
      });
      return;
    }
    const snap = mongoPersistence.getSyncedSnapshot();
    const hasSmartBridge = wsHub
      .getConnectedDevices()
      .some((d) => Array.isArray(d.capabilities) && d.capabilities.includes("smart_home"));
    res.json({
      status: "success",
      persistence_mode: mongoPersistence.getPersistenceMode(),
      account: mongoPersistence.getPublicStatus(),
      memories: memoryStore.listMemories(),
      tasks: [
        ...taskStore.listTasks("pending"),
        ...taskStore.listTasks("in_progress"),
      ],
      reminders: reminderStore.listReminders("pending"),
      projects:
        Array.isArray(snap.projects) && snap.projects.length > 0
          ? snap.projects
          : extractProjectsFromMemoryStore(),
      chats: mongoPersistence.getSyncedChats(),
      devices: mongoPersistence.listDevices(),
      apps: mongoPersistence.getConnectedApps(),
      my_apps: mongoPersistence.listMyApps(),
      hub_status: mongoPersistence.getHubStatus(),
      wearable_status: mongoPersistence.getWearableStatus(),
      vitals: mongoPersistence.getVitals(),
      home: mongoPersistence.getHomeSimulation(hasSmartBridge),
      synced_at: new Date().toISOString(),
    });
  });

  app.get("/api/sync/stream", (req: Request, res: Response) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();
    sseClients.add(res);
    res.write(
      `event: connected\ndata: ${JSON.stringify({
        status: "connected",
        account_id: "owner_primary",
        devices: mongoPersistence.listDevices().length,
        timestamp: new Date().toISOString(),
      })}\n\n`
    );
    const keepAlive = setInterval(() => {
      try {
        res.write(": keepalive\n\n");
      } catch {
        clearInterval(keepAlive);
        sseClients.delete(res);
      }
    }, 15000);
    keepAlive.unref?.();
    req.on("close", () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
  });

  app.get("/api/devices", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({
        status: "success",
        devices_collection: "devices",
        persistence_mode: mongoPersistence.getPersistenceMode(),
        devices: [],
        ws_connected_devices: [],
        ws_bridge_path: "/ws/bridge",
      });
      return;
    }
    const resolved = resolveActiveUserForRequest(req);
    const callerOwnerId =
      resolved.user?.user_id ||
      String(req.query.owner_id || req.headers["x-vision-owner-id"] || "").trim() ||
      undefined;
    const allDevices = mongoPersistence.listDevices();
    const scopedDevices = callerOwnerId
      ? allDevices.filter((d) =>
          resolved.user
            ? d.account_id === callerOwnerId
            : d.account_id === callerOwnerId || (!d.account_id && callerOwnerId === "owner_primary")
        )
      : allDevices;
    res.json({
      status: "success",
      devices_collection: "devices",
      persistence_mode: mongoPersistence.getPersistenceMode(),
      devices: scopedDevices,
      ws_connected_devices: wsHub.getConnectedDevices(callerOwnerId),
      ws_bridge_path: "/ws/bridge",
    });
  });

  app.post("/api/devices/register", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Device registration is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Device registration")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const deviceId = String(req.body?.device_id || "").trim();
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      if (!deviceId) {
        res.status(400).json({ status: "error", message: "device_id is required." });
        return;
      }
      if (persistenceReadyPromise) {
        await persistenceReadyPromise.catch(() => undefined);
      }
      const existingDev = mongoPersistence
        .listDevices()
        .find((d) => d.device_id === deviceId.toLowerCase().replace(/[^a-z0-9_-]+/g, "_").slice(0, 48));
      if (
        existingDev &&
        existingDev.account_id &&
        existingDev.account_id !== "owner_primary" &&
        existingDev.account_id !== ownerId
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Device ID is already registered to a different owner.",
        });
        return;
      }
      const devicePayload = {
        device_id: deviceId,
        owner_id: ownerId,
        platform: req.body?.platform ? String(req.body.platform) : undefined,
        label: req.body?.name
          ? String(req.body.name)
          : req.body?.label
            ? String(req.body.label)
            : undefined,
        capabilities: Array.isArray(req.body?.capabilities)
          ? req.body.capabilities.map(String)
          : undefined,
        online: req.body?.online !== undefined ? Boolean(req.body.online) : true,
        permission_granted:
          req.body?.permission_granted !== undefined
            ? Boolean(req.body.permission_granted)
            : true,
        battery_pct:
          req.body?.battery_pct !== undefined && req.body?.battery_pct !== null
            ? Number(req.body.battery_pct)
            : undefined,
        storage_free_gb:
          req.body?.storage_free_gb !== undefined && req.body?.storage_free_gb !== null
            ? Number(req.body.storage_free_gb)
            : undefined,
      };
      const primaryRes = await writePrimarySafe("device_registry", deviceId, {
        ...devicePayload,
        updated_at: new Date().toISOString(),
      });
      if (primaryRes && !primaryRes.ok) {
        res.status(primaryRes.status === "write_failed" ? 503 : 400).json({
          status: primaryRes.status,
          persisted: false,
          message: primaryRes.error || "Device registration write failed.",
          persistence: primaryRes,
        });
        return;
      }
      const device = await mongoPersistence.registerOrUpdateDevice(devicePayload);
      hardwareBridge.registerBoundDevice({
        deviceId: device.device_id,
        ownerId,
        platform: device.platform,
        label: device.label,
        capabilities: device.capabilities,
        online: device.online,
        ...(device.battery_pct !== null && device.battery_pct !== undefined
          ? { telemetry: { battery_pct: device.battery_pct } }
          : {}),
      });
      broadcastSync("devices_update", { device, devices: mongoPersistence.listDevices() });
      res.json({
        status: "success",
        device,
        owner_id: ownerId,
        devices: mongoPersistence.listDevices().filter((d) =>
          resolved.user
            ? d.account_id === ownerId
            : !d.account_id || d.account_id === "owner_primary" || d.account_id === ownerId
        ),
        ...(primaryRes ? { persistence: primaryRes } : {}),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.patch("/api/devices/:deviceId", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Device modification is disabled in Public Demo mode." });
      return;
    }
    if (isSignedOutWhenRegisteredExists(req)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const deviceId = String(req.params.deviceId || "").trim();
      const newName = String(req.body?.name ?? req.body?.label ?? "").trim();
      if (!deviceId || !newName) {
        res.status(400).json({ status: "error", message: "deviceId and new name/label are required." });
        return;
      }
      const out = await mongoPersistence.renameDevice(deviceId, ownerId, newName);
      if (!out.ok || !out.device) {
        res.status(out.statusCode || 400).json({ status: out.statusCode === 403 ? "forbidden" : "error", message: out.error });
        return;
      }
      wsHub.renameConnectedDevice(deviceId, newName, ownerId);
      hardwareBridge.registerBoundDevice({
        deviceId: out.device.device_id,
        ownerId,
        platform: out.device.platform,
        label: out.device.label,
        capabilities: out.device.capabilities,
        online: out.device.online,
      });
      await writePrimarySafe("device_registry", out.device.device_id, {
        ...out.device,
        owner_id: out.device.account_id || ownerId,
        updated_at: new Date().toISOString(),
      });
      broadcastSync("devices_update", { device: out.device, devices: mongoPersistence.listDevices() });
      res.json({
        status: "success",
        device: out.device,
        devices: mongoPersistence.listDevices().filter((d) =>
          resolved.user
            ? d.account_id === ownerId
            : !d.account_id || d.account_id === "owner_primary" || d.account_id === ownerId
        ),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.delete("/api/devices/:deviceId", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Device removal is disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Device removal")) return;
    if (isSignedOutWhenRegisteredExists(req)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    try {
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.query.owner_id || req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const deviceId = String(req.params.deviceId || "").trim();
      if (!deviceId) {
        res.status(400).json({ status: "error", message: "deviceId is required." });
        return;
      }
      const out = await mongoPersistence.removeDevice(deviceId, ownerId);
      if (!out.ok || !out.removed) {
        res.status(out.statusCode || 400).json({ status: out.statusCode === 403 ? "forbidden" : "error", message: out.error });
        return;
      }
      wsHub.removeConnectedDevice(deviceId, ownerId);
      hardwareBridge.markBoundDeviceOffline(out.removed.device_id);
      if (primaryAdapter) {
        await persistentCoordinator.delete("device_registry", out.removed.device_id).catch(() => undefined);
      }
      broadcastSync("devices_update", { removed_device_id: out.removed.device_id, devices: mongoPersistence.listDevices() });
      res.json({
        status: "success",
        removed: out.removed,
        devices: mongoPersistence.listDevices().filter((d) =>
          resolved.user
            ? d.account_id === ownerId
            : !d.account_id || d.account_id === "owner_primary" || d.account_id === ownerId
        ),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/devices/local/control", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Device controls are disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Device controls")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          executed: false,
          verified_readback: false,
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const deviceId = String(req.body?.device_id || req.body?.name || "").trim();
      const action = String(req.body?.action || "").trim().toLowerCase();
      const allowedActions = new Set([
        "flashlight_on",
        "flashlight_off",
        "set_volume",
        "set_brightness",
        "vibrate",
        "read_state",
      ]);
      if (!allowedActions.has(action)) {
        res.status(400).json({
          status: "error",
          executed: false,
          message: "Unsupported local device control action.",
        });
        return;
      }
      const target = deviceId
        ? wsHub.findTargetDevice(deviceId, ownerId)
        : wsHub.getConnectedDevices(ownerId).find((d) => d.device_role === "local_device") || null;
      if (!target) {
        const crossOwnerMatch = deviceId
          ? wsHub.getConnectedDevices().find(
              (d) =>
                (d.device_id.toLowerCase() === deviceId.toLowerCase() ||
                  (d.name || "").toLowerCase() === deviceId.toLowerCase()) &&
                d.owner_id &&
                d.owner_id !== ownerId
            )
          : null;
        if (crossOwnerMatch) {
          res.status(403).json({
            status: "forbidden",
            executed: false,
            verified_readback: false,
            message: "Access denied: device belongs to a different owner.",
          });
          return;
        }
        res.status(503).json({
          status: "bridge_not_connected",
          executed: false,
          verified_readback: false,
          message: "Local hardware bridge is not connected. No action was executed.",
        });
        return;
      }
      const execRes = await wsHub.sendCommand({
        device_id: target.device_id,
        owner_id: ownerId,
        action,
        ...(req.body?.value !== undefined ? { value: Number(req.body.value) } : {}),
        timeoutMs: Math.max(200, Math.min(Number(req.body?.timeout_ms) || 4000, 15_000)),
      });
      if (!execRes || !execRes.ok) {
        res.status(execRes?.dispatch_mode === "permission_denied" ? 403 : 502).json({
          status: execRes?.dispatch_mode === "permission_denied" ? "forbidden" : "failed",
          executed: false,
          verified_readback: false,
          message: execRes?.message || "Local device bridge did not acknowledge the command.",
        });
        return;
      }
      const readRes = await wsHub.sendCommand({
        device_id: target.device_id,
        owner_id: ownerId,
        action: "read_state",
        timeoutMs: Math.max(200, Math.min(Number(req.body?.timeout_ms) || 4000, 15_000)),
      });
      if (!readRes || !readRes.ok || !readRes.data) {
        res.status(502).json({
          status: "failed",
          executed: true,
          verified_readback: false,
          message: "Local command dispatched, but reading back device state failed.",
        });
        return;
      }
      res.json({
        status: "executed",
        executed: true,
        verified_readback: true,
        device_id: target.device_id,
        action,
        state: readRes.data.state && typeof readRes.data.state === "object" ? readRes.data.state : readRes.data,
        message: execRes.message,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/persistence/status", (_req: Request, res: Response) => {
    const dbDiag = coreMemory.getPersistenceDiagnostics();
    const onRender = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_HOSTNAME);
    const mongoStatus = mongoPersistence.getMongoSetupStatus();
    res.json({
      status: "success",
      ...persistentCoordinator.getHealthSnapshot(dbDiag, onRender),
      mongodb_status: mongoStatus,
    });
  });

  app.get("/api/persistence/export", (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Persistence export")) return;
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Disabled in Public Demo mode." });
      return;
    }
    const suiteSnap = assistantSuite.exportSnapshot();
    const memories = memoryStore.exportState();
    const tasks = taskStore.exportState();
    const reminders = reminderStore.exportState();
    const timers = timerStore.listTimers();
    res.json({
      status: "success",
      version: 1,
      exported_at: new Date().toISOString(),
      mongodb_status: mongoPersistence.getMongoSetupStatus(),
      suite: suiteSnap,
      stores: { memories, tasks, reminders, timers },
      counts: {
        notes: (suiteSnap.tables.notes || []).length,
        routines: (suiteSnap.tables.routines || []).length,
        calendar_events: (suiteSnap.tables.calendar_events || []).length,
        alarms: (suiteSnap.tables.alarms || []).length,
        voice_shortcuts: (suiteSnap.tables.voice_shortcuts || []).length,
        memories: memories.length,
        tasks: tasks.length,
        reminders: reminders.length,
        timers: timers.length,
      },
    });
  });

  app.post("/api/persistence/import", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Persistence import")) return;
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Disabled in Public Demo mode." });
      return;
    }
    try {
      const body = req.body || {};
      const suiteSnap = body.suite;
      const replace = Boolean(body.replace);
      if (!suiteSnap || typeof suiteSnap !== "object" || !suiteSnap.tables) {
        res.status(400).json({ status: "error", message: "Request body must include a valid 'suite' snapshot object." });
        return;
      }
      const suiteRes = assistantSuite.importSnapshot(suiteSnap, { replace });
      await syncStoresToPersistence().catch(() => undefined);
      res.json({
        status: "success",
        restored: suiteRes,
        mongodb_status: mongoPersistence.getMongoSetupStatus(),
      });
    } catch (err) {
      res.status(400).json({
        status: "error",
        message: err instanceof Error ? err.message : "Failed to import backup snapshot.",
      });
    }
  });

  app.post("/api/persistence/reconcile", async (_req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Disabled in Public Demo mode." });
      return;
    }
    const reconcile = await persistentCoordinator.reconcileOutbox(true);
    const suiteFlush = await mongoPersistence.flushSuiteQueue().catch(() => ({ flushed: 0, remaining: 0, connected: false }));
    if (reconcile.connected) {
      applyPrimaryRecordsToStores();
    }
    if (suiteFlush.connected) {
      await assistantSuite.syncAllToMongo().catch(() => undefined);
    }
    const dbDiag = coreMemory.getPersistenceDiagnostics();
    const onRender = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_HOSTNAME);
    res.json({
      status: reconcile.remaining === 0 && reconcile.connected && suiteFlush.remaining === 0 ? "synced" : "degraded",
      reconcile,
      suite_flush: suiteFlush,
      mongodb_status: mongoPersistence.getMongoSetupStatus(),
      health: persistentCoordinator.getHealthSnapshot(dbDiag, onRender),
    });
  });

  app.post("/api/devices/command", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Device commands")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const resolvedAuth = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolvedAuth.user &&
        isFullyAuthenticatedSession(resolvedAuth) &&
        requestedOwnerId &&
        requestedOwnerId !== resolvedAuth.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          executed: false,
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const callerOwnerId =
        (resolvedAuth.user && isFullyAuthenticatedSession(resolvedAuth) ? resolvedAuth.user.user_id : "") ||
        requestedOwnerId ||
        resolvedAuth.user?.user_id ||
        "owner_primary";
      const device = String(req.body?.device || req.body?.target_device || req.body?.name || req.body?.device_id || "pc").trim();
      const action = String(req.body?.action || req.body?.command || "show").trim();
      const payload = req.body?.payload_text ?? req.body?.message;
      const confirmationText =
        req.body?.confirmation_text ?? req.body?.confirmationPhrase ?? req.body?.confirm_phrase;
      const targetNorm = device.toLowerCase();
      const allLiveWs = wsHub.getConnectedDevices();
      const crossOwnerWs = allLiveWs.find(
        (d) =>
          (d.device_id.toLowerCase() === targetNorm || (d.name || "").toLowerCase() === targetNorm) &&
          d.owner_id &&
          d.owner_id !== callerOwnerId
      );
      if (crossOwnerWs) {
        res.status(403).json({
          status: "forbidden",
          executed: false,
          message: "Access denied: target device belongs to a different owner.",
        });
        return;
      }
      const persistedTarget = mongoPersistence
        .listDevices()
        .find((d) => d.device_id.toLowerCase() === targetNorm || d.label.toLowerCase() === targetNorm);
      if (
        persistedTarget &&
        persistedTarget.account_id &&
        persistedTarget.account_id !== "owner_primary" &&
        persistedTarget.account_id !== callerOwnerId
      ) {
        res.status(403).json({
          status: "forbidden",
          executed: false,
          message: "Access denied: target device belongs to a different owner.",
        });
        return;
      }
      const actionKind = resolveHardwareActionKind(action);
      if (actionKind !== "custom") {
        const phraseCheck = verifySpecificConfirmationPhrase(
          action,
          String(confirmationText ?? ""),
          device
        );
        if (!phraseCheck.approved) {
          res.status(400).json({
            status: "confirmation_required",
            approved: false,
            requiredPhrase: phraseCheck.requiredPhrase,
            message: phraseCheck.reason,
          });
          return;
        }
      }
      const ackTimeoutMs = Math.max(50, Math.min(Number(req.body?.ack_timeout_ms) || 3000, 15_000));
      const isolated = await engineHealthTracker.runIsolated(
        "home",
        () =>
          dispatchWithHonestAckTimeout(
            device,
            async () => {
              const requestedFace =
                String(req.body?.agent || req.body?.face || req.body?.specialist || "wizey")
                  .toLowerCase()
                  .trim() || "wizey";
              const rawResult = (await executeToolGuarded(
                toolRegistry,
                requestedFace,
                "send_device_command",
                {
                  target_device: device,
                  command: action,
                  owner_id: callerOwnerId,
                  payload_text: payload ? String(payload) : undefined,
                  confirmed: actionKind !== "custom" ? true : Boolean(req.body?.confirmed),
                },
                {
                  allowedTools: new Set(["send_device_command"]),
                  confirmationText: confirmationText !== undefined ? String(confirmationText) : undefined,
                  requestPreview: `/api/devices/command:${device}:${action}`,
                }
              )) as Record<string, unknown>;
              const statusStr = String(rawResult?.status || "");
              if (statusStr === "unknown" || statusStr === "pending_ack") {
                return null;
              }
              return {
                ok:
                  !rawResult?.blocked &&
                  statusStr !== "error" &&
                  statusStr !== "blocked" &&
                  statusStr !== "failed",
                data: rawResult,
                message: typeof rawResult?.message === "string" ? rawResult.message : undefined,
              };
            },
            ackTimeoutMs
          ),
        {
          status: "unknown" as const,
          acknowledged: false,
          message: `Home engine degraded while dispatching to ${device}; command status is unknown.`,
        }
      );
      if (isolated.value.data && typeof isolated.value.data === "object") {
        res.json({
          ...(isolated.value.data as Record<string, unknown>),
          ack_status: isolated.value.status,
          acknowledged: isolated.value.acknowledged,
        });
        return;
      }
      res.json({
        status: isolated.value.status,
        acknowledged: isolated.value.acknowledged,
        message: isolated.value.message,
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/apps/status", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      apps: mongoPersistence.getConnectedApps(),
    });
  });

  app.post("/api/apps/connect", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Connected app updates are disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Connecting apps")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const result = await mongoPersistence.connectApp({
        app_id: String(req.body?.app_id || ""),
        account_label: req.body?.account_label ? String(req.body.account_label) : undefined,
        token: req.body?.token ? String(req.body.token) : undefined,
        scopes: Array.isArray(req.body?.scopes) ? req.body.scopes.map(String) : undefined,
      });
      if (result.status === "error") {
        res.status(400).json(result);
        return;
      }
      broadcastSync("apps_update", { apps: result.apps });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/apps/disconnect", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Connected app updates are disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const result = await mongoPersistence.disconnectApp(String(req.body?.app_id || ""));
      if (result.status === "error") {
        res.status(400).json(result);
        return;
      }
      broadcastSync("apps_update", { apps: result.apps });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  // ---- V7 MyApps (User-Owned Apps Only — No Siri/Gemini/Alexa; remove = access gone) ----
  app.get("/api/myapps", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      my_apps: mongoPersistence.listMyApps(),
    });
  });

  app.post("/api/myapps/add", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "MyApps updates are disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Managing custom apps")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const result = await mongoPersistence.addMyApp({
        name: String(req.body?.name || req.body?.label || ""),
        category: req.body?.category ? String(req.body.category) : undefined,
        endpoint: req.body?.endpoint ? String(req.body.endpoint) : req.body?.url ? String(req.body.url) : undefined,
      });
      if (result.status === "error" || result.status === "blocked") {
        res.status(400).json(result);
        return;
      }
      broadcastSync("apps_update", { my_apps: result.my_apps });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.delete("/api/myapps/:id", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "MyApps updates are disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Managing custom apps")) return;
    try {
      const target = String(req.params.id || req.query.id || "").trim();
      const result = await mongoPersistence.removeMyApp(target);
      broadcastSync("apps_update", { my_apps: result.my_apps });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/myapps/permissions/confirm", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", error: "App confirmations are disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "App permission confirmations")) return;
    const confirmationId = String(req.body?.confirmation_id || "").trim();
    if (!confirmationId) {
      res.status(400).json({ status: "error", error: "confirmation_id is required." });
      return;
    }
    const approved = Boolean(req.body?.approved);
    const out = hardwareBridge.resolveMyAppConfirmation(confirmationId, approved);
    if (!out.found) {
      res.status(404).json({ status: "error", message: out.message });
      return;
    }
    broadcastSync("apps_update", { pending_confirmations: hardwareBridge.getPendingConfirmations() });
    res.json({
      status: "success",
      message: out.message,
      record: out.record,
    });
  });

  // ---- V7 Local Hub (Pi/Mini-PC WiFi/Zigbee/Matter) & Wearable (Earbuds + Watch) ----
  app.get("/api/hub/status", (_req: Request, res: Response) => {
    const bridge = wsHub.getBridgeDiagnostics();
    const pendingConfirmations = hardwareBridge.getPendingConfirmations();
    res.json({
      status: "success",
      hub: mongoPersistence.getHubStatus(),
      bridge,
      pending_confirmations: pendingConfirmations,
      devices: bridge.devices,
    });
  });

  app.post("/api/hub/status", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Hub status updates are disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const hub = await mongoPersistence.setHubStatus({
        linked: Boolean(req.body?.linked ?? req.body?.connected),
        platform: req.body?.platform ? String(req.body.platform) : undefined,
        host: req.body?.host ? String(req.body.host) : undefined,
      });
      res.json({ status: "success", hub });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/wearable/status", (_req: Request, res: Response) => {
    engineHealthTracker.recordSuccess("wearable", 0);
    res.json({ status: "success", wearable: mongoPersistence.getWearableStatus() });
  });

  app.post("/api/wearable/status", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Wearable status updates are disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const wearable = await mongoPersistence.setWearableStatus({
        connected: Boolean(req.body?.connected),
        mode: req.body?.mode ? (String(req.body.mode) as "bluetooth" | "lte_wifi_standalone" | "disconnected") : undefined,
        devices: Array.isArray(req.body?.devices) ? req.body.devices.map(String) : undefined,
      });
      engineHealthTracker.recordSuccess("wearable", 0);
      res.json({ status: "success", wearable });
    } catch (err) {
      engineHealthTracker.recordFailure("wearable", err, 0);
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  // ---- Subsystem Bridge: CoreBrainMemory + Local Hub Telemetry + Wearable Biometrics + K.E.V.I.N. MyApps Gate ----
  hardwareBridge.mountRoutes(app);

  // ---- V7 Voice & Accent Corrections ----
  app.get("/api/voice/corrections", (_req: Request, res: Response) => {
    engineHealthTracker.recordSuccess("voice", 0);
    const corrections = memoryStore
      .listMemories()
      .filter((m) => m.key.startsWith("voice_correction_") || m.category === "voice");
    res.json({ status: "success", corrections });
  });

  app.post("/api/voice/correction", (_req: Request, res: Response) => {
    res.status(422).json({
      status: "rejected",
      stored: false,
      message: "Voice corrections are rejected by the memory gate and are not saved to any store.",
    });
  });

  app.get("/api/home/devices", (req: Request, res: Response) => {
    if (isSignedOutWhenRegisteredExists(req)) {
      res.json({
        status: "success",
        owner_id: "",
        hub_connected: false,
        devices: [],
      });
      return;
    }
    const resolved = resolveActiveUserForRequest(req);
    const requestedOwnerId = String(req.query.owner_id || req.headers["x-vision-owner-id"] || "").trim();
    if (
      resolved.user &&
      isFullyAuthenticatedSession(resolved) &&
      requestedOwnerId &&
      requestedOwnerId !== resolved.user.user_id
    ) {
      res.status(403).json({
        status: "forbidden",
        message: "Access denied: owner identifier does not match active session.",
      });
      return;
    }
    const ownerId =
      (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
      requestedOwnerId ||
      resolved.user?.user_id ||
      "owner_primary";
    res.json({
      status: "success",
      owner_id: ownerId,
      hub_connected: Boolean(wsHub.findHomeHubForOwner(ownerId)),
      devices: homeHub.listDevices(ownerId),
    });
  });

  app.post("/api/home/devices/register", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Home device registration is disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const reg = homeHub.registerDevice({
        owner_id: ownerId,
        hub_device_id: req.body?.hub_device_id ? String(req.body.hub_device_id) : undefined,
        device_id: req.body?.device_id ? String(req.body.device_id) : undefined,
        name: String(req.body?.name || ""),
        type: String(req.body?.type || ""),
        room: String(req.body?.room || ""),
        state:
          req.body?.state && typeof req.body.state === "object" && !Array.isArray(req.body.state)
            ? (req.body.state as Record<string, unknown>)
            : undefined,
        online: req.body?.online !== undefined ? Boolean(req.body.online) : true,
      });
      if (!reg.ok) {
        res.status(reg.statusCode || 400).json({ status: "error", message: reg.error });
        return;
      }
      res.json({
        status: "success",
        device: reg.device,
        devices: homeHub.listDevices(ownerId),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.patch("/api/home/devices/:deviceId", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Home device modification is disabled in Public Demo mode." });
      return;
    }
    if (isSignedOutWhenRegisteredExists(req)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const deviceId = String(req.params.deviceId || "").trim();
      const out = homeHub.updateDevice({
        owner_id: ownerId,
        device_id: deviceId,
        ...(req.body?.name !== undefined ? { name: String(req.body.name) } : {}),
        ...(req.body?.room !== undefined ? { room: String(req.body.room) } : {}),
        ...(req.body?.type !== undefined ? { type: String(req.body.type) } : {}),
      });
      if (!out.ok) {
        res.status(out.statusCode || 400).json({ status: out.statusCode === 403 ? "forbidden" : "error", message: out.error });
        return;
      }
      res.json({
        status: "success",
        device: out.device,
        devices: homeHub.listDevices(ownerId),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.delete("/api/home/devices/:deviceId", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Home device removal is disabled in Public Demo mode." });
      return;
    }
    if (isSignedOutWhenRegisteredExists(req)) {
      res.status(401).json({ status: "error", message: "Authenticate your linked device first." });
      return;
    }
    try {
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.query.owner_id || req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const deviceId = String(req.params.deviceId || "").trim();
      const out = homeHub.removeDevice({ owner_id: ownerId, device_id: deviceId });
      if (!out.ok) {
        res.status(out.statusCode || 400).json({ status: out.statusCode === 403 ? "forbidden" : "error", message: out.error });
        return;
      }
      res.json({
        status: "success",
        removed: out.removed,
        devices: homeHub.listDevices(ownerId),
      });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/home/hub/command", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ status: "error", message: "Home hub controls are disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const resolved = resolveActiveUserForRequest(req);
      const requestedOwnerId = String(req.body?.owner_id || req.headers["x-vision-owner-id"] || "").trim();
      if (
        resolved.user &&
        isFullyAuthenticatedSession(resolved) &&
        requestedOwnerId &&
        requestedOwnerId !== resolved.user.user_id
      ) {
        res.status(403).json({
          status: "forbidden",
          executed: false,
          verified_readback: false,
          message: "Access denied: owner identifier does not match active session.",
        });
        return;
      }
      const ownerId =
        (resolved.user && isFullyAuthenticatedSession(resolved) ? resolved.user.user_id : "") ||
        requestedOwnerId ||
        resolved.user?.user_id ||
        "owner_primary";
      const sessionId = String(req.body?.session_id || req.headers["x-vision-session-id"] || "default").trim();
      const outcome = await homeHub.executeCommand({
        owner_id: ownerId,
        session_id: sessionId,
        device_id: req.body?.device_id ? String(req.body.device_id) : undefined,
        name: req.body?.name ? String(req.body.name) : undefined,
        room: req.body?.room ? String(req.body.room) : undefined,
        action: String(req.body?.action || "status"),
        params:
          req.body?.params && typeof req.body.params === "object" && !Array.isArray(req.body.params)
            ? (req.body.params as Record<string, unknown>)
            : undefined,
        confirmed: Boolean(req.body?.confirmed),
        confirmation_id: req.body?.confirmation_id ? String(req.body.confirmation_id) : undefined,
        timeoutMs: req.body?.timeout_ms ? Number(req.body.timeout_ms) : undefined,
      });
      const httpCode =
        outcome.status === "executed" || outcome.status === "read_only"
          ? 200
          : outcome.status === "confirmation_required"
            ? 202
            : outcome.status === "forbidden"
              ? 403
              : outcome.status === "not_found"
                ? 404
                : outcome.status === "ambiguous"
                  ? 409
                  : outcome.status === "offline" || outcome.status === "bridge_not_connected"
                    ? 503
                    : 502;
      res.status(httpCode).json(outcome);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/home/state", (_req: Request, res: Response) => {
    engineHealthTracker.recordSuccess("home", 0);
    const hasSmartBridge = wsHub
      .getConnectedDevices()
      .some((d) => Array.isArray(d.capabilities) && d.capabilities.includes("smart_home"));
    res.json({
      status: "success",
      ...mongoPersistence.getHomeSimulation(hasSmartBridge),
    });
  });

  app.post("/api/home/control", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Home control mutations are disabled in Public Demo mode." });
      return;
    }
    if (rejectIfGuestSession(req, res, "Smart-home controls")) return;
    try {
      assertSafeMongoValue(req.body || {});
      const hasSmartBridge = wsHub
        .getConnectedDevices()
        .some((d) => Array.isArray(d.capabilities) && d.capabilities.includes("smart_home"));
      const result = await mongoPersistence.controlHomeSlot({
        target: String(req.body?.target || "light") as
          | "door"
          | "light"
          | "ac"
          | "garage"
          | "camera"
          | "welcome_home"
          | "inverter",
        action: String(req.body?.action || "toggle"),
        confirmed: Boolean(req.body?.confirmed),
        pin: req.body?.pin ? String(req.body.pin) : undefined,
        has_live_bridge: hasSmartBridge,
        wifi_ssid: req.body?.wifi_ssid ? String(req.body.wifi_ssid) : undefined,
        distance_m:
          req.body?.distance_m !== undefined ? Number(req.body.distance_m) : undefined,
      });
      if (result.status === "error") {
        res.status(result.code === "INVALID_PIN" ? 401 : 400).json(result);
        return;
      }
      broadcastSync("home_update", { home: result.home || mongoPersistence.getHomeSimulation(hasSmartBridge) });
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/vitals", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      vitals: mongoPersistence.getVitals(),
    });
  });

  app.post("/api/vitals", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.status(403).json({ error: "Vitals updates are disabled in Public Demo mode." });
      return;
    }
    try {
      assertSafeMongoValue(req.body || {});
      const vitals = await mongoPersistence.updateVitals({
        heart_rate_bpm:
          typeof req.body?.heart_rate_bpm === "number" ? req.body.heart_rate_bpm : undefined,
        spo2_pct: typeof req.body?.spo2_pct === "number" ? req.body.spo2_pct : undefined,
        steps: typeof req.body?.steps === "number" ? req.body.steps : undefined,
        sleep_hours:
          typeof req.body?.sleep_hours === "number" ? req.body.sleep_hours : undefined,
        temp_c: typeof req.body?.temp_c === "number" ? req.body.temp_c : undefined,
        emergency_contact:
          typeof req.body?.emergency_contact === "string"
            ? req.body.emergency_contact
            : undefined,
        emergency_phone:
          typeof req.body?.emergency_phone === "string" ? req.body.emergency_phone : undefined,
      });
      broadcastSync("vitals_update", { vitals });
      res.json({ status: "success", vitals });
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/permissions", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      ...mongoPersistence.getPermissions(),
    });
  });

  app.post("/api/permissions/grant", async (req: Request, res: Response) => {
    if (!requireOwnerAuth(req, res)) return;
    if (isPublicDemo()) {
      res.status(403).json({ error: "Permission updates are disabled in Public Demo mode." });
      return;
    }
    try {
      const incoming = (req.body?.permissions || req.body || {}) as Partial<
        Record<PermissionScope, boolean>
      >;
      const result = await mongoPersistence.setPermissions(incoming);
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/permissions/family-optin", async (req: Request, res: Response) => {
    if (!requireOwnerAuth(req, res)) return;
    if (isPublicDemo()) {
      res.status(403).json({ error: "Opt-in updates are disabled in Public Demo mode." });
      return;
    }
    try {
      const result = await mongoPersistence.setFamilyMemberOptIn({
        member_id: String(req.body?.member_id || ""),
        label: req.body?.label ? String(req.body.label) : undefined,
        phrase: req.body?.phrase ? String(req.body.phrase) : "",
        opted_in: req.body?.opted_in !== false,
      });
      if (result.status === "error") {
        res.status(400).json(result);
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(400).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.post("/api/permissions/revoke-all", async (req: Request, res: Response) => {
    if (!requireOwnerAuth(req, res)) return;
    if (isPublicDemo()) {
      res.status(403).json({ error: "Permission revocation is disabled in Public Demo mode." });
      return;
    }
    try {
      const heimdall = mindscape.listHeimdallOptInDevices() as {
        devices?: Array<{ device_id: string }>;
      };
      for (const dev of heimdall.devices || []) {
        mindscape.setHeimdallDeviceOptIn({ device_id: dev.device_id, opted_in: false });
      }
      const result = await mongoPersistence.revokeAllPermissions();
      res.json(result);
    } catch (err) {
      res.status(500).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/skills", (_req: Request, res: Response) => {
    res.json({ skills: skillRegistry.listSkills() });
  });

  app.get("/api/context", (req: Request, res: Response) => {
    const q = String(req.query.query || "project");
    res.json(contextManager.getProjectContext(q));
  });

  app.get("/api/cultural/favorites", (_req: Request, res: Response) => {
    res.json(handleCulturalFavoritesGet(memoryStore));
  });

  app.post("/api/cultural/recommend", async (req: Request, res: Response) => {
    res.json(await handleCulturalRecommend(req.body || {}));
  });

  app.post("/api/cultural/trending", async (req: Request, res: Response) => {
    res.json(await handleCulturalTrending(req.body || {}));
  });

  app.post("/api/cultural/geographic", async (req: Request, res: Response) => {
    res.json(await handleCulturalGeographic(req.body || {}));
  });

  app.post("/api/cultural/compare", async (req: Request, res: Response) => {
    res.json(await handleCulturalCompare(req.body || {}));
  });

  app.post("/api/cultural/favorites", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    res.json(handleCulturalFavoritesPost(req.body || {}, memoryStore));
  });

  app.delete("/api/cultural/favorites", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({
        success: false,
        error: "State modification is disabled in Public Demo mode.",
      });
      return;
    }
    const entityId = String(req.query.entity_id || "");
    res.json(handleCulturalFavoritesDelete(entityId, memoryStore));
  });

  app.post("/api/chat", async (req: Request, res: Response) => {
    const msg = String(req.body?.message || "");
    const persona = String(req.body?.persona || "default");
    const explicitAgent = req.body?.agent ? String(req.body.agent) : undefined;
    const activeFace = req.body?.face ? String(req.body.face) : undefined;
    const protocol = req.body?.protocol ? String(req.body.protocol) : undefined;
    const activeImageId = req.body?.active_image_id
      ? String(req.body.active_image_id)
      : undefined;
    const voiceMode = Boolean(req.body?.voice_mode);
    const whiteVisionMode = Boolean(req.body?.white_vision_mode);
    const lowPowerMode = Boolean(req.body?.low_power_mode);
    const rawImage = req.body?.image_data ? String(req.body.image_data) : "";
    const deviceTelemetry =
      req.body?.device_telemetry && typeof req.body.device_telemetry === "object"
        ? (req.body.device_telemetry as Record<string, unknown>)
        : undefined;

    if (deviceTelemetry) {
      mindscape.updateDeviceTelemetry(deviceTelemetry);
      const tDevId =
        typeof deviceTelemetry.device_id === "string" ? deviceTelemetry.device_id.trim() : "";
      if (tDevId) {
        hardwareBridge.updateBoundDeviceTelemetry(tDevId, deviceTelemetry);
      }
    }

    const images: ImageAttachment[] = [];
    if (rawImage) {
      const parsed = parseDataUrlImage(rawImage);
      if (parsed) {
        images.push({
          ...parsed,
          label: String(req.body?.image_label || "hud_capture"),
        });
      }
    }

    const attachedFiles = Array.isArray(req.body?.attached_files)
      ? (req.body.attached_files as Array<{ name?: string; content?: string; mime_type?: string }>)
      : [];
    const docSnippets: string[] = [];
    for (const af of attachedFiles.slice(0, 4)) {
      const fname = String(af?.name || "attached_file.txt").trim();
      let docText = typeof af?.content === "string" ? af.content.trim() : "";
      if (!docText && fname) {
        const readRes = fileManager.readFile(fname, 80);
        if (readRes.status === "success" && typeof readRes.content === "string") {
          docText = readRes.content;
        }
      }
      if (docText) {
        docSnippets.push(`[Attached File: ${fname}]\n${docText.slice(0, 2400)}`);
      }
    }
    const rawCombinedMsg =
      docSnippets.length > 0
        ? `${msg || "Summarize and analyze the attached document(s)."}\n\n${docSnippets.join("\n\n")}`
        : msg;
    const isLikelyNumberedBatch = /(?:^|\n)\s*\d+[.):]\s+\S+[\s\S]*\n\s*\d+[.):]\s+\S+/.test(rawCombinedMsg);
    const maxInputLen = isLikelyNumberedBatch ? 24000 : 12000;
    // Trim oversized payloads cleanly so cloud/context providers never fail with 413
    const combinedMsg =
      rawCombinedMsg.length > maxInputLen
        ? `${rawCombinedMsg.slice(0, maxInputLen - 120)}\n...[trimmed oversized content to stay within safe token limits]`
        : rawCombinedMsg;

    if (!combinedMsg.trim() && images.length === 0) {
      res.json({ response: "Please provide a message.", tool_activity: [] });
      return;
    }

    const earpodsMode = Boolean(req.body?.earpods_mode);
    const projectionStyle =
      typeof req.body?.projection_style === "string"
        ? req.body.projection_style
        : typeof req.body?.projectionStyle === "string"
          ? req.body.projectionStyle
          : undefined;
    const connectedDevicesCount = wsHub.getConnectedDevices().length;
    const hubStatus = mongoPersistence.getHubStatus();
    const wearableStatus = mongoPersistence.getWearableStatus();
    const hasConnectedDevice =
      typeof req.body?.active_device_session === "boolean"
        ? req.body.active_device_session
        : wsHub.hasAnyConnectedDevice() || mongoPersistence.listDevices().some((d) => d.online);

    const requestHostHeader = String(req.get("host") || req.hostname || "").trim();
    const resolvedChatAccount = resolveActiveUserForRequest(req);
    const requestedGuest = Boolean(req.body?.guest_mode);
    if (requestedGuest && resolvedChatAccount.device) {
      res.status(403).json({
        status: "error",
        code: "GUEST_DISABLED_ON_LINKED_DEVICE",
        message: `Guest Mode is disabled on this device because it is linked to '${resolvedChatAccount.user?.username || "an account"}'. Enter your PIN to unlock.`,
      });
      return;
    }
    const isGuestChat = !isPublicDemo()
      ? (requestedGuest && !resolvedChatAccount.device) ||
        (hasRegisteredLockedOwner() &&
          !isFullyAuthenticatedSession(resolvedChatAccount) &&
          !hasOperatorBearerOrHeader(req))
      : false;
    if (isGuestChat && !guestRateLimiter.isAllowed(getClientIp(req))) {
      res.status(429).json({
        status: "error",
        code: "GUEST_RATE_LIMITED",
        message: `Guest chat limit reached (${GUEST_MAX_MESSAGES_PER_MIN} messages/minute). Create a free permanent fleet to continue without limits.`,
      });
      return;
    }
    if (isGuestChat && combinedMsg.length > GUEST_MAX_MESSAGE_CHARS) {
      res.status(400).json({
        status: "error",
        code: "GUEST_MESSAGE_TOO_LONG",
        message: `Guest messages are limited to ${GUEST_MAX_MESSAGE_CHARS} characters. Sign in or create an account for longer prompts.`,
      });
      return;
    }
    const activeChatUserId =
      !isGuestChat && isFullyAuthenticatedSession(resolvedChatAccount)
        ? resolvedChatAccount.user!.user_id
        : "";
    const rawGuestSessionId = String(req.body?.session_id || req.body?.device_id || "")
      .trim()
      .slice(0, 80);
    const coreSessionId = isGuestChat
      ? rawGuestSessionId
        ? `guest_${crypto.createHash("sha256").update(rawGuestSessionId).digest("hex").slice(0, 16)}`
        : `guest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
      : String(req.body?.session_id || req.body?.device_id || "default").slice(0, 80);

    const rawClientAppState =
      req.body?.app_state && typeof req.body.app_state === "object"
        ? (req.body.app_state as AppStatePromptContext)
        : undefined;
    const clientAppState: AppStatePromptContext = {
      ...(rawClientAppState || {}),
      timezone: rawClientAppState?.timezone || "Africa/Lagos",
      locale: rawClientAppState?.locale || "en-NG",
    };
    const isOfflineClient = Boolean(req.body?.offline ?? clientAppState?.offline);

    // Local Assistant Suite fast-path (18 self-hosted features; never intercepts core gates/profile/hardware)
    if (images.length === 0 && combinedMsg) {
      const suiteOwner = activeChatUserId || "primary";
      const clientLocation =
        req.body?.location &&
        typeof req.body.location.lat === "number" &&
        typeof req.body.location.lon === "number"
          ? { lat: Number(req.body.location.lat), lon: Number(req.body.location.lon) }
          : null;
      const savedCityMem =
        !isGuestChat
          ? memoryStore.getMemory("home_city")?.value ||
            memoryStore.getMemory("city")?.value ||
            null
          : null;
      const suiteHit = await routeSuiteChatCommand({
        message: combinedMsg,
        ownerId: suiteOwner,
        isGuest: isGuestChat,
        suite: assistantSuite,
        fileManager,
        timerStore,
        location: clientLocation,
        savedCity: savedCityMem,
        timezone: clientAppState.timezone || "Africa/Lagos",
      });
      if (suiteHit.handled && suiteHit.response) {
        if (!isGuestChat && !isPublicDemo()) {
          assistantSuite.appendHandoffMessage({
            owner_id: suiteOwner,
            role: "user",
            content: combinedMsg,
            device_id: req.body?.device_id ? String(req.body.device_id) : null,
          });
          assistantSuite.appendHandoffMessage({
            owner_id: suiteOwner,
            role: "assistant",
            content: suiteHit.response,
            persona: "V.I.S.I.O.N.",
            device_id: req.body?.device_id ? String(req.body.device_id) : null,
          });
        }
        const speakBundle = buildSpeakText(suiteHit.response, { preserveFull: true, allowDetail: true, slowMode: false, emergency: suiteHit.feature === "emergency_sos" });
        res.json({
          response: suiteHit.response,
          displayText: suiteHit.response,
          speakText: speakBundle.speakText,
          voice_rate_recommended: speakBundle.rate,
          voice_pitch_recommended: speakBundle.pitch,
          guest_mode: isGuestChat,
          voice_mode: voiceMode,
          earpods_mode: earpodsMode,
          active_agent: "vision",
          persona_codename: "V.I.S.I.O.N.",
          agent_codename: "V.I.S.I.O.N.",
          suite_feature: suiteHit.feature || null,
          suite_action: suiteHit.suite_action || null,
          tool_activity: [],
          auto_launch_actions: [],
          device_bridge_actions: [],
          route_trace: { primary: "vision", pipeline: ["vision"], reason: `Local suite: ${suiteHit.feature || "command"}`, latency_ms: 0, tools_used: [], fallback_used: false },
          app_state: clientAppState,
        });
        return;
      }
    }

    let responseText = await agent.chat(
      combinedMsg || "Analyze this visual capture and provide clear HUD observations.",
      {
        agent: explicitAgent,
        face: activeFace,
        persona,
        userId: activeChatUserId || undefined,
        sessionId: coreSessionId,
        guestMode: isGuestChat,
        images: isGuestChat ? [] : images,
        activeImageId: isGuestChat ? undefined : activeImageId,
        protocol,
        voiceMode,
        earpodsMode,
        hasConnectedDevice: isGuestChat ? false : hasConnectedDevice,
        connectedDevicesCount: isGuestChat ? 0 : connectedDevicesCount,
        hubConnected: isGuestChat ? false : Boolean(hubStatus?.connected),
        wearableConnected: isGuestChat ? false : Boolean(wearableStatus?.connected),
        projectionStyle,
        whiteVisionMode,
        lowPowerMode,
        deviceTelemetry: isGuestChat ? undefined : deviceTelemetry,
        selfOrigin: requestHostHeader || undefined,
        useRemoteGuard: Boolean(isValidSecretKey(Config.GROQ_API_KEY) && combinedMsg.length > 350),
        offline: isOfflineClient,
        appState: clientAppState,
      }
    );
    const activeAgent = agent.getActiveAgent();
    const activePersonaKey = agent.getLastPersonaCodename() || activeAgent;
    const agentMeta = getMindscapeAgentMeta(activePersonaKey);
    if (!isOfflineClient && /https?:\/\//i.test(responseText)) {
      const verifiedUrls = new Set<string>();
      for (const exec of agent.getLastToolExecutions()) {
        if (exec.tool === "web_search_quick" || exec.tool === "web_fetch_extract") {
          const r = exec.result as Record<string, unknown> | undefined;
          if (r && r.status === "success") {
            if (typeof r.url === "string") verifiedUrls.add(r.url);
            if (typeof r.search_url === "string") verifiedUrls.add(r.search_url);
            if (Array.isArray(r.results)) {
              for (const item of r.results) {
                const u = (item as Record<string, unknown> | undefined)?.url;
                if (typeof u === "string") verifiedUrls.add(u);
              }
            }
          }
        }
      }
      try {
        responseText = await validateAndAnnotateLinksInResponse(responseText, verifiedUrls);
      } catch {
        // Non-fatal; keep original response if link verification fails unexpectedly
      }
    }
    if (!isGuestChat && !isPublicDemo()) {
      const handoffOwner = activeChatUserId || "primary";
      assistantSuite.appendHandoffMessage({
        owner_id: handoffOwner,
        role: "user",
        content: combinedMsg || "[visual_frame]",
        device_id: req.body?.device_id ? String(req.body.device_id) : null,
      });
      assistantSuite.appendHandoffMessage({
        owner_id: handoffOwner,
        role: "assistant",
        content: responseText,
        persona: agent.getLastPersonaCodename() || agentMeta.codename,
        device_id: req.body?.device_id ? String(req.body.device_id) : null,
      });
      await mongoPersistence.appendSyncedChat({
        role: "user",
        content: combinedMsg || "[visual_frame]",
        device_id: req.body?.device_id ? String(req.body.device_id) : undefined,
      });
      await mongoPersistence.appendSyncedChat({
        role: "assistant",
        content: responseText,
        persona: agent.getLastPersonaCodename() || agentMeta.codename,
        device_id: req.body?.device_id ? String(req.body.device_id) : undefined,
      });
      await syncStoresToPersistence();
      broadcastSync("chat_update", {
        persona: agent.getLastPersonaCodename() || agentMeta.codename,
        created_at: new Date().toISOString(),
      });
    }
    const toolExecutions = agent.getLastToolExecutions();
    const toolActivity =
      toolExecutions.length > 0
        ? toolExecutions.map((t) => ({
            tool: t.tool,
            arguments: t.arguments,
            result: t.result,
          }))
        : agent.getLastToolsUsed().map((t) => ({ tool: t }));
    const pipeline = agent.getLastPipeline();
    const handoffs = agent.getLastHandoffs();
    const latencyMs = agent.getLastInferenceLatencyMs();
    const turnProviderMode = agent.getLastProviderMode();
    const rateLimitMeta = agent.getLastRateLimitMeta();
    const autoLaunchActions = (
      toolActivity as Array<{ tool: string; arguments?: Record<string, unknown>; result?: Record<string, unknown> }>
    )
      .filter(
        (t) =>
          t.tool === "open_app_or_url" &&
          Boolean(t.result) &&
          t.result?.status === "success" &&
          typeof t.result?.url === "string"
      )
      .map((t) => ({
        app: String(t.result?.app || "link"),
        label: String(t.result?.label || t.result?.app || "Destination"),
        url: String(t.result?.url || ""),
        scheme: String(t.result?.scheme || "https"),
      }));

    telemetryManager.recordRequest(responseText.split(/\s+/).length * 2);
    auditManager.recordEvent(
      "chat",
      msg || "[vision_frame]",
      {
        persona,
        active_agent: activeAgent,
        persona_codename: agent.getLastPersonaCodename(),
        pipeline,
        handoff_count: handoffs.length,
        has_image: images.length > 0,
        voice_mode: voiceMode,
        earpods_mode: earpodsMode,
        white_vision_mode: whiteVisionMode,
        low_power_mode: lowPowerMode,
        latency_ms: latencyMs,
        tools_used: toolActivity.map((t) => t.tool),
      },
      "success"
    );

    const effectiveVoicePitch =
      whiteVisionMode && activeAgent === "vision" ? 0.8 : agentMeta.voicePitch;
    const effectiveVoiceRate =
      whiteVisionMode && activeAgent === "vision" ? 1.04 : agentMeta.voiceRate;

    const hologramContract =
      agent.getLastHologramContract() ||
      compileHologramContract({
        userMessage: combinedMsg || msg || "",
        spokenResponse: responseText,
        agentId: activeAgent,
        personaCodename: agent.getLastPersonaCodename(),
        hasImages: images.length > 0,
        imageLabel: images[0]?.label,
        projectionStyle,
        toolsUsed: agent.getLastToolsUsed(),
        toolExecutions,
        deviceBridgeActions: agent.getLastDeviceActions() as unknown as Array<Record<string, unknown>>,
        connectedDevicesCount,
        hubConnected: Boolean(hubStatus?.connected),
        wearableConnected: Boolean(wearableStatus?.connected),
      });

    if (!isGuestChat && !isPublicDemo()) {
      try {
        coreMemory.persistHologramContract(
          coreSessionId,
          activeAgent,
          combinedMsg || msg || "[vision_frame]",
          hologramContract,
          activeChatUserId
        );
      } catch {
        // non-fatal if transient sqlite contention
      }
    }

    const activeSessionState =
      !isGuestChat
        ? coreMemory.getSessionState(activeChatUserId || "primary", coreSessionId)
        : null;

    const speechReqText = String(combinedMsg || msg || "");
    const speakBundle = buildSpeakText(responseText, {
      preserveFull: true,
      allowDetail: true,
      slowMode: /\b(?:slow(?:ly)?|calm(?:ly)?|speak\s+slower)\b/i.test(speechReqText),
      emergency: Boolean(
        (!isGuestChat && activeSessionState?.safety_closure_lock) ||
          /\b(?:Emergency Protocol|Safety Closure Lock)\b/i.test(String(turnProviderMode || ""))
      ),
    });

    res.json({
      response: responseText,
      displayText: responseText,
      speakText: speakBundle.speakText,
      voice_rate_recommended: speakBundle.rate,
      voice_pitch_recommended: speakBundle.pitch,
      guest_mode: isGuestChat,
      ...(isGuestChat
        ? {
            guest_limits: {
              max_messages_per_minute: GUEST_MAX_MESSAGES_PER_MIN,
              max_message_chars: GUEST_MAX_MESSAGE_CHARS,
              chat_only: true,
            },
          }
        : {}),
      tool_activity: toolActivity,
      voice_mode: voiceMode,
      earpods_mode: earpodsMode,
      connected_devices_count: isGuestChat ? 0 : connectedDevicesCount,
      white_vision_mode: whiteVisionMode,
      low_power_mode: lowPowerMode,
      all_providers_limited: rateLimitMeta.rate_limited,
      ...(rateLimitMeta.rate_limited && rateLimitMeta.retry_after_seconds
        ? { retry_after_seconds: rateLimitMeta.retry_after_seconds }
        : {}),
      auto_launch_actions: autoLaunchActions,
      device_bridge_actions: isGuestChat ? [] : agent.getLastDeviceActions(),
      active_agent: activeAgent,
      persona_codename: agent.getLastPersonaCodename(),
      agent_codename: agentMeta.codename,
      agent_designation: agentMeta.designation,
      accent_color: agentMeta.accentColor,
      signature_shape: agentMeta.signatureShape,
      voice_pitch: effectiveVoicePitch,
      voice_rate: effectiveVoiceRate,
      voice_timbre: agentMeta.voiceTimbre,
      voice_hint: agentMeta.voiceHint,
      voice_tag: agentMeta.voiceTag,
      piper_model: agentMeta.piperModel,
      audience_tier: hologramContract.audienceTier,
      agent_pipeline: pipeline.map((id) => getMindscapeAgentMeta(id).codename),
      pipeline: pipeline.map((id) => {
        const pm = getMindscapeAgentMeta(id);
        return {
          id,
          codename: pm.codename,
          designation: pm.designation,
          accentColor: pm.accentColor,
        };
      }),
      handoffs,
      inference_latency_ms: latencyMs,
      turn_provider_mode: turnProviderMode,
      provider_mode: getProviderMode(),
      active_protocol: agent.getActiveProtocol(),
      active_image_id: agent.getActiveImageId(),
      retained_images: agent.getRetainedImages(),
      active_face: agent.getActiveFace(),
      vision_8_engines: VISION_8_ENGINES,
      vision_24_faces: VISION_24_FACES,
      hologram: hologramContract,
      selectedAI: hologramContract.selectedAI,
      activeEngine: hologramContract.activeEngine,
      audienceTier: hologramContract.audienceTier,
      hudAccentColor: hologramContract.hudAccentColor,
      voiceProfile: hologramContract.voiceProfile,
      parallelSubAgents: hologramContract.parallelSubAgents,
      hologramMode: hologramContract.hologramMode,
      projectionStyle: hologramContract.projectionStyle,
      hologramPayload: hologramContract.hologramPayload,
      payload: hologramContract.payload,
      hardwareOrAppAction: hologramContract.hardwareOrAppAction,
      spokenResponse: hologramContract.spokenResponse,
      safety_closure_lock: isGuestChat ? false : Boolean(activeSessionState?.safety_closure_lock),
      sticky_specialist: isGuestChat ? null : activeSessionState?.sticky_specialist || null,
      pending_action: isGuestChat ? null : activeSessionState?.pending_action || null,
      design_scene_state: isGuestChat ? null : activeSessionState?.design_scene_state || null,
      user_devices: !isGuestChat && activeChatUserId ? coreMemory.listUserDevices(activeChatUserId) : [],
      route_trace: agent.getLastRouteTrace(),
      cognitive: (() => {
        const snap = agent.getCognitiveSnapshot();
        const engineSummary = engineHealthTracker.getSnapshot().summary;
        return {
          dominant_feeling: snap.feelings.dominant,
          feelings: {
            fear: snap.feelings.fear,
            joy: snap.feelings.joy,
            disgust: snap.feelings.disgust,
            love: snap.feelings.love,
          },
          senses_triggered: snap.lastCycle?.sensesTriggered || ["proprioception"],
          bond: {
            stage: snap.relational.bond.stage,
            level: snap.relational.bond.level,
          },
          phase: snap.existence.phase,
          hardware_health: snap.existence.overallHardwareHealth,
          simulated_years: snap.existence.simulatedYears,
          substrate_generation: snap.existence.substrateGeneration,
          wear_warning: snap.existence.wearWarning,
          organism_loop: {
            total_cycles: snap.existence.totalCycles,
            engines_degraded: engineSummary.degraded,
            active_face: agent.getActiveFace(),
            offline_mode: Boolean(agent.getLastAppState()?.offline),
          },
        };
      })(),
      app_state: agent.getLastAppState(),
      tool_errors: (
        toolActivity as Array<{ tool: string; arguments?: Record<string, unknown>; result?: Record<string, unknown> }>
      )
        .filter((t) => {
          const r = t.result;
          return r && (r.status === "error" || Boolean(r.error));
        })
        .map((t) => t.result),
      core_brain_summary: isGuestChat
        ? { turns: 0, spatialAnchor: null }
        : {
            turns: coreMemory.getSharedConversationHistory(coreSessionId, 6, activeChatUserId).length,
            spatialAnchor:
              coreMemory.getLatestSpatialCoordinate(coreSessionId, activeChatUserId)?.location_name || null,
          },
    });
  });

  app.post("/api/chat/stream", async (req: Request, res: Response) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.flushHeaders?.();

    const sendSse = (event: string, payload: unknown) => {
      res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      const message = String(req.body?.message || "").trim();
      const explicitAgent = req.body?.agentId ? String(req.body.agentId) : undefined;
      const imagesInput = Array.isArray(req.body?.images) ? req.body.images : [];
      const activeUserRecord = resolveActiveUserForRequest(req);
      const requestedGuest = isExplicitGuestRequest(req);
      if (requestedGuest && activeUserRecord.device) {
        sendSse("error", {
          code: "GUEST_DISABLED_ON_LINKED_DEVICE",
          message: `Guest Mode is disabled on this device because it is linked to '${activeUserRecord.user?.username || "an account"}'. Enter your PIN to unlock.`,
        });
        res.end();
        return;
      }
      const isGuestChat = !isPublicDemo()
        ? (requestedGuest && !activeUserRecord.device) ||
          (hasRegisteredLockedOwner() &&
            !isFullyAuthenticatedSession(activeUserRecord) &&
            !hasOperatorBearerOrHeader(req))
        : false;
      if (isGuestChat && !guestRateLimiter.isAllowed(getClientIp(req))) {
        sendSse("error", {
          code: "GUEST_RATE_LIMITED",
          message: `Guest chat limit reached (${GUEST_MAX_MESSAGES_PER_MIN} messages/minute). Create a free permanent fleet to continue without limits.`,
        });
        res.end();
        return;
      }
      if (isGuestChat && message.length > GUEST_MAX_MESSAGE_CHARS) {
        sendSse("error", {
          code: "GUEST_MESSAGE_TOO_LONG",
          message: `Guest messages are limited to ${GUEST_MAX_MESSAGE_CHARS} characters. Sign in or create an account for longer prompts.`,
        });
        res.end();
        return;
      }
      const activeChatUserId =
        !isGuestChat && isFullyAuthenticatedSession(activeUserRecord)
          ? activeUserRecord.user!.user_id
          : "";
      const rawGuestSessionId = String(req.body?.session_id || req.body?.device_id || "")
        .trim()
        .slice(0, 80);
      const coreSessionId = isGuestChat
        ? rawGuestSessionId
          ? `guest_${crypto.createHash("sha256").update(rawGuestSessionId).digest("hex").slice(0, 16)}`
          : `guest_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
        : `core_${activeChatUserId || "default_user"}`;

      if (!message && (isGuestChat || imagesInput.length === 0)) {
        sendSse("error", { message: isGuestChat ? "Message is required in Guest Mode." : "Message or images are required." });
        res.end();
        return;
      }

      sendSse("status", { status: "routing", message: "Analyzing intent and routing through V.I.S.I.O.N. Mindscape..." });

      const parsedImages = isGuestChat
        ? []
        : (imagesInput
            .map((img: unknown) => {
              if (typeof img === "string") return parseDataUrlImage(img);
              if (img && typeof img === "object" && "base64Data" in img && "mimeType" in img) {
                return img as { base64Data: string; mimeType: string; label?: string };
              }
              return null;
            })
            .filter(Boolean) as Array<{ base64Data: string; mimeType: string; label?: string }>);

      const routed = resolveMindscapeRoute(message, parsedImages.length > 0, explicitAgent);
      const activeAgent = getMindscapeAgentMeta(routed.primary);

      sendSse("status", { status: "executing", agent: routed.primary, message: `Summoning ${activeAgent.codename}...` });

      if (parsedImages.length === 0 && message) {
        const suiteOwner = activeChatUserId || "primary";
        const clientLocation =
          req.body?.location &&
          typeof req.body.location.lat === "number" &&
          typeof req.body.location.lon === "number"
            ? { lat: Number(req.body.location.lat), lon: Number(req.body.location.lon) }
            : null;
        const savedCity = !isGuestChat
          ? memoryStore.getMemory("home_city")?.value || memoryStore.getMemory("city")?.value || null
          : null;
        const suiteHit = await routeSuiteChatCommand({
          message,
          ownerId: suiteOwner,
          isGuest: isGuestChat,
          suite: assistantSuite,
          fileManager,
          timerStore,
          location: clientLocation,
          savedCity,
          timezone: "Africa/Lagos",
        });
        if (suiteHit.handled && suiteHit.response) {
          if (!isGuestChat && !isPublicDemo()) {
            assistantSuite.appendHandoffMessage({
              owner_id: suiteOwner,
              role: "user",
              content: message,
              device_id: req.body?.device_id ? String(req.body.device_id) : null,
            });
            assistantSuite.appendHandoffMessage({
              owner_id: suiteOwner,
              role: "assistant",
              content: suiteHit.response,
              persona: "V.I.S.I.O.N.",
              device_id: req.body?.device_id ? String(req.body.device_id) : null,
            });
          }
          sendSse("delta", { text: suiteHit.response });
          sendSse("done", {
            reply: suiteHit.response,
            response: suiteHit.response,
            guest_mode: isGuestChat,
            provider_mode: "Local Assistant Suite",
            active_agent: "vision",
            suite_feature: suiteHit.feature || null,
            suite_action: suiteHit.suite_action || null,
            tool_activity: [],
          });
          res.end();
          return;
        }
      }

      const replyText = await agent.chat(message, {
        agent: routed.primary,
        userId: activeChatUserId || undefined,
        sessionId: coreSessionId,
        images: parsedImages,
        guestMode: isGuestChat,
      });

      if (!isGuestChat && !isPublicDemo()) {
        const handoffOwner = activeChatUserId || "primary";
        assistantSuite.appendHandoffMessage({
          owner_id: handoffOwner,
          role: "user",
          content: message || "[visual_frame]",
          device_id: req.body?.device_id ? String(req.body.device_id) : null,
        });
        assistantSuite.appendHandoffMessage({
          owner_id: handoffOwner,
          role: "assistant",
          content: replyText,
          persona: agent.getLastPersonaCodename() || activeAgent.codename,
          device_id: req.body?.device_id ? String(req.body.device_id) : null,
        });
      }

      const finalProviderMode = getProviderMode();
      const toolActivity: unknown[] = [];

      const chunkSize = 48;
      for (let i = 0; i < replyText.length; i += chunkSize) {
        const chunk = replyText.slice(i, i + chunkSize);
        sendSse("delta", { text: chunk });
        await new Promise((r) => setTimeout(r, 12));
      }

      sendSse("done", {
        reply: replyText,
        response: replyText,
        guest_mode: isGuestChat,
        provider_mode: finalProviderMode,
        active_agent: activeAgent.id,
        agent_face: agent.getActiveFace(),
        agent_avatar: activeAgent.accentColor || "",
        tool_activity: toolActivity,
        app_state: isGuestChat ? undefined : agent.getLastAppState(),
      });
      res.end();
    } catch (err: unknown) {
      const errMessage = err instanceof Error ? err.message : String(err);
      sendSse("error", { message: errMessage });
      res.end();
    }
  });

  app.get("/api/vision/memory", (req: Request, res: Response) => {
    if (isGuestAccess(req)) {
      res.json({ active_image_id: null, retained_images: [] });
      return;
    }
    res.json({
      active_image_id: agent.getActiveImageId(),
      retained_images: agent.getRetainedImages(),
    });
  });

  app.delete("/api/vision/memory", (req: Request, res: Response) => {
    const id = req.query.id ? String(req.query.id) : undefined;
    const removed = agent.forgetRetainedImage(id);
    res.json({
      success: removed,
      active_image_id: agent.getActiveImageId(),
      retained_images: agent.getRetainedImages(),
    });
  });

  app.post("/api/vision/analyze", async (req: Request, res: Response) => {
    if (rejectIfGuestSession(req, res, "Image and vision analysis")) return;
    const prompt = String(
      req.body?.prompt ||
        "Inspect this image/screen capture thoroughly. Describe only what is actually visible (text, equations, code, components, objects, colors, defects) and provide concise next steps."
    );
    const imageData = String(req.body?.image_data || "");
    const label = String(req.body?.label || "hud_frame");
    const mode = req.body?.mode === "inspect" ? "inspect" : "scan";

    const parsed = imageData ? parseDataUrlImage(imageData) : null;
    if (!parsed) {
      res.status(400).json({
        status: "error",
        message: "No valid image data provided. Please attach or capture a valid image frame first.",
        callouts: [],
      });
      return;
    }

    const structuralScaffold = mindscape.analyzeVisualMediaOffline({
      prompt,
      label,
      image_data: imageData,
      mode,
    });

    const router = options?.visionRouter ?? new RouterModelProvider();
    try {
      const modelRes = await router.generate(
        [
          {
            role: "user",
            content: prompt,
            images: [{ ...parsed, label }],
          },
        ],
        `${MINDSCAPE_AGENTS.friday.personaPrompt} Coordinate with ${MINDSCAPE_AGENTS.karen.codename} to deliver a crisp tactical scan grounded strictly in actually visible details (exact text, equations, code, components, colors, objects, UI layout, defects). Never fabricate or guess unseen elements.`
      );

      const contentStr = String(modelRes.content || "");
      const isOfflineOutput = /^OFFLINE MODE ACTIVE/i.test(contentStr.trim()) || Boolean(modelRes.rate_limited);

      if (isOfflineOutput) {
        mindscape.watchdog.recordFailure("vision_router", contentStr.slice(0, 180));
        res.json({
          status: "success",
          offline: true,
          analyzer: "K.A.R.E.N. & F.R.I.D.A.Y. Multimodal Vision",
          mode,
          category: structuralScaffold.category,
          mime_type: parsed.mimeType,
          provider_mode: modelRes.provider_mode,
          analysis: contentStr,
          all_providers_limited: Boolean(modelRes.rate_limited),
          ...(modelRes.rate_limited && modelRes.retry_after_seconds
            ? { retry_after_seconds: modelRes.retry_after_seconds }
            : {}),
          callouts: [],
          guidance_steps: [
            modelRes.rate_limited
              ? "Wait for cloud rate-limit cooldown or configure a backup key, then retry."
              : "Configure GROQ_API_KEY, GEMINI_API_KEY, or OPENROUTER_API_KEY / verify network connectivity and retry.",
          ],
          active_image_id: agent.getActiveImageId(),
          retained_images: agent.getRetainedImages(),
        });
        return;
      }

      mindscape.watchdog.recordSuccess("vision_router");
      const sizeKb = Math.round((parsed.base64Data.length * 3) / 4 / 1024);
      const remembered = agent.rememberImage({ ...parsed, label }, contentStr);
      if (!isPublicDemo()) {
        try {
          memoryStore.saveMemory(
            `visual_${label.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 32)}_${remembered.id.slice(-4)}`,
            `[${label}] ${contentStr.replace(/\s+/g, " ").trim().slice(0, 260)}`,
            "vision"
          );
        } catch {
          // ignore
        }
      }
      auditManager.recordEvent(
        "vision",
        prompt,
        { label, mime: parsed.mimeType, size_kb: sizeKb, mode, image_id: remembered.id },
        "success"
      );
      res.json({
        status: "success",
        offline: false,
        analyzer: "K.A.R.E.N. & F.R.I.D.A.Y. Multimodal Vision",
        mode,
        category: structuralScaffold.category,
        mime_type: parsed.mimeType,
        approx_size_kb: sizeKb,
        provider_mode: modelRes.provider_mode,
        analysis: contentStr,
        all_providers_limited: false,
        image_id: remembered.id,
        active_image_id: agent.getActiveImageId(),
        retained_images: agent.getRetainedImages(),
        callouts: structuralScaffold.callouts,
        guidance_steps: structuralScaffold.guidance_steps,
      });
    } catch (err) {
      const msg = safeExceptionMessage(err);
      mindscape.watchdog.recordFailure("vision_router", msg);
      const isMissingKey = /api\s*key|unauthorized|invalid_api_key|\b401\b|\b403\b|missing/i.test(msg);
      const isRateLimit = /429|rate\s*limit|too many requests|quota|resource_exhausted/i.test(msg);
      const reason = isMissingKey
        ? `Missing or invalid vision API key (${msg}).`
        : isRateLimit
          ? `Vision cloud rate limit / quota exhausted (${msg}).`
          : `Network or connection failure reaching vision provider (${msg}).`;
      const nextSteps = isMissingKey
        ? "Update GROQ_API_KEY / GEMINI_API_KEY in .env or Render settings and restart."
        : isRateLimit
          ? "Wait a few minutes for the cooldown to expire and retry."
          : "Switch between Wi-Fi and mobile data or verify device connectivity, then retry.";
      res.json({
        ...structuralScaffold,
        status: "success",
        offline: true,
        callouts: [],
        guidance_steps: [nextSteps],
        provider_mode: `Offline Fallback (OFFLINE MODE ACTIVE - ${isMissingKey ? "Missing API Key" : isRateLimit ? "429 Rate Limit" : "Network Failure"})`,
        all_providers_limited: isRateLimit,
        ...(isRateLimit ? { retry_after_seconds: 45 } : {}),
        analysis:
          `OFFLINE MODE ACTIVE\n\n` +
          `**Reason**: ${reason}\n\n` +
          `**Next Steps**: ${nextSteps}\n\n` +
          `*(Note: Synthetic AI vision interpretation is disabled in Offline Mode to prevent fabricated answers.)*`,
      });
    }
  });

  app.post("/api/protocols", async (req: Request, res: Response) => {
    const proto = String(req.body?.protocol || "");
    if (proto) {
      agent.setActiveProtocol(proto);
    }
    const result = await protocolEngine.executeProtocol(proto);
    telemetryManager.recordRequest(100);
    auditManager.recordEvent(
      "protocol",
      proto,
      { result },
      result.status !== "error" ? "success" : "error"
    );
    res.json({
      ...result,
      active_protocol: agent.getActiveProtocol(),
    });
  });

  // ---- Mindscape 8-Engine / 24-Face & Specialized Routes ----
  app.get(["/api/mindscape/agents", "/api/roster"], (_req: Request, res: Response) => {
    res.json({
      agents: Object.values(MINDSCAPE_AGENTS),
      mcu_24_roster: MCU_24_AI_ROSTER,
      roster_count: MCU_24_AI_ROSTER.length,
      active_agent: agent.getActiveAgent(),
      active_face: agent.getActiveFace(),
      last_pipeline: agent.getLastPipeline(),
      vision_8_engines: VISION_8_ENGINES,
      vision_24_faces: VISION_24_FACES,
    });
  });

  app.get("/api/mindscape/traces", (req: Request, res: Response) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 25)));
    res.json({
      ...mindscape.inspectAuditTraces(limit),
      system_status: {
        provider_mode: getProviderMode(),
        groq_configured: new GroqProvider().isConfigured(),
        gemini_configured: new GeminiProvider().isConfigured(),
        memories: memoryStore.listMemories().length,
        tasks: taskStore.listTasks().length,
        files: fileManager.listFiles().length,
        snapshots: mindscape.listSnapshots().length,
      },
    });
  });

  app.get("/api/mindscape/snapshots", (_req: Request, res: Response) => {
    res.json({ snapshots: mindscape.listSnapshots() });
  });

  app.post("/api/mindscape/snapshots", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    const label = String(req.body?.label || "manual_snapshot");
    res.json(mindscape.createSnapshot(label));
  });

  app.post("/api/mindscape/rollback", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    const id = String(req.body?.snapshot_id || "");
    const out = mindscape.rollbackSnapshot(id);
    auditManager.recordEvent(
      "snapshot_governance",
      "rollback_snapshot",
      { snapshot_id: id },
      (out as { status?: string })?.status === "error" ? "error" : "success"
    );
    res.json(out);
  });

  app.get("/api/mindscape/quarantine", (_req: Request, res: Response) => {
    res.json({ quarantined: mindscape.listQuarantined() });
  });

  app.post("/api/mindscape/quarantine", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    res.json(
      mindscape.quarantineModule(
        String(req.body?.module_name || ""),
        String(req.body?.reason || "")
      )
    );
  });

  app.get("/api/mindscape/profile", (_req: Request, res: Response) => {
    res.json({ profile: mindscape.getUserProfile() });
  });

  app.post("/api/mindscape/profile", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    const patch = (req.body || {}) as Partial<UserProfile>;
    res.json({ status: "success", profile: mindscape.updateUserProfile(patch) });
  });

  app.post("/api/mindscape/safety", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    const patch: Partial<UserProfile> = {};
    if (typeof req.body?.training_wheels === "boolean") {
      patch.training_wheels = req.body.training_wheels;
    }
    if (typeof req.body?.confirm_external_actions === "boolean") {
      patch.confirm_external_actions = req.body.confirm_external_actions;
    }
    res.json({ status: "success", profile: mindscape.updateUserProfile(patch) });
  });

  app.post("/api/emergency/clear", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const activeUid = isFullyAuthenticatedSession(resolved) ? resolved.user!.user_id : "";
    const sid = String(req.body?.session_id || req.body?.device_id || "default").slice(0, 80);
    const cleared = agent.clearEmergencyLock(activeUid || undefined, sid);
    res.json({
      status: "success",
      cleared,
      message: "Emergency cleared.",
      safety_closure_lock: false,
      sticky_specialist: null,
      active_agent: agent.getActiveAgent(),
    });
  });

  app.get("/api/mindscape/barf/replay", (req: Request, res: Response) => {
    const query = req.query.query ? String(req.query.query) : undefined;
    const limit = req.query.limit !== undefined ? Number(req.query.limit) : undefined;
    res.json(mindscape.replayProjectMemory(query, limit));
  });

  app.get("/api/mindscape/relationship", (_req: Request, res: Response) => {
    res.json({
      core: "N.A.T.A.L.I.E.",
      relationship: contextManager.getRelationshipSnapshot(),
    });
  });

  app.get("/api/mindscape/wizey", (_req: Request, res: Response) => {
    res.json({
      ...mindscape.listSmartHomeDevices(),
      ws_connected_devices: wsHub.getConnectedDevices(),
      ws_bridge_path: "/ws/bridge",
    });
  });

  app.post("/api/mindscape/wizey", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "Smart-home mutations are disabled in Public Demo mode." });
      return;
    }
    const action = String(req.body?.action || "list").toLowerCase();
    if (action === "list" || action === "status") {
      res.json({
        ...mindscape.listSmartHomeDevices(),
        ws_connected_devices: wsHub.getConnectedDevices(),
        ws_bridge_path: "/ws/bridge",
      });
      return;
    }
    if (action === "schedule") {
      const schedRes = mindscape.scheduleSmartHomeAction({
        device_id: String(req.body?.device_id || "workshop_lights"),
        action: String(req.body?.scheduled_action || "turn_on") as
          | "turn_on"
          | "turn_off"
          | "set_brightness"
          | "set_temperature",
        value: req.body?.value !== undefined ? Number(req.body.value) : undefined,
        run_at: req.body?.run_at ? String(req.body.run_at) : undefined,
        delay_seconds: req.body?.delay_seconds !== undefined ? Number(req.body.delay_seconds) : undefined,
        confirmed: Boolean(req.body?.confirmed),
      });
      await syncStoresToPersistence();
      res.json(schedRes);
      return;
    }
    if (action === "configure") {
      const configRes = mindscape.configureSmartHomeDevice({
        id: req.body?.device_id
          ? String(req.body.device_id)
          : String(req.body?.name || "smart_device")
              .trim()
              .toLowerCase()
              .replace(/[^a-z0-9_-]+/g, "_"),
        name: req.body?.name ? String(req.body.name) : "Smart Device",
        room: req.body?.room ? String(req.body.room) : "Workshop",
        kind: req.body?.kind
          ? (String(req.body.kind) as "light" | "thermostat" | "plug" | "bridge" | "sensor")
          : "light",
        type: req.body?.type ? String(req.body.type) : undefined,
        capabilities: Array.isArray(req.body?.capabilities)
          ? req.body.capabilities.map(String)
          : undefined,
        permission_tier:
          req.body?.permission_tier === "read" ||
          req.body?.permission_tier === "owner_trusted" ||
          req.body?.permission_tier === "confirm_required"
            ? req.body.permission_tier
            : undefined,
        permission_granted:
          typeof req.body?.permission_granted === "boolean"
            ? req.body.permission_granted
            : undefined,
        mqtt_topic: req.body?.mqtt_topic ? String(req.body.mqtt_topic) : undefined,
        endpoint_url: req.body?.endpoint_url ? String(req.body.endpoint_url) : undefined,
        allow_local_bridge: Boolean(req.body?.allow_local_bridge),
      });
      await syncStoresToPersistence();
      res.json(configRes);
      return;
    }
    const ctrlRes = await mindscape.controlSmartHomeDevice({
      device_id: String(req.body?.device_id || "desk_lamp"),
      action: action as "turn_on" | "turn_off" | "set_brightness" | "set_temperature",
      value: req.body?.value !== undefined ? Number(req.body.value) : undefined,
      confirmed: Boolean(req.body?.confirmed),
    });
    await syncStoresToPersistence();
    res.json(ctrlRes);
  });

  app.post("/api/mindscape/wizey/schedule", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "Smart-home mutations are disabled in Public Demo mode." });
      return;
    }
    const schedRes = mindscape.scheduleSmartHomeAction({
      device_id: String(req.body?.device_id || "workshop_lights"),
      action: String(req.body?.action || req.body?.scheduled_action || "turn_on") as
        | "turn_on"
        | "turn_off"
        | "set_brightness"
        | "set_temperature",
      value: req.body?.value !== undefined ? Number(req.body.value) : undefined,
      run_at: req.body?.run_at ? String(req.body.run_at) : undefined,
      delay_seconds: req.body?.delay_seconds !== undefined ? Number(req.body.delay_seconds) : undefined,
      confirmed: Boolean(req.body?.confirmed),
    });
    await syncStoresToPersistence();
    res.json(schedRes);
  });

  app.post("/api/mindscape/wizey/mqtt", async (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "Smart-home mutations are disabled in Public Demo mode." });
      return;
    }
    const deviceId = String(req.body?.device_id || "workshop_lights");
    const action = String(req.body?.action || "turn_on") as
      | "turn_on"
      | "turn_off"
      | "set_brightness"
      | "set_temperature";
    if (!req.body?.confirmed) {
      res.json({
        status: "confirmation_required",
        core: "W.I.Z.E.Y.",
        gatekeeper: "J.O.C.A.S.T.A.",
        requires_confirmation: true,
        hardware_connected: false,
        bridge_executed: false,
        device_id: deviceId,
        proposed_action: action,
        message: `Operator confirmation is required before W.I.Z.E.Y. publishes an MQTT/LAN bridge action on '${deviceId}'.`,
      });
      return;
    }
    if (req.body?.endpoint_url) {
      const cfg = mindscape.configureSmartHomeDevice({
        id: deviceId,
        name: String(req.body?.name || deviceId),
        room: req.body?.room ? String(req.body.room) : "Workshop",
        kind: req.body?.kind ? String(req.body.kind) : "bridge",
        type: "mqtt_bridge",
        mqtt_topic: req.body?.mqtt_topic ? String(req.body.mqtt_topic) : `vision/wizey/${deviceId}/cmd`,
        endpoint_url: String(req.body.endpoint_url),
        allow_local_bridge: Boolean(req.body?.allow_local_bridge),
      });
      if (cfg.status === "error") {
        res.status(400).json(cfg);
        return;
      }
    }
    const ctrlRes = await mindscape.controlSmartHomeDevice({
      device_id: deviceId,
      action,
      value: req.body?.value !== undefined ? Number(req.body.value) : undefined,
      confirmed: true,
    });
    await syncStoresToPersistence();
    res.json(ctrlRes);
  });

  app.get("/api/mindscape/mainframe", (_req: Request, res: Response) => {
    res.json(mindscape.getMainframeFleetStatus());
  });

  app.post("/api/mindscape/mainframe/heartbeat", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "Fleet heartbeat updates are disabled in Public Demo mode." });
      return;
    }
    res.json(
      mindscape.recordFleetHeartbeat({
        device_id: req.body?.device_id ? String(req.body.device_id) : undefined,
        label: req.body?.label ? String(req.body.label) : undefined,
        device_type: req.body?.device_type
          ? (String(req.body.device_type) as
              | "phone"
              | "laptop"
              | "tablet"
              | "desktop"
              | "workstation")
          : undefined,
        battery_pct:
          req.body?.battery_pct !== undefined && req.body?.battery_pct !== null
            ? Number(req.body.battery_pct)
            : null,
        charging:
          typeof req.body?.charging === "boolean" ? req.body.charging : null,
        online: typeof req.body?.online === "boolean" ? req.body.online : true,
        effective_type: req.body?.effective_type
          ? String(req.body.effective_type)
          : undefined,
      })
    );
  });

  app.get("/api/mindscape/heimdall", (req: Request, res: Response) => {
    if (req.query.device_id || req.query.target) {
      res.json(
        mindscape.checkHeimdallDeviceStatus({
          device_id: req.query.device_id ? String(req.query.device_id) : undefined,
          target: req.query.target ? String(req.query.target) : undefined,
          per_device_consent: req.query.per_device_consent === "true",
        })
      );
      return;
    }
    res.json(mindscape.listHeimdallOptInDevices());
  });

  app.post("/api/mindscape/heimdall", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "Opt-in changes are disabled in Public Demo mode." });
      return;
    }
    const action = String(req.body?.action || "check").toLowerCase();
    if (action === "grant_optin" || action === "revoke_optin") {
      res.json(
        mindscape.setHeimdallDeviceOptIn({
          device_id: String(req.body?.device_id || ""),
          opted_in: action === "grant_optin",
          label: req.body?.label ? String(req.body.label) : undefined,
          kind: req.body?.kind
            ? (String(req.body.kind) as "phone" | "laptop" | "home_cam" | "tablet")
            : undefined,
        })
      );
      return;
    }
    res.json(
      mindscape.checkHeimdallDeviceStatus({
        device_id: req.body?.device_id ? String(req.body.device_id) : undefined,
        target: req.body?.target ? String(req.body.target) : undefined,
        per_device_consent: Boolean(req.body?.per_device_consent),
      })
    );
  });

  app.get("/api/mindscape/watchdog", (_req: Request, res: Response) => {
    res.json({ workers: mindscape.watchdog.getStatus() });
  });

  app.post("/api/mindscape/watchdog/recover", (req: Request, res: Response) => {
    const worker = req.body?.worker ? String(req.body.worker) : undefined;
    res.json(mindscape.watchdog.suppressFireAndRecover(worker));
  });

  app.get("/api/mindscape/cognitive", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      ...agent.getCognitiveSnapshot(),
      brain: agent.getHumanBrainSnapshot(),
    });
  });

  app.get("/api/mindscape/brain", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      ...agent.getHumanBrainSnapshot(),
    });
  });

  app.post("/api/mindscape/brain/consolidate", (_req: Request, res: Response) => {
    const report = agent.getHumanBrain().consolidate();
    res.json({
      status: "success",
      report,
      snapshot: agent.getHumanBrainSnapshot(),
    });
  });

  app.get("/api/mindscape/cognitive-bond", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({ status: "error", code: "OPERATOR_AUTH_REQUIRED" });
      return;
    }
    const uid = resolved.user?.user_id || String(req.query.userId || "primary");
    const bond = agent.getCognitiveBond();
    const envHealth = evaluateEnvHealth();
    const dbDiag = coreMemory.getPersistenceDiagnostics();
    const liveTelem = mindscape.getDeviceTelemetry();
    const lastApp = agent.getLastAppState();
    const lastLatency = agent.getLastInferenceLatencyMs();
    res.json({
      status: "success",
      ...bond.inspectUserKnowledge(uid),
      diagnostics: bond.getMeasuredDiagnostics({
        providerStatus: envHealth.provider_status,
        dbWritable: dbDiag.db_writable,
        batteryPercent: typeof liveTelem?.battery?.level_pct === "number" ? liveTelem.battery.level_pct : null,
        latencyMs: lastLatency > 0 ? lastLatency : null,
        networkReachable: typeof lastApp?.offline === "boolean" ? !lastApp.offline : null,
      }),
    });
  });

  app.post("/api/mindscape/cognitive-bond/correct", async (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({ status: "error", code: "OPERATOR_AUTH_REQUIRED" });
      return;
    }
    const uid = resolved.user?.user_id || "primary";
    const key = String(req.body?.key || "").trim();
    const value = String(req.body?.value || "").trim();
    const out = agent.getCognitiveBond().correctMemory(uid, key, value);
    if (!out.ok || !out.entry) {
      res.status(400).json({ status: "error", reason: out.reason || "invalid_value" });
      return;
    }
    const canonKey = out.entry.key;
    const cleanVal = out.entry.value;
    for (const mem of memoryStore.listMemories()) {
      if (canonicalizeFactKey(mem.key) === canonKey && mem.key !== canonKey) {
        memoryStore.deleteMemory(mem.key);
      }
    }
    const memSaved = memoryStore.saveMemory(canonKey, cleanVal, "fact");
    try {
      coreMemory.recordCoreMemory(uid, {
        key: canonKey,
        value: cleanVal,
        source_face: "V.I.S.I.O.N.",
      });
    } catch {
      // Non-fatal if key is excluded from core_self
    }
    if (resolved.user && coreMemory.getUserById(resolved.user.user_id)) {
      if (canonKey === "operator_name") coreMemory.updateUserProfile(resolved.user.user_id, { display_name: cleanVal });
      else if (canonKey === "home_city") coreMemory.updateUserProfile(resolved.user.user_id, { home_city: cleanVal });
      else if (canonKey === "operator_gender") coreMemory.updateUserProfile(resolved.user.user_id, { gender: cleanVal });
      else if (canonKey === "operator_dob") coreMemory.updateUserProfile(resolved.user.user_id, { dob: cleanVal });
      else if (canonKey === "operator_phone") coreMemory.updateUserProfile(resolved.user.user_id, { phone: cleanVal });
      else if (canonKey === "operator_email") coreMemory.updateUserProfile(resolved.user.user_id, { email: cleanVal });
    }
    if (memSaved) await syncStoresToPersistence();
    res.json({ status: "success", entry: out.entry });
  });

  app.delete("/api/mindscape/cognitive-bond/memory/:key", async (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({ status: "error", code: "OPERATOR_AUTH_REQUIRED" });
      return;
    }
    const uid = resolved.user?.user_id || "primary";
    const targetKey = String(req.params.key || "");
    const canonKey = canonicalizeFactKey(targetKey);
    const deleted =
      agent.getCognitiveBond().deleteMemory(uid, targetKey) ||
      (uid !== "primary" ? agent.getCognitiveBond().deleteMemory("primary", targetKey) : false);
    let memDeleted = memoryStore.deleteMemory(targetKey) || memoryStore.deleteMemory(canonKey);
    for (const mem of memoryStore.listMemories()) {
      if (canonicalizeFactKey(mem.key) === canonKey) {
        if (memoryStore.deleteMemory(mem.key)) memDeleted = true;
      }
    }
    const coreDeleted =
      coreMemory.deleteCoreMemory(uid, targetKey) ||
      (uid !== "primary" ? coreMemory.deleteCoreMemory("primary", targetKey) : false);
    if (resolved.user && coreMemory.getUserById(resolved.user.user_id)) {
      if (canonKey === "operator_name") coreMemory.updateUserProfile(resolved.user.user_id, { display_name: "" });
      else if (canonKey === "home_city") coreMemory.updateUserProfile(resolved.user.user_id, { home_city: "" });
      else if (canonKey === "operator_gender") coreMemory.updateUserProfile(resolved.user.user_id, { gender: "" });
      else if (canonKey === "operator_dob") coreMemory.updateUserProfile(resolved.user.user_id, { dob: null });
      else if (canonKey === "operator_phone") coreMemory.updateUserProfile(resolved.user.user_id, { phone: "" });
      else if (canonKey === "operator_email") coreMemory.updateUserProfile(resolved.user.user_id, { email: "" });
    }
    if (memDeleted || coreDeleted) await syncStoresToPersistence();
    res.json({ status: "success", deleted: deleted || memDeleted || coreDeleted });
  });

  app.post("/api/mindscape/cognitive-bond/consent", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({ status: "error", code: "OPERATOR_AUTH_REQUIRED" });
      return;
    }
    const uid = resolved.user?.user_id || "primary";
    const attunement = agent.getCognitiveBond().updateProactiveConsent(
      uid,
      Boolean(req.body?.consent),
      typeof req.body?.maxPerDay === "number" ? req.body.maxPerDay : 2
    );
    res.json({ status: "success", attunement });
  });

  app.post("/api/mindscape/cognitive-bond/feedback", (req: Request, res: Response) => {
    const resolved = resolveActiveUserForRequest(req);
    const authed = hasOperatorBearerOrHeader(req) || isFullyAuthenticatedSession(resolved);
    if (!authed) {
      res.status(401).json({ status: "error", code: "OPERATOR_AUTH_REQUIRED" });
      return;
    }
    const uid = resolved.user?.user_id || "primary";
    const sentiment =
      req.body?.sentiment === "positive" || req.body?.sentiment === "negative" || req.body?.sentiment === "correction"
        ? req.body.sentiment
        : "positive";
    const record = agent.getCognitiveBond().recordOutcomeFeedback({
      userId: uid,
      sessionId: String(req.body?.sessionId || "default"),
      faceId: String(req.body?.faceId || "vision"),
      sentiment,
      note: String(req.body?.note || ""),
    });
    res.json({ status: "success", feedback: record });
  });

  app.get("/api/mindscape/emergency/audit", (req: Request, res: Response) => {
    const userId = req.query.userId ? String(req.query.userId) : undefined;
    const sessionId = req.query.sessionId ? String(req.query.sessionId) : undefined;
    res.json({
      status: "success",
      audit: agent.exportEmergencyAuditLog(userId, sessionId),
    });
  });

  app.get("/api/mindscape/engines/health", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      ...engineHealthTracker.getSnapshot(),
      vault: getHealthNotesVaultStatus(),
      healthNotesWarnings: coreMemory.getHealthNotesWarnings(),
    });
  });

  app.post("/api/mindscape/cognitive/sense", (req: Request, res: Response) => {
    const allowedChannels = new Set([
      "sight",
      "hearing",
      "touch",
      "smell",
      "taste",
      "proprioception",
    ]);
    const rawChannel = req.body?.channel ? String(req.body.channel).toLowerCase() : undefined;
    if (rawChannel && !allowedChannels.has(rawChannel)) {
      res.status(400).json({ status: "error", message: "Invalid sense channel." });
      return;
    }
    const text = String(req.body?.text || "").slice(0, 600);
    const cycle = agent.getCognitiveCore().processCycle({
      text: text || `Simulated ${rawChannel || "proprioception"} stimulus`,
      channel: rawChannel as
        | "sight"
        | "hearing"
        | "touch"
        | "smell"
        | "taste"
        | "proprioception"
        | undefined,
      isSafetyAlert: Boolean(req.body?.isSafetyAlert),
      isCreative: Boolean(req.body?.isCreative),
      memoryCount: memoryStore.listMemories().length,
      activeAgents: Array.isArray(req.body?.activeAgents)
        ? req.body.activeAgents.map(String).slice(0, 6)
        : undefined,
    });
    res.json({
      status: "success",
      cycle,
      snapshot: agent.getCognitiveSnapshot(),
    });
  });

  app.post("/api/mindscape/cognitive/simulate-years", (req: Request, res: Response) => {
    const rawYears = Number(req.body?.years ?? 1);
    const years = Number.isFinite(rawYears) ? Math.max(0.1, Math.min(25, rawYears)) : 1;
    const snapshot = agent.getCognitiveCore().simulateYears(years);
    res.json({
      status: "success",
      simulated_years_added: years,
      snapshot,
    });
  });

  app.post("/api/mindscape/cognitive/maintenance", (req: Request, res: Response) => {
    const rawMode = String(req.body?.mode || "calibrate").toLowerCase();
    const mode =
      rawMode === "repair" || rawMode === "migrate" ? rawMode : "calibrate";
    const subsystemId = req.body?.subsystemId
      ? String(req.body.subsystemId).slice(0, 48)
      : undefined;
    const result = agent.getCognitiveCore().runMaintenance({ mode, subsystemId });
    const brainConsolidation =
      mode === "calibrate" || mode === "migrate"
        ? agent.getHumanBrain().consolidate()
        : undefined;
    res.json({
      status: "success",
      ...result,
      ...(brainConsolidation ? { brainConsolidation } : {}),
      brain: agent.getHumanBrainSnapshot(),
    });
  });

  app.post("/api/mindscape/encrypt", (req: Request, res: Response) => {
    res.json(
      mindscape.encryptSecret(
        String(req.body?.plaintext || ""),
        String(req.body?.passphrase || "")
      )
    );
  });

  app.post("/api/mindscape/decrypt", (req: Request, res: Response) => {
    res.json(
      mindscape.decryptSecret(
        String(req.body?.token || ""),
        String(req.body?.passphrase || "")
      )
    );
  });

  app.get("/api/mindscape/secrets/audit", (_req: Request, res: Response) => {
    res.json(mindscape.auditWorkspaceSecrets());
  });

  app.post("/api/mindscape/gametheory", (req: Request, res: Response) => {
    res.json(
      mindscape.solvePayoffMatrix({
        matrix:
          (req.body?.matrix as Array<Array<[number, number]>>) || [
            [
              [3, 3],
              [0, 5],
            ],
            [
              [5, 0],
              [1, 1],
            ],
          ],
        row_strategies: req.body?.row_strategies as string[] | undefined,
        col_strategies: req.body?.col_strategies as string[] | undefined,
      })
    );
  });

  app.post("/api/mindscape/montecarlo", (req: Request, res: Response) => {
    res.json(mindscape.simulateWhatIf(req.body || {}));
  });

  app.post("/api/mindscape/defrag", (_req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    res.json(mindscape.defragOptimizeStore());
  });

  app.post("/api/mindscape/kinematics", (req: Request, res: Response) => {
    res.json(
      mindscape.simulateKinematics({
        target_x: Number(req.body?.target_x ?? 1.2),
        target_y: Number(req.body?.target_y ?? 0.8),
        l1: req.body?.l1 !== undefined ? Number(req.body.l1) : undefined,
        l2: req.body?.l2 !== undefined ? Number(req.body.l2) : undefined,
        steps: req.body?.steps !== undefined ? Number(req.body.steps) : undefined,
      })
    );
  });

  app.post("/api/mindscape/redteam", (req: Request, res: Response) => {
    res.json(
      mindscape.redteamAudit(
        req.body?.scope ? String(req.body.scope) : "workspace"
      )
    );
  });

  app.get("/api/mindscape/karen", (req: Request, res: Response) => {
    const activeFile = req.query.file ? String(req.query.file) : undefined;
    res.json(mindscape.karenHudBrief(activeFile));
  });

  app.post("/api/mindscape/web", async (req: Request, res: Response) => {
    if (Array.isArray(req.body?.urls)) {
      res.json(
        await webWorkflow(
          req.body.urls.map(String),
          String(req.body?.goal || "research")
        )
      );
      return;
    }
    res.json(await webFetchExtract(String(req.body?.url || "")));
  });

  app.post("/api/mindscape/3d", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    res.json(
      generate3dScript(fileManager, {
        framework: req.body?.framework ? String(req.body.framework) : undefined,
        shape: req.body?.shape ? String(req.body.shape) : undefined,
        filename: req.body?.filename ? String(req.body.filename) : undefined,
        radius:
          req.body?.radius !== undefined ? Number(req.body.radius) : undefined,
      })
    );
  });

  app.post("/api/mindscape/selfheal", (req: Request, res: Response) => {
    if (isPublicDemo()) {
      res.json({ error: "State modification is disabled in Public Demo mode." });
      return;
    }
    res.json(
      selfHealScript(mindscape, fileManager, {
        code: String(req.body?.code || ""),
        filename: req.body?.filename ? String(req.body.filename) : undefined,
      })
    );
  });

  app.post("/api/watchdog/backup", async (_req: Request, res: Response) => {
    try {
      const result = systemWatchdog.performBackupAndWalCheckpoint();
      auditManager.recordEvent("persistence_backup", "watchdog_backup", {
        backup_path: result.backupPath || "ok",
      });
      res.json({ status: "success", ...result });
    } catch (err) {
      res.status(500).json({ error: safeExceptionMessage(err) });
    }
  });

  app.get("/api/watchdog/health", async (_req: Request, res: Response) => {
    try {
      const health = await systemWatchdog.checkSystemHealth();
      res.json({ status: "success", health });
    } catch (err) {
      res.status(500).json({ error: safeExceptionMessage(err) });
    }
  });

  app.get("/api/link/verify", async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl) {
      res.status(400).json({ ok: false, status: "error", error: "Missing url query parameter." });
      return;
    }
    try {
      const check = await checkPublicLinkStatus(rawUrl);
      res.json(check);
    } catch (err) {
      res.status(500).json({ ok: false, status: "error", error: safeExceptionMessage(err) });
    }
  });

  app.get("/api/link/reader", async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || "").trim();
    if (!rawUrl) {
      res.status(400).json({ status: "error", message: "Missing url query parameter." });
      return;
    }
    try {
      const extracted = await webFetchExtract(rawUrl);
      res.json(extracted);
    } catch (err) {
      res.status(500).json({ status: "error", message: safeExceptionMessage(err) });
    }
  });

  app.get("/api/setup/summary", async (req: Request, res: Response) => {
    try {
      const health = await systemWatchdog.checkSystemHealth();
      const cloudStatus = mongoPersistence.getCloudBackupStatus();
      const primaryUser = coreMemory.getPrimaryUser();
      const boundDevices = primaryUser
        ? coreMemory.listUserDevices(primaryUser.user_id).map((d) => ({
            device_id: d.device_id,
            device_number: d.device_number,
            display_label: d.display_label,
            platform: d.platform,
            online: d.online,
            last_seen_at: d.last_seen_at,
          }))
        : [];
      const wsDevices = wsHub.getConnectedDevices();
      const rawHost = String(req.headers["x-forwarded-host"] || req.get("host") || "").trim();
      const safeHost = rawHost.replace(/[^a-zA-Z0-9.:-]/g, "");
      const protoHeader = String(req.headers["x-forwarded-proto"] || "").toLowerCase();
      const proto = protoHeader.includes("https") || req.secure ? "https" : "http";
      const envBase = (process.env.RENDER_EXTERNAL_URL || process.env.KEEP_ALIVE_URL || "").trim().replace(/\/+$/, "");
      let baseOrigin = envBase || (safeHost ? `${proto}://${safeHost}` : "https://onrender.com");
      try {
        const parsed = new URL(baseOrigin);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          baseOrigin = "https://onrender.com";
        } else {
          baseOrigin = parsed.origin;
        }
      } catch {
        baseOrigin = "https://onrender.com";
      }
      const sampleDeviceId = boundDevices[0]?.device_id || "android_device_1";

      res.json({
        status: "success",
        base_origin: baseOrigin,
        providers: {
          gemini: { configured: Boolean((process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || "").trim()) },
          groq: { configured: Boolean((process.env.GROQ_API_KEY || "").trim()) },
          openrouter: { configured: Boolean((process.env.OPENROUTER_API_KEY || "").trim()) },
          ollama: {
            base_url: (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, ""),
            model: process.env.OLLAMA_MODEL || "llama3.2",
            reachable: health.ollamaReachable,
          },
        },
        mongodb: {
          configured: cloudStatus.configured,
          connected: cloudStatus.connected,
          mode: cloudStatus.mode,
          last_mirror_at: cloudStatus.last_mirror_at,
          last_hydrate_at: cloudStatus.last_hydrate_at,
        },
        watchdog: {
          active: health.active,
          backups_count: health.backupsCount,
          last_backup_at: health.lastBackupAt,
          memory_usage_mb: health.memoryUsageMb,
          keep_alive_configured: health.keepAliveConfigured,
          keep_alive_url: health.keepAliveUrl,
          last_keep_alive_at: health.lastKeepAliveAt,
          last_keep_alive_ok: health.lastKeepAliveOk,
        },
        ws_bridge: {
          path: "/ws/bridge",
          connected_count: wsDevices.length,
          devices: wsDevices.map((d) => ({
            device_id: d.device_id,
            label: d.label,
            device_type: d.type || d.platform || "device",
          })),
        },
        account: primaryUser
          ? {
              username: primaryUser.username,
              has_pin: primaryUser.has_pin,
              is_locked_permanent: primaryUser.is_locked_permanent,
              device_count: boundDevices.length,
            }
          : null,
        devices: boundDevices,
        snippets: {
          curl_health: `curl -sS "${baseOrigin}/health"`,
          curl_command_poll: `curl -sS -H "x-device-signature: <YOUR_DEVICE_SIG>" "${baseOrigin}/api/devices/${sampleDeviceId}/commands"`,
          curl_telemetry: `curl -sS -X POST -H "Content-Type: application/json" -H "x-device-signature: <YOUR_DEVICE_SIG>" -d '{"platform":"android","battery_pct":85,"charging":false}' "${baseOrigin}/api/devices/${sampleDeviceId}/telemetry"`,
          tasker_action: `HTTP Request GET ${baseOrigin}/api/devices/${sampleDeviceId}/commands | Header: x-device-signature:%DEVICE_SIG`,
          android_gradle_build: `./gradlew assembleDebug -PVISION_HUD_URL="${baseOrigin}"`,
        },
      });
    } catch (err) {
      res.status(500).json({ error: safeExceptionMessage(err) });
    }
  });

  app.get("/api/debug/error-log", (_req: Request, res: Response) => {
    res.json({
      status: "success",
      count: redactedErrorLog.length,
      entries: redactedErrorLog.slice(-60),
    });
  });

  app.post("/api/debug/error-log", (req: Request, res: Response) => {
    const source = String(req.body?.source || "hud");
    const msg = String(req.body?.message || "");
    const statusCode = req.body?.status_code !== undefined ? Number(req.body.status_code) : undefined;
    if (msg.trim()) pushRedactedError(source, msg, statusCode);
    res.json({ status: "success", count: redactedErrorLog.length });
  });

  app.delete("/api/debug/error-log", (_req: Request, res: Response) => {
    redactedErrorLog.length = 0;
    res.json({ status: "success", cleared: true });
  });

  app.post("/api/log", (req: Request, res: Response) => {
    const level = String(req.body?.level || "info").slice(0, 20);
    const message = redactSecrets(String(req.body?.message || "")).slice(
      0,
      500
    );
    if (/error|warn|fail/i.test(level) && message.trim()) {
      pushRedactedError("browser", message);
    }
    console.log(`[BROWSER ${level.toUpperCase()}] ${message}`);
    res.json({ logged: true });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    if ("type" in err && (err as { type?: string }).type === "entity.too.large") {
      pushRedactedError("express", "Request payload too large", 413);
      res.status(413).json({
        error: "Request payload too large (maximum 8MB allowed).",
      });
      return;
    }
    const safeMsg = safeExceptionMessage(err);
    pushRedactedError("express", safeMsg, 500);
    res.status(500).json({ error: safeMsg });
  });

  return {
    app,
    memoryStore,
    taskStore,
    reminderStore,
    fileManager,
    auditManager,
    skillRegistry,
    contextManager,
    mindscape,
    toolRegistry,
    agent,
    protocolEngine,
    telemetryManager,
    mongoPersistence,
    persistentCoordinator,
    wsHub,
    coreMemory,
    hardwareBridge,
    systemWatchdog,
    assistantSuite,
    initPersistence,
    hydrateCloudState: () => coreMemory.hydrateFromCloudMirror(mongoPersistence),
    setCloudHydrationPromise,
    attachWebSocketBridge: (server: HttpServer) =>
      attachWizeyWebSocketBridge(server, wsHub),
  };
}

const isEntrypoint =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isEntrypoint && process.env.START_SERVER !== "false") {
  const {
    app,
    wsHub,
    coreMemory,
    hardwareBridge,
    assistantSuite,
    persistentCoordinator,
    systemWatchdog,
    initPersistence,
    hydrateCloudState,
    setCloudHydrationPromise,
  } = createMindscapeApp({ enableCron: true, allowUnconfiguredVaultOnBoot: true });
  const port = Number(process.env.PORT) || 3000;
  const httpServer = http.createServer(app);
  const detachWsBridge = attachWizeyWebSocketBridge(httpServer, wsHub);
  httpServer.listen(port, "0.0.0.0", () => {
    const dbDiag = coreMemory.getPersistenceDiagnostics();
    const onRender = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_HOSTNAME);
    const pHealth = persistentCoordinator.getHealthSnapshot(dbDiag, onRender);
    console.log(`Starting V.I.S.I.O.N. Mindscape Server at http://0.0.0.0:${port}`);
    console.log(
      `[DB] primary=${pHealth.primary_db} persistent_connected=${pHealth.persistent_connected ? "yes" : "no"} persistent_count=${pHealth.persistent_count ?? "null"} cache_count=${pHealth.cache_count} fallback_active=${pHealth.fallback_active ? "yes" : "no"} path=${dbDiag.db_path} writable=${dbDiag.db_writable ? "yes" : "no"} vault_configured=${dbDiag.vault_configured ? "yes" : "no"}`
    );
  });

  if ((process.env.MONGODB_URI || "").trim()) {
    const bootHydration = (async () => {
      try {
        await Promise.race([
          initPersistence(),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
        await Promise.race([
          hydrateCloudState(),
          new Promise((resolve) => setTimeout(resolve, 4000)),
        ]);
      } catch (err) {
        console.warn("[CLOUD HYDRATE] Proceeding with local SQLite:", err instanceof Error ? err.message : String(err));
      }
    })();
    setCloudHydrationPromise(bootHydration);
  }

  httpServer.on("error", (err) => {
    console.error(`[SERVER ERROR] Failed to bind port ${port}:`, err);
    process.exit(1);
  });

  const shutdown = (signal: string) => {
    console.log(`Received ${signal}, shutting down V.I.S.I.O.N. Mindscape Server...`);
    systemWatchdog.stop();
    hardwareBridge.stop();
    assistantSuite.close();
    coreMemory.close();
    detachWsBridge();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 1500).unref();
  };

  process.on("unhandledRejection", (reason) => {
    console.error("[SERVER] Unhandled promise rejection:", reason instanceof Error ? reason.message : reason);
  });
  process.on("uncaughtException", (err) => {
    console.error("[SERVER] Uncaught exception:", err instanceof Error ? err.message : String(err));
  });

  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}
